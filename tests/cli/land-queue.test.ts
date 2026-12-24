// Affected-test source dependencies: src/land.ts, src/commands.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { cliPath, command, commandEnvironment, git, remoteHead, repoRoot, responseCode, scratch, stringEnvironment } from "./private-index-land.helpers.ts";
import { exactParentRun, exactParentSetup, expectUnpublished, writeExactParentGate, type ExactParentSetup } from "./land-exact-parent.helpers.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";

setDefaultTimeout(Math.max(240_000, Math.round(fixtureDeadlineS(120) * 1000)));

/** A gh stand-in that reads a green pull request for one sha; the same seam pr-ci-gate.test.ts uses. */
function ghStub(fakeBin: string, sha: string, checks: Array<{ name: string; bucket: string }>, name = "gh", baseRefOid?: string): string {
	const script = join(fakeBin, name);
	const list = JSON.stringify([{ number: 7, url: "https://example.invalid/pr/7", headRefOid: sha }]);
	const view = JSON.stringify({ headRefOid: sha, baseRefName: "main", ...(baseRefOid === undefined ? {} : { baseRefOid }), url: "https://example.invalid/pr/7" });
	const rows = JSON.stringify(checks.map((row) => ({ workflow: "ci.yml", state: row.bucket === "pass" ? "SUCCESS" : "IN_PROGRESS", ...row })));
	writeFileSync(script, [
		"#!/bin/sh",
		`if [ "$1 $2" = "pr list" ]; then cat <<'JSON'\n${list}\nJSON\nexit 0; fi`,
		`if [ "$1 $2" = "pr view" ]; then cat <<'JSON'\n${view}\nJSON\nexit 0; fi`,
		`if [ "$1 $2" = "pr checks" ]; then cat <<'JSON'\n${rows}\nJSON\nexit 0; fi`,
		"exit 1",
		"",
	].join("\n"));
	chmodSync(script, 0o755);
	return script;
}

/** The digest the reviewer quotes: sha256 over `git diff <candidate>^ <candidate> --`. */
function diffDigest(work: string, sha: string): string {
	const parent = git(work, ["show", "-s", "--format=%P", sha]).trim();
	return createHash("sha256").update(git(work, ["diff", parent, sha, "--"])).digest("hex");
}

function queueRun(setup: ExactParentSetup, sha: string, digest: string) {
	return command(setup.work, ["--exact-parent", sha, "--queue", "--approved-diff", digest, "--apply", "--yes"], setup.hold, {
		amDir: setup.fakeBin, gitEnv: setup.env,
	});
}

/** A peer advances origin/main on one path; returns the new tip. */
function advanceOrigin(setup: ExactParentSetup, path: string, edit: (file: string) => void): string {
	const peer = join(scratch, `land-queue-peer-${globalThis.fixtureNumber++}`);
	git(scratch, ["clone", "--no-hardlinks", "--branch", "main", setup.bare, peer]);
	git(peer, ["config", "user.name", "peer"]);
	git(peer, ["config", "user.email", "peer@example.invalid"]);
	edit(join(peer, path));
	git(peer, ["add", "--", path]);
	git(peer, ["commit", "-m", "peer advance [test]"]);
	git(peer, ["push", "origin", "HEAD:refs/heads/main"]);
	return remoteHead(setup.work);
}

type QueueData = {
	overall: string;
	pushed_sha: string;
	base: string;
	exact_parent_queue?: {
		approved_diff_sha256: string; reviewed_diff_sha256: string; root_candidate: string; candidate: string; base: string;
		patch_id?: string; inherited_trunk_paths?: string[]; retest?: { status: string; selected: string[]; ran: number; failed: number; rc: number | null; detail: string };
	};
	exact_parent_rebase?: { attempts: number; root_candidate: string; candidate: string; base: string; range_diff: string; commits: number; patch_id?: string };
	exact_parent_receipt?: {
		old_sha: string; new_sha: string; old_parent: string; new_parent: string;
		reviewed_patch_id: string; published_patch_id: string; patch_id: string;
		inherited_trunk_paths: string[];
		retest: { status: string; selected: string[]; ran: number; failed: number; rc: number | null; detail: string } | null;
		gate: { verdict: string; carried_from_sha: string; verified_on_successor: boolean; ran_on_successor?: boolean; reused?: boolean; verification?: string };
		approval_carried: boolean;
	};
};

test("queue-lands-clean: a single-commit candidate whose parent is an ancestor lands through the queue", () => {
	const setup = exactParentSetup();
	const tip = advanceOrigin(setup, "peer.txt", (file) => writeFileSync(file, "peer advance\n"));
	expect(tip).not.toBe(setup.base);
	const digest = diffDigest(setup.work, setup.reviewed);
	const gateLog = join(scratch, `land-queue-gate-${globalThis.fixtureNumber++}.log`);
	writeExactParentGate(setup.work, `printf '%s\\n' "$*" >> ${JSON.stringify(gateLog)}\nprintf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`);
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "verify", bucket: "pass" }]);
	try {
		const run = queueRun(setup, setup.reviewed, digest);
		expect(run.status, JSON.stringify(run.body)).toBe(0);
		const data = run.body.data as QueueData;
		expect(data.overall).toBe("PUSHED");
		const published = data.pushed_sha;
		// The queue published a successor, parented on the tip that moved under the review.
		expect(published).not.toBe(setup.reviewed);
		expect(git(setup.work, ["show", "-s", "--format=%P", published]).trim()).toBe(tip);
		expect(remoteHead(setup.work)).toBe(published);
		// The published tree is exactly merge-tree(origin/main, candidate): no silent extra change.
		const merged = git(setup.work, ["merge-tree", "--write-tree", `--merge-base=${setup.base}`, tip, setup.reviewed]).split("\n")[0];
		expect(git(setup.work, ["rev-parse", `${published}^{tree}`]).trim()).toBe(merged);
		// The record names both shas and the approved digest, and the gate ran on the published sha.
		expect(data.exact_parent_queue).toMatchObject({
			approved_diff_sha256: digest, reviewed_diff_sha256: digest,
			root_candidate: setup.reviewed, candidate: published, base: tip,
		});
		expect(data.exact_parent_queue?.patch_id).toMatch(/^[0-9a-f]{40,64}$/);
		expect(data.exact_parent_queue?.inherited_trunk_paths).toEqual([]);
		// LANDREPARENT1 (.115): an unchanged re-parent runs no test tier. The record names the
		// reviewed sha, the published successor and the new base it was carried onto.
		expect(data.exact_parent_queue?.retest).toMatchObject({ status: "PASS", ran: 0, failed: 0, rc: 0 });
		const retestDetail = String(data.exact_parent_queue?.retest?.detail ?? "");
		for (const needle of ["fast-only", "no local test tier ran", setup.reviewed.slice(0, 12), published.slice(0, 12), tip.slice(0, 12)])
			expect(retestDetail).toContain(needle);
		expect(data.exact_parent_rebase).toMatchObject({ root_candidate: setup.reviewed, candidate: published, base: tip, range_diff: "IDENTICAL", commits: 1, patch_id: data.exact_parent_queue?.patch_id });
		const receipt = data.exact_parent_receipt;
		expect(receipt).toMatchObject({
			old_sha: setup.reviewed, new_sha: published, new_parent: tip,
			patch_id: data.exact_parent_queue?.patch_id, inherited_trunk_paths: [],
			gate: { verdict: "PASS", carried_from_sha: setup.reviewed, verified_on_successor: false, ran_on_successor: true, reused: false, verification: "full-gate" },
			approval_carried: true,
		});
		expect(receipt?.retest).toMatchObject({ status: "PASS", ran: 0, failed: 0, rc: 0 });
		const receiptDetail = String(receipt?.retest?.detail ?? "");
		for (const needle of ["fast-only", "no local test tier ran", setup.reviewed.slice(0, 12), published.slice(0, 12), tip.slice(0, 12)])
			expect(receiptDetail).toContain(needle);
		expect(readFileSync(gateLog, "utf8")).toContain(published);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
	// A trunk change to a reviewed path is refused by name; the merged tree was never reviewed.
	inheritedTrunkChangeRefused();
});

/** A trunk change to a reviewed path must be refused rather than merged under the old approval. */
function inheritedTrunkChangeRefused(): void {
	const setup = exactParentSetup();
	// The reviewed commit also appends to a file that exists at its parent.
	git(setup.work, ["switch", "-q", "reviewed"]);
	writeFileSync(join(setup.work, "scripts", "pre-push-gate.sh"), `${readFileSync(join(setup.work, "scripts", "pre-push-gate.sh"), "utf8")}# reviewed note\n`);
	git(setup.work, ["add", "--", "scripts/pre-push-gate.sh"]);
	git(setup.work, ["commit", "--amend", "--no-edit"]);
	setup.reviewed = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	// The trunk prepends to the same file: a clean merge that would publish combined content for a reviewed path.
	const tip = advanceOrigin(setup, "scripts/pre-push-gate.sh", (file) => writeFileSync(file, `# peer note\n${readFileSync(file, "utf8")}`));
	expect(tip).not.toBe(setup.base);
	const digest = diffDigest(setup.work, setup.reviewed);
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "verify", bucket: "pass" }]);
	try {
		const run = queueRun(setup, setup.reviewed, digest);
		expect(run.status, JSON.stringify(run.body)).not.toBe(0);
		expect(responseCode(run.body as Record<string, unknown>)).toBe("LAND_QUEUE_INHERITED_TRUNK_CHANGE");
		expect(remoteHead(setup.work)).toBe(tip);
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
}

test("RESERVELITE1 queue lands with no own reservation and a foreign hold present", () => {
	const setup = exactParentSetup();
	// Foreign holder on the reviewed path: the merge queue holds the tip lock, re-parents and re-tests, and takes no file reservation.
	setup.hold = [{ agent: "OtherSeat", path: "reviewed.txt", exclusive: true, remaining_seconds: 3600 }];
	const tip = advanceOrigin(setup, "peer.txt", (file) => writeFileSync(file, "peer advance\n"));
	expect(tip).not.toBe(setup.base);
	const digest = diffDigest(setup.work, setup.reviewed);
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "verify", bucket: "pass" }]);
	try {
		const run = queueRun(setup, setup.reviewed, digest);
		expect(run.status, JSON.stringify(run.body)).toBe(0);
		const data = run.body.data as QueueData;
		expect(data.overall).toBe("PUSHED");
		expect(remoteHead(setup.work)).toBe(data.pushed_sha);
		expect(data.exact_parent_queue?.base).toBe(tip);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

test("ci-scoped exact-parent holds a re-parent whose trunk changed a reviewed path for its own review and CI", () => {
	const setup = exactParentSetup();
	git(setup.work, ["switch", "-q", "reviewed"]);
	const file = join(setup.work, "scripts", "pre-push-gate.sh");
	writeFileSync(file, `${readFileSync(file, "utf8")}# reviewed note\n`);
	git(setup.work, ["add", "--", "scripts/pre-push-gate.sh"]);
	git(setup.work, ["commit", "--amend", "--no-edit"]);
	setup.reviewed = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	const tip = advanceOrigin(setup, "scripts/pre-push-gate.sh", (target) => writeFileSync(target, `# peer note\n${readFileSync(target, "utf8")}`));
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "verify", bucket: "pass" }]);
	try {
		const run = exactParentRun(setup, setup.reviewed);
		expect(run.status, JSON.stringify(run.body)).not.toBe(0);
		expect(responseCode(run.body as Record<string, unknown>)).toBe("LAND_EXACT_PARENT_REBASED_NEEDS_REVIEW");
		expect(remoteHead(setup.work)).toBe(tip);
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

test("queue-refuses-a-different-patch: an approved digest that is not this diff is refused by name", () => {
	const setup = exactParentSetup();
	const tip = advanceOrigin(setup, "peer.txt", (file) => writeFileSync(file, "peer advance\n"));
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "verify", bucket: "pass" }]);
	try {
		const run = queueRun(setup, setup.reviewed, "0".repeat(64));
		expect(run.status, JSON.stringify(run.body)).not.toBe(0);
		expect(responseCode(run.body as Record<string, unknown>)).toBe("LAND_QUEUE_DIFF_CHANGED");
		expect(remoteHead(setup.work)).toBe(tip);
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

test("exact-parent-preserved: a candidate whose sole parent is the tip still lands unchanged", () => {
	const setup = exactParentSetup();
	// Fully bound: the PR base is the candidate's actual parent and the hosted main tip, with the join.
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "verify", bucket: "pass" }, { name: "cli-contracts (ubuntu-24.04)", bucket: "pass" }], "gh", setup.base);
	try {
		const run = exactParentRun(setup, setup.reviewed);
		expect(run.status, JSON.stringify(run.body)).toBe(0);
		const data = run.body.data as QueueData;
		expect(data.overall).toBe("PUSHED");
		expect(data.pushed_sha).toBe(setup.reviewed);
		expect(data.exact_parent_rebase).toBeUndefined();
		expect(data.exact_parent_queue).toBeUndefined();
		expect(remoteHead(setup.work)).toBe(setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

function contender(setup: ExactParentSetup, path: string): string {
	git(setup.work, ["switch", "-q", "-c", path, setup.base]);
	writeFileSync(join(setup.work, path), `${path}\n`);
	git(setup.work, ["add", "--", path]);
	git(setup.work, ["commit", "-m", `feat(land): ${path} [test]`]);
	const sha = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	setup.hold.push({ agent: "DarkFern", path, exclusive: true, remaining_seconds: 3600 });
	return sha;
}

type QueuedLand = { result: Promise<{ status: number | null; body: Record<string, unknown>; stderr: string }>; settled: () => boolean };

function startQueuedLand(setup: ExactParentSetup, sha: string, waitS?: number, noGh = false): QueuedLand {
	const planted = process.env.OMP_KIT_LAND_QUEUE_MODULE;
	// In the planted subprocess, substitute the whole parent module before the real CLI imports its handler.
	// Both versions use the production parser, publication route and JSON envelope.
	const entry = planted === undefined ? [cliPath] : ["-e", `
		import { mock } from "bun:test";
		const parent = await import(process.env.OMP_KIT_LAND_QUEUE_MODULE);
		mock.module(${JSON.stringify(join(repoRoot, "src/land.ts"))}, () => parent);
		const { runCli } = await import(${JSON.stringify(cliPath)});
		process.exitCode = await runCli(process.argv.slice(1));
	`, "--"];
	const gitEnv: Record<string, string> = { ...setup.env, OMP_KIT_LAND_QUEUE_WAIT_S: waitS === undefined ? "" : String(waitS) };
	// noGh: keep the local parent fresh-gate in play (the fixture's OMP_KIT_PR_CI_SCOPE
	// then reads not-applicable), so a gate-side hold actually blocks the land.
	// Fully bound to the contender's actual parent (setup.base) and a passing join; a re-parented
	// successor is read as a different head through the PR lookup and keeps its local gate.
	if (!noGh) gitEnv.OMP_KIT_GH = ghStub(setup.fakeBin, sha, [{ name: "verify", bucket: "pass" }, { name: "cli-contracts (ubuntu-24.04)", bucket: "pass" }], `gh-${sha}`, setup.base);
	const env = commandEnvironment(setup.work, setup.hold, { amDir: setup.fakeBin, gitEnv });
	if (noGh) delete env.OMP_KIT_GH;
	let settled = false;
	const result = runFixtureAsync(["bun", ...entry, "land", "--exact-parent", sha, "--queue", "--approved-diff",
		diffDigest(setup.work, sha), "--apply", "--yes", "--json"], { cwd: setup.work, env: stringEnvironment(env), floor_s: 30 })
		.then((run) => {
			const stderr = new TextDecoder().decode(run.stderr);
			const body = JSON.parse(new TextDecoder().decode(run.stdout)) as Record<string, unknown>;
			return { status: run.rc, body, stderr };
		}).finally(() => { settled = true; });
	return { result, settled: () => settled };
}

function holdFirstGate(setup: ExactParentSetup) {
	const marker = join(scratch, `queue-gated-${globalThis.fixtureNumber++}`);
	const release = `${marker}.release`;
	writeExactParentGate(setup.work, [
		`if [ "$2" = "${setup.reviewed}" ]; then`,
		`  touch ${JSON.stringify(marker)} || exit 1`,
		`  while [ ! -f ${JSON.stringify(release)} ]; do sleep 0.05; done`,
		`fi`,
		`printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`,
	].join("\n"));
	return { marker, release: () => writeFileSync(release, "") };
}

function pendingTickets(setup: ExactParentSetup): string[] {
	const dir = join(setup.work, ".git", "omp-kit", "land-queue-tickets");
	return existsSync(dir) ? readdirSync(dir).filter((name) => !name.startsWith(".")) : [];
}

async function waitForLand(run: QueuedLand, condition: () => boolean, description: string) {
	const deadline = performance.now() + fixtureDeadlineS(5) * 1000;
	// Real child processes publish the filesystem condition; advancing a fake JS clock cannot observe it.
	while (!condition() && !run.settled() && performance.now() < deadline) await Bun.sleep(25);
	if (run.settled()) {
		const ended = await run.result;
		expect(ended.status, JSON.stringify(ended.body)).toBe(0);
	}
	expect(condition(), description).toBe(true);
}

test("LANDFIFO two concurrent queued lands publish in ticket order", async () => {
	const setup = exactParentSetup();
	const later = contender(setup, "later.txt");
	const gate = holdFirstGate(setup);
	const first = startQueuedLand(setup, setup.reviewed, undefined, true);
	let second: QueuedLand | undefined;
	try {
		await waitForLand(first, () => existsSync(gate.marker), "first land reached the actual-parent gate");
		second = startQueuedLand(setup, later);
		await waitForLand(second, () => pendingTickets(setup).length === 2, "second land joined behind the holder");
		expect(remoteHead(setup.work)).toBe(setup.base);
	} finally {
		gate.release();
		await Promise.all([first.result, second?.result]);
	}
	const a = await first.result;
	const b = await second.result;
	expect(a.status, JSON.stringify(a.body)).toBe(0);
	expect(b.status, JSON.stringify(b.body)).toBe(0);
	const published = a.body.data as QueueData;
	const successor = b.body.data as QueueData;
	expect(published.pushed_sha).toBe(setup.reviewed);
	expect(successor).toMatchObject({ overall: "PUSHED", land_queue: { ticket: expect.any(String), position: 2, holder: { candidate: setup.reviewed } },
		exact_parent_queue: { root_candidate: later, base: published.pushed_sha, approved_diff_sha256: diffDigest(setup.work, later) } });
	expect(b.stderr).toContain("position 2");
	expect(git(setup.bare, ["rev-list", "--reverse", `${setup.base}..main`]).trim().split("\n")).toEqual([published.pushed_sha, successor.pushed_sha]);
	expect(git(setup.bare, ["show", `${successor.pushed_sha}:later.txt`])).toBe("later.txt\n");
});

test("LANDFIFO timed out ticket names position and holder and leaves the queue", async () => {
	const setup = exactParentSetup();
	const expires = contender(setup, "expires.txt");
	const advances = contender(setup, "advances.txt");
	const gate = holdFirstGate(setup);
	const first = startQueuedLand(setup, setup.reviewed, undefined, true);
	let later: QueuedLand | undefined;
	try {
		await waitForLand(first, () => existsSync(gate.marker), "first land reached the actual-parent gate");
		const timedOut = await startQueuedLand(setup, expires, Math.ceil(fixtureDeadlineS(1))).result;
		expect(timedOut.status).toBe(1);
		expect(responseCode(timedOut.body), JSON.stringify(timedOut.body)).toBe("LAND_QUEUE_WAIT_TIMEOUT");
		expect(timedOut.body.data).toMatchObject({ land_queue: { ticket: expect.any(String), position: 2, holder: { candidate: setup.reviewed, pid: expect.any(Number) } } });
		expect(JSON.stringify(timedOut.body.errors)).toContain("position 2");
		expect(JSON.stringify(timedOut.body.errors)).toContain(setup.reviewed);
		expect(remoteHead(setup.work)).toBe(setup.base);
		expect(pendingTickets(setup)).toHaveLength(1);
		later = startQueuedLand(setup, advances);
		await waitForLand(later, () => pendingTickets(setup).length === 2, "next land joined without the expired ticket");
	} finally {
		gate.release();
		await Promise.all([first.result, later?.result]);
	}
	const a = await first.result;
	const b = await later.result;
	expect(a.status, JSON.stringify(a.body)).toBe(0);
	expect(b.status, JSON.stringify(b.body)).toBe(0);
	expect(remoteHead(setup.work)).toBe((b.body.data as QueueData).pushed_sha);
	expectUnpublished(setup, expires);
});

test("LANDFIFO refuses a holder without incarnation evidence and reaps a proven reused PID", async () => {
	const setup = exactParentSetup();
	const queued = contender(setup, "after-restart.txt");
	const dir = join(setup.work, ".git", "omp-kit");
	const tickets = join(dir, "land-queue-tickets");
	mkdirSync(tickets, { recursive: true });
	// This PID is alive, but its present incarnation cannot be the one recorded in the old ticket.
	const holder = { pid: process.pid, candidate: queued, since: "2000-01-01T00:00:00Z" };
	writeFileSync(join(dir, "land-queue.json"), JSON.stringify(holder));
	const ambiguous = await startQueuedLand(setup, queued).result;
	expect(responseCode(ambiguous.body), JSON.stringify(ambiguous.body)).toBe("LAND_QUEUE_OWNER_UNKNOWN");
	expect(remoteHead(setup.work)).toBe(setup.base);
	const staleTicket = join(tickets, "0000000000000001.00000000-0000-4000-8000-000000000001");
	writeFileSync(staleTicket, JSON.stringify({ ...holder, start: "Sat Jan 1 00:00:00 2000" }));
	const retry = await startQueuedLand(setup, queued).result;
	expect(retry.status, JSON.stringify(retry.body)).toBe(0);
	expect(remoteHead(setup.work)).toBe(queued);
	expect(existsSync(staleTicket)).toBe(false);
});

async function legacyHolder(setup: ExactParentSetup) {
	const ready = join(setup.fakeBin, "holder.pid");
	const release = () => writeFileSync(join(setup.fakeBin, "holder.release"), "");
	writeFileSync(join(setup.fakeBin, "land"), [
		'printf "%s\\n" "$$" > holder.pid',
		"while [ ! -f holder.release ]; do sleep 0.05; done",
	].join("\n"));
	// Keep a real child with the installed CLI's argv, but give its lifetime to the fixture.
	const child = runFixtureAsync(["/bin/bash", "-c", 'exec -a omp-kit /bin/bash "$@"',
		"legacy-fixture", "land", "--exact-parent", setup.reviewed], { cwd: setup.fakeBin, floor_s: 30 });
	const stop = async () => {
		release();
		expect((await child).rc).toBe(0);
	};
	try {
		const deadline = performance.now() + fixtureDeadlineS(5) * 1000;
		// Fake time cannot publish the forked child's ready marker.
		while ((!existsSync(ready) || !readFileSync(ready, "utf8").trim()) && performance.now() < deadline) await Bun.sleep(25);
		const pid = Number(readFileSync(ready, "utf8"));
		expect(pid).toBeGreaterThan(1);
		const dir = join(setup.work, ".git", "omp-kit");
		const path = join(dir, "land-queue.json");
		mkdirSync(dir, { recursive: true });
		writeFileSync(path, JSON.stringify({ pid, candidate: setup.reviewed, since: new Date().toISOString() }));
		return { pid, path, stop };
	} catch (error) {
		await stop();
		throw error;
	}
}

test("LANDQUEUELEGACY1 waits behind a live legacy holder and reports its pid and candidate", async () => {
	const setup = exactParentSetup();
	const queued = contender(setup, "after-legacy.txt");
	const legacy = await legacyHolder(setup);
	let run: QueuedLand | undefined;
	try {
		// An observed timeout while the holder lives proves the command match, not merely enqueue.
		const blocked = await startQueuedLand(setup, queued, Math.ceil(fixtureDeadlineS(1))).result;
		expect(responseCode(blocked.body), JSON.stringify(blocked.body)).toBe("LAND_QUEUE_WAIT_TIMEOUT");
		expect(blocked.stderr).toContain("position 1");
		expect(blocked.stderr).toContain(`legacy (pre-FIFO) holder ${setup.reviewed} (pid ${legacy.pid})`);
		expect(existsSync(legacy.path)).toBe(true);
		run = startQueuedLand(setup, queued);
		await waitForLand(run, () => pendingTickets(setup).length === 1, "contender queued but not admitted");
		expect(remoteHead(setup.work)).toBe(setup.base);
	} finally {
		await legacy.stop();
		await run?.result;
	}
	const outcome = await run?.result;
	expect(outcome?.status, JSON.stringify(outcome?.body)).toBe(0);
	expect(remoteHead(setup.work)).toBe(queued);
	expect(existsSync(legacy.path)).toBe(false);
});

test("LANDQUEUELEGACY1 dead legacy holder is reaped before queued publication", async () => {
	const setup = exactParentSetup();
	const queued = contender(setup, "after-legacy.txt");
	const legacy = await legacyHolder(setup);
	await legacy.stop();
	const run = await startQueuedLand(setup, queued).result;
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	expect(remoteHead(setup.work)).toBe(queued);
	expect(existsSync(legacy.path)).toBe(false);
});

test("queue-inherited-trunk-change: a trunk change to a reviewed path is refused by name", () => {
	inheritedTrunkChangeRefused();
});

test("RESERVELITE1 planted red: queue without its own reservation still refuses a real conflict and names the file", () => {
	const setup = exactParentSetup();
	// No own reservation, and a foreign hold on the reviewed path: the queue still runs without file locks.
	setup.hold = [{ agent: "OtherSeat", path: "reviewed.txt", exclusive: true, remaining_seconds: 3600 }];
	// The reviewed commit appends a block to a tracked script; the peer edits a line inside that
	// hunk's context, so no successor can carry the reviewed patch unchanged: the rebase conflicts
	// and the land is refused. The pre-peer baseline is useless here (the peer's own push moves main),
	// so the ls-remote proof starts at the peer tip: the refused land must add no ref of its own, not
	// even a staging ref, and the reviewed commit stays unpublished.
	git(setup.work, ["switch", "-q", "reviewed"]);
	const target = join(setup.work, "scripts", "pre-push-gate.sh");
	writeFileSync(target, `${readFileSync(target, "utf8")}\n# reviewed block a\n# reviewed block b\n# reviewed block c\n`);
	git(setup.work, ["add", "--", "scripts/pre-push-gate.sh"]);
	git(setup.work, ["commit", "--amend", "--no-edit"]);
	setup.reviewed = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	const tip = advanceOrigin(setup, "scripts/pre-push-gate.sh", (file) => {
		const lines = readFileSync(file, "utf8").split("\n");
		const last = lines.length - 1 - [...lines].reverse().findIndex((line) => line.trim() !== "");
		lines[last] = `${lines[last]} # peer`;
		writeFileSync(file, lines.join("\n"));
	});
	expect(tip).not.toBe(setup.base);
	const before = git(setup.work, ["ls-remote", setup.bare]).trim();
	const digest = diffDigest(setup.work, setup.reviewed);
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "verify", bucket: "pass" }]);
	try {
		const run = queueRun(setup, setup.reviewed, digest);
		expect(run.status, JSON.stringify(run.body)).not.toBe(0);
		expect(responseCode(run.body as Record<string, unknown>)).toBe("LAND_QUEUE_REBASE_CONFLICT");
		expect(JSON.stringify(run.body)).toContain("scripts/pre-push-gate.sh");
		expect(remoteHead(setup.work)).toBe(tip);
		expect(git(setup.work, ["ls-remote", setup.bare]).trim()).toBe(before);
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

test("fast-only: a red selected test on an unchanged patch is published; GitHub's CI on the pushed sha decides", () => {
	const setup = exactParentSetup();
	// Same fixture the old planted refusal used: the peer adds the selector the real repo ships. In
	// selector mode it emits itself; run as a Bun test it throws "red selected re-test". The reviewed
	// patch itself is unchanged, so under LANDREPARENT1 (.115) the re-parent is carried and published
	// with retest PASS ran 0: the old local red-test refusal is gone on purpose, and the red result is
	// left to GitHub's CI on the pushed sha.
	const selector = `if (process.argv.includes("--root")) { console.log("scripts/affected-tests.ts"); } else { throw new Error("red selected re-test"); }\n`;
	const tip = advanceOrigin(setup, "scripts/affected-tests.ts", (file) => writeFileSync(file, selector));
	const digest = diffDigest(setup.work, setup.reviewed);
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "verify", bucket: "pass" }]);
	try {
		const run = queueRun(setup, setup.reviewed, digest);
		expect(run.status, JSON.stringify(run.body)).toBe(0);
		const data = run.body.data as QueueData;
		expect(data.overall).toBe("PUSHED");
		const published = data.pushed_sha;
		expect(published).not.toBe(setup.reviewed);
		expect(remoteHead(setup.work)).toBe(published);
		expect(data.exact_parent_queue?.retest).toMatchObject({ status: "PASS", ran: 0, failed: 0, rc: 0 });
		const detail = String(data.exact_parent_queue?.retest?.detail ?? "");
		for (const needle of ["fast-only", "no local test tier ran", setup.reviewed.slice(0, 12), published.slice(0, 12), tip.slice(0, 12)])
			expect(detail).toContain(needle);
		// The selected test really is red on the published tree: run it directly and require failure,
		// so this case cannot go green on a fixture that stopped being red.
		const red = runFixture([process.execPath, "test", join(setup.work, "scripts", "affected-tests.ts")], { cwd: setup.work, floor_s: 30 });
		expect(red.rc).not.toBe(0);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

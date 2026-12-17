/**
 * --reuse-candidate (ompkit-zakmy): a terminal attempt's approved candidate is
 * adopted by the next attempt with no builder spawn, then a fresh reviewer
 * binds the adopted commit before it lands. A candidate whose diff no longer
 * matches the recorded approval digest, or whose re-parent onto the moved
 * origin/main does not apply cleanly, is refused with nothing landed; without
 * the flag a new attempt still starts a builder.
 *
 * The module under test is loaded through PIPELINE_MODULE so a planted run
 * can point this same test at the parent commit's src/bead-pipeline.ts (which
 * has no --reuse-candidate support, so both tests fail there: red-green).
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS, runFixture } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness, type Harness } from "./harness.ts";

function git(h: Harness, cwd: string, ...args: string[]): string {
	const result = runFixture(["git", ...args], { cwd, env: h.env, floor_s: 60 });
	expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
	return new TextDecoder().decode(result.stdout).trim();
}

/** Give the fixture repo a real `origin`: land --exact-parent pushes the candidate there. */
function addOrigin(h: Harness): string {
	const remote = join(h.dir, "origin.git");
	git(h, h.repo, "init", "--bare", "-b", "main", remote);
	git(h, h.repo, "remote", "add", "origin", remote);
	git(h, h.repo, "push", "-q", "origin", "HEAD:refs/heads/main");
	h.env.KIT_TEST_LAND_EXACT = "1";
	return remote;
}

const mainOf = (h: Harness, remote: string): string => git(h, remote, "rev-parse", "refs/heads/main");

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

function spawns(h: Harness, infix: string): number {
	return h.calls("omp").filter((line) => line.includes("--agent-name") && line.includes(infix)).length;
}

function flagsFor(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--result-dir": h.resultDir };
}

const LAND_FAIL = { KIT_LAND_RC: "1", KIT_LAND_TEXT: "boom" };

test("an approved terminal candidate lands without a rebuild", async () => {
	const h = await makeHarness();
	const remote = addOrigin(h);
	const bead = "kit-reuse-land";
	h.mkBead(bead);
	const flags = flagsFor(h, bead);

	const first = await h.run("run", flags, LAND_FAIL);
	expect(first.data.state, JSON.stringify(first.data)).toBe("BLOCKED:land-1");
	const blocked = ledgerOf(h, bead);
	expect(blocked.shas.candidate, "the terminal ledger keeps its approved candidate").not.toBeNull();
	const candidate = blocked.shas.candidate as string;
	expect(blocked.landReviewReady?.candidate).toBe(candidate);
	expect(spawns(h, "-builder-")).toBe(1);

	const second = await h.run("run", { ...flags, "--new-attempt": true, "--reuse-candidate": true });
	expect(second.data.state, JSON.stringify(second.data)).toBe("CLOSED");
	expect(spawns(h, "-builder-")).toBe(1);
	expect(spawns(h, "-reviewer-")).toBe(2);
	const closed = ledgerOf(h, bead);
	expect(closed.shas.landed).toBe(candidate);
	expect(closed.roles.builder.outcome).toBe("DONE");
	expect(closed.roles.builder.calls).toBe(0);
	expect(mainOf(h, remote)).toBe(candidate);

	// main moved with an unrelated change: the candidate is re-parented onto the new
	// tip, reviewed afresh as the new commit, and landed carrying the same change.
	const h2 = await makeHarness();
	const remote2 = addOrigin(h2);
	const bead2 = "kit-reuse-reparent";
	h2.mkBead(bead2);
	const flags2 = flagsFor(h2, bead2);
	const blocked2 = await h2.run("run", flags2, LAND_FAIL);
	expect(blocked2.data.state, JSON.stringify(blocked2.data)).toBe("BLOCKED:land-1");
	const candidate2 = ledgerOf(h2, bead2).shas.candidate as string;
	const tip = moveMain(h2, remote2, (dir) => writeFileSync(join(dir, "elsewhere.txt"), "unrelated\n"));
	const reparented = await h2.run("run", { ...flags2, "--new-attempt": true, "--reuse-candidate": true });
	expect(reparented.data.state, JSON.stringify(reparented.data)).toBe("CLOSED");
	expect(spawns(h2, "-builder-")).toBe(1);
	expect(spawns(h2, "-reviewer-")).toBe(2);
	const landed2 = mainOf(h2, remote2);
	expect(landed2).not.toBe(candidate2);
	expect(git(h2, remote2, "rev-parse", `${landed2}^`)).toBe(tip);
	expect(ledgerOf(h2, bead2).shas.landed).toBe(landed2);
	expect(git(h2, remote2, "diff", "--name-only", tip, landed2)).toBe(git(h2, h2.repo, "diff", "--name-only", h2.parent, candidate2));

	// The reuse attempt defers at the reservation: the staged candidate is kept on the
	// ledger, so the plain resume adopts it instead of starting a builder.
	const h3 = await makeHarness();
	const remote3 = addOrigin(h3);
	const bead3 = "kit-reuse-deferred";
	h3.mkBead(bead3);
	const flags3 = flagsFor(h3, bead3);
	const blocked3 = await h3.run("run", flags3, LAND_FAIL);
	expect(blocked3.data.state, JSON.stringify(blocked3.data)).toBe("BLOCKED:land-1");
	const candidate3 = ledgerOf(h3, bead3).shas.candidate as string;
	const release = holdReservation(h3);
	const deferred = await h3.run("run", { ...flags3, "--new-attempt": true, "--reuse-candidate": true });
	expect(String(deferred.data.state), JSON.stringify(deferred.data)).toBe("DEFERRED:reservation");
	expect(ledgerOf(h3, bead3).reuseSource?.candidate).toBe(candidate3);
	release();
	const resumed = await h3.run("run", flags3);
	expect(resumed.data.state, JSON.stringify(resumed.data)).toBe("CLOSED");
	expect(spawns(h3, "-builder-")).toBe(1);
	expect(spawns(h3, "-reviewer-")).toBe(2);
	expect(ledgerOf(h3, bead3).reuseSource).toBeUndefined();
	expect(mainOf(h3, remote3)).toBe(candidate3);
}, fixtureDeadlineS(360) * 1000);

/** Make `omp-kit reserve` report another holder (a wait, not a failure) until the returned release is called. */
function holdReservation(h: Harness): () => void {
	const kit = join(h.bin, "omp-kit");
	const base = join(h.bin, "omp-kit.base");
	const flag = join(h.dir, "hold-reserve");
	if (!existsSync(base)) renameSync(kit, base);
	writeFileSync(flag, "held\n");
	writeFileSync(kit, `#!/bin/sh
if [ "$1" = "reserve" ] && [ -e "${flag}" ]; then echo "RESERVATION_CONFLICT: work.txt is held by OtherSeat" >&2; exit 1; fi
exec "${base}" "$@"
`);
	chmodSync(kit, 0o755);
	return () => rmSync(flag, { force: true });
}

/** Push one commit made by `edit` onto the fixture origin's main and fetch it; returns the new tip. */
function moveMain(h: Harness, remote: string, edit: (dir: string) => void): string {
	const work = join(h.dir, `tipwork-${String(Date.now())}`);
	mkdirSync(work, { recursive: true });
	git(h, work, "clone", "-q", remote, ".");
	edit(work);
	git(h, work, "add", "-A");
	git(h, work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "tip");
	git(h, work, "push", "-q", "origin", "HEAD:refs/heads/main");
	git(h, h.repo, "fetch", "-q", "origin");
	return git(h, h.repo, "rev-parse", "refs/remotes/origin/main");
}

test("a changed or conflicting candidate is refused and the default still rebuilds", async () => {
	// A candidate whose diff no longer matches the recorded digest is refused
	// with nothing landed; the live ledger is untouched, so a plain new
	// attempt still rebuilds.
	const h = await makeHarness();
	const remote = addOrigin(h);
	const bead = "kit-reuse-tamper";
	h.mkBead(bead);
	const flags = flagsFor(h, bead);

	const first = await h.run("run", flags, LAND_FAIL);
	expect(first.data.state, JSON.stringify(first.data)).toBe("BLOCKED:land-1");
	expect(ledgerOf(h, bead).shas.candidate).not.toBeNull();
	const candidate = ledgerOf(h, bead).shas.candidate as string;
	const live = join(h.resultDir, `${bead}.json`);
	const tampered = JSON.parse(readFileSync(live, "utf8")) as PipelineLedger;
	expect(tampered.landReviewReady?.candidate).toBe(candidate);
	tampered.landReviewReady!.diffSha256 = "0".repeat(64);
	writeFileSync(live, JSON.stringify(tampered));

	const refused = await h.run("run", { ...flags, "--new-attempt": true, "--reuse-candidate": true });
	expect(refused.code).toBe(2);
	expect(String((refused.data as Record<string, unknown>)["overall"])).toContain("REFUSED");
	expect(ledgerOf(h, bead).state).toBe("BLOCKED:land-1");
	expect(mainOf(h, remote)).toBe(h.parent);
	expect(spawns(h, "-builder-")).toBe(1);

	const rebuilt = await h.run("run", { ...flags, "--new-attempt": true });
	expect(rebuilt.data.state, JSON.stringify(rebuilt.data)).toBe("CLOSED");
	expect(spawns(h, "-builder-")).toBe(2);
	expect(ledgerOf(h, bead).shas.landed).not.toBeNull();

	// A candidate whose archived base moved and whose re-parent does not apply
	// cleanly is refused with nothing landed and no rebuild.
	const h2 = await makeHarness();
	const remote2 = addOrigin(h2);
	const bead2 = "kit-reuse-conflict";
	h2.mkBead(bead2);
	const flags2 = flagsFor(h2, bead2);

	const blocked2 = await h2.run("run", flags2, LAND_FAIL);
	expect(blocked2.data.state, JSON.stringify(blocked2.data)).toBe("BLOCKED:land-1");
	expect(ledgerOf(h2, bead2).shas.candidate).not.toBeNull();

	const tipWork = join(h2.dir, "tipwork");
	mkdirSync(tipWork, { recursive: true });
	git(h2, tipWork, "clone", "-q", remote2, ".");
	writeFileSync(join(tipWork, "work.txt"), "one\nconflict\n");
	git(h2, tipWork, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "tip");
	git(h2, tipWork, "push", "-q", "origin", "HEAD:refs/heads/main");
	git(h2, h2.repo, "fetch", "-q", "origin");
	const tip = git(h2, h2.repo, "rev-parse", "refs/remotes/origin/main");
	expect(tip).not.toBe(h2.parent);

	const conflicted = await h2.run("run", { ...flags2, "--new-attempt": true, "--reuse-candidate": true });
	expect(String(conflicted.data.state)).toBe("BLOCKED:reuse-conflict");
	expect(ledgerOf(h2, bead2).shas.landed).toBeNull();
	expect(mainOf(h2, remote2)).toBe(tip);
	expect(spawns(h2, "-builder-")).toBe(1);
	expect(spawns(h2, "-reviewer-")).toBe(1);

	// main already holds the candidate's change: the re-parent applies cleanly but
	// carries nothing, so it is refused rather than landed as an empty commit.
	const h3 = await makeHarness();
	const remote3 = addOrigin(h3);
	const bead3 = "kit-reuse-already";
	h3.mkBead(bead3);
	const flags3 = flagsFor(h3, bead3);
	const blocked3 = await h3.run("run", flags3, LAND_FAIL);
	expect(blocked3.data.state, JSON.stringify(blocked3.data)).toBe("BLOCKED:land-1");
	const candidate3 = ledgerOf(h3, bead3).shas.candidate as string;
	const changed = git(h3, h3.repo, "diff", "--name-only", h3.parent, candidate3).split("\n");
	const already = moveMain(h3, remote3, (dir) => {
		for (const path of changed) {
			mkdirSync(join(dir, path, ".."), { recursive: true });
			writeFileSync(join(dir, path), git(h3, h3.repo, "show", `${candidate3}:${path}`) + "\n");
		}
	});
	const emptied = await h3.run("run", { ...flags3, "--new-attempt": true, "--reuse-candidate": true });
	expect(String(emptied.data.state)).toBe("BLOCKED:reuse-mismatch");
	expect(mainOf(h3, remote3)).toBe(already);
	expect(spawns(h3, "-builder-")).toBe(1);
	expect(spawns(h3, "-reviewer-")).toBe(1);
}, fixtureDeadlineS(480) * 1000);

// --reuse-sha (ompkit-o0c6z): a parked builder's head, reworked by the lead, is named and adopted.
const parkUsage = { input: 300_000, output: 200_000, cacheWrite: 100_000, cacheRead: 5_000_000, totalTokens: 5_600_000 };
const parkMessage = { role: "assistant", content: [{ type: "text", text: "done" }], usage: parkUsage };
const PARK = {
	OMP_BUILDER_USAGE_EVENTS: JSON.stringify([{ type: "message_end", message: parkMessage }, { type: "turn_end", message: parkMessage }, { type: "agent_end", messages: [parkMessage] }]),
	PIPELINE_BUILDER_MAX_TOKENS: "599999",
};

/** Park a fresh bead over budget and bring its private builder head into the repo; returns the head. */
async function parkedHead(h: Harness, bead: string): Promise<string> {
	h.mkBead(bead);
	const parked = await h.run("run", flagsFor(h, bead), PARK);
	expect(parked.data.state, JSON.stringify(parked.data)).toBe("PARKED:budget-exhausted");
	const ledger = ledgerOf(h, bead);
	const head = ledger.parkedBuilder?.sha;
	const checkout = ledger.checkouts.find((entry) => entry.name === ledger.parkedBuilder?.checkout)?.path;
	if (head === undefined || checkout === undefined) throw new Error("the parked run kept no builder head");
	git(h, h.repo, "fetch", "-q", checkout, `${head}:refs/review/${bead}-parked`);
	return head;
}

/** Commit `edit` on top of `from` in a scratch repo and fetch it into the fixture repo; returns the new commit. */
function commitOn(h: Harness, from: string | null, name: string, edit: (dir: string) => void, message = `named ${name}`): string {
	const work = join(h.dir, `named-${name}`);
	mkdirSync(work, { recursive: true });
	git(h, work, "init", "-q");
	if (from !== null) {
		git(h, work, "fetch", "-q", h.repo, from);
		git(h, work, "checkout", "-q", "--detach", "FETCH_HEAD");
	}
	edit(work);
	git(h, work, "add", "-A");
	git(h, work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", message);
	const sha = git(h, work, "rev-parse", "HEAD");
	git(h, h.repo, "fetch", "-q", work, `${sha}:refs/review/${name}`);
	return sha;
}

test("a named reworked candidate on a parked ledger lands without a rebuild", async () => {
	const h = await makeHarness();
	const remote = addOrigin(h);
	const bead = "kit-reuse-named";
	const head = await parkedHead(h, bead);
	expect(spawns(h, "-reviewer-")).toBe(0);
	const rework = commitOn(h, head, "rework", (dir) => writeFileSync(join(dir, "work.txt"), "one\npipeline build\nlead rework\n"), `lead rework\n\nBead: ${bead}`);

	const landed = await h.run("run", { ...flagsFor(h, bead), "--new-attempt": true, "--reuse-candidate": true, "--reuse-sha": rework });
	expect(landed.data.state, JSON.stringify(landed.data)).toBe("CLOSED");
	expect(spawns(h, "-builder-")).toBe(1);
	expect(spawns(h, "-reviewer-")).toBe(1);
	const closed = ledgerOf(h, bead);
	expect(closed.roles.builder.calls).toBe(0);
	const tip = mainOf(h, remote);
	expect(closed.shas.landed).toBe(tip);
	expect(git(h, remote, "rev-parse", `${tip}^`)).toBe(h.parent);
	expect(git(h, remote, "show", `${tip}:work.txt`)).toBe("one\npipeline build\nlead rework");
	expect(git(h, remote, "diff", "--name-only", h.parent, tip)).toBe(git(h, h.repo, "diff", "--name-only", h.parent, rework));
}, fixtureDeadlineS(240) * 1000);

test("a named candidate outside the paths or off main is refused", async () => {
	const h = await makeHarness();
	const remote = addOrigin(h);
	const bead = "kit-reuse-named-bad";
	const head = await parkedHead(h, bead);
	const flags = { ...flagsFor(h, bead), "--new-attempt": true as const, "--reuse-candidate": true as const };
	const refusedWith = async (sha: string, reason: RegExp): Promise<void> => {
		const refused = await h.run("run", { ...flags, "--reuse-sha": sha });
		expect(refused.code, JSON.stringify(refused.data)).toBe(2);
		expect(String(refused.data["overall"])).toContain("REFUSED");
		expect(JSON.stringify(refused.errors)).toMatch(reason);
		expect(ledgerOf(h, bead).state, "the parked ledger is untouched").toBe("PARKED:budget-exhausted");
		expect(mainOf(h, remote)).toBe(h.parent);
		expect(spawns(h, "-builder-")).toBe(1);
		expect(spawns(h, "-reviewer-")).toBe(0);
	};
	await refusedWith(commitOn(h, head, "unowned", (dir) => writeFileSync(join(dir, "unowned.txt"), "not this bead\n")), /outside the bead: unowned\.txt/);
	await refusedWith(h.parent, /already on main/);
	await refusedWith(commitOn(h, null, "orphan", (dir) => writeFileSync(join(dir, "work.txt"), "unrelated history\n")), /shares no history/);
	// The bead's current paths decide, not the archived ledger's: narrow the bead and its own parked head escapes.
	const row = h.beadFile(bead);
	const before = readFileSync(row, "utf8");
	const narrowed = before.replace("paths: work.txt src/work.txt ", "paths: work.txt ");
	expect(narrowed).not.toBe(before);
	writeFileSync(row, narrowed);
	await refusedWith(head, /outside the bead: src\/work\.txt/);
	const unpaired = await h.run("run", { ...flagsFor(h, bead), "--new-attempt": true, "--reuse-sha": head });
	expect(String(unpaired.data["overall"])).toContain("REFUSED");
	expect(JSON.stringify(unpaired.errors)).toMatch(/--reuse-sha needs --new-attempt --reuse-candidate/);
	expect(spawns(h, "-builder-")).toBe(1);

	// A named commit the format gate would send back for rework (no `Bead:` trailer) is refused, never rebuilt.
	const h2 = await makeHarness();
	const remote2 = addOrigin(h2);
	const bead2 = "kit-reuse-named-fmt";
	const head2 = await parkedHead(h2, bead2);
	const untrailed = commitOn(h2, head2, "untrailed", (dir) => writeFileSync(join(dir, "work.txt"), "one\npipeline build\nlead rework\n"), "lead rework without a trailer");
	const malformed = await h2.run("run", { ...flagsFor(h2, bead2), "--new-attempt": true, "--reuse-candidate": true, "--reuse-sha": untrailed });
	expect(String(malformed.data.state), JSON.stringify(malformed.data)).toBe("BLOCKED:reuse-format");
	expect(mainOf(h2, remote2)).toBe(h2.parent);
	expect(spawns(h2, "-builder-")).toBe(1);
	expect(spawns(h2, "-reviewer-")).toBe(0);
}, fixtureDeadlineS(360) * 1000);

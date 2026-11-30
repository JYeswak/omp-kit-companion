// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { chmodSync, existsSync, mkdirSync, readFileSync, truncateSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";
import { LAND_DEFAULT_TIMEOUT_MS, cliPath, command, commandEnvironment, expectLandSchema, fixture, git, remoteHead, responseCode, scratch, stringEnvironment } from "./private-index-land.helpers.ts";
import { disposalGate, type InspectDeps, type LivenessDeps, type OwnedScratchRow, type SeatIdentity } from "../../src/scratch.ts";
import { landScratchNotice, scratchOwedUnderRepo } from "../../src/land.ts";
import { LAND_RUN_FLOOR_MS } from "./land-deadline.helpers.ts";

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

// LANDFINDINGS1 (ompkit-1ra0d.141): a stale restore is refused before any
// commit exists, and a deliberate revert naming the restored commit lands.
/** Advance owned.txt past the fixture seed, then restore the superseded bytes in the worktree. */
function staleRestoreSetup(): { work: string; fakeBin: string; seed: string; base: string } {
	const { work, fakeBin } = fixture();
	const seed = remoteHead(work);
	writeFileSync(join(work, "owned.txt"), "newer bytes\n");
	git(work, ["add", "--", "owned.txt"]);
	git(work, ["commit", "-m", "newer owned bytes [test]"]);
	git(work, ["push", "origin", "HEAD:refs/heads/main"]);
	const base = remoteHead(work);
	expect(base).not.toBe(seed);
	writeFileSync(join(work, "owned.txt"), git(work, ["show", `${seed}:owned.txt`]));
	return { work, fakeBin, seed, base };
}

const staleRestoreHold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];

test("LANDFINDINGS1 a stale restore without a Revert trailer is refused with no commit on local main", () => {
	const { work, fakeBin, base } = staleRestoreSetup();
	const refsBefore = git(work, ["for-each-ref"]);
	const statusBefore = git(work, ["status", "--porcelain"]);
	const run = command(work, ["--paths", "owned.txt", "--message", "feat(land): restore old bytes [test]", "--apply", "--yes"], staleRestoreHold, { amDir: fakeBin });
	expect(run.status, JSON.stringify(run.body)).toBe(1);
	expect(responseCode(run.body)).toBe("LAND_STALE_RESTORE");
	const message = (run.body.errors as { message?: string }[])[0]?.message ?? "";
	expect(message).toContain("no candidate was committed");
	expectLandSchema(run.body.data);
	// A refusal before anything was committed carries no commit field at all.
	expect(run.body.data).toMatchObject({ overall: "REFUSED" });
	expect("commit" in (run.body.data as Record<string, unknown>)).toBe(false);
	// No reflog-only candidate: every ref is untouched, the index is
	// unchanged (no intent-to-add entries), and the worktree keeps the
	// attempted bytes.
	expect(git(work, ["for-each-ref"])).toBe(refsBefore);
	expect(git(work, ["status", "--porcelain"])).toBe(statusBefore);
	expect(git(work, ["rev-parse", "refs/heads/main"]).trim()).toBe(base);
	expect(remoteHead(work)).toBe(base);
	expect(readFileSync(join(work, "owned.txt"), "utf8")).toBe("base owned\n");
});

test("LANDFINDINGS1 a stale restore of an untracked path is refused without touching the index", () => {
	const { work, fakeBin } = fixture();
	const seed = remoteHead(work);
	git(work, ["rm", "--", "owned.txt"]);
	git(work, ["commit", "-m", "remove owned [test]"]);
	git(work, ["push", "origin", "HEAD:refs/heads/main"]);
	const base = remoteHead(work);
	expect(base).not.toBe(seed);
	// The removed bytes come back as a purely untracked file.
	writeFileSync(join(work, "owned.txt"), git(work, ["show", `${seed}:owned.txt`]));
	expect(git(work, ["status", "--porcelain"])).toBe("?? owned.txt\n");
	const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
	const run = command(work, ["--paths", "owned.txt", "--message", "feat(land): restore removed bytes [test]", "--apply", "--yes"], hold, { amDir: fakeBin });
	expect(run.status, JSON.stringify(run.body)).toBe(1);
	expect(responseCode(run.body)).toBe("LAND_STALE_RESTORE");
	expectLandSchema(run.body.data);
	expect(run.body.data).toMatchObject({ overall: "REFUSED" });
	expect("commit" in (run.body.data as Record<string, unknown>)).toBe(false);
	expect(git(work, ["rev-parse", "refs/heads/main"]).trim()).toBe(base);
	expect(remoteHead(work)).toBe(base);
	// Still purely untracked: no intent-to-add entry was left behind.
	const status = git(work, ["status", "--porcelain"]);
	expect(status).toContain("?? owned.txt");
	expect(status.split("\n").filter((line) => line.startsWith(" A"))).toEqual([]);
});

test("LANDFINDINGS1 a deliberate revert with a Revert trailer lands through the verb", () => {
	const { work, fakeBin, seed } = staleRestoreSetup();
	const run = command(work, ["--paths", "owned.txt", "--message", `feat(land): revert owned bytes [test]\n\nRevert: ${seed}`, "--apply", "--yes"], staleRestoreHold, {
		amDir: fakeBin, timeoutMs: LAND_RUN_FLOOR_MS,
	});
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; commit: string; candidate_sha: string; pushed_sha: string; base: string };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(typeof data.candidate_sha).toBe("string");
	expect(data.pushed_sha).toBe(data.candidate_sha);
	expect(remoteHead(work)).toBe(data.candidate_sha);
	expect(git(work, ["show", `${data.candidate_sha}:owned.txt`])).toBe("base owned\n");
	// A subject line that merely mentions reverting is not a trailer: it still refuses without committing.
	writeFileSync(join(work, "owned.txt"), "newer bytes\n");
	const refused = command(work, ["--paths", "owned.txt", "--message", `feat(land): revert owned bytes to ${seed} [test]`, "--apply", "--yes"], staleRestoreHold, { amDir: fakeBin });
	expect(refused.status, JSON.stringify(refused.body)).toBe(1);
	expect(responseCode(refused.body)).toBe("LAND_STALE_RESTORE");
	expect(refused.body.data).toMatchObject({ overall: "REFUSED" });
	expect("commit" in (refused.body.data as Record<string, unknown>)).toBe(false);
});

test("LANDFINDINGS1 a deliberate rewrite with a Supersedes line lands through the verb", () => {
	const { work, fakeBin, seed } = staleRestoreSetup();
	const run = command(work, ["--paths", "owned.txt", "--message", `feat(land): rewrite owned bytes [test]\n\nSupersedes: ${seed}`, "--apply", "--yes"], staleRestoreHold, {
		amDir: fakeBin, timeoutMs: LAND_RUN_FLOOR_MS,
	});
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; candidate_sha: string; pushed_sha: string };
	expectLandSchema(run.body.data);
	expect(data.overall).toBe("PUSHED");
	expect(data.pushed_sha).toBe(data.candidate_sha);
	expect(remoteHead(work)).toBe(data.candidate_sha);
	expect(git(work, ["show", `${data.candidate_sha}:owned.txt`])).toBe("base owned\n");
});

test("LANDFINDINGS1-scratch publication ignores unreleased scratch under another checkout of the same repository", () => {
	const n = globalThis.fixtureNumber++;
	const landingRepo = join(scratch, `landf-landing-${n}`);
	const otherRepo = join(scratch, `landf-other-${n}`);
	const landingRoot = join(landingRepo, "var", "agent-tmp");
	const otherRoot = join(otherRepo, "var", "agent-tmp");
	const landingOwed = join(landingRoot, "work.61001");
	const otherOwed = join(otherRoot, "work.61002");
	for (const dir of [landingOwed, otherOwed]) mkdirSync(dir, { recursive: true });
	const agent = "LandSeat";
	const session = "01a156d7-e2c8-732e-abf4-e0333e62902b";
	const ownerText = (pid: number, repo: string) =>
		`pid=${pid}\nprocess_start=Mon Oct  5 13:27:00 2026\nlabel=work\nrepo=${repo}\ncreated_at=2026-10-20T05:00:00Z\nargv0=test\nagent=${agent}\nsession=${session}\n`;
	writeFileSync(join(landingOwed, ".owner"), ownerText(61001, landingRepo));
	writeFileSync(join(otherOwed, ".owner"), ownerText(61002, otherRepo));
	// No such pid: the probe reports every owner dead.
	const liveness: LivenessDeps = { signalAlive: () => false, psVisible: () => false, processStart: () => null,
		probe: (owner) => ({ state: "dead", evidence: { pid: owner.pid, recorded_start: owner.start, observed_start: null, stat: null, signal0: "esrch", reason: "planted: no such pid" } }) };
	const callerSeat = (): SeatIdentity => ({ agent, sessions: [session], main: session });
	const deps: InspectDeps = { liveness, run: () => ({ code: 1, stdout: "", stderr: "" }), now: Date.parse("2026-11-11T00:00:00Z"), callerSeat };
	const savedRoots = process.env.OMP_KIT_SCRATCH_ROOTS;
	const savedState = process.env.XDG_STATE_HOME;
	const home = join(scratch, `landf-home-${n}`);
	mkdirSync(join(home, "state"), { recursive: true });
	process.env.OMP_KIT_SCRATCH_ROOTS = [landingRoot, otherRoot].join(delimiter);
	process.env.XDG_STATE_HOME = join(home, "state");
	try {
		// The raw census charges both checkouts: unscoped, the other checkout's dir would be judged too.
		const gate = disposalGate(home, "push", deps);
		expect(gate.unproven).toBe(false);
		expect(gate.decision).toBe("refuse");
		expect(gate.owed.map((row) => row.dir).sort()).toEqual([landingOwed, otherOwed].sort());
		// Publication scopes to the landing repo: the other checkout's dir is never its notice.
		const scoped = scratchOwedUnderRepo(gate.owed, landingRepo);
		expect(scoped.map((row) => row.dir)).toEqual([landingOwed]);
		expect(scratchOwedUnderRepo(gate.owed, otherRepo).map((row) => row.dir)).toEqual([otherOwed]);
		const rows: OwnedScratchRow[] = gate.owed;
		expect(scratchOwedUnderRepo(rows, join(scratch, `landf-missing-${n}`))).toEqual([]);
	} finally {
		if (savedRoots === undefined) delete process.env.OMP_KIT_SCRATCH_ROOTS;
		else process.env.OMP_KIT_SCRATCH_ROOTS = savedRoots;
		if (savedState === undefined) delete process.env.XDG_STATE_HOME;
		else process.env.XDG_STATE_HOME = savedState;
	}
});

test("push scratch census reads only the landing repo root and preserves the notice", () => {
	const home = join(scratch, `land-census-${globalThis.fixtureNumber++}`);
	const landingRepo = join(home, "Developer", "landing");
	const landingRoot = join(landingRepo, "var", "agent-tmp");
	const landingOwed = join(landingRoot, "work.61001");
	const otherRoot = join(home, "Developer", "other", "var", "agent-tmp");
	const otherOwed = join(otherRoot, "work.61002");
	const agent = "LandSeat";
	const session = "01a156d7-e2c8-732e-abf4-e0333e62902b";
	for (const [dir, pid, repo] of [[landingOwed, 61001, landingRepo], [otherOwed, 61002, join(home, "Developer", "other")]] as const) {
		mkdirSync(join(dir, "payload"), { recursive: true });
		writeFileSync(join(dir, ".owner"), `pid=${pid}\nprocess_start=Mon Oct  5 13:27:00 2026\nlabel=work\nrepo=${repo}\ncreated_at=2026-10-20T05:00:00Z\nargv0=test\nagent=${agent}\nsession=${session}\n`);
	}
	const large = join(otherOwed, "payload", "large");
	writeFileSync(large, "");
	truncateSync(large, 64 * 1024 * 1024);
	const liveness: LivenessDeps = { signalAlive: () => false, psVisible: () => false, processStart: () => null,
		probe: (owner) => ({ state: "dead", evidence: { pid: owner.pid, recorded_start: owner.start, observed_start: null, stat: null, signal0: "esrch", reason: "planted: no such pid" } }) };
	const deps: InspectDeps = { liveness, run: () => ({ code: 1, stdout: "", stderr: "" }), callerSeat: () => ({ agent, sessions: [session], main: session }) };
	const savedRoots = process.env.OMP_KIT_SCRATCH_ROOTS;
	const savedState = process.env.XDG_STATE_HOME;
	process.env.OMP_KIT_SCRATCH_ROOTS = [landingRoot, otherRoot].join(delimiter);
	process.env.XDG_STATE_HOME = join(home, "state");
	const reads = spyOn(fs, "readdirSync");
	try {
		const notice = landScratchNotice(home, landingRepo, deps);
		expect(reads.mock.calls.map(([path]) => path)).toEqual([landingRoot]);
		expect(notice).toBe(`SCRATCH_DISPOSAL_NOTICE: 1 undisposed scratch dir(s) under the landing repo: ${landingOwed} (unreleased, bin unbinned). The push proceeded; release each with omp-kit scratch release DIR --bin throwaway|evidence|promote.`);
	} finally {
		reads.mockRestore();
		if (savedRoots === undefined) delete process.env.OMP_KIT_SCRATCH_ROOTS;
		else process.env.OMP_KIT_SCRATCH_ROOTS = savedRoots;
		if (savedState === undefined) delete process.env.XDG_STATE_HOME;
		else process.env.XDG_STATE_HOME = savedState;
	}
});


/** GITLOCK1 two-land rig: a pre-commit hook whose first arrival holds the
 * commit (and the wrapper's flock with it) until the test writes `release`,
 * so the second land provably queues behind the first. Whichever land reaches
 * the hook first holds; assertions match lands by path, never by start order. */
function gitlockTwoLandSetup(): { work: string; fakeBin: string; seed: string; barrier: string } {
	const { work, fakeBin } = fixture();
	const seed = remoteHead(work);
	writeFileSync(join(work, "owned.txt"), "gitlock owned bytes\n");
	writeFileSync(join(work, "peer.txt"), "gitlock peer bytes\n");
	const barrier = join(work, "gitlock-barrier");
	mkdirSync(barrier);
	const waitS = Math.ceil(fixtureDeadlineS(300));
	writeFileSync(join(work, ".git", "hooks", "pre-commit"),
		`#!/bin/sh\nB="${barrier}"\nif mkdir "$B/claimed" 2>/dev/null; then\n: > "$B/arrived"\nEND=$(( $(date +%s) + ${waitS} ))\nwhile [ ! -e "$B/release" ] && [ "$(date +%s)" -lt "$END" ]; do sleep 1; done\nexit 0\nfi\nexit 0\n`);
	chmodSync(join(work, ".git", "hooks", "pre-commit"), 0o755);
	return { work, fakeBin, seed, barrier };
}

// Both lands share one Board seed per project, so each call seeds the holds of both paths: seeding only its own path would
// replace the other land's hold and that land would refuse RESERVATION_REQUIRED.
function gitlockEnv(work: string, fakeBin: string, extra?: Record<string, string>): Record<string, string> {
	const holds = ["owned.txt", "peer.txt"].map((path) => ({ agent: "DarkFern", path, exclusive: true, remaining_seconds: 3600 }));
	return stringEnvironment(commandEnvironment(work, holds, { amDir: fakeBin, gitEnv: extra }));
}

function gitlockArgv(path: string, message: string): string[] {
	return ["bun", cliPath, "land", "--paths", path, "--message", message, "--apply", "--yes", "--json"];
}

/** Live wrapper processes for this run's two lands, matched by the per-run queue timeout in their argv. */
function gitlockWrappersAlive(work: string, timeoutTag: string): number {
	const found = runFixture(["pgrep", "-f", `kit-commit.py.*--flock-timeout ${timeoutTag}`], { cwd: work, floor_s: 10 });
	if (found.rc !== 0) return 0;
	return new TextDecoder().decode(found.stdout).trim().split("\n").filter((line) => line.trim().length > 0).length;
}

async function gitlockPoll(seen: () => boolean, timeoutMs: number): Promise<boolean> {
	const until = Date.now() + timeoutMs;
	for (;;) {
		if (seen()) return true;
		if (Date.now() >= until) return false;
		// Poll step on the platform clock: hook files and live wrapper
		// processes appear only there, so fake timers cannot advance them.
		const { promise, resolve } = Promise.withResolvers<void>();
		setTimeout(resolve, 100);
		await promise;
	}
}

function parseLandResponse(finished: { rc: number | null; stdout: Uint8Array }): { status: number; body: Record<string, unknown> } {
	const body = JSON.parse(new TextDecoder().decode(finished.stdout)) as Record<string, unknown>;
	return { status: finished.rc === null || finished.rc < 0 ? 1 : finished.rc, body };
}

test("GITLOCK1 two concurrent lands serialize on the commit lock without index-lock errors", async () => {
	const { work, fakeBin, barrier } = gitlockTwoLandSetup();
	const ownedMessage = "feat(land): gitlock owned [test]\n\nBead: gitlock-fixture";
	const peerMessage = "feat(land): gitlock peer [test]\n\nBead: gitlock-fixture";
	const queueTimeout = String(200 + (process.pid % 700));
	const ownedP = runFixtureAsync(gitlockArgv("owned.txt", ownedMessage), { cwd: work, env: gitlockEnv(work, fakeBin, { OMP_KIT_LAND_COMMIT_FLOCK_TIMEOUT_S: queueTimeout }), floor_s: 300 });
	const peerP = runFixtureAsync(gitlockArgv("peer.txt", peerMessage), { cwd: work, env: gitlockEnv(work, fakeBin, { OMP_KIT_LAND_COMMIT_FLOCK_TIMEOUT_S: queueTimeout }), floor_s: 300 });
	expect(await gitlockPoll(() => existsSync(join(barrier, "arrived")), Math.round(fixtureDeadlineS(60) * 1000))).toBe(true);
	// Both wrappers are alive while the holder still waits for release:
	// the second land reached the serializer and necessarily queued.
	expect(await gitlockPoll(() => gitlockWrappersAlive(work, queueTimeout) >= 2, Math.round(fixtureDeadlineS(60) * 1000))).toBe(true);
	// Grace after both wrappers are observed alive: a live wrapper still
	// runs imports and rev-parse before its first flock attempt, and that
	// prefix exists only on the platform clock.
	const { promise: grace, resolve: releaseGrace } = Promise.withResolvers<void>();
	setTimeout(releaseGrace, Math.round(fixtureDeadlineS(5) * 1000));
	await grace;
	writeFileSync(join(barrier, "release"), "go\n");
	const [ownedRun, peerRun] = await Promise.all([ownedP, peerP]);
	expect(ownedRun.timed_out).toBe(false);
	expect(peerRun.timed_out).toBe(false);
	const owned = parseLandResponse(ownedRun);
	const peer = parseLandResponse(peerRun);
	expect(JSON.stringify(owned.body)).not.toContain("index.lock");
	expect(JSON.stringify(peer.body)).not.toContain("index.lock");
	// Exactly one land published; the queuer committed through the serializer
	// but its parent had moved, so it carries a clean mismatch refusal naming
	// the saved candidate instead of a lock collision.
	const outcomes = [
		{ name: "owned", run: owned, message: ownedMessage, path: "owned.txt" },
		{ name: "peer", run: peer, message: peerMessage, path: "peer.txt" },
	];
	const pushed = outcomes.filter(({ run: outcome }) => outcome.status === 0);
	const refused = outcomes.filter(({ run: outcome }) => outcome.status !== 0);
	expect(pushed).toHaveLength(1);
	expect(refused).toHaveLength(1);
	expectLandSchema(pushed[0]!.run.body.data);
	expect((pushed[0]!.run.body.data as { overall: string }).overall).toBe("PUSHED");
	expect(responseCode(refused[0]!.run.body)).toBe("LAND_ACTUAL_PARENT_MISMATCH");
	const saved = refused[0]!.run.body.data as { commit: string; candidate_sha: string };
	expect(typeof saved.candidate_sha).toBe("string");
	expect(git(work, ["rev-parse", "refs/heads/main"]).trim()).toBe(saved.candidate_sha);
	// Both commits stacked on shared main in order with every peer byte
	// intact: the queuer's save sits directly atop the published commit, so
	// the serializer queued the two contenders instead of colliding them.
	const names = git(work, ["log", "--format=%s", "-n", "2"]).trim().split("\n");
	expect(names).toEqual([refused[0]!.message.split("\n")[0], pushed[0]!.message.split("\n")[0]]);
	const tip = git(work, ["rev-parse", "HEAD"]).trim();
	expect(git(work, ["show", `${tip}:owned.txt`])).toBe("gitlock owned bytes\n");
	expect(git(work, ["show", `${tip}:peer.txt`])).toBe("gitlock peer bytes\n");
}, Math.round(fixtureDeadlineS(600) * 1000));

test("GITLOCK1 a queued land past its flock timeout refuses naming the wait and commits nothing", async () => {
	const { work, fakeBin, seed, barrier } = gitlockTwoLandSetup();
	const holderP = runFixtureAsync(gitlockArgv("owned.txt", "feat(land): gitlock owned [test]"),
		{ cwd: work, env: gitlockEnv(work, fakeBin), floor_s: 300 });
	holderP.then(() => {}, () => {});
	expect(await gitlockPoll(() => existsSync(join(barrier, "arrived")), Math.round(fixtureDeadlineS(60) * 1000))).toBe(true);
	// The holder is inside its commit, so this land cannot reach its own:
	// with a short queue bound it refuses naming the wait instead of
	// publishing around the serializer. The refusal proves the attempt
	// landed inside the hold, so no process poll is needed before releasing.
	const refusedRun = await runFixtureAsync(gitlockArgv("peer.txt", "feat(land): gitlock peer [test]"),
		{ cwd: work, env: gitlockEnv(work, fakeBin, { OMP_KIT_LAND_COMMIT_FLOCK_TIMEOUT_S: "8" }), floor_s: 180 });
	expect(refusedRun.timed_out).toBe(false);
	const refused = parseLandResponse(refusedRun);
	expect(refused.status, JSON.stringify(refused.body)).toBe(1);
	expect(responseCode(refused.body)).toBe("COMMIT_CREATION_REFUSED");
	expectLandSchema(refused.body.data);
	expect(String((refused.body.errors as { message?: string }[])[0]?.message)).toContain("timed out");
	writeFileSync(join(barrier, "release"), "go\n");
	// Nothing was committed for the refused path: the holder's bytes are the
	// only new commit, the refused bytes stay in the worktree, and the remote
	// has not moved yet.
	expect(git(work, ["log", "--format=%s"]).trim().split("\n")).not.toContain("feat(land): gitlock peer [test]");
	expect(remoteHead(work)).toBe(seed);
	expect(readFileSync(join(work, "peer.txt"), "utf8")).toBe("gitlock peer bytes\n");
	const holder = parseLandResponse(await holderP);
	expect(holder.status, JSON.stringify(holder.body)).toBe(0);
	expect((holder.body.data as { overall: string }).overall).toBe("PUSHED");
}, Math.round(fixtureDeadlineS(600) * 1000));

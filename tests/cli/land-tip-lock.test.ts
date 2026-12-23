/** LANDLOCKSELF1: one land publishes at a time; the refusal names the holder, never a bare "busy". */
// Affected-test source dependencies: src/land.ts
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { convergePublishedTip } from "../../src/converge.ts";
import { acquireLandTipLock } from "../../src/land.ts";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { exactParentRun, exactParentSetup } from "./land-exact-parent.helpers.ts";
import { cliPath, commandEnvironment, git, remoteHead, responseCode } from "./private-index-land.helpers.ts";

const lockPath = (dir: string) => join(dir, ".git", "omp-kit", "land-tip.lock");

async function repo(): Promise<string> {
	const dir = ownedTmp("land-tip-lock").path;
	const init = await run(["git", "init", "-q", dir], { deadline_s: fixtureDeadlineS(10) });
	if (init.rc !== 0) throw new Error(new TextDecoder().decode(init.stderr));
	return dir;
}

test("a free lock is taken and released", async () => {
	const dir = await repo();
	const lock = await acquireLandTipLock(dir, "fixture", 1000);
	expect("release" in lock).toBe(true);
	if ("release" in lock) lock.release();
	// The release must remove the file: a swallowed removal leaves the second acquire waiting on its own pid.
	expect(existsSync(lockPath(dir))).toBe(false);
	const again = await acquireLandTipLock(dir, "fixture", 1000);
	expect("release" in again).toBe(true);
	if ("release" in again) again.release();
	expect(existsSync(lockPath(dir))).toBe(false);
});

test("planted: a live holder refuses, naming its owner, pid and start", async () => {
	const dir = await repo();
	const held = await acquireLandTipLock(dir, "node-a", 1000);
	expect("release" in held).toBe(true);
	const second = await acquireLandTipLock(dir, "node-b", 75);
	expect("refusal" in second).toBe(true);
	if ("refusal" in second) {
		const error = second.refusal.errors?.[0];
		expect(error?.code).toBe("LAND_TIP_LOCK_TIMEOUT");
		expect(error?.message).toContain("node-a");
		expect(error?.message).toContain(String(process.pid));
		expect(error?.message).toContain(`since ${JSON.parse(readFileSync(lockPath(dir), "utf8")).since}`);
	}
	if ("release" in held) held.release();
	expect(existsSync(lockPath(dir))).toBe(false);
});

test("planted: a dead holder is reclaimed rather than blocking", async () => {
	const dir = await repo();
	mkdirSync(join(dir, ".git", "omp-kit"), { recursive: true });
	writeFileSync(lockPath(dir), JSON.stringify({ pid: 999_999_999, owner: "gone", since: "2026-12-09T00:00:00Z" }));
	const lock = await acquireLandTipLock(dir, "fixture", 1000);
	expect("release" in lock).toBe(true);
	if ("release" in lock) lock.release();
	expect(existsSync(lockPath(dir))).toBe(false);
});

test("planted: a live land still excludes a contender if its holder record is truncated", async () => {
	const dir = await repo();
	const held = await acquireLandTipLock(dir, "node-a", 1000);
	if ("refusal" in held) throw new Error(JSON.stringify(held.refusal));
	const path = lockPath(dir);
	const record = readFileSync(path, "utf8");
	try {
		writeFileSync(path, "");
		const contender = await acquireLandTipLock(dir, "node-b", 0);
		if ("release" in contender) {
			contender.release();
			throw new Error("a contender acquired the tip while the first land still held it");
		}
		expect(contender.refusal.errors?.[0]?.code).toBe("LAND_TIP_LOCK_TIMEOUT");
	} finally {
		writeFileSync(path, record);
		held.release();
	}
});

test("planted: a release does not remove another acquisition's record", async () => {
	const dir = await repo();
	const held = await acquireLandTipLock(dir, "node-a", 1000);
	if ("refusal" in held) throw new Error(JSON.stringify(held.refusal));
	const replacement = JSON.stringify({ pid: process.pid, owner: "node-b", token: "replacement", since: new Date().toISOString() });
	try {
		writeFileSync(lockPath(dir), replacement);
	} finally {
		held.release();
	}
	expect(readFileSync(lockPath(dir), "utf8")).toBe(replacement);
});

function tipEvents(work: string) {
	const path = join(work, ".git", "omp-kit", "land-tip-events.jsonl");
	return readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
}

test("exact-parent records the candidate and base for both a publish and a refused stale tip", () => {
	const setup = exactParentSetup();
	git(setup.work, ["switch", "-q", "-c", "competing", setup.base]);
	writeFileSync(join(setup.work, "reviewed.txt"), "a competing change\n");
	git(setup.work, ["add", "--", "reviewed.txt"]);
	git(setup.work, ["commit", "-qm", "Competing change [test]"]);
	const competing = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);

	const published = exactParentRun(setup, setup.reviewed);
	expect(published.status, JSON.stringify(published.body)).toBe(0);
	expect(existsSync(lockPath(setup.work))).toBe(false);
	const refused = exactParentRun(setup, competing);
	expect(responseCode(refused.body)).toBe("LAND_EXACT_PARENT_REBASE_CONFLICT");
	expect(existsSync(lockPath(setup.work))).toBe(false);
	expect(remoteHead(setup.work)).toBe(setup.reviewed);
	const rows = tipEvents(setup.work).filter((row) => row.event === "PUBLISHED" || row.event === "NOT_TIP");
	expect(rows).toEqual([
		expect.objectContaining({ event: "PUBLISHED", candidate: setup.reviewed, base: setup.base, mode: "exact-parent" }),
		expect.objectContaining({ event: "NOT_TIP", candidate: competing, base: setup.reviewed, parent: setup.base }),
	]);
	for (const row of rows) expect(row.elapsed_ms as number).toBeGreaterThan(0);
}, fixtureDeadlineS(30) * 1000);

test("PRBRANCH1 catch-up never fetches: a stale tracking ref still fast-forwards local main onto the verified candidate", () => {
	const setup = exactParentSetup();
	const { work, fakeBin, reviewed } = setup;
	// The tracking ref deliberately lacks the candidate: a cached-origin plan would read AHEAD and apply
	// nothing, which is the failure the contract names.
	git(work, ["update-ref", "refs/remotes/origin/main", setup.base]);
	const log = join(fakeBin, "git-calls");
	writeFileSync(log, "");
	const realGit = Bun.which("git");
	if (realGit === null) throw new Error("Git required");
	writeFileSync(join(fakeBin, "git"), `#!/bin/sh
for arg in "$@"; do
  case "$arg" in fetch|push) printf '%s %s\\n' "$arg" "$(date +%s%N)" >> ${JSON.stringify(log)} ;; esac
done
exec ${JSON.stringify(realGit)} "$@"
`, { mode: 0o700 });
	const result = exactParentRun(setup, reviewed);
	expect(result.status, JSON.stringify(result.body)).toBe(0);
	const data = result.body.data as Record<string, unknown>;
	expect(data.pushed_sha).toBe(reviewed);
	const catchUp = data.local_reconcile as Record<string, unknown> | undefined;
	expect(catchUp?.applied, JSON.stringify(catchUp)).toBe(true);
	// Local main now contains the exact hosted candidate (a merge, because local main keeps its held commits),
	// and no fetch followed the publication push.
	expect(git(work, ["merge-base", "--is-ancestor", reviewed, "main"]).trim()).toBe("");
	const calls = readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(line => line.split(" ")[0]);
	const lastPush = calls.lastIndexOf("push");
	expect(lastPush, "the land pushed").toBeGreaterThanOrEqual(0);
	expect(calls.slice(lastPush).filter(call => call === "fetch"), "no fetch after the push").toEqual([]);
}, fixtureDeadlineS(60) * 1000);

test("PRBRANCH1 catch-up defers on peer dirt instead of overwriting it", async () => {
	const setup = exactParentSetup();
	const { work, fakeBin, copyRoot, reviewed } = setup;
	const realGit = Bun.which("git");
	if (realGit === null) throw new Error("Git required");
	const markers = join(copyRoot, "peer");
	mkdirSync(markers);
	writeFileSync(join(fakeBin, "git"), `#!/bin/sh
if [ "\${PEER_DIRT_FIRST:-}" = 1 ]; then
  if [ "$3" = ls-remote ] && [ "$5" = refs/heads/main ]; then
    : > "$PEER_DIRT_MARKERS/readback"
    while [ ! -f "$PEER_DIRT_MARKERS/readback-go" ]; do sleep .02; done
  fi
fi
exec ${JSON.stringify(realGit)} "$@"
`, { mode: 0o700 });
	const env = commandEnvironment(work, setup.hold, { amDir: fakeBin, gitEnv: setup.env });
	const run = runFixtureAsync(
		["bun", cliPath, "land", "--exact-parent", reviewed, "--apply", "--yes", "--json"],
		{ cwd: work, env: { ...env, PEER_DIRT_MARKERS: markers, PEER_DIRT_FIRST: "1" }, floor_s: 40, label: "exact-parent land with peer dirt" },
	);
	const waitFor = async (label: string, ready: () => boolean) => {
		const end = performance.now() + fixtureDeadlineS(18) * 1000;
		while (!ready() && performance.now() < end) await Bun.sleep(20);
		expect(ready(), label).toBe(true);
	};
	try {
		await waitFor("land is at the hosted verification boundary", () => existsSync(join(markers, "readback")));
		// A peer stages a different version of a path the candidate changes, after the private checkout
		// exists; the local catch-up must not touch it.
		writeFileSync(join(work, "reviewed.txt"), "peer staged bytes\n");
		git(work, ["add", "--", "reviewed.txt"]);
		writeFileSync(join(markers, "readback-go"), "");
	} finally {
		writeFileSync(join(markers, "readback-go"), "");
	}
	const peerIndex = git(work, ["ls-files", "-s", "--", "reviewed.txt"]).trim();
	const outcome = await run;
	const body = JSON.parse(new TextDecoder().decode(outcome.stdout));
	expect(outcome.rc, JSON.stringify(body)).toBe(0);
	expect(body.data.pushed_sha).toBe(reviewed);
	const catchUp = body.data.local_reconcile as Record<string, unknown> | undefined;
	expect(catchUp?.applied, JSON.stringify(catchUp)).toBe(false);
	expect(String(catchUp?.reason)).toContain("OVERLAP");
	expect(git(work, ["ls-files", "-s", "--", "reviewed.txt"]).trim(), "peer index entry unchanged").toBe(peerIndex);
	expect(readFileSync(join(work, "reviewed.txt"), "utf8"), "peer worktree bytes unchanged").toBe("peer staged bytes\n");
}, fixtureDeadlineS(60) * 1000);

test("SAVEFAST2 holds publication through hosted readback but not canonical catch-up", async () => {
	const setup = exactParentSetup();
	const { work, fakeBin, copyRoot, reviewed } = setup;
	git(work, ["switch", "-q", "-c", "second", reviewed]);
	writeFileSync(join(work, "second.txt"), "second reviewed bytes\n");
	git(work, ["add", "--", "second.txt"]);
	git(work, ["commit", "-qm", "feat(land): next reviewed candidate [test]"]);
	const second = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["switch", "-q", "main"]);
	setup.hold.push({ agent: "DarkFern", path: "second.txt", exclusive: true, remaining_seconds: 3600 });
	const realGit = Bun.which("git");
	if (realGit === null) throw new Error("Git required");
	const markers = join(copyRoot, "rendezvous");
	mkdirSync(markers);
	writeFileSync(join(fakeBin, "git"), `#!/bin/sh
if [ "\${SAVEFAST2_FIRST:-}" = 1 ]; then
  if [ "$3" = ls-remote ] && [ "$5" = refs/heads/main ]; then
    : > "$SAVEFAST2_MARKERS/readback"
    while [ ! -f "$SAVEFAST2_MARKERS/readback-go" ]; do sleep .02; done
    ${JSON.stringify(realGit)} "$@" || exit $?
    : > "$SAVEFAST2_MARKERS/verified"
    exit 0
  fi
  if [ "$2" = "$SAVEFAST2_REPO" ] && [ "$3 $4 $5" = "hash-object -w --stdin" ] && [ -f "$SAVEFAST2_MARKERS/verified" ]; then
    : > "$SAVEFAST2_MARKERS/catch-up"
    while [ ! -f "$SAVEFAST2_MARKERS/catch-up-go" ]; do sleep .02; done
  fi
fi
exec ${JSON.stringify(realGit)} "$@"
`, { mode: 0o700 });
	const env = commandEnvironment(work, setup.hold, { amDir: fakeBin, gitEnv: setup.env });
	const startLand = (candidate: string, first: boolean) => runFixtureAsync(
		["bun", cliPath, "land", "--exact-parent", candidate, "--apply", "--yes", "--json"],
		{ cwd: work, env: { ...env, SAVEFAST2_REPO: work, SAVEFAST2_MARKERS: markers, SAVEFAST2_FIRST: first ? "1" : "0" },
			floor_s: 40, label: first ? "first exact-parent land" : "second exact-parent land" },
	);
	// Rendezvous with real child process markers, not a sleep chosen to guess progress.
	const waitFor = async (label: string, ready: () => boolean) => {
		const end = performance.now() + fixtureDeadlineS(18) * 1000;
		while (!ready() && performance.now() < end) await Bun.sleep(20);
		expect(ready(), label).toBe(true);
	};
	const runs = [startLand(reviewed, true)];
	try {
		await waitFor("first push is at the hosted verification boundary", () => existsSync(join(markers, "readback")));
		const tooSoon = await acquireLandTipLock(work, "pre-hosted-readback", 0);
		if ("release" in tooSoon) {
			tooSoon.release();
			throw new Error("publication lock admitted a peer before exact hosted readback");
		}
		expect(tooSoon.refusal.errors?.[0]?.code).toBe("LAND_TIP_LOCK_TIMEOUT");
		writeFileSync(join(markers, "readback-go"), "");
		await waitFor("first land has entered canonical catch-up", () => existsSync(join(markers, "catch-up")));
		expect(remoteHead(work)).toBe(reviewed);
		const duringCatchUp = await acquireLandTipLock(work, "while-local-catch-up", 0);
		if ("refusal" in duringCatchUp) throw new Error(`verified publication still holds the tip lock: ${JSON.stringify(duringCatchUp.refusal.errors)}`);
		duringCatchUp.release();
		runs.push(startLand(second, false));
		const hostedRef = join(setup.bare, "refs", "heads", "main");
		await waitFor("second exact candidate published while first canonical catch-up is held", () => readFileSync(hostedRef, "utf8").trim() === second);
	} finally {
		for (const name of ["readback-go", "catch-up-go"]) writeFileSync(join(markers, name), "");
		await Promise.allSettled(runs);
	}
	for (const [index, outcome] of (await Promise.all(runs)).entries()) {
		const body = JSON.parse(new TextDecoder().decode(outcome.stdout));
		expect(outcome.rc, JSON.stringify(body)).toBe(0);
		expect(body.data.pushed_sha).toBe(index === 0 ? reviewed : second);
	}
	expect(remoteHead(work)).toBe(second);
	// The second land's catch-up takes the converge lock without waiting: while the first catch-up holds it,
	// that catch-up is reported as deferred instead of stalling publication (contract 34335). A later
	// catch-up of the same exact commit then brings it into local main from local objects.
	const bodies = (await Promise.all(runs)).map(outcome => JSON.parse(new TextDecoder().decode(outcome.stdout)) as { data: { local_reconcile?: { applied?: boolean; reason?: string | null } } });
	const deferred = bodies.filter(body => body.data.local_reconcile?.applied !== true).map(body => body.data.local_reconcile?.reason ?? "unknown");
	expect(deferred.every(reason => reason === "CONVERGE_BUSY" || reason === "LOCAL_REF_MOVED"), JSON.stringify(deferred)).toBe(true);
	const late = await convergePublishedTip({ repo: work, sha: second, lockWaitMs: 0 });
	expect(late.reason, JSON.stringify(late)).toBe(null);
	expect(late.applied).toBe(true);
	expect(git(work, ["merge-base", "--is-ancestor", second, "main"]).trim()).toBe("");
	for (const sha of setup.held) expect(git(work, ["merge-base", "--is-ancestor", sha, "main"]).trim()).toBe("");
	expect(tipEvents(work).filter(row => row.event === "PUBLISHED").map(row => row.candidate).sort()).toEqual([reviewed, second].sort());
}, fixtureDeadlineS(60) * 1000);

import { afterAll, expect, test } from "bun:test";
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp";
import { runSync, type RunResult } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";

/** The shell entry under test. plant-parent.sh points this at the parent's copy (or at a path that does not
 * exist when the file is new), so the same boxes run before and after the change. */
const WRAP = process.env.COMMIT_WRAP ?? join(import.meta.dir, "../../scripts/git-commit-serial.sh");

function requireWrapper(): string {
	expect(existsSync(WRAP)).toBe(true);
	return WRAP;
}

function git(root: string, args: string[]): { code: number; out: string; err: string } {
	const result = runSync(["git", ...args], { cwd: root, deadline_s: fixtureDeadlineS(30) });
	expect(result.timed_out).toBe(false);
	const text = new TextDecoder();
	return { code: result.rc ?? 1, out: text.decode(result.stdout), err: text.decode(result.stderr) };
}

function fixture(label: string): string {
	const root = realpathSync(ownedTmp(label).path);
	expect(git(root, ["init", "-q"]).code).toBe(0);
	expect(git(root, ["config", "user.email", "t@e.invalid"]).code).toBe(0);
	expect(git(root, ["config", "user.name", "t"]).code).toBe(0);
	return root;
}

function hasHead(root: string): boolean {
	return git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]).code === 0;
}

function decoded(finished: RunResult): { code: number; out: string; err: string } {
	expect(finished.timed_out).toBe(false);
	const text = new TextDecoder();
	return { code: finished.rc ?? 1, out: text.decode(finished.stdout), err: text.decode(finished.stderr) };
}

/** Real-clock delay: the awaited state (a live flock holder) exists only on the platform clock. */
function delayMs(ms: number): Promise<void> {
	const { promise, resolve } = Promise.withResolvers<void>();
	setTimeout(resolve, ms);
	return promise;
}

async function pollFor(seen: () => boolean, timeoutMs: number, stepMs = 100): Promise<boolean> {
	const until = Date.now() + timeoutMs;
	for (;;) {
		if (seen()) return true;
		if (Date.now() >= until) return false;
		await delayMs(stepMs);
	}
}

let lsofProbe: boolean | null = null;
function lsofAvailable(): boolean {
	lsofProbe ??= runSync(["sh", "-c", "command -v lsof"], { deadline_s: fixtureDeadlineS(10) }).rc === 0;
	return lsofProbe;
}

/**
 * A deterministic arrival barrier: kit-commit.py opens the checkout's lock file before it waits on the
 * flock, so lsof listing the holder plus `expected` waiters proves every spawned entry is alive and
 * queued. Without lsof the caller falls back to a load-scaled window; the no-HEAD check still holds.
 */
async function waiters(lock: string, expected: number): Promise<boolean> {
	if (!lsofAvailable()) {
		await delayMs(Math.round(fixtureDeadlineS(5) * 1000));
		return true;
	}
	const until = Date.now() + Math.round(fixtureDeadlineS(60) * 1000);
	for (;;) {
		const found = runFixture(["lsof", "-t", "--", lock], { cwd: import.meta.dir, floor_s: 30 });
		const pids = new Set(
			new TextDecoder().decode(found.stdout).split("\n").map((line) => line.trim()).filter((line) => line.length > 0),
		);
		if (pids.size >= expected + 1) return true;
		if (Date.now() >= until) return false;
		await delayMs(100);
	}
}

/** Hold the checkout's commit flock from a fixture child until the release file appears. */
async function holdCommitLock(root: string, label: string): Promise<() => Promise<void>> {
	const lock = join(root, ".git", "omp-kit-commit.lock");
	const ready = join(root, `${label}-ready`);
	const releaseFile = join(root, `${label}-release`);
	const pending = runFixtureAsync(
		["python3", "-c",
			"import fcntl,os,sys,time\n"
			+ "f=open(sys.argv[1],'a')\n"
			+ "fcntl.flock(f,fcntl.LOCK_EX)\n"
			+ "open(sys.argv[2],'w').write('held\\n')\n"
			+ "end=time.time()+300\n"
			+ "while not os.path.exists(sys.argv[3]) and time.time()<end: time.sleep(0.05)\n",
			lock, ready, releaseFile],
		{ cwd: root, floor_s: 120 },
	);
	pending.then(() => {}, () => {});
	expect(await pollFor(() => existsSync(ready), Math.round(fixtureDeadlineS(30) * 1000))).toBe(true);
	let released = false;
	return async () => {
		if (released) return;
		released = true;
		writeFileSync(releaseFile, "go\n");
		await pending.then(() => {}, () => {});
	};
}

test("GITLOCK-SERIAL1: two concurrent commits through the sh entry queue on the checkout flock and both land", async () => {
	const wrap = requireWrapper();
	const root = fixture("git-commit-serial-queue");
	const release = await holdCommitLock(root, "queue");
	try {
		writeFileSync(join(root, "A"), "a1\n");
		writeFileSync(join(root, "B"), "b1\n");
		expect(git(root, ["add", "A", "B"]).code).toBe(0);
		const p1 = runFixtureAsync([wrap, "commit", "--only", "A", "-m", "one [test]"], { cwd: root, floor_s: 60 });
		const p2 = runFixtureAsync(["sh", wrap, "commit", "--only", "B", "-m", "two [test]"], { cwd: root, floor_s: 60 });
		p1.then(() => {}, () => {});
		p2.then(() => {}, () => {});
		// Both entries are alive on the lock and neither has committed: they are queued, not racing.
		expect(await waiters(join(root, ".git", "omp-kit-commit.lock"), 2)).toBe(true);
		expect(hasHead(root)).toBe(false);
		await release();
		const [r1, r2] = await Promise.all([p1, p2]).then(([a, b]) => [decoded(a), decoded(b)]);
		expect({ one: r1.code, two: r2.code }).toEqual({ one: 0, two: 0 });
		expect(r1.out + r1.err + r2.out + r2.err).not.toContain("index.lock");
		const log = git(root, ["log", "--format=%s"]);
		expect(log.code).toBe(0);
		expect(log.out.trim().split("\n").sort()).toEqual(["one [test]", "two [test]"]);
	} finally {
		await release();
		rmSync(root, { recursive: true, force: true });
	}
}, Math.round(fixtureDeadlineS(300) * 1000));

test("GITLOCK-SERIAL1: control -- the same held flock does not queue raw git commit, so the queue above is the entry", async () => {
	const root = fixture("git-commit-serial-raw");
	const release = await holdCommitLock(root, "raw");
	try {
		writeFileSync(join(root, "A"), "a1\n");
		expect(git(root, ["add", "A"]).code).toBe(0);
		const raw = decoded(await runFixtureAsync(["git", "commit", "--only", "A", "-m", "raw [test]"], { cwd: root, floor_s: 60 }));
		expect(raw.code).toBe(0);
		// The holder locks omp-kit-commit.lock, which bare git ignores. So a commit landing while it holds
		// proves the queue observed above comes from the shell entry, and that a non-serializing entry fails it.
		expect(hasHead(root)).toBe(true);
	} finally {
		await release();
		rmSync(root, { recursive: true, force: true });
	}
}, Math.round(fixtureDeadlineS(120) * 1000));

test("GITLOCK-SERIAL1: the sh entry forwards --repo, git's exit status and usage errors unchanged", async () => {
	const wrap = requireWrapper();
	const root = fixture("git-commit-serial-args");
	const elsewhere = realpathSync(ownedTmp("git-commit-serial-elsewhere").path);
	try {
		writeFileSync(join(root, "A"), "a1\n");
		expect(git(root, ["add", "A"]).code).toBe(0);
		const viaRepo = decoded(await runFixtureAsync([wrap, "--repo", root, "commit", "-m", "via repo [test]"], { cwd: elsewhere, floor_s: 60 }));
		expect(viaRepo.code).toBe(0);
		expect(git(root, ["log", "--format=%s"]).out).toContain("via repo [test]");

		// The leading `commit` token is optional, like in the serializer this entry forwards to.
		writeFileSync(join(root, "B"), "b1\n");
		expect(git(root, ["add", "B"]).code).toBe(0);
		const noToken = decoded(await runFixtureAsync([wrap, "--repo", root, "-m", "no token [test]"], { cwd: elsewhere, floor_s: 60 }));
		expect(noToken.code).toBe(0);
		expect(git(root, ["log", "--format=%s"]).out).toContain("no token [test]");

		// git's refusal is the caller's exit status, never rewritten to success.
		const refused = decoded(await runFixtureAsync([wrap, "--repo", root, "commit", "--only", "absent.txt", "-m", "absent [test]"], { cwd: elsewhere, floor_s: 60 }));
		expect(refused.code).toBe(1);
		expect(refused.out + refused.err).toContain("pathspec 'absent.txt'");
		expect(git(root, ["log", "--format=%s"]).out).not.toContain("absent [test]");

		const badRepo = decoded(await runFixtureAsync([wrap, "--repo", join(root, "missing"), "commit", "-m", "x [test]"], { cwd: elsewhere, floor_s: 60 }));
		expect(badRepo.code).toBe(1);
		expect(badRepo.out + badRepo.err).toContain("cannot enter --repo");

		const usage = decoded(await runFixtureAsync([wrap, "--flock-timeout", "soon", "commit", "-m", "x [test]"], { cwd: root, floor_s: 60 }));
		expect(usage.code).toBe(2);
		expect(usage.err).not.toBe("");
	} finally {
		rmSync(root, { recursive: true, force: true });
		rmSync(elsewhere, { recursive: true, force: true });
	}
}, Math.round(fixtureDeadlineS(120) * 1000));

test("GITLOCK-SERIAL1: the sh entry leaves peer staged and worktree bytes untouched", async () => {
	const wrap = requireWrapper();
	const root = fixture("git-commit-serial-peer");
	try {
		writeFileSync(join(root, "A"), "a1\n");
		writeFileSync(join(root, "peer.txt"), "peer staged\n");
		writeFileSync(join(root, "work.txt"), "work bytes\n");
		expect(git(root, ["add", "A", "peer.txt"]).code).toBe(0);
		const result = decoded(await runFixtureAsync([wrap, "commit", "--only", "A", "-m", "one [test]"], { cwd: root, floor_s: 60 }));
		expect(result.code).toBe(0);
		expect(git(root, ["diff", "--cached", "--name-only"]).out.trim().split("\n")).toEqual(["peer.txt"]);
		expect(git(root, ["show", "--name-only", "--format=", "HEAD"]).out.trim().split("\n")).toEqual(["A"]);
		expect(readFileSync(join(root, "work.txt"), "utf8")).toBe("work bytes\n");
		expect(git(root, ["status", "--porcelain"]).out).toContain("?? work.txt");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}, Math.round(fixtureDeadlineS(120) * 1000));

afterAll(() => cleanupAllOwnedTmp());

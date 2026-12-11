import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyQuarantineExpiry, applyReap, inspectOne, quarantineDir, quarantineEntryFor,
	type ApplyDeps, type ScratchRunner } from "../../src/scratch.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

/** FLAKEISOLATION1 (ompkit-cjimi): the hosted fast shard runs 80 files in ONE Bun process against a
 * shared ~/.local/state/omp-kit, so a neighbour that moves or purges that directory makes the
 * scratch-users lock path vanish and every guarded delete returns `users-lock-busy`; the same
 * sharing breaks the real-bin probe (child exit non-zero with unrecognised stderr -> ERROR).
 * Both files get their own state root, so they no longer depend on who they are sharded with. */
const ownState = ownedTmp("flakedir-state");
let priorXdg: string | undefined;
beforeAll(() => {
	priorXdg = process.env.XDG_STATE_HOME;
	process.env.XDG_STATE_HOME = ownState.path;
});
afterAll(() => {
	if (priorXdg === undefined) delete process.env.XDG_STATE_HOME;
	else process.env.XDG_STATE_HOME = priorXdg;
	ownState.cleanup();
});


/** REAPERFIX1 (ompkit-774u.80): every run's scratch-reaper exits 1 with
 * hundreds of `lsof-evidence-unavailable` failures. Each mutation proof took
 * one fresh whole-system scan claimed against the shared 32-probe / 90 s
 * budget, so after a handful of rows every remaining row went unknown and
 * failed. Mutation proofs are now deadline-bounded but never quota-bounded,
 * deadlines scale with host load, the expired-quarantine delete path is
 * deadline-bounded the same way, and a proof timeout with a healthy run
 * census defers the row instead of failing the run. */

const liveness = { signalAlive: () => false, psVisible: () => false, processStart: () => null };

test("REAPERFIX1: an exhausted probe budget no longer blocks a clear reap", () => {
	const tmp = ownedTmp("scratch-reaperfix-budget");
	const repo = realpathSync(tmp.path);
	const root = join(repo, "var", "agent-tmp");
	const home = join(repo, "home");
	const dir = join(root, "clear.42001");
	mkdirSync(dir, { recursive: true });
	mkdirSync(home);
	writeFileSync(join(dir, ".owner"), `pid=42001\nlabel=clear\nrepo=${repo}\ncreated=2026-10-20T06:00:00Z\n`);
	try {
		const clearRun = (() => ({ code: 1, stdout: "", stderr: "" })) as ScratchRunner;
		const seed: ApplyDeps = { home, run: clearRun, systemTempBases: [], liveness,
			deadlineMs: Date.now() + 60_000 } as unknown as ApplyDeps;
		const verdict = inspectOne(dir, root, { ...seed, lsofSnapshot: new Set() });
		expect(verdict?.action).toBe("REAP");
		if (verdict === null) throw new Error("missing fixture verdict");
		const instantClear = ((argv: readonly string[]) => {
			if (argv.includes("+D")) return { code: 1, stdout: "", stderr: "" };
			return { code: 0, stdout: "p1\nf3\nn/outside\n", stderr: "" };
		}) as ScratchRunner;
		const terminal = applyReap(dir, root, verdict, { ...seed, run: instantClear,
			lsofSnapshot: new Set(), lsofProbeBudget: { claim: () => 0, remaining: () => 0 } });
		expect(terminal.action).toBe("REAP");
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS(20) * 1000);

test("REAPERFIX1: a per-row proof timeout with a healthy census defers instead of failing", () => {
	const tmp = ownedTmp("scratch-reaperfix-defer");
	const repo = realpathSync(tmp.path);
	const root = join(repo, "var", "agent-tmp");
	const home = join(repo, "home");
	const dir = join(root, "clear.42001");
	mkdirSync(dir, { recursive: true });
	mkdirSync(home);
	writeFileSync(join(dir, ".owner"), `pid=42001\nlabel=clear\nrepo=${repo}\ncreated=2026-10-20T06:00:00Z\n`);
	try {
		const clearRun = (() => ({ code: 1, stdout: "", stderr: "" })) as ScratchRunner;
		const seed: ApplyDeps = { home, run: clearRun, systemTempBases: [], liveness,
			deadlineMs: Date.now() + 60_000 } as unknown as ApplyDeps;
		const verdict = inspectOne(dir, root, { ...seed, lsofSnapshot: new Set() });
		expect(verdict?.action).toBe("REAP");
		if (verdict === null) throw new Error("missing fixture verdict");
		const loadedRun = ((argv: readonly string[]) => {
			if (argv.includes("+D")) return { code: 127, stdout: "", stderr: "lsof: command not found" };
			return { code: 0, stdout: "not-a-probe-line", stderr: "" };
		}) as ScratchRunner;
		const terminal = applyReap(dir, root, verdict, { ...seed, run: loadedRun, lsofSnapshot: new Set() });
		expect(terminal).toMatchObject({ dir, action: "SKIP", reason: "lsof-deferred" });
		expect(existsSync(dir)).toBe(true);
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS(20) * 1000);

test("REAPERFIX1: an expired entry with an exhausted budget defers instead of failing", () => {
	const tmp = ownedTmp("scratch-reaperfix-expiry");
	const home = realpathSync(tmp.path);
	const dir = join(quarantineDir(home), quarantineEntryFor("expired.42001", new Date("2026-10-20T06:00:00Z")));
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, ".owner"), `pid=42001\nlabel=expired\nrepo=${home}\ncreated=2026-10-20T06:00:00Z\n`);
	try {
		const timeoutRun = ((argv: readonly string[]) => {
			if (argv.includes("+D")) return { code: 127, stdout: "", stderr: "lsof: command not found" };
			return { code: 1, stdout: "", stderr: "" };
		}) as ScratchRunner;
		const result = applyQuarantineExpiry(home, { home, run: timeoutRun,
			now: Date.parse("2026-10-25T06:00:00Z"), lsofSnapshot: new Set(),
			lsofProbeBudget: { claim: () => 0, remaining: () => 0 }, liveness } as unknown as ApplyDeps);
		expect(result).toContainEqual(expect.objectContaining({ dir, action: "SKIP", reason: "lsof-deferred" }));
		expect(existsSync(dir)).toBe(true);
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS(20) * 1000);

test("REAPERFIX1: a final-proof timeout after the move rolls the payload back to its path", () => {
	const tmp = ownedTmp("scratch-reaperfix-rollback");
	const repo = realpathSync(tmp.path);
	const root = join(repo, "var", "agent-tmp");
	const home = join(repo, "home");
	const dir = join(root, "clear.42001");
	mkdirSync(dir, { recursive: true });
	mkdirSync(home);
	writeFileSync(join(dir, ".owner"), `pid=42001\nlabel=clear\nrepo=${repo}\ncreated=2026-10-20T06:00:00Z\n`);
	writeFileSync(join(dir, "payload"), "preserve");
	try {
		const clearRun = (() => ({ code: 1, stdout: "", stderr: "" })) as ScratchRunner;
		const seed: ApplyDeps = { home, run: clearRun, systemTempBases: [], liveness,
			deadlineMs: Date.now() + 60_000 } as unknown as ApplyDeps;
		const verdict = inspectOne(dir, root, { ...seed, lsofSnapshot: new Set() });
		expect(verdict?.action).toBe("REAP");
		if (verdict === null) throw new Error("missing fixture verdict");
		const finalTimeout = ((argv: readonly string[]) => {
			if (argv.includes("+D") && String(argv[argv.length - 1]).includes(".delete-"))
				return { code: 127, stdout: "", stderr: "lsof: command not found" };
			if (argv.includes("+D")) return { code: 1, stdout: "", stderr: "" };
			return { code: 0, stdout: "p1\nf3\nn/outside\n", stderr: "" };
		}) as ScratchRunner;
		const terminal = applyReap(dir, root, verdict, { ...seed, run: finalTimeout, lsofSnapshot: new Set() });
		expect(terminal).toMatchObject({ dir, action: "SKIP", reason: "lsof-deferred" });
		expect(readFileSync(join(dir, "payload"), "utf8")).toBe("preserve");
		expect(readdirSync(quarantineDir(home)).filter(name => name.includes("clear.42001"))).toEqual([]);
	} finally {
		tmp.cleanup();
	}

}, fixtureDeadlineS(20) * 1000);

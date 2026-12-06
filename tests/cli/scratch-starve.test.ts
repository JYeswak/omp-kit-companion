// SCRATCHSTARVE1 (ompkit-wiabp): the hourly reaper judged the same first entries every run, moved none of what it
// judged when judging used up the run's clock, and reported 0 GB for a root it never reached. The reaper must act on
// every entry it fully judged, resume where the last run stopped, visit a root left alone for 24 h first, and say
// UNKNOWN for a root it did not scan. SCRATCH_MODULE lets the planted-negative run use the parent's module.
import { afterEach, expect, test } from "bun:test";
import { closeSync, existsSync, mkdirSync, openSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import type * as ScratchModule from "../../src/scratch.ts";
import type { ApplyDeps, InspectDeps, LivenessDeps, ScratchRunner } from "../../src/scratch.ts";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// The module under test is selected at runtime: scripts/plant-parent.sh points SCRATCH_MODULE at the parent's copy.
const scratch = await import(process.env.SCRATCH_MODULE ?? "../../src/scratch.ts") as typeof ScratchModule;

const NOW = Date.parse("2026-10-18T20:00:00.000Z");
const CREATED = "2026-10-18T17:32:44.000Z";
const HOUR = 3_600_000;

const owned: OwnedTmp[] = [];
const saved = { roots: process.env.OMP_KIT_SCRATCH_ROOTS, state: process.env.XDG_STATE_HOME };
afterEach(() => {
	for (const tmp of owned.splice(0)) tmp.cleanup();
	for (const [key, value] of [["OMP_KIT_SCRATCH_ROOTS", saved.roots], ["XDG_STATE_HOME", saved.state]] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

const clearRun: ScratchRunner = () => ({ code: 1, stdout: "", stderr: "" });
const noPid: LivenessDeps = { signalAlive: () => false, psVisible: () => false, processStart: () => null,
	probe: owner => ({ state: "dead", evidence: { pid: owner.pid, recorded_start: owner.start, observed_start: null, stat: null, signal0: "esrch", reason: "planted: no such pid" } }) };

/** Roots `<base>/<name>/var/agent-tmp`, each owning the repo `<base>/<name>`; the sort order of the names is the census order. */
function world(names: string[]): { home: string; roots: string[]; base: string } {
	const tmp = ownedTmp("scratch-starve");
	owned.push(tmp);
	const base = realpathSync(tmp.path);
	const home = join(base, "home");
	mkdirSync(join(home, "state"), { recursive: true });
	const roots = names.map(name => join(base, name, "var", "agent-tmp"));
	for (const root of roots) mkdirSync(root, { recursive: true });
	process.env.OMP_KIT_SCRATCH_ROOTS = roots.join(delimiter);
	process.env.XDG_STATE_HOME = join(home, "state");
	return { home, roots, base };
}

/** A dir its owner released into the throwaway bin, owner dead: the reaper may quarantine it. */
function releasedDir(w: { home: string }, root: string, label: string): string {
	const dir = join(root, `${label}.${process.pid}`);
	mkdirSync(dir);
	const repo = resolve(root, "..", "..");
	writeFileSync(join(dir, ".owner"), `pid=${process.pid}\nlabel=${label}\nrepo=${repo}\ncreated=${CREATED}\n`);
	writeFileSync(join(dir, "payload"), label);
	const done = scratch.releaseScratch(dir, w.home, { liveness: noPid, run: clearRun, now: NOW }, { bin: "throwaway" });
	expect(done).toMatchObject({ ok: true });
	return dir;
}

/** Whole-system lsof snapshot overflows (a loaded host), so the run falls back to scoped lsof; the scoped listing sees nothing open. */
function scopedOnlyRun(base: string): ScratchRunner {
	const listing = join(base, "lsof.out");
	const text = "p4242\nfcwd\nn/somewhere/else\n";
	writeFileSync(listing, text);
	return (argv, opts) => {
		if (argv.join(" ") === "lsof -nP -Fn") return { code: null, stdout: "", stderr: "", truncated: true };
		if (argv[0] === "lsof" && argv.includes("-O") && opts?.readStdoutFile !== undefined) {
			const fd = openSync(listing, "r");
			try { opts.readStdoutFile(fd, Buffer.byteLength(text)); } finally { closeSync(fd); }
			return { code: 0, stdout: "", stderr: "" };
		}
		return clearRun(argv, opts);
	};
}

test("SCRATCHSTARVE1 control: a probe budget that stops each run after 4 still quarantines what it judged and resumes, and an unscanned root is UNKNOWN", () => {
	const w = world(["a", "z"]);
	const [rootA, rootZ] = w.roots as [string, string];
	const dirs = Array.from({ length: 12 }, (_, i) => releasedDir(w, rootA, `rel-${String(i + 1).padStart(2, "0")}`));
	const fresh = join(rootZ, "z-fresh");
	mkdirSync(fresh);
	writeFileSync(join(fresh, "payload"), "young");
	const deps: ApplyDeps = { liveness: noPid, run: scopedOnlyRun(w.base), home: w.home, systemTempBases: [], now: NOW, scanProbes: 4 };
	for (let run = 0; run < 3; run++) {
		const slice = dirs.slice(run * 4, run * 4 + 4);
		const result = scratch.applyScratch(w.home, deps);
		expect({ run, judged: result.sessions.map(row => row.dir) }).toEqual({ run, judged: slice });
		expect({ run, quarantined: result.applied.filter(row => row.action === "QUARANTINE").length }).toEqual({ run, quarantined: 4 });
		for (const dir of dirs.slice(0, run * 4 + 4)) expect({ dir, there: existsSync(dir) }).toEqual({ dir, there: false });
		for (const dir of dirs.slice(run * 4 + 4)) expect({ dir, there: existsSync(dir) }).toEqual({ dir, there: true });
		const metrics = new Map(result.rootMetrics.map(metric => [metric.root, metric]));
		expect(typeof metrics.get(rootA)?.scratch_gb).toBe("number");
		expect(metrics.get(rootZ)).toMatchObject({ scratch_gb: null, size_status: "UNKNOWN" });
		expect(existsSync(fresh)).toBe(true);
	}
	// The last run reached the end of root a; the next one reaches root z and measures it.
	const last = scratch.applyScratch(w.home, deps);
	expect(last.sessions.map(row => row.dir)).toEqual([fresh]);
	const measured = last.rootMetrics.find(metric => metric.root === rootZ);
	expect({ size: typeof measured?.scratch_gb, status: measured?.size_status }).toEqual({ size: "number", status: undefined });
}, fixtureDeadlineS(60) * 1000);

test("SCRATCHSTARVE1: judging that spends its share of the deadline leaves the run able to act on every entry it judged", () => {
	const w = world(["a"]);
	const [root] = w.roots as [string];
	const dirs = Array.from({ length: 12 }, (_, i) => releasedDir(w, root, `rel-${String(i + 1).padStart(2, "0")}`));
	const realNow = Date.now;
	const t0 = realNow();
	let fakeNow = t0;
	let inspected = 0;
	Date.now = () => fakeNow;
	try {
		// Judging the 4th entry takes the run to 95 s of a 100 s deadline; every later inspection takes 6 s more.
		const first = scratch.applyScratch(w.home, {
			liveness: noPid, run: clearRun, home: w.home, systemTempBases: [], now: NOW, deadlineMs: t0 + 100_000,
			onInspect: () => { inspected++; fakeNow = inspected === 4 ? t0 + 95_000 : inspected > 4 ? fakeNow + 6_000 : fakeNow; },
		});
		expect(first.sessions.map(row => row.dir)).toEqual(dirs.slice(0, 4));
		expect(first.applied.filter(row => row.action === "QUARANTINE")).toHaveLength(4);
		for (const dir of dirs.slice(0, 4)) expect({ dir, there: existsSync(dir) }).toEqual({ dir, there: false });
		for (const dir of dirs.slice(4)) expect({ dir, there: existsSync(dir) }).toEqual({ dir, there: true });
	} finally {
		Date.now = realNow;
	}
	// Nothing unjudged was touched, and the next run resumes after the 4 acted on.
	const second = scratch.applyScratch(w.home, { liveness: noPid, run: clearRun, home: w.home, systemTempBases: [], now: NOW });
	expect(second.sessions.map(row => row.dir)).toEqual(dirs.slice(4));
	for (const dir of dirs) expect({ dir, there: existsSync(dir) }).toEqual({ dir, there: false });
}, fixtureDeadlineS(60) * 1000);

test("SCRATCHSTARVE1: a root last visited over 24 h ago is visited before the sorted cursor continues, and its visit is recorded", () => {
	const w = world(["a", "z"]);
	const [rootA, rootZ] = w.roots as [string, string];
	const inA = ["a-1", "a-2"].map(label => releasedDir(w, rootA, label));
	const inZ = ["z-1", "z-2"].map(label => releasedDir(w, rootZ, label));
	const store = scratch.fileReaperCursorStore(w.home);
	store.saveRoots!({ [rootA]: { at: NOW - HOUR, cursor: null }, [rootZ]: { at: NOW - 25 * HOUR, cursor: null } });
	const deps: ApplyDeps = { liveness: noPid, run: clearRun, home: w.home, systemTempBases: [], now: NOW, entryBudget: 2 };
	const first = scratch.applyScratch(w.home, deps);
	expect(first.sessions.map(row => row.dir)).toEqual(inZ);
	for (const dir of inA) expect({ dir, there: existsSync(dir) }).toEqual({ dir, there: true });
	expect(store.loadRoots!()[rootZ]).toEqual({ at: NOW, cursor: null });
	expect(store.loadRoots!()[rootA]).toEqual({ at: NOW - HOUR, cursor: null });
	// Nothing is stale now, so the sorted cursor takes over from the start.
	const second = scratch.applyScratch(w.home, deps);
	expect(second.sessions.map(row => row.dir)).toEqual(inA);
}, fixtureDeadlineS(60) * 1000);

test("SCRATCHSTARVE1: a plan reports UNKNOWN, not 0, for roots it never reached, and visits a stale root first", () => {
	const w = world(["a", "z"]);
	const [rootA, rootZ] = w.roots as [string, string];
	const aDir = join(rootA, "a-fresh");
	const zDir = join(rootZ, "z-fresh");
	for (const dir of [aDir, zDir]) {
		mkdirSync(dir);
		writeFileSync(join(dir, "payload"), "young");
	}
	const deps: InspectDeps = { liveness: noPid, run: clearRun, now: NOW, checkoutProbe: () => null, statfs: () => ({ bavail: 40, blocks: 100 }) };
	scratch.fileReaperCursorStore(w.home).saveRoots!({ [rootA]: { at: NOW - HOUR, cursor: null }, [rootZ]: { at: NOW - 25 * HOUR, cursor: null } });
	const plan = scratch.planScratch(w.home, deps);
	expect(plan.sessions.map(row => row.dir)).toEqual([zDir, aDir]);
	for (const metric of plan.rootMetrics) expect({ root: metric.root, known: typeof metric.scratch_gb }).toEqual({ root: metric.root, known: "number" });
	const spent = scratch.planScratch(w.home, deps, { planMs: 0 });
	expect(spent.sessions).toEqual([]);
	for (const metric of spent.rootMetrics) expect(metric).toMatchObject({ scratch_gb: null, size_status: "UNKNOWN" });
}, fixtureDeadlineS(60) * 1000);

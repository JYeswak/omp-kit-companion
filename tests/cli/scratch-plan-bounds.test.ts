import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import type { InspectDeps } from "../../src/scratch.ts";
import type * as ScratchModule from "../../src/scratch.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

// The module under test is selected at runtime, the way tests/cli/scratch-starve.test.ts already
// does it, so scripts/plant-parent.sh can aim a planted negative at this file's own assertions.
// With SCRATCH_MODULE unset this is the same instance a static import would have produced, so the
// control is unchanged; the type import above stays erased and does not pull the real module in.
// The cast is what keeps the assertions typed: a dynamic import with a non-literal specifier
// infers any, which would silently untype every callback in this file.
const { applyUnowned, inspectOne, planScratch } = await import(
	process.env.SCRATCH_MODULE ?? "../../src/scratch.ts"
) as typeof ScratchModule;

const repo = resolve(import.meta.dir, "../..");
const scratch = join(repo, "var", "agent-tmp");
mkdirSync(scratch, { recursive: true });

function fixture() {
	const tmp = ownedTmp("scratch-plan-bounds", { root: scratch });
	const home = realpathSync(tmp.path);
	const work = join(home, "work");
	const root = join(work, "var", "agent-tmp");
	mkdirSync(root, { recursive: true });
	const saved = [process.env.OMP_KIT_SCRATCH_ROOTS, process.env.XDG_STATE_HOME];
	process.env.OMP_KIT_SCRATCH_ROOTS = root;
	process.env.XDG_STATE_HOME = join(home, "state");
	const deps: InspectDeps = {
		liveness: { signalAlive: () => false, psVisible: () => false, processStart: () => null },
		run: () => ({ code: 1, stdout: "", stderr: "" }),
		checkoutProbe: () => null,
		statfs: () => ({ bavail: 40, blocks: 100 }),
	};
	return { home, work, root, deps, cleanup() {
		for (const [index, key] of ["OMP_KIT_SCRATCH_ROOTS", "XDG_STATE_HOME"].entries()) {
			const value = saved[index];
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		tmp.cleanup();
	} };
}

test("scratch plan streams a wide tree within its entry budget, preserving exact neighboring bytes", () => {
	const w = fixture();
	try {
		const wide = join(w.root, "wide");
		const small = join(w.root, "small");
		const old = new Date("2020-01-01T00:00:00Z");
		mkdirSync(wide);
		mkdirSync(small);
		for (let i = 0; i < 4096; i++) {
			const path = join(wide, `entry-${i}`);
			writeFileSync(path, "x");
			utimesSync(path, old, old);
		}
		utimesSync(wide, old, old);
		writeFileSync(join(small, "payload"), "exact");
		symlinkSync(wide, join(small, "link"));
		const plan = planScratch(w.home, w.deps, { treeEntries: 256, treeMs: fixtureDeadlineS(1) * 1000 });
		expect({ overall: plan.overall, complete: plan.scanComplete }).toEqual({ overall: "PARTIAL", complete: true });
		// SCRATCHBIGREAP1: no owner record, so eligibility is unproven and the verdict stays SKIP — but
		// the reason now names the size observation, and the size itself stays UNKNOWN.
		expect(plan.sessions.find(row => row.dir === wide)).toMatchObject({
			action: "SKIP", reason: "scratch-plan-size-unknown", sizeStatus: "UNKNOWN", sizeReason: "entry-limit",
		});
		expect(plan.sessions.find(row => row.dir === small)).toMatchObject({ action: "LIVE", sizeBytes: 5 + Buffer.byteLength(wide) });
		expect(plan.totals.sizeByRoot[w.root]).toBe(5 + Buffer.byteLength(wide));
	} finally { w.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("scratch plan times out one slow tree without dropping its neighboring control", () => {
	const w = fixture();
	try {
		const slow = join(w.root, "slow");
		const small = join(w.root, "small");
		for (const dir of [slow, small]) {
			mkdirSync(dir);
			writeFileSync(join(dir, "payload"), "exact");
		}
		const treeMs = fixtureDeadlineS(0.5) * 1000;
		let capturedTimeout: boolean | undefined;
		const plan = planScratch(w.home, w.deps, { treeMs, measureRun: (argv, opts) => {
			if (!argv.includes(slow)) return runSync(argv, opts);
			// One leaf process: if it survives the timeout it execs the real measurement.
			const child = runSync(["python3", "-IB", "-c",
				"import os,sys,time; time.sleep(float(sys.argv[1])); os.execvp(sys.argv[2],sys.argv[2:])",
				String(treeMs / 500), ...argv], opts);
			capturedTimeout = child.timed_out;
			return child;
		} });
		expect(plan.overall).toBe("PARTIAL");
		expect(plan.scanComplete).toBe(true);
		expect(plan.sessions.find(row => row.dir === slow)).toMatchObject({ action: "SKIP", sizeStatus: "UNKNOWN", sizeReason: "deadline" });
		expect(plan.sessions.find(row => row.dir === small)).toMatchObject({ action: "LIVE", sizeBytes: 5 });
		expect(capturedTimeout).toBe(true);
	} finally { w.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("scratch plan reuses lease observations only within one preview", () => {
	const w = fixture();
	try {
		for (const [label, pid, session] of [["first", 7331, "session-one"], ["second", 7332, "session-one"], ["third", 7333, "session-two"]] as const) {
			const dir = join(w.root, `${label}.${pid}`);
			mkdirSync(dir);
			writeFileSync(join(dir, ".owner"), JSON.stringify({ pid, label, repo: w.work,
				created: "2020-01-01T00:00:00Z", agent: "TestSeat", session }));
		}
		let held: boolean | null = true;
		const probes: string[] = [];
		w.deps.liveness.seatLive = (_agent, session) => { probes.push(session); return session === "session-one" ? held : null; };
		const first = planScratch(w.home, w.deps);
		expect(probes.sort()).toEqual(["session-one", "session-two"]);
		expect(first.sessions.filter(row => row.reason === "owner-seat-alive")).toHaveLength(2);
		expect(first.sessions.filter(row => row.reason === "owner-seat-liveness-unproven")).toHaveLength(1);
		held = false;
		const next = planScratch(w.home, w.deps);
		expect(next.sessions.filter(row => row.action === "REAP")).toHaveLength(2);
		expect(probes).toHaveLength(4);
	} finally { w.cleanup(); }
});

test("partial preview keeps REAP for a proven-dead owner whose size is UNKNOWN, and measures bytes separately", () => {
	const w = fixture();
	try {
		const oversized = join(w.root, "oversized.7331");
		const measured = join(w.root, "measured.7332");
		for (const [dir, pid, label] of [[oversized, 7331, "oversized"], [measured, 7332, "measured"]] as const) {
			mkdirSync(dir);
			writeFileSync(join(dir, ".owner"), JSON.stringify({
				pid, label, repo: w.work, created: "2020-01-01T00:00:00Z", agent: "TestSeat", session: "session-one",
			}));
		}
		writeFileSync(join(oversized, "payload"), "too wide");
		w.deps.liveness.seatLive = () => false;
		const plan = planScratch(w.home, w.deps, { treeEntries: 1 });
		expect(plan.overall).toBe("PARTIAL");
		// SCRATCHBIGREAP1: the preview budget ran out, so the size is UNKNOWN and stays UNKNOWN — but a
		// proven dead owner with no open file is eligible on eligibility, never on measurement.
		const target = plan.sessions.find(row => row.dir === oversized);
		expect(target).toMatchObject({ action: "REAP", sizeStatus: "UNKNOWN", sizeReason: "entry-limit" });
		expect(target?.reason).not.toBe("scratch-plan-size-unknown");
		const control = plan.sessions.find(row => row.dir === measured);
		expect(control?.action).toBe("REAP");
		expect(plan.sessions.filter(row => row.dir === oversized || row.dir === measured)).toHaveLength(2);
		// Unknown bytes are excluded from the summed total rather than guessed as zero-sized or full.
		const controlBytes = control!.sizeBytes;
		const unknownCounted = Object.entries(plan.totals.sizeByVerdict)
			.filter(([key, size]) => key.startsWith("REAP:") && size > controlBytes).map(([key]) => key);
		expect(unknownCounted).toEqual([]);
	} finally { w.cleanup(); }
});

test("partial preview still skips an unknown-size candidate whose eligibility needs the size", () => {
	const w = fixture();
	try {
		const dir = join(w.root, "quarantine-candidate.7333");
		mkdirSync(dir);
		writeFileSync(join(dir, ".owner"), JSON.stringify({
			pid: 7333, label: "q", repo: w.work, created: "2020-01-01T00:00:00Z", agent: "TestSeat", session: "session-one",
		}));
		writeFileSync(join(dir, "payload"), "x");
		w.deps.liveness.seatLive = () => true;
		const plan = planScratch(w.home, w.deps, { treeEntries: 1 });
		const row = plan.sessions.find(candidate => candidate.dir === dir);
		expect(row?.sizeStatus).toBe("UNKNOWN");
		expect(row?.action).not.toBe("REAP");
	} finally { w.cleanup(); }
});

test("partial preview skips an invalid-label quarantine candidate with an unprobed lease", () => {
	const w = fixture();
	try {
		const dir = join(w.root, "invalid.7331");
		mkdirSync(dir);
		const owner = join(dir, ".owner");
		writeFileSync(owner, JSON.stringify({
			pid: 7331, label: "invalid label", repo: w.work, created: "2020-01-01T00:00:00Z", agent: "TestSeat", session: "invalid-lease",
		}));
		const old = new Date("2020-01-01T00:00:00Z");
		utimesSync(owner, old, old);
		utimesSync(dir, old, old);
		process.env.OMP_KIT_SCRATCH_ROOTS = [w.root, join(w.home, "unavailable")].join(delimiter);
		const progress: string[] = [];
		w.deps.onProgress = row => { if (row.dir === dir) progress.push(row.action); };
		const plan = planScratch(w.home, w.deps);
		expect(plan.overall).toBe("PARTIAL");
		const row = plan.sessions.find(row => row.dir === dir);
		expect(row?.sizeBytes).toBeGreaterThan(0);
		expect(row).toMatchObject({ action: "SKIP", reason: "owner-seat-liveness-unproven" });
		expect(plan.quarantinableBytes).toBe(0);
		expect(progress).toEqual(["SKIP"]);
	} finally { w.cleanup(); }
});

test("apply rechecks the invalid-label lease and quarantines only when it is known unheld", () => {
	const w = fixture();
	try {
		const old = new Date("2020-01-01T00:00:00Z");
		for (const state of [null, true, false] as const) {
			const dir = join(w.root, `invalid.7331.${state}`);
			mkdirSync(dir);
			const owner = join(dir, ".owner");
			const marker = JSON.stringify({
				pid: 7331, label: "invalid label", repo: w.work, created: old.toISOString(), agent: "TestSeat", session: "invalid-lease",
			});
			writeFileSync(owner, marker);
			utimesSync(owner, old, old);
			utimesSync(dir, old, old);
			w.deps.liveness.seatLive = () => false;
			const planned = inspectOne(dir, w.root, w.deps);
			expect(planned?.action).toBe("QUARANTINE");
			w.deps.liveness.seatLive = () => state;
			const result = applyUnowned(dir, w.root, { ...w.deps, home: w.home }, planned!);
			if (state === false) {
				expect(result).toMatchObject({ action: "QUARANTINE", reason: "owner-label-invalid-idle-72h-quarantined" });
				expect(existsSync(dir)).toBe(false);
				expect(readFileSync(join(result.dir, ".owner"), "utf8")).toBe(marker);
			} else {
				expect(result).toMatchObject({ action: "SKIP", reason: state ? "owner-seat-alive" : "owner-seat-liveness-unproven" });
				expect(readFileSync(owner, "utf8")).toBe(marker);
			}
		}
	} finally { w.cleanup(); }
});

test("scratch plan CLI exposes null instead of zero for an unknown size", () => {
	const w = fixture();
	try {
		const deep = join(w.root, "deep");
		mkdirSync(join(deep, ...Array<string>(64).fill("d")), { recursive: true });
		const env = { ...process.env, HOME: w.home, TMPDIR: w.home, GIT_CEILING_DIRECTORIES: w.home };
		expect(runFixture(["git", "-c", "init.templateDir=", "init", "--quiet"], { cwd: w.work, env }).rc).toBe(0);
		const result = runFixture([process.execPath, "src/cli.ts", "scratch", "plan", "--json"], {
			cwd: repo, env,
		});
		expect(result.rc).toBe(0);
		const { data } = JSON.parse(new TextDecoder().decode(result.stdout));
		expect(data.overall).toBe("PARTIAL");
		expect(data.sessions.find((row: { dir: string }) => row.dir === deep)).toMatchObject({
			action: "SKIP", sizeStatus: "UNKNOWN", sizeReason: "depth-limit", sizeBytes: null,
		});
	} finally { w.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("SCRATCHPLANBOUND1: every discovered dir keeps a row, and the cursor carries the rest to later passes", () => {
	const f = fixture();
	try {
		const labels = Array.from({ length: 6 }, (_, index) => `bound-${index}`);
		for (const label of labels) mkdirSync(join(f.root, label));
		const onDisk = labels.map(label => join(f.root, label)).sort();
		const limits = { entryBudget: 2, planMs: 60_000 };
		const first = planScratch(f.home, f.deps, limits);
		// Every dir has a row on every pass: judged reaches the on-disk count instead of the run's budget.
		expect(first.sessions.map(row => row.dir).sort()).toEqual(onDisk);
		expect(first.sessions.filter(row => row.reason === "scratch-plan-unvisited").length).toBeGreaterThan(0);
		expect(first.sessions.filter(row => row.reason !== "scratch-plan-unvisited").length).toBeLessThanOrEqual(2);
		expect(first.scanComplete).toBe(false);
		// Successive passes resume rather than restart, so the union of judged rows across passes is what
		// reaches the on-disk count; the pass that consumes the remainder marks the walk complete.
		const judged = new Set(first.sessions.filter(row => row.reason !== "scratch-plan-unvisited").map(row => row.dir));
		let plan = first;
		for (let pass = 0; pass < 8 && !plan.scanComplete; pass++) {
			plan = planScratch(f.home, f.deps, limits);
			for (const row of plan.sessions) if (row.reason !== "scratch-plan-unvisited") judged.add(row.dir);
		}
		expect(plan.scanComplete, "the cursor must finish the walk rather than restart it").toBe(true);
		expect([...judged].sort()).toEqual(onDisk);
	} finally {
		f.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

test("SCRATCHPLANBOUND1: a cursor dir deleted between passes does not restart the walk", () => {
	const f = fixture();
	try {
		const labels = Array.from({ length: 6 }, (_, index) => `gone-${index}`);
		for (const label of labels) mkdirSync(join(f.root, label));
		const onDisk = labels.map(label => join(f.root, label)).sort();
		const limits = { entryBudget: 2, planMs: 60_000 };
		const first = planScratch(f.home, f.deps, limits);
		const judgedFirst = first.sessions.filter(row => row.reason !== "scratch-plan-unvisited").map(row => row.dir).sort();
		expect(judgedFirst.length).toBe(2);
		// The previous run's apply step can delete the dir the cursor stopped on (dead owner). The next run
		// must resume after its NAME, not restart at the head of the root.
		rmSync(judgedFirst[judgedFirst.length - 1]!, { recursive: true, force: true });
		const judged = new Set(judgedFirst);
		let plan = planScratch(f.home, f.deps, limits);
		expect(plan.sessions.filter(row => row.reason !== "scratch-plan-unvisited").map(row => row.dir))
			.not.toContain(judgedFirst[0]);
		for (let pass = 0; pass < 8 && !plan.scanComplete; pass++) {
			for (const row of plan.sessions) if (row.reason !== "scratch-plan-unvisited") judged.add(row.dir);
			plan = planScratch(f.home, f.deps, limits);
		}
		for (const row of plan.sessions) if (row.reason !== "scratch-plan-unvisited") judged.add(row.dir);
		expect(plan.scanComplete, "the walk must finish despite the deleted cursor dir").toBe(true);
		const remaining = onDisk.filter(dir => existsSync(dir));
		expect([...judged].sort()).toEqual(expect.arrayContaining(remaining));
	} finally {
		f.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

test("SCRATCHPLANROOTS1: each root keeps its own position, so a rotated order does not restart a root", () => {
	const f = fixture();
	try {
		// Two roots: the staleness order rotates them between passes. One shared cursor loses the position
		// of whichever root was walked second; per-root cursors must keep both advancing.
		const rootA = f.root;
		const rootB = join(f.work, "var", "agent-tmp-b");
		mkdirSync(rootB, { recursive: true });
		for (const [root, prefix] of [[rootA, "a"], [rootB, "b"]] as const) {
			for (let index = 0; index < 4; index++) {
				mkdirSync(join(root, `${prefix}-${index}`), { recursive: true });
				writeFileSync(join(root, `${prefix}-${index}`, "f"), "x");
			}
		}
		const previous = process.env.OMP_KIT_SCRATCH_ROOTS;
		process.env.OMP_KIT_SCRATCH_ROOTS = [rootA, rootB].join(delimiter);
		try {
			const onDisk = [rootA, rootB].flatMap(root => [0, 1, 2, 3].map(index => join(root, `${root === rootA ? "a" : "b"}-${index}`))).sort();
			const limits = { entryBudget: 3, planMs: 60_000 };
			const judged = new Set<string>();
			const judgedPerPass: string[][] = [];
			let plan = planScratch(f.home, f.deps, limits);
			judgedPerPass.push(plan.sessions.filter(row => row.reason !== "scratch-plan-unvisited").map(row => row.dir));
			for (const row of judgedPerPass[0]!) judged.add(row);
			for (let pass = 0; pass < 10 && !plan.scanComplete; pass++) {
				plan = planScratch(f.home, f.deps, limits);
				const passRows = plan.sessions.filter(row => row.reason !== "scratch-plan-unvisited").map(row => row.dir);
				judgedPerPass.push(passRows);
				for (const dir of passRows) judged.add(dir);
			}
			expect(plan.scanComplete, "per-root cursors must finish both roots").toBe(true);
			// While the walk is in progress no dir is re-judged: each root advances at its own position.
			const walking = judgedPerPass.flat();
			expect(walking.length, "no dir is re-judged while the walk advances").toBe(new Set(walking).size);
			expect([...judged].sort()).toEqual(onDisk);
		} finally {
			if (previous === undefined) delete process.env.OMP_KIT_SCRATCH_ROOTS;
			else process.env.OMP_KIT_SCRATCH_ROOTS = previous;
		}
	} finally {
		f.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

function amberTree(root: string): { session: string; children: string[]; sibling: string } {
	const session = join(root, "2026-12-11T00-00-00Z-session");
	const children = Array.from({ length: 4 }, (_, index) => `omp-kit-work.${index + 1}`);
	for (const child of children) {
		mkdirSync(join(session, child), { recursive: true });
		writeFileSync(join(session, child, "f"), "x");
	}
	const sibling = join(root, "zz-sibling");
	mkdirSync(sibling, { recursive: true });
	writeFileSync(join(sibling, "f"), "x");
	return { session, children, sibling };
}

test("NESTEDCURSOR1: a budget of one still reaches every nested child and never completes without them", () => {
	const f = fixture();
	try {
		// The reviewer's budget-1 case: the parent used to consume the whole budget, so its children were
		// never judged and a later pass reported the census complete without them.
		const { session, children, sibling } = amberTree(f.root);
		const limits = { entryBudget: 1, planMs: 60_000 };
		const judged = new Set<string>();
		let plan = planScratch(f.home, f.deps, limits);
		for (const row of plan.sessions) if (row.reason !== "scratch-plan-unvisited") judged.add(row.dir);
		for (let pass = 0; pass < 10 && !plan.scanComplete; pass++) {
			plan = planScratch(f.home, f.deps, limits);
			for (const row of plan.sessions) if (row.reason !== "scratch-plan-unvisited") judged.add(row.dir);
			// A completion claim must be true: no nested child may still be unvisited when it is made.
			if (plan.scanComplete) {
				const unvisited = plan.sessions.filter(row => row.reason === "scratch-plan-unvisited").map(row => row.dir);
				expect(unvisited, "a complete census leaves nothing unvisited").toEqual([]);
			}
		}
		expect(plan.scanComplete, "budget 1 must finish the tree").toBe(true);
		expect([...judged].sort()).toEqual([session, ...children.map(child => join(session, child)), sibling].sort());
	} finally {
		f.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

test("NESTEDCURSOR1: a dir sorting before the parent does not strand the parent's children", () => {
	const f = fixture();
	try {
		const first = join(f.root, "0-first");
		mkdirSync(first, { recursive: true });
		writeFileSync(join(first, "f"), "x");
		const { session, children } = amberTree(f.root);
		const limits = { entryBudget: 2, planMs: 60_000 };
		const judged = new Set<string>();
		let plan = planScratch(f.home, f.deps, limits);
		for (const row of plan.sessions) if (row.reason !== "scratch-plan-unvisited") judged.add(row.dir);
		for (let pass = 0; pass < 10 && !plan.scanComplete; pass++) {
			plan = planScratch(f.home, f.deps, limits);
			for (const row of plan.sessions) if (row.reason !== "scratch-plan-unvisited") judged.add(row.dir);
		}
		expect(plan.scanComplete).toBe(true);
		for (const child of children) expect(judged.has(join(session, child)), `${child} must be judged`).toBe(true);
	} finally {
		f.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

test("NESTEDCURSOR1: two roots do not complete a census while a parent's children are pending", () => {
	const f = fixture();
	try {
		const { session, children } = amberTree(f.root);
		const rootB = join(f.work, "var", "agent-tmp-b");
		for (const label of ["b-0", "b-1"]) {
			mkdirSync(join(rootB, label), { recursive: true });
			writeFileSync(join(rootB, label, "f"), "x");
		}
		const previous = process.env.OMP_KIT_SCRATCH_ROOTS;
		process.env.OMP_KIT_SCRATCH_ROOTS = [f.root, rootB].join(delimiter);
		try {
			const limits = { entryBudget: 3, planMs: 60_000 };
			const judged = new Set<string>();
			let plan = planScratch(f.home, f.deps, limits);
			for (const row of plan.sessions) if (row.reason !== "scratch-plan-unvisited") judged.add(row.dir);
			for (let pass = 0; pass < 12 && !plan.scanComplete; pass++) {
				plan = planScratch(f.home, f.deps, limits);
				for (const row of plan.sessions) if (row.reason !== "scratch-plan-unvisited") judged.add(row.dir);
				if (plan.scanComplete)
					expect(plan.sessions.filter(row => row.reason === "scratch-plan-unvisited").map(row => row.dir))
						.toEqual([]);
			}
			expect(plan.scanComplete).toBe(true);
			for (const child of children) expect(judged.has(join(session, child)), `${child} must be judged`).toBe(true);
		} finally {
			if (previous === undefined) delete process.env.OMP_KIT_SCRATCH_ROOTS;
			else process.env.OMP_KIT_SCRATCH_ROOTS = previous;
		}
	} finally {
		f.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

test("NESTEDCURSOR1: a budget below a parent's child count advances inside the child sequence", () => {
	const f = fixture();
	try {
		// Amber's reproduction (Board 113518): one session dir with four nested work dirs plus a sibling.
		// Budget 3 judges the parent and two children per pass; the saved position must move inside the
		// child sequence, or the same first children are re-judged on every pass and the rest never come.
		const session = join(f.root, "2026-12-11T00-00-00Z-session");
		const children = Array.from({ length: 4 }, (_, index) => `omp-kit-work.${index + 1}`);
		for (const child of children) {
			mkdirSync(join(session, child), { recursive: true });
			writeFileSync(join(session, child, "f"), "x");
		}
		const sibling = join(f.root, "zz-sibling");
		mkdirSync(sibling, { recursive: true });
		writeFileSync(join(sibling, "f"), "x");
		const onDisk = [session, ...children.map(child => join(session, child)), sibling];
		const limits = { entryBudget: 3, planMs: 60_000 };
		// Passes until the census completes. A completing pass is a fresh census, so only the passes before
		// it are the monotone walk the position must carry.
		const plans = [planScratch(f.home, f.deps, limits)];
		for (let pass = 0; pass < 3 && !plans[plans.length - 1]!.scanComplete; pass++)
			plans.push(planScratch(f.home, f.deps, limits));
		const judgedEach = plans.map(plan => plan.sessions.filter(row => row.reason !== "scratch-plan-unvisited").map(row => row.dir));
		// The passes up to and including the completing one are the walk; a pass AFTER a completion is a
		// fresh census, which is why the loop stops there.
		const childJudgments = judgedEach.flat().filter(dir => children.some(child => dir === join(session, child)));
		expect(new Set(childJudgments).size, "every nested child is judged").toBe(children.length);
		expect(childJudgments.length, "no child is judged twice by the advancing walk").toBe(children.length);
		expect(plans[plans.length - 1]!.scanComplete, "the walk must finish").toBe(true);
		// The union reaches every dir: the parent, all four children, and the next sibling.
		expect([...new Set(judgedEach.flat())].sort()).toEqual([...onDisk].sort());
		// Deferred children are rows, not silent gaps, on the pass that ran out of budget.
		// The parent is a container (its budget belongs to the children), so the first pass judges three
		// children and the rest is deferred as rows.
		expect(plans[0]!.sessions.filter(row => row.reason === "scratch-plan-unvisited").map(row => row.dir))
			.toEqual(expect.arrayContaining([join(session, "omp-kit-work.4"), sibling]));
		// Control on a fresh store: a budget that fits the whole tree completes in one pass. (A completed
		// census clears the positions, so this also pins that the next run is a fresh census.)
		const control = fixture();
		try {
			const controlSession = join(control.root, "2026-12-11T00-00-00Z-session");
			for (const child of children) {
				mkdirSync(join(controlSession, child), { recursive: true });
				writeFileSync(join(controlSession, child, "f"), "x");
			}
			mkdirSync(join(control.root, "zz-sibling"), { recursive: true });
			writeFileSync(join(control.root, "zz-sibling", "f"), "x");
			const oneShot = planScratch(control.home, control.deps, { entryBudget: 6, planMs: 60_000 });
			expect(oneShot.scanComplete).toBe(true);
			expect(oneShot.sessions.filter(row => row.reason !== "scratch-plan-unvisited").map(row => row.dir).sort())
				.toEqual([controlSession, ...children.map(child => join(controlSession, child)), join(control.root, "zz-sibling")].sort());
		} finally {
			control.cleanup();
		}
	} finally {
		f.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

test("NESTEDCURSOR1: a vanished child position resumes by order instead of restarting the children", () => {
	const f = fixture();
	try {
		const session = join(f.root, "2026-12-11T00-00-00Z-session");
		const children = Array.from({ length: 4 }, (_, index) => `omp-kit-work.${index + 1}`);
		for (const child of children) mkdirSync(join(session, child), { recursive: true });
		const limits = { entryBudget: 3, planMs: 60_000 };
		planScratch(f.home, f.deps, limits);
		// The cursor names omp-kit-work.2; an apply between passes removed that child (its parent survived).
		rmSync(join(session, "omp-kit-work.2"), { recursive: true, force: true });
		const second = planScratch(f.home, f.deps, limits);
		const judged = second.sessions.filter(row => row.reason !== "scratch-plan-unvisited").map(row => row.dir);
		expect(judged, "the walk resumes after the vanished name, not at the first child")
			.not.toContain(join(session, "omp-kit-work.1"));
		// The first pass judged children 1-3 (the container is free); the resume must continue past the
		// vanished 2 to the children that are still pending.
		expect(judged).toContain(join(session, "omp-kit-work.4"));
		// Whole parent gone: the position no longer resolves to a live name, so the walk resumes by name
		// order over the root — the next sibling is judged, and the pass does not restart at the head.
		const other = join(f.root, "2026-12-11T00-00-00Z-session-b");
		mkdirSync(other, { recursive: true });
		rmSync(session, { recursive: true, force: true });
		const third = planScratch(f.home, f.deps, limits);
		const judgedThird = third.sessions.filter(row => row.reason !== "scratch-plan-unvisited").map(row => row.dir);
		expect(judgedThird[0], "resume after the vanished parent, not from the head of the root").toBe(other);
	} finally {
		f.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

test("SCRATCHPLANBOUND1 A: a completed lsof snapshot decides holding, and an incomplete one falls back", async () => {
	const { defaultLiveness } = await import("../../src/scratch.ts");
	const { closeSync, openSync } = await import("node:fs");
	const tmp = ownedTmp("owner-live", { root: scratch });
	const home = realpathSync(tmp.path);
	const saved = process.env.OMP_KIT_SESSION_OWNERS_DIR;
	const owners = join(home, "session-owners");
	mkdirSync(owners, { recursive: true });
	process.env.OMP_KIT_SESSION_OWNERS_DIR = owners;
	const session = "2026-12-12T00-00-00Z-aaaaaaaa-bbbb-cccc";
	const lock = join(owners, `${session}.lock`);
	writeFileSync(lock, "");
	// This process holds the lock open, so a per-session lsof would say "held". The completed snapshot is the
	// census: absence from it must mean not-held even then, or the guard would never fire.
	const handle = openSync(lock, "r");
	try {
		const liveness = defaultLiveness();
		// Fixture-scaled bounds, not literals: WALLCLOCK1 refuses a hard-coded child deadline in a test.
		const snapshotMs = Math.round(fixtureDeadlineS(5) * 1000);
		expect(liveness.seatLive!("agent", session, { snapshot: new Set<string>(), timeoutMs: snapshotMs })).toBe(false);
		expect(liveness.seatLive!("agent", session, { snapshot: new Set([lock]), timeoutMs: snapshotMs })).toBe(true);
		// Incomplete snapshot: the per-session probe decides, and it sees the open descriptor. This runs a
		// real lsof, so it retries rather than flake under load; a persistent null still fails, because that
		// would mean the fallback silently stopped probing. Fixture-scaled bounds keep the worst case inside
		// this test's deadline.
		let fallback: boolean | null = null;
		for (let attempt = 0; attempt < 3 && fallback !== true; attempt++) {
			fallback = liveness.seatLive!("agent", session, { snapshot: null, timeoutMs: snapshotMs });
		}
		expect(fallback, "the per-session probe must observe the open descriptor, not a timeout").toBe(true);
	} finally {
		closeSync(handle);
		if (saved === undefined) delete process.env.OMP_KIT_SESSION_OWNERS_DIR;
		else process.env.OMP_KIT_SESSION_OWNERS_DIR = saved;
		tmp.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

test("SCRATCHPLANBOUND1 B: an unreadable process table falls back to the caller's probe, never to dead", async () => {
	const { censusProbe } = await import("../../src/scratch.ts");
	const calls: string[] = [];
	const caller = (owner: { pid: number; start: string }) => {
		calls.push(`${owner.pid}|${owner.start}`);
		return { state: "dead" as const, evidence: { pid: owner.pid, recorded_start: owner.start, observed_start: null, stat: null, signal0: null, reason: "planted" } };
	};
	const unreadable = () => ({ rc: null, timed_out: false, stdout: "" });
	const owner = { pid: 4242, start: "Mon Dec 1 00:00:00 2026" };
	// Unreadable table + caller probe: the caller decides.
	expect(censusProbe(false, caller, unreadable)(owner).state).toBe("dead");
	expect(calls).toEqual(["4242|Mon Dec 1 00:00:00 2026"]);
	// Unreadable table and no caller probe: unknown, never a fabricated death.
	expect(censusProbe(false, undefined, unreadable)(owner).state).toBe("unknown");
}, fixtureDeadlineS(60) * 1000);

test("SCRATCHPLANBOUND1 C: the probe memo is keyed on pid AND start, so a reused pid re-probes", async () => {
	const { censusProbe } = await import("../../src/scratch.ts");
	const calls: string[] = [];
	const caller = (owner: { pid: number; start: string }) => {
		calls.push(`${owner.pid}|${owner.start}`);
		return { state: "dead" as const, evidence: { pid: owner.pid, recorded_start: owner.start, observed_start: null, stat: null, signal0: null, reason: "planted" } };
	};
	const probe = censusProbe(false, caller, () => ({ rc: null, timed_out: false, stdout: "" }));
	probe({ pid: 5151, start: "Mon Dec 1 00:00:00 2026" });
	probe({ pid: 5151, start: "Tue Dec 2 00:00:00 2026" });
	probe({ pid: 5151, start: "Mon Dec 1 00:00:00 2026" });
	// Same pid, different start: two probes. The repeated (pid,start) pair is served from the memo.
	expect(new Set(calls).size, `distinct probes: ${calls.join(", ")}`).toBe(2);
	expect(calls.length).toBe(2);
}, fixtureDeadlineS(60) * 1000);

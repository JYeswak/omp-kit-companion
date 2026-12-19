import { expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { RunResult, RunSyncOptions } from "../../src/kitlib/run.ts";
import type { InspectDeps } from "../../src/scratch.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type * as ScratchModule from "../../src/scratch.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const scratch = join(resolve(import.meta.dir, "../.."), "var", "agent-tmp");
mkdirSync(scratch, { recursive: true });

/** A host whose interpreter start-up alone costs more than the fixed per-tree walk budget: the probe
 * cannot finish inside its own deadline (the loaded-host symptom, 0.88 s against a 0.75 s budget) and a
 * preview handed a deadline below that start-up reports the ordinary timeout. Both answers are decided
 * from the deadline the product passes, so the fixture never sleeps and never reads the clock. */
const STARTUP_S = 1.2;
const PAYLOAD = "exact";
const NEWEST_MS = 1_600_000_000_000;

function settled(fields: Partial<RunResult> = {}): RunResult {
	return { rc: 0, timed_out: false, killed: false, stdout: new Uint8Array(), stderr: new Uint8Array(),
		truncated: false, elapsed_s: 0, total_truncated: false, captured_bytes: 0, streamed_bytes: 0,
		stream_dropped_bytes: 0, sink_error: null, ...fields };
}

test("scratch plan measures a tree whose interpreter start-up exceeds the fixed walk budget", async () => {
	// Runtime-selected specifier: plant-parent.sh points this at the parent tree's copy of the module,
	// so a static import could not express both the candidate and the planted-negative run.
	const mod = await import(process.env.SCRATCH_PLAN_BUDGET ?? "../../src/scratch.ts") as typeof ScratchModule;
	const tmp = ownedTmp("scratch-plan-budget", { root: scratch });
	const home = realpathSync(tmp.path);
	const root = join(home, "var", "agent-tmp");
	const dir = join(root, "slowed");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "payload"), PAYLOAD);
	const saved = [process.env.OMP_KIT_SCRATCH_ROOTS, process.env.XDG_STATE_HOME];
	process.env.OMP_KIT_SCRATCH_ROOTS = root;
	process.env.XDG_STATE_HOME = join(home, "state");
	const budgets: number[] = [];
	const measureRun = (argv: readonly string[], opts: RunSyncOptions): RunResult => {
		// The start-up probe is the only `-c pass` leaf; it cannot finish inside its own deadline here.
		if (argv.length === 4 && argv[3] === "pass") return settled({ rc: null, timed_out: true, killed: true });
		budgets.push(opts.deadline_s);
		if (opts.deadline_s < STARTUP_S) return settled({ rc: null, timed_out: true, killed: true });
		return settled({ stdout: new TextEncoder().encode(JSON.stringify([PAYLOAD.length, NEWEST_MS, null, []])) });
	};
	const deps: InspectDeps = {
		liveness: { signalAlive: () => false, psVisible: () => false, processStart: () => null },
		run: () => ({ code: 1, stdout: "", stderr: "" }),
		checkoutProbe: () => null,
		statfs: () => ({ bavail: 40, blocks: 100 }),
		systemTempBases: [],
	};
	try {
		const plan = mod.planScratch(home, deps, { measureRun });
		const row = plan.sessions.find(session => session.dir === dir);
		// The fixed walk budget alone cannot cover this start-up, so only a budget that adds the measured
		// allowance past it can report a size here.
		expect(row?.sizeBytes).toBe(PAYLOAD.length);
		expect(row?.sizeStatus).toBeUndefined();
		expect(budgets.length).toBeGreaterThan(0);
		expect(Math.max(...budgets)).toBeGreaterThanOrEqual(STARTUP_S);
	} finally {
		for (const [index, key] of ["OMP_KIT_SCRATCH_ROOTS", "XDG_STATE_HOME"].entries()) {
			const value = saved[index];
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

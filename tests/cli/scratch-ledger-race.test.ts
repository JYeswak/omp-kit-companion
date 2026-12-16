import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as ScratchModule from "../../src/scratch.ts";
import type { ScratchCreateDeps } from "../../src/scratch.ts";
import type { ProbeState } from "../../src/kitlib/proc.ts";
import { tryPrivateLock } from "../../src/kitlib/lock.ts";
import { makeWorldRepo } from "./scratch-world.ts";

// The planted replay selects the parent's module without reverting the checkout.
const scratch: typeof ScratchModule = await import(process.env.SCRATCH_MODULE ?? "../../src/scratch.ts");
const MODULE = new URL("../../src/scratch.ts", import.meta.url).href;
const agent = "ScratchLedgerRace";
const seat = "01a15012-af9e-7628-bee6-496084668412";
const start = "Mon Oct 19 17:32:44 2026";
const cleanup: (() => void)[] = [];
const saved = {
	OMP_KIT_SCRATCH_ROOTS: process.env.OMP_KIT_SCRATCH_ROOTS,
	OMP_KIT_SCRATCH_SEAT_CAP_BYTES: process.env.OMP_KIT_SCRATCH_SEAT_CAP_BYTES,
	OMP_KIT_SCRATCH_LEDGER_LOCK_MS: process.env.OMP_KIT_SCRATCH_LEDGER_LOCK_MS,
	XDG_STATE_HOME: process.env.XDG_STATE_HOME,
};
afterEach(() => {
	for (const remove of cleanup.splice(0)) remove();
	for (const [key, value] of Object.entries(saved)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

const CHILD_CODE = `
const args = JSON.parse(process.env.SCRATCH_LEDGER_ARGS ?? "{}");
const mod = process.env.SCRATCH_MODULE ?? args.module;
const scratch = await import(mod);
const deps = {
	callerSeat: () => ({ agent: args.agent, sessions: [args.seat], main: args.seat, own: args.seat }),
	liveness: {
		signalAlive: () => false, psVisible: () => false, processStart: () => args.start, seatLive: () => true,
		probe: ({ pid, start: recorded_start }) => ({
			state: "dead", evidence: { pid, recorded_start, observed_start: null, stat: null, signal0: "esrch", reason: "fixture: dead" },
		}),
	},
	run: () => ({ code: 1, stdout: "", stderr: "" }),
	now: Date.now(), bootMs: 0, checkoutProbe: () => null, systemTempBases: [],
};
const res = args.mode === "create"
	? scratch.createScratch(args.label, args.repo, deps, {}, false, args.ledger)
	: { ok: scratch.releaseBudgetEntry(args.ledger, args.dir) };
console.log(JSON.stringify(res));
process.exit(res.ok ? 0 : 1);
`;

function fixture() {
	const { repo, agentTmp: root, remove } = makeWorldRepo("scratch-ledger-race");
	cleanup.push(remove);
	const ledger = join(repo, "budgets.json");
	const state = join(repo, "state");
	mkdirSync(join(state, "omp-kit"), { recursive: true, mode: 0o700 });
	process.env.OMP_KIT_SCRATCH_ROOTS = root;
	process.env.OMP_KIT_SCRATCH_SEAT_CAP_BYTES = "999999999999";
	process.env.OMP_KIT_SCRATCH_LEDGER_LOCK_MS = "10000";
	process.env.XDG_STATE_HOME = state;
	const deps: ScratchCreateDeps = {
		callerSeat: () => ({ agent, sessions: [seat], main: seat, own: seat }),
		liveness: {
			signalAlive: () => false, psVisible: () => false, processStart: () => start, seatLive: () => true,
			probe: ({ pid, start: recorded_start }) => {
				const state: ProbeState = "dead";
				return { state, evidence: { pid, recorded_start, observed_start: null, stat: null, signal0: "esrch", reason: "fixture: dead" } };
			},
		},
		run: () => ({ code: 1, stdout: "", stderr: "" }),
		now: Date.parse("2026-10-20T00:00:00Z"), bootMs: 0, checkoutProbe: () => null, systemTempBases: [],
	};
	return { repo, root, ledger, deps };
}

async function runChild(args: Record<string, unknown>): Promise<{ stdout: string; exitCode: number }> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	env.SCRATCH_LEDGER_ARGS = JSON.stringify(args);
	// The child loads the runtime-selected module so a planted replay can point it at the unlocked file.
	const proc = Bun.spawn([process.execPath, "-e", CHILD_CODE], { env, stdout: "pipe", stderr: "pipe" });
	const [stdout, exited] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
	return { stdout, exitCode: exited };
}

test("N concurrent createScratch and release calls agree on one ledger entry per dir", async () => {
	const N = 6;
	const ROUNDS = 4;
	let createLost = 0;
	let releaseLost = 0;
	for (let round = 0; round < ROUNDS; round++) {
		const f = fixture();
		const created = await Promise.all(Array.from({ length: N }, () => runChild({
			mode: "create", label: "race", repo: f.repo, ledger: f.ledger, module: MODULE, agent, seat, start,
		})));
		expect(created.every(r => r.exitCode === 0)).toBe(true);
		const afterCreate = JSON.parse(readFileSync(f.ledger, "utf8"));
		const dirs = Object.keys(afterCreate.dirs ?? {});
		createLost += N - dirs.length;
		const released = await Promise.all(dirs.map(dir => runChild({ mode: "release", ledger: f.ledger, dir, module: MODULE })));
		expect(released.every(r => r.exitCode === 0)).toBe(true);
		const afterRelease = JSON.parse(readFileSync(f.ledger, "utf8"));
		releaseLost += dirs.filter(dir => afterRelease.dirs?.[dir]?.released !== true).length;
	}
	console.log(`ledger-race create lost=${createLost} of ${N * ROUNDS}; release lost=${releaseLost} of ${N * ROUNDS}`);
	expect(createLost).toBe(0);
	expect(releaseLost).toBe(0);
}, 120_000);

test("a busy ledger lock past its deadline refuses with a named reason and never writes blind", () => {
	const f = fixture();
	process.env.OMP_KIT_SCRATCH_LEDGER_LOCK_MS = "50";
	const lock = tryPrivateLock({ namespace: "scratch-budget-ledger", path: f.ledger });
	expect(lock).not.toBeNull();
	try {
		const res = scratch.createScratch("busy", f.repo, f.deps, {}, false, f.ledger);
		expect(res.ok).toBe(false);
		expect(res.reason).toBe("ledger-lock-busy");
		expect(existsSync(f.ledger)).toBe(false);
	} finally {
		lock?.release();
	}
});

test("ledger-unavailable and ledger-write-failed keep their meanings under the lock", () => {
	const f = fixture();
	writeFileSync(f.ledger, "{not json");
	const unavailable = scratch.createScratch("bad", f.repo, f.deps, {}, false, f.ledger);
	expect(unavailable.ok).toBe(false);
	expect(unavailable.reason).toBe("ledger-unavailable");
	const g = fixture();
	mkdirSync(g.ledger);
	const writeFailed = scratch.createScratch("writefail", g.repo, g.deps, {}, false, g.ledger);
	expect(writeFailed.ok).toBe(false);
	expect(writeFailed.reason).toBe("ledger-write-failed");
});

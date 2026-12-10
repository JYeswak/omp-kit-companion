import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import type * as ScratchModule from "../../src/scratch.ts";
import type { InspectDeps } from "../../src/scratch.ts";
import type { ProbeState } from "../../src/kitlib/proc.ts";
import { makeWorldRepo } from "./scratch-world.ts";

// The planted replay selects the parent's module without reverting the checkout.
const scratch: typeof ScratchModule = await import(process.env.SCRATCH_MODULE ?? "../../src/scratch.ts");
const agent = "ScratchBudgetSeat";
const seat = "01a15012-af9e-7628-bee6-496084668412";
const child = "01a1502a-5647-76ba-89c5-949087f3e283";
const ownerPid = 59031;
const userPid = 59032;
const start = "Mon Oct 19 17:32:44 2026";
const cap = 100;
const cleanup: (() => void)[] = [];
const saved = { OMP_KIT_SCRATCH_ROOTS: process.env.OMP_KIT_SCRATCH_ROOTS,
	OMP_KIT_SCRATCH_SEAT_CAP_BYTES: process.env.OMP_KIT_SCRATCH_SEAT_CAP_BYTES, XDG_STATE_HOME: process.env.XDG_STATE_HOME };

afterEach(() => {
	for (const remove of cleanup.splice(0)) remove();
	for (const [key, value] of Object.entries(saved)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

interface Use {
	creator?: "same" | "absent";
	lease?: boolean | null;
	fd?: "open" | "unknown";
	user?: "live" | "unknown" | "dead" | "malformed";
	pid?: "live";
	bin?: "hold" | "evidence";
}

function fixture(use: Use) {
	const { repo, agentTmp: root, remove } = makeWorldRepo("scratch-seat-budget");
	cleanup.push(remove);
	const dir = join(root, `work.${ownerPid}`);
	const ledger = join(repo, "budgets.json");
	const home = join(repo, "home");
	const state = join(home, "state");
	mkdirSync(join(state, "omp-kit"), { recursive: true, mode: 0o700 });
	mkdirSync(dir);
	process.env.OMP_KIT_SCRATCH_ROOTS = root;
	process.env.OMP_KIT_SCRATCH_SEAT_CAP_BYTES = String(cap);
	process.env.XDG_STATE_HOME = state;
	writeFileSync(join(dir, ".owner"), JSON.stringify({ pid: ownerPid, process_start: start, argv0: "omp-kit",
		label: "work", repo, created_at: "2026-10-19T17:32:44Z", agent, session: seat,
		...(use.bin === "hold" ? { bin: "hold", purpose: "fixture", bead: "test-hold", expires: "2026-10-25" }
			: use.bin === "evidence" ? { bin: "evidence", purpose: "fixture" } : {}),
		...(use.creator === "absent" ? {} : { creator_session: use.creator === "same" ? seat : child }) }));
	writeFileSync(ledger, JSON.stringify({ version: 1, dirs: { [dir]: { budget: cap, agent, bead: null, released: false } } }));
	if (use.user !== undefined) writeFileSync(join(dir, ".users"), use.user === "malformed" ? "broken"
		: JSON.stringify({ version: 1, users: [{ pid: userPid, start }] }));
	const deps: InspectDeps = {
		callerSeat: () => ({ agent, sessions: [seat], main: seat, own: seat }),
		liveness: {
			signalAlive: () => false, psVisible: () => false, processStart: () => start,
			seatLive: (_agent, session) => session === seat ? true : session === child ? (use.lease === undefined ? false : use.lease) : null,
			probe: ({ pid, start: recorded_start }) => {
				const state: ProbeState = pid === userPid && use.user !== "malformed" ? use.user ?? "dead" : use.pid ?? "dead";
				return { state, evidence: { pid, recorded_start, observed_start: state === "live" ? recorded_start : null,
					stat: null, signal0: state === "live" ? "alive" : state === "dead" ? "esrch" : null, reason: `fixture: ${state}` } };
			},
		},
		run: args => {
			if (args[0] === "lsof") {
				if (use.fd === "unknown") return { code: null, stdout: "", stderr: "", timedOut: true };
				if (use.fd === "open") return { code: 0, stdout: `p1234\nn${dir}/work\n`, stderr: "" };
			}
			return { code: 1, stdout: "", stderr: "" };
		},
		now: Date.parse("2026-10-20T00:00:00Z"), bootMs: 0, checkoutProbe: () => null, systemTempBases: [],
	};
	return { dir, ledger, home, root, deps, plan: () => scratch.planScratch(home, deps),
		create: (label = "next", budgetBytes = 1) => scratch.createScratch(label, repo, deps, { budgetBytes }, false, ledger) };
}

const cases: [name: string, use: Use, action: "REAP" | "LIVE" | "SKIP"][] = [
	["dead child of a live seat", {}, "REAP"],
	["dead child with a lingering owner pid", { pid: "live" }, "REAP"],
	["live child", { lease: true }, "LIVE"],
	["unproven child lease", { lease: null }, "SKIP"],
	["dead child with an open fd", { fd: "open" }, "LIVE"],
	["dead child with unavailable fd proof", { fd: "unknown" }, "SKIP"],
	["dead child with a live registered user", { user: "live" }, "LIVE"],
	["dead child with an unproven registered user", { user: "unknown" }, "LIVE"],
	["dead child with malformed user records", { user: "malformed" }, "LIVE"],
	["dead child with a dead registered user", { user: "dead" }, "REAP"],
	["seat-created dir", { creator: "same" }, "LIVE"],
	["legacy seat-created dir", { creator: "absent" }, "LIVE"],
	["held dir", { bin: "hold" }, "LIVE"],
	["untransferred evidence", { bin: "evidence" }, "SKIP"],
];

test.each(cases)("plan and admission at the seat cap: %s", (_name, input, action) => {
	const { dir, ledger, plan, create } = fixture(input);
	expect(plan().sessions.find(row => row.dir === dir)?.action).toBe(action);
	expect(create()).toMatchObject(action === "REAP" ? { ok: true, reason: "created" }
		: { ok: false, reason: "seat-budget-exceeded" });
	expect(scratch.readBudgetLedger(ledger)?.dirs[dir]?.released).toBe(false);
	expect(existsSync(dir)).toBe(true);
});

test("a child proven ended can still be planned in a partial preview", () => {
	const { dir, root, home, plan } = fixture({});
	process.env.OMP_KIT_SCRATCH_ROOTS = [root, join(home, "unavailable")].join(delimiter);
	const result = plan();
	expect(result.overall).toBe("PARTIAL");
	expect(result.sessions.find(row => row.dir === dir)?.action).toBe("REAP");
});

test("a resumed child counts again; apply retires it only after it ends", () => {
	const use: Use = {};
	const { dir, root, home, deps, ledger, plan, create } = fixture(use);
	const planned = plan().sessions.find(row => row.dir === dir)!;
	expect(planned.action).toBe("REAP");
	expect(create("next").ok).toBe(true);
	use.lease = true;
	expect(create("too-early")).toMatchObject({ ok: false, reason: "seat-budget-exceeded" });
	expect(scratch.applyReap(dir, root, planned, { ...deps, home }).action).toBe("SKIP");
	expect(existsSync(dir)).toBe(true);
	use.lease = false;
	const resumedDuringApply: InspectDeps["run"] = (args, opts) => {
		if (args.includes("-F0p") && args.at(-1)?.endsWith(`.delete-${process.pid}`)) use.lease = true;
		return deps.run(args, opts);
	};
	expect(scratch.applyReap(dir, root, planned, { ...deps, home, run: resumedDuringApply }).action).toBe("SKIP");
	expect(use.lease).toBe(true);
	expect(existsSync(dir)).toBe(true);
	use.lease = false;
	expect(scratch.applyReap(dir, root, planned, { ...deps, home }).action).toBe("REAP");
	expect(existsSync(dir)).toBe(false);
	expect(create("replacement", cap - 1).ok).toBe(true);
	expect(scratch.readBudgetLedger(ledger)?.dirs[dir]?.released).toBe(true);
	expect(create("over-cap")).toMatchObject({ ok: false, reason: "seat-budget-exceeded" });
});

test("quarantine expiry waits for the child rather than the live seat", () => {
	const use: Use = { lease: true };
	const { dir, home, deps } = fixture(use);
	const quarantine = scratch.quarantineDir(home);
	mkdirSync(quarantine, { recursive: true, mode: 0o700 });
	const expired = join(quarantine, scratch.quarantineEntryFor(`work.${ownerPid}`, new Date("2026-10-10T00:00:00Z")));
	renameSync(dir, expired);
	expect(scratch.applyQuarantineExpiry(home, { ...deps, home }).find(row => row.dir === expired)?.action).toBe("LIVE");
	expect(existsSync(expired)).toBe(true);
	use.lease = false;
	expect(scratch.applyQuarantineExpiry(home, { ...deps, home }).find(row => row.dir === expired)?.action).toBe("DELETE");
	expect(existsSync(expired)).toBe(false);
});

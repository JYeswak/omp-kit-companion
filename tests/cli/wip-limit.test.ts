// WIPLIMIT1 (ompkit-5kon1, J-2026-12-04-10): one home for every test named
// WIPLIMIT1, so the acceptance boxes run one file and the over-cap suites
// (preflight.test.ts, board-reservations.test.ts) shrink instead of growing
// (MODULESIZE1). A seat holds up to 5 in_progress beads, one per background
// lane; the 6th claim is refused naming the five held, and bead-scoped path
// ownership keeps lanes from releasing or borrowing each other's holds.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderEnvelope } from "../../src/kitlib/findings.ts";
import { run, runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { fakeBoard } from "./lib/fake-board.ts";
import { createFlywheelHost, toolCall } from "../fleet-guard/kit-flywheel-host";
import type * as PreflightModule from "../../src/preflight.ts";
import type * as ReservationsModule from "../../src/fleet-guard/board-reservations.ts";
import type { FlywheelExecResult } from "../../extensions/kit-flywheel-guard";

// Runtime-selected so the planted-negative boxes can point at the parent
// commit's copies (PREFLIGHT_MODULE for box [b], BOARD_RESERVATIONS for box
// [c], FLYWHEEL_GUARD_MODULE for box [d] via kit-flywheel-host); static
// imports cannot work here because the specifier is harness-selected.
const { preflightBead: preflightBeadUnderTest } = await import(process.env.PREFLIGHT_MODULE ?? "../../src/preflight.ts") as typeof PreflightModule;
const { BoardReservations } = await import(process.env.BOARD_RESERVATIONS ?? "../../src/fleet-guard/board-reservations.ts") as typeof ReservationsModule;

const base = ownedTmp("wip-limit-test").path;
afterAll(() => { for (const b of boards) b.stop(); });

async function sh(cmd: string[], cwd: string, env?: Record<string, string>): Promise<string> {
	const r = await run(cmd, { cwd, deadline_s: fixtureDeadlineS(60), env: { ...process.env, ...env } });
	const out = new TextDecoder().decode(r.stdout);
	if (r.rc !== 0) throw new Error(`${cmd.join(" ")} -> ${r.rc}: ${new TextDecoder().decode(r.stderr)}`);
	return out;
}

async function repoWithChain(name: string): Promise<string> {
	const repo = join(base, name);
	mkdirSync(repo, { recursive: true });
	await sh(["git", "init", "-q"], repo);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "--allow-empty", "-m", "root [test]"], repo);
	return repo;
}

// --- claim admission: 4 held -> 5th admitted; 5 held -> 6th refused naming five; rework counts; reclaim admitted.

test("WIPLIMIT1 a seat holds 5 beads and the 6th is refused naming the five; rework counts; reclaim admitted", async () => {
	const repo = await repoWithChain("wiplimit");
	// OMP_KIT_WIP_LIMIT: "" neutralizes any ambient override so the test pins the
	// code default (5) rather than the ambient environment.
	const env = { OMP_KIT_WIP_LIMIT: "" };
	const open = { id: "kit-wip", status: "open", assignee: "", updated_at: "2026-12-19T00:00:00Z", labels: [] as string[], acceptance_criteria: "- [x] [a] [build] done\n" };
	const active = { id: "kit-wip", status: "rework", assignee: "Seat", updated_at: "2026-12-19T00:00:00Z", labels: [] as string[], acceptance_criteria: "- [x] [a] [build] done\n" };
	const heldRow = (id: string, status: string) => ({ id, status, assignee: "Seat", updated_at: "2026-12-19T00:00:00Z" });
	const readFor = (shown: Record<string, unknown>, heldIds: [string, string][]) => async (args: string[]): Promise<unknown> => {
		if (args[0] === "show") return [shown];
		if (args[0] === "list") return heldIds.map(([id, status]) => heldRow(id, status));
		if (args[0] === "dep") return [];
		throw new Error(`unexpected tracker read: ${args.join(" ")}`);
	};
	// Four held (three in_progress plus one rework): the 5th claim is admitted.
	const admitted = await preflightBeadUnderTest("claim", repo, open.id, { actor: "Seat", env, read: readFor(open, [["h1", "in_progress"], ["h2", "in_progress"], ["h3", "in_progress"], ["h4", "rework"]]) });
	expect(admitted.findings.filter(f => f.blocking).map(f => f.code)).toEqual([]);
	expect(admitted.ok, renderEnvelope(admitted)).toBe(true);
	// Five held: the 6th is refused SEAT_BUSY naming all five and the limit.
	const refused = await preflightBeadUnderTest("claim", repo, open.id, { actor: "Seat", env, read: readFor(open, [["h1", "in_progress"], ["h2", "in_progress"], ["h3", "in_progress"], ["h4", "rework"], ["h5", "in_progress"]]) });
	expect(refused.ok).toBe(false);
	const busy = refused.findings.filter(f => f.blocking).map(f => f.code);
	expect(busy).toContain("SEAT_BUSY");
	const detail = refused.findings.find(f => f.code === "SEAT_BUSY")?.detail ?? "";
	for (const id of ["h1", "h2", "h3", "h4", "h5"]) expect(detail).toContain(id);
	expect(detail).toContain("limit 5");
	// Rework counts toward the limit: five rework holds refuse the 6th too.
	const reworkRefused = await preflightBeadUnderTest("claim", repo, open.id, { actor: "Seat", env, read: readFor(open, [["r1", "rework"], ["r2", "rework"], ["r3", "rework"], ["r4", "rework"], ["r5", "rework"]]) });
	expect(reworkRefused.ok).toBe(false);
	expect(reworkRefused.findings.filter(f => f.blocking).map(f => f.code)).toContain("SEAT_BUSY");
	// Reclaim: the target itself is never a new holding, so the seat's own rework bead
	// plus four others is still room.
	const reclaim = await preflightBeadUnderTest("claim", repo, active.id, { actor: "Seat", env, read: readFor(active, [["kit-wip", "rework"], ["h1", "in_progress"], ["h2", "rework"], ["h3", "in_progress"], ["h4", "in_progress"]]) });
	expect(reclaim.findings.filter(f => f.blocking).map(f => f.code)).toEqual([]);
	expect(reclaim.ok, renderEnvelope(reclaim)).toBe(true);
});

// --- bead-scoped path ownership: same-seat overlap naming another bead refuses; release is bead-scoped.

const boards: Array<ReturnType<typeof fakeBoard>> = [];

function setup() {
	const board = fakeBoard();
	boards.push(board);
	const dir = ownedTmp("wip-limit-board").path;
	const make = (sub: string, doFetch?: typeof fetch) => new BoardReservations({ url: board.url, token: "t", stateDir: `${dir}/${sub}`, fetch: doFetch });
	return { board, make };
}

test("WIPLIMIT1 bead-scoped ownership: a same-seat overlap naming a different bead is refused, the same bead reuses, a bead-scoped release completes only the named hold, and check names the covering bead", async () => {
	const { board, make } = setup();
	const lane1 = make("lane1");
	const lane2 = make("lane2");
	// Lane 1 takes scripts/x.py for bead-A: the grant carries the bead.
	const first = await lane1.reserve("omp-kit", "SeatA", ["scripts/x.py"], 3600, "bead-A");
	expect(first.granted.length).toBe(1);
	expect(first.granted[0]!.bead).toBe("bead-A");
	// The same seat's second lane for another bead is refused; the conflict names the covering bead.
	const clash = await lane2.reserve("omp-kit", "SeatA", ["scripts/x.py"], 3600, "bead-B");
	expect(clash.granted).toEqual([]);
	expect(clash.conflicts.length).toBe(1);
	expect(clash.conflicts[0]!.bead).toBe("bead-A");
	// The same bead reuses the hold in place: no second task, still one grant, no conflict.
	const again = await lane1.reserve("omp-kit", "SeatA", ["scripts/x.py"], 3600, "bead-A");
	expect(again.granted.length).toBe(1);
	expect(again.conflicts).toEqual([]);
	expect(board.tasks.filter((t) => t.state === "claimed").length).toBe(1);
	// A second hold for another bead on another path, then a bead-scoped release completes only bead-A's.
	expect((await lane1.reserve("omp-kit", "SeatA", ["scripts/y.py"], 3600, "bead-B")).granted.length).toBe(1);
	expect(await lane1.release("omp-kit", "SeatA", [], "bead-A")).toBe(1);
	expect(board.tasks.map((t) => [t.labels.path, t.state])).toEqual([["scripts/x.py", "completed"], ["scripts/y.py", "claimed"]]);
	// Check reports the covering bead: the freepath is uncovered, the held path is covered, and a foreign
	// seat's check names bead-B on the conflict.
	const lane3 = make("lane3");
	expect((await lane3.check("omp-kit", "SeatA", "scripts/x.py")).covered).toBe(false);
	expect((await lane3.check("omp-kit", "SeatA", "scripts/y.py")).covered).toBe(true);
	const foreign = await lane3.check("omp-kit", "SeatB", "scripts/y.py");
	expect(foreign.covered).toBe(false);
	expect(foreign.conflicts.length).toBe(1);
	expect(foreign.conflicts[0]!.bead).toBe("bead-B");
});

// --- wipclaim-level controls through a fake tracker binary: 6th refused naming five; 4 held leaves room.

/** A fake tracker: `show` answers the target bead, `list` answers the seat's held beads from a fixture file. */
function fakeTracker(name: string, held: string[], target?: { status: string; assignee: string | null }): { repo: string; env: Record<string, string> } {
	const bin = join(base, `bin-${name}`);
	mkdirSync(bin, { recursive: true });
	const bead = { id: "kit-new", status: target?.status ?? "open", assignee: target?.assignee ?? null, updated_at: "2026-12-16T00:00:00Z", labels: [], acceptance_criteria: "- [ ] [a] [build] x\n" };
	const rows = JSON.stringify(held.map((id) => ({ id })));
	writeFileSync(join(bin, "br"), `#!/bin/sh\ncase "$1" in\n\tshow) printf '%s' '${JSON.stringify([bead])}' ;;\n\tlist) printf '%s' '${rows}' ;;\n\t*) exit 0 ;;\nesac\n`);
	chmodSync(join(bin, "br"), 0o755);
	const repo = join(base, `repo-${name}`);
	mkdirSync(join(repo, ".beads"), { recursive: true });
	const config = join(base, `fleet-${name}.json`);
	writeFileSync(config, JSON.stringify({ sessions: [] }));
	return { repo, env: { PATH: `${bin}:${process.env["PATH"] ?? ""}`, BEADS_DB: "", BEADS_DIR: "", OMP_KIT_FLEET_WATCH_CONFIG: config } };
}

const codes = (findings: { code: string; blocking?: boolean }[]): string[] => findings.filter(f => f.blocking !== false).map(f => f.code).sort();

test("WIPLIMIT1 control: the sixth claim is refused and names the five the seat holds", async () => {
	const { repo, env } = fakeTracker("sixth", ["kit-7", "kit-8", "kit-9", "kit-10", "kit-11"]);
	const out = await preflightBeadUnderTest("claim", repo, "kit-new", { actor: "Holder", env });
	expect(codes(out.findings)).toContain("SEAT_BUSY");
	const busy = out.findings.find(f => f.code === "SEAT_BUSY");
	expect(busy?.detail).toContain("kit-7, kit-8, kit-9, kit-10, kit-11");
	expect(busy?.detail).toContain("limit 5");
});

test("WIPLIMIT1 control: four held beads leave room, so the fifth claim is admitted", async () => {
	const { repo, env } = fakeTracker("room", ["kit-7", "kit-8", "kit-9", "kit-10"]);
	const out = await preflightBeadUnderTest("claim", repo, "kit-new", { actor: "Holder", env });
	expect(codes(out.findings)).not.toContain("SEAT_BUSY");
});
// --- native guard: a 2nd held claim executes; the 6th is refused naming the five.

function guardFixture(name: string) {
	const project = join(base, `guard-wip-${name}`);
	mkdirSync(join(project, ".beads"), { recursive: true });
	writeFileSync(join(project, ".owner"), JSON.stringify({
		pid: process.pid, label: "wip-limit-guard-test", repo: project, created: new Date().toISOString(),
	}));
	const db = join(project, ".beads", "beads.db");
	const runBr = (args: string[], actor = "ClaimFixture"): FlywheelExecResult => {
		const result = runSync(["br", ...args, "--db", db, "--actor", actor, "--json", "--no-auto-import", "--no-auto-flush"], {
			cwd: project, env: { ...process.env, HOME: project }, deadline_s: fixtureDeadlineS(10),
		});
		if (result.rc === null) throw new Error(`br call timed out or truncated: ${args.join(" ")}`);
		return { code: result.rc, stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr) };
	};
	// --db is pinned inline at the call site (not via runBr, which appends its
	// own --db): the staged br-init gate reads the call site.
	const initRaw = runSync(["br", "init", "--prefix", "gc", "--db", join(project, ".beads", "beads.db"), "--actor", "ClaimFixture", "--json", "--no-auto-import", "--no-auto-flush"], {
		cwd: project, env: { ...process.env, HOME: project }, deadline_s: fixtureDeadlineS(10),
	});
	if (initRaw.rc === null) throw new Error("br init timed out or truncated");
	const init = { code: initRaw.rc, stdout: new TextDecoder().decode(initRaw.stdout), stderr: new TextDecoder().decode(initRaw.stderr) };
	if (init.code !== 0) throw new Error(init.stdout + init.stderr);
	const create = () => {
		const result = runBr(["create", "--title", "WIPLIMIT1 guard consumer"]);
		if (result.code !== 0) throw new Error(result.stdout + result.stderr);
		const value: unknown = JSON.parse(result.stdout);
		if (typeof value !== "object" || value === null || !("id" in value) || typeof value.id !== "string") throw new Error("native create has no id");
		return value.id;
	};
	const respond = (call: { command: string; args: string[]; options?: { cwd?: string; timeout?: number } }): FlywheelExecResult => {
		const result = runSync([call.command, ...call.args], {
			cwd: call.options?.cwd ?? project, env: { ...process.env, HOME: project },
			deadline_s: (call.options?.timeout ?? fixtureDeadlineS(10) * 1000) / 1000,
		});
		if (result.rc === null) throw new Error(`guard call timed out or truncated: ${call.command} ${call.args.join(" ")}`);
		return { code: result.rc, stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr) };
	};
	return { project, db, runBr, create, respond };
}

test("WIPLIMIT1 the native guard admits a 2nd held claim rather than refusing everything", async () => {
	const room = guardFixture("room");
	const first = room.create();
	expect(room.runBr(["update", first, "--claim"], "Holder").code).toBe(0);
	const second = room.create();
	const h2 = await createFlywheelHost(base, { env: { BR_ACTOR: "Holder" }, respond: room.respond });
	const admitted = await toolCall(h2, room.project, `br update ${second} --claim --actor Holder --db '${room.db}'`);
	expect(admitted?.block ?? false, admitted?.reason ?? "").toBe(false);
	expect(room.runBr(["update", second, "--claim"], "Holder").code).toBe(0);
}, fixtureDeadlineS(60) * 1000);

test("WIPLIMIT1 the native guard refuses the 6th held claim naming the five held and the limit", async () => {
	const fixture = guardFixture("full");
	const ids = [fixture.create(), fixture.create(), fixture.create(), fixture.create(), fixture.create()];
	for (const id of ids) expect(fixture.runBr(["update", id, "--claim"], "Holder").code).toBe(0);
	const sixth = fixture.create();
	const h = await createFlywheelHost(base, { env: { BR_ACTOR: "Holder" }, respond: fixture.respond });
	const result = await toolCall(h, fixture.project, `br update ${sixth} --claim --actor Holder --db '${fixture.db}'`);
	expect(result?.block).toBe(true);
	const refusal = JSON.parse(result?.reason ?? "null");
	expect(refusal?.refusal).toMatchObject({ class: "unsafe_custody", bead: sixth, actor: "Holder" });
	for (const id of ids) expect(String(refusal?.refusal?.next ?? "")).toContain(id);
	expect(String(refusal?.refusal?.next ?? "")).toContain("limit 5");
}, fixtureDeadlineS(60) * 1000);

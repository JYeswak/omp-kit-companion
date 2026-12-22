import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SeatRecord } from "../../extensions/kit-seat.ts";
import { loadFleetLiveset } from "../../src/fleet-liveset.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { parsePsElapsed, reportStalePanes, respawnPanes, shellQuote, splitArgv, type RespawnDeps, type SeatRecordBinding } from "../../src/fleet-respawn.ts";
import type { FleetIo, FleetProcess } from "../../src/fleet-flywheel-doctor.ts";

afterAll(cleanupAllOwnedTmp);

const SPIN = "⠋";
const RELINK_AT = "2026-10-12T06:00:00.000Z";
const RELINK_MS = Date.parse(RELINK_AT);
const OLD_START = RELINK_MS - 3600_000;
const NEW_START = RELINK_MS + 3600_000;
const REPO = "/Users/josh/Developer/omp-test";

function composer(busy: boolean, body: string | null): string {
	const lines = ["history line one", "history line two", "╭──────────────────", body === null ? "❯" : `❯ ${body}`];
	if (busy) lines.push(`${SPIN} thinking`);
	return lines.join("\n");
}

interface FakeSeat {
	paneId: string;
	pid: number;
	repo: string;
	sessionFile: string | null;
	agent: string | null;
	working: boolean;
	quietMs: number | null;
	start: number | null;
	argv: string[] | null;
}

interface FakeState {
	panes: string;
	captures: Map<string, string>;
	processes: FleetProcess[];
	seats: FakeSeat[];
	holds: Map<string, string[]>;
	relist: Map<string, string>;
	starts: Map<number, number | null>;
	tmuxCalls: string[][];
	sleeps: number;
	nowMs: number;
}

interface FakeInput {
	panes?: string;
	captures?: Map<string, string>;
	processes?: FleetProcess[];
	seats?: FakeSeat[];
	holds?: Map<string, string[]>;
	relist?: Map<string, string>;
	starts?: Map<number, number | null>;
}

function fake(input: FakeInput): { io: FleetIo; rd: RespawnDeps; state: FakeState } {
	const state: FakeState = {
		panes: input.panes ?? "",
		captures: input.captures ?? new Map<string, string>(),
		processes: input.processes ?? new Array<FleetProcess>(),
		seats: input.seats ?? new Array<FakeSeat>(),
		holds: input.holds ?? new Map<string, string[]>(),
		relist: input.relist ?? new Map<string, string>(),
		starts: input.starts ?? new Map<number, number | null>(),
		tmuxCalls: new Array<string[]>(),
		sleeps: 0,
		nowMs: 1700000000000,
	};
	const io: FleetIo = {
		nowMs: () => state.nowMs,
		tmux: (args: readonly string[]) => {
			state.tmuxCalls.push([...args]);
			if (args[0] === "list-panes") return state.panes;
			if (args[0] === "capture-pane") {
				const at = args.indexOf("-t");
				const id = at >= 0 ? String(args[at + 1] ?? "") : "";
				return state.captures.get(id) ?? null;
			}
			if (args[0] === "respawn-pane") {
				const at = args.indexOf("-t");
				const id = at >= 0 ? String(args[at + 1] ?? "") : "";
				const swap = state.relist.get(id);
				if (swap !== undefined) {
					const oldLine = state.panes.split("\n").find((line) => line.includes(`\t${id}\t`));
					const oldPanePid = oldLine === undefined ? null : Number(oldLine.split("\t")[3]);
					const newPanePid = Number(swap.split("\t")[3]);
					if (oldPanePid !== null && Number.isSafeInteger(oldPanePid) && Number.isSafeInteger(newPanePid)) {
						const subtree = new Set<number>([oldPanePid]);
						for (let grew = true; grew;) {
							grew = false;
							for (const process of state.processes) {
								if (subtree.has(process.ppid) && !subtree.has(process.pid)) {
									subtree.add(process.pid);
									grew = true;
								}
							}
						}
						const seat = state.seats.find((entry) => subtree.has(entry.pid));
						if (seat) {
							seat.pid = newPanePid;
							seat.start = state.starts.get(newPanePid) ?? NEW_START;
							seat.working = false;
						}
					}
					state.panes = state.panes.split("\n").map((line) => line.includes(`\t${id}\t`) ? swap : line).join("\n");
				}
				return "";
			}
			return null;
		},
		processes: () => state.processes,
		openSessionFiles: () => new Map<number, string[]>(),
		mtimeMs: () => null,
		sleep: () => {
			state.sleeps++;
			state.nowMs += 60_000;
		},
		mailSends: () => [],
		readFile: () => null,
		git: () => null,
	};
	const rd: RespawnDeps = {
		seatRecords: (): SeatRecordBinding[] => state.seats.map((seat) => {
			const record: SeatRecord = {
				schema: 1,
				pane_id: seat.paneId,
				repo: seat.repo,
				session_id: "session-1",
				session_file: seat.sessionFile,
				pid: seat.pid,
				mode: "tui",
				tui: true,
				session_modes: null,
				goal: null,
				idle: true,
				has_pending_messages: false,
				editor_text: null,
				editor_sha256: null,
				async_jobs: null,
				updated_at: state.nowMs,
			};
			return { record, recordPath: `/seat/${seat.paneId}.json`, agent: seat.agent };
		}),
		inspect: () => ({
			sessions: [{ id: 41, name: "Default", tabs: [{ id: 42, blocks: state.seats.map((seat) => ({ id: Number(seat.paneId), cwd: seat.repo, exited: null })) }] }],
			panes: state.seats.map((seat) => ({
				pane: Number(seat.paneId),
				cwd: seat.repo,
				exited: null,
				working: seat.working,
				quiet_ms: seat.quietMs,
				omp_session_file: seat.sessionFile,
			})),
		}),
		launchArgv: (ternPane: string, repo: string) => {
			const seat = state.seats.find((entry) => entry.paneId === ternPane);
			return seat && seat.repo === repo ? seat.argv : null;
		},
		psStartMs: (pids: readonly number[]) => new Map(pids.map((pid) => [pid, state.starts.get(pid) ?? state.seats.find((seat) => seat.pid === pid)?.start ?? null] as const)),
		exclusiveHolds: (agent: string) => state.holds.get(agent) ?? [],
	};
	return { io, rd, state };
}

function seat(id: string, panePid: number, ompPid: number, start: number | null, capture: string | null, sessionFile: string | null, agent: string | null, holds: string[] = []): FakeInput {
	const paneId = String(1000 + ompPid);
	const stateSeat: FakeSeat = {
		paneId,
		pid: ompPid,
		repo: REPO,
		sessionFile,
		agent,
		working: capture !== null && capture.includes(SPIN),
		quietMs: 0,
		start,
		argv: ["/Users/josh/.local/bin/omp", "--profile", "dev", "--model", "m1"],
	};
	const captures = new Map<string, string>();
	if (capture !== null) captures.set(id, capture);
	const input: FakeInput = {
		panes: `omp-test\t0\t1\t${panePid}\t${id}\t${REPO}`,
		captures,
		processes: [{ pid: ompPid, ppid: panePid, args: "" }],
		seats: [stateSeat],
		holds: new Map(agent === null ? [] : [[agent, holds]]),
		starts: new Map([[ompPid, start]]),
	};
	return input;
}

test("planted: idle stale pane with session file and no holds is READY", () => {
	const input = seat("%11", 100, 101, OLD_START, composer(false, null), "/s/profiles/dev/agent/sessions/a.jsonl", "Agenta");
	const { io, rd, state } = fake(input);
	const report = reportStalePanes(io, rd, RELINK_AT, "receipt", state.processes);
	expect(report.panes).toHaveLength(1);
	const row = report.panes[0]!;
	expect(row.verdict).toBe("READY");
	expect(row.stale).toBe(true);
	expect(row.idle).toBe(true);
	expect(row.profile).toBe("dev");
	expect(row.ompPid).toBe(101);
	expect(row.quietMs).toBe(0);
	expect(row.sessionFile).toBe("/s/profiles/dev/agent/sessions/a.jsonl");
});

test("planted: busy pane is reported only", () => {
	const input = seat("%11", 100, 101, OLD_START, composer(true, null), "/s/a.jsonl", "Agenta");
	const { io, rd, state } = fake(input);
	const report = reportStalePanes(io, rd, RELINK_AT, "receipt", state.processes);
	expect(report.panes[0]!.verdict).toBe("SKIP-BUSY");
});

test("planted: composer draft is reported, never submitted", () => {
	const input = seat("%11", 100, 101, OLD_START, composer(false, "human draft"), "/s/a.jsonl", "Agenta");
	const { io, rd, state } = fake(input);
	const report = reportStalePanes(io, rd, RELINK_AT, "receipt", state.processes);
	const row = report.panes[0]!;
	expect(row.verdict).toBe("SKIP-DIRTY");
	expect(row.composerDraft).toBe(true);
});

test("planted: reservation holder is refused with the holds named", () => {
	const input = seat("%11", 100, 101, OLD_START, composer(false, null), "/s/a.jsonl", "Agenta", ["src/send.ts [excl]"]);
	const { io, rd, state } = fake(input);
	const report = reportStalePanes(io, rd, RELINK_AT, "receipt", state.processes);
	const row = report.panes[0]!;
	expect(row.verdict).toBe("SKIP-HOLDS");
	expect(row.holds).toEqual(["src/send.ts [excl]"]);
});

test("planted: missing session file refuses a fresh respawn", () => {
	const input = seat("%11", 100, 101, OLD_START, composer(false, null), null, "Agenta");
	const { io, rd, state } = fake(input);
	const report = reportStalePanes(io, rd, RELINK_AT, "receipt", state.processes);
	expect(report.panes[0]!.verdict).toBe("SKIP-NOSESSION");
});

test("planted: fresh process after the relink has nothing to do", () => {
	const input = seat("%11", 100, 101, NEW_START, composer(false, null), "/s/a.jsonl", "Agenta");
	const { io, rd, state } = fake(input);
	const report = reportStalePanes(io, rd, RELINK_AT, "receipt", state.processes);
	const row = report.panes[0]!;
	expect(row.verdict).toBe("SKIP-FRESH");
	expect(row.stale).toBe(false);
});

test("planted: unknown agent refuses without a holds check", () => {
	const input = seat("%11", 100, 101, OLD_START, composer(false, null), "/s/a.jsonl", null);
	const { io, rd, state } = fake(input);
	const report = reportStalePanes(io, rd, RELINK_AT, "receipt", state.processes);
	expect(report.panes[0]!.verdict).toBe("SKIP-HOLDS");
});

test("planted: no seat record is frozen, not ready", () => {
	const state = fake({ panes: `omp-test\t0\t1\t100\t%11\t${REPO}`, processes: [{ pid: 999, ppid: 100, args: "" }] });
	const report = reportStalePanes(state.io, state.rd, RELINK_AT, "receipt", state.state.processes);
	expect(report.panes[0]!.verdict).toBe("SKIP-FROZEN");
});

test("planted: apply respawns serially, re-reads records per pane and scopes argv to each repo", () => {
	const panes = ["omp-test\t0\t1\t100\t%11\t/wd1", "omp-test\t0\t2\t200\t%12\t/wd2"].join("\n");
	const seats: FakeSeat[] = [
		{ paneId: "123", pid: 101, repo: "/wd1", sessionFile: "/s/a.jsonl", agent: "Agenta", working: false, quietMs: 0, start: OLD_START, argv: ["/x/omp", "--profile", "dev"] },
		{ paneId: "456", pid: 201, repo: "/wd2", sessionFile: "/s/b.jsonl", agent: "Agentb", working: false, quietMs: 0, start: OLD_START, argv: ["/x/omp", "--profile", "dev"] },
	];
	const { io, rd, state } = fake({
		panes,
		processes: [
			{ pid: 101, ppid: 100, args: "" },
			{ pid: 201, ppid: 200, args: "" },
		],
		seats,
		holds: new Map(),
		starts: new Map([[101, OLD_START], [201, OLD_START], [301, NEW_START], [401, NEW_START]]),
		relist: new Map([["%11", "omp-test\t0\t1\t301\t%11\t/wd1"], ["%12", "omp-test\t0\t2\t401\t%12\t/wd2"]]),
	});
	state.captures.set("%11", composer(false, null));
	state.captures.set("%12", composer(false, null));
	const result = respawnPanes(io, rd, RELINK_AT, "receipt", RELINK_MS, state.processes, ["omp-test:0.1", "omp-test:0.2"], true);
	expect(result.applied).toBe(true);
	expect(result.outcomes.map((outcome) => outcome.result)).toEqual(["RESPAWNED", "RESPAWNED"]);
	const relaunches = state.tmuxCalls.filter((argv) => argv[0] === "respawn-pane");
	expect(relaunches).toHaveLength(2);
	expect(relaunches[0]!.join(" ")).toContain("--resume");
	expect(relaunches[0]!.join(" ")).toContain("/s/a.jsonl");
	expect(relaunches[1]!.join(" ")).toContain("/s/b.jsonl");
	const firstRelaunch = state.tmuxCalls.findIndex((argv) => argv[0] === "respawn-pane");
	const secondRelaunch = state.tmuxCalls.findIndex((argv, index) => argv[0] === "respawn-pane" && index > firstRelaunch);
	expect(secondRelaunch).toBeGreaterThan(firstRelaunch);
	expect(state.tmuxCalls.slice(firstRelaunch, secondRelaunch).some((argv) => argv[0] === "list-panes")).toBe(true);
});

test("planted: without apply nothing is relaunched", () => {
	const input = seat("%11", 100, 101, OLD_START, composer(false, null), "/s/a.jsonl", "Agenta");
	const { io, rd, state } = fake(input);
	const result = respawnPanes(io, rd, RELINK_AT, "receipt", RELINK_MS, state.processes, ["omp-test:0.1"], false);
	expect(result.applied).toBe(false);
	expect(result.outcomes[0]!.result).toBe("SKIPPED");
	expect(state.tmuxCalls.filter((argv) => argv[0] === "respawn-pane")).toHaveLength(0);
});

test("liveset-enforce: respawn never relaunches a ready pane marked asleep", () => {
	const input = seat("%11", 100, 101, OLD_START, composer(false, null), "/s/a.jsonl", "Agenta");
	const { io, rd, state } = fake(input);
	const home = ownedTmp("respawn-liveset");
	try {
		const config = join(home.path, ".config", "omp-kit");
		mkdirSync(config, { recursive: true });
		writeFileSync(join(config, "fleet-liveset.v1.json"), JSON.stringify({ schema_version: 1, enforcement: "enforce",
			rows: [{ seat: "tmux:omp-test:0.1", project: REPO, live: false, reason: "fixture", decision_id: "fixture-1" }] }));
		io.liveset = () => loadFleetLiveset({ HOME: home.path });
		const result = respawnPanes(io, rd, RELINK_AT, "receipt", RELINK_MS, state.processes, ["omp-test:0.1"], true);
		expect(result.outcomes).toMatchObject([{ result: "SKIPPED", liveset_code: "LIVESET_ASLEEP" }]);
		expect(state.tmuxCalls.filter((args) => args[0] === "respawn-pane")).toEqual([]);
	} finally { home.cleanup(); }
});

test("planted: failed post-respawn check stops before the next pane", () => {
	const panes = ["omp-test\t0\t1\t100\t%11\t/wd1", "omp-test\t0\t2\t200\t%12\t/wd2"].join("\n");
	const seats: FakeSeat[] = [
		{ paneId: "123", pid: 101, repo: "/wd1", sessionFile: "/s/a.jsonl", agent: "Agenta", working: false, quietMs: 0, start: OLD_START, argv: ["/x/omp", "--profile", "dev"] },
		{ paneId: "456", pid: 201, repo: "/wd2", sessionFile: "/s/b.jsonl", agent: "Agentb", working: false, quietMs: 0, start: OLD_START, argv: ["/x/omp", "--profile", "dev"] },
	];
	const { io, rd, state } = fake({
		panes,
		processes: [{ pid: 101, ppid: 100, args: "" }, { pid: 201, ppid: 200, args: "" }],
		seats,
		holds: new Map(),
		starts: new Map([[101, OLD_START], [201, OLD_START]]),
	});
	state.captures.set("%11", composer(false, null));
	state.captures.set("%12", composer(false, null));
	const result = respawnPanes(io, rd, RELINK_AT, "receipt", RELINK_MS, state.processes, ["omp-test:0.1", "omp-test:0.2"], true);
	expect(result.outcomes[0]!.result).toBe("FAILED");
	expect(result.outcomes[1]).toMatchObject({ result: "SKIPPED" });
	expect(state.tmuxCalls.filter((argv) => argv[0] === "respawn-pane")).toHaveLength(1);
});

test("planted: shell-word split handles quotes, escapes, nesting and refuses the rest", () => {
	expect(splitArgv("omp --profile dev --model m")).toEqual(["omp", "--profile", "dev", "--model", "m"]);
	expect(splitArgv(`omp --title "my task" --path '/a b/c'`)).toEqual(["omp", "--title", "my task", "--path", "/a b/c"]);
	expect(splitArgv(`omp --title "say 'hi'"`)).toEqual(["omp", "--title", "say 'hi'"]);
	expect(splitArgv("omp --msg a\\ b")).toEqual(["omp", "--msg", "a b"]);
	expect(splitArgv("omp --prefix x\"a b\"y")).toEqual(["omp", "--prefix", "xa by"]);
	expect(splitArgv("omp --x $(evil)")).toBeNull();
	expect(splitArgv("omp --x `evil`")).toBeNull();
	expect(splitArgv("omp --x (group)")).toBeNull();
	expect(splitArgv("omp --x a > out")).toBeNull();
	expect(splitArgv("omp --x <<EOF")).toBeNull();
	expect(splitArgv("omp --x 'unterminated")).toBeNull();
});

test("planted: FrostyStream suffix case splits structurally and keeps resume", () => {
	expect(splitArgv("omp --profile dev --resume f.jsonl ; exec zsh -l")).toEqual(
		["omp", "--profile", "dev", "--resume", "f.jsonl", ";", "exec", "zsh", "-l"]);
});

test("planted: ps elapsed parses day, hour and minute forms", () => {
	expect(parsePsElapsed("04:05")).toBe(245000);
	expect(parsePsElapsed("1:02:03")).toBe(3723000);
	expect(parsePsElapsed("2-01:02:03")).toBe(176523000);
	expect(parsePsElapsed("")).toBe(null);
	expect(parsePsElapsed("abc")).toBe(null);
});

test("planted: shell quoting round-trips single quotes", () => {
	expect(shellQuote("it's")).toBe("'it'\\''s'");
});

test("planted: versioned Tern omp path is a live agent, not frozen", () => {
	const input = seat("%11", 100, 101, OLD_START, composer(false, null), "/s/profiles/dev/agent/sessions/a.jsonl", "Agenta");
	input.seats![0]!.argv = ["/Users/josh/.local/bin/omp-0.2.37", "--profile", "dev", "--model", "m1"];
	const { io, rd, state } = fake(input);
	const report = reportStalePanes(io, rd, RELINK_AT, "receipt", state.processes);
	const row = report.panes[0]!;
	expect(row.verdict).toBe("READY");
	expect(row.profile).toBe("dev");
	expect(row.ompPid).toBe(101);
});

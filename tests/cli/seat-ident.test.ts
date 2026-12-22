/**
 * SEATIDENT1a (ompkit-5197gm.22): a seat resolves to pane + session file from the
 * kit-seat record joined to `tern inspect` block fields while the process table
 * hides other environments (args/environment empty). The parent process-table path
 * cannot see the omp argv and reports SKIP-FROZEN instead of READY.
 */
import { expect, test } from "bun:test";
import type { SeatRecord } from "../../extensions/kit-seat.ts";
import { reportStalePanes, type RespawnDeps } from "../../src/fleet-respawn.ts";
import type { FleetIo, FleetProcess } from "../../src/fleet-flywheel-doctor.ts";

const RELINK_AT = "2026-10-12T06:00:00.000Z";
const RELINK_MS = Date.parse(RELINK_AT);
const OLD_START = RELINK_MS - 3600_000;
const REPO = "/repo/omp-test";
const PANE_ID = "1756641624081";
const NOW = 1700000000000;

const record: SeatRecord = {
	schema: 1,
	pane_id: PANE_ID,
	repo: REPO,
	session_id: "session-1",
	session_file: "/sessions/a.jsonl",
	pid: 101,
	mode: "tui",
	tui: true,
	session_modes: null,
	goal: null,
	idle: true,
	has_pending_messages: false,
	editor_text: null,
	editor_sha256: null,
	async_jobs: null,
	updated_at: NOW,
};

const inspectJson = JSON.stringify({
	sessions: [{ id: 41, name: "Default", tabs: [{ id: 42, number: 1, name: "omp-test", blocks: [{ id: 1756641624081, cwd: REPO, exited: null }] }] }],
	panes: [{ pane: 1756641624081, cwd: REPO, exited: null, working: false, quiet_ms: 4321, omp_session_file: "/sessions/a.jsonl" }],
});

function fixture(processes: FleetProcess[], records = [{ record, recordPath: "/seat/a.json", agent: "Agenta" }]) {
	const io: FleetIo = {
		nowMs: () => NOW,
		tmux: (args: readonly string[]) => {
			if (args[0] === "list-panes") return `omp-test\t0\t1\t100\t%11\t${REPO}`;
			if (args[0] === "capture-pane") return "history line\n❯";
			return "";
		},
		processes: () => processes,
		openSessionFiles: () => new Map<number, string[]>(),
		mtimeMs: () => null,
		sleep: () => {},
		mailSends: () => [],
		readFile: () => null,
		git: () => null,
	};
	const deps: RespawnDeps = {
		seatRecords: () => records,
		inspect: () => inspectJson,
		launchArgv: (ternPane: string, repo: string) => ternPane === PANE_ID && repo === REPO
			? ["/Users/josh/.local/bin/omp-0.2.37", "--profile", "dev", "--model", "m1"] : null,
		psStartMs: (pids: readonly number[]) => new Map(pids.map((pid) => [pid, pid === 101 ? OLD_START : null] as const)),
		exclusiveHolds: () => [],
	};
	return { io, deps };
}

test("planted: a seat resolves to pane + session file while the process table hides other environments", () => {
	const hidden: FleetProcess[] = [{ pid: 101, ppid: 100, args: "" }];
	const { io, deps } = fixture(hidden);
	const report = reportStalePanes(io, deps, RELINK_AT, "receipt", hidden);
	expect(report.panes).toHaveLength(1);
	const row = report.panes[0]!;
	expect(row.verdict).toBe("READY");
	expect(row.id).toBe("%11");
	expect(row.pane).toBe("omp-test:0.1");
	expect(row.sessionFile).toBe("/sessions/a.jsonl");
	expect(row.profile).toBe("dev");
	expect(row.ompPid).toBe(101);
	expect(row.quietMs).toBe(4321);
});

test("planted: an unattested inspect session file refuses the seat", () => {
	const hidden: FleetProcess[] = [{ pid: 101, ppid: 100, args: "" }];
	const { io, deps } = fixture(hidden);
	deps.inspect = () => inspectJson.replace("/sessions/a.jsonl", "/sessions/other.jsonl");
	const report = reportStalePanes(io, deps, RELINK_AT, "receipt", hidden);
	expect(report.panes[0]!.verdict).toBe("SKIP-FROZEN");
	expect(report.panes[0]!.sessionFile).toBeNull();
});

test("planted: no seat record refuses rather than reading the process table", () => {
	const hidden: FleetProcess[] = [{ pid: 101, ppid: 100, args: "bun /x/omp --profile dev" }];
	const { io, deps } = fixture(hidden, []);
	const report = reportStalePanes(io, deps, RELINK_AT, "receipt", hidden);
	expect(report.panes[0]!.verdict).toBe("SKIP-FROZEN");
});

// STALEDEF1 / NOAM2 (ompkit-tnqyr.6): holder liveness for stale-claim reclaim. A holder is
// live when it sits in a live seat (a Tern block's foreground process or a tmux pane's
// process tree carries AGENT_NAME) or holds an unexpired Board reservation in the project
// channel res/<project>. Planted negatives: an expired reservation, an unreadable source,
// a stale Agent Mail identity file, and a live session named by mail activity alone never
// authorize a wrong DEAD; any unreadable source turns DEAD into UNKNOWN.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { holderVerdict, liveTernBlockKeys, readLivenessSourcesAsync, sanitizePaneKey, tmuxPaneEntries, tmuxPaneKeys } from "../../src/holder-liveness.ts";
import type { AsyncLivenessProbe, CommandResult, LivenessSources } from "../../src/holder-liveness.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp";

const HOUR = 3600_000;
const NOW = Date.parse("2026-10-22T05:00:00Z");
const base = ownedTmp("holder-liveness").path;

function ok<T>(value: T) { return { ok: true as const, value }; }
const sources = (over: Partial<LivenessSources> = {}): LivenessSources => ({
	seats: ok(new Set<string>()), reservations: ok(new Map<string, number>()), ...over,
});

test("verdict: no seat, no reservation with every source readable is DEAD", () => {
	expect(holderVerdict("DeadOne", sources(), NOW).liveness).toBe("DEAD");
});

test("verdict: each source alone makes a holder LIVE, matched case-insensitively", () => {
	expect(holderVerdict("SeatOne", sources({ seats: ok(new Set(["seatone"])) }), NOW).liveness).toBe("LIVE");
	expect(holderVerdict("HoldOne", sources({ reservations: ok(new Map([["holdone", NOW + HOUR]])) }), NOW).liveness).toBe("LIVE");
});

test("planted: an expired reservation does not make a holder live", () => {
	const verdict = holderVerdict("HoldOne", sources({ reservations: ok(new Map([["holdone", NOW - HOUR]])) }), NOW);
	expect(verdict.liveness).toBe("DEAD");
});

test("planted: an unreadable source turns DEAD into UNKNOWN naming the source, never DEAD", () => {
	const seats = holderVerdict("DeadOne", sources({ seats: { ok: false, why: "tern inspect exited 1" } }), NOW);
	expect(seats.liveness).toBe("UNKNOWN");
	expect(seats.evidence.join(" ")).toContain("tern inspect exited 1");
	const reservations = holderVerdict("DeadOne", sources({ reservations: { ok: false, why: "Board down" } }), NOW);
	expect(reservations.liveness).toBe("UNKNOWN");
	expect(reservations.evidence.join(" ")).toContain("Board down");
});

test("verdict: live evidence wins over an unreadable sibling source", () => {
	const seat = holderVerdict("SeatOne", sources({ seats: ok(new Set(["seatone"])), reservations: { ok: false, why: "Board down" } }), NOW);
	expect(seat.liveness).toBe("LIVE");
	const reservation = holderVerdict("HoldOne", sources({ seats: { ok: false, why: "tern down" }, reservations: ok(new Map([["holdone", NOW + HOUR]])) }), NOW);
	expect(reservation.liveness).toBe("LIVE");
});

const TERN = JSON.stringify({
	panes: [{ pane: 11, exited: null }, { pane: 12, exited: null }, { pane: 13, exited: 0 }],
	sessions: [{ name: "Default", tabs: [{ name: "omp-test", blocks: [{ id: 11, live: true }, { id: 12, live: false }, { id: 13, live: true }] }] }],
});

test("tern: only live blocks whose pane has not exited become identity keys", () => {
	expect(liveTernBlockKeys({ code: 0, stdout: TERN, stderr: "" })).toEqual({ ok: true, value: ["tern-11"] });
});

test("planted: tern failure or unparseable output is unreadable, never an empty fleet", () => {
	expect(liveTernBlockKeys({ code: 1, stdout: "", stderr: "daemon down" }).ok).toBe(false);
	expect(liveTernBlockKeys({ code: 0, stdout: "not json", stderr: "" }).ok).toBe(false);
	expect(liveTernBlockKeys({ code: 0, stdout: "{}", stderr: "" }).ok).toBe(false);
});

test("tmux: panes give composite and bare keys and their process id; no server is an empty, readable inventory", () => {
	expect(tmuxPaneKeys({ code: 0, stdout: "%7\tfleet:1:2\n", stderr: "" })).toEqual({ ok: true, value: ["fleet-1-2", "7"] });
	expect(tmuxPaneKeys({ code: 0, stdout: "%7\tfleet:1:2\t555\n", stderr: "" })).toEqual({ ok: true, value: ["fleet-1-2", "7"] });
	expect(tmuxPaneEntries({ code: 0, stdout: "%7\tfleet:1:2\t555\n", stderr: "" })).toEqual({ ok: true, value: [{ keys: ["fleet-1-2", "7"], pid: 555 }] });
	expect(tmuxPaneKeys({ code: 1, stdout: "", stderr: "no server running on /x/default" })).toEqual({ ok: true, value: [] });
	expect(tmuxPaneKeys({ code: 1, stdout: "", stderr: "error connecting to /x/default (No such file or directory)" })).toEqual({ ok: true, value: [] });
	expect(tmuxPaneKeys({ code: 1, stdout: "", stderr: "permission denied" }).ok).toBe(false);
	expect(sanitizePaneKey("%3")).toBe("3");
	expect(sanitizePaneKey("a b:c")).toBe("a_b-c");
});

const TERN_PROCESS = JSON.stringify({
	pane: 11,
	foreground: { pid: 123, name: "omp", argv: ["omp", "--profile", "claude"], cwd: "/repo" },
});
const PS_SEAT = "Wed Oct 28 10:21:56 2026 omp --profile claude AGENT_NAME=SeatOne\n";
const NO_TMUX: CommandResult = { code: 1, stdout: "", stderr: "no server running on /x/default" };

function probe(over: {
	home?: string;
	ternInspect?: CommandResult;
	ternProcess?: CommandResult;
	tmux?: CommandResult;
	ps?: (argv: readonly string[]) => CommandResult;
	holds?: readonly { holder: string; until: number }[];
	boardError?: string;
} = {}): AsyncLivenessProbe {
	return {
		home: over.home ?? base,
		env: { TERN_PANE: "11" },
		board: {
			attestedOpen: async () => {
				if (over.boardError !== undefined) throw new Error(over.boardError);
				return over.holds ?? [];
			},
		},
		run: async argv => {
			if (argv[0] === "tern" && argv[1] === "inspect") return over.ternInspect ?? { code: 0, stdout: TERN, stderr: "" };
			if (argv[0] === "tern" && argv[1] === "process") return over.ternProcess ?? { code: 0, stdout: TERN_PROCESS, stderr: "" };
			if (argv[0] === "tmux") return over.tmux ?? NO_TMUX;
			if (over.ps !== undefined) return over.ps(argv);
			return { code: 0, stdout: PS_SEAT, stderr: "" };
		},
	};
}

test("sources: one probe reads seat names from live processes and reservations from the Board", async () => {
	const seenProjects: string[] = [];
	const p = probe({ holds: [{ holder: "Holder", until: NOW + HOUR }, { holder: "Expired", until: NOW - HOUR }, { holder: "SeatOne", until: NOW + HOUR }] });
	const originalBoard = p.board!;
	p.board = { attestedOpen: async project => { seenProjects.push(project); return originalBoard.attestedOpen(project); } };
	const read = await readLivenessSourcesAsync(p, NOW, "/repo");
	expect(seenProjects).toEqual(["/repo"]);
	expect(holderVerdict("SeatOne", read, NOW).liveness).toBe("LIVE");
	expect(holderVerdict("Holder", read, NOW).liveness).toBe("LIVE");
	expect(holderVerdict("Expired", read, NOW).liveness).toBe("DEAD");
	expect(read.reservations.ok && read.reservations.value.has("expired")).toBe(false);
});

test("planted: a retired Agent Mail identity file does not name a live seat", async () => {
	const home = ownedTmp("home", { root: base }).path;
	const folder = join(home, ".config", "agent-mail", "identity", "cccccccccccc");
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, "tern-11"), "DeadSeat\n");
	const read = await readLivenessSourcesAsync(probe({ home }), NOW, "/repo");
	expect(holderVerdict("SeatOne", read, NOW).liveness).toBe("LIVE");
	expect(holderVerdict("DeadSeat", read, NOW).liveness).toBe("DEAD");
});

test("tmux: a pane's descendant agent process contributes its AGENT_NAME", async () => {
	const read = await readLivenessSourcesAsync(probe({
		tmux: { code: 0, stdout: "%7\tfleet:1:2\t555\n", stderr: "" },
		ps: argv => {
			if (argv.includes("-ax")) return { code: 0, stdout: "555 1\n556 555\n", stderr: "" };
			if (argv.includes("123")) return { code: 0, stdout: PS_SEAT, stderr: "" };
			if (argv.includes("555")) return { code: 0, stdout: "/bin/zsh -l\n", stderr: "" };
			if (argv.includes("556")) return { code: 0, stdout: "omp --profile claude AGENT_NAME=PaneOne\n", stderr: "" };
			return { code: 1, stdout: "", stderr: "unexpected ps" };
		},
	}), NOW, "/repo");
	expect(read.seats.ok && [...read.seats.value].sort()).toEqual(["paneone", "seatone"]);
});

test("planted: an unreadable tern process or Board turns a dead holder UNKNOWN", async () => {
	const ternDown = await readLivenessSourcesAsync(probe({ ternProcess: { code: 1, stdout: "", stderr: "process unsupported" } }), NOW, "/repo");
	expect(ternDown.seats.ok).toBe(false);
	expect(holderVerdict("DeadOne", ternDown, NOW).liveness).toBe("UNKNOWN");
	expect(holderVerdict("DeadOne", ternDown, NOW).evidence.join(" ")).toContain("process unsupported");
	const boardDown = await readLivenessSourcesAsync(probe({ boardError: "Board refused" }), NOW, "/repo");
	expect(boardDown.reservations.ok).toBe(false);
	expect(holderVerdict("DeadOne", boardDown, NOW).liveness).toBe("UNKNOWN");
	expect(holderVerdict("DeadOne", boardDown, NOW).evidence.join(" ")).toContain("Board refused");
	const noTern = await readLivenessSourcesAsync(probe({ ternInspect: { code: 1, stdout: "", stderr: "daemon down" } }), NOW, "/repo");
	expect(holderVerdict("DeadOne", noTern, NOW).liveness).toBe("UNKNOWN");
});

afterAll(() => cleanupAllOwnedTmp());

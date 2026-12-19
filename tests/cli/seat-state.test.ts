/**
 * SEATSTATE1b (ompkit-5197gm.6): the plane reads live state from the kit-seat record and the
 * installed `omp` CLI for offline reads. The planted negative is a goal whose mode entry is older
 * than the last 600 journal lines: the bounded journal tail cannot see it, the seat record carries
 * it, and the plane reports it from the record.
 */
import { afterAll, expect, test } from "bun:test";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { seatRecordPath } from "../../extensions/kit-seat.ts";
import {
	classifyTernObservation,
	defaultTernIo,
	observeTernSeat,
	parseTernInspection,
	parseTernProcess,
	readSeatState,
	readSessionLease,
	seatRecordGoal,
} from "../../src/plane-tern.ts";
import type { SeatRecordState, TernObserverIo } from "../../src/plane-tern.ts";
import { makeHarness, type Harness } from "./kit-seat-harness.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

const NOW = 1_000;

function ternIo(h: Harness, options: { working?: boolean; journal?: boolean } = {}): TernObserverIo {
	const sessionFile = realpathSync(h.sessionFile);
	const working = options.working ?? false;
	const base = defaultTernIo();
	return {
		run(argv) {
			if (argv.includes("inspect")) {
				return { code: 0, out: JSON.stringify({
					sessions: [{ id: 41, name: "Default", shown: true, tabs: [
						{ id: 42, number: 1, name: "test", shown: true, zoomed: false,
							blocks: [{ id: Number(h.pane), cwd: h.repo, program: "/bin/zsh", title: "shell", exited: null }] },
					] }],
					panes: [{ pane: Number(h.pane), cwd: h.repo, exited: null, working,
						omp_session_file: sessionFile, program: "/bin/zsh", args: ["-l"], title: "shell" }],
					clients: [],
					detached: [],
				}) };
			}
			if (argv.includes("process")) {
				return { code: 0, out: JSON.stringify({
					pane: Number(h.pane),
					foreground: { pid: 13, name: "omp", argv: ["omp"], cwd: h.repo },
				}) };
			}
			if (argv[0] === "/bin/ps") {
				return { code: 0, out: "Wed Oct 14 19:39:32 2026 omp AGENT_NAME=SilverCondor\n" };
			}
			if (argv[0] === "omp" && argv[1] === "session" && argv[2] === "lease") {
				return { code: 0, out: JSON.stringify({ held: [h.sessionId], unknown: [] }) };
			}
			return { code: 2, out: "" };
		},
		readSessionFile(path) {
			if (options.journal === false) return null;
			try { return readFileSync(path, "utf8"); } catch { return null; }
		},
		readSeatRecord: base.readSeatRecord,
		wait: async () => {},
	};
}

const seatOf = (h: Harness) => ({ session: "Default", pane: h.pane, windowKey: "", cwd: h.repo, identityProject: h.repo });

/** A journal whose goal mode entry sits at the top and 650 lines follow it, past a 600-line tail. */
function longJournal(h: Harness, objective: string): string {
	const lines = [
		JSON.stringify({ type: "session", version: 3, id: h.sessionId, cwd: h.repo }),
		JSON.stringify({ type: "mode_change", id: "goal-mode", parentId: null, mode: "goal",
			data: { goal: { id: "g-1", objective, status: "active" } } }),
	];
	for (let index = 0; index < 650; index++) {
		const id = `pad-${index}`;
		lines.push(JSON.stringify({ type: "message", id, parentId: index === 0 ? "goal-mode" : `pad-${index - 1}`,
			message: { role: "user", content: [{ type: "text", text: "padding" }] } }));
	}
	lines.push(JSON.stringify({ type: "message", id: "tail-assistant", parentId: "pad-649",
		message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "settled" }] } }));
	const text = lines.join("\n") + "\n";
	writeFileSync(h.sessionFile, text);
	return text;
}

test("planted negative: a goal whose mode entry is older than the last 600 journal lines is reported from the seat record", async () => {
	const h = await makeHarness({ idle: true });
	const objective = "Ship the seat record plane";
	h.modeState.goal = { status: "active", objective };
	await h.fire("session_start");
	await h.fire("mode_changed", { state: h.modeState });
	await h.tick();
	const journal = longJournal(h, objective);
	// Control: the last 600 lines of the journal do not contain the mode entry the bounded reader used to replay.
	expect(journal.trimEnd().split("\n").slice(-600).join("\n")).not.toContain("mode_change");

	const recordPath = seatRecordPath(h.stateDir, realpathSync(h.sessionFile), h.pane);
	const record = JSON.parse(readFileSync(recordPath, "utf8")) as { session_modes: { goal: { status: string; objective: string } } };
	expect(record.session_modes.goal).toMatchObject({ status: "active", objective });

	const state = readSeatState({ sessionFile: h.sessionFile, paneId: h.pane, cwd: h.repo },
		{ stateDir: h.stateDir, now: () => NOW });
	expect(state.status).toBe("OK");
	if (state.status !== "OK") return;
	expect(state.goal).toMatchObject({ mode: "goal", status: "active", objective, paused: false });
	expect(state.idle).toBe(true);

	const observed = await observeTernSeat(seatOf(h), ternIo(h), {
		env: { KIT_SEAT_STATE_DIR: h.stateDir, TERN_PANE: h.pane },
		now: () => NOW,
	});
	expect(observed).toMatchObject({ state: "IDLE", goal: { mode: "goal", objective, status: "active" } });
}, fixtureDeadlineS() * 1000);

test("busy and idle verdicts come from the seat record, never a journal or screen spinner", async () => {
	const h = await makeHarness({ idle: false, pendingMessages: false });
	await h.fire("session_start");
	await h.tick();
	// Tern's live working flag agrees with the record's busy answer.
	const busy = await observeTernSeat(seatOf(h), ternIo(h, { working: true }), {
		env: { KIT_SEAT_STATE_DIR: h.stateDir, TERN_PANE: h.pane },
		now: () => NOW,
	});
	expect(busy).toMatchObject({ state: "BUSY", working: true, oracleBusy: true, goal: { mode: "none" } });

	h.idle.value = true;
	await h.tick();
	const idle = await observeTernSeat(seatOf(h), ternIo(h, { working: false }), {
		env: { KIT_SEAT_STATE_DIR: h.stateDir, TERN_PANE: h.pane },
		now: () => NOW,
	});
	expect(idle).toMatchObject({ state: "IDLE", working: false, oracleBusy: false });

	// Disagreement between Tern's live flag and the record never becomes IDLE or BUSY.
	const disagree = classifyTernObservation(
		parseTernInspection(JSON.stringify({
			sessions: [{ id: 41, name: "Default", tabs: [{ id: 42, name: "test", blocks: [{ id: Number(h.pane) }] }] }],
			panes: [{ pane: Number(h.pane), cwd: h.repo, exited: null, working: false, omp_session_file: h.sessionFile }],
		}), seatOf(h)),
		parseTernProcess(JSON.stringify({ pane: Number(h.pane),
			foreground: { pid: 13, name: "omp", argv: ["omp"], cwd: h.repo } }), h.repo, h.pane),
		stateOf(h, { idle: false }),
	);
	expect(disagree).toMatchObject({ state: "UNKNOWN", reason: "WORKING_ORACLE_DISAGREEMENT" });

	// An open journal does not override an idle record: the record is the oracle.
	writeFileSync(h.sessionFile, JSON.stringify({ type: "session", version: 3, id: h.sessionId, cwd: h.repo }) + "\n"
		+ JSON.stringify({ type: "message", id: "u1", parentId: null, message: { role: "user", content: "open turn" } }) + "\n");
	expect(await observeTernSeat(seatOf(h), ternIo(h, { working: false }), {
		env: { KIT_SEAT_STATE_DIR: h.stateDir, TERN_PANE: h.pane },
		now: () => NOW,
	})).toMatchObject({ state: "IDLE", oracleBusy: false });
}, fixtureDeadlineS() * 1000);

function stateOf(h: Harness, over: { idle: boolean }): SeatRecordState {
	const record = JSON.parse(readFileSync(seatRecordPath(h.stateDir, realpathSync(h.sessionFile), h.pane), "utf8"));
	record.idle = over.idle;
	record.has_pending_messages = false;
	const goal = seatRecordGoal(record);
	return { status: "OK", record, recordPath: "fixture", goal, idle: over.idle, busy: !over.idle };
}

test("a missing, mismatched, or stale seat record fails closed as UNKNOWN", async () => {
	const h = await makeHarness({ idle: true });
	await h.fire("session_start");
	await h.tick();
	const env = { KIT_SEAT_STATE_DIR: h.stateDir, TERN_PANE: h.pane };

	const stale = await observeTernSeat(seatOf(h), ternIo(h), { env, now: () => NOW + 31_000 });
	expect(stale).toMatchObject({ state: "UNKNOWN", reason: "SEAT_RECORD_STALE" });

	const missing = readSeatState({ paneId: "999999" }, { stateDir: h.stateDir, now: () => NOW });
	expect(missing).toEqual({ status: "UNAVAILABLE", reason: "SEAT_RECORD_UNAVAILABLE" });

	const wrongPane = readSeatState({ sessionFile: h.sessionFile, paneId: "999999", cwd: h.repo },
		{ stateDir: h.stateDir, now: () => NOW });
	expect(wrongPane).toEqual({ status: "UNAVAILABLE", reason: "SEAT_RECORD_MISMATCH" });

	const wrongCwd = readSeatState({ sessionFile: h.sessionFile, paneId: h.pane, cwd: join(h.root, "other") },
		{ stateDir: h.stateDir, now: () => NOW });
	expect(wrongCwd).toEqual({ status: "UNAVAILABLE", reason: "SESSION_CWD_MISMATCH" });
}, fixtureDeadlineS() * 1000);

test("offline liveness uses the installed omp CLI session lease and fails closed", () => {
	const io = (out: string, code = 0): Pick<TernObserverIo, "run"> => ({ run: () => ({ code, out }) });
	expect(readSessionLease(io(JSON.stringify({ held: ["s-1"], unknown: [] })), "s-1"))
		.toMatchObject({ status: "HELD", held: ["s-1"] });
	expect(readSessionLease(io(JSON.stringify({ held: [], unknown: [] })), "s-1"))
		.toMatchObject({ status: "FREE" });
	expect(readSessionLease(io(JSON.stringify({ held: [], unknown: ["s-1"] })), "s-1"))
		.toMatchObject({ status: "UNKNOWN", reason: "SESSION_LEASE_UNKNOWN" });
	expect(readSessionLease(io("not json"), "s-1"))
		.toMatchObject({ status: "UNAVAILABLE", reason: "SESSION_LEASE_MALFORMED_JSON" });
	expect(readSessionLease(io("", 2), "s-1"))
		.toMatchObject({ status: "UNAVAILABLE", reason: "SESSION_LEASE_FAILED" });
	expect(readSessionLease(io("", 0), ""))
		.toMatchObject({ status: "UNAVAILABLE", reason: "SESSION_ID_UNAVAILABLE" });
	const seen: string[][] = [];
	readSessionLease({ run: (argv) => { seen.push(argv); return { code: 0, out: JSON.stringify({ held: [], unknown: [] }) }; } }, "s-1");
	expect(seen).toEqual([["omp", "session", "lease", "--json", "--", "s-1"]]);
});

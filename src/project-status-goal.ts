// STATUSGOAL1 (ompkit-l97t1): read the live kit-seat record the kit-seat
// extension publishes under <seat state dir>/records/<sha256(session file)[:16]>.json
// so project status can report whether each seat runs a goal. Absent is reported
// with the searched path, never silence and never active.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { seatRecordPath, seatStateDir } from "../extensions/kit-seat.ts";
import { readSeatState } from "./plane-tern.ts";

export type SeatGoalStatus = "active" | "paused" | "none";

export interface SeatGoal {
	status: SeatGoalStatus;
	/** Seat record `updated_at` epoch ms; null when the record is absent or carries none. */
	updated_at: number | null;
	/** The seat record file read, or the file searched when absent. */
	path: string | null;
}

export interface GoalSummary {
	active: number;
	paused: number;
	none: number;
	total: number;
	/** True only when every seat carries an active goal record. */
	everySeatActive: boolean;
}

export interface ProjectGoalStatus extends SeatGoal {
	counts: GoalSummary;
}

/** Read one seat's goal from the live seat record; absent or invalid reports none with the searched path. */
export function readSeatGoal(home: string, env: NodeJS.ProcessEnv, sessionFile: string | null): SeatGoal {
	if (sessionFile === null) return { status: "none", updated_at: null, path: null };
	const stateDir = seatStateDir(home, env);
	const state = readSeatState({ sessionFile }, { stateDir, env, maxAgeMs: -1 });
	if (state.status !== "OK") {
		let canonical = resolve(sessionFile);
		try { canonical = realpathSync(sessionFile); } catch { /* absent session file keeps its resolved path */ }
		return { status: "none", updated_at: null, path: seatRecordPath(stateDir, canonical, null) };
	}
	const status: SeatGoalStatus = state.goal.mode === "goal" ? "active" : state.goal.mode === "goal_paused" ? "paused" : "none";
	const updated = state.record.updated_at;
	return { status, updated_at: typeof updated === "number" && Number.isFinite(updated) ? updated : null, path: state.recordPath };
}

export function goalCounts(goals: readonly SeatGoal[]): GoalSummary {
	const counts = { active: 0, paused: 0, none: 0, total: goals.length, everySeatActive: goals.length > 0 };
	for (const goal of goals) counts[goal.status]++;
	counts.everySeatActive = counts.total > 0 && counts.active === counts.total;
	return counts;
}

/**
 * Summarize a session's seats. The record named is the one proving the summary status;
 * a single-seat session therefore reports that seat's record file verbatim.
 */
export function sessionGoal(seats: readonly { goal: SeatGoal }[]): ProjectGoalStatus {
	const goals = seats.map(seat => seat.goal);
	const counts = goalCounts(goals);
	let status: SeatGoalStatus = "none";
	if (counts.total > 0 && counts.active === counts.total) status = "active";
	else if (counts.paused > 0) status = "paused";
	else if (counts.total > 0 && counts.none === counts.total) status = "none";
	const named = goals.find(goal => goal.status === status) ?? goals[0];
	return { status, updated_at: named?.updated_at ?? null, path: named?.path ?? null, counts };
}

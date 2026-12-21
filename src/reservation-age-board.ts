// NOAM2 (ompkit-tnqyr.6): the reservations doctor reads the Board, the only reservation backend.
// Agent Mail is retired (J-2026-11-24-09), so there is no archive fallback: an unreachable Board
// is reported UNVERIFIED, never a green from a retired store.
import { isAbsolute, relative, resolve } from "node:path";
import { BoardReservations, type Hold } from "./fleet-guard/board-reservations.ts";
import { reservationPatternCovers } from "./fleet-guard/reservations.ts";
import { isHotPath } from "./fleet-guard/hot-cap.ts";

export const BOARD_RESERVATION_LIMIT_MINUTES = 30;

/** An old dirty file a live exclusive Board hold covers; the Board shape `work-doctor` reports. */
export interface StaleBoardEdit { path: string; path_pattern: string; agent_name: string; bead: string; age_minutes: number }
export interface StaleBoardEditReport { limit_minutes: number; status: "OK" | "PARTIAL" | "UNAVAILABLE"; checked: number; stale: StaleBoardEdit[]; why: string | null }

/** Report old dirty files only when a live exclusive Board hold covers that path (Board, not the retired archive). */
export async function auditBoardStaleReservedEdits(input: {
	projectKey: string;
	dirtyFiles: readonly { path: string; modifiedMs: number }[];
	limitMinutes?: number;
	nowMs?: number;
	board?: BoardReservations;
}): Promise<StaleBoardEditReport> {
	const limitMinutes = input.limitMinutes ?? BOARD_RESERVATION_LIMIT_MINUTES;
	const nowMs = input.nowMs ?? Date.now();
	const board = input.board ?? new BoardReservations();
	let holds: Hold[];
	try {
		holds = await board.attestedOpen(input.projectKey);
	} catch (error) {
		return { limit_minutes: limitMinutes, status: "UNAVAILABLE", checked: 0, stale: [], why: error instanceof Error ? error.message : String(error) };
	}
	const live = holds.filter((hold) => hold.exclusive && hold.until > nowMs && Number.isFinite(hold.granted_ms ?? Number.NaN));
	const stale: StaleBoardEdit[] = [];
	for (const file of input.dirtyFiles) {
		const path = file.path.replaceAll("\\", "/");
		if (!path || isAbsolute(file.path) || path.split("/").includes("..") || !Number.isFinite(file.modifiedMs)) continue;
		const ageMinutes = (nowMs - file.modifiedMs) / 60_000;
		if (ageMinutes <= limitMinutes) continue;
		const hold = live.find((candidate) => reservationPatternCovers(candidate.path, path) || reservationPatternCovers(relative(resolve(input.projectKey), resolve(candidate.path)), path));
		if (!hold) continue;
		stale.push({ path, path_pattern: hold.path, agent_name: hold.holder, bead: "", age_minutes: Math.round(ageMinutes * 10) / 10 });
	}
	stale.sort((a, b) => b.age_minutes - a.age_minutes || a.path.localeCompare(b.path));
	return { limit_minutes: limitMinutes, status: "OK", checked: holds.length, stale, why: null };
}

export interface OverdueBoardHold { path: string; holder: string; age_minutes: number }
export interface BoardReservationAgeReport {
	available: boolean;
	why: string | null;
	checked: number;
	limit_minutes: number;
	overdue: OverdueBoardHold[];
}

/** Exclusive Board holds for `project` older than the limit; `hotPaths` narrows to hot-path globs. */
export async function auditBoardReservationAge(input: {
	projectKey: string;
	limitMinutes?: number;
	nowMs?: number;
	hotPaths?: readonly string[];
	board?: BoardReservations;
}): Promise<BoardReservationAgeReport> {
	const limitMinutes = input.limitMinutes ?? BOARD_RESERVATION_LIMIT_MINUTES;
	const nowMs = input.nowMs ?? Date.now();
	const hotPaths = input.hotPaths ?? [];
	const board = input.board ?? new BoardReservations();
	let holds: Hold[];
	try {
		holds = await board.attestedOpen(input.projectKey);
	} catch (error) {
		return { available: false, why: error instanceof Error ? error.message : String(error), checked: 0, limit_minutes: limitMinutes, overdue: [] };
	}
	const hotOnly = hotPaths.length > 0;
	const overdue: OverdueBoardHold[] = [];
	for (const hold of holds) {
		if (!hold.exclusive) continue;
		if (hotOnly && isHotPath(hotPaths, hold.path) === null) continue;
		const granted = hold.granted_ms ?? null;
		if (granted === null || !Number.isFinite(granted)) continue;
		const ageMinutes = (nowMs - granted) / 60_000;
		if (ageMinutes <= limitMinutes) continue;
		overdue.push({ path: hold.path, holder: hold.holder, age_minutes: Math.round(ageMinutes * 10) / 10 });
	}
	overdue.sort((a, b) => b.age_minutes - a.age_minutes);
	return { available: true, why: null, checked: holds.length, limit_minutes: limitMinutes, overdue };
}

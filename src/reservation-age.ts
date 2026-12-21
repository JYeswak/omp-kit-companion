import { isAbsolute, relative, resolve } from "node:path";
import type { Finding } from "./diagnostics.ts";
import { BoardReservations, resolveBoardScope, type Hold } from "./fleet-guard/board-reservations.ts";
import { isHotPath } from "./fleet-guard/hot-cap.ts";
import { reservationPatternCovers } from "./fleet-guard/reservations.ts";

export const DEFAULT_RESERVATION_LIMIT_MINUTES = 30;
const MINUTE_MS = 60_000;

interface AuditInput {
	projectKey: string;
	limitMinutes?: number;
	nowMs?: number;
	board?: Pick<BoardReservations, "attestedOpen">;
}

function repoPattern(project: string, path: string): string {
	return (isAbsolute(path) ? relative(resolve(project), path) : path).replaceAll("\\", "/");
}

async function readBoardHolds(input: AuditInput, now: number): Promise<{ holds: Hold[]; why: string | null }> {
	try {
		const scope = await resolveBoardScope(input.projectKey);
		const board = input.board ?? new BoardReservations();
		const rows = await board.attestedOpen(scope);
		const holds = rows.filter((hold) => hold.exclusive && hold.until > now);
		if (scope.key) {
			const prefix = scope.key.length + 1;
			for (let i = 0; i < holds.length; i++) {
				const hold = holds[i]!;
				holds[i] = { ...hold, path: hold.path.slice(prefix) };
			}
		}
		return { holds, why: null };
	} catch (error) {
		return { holds: [], why: error instanceof Error ? error.message : String(error) };
	}
}

export interface StaleReservedEdit { path: string; path_pattern: string; agent_name: string; bead: string; age_minutes: number }

/** Report old dirty files only when an attested exclusive Board hold covers them. */
export async function auditStaleReservedEdits(input: AuditInput & {
	dirtyFiles: readonly { path: string; modifiedMs: number }[];
}): Promise<{ status: "OK" | "UNAVAILABLE"; stale: StaleReservedEdit[]; why: string | null }> {
	const limit = input.limitMinutes ?? DEFAULT_RESERVATION_LIMIT_MINUTES;
	const now = input.nowMs ?? Date.now();
	const { holds, why } = await readBoardHolds(input, now);
	if (why !== null) return { status: "UNAVAILABLE", stale: [], why };
	const patterns = holds.map((hold) => ({ hold, pattern: repoPattern(input.projectKey, hold.path) }));
	const stale: StaleReservedEdit[] = [];
	for (const file of input.dirtyFiles) {
		const path = file.path.replaceAll("\\", "/");
		if (!path || isAbsolute(file.path) || path.split("/").includes("..") || !Number.isFinite(file.modifiedMs)) continue;
		const age = (now - file.modifiedMs) / MINUTE_MS;
		if (age <= limit) continue;
		const match = patterns.find(({ pattern }) => reservationPatternCovers(pattern, path));
		if (!match) continue;
		const { hold } = match;
		stale.push({ path, path_pattern: hold.path, agent_name: hold.holder, bead: hold.bead, age_minutes: Math.round(age * 10) / 10 });
	}
	stale.sort((a, b) => b.age_minutes - a.age_minutes || a.path.localeCompare(b.path));
	return { status: "OK", stale, why: null };
}

interface OverdueReservation extends Omit<StaleReservedEdit, "path"> { granted_ts: string; expires_ts: string }

/** List old exclusive Board holds. Missing grant times are counted, not treated as fresh. */
export async function auditReservationAge(input: AuditInput & { hotPaths?: readonly string[] }): Promise<{
	why: string | null;
	limit_minutes: number;
	checked: number;
	unreadable: number;
	overdue: OverdueReservation[];
}> {
	const limit = input.limitMinutes ?? DEFAULT_RESERVATION_LIMIT_MINUTES;
	const now = input.nowMs ?? Date.now();
	const { holds, why } = await readBoardHolds(input, now);
	const overdue: OverdueReservation[] = [];
	let checked = 0, unreadable = 0;
	for (const hold of holds) {
		if (input.hotPaths?.length && isHotPath(input.hotPaths, repoPattern(input.projectKey, hold.path)) === null) continue;
		const granted = hold.granted_ms;
		if (granted === undefined) { unreadable++; continue; }
		checked++;
		const age = (now - granted) / MINUTE_MS;
		if (age <= limit) continue;
		overdue.push({ path_pattern: hold.path, agent_name: hold.holder, bead: hold.bead, age_minutes: Math.round(age * 10) / 10,
			granted_ts: new Date(granted).toISOString(), expires_ts: new Date(hold.until).toISOString() });
	}
	overdue.sort((a, b) => b.age_minutes - a.age_minutes || a.path_pattern.localeCompare(b.path_pattern));
	return { why, limit_minutes: limit, checked, unreadable, overdue };
}

export async function reservationAgeFinding(input: AuditInput & { hotPaths: readonly string[] }): Promise<Finding> {
	const report = await auditReservationAge(input);
	if (report.why !== null) return { component: "reservations", status: "UNVERIFIED",
		reason: `Board reservation inventory unavailable: ${report.why}`,
		recommended_action: "Check that the local Board answers and this seat has Board credentials." };
	const scope = input.hotPaths.length ? ` on hot paths (${input.hotPaths.join(", ")})` : "";
	const evidence = { checked: report.checked, unreadable: report.unreadable, limit_minutes: report.limit_minutes, hot_paths: input.hotPaths };
	const worst = report.overdue[0];
	if (worst) return { component: "reservations", status: "FAIL",
		reason: `${report.overdue.length} exclusive Board hold(s) older than ${report.limit_minutes} min${scope}; oldest ${worst.path_pattern} by ${worst.agent_name} at ${worst.age_minutes} min (${worst.bead || "no bead named"})`,
		recommended_action: "Land or release the overdue hold; a hold past the push is a stop sign.",
		evidence: { ...evidence, overdue: report.overdue } };
	if (report.unreadable) return { component: "reservations", status: "UNVERIFIED",
		reason: `${report.unreadable} exclusive Board hold(s) have no readable grant time${scope}`,
		recommended_action: "Check those holds in the Board before treating the inventory as clear.", evidence };
	return { component: "reservations", status: "OK",
		reason: `No exclusive Board hold older than ${report.limit_minutes} min${scope} (${report.checked} checked)`,
		recommended_action: "No action required.", evidence };
}

/**
 * RESLEASE1 (ompkit-i3s6g): a reservation belongs to the process that ran omp-kit, not to a seat name alone.
 *
 * Measured 2026-12-10, one night, three seats: a hold taken outside the run ledger outlived the run that took
 * it and blocked every other seat's land until its lease ran out (`scripts/readme-check.ts`, `src/land.ts`,
 * `src/bead-pipeline.ts`). The lease's own `until` was never the problem - nothing enforced the process that
 * owned the hold. This module records that process as an incarnation `{pid, start}` (kitlib/proc.ts) in the
 * hold's Board labels, and reports a hold whose owner is provably gone as ended: the next read neither lists
 * nor honors it, and a later reserve retires the lapsed native task on its exact path.
 *
 * The owner is `process.ppid` - the process that ran omp-kit, the same caller pid `scratch use` records - so a
 * hold outlives the one-shot CLI that takes it and ends with the run that asked for it. Unreadable ancestry
 * records no owner: a hold with no owner keeps its lease and is never ended by process exit, which is the
 * fail-closed direction (it keeps blocking).
 */
import { incarnationSync, isDead, probeIncarnationSync, type Incarnation, type ProbeSeamSync } from "../kitlib/proc.ts";
import type { Hold } from "./board-reservations.ts";

export const OWNER_PID_LABEL = "owner_pid";
export const OWNER_START_LABEL = "owner_start";
export const GRANTED_MS_LABEL = "granted_ms";

/** The incarnation of the process that ran omp-kit, or null when it cannot be read (no owner is recorded). */
export function reservingOwner(ppid: number = process.ppid, seam: ProbeSeamSync = {}): Incarnation | null {
	if (!Number.isSafeInteger(ppid) || ppid <= 1) return null;
	try { return incarnationSync(ppid, seam); } catch { return null; }
}

/** The Board labels that bind a hold to its grant time and its owning process. */
export function ownerLabels(owner: Incarnation | null, grantedMs: number): Record<string, string> {
	return { [GRANTED_MS_LABEL]: String(grantedMs),
		...(owner === null ? {} : { [OWNER_PID_LABEL]: String(owner.pid), [OWNER_START_LABEL]: owner.start }) };
}

/** The hold facts a Board label set carries: when it was granted and which process took it. */
export function holdFacts(labels: Record<string, unknown>): Pick<Hold, "granted_ms" | "owner" | "created"> {
	const granted = Number(labels[GRANTED_MS_LABEL]);
	const pid = Number(labels[OWNER_PID_LABEL]);
	const start = labels[OWNER_START_LABEL];
	return {
		...(Number.isSafeInteger(granted) && granted > 0 ? { granted_ms: granted } : {}),
		...(Number.isSafeInteger(pid) && pid > 1 && typeof start === "string" && start.trim() !== ""
			? { owner: { pid, start } } : {}),
		...(labels.created === "1" || labels.created === "true" ? { created: true as const } : {}),
	};
}

/** True only when the recorded owner is provably gone; an unreadable probe never ends a hold. */
export function ownerEnded(owner: Incarnation, seam: ProbeSeamSync = {}): boolean {
	try { return isDead(probeIncarnationSync(owner, seam)); } catch { return false; }
}

/** A hold no longer honored because the process that took it has ended. */
export interface EndedHold { id: string; path: string; holder: string; owner_pid: number | null; reason: string }

/**
 * The holds that may still block: unexpired, and owned by a process that has not provably ended. An ended
 * hold is appended to `ended` when the caller asks for it, so the loss is visible instead of silent.
 */
export function liveHolds(holds: readonly Hold[], nowMs: number, ended?: EndedHold[], endedBy: (owner: Incarnation) => boolean = ownerEnded): Hold[] {
	const live: Hold[] = [];
	const known = new Map<string, boolean>();
	for (const hold of holds) {
		if (!(hold.until > nowMs)) continue;
		const owner = hold.owner;
		let gone = false;
		if (owner !== undefined) {
			const key = `${owner.pid}\n${owner.start}`;
			const seen = known.get(key);
			gone = seen ?? endedBy(owner);
			known.set(key, gone);
		}
		if (!gone) { live.push(hold); continue; }
		ended?.push({ id: hold.id, path: hold.path, holder: hold.holder, owner_pid: owner?.pid ?? null, reason: "owner process ended" });
	}
	return live;
}

/** A hold open longer than the census limit, with the owner, path and age the chief reads. */
export interface StaleHold { id: string; owner: string; path: string; age_minutes: number; granted_ms: number; until: number }

/**
 * Holds open longer than `limitMinutes`, oldest first. Age is measured from the recorded grant time; a hold
 * with none (taken before this bead, or by a process that could not read its own ancestry) has no measurable
 * age and is never reported as stale - an unknown age is not evidence of an old hold.
 */
export function staleHolds(holds: readonly Hold[], nowMs: number, limitMinutes: number): StaleHold[] {
	const rows: StaleHold[] = [];
	for (const hold of holds) {
		const granted = hold.granted_ms;
		if (granted === undefined) continue;
		const age = (nowMs - granted) / 60_000;
		if (!(age > limitMinutes)) continue;
		rows.push({ id: hold.id, owner: hold.holder, path: hold.path, age_minutes: Math.round(age * 10) / 10, granted_ms: granted, until: hold.until });
	}
	return rows.sort((a, b) => b.age_minutes - a.age_minutes || a.path.localeCompare(b.path));
}

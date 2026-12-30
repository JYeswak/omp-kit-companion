/**
 * PIDLIVE1 (ompkit-zum7i.259.2): typed process identity for liveness callers.
 *
 * A bare pid is not an identity: pids are reused, and signal 0 reports a zombie alive. This module pairs the pid with
 * the process start (`ps -o lstart=`, normalized) and answers one question: is that recorded incarnation still the
 * running process? It wraps kitlib proc's bounded, observation-only classifier so there is one `ps` parser and one
 * decision table behind every caller.
 *
 * Liveness only: the result never grants authority, permits a write, or signals a process. `authority` is always
 * `"none"`, for a live reading and for a dead, reused, zombie or unknown one alike. Callers decide what, if anything,
 * liveness evidence is allowed to influence; it is never an authorization token.
 */
import {
	incarnationSync,
	isDead,
	normalizeStart,
	probeIncarnationSync,
	type Incarnation,
	type ProbeEvidence,
	type ProbeSeamSync,
	type ProbeState,
} from "./kitlib/proc.ts";

export type PidIdentity = Readonly<Incarnation>;
export type PidLivenessState = ProbeState;
export type PidLivenessProbe = ProbeSeamSync;

export interface PidLiveness {
	/** The validated identity, with its start string normalized. */
	readonly identity: PidIdentity;
	readonly state: PidLivenessState;
	/** True only when the pid runs right now with the recorded start and is not a zombie. */
	readonly live: boolean;
	/** True for dead, reused and zombie; an unreadable probe stays unknown, never dead. */
	readonly dead: boolean;
	/** Liveness is observation only: every reading, including dead, carries no authority. */
	readonly authority: "none";
	readonly evidence: ProbeEvidence;
}

const PID_MAX = 0x7fffffff;

function checkPid(pid: unknown): number {
	if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid < 1 || pid > PID_MAX) {
		throw new TypeError(`pid must be an integer in 1..${PID_MAX}, got ${String(pid)}`);
	}
	return pid;
}

/** Validates a typed identity and collapses whitespace in its recorded start. */
export function normalizePidIdentity(identity: unknown): PidIdentity {
	if (identity === null || typeof identity !== "object" || Array.isArray(identity)) {
		throw new TypeError("pid identity must be an object {pid, start}");
	}
	const row = identity as { pid?: unknown; start?: unknown };
	const pid = checkPid(row.pid);
	if (typeof row.start !== "string") throw new TypeError("pid identity start must be a non-empty string");
	const start = normalizeStart(row.start);
	if (start === "") throw new TypeError("pid identity start must be a non-empty string");
	return { pid, start };
}

/** Builds a validated `{pid, start}` identity from its two fields. */
export function pidIdentity(pid: number, start: string): PidIdentity {
	return normalizePidIdentity({ pid, start });
}

/**
 * Reads the current incarnation of `pid` through the bounded `ps` probe; null when ps cannot read it. The returned
 * identity is what a later `probePidLiveness` call must carry: never record the pid alone.
 */
export function capturePidIdentity(pid: number = process.pid, seam: PidLivenessProbe = {}): PidIdentity | null {
	checkPid(pid);
	const current = incarnationSync(pid, seam);
	return current === null ? null : normalizePidIdentity(current);
}

/**
 * Observes whether `identity` is still the running process. Same pid with a different start is `reused`; a zombie
 * or absent pid is dead. Every outcome is liveness evidence with `authority: "none"`, never permission to act.
 */
export function probePidLiveness(identity: PidIdentity, seam: PidLivenessProbe = {}): PidLiveness {
	const checked = normalizePidIdentity(identity);
	const probe = probeIncarnationSync(checked, seam);
	return {
		identity: checked,
		state: probe.state,
		live: probe.state === "live",
		dead: isDead(probe),
		authority: "none",
		evidence: probe.evidence,
	};
}

/** True only for a live reading; dead/reused/zombie/unknown are false, and the boolean carries no authority. */
export function pidLivenessIsLive(result: PidLiveness): boolean {
	return result.authority === "none" && result.live;
}

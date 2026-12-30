// TERNUPD1 (ompkit-zum7i.268.1): retained-session snapshot before and
// post-update diff. An update fixture carries the retained sessions observed
// before and after a Tern update; every pre-update session must still exist
// with the same goal and pause state, or the proof is refused with each lost
// or changed session named. A malformed or vacuous fixture is refused too, so
// a broken snapshot can never report preservation.
import { readFileSync } from "node:fs";

export interface RetainedSession {
	id: string;
	goal: string | null;
	paused: boolean;
	pause_reason: string | null;
}

export interface SessionSnapshot {
	version: string;
	sessions: RetainedSession[];
}

export interface TernUpdateFixture {
	before: SessionSnapshot;
	after: SessionSnapshot;
}

export interface RetainedSessionDiff {
	before: SessionSnapshot | null;
	after: SessionSnapshot | null;
	retained: string[];
	lost: string[];
	goal_changed: Array<{ id: string; before: string | null; after: string | null }>;
	pause_changed: Array<{
		id: string;
		before: { paused: boolean; pause_reason: string | null };
		after: { paused: boolean; pause_reason: string | null };
	}>;
}

export interface TernUpdateProofResult {
	status: "ACCEPTED" | "REFUSED";
	accepted: boolean;
	fixture: string;
	reasons: string[];
	diff: RetainedSessionDiff;
}

function parseSession(value: unknown, label: string, reasons: string[]): RetainedSession | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		reasons.push(`${label} must be a JSON object`);
		return null;
	}
	const record = value as Record<string, unknown>;
	const id = record.id;
	if (typeof id !== "string" || id.trim().length === 0) {
		reasons.push(`${label}.id must be a non-empty string`);
		return null;
	}
	const goal = record.goal;
	if (goal !== null && typeof goal !== "string") {
		reasons.push(`${label}.goal must be a string or null`);
		return null;
	}
	const paused = record.paused;
	if (typeof paused !== "boolean") {
		reasons.push(`${label}.paused must be a boolean`);
		return null;
	}
	const pauseReason = record.pause_reason;
	if (pauseReason !== null && typeof pauseReason !== "string") {
		reasons.push(`${label}.pause_reason must be a string or null`);
		return null;
	}
	return { id, goal, paused, pause_reason: pauseReason };
}

function parseSnapshot(value: unknown, label: string, reasons: string[]): SessionSnapshot | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		reasons.push(`${label} must be a JSON object`);
		return null;
	}
	const record = value as Record<string, unknown>;
	const version = record.version;
	if (typeof version !== "string" || version.trim().length === 0) {
		reasons.push(`${label}.version must be a non-empty string`);
		return null;
	}
	const rawSessions = record.sessions;
	if (!Array.isArray(rawSessions)) {
		reasons.push(`${label}.sessions must be an array`);
		return null;
	}
	const sessions: RetainedSession[] = [];
	const seen = new Set<string>();
	let valid = true;
	for (let index = 0; index < rawSessions.length; index += 1) {
		const session = parseSession(rawSessions[index], `${label}.sessions[${index}]`, reasons);
		if (!session) {
			valid = false;
			continue;
		}
		if (seen.has(session.id)) {
			reasons.push(`${label}.sessions has duplicate session id: ${session.id}`);
			valid = false;
			continue;
		}
		seen.add(session.id);
		sessions.push(session);
	}
	if (!valid) return null;
	return { version, sessions };
}

function samePause(
	a: { paused: boolean; pause_reason: string | null },
	b: { paused: boolean; pause_reason: string | null },
): boolean {
	return a.paused === b.paused && a.pause_reason === b.pause_reason;
}

/**
 * Diff two parsed snapshots and collect every session that was lost or whose
 * goal or pause state changed across the update. The reason text is shared by
 * the one-refusal path in proveRetainedSessions so a caller sees one shape.
 */
export function diffRetainedSessions(before: SessionSnapshot, after: SessionSnapshot): {
	diff: RetainedSessionDiff;
	reasons: string[];
} {
	const afterById = new Map<string, RetainedSession>();
	for (const session of after.sessions) afterById.set(session.id, session);
	const diff: RetainedSessionDiff = {
		before,
		after,
		retained: [],
		lost: [],
		goal_changed: [],
		pause_changed: [],
	};
	const reasons: string[] = [];
	for (const prior of before.sessions) {
		const next = afterById.get(prior.id);
		if (!next) {
			diff.lost.push(prior.id);
			reasons.push(`retained session lost across update: ${prior.id}`);
			continue;
		}
		diff.retained.push(prior.id);
		if (prior.goal !== next.goal) {
			diff.goal_changed.push({ id: prior.id, before: prior.goal, after: next.goal });
			reasons.push(`retained session goal changed across update: ${prior.id}`);
		}
		if (!samePause(prior, next)) {
			diff.pause_changed.push({
				id: prior.id,
				before: { paused: prior.paused, pause_reason: prior.pause_reason },
				after: { paused: next.paused, pause_reason: next.pause_reason },
			});
			reasons.push(`retained session pause changed across update: ${prior.id}`);
		}
	}
	return { diff, reasons };
}

/**
 * Prove that a Tern update fixture retained every pre-update session with its
 * goal and pause state intact. The result is accepted only when the fixture
 * parses, its pre-update snapshot is non-empty, and the diff reports no lost
 * or changed session.
 */
export function proveRetainedSessions(fixturePath: string): TernUpdateProofResult {
	const reasons: string[] = [];
	let diff: RetainedSessionDiff = {
		before: null,
		after: null,
		retained: [],
		lost: [],
		goal_changed: [],
		pause_changed: [],
	};
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(fixturePath, "utf8"));
	} catch (error) {
		const code = (error as { code?: string } | undefined)?.code;
		reasons.push(
			code === "ENOENT"
				? `update proof fixture is missing: ${fixturePath}`
				: "update proof fixture is unreadable or not valid JSON",
		);
		parsed = undefined;
	}
	if (parsed !== undefined) {
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
			reasons.push("update proof fixture must be a JSON object");
		} else {
			const record = parsed as Record<string, unknown>;
			const before = parseSnapshot(record.before, "update proof fixture.before", reasons);
			const after = parseSnapshot(record.after, "update proof fixture.after", reasons);
			if (before && before.sessions.length === 0) {
				reasons.push("update proof fixture.before has no retained sessions to prove");
			}
			if (before && after && before.sessions.length > 0) {
				const comparison = diffRetainedSessions(before, after);
				diff = comparison.diff;
				reasons.push(...comparison.reasons);
			} else {
				diff.before = before;
				diff.after = after;
			}
		}
	}

	const accepted = reasons.length === 0;
	return {
		status: accepted ? "ACCEPTED" : "REFUSED",
		accepted,
		fixture: fixturePath,
		reasons,
		diff,
	};
}

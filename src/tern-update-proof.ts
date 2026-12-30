// TERNUPD1 (ompkit-zum7i.268.1): retained-session snapshot before and
// post-update diff. An update fixture carries the retained sessions observed
// before and after a Tern update; every pre-update session must still exist
// with the same goal and pause state, or the proof is refused with each lost
// or changed session named. A malformed or vacuous fixture is refused too, so
// a broken snapshot can never report preservation.
import { readFileSync } from "node:fs";
import { runSync } from "./kitlib/run.ts";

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

// TERNUPD2 (ompkit-zum7i.268.2): rollback command with user-visible state
// check. A rollback is applied through the tern binary and only accepted when
// the command succeeds and the user-visible state readback shows the expected
// version with an accepted transition. A rejected transition or a missing or
// malformed state readback is a typed refusal, never success.
export interface RollbackCommand {
	ternBinary: string;
	args: string[];
	statePath: string;
	expectedVersion: string;
	env?: Record<string, string>;
	cwd?: string;
	timeoutS?: number;
}

export interface VisibleRollbackState {
	version: string;
	transition: "accepted" | "rejected";
	reason: string | null;
}

export interface TernRollbackResult {
	status: "ACCEPTED" | "REFUSED";
	accepted: boolean;
	command: { binary: string; args: string[]; exitCode: number | null };
	state: VisibleRollbackState | null;
	reasons: string[];
}

function parseVisibleRollbackState(
	value: unknown,
	path: string,
	reasons: string[],
): VisibleRollbackState | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		reasons.push(`rollback visible state must be a JSON object: ${path}`);
		return null;
	}
	const record = value as Record<string, unknown>;
	const version = record.version;
	if (typeof version !== "string" || version.trim().length === 0) {
		reasons.push(`rollback visible state version must be a non-empty string: ${path}`);
		return null;
	}
	const transition = record.transition;
	if (transition !== "accepted" && transition !== "rejected") {
		reasons.push(`rollback visible state transition must be accepted or rejected: ${path}`);
		return null;
	}
	const reason = record.reason;
	if (reason !== undefined && reason !== null && typeof reason !== "string") {
		reasons.push(`rollback visible state reason must be a string or null: ${path}`);
		return null;
	}
	return { version, transition, reason: reason ?? null };
}

/**
 * Apply a rollback through the tern binary and verify the user-visible state
 * it left behind. Missing, malformed, mismatched or rejected state is refused
 * with typed reasons so a rejected transition can never read as success.
 */
export function proveRollback(command: RollbackCommand): TernRollbackResult {
	const reasons: string[] = [];
	const result: TernRollbackResult = {
		status: "REFUSED",
		accepted: false,
		command: { binary: command.ternBinary, args: [...command.args], exitCode: null },
		state: null,
		reasons,
	};
	if (command.ternBinary.trim().length === 0) {
		reasons.push("rollback command binary must be a non-empty path");
	}
	if (command.statePath.trim().length === 0) {
		reasons.push("rollback command state path must be a non-empty path");
	}
	if (command.expectedVersion.trim().length === 0) {
		reasons.push("rollback command expected version must be a non-empty string");
	}
	if (reasons.length > 0) return result;

	const timeoutS = command.timeoutS ?? 30;
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined) env[key] = value;
	}
	Object.assign(env, command.env);
	try {
		const child = runSync([command.ternBinary, ...command.args], {
			cwd: command.cwd,
			env,
			deadline_s: Math.max(1, timeoutS),
		});
		result.command.exitCode = child.rc;
		if (child.timed_out) {
			reasons.push(`rollback command failed to run: timed out after ${timeoutS}s`);
		} else if (child.rc !== 0) {
			reasons.push(`rollback command exited with status ${child.rc}`);
		}
	} catch (error) {
		reasons.push(
			`rollback command failed to run: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(command.statePath, "utf8"));
	} catch (error) {
		const code = (error as { code?: string } | undefined)?.code;
		reasons.push(
			code === "ENOENT"
				? `rollback visible state is missing: ${command.statePath}`
				: `rollback visible state is unreadable or not valid JSON: ${command.statePath}`,
		);
		parsed = undefined;
	}
	if (parsed !== undefined) {
		const state = parseVisibleRollbackState(parsed, command.statePath, reasons);
		result.state = state;
		if (state) {
			if (state.transition === "rejected") {
				reasons.push(
					state.reason
						? `rollback transition rejected: ${state.reason}`
						: "rollback transition rejected",
				);
			} else if (state.version !== command.expectedVersion) {
				reasons.push(
					`rollback visible state version mismatch: expected ${command.expectedVersion}, got ${state.version}`,
				);
			}
		}
	}

	const accepted = reasons.length === 0;
	result.accepted = accepted;
	result.status = accepted ? "ACCEPTED" : "REFUSED";
	return result;
}

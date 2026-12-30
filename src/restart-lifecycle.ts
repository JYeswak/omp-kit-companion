/**
 * restart-lifecycle.ts -- RESTARTLIFE1 (ompkit-zum7i.266.1): the bounded restart lifecycle record writer.
 *
 * Joshua's rule (J-2026-10-26-37): a seat restart is a lifecycle the machine checks, not something he has to
 * point out. The lifecycle has six stages in one fixed ladder -- started, exited, running, goal resumed,
 * composer, first wake -- and each stage is one append to a private JSONL journal that records the seat's
 * reads *before* and *after* the stage: identity (agent, seat, session), goal, composer and pause. The reader
 * half of the parent bead (RESTARTLIFE2, a bounded end-state checker) and the chief alert (RESTARTLIFE3)
 * consume these records; this slice only writes and reads them truthfully.
 *
 * Two rules shape the writer:
 *
 * 1. A stage is refused when its own readback contradicts the stage's claim. "Goal resumed" is not recorded
 *    unless the goal state was observed holding a goal and the seat is not paused; "first wake" is not
 *    recorded unless the composer is observed empty. A record must never assert a stage the same readback
 *    disproves (the parent bead's Qualifier: no false success). A pause that the restart really did clear is
 *    still recorded -- the writer captures evidence, the checker compares it -- and the pause reads stay in
 *    the record so a cleared pause is visible instead of hidden.
 *
 * 2. The ladder is enforced under the same lock that appends: `started` first, then exactly one of each
 *    stage in order, then the restart is complete and a new restart needs a new id. A second `started`, a
 *    skipped stage, or an appended record whose before-agent is not the previous stage's after-agent is
 *    refused, so a torn or replayed driver cannot fabricate a lifecycle. Timestamps must not move backwards.
 *
 * The journal is bounded (RESTART_JOURNAL_MAX_BYTES), one record per line, written through
 * `kitlib/jsonl.appendJsonl` (KL08 lock, complete write, fsync). An unparseable line in existing history is
 * never appended over: the write is refused with JOURNAL_UNREADABLE so the owning ledger can be repaired.
 * The journal is private state (`$XDG_STATE_HOME/omp-kit/restart-lifecycle.jsonl` by default), never a repo
 * file and never read by a person as a status page.
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import { appendJsonl, readJsonl, JsonlError } from "./kitlib/jsonl.ts";
import { ledgerStateRoot } from "./kit-write-ledger.ts";

export const RESTART_SCHEMA = "omp-kit.restart-lifecycle.v1";

/** The end-state ladder, in lifecycle order. An index is a stage's position, never a free-form number. */
export const RESTART_STAGES = ["started", "exited", "running", "goal_resumed", "composer", "first_wake"] as const;
export type RestartStage = (typeof RESTART_STAGES)[number];

/** What the composer read found. "unknown" is honest: the transcript was not observed. */
export const RESTART_COMPOSER_STATES = ["empty", "draft", "unknown"] as const;
export type RestartComposer = (typeof RESTART_COMPOSER_STATES)[number];

export const RESTART_JOURNAL_FILE = "restart-lifecycle.jsonl";
/** Admission cap for the whole journal; a full journal refuses appends, it never rotates itself. */
export const RESTART_JOURNAL_MAX_BYTES = 4 * 1024 * 1024;
/** One record is small and bounded; a larger one is a caller bug, not a bigger ledger. */
export const RESTART_RECORD_MAX_BYTES = 8 * 1024;
/** Read-side cap: at most this many well-formed events are returned. */
export const RESTART_EVENTS_MAX = 4096;
export const RESTART_LOCK_DEADLINE_S = 2;
/** A record written more than this far ahead of the writer's clock is refused (the checker measures bounds). */
export const RESTART_FUTURE_SKEW_MS = 60_000;

const RESTART_ID = /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,127}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const MAX_TEXT = 512;

/** Goal state as read at the stage boundary. `null` for the whole goal means "not observed", never "no goal". */
export interface RestartGoalRead {
	/** The goal the seat holds; null when the seat holds none right now. */
	id: string | null;
	/** Status string the goal state recorded ("working", "paused", "done", "none", ...). */
	status: string;
}

/** The seat reads the restart must keep. Identity is `agent`; seat and session say where it ran. */
export interface RestartReads {
	agent: string;
	seat: string | null;
	session: string | null;
	goal: RestartGoalRead | null;
	composer: RestartComposer;
	/** An intentional pause existed at the read. */
	paused: boolean;
	/** Why the pause exists; must be null when `paused` is false. */
	pause_reason: string | null;
}

export interface RestartEvent {
	schema: typeof RESTART_SCHEMA;
	restart: string;
	stage: RestartStage;
	/** Ladder position of `stage` (0 started .. 5 first_wake). */
	stage_index: number;
	at: string;
	before: RestartReads;
	after: RestartReads;
}

export type RestartRefusalCode =
	| "INVALID_RECORD"
	| "SEAT_CHANGED"
	| "GOAL_NOT_RESUMED"
	| "RESUMED_WHILE_PAUSED"
	| "DRAFT_AT_WAKE"
	| "STAGE_OUT_OF_ORDER"
	| "RESTART_COMPLETE"
	| "TIMESTAMP_REGRESSION"
	| "FUTURE_TIMESTAMP"
	| "JOURNAL_FULL"
	| "JOURNAL_UNREADABLE"
	| "WRITE_FAILED";

export type RestartWriteResult =
	| {
			ok: true;
			restart: string;
			stage: RestartStage;
			stage_index: number;
			at: string;
			bytes: number;
			offset: number;
			durable: boolean;
	  }
	| { ok: false; code: RestartRefusalCode; reason: string };

export interface RestartAppendInput {
	restart: string;
	stage: RestartStage;
	before: RestartReads;
	after: RestartReads;
	/** Canonical ISO-8601 (the `toISOString` form); defaults to the writer's clock. */
	at?: string;
}

export interface RestartJournalRead {
	events: RestartEvent[];
	/** Unparseable lines, torn tails, or rows past the read window; any entry means the history is incomplete. */
	problems: string[];
	bytes: number;
	complete: boolean;
	/** True when the journal file does not exist yet (no restart recorded in this state root). */
	missing: boolean;
}

export interface RestartWriteOptions {
	/** Epoch milliseconds used for a default `at` and the future-skew bound. */
	now?: number;
	/** Lock wait in seconds (KL08); tests lower it, production keeps the default. */
	lock_deadline_s?: number;
}

/** The restart journal path for a private state root. */
export function restartJournalPath(stateRoot: string): string {
	return join(stateRoot, RESTART_JOURNAL_FILE);
}

/** Default private state root: `$XDG_STATE_HOME/omp-kit`, else `~/.local/state/omp-kit`; null without a canonical absolute HOME. */
export function restartStateRoot(env: NodeJS.ProcessEnv = process.env): string | null {
	return ledgerStateRoot(env.HOME, env.XDG_STATE_HOME);
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, max = MAX_TEXT): value is string {
	return typeof value === "string" && value.length > 0 && value.length <= max && !CONTROL.test(value);
}

function optionalText(value: unknown): value is string | null {
	return value === null || (typeof value === "string" && value.length <= MAX_TEXT && !CONTROL.test(value));
}

function validGoal(value: unknown): value is RestartGoalRead {
	if (!isObject(value)) return false;
	const goal = value as Record<string, unknown>;
	return (goal.id === null || text(goal.id)) && typeof goal.status === "string" && goal.status.length <= 64 && !CONTROL.test(goal.status);
}

function validReads(value: unknown): value is RestartReads {
	if (!isObject(value)) return false;
	const reads = value as Record<string, unknown>;
	return (
		text(reads.agent, 128) &&
		optionalText(reads.seat) &&
		optionalText(reads.session) &&
		(reads.goal === null || validGoal(reads.goal)) &&
		RESTART_COMPOSER_STATES.includes(reads.composer as RestartComposer) &&
		typeof reads.paused === "boolean" &&
		optionalText(reads.pause_reason) &&
		(reads.paused === true || reads.pause_reason === null)
	);
}

function validTimestamp(value: unknown): value is string {
	return typeof value === "string" && ISO.test(value) && Number.isFinite(Date.parse(value));
}

/** Parse and shape-check one journal row. A row whose stage_index disagrees with its stage is invalid. */
export function parseRestartEvent(value: unknown): RestartEvent | null {
	if (!isObject(value)) return null;
	const row = value as Record<string, unknown>;
	if (row.schema !== RESTART_SCHEMA) return null;
	if (typeof row.restart !== "string" || !RESTART_ID.test(row.restart)) return null;
	const index = RESTART_STAGES.indexOf(row.stage as RestartStage);
	if (index < 0 || row.stage_index !== index) return null;
	if (!validTimestamp(row.at)) return null;
	if (!validReads(row.before) || !validReads(row.after)) return null;
	return {
		schema: RESTART_SCHEMA,
		restart: row.restart,
		stage: row.stage as RestartStage,
		stage_index: index,
		at: row.at,
		before: row.before as RestartReads,
		after: row.after as RestartReads,
	};
}

/** Every event of one restart, in journal order. */
export function restartEventsFor(events: readonly RestartEvent[], restart: string): RestartEvent[] {
	return events.filter(event => event.restart === restart);
}

/**
 * Read the journal, bounded. Invalid lines are reported in `problems`, never skipped silently; a torn last
 * line is reported and not consumed. `complete` is true only for a wholly well-formed, wholly read history.
 */
export function readRestartJournal(stateRoot: string, options: { maxBytes?: number } = {}): RestartJournalRead {
	const path = restartJournalPath(stateRoot);
	const read = readJsonl(path, { maxBytes: options.maxBytes ?? RESTART_JOURNAL_MAX_BYTES });
	if (read.missing) return { events: [], problems: [], bytes: 0, complete: true, missing: true };
	const problems: string[] = [];
	for (const error of read.errors) problems.push(`${error.reason}@${error.line}`);
	if (read.more) problems.push("BYTES_BEYOND_WINDOW");
	if (read.pending_tail_bytes > 0) problems.push("TORN_TAIL");
	const events: RestartEvent[] = [];
	let limited = false;
	for (const row of read.rows) {
		const event = parseRestartEvent(row);
		if (event === null) {
			problems.push("INVALID_EVENT");
			continue;
		}
		if (events.length >= RESTART_EVENTS_MAX) {
			limited = true;
			break;
		}
		events.push(event);
	}
	if (limited) problems.push("EVENT_LIMIT");
	return {
		events,
		problems: [...new Set(problems)],
		bytes: read.cursor?.offset ?? 0,
		complete: problems.length === 0,
		missing: false,
	};
}

/** A stage's own claim, checked against the readback recorded in the same event. */
function claimRefusal(stage: RestartStage, after: RestartReads): { code: RestartRefusalCode; reason: string } | null {
	if (stage === "goal_resumed") {
		if (after.goal === null || after.goal.id === null) {
			return { code: "GOAL_NOT_RESUMED", reason: "goal_resumed recorded no observed goal id in the after read" };
		}
		if (after.paused) return { code: "RESUMED_WHILE_PAUSED", reason: "goal_resumed recorded an intentional pause still in place" };
	}
	if (stage === "first_wake" && after.composer !== "empty") {
		return { code: "DRAFT_AT_WAKE", reason: `first_wake recorded the composer ${after.composer}, not empty` };
	}
	return null;
}

/** Shape of the caller's input, before the journal is opened. */
function candidate(input: RestartAppendInput, at: string): { ok: true; event: RestartEvent } | { ok: false; code: RestartRefusalCode; reason: string } {
	const index = RESTART_STAGES.indexOf(input?.stage as RestartStage);
	if (typeof input?.restart !== "string" || !RESTART_ID.test(input.restart)) {
		return { ok: false, code: "INVALID_RECORD", reason: "restart id must match [A-Za-z0-9][A-Za-z0-9._:@+-]{0,127}" };
	}
	if (index < 0) return { ok: false, code: "INVALID_RECORD", reason: "stage is not one of the restart ladder" };
	if (!validTimestamp(at)) return { ok: false, code: "INVALID_RECORD", reason: "at must be canonical ISO-8601" };
	if (!validReads(input.before) || !validReads(input.after)) {
		return { ok: false, code: "INVALID_RECORD", reason: "before/after reads are malformed" };
	}
	if (input.before.agent !== input.after.agent) {
		return { ok: false, code: "SEAT_CHANGED", reason: `agent changed across the stage: ${input.before.agent} -> ${input.after.agent}` };
	}
	const claim = claimRefusal(input.stage as RestartStage, input.after);
	if (claim !== null) return { ok: false, ...claim };
	return {
		ok: true,
		event: {
			schema: RESTART_SCHEMA,
			restart: input.restart,
			stage: input.stage as RestartStage,
			stage_index: index,
			at,
			before: input.before,
			after: input.after,
		},
	};
}

/** Ladder, continuity and time checks against the history read under the append lock. */
function historyRefusal(history: RestartEvent[], problems: string[], event: RestartEvent, now: number): { code: RestartRefusalCode; reason: string } | null {
	if (problems.length > 0) return { code: "JOURNAL_UNREADABLE", reason: `journal history is not trustworthy: ${problems.join(",")}` };
	const prior = restartEventsFor(history, event.restart);
	if (prior.length === 0) {
		if (event.stage !== "started") return { code: "STAGE_OUT_OF_ORDER", reason: `a restart begins with started, not ${event.stage}` };
	} else if (prior.length >= RESTART_STAGES.length) {
		return { code: "RESTART_COMPLETE", reason: `${event.restart} already reached first_wake; a new restart needs a new id` };
	} else {
		const last = prior[prior.length - 1]!;
		if (event.stage_index !== prior.length) {
			return { code: "STAGE_OUT_OF_ORDER", reason: `after ${last.stage} the next stage is ${RESTART_STAGES[prior.length]}, not ${event.stage}` };
		}
		if (event.before.agent !== last.after.agent) {
			return { code: "SEAT_CHANGED", reason: `before agent ${event.before.agent} is not ${last.stage}/after agent ${last.after.agent}` };
		}
		const previousMs = Date.parse(last.at);
		const nextMs = Date.parse(event.at);
		if (nextMs < previousMs) return { code: "TIMESTAMP_REGRESSION", reason: `${event.at} is before the previous ${last.stage} at ${last.at}` };
	}
	if (Date.parse(event.at) > now + RESTART_FUTURE_SKEW_MS) {
		return { code: "FUTURE_TIMESTAMP", reason: `${event.at} is more than ${RESTART_FUTURE_SKEW_MS} ms ahead of the writer clock` };
	}
	return null;
}

/**
 * Append one lifecycle stage, enforcing the ladder under the journal lock. Returns a typed refusal instead of
 * throwing for every domain problem; only an unwritable journal reports WRITE_FAILED.
 */
export async function recordRestartStage(stateRoot: string, input: RestartAppendInput, options: RestartWriteOptions = {}): Promise<RestartWriteResult> {
	const now = options.now ?? Date.now();
	const at = input?.at ?? new Date(now).toISOString();
	const built = candidate(input, at);
	if (!built.ok) return { ok: false, code: built.code, reason: built.reason };
	const event = built.event;
	if (!Number.isFinite(now)) return { ok: false, code: "INVALID_RECORD", reason: "writer clock is not finite" };
	const path = restartJournalPath(stateRoot);
	// A full journal is refused before the append opens it, so a saturated file is never touched; the check
	// under the lock below still closes the race with another writer.
	const existing = statSync(path, { throwIfNoEntry: false });
	if (existing !== undefined && existing.size >= RESTART_JOURNAL_MAX_BYTES) {
		return { ok: false, code: "JOURNAL_FULL", reason: `journal is at its ${RESTART_JOURNAL_MAX_BYTES}-byte cap` };
	}
	const refusal: { value: { code: RestartRefusalCode; reason: string } | null } = { value: null };
	const bytes = Buffer.byteLength(`${JSON.stringify(event)}\n`, "utf8");
	try {
		const appended = await appendJsonl(path, state => {
			if (bytes > RESTART_RECORD_MAX_BYTES) {
				refusal.value = { code: "INVALID_RECORD", reason: `record is ${bytes} bytes, over the ${RESTART_RECORD_MAX_BYTES}-byte cap` };
				throw new Error("RESTART_RECORD_TOO_LARGE");
			}
			if (state.size >= RESTART_JOURNAL_MAX_BYTES || state.size + bytes > RESTART_JOURNAL_MAX_BYTES) {
				refusal.value = { code: "JOURNAL_FULL", reason: `journal is at its ${RESTART_JOURNAL_MAX_BYTES}-byte cap` };
				throw new Error("RESTART_JOURNAL_FULL");
			}
			const scan = readRestartJournal(stateRoot);
			const stop = historyRefusal(scan.events, scan.problems, event, now);
			if (stop !== null) {
				refusal.value = stop;
				throw new Error(stop.code);
			}
			return event;
		}, { deadline_s: options.lock_deadline_s ?? RESTART_LOCK_DEADLINE_S, durable: true, state_dir: stateRoot });
		return { ok: true, restart: event.restart, stage: event.stage, stage_index: event.stage_index, at: event.at,
			bytes: appended.bytes, offset: appended.offset, durable: appended.durable };
	} catch (error) {
		if (refusal.value !== null) return { ok: false, ...refusal.value };
		const code = error instanceof JsonlError ? error.code : "WRITE_FAILED";
		const reason = error instanceof Error ? error.message : String(error);
		return { ok: false, code: "WRITE_FAILED", reason: `${code}: ${reason}` };
	}
}

/** The bound a restart must reach its end state within. `now` is the checker clock; `max_ms` runs from `started`. */
export interface RestartEndStateBound {
	now: number;
	max_ms: number;
	/** Optional restart id; without it the journal must contain exactly one restart. */
	restart?: string;
}

export type RestartEndStateCheckResult =
	| {
			ok: true;
			code: "RESTART_COMPLETE";
			restart: string;
			stage: "first_wake";
			stage_index: 5;
			elapsed_ms: number;
			bound_ms: number;
	  }
	| {
			ok: false;
			code: "RESTART_INCOMPLETE";
			restart: string | null;
			reason: string;
			stage: RestartStage | null;
			missing: RestartStage[];
			elapsed_ms: number | null;
			bound_ms: number | null;
	  };

function readsEqual(left: RestartReads, right: RestartReads): boolean {
	return (
		left.agent === right.agent &&
		left.seat === right.seat &&
		left.session === right.session &&
		left.composer === right.composer &&
		left.paused === right.paused &&
		left.pause_reason === right.pause_reason &&
		(left.goal === right.goal ||
			(left.goal !== null &&
				right.goal !== null &&
				left.goal.id === right.goal.id &&
				left.goal.status === right.goal.status))
	);
}

/**
 * Check whether a restart reached `first_wake` inside its bound, with a matching final observed state.
 * Every failure -- missing stages, an extra or malformed event, a broken ladder/claim, a state that does
 * not match the end read, or a bound exhausted before first_wake -- returns the one exact refusal
 * RESTART_INCOMPLETE. This checker never reports success on absent, extra or malformed evidence.
 */
export function checkRestartEndState(
	events: readonly unknown[],
	state: unknown,
	bound: RestartEndStateBound,
): RestartEndStateCheckResult {
	const maxMs = typeof bound?.max_ms === "number" && Number.isFinite(bound.max_ms) && bound.max_ms >= 0 ? bound.max_ms : null;
	const now = typeof bound?.now === "number" && Number.isFinite(bound.now) ? bound.now : null;
	const fail = (
		reason: string,
		restart: string | null = null,
		stage: RestartStage | null = null,
		missing: RestartStage[] = [...RESTART_STAGES],
		elapsed: number | null = null,
	): RestartEndStateCheckResult => ({
		ok: false,
		code: "RESTART_INCOMPLETE",
		restart,
		reason: `RESTART_INCOMPLETE: ${reason}`,
		stage,
		missing,
		elapsed_ms: elapsed,
		bound_ms: maxMs,
	});

	if (!Array.isArray(events)) return fail("events is not an array", null, null, [...RESTART_STAGES], null);
	if (maxMs === null || now === null) return fail("bound must carry finite now and non-negative max_ms");

	const parsed: RestartEvent[] = [];
	for (const [index, raw] of events.entries()) {
		const event = parseRestartEvent(raw);
		if (event === null) return fail(`event ${index} is malformed`);
		parsed.push(event);
	}

	const requested = bound.restart;
	let restart: string | null = null;
	if (requested !== undefined) {
		if (typeof requested !== "string" || !RESTART_ID.test(requested)) return fail("restart id is malformed");
		restart = requested;
	} else {
		const ids = [...new Set(parsed.map(event => event.restart))];
		if (ids.length > 1) return fail(`events name ${ids.length} restarts and no restart was selected`);
		restart = ids[0] ?? null;
	}
	if (restart === null) return fail("no restart events; end state absent");

	const selected = parsed.filter(event => event.restart === restart);
	if (selected.length === 0) return fail("restart has no events", restart);

	const first = selected[0]!;
	const startedMs = Date.parse(first.at);
	if (!Number.isFinite(startedMs)) return fail("started timestamp is not finite", restart);
	if (now < startedMs) return fail("checker clock precedes started", restart, first.stage, [...RESTART_STAGES], null);

	const missingFor = (count: number): RestartStage[] => [...RESTART_STAGES.slice(Math.min(count, RESTART_STAGES.length))];
	let missing: RestartStage[] = [...RESTART_STAGES];
	let last: RestartEvent | null = null;

	for (let index = 0; index < selected.length; index += 1) {
		const event = selected[index]!;
		if (event.stage_index !== index) {
			if (index >= RESTART_STAGES.length) {
				return fail(`extra event ${event.stage} after the end state`, restart, last?.stage ?? null, [], event.at ? Date.parse(event.at) - startedMs : null);
			}
			return fail(`stage ${event.stage} is out of ladder order at position ${index}`, restart, last?.stage ?? null, missingFor(index), Date.parse(event.at) - startedMs);
		}
		if (event.before.agent !== event.after.agent) {
			return fail(`seat identity changed across ${event.stage}`, restart, event.stage, missingFor(index), Date.parse(event.at) - startedMs);
		}
		if (last !== null) {
			if (event.before.agent !== last.after.agent) {
				return fail(`before agent does not continue ${last.stage}/after agent`, restart, event.stage, missingFor(index), Date.parse(event.at) - startedMs);
			}
			if (Date.parse(event.at) < Date.parse(last.at)) {
				return fail(`timestamp moves backwards at ${event.stage}`, restart, event.stage, missingFor(index), Date.parse(event.at) - startedMs);
			}
		}
		const claim = claimRefusal(event.stage, event.after);
		if (claim !== null) {
			return fail(`${event.stage} claim disproved by its own read: ${claim.code}`, restart, event.stage, missingFor(index), Date.parse(event.at) - startedMs);
		}
		last = event;
	}

	const lastEvent = last!;
	const stageNow = lastEvent.stage;
	const elapsedNow = Date.parse(lastEvent.at) - startedMs;
	if (selected.length < RESTART_STAGES.length) {
		missing = missingFor(selected.length);
		if (now - startedMs >= maxMs) {
			return fail(`bound ${maxMs}ms exhausted with ${missing.join(",")} absent`, restart, stageNow, missing, now - startedMs);
		}
		return fail(`end state absent; missing ${missing.join(",")}`, restart, stageNow, missing, elapsedNow);
	}
	if (selected.length > RESTART_STAGES.length) {
		return fail(`extra events after first_wake: ${selected.length - RESTART_STAGES.length}`, restart, stageNow, [], elapsedNow);
	}
	if (stageNow !== "first_wake") return fail(`end state is not first_wake (saw ${stageNow})`, restart, stageNow, [], elapsedNow);
	missing = [];

	const wakeMs = Date.parse(lastEvent.at);
	if (wakeMs > now) return fail("first_wake is ahead of the checker clock", restart, "first_wake", [], wakeMs - startedMs);
	const elapsed = wakeMs - startedMs;
	if (elapsed > maxMs) return fail(`bound ${maxMs}ms exhausted before first_wake (took ${elapsed}ms)`, restart, "first_wake", [], elapsed);

	if (!validReads(state) || state === null) {
		return fail("final observed state is absent or malformed", restart, "first_wake", [], elapsed);
	}
	const finalState = state as RestartReads;
	if (!readsEqual(finalState, lastEvent.after)) {
		return fail("final observed state does not match first_wake after read", restart, "first_wake", [], elapsed);
	}
	if (finalState.composer !== "empty") return fail(`final composer is ${finalState.composer}, not empty`, restart, "first_wake", [], elapsed);
	if (finalState.paused || finalState.pause_reason !== null) return fail("final state is still paused", restart, "first_wake", [], elapsed);
	if (finalState.goal === null || finalState.goal.id === null) return fail("final state holds no resumed goal", restart, "first_wake", [], elapsed);

	return {
		ok: true,
		code: "RESTART_COMPLETE",
		restart,
		stage: "first_wake",
		stage_index: 5,
		elapsed_ms: elapsed,
		bound_ms: maxMs,
	};
}

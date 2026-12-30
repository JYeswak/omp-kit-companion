/**
 * KILLEDRESUME1 (ompkit-jlog8): a termination signal during a station is an interruption, not a verdict.
 * The ledger records `DEFERRED:<station>-interrupted` with `deferredFrom` at the station it left, so
 * `pipeline resume` re-acquires the holds and continues that station instead of refusing a terminal ledger.
 */
import type { DeferFrom, Env, PipelineLedger, PipelineState } from "./bead-pipeline.ts";
import { appendPipelineEvent, type PipelineEventLedger } from "./pipeline-event-times.ts";

export type InterruptedFrom = "ADMITTED" | "BUILDING" | "REVIEWING" | "RESERVING" | "LANDING" | "VERIFYING" | "REPLAYING";

export interface InterruptedStation {
	/** The station name in `DEFERRED:<code>-interrupted`. */
	code: string;
	/** The station the deferred ledger resumes at (`deferredFrom`). */
	from: InterruptedFrom;
}

export interface InterruptibleLedger extends PipelineEventLedger {
	state: string;
	deferredFrom?: string;
	deferredSince?: string;
	deferredTicks?: number;
	deferredCodeTicks?: number;
}

export const INTERRUPTED = {
	admission: { code: "admit", from: "ADMITTED" },
	building: { code: "build", from: "BUILDING" },
	reviewing: { code: "review", from: "REVIEWING" },
	replaying: { code: "replay", from: "REPLAYING" },
	reserving: { code: "reserve", from: "RESERVING" },
	landing: { code: "land", from: "LANDING" },
	verifying: { code: "verify", from: "LANDING" },
} as const satisfies Record<string, InterruptedStation>;

function isTerminal(state: PipelineState): boolean {
	return state === "CLOSED" || state.startsWith("BLOCKED:") || state.startsWith("PARKED:") || state.startsWith("CANCELLED:");
}

function isDeferred(state: PipelineState): state is `DEFERRED:${string}` {
	return state.startsWith("DEFERRED:");
}

/** Two hours at the 60 s serve tick: longer than the 3,600 s reservation TTL, so a held path frees before a deferral gives up. */
export const DEFAULT_DEFER_MAX_TICKS = 120;

function deferMaxTicks(env: Env): number {
	const raw = env["PIPELINE_DEFER_MAX_TICKS"];
	const parsed = raw === undefined ? Number.NaN : Number(raw);
	return Number.isInteger(parsed) && parsed >= 0 ? parsed : DEFAULT_DEFER_MAX_TICKS;
}

const DEFER_RESUME_STATE: Record<DeferFrom, PipelineState> = { ADMITTED: "ADMITTED", BUILDING: "BUILDING", REVIEWING: "REVIEWING", RESERVING: "REVIEWING", LANDING: "LANDING", VERIFYING: "VERIFYING", REPLAYING: "REVIEWING" };

/** A deferred ledger the tick found: what it carries into the next attempt. */
export interface ResumedDeferral {
	from: DeferFrom;
	code: string;
	ticks: number;
	/** Ticks refused in a row for `code`; a cause's own cap counts this, not `ticks`. */
	codeTicks: number;
	since: string;
	/** Events held when the tick began: a tick that defers again for the same reason appends none past this. */
	eventMark: number;
}

/** The station whose child the standalone driver is running: a termination signal defers that station, not the candidate. */
let activeInterruptedStation: InterruptedStation | null = null;

export function setActiveInterruptedStation(station: InterruptedStation | null): void {
	activeInterruptedStation = station;
}

/** Record a resumable interruption deferral: custody is released by the caller as before. */
export function markInterrupted(
	ledger: InterruptibleLedger,
	station: InterruptedStation,
	signal: string,
	resumed?: { from: string; ticks?: number } | null,
): void {
	const prior = resumed !== undefined && resumed !== null && resumed.from === station.from ? resumed : null;
	const ticks = (prior?.ticks ?? 0) + 1;
	const at = new Date().toISOString();
	ledger.state = `DEFERRED:${station.code}-interrupted`;
	ledger.deferredFrom = station.from;
	ledger.deferredSince = at;
	ledger.deferredTicks = ticks;
	ledger.deferredCodeTicks = ticks;
	appendPipelineEvent(ledger, `interrupted by ${signal} during ${station.code}: ${ledger.state}`, at);
}

/** Mark the active station interrupted when one is running; false leaves the ledger untouched. */
export function interruptActiveStation(ledger: PipelineLedger, signal: string, resumed: ResumedDeferral | null): boolean {
	const station = activeInterruptedStation;
	if (station === null) return false;
	markInterrupted(ledger, station, signal, resumed);
	return true;
}

export { DEFER_RESUME_STATE, deferMaxTicks, isDeferred, isTerminal };

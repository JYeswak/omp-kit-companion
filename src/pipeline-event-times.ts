/**
 * FLOORMETRICS1 shared append/normalize path for pipeline ledger events and their parallel times.
 * `eventTimes` is a nondecreasing ISO-8601 UTC ordering stamp (max of raw wall and prior high-water),
 * never elapsed time; `eventWallTimes` is the raw ISO-8601 UTC wall observation captured at append,
 * backward or forward. Neither field establishes elapsed station duration (owned by FLOORMETRICS2).
 */
import type { PipelineLedger } from "./bead-pipeline.ts";

export type PipelineEventLedger = Pick<PipelineLedger, "events" | "eventTimes" | "eventWallTimes">;

const highWater = new WeakMap<PipelineEventLedger, string | null>();

function highOf(times: readonly (string | null)[]): string | null {
	let high: string | null = null;
	for (const t of times) if (typeof t === "string" && (high === null || t > high)) high = t;
	return high;
}

function aligned(ledger: PipelineEventLedger, field: "eventTimes" | "eventWallTimes"): (string | null)[] {
	const current = ledger[field];
	const list = Array.isArray(current) ? current : (ledger[field] = []);
	if (list.length > ledger.events.length) list.length = ledger.events.length;
	while (list.length < ledger.events.length) list.push(null);
	return list;
}

/** Align legacy ledgers once on load and seed the O(1) high-water cache. */
export function normalizePipelineEventTimes(ledger: PipelineEventLedger): void {
	if (!Array.isArray(ledger.events)) return;
	const times = aligned(ledger, "eventTimes");
	aligned(ledger, "eventWallTimes");
	highWater.set(ledger, highOf(times));
}

/** Append one event and both observations from one captured clock reading, keeping all arrays aligned. */
export function appendPipelineEvent(ledger: PipelineEventLedger, line: string, observedAt?: string): string {
	const raw = observedAt ?? new Date().toISOString();
	ledger.events.push(line);
	const times = (ledger.eventTimes ??= []);
	while (times.length < ledger.events.length - 1) times.push(null);
	let high = highWater.get(ledger);
	if (high === undefined) high = highOf(times);
	const stamp = high !== null && high > raw ? high : raw;
	highWater.set(ledger, stamp);
	times.push(stamp);
	const walls = (ledger.eventWallTimes ??= []);
	while (walls.length < ledger.events.length - 1) walls.push(null);
	walls.push(raw);
	return raw;
}

/** Truncate events and both parallel arrays together (same-reason re-deferral must not leave one longer). */
export function truncatePipelineEvents(ledger: PipelineEventLedger, length: number): void {
	const keep = Math.min(ledger.events.length, length);
	ledger.events.length = keep;
	const times = (ledger.eventTimes ??= []);
	if (times.length > keep) times.length = keep;
	while (times.length < keep) times.push(null);
	highWater.set(ledger, highOf(times));
	const walls = (ledger.eventWallTimes ??= []);
	if (walls.length > keep) walls.length = keep;
	while (walls.length < keep) walls.push(null);
}

/** Structured per-bead digest projection (LANDSTATUS1): current canonical ledger rows beside the operator text. */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { PipelineLedger } from "./bead-pipeline.ts";

export interface DigestBeadRow {
	bead: string;
	state: PipelineLedger["state"];
	landed: string | null;
	hand_tracker_writes: number | null;
}

export interface LedgerSnapshot {
	all: PipelineLedger[];
	current: PipelineLedger[];
}

interface AuditEvent {
	event_type?: unknown;
	actor?: unknown;
	new_value?: unknown;
	status?: unknown;
	to_status?: unknown;
	timestamp?: unknown;
}

/** One read of the result dir: text sees every ledger, provenance and rows see canonical `<bead>.json` current ledgers only. */
export function snapshotLedgers(resultDir: string, readLedger: (path: string) => PipelineLedger | null): LedgerSnapshot | null {
	let entries: string[];
	try {
		entries = readdirSync(resultDir).filter((name) => name.endsWith(".json") && !name.endsWith(".tmp"));
	} catch {
		return null;
	}
	entries.sort();
	const all: PipelineLedger[] = [];
	const current: PipelineLedger[] = [];
	for (const entry of entries) {
		const ledger = readLedger(join(resultDir, entry));
		if (ledger === null) continue;
		all.push(ledger);
		if (entry === `${ledger.bead}.json`) current.push(ledger);
	}
	return { all, current };
}

/** Current ledgers only: canonical `<bead>.json` files. Archived attempt ledgers repeat bead ids and are history, not state. */
export function listCurrentLedgers(resultDir: string, readLedger: (path: string) => PipelineLedger | null): PipelineLedger[] | null {
	return snapshotLedgers(resultDir, readLedger)?.current ?? null;
}

function validTimestamp(value: unknown): number | null {
	if (typeof value !== "string" || value.trim() === "") return null;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : null;
}

function eventClosed(event: AuditEvent): boolean {
	if (event.event_type === "closed") return true;
	if (event.event_type !== "status_changed") return false;
	const next = typeof event.new_value === "string" ? event.new_value : typeof event.status === "string" ? event.status : typeof event.to_status === "string" ? event.to_status : "";
	return next.toLowerCase() === "closed";
}

/**
 * Count status changes by actors outside the pipeline, but an empty/comment-only audit is UNKNOWN, not zero.
 * A zero is returned only when the audit is for this bead, has a snapshot-bound pipeline status event, and (for
 * CLOSED) a nonempty pipeline-actor close whose timestamp is at or before the snapshot ledger's updatedAt.
 */
export function auditHandTrackerWrites(ledger: PipelineLedger, raw: unknown): number | null {
	if (typeof raw !== "object" || raw === null) return null;
	const doc = raw as { issue_id?: unknown; events?: unknown };
	if (doc.issue_id !== ledger.bead || !Array.isArray(doc.events)) return null;
	const updated = validTimestamp(ledger.updatedAt);
	if (updated === null) return null;
	const events = doc.events.filter((event): event is AuditEvent => typeof event === "object" && event !== null);
	// Events after the snapshot belong to a later attempt/read and cannot bind this ledger snapshot.
	const snapshotEvents = events.filter((event) => {
		const at = validTimestamp(event.timestamp);
		return at === null || at <= updated;
	});
	const pipelineActors = new Set([ledger.seat, ledger.labels.builder, ledger.labels.reviewer, ledger.labels.verifier, ...(ledger.priorBuilders ?? [])].filter((actor): actor is string => typeof actor === "string" && actor !== ""));
	const allowed = (event: AuditEvent): boolean => typeof event.actor === "string" && pipelineActors.has(event.actor);
	// A foreign status write after the snapshot is still a real hand write to this bead; count it rather than
	// hiding it behind the snapshot boundary (that boundary only proves which close event belongs to this attempt).
	const foreign = events.filter((event) => event.event_type === "status_changed" && !allowed(event));
	if (foreign.length > 0) return foreign.length;
	if (snapshotEvents.length === 0) return null;
	if (ledger.state !== "CLOSED") {
		return snapshotEvents.some((event) => (event.event_type === "status_changed" || event.event_type === "closed") && allowed(event)) ? 0 : null;
	}
	const close = snapshotEvents.some((event) => eventClosed(event) && allowed(event) && validTimestamp(event.timestamp) !== null);
	return close ? 0 : null;
}

export function digestBeadRows(ledgers: readonly PipelineLedger[], handWrites: Map<string, number | null>): DigestBeadRow[] {
	return ledgers.map((ledger) => ({
		bead: ledger.bead,
		state: ledger.state,
		landed: ledger.shas.landed,
		hand_tracker_writes: handWrites.get(ledger.bead) ?? null,
	}));
}

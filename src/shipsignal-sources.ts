/**
 * SHIPSIGNAL1 (ompkit-z87i5): the real reads behind src/shipsignal.ts.
 *
 * Every reader here is a thin, testable function over a path or a command, so the view stays pure and this
 * file owns the I/O. Nothing here writes: the view is read-only by contract.
 *
 * One source is deliberately absent. The objective needs "every eligible seat current", and the kit today
 * records only the MACHINE's installed version (`kit-update-job-*.json`: activeVersion, relink). Nothing on
 * this host attributes a kit version to a seat: the roster (fleet-roster.json) carries role/profile/model,
 * the liveset carries liveness, and the receipts carry no seat field. `machineReceipt()` returns that
 * machine row and `collectSignal` therefore reports each seat as UNKNOWN — the truthful answer, not a green.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import type { LivesetRow, SeatActivity, TrackerBead, UpdateReceipt } from "./shipsignal.ts";

export interface MachineReceipt {
	activeVersion: string | null;
	status: string;
	relink: string | null;
	recordedAt: string;
}

/** The newest update job's kit state. Machine-level: the receipt carries no seat. */
export function machineReceipt(stateRoot: string): MachineReceipt | null {
	let names: string[];
	try {
		names = readdirSync(stateRoot).filter((name) => name.startsWith("kit-update-job-") && name.endsWith(".json"));
	} catch {
		return null;
	}
	if (names.length === 0) return null;
	const newest = names
		.map((name) => ({ name, path: join(stateRoot, name) }))
		.map((entry) => {
			try {
				return { ...entry, mtime: statSync(entry.path).mtimeMs };
			} catch {
				return null;
			}
		})
		.filter((entry): entry is { name: string; path: string; mtime: number } => entry !== null)
		.sort((a, b) => b.mtime - a.mtime)[0];
	if (newest === undefined) return null;
	try {
		const doc = JSON.parse(readFileSync(newest.path, "utf8")) as Record<string, unknown>;
		return {
			activeVersion: typeof doc.activeVersion === "string" ? doc.activeVersion : null,
			status: typeof doc.status === "string" ? doc.status : "UNKNOWN",
			relink: typeof doc.relink === "string" ? doc.relink : null,
			recordedAt: new Date(newest.mtime).toISOString(),
		};
	} catch {
		return null;
	}
}

/** The liveset rows, or an empty list when the file is absent: no liveset means no seat is claimed current. */
export function readLiveset(path: string): LivesetRow[] {
	try {
		const doc = JSON.parse(readFileSync(path, "utf8")) as { rows?: unknown };
		return Array.isArray(doc.rows) ? (doc.rows as LivesetRow[]) : [];
	} catch {
		return [];
	}
}

/** The pods to report: the fleet config's session repos, by name. Unreadable config is no pods, not a guess. */
export function readPods(path: string): { name: string; repo: string }[] {
	try {
		const doc = JSON.parse(readFileSync(path, "utf8")) as { sessions?: { session?: string; repo?: string }[] };
		return (doc.sessions ?? [])
			.filter((row): row is { session: string; repo: string } => typeof row.session === "string" && typeof row.repo === "string")
			.map((row) => ({ name: row.session, repo: row.repo }));
	} catch {
		return [];
	}
}

/**
 * Reviewed beads for one pod, from the tracker's own JSON. A failed read yields an empty list, which shows
 * as "no reviewed bead" — the caller's `br` invocation is the authority, not this parser.
 */
export function parseReviewed(output: string): TrackerBead[] {
	try {
		const doc = JSON.parse(output) as { issues?: TrackerBead[] } | TrackerBead[];
		const rows = Array.isArray(doc) ? doc : (doc.issues ?? []);
		return rows.filter((row) => typeof row?.id === "string");
	} catch {
		return [];
	}
}

/**
 * A kit update receipt as SEATVERSION1 writes it: the seat the tick ran for and the release version it
 * measured. Older receipts carry no `seat`, which is exactly why a seat with no matching receipt stays
 * UNKNOWN instead of inheriting the machine's version.
 */
export interface ReceiptDocument {
	seat?: string | null;
	/** The version the seat MEASURED while running (SEATVERSION1). The only basis for a currency claim. */
	runningVersion?: string | null;
	/** The version the machine installed for the tick. Reported, never used to claim what a seat runs. */
	activeVersion?: string | null;
	status?: string;
	relink?: string | null;
}

/** A seat's own receipt: what it measured, what the machine installed, and when it was written. */
export interface SeatReceipt extends UpdateReceipt {
	/** The version the SEAT measured; null when this receipt predates SEATVERSION1. */
	measured: string | null;
	/** The version the machine installed for that tick. Never promotes a seat to current. */
	installed: string | null;
}

/**
 * Index receipts by the seat they name, NEWEST FIRST by the caller's sort key (a file's mtime, or an explicit
 * `at`). Receipts with no seat are machine-level and attribute to nobody. A receipt that names a seat but
 * carries no `runningVersion` yields `measured: null`, so it can never make that seat current - the machine's
 * installed version proves nothing about which release a seat is running.
 */
export function receiptsBySeat(
	docs: readonly ReceiptDocument[],
	at: (doc: ReceiptDocument, index: number) => number = (_doc, index) => index,
): Map<string, SeatReceipt> {
	const newest = new Map<string, { key: number; receipt: SeatReceipt }>();
	for (const [index, doc] of docs.entries()) {
		const seat = typeof doc.seat === "string" ? doc.seat.trim() : "";
		if (seat === "") continue;
		const measured = typeof doc.runningVersion === "string" ? doc.runningVersion : null;
		const receipt: SeatReceipt = {
			activeVersion: measured,
			measured,
			installed: typeof doc.activeVersion === "string" ? doc.activeVersion : null,
			status: typeof doc.status === "string" ? doc.status : "UNKNOWN",
			relink: typeof doc.relink === "string" ? doc.relink : null,
		};
		const key = at(doc, index);
		const prior = newest.get(seat);
		// Strictly newer wins; a tie goes to the first seen so the result is order-stable.
		if (prior === undefined || key > prior.key) newest.set(seat, { key, receipt });
	}
	return new Map([...newest].map(([seat, entry]) => [seat, entry.receipt]));
}

/**
 * The seat rows for a liveset, given the receipts that name their seats. A live seat with a matching receipt
 * is attributed that version; a seat with none is UNKNOWN — never handed the machine's version, because the
 * machine's version proves nothing about which seat runs it.
 */
export function seatsFromLiveset(
	liveset: readonly LivesetRow[],
	bySeat: ReadonlyMap<string, UpdateReceipt>,
): { seat: string; activity: SeatActivity; receipt: UpdateReceipt }[] {
	return liveset
		.filter((row) => row.live !== false)
		.map((row) => ({ row, name: row.agent ?? row.seat ?? "" }))
		.filter(({ name }) => name.length > 0)
		.map(({ row, name }) => ({
			seat: name,
			// Never assume idle: an unobserved activity is UNKNOWN, and only an observed idle seat can be current.
			activity: row.activity ?? "unknown" as const,
			receipt: bySeat.get(name) ?? { activeVersion: null, status: "UNRECORDED", relink: null },
		}));
}

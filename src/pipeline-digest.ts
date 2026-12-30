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

/** Current ledgers only: canonical `<bead>.json` files. Archived attempt ledgers repeat bead ids and are history, not state. */
export function listCurrentLedgers(resultDir: string, readLedger: (path: string) => PipelineLedger | null): PipelineLedger[] | null {
	let entries: string[];
	try {
		entries = readdirSync(resultDir).filter((name) => name.endsWith(".json") && !name.endsWith(".tmp"));
	} catch {
		return null;
	}
	entries.sort();
	const ledgers: PipelineLedger[] = [];
	for (const entry of entries) {
		const ledger = readLedger(join(resultDir, entry));
		if (ledger !== null && entry === `${ledger.bead}.json`) ledgers.push(ledger);
	}
	return ledgers;
}

export function digestBeadRows(resultDir: string, handWrites: Map<string, number | null>, readLedger: (path: string) => PipelineLedger | null): DigestBeadRow[] {
	return (listCurrentLedgers(resultDir, readLedger) ?? []).map((ledger) => ({
		bead: ledger.bead,
		state: ledger.state,
		landed: ledger.shas.landed,
		hand_tracker_writes: handWrites.get(ledger.bead) ?? null,
	}));
}

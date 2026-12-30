import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Nearest-rank percentile over ascending values (p in (0, 1]); null when empty. */
export function nearestRank(values: readonly number[], p: number): number | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const rank = Math.max(1, Math.min(sorted.length, Math.ceil(p * sorted.length)));
	return sorted[rank - 1]!;
}

export interface WakeReadLatency {
	seat: string;
	samples: number;
	p50Ms: number | null;
	p90Ms: number | null;
}

/** The seat's board wake state path, matching extensions/kit-inbox-wake.ts boardCursorPath. */
function boardStatePath(home: string, seat: string): string {
	return join(home, ".local", "state", "omp-kit", "inbox-wake", `${seat}.board.json`);
}

/** Exact read-receipt timestamps persisted by the board wake state, keyed by message id. */
function readReceiptTimes(path: string): Record<string, number> {
	try {
		const record = JSON.parse(readFileSync(path, "utf8"));
		if (record?.schema !== 1 || typeof record.readAt !== "object" || record.readAt === null) return {};
		const out: Record<string, number> = {};
		for (const [id, value] of Object.entries(record.readAt as Record<string, unknown>)) {
			if (id !== "" && id !== "__proto__" && Number.isSafeInteger(value) && (value as number) >= 0) out[id] = value as number;
		}
		return out;
	} catch {
		return {};
	}
}

/**
 * Enqueue-to-read latency per seat over the trailing window. Samples join a seat's WOKEN_INPROCESS ledger rows
 * (enqueue) to the exact read-receipt timestamps in its board state; a read older than its enqueue or outside
 * the window is not a sample. This reports the bounded coverage it observed and never invents an unavailable read.
 */
export function wakeReadLatencyReport(home: string, nowMs: number, windowMs = 24 * 60 * 60 * 1000): WakeReadLatency[] {
	const ledger = join(home, ".local", "state", "omp-kit", "mail-wake.jsonl");
	const bySeat = new Map<string, Array<{ id: string; enqueuedAt: number }>>();
	if (existsSync(ledger)) {
		for (const line of readFileSync(ledger, "utf8").split("\n")) {
			if (line === "") continue;
			let row: { recipient?: unknown; message_id?: unknown; status?: unknown; ts?: unknown };
			try { row = JSON.parse(line); } catch { continue; }
			if (row.status !== "WOKEN_INPROCESS" || typeof row.recipient !== "string" || row.recipient === "") continue;
			const id = typeof row.message_id === "number" || typeof row.message_id === "string" ? String(row.message_id) : "";
			const enqueuedAt = typeof row.ts === "string" ? Date.parse(row.ts) : Number.NaN;
			if (id === "" || !Number.isFinite(enqueuedAt) || enqueuedAt < nowMs - windowMs || enqueuedAt > nowMs) continue;
			const rows = bySeat.get(row.recipient) ?? [];
			rows.push({ id, enqueuedAt });
			bySeat.set(row.recipient, rows);
		}
	}
	const out: WakeReadLatency[] = [];
	for (const [seat, rows] of bySeat) {
		const readAt = readReceiptTimes(boardStatePath(home, seat));
		const samples: number[] = [];
		for (const row of rows) {
			const at = readAt[row.id];
			if (at === undefined || at < row.enqueuedAt || at > nowMs) continue;
			samples.push(at - row.enqueuedAt);
		}
		out.push({ seat, samples: samples.length, p50Ms: nearestRank(samples, 0.5), p90Ms: nearestRank(samples, 0.9) });
	}
	return out.sort((a, b) => a.seat.localeCompare(b.seat));
}

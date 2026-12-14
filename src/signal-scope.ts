// doctor --scope signal (SIGNALWIRE1, ompkit-ef8h9): the read-only fleet pipeline view, reachable from a
// command instead of only from a test. SHIPSIGNAL1 built the view and SEATVERSION1 made every kit-update
// receipt name the seat that ran it and the version that seat measured, but nothing in production imported
// either, so no seat could observe its own recorded version. Built but not wired is never done.
//
// Read-only. An unreadable liveset or state root is a named UNVERIFIED with the file that failed, never an
// empty table that reads like "no seats". A seat with no receipt is UNKNOWN, never handed the machine's
// version: the machine's version proves nothing about which seat runs it.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Finding } from "./diagnostics.ts";
import { classifySeat, seatsFromReceipts, type LivesetRow, type SeatRow } from "./shipsignal.ts";
import { readLiveset, receiptsBySeat, seatsFromLiveset, type ReceiptDocument } from "./shipsignal-sources.ts";

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
const DEFAULT_RELEASE_REPO = "JYeswak/omp-kit-companion";

export interface SignalScopeIo {
	/** The liveset rows, or null when the file cannot be read. */
	liveset(): LivesetRow[] | null;
	/** The kit-update receipts as documents, or null when the state root cannot be read. */
	receipts(): ReceiptDocument[] | null;
	/** The newest published release version without the leading v, or null when it cannot be read. */
	journal(): string | null;
}

export interface SignalScopeSeat extends SeatRow {
	/** The version this seat's own receipt says it measured, or null when it has no receipt. */
	measured: string | null;
}

/**
 * The fleet pipeline view as a doctor finding. Every live seat appears; a seat is current only when its own
 * receipt names it at the journal's release AND the seat is idle, so a busy or paused seat is reported apart
 * rather than counted.
 */
export function inspectSignalScope(io: SignalScopeIo): Finding {
	const liveset = io.liveset();
	const docs = io.receipts();
	if (liveset === null || docs === null) {
		const missing = liveset === null ? "~/.config/omp-kit/fleet-liveset.v1.json" : "the kit-update receipts under the state root";
		return {
			component: "signal",
			status: "UNVERIFIED",
			reason: `${missing} could not be read, so no seat currency is claimed`,
			recommended_action: `Confirm ${missing} exists and is readable. This scope reports UNKNOWN rather than an empty table.`,
			evidence: { liveset_readable: liveset !== null, receipts_readable: docs !== null, seats: [] },
		};
	}
	const journal = io.journal();
	const bySeat = receiptsBySeat(docs);
	const seats: SignalScopeSeat[] = seatsFromReceipts(seatsFromLiveset(liveset, bySeat), journal)
		.map((input) => ({ ...classifySeat(input), measured: bySeat.get(input.seat)?.activeVersion ?? null }));
	const current = seats.filter((row) => row.current).map((row) => row.seat);
	const behindRows = seats.filter((row) => row.state === "STALE" || row.state === "HOOKS_FAILED");
	const behind = behindRows.map((row) => row.seat);
	const unknown = seats.filter((row) => row.state === "UNKNOWN").map((row) => row.seat);
	const busyOrPaused = seats.filter((row) => row.activity !== "idle").map((row) => row.seat);
	const status = behind.length ? "DEGRADED" : unknown.length || journal === null ? "UNVERIFIED" : "OK";
	const reason = [
		journal === null ? "the newest published release is UNKNOWN (gh unavailable or offline), so currency cannot be judged" : `journal ${journal}`,
		`${current.length} of ${seats.length} live seat(s) current`,
		behindRows.length ? `behind: ${behindRows.map((row) => `${row.seat} (${row.measured ?? "unrecorded"})`).join(", ")}` : "",
		unknown.length ? `UNKNOWN (no receipt naming the seat): ${unknown.join(", ")}` : "",
		busyOrPaused.length ? `reported apart (not current): ${busyOrPaused.join(", ")}` : "",
	].filter((part) => part !== "").join("; ");
	const action = behind.length
		? "Bring the behind seats onto the journal release before counting the cut rolled out."
		: unknown.length ? "Have each UNKNOWN seat run a kit update so its receipt names it, or confirm it is deliberately idle."
			: journal === null ? "Restore release lookup (gh) so seat currency can be judged against the journal."
				: "No action required.";
	return { component: "signal", status, reason, recommended_action: action,
		evidence: { journal, seats, current, behind, unknown, busy_or_paused: busyOrPaused,
			read_only: true, writes_tracker_state: false } };
}

function readReceiptDocuments(stateRoot: string): ReceiptDocument[] | null {
	let names: string[];
	try {
		names = readdirSync(stateRoot);
	} catch {
		return null;
	}
	const docs: ReceiptDocument[] = [];
	for (const name of names) {
		if (!name.startsWith("kit-update-job-") || !name.endsWith(".json")) continue;
		try {
			const parsed: unknown = JSON.parse(readFileSync(join(stateRoot, name), "utf8"));
			if (parsed && typeof parsed === "object") docs.push(parsed as ReceiptDocument);
		} catch { /* an unreadable receipt is not a seat claim; it is simply absent */ }
	}
	return docs;
}

/** The live inputs: the fleet liveset file, the kit-update receipts, and the newest published release. */
export function liveSignalScopeIo(home: string, env: NodeJS.ProcessEnv = process.env): SignalScopeIo {
	return {
		liveset: () => {
			// readLiveset returns [] for an unreadable file, which would read as "no live seats". Read it here
			// first so an absent or unreadable liveset is a named UNVERIFIED instead of an empty table.
			const path = join(home, ".config", "omp-kit", "fleet-liveset.v1.json");
			try {
				readFileSync(path, "utf8");
			} catch {
				return null;
			}
			return readLiveset(path);
		},
		receipts: () => readReceiptDocuments(join(home, ".local", "state", "omp-kit")),
		journal: () => {
			const repo = env.OMP_KIT_UPDATE_REPO || DEFAULT_RELEASE_REPO;
			const result = spawnSync("gh", ["release", "view", "--repo", repo, "--json", "tagName", "--jq", ".tagName"], { encoding: "utf8", timeout: 15_000 });
			const tag = result.status === 0 ? (result.stdout ?? "").trim().replace(/^v/, "") : "";
			return VERSION.test(tag) ? tag : null;
		},
	};
}

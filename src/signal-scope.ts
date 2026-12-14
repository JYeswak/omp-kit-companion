// doctor --scope signal (SIGNALWIRE1, ompkit-ef8h9): the read-only fleet pipeline view, reachable from a
// command instead of only from a test. SHIPSIGNAL1 built the view; SEATVERSION1 (ompkit-xspe2) makes every
// kit-update receipt name the seat that ran it and the version that seat measured. Until this scope existed
// nothing in production imported either, so no seat could observe its own recorded version. Built but not
// wired is never done.
//
// Read-only, and fail-closed in three places a verifier showed were once open:
//   * a liveset that cannot be parsed, carries no rows array, or yields no live seats is a named UNVERIFIED -
//     never OK over an empty table that reads like "no seats";
//   * a seat is current only on the version IT measured arriving in a receipt that names it, so the machine's
//     installed version can never promote a seat;
//   * a seat whose activity was not observed is UNKNOWN activity, never assumed idle, because idle is what
//     makes a seat eligible to be counted current.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Finding } from "./diagnostics.ts";
import { classifySeat, seatsFromReceipts, type LivesetRow, type SeatRow } from "./shipsignal.ts";
import { receiptsBySeat, seatsFromLiveset, type ReceiptDocument } from "./shipsignal-sources.ts";

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
const DEFAULT_RELEASE_REPO = "JYeswak/omp-kit-companion";

/** A receipt document with the instant it was written, so the newest per seat can be chosen by time. */
export interface ReceiptAt {
	doc: ReceiptDocument;
	at: number;
}

export interface SignalScopeIo {
	/** The liveset rows, or null when the file is absent or unparseable. */
	liveset(): LivesetRow[] | null;
	/** The kit-update receipts with their write times, or null when the state root cannot be read. */
	receipts(): ReceiptAt[] | null;
	/** The newest published release version without the leading v, or null when it cannot be read. */
	journal(): string | null;
}

export interface SignalScopeSeat extends SeatRow {
	/** The version this seat's own receipt says it measured, or null when no receipt names it. */
	measured: string | null;
	/** The version the machine installed for that tick. Reported, never a claim about the seat. */
	installed: string | null;
}

/**
 * The fleet pipeline view as a doctor finding. Every live seat appears; a seat is current only when a receipt
 * naming it records the journal's release as the version that seat measured AND its activity was observed
 * idle, so a busy or paused seat is reported apart rather than counted.
 */
export function inspectSignalScope(io: SignalScopeIo): Finding {
	const liveset = io.liveset();
	const receipts = io.receipts();
	if (liveset === null || receipts === null) {
		const missing = liveset === null ? "~/.config/omp-kit/fleet-liveset.v1.json" : "the kit-update receipts under the state root";
		return {
			component: "signal",
			status: "UNVERIFIED",
			reason: `${missing} could not be read, so no seat currency is claimed`,
			recommended_action: `Confirm ${missing} exists and parses. This scope reports UNKNOWN rather than an empty table.`,
			evidence: { liveset_readable: liveset !== null, receipts_readable: receipts !== null, seats: [] },
		};
	}
	const journal = io.journal();
	const bySeat = receiptsBySeat(receipts.map((entry) => entry.doc), (_doc, index) => receipts[index]!.at);
	const seats: SignalScopeSeat[] = seatsFromReceipts(seatsFromLiveset(liveset, bySeat), journal)
		.map((input) => {
			const receipt = bySeat.get(input.seat);
			return { ...classifySeat(input), measured: receipt?.measured ?? null, installed: receipt?.installed ?? null };
		});
	if (seats.length === 0) {
		return {
			component: "signal",
			status: "UNVERIFIED",
			reason: "the liveset parses but lists no live seat, so an empty view here is not evidence that every seat is current",
			recommended_action: "Check that ~/.config/omp-kit/fleet-liveset.v1.json lists the seats that must be current; an empty liveset cannot prove rollout.",
			evidence: { journal, liveset_readable: true, receipts_readable: true, seats: [], current: [], behind: [], unknown: [], not_idle: [] },
		};
	}
	const current = seats.filter((row) => row.current).map((row) => row.seat);
	const behindRows = seats.filter((row) => row.state === "STALE" || row.state === "HOOKS_FAILED");
	const behind = behindRows.map((row) => row.seat);
	const unknown = seats.filter((row) => row.state === "UNKNOWN").map((row) => row.seat);
	const notIdle = seats.filter((row) => row.activity !== "idle").map((row) => row.seat);
	const status = behind.length ? "DEGRADED" : unknown.length || journal === null || current.length === 0 ? "UNVERIFIED" : "OK";
	const reason = [
		journal === null ? "the newest published release is UNKNOWN (gh unavailable or offline), so currency cannot be judged" : `journal ${journal}`,
		`${current.length} of ${seats.length} live seat(s) current`,
		behindRows.length ? `behind: ${behindRows.map((row) => `${row.seat} (${row.measured ?? "unrecorded"})`).join(", ")}` : "",
		unknown.length ? `UNKNOWN (no receipt naming the seat): ${unknown.join(", ")}` : "",
		notIdle.length ? `not counted current (activity not observed idle): ${notIdle.join(", ")}` : "",
	].filter((part) => part !== "").join("; ");
	const action = behind.length
		? "Bring the behind seats onto the journal release before counting the cut rolled out."
		: unknown.length ? "Have each UNKNOWN seat run a kit update so its receipt names it, or confirm it is deliberately idle."
			: journal === null ? "Restore release lookup (gh) so seat currency can be judged against the journal."
				: current.length === 0 ? "No seat is provably current. This is UNVERIFIED, not green: check that receipts carry the seat and the version it measured."
					: "No action required.";
	return { component: "signal", status, reason, recommended_action: action,
		evidence: { journal, seats, current, behind, unknown, not_idle: notIdle,
			read_only: true, writes_tracker_state: false } };
}

function readReceiptDocuments(stateRoot: string): ReceiptAt[] | null {
	let names: string[];
	try {
		names = readdirSync(stateRoot);
	} catch {
		return null;
	}
	const rows: ReceiptAt[] = [];
	for (const name of names) {
		if (!name.startsWith("kit-update-job-") || !name.endsWith(".json")) continue;
		const path = join(stateRoot, name);
		try {
			const at = statSync(path).mtimeMs;
			const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
			if (parsed && typeof parsed === "object") rows.push({ doc: parsed as ReceiptDocument, at });
		} catch { /* an unreadable receipt is not a seat claim; it is simply absent */ }
	}
	return rows;
}

/**
 * The live inputs. A liveset that is absent, unreadable, unparseable or missing its rows array is null, so the
 * caller reports UNVERIFIED instead of an empty table: `readLiveset` returns [] for all of those, which would
 * read like "no seats".
 */
export function liveSignalScopeIo(home: string, env: NodeJS.ProcessEnv = process.env): SignalScopeIo {
	return {
		liveset: () => {
			const path = join(home, ".config", "omp-kit", "fleet-liveset.v1.json");
			try {
				const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
				if (parsed === null || typeof parsed !== "object" || !("rows" in parsed)) return null;
				const rows = parsed.rows;
				if (!Array.isArray(rows)) return null;
				return rows.filter((row): row is LivesetRow => row !== null && typeof row === "object");
			} catch {
				return null;
			}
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

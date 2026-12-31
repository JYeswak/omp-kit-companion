/**
 * CLEANCLOSE1 (ompkit-26x5d): one command answers "how many beads closed cleanly in the last N days".
 *
 * A CLEAN close is a closed bead whose five clauses all hold, and everything that fails one clause is
 * reported in its own bucket with the clause named, so a run says "12 clean, 9 no-verifier, 4 unpinned,
 * 2 vacuous, 2 reopened" instead of one unmeasured number:
 *   1. status closed with closed_at inside the window;
 *   2. a close_reason that names an export sha, a command with its exit code, or a ledger row;
 *   3. a recorded reviewer/verifier gate pass by an actor that is not the assignee;
 *   4. a declared planted-parent command, and recorded evidence of a test that MATCHED and FAILED at the
 *      parent (a `(fail)` line with at least one test run, or a bun import failure naming a
 *      `plant-absent` module with a nonzero fail count) - never a bare non-zero exit, because
 *      `bun test -t NAME` also exits non-zero when the filter matches nothing (its own VACUOUS bucket);
 *   5. no reopen after the close.
 *
 * The command reads the tracker through `br` (its own export), never the checked-in JSONL or git history,
 * so a stale issues.jsonl cannot inflate the count.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { run } from "./kitlib/run.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";

const MAX_OUTPUT = 32 << 20;
const SHA40 = /(?:^|[^0-9a-f])[0-9a-f]{40}(?:[^0-9a-f]|$)/i;
const RC_EVIDENCE = /\b(?:rc|exit)\s*=?\s*[0-9]+\b/i;
const LEDGER_EVIDENCE = /\bledger\b/i;
const PLANTED_BOX = /(?:^|[\s;:,])planted(?:\s+negative)?\s*:/im;
const PLANT_SCRIPT = /plant-parent\.sh/;
const BOX_LINE = /^\s*-\s*\[[ xX]\]\s+\[([a-z0-9]+)\]\s+(.*)$/;
const BOX_COMMAND = /`([^`]+)`\s*->\s*([^;]+?)\s*(?:;|$)/;

export type Clause = "no-evidence" | "no-verifier" | "unpinned" | "vacuous" | "reopened";
export const CLAUSES: readonly Clause[] = ["no-evidence", "no-verifier", "unpinned", "vacuous", "reopened"];

export interface CleanCloseBead {
	id: string;
	status: string;
	closed_at?: string | null;
	close_reason?: string | null;
	assignee?: string | null;
	acceptance_criteria?: string | null;
	updated_at?: string | null;
}
export interface CleanCloseGate {
	gate?: string | null;
	provider?: string | null;
	passed?: boolean;
	recorded_by?: string | null;
	recorded_at?: string | null;
	from_status?: string | null;
	to_status?: string | null;
}
export interface CleanCloseComment {
	author?: string | null;
	text?: string | null;
}

/** A tracker instant in milliseconds; accepts the 6-digit fraction br writes and zone-less values as UTC. */
export function instant(value: string | null | undefined): number | null {
	if (typeof value !== "string" || value.trim() === "") return null;
	const text = value.trim().replace(/(\.\d{3})\d+/, "$1");
	const stamp = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text}Z`);
	return Number.isFinite(stamp) ? stamp : null;
}

/** The close reason names an export sha, a command with its exit code, or a ledger row. */
export function namesEvidence(reason: string): boolean {
	return SHA40.test(reason) || RC_EVIDENCE.test(reason) || LEDGER_EVIDENCE.test(reason);
}

/** At least one recorded reviewer/verifier gate pass by an actor that is not the assignee. */
export function hasForeignVerifierPass(gates: readonly CleanCloseGate[], assignee: string): boolean {
	const mine = assignee.trim();
	return gates.some((row) => {
		if (row.passed !== true) return false;
		const gate = (row.gate ?? "").trim();
		const provider = (row.provider ?? "").trim();
		const verifier = /^(reviewer|verifier)\b/i.test(provider) || /^(min_reviewers?|verify|reviewer|verifier)$/i.test(gate);
		if (!verifier) return false;
		const actor = (row.recorded_by ?? "").trim() || provider.replace(/^[a-z_-]+:/i, "");
		return actor !== "" && actor !== mine;
	});
}

/** The bead declares a planted-parent command: a `planted:` box or the plant-parent.sh helper. */
export function declaresPlanted(text: string): boolean {
	return PLANTED_BOX.test(text) || PLANT_SCRIPT.test(text);
}

export interface PlantedBox {
	scope: string;
	command: string;
	expected: string;
}
export interface BoxOutcome {
	scope: string;
	command: string;
	outcome: string;
}

/** Acceptance boxes that declare planted evidence, with their scope letter, command and declared expectation. */
export function plantedBoxes(acceptance: string): PlantedBox[] {
	const boxes: PlantedBox[] = [];
	for (const line of acceptance.split("\n")) {
		const box = BOX_LINE.exec(line);
		if (box === null) continue;
		if (!/(?:^|[\s;:,])planted(?:\s+negative)?\s*:/i.test(line) && !/plant-parent\.sh/.test(line)) continue;
		const command = BOX_COMMAND.exec(box[2]!);
		if (command === null) continue;
		boxes.push({ scope: box[1]!.toLowerCase(), command: command[1]!.trim(), expected: command[2]!.trim().toLowerCase() });
	}
	return boxes;
}

/** The verifier's recorded per-box outcomes in a close_reason (`[c] <cmd> -> rc 1, expected 1; ...`). */
export function verifyBoxOutcomes(reason: string): BoxOutcome[] {
	let tail = reason;
	let last = -1;
	for (let at = reason.indexOf("): "); at >= 0; at = reason.indexOf("): ", at + 3)) last = at + 3;
	if (last >= 0) tail = reason.slice(last);
	// Older verify closes carry no "(attempt ..., acceptance ...):" marker: "verified by X ... on export SHA:
	// [a] ... -> ...; [b] ...". Start at the first box marker, or the first outcome is read as prose and dropped.
	const firstBox = /\[[a-z0-9]+\]\s/i.exec(tail);
	if (firstBox !== null) tail = tail.slice(firstBox.index);
	const outcomes: BoxOutcome[] = [];
	for (const raw of tail.split(/;\s*(?=\[[a-z0-9]+\]\s)/i)) {
		const part = raw.trim();
		const split = part.indexOf(" -> ");
		if (split < 0) continue;
		const head = /^\[([a-z0-9]+)\]\s+(.+)$/s.exec(part.slice(0, split));
		if (head === null) continue;
		outcomes.push({ scope: head[1]!.toLowerCase(), command: head[2]!.trim(), outcome: part.slice(split + 4).trim().toLowerCase() });
	}
	return outcomes;
}

/**
 * The recorded omp-kit verify outcome for a planted box satisfies it only when the outcome matches the
 * box's own declared expectation: `rc N, expected N` for a box declaring `-> rc N`, or
 * `summary <expected>: found` for a box declaring that summary expectation (e.g. `-> 0 fail`).
 */
export function verifiedPlantedOutcome(acceptance: string, closeReason: string): boolean {
	const outcomes = verifyBoxOutcomes(closeReason);
	if (outcomes.length === 0) return false;
	return plantedBoxes(acceptance).some((box) => outcomes.some((outcome) => {
		if (outcome.scope !== box.scope || outcome.command !== box.command) return false;
		const rc = /^rc\s+(\d+),\s*expected\s+(\d+)$/.exec(outcome.outcome);
		if (rc !== null) return rc[1] === rc[2] && `rc ${rc[1]}` === box.expected;
		if (!outcome.outcome.startsWith("summary ") || !outcome.outcome.endsWith(": found")) return false;
		return outcome.outcome.slice("summary ".length, -": found".length).trim() === box.expected;
	}));
}

/**
 * The recorded evidence shows a test that MATCHED and FAILED at the parent, in a runner's own output:
 * bun (`(fail)` line + a failing count, or a new-module `Cannot find module ...plant-absent` import
 * failure + a failing count), pytest (`FAILED <nodeid>` + `N failed`), unittest (`FAIL: name`
 * + `Ran N tests` + `FAILED`), TAP (`not ok` + a failing count), or a summary line that is only `N fail`
 * / `N failed` or carries both a pass count and a failing count. Free prose ("2 failed attempts
 * earlier") and a zero-match filter (`0 fail`, `matched no test`) never count.
 */
export function showsPlantedFailure(text: string): boolean {
	if (/^\s*\(fail\)/m.test(text) && /(?:^|\n)\s*[1-9]\d*\s+fail\b/.test(text)) return true;
	if (/Cannot find module\b[^\n]*\bplant-absent\b/.test(text) && /(?:^|\n)\s*[1-9]\d*\s+fail\b/.test(text)) return true;
	if (/^FAILED\s+\S/m.test(text) && /\b[1-9]\d* failed\b/.test(text)) return true;
	if (/^FAIL: /m.test(text) && /\bRan [1-9]\d* tests?\b/.test(text) && /^FAILED\b/m.test(text)) return true;
	if (/^not ok\b/m.test(text) && /(?:^|\n)\s*[1-9]\d*\s+fail\b/.test(text)) return true;
	for (const line of text.split("\n")) {
		if (/^\s*[1-9]\d*\s+fail(?:ed)?\s*$/i.test(line)) return true;
		if (/\b\d+\s+pass\b/i.test(line) && /\b[1-9]\d*\s+fail\b/i.test(line)) return true;
	}
	return false;
}

export function classifyClose(
	bead: CleanCloseBead,
	gates: readonly CleanCloseGate[],
	comments: readonly CleanCloseComment[],
): { clean: boolean; clause: Clause | null } {
	const evidence = [bead.close_reason ?? "", ...comments.map((row) => row.text ?? "")].join("\n");
	if (bead.status !== "closed") return { clean: false, clause: "reopened" };
	if (gates.some((row) => (row.from_status ?? "").trim() === "closed" && (row.to_status ?? "").trim() !== "closed")) {
		return { clean: false, clause: "reopened" };
	}
	if (!namesEvidence(bead.close_reason ?? "")) return { clean: false, clause: "no-evidence" };
	if (!hasForeignVerifierPass(gates, bead.assignee ?? "")) return { clean: false, clause: "no-verifier" };
	const acceptance = bead.acceptance_criteria ?? "";
	if (!declaresPlanted(acceptance) && !declaresPlanted(evidence)) return { clean: false, clause: "unpinned" };
	if (!showsPlantedFailure(evidence) && !verifiedPlantedOutcome(acceptance, bead.close_reason ?? "")) {
		return { clean: false, clause: "vacuous" };
	}
	return { clean: true, clause: null };
}

/** `--since` takes a date (UTC day start) or a full instant. */
export function parseSince(value: string): { ms: number; iso: string } | null {
	const text = value.trim();
	if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
		const ms = Date.parse(`${text}T00:00:00Z`);
		return Number.isFinite(ms) ? { ms, iso: `${text}T00:00:00.000Z` } : null;
	}
	const ms = instant(text);
	return ms === null ? null : { ms, iso: new Date(ms).toISOString() };
}

function refusal(code: number, name: string, message: string, remediation: string): CliResult {
	return { code, data: { overall: "NOT_RUN" }, errors: [{ code: name, message, remediation }], verification: "NOT_RUN" };
}

function recordsOf(parsed: unknown): unknown[] | null {
	if (Array.isArray(parsed)) return parsed;
	if (parsed !== null && typeof parsed === "object" && "issues" in parsed && Array.isArray(parsed.issues)) {
		return parsed.issues;
	}
	return null;
}

function gateRowsOf(parsed: unknown): CleanCloseGate[] {
	if (parsed === null || typeof parsed !== "object" || !("history" in parsed) || !Array.isArray(parsed.history)) return [];
	return parsed.history.filter((row): row is CleanCloseGate => row !== null && typeof row === "object");
}

function commentRowsOf(parsed: unknown): CleanCloseComment[] {
	if (!Array.isArray(parsed)) return [];
	return parsed.filter((row): row is CleanCloseComment => row !== null && typeof row === "object");
}

export async function cleanClosesCommand(request: ParsedCommand): Promise<CliResult> {
	const projectFlag = request.flags.get("--project");
	const project = resolve(typeof projectFlag === "string" ? projectFlag : process.cwd());
	const sinceFlag = request.flags.get("--since");
	const since = typeof sinceFlag === "string" ? parseSince(sinceFlag) : null;
	if (since === null) {
		return refusal(2, "INVALID_SINCE", "--since takes a date (YYYY-MM-DD) or an instant", "Pass `--since YYYY-MM-DD`; no tracker read was made.");
	}
	const db = join(project, ".beads/beads.db");
	if (!existsSync(db)) {
		return refusal(3, "TRACKER_UNAVAILABLE", `No tracker database at ${db}`, "Run inside a tracker root or pass --project PATH; nothing was counted.");
	}
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (typeof value === "string") env[key] = value;
	for (const key of ["BEADS_DB", "BD_DB", "BD_DATABASE", "BEADS_JSONL", "BEADS_CACHE_DIR"]) delete env[key];
	const callBr = (args: string[]) => run(["br", "--db", join(project, ".beads/beads.db"), "--no-auto-import", "--no-auto-flush", ...args], {
		cwd: project, env, deadline_s: 30, max_output_bytes: MAX_OUTPUT,
	});
	const listed = await callBr(["list", "--status", "all", "--limit", "0", "--json"]);
	if (listed.rc !== 0 || listed.timed_out || listed.truncated) {
		return refusal(3, "TRACKER_READ_UNAVAILABLE", `br list failed (rc ${String(listed.rc)})`, "Repair the tracker read and retry; nothing was counted.");
	}
	let raw: unknown[];
	try {
		const records = recordsOf(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(listed.stdout)));
		if (records === null) throw new Error("invalid records");
		raw = records;
	} catch {
		return refusal(3, "TRACKER_READ_UNAVAILABLE", "br list returned invalid JSON", "Repair the tracker read and retry; nothing was counted.");
	}
	const inWindow: CleanCloseBead[] = [];
	for (const row of raw) {
		if (row === null || typeof row !== "object" || Array.isArray(row)) continue;
		const value = row as Record<string, unknown>;
		if (typeof value.id !== "string") continue;
		const status = typeof value.status === "string" ? value.status : "";
		const closed = instant(typeof value.closed_at === "string" ? value.closed_at : null);
		const updated = instant(typeof value.updated_at === "string" ? value.updated_at : null);
		// A closed bead in the window, or a non-closed bead touched in the window that a closed-transition
		// gate row shows was closed (br reopen clears closed_at, so the gate row is the remaining proof).
		const closedInWindow = closed !== null && closed >= since.ms;
		const touchedSince = status !== "closed" && updated !== null && updated >= since.ms;
		if (!closedInWindow && !touchedSince) continue;
		inWindow.push({
			id: value.id,
			status,
			closed_at: typeof value.closed_at === "string" ? value.closed_at : null,
			close_reason: typeof value.close_reason === "string" ? value.close_reason : null,
			assignee: typeof value.assignee === "string" ? value.assignee : null,
			acceptance_criteria: typeof value.acceptance_criteria === "string" ? value.acceptance_criteria : null,
			updated_at: typeof value.updated_at === "string" ? value.updated_at : null,
		});
	}
	const clean: string[] = [];
	const buckets: Record<Clause, string[]> = { "no-evidence": [], "no-verifier": [], unpinned: [], vacuous: [], reopened: [] };
	// Per-bead reads run in bounded batches, and a bead whose close reason already carries the planted evidence
	// skips the comments read: a day-sized window spends one gate read per bead, not two spawns.
	const batchSize = 8;
	for (let start = 0; start < inWindow.length; start += batchSize) {
		const batch = inWindow.slice(start, start + batchSize);
		const fetched = await Promise.all(batch.map(async (bead) => {
			const gates = await callBr(["gate", "list", bead.id, "--json"]);
			let gateRows: CleanCloseGate[] = [];
			try {
				const parsed: unknown = gates.rc === 0 ? JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(gates.stdout)) : null;
				gateRows = gateRowsOf(parsed);
			} catch {
				gateRows = [];
			}
			const acceptance = bead.acceptance_criteria ?? "";
			const reason = bead.close_reason ?? "";
			let commentsRows: CleanCloseComment[] = [];
			// Skip the comments read only when the acceptance or the close reason already declares planted
			// evidence AND the close reason alone already shows it: a comment can carry the planted declaration
			// or the failure transcript, and skipping it there would turn a clean close into `unpinned`.
			const plantedDeclared = declaresPlanted(acceptance) || declaresPlanted(reason);
			const evidenceInReason = plantedDeclared && (showsPlantedFailure(reason) || verifiedPlantedOutcome(acceptance, reason));
			if (!evidenceInReason) {
				const comments = await callBr(["comments", "list", bead.id, "--json"]);
				try {
					const parsed: unknown = comments.rc === 0 ? JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(comments.stdout)) : null;
					commentsRows = commentRowsOf(parsed);
				} catch {
					commentsRows = [];
				}
			}
			return { bead, gateRows, commentsRows };
		}));
		for (const { bead, gateRows, commentsRows } of fetched) {
			if (bead.status !== "closed") {
				const closedRow = gateRows.some((row) => {
					if ((row.to_status ?? "").trim() !== "closed") return false;
					const at = instant(row.recorded_at ?? null);
					return at !== null && at >= since.ms;
				});
				if (closedRow) buckets.reopened.push(bead.id);
				continue;
			}
			const verdict = classifyClose(bead, gateRows, commentsRows);
			if (verdict.clean) clean.push(bead.id);
			else if (verdict.clause !== null) buckets[verdict.clause].push(bead.id);
		}
	}
	const counted = clean.length + CLAUSES.reduce((total, clause) => total + buckets[clause].length, 0);
	const parts = CLAUSES.filter((clause) => buckets[clause].length > 0).map((clause) => `${buckets[clause].length} ${clause}`);
	const text = `clean ${String(clean.length)} of ${String(counted)} closed since ${since.iso}` + (parts.length > 0 ? `: ${parts.join(", ")}` : "");
	return {
		code: 0,
		data: { overall: "OK", since: since.iso, counted, clean: clean.length, clean_beads: clean, buckets, text },
		verification: "PERFORMED",
	};
}

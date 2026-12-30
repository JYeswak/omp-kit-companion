/**
 * Pipeline stats: per-model/per-role rows from surviving ledgers, plus the clean-close streak.
 *
 * STREAKSOURCE1 (ompkit-n8l2t): the clean-close streak is derived from the TRACKER
 * (`br list --status closed --json --limit 0`), ordered by `closed_at`: a closed bead counts when
 * its close reason names a verifier and an export sha that is an ancestor of origin/main, and every
 * acceptance box is ticked (the sanctioned non-author `omp-kit verify` close is therefore visible).
 * The pipeline-ledger series stays beside it; both print and a difference is called out.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "./kitlib/run.ts";
import { isTerminal } from "./pipeline-interrupted.ts";
import { atRoundCap, isDispatchFile, streakOf, type RoundCapRow } from "./pipeline-round-cap.ts";
import { modelFamily, readLedger } from "./bead-pipeline.ts";

export interface StatsRow {
	model: string;
	role: string;
	attempted: number;
	firstPassApproveRate: number | null;
	verifiedCloseRate: number | null;
	medianTokensPerVerifiedClose: number | null;
}

/** Milestones Joshua set for a run of closes that needed no human touch: 20, then 50, then 100. */
export const STREAK_MILESTONES: readonly number[] = [20, 50, 100];

export interface StreakSummary {
	/** Verified closes in the current unbroken run, most recent last. */
	current: number;
	/** Longest such run anywhere in the record. */
	best: number;
	/** The next milestone at or above the current run, or null once every milestone is passed. */
	next: number | null;
}

/** A closed bead as `br list --status closed --json` reports it. */
export interface TrackerClosedBead {
	id: string;
	status?: string | null;
	closed_at?: string | null;
	close_reason?: string | null;
	acceptance_criteria?: string | null;
	acceptance_items?: readonly { checked?: boolean | null }[] | null;
	source_repo_path?: string | null;
}

function trackerInstant(value: string | null | undefined): string | null {
	if (typeof value !== "string" || value.trim() === "") return null;
	const text = value.trim().replace(/(\.\d{3})\d+/, "$1");
	const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text}Z`);
	return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** The verifier named by a close reason (`verified by <name> ...`), or null when none is named. */
export function closeReasonVerifier(reason: string | null | undefined): string | null {
	if (typeof reason !== "string") return null;
	const match = /^\s*verified by\s+([^\s(]+)/i.exec(reason);
	return match === null ? null : match[1] ?? null;
}

/** The export sha a close reason names (`on export <sha>`), or null. */
export function closeReasonExport(reason: string | null | undefined): string | null {
	if (typeof reason !== "string") return null;
	const match = /(?:^|\s)on export\s+([0-9a-f]{7,64})\b/i.exec(reason) ?? /\bexport\s+([0-9a-f]{7,64})\b/i.exec(reason);
	return match === null ? null : (match[1] ?? null).toLowerCase();
}

/** Every acceptance box is ticked in the bead's acceptance text (or its checked item list). */
export function allAcceptanceBoxesTicked(bead: TrackerClosedBead): boolean {
	const text = bead.acceptance_criteria;
	if (typeof text === "string" && text.trim() !== "") {
		const ticked: boolean[] = [];
		for (const raw of text.split("\n")) {
			const box = /^\s*[-*]\s*\[([ xX])\]/.exec(raw);
			if (box !== null) ticked.push(box[1] !== " ");
		}
		if (ticked.length > 0) return ticked.every(Boolean);
	}
	const items = bead.acceptance_items;
	if (Array.isArray(items) && items.length > 0) return items.every((item) => item?.checked === true);
	return false;
}

/** Closed beads in `closed_at` order: a counted close extends the run, anything else resets it. */
export function trackerStreak(
	closed: readonly TrackerClosedBead[],
	isAncestorOfOriginMain: (sha: string, bead: TrackerClosedBead) => boolean,
	milestones: readonly number[] = STREAK_MILESTONES,
): StreakSummary {
	const terminals: { at: string; closed: boolean; bead: string }[] = [];
	for (const bead of closed) {
		if (typeof bead.status === "string" && bead.status !== "closed") continue;
		const at = trackerInstant(bead.closed_at);
		if (at === null) continue;
		const sha = closeReasonExport(bead.close_reason);
		const counted = closeReasonVerifier(bead.close_reason) !== null
			&& sha !== null
			&& allAcceptanceBoxesTicked(bead)
			&& isAncestorOfOriginMain(sha, bead);
		terminals.push({ at, bead: bead.id, closed: counted });
	}
	return streakOf(terminals, milestones);
}

function trackerClosedRows(payload: unknown): TrackerClosedBead[] | null {
	const raw: unknown[] | null = Array.isArray(payload)
		? payload
		: payload !== null && typeof payload === "object" && "issues" in payload && Array.isArray((payload as { issues?: unknown }).issues)
			? (payload as { issues: unknown[] }).issues
			: null;
	if (raw === null) return null;
	const rows: TrackerClosedBead[] = [];
	for (const row of raw) {
		if (row === null || typeof row !== "object" || Array.isArray(row)) continue;
		const value = row as Record<string, unknown>;
		if (typeof value.id !== "string") continue;
		if (value.status !== "closed") continue;
		const items = Array.isArray(value.acceptance_items) ? value.acceptance_items as { checked?: boolean | null }[] : null;
		rows.push({
			id: value.id,
			status: "closed",
			closed_at: typeof value.closed_at === "string" ? value.closed_at : null,
			close_reason: typeof value.close_reason === "string" ? value.close_reason : null,
			acceptance_criteria: typeof value.acceptance_criteria === "string" ? value.acceptance_criteria : null,
			acceptance_items: items,
			source_repo_path: typeof value.source_repo_path === "string" ? value.source_repo_path : null,
		});
	}
	return rows;
}

async function ancestorsOfOriginMain(
	repo: string,
	shas: readonly string[],
	env: Record<string, string>,
	timeoutS: number,
): Promise<Map<string, boolean>> {
	const out = new Map<string, boolean>();
	const allFalse = (): Map<string, boolean> => {
		for (const sha of shas) out.set(sha, false);
		return out;
	};
	if (shas.length === 0) return out;
	const seconds = Math.min(timeoutS, 20);
	const head = await run(["git", "rev-parse", "--verify", "--quiet", "origin/main^{commit}"], {
		cwd: repo, env, deadline_s: seconds, max_output_bytes: 1 << 20,
	});
	if (head.rc !== 0 || head.timed_out || head.killed || head.truncated) return allFalse();
	const listed = await run(["git", "rev-list", "origin/main"], {
		cwd: repo, env, deadline_s: seconds, max_output_bytes: 32 << 20,
	});
	if (listed.rc !== 0 || listed.timed_out || listed.killed || listed.truncated) return allFalse();
	let ancestors: Set<string>;
	let lines: string[];
	try {
		const decoder = new TextDecoder("utf-8", { fatal: true });
		ancestors = new Set<string>(decoder.decode(listed.stdout).split("\n").filter((line) => line.length > 0));
		const batch = await run(["git", "cat-file", "--batch-check"], {
			cwd: repo, env, deadline_s: seconds, max_output_bytes: 4 << 20,
			stdin: shas.map((sha) => `${sha}^{commit}\n`).join(""),
		});
		if (batch.rc !== 0 || batch.timed_out || batch.killed || batch.truncated) return allFalse();
		lines = decoder.decode(batch.stdout).split("\n");
	} catch {
		return allFalse();
	}
	shas.forEach((sha, index) => {
		const fields = (lines[index] ?? "").split(" ");
		const full = fields[1] === "commit" ? fields[0] : null;
		out.set(sha, full !== null && ancestors.has(full));
	});
	return out;
}

export interface TrackerStreakOptions {
	env?: Record<string, string | undefined>;
	timeoutS?: number;
}

/**
 * Read the tracker through `br` (never the checked-in JSONL) and derive the clean-close streak.
 * Returns null when the project has no tracker or the read is unusable; the ledger series stands alone then.
 */
export async function readTrackerStreak(project: string, options: TrackerStreakOptions = {}): Promise<StreakSummary | null> {
	const db = join(project, ".beads/beads.db");
	if (!existsSync(db)) return null;
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(options.env ?? process.env)) {
		if (typeof value === "string") env[key] = value;
	}
	for (const key of ["BEADS_DB", "BD_DB", "BD_DATABASE", "BEADS_JSONL", "BEADS_CACHE_DIR"]) delete env[key];
	const timeoutS = options.timeoutS ?? 30;
	const br = env["PIPELINE_BR"]?.trim() || "br";
	const listed = await run([br, "--db", db, "--no-auto-import", "--no-auto-flush", "list", "--status", "closed", "--limit", "0", "--json"], {
		cwd: project, env, deadline_s: Math.min(timeoutS, 30), max_output_bytes: 8 << 20,
	});
	if (listed.rc !== 0 || listed.timed_out || listed.killed || listed.truncated) return null;
	let payload: unknown;
	try {
		payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(listed.stdout));
	} catch {
		return null;
	}
	const rows = trackerClosedRows(payload);
	if (rows === null) return null;
	const repoOf = (bead: TrackerClosedBead): string => {
		const candidate = bead.source_repo_path?.trim();
		return candidate !== undefined && candidate !== "" && existsSync(join(candidate, ".git")) ? candidate : project;
	};
	const needed = new Map<string, Set<string>>();
	for (const bead of rows) {
		if (closeReasonVerifier(bead.close_reason) === null || !allAcceptanceBoxesTicked(bead)) continue;
		const sha = closeReasonExport(bead.close_reason);
		if (sha === null) continue;
		const repo = repoOf(bead);
		let set = needed.get(repo);
		if (set === undefined) {
			set = new Set<string>();
			needed.set(repo, set);
		}
		set.add(sha);
	}
	const resolved = new Map<string, boolean>();
	for (const [repo, shas] of needed) {
		const answers = await ancestorsOfOriginMain(repo, [...shas], env, timeoutS);
		for (const [sha, value] of answers) resolved.set(`${repo}\n${sha}`, value);
	}
	return trackerStreak(rows, (sha, bead) => resolved.get(`${repoOf(bead)}\n${sha}`) === true, STREAK_MILESTONES);
}

export interface StatsResult {
	rows: StatsRow[];
	/** The primary series: tracker-derived when the tracker was read, else the pipeline-ledger series. */
	streak: StreakSummary;
	/** The pipeline-ledger series, always computed from the ledgers. */
	pipelineStreak: StreakSummary;
	/** The tracker-derived series, or null when no tracker was supplied. */
	trackerStreak: StreakSummary | null;
	/** True when both series exist and differ. */
	disagree: boolean;
	beadsAtRoundCap: RoundCapRow[];
	text: string;
}

function sameStreak(a: StreakSummary, b: StreakSummary): boolean {
	return a.current === b.current && a.best === b.best && a.next === b.next;
}

function streakLine(label: string, streak: StreakSummary): string {
	return `${label}: current=${streak.current} best=${streak.best} next=${streak.next ?? "none"}`;
}

export function renderStats(resultDir: string, tracker?: StreakSummary | null): StatsResult {
	const emptyPipeline: StreakSummary = { current: 0, best: 0, next: STREAK_MILESTONES[0] ?? null };
	let entries: string[] = [];
	try {
		entries = readdirSync(resultDir).filter((name) => name.endsWith(".json"));
	} catch {
		if (tracker === undefined || tracker === null) {
			return { rows: [], streak: emptyPipeline, pipelineStreak: emptyPipeline, trackerStreak: null, disagree: false, beadsAtRoundCap: [], text: "pipeline stats: result dir unreadable" };
		}
		const trackerLine = streakLine("streak", tracker);
		const pipelineLine = streakLine("pipeline-streak", emptyPipeline);
		const disagree = !sameStreak(tracker, emptyPipeline);
		const lines = ["pipeline stats: result dir unreadable", trackerLine, pipelineLine];
		if (disagree) lines.push(`streak-disagree: ${trackerLine} != ${pipelineLine}`);
		return { rows: [], streak: tracker, pipelineStreak: emptyPipeline, trackerStreak: tracker, disagree, beadsAtRoundCap: [], text: lines.join("\n") };
	}
	interface Acc {
		attempted: number;
		reviewerRan: number;
		firstPassApprove: number;
		verifiedClose: number;
		closeTokens: number[];
	}
	const terminals: { at: string; closed: boolean; bead: string }[] = [];
	const dispatches = new Map<string, number>();
	const acc = new Map<string, Acc>();
	// One arm, one row: effort suffixes in the ledger do not fragment the model-family sample.
	const key = (model: string, role: string): string => `${modelFamily(model)}	${role}`;
	const get = (model: string, role: string): Acc => {
		const existing = acc.get(key(model, role));
		if (existing !== undefined) return existing;
		const fresh: Acc = { attempted: 0, reviewerRan: 0, firstPassApprove: 0, verifiedClose: 0, closeTokens: [] };
		acc.set(key(model, role), fresh);
		return fresh;
	};
	const roles = ["builder", "reviewer", "verifier"] as const;
	// MEASUREMENT-SPLIT (2026-12-09): the ledger's `roles.reviewer` is mutable - a later attempt
	// overwrites `attempt`, and an approval recorded on attempt 1 stops counting as first-pass once
	// the bead returns for an unrelated reason. Measured on 262 ledgers: 147 agree with the reviewer's
	// own result record, 59 disagree (29% of comparable cases), 56 have no result file. So the reviewer
	// row is read from `<bead>.reviewer.result.json` when that record exists - it carries verdict,
	// attempt, model and candidate sha - and from the ledger only when it does not. Disagreements are
	// counted, never silently resolved.
	let reconciled = 0;
	let ledgerOnly = 0;
	let disagreed = 0;
	for (const entry of entries.sort()) {
		const ledger = readLedger(join(resultDir, entry));
		if (ledger === null) continue;
		if (isDispatchFile(entry, ledger.bead)) dispatches.set(ledger.bead, (dispatches.get(ledger.bead) ?? 0) + 1);
		const closed = ledger.state === "CLOSED";
		if (isTerminal(ledger.state)) {
			terminals.push({ at: ledger.updatedAt, bead: ledger.bead, closed: closed && ledger.roles.verifier.outcome === "PASS" });
		}
		const reviewerRecord = (): { model: string; attempt: number; outcome: string; tokens: number | null } => {
			const role = ledger.roles.reviewer;
			try {
				const raw = readFileSync(join(resultDir, entry.replace(/\.json$/, ".reviewer.result.json")), "utf8");
				const evidence: unknown = JSON.parse(raw);
				if (typeof evidence === "object" && evidence !== null) {
					const record = evidence as { bead?: unknown; verdict?: unknown; attempt?: unknown; model?: unknown; tokens?: unknown };
					const verdict = typeof record.verdict === "string" ? record.verdict : "";
					const attempt = typeof record.attempt === "number" ? record.attempt : 0;
					const model = typeof record.model === "string" ? record.model : "";
					if (record.bead === ledger.bead && verdict !== "" && attempt > 0 && model !== "") {
						if (verdict === role.outcome && attempt === role.attempt) reconciled += 1;
						else disagreed += 1;
						return { model, attempt, outcome: verdict, tokens: typeof record.tokens === "number" ? record.tokens : role.tokens };
					}
				}
			} catch {
				// No reviewer result record for this bead: the ledger is the only evidence there is.
			}
			ledgerOnly += 1;
			return { model: ledger.models.reviewer, attempt: role.attempt, outcome: role.outcome, tokens: role.tokens };
		};
		roles.forEach((role) => {
			const record = role === "reviewer"
				? reviewerRecord()
				: { model: ledger.models[role], attempt: ledger.roles[role].attempt, outcome: ledger.roles[role].outcome, tokens: ledger.roles[role].tokens };
			if (record.attempt <= 0) return;
			const bucket = get(record.model, role);
			bucket.attempted += 1;
			if (role === "reviewer") {
				bucket.reviewerRan += 1;
				if (record.outcome === "APPROVE" && record.attempt <= 1) bucket.firstPassApprove += 1;
			}
			if (closed && (role !== "verifier" || record.outcome === "PASS")) {
				bucket.verifiedClose += 1;
				if (role === "verifier" && ledger.tokensTotal !== null) bucket.closeTokens.push(ledger.tokensTotal);
				if (role !== "verifier" && record.tokens !== null) bucket.closeTokens.push(record.tokens);
			}
		});
	}
	const rows: StatsRow[] = [];
	for (const [compound, bucket] of [...acc.entries()].sort()) {
		const [model = "", role = ""] = compound.split("	");
		const sorted = [...bucket.closeTokens].sort((a, b) => a - b);
		const median = sorted.length === 0 ? null : sorted.length % 2 === 1
			? sorted[(sorted.length - 1) / 2] ?? null
			: ((sorted[sorted.length / 2 - 1] ?? 0) + (sorted[sorted.length / 2] ?? 0)) / 2;
		rows.push({
			model,
			role,
			attempted: bucket.attempted,
			firstPassApproveRate: role === "reviewer" && bucket.reviewerRan > 0 ? bucket.firstPassApprove / bucket.reviewerRan : null,
			verifiedCloseRate: bucket.attempted > 0 ? bucket.verifiedClose / bucket.attempted : null,
			medianTokensPerVerifiedClose: median,
		});
	}
	const pipelineStreak = streakOf(terminals, STREAK_MILESTONES);
	const trackerStreakValue = tracker === undefined ? null : tracker;
	const streak = trackerStreakValue ?? pipelineStreak;
	const disagree = trackerStreakValue !== null && !sameStreak(trackerStreakValue, pipelineStreak);
	const beadsAtRoundCap = atRoundCap(dispatches);
	const sizingLine = `beads >=3 attempts: ${beadsAtRoundCap.length}${beadsAtRoundCap.length ? ` (${beadsAtRoundCap.map(row => `${row.bead}=${row.attempts}`).join(", ")})` : ""}`;
	const primaryLine = streakLine("streak", streak);
	const pipelineLine = streakLine("pipeline-streak", pipelineStreak);
	// Reviewer rows come from the reviewer's own evidence record when it exists; this line says how
	// many did, how many had only a ledger, and how many of the two records disagreed (never hidden).
	const recordsLine = `records: unit=reviewer-ledgers reconciled=${reconciled} ledgerOnly=${ledgerOnly} disagree=${disagreed}`;
	const rowLines = rows.map((row) => `${row.model} ${row.role}: attempted=${row.attempted} firstPassApprove=${row.firstPassApproveRate === null ? "-" : row.firstPassApproveRate.toFixed(2)} verifiedClose=${row.verifiedCloseRate === null ? "-" : row.verifiedCloseRate.toFixed(2)} medianTokens=${row.medianTokensPerVerifiedClose ?? "-"}`);
	const disagreementLine = disagree ? `streak-disagree: ${primaryLine} != ${pipelineLine}` : null;
	let text: string;
	if (trackerStreakValue === null) {
		text = rows.length === 0
			? `pipeline stats: no role attempts\n${sizingLine}`
			: [...rowLines, primaryLine, recordsLine, sizingLine].join("\n");
	} else {
		const series = [primaryLine, pipelineLine, ...(disagreementLine === null ? [] : [disagreementLine])];
		text = rows.length === 0
			? ["pipeline stats: no role attempts", ...series, sizingLine].join("\n")
			: [...rowLines, ...series, recordsLine, sizingLine].join("\n");
	}
	return { rows, streak, pipelineStreak, trackerStreak: trackerStreakValue, disagree, beadsAtRoundCap, text };
}

/**
 * PLANCLOSE1 (ompkit-tpbxb): the planning stop rule in code, and the polish
 * loop over one bead epic.
 *
 * `planning round --close N` never asks a model whether to stop. It reads the
 * per-round plan snapshots the round runner left in --out, computes the
 * line-level change between consecutive rounds, and prints STOP only once two
 * consecutive rounds changed under QUIET_CHANGE_RATIO of the plan's lines (or
 * changed wording alone). The first quiet round is still CONTINUE.
 *
 * `planning round --beads EPIC` rewrites the epic's beads through `br` with the
 * pinned polish prompt. A rewrite that drops any of the five prior-art lines
 * (GOAL/NATIVE/EXISTING/DECISION/BEST, scripts/bead_lint.py PRIORART_FIELDS) is
 * refused before any write, and the bead count never changes: the loop updates
 * existing beads only.
 */
import { copyFileSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
	buildRoleSpawnArgv,
	parseRoleUsage,
	resolveRoleModel,
	roleOverlayYaml,
} from "./bead-pipeline.ts";
import { run } from "./kitlib/run.ts";
import { ownedTmp } from "./kitlib/tmp.ts";
import { extractReviewerText } from "./planning-round.ts";
import { runPlanningPrompt } from "./planning-prompt.ts";
import type { DataSchema, Flag } from "./commands.ts";
import type { PresentationResult } from "./output.ts";

/** A round changed fewer of the plan's lines than this, so it counts as quiet. */
export const QUIET_CHANGE_RATIO = 0.05;
/** Consecutive quiet rounds required before the stop rule prints STOP. */
export const QUIET_ROUNDS = 2;
/** The five lines every polished bead keeps (scripts/bead_lint.py PRIORART_FIELDS). */
export const FIVE_LINE_FIELDS = ["GOAL", "NATIVE", "EXISTING", "DECISION", "BEST"] as const;
export type FiveLineField = (typeof FIVE_LINE_FIELDS)[number];

const ROUNDS_FILE = "rounds.jsonl";
const BR_DEADLINE_S = 60;
const SPEND_DEADLINE_S = 300;
/** One tracker page larger than this is refused as an incomplete read, never reported as a clean failure. */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

type Refusal = PresentationResult;

function refuse(code: string, message: string, remediation: string, exit: 1 | 2 | 3 = 2): Refusal {
	return { code: exit, data: { overall: "REFUSED", text: message }, errors: [{ code, message, remediation }], verification: "UNVERIFIED" };
}

function linesOf(text: string): string[] {
	const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
	const lines = normalized.split("\n");
	// A trailing newline is the file's terminator, not an extra plan line.
	if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
	return lines;
}

/** Skeleton of a line: its markers, spacing and punctuation with every word removed. */
export function lineSkeleton(line: string): string {
	return line.replace(/[A-Za-z0-9]+/g, "");
}

/**
 * Shared lines of two plans by longest common subsequence, over two rolling
 * rows so a 1000-line plan costs O(lines) memory.
 */
function commonLineCount(a: readonly string[], b: readonly string[]): number {
	let previous = new Uint32Array(b.length + 1);
	let current = new Uint32Array(b.length + 1);
	for (let i = 1; i <= a.length; i += 1) {
		const line = a[i - 1]!;
		for (let j = 1; j <= b.length; j += 1) {
			current[j] = line === b[j - 1] ? previous[j - 1]! + 1 : Math.max(previous[j]!, current[j - 1]!);
		}
		const swap = previous;
		previous = current;
		current = swap;
	}
	return previous[b.length]!;
}

/** Changed lines between two plans over the larger plan's line count, in [0, 1]. */
export function lineChangeRatio(previous: string, next: string): number {
	const a = linesOf(previous);
	const b = linesOf(next);
	const total = Math.max(a.length, b.length);
	if (total === 0) return 0;
	const changed = a.length + b.length - 2 * commonLineCount(a, b);
	// A full rewrite of equal-length plans is one whole change, never more.
	return Math.min(1, changed / total);
}

/**
 * True when the plans hold the same lines in the same shape and only the words
 * inside them changed: same line count and identical punctuation/whitespace
 * skeleton line by line.
 */
export function isWordingOnlyChange(previous: string, next: string): boolean {
	const a = linesOf(previous);
	const b = linesOf(next);
	if (a.length !== b.length) return false;
	for (let index = 0; index < a.length; index += 1) {
		if (lineSkeleton(a[index]!) !== lineSkeleton(b[index]!)) return false;
	}
	return true;
}

export type RoundChange = { ratio: number; wording_only: boolean; quiet: boolean };

/** One round's verdict input: quiet means under the ratio or wording alone. */
export function roundChange(previous: string, next: string): RoundChange {
	const ratio = lineChangeRatio(previous, next);
	const wordingOnly = isWordingOnlyChange(previous, next);
	return { ratio, wording_only: wordingOnly, quiet: ratio < QUIET_CHANGE_RATIO || wordingOnly };
}

export type CloseVerdict = {
	verdict: "STOP" | "CONTINUE";
	changes: number[];
	wording_only: boolean[];
	quiet_rounds: number;
	text: string;
};

/**
 * The stop rule over consecutive round snapshots. Only the trailing run of
 * quiet rounds counts, so one quiet round is never STOP and a late noisy round
 * resets the count.
 */
export function closeVerdict(rounds: readonly string[]): CloseVerdict {
	const changes: number[] = [];
	const wordingOnly: boolean[] = [];
	const quiet: boolean[] = [];
	for (let index = 1; index < rounds.length; index += 1) {
		const change = roundChange(rounds[index - 1]!, rounds[index]!);
		changes.push(change.ratio);
		wordingOnly.push(change.wording_only);
		quiet.push(change.quiet);
	}
	let streak = 0;
	for (let index = quiet.length - 1; index >= 0 && quiet[index]; index -= 1) streak += 1;
	const verdict: "STOP" | "CONTINUE" = streak >= QUIET_ROUNDS ? "STOP" : "CONTINUE";
	const last = changes.length > 0 ? `${(changes[changes.length - 1]! * 100).toFixed(2)}% of lines changed in the last round` : "no consecutive rounds to compare";
	const text = verdict === "STOP"
		? `STOP: ${streak} consecutive quiet round(s), last ${last}; the plan is converging`
		: `CONTINUE: ${streak} quiet round(s) in a row, need ${QUIET_ROUNDS}; last ${last}`;
	return { verdict, changes, wording_only: wordingOnly, quiet_rounds: streak, text };
}

export type RoundSnapshot = { round: number; plan: string };

function snapshotFromRow(value: unknown, outDir: string): RoundSnapshot | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
	const row = value as Record<string, unknown>;
	const round = typeof row["round"] === "number" && Number.isInteger(row["round"]) ? (row["round"] as number) : null;
	if (round === null || round < 1) return null;
	for (const key of ["plan", "plan_text"]) {
		const text = row[key];
		if (typeof text === "string") return { round, plan: text };
	}
	for (const name of [`round_${round}.md`, `round-${round}.md`]) {
		const path = join(outDir, name);
		if (existsSync(path) && statSync(path).isFile()) return { round, plan: readFileSync(path, "utf8") };
	}
	return null;
}

/**
 * Per-round plan snapshots in --out, oldest first. The round runner appends one
 * JSON row per round to rounds.jsonl; a row carries the plan text (or points at
 * a round_<n>.md copy), and standalone round_<n>.md files are read when no row
 * exists. A row whose plan text is gone is skipped, never guessed.
 */
export function readRoundSnapshots(outDir: string): RoundSnapshot[] {
	const byRound = new Map<number, RoundSnapshot>();
	const rowsPath = join(outDir, ROUNDS_FILE);
	if (existsSync(rowsPath) && statSync(rowsPath).isFile()) {
		for (const line of readFileSync(rowsPath, "utf8").split(/\r?\n/)) {
			if (!line.trim()) continue;
			let parsed: unknown;
			try {
				parsed = JSON.parse(line);
			} catch {
				continue;
			}
			const snapshot = snapshotFromRow(parsed, outDir);
			if (snapshot !== null) byRound.set(snapshot.round, snapshot);
		}
	}
	for (const name of readdirSync(outDir)) {
		const match = /^round[_-](\d+)\.md$/.exec(name);
		if (!match) continue;
		const round = Number(match[1]);
		if (byRound.has(round)) continue;
		const path = join(outDir, name);
		if (!statSync(path).isFile()) continue;
		byRound.set(round, { round, plan: readFileSync(path, "utf8") });
	}
	return [...byRound.values()].sort((a, b) => a.round - b.round);
}

/** The flags `planning round` adds for the two PLANCLOSE modes; commands.ts spreads them onto the round entry. */
export const PLANNING_CLOSE_FLAGS: readonly Flag[] = [
	{ name: "--close", value: "N", description: "Stop rule in code: read the last N round snapshots in --out and print STOP only after two consecutive rounds under 5% line change (or wording-only), else CONTINUE" },
	{ name: "--beads", value: "EPIC", description: "Polish every bead under EPIC through br; refuses a rewrite that drops the five prior-art lines and never creates or deletes beads" },
];

export type PlanningCloseOptions = { outDir: string; rounds: number; cwd?: string };
export type PlanningCloseDeps = { readSnapshots?: (outDir: string) => RoundSnapshot[] };

/**
 * `planning round --close N`: N counts comparisons, so the last N+1 snapshots
 * under --out decide the verdict. An incomplete window is CONTINUE by
 * construction, because the stop rule needs two consecutive quiet rounds.
 */
export function runPlanningRoundClose(options: PlanningCloseOptions, deps: PlanningCloseDeps = {}): Refusal {
	const rounds = options.rounds;
	if (!Number.isInteger(rounds) || rounds < QUIET_ROUNDS)
		return refuse("INVALID_FLAG", `--close needs a whole number of comparisons, at least ${QUIET_ROUNDS}`, `Use omp-kit planning round --close ${QUIET_ROUNDS} --out DIR.`);
	const cwd = options.cwd ?? process.cwd();
	const outFlag = options.outDir.trim();
	if (!outFlag) return refuse("INVALID_FLAG", "--out requires a non-empty directory", "Pass --out the directory holding rounds.jsonl.");
	const outAbs = resolve(cwd, outFlag);
	if (!existsSync(outAbs) || !statSync(outAbs).isDirectory())
		return refuse("ROUNDS_UNREADABLE", `No rounds directory at ${outAbs}`, "Pass --out the directory the review rounds wrote; no verdict is invented.");

	const snapshots = (deps.readSnapshots ?? readRoundSnapshots)(outAbs);
	const window = snapshots.slice(-(rounds + 1));
	const verdict = closeVerdict(window.map((snapshot) => snapshot.plan));
	const complete = window.length >= rounds + 1;
	const finalVerdict = complete ? verdict.verdict : "CONTINUE";
	const text = complete
		? verdict.text
		: `CONTINUE: ${Math.max(0, window.length - 1)} of ${rounds} requested comparison(s) have snapshots in ${outAbs}; ${verdict.text}`;
	return {
		code: 0,
		data: {
			kind: "planning-close",
			overall: finalVerdict,
			verdict: finalVerdict,
			rounds: window.length,
			requested_rounds: rounds,
			changes: verdict.changes,
			wording_only: verdict.wording_only,
			quiet_rounds: verdict.quiet_rounds,
			out: outAbs,
			text,
		},
		verification: "PERFORMED",
	};
}

// Output schemas published under `command_data["planning round"]`: one command, three run modes plus refusal.
const planningRoundOutputSchema = { type: "object", required: ["kind", "overall", "mission", "round", "findings", "text"], properties: {
	kind: { enum: ["planning-round"] }, overall: { enum: ["OK", "FINDINGS", "NOT_RUN"] }, mission: { type: "string" },
	round: { type: "number" }, lab: { type: "string" }, model: { type: "string" }, fresh: { type: "boolean" },
	findings: { type: "number" }, plan_sha256_before: { type: "string" }, reran: { type: "boolean" },
	out: { type: "string" }, text: { type: "string" },
} };
export const planningCloseData: DataSchema = { type: "object", required: ["kind", "overall", "verdict", "rounds", "requested_rounds", "text"], properties: {
	kind: { enum: ["planning-close"] }, overall: { enum: ["STOP", "CONTINUE", "REFUSED"] },
	verdict: { enum: ["STOP", "CONTINUE"] }, rounds: { type: "number" }, requested_rounds: { type: "number" },
	changes: { type: "array", items: { type: "number" } }, wording_only: { type: "array", items: { type: "boolean" } },
	quiet_rounds: { type: "number" }, out: { type: "string" }, text: { type: "string" },
} };
export const planningBeadsData: DataSchema = { type: "object", required: ["kind", "overall", "epic", "beads", "text"], properties: {
	kind: { enum: ["planning-beads"] }, overall: { enum: ["OK", "PARTIAL", "REFUSED", "UNKNOWN"] },
	epic: { type: "string" }, beads: { type: "number" }, count_after: { type: "number" },
	updated: { type: "array", items: { type: "string" } },
	refused: { type: "array", items: { type: "object", required: ["id", "dropped"], properties: { id: { type: "string" }, dropped: { type: "array", items: { type: "string" } } } } },
	text: { type: "string" },
} };
/** anyOf is outside the shared DataSchema shape, so the union publishes through a cast that leaves runtime JSON unchanged. */
export const planningRoundModesData = { type: "object", required: [], properties: {},
	anyOf: [planningRoundOutputSchema, planningCloseData, planningBeadsData, { type: "object", required: ["overall"], properties: { overall: { type: "string" } } }],
} as unknown as DataSchema;

export type BeadRef = { id: string; parent: string | null; description: string };

export type PlanningBeadsOptions = {
	epic: string;
	cwd?: string;
	outDir?: string;
	reviewerModel?: string;
	kitRoot?: string;
	env?: NodeJS.ProcessEnv;
};

export type PlanningBeadsDeps = {
	listBeads?: (epic: string, cwd: string) => Promise<BeadRef[]>;
	rewrite?: (bead: BeadRef, prompt: string) => Promise<string>;
	updateBead?: (id: string, description: string, cwd: string, actor: string) => Promise<void>;
	recallCount?: (epic: string, cwd: string) => Promise<number>;
	promptText?: (kitRoot: string, cwd: string) => string;
};

/** The prior-art fields a description carries at line start, tolerant of a leading bullet. */
export function beadFiveLines(description: string): { present: FiveLineField[]; missing: FiveLineField[] } {
	const have = new Set<string>();
	for (const line of description.split(/\r?\n/)) {
		const text = line.trim().replace(/^[-*>]+\s*/, "").toUpperCase();
		for (const field of FIVE_LINE_FIELDS) {
			if (text.startsWith(`${field}:`)) have.add(field);
		}
	}
	const present = FIVE_LINE_FIELDS.filter((field) => have.has(field));
	const missing = FIVE_LINE_FIELDS.filter((field) => !have.has(field));
	return { present, missing };
}

/** Five-line fields the rewrite loses that the original carried: the rewrite must not drop any. */
export function droppedFiveLines(original: string, rewrite: string): FiveLineField[] {
	const before = new Set(beadFiveLines(original).present);
	const after = new Set(beadFiveLines(rewrite).present);
	return FIVE_LINE_FIELDS.filter((field) => before.has(field) && !after.has(field));
}

function envRecord(): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined) out[key] = value;
	}
	// br must read the selected tracker, never a borrowed env override.
	for (const key of ["BEADS_DB", "BD_DB", "BD_DATABASE", "BEADS_JSONL", "BEADS_CACHE_DIR"]) delete out[key];
	return out;
}

/** `br list --json` returns `{issues:[...]}`; an already-unwrapped array is accepted for fixtures. */
export function beadRows(value: unknown): BeadRef[] {
	const list = Array.isArray(value)
		? value
		: typeof value === "object" && value !== null && Array.isArray((value as Record<string, unknown>)["issues"])
			? ((value as Record<string, unknown>)["issues"] as unknown[])
			: [];
	const beads: BeadRef[] = [];
	for (const row of list) {
		if (typeof row !== "object" || row === null || Array.isArray(row)) continue;
		const record = row as Record<string, unknown>;
		if (typeof record["id"] !== "string") continue;
		beads.push({
			id: record["id"] as string,
			parent: typeof record["parent"] === "string" ? (record["parent"] as string) : null,
			description: typeof record["description"] === "string" ? (record["description"] as string) : "",
		});
	}
	return beads;
}

/** Every br call names the selected tracker explicitly, so a borrowed env can never pick another database. */
function brArgv(cwd: string, args: readonly string[]): string[] {
	return ["br", "--db", join(cwd, ".beads/beads.db"), "--no-auto-import", "--no-auto-flush", ...args];
}

async function realListBeads(epic: string, cwd: string): Promise<BeadRef[]> {
	const result = await run(brArgv(cwd, ["list", "--status", "all", "--limit", "0", "--json"]), {
		cwd, env: envRecord(), deadline_s: BR_DEADLINE_S, max_output_bytes: MAX_OUTPUT_BYTES,
	});
	if (result.timed_out) throw new Error("br list timed out before the tracker read finished");
	if (result.truncated) throw new Error(`br list output exceeded the ${MAX_OUTPUT_BYTES}-byte bounded read, so the epic's beads are incomplete`);
	if (result.rc !== 0) throw new Error(`br list failed (rc ${String(result.rc)})`);
	const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(result.stdout));
	// The epic is the parent, never one of its beads: only children are polished.
	return beadRows(parsed).filter((bead) => bead.parent === epic || bead.id.startsWith(`${epic}.`));
}

async function realUpdateBead(id: string, description: string, cwd: string, actor: string): Promise<void> {
	const result = await run(
		brArgv(cwd, ["update", id, "--description-file", "-", "--json", "--actor", actor]),
		{ cwd, env: envRecord(), deadline_s: BR_DEADLINE_S, max_output_bytes: MAX_OUTPUT_BYTES, stdin: description },
	);
	if (result.rc !== 0 || result.timed_out || result.truncated) {
		const stderr = new TextDecoder().decode(result.stderr);
		throw new Error(`br update ${id} failed (rc ${String(result.rc)}): ${stderr.slice(0, 300)}`);
	}
}

async function realRecallCount(epic: string, cwd: string): Promise<number> {
	return (await realListBeads(epic, cwd)).length;
}

function defaultPrompt(kitRoot: string, cwd: string): string {
	const result = runPlanningPrompt({ kitRoot, name: "polish", competing: [], fleet: false, cwd, env: process.env });
	if (result.code !== 0) throw new Error("the pinned polish prompt produced no text");
	const text = (result.data as Record<string, unknown>)["prompt"];
	if (typeof text !== "string" || !text.trim()) throw new Error("the pinned polish prompt produced no text");
	return text;
}

/**
 * `planning round --beads EPIC`: polish each bead of EPIC and write the rewrite
 * back through br. Every rewrite is validated first; a rewrite that drops one
 * of the five lines refuses the whole pass before any bead is written, and a
 * traversal that would change the epic's bead count also refuses.
 */
export async function runPlanningRoundBeads(
	options: PlanningBeadsOptions,
	deps: PlanningBeadsDeps = {},
): Promise<PresentationResult> {
	const epic = options.epic.trim();
	if (!epic) return refuse("INVALID_FLAG", "--beads requires a non-empty epic id", "Use omp-kit planning round --beads EPIC.");
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(epic))
		return refuse("INVALID_FLAG", "--beads takes one epic id", "Pass the epic's own tracker id, e.g. ompkit-tpbxb, not flags or paths.");
	const cwd = options.cwd ?? process.cwd();
	const env = options.env ?? process.env;
	const actor = (env["AGENT_NAME"] ?? "").trim() || "planning-close";
	const kitRoot = options.kitRoot ?? resolve(import.meta.dir, "..");

	let beads: BeadRef[];
	try {
		beads = await (deps.listBeads ?? realListBeads)(epic, cwd);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return refuse("TRACKER_READ_UNAVAILABLE", message, "Repair the tracker read and retry; nothing was written.", 3);
	}
	if (beads.length === 0)
		return refuse("EPIC_HAS_NO_BEADS", `No beads under epic ${epic}`, "Check the epic id with `br list --json`; nothing was written.", 3);
	const countBefore = beads.length;

	let prompt: string;
	try {
		prompt = deps.promptText ? deps.promptText(kitRoot, cwd) : defaultPrompt(kitRoot, cwd);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return refuse("PROMPT_UNAVAILABLE", message, "Reinstall the kit release; the polish prompt ships in its skills tree.", 3);
	}

	const rewrite = deps.rewrite ?? (async () => {
		throw new Error("no polish reviewer wired");
	});
	const rewrites: { bead: BeadRef; text: string }[] = [];
	const refused: { id: string; dropped: FiveLineField[] }[] = [];
	try {
		for (const bead of beads) {
			const text = (await rewrite(bead, prompt)).trim();
			const dropped = droppedFiveLines(bead.description, text);
			if (dropped.length > 0) {
				refused.push({ id: bead.id, dropped });
				continue;
			}
			rewrites.push({ bead, text });
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return refuse("BEADS_REVIEWER_UNAVAILABLE", message, "Pass --reviewer-model with a usable reviewer; no bead was written.", 3);
	}
	if (refused.length > 0) {
		const detail = refused.map((entry) => `${entry.id} drops ${entry.dropped.join(", ")}`).join("; ");
		return {
			code: 2,
			data: {
				kind: "planning-beads",
				overall: "REFUSED",
				epic,
				beads: countBefore,
				updated: [],
				refused,
				text: `refused the polish pass, no bead was written: ${detail}`,
			},
			errors: [{
				code: "FIVE_LINES_DROPPED",
				message: `a polished rewrite drops the five prior-art lines: ${detail}`,
				remediation: "Rewrite the bead so it keeps a line starting with each of GOAL, NATIVE, EXISTING, DECISION and BEST.",
			}],
			verification: "NOT_RUN",
		};
	}

	const updateBead = deps.updateBead ?? realUpdateBead;
	const updated: string[] = [];
	try {
		for (const entry of rewrites) {
			await updateBead(entry.bead.id, entry.text, cwd, actor);
			updated.push(entry.bead.id);
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			code: 1,
			data: { kind: "planning-beads", overall: "PARTIAL", epic, beads: countBefore, updated, refused: [], text: message },
			errors: [{ code: "BEAD_REWRITE_FAILED", message, remediation: "Repair the tracker write and retry the pass; already-updated beads keep their rewrite." }],
			verification: "PERFORMED",
		};
	}

	let countAfter: number;
	try {
		countAfter = await (deps.recallCount ?? realRecallCount)(epic, cwd);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			code: 1,
			data: { kind: "planning-beads", overall: "UNKNOWN", epic, beads: countBefore, updated, refused: [], text: `wrote ${updated.length} bead(s) but could not verify the epic's bead count: ${message}` },
			errors: [{ code: "COUNT_VERIFICATION_UNKNOWN", message, remediation: "Re-read the tracker with `br list --json`; the writes landed but their count effect is unverified." }],
			verification: "UNVERIFIED",
		};
	}
	if (countAfter !== countBefore) {
		return {
			code: 2,
			data: { kind: "planning-beads", overall: "REFUSED", epic, beads: countBefore, count_after: countAfter, updated, refused: [], text: `the epic's bead count moved from ${countBefore} to ${countAfter}` },
			errors: [{ code: "BEAD_COUNT_CHANGED", message: `polish changed the epic's bead count (${countBefore} -> ${countAfter})`, remediation: "Polish rewrites existing beads only; restore the count and rerun." }],
			verification: "PERFORMED",
		};
	}

	const text = `polished ${updated.length} bead(s) under ${epic}; bead count unchanged at ${countAfter}`;
	return {
		code: 0,
		data: { kind: "planning-beads", overall: "OK", epic, beads: countAfter, updated, refused: [], text },
		verification: "PERFORMED",
	};
}

export type PlanningRoundModeRequest = { readonly flags: ReadonlyMap<string, string | true> };
export type PlanningRoundModeContext = { cwd: string; kitRoot: string };

function modeRefusal(code: string, message: string, remediation: string): PresentationResult {
	return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code, message, remediation }], verification: "NOT_RUN" };
}

/**
 * The `--close N` and `--beads EPIC` branches of `planning round`. Null means neither
 * flag was given and the caller runs the plain review round.
 */
export function planningRoundModesCommand(request: PlanningRoundModeRequest, context: PlanningRoundModeContext): PresentationResult | Promise<PresentationResult> | null {
	const close = request.flags.get("--close");
	const beads = request.flags.get("--beads");
	if (close === undefined && beads === undefined) return null;
	const out = request.flags.get("--out");
	const reviewerModel = request.flags.get("--reviewer-model");
	if (close !== undefined && beads !== undefined)
		return modeRefusal("INVALID_FLAG", "--close and --beads are separate modes", "Run one of `planning round --close N` or `planning round --beads EPIC` per invocation.");
	if (close !== undefined) {
		if (typeof out !== "string" || !out.trim())
			return modeRefusal("INVALID_FLAG", "--close requires --out", "Use omp-kit planning round --close N --out DIR; the rounds the producer wrote live there.");
		if (typeof close !== "string" || !/^\d+$/.test(close))
			return modeRefusal("INVALID_FLAG", "--close requires a whole number of comparisons", "Use omp-kit planning round --close 2 --out DIR.");
		return runPlanningRoundClose({ outDir: out, rounds: Number(close), cwd: context.cwd });
	}
	if (typeof beads !== "string" || !beads.trim())
		return modeRefusal("INVALID_FLAG", "--beads requires one epic id", "Use omp-kit planning round --beads EPIC.");
	const reviewer = typeof reviewerModel === "string" ? reviewerModel : "";
	return runPlanningRoundBeads(
		{ epic: beads, outDir: typeof out === "string" ? out : undefined, cwd: context.cwd, kitRoot: context.kitRoot },
		{ rewrite: makePolishRewrite({ reviewerModel: reviewer, cwd: context.cwd, kitRoot: context.kitRoot }) },
	);
}

/**
 * PLANCLOSE1 producer half: a completed review round leaves round_<n>.md beside
 * rounds.jsonl, so `--close N` diffs the plan the round actually reviewed. A
 * failed copy never fails the round.
 */
export function writeRoundSnapshot(result: PresentationResult, plan: string, out: string, cwd: string = process.cwd()): void {
	const round = (result.data as Record<string, unknown>)["round"];
	if (result.code !== 0 || typeof round !== "number") return;
	try {
		copyFileSync(resolve(cwd, plan), join(resolve(cwd, out), `round_${round}.md`));
	} catch { /* the round row stands even when its snapshot cannot be copied */ }
}

/** Real reviewer for the polish loop: one fresh `omp -p` pass per bead, bounded, with the pinned prompt. */
export function makePolishRewrite(options: { reviewerModel: string; cwd: string; env?: NodeJS.ProcessEnv; kitRoot?: string; ompBin?: string; timeoutS?: number }): (bead: BeadRef, prompt: string) => Promise<string> {
	const env = options.env ?? process.env;
	const seat = (env["AGENT_NAME"] ?? "").trim() || "planning-close";
	const ompBin = options.ompBin ?? env["PLANNING_ROUND_OMP"] ?? env["PIPELINE_OMP"] ?? "omp";
	const timeoutS = options.timeoutS ?? SPEND_DEADLINE_S;
	return async (bead: BeadRef, prompt: string): Promise<string> => {
		// No hidden flag: an explicit --reviewer-model, then the pipeline/role env, then the seat profile's default;
		// resolveRoleModel names the missing choice instead of the loop spawning with an invented provider.
		const model = resolveRoleModel("reviewer", { reviewerModel: options.reviewerModel.trim() || undefined }, env, seat);
		const scratch = ownedTmp("planning-beads");
		try {
			const promptFile = join(scratch.path, "prompt.md");
			const overlayFile = join(scratch.path, "overlay.yml");
			writeFileSync(promptFile, `${prompt}\n\nBead ${bead.id} current description:\n\n${bead.description}\n\nReply with the rewritten description only, keeping a line starting with each of GOAL, NATIVE, EXISTING, DECISION and BEST.\n`, "utf8");
			writeFileSync(overlayFile, roleOverlayYaml(), "utf8");
			const argv = buildRoleSpawnArgv({ ompBin, promptFile, overlayFile, cwd: options.cwd, model, label: `${seat}-polish`, timeoutS });
			const child = await run(argv, { cwd: options.cwd, env: { ...envRecord(), AGENT_NAME: `${seat}-polish` }, deadline_s: timeoutS, max_output_bytes: MAX_OUTPUT_BYTES });
			if (child.rc !== 0) throw new Error(`polish reviewer exited ${String(child.rc)}`);
			parseRoleUsage(new TextDecoder().decode(child.stdout));
			return extractReviewerText(new TextDecoder().decode(child.stdout)).trim();
		} finally {
			scratch.cleanup();
		}
	};
}

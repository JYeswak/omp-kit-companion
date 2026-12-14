import { createHash, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runSync } from "./kitlib/run.ts";
import { sha256Hex } from "./self-replay-receipt.ts";

// STEPBACK1.1 (ompkit-qwcho.1, J-2026-12-14-07): randomized reframing questions the asked seat cannot pick, with an
// evidence-checked receipt bound to the bead, actor and draw. Extends the SELFREPLAYGATE1 shape: the flywheel guard
// reads the receipt, this module never runs a replay itself.
//
// Why randomized: fixed checklists are gamed (Goodhart; Becker 1968 inspection games), so the draw takes 2-3 questions
// from DIFFERENT kinds with OS randomness, and the draw is recorded before it is answered. Why evidence-checked: LLM
// self-correction without external feedback does not reliably help (Huang et al. 2023), so every answer must cite
// something the kit can resolve, and an answer with nothing resolvable is refused NO_EVIDENCE.

export const STEPBACK_SCHEMA = 1;
export const NO_EVIDENCE = "NO_EVIDENCE";

export const STEPBACK_KINDS = ["rival", "premortem", "outside", "goal", "simpler", "unchecked"] as const;
export type StepbackKind = (typeof STEPBACK_KINDS)[number];

export const POOL_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "rules", "stepback", "pool.v1.json");

export interface StepbackPool {
	schema: number;
	pool_version: number;
	kinds: Record<StepbackKind, readonly string[]>;
}

export function loadPool(path: string = POOL_PATH): StepbackPool {
	const pool = JSON.parse(readFileSync(path, "utf8")) as StepbackPool;
	for (const kind of STEPBACK_KINDS) {
		const questions = pool.kinds[kind];
		if (!Array.isArray(questions) || questions.length < 5) throw new Error(`stepback pool ${path}: kind ${kind} needs at least 5 questions`);
	}
	if (typeof pool.pool_version !== "number") throw new Error(`stepback pool ${path}: missing pool_version`);
	return pool;
}

export interface StepbackQuestion { kind: StepbackKind; text: string }
export interface StepbackDraw {
	schema: typeof STEPBACK_SCHEMA;
	draw_id: string;
	pool_version: number;
	bead: string | null;
	actor: string;
	time: string;
	questions: StepbackQuestion[];
}

/** OS randomness by default; tests inject a deterministic picker. Nothing the caller passes chooses a question. */
export interface Picker {
	pick<T>(items: readonly T[]): T;
	nonce(): string;
	now(): Date;
}

export const osPicker: Picker = {
	pick(items) {
		if (items.length === 0) throw new Error("stepback: cannot pick from an empty set");
		return items[randomInt(items.length)]!;
	},
	nonce() {
		return createHash("sha256").update(String(process.hrtime.bigint()) + String(Math.random())).digest("hex").slice(0, 6);
	},
	now() {
		return new Date();
	},
};

export interface DrawOptions { bead?: string | null; actor: string; count?: number; picker?: Picker; pool?: StepbackPool }

/**
 * Draw `count` questions (default 3, clamped to 2..6) from that many DISTINCT kinds. The kind order and each question
 * are chosen by the picker, so two draws differ in at least one question with high probability, and a caller cannot
 * name the questions or the kinds.
 */
export function drawStepback(options: DrawOptions): StepbackDraw {
	const picker = options.picker ?? osPicker;
	const pool = options.pool ?? loadPool();
	const count = Math.max(2, Math.min(options.count ?? 3, STEPBACK_KINDS.length));
	const kinds = [...STEPBACK_KINDS];
	const chosen: StepbackKind[] = [];
	for (let i = 0; i < count; i++) {
		const index = kinds.indexOf(picker.pick(kinds));
		chosen.push(kinds.splice(index, 1)[0]!);
	}
	const at = picker.now().toISOString();
	return {
		schema: STEPBACK_SCHEMA,
		draw_id: `sb-${Math.floor(picker.now().getTime() / 1000)}-${picker.nonce()}`,
		pool_version: pool.pool_version,
		bead: options.bead ?? null,
		actor: options.actor,
		time: at,
		questions: chosen.map((kind) => ({ kind, text: picker.pick(pool.kinds[kind]) })),
	};
}

/** One checkable item. Each shape is resolved by the kit, never trusted from the answer text. */
export type StepbackEvidence =
	| { kind: "file"; path: string; line: number; sha: string }
	| { kind: "bead"; id: string }
	| { kind: "board"; id: string }
	| { kind: "command"; command: string; expect_rc?: number };

export interface StepbackAnswer { kind: StepbackKind; answer: string; evidence: StepbackEvidence[] }
export interface StepbackAnswersFile { answers: StepbackAnswer[]; plan_changed: { yes: boolean; note: string } }

export interface ResolvedEvidence { evidence: StepbackEvidence; ok: boolean; detail: string; output_sha256?: string }
export type Resolver = (evidence: StepbackEvidence) => ResolvedEvidence;

export interface StepbackReceipt {
	schema: typeof STEPBACK_SCHEMA;
	bead: string | null;
	actor: string;
	draw_id: string;
	pool_version: number;
	draw_time: string;
	time: string;
	plan_changed: { yes: boolean; note: string };
	answers: { kind: StepbackKind; answer_sha256: string; evidence: ResolvedEvidence[] }[];
}

export type AnswerResult =
	| { ok: true; receipt: StepbackReceipt }
	| { ok: false; code: typeof NO_EVIDENCE; missing: string[] };



export function parseAnswersFile(raw: string): StepbackAnswersFile {
	const doc = JSON.parse(raw) as StepbackAnswersFile;
	if (!Array.isArray(doc.answers) || doc.answers.length === 0) throw new Error("stepback answers: needs a non-empty answers array");
	if (typeof doc.plan_changed?.yes !== "boolean" || typeof doc.plan_changed?.note !== "string") throw new Error("stepback answers: needs plan_changed {yes, note}");
	return doc;
}

/**
 * Judge an answers file against its draw: every drawn kind must be answered, and every answer must carry at least one
 * evidence item that RESOLVES. Nothing textual counts on its own - "I checked it" is NO_EVIDENCE.
 */
export function judgeAnswers(
	draw: StepbackDraw,
	answers: StepbackAnswersFile,
	resolve: Resolver,
	now: () => Date = () => new Date(),
): AnswerResult {
	const missing: string[] = [];
	const byKind = new Map(answers.answers.map((answer) => [answer.kind, answer]));
	const judged: StepbackReceipt["answers"] = [];
	for (const question of draw.questions) {
		const answer = byKind.get(question.kind);
		if (!answer || !answer.answer.trim()) {
			missing.push(`${question.kind}: unanswered`);
			continue;
		}
		const resolved = answer.evidence.map(resolve);
		if (!resolved.some((item) => item.ok)) {
			missing.push(`${question.kind}: ${answer.evidence.length === 0 ? "no evidence item" : "no evidence item resolved"}`);
			continue;
		}
		judged.push({ kind: question.kind, answer_sha256: sha256Hex(answer.answer), evidence: resolved });
	}
	if (missing.length > 0) return { ok: false, code: NO_EVIDENCE, missing };
	return {
		ok: true,
		receipt: {
			schema: STEPBACK_SCHEMA,
			bead: draw.bead,
			actor: draw.actor,
			draw_id: draw.draw_id,
			pool_version: draw.pool_version,
			draw_time: draw.time,
			time: now().toISOString(),
			plan_changed: answers.plan_changed,
			answers: judged,
		},
	};
}

/**
 * The default resolver: a file:line must exist at the cited sha, a bead id must resolve in the tracker, a board id in
 * the Board, and a command is RUN with its rc and output digest recorded. Callers inject their own in tests.
 */
export function kitResolver(repo: string): Resolver {
	const run = (argv: string[]): { rc: number; out: string } => {
		const result = runSync(argv, { cwd: repo, deadline_s: 120, max_output_bytes: 16 * 1024 * 1024 });
		const text = new TextDecoder();
		return { rc: result.rc ?? 1, out: `${text.decode(result.stdout)}${text.decode(result.stderr)}` };
	};
	return (evidence) => {
		if (evidence.kind === "file") {
			const shown = run(["git", "-C", repo, "show", `${evidence.sha}:${evidence.path}`]);
			const lines = shown.out.split("\n").length;
			const ok = shown.rc === 0 && evidence.line >= 1 && evidence.line <= lines;
			return { evidence, ok, detail: ok ? `${evidence.path}:${evidence.line} exists at ${evidence.sha}` : `cannot resolve ${evidence.sha}:${evidence.path}:${evidence.line}` };
		}
		if (evidence.kind === "bead") {
			const shown = run(["br", "--db", join(repo, ".beads", "beads.db"), "--no-auto-import", "--no-auto-flush", "show", evidence.id, "--json"]);
			return { evidence, ok: shown.rc === 0, detail: shown.rc === 0 ? `bead ${evidence.id} resolves` : `bead ${evidence.id} does not resolve` };
		}
		if (evidence.kind === "board") {
			const shown = run(["vb", "read", evidence.id, "--json"]);
			return { evidence, ok: shown.rc === 0, detail: shown.rc === 0 ? `board message ${evidence.id} resolves` : `board message ${evidence.id} does not resolve` };
		}
		const ran = run(["bash", "-lc", evidence.command]);
		const want = evidence.expect_rc ?? 0;
		return {
			evidence,
			ok: ran.rc === want,
			detail: `${evidence.command} -> rc ${ran.rc}${ran.rc === want ? "" : ` (wanted ${want})`}`,
			output_sha256: sha256Hex(ran.out),
		};
	};
}

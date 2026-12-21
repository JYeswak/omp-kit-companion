import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { ArtifactError, readLocalArtifact, strictJsonl } from "./kitlib/artifact.ts";
import { appendJsonl } from "./kitlib/jsonl.ts";
import { privateLock } from "./kitlib/lock.ts";
import { runSync } from "./kitlib/run.ts";
import type { LessonAppliesTo } from "./lessons.ts";
import { isRecord } from "./type-guards.ts";

export const LEARNING_ROWS_RELATIVE_PATH = ".omp/lessons.learnloop.local.jsonl";
export const LEARNING_ROW_SCHEMA = "omp-kit.learning-row/v1";

export type LearningKind = "loss" | "win" | "hindsight";
export interface LearningRowCandidate {
	kind: LearningKind;
	class: string;
	what: string;
	evidence: string;
	occurrence: string;
	multiplier?: number;
	applies_to?: LessonAppliesTo;
}
export interface LearningRow extends Required<LearningRowCandidate> {
	schema: typeof LEARNING_ROW_SCHEMA;
	id: string;
}

type ReadCode = "LESSONS_LEARNING_ROW_INVALID" | "LESSONS_LEARNING_SOURCE_UNAVAILABLE";
export type LearningRowErrorCode = ReadCode | "LESSONS_LEARNING_OCCURRENCE_CONFLICT" | "LESSONS_LEARNING_LOCAL_ONLY";
interface LearningRowIssue {
	code: ReadCode;
	reason: string;
	line?: number;
}
export type LearningRowsRead = { path: string } & (
	| { status: "OK" | "MISSING"; rows: LearningRow[]; issue?: never }
	| { status: "INVALID" | "UNAVAILABLE"; rows: []; issue: LearningRowIssue }
);
export interface LearningRowsAppend {
	added: number;
	duplicate: number;
	rows: LearningRow[];
}

export class LearningRowError extends Error {
	constructor(readonly code: LearningRowErrorCode, reason: string, readonly line?: number) {
		super(`${code}${line === undefined ? "" : ` at row ${line}`}: ${reason}`);
		this.name = "LearningRowError";
	}
}

const MAX_STORE_BYTES = 4 * 1024 * 1024;
const MAX_ROWS = 4096;
const MAX_ROW_BYTES = 16 * 1024;
const MAX_EXCLUDE_BYTES = 1024 * 1024;
const IO_DEADLINE_S = 5;
const EXCLUDE_PATTERN = `/${LEARNING_ROWS_RELATIVE_PATH}`;
const ROW_FIELDS = 9;

function isText(value: unknown, maxBytes: number): value is string {
	if (typeof value !== "string" || value.length > maxBytes || !value.trim() || Buffer.byteLength(value) > maxBytes) return false;
	for (const char of value) {
		const code = char.charCodeAt(0);
		if (code < 32 || (code >= 127 && code <= 159) || code === 0x2028 || code === 0x2029
			|| (char.length === 1 && code >= 0xd800 && code <= 0xdfff)) return false;
	}
	return true;
}

/** Same lesson record namespace as lessonRecordId, with a distinct versioned tuple. */
export function prepareLearningRow(input: LearningRowCandidate): LearningRow {
	return checkedRow(input);
}

function checkedRow(input: unknown, stored = false): LearningRow {
	if (!isRecord(input)) throw new LearningRowError("LESSONS_LEARNING_ROW_INVALID", "expected a row object");
	const { kind, class: lessonClass, what, evidence, occurrence } = input;
	const multiplier = !stored && input.multiplier === undefined ? 1 : input.multiplier;
	const scope = !stored && input.applies_to === undefined ? "repo" : input.applies_to;
	if (kind !== "loss" && kind !== "win" && kind !== "hindsight")
		throw new LearningRowError("LESSONS_LEARNING_ROW_INVALID", "kind must be loss, win or hindsight");
	if (scope !== "repo" && scope !== "fleet")
		throw new LearningRowError("LESSONS_LEARNING_ROW_INVALID", "applies_to must be repo or fleet");
	if (!isText(lessonClass, 128) || !isText(what, 4096) || !isText(evidence, 2048) || !isText(occurrence, 1024))
		throw new LearningRowError("LESSONS_LEARNING_ROW_INVALID", "class, what, evidence and occurrence must be bounded nonblank single-line text");
	if (typeof multiplier !== "number" || (kind === "hindsight"
		? multiplier < 1 || multiplier > 100 || !Number.isInteger(multiplier * 4)
		: multiplier !== 1))
		throw new LearningRowError("LESSONS_LEARNING_ROW_INVALID", "loss and win require multiplier 1; hindsight requires 1–100 in quarter increments");
	const tuple = [LEARNING_ROW_SCHEMA, scope, kind, lessonClass, occurrence, what, evidence, multiplier];
	const id = "lesson_" + createHash("sha256").update(JSON.stringify(tuple)).digest("hex");
	if (stored && (input.schema !== LEARNING_ROW_SCHEMA || input.id !== id || Object.keys(input).length !== ROW_FIELDS))
		throw new LearningRowError("LESSONS_LEARNING_ROW_INVALID", "row fields, schema or identity do not match learning-row/v1");
	return { schema: LEARNING_ROW_SCHEMA, id, kind, class: lessonClass, what, evidence, occurrence, multiplier, applies_to: scope };
}

// A verify event can produce a WIN and a HINDSIGHT; within each kind the event has one immutable row.
function occurrenceKey(row: LearningRow): string {
	return `${row.kind}:${row.occurrence}`;
}

function statIfPresent(path: string) {
	return lstatSync(path, { throwIfNoEntry: false });
}

function safeStoreDirectory(root: string, dir: string): boolean {
	if (!lstatSync(root).isDirectory() || realpathSync(root) !== root)
		throw new LearningRowError("LESSONS_LEARNING_SOURCE_UNAVAILABLE", "project root is not a physical directory");
	const found = statIfPresent(dir);
	if (found && !found.isDirectory())
		throw new LearningRowError("LESSONS_LEARNING_SOURCE_UNAVAILABLE", "project .omp is not a physical directory");
	return found !== undefined;
}

function refused(path: string, status: "INVALID" | "UNAVAILABLE", reason: string, line?: number): LearningRowsRead {
	const code = status === "INVALID" ? "LESSONS_LEARNING_ROW_INVALID" : "LESSONS_LEARNING_SOURCE_UNAVAILABLE";
	return { status, path, rows: [], issue: { code, reason, ...(line === undefined ? {} : { line }) } };
}

function readStore(root: string, path: string): { result: LearningRowsRead; size: number } {
	try {
		if (!safeStoreDirectory(root, dirname(path)) || !statIfPresent(path))
			return { result: { status: "MISSING", path, rows: [] }, size: 0 };
		const file = readLocalArtifact(path, { allowedRoot: root, maxBytes: MAX_STORE_BYTES });
		const decoded = strictJsonl(file.bytes, { path, maxRows: MAX_ROWS, maxRowBytes: MAX_ROW_BYTES, maxDepth: 1 });
		const firstError = decoded.errors[0];
		if (firstError) return { result: refused(path, "INVALID", firstError.reason, firstError.line), size: 0 };
		const seen = new Set<string>();
		const rows: LearningRow[] = [];
		for (const { value, line } of decoded.rows) {
			try {
				const row = checkedRow(value, true);
				const key = occurrenceKey(row);
				if (seen.has(key)) return { result: refused(path, "INVALID", "duplicate stored occurrence", line), size: 0 };
				seen.add(key);
				rows.push(row);
			} catch (error) {
				if (!(error instanceof LearningRowError)) throw error;
				return { result: refused(path, "INVALID", error.message, line), size: 0 };
			}
		}
		return { result: { status: "OK", path, rows }, size: file.size };
	} catch (error) {
		if (error instanceof ArtifactError && (error.code === "EMPTY" || error.code === "TOO_LARGE" || error.code === "CORRUPT"))
			return { result: refused(path, "INVALID", error.code), size: 0 };
		return { result: refused(path, "UNAVAILABLE", "cannot safely read the project learning store"), size: 0 };
	}
}

/** Invalid or unavailable stores never expose a partial set of rows. No files are created on read. */
export function readLearningRows(repoRoot: string): LearningRowsRead {
	const root = resolve(repoRoot);
	return readStore(root, join(root, LEARNING_ROWS_RELATIVE_PATH)).result;
}

async function ensureGitLocalExclude(root: string): Promise<void> {
	const git = statIfPresent(join(root, ".git"));
	if (!git) return;
	if (!git.isFile() && !git.isDirectory()) throw new Error("unsafe .git path");
	const gitOptions = {
		cwd: root, env: { PATH: process.env.PATH ?? "", LC_ALL: "C" },
		deadline_s: IO_DEADLINE_S, max_output_bytes: 8192,
	};
	const tracked = runSync(["git", "ls-files", "-z", "--", LEARNING_ROWS_RELATIVE_PATH], gitOptions);
	if (tracked.rc !== 0) throw new Error("cannot inspect the Git index");
	if (tracked.stdout.length !== 0)
		throw new LearningRowError("LESSONS_LEARNING_SOURCE_UNAVAILABLE", "the learning store is tracked by Git; untrack it before appending");
	const location = runSync(["git", "rev-parse", "--path-format=absolute", "--git-path", "info/exclude"], gitOptions);
	const exclude = new TextDecoder().decode(location.stdout).trimEnd();
	if (location.rc !== 0 || !isAbsolute(exclude) || exclude.includes("\n")) throw new Error("cannot find Git's local exclude file");
	const info = dirname(exclude);
	const gitDir = dirname(info);
	if (realpathSync(gitDir) !== gitDir) throw new Error("unsafe Git directory");
	const lock = await privateLock({ namespace: "lessons-learning-exclude", path: exclude }, { deadline_s: IO_DEADLINE_S });
	try {
		if (!statIfPresent(info)) mkdirSync(info, { mode: 0o755 });
		if (!lstatSync(info).isDirectory()) throw new Error("unsafe Git info directory");
		let text = "";
		if (statIfPresent(exclude)) {
			try {
				text = new TextDecoder("utf-8", { fatal: true }).decode(readLocalArtifact(exclude, {
					allowedRoot: gitDir, maxBytes: MAX_EXCLUDE_BYTES,
				}).bytes);
			} catch (error) {
				if (!(error instanceof ArtifactError && error.code === "EMPTY")) throw error;
			}
		}
		if (!text.split("\n").includes(EXCLUDE_PATTERN)) {
			const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK;
			const fd = openSync(exclude, flags, 0o644);
			try {
				const opened = fstatSync(fd);
				if (!opened.isFile() || opened.nlink !== 1) throw new Error("unsafe Git exclude file");
				const prefix = text && !text.endsWith("\n") ? "\n" : "";
				writeFileSync(fd, `${prefix}${EXCLUDE_PATTERN}\n`);
			} finally { closeSync(fd); }
		}
		const ignored = runSync(["git", "check-ignore", "-q", "--", LEARNING_ROWS_RELATIVE_PATH], gitOptions);
		if (ignored.rc !== 0)
			throw new LearningRowError("LESSONS_LEARNING_SOURCE_UNAVAILABLE", "Git does not ignore the learning store; check ignore rules before appending");
	} finally { lock.release(); }
}

/** Validate before any write; hold the private store lock across lookup and the JSONL appends. */
export async function appendLearningRows(
	repoRoot: string,
	candidates: readonly LearningRowCandidate[],
	options: { commit?: boolean } = {},
): Promise<LearningRowsAppend> {
	if (options.commit) throw new LearningRowError("LESSONS_LEARNING_LOCAL_ONLY", "learning rows stay project-local; remove --commit to record them");
	if (candidates.length > MAX_ROWS) throw new LearningRowError("LESSONS_LEARNING_ROW_INVALID", "too many candidates in one batch");
	const rows = Array.from(candidates, prepareLearningRow);
	const root = resolve(repoRoot);
	const path = join(root, LEARNING_ROWS_RELATIVE_PATH);
	const dir = dirname(path);
	try {
		safeStoreDirectory(root, dir);
		const lock = await privateLock({ namespace: "lessons-learning", path }, { deadline_s: IO_DEADLINE_S });
		try {
			const { result, size } = readStore(root, path);
			if (result.issue) throw new LearningRowError(result.issue.code, result.issue.reason, result.issue.line);
			const seen = new Map(result.rows.map(row => [occurrenceKey(row), row.id]));
			const pending: LearningRow[] = [];
			let nextSize = size;
			for (const row of rows) {
				const key = occurrenceKey(row);
				const existing = seen.get(key);
				if (existing === row.id) continue;
				if (existing !== undefined)
					throw new LearningRowError("LESSONS_LEARNING_OCCURRENCE_CONFLICT", "the occurrence already has a different row; use the original row or a distinct occurrence");
				const lineBytes = Buffer.byteLength(JSON.stringify(row)) + 1;
				nextSize += lineBytes;
				if (lineBytes > MAX_ROW_BYTES || nextSize > MAX_STORE_BYTES || seen.size === MAX_ROWS)
					throw new LearningRowError("LESSONS_LEARNING_ROW_INVALID", "the append would exceed learning store bounds");
				seen.set(key, row.id);
				pending.push(row);
			}
			if (pending.length > 0) {
				await ensureGitLocalExclude(root);
				if (!safeStoreDirectory(root, dir)) mkdirSync(dir, { mode: 0o700 });
				for (const row of pending) await appendJsonl(path, () => row, { deadline_s: IO_DEADLINE_S, enforceMode: true, durable: true });
			}
			return { added: pending.length, duplicate: rows.length - pending.length, rows };
		} finally { lock.release(); }
	} catch (error) {
		if (error instanceof LearningRowError) throw error;
		throw new LearningRowError("LESSONS_LEARNING_SOURCE_UNAVAILABLE", "cannot safely append to the project learning store; check the project path, permissions and Git local exclude");
	}
}

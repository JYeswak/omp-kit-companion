/**
 * REPOWRITER1 (ompkit-h3pto.19): who wrote the untracked, non-ignored files sitting directly in a managed repo root.
 *
 * Two exports, one contract:
 *
 * - `literalRepoRedirects(command, cwd)`: the physical absolute paths a native Bash command positively redirects
 *   output into. Only a single simple command, or exactly `cd <literal> && <simple command>`, is read; anything
 *   else (pipes, lists, subshells, substitutions, nested shells, expansions, a CWD or `cd` target that does not
 *   exist now) yields `[]`, never a guess. One unresolvable redirect target empties the whole answer, so a partial
 *   list can never make a different call look like the unique writer.
 * - `repoRootWriteCensus(repos, home)`: lists each repo root's untracked, non-ignored, direct-root files (Git NUL
 *   output; only `lstat` metadata, never file bytes, never an opened symlink) and attributes each to a native OMP
 *   session when exactly one successful native Bash call redirected into that exact physical path and its
 *   timestamps bracket the file's mtime. `MATCHED` means one observed successful redirect, not proof of an
 *   exclusive writer or creator. An overlapping incomplete or unsuccessful redirect is also a rival. Everything
 *   else (no call, two calls, a symlink, a gap in the evidence) is
 *   `UNKNOWN`, with `session` and `call` null.
 *
 * Returned `path` is the repo-relative file name; `repo` is the string the caller passed. `partial` is true when any
 * repo, listing, session directory, session line or budget left evidence unread; `MATCHED` is then withheld from
 * every file whose mtime falls inside an unread window.
 *
 * Evidence read, per the native session journal (`<root>/<project>/<ts>_<id>.jsonl` and one level of nested
 * `<ts>_<id>/<agent>.jsonl`): the `{type:"session",id,cwd}` header; assistant `toolCall` entries named `bash`
 * (`arguments.command`, optional `arguments.cwd`); optional `tool_execution_start` records (`startedAt`); and
 * `toolResult` entries (`isError:false` only). A `date-cwd-reminder` naming a different CWD than the header marks
 * the session CWD stale, and calls made under it are not attributed. No command or file content is ever returned.
 *
 * Limits are fixed module constants (no environment switches). Files are located by timestamp binary search and
 * streamed forward; a session line longer than `lineBytes` is skipped and its time window becomes a gap.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync, statSync, type Dirent } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { executedShellCommands, type ShellWord } from "./fleet-guard/git.ts";
import { defaultOwnerSessionsRoots } from "./skill-mine-owner.ts";
import { runSync } from "./kitlib/run.ts";

export interface RepoRootWriteFile {
	repo: string;
	path: string;
	status: "MATCHED" | "UNKNOWN";
	session: string | null;
	call: string | null;
}

export interface RepoRootWriteCensus {
	files: RepoRootWriteFile[];
	partial: boolean;
}

export const REPO_WRITER_LIMITS = {
	/** Per repo: `git ls-files` wall time. */
	gitTimeoutMs: 3_000,
	gitMaxBuffer: 4 << 20,
	/** Per repo: listing plus `lstat` of every entry. */
	repoMs: 4_000,
	entriesPerRepo: 512,
	/** Whole census, listing and session scan together. */
	batchMs: 20_000,
	/** Session journals scanned per census; the oldest beyond this become gaps. */
	sessionFiles: 400,
	bytesPerFile: 64 << 20,
	bytesTotal: 256 << 20,
	/** A session journal line larger than this is skipped (tool-result blob). */
	lineBytes: 16 << 20,
	commandChars: 256 << 10,
} as const;

/** File-system and clock slack around a call's [start, end]. */
const SKEW_MS = 2_000;
/** Bash `timeout` clamps at 3600 s: a call can start this long before its result. */
const MAX_CALL_MS = 3_600_000;
const CHUNK_BYTES = 1 << 20;
const PROBE_BYTES = 16 << 10;
const PROBE_REACH_BYTES = 20 << 20;
const SEARCH_STOP_BYTES = 256 << 10;
const HEADER_BYTES = 128 << 10;
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
// The native provider joins a call id and a function-call id with a pipe.
const EVIDENCE_ID = /^[a-zA-Z0-9_.:|-]{1,160}$/;

// ---------------------------------------------------------------------------------------------------------------
// literalRepoRedirects
// ---------------------------------------------------------------------------------------------------------------

function isBlank(ch: string): boolean {
	return ch === " " || ch === "\t" || ch === "\r";
}

/**
 * Simple-command segments (1, or 2 around exactly one top-level `&&`) when the text uses nothing but quoting,
 * redirections, here-documents and that one `&&`; undefined for every other shape (`;`, `|`, `||`, background `&`,
 * subshells, groups, substitutions, brace expansion, line continuations, multi-line scripts, unterminated text).
 */
function segmentCount(text: string): number | undefined {
	let segments = 1;
	let index = 0;
	let wordStart = true;
	while (index < text.length) {
		const ch = text[index]!;
		const next = text[index + 1];
		if (ch === "\\") {
			if (next === undefined || next === "\n") return undefined;
			index += 2;
			wordStart = false;
			continue;
		}
		if (ch === "'") {
			const close = text.indexOf("'", index + 1);
			if (close < 0) return undefined;
			index = close + 1;
			wordStart = false;
			continue;
		}
		if (ch === "\"") {
			let close = index + 1;
			for (; close < text.length; close++) {
				const inner = text[close]!;
				if (inner === "\\") { close++; continue; }
				if (inner === "`" || (inner === "$" && text[close + 1] === "(")) return undefined;
				if (inner === "\"") break;
			}
			if (close >= text.length) return undefined;
			index = close + 1;
			wordStart = false;
			continue;
		}
		if (ch === "`" || ch === ";" || ch === "(" || ch === ")" || ch === "{" || ch === "}") return undefined;
		if (ch === "$" && (next === "(" || next === "'")) return undefined;
		if (ch === "#" && wordStart) {
			const end = text.indexOf("\n", index);
			if (end < 0) return segments;
			index = end;
			continue;
		}
		if (ch === "&") {
			if (next === "&") {
				if (++segments > 2) return undefined;
				index += 2;
				wordStart = true;
				continue;
			}
			// `&>`, `&>>`, `>&`, `<&`, `2>&1` are redirections; a lone `&` backgrounds.
			if (next !== ">" && text[index - 1] !== ">" && text[index - 1] !== "<") return undefined;
			index++;
			continue;
		}
		if (ch === "|") {
			if (text[index - 1] !== ">") return undefined;
			index++;
			continue;
		}
		if (ch === "<" && next === "<" && text[index + 2] !== "<") {
			const doc = hereDocumentEnd(text, index);
			if (doc === undefined) return undefined;
			index = doc;
			wordStart = false;
			continue;
		}
		if (ch === "\n") {
			let after = index + 1;
			while (after < text.length && (isBlank(text[after]!) || text[after] === "\n")) after++;
			return after >= text.length ? segments : undefined;
		}
		wordStart = isBlank(ch) || ch === ">" || ch === "<";
		index++;
	}
	return segments;
}

/**
 * Index after the here-document that starts at `<<` (`start`), delimiter and body included. The body must be the
 * rest of the text after the operator's line; a second here-document or any text after the terminator line is
 * handled by the caller continuing from the returned index. Undefined when the delimiter or terminator is missing.
 */
function hereDocumentEnd(text: string, start: number): number | undefined {
	let cursor = start + 2;
	const strip = text[cursor] === "-";
	if (strip) cursor++;
	while (cursor < text.length && isBlank(text[cursor]!)) cursor++;
	let delimiter = "";
	const quote = text[cursor];
	if (quote === "'" || quote === "\"") {
		const close = text.indexOf(quote, cursor + 1);
		if (close < 0) return undefined;
		delimiter = text.slice(cursor + 1, close);
		cursor = close + 1;
	} else {
		const from = cursor;
		while (cursor < text.length && !isBlank(text[cursor]!) && !"\n;&|<>()".includes(text[cursor]!)) cursor++;
		delimiter = text.slice(from, cursor);
	}
	if (delimiter === "") return undefined;
	// The operator line must end here: only blanks up to the newline that opens the body.
	const lineEnd = text.indexOf("\n", cursor);
	if (lineEnd < 0) return undefined;
	if (text.slice(cursor, lineEnd).trim() !== "") return undefined;
	let lineStart = lineEnd + 1;
	for (;;) {
		if (lineStart > text.length) return undefined;
		const end = text.indexOf("\n", lineStart);
		let line = text.slice(lineStart, end < 0 ? text.length : end);
		if (strip) while (line.startsWith("\t")) line = line.slice(1);
		if (line === delimiter) return end < 0 ? text.length : end;
		if (end < 0) return undefined;
		lineStart = end + 1;
	}
}

function physicalDirectory(path: string): string | undefined {
	try {
		const real = realpathSync.native(path);
		return statSync(real).isDirectory() ? real : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Physical absolute path of one redirect target. null: ambiguous (computed word, `..`/`.`/trailing-slash leaf, a
 * missing parent, a dangling or directory target); undefined: not a file (`/dev/...`), ignored.
 */
function physicalTarget(base: string, word: ShellWord): string | null | undefined {
	const text = word.text;
	if (word.expanded || text === "" || text.includes("\0")) return null;
	if (text.startsWith("/dev/")) return undefined;
	if (text.endsWith("/")) return null;
	const slash = text.lastIndexOf("/");
	const leaf = slash < 0 ? text : text.slice(slash + 1);
	if (leaf === "" || leaf === "." || leaf === "..") return null;
	const parentText = slash < 0 ? "" : text.slice(0, slash + 1);
	const parent = physicalDirectory(isAbsolute(text) ? parentText : `${base}/${parentText}`);
	if (parent === undefined) return null;
	const target = parent === "/" ? `/${leaf}` : `${parent}/${leaf}`;
	let stat;
	try {
		stat = lstatSync(target);
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? target : null;
	}
	if (stat.isDirectory()) return null;
	if (!stat.isSymbolicLink()) return target;
	try {
		return realpathSync.native(target);
	} catch {
		return null;
	}
}

export function literalRepoRedirects(command: string, cwd: string): string[] {
	if (typeof command !== "string" || typeof cwd !== "string") return [];
	if (command === "" || command.length > REPO_WRITER_LIMITS.commandChars || !isAbsolute(cwd)) return [];
	const segments = segmentCount(command);
	if (segments === undefined) return [];
	const inspection = executedShellCommands(command);
	if ("refusal" in inspection || inspection.commands.length !== segments) return [];
	let base = physicalDirectory(cwd);
	if (base === undefined) return [];
	const found: string[] = [];
	for (let at = 0; at < segments; at++) {
		for (const write of inspection.writes) {
			if (write.at !== at) continue;
			const target = physicalTarget(base, write.target);
			if (target === null) return [];
			if (target !== undefined && !found.includes(target)) found.push(target);
		}
		if (segments === 2 && at === 0) {
			const argv = inspection.commands[0]!.argv;
			if (argv.length !== 2 || argv[0]!.text !== "cd") return [];
			const operand = argv[1]!;
			if (operand.expanded || operand.text === "" || operand.text.startsWith("-")) return [];
			base = physicalDirectory(isAbsolute(operand.text) ? operand.text : `${base}/${operand.text}`);
			if (base === undefined) return [];
		}
	}
	// Writes attached past the last command would belong to a redirect-only segment, which the count rules out.
	return inspection.writes.some((write) => write.at >= segments) ? [] : found;
}

// ---------------------------------------------------------------------------------------------------------------
// Session journals
// ---------------------------------------------------------------------------------------------------------------

interface Budget {
	deadline: number;
	bytes: number;
	/** Time ranges (ms) whose session evidence was not fully read. */
	gaps: [number, number][];
	incomplete: boolean;
}

interface SessionFile { path: string; mtime: number; start: number | undefined }

interface SessionCall {
	session: string;
	call: string;
	cwd: string;
	command: string;
	start: number;
	end: number;
	successful: boolean;
}

function gap(budget: Budget, from: number, to: number): void {
	budget.incomplete = true;
	budget.gaps.push([from, to]);
}

function isoMs(value: unknown): number | undefined {
	if (typeof value !== "string") return undefined;
	const ms = Date.parse(value);
	return Number.isNaN(ms) ? undefined : ms;
}

/** `2026-12-07T05-03-30-286Z_<id>…` → epoch ms. */
function nameStart(name: string): number | undefined {
	if (name.length < 24 || name[10] !== "T" || name[23] !== "Z") return undefined;
	return isoMs(`${name.slice(0, 10)}T${name.slice(11, 13)}:${name.slice(14, 16)}:${name.slice(17, 19)}.${name.slice(20, 23)}Z`);
}

function realDirectory(path: string): boolean {
	try {
		return lstatSync(path).isDirectory();
	} catch {
		return false;
	}
}

function sessionRoots(home: string): string[] {
	const roots = new Set(defaultOwnerSessionsRoots(home));
	const omp = join(home, ".omp");
	const agent = join(omp, "agent");
	const sessions = join(agent, "sessions");
	if (realDirectory(omp) && realDirectory(agent) && realDirectory(sessions)) roots.add(sessions);
	return [...roots].sort();
}

function listDirectory(path: string): Dirent[] | undefined {
	try {
		return readdirSync(path, { withFileTypes: true });
	} catch {
		return undefined;
	}
}

function enumerateSessionFiles(home: string, lo: number, hi: number, budget: Budget): SessionFile[] {
	const found: SessionFile[] = [];
	const consider = (path: string, start: number | undefined): void => {
		if (start !== undefined && start > hi) return;
		try {
			const stat = lstatSync(path);
			if (stat.isFile() && stat.size > 0 && stat.mtimeMs >= lo) found.push({ path, mtime: stat.mtimeMs, start });
		} catch {
			gap(budget, start ?? lo, hi);
		}
	};
	const mtimeBefore = (path: string): boolean => {
		try {
			const stat = lstatSync(path);
			return stat.isFile() && stat.mtimeMs < lo;
		} catch {
			return false;
		}
	};
	for (const root of sessionRoots(home)) {
		const projects = listDirectory(root);
		if (projects === undefined) { gap(budget, lo, hi); continue; }
		for (const project of projects) {
			if (!project.isDirectory()) continue;
			if (Date.now() > budget.deadline) { gap(budget, lo, hi); return found; }
			const projectPath = join(root, project.name);
			const entries = listDirectory(projectPath);
			if (entries === undefined) { gap(budget, lo, hi); continue; }
			const files = new Set<string>();
			for (const entry of entries) if (entry.isFile() && entry.name.endsWith(".jsonl")) files.add(entry.name);
			for (const entry of entries) {
				if (entry.isFile() && entry.name.endsWith(".jsonl")) {
					consider(join(projectPath, entry.name), nameStart(entry.name));
				} else if (entry.isDirectory()) {
					const start = nameStart(entry.name);
					if (start === undefined || start > hi) continue;
					// A subagent finishes before its parent journal records the result, so a parent journal last
					// written before the window rules the nested ones out without listing them.
					const parent = `${entry.name}.jsonl`;
					if (files.has(parent) && mtimeBefore(join(projectPath, parent))) continue;
					const nested = listDirectory(join(projectPath, entry.name));
					if (nested === undefined) { gap(budget, start, hi); continue; }
					for (const child of nested) {
						if (child.isFile() && child.name.endsWith(".jsonl") && child.name !== "changes.jsonl") {
							consider(join(projectPath, entry.name, child.name), start);
						}
					}
				}
			}
		}
	}
	return found;
}

function readAt(fd: number, buffer: Buffer, length: number, position: number): number {
	let total = 0;
	while (total < length) {
		const count = readSync(fd, buffer, total, length - total, position + total);
		if (count <= 0) break;
		total += count;
	}
	return total;
}

const N_TIMESTAMP = Buffer.from("\"timestamp\":\"");
const N_MESSAGE = Buffer.from("{\"type\":\"message\"");
const N_CUSTOM = Buffer.from("{\"type\":\"custom\"");
const N_SESSION = Buffer.from("{\"type\":\"session\"");
const N_ASSISTANT = Buffer.from("\"role\":\"assistant\"");
const N_TOOL_CALL = Buffer.from("\"type\":\"toolCall\"");
const N_NAME_BASH = Buffer.from("\"name\":\"bash\"");
const N_TOOL_RESULT = Buffer.from("\"role\":\"toolResult\"");
const N_RESULT_BASH = Buffer.from("\"toolName\":\"bash\"");
const N_EXEC_START = Buffer.from("\"customType\":\"tool_execution_start\"");
const N_REMINDER = Buffer.from("\"customType\":\"date-cwd-reminder\"");
const REMINDER_CWD = "current working directory: '";

function startsWith(buffer: Buffer, needle: Buffer): boolean {
	return buffer.length >= needle.length && buffer.compare(needle, 0, needle.length, 0, needle.length) === 0;
}

/** Entry timestamp from a line prefix (`"timestamp":"<24 chars>"` within the first KiB), when present. */
function prefixTimestamp(buffer: Buffer, from: number, to: number): number | undefined {
	const limit = Math.min(to, from + 1024);
	const at = buffer.indexOf(N_TIMESTAMP, from);
	if (at < 0 || at >= limit || at + N_TIMESTAMP.length + 24 > to) return undefined;
	return isoMs(buffer.toString("latin1", at + N_TIMESTAMP.length, at + N_TIMESTAMP.length + 24));
}

interface Probe { at: number; ts: number | undefined }

/** First line starting at or after `offset` (a line start itself when offset is 0) and its entry timestamp. */
function probeLine(fd: number, size: number, offset: number, budget: Budget): Probe {
	const buffer = Buffer.allocUnsafe(PROBE_BYTES);
	let start = 0;
	if (offset > 0) {
		// A line can be far longer than one probe block (tool results): walk to its end, within a bounded reach.
		let at = offset;
		start = -1;
		while (at < size && at - offset < PROBE_REACH_BYTES && budget.bytes > 0) {
			const count = readAt(fd, buffer, Math.min(PROBE_BYTES, size - at), at);
			budget.bytes -= count;
			const newline = count > 0 ? buffer.subarray(0, count).indexOf(0x0a) : -1;
			if (newline >= 0) { start = at + newline + 1; break; }
			if (count <= 0) break;
			at += count;
		}
		if (start < 0 || start >= size) return { at: offset, ts: undefined };
	}
	const count = readAt(fd, buffer, Math.min(PROBE_BYTES, size - start), start);
	budget.bytes -= count;
	let index = 0;
	for (let lines = 0; lines < 4 && index < count; lines++) {
		const end = buffer.subarray(0, count).indexOf(0x0a, index);
		const stop = end < 0 ? count : end;
		const ts = prefixTimestamp(buffer.subarray(0, stop), index, stop);
		if (ts !== undefined) return { at: start + index, ts };
		if (end < 0) break;
		index = end + 1;
	}
	return { at: start + index, ts: undefined };
}

/** Line-start offset from which scanning for timestamps >= `target` is safe (every line before it is earlier). */
function searchStart(fd: number, size: number, target: number, budget: Budget): number {
	let lo = 0;
	let hi = size;
	while (hi - lo > SEARCH_STOP_BYTES && budget.bytes > 0) {
		const mid = lo + Math.floor((hi - lo) / 2);
		const probe = probeLine(fd, size, mid, budget);
		if (probe.ts !== undefined && probe.ts < target && probe.at > lo && probe.at < hi) lo = probe.at;
		else hi = mid;
	}
	return lo;
}

interface Header { id: string; cwd: string }

function readHeader(fd: number, size: number, budget: Budget): Header | undefined {
	const buffer = Buffer.allocUnsafe(Math.min(HEADER_BYTES, size));
	const count = readAt(fd, buffer, buffer.length, 0);
	budget.bytes -= count;
	let index = 0;
	for (let lines = 0; lines < 8 && index < count; lines++) {
		const end = buffer.subarray(0, count).indexOf(0x0a, index);
		if (end < 0) return undefined;
		const line = buffer.subarray(index, end);
		if (startsWith(line, N_SESSION)) {
			try {
				const record = JSON.parse(line.toString("utf8")) as Record<string, unknown>;
				if (typeof record.id === "string" && EVIDENCE_ID.test(record.id) && typeof record.cwd === "string" && isAbsolute(record.cwd)) {
					return { id: record.id, cwd: record.cwd };
				}
			} catch {
				return undefined;
			}
			return undefined;
		}
		index = end + 1;
	}
	return undefined;
}

function sameDirectory(a: string, b: string): boolean {
	if (a === b) return true;
	try {
		return realpathSync.native(a) === realpathSync.native(b);
	} catch {
		return false;
	}
}

interface Pending { command: string; cwd: string; cwdFresh: boolean; assistant: number | undefined; done: boolean }

function parseLine(line: Buffer): Record<string, any> | undefined {
	try {
		const value = JSON.parse(line.toString("utf8"));
		return value !== null && typeof value === "object" ? value : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Possible Bash writers for the observation window, including calls that may have opened a redirect without
 * succeeding or returning a terminal result. Unread portions are recorded as budget gaps.
 */
function scanSession(file: SessionFile, lo: number, hi: number, budget: Budget): SessionCall[] | undefined {
	let fd: number;
	try {
		if (!lstatSync(file.path).isFile()) return undefined;
		fd = openSync(file.path, OPEN_FLAGS);
	} catch {
		gap(budget, file.start ?? lo, file.mtime);
		return undefined;
	}
	try {
		const size = fstatSync(fd).size;
		const header = readHeader(fd, size, budget);
		if (header === undefined) return undefined;
		const pending = new Map<string, Pending>();
		const starts = new Map<string, number>();
		const results = new Map<string, { ok: boolean; terminal: boolean; end: number | undefined }>();
		let reminder: string | undefined;
		let open = 0;
		let lastTs: number | undefined;
		let fileBytes = 0;
		let complete = true;
		let pos = searchStart(fd, size, lo, budget);
		let carry: Buffer = Buffer.alloc(0);
		let skipping = false;
		const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
		const handle = (line: Buffer): boolean => {
			if (line.length < 16 || line[0] !== 0x7b) return false;
			const isMessage = startsWith(line, N_MESSAGE);
			const isCustom = !isMessage && startsWith(line, N_CUSTOM);
			if (!isMessage && !isCustom) return false;
			if (isMessage) {
				const ts = prefixTimestamp(line, 0, line.length);
				if (ts !== undefined) {
					lastTs = ts;
					if (ts > hi && (open === 0 || ts > hi + MAX_CALL_MS)) return true;
				}
			}
			if (isCustom) {
				if (line.indexOf(N_REMINDER) >= 0) {
					const record = parseLine(line);
					const text = typeof record?.data?.reminder === "string" ? record.data.reminder as string : "";
					const at = text.indexOf(REMINDER_CWD);
					if (at >= 0) {
						const end = text.indexOf("'", at + REMINDER_CWD.length);
						if (end > at) reminder = text.slice(at + REMINDER_CWD.length, end);
					}
				} else if (line.indexOf(N_EXEC_START) >= 0 && line.indexOf(N_RESULT_BASH) >= 0) {
					const data = parseLine(line)?.data;
					const started = isoMs(data?.startedAt);
					if (typeof data?.toolCallId === "string" && started !== undefined) starts.set(data.toolCallId, started);
				}
				return false;
			}
			if (line.indexOf(N_ASSISTANT) >= 0 && line.indexOf(N_TOOL_CALL) >= 0 && line.indexOf(N_NAME_BASH) >= 0) {
				const record = parseLine(line);
				const assistant = isoMs(record?.timestamp);
				if (assistant !== undefined && assistant > hi + SKEW_MS) return false;
				const content = record?.message?.content;
				if (!Array.isArray(content)) return false;
				for (const item of content) {
					if (item?.type !== "toolCall" || item.name !== "bash" || typeof item.id !== "string" || !EVIDENCE_ID.test(item.id)) continue;
					const command = item.arguments?.command;
					if (typeof command !== "string" || !command.includes(">")) continue;
					const argCwd = item.arguments?.cwd;
					const cwd = typeof argCwd === "string" && argCwd !== "" ? resolve(header.cwd, argCwd) : header.cwd;
					if (pending.size >= 50_000 || pending.has(item.id)) { complete = false; continue; }
					pending.set(item.id, {
						command,
						cwd,
						cwdFresh: reminder === undefined || sameDirectory(reminder, header.cwd),
						assistant,
						done: false,
					});
					open++;
				}
				return false;
			}
			if (line.indexOf(N_TOOL_RESULT) >= 0 && line.indexOf(N_RESULT_BASH) >= 0) {
				const record = parseLine(line);
				const message = record?.message;
				const id = message?.toolCallId;
				const call = typeof id === "string" ? pending.get(id) : undefined;
				if (call === undefined || call.done) return false;
				call.done = true;
				open--;
				const end = typeof message.timestamp === "number" ? message.timestamp : isoMs(record?.timestamp);
				const details = message.details;
				const rc = details?.exitCode ?? details?.exit_code ?? details?.meta?.exitCode ?? details?.meta?.exit_code;
				const asyncState = details?.async?.state;
				const terminal = details?.async == null || asyncState === "completed";
				results.set(id, { ok: message.isError === false && terminal && (rc === undefined || rc === 0), terminal, end });
			}
			return false;
		};
		scan: while (pos < size) {
			if (budget.bytes <= 0 || fileBytes >= REPO_WRITER_LIMITS.bytesPerFile || Date.now() > budget.deadline) {
				complete = false;
				break;
			}
			const count = readAt(fd, chunk, Math.min(CHUNK_BYTES, size - pos), pos);
			if (count <= 0) break;
			pos += count;
			budget.bytes -= count;
			fileBytes += count;
			const data = carry.length > 0 ? Buffer.concat([carry, chunk.subarray(0, count)]) : chunk.subarray(0, count);
			let from = 0;
			for (;;) {
				const newline = data.indexOf(0x0a, from);
				if (newline < 0) break;
				if (skipping) skipping = false;
				else if (handle(data.subarray(from, newline))) break scan;
				from = newline + 1;
			}
			if (skipping) carry = Buffer.alloc(0);
			else if (data.length - from > REPO_WRITER_LIMITS.lineBytes) {
				skipping = true;
				complete = false;
				// The skipped line is a tool-result blob: its call may be open for up to MAX_CALL_MS.
				const at = lastTs ?? lo;
				gap(budget, at - MAX_CALL_MS, at + SKEW_MS + 60_000);
				carry = Buffer.alloc(0);
			} else carry = Buffer.from(data.subarray(from));
		}
		if (!complete) gap(budget, (lastTs ?? lo) - MAX_CALL_MS, hi + MAX_CALL_MS);
		const calls: SessionCall[] = [];
		for (const [id, call] of pending) {
			const result = results.get(id);
			if (!call.cwdFresh) continue;
			const start = starts.get(id) ?? call.assistant;
			const terminalEnd = result?.terminal ? result.end : undefined;
			const end = terminalEnd ?? hi;
			// Synthetic refusals can be stamped just before tool_execution_start.
			if (start === undefined || end < start - SKEW_MS) {
				gap(budget, file.start ?? lo, file.mtime);
				continue;
			}
			calls.push({ session: header.id, call: id, cwd: call.cwd, command: call.command, start, end: Math.max(start, end), successful: terminalEnd !== undefined && result?.ok === true });
		}
		return calls;
	} catch {
		gap(budget, file.start ?? lo, file.mtime);
		return undefined;
	} finally {
		closeSync(fd);
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Census
// ---------------------------------------------------------------------------------------------------------------

interface Entry {
	repo: string;
	name: string;
	abs: string;
	/** mtime of a regular, non-symlink file; undefined for every other entry kind (never attributable). */
	mtime: number | undefined;
	dev: number;
	ino: number;
}

interface Hit { session: string; call: string }

function listRepoRoot(repo: string, home: string, until: number): { real: string | undefined; entries: Entry[]; partial: boolean } {
	let real: string;
	try {
		real = realpathSync.native(repo);
		const dotGit = lstatSync(join(real, ".git"));
		if (!dotGit.isDirectory() && !dotGit.isFile()) return { real: undefined, entries: [], partial: true };
	} catch {
		return { real: undefined, entries: [], partial: true };
	}
	const remaining = until - Date.now();
	if (remaining <= 0) return { real, entries: [], partial: true };
	const run = runSync(["git", "--no-optional-locks", "ls-files", "-z", "--others", "--exclude-standard", "--directory", "--no-empty-directory"], {
		cwd: real, deadline_s: Math.min(REPO_WRITER_LIMITS.gitTimeoutMs, remaining) / 1000,
		max_output_bytes: REPO_WRITER_LIMITS.gitMaxBuffer,
		env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, LC_ALL: "C" },
	});
	if (run.rc !== 0 || run.timed_out || run.truncated) return { real, entries: [], partial: true };
	let names: string[];
	try {
		names = new TextDecoder("utf-8", { fatal: true }).decode(run.stdout).split("\0")
			.map(name => name.endsWith("/") ? name.slice(0, -1) : name)
			.filter(name => name !== "" && !name.includes("/"));
	} catch {
		return { real, entries: [], partial: true };
	}
	names.sort();
	let partial = false;
	if (names.length > REPO_WRITER_LIMITS.entriesPerRepo) { names.length = REPO_WRITER_LIMITS.entriesPerRepo; partial = true; }
	const entries: Entry[] = [];
	for (const name of names) {
		if (Date.now() > until) { partial = true; break; }
		const abs = join(real, name);
		try {
			const stat = lstatSync(abs);
			entries.push({ repo, name, abs, mtime: stat.isFile() ? stat.mtimeMs : undefined, dev: stat.dev, ino: stat.ino });
		} catch {
			partial = true;
		}
	}
	return { real, entries, partial };
}

function anyIn(sorted: readonly number[], from: number, to: number): boolean {
	let lo = 0;
	let hi = sorted.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (sorted[mid]! < from) lo = mid + 1;
		else hi = mid;
	}
	return lo < sorted.length && sorted[lo]! <= to;
}

export function repoRootWriteCensus(repos: readonly string[], home: string): RepoRootWriteCensus {
	const deadline = Date.now() + REPO_WRITER_LIMITS.batchMs;
	let partial = false;
	const entries: Entry[] = [];
	const seen = new Set<string>();
	for (const repo of repos) {
		if (typeof repo !== "string" || !isAbsolute(repo) || Date.now() >= deadline) { partial = true; continue; }
		const listed = listRepoRoot(repo, home, Math.min(deadline, Date.now() + REPO_WRITER_LIMITS.repoMs));
		if (listed.partial) partial = true;
		if (listed.real === undefined || seen.has(listed.real)) continue;
		seen.add(listed.real);
		entries.push(...listed.entries);
	}

	const budget: Budget = { deadline, bytes: REPO_WRITER_LIMITS.bytesTotal, gaps: [], incomplete: false };
	const byPath = new Map<string, Entry>();
	const mtimes: number[] = [];
	for (const entry of entries) {
		if (entry.mtime === undefined) continue;
		byPath.set(entry.abs, entry);
		mtimes.push(entry.mtime);
	}
	mtimes.sort((a, b) => a - b);

	const hits = new Map<string, Hit | null>();
	if (mtimes.length > 0) {
		const lo = mtimes[0]! - MAX_CALL_MS - SKEW_MS;
		const hi = mtimes[mtimes.length - 1]! + SKEW_MS;
		const files = enumerateSessionFiles(home, lo, hi, budget);
		if (files.length === 0 && sessionRoots(home).length === 0) gap(budget, lo, hi);
		files.sort((a, b) => b.mtime - a.mtime);
		for (let index = 0; index < files.length; index++) {
			const file = files[index]!;
			if (index >= REPO_WRITER_LIMITS.sessionFiles || Date.now() > deadline || budget.bytes <= 0) {
				gap(budget, file.start ?? lo, file.mtime);
				continue;
			}
			for (const call of scanSession(file, lo, hi, budget) ?? []) {
				if (!anyIn(mtimes, call.start - SKEW_MS, call.end + SKEW_MS)) continue;
				for (const target of literalRepoRedirects(call.command, call.cwd)) {
					const entry = byPath.get(target);
					if (entry === undefined || entry.mtime === undefined) continue;
					if (entry.mtime < call.start - SKEW_MS || entry.mtime > call.end + SKEW_MS) continue;
					// A second possible writer is ambiguous, even for repeated IDs in distinct journal files.
					hits.set(target, !hits.has(target) && call.successful ? { session: call.session, call: call.call } : null);
				}
			}
		}
	}
	if (budget.incomplete) partial = true;

	const files: RepoRootWriteFile[] = entries.map((entry) => {
		const unknown: RepoRootWriteFile = { repo: entry.repo, path: entry.name, status: "UNKNOWN", session: null, call: null };
		if (entry.mtime === undefined) return unknown;
		const mtime = entry.mtime;
		if (budget.gaps.some(([from, to]) => mtime >= from - SKEW_MS && mtime <= to + SKEW_MS)) return unknown;
		const only = hits.get(entry.abs);
		if (!only) return unknown;
		try {
			const stat = lstatSync(entry.abs);
			if (!stat.isFile() || stat.dev !== entry.dev || stat.ino !== entry.ino || stat.mtimeMs !== mtime) return unknown;
		} catch { return unknown; }
		return { repo: entry.repo, path: entry.name, status: "MATCHED", session: only.session, call: only.call };
	});
	return { files, partial };
}

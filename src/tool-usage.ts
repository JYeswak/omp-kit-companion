/** Observed-agent command gaps: which shell tools do agents actually run that the catalog does not name?
 *
 * Reads OMP session JSONL transcripts (the agent's own tool calls) and compares the first executable of
 * each bash command with `scripts/kitlib-tools.tsv`. It is a local, bounded observation: no tool is
 * executed, no PATH is changed, and an unreadable or oversized session is skipped and counted.
 */
import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import type { Dirent } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { loadToolCatalog, type ToolSpec } from "./tool-catalog.ts";

export type UsageGap = {
	readonly name: string;
	readonly count: number;
	readonly sample: string;
	readonly first_seen: string | null;
	readonly last_seen: string | null;
};

export type DiscouragedUse = {
	readonly name: string;
	readonly count: number;
	readonly replacement: string;
};

export type UsageReport = {
	readonly overall: "OK" | "FINDINGS";
	readonly roots: readonly string[];
	readonly days: number;
	readonly catalog: string;
	readonly files_scanned: number;
	readonly files_skipped: number;
	readonly sessions_truncated: boolean;
	readonly lines: number;
	readonly tool_calls: number;
	readonly commands: number;
	readonly known: number;
	readonly uncatalogued: number;
	readonly discouraged: readonly DiscouragedUse[];
	readonly gaps: readonly UsageGap[];
	readonly text: string;
};

export type UsageOptions = {
	readonly root?: string;
	readonly days?: number;
	readonly sessions?: number;
	readonly maxFileBytes?: number;
	readonly limit?: number;
	readonly catalog?: string;
	readonly env?: Record<string, string | undefined>;
};

const DEFAULT_DAYS = 7;
const DEFAULT_SESSIONS = 200;
const DEFAULT_MAX_FILE_BYTES = 64 * 1024 * 1024;
const DEFAULT_GAP_LIMIT = 40;
const MAX_LINE_CHARS = 4 * 1024 * 1024;
const TOOL_NAME = /^[a-z0-9][a-z0-9+._-]*$/;
const IGNORE = new Set([
	"cd", "echo", "printf", "set", "export", "unset", "source", ".", "true", "false", "test", "[", "]",
	"if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done", "case", "esac", "in",
	"function", "return", "break", "continue", "read", "shift", "trap", "wait", "exit", "local", "declare",
	"typeset", "alias", "unalias", "pushd", "popd", "dirs", "eval", "exec", "command", "builtin", "time",
	"nohup", "env", "sudo", "nice", "stdbuf", "xargs", "then", "{", "}", "(", ")", "!", ":",
]);
const LEADING_WRAPPERS = new Set(["sudo", "env", "command", "exec", "time", "timeout", "nohup", "nice", "stdbuf", "builtin"]);
const NON_TOOLS: Readonly<Record<string, true>> = {
	b: true, run: true, scratch: true, pipeline: true, "rev-parse": true, show: true, status: true, log: true,
	"cat-file": true, "for-each-ref": true, "write-tree": true, "ls-files": true, "rev-list": true,
	"merge-base": true, "symbolic-ref": true, keys: true, length: true, tostring: true,
	close: true, resolve: true, gate: true, new: true, verify: true, comments: true, config: true,
	branch: true, reflog: true, worktree: true, "merge-tree": true,
};
const PROGRAM_KEYWORDS: Readonly<Record<string, true>> = {
	import: true, from: true, def: true, class: true, const: true, let: true, var: true,
	async: true, await: true, except: true, raise: true, yield: true, lambda: true, print: true,
};
/** Documented anti-patterns: the fleet has a stronger tool for this job, so the gap report teaches the
 * replacement instead of recommending that the weaker default be added to the catalog. */
const DISCOURAGED: Readonly<Record<string, string>> = {
	cat: "read with a line range",
	head: "read with a line range",
	tail: "read with a line range",
	sed: "read/edit or ast_edit",
	awk: "read plus a real data tool",
	grep: "rg, the find tool, or ripwire",
	find: "the find tool or ripwire",
	du: "sbh blame or sbh check --need 10G",
	pkill: "pt",
	killall: "pt",
	sleep: "wait",
	strings: "the rea MCP tools or dsm",
};

function sessionRoots(env: Record<string, string | undefined>, explicit?: string): string[] {
	if (explicit !== undefined && explicit !== "") return [resolve(explicit)];
	const home = env["HOME"] ?? homedir();
	const roots = [join(home, ".omp", "agent", "sessions")];
	const profiles = join(home, ".omp", "profiles");
	try {
		for (const entry of readdirSync(profiles, { withFileTypes: true })) {
			if (entry.isDirectory()) roots.push(join(profiles, entry.name, "agent", "sessions"));
		}
	} catch { /* no profile tree is a normal empty observation */ }
	return roots.filter((root) => existsSync(root));
}

type SessionFile = { path: string; size: number; mtimeMs: number };

function collectFiles(roots: readonly string[], days: number, sessions: number, maxFileBytes: number): { files: SessionFile[]; skipped: number; truncated: boolean } {
	const cutoff = days > 0 ? Date.now() - days * 86_400_000 : 0;
	const found: SessionFile[] = [];
	let skipped = 0;
	const walk = (dir: string): void => {
		let entries: Dirent[];
		try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
		for (const entry of entries) {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) { walk(path); continue; }
			if (!entry.isFile() || !entry.name.endsWith(".jsonl") || entry.name.includes(".lock.")) continue;
			try {
				const stat = statSync(path);
				if (stat.mtimeMs < cutoff) continue;
				if (stat.size > maxFileBytes) { skipped++; continue; }
				found.push({ path, size: stat.size, mtimeMs: stat.mtimeMs });
			} catch { skipped++; }
		}
	};
	for (const root of roots) {
		try {
			if (statSync(root).isFile()) {
				if (root.endsWith(".jsonl")) found.push({ path: root, size: statSync(root).size, mtimeMs: statSync(root).mtimeMs });
				continue;
			}
		} catch { continue; }
		walk(root);
	}
	found.sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path));
	return { files: found.slice(0, sessions), skipped, truncated: found.length > sessions };
}

/** Split a shell command into executable-producing segments without trying to be a shell parser.
 * Quotes are respected; command substitution and heredocs are left as ordinary text. */
function commandSegments(command: string): string[] {
	const segments: string[] = [];
	let buffer = "";
	let quote: "\"" | "'" | null = null;
	for (let index = 0; index < command.length; index++) {
		const char = command[index]!;
		if (quote !== null) {
			buffer += char;
			if (char === quote && command[index - 1] !== "\\") quote = null;
			continue;
		}
		if (char === "'" || char === "\"") { quote = char; buffer += char; continue; }
		if (char === "\n" || char === ";" || char === "|" || (char === "&" && command[index + 1] === "&")) {
			if (buffer.trim() !== "") segments.push(buffer);
			buffer = "";
			if (char === "|" && command[index + 1] === "|") index++;
			if (char === "&" && command[index + 1] === "&") index++;
			continue;
		}
		buffer += char;
	}
	if (buffer.trim() !== "") segments.push(buffer);
	return segments;
}

function firstTool(segment: string): string | null {
	const tokens = segment.trim().split(/\s+/).filter(Boolean);
	let at = 0;
	while (at < tokens.length) {
		const token = tokens[at]!;
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) { at++; continue; }
		if (LEADING_WRAPPERS.has(token)) {
			const wrapper = token;
			at++;
			while (at < tokens.length && tokens[at]!.startsWith("-")) {
				// sudo -u NAME and env -i take one value after the option.
				const option = tokens[at]!;
				at++;
				if (["-u", "-g", "-p", "-C", "-h", "-r", "-t", "-U"].includes(option)) at++;
			}
			if (wrapper === "timeout" && tokens[at] !== undefined && /^\d+(?:\.\d+)?[smhd]?$/.test(tokens[at]!)) at++;
			continue;
		}
		break;
	}
	const raw = tokens[at];
	if (raw === undefined) return null;
	const quoted = raw.replace(/^['"]|['"]$/g, "");
	if (quoted === "" || quoted.startsWith("#") || quoted.startsWith("-") || quoted.includes("/") || quoted.includes("=")) return null;
	if (!TOOL_NAME.test(quoted) || IGNORE.has(quoted) || NON_TOOLS[quoted] !== undefined || PROGRAM_KEYWORDS[quoted] !== undefined || /^\d/.test(quoted)) return null;
	return quoted;
}

function commandNames(command: string): string[] {
	const names: string[] = [];
	if (command.includes("<<")) return names;
	for (const segment of commandSegments(command)) {
		const name = firstTool(segment);
		if (name !== null) names.push(name);
	}
	return names;
}

function bashCommands(record: unknown): string[] {
	if (record === null || typeof record !== "object") return [];
	const message = (record as { message?: unknown }).message;
	if (message === null || typeof message !== "object") return [];
	const content = (message as { content?: unknown }).content;
	if (!Array.isArray(content)) return [];
	const commands: string[] = [];
	for (const entry of content) {
		if (entry === null || typeof entry !== "object") continue;
		const call = entry as { type?: unknown; name?: unknown; arguments?: unknown };
		if ((call.type !== "toolCall" && call.type !== "tool_use") || call.name !== "bash") continue;
		const args = call.arguments;
		if (args !== null && typeof args === "object" && typeof (args as { command?: unknown }).command === "string") {
			commands.push((args as { command: string }).command);
		}
	}
	return commands;
}

function updateGap(gaps: Map<string, UsageGap>, name: string, sample: string, timestamp: string | null): void {
	const prior = gaps.get(name);
	if (prior === undefined) {
		gaps.set(name, { name, count: 1, sample: sample.slice(0, 200), first_seen: timestamp, last_seen: timestamp });
		return;
	}
	gaps.set(name, {
		name, count: prior.count + 1, sample: prior.sample,
		first_seen: prior.first_seen === null || (timestamp !== null && timestamp < prior.first_seen) ? timestamp : prior.first_seen,
		last_seen: prior.last_seen === null || (timestamp !== null && timestamp > prior.last_seen) ? timestamp : prior.last_seen,
	});
}

async function readSession(path: string, onCommand: (command: string, timestamp: string | null) => void, state: { lines: number; calls: number }): Promise<void> {
	const stream = createReadStream(path, { encoding: "utf8" });
	const lines = createInterface({ input: stream, crlfDelay: Number.POSITIVE_INFINITY });
	try {
		for await (const line of lines) {
			state.lines++;
			if (line.length > MAX_LINE_CHARS || line[0] !== "{") continue;
			let record: unknown;
			try { record = JSON.parse(line); } catch { continue; }
			const timestamp = typeof (record as { timestamp?: unknown }).timestamp === "string" ? (record as { timestamp: string }).timestamp : null;
			for (const command of bashCommands(record)) {
				state.calls++;
				onCommand(command, timestamp);
			}
		}
	} finally {
		lines.close();
		stream.destroy();
	}
}

export async function usageGapReport(options: UsageOptions = {}): Promise<UsageReport> {
	const env = options.env ?? process.env;
	const days = Math.max(0, Math.trunc(options.days ?? DEFAULT_DAYS));
	const sessions = Math.max(1, Math.trunc(options.sessions ?? DEFAULT_SESSIONS));
	const maxFileBytes = Math.max(1, Math.trunc(options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES));
	const limit = Math.max(1, Math.trunc(options.limit ?? DEFAULT_GAP_LIMIT));
	const catalogPath = resolve(options.catalog ?? join(import.meta.dir, "..", "scripts", "kitlib-tools.tsv"));
	const tools: readonly ToolSpec[] = loadToolCatalog(catalogPath);
	const knownNames = new Set(tools.map((tool) => tool.name));
	const roots = sessionRoots(env, options.root);
	const collected = collectFiles(roots, days, sessions, maxFileBytes);
	const gaps = new Map<string, UsageGap>();
	const counts = new Map<string, number>();
	const discouragedCounts = new Map<string, number>();
	const state = { lines: 0, calls: 0 };
	for (const file of collected.files) {
		try {
			await readSession(file.path, (command, timestamp) => {
				for (const name of commandNames(command)) {
					counts.set(name, (counts.get(name) ?? 0) + 1);
					if (DISCOURAGED[name] !== undefined) {
						discouragedCounts.set(name, (discouragedCounts.get(name) ?? 0) + 1);
						continue;
					}
					if (!knownNames.has(name)) updateGap(gaps, name, command.replace(/\s+/g, " ").trim(), timestamp);
				}
			}, state);
		} catch { collected.skipped++; }
	}
	const sorted = [...gaps.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, limit);
	const discouraged = [...discouragedCounts.entries()]
		.map(([name, count]): DiscouragedUse => ({ name, count, replacement: DISCOURAGED[name]! }))
		.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
	const commands = [...counts.values()].reduce((total, count) => total + count, 0);
	const uncatalogued = [...gaps.values()].length;
	const lines = [
		`tool usage gaps: ${uncatalogued} uncatalogued of ${counts.size} used tool(s), ${commands} command(s) from ${collected.files.length} session file(s)`,
		`catalog: ${catalogPath}`,
		...(collected.skipped > 0 ? [`skipped: ${collected.skipped} unreadable or oversized session file(s)`] : []),
		...(collected.truncated ? [`truncated: newest ${sessions} session file(s) only`] : []),
	];
	for (const gap of sorted) lines.push(`  ${gap.name.padEnd(18)} ${String(gap.count).padStart(5)}  ${gap.sample}`);
	if (uncatalogued > sorted.length) lines.push(`  ... ${uncatalogued - sorted.length} more uncatalogued tool(s)`);
	if (discouraged.length > 0) {
		lines.push(`discouraged defaults in use: ${discouraged.length} tool(s)`);
		for (const row of discouraged) lines.push(`  ${row.name.padEnd(18)} ${String(row.count).padStart(5)}  use ${row.replacement}`);
	}
	const report: UsageReport = {
		overall: uncatalogued > 0 || discouraged.length > 0 ? "FINDINGS" : "OK",
		roots, days, catalog: catalogPath,
		files_scanned: collected.files.length, files_skipped: collected.skipped, sessions_truncated: collected.truncated,
		lines: state.lines, tool_calls: state.calls, commands, known: counts.size - uncatalogued - discouraged.length, uncatalogued,
		discouraged, gaps: sorted, text: lines.join("\n"),
	};
	return report;
}



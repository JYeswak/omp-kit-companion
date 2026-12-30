import { createHash } from "node:crypto";
import { createReadStream, existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import type { CliResult } from "./cli.ts";
import { runSync } from "./kitlib/run.ts";

/** Failure-pattern registry + detectors over native OMP session transcripts. Read-only; no Cass, ee, Board, ZestData or fleet host config. */
export interface FailurePattern { id: string; name: string; detector: string; enforcement: string; owner: string }
export type RegistryResult = { ok: true; patterns: FailurePattern[] } | { ok: false; code: string; line: number };
export interface PatternPointer { pointer: string; at: string }
export interface PatternReport {
	overall: "QUIET" | "FINDINGS" | "UNKNOWN";
	patterns: { id: string; count: number; pointers: PatternPointer[] }[];
	receipt: { sessions_read: number; records_read: number; unreadable: number; complete: boolean };
	scope: { since: string; until: string };
}
export interface PatternOptions { since: string; until: string; project: string; registryPath?: string; home?: string; sessionRoots?: readonly string[] }

const FIELDS = ["id", "name", "detector", "enforcement", "owner"] as const;
const SKIPPED = /^(?:skipped|not[_ -]?executed|not[_ -]?run)$/i;
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const object = (value: unknown): Record<string, unknown> | undefined =>
	value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** A required check whose receipt says it was skipped or never executed: structured (required:true, skipped status) or one line saying both. */
function skippedRequired(value: unknown, depth = 0): boolean {
	const row = object(value);
	if (!row || depth > 4) return false;
	const status = [row.status, row.outcome, row.result].find(v => typeof v === "string") as string | undefined;
	if (row.required === true && status !== undefined && SKIPPED.test(status)) return true;
	return Object.values(row).some(v => skippedRequired(v, depth + 1) || (Array.isArray(v) && v.some(item => skippedRequired(item, depth + 1))));
}
// Adjacent wording only: "all required checks passed; 3 optional skipped" is not a skipped required check.
const SKIPPED_TEXT = /\brequired (?:check|gate|test|receipt)s?(?: (?:was|were|is|are))? (?:skipped|not[_ -]executed|not[_ -]run)\b|\b(?:skipped|not[_ -]executed|not[_ -]run)\s*\(required\)/i;
function bodyText(content: unknown): string {
	if (typeof content === "string") return content;
	return Array.isArray(content) ? content.map(part => object(part)?.type === "text" ? String(object(part)?.text ?? "") : "").join("\n") : "";
}
const DETECTORS: Record<string, (row: Record<string, unknown>) => boolean> = {
	"skipped-required-check": row => {
		const message = object(row.message), end = row.type === "tool_execution_end" ? object(row.result) : undefined;
		if (message?.role !== "toolResult" && !end) return false;
		const source = message ?? end!;
		return skippedRequired(source.details) || skippedRequired(row.details) || SKIPPED_TEXT.test(bodyText(source.content));
	},
};

/** Top-level keys of one flat JSON object line, so a repeated key (which JSON.parse silently collapses) is visible. */
function topKeys(line: string): string[] {
	const keys: string[] = [];
	let depth = 0;
	for (let i = 0; i < line.length; i++) {
		const c = line[i]!;
		if (c === "{" || c === "[") depth++;
		else if (c === "}" || c === "]") depth--;
		else if (c === '"') {
			let j = i + 1;
			while (j < line.length && line[j] !== '"') j += line[j] === "\\" ? 2 : 1;
			if (depth === 1 && /^\s*:/.test(line.slice(j + 1))) keys.push(line.slice(i + 1, j));
			i = j;
		}
	}
	return keys;
}
/** Fail closed: a violation names its code and line, never the value. */
export function loadRegistry(text: string): RegistryResult {
	const patterns: FailurePattern[] = [], ids = new Set<string>();
	const fail = (code: string, line: number): RegistryResult => ({ ok: false, code, line });
	for (const [index, line] of text.split("\n").entries()) {
		if (!line.trim()) continue;
		const n = index + 1;
		let row: Record<string, unknown> | undefined;
		try { row = object(JSON.parse(line)); } catch { return fail("REGISTRY_INVALID", n); }
		if (!row) return fail("REGISTRY_INVALID", n);
		const keys = topKeys(line);
		if (new Set(keys).size !== keys.length) return fail("REGISTRY_DUPLICATE_KEY", n);
		if (keys.some(key => !(FIELDS as readonly string[]).includes(key))) return fail("REGISTRY_UNSAFE_FIELD", n);
		if (FIELDS.some(key => typeof row[key] !== "string" || !row[key])) return fail("REGISTRY_INVALID", n);
		const p = row as unknown as FailurePattern;
		// Control characters, oversized text and non-relative enforcement paths could carry content or escape the repo.
		if (FIELDS.some(key => p[key].length > 160 || /[\u0000-\u001f\u007f]/.test(p[key]))
			|| !(/^gap:[a-z0-9][a-z0-9._-]*$/i.test(p.enforcement) || (!p.enforcement.startsWith("/") && !p.enforcement.split("/").includes("..") && !/^[a-z]+:/i.test(p.enforcement)))) return fail("REGISTRY_UNSAFE_FIELD", n);
		if (!/^P\d+$/.test(p.id) || ids.has(p.id)) return fail("REGISTRY_DUPLICATE_KEY", n);
		if (!Object.hasOwn(DETECTORS, p.detector)) return fail("REGISTRY_UNKNOWN_DETECTOR", n);
		ids.add(p.id);
		patterns.push({ id: p.id, name: p.name, detector: p.detector, enforcement: p.enforcement, owner: p.owner });
	}
	return patterns.length ? { ok: true, patterns } : fail("REGISTRY_INVALID", 0);
}

function jsonlFiles(root: string, out: string[]): void {
	let entries;
	try { entries = readdirSync(root, { withFileTypes: true }); } catch { return; }
	for (const entry of entries) {
		const path = join(root, entry.name);
		if (entry.isDirectory()) jsonlFiles(path, out);
		else if (entry.name.endsWith(".jsonl")) out.push(path);
	}
}
export function defaultSessionRoots(home: string, env: NodeJS.ProcessEnv = process.env): string[] {
	if (env.OMP_KIT_MINE_SESSION_ROOTS) return env.OMP_KIT_MINE_SESSION_ROOTS.split(delimiter).filter(Boolean);
	const profiles = join(home, ".omp", "profiles"), roots = [join(home, ".omp", "agent", "sessions")];
	try { for (const name of readdirSync(profiles)) roots.push(join(profiles, name, "agent", "sessions")); } catch { /* no profiles */ }
	return roots;
}

/** Quiet is only claimed after at least one attributed native session was read completely; anything less is UNKNOWN. */
export async function minePatterns(options: PatternOptions): Promise<PatternReport | { refusal: { code: string; line: number } }> {
	const day = /^\d{4}-\d{2}-\d{2}$/;
	const since = day.test(options.since) ? Date.parse(options.since) : NaN, until = day.test(options.until) ? Date.parse(options.until) : NaN;
	if (!(since < until)) throw new Error("--since and --until need UTC days YYYY-MM-DD with since before until");
	const registry = loadRegistry(readFileSync(options.registryPath ?? resolve(import.meta.dir, "..", "policy", "failure-patterns.jsonl"), "utf8"));
	if (!registry.ok) return { refusal: { code: registry.code, line: registry.line } };
	let project = resolve(options.project);
	try { project = realpathSync(project); } catch { /* an absent checkout simply attributes no session */ }
	const files: string[] = [];
	for (const root of options.sessionRoots ?? defaultSessionRoots(options.home ?? process.env.HOME ?? homedir())) if (existsSync(root)) jsonlFiles(root, files);
	const counted = new Set<string>(), sessions = new Set<string>(), seenFiles = new Set<string>();
	const hits = new Map<string, PatternPointer[]>(registry.patterns.map(p => [p.id, []]));
	let records = 0, unreadable = 0;
	for (const file of files.sort()) {
		let physical = file;
		try { physical = realpathSync(file); } catch { unreadable++; continue; }
		if (seenFiles.has(physical)) continue;
		seenFiles.add(physical);
		let session = "", attributed = false, partial = false, line = 0;
		const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
		try {
			for await (const raw of rl) {
				line++;
				let row: Record<string, unknown> | undefined;
				try { row = object(JSON.parse(raw)); } catch { partial = true; continue; }
				if (!row) continue;
				if (line === 1 || row.type === "session") {
					if (row.type === "session" && typeof row.id === "string" && typeof row.cwd === "string") {
						const cwd = resolve(row.cwd);
						session = row.id;
						attributed = cwd === project || cwd.startsWith(project + sep);
					}
					if (!attributed) break; // not a native session of this project: stop reading it
					continue;
				}
				const message = object(row.message);
				const t = Date.parse(String(row.timestamp ?? message?.timestamp ?? ""));
				if (!Number.isFinite(t) || t < since || t >= until) continue;
				records++;
				const id = String(message?.toolCallId ?? row.toolCallId ?? row.id ?? sha(raw));
				for (const pattern of registry.patterns) {
					const key = `${pattern.id}\0${session}\0${id}`;
					if (counted.has(key) || !DETECTORS[pattern.detector]!(row)) continue;
					counted.add(key);
					hits.get(pattern.id)!.push({ pointer: `${sha(physical).slice(0, 12)}:${line}`, at: new Date(t).toISOString() });
				}
			}
		} catch { partial = true; } finally { rl.close(); }
		if (!attributed) continue;
		if (partial) unreadable++; else sessions.add(session);
	}
	const patterns = registry.patterns.map(p => ({ id: p.id, count: hits.get(p.id)!.length, pointers: hits.get(p.id)! }));
	const complete = sessions.size > 0 && unreadable === 0;
	const found = patterns.some(p => p.count > 0);
	return { overall: found ? "FINDINGS" : complete ? "QUIET" : "UNKNOWN", patterns,
		receipt: { sessions_read: sessions.size, records_read: records, unreadable, complete }, scope: { since: options.since, until: options.until } };
}

export interface TestRunnerSkipFinding { commit: string; path: string }
export interface TestRunnerSkipOptions { project: string; since?: string; until?: string }
export interface TestRunnerSkipReport {
	overall: "QUIET" | "FINDINGS" | "UNKNOWN";
	findings: TestRunnerSkipFinding[];
	receipt: { commits_read: number; complete: boolean };
	scope: { project: string; since?: string; until?: string };
}

const PYTEST_SKIP_DECORATOR = /^\s*@\s*(?:pytest\s*\.\s*mark\s*\.|mark\s*\.)?(?:skip|skipif|xfail)\b|^\s*@\s*unittest\s*\.\s*skip\b/i;
const PYTEST_MODULE_SKIP = /^\s*pytestmark\s*=.*\b(?:skip|skipif|xfail)\b/i;
const PYTEST_TEST_DEF = /^\s*(?:async\s+)?def\s+test\w*\s*\(/;
const PYTEST_HAS_TEST = /^\s*(?:async\s+)?def\s+test\w*\s*\(/m;
const BUN_SKIP_MARKER = /\b(?:test|it|describe)\s*\.\s*(?:skipIf|skip|todo)\b/;
const TEST_FILE = /(?:^|\/)(?:test_[^/]+|[^/]+_test)\.py$|(?:^|\/)tests?\/[^/]+\.py$|(?:^|\/)[^/]+\.(?:test|spec)\.(?:ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i;
const CI_YAML = /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i;
const CI_DESELECT = /--(?:deselect|ignore)(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s"'#]+))/g;
const CI_TEST_SELECTOR = /(?:^|\/)(?:tests?|specs?)\/|(?:^|\/)(?:test_[^/]*|[^/]*_test)\.py\b|\.(?:test|spec)\.|::test/i;
const REVIEWED_SKIP = /\b(?:reviewed[-_ ]?skip|skip[-_ ]?reviewed)\s*[:=]\s*([A-Za-z][A-Za-z0-9._-]*)/i;
const REVIEWED_TRAILER = /^(?:Skip-Reviewed|Reviewed-Skip|Skip-Reviewed-Bead|Reviewed-Skip-Bead):\s*([A-Za-z][A-Za-z0-9._-]*)\s*$/im;
const BEAD_LINK = /^[A-Za-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)+$/;

function reviewedMarker(text: string): boolean {
	const match = REVIEWED_SKIP.exec(text);
	return match !== null && BEAD_LINK.test(match[1]!);
}
function commitReviewedSkip(body: string): boolean {
	const match = REVIEWED_TRAILER.exec(body);
	return match !== null && BEAD_LINK.test(match[1]!);
}
/** Remove quoted string contents so a test asserting on source text does not look like a skip call. */
function withoutStrings(text: string): string {
	let out = "", quote: string | undefined;
	for (let i = 0; i < text.length; i++) {
		const c = text[i]!;
		if (quote !== undefined) {
			if (c === "\\") { i++; continue; }
			if (c === quote) { quote = undefined; out += '""'; }
			continue;
		}
		if (c === "'" || c === '"' || c === "`") { quote = c; continue; }
		out += c;
	}
	return out;
}
function stripBunSkip(text: string): string {
	let out = text.replace(/\.\s*(?:skip|todo)\b/g, "");
	for (;;) {
		const match = /\.\s*skipIf\b/.exec(out);
		if (!match) break;
		let i = match.index + match[0].length;
		while (i < out.length && /\s/.test(out[i]!)) i++;
		if (out[i] !== "(") break;
		let depth = 0, quote: string | undefined;
		for (; i < out.length; i++) {
			const c = out[i]!;
			if (quote !== undefined) {
				if (c === "\\") i++;
				else if (c === quote) quote = undefined;
				continue;
			}
			if (c === "'" || c === '"' || c === "`") { quote = c; continue; }
			if (c === "(") depth++;
			else if (c === ")" && --depth === 0) { i++; break; }
		}
		out = out.slice(0, match.index) + out.slice(i);
	}
	return out;
}
function bunTitle(text: string): string | undefined {
	const match = /\b(?:test|it|describe)\s*\.\s*(?:skip|todo)\s*\(\s*(["'`])((?:\\.|(?!\1).)*)\1/.exec(text)
		?? /\b(?:test|it|describe)\s*\.\s*skipIf\s*\([^)]*\)\s*\(\s*(["'`])((?:\\.|(?!\1).)*)\1/.exec(text);
	return match?.[2];
}
function escapeRegex(text: string): string { return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

type DiffLine = { kind: " " | "+" | "-"; text: string };
type FileDiff = { path: string; oldPath: string | null; isNew: boolean; deleted: boolean; hunks: DiffLine[][] };

function diffPath(raw: string): string | null {
	let value = raw.trim();
	if (value === "/dev/null") return null;
	if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).replace(/\\(["\\])/g, "$1").replace(/\\t/g, "\t").replace(/\\n/g, "\n");
	if (value.startsWith("a/") || value.startsWith("b/")) value = value.slice(2);
	return value;
}
function parseCommitDiff(diff: string): FileDiff[] {
	const files: FileDiff[] = [];
	let current: FileDiff | undefined, hunk: DiffLine[] | undefined, inHunk = false;
	for (const line of diff.split("\n")) {
		if (line.startsWith("diff --git ")) {
			current = { path: "", oldPath: null, isNew: false, deleted: false, hunks: [] };
			files.push(current);
			hunk = undefined;
			inHunk = false;
			continue;
		}
		if (!current) continue;
		if (!inHunk && line.startsWith("--- ")) {
			current.oldPath = diffPath(line.slice(4));
			if (current.oldPath === null) current.isNew = true;
			continue;
		}
		if (!inHunk && line.startsWith("+++ ")) {
			const path = diffPath(line.slice(4));
			if (path === null) current.deleted = true;
			else current.path = path;
			continue;
		}
		if (line.startsWith("@@")) {
			hunk = [];
			current.hunks.push(hunk);
			inHunk = true;
			continue;
		}
		if (!inHunk || !hunk) continue;
		if (line.startsWith("\\")) continue;
		const kind = line[0];
		if (kind === " " || kind === "+" || kind === "-") hunk.push({ kind, text: line.slice(1) });
	}
	return files;
}
function parseLogRecords(output: string): { commit: string; body: string; diff: string }[] {
	const records: { commit: string; body: string; diff: string }[] = [];
	for (const chunk of output.split("\x1e")) {
		const first = chunk.indexOf("\x1f");
		if (first < 0) continue;
		const second = chunk.indexOf("\x1f", first + 1);
		if (second < 0) continue;
		const commit = chunk.slice(0, first).trim();
		if (!/^[0-9a-f]{40,64}$/.test(commit)) continue;
		records.push({ commit, body: chunk.slice(first + 1, second), diff: chunk.slice(second + 1) });
	}
	return records;
}
function nearbyReviewed(lines: readonly DiffLine[], index: number): boolean {
	for (let i = Math.max(0, index - 1); i <= Math.min(lines.length - 1, index + 2); i++) {
		if (reviewedMarker(lines[i]!.text)) return true;
	}
	return false;
}
function pytestPreviouslyRequired(lines: readonly DiffLine[], index: number, parent: () => string | undefined): boolean {
	for (let i = index + 1; i < Math.min(lines.length, index + 14); i++) {
		const line = lines[i]!;
		const text = line.text;
		if (PYTEST_TEST_DEF.test(text)) {
			if (line.kind !== "+") return true;
			return lines.some(other => other.kind === "-" && other.text.trim() === text.trim());
		}
		if (/^\s*(?:async\s+)?def\s+\w+\s*\(|^\s*class\s+\w+/.test(text)) return false;
	}
	return (parent() ?? "").split("\n").some(line => PYTEST_HAS_TEST.test(line));
}

/**
 * P20b: newly added test-runner skips in git history — pytest skip/skipif/xfail decorators,
 * bun test.skip/.todo/.skipIf, and GitHub workflow --deselect/--ignore flags against an existing
 * test file. Read-only: git log/diff-tree text only, never target execution. Findings name only
 * commit and path, once per commit+path. A skip line or commit trailer carrying an explicit
 * `reviewed-skip: <bead>` / `Skip-Reviewed: <bead>` link is not a finding.
 */
export function mineTestRunnerSkips(options: TestRunnerSkipOptions): TestRunnerSkipReport {
	let project = resolve(options.project);
	try { project = realpathSync(project); } catch { /* let git refuse a missing checkout */ }
	const scope = { project, ...(options.since ? { since: options.since } : {}), ...(options.until ? { until: options.until } : {}) };
	const argv = ["git", "-C", project, "--no-pager", "-c", "core.quotePath=false", "log", "--no-merges", "--root", "-p",
		"--no-color", "--unified=3", "--format=%x1e%H%x1f%B%x1f"];
	if (options.since) argv.push(`--since=${options.since}`);
	if (options.until) argv.push(`--until=${options.until}`);
	argv.push("--");
	const result = runSync(argv, { deadline_s: 30, max_output_bytes: 16 * 1024 * 1024 });
	if (result.rc !== 0 || result.truncated) {
		return { overall: "UNKNOWN", findings: [], receipt: { commits_read: 0, complete: false }, scope };
	}
	const records = parseLogRecords(new TextDecoder().decode(result.stdout));
	const parentCache = new Map<string, string | undefined>();
	const parentFile = (commit: string, path: string): string | undefined => {
		const key = `${commit}\0${path}`;
		if (parentCache.has(key)) return parentCache.get(key);
		const shown = runSync(["git", "-C", project, "--no-pager", "show", `${commit}^:${path}`], { deadline_s: 10, max_output_bytes: 4 * 1024 * 1024 });
		const content = shown.rc === 0 && !shown.truncated ? new TextDecoder().decode(shown.stdout) : undefined;
		parentCache.set(key, content);
		return content;
	};
	const findings = new Map<string, TestRunnerSkipFinding>();
	const add = (commit: string, path: string): void => {
		const key = `${commit}\0${path}`;
		if (!findings.has(key)) findings.set(key, { commit, path });
	};
	for (const record of records) {
		if (commitReviewedSkip(record.body)) continue;
		for (const file of parseCommitDiff(record.diff)) {
			if (!file.path || file.isNew || file.deleted) continue;
			const isTest = TEST_FILE.test(file.path), isCI = CI_YAML.test(file.path);
			if (!isTest && !isCI) continue;
			const parent = () => parentFile(record.commit, file.path);
			for (const hunk of file.hunks) {
				for (let index = 0; index < hunk.length; index++) {
					const line = hunk[index]!;
					if (line.kind !== "+") continue;
					const text = line.text, trimmed = text.trim();
					if (!trimmed || /^(?:#|\/\/|\*)/.test(trimmed) || nearbyReviewed(hunk, index)) continue;
					if (isTest && (PYTEST_SKIP_DECORATOR.test(text) || PYTEST_MODULE_SKIP.test(text))) {
						const required = PYTEST_SKIP_DECORATOR.test(text)
							? pytestPreviouslyRequired(hunk, index, parent)
							: PYTEST_HAS_TEST.test(parent() ?? "");
						if (required) { add(record.commit, file.path); continue; }
					}
					if (isTest && BUN_SKIP_MARKER.test(withoutStrings(text))) {
						const normalized = stripBunSkip(text).trim();
						const parentLines = (parent() ?? "").split("\n").map(item => item.trim());
						const removed = hunk.some(other => other.kind === "-" && stripBunSkip(other.text).trim() === normalized);
						const title = bunTitle(text);
						const titled = title !== undefined && parentLines.some(item => /^(?:test|it|describe)\s*\(/.test(item)
							&& new RegExp(`["'\`]${escapeRegex(title)}["'\`]`).test(item));
						if (removed || parentLines.includes(normalized) || titled) { add(record.commit, file.path); continue; }
					}
					if (isCI) {
						const yaml = text.replace(/(?:^|\s)#.*$/, "");
						for (const match of yaml.matchAll(new RegExp(CI_DESELECT.source, CI_DESELECT.flags))) {
							const selector = (match[1] ?? match[2] ?? match[3] ?? "").replace(/^["']|["']$/g, "");
							if (!selector || !CI_TEST_SELECTOR.test(selector)) continue;
							const prior = parent();
							if (prior !== undefined && prior.includes(selector)) continue;
							add(record.commit, file.path);
							break;
						}
					}
				}
			}
		}
	}
	const ordered = [...findings.values()].sort((a, b) => a.commit.localeCompare(b.commit) || a.path.localeCompare(b.path));
	return { overall: ordered.length ? "FINDINGS" : "QUIET", findings: ordered,
		receipt: { commits_read: records.length, complete: true }, scope };
}

/** CLI half of `omp-kit mine --patterns`: flags in, presentation envelope out. Exit 5 (receipt incomplete) is not a kit exit class yet. */
/** CLI half of `omp-kit mine --patterns`: flags in, presentation envelope out. Exit 5 (receipt incomplete) is not a kit exit class yet. */
export async function minePatternsCommand(request: { flags: ReadonlyMap<string, string | true> }): Promise<CliResult> {
	const project = request.flags.get("--project"), since = request.flags.get("--since"), until = request.flags.get("--until");
	if (request.flags.has("--all") || typeof since !== "string" || typeof until !== "string") return { code: 2, data: { overall: "NOT_RUN" },
		errors: [{ code: "INVALID_FLAG", message: "mine --patterns needs --since and --until UTC days and does not take --all",
			remediation: "Use omp-kit mine --patterns --project <repo> --since YYYY-MM-DD --until YYYY-MM-DD --json; nothing was read." }], verification: "NOT_RUN" };
	let report;
	try { report = await minePatterns({ since, until, project: typeof project === "string" ? project : process.cwd() }); }
	catch (error) { return { code: 2, data: { overall: "NOT_RUN" },
		errors: [{ code: "INVALID_FLAG", message: error instanceof Error ? error.message : String(error),
			remediation: "Pass UTC days YYYY-MM-DD with --since before --until; nothing was read." }], verification: "NOT_RUN" }; }
	if ("refusal" in report) return { code: 2, data: { overall: "NOT_RUN" }, verification: "NOT_RUN",
		errors: [{ code: report.refusal.code, message: `policy/failure-patterns.jsonl line ${report.refusal.line} is refused`,
			remediation: "Fix the registry line: known fields only, one unique P<number> id, a known detector and a relative enforcement path or gap:<bead>." }] };
	const code = report.overall === "FINDINGS" ? 1 : report.overall === "UNKNOWN" ? 5 : 0;
	return { code: code as CliResult["code"], data: { ...report }, verification: code === 5 ? "UNVERIFIED" : "PERFORMED",
		...(code === 5 ? { errors: [{ code: "PATTERN_RECEIPT_INCOMPLETE", message: "No complete native session receipt covers this project and window, so quiet cannot be claimed",
			remediation: "Point the window at days with sessions for this project, or repair the unreadable session files; rerun." }] } : {}) };
}

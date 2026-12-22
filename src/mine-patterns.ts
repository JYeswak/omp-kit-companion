import { createHash } from "node:crypto";
import { createReadStream, existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import type { CliResult } from "./cli.ts";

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

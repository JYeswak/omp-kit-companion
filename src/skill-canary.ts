/**
 * skill-canary: instrumentation for a manualSkills canary.
 *
 * For an opted-in profile only, `logSkillSearch` records the sanitized query, top five names and scores,
 * fallback code, timestamp, profile and session ID. `canaryReport` joins those rows to transcript reads.
 */
import { mkdirSync, lstatSync, readdirSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import { appendJsonl, readJsonl } from "./kitlib/jsonl.ts";
import { jsonlLines, profileLogsSkillQueries, readsOf } from "./skill-manual.ts";
import { launchProfile, scrubPaths, type FindResult } from "./skill-find.ts";
import { createCcCredentialScreen, type CcCredentialScreen } from "./cc-credentials.ts";
import credentialCatalog from "./cc-credential-shapes.v1.json";
import secretOutputPolicy from "./secret-output-policy.v1.json";

export const LOG_BYTES_MAX = 8 * 1024 * 1024;
const TS_PATTERN = /"timestamp":"([^"]+)"/;
const MAX_LOG_QUERY_CHARS = 600;
const assignment = secretOutputPolicy.replay_patterns.GENERIC_ASSIGNMENT;
const secretAssignment = new RegExp(assignment.pattern, assignment.flags.replace("g", ""));
let screenCredential: CcCredentialScreen | undefined;

export type SearchRow = {
	ts: string;
	profile: string;
	session: string;
	query: string;
	top: { name: string; score: number }[];
	mode: string;
	/** Reason embeddings were not used (an `EMBED_*` code), or null. */
	fallback: string | null;
};

export function stateRoot(env: NodeJS.ProcessEnv = process.env): string {
	const base = env.XDG_STATE_HOME && isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : join(env.HOME ?? homedir(), ".local", "state");
	return join(base, "omp-kit");
}

export const queryLogPath = (env: NodeJS.ProcessEnv = process.env): string => join(stateRoot(env), "skill-search", "queries.jsonl");

/** The `EMBED_*` code out of a fallback note; the rest of the note is not logged. */
export function fallbackCode(note: string | undefined): string | null {
	if (!note) return null;
	return /^(EMBED_[A-Z_]+|disabled by --bm25)/.exec(note)?.[1] ?? "EMBED_FAILED";
}

/** One nonwaiting lock attempt; dropped rows are counted by the caller, never retried. */
export async function logSkillSearch(query: string, result: FindResult, note: string | undefined, session: string | undefined, env: NodeJS.ProcessEnv = process.env, now: Date = new Date()): Promise<"off" | "appended" | "dropped"> {
	const profile = launchProfile(env, process.argv);
	const home = env.HOME ?? homedir();
	if (!profile || profile === "default" || !isAbsolute(home) || !profileLogsSkillQueries(home, profile, env.PI_CODING_AGENT_DIR)) return "off";
	if (!session) return "dropped";
	try {
		const root = stateRoot(env), logDir = join(root, "skill-search");
		mkdirSync(logDir, { recursive: true, mode: 0o700 });
		const dir = lstatSync(logDir);
		if (!dir.isDirectory() || dir.uid !== process.getuid?.() || (dir.mode & 0o077) !== 0) return "dropped";
		screenCredential ??= createCcCredentialScreen(credentialCatalog);
		// The shared screen returns only a shape ID, not safe spans. Never retain any part of a flagged query.
		const safeQuery = query.length > MAX_LOG_QUERY_CHARS || secretAssignment.test(query) || screenCredential(query) !== null ? "<redacted>" : scrubPaths(query);
		const row: SearchRow = {
			ts: now.toISOString(), profile, session, query: safeQuery,
			top: result.hits.slice(0, 5).map(hit => ({ name: hit.name, score: hit.score })), mode: result.mode, fallback: fallbackCode(note),
		};
		await appendJsonl(queryLogPath(env), state => {
			if (state.size >= LOG_BYTES_MAX) throw new Error("skill-search log is full");
			return row;
		}, { deadline_s: 0, mode: 0o600, enforceMode: true, state_dir: root });
		return "appended";
	} catch { return "dropped"; }
}

function isRow(value: unknown): value is SearchRow {
	if (typeof value !== "object" || value === null) return false;
	const row = value as Record<string, unknown>;
	return typeof row.ts === "string" && typeof row.profile === "string" && typeof row.session === "string" && typeof row.query === "string" && Array.isArray(row.top);
}

export function readSearchLog(env: NodeJS.ProcessEnv = process.env, sinceMs = 0, profile = launchProfile(env, []) ?? "default"): SearchRow[] {
	const read = readJsonl(queryLogPath(env), { maxBytes: LOG_BYTES_MAX * 2 });
	return read.rows.filter(isRow).filter(row => row.profile === profile && Date.parse(row.ts) >= sinceMs);
}

export type SessionReads = { session: string; reads: { name: string; ms: number }[] };

/** Inventory transcripts even when they have no eligible reads; the mtime window limits read mining, not identity. */
export function scanSessionReads(roots: readonly string[], sinceMs: number, known: ReadonlySet<string>, deadlineMs = 120_000): { sessions: SessionReads[]; files: number; truncated: boolean } {
	const sessions: SessionReads[] = [];
	const started = performance.now();
	let truncated = false, scanned = 0;
	const walk = (dir: string, depth: number): void => {
		let names: string[];
		try { names = readdirSync(dir).sort(); } catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") truncated = true;
			return;
		}
		for (const name of names) {
			if (performance.now() - started > deadlineMs) { truncated = true; return; }
			const path = join(dir, name);
			let stat;
			try { stat = lstatSync(path); } catch { truncated = true; continue; }
			if (stat.isSymbolicLink()) continue;
			if (stat.isDirectory()) {
				if (depth < 4) walk(path, depth + 1); else truncated = true;
				continue;
			}
			if (!stat.isFile() || !name.endsWith(".jsonl")) continue;
			scanned += 1;
			let session = basename(path, ".jsonl");
			let first = true;
			const reads: SessionReads["reads"] = [];
			try {
				for (const line of jsonlLines(path, 64 * 1024)) {
					if (first) {
						first = false;
						let header: unknown;
						try { header = JSON.parse(line); } catch { /* legacy transcript without a header */ }
						const hasHeader = header !== null && typeof header === "object" && "type" in header && header.type === "session" && "id" in header && typeof header.id === "string";
						if (hasHeader) session = header.id;
						if (stat.mtimeMs < sinceMs) break;
						if (hasHeader) continue;
					}
					if (performance.now() - started > deadlineMs) { truncated = true; break; }
					const names = readsOf(line);
					if (names.length === 0) continue;
					const ms = Date.parse(TS_PATTERN.exec(line)?.[1] ?? "");
					if (Number.isNaN(ms) || ms < sinceMs) continue;
					for (const name of names) if (known.has(name)) reads.push({ name, ms });
				}
			} catch { truncated = true; continue; }
			sessions.push({ session, reads });
		}
	};
	for (const root of roots) walk(root, 0);
	return { sessions, files: scanned, truncated };
}

export type CanaryReport = {
	searches: number;
	sessions_with_search: number;
	searches_per_session: { mean: number; max: number };
	/** A search is converted when a read of one of its top-5 hits follows it in the same session before the next search. */
	searches_without_read: { count: number; rate: number };
	fallbacks: Record<string, number>;
	hidden_skills: number;
	hidden_reads: { via_search: number; by_name: number };
	/** Hidden skills read in a session that never searched: the agent knew the name, or a rule named it. */
	hidden_reads_without_any_search: { name: string; reads: number; sessions: number }[];
	log_sessions_without_transcript: number | null;
};

const round2 = (value: number): number => Math.round(value * 100) / 100;

export function canaryReport(searches: readonly SearchRow[], transcripts: readonly SessionReads[], hidden: ReadonlySet<string>, inventoryComplete = true): CanaryReport {
	const bySession = new Map<string, SearchRow[]>();
	for (const row of searches) (bySession.get(row.session) ?? bySession.set(row.session, []).get(row.session)!).push(row);
	for (const rows of bySession.values()) rows.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
	const readsBySession = new Map<string, { name: string; ms: number }[]>(transcripts.map(item => [item.session, [...item.reads].sort((a, b) => a.ms - b.ms)]));
	let withoutRead = 0, viaSearch = 0, byName = 0;
	const fallbacks: Record<string, number> = {};
	const unsearched = new Map<string, { reads: number; sessions: Set<string> }>();
	for (const [session, rows] of bySession) {
		const reads = readsBySession.get(session) ?? [];
		rows.forEach((row, index) => {
			const end = index + 1 < rows.length ? Date.parse(rows[index + 1]!.ts) : Infinity;
			const names = new Set(row.top.map(hit => hit.name));
			if (!reads.some(read => read.ms >= Date.parse(row.ts) && read.ms < end && names.has(read.name))) withoutRead += 1;
			if (row.fallback) fallbacks[row.fallback] = (fallbacks[row.fallback] ?? 0) + 1;
		});
	}
	for (const item of transcripts) {
		const rows = bySession.get(item.session) ?? [];
		for (const read of item.reads) {
			if (!hidden.has(read.name)) continue;
			if (rows.some(row => Date.parse(row.ts) <= read.ms && row.top.some(hit => hit.name === read.name))) { viaSearch += 1; continue; }
			byName += 1;
			if (rows.length === 0) {
				const entry = unsearched.get(read.name) ?? { reads: 0, sessions: new Set<string>() };
				entry.reads += 1;
				entry.sessions.add(item.session);
				unsearched.set(read.name, entry);
			}
		}
	}
	const counts = [...bySession.values()].map(rows => rows.length);
	return {
		searches: searches.length, sessions_with_search: bySession.size,
		searches_per_session: { mean: counts.length ? round2(searches.length / counts.length) : 0, max: Math.max(0, ...counts) },
		searches_without_read: { count: withoutRead, rate: searches.length ? round2(withoutRead / searches.length) : 0 },
		fallbacks, hidden_skills: hidden.size, hidden_reads: { via_search: viaSearch, by_name: byName },
		hidden_reads_without_any_search: [...unsearched].map(([name, entry]) => ({ name, reads: entry.reads, sessions: entry.sessions.size })).sort((a, b) => b.reads - a.reads || (a.name < b.name ? -1 : 1)),
		log_sessions_without_transcript: inventoryComplete ? [...bySession.keys()].filter(session => !readsBySession.has(session)).length : null,
	};
}

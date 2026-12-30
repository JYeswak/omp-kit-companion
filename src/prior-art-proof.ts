/**
 * PRIORARTPROOF1 (ompkit-p153u): the prior-art block is evidence the kit checks.
 *
 * A search receipt is a tool-written bead comment carrying the search couplet
 * (sources, queries, hit counts, top hits, time) sealed by sha256. Claims must
 * cite a fresh receipt id from the same bead, quoted source lines are fetched
 * and matched, cited commands must appear in a receipt or the claiming seat's
 * transcript, and a BUILD / large EXTEND claim needs a non-author blind
 * second-search receipt whose ADOPT/EXTEND misses the author answered.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { run } from "./kitlib/run.ts";

export const PRIOR_ART_RECEIPT_MARKER = "PRIORARTPROOF1-RECEIPT";
export const PRIOR_ART_ANSWER_MARKER = "PRIORARTPROOF1-ANSWER";
export const PRIOR_ART_RECEIPT_MAX_AGE_DAYS = 14;

export type PriorArtSourceStatus = "ok" | "empty" | "failed";

export interface PriorArtSourceReceipt {
	source: string;
	query: string;
	status: PriorArtSourceStatus;
	hits: number;
	top_hits: string[];
	command?: string;
	error?: string;
}

export interface PriorArtMiss {
	id?: string;
	decision: "ADOPT" | "EXTEND";
	candidate: string;
	detail?: string;
}

export interface PriorArtReceipt {
	schema: 1;
	kind: "search" | "blind";
	receipt_id: string;
	bead: string;
	author: string;
	created_at: string;
	queries: string[];
	sources: PriorArtSourceReceipt[];
	sha256: string;
	brief?: string;
	misses?: PriorArtMiss[];
}

export interface PriorArtCommentInput {
	text?: string;
	body?: string;
	author?: string;
	created_at?: string;
	createdAt?: string;
	timestamp?: string;
}

export interface ParsedPriorArtReceipt {
	receipt: PriorArtReceipt;
	outerAuthor: string | null;
}

export interface PriorArtExecResult {
	rc: number | null;
	stdout: string;
	stderr: string;
	timed_out?: boolean;
}

export type PriorArtExec = (argv: string[], options?: { cwd?: string; env?: Record<string, string>; deadlineS?: number }) => Promise<PriorArtExecResult>;

export interface PriorArtSearchOptions {
	bead: string;
	title: string;
	description: string;
	actor: string;
	cwd: string;
	kind?: "search" | "blind";
	terms?: string[];
	misses?: PriorArtMiss[];
	env?: Record<string, string | undefined>;
	exec?: PriorArtExec;
	now?: Date;
	deadlineS?: number;
}

export interface PriorArtFetchResponse {
	ok: boolean;
	status: number;
	text(): Promise<string>;
}

export type PriorArtFetcher = (url: string, init?: { signal?: AbortSignal }) => Promise<PriorArtFetchResponse>;

export interface PriorArtClaimInput {
	beadId: string;
	description: string;
	comments: PriorArtCommentInput[];
	actor: string;
	env?: Record<string, string | undefined>;
	now?: Date;
	transcripts?: string[];
}

export interface PriorArtClaimFinding {
	code: string;
	detail: string;
	remedy: string;
}

const STOPWORDS: Record<string, true> = {
	a: true, an: true, the: true, and: true, or: true, but: true, if: true, then: true, else: true,
	when: true, at: true, by: true, for: true, with: true, about: true, into: true, through: true,
	during: true, before: true, after: true, above: true, below: true, to: true, from: true,
	up: true, down: true, in: true, out: true, on: true, off: true, over: true, under: true,
	again: true, further: true, once: true, here: true, there: true, where: true, why: true,
	how: true, all: true, any: true, both: true, each: true, few: true, more: true, most: true,
	other: true, some: true, such: true, nor: true, not: true, only: true, own: true, same: true,
	than: true, too: true, very: true, can: true, will: true, just: true, should: true, now: true,
	is: true, are: true, was: true, were: true, be: true, been: true, being: true, have: true,
	has: true, had: true, do: true, does: true, did: true, would: true, could: true, may: true,
	might: true, must: true, shall: true, this: true, that: true, these: true, those: true,
	within: true, without: true, between: true, among: true, per: true, via: true,
};

const PRIOR_ART_KEYS = ["goal", "native", "existing", "decision", "best", "what", "why"] as const;
type PriorArtKey = typeof PRIOR_ART_KEYS[number];

export function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(",")}]`;
	if (value !== null && typeof value === "object") {
		const record = value as Record<string, unknown>;
		const keys = Object.keys(record).filter(key => record[key] !== undefined).sort();
		return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
	}
	return JSON.stringify(value);
}

export function sha256Hex(text: string): string {
	return createHash("sha256").update(text, "utf8").digest("hex");
}

export function receiptIdForSha(sha256: string): string {
	return `par-${sha256.slice(0, 12)}`;
}

export function createPriorArtReceipt(input: {
	kind: "search" | "blind";
	bead: string;
	author: string;
	queries: string[];
	sources: PriorArtSourceReceipt[];
	now?: Date;
	brief?: string;
	misses?: PriorArtMiss[];
}): PriorArtReceipt {
	const body: Record<string, unknown> = {
		schema: 1,
		kind: input.kind,
		bead: input.bead,
		author: input.author,
		created_at: (input.now ?? new Date()).toISOString(),
		queries: input.queries,
		sources: input.sources,
	};
	if (input.brief !== undefined) body.brief = input.brief;
	if (input.misses !== undefined) body.misses = input.misses;
	const sha256 = sha256Hex(canonicalJson(body));
	const receipt = { ...body, receipt_id: receiptIdForSha(sha256), sha256 } as unknown as PriorArtReceipt;
	return receipt;
}

export function formatPriorArtReceiptComment(receipt: PriorArtReceipt): string {
	return `${PRIOR_ART_RECEIPT_MARKER} ${JSON.stringify(receipt)}`;
}

function commentText(comment: PriorArtCommentInput): string {
	if (typeof comment.text === "string") return comment.text;
	if (typeof comment.body === "string") return comment.body;
	return "";
}

function commentAuthor(comment: PriorArtCommentInput): string | null {
	if (typeof comment.author === "string" && comment.author.trim()) return comment.author.trim();
	return null;
}

function commentTime(comment: PriorArtCommentInput): string | null {
	for (const value of [comment.created_at, comment.createdAt, comment.timestamp]) {
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return null;
}

function validateReceiptObject(value: unknown): PriorArtReceipt | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	if (record.schema !== 1 || (record.kind !== "search" && record.kind !== "blind")) return null;
	if (typeof record.receipt_id !== "string" || typeof record.sha256 !== "string") return null;
	if (typeof record.bead !== "string" || typeof record.author !== "string" || typeof record.created_at !== "string") return null;
	if (!Array.isArray(record.queries) || !Array.isArray(record.sources)) return null;
	const { sha256, receipt_id: declaredId, ...body } = record;
	if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) return null;
	if (sha256Hex(canonicalJson(body)) !== sha256) return null;
	if (declaredId !== record.receipt_id) return null;
	if (record.receipt_id !== receiptIdForSha(sha256)) return null;
	for (const source of record.sources) {
		if (!source || typeof source !== "object" || Array.isArray(source)) return null;
		const row = source as Record<string, unknown>;
		if (typeof row.source !== "string" || typeof row.query !== "string") return null;
		if (row.status !== "ok" && row.status !== "empty" && row.status !== "failed") return null;
		if (typeof row.hits !== "number" || !Array.isArray(row.top_hits)) return null;
	}
	return record as unknown as PriorArtReceipt;
}

export function parsePriorArtReceipts(comments: readonly PriorArtCommentInput[]): ParsedPriorArtReceipt[] {
	const receipts: ParsedPriorArtReceipt[] = [];
	for (const comment of comments) {
		const text = commentText(comment);
		let offset = 0;
		while (offset < text.length) {
			const at = text.indexOf(PRIOR_ART_RECEIPT_MARKER, offset);
			if (at < 0) break;
			const rest = text.slice(at + PRIOR_ART_RECEIPT_MARKER.length).trimStart();
			const lineEnd = rest.indexOf("\n");
			const candidate = (lineEnd < 0 ? rest : rest.slice(0, lineEnd)).trim();
			offset = at + PRIOR_ART_RECEIPT_MARKER.length;
			if (!candidate.startsWith("{")) continue;
			try {
				const parsed = JSON.parse(candidate) as unknown;
				const receipt = validateReceiptObject(parsed);
				if (receipt) receipts.push({ receipt, outerAuthor: commentAuthor(comment) });
			} catch { /* a malformed marker line is ignored, not treated as a receipt */ }
		}
	}
	return receipts;
}

function freshDays(createdAt: string, now: Date): number | null {
	const time = Date.parse(createdAt);
	if (!Number.isFinite(time)) return null;
	const ageMs = now.getTime() - time;
	if (ageMs < -5 * 60_000) return null;
	return ageMs / 86_400_000;
}

function isFresh(createdAt: string, now: Date): boolean {
	const days = freshDays(createdAt, now);
	return days !== null && days <= PRIOR_ART_RECEIPT_MAX_AGE_DAYS;
}

export function parsePriorArtBlock(description: string): Partial<Record<PriorArtKey, string>> {
	const fields: Partial<Record<PriorArtKey, string>> = {};
	const lines = description.split(/\r?\n/);
	let current: PriorArtKey | null = null;
	const buffers: Record<string, string[]> = {};
	for (const line of lines) {
		const match = /^\s*(?:[-*>]\s*)?([A-Za-z]+)\s*:\s*(.*)$/.exec(line);
		const key = match?.[1]?.toLowerCase() as PriorArtKey | undefined;
		if (key && (PRIOR_ART_KEYS as readonly string[]).includes(key)) {
			current = key;
			buffers[key] = [match?.[2] ?? ""];
		} else if (current) {
			buffers[current]!.push(line);
		}
	}
	for (const key of PRIOR_ART_KEYS) {
		if (buffers[key]) fields[key] = buffers[key]!.join("\n").trim();
	}
	return fields;
}

function keywordsFrom(text: string, limit = 6): string[] {
	const words: string[] = [];
	const seen = new Set<string>();
	for (const match of text.matchAll(/[A-Za-z0-9][A-Za-z0-9_.-]{2,}/g)) {
		const word = match[0].toLowerCase().replace(/^[-.]+|[-.]+$/g, "");
		if (word.length < 3 || STOPWORDS[word] || seen.has(word)) continue;
		seen.add(word);
		words.push(word);
		if (words.length >= limit) break;
	}
	return words;
}

export function priorArtBrief(title: string, description: string): { title: string; what: string; why: string; text: string } {
	const block = parsePriorArtBlock(description);
	const what = (block.what ?? "").trim();
	const why = (block.why ?? "").trim();
	const text = [`Title: ${title.trim()}`, what ? `WHAT: ${what}` : "", why ? `WHY: ${why}` : ""].filter(Boolean).join("\n");
	return { title: title.trim(), what, why, text };
}

function priorArtQueries(title: string, description: string, terms: string[], kind: "search" | "blind"): { queries: string[]; primary: string; pattern: string } {
	const brief = priorArtBrief(title, description);
	const extra = kind === "blind" ? [] : terms.map(term => term.trim()).filter(Boolean);
	const keywords = keywordsFrom(`${brief.title} ${brief.what} ${brief.why} ${extra.join(" ")}`, 6);
	const titleWords = keywordsFrom(brief.title, 4);
	const primary = [brief.title, ...keywords, ...extra].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
	const queries = [...new Set([primary, brief.title, ...extra].filter(Boolean))];
	const pattern = [...new Set([...titleWords, ...keywords])].slice(0, 6).map(escapeRegex).join("|") || escapeRegex(brief.title);
	return { queries, primary, pattern };
}

function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function envRecord(env?: Record<string, string | undefined>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (typeof value === "string") out[key] = value;
	for (const [key, value] of Object.entries(env ?? {})) if (typeof value === "string") out[key] = value;
	return out;
}

export function defaultPriorArtExec(env?: Record<string, string | undefined>): PriorArtExec {
	const childEnv = envRecord(env);
	return async (argv, options = {}) => {
		try {
			const result = await run(argv, {
				cwd: options.cwd,
				env: { ...childEnv, ...(options.env ?? {}) },
				deadline_s: options.deadlineS ?? 3,
				max_output_bytes: 64 * 1024,
			});
			return {
				rc: result.rc,
				stdout: new TextDecoder().decode(result.stdout),
				stderr: new TextDecoder().decode(result.stderr),
				timed_out: result.timed_out,
			};
		} catch (error) {
			return { rc: null, stdout: "", stderr: error instanceof Error ? error.message : String(error), timed_out: false };
		}
	};
}

function labelFromItem(item: unknown): string | null {
	if (typeof item === "string") return item.trim() || null;
	if (typeof item === "number" || typeof item === "boolean") return String(item);
	if (!item || typeof item !== "object" || Array.isArray(item)) return null;
	const record = item as Record<string, unknown>;
	const parts: string[] = [];
	const add = (value: unknown) => {
		if (typeof value === "string" && value.trim() && !parts.some(part => part.includes(value.trim()))) parts.push(value.trim());
	};
	add(record.title);
	add(record.name);
	add(record.fullName);
	add(record.full_name);
	add(record.repository);
	add(record.path);
	add(record.locator);
	add(record.url);
	add(record.id);
	add(record.description);
	if (parts.length === 0) return null;
	return parts.slice(0, 3).join(" — ").slice(0, 300);
}

function parseHits(stdout: string, format: "json" | "lines" | "patterns"): { hits: number; top_hits: string[]; match: boolean } {
	if (format === "json") {
		const text = stdout.trim();
		if (!text) return { hits: 0, top_hits: [], match: true };
		try {
			let value: unknown = JSON.parse(text);
			if (value && typeof value === "object" && !Array.isArray(value)) {
				const record = value as Record<string, unknown>;
				for (const key of ["issues", "results", "hits", "items", "data", "repos", "rows"]) {
					if (Array.isArray(record[key])) { value = record[key]; break; }
				}
			}
			if (Array.isArray(value)) {
				const labels = value.map(labelFromItem).filter((item): item is string => item !== null);
				return { hits: value.length, top_hits: labels.slice(0, 5), match: true };
			}
			const label = labelFromItem(value);
			return { hits: label ? 1 : 0, top_hits: label ? [label] : [], match: true };
		} catch {
			const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
			return { hits: lines.length, top_hits: lines.slice(0, 5).map(line => line.slice(0, 300)), match: true };
		}
	}
	const lines = stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
	return { hits: lines.length, top_hits: lines.slice(0, 5).map(line => line.slice(0, 300)), match: true };
}

function failedSource(source: string, query: string, command: string, error: string): PriorArtSourceReceipt {
	return { source, query, status: "failed", hits: 0, top_hits: [], command, error: error.slice(0, 240) };
}

async function runCommandSource(input: {
	name: string;
	query: string;
	argv: string[];
	cwd: string;
	env?: Record<string, string | undefined>;
	exec: PriorArtExec;
	deadlineS: number;
	format?: "json" | "lines";
	filterKeywords?: string[];
}): Promise<PriorArtSourceReceipt> {
	const command = input.argv.join(" ");
	let result: PriorArtExecResult;
	try {
		result = await input.exec(input.argv, { cwd: input.cwd, deadlineS: input.deadlineS });
	} catch (error) {
		return failedSource(input.name, input.query, command, error instanceof Error ? error.message : String(error));
	}
	if (result.timed_out) return failedSource(input.name, input.query, command, "timed out");
	if (result.rc !== 0) {
		const reason = (result.stderr || result.stdout || `exit ${String(result.rc)}`).trim();
		return failedSource(input.name, input.query, command, reason);
	}
	let stdout = result.stdout;
	if (input.filterKeywords && input.filterKeywords.length > 0) {
		const lowered = input.filterKeywords.map(keyword => keyword.toLowerCase());
		stdout = stdout.split(/\r?\n/).filter(line => {
			const lower = line.toLowerCase();
			return lowered.some(keyword => lower.includes(keyword));
		}).join("\n");
	}
	const parsed = parseHits(stdout, input.format ?? "json");
	if (parsed.hits === 0) return { source: input.name, query: input.query, status: "empty", hits: 0, top_hits: [], command };
	return { source: input.name, query: input.query, status: "ok", hits: parsed.hits, top_hits: parsed.top_hits, command };
}

function skillIndexSource(query: string, env: Record<string, string | undefined>, fallbackExec: PriorArtExec, cwd: string): Promise<PriorArtSourceReceipt> {
	const home = env.HOME || process.env.HOME || "";
	const roots = [
		env.OMP_KIT_SKILLS_DIR,
		...(env.OMP_KIT_SKILLS_DIRS ?? "").split(delimiter),
		join(home, ".agents", "skills"),
		join(home, ".omp", "agent", "skills"),
	].filter((value): value is string => typeof value === "string" && value.trim() !== "");
	const keywords = keywordsFrom(query, 6);
	const command = "skill-index";
	const matches: string[] = [];
	for (const root of roots) {
		let names: string[];
		try {
			names = readdirSync(root);
		} catch {
			continue;
		}
		for (const name of names.slice(0, 2000)) {
			const lower = name.toLowerCase();
			if (keywords.length > 0 && !keywords.some(keyword => lower.includes(keyword))) continue;
			matches.push(`skill:${name}`);
			if (matches.length >= 5) break;
		}
		if (matches.length >= 5) break;
	}
	if (matches.length > 0) return Promise.resolve({ source: "skill-index", query, status: "ok", hits: matches.length, top_hits: matches, command });
	if (roots.length === 0) return Promise.resolve(failedSource("skill-index", query, command, "no skills directory configured"));
	return Promise.resolve({ source: "skill-index", query, status: "empty", hits: 0, top_hits: [], command });
}

export async function runPriorArtSearch(options: PriorArtSearchOptions): Promise<PriorArtReceipt> {
	const kind = options.kind ?? "search";
	const brief = priorArtBrief(options.title, options.description);
	const { queries, primary, pattern } = priorArtQueries(options.title, options.description, options.terms ?? [], kind);
	const exec = options.exec ?? defaultPriorArtExec(options.env);
	const deadlineS = options.deadlineS ?? 3;
	const env = options.env ?? {};
	const keywordList = keywordsFrom(`${brief.title} ${brief.what} ${brief.why}`, 6);
	const trackerDirs = [options.cwd];
	for (const extra of (env.OMP_KIT_PRIOR_ART_TRACKERS ?? "").split(delimiter).map(value => value.trim()).filter(Boolean)) {
		if (!trackerDirs.includes(extra)) trackerDirs.push(extra);
	}
	const sources: Promise<PriorArtSourceReceipt>[] = [
		runCommandSource({ name: "cass", query: primary, argv: ["cass", "search", primary, "--limit", "5", "--json"], cwd: options.cwd, env, exec, deadlineS }),
		...trackerDirs.map((dir, index) => runCommandSource({
			name: index === 0 ? "beads" : `beads:${dir.split("/").filter(Boolean).at(-1) ?? String(index)}`,
			query: primary,
			argv: ["br", "search", primary, "--json", "--limit", "5"],
			cwd: dir,
			env,
			exec,
			deadlineS,
		})),
		runCommandSource({ name: "code", query: primary, argv: ["rg", "-l", "--max-count", "1", "-g", "!node_modules/**", "-g", "!.git/**", pattern, "."], cwd: options.cwd, env, exec, deadlineS, format: "lines" }),
		runCommandSource({ name: "ripwire", query: primary, argv: ["ripwire", "--for", primary], cwd: options.cwd, env, exec, deadlineS, format: "lines" }),
		skillIndexSource(primary, env, exec, options.cwd),
		runCommandSource({ name: "jsm", query: primary, argv: ["jsm", "search", primary, "--json"], cwd: options.cwd, env, exec, deadlineS }),
		runCommandSource({ name: "man", query: primary, argv: ["man", "-k", primary], cwd: options.cwd, env, exec, deadlineS, format: "lines" }),
		runCommandSource({ name: "brew", query: primary, argv: ["brew", "list", "--formula"], cwd: options.cwd, env, exec, deadlineS, format: "lines", filterKeywords: keywordList }),
		runCommandSource({ name: "gh-repos", query: primary, argv: ["gh", "search", "repos", primary, "--json", "fullName,description", "--limit", "5"], cwd: options.cwd, env, exec, deadlineS }),
		runCommandSource({ name: "gh-code", query: primary, argv: ["gh", "search", "code", primary, "--json", "path,repository", "--limit", "5"], cwd: options.cwd, env, exec, deadlineS }),
		runCommandSource({ name: "gh-issues", query: primary, argv: ["gh", "search", "issues", primary, "--json", "title,url,repository", "--limit", "5"], cwd: options.cwd, env, exec, deadlineS }),
		runCommandSource({ name: "gh-dicklesworthstone", query: `${primary} user:Dicklesworthstone`, argv: ["gh", "search", "repos", `${primary} user:Dicklesworthstone`, "--json", "fullName,description", "--limit", "5"], cwd: options.cwd, env, exec, deadlineS }),
		runCommandSource({ name: "npm", query: primary, argv: ["npm", "search", primary, "--json", "--searchlimit=5"], cwd: options.cwd, env, exec, deadlineS }),
		runCommandSource({ name: "crates", query: primary, argv: ["cargo", "search", primary, "--limit", "5"], cwd: options.cwd, env, exec, deadlineS, format: "lines" }),
		runCommandSource({ name: "pypi", query: keywordList[0] ?? primary, argv: ["curl", "-fsS", "--max-time", "2", `https://pypi.org/pypi/${encodeURIComponent(keywordList[0] ?? primary)}/json`], cwd: options.cwd, env, exec, deadlineS }),
	];
	const results = await Promise.all(sources);
	const misses: PriorArtMiss[] | undefined = kind === "blind" ? (options.misses ?? []) : undefined;
	const receipt = createPriorArtReceipt({
		kind,
		bead: options.bead,
		author: options.actor,
		queries,
		sources: results,
		now: options.now,
		...(kind === "blind" ? { brief: brief.text, misses } : {}),
	});
	return receipt;
}

export async function postPriorArtReceipt(input: {
	cwd: string;
	bead: string;
	actor: string;
	receipt: PriorArtReceipt;
	env?: Record<string, string | undefined>;
	exec?: PriorArtExec;
}): Promise<{ ok: boolean; error: string | null }> {
	const exec = input.exec ?? defaultPriorArtExec(input.env);
	let result: PriorArtExecResult;
	try {
		result = await exec(["br", "--db", join(input.cwd, ".beads", "beads.db"), "comments", "add", input.bead, "--message", formatPriorArtReceiptComment(input.receipt), "--actor", input.actor, "--json"], { cwd: input.cwd, deadlineS: 15 });
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
	if (result.rc !== 0) return { ok: false, error: (result.stderr || result.stdout || `br comments add exited ${String(result.rc)}`).trim().slice(0, 300) };
	return { ok: true, error: null };
}

function isTrivialField(value: string): boolean {
	const trimmed = value.trim().toLowerCase();
	if (!trimmed) return true;
	if (/\b(par-[0-9a-f]{12})\b/.test(trimmed)) return false;
	if (/https?:\/\//.test(trimmed)) return false;
	if (/(^|\s)(rg|git|br|bun|node|npm|python3?|sh|bash|omp-kit|jsm|cass|gh|jq|curl|grep|sed|awk|man|brew|cargo|ripwire|ovnfs|tern|am|eb|sbh)\b/.test(trimmed)) return false;
	if (/(`[^`]+`|\S+\s+--?[a-z])/i.test(trimmed)) return false;
	return /^(?:none\b|n\/a\b|nothing\b|no\b|not\b|fixture\b|-)/.test(trimmed);
}

function extractCitedCommands(text: string): string[] {
	const commands: string[] = [];
	const add = (value: string) => {
		const normalized = value.trim().replace(/^[$>]\s*/, "").replace(/\s+/g, " ");
		if (normalized.length < 3) return;
		if (/^https?:\/\//i.test(normalized)) return;
		if (/^par-[0-9a-f]{12}$/i.test(normalized)) return;
		if (!commands.includes(normalized)) commands.push(normalized);
	};
	for (const match of text.matchAll(/`([^`\n]+)`/g)) {
		const candidate = (match[1] ?? "").trim();
		if (candidate && !/^par-[0-9a-f]{12}$/i.test(candidate) && !/^https?:\/\//i.test(candidate)) add(candidate);
	}
	const withoutBackticks = text.replace(/`[^`]*`/g, " ");
	const segments = withoutBackticks.split(/(?:;|\n|\band\b|\bthen\b)/i).map(segment => segment.trim()).filter(Boolean);
	for (const segment of segments) {
		const normalized = segment.replace(/^(?:ran|run|checked|check|used|use|via|with|existing|native|goal|decision|best)\s*:?\s*/i, "").replace(/[.,]+$/, "").trim();
		if (!normalized || /^par-[0-9a-f]{12}$/i.test(normalized) || /^https?:\/\//i.test(normalized)) continue;
		if (/^[a-zA-Z][\w.-]*(?:\s+[^\s]+)+/.test(normalized) && (/(?:^|\s)--?[a-zA-Z]/.test(normalized) || /\s['"`]/.test(normalized) || /\S+\/\S+/.test(normalized) || /^(?:rg|git|br|bun|node|npm|python3?|sh|bash|omp-kit|jsm|cass|gh|jq|curl|grep|sed|awk|man|brew|cargo|ripwire|ovnfs|tern|am|eb|sbh)\b/i.test(normalized))) {
			add(normalized);
		}
	}
	return commands;
}

function normalizeForMatch(value: string): string {
	return value.replace(/\s+/g, " ").trim().toLowerCase();
}

function transcriptTexts(input: PriorArtClaimInput): string[] {
	const texts: string[] = [];
	const paths = new Set<string>();
	for (const path of input.transcripts ?? []) if (path) paths.add(path);
	const env = input.env ?? {};
	for (const key of ["OMP_KIT_SESSION_TRANSCRIPT", "OMP_KIT_SESSION_TRANSCRIPTS"]) {
		const value = env[key];
		if (typeof value === "string") {
			for (const piece of value.split(delimiter)) if (piece.trim()) paths.add(piece.trim());
		}
	}
	for (const path of paths) {
		try {
			const resolved = path.startsWith("~") ? join(process.env.HOME ?? "", path.slice(1)) : path;
			const info = statSync(resolved);
			if (!info.isFile() || info.size > 2 * 1024 * 1024) continue;
			texts.push(readFileSync(resolved, "utf8"));
		} catch { /* an unreadable transcript path contributes nothing */ }
	}
	return texts;
}

function isBuildOrBudgetedExtend(decision: string): boolean {
	const trimmed = decision.trim();
	if (/^\s*[-*]?\s*BUILD\b/i.test(trimmed)) return true;
	if (/^\s*[-*]?\s*EXTEND\b/i.test(trimmed)) {
		const match = /(?:budget\s*[:=]?\s*|over\s+|>\s*)?(\d[\d,]*)\s*(?:lines?|loc)\b/i.exec(trimmed)
			?? /budget\s*[:=]?\s*(\d[\d,]*)\b/i.exec(trimmed);
		if (match) {
			const lines = Number(match[1]!.replace(/,/g, ""));
			if (Number.isFinite(lines) && lines > 300) return true;
		}
	}
	return false;
}

function missIdentifier(miss: PriorArtMiss, index: number): string {
	return miss.id?.trim() || `miss-${index + 1}`;
}

function isMissAnswered(miss: PriorArtMiss, index: number, blind: PriorArtReceipt, comments: readonly PriorArtCommentInput[], authorNames: Set<string>): boolean {
	const id = missIdentifier(miss, index);
	const needles = [id, miss.candidate?.trim() ?? "", miss.detail?.trim() ?? ""].filter(value => value.length > 0).map(value => value.toLowerCase());
	const blindTime = Date.parse(blind.created_at);
	const blindAuthor = blind.author;
	return comments.some(comment => {
		const text = commentText(comment);
		if (!text.includes(PRIOR_ART_ANSWER_MARKER)) return false;
		const author = commentAuthor(comment);
		if (author && author === blindAuthor) return false;
		if (author && authorNames.size > 0 && !authorNames.has(author)) return false;
		const time = Date.parse(commentTime(comment) ?? "");
		if (Number.isFinite(blindTime) && Number.isFinite(time) && time < blindTime) return false;
		const lowered = text.toLowerCase();
		return needles.some(needle => lowered.includes(needle));
	});
}

export function evaluatePriorArtClaim(input: PriorArtClaimInput): PriorArtClaimFinding[] {
	const now = input.now ?? new Date();
	const block = parsePriorArtBlock(input.description);
	const native = block.native ?? "";
	const existing = block.existing ?? "";
	const decision = block.decision ?? "";
	if (!native.trim() && !existing.trim()) return [];
	const buildClaim = isBuildOrBudgetedExtend(decision);
	const substantive = !isTrivialField(native) || !isTrivialField(existing);
	if (!substantive && !buildClaim) return [];
	const findings: PriorArtClaimFinding[] = [];
	const parsed = parsePriorArtReceipts(input.comments);
	const valid = parsed.filter(entry => entry.receipt.bead === input.beadId && isFresh(entry.receipt.created_at, now));
	const searchReceipts = valid.filter(entry => entry.receipt.kind === "search");
	const citedText = `${native}\n${existing}`;
	const citedIds = [...new Set([...citedText.matchAll(/\b(par-[0-9a-f]{12})\b/g)].map(match => match[1]!))];
	const citedSearch = searchReceipts.filter(entry => citedIds.includes(entry.receipt.receipt_id));
	if (substantive) {
		if (citedIds.length === 0) {
			findings.push({
				code: "PRIORARTPROOF_RECEIPT_REQUIRED",
				detail: `NATIVE/EXISTING cite no prior-art receipt id for ${input.beadId}; a hand-written block is not evidence`,
				remedy: `Run omp-kit prior-art search ${input.beadId} --actor ${input.actor || "<seat>"}, then cite the posted par- receipt id in NATIVE/EXISTING`,
			});
		} else if (citedSearch.length === 0) {
			findings.push({
				code: "PRIORARTPROOF_RECEIPT_REQUIRED",
				detail: `NATIVE/EXISTING cite ${citedIds.join(", ")}, but no fresh (<=${PRIOR_ART_RECEIPT_MAX_AGE_DAYS}d) valid search receipt for ${input.beadId} matches`,
				remedy: `Re-run omp-kit prior-art search ${input.beadId} --actor ${input.actor || "<seat>"} and cite the fresh receipt id; never edit a receipt by hand`,
			});
		}
		const commands = extractCitedCommands(citedText);
		const receiptBlob = normalizeForMatch(valid.map(entry => JSON.stringify(entry.receipt)).join("\n"));
		const transcripts = transcriptTexts(input).map(normalizeForMatch);
		for (const command of commands) {
			const needle = normalizeForMatch(command);
			if (receiptBlob.includes(needle)) continue;
			if (transcripts.some(text => text.includes(needle))) continue;
			findings.push({
				code: "PRIORARTPROOF_COMMAND_UNVERIFIED",
				detail: `cited command "${command}" appears in no receipt for ${input.beadId} and no transcript of ${input.actor || "the claiming seat"}`,
				remedy: "Run the command in the prior-art battery or this seat's recorded session, or remove the unverifiable command from NATIVE/EXISTING",
			});
		}
	}
	if (buildClaim) {
		const blindReceipts = valid.filter(entry => entry.receipt.kind === "blind");
		if (blindReceipts.length === 0) {
			findings.push({
				code: "PRIORARTPROOF_BLIND_REQUIRED",
				detail: `DECISION claims ${/EXTEND/i.test(decision) ? "an EXTEND over 300 lines" : "BUILD"} without a fresh blind second-search receipt by a non-author agent`,
				remedy: `Have a non-author seat run omp-kit prior-art blind ${input.beadId} --actor <other-seat> and post the par- receipt`,
			});
		} else {
			const primary = citedSearch[0]?.receipt ?? searchReceipts[0]?.receipt ?? null;
			const latest = [...blindReceipts].sort((a, b) => Date.parse(b.receipt.created_at) - Date.parse(a.receipt.created_at))[0]!;
			const blind = latest.receipt;
			const authorNames = new Set<string>();
			if (input.actor) authorNames.add(input.actor);
			if (primary?.author) authorNames.add(primary.author);
			const badAuthor = !blind.author || blind.author === input.actor || (latest.outerAuthor !== null && latest.outerAuthor === input.actor)
				|| (primary?.author !== undefined && blind.author === primary.author);
			if (badAuthor) {
				findings.push({
					code: "PRIORARTPROOF_BLIND_AUTHOR",
					detail: `blind receipt ${blind.receipt_id} was written by the claiming seat or author (${blind.author || "unknown"}); a blind second search needs a different agent`,
					remedy: "Have a non-author agent run the blind search and post its own receipt; the claimant must not write it",
				});
			}
			const misses = Array.isArray(blind.misses) ? blind.misses : [];
			misses.forEach((miss, index) => {
				if (!miss || (miss.decision !== "ADOPT" && miss.decision !== "EXTEND")) return;
				if (isMissAnswered(miss, index, blind, input.comments, authorNames)) return;
				const id = missIdentifier(miss, index);
				findings.push({
					code: "PRIORARTPROOF_BLIND_MISS_UNANSWERED",
					detail: `blind receipt ${blind.receipt_id} records an unanswered ${miss.decision} miss ${id} (${miss.candidate ?? ""})`,
					remedy: `Answer the miss on the bead with a comment starting ${PRIOR_ART_ANSWER_MARKER} ${id}: ... (by the author) or adopt/extend the candidate before claiming`,
				});
			});
		}
	}
	return findings;
}

export function isPriorArtAnswerComment(text: string): boolean {
	return text.includes(PRIOR_ART_ANSWER_MARKER);
}

export function receiptSourceText(receipt: PriorArtReceipt): string {
	return JSON.stringify(receipt);
}

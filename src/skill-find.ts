/**
 * skill-find: local, dependency-free search over every discovered skill (name, description, trigger phrases).
 *
 * Why this exists: every seat lists the whole installed skill catalog (name + 100-char description each) in
 * its system prompt. The catalog can shrink to a small core only if the rest stays findable. This module is
 * that finder: BM25F over three fields (name tokens, quoted trigger phrases, description) held in memory;
 * no embeddings, no daemon, no network. Prior art was measured first: skill-search-mcp needs qdrant, and
 * its qdrant index was last built 2026-06-09 with the service down, so it cannot serve a seat today.
 *
 * Freshness: the cache stores file stat signatures and stamps for discovered skills roots.
 * Every load checks both file metadata and root membership; any change, or a discovery older than
 * DISCOVERY_TTL_S, rebuilds from the live source. Only a cache for the requested discovery scope
 * can be reused. When live discovery fails, a same-scope fallback is marked `stale: true` with a warning.
 */
// SKILL_FIND_MODULE: plant-parent seam (scripts/plant-parent.sh) — tests/cli/skill-find.test.ts loads this module through process.env.SKILL_FIND_MODULE.
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { YAML } from "bun";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { run } from "./kitlib/run.ts";

export const INDEX_SCHEMA = 2;
export const DISCOVERY_TTL_S = 300;
export const DEFAULT_LIMIT = 5;
export const MAX_LIMIT = 20;
/** Queries longer than this are cut before tokenizing: a task paragraph is a query, a transcript is not. */
export const MAX_QUERY_CHARS = 1200;
const FRONTMATTER_BYTES = 16 * 1024;
const OMP_LIST_DEADLINE_S = 30;
const OMP_LIST_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Ranking parameters, tuned by coordinate descent on the training 70% of the history pairs only
 * (scripts/skill-find-eval.ts --tune; objective recall@3 + MRR on the intent and intent_strict sources);
 * the held-out 30% reports the result. Terms such as "reading" or "guidance" appear in hundreds of
 * descriptions and are already discounted by idf; the name field carries the most weight because a skill's
 * name is the one string its author chose to say what it is.
 */
export type Params = {
	k1: number;
	b: { name: number; phrase: number; desc: number; lead: number };
	w: { name: number; phrase: number; desc: number; lead: number };
	/** Share of the query's own idf mass a hit must cover before `strong` is true. */
	strongConfidence: number;
	/** Distinct query terms scored: the most informative ones, so a pasted paragraph costs what a sentence costs. */
	maxQueryTerms: number;
	/** Reciprocal rank fusion constant: rank r scores 1 / (rrfK + r). */
	rrfK: number;
	/** Weight of the embedding ranking against the BM25F ranking (1). */
	denseWeight: number;
	/** Cosine similarity at which a hybrid answer is strong even when its wording overlap is thin. */
	strongSimilarity: number;
};
export const PARAMS: Params = {
	k1: 2,
	b: { name: 0.6, phrase: 0.8, desc: 0.9, lead: 0.5 },
	w: { name: 5, phrase: 0.5, desc: 1, lead: 0.5 },
	strongConfidence: 0.25,
	maxQueryTerms: 10,
	rrfK: 10,
	denseWeight: 2,
	strongSimilarity: 0.7,
};

export type SkillEntry = {
	readonly name: string;
	readonly description: string;
	readonly file: string;
	readonly source: string;
	/** Quoted trigger phrases from the description plus frontmatter triggers/when_to_use/tags. */
	readonly phrases: readonly string[];
	/** First lines of the SKILL.md body (headings and prose, markdown stripped): the author's own summary of the skill. */
	readonly lead: string;
	readonly mtimeMs: number;
	readonly size: number;
};

export type SkillHit = {
	readonly name: string;
	readonly description: string;
	readonly uri: string;
	/** Raw BM25F sum: comparable only within one query. */
	readonly score: number;
	/** score divided by the query's own best case, 0..1: comparable across queries. */
	readonly confidence: number;
	/** Cosine similarity to the query in hybrid mode; absent for BM25-only. `score` is then the fused rank score. */
	readonly similarity?: number;
};
/** Per-query dense inputs: unit-length document vectors in entry order, and the unit-length query vector. */
export type DenseInput = { readonly docs: readonly Float32Array[]; readonly query: Float32Array };
const FUSE_DEPTH = 50;

export type FindResult = {
	readonly query: string;
	/** False when even the best hit covers too little of the query: say so instead of guessing. */
	readonly strong: boolean;
	/** `bm25` or `hybrid` (BM25F fused with embedding similarity); never silently the first when the second was asked for. */
	readonly mode: "bm25" | "hybrid";
	readonly hits: readonly SkillHit[];
};

const hitOf = (entry: SkillEntry) => ({ name: entry.name, description: oneLine(entry.description), uri: `skill://${entry.name}` });

export class SkillFindError extends Error {
	constructor(readonly code: string, message: string) {
		super(message);
		this.name = "SkillFindError";
	}
}

const STOP = new Set([
	"the", "an", "of", "to", "in", "on", "at", "by", "for", "with", "from", "and", "or", "is", "are", "be", "as", "it", "its",
	"this", "that", "these", "those", "use", "used", "using", "when", "you", "your", "not", "no", "do", "does", "can", "will",
	"should", "must", "any", "all", "if", "so", "we", "our", "my", "me", "into", "than", "then", "also", "via", "per",
	"skill", "skills", "user", "users", "asks", "ask", "need", "needs", "task", "tasks",
]);

function stem(word: string): string {
	if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
	if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);
	if (word.length > 4 && word.endsWith("ed")) return word.slice(0, -2);
	if (word.length > 4 && /(?:ss|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
	if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
	return word;
}

export function tokenize(text: string): string[] {
	const out: string[] = [];
	for (const raw of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
		if (raw.length < 2 || STOP.has(raw)) continue;
		out.push(stem(raw));
	}
	return out;
}

/** Quoted trigger phrases, the dominant description idiom here: Use for 'design an A/B test', 'set up split test'. */
export function quotedPhrases(description: string): string[] {
	const phrases: string[] = [];
	for (const match of description.matchAll(/'([^'\n]{3,80})'|"([^"\n]{3,80})"|\u201c([^\u201d\n]{3,80})\u201d/g)) {
		const phrase = (match[1] ?? match[2] ?? match[3] ?? "").trim();
		if (phrase) phrases.push(phrase);
	}
	return phrases;
}

export const LEAD_CHARS = 600;

/** Text after the frontmatter, markdown punctuation and code fences dropped, cut at LEAD_CHARS. */
export function bodyLead(head: string): string {
	const body = head.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").replace(/```[\s\S]*?(?:```|$)/g, " ");
	return body.replace(/[#>*_`|\[\]()-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, LEAD_CHARS);
}

type Frontmatter = { hide: boolean; phrases: string[]; name?: string; description?: string };

function stringList(value: unknown): string[] {
	if (typeof value === "string") return value.trim() ? [value.trim()] : [];
	if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string" && item.trim() !== "").map(item => item.trim());
	return [];
}

/** SKILL.md head only; a YAML failure falls back to line matching so one bad file never hides a skill. */
export function parseFrontmatter(head: string): Frontmatter {
	const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head)?.[1];
	if (block === undefined) return { hide: false, phrases: [] };
	let data: Record<string, unknown> | null = null;
	try {
		const parsed: unknown = YAML.parse(block);
		if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
	} catch { data = null; }
	if (data === null) {
		const hide = /^(?:hide|disable-model-invocation|disableModelInvocation):\s*true\s*$/im.test(block);
		const description = /^description:\s*(.+)$/m.exec(block)?.[1]?.replace(/^["']|["']$/g, "");
		return { hide, phrases: [], ...(description ? { description } : {}) };
	}
	const flag = (key: string) => data![key] === true || data![key] === "true";
	const phrases = [...stringList(data.triggers), ...stringList(data.when_to_use), ...stringList(data.keywords), ...stringList(data.tags)];
	return {
		hide: flag("hide") || flag("disable-model-invocation") || flag("disableModelInvocation"),
		phrases,
		...(typeof data.name === "string" ? { name: data.name } : {}),
		...(typeof data.description === "string" ? { description: data.description } : {}),
	};
}

function readHead(path: string): string {
	const fd = openSync(path, "r");
	try {
		const buffer = Buffer.alloc(FRONTMATTER_BYTES);
		const bytes = readSync(fd, buffer, 0, FRONTMATTER_BYTES, 0);
		return buffer.toString("utf8", 0, bytes);
	} finally { closeSync(fd); }
}

type Listed = { name: string; description: string; filePath: string; source: string };

/** `omp skill list --json`: keep OMP's provider winners, not its explicit aliases for shadowed skills. */
export function parseSkillList(stdout: string): Listed[] {
	let parsed: unknown;
	try { parsed = JSON.parse(stdout); } catch { throw new SkillFindError("DISCOVERY_FAILED", "omp skill list did not return JSON"); }
	const envelope = typeof parsed === "object" && parsed !== null ? parsed : null;
	const skills = envelope && "skills" in envelope ? envelope.skills : parsed;
	if (!Array.isArray(skills)) throw new SkillFindError("DISCOVERY_FAILED", "omp skill list JSON has no skills array");
	// OMP reports each shadowed alias by its losing file path. Resolve precedence before
	// reading frontmatter: neither YAML fallback nor rank score may re-admit that file.
	let shadowed: Set<string> | undefined;
	if (envelope && "warnings" in envelope && Array.isArray(envelope.warnings)) {
		for (const warning of envelope.warnings) {
			if (typeof warning?.skillPath === "string" && typeof warning.message === "string" && warning.message.startsWith("name collision: ")) {
				(shadowed ??= new Set()).add(warning.skillPath);
			}
		}
	}
	const out: Listed[] = [];
	for (const row of skills) {
		if (typeof row !== "object" || row === null) continue;
		const { name, description, filePath, source } = row as Record<string, unknown>;
		if (typeof name !== "string" || typeof filePath !== "string" || !isAbsolute(filePath) || shadowed?.has(filePath)) continue;
		out.push({ name, description: typeof description === "string" ? description : "", filePath, source: typeof source === "string" ? source : "unknown" });
	}
	return out;
}

/** Discovery runs from `cwd` (default HOME): the index covers user-level skills, not whichever project a seat is in. */
export async function discoverViaOmp(env: NodeJS.ProcessEnv = process.env, cwd: string = homedir()): Promise<Listed[]> {
	const environment: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) if (value !== undefined) environment[key] = value;
	let result;
	try {
		result = await run([env.OMP_KIT_OMP ?? "omp", "skill", "list", "--json"], { deadline_s: OMP_LIST_DEADLINE_S, max_output_bytes: OMP_LIST_MAX_BYTES, env: environment, cwd });
	} catch (error) {
		throw new SkillFindError("DISCOVERY_FAILED", `omp skill list could not run: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (result.rc !== 0 || result.timed_out || result.truncated)
		throw new SkillFindError("DISCOVERY_FAILED", `omp skill list failed (rc ${String(result.rc)}${result.timed_out ? ", timed out" : ""}${result.truncated ? ", output truncated" : ""})`);
	return parseSkillList(Buffer.from(result.stdout).toString("utf8"));
}

/** Directory roots of `<root>/<skill>/SKILL.md`, the layout OMP discovers; for fixtures and `--root`. */
export function scanRoots(roots: readonly string[]): Listed[] {
	const out: Listed[] = [];
	const seen = new Set<string>();
	for (const root of roots) {
		let identity: string;
		try {
			const stat = statSync(root, { bigint: true });
			identity = `${stat.dev}:${stat.ino}`;
		} catch { continue; }
		if (seen.has(identity)) continue;
		seen.add(identity);
		let names: string[];
		try { names = readdirSync(root).sort(); } catch { continue; }
		for (const dir of names) {
			const filePath = join(root, dir, "SKILL.md");
			try { if (!statSync(filePath).isFile()) continue; } catch { continue; }
			let head: string;
			try { head = readHead(filePath); } catch { continue; }
			const front = parseFrontmatter(head);
			out.push({ name: front.name ?? dir, description: front.description ?? "", filePath, source: `root:${basename(root)}` });
		}
	}
	return out;
}

export type Discovery = () => Promise<Listed[]> | Listed[];

/** Skill entries with the stat signature that proves them current; author-hidden skills are left out. */
export function entriesFrom(listed: readonly Listed[]): { entries: SkillEntry[]; excludedHidden: number } {
	const entries: SkillEntry[] = [];
	let excludedHidden = 0;
	for (const skill of listed) {
		let stat;
		let head: string;
		try {
			stat = statSync(skill.filePath);
			head = readHead(skill.filePath);
		} catch { continue; }
		const front = parseFrontmatter(head);
		if (front.hide) { excludedHidden += 1; continue; }
		const description = skill.description || front.description || "";
		entries.push({
			name: skill.name, description: description.replace(/\s+/g, " ").trim(), file: skill.filePath, source: skill.source,
			phrases: [...quotedPhrases(description), ...front.phrases], lead: bodyLead(head), mtimeMs: stat.mtimeMs, size: stat.size,
		});
	}
	entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
	return { entries, excludedHidden };
}

type Posting = { doc: number; tf: number };

export class SkillIndex {
	readonly entries: readonly SkillEntry[];
	readonly #postings = new Map<string, Posting[]>();
	readonly #idf = new Map<string, number>();
	readonly #maxIdf: number;

	readonly #params: Params;

	constructor(entries: readonly SkillEntry[], params: Params = PARAMS) {
		this.entries = entries;
		this.#params = params;
		const n = entries.length;
		const fields = entries.map(entry => {
			const name = tokenize(entry.name), phrase = tokenize(entry.phrases.join(" ")), desc = tokenize(entry.description), lead = tokenize(entry.lead);
			return { name, phrase, desc, lead };
		});
		const avg = {
			name: Math.max(1, fields.reduce((sum, field) => sum + field.name.length, 0) / Math.max(1, n)),
			phrase: Math.max(1, fields.reduce((sum, field) => sum + field.phrase.length, 0) / Math.max(1, n)),
			desc: Math.max(1, fields.reduce((sum, field) => sum + field.desc.length, 0) / Math.max(1, n)),
			lead: Math.max(1, fields.reduce((sum, field) => sum + field.lead.length, 0) / Math.max(1, n)),
		};
		fields.forEach((field, doc) => {
			const weighted = new Map<string, number>();
			for (const key of ["name", "phrase", "desc", "lead"] as const) {
				const norm = 1 - params.b[key] + params.b[key] * field[key].length / avg[key];
				const counts = new Map<string, number>();
				for (const term of field[key]) counts.set(term, (counts.get(term) ?? 0) + 1);
				for (const [term, tf] of counts) weighted.set(term, (weighted.get(term) ?? 0) + params.w[key] * tf / norm);
			}
			for (const [term, tf] of weighted) {
				const list = this.#postings.get(term);
				if (list) list.push({ doc, tf }); else this.#postings.set(term, [{ doc, tf }]);
			}
		});
		for (const [term, list] of this.#postings) this.#idf.set(term, Math.log(1 + (n - list.length + 0.5) / (list.length + 0.5)));
		this.#maxIdf = Math.log(1 + (n + 0.5) / 0.5);
	}

	/** BM25F scores for every entry plus the query's own best case (for the confidence ratio). */
	bm25(query: string): { scores: Float64Array; ceiling: number } {
		const p = this.#params;
		const counts = new Map<string, number>();
		for (const term of tokenize(query.slice(0, MAX_QUERY_CHARS))) counts.set(term, (counts.get(term) ?? 0) + 1);
		const terms = [...counts.keys()]
			.map(term => ({ term, idf: this.#idf.get(term) ?? this.#maxIdf }))
			.sort((a, b) => b.idf - a.idf || (a.term < b.term ? -1 : 1))
			.slice(0, p.maxQueryTerms);
		const scores = new Float64Array(this.entries.length);
		for (const { term, idf } of terms) {
			const list = this.#postings.get(term);
			if (!list) continue;
			for (const { doc, tf } of list) scores[doc]! += idf * tf / (p.k1 + tf);
		}
		return { scores, ceiling: terms.reduce((sum, item) => sum + item.idf, 0) };
	}

	/** Cosine similarity of every entry to the query vector; vectors are unit length, so a dot product. */
	dense(queryVector: Float32Array, docs: readonly Float32Array[]): Float64Array {
		const sims = new Float64Array(this.entries.length);
		for (let doc = 0; doc < sims.length; doc++) {
			const vector = docs[doc];
			if (!vector) continue;
			let dot = 0;
			for (let i = 0; i < vector.length; i++) dot += vector[i]! * queryVector[i]!;
			sims[doc] = dot;
		}
		return sims;
	}

	/** Without `dense`, BM25F alone. With it, reciprocal rank fusion of the BM25F and cosine rankings. */
	search(query: string, limit = DEFAULT_LIMIT, dense?: DenseInput): FindResult {
		const p = this.#params;
		const count = Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit)));
		const { scores, ceiling } = this.bm25(query);
		const byName = (a: number, b: number) => (this.entries[a]!.name < this.entries[b]!.name ? -1 : 1);
		const ranked = (values: Float64Array) => [...values.keys()].filter(doc => values[doc]! > 0).sort((a, b) => values[b]! - values[a]! || byName(a, b));
		const confidence = (doc: number) => round(ceiling > 0 ? Math.min(1, scores[doc]! / ceiling) : 0);
		if (!dense) {
			const hits = ranked(scores).slice(0, count).map((doc): SkillHit => ({ ...hitOf(this.entries[doc]!), score: round(scores[doc]!), confidence: confidence(doc) }));
			return { query, strong: hits.length > 0 && hits[0]!.confidence >= p.strongConfidence, mode: "bm25", hits };
		}
		const sims = this.dense(dense.query, dense.docs);
		const fused = new Float64Array(this.entries.length);
		ranked(scores).slice(0, FUSE_DEPTH).forEach((doc, rank) => { fused[doc]! += 1 / (p.rrfK + rank + 1); });
		const bySim = [...sims.keys()].sort((a, b) => sims[b]! - sims[a]! || byName(a, b));
		bySim.slice(0, FUSE_DEPTH).forEach((doc, rank) => { fused[doc]! += p.denseWeight / (p.rrfK + rank + 1); });
		const hits = ranked(fused).slice(0, count).map((doc): SkillHit => ({
			...hitOf(this.entries[doc]!), score: round(fused[doc]! * 100), confidence: confidence(doc), similarity: round(sims[doc]!),
		}));
		const top = hits[0];
		return { query, strong: top !== undefined && (top.confidence >= p.strongConfidence || (top.similarity ?? 0) >= p.strongSimilarity), mode: "hybrid", hits };
	}
}

const round = (value: number): number => Math.round(value * 1000) / 1000;

/** One line, cut at a word boundary: the finder's answer must stay small. */
export function oneLine(description: string, max = 140): string {
	const text = description.replace(/\s+/g, " ").trim();
	if (text.length <= max) return text;
	const cut = text.slice(0, max - 1);
	const space = cut.lastIndexOf(" ");
	return `${(space > 40 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

type CacheFile = {
	schema: number; scope: string; discoveredAt: number; excludedHidden: number;
	/** Legacy numeric stamps still allow same-scope stale fallback, but cannot prove freshness. */
	roots: Record<string, string | number | null>; entries: SkillEntry[];
};

export type IndexStatus = {
	skills: number;
	source: "cache" | "memory" | "rebuilt";
	/** Why this source: fresh | no-cache | scope | changed | ttl | forced | discovery-failed. */
	reason: string;
	age_s: number;
	/** True only when live discovery failed and a cache that could not be proven current was served. */
	stale: boolean;
	warning?: string;
	excluded_hidden: number;
	/** The BM25 cache file; embedding vectors sit beside it. */
	cache_path: string;
};

export type LoadOptions = {
	cachePath?: string;
	/** Fixture/`--root` discovery; absent means `omp skill list --json`. */
	roots?: readonly string[];
	discover?: Discovery;
	refresh?: boolean;
	ttlS?: number;
	now?: () => number;
	env?: NodeJS.ProcessEnv;
	/** Launch arguments searched for `--profile NAME` (default process.argv). */
	argv?: readonly string[];
};

/** The OMP profile this process runs under: OMP_PROFILE, PI_PROFILE, else a `--profile` launch flag; null is the default profile. */
export function launchProfile(env: NodeJS.ProcessEnv, argv: readonly string[]): string | null {
	const valid = /^[a-z0-9][a-z0-9._-]{0,63}$/;
	const named = env.OMP_PROFILE ?? env.PI_PROFILE;
	if (named && valid.test(named)) return named;
	const flag = argv.findIndex(arg => arg === "--profile" || arg.startsWith("--profile="));
	if (flag < 0) return null;
	const value = argv[flag]!.startsWith("--profile=") ? argv[flag]!.slice("--profile=".length) : argv[flag + 1];
	return value !== undefined && valid.test(value) ? value : null;
}

export function defaultCachePath(env: NodeJS.ProcessEnv = process.env, profile: string | null = null): string {
	const base = env.XDG_CACHE_HOME && isAbsolute(env.XDG_CACHE_HOME) ? env.XDG_CACHE_HOME : join(env.HOME ?? homedir(), ".cache");
	return join(base, "omp-kit", "skill-find", `index-v${INDEX_SCHEMA}-${profile ?? "default"}.json`);
}

/** A path that does not exist (or is not a directory) is known-unavailable, not unverified. */
const MISSING_ROOT_STAMP = "missing";

/** Shared with planning-skills: both freshness checks must compute the identical physical root identity. */
export function rootStamp(root: string): string | null {
	try {
		const stat = statSync(root, { bigint: true });
		const names: string[] = [];
		for (const entry of readdirSync(root, { withFileTypes: true })) {
			if (entry.isDirectory() || entry.isSymbolicLink()) names.push(entry.name);
		}
		// A replaced target can repeat the membership and timestamp: include the physical identity too.
		return createHash("sha256").update(JSON.stringify([stat.dev.toString(), stat.ino.toString(), stat.mtimeMs.toString(), names.sort()])).digest("hex");
	} catch (error) {
		const code = (error as NodeJS.ErrnoException | undefined)?.code;
		return code === "ENOENT" || code === "ENOTDIR" ? MISSING_ROOT_STAMP : null;
	}
}

function rootsOf(entries: readonly SkillEntry[], explicit?: readonly string[]): CacheFile["roots"] {
	const roots: CacheFile["roots"] = {};
	if (explicit !== undefined) {
		// Watch every explicit spelling, including an alias skipped during discovery and a missing root:
		// retargeting the alias or creating the root must invalidate a warm cache.
		for (const root of explicit) {
			if (roots[root] === undefined) roots[root] = rootStamp(root);
		}
		return roots;
	}
	for (const entry of entries) {
		const root = dirname(dirname(entry.file));
		if (roots[root] === undefined) roots[root] = rootStamp(root);
	}
	return roots;
}

/** Number of recorded files or roots with changed or unverified signatures. */
export function changedCount(cache: Pick<CacheFile, "entries" | "roots">): number {
	let changed = 0;
	for (const entry of cache.entries) {
		try {
			const stat = statSync(entry.file);
			if (stat.mtimeMs !== entry.mtimeMs || stat.size !== entry.size) changed += 1;
		} catch { changed += 1; }
	}
	for (const [root, stamp] of Object.entries(cache.roots)) {
		if (typeof stamp !== "string" || rootStamp(root) !== stamp) changed += 1;
	}
	return changed;
}

function readCache(path: string): CacheFile | null {
	let parsed: unknown;
	try { parsed = JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
	if (typeof parsed !== "object" || parsed === null) return null;
	const cache = parsed as Partial<CacheFile>;
	if (cache.schema !== INDEX_SCHEMA || !Array.isArray(cache.entries) || typeof cache.discoveredAt !== "number"
		|| typeof cache.scope !== "string" || typeof cache.roots !== "object" || cache.roots === null) return null;
	return cache as CacheFile;
}

type Memo = { cache: CacheFile; index: SkillIndex };
const memory = new Map<string, Memo>();

export async function loadIndex(options: LoadOptions = {}): Promise<{ index: SkillIndex; status: IndexStatus }> {
	const now = (options.now ?? Date.now)();
	const discoveryEnv = options.env ?? process.env;
	const profile = launchProfile(discoveryEnv, options.argv ?? process.argv);
	const path = resolve(options.cachePath ?? defaultCachePath(options.env, profile));
	// Cache location and catalog scope are independent: --cache can be shared across --root invocations.
	const roots = options.roots?.map(root => resolve(root));
	const cwd = roots === undefined ? homedir() : undefined;
	// Match the native selector inputs, not the cache path or profile label alone.
	// Hash this allowlist; do not serialize the environment into the index.
	// Old native caches can include shadowed aliases; they are not valid for the winners-only scope.
	const scope = roots === undefined
		? createHash("sha256").update(JSON.stringify([
			"omp-provider-winners", profile ?? discoveryEnv.OMP_PROFILE ?? discoveryEnv.PI_PROFILE,
			cwd, discoveryEnv.HOME, discoveryEnv.OMP_KIT_OMP ?? "omp", discoveryEnv.PATH,
			discoveryEnv.PI_CONFIG_DIR, discoveryEnv.PI_CODING_AGENT_DIR, discoveryEnv.PI_CONFIG_FILES,
			discoveryEnv.XDG_DATA_HOME, discoveryEnv.XDG_STATE_HOME, discoveryEnv.XDG_CACHE_HOME,
		])).digest("hex")
		: JSON.stringify({ roots });
	const ttlMs = (options.ttlS ?? DISCOVERY_TTL_S) * 1000;
	const status = (cache: CacheFile, source: IndexStatus["source"], reason: string, extra: Partial<IndexStatus> = {}): IndexStatus => ({
		skills: cache.entries.length, source, reason, age_s: Math.max(0, Math.round((now - cache.discoveredAt) / 1000)),
		stale: false, excluded_hidden: cache.excludedHidden ?? 0, cache_path: path, ...extra,
	});
	let held = memory.get(path);
	let reason = "forced";
	let cache: CacheFile | null = held?.cache ?? readCache(path);
	const fromMemory = held !== undefined;
	const wrongScope = cache !== null && cache.scope !== scope;
	// A cache written before explicit roots carried their own stamps records only roots inferred from its entries.
	// Without a stamp for every current explicit root it cannot prove freshness for this root set.
	const cachedRoots = cache?.roots;
	const unstampedRoot = roots !== undefined && cachedRoots !== undefined && roots.some(root => !Object.hasOwn(cachedRoots, root));
	if (wrongScope || unstampedRoot) { cache = null; held = undefined; }
	if (!options.refresh) {
		if (cache === null) reason = wrongScope ? "scope" : "no-cache";
		else if (now - cache.discoveredAt > ttlMs) reason = "ttl";
		else if (changedCount(cache) > 0) reason = "changed";
		else {
			if (!held) { held = { cache, index: new SkillIndex(cache.entries) }; memory.set(path, held); }
			return { index: held.index, status: status(cache, fromMemory ? "memory" : "cache", "fresh") };
		}
	}
	const env = profile === null ? discoveryEnv : { ...discoveryEnv, OMP_PROFILE: profile };
	const discover: Discovery = options.discover ?? (roots === undefined ? () => discoverViaOmp(env, cwd) : () => scanRoots(roots));
	let listed: Listed[];
	try { listed = await discover(); } catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (cache === null) throw error instanceof SkillFindError ? error : new SkillFindError("DISCOVERY_FAILED", message);
		if (!held) { held = { cache, index: new SkillIndex(cache.entries) }; memory.set(path, held); }
		return { index: held.index, status: status(cache, fromMemory ? "memory" : "cache", "discovery-failed", { stale: true, warning: `live discovery failed, serving an unverified cache: ${scrubPaths(message)}` }) };
	}
	const { entries, excludedHidden } = entriesFrom(listed);
	if (entries.length === 0) throw new SkillFindError("NO_SKILLS", "discovery returned no readable skills");
	const next: CacheFile = { schema: INDEX_SCHEMA, scope, discoveredAt: now, excludedHidden, roots: rootsOf(entries, roots), entries };
	try {
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		atomicReplaceBytes(path, Buffer.from(JSON.stringify(next)), { mode: 0o600, durability: "none" });
	} catch (error) {
		// A cache that cannot be written costs the next process a rebuild; this answer is still current.
		const index = new SkillIndex(entries);
		memory.set(path, { cache: next, index });
		return { index, status: status(next, "rebuilt", reason, { warning: `index cache not written: ${scrubPaths(error instanceof Error ? error.message : String(error))}` }) };
	}
	const index = new SkillIndex(entries);
	memory.set(path, { cache: next, index });
	return { index, status: status(next, "rebuilt", reason) };
}

/** Forget the in-process index (tests and long-lived hosts that changed the cache path). */
export function resetSkillFindMemory(): void { memory.clear(); }

export const NO_STRONG_MATCH = "no strong match: at best a weak wording overlap. Read a hit only if its description fits the task; otherwise rephrase with the domain or tool name, or proceed without a skill";

/** Plain text, one hit per two lines; the model-facing and terminal form. */
export function renderPlain(result: FindResult, status: IndexStatus, embed?: { used: boolean; ms: number; note?: string }): string {
	const lines = [`skill_search ${JSON.stringify(result.query.slice(0, 80))}: ${result.hits.length} hit(s) of ${status.skills} skills; index ${status.stale ? "STALE" : "fresh"} (${status.source}, ${status.reason})`];
	if (embed) lines.push(embed.used ? `search: hybrid, BM25F + embeddings fused (${embed.ms} ms)` : `search: BM25F only; embeddings not used (${scrubPaths(embed.note ?? "off")})`);
	if (!result.strong) lines.push(NO_STRONG_MATCH);
	result.hits.forEach((hit, index) => {
		lines.push(`${index + 1}. ${hit.name}  score ${hit.score}  confidence ${hit.confidence}${hit.similarity === undefined ? "" : `  similarity ${hit.similarity}`}  ${hit.uri}`);
		lines.push(`   ${hit.description}`);
	});
	if (result.hits.length > 0) lines.push("Read the best match with: read skill://NAME");
	if (status.warning) lines.push(`warning: ${scrubPaths(status.warning)}`);
	return lines.join("\n");
}

/** OMP's previewSkillDescription (packages/coding-agent/src/extensibility/skill-descriptions.ts): 100 chars, sentence cut at >= 40. */
export function previewDescription(description: string): string {
	const text = description.replace(/\s+/g, " ").trim();
	if (text.length <= 100) return text;
	const boundary = text.slice(0, 99);
	const sentence = /^.*?[.!?](?=\s|$)/.exec(boundary)?.[0];
	if (sentence && sentence.length >= 40) return sentence;
	const space = boundary.lastIndexOf(" ");
	return `${space >= 40 ? boundary.slice(0, space).trimEnd() : boundary}…`;
}

export type CatalogCost = { skills: number; bytes: number; tokens_est: number };

/**
 * The `<skills>` block OMP renders is one `- name: preview` line per listed skill. Bytes are exact for that
 * line form with the uncompressed preview; `tokens_est` is bytes / 3.5, an estimate (no tokenizer is available
 * offline), and OMP may substitute model-compressed descriptions from its skill-descriptions cache.
 */
export function catalogCost(entries: readonly Pick<SkillEntry, "name" | "description">[], listed?: ReadonlySet<string>): CatalogCost {
	let bytes = 0, skills = 0;
	for (const entry of entries) {
		if (listed && !listed.has(entry.name)) continue;
		skills += 1;
		bytes += Buffer.byteLength(`- ${entry.name}: ${previewDescription(entry.description)}\n`);
	}
	return { skills, bytes, tokens_est: Math.round(bytes / 3.5) };
}

/** Redact absolute and ~/ paths through the closing quote, or through the line end if unquoted. */
export function scrubPaths(text: string): string {
	const starts = /(?<![\w.~\/\\])(?:file:\/\/(?:localhost)?\/|[a-z]:[\\/](?!\/)|~\/|\\\\|\/)/gi;
	let out = "", copied = 0;
	for (let match = starts.exec(text); match !== null; match = starts.exec(text)) {
		// `path:/a` is a path, but the slashes of `scheme://host` aren't a path start.
		if (match[0] === "/" && text[match.index - 1] === ":" && text[starts.lastIndex] === "/") continue;
		const quote = text[match.index - 1];
		let end = starts.lastIndex;
		for (; end < text.length && text[end] !== "\n" && text[end] !== "\r"; end += 1) {
			if (quote !== "'" && quote !== '"' && quote !== "`") continue;
			if (text[end] === "\\" && text[end + 1] === quote) { end += 1; continue; }
			if (text[end] === quote) break;
		}
		out += text.slice(copied, match.index) + "<path>";
		copied = end;
		starts.lastIndex = end;
	}
	return out + text.slice(copied);
}

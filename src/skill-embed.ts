/**
 * skill-embed: local embeddings for skill_search, fused with BM25F by reciprocal rank fusion.
 *
 * The only model is nomic-embed-text (274 MB) behind the operator's own Ollama on loopback: one embedding call
 * per query, no hosted model, no other model loaded. Skill vectors are computed once (name + trigger phrases +
 * description + the 600-character body lead), cached beside the BM25 index under the same stat signature
 * (name, mtime, size), and re-embedded only for skills that changed.
 *
 * Degradation is always visible: when Ollama is down, the model is missing, or the query embedding does not
 * return within QUERY_BUDGET_MS, the answer is BM25F alone and says why. A timed-out query also starts one
 * background warm-up so the next query finds the model loaded.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { scrubPaths, type FindResult, type SkillEntry, type SkillIndex } from "./skill-find.ts";

export const EMBED_MODEL = "nomic-embed-text";
export const QUERY_BUDGET_MS = 150;
const DOC_BATCH = 32;
const DOC_BUDGET_MS = 120_000;
const VECTOR_SCHEMA = 1;

export class EmbedError extends Error {
	constructor(readonly code: string, message: string) {
		super(message);
		this.name = "EmbedError";
	}
}

/** Loopback only: the finder never sends a skill description or a task off the machine. */
export function ollamaUrl(env: NodeJS.ProcessEnv = process.env): string {
	const raw = env.OLLAMA_HOST?.trim() || "127.0.0.1:11434";
	let url: URL;
	try { url = new URL(raw.includes("://") ? raw : `http://${raw}`); }
	catch { throw new EmbedError("EMBED_ENDPOINT", "OLLAMA_HOST is not a valid HTTP(S) endpoint"); }
	if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
		throw new EmbedError("EMBED_ENDPOINT", "OLLAMA_HOST must use HTTP(S) without credentials");
	// Avoid name resolution even for this shorthand. HTTPS must validate the pinned IP.
	if (url.hostname === "localhost") url.hostname = "127.0.0.1";
	if (url.hostname !== "127.0.0.1" && url.hostname !== "[::1]")
		throw new EmbedError("EMBED_NOT_LOOPBACK", "OLLAMA_HOST is not loopback; embeddings stay on this machine");
	return url.origin;
}

export function docText(entry: SkillEntry): string {
	return `search_document: ${entry.name.replace(/[-_]/g, " ")}. ${entry.phrases.join("; ")}. ${entry.description} ${entry.lead}`.slice(0, 2400);
}

export const queryText = (query: string): string => `search_query: ${query.slice(0, 600)}`;

function unit(values: readonly number[]): Float32Array {
	let sum = 0;
	for (const value of values) sum += value * value;
	const scale = sum > 0 ? 1 / Math.sqrt(sum) : 0;
	return Float32Array.from(values, value => value * scale);
}

/** One /api/embed call for a batch of already-prefixed inputs; unit-length vectors back. */
export async function embedBatch(inputs: readonly string[], budgetMs: number, env: NodeJS.ProcessEnv = process.env): Promise<Float32Array[]> {
	let response: Response;
	try {
		response = await fetch(`${ollamaUrl(env)}/api/embed`, {
			method: "POST", headers: { "content-type": "application/json" },
			redirect: "manual", proxy: false,
			body: JSON.stringify({ model: EMBED_MODEL, input: inputs, truncate: true }), signal: AbortSignal.timeout(budgetMs),
		});
	} catch (error) {
		if (error instanceof EmbedError) throw error;
		const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
		throw new EmbedError(timedOut ? "EMBED_TIMEOUT" : "EMBED_UNREACHABLE", timedOut ? `no answer within ${budgetMs} ms` : "Ollama is not reachable on loopback");
	}
	if (response.status >= 300 && response.status < 400) throw new EmbedError("EMBED_REDIRECT", "Ollama redirects are not followed");
	if (!response.ok) throw new EmbedError("EMBED_HTTP", `Ollama answered ${response.status} (is ${EMBED_MODEL} pulled?)`);
	const body: unknown = await response.json().catch(() => null);
	const vectors = typeof body === "object" && body !== null && "embeddings" in body ? body.embeddings : null;
	if (!Array.isArray(vectors) || vectors.length !== inputs.length || !vectors.every(v => Array.isArray(v) && v.length > 0 && v.every(x => typeof x === "number")))
		throw new EmbedError("EMBED_SHAPE", "Ollama returned an unexpected embedding shape");
	return vectors.map(v => unit(v as number[]));
}

const vectorKey = (entry: SkillEntry): string => `${entry.name}\u0000${entry.mtimeMs}\u0000${entry.size}`;

type VectorFile = { schema: number; model: string; dims: number; keys: string[]; data: string };

function readVectors(path: string): Map<string, Float32Array> {
	const known = new Map<string, Float32Array>();
	try {
		const file: unknown = JSON.parse(readFileSync(path, "utf8"));
		if (typeof file !== "object" || file === null) return known;
		const { schema, model, dims, keys, data } = file as Partial<VectorFile>;
		if (schema !== VECTOR_SCHEMA || model !== EMBED_MODEL || typeof dims !== "number" || !Array.isArray(keys) || typeof data !== "string") return known;
		const bytes = Buffer.from(data, "base64");
		if (bytes.length !== keys.length * dims * 4) return known;
		const all = new Float32Array(bytes.buffer, bytes.byteOffset, keys.length * dims);
		keys.forEach((key, i) => known.set(key, all.slice(i * dims, (i + 1) * dims)));
	} catch { /* absent or unreadable: every vector is recomputed */ }
	return known;
}

export type DocVectors = { docs: Float32Array[]; embedded: number };

/** Unit vectors for every entry, embedding only those whose signature is not in the cache file. */
export async function loadDocVectors(entries: readonly SkillEntry[], path: string, env: NodeJS.ProcessEnv = process.env): Promise<DocVectors> {
	const known = readVectors(path);
	const missing = entries.filter(entry => !known.has(vectorKey(entry)));
	const deadline = Date.now() + DOC_BUDGET_MS;
	for (let at = 0; at < missing.length; at += DOC_BATCH) {
		const batch = missing.slice(at, at + DOC_BATCH);
		const vectors = await embedBatch(batch.map(docText), Math.max(1000, deadline - Date.now()), env);
		batch.forEach((entry, i) => known.set(vectorKey(entry), vectors[i]!));
	}
	const docs = entries.map(entry => known.get(vectorKey(entry))!);
	if (missing.length > 0) {
		const dims = docs[0]?.length ?? 0;
		const data = new Float32Array(docs.length * dims);
		docs.forEach((vector, i) => data.set(vector, i * dims));
		const file: VectorFile = { schema: VECTOR_SCHEMA, model: EMBED_MODEL, dims, keys: entries.map(vectorKey), data: Buffer.from(data.buffer).toString("base64") };
		try {
			mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
			atomicReplaceBytes(path, Buffer.from(JSON.stringify(file)), { mode: 0o600, durability: "none" });
		} catch { /* an unwritten vector cache costs the next process one re-embed, not correctness */ }
	}
	return { docs, embedded: missing.length };
}

export type EmbedStatus = { used: boolean; ms: number; note?: string; embedded_docs?: number };

const docMemo = new WeakMap<SkillIndex, Promise<DocVectors>>();
let warming = false;

/** Forget memoized document vectors (tests). */
export function resetEmbedMemory(): void { warming = false; }

/** Background request so the model is resident for the next query; one at a time, failures ignored. */
function warm(env: NodeJS.ProcessEnv): void {
	if (warming) return;
	warming = true;
	void embedBatch([queryText("warm")], 30_000, env).catch(() => undefined).finally(() => { warming = false; });
}

/**
 * Hybrid answer when the embedding side is available within budget; otherwise the BM25F answer with the reason.
 * `vectorPath` sits beside the BM25 cache file, so a profile's vectors refresh with its index. Building missing
 * document vectors takes seconds: a long-lived host (the extension) answers BM25F meanwhile and says so, and a
 * one-shot process (the CLI, `waitForDocs`) waits and persists them.
 */
export async function hybridSearch(index: SkillIndex, query: string, limit: number, vectorPath: string, env: NodeJS.ProcessEnv = process.env, waitForDocs = false): Promise<{ result: FindResult; embed: EmbedStatus }> {
	const started = performance.now();
	const fallback = (error: unknown): { result: FindResult; embed: EmbedStatus } => ({
		result: index.search(query, limit),
		embed: { used: false, ms: Math.round(performance.now() - started), note: scrubPaths(error instanceof EmbedError ? `${error.code}: ${error.message}` : `EMBED_FAILED: ${error instanceof Error ? error.message : String(error)}`) },
	});
	let docs: DocVectors;
	try {
		let pending = docMemo.get(index);
		if (!pending) {
			pending = loadDocVectors(index.entries, vectorPath, env);
			docMemo.set(index, pending);
			pending.catch(() => docMemo.delete(index));
		}
		const ready = waitForDocs ? await pending : await Promise.race([pending, new Promise<null>(resolve => setTimeout(() => resolve(null), QUERY_BUDGET_MS))]);
		if (ready === null) return fallback(new EmbedError("EMBED_WARMING", "building skill vectors in the background; embeddings join once they are ready"));
		docs = ready;
	} catch (error) { return fallback(error); }
	let queryVector: Float32Array;
	try { queryVector = (await embedBatch([queryText(query)], QUERY_BUDGET_MS, env))[0]!; }
	catch (error) {
		if (error instanceof EmbedError && error.code === "EMBED_TIMEOUT") warm(env);
		return fallback(error);
	}
	const result = index.search(query, limit, { docs: docs.docs, query: queryVector });
	return { result, embed: { used: true, ms: Math.round(performance.now() - started), embedded_docs: docs.embedded } };
}

/** Vector cache file beside a BM25 cache file: `index-v1-claude.json` gets `index-v1-claude.vec.json`. */
export const vectorPath = (cachePath: string): string => cachePath.replace(/\.json$/, ".vec.json");

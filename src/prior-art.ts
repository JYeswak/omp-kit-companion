/**
 * PRIORARTLOOKUP1 (ompkit-wd6wn box [b]): a bounded prior-art lookup over the cass index.
 *
 * The kit had no verb that consults research at decision time, and the raw command is a trap: with
 * no limit, one query returned 3,276 hits / 12.2 MB in 10.5 s (measured 2026-12-17), and a stale
 * lexical checkpoint made every search time out at 40 s. This lookup always bounds the hit count and
 * the wall budget, and an exhausted or failed lookup is UNKNOWN with its reason - never an empty
 * "no prior art" that reads as a clean negative.
 */
export interface PriorArtHit {
	/** cass's own record id for the match. */
	id: string;
	/** The session transcript the hit came from. */
	path: string;
	title: string;
	snippet: string;
}

export interface PriorArtReport {
	query: string;
	status: "OK" | "UNKNOWN";
	limit: number;
	budget_ms: number;
	/** Measured wall time of the cass call, or null when the call never completed. */
	latency_ms: number | null;
	sources: string[];
	hits: PriorArtHit[];
	/** Why the answer is UNKNOWN; null when status is OK. */
	reason: string | null;
}

export interface PriorArtExec {
	(argv: string[], options: { cwd?: string; timeout?: number }): Promise<{ code: number; stdout: string; stderr: string }>;
}

export const PRIOR_ART_DEFAULT_LIMIT = 10;
export const PRIOR_ART_DEFAULT_BUDGET_MS = 8000;

/** The cass call with both bounds applied, so a caller can never ask for everything by accident. */
export function priorArtArgv(query: string, limit: number): string[] {
	return ["cass", "search", query, "--limit", String(limit), "--json"];
}

export function parsePriorArtHits(stdout: string, limit: number): PriorArtHit[] {
	let parsed: unknown;
	try { parsed = JSON.parse(stdout); } catch { throw new Error("cass returned output that is not JSON"); }
	if (parsed === null || typeof parsed !== "object" || !("hits" in parsed)) throw new Error("cass output has no hits array");
	const hits = parsed.hits;
	if (!Array.isArray(hits)) throw new Error("cass hits is not an array");
	const rows: PriorArtHit[] = [];
	for (const hit of hits.slice(0, limit)) {
		if (hit === null || typeof hit !== "object") continue;
		const row = hit as Record<string, unknown>;
		const id = typeof row.source_id === "string" ? row.source_id : typeof row.conversation_id === "string" ? row.conversation_id : null;
		const path = typeof row.source_path === "string" ? row.source_path : null;
		if (id === null || path === null) continue;
		rows.push({
			id, path,
			title: typeof row.title === "string" ? row.title : "",
			snippet: typeof row.snippet === "string" ? row.snippet : "",
		});
	}
	return rows;
}

export async function priorArtLookup(query: string, exec: PriorArtExec,
	options: { limit?: number; budgetMs?: number; cwd?: string } = {}): Promise<PriorArtReport> {
	const limit = Math.min(Math.max(Math.trunc(options.limit ?? PRIOR_ART_DEFAULT_LIMIT), 1), 50);
	const budget_ms = Math.max(500, Math.trunc(options.budgetMs ?? PRIOR_ART_DEFAULT_BUDGET_MS));
	const base: PriorArtReport = { query, status: "UNKNOWN", limit, budget_ms, latency_ms: null, sources: ["cass"], hits: [], reason: null };
	const unknown = (reason: string, latency: number | null = null): PriorArtReport => ({ ...base, latency_ms: latency, reason });
	const trimmed = query.trim();
	if (trimmed.length === 0) return unknown("a prior-art lookup needs a non-empty query");
	const started = performance.now();
	let result: { code: number; stdout: string; stderr: string };
	try {
		result = await exec(priorArtArgv(trimmed, limit), { ...(options.cwd ? { cwd: options.cwd } : {}), timeout: budget_ms });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return unknown(`the lookup did not complete: ${message.slice(0, 200)}`);
	}
	const latency = Math.round(performance.now() - started);
	if (result.code !== 0) {
		const detail = result.stderr.trim().split("\n").slice(-3).join(" ").slice(0, 200);
		return unknown(`cass exited ${result.code}${detail ? `: ${detail}` : ""}`, latency);
	}
	let hits: PriorArtHit[];
	try { hits = parsePriorArtHits(result.stdout, limit); }
	catch (error) { return unknown(error instanceof Error ? error.message : String(error), latency); }
	return { ...base, status: "OK", latency_ms: latency, hits };
}

export function renderPriorArt(report: PriorArtReport): string {
	const head = `prior art: ${report.status} query=${JSON.stringify(report.query)} limit=${report.limit} budget_ms=${report.budget_ms} latency_ms=${report.latency_ms ?? "unknown"} hits=${report.hits.length}`;
	if (report.status === "UNKNOWN") return `${head}\nUNKNOWN: ${report.reason ?? "no reason recorded"}`;
	return [head, ...report.hits.map(hit => `  ${hit.id} ${hit.title || "(untitled)"} - ${hit.path}`)].join("\n");
}

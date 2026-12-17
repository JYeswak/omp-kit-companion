/** PRIORARTLOOKUP1 (ompkit-wd6wn [b]): the bounded lookup never asks for everything and never answers a failed call with an empty list. */
import { expect, test } from "bun:test";
import { parsePriorArtHits, priorArtArgv, priorArtLookup, renderPriorArt, type PriorArtExec } from "../../src/prior-art.ts";

const HITS = JSON.stringify({
	query: "gate reuse",
	count: 2,
	hits: [
		{ source_id: "s-1", source_path: "/sessions/a.jsonl", title: "Gate reuse", snippet: "land skipped the duplicate gate", score: 9 },
		{ source_id: "s-2", source_path: "/sessions/b.jsonl", title: "Verdict reuse", snippet: "keyed on candidate and base", score: 7 },
		{ source_id: "s-3", source_path: "/sessions/c.jsonl", title: "Beyond the limit", snippet: "", score: 1 },
	],
});

function execOf(code: number, stdout: string, stderr = ""): PriorArtExec {
	return async () => ({ code, stdout, stderr });
}

test("PRIORARTLOOKUP1: the argv always carries the limit, so a caller cannot ask for the whole index", () => {
	expect(priorArtArgv("gate reuse", 10)).toEqual(["cass", "search", "gate reuse", "--limit", "10", "--json"]);
});

test("PRIORARTLOOKUP1: a successful lookup records hits, source ids and latency", async () => {
	const report = await priorArtLookup("gate reuse", execOf(0, HITS), { limit: 2 });
	expect(report.status).toBe("OK");
	expect(report.hits.map(hit => hit.id)).toEqual(["s-1", "s-2"]);
	expect(report.hits[0]?.path).toBe("/sessions/a.jsonl");
	expect(report.latency_ms).not.toBeNull();
	expect(report.reason).toBeNull();
	expect(renderPriorArt(report)).toContain("prior art: OK");
});

test("PRIORARTLOOKUP1: the limit bounds the rows even when cass returns more", () => {
	expect(parsePriorArtHits(HITS, 1).map(hit => hit.id)).toEqual(["s-1"]);
});

test("PRIORARTLOOKUP1 planted: a failed lookup is UNKNOWN with the reason, never an empty success", async () => {
	const report = await priorArtLookup("gate reuse", execOf(2, "", "cass: index is stale"));
	expect(report.status).toBe("UNKNOWN");
	expect(report.hits).toEqual([]);
	expect(report.reason).toContain("cass exited 2");
	expect(report.reason).toContain("index is stale");
	expect(renderPriorArt(report)).toContain("UNKNOWN: cass exited 2");
});

test("PRIORARTLOOKUP1: a thrown or timed-out call is UNKNOWN naming the failure", async () => {
	const report = await priorArtLookup("gate reuse", async () => { throw new Error("timeout after 8000 ms"); });
	expect(report.status).toBe("UNKNOWN");
	expect(report.reason).toContain("did not complete");
	expect(report.reason).toContain("timeout");
});

test("PRIORARTLOOKUP1: non-JSON output is UNKNOWN, not zero hits", async () => {
	const report = await priorArtLookup("gate reuse", execOf(0, "not json at all"));
	expect(report.status).toBe("UNKNOWN");
	expect(report.reason).toContain("not JSON");
});

test("PRIORARTLOOKUP1: an empty query is refused by name", async () => {
	const report = await priorArtLookup("   ", execOf(0, HITS));
	expect(report.status).toBe("UNKNOWN");
	expect(report.reason).toContain("non-empty query");
});

test("PRIORARTLOOKUP1: the budget and limit are clamped, and the budget reaches the exec", async () => {
	let seen: { timeout?: number } | undefined;
	const exec: PriorArtExec = async (_argv, options) => { seen = options; return { code: 0, stdout: HITS, stderr: "" }; };
	const report = await priorArtLookup("q", exec, { limit: 500, budgetMs: 100 });
	expect(report.limit).toBe(50);
	expect(report.budget_ms).toBe(500);
	expect(seen?.timeout).toBe(500);
});

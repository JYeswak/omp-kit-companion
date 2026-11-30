#!/usr/bin/env bun
/**
 * skill-find-eval: measure the skill finder before any rollout.
 *
 *   bun scripts/skill-find-eval.ts --list SKILLS.json --pairs PAIRS.jsonl [--core NAMES|FILE] [--tune] [--json]
 *
 * SKILLS.json is `omp skill list --json` output, frozen so a run repeats. PAIRS.jsonl is private
 * session-derived input, never committed: one row per agent read of skill://SKILL, with
 *   {skill, task?, intent?}  task = the user/task message that preceded the read,
 *                            intent = the read call's own `i` purpose string.
 *
 * Three query sources, because no single one is the whole truth:
 *   task          pessimistic: text written for a human or a lead, not for the skill finder;
 *   intent        optimistic: the agent wrote it after seeing the catalog entry, so it often echoes the name;
 *   intent_strict intent with every token of the skill's own name removed: what is left is the need alone.
 * Recall is reported per source overall, on the implicit subset (the query does not already contain the whole
 * name), and on the non-core subset (skills a core-only catalog would hide). A held-out split (70/30 by hash of
 * the query, so one query is never in both halves) is the only number reported after --tune moves a parameter.
 * Also reported: planted negatives, latency of one warm query, catalog bytes and a chars/3.5 token estimate.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PARAMS, SkillIndex, catalogCost, entriesFrom, parseSkillList, tokenize, type Params, type SkillEntry } from "../src/skill-find.ts";
import { embedBatch, loadDocVectors, queryText } from "../src/skill-embed.ts";

type Pair = { skill: string; query: string; leak: boolean; source: string };
type Raw = { skill: string; task?: string; intent?: string };

export const NEGATIVE_SHORT = [
	"tune a piano string tension", "brew espresso with a moka pot", "translate klingon poetry", "calculate hohmann transfer delta-v between orbits",
	"knit a cable pattern sweater", "diagnose a sourdough starter that is not rising", "repair a bicycle rear derailleur", "identify a warbler by its song",
	"compute scuba decompression stops for a deep dive", "fold an origami crane", "manage a beehive winter feed schedule", "grow tomatoes in raised garden beds",
	"solve a rubik's cube blindfolded", "choose a violin bow rosin", "mix concrete for a patio slab", "train a sled dog team",
	"paint a watercolor sunset", "adjust a telescope collimation", "pair wine with lamb", "plan a marathon taper week",
	"sharpen a chef's knife on a whetstone", "write haiku about autumn rain", "read tarot spreads", "restring an acoustic guitar",
	"calibrate a 3d printer bed level", "bake gluten free bread", "tie a bowline knot", "play chess endgame tablebase",
	"cast a bronze sculpture", "estimate lumber for a deck", "brew kombucha second fermentation", "stitch a quilt binding",
];
export const NEGATIVE_LONG = [
	"I am planning a three week trip through northern Italy with my elderly parents and need a daily itinerary that avoids long walks, includes cooking classes in Bologna, and keeps hotel moves to a minimum.",
	"Help me decide how to tune the suspension on a vintage 1972 motorcycle, front fork oil weight, rear shock preload, and tire pressure for twisty mountain roads with a passenger.",
	"My grandmother's sourdough recipe uses a rye starter that smells like acetone. Walk me through feeding schedules, hydration percentages, and how to rescue it after a week in the fridge.",
	"I want to learn to identify mushrooms safely in the Pacific Northwest. Which features separate chanterelles from jack o'lanterns and what spore print color should I check?",
	"Draft a wedding toast for my brother that is funny but kind, mentions his love of fishing and terrible puns, and runs about ninety seconds when spoken aloud.",
	"Teach me the basics of celestial navigation with a sextant: sight reduction, the nautical almanac, and plotting a two body fix on a paper chart.",
	"Our choir needs an arrangement of a folk song for four voices with a descant. Suggest voice leading, key, and breath marks for a small church sanctuary.",
	"Plan a vegetable garden layout for a shaded urban balcony with two planter boxes, including companion planting and a watering schedule for the summer heat.",
	"I keep tropical fish and my ammonia is spiking after a water change. Explain the nitrogen cycle, how to dose a bacteria starter, and how often to test.",
	"Explain how to restore a cast iron skillet with rust, seasoning layers, and the best oil smoke points for a sticky surface.",
];

const splitOf = (query: string): "train" | "test" => createHash("sha1").update(query.slice(0, 400)).digest()[0]! % 10 < 7 ? "train" : "test";

function buildPairs(path: string, known: ReadonlySet<string>): Pair[] {
	const pairs: Pair[] = [];
	const seen = new Set<string>();
	const add = (skill: string, query: string, leak: boolean, source: string) => {
		const key = `${source}\0${skill}\0${query.toLowerCase()}`;
		if (query.length < 3 || seen.has(key)) return;
		seen.add(key);
		pairs.push({ skill, query, leak, source });
	};
	for (const line of readFileSync(path, "utf8").split("\n")) {
		if (!line) continue;
		const row = JSON.parse(line) as Raw;
		if (!known.has(row.skill)) continue;
		const nameTokens = new Set(tokenize(row.skill));
		if (row.task) add(row.skill, row.task.slice(0, 600), nameTokens.size > 0 && [...nameTokens].every(token => tokenize(row.task!).includes(token)), "task");
		if (row.intent) {
			const queryTokens = new Set(tokenize(row.intent));
			add(row.skill, row.intent, nameTokens.size > 0 && [...nameTokens].every(token => queryTokens.has(token)), "intent");
			const rest = row.intent.split(/[^\p{L}\p{N}]+/u).filter(word => word && !nameTokens.has(tokenize(word)[0] ?? ""));
			if (tokenize(rest.join(" ")).length >= 2) add(row.skill, rest.join(" "), false, "intent_strict");
		}
	}
	return pairs;
}

type Recall = { n: number; r1: number; r3: number; r5: number; mrr: number };
function recall(index: SkillIndex, pairs: readonly Pair[]): Recall {
	let r1 = 0, r3 = 0, r5 = 0, mrr = 0;
	for (const pair of pairs) {
		const rank = index.search(pair.query, 20).hits.findIndex(hit => hit.name === pair.skill);
		if (rank < 0) continue;
		mrr += 1 / (rank + 1);
		if (rank < 1) r1++;
		if (rank < 3) r3++;
		if (rank < 5) r5++;
	}
	const d = Math.max(1, pairs.length);
	return { n: pairs.length, r1: r1 / d, r3: r3 / d, r5: r5 / d, mrr: mrr / d };
}

const clone = (p: Params): Params => JSON.parse(JSON.stringify(p)) as Params;

/** Coordinate descent on the training split only; objective is recall@3 + MRR over the supplied pairs. */
function tune(entries: readonly SkillEntry[], train: readonly Pair[], start: Params): Params {
	const best = clone(start);
	const score = (p: Params): number => { const r = recall(new SkillIndex(entries, p), train); return r.r3 + r.mrr; };
	let top = score(best);
	const knobs: [(p: Params, v: number) => void, number[]][] = [
		[(p, v) => { p.k1 = v; }, [0.6, 1.2, 2, 3]], [(p, v) => { p.b.desc = v; }, [0.4, 0.6, 0.75, 0.9]], [(p, v) => { p.b.name = v; }, [0.1, 0.3, 0.6]],
		[(p, v) => { p.b.phrase = v; }, [0.2, 0.5, 0.8]], [(p, v) => { p.w.name = v; }, [1, 2, 3, 5]], [(p, v) => { p.w.phrase = v; }, [0.5, 1, 2, 3]],
		[(p, v) => { p.maxQueryTerms = v; }, [5, 10, 20, 40, 80]],
		[(p, v) => { p.w.lead = v; }, [0, 0.25, 0.5, 1]], [(p, v) => { p.b.lead = v; }, [0.5, 0.75, 0.9]],
	];
	for (let round = 0; round < 2; round++) {
		for (const [set, grid] of knobs) {
			for (const value of grid) {
				const trial = clone(best);
				set(trial, value);
				const s = score(trial);
				if (s > top + 1e-9) { top = s; set(best, value); }
			}
		}
	}
	return best;
}

const pct = (values: number[], q: number): number => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(q * values.length))]!;

function main(): void {
	const args = process.argv.slice(2);
	const arg = (name: string): string | undefined => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
	const listPath = arg("--list"), pairsPath = arg("--pairs");
	if (!listPath || !pairsPath) { console.error("usage: skill-find-eval.ts --list SKILLS.json --pairs PAIRS.jsonl [--core NAMES|FILE] [--tune] [--json]"); process.exit(2); }
	const { entries } = entriesFrom(parseSkillList(readFileSync(listPath, "utf8")));
	const known = new Set(entries.map(entry => entry.name));
	const coreArg = arg("--core") ?? "";
	const coreNames = coreArg.includes("/") ? readFileSync(coreArg, "utf8").split("\n") : coreArg.split(",");
	const core = new Set(coreNames.map(name => name.trim()).filter(name => known.has(name)));
	const pairs = buildPairs(pairsPath, known);
	const bySource = (source: string, filter: (pair: Pair) => boolean = () => true) => pairs.filter(pair => pair.source === source && filter(pair));
	const trainPairs = ["intent", "intent_strict"].flatMap(source => bySource(source, pair => !pair.leak && !core.has(pair.skill) && splitOf(pair.query) === "train"));
	const override = arg("--override");
	const base: Params = override ? { ...clone(PARAMS), ...JSON.parse(override), b: { ...PARAMS.b, ...JSON.parse(override).b }, w: { ...PARAMS.w, ...JSON.parse(override).w } } : PARAMS;
	const params = args.includes("--tune") ? tune(entries, trainPairs, base) : base;
	const index = new SkillIndex(entries, params);
	const popularity = new Map<string, number>();
	for (const pair of bySource("intent", pair => splitOf(pair.query) === "train" && !core.has(pair.skill))) popularity.set(pair.skill, (popularity.get(pair.skill) ?? 0) + 1);
	const popTop5 = new Set([...popularity].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([skill]) => skill));
	const heldOut = bySource("intent", pair => !pair.leak && !core.has(pair.skill) && splitOf(pair.query) === "test");
	const baseline = { random_r5: 5 / Math.max(1, entries.length - core.size), popularity_top5_r5: heldOut.filter(pair => popTop5.has(pair.skill)).length / Math.max(1, heldOut.length) };
	const recalls: Record<string, Recall> = {};
	for (const source of ["task", "intent", "intent_strict"]) {
		recalls[`${source}/all`] = recall(index, bySource(source));
		recalls[`${source}/implicit_non_core`] = recall(index, bySource(source, pair => !pair.leak && !core.has(pair.skill)));
		recalls[`${source}/held_out_implicit_non_core`] = recall(index, bySource(source, pair => !pair.leak && !core.has(pair.skill) && splitOf(pair.query) === "test"));
	}
	const negatives = (queries: readonly string[]) => {
		const rows = queries.map(query => index.search(query, 5));
		return { n: rows.length, strong: rows.filter(row => row.strong).length, top_confidence_max: Math.max(...rows.map(row => row.hits[0]?.confidence ?? 0)) };
	};
	const strong = (source: string) => {
		const rows = bySource(source, pair => !pair.leak && !core.has(pair.skill)).map(pair => index.search(pair.query, 5));
		return rows.filter(row => row.strong).length / Math.max(1, rows.length);
	};
	const latencies: number[] = [];
	const queries = pairs.map(pair => pair.query);
	for (let i = 0; i < 3000; i++) {
		const start = performance.now();
		index.search(queries[i % queries.length]!, 5);
		latencies.push(performance.now() - start);
	}
	console.log(JSON.stringify({
		skills: entries.length, pairs: Object.fromEntries(["task", "intent", "intent_strict"].map(source => [source, bySource(source).length])),
		distinct_skills: new Set(pairs.map(pair => pair.skill)).size, core: [...core], params, recall: recalls, baseline,
		strong_rate_positive: { task: strong("task"), intent: strong("intent"), intent_strict: strong("intent_strict") },
		negatives: { short: negatives(NEGATIVE_SHORT), long: negatives(NEGATIVE_LONG) },
		latency_ms: { n: latencies.length, p50: pct(latencies, 0.5), p95: pct(latencies, 0.95), p99: pct(latencies, 0.99), max: Math.max(...latencies) },
		catalog: { full: catalogCost(entries), core: catalogCost(entries, core) },
	}, null, args.includes("--json") ? 0 : 2));
}

/** One read: the skill, and the three query forms the agent's situation yields. */
type Read3 = { skill: string; intent: string; task5: string };
type Mode = "bm25" | "embed" | "fused";
const SOURCES = ["intent_strict", "task5"] as const;

/**
 * --embed: BM25 vs embeddings vs fused (reciprocal rank fusion) on two uncontaminated query sources, tuned on the
 * 70% split only, plus the core-size sweep (core coverage + search recall on the rest). Needs a local Ollama.
 *   bun scripts/skill-find-eval.ts --embed --list SKILLS.json --pairs PAIRS3.jsonl --usage USAGE.json --vec VECTORS.json
 * PAIRS3 rows: {skill, intent, task5}; task5 = the five user/task turns before the read; USAGE: {skill: {sessions, reads}}.
 */
async function mainHybrid(): Promise<void> {
	const args = process.argv.slice(2);
	const arg = (name: string): string => { const i = args.indexOf(name); const value = i >= 0 ? args[i + 1] : undefined; if (!value) throw new Error(`missing ${name}`); return value; };
	const { entries } = entriesFrom(parseSkillList(readFileSync(arg("--list"), "utf8")));
	const known = new Set(entries.map(entry => entry.name));
	const usage = JSON.parse(readFileSync(arg("--usage"), "utf8")) as Record<string, { sessions: number; reads: number }>;
	const ranking = Object.entries(usage).filter(([name]) => known.has(name)).sort((a, b) => b[1].sessions - a[1].sessions || b[1].reads - a[1].reads || (a[0] < b[0] ? -1 : 1)).map(([name]) => name);
	const reads = readFileSync(arg("--pairs"), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as Read3).filter(row => known.has(row.skill));
	const pairs: Pair[] = [];
	for (const row of reads) {
		const nameTokens = new Set(tokenize(row.skill));
		const rest = row.intent.split(/[^\p{L}\p{N}]+/u).filter(word => word && !nameTokens.has(tokenize(word)[0] ?? "")).join(" ");
		if (tokenize(rest).length >= 2) pairs.push({ skill: row.skill, query: rest, leak: false, source: "intent_strict" });
		if (row.task5.length >= 25) pairs.push({ skill: row.skill, query: row.task5.slice(-600), leak: false, source: "task5" });
	}
	const index = new SkillIndex(entries);
	const vec = arg("--vec");
	const docs = await loadDocVectors(entries, vec);
	const queries = [...new Set(pairs.map(pair => pair.query))];
	const qvec = new Map<string, Float32Array>();
	const embedStarted = performance.now();
	for (let at = 0; at < queries.length; at += 64) {
		const batch = queries.slice(at, at + 64);
		(await embedBatch(batch.map(queryText), 120_000)).forEach((vector, i) => qvec.set(batch[i]!, vector));
	}
	const embedBatchMs = performance.now() - embedStarted;
	const rankIn = (hits: readonly { name: string }[], skill: string): number => { const rank = hits.findIndex(hit => hit.name === skill); return rank < 0 ? Infinity : rank; };
	const score = (subset: readonly Pair[], mode: Mode, params: Params): Recall => {
		let r1 = 0, r3 = 0, r5 = 0, mrr = 0;
		const scorer = new SkillIndex(entries, params);
		for (const pair of subset) {
			const dense = { docs: docs.docs, query: qvec.get(pair.query)! };
			const names = mode === "bm25" ? scorer.search(pair.query, 20).hits.map(hit => hit.name)
				: mode === "fused" ? scorer.search(pair.query, 20, dense).hits.map(hit => hit.name)
				: (() => { const sims = scorer.dense(dense.query, dense.docs); return [...sims.keys()].sort((a, b) => sims[b]! - sims[a]!).slice(0, 20).map(doc => entries[doc]!.name); })();
			const rank = names.indexOf(pair.skill);
			if (rank < 0) continue;
			mrr += 1 / (rank + 1);
			if (rank < 1) r1++;
			if (rank < 3) r3++;
			if (rank < 5) r5++;
		}
		const d = Math.max(1, subset.length);
		return { n: subset.length, r1: r1 / d, r3: r3 / d, r5: r5 / d, mrr: mrr / d };
	};
	const ranks = new Map<Pair, Record<"bm25" | "fused", number>>();
	const train = pairs.filter(pair => splitOf(pair.query) === "train");
	const test = pairs.filter(pair => splitOf(pair.query) === "test");
	let best = clone(PARAMS), top = -1;
	const tuneSet = train.filter((_, i) => i % 3 === 0);
	for (const rrfK of [10, 20, 60]) for (const denseWeight of [0.5, 1, 1.5, 2, 3]) {
		const trial: Params = { ...clone(PARAMS), rrfK, denseWeight };
		const r = score(tuneSet, "fused", trial);
		if (r.r3 + r.mrr > top) { top = r.r3 + r.mrr; best = trial; }
	}
	const final = new SkillIndex(entries, best);
	for (const pair of pairs) {
		ranks.set(pair, {
			bm25: rankIn(final.search(pair.query, 20).hits, pair.skill),
			fused: rankIn(final.search(pair.query, 20, { docs: docs.docs, query: qvec.get(pair.query)! }).hits, pair.skill),
		});
	}
	const table: Record<string, Record<Mode, Recall>> = {};
	for (const source of SOURCES) {
		const subset = test.filter(pair => pair.source === source);
		table[`${source}/held_out`] = { bm25: score(subset, "bm25", best), embed: score(subset, "embed", best), fused: score(subset, "fused", best) };
	}
	const heldSkills = new Set(test.map(pair => pair.skill));
	// Core-size sweep over every read: found = skill in the core, else in the top 5 of the chosen search mode.
	const sweep: Record<string, unknown>[] = [];
	for (const n of [0, 10, 25, 40, 60, 80, 100, 150, 200, 300]) {
		const core = new Set(ranking.slice(0, n));
		const row: Record<string, unknown> = { n, tokens_est: catalogCost(entries, core).tokens_est };
		for (const source of SOURCES) {
			const subset = pairs.filter(pair => pair.source === source);
			for (const mode of ["bm25", "fused"] as const) {
				const found = subset.filter(pair => core.has(pair.skill) || ranks.get(pair)![mode] < 5).length;
				row[`${source}/${mode}`] = Math.round(1000 * found / Math.max(1, subset.length)) / 1000;
			}
		}
		sweep.push(row);
	}
	const lone: number[] = [];
	for (let i = 0; i < 120; i++) {
		const started = performance.now();
		await embedBatch([queryText(queries[i % queries.length]!)], 5000);
		lone.push(performance.now() - started);
	}
	const cpu: number[] = [];
	for (let i = 0; i < 1000; i++) {
		const query = queries[i % queries.length]!;
		const started = performance.now();
		index.search(query, 5, { docs: docs.docs, query: qvec.get(query)! });
		cpu.push(performance.now() - started);
	}
	const sims = (subset: readonly Pair[]) => subset.map(pair => index.dense(qvec.get(pair.query)!, docs.docs)).map(values => Math.max(...values));
	const positives = sims(test.filter(pair => pair.source === "intent_strict").slice(0, 300));
	const negatives = [...NEGATIVE_SHORT, ...NEGATIVE_LONG];
	const negVectors = await embedBatch(negatives.map(queryText), 60_000);
	const negSims = negVectors.map(vector => Math.max(...index.dense(vector, docs.docs)));
	console.log(JSON.stringify({
		skills: entries.length, reads: reads.length, pairs: Object.fromEntries(SOURCES.map(source => [source, pairs.filter(pair => pair.source === source).length])),
		held_out_distinct_skills: heldSkills.size, tuned: { rrfK: best.rrfK, denseWeight: best.denseWeight }, table, core_sweep: sweep,
		doc_vectors: { embedded_now: docs.embedded, queries_embedded: queries.length, batch_embed_ms: Math.round(embedBatchMs) },
		embed_call_ms: { n: lone.length, p50: pct(lone, 0.5), p95: pct(lone, 0.95), max: Math.max(...lone) },
		fused_cpu_ms: { p50: pct(cpu, 0.5), p95: pct(cpu, 0.95), max: Math.max(...cpu) },
		top_cosine: { positives_p10_p50_p90: [0.1, 0.5, 0.9].map(q => pct(positives, q)), negatives_p50_p90_max: [pct(negSims, 0.5), pct(negSims, 0.9), Math.max(...negSims)] },
	}, null, 1));
}

if (import.meta.main) { if (process.argv.includes("--embed")) await mainHybrid(); else main(); }

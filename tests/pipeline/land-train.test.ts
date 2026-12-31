// LANDTRAIN1 (ompkit-5xe9u): one fresh gate for a stack of approved candidates, with RED bisection.
import { expect, test } from "bun:test";

type Candidate = { bead: string; sha: string; base: string; diffSha256: string };
type RecordRow = { trainId: string; position: number; outcome: string; stackedSha?: string; landedSha?: string; reason?: string };
type TrainModule = {
	runLandTrain?: (candidates: readonly Candidate[], deps: Record<string, unknown>, options?: Record<string, unknown>) => Promise<{
		trainId: string; gates: number; landed: Array<{ candidate: Candidate; landedSha: string }>;
		reworked: Array<{ candidate: Candidate; reason: string }>; deferred: Candidate[];
	}>;
};

const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as TrainModule;

function candidate(id: string): Candidate {
	return { bead: id, sha: `sha-${id}`, base: "tip-0", diffSha256: `diff-${id}` };
}

function fakeWorld(options: { red?: Set<string> } = {}): { deps: Record<string, unknown>; state: { tip: string; gates: number; lands: number; reworks: string[]; rows: RecordRow[]; pushed: string[] } } {
	const state = { tip: "tip-0", gates: 0, lands: 0, reworks: [] as string[], rows: [] as RecordRow[], pushed: [] as string[] };
	const deps = {
		tip: async () => state.tip,
		stack: async (candidates: readonly Candidate[], tip: string) => ({
			tip: `${tip}/${candidates.map((c) => c.bead).join("+")}`,
			shas: candidates.map((c) => `stacked-${c.bead}`),
			diffSha256: candidates.map((c) => c.diffSha256),
		}),
		gate: async (tip: string) => {
			state.gates += 1;
			const beads = tip.split("/").at(-1)?.split("+") ?? [];
			const red = beads.find((bead) => options.red?.has(bead));
			return red === undefined ? { green: true } : { green: false, reason: `${red} planted gate failure` };
		},
		land: async (tip: string, candidates: readonly Candidate[]) => {
			state.lands += 1;
			state.tip = tip;
			state.pushed.push(...candidates.map((c) => c.bead));
			return { tip };
		},
		rework: async (candidate: Candidate, reason: string) => {
			state.reworks.push(`${candidate.bead}:${reason}`);
		},
		record: async (_candidate: Candidate, row: RecordRow) => {
			state.rows.push(row);
		},
	};
	return { deps, state };
}

test("LANDTRAIN1 green stack runs one gate and lands all four candidates", async () => {
	expect(typeof mod.runLandTrain).toBe("function");
	const candidates = ["one", "two", "three", "four"].map(candidate);
	const { deps, state } = fakeWorld();
	const result = await mod.runLandTrain!(candidates, deps, { batchSize: 4, trainId: "train-a" });
	expect(result.gates).toBe(1);
	expect(state.gates).toBe(1);
	expect(state.lands).toBe(1);
	expect(state.pushed).toEqual(["one", "two", "three", "four"]);
	expect(result.landed.map((row) => row.candidate.bead)).toEqual(["one", "two", "three", "four"]);
	expect(result.reworked).toEqual([]);
	expect(result.deferred).toEqual([]);
	expect(state.rows.map((row) => [row.trainId, row.position, row.outcome])).toEqual([
		["train-a", 1, "landed"], ["train-a", 2, "landed"], ["train-a", 3, "landed"], ["train-a", 4, "landed"],
	]);
});

test("LANDTRAIN1 planted third candidate RED bisects, lands the green prefix, reworks the third, and defers the fourth to the next train", async () => {
	expect(typeof mod.runLandTrain).toBe("function");
	const candidates = ["one", "two", "three", "four"].map(candidate);
	const { deps, state } = fakeWorld({ red: new Set(["three"]) });
	const first = await mod.runLandTrain!(candidates, deps, { batchSize: 4, trainId: "train-b" });
	expect(first.gates).toBeGreaterThan(1);
	expect(first.landed.map((row) => row.candidate.bead)).toEqual(["one", "two"]);
	expect(first.reworked.map((row) => row.candidate.bead)).toEqual(["three"]);
	expect(first.reworked[0]?.reason).toContain("three");
	expect(first.deferred.map((c) => c.bead)).toEqual(["four"]);
	expect(state.pushed).toEqual(["one", "two"]);
	expect(state.reworks).toEqual(["three:three planted gate failure"]);
	expect(state.rows.filter((row) => row.outcome === "deferred").map((row) => [row.position, row.outcome])).toEqual([[4, "deferred"]]);
	const beforeNext = state.gates;
	const second = await mod.runLandTrain!(first.deferred, deps, { batchSize: 4, trainId: "train-c" });
	expect(second.landed.map((row) => row.candidate.bead)).toEqual(["four"]);
	expect(second.reworked).toEqual([]);
	expect(state.gates - beforeNext).toBe(1);
	expect(state.pushed).toEqual(["one", "two", "four"]);
});

test("LANDTRAIN1 refuses a stacked copy whose diff hash changed", async () => {
	expect(typeof mod.runLandTrain).toBe("function");
	const { deps, state } = fakeWorld();
	const stack = deps.stack as (candidates: readonly Candidate[], tip: string) => Promise<{ tip: string; shas: string[]; diffSha256: string[] }>;
	deps.stack = async (candidates: readonly Candidate[], tip: string) => {
		const stacked = await stack(candidates, tip);
		return { ...stacked, diffSha256: stacked.diffSha256.map((hash) => `${hash}-changed`) };
	};
	await expect(mod.runLandTrain!([candidate("one")], deps, { trainId: "train-d" })).rejects.toThrow(/changed diff hash/);
	expect(state.gates).toBe(0);
	expect(state.lands).toBe(0);
});

test("LANDTRAIN1 batches the six 2026-12-31 approved changes into two gates instead of six one-by-one landings", async () => {
	expect(typeof mod.runLandTrain).toBe("function");
	const shas = ["3f4d7e2c", "815717a2", "a18a81ca", "c7ecac13", "74d56b51", "26bde08c"];
	const candidates = shas.map((sha) => ({ bead: sha, sha, base: "tip-0", diffSha256: `diff-${sha}` }));
	const { deps, state } = fakeWorld();
	const first = await mod.runLandTrain!(candidates, deps, { trainId: "train-six-a" });
	expect(first.landed.map((row) => row.candidate.sha)).toEqual(shas.slice(0, 4));
	expect(first.deferred.map((c) => c.sha)).toEqual(shas.slice(4));
	expect(state.gates).toBe(1);
	expect(state.rows.filter((row) => row.outcome === "deferred").map((row) => [row.trainId, row.position])).toEqual([
		["train-six-a", 5], ["train-six-a", 6],
	]);
	const second = await mod.runLandTrain!(first.deferred, deps, { trainId: "train-six-b" });
	expect(second.landed.map((row) => row.candidate.sha)).toEqual(shas.slice(4));
	expect(state.gates).toBe(2);
	expect(state.lands).toBe(2);
	expect(state.pushed).toEqual(shas);
});

test("LANDTRAIN1 one bad change among the six never lands and does not take the five good changes down", async () => {
	expect(typeof mod.runLandTrain).toBe("function");
	const shas = ["3f4d7e2c", "815717a2", "a18a81ca", "c7ecac13", "74d56b51", "26bde08c"];
	const bad = "a18a81ca";
	const candidates = shas.map((sha) => ({ bead: sha, sha, base: "tip-0", diffSha256: `diff-${sha}` }));
	const { deps, state } = fakeWorld({ red: new Set([bad]) });
	let pending = candidates;
	const landed: string[] = [];
	let reworked: string[] = [];
	let trains = 0;
	while (pending.length > 0) {
		const result = await mod.runLandTrain!(pending, deps, { trainId: `train-bad-${String(++trains)}` });
		landed.push(...result.landed.map((row) => row.candidate.sha));
		reworked = reworked.concat(result.reworked.map((row) => row.candidate.sha));
		pending = result.deferred;
	}
	expect(landed).toEqual(shas.filter((sha) => sha !== bad));
	expect(reworked).toEqual([bad]);
	expect(state.pushed).not.toContain(bad);
	expect(state.pushed).toEqual(shas.filter((sha) => sha !== bad));
	expect(new Set(state.pushed).size).toBe(5);
});

test("LANDTRAIN1 re-stacks and re-gates when main moves during the gate instead of landing a stale tip", async () => {
	expect(typeof mod.runLandTrain).toBe("function");
	const { deps, state } = fakeWorld();
	const gate = deps.gate as (tip: string) => Promise<{ green: boolean; reason?: string }>;
	deps.gate = async (tip: string) => {
		const verdict = await gate(tip);
		if (state.gates === 1) state.tip = "tip-moved";
		return verdict;
	};
	const result = await mod.runLandTrain!([candidate("one")], deps, { trainId: "train-move" });
	expect(result.gates).toBe(2);
	expect(state.lands).toBe(1);
	expect(state.pushed).toEqual(["one"]);
	expect(state.tip).toBe("tip-moved/one");
});

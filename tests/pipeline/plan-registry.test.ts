import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { planVerdictPath, recordPlanVerdict, type evaluatePlanGate as evaluateGate } from "../../src/plan-gate.ts";
import { planSliceDigests } from "../../src/planning-convert.ts";
import { sha256Hex } from "../../src/self-replay-receipt.ts";
import { lineCount } from "../../scripts/module-size-check.ts";
import { fixtureDeadlineS, runFixture } from "../cli/fixture-process.ts";

// The planted box selects an actual parent file at runtime rather than the candidate module.
const { evaluatePlanGate } = await import(process.env.CONVEYOR_PARENT_MODULE ?? "../../src/plan-gate.ts") as { evaluatePlanGate: typeof evaluateGate };
const root = resolve(import.meta.dir, "../..");
const tuning = { targets: { plan_present: true }, weights: { plan_present: 1 } };
const issues = ".beads/issues.jsonl";
const acceptance = "- [ ] [a] [build] control: `true` -> rc 0";
const slice = (slug: string, title: string) => [
	"```text", `### ${slug} — ${title}`, "type: task priority: 1", "labels: plan:test, mission:test",
	"depends-on: (none)", "existing: (new)", "discovered-from: registry-oracle",
	`WHAT: (a) Deliver ${title}.`, "WHY: Keep the reviewed contract exact.", "ACCEPTANCE:", acceptance,
	"NO-CLAIM: Fixture only.", "```", "",
].join("\n");
const alpha = slice("first", "First default slice");
const betaFirst = slice("first", "First alternate slice");
const betaNext = slice("next", "Next alternate slice");
const row = (id: string, external_ref: string, dependencies: object[] = []) => ({
	id, external_ref, dependencies, acceptance_criteria: acceptance, status: "open", assignee: null, labels: ["mission:" + external_ref.split(":")[0]],
});
const defaultRow = row("kit-a1", "alpha:first");
const firstRow = row("kit-b1", "beta:first");
const edge = (depends_on_id: string) => ({ issue_id: "kit-b2", depends_on_id, type: "blocks" });
const nextRow = row("kit-b2", "beta:next", [edge("kit-a1"), edge("kit-b1")]);
const seed = [defaultRow, firstRow, nextRow];
afterAll(cleanupAllOwnedTmp);

function fixture() {
	const repoRoot = ownedTmp("conveyor-plan-registry").path;
	const write = (path: string, text: string) => writeFileSync(join(repoRoot, path), text);
	mkdirSync(join(repoRoot, ".omp"));
	mkdirSync(join(repoRoot, ".beads"));
	write(".omp/plan.toml", '[plan]\nname = "alpha"\npath = "ROADMAP.md"\n[plans.beta]\npath = "BETA.md"\n[plans.empty]\npath = "EMPTY.md"\n');
	write("ROADMAP.md", alpha);
	write("BETA.md", betaFirst + betaNext);
	write("EMPTY.md", "# No executable slices\n");
	const rows = (values: readonly object[]) => write(issues, values.map(value => JSON.stringify(value)).join("\n") + "\n");
	rows(seed);
	const path = (mission: string) => mission === "alpha" ? "ROADMAP.md" : "BETA.md";
	const record = (mission: string) => recordPlanVerdict({
		repoRoot, mission, planPath: path(mission), trackerIssuesPath: issues, tuning,
		score: { kind: "mission", repo: repoRoot, mission, status: "PASS", weighted_score: 100, metrics: {} },
	});
	const reviews = (copies: readonly (readonly [string, string, string, string])[], schema: 1 | 2 = 2) => write(".omp/plan-reviews.jsonl", copies.map(([mission, slug, bead_id, source]) => JSON.stringify({
		schema, mission, slug, ...(schema === 2 ? { bead_id } : {}), reviewer: "IndependentReviewer", author: "PlanAuthor",
		slice_sha256: planSliceDigests(source)[slug], plan_revision: sha256Hex(source),
	})).join("\n") + "\n");
	const gate = (ref: string, evaluate = evaluatePlanGate, beadId: string | null = seed.find(row => row.external_ref === ref)?.id ?? null) => evaluate({ repoRoot, mission: "alpha", planPath: "ROADMAP.md",
		beadExternalRef: ref, beadId, seat: "AdmittingSeat", tuning });
	return { repoRoot, write, rows, record, reviews, gate };
}

const bothReviews = [["alpha", "first", "kit-a1", alpha], ["beta", "first", "kit-b1", betaFirst + betaNext],
	["beta", "next", "kit-b2", betaFirst + betaNext]] as const;

async function mutant(module: "plan-gate" | "plan-verdict", from: string, to: string): Promise<typeof evaluateGate> {
	const tmp = ownedTmp("conveyor-plan-mutant");
	const selected = join(root, "src", `${module}.ts`);
	const built = await Bun.build({
		entrypoints: [join(root, "src/plan-gate.ts")], outdir: tmp.path, target: "bun",
		plugins: [{ name: "conveyor-plan-mutant", setup(build) {
			build.onLoad({ filter: /plan-(gate|verdict)\.ts$/ }, ({ path }) => {
				if (path !== selected) return;
				const source = readFileSync(path, "utf8");
				const parts = source.split(from);
				if (parts.length !== 2) throw new Error(`Expected one mutation site in ${module}`);
				return { contents: parts.join(to), loader: "ts" };
			});
		} }],
	});
	const entry = built.outputs.find(output => output.kind === "entry-point");
	if (!built.success || !entry) throw new Error(`Could not materialize ${module} mutant`, { cause: built.logs });
	const mod = await import(entry.path) as { evaluatePlanGate: typeof evaluateGate };
	return mod.evaluatePlanGate;
}

test("conveyor plan_registry P_H31", async () => {
	const f = fixture();
	f.record("alpha");
	f.record("beta");
	f.reviews(bothReviews);
	expect(f.gate("beta:first")).toMatchObject({ ok: true, mission: "beta", sliceSha256: planSliceDigests(betaFirst).first });
	expect(f.gate("alpha:first")).toMatchObject({ ok: true, mission: "alpha", sliceSha256: planSliceDigests(alpha).first });
	for (const ref of ["bogus:first", "empty:first", "beta:missing", "beta: first"]) {
		expect(f.gate(ref)).toMatchObject({ ok: false, reasons: expect.arrayContaining(["SLICE_UNRESOLVED"]) });
	}
	const useDefault = await mutant("plan-gate", "registry.missions.get(selectedMission)", "registry.primary");
	expect(f.gate("beta:first", useDefault)).toMatchObject({ ok: false, reasons: expect.arrayContaining(["SLICE_UNRESOLVED"]) });
	expect(f.gate("alpha:first", useDefault).ok).toBe(true);
}, fixtureDeadlineS(10) * 1000);

test("conveyor plan_registry P_H32", async () => {
	const f = fixture();
	f.record("beta");
	f.reviews(bothReviews);
	expect(f.gate("beta:first", evaluatePlanGate, "kit-b1").ok).toBe(true);
	expect(f.gate("beta:first", evaluatePlanGate, "kit-wrong").reasons).toContain("REVIEW_STALE");
	const ignoreRequestedIdentity = await mutant("plan-gate", "record.bead_id === requestedBead && tracked === requestedBead", "record.bead_id === tracked");
	expect(f.gate("beta:first", ignoreRequestedIdentity, "kit-wrong").ok).toBe(true);
	const changed = betaNext.replaceAll("Next alternate slice", "Rewritten alternate slice");
	f.write("BETA.md", betaFirst + changed);
	expect(f.gate("beta:first").reasons).toContain("STALE_PLAN");
	f.record("beta");
	expect(f.gate("beta:first").ok).toBe(true);
	expect(f.gate("beta:next").reasons).toContain("REVIEW_STALE");
	f.rows([defaultRow, { ...firstRow, id: "kit-replaced" }, { ...nextRow, dependencies: [edge("kit-replaced")] }]);
	f.record("beta");
	expect(f.gate("beta:first").reasons).toContain("REVIEW_STALE");
	f.reviews([["alpha", "first", "kit-a1", alpha], ["beta", "first", "kit-replaced", betaFirst + changed], ["beta", "next", "kit-b2", betaFirst + betaNext]]);
	expect(f.gate("beta:first", evaluatePlanGate, "kit-b1").reasons).toContain("REVIEW_STALE");
	const oldTrackerBinding = await mutant("plan-gate", "record.bead_id === requestedBead && tracked === requestedBead", "record.bead_id === tracked");
	expect(f.gate("beta:first", oldTrackerBinding, "kit-b1").ok).toBe(true);
	const ignoreTrackedIdentity = await mutant("plan-gate", "record.bead_id === requestedBead && tracked === requestedBead", "true");
	expect(f.gate("beta:first", ignoreTrackedIdentity).ok).toBe(true);
	expect(f.gate("beta:next", ignoreTrackedIdentity).reasons).toContain("REVIEW_STALE");
}, fixtureDeadlineS(10) * 1000);

test("conveyor plan_registry P_H46", async () => {
	const f = fixture();
	const { graph: _, ...scoped } = f.record("alpha");
	const oldExportHash = sha256Hex(readFileSync(join(f.repoRoot, issues)));
	// The exact parent can read its own schema-1 receipt; its failure must be the whole-export comparison, not a missing receipt.
	f.write(".omp/plan-verdict.json", JSON.stringify({ ...scoped, schema: 1, graph_revision: oldExportHash }));
	f.reviews(bothReviews, 1);
	f.rows([row("kit-extra", "third:inbox"), nextRow, { ...firstRow, status: "in_progress" },
		{ ...defaultRow, status: "in_progress", assignee: "Builder", comments: ["claimed"], acceptance_criteria: acceptance.replace("[ ]", "[x]") }]);
	const current = f.gate("alpha:first");
	if (!current.ok) throw new Error(`not ok P_H46: unchanged mission refused after a claim or unrelated tracker write: ${current.detail}`);
	const wholeExport = await mutant("plan-verdict", "current.revision !== input.expected.graphRev",
		`sha256Hex(readBoundedFile(resolve(input.repoRoot, input.trackerIssuesPath), TRACKER_BYTES, "fixture graph")) !== ${JSON.stringify(oldExportHash)}`);
	expect(f.gate("alpha:first", wholeExport).reasons).toContain("STALE_GRAPH");
	f.rows(seed);
	expect(f.gate("alpha:first", wholeExport).ok).toBe(true);

	f.record("beta");
	f.rows([firstRow, { ...nextRow, dependencies: [...nextRow.dependencies].reverse() }, defaultRow]);
	expect(f.gate("beta:next").ok).toBe(true);
	for (const [moved, field] of [
		[[defaultRow, firstRow, { ...nextRow, dependencies: [edge("kit-a1")] }], "kit-b2 dependencies"],
		[[defaultRow, firstRow, { ...nextRow, acceptance_criteria: acceptance.replace("true", "false") }], "kit-b2 acceptance_criteria"],
		[[...seed, row("kit-b3", "beta:extra")], "kit-b3 added"],
		[[defaultRow, { ...firstRow, external_ref: "beta:rebound" }, nextRow], "kit-b1 external_ref"],
		[[defaultRow, nextRow], "kit-b1 removed"],
	] as const) {
		f.rows(moved);
		const stale = f.gate("beta:next");
		expect(stale.ok).toBe(false);
		expect(stale.reasons).toContain("STALE_GRAPH");
		expect(stale.detail).toContain(field);
	}
	for (const bad of [[...seed, { ...firstRow, id: "kit-duplicate" }], [...seed, { ...nextRow, external_ref: "other:next" }],
		[defaultRow, firstRow, { ...nextRow, dependencies: [{ ...edge("kit-a1"), issue_id: "kit-b1" }] }]]) {
		f.rows(bad);
		expect(f.gate("beta:next").ok).toBe(false);
		expect(() => f.record("beta")).toThrow();
	}
	f.write(issues, "not a readable tracker row\n");
	expect(f.gate("beta:next").reasons).toContain("GRAPH_UNREADABLE");
	unlinkSync(join(f.repoRoot, issues));
	expect(f.gate("beta:next").reasons).toContain("GRAPH_UNREADABLE");
}, fixtureDeadlineS(10) * 1000);

test("conveyor plan_registry neighboring control", () => {
	const f = fixture();
	const { graph: _, ...legacy } = f.record("beta");
	f.reviews(bothReviews);
	f.write("BETA.md", betaFirst + betaNext.replaceAll("Next alternate slice", "Edited alternate slice"));
	expect(f.gate("beta:first").reasons).toContain("STALE_PLAN");
	f.record("beta");
	expect(f.gate("beta:first").ok).toBe(true);
	unlinkSync(join(f.repoRoot, planVerdictPath("beta")));
	f.write(".omp/plan-verdict.json", JSON.stringify({ ...legacy, schema: 1, graph_revision: sha256Hex(readFileSync(join(f.repoRoot, issues))) }));
	expect(f.gate("beta:first").reasons).toContain("GRAPH_REQUIRES_REGRADE");
	for (const [file, title] of [
		["tests/pipeline/admit-plan.test.ts", "plan-gate evaluate: self-review, stale slice, stale graph, invalid verdict and unresolved slice each refuse"],
		["tests/cli/plan-admission.test.ts", "PLANVERDICT1 rejects stale graph revision for build admission"],
	] as const) {
		const run = runFixture(["bun", "test", `./${file}`, "-t", `^${title}$`], { cwd: root, floor_s: 10 });
		const output = new TextDecoder().decode(run.stderr) + new TextDecoder().decode(run.stdout);
		expect(output.split("\n").map(line => line.trim())).toEqual(expect.arrayContaining(["1 pass", "0 fail"]));
		expect(output).toContain("Ran 1 test across 1 file.");
		expect(run.rc).toBe(0);
	}
}, fixtureDeadlineS(24) * 1000);

test("module ceiling plan_registry", () => {
	// Git blob at the original candidate parent 1c5e968489616b36d168258ba295ed9267406ac5; kept strict after re-parenting onto 120e744f81.
	// Keep the measured baseline usable in the history-free staged export as well.
	const parent = { lines: 1274, bytes: 80288, longestByteLine: 403 };
	const path = "src/planning-score.ts";
	const text = readFileSync(join(root, path), "utf8");
	const current = { lines: lineCount(text), bytes: Buffer.byteLength(text),
		longestByteLine: text.split("\n").reduce((max, line) => Math.max(max, Buffer.byteLength(line)), 0) };
	expect(current.lines).toBeLessThanOrEqual(parent.lines);
	expect(current.bytes).toBeLessThanOrEqual(parent.bytes);
	expect(current.longestByteLine).toBeLessThanOrEqual(parent.longestByteLine);
	console.log(`plan_registry module ceiling ${JSON.stringify({ parent, current })}`);
});

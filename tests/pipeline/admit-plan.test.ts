// PLANSTATION1 (ompkit-23a46): the conveyor admits a bead only after a fresh bound plan verdict and
// a recorded non-author plan review for its slice (chief binding, Board #182356: verdict per project
// at the plan revision; review per bead slice; DS-2: reviewer is neither the plan author nor the
// admitting actor). Admission refuses before any claim, reservation or role spawn with
// BLOCKED:plan-gate naming the reasons and failing metrics.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { planningFixture } from "../cli/planning-convert.helpers.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { evaluatePlanGate, planVerdictPath, recordPlanVerdict } from "../../src/plan-gate.ts";
import { planSliceDigests } from "../../src/planning-convert.ts";
// Plant-aware module binding: scripts/plant-parent.sh sets PLANNING_CONVERT_MODULE to the parent's copy,
// so the DS-2 identity arms are proven red without this change (the round-1 self-admit oracle).
const { readPlanningAdmission } = (await import(
	process.env["PLANNING_CONVERT_MODULE"] ?? "../../src/planning-convert.ts"
)) as typeof import("../../src/planning-convert.ts");
import { loadPlanningScoreConfig, runPlanningScore, type MissionScore, type PlanningScoreTuning } from "../../src/planning-score.ts";
import { readScopedPlanGraph, scorerIdentity } from "../../src/plan-verdict.ts";
import { sha256Hex } from "../../src/self-replay-receipt.ts";

afterAll(cleanupAllOwnedTmp);

const KIT_ROOT = resolve(import.meta.dir, "../..");
const SCRATCH = ownedTmp("admit-plan-test").path;
const PLAN_FILE = "PLAN_demo.md";
const SLICE = "slice-one";
const graphFile = ".beads/issues.jsonl";
const verdictFile = planVerdictPath("demo");
const planned = {
	id: "kit-plan1", title: "bead", external_ref: `demo:${SLICE}`, labels: ["plan:demo", "mission:demo"],
	acceptance_criteria: "- [ ] [a] [build] control: `true` -> rc 0",
};
const PLAN_SOURCE = [
	"# Demo plan",
	"",
	"```text",
	`### ${SLICE} — first slice`,
	"type: task priority: 1",
	"labels: plan:demo, mission:demo",
	"depends-on: (none)",
	"existing: (new)",
	"discovered-from: plan-test",
	"WHAT: (a) slice-one ships the demo product.",
	"WHY: The demo plan gate needs one parsed slice.",
	"ACCEPTANCE:",
	"- [ ] [a] [build] control: the demo slice builds: `true` -> rc 0",
	"- [ ] [a] [build] planted: the demo slice refuses a bad input: `false` -> rc 1",
	"NO-CLAIM: test fixture only.",
	"```",
	"",
].join("\n");

function flags(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}
function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}
function bindBead(h: Harness, bead: string, externalRef: string | null): void {
	const rows = JSON.parse(readFileSync(h.beadFile(bead), "utf8")) as Record<string, unknown>[];
	rows[0] = { ...rows[0], external_ref: externalRef };
	writeFileSync(h.beadFile(bead), JSON.stringify(rows));
}
function beadRow(h: Harness, bead: string): { status: string; assignee: string | null } {
	return (JSON.parse(readFileSync(h.beadFile(bead), "utf8")) as { status: string; assignee: string | null }[])[0] as { status: string; assignee: string | null };
}
function spawns(h: Harness, bead: string): number {
	return h.calls("omp").filter((line) => line.includes(bead)).length;
}
function claims(h: Harness, bead: string): number {
	return h.calls("br").filter((line) => line.includes(`update ${bead}`) && line.includes("--claim")).length;
}
function reserves(h: Harness): number {
	return h.calls("omp-kit").filter((line) => line.startsWith("omp-kit reserve")).length;
}
function checkouts(h: Harness): number {
	return h.calls("ovnfs").filter((line) => line.startsWith("ovnfs new")).length;
}
/** The fleet overlay is pinned away so the gate's tuning never depends on the operator machine. */
function controlledEnv(h: Harness, extra: Record<string, string> = {}): Record<string, string> {
	return { OMP_KIT_FLEET_CONFIG: join(h.dir, "absent-fleet.toml"), ...extra };
}
function tuningFor(h: Harness): PlanningScoreTuning {
	const prior = process.env["OMP_KIT_FLEET_CONFIG"];
	process.env["OMP_KIT_FLEET_CONFIG"] = join(h.dir, "absent-fleet.toml");
	try {
		return loadPlanningScoreConfig(KIT_ROOT, h.repo, process.env["HOME"] ?? "").tuning;
	} finally {
		if (prior === undefined) delete process.env["OMP_KIT_FLEET_CONFIG"];
		else process.env["OMP_KIT_FLEET_CONFIG"] = prior;
	}
}
function writePlanRepo(h: Harness): void {
	mkdirSync(join(h.repo, ".omp"), { recursive: true });
	writeFileSync(join(h.repo, ".omp", "plan.toml"), `[plan]\nname = "demo"\npath = "${PLAN_FILE}"\n`);
	writeFileSync(join(h.repo, PLAN_FILE), PLAN_SOURCE);
	mkdirSync(join(h.repo, ".beads"), { recursive: true });
	writeFileSync(join(h.repo, graphFile), `${JSON.stringify(planned)}\n`);
}
function passScore(): MissionScore {
	return {
		kind: "mission", repo: "demo", mission: "demo", status: "PASS", weighted_score: 100,
		metrics: { plan_present: { value: true, target: true, status: "PASS", weight: 1 } },
	};
}
function failScore(): MissionScore {
	return {
		kind: "mission", repo: "demo", mission: "demo", status: "FAIL", weighted_score: 31,
		metrics: {
			plan_present: { value: true, target: true, status: "PASS", weight: 1 },
			converted_once: { value: false, target: true, status: "FAIL", weight: 1 },
			coverage_checks: { value: false, target: true, status: "FAIL", weight: 1 },
			plan_rounds: { value: 1, target: 4, status: "FAIL", weight: 1 },
			bead_breadth: { value: false, target: true, status: "FAIL", weight: 1 },
		},
	};
}
function recordVerdict(h: Harness, score: MissionScore = passScore()): void {
	recordPlanVerdict({
		repoRoot: h.repo, planPath: PLAN_FILE, trackerIssuesPath: ".beads/issues.jsonl",
		mission: "demo", score, tuning: tuningFor(h),
	});
}
function recordReview(h: Harness, over: { reviewer?: string; author?: string; slug?: string; slice_sha256?: string; plan_revision?: string } = {}): void {
	const planBytes = readFileSync(join(h.repo, PLAN_FILE));
	const record = {
		schema: 1, mission: "demo", slug: over.slug ?? SLICE,
		slice_sha256: over.slice_sha256 ?? planSliceDigests(planBytes.toString("utf8"))[SLICE]!,
		plan_revision: over.plan_revision ?? sha256Hex(planBytes),
		reviewer: over.reviewer ?? "ReviewerSeat", author: over.author ?? "AuthorSeat",
		evidence: "docs/plan/reviews/r1.md", recorded_at: "2026-12-18T04:00:00Z",
	};
	writeFileSync(join(h.repo, ".omp", "plan-reviews.jsonl"), `${JSON.stringify(record)}\n`);
}
function planBead(h: Harness, bead: string, externalRef: string | null = `demo:${SLICE}`): void {
	h.mkBead(bead);
	if (externalRef !== null) bindBead(h, bead, externalRef);
	if (bead === planned.id) return;
	const graphPath = join(h.repo, graphFile);
	const rows = readFileSync(graphPath, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
	if (!rows.some((row) => row.id === planned.id)) return;
	writeFileSync(graphPath, `${rows.map((row) => JSON.stringify(row.id === planned.id ? { ...row, id: bead, external_ref: externalRef ?? row.external_ref } : row)).join("\n")}\n`);
}

// ---------------------------------------------------------------------------------------------------
// Control: green verdict + matching non-author slice review dispatches normally.
// ---------------------------------------------------------------------------------------------------
test("admits a bead when the repo plan gate is green and a recorded non-author review matches its slice", async () => {
	const h = await makeHarness();
	writePlanRepo(h);
	planBead(h, "kit-plan1");
	recordVerdict(h);
	recordReview(h);
	const out = await h.run("run", flags(h, "kit-plan1"), controlledEnv(h));
	const ledger = ledgerOf(h, "kit-plan1");
	expect(ledger.planGate?.configured).toBe(true);
	expect(ledger.planGate?.reasons).toEqual([]);
	expect(ledger.planGate?.slug).toBe(SLICE);
	const events = ledger.events.join("\n");
	expect(events).toContain("plan gate green");
	expect(String(out.data["state"]).split(" ")[0]).toBe("CLOSED");
	expect(spawns(h, "kit-plan1")).toBeGreaterThan(0);
	expect(claims(h, "kit-plan1")).toBeGreaterThan(0);
}, fixtureDeadlineS(300) * 1000);

// ---------------------------------------------------------------------------------------------------
// Planted dispatch negatives: each ends BLOCKED:plan-gate naming the failing metrics/reasons, with no
// claim, reservation, checkout or role spawn.
// ---------------------------------------------------------------------------------------------------
test("plan-gate: a red plan verdict blocks dispatch naming the failing metrics and never reserves or spawns", async () => {
	const h = await makeHarness();
	writePlanRepo(h);
	planBead(h, "kit-pg-red");
	recordVerdict(h, failScore());
	recordReview(h);
	const out = await h.run("run", flags(h, "kit-pg-red"), controlledEnv(h));
	expect(out.data["state"]).toBe("BLOCKED:plan-gate");
	const ledger = ledgerOf(h, "kit-pg-red");
	const text = JSON.stringify(out.data) + JSON.stringify(ledger);
	expect(text).toContain("SCORE_FAIL");
	for (const metric of ["bead_breadth", "converted_once", "coverage_checks", "plan_rounds"]) expect(text).toContain(metric);
	expect(ledger.planGate?.metrics).toEqual(["bead_breadth", "converted_once", "coverage_checks", "plan_rounds"]);
	expect(claims(h, "kit-pg-red")).toBe(0);
	expect(reserves(h)).toBe(0);
	expect(checkouts(h)).toBe(0);
	expect(spawns(h, "kit-pg-red")).toBe(0);
	expect(beadRow(h, "kit-pg-red")).toEqual({ ...beadRow(h, "kit-pg-red"), status: "open", assignee: null });
}, fixtureDeadlineS(240) * 1000);

test("plan-gate: a stale plan revision after the verdict is recorded blocks dispatch", async () => {
	const h = await makeHarness();
	writePlanRepo(h);
	planBead(h, "kit-pg-stale");
	recordVerdict(h);
	// An unrelated edit outside the slice changes the plan bytes the verdict was bound to.
	writeFileSync(join(h.repo, PLAN_FILE), `${PLAN_SOURCE}\n## Notes\n`);
	recordReview(h);
	const out = await h.run("run", flags(h, "kit-pg-stale"), controlledEnv(h));
	expect(out.data["state"]).toBe("BLOCKED:plan-gate");
	expect(JSON.stringify(out.data) + JSON.stringify(ledgerOf(h, "kit-pg-stale"))).toContain("STALE_PLAN");
	expect(claims(h, "kit-pg-stale")).toBe(0);
	expect(reserves(h)).toBe(0);
	expect(spawns(h, "kit-pg-stale")).toBe(0);
}, fixtureDeadlineS(240) * 1000);

test("plan-gate: a missing verdict blocks dispatch before any role starts", async () => {
	const h = await makeHarness();
	writePlanRepo(h);
	planBead(h, "kit-pg-missing");
	recordReview(h);
	const out = await h.run("run", flags(h, "kit-pg-missing"), controlledEnv(h));
	expect(out.data["state"]).toBe("BLOCKED:plan-gate");
	expect(JSON.stringify(out.data) + JSON.stringify(ledgerOf(h, "kit-pg-missing"))).toContain("VERDICT_MISSING");
	expect(claims(h, "kit-pg-missing")).toBe(0);
	expect(reserves(h)).toBe(0);
	expect(checkouts(h)).toBe(0);
	expect(spawns(h, "kit-pg-missing")).toBe(0);
}, fixtureDeadlineS(240) * 1000);

test("plan-gate: an absent slice review blocks dispatch even when the verdict is green", async () => {
	const h = await makeHarness();
	writePlanRepo(h);
	planBead(h, "kit-pg-noreview");
	recordVerdict(h);
	const out = await h.run("run", flags(h, "kit-pg-noreview"), controlledEnv(h));
	expect(out.data["state"]).toBe("BLOCKED:plan-gate");
	expect(JSON.stringify(out.data) + JSON.stringify(ledgerOf(h, "kit-pg-noreview"))).toContain("REVIEW_MISSING");
	expect(claims(h, "kit-pg-noreview")).toBe(0);
	expect(reserves(h)).toBe(0);
	expect(checkouts(h)).toBe(0);
	expect(spawns(h, "kit-pg-noreview")).toBe(0);
}, fixtureDeadlineS(240) * 1000);

test("plan-gate: a review by the admitting actor is refused before dispatch (DS-2)", async () => {
	const h = await makeHarness();
	writePlanRepo(h);
	planBead(h, "kit-pg-self");
	recordVerdict(h);
	// The harness admits as TestSeat (AGENT_NAME); the reviewer is that same admitting actor.
	recordReview(h, { reviewer: "TestSeat" });
	const out = await h.run("run", flags(h, "kit-pg-self"), controlledEnv(h));
	expect(out.data["state"]).toBe("BLOCKED:plan-gate");
	expect(JSON.stringify(out.data) + JSON.stringify(ledgerOf(h, "kit-pg-self"))).toContain("REVIEW_SELF_ADMIT");
	expect(claims(h, "kit-pg-self")).toBe(0);
	expect(spawns(h, "kit-pg-self")).toBe(0);
}, fixtureDeadlineS(240) * 1000);

test("plan-gate shadow mode records the would-be refusal and admits", async () => {
	const h = await makeHarness();
	writePlanRepo(h);
	planBead(h, "kit-pg-shadow");
	recordVerdict(h, failScore());
	recordReview(h);
	const out = await h.run("run", flags(h, "kit-pg-shadow"), controlledEnv(h, { PIPELINE_PLAN_GATE: "shadow" }));
	const ledger = ledgerOf(h, "kit-pg-shadow");
	expect(ledger.planGate?.shadow).toBe(true);
	expect(ledger.planGate?.reasons).toContain("SCORE_FAIL");
	expect(ledger.events.join("\n")).toContain("plan gate (shadow): would block BLOCKED:plan-gate");
	expect(String(out.data["state"]).split(" ")[0]).toBe("CLOSED");
	expect(spawns(h, "kit-pg-shadow")).toBeGreaterThan(0);
}, fixtureDeadlineS(300) * 1000);

// ---------------------------------------------------------------------------------------------------
// Direct predicate checks (fast): every named reason, bypassing the pipeline harness.
// ---------------------------------------------------------------------------------------------------
test("plan-gate evaluate: self-review, stale slice, stale graph, invalid verdict and unresolved slice each refuse", async () => {
	const h = await makeHarness();
	writePlanRepo(h);
	const base = { repoRoot: h.repo, mission: "demo", planPath: PLAN_FILE, seat: "TestSeat", tuning: tuningFor(h), beadId: planned.id };
	recordVerdict(h);
	recordReview(h);
	const green = evaluatePlanGate({ ...base, beadExternalRef: `demo:${SLICE}` });
	expect(green.ok).toBe(true);
	expect(green.reasons).toEqual([]);

	// DEF-2 (verdict #182730): aliased seats compare by base identity (RoseSquirrel = RoseSquirrel-w1).
	recordReview(h, { reviewer: "TestSeat-w1", author: "AuthorSeat" });
	const aliasAdmit = evaluatePlanGate({ ...base, beadExternalRef: `demo:${SLICE}` });
	expect(aliasAdmit.reasons).toContain("REVIEW_SELF_ADMIT");
	recordReview(h, { reviewer: "AuthorSeat-builder-ompkit-23a46", author: "AuthorSeat" });
	const aliasReview = evaluatePlanGate({ ...base, beadExternalRef: `demo:${SLICE}` });
	expect(aliasReview.reasons).toContain("REVIEW_SELF_REVIEW");
	recordReview(h, { reviewer: "ReviewerSeat-w2", author: "AuthorSeat" });
	const aliasControl = evaluatePlanGate({ ...base, beadExternalRef: `demo:${SLICE}` });
	expect(aliasControl.ok).toBe(true);

	recordReview(h, { reviewer: "AuthorSeat", author: "AuthorSeat" });
	const selfReview = evaluatePlanGate({ ...base, beadExternalRef: `demo:${SLICE}` });
	expect(selfReview.ok).toBe(false);
	expect(selfReview.reasons).toContain("REVIEW_SELF_REVIEW");

	recordReview(h, { slice_sha256: "0".repeat(64) });
	const staleSlice = evaluatePlanGate({ ...base, beadExternalRef: `demo:${SLICE}` });
	expect(staleSlice.reasons).toContain("REVIEW_STALE");

	recordReview(h);
	writeFileSync(join(h.repo, graphFile), `${JSON.stringify({ ...planned, title: "changed", status: "in_progress", assignee: "Builder" })}\n`);
	expect(evaluatePlanGate({ ...base, beadExternalRef: `demo:${SLICE}` }).ok).toBe(true);
	writeFileSync(join(h.repo, graphFile), `${JSON.stringify({ ...planned, acceptance_criteria: planned.acceptance_criteria.replace("true", "false") })}\n`);
	const staleGraph = evaluatePlanGate({ ...base, beadExternalRef: `demo:${SLICE}` });
	expect(staleGraph.reasons).toContain("STALE_GRAPH");
	expect(staleGraph.detail).toContain("kit-plan1 acceptance_criteria changed");
	planBead(h, planned.id);
	const blocked = await h.run("run", flags(h, planned.id), controlledEnv(h));
	expect(blocked.data["state"]).toBe("BLOCKED:plan-gate");
	expect(ledgerOf(h, planned.id).events.join("\n")).toContain("kit-plan1 acceptance_criteria changed");
	expect(claims(h, planned.id)).toBe(0);
	expect(reserves(h)).toBe(0);

	writeFileSync(join(h.repo, verdictFile), "{not json\n");
	const invalidVerdict = evaluatePlanGate({ ...base, beadExternalRef: `demo:${SLICE}` });
	expect(invalidVerdict.reasons).toContain("VERDICT_INVALID");

	const unresolved = evaluatePlanGate({ ...base, beadExternalRef: "other:slice" });
	expect(unresolved.reasons).toContain("SLICE_UNRESOLVED");
	const noSlice = evaluatePlanGate({ ...base, beadExternalRef: `demo:absent` });
	expect(noSlice.reasons).toContain("SLICE_UNRESOLVED");
}, fixtureDeadlineS(120) * 1000);

test("plan-gate evaluate: the slice digest tracks slice text, not an unrelated edit above the block", () => {
	const before = planSliceDigests(PLAN_SOURCE);
	expect(Object.keys(before)).toEqual([SLICE]);
	const shifted = planSliceDigests(`intro line\n\n${PLAN_SOURCE}`);
	expect(shifted[SLICE]).toBe(before[SLICE]);
	const changed = planSliceDigests(PLAN_SOURCE.replace("ships the demo product", "ships a different product"));
	expect(changed[SLICE]).not.toBe(before[SLICE]);
});

// ---------------------------------------------------------------------------------------------------
// DS-2: planning convert --admit --actor refuses a reviewer equal to the admitting actor or the
// recorded plan author (oracle: var/agent-tmp/planfirst.12683/oracles/self-admit-review.txt).
// ---------------------------------------------------------------------------------------------------
const ORACLE_REVIEW = {
	reviewer: "PeachLeopard", evidence: "REVIEW-r1-deepseek.md", elapsed_minutes: 15, budget_minutes: 60,
	open_objections: [], marginal_value: "specimen: the reviewer is the admitting actor", delivery: { kind: "independent" },
};
function reviewPlan(label: string, review: Record<string, unknown>): string {
	const dir = join(SCRATCH, label);
	mkdirSync(dir, { recursive: true });
	const path = join(dir, "PLAN_demo.md");
	writeFileSync(path, `Planning-Review: ${JSON.stringify(review)}\n`);
	return path;
}

test("plan-gate DS-2: planning convert --admit --actor refuses the admitting actor and accepts a different actor", async () => {
	const planPath = reviewPlan("ds2-self", ORACLE_REVIEW);
	const self = readPlanningAdmission({ planPath, mission: "demo", trackerRoot: SCRATCH, actor: "PeachLeopard" });
	expect(self.verdict).toBe("FAIL");
	expect(self.diagnostics.some((d) => d.code === "REVIEW_SELF_ADMIT")).toBe(true);
	const other = readPlanningAdmission({ planPath, mission: "demo", trackerRoot: SCRATCH, actor: "RoseSquirrel" });
	expect(other.diagnostics.some((d) => d.code === "REVIEW_SELF_ADMIT" || d.code === "REVIEW_SELF_REVIEW")).toBe(false);

	const f = planningFixture();
	const cliSelf = await f.runCli(["planning", "convert", "--admit", "--plan", planPath, "--mission", "demo", "--tracker-root", SCRATCH, "--actor", "PeachLeopard", "--json"]);
	expect(cliSelf.exitCode).toBe(1);
	const cliSelfData = JSON.parse(cliSelf.stdout).data as { admission: { verdict: string; diagnostics: { code: string }[] } };
	expect(cliSelfData.admission.verdict).toBe("FAIL");
	expect(cliSelfData.admission.diagnostics.some((d) => d.code === "REVIEW_SELF_ADMIT")).toBe(true);
	const cliOther = await f.runCli(["planning", "convert", "--admit", "--plan", planPath, "--mission", "demo", "--tracker-root", SCRATCH, "--actor", "RoseSquirrel", "--json"]);
	const cliOtherData = JSON.parse(cliOther.stdout).data as { admission: { diagnostics: { code: string }[] } };
	expect(cliOtherData.admission.diagnostics.some((d) => d.code === "REVIEW_SELF_ADMIT" || d.code === "REVIEW_SELF_REVIEW")).toBe(false);
}, fixtureDeadlineS(120) * 1000);

test("plan-gate DS-2: a Planning-Review naming its own author as reviewer is refused with REVIEW_SELF_REVIEW", () => {
	const planPath = reviewPlan("ds2-author", { ...ORACLE_REVIEW, reviewer: "AuthorSeat", author: "AuthorSeat" });
	const result = readPlanningAdmission({ planPath, mission: "demo", trackerRoot: SCRATCH, actor: "RoseSquirrel" });
	expect(result.verdict).toBe("FAIL");
	expect(result.diagnostics.some((d) => d.code === "REVIEW_SELF_REVIEW")).toBe(true);
});

test("plan-gate DS-2: seat aliases (RoseSquirrel-w1, builder suffix, Board actor id) cannot launder self-admit or self-review", () => {
	const aliasActor = reviewPlan("ds2-alias-actor", { ...ORACLE_REVIEW, reviewer: "PeachLeopard-w1", author: "RoseSquirrel" });
	const selfActor = readPlanningAdmission({ planPath: aliasActor, mission: "demo", trackerRoot: SCRATCH, actor: "PeachLeopard" });
	expect(selfActor.verdict).toBe("FAIL");
	const admitDiagnostic = selfActor.diagnostics.find((d) => d.code === "REVIEW_SELF_ADMIT");
	expect(admitDiagnostic).toBeDefined();
	expect(admitDiagnostic?.message).toContain("PeachLeopard-w1");
	expect(admitDiagnostic?.message).toContain("peachleopard");

	// A Board actor id with a pod suffix resolves to the same base seat as the reviewer.
	const boardActor = readPlanningAdmission({ planPath: aliasActor, mission: "demo", trackerRoot: SCRATCH, actor: "local:user:josh+peachleopard-builder-ompkit-54pd" });
	expect(boardActor.diagnostics.some((d) => d.code === "REVIEW_SELF_ADMIT")).toBe(true);

	const aliasAuthor = reviewPlan("ds2-alias-author", { ...ORACLE_REVIEW, reviewer: "RoseSquirrel-w1", author: "RoseSquirrel" });
	const selfAuthor = readPlanningAdmission({ planPath: aliasAuthor, mission: "demo", trackerRoot: SCRATCH, actor: "PeachLeopard" });
	expect(selfAuthor.verdict).toBe("FAIL");
	const reviewDiagnostic = selfAuthor.diagnostics.find((d) => d.code === "REVIEW_SELF_REVIEW");
	expect(reviewDiagnostic).toBeDefined();
	expect(reviewDiagnostic?.message).toContain("RoseSquirrel-w1");
	expect(reviewDiagnostic?.message).toContain("rosesquirrel");

	// Control: different base seats pass the identity check even when both carry pod suffixes.
	const controlPlan = reviewPlan("ds2-alias-control", { ...ORACLE_REVIEW, reviewer: "RoseSquirrel-w1", author: "TealPuma" });
	const control = readPlanningAdmission({ planPath: controlPlan, mission: "demo", trackerRoot: SCRATCH, actor: "PeachLeopard-w2" });
	expect(control.diagnostics.some((d) => d.code === "REVIEW_SELF_ADMIT" || d.code === "REVIEW_SELF_REVIEW")).toBe(false);
});

// ---------------------------------------------------------------------------------------------------
// Artifact writer: `planning score --record` writes the bound verdict record the gate reads.
// ---------------------------------------------------------------------------------------------------
test("plan-gate record: planning score --record binds status, plan and graph revisions and scorer identity", async () => {
	const h = await makeHarness();
	writePlanRepo(h);
	// Keep the score hermetic: local CI mode with no configured command reports a configuration error instead of calling gh.
	writeFileSync(join(h.repo, ".omp", "planning-score.toml"), '[ci]\nmode = "local"\n');
	const home = join(SCRATCH, "record-home");
	mkdirSync(home, { recursive: true });
	const prior = process.env["OMP_KIT_FLEET_CONFIG"];
	process.env["OMP_KIT_FLEET_CONFIG"] = join(h.dir, "absent-fleet.toml");
	try {
		const result = runPlanningScore({ kitRoot: KIT_ROOT, repoPath: h.repo, cwd: h.repo, home, record: true });
		const data = result.data as { record?: { mission: string; status: string; plan_revision: string; graph_revision: string; scorer_id: string } };
		expect(data.record?.mission).toBe("demo");
		const written = JSON.parse(readFileSync(join(h.repo, verdictFile), "utf8")) as Record<string, unknown>;
		expect(written["schema"]).toBe(2);
		expect(written["mission"]).toBe("demo");
		expect(written["status"]).toBe(data.record?.status);
		expect(written["plan_revision"]).toBe(sha256Hex(readFileSync(join(h.repo, PLAN_FILE))));
		expect(written["graph_revision"]).toBe(readScopedPlanGraph(h.repo, graphFile, "demo", [SLICE]).revision);
		expect(written["scorer_id"]).toBe(data.record?.scorer_id);
		expect(written["scorer_id"]).toBe(scorerIdentity(loadPlanningScoreConfig(KIT_ROOT, h.repo, home).tuning));
	} finally {
		if (prior === undefined) delete process.env["OMP_KIT_FLEET_CONFIG"];
		else process.env["OMP_KIT_FLEET_CONFIG"] = prior;
	}
	// --record with --fleet is refused as a usage error and writes nothing.
	const refused = runPlanningScore({ kitRoot: KIT_ROOT, fleet: true, record: true, home, cwd: h.repo });
	expect(refused.code).toBe(2);
	rmSync(join(h.repo, verdictFile), { force: true });
}, fixtureDeadlineS(180) * 1000);

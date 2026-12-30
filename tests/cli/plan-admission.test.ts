import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { parseTrackerRows, scopedPlanGraph, type PlanVerdictInput, type PlanVerdictAdmission } from "../../src/plan-verdict.ts";
import type { MissionScore, PlanningScoreTuning } from "../../src/planning-score.ts";
import { runPlanningScore } from "../../src/planning-score.ts";
import { applyProjectAdd, applyProjectGoal, planProjectAdd, planProjectGoal } from "../../src/project-add.ts";

// Plant-aware module binding: scripts/plant-parent.sh runs this test with
// PLANVERDICT_MODULE pointing at the parent's copy (or a nonexistent path for
// a new module), so the planted run exercises the parent code, not this tree.
// planStartGate is new in this change: the parent copy has no such export, so
// the planted run fails closed instead of passing vacuously.
const { readPlanVerdict, scorerIdentity, planStartGate } = (await import(
	process.env.PLANVERDICT_MODULE ?? "../../src/plan-verdict.ts"
)) as typeof import("../../src/plan-verdict.ts");
// Plant-aware module binding for the next-unit gate: scripts/plant-parent.sh
// runs this test with PLANNEXT_MODULE pointing at the parent's copy (or a
// nonexistent path: src/plan-next.ts is new in this change), so the planted
// run exercises the parent code, not this tree.
const { planNextUnit } = (await import(
	process.env.PLANNEXT_MODULE ?? "../../src/plan-next.ts"
)) as typeof import("../../src/plan-next.ts");

afterAll(cleanupAllOwnedTmp);

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const scratch = ownedTmp("plan-admission-test", { root: scratchRoot }).path;

const tuning: PlanningScoreTuning = {
	targets: { plan_present: true, plan_rounds: 4 },
	weights: { plan_present: 1, plan_rounds: 1 },
};

function sha(bytes: string): string {
	return createHash("sha256").update(bytes).digest("hex");
}

const slice = [
	"```text", "### first — First slice", "type: task priority: 1", "labels: plan:demo, mission:demo",
	"depends-on: (none)", "existing: (new)", "discovered-from: plan-admission",
	"WHAT: (a) Deliver the first slice.", "WHY: Preserve scoped admission.",
	"ACCEPTANCE:", "- [ ] [a] [build] control: `true` -> rc 0", "NO-CLAIM: Fixture only.", "```", "",
].join("\n");
const planned = { id: "b1", external_ref: "demo:first", acceptance_criteria: "- [ ] [a] [build] control: `true` -> rc 0" };
const graph = (text: string) => text.replace('{"id":"b1"}', JSON.stringify(planned));

function repo(label: string, planBytes: string, graphBytes: string): { root: string; planPath: string; trackerIssuesPath: string } {
	const root = join(scratch, label);
	mkdirSync(root, { recursive: true });
	const planPath = join(root, "PLAN_demo.md");
	const trackerIssuesPath = join(root, "issues.jsonl");
	writeFileSync(planPath, planBytes + slice);
	writeFileSync(trackerIssuesPath, graph(graphBytes));
	return { root, planPath, trackerIssuesPath };
}

function score(mission: string, status: MissionScore["status"]): MissionScore {
	return { kind: "mission", repo: "demo", mission, status, weighted_score: status === "PASS" ? 1 : 0, metrics: {} };
}

function input(over: Partial<PlanVerdictInput> & { root: string; planPath: string; trackerIssuesPath: string; planBytes: string; graphBytes: string }): PlanVerdictInput {
	const { root, planPath, trackerIssuesPath, planBytes, graphBytes, ...rest } = over;
	const approved = scopedPlanGraph("demo", ["first"], parseTrackerRows(graph(graphBytes)));
	return {
		repoRoot: root,
		planPath,
		trackerIssuesPath,
		mission: "demo",
		score: score("demo", "PASS"),
		tuning,
		expected: { mission: "demo", planRev: sha(planBytes + slice), graphRev: approved.revision, graph: approved.binding, scorerId: scorerIdentity(tuning) },
		paused: false,
		...rest,
	};
}

test("PLANVERDICT1 build admission on PASS with matching binding", () => {
	const planBytes = "# demo plan\n";
	const graphBytes = '{"id":"b1"}\n';
	const f = repo("pass", planBytes, graphBytes);
	const result: PlanVerdictAdmission = readPlanVerdict(input({ ...f, planBytes, graphBytes }));
	expect(result.status).toBe("PASS");
	expect(result.admission).toBe("build");
	expect(result.reasons).toEqual([]);
});

test("PLANVERDICT1 preserves FAIL status and allows planning only", () => {
	const planBytes = "# demo plan\n";
	const graphBytes = '{"id":"b1"}\n';
	const f = repo("fail", planBytes, graphBytes);
	const base = input({ ...f, planBytes, graphBytes });
	const result = readPlanVerdict({ ...base, score: score("demo", "FAIL") });
	expect(result.status).toBe("FAIL");
	expect(result.admission).toBe("planning-only");
	expect(result.reasons).toContain("SCORE_FAIL");
});

test("PLANVERDICT1 preserves UNKNOWN status and never waives it to PASS", () => {
	const planBytes = "# demo plan\n";
	const graphBytes = '{"id":"b1"}\n';
	const f = repo("unknown", planBytes, graphBytes);
	const base = input({ ...f, planBytes, graphBytes });
	const result = readPlanVerdict({ ...base, score: score("demo", "UNKNOWN") });
	expect(result.status).toBe("UNKNOWN");
	expect(result.admission).toBe("planning-only");
	expect(result.reasons).toContain("SCORE_UNKNOWN");
});

test("PLANVERDICT1 rejects stale plan revision for build admission", () => {
	const approved = "# approved plan\n";
	const edited = "# approved plan\nplus unreviewed edits\n";
	const graphBytes = '{"id":"b1"}\n';
	const f = repo("stale-plan", edited, graphBytes);
	const base = input({ ...f, planBytes: approved, graphBytes });
	const result = readPlanVerdict(base);
	expect(result.status).toBe("PASS");
	expect(result.admission).toBe("planning-only");
	expect(result.reasons).toContain("STALE_PLAN");
});

test("PLANVERDICT1 rejects stale graph revision for build admission", () => {
	const planBytes = "# approved plan\n";
	const approvedGraph = '{"id":"b1"}\n';
	const unrelated = '{"id":"b2","external_ref":"another:first"}\n';
	const f = repo("stale-graph", planBytes, unrelated + approvedGraph);
	const base = input({ ...f, planBytes, graphBytes: approvedGraph });
	expect(readPlanVerdict(base).admission).toBe("build");
	writeFileSync(f.trackerIssuesPath, unrelated + JSON.stringify({
		...planned, dependencies: [{ issue_id: "b1", depends_on_id: "b2", type: "blocks" }],
	}) + "\n");
	const result = readPlanVerdict(base);
	expect(result.status).toBe("PASS");
	expect(result.admission).toBe("planning-only");
	expect(result.reasons).toContain("STALE_GRAPH");
	expect(result.graphFindings).toEqual(["b1 dependencies changed"]);
});

test("PLANVERDICT1 rejects scorer mismatch for build admission", () => {
	const planBytes = "# demo plan\n";
	const graphBytes = '{"id":"b1"}\n';
	const f = repo("scorer", planBytes, graphBytes);
	const base = input({ ...f, planBytes, graphBytes });
	const other: PlanningScoreTuning = { targets: { plan_present: false, plan_rounds: 4 }, weights: { plan_present: 1, plan_rounds: 1 } };
	const result = readPlanVerdict({ ...base, tuning: other });
	expect(result.admission).toBe("planning-only");
	expect(result.reasons).toContain("SCORER_MISMATCH");
});

test("PLANVERDICT1 treats phantom mission as UNKNOWN", () => {
	const planBytes = "# demo plan\n";
	const graphBytes = '{"id":"b1"}\n';
	const f = repo("phantom", planBytes, graphBytes);
	const base = input({ ...f, planBytes, graphBytes });
	const result = readPlanVerdict({ ...base, score: score("other", "PASS") });
	expect(result.status).toBe("UNKNOWN");
	expect(result.admission).toBe("planning-only");
	expect(result.reasons).toContain("PHANTOM_MISSION");
});

test("PLANVERDICT1 never resumes an explicit pause", () => {
	const planBytes = "# demo plan\n";
	const graphBytes = '{"id":"b1"}\n';
	const f = repo("paused", planBytes, graphBytes);
	const base = input({ ...f, planBytes, graphBytes });
	const result = readPlanVerdict({ ...base, paused: true });
	expect(result.status).toBe("PASS");
	expect(result.admission).toBe("planning-only");
	expect(result.reasons).toContain("PAUSED");
});

test("PLANVERDICT1 treats unreadable plan as UNKNOWN", () => {
	const planBytes = "# demo plan\n";
	const graphBytes = '{"id":"b1"}\n';
	const f = repo("missing", planBytes, graphBytes);
	const base = input({ ...f, planBytes, graphBytes });
	const result = readPlanVerdict({ ...base, planPath: join(f.root, "PLAN_gone.md") });
	expect(result.admission).toBe("planning-only");
	expect(result.reasons).toContain("PLAN_UNREADABLE");
});

test("PLANNEXT1 control", () => {
	const planBytes = "# demo plan\n";
	const graphBytes = '{"id":"b1"}\n';
	const f = repo("next-control", planBytes, graphBytes);
	const verdict = readPlanVerdict(input({ ...f, planBytes, graphBytes }));
	expect(verdict.admission).toBe("build");
	const decision = planNextUnit({ verdict, amendmentImpact: "none" });
	expect(decision.proceed).toBe(true);
	expect(decision.admission).toBe("build");
	expect(decision.verdictStatus).toBe("PASS");
	expect(decision.reasons).toEqual([]);
	expect(decision.quiesce).toBeNull();
});

test("PLANNEXT1 planted", () => {
	const planBytes = "# approved plan\n";
	const graphBytes = '{"id":"b1"}\n';
	const f = repo("next-planted", "# approved plan\nplus unreviewed edits\n", graphBytes);
	const stale = readPlanVerdict(input({ ...f, planBytes, graphBytes }));
	expect(stale.admission).toBe("planning-only");
	const stopped = planNextUnit({ verdict: stale, amendmentImpact: "affected" });
	expect(stopped.proceed).toBe(false);
	expect(stopped.admission).toBe("planning-only");
	expect(stopped.reasons).toContain("ADMISSION_NOT_BUILD");
	expect(stopped.reasons).toContain("AMENDMENT_AFFECTED");
	expect(stopped.quiesce).not.toBeNull();
	expect(stopped.quiesce?.preserveEdits).toBe(true);
	expect(stopped.quiesce?.preserveLeases).toBe(true);
	expect(stopped.quiesce?.transferEvidence).toBe(true);
	expect(stopped.quiesce?.explicitPause).toBe(true);
	expect(stopped.quiesce?.forbidden).toEqual([
		"destructive-kill",
		"automatic-publication",
		"observer-assignment",
		"goal-rewrite",
	]);
	const g = repo("next-planted-build", planBytes, graphBytes);
	const build = readPlanVerdict(input({ ...g, planBytes, graphBytes }));
	expect(build.admission).toBe("build");
	const unknown = planNextUnit({ verdict: build, amendmentImpact: "unknown" });
	expect(unknown.proceed).toBe(false);
	expect(unknown.quiesce).not.toBeNull();
	expect(unknown.reasons).toContain("AMENDMENT_UNKNOWN");
});
function failScore(): MissionScore {
	return {
		kind: "mission",
		repo: "demo",
		mission: "demo",
		status: "FAIL",
		weighted_score: 0,
		metrics: {
			bead_breadth: { value: 0, target: 1, status: "FAIL", weight: 1 },
			main_green: { value: null, target: 1, status: "UNKNOWN", weight: 1 },
		},
	};
}

/** A planning-score stub that never fails, so refusals below must come from the PLANSTART1 gate. */
const passScoring = (() => ({ code: 0, data: { kind: "summary", status: "PASS", metrics: {} } })) as unknown as typeof runPlanningScore;

test("PLANSTART1 control", async () => {
	const planBytes = "# demo plan\n";
	const graphBytes = '{"id":"b1"}\n';
	const home = join(scratch, "start-home");
	mkdirSync(home, { recursive: true });
	const env = { HOME: home } as NodeJS.ProcessEnv;

	// A passing approved plan admits both scoped operations through the shared bound admission.
	const g = repo("start-control", planBytes, graphBytes);
	const pass = readPlanVerdict(input({ ...g, planBytes, graphBytes }));
	expect(pass.status).toBe("PASS");
	expect(pass.admission).toBe("build");
	expect(pass.failing).toEqual([]);
	expect(planStartGate(pass).ok).toBe(true);
	// The project-add entry consumes it: green passes the gate and plans a
	// standalone project without requiring fleet turn-on configuration.
	const planned = planProjectAdd({ repo: g.root, session: "startgate", workers: 1, profile: "codex", env, deps: { planningScore: passScoring }, planStart: { verdict: pass } });
	if (!planned.ok) throw new Error(`${planned.code}: ${planned.detail}`);
	expect(planned.plan.turnOn).toBeNull();
	expect(planned.plan.seats).toEqual([]);
	expect(planned.plan.deliveries).toEqual([]);
	// The goal-delivery boundary consumes the same verdict: the next unit proceeds.
	const next = planNextUnit({ verdict: pass, amendmentImpact: "none" });
	expect(next.proceed).toBe(true);
	expect(next.quiesce).toBeNull();
	// The bound goal-set planner passes the same gate (it stops later at the
	// missing fleet-watch entry, never on the admission).
	const greenGoalPlan = await planProjectGoal({ session: "startgate", set: "Do the scoped thing", env, planStart: { verdict: pass } });
	expect(greenGoalPlan.ok).toBe(false);
	if (greenGoalPlan.ok) throw new Error("green goal unexpectedly planned without a registered seat");
	expect(greenGoalPlan.code).not.toBe("PLAN_GATE_RED");

	// A failing plan refuses every entry with PLAN_GATE_RED naming every failing metric.
	const r = repo("start-red", planBytes, graphBytes);
	const red = readPlanVerdict(input({ ...r, planBytes, graphBytes, score: failScore() }));
	expect(red.status).toBe("FAIL");
	expect(red.admission).toBe("planning-only");
	expect(red.reasons).toContain("SCORE_FAIL");
	expect(red.failing).toEqual(["bead_breadth"]);
	const refused = planStartGate(red);
	expect(refused.ok).toBe(false);
	if (refused.ok) throw new Error("a failing plan admitted start");
	expect(refused.code).toBe("PLAN_GATE_RED");
	expect(refused.detail).toContain("bead_breadth");
	expect(refused.detail).not.toContain("main_green");
	// The project-add planner refuses before any side effect ...
	const redPlan = planProjectAdd({ repo: r.root, session: "startgate", workers: 1, profile: "codex", env, deps: { planningScore: passScoring }, planStart: { verdict: red } });
	expect(redPlan.ok).toBe(false);
	if (redPlan.ok) throw new Error("a failing plan planned a project add");
	expect(redPlan.code).toBe("PLAN_GATE_RED");
	// ... the apply refuses with zero writes ...
	// The turn-on path resolves (no side effect), so the refusal below must
	// come from the PLANSTART1 gate inside the planner, before any mint.
	const applyEnv = { HOME: home, OMP_KIT_RESPAWN_SEAT: join(home, "turn-on") } as NodeJS.ProcessEnv;
	const redApply = await applyProjectAdd({ repo: r.root, session: "startgate", workers: 1, profile: "codex", env: applyEnv,
		deps: { planningScore: passScoring }, planStart: { verdict: red } });
	expect(redApply.ok).toBe(false);
	if (redApply.ok) throw new Error("a failing plan applied a project add");
	expect(redApply.code).toBe("PLAN_GATE_RED");
	expect(redApply.detail).toContain("bead_breadth");
	expect(existsSync(join(r.root, ".omp", "fleet.json"))).toBe(false);
	// ... and the goal-delivery send refuses before any dispatch.
	let sends = 0;
	const throwingIo = {
		run: (_argv: readonly string[]) => { sends += 1; return { code: 0, out: "{}" }; },
		readSessionFile: (_path: string) => null,
		wait: async (_ms: number) => {},
	};
	const redGoal = await applyProjectGoal({ session: "startgate", set: "Do the scoped thing", env, deps: { io: throwingIo }, planStart: { verdict: red } });
	expect(redGoal.ok).toBe(false);
	if (redGoal.ok) throw new Error("a failing plan sent a goal");
	expect(redGoal.code).toBe("PLAN_GATE_RED");
	expect(sends).toBe(0);

	// Missing, stale, and mismatched evidence refuse, naming the blocker.
	const m = repo("start-missing", planBytes, graphBytes);
	const missing = readPlanVerdict(input({ ...m, planBytes, graphBytes, planPath: join(m.root, "PLAN_gone.md") }));
	expect(missing.admission).toBe("planning-only");
	const missingGate = planStartGate(missing);
	expect(missingGate.ok).toBe(false);
	if (missingGate.ok) throw new Error("a missing plan admitted start");
	expect(missingGate.code).toBe("PLAN_GATE_RED");
	expect(missingGate.detail).toContain("PLAN_UNREADABLE");
	const s = repo("start-stale", "# approved plan\nplus unreviewed edits\n", graphBytes);
	const stale = readPlanVerdict(input({ ...s, planBytes, graphBytes }));
	expect(stale.reasons).toContain("STALE_PLAN");
	const staleGate = planStartGate(stale);
	if (staleGate.ok) throw new Error("a stale plan admitted start");
	expect(staleGate.code).toBe("PLAN_GATE_RED");
	expect(staleGate.detail).toContain("STALE_PLAN");
	const c = repo("start-mismatch", planBytes, graphBytes);
	const other: PlanningScoreTuning = { targets: { plan_present: false, plan_rounds: 4 }, weights: { plan_present: 1, plan_rounds: 1 } };
	const mismatch = readPlanVerdict(input({ ...c, planBytes, graphBytes, tuning: other }));
	expect(mismatch.reasons).toContain("SCORER_MISMATCH");
	const mismatchGate = planStartGate(mismatch);
	if (mismatchGate.ok) throw new Error("a mismatched scorer admitted start");
	expect(mismatchGate.code).toBe("PLAN_GATE_RED");
	expect(mismatchGate.detail).toContain("SCORER_MISMATCH");
	const p = repo("start-phantom", planBytes, graphBytes);
	const phantom = readPlanVerdict(input({ ...p, planBytes, graphBytes, score: score("other", "PASS") }));
	expect(phantom.status).toBe("UNKNOWN");
	const phantomGate = planStartGate(phantom);
	if (phantomGate.ok) throw new Error("a phantom mission admitted start");
	expect(phantomGate.code).toBe("PLAN_GATE_RED");
	expect(phantomGate.detail).toContain("PHANTOM_MISSION");

	// An explicit pause stays planning-only with its pause preserved; the
	// goal-less state is untouched and no registration or send occurs.
	const u = repo("start-paused", planBytes, graphBytes);
	const paused = readPlanVerdict(input({ ...u, planBytes, graphBytes, paused: true }));
	expect(paused.admission).toBe("planning-only");
	const pausedGate = planStartGate(paused);
	expect(pausedGate.ok).toBe(false);
	if (pausedGate.ok) throw new Error("an explicit pause admitted start");
	expect(pausedGate.code).toBe("PLAN_GATE_RED");
	expect(pausedGate.detail).toContain("PAUSED");
	const quiesced = planNextUnit({ verdict: paused, amendmentImpact: "none" });
	expect(quiesced.proceed).toBe(false);
	expect(quiesced.quiesce?.explicitPause).toBe(true);
	expect(quiesced.quiesce?.preserveEdits).toBe(true);
	expect(quiesced.quiesce?.preserveLeases).toBe(true);
	// Explicit owner pause and drop legs bypass the start gate: they refuse or
	// plan on their own authority, never on PLAN_GATE_RED.
	const pausePlan = await planProjectGoal({ session: "startgate", pause: true, env, planStart: { verdict: red } });
	expect(pausePlan.ok).toBe(false);
	if (pausePlan.ok) throw new Error("pause unexpectedly planned without a registered seat");
	expect(pausePlan.code).not.toBe("PLAN_GATE_RED");
	const dropApply = await applyProjectGoal({ session: "startgate", drop: true, env, deps: { io: throwingIo }, planStart: { verdict: red } });
	expect(dropApply.ok).toBe(false);
	if (dropApply.ok) throw new Error("drop unexpectedly applied without a registered seat");
	expect(dropApply.code).not.toBe("PLAN_GATE_RED");
	expect(sends).toBe(0);
});

test("PLANSTART1 planted", () => {
	const planBytes = "# approved plan\n";
	const graphBytes = '{"id":"b1"}\n';
	const f = repo("start-planted", "# approved plan\nplus unreviewed edits\n", graphBytes);
	const stale = readPlanVerdict(input({ ...f, planBytes, graphBytes }));
	expect(stale.admission).toBe("planning-only");
	expect(stale.reasons).toContain("STALE_PLAN");
	// New in this change: the shared start gate refuses the stale admission.
	const gate = planStartGate(stale);
	expect(gate.ok).toBe(false);
	if (gate.ok) throw new Error("a stale plan admitted start");
	expect(gate.code).toBe("PLAN_GATE_RED");
	expect(gate.detail).toContain("STALE_PLAN");
	// New in this change: the failing-metric evidence names every FAIL metric.
	const g = repo("start-planted-fail", planBytes, graphBytes);
	const bad = readPlanVerdict(input({ ...g, planBytes, graphBytes, score: failScore() }));
	expect(bad.failing).toEqual(["bead_breadth"]);
	const red = planStartGate(bad);
	if (red.ok) throw new Error("a failing plan admitted start");
	expect(red.code).toBe("PLAN_GATE_RED");
	expect(red.detail).toContain("bead_breadth");
	expect(red.detail).not.toContain("main_green");
});

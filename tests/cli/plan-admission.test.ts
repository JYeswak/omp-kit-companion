import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import type { PlanVerdictInput, PlanVerdictAdmission } from "../../src/plan-verdict.ts";
import type { MissionScore, PlanningScoreTuning } from "../../src/planning-score.ts";

// Plant-aware module binding: scripts/plant-parent.sh runs this test with
// PLANVERDICT_MODULE pointing at the parent's copy (or a nonexistent path for
// a new module), so the planted run exercises the parent code, not this tree.
const { readPlanVerdict, scorerIdentity } = (await import(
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

function repo(label: string, planBytes: string, graphBytes: string): { root: string; planPath: string; trackerIssuesPath: string } {
	const root = join(scratch, label);
	mkdirSync(root, { recursive: true });
	const planPath = join(root, "PLAN_demo.md");
	const trackerIssuesPath = join(root, "issues.jsonl");
	writeFileSync(planPath, planBytes);
	writeFileSync(trackerIssuesPath, graphBytes);
	return { root, planPath, trackerIssuesPath };
}

function score(mission: string, status: MissionScore["status"]): MissionScore {
	return { kind: "mission", repo: "demo", mission, status, weighted_score: status === "PASS" ? 1 : 0, metrics: {} };
}

function input(over: Partial<PlanVerdictInput> & { root: string; planPath: string; trackerIssuesPath: string; planBytes: string; graphBytes: string }): PlanVerdictInput {
	const { root, planPath, trackerIssuesPath, planBytes, graphBytes, ...rest } = over;
	return {
		repoRoot: root,
		planPath,
		trackerIssuesPath,
		mission: "demo",
		score: score("demo", "PASS"),
		tuning,
		expected: { mission: "demo", planRev: sha(planBytes), graphRev: sha(graphBytes), scorerId: scorerIdentity(tuning) },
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
	const movedGraph = '{"id":"b1"}\n{"id":"b2"}\n';
	const f = repo("stale-graph", planBytes, movedGraph);
	const base = input({ ...f, planBytes, graphBytes: approvedGraph });
	const result = readPlanVerdict(base);
	expect(result.status).toBe("PASS");
	expect(result.admission).toBe("planning-only");
	expect(result.reasons).toContain("STALE_GRAPH");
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

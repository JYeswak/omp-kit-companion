import { expect, test } from "bun:test";
import type * as PlanningScore from "../../src/planning-score.ts";

// plant-parent.sh selects the historical score consumer, not the new successor helper.
const { scorePlanningSnapshot }: typeof PlanningScore =
	await import(process.env.PLANSUCCESSOR_SCORE_MODULE ?? "../../src/planning-score.ts");

function score(planText: string) {
	return scorePlanningSnapshot({
		repoPath: ".", trackerPath: ".", mission: "demo", planPath: "PLAN_demo.md",
		planExists: true, planText, repoCommits: [], trackerCommits: [], beads: [], nowEpochSeconds: null,
		ci: { mode: "hosted", requiredWorkflow: "ci.yml", branchHeadSha: null, run: null },
	}, { targets: {}, weights: {} }).metrics.plan_successor;
}

const buildingBead = "- Successor trigger: bead `demo-4kmp.2`";
const build = "## Stage: Build\n- Next action: `omp-kit pipeline run --bead demo-build`";
const verify = "## Stage: Verify\n- Next action: `omp-kit verify demo-build`";
const owner = "- Owner action: review the exact candidate\n- Delivery mechanism: `omp-kit send review tern:review-seat 'Review demo-build'`";

function plan(trigger = buildingBead, buildStage = build, verifyStage = verify, ownerActions = owner): string {
	return ["# Demo plan", trigger, buildStage, verifyStage, ownerActions].join("\n\n");
}

function expectFinding(text: string, code: string, message: string): void {
	const metric = score(text);
	expect(metric?.evidence?.findings ?? []).toContainEqual(expect.objectContaining({ code, message: expect.stringContaining(message) }));
	expect(metric?.status).toBe("FAIL");
}

test("PLANSUCCESSOR1 control: named builder, each stage verb and owner delivery pass", () => {
	expect(score(plan())?.status).toBe("PASS");
});

test("PLANSUCCESSOR1 planted: BAR J5 vague exhaustion line names the missing trigger", () => {
	expectFinding(plan("When the beads are done, someone decides what is next."), "SUCCESSOR_TRIGGER_MISSING", "Successor trigger");
});

test("PLANSUCCESSOR1 planted: a busy-seat task posting does not deliver an owner action", () => {
	expectFinding(plan(undefined, undefined, undefined, owner.replace(/`[^`]+`$/, "post a task to a busy seat")), "DELIVERY_MECHANISM_INVALID", "review the exact candidate");
});

test("PLANSUCCESSOR1 planted: read-only next and disabled serve are not successor triggers", () => {
	for (const verb of ["omp-kit next --role director", "omp-kit pipeline serve --once"]) {
		expectFinding(plan("- Successor trigger: `" + verb + "`"), "SUCCESSOR_TRIGGER_INVALID", "bead");
	}
});

test("PLANSUCCESSOR1 planted: each stage needs its own allowed next action", () => {
	expectFinding(plan(undefined, undefined, "## Stage: Verify"), "STAGE_NEXT_ACTION_MISSING", "Verify");
	expectFinding(plan(undefined, "## Stage: Build\n- Next action: `omp-kit pipeline runaway`"), "STAGE_NEXT_ACTION_INVALID", "Build");
});

test("PLANSUCCESSOR1 planted: one valid delivery cannot cover a second owner action", () => {
	expectFinding(plan(undefined, undefined, undefined, owner + "\n- Owner action: accept the release"), "DELIVERY_MECHANISM_MISSING", "accept the release");
});

test("PLANSUCCESSOR1 planted: an acknowledgement or fenced example cannot stand in for actual delivery", () => {
	expectFinding(plan(undefined, undefined, undefined, "- Owner action: review\n- Delivery mechanism: `omp-kit send --ack-pending record`"), "DELIVERY_MECHANISM_INVALID", "review");
	expectFinding(plan("````markdown\n```\n" + buildingBead + "\n```\n````"), "SUCCESSOR_TRIGGER_MISSING", "Successor trigger");
});

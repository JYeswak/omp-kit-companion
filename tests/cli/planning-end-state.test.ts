import { expect, test } from "bun:test";

const REFERENCE = "frankensqlite/docs/planning/COMPREHENSIVE_SPEC_FOR_FRANKENSQLITE_V1.md";

async function scoreApi() {
	const api = await import(process.env.PLAN_SCORE_MODULE ?? "../../src/planning-score.ts");
	return api as typeof import("../../src/planning-score.ts");
}

const tuning = {
	targets: {
		plan_present: true, plan_rounds: 4, plan_last_diff: 0.05, converted_once: 1, coverage_checks: 1,
		polish_rounds: 6, polish_last_changed: 0.05, bead_self_contained_median_chars: 300,
		bead_self_contained_acceptance_present_share: 0.4, bead_self_contained_deps_per_bead: 1,
		bead_breadth_max_files: 5, bead_breadth_max_components: 3, plan_to_code_hours: 24, plan_ship_ratio_7d: 2,
		main_green: true, plan_end_state: true, plan_end_state_visual: true,
	},
	weights: {
		plan_present: 1, plan_rounds: 1, plan_last_diff: 1, converted_once: 1, coverage_checks: 1,
		polish_rounds: 1, polish_last_changed: 1, bead_self_contained: 1, bead_breadth: 1,
		plan_to_code_hours: 1, plan_ship_ratio_7d: 1, main_green: 1, plan_end_state: 1, plan_end_state_visual: 1,
	},
};

function baseSnapshot(planText: string | null | undefined) {
	return {
		repoPath: "/fixture/repo", trackerPath: "/fixture/repo", mission: "demo",
		planPath: "PLAN_demo.md", planExists: planText == null ? false : true, planText,
		repoCommits: [], trackerCommits: [], beads: [], nowEpochSeconds: 1_800_000_000,
		ci: { mode: "hosted", requiredWorkflow: "ci.yml", branchHeadSha: null, run: null },
	};
}

const PASS_PLAN = [
	"# Demo plan",
	"",
	"## End state",
	"The service is running and operators see the dashboard. The finished system serves traffic from the cache.",
	"",
	"```mermaid",
	"graph TD",
	"  A-->B",
	"```",
	"",
	"## Notes",
	"Context.",
	"",
].join("\n");

const MISSING_PLAN = ["# Demo plan", "", "## Goals", "Ship the thing.", ""].join("\n");

const FUTURE_PLAN = [
	"# Demo plan",
	"",
	"## End state",
	"The service will serve traffic and operators will see the dashboard.",
	"",
].join("\n");

const NO_VISUAL_PLAN = [
	"# Demo plan",
	"",
	"## End state",
	"The service is running and operators see the dashboard. The finished system serves traffic from the cache.",
	"",
].join("\n");

test("end state present-tense plan with visual passes both metrics", async () => {
	const api = await scoreApi();
	const result = api.scorePlanningSnapshot(baseSnapshot(PASS_PLAN) as never, tuning as never);
	expect(result.metrics.plan_end_state?.status).toBe("PASS");
	expect(result.metrics.plan_end_state_visual?.status).toBe("PASS");
	expect(result.metrics.plan_end_state?.evidence?.reference).toBe(REFERENCE);
	expect(result.metrics.plan_end_state_visual?.evidence?.reference).toBe(REFERENCE);
	expect(typeof result.metrics.plan_end_state?.evidence?.section_line).toBe("number");
});

test("end state missing section fails both metrics", async () => {
	const api = await scoreApi();
	const result = api.scorePlanningSnapshot(baseSnapshot(MISSING_PLAN) as never, tuning as never);
	expect(result.metrics.plan_end_state?.status).toBe("FAIL");
	expect(result.metrics.plan_end_state_visual?.status).toBe("FAIL");
});

test("end state future tense fails end state metric", async () => {
	const api = await scoreApi();
	const result = api.scorePlanningSnapshot(baseSnapshot(FUTURE_PLAN) as never, tuning as never);
	expect(result.metrics.plan_end_state?.status).toBe("FAIL");
	expect(String(result.metrics.plan_end_state?.evidence?.reason ?? "")).toMatch(/future/i);
});

test("end state present tense without visual fails visual metric", async () => {
	const api = await scoreApi();
	const result = api.scorePlanningSnapshot(baseSnapshot(NO_VISUAL_PLAN) as never, tuning as never);
	expect(result.metrics.plan_end_state?.status).toBe("PASS");
	expect(result.metrics.plan_end_state_visual?.status).toBe("FAIL");
});

test("end state missing plan text is UNKNOWN", async () => {
	const api = await scoreApi();
	const missing = api.scorePlanningSnapshot(baseSnapshot(null) as never, tuning as never);
	expect(missing.metrics.plan_end_state?.status).toBe("UNKNOWN");
	expect(missing.metrics.plan_end_state_visual?.status).toBe("UNKNOWN");
});

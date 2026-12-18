import { expect, test } from "bun:test";

async function scoreApi() {
	// Dynamic import: the planted-negative box points PLAN_SCORE_MODULE at the parent's
	// copy of the module, so a static import cannot exercise that boundary.
	const module = await import(process.env.PLAN_SCORE_MODULE ?? "../../src/planning-score.ts").catch(() => null);
	if (!module) {
		expect(module).not.toBeNull();
		return null;
	}
	return module;
}

const tuning = {
	targets: { plan_end_state: true, plan_end_state_visual: true },
	weights: { plan_end_state: 1, plan_end_state_visual: 1 },
};

function snapshot(planText: string | null) {
	return {
		repoPath: "/fixture/repo", trackerPath: "/fixture/repo", mission: "demo",
		planPath: "PLAN_demo.md", planExists: true, repoCommits: null, trackerCommits: null,
		beads: null, nowEpochSeconds: 1_800_000_000, planText, ci: { mode: "hosted" },
	};
}

const PASS_PLAN = [
	"# Demo plan",
	"",
	"## End state",
	"",
	"The service is live. Operators open the dashboard and see fleet health.",
	"The release runs from the installed archive.",
	"",
	"```mermaid",
	"flowchart LR",
	"  A --> B",
	"```",
	"",
	"## Rollout",
	"",
	"We will migrate next quarter.",
	"",
].join("\n");

test("end state present-tense section with a mermaid visual passes both metrics", async () => {
	const api = await scoreApi();
	if (!api) return;
	const result = api.scorePlanningSnapshot(snapshot(PASS_PLAN), tuning);
	expect(result.metrics.plan_end_state).toMatchObject({ value: true, status: "PASS" });
	expect(result.metrics.plan_end_state_visual).toMatchObject({ value: true, status: "PASS" });
	expect(result.metrics.plan_end_state.evidence?.reference).toContain("COMPREHENSIVE_SPEC_FOR_FRANKENSQLITE_V1.md");
	expect(result.metrics.plan_end_state.evidence?.section_line).toBe(3);
	expect(result.metrics.plan_end_state_visual.evidence?.reference).toContain("COMPREHENSIVE_SPEC_FOR_FRANKENSQLITE_V1.md");
});

test("end state future tense fails the end-state metric but keeps its visual pass", async () => {
	const api = await scoreApi();
	if (!api) return;
	const plan = [
		"# Demo plan",
		"",
		"## End state",
		"",
		"The service will be live. Operators will open the dashboard.",
		"",
		"```mermaid",
		"flowchart LR",
		"  A --> B",
		"```",
		"",
	].join("\n");
	const result = api.scorePlanningSnapshot(snapshot(plan), tuning);
	expect(result.metrics.plan_end_state).toMatchObject({ value: false, status: "FAIL" });
	expect(String(result.metrics.plan_end_state.evidence?.reason)).toContain("future tense");
	expect(result.metrics.plan_end_state_visual).toMatchObject({ value: true, status: "PASS" });
});

test("end state present-tense section without a visual fails only the visual metric", async () => {
	const api = await scoreApi();
	if (!api) return;
	const plan = [
		"# Demo plan",
		"",
		"## End state",
		"",
		"The service is live. Operators open the dashboard and see fleet health.",
		"",
	].join("\n");
	const result = api.scorePlanningSnapshot(snapshot(plan), tuning);
	expect(result.metrics.plan_end_state).toMatchObject({ value: true, status: "PASS" });
	expect(result.metrics.plan_end_state_visual).toMatchObject({ value: false, status: "FAIL" });
	expect(String(result.metrics.plan_end_state_visual.evidence?.reason)).toContain("no visual");
});

test("end state missing section fails both metrics by name", async () => {
	const api = await scoreApi();
	if (!api) return;
	const result = api.scorePlanningSnapshot(snapshot("# Demo plan\n\n## Goals\n\nShip it.\n"), tuning);
	expect(result.metrics.plan_end_state).toMatchObject({ value: false, status: "FAIL" });
	expect(result.metrics.plan_end_state_visual).toMatchObject({ value: false, status: "FAIL" });
});

test("end state missing plan text is UNKNOWN, never PASS or FAIL", async () => {
	const api = await scoreApi();
	if (!api) return;
	const result = api.scorePlanningSnapshot(snapshot(null), tuning);
	expect(result.metrics.plan_end_state.status).toBe("UNKNOWN");
	expect(result.metrics.plan_end_state_visual.status).toBe("UNKNOWN");
});

test("end state build stage freezes both metrics as NOT_APPLICABLE", async () => {
	const api = await scoreApi();
	if (!api) return;
	const result = api.scorePlanningSnapshot({ ...snapshot(PASS_PLAN), stage: "build" }, tuning);
	expect(result.metrics.plan_end_state.status).toBe("NOT_APPLICABLE");
	expect(result.metrics.plan_end_state_visual.status).toBe("NOT_APPLICABLE");
});

test("end state image and diagram-asset links count as visuals", async () => {
	const api = await scoreApi();
	if (!api) return;
	const image = snapshot("# Demo plan\n\n## End state\n\nThe service is live.\n\n![console](assets/console.png)\n");
	expect(api.scorePlanningSnapshot(image, tuning).metrics.plan_end_state_visual).toMatchObject({ value: true, status: "PASS" });
	const asset = snapshot("# Demo plan\n\n## End state\n\nThe service is live.\n\nSee [the diagram](assets/end-state.svg).\n");
	expect(api.scorePlanningSnapshot(asset, tuning).metrics.plan_end_state_visual).toMatchObject({ value: true, status: "PASS" });
});

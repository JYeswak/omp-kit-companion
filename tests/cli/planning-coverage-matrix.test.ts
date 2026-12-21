import { expect, test } from "bun:test";
import type * as PlanningScore from "../../src/planning-score.ts";

// plant-parent.sh selects the historical score consumer, not the new matrix helper.
const { scorePlanningFleet, scorePlanningSnapshot }: typeof PlanningScore =
	await import(process.env.PLANMATRIX_SCORE_MODULE ?? "../../src/planning-score.ts");

const tuning = { targets: {}, weights: {} };
function score(planText: string | null, stage?: string) {
	return scorePlanningSnapshot({
		repoPath: ".", trackerPath: ".", mission: "demo", planPath: "PLAN_demo.md",
		planExists: planText !== null, planText, stage, repoCommits: [], trackerCommits: [],
		beads: [], nowEpochSeconds: null, ci: { mode: "hosted", requiredWorkflow: "ci.yml", branchHeadSha: null },
	}, tuning);
}

function workItem(slug: string, planIds: string | null, what = "Implement and verify the planned behavior."): string {
	return [
		"```text", `### ${slug} — Implement ${slug}`, "type: task priority: 1",
		"labels: plan:demo, mission:demo", "depends-on: (none)", "existing: (none)",
		"discovered-from: whole-system plan", `WHAT: (a) ${what}`,
		...(planIds === null ? [] : [`- Plan IDs: ${planIds}`]),
		"WHY: Deliver the agreed product behavior.", "ACCEPTANCE:",
		"- [ ] [a] [build] check the result `bun test tests/store.test.ts` -> rc 0",
		"NO-CLAIM: This does not certify deployment.", "```",
	].join("\n");
}

const declarations = [
	"## Requirements", "- `REQ-1`: Persist completed entries.",
	"## Decisions", "- `DEC-1`: Use the existing store.",
	"## Invariants", "- `INV-1`: Keep completed entries durable after a restart.",
].join("\n");
const linkedItems = [workItem("write-store", "REQ-1, DEC-1"), workItem("verify-restart", "INV-1, DEC-1")].join("\n\n");
const section = "\n\n## Work items\n\n";
const control = declarations + section + linkedItems;
const orphan = "- `REQ-ORPHAN`: Restore entries after accidental deletion.";

function expectFinding(plan: string, code: string, message: string) {
	const row = score(plan);
	const metric = row.metrics.plan_coverage_matrix;
	expect(metric?.evidence?.findings ?? []).toContainEqual(expect.objectContaining({ code, message: expect.stringContaining(message) }));
	expect(metric?.status).toBe("FAIL");
	return row;
}

test("PLANMATRIX1 control: checks both directions and preserves explicit no-item reasons", () => {
	const planned = declarations.replace("## Decisions", "- `REQ-OWNED`: Keep exported data; no item because: retention is already enforced.\n## Decisions") + section + linkedItems;
	const metric = score(planned).metrics.plan_coverage_matrix;
	expect(metric?.status).toBe("PASS");
	expect(metric?.evidence?.plan_entries).toEqual([
		expect.objectContaining({ id: "REQ-1", kind: "requirement", work_items: ["write-store"] }),
		expect.objectContaining({ id: "REQ-OWNED", kind: "requirement", work_items: [], no_item_because: "retention is already enforced." }),
		expect.objectContaining({ id: "DEC-1", kind: "decision", work_items: ["write-store", "verify-restart"] }),
		expect.objectContaining({ id: "INV-1", kind: "invariant", work_items: ["verify-restart"] }),
	]);
	expect(metric?.evidence?.work_items).toEqual([
		expect.objectContaining({ slug: "write-store", plan_ids: ["REQ-1", "DEC-1"] }),
		expect.objectContaining({ slug: "verify-restart", plan_ids: ["INV-1", "DEC-1"] }),
	]);
	expectFinding(control.replace("## Decisions", orphan + "\n## Decisions"), "PLAN_ENTRY_ORPHAN", "REQ-ORPHAN");
});

test("PLANMATRIX1 planted: names the uncovered requirement; prose and examples do not count", () => {
	const example = "\n\n````markdown\n" + workItem("not-real", "REQ-ORPHAN") + "\n````";
	const plant = control.replace("## Decisions", orphan + "\n## Decisions").replace("Implement and verify the planned behavior.", "Mention REQ-ORPHAN without citing it.") + example;
	const row = expectFinding(plant, "PLAN_ENTRY_ORPHAN", "REQ-ORPHAN");
	expect(scorePlanningFleet([row], tuning).metrics.plan_coverage_matrix?.status).toBe("FAIL");
});

test("PLANMATRIX1 planted: names uncited work and citations to undeclared plan IDs", () => {
	expectFinding(control + "\n\n" + workItem("stray", null), "WORK_ITEM_UNCITED", "stray");
	expectFinding(control + "\n\n" + workItem("typo", "DEC-1, REQ-TYPO"), "PLAN_ID_UNKNOWN", "REQ-TYPO");
});

test("PLANMATRIX1 planted: rejects missing and duplicate IDs or a missing no-item reason", () => {
	expectFinding(control.replace("## Decisions", "- Source data survives restarts.\n## Decisions"), "PLAN_ENTRY_ID_REQUIRED", "Source data survives restarts.");
	expectFinding(control.replace("## Decisions", "- `REQ-1`: A different condition.\n## Decisions"), "PLAN_ENTRY_ID_DUPLICATE", "REQ-1");
	expectFinding(control.replace("## Decisions", orphan + "; no item because:\n## Decisions"), "PLAN_ENTRY_REASON_REQUIRED", "REQ-ORPHAN");
});

test("PLANMATRIX1 pre-conversion scope: missing evidence is not a pass, build stage is exempt", () => {
	expect(score("# Empty draft").metrics.plan_coverage_matrix?.status).toBe("FAIL");
	expect(score(null).metrics.plan_coverage_matrix?.status).toBe("UNKNOWN");
	expect(score(control, "build").metrics.plan_coverage_matrix?.status).toBe("NOT_APPLICABLE");
});

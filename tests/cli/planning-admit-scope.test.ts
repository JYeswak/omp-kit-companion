// Coverage: src/planning-convert.ts (PLANADMITSCOPE1)
import { afterAll, expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import type { runPlanningAdmission, runPlanningConvert } from "../../src/planning-convert.ts";
import { planningFixture } from "./planning-convert.helpers.ts";
afterAll(cleanupAllOwnedTmp);
const f = planningFixture();
const SCOPE_RUNTIME_BLOCK = '```json\n{"schema": "omp.runtime-contract.v1", "required_language": "rust", "reason": "planning-admit-scope fixture: memory-safe default", "async_required": false, "required_runtime": "none", "unsafe_policy": "forbid-unsafe", "owner_waiver_ref": null, "allowed_other_languages": []}\n```\n\n';
const oracle = 'test "$#" -eq 0\n';
const reviewEvidence = "The inputs and positive/negative oracle were checked independently.\n";
const review = {
	reviewer: "FixtureReviewer", evidence: "review.md", elapsed_minutes: 1, budget_minutes: 3, open_objections: [],
	marginal_value: "The planted defect and the control resolved the last material objection.", delivery: { kind: "independent" },
};
const applyReview = {
	...review,
	marginal_value: "The planted defect and the control resolved the last recorded objection.",
	delivery: { kind: "release", integration: "valid-scope-a", release: "dirty-scope-b", optional: [] },
};
const validChecks = [
	"- [ ] [a] [build] control: run oracle.sh:1 without arguments: `sh oracle.sh` -> rc 0",
	"- [ ] [a] [build] planted negative: run oracle.sh:1 with an unexpected argument: `sh oracle.sh bad` -> rc 1",
];
const dirtyChecks = ["- [ ] [a] [build] only a positive acceptance line without an executable command"];
const scopeModule = () => import(process.env.PLANNING_CONVERT_MODULE ?? "../../src/planning-convert.ts") as Promise<{
	runPlanningAdmission: typeof runPlanningAdmission;
	runPlanningConvert: typeof runPlanningConvert;
}>;

function block(slug: string, mission: string | null, checks: string[], valid: boolean): string {
	return [
		"```text",
		"### " + slug + " — " + slug.replaceAll("-", " "),
		"type: task priority: 1",
		"labels: plan:" + (mission ?? "scopeb") + ", " + (mission === null ? "" : "mission:" + mission + ", ") + "test:planning-convert",
		"depends-on: (none)",
		"existing: (new)",
		"discovered-from: planning-admit-scope-test",
		"WHAT: (a) " + slug + " is judged for its mission.",
		"WHY: The fixture proves other-mission blocks are skipped.",
		...(valid ? ["OUTPUT: result", "ORACLE: oracle.sh", "INPUT: (none)"] : []),
		"ACCEPTANCE:",
		...checks,
		"NO-CLAIM: This fixture does not certify unrelated plan state.",
		"```",
	].join("\n");
}

function writeFixture(name: string, blocks: string[], reviewRecord = review): { trackerRoot: string; planPath: string } {
	const trackerRoot = join(f.scratch, name);
	mkdirSync(trackerRoot, { recursive: true });
	writeFileSync(join(trackerRoot, "oracle.sh"), oracle);
	writeFileSync(join(trackerRoot, "review.md"), reviewEvidence);
	const planPath = join(trackerRoot, "plan.md");
	writeFileSync(planPath, SCOPE_RUNTIME_BLOCK + "Planning-Review: " + JSON.stringify(reviewRecord) + "\n\n" + blocks.join("\n\n") + "\n");
	return { trackerRoot, planPath };
}

const multiMission = [
	block("mission-a-one", "scopea", dirtyChecks, false),
	block("mission-a-two", "scopea", dirtyChecks, false),
	block("valid-item", "scopeb", validChecks, true),
];
const applyScopePlan = [
	block("valid-scope-a", "scopea", validChecks, true),
	block("dirty-scope-b", "scopeb", dirtyChecks, false),
];

function seedValidTracker(trackerRoot: string): void {
	f.initializeTracker(trackerRoot);
	const epicId = f.createNativeIssue(trackerRoot, "ScopeB epic", { externalRef: "scopeb", type: "epic" });
	f.createNativeIssue(trackerRoot, "Valid item", { externalRef: "scopeb:valid-item", parent: epicId, acceptance: validChecks.join("\n") });
}

type AdmissionData = {
	overall: string;
	other_mission_blocks_skipped?: number;
	apply?: boolean;
	apply_preflight_error?: string;
	writes_landed?: unknown[];
	admission?: { verdict: string; diagnostics: { code: string; slug?: string }[]; binding?: { projection: { slug: string }[] } };
};

function prepareAdmit(name: string): { trackerRoot: string; planPath: string } {
	const fixture = writeFixture(name, multiMission);
	seedValidTracker(fixture.trackerRoot);
	return fixture;
}

f.isolatedTest("control: --admit judges only mission blocks and counts skipped other-mission blocks", async () => {
	const { runPlanningAdmission } = await scopeModule();
	const { trackerRoot, planPath } = prepareAdmit("admit-scope-control");
	const result = runPlanningAdmission({ planPath, mission: "scopeb", trackerRoot, allowedRoot: trackerRoot });
	const data = result.data as AdmissionData;
	expect(result.code, JSON.stringify(data)).toBe(0);
	expect(data.overall).toBe("CLEAN");
	expect(data.other_mission_blocks_skipped).toBe(2);
	expect(data.admission?.verdict).toBe("PASS");
	expect(data.admission?.diagnostics).toEqual([]);
	expect(data.admission?.binding?.projection.map((node) => node.slug)).toEqual(["valid-item"]);
}, 60_000);

f.isolatedTest("planted: --admit on a multi-mission plan skips mission-a blocks and admits mission b", async () => {
	const { runPlanningAdmission } = await scopeModule();
	const { trackerRoot, planPath } = prepareAdmit("admit-scope-planted");
	const result = runPlanningAdmission({ planPath, mission: "scopeb", trackerRoot, allowedRoot: trackerRoot });
	const data = result.data as AdmissionData;
	expect(result.code, JSON.stringify(data)).toBe(0);
	expect(data.overall).toBe("CLEAN");
	expect(data.other_mission_blocks_skipped).toBe(2);
	const admitted = data.admission!;
	expect(admitted.verdict).toBe("PASS");
	const codes = admitted.diagnostics.map((row) => row.code);
	expect(codes).not.toContain("MISSION_LABEL_MISSING");
	expect(codes).not.toContain("MISSION_LABEL_CONFLICT");
	expect(admitted.binding?.projection.map((node) => node.slug)).toEqual(["valid-item"]);
}, 60_000);

f.isolatedTest("control: --admit still judges unlabelled blocks with MISSION_LABEL_MISSING", async () => {
	const { runPlanningAdmission } = await scopeModule();
	const fixture = writeFixture("admit-scope-unlabelled", [block("unlabelled-item", null, validChecks, true)]);
	const result = runPlanningAdmission({ planPath: fixture.planPath, mission: "scopeb", trackerRoot: fixture.trackerRoot, allowedRoot: fixture.trackerRoot });
	const data = result.data as AdmissionData;
	expect(result.code).toBe(1);
	expect(data.overall).toBe("REFUSED");
	expect(data.other_mission_blocks_skipped).toBe(0);
	expect(data.admission).toMatchObject({ verdict: "FAIL", diagnostics: expect.arrayContaining([expect.objectContaining({ code: "MISSION_LABEL_MISSING", slug: "unlabelled-item" })]) });
}, 60_000);

f.isolatedTest("control: --apply preflight is scoped to the selected mission", async () => {
	const { runPlanningConvert } = await scopeModule();
	const cleanTracker = writeFixture("apply-scope-clean", applyScopePlan, applyReview);
	f.initializeTracker(cleanTracker.trackerRoot);
	const allowed = runPlanningConvert({ planPath: cleanTracker.planPath, mission: "scopea", apply: true, trackerRoot: cleanTracker.trackerRoot, actor: "ScopeWriter", cwd: cleanTracker.trackerRoot });
	const allowedData = allowed.data as AdmissionData;
	expect(allowed.code, JSON.stringify(allowedData)).toBe(0);
	expect(allowedData.overall).toBe("CLEAN");
	expect(allowedData.other_mission_blocks_skipped).toBe(1);

	const dirtyTracker = writeFixture("apply-scope-dirty", applyScopePlan, applyReview);
	f.initializeTracker(dirtyTracker.trackerRoot);
	const refused = runPlanningConvert({ planPath: dirtyTracker.planPath, mission: "scopeb", apply: true, trackerRoot: dirtyTracker.trackerRoot, actor: "ScopeWriter", cwd: dirtyTracker.trackerRoot });
	const refusedData = refused.data as AdmissionData;
	expect(refused.code).toBe(1);
	expect(refusedData.overall).toBe("REFUSED");
	expect(refusedData.other_mission_blocks_skipped).toBe(1);
	expect(refusedData.writes_landed).toEqual([]);
	expect(String(refusedData.apply_preflight_error)).toContain("coverage");
}, 60_000);

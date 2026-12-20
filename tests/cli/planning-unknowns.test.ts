import { afterAll, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { readPlanningAdmission } from "../../src/planning-convert.ts";
import { checkPlanUnknowns } from "../../src/planning-source.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { planningFixture } from "./planning-convert.helpers.ts";

const f = planningFixture();
const BASE_PLAN = readFileSync(f.validPlan, "utf8");
const PLANTED = "TBD — someone will decide the API later.";
const HEADER = [
	"## Unknowns",
	"| ID | Question | Disposition | Resolver | Close condition | Recommendation | Default | Approver |",
	"| --- | --- | --- | --- | --- | --- | --- | --- |",
].join("\n");
const CONTROL = [
	HEADER,
	"| UNK-1 | When can the consumer change? | BLOCKS_BUILD | child-bug | | | | |",
	"| UNK-2 | Which payload is accepted? | ASSUME_REVERSIBLY | | A client rejects the existing payload. | | Keep the existing payload. | |",
	"| UNK-3 | Is another client affected? | DEFER_TO_BEAD | root-task | | | | |",
	"UNK-4 | Which format should be public? | `HUMAN_DECISION` | | | Publish JSON. | Keep the format private. | API owner",
	"| UNK-5 | Should the sample client migrate? | OUT_OF_SCOPE | | | | | |",
	"",
	"## Targets",
	"OPEN: The adapter will expose the selected format.",
	"<!-- An old draft said: decide later. -->",
	"```js",
	"const sample = 'TBD';",
	"```",
].join("\n");

afterAll(cleanupAllOwnedTmp);

test("PLANREHEARSE1 a native target ID ending in tbd does not hide a real plan unknown", () => {
	const source = "```text\nexisting: core8-tbd (amend)\nparent: core8-tbd\nWHY: Decide later.\n```";
	expect(checkPlanUnknowns(source)).toEqual([
		{ line: 4, code: "PLAN_UNKNOWN_UNDISPOSITIONED", message: "missing disposition: WHY: Decide later." },
	]);
});

async function convert(name: string, extra: string) {
	const planPath = join(f.scratch, name + ".md");
	const dbDir = join(f.scratch, name + "-db");
	writeFileSync(planPath, extra + "\n\n" + BASE_PLAN);
	const result = await f.runCli(["planning", "convert", "--plan", planPath, "--mission", "core8", "--dry-run", "--db", dbDir, "--json"]);
	return { result, report: JSON.parse(result.stdout).data, planPath, dbDir };
}

test("PLANUNKNOWN1 control: complete dispositions admit conversion with zero blockers", async () => {
	const { result, report } = await convert("control", CONTROL);
	expect(result.exitCode, result.stdout + result.stderr).toBe(0);
	expect(report).toMatchObject({ overall: "CLEAN", item_findings: [], beads_created: 3 });

	const mutated = await convert("control-with-plant", CONTROL + "\n\n" + PLANTED);
	expect(mutated.result.exitCode, mutated.result.stdout + mutated.result.stderr).toBe(1);
	expect(mutated.report.item_findings).toEqual([expect.objectContaining({ code: "PLAN_UNKNOWN_UNDISPOSITIONED", message: expect.stringContaining(PLANTED) })]);
}, fixtureDeadlineS(15) * 1000);

test("PLANUNKNOWN1 planted: BAR row 7 refuses the undispositioned API unknown", async () => {
	const { result, report, dbDir } = await convert("planted", PLANTED);
	expect(result.exitCode, result.stdout + result.stderr).toBe(1);
	expect(report).toMatchObject({ overall: "REFUSED", item_findings: [
		{ code: "PLAN_UNKNOWN_UNDISPOSITIONED", line: 1, message: expect.stringContaining("missing disposition: " + PLANTED) },
	] });
	expect(existsSync(dbDir)).toBe(false);
}, fixtureDeadlineS(15) * 1000);

test("PLANUNKNOWN1 rejects missing and conflicting dispositions and incomplete decisions", async () => {
	const invalid = [
		HEADER,
		"| UNK-6 | Can the app start? | BLOCKS_PLAN | | | | | |",
		"| UNK-7 | Is an older client supported? | | | | | | |",
		"| UNK-8 | May users opt out? | ASSUME_REVERSIBLY / OUT_OF_SCOPE | | | | | |",
		"| UNK-9 | Which format should be public? | HUMAN_DECISION | | | Publish JSON. | Keep the format private. | OPEN |",
		"| UNK-10 | When is rollout safe? | ASSUME_REVERSIBLY | | | | Continue rollout. | |",
		"| UNK-11 | When can the consumer change? | BLOCKS_BUILD | | | | | |",
		"| UNK-12 | Is a second client affected? | DEFER_TO_BEAD | | | | | |",
		"| UNK-13 | | HUMAN_DECISION | | | | | API owner |",
		"",
		"- Decide later whether exports are public.",
		"- OPEN",
	].join("\n");
	const { result, report, planPath } = await convert("incomplete", invalid);
	expect(result.exitCode, result.stdout + result.stderr).toBe(1);
	const findings = [
		{ code: "BLOCKS_PLAN", line: 4, message: expect.stringContaining("UNK-6") },
		{ code: "PLAN_UNKNOWN_UNDISPOSITIONED", line: 5, message: expect.stringContaining("UNK-7") },
		{ code: "PLAN_UNKNOWN_INVALID_DISPOSITION", line: 6, message: expect.stringContaining("UNK-8") },
		{ code: "PLAN_UNKNOWN_DETAILS_MISSING", line: 7, message: expect.stringContaining("Approver") },
		{ code: "PLAN_UNKNOWN_DETAILS_MISSING", line: 8, message: expect.stringContaining("Close condition") },
		{ code: "PLAN_UNKNOWN_DETAILS_MISSING", line: 9, message: expect.stringContaining("Resolver") },
		{ code: "PLAN_UNKNOWN_DETAILS_MISSING", line: 10, message: expect.stringContaining("Resolver") },
		{ code: "PLAN_UNKNOWN_DETAILS_MISSING", line: 11, message: expect.stringContaining("Question, Recommendation, Default") },
		{ code: "PLAN_UNKNOWN_UNDISPOSITIONED", line: 13, message: expect.stringContaining("Decide later") },
		{ code: "PLAN_UNKNOWN_UNDISPOSITIONED", line: 14, message: expect.stringContaining("OPEN") },
	];
	expect(report.item_findings).toEqual(findings);
	const admission = readPlanningAdmission({ planPath, mission: "core8", trackerRoot: join(f.scratch, "unused-tracker") });
	expect(admission).toMatchObject({ verdict: "FAIL", diagnostics: expect.arrayContaining(findings) });
}, fixtureDeadlineS(15) * 1000);

// Coverage: src/planning-convert.ts
import { afterAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lineCount, moduleSizeFinding } from "../../scripts/module-size-check.ts";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { planningFixture } from "./planning-convert.helpers.ts";
import type * as PlanningConvert from "../../src/planning-convert.ts";

type ConverterModule = typeof PlanningConvert;
// The planted command selects the exact parent's converter at runtime; a static import cannot switch modules.
const converter = (await import(process.env["CONVEYOR_PARENT_MODULE"] ?? "../../src/planning-convert.ts")) as ConverterModule;

afterAll(cleanupAllOwnedTmp);
const { scratch, writePlan, runCli, applyArgs, initializeTracker, issueRows } = planningFixture();

function whatPlan(what: string, mission = "core8"): string {
	return [
		"```json",
		'{"schema":"omp.runtime-contract.v1","required_language":"rust","reason":"planning-convert WHAT test fixture","async_required":false,"required_runtime":"none","unsafe_policy":"forbid-unsafe","owner_waiver_ref":null,"allowed_other_languages":[]}',
		"```",
		"",
		"```text",
		"### what-check — what check",
		"type: task priority: 1",
		"labels: plan:" + mission + ", mission:" + mission + ", test:planning-convert",
		"depends-on: (none)",
		"existing: (new)",
		"discovered-from: planning-convert-test",
		"WHAT: " + what,
		"WHY: The converter must refuse a scoped-label-only WHAT before tracker writes.",
		"ACCEPTANCE:",
		"- [a] what-check contributes its positive acceptance criterion.",
		"- [a] Planted negative: what-check is not applied twice.",
		"NO-CLAIM: This fixture does not certify unrelated tracker state.",
		"```",
		"",
	].join("\n");
}

function writeWhatPlan(name: string, what: string): string {
	const path = join(scratch, name + ".md");
	writeFileSync(path, whatPlan(what));
	return path;
}

test("conveyor converter_what CONTROL", async () => {
	const plan = writeWhatPlan("what-control", "(a) add cache");
	const result = converter.runPlanningConvert({ planPath: plan, mission: "core8", dbDir: join(scratch, "what-control-db") });
	expect(result.code).toBe(0);
	expect(result.data).toMatchObject({ overall: "CLEAN", items_parsed: 1, beads_created: 1 });
}, fixtureDeadlineS(60) * 1000);

test("conveyor converter_what P_WHAT_PLACEHOLDER", async () => {
	const trackerRoot = join(scratch, "what-placeholder-tracker");
	initializeTracker(trackerRoot);
	for (const what of ["(a)", "[a]"]) {
		const plan = writeWhatPlan("what-placeholder-" + what.replace(/[^\w]/g, "-"), what);
		const result = converter.runPlanningConvert({ planPath: plan, mission: "core8", apply: true, trackerRoot, actor: "PlanningWriter" });
		expect(result.code).not.toBe(0);
		expect(result.data).toMatchObject({ overall: "REFUSED", items_parsed: 0, beads_created: 0 });
		expect(issueRows(trackerRoot)).toHaveLength(0);
	}
}, fixtureDeadlineS(60) * 1000);

test("module ceiling converter_what", () => {
	// Immediate parent 6e0299efeef5562e44bd5c7b162a7a3292e6aa41, measured from the Git blob.
	const parent = { lines: 2184, bytes: 122128, longestByteLine: 594 };
	const driverPath = "src/planning-convert.ts";
	const driver = join(import.meta.dir, "../..", driverPath);
	const text = readFileSync(driver, "utf8");
	const candidate = { lines: lineCount(text), bytes: Buffer.byteLength(text),
		longestByteLine: Math.max(...text.split("\n").map((line) => Buffer.byteLength(line))) };
	expect(moduleSizeFinding(driverPath, candidate.lines, parent.lines)).toBeNull();
	expect(candidate.longestByteLine).toBeLessThanOrEqual(parent.longestByteLine);
	console.log(`converter_what module ceiling ${JSON.stringify({ parent, candidate })}`);
});

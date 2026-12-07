#!/usr/bin/env bun
/**
 * REGEXLOAD1 (ompkit-303pf): an injected reference ratio above the clamp.
 * REGEX_BUDGET_MODULE lets scripts/plant-parent.sh point this at the parent gate.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

const mode = process.argv[2];
if (mode !== "clamp" && mode !== "named") {
	console.error("usage: bun tests/cli/regex-budget-load.ts clamp|named");
	process.exit(2);
}

type GateReport = {
	status: string;
	measurements: Array<{ samples: unknown[] }>;
	lint_violations: unknown[];
	reference: { ratio: number | null; reason?: string };
};

type BudgetModule = {
	runGate: (
		rulesDir: string,
		streamFile: string,
		writeEditStreamFile: string,
		options?: {
			streamModel?: "prefix-sweep" | "omp-manager";
			skipWorkers?: boolean;
			referenceSampleSeam?: (sampleIndex: number, measuredMs: number | null) => number | null | undefined;
		},
	) => Promise<GateReport>;
	gateExitCode: (report: { status: string }) => number;
	DEFAULT_WRITE_EDIT_STREAM_FILE: string;
};

// Runtime-selected on purpose: plant-parent.sh swaps the module under test, so a static import cannot name it.
const budget = await import(process.env.REGEX_BUDGET_MODULE ?? "../../scripts/regex-budget.ts") as BudgetModule;
const root = path.resolve(import.meta.dir, "../..");
const rules = ownedTmp("regex-budget-load");
let code = 1;
try {
	if (mode === "named") {
		writeFileSync(path.join(rules.path, "named-lint.md"), [
			"---",
			"description: planted named lint",
			"condition:",
			"  - '.*'",
			"scope: tool:bash",
			"---",
			"planted",
			"",
		].join("\n"));
	}
	const report = await budget.runGate(
		rules.path,
		path.join(root, "scripts/e2e-live.sh"),
		budget.DEFAULT_WRITE_EDIT_STREAM_FILE,
		{
			streamModel: "prefix-sweep",
			skipWorkers: true,
			referenceSampleSeam: () => 2665,
		},
	);
	const rc = budget.gateExitCode(report);
	const ratio = report.reference.ratio === null ? "unknown" : report.reference.ratio.toFixed(2);
	console.log("REGEX-BUDGET-LOAD: " + report.status + " rc=" + rc + " ratio=" + ratio + " reason=" + (report.reference.reason ?? "") + " lint=" + report.lint_violations.length);
	if (report.measurements.some(measurement => measurement.samples.length > 0)) {
		console.error("REGEXLOAD1: a measurement has samples; skipWorkers did not hold");
		code = 2;
	} else if (mode === "named" && report.lint_violations.length === 0) {
		console.error("REGEXLOAD1: named mode recorded no lint row");
		code = 2;
	} else {
		code = rc;
	}
} finally {
	rules.cleanup();
}
process.exit(code);

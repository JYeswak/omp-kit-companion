#!/usr/bin/env bun
/**
 * regex-budget-ladder.ts — the ladder's entry to the regex-budget gate (LEGACYTIMING1, ompkit-52zf7i).
 *
 * omp before 19.1 compiles rule conditions to backtracking RegExp and has no TtsrManager#interruptsToolStream,
 * so the gate times a prefix sweep that no current session runs: the same rules measured 505 ms on 18.10.3 and
 * 155 ms on 19.8.15 (Studio, Bun 1.4.5, 2026-12-27), and that sweep stopped releases 0.2.232 and 0.2.233.
 * This entry runs the same gate over the kit's own rules and prints the same report as scripts/regex-budget.ts.
 * When the report comes from the prefix-sweep model and its only defects are timing ones, it adds one line and
 * exits 0. Lint findings, compile errors, incomplete streams, timeouts and an unusable reference keep the
 * gate's exit code, and a report from the omp-manager model is never advisory.
 *
 * Usage: bun scripts/regex-budget-ladder.ts   (no arguments; scripts/regex-budget.ts takes the path options)
 * Exit codes: those of regex-budget.ts, except 0 for a timing-only verdict on the prefix-sweep model.
 */
import path from "node:path";
import { type GateReport, gateExitCode, printReport, runGate } from "./regex-budget.ts";

/** Timing findings: they depend on which regex engine omp compiles a condition with. */
const TIMING_FAILURE_CODES: Record<string, true> = { NEAR_MISS_SUPERQUADRATIC: true, SINGLE_CHECK_CEILING: true };

/** Whether a non-PASS report is a timing-only verdict from the pre-19.1 stream model. */
export function legacyTimingAdvisory(report: Pick<GateReport, "status" | "engine" | "reference" | "stream" | "write_edit" | "lint_violations" | "rules_loaded" | "measurements">): boolean {
	if (report.status === "PASS" || report.engine.stream_model !== "prefix-sweep") return false;
	if (report.reference.status !== "OK" || report.rules_loaded === 0 || report.lint_violations.length > 0) return false;
	if (!report.stream.complete || !report.write_edit.complete) return false;
	return report.measurements.every(measurement => measurement.status === "MEASURED" && measurement.failures.every(failure => TIMING_FAILURE_CODES[failure.code]));
}

if (import.meta.main) {
	const kit = path.resolve(import.meta.dir, "..");
	try {
		const report = await runGate(path.join(kit, "rules"), path.join(kit, "scripts/e2e-live.sh"));
		printReport(report);
		const advisory = legacyTimingAdvisory(report);
		if (advisory) console.log("REGEX-BUDGET-LEGACY-TIMING: ADVISORY stream_model=prefix-sweep status=" + report.status + " (timing on omp before 19.1 is reported, not judged; exit 0)");
		process.exitCode = advisory ? 0 : gateExitCode(report);
	} catch (error) {
		console.error("REGEX-BUDGET: FAIL");
		console.error(String(error));
		process.exitCode = 1;
	}
}

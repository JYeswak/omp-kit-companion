import { expect, test } from "bun:test";
import type * as FullTestRunner from "../../src/full-test-runner.ts";

// Runtime-selected on purpose: scripts/plant-parent.sh swaps the module under test, so a static import cannot name it.
const runner: typeof FullTestRunner = await import(process.env.OMP_KIT_FULL_TEST_RUNNER_MODULE ?? "../../src/full-test-runner.ts");

const LIVE_IDS = ["scenario-one", "scenario-two"];
const LIVE = "ok    scenario-one\nok    scenario-two\n";
const PLANT = "plant RED as required: baseline kit-close-needs-evidence fires on the streamed prefix of an evidenced close\n";
const BEFORE = ["manifest", "harness-gate", "harness-selftest", "flywheel-invariants"];
const AFTER = ["claim-selftest", "cli-crosscheck", "metamorphic-ratchet", "readiness-selftest", "e2e-live", "e2e-plant"];

function greenStage(name: string): string {
	return `OMP_KIT_STAGE_START name=${name}\n${name} ok\n\nGREEN ${name} producer_rc=0 duration_ms=10\n`;
}

function stageBlock(name: string, body: string, rc: number, duration = 20, green = rc === 0): string {
	return `OMP_KIT_STAGE_START name=${name}\n${body}\n${green ? "GREEN" : "RED  "} ${name} producer_rc=${rc} duration_ms=${duration}\n`;
}

function baseReport(status: "PASS" | "FAIL" | "INCONCLUSIVE"): Record<string, unknown> {
	return {
		status,
		timing_samples: 5,
		engine: { bun: "Bun 1.4.5", omp_source: "19.8.15", stream_model: "omp-manager" },
		load_average_before: [0.1, 0.1, 0.1],
		load_average_after: [0.1, 0.1, 0.1],
		rules_loaded: 1,
		conditions_measured: 1,
		measurements: [{ rule: "slow-rule", condition_index: 0, status: "MEASURED", literal: "needle", samples: [], failures: [] }],
		lint_violations: [],
		gate_elapsed_ms: 1000,
	};
}

function trackingSection(status: "OK" | "DIVERGED", reason?: string, message?: string): Record<string, unknown> {
	return {
		complete: true, file: "live.sh", wire_bytes: 4096, chunk_bytes: 16, deltas: 9,
		total_ms: 600, budget_ms: 500,
		sample_total_ms: [600, 600, 600, 600, 600], sample_load1: [0.1, 0.1, 0.1, 0.1, 0.1],
		by_rule: [{ rule: "slow-rule", condition_index: 0, ms: 600, sample_ms: [600, 600, 600, 600, 600], sample_load1: [0.1, 0.1, 0.1, 0.1, 0.1] }],
		tracking: {
			status, ...(reason === undefined ? {} : { reason }), ...(message === undefined ? {} : { message }),
			mix_ratio: 2.1, matched_conditions: 1, matched_baseline_ms: 120, band: 1.6,
		},
	};
}

function inconclusiveReport(ratio: number, reason: "REFERENCE_TRACKING_DIVERGED" | "REFERENCE_RATIO_ABOVE_CLAMP"): string {
	const calibrated = 314.7;
	const refNow = Number((ratio * calibrated).toFixed(1));
	const aboveClamp = reason === "REFERENCE_RATIO_ABOVE_CLAMP";
	const report = baseReport("INCONCLUSIVE");
	report.reference = {
		status: aboveClamp ? "INCONCLUSIVE" : "OK",
		...(aboveClamp ? { reason, message: `reference ratio ${ratio.toFixed(2)} exceeds 8; this host is too slow to judge` } : {}),
		ref_now_ms: refNow, ref_calibrated_ms: calibrated, ratio: Number((refNow / calibrated).toFixed(2)), scale: 1,
		file: "reference.json", wire_bytes: 1024, sample_ref_ms: [refNow, refNow, refNow, refNow, refNow],
	};
	report.stream = trackingSection(aboveClamp ? "OK" : "DIVERGED", aboveClamp ? undefined : reason,
		aboveClamp ? undefined : `rule-mix ratio 2.10 and reference ratio ${ratio.toFixed(2)} differ 2.36x (band 1.6x)`);
	report.write_edit = { ...trackingSection("OK"), total_ms: 0, sample_total_ms: [0, 0, 0, 0, 0], by_rule: [] };
	return JSON.stringify(report);
}

function failReport(rule = "slow-rule"): string {
	const report = baseReport("FAIL");
	report.reference = { status: "OK", ref_now_ms: 314.7, ref_calibrated_ms: 314.7, ratio: 1, scale: 1, file: "reference.json", wire_bytes: 1024, sample_ref_ms: [314.7] };
	report.stream = {
		complete: true, file: "live.sh", wire_bytes: 4096, chunk_bytes: 16, deltas: 9, total_ms: 600, budget_ms: 500,
		sample_total_ms: [600, 600, 600, 600, 600], sample_load1: [0.1, 0.1, 0.1, 0.1, 0.1],
		by_rule: [{ rule, condition_index: 0, ms: 600, sample_ms: [600, 600, 600, 600, 600], sample_load1: [0.1, 0.1, 0.1, 0.1, 0.1] }],
		tracking: { status: "OK", mix_ratio: 1, matched_conditions: 1, matched_baseline_ms: 314.7, band: 1.6 },
	};
	report.write_edit = { ...trackingSection("OK"), total_ms: 0, sample_total_ms: [0, 0, 0, 0, 0], by_rule: [] };
	report.measurements = [{
		rule, condition_index: 0, status: "MEASURED", literal: "needle", samples: [], stream_ms: 600,
		failures: [{ code: "STREAM_BUDGET_EXCEEDED", message: "stream budget exceeded" }],
	}];
	return JSON.stringify(report);
}

function trackingDivergedBlock(ratio = 4.96, rc = 75): string {
	const body = [
		`live stream: INCONCLUSIVE file=live.sh wire=4096B chunk=16B deltas/condition=9 median=600.0ms / 500.0ms ref_now=${(ratio * 314.7).toFixed(1)}ms ref_calibrated=314.7ms ratio=${ratio.toFixed(2)} budget_ms=500.0 tracking=DIVERGED mix_ratio=2.10 matched=1`,
		`stream reference: OK ref_now=${(ratio * 314.7).toFixed(1)}ms ref_calibrated=314.7ms ratio=${ratio.toFixed(2)} budget_ms=500.0 tracking=DIVERGED mix_ratio=2.10 matched=1`,
		`REGEX-BUDGET: INCONCLUSIVE REFERENCE_TRACKING_DIVERGED (rule-mix ratio 2.10 and reference ratio ${ratio.toFixed(2)} differ 2.36x (band 1.6x); not judged, not PASS)`,
		`JSON_REPORT=${inconclusiveReport(ratio, "REFERENCE_TRACKING_DIVERGED")}`,
	].join("\n");
	return stageBlock("regex-budget", body, rc, 20, false);
}

function aboveClampBlock(ratio = 8.22, rc = 75): string {
	const body = [
		`stream reference: INCONCLUSIVE REFERENCE_RATIO_ABOVE_CLAMP (reference ratio ${ratio.toFixed(2)} exceeds 8; this host is too slow to judge)`,
		`REGEX-BUDGET: INCONCLUSIVE REFERENCE_RATIO_ABOVE_CLAMP (reference ratio ${ratio.toFixed(2)} exceeds 8; this host is too slow to judge; not judged, not PASS)`,
		`JSON_REPORT=${inconclusiveReport(ratio, "REFERENCE_RATIO_ABOVE_CLAMP")}`,
	].join("\n");
	return stageBlock("regex-budget", body, rc, 20, false);
}

function recoveredGreenBlock(): string {
	return stageBlock("regex-budget", "REGEX-BUDGET: PASS\nqualified on the fresh bounded measurement", 0, 18, true);
}

function namedRedBlock(rule = "slow-rule"): string {
	const body = [
		"live stream: FAIL ratio=1.91",
		`FAIL  ${rule} copied named rule red`,
		"REGEX-BUDGET: FAIL",
		`JSON_REPORT=${failReport(rule)}`,
	].join("\n");
	return stageBlock("regex-budget", body, 1, 20, false);
}

function ladder(regexEvents: string[], code = 0): { stdout: string; code: number; stderr: string } {
	const prefix = BEFORE.map(greenStage).join("");
	const suffix = AFTER.map(greenStage).join("");
	const stdout = `${LIVE}${PLANT}${prefix}${regexEvents.join("")}${suffix}${code === 0 ? "LADDER: GREEN\n" : ""}`;
	return { stdout, code, stderr: "" };
}

test("PUBLICFULLREGEX1 bounded eligible requalification preserves real red", () => {
	// Control: recovered measurement. A provisional inconclusive measurement on an eligible calibrated host is
	// followed by one fresh bounded requalification that passes, so the noise was recovered and the run may PASS.
	const recovered = ladder([trackingDivergedBlock(4.96), recoveredGreenBlock()], 0);
	const recoveredLadder = runner.classifyLadder(recovered, LIVE_IDS);
	const recoveredStage = recoveredLadder.stages["regex-budget"];
	expect(recoveredStage.status).toBe("PASS");
	expect(recoveredStage.regex_budget?.outcome).toBe("RECOVERED_REQUALIFICATION");
	expect(recoveredStage.regex_budget?.requalified).toBe(true);
	expect(recoveredStage.regex_budget?.attempts).toHaveLength(2);
	expect(recoveredStage.regex_budget?.attempts?.[0]).toMatchObject({ outcome: "PROVISIONAL_INCONCLUSIVE", producer_rc: 75, host_eligible: true });
	expect(recoveredStage.regex_budget?.attempts?.[1]).toMatchObject({ outcome: "QUALIFIED", producer_rc: 0 });
	expect(recoveredStage.output?.stdout_chars ?? 0).toBeGreaterThan(0);
	expect(recoveredLadder.failures).toEqual([]);
	expect(runner.fullTestVerdict({ passed: true, blocked: false, cause: null, failures: recoveredLadder.failures, stages: recoveredLadder.stages }))
		.toEqual({ status: "PASS", exitCode: 0 });

	// Control: truly unqualified 8.22 above the clamp. The ladder's unconditional second try must not qualify an
	// ineligible host; the stage stays DEFERRED with the public remediation and the run never becomes PASS.
	const unqualified = ladder([aboveClampBlock(8.22), recoveredGreenBlock()], 0);
	const unqualifiedLadder = runner.classifyLadder(unqualified, LIVE_IDS);
	const unqualifiedStage = unqualifiedLadder.stages["regex-budget"];
	expect(unqualifiedStage.status).toBe("DEFERRED");
	expect(unqualifiedStage.producer_rc).toBe(75);
	expect(unqualifiedStage.regex_budget).toMatchObject({ outcome: "UNQUALIFIED_HOST", host_eligible: false, reference_clamp: 8 });
	expect(unqualifiedStage.regex_budget?.reference_ratio ?? 0).toBeCloseTo(8.22, 1);
	expect(unqualifiedStage.regex_budget?.next_action).toContain("omp-kit test --full --json");
	expect(unqualifiedStage.regex_budget?.next_action ?? "").not.toMatch(/\bRCH\b|Board|fleet/i);
	expect(unqualifiedLadder.failures).toEqual(["Stage regex-budget deferred: host too slow to judge (REFERENCE_RATIO_ABOVE_CLAMP)"]);
	expect(runner.fullTestVerdict({ passed: false, blocked: false, cause: null, failures: unqualifiedLadder.failures, stages: unqualifiedLadder.stages }))
		.toEqual({ status: "DEFERRED", exitCode: 3 });

	// Control: named rule red after an eligible provisional measurement. The fresh requalification reveals a real
	// named rule violation; it must stay FAIL with its named evidence, never be swallowed or qualified.
	const realRed = ladder([trackingDivergedBlock(4.96), namedRedBlock()], 1);
	const realRedLadder = runner.classifyLadder(realRed, LIVE_IDS);
	const realRedStage = realRedLadder.stages["regex-budget"];
	expect(realRedStage.status).toBe("FAIL");
	expect(realRedStage.regex_budget?.outcome).toBe("NAMED_RULE_RED");
	expect(realRedStage.regex_budget?.requalified).toBe(true);
	expect(realRedStage.regex_budget?.attempts).toHaveLength(2);
	expect(realRedStage.regex_budget?.rows).toEqual([{ rule: "slow-rule", condition_index: 0, code: "STREAM_BUDGET_EXCEEDED" }]);
	expect(realRedLadder.failures.join("\n")).toContain("Stage regex-budget FAIL during one fresh bounded requalification");
	expect(realRedLadder.failures.join("\n")).toContain("FAIL  slow-rule copied named rule red");
	expect(runner.fullTestVerdict({ passed: false, blocked: false, cause: null, failures: realRedLadder.failures, stages: realRedLadder.stages }))
		.toEqual({ status: "FAIL", exitCode: 1 });
});

test("PUBLICFULLREGEX1 stock receipt preserves both unqualified stage results", () => {
	// Replay the two recorded stock-Linux stage forms, then read back the serialized receipt.
	const aboveClamp = runner.classifyLadder(ladder([aboveClampBlock(8.22)], 1), LIVE_IDS);
	const aboveVerdict = runner.fullTestVerdict({ passed: false, blocked: false, cause: null, failures: aboveClamp.failures, stages: aboveClamp.stages });
	const divergent = runner.classifyLadder(ladder([trackingDivergedBlock(4.96)], 1), LIVE_IDS);
	const divergentVerdict = runner.fullTestVerdict({ passed: false, blocked: false, cause: null, failures: divergent.failures, stages: divergent.stages });
	const aboveReceipt = JSON.parse(JSON.stringify({ overall: aboveVerdict.status, exitCode: aboveVerdict.exitCode, stage: aboveClamp.stages["regex-budget"] })) as {
		overall: string; exitCode: number; stage: FullTestRunner.FullStage;
	};
	const divergentReceipt = JSON.parse(JSON.stringify({ overall: divergentVerdict.status, exitCode: divergentVerdict.exitCode, stage: divergent.stages["regex-budget"] })) as {
		overall: string; exitCode: number; stage: FullTestRunner.FullStage;
	};

	expect(aboveReceipt.overall).not.toBe("PASS");
	expect(aboveReceipt.overall).toBe("DEFERRED");
	expect(aboveReceipt.exitCode).toBe(3);
	expect(aboveReceipt.stage.status).not.toBe("PASS");
	expect(aboveReceipt.stage.status).toBe("DEFERRED");
	expect(aboveReceipt.stage.producer_rc).toBe(75);
	expect(aboveReceipt.stage.regex_budget?.outcome).toBe("UNQUALIFIED_HOST");
	expect(aboveReceipt.stage.regex_budget?.next_action).toContain("omp-kit test --full --json");
	expect(aboveReceipt.stage.regex_budget?.attempts?.length ?? 0).toBeLessThanOrEqual(2);
	expect(aboveReceipt.stage.regex_budget?.rows.length ?? 0).toBeLessThanOrEqual(8);
	expect(aboveReceipt.stage.output?.stdout_tail.length ?? 0).toBeLessThanOrEqual(2500);

	expect(divergentReceipt.overall).not.toBe("PASS");
	expect(divergentReceipt.overall).toBe("INCONCLUSIVE");
	expect(divergentReceipt.exitCode).toBe(3);
	expect(divergentReceipt.stage.status).not.toBe("PASS");
	expect(divergentReceipt.stage.status).toBe("INCONCLUSIVE");
	expect(divergentReceipt.stage.producer_rc).toBe(75);
	expect(divergentReceipt.stage.regex_budget?.outcome).toBe("PROVISIONAL_INCONCLUSIVE");
	expect(divergentReceipt.stage.regex_budget?.next_action).toContain("omp-kit test --full --json");
	expect(divergentReceipt.stage.regex_budget?.attempts?.length ?? 0).toBeLessThanOrEqual(2);
	expect(divergentReceipt.stage.regex_budget?.rows.length ?? 0).toBeLessThanOrEqual(8);
	expect(divergentReceipt.stage.output?.stdout_tail.length ?? 0).toBeLessThanOrEqual(2500);

	// Both historical unqualified forms stay distinct and non-PASS.
	expect(aboveReceipt.stage.status).not.toBe(divergentReceipt.stage.status);
	expect(aboveReceipt.stage.regex_budget?.outcome).not.toBe(divergentReceipt.stage.regex_budget?.outcome);
	expect(aboveReceipt.stage.regex_budget?.next_action).not.toBe(divergentReceipt.stage.regex_budget?.next_action);
});

test("PUBLICFULLREGEX1 typed inconclusive retains producer and next action", () => {
	const classified = runner.classifyLadder(ladder([trackingDivergedBlock(4.96)], 1), LIVE_IDS);
	const stage = classified.stages["regex-budget"];
	// Recorded rc 75 at 4.96 cannot collapse to generic red, skip the stage, or qualify by itself.
	expect(stage.status).toBe("INCONCLUSIVE");
	expect(stage.status).not.toBe("FAIL");
	expect(stage.status).not.toBe("NOT_RUN");
	expect(stage.status).not.toBe("PASS");
	expect(stage.producer_rc).toBe(75);
	expect(stage.regex_budget?.status).toBe("INCONCLUSIVE");
	expect(stage.regex_budget?.outcome).toBe("PROVISIONAL_INCONCLUSIVE");
	expect(stage.regex_budget?.producer_rc).toBe(75);
	expect(stage.regex_budget?.host_eligible).toBe(true);
	expect(stage.regex_budget?.reference_clamp).toBe(8);
	expect(stage.regex_budget?.reference_ratio ?? 0).toBeCloseTo(4.96, 1);
	expect(stage.regex_budget?.next_action).toContain("omp-kit test --full --json");
	expect(stage.regex_budget?.next_action ?? "").not.toMatch(/\bRCH\b|Board|fleet/i);
	expect(stage.reason).toContain("INCONCLUSIVE");
	expect(classified.failures).toHaveLength(1);
	expect(classified.failures[0]).not.toBe("Stage regex-budget returned producer_rc=75");
	expect(classified.failures[0]).toContain("PROVISIONAL_INCONCLUSIVE");
	expect(classified.failures[0]).toContain("producer_rc=75");
	expect(classified.failures[0]).toContain("omp-kit test --full --json");
	expect(runner.fullTestVerdict({ passed: false, blocked: false, cause: null, failures: classified.failures, stages: classified.stages }))
		.toEqual({ status: "INCONCLUSIVE", exitCode: 3 });
});

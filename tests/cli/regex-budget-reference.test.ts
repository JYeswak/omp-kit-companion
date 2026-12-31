import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { OMP_SRC, loadRuleFile } from "../../scripts/rule-class.ts";
import type * as RegexBudget from "../../scripts/regex-budget.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// Keep the reference cases on the same parent-module control as regex-budget.test.ts.
const { DEFAULT_REFERENCE_FILE, INCONCLUSIVE_EXIT_CODE, REFERENCE_RATIO_CLAMP, STREAM_BUDGET_MS, TRACKING_BAND, failsStreamBudget, failsWriteEditStreamBudget, gateExitCode, runGate, verdictLine } =
	await import(process.env.REGEX_BUDGET_MODULE ?? "../../scripts/regex-budget.ts") as typeof RegexBudget;
afterAll(cleanupAllOwnedTmp);

const root = resolve(import.meta.dir, "../..");
const scratchRoot = join(root, "var/agent-tmp");
const cleanup = (dir: string) => { if (dir) rmSync(dir, { recursive: true, force: true }); };

const HEAVY_SLOW_RULE_COPIES = 10;

/** Seam fixture calibration: a tiny reference (the frozen conditions over a one-line wire) calibrated at 100 ms, and an
 * unchanged rule whose calibration-run baseline is 400 ms. The seams then inject ref_now and per-rule stream times. */
const SEAM_CALIBRATED_MS = 100;
const SEAM_UNCHANGED_BASELINE_MS = 400;

/** One unchanged rule (in the tiny reference's baseline) plus `planted` new rules (not in it), a tiny stream and reference. */
function seamFixture(planted: number): { dir: string; streamFile: string; referenceFile: string } {
	mkdirSync(scratchRoot, { recursive: true });
	const dir = ownedTmp("regexref-seam", { root: scratchRoot }).path;
	const ruleFile = (name: string) => {
		const file = join(dir, name + ".md");
		writeFileSync(file, "---\ncondition: " + JSON.stringify("^a+b$") + "\nscope: tool:bash\ninterruptMode: never\n---\nseam fixture rule\n");
		return loadRuleFile(file);
	};
	const unchanged = ruleFile("fixture-unchanged");
	for (let copy = 1; copy <= planted; copy++) ruleFile("fixture-planted-" + copy);
	const committed = JSON.parse(readFileSync(DEFAULT_REFERENCE_FILE, "utf8")) as { conditions: unknown[] };
	writeFileSync(join(dir, "ref-wire.txt"), "echo a\n");
	const referenceFile = join(dir, "reference.json");
	writeFileSync(referenceFile, JSON.stringify({
		conditions: committed.conditions,
		wire_file: "ref-wire.txt",
		ref_calibrated_ms: SEAM_CALIBRATED_MS,
		rule_baseline: {
			live: [{ rule: unchanged.name, condition_index: 0, pattern_sha256: createHash("sha256").update(unchanged.rule.condition?.[0] ?? "").digest("hex"), ms: SEAM_UNCHANGED_BASELINE_MS }],
			write_edit: [],
		},
	}));
	const streamFile = join(dir, "stream.sh");
	writeFileSync(streamFile, "echo a\n");
	return { dir, streamFile, referenceFile };
}

/** Judge the seam fixture on a host whose reference ran `refRatio` x slower, the unchanged rule `ruleSlowdown` x slower,
 * and each planted rule at `plantedQuietMs` quiet cost times `ruleSlowdown`. */
async function seamGate(fixture: { dir: string; streamFile: string; referenceFile: string }, refRatio: number, ruleSlowdown: number, plantedQuietMs = 0) {
	return runGate(fixture.dir, fixture.streamFile, undefined, {
		referenceFile: fixture.referenceFile,
		streamModel: "prefix-sweep",
		referenceSampleSeam: () => SEAM_CALIBRATED_MS * refRatio,
		streamTimingSeam: (_sample, rule) => (rule === "fixture-unchanged" ? SEAM_UNCHANGED_BASELINE_MS : plantedQuietMs) * ruleSlowdown,
	});
}

test("REGEXREF1 seam: the heavy plant on a host with a slowed reference FAILs by more than the divergence bound", async () => {
	// Ten copies of kit-no-gh-poll#1 at 111.548 ms quiet, carried by two planted rules (557.74 ms each).
	const fixture = seamFixture(2);
	try {
		// Rules as slow as the reference (5x), and rules slowed only 5/1.6x: the most the reference may outrun them.
		for (const ruleSlowdown of [5, 5 / TRACKING_BAND]) {
			const report = await seamGate(fixture, 5, ruleSlowdown, HEAVY_SLOW_RULE_COPIES * 111.548 / 2);
			expect(report.reference).toMatchObject({ status: "OK", ratio: 5, scale: 5 });
			expect(report.stream.budget_ms).toBe(5 * STREAM_BUDGET_MS);
			expect(report.status).toBe("FAIL");
			expect(gateExitCode(report)).toBe(1);
			expect(report.stream.total_ms / report.stream.budget_ms).toBeGreaterThan(TRACKING_BAND);
		}
	} finally { cleanup(fixture.dir); }
}, fixtureDeadlineS(60) * 1000);

test("REGEXREF1 seam: unchanged rules slower than the reference within the band scale by their own tracked slowdown", async () => {
	const fixture = seamFixture(0);
	try {
		const report = await seamGate(fixture, 4, 5.5);
		expect(report.stream.total_ms).toBeGreaterThan(STREAM_BUDGET_MS * report.reference.scale!);
		expect(report.stream.total_ms).toBeLessThanOrEqual(report.stream.budget_ms);
		expect(report.stream.tracking).toMatchObject({ status: "OK", mix_ratio: 5.5 });
		expect(report.status).toBe("PASS");
		expect(gateExitCode(report)).toBe(0);
	} finally { cleanup(fixture.dir); }
}, fixtureDeadlineS(60) * 1000);

test("REGEXREF1 seam: unchanged rules at reference ratio 5 PASS the scaled budget with tracking OK where the absolute judge refuses", async () => {
	const fixture = seamFixture(0);
	try {
		const report = await seamGate(fixture, 5, 4.5);
		expect(report.stream.total_ms).toBe(SEAM_UNCHANGED_BASELINE_MS * 4.5);
		// The absolute judge (fixed 500 ms) refuses this total; the scaled budget admits it.
		expect(failsStreamBudget(report.stream.total_ms)).toBe(true);
		expect(report.stream.budget_ms).toBe(5 * STREAM_BUDGET_MS);
		expect(report.stream.tracking).toMatchObject({ status: "OK", mix_ratio: 4.5, matched_conditions: 1 });
		expect(report.status).toBe("PASS");
		expect(gateExitCode(report)).toBe(0);
	} finally { cleanup(fixture.dir); }
}, fixtureDeadlineS(60) * 1000);

test("REGEXREF1 seam: a reference slowed 2.0x past the unchanged rules reads INCONCLUSIVE, never PASS", async () => {
	const fixture = seamFixture(0);
	try {
		const report = await seamGate(fixture, 5, 2.5);
		expect(report.stream.total_ms).toBeGreaterThan(STREAM_BUDGET_MS);
		expect(report.stream.total_ms).toBeLessThanOrEqual(report.stream.budget_ms);
		expect(report.stream.tracking).toMatchObject({ status: "DIVERGED", reason: "REFERENCE_TRACKING_DIVERGED", mix_ratio: 2.5 });
		expect(report.reference.ratio! / report.stream.tracking.mix_ratio!).toBe(2);
		expect(report.status).toBe("INCONCLUSIVE");
		expect(gateExitCode(report)).toBe(INCONCLUSIVE_EXIT_CODE);
		expect(verdictLine(report).startsWith("REGEX-BUDGET: INCONCLUSIVE REFERENCE_TRACKING_DIVERGED")).toBe(true);
	} finally { cleanup(fixture.dir); }
}, fixtureDeadlineS(60) * 1000);

test("REGEXREF1 paired write/edit seam: captured divergence refuses while a tracking reference passes", async () => {
	const fixture = seamFixture(0);
	try {
		const pattern = "^a+b$";
		const writeRuleFile = join(fixture.dir, "fixture-write.md");
		writeFileSync(writeRuleFile, "---\ncondition: " + JSON.stringify(pattern) + "\nscope: tool:write(**/*.ts)\ninterruptMode: never\n---\nwrite/edit seam fixture\n");
		const writeRule = loadRuleFile(writeRuleFile);
		const reference = JSON.parse(readFileSync(fixture.referenceFile, "utf8"));
		writeFileSync(join(fixture.dir, "ref-write.md"), "tiny write/edit reference content\n");
		reference.write_edit_wire_file = "ref-write.md";
		reference.write_edit_conditions = [{ rule: writeRule.name, condition_index: 0, pattern }];
		reference.rule_baseline.live[0].ms = 345.293;
		reference.rule_baseline.write_edit = [{
			rule: writeRule.name,
			condition_index: 0,
			pattern_sha256: createHash("sha256").update(pattern).digest("hex"),
			ms: 217.546,
		}];
		writeFileSync(fixture.referenceFile, JSON.stringify(reference));
		// The positive is a synthetic logic control, not a replacement calibration or a target ratio.
		for (const control of [
			{ name: "captured write/edit divergence", ratio: 4.629104658818315, tracking: "DIVERGED", status: "INCONCLUSIVE", exit: INCONCLUSIVE_EXIT_CODE },
			{ name: "both streams track", ratio: 4, tracking: "OK", status: "PASS", exit: 0 },
		]) {
			const report = await runGate(fixture.dir, fixture.streamFile, undefined, {
				referenceFile: fixture.referenceFile,
				streamModel: "prefix-sweep",
				referenceSampleSeam: () => SEAM_CALIBRATED_MS * control.ratio,
				streamTimingSeam: (_sample, _rule, _index, _measured, stream) => stream === "live" ? 1675.549227 : 581.5211989999997,
			});
			// Scaling is decisive for both streams; dropping write/edit tracking would falsely admit the captured case.
			expect(failsStreamBudget(report.stream.total_ms)).toBe(true);
			expect(failsWriteEditStreamBudget(report.write_edit.total_ms)).toBe(true);
			expect(report.stream.tracking).toMatchObject({ status: "OK", matched_conditions: 1 });
			expect(report.write_edit.tracking).toMatchObject({ status: control.tracking, matched_conditions: 1 });
			expect(report.status, control.name).toBe(control.status);
			expect(gateExitCode(report)).toBe(control.exit);
		}
		writeFileSync(fixture.referenceFile, JSON.stringify({ ...reference, write_edit_wire_file: "missing-write-reference.md" }));
		const missingWriteReference = await runGate(fixture.dir, fixture.streamFile, undefined, { referenceFile: fixture.referenceFile });
		expect(missingWriteReference.status).toBe("FAIL");
		expect(missingWriteReference.reference.reason).toBe("REFERENCE_MISSING");
		expect(gateExitCode(missingWriteReference)).toBe(1);
	} finally { cleanup(fixture.dir); }
}, fixtureDeadlineS(60) * 1000);

test("REGEXREF1 gate seam: an injected missing, NaN or 0 reference FAILs with its name and ratio > 8 is INCONCLUSIVE with exit 75", async () => {
	const fixture = seamFixture(0);
	const { dir, streamFile, referenceFile } = fixture;
	try {
		// Paired control: the same rule with an injected reference equal to calibration passes at the base budget.
		const control = await runGate(dir, streamFile, undefined, { referenceFile, streamModel: "prefix-sweep", referenceSampleSeam: () => SEAM_CALIBRATED_MS });
		expect(control.status).toBe("PASS");
		expect(control.reference).toMatchObject({ status: "OK", ratio: 1, scale: 1 });
		expect(control.stream.budget_ms).toBe(STREAM_BUDGET_MS);
		expect(gateExitCode(control)).toBe(0);
		for (const [injected, reason] of [[undefined, "REFERENCE_MISSING"], [Number.NaN, "REFERENCE_NAN"], [0, "REFERENCE_ZERO"]] as const) {
			const report = await runGate(dir, streamFile, undefined, { referenceFile, streamModel: "prefix-sweep", referenceSampleSeam: sample => sample === 2 ? injected : SEAM_CALIBRATED_MS });
			expect(report.status).toBe("FAIL");
			expect(report.reference.reason).toBe(reason);
			expect(report.stream.budget_ms).toBe(STREAM_BUDGET_MS);
			expect(gateExitCode(report)).toBe(1);
			expect(verdictLine(report).startsWith("REGEX-BUDGET: FAIL " + reason)).toBe(true);
		}
		const tooSlow = await seamGate(fixture, REFERENCE_RATIO_CLAMP + 1, REFERENCE_RATIO_CLAMP + 1);
		expect(tooSlow.status).toBe("INCONCLUSIVE");
		expect(tooSlow.reference.reason).toBe("REFERENCE_RATIO_ABOVE_CLAMP");
		expect(gateExitCode(tooSlow)).toBe(INCONCLUSIVE_EXIT_CODE);
		expect(verdictLine(tooSlow).startsWith("REGEX-BUDGET: INCONCLUSIVE REFERENCE_RATIO_ABOVE_CLAMP")).toBe(true);
		const noFixture = await runGate(dir, streamFile, undefined, { referenceFile: join(dir, "missing-reference.json") });
		expect(noFixture.status).toBe("FAIL");
		expect(noFixture.reference.reason).toBe("REFERENCE_MISSING");
		expect(noFixture.reference.load_error).toBeDefined();
	} finally { cleanup(dir); }
}, fixtureDeadlineS(60) * 1000);

test("REGEXREF1 manager model: a stream timed through the manager has no sweep baseline, so the scaled reference cannot admit it", async () => {
	const fixture = seamFixture(0);
	try {
		const managed = await runGate(fixture.dir, fixture.streamFile, undefined, {
			referenceFile: fixture.referenceFile,
			streamModel: "omp-manager",
			referenceSampleSeam: () => SEAM_CALIBRATED_MS * 5,
			streamTimingSeam: () => SEAM_UNCHANGED_BASELINE_MS * 4.5,
		});
		expect(managed.engine.stream_model).toBe("omp-manager");
		expect(managed.measurements.every(measurement => measurement.stream_mode === "manager")).toBe(true);
		expect(failsStreamBudget(managed.stream.total_ms)).toBe(true);
		expect(managed.stream.tracking.status).toBe("UNVERIFIED");
		expect(managed.status).toBe("INCONCLUSIVE");
		// Paired control: the same numbers timed by prefix sweep have a baseline row, so tracking admits them.
		const swept = await seamGate(fixture, 5, 4.5);
		expect(swept.engine.stream_model).toBe("prefix-sweep");
		expect(swept.stream.tracking.status).toBe("OK");
		expect(swept.status).toBe("PASS");
	} finally { cleanup(fixture.dir); }
}, fixtureDeadlineS(60) * 1000);

const MANAGERTRACK_NEGATIVE = "fixture-native-red";

function managerTrackingFailures(measurements: readonly Pick<RegexBudget.ConditionMeasurement, "rule" | "failures">[]) {
	return measurements.flatMap(({ rule, failures }) => rule === MANAGERTRACK_NEGATIVE
		? failures.filter(({ code }) => code !== "NEAR_MISS_SUPERQUADRATIC" && code !== "SINGLE_CHECK_CEILING")
		: failures);
}

test("planted MANAGERTRACK1 retains correctness failures and other rules' timing findings", () => {
	const growth = { code: "NEAR_MISS_SUPERQUADRATIC", message: "measured growth" };
	const ceiling = { code: "SINGLE_CHECK_CEILING", message: "measured ceiling" };
	const compile = { code: "REGEX_COMPILE_ERROR", message: "planted compiler refusal" };
	const timeout = { code: "NEAR_MISS_TIMEOUT", message: "planted incomplete measurement" };
	expect(managerTrackingFailures([
		{ rule: MANAGERTRACK_NEGATIVE, failures: [growth, ceiling, compile, timeout] },
		{ rule: "fixture-unchanged", failures: [growth] },
	])).toEqual([compile, timeout, growth]);
});

test("MANAGERTRACK1 scaled manager tracks only compatible calibration", async () => {
	const fixture = seamFixture(0);
	const managerReferenceFile = join(fixture.dir, "manager-reference.json");
	const rule = join(fixture.dir, "fixture-unchanged.md");
	const digest = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
	const { rule_baseline: { live: rows }, ...sweepWithoutBaseline } = JSON.parse(readFileSync(fixture.referenceFile, "utf8"));
	const sweepInputs = {
		patterns: sweepWithoutBaseline.conditions.map((condition: { pattern: string }) => condition.pattern),
		wire: JSON.stringify({ command: readFileSync(join(fixture.dir, sweepWithoutBaseline.wire_file), "utf8") }),
	};
	const streamWire = JSON.stringify({ command: readFileSync(fixture.streamFile, "utf8") });
	const sampleRuns = Array.from({ length: 5 }, () => ({ reference_ms: [100, 200, 250, 300, 450], load1: Array(5).fill(1) }));
	const calibration = {
		schema: "rx-manager-reference/1",
		mode: "omp-manager",
		runtime: {
			platform: process.platform,
			arch: process.arch,
			bun: Bun.version,
			omp: JSON.parse(readFileSync(join(OMP_SRC, "..", "package.json"), "utf8")).version,
			manager_sha256: digest(join(OMP_SRC, "export/ttsr.ts")),
		},
		policy_sha256: digest(join(root, "policy/ttsr.json")),
		wire_sha256: createHash("sha256").update(streamWire).digest("hex"),
		wire_bytes: Buffer.byteLength(streamWire),
		chunk_bytes: 16,
		sweep_inputs_sha256: createHash("sha256").update(JSON.stringify(sweepInputs)).digest("hex"),
		sweep_calibrated_ms: SEAM_CALIBRATED_MS,
		runs: sampleRuns,
		rows: [{
			...rows[0], rule_sha256: digest(rule),
			sample_stream_ms: sampleRuns.map(() => [100, 400, 200, 600, 900]),
			sample_stream_load1: sampleRuns.map(() => Array(5).fill(1)),
		}],
	};
	const measure = (
		managerReference = managerReferenceFile,
		slowdown = 2.25,
		refRatio = 5,
		streamModel: RegexBudget.StreamModel = "omp-manager",
	) => {
		const options = {
			referenceFile: fixture.referenceFile,
			managerReferenceFile: managerReference,
			streamModel,
			referenceSampleSeam: () => SEAM_CALIBRATED_MS * refRatio,
			streamTimingSeam: (_round: number, ruleName: string) => SEAM_UNCHANGED_BASELINE_MS * (ruleName === MANAGERTRACK_NEGATIVE ? 0.25 : slowdown),
		};
		return runGate(fixture.dir, fixture.streamFile, undefined, options);
	};
	try {
		writeFileSync(managerReferenceFile, JSON.stringify(calibration));
		const valid = await measure();
		expect(failsStreamBudget(valid.stream.total_ms)).toBe(true);
		// The sweep anchor is 250 ms; same-round normalization makes the rule's median 500 ms, not the raw 400 ms.
		expect(valid.stream.tracking, "MANAGERTRACK1 scaled manager tracks").toMatchObject({
			status: "OK", matched_conditions: 1, matched_baseline_ms: 500, mix_ratio: 1.8,
		});
		expect(gateExitCode(valid)).toBe(0);

		for (const wrong of [
			{ ...calibration, mode: "prefix-sweep" },
			{ ...calibration, runtime: { ...calibration.runtime, omp: "0.0.0" } },
			{ ...calibration, wire_sha256: "0".repeat(64) },
			{ ...calibration, rows: [{ ...calibration.rows[0], rule_sha256: "0".repeat(64) }] },
			{ ...calibration, sweep_inputs_sha256: "0".repeat(64) },
			{ ...calibration, sweep_calibrated_ms: 1 },
			{ ...calibration, runs: sampleRuns.slice(0, 4) },
		]) {
			writeFileSync(managerReferenceFile, JSON.stringify(wrong));
			const report = await measure();
			expect(report.stream.tracking).toMatchObject({ status: "UNVERIFIED", matched_conditions: 0 });
			expect(gateExitCode(report)).toBe(INCONCLUSIVE_EXIT_CODE);
		}
		expect(gateExitCode(await measure(join(fixture.dir, "missing.json")))).toBe(INCONCLUSIVE_EXIT_CODE);
		writeFileSync(managerReferenceFile, JSON.stringify(calibration));
		const diverged = await measure(managerReferenceFile, 1.3);
		expect(diverged.stream.tracking).toMatchObject({ status: "DIVERGED", reason: "REFERENCE_TRACKING_DIVERGED" });
		expect(gateExitCode(diverged)).toBe(INCONCLUSIVE_EXIT_CODE);
		const overBudget = await measure(managerReferenceFile, 7);
		expect(overBudget.stream.total_ms).toBeGreaterThan(overBudget.stream.budget_ms);
		expect(gateExitCode(overBudget)).toBe(1);

		const legacy = await measure(managerReferenceFile, 4.5, 5, "prefix-sweep");
		expect(legacy.stream.tracking).toMatchObject({ status: "OK", matched_conditions: 1 });
		expect(gateExitCode(legacy)).toBe(0);
		writeFileSync(fixture.referenceFile, JSON.stringify(sweepWithoutBaseline));
		const managerBaselineOnSweep = await measure(managerReferenceFile, 4.5, 5, "prefix-sweep");
		expect(managerBaselineOnSweep.stream.tracking).toMatchObject({ status: "UNVERIFIED", matched_conditions: 0 });
		expect(gateExitCode(managerBaselineOnSweep)).toBe(INCONCLUSIVE_EXIT_CODE);

		writeFileSync(join(fixture.dir, `${MANAGERTRACK_NEGATIVE}.md`), '---\ncondition: ".*needle"\nscope: tool:bash\ninterruptMode: never\n---\nStructural regex guard specimen\n');
		for (const { ratio, slowdown, tracking } of [
			{ ratio: 1, slowdown: 0.25, tracking: "NOT_NEEDED" },
			{ ratio: 5, slowdown: 2.25, tracking: "OK" },
		]) {
			const red = await measure(managerReferenceFile, slowdown, ratio);
			expect(red.reference).toMatchObject({ status: "OK", ratio });
			expect(red.stream).toMatchObject({ complete: true, tracking: { status: tracking } });
			expect(red.stream.total_ms > STREAM_BUDGET_MS).toBe(ratio > 1);
			expect(red.stream.total_ms).toBeLessThan(red.stream.budget_ms);
			expect(red.measurements.find(row => row.rule === MANAGERTRACK_NEGATIVE)).toMatchObject({ status: "MEASURED", stream_mode: "manager" });
			// The negative specimen can also trip timing on some matchers. Only
			// this assertion isolates the structural failure; the gate still sees every finding.
			expect(managerTrackingFailures(red.measurements)).toEqual([]);
			expect(red.lint_violations).toEqual([expect.objectContaining({ rule: MANAGERTRACK_NEGATIVE, code: "LEADING_UNBOUNDED_WILDCARD" })]);
			expect(gateExitCode(red)).toBe(1);
		}
	} finally { cleanup(fixture.dir); }
	// MANAGERTRACK1 costs ~190 s idle / ~230 s hosted export: fifteen full
	// five-sample gates are the designed workload, not waste (valid + 7
	// single-field wrongs + missing + diverged + over-budget + legacy +
	// sweep-baseline + 2 red ratios). Do not lower this floor to "save" CI
	// minutes without cutting scenarios first.
}, fixtureDeadlineS(300) * 1000);

// LEGACYTIMING1 (ompkit-52zf7i): only a timing-only verdict from the pre-19.1 stream model is advisory.
test("legacy timing advisory covers timing-only prefix-sweep reports and nothing else", async () => {
	const { legacyTimingAdvisory } = await import("../../scripts/regex-budget-ladder.ts");
	const measured = (codes: string[]) => ({ status: "MEASURED", failures: codes.map(code => ({ code })) });
	const base = {
		status: "FAIL", engine: { bun: "x", omp_source: "x", stream_model: "prefix-sweep" }, reference: { status: "OK" },
		stream: { complete: true }, write_edit: { complete: true }, lint_violations: [], rules_loaded: 2,
		measurements: [measured([]), measured(["NEAR_MISS_SUPERQUADRATIC"])],
	};
	const judge = (change: Record<string, unknown>) => legacyTimingAdvisory({ ...base, ...change } as never);
	expect(judge({})).toBe(true);
	expect(judge({ status: "INCONCLUSIVE" })).toBe(true);
	expect(judge({ status: "PASS" })).toBe(false);
	expect(judge({ engine: { ...base.engine, stream_model: "omp-manager" } })).toBe(false);
	expect(judge({ lint_violations: [{}] })).toBe(false);
	expect(judge({ rules_loaded: 0 })).toBe(false);
	expect(judge({ reference: { status: "FAIL" } })).toBe(false);
	expect(judge({ stream: { complete: false } })).toBe(false);
	expect(judge({ write_edit: { complete: false } })).toBe(false);
	expect(judge({ measurements: [measured(["REGEX_COMPILE_ERROR"])] })).toBe(false);
	expect(judge({ measurements: [measured(["NO_REQUIRED_LITERAL_PROBE"])] })).toBe(false);
	expect(judge({ measurements: [{ status: "TIMEOUT", failures: [] }] })).toBe(false);
});

import { afterAll, expect, test } from "bun:test";
import { performance } from "node:perf_hooks";
import { readlinkSync } from "node:fs";
import { join } from "node:path";
import { runFastTest } from "../../src/test-runner.ts";
import { inspectPendingKitUpdate } from "../../src/mutations.ts";
import { applyKitUpdate, planKitUpdate } from "../../src/kit-update.ts";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp";
import { buildNPlusTwoCandidate, fixture, hostPlatform, input } from "./kit-update-fixture.ts";
afterAll(() => cleanupAllOwnedTmp());
// N to N+2 journey: package the actual candidate and prove the corpus-derived
// fast denominator and bounded live smoke through the updater.
test("update derives the N+2 fast denominator from the manifest-bound case corpus", async () => fixture(async ctx => {
	const candidate = await buildNPlusTwoCandidate(ctx);
	const plan = await planKitUpdate(input(ctx));
	if (plan.status !== "UPDATE_AVAILABLE") throw new Error("fixture plan rejected");

	const baselineFastStarted = performance.now();
	const baseline = await runFastTest({ root: candidate.root, executablePath: candidate.executable, home: ctx.home });
	const baselineFastDurationMs = Math.round(performance.now() - baselineFastStarted);
	expect(baseline.status).toBe("PASS");
	expect(baseline.proofs.G2_payload).toMatchObject({ status: "PASS",
		expected_cases: candidate.targetCases, observed_cases: candidate.targetCases });
	expect(baseline.proofs.G3_quiet_prefix).toMatchObject({ status: "PASS",
		expected_cases: candidate.targetCases, expected_quiet_cases: candidate.targetQuiet,
		observed_cases: candidate.targetCases, observed_quiet_cases: candidate.targetQuiet });

	const updated = await applyKitUpdate(plan);
	const report = updated.postcheck.report;
	const stageTimings = [
		{ stage: "package-build", duration_ms: candidate.packageBuildDurationMs },
		{ stage: "baseline-fast", duration_ms: baselineFastDurationMs },
		{ stage: "fast", duration_ms: report?.fast_duration_ms ?? null },
		...Object.entries(report?.stages ?? {}).map(([stage, { duration_ms }]) => ({ stage, duration_ms })),
	];
	console.log("N+2 journey stage timings " + JSON.stringify(stageTimings));
	if (process.env.OMP_KIT_E2E_PROFILE === "1")
		console.log([report?.producer.stdout, report?.producer.stderr].join("\n").split("\n").filter(line => line.startsWith("E2E_PROFILE ")).join("\n"));
	expect(updated.status, JSON.stringify({ reason: updated.postcheck.reason, matcher: updated.postcheck.matcher,
		live: updated.postcheck.live, failures: report?.failures,
		fastFailures: report?.fast.failures, stages: report?.stages,
		e2eLiveOutput: { stdout: report?.producer.stdout.slice(-600), stderr: report?.producer.stderr.slice(-600) },
		producerArtifacts: report?.producer.artifacts, artifactError: report?.producer.artifact_error,
		stageTimings })).toBe("UPDATED");
	expect(updated.postcheck.status).toBe("PASS");
	expect(report?.proofs.G4_live).toMatchObject({ status: "PASS", expected_scenarios: 4, observed_scenarios: 4, plant: "PASS" });
	expect(updated.postcheck.report?.fast.proofs.G2_payload).toMatchObject({ status: "PASS",
		expected_cases: candidate.targetCases, observed_cases: candidate.targetCases });
	expect(updated.postcheck.report?.fast.proofs.G3_quiet_prefix).toMatchObject({ status: "PASS",
		expected_cases: candidate.targetCases, expected_quiet_cases: candidate.targetQuiet,
		observed_cases: candidate.targetCases, observed_quiet_cases: candidate.targetQuiet });
	expect(readlinkSync(join(ctx.prefix, "bin", "omp-kit"))).toBe("../releases/" + ctx.nextVersion + "/bin/omp-kit");
	expect(inspectPendingKitUpdate(ctx.stateRoot)).toBeNull();
}, { platform: hostPlatform, currentVersion: "0.2.2", nextVersion: "0.2.3" }), 900_000);

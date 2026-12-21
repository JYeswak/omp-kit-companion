import { afterAll, expect, test } from "bun:test";
import { performance } from "node:perf_hooks";
import { readlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runFastTest } from "../../src/test-runner.ts";
import { inspectPendingKitUpdate } from "../../src/mutations.ts";
import { applyKitUpdate, planKitUpdate, runKitPostcheck } from "../../src/kit-update.ts";
import type * as KitUpdate from "../../src/kit-update.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { buildNPlusTwoCandidate, fixture, hostPlatform, input } from "./kit-update-fixture.ts";
afterAll(() => cleanupAllOwnedTmp());

test("POSTCHECKDIAG1 malformed child envelope reports its rejected predicate", async () => {
	// The plant picks the adapter under test at runtime, while the child is a real local process.
	const update: typeof KitUpdate = await import(process.env.KIT_POSTCHECK_UPDATE_MODULE ?? "../../src/kit-update.ts");
	const tmp = ownedTmp("postcheck-invalid-envelope");
	try {
		const executablePath = join(tmp.path, "invalid-producer");
		writeFileSync(executablePath, "#!/bin/sh\nprintf '%s\\n' '{\"data\":[\"private fixture value\"]}'\n", { mode: 0o700 });
		await expect(update.runKitPostcheck({ executablePath, home: tmp.path, stateRoot: tmp.path }))
			.rejects.toMatchObject({ message: "KIT_POSTCHECK_REPORT_INVALID", cause: "envelope.data" });
	} finally { tmp.cleanup(); }
});

test("postcheck accepts only the pre-relink rule absence on an isolated passing report", async () => {
	const tmp = ownedTmp("postcheck-rule-gap");
	try {
		const executablePath = join(tmp.path, "producer");
		const invocation = { executablePath, home: tmp.path, stateRoot: tmp.path };
		const ok = { status: "OK", reason: "fixture" };
		const installed = { status: "DEGRADED", reason: "Kit rules have not all been applied", evidence: {
			ownership: "UNVERIFIED", expected: 1, missing: ["rule-a"], matching: [], drifted: [], unsafe: [], owned: [], ownershipDrift: [],
		} };
		const diagnostics = { kit: ok, manifest: ok, omp: ok, installed_rules: installed };
		const pass = { status: "PASS" };
		const fast = { ...pass, diagnostics, proofs: { G1_registration: pass, G2_payload: pass, G3_quiet_prefix: pass } };
		const report = { ...pass, proof_scope: "ISOLATED_FIXTURE_ONLY", exitCode: 0, omp_version: "1.2.3", failures: [],
			fast, proofs: { G4_live: pass }, stages: { manifest: pass, "e2e-live": pass, "e2e-plant": pass },
			snapshots: { home: { changed_paths: [] }, project: { changed_paths: [] } } };
		const data = { overall: "UNVERIFIED", diagnostic_blockers: ["installed_rules:DEGRADED"], unprovable: [], test: report };
		const producer = (result: object) => {
			const payload = JSON.stringify({ meta: { schema_version: "1" }, data: result }).replaceAll("'", "'\\''");
			writeFileSync(executablePath, `#!/bin/sh\nprintf '%s\\n' '${payload}'\n`, { mode: 0o700 });
		};
		producer(data);
		expect(await runKitPostcheck(invocation)).toEqual(report);
		for (const [label, badFast] of [
			["failed fast tier", { ...fast, status: "FAIL" }],
			["unsafe installed rule path", { ...fast, diagnostics: { ...diagnostics,
				installed_rules: { ...installed, evidence: { ...installed.evidence, unsafe: ["rule-a"] } } } }],
			["another diagnostic is blocked", { ...fast, diagnostics: { ...diagnostics, kit: { ...ok, status: "UNVERIFIED" } } }],
		] as const) {
			producer({ ...data, test: { ...report, fast: badFast } });
			await expect(runKitPostcheck(invocation), label).rejects.toMatchObject({ message: "KIT_POSTCHECK_REPORT_INVALID", cause: "verdict.overall" });
		}
		producer({ ...data, test: { ...report, proof_scope: "foreign" } });
		await expect(runKitPostcheck(invocation)).rejects.toMatchObject({ cause: "verdict.overall" });
	} finally { tmp.cleanup(); }
}, fixtureDeadlineS(10) * 1000);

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
	expect(updated.status, JSON.stringify({ reason: updated.postcheck.reason, cause: updated.postcheck.cause, matcher: updated.postcheck.matcher,
		live: updated.postcheck.live, failures: report?.failures,
		fastFailures: report?.fast.failures, stages: report?.stages,
		e2eLiveOutput: { stdout: report?.producer.stdout.slice(-600), stderr: report?.producer.stderr.slice(-600) },
		producerArtifacts: report?.producer.artifacts, artifactError: report?.producer.artifact_error,
		stageTimings })).toBe("UPDATED");
	expect(updated.postcheck.status).toBe("PASS");
	expect(report?.fast.diagnostics.installed_rules).toMatchObject({ status: "DEGRADED", reason: "Kit rules have not all been applied" });
	expect(report?.proofs.G4_live).toMatchObject({ status: "PASS", expected_scenarios: 4, observed_scenarios: 4, plant: "PASS" });
	expect(updated.postcheck.report?.fast.proofs.G2_payload).toMatchObject({ status: "PASS",
		expected_cases: candidate.targetCases, observed_cases: candidate.targetCases });
	expect(updated.postcheck.report?.fast.proofs.G3_quiet_prefix).toMatchObject({ status: "PASS",
		expected_cases: candidate.targetCases, expected_quiet_cases: candidate.targetQuiet,
		observed_cases: candidate.targetCases, observed_quiet_cases: candidate.targetQuiet });
	expect(readlinkSync(join(ctx.prefix, "bin", "omp-kit"))).toBe("../releases/" + ctx.nextVersion + "/bin/omp-kit");
	expect(inspectPendingKitUpdate(ctx.stateRoot)).toBeNull();
}, { platform: hostPlatform, currentVersion: "0.2.2", nextVersion: "0.2.3" }), 900_000);

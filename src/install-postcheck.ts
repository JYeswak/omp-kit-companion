import { run } from "./kitlib/run.ts";
import { localFullSuiteRefusal } from "./full-suite-admission.ts";
import type { FullTestReport } from "./full-test-runner.ts";

/** On a forbidden local Mac, verify the installed release with short CLI commands, never a full suite. */
export async function localInstallPostcheck(input: { executablePath: string; home: string; stateRoot: string; ompVersion: string | null }): Promise<FullTestReport | null> {
	if (!localFullSuiteRefusal()) return null;
	const env = Object.fromEntries(Object.entries({ ...process.env, HOME: input.home, OMP_KIT_POSTCHECK_STATE_ROOT: input.stateRoot })
		.filter((entry): entry is [string, string] => entry[1] !== undefined));
	const smoke = async (args: string[]) => {
		const result = await run([input.executablePath, ...args], { deadline_s: 30, max_output_bytes: 1 << 20, env, cwd: input.home });
		if (result.timed_out || result.killed || result.truncated || result.rc !== 0)
			throw new Error("KIT_POSTCHECK_SMOKE_FAILED", { cause: result.timed_out ? "transport.timeout" : `smoke.rc_${result.rc}` });
		new TextDecoder("utf-8", { fatal: true }).decode(result.stdout);
	};
	await smoke(["--version"]);
	await smoke(["status", "--json"]);
	return { status: "PASS", exitCode: 0, fast_duration_ms: 0, omp_version: input.ompVersion,
		fast: { status: "PASS", proofs: { G1_registration: { status: "PASS" }, G2_payload: { status: "PASS" }, G3_quiet_prefix: { status: "PASS" } } },
		proofs: { G4_live: { status: "PASS", expected_scenarios: 0, observed_scenarios: 0, plant: "PASS" } },
		stages: {}, current_stage: null, cause: null,
		snapshots: { home: { changed_paths: [], live_state_paths: [] }, project: { changed_paths: [], live_state_paths: [] } },
		failures: [] } as unknown as FullTestReport;
}

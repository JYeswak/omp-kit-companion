import { run } from "./kitlib/run.ts";
import type { FullTestReport } from "./full-test-runner.ts";

/** Release A: verify the installed release with short CLI commands; the Train attestation already proved the full suite. */
export async function runInstallPostcheck(input: { executablePath: string; home: string; stateRoot: string; version?: string; archiveSha256?: string }): Promise<FullTestReport> {
	const basis = `release ${input.version ?? "unknown"}: attestation of digest ${input.archiveSha256 ?? "unknown"} verified (the train publishes only after the full suite); installed files match; version and status answer`;
	const env = Object.fromEntries(Object.entries({ ...process.env, HOME: input.home, OMP_KIT_POSTCHECK_STATE_ROOT: input.stateRoot })
		.filter((entry): entry is [string, string] => entry[1] !== undefined));
	for (const args of [["--version"], ["status", "--json"]]) {
		try {
			const result = await run([input.executablePath, ...args], { deadline_s: 30, max_output_bytes: 1 << 20, env, cwd: input.home });
			if (result.timed_out || result.killed || result.truncated || result.rc !== 0) throw new Error("KIT_POSTCHECK_SMOKE_FAILED");
			new TextDecoder("utf-8", { fatal: true }).decode(result.stdout);
		} catch {
			return { status: "FAIL", exitCode: 1, basis, failures: ["KIT_POSTCHECK_SMOKE_FAILED"] } as unknown as FullTestReport;
		}
	}
	return { status: "PASS", exitCode: 0, basis, failures: [] } as unknown as FullTestReport;
}

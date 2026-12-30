/**
 * Split from role-fallback.test.ts so the file stays inside the 90 s file budget:
 * a usage-limit refusal falls back to the next listed model, and the shipped
 * role defaults fall back on provider refusals without explicit model flags.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

/** FAKE_UNAVAILABLE lists models whose role exits 1 with omp's --mode json terminal provider-unavailable error (not a transient 5xx); FAKE_LIMITED lists models that exit 1 with a usage-limit terminal error. Every other model runs the harness's fake role. */
function installModelShim(h: Harness): void {
	const omp = join(h.bin, "omp");
	renameSync(omp, join(h.bin, "omp.base"));
	writeFileSync(omp, `#!/bin/sh
if [ "$1" = "usage" ]; then exec "${h.bin}/omp.base" "$@"; fi
model=""; prev=""
for a in "$@"; do
if [ "$prev" = "--model" ]; then model="$a"; fi
prev="$a"
done
for m in \${FAKE_UNAVAILABLE:-}; do
	if [ "$m" = "$model" ]; then
		echo "omp $*" >> "${h.logPath("omp")}"
		echo '{"type":"message_update","text":"working"}'
		echo '{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"provider temporarily unavailable"}}'
		exit 1
	fi
done
for m in \${FAKE_LIMITED:-}; do
	if [ "$m" = "$model" ]; then
		echo "omp $*" >> "${h.logPath("omp")}"
		echo '{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"429 usage_limit_reached"}}'
		exit 1
	fi
done
exec "${h.bin}/omp.base" "$@"
`);
	chmodSync(omp, 0o755);
}

async function runPipeline(h: Harness, bead: string, flags: Record<string, string | true>, extraEnv: Record<string, string>): Promise<{ code: number; data: Record<string, unknown> }> {
	const merged: Record<string, string> = { ...h.env, ...extraEnv };
	const saved = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(merged)) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	try {
		const out = await mod.pipelineCommand(h.request("run", {
			"--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan", ...flags,
		}));
		return { code: out.code, data: out.data as Record<string, unknown> };
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

/** The models a role's label ran on, in call order, read from the omp call log. */
function modelsRunBy(h: Harness, bead: string, role: string): string[] {
	const label = `TestSeat-${role}-${bead}`;
	return h.calls("omp")
		.filter((line) => line.includes(`--agent-name ${label}`))
		.map((line) => /--model (\S+)/.exec(line)?.[1] ?? "");
}

test("a usage-limit refusal falls back to the next listed model and proceeds", async () => {
	const h = await makeHarness();
	installModelShim(h);
	h.mkBead("kit-fb5");
	const out = await runPipeline(h, "kit-fb5", { "--builder-model": "test-prov/b", "--reviewer-model": "test-prov/r1,test-prov/r2" }, { FAKE_LIMITED: "test-prov/r1" });
	expect(out.data["state"]).toBe("CLOSED");
	expect(modelsRunBy(h, "kit-fb5", "reviewer")).toEqual(["test-prov/r1", "test-prov/r2"]);
}, fixtureDeadlineS(120) * 1000);

test("the shipped role defaults fall back on provider refusals and the run closes without model flags", async () => {
	const h = await makeHarness();
	installModelShim(h);
	h.mkBead("kit-fb-default");
	const out = await runPipeline(h, "kit-fb-default", {}, {
		PIPELINE_MODEL: "",
		PIPELINE_BUILDER_MODEL: "",
		PIPELINE_REVIEWER_MODEL: "",
		PIPELINE_VERIFIER_MODEL: "",
		OMP_PROFILES_DIR: join(h.dir, "missing-profiles"),
		PIPELINE_MODEL_LABS: resolve(import.meta.dir, "../../config/model-labs.toml"),
		FAKE_LIMITED: "openai-codex/gpt-6.2-sol:high openai-codex/gpt-6-luna:high",
	});
	expect(out.data["state"], JSON.stringify(out.data)).toBe("CLOSED");
	const builderRuns = modelsRunBy(h, "kit-fb-default", "builder");
	expect(builderRuns[0]).toBe("openai-codex/gpt-6.2-sol:high");
	expect(builderRuns.at(-1)).toBe("muse-code/muse-spark-1.3-contributor:xhigh");
	expect(modelsRunBy(h, "kit-fb-default", "reviewer")).toEqual(["openscale/deepseek/deepseek-v4.1-flash"]);
}, fixtureDeadlineS(180) * 1000);

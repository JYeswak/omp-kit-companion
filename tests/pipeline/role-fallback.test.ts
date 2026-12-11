/**
 * A role whose model provider is unavailable is respawned once on the next
 * model of its ordered list; a role that ran and returned a verdict, or hit a
 * usage limit, never falls back.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

/** FAKE_UNAVAILABLE lists models whose role exits 1 with omp's --mode json terminal 503 error; FAKE_LIMITED lists models that exit 1 with a usage-limit terminal error. Every other model runs the harness's fake role. */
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
		echo '{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"503 Service temporarily unavailable"}}'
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

function events(h: Harness, bead: string): string[] {
	const ledger = JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineExports.PipelineLedger;
	return ledger.events;
}

test("a reviewer whose first model is provider-unavailable is respawned on the second and the run closes", async () => {
	const h = await makeHarness();
	installModelShim(h);
	h.mkBead("kit-fb1");
	const out = await runPipeline(h, "kit-fb1", { "--builder-model": "test-prov/b", "--reviewer-model": "test-prov/r1,test-prov/r2" }, { FAKE_UNAVAILABLE: "test-prov/r1" });
	expect(out.data["state"]).toBe("CLOSED");
	expect(modelsRunBy(h, "kit-fb1", "reviewer")).toEqual(["test-prov/r1", "test-prov/r2"]);
	const named = events(h, "kit-fb1").filter((line) => line.includes("test-prov/r1") && line.includes("test-prov/r2"));
	expect(named.length).toBe(1);
}, fixtureDeadlineS(120) * 1000);

test("a builder whose first model is provider-unavailable is respawned on the second", async () => {
	const h = await makeHarness();
	installModelShim(h);
	h.mkBead("kit-fb2");
	const out = await runPipeline(h, "kit-fb2", { "--builder-model": "test-prov/b1,test-prov/b2" }, { FAKE_UNAVAILABLE: "test-prov/b1" });
	expect(out.data["state"]).toBe("CLOSED");
	expect(modelsRunBy(h, "kit-fb2", "builder")).toEqual(["test-prov/b1", "test-prov/b2"]);
}, fixtureDeadlineS(120) * 1000);

test("a reviewer that returns REWORK is not respawned on another model", async () => {
	const h = await makeHarness();
	installModelShim(h);
	h.mkBead("kit-fb3");
	const out = await runPipeline(h, "kit-fb3", { "--builder-model": "test-prov/b", "--reviewer-model": "test-prov/r1,test-prov/r2" }, { OMP_REVIEWER_VERDICT: "REWORK" });
	expect(out.data["state"]).toBe("BLOCKED:rework-exhausted");
	const ran = modelsRunBy(h, "kit-fb3", "reviewer");
	expect(ran.length).toBeGreaterThan(0);
	expect(ran).not.toContain("test-prov/r2");
}, fixtureDeadlineS(120) * 1000);

test("a fallback equal to the builder's model is skipped and the role ends BLOCKED:ROLE_FAILED", async () => {
	const h = await makeHarness();
	installModelShim(h);
	h.mkBead("kit-fb4");
	const out = await runPipeline(h, "kit-fb4", { "--builder-model": "test-prov/b", "--reviewer-model": "test-prov/r1,test-prov/b", "--require-distinct-review-model": true }, { FAKE_UNAVAILABLE: "test-prov/r1" });
	expect(out.data["state"]).toBe("BLOCKED:ROLE_FAILED");
	expect(modelsRunBy(h, "kit-fb4", "reviewer")).toEqual(["test-prov/r1"]);
	expect(events(h, "kit-fb4").some((line) => line.includes("skipped") && line.includes("builder's model"))).toBe(true);
}, fixtureDeadlineS(120) * 1000);

test("a usage-limit refusal parks the bead and never falls back to the next model", async () => {
	const h = await makeHarness();
	installModelShim(h);
	h.mkBead("kit-fb5");
	const out = await runPipeline(h, "kit-fb5", { "--builder-model": "test-prov/b", "--reviewer-model": "test-prov/r1,test-prov/r2" }, { FAKE_LIMITED: "test-prov/r1" });
	expect(out.data["state"]).toBe("PARKED:provider-refusal");
	expect(modelsRunBy(h, "kit-fb5", "reviewer")).toEqual(["test-prov/r1"]);
}, fixtureDeadlineS(120) * 1000);

test("a provider-unavailable role with no further model ends BLOCKED:ROLE_FAILED as before", async () => {
	const h = await makeHarness();
	installModelShim(h);
	h.mkBead("kit-fb6");
	const out = await runPipeline(h, "kit-fb6", { "--builder-model": "test-prov/b", "--reviewer-model": "test-prov/r1" }, { FAKE_UNAVAILABLE: "test-prov/r1" });
	expect(out.data["state"]).toBe("BLOCKED:ROLE_FAILED");
}, fixtureDeadlineS(120) * 1000);

test("a builder's lab change prevents spawning a now-same-lab reviewer", async () => {
	const h = await makeHarness();
	installModelShim(h);
	const id = "kit-fb-lab";
	h.mkBead(id);
	const out = await runPipeline(h, id, {
		"--builder-model": "anthropic/primary,muse-code/build",
		"--reviewer-model": "muse-code/review,anthropic/review",
		"--require-distinct-review-lab": true,
	}, { FAKE_UNAVAILABLE: "anthropic/primary", PIPELINE_MODEL_LABS: resolve(import.meta.dir, "../../config/model-labs.toml") });
	expect(out.data["state"]).toBe("CLOSED");
	expect(modelsRunBy(h, id, "builder")).toEqual(["anthropic/primary", "muse-code/build"]);
	expect(modelsRunBy(h, id, "reviewer")).toEqual(["anthropic/review"]);
}, fixtureDeadlineS(120) * 1000);

test("an unavailable reviewer cannot fall back to an unknown lab or the builder's lab", async () => {
	const h = await makeHarness();
	installModelShim(h);
	const id = "kit-fb-lab-unavailable";
	h.mkBead(id);
	const out = await runPipeline(h, id, {
		"--builder-model": "anthropic/build",
		"--reviewer-model": "muse-code/review,unknown/review,anthropic/review",
		"--require-distinct-review-lab": true,
	}, { FAKE_UNAVAILABLE: "muse-code/review", PIPELINE_MODEL_LABS: resolve(import.meta.dir, "../../config/model-labs.toml") });
	expect(out.data["state"]).toBe("BLOCKED:ROLE_FAILED");
	expect(modelsRunBy(h, id, "reviewer")).toEqual(["muse-code/review"]);
}, fixtureDeadlineS(120) * 1000);

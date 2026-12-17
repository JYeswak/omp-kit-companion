/**
 * PIPEMODEL1 (ompkit-ddzug): a failed role leaves its argv and stderr tail in the ledger, a park
 * names the failed model and its --<role>-model flag, and a parked run posts to its configured
 * Board channel without a flag.
 */
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { makeHarness, type Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

async function runPipeline(h: Harness, bead: string, flags: Record<string, string | true>, extraEnv: Record<string, string>): Promise<{ code: number; data: Record<string, unknown> }> {
	const merged: Record<string, string> = { ...h.env, ...extraEnv };
	const saved = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(merged)) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	try {
		const out = await mod.pipelineCommand(h.request("run", {
			"--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, ...flags,
		}));
		return { code: out.code, data: out.data as Record<string, unknown> };
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

function ledgerOf(h: Harness, bead: string): PipelineExports.PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineExports.PipelineLedger;
}

test("a role that fails records its argv and stderr tail in the ledger and names the model flag", async () => {
	const h = await makeHarness();
	const omp = join(h.bin, "omp");
	renameSync(omp, join(h.bin, "omp.base"));
	writeFileSync(omp, `#!/bin/sh
if [ "$1" = "usage" ]; then exec "${join(h.bin, "omp.base")}" "$@"; fi
echo "diagnostic boom: stderr from the role" >&2
exit 1
`, { mode: 0o755 });
	chmodSync(omp, 0o755);
	h.mkBead("kit-rd1");
	const out = await runPipeline(h, "kit-rd1", { "--builder-model": "test-prov/fail" }, {});
	expect(out.data["state"]).toBe("BLOCKED:ROLE_FAILED");
	const builder = ledgerOf(h, "kit-rd1").roles.builder;
	expect(Array.isArray(builder.argv)).toBe(true);
	expect(builder.argv?.length).toBeGreaterThan(0);
	expect(builder.argv).toContain("--model");
	expect(builder.argv).toContain("test-prov/fail");
	expect(builder.stderrTail).toContain("diagnostic boom");
	expect(String(out.data["detail"])).toContain("--builder-model");
	expect(String(out.data["detail"])).toContain("test-prov/fail");
}, fixtureDeadlineS(120) * 1000);

test("a provider refusal parks naming the failed model and its flag", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rd2");
	const out = await runPipeline(h, "kit-rd2", { "--builder-model": "nonexistent/model" }, { OMP_REFUSE: "1" });
	expect(out.data["state"]).toBe("PARKED:provider-refusal");
	expect(String(out.data["detail"])).toContain("--builder-model");
	expect(String(out.data["detail"])).toContain("nonexistent/model");
}, fixtureDeadlineS(120) * 1000);

test("a parked run posts the blocker to its configured Board channel without a flag", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rd3");
	const out = await runPipeline(h, "kit-rd3", { "--builder-model": "nonexistent/model" }, { OMP_REFUSE: "1" });
	expect(out.data["state"]).toBe("PARKED:provider-refusal");
	const posts = h.calls("vb").filter((line) => line.startsWith("vb post "));
	expect(posts.length).toBe(1);
	expect(posts[0]).toContain("testchan");
	expect(posts[0]).toContain("pipeline-blocker");
}, fixtureDeadlineS(120) * 1000);

test("a budget park names the max-token flag and environment variable that raise it", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rd4");
	const out = await runPipeline(h, "kit-rd4", {}, { PIPELINE_BUILDER_MAX_TOKENS: "500", OMP_ROLE_TOKENS: "2000" });
	expect(out.data["state"]).toBe("PARKED:budget-exhausted");
	const detail = String(out.data["detail"]);
	expect(detail).toContain("--builder-max-tokens");
	expect(detail).toContain("PIPELINE_BUILDER_MAX_TOKENS");
}, fixtureDeadlineS(120) * 1000);

test("a park without a Board channel names the channel flag and env var", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rd5");
	const out = await runPipeline(h, "kit-rd5", { "--builder-model": "nonexistent/model" }, { OMP_REFUSE: "1", PIPELINE_BOARD_CHANNEL: "" });
	expect(out.data["state"]).toBe("PARKED:provider-refusal");
	const detail = String(out.data["detail"]);
	expect(detail).toContain("--board-channel");
	expect(detail).toContain("PIPELINE_BOARD_CHANNEL");
	expect(h.calls("vb").filter((line) => line.startsWith("vb post "))).toEqual([]);
}, fixtureDeadlineS(120) * 1000);

/**
 * A role that wrote a valid result before its deadline but had not exited is accepted; a role that hangs without a
 * result still ends BLOCKED:ROLE_TIMEOUT.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

/** FAKE_LINGER lists models whose role runs the harness's fake role (which writes its result) and then sleeps past the deadline; FAKE_HANG lists models that sleep without doing any work. Every other model runs the fake role normally. */
function installLingerShim(h: Harness): void {
	const omp = join(h.bin, "omp");
	renameSync(omp, join(h.bin, "omp.base"));
	writeFileSync(omp, `#!/bin/sh
if [ "$1" = "usage" ]; then exec "${h.bin}/omp.base" "$@"; fi
model=""; prev=""
for a in "$@"; do
if [ "$prev" = "--model" ]; then model="$a"; fi
prev="$a"
done
for m in \${FAKE_LINGER:-}; do
	if [ "$m" = "$model" ]; then
		"${h.bin}/omp.base" "$@"
		sleep 30
		exit 0
	fi
done
for m in \${FAKE_HANG:-}; do
	if [ "$m" = "$model" ]; then
		sleep 30
		exit 0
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

function events(h: Harness, bead: string): string[] {
	const ledger = JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineExports.PipelineLedger;
	return ledger.events;
}

test("a reviewer that wrote a valid result and then lingered past its deadline is accepted and the run closes", async () => {
	const h = await makeHarness();
	installLingerShim(h);
	h.mkBead("kit-late1");
	const out = await runPipeline(h, "kit-late1", { "--builder-model": "test-prov/b", "--reviewer-model": "test-prov/slow" }, { FAKE_LINGER: "test-prov/slow", PIPELINE_REVIEWER_TIMEOUT_S: "5" });
	expect(out.data["state"]).toBe("CLOSED");
	const late = events(h, "kit-late1").filter((line) => line.includes("wrote its result but did not exit within 5s"));
	expect(late.length).toBe(1);
}, fixtureDeadlineS(120) * 1000);

test("the lingering reviewer's killed child exits non-zero and that is not a ROLE_FAILED", async () => {
	const h = await makeHarness();
	installLingerShim(h);
	h.mkBead("kit-late2");
	const out = await runPipeline(h, "kit-late2", { "--builder-model": "test-prov/b", "--reviewer-model": "test-prov/slow" }, { FAKE_LINGER: "test-prov/slow", PIPELINE_REVIEWER_TIMEOUT_S: "5" });
	// The shim is stopped by the deadline, so its exit status is the kill's, never 0; the run must not end ROLE_FAILED.
	expect(out.data["state"]).not.toBe("BLOCKED:ROLE_FAILED");
	expect(out.data["state"]).toBe("CLOSED");
	expect(events(h, "kit-late2").some((line) => line.includes("ROLE_FAILED") || line.includes("exited "))).toBe(false);
}, fixtureDeadlineS(120) * 1000);

test("a reviewer that hangs without writing a result still ends BLOCKED:ROLE_TIMEOUT", async () => {
	const h = await makeHarness();
	installLingerShim(h);
	h.mkBead("kit-late3");
	const out = await runPipeline(h, "kit-late3", { "--builder-model": "test-prov/b", "--reviewer-model": "test-prov/hang" }, { FAKE_HANG: "test-prov/hang", PIPELINE_REVIEWER_TIMEOUT_S: "5" });
	expect(out.data["state"]).toBe("BLOCKED:ROLE_TIMEOUT");
}, fixtureDeadlineS(120) * 1000);

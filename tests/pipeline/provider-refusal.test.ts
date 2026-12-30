/**
 * A role that wrote a valid result file is judged by that file, however many
 * limit strings its output mentions; a limit error with no result file parks
 * the bead.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import { makeHarness, type Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

/** FAKE_MODE=noisy: the role works and writes its result, but its output mentions limit strings. limit: a non-zero exit with the limit error on stderr and no result. jsonlimit: the same exit with the words only inside a JSON event line. jsonrefuse: omp --mode json terminal refusal (assistant message_end stopReason error carrying the limit) and exit 1. jsonnoisy: a valid result plus a JSON narrative event naming the limit strings. jsonother: JSON narrative naming them, then a terminal non-limit error and exit 1. */
function installLimitShim(h: Harness): void {
	const omp = join(h.bin, "omp");
	renameSync(omp, join(h.bin, "omp.base"));
	writeFileSync(omp, `#!/bin/sh
if [ "$1" = "usage" ]; then exec "${h.bin}/omp.base" "$@"; fi
case "\${FAKE_MODE:-}" in
noisy)
	"${h.bin}/omp.base" "$@"; rc=$?
	echo "I fixed the usage_limit_reached handling"
	echo "rate_limit_exceeded appears in the tests" >&2
	echo '{"type":"message_update","text":"provider_refused"}'
	exit $rc;;
limit) echo "Error: usage_limit_reached" >&2; exit 1;;
jsonlimit) echo '{"type":"message_update","text":"usage_limit_reached"}'; exit 1;;
jsonrefuse)
	echo '{"type":"message_update","text":"I am fixing usage_limit_reached handling"}'
	echo '{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"429 usage_limit_reached: try again later"}}'
	exit 1;;
jsonnoisy)
	"${h.bin}/omp.base" "$@"; rc=$?
	echo '{"type":"message_end","message":{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"handled usage_limit_reached and rate_limit_exceeded"}]}}'
	exit $rc;;
jsonother)
	echo '{"type":"message_update","text":"I am fixing usage_limit_reached handling"}'
	echo '{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"error: build step failed with a work error"}}'
	exit 1;;
esac
exec "${h.bin}/omp.base" "$@"
`);
	chmodSync(omp, 0o755);
}

async function runPipeline(h: Harness, bead: string, extraEnv: Record<string, string>): Promise<{ code: number; data: Record<string, unknown> }> {
	const merged: Record<string, string> = { ...h.env, ...extraEnv };
	const saved = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(merged)) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	try {
		const out = await mod.pipelineCommand(h.request("run", {
			"--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan",
		}));
		return { code: out.code, data: out.data as Record<string, unknown> };
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

test("a builder that wrote a valid DONE result proceeds although its output mentions limit strings", async () => {
	const h = await makeHarness();
	installLimitShim(h);
	h.mkBead("kit-pfp1");
	const out = await runPipeline(h, "kit-pfp1", { FAKE_MODE: "noisy" });
	expect(out.data["state"]).toBe("CLOSED");
	expect(h.calls("omp").filter((line) => line.includes("--agent-name TestSeat-reviewer-kit-pfp1")).length).toBeGreaterThan(0);
}, fixtureDeadlineS(120) * 1000);

test("a builder that exits non-zero with a limit error and no result file is parked", async () => {
	const h = await makeHarness();
	installLimitShim(h);
	h.mkBead("kit-pfp2");
	const out = await runPipeline(h, "kit-pfp2", { FAKE_MODE: "limit" });
	expect(out.data["state"]).toBe("PARKED:provider-refusal");
}, fixtureDeadlineS(60) * 1000);

test("a result file left by an earlier attempt does not excuse a limit error", async () => {
	const h = await makeHarness();
	installLimitShim(h);
	h.mkBead("kit-pfp3");
	writeFileSync(join(h.resultDir, "kit-pfp3.builder.result.json"), JSON.stringify({ v: 1, bead: "kit-pfp3", role: "builder", agent: "TestSeat-builder-kit-pfp3", verdict: "DONE" }));
	const out = await runPipeline(h, "kit-pfp3", { FAKE_MODE: "limit" });
	expect(out.data["state"]).toBe("PARKED:provider-refusal");
}, fixtureDeadlineS(60) * 1000);

test("limit words inside the role's JSON event stream are not a provider refusal", async () => {
	const h = await makeHarness();
	installLimitShim(h);
	h.mkBead("kit-pfp4");
	const out = await runPipeline(h, "kit-pfp4", { FAKE_MODE: "jsonlimit" });
	expect(String(out.data["state"])).toMatch(/^BLOCKED:/);
	expect(out.data["state"]).not.toBe("PARKED:provider-refusal");
}, fixtureDeadlineS(60) * 1000);

test("a --mode json terminal refusal event with exit 1 and no result file parks the bead", async () => {
	const h = await makeHarness();
	installLimitShim(h);
	h.mkBead("kit-pfp5");
	const out = await runPipeline(h, "kit-pfp5", { FAKE_MODE: "jsonrefuse" });
	expect(out.data["state"]).toBe("PARKED:provider-refusal");
}, fixtureDeadlineS(60) * 1000);

test("a JSON narrative naming a limit beside a valid DONE result is not parked", async () => {
	const h = await makeHarness();
	installLimitShim(h);
	h.mkBead("kit-pfp6");
	const out = await runPipeline(h, "kit-pfp6", { FAKE_MODE: "jsonnoisy" });
	expect(out.data["state"]).toBe("CLOSED");
}, fixtureDeadlineS(120) * 1000);

test("a JSON narrative naming a limit before a terminal non-limit error is not parked", async () => {
	const h = await makeHarness();
	installLimitShim(h);
	h.mkBead("kit-pfp7");
	const out = await runPipeline(h, "kit-pfp7", { FAKE_MODE: "jsonother" });
	expect(String(out.data["state"])).toMatch(/^BLOCKED:/);
	expect(out.data["state"]).not.toBe("PARKED:provider-refusal");
}, fixtureDeadlineS(60) * 1000);

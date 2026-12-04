/**
 * The driver states each role's identity (agent label, model, attempt, parent
 * SHA, role, bead) as literal values in the prompt and pre-fills the result
 * template with them, so a builder never copies a stale label from bead
 * comments; a result file that still names a different agent is refused.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import { makeHarness, type Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

/** Keeps a copy of every role prompt by agent label; PIPELINE_TEST_FORGE=<name> makes the builder's result file name that agent instead (a label quoted from bead comments). */
function installWrapper(h: Harness): void {
	const omp = join(h.bin, "omp");
	renameSync(omp, join(h.bin, "omp.base"));
	writeFileSync(omp, `#!/bin/sh
label=""; prompt=""; prev=""
for a in "$@"; do
	case "$a" in @*) prompt="\${a#@}";; esac
	if [ "$prev" = "--agent-name" ]; then label="$a"; fi
	prev="$a"
done
if [ -n "$prompt" ] && [ -f "$prompt" ]; then cp "$prompt" "${h.dir}/prompt-$label.md"; fi
"${h.bin}/omp.base" "$@"; rc=$?
case "$label" in *-builder-*)
	if [ -n "\${PIPELINE_TEST_FORGE:-}" ]; then
		rf=$(grep -o '"resultFile":"[^"]*"' "$prompt" | head -1 | cut -d'"' -f4)
		python3 -c 'import json,sys; p=sys.argv[1]; d=json.load(open(p)); d["agent"]=sys.argv[2]; json.dump(d, open(p, "w"))' "$rf" "$PIPELINE_TEST_FORGE"
	fi;;
esac
exit $rc
`);
	chmodSync(omp, 0o755);
}

async function runPipeline(h: Harness, bead: string, extraEnv: Record<string, string> = {}): Promise<Record<string, unknown>> {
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
		return out.data as Record<string, unknown>;
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

test("every role prompt carries its exact identity as literal values and a pre-filled result template", async () => {
	const h = await makeHarness();
	installWrapper(h);
	h.mkBead("ompkit-id1");
	const data = await runPipeline(h, "ompkit-id1");
	expect(data["state"]).toBe("CLOSED");
	for (const role of ["builder", "reviewer", "verifier"] as const) {
		const text = readFileSync(join(h.dir, `prompt-TestSeat-${role}-ompkit-id1.md`), "utf8");
		const template = text.slice(text.indexOf("Write exactly one JSON result file"));
		expect(text).toContain(`agent "TestSeat-${role}-ompkit-id1"`);
		expect(text).toContain('model "test-prov/test-model"');
		expect(template).toContain(`"bead":"ompkit-id1","agent":"TestSeat-${role}-ompkit-id1","model":"test-prov/test-model","attempt":1,"parentSha":"${h.parent}","role":"${role}"`);
		expect(template).not.toContain("<your label>");
		expect(template).not.toContain("<your model>");
	}
}, fixtureDeadlineS(120) * 1000);

test("a rework builder is told its own label and attempt, never the first builder's", async () => {
	const h = await makeHarness();
	installWrapper(h);
	h.mkBead("ompkit-id2");
	const data = await runPipeline(h, "ompkit-id2", { OMP_BAD_FIRST: "trailer" });
	expect(data["state"]).toBe("CLOSED");
	const text = readFileSync(join(h.dir, "prompt-TestSeat-builder-ompkit-id2-r1.md"), "utf8");
	expect(text).toContain('"agent":"TestSeat-builder-ompkit-id2-r1"');
	expect(text).toContain('"attempt":2');
	expect(text).not.toContain('"agent":"TestSeat-builder-ompkit-id2"');
}, fixtureDeadlineS(120) * 1000);

test("a result file naming a different agent than the driver's label is still refused", async () => {
	const h = await makeHarness();
	installWrapper(h);
	h.mkBead("ompkit-id3");
	const data = await runPipeline(h, "ompkit-id3", { PIPELINE_TEST_FORGE: "PipeSonnetBuilder" });
	expect(data["state"]).toBe("BLOCKED:BUILDER_LABEL_MISMATCH");
	expect(String(data["detail"])).toContain("PipeSonnetBuilder");
}, fixtureDeadlineS(60) * 1000);

test("the role prompt builder pre-fills the template only when given an identity", () => {
	const identity = { bead: "ompkit-x", agent: "Seat-builder-ompkit-x", model: "p/m", attempt: 3, parentSha: "abc1234" };
	const prompt = mod.buildRolePrompt("builder", "<PACKET_JSON>", identity);
	expect(prompt).toContain('"agent":"Seat-builder-ompkit-x","model":"p/m","attempt":3,"parentSha":"abc1234"');
	expect(prompt).not.toContain("<your label>");
}, fixtureDeadlineS(10) * 1000);

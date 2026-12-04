/**
 * A pipeline-built commit must pass the land's notes gate: the builder packet
 * states the trailer and fragment path, and the driver sends a malformed
 * candidate (not one commit, no `Bead:` trailer, shipped paths without the
 * bead's fragment) back to the builder as rework before any reviewer spawns.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness, type Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

/** Keeps a copy of every role prompt (the packet is the builder's whole world), named by agent label. */
function installPromptCopy(h: Harness): void {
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
exec "${h.bin}/omp.base" "$@"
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

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

function roleCalls(h: Harness, role: "builder" | "reviewer"): number {
	return h.calls("omp").filter((line) => new RegExp(`--agent-name \\S*-${role}-`).test(line)).length;
}

test("a candidate without the Bead trailer goes back to the builder before any reviewer spawn", async () => {
	const h = await makeHarness();
	h.mkBead("kit-fmt1");
	const data = await runPipeline(h, "kit-fmt1", { OMP_BAD_FIRST: "trailer" });
	expect(data["state"]).toBe("CLOSED");
	expect(roleCalls(h, "builder")).toBe(2);
	expect(roleCalls(h, "reviewer")).toBe(1);
	const events = ledgerOf(h, "kit-fmt1").events;
	expect(events.some((line) => line.includes("commit format refused before review") && line.includes('trailer line "Bead: kit-fmt1"'))).toBe(true);
	// The reviewer is spawned only after the rework builder.
	const calls = h.calls("omp");
	expect(calls.findIndex((line) => line.includes("-reviewer-"))).toBeGreaterThan(calls.findIndex((line) => line.includes("-builder-kit-fmt1-r1")));
}, fixtureDeadlineS(120) * 1000);

test("a candidate that is two commits on the parent goes back to the builder before any reviewer spawn", async () => {
	const h = await makeHarness();
	h.mkBead("kit-fmt2");
	const data = await runPipeline(h, "kit-fmt2", { OMP_BAD_FIRST: "twocommits" });
	expect(data["state"]).toBe("CLOSED");
	expect(roleCalls(h, "builder")).toBe(2);
	expect(roleCalls(h, "reviewer")).toBe(1);
	expect(ledgerOf(h, "kit-fmt2").events.some((line) => line.includes("2 commits on the parent, not exactly one"))).toBe(true);
}, fixtureDeadlineS(120) * 1000);

test("shipped paths without the bead's fragment never reach a reviewer and exhaust the rework cap", async () => {
	const h = await makeHarness();
	h.mkBead("kit-fmt3", { paths: "src/feat.txt" });
	const data = await runPipeline(h, "kit-fmt3");
	expect(data["state"]).toBe("BLOCKED:rework-exhausted");
	expect(roleCalls(h, "reviewer")).toBe(0);
	expect(roleCalls(h, "builder")).toBe(3);
	expect(ledgerOf(h, "kit-fmt3").events.some((line) => line.includes("changelog.d/kit-fmt3.md is missing from the commit"))).toBe(true);
}, fixtureDeadlineS(180) * 1000);

test("a well-formed candidate with its fragment goes straight to review, and the packet names the trailer and fragment path", async () => {
	const h = await makeHarness();
	installPromptCopy(h);
	h.mkBead("ompkit-fmt4", { paths: "src/feat.txt changelog.d/fmt4.md" });
	const data = await runPipeline(h, "ompkit-fmt4");
	expect(data["state"]).toBe("CLOSED");
	expect(roleCalls(h, "builder")).toBe(1);
	expect(roleCalls(h, "reviewer")).toBe(1);
	const prompt = join(h.dir, "prompt-TestSeat-builder-ompkit-fmt4.md");
	expect(existsSync(prompt)).toBe(true);
	const text = readFileSync(prompt, "utf8");
	expect(text).toContain("Bead: ompkit-fmt4");
	expect(text).toContain("changelog.d/fmt4.md");
	expect(text).toContain("exactly one commit");
}, fixtureDeadlineS(120) * 1000);

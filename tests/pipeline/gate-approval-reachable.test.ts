/**
 * SECONDREV1 (ompkit-dnyuw): a HIGH-risk land is reachable only when the
 * operator supplies the second reviewer explicitly (PIPELINE_SECOND_REVIEWER or
 * `pipeline run --second-reviewer LABEL`); without it the run refuses
 * BLOCKED:second-review-required naming the flag, the HIGH-risk paths and three
 * fresh candidate labels.
 *
 * Runner:
 *
 *   bun test ./tests/pipeline/gate-approval-reachable.test.ts
 *
 * TEST SEAM: the module under test is loaded through PIPELINE_MODULE, so the
 * planted control points at the parent commit's bead-pipeline.ts (which has no
 * explicit second-reviewer input and no refusal).
 */
import { expect, test, describe } from "bun:test";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as typeof PipelineExports;

async function highHarness(bead: string): Promise<Harness> {
	const toml = readFileSync(fileURLToPath(new URL("../../config/high-risk-paths.toml", import.meta.url)), "utf8");
	const h = await makeHarness({ files: { "config/high-risk-paths.toml": toml } });
	h.mkBead(bead, { paths: `scripts/fresh-gate.sh work.txt src/work.txt tests/work.test.txt changelog.d/${bead.split("-").at(-1)}.md` });
	return h;
}

async function runPipeline(h: Harness, bead: string, flags: Record<string, string | true> = {}, extraEnv: Record<string, string> = {}): Promise<{ code: number; data: Record<string, unknown> }> {
	const saved = new Map<string, string | undefined>();
	const ambient = Object.fromEntries(["PIPELINE_OMP", "PIPELINE_KIT", "PIPELINE_BR", "PIPELINE_VB", "PIPELINE_OVNFS", "PIPELINE_GIT", "OMP_KIT_BOARD_CLI"].map((key) => [key, ""]));
	for (const [key, value] of Object.entries({ ...h.env, ...ambient, ...extraEnv })) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	try {
		const merged: Record<string, string | true> = { "--bead": bead, "--result-dir": h.resultDir, "--board-channel": "testchan", "--repo": h.repo, "--parent": h.parent, ...flags };
		const out = await mod.pipelineCommand(h.request("run", merged));
		return { code: out.code, data: out.data as Record<string, unknown> };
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

function approvalOf(chained: string): Record<string, unknown> {
	const doc = JSON.parse(chained) as { secondReview: { approval?: Record<string, unknown> } };
	const approval = doc.secondReview.approval;
	if (approval === undefined) throw new Error("expected a recorded second approval");
	return approval;
}

function secondReviewerRuns(h: Harness): number {
	return h.calls("omp").filter((line) => line.includes("--agent-name") && line.includes("-second-reviewer-")).length;
}

function installCandidateLand(h: Harness): void {
	const real = join(h.bin, "omp-kit");
	const base = join(h.bin, "omp-kit.base");
	renameSync(real, base);
	writeFileSync(
		real,
		`#!/bin/sh
if [ "$1" = "land" ] && [ "$2" = "--exact-parent" ]; then printf '{"data":{"pushed_sha":"%s","candidate_sha":"%s"}}' "$3" "$3"; exit 0; fi
exec "${base}" "$@"
`,
	);
	chmodSync(real, 0o755);
}

describe("second reviewer reachable from explicit input", () => {
	test("control: --second-reviewer LABEL is recorded in ledger.secondReview and the HIGH-risk land proceeds", async () => {
		const bead = "kit-sr-reach-flag";
		const h = await highHarness(bead);
		installCandidateLand(h);
		const label = "TestSeat-second-reviewer-explicit-flag";
		const out = await runPipeline(h, bead, { "--second-reviewer": label });
		expect(out.data["state"], JSON.stringify(out.data)).toBe("CLOSED");
		const ledger = ledgerOf(h, bead);
		expect(ledger.secondReviewProvider).toBe(`reviewer:${label}`);
		expect(ledger.secondReview).toContain(label);
		expect(approvalOf(ledger.secondReview ?? "")["by"]).toBe(label);
		expect(secondReviewerRuns(h)).toBe(1);
	}, fixtureDeadlineS(240) * 1000);

	test("control: PIPELINE_SECOND_REVIEWER supplies the same explicit label", async () => {
		const bead = "kit-sr-reach-env";
		const h = await highHarness(bead);
		installCandidateLand(h);
		const label = "TestSeat-second-reviewer-explicit-env";
		const out = await runPipeline(h, bead, {}, { PIPELINE_SECOND_REVIEWER: label });
		expect(out.data["state"], JSON.stringify(out.data)).toBe("CLOSED");
		const ledger = ledgerOf(h, bead);
		expect(ledger.secondReviewProvider).toBe(`reviewer:${label}`);
		expect(approvalOf(ledger.secondReview ?? "")["by"]).toBe(label);
		expect(secondReviewerRuns(h)).toBe(1);
	}, fixtureDeadlineS(240) * 1000);

	test("refusal: a HIGH-risk plan with no label refuses BLOCKED:second-review-required naming flag, paths and three candidates", async () => {
		const bead = "kit-sr-reach-none";
		const h = await highHarness(bead);
		const out = await runPipeline(h, bead);
		expect(out.data["state"], JSON.stringify(out.data)).toBe("BLOCKED:second-review-required");
		const detail = String(out.data["detail"] ?? "");
		expect(detail).toContain("--second-reviewer");
		expect(detail).toContain("PIPELINE_SECOND_REVIEWER");
		expect(detail).toContain("scripts/fresh-gate.sh");
		const after = detail.slice(detail.indexOf("fresh candidates:") + "fresh candidates:".length).trim();
		const candidates = after.split(",").map((value) => value.trim()).filter(Boolean);
		expect(candidates).toHaveLength(3);
		expect(new Set(candidates).size).toBe(3);
		for (const candidate of candidates) {
			expect(candidate).not.toBe("TestSeat");
			expect(candidate).not.toBe(`TestSeat-builder-${bead}`);
			expect(candidate).not.toBe(`TestSeat-reviewer-${bead}`);
		}
		expect(secondReviewerRuns(h)).toBe(0);
	}, fixtureDeadlineS(240) * 1000);

	test("planted: a supplied label equal to the seat is refused by acceptSecondReview's freshness rule before any spawn", async () => {
		const bead = "kit-sr-reach-seat";
		const h = await highHarness(bead);
		const out = await runPipeline(h, bead, { "--second-reviewer": "TestSeat" });
		expect(out.data["state"], JSON.stringify(out.data)).toBe("BLOCKED:SECOND_REVIEW_NOT_FRESH");
		expect(String(out.data["detail"] ?? "")).toContain("never the seat");
		expect(secondReviewerRuns(h)).toBe(0);
	}, fixtureDeadlineS(240) * 1000);
});

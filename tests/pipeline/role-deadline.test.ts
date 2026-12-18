/**
 * REVIEWDEADLINE1 (ompkit-7e8tn): the reviewer and verifier deadlines must size from the box replay
 * time the driver recorded, not only from a fixed share of the run budget, because a slow-test bead
 * otherwise ends BLOCKED:ROLE_TIMEOUT after a green build. The module under test is loaded through
 * PIPELINE_MODULE so the planted box can point this same test at the parent commit.
 */
import { expect, test } from "bun:test";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so the planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

type Evidence = PipelineLedger["evidence"][number];

function evidence(box: string, replayClass: "driver-replayed" | "agent-reported", durationMs?: number): Evidence {
	return {
		id: `ev-${box}-${String(durationMs ?? "none")}`,
		box,
		command: "true",
		rc: 0,
		outputSha256: "0".repeat(64),
		outcome: "pass",
		role: "driver",
		replayClass,
		...(durationMs === undefined ? {} : { durationMs }),
	} as Evidence;
}

function ledgerOf(rows: Evidence[]): PipelineLedger {
	return { evidence: rows } as unknown as PipelineLedger;
}

test("REVIEWDEADLINE1: no recorded replay keeps the fixed share", () => {
	expect(mod.roleTimeout("reviewer", 2400, {})).toBe(800);
	expect(mod.roleTimeout("reviewer", 90, {})).toBe(60);
	expect(mod.roleTimeout("verifier", 2400, {})).toBe(800);
});

test("REVIEWDEADLINE1: recorded box replays size the replayer deadline to 2N plus the margin", () => {
	// The measured slow-test bead: two boxes at about 253 s each -> N = 506 s -> 2N + 300 = 1312 s.
	expect(mod.roleTimeout("reviewer", 2400, {}, 506)).toBe(1312);
	expect(mod.roleTimeout("verifier", 2400, {}, 506)).toBe(1312);
	// Never above the run budget, and never below the fixed share.
	expect(mod.roleTimeout("reviewer", 2400, {}, 1500)).toBe(2400);
	expect(mod.roleTimeout("reviewer", 2400, {}, 10)).toBe(800);
});

test("REVIEWDEADLINE1: an explicit env override still wins and the builder is untouched", () => {
	expect(mod.roleTimeout("reviewer", 2400, { PIPELINE_REVIEWER_TIMEOUT_S: "400" }, 506)).toBe(400);
	expect(mod.roleTimeout("verifier", 2400, { PIPELINE_VERIFIER_TIMEOUT_S: "500" }, 506)).toBe(500);
	expect(mod.roleTimeout("builder", 2400, {}, 506)).toBe(2400);
});

test("REVIEWDEADLINE1: recordedReplaySeconds sums the latest driver pass per box and ignores the rest", () => {
	const first = ledgerOf([
		evidence("a", "driver-replayed", 253_000),
		evidence("b", "driver-replayed", 253_000),
		evidence("a", "agent-reported", 999_000),
	]);
	expect(mod.recordedReplaySeconds(first)).toBe(506);
	const second = ledgerOf([...first.evidence, evidence("a", "driver-replayed", 100_000)]);
	expect(mod.recordedReplaySeconds(second)).toBe(353);
	expect(mod.recordedReplaySeconds(ledgerOf([evidence("a", "driver-replayed")]))).toBe(0);
	expect(mod.recordedReplaySeconds(ledgerOf([evidence("a", "driver-replayed", 0)]))).toBe(0);
});

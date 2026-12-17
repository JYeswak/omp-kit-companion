/**
 * PIPELINEDEADLINE1 (ompkit-d3yv1): the default role budget must cover the slowest successful build measured
 * from the builder journals (1864 s), not the 600 s that killed 7 of 8 successful builders. The module under
 * test is loaded through PIPELINE_MODULE so the planted box can point this same test at the parent commit.
 */
import { expect, test } from "bun:test";
import type * as PipelineExports from "../../src/bead-pipeline.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so the planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

test("PIPELINEDEADLINE1: the default budget covers the measured slowest successful build", () => {
	expect(mod.DEFAULT_TIMEOUT_S).toBeGreaterThanOrEqual(1900);
	// roleTimeout gives the reviewer a third of the budget unless overridden; at the old default that was 200 s.
	expect(mod.roleTimeout("reviewer", mod.DEFAULT_TIMEOUT_S, {})).toBeGreaterThanOrEqual(600);
	// Overrides are untouched: the builder gets the budget it was given, and a role env override still wins.
	expect(mod.roleTimeout("builder", 90, {})).toBe(90);
	expect(mod.roleTimeout("reviewer", mod.DEFAULT_TIMEOUT_S, { PIPELINE_REVIEWER_TIMEOUT_S: "30" })).toBe(30);
});

/**
 * ROLETIMEOUTRESCUE1 (ompkit-qbpbh): a builder killed at its deadline after committing must not lose the
 * commit silently. The refusal names it and the kept snapshot; it is not adopted here.
 */
import { expect, test } from "bun:test";
import type * as PipelineExports from "../../src/bead-pipeline.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: runtime-selected so the planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

test("a timed-out builder's committed HEAD is named only when it is a new commit on the ledger's parent", () => {
	const parent = "1".repeat(40);
	const candidate = "2".repeat(40);
	expect(mod.timedOutCommitIsCandidate(parent, candidate)).toBe(true);
	// Same commit as the parent is not the builder's work; a non-sha never is.
	expect(mod.timedOutCommitIsCandidate(parent, parent)).toBe(false);
	expect(mod.timedOutCommitIsCandidate(parent, "HEAD")).toBe(false);
	const note = mod.timedOutCommitNote(parent, candidate, true);
	expect(note).toContain(candidate);
	expect(note).toContain("NOT adopted");
	// A commit that is not a descendant of the ledger's parent is not this run's candidate.
	expect(mod.timedOutCommitNote(parent, candidate, false)).toBe("");
});

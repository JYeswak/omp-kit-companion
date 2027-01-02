import { expect, test } from "bun:test";
import type * as PipelineExports from "../../src/bead-pipeline.ts";

type PipelineModule = typeof PipelineExports;
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

function ledgerLike(builder: string, priorBuilders?: string[]) {
	return { labels: { builder, reviewer: `${builder}-reviewer`, verifier: `${builder}-verifier` }, priorBuilders } as unknown as Parameters<PipelineModule["builderClaimLabels"]>[0];
}

test("rotation-aware claim labels include the earlier base label", () => {
	const labels = mod.builderClaimLabels(ledgerLike("conveyor-builder-ompkit-q99zz-r2"));
	expect(labels[0]).toBe("conveyor-builder-ompkit-q99zz-r2");
	expect(labels).toContain("conveyor-builder-ompkit-q99zz");
});

test("foreign-assignee-kept: rotation keeps a truly foreign assignee", () => {
	const labels = mod.builderClaimLabels(ledgerLike("conveyor-builder-ompkit-q99zz-r2", ["conveyor-builder-ompkit-q99zz-r1"]));
	expect(labels).toContain("conveyor-builder-ompkit-q99zz-r1");
	expect(labels).toContain("conveyor-builder-ompkit-q99zz");
	expect(labels).not.toContain("conveyor-builder-ompkit-other-bead");
});

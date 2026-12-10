/**
 * CLAIMRELLBL1: a bead claimed (and reserved) under an earlier builder label
 * must still be released after a rework rotates the builder label. The run
 * remembers each earlier builder label and the terminal claim release covers
 * all of them, so the old claim is never stranded under a label the ledger
 * no longer names as current.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import type * as PipelineExports from "../../src/bead-pipeline.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

function ledgerLike(builder: string, priorBuilders?: string[]) {
	return { labels: { builder, reviewer: `${builder}-reviewer`, verifier: `${builder}-verifier` }, priorBuilders } as unknown as Parameters<PipelineModule["builderClaimLabels"]>[0];
}

test("earlier label reservation stays covered after a rework rotates the builder label", async () => {
	expect(typeof (mod as unknown as Record<string, unknown>)["builderClaimLabels"]).toBe("function");
	const earlier = "seat-builder-kit-utf9q";
	const rotated = "seat-builder-kit-utf9q-r1";
	const labels = mod.builderClaimLabels(ledgerLike(rotated, [earlier]));
	expect(labels[0]).toBe(rotated);
	expect(labels).toContain(earlier);
});

test("builder claim labels dedupe the current label and skip empties", async () => {
	const current = "seat-builder-kit-utf9q-r2";
	const labels = mod.builderClaimLabels(ledgerLike(current, [current, "", current, "seat-builder-kit-utf9q"]));
	expect(labels[0]).toBe(current);
	expect(labels).toEqual([current, "seat-builder-kit-utf9q"]);
});

test("normalizeLedger forward-fills prior builders for old ledgers", async () => {
	const ledger = {
		boxes: [],
		fallbackModels: { builder: [], reviewer: [], verifier: [] },
		evidence: [],
		reservation: { paths: [], released: true, holder: "seat" },
		snapshots: [],
		reparents: [],
		budgets: { builder: 1, reviewer: 1, verifier: 1 },
		roles: {
			builder: { workspace: null, sawBuilderResult: false, maxTokens: null },
			reviewer: { workspace: null, sawBuilderResult: false, maxTokens: null },
			verifier: { workspace: null, sawBuilderResult: false, maxTokens: null },
		},
		extensionRequested: [],
	} as unknown as Parameters<PipelineModule["normalizeLedger"]>[0];
	const out = mod.normalizeLedger(ledger);
	expect(Array.isArray((out as unknown as Record<string, unknown>)["priorBuilders"])).toBe(true);
});

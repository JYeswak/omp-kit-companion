/**
 * NOCAP1 (ompkit-r54bi, J-2026-12-17-05): conveyor roles run with no token
 * cap unless the run is given one. The module under test is loaded through
 * PIPELINE_MODULE so the planted box can point this same test at the parent
 * commit, where the built-in 4M/2M/2M defaults still apply and this fails.
 */
import { expect, test } from "bun:test";
import type * as PipelineExports from "../../src/bead-pipeline.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so the planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

test("NOCAP1: no flag and no env means no token cap on any role", () => {
	expect(mod.resolveBudgets({}, {})).toEqual({ builder: null, reviewer: null, verifier: null });
});

test("NOCAP1: an explicit flag or env still caps that role only", () => {
	expect(mod.resolveBudgets({}, { PIPELINE_BUILDER_MAX_TOKENS: "50" })).toEqual({
		builder: 50,
		reviewer: null,
		verifier: null,
	});
	expect(mod.resolveBudgets({ reviewerMaxTokens: 7 }, {})).toEqual({
		builder: null,
		reviewer: 7,
		verifier: null,
	});
});

test("NOCAP1: legacy ledgers without budgets normalize to unbounded, not defaults", () => {
	const ledger = {
		boxes: [],
		fallbackModels: { builder: [], reviewer: [], verifier: [] },
		evidence: [],
		reservation: { holder: "seat" },
		seat: "seat",
		snapshots: [],
		reparents: [],
		budgets: undefined,
		roles: {
			builder: { workspace: null, sawBuilderResult: false, maxTokens: null, ttsrMode: null },
			reviewer: { workspace: null, sawBuilderResult: false, maxTokens: null, ttsrMode: null },
			verifier: { workspace: null, sawBuilderResult: false, maxTokens: null, ttsrMode: null },
		},
		extensionRequested: [],
		priorBuilders: [],
	};
	expect(mod.normalizeLedger(ledger as never).budgets).toEqual({ builder: null, reviewer: null, verifier: null });
});

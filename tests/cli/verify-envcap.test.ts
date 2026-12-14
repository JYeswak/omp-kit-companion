// VERIFYENV1 (ompkit-fp72.120.16.143): a box that could not load a package did not judge the change.
// Measured in CFS on 2026-12-14: the export is built under the canonical repository's scratch, so a bare
// import resolved up past it into /Users/josh/Developer/node_modules, where zod 3.25.76 shadowed the
// project's ^4.4.3 pin. Fourteen boxes died at load and verify set the bead to rework; the same walk can
// also make a box PASS on a version the export never carried. Both are environment facts, not verdicts.
import { describe, expect, test } from "bun:test";
import { moduleResolutionFailure } from "../../src/verify.ts";

describe("module-resolution failures are environment, never a rework", () => {
	test("Node's Cannot find module names the package", () => {
		const detail = moduleResolutionFailure("Error: Cannot find module 'zod'\n    at ...");
		expect(detail).not.toBeNull();
		expect(detail!).toContain('"zod"');
		expect(detail!).toContain("ENVIRONMENT");
	});

	test("Bun's Cannot find package names the package", () => {
		const detail = moduleResolutionFailure("error: Cannot find package 'zod' from '/x/probe.ts'");
		expect(detail).not.toBeNull();
		expect(detail!).toContain('"zod"');
	});

	test("ESM's ERR_MODULE_NOT_FOUND is recognised", () => {
		const detail = moduleResolutionFailure("Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/x' imported from 'y'\ncode: 'ERR_MODULE_NOT_FOUND',\n  module: 'zod'");
		expect(detail).not.toBeNull();
	});

	test("planted: an ordinary assertion failure is NOT reclassified", () => {
		// The mutant this kills is a classifier that answers non-null for anything: a real red must stay red.
		expect(moduleResolutionFailure("error: expect(received).toBe(expected)\n\nExpected: 1\nReceived: 0")).toBeNull();
		expect(moduleResolutionFailure("")).toBeNull();
	});

	test("planted: removing the package name still refuses, because a load failure alone is enough", () => {
		expect(moduleResolutionFailure("Cannot find package")).not.toBeNull();
	});
});

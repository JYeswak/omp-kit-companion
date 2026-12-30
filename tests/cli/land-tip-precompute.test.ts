// LANDTIPCRIT1: the exact-parent full-suite verdict is precomputed before the tip lock and reused only for the exact candidate/base it judged.
import { expect, test } from "bun:test";
import { precomputeExactParentFullSuite, publicationFullSuiteVerdict, type PrecomputedFullSuite } from "../../src/land-full-suite-precompute.ts";

const candidate = "1".repeat(40);
const base = "2".repeat(40);
const otherCandidate = "3".repeat(40);
const otherBase = "4".repeat(40);

test("precompute-identity: matching candidate and base reuse the precomputed verdict", async () => {
	let recomputes = 0;
	const precomputed = await precomputeExactParentFullSuite({
		candidate, base, admissionDeadlineAt: undefined, pushSuite: "push",
		compute: async () => { recomputes += 1; return "PASS"; },
	});
	expect(precomputed).toEqual({ candidate, base, verdict: "PASS" });
	expect(recomputes).toBe(1);

	const verdict = await publicationFullSuiteVerdict({
		admissionDeadlineAt: undefined, pushSuite: "push", precomputed,
		candidate, base,
		recompute: async () => { recomputes += 1; return "FAIL"; },
	});
	expect(verdict).toBe("PASS");
	expect(recomputes).toBe(1);
});

test("precompute-identity: another candidate or base never reuses the precomputed verdict and recomputes", async () => {
	const precomputed: PrecomputedFullSuite = { candidate, base, verdict: "PASS" };
	let recomputes = 0;
	const recompute = async () => { recomputes += 1; return "FAIL" as const; };

	const staleCandidate = await publicationFullSuiteVerdict({
		admissionDeadlineAt: undefined, pushSuite: "push", precomputed,
		candidate: otherCandidate, base, recompute,
	});
	// Planted negative: reuse that ignores candidate identity would return PASS here.
	expect(staleCandidate).toBe("FAIL");
	expect(staleCandidate).not.toBe(precomputed.verdict);
	expect(recomputes).toBe(1);

	const staleBase = await publicationFullSuiteVerdict({
		admissionDeadlineAt: undefined, pushSuite: "push", precomputed,
		candidate, base: otherBase, recompute,
	});
	expect(staleBase).toBe("FAIL");
	expect(recomputes).toBe(2);
});

test("precompute-identity: bounded push admission skips precompute and forces UNRUN without recomputing", async () => {
	let computes = 0;
	const precomputed = await precomputeExactParentFullSuite({
		candidate, base, admissionDeadlineAt: 1234, pushSuite: "push",
		compute: async () => { computes += 1; return "PASS"; },
	});
	expect(precomputed).toBeUndefined();
	expect(computes).toBe(0);

	const verdict = await publicationFullSuiteVerdict({
		admissionDeadlineAt: 1234, pushSuite: "push", precomputed: { candidate, base, verdict: "PASS" },
		candidate, base,
		recompute: async () => { computes += 1; return "PASS"; },
	});
	expect(verdict).toBe("UNRUN");
	expect(computes).toBe(0);
});

/**
 * LANDTIPCRIT1: compute the exact-parent publication full-suite verdict before the
 * land tip lock, and reuse it only for the exact candidate/base identity it judged.
 * A mismatch recomputes under the existing gate; no verdict is skipped or weakened.
 */
export type FullSuitePrecomputeVerdict = "PASS" | "FAIL" | "UNRUN" | "DEFERRED";

export type PrecomputedFullSuite = {
	candidate: string;
	base: string;
	verdict: FullSuitePrecomputeVerdict;
};

export async function precomputeExactParentFullSuite(input: {
	candidate: string;
	base: string;
	admissionDeadlineAt: number | undefined;
	pushSuite: string | undefined;
	compute: () => Promise<FullSuitePrecomputeVerdict>;
}): Promise<PrecomputedFullSuite | undefined> {
	// Bounded admission already forces the inline-requested suite to UNRUN at publication.
	if (input.admissionDeadlineAt !== undefined && input.pushSuite === "push") return undefined;
	return { candidate: input.candidate, base: input.base, verdict: await input.compute() };
}

export async function publicationFullSuiteVerdict(input: {
	admissionDeadlineAt: number | undefined;
	pushSuite: string | undefined;
	precomputed: PrecomputedFullSuite | undefined;
	candidate: string;
	base: string;
	recompute: () => Promise<FullSuitePrecomputeVerdict>;
}): Promise<FullSuitePrecomputeVerdict> {
	if (input.admissionDeadlineAt !== undefined && input.pushSuite === "push") return "UNRUN";
	const precomputed = input.precomputed;
	if (precomputed !== undefined && precomputed.candidate === input.candidate && precomputed.base === input.base)
		return precomputed.verdict;
	return input.recompute();
}

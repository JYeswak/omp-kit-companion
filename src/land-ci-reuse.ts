import { commitParent, hostedBaseCommit, prCiForCommit, type PrCiVerdict } from "./pr.ts";

/** The typed default CI-first reuse reading. Only `eligible` skips the local land fresh gate. */
export type ExactCandidateCiReuse =
	| { kind: "eligible"; verdict: PrCiVerdict }
	| { kind: "unbound"; verdict: PrCiVerdict; reason: string }
	| { kind: "not-applicable" }
	| { kind: "none" };

/** Why a green hosted verdict is not bound to the exact candidate's actual parent and hosted main tip. */
function bindingRefusal(repo: string, candidate: string, verdict: PrCiVerdict, allowedBase?: string): string | null {
	const parent = commitParent(repo, candidate);
	if (parent === null) return `the actual parent of ${candidate.slice(0, 12)} could not be read`;
	const baseRefOid = verdict.baseRefOid;
	if (typeof baseRefOid !== "string" || baseRefOid === "")
		return `the hosted pull request base commit (baseRefOid) for ${candidate.slice(0, 12)} is missing, so it cannot bind to actual parent ${parent.slice(0, 12)}`;
	if (baseRefOid !== parent)
		return `the hosted pull request base ${baseRefOid.slice(0, 12)} is not the candidate's actual parent ${parent.slice(0, 12)}`;
	const hostedTip = allowedBase ?? hostedBaseCommit(repo, "main");
	if (hostedTip === null) return `the hosted main tip could not be read to bind ${candidate.slice(0, 12)} to its exact parent`;
	if (parent !== hostedTip)
		return `the candidate's actual parent ${parent.slice(0, 12)} is not the hosted main tip ${hostedTip.slice(0, 12)}`;
	return null;
}

function suppliedReuse(repo: string, candidate: string, supplied: PrCiVerdict, allowedBase?: string): ExactCandidateCiReuse {
	if (supplied.joined === false)
		return { kind: "unbound", verdict: supplied, reason: "the declared CI has no passing cli-contracts join" };
	// An explicitly supplied fixture verdict from policy.ci/dispatch carries no base binding when that
	// route did not read one; a read verdict always carries `baseRefOid` (null when missing).
	if (supplied.baseRefOid === undefined) return { kind: "eligible", verdict: supplied };
	const reason = bindingRefusal(repo, candidate, supplied, allowedBase);
	return reason === null
		? { kind: "eligible", verdict: supplied }
		: { kind: "unbound", verdict: supplied, reason };
}

/**
 * TESTONCE1 (ompkit-x9msas.111, ompkit-lnrgzf forward): the hosted PR CI reuse reading for the exact
 * candidate, eligible by default. A supplied dispatch verdict counts only when green for the candidate sha;
 * otherwise the candidate's hosted verdict is read through prCiForCommit. Reuse requires the exact
 * candidate, the actual parent (the hosted PR base commit equals `candidate^` and the hosted main tip), the
 * declared workflow closure and a passing cli-contracts join. Unknown, moved or unbound bases and green
 * verdicts with an unproven closure are typed `unbound`, never a silent local-gate fallback.
 */
export function exactCandidateGreenPrCi(repo: string, candidate: string, supplied?: PrCiVerdict, allowedBase?: string): ExactCandidateCiReuse {
	if (supplied !== undefined && supplied.state === "green" && supplied.sha === candidate)
		return suppliedReuse(repo, candidate, supplied, allowedBase);
	const read = prCiForCommit(repo, candidate);
	if (read.state === "not-applicable") return { kind: "not-applicable" };
	if (read.state !== "green" || read.sha !== candidate) return { kind: "none" };
	if (read.joined === false)
		return { kind: "unbound", verdict: read, reason: "the declared CI has no passing cli-contracts join" };
	const reason = bindingRefusal(repo, candidate, read, allowedBase);
	return reason === null
		? { kind: "eligible", verdict: read }
		: { kind: "unbound", verdict: read, reason };
}

/** One stderr line naming the reused PR CI reading; no new refusal code. */
export function exactCandidateGreenPrCiNotice(verdict: PrCiVerdict): string {
	const pr = verdict.pr === null ? "unknown" : `#${String(verdict.pr)}`;
	return `omp-kit land: reusing green hosted PR CI for ${verdict.sha} (PR ${pr}${verdict.url === null ? "" : `, ${verdict.url}`}); local land fresh gate skipped`;
}

/** FS8VO: the reviewed PR verdict and the exact IDENTICAL re-parent pair that lets a successor inherit it. */
export type InheritedPrCi = {
	reviewed: string; successor: string; base: string; range_diff: "IDENTICAL"; patch_id: string;
	verdict: PrCiVerdict; reason: string;
};

/** Build the inheritance proof only from a green verdict for the reviewed SHA and a proven patch identity. */
export function inheritedPrCi(reviewed: string, verdict: PrCiVerdict | undefined, successor: string, base: string, patchId: string): InheritedPrCi | undefined {
	if (verdict?.state !== "green" || verdict.sha !== reviewed || patchId === "") return undefined;
	return { reviewed, successor, base, range_diff: "IDENTICAL", patch_id: patchId, verdict, reason: `reviewed ${reviewed.slice(0, 12)} carries range-diff IDENTICAL patch ${patchId.slice(0, 12)}` };
}

/** CI-first gate decision: a same-run re-parent inherits only with an exact binding proof, and still runs the gate. */
export function exactParentCiGate(repo: string, candidate: string, base: string, ci: PrCiVerdict | undefined, inherited: InheritedPrCi | undefined): { skip: boolean; notice: string | null; refusal: string | null } {
	if (inherited !== undefined) {
		if (inherited.successor !== candidate || inherited.base !== base || inherited.range_diff !== "IDENTICAL"
			|| inherited.verdict.state !== "green" || inherited.verdict.sha !== inherited.reviewed || inherited.patch_id === "")
			return { skip: false, notice: null, refusal: `No green pull-request CI could be read for ${candidate.slice(0, 12)}: the re-parent CI inheritance proof does not bind this successor and base` };
		return { skip: false, notice: `omp-kit land: inheriting green hosted PR CI from reviewed ${inherited.reviewed} (PR #${String(inherited.verdict.pr ?? "unknown")}) for re-parented ${candidate} (range-diff IDENTICAL); running the local gate on the merged tree.`, refusal: null };
	}
	const reusedCi = exactCandidateGreenPrCi(repo, candidate, ci, base);
	if (reusedCi.kind === "eligible") return { skip: true, notice: exactCandidateGreenPrCiNotice(reusedCi.verdict), refusal: null };
	if (reusedCi.kind === "unbound") return { skip: false, notice: null, refusal: `Hosted PR CI for ${candidate.slice(0, 12)} is green but is not bound to its exact parent: ${reusedCi.reason}` };
	return { skip: false, notice: null, refusal: null };
}

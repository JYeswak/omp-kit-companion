import { prCiForCommit, type PrCiVerdict } from "./pr.ts";

/**
 * TESTONCE1 (ompkit-x9msas.111): the hosted PR CI verdict that judged the exact candidate commit,
 * or null. A supplied dispatch verdict counts only when green for the candidate sha; otherwise the
 * candidate's verdict is read through the existing prCiForCommit seam. A stale or different-head
 * verdict never counts, so land falls through to the existing parent fresh-gate path.
 */
export function exactCandidateGreenPrCi(repo: string, candidate: string, supplied?: PrCiVerdict): PrCiVerdict | null {
	if (supplied !== undefined && supplied.state === "green" && supplied.sha === candidate) return supplied;
	if (process.env.OMP_KIT_LAND_REUSE_PR_CI !== "1") return null;
	const read = prCiForCommit(repo, candidate);
	return read.state === "green" && read.sha === candidate ? read : null;
}

/** One stderr line naming the reused PR CI reading; no new refusal code. */
export function exactCandidateGreenPrCiNotice(verdict: PrCiVerdict): string {
	const pr = verdict.pr === null ? "unknown" : `#${String(verdict.pr)}`;
	return `omp-kit land: reusing green hosted PR CI for ${verdict.sha} (PR ${pr}${verdict.url === null ? "" : `, ${verdict.url}`}); local land fresh gate skipped`;
}

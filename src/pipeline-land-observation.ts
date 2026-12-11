type ExactReviewKey = { candidate: string; base: string; diffSha256: string; attempt: number };

/** Existing approval evidence, captured before any wait for land. */
export type LandReviewReady = ExactReviewKey & { at: string };

export type NativeLandContext = ExactReviewKey & {
	rc: number | null;
	observedAt: string;
	highRisk: boolean;
	priorRefusal: boolean;
};

type PublishedClass = "ordinary-exact" | "repaired-exact" | "high-risk-exact"
	| "different-tip" | "unmatched-review" | "clock-unverified";

export type LandPublicationObservation = {
	v: 1;
	class: PublishedClass;
	candidate: string;
	base: string;
	client: string;
	observedAt: string;
	reviewedAt?: string;
	diffSha256?: string;
	reviewToHostedMs: number | null;
};

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fullGitOid(value: unknown): value is string {
	return typeof value === "string" && (value.length === 40 || value.length === 64) && /^[0-9a-f]+$/.test(value);
}

/** Only the native verified publisher can supply HOSTED; compatibility fallbacks supply no sample. */
export function observeNativeLandPublication(
	envelope: unknown, review: LandReviewReady | undefined, context: NativeLandContext,
): LandPublicationObservation | null {
	if (context.rc !== 0 || !record(envelope) || envelope.ok !== true || !record(envelope.meta)
		|| envelope.meta.verification !== "PERFORMED" || !record(envelope.data)) return null;
	const { overall, candidate_sha: candidate, pushed_sha: pushed, base } = envelope.data;
	const client = envelope.tool_version;
	if (overall !== "PUSHED" || !fullGitOid(candidate) || pushed !== candidate || !fullGitOid(base)
		|| typeof client !== "string" || client === "") return null;
	const observation: LandPublicationObservation = {
		v: 1, class: "unmatched-review", candidate, base, client, observedAt: context.observedAt, reviewToHostedMs: null,
	};
	if (context.candidate !== candidate || context.base !== base || (review !== undefined &&
		(review.candidate !== candidate || review.base !== base))) {
		observation.class = "different-tip";
		return observation;
	}
	if (review === undefined || review.attempt !== context.attempt || review.diffSha256 !== context.diffSha256
		|| review.diffSha256.length !== 64 || !fullGitOid(review.diffSha256)) return observation;
	observation.reviewedAt = review.at;
	observation.diffSha256 = review.diffSha256;
	const elapsed = Date.parse(context.observedAt) - Date.parse(review.at);
	if (!Number.isSafeInteger(elapsed) || elapsed < 0) {
		observation.class = "clock-unverified";
		return observation;
	}
	observation.class = context.highRisk ? "high-risk-exact" : context.priorRefusal ? "repaired-exact" : "ordinary-exact";
	observation.reviewToHostedMs = elapsed;
	return observation;
}

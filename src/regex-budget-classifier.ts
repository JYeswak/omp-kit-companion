/** Beyond this reference ratio the host is too slow to judge: INCONCLUSIVE, never PASS. Measured 2026-11-04 under
 * `taskpolicy -c background` (efficiency cores shared with the fleet, load1 10-22): ratios 3.97, 4.50 and 5.54;
 * 8 leaves about 1.45x headroom over the 5.54 maximum. The verdict is total/ratio against the base budget, so the
 * clamp only bounds how much budget a reference could buy; TRACKING_BAND guards that it still tracks the rules. */
export const REFERENCE_RATIO_CLAMP = 8;
export type ReferenceVerdict = {
	status: "OK" | "FAIL" | "INCONCLUSIVE";
	reason?: "REFERENCE_MISSING" | "REFERENCE_NAN" | "REFERENCE_ZERO" | "REFERENCE_CALIBRATION_INVALID" | "REFERENCE_RATIO_ABOVE_CLAMP";
	message?: string;
	/** Median over gate samples of each sample's mean reference sweep. */
	ref_now_ms: number | null;
	ref_calibrated_ms: number | null;
	ratio: number | null;
	/** Budget multiplier: clamp(ratio, 1, REFERENCE_RATIO_CLAMP) when judged, else 1 (an unjudged host earns no extra budget). */
	scale: number;
};

/** Judge per-sample reference means against the calibrated reference. Missing, NaN or non-positive timings fail closed;
 * a ratio beyond the clamp is INCONCLUSIVE; a ratio below 1 clamps to 1 so a fast host keeps exactly the base budget. */
export function judgeReference(sampleRefMs: readonly (number | null | undefined)[], calibratedMs: number | null | undefined): ReferenceVerdict {
	const unjudged = (reason: NonNullable<ReferenceVerdict["reason"]>, message: string): ReferenceVerdict => ({ status: "FAIL", reason, message, ref_now_ms: null, ref_calibrated_ms: typeof calibratedMs === "number" ? calibratedMs : null, ratio: null, scale: 1 });
	if (sampleRefMs.length === 0 || sampleRefMs.some(value => value === undefined || value === null)) return unjudged("REFERENCE_MISSING", "a gate sample has no reference timing");
	const samples = sampleRefMs as readonly number[];
	if (samples.some(value => !Number.isFinite(value))) return unjudged("REFERENCE_NAN", "a reference timing is not a finite number");
	if (samples.some(value => value <= 0)) return unjudged("REFERENCE_ZERO", "a reference timing is 0 ms or less");
	if (typeof calibratedMs !== "number" || !Number.isFinite(calibratedMs) || calibratedMs <= 0) return unjudged("REFERENCE_CALIBRATION_INVALID", "ref_calibrated_ms is missing or not a positive number");
	const ordered = [...samples].sort((left, right) => left - right);
	const middle = Math.floor(ordered.length / 2);
	const refNow = ordered.length % 2 === 1 ? ordered[middle]! : (ordered[middle - 1]! + ordered[middle]!) / 2;
	const ratio = refNow / calibratedMs;
	if (ratio > REFERENCE_RATIO_CLAMP) return { status: "INCONCLUSIVE", reason: "REFERENCE_RATIO_ABOVE_CLAMP", message: "reference ratio " + ratio.toFixed(2) + " exceeds " + REFERENCE_RATIO_CLAMP + "; this host is too slow to judge", ref_now_ms: refNow, ref_calibrated_ms: calibratedMs, ratio, scale: 1 };
	return { status: "OK", ref_now_ms: refNow, ref_calibrated_ms: calibratedMs, ratio, scale: Math.max(1, ratio) };
}

/** Tracking guard: when scaling is what lets a stream pass, the unchanged rules' own slowdown (now / calibration-run
 * per-rule medians) and the reference ratio may differ by at most this factor, else INCONCLUSIVE. */
export const TRACKING_BAND = 1.6;
/** Fewer matched baseline milliseconds than this cannot verify tracking (about a quarter of the live stream). */
const MIN_TRACKING_BASELINE_MS = 100;
/** Write/edit has its own smaller calibration baseline (233 ms); 50 ms is about a quarter of it. */
export const MIN_WRITE_EDIT_TRACKING_BASELINE_MS = 50;

export type TrackingRow = { rule: string; condition_index: number; pattern_sha256: string; ms: number };
export type TrackingVerdict = {
	/** NOT_NEEDED: the stream passes without scaling (or fails anyway), so the reference bought nothing. */
	status: "OK" | "NOT_NEEDED" | "DIVERGED" | "UNVERIFIED";
	reason?: "REFERENCE_TRACKING_DIVERGED" | "REFERENCE_TRACKING_UNVERIFIED";
	message?: string;
	/** Matched conditions' current medians over their calibration-run medians; null without a usable match. */
	mix_ratio: number | null;
	matched_conditions: number;
	matched_baseline_ms: number;
	band: number;
};

/** Compare the unchanged rules' own slowdown with the reference ratio. Conditions match the calibration baseline only
 * by rule, index and pattern hash, so new or edited (possibly slow) rules never count as host slowdown. */
export function judgeTracking(now: readonly TrackingRow[], baseline: readonly TrackingRow[] | undefined, referenceRatio: number | null, needed: boolean, minimumBaselineMs: number = MIN_TRACKING_BASELINE_MS): TrackingVerdict {
	const baselineMs = new Map((baseline ?? []).map(row => [row.rule + "#" + row.condition_index + "#" + row.pattern_sha256, row.ms]));
	let nowMs = 0;
	let matchedBaselineMs = 0;
	let matched = 0;
	for (const row of now) {
		const base = baselineMs.get(row.rule + "#" + row.condition_index + "#" + row.pattern_sha256);
		if (base === undefined || !Number.isFinite(row.ms) || !Number.isFinite(base)) continue;
		nowMs += row.ms;
		matchedBaselineMs += base;
		matched++;
	}
	const mixRatio = matchedBaselineMs > 0 ? nowMs / matchedBaselineMs : null;
	const verdict = { mix_ratio: mixRatio, matched_conditions: matched, matched_baseline_ms: matchedBaselineMs, band: TRACKING_BAND };
	if (!needed) return { status: "NOT_NEEDED", ...verdict };
	if (mixRatio === null || mixRatio <= 0 || matchedBaselineMs < minimumBaselineMs || referenceRatio === null || !(referenceRatio > 0))
		return { status: "UNVERIFIED", reason: "REFERENCE_TRACKING_UNVERIFIED", message: "scaling decides this stream but only " + matchedBaselineMs.toFixed(1) + "ms of calibrated rules matched (need " + minimumBaselineMs + "ms)", ...verdict };
	const divergence = Math.max(mixRatio / referenceRatio, referenceRatio / mixRatio);
	if (divergence > TRACKING_BAND)
		return { status: "DIVERGED", reason: "REFERENCE_TRACKING_DIVERGED", message: "rule-mix ratio " + mixRatio.toFixed(2) + " and reference ratio " + referenceRatio.toFixed(2) + " differ " + divergence.toFixed(2) + "x (band " + TRACKING_BAND + "x)", ...verdict };
	return { status: "OK", ...verdict };
}

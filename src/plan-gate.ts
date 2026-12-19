/**
 * PLANSTATION1 (ompkit-23a46): the conveyor's plan gate and its recorded artifacts.
 *
 * Binding agreed by chief decision (Board #182356): the verdict binds per project at the plan
 * revision it judged, the review binds per bead slice. The verdict is PLANVERDICT1's shared
 * predicate (`readPlanVerdict`, src/plan-verdict.ts) - a second interpretation of "plan is green"
 * would be the thing nobody can debug. This module only reads the recorded artifacts and the
 * configured plan; it never scores, never writes tracker state and never reserves or spawns.
 *
 * Artifacts (all repo-relative so an export carries them):
 *  - `.omp/plan.toml` (existing [plan] name/path): presence opts the repository in.
 *  - `.omp/plan-verdict.json`: the planning-score verdict and its approved binding, written by
 *    `omp-kit planning score --repo PATH --record` through `recordPlanVerdict`.
 *  - `.omp/plan-reviews.jsonl`: one slice review record per line.
 *
 * DS-2: the review's reviewer is neither the recorded plan author nor the admitting actor.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { record } from "./mcp-sources.ts";
import { readPlanVerdict, scorerIdentity } from "./plan-verdict.ts";
import { planSliceDigests, sameSeatIdentity } from "./planning-convert.ts";
import { sha256Hex } from "./self-replay-receipt.ts";
import type { MissionScore, PlanningMetric, PlanningScoreTuning, PlanningStatus } from "./planning-score.ts";

export const PLAN_VERDICT_RECORD_REL = join(".omp", "plan-verdict.json");
export const PLAN_REVIEWS_REL = join(".omp", "plan-reviews.jsonl");
export const PLAN_TRACKER_ISSUES_REL = join(".beads", "issues.jsonl");

/** The recorded planning-score verdict bound to the plan, tracker graph and scorer it judged. */
export type PlanVerdictRecord = {
	schema: 1;
	mission: string;
	status: PlanningStatus;
	weighted_score: number | null;
	metrics: Record<string, PlanningMetric>;
	/** sha256 of the approved plan file bytes. */
	plan_revision: string;
	/** sha256 of the approved tracker graph bytes (.beads/issues.jsonl). */
	graph_revision: string;
	/** scorerIdentity() of the tuning that produced the verdict. */
	scorer_id: string;
	/** Planning-process version the plan was scored under. */
	process_version?: string;
	recorded_at: string;
};

/** One recorded non-author plan review bound to a bead's slice of the plan revision it read. */
export type PlanReviewRecord = {
	schema: 1;
	mission: string;
	slug: string;
	/** sha256 of the canonical PlanItem fields for the slug (planSliceDigests). */
	slice_sha256: string;
	plan_revision: string;
	reviewer: string;
	/** The recorded plan author; when present a review by this name is self-review (DS-2). */
	author?: string;
	evidence?: string;
	recorded_at?: string;
};

export type PlanGateInput = {
	repoRoot: string;
	/** Configured mission (from .omp/plan.toml). */
	mission: string;
	/** Configured plan path, relative to repoRoot. */
	planPath: string;
	/** Tracker graph path relative to repoRoot; defaults to .beads/issues.jsonl. */
	trackerIssuesPath?: string;
	/** The bead's tracker external_ref (`<mission>:<slug>`); null when absent. */
	beadExternalRef: string | null;
	/** The admitting actor (the pipeline ledger's seat): never the reviewer (DS-2). */
	seat: string;
	/** Current planning-score tuning, from loadPlanningScoreConfig(kitRoot, repoRoot).tuning. */
	tuning: PlanningScoreTuning;
};

export type PlanGateEvaluation = {
	ok: boolean;
	mission: string;
	slug: string | null;
	planRevision: string | null;
	graphRevision: string | null;
	scorerId: string;
	sliceSha256: string | null;
	reasons: string[];
	/** Failing planning-score metric names when the recorded verdict is FAIL. */
	metrics: string[];
	detail: string;
};

const HEX64 = /^[a-f0-9]{64}$/;
const PLANNING_STATUSES: readonly PlanningStatus[] = ["PASS", "FAIL", "UNKNOWN", "NOT_APPLICABLE"];

/**
 * Record the planning-score verdict and its approved binding as the repository's
 * `.omp/plan-verdict.json`. Throws when the plan or the tracker graph cannot be read: a binding
 * whose revisions cannot be computed is never written.
 */
export function recordPlanVerdict(input: {
	repoRoot: string;
	planPath: string;
	trackerIssuesPath: string;
	mission: string;
	score: MissionScore;
	tuning: PlanningScoreTuning;
	processVersion?: string;
	recordedAt?: string;
}): PlanVerdictRecord {
	const repoRoot = resolve(input.repoRoot);
	const planBytes = readFileSync(resolve(repoRoot, input.planPath));
	const graphBytes = readFileSync(resolve(repoRoot, input.trackerIssuesPath));
	const record: PlanVerdictRecord = {
		schema: 1,
		mission: input.mission,
		status: input.score.status,
		weighted_score: input.score.weighted_score,
		metrics: JSON.parse(JSON.stringify(input.score.metrics)) as Record<string, PlanningMetric>,
		plan_revision: sha256Hex(planBytes),
		graph_revision: sha256Hex(graphBytes),
		scorer_id: scorerIdentity(input.tuning),
		...(input.processVersion === undefined ? {} : { process_version: input.processVersion }),
		recorded_at: input.recordedAt ?? new Date().toISOString(),
	};
	const path = join(repoRoot, PLAN_VERDICT_RECORD_REL);
	mkdirSync(dirname(path), { recursive: true });
	const temp = `${path}.tmp-${randomUUID()}`;
	writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`);
	renameSync(temp, path);
	return record;
}

export function readPlanVerdictRecord(repoRoot: string): { ok: true; record: PlanVerdictRecord } | { ok: false; reason: "VERDICT_MISSING" | "VERDICT_INVALID"; detail: string } {
	const path = join(resolve(repoRoot), PLAN_VERDICT_RECORD_REL);
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: false, reason: "VERDICT_MISSING", detail: `${PLAN_VERDICT_RECORD_REL} is absent` };
		return { ok: false, reason: "VERDICT_INVALID", detail: `${PLAN_VERDICT_RECORD_REL} is unreadable: ${error instanceof Error ? error.message : String(error)}` };
	}
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return { ok: false, reason: "VERDICT_INVALID", detail: `${PLAN_VERDICT_RECORD_REL} is not valid JSON` };
	}
	if (!record(value)) return { ok: false, reason: "VERDICT_INVALID", detail: `${PLAN_VERDICT_RECORD_REL} is not an object` };
	const { schema, mission, status, weighted_score, metrics, plan_revision, graph_revision, scorer_id, process_version, recorded_at } = value;
	const metricsValid = record(metrics) && Object.values(metrics).every((metric) => record(metric) && typeof metric.status === "string"
		&& PLANNING_STATUSES.includes(metric.status as PlanningStatus));
	if (schema !== 1 || typeof mission !== "string" || !mission.trim()
		|| typeof status !== "string" || !PLANNING_STATUSES.includes(status as PlanningStatus)
		|| !(weighted_score === null || (typeof weighted_score === "number" && Number.isFinite(weighted_score)))
		|| !metricsValid
		|| typeof plan_revision !== "string" || !HEX64.test(plan_revision)
		|| typeof graph_revision !== "string" || !HEX64.test(graph_revision)
		|| typeof scorer_id !== "string" || !scorer_id.trim()
		|| (process_version !== undefined && (typeof process_version !== "string" || !process_version.trim()))
		|| typeof recorded_at !== "string" || !recorded_at.trim())
		return { ok: false, reason: "VERDICT_INVALID", detail: `${PLAN_VERDICT_RECORD_REL} does not match the plan-verdict record schema` };
	return {
		ok: true,
		record: {
			schema: 1, mission: mission.trim(), status: status as PlanningStatus, weighted_score: weighted_score as number | null,
			metrics: metrics as Record<string, PlanningMetric>, plan_revision, graph_revision, scorer_id, ...(process_version === undefined ? {} : { process_version }), recorded_at,
		},
	};
}

/** Read valid slice review records; an absent file is no records and an unparsable line is skipped. */
export function readPlanReviewRecords(repoRoot: string): PlanReviewRecord[] {
	const path = join(resolve(repoRoot), PLAN_REVIEWS_REL);
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		return [];
	}
	const out: PlanReviewRecord[] = [];
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		let value: unknown;
		try {
			value = JSON.parse(line);
		} catch {
			continue;
		}
		if (!record(value)) continue;
		const { schema, mission, slug, slice_sha256, plan_revision, reviewer, author, evidence, recorded_at } = value;
		if (schema !== 1 || typeof mission !== "string" || !mission.trim()
			|| typeof slug !== "string" || !slug.trim()
			|| typeof slice_sha256 !== "string" || !HEX64.test(slice_sha256)
			|| typeof plan_revision !== "string" || !HEX64.test(plan_revision)
			|| typeof reviewer !== "string" || !reviewer.trim()) continue;
		const authorName = typeof author === "string" && author.trim() !== "" ? author.trim() : undefined;
		out.push({
			schema: 1, mission: mission.trim(), slug: slug.trim(), slice_sha256, plan_revision, reviewer: reviewer.trim(),
			...(authorName === undefined ? {} : { author: authorName }),
			...(typeof evidence === "string" ? { evidence } : {}),
			...(typeof recorded_at === "string" ? { recorded_at } : {}),
		});
	}
	return out;
}

/**
 * Evaluate the repository's plan gate for one bead at fresh admission.
 * Absence never passes: every missing, stale, mismatched, red or self-reviewed input names a reason.
 */
export function evaluatePlanGate(input: PlanGateInput): PlanGateEvaluation {
	const repoRoot = resolve(input.repoRoot);
	const mission = input.mission;
	const reasons: string[] = [];
	const pushReason = (reason: string): void => {
		if (!reasons.includes(reason)) reasons.push(reason);
	};
	const metrics: string[] = [];

	// Current plan bytes: the slice digest and the observed plan revision both come from them.
	const planFull = resolve(repoRoot, input.planPath);
	const insideRepo = planFull === repoRoot || planFull.startsWith(repoRoot + sep);
	let planSha: string | null = null;
	let planText: string | null = null;
	if (!insideRepo) pushReason("PLAN_PATH_ESCAPES_ROOT");
	else {
		try {
			const bytes = readFileSync(planFull);
			planSha = sha256Hex(bytes);
			planText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		} catch {
			pushReason("PLAN_UNREADABLE");
		}
	}

	// Bead slice: external_ref `<mission>:<slug>` must name a parsed PlanItem slice of this plan.
	let slug: string | null = null;
	let sliceSha: string | null = null;
	const ref = (input.beadExternalRef ?? "").trim();
	const prefix = `${mission}:`;
	if (ref.startsWith(prefix)) {
		const candidate = ref.slice(prefix.length).trim();
		if (candidate !== "") slug = candidate;
	}
	if (slug === null) pushReason("SLICE_UNRESOLVED");
	else if (planText !== null) {
		let digests: Record<string, string> = {};
		try {
			digests = planSliceDigests(planText);
		} catch {
			digests = {};
		}
		sliceSha = digests[slug] ?? null;
		if (sliceSha === null) pushReason("SLICE_UNRESOLVED");
	}

	// Bound verdict via PLANVERDICT1's one shared predicate.
	let graphRevision: string | null = null;
	let scorerId = scorerIdentity(input.tuning);
	const recordRead = readPlanVerdictRecord(repoRoot);
	if (!recordRead.ok) pushReason(recordRead.reason);
	else {
		const record = recordRead.record;
		const score: MissionScore = {
			kind: "mission", repo: repoRoot, mission: record.mission, status: record.status,
			weighted_score: record.weighted_score, metrics: record.metrics,
		};
		const admission = readPlanVerdict({
			repoRoot,
			planPath: input.planPath,
			trackerIssuesPath: input.trackerIssuesPath ?? PLAN_TRACKER_ISSUES_REL,
			mission,
			score,
			tuning: input.tuning,
			expected: { mission: record.mission, planRev: record.plan_revision, graphRev: record.graph_revision, scorerId: record.scorer_id },
			paused: false,
		});
		graphRevision = admission.observed.graphRev;
		scorerId = admission.observed.scorerId;
		if (planSha === null && admission.observed.planRev !== null) planSha = admission.observed.planRev;
		for (const reason of admission.reasons) pushReason(reason);
		if (admission.admission !== "build" && admission.reasons.length === 0) pushReason("SCORE_UNKNOWN");
		if (record.status === "FAIL") {
			for (const name of Object.keys(record.metrics).sort()) {
				if (record.metrics[name]?.status === "FAIL" && !metrics.includes(name)) metrics.push(name);
			}
		}
	}

	// Non-author slice review at this revision. DS-2 / DEF-2 (verdict #182730): reviewer, recorded
	// author and admitting actor compare as normalized base seats (RoseSquirrel = RoseSquirrel-w1).
	if (slug !== null && sliceSha !== null && planSha !== null) {
		const candidates = readPlanReviewRecords(repoRoot).filter((record) => record.mission === mission && record.slug === slug);
		if (candidates.length === 0) pushReason("REVIEW_MISSING");
		else {
			const fresh = candidates.filter((record) => record.plan_revision === planSha && record.slice_sha256 === sliceSha);
			if (fresh.length === 0) pushReason("REVIEW_STALE");
			else {
				const valid = fresh.filter((record) => record.reviewer !== "" && !sameSeatIdentity(record.reviewer, input.seat)
					&& (record.author === undefined || !sameSeatIdentity(record.reviewer, record.author)));
				if (valid.length === 0) {
					const selfAdmit = fresh.some((record) => sameSeatIdentity(record.reviewer, input.seat));
					const selfReview = fresh.some((record) => record.author !== undefined && sameSeatIdentity(record.reviewer, record.author));
					if (selfAdmit) pushReason("REVIEW_SELF_ADMIT");
					if (selfReview) pushReason("REVIEW_SELF_REVIEW");
					if (!selfAdmit && !selfReview) pushReason("REVIEW_MISSING");
				}
			}
		}
	}

	const ok = reasons.length === 0;
	const detail = ok
		? `plan gate green: mission ${mission} slug ${slug ?? "(none)"} plan ${(planSha ?? "").slice(0, 12)} slice ${(sliceSha ?? "").slice(0, 12)}`
		: `plan gate refused: reasons: ${reasons.join(", ")}${metrics.length > 0 ? `; failing metrics: ${metrics.join(", ")}` : ""}`;
	return {
		ok, mission, slug, planRevision: planSha, graphRevision, scorerId, sliceSha256: sliceSha,
		reasons, metrics, detail,
	};
}

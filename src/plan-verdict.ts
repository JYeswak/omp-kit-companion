/**
 * PLANVERDICT1 (ompkit-1ra0d.252.1): revision-bound planning-score verdict reader.
 *
 * Binds one admission interpretation to the configured plan revision, the
 * tracker graph revision, and the scorer/policy identity. The recorded
 * PASS/FAIL/UNKNOWN status is preserved separately from the admission
 * decision: only a PASS verdict whose observed binding matches the approved
 * binding admits build work. Missing, stale, or mismatched evidence permits
 * planning-only work and never resumes an explicit pause. Absence of FAIL is
 * not admission: UNKNOWN is never a PASS waiver.
 *
 * Read-only: this module never alters thresholds, weights, or stages, and it
 * performs no tracker writes, replay execution, or diagnostic scoring.
 */
import { readFileSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";
import { sha256Hex } from "./self-replay-receipt.ts";
import type { MissionScore, PlanningScoreTuning, PlanningStatus } from "./planning-score.ts";

/** Bumped when the binding computation changes; part of the scorer identity. */
export const PLAN_VERDICT_READER_VERSION = 1;

/** Bumped when the start-gate computation changes; not part of the scorer identity. */
export const PLAN_START_GATE_VERSION = 1;

export type PlanVerdictExpectation = {
	mission: string;
	/** sha256 of the approved plan file bytes. */
	planRev: string;
	/** sha256 of the approved tracker graph bytes (issues.jsonl). */
	graphRev: string;
	/** scorerIdentity() of the approved tuning. */
	scorerId: string;
};

/** Stable identity of the scorer/policy that produced a verdict. */
export function scorerIdentity(tuning: PlanningScoreTuning): string {
	return sha256Hex(JSON.stringify({ v: PLAN_VERDICT_READER_VERSION, targets: tuning.targets, weights: tuning.weights }));
}

export type PlanVerdictInput = {
	/** Allowed root; planPath and trackerIssuesPath must resolve inside it. */
	repoRoot: string;
	/** Plan file, absolute or relative to repoRoot. */
	planPath: string;
	/** Tracker graph file (issues.jsonl), absolute or relative to repoRoot. */
	trackerIssuesPath: string;
	/** Configured mission this verdict is read for. */
	mission: string;
	/** Recorded configured-mission verdict. */
	score: MissionScore;
	/** Scorer/policy that produced the verdict. */
	tuning: PlanningScoreTuning;
	/** Approved binding the observed revisions are checked against. */
	expected: PlanVerdictExpectation;
	/** Explicit owner pause state; a pause is never resumed by admission. */
	paused: boolean;
};

export type PlanVerdictAdmission = {
	/** The recorded verdict status, preserved verbatim (UNKNOWN for phantom/missing). */
	status: PlanningStatus;
	/** Build work only on a matching PASS; everything else is planning-only. */
	admission: "build" | "planning-only";
	observed: { mission: string; planRev: string | null; graphRev: string | null; scorerId: string };
	expected: PlanVerdictExpectation;
	/** Sorted names of FAIL-status metrics in the recorded score; empty when none failed. */
	failing: string[];
	reasons: string[];
};

/** Sorted FAIL-status metric names in the recorded score; [] when the shape is absent. */
function failingMetrics(score: MissionScore): string[] {
	if (score === null || typeof score !== "object" || !("metrics" in score)) return [];
	const metrics: unknown = score.metrics;
	if (metrics === null || typeof metrics !== "object" || Array.isArray(metrics)) return [];
	const names: string[] = [];
	for (const [name, metric] of Object.entries(metrics)) {
		if (metric !== null && typeof metric === "object" && "status" in metric && metric.status === "FAIL") names.push(name);
	}
	return names.sort();
}

export type PlanStartGate = { ok: true } | { ok: false; code: "PLAN_GATE_RED"; detail: string; remediation: string };

/**
 * PLANSTART1 (ompkit-1ra0d.252.2): project-add and goal-delivery side effects
 * consume the shared bound PLANVERDICT1 admission. Only a build admission
 * admits the intended scoped operation; anything else refuses PLAN_GATE_RED
 * naming every failing metric, or every blocking reason when no metric failed.
 * Pure predicate: nothing is registered, written, started, or sent.
 */
export function planStartGate(verdict: PlanVerdictAdmission): PlanStartGate {
	if (verdict.admission === "build") return { ok: true };
	const failing = [...verdict.failing].sort();
	const detail = failing.length > 0
		? `planning admission is ${verdict.status} (failing: ${failing.join(", ")})`
		: `planning admission is ${verdict.status} (${verdict.reasons.length > 0 ? verdict.reasons.join(", ") : "no build admission"})`;
	return {
		ok: false,
		code: "PLAN_GATE_RED",
		detail,
		remediation: "Fix the failing metric(s) or re-approve the plan, then retry; nothing was registered or sent.",
	};
}

function confine(repoRoot: string, raw: string): string | null {
	const root = resolve(repoRoot);
	const resolved = resolve(root, raw);
	if (resolved !== root && !resolved.startsWith(root + sep)) return null;
	if (isAbsolute(raw) && resolved !== resolve(raw)) return null;
	return resolved;
}

function shaFile(path: string): string | null {
	try {
		return sha256Hex(readFileSync(path));
	} catch {
		return null;
	}
}

/**
 * Read the configured mission verdict and bind it to the observed revisions.
 * Pure read/compare: no thresholds, weights, or stages are altered.
 */
export function readPlanVerdict(input: PlanVerdictInput): PlanVerdictAdmission {
	const reasons: string[] = [];
	const observedScorer = scorerIdentity(input.tuning);
	const observed = { mission: input.mission, planRev: null as string | null, graphRev: null as string | null, scorerId: observedScorer };

	// Phantom mission: the recorded verdict or the approved binding names a
	// different mission, so there is no configured-mission verdict to bind.
	if (input.score.mission !== input.mission || input.expected.mission !== input.mission) {
		reasons.push("PHANTOM_MISSION");
		return { status: "UNKNOWN", admission: "planning-only", observed, expected: input.expected, failing: [], reasons };
	}

	const planResolved = confine(input.repoRoot, input.planPath);
	const graphResolved = confine(input.repoRoot, input.trackerIssuesPath);
	if (planResolved === null) reasons.push("PLAN_PATH_ESCAPES_ROOT");
	else {
		observed.planRev = shaFile(planResolved);
		if (observed.planRev === null) reasons.push("PLAN_UNREADABLE");
		else if (observed.planRev !== input.expected.planRev) reasons.push("STALE_PLAN");
	}
	if (graphResolved === null) reasons.push("GRAPH_PATH_ESCAPES_ROOT");
	else {
		observed.graphRev = shaFile(graphResolved);
		if (observed.graphRev === null) reasons.push("GRAPH_UNREADABLE");
		else if (observed.graphRev !== input.expected.graphRev) reasons.push("STALE_GRAPH");
	}
	if (observedScorer !== input.expected.scorerId) reasons.push("SCORER_MISMATCH");

	// The recorded status is preserved, never upgraded: only an intact PASS
	// binding admits build work. UNKNOWN is not a PASS waiver.
	const status: PlanningStatus = input.score.status;
	if (input.paused) reasons.push("PAUSED");
	else if (status === "FAIL") reasons.push("SCORE_FAIL");
	else if (status === "UNKNOWN") reasons.push("SCORE_UNKNOWN");
	else if (status === "NOT_APPLICABLE") reasons.push("SCORE_NOT_APPLICABLE");

	const admission: "build" | "planning-only" =
		!input.paused && status === "PASS" && reasons.length === 0 ? "build" : "planning-only";
	return { status, admission, observed, expected: input.expected, failing: failingMetrics(input.score), reasons };
}

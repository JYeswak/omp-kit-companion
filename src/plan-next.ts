/**
 * PLANNEXT1 (ompkit-1ra0d.252.3): next-build-unit gate consuming the bound verdict.
 *
 * After a goal is delivered, the existing next-build-unit boundary re-reads the
 * revision-bound PLANVERDICT1 verdict (readPlanVerdict at the current plan/graph
 * revisions, never a cached earlier read) and admits the next unit only while
 * that verdict still admits build work and no plan amendment since approval
 * affects the unit. A red, stale, or missing admission stops further units; the
 * current work quiesces safely with edits and leases preserved, evidence
 * transferred, and an explicit pause. An unknown amendment impact is
 * fail-closed: it is never silently unaffected.
 *
 * This module is a shared predicate only. It schedules nothing, owns no roles,
 * and performs no writes, kills, publications, assignments, or rewrites: the
 * quiesce plan is data for the existing boundary owner, and the forbidden list
 * names the effects the owner must not produce while quiescing.
 */
import type { PlanVerdictAdmission } from "./plan-verdict.ts";
import type { PlanningStatus } from "./planning-score.ts";

/** Bumped when the gate computation changes. */
export const PLAN_NEXT_GATE_VERSION = 1;

/** Amendment impact since approval on the affected unit. Unknown is fail-closed. */
export type AmendmentImpact = "none" | "affected" | "unknown";

export type PlanNextInput = {
	/** Bound verdict re-read at this boundary; never a cached earlier read. */
	verdict: PlanVerdictAdmission;
	/** Impact of plan amendments since approval on the affected unit. */
	amendmentImpact: AmendmentImpact;
};

/** Safe-stop effects: what quiescing preserves and does, and what it must never do. */
export type QuiescePlan = {
	preserveEdits: true;
	preserveLeases: true;
	transferEvidence: true;
	explicitPause: true;
	forbidden: readonly ["destructive-kill", "automatic-publication", "observer-assignment", "goal-rewrite"];
};

export type PlanNextDecision = {
	/** True only for a build admission with no amendment impact. */
	proceed: boolean;
	/** The consumed verdict admission, echoed. */
	admission: "build" | "planning-only";
	/** The consumed verdict status, echoed. */
	verdictStatus: PlanningStatus;
	/** Gate reasons for this boundary decision. Empty exactly when proceed is true. */
	reasons: string[];
	/** Safe-stop plan; non-null exactly when proceed is false. */
	quiesce: QuiescePlan | null;
};

const QUIESCE: QuiescePlan = {
	preserveEdits: true,
	preserveLeases: true,
	transferEvidence: true,
	explicitPause: true,
	forbidden: ["destructive-kill", "automatic-publication", "observer-assignment", "goal-rewrite"],
};

/**
 * Decide the next build unit at the boundary after goal delivery. Pure
 * predicate: no thresholds are altered and nothing is written, killed,
 * published, assigned, or rewritten.
 */
export function planNextUnit(input: PlanNextInput): PlanNextDecision {
	const reasons: string[] = [];
	if (input.verdict.admission !== "build") reasons.push("ADMISSION_NOT_BUILD");
	if (input.amendmentImpact === "unknown") reasons.push("AMENDMENT_UNKNOWN");
	else if (input.amendmentImpact === "affected") reasons.push("AMENDMENT_AFFECTED");
	if (reasons.length === 0) {
		return {
			proceed: true,
			admission: input.verdict.admission,
			verdictStatus: input.verdict.status,
			reasons,
			quiesce: null,
		};
	}
	return {
		proceed: false,
		admission: input.verdict.admission,
		verdictStatus: input.verdict.status,
		reasons,
		quiesce: QUIESCE,
	};
}

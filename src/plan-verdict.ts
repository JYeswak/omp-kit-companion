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
import { isAbsolute, resolve, sep } from "node:path";
import { readBoundedFile } from "./external-pack.ts";
import { readLocalArtifact } from "./kitlib/artifact.ts";
import { record } from "./mcp-sources.ts";
import { planSliceDigests } from "./planning-convert.ts";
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
	/** Digest of the versioned mission graph, not the entire tracker export. */
	graphRev: string;
	graph?: PlanGraphBinding;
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
	graphFindings?: string[];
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

const PLAN_BYTES = 1_048_576;
const TRACKER_BYTES = 64 * PLAN_BYTES;
const FIELDS = ["external_ref", "dependencies", "acceptance_criteria"] as const;
const HEX64 = /^[a-f0-9]{64}$/;
type PlanGraphRow = { id: string } & Record<typeof FIELDS[number], string>;
export type PlanGraphBinding = { version: 1; rows: PlanGraphRow[] };
type PlanGraphObservation = { binding: PlanGraphBinding; revision: string; scopeFindings: string[]; beads: Record<string, unknown>[] };
export type BoundPlan = { text: string; revision: string };
export type PlanSnapshot = { plan: BoundPlan; graph: PlanGraphObservation };

export function readBoundPlan(repoRoot: string, planPath: string): BoundPlan {
	const { bytes, sha256 } = readLocalArtifact(resolve(repoRoot, planPath), { allowedRoot: repoRoot, maxBytes: PLAN_BYTES });
	return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), revision: sha256 };
}

export function parseTrackerRows(text: string): Record<string, unknown>[] {
	const rows: Record<string, unknown>[] = [];
	let line = 0;
	for (const raw of text.split("\n")) {
		line++;
		if (!raw.trim()) continue;
		const row: unknown = JSON.parse(raw);
		if (!record(row)) throw new Error(`invalid tracker object on line ${line}`);
		rows.push(row);
	}
	return rows;
}

function exactString(value: unknown): value is string {
	return typeof value === "string" && value !== "" && value === value.trim();
}

export function scopedPlanGraph(mission: string, slices: readonly string[], rows: readonly Record<string, unknown>[]): PlanGraphObservation {
	const prefix = mission + ":";
	const expected = new Set(slices.map(slug => prefix + slug));
	const seen = new Set<string>();
	const byId = new Map<string, number>();
	for (const row of rows) if (exactString(row.id)) byId.set(row.id, (byId.get(row.id) ?? 0) + 1);
	const scoped: PlanGraphRow[] = [];
	const beads: Record<string, unknown>[] = [];
	const scopeFindings: string[] = [];
	for (const row of rows) {
		const ref = row.external_ref;
		if (typeof ref !== "string" || !ref.startsWith(prefix)) continue;
		const id = row.id;
		if (!exactString(id) || byId.get(id) !== 1) throw new Error(`${ref}: missing or duplicate native ID ${String(id)}`);
		if (!exactString(ref) || seen.has(ref)) throw new Error(`${id}: invalid or duplicate external_ref ${ref}`);
		seen.add(ref);
		if (!expected.delete(ref)) scopeFindings.push(`${id} external_ref ${ref} has no planned slice`);
		if (typeof row.acceptance_criteria !== "string" || !row.acceptance_criteria.trim())
			throw new Error(`${id} acceptance_criteria is missing`);
		const acceptance = row.acceptance_criteria.split("\n")
			.map(line => line.startsWith("- [x] ") || line.startsWith("- [X] ") ? "- [ ] " + line.slice(6) : line).join("\n");
		if (row.dependencies !== undefined && !Array.isArray(row.dependencies)) throw new Error(`${id} dependencies are invalid`);
		const dependencies: string[] = [];
		for (const edge of row.dependencies ?? []) {
			if (!record(edge) || edge.issue_id !== id || !exactString(edge.depends_on_id))
				throw new Error(`${id} dependencies contain a misbound edge`);
			dependencies.push(edge.depends_on_id);
		}
		scoped.push({ id, external_ref: sha256Hex(ref), dependencies: sha256Hex(JSON.stringify(dependencies.sort())),
			acceptance_criteria: sha256Hex(acceptance) });
		beads.push(row);
	}
	for (const ref of expected) scopeFindings.push(`${ref} missing planned row`);
	const binding: PlanGraphBinding = { version: 1, rows: scoped.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0) };
	return { binding, revision: sha256Hex(JSON.stringify(binding)), scopeFindings: scopeFindings.sort(), beads };
}

export function readScopedPlanGraph(repoRoot: string, path: string, mission: string, slices: readonly string[]): PlanGraphObservation {
	const graph = confine(repoRoot, path);
	if (graph === null) throw new Error("GRAPH_PATH_ESCAPES_ROOT");
	let rows: Record<string, unknown>[];
	try {
		const bytes = readBoundedFile(graph, TRACKER_BYTES, "tracker graph");
		rows = parseTrackerRows(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
	} catch (error) {
		throw new Error("GRAPH_UNREADABLE", { cause: error });
	}
	return scopedPlanGraph(mission, slices, rows);
}

export function validGraphBinding(value: unknown, revision: string): value is PlanGraphBinding {
	if (!record(value) || value.version !== 1 || !Array.isArray(value.rows) || value.rows.length === 0) return false;
	let previous = "";
	for (const row of value.rows) {
		if (!record(row) || !exactString(row.id) || row.id <= previous || Object.keys(row).length !== FIELDS.length + 1
			|| FIELDS.some(field => typeof row[field] !== "string" || !HEX64.test(row[field]))) return false;
		previous = row.id;
	}
	return sha256Hex(JSON.stringify(value)) === revision;
}

function graphChanges(old: PlanGraphBinding, graph: PlanGraphBinding): string[] {
	const previous = new Map(old.rows.map(row => [row.id, row]));
	const changes: string[] = [];
	for (const row of graph.rows) {
		const prior = previous.get(row.id);
		if (prior === undefined) changes.push(`${row.id} added`);
		else for (const field of FIELDS) if (row[field] !== prior[field]) changes.push(`${row.id} ${field} changed`);
		previous.delete(row.id);
	}
	for (const id of previous.keys()) changes.push(`${id} removed`);
	return changes;
}

/**
 * Read the configured mission verdict and bind it to the observed revisions.
 * Pure read/compare: no thresholds, weights, or stages are altered.
 */
export function readPlanVerdict(input: PlanVerdictInput, planSnapshot?: BoundPlan): PlanVerdictAdmission {
	const reasons: string[] = [];
	const observedScorer = scorerIdentity(input.tuning);
	const observed = { mission: input.mission, planRev: null as string | null, graphRev: null as string | null, scorerId: observedScorer };

	// Phantom mission: the recorded verdict or the approved binding names a
	// different mission, so there is no configured-mission verdict to bind.
	if (input.score.mission !== input.mission || input.expected.mission !== input.mission) {
		reasons.push("PHANTOM_MISSION");
		return { status: "UNKNOWN", admission: "planning-only", observed, expected: input.expected, failing: [], reasons };
	}

	let slices: string[] | undefined;
	const graphFindings: string[] = [];
	const planResolved = confine(input.repoRoot, input.planPath);
	if (planResolved === null) reasons.push("PLAN_PATH_ESCAPES_ROOT");
	else {
		try {
			const plan = planSnapshot ?? readBoundPlan(input.repoRoot, planResolved);
			observed.planRev = plan.revision;
			slices = Object.keys(planSliceDigests(plan.text));
			if (observed.planRev !== input.expected.planRev) reasons.push("STALE_PLAN");
		} catch {
			reasons.push("PLAN_UNREADABLE");
		}
	}
	const graph = input.expected.graph;
	if (graph === undefined) {
		const graphResolved = confine(input.repoRoot, input.trackerIssuesPath);
		if (graphResolved === null) reasons.push("GRAPH_PATH_ESCAPES_ROOT");
		else {
			try {
				observed.graphRev = sha256Hex(readBoundedFile(graphResolved, TRACKER_BYTES, "tracker graph"));
				if (observed.graphRev !== input.expected.graphRev) reasons.push("STALE_GRAPH");
				else reasons.push("GRAPH_REQUIRES_REGRADE");
			} catch {
				reasons.push("GRAPH_UNREADABLE");
			}
		}
	}
	else if (!validGraphBinding(graph, input.expected.graphRev)) reasons.push("GRAPH_BINDING_INVALID");
	else if (slices !== undefined) {
		try {
			const current = readScopedPlanGraph(input.repoRoot, input.trackerIssuesPath, input.mission, slices);
			observed.graphRev = current.revision;
			if (current.revision !== input.expected.graphRev) {
				reasons.push("STALE_GRAPH");
				graphFindings.push(...graphChanges(graph, current.binding));
			}
			if (current.scopeFindings.length > 0) {
				reasons.push("GRAPH_SCOPE_INVALID");
				graphFindings.push(...current.scopeFindings);
			}
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			if (detail === "GRAPH_UNREADABLE" || detail === "GRAPH_PATH_ESCAPES_ROOT") reasons.push(detail);
			else {
				reasons.push("GRAPH_SCOPE_INVALID");
				graphFindings.push(detail);
			}
		}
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
	return { status, admission, observed, expected: input.expected, failing: failingMetrics(input.score), reasons,
		...(graphFindings.length ? { graphFindings } : {}) };
}

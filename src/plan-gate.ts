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
 *  - `.omp/plan-verdicts/`: one planning-score receipt per configured mission, written by
 *    `omp-kit planning score --repo PATH --record` through `recordPlanVerdict`.
 *  - `.omp/plan-reviews.jsonl`: one slice review record per line.
 *
 * DS-2: the review's reviewer is neither the recorded plan author nor the admitting actor.
 */
import { lstatSync, mkdirSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ArtifactError } from "./kitlib/artifact.ts";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { record } from "./mcp-sources.ts";
import { readBoundPlan, readPlanVerdict, readScopedPlanGraph, scorerIdentity, validGraphBinding, type BoundPlan, type PlanGraphBinding, type PlanSnapshot } from "./plan-verdict.ts";
import { planSliceDigests, sameSeatIdentity } from "./planning-convert.ts";
import { sha256Hex } from "./self-replay-receipt.ts";
import type { MissionScore, PlanningMetric, PlanningScoreTuning, PlanningStatus } from "./planning-score.ts";

export const PLAN_VERDICT_RECORD_REL = join(".omp", "plan-verdict.json");
export const PLAN_REVIEWS_REL = join(".omp", "plan-reviews.jsonl");
export const PLAN_TRACKER_ISSUES_REL = join(".beads", "issues.jsonl");

export type PlanConfigEntry = { mission: string; planPath: string; reviews: string | null; source: string; firstCommit?: string | null };

function safeRegistryMission(value: string): boolean {
	return value !== "" && value === value.trim() && !["/", "\\", "..", ":", "\0"].some(part => value.includes(part));
}

/** [plan] is the legacy/default selector; [plans.<mission>] adds exact mission entries. */
export function readPlanRegistry(repo: string, override: string | null, home: string): { primary: PlanConfigEntry; missions: Map<string, PlanConfigEntry> } | null {
	const source = override ?? join(repo, ".omp", "plan.toml");
	let text: string;
	try {
		text = readBoundPlan(override ? dirname(source) : repo, source).text;
	} catch (error) {
		if (error instanceof ArtifactError && error.code === "MISSING") {
			if (!override) return null;
			throw new Error("Plan config not found: " + source);
		}
		throw error;
	}
	const parsed = Bun.TOML.parse(text);
	if (!record(parsed) || (!record(parsed.plan) && !record(parsed.plans))) throw new Error(`Plan config has no [plan] or [plans] table: ${source}`);
	if ((parsed.plan !== undefined && !record(parsed.plan)) || (parsed.plans !== undefined && !record(parsed.plans)))
		throw new Error(`Invalid plan table: ${source}`);
	const pathInside = (path: string) => {
		const absolute = path.startsWith("~/") ? resolve(home, path.slice(2)) : resolve(repo, path);
		const rel = relative(repo, absolute);
		return rel && rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel) ? rel : null;
	};
	const entry = (mission: string, value: Record<string, unknown>): PlanConfigEntry => {
		if (!safeRegistryMission(mission)) throw new Error(`Invalid mission name ${mission}: ${source}`);
		const planPath = typeof value.path === "string" ? pathInside(value.path.trim()) : null;
		if (!planPath) throw new Error(`Plan path is missing or outside the repository for ${mission}: ${source}`);
		const reviews = typeof value.reviews === "string" ? pathInside(value.reviews.trim()) : null;
		const firstCommit = Object.hasOwn(value, "first_commit") ? (typeof value.first_commit === "string" ? value.first_commit.trim() || null : null) : undefined;
		return { mission, planPath, reviews, source, firstCommit };
	};
	const plan = record(parsed.plan) ? parsed.plan : { path: "ROADMAP.md" };
	const primary = entry(typeof plan.name === "string" ? plan.name.trim() || "plan" : "plan", plan);
	const missions = new Map([[primary.mission, primary]]);
	for (const [mission, value] of Object.entries(parsed.plans ?? {})) {
		if (!record(value) || missions.has(mission)) throw new Error(`Invalid or duplicate plan entry for ${mission}: ${source}`);
		missions.set(mission, entry(mission, value));
	}
	return { primary, missions };
}

export function planVerdictPath(mission: string): string {
	if (!safeRegistryMission(mission)) throw new Error(`Invalid plan verdict mission: ${mission}`);
	return join(".omp", "plan-verdicts", `${sha256Hex(mission)}.json`);
}

/** The recorded planning-score verdict bound to the plan, tracker graph and scorer it judged. */
export type PlanVerdictRecord = {
	mission: string;
	status: PlanningStatus;
	weighted_score: number | null;
	metrics: Record<string, PlanningMetric>;
	/** sha256 of the approved plan file bytes. */
	plan_revision: string;
	/** sha256 of the approved mission graph. */
	graph_revision: string;
	/** scorerIdentity() of the tuning that produced the verdict. */
	scorer_id: string;
	/** Planning-process version the plan was scored under. */
	process_version?: string;
	recorded_at: string;
} & ({ schema: 1; graph?: never } | { schema: 2; graph: PlanGraphBinding });

/** One recorded non-author plan review bound to a bead's slice of the plan revision it read. */
export type PlanReviewRecord = {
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
} & ({ schema: 1; bead_id?: never } | { schema: 2; bead_id: string });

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
	/** The requested native bead ID (pipeline ledger's bead); schema-2 reviews bind to it. */
	beadId: string | null;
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
 * per-mission receipt. Missing or invalid scope cannot replace a receipt.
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
	snapshot?: PlanSnapshot;
}): PlanVerdictRecord {
	const repoRoot = resolve(input.repoRoot);
	if (input.score.mission !== input.mission) throw new Error("PHANTOM_MISSION");
	const plan = input.snapshot?.plan ?? readBoundPlan(repoRoot, input.planPath);
	const graph = input.snapshot?.graph ?? readScopedPlanGraph(repoRoot, input.trackerIssuesPath, input.mission, Object.keys(planSliceDigests(plan.text)));
	if (graph.scopeFindings.length > 0) throw new Error(`GRAPH_SCOPE_INVALID: ${graph.scopeFindings.join("; ")}`);
	const record: PlanVerdictRecord = {
		schema: 2,
		mission: input.mission,
		status: input.score.status,
		weighted_score: input.score.weighted_score,
		metrics: JSON.parse(JSON.stringify(input.score.metrics)) as Record<string, PlanningMetric>,
		plan_revision: plan.revision,
		graph_revision: graph.revision,
		graph: graph.binding,
		scorer_id: scorerIdentity(input.tuning),
		...(input.processVersion === undefined ? {} : { process_version: input.processVersion }),
		recorded_at: input.recordedAt ?? new Date().toISOString(),
	};
	const path = join(repoRoot, planVerdictPath(input.mission));
	for (const dir of [join(repoRoot, ".omp"), dirname(path)]) {
		try { mkdirSync(dir); } catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
		if (!lstatSync(dir).isDirectory()) throw new Error(`Unsafe plan verdict directory: ${dir}`);
	}
	atomicReplaceBytes(path, new TextEncoder().encode(`${JSON.stringify(record, null, 2)}\n`), { mode: 0o644, durability: "none" });
	return record;
}

export function readPlanVerdictRecord(repoRoot: string, selected?: string): { ok: true; record: PlanVerdictRecord } | { ok: false; reason: "VERDICT_MISSING" | "VERDICT_INVALID"; detail: string } {
	let rel = selected === undefined ? PLAN_VERDICT_RECORD_REL : planVerdictPath(selected);
	let text: string;
	try {
		try {
			text = readBoundPlan(repoRoot, rel).text;
		} catch (error) {
			if (!(error instanceof ArtifactError && error.code === "MISSING") || selected === undefined) throw error;
			rel = PLAN_VERDICT_RECORD_REL;
			text = readBoundPlan(repoRoot, rel).text;
		}
	} catch (error) {
		if (error instanceof ArtifactError && error.code === "MISSING") return { ok: false, reason: "VERDICT_MISSING", detail: `${rel} is absent` };
		return { ok: false, reason: "VERDICT_INVALID", detail: `${rel} is unreadable: ${error instanceof Error ? error.message : String(error)}` };
	}
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return { ok: false, reason: "VERDICT_INVALID", detail: `${rel} is not valid JSON` };
	}
	if (!record(value)) return { ok: false, reason: "VERDICT_INVALID", detail: `${rel} is not an object` };
	const { schema, mission, status, weighted_score, metrics, plan_revision, graph_revision, scorer_id, process_version, recorded_at, graph } = value;
	const metricsValid = record(metrics) && Object.values(metrics).every((metric) => record(metric) && typeof metric.status === "string"
		&& PLANNING_STATUSES.includes(metric.status as PlanningStatus));
	if (schema !== (rel === PLAN_VERDICT_RECORD_REL ? 1 : 2) || typeof mission !== "string" || !safeRegistryMission(mission)
		|| typeof status !== "string" || !PLANNING_STATUSES.includes(status as PlanningStatus)
		|| !(weighted_score === null || (typeof weighted_score === "number" && Number.isFinite(weighted_score)))
		|| !metricsValid
		|| typeof plan_revision !== "string" || !HEX64.test(plan_revision)
		|| typeof graph_revision !== "string" || !HEX64.test(graph_revision)
		|| typeof scorer_id !== "string" || !scorer_id.trim()
		|| (process_version !== undefined && (typeof process_version !== "string" || !process_version.trim()))
		|| typeof recorded_at !== "string" || !recorded_at.trim())
		return { ok: false, reason: "VERDICT_INVALID", detail: `${rel} does not match the plan-verdict record schema` };
	const base = { mission, status: status as PlanningStatus, weighted_score: weighted_score as number | null,
		metrics: metrics as Record<string, PlanningMetric>, plan_revision, graph_revision, scorer_id,
		...(process_version === undefined ? {} : { process_version }), recorded_at };
	if (schema === 1) return { ok: true, record: { ...base, schema } };
	if (!validGraphBinding(graph, graph_revision)) return { ok: false, reason: "VERDICT_INVALID", detail: `${rel} has an invalid mission graph binding` };
	return { ok: true, record: { ...base, schema: 2, graph } };
}

/** Read valid slice review records; an absent file is no records and an unparsable line is skipped. */
export function readPlanReviewRecords(repoRoot: string): PlanReviewRecord[] {
	let text: string;
	try {
		text = readBoundPlan(resolve(repoRoot), PLAN_REVIEWS_REL).text;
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
		const { schema, mission, slug, slice_sha256, plan_revision, reviewer, author, evidence, recorded_at, bead_id } = value;
		if ((schema !== 1 && schema !== 2) || typeof mission !== "string" || !mission.trim()
			|| typeof slug !== "string" || !slug.trim()
			|| typeof slice_sha256 !== "string" || !HEX64.test(slice_sha256)
			|| typeof plan_revision !== "string" || !HEX64.test(plan_revision)
			|| typeof reviewer !== "string" || !reviewer.trim()) continue;
		const authorName = typeof author === "string" && author.trim() !== "" ? author.trim() : undefined;
		if (schema === 2 && (typeof bead_id !== "string" || !bead_id || bead_id !== bead_id.trim())) continue;
		out.push({
			...(schema === 1 ? { schema } : { schema, bead_id: bead_id as string }),
			mission: mission.trim(), slug: slug.trim(), slice_sha256, plan_revision, reviewer: reviewer.trim(),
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
	let mission = input.mission;
	let planPath = input.planPath;
	const reasons: string[] = [];
	const pushReason = (reason: string): void => {
		if (!reasons.includes(reason)) reasons.push(reason);
	};
	const metrics: string[] = [];
	const findings: string[] = [];
	const ref = input.beadExternalRef ?? "";
	const separator = ref.indexOf(":");
	const selectedMission = separator < 0 ? "" : ref.slice(0, separator);
	try {
		const registry = readPlanRegistry(repoRoot, null, process.env.HOME ?? "");
		if (registry !== null) {
			const selected = registry.missions.get(selectedMission);
			if (selected === undefined) pushReason("SLICE_UNRESOLVED");
			else ({ mission, planPath } = selected);
		}
	} catch (error) {
		pushReason("PLAN_CONFIG_INVALID");
		findings.push(error instanceof Error ? error.message : String(error));
	}
	// Current plan bytes provide both the slice digest and the plan revision.
	const planFull = resolve(repoRoot, planPath);
	const insideRepo = planFull === repoRoot || planFull.startsWith(repoRoot + sep);
	let planSha: string | null = null;
	let plan: BoundPlan | undefined;
	if (!insideRepo) pushReason("PLAN_PATH_ESCAPES_ROOT");
	else {
		try {
			plan = readBoundPlan(repoRoot, planFull);
			planSha = plan.revision;
		} catch {
			pushReason("PLAN_UNREADABLE");
		}
	}

	// Bead slice: external_ref `<mission>:<slug>` must name a parsed PlanItem slice of this plan.
	let slug: string | null = null;
	let sliceSha: string | null = null;
	if (selectedMission === mission && !reasons.includes("PLAN_CONFIG_INVALID")) {
		const candidate = ref.slice(separator + 1);
		if (candidate !== "" && candidate === candidate.trim()) slug = candidate;
	}
	if (slug === null) pushReason("SLICE_UNRESOLVED");
	else if (plan !== undefined) {
		let digests: Record<string, string> = {};
		try {
			digests = planSliceDigests(plan.text);
		} catch {
			digests = {};
		}
		sliceSha = Object.hasOwn(digests, slug) ? digests[slug]! : null;
		if (sliceSha === null) pushReason("SLICE_UNRESOLVED");
	}

	// Bound verdict via PLANVERDICT1's one shared predicate.
	let graphRevision: string | null = null;
	let scorerId = scorerIdentity(input.tuning);
	const recordRead = safeRegistryMission(mission) ? readPlanVerdictRecord(repoRoot, mission) : null;
	const binding = recordRead?.ok ? recordRead.record.graph : undefined;
	if (recordRead === null) pushReason("SLICE_UNRESOLVED");
	else if (!recordRead.ok) pushReason(recordRead.reason);
	else {
		const record = recordRead.record;
		const score: MissionScore = {
			kind: "mission", repo: repoRoot, mission: record.mission, status: record.status,
			weighted_score: record.weighted_score, metrics: record.metrics,
		};
		const admission = readPlanVerdict({
			repoRoot,
			planPath,
			trackerIssuesPath: input.trackerIssuesPath ?? PLAN_TRACKER_ISSUES_REL,
			mission,
			score,
			tuning: input.tuning,
			expected: { mission: record.mission, planRev: record.plan_revision, graphRev: record.graph_revision, scorerId: record.scorer_id,
				...(binding === undefined ? {} : { graph: binding }) },
			paused: false,
		}, plan);
		graphRevision = admission.observed.graphRev;
		scorerId = admission.observed.scorerId;
		if (planSha === null && admission.observed.planRev !== null) planSha = admission.observed.planRev;
		for (const reason of admission.reasons) pushReason(reason);
		findings.push(...(admission.graphFindings ?? []));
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
			const requestedBead = typeof input.beadId === "string" && input.beadId.trim() !== "" ? input.beadId.trim() : null;
			const refDigest = sha256Hex(ref);
			const tracked = binding?.rows.find(row => row.external_ref === refDigest)?.id;
			const fresh = candidates.filter((record) => {
				if (record.slice_sha256 !== sliceSha) return false;
				if (requestedBead === null || tracked !== requestedBead) return false;
				return record.schema === 1 ? record.plan_revision === planSha : record.bead_id === requestedBead;
			});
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
		: `plan gate refused: reasons: ${reasons.join(", ")}${metrics.length > 0 ? `; failing metrics: ${metrics.join(", ")}` : ""}`
			+ (findings.length > 0 ? `; ${findings.join("; ")}` : "");
	return {
		ok, mission, slug, planRevision: planSha, graphRevision, scorerId, sliceSha256: sliceSha,
		reasons, metrics, detail,
	};
}

/**
 * SLICEREVIEWWRITER1: one native schema-2 writer for `.omp/plan-reviews.jsonl`.
 *
 * It appends the row from plan-adoption step 3 with both digests derived from
 * the exact reviewed plan bytes, checks the bead's `external_ref` is
 * `<mission>:<slug>`, and refuses self-review, duplicate rows and stale
 * caller-supplied digests before touching the file. The existing schema-1
 * residue and every non-review file stay untouched; plan-gate/lvx48z.20
 * remains a read-only consumer.
 */
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { ArtifactError, readLocalArtifact } from "./kitlib/artifact.ts";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { PLAN_REVIEWS_REL, PLAN_TRACKER_ISSUES_REL, readPlanRegistry, readPlanReviewRecords } from "./plan-gate.ts";
import { isSlug, planSliceDigests, sameSeatIdentity } from "./planning-convert.ts";
import { parseTrackerRows, readBoundPlan } from "./plan-verdict.ts";

export type PlanReviewRow = {
	schema: 2;
	mission: string;
	slug: string;
	bead_id: string;
	slice_sha256: string;
	plan_revision: string;
	author: string;
	reviewer: string;
	evidence: string;
	recorded_at: string;
};

export type PlanReviewAppendInput = {
	repoRoot: string;
	mission: string;
	slug: string;
	beadId: string;
	author: string;
	reviewer: string;
	evidence: string;
	recordedAt?: string;
	/** Optional expected digests: a mismatch refuses stale reviewed bytes. */
	expectedSliceSha256?: string;
	expectedPlanRevision?: string;
	home?: string;
};

export type PlanReviewAppendResult =
	| { ok: true; row: PlanReviewRow; line: string; path: string; relPath: string }
	| { ok: false; code: string; message: string; remediation: string };

const MAX_EVIDENCE_BYTES = 1 << 20;
const MAX_REVIEWS_BYTES = 16 << 20;
const MAX_TRACKER_BYTES = 64 << 20;
const HEX64 = /^[a-f0-9]{64}$/;

function refuse(code: string, message: string, remediation: string): PlanReviewAppendResult {
	return { ok: false, code, message, remediation };
}

function readReviews(repoRoot: string): { ok: true; bytes: Uint8Array } | { ok: false; result: PlanReviewAppendResult } {
	const path = resolve(repoRoot, PLAN_REVIEWS_REL);
	try {
		const artifact = readLocalArtifact(path, { allowedRoot: repoRoot, maxBytes: MAX_REVIEWS_BYTES });
		return { ok: true, bytes: artifact.bytes };
	} catch (error) {
		if (error instanceof ArtifactError && error.code === "MISSING") return { ok: true, bytes: new Uint8Array() };
		return {
			ok: false,
			result: refuse(
				"REVIEWS_UNREADABLE",
				`Cannot read the plan review records at ${path}`,
				"Keep .omp/plan-reviews.jsonl a readable regular file inside the repository.",
			),
		};
	}
}

function trackerRows(repoRoot: string): { ok: true; rows: Record<string, unknown>[] } | { ok: false; result: PlanReviewAppendResult } {
	const path = resolve(repoRoot, PLAN_TRACKER_ISSUES_REL);
	try {
		const artifact = readLocalArtifact(path, { allowedRoot: repoRoot, maxBytes: MAX_TRACKER_BYTES });
		const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(artifact.bytes);
		return { ok: true, rows: parseTrackerRows(text) };
	} catch {
		return {
			ok: false,
			result: refuse(
				"TRACKER_UNREADABLE",
				`Cannot read tracker rows at ${path}`,
				"Keep .beads/issues.jsonl a readable tracker export before recording a slice review.",
			),
		};
	}
}

/**
 * Append one schema-2 slice-review row to `.omp/plan-reviews.jsonl`.
 * Every refusal returns before any directory or file is changed.
 */
export function appendPlanReviewRecord(input: PlanReviewAppendInput): PlanReviewAppendResult {
	const repoRoot = resolve(input.repoRoot);
	const mission = input.mission.trim();
	if (!mission || !isSlug(mission))
		return refuse("INVALID_MISSION", "mission must be a non-empty lowercase slug", "Pass the configured mission whose plan contains the reviewed slice.");
	const slug = input.slug.trim();
	if (!slug || !isSlug(slug))
		return refuse("INVALID_SLUG", "slug must be a non-empty slice slug", "Pass the plan slice slug the bead is bound to.");
	const beadId = input.beadId.trim();
	if (!beadId || /\s/.test(beadId))
		return refuse("INVALID_BEAD_ID", "bead_id must be a non-empty tracker id without whitespace", "Pass the native bead id whose external_ref is <mission>:<slug>.");
	const author = input.author.trim();
	if (!author) return refuse("INVALID_AUTHOR", "author must be a non-empty plan author name", "Pass the recorded plan author so self-review stays detectable.");
	const reviewer = input.reviewer.trim();
	if (!reviewer) return refuse("INVALID_REVIEWER", "reviewer must be a non-empty reviewer name", "Pass the independent reviewer name.");
	if (sameSeatIdentity(reviewer, author))
		return refuse("REVIEW_SELF_REVIEW", "reviewer and author are the same seat after normalization", "Record a review from a seat independent of the plan author.");

	const evidenceInput = input.evidence.trim();
	if (!evidenceInput) return refuse("INVALID_EVIDENCE", "evidence must be a non-empty path", "Pass the review evidence file.");
	const evidencePath = resolve(repoRoot, evidenceInput);
	let evidenceSize = 0;
	try {
		const info = statSync(evidencePath);
		if (!info.isFile()) throw new Error("not a file");
		evidenceSize = info.size;
	} catch {
		return refuse("REVIEW_EVIDENCE_UNREADABLE", `Cannot read review evidence at ${evidencePath}`, "Pass --evidence with the path of a readable evidence file.");
	}
	if (evidenceSize > MAX_EVIDENCE_BYTES)
		return refuse("REVIEW_EVIDENCE_TOO_LARGE", `Review evidence at ${evidencePath} is larger than ${MAX_EVIDENCE_BYTES} bytes`, "Point --evidence at the review evidence file, not a plan or log.");
	try {
		readFileSync(evidencePath, "utf8");
	} catch {
		return refuse("REVIEW_EVIDENCE_UNREADABLE", `Cannot read review evidence at ${evidencePath}`, "Pass --evidence with the path of a readable evidence file.");
	}

	const recordedAtInput = input.recordedAt?.trim();
	if (input.recordedAt !== undefined && !recordedAtInput)
		return refuse("INVALID_RECORDED_AT", "recorded_at must be non-empty when supplied", "Pass --recorded-at with an ISO timestamp or omit it for the current time.");
	const recordedAt = recordedAtInput ?? new Date().toISOString();

	const expectedPlanRevision = input.expectedPlanRevision?.trim();
	if (expectedPlanRevision !== undefined && !HEX64.test(expectedPlanRevision))
		return refuse("INVALID_PLAN_REVISION", "--plan-revision must be 64 lowercase hex characters", "Pass the reviewed plan revision digest or omit it to derive it from the plan bytes.");
	const expectedSliceSha256 = input.expectedSliceSha256?.trim();
	if (expectedSliceSha256 !== undefined && !HEX64.test(expectedSliceSha256))
		return refuse("INVALID_SLICE_SHA256", "--slice-sha256 must be 64 lowercase hex characters", "Pass the reviewed slice digest or omit it to derive it from the plan bytes.");

	let registry: ReturnType<typeof readPlanRegistry>;
	try {
		registry = readPlanRegistry(repoRoot, null, input.home ?? process.env.HOME ?? "");
	} catch {
		return refuse("PLAN_CONFIG_INVALID", "Cannot read or parse .omp/plan.toml", "Fix the repository plan registry before recording a slice review.");
	}
	if (registry === null)
		return refuse("PLAN_CONFIG_MISSING", "Plan config .omp/plan.toml is missing", "Register the mission plan in .omp/plan.toml first.");
	const entry = registry.missions.get(mission);
	if (entry === undefined)
		return refuse("UNKNOWN_MISSION", `Mission ${mission} is not registered in .omp/plan.toml`, "Register the mission under [plans.<mission>] before recording its slice review.");

	let plan: ReturnType<typeof readBoundPlan>;
	try {
		plan = readBoundPlan(repoRoot, entry.planPath);
	} catch {
		return refuse("PLAN_UNREADABLE", `Cannot read the reviewed plan at ${entry.planPath}`, "Make the configured plan file a readable regular file inside the repository.");
	}
	if (expectedPlanRevision !== undefined && expectedPlanRevision !== plan.revision)
		return refuse("STALE_PLAN", "The reviewed plan revision does not match the current plan bytes", "Re-review the amended plan before recording its revision.");
	const digests = planSliceDigests(plan.text);
	if (!Object.hasOwn(digests, slug))
		return refuse("SLICE_UNRESOLVED", `Slice ${slug} is not present in ${entry.planPath}`, "Record a review for a parsed plan slice slug.");
	const sliceSha256 = digests[slug]!;
	if (expectedSliceSha256 !== undefined && expectedSliceSha256 !== sliceSha256)
		return refuse("STALE_SLICE", "The reviewed slice digest does not match the current slice bytes", "Re-review the changed slice before recording its revision.");

	const tracker = trackerRows(repoRoot);
	if (!tracker.ok) return tracker.result;
	const matches = tracker.rows.filter((row) => row.id === beadId);
	if (matches.length === 0)
		return refuse("BEAD_NOT_FOUND", `Bead ${beadId} is not present in ${PLAN_TRACKER_ISSUES_REL}`, "Record the review against a bead that exists in the tracker export.");
	if (matches.length > 1)
		return refuse("BEAD_DUPLICATE", `Bead ${beadId} appears more than once in ${PLAN_TRACKER_ISSUES_REL}`, "Resolve the duplicate tracker id before recording a review.");
	const externalRef = matches[0]!.external_ref;
	if (externalRef !== `${mission}:${slug}`)
		return refuse("BEAD_REF_MISMATCH", `Bead ${beadId} external_ref ${JSON.stringify(externalRef)} is not ${mission}:${slug}`, "Record the review against the bead whose external_ref is exactly <mission>:<slug>.");

	const existingBytes = readReviews(repoRoot);
	if (!existingBytes.ok) return existingBytes.result;
	const duplicate = readPlanReviewRecords(repoRoot).some((record) =>
		record.mission === mission && record.slug === slug && record.slice_sha256 === sliceSha256
		&& (record.schema === 1 ? record.plan_revision === plan.revision : record.bead_id === beadId));
	if (duplicate)
		return refuse("REVIEW_DUPLICATE", `A review for ${mission}:${slug} at ${plan.revision.slice(0, 12)}/${sliceSha256.slice(0, 12)} is already recorded`, "Keep the existing row; append only a fresh review after the slice or bead binding changes.");

	const row: PlanReviewRow = {
		schema: 2,
		mission,
		slug,
		bead_id: beadId,
		slice_sha256: sliceSha256,
		plan_revision: plan.revision,
		author,
		reviewer,
		evidence: evidenceInput,
		recorded_at: recordedAt,
	};
	const line = JSON.stringify(row);
	const separator = existingBytes.bytes.length > 0 && existingBytes.bytes[existingBytes.bytes.length - 1] !== 0x0a ? "\n" : "";
	const addition = new TextEncoder().encode(`${separator}${line}\n`);
	const nextBytes = new Uint8Array(existingBytes.bytes.length + addition.length);
	nextBytes.set(existingBytes.bytes, 0);
	nextBytes.set(addition, existingBytes.bytes.length);
	const path = resolve(repoRoot, PLAN_REVIEWS_REL);
	try {
		mkdirSync(dirname(path), { recursive: true });
		let mode = 0o644;
		try {
			mode = statSync(path).mode & 0o777;
		} catch {
			// new file keeps the default 0644 mode
		}
		atomicReplaceBytes(path, nextBytes, { mode, durability: "full" });
	} catch {
		return refuse("REVIEWS_UNWRITABLE", `Cannot write the plan review records at ${path}`, "Keep .omp/plan-reviews.jsonl a writable regular file inside the repository.");
	}
	return { ok: true, row, line, path, relPath: PLAN_REVIEWS_REL };
}

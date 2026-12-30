import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, truncateSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type * as RecordModule from "../../src/planning-review-record.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { evaluatePlanGate, planVerdictPath, readPlanReviewRecords, recordPlanVerdict } from "../../src/plan-gate.ts";
import { planSliceDigests } from "../../src/planning-convert.ts";
import { sha256Hex } from "../../src/self-replay-receipt.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";

// Runtime-selected so the planted-parent box loads the parent's planning-review-record.ts.
const { planningReviewCommand } = await import(process.env.PLAN_REVIEW_WRITER_MODULE ?? "../../src/planning-review-record.ts") as typeof RecordModule;
afterAll(cleanupAllOwnedTmp);

const tuning = { targets: { plan_present: true }, weights: { plan_present: 1 } };
const issues = ".beads/issues.jsonl";
const reviews = ".omp/plan-reviews.jsonl";
const acceptance = "- [ ] [a] [build] control: `true` -> rc 0";
const slice = (slug: string, title: string) => [
	"```text", `### ${slug} — ${title}`, "type: task priority: 1", "labels: plan:test, mission:test",
	"depends-on: (none)", "existing: (new)", "discovered-from: writer-oracle",
	`WHAT: (a) Deliver ${title}.`, "WHY: Keep the reviewed slice exact.", "ACCEPTANCE:", acceptance,
	"NO-CLAIM: Fixture only.", "```", "",
].join("\n");
const alpha = slice("first", "Alpha first slice");
const betaFirst = slice("first", "Beta first slice");
const betaNext = slice("next", "Beta next slice");
type TrackerRow = { id: string; external_ref: string; dependencies: object[]; acceptance_criteria: string; status: string; assignee: string | null; labels: string[] } & Record<string, unknown>;
const row = (id: string, external_ref: string, extra: Record<string, unknown> = {}): TrackerRow => ({
	id, external_ref, dependencies: [], acceptance_criteria: acceptance, status: "open", assignee: null,
	labels: ["mission:" + external_ref.split(":")[0]], ...extra,
});
const seed = [row("kit-a1", "alpha:first"), row("kit-b1", "beta:first"), row("kit-b2", "beta:next")];

type WriterFields = {
	mission?: string;
	slug?: string;
	beadId?: string;
	author?: string;
	reviewer?: string;
	evidence?: string;
	recordedAt?: string;
	repo?: string;
	sliceSha256?: string;
	planRevision?: string;
};

function writer(repoRoot: string, overrides: WriterFields = {}): ReturnType<typeof planningReviewCommand> {
	const values: Required<Omit<WriterFields, "sliceSha256" | "planRevision">> & Pick<WriterFields, "sliceSha256" | "planRevision"> = {
		mission: "beta", slug: "first", beadId: "kit-b1", author: "PlanAuthor", reviewer: "IndependentReviewer",
		evidence: "review-evidence.md", recordedAt: "2026-12-30T12:00:00Z", repo: repoRoot, ...overrides,
	};
	const flags = new Map<string, string | true>();
	for (const [flag, value] of [
		["--mission", values.mission], ["--slug", values.slug], ["--bead-id", values.beadId],
		["--author", values.author], ["--reviewer", values.reviewer], ["--evidence", values.evidence],
		["--recorded-at", values.recordedAt], ["--repo", values.repo],
		["--slice-sha256", values.sliceSha256], ["--plan-revision", values.planRevision],
	] as const) {
		if (value !== undefined) flags.set(flag, value);
	}
	return planningReviewCommand({
		command: {} as never, flags, argument: "record", json: true, robot: false,
	});
}

function rowOf(result: ReturnType<typeof planningReviewCommand>): Record<string, unknown> {
	const row = result.data.row;
	if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("plan review writer did not return a row");
	return row as Record<string, unknown>;
}

function failureOf(result: ReturnType<typeof planningReviewCommand>): string {
	return `${String(result.errors?.[0]?.code ?? "REFUSED")}: ${String(result.errors?.[0]?.message ?? "")}`;
}

function fixture() {
	const repoRoot = ownedTmp("conveyor-plan-review-writer").path;
	const write = (path: string, text: string) => {
		const full = join(repoRoot, path);
		mkdirSync(dirname(full), { recursive: true });
		writeFileSync(full, text);
	};
	const read = (path: string): string | null => {
		try { return readFileSync(join(repoRoot, path), "utf8"); } catch { return null; }
	};
	mkdirSync(join(repoRoot, ".omp"));
	mkdirSync(join(repoRoot, ".beads"));
	write(".omp/plan.toml", '[plan]\nname = "alpha"\npath = "ROADMAP.md"\n[plans.beta]\npath = "BETA.md"\n');
	write("ROADMAP.md", alpha);
	write("BETA.md", betaFirst + betaNext);
	write("review-evidence.md", "Independent review evidence for the exact plan bytes.\n");
	const rows = (values: readonly object[]) => write(issues, values.map((value) => JSON.stringify(value)).join("\n") + "\n");
	rows(seed);
	const record = (mission: string) => recordPlanVerdict({
		repoRoot, mission, planPath: mission === "alpha" ? "ROADMAP.md" : "BETA.md", trackerIssuesPath: issues, tuning,
		score: { kind: "mission", repo: repoRoot, mission, status: "PASS", weighted_score: 100, metrics: {} },
	});
	const gate = (ref: string, beadId: string | null = seed.find((item) => item.external_ref === ref)?.id ?? null) => {
		const mission = ref.slice(0, ref.indexOf(":"));
		return evaluatePlanGate({
			repoRoot, mission, planPath: mission === "alpha" ? "ROADMAP.md" : "BETA.md",
			beadExternalRef: ref, beadId, seat: "AdmittingSeat", tuning,
		});
	};
	const snapshotOtherFiles = () => new Map([
		".omp/plan.toml", "ROADMAP.md", "BETA.md", "review-evidence.md", issues, planVerdictPath("beta"),
	].map((path) => [path, read(path)] as const));
	return { repoRoot, write, read, rows, record, gate, snapshotOtherFiles };
}

test("conveyor plan_review_writer P_H32", () => {
	const f = fixture();
	f.record("beta");
	const first = writer(f.repoRoot);
	if (first.code !== 0) throw new Error(`not ok P_H32: native writer refused: ${failureOf(first)}`);
	const firstRow = rowOf(first);
	expect(first.data.kind).toBe("plan-review-writer");
	expect(firstRow.slice_sha256).toBe(planSliceDigests(betaFirst + betaNext).first);
	expect(firstRow.plan_revision).toBe(sha256Hex(betaFirst + betaNext));
	expect(f.gate("beta:first").ok).toBe(true);

	// An unrelated slice edit after a fresh whole-plan grade cannot invalidate the unchanged slice review.
	const editedNext = betaFirst + betaNext.replaceAll("Beta next slice", "Beta next slice revised");
	f.write("BETA.md", editedNext);
	f.record("beta");
	expect(f.gate("beta:first").ok).toBe(true);
	expect(f.gate("beta:next").reasons).toContain("REVIEW_MISSING");

	// A tracked slice edit makes the former review stale; it cannot be borrowed.
	const editedFirst = betaFirst.replaceAll("Beta first slice", "Beta first slice revised") + betaNext.replaceAll("Beta next slice", "Beta next slice revised");
	f.write("BETA.md", editedFirst);
	f.record("beta");
	expect(f.gate("beta:first").reasons).toContain("REVIEW_STALE");
	const stale = writer(f.repoRoot, { sliceSha256: planSliceDigests(editedNext).first! });
	expect(stale.code).toBe(2);
	expect(stale.errors?.[0]?.code).toBe("STALE_SLICE");
	expect(f.gate("beta:first").reasons).toContain("REVIEW_STALE");
	const fresh = writer(f.repoRoot, { recordedAt: "2026-12-30T12:05:00Z" });
	if (fresh.code !== 0) throw new Error(`not ok P_H32: fresh review after slice edit refused: ${failureOf(fresh)}`);
	expect(f.gate("beta:first").ok).toBe(true);
}, fixtureDeadlineS(10) * 1000);

test("conveyor plan_review_writer P_H46", () => {
	const f = fixture();
	const reordered = [
		row("kit-extra", "third:inbox"),
		row("kit-b2", "beta:next", { status: "in_progress", assignee: "Builder", comments: ["claimed"], acceptance_criteria: acceptance.replace("[ ]", "[x]") }),
		row("kit-b1", "beta:first", { status: "in_progress", assignee: "Builder", comments: ["claimed"] }),
	];
	f.rows(reordered);
	f.record("beta");
	const trackerBefore = f.read(issues);
	const result = writer(f.repoRoot, { slug: "next", beadId: "kit-b2", recordedAt: "2026-12-30T12:10:00Z" });
	if (result.code !== 0) throw new Error(`not ok P_H46: writer refused after unrelated/claimed tracker rows: ${failureOf(result)}`);
	expect(f.read(issues)).toBe(trackerBefore);
	expect(f.gate("beta:next").ok).toBe(true);
	expect(f.gate("beta:first").reasons).toContain("REVIEW_MISSING");
}, fixtureDeadlineS(10) * 1000);

test("conveyor plan_review_writer schema2_row_and_minimal_mutation", () => {
	const f = fixture();
	const legacy = JSON.stringify({
		schema: 1, mission: "alpha", slug: "first", slice_sha256: planSliceDigests(alpha).first,
		plan_revision: sha256Hex(alpha), reviewer: "LegacyReviewer", author: "LegacyAuthor",
	});
	f.write(reviews, `${legacy}\n`);
	f.record("beta");
	const before = f.snapshotOtherFiles();
	const result = writer(f.repoRoot, {
		recordedAt: "2026-12-30T12:20:00Z",
		sliceSha256: planSliceDigests(betaFirst + betaNext).first,
		planRevision: sha256Hex(betaFirst + betaNext),
	});
	if (result.code !== 0) throw new Error(`writer refused exact current digests: ${failureOf(result)}`);
	const expected = {
		schema: 2, mission: "beta", slug: "first", bead_id: "kit-b1",
		slice_sha256: planSliceDigests(betaFirst + betaNext).first, plan_revision: sha256Hex(betaFirst + betaNext),
		author: "PlanAuthor", reviewer: "IndependentReviewer", evidence: "review-evidence.md",
		recorded_at: "2026-12-30T12:20:00Z",
	};
	expect(rowOf(result)).toEqual(expected);
	expect(result.data.line).toBe(JSON.stringify(expected));
	const written = f.read(reviews);
	expect(written).toBe(`${legacy}\n${JSON.stringify(expected)}\n`);
	expect(readPlanReviewRecords(f.repoRoot)).toEqual(expect.arrayContaining([
		expect.objectContaining({ schema: 1, mission: "alpha", slug: "first", reviewer: "LegacyReviewer" }),
		expect.objectContaining(expected),
	]));
	const after = f.snapshotOtherFiles();
	expect([...after.entries()]).toEqual([...before.entries()]);
	expect(existsSync(join(f.repoRoot, ".omp/plan-verdict.json"))).toBe(false);
}, fixtureDeadlineS(10) * 1000);

test("conveyor plan_review_writer boundary rejects missing_or_mismatched_or_stale_or_self_or_duplicate", () => {
	const f = fixture();
	const legacy = JSON.stringify({
		schema: 1, mission: "alpha", slug: "first", slice_sha256: planSliceDigests(alpha).first,
		plan_revision: sha256Hex(alpha), reviewer: "LegacyReviewer", author: "LegacyAuthor",
	});
	f.write(reviews, `${legacy}\n`);
	const success = writer(f.repoRoot);
	expect(success.code).toBe(0);
	const before = f.read(reviews);
	if (before === null) throw new Error("writer did not create the review records file");
	const unchanged = (result: ReturnType<typeof planningReviewCommand>, code: string) => {
		expect(result.code).toBe(2);
		expect(result.errors?.[0]?.code).toBe(code);
		expect(f.read(reviews)).toBe(before);
	};
	unchanged(writer(f.repoRoot, { mission: "" }), "INVALID_MISSION");
	unchanged(writer(f.repoRoot, { slug: "first", beadId: "kit-b2" }), "BEAD_REF_MISMATCH");
	unchanged(writer(f.repoRoot, { sliceSha256: "0".repeat(64) }), "STALE_SLICE");
	unchanged(writer(f.repoRoot, { planRevision: "0".repeat(64) }), "STALE_PLAN");
	unchanged(writer(f.repoRoot, { reviewer: "PlanAuthor-w1", author: "PlanAuthor" }), "REVIEW_SELF_REVIEW");
	unchanged(writer(f.repoRoot), "REVIEW_DUPLICATE");
	unchanged(writer(f.repoRoot, { slug: "constructor" }), "SLICE_UNRESOLVED");
	const baseBeta = f.read("BETA.md");
	if (baseBeta === null) throw new Error("fixture beta plan missing");
	const revisedBeta = betaFirst + betaNext.replaceAll("Beta next slice", "Beta next slice unrelated revision");
	expect(planSliceDigests(revisedBeta).first).toBe(planSliceDigests(baseBeta).first);
	expect(sha256Hex(revisedBeta)).not.toBe(sha256Hex(baseBeta));
	f.write("BETA.md", revisedBeta);
	try {
		unchanged(writer(f.repoRoot), "REVIEW_DUPLICATE");
	} finally {
		f.write("BETA.md", baseBeta);
	}
	f.write("oversized-evidence.md", "");
	const oversized = join(f.repoRoot, "oversized-evidence.md");
	truncateSync(oversized, (1 << 20) + 1);
	chmodSync(oversized, 0o000);
	try {
		unchanged(writer(f.repoRoot, { evidence: "oversized-evidence.md" }), "REVIEW_EVIDENCE_TOO_LARGE");
	} finally {
		chmodSync(oversized, 0o644);
	}
	expect(before.startsWith(`${legacy}\n`)).toBe(true);
}, fixtureDeadlineS(10) * 1000);

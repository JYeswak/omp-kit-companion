// Coverage: src/planlink-identity.ts (PLANLINK-IDENTITY1 ompkit-chats8.15).
// A shared native tracker serves two effect repos whose plan files carry the
// same textual slug with different bodies. The scoped resolver binds each
// repo to its own authorized blob; tracker-cwd-alone resolution leaks.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { evaluatePlanGate, recordPlanVerdict } from "../../src/plan-gate.ts";
import { parseTrackerRows } from "../../src/plan-verdict.ts";
import { planSliceDigests } from "../../src/planning-convert.ts";
import { resolveScopedIdentity } from "../../src/planlink-identity.ts";
import { loadPlanningScoreConfig, type MissionScore, type PlanningScoreTuning } from "../../src/planning-score.ts";
import { sha256Hex } from "../../src/self-replay-receipt.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

const KIT_ROOT = resolve(import.meta.dir, "../..");
const SCRATCH = ownedTmp("planlink-scoped-identity").path;
const MISSION = "planlink";
const SLUG = "demo-slice";
const REF = `${MISSION}:${SLUG}`;
const NATIVE_A = "scoped-native-a";
const NATIVE_B = "scoped-native-b";

function planText(variant: "A" | "B"): string {
	return [
		"# Planlink scoped identity fixture",
		"",
		"```text",
		`### ${SLUG} — scoped slice`,
		"type: task priority: 1",
		"labels: plan:planlink, mission:planlink",
		"depends-on: (none)",
		"existing: (new)",
		"discovered-from: planlink-scoped-identity-test",
		`WHAT: (a) Variant ${variant} ships the scoped product with body ${variant === "A" ? "alpha" : "beta"}.`,
		"WHY: The shared tracker must not leak the other repo candidate.",
		"ACCEPTANCE:",
		"- [ ] [a] [build] control: `true` -> rc 0",
		"- [ ] [a] [build] planted: `false` -> rc 1",
		"NO-CLAIM: test fixture only.",
		"```",
		"",
	].join("\n");
}

function trackerRow(nativeId: string): Record<string, unknown> {
	return {
		id: nativeId,
		external_ref: REF,
		acceptance_criteria: "- [ ] [a] [build] control: `true` -> rc 0",
	};
}

function passScore(): MissionScore {
	return {
		kind: "mission", repo: "planlink-fixture", mission: MISSION, status: "PASS", weighted_score: 100,
		metrics: { plan_present: { value: true, target: true, status: "PASS", weight: 1 } },
	};
}

function tuningFor(repo: string): PlanningScoreTuning {
	const prior = process.env["OMP_KIT_FLEET_CONFIG"];
	process.env["OMP_KIT_FLEET_CONFIG"] = join(SCRATCH, "absent-fleet.toml");
	try {
		return loadPlanningScoreConfig(KIT_ROOT, repo, process.env["HOME"] ?? "").tuning;
	} finally {
		if (prior === undefined) delete process.env["OMP_KIT_FLEET_CONFIG"];
		else process.env["OMP_KIT_FLEET_CONFIG"] = prior;
	}
}

function seedRepo(name: string, variant: "A" | "B", nativeId: string): string {
	const repo = join(SCRATCH, name);
	mkdirSync(join(repo, ".omp"), { recursive: true });
	mkdirSync(join(repo, ".beads"), { recursive: true });
	writeFileSync(join(repo, ".omp", "plan.toml"), `[plan]\nname = "${MISSION}"\npath = "plan.md"\n`);
	const plan = planText(variant);
	writeFileSync(join(repo, "plan.md"), plan);
	// Immutable approval provenance: the snapshot holds only this repo's own row.
	writeFileSync(join(repo, ".omp", "approval-tracker.jsonl"), `${JSON.stringify(trackerRow(nativeId))}\n`);
	// Repo-local gate view holds only this repo's own row, so the owner seam stays green.
	writeFileSync(join(repo, ".beads", "issues.jsonl"), `${JSON.stringify(trackerRow(nativeId))}\n`);
	writeFileSync(join(repo, ".omp", "plan-reviews.jsonl"), `${JSON.stringify({
		schema: 2, mission: MISSION, slug: SLUG,
		slice_sha256: planSliceDigests(plan)[SLUG],
		plan_revision: sha256Hex(new TextEncoder().encode(plan)),
		reviewer: "AuditSeat", bead_id: nativeId,
	})}\n`);
	return repo;
}

function seedSharedTracker(): string {
	const shared = join(SCRATCH, "shared-tracker");
	mkdirSync(join(shared, ".beads"), { recursive: true });
	writeFileSync(
		join(shared, ".beads", "issues.jsonl"),
		[trackerRow(NATIVE_A), trackerRow(NATIVE_B)].map(row => JSON.stringify(row)).join("\n") + "\n",
	);
	return shared;
}

test("control scoped-identity", () => {
	const repoA = seedRepo("repo-a", "A", NATIVE_A);
	const repoB = seedRepo("repo-b", "B", NATIVE_B);
	const shared = seedSharedTracker();
	const tuning = tuningFor(repoA);
	for (const [repo, nativeId] of [[repoA, NATIVE_A], [repoB, NATIVE_B]] as const) {
		recordPlanVerdict({
			repoRoot: repo, planPath: "plan.md", trackerIssuesPath: ".omp/approval-tracker.jsonl",
			mission: MISSION, score: passScore(), tuning,
		});
	}

	const idA = resolveScopedIdentity({ effectRepo: repoA, trackerRoot: shared, mission: MISSION, slug: SLUG });
	const idB = resolveScopedIdentity({ effectRepo: repoB, trackerRoot: shared, mission: MISSION, slug: SLUG });
	expect(idA.ok, JSON.stringify(idA)).toBe(true);
	expect(idB.ok, JSON.stringify(idB)).toBe(true);
	if (!idA.ok || !idB.ok) throw new Error("scoped identity refused an authorized slice");
	// Same textual slug resolves to two authorized blobs, one per effect repo.
	expect(idA.nativeId).toBe(NATIVE_A);
	expect(idB.nativeId).toBe(NATIVE_B);
	expect(idA.planRevision).not.toBe(idB.planRevision);
	expect(idA.sliceSha256).not.toBe(idB.sliceSha256);
	// Each blob is independently the repo's own plan bytes, not generated output.
	expect(idA.planRevision).toBe(sha256Hex(readFileSync(join(repoA, "plan.md"))));
	expect(idB.planRevision).toBe(sha256Hex(readFileSync(join(repoB, "plan.md"))));
	expect(idA.externalRef).toBe(REF);
	expect(idB.externalRef).toBe(REF);

	// The exact parent seam agrees: the gate binds the same identity per repo.
	for (const [repo, nativeId, identity] of [[repoA, NATIVE_A, idA], [repoB, NATIVE_B, idB]] as const) {
		const gate = evaluatePlanGate({
			repoRoot: repo, mission: MISSION, planPath: "plan.md",
			beadExternalRef: REF, beadId: nativeId, seat: "AdmitSeat", tuning,
		});
		expect(gate.ok, gate.detail).toBe(true);
		expect(gate.mission).toBe(identity.mission);
		expect(gate.slug).toBe(identity.slug);
		expect(gate.planRevision).toBe(identity.planRevision);
		expect(gate.sliceSha256).toBe(identity.sliceSha256);
	}

	// Unknown, empty and foreign identities never mint authority.
	expect(resolveScopedIdentity({ effectRepo: repoA, trackerRoot: shared, mission: MISSION, slug: "no-such-slice" }).ok).toBe(false);
	expect(resolveScopedIdentity({ effectRepo: repoA, trackerRoot: shared, mission: MISSION, slug: "" }).ok).toBe(false);
	expect(resolveScopedIdentity({ effectRepo: repoA, trackerRoot: shared, mission: MISSION, slug: SLUG, externalRef: `${MISSION}:other-slice` }).ok).toBe(false);
	expect(resolveScopedIdentity({ effectRepo: repoA, trackerRoot: shared, mission: MISSION, slug: SLUG, externalRef: `other:${SLUG}` }).ok).toBe(false);
}, fixtureDeadlineS(30) * 1000);

/** Tracker-cwd-alone resolution: plan from the cwd, first tracker row wins. */
function resolveByTrackerCwdAlone(sharedIssuesFile: string, trackerCwd: string, slug: string): { nativeId: string; planRevision: string } {
	const rows = parseTrackerRows(readFileSync(sharedIssuesFile, "utf8"));
	const row = rows.find(candidate =>
		typeof candidate.external_ref === "string" && candidate.external_ref.endsWith(`:${slug}`));
	if (!row || typeof row.id !== "string") throw new Error("naive resolution found no candidate");
	return { nativeId: row.id, planRevision: sha256Hex(readFileSync(join(trackerCwd, "plan.md"))) };
}

test("plant scoped-identity", () => {
	const repoA = seedRepo("plant-a", "A", NATIVE_A);
	const repoB = seedRepo("plant-b", "B", NATIVE_B);
	const shared = seedSharedTracker();
	const tuning = tuningFor(repoA);
	for (const [repo, nativeId] of [[repoA, NATIVE_A], [repoB, NATIVE_B]] as const) {
		recordPlanVerdict({
			repoRoot: repo, planPath: "plan.md", trackerIssuesPath: ".omp/approval-tracker.jsonl",
			mission: MISSION, score: passScore(), tuning,
		});
	}
	const sharedFile = join(shared, ".beads", "issues.jsonl");

	// Naive: resolve with the tracker cwd alone. The shared tracker lists A's
	// row first, so a B-intended request admits A's candidate: the leak.
	const naive = resolveByTrackerCwdAlone(sharedFile, repoB, SLUG);
	expect(naive.nativeId).toBe(NATIVE_A);

	// Scoped: the effect repo selects its own row; no leak.
	const scoped = resolveScopedIdentity({ effectRepo: repoB, trackerRoot: shared, mission: MISSION, slug: SLUG });
	expect(scoped.ok, JSON.stringify(scoped)).toBe(true);
	if (!scoped.ok) throw new Error("scoped identity refused an authorized slice");
	expect(scoped.nativeId).toBe(NATIVE_B);
	expect(naive.nativeId).not.toBe(scoped.nativeId);
	// The naive pair mixes repos (A's native issue with B's blob) and matches
	// neither authorized (nativeId, blob) pair.
	const blobA = sha256Hex(readFileSync(join(repoA, "plan.md")));
	const blobB = sha256Hex(readFileSync(join(repoB, "plan.md")));
	expect(naive).toEqual({ nativeId: NATIVE_A, planRevision: blobB });
	expect([`${NATIVE_A}:${blobA}`, `${NATIVE_B}:${blobB}`]).not.toContain(`${naive.nativeId}:${naive.planRevision}`);
	expect(scoped.planRevision).toBe(blobB);
}, fixtureDeadlineS(30) * 1000);

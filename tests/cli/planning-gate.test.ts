/** `omp-kit planning gate` evaluates the shared read-only plan gate contract. */
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { recordPlanVerdict } from "../../src/plan-gate.ts";
import { planSliceDigests } from "../../src/planning-convert.ts";
import { loadPlanningScoreConfig, type MissionScore, type PlanningScoreTuning } from "../../src/planning-score.ts";
import { sha256Hex } from "../../src/self-replay-receipt.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

const root = resolve(import.meta.dir, "../..");
const PLAN_FILE = "PLAN_gate.md";
const SLICE = "gate-readiness";
const BEAD = "kit-gate1";
const REF = `demo:${SLICE}`;
const DESCRIPTION = [
	"WHAT: gate command fixture. WHY: prove the planning gate command.",
	"GOAL: fixture bead for the gate command; measured by this test.",
	"NATIVE: none needed for a fixture.",
	"EXISTING: none, a fixture.",
	"DECISION: EXTEND the gate command under test; no new tool.",
	"BEST: none, a fixture.",
].join("\n");
const PLAN_SOURCE = [
	"# Demo plan", "", "```text", `### ${SLICE} — gate slice`, "type: task priority: 1",
	"labels: plan:demo, mission:demo", "depends-on: (none)", "existing: (new)", "discovered-from: gate-test",
	"WHAT: (a) slice gate-readiness ships the test product.", "WHY: Gate readiness needs a parsed slice.",
	"ACCEPTANCE:", "- [ ] [a] [build] control: the demo slice builds: `true` -> rc 0",
	"- [ ] [a] [build] planted: the demo slice refuses a bad input: `false` -> rc 1",
	"NO-CLAIM: test fixture only.", "```", "",
].join("\n");

let serial = 0;
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function tuningFor(repo: string, home: string): PlanningScoreTuning {
	const prior = process.env["OMP_KIT_FLEET_CONFIG"];
	process.env["OMP_KIT_FLEET_CONFIG"] = join(home, "absent-fleet.toml");
	try {
		return loadPlanningScoreConfig(root, repo, home).tuning;
	} finally {
		if (prior === undefined) delete process.env["OMP_KIT_FLEET_CONFIG"];
		else process.env["OMP_KIT_FLEET_CONFIG"] = prior;
	}
}

function passScore(): MissionScore {
	return {
		kind: "mission", repo: "demo", mission: "demo", status: "PASS", weighted_score: 100,
		metrics: { plan_present: { value: true, target: true, status: "PASS", weight: 1 } },
	};
}

function makeRepo(options: { withPlan?: boolean; withVerdict?: boolean } = {}): string {
	const scratch = ownedTmp(`planning-gate-${++serial}`).path;
	const repo = join(scratch, "repo");
	const home = join(scratch, "home");
	mkdirSync(join(repo, ".beads"), { recursive: true });
	mkdirSync(home, { recursive: true });
	const row = {
		id: BEAD, title: "gate command fixture", status: "open", priority: 2, issue_type: "task",
		labels: ["plan:demo", "mission:demo"], external_ref: REF,
		created_at: "2026-12-30T00:00:00Z", description: DESCRIPTION,
		acceptance_criteria: "- [ ] [a] [build] control: `true` -> rc 0",
		dependencies: [], assignee: null,
	};
	writeFileSync(join(repo, ".beads", "issues.jsonl"), `${JSON.stringify(row)}\n`);
	const tuning = tuningFor(repo, home);
	if (options.withPlan ?? true) {
		mkdirSync(join(repo, ".omp"), { recursive: true });
		writeFileSync(join(repo, ".omp", "plan.toml"), `[plan]\nname = "demo"\npath = "${PLAN_FILE}"\n`);
		writeFileSync(join(repo, PLAN_FILE), PLAN_SOURCE);
		if (options.withVerdict ?? true) {
			recordPlanVerdict({ repoRoot: repo, planPath: PLAN_FILE, trackerIssuesPath: ".beads/issues.jsonl",
				mission: "demo", score: passScore(), tuning });
		}
		const bytes = readFileSync(join(repo, PLAN_FILE));
		const slice = planSliceDigests(bytes.toString("utf8"))[SLICE];
		if (!slice) throw new Error("fixture plan has no gate-readiness slice");
		const review = {
			schema: 2, mission: "demo", slug: SLICE, slice_sha256: slice,
			plan_revision: sha256Hex(bytes), bead_id: BEAD, reviewer: "ReviewerSeat", author: "AuthorSeat",
			evidence: "docs/plan/reviews/r1.md", recorded_at: "2026-12-30T12:00:00Z",
		};
		writeFileSync(join(repo, ".omp", "plan-reviews.jsonl"), `${JSON.stringify(review)}\n`);
	}
	return repo;
}

function gate(repo: string, extra: string[] = []) {
	const result = runFixture([
		process.execPath, join(root, "src", "cli.ts"), "planning", "gate",
		"--repo", repo, "--bead", BEAD, "--external-ref", REF, "--seat", "ClaimSeat", "--json", ...extra,
	], { cwd: repo, env: {
		PATH: [join(root, ".bun/bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].join(":"),
		HOME: join(repo, "..", "home"), AGENT_NAME: "ClaimSeat",
	}, floor_s: 30, label: "planning gate" });
	let document: { ok?: boolean; data?: Record<string, unknown>; meta?: { verification?: string } } = {};
	try { document = JSON.parse(decode(result.stdout)); } catch { /* asserted below */ }
	return { rc: result.rc ?? -1, err: decode(result.stderr), document, data: document.data ?? {} };
}

test("planning gate reports configured green, missing verdict, and unconfigured repos", () => {
	const green = gate(makeRepo());
	expect(green.rc, green.err).toBe(0);
	expect(green.document.ok).toBe(true);
	expect(green.data).toMatchObject({ configured: true, ok: true, reasons: [] });
	expect(green.document.meta?.verification).toBe("PERFORMED");

	const missing = gate(makeRepo({ withVerdict: false }));
	expect(missing.rc, missing.err).toBe(0);
	expect(missing.data).toMatchObject({ configured: true, ok: false });
	expect(missing.data.reasons).toContain("VERDICT_MISSING");
	expect(String(missing.data.detail)).toContain("VERDICT_MISSING");

	const unconfigured = gate(makeRepo({ withPlan: false }));
	expect(unconfigured.rc, unconfigured.err).toBe(0);
	expect(unconfigured.document.ok).toBe(true);
	expect(unconfigured.data).toEqual({ configured: false, ok: true, reasons: [], detail: "" });
}, fixtureDeadlineS(60) * 1000);

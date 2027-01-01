/** CONVEYOR claim-readiness: native claim uses the shared read-only evaluatePlanGate contract. */
import { afterAll, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { lineCount, moduleSizeFinding } from "../../scripts/module-size-check.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { evaluatePlanGate, recordPlanVerdict } from "../../src/plan-gate.ts";
import { planSliceDigests } from "../../src/planning-convert.ts";
import { loadPlanningScoreConfig, type MissionScore, type PlanningScoreTuning } from "../../src/planning-score.ts";
import { sha256Hex } from "../../src/self-replay-receipt.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

const root = join(import.meta.dir, "../..");
// plant-parent.sh selects the exact parent script; a static path cannot switch modules.
const script = process.env["CONVEYOR_PARENT_MODULE"] ?? join(root, "scripts", "br-update-lint.py");
const PLAN_FILE = "PLAN_claim.md";
const SLICE = "claim-readiness";
const BEAD = "kit-claim1";
const REF = `demo:${SLICE}`;
const ACCEPT = "- [ ] [a] [build] control: `true` -> rc 0";
const FIVE = [
	"GOAL: fixture bead for claim readiness; measured by this test.",
	"NATIVE: none needed for a fixture.",
	"EXISTING: none, a fixture.",
	"DECISION: EXTEND the claim gate under test; no new tool.",
	"BEST: none, a fixture.",
];
const PITFALLS = "\n## Pitfalls\n- keep the fixture read only and never raise a limit\n";
const DESCRIPTION = `WHAT: (a) a claim readiness fixture. WHY: prove claim readiness.\n${FIVE.join("\n")}\n${PITFALLS}`;
const PLAN_SOURCE = [
	"# Demo plan",
	"",
	"```text",
	`### ${SLICE} — claim readiness slice`,
	"type: task priority: 1",
	"labels: plan:demo, mission:demo",
	"depends-on: (none)",
	"existing: (new)",
	"discovered-from: claim-readiness-test",
	"WHAT: (a) slice claim-readiness ships the test product.",
	"WHY: Claim readiness needs a parsed slice.",
	"ACCEPTANCE:",
	"- [ ] [a] [build] control: the demo slice builds: `true` -> rc 0",
	"- [ ] [a] [build] planted: the demo slice refuses a bad input: `false` -> rc 1",
	"NO-CLAIM: test fixture only.",
	"```",
	"",
].join("\n");

let serial = 0;
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

interface Fixture {
	repo: string;
	home: string;
	br: string;
	trackerFile: string;
	callsLog: string;
	trackerBefore: string;
	tuning: PlanningScoreTuning;
}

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

type ReviewMode = "current" | "stale" | "self" | "author-self" | "none";

function makeFixture(options: { withPlan?: boolean; withVerdict?: boolean; review?: ReviewMode; emptyTracker?: boolean } = {}): Fixture {
	const scratch = ownedTmp(`claim-readiness-${++serial}`).path;
	const repo = join(scratch, "repo");
	const home = join(scratch, "home");
	mkdirSync(join(repo, ".beads"), { recursive: true });
	mkdirSync(home, { recursive: true });
	const row = {
		id: BEAD, title: "claim readiness fixture", status: "open", priority: 2, issue_type: "task",
		labels: ["plan:demo", "mission:demo"], external_ref: REF,
		created_at: "2026-12-30T00:00:00Z", description: DESCRIPTION, acceptance_criteria: ACCEPT,
		dependencies: [], assignee: null,
	};
	const trackerBefore = `${JSON.stringify([row])}\n`;
	const trackerFile = join(scratch, "tracker.json");
	writeFileSync(trackerFile, options.emptyTracker === true ? "[]\n" : trackerBefore);
	const callsLog = join(scratch, "calls.log");
	const br = join(scratch, "br");
	writeFileSync(br, `#!/bin/sh\ncase "$1" in\n  show|list) cat "${trackerFile}" ;;\n  *) printf '%s\\n' "$*" >> "${callsLog}"; echo "fake br: $*" >&2; exit 2 ;;\nesac\n`, { mode: 0o755 });
	writeFileSync(join(repo, ".beads", "issues.jsonl"), `${JSON.stringify(row)}\n`);
	const tuning = tuningFor(repo, home);
	if (options.withPlan ?? true) {
		mkdirSync(join(repo, ".omp"), { recursive: true });
		writeFileSync(join(repo, ".omp", "plan.toml"), `[plan]\nname = "demo"\npath = "${PLAN_FILE}"\n`);
		writeFileSync(join(repo, PLAN_FILE), PLAN_SOURCE);
		if (options.withVerdict ?? true) {
			recordPlanVerdict({
				repoRoot: repo, planPath: PLAN_FILE, trackerIssuesPath: ".beads/issues.jsonl",
				mission: "demo", score: passScore(), tuning,
			});
		}
		const mode = options.review ?? "current";
		if (mode !== "none") {
			const bytes = readFileSync(join(repo, PLAN_FILE));
			const slice = planSliceDigests(bytes.toString("utf8"))[SLICE];
			if (!slice) throw new Error("fixture plan has no claim-readiness slice");
			const review = {
				schema: 2, mission: "demo", slug: SLICE,
				slice_sha256: mode === "stale" ? "0".repeat(64) : slice,
				plan_revision: sha256Hex(bytes), bead_id: BEAD,
				reviewer: mode === "self" ? "ClaimSeat" : "ReviewerSeat",
				author: mode === "author-self" ? "ReviewerSeat" : "AuthorSeat",
				evidence: "docs/plan/reviews/r1.md", recorded_at: "2026-12-30T12:00:00Z",
			};
			writeFileSync(join(repo, ".omp", "plan-reviews.jsonl"), `${JSON.stringify(review)}\n`);
		}
	}
	return { repo, home, br, trackerFile, callsLog, trackerBefore, tuning };
}

function envFor(f: Fixture, extra: Record<string, string> = {}): Record<string, string> {
	const bin = [dirname(process.execPath), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].join(":");
	return {
		PATH: bin, HOME: f.home, OMP_KIT_BUN: process.execPath,
		OMP_KIT_FLEET_CONFIG: join(f.home, "absent-fleet.toml"),
		BR_UPDATE_REAL: f.br, BR_UPDATE_PROJECT: f.repo, BR_UPDATE_REPLAYABLE_ONLY: "1",
		AGENT_NAME: "ClaimSeat", ...extra,
	};
}

function updateWith(scriptPath: string, f: Fixture, argv: string[]): { rc: number; err: string } {
	const result = runFixture(["python3", scriptPath, "update", BEAD, ...argv], {
		cwd: f.repo, env: envFor(f, { PYTHONPATH: join(root, "scripts") }),
	});
	return { rc: result.rc ?? -1, err: decode(result.stderr) };
}

function update(f: Fixture, argv: string[]): { rc: number; err: string } {
	return updateWith(script, f, argv);
}

function gateOf(f: Fixture) {
	return evaluatePlanGate({
		repoRoot: f.repo, mission: "demo", planPath: PLAN_FILE,
		beadExternalRef: REF, beadId: BEAD, seat: "ClaimSeat", tuning: f.tuning,
	});
}

function untouched(f: Fixture): boolean {
	return readFileSync(f.trackerFile, "utf8") === f.trackerBefore && !existsSync(f.callsLog);
}

test("conveyor claim_readiness control", () => {
	const valid = makeFixture();
	expect(gateOf(valid).ok).toBe(true);
	const admitted = update(valid, ["--claim"]);
	expect(admitted.rc, admitted.err).toBe(0);
	expect(admitted.err).not.toContain("REFUSED_PLAN_GATE");
	expect(untouched(valid)).toBe(true);

	// Stale and self-reviewed proof are the adjacent refusals; no tracker mutation occurs.
	const stale = makeFixture({ review: "stale" });
	expect(gateOf(stale).reasons).toContain("REVIEW_STALE");
	const staleRefused = update(stale, ["--claim"]);
	expect(staleRefused.rc, staleRefused.err).toBe(4);
	expect(staleRefused.err).toContain("LINT_REFUSED");
	expect(staleRefused.err).toContain("REFUSED_PLAN_GATE");
	expect(staleRefused.err).toContain("REVIEW_STALE");
	expect(staleRefused.err).toMatch(/record a current non-author slice review/);
	expect(untouched(stale)).toBe(true);

	const self = makeFixture({ review: "self" });
	expect(gateOf(self).reasons).toContain("REVIEW_SELF_ADMIT");
	const selfRefused = update(self, ["--claim"]);
	expect(selfRefused.rc, selfRefused.err).toBe(4);
	expect(selfRefused.err).toContain("REFUSED_PLAN_GATE");
	expect(selfRefused.err).toContain("REVIEW_SELF_ADMIT");
	expect(untouched(self)).toBe(true);

	// Non-claim moves and repositories without a plan configuration remain admitted.
	expect(update(stale, ["--status", "blocked"]).rc).toBe(0);
	const unconfigured = makeFixture({ withPlan: false });
	expect(update(unconfigured, ["--claim"]).rc).toBe(0);
}, fixtureDeadlineS(60) * 1000);

test("conveyor claim_readiness P_CLAIM_NATIVE", () => {
	const valid = makeFixture();
	const installed = gateOf(valid);
	const admitted = update(valid, ["--claim"]);
	expect({ installed: installed.ok, rc: admitted.rc }).toEqual({ installed: true, rc: 0 });

	// Planted missing grade: the build check and the native claim agree, and custody is untouched.
	const missing = makeFixture({ withVerdict: false });
	const plantedGate = gateOf(missing);
	expect(plantedGate.ok).toBe(false);
	expect(plantedGate.reasons).toContain("VERDICT_MISSING");
	const refused = update(missing, ["--claim"]);
	const mutated = readFileSync(missing.trackerFile, "utf8") !== missing.trackerBefore || existsSync(missing.callsLog);
	if (refused.rc !== 4 || !refused.err.includes("REFUSED_PLAN_GATE") || !refused.err.includes("VERDICT_MISSING") || mutated) {
		console.error("not ok P_CLAIM_NATIVE");
	}
	expect(refused.rc, refused.err).toBe(4);
	expect(refused.err).toContain("LINT_REFUSED");
	expect(refused.err).toContain("REFUSED_PLAN_GATE");
	expect(refused.err).toContain("VERDICT_MISSING");
	expect(refused.err).toContain("omp-kit planning score");
	expect(mutated).toBe(false);
	expect(JSON.parse(readFileSync(missing.trackerFile, "utf8"))[0]).toMatchObject({ status: "open", assignee: null });
	const activated = update(missing, ["--status", "in_progress"]);
	expect(activated.rc, activated.err).toBe(4);
	expect(activated.err).toContain("REFUSED_PLAN_GATE");
	expect(activated.err).toContain("VERDICT_MISSING");
	expect(mutated).toBe(false);
}, fixtureDeadlineS(60) * 1000);

test("conveyor claim_readiness P_CLAIM_INTAKE", () => {
	const missing = makeFixture({ withVerdict: false, emptyTracker: true });
	// Creation is not a claim: a missing-grade task may be recorded for triage.
	const createAccept = `${ACCEPT}\n- [ ] [a] [build] planted: bad input refused: \`false\` -> rc 1`;
	const created = runFixture([
		"python3", "-I", join(root, "scripts", "br-create-lint.py"), "create", "Triage task", "-t", "task", "-p", "2",
		"-l", "mission:demo", "--description", DESCRIPTION, "--acceptance-criteria", createAccept,
	], { cwd: missing.repo, env: envFor(missing, { BR_CREATE_REAL: missing.br, BR_CREATE_PROJECT: missing.repo }) });
	expect(created.rc, decode(created.stderr)).toBe(0);
	writeFileSync(missing.trackerFile, missing.trackerBefore);
	const recorded = readFileSync(missing.trackerFile, "utf8");
	// The same bead cannot claim build custody without a grade.
	const refused = update(missing, ["--claim"]);
	expect(refused.rc, refused.err).toBe(4);
	expect(refused.err).toContain("REFUSED_PLAN_GATE");
	expect(refused.err).toContain("VERDICT_MISSING");
	expect(readFileSync(missing.trackerFile, "utf8")).toBe(recorded);
	expect(existsSync(missing.callsLog)).toBe(false);
	expect(JSON.parse(recorded)[0]).toMatchObject({ status: "open", assignee: null });
	// Triage status changes are not build claims.
	expect(update(missing, ["--status", "blocked"]).rc).toBe(0);
}, fixtureDeadlineS(60) * 1000);

test("conveyor claim_readiness unpacked release", () => {
	const releaseRoot = join(ownedTmp("claim-readiness-release").path, "release");
	mkdirSync(join(releaseRoot, "scripts"), { recursive: true });
	mkdirSync(join(releaseRoot, "bin"), { recursive: true });
	// Copy the script under test (plant-parent switches this to the parent revision).
	const releaseScript = join(releaseRoot, "scripts", "br-update-lint.py");
	copyFileSync(script, releaseScript);
	const launcher = `#!${process.execPath}\nimport { runCli } from ${JSON.stringify(join(root, "src", "cli.ts"))};\nprocess.exitCode = await runCli(process.argv.slice(2));\n`;
	writeFileSync(join(releaseRoot, "bin", "omp-kit"), launcher, { mode: 0o755 });
	expect(existsSync(join(releaseRoot, "src", "plan-gate.ts"))).toBe(false);
	expect(existsSync(join(releaseRoot, "src", "planning-score.ts"))).toBe(false);

	const valid = makeFixture();
	expect(gateOf(valid).ok).toBe(true);
	const admitted = updateWith(releaseScript, valid, ["--claim"]);
	expect(admitted.rc, admitted.err).toBe(0);
	expect(admitted.err).not.toContain("REFUSED_PLAN_GATE");
	expect(untouched(valid)).toBe(true);

	const missing = makeFixture({ withVerdict: false });
	expect(gateOf(missing).reasons).toContain("VERDICT_MISSING");
	const refused = updateWith(releaseScript, missing, ["--claim"]);
	expect(refused.rc, refused.err).toBe(4);
	expect(refused.err).toContain("REFUSED_PLAN_GATE");
	expect(refused.err).toContain("VERDICT_MISSING");
	expect(refused.err).not.toContain("PLAN_GATE_UNVERIFIED");
	expect(untouched(missing)).toBe(true);
}, fixtureDeadlineS(60) * 1000);

test("module ceiling claim_readiness", () => {
	// Immediate parent ea48ab380e... measured from its Git blob.
	const parent = { lines: 977, bytes: 47221, longestByteLine: 165 };
	const target = "scripts/br-update-lint.py";
	const text = readFileSync(join(root, target), "utf8");
	const candidate = {
		lines: lineCount(text), bytes: Buffer.byteLength(text),
		longestByteLine: Math.max(...text.split("\n").map((line) => Buffer.byteLength(line))),
	};
	expect(moduleSizeFinding(target, candidate.lines, parent.lines)).toBeNull();
	expect(candidate.lines).toBeLessThanOrEqual(parent.lines);
	expect(candidate.longestByteLine).toBeLessThanOrEqual(parent.longestByteLine);
	console.log(`claim_readiness module ceiling ${JSON.stringify({ parent, candidate })}`);
});

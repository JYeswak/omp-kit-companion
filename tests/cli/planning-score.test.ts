import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { diagnose } from "../../src/diagnostics.ts";
import { renderOutput } from "../../src/output.ts";
import type { PresentationResult } from "../../src/output.ts";
import { record } from "../../src/mcp-sources.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import * as api from "../../src/planning-score.ts";
afterAll(cleanupAllOwnedTmp);

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const scratch = ownedTmp("planning-score-test", { root: scratchRoot }).path;

function fixture(label: string): string {
	const path = join(scratch, label);
	mkdirSync(path, { recursive: true });
	return path;
}

async function scoreApi() {
	const module = await import(process.env.PLAN_SCORE_MODULE ?? "../../src/planning-score.ts").catch(() => null);
	if (!module) {
		expect(module).not.toBeNull();
		return null;
	}
	return module;
}

const tuning = {
	targets: {
		plan_present: true, plan_rounds: 4, plan_last_diff: 0.05, converted_once: 1, coverage_checks: 1,
		polish_rounds: 6, polish_last_changed: 0.05, bead_self_contained_median_chars: 300,
		bead_self_contained_acceptance_present_share: 0.4, bead_self_contained_deps_per_bead: 1,
		bead_breadth_max_files: 5, bead_breadth_max_components: 3, plan_to_code_hours: 24, plan_ship_ratio_7d: 2,
	},
	weights: { plan_present: 1, plan_rounds: 1, plan_last_diff: 1, converted_once: 1, coverage_checks: 1,
		polish_rounds: 1, polish_last_changed: 1, bead_self_contained: 1, bead_breadth: 1,
		plan_to_code_hours: 1, plan_ship_ratio_7d: 1, main_green: 1 },
};
const now = 1_800_000_000;
const day = 86_400;
function commit(sha: string, subject: string, timestamp: number, extra: Record<string, unknown> = {}) {
	return { sha, subject, timestamp, ...extra };
}
function bead(id: string, extra: Record<string, unknown> = {}) {
	return { id, title: "Mission item", description: "Plan: PLAN_demo.md section 1. " + "detail ".repeat(55) + "Names tests.",
		acceptance_criteria: "Test outcomes are verified in `src/demo/worker.ts`.", status: "open", dependencies: [{ depends_on_id: "root", type: "blocks" }], ...extra };
}
function passingSnapshot() {
	const planBeads = Array.from({ length: 20 }, (_, i) => bead("b" + i));
	const prior = planBeads.map((item) => ({ ...item }));
	const polished = planBeads.map((item, i) => i === 0 ? { ...item, notes: "last polish" } : { ...item });
	const tenDaysAgo = now - 10 * day;
	const repoCommits = [
		commit("draft", "plan(demo): draft", tenDaysAgo, { changedPaths: ["PLAN_demo.md"] }),
		commit("review1", "plan(demo): review round 1", tenDaysAgo + 600, { changedPaths: ["PLAN_demo.md"], planDiffRatio: 0.01 }),
		commit("review2", "plan(demo): review round 2", tenDaysAgo + 1200, { changedPaths: ["PLAN_demo.md"], planDiffRatio: 0.01 }),
		commit("review3", "plan(demo): review round 3", tenDaysAgo + 1800, { changedPaths: ["PLAN_demo.md"], planDiffRatio: 0.01 }),
		commit("review4", "plan(demo): review round 4", tenDaysAgo + 2400, { changedPaths: ["PLAN_demo.md"], planDiffRatio: 0.01 }),
		commit("code-first", "feat: first code", tenDaysAgo + 7200, { changedPaths: ["src/demo.ts"] }),
		commit("code-recent", "feat: recent code", now - 3600, { changedPaths: ["src/demo.ts"] }),
	];
	const trackerCommits = [
		commit("convert", "beads(demo): convert", tenDaysAgo + 3000, { changedPaths: [".beads/issues.jsonl"] }),
		commit("coverage", "beads(demo): coverage check 1", tenDaysAgo + 3600, { changedPaths: [".beads/issues.jsonl"] }),
		...Array.from({ length: 6 }, (_, i) => commit("polish" + i, "beads(demo): polish round " + (i + 1), tenDaysAgo + 4000 + i * 100, { changedPaths: [".beads/issues.jsonl"] })),
	];
	return {
		repoPath: "/fixture/repo", trackerPath: "/fixture/repo", mission: "demo", planPath: "PLAN_demo.md", planExists: true,
		repoCommits, trackerCommits, beads: planBeads, polishPreviousBeads: prior, polishCurrentBeads: polished,
		nowEpochSeconds: now, stage: "plan",
		ci: { mode: "local", check: "bun test", branchHeadSha: "code-recent", localReceipts: [{ sha: "code-recent", exit_code: 0, time: new Date(now * 1000).toISOString() }] },
	};
}


test("JSON mode emits one envelope per score row", () => {
	const result: PresentationResult = { code: 0, data: {} };
	const withRows = Object.assign(result, { jsonl: [
		{ kind: "mission", mission: "demo", status: "PASS" },
		{ kind: "overall", status: "PASS" },
	] });
	const rendered = renderOutput(withRows, { toolVersion: "test", schemaVersion: "1", json: true });
	const lines = rendered.stdout.trimEnd().split("\n");
	expect(lines).toHaveLength(2);
	expect(JSON.parse(lines[0]!).data).toMatchObject({ kind: "mission", mission: "demo" });
	expect(JSON.parse(lines[1]!).data).toMatchObject({ kind: "overall", status: "PASS" });
});

test("doctor compares the kit-owned planning skill to a fixture HOME without writing either copy", async () => {
	const root = fixture("doctor-kit");
	const home = fixture("doctor-home");
	const source = join(root, "skills", "jeff-planning-enhanced", "SKILL.md");
	const copy = join(home, ".agents", "skills", "jeff-planning-enhanced", "SKILL.md");
	mkdirSync(join(root, "skills", "jeff-planning-enhanced"), { recursive: true });
	mkdirSync(join(home, ".agents", "skills", "jeff-planning-enhanced"), { recursive: true });
	const original = Buffer.from("kit-owned planning protocol\n");
	writeFileSync(source, original);
	writeFileSync(copy, original);
	const matching = await diagnose({ root, home, scope: "kit" });
	expect(matching.find((item) => item.component === "planning_skill")?.status).toBe("OK");
	const changed = Buffer.from(original);
	changed[0] = changed[0]! ^ 1;
	writeFileSync(copy, changed);
	const drifted = await diagnose({ root, home, scope: "kit" });
	expect(drifted.find((item) => item.component === "planning_skill")?.status).toBe("DRIFT");
	expect(readFileSync(source)).toEqual(original);
	expect(readFileSync(copy)).toEqual(changed);
});

test("the protocol fixture passes every planning metric", async () => {
	const api = await scoreApi();
	if (!api) return;
	const result = api.scorePlanningSnapshot(passingSnapshot(), tuning);
	expect(result.status).toBe("PASS");
	for (const metric of Object.values(result.metrics)) expect(metric.status).toBe("PASS");
	expect(result.weighted_score).toBe(100);
});

test("partial commit history reports unknown for every historical metric", async () => {
	const api = await scoreApi();
	if (!api) return;
	const result = api.scorePlanningSnapshot({ ...passingSnapshot(), repoCommits: null }, tuning);
	expect(result.metrics.plan_last_diff).toMatchObject({ value: null, status: "UNKNOWN" });
});

test("fleet weighted score includes each mission metric instance", async () => {
	const api = await scoreApi();
	if (!api) return;
	const passing = api.scorePlanningSnapshot(passingSnapshot(), tuning);
	const failing = api.scorePlanningSnapshot({ ...passingSnapshot(), mission: "broken", planExists: false }, tuning);
	const overall = api.scorePlanningFleet([passing, failing], tuning);
	expect(overall).toMatchObject({ status: "FAIL", weighted_score: 75 });
});

test("planted planning defects fail only their own metric", async () => {
	const api = await scoreApi();
	if (!api) return;
	const base = passingSnapshot();
	const cases = [
		{ name: "plan_rounds", snapshot: { ...base, repoCommits: base.repoCommits.filter((item) => !item.subject.startsWith("plan(demo): review round 3") && !item.subject.startsWith("plan(demo): review round 4")) } },
		{ name: "plan_last_diff", snapshot: { ...base, repoCommits: base.repoCommits.map((item) => item.sha === "review4" ? { ...item, planDiffRatio: 0.4 } : item) } },
		{ name: "coverage_checks", snapshot: { ...base, trackerCommits: base.trackerCommits.filter((item) => !item.subject.startsWith("beads(demo): coverage check")) } },
		{ name: "polish_last_changed", snapshot: { ...base, polishCurrentBeads: base.polishCurrentBeads.map((item, i) => i < 8 ? { ...item, notes: "planted edit" } : item) } },
		{ name: "plan_ship_ratio_7d", snapshot: { ...base, repoCommits: base.repoCommits.filter((item) => item.sha !== "code-recent").concat(commit("code-one", "feat: one code change", now - 60, { changedPaths: ["src/demo.ts"] })), trackerCommits: base.trackerCommits.concat(Array.from({ length: 20 }, (_, i) => commit("recent-check-" + i, "beads(demo): coverage check " + (i + 2), now - 60 + i, { changedPaths: [".beads/issues.jsonl"] }))) } },
		{ name: "main_green", snapshot: { ...base, ci: { mode: "hosted" } } },
	];
	for (const item of cases) {
		const result = api.scorePlanningSnapshot(item.snapshot, tuning);
		expect(result.metrics[item.name]?.status).not.toBe("PASS");
		for (const [name, metric] of Object.entries(result.metrics)) if (name !== item.name) expect(metric.status).toBe("PASS");
	}
});

test("plan-round target override changes only that verdict", async () => {
	const api = await scoreApi();
	if (!api) return;
	const base = passingSnapshot();
	const twoRounds = { ...base, repoCommits: base.repoCommits.filter((item) => !item.subject.startsWith("plan(demo): review round 3") && !item.subject.startsWith("plan(demo): review round 4")) };
	const defaultResult = api.scorePlanningSnapshot(twoRounds, tuning);
	const override = { ...tuning, targets: { ...tuning.targets, plan_rounds: 2 } };
	const overrideResult = api.scorePlanningSnapshot(twoRounds, override);
	expect(defaultResult.metrics.plan_rounds.status).toBe("FAIL");
	expect(overrideResult.metrics.plan_rounds.status).toBe("PASS");
});

test("A1 excludes parked non-plan beads from polish change share", async () => {
	const api = await scoreApi();
	if (!api) return;
	const base = passingSnapshot();
	const parked = { id: "parked", title: "Deferred", description: "unrelated work", acceptance_criteria: "", status: "parked", labels: ["parked", "mission:demo"], dependencies: [] };
	const parkedAfter = { ...parked, description: "changed parked work" };
	const result = api.scorePlanningSnapshot({ ...base,
		polishPreviousBeads: [...base.polishPreviousBeads, ...Array.from({ length: 20 }, (_, i) => ({ ...parked, id: "parked-" + i }))],
		polishCurrentBeads: [...base.polishCurrentBeads, ...Array.from({ length: 20 }, (_, i) => ({ ...parkedAfter, id: "parked-" + i }))],
	}, tuning);
	expect(result.metrics.polish_last_changed).toMatchObject({ value: 0.05, status: "PASS" });
});

test("A2 coverage checks are not counted as plan review rounds", async () => {
	const api = await scoreApi();
	if (!api) return;
	const base = passingSnapshot();
	const repoCommits = base.repoCommits.filter((item) => !item.subject.startsWith("plan(demo): review round 3") && !item.subject.startsWith("plan(demo): review round 4"));
	const trackerCommits = base.trackerCommits.concat(commit("coverage-extra", "beads(demo): coverage check 2", now, { changedPaths: [".beads/issues.jsonl"] }));
	const result = api.scorePlanningSnapshot({ ...base, repoCommits, trackerCommits }, tuning);
	expect(result.metrics.plan_rounds).toMatchObject({ value: 2, status: "FAIL" });
});

test("A2b review rounds and conversions count with the commit-msg verification-level tag", async () => {
	const api = await scoreApi();
	if (!api) return;
	const base = passingSnapshot();
	const tagged = base.repoCommits.map((item) => item.subject.startsWith("plan(demo): review round") ? { ...item, subject: item.subject + " [selftest]" } : item);
	expect(api.scorePlanningSnapshot({ ...base, repoCommits: tagged }, tuning).metrics.plan_rounds).toMatchObject({ value: 4, status: "PASS" });
	const notALevel = base.repoCommits.map((item) => item.subject.startsWith("plan(demo): review round") ? { ...item, subject: item.subject + " [wip]" } : item);
	expect(api.scorePlanningSnapshot({ ...base, repoCommits: notALevel }, tuning).metrics.plan_rounds).toMatchObject({ value: 0, status: "FAIL" });
});

test("A3 local CI is UNKNOWN without a receipt for the declared branch head", async () => {
	const api = await scoreApi();
	if (!api) return;
	const base = passingSnapshot();
	const stale = api.scorePlanningSnapshot({ ...base, ci: { mode: "local", check: "bun test", branchHeadSha: "head", localReceipts: [{ sha: "old", exit_code: 0, time: new Date(now * 1000).toISOString() }] } }, tuning);
	expect(stale.metrics.main_green).toMatchObject({ value: null, status: "UNKNOWN" });
	const untimed = api.scorePlanningSnapshot({ ...base, ci: { mode: "local", check: "bun test", branchHeadSha: "head", localReceipts: [{ sha: "head", exit_code: 0 }] } }, tuning);
	expect(untimed.metrics.main_green).toMatchObject({ value: null, status: "UNKNOWN" });
	const noCheck = api.scorePlanningSnapshot({ ...base, ci: { mode: "local", branchHeadSha: "head", localReceipts: [{ sha: "head", exit_code: 0, time: new Date(now * 1000).toISOString() }] } }, tuning);
	expect(noCheck.metrics.main_green).toMatchObject({ value: null, status: "UNKNOWN" });
});

test("hosted CI cannot pass without completed success bound to the required workflow and exact head", async () => {
	const api = await scoreApi();
	if (!api) return;
	const ci = { mode: "hosted", requiredWorkflow: "ci.yml", workflowId: 17, workflowPath: ".github/workflows/ci.yml", branchHeadSha: "head",
		run: { databaseId: 101, workflowDatabaseId: 17, workflowName: "CI", headSha: "head", status: "completed", conclusion: "success", createdAt: "2026-10-15T01:00:00Z", attempt: 1 } };
	for (const [status, conclusion, expected] of [
		["completed", "success", "PASS"], ["completed", "failure", "FAIL"], ["completed", "cancelled", "FAIL"],
		["in_progress", "success", "UNKNOWN"], ["queued", "", "UNKNOWN"],
		["completed", "neutral", "UNKNOWN"], ["completed", "skipped", "UNKNOWN"],
	]) {
		const result = api.scorePlanningSnapshot({ ...passingSnapshot(), ci: { ...ci, run: { ...ci.run, status: status!, conclusion: conclusion! } } }, tuning);
		expect(result.metrics.main_green?.status).toBe(expected);
	}
	for (const unbound of [
		{ ...ci, requiredWorkflow: "" }, { ...ci, branchHeadSha: null }, { ...ci, run: null },
		{ ...ci, run: { ...ci.run, headSha: "old" } }, { ...ci, run: { ...ci.run, workflowDatabaseId: 99 } },
	]) expect(api.scorePlanningSnapshot({ ...passingSnapshot(), ci: unbound }, tuning).metrics.main_green?.status).toBe("UNKNOWN");
});

test("hosted collector rejects unrelated and historical greens through the public CLI", () => {
	const result = Bun.spawnSync(["sh", join(repoRoot, "scripts/e2e/planning-main-green.sh")], {
		cwd: repoRoot, env: { ...process.env, KIT: "" }, stdout: "pipe", stderr: "pipe",
	});
	const stdout = new TextDecoder().decode(result.stdout);
	if (result.exitCode !== 0) {
		console.error(stdout);
		console.error(new TextDecoder().decode(result.stderr));
	}
	const observations = new Map<string, unknown>();
	for (const line of stdout.trimEnd().split("\n")) {
		const row: unknown = JSON.parse(line);
		if (record(row) && row.kind === "case" && typeof row.fixture === "string") observations.set(row.fixture, row);
	}
	for (const [fixture, observed] of [
		["unrelated-green-required-red", "FAIL"], ["same-head-newer-red", "FAIL"], ["same-head-newer-cancelled", "FAIL"],
		["same-head-newer-pending", "UNKNOWN"], ["same-run-newer-attempt-red", "FAIL"], ["no-run-at-current-head", "UNKNOWN"],
		["newer-run-for-old-head-must-not-hide-current-green", "PASS"], ["malformed-latest-attempt-cannot-revive-green", "UNKNOWN"],
		["no-required-workflow", "UNKNOWN"], ["workflow-lookup-failed", "UNKNOWN"], ["display-name-not-identity", "UNKNOWN"],
		["required-head-green", "PASS"], ["required-numeric-id-green", "PASS"], ["required-numeric-literal-green", "PASS"],
		["required-full-path-green", "PASS"], ["unrelated-runs-cannot-hide-required-green", "PASS"],
	]) expect(observations.get(fixture!)).toMatchObject({ observed, exit_code: observed === "PASS" ? 0 : observed === "FAIL" ? 1 : 3 });
	expect(result.exitCode).toBe(0);
}, 30_000);

test("A4 uses the mission plan path from its override", async () => {
	const api = await scoreApi();
	if (!api) return;
	const base = passingSnapshot();
	const customPath = "docs/planning/packet.md";
	const beads = base.beads.map((item, i) => i === 0 ? { ...item, description: item.description.replace("PLAN_demo.md", customPath) } : item);
	const result = api.scorePlanningSnapshot({ ...base, planPath: customPath, planExists: true, beads }, tuning);
	expect(result.metrics.plan_present).toMatchObject({ value: true, status: "PASS" });
});

test("A3 A4 and A6 read local CI, plan path and build stage from repo config", async () => {
	const api = await scoreApi();
	if (!api) return;
	expect(typeof api.loadPlanningScoreConfig).toBe("function");
	if (typeof api.loadPlanningScoreConfig !== "function") return;
	const kitRoot = fixture("score-config-kit");
	const repo = fixture("score-config-repo");
	const home = fixture("score-config-home");
	mkdirSync(join(kitRoot, "config"), { recursive: true });
	writeFileSync(join(kitRoot, "config", "planning-score.toml"), readFileSync(join(repoRoot, "config", "planning-score.toml")));
	mkdirSync(join(repo, ".omp"), { recursive: true });
	writeFileSync(join(repo, ".omp", "planning-score.toml"), "[targets]\nplan_rounds = 2\n[ci]\nmode = \"local\"\ncheck = \"sh scripts/check.sh\"\nbranch = \"develop\"\nreceipts = \"receipts\"\n[missions.demo]\nplan = \"docs/planning/packet.md\"\nstage = \"build\"\n");
	const config = api.loadPlanningScoreConfig(kitRoot, repo, home);
	expect(config.tuning.targets.plan_rounds).toBe(2);
	expect(config.raw).toMatchObject({ missions: { demo: { plan: "docs/planning/packet.md", stage: "build" } }, ci: { mode: "local", check: "sh scripts/check.sh", branch: "develop", receipts: "receipts" } });
});

for (const scope of ["base", "override"] as const) {
	for (const legacy of ["test_share", "bead_self_contained_test_share"]) {
		for (const mixed of [false, true]) {
			test(`A5 rejects ${legacy} in ${scope} targets${mixed ? " beside the new key" : ""}`, async () => {
				const api = await scoreApi();
				if (!api) return;
				const label = scope + "-" + legacy + "-" + mixed;
				const kitRoot = fixture("legacy-kit-" + label);
				const repo = fixture("legacy-repo-" + label);
				mkdirSync(join(kitRoot, "config"), { recursive: true });
				mkdirSync(join(repo, ".omp"), { recursive: true });
				const current = readFileSync(join(repoRoot, "config", "planning-score.toml"), "utf8");
				const replacement = "bead_self_contained_acceptance_present_share";
				const legacyBase = mixed
					? current.replace("[targets]", "[targets]\n" + legacy + " = 0.9")
					: current.replaceAll(replacement, legacy);
				writeFileSync(join(kitRoot, "config", "planning-score.toml"), scope === "base" ? legacyBase : current);
				if (scope === "override") writeFileSync(join(repo, ".omp", "planning-score.toml"),
					"[targets]\n" + legacy + " = 0.9\n" + (mixed ? replacement + " = 0.1\n" : ""));
				expect(() => api.loadPlanningScoreConfig(kitRoot, repo, fixture("legacy-home-" + label))).toThrow(replacement);
			});
		}
	}
}

test("A5 repo override cannot lower the acceptance completeness invariant", async () => {
	const api = await scoreApi();
	if (!api) return;
	const kitRoot = fixture("acceptance-invariant-kit");
	const repo = fixture("acceptance-invariant-repo");
	const home = fixture("acceptance-invariant-home");
	mkdirSync(join(kitRoot, "config"), { recursive: true });
	mkdirSync(join(repo, ".omp"), { recursive: true });
	writeFileSync(join(kitRoot, "config", "planning-score.toml"), readFileSync(join(repoRoot, "config", "planning-score.toml")));
	writeFileSync(join(repo, ".omp", "planning-score.toml"), "[targets]\nbead_self_contained_acceptance_present_share = 0\n");
	const config = api.loadPlanningScoreConfig(kitRoot, repo, home);
	const base = passingSnapshot();
	const beads = [{ ...base.beads[0]!, acceptance_criteria: "" }];
	const result = api.scorePlanningSnapshot({ ...base, beads }, config.tuning);
	expect(result.metrics.bead_self_contained.status).toBe("FAIL");
	expect(result.metrics.bead_self_contained.target).toMatchObject({ acceptance_present_share: "= 1" });
	expect(result.metrics.bead_self_contained.evidence?.configured_acceptance_present_share).toBe(0);
});


// PLANPORT1 (ompkit-f1zn5): `planning score` finds the plan from <repo>/.omp/plan.toml and counts review rounds from review files.
function planConfigRepo(label: string, opts: { reviewFiles: boolean; config: string | null; roundCommits?: number }) {
	const repo = fixture("plan-config-" + label);
	const home = fixture("plan-config-home-" + label);
	const git = (args: string[]) => {
		const result = Bun.spawnSync(["git", ...args], { cwd: repo, stdout: "pipe", stderr: "pipe" });
		expect(result.exitCode, result.stderr.toString()).toBe(0);
	};
	git(["init", "--quiet"]);
	git(["config", "user.name", "Plan Fixture"]);
	git(["config", "user.email", "plan-fixture@example.invalid"]);
	mkdirSync(join(repo, ".omp"), { recursive: true });
	mkdirSync(join(repo, ".beads"), { recursive: true });
	mkdirSync(join(repo, "docs", "stamp", "reviews"), { recursive: true });
	const planLines = Array.from({ length: 100 }, (_, i) => "line " + i);
	writeFileSync(join(repo, "docs", "stamp", "plan.md"), planLines.join("\n") + "\n");
	writeFileSync(join(repo, ".beads", "issues.jsonl"), JSON.stringify({ id: "s1", title: "Ship it", description: "Plan: docs/stamp/plan.md §1",
		acceptance_criteria: "verified", status: "open", issue_type: "task", dependencies: [] }) + "\n");
	writeFileSync(join(repo, ".omp", "planning-score.toml"), "[ci]\nmode = \"local\"\ncheck = \"true\"\nbranch = \"main\"\nreceipts = \"receipts\"\n");
	if (opts.config !== null) writeFileSync(join(repo, ".omp", "plan.toml"), opts.config);
	git(["add", "-A"]);
	git(["commit", "--quiet", "-m", "draft [test]"]);
	git(["branch", "-M", "main"]);
	if (opts.reviewFiles) {
		writeFileSync(join(repo, "docs", "stamp", "reviews", "round1-muse.md"), "R1\n");
		writeFileSync(join(repo, "docs", "stamp", "reviews", "findings.jsonl"),
			JSON.stringify({ id: "muse:C1", family: "muse", round: 1, severity: "critical" }) + "\n" +
			JSON.stringify({ id: "grok:M1", family: "grok", round: 2, severity: "minor" }) + "\n");
		git(["add", "-A"]);
		git(["commit", "--quiet", "-m", "review round 1 [test]"]);
		planLines[0] = "line 0 revised";
		writeFileSync(join(repo, "docs", "stamp", "plan.md"), planLines.join("\n") + "\n");
		writeFileSync(join(repo, "docs", "stamp", "reviews", "round2-grok.md"), "R2\n");
		writeFileSync(join(repo, "docs", "stamp", "reviews", "round2b-verify-grok.md"), "R2b\n");
		git(["add", "-A"]);
		git(["commit", "--quiet", "-m", "review round 2 [test]"]);
	}
	for (let i = 1; i <= (opts.roundCommits ?? 0); i++) git(["commit", "--quiet", "--allow-empty", "-m", "plan(stamp): review round " + i + " [test]"]);
	return { repo, home };
}
async function scoreRows(repo: string, home: string, planConfig?: string) {
	const api = await scoreApi();
	if (!api) return [];
	const result = api.runPlanningScore({ kitRoot: repoRoot, repoPath: repo, home, ...(planConfig ? { planConfig } : {}) });
	return (result.jsonl ?? []).filter((row): row is Record<string, unknown> => record(row) && row.kind === "mission");
}
const stampConfig = "[plan]\nname = \"stamp\"\npath = \"docs/stamp/plan.md\"\nreviews = \"docs/stamp/reviews\"\n";

test("PLANPORT1 plan config names the plan and review files count its rounds", async () => {
	const { repo, home } = planConfigRepo("files", { reviewFiles: true, config: stampConfig });
	const rows = await scoreRows(repo, home);
	const stamp = rows.find((row) => row.mission === "stamp");
	if (!stamp || !record(stamp.metrics)) throw new Error("plan-config mission missing: " + JSON.stringify(rows));
	expect(stamp.metrics.plan_present).toMatchObject({ value: true, status: "PASS", evidence: { plan_path: "docs/stamp/plan.md", file_exists: true, citing_beads: 1 } });
	// Files round1, round2, round2b plus findings rounds 1 and 2: three distinct rounds.
	expect(stamp.metrics.plan_rounds).toMatchObject({ value: 3, evidence: { source: "review_files", rounds: ["1", "2", "2b"], files: 3 } });
	// The commit that recorded round 2b changed 2 of 200 plan lines (1 removed + 1 added over old+new line counts).
	expect(stamp.metrics.plan_last_diff).toMatchObject({ value: 0.01, status: "PASS", evidence: { source: "review_files" } });
});

// PLANSCORETRACKER1 (ompkit-60ts4): a fleet row whose tracker is the beads database path the
// fleet-lessons overlay writes (`<repo>/.beads/beads.db`) or the `.beads` directory must score the
// repository that holds it, not run `git log` on the database file and report UNKNOWN
// "Repository or tracker history is unreadable".
test("plan-score-tracker-database-path: a fleet row whose tracker is a beads database path scores real metrics", async () => {
	for (const [label, trackerSuffix] of [["db", ".beads/beads.db"], ["dir", ".beads"]] as const) {
		const { repo, home } = planConfigRepo("tracker-" + label, { reviewFiles: false, config: stampConfig });
		writeFileSync(join(repo, ".beads", "beads.db"), "");
		const overlayDir = join(home, ".config", "omp-kit");
		mkdirSync(overlayDir, { recursive: true });
		writeFileSync(join(overlayDir, "fleet.toml"),
			"[fleet]\nrepos = [\n  { name = \"fixture\", path = " + JSON.stringify(repo) + ", tracker = " + JSON.stringify(join(repo, trackerSuffix)) + " },\n]\n");
		const previous = process.env.XDG_CONFIG_HOME;
		process.env.XDG_CONFIG_HOME = join(home, ".config");
		let rows: Record<string, unknown>[] = [];
		try { rows = await scoreRows(repo, home); }
		finally {
			if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
			else process.env.XDG_CONFIG_HOME = previous;
		}
		const stamp = rows.find((row) => row.mission === "stamp");
		if (!stamp || !record(stamp.metrics)) throw new Error("tracker " + label + " left no scored mission: " + JSON.stringify(rows));
		expect(JSON.stringify(stamp.metrics)).not.toContain("Repository or tracker history is unreadable");
		expect(stamp.metrics.plan_present).toMatchObject({ value: true, status: "PASS" });
	}
});

// PLANSCOREFIX1 (ompkit-k76ww): the scorer reads the `round_N_*` layout the skill teaches.
test("PLANSCOREFIX1 round_N_*, round-N and roundN- review files each read as round N; rounds.md and round_x_review.md match nothing", async () => {
	const { repo, home } = planConfigRepo("roundfiles", { reviewFiles: false, config: stampConfig });
	const reviews = join(repo, "docs", "stamp", "reviews");
	const named = ["round_1_review.md", "round-2.md", "round3-muse.md", "round_4b_verify.md", "round_5.md"];
	const unmatched = ["rounds.md", "round_x_review.md", "notes_round_9.md", "round.md"];
	for (const name of [...named, ...unmatched]) writeFileSync(join(reviews, name), name + "\n");
	for (const args of [["add", "-A"], ["commit", "--quiet", "-m", "review rounds [test]"]]) {
		const result = runSync(["git", ...args], { cwd: repo, deadline_s: fixtureDeadlineS(60) });
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
	}
	const stamp = (await scoreRows(repo, home)).find((row) => row.mission === "stamp");
	if (!stamp || !record(stamp.metrics)) throw new Error("plan-config mission missing");
	expect(stamp.metrics.plan_rounds).toMatchObject({ value: 5, status: "PASS", target: ">= 5", evidence: { source: "review_files", rounds: ["1", "2", "3", "4b", "5"], files: 5 } });
});

test("PLANSCOREFIX1 control: only unmatched round-ish names leave no review-file rounds", async () => {
	const { repo, home } = planConfigRepo("roundnone", { reviewFiles: false, config: stampConfig });
	const reviews = join(repo, "docs", "stamp", "reviews");
	for (const name of ["rounds.md", "round_x_review.md"]) writeFileSync(join(reviews, name), name + "\n");
	const stamp = (await scoreRows(repo, home)).find((row) => row.mission === "stamp");
	if (!stamp || !record(stamp.metrics)) throw new Error("plan-config mission missing");
	expect(stamp.metrics.plan_rounds).toMatchObject({ value: 0, status: "FAIL" });
	expect(record(stamp.metrics.plan_rounds) ? stamp.metrics.plan_rounds.evidence : null).toBeUndefined();
});

test("PLANSCOREFIX1 skill-targets: shipped config and SKILL.md metrics table state the same diagnostic round floors", async () => {
	const api = await scoreApi();
	if (!api) return;
	const toml = readFileSync(join(repoRoot, "config", "planning-score.toml"), "utf8").split("\n");
	for (const [key, value] of [["plan_rounds", 5], ["polish_rounds", 8]] as const) {
		const at = toml.findIndex((line) => line.startsWith(key + " = "));
		expect(toml[at]).toBe(key + " = " + value);
		expect(toml[at - 1]).toBe("# diagnostic floor, not readiness");
	}
	const config = api.loadPlanningScoreConfig(repoRoot, fixture("skill-targets-repo"), fixture("skill-targets-home"));
	expect(config.tuning.targets).toMatchObject({ plan_rounds: 5, polish_rounds: 8 });
	const skill = readFileSync(join(repoRoot, "skills", "jeff-planning-enhanced", "SKILL.md"), "utf8");
	const cell = (metric: string) => skill.split("\n").find((line) => line.startsWith("| `" + metric + "` |"))?.split("|")[3]?.trim();
	expect(cell("plan_rounds")).toBe("≥ 5");
	expect(cell("polish_rounds")).toBe("≥ 8, or steady earlier");
});

test("PLANPORT1 control: without review files, rounds come from commit subjects", async () => {
	const { repo, home } = planConfigRepo("subjects", { reviewFiles: false, config: stampConfig, roundCommits: 2 });
	const rows = await scoreRows(repo, home);
	const stamp = rows.find((row) => row.mission === "stamp");
	if (!stamp || !record(stamp.metrics)) throw new Error("plan-config mission missing");
	expect(stamp.metrics.plan_rounds).toMatchObject({ value: 2, status: "FAIL" });
	expect(record(stamp.metrics.plan_rounds) ? stamp.metrics.plan_rounds.evidence : null).toBeUndefined();
});

test("PLANPORT1 an outside plan config scores a repo without writing it; absent and escaping configs are UNKNOWN", async () => {
	const { repo, home } = planConfigRepo("override", { reviewFiles: true, config: null });
	expect(await scoreRows(repo, home)).not.toContainEqual(expect.objectContaining({ mission: "stamp" }));
	const outside = join(fixture("plan-config-outside"), "plan.toml");
	writeFileSync(outside, stampConfig);
	const stamp = (await scoreRows(repo, home, outside)).find((row) => row.mission === "stamp");
	expect(stamp).toMatchObject({ metrics: { plan_rounds: { value: 3 } } });
	const absent = await scoreRows(repo, home, join(fixture("plan-config-absent"), "plan.toml"));
	expect(absent).toEqual([expect.objectContaining({ status: "UNKNOWN", metrics: expect.objectContaining({ plan_present: expect.objectContaining({ evidence: { reason: expect.stringContaining("Plan config not found") } }) }) })]);
	writeFileSync(outside, "[plan]\nname = \"stamp\"\npath = \"../escape.md\"\n");
	const escaping = await scoreRows(repo, home, outside);
	expect(escaping).toEqual([expect.objectContaining({ status: "UNKNOWN", metrics: expect.objectContaining({ plan_present: expect.objectContaining({ evidence: { reason: expect.stringContaining("outside the repository") } }) }) })]);
});


test("A5 prose acceptance is presence, not test evidence", async () => {
	const api = await scoreApi();
	if (!api) return;
	const base = passingSnapshot();
	const prose = { ...base.beads[0]!, description: "PLAN_demo.md " + "detail ".repeat(50), acceptance_criteria: "looks good" };
	const result = api.scorePlanningSnapshot({ ...base, beads: [prose] }, tuning);
	const quality = result.metrics.bead_self_contained;
	expect(quality.status).toBe("PASS");
	expect(quality.value).toMatchObject({ acceptance_present_share: 1 });
	expect(quality.value).not.toHaveProperty("test_share");
	expect(quality.target).not.toHaveProperty("test_share");
	const unreadable = api.scorePlanningSnapshot({ ...base, beads: null }, tuning);
	expect(unreadable.metrics.bead_self_contained.target).not.toHaveProperty("test_share");
});

test("A5 acceptance completeness is invariant; density is telemetry and old thresholds cannot waive it", async () => {
	const api = await scoreApi();
	if (!api) return;
	const base = passingSnapshot();
	const beads = [
		{ ...base.beads[0]!, acceptance_criteria: "looks good", dependencies: [] },
		{ ...base.beads[1]!, acceptance_criteria: " \n\t ", dependencies: Array.from({ length: 20 }, (_, i) => ({ depends_on_id: "fake-" + i, type: "blocks" })) },
	];
	const permissive = { ...tuning, targets: { ...tuning.targets,
		bead_self_contained_acceptance_present_share: 0, bead_self_contained_deps_per_bead: 0 } };
	const quality = api.scorePlanningSnapshot({ ...base, beads }, permissive).metrics.bead_self_contained;
	expect(quality.value).toMatchObject({ acceptance_present_share: 0.5, deps_per_bead: 10, applicable_beads: 2 });
	expect(quality.target).toMatchObject({ acceptance_present_share: "= 1", deps_per_bead: "telemetry only" });
	expect(quality.status).toBe("FAIL");
	expect(quality.evidence?.missing_acceptance_ids).toEqual(["b1"]);
});

test("A5 sparse valid tree and singleton pass; empty and excluded-only cohorts are UNKNOWN", async () => {
	const api = await scoreApi();
	if (!api) return;
	const base = passingSnapshot();
	const sparse = base.beads.slice(0, 2).map((item) => ({ ...item, dependencies: [] }));
	expect(api.scorePlanningSnapshot({ ...base, beads: sparse }, tuning).metrics.bead_self_contained.status).toBe("PASS");
	expect(api.scorePlanningSnapshot({ ...base, beads: [sparse[0]!] }, tuning).metrics.bead_self_contained.status).toBe("PASS");
	for (const beads of [[], [{ ...sparse[0]!, issue_type: "epic" }], [{ ...sparse[0]!, status: "closed" }]]) {
		expect(api.scorePlanningSnapshot({ ...base, beads }, tuning).metrics.bead_self_contained.status).toBe("UNKNOWN");
	}
});

test("A5 unknown types/statuses remain in scope and missing acceptance dominates", async () => {
	const api = await scoreApi();
	if (!api) return;
	const base = passingSnapshot();
	const beads = [
		{ ...base.beads[0]!, acceptance_criteria: "present", issue_type: "custom", status: "open" },
		{ ...base.beads[1]!, acceptance_criteria: " ", issue_type: "mystery", status: "unrecognized" },
	];
	const quality = api.scorePlanningSnapshot({ ...base, beads }, tuning).metrics.bead_self_contained;
	expect(quality.status).toBe("FAIL");
	expect(quality.value).toMatchObject({ applicable_beads: 2, acceptance_present_share: 0.5 });
});
test("A5 malformed and empty tracker cohorts stay UNKNOWN", async () => {
	const api = await scoreApi();
	if (!api) return;
	const base = passingSnapshot();
	expect(api.scorePlanningSnapshot({ ...base, beads: null }, tuning).metrics.bead_self_contained.status).toBe("UNKNOWN");
	expect(api.scorePlanningSnapshot({ ...base, beads: [] }, tuning).metrics.bead_self_contained.status).toBe("UNKNOWN");
});

// Outside delivery audit planning corpus: keep the exact 22 A5 outcomes.
// The score tests presence and description length, not DAG validity or approval to build.
{
	const task = (id: string, extra: api.PlanningBead = {}): api.PlanningBead => ({
		id, issue_type: "task", status: "open", labels: ["mission:proof"], title: `Implement ${id}`,
		description: "A focused product change with named scope, inputs, outputs and a concrete user. ".repeat(5),
		acceptance_criteria: `The declared ${id} outcome is observable at its intended consumer.`,
		dependencies: [], ...extra,
	});
	const dep = (id: string) => ({ depends_on_id: id, type: "blocks" });
	const missing = (id: string) => task(id, { acceptance_criteria: "" });
	const padded = (beads: readonly api.PlanningBead[]) => beads.map((bead) => ({
		...bead, dependencies: [dep("nonexistent"), dep("nonexistent")],
	}));
	const incomplete = [task("present-0"), task("present-1"), missing("missing-2"), missing("missing-3"), missing("missing-4")];
	const cases: ReadonlyArray<readonly [string, readonly api.PlanningBead[] | null, api.PlanningStatus]> = [
		["independent_singleton", [task("one")], "PASS"],
		["independent_three", [task("a"), task("b"), task("c")], "PASS"],
		["sparse_chain", [task("a"), task("b", { dependencies: [dep("a")] }), task("c", { dependencies: [dep("b")] })], "PASS"],
		["branching_tree", [task("root"), task("left", { dependencies: [dep("root")] }), task("right", { dependencies: [dep("root")] }), task("leaf", { dependencies: [dep("left")] })], "PASS"],
		["diamond", [task("root"), task("left", { dependencies: [dep("root")] }), task("right", { dependencies: [dep("root")] }), task("join", { dependencies: [dep("left"), dep("right")] })], "PASS"],
		["dense_acyclic", Array.from({ length: 4 }, (_, i) => task(`d${i}`, { dependencies: Array.from({ length: i }, (_, j) => dep(`d${j}`)) })), "PASS"],
		["two_of_five_without_edges", incomplete, "FAIL"],
		["two_of_five_with_fake_edges", padded(incomplete), "FAIL"],
		["four_of_five_with_fake_edges", padded([task("complete-0"), task("complete-1"), task("complete-2"), task("complete-3"), missing("fifth")]), "FAIL"],
		["whitespace_acceptance", padded([task("a"), task("b", { acceptance_criteria: " \n\t " })]), "FAIL"],
		["nonstring_acceptance", padded([task("a"), task("b", { acceptance_criteria: { text: "not the actual string field" } })]), "FAIL"],
		["unknown_status_cannot_bypass", padded([task("a"), task("b", { status: "mystery", acceptance_criteria: "" })]), "FAIL"],
		["unknown_type_cannot_bypass", padded([task("a"), task("b", { issue_type: "mystery", acceptance_criteria: "" })]), "FAIL"],
		["missing_type_and_status_cannot_bypass", padded([task("a"), task("b", { issue_type: undefined, status: undefined, acceptance_criteria: "" })]), "FAIL"],
		["active_bead_with_history_and_epic", [
			task("active"), task("epic", { issue_type: "epic", description: "", acceptance_criteria: "" }),
			...["closed", "tombstone", "deferred", "parked"].map((status) => task(status, { status, acceptance_criteria: "" })),
		], "PASS"],
		["null_tracker", null, "UNKNOWN"],
		["empty_tracker", [], "UNKNOWN"],
		["epic_only", [task("epic", { issue_type: "epic", acceptance_criteria: "" })], "UNKNOWN"],
		["completed_only", padded([task("closed", { status: "closed" })]), "UNKNOWN"],
		["parked_only", padded([task("parked", { status: "parked" })]), "UNKNOWN"],
		["unrelated_mission", [task("other", { labels: ["mission:elsewhere"] })], "UNKNOWN"],
		["short_description_control", [task("short", { title: "short", description: "short", acceptance_criteria: "check", dependencies: [dep("elsewhere")] })], "FAIL"],
	];
	const snapshot = { ...passingSnapshot(), stage: "build", mission: "proof", planPath: "PLAN_proof.md" };
	for (const [id, beads, expected] of cases) {
		test(`A5 audit vector: ${id}`, () => {
			const before = JSON.stringify(beads);
			const quality = api.scorePlanningSnapshot({ ...snapshot, beads }, tuning).metrics.bead_self_contained;
			expect(quality.status).toBe(expected);
			expect(JSON.stringify(beads)).toBe(before);
		});
	}
}

test("A6 build stage marks historical planning, conversion and polish metrics NOT_APPLICABLE", async () => {
	const api = await scoreApi();
	if (!api) return;
	const result = api.scorePlanningSnapshot({ ...passingSnapshot(), stage: "build" }, tuning);
	for (const name of ["plan_present", "plan_rounds", "plan_last_diff", "converted_once", "coverage_checks", "polish_rounds", "polish_last_changed", "plan_to_code_hours"])
		expect(result.metrics[name]?.status).toBe("NOT_APPLICABLE");
});

test("A7 reconcile is the one conversion event, while convert plus reconcile is two", async () => {
	const api = await scoreApi();
	if (!api) return;
	const base = passingSnapshot();
	const reconcile = { ...base, trackerCommits: base.trackerCommits.filter((item) => !item.subject.startsWith("beads(demo): convert")).concat(commit("reconcile", "beads(demo): reconcile", now - 10 * day, { changedPaths: [".beads/issues.jsonl"] })) };
	const one = api.scorePlanningSnapshot(reconcile, tuning);
	expect(one.metrics.converted_once).toMatchObject({ value: 1, status: "PASS" });
	const two = api.scorePlanningSnapshot({ ...base, trackerCommits: [...base.trackerCommits, commit("reconcile", "beads(demo): reconcile", now - 10 * day, { changedPaths: [".beads/issues.jsonl"] })] }, tuning);
	expect(two.metrics.converted_once).toMatchObject({ value: 2, status: "FAIL" });
});

test("A8 beads doctor catches acceptance written in the description but missing from the field", async () => {
	const root = fixture("beads-project");
	const home = fixture("beads-home");
	mkdirSync(join(root, ".beads"), { recursive: true });
	const issues = [
		{ id: "bad", title: "Legacy bead", description: "## ACCEPTANCE\n- [ ] complete the live path", acceptance_criteria: "", status: "open" },
		{ id: "quiet", title: "Field is canonical", description: "Context mentions acceptance but has no section", acceptance_criteria: "- [ ] outcome is present", status: "open" },
	];
	writeFileSync(join(root, ".beads", "issues.jsonl"), issues.map((issue) => JSON.stringify(issue)).join("\n") + "\n");
	const report = await diagnose({ root, home, project: root, scope: "beads" });
	const finding = report.find((item) => item.component === "beads");
	expect(finding?.status).toBe("FAIL");
	expect(finding?.evidence?.missing_acceptance).toEqual([{ id: "bad", title: "Legacy bead" }]);
});

const dupA = { id: "dup-a", title: "Add deep flag to acfs doctor", description: "Context part of the enhanced doctor epic. What to do add a deep flag that runs functional tests beyond binary existence checks parsing the flag alongside json output. Files scripts lib doctor. Rationale default doctor stays fast while deep mode verifies auth and database connectivity end to end.", acceptance_criteria: "- [ ] deep flag parsed\n- [ ] default doctor unchanged\n- [ ] deep runs functional tests", status: "open" };
const dupB = { id: "dup-b", title: "Add deep flag to acfs doctor", description: "Context part of the enhanced doctor epic. What to do add a deep flag that runs functional tests beyond binary existence checks parsing the flag together with json output. Files scripts lib doctor. Rationale default doctor stays fast while deep mode verifies auth and database connectivity end to end. Document the flag in the cheatsheet.", acceptance_criteria: "- [ ] deep flag parsed\n- [ ] default doctor unchanged\n- [ ] deep runs functional tests", status: "open" };
const distinctA = { id: "distinct-a", title: "Rotate release signing keys", description: "Ceremony generates a fresh minisign keypair inside the hardware vault. Attestation reissues signatures across archived artifacts while custodians witness rotation. Old keys enter revocation quarantine after backups confirm restoration drills.", acceptance_criteria: "- [ ] fresh keypair generated\n- [ ] archives re-signed", status: "open" };
const distinctB = { id: "distinct-b", title: "Translate onboarding tutorial to Spanish", description: "Linguists rewrite the interactive lessons preserving command examples verbatim. Native speakers review idioms and screenshots refresh against the translated interface before publishing the localized learning path.", acceptance_criteria: "- [ ] lessons translated\n- [ ] native review complete", status: "open" };

function writeBeadProject(label: string, issues: unknown[]): { root: string; home: string } {
	const root = fixture(label);
	const home = fixture(label + "-home");
	mkdirSync(join(root, ".beads"), { recursive: true });
	writeFileSync(join(root, ".beads", "issues.jsonl"), (issues as Record<string, unknown>[]).map((issue) => JSON.stringify(issue)).join("\n") + "\n");
	return { root, home };
}

test("A9 doctor and planning score CLI share configured bead breadth", () => {
	const { root, home } = writeBeadProject("bead-breadth-cli", []);
	const cli = join(repoRoot, "src", "cli.ts");
	mkdirSync(join(root, ".omp"), { recursive: true });
	const issue = (id: string, paths: readonly string[]) => {
		let acceptance = "- [ ] Outcome is verified";
		for (const path of paths) acceptance += " `" + path + "`";
		return {
			id, title: id, description: "Acceptance defines the affected file scope.", acceptance_criteria: acceptance,
			status: "open", issue_type: "task", labels: ["mission:demo"], dependencies: [],
		};
	};
	const issues = [
		issue("over-files", ["src/payments/a.ts", "src/payments/b.ts", "src/payments/c.ts", "src/payments/d.ts", "src/payments/e.ts"]),
		issue("over-components", ["src/capture/a.ts", "src/settlement/a.ts", "src/ledger/a.ts"]),
		issue("one-component", ["src/shared/start.ts", "src/shared/finish.ts"]),
		issue("at-limit", ["src/reports/a.ts", "src/reports/b.ts", "src/export/a.ts", "src/export/b.ts"]),
		issue("repeated", ["src/repeated/one.ts", "src/repeated/one.ts", "src/repeated/one.ts"]),
		issue("missing", []),
		issue("unparseable", ["src/unparseable"]),
		{ ...issue("metadata-files", []), notes: breadthScopeNotes("code", ["src/metadata/worker.ts"]) },
		{ ...issue("operations", []), notes: breadthScopeNotes("operational", []) },
		{ ...issue("understated", ["src/required/a.ts", "src/required/b.ts"]),
			notes: breadthScopeNotes("code", ["src/required/a.ts"]) },
		{ ...issue("delivery", []), notes: breadthScopeNotes("code", [
			"src/activation.ts", "tests/cli/activation.test.ts", "changelog.d/activation.md", "ROADMAP.md",
		]) },
		{ ...issue("provenance", ["src/metadata/worker.ts"]),
			description: "Current source src/metadata/worker.ts; read-only research upstream/rch-result.rs.",
			notes: breadthScopeNotes("code", ["src/metadata/worker.ts"], "Current implementation and read-only prior art",
				["upstream/rch-result.rs"]) },
		{ ...issue("functional", []), notes: breadthScopeNotes("code", [
			"src/owned-request.ts", "src/owned-response.ts", "scripts/owned-validation.ts", "tests/cli/owned.test.ts",
		], "Actual bounded ownership fixture", undefined, [{
			name: "request-boundary",
			files: ["src/owned-request.ts", "src/owned-response.ts", "scripts/owned-validation.ts", "tests/cli/owned.test.ts"],
			basis: "Request entry, shared validation, response and its real consumer belong to one boundary",
		}]) },
	];
	const lines: string[] = [];
	for (const item of issues) lines.push(JSON.stringify(item));
	writeFileSync(join(root, ".beads", "issues.jsonl"), lines.join("\n") + "\n");
	const writeConfig = (maxFiles: number, maxComponents: number) => {
		const config = `[targets]\nbead_breadth_max_files = ${maxFiles}\nbead_breadth_max_components = ${maxComponents}\n` +
			"[missions.demo]\nstage = \"build\"\n[ci]\nmode = \"local\"\ncheck = \"true\"\nbranch = \"main\"\nreceipts = \"receipts\"\n";
		writeFileSync(join(root, ".omp", "planning-score.toml"), config);
	};
	const git = (args: string[]) => {
		const result = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
		expect(result.exitCode, result.stderr.toString()).toBe(0);
	};
	git(["init", "--quiet"]);
	git(["config", "user.name", "Bead Fixture"]);
	git(["config", "user.email", "bead-fixture@example.invalid"]);
	git(["commit", "--allow-empty", "-m", "fixture [test]"]);
	git(["branch", "-M", "main"]);
	const env = { ...process.env, HOME: home, PATH: "/usr/bin:/bin", XDG_STATE_HOME: join(home, "state"), TMPDIR: scratch };
	for (const key of ["BEADS_DB", "OMP", "OMP_BIN", "OMP_PATH", "OMP_PROFILE", "PI_PROFILE", "PI_CODING_AGENT_DIR"]) delete env[key];
	const doctorBreadth = () => {
		const result = Bun.spawnSync([process.execPath, cli, "doctor", "--scope", "beads", "--project", root, "--json"], {
			cwd: root, env, stdout: "pipe", stderr: "pipe", timeout: 10_000,
		});
		expect(result.exitCode, result.stderr.toString()).not.toBe(null);
		expect(result.stderr.toString()).toBe("");
		const parsed: unknown = JSON.parse(result.stdout.toString());
		if (!record(parsed) || !record(parsed.data) || !Array.isArray(parsed.data.findings)) return null;
		const findings = parsed.data.findings as unknown[];
		for (const finding of findings) if (record(finding) && finding.component === "bead_breadth") return finding;
		return null;
	};
	const planningMission = () => {
		const result = Bun.spawnSync([process.execPath, cli, "planning", "score", "--repo", root, "--json"], {
			cwd: repoRoot, env, stdout: "pipe", stderr: "pipe", timeout: 10_000,
		});
		expect(result.exitCode, result.stderr.toString()).not.toBe(null);
		const rows: Record<string, unknown>[] = [];
		for (const line of result.stdout.toString().trim().split("\n")) {
			if (!line.trim()) continue;
			const parsed: unknown = JSON.parse(line);
			if (record(parsed) && record(parsed.data)) rows.push(parsed.data);
		}
		for (const row of rows) if (row.kind === "mission") return row;
		return null;
	};
	const breadthMetric = (mission: Record<string, unknown> | null) => {
		if (!mission || !record(mission.metrics)) return null;
		const breadth = mission.metrics.bead_breadth;
		return record(breadth) ? breadth : null;
	};
	writeConfig(4, 2);
	const diagnosed = doctorBreadth();
	const scored = breadthMetric(planningMission());
	if (!diagnosed || !record(diagnosed.evidence) || !scored) throw new Error("A9 CLI output omitted bead breadth evidence");
	const diagnosedEvidence = diagnosed.evidence;
	const scoredEvidence = record(scored.evidence) ? scored.evidence : null;
	const oversizedIds = ["over-files", "over-components"];
	expect(diagnosed.status).toBe("FAIL");
	expect(diagnosedEvidence.oversized_ids).toEqual(oversizedIds);
	expect(diagnosedEvidence.unknown_ids).toEqual(["missing", "understated", "unparseable"]);
	expect(scored.status).toBe("FAIL");
	if (!record(scored.value) || !scoredEvidence) throw new Error("A9 planning score omitted breadth evidence");
	expect(scored.value.oversized_ids).toEqual(oversizedIds);
	expect(scoredEvidence.oversized_ids).toEqual(oversizedIds);
	expect(scoredEvidence.unknown_ids).toEqual(["missing", "understated", "unparseable"]);
	const declaredScopes = [
		{ id: "metadata-files", kind: "code", files: ["src/metadata/worker.ts"] },
		{ id: "operations", kind: "operational", files: [] },
		{ id: "delivery", kind: "code", files: [
			"ROADMAP.md", "changelog.d/activation.md", "src/activation.ts", "tests/cli/activation.test.ts",
		] },
		{ id: "provenance", kind: "code", files: ["src/metadata/worker.ts"], read_only: ["upstream/rch-result.rs"] },
		{ id: "functional", kind: "code", files: [
			"scripts/owned-validation.ts", "src/owned-request.ts", "src/owned-response.ts", "tests/cli/owned.test.ts",
		], components: [{ name: "request-boundary", files: [
			"scripts/owned-validation.ts", "src/owned-request.ts", "src/owned-response.ts", "tests/cli/owned.test.ts",
		], basis: expect.any(String) }] },
	];
	expect(diagnosedEvidence.declared_scopes).toMatchObject(declaredScopes);
	expect(scoredEvidence.declared_scopes).toMatchObject(declaredScopes);
	const details = diagnosedEvidence.oversized_beads;
	if (!Array.isArray(details)) throw new Error("A9 doctor omitted measured spans");
	let filesSuggestion = "";
	let componentsSuggestion = "";
	let fileCount = 0;
	let componentCount = 0;
	for (const item of details) {
		if (!record(item)) continue;
		if (item.id === "over-files") {
			filesSuggestion = typeof item.split_suggestion === "string" ? item.split_suggestion : "";
			fileCount = typeof item.file_count === "number" ? item.file_count : 0;
			componentCount = typeof item.component_count === "number" ? item.component_count : 0;
		}
		if (item.id === "over-components" && typeof item.split_suggestion === "string") componentsSuggestion = item.split_suggestion;
	}
	expect(fileCount).toBe(5);
	expect(componentCount).toBe(1);
	expect(filesSuggestion).toContain("src/payments");
	expect(componentsSuggestion).toContain("src/capture");
	writeConfig(5, 3);
	const relaxedDoctor = doctorBreadth();
	const relaxedMetric = breadthMetric(planningMission());
	if (!relaxedDoctor || !record(relaxedDoctor.evidence) || !relaxedMetric || !record(relaxedMetric.evidence))
		throw new Error("A9 relaxed CLI output omitted bead breadth evidence");
	expect(relaxedDoctor.status).toBe("UNVERIFIED");
	expect(relaxedDoctor.evidence.oversized_ids).toEqual([]);
	expect(relaxedDoctor.evidence.unknown_ids).toEqual(["missing", "understated", "unparseable"]);
	expect(relaxedMetric.status).toBe("UNKNOWN");
	expect(relaxedMetric.value).toBeNull();
	expect(relaxedMetric.evidence.oversized_ids).toEqual([]);
	expect(relaxedMetric.evidence.unknown_ids).toEqual(["missing", "understated", "unparseable"]);
}, 30_000);



test("FLY1 duplicates: planted near-identical pair is reported, distinct pair is not", async () => {
	const { root, home } = writeBeadProject("beads-dedup", [dupA, dupB, distinctA, distinctB]);
	const report = await diagnose({ root, home, project: root, scope: "beads" });
	const finding = report.find((item) => item.component === "beads" && item.evidence !== undefined && "duplicate_pairs" in item.evidence);
	expect(finding?.status).toBe("FAIL");
	const pairs = (finding?.evidence?.duplicate_pairs ?? []) as Array<{ a_id: string; b_id: string; similarity: number }>;
	expect(pairs.map((pair) => [pair.a_id, pair.b_id].sort().join("+"))).toContain("dup-a+dup-b");
	for (const pair of pairs) expect([pair.a_id, pair.b_id].sort().join("+")).not.toMatch(/distinct/);
});

test("FLY1 duplicates: distinct beads produce no duplicate report", async () => {
	const { root, home } = writeBeadProject("beads-dedup-clean", [distinctA, distinctB]);
	const report = await diagnose({ root, home, project: root, scope: "beads" });
	expect(report.find((item) => item.component === "beads" && item.evidence !== undefined && "duplicate_pairs" in item.evidence)?.status).toBe("OK");
});

// PLANMISSIONS1 (ompkit-1ra0d.253): a named plan config scores its mission only;
// stray commit tags never become phantom scored missions. Without a config the
// tag discovery fallback still applies (planted negative).
function phantomRepo(label: string, config: string | null) {
	const repo = fixture("plan-missions-" + label);
	const home = fixture("plan-missions-home-" + label);
	const decoder = new TextDecoder();
	const git = (args: string[]) => {
		const result = runSync(["git", ...args], { cwd: repo, deadline_s: fixtureDeadlineS(60) });
		expect(result.rc, decoder.decode(result.stderr)).toBe(0);
	};
	git(["init", "--quiet"]);
	git(["config", "user.name", "Plan Fixture"]);
	git(["config", "user.email", "plan-fixture@example.invalid"]);
	mkdirSync(join(repo, ".omp"), { recursive: true });
	mkdirSync(join(repo, ".beads"), { recursive: true });
	writeFileSync(join(repo, "PLAN_kept.md"), "kept plan\n");
	writeFileSync(join(repo, ".beads", "issues.jsonl"), JSON.stringify({ id: "k1", title: "Kept", description: "Plan: PLAN_kept.md", acceptance_criteria: "checked", status: "open", issue_type: "task", dependencies: [] }) + "\n");
	writeFileSync(join(repo, ".omp", "planning-score.toml"), "[ci]\nmode = \"local\"\ncheck = \"true\"\nbranch = \"main\"\nreceipts = \"receipts\"\n");
	if (config !== null) writeFileSync(join(repo, ".omp", "plan.toml"), config);
	git(["add", "-A"]);
	git(["commit", "--quiet", "-m", "draft [test]"]);
	git(["commit", "--quiet", "--allow-empty", "-m", "plan(ghost): review round 1 [test]"]);
	git(["commit", "--quiet", "--allow-empty", "-m", "beads(ghost): convert [test]"]);
	git(["branch", "-M", "main"]);
	return { repo, home };
}

test("PLANMISSIONS1 configured plan scores its mission only; stray tags fall back to discovery without config", async () => {
	const kept = "[plan]\nname = \"kept\"\npath = \"PLAN_kept.md\"\n";
	const { repo, home } = phantomRepo("configured", kept);
	expect((await scoreRows(repo, home)).map((row) => row.mission)).toEqual(["kept"]);
	const bare = phantomRepo("discovery", null);
	expect((await scoreRows(bare.repo, bare.home)).map((row) => row.mission)).toContain("ghost");
});

test("PLANTIMING1 configured first_commit measures an untagged legacy plan with real Git provenance", async () => {
	const { root, home } = writeBeadProject("plan-timing-configured", []);
	const decoder = new TextDecoder();
	const started = 1_700_000_000;
	const git = async (args: string[], timestamp = started) => {
		const date = new Date(timestamp * 1000).toISOString();
		const result = await runFixtureAsync(["git", ...args], {
			cwd: root, floor_s: 10, label: "PLANTIMING1 git",
			env: { ...process.env, HOME: home, TMPDIR: root, GIT_CEILING_DIRECTORIES: root,
				GIT_DIR: undefined, GIT_COMMON_DIR: undefined, GIT_WORK_TREE: undefined,
				GIT_INDEX_FILE: undefined, GIT_OBJECT_DIRECTORY: undefined, GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
				GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(home, "no-global-gitconfig"), GIT_CONFIG_COUNT: "0",
				GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
		});
		expect(result.rc, decoder.decode(result.stderr)).toBe(0);
		return decoder.decode(result.stdout).trim();
	};
	await git(["init", "--quiet"]);
	await git(["config", "user.name", "Plan Timing Fixture"]);
	await git(["config", "user.email", "plan-timing@example.invalid"]);
	mkdirSync(join(root, ".omp"), { recursive: true });
	const config = "[plan]\nname = \"timing\"\npath = \"PLAN_timing.md\"\n";
	writeFileSync(join(root, "PLAN_timing.md"), "Existing plan, without a tagged draft commit.\n");
	writeFileSync(join(root, ".omp", "plan.toml"), config);
	writeFileSync(join(root, ".omp", "planning-score.toml"), "[ci]\nmode = \"local\"\ncheck = \"true\"\nbranch = \"main\"\nreceipts = \"receipts\"\n");
	await git(["add", "PLAN_timing.md", ".omp", ".beads"]);
	await git(["commit", "--quiet", "-m", "docs: initial plan [test]"]);
	const planSha = await git(["rev-parse", "HEAD"]);
	mkdirSync(join(root, "src"), { recursive: true });
	writeFileSync(join(root, "src", "first.rs"), "fn main() {}\n");
	writeFileSync(join(root, ".omp", "plan.toml"), config + `first_commit = "${planSha.slice(0, 12)}"\n`);
	await git(["add", "src/first.rs", ".omp/plan.toml"]);
	await git(["commit", "--quiet", "-m", "feat: first source [test]"], started + 453);
	const codeSha = await git(["rev-parse", "HEAD"]);
	expect((await scoreRows(root, home))[0]).toMatchObject({
		mission: "timing",
		metrics: { plan_to_code_hours: { value: 453 / 3600, status: "PASS", evidence: {
			source: "configured_first_commit", plan_start_sha: planSha, plan_start_epoch_s: started,
			first_code_sha: codeSha, first_code_epoch_s: started + 453, elapsed_seconds: 453,
		} } },
	});
	writeFileSync(join(root, ".omp", "plan.toml"), config + "first_commit = 42\n");
	expect((await scoreRows(root, home))[0]).toMatchObject({
		metrics: { plan_to_code_hours: { value: null, status: "UNKNOWN", evidence: { reason: "invalid configured first_commit" } } },
	});
}, fixtureDeadlineS(30) * 1000);

test("PLANTIMING1 bad explicit anchors never fall back to an unrelated tagged draft", async () => {
	const base = passingSnapshot();
	const commits = [...base.repoCommits,
		commit("abcd000000000000000000000000000000000000", "docs: first anchor", now - day),
		commit("abcd111111111111111111111111111111111111", "docs: second anchor", now - day + 1),
	];
	for (const reference of [null, "", "not-a-sha", "ffffffff", "abcd"]) {
		const result = api.scorePlanningSnapshot({ ...base, planFirstCommit: reference, repoCommits: commits }, tuning);
		expect(result.metrics.plan_to_code_hours).toMatchObject({ value: null, status: "UNKNOWN", evidence: { reason: expect.any(String) } });
	}
});

test("PLANTIMING1 preserves missing-evidence, ordering, zero and tagged-draft semantics", async () => {
	const base = passingSnapshot();
	const planSha = "1234000000000000000000000000000000000000";
	const codeSha = "5678000000000000000000000000000000000000";
	const anchor = commit(planSha, "docs: initial plan", now - day);
	const before = commit("9000000000000000000000000000000000000000", "feat: before plan", now - day - 1, { changedPaths: ["src/before.rs"] });
	const missing = api.scorePlanningSnapshot({ ...base, planFirstCommit: planSha, repoCommits: null }, tuning);
	expect(missing.metrics.plan_to_code_hours).toMatchObject({ value: null, status: "UNKNOWN", evidence: { reason: "commit history unavailable" } });
	const noCode = api.scorePlanningSnapshot({ ...base, planFirstCommit: planSha, repoCommits: [before, anchor] }, tuning);
	expect(noCode.metrics.plan_to_code_hours).toMatchObject({ value: null, status: "UNKNOWN", evidence: { reason: "no code commit at or after plan start" } });
	const zero = api.scorePlanningSnapshot({ ...base, planFirstCommit: planSha,
		repoCommits: [commit(codeSha, "feat: at plan start", anchor.timestamp, { changedPaths: ["src/first.rs"] }), before, anchor] }, tuning);
	expect(zero.metrics.plan_to_code_hours).toMatchObject({ value: 0, status: "PASS", evidence: { plan_start_sha: planSha, first_code_sha: codeSha } });
	const fallback = api.scorePlanningSnapshot(base, tuning);
	expect(fallback.metrics.plan_to_code_hours).toMatchObject({ value: 2, status: "PASS", evidence: { source: "draft_tag" } });
});

function breadthScopeNotes(kind: "code" | "operational", files: readonly string[],
	basis = "Source-backed current operation/caller inventory", readOnly?: readonly string[], components?: readonly unknown[]): string {
	const scope: Record<string, unknown> = { version: 1, kind, files, basis };
	if (readOnly !== undefined) scope.read_only = readOnly;
	if (components !== undefined) scope.components = components;
	return "Source-Scope: " + JSON.stringify(scope);
}

function breadthMetricFor(beads: api.PlanningBead[]) {
	const metric = api.scorePlanningSnapshot({ ...passingSnapshot(), beads }, tuning).metrics.bead_breadth;
	if (!metric) throw new Error("bead breadth metric missing");
	return metric;
}

test("BREADTHMETA1 measures explicit source scope without rewriting the original contract", () => {
	const item = bead("declared", {
		acceptance_criteria: "- [x] Existing consumer outcome remains unchanged.",
		notes: breadthScopeNotes("code", ["src/shared/start.ts", "src/shared/finish.ts"]),
	});
	const original = JSON.stringify(item);
	const metric = breadthMetricFor([item]);
	expect(metric.status).toBe("PASS");
	expect(metric.target).toEqual({ max_files: 5, max_components: 3 });
	expect(metric.evidence).toMatchObject({
		active_beads: 1, checked_beads: 1, unknown_ids: [],
		declared_scopes: [{ id: "declared", kind: "code", files: ["src/shared/finish.ts", "src/shared/start.ts"],
			basis: "Source-backed current operation/caller inventory" }],
	});
	expect(JSON.stringify(item)).toBe(original);
});

test("BREADTHMETA1 distinguishes an explicit zero-code operation from missing scope", () => {
	const operation = bead("operation", {
		labels: ["mission:demo"],
		description: "Read existing native pressure/admission state; no source changes.",
		acceptance_criteria: "- [ ] Every worker reports actual pressure and slots.",
		notes: breadthScopeNotes("operational", [], "Existing native RCH readback, no source edits"),
	});
	expect(breadthMetricFor([operation])).toMatchObject({
		status: "PASS", evidence: { checked_beads: 1, unknown_ids: [],
			declared_scopes: [{ id: "operation", kind: "operational", files: [] }] },
	});
	expect(breadthMetricFor([{ ...operation, notes: "No scope was declared" }])).toMatchObject({
		status: "UNKNOWN", evidence: { checked_beads: 0, unknown_ids: ["operation"] },
	});
});

test("BREADTHMETA1 rejects invalid explicit metadata instead of falling back to a legacy PASS", () => {
	const valid = { version: 1, kind: "code", files: ["src/legacy/worker.ts"], basis: "Actual current source owner" };
	const badNotes = [
		"Source-Scope: {",
		"Source-Scope: null",
		"Source-Scope: " + JSON.stringify({ ...valid, version: 2 }),
		"Source-Scope: " + JSON.stringify({ ...valid, kind: "guess" }),
		"Source-Scope: " + JSON.stringify({ ...valid, files: [] }),
		"Source-Scope: " + JSON.stringify({ ...valid, files: ["../outside.ts"] }),
		"Source-Scope: " + JSON.stringify({ ...valid, files: ["/absolute/worker.ts"] }),
		"Source-Scope: " + JSON.stringify({ ...valid, basis: " " }),
		"Source-Scope: " + JSON.stringify({ ...valid, extra: true }),
		breadthScopeNotes("operational", ["src/legacy/worker.ts"]),
		breadthScopeNotes("code", ["src/legacy/worker.ts"]) + "\n" + breadthScopeNotes("operational", []),
	];
	for (const notes of badNotes) {
		const metric = breadthMetricFor([bead("invalid", {
			acceptance_criteria: "- [ ] Preserve `src/legacy/worker.ts`.", notes,
		})]);
		expect(metric.status, notes).toBe("UNKNOWN");
		expect(metric.evidence).toMatchObject({
			unknown_ids: ["invalid"], scope_errors: [{ id: "invalid", reason: expect.any(String) }],
		});
	}
});

test("BREADTHMETA1 rejects understated acceptance and unquoted source-owner paths", () => {
	const acceptance = "- [ ] Preserve `src/required/a.ts` and `src/required/b.ts`.";
	for (const notes of [breadthScopeNotes("code", ["src/required/a.ts"]), breadthScopeNotes("operational", [])]) {
		const metric = breadthMetricFor([bead("understated", { acceptance_criteria: acceptance, notes })]);
		expect(metric.status).toBe("UNKNOWN");
		expect(metric.evidence).toMatchObject({
			scope_errors: [{ id: "understated", reason: expect.stringContaining("src/required/b.ts") }],
		});
	}
	for (const path of ["src/runtime/worker.ts", "config/runtime.toml"]) {
		const sourceOwner = {
			labels: ["mission:demo"],
			description: `Current implementation owner: ${path}; do not omit this contract.`,
			acceptance_criteria: "- [ ] Original operational-looking wording stays unchanged.",
		};
		expect(breadthMetricFor([bead("owner", { ...sourceOwner, notes: breadthScopeNotes("operational", []) })]))
			.toMatchObject({ status: "UNKNOWN", evidence: {
				scope_errors: [{ id: "owner", reason: expect.stringContaining(path) }],
			} });
		expect(breadthMetricFor([bead("owner", { ...sourceOwner,
			notes: breadthScopeNotes("code", [path]) })])).toMatchObject({ status: "PASS" });
	}
});

test("BREADTHMETA1 cannot mask a known oversized contract or relax either budget", () => {
	const files = Array.from({ length: 6 }, (_, index) => `src/large/file${index}.ts`);
	const acceptance = files.map(path => "`" + path + "`").join(" ");
	for (const notes of [breadthScopeNotes("code", [files[0]!]), breadthScopeNotes("operational", [])]) {
		const metric = breadthMetricFor([bead("large", { acceptance_criteria: acceptance, notes })]);
		expect(metric.status).toBe("FAIL");
		expect(metric.target).toEqual({ max_files: 5, max_components: 3 });
		expect(metric.evidence).toMatchObject({
			oversized_ids: ["large"], oversized_beads: [{ id: "large", file_count: 6 }],
		});
	}
	const declared = breadthMetricFor([bead("declared-large", {
		acceptance_criteria: "- [ ] Original outcome.",
		notes: breadthScopeNotes("code", files),
	})]);
	expect(declared).toMatchObject({ status: "FAIL", target: { max_files: 5, max_components: 3 },
		evidence: { oversized_beads: [{ id: "declared-large", file_count: 6, component_count: 1 }] } });
	const components = ["src/one/a.ts", "src/two/a.ts", "src/three/a.ts", "src/four/a.ts"];
	expect(breadthMetricFor([bead("components", { acceptance_criteria: "- [ ] Original outcome.",
		notes: breadthScopeNotes("code", components) })])).toMatchObject({
		status: "FAIL", evidence: { oversized_beads: [{ id: "components", file_count: 4, component_count: 4 }] },
	});
});

test("SCOPEACCOUNT1 counts delivery docs as files but not product components", () => {
	const files = ["src/rch-cycle.ts", "src/cli.ts", "tests/cli/rch-cycle.test.ts", "changelog.d/fix.md", "ROADMAP.md"];
	const original = "- [ ] The original outcome remains unchanged.";
	const metric = breadthMetricFor([bead("complete", { acceptance_criteria: original, notes: breadthScopeNotes("code", files) })]);
	expect(metric).toMatchObject({ status: "PASS", target: { max_files: 5, max_components: 3 },
		evidence: { declared_scopes: [{ id: "complete", files: [...files].sort() }] } });
	const oversized = breadthMetricFor([bead("six", { acceptance_criteria: original,
		notes: breadthScopeNotes("code", [...files, "changelog.d/another.md"]) })]);
	expect(oversized).toMatchObject({ status: "FAIL", evidence: {
		oversized_beads: [{ id: "six", file_count: 6, component_count: 3 }] } });
});

test("SCOPEACCOUNT1 does not hide ordinary docs or code behind bookkeeping", () => {
	const product = ["src/rch-cycle.ts", "src/cli.ts", "tests/cli/rch-cycle.test.ts"];
	for (const extra of ["README.md", "changelog.d/hidden.ts", "changelog.d/archive/guide.md"]) {
		const metric = breadthMetricFor([bead("not-bookkeeping", { acceptance_criteria: "- [ ] Original outcome.",
			notes: breadthScopeNotes("code", [...product, extra]) })]);
		expect(metric, extra).toMatchObject({ status: "FAIL", evidence: {
			oversized_beads: [{ file_count: 4, component_count: 4 }] } });
	}
});

test("SCOPEACCOUNT1 preserves explicit read-only provenance without hiding missing writes", () => {
	const writes = ["src/rch-cycle.ts", "tests/cli/rch-cycle.test.ts"];
	const references = ["upstream/rch-result.rs"];
	const contract = {
		labels: ["mission:demo"],
		acceptance_criteria: "- [ ] Preserve `src/rch-cycle.ts` and its consumer.",
		description: "Read-only prior art upstream/rch-result.rs.",
	};
	const item = bead("references", { ...contract,
		notes: breadthScopeNotes("code", writes, "Actual planned changes and read-only research", references) });
	const before = JSON.stringify(item);
	expect(breadthMetricFor([item])).toMatchObject({ status: "PASS", evidence: {
		declared_scopes: [{ id: "references", files: [...writes].sort(), read_only: references }] } });
	expect(JSON.stringify(item)).toBe(before);
	for (const notes of [
		breadthScopeNotes("code", writes),
		breadthScopeNotes("code", [writes[1]!], "Known implementation is still required", references),
	]) {
		expect(breadthMetricFor([bead("missing-write", { ...contract, notes })]))
			.toMatchObject({ status: "UNKNOWN", evidence: { unknown_ids: ["missing-write"] } });
	}
});

test("SCOPEACCOUNT1 rejects contradictory provenance and preserves genuine read-only operations", () => {
	const valid = { version: 1, kind: "code", files: ["src/worker.ts"], basis: "Actual source-backed operation" };
	for (const read_only of ["upstream/reference.rs", ["../outside.rs"], ["/absolute/reference.rs"], [1], ["src/worker.ts"]]) {
		const metric = breadthMetricFor([bead("bad-reference", { acceptance_criteria: "- [ ] Preserve `src/worker.ts`.",
			notes: "Source-Scope: " + JSON.stringify({ ...valid, read_only }) })]);
		expect(metric).toMatchObject({ status: "UNKNOWN", evidence: {
			scope_errors: [{ id: "bad-reference", reason: expect.any(String) }] } });
	}
	const operation = bead("read-only", {
		acceptance_criteria: "- [ ] Read `upstream/reference.rs` without modifying it.",
		notes: breadthScopeNotes("operational", [], "Read-only qualification, no changes", ["upstream/reference.rs"]),
	});
	expect(breadthMetricFor([operation])).toMatchObject({ status: "PASS", evidence: {
		declared_scopes: [{ id: "read-only", files: [], read_only: ["upstream/reference.rs"] }] } });
});

test("SCOPEOWN1 measures explicit functional ownership without hiding either cap", () => {
	const product = ["src/request.ts", "src/response.ts", "scripts/validate.ts", "tests/cli/request.test.ts"];
	const files = [...product, "ROADMAP.md"];
	const components = [{ name: "request-boundary", files: product,
		basis: "Existing request/response entry shares validation and the corresponding consumer" }];
	const control = { acceptance_criteria: "- [ ] Original outcome remains authoritative." };
	expect(breadthMetricFor([bead("owned", { ...control,
		notes: breadthScopeNotes("code", files, "Real bounded ownership", undefined, components) })]))
		.toMatchObject({ status: "PASS", evidence: {
			declared_scopes: [{ id: "owned", files: [...files].sort(), components: [{
				name: "request-boundary", files: [...product].sort(), basis: expect.any(String),
			}] }] } });
	expect(breadthMetricFor([bead("six-owned", { ...control,
		notes: breadthScopeNotes("code", [...files, "changelog.d/fix.md"], "Six real writes", undefined, components) })]))
		.toMatchObject({ status: "FAIL", evidence: {
			oversized_beads: [{ id: "six-owned", file_count: 6, component_count: 1 }] } });
	const four = product.map((path, index) => ({ name: `boundary-${index}`, files: [path], basis: "Distinct source owner" }));
	expect(breadthMetricFor([bead("four-owned", { ...control,
		notes: breadthScopeNotes("code", files, "Four genuine owners", undefined, four) })]))
		.toMatchObject({ status: "FAIL", evidence: {
			oversized_beads: [{ id: "four-owned", file_count: 5, component_count: 4 }] } });
});

test("SCOPEOWN1 rejects incomplete or contradictory product ownership", () => {
	const files = ["src/lease.ts", "tests/cli/lease.test.ts"];
	const owner = { name: "lease-boundary", files, basis: "Actual handler and consumer" };
	const partitions = [
		"not-an-array", [],
		[{ ...owner, files: [files[0]!] }],
		[owner, { name: "duplicate-file", files: [files[0]!], basis: "A conflicting owner" }],
		[{ ...owner, files: [...files, files[0]!] }],
		[{ ...owner, files: [...files, "src/not-planned.ts"] }],
		[{ ...owner, files: [...files, "upstream/reference.rs"] }],
		[{ ...owner, files: [...files, "ROADMAP.md"] }],
		[{ ...owner, files: [] }],
		[{ ...owner, basis: "" }],
		[{ ...owner, extra: true }],
		[{ ...owner, files: [files[0]!] }, { ...owner, files: [files[1]!] }],
	];
	for (const components of partitions) {
		const notes = "Source-Scope: " + JSON.stringify({
			version: 1, kind: "code", files: [...files, "ROADMAP.md"], basis: "Actual planned source",
			read_only: ["upstream/reference.rs"], components,
		});
		expect(breadthMetricFor([bead("bad-owner", { acceptance_criteria: "- [ ] Original outcome.", notes })]))
			.toMatchObject({ status: "UNKNOWN", evidence: {
				scope_errors: [{ id: "bad-owner", reason: expect.any(String) }] } });
	}
});

test("PLANSCOREBREADTH1 a revision-qualified reference is one file, not two components", () => {
	// The bead names scripts/measure.py twice: as the rev-qualified HEAD~1: token and as the plain
	// path. Counting the qualifier as its own path made this bead 4 components and oversized while
	// its real footprint is 3 (scripts/measure, scripts/measure.plant-parent, src/a).
	const item = bead("rev-qualified", {
		acceptance_criteria: "- [ ] [a] [build] control: `sh -c 'git show HEAD~1:scripts/measure.py > scripts/measure.plant-parent.py'` and `python3 scripts/measure.py` and `src/a/one.py` -> rc 0",
	});
	expect(breadthMetricFor([item]).status).toBe("PASS");
});

test("PLANSCOREBREADTH1-NEG a directory that merely spells a revision word is not stripped", () => {
	// No colon, so nothing is a qualifier: four real directories stay four components and the bead
	// must still read oversized. Proof the strip is not a blanket colon or word strip.
	const item = bead("dir-named-head", {
		acceptance_criteria: "- [ ] [a] [build] control: `src/HEAD/file.py` and `src/a/one.py` and `src/b/two.py` and `src/c/three.py` -> rc 0",
	});
	expect(breadthMetricFor([item]).status).toBe("FAIL");
});

test("PLANSCOREBREADTH2 a shell assignment prefix is not a second component", () => {
	// `D=docs/evidence/note.md` inside a backticked command is an assignment, not a path. Counted, it
	// became its own component (D=docs/evidence) beside the real files, pushing 3 directories to 4.
	const item = bead("assign-prefix", {
		acceptance_criteria: "- [ ] [a] [build] control: `sh -c 'D=docs/evidence/note.md; grep -q x $D'` and `src/a/one.py` and `src/b/two.py` and `src/c/three.py` -> rc 0",
	});
	expect(breadthMetricFor([item]).status).toBe("PASS");
});

test("PLANSCOREBREADTH2 a jq field reference is not a root file", () => {
	// `.author` inside a jq program is a JSON field, not a file. Counted, it became root/.author and
	// plus three real directories read as oversized.
	const item = bead("jq-field", {
		acceptance_criteria: "- [ ] [a] [build] control: `jq -e '[.[] | .author, .text, .source_sha] | length > 0'` and `src/a/one.py` and `src/b/two.py` and `src/c/three.py` -> rc 0",
	});
	expect(breadthMetricFor([item]).status).toBe("PASS");
});

test("PLANSCOREBREADTH2-NEG a real root dotfile still counts as a component", () => {
	// The allowlist must not become a blanket dotfile strip: .gitignore is a real repository file, so
	// four real directories stay four components and the bead still reads oversized.
	const item = bead("real-dotfile", {
		acceptance_criteria: "- [ ] [a] [build] control: `.gitignore` and `src/a/one.py` and `src/b/two.py` and `src/c/three.py` -> rc 0",
	});
	expect(breadthMetricFor([item]).status).toBe("FAIL");
});

test("SCOPEOWN1 invalid ownership cannot downgrade six declared writes to UNKNOWN", () => {
	const files = Array.from({ length: 6 }, (_, index) => `src/large/write${index}.ts`);
	expect(breadthMetricFor([bead("six-invalid", { acceptance_criteria: "- [ ] Original outcome.",
		notes: breadthScopeNotes("code", files, "Six known planned edits", undefined, []) })]))
		.toMatchObject({ status: "FAIL", evidence: {
			oversized_beads: [{ id: "six-invalid", file_count: 6 }],
			scope_errors: [{ id: "six-invalid", reason: expect.any(String) }],
		} });
});

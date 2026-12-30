import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { scorePlanningSnapshot } from "../../src/planning-score.ts";
import { planningFixture } from "./planning-convert.helpers.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);

const f = planningFixture();

// Dynamic import keeps the parent-revision check absent as a failed assertion, not a module load error.
async function enforcerApi() {
	const module = await import("../../src/planning-must-enforcer.ts").catch(() => null);
	if (!module) {
		expect(module).not.toBeNull();
		return null;
	}
	return module;
}

function writePlanWithProse(name: string, prose: string) {
	const path = join(f.scratch, name + ".md");
	writeFileSync(path, prose + "\n\n" + readFileSync(f.validPlan, "utf8"));
	return path;
}

async function dryRun(planPath: string, dbName: string, overrides: Record<string, string> = {}) {
	const dbDir = join(f.scratch, dbName);
	const result = await f.runCli(["planning", "convert", "--plan", planPath, "--mission", "core8", "--dry-run", "--db", dbDir, "--json"], overrides);
	return { result, report: JSON.parse(result.stdout).data };
}

function scorePlanText(planText: string) {
	return scorePlanningSnapshot({
		repoPath: f.repoRoot, trackerPath: f.repoRoot, mission: "must1", planPath: "PLAN_must.md", planExists: true,
		planText, repoCommits: [], trackerCommits: [], beads: [], nowEpochSeconds: 1_800_000_000, stage: "plan", ci: {},
	} as never, { targets: {}, weights: {} } as never);
}

test("PLANMUST1 control: enforcer and negative test pass score and dry-run", async () => {
	const api = await enforcerApi();
	if (!api) return;
	const prose = [
		"# Review plan",
		"",
		"Every review must be independent. Enforcer: the planning review check (tests/cli/planning-must-enforcer.test.ts:1). Negative test: bun test tests/cli/planning-must-enforcer.test.ts -t \"PLANMUST1 planted\" fails when the enforcer is removed (tests/cli/planning-must-enforcer.test.ts:1).",
		"",
		"## Station pre-mortem",
		"",
		"Delivery route: local",
		"Expected close rate: 100% -> 100%",
		"",
		"| Work item | Station | Proof |",
		"| --- | --- | --- |",
		"| root-task | build | bun test |",
		"| root-task | review | independent review |",
		"| root-task | land | local main |",
		"| root-task | verify | replay check |",
		"| root-task | close | close check |",
		"| child-bug | build | bun test |",
		"| child-bug | review | independent review |",
		"| child-bug | land | local main |",
		"| child-bug | verify | replay check |",
		"| child-bug | close | close check |",
	].join("\n");
	const checked = api.checkPlanMustEnforcers(prose);
	expect(checked).toMatchObject({ status: "PASS", normative_sentences: 1, findings: [] });
	expect(scorePlanText(prose).metrics.plan_must_enforcer?.status).toBe("PASS");

	const planPath = writePlanWithProse("must-control", prose);
	const resultDir = join(f.scratch, "must-control-pipeline");
	mkdirSync(resultDir, { recursive: true });
	writeFileSync(join(resultDir, "must-fixture.json"), JSON.stringify({ v: 1, bead: "must-fixture", repo: f.repoRoot, attempt: 1, state: "CLOSED" }));
	const { result, report } = await dryRun(planPath, "must-control-db", { PIPELINE_RESULT_DIR: resultDir });
	expect(result.exitCode, result.stdout + result.stderr).toBe(0);
	expect(report.overall).toBe("CLEAN");
	expect(report.plan_must_enforcers).toMatchObject({ status: "PASS", normative_sentences: 1, findings: [] });
	expect(report.text).toContain("Must/enforcer checks:");
}, fixtureDeadlineS(60) * 1000);

test("PLANMUST1 planted: BAR row 5 sentence fails with missing enforcer and negative test", async () => {
	const api = await enforcerApi();
	if (!api) return;
	const sentence = "Every review must be independent.";
	const checked = api.checkPlanMustEnforcers("# Plan\n\n" + sentence + "\n");
	expect(checked.status).toBe("FAIL");
	expect(checked.normative_sentences).toBe(1);
	expect(checked.findings).toHaveLength(1);
	expect(checked.findings[0]).toMatchObject({ code: "MUST_ENFORCER_MISSING", sentence });
	expect(checked.findings[0]?.message).toMatch(/missing its enforcer and negative test/);
	const scored = scorePlanText(sentence);
	expect(scored.metrics.plan_must_enforcer?.status).toBe("FAIL");
	expect(scored.metrics.plan_must_enforcer?.value).toMatchObject({ normative_sentences: 1, findings: 1 });

	const planPath = writePlanWithProse("must-planted", "# Plan\n\n" + sentence);
	const { result, report } = await dryRun(planPath, "must-planted-db");
	expect(result.exitCode).toBe(1);
	expect(report.overall).toBe("FINDINGS");
	expect(report.plan_must_enforcers.status).toBe("FAIL");
	expect(report.plan_must_enforcers.findings[0]).toMatchObject({ code: "MUST_ENFORCER_MISSING", sentence });
	expect(report.plan_must_enforcers.findings[0].message).toMatch(/enforcer.*negative test/);
	expect(report.text).toContain("MUST_ENFORCER_MISSING");
}, fixtureDeadlineS(60) * 1000);

test("PLANMUST1 convention: a labelled convention with a reason passes without an enforcer", async () => {
	const api = await enforcerApi();
	if (!api) return;
	const prose = "Every review must be independent. [convention: rotating two authors prevents self-review]\n";
	expect(api.checkPlanMustEnforcers(prose)).toMatchObject({ status: "PASS", normative_sentences: 1, findings: [] });
	const reasonless = "Every review must be independent. [convention:]\n";
	expect(api.checkPlanMustEnforcers(reasonless).status).toBe("FAIL");
}, fixtureDeadlineS(60) * 1000);

test("PLANMUST1 judgment: judgment words need an operational definition or named judge", async () => {
	const api = await enforcerApi();
	if (!api) return;
	const undefinedJudge = "The review should be independent.\n";
	expect(api.checkPlanMustEnforcers(undefinedJudge)).toMatchObject({ status: "FAIL", findings: [{ code: "JUDGMENT_UNDEFINED" }] });
	const defined = "The review should be independent. Definition: independent means the reviewer differs from the author.\n";
	expect(api.checkPlanMustEnforcers(defined)).toMatchObject({ status: "PASS", findings: [] });
	const judged = "The review should be independent. Judge: a reviewer differing from the author.\n";
	expect(api.checkPlanMustEnforcers(judged)).toMatchObject({ status: "PASS", findings: [] });
}, fixtureDeadlineS(60) * 1000);

const RULE_TABLE_HEAD = [
	"## Rule enforcement table",
	"",
	"| Rule ID | Who refuses a violation (program plus test with path), which box builds it, or held by nobody until |",
	"|---|---|",
	"| R1 | Program: `omp-kit planning convert --dry-run` in `omp-kit-companion/src/planning-cite.ts`; negative test: unresolved citation in `tests/cli/planning-cite.test.ts`. |",
	"| R2 | Held by nobody until the owner signs; box: none yet; evidence `docs/events/x.md`. |",
	"| R3 | Reach it by review someday; box: none yet. |",
	"| R4 | Box: `[a]`-`[d]` build `proof check proofs/mutation-admission`; negative test: planted proof mutant. |",
	"| R4 | Box: `[a]`-`[d]` build `proof check proofs/other`; negative test: planted proof mutant. |",
	"",
].join("\n");

test("PLANMUST1 rule table: a paragraph citing an enforced row passes; planted gaps fail", async () => {
	const api = await enforcerApi();
	if (!api) return;
	const rows = RULE_TABLE_HEAD.slice(0, RULE_TABLE_HEAD.indexOf("| R2 |")) + "\n";
	// Control: real enforcer row cited by exact stable id.
	const ok = api.checkPlanMustEnforcers("# Plan\n\nEvery planning claim must resolve. Rule: R1.\n\n" + rows);
	expect(ok).toMatchObject({ status: "PASS", normative_sentences: 1, findings: [] });
	// Box plus proof path row is also enforceable.
	expect(api.checkPlanMustEnforcers("# Plan\n\nEvery proof must run. Rule: R4.\n\n" + RULE_TABLE_HEAD.split("| R4 |")[0] + "| R4 |" + RULE_TABLE_HEAD.split("| R4 |")[1]! + "\n").status).toBe("PASS");
	// Planted: dangling id names no row.
	const dangling = api.checkPlanMustEnforcers("# Plan\n\nEvery planning claim must resolve. Rule: R9.\n\n" + RULE_TABLE_HEAD);
	expect(dangling.status).toBe("FAIL");
	expect(dangling.findings[0]).toMatchObject({ code: "MUST_ENFORCER_MISSING" });
	expect(dangling.findings[0]?.message).toContain("R9 names no row");
	// Planted: explicitly unheld row never counts as enforced.
	const unheld = api.checkPlanMustEnforcers("# Plan\n\nEvery owner must sign. Rule: R2.\n\n" + RULE_TABLE_HEAD);
	expect(unheld.status).toBe("FAIL");
	expect(unheld.findings[0]?.message).toContain("R2 is held by nobody");
	// Planted: row without a real enforcer/negative test.
	const weak = api.checkPlanMustEnforcers("# Plan\n\nEvery review must happen. Rule: R3.\n\n" + RULE_TABLE_HEAD);
	expect(weak.status).toBe("FAIL");
	expect(weak.findings[0]?.message).toContain("R3 is not bound to a real enforcer");
	// Planted: duplicate id is never a stable binding.
	const dup = api.checkPlanMustEnforcers("# Plan\n\nEvery proof must run. Rule: R4.\n\n" + RULE_TABLE_HEAD);
	expect(dup.status).toBe("FAIL");
	expect(dup.findings[0]?.message).toContain("R4 is a duplicate Rule ID");
	// Planted: a row of another table (not under Rule enforcement table) does not bind.
	const otherSection = "# Plan\n\nEvery rule must hold. Rule: R1.\n\n## Other table\n\n| Rule ID | Who refuses |\n|---|---|\n| R1 | Program: `src/x.ts`; negative test. |\n";
	const missing = api.checkPlanMustEnforcers(otherSection);
	expect(missing.status).toBe("FAIL");
	expect(missing.findings[0]?.message).toContain("R1 names no row");
}, fixtureDeadlineS(60) * 1000);

test("PLANMUST1 Planning-Review metadata: valid independent delivery is excluded; invalid metadata is still prose", async () => {
	const api = await enforcerApi();
	if (!api) return;
	const valid = "Planning-Review: " + JSON.stringify({
		reviewer: "independent reviewer", evidence: "review.md", elapsed_minutes: 1, budget_minutes: 4,
		open_objections: [], marginal_value: "approved", delivery: { kind: "independent" },
	});
	expect(api.checkPlanMustEnforcers("# Plan\n\n" + valid + "\n")).toMatchObject({ status: "PASS", findings: [] });
	const invalid = "Planning-Review: " + JSON.stringify({
		reviewer: "independent reviewer", evidence: "review.md", elapsed_minutes: 1, budget_minutes: 4,
		open_objections: [], marginal_value: "approved", delivery: { kind: "release" },
	});
	const bad = api.checkPlanMustEnforcers("# Plan\n\n" + invalid + "\n");
	expect(bad.status).toBe("FAIL");
	expect(bad.findings.some((entry: { code: string }) => entry.code === "JUDGMENT_UNDEFINED")).toBe(true);
}, fixtureDeadlineS(60) * 1000);

test("PLANMUST2 control: hyphenated -only descriptive compounds pass; true modal Only still requires an enforcer", async () => {
	const api = await enforcerApi();
	if (!api) return;
	for (const prose of [
		"The source is abstract-only.\n",
		"The note is idea-only and sampled-only.\n",
		"Keep the check local-only.\n",
		"This is a hyphen-only compound.\n",
	]) {
		expect(api.checkPlanMustEnforcers(prose)).toMatchObject({ status: "PASS", normative_sentences: 0, findings: [] });
	}
	const modal = api.checkPlanMustEnforcers("Only SG-04 may be converted now.\n");
	expect(modal).toMatchObject({ status: "FAIL", normative_sentences: 1, findings: [{ code: "MUST_ENFORCER_MISSING" }] });
}, fixtureDeadlineS(60) * 1000);

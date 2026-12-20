import { expect, test } from "bun:test";
import { scorePlanningFleet, scorePlanningSnapshot } from "../../src/planning-score.ts";

const tuning = { targets: {}, weights: {} };
function score(planText: string | null, stage?: string) {
	return scorePlanningSnapshot({
		repoPath: ".", trackerPath: ".", mission: "demo", planPath: "PLAN_demo.md",
		planExists: planText !== null, planText, stage, repoCommits: [], trackerCommits: [],
		beads: [], nowEpochSeconds: null, ci: { mode: "hosted", requiredWorkflow: "ci.yml", branchHeadSha: null },
	}, tuning);
}

const measurement = [
	"### Hypothesis: F1 — Faster checkout",
	"- Metric: checkout completion rate",
	"- Source: `./scripts/checkout-rate --window previous-week` -> 1.9%",
	"- Baseline: 1.9%",
	"- Threshold: 3.7%",
	"- Sample per arm: 1300",
	"- Decision: adopt if completion rate rises to 3.7% at p < 0.05; otherwise keep classic checkout",
].join("\n");
const milestone = [
	"### Milestone: Pilot",
	"- Kill criterion: stop if checkout error rate exceeds 1%",
].join("\n");
const change = [
	"### Risky change: New checkout",
	"- Off switch: checkout mode flag",
	"- Rollback trigger: checkout error rate exceeds 1%",
	"- Rollback command: `./scripts/configure-checkout --mode classic`",
	"- Rollback check: `./scripts/check-checkout --expect classic --fixture pilot` -> rc 0",
].join("\n");
const control = [measurement, milestone, change].join("\n\n");
const irreversible = "### Risky change: Delete historical orders\nRemove orders immediately after migration.";

function expectFinding(plan: string, code: string, name: string) {
	const row = score(plan);
	const metric = row.metrics.plan_backout;
	expect(metric?.status).toBe("FAIL");
	expect(metric?.evidence?.findings).toContainEqual(expect.objectContaining({
		code, message: expect.stringContaining(name), line: expect.any(Number),
	}));
	return row;
}

test("PLANBACKOUT1 control: accepts powered measurements with a kill criterion and tested backout", () => {
	const metric = score(control).metrics.plan_backout;
	expect(metric?.status).toBe("PASS");
	expect(metric?.evidence?.findings).toEqual([]);
	expectFinding(control + "\n\n" + irreversible, "PLAN_ROLLBACK_MISSING", "Delete historical orders");
});

test("PLANBACKOUT1 planted: refuses an irreversible change; another change's backout does not cover it", () => {
	const plan = control + "\n\n" + irreversible + "\n\n```markdown\n" + change.replace("New checkout", "Delete historical orders") + "\n```";
	const row = expectFinding(plan, "PLAN_ROLLBACK_MISSING", "Delete historical orders");
	expect(scorePlanningFleet([score(control), row], tuning).metrics.plan_backout?.status).toBe("FAIL");
});

test("PLANBACKOUT1 planted: removing only the rollback command fails even with a rehearsal", () => {
	const planted = control.replace("- Rollback command: `./scripts/configure-checkout --mode classic`\n", "");
	expectFinding(planted, "PLAN_ROLLBACK_MISSING", "New checkout: missing rollback command.");
});

test("PLANBACKOUT1 planted: flags the BAR rate lift as underpowered even without a structured record", () => {
	const planted = "F1: 40 runs per arm at the 1.9% baseline to detect a 1.9% → 3.7% lift; adopt if p<0.05.";
	const row = expectFinding([planted, milestone, change].join("\n\n"), "PLAN_FALSIFIER_UNDERPOWERED", "F1");
	expect(row.metrics.plan_backout?.evidence?.findings).toContainEqual(expect.objectContaining({
		code: "PLAN_FALSIFIER_UNDERPOWERED", minimum_per_arm: 1285, declared_per_arm: 40, line: 1,
	}));
	expectFinding(control.replace("per arm: 1300", "per arm: 1284"), "PLAN_FALSIFIER_UNDERPOWERED", "F1");
	expect(score(control.replace("per arm: 1300", "per arm: 1285")).metrics.plan_backout?.status).toBe("PASS");
});

test("PLANBACKOUT1 names the missing source, kill criterion, and rollback rehearsal", () => {
	expectFinding(control.replace(" -> 1.9%", ""), "PLAN_FALSIFIER_SOURCE_INVALID", "F1");
	expectFinding(control.replace(" -> 1.9%", " -> 2.9%"), "PLAN_FALSIFIER_SOURCE_INVALID", "F1");
	expectFinding(control.replace(/^.*Kill criterion:.*$/m, ""), "PLAN_KILL_CRITERION_MISSING", "Pilot");
	expectFinding(control.replace("./scripts/check-checkout --expect classic --fixture pilot", "./scripts/configure-checkout --mode classic"), "PLAN_ROLLBACK_CHECK_INVALID", "New checkout");
	expectFinding(control.replace("--mode classic", "--mode <previous-mode>"), "PLAN_ROLLBACK_INVALID", "New checkout");
});

test("PLANBACKOUT1 does not let hidden fields, duplicates, or missing sections pass", () => {
	expectFinding(control.replace("- Off switch: checkout mode flag", "<!--\n- Off switch: checkout mode flag\n-->"), "PLAN_ROLLBACK_MISSING", "New checkout");
	expectFinding(control.replace("- Threshold: 3.7%", "- Threshold: 3.7%\n- Threshold: 4.5%"), "PLAN_BACKOUT_FIELD_DUPLICATE", "Threshold");
	expect(score("# No declarations").metrics.plan_backout?.status).toBe("FAIL");
	expect(score(null).metrics.plan_backout?.status).toBe("UNKNOWN");
	expect(score(control, "build").metrics.plan_backout?.status).toBe("NOT_APPLICABLE");
});

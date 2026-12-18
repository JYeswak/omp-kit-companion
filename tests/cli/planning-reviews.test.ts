import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type * as ReviewsModule from "../../src/planning-reviews.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const scratch = ownedTmp("planning-reviews-test", { root: scratchRoot }).path;
const fixtures = join(repoRoot, "tests/fixtures/planning-reviews");
const planPath = join(fixtures, "plan.md");
const findingsPath = join(fixtures, "findings.jsonl");
const dispositionsPath = join(fixtures, "dispositions.jsonl");

// Runtime-selected on purpose: the planted-parent box points REVIEWS_MODULE at the parent commit's copy.
async function reviews(): Promise<typeof ReviewsModule> {
	const module = await import(process.env.REVIEWS_MODULE ?? "../../src/planning-reviews.ts").catch(() => null);
	expect(module, "planning-reviews module must load").not.toBeNull();
	return module as typeof ReviewsModule;
}

type Row = Record<string, unknown>;
const readJsonl = (path: string): Row[] => readFileSync(path, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line) as Row);
const writeJsonl = (name: string, rows: Row[]): string => {
	const path = join(scratch, name);
	writeFileSync(path, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
	return path;
};
const messages = (result: { errors?: readonly { message: string }[] }): string => (result.errors ?? []).map((error) => error.message).join("\n");

const PLAN = readFileSync(planPath, "utf8");
const FINDINGS = readJsonl(findingsPath);
const DISPOSITIONS = readJsonl(dispositionsPath);

test("control: the 66-row findings/dispositions pair passes and the generated block equals the rebuild", async () => {
	const { checkReviews, reviewsTable, genBlock, runPlanningReviews } = await reviews();
	expect(FINDINGS.length).toBe(66);
	expect(DISPOSITIONS.length).toBe(66);
	expect(checkReviews(PLAN, FINDINGS, DISPOSITIONS)).toEqual([]);
	expect(genBlock(PLAN, "reviews-table")).toBe(reviewsTable(FINDINGS, DISPOSITIONS));
	const result = runPlanningReviews({ plan: planPath, findings: findingsPath, dispositions: dispositionsPath, cwd: fixtures });
	expect(result.code).toBe(0);
	expect(result.data.overall).toBe("PASS");
	expect(result.errors ?? []).toEqual([]);
});

test("--table rebuilds the reviews table and prints it", async () => {
	const { reviewsTable, runPlanningReviews } = await reviews();
	const rebuilt = reviewsTable(FINDINGS, DISPOSITIONS);
	const result = runPlanningReviews({ plan: planPath, findings: findingsPath, dispositions: dispositionsPath, table: true, cwd: fixtures });
	expect(result.code).toBe(0);
	expect(result.data.table).toBe(rebuilt);
	expect(String(result.data.text)).toContain(rebuilt.trimEnd());
});

test("planted: a finding with no disposition exits 1 naming the id", async () => {
	const { runPlanningReviews } = await reviews();
	const id = String(FINDINGS[0]!.id);
	const dispositions = writeJsonl("missing-disposition.jsonl", DISPOSITIONS.filter((d) => d.finding !== id));
	const result = runPlanningReviews({ plan: planPath, findings: findingsPath, dispositions, cwd: scratch });
	expect(result.code).toBe(1);
	expect(messages(result)).toContain(`reviews: ${id} has no disposition`);
});

test("planted: a duplicate finding id exits 1 naming the id", async () => {
	const { runPlanningReviews } = await reviews();
	const duplicate = FINDINGS[0]!;
	const id = String(duplicate.id);
	const findings = writeJsonl("duplicate-finding.jsonl", [...FINDINGS, { ...duplicate }]);
	const result = runPlanningReviews({ plan: planPath, findings, dispositions: dispositionsPath, cwd: scratch });
	expect(result.code).toBe(1);
	expect(messages(result)).toContain(`reviews: duplicate finding id ${id}`);
});

test("planted: a disposition with no evidence exits 1 naming the id", async () => {
	const { runPlanningReviews, reviewsTable, genBlock } = await reviews();
	const target = FINDINGS.find((f) => f.severity !== "critical")!;
	const id = String(target.id);
	const rows = DISPOSITIONS.map((d) => (d.finding === id ? { ...d, evidence: "", verified_by: null } : d));
	const plan = PLAN.replace(genBlock(PLAN, "reviews-table")!, reviewsTable(FINDINGS, rows));
	const planFile = join(scratch, "no-evidence-plan.md");
	writeFileSync(planFile, plan);
	const result = runPlanningReviews({ plan: planFile, findings: findingsPath, dispositions: writeJsonl("no-evidence.jsonl", rows), cwd: scratch });
	expect(result.code).toBe(1);
	expect(messages(result)).toContain(`reviews: ${id} disposition has no evidence`);
});

test("planted: a critical verified by the author's lab exits 1 naming the id; another lab passes and labOf resolves models", async () => {
	const { runPlanningReviews, reviewsTable, genBlock, verified } = await reviews();
	const critical = FINDINGS.find((f) => f.severity === "critical")!;
	const id = String(critical.id);
	const refusedRows = DISPOSITIONS.map((d) => (d.finding === id ? { ...d, verified_by: { family: "claude", evidence: "self-reviewed" } } : d));
	const refusedPlan = PLAN.replace(genBlock(PLAN, "reviews-table")!, reviewsTable(FINDINGS, refusedRows));
	const planFile = join(scratch, "author-lab-plan.md");
	writeFileSync(planFile, refusedPlan);
	const refused = runPlanningReviews({ plan: planFile, findings: findingsPath, dispositions: writeJsonl("author-lab.jsonl", refusedRows), cwd: scratch });
	expect(refused.code).toBe(1);
	expect(messages(refused)).toContain(`reviews: critical ${id} not verified by a non-claude family`);
	const passedRows = DISPOSITIONS.map((d) => (d.finding === id ? { ...d, verified_by: { family: "deepseek", evidence: "verified independently" } } : d));
	const passPlan = PLAN.replace(genBlock(PLAN, "reviews-table")!, reviewsTable(FINDINGS, passedRows));
	const passPlanFile = join(scratch, "other-lab-plan.md");
	writeFileSync(passPlanFile, passPlan);
	const passed = runPlanningReviews({ plan: passPlanFile, findings: findingsPath, dispositions: writeJsonl("other-lab.jsonl", passedRows), cwd: scratch });
	expect(passed.code).toBe(0);
	const unknownRows = DISPOSITIONS.map((d) => (d.finding === id ? { ...d, verified_by: { family: "totally-invented", evidence: "invented" } } : d));
	const unknownPlan = PLAN.replace(genBlock(PLAN, "reviews-table")!, reviewsTable(FINDINGS, unknownRows));
	const unknownPlanFile = join(scratch, "unknown-family-plan.md");
	writeFileSync(unknownPlanFile, unknownPlan);
	const unknown = runPlanningReviews({ plan: unknownPlanFile, findings: findingsPath, dispositions: writeJsonl("unknown-family.jsonl", unknownRows), cwd: scratch });
	expect(unknown.code).toBe(1);
	expect(messages(unknown)).toContain(`reviews: critical ${id} not verified by a non-claude family`);
	expect(verified({ verified_by: { family: "claude", evidence: "x" } })).toBe(false);
	expect(verified({ verified_by: { family: "anthropic", evidence: "x" } })).toBe(false);
	expect(verified({ verified_by: { family: "totally-invented", evidence: "x" } })).toBe(false);
	expect(verified({ verified_by: { model: "anthropic/claude-code/haiku", evidence: "x" } })).toBe(false);
	expect(verified({ verified_by: { model: "muse-code/muse-spark-1.3-contributor", evidence: "x" } })).toBe(true);
	expect(verified({ verified_by: { family: "deepseek", evidence: "x" } })).toBe(true);
	expect(verified({ verified_by: { family: "openai", evidence: "x" } })).toBe(true);
	expect(verified({ verified_by: { family: "deepseek", evidence: "" } })).toBe(false);
	expect(verified({})).toBe(false);
});

test("planted: a changed or missing generated reviews-table block exits 1", async () => {
	const { runPlanningReviews } = await reviews();
	const drifted = join(scratch, "drifted-plan.md");
	writeFileSync(drifted, PLAN.replace("| 1 | muse | 17 |", "| 1 | muse | 16 |"));
	const changed = runPlanningReviews({ plan: drifted, findings: findingsPath, dispositions: dispositionsPath, cwd: scratch });
	expect(changed.code).toBe(1);
	expect(messages(changed)).toContain("reviews: §20 generated block `reviews-table` differs from the findings and dispositions files");
	const missing = join(scratch, "missing-block-plan.md");
	writeFileSync(missing, "# Plan without the generated block\n");
	const absent = runPlanningReviews({ plan: missing, findings: findingsPath, dispositions: dispositionsPath, cwd: scratch });
	expect(absent.code).toBe(1);
	expect(messages(absent)).toContain("reviews: §20 generated block `reviews-table` missing");
});

test("planted: an unknown status, an accepted critical, a second disposition and a disposition for an unknown finding each exit 1 naming the id", async () => {
	const { runPlanningReviews, reviewsTable, genBlock } = await reviews();
	const critical = FINDINGS.find((f) => f.severity === "critical")!;
	const id = String(critical.id);
	const withRows = (rows: Row[], name: string) => {
		const plan = PLAN.replace(genBlock(PLAN, "reviews-table")!, reviewsTable(FINDINGS, rows));
		const planFile = join(scratch, `${name}-plan.md`);
		writeFileSync(planFile, plan);
		return runPlanningReviews({ plan: planFile, findings: findingsPath, dispositions: writeJsonl(`${name}.jsonl`, rows), cwd: scratch });
	};
	const badStatus = withRows(DISPOSITIONS.map((d) => (d.finding === id ? { ...d, status: "open" } : d)), "status");
	expect(badStatus.code).toBe(1);
	expect(messages(badStatus)).toContain(`reviews: ${id} status 'open' is not fixed, accepted or rejected`);
	const accepted = withRows(DISPOSITIONS.map((d) => (d.finding === id ? { ...d, status: "accepted" } : d)), "accepted");
	expect(accepted.code).toBe(1);
	expect(messages(accepted)).toContain(`reviews: critical ${id} is 'accepted'`);
	const doubled = withRows([...DISPOSITIONS, { ...DISPOSITIONS.find((d) => d.finding === id)! }], "doubled");
	expect(doubled.code).toBe(1);
	expect(messages(doubled)).toContain(`reviews: two dispositions for ${id}`);
	const unknown = runPlanningReviews({
		plan: planPath, findings: findingsPath, cwd: scratch,
		dispositions: writeJsonl("unknown.jsonl", [...DISPOSITIONS, { finding: "ghost:Z9", status: "fixed", evidence: "x" }]),
	});
	expect(unknown.code).toBe(1);
	expect(messages(unknown)).toContain("reviews: disposition for unknown finding ghost:Z9");
});

test("an unreadable file is a usage refusal, not a verdict", async () => {
	const { runPlanningReviews } = await reviews();
	const result = runPlanningReviews({ plan: "no-such-plan.md", findings: findingsPath, dispositions: dispositionsPath, cwd: scratch });
	expect(result.code).toBe(2);
	expect(result.errors?.[0]?.code).toBe("REVIEWS_FILE_UNREADABLE");
});

test("the registered verb planning reviews --plan --findings --dispositions --json passes the control pair and exits 1 on a missing disposition", () => {
	const cli = join(repoRoot, "src/cli.ts");
	const run = (dispositions: string) => {
		const result = runFixture([process.execPath, cli, "planning", "reviews", "--plan", planPath, "--findings", findingsPath, "--dispositions", dispositions, "--json"], {
			cwd: scratch, env: { ...process.env, HOME: scratch }, floor_s: 60,
		});
		return { rc: result.rc, out: new TextDecoder().decode(result.stdout) };
	};
	const pass = run(dispositionsPath);
	expect(pass.rc).toBe(0);
	expect(JSON.parse(pass.out).data.overall).toBe("PASS");
	const id = String(FINDINGS[0]!.id);
	const missing = writeJsonl("cli-missing.jsonl", DISPOSITIONS.filter((d) => d.finding !== id));
	const fail = run(missing);
	expect(fail.rc).toBe(1);
	const envelope = JSON.parse(fail.out);
	expect(envelope.ok).toBe(false);
	expect(envelope.errors.map((error: { message: string }) => error.message).join("\n")).toContain(`reviews: ${id} has no disposition`);
}, Math.round(fixtureDeadlineS(120) * 1000));

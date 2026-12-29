import { afterAll, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { readPlanningAdmission } from "../../src/planning-convert.ts";
import { checkPlanCitations, type PlanCitationReport } from "../../src/planning-cite.ts";
import { scorePlanningFleet, scorePlanningSnapshot } from "../../src/planning-score.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { planningFixture } from "./planning-convert.helpers.ts";

afterAll(cleanupAllOwnedTmp);
const repoRoot = resolve(import.meta.dir, "../..");
const f = planningFixture();

const tuning = {
	targets: {
		plan_present: true, plan_rounds: 4, plan_last_diff: 0.05, converted_once: 1, coverage_checks: 1,
		polish_rounds: 6, polish_last_changed: 0.05, bead_self_contained_median_chars: 300,
		bead_self_contained_acceptance_present_share: 0.4, bead_self_contained_deps_per_bead: 1,
		bead_breadth_max_files: 5, bead_breadth_max_components: 3, plan_to_code_hours: 24, plan_ship_ratio_7d: 2,
		main_green: true, plan_end_state: true, plan_end_state_visual: true, claim_citations: true,
	},
	weights: {
		plan_present: 1, plan_rounds: 1, plan_last_diff: 1, converted_once: 1, coverage_checks: 1,
		polish_rounds: 1, polish_last_changed: 1, bead_self_contained: 1, bead_breadth: 1,
		plan_to_code_hours: 1, plan_ship_ratio_7d: 1, main_green: 1, plan_end_state: 1, plan_end_state_visual: 1,
		claim_citations: 1,
	},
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
function passingSnapshot(root: string, planText: string) {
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
		repoPath: root, trackerPath: root, mission: "demo", planPath: "PLAN_demo.md", planExists: true, planText,
		repoCommits, trackerCommits, beads: planBeads, polishPreviousBeads: prior, polishCurrentBeads: polished,
		nowEpochSeconds: now, stage: "plan",
		ci: { mode: "local", check: "bun test", branchHeadSha: "code-recent", localReceipts: [{ sha: "code-recent", exit_code: 0, time: new Date(now * 1000).toISOString() }] },
	};
}
const CONTROL_CLAIMS = [
	"- FACT: The `omp-kit planning score` command is defined at `package.json:1`.",
	"- FACT: Tracker ompkit-31lxl7 records the citation rule.",
	"- FACT: `bun test tests/cli/planning-cite.test.ts` -> 2 pass (2026-12-18).",
	"- HYPOTHESIS: `omp-kit planning blind` will ship in a future release.",
	"- OPEN: The future dashboard will read `src/future.ts`.",
];
const PLANTED_LINE = "`omp-kit planning blind` ships in 0.2.220 (`src/planning-blind.ts`).";
function planDocument(claims: string[]): string {
	return [
		"```json",
		'{"schema": "omp.runtime-contract.v1", "required_language": "rust", "reason": "planning-cite fixture: memory-safe default", "async_required": false, "required_runtime": "none", "unsafe_policy": "forbid-unsafe", "owner_waiver_ref": null, "allowed_other_languages": []}',
		"```",
		"",
		"# Demo plan",
		"",
		"## End state",
		"The service is running and operators see the dashboard.",
		"",
		"```mermaid",
		"graph TD",
		"  A-->B",
		"```",
		"",
		"## Claims",
		"",
		...claims,
		"",
		"```text",
		"### cite-task — Citation task",
		" type: task   priority: 1",
		"labels: plan:cite1, mission:cite1",
		"depends-on: (none)",
		"existing: (new)",
		"discovered-from: fixture-plan",
		"WHAT: (a) The citation fixture task is converted.",
		"WHY: The conversion path checks citations.",
		"ACCEPTANCE:",
		"- [a] The native database contains this item.",
		"- [a] Planted negative: repeating conversion is refused.",
		"NO-CLAIM: This fixture certifies nothing else.",
		"```",
		"",
	].join("\n");
}

test("PLANCITE1 control: resolvable citations and marked targets pass score, fleet and convert dry-run", async () => {
	const planText = planDocument(CONTROL_CLAIMS);
	const scored = scorePlanningSnapshot(passingSnapshot(repoRoot, planText) as never, tuning as never);
	expect(scored.metrics.claim_citations?.status).toBe("PASS");
	expect(scored.metrics.claim_citations?.value).toMatchObject({ findings: 0, load_bearing_claims: 3, target_statements: 2, resolved_citations: 3 });
	const fleet = scorePlanningFleet([scored], tuning as never);
	expect(fleet.metrics.claim_citations?.status).toBe("PASS");

	const planPath = join(f.scratch, "cite-control.md");
	writeFileSync(planPath, planText);
	const dbDir = join(f.scratch, "cite-control-db");
	const result = await f.runCli(["planning", "convert", "--plan", planPath, "--mission", "cite1", "--dry-run", "--db", dbDir, "--json"]);
	expect(result.exitCode, result.stdout + result.stderr).toBe(0);
	const report = JSON.parse(result.stdout).data;
	expect(report.overall).toBe("CLEAN");
	expect(report.claim_citations.status).toBe("PASS");
	expect(report.claim_citations.findings).toEqual([]);
	expect(report.text).toContain("Claim citations:");
	const admission = readPlanningAdmission({ planPath, mission: "cite1", trackerRoot: join(f.scratch, "cite-unused"), allowedRoot: repoRoot });
	const citationDiagnostics = "diagnostics" in admission ? admission.diagnostics.filter((item) => /^(?:CITATION_|TARGET_|PLAN_CITATION_)/.test(item.code)) : [];
	expect(citationDiagnostics).toEqual([]);
}, fixtureDeadlineS(90) * 1000);

test("PLANCITE1 planted: the BAR row 2 blind claim fails with a named finding and unresolvable file", async () => {
	const planText = planDocument([...CONTROL_CLAIMS, PLANTED_LINE]);
	const scored = scorePlanningSnapshot(passingSnapshot(repoRoot, planText) as never, tuning as never);
	expect(scored.metrics.claim_citations?.status).toBe("FAIL");
	const value = scored.metrics.claim_citations?.value as { findings: number };
	expect(value.findings).toBe(1);
	const evidence = scored.metrics.claim_citations?.evidence as { findings: Array<{ code: string; claim: string; artifact?: string; message: string }> };
	const finding = evidence.findings[0];
	expect(finding).toMatchObject({ code: "CITATION_UNRESOLVED", artifact: "src/planning-blind.ts" });
	expect(finding?.claim).toContain(PLANTED_LINE);
	expect(finding?.message).toContain(PLANTED_LINE);
	expect(finding?.message).toContain("src/planning-blind.ts");
	expect(scored.status).toBe("FAIL");
	const fleet = scorePlanningFleet([scored], tuning as never);
	expect(fleet.status).toBe("FAIL");
	expect(fleet.metrics.claim_citations?.status).toBe("FAIL");

	const planPath = join(f.scratch, "cite-planted.md");
	writeFileSync(planPath, planText);
	const dbDir = join(f.scratch, "cite-planted-db");
	const result = await f.runCli(["planning", "convert", "--plan", planPath, "--mission", "cite1", "--dry-run", "--db", dbDir, "--json"]);
	expect(result.exitCode).toBe(1);
	const report = JSON.parse(result.stdout).data;
	expect(report.overall).toBe("FINDINGS");
	expect(report.claim_citations.status).toBe("FAIL");
	expect(report.claim_citations.findings).toEqual([expect.objectContaining({ code: "CITATION_UNRESOLVED", artifact: "src/planning-blind.ts" })]);
	expect(report.text).toContain("Claim citations:");
	expect(report.text).toContain(PLANTED_LINE);
	const admission = readPlanningAdmission({ planPath, mission: "cite1", trackerRoot: join(f.scratch, "cite-unused"), allowedRoot: repoRoot });
	expect(admission.verdict).toBe("FAIL");
	expect(admission.diagnostics.some((item) => item.code === "CITATION_UNRESOLVED" && item.message.includes(PLANTED_LINE))).toBe(true);
}, fixtureDeadlineS(90) * 1000);

test("PLANCITE1 case: uncited load-bearing claim fails naming the claim", () => {
	const report = checkPlanCitations("FACT: The `omp-kit planning score` command has 15 metrics.", { root: repoRoot });
	expect(report.status).toBe("FAIL");
	expect(report.findings).toEqual([expect.objectContaining({ code: "CITATION_MISSING" })]);
	expect(report.findings[0]?.claim).toContain("`omp-kit planning score` command has 15 metrics");
});

test("PLANCITE1 case: unresolvable path:line fails naming the file and range", () => {
	const report = checkPlanCitations("FACT: The rule lives in `package.json:999999`.", { root: repoRoot });
	expect(report.status).toBe("FAIL");
	expect(report.findings).toEqual([expect.objectContaining({ code: "CITATION_UNRESOLVED", artifact: "package.json" })]);
	expect(report.findings[0]?.message).toContain("package.json:999999");
	expect(report.findings[0]?.message).toContain("outside the file");
});

test("PLANCITE1 case: FACT-marked target fails and unmarked future artifact fails", () => {
	const factTarget = checkPlanCitations("FACT: The `omp-kit planning blind` command will ship next year.", { root: repoRoot });
	expect(factTarget.status).toBe("FAIL");
	expect(factTarget.findings).toEqual([expect.objectContaining({ code: "TARGET_MARKED_FACT" })]);
	const unmarked = checkPlanCitations("- `omp-kit planning blind` will ship in 1.0.0.", { root: repoRoot });
	expect(unmarked.status).toBe("FAIL");
	expect(unmarked.findings).toEqual([expect.objectContaining({ code: "TARGET_UNMARKED" })]);
});

test("PLANCITE1 case: HYPOTHESIS and OPEN targets pass without citations", () => {
	const plan = [
		"- HYPOTHESIS: `omp-kit planning blind` will ship in a future release.",
		"- OPEN: The future dashboard will read `src/future.ts`.",
	].join("\n");
	const report = checkPlanCitations(plan, { root: repoRoot });
	expect(report.status).toBe("PASS");
	expect(report.findings).toEqual([]);
	expect(report.load_bearing_claims).toBe(0);
	expect(report.target_statements).toBe(2);
});

test("PLANCITE1 case: tracker id, commit hash and command+output+date citations pass", () => {
	const noGitRoot = join(f.scratch, "cite-no-git-root");
	mkdirSync(noGitRoot, { recursive: true });
	const tracker = checkPlanCitations("FACT: Tracker ompkit-31lxl7 records this decision.", { root: noGitRoot });
	expect(tracker.status).toBe("PASS");
	const commitReport = checkPlanCitations("FACT: Baseline commit 69bab1db9a is recorded in history.", { root: noGitRoot });
	expect(commitReport.status).toBe("PASS");
	const command = checkPlanCitations("FACT: `git status` -> clean (2026-12-18).", { root: noGitRoot });
	expect(command.status).toBe("PASS");
	const pathLine = join(noGitRoot, "notes", "sample.txt");
	mkdirSync(join(noGitRoot, "notes"), { recursive: true });
	writeFileSync(pathLine, "first\nsecond\n");
	const pinned = checkPlanCitations("FACT: The sample is defined at `notes/sample.txt:2`.", { root: noGitRoot });
	expect(pinned.status).toBe("PASS");
});

test("PLANCITE1 case: committed symlinks resolve and escaping symlinks are refused", () => {
	const root = join(f.scratch, "cite-symlink-root");
	mkdirSync(root, { recursive: true });
	writeFileSync(join(root, "real.txt"), "first\nsecond\n");
	symlinkSync("real.txt", join(root, "link.txt"));
	const inside = checkPlanCitations("FACT: The file is defined at `link.txt:1`.", { root });
	expect(inside.status).toBe("PASS");
	expect(inside.findings).toEqual([]);
	writeFileSync(join(f.scratch, "cite-outside.txt"), "outside\n");
	symlinkSync("../cite-outside.txt", join(root, "escape.txt"));
	const escape = checkPlanCitations("FACT: The file is defined at `escape.txt:1`.", { root });
	expect(escape.status).toBe("FAIL");
	expect(escape.findings).toEqual([expect.objectContaining({ code: "CITATION_UNRESOLVED", artifact: "escape.txt" })]);
	expect(escape.findings[0]?.message).toContain("path escapes the repository root");
});

test("PLANCITE1 planted: absolute hyphenated path with a line resolves only when the file exists", () => {
	const directory = join(f.scratch, "cite-absolute", "system-map", "lanes");
	mkdirSync(directory, { recursive: true });
	const existing = join(directory, "trio.md");
	writeFileSync(existing, "line one\nline two\n");
	const present = checkPlanCitations(`The trio report \`${existing}\` is a draft map, not authority.`, { root: repoRoot });
	expect(present.status).toBe("PASS");
	expect(present.findings).toEqual([]);
	const pinned = checkPlanCitations(`FACT: The trio report is defined at \`${existing}:1-2\`.`, { root: repoRoot });
	expect(pinned.status).toBe("PASS");
	expect(pinned.findings).toEqual([]);
	const missing = join(directory, "missing-hyphen-report.md");
	const absent = checkPlanCitations(`FACT: The trio report is defined at \`${missing}:1\`.`, { root: repoRoot });
	expect(absent.status).toBe("FAIL");
	expect(absent.findings).toEqual([expect.objectContaining({ code: "CITATION_UNRESOLVED", artifact: missing })]);
	expect(absent.findings[0]?.message).toContain("file does not exist");
	const absentBare = checkPlanCitations(`The trio report \`${missing}\` is a draft map, not authority.`, { root: repoRoot });
	expect(absentBare.status).toBe("FAIL");
	expect(absentBare.findings).toEqual([expect.objectContaining({ code: "CITATION_UNRESOLVED", artifact: missing })]);
});

test("PLANCITE1 case: flag operands and version prose are not file citations", () => {
	const flag = checkPlanCitations("FACT: The `omp-kit site check --content payload.json` command is defined at `package.json:1`.", { root: repoRoot });
	expect(flag.status).toBe("PASS");
	expect(flag.findings).toEqual([]);
	const angle = checkPlanCitations("FACT: The `omp-kit site check --content <content.json> --browser` command is defined at `package.json:1`.", { root: repoRoot });
	expect(angle.status).toBe("PASS");
	expect(angle.findings).toEqual([]);
	const versionOnly = checkPlanCitations("No fresh-agent check in 0.2.220.", { root: repoRoot });
	expect(versionOnly.status).toBe("PASS");
	expect(versionOnly.findings).toEqual([]);
	const versionCitation = checkPlanCitations("FACT: The `omp-kit planning score` command in 0.2.220 is defined at `package.json:1`.", { root: repoRoot });
	expect(versionCitation.status).toBe("PASS");
	expect(versionCitation.findings).toEqual([]);
});

test("PLANCITE1 case: malformed documents never throw and return structured findings", () => {
	let report: PlanCitationReport | undefined;
	expect(() => { report = checkPlanCitations("FACT: `unclosed backtick\n```text\nno closing fence", { root: repoRoot }); }).not.toThrow();
	expect(report?.status).toBe("FAIL");
	expect(Array.isArray(report?.findings)).toBe(true);
	expect(report?.findings.length).toBeGreaterThan(0);
	const nonString = checkPlanCitations({ plan: "not a string" } as unknown, { root: repoRoot });
	expect(nonString.status).toBe("NOT_APPLICABLE");
	expect(nonString.findings).toEqual([]);
});

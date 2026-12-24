import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import type { CliResult, ParsedCommand } from "../../src/cli.ts";
import { planningSkillsCommand } from "../../src/planning-skills-cli.ts";
import { defaultCachePath, launchProfile } from "../../src/skill-find.ts";
import {
	checkPlanSkills,
	loadPlanSkills,
	planTraits,
	readSkillCorpus,
	readSkillsBesidePlan,
	splitPlanSections,
	validatePlanSkillsDoc,
	type PlanSkillFinding,
	type PlanSkillsDoc,
} from "../../src/planning-skills.ts";
import { scorePlanningFleet, scorePlanningSnapshot, type PlanningScoreTuning } from "../../src/planning-score.ts";
import { runPlanningConvert } from "../../src/planning-convert.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });

function scratchDir(label: string): string {
	return ownedTmp("planning-skills-" + label, { root: scratchRoot }).path;
}

function writeSkill(root: string, name: string, description: string, extraFrontmatter = ""): void {
	const dir = join(root, name);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n${extraFrontmatter}---\n\n# ${name}\n`);
}

const FAMILY_SKILLS: ReadonlyArray<readonly [string, string]> = [
	["agent-ergonomics-and-intuitiveness-maximization-for-cli-tools", "CLI ergonomics for agent-facing commands, exit codes, json output, replay"],
	["canonical-cli-scoping", "CLI argv flags scope and output contract"],
	["shippable-cli-bar", "shippable CLI checklist install one-command help json bar"],
	["oracle-gates", "gate rung tests table mutant planted negative oracle"],
	["fix-flaky-tests", "deterministic rules for test rows"],
];

function writeFamilyCorpus(root: string): void {
	for (const [name, description] of FAMILY_SKILLS) writeSkill(root, name, description);
}

function stationPreMortem(...slugs: string[]): string {
	const proofs = [
		["build", "Run the work item's acceptance command in an isolated checkout"],
		["review", "Record a non-author review of the candidate diff"],
		["land", "Match the landed diff to the reviewed diff"],
		["verify", "Replay the acceptance command on the landed revision"],
		["close", "Read back the close status after verification passes"],
	];
	return `
## Station pre-mortem

Delivery route: local
Expected close rate: 100% -> 100%

| Work item | Station | Proof |
| --- | --- | --- |
${slugs.flatMap((slug) => proofs.map(([station, proof]) => `| ${slug} | ${station} | ${proof} |`)).join("\n")}
`;
}

const CLI_PLAN = '```json\n{"schema": "omp.runtime-contract.v1", "required_language": "rust", "reason": "planning-skills fixture: memory-safe default", "async_required": false, "required_runtime": "none", "unsafe_policy": "forbid-unsafe", "owner_waiver_ref": null, "allowed_other_languages": []}\n```\n\n' + `# PLAN — a new command

- Successor trigger: bead demo-trigger

## Stage: Implementation

- Next action: omp-kit pipeline run --bead demo-build

## What it is

A small CLI that reads a plan file and prints a report. The verbs table below is the whole surface.

## Verbs

| verb | what it does |
| --- | --- |
| \`tool check --plan PATH\` | read the plan, print findings |
| \`tool report\` | print the last report |

## Tests

| what | why | how | gate | mutant |
| --- | --- | --- | --- | --- |
| check prints findings | a plan with a gap must be named | tdd | G1 | drop the gap row |

## Requirements

- \`REQ-1\`: Record the declared work item during conversion.

## 30. Acceptance boxes

| box | proof |
| --- | --- |
| 30a | Run the work item's acceptance command in an isolated checkout |
| 30b | Record a non-author review of the candidate diff |
| 30c | Match the landed diff to the reviewed diff |

## 31. Cross-section rows

| box | proof |
| --- | --- |
| 31a | A row in section 31 that must not resolve from section 30 |

## End state

The command prints its report and exits 0. The finished tool lists findings in the report.

\`\`\`mermaid
graph TD
  A-->B
\`\`\`

## Work items

\`\`\`text
### root-task — Measure the isolated conversion path
 type: task   priority: 1
labels: plan:core8, mission:core8, project:omp-kit-companion, G1
depends-on: (none)
relates: CONV1
existing: (new)
discovered-from: fixture-plan
WHAT: (a) The converter records the root item's independent behavior.
- Plan IDs: REQ-1
WHY: The root item provides a stable dependency target for its child.
ACCEPTANCE:
- [a] The native database contains this item with the declared fields.
- [a] Planted negative: repeating conversion to the same database is refused before another item is created.
NO-CLAIM: A clean dry run does not prove the plan is correct.
\`\`\`

## Hypothesis: The new report finds more plan gaps

- Metric: share of plans with a known gap whose report names the gap
- Source: \`./scripts/measure-gap-detection --mode classic --fixture baseline\` -> 80%
- Baseline: 80%
- Threshold: 90%
- Sample per arm: 250
- Decision: keep the new report if detection reaches 90% and beats classic at p < 0.05; otherwise keep classic.

## Milestone: Report pilot

- Kill criterion: stop the pilot if more than 1% of report runs exit unexpectedly.

## Risky change: Default to the new report

- Off switch: report mode flag
- Rollback trigger: more than 1% of report runs exit unexpectedly.
- Rollback command: \`./scripts/set-report-mode --mode classic\`
- Rollback check: \`./scripts/check-report-mode --expect classic --fixture pilot\` -> rc 0
${stationPreMortem("root-task")}`;

const ALL_FAMILY_SKILLS: ReadonlyArray<readonly [string, string]> = [
	...FAMILY_SKILLS,
	["installer-workmanship", "installer install.sh curl -fsSL install uninstall box"],
	["python-best-practices", "python tool.py lint test best practices"],
	["typescript-best-practices", "typescript tool.ts typecheck test"],
	["rust-best-practices", "rust cargo clippy test"],
	["schema-validator-duo", "schema validator pair json contract"],
	["testing-schema-pinned-fixtures", "schema pinned fixtures test"],
	["frontend-foundations", "frontend site page html css foundations"],
	["backend-foundations", "backend service api endpoint worker contract"],
	["how-we-work", "two machines byte-identical reproducible build compare"],
];

const ALL_TRAITS_PLAN = '```json\n{"schema": "omp.runtime-contract.v1", "required_language": "rust", "reason": "planning-skills fixture: memory-safe default", "async_required": false, "required_runtime": "none", "unsafe_policy": "forbid-unsafe", "owner_waiver_ref": null, "allowed_other_languages": []}\n```\n\n' + `# PLAN — all traits

## Surface

The installer ships install.sh (curl -fsSL). Python tooling lives in tool.py; TypeScript in tool.ts; Rust with cargo clippy. The JSON contract schema is validated. The frontend page and site html/css render. The backend service exposes an HTTP API endpoint and worker. The CLI adds --dry-run. Tests table: gate rung mutant rows. The build is byte-identical across two machines.

## Tests

| what | why | how | gate | mutant |
| --- | --- | --- | --- | --- |
| all | all | tdd | G1 | drop row |

## 30. Acceptance boxes

| box | proof |
| --- | --- |
| 30a | One resolvable acceptance table row for every family skill |
`;

const POSITIVE_BOXES: Record<string, string> = {
	"agent-ergonomics-and-intuitiveness-maximization-for-cli-tools": "§30 row 30a",
	"canonical-cli-scoping": "§30 row 30a",
	"shippable-cli-bar": "§30 row 30a",
	"installer-workmanship": "§30 row 30a",
	"python-best-practices": "§30 row 30a",
	"typescript-best-practices": "§30 row 30a",
	"rust-best-practices": "§30 row 30a",
	"schema-validator-duo": "§30 row 30a",
	"testing-schema-pinned-fixtures": "§30 row 30a",
	"frontend-foundations": "§30 row 30a",
	"backend-foundations": "§30 row 30a",
	"oracle-gates": "§30 row 30a",
	"fix-flaky-tests": "§30 row 30a",
	"how-we-work": "§30 row 30a",
};

function withNoCacheEnv<T>(cacheDir: string, fn: () => T): T {
	const previousCache = process.env.XDG_CACHE_HOME;
	const previousHomes = process.env.OMP_KIT_SKILL_HOMES;
	process.env.XDG_CACHE_HOME = cacheDir;
	delete process.env.OMP_KIT_SKILL_HOMES;
	try {
		return fn();
	} finally {
		if (previousCache === undefined) delete process.env.XDG_CACHE_HOME;
		else process.env.XDG_CACHE_HOME = previousCache;
		if (previousHomes === undefined) delete process.env.OMP_KIT_SKILL_HOMES;
		else process.env.OMP_KIT_SKILL_HOMES = previousHomes;
	}
}

function withCacheEnv<T>(cacheDir: string, fn: () => T): T {
	const previous = process.env.XDG_CACHE_HOME;
	process.env.XDG_CACHE_HOME = cacheDir;
	try {
		return fn();
	} finally {
		if (previous === undefined) delete process.env.XDG_CACHE_HOME;
		else process.env.XDG_CACHE_HOME = previous;
	}
}

async function runPlanningSkillsCli(planPath: string, roots: readonly string[], cacheDir: string): Promise<CliResult> {
	const previous = process.env.XDG_CACHE_HOME;
	process.env.XDG_CACHE_HOME = cacheDir;
	try {
		const flags = new Map<string, string | true>([["--plan", planPath], ["--json", true]]);
		if (roots.length > 0) flags.set("--root", roots.join("\n"));
		return await planningSkillsCommand({ command: { name: "skills" } as ParsedCommand["command"], flags, json: true, robot: false } as ParsedCommand);
	} finally {
		if (previous === undefined) delete process.env.XDG_CACHE_HOME;
		else process.env.XDG_CACHE_HOME = previous;
	}
}

function readSkillsJson(planPath: string): PlanSkillsDoc {
	return JSON.parse(readFileSync(join(resolve(planPath, ".."), "skills.json"), "utf8")) as PlanSkillsDoc;
}

function writeSkillsJson(planPath: string, doc: PlanSkillsDoc): string {
	const path = join(resolve(planPath, ".."), "skills.json");
	writeFileSync(path, `${JSON.stringify(doc, null, 1)}\n`);
	return path;
}

function coverEveryItem(doc: PlanSkillsDoc, answer: (skill: string, item: string, index: number) => { covered_by?: string; reason?: string }): void {
	let index = 0;
	for (const section of doc.sections) {
		for (const chosen of section.chosen) {
			for (const item of chosen.items) {
				const next = answer(chosen.skill, item.item, index++);
				item.covered_by = next.covered_by ?? null;
				item.reason = next.reason ?? null;
			}
		}
	}
}

const tuning: PlanningScoreTuning = {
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
const NOW = 1_800_000_000;
const DAY = 86_400;
function commit(sha: string, subject: string, timestamp: number, extra: Record<string, unknown> = {}) {
	return { sha, subject, timestamp, ...extra };
}
function bead(id: string, planName: string, extra: Record<string, unknown> = {}) {
	return { id, title: "Mission item", description: `Plan: ${planName} section 1. ` + "detail ".repeat(55) + "Names tests.",
		acceptance_criteria: "Test outcomes are verified in `src/demo/worker.ts`.", status: "open", dependencies: [{ depends_on_id: "root", type: "blocks" }], ...extra };
}
function passingSnapshotFor(planDir: string, planName: string, planText: string) {
	const planBeads = Array.from({ length: 20 }, (_, index) => bead("b" + index, planName));
	const prior = planBeads.map((item) => ({ ...item }));
	const polished = planBeads.map((item, index) => index === 0 ? { ...item, notes: "last polish" } : { ...item });
	const tenDaysAgo = NOW - 10 * DAY;
	const repoCommits = [
		commit("draft", "plan(demo): draft", tenDaysAgo, { changedPaths: [planName] }),
		commit("review1", "plan(demo): review round 1", tenDaysAgo + 600, { changedPaths: [planName], planDiffRatio: 0.01 }),
		commit("review2", "plan(demo): review round 2", tenDaysAgo + 1200, { changedPaths: [planName], planDiffRatio: 0.01 }),
		commit("review3", "plan(demo): review round 3", tenDaysAgo + 1800, { changedPaths: [planName], planDiffRatio: 0.01 }),
		commit("review4", "plan(demo): review round 4", tenDaysAgo + 2400, { changedPaths: [planName], planDiffRatio: 0.01 }),
		commit("code-first", "feat: first code", tenDaysAgo + 7200, { changedPaths: ["src/demo.ts"] }),
		commit("code-recent", "feat: recent code", NOW - 3600, { changedPaths: ["src/demo.ts"] }),
	];
	const trackerCommits = [
		commit("convert", "beads(demo): convert", tenDaysAgo + 3000, { changedPaths: [".beads/issues.jsonl"] }),
		commit("coverage", "beads(demo): coverage check 1", tenDaysAgo + 3600, { changedPaths: [".beads/issues.jsonl"] }),
		...Array.from({ length: 6 }, (_, index) => commit("polish" + index, "beads(demo): polish round " + (index + 1), tenDaysAgo + 4000 + index * 100, { changedPaths: [".beads/issues.jsonl"] })),
	];
	return {
		repoPath: planDir, trackerPath: planDir, mission: "demo", planPath: planName, planExists: true, planText,
		repoCommits, trackerCommits, beads: planBeads, polishPreviousBeads: prior, polishCurrentBeads: polished,
		nowEpochSeconds: NOW, stage: "plan",
		ci: { mode: "local", check: "bun test", branchHeadSha: "code-recent", localReceipts: [{ sha: "code-recent", exit_code: 0, time: new Date(NOW * 1000).toISOString() }] },
	};
}

function setupCliFixture(label: string) {
	const dir = scratchDir(label);
	const skillsRoot = join(dir, "skills");
	mkdirSync(skillsRoot, { recursive: true });
	writeFamilyCorpus(skillsRoot);
	const planPath = join(dir, "PLAN_cli.md");
	writeFileSync(planPath, CLI_PLAN);
	return { dir, skillsRoot, planPath, cacheDir: join(dir, "cache") };
}

function runConvertWithStationLedger(planPath: string, dbDir: string) {
	const cwd = resolve(planPath, "..");
	const resultDir = dbDir + "-pipeline";
	mkdirSync(resultDir);
	const bead = "core8-fixture";
	writeFileSync(join(resultDir, `${bead}.json`), JSON.stringify({ v: 1, bead, repo: cwd, attempt: 1, state: "CLOSED" }));
	const previous = process.env.PIPELINE_RESULT_DIR;
	process.env.PIPELINE_RESULT_DIR = resultDir;
	try {
		return runPlanningConvert({ planPath, mission: "core8", dbDir, cwd });
	} finally {
		if (previous === undefined) delete process.env.PIPELINE_RESULT_DIR;
		else process.env.PIPELINE_RESULT_DIR = previous;
	}
}

test("PLANSKILLS1-planted: an uncovered CLI plan fails planning score with SKILL_UNCOVERED and fleet overall", async () => {
	const { dir, skillsRoot, planPath, cacheDir } = setupCliFixture("planted");
	const cli = await runPlanningSkillsCli(planPath, [skillsRoot], cacheDir);
	expect(cli.code).toBe(0);
	const data = cli.data as { findings?: PlanSkillFinding[]; out?: string };
	expect((data.findings ?? []).some((finding) => finding.code === "SKILL_UNCOVERED")).toBe(true);
	const score = withCacheEnv(cacheDir, () => scorePlanningSnapshot(passingSnapshotFor(dir, "PLAN_cli.md", CLI_PLAN), tuning));
	expect(score.metrics.plan_skills?.status).toBe("FAIL");
	expect(score.status).toBe("FAIL");
	const evidence = score.metrics.plan_skills?.evidence as { findings?: PlanSkillFinding[] } | undefined;
	expect((evidence?.findings ?? []).some((finding) => finding.code === "SKILL_UNCOVERED")).toBe(true);
	const fleet = scorePlanningFleet([score], tuning);
	expect(fleet.status).toBe("FAIL");
	expect(fleet.metrics.plan_skills?.status).toBe("FAIL");
});

test("PLANSKILLS1-control: the same plan with every item covered by a box or reason passes with zero findings", async () => {
	const { dir, skillsRoot, planPath, cacheDir } = setupCliFixture("control");
	expect((await runPlanningSkillsCli(planPath, [skillsRoot], cacheDir)).code).toBe(0);
	const doc = readSkillsJson(planPath);
	coverEveryItem(doc, (skill, _item, index) => index % 2 === 0
		? { covered_by: `§30 row ${["30a", "30b", "30c"][index % 3]!}` }
		: { reason: `not applicable in this control plan (${skill})` });
	writeSkillsJson(planPath, doc);
	const corpus = readSkillCorpus([skillsRoot]);
	const findings = readSkillsBesidePlan(planPath, { corpus }).findings;
	expect(findings).toEqual([]);
	const score = withCacheEnv(cacheDir, () => scorePlanningSnapshot(passingSnapshotFor(dir, "PLAN_cli.md", CLI_PLAN), tuning));
	expect(score.metrics.plan_skills?.status).toBe("PASS");
	expect(score.metrics.plan_backout?.status).toBe("PASS");
	expect(score.status).toBe("PASS");
	expect(scorePlanningFleet([score], tuning).status).toBe("PASS");
});

test("PLANSKILLS1-planted-typedbox: a generic covered_by label gets SKILL_UNCOVERED naming the section, skill, item and reference", async () => {
	const { skillsRoot, planPath, cacheDir } = setupCliFixture("typedbox-planted");
	expect((await runPlanningSkillsCli(planPath, [skillsRoot], cacheDir)).code).toBe(0);
	const doc = readSkillsJson(planPath);
	coverEveryItem(doc, () => ({ covered_by: "box: generic label" }));
	writeSkillsJson(planPath, doc);
	const generic = readSkillsBesidePlan(planPath, { corpus: readSkillCorpus([skillsRoot]) }).findings
		.find((finding) => finding.code === "SKILL_UNCOVERED" && finding.detail.includes("box: generic label"));
	expect(generic).toBeDefined();
	const section = doc.sections[0]!;
	expect(generic?.section_id).toBe(section.section_id);
	for (const part of [section.heading_path, section.chosen[0]!.skill, section.chosen[0]!.items[0]!.item, "box: generic label"])
		expect(generic?.detail).toContain(part);
});

test("PLANSKILLS1-control-typedbox: a typed ref resolves against plan sections/rows and passes, while missing section, missing row and other-section rows are refused", async () => {
	const { skillsRoot, planPath, cacheDir } = setupCliFixture("typedbox-control");
	expect((await runPlanningSkillsCli(planPath, [skillsRoot], cacheDir)).code).toBe(0);
	const doc = readSkillsJson(planPath);
	coverEveryItem(doc, (_skill, _item, index) => ({ covered_by: `§30 row ${["30a", "30b", "30c"][index % 3]!}` }));
	writeSkillsJson(planPath, doc);
	const corpus = readSkillCorpus([skillsRoot]);
	expect(readSkillsBesidePlan(planPath, { corpus }).findings).toEqual([]);
	expect(checkPlanSkills(doc, { planText: CLI_PLAN, corpus })).toEqual([]);

	const withDetail = structuredClone(doc);
	withDetail.sections[0]!.chosen[0]!.items[0]!.covered_by = "§30 row 30a — run in an isolated checkout";
	expect(checkPlanSkills(withDetail, { planText: CLI_PLAN, corpus })).toEqual([]);

	for (const [label, ref, expected] of [
		["missing section", "§99 row 30a", "section §99"],
		["missing row", "§30 row 99z", "row 99z is not a table row in section §30"],
		["other section", "§31 row 30a", "row 30a is not a table row in section §31"],
	] as const) {
		const changed = structuredClone(doc);
		changed.sections[0]!.chosen[0]!.items[0]!.covered_by = ref;
		expect(checkPlanSkills(changed, { planText: CLI_PLAN, corpus }).some((finding) =>
			finding.code === "SKILL_UNCOVERED" && finding.detail.includes(ref) && finding.detail.includes(expected)), label).toBe(true);
	}
});

test("PLANSKILLS1-reason-placeholders: a specific N/A reason passes while bare placeholders are refused", async () => {
	const { skillsRoot, planPath, cacheDir } = setupCliFixture("typedbox-reasons");
	expect((await runPlanningSkillsCli(planPath, [skillsRoot], cacheDir)).code).toBe(0);
	const [doc, corpus] = [readSkillsJson(planPath), readSkillCorpus([skillsRoot])];
	coverEveryItem(doc, () => ({ reason: "No installer ships in this plan." }));
	expect(checkPlanSkills(doc, { planText: CLI_PLAN, corpus })).toEqual([]);
	for (const placeholder of ["not applicable", "N/A", "n/a", "n.a.", "N.A.", "none", "TODO"]) {
		const generic = structuredClone(doc);
		coverEveryItem(generic, () => ({ reason: placeholder }));
		expect(checkPlanSkills(generic, { planText: CLI_PLAN, corpus })
			.some((finding) => finding.code === "SKILL_UNCOVERED" && finding.detail.includes(`reason '${placeholder}'`) && /generic placeholder/.test(finding.detail)), placeholder).toBe(true);
	}
});

test("PLANSKILLS1-preserve: rerunning preserves existing (section, skill, item) coverage", async () => {
	const { skillsRoot, planPath, cacheDir } = setupCliFixture("preserve");
	expect((await runPlanningSkillsCli(planPath, [skillsRoot], cacheDir)).code).toBe(0);
	const covered = readSkillsJson(planPath);
	coverEveryItem(covered, (skill, _item, index) => index % 2 === 0
		? { covered_by: `§30 row ${["30a", "30b", "30c"][index % 3]!}` }
		: { reason: `not applicable in this preserve test (${skill})` });
	writeSkillsJson(planPath, covered);
	expect((await runPlanningSkillsCli(planPath, [skillsRoot], cacheDir)).code).toBe(0);
	const answers = (doc: PlanSkillsDoc) => doc.sections.flatMap((section) => section.chosen.flatMap((chosen) =>
		chosen.items.map((item) => [section.section_id, chosen.skill, item.item, item.covered_by, item.reason].join("|"))));
	expect(answers(readSkillsJson(planPath))).toEqual(answers(covered));
	expect(readSkillsBesidePlan(planPath, { corpus: readSkillCorpus([skillsRoot]) }).findings).toEqual([]);
}, fixtureDeadlineS(60) * 1000);

test("PLANSKILLS1-preserve-negatives: changed section or item coverage is not carried over", async () => {
	const { skillsRoot, planPath, cacheDir } = setupCliFixture("preserve-negatives");
	expect((await runPlanningSkillsCli(planPath, [skillsRoot], cacheDir)).code).toBe(0);
	const covered = readSkillsJson(planPath);
	coverEveryItem(covered, (skill, _item, index) => index % 2 === 0
		? { covered_by: `§30 row ${["30a", "30b", "30c"][index % 3]!}` }
		: { reason: `not applicable in this negative test (${skill})` });
	writeSkillsJson(planPath, covered);
	const corpus = readSkillCorpus([skillsRoot]);
	writeFileSync(planPath, CLI_PLAN.replace("A small CLI that reads a plan file and prints a report.", "A small CLI that reads a changed plan file and prints a report."));
	expect((await runPlanningSkillsCli(planPath, [skillsRoot], cacheDir)).code).toBe(0);
	const afterSectionChange = readSkillsJson(planPath);
	const changedSection = afterSectionChange.sections.find((section) => section.heading_path.endsWith("/ What it is"))!;
	const unchangedSection = afterSectionChange.sections.find((section) => section.heading_path.endsWith("/ Verbs"))!;
	for (const [section, expected] of [[changedSection, false], [unchangedSection, true]] as const)
		expect(section.chosen.flatMap((chosen) => chosen.items)
			.every((item) => (item.covered_by !== null || item.reason !== null) === expected)).toBe(true);
	expect(readSkillsBesidePlan(planPath, { corpus }).findings
		.some((finding) => finding.code === "SKILL_ITEM_UNCOVERED" && finding.section_id === changedSection.section_id)).toBe(true);
	writeFileSync(planPath, CLI_PLAN);
	writeSkillsJson(planPath, covered);
	const stale = structuredClone(covered);
	const staleSection = stale.sections.find((section) => section.heading_path.endsWith("/ Verbs"))!;
	const { item: originalItem } = staleSection.chosen[0]!.items[0]!;
	staleSection.chosen[0]!.items[0]!.item = `${originalItem} (stale)`;
	writeSkillsJson(planPath, stale);
	expect((await runPlanningSkillsCli(planPath, [skillsRoot], cacheDir)).code).toBe(0);
	const regeneratedSection = readSkillsJson(planPath).sections.find((section) => section.heading_path.endsWith("/ Verbs"))!;
	const regeneratedItem = regeneratedSection.chosen.find((chosen) => chosen.skill === staleSection.chosen[0]!.skill)!
		.items.find((item) => item.item === originalItem)!;
	expect([regeneratedItem.covered_by, regeneratedItem.reason]).toEqual([null, null]);
	expect(readSkillsBesidePlan(planPath, { corpus }).findings.some((finding) => finding.code === "SKILL_ITEM_UNCOVERED" && finding.section_id === regeneratedSection.section_id)).toBe(true);
}, fixtureDeadlineS(60) * 1000);

test("PLANSKILLS1-alternatives: positive boxes satisfy every family item, negative reasons satisfy alternatives, neither side fails", async () => {
	const dir = scratchDir("alternatives");
	const skillsRoot = join(dir, "skills");
	mkdirSync(skillsRoot, { recursive: true });
	for (const [name, description] of ALL_FAMILY_SKILLS) writeSkill(skillsRoot, name, description);
	const planPath = join(dir, "PLAN_all.md");
	writeFileSync(planPath, ALL_TRAITS_PLAN);
	const cacheDir = join(dir, "cache");
	expect((await runPlanningSkillsCli(planPath, [skillsRoot], cacheDir)).code).toBe(0);
	const corpus = readSkillCorpus([skillsRoot]);
	const uncovered = readSkillsBesidePlan(planPath, { corpus });
	expect(uncovered.findings.some((finding) => finding.code === "SKILL_ITEM_UNCOVERED")).toBe(true);
	expect(uncovered.findings.some((finding) => finding.code === "SKILL_UNCOVERED")).toBe(true);
	const doc = readSkillsJson(planPath);
	const traits = new Set(doc.sections.flatMap((section) => section.traits));
	expect([...traits].sort()).toEqual(["backend", "cli", "frontend", "installer", "python", "reproducible", "rust", "schema", "tests_table", "typescript"]);
	for (const section of doc.sections) {
		for (const chosen of section.chosen) {
			expect(POSITIVE_BOXES[chosen.skill], chosen.skill).toBeDefined();
			expect(chosen.items, chosen.skill).toHaveLength(1);
			chosen.items[0]!.covered_by = POSITIVE_BOXES[chosen.skill]!;
			chosen.items[0]!.reason = null;
		}
	}
	expect(checkPlanSkills(doc, { planText: ALL_TRAITS_PLAN, corpus })).toEqual([]);
	const dropped = structuredClone(doc);
	for (const section of dropped.sections) section.chosen = section.chosen.filter((chosen) => chosen.skill !== "shippable-cli-bar");
	expect(checkPlanSkills(dropped, { planText: ALL_TRAITS_PLAN, corpus }).some((finding) => finding.code === "SKILL_UNCOVERED" && finding.detail.includes("shippable-cli-bar"))).toBe(true);

	const negative = structuredClone(doc);
	const installer = negative.sections.flatMap((section) => section.chosen).find((chosen) => chosen.skill === "installer-workmanship")!;
	installer.items[0]!.covered_by = null;
	installer.items[0]!.reason = "No installer ships in this plan.";
	const howWeWork = negative.sections.flatMap((section) => section.chosen).find((chosen) => chosen.skill === "how-we-work")!;
	howWeWork.items[0]!.covered_by = null;
	howWeWork.items[0]!.reason = "Single-machine work; no cross-machine compare needed.";
	expect(checkPlanSkills(negative, { planText: ALL_TRAITS_PLAN, corpus })).toEqual([]);

	const neither = structuredClone(doc);
	const python = neither.sections.flatMap((section) => section.chosen).find((chosen) => chosen.skill === "python-best-practices")!;
	python.items[0]!.covered_by = null;
	python.items[0]!.reason = null;
	const neitherFindings = checkPlanSkills(neither, { planText: ALL_TRAITS_PLAN, corpus });
	expect(neitherFindings.some((finding) => finding.code === "SKILL_ITEM_UNCOVERED" && finding.detail.includes("python-best-practices"))).toBe(true);
	expect(neitherFindings.some((finding) => finding.code === "SKILL_UNCOVERED" && finding.detail.includes("python-best-practices"))).toBe(true);
}, fixtureDeadlineS(60) * 1000);

test("PLANSKILLS1-new-skill: adding a matching SKILL.md changes the section ranking through the CLI loadIndex path", async () => {
	const { skillsRoot, planPath, cacheDir } = setupCliFixture("new-skill");
	expect((await runPlanningSkillsCli(planPath, [skillsRoot], cacheDir)).code).toBe(0);
	const before = readSkillsJson(planPath);
	const beforeVerb = before.sections.find((section) => section.heading_path.includes("Verbs"))!;
	const topBefore = beforeVerb.ranked[0]?.skill ?? null;
	writeSkill(skillsRoot, "verbs-table-reporting", "Print a verbs table report of plan findings");
	expect((await runPlanningSkillsCli(planPath, [skillsRoot], cacheDir)).code).toBe(0);
	const after = readSkillsJson(planPath);
	const afterVerb = after.sections.find((section) => section.heading_path.includes("Verbs"))!;
	const topAfter = afterVerb.ranked[0]?.skill ?? null;
	expect(after.corpus_fingerprint).not.toBe(before.corpus_fingerprint);
	expect(topBefore).not.toBe("verbs-table-reporting");
	expect(topAfter).not.toBe(topBefore);
	expect(afterVerb.ranked.some((row) => row.skill === "verbs-table-reporting")).toBe(true);
});

test("traits and the splitter are deterministic and ordered", () => {
	const sections = splitPlanSections(CLI_PLAN);
	expect(sections.map((section) => section.heading_path)).toEqual([
		"PLAN — a new command / Stage: Implementation",
		"PLAN — a new command / What it is",
		"PLAN — a new command / Verbs",
		"PLAN — a new command / Tests",
		"PLAN — a new command / Requirements",
		"PLAN — a new command / 30. Acceptance boxes",
		"PLAN — a new command / 31. Cross-section rows",
		"PLAN — a new command / End state",
		"PLAN — a new command / Work items",
		"PLAN — a new command / Hypothesis: The new report finds more plan gaps",
		"PLAN — a new command / Milestone: Report pilot",
		"PLAN — a new command / Risky change: Default to the new report",
		"PLAN — a new command / Station pre-mortem",
	]);
	const traits = planTraits(sections);
	expect(traits).toContain("cli");
	expect(traits).toContain("tests_table");
	expect(planTraits(splitPlanSections(CLI_PLAN))).toEqual(traits);
});

test("PLANSKILLS1-validation: stale, extra/missing section, unknown skill, both-set, empty-id, empty plan and malformed JSON are refused", async () => {
	const { skillsRoot, planPath, cacheDir } = setupCliFixture("validation");
	expect((await runPlanningSkillsCli(planPath, [skillsRoot], cacheDir)).code).toBe(0);
	const corpus = readSkillCorpus([skillsRoot]);
	const base = readSkillsJson(planPath);
	coverEveryItem(base, () => ({ covered_by: "§30 row 30a" }));
	expect(checkPlanSkills(base, { planText: CLI_PLAN, corpus })).toEqual([]);

	const stale = checkPlanSkills(base, { planText: CLI_PLAN + "\n## Later\n\nExtra section.\n", corpus });
	expect(stale.some((finding) => finding.code === "SKILL_UNCOVERED" && /plan_sha256|stale/i.test(finding.detail))).toBe(true);
	expect(stale.some((finding) => finding.code === "SKILL_UNCOVERED" && /section/i.test(finding.detail))).toBe(true);

	const extra = structuredClone(base);
	extra.sections.push({ ...structuredClone(extra.sections[0]!), section_id: "s999" });
	expect(checkPlanSkills(extra, { planText: CLI_PLAN, corpus }).some((finding) => finding.code === "SKILL_UNCOVERED" && /section/i.test(finding.detail))).toBe(true);
	const missing = structuredClone(base);
	missing.sections = missing.sections.slice(0, -1);
	expect(checkPlanSkills(missing, { planText: CLI_PLAN, corpus }).some((finding) => finding.code === "SKILL_UNCOVERED" && /section/i.test(finding.detail))).toBe(true);

	const unknown = structuredClone(base);
	unknown.sections[0]!.chosen.push({ skill: "ghost-skill", items: [{ item: "x", covered_by: "§30 row 30a", reason: null }] });
	expect(checkPlanSkills(unknown, { planText: CLI_PLAN, corpus }).some((finding) => finding.code === "SKILL_ITEM_UNCOVERED" && /not in the installed skill corpus/i.test(finding.detail))).toBe(true);

	const both = structuredClone(base);
	both.sections[0]!.chosen[0]!.items[0] = { ...both.sections[0]!.chosen[0]!.items[0]!, covered_by: "§30 row 30a", reason: "also a reason" };
	expect(checkPlanSkills(both, { planText: CLI_PLAN, corpus }).some((finding) => finding.code === "SKILL_ITEM_UNCOVERED" && /both/i.test(finding.detail))).toBe(true);

	const emptyId = structuredClone(base);
	emptyId.sections[0]!.chosen[0]!.items[0] = { ...emptyId.sections[0]!.chosen[0]!.items[0]!, covered_by: "", reason: null };
	expect(checkPlanSkills(emptyId, { planText: CLI_PLAN, corpus }).some((finding) => finding.code === "SKILL_ITEM_UNCOVERED" && /empty|neither/i.test(finding.detail))).toBe(true);

	const emptyDoc = checkPlanSkills({ ...structuredClone(base), sections: [] }, { planText: "   \n", corpus });
	expect(emptyDoc.some((finding) => finding.code === "SKILL_UNCOVERED")).toBe(true);
	expect(checkPlanSkills({ sections: null } as unknown as PlanSkillsDoc)).not.toEqual([]);
	expect(() => checkPlanSkills({ sections: [null] } as unknown as PlanSkillsDoc)).not.toThrow();
	expect(checkPlanSkills({ sections: [null] } as unknown as PlanSkillsDoc).some((finding) => /malformed/i.test(finding.detail))).toBe(true);

	const skillsPath = join(resolve(planPath, ".."), "skills.json");
	writeFileSync(skillsPath, "{}\n");
	const malformedObject = readSkillsBesidePlan(planPath);
	expect(malformedObject.findings.some((finding) => finding.code === "SKILL_UNCOVERED" && /malformed/i.test(finding.detail))).toBe(true);
	writeFileSync(skillsPath, JSON.stringify({ kind: "planning-skills", plan: planPath, plan_sha256: "x", corpus_fingerprint: "y", sections: null }) + "\n");
	const malformedSections = readSkillsBesidePlan(planPath);
	expect(malformedSections.findings.some((finding) => finding.code === "SKILL_UNCOVERED" && /malformed/i.test(finding.detail))).toBe(true);
	expect(loadPlanSkills(skillsPath).error).not.toBeNull();
	expect(validatePlanSkillsDoc({}).error).not.toBeNull();
	const malformedScore = withCacheEnv(cacheDir, () => scorePlanningSnapshot(passingSnapshotFor(resolve(planPath, ".."), "PLAN_cli.md", CLI_PLAN), tuning));
	expect(malformedScore.metrics.plan_skills?.status).toBe("FAIL");
	expect(malformedScore.status).toBe("FAIL");
});

test("PLANSKILLS1-score-aggregation: a mission whose only failing metric is plan_skills yields overall FAIL", async () => {
	const { dir, skillsRoot, planPath, cacheDir } = setupCliFixture("aggregation");
	expect((await runPlanningSkillsCli(planPath, [skillsRoot], cacheDir)).code).toBe(0);
	const score = withCacheEnv(cacheDir, () => scorePlanningSnapshot(passingSnapshotFor(dir, "PLAN_cli.md", CLI_PLAN), tuning));
	for (const [name, metric] of Object.entries(score.metrics)) {
		if (name !== "plan_skills") expect(metric.status, name).toBe("PASS");
	}
	expect(score.metrics.plan_skills?.status).toBe("FAIL");
	expect(score.status).toBe("FAIL");
	const fleet = scorePlanningFleet([score], tuning);
	expect(fleet.metrics.plan_skills?.status).toBe("FAIL");
	expect(fleet.status).toBe("FAIL");
});

test("PLANSKILLS1-faildark: an unreadable plan text reports plan_skills UNKNOWN instead of dropping the metric", () => {
	const { dir } = setupCliFixture("faildark");
	// A plan over MAX_RECEIPT_BYTES reads as null. The metric must still be reported: dropping it removes
	// its weight, so a plan with no skills.json could score overall PASS.
	const snapshot = { ...passingSnapshotFor(dir, "PLAN_cli.md", CLI_PLAN), planText: null };
	const score = scorePlanningSnapshot(snapshot, tuning);
	expect(score.metrics.plan_skills).toBeDefined();
	expect(score.metrics.plan_skills?.status).toBe("UNKNOWN");
	expect(score.status).not.toBe("PASS");
});

test("PLANSKILLS1-corpus-paths: unknown chosen skill and stale corpus fingerprint fail score, fleet and convert dry-run", async () => {
	const { dir, skillsRoot, planPath, cacheDir } = setupCliFixture("corpus-paths");
	const planText = CLI_PLAN;
	expect((await runPlanningSkillsCli(planPath, [skillsRoot], cacheDir)).code).toBe(0);
	const covered = readSkillsJson(planPath);
	coverEveryItem(covered, (_skill, _item, index) => ({ covered_by: `§30 row ${["30a", "30b", "30c"][index % 3]!}` }));
	writeSkillsJson(planPath, covered);
	const baseline = withCacheEnv(cacheDir, () => scorePlanningSnapshot(passingSnapshotFor(dir, "PLAN_cli.md", planText), tuning));
	expect(baseline.metrics.plan_skills?.status).toBe("PASS");

	const unknown = structuredClone(covered);
	unknown.sections[0]!.chosen.push({ skill: "ghost-skill", items: [{ item: "x", covered_by: "§30 row 30a", reason: null }] });
	writeSkillsJson(planPath, unknown);
	const unknownScore = withCacheEnv(cacheDir, () => scorePlanningSnapshot(passingSnapshotFor(dir, "PLAN_cli.md", planText), tuning));
	expect(unknownScore.metrics.plan_skills?.status).toBe("FAIL");
	expect(unknownScore.status).toBe("FAIL");
	const unknownEvidence = unknownScore.metrics.plan_skills?.evidence as { findings?: PlanSkillFinding[] } | undefined;
	expect((unknownEvidence?.findings ?? []).some((finding) => finding.code === "SKILL_ITEM_UNCOVERED" && /not in the installed skill corpus/i.test(finding.detail))).toBe(true);
	expect(scorePlanningFleet([unknownScore], tuning).status).toBe("FAIL");
	const convertUnknown = withCacheEnv(cacheDir, () => runConvertWithStationLedger(planPath, join(dir, "db-unknown")));
	expect(convertUnknown.code).toBe(0);
	const unknownData = convertUnknown.data as { overall?: string; planning_skills?: PlanSkillFinding[]; text?: string };
	expect(unknownData.overall).toBe("CLEAN");
	expect((unknownData.planning_skills ?? []).some((finding) => finding.code === "SKILL_ITEM_UNCOVERED" && /not in the installed skill corpus/i.test(finding.detail))).toBe(true);
	expect(String(unknownData.text)).toContain("Planning skills (skills.json beside the plan):");

	writeSkillsJson(planPath, covered);
	const staleScore = withCacheEnv(cacheDir, () => {
		const cachePath = defaultCachePath(process.env, launchProfile(process.env, process.argv));
		const cache = JSON.parse(readFileSync(cachePath, "utf8")) as { entries: Array<Record<string, unknown>> };
		cache.entries.push({ ...cache.entries[0], name: "new-corpus-skill", description: "a new skill installed after skills.json was generated" });
		writeFileSync(cachePath, JSON.stringify(cache));
		return scorePlanningSnapshot(passingSnapshotFor(dir, "PLAN_cli.md", planText), tuning);
	});
	expect(staleScore.metrics.plan_skills?.status).toBe("FAIL");
	expect(staleScore.status).toBe("FAIL");
	const staleEvidence = staleScore.metrics.plan_skills?.evidence as { findings?: PlanSkillFinding[] } | undefined;
	expect((staleEvidence?.findings ?? []).some((finding) => finding.code === "SKILL_UNCOVERED" && /corpus_fingerprint/i.test(finding.detail))).toBe(true);
	expect(scorePlanningFleet([staleScore], tuning).status).toBe("FAIL");
	const convertStale = withCacheEnv(cacheDir, () => runConvertWithStationLedger(planPath, join(dir, "db-stale")));
	expect(convertStale.code).toBe(0);
	const staleData = convertStale.data as { overall?: string; planning_skills?: PlanSkillFinding[]; text?: string };
	expect(staleData.overall).toBe("CLEAN");
	expect((staleData.planning_skills ?? []).some((finding) => finding.code === "SKILL_UNCOVERED" && /corpus_fingerprint/i.test(finding.detail))).toBe(true);
	expect(String(staleData.text)).toContain("SKILL_UNCOVERED");
}, fixtureDeadlineS(120) * 1000);

test("PLANSKILLS1-real-corpus: normalized cache entries, differing dir names and hidden skills do not report stale", async () => {
	const dir = scratchDir("real-corpus");
	const skillsRoot = join(dir, "skills");
	mkdirSync(skillsRoot, { recursive: true });
	writeFamilyCorpus(skillsRoot);
	mkdirSync(join(skillsRoot, "dir-diff"), { recursive: true });
	writeFileSync(join(skillsRoot, "dir-diff", "SKILL.md"),
		"---\nname: agents/jeff-planning-enhanced\ndescription: |\n  Multi line widget report description\n  with trailing newline behavior\nmetadata:\n  author: ZestStream.ai\n---\n");
	writeSkill(skillsRoot, "hidden-only", "hidden widget report", "hide: true\n");
	const planText = CLI_PLAN + "\n## Entry names\n\nThe widget report uses directory-vs-entry names.\n";
	const planPath = join(dir, "PLAN_real.md");
	writeFileSync(planPath, planText);
	const cacheDir = join(dir, "cache");
	expect((await runPlanningSkillsCli(planPath, [skillsRoot], cacheDir)).code).toBe(0);
	const doc = readSkillsJson(planPath);
	const chosenNames = doc.sections.flatMap((section) => section.chosen.map((chosen) => chosen.skill));
	expect(chosenNames).toContain("agents/jeff-planning-enhanced");
	expect(chosenNames).not.toContain("dir-diff");
	expect(chosenNames).not.toContain("hidden-only");
	coverEveryItem(doc, (_skill, _item, index) => ({ covered_by: `§30 row ${["30a", "30b", "30c"][index % 3]!}` }));
	writeSkillsJson(planPath, doc);
	withCacheEnv(cacheDir, () => {
		expect(readSkillsBesidePlan(planPath).findings).toEqual([]);
		const score = scorePlanningSnapshot(passingSnapshotFor(dir, "PLAN_real.md", planText), tuning);
		expect(score.metrics.plan_skills?.status).toBe("PASS");
		expect(score.status).toBe("PASS");
	});
}, fixtureDeadlineS(60) * 1000);

test("PLANSKILLS1-no-cache: absent skill cache fails closed on score, fleet and convert dry-run", async () => {
	const { planPath, skillsRoot, cacheDir } = setupCliFixture("no-cache-source");
	const planText = CLI_PLAN;
	writeFileSync(planPath, planText);
	expect((await runPlanningSkillsCli(planPath, [skillsRoot], cacheDir)).code).toBe(0);
	const doc = readSkillsJson(planPath);
	coverEveryItem(doc, (_skill, _item, index) => ({ covered_by: `§30 row ${["30a", "30b", "30c"][index % 3]!}` }));
	const nocacheDir = scratchDir("no-cache-target");
	const ncPlan = join(nocacheDir, "PLAN_nc.md");
	writeFileSync(ncPlan, planText);
	writeSkillsJson(ncPlan, doc);
	const emptyCache = join(nocacheDir, "missing-cache");
	const validScore = withNoCacheEnv(emptyCache, () => scorePlanningSnapshot(passingSnapshotFor(nocacheDir, "PLAN_nc.md", planText), tuning));
	expect(validScore.metrics.plan_skills?.status).toBe("FAIL");
	expect(validScore.status).toBe("FAIL");
	const validEvidence = validScore.metrics.plan_skills?.evidence as { findings?: PlanSkillFinding[] } | undefined;
	expect((validEvidence?.findings ?? []).some((finding) => finding.code === "SKILL_UNCOVERED" && /cannot verify the installed corpus|skill cache unavailable/i.test(finding.detail))).toBe(true);

	const ghost = structuredClone(doc);
	ghost.sections[0]!.chosen.push({ skill: "ghost-skill", items: [{ item: "x", covered_by: "§30 row 30a", reason: null }] });
	writeSkillsJson(ncPlan, ghost);
	const ghostScore = withNoCacheEnv(emptyCache, () => scorePlanningSnapshot(passingSnapshotFor(nocacheDir, "PLAN_nc.md", planText), tuning));
	expect(ghostScore.metrics.plan_skills?.status).toBe("FAIL");
	expect(ghostScore.status).toBe("FAIL");
	const ghostEvidence = ghostScore.metrics.plan_skills?.evidence as { findings?: PlanSkillFinding[] } | undefined;
	expect((ghostEvidence?.findings ?? []).some((finding) => finding.code === "SKILL_UNCOVERED" && /cannot verify the installed corpus|skill cache unavailable/i.test(finding.detail))).toBe(true);
	expect(scorePlanningFleet([ghostScore], tuning).status).toBe("FAIL");

	const convert = withNoCacheEnv(emptyCache, () => runConvertWithStationLedger(ncPlan, join(nocacheDir, "db")));
	expect(convert.code).toBe(0);
	const data = convert.data as { overall?: string; planning_skills?: PlanSkillFinding[]; text?: string };
	expect(data.overall).toBe("CLEAN");
	expect((data.planning_skills ?? []).some((finding) => finding.code === "SKILL_UNCOVERED" && /cannot verify the installed corpus|skill cache unavailable/i.test(finding.detail))).toBe(true);
	expect(String(data.text)).toContain("cannot verify the installed corpus");
}, fixtureDeadlineS(120) * 1000);

test("PLANSKILLS1-build-stage: plan_skills is NOT_APPLICABLE in build stage", () => {
	const { dir } = setupCliFixture("build-stage");
	const result = withCacheEnv(join(dir, "cache"), () => scorePlanningSnapshot({ ...passingSnapshotFor(dir, "PLAN_cli.md", CLI_PLAN), stage: "build" }, tuning));
	expect(result.metrics.plan_skills?.status).toBe("NOT_APPLICABLE");
});

test("PLANSKILLS1-meta: nested metadata author/source and author:null are written into skills.json", async () => {
	const dir = scratchDir("meta");
	const skillsRoot = join(dir, "meta-skills");
	mkdirSync(skillsRoot, { recursive: true });
	writeSkill(skillsRoot, "nested-meta-skill", "nested metadata author jsm source widget verbs table report",
		"metadata:\n  author: ZestStream.ai\n  source: jsm:zeststream\n");
	writeSkill(skillsRoot, "null-author-skill", "null author widget report skill", "author: null\nsource: null\n");
	const planPath = join(dir, "PLAN_meta.md");
	writeFileSync(planPath, '```json\n{"schema": "omp.runtime-contract.v1", "required_language": "rust", "reason": "planning-skills fixture: memory-safe default", "async_required": false, "required_runtime": "none", "unsafe_policy": "forbid-unsafe", "owner_waiver_ref": null, "allowed_other_languages": []}\n```\n\n' + `# PLAN — metadata\n\n## Nested metadata skill\n\nUse nested-meta-skill widget verbs table report.\n\n## Null author skill\n\nUse null-author-skill widget report.\n`);
	const cli = await runPlanningSkillsCli(planPath, [skillsRoot], join(dir, "cache"));
	expect(cli.code).toBe(0);
	const doc = readSkillsJson(planPath);
	const chosen = doc.sections.flatMap((section) => section.chosen);
	const nested = chosen.find((entry) => entry.skill === "nested-meta-skill");
	expect(nested?.author).toBe("ZestStream.ai");
	expect(nested?.source).toBe("jsm:zeststream");
	const nullAuthor = chosen.find((entry) => entry.skill === "null-author-skill");
	expect(nullAuthor).toBeDefined();
	expect(nullAuthor?.author).toBeUndefined();
	expect(nullAuthor?.source).toBe("root:meta-skills");
});

test("PLANSKILLS1-convert: dry-run reports SKILL_UNCOVERED in planning_skills and text without changing overall or exit", () => {
	const dir = scratchDir("convert");
	const planPath = join(dir, "plan.md");
	const plan = readFileSync(join(repoRoot, "tests/fixtures/planning-convert/valid.md"), "utf8");
	writeFileSync(planPath, plan + "\n" + stationPreMortem("root-task", "child-bug"));
	const result = withCacheEnv(join(dir, "cache"), () => runConvertWithStationLedger(planPath, join(dir, "db")));
	expect(result.code).toBe(0);
	expect(result.data).toMatchObject({ planning_stations: { status: "PASS", sampled_attempts: 1 } });
	const data = result.data as { overall?: string; planning_skills?: PlanSkillFinding[]; text?: string };
	expect(data.overall).toBe("CLEAN");
	expect((data.planning_skills ?? []).some((finding) => finding.code === "SKILL_UNCOVERED")).toBe(true);
	expect(String(data.text)).toContain("Planning skills (skills.json beside the plan):");
	expect(String(data.text)).toContain("SKILL_UNCOVERED");
}, fixtureDeadlineS(120) * 1000);

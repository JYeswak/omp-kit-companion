import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import type { ParsedCommand } from "../../src/cli.ts";
import { renderOutput } from "../../src/output.ts";
import { planningSkillsCommand } from "../../src/planning-skills-cli.ts";
import { validatePlanSkillsDoc, type PlanSkillsDoc } from "../../src/planning-skills.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });

const PLAN = `# PLAN — output separation fixture

## What it is

A small CLI that reads a plan file and prints a report.

## Verbs

| verb | what it does |
| --- | --- |
| \`tool check --plan PATH\` | read the plan, print findings |
`;

function setupOutputFixture(label: string) {
	const dir = ownedTmp("planning-skills-output-" + label, { root: scratchRoot }).path;
	const skillsRoot = join(dir, "skills");
	for (const [name, description] of [
		["canonical-cli-scoping", "CLI argv flags scope and output contract"],
		["shippable-cli-bar", "shippable CLI checklist install one-command help json bar"],
	] as const) {
		const skillDir = join(skillsRoot, name);
		mkdirSync(skillDir, { recursive: true });
		writeFileSync(join(skillDir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`);
	}
	const planPath = join(dir, "PLAN.md");
	writeFileSync(planPath, PLAN);
	return { dir, skillsRoot, planPath, cacheDir: join(dir, "cache") };
}

async function runSkills(planPath: string, skillsRoot: string, cacheDir: string, extraFlags: ReadonlyArray<string | readonly [string, string]> = [], json = true) {
	const previousCache = process.env.XDG_CACHE_HOME;
	const previousHomes = process.env.OMP_KIT_SKILL_HOMES;
	process.env.XDG_CACHE_HOME = cacheDir;
	delete process.env.OMP_KIT_SKILL_HOMES;
	try {
		const flags = new Map<string, string | true>([["--plan", planPath], ["--root", skillsRoot]]);
		for (const entry of extraFlags) flags.set(typeof entry === "string" ? entry : entry[0], typeof entry === "string" ? true : entry[1]);
		if (json) flags.set("--json", true);
		return await planningSkillsCommand({ command: { name: "skills" } as ParsedCommand["command"], flags, json, robot: false } as ParsedCommand);
	} finally {
		if (previousCache === undefined) delete process.env.XDG_CACHE_HOME;
		else process.env.XDG_CACHE_HOME = previousCache;
		if (previousHomes === undefined) delete process.env.OMP_KIT_SKILL_HOMES;
		else process.env.OMP_KIT_SKILL_HOMES = previousHomes;
	}
}

function skillsPath(planPath: string): string {
	return join(resolve(planPath, ".."), "skills.json");
}

test("planning skills output keeps the file artifact and the stdout document mutually exclusive", async () => {
	const { planPath, skillsRoot, cacheDir } = setupOutputFixture("split");

	// Default: writes skills.json beside the plan and reports without the document.
	const filed = await runSkills(planPath, skillsRoot, cacheDir);
	expect(filed.code).toBe(0);
	const filedRaw = readFileSync(skillsPath(planPath), "utf8");
	const filedDoc = JSON.parse(filedRaw) as PlanSkillsDoc;
	expect(validatePlanSkillsDoc(filedDoc).doc).not.toBeNull();
	const filedStdout = renderOutput(filed, { toolVersion: "test", schemaVersion: "1", json: true }).stdout;
	expect(JSON.parse(filedStdout).data.sections).toBe(filedDoc.sections.length);
	expect(filedStdout).not.toContain("plan_sha256");
	const filedText = renderOutput(filed, { toolVersion: "test", schemaVersion: "1", json: false }).stdout;
	expect(filedText).toContain(skillsPath(planPath));
	expect(filedText).not.toContain("plan_sha256");

	// --stdout: emits the document and leaves even an existing valid skills.json untouched.
	const before = readFileSync(skillsPath(planPath), "utf8");
	const shown = await runSkills(planPath, skillsRoot, cacheDir, ["--stdout"]);
	expect(shown.code).toBe(0);
	expect(shown.rawJson).toBe(true);
	expect(readFileSync(skillsPath(planPath), "utf8")).toBe(before);
	const shownDoc = JSON.parse(renderOutput(shown, { toolVersion: "test", schemaVersion: "1", json: true }).stdout) as PlanSkillsDoc;
	expect(shownDoc.kind).toBe("planning-skills");
	expect(Array.isArray(shownDoc.sections)).toBe(true);
	expect(typeof shownDoc.plan_sha256).toBe("string");
	expect(validatePlanSkillsDoc(shownDoc).doc).not.toBeNull();
	const shownText = renderOutput(shown, { toolVersion: "test", schemaVersion: "1", json: false }).stdout;
	expect((JSON.parse(shownText) as PlanSkillsDoc).plan_sha256).toBe(shownDoc.plan_sha256);
	expect(readFileSync(skillsPath(planPath), "utf8")).toBe(before);
}, fixtureDeadlineS(60) * 1000);

import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type * as KickoffModule from "../../src/planning-kickoff.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const scratch = ownedTmp("planning-kickoff-test", { root: scratchRoot }).path;
const templatePath = join(repoRoot, "skills/jeff-planning-enhanced/references/KICKOFF_template.md");

// Runtime-selected on purpose: the planted-parent box points KICKOFF_MODULE at the parent commit's copy.
async function kickoff(): Promise<typeof KickoffModule> {
	const module = await import(process.env.KICKOFF_MODULE ?? "../../src/planning-kickoff.ts").catch(() => null);
	expect(module, "planning-kickoff module must load").not.toBeNull();
	return module as typeof KickoffModule;
}

const filled = `# Kickoff — Ledger

## What it is
A small tool that reconciles our two invoice exports.

## Who uses it
Dana in accounts payable, every Friday.

## End state
Dana's Friday reconciliation takes minutes and shows only real mismatches.

## Constraints
Runs offline; no new vendor.
`;

function write(label: string, text: string): string {
	const path = join(scratch, `${label}.md`);
	writeFileSync(path, text);
	return path;
}

function statuses(report: { sections: { name: string; status: string }[] }): Record<string, string> {
	return Object.fromEntries(report.sections.map((section) => [section.name, section.status]));
}

test("a filled kickoff passes with all four sections present", async () => {
	const { checkKickoff } = await kickoff();
	const report = checkKickoff(filled);
	expect(report.overall).toBe("PASS");
	expect(statuses(report)).toEqual({ "What it is": "PRESENT", "Who uses it": "PRESENT", "End state": "PRESENT", "Constraints": "PRESENT" });
});

test("each required section is reported missing by name when its heading is absent", async () => {
	const { checkKickoff } = await kickoff();
	for (const [name, heading] of [["What it is", "## What it is"], ["Who uses it", "## Who uses it"], ["End state", "## End state"], ["Constraints", "## Constraints"]] as const) {
		const report = checkKickoff(filled.replace(`${heading}\n`, ""));
		expect(report.overall, name).toBe("FAIL");
		expect(statuses(report)[name], name).toBe("MISSING");
		expect(report.sections.filter((section) => section.status !== "PRESENT").map((section) => section.name), name).toEqual([name]);
	}
});

test("empty bodies fail by name; comments and bare placeholders are not content", async () => {
	const { checkKickoff } = await kickoff();
	const report = checkKickoff(`# Kickoff

## What it is
<!-- 2-5 sentences
spanning two lines -->

## Who uses it
…

## End state

## Constraints
<!-- Write "none" only if that is true. -->
`);
	expect(report.overall).toBe("FAIL");
	expect(statuses(report)).toEqual({ "What it is": "EMPTY", "Who uses it": "EMPTY", "End state": "EMPTY", "Constraints": "EMPTY" });
	expect(report.sections.find((section) => section.name === "End state")?.line).toBe(10);
});

test("extra headings, heading levels, trailing words and subsections are tolerated", async () => {
	const { checkKickoff } = await kickoff();
	const report = checkKickoff(`# Anything
## Background
Why we are here.
### Who uses it, and their workflows
#### Dana
Reconciles on Fridays.
## END STATE (definition of success)
Matches by Friday noon.
## Constraints and non-goals
Offline.
## What it is
Reconciler.
## Open questions
`);
	expect(report.overall).toBe("PASS");
});

test("a section whose only text is a deeper subsection has content; a same-level neighbour does not lend any", async () => {
	const { checkKickoff } = await kickoff();
	expect(statuses(checkKickoff("## What it is\n### Detail\nText\n## Who uses it\n## End state\nx\n## Constraints\ny\n"))).toMatchObject({ "What it is": "PRESENT", "Who uses it": "EMPTY" });
});

test("headings inside fenced code or comments do not count", async () => {
	const { checkKickoff } = await kickoff();
	const report = checkKickoff(`## What it is
Reconciler.
\`\`\`md
## Who uses it
Dana
\`\`\`
<!--
## End state
text
-->
## Constraints
Offline.
`);
	expect(statuses(report)).toEqual({ "What it is": "PRESENT", "Who uses it": "MISSING", "End state": "MISSING", "Constraints": "PRESENT" });
});

test("the shipped template is the checker's contract: unfilled it fails every section, filled it passes", async () => {
	const { checkKickoff } = await kickoff();
	const template = readFileSync(templatePath, "utf8");
	expect(statuses(checkKickoff(template))).toEqual({ "What it is": "EMPTY", "Who uses it": "EMPTY", "End state": "EMPTY", "Constraints": "EMPTY" });
	expect(checkKickoff(template.replace(/<!--[\s\S]*?-->/g, "Real text.")).overall).toBe("PASS");
});

test("runPlanningKickoff exits 0 on a filled file and 1 naming the missing section in the error and the JSON", async () => {
	const { runPlanningKickoff } = await kickoff();
	const ok = runPlanningKickoff({ file: write("ok", filled), cwd: scratch });
	expect(ok.code).toBe(0);
	expect(ok.errors ?? []).toEqual([]);
	const missing = runPlanningKickoff({ file: write("missing", filled.replace("## Who uses it\n", "")), cwd: scratch });
	expect(missing.code).toBe(1);
	expect(missing.errors?.map((error) => error.message)).toEqual(['Kickoff section "Who uses it" is missing']);
	const empty = runPlanningKickoff({ file: write("empty", readFileSync(templatePath, "utf8")), cwd: scratch });
	expect(empty.code).toBe(1);
	expect((empty.errors ?? []).map((error) => error.code)).toEqual(Array(4).fill("KICKOFF_SECTION_EMPTY"));
});

test("an unreadable file is a usage refusal, not a verdict", async () => {
	const { runPlanningKickoff } = await kickoff();
	const result = runPlanningKickoff({ file: "no-such-kickoff.md", cwd: scratch });
	expect(result.code).toBe(2);
	expect(result.errors?.[0]?.code).toBe("KICKOFF_FILE_UNREADABLE");
});

test("the registered verb planning kickoff check --file F --json passes a filled file and fails a copy missing Who uses it", () => {
	const run = (file: string) => {
		const result = runFixture([process.execPath, join(repoRoot, "src/cli.ts"), "planning", "kickoff", "check", "--file", file, "--json"], {
			cwd: scratch, env: { ...process.env, HOME: scratch }, floor_s: 60,
		});
		return { rc: result.rc, out: new TextDecoder().decode(result.stdout) };
	};
	const pass = run(write("cli-ok", filled));
	expect(pass.rc).toBe(0);
	expect(JSON.parse(pass.out).data.overall).toBe("PASS");
	const fail = run(write("cli-missing", filled.replace("## Who uses it\n", "")));
	expect(fail.rc).toBe(1);
	const envelope = JSON.parse(fail.out);
	expect(envelope.ok).toBe(false);
	expect(envelope.errors[0].message).toContain("Who uses it");
	expect(envelope.data.sections.find((section: { name: string }) => section.name === "Who uses it").status).toBe("MISSING");
}, fixtureDeadlineS(60) * 1000 * 2);

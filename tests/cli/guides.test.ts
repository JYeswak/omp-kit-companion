import { afterAll, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { runSync } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

const REPO_ROOT = resolve(import.meta.dir, "../..");
// The planted box points this at the parent's copy (or an absent path when the
// checker is new), so a test that only passes with the shipped script fails there.
const CHECKER = resolve(process.env.GUIDE_CHECK ?? join(REPO_ROOT, "scripts/check-guides.sh"));
const GUIDE_NAMES = ["install", "find-work", "plan", "land", "release"] as const;
const decoder = new TextDecoder();

function runChecker(args: string[], cwd = REPO_ROOT) {
	const result = runSync(["sh", CHECKER, ...args], {
		cwd,
		env: { ...process.env, OMP_KIT_BUN: process.execPath },
		deadline_s: fixtureDeadlineS(120),
	});
	return {
		rc: result.rc ?? 1,
		stdout: decoder.decode(result.stdout),
		stderr: decoder.decode(result.stderr),
	};
}

function guideFixture(name: string, body: string): string {
	const dir = ownedTmp("guides-check").path;
	writeFileSync(join(dir, name), body);
	return dir;
}

test("every shipped walkthrough guide passes the step checker", () => {
	for (const name of GUIDE_NAMES) {
		expect(existsSync(join(REPO_ROOT, "docs/guides", `${name}.md`)), `missing docs/guides/${name}.md`).toBe(true);
	}
	const result = runChecker([]);
	expect(result.rc, result.stderr).toBe(0);
	expect(result.stderr).toBe("");
	expect(result.stdout.trim()).toMatch(/^guides: 5 files, [1-9]\d* steps, [1-9]\d* fenced blocks, 0 findings$/);
});

test("a kit step with a verb absent from --help is a finding", () => {
	const dir = guideFixture("bad-verb.md", "# Bad verb\n\n```sh\nomp-kit frobnicate --now\n```\n");
	const result = runChecker(["--guides", dir]);
	expect(result.rc).toBe(1);
	expect(result.stderr).toContain("bad-verb.md");
	expect(result.stderr).toContain("frobnicate");
	expect(result.stderr).toContain("not a verb in omp-kit --help");
});

test("a fenced step that does not parse is a finding", () => {
	const dir = guideFixture("bad-syntax.md", "# Bad syntax\n\n```sh\nomp-kit status --json &&\n```\n");
	const result = runChecker(["--guides", dir]);
	expect(result.rc).toBe(1);
	expect(result.stderr).toContain("bad-syntax.md");
	expect(result.stderr).toContain("does not parse under sh");
});

test("a guide with no runnable step is a finding", () => {
	const dir = guideFixture("prose-only.md", "# Prose only\n\nThis guide shows nothing to run.\n");
	const result = runChecker(["--guides", dir]);
	expect(result.rc).toBe(1);
	expect(result.stderr).toContain("prose-only.md");
	expect(result.stderr).toContain("no fenced sh/bash step");
});

test("a clean fixture guide passes, so the findings above are the defect", () => {
	const dir = guideFixture(
		"clean.md",
		"# Clean\n\n```sh\nexport PATH=\"$HOME/.local/opt/omp-kit/bin:$PATH\"\nomp-kit status\nomp-kit planning score --repo .\n```\n",
	);
	const result = runChecker(["--guides", dir]);
	expect(result.rc, result.stderr).toBe(0);
	expect(result.stderr).toBe("");
	expect(result.stdout.trim()).toBe("guides: 1 files, 3 steps, 1 fenced blocks, 0 findings");
});

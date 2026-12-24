import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { runPlanningScore } from "../../src/planning-score.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const scratch = ownedTmp("planning-score-fresh-test", { root: scratchRoot }).path;
const childEnv = { ...process.env, TMPDIR: scratch, TMP: scratch, TEMP: scratch };

function makeRepo(label: string): { repo: string; home: string } {
	const repo = join(scratch, label);
	const home = join(scratch, label + "-home");
	mkdirSync(repo, { recursive: true });
	mkdirSync(home, { recursive: true });
	const git = (args: string[]) => {
		const result = runSync(["git", ...args], { cwd: repo, env: childEnv, deadline_s: fixtureDeadlineS(60) });
		expect(result.rc, Buffer.from(result.stderr).toString()).toBe(0);
	};
	git(["init", "--quiet"]);
	git(["config", "user.name", "Fresh Fixture"]);
	git(["config", "user.email", "fresh-fixture@example.invalid"]);
	git(["commit", "--quiet", "--allow-empty", "-m", "init [test]"]);
	return { repo, home };
}

test("planning score fresh repo reports no plan yet with next step at rc 0", () => {
	const { repo, home } = makeRepo("fresh-repo");
	const result = runPlanningScore({ kitRoot: repoRoot, repoPath: repo, home });
	expect(result.code).toBe(0);
	expect(String((result.data as Record<string, unknown>).text)).toContain("no plan yet");
	expect(String((result.data as Record<string, unknown>).text)).toContain("next step: write KICKOFF/PLAN");
});

test("planning score fresh gate keeps malformed plan fail-closed", () => {
	const { repo, home } = makeRepo("malformed-plan");
	mkdirSync(join(repo, ".omp"), { recursive: true });
	writeFileSync(join(repo, ".omp", "plan.toml"), "[plan\nthis is not = = valid toml\n");
	const result = runPlanningScore({ kitRoot: repoRoot, repoPath: repo, home });
	expect(result.code).toBe(3);
});

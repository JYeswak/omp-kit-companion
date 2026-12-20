import { expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { candidateEnv, caseCwd, installArgs, output, repo } from "./package-release-fixture.ts";

test("package-release fixture ignores inherited workspace steering", () => {
	const previousCaseCwd = process.env.OMP_KIT_CASE_CWD;
	const previousWorkspace = process.env.GITHUB_WORKSPACE;
	const hostile = join(output, "hostile-workspace");
	mkdirSync(hostile);
	try {
		process.env.OMP_KIT_CASE_CWD = hostile;
		process.env.GITHUB_WORKSPACE = hostile;
		const env = candidateEnv(join(output, "fixture-env-home"));
		expect([env.OMP_KIT_CASE_CWD, env.GITHUB_WORKSPACE]).toEqual([caseCwd, caseCwd]);
		const installed = installArgs("fixture-env-install");
		expect([installed.options.env.OMP_KIT_CASE_CWD, installed.options.env.GITHUB_WORKSPACE]).toEqual([caseCwd, caseCwd]);
	} finally {
		if (previousCaseCwd === undefined) delete process.env.OMP_KIT_CASE_CWD;
		else process.env.OMP_KIT_CASE_CWD = previousCaseCwd;
		if (previousWorkspace === undefined) delete process.env.GITHUB_WORKSPACE;
		else process.env.GITHUB_WORKSPACE = previousWorkspace;
	}
	expect(caseCwd).toBe(repo);
	expect(output.startsWith(join(repo, "var", "agent-tmp") + "/")).toBe(true);
	expect(readFileSync(join(output, ".owner"), "utf8")).toContain(`repo=${repo}\n`);
});

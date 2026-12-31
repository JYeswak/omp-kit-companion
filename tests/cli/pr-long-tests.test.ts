import { afterAll, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const root = resolve(import.meta.dir, "../..");
const script = resolve(root, process.env.PR_LONG_TIERS_SCRIPT ?? ".github/long-tier-tools.py");
const scratch = ownedTmp("pr-long-tests");
const scratchScripts = join(scratch.path, "scripts");
mkdirSync(scratchScripts, { recursive: true });
copyFileSync(script, join(scratchScripts, "long-tier-tools.py"));
copyFileSync(join(root, "scripts", "pysafe.py"), join(scratchScripts, "pysafe.py"));
afterAll(() => scratch.cleanup());
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function runPrLong(args: string[]): { rc: number; stdout: string; stderr: string } {
	// The argv keeps a literal relative script path so the pysafe ratchet can see the executed file.
	const result = runSync(
		["python3", "-I", "scripts/long-tier-tools.py", "pr-long", "--root", root,
			"--tiers", join(root, ".github/release-test-tiers.json"), ...args],
		{ cwd: scratch.path, deadline_s: fixtureDeadlineS(60) },
	);
	return { rc: result.rc ?? -1, stdout: decode(result.stdout), stderr: decode(result.stderr) };
}

function selected(...changed: string[]): string[] {
	const args = [...changed.flatMap((path) => ["--changed-file", path]), "--json"];
	const result = runPrLong(args);
	expect(result.rc, result.stderr).toBe(0);
	return JSON.parse(result.stdout) as string[];
}

const CHANGED_4F22 = [
	"README.md",
	"changelog.d/dv2n6.md",
	"scripts/bead_lint.py",
	"src/acceptance-grammar.ts",
	"src/bead-pipeline.ts",
	...Array.from({ length: 40 }, (_, index) => `tests/fixtures/ready-beads/${String(index).padStart(2, "0")}.json`),
	"tests/pipeline/harness.ts",
	"tests/pipeline/pipeline-check.test.ts",
	"tests/scripts/bead_lint_test.py",
];

test("pr-long docs-only selects no long test", () => {
	expect(selected("README.md")).toEqual([]);
});

test("pr-long 4f22e7cf replay selects its failing long test", () => {
	const picked = selected(...CHANGED_4F22);
	expect(picked).toContain("tests/cli/bead-replayable.test.ts");
	expect(picked).not.toContain("tests/cli/diagnostics.test.ts");
});

test("pr-long four landed failures map to their long tests", () => {
	expect(selected("scripts/bead_lint.py")).toContain("tests/cli/bead-replayable.test.ts");
	expect(selected("src/doctor-tool-inventory.ts")).toContain("tests/cli/diagnostics.test.ts");
	expect(selected("scripts/check-commit-gate.sh")).toContain("tests/cli/save.test.ts");
	expect(selected("scripts/release-verdict-start.py")).toContain("tests/cli/release-verdict-batch.test.ts");
});

test("pr-long ci selects only changed-subject long tests and gates the PR", () => {
	const workflow = Bun.YAML.parse(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")) as {
		jobs: Record<string, { outputs?: Record<string, string>; if?: string; needs?: string[]; steps?: { id?: string; if?: string; run?: string; env?: Record<string, string> }[] }>;
	};
	const fastLint = workflow.jobs["fast-lint"];
	expect(fastLint?.outputs?.long_tests).toContain("steps.pr-long.outputs.tests");
	const selector = fastLint?.steps?.find((step) => step.id === "pr-long");
	expect(selector?.if).toContain("pull_request");
	expect(selector?.run).toContain("long-tier-tools.py pr-long");
	expect(selector?.run).toContain("--base");
	expect(selector?.run).toContain("--head");
	const prLong = workflow.jobs["pr-long-tests"];
	expect(prLong?.if).toContain("pull_request");
	expect(prLong?.if).toContain("needs.fast-lint.outputs.long_tests != '[]'");
	expect(prLong?.needs).toContain("fast-lint");
	const prLongRun = (prLong?.steps ?? []).map((step) => step.run ?? "").join("\n");
	expect(prLongRun).toContain("test-quarantine.ts run");
	expect(prLongRun).toContain('bun test --timeout 120000 "${files[@]}"');
	const gate = workflow.jobs["cli-contracts"];
	expect(gate?.needs).toContain("pr-long-tests");
	const gateEnvs = (gate?.steps ?? []).map((step) => step.env ?? {});
	expect(gateEnvs.some((env) => env.PR_LONG_RESULT !== undefined && env.LONG_TESTS !== undefined)).toBe(true);
	const gateRun = (gate?.steps ?? []).map((step) => step.run ?? "").join("\n");
	expect(gateRun).toContain("PR long tests:");
});

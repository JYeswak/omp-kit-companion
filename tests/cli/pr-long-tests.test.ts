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

interface LongPlan {
	tests: string[];
	seconds: number;
	shards: { index: number; tests: string[]; seconds: number }[];
}

function plan(...changed: string[]): LongPlan {
	const args = [...changed.flatMap((path) => ["--changed-file", path]), "--json", "--plan"];
	const result = runPrLong(args);
	expect(result.rc, result.stderr).toBe(0);
	return JSON.parse(result.stdout) as LongPlan;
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
	expect(plan("README.md").shards).toEqual([]);
});

test("pr-long 4f22e7cf replay selects its failing long test and splits large selections", () => {
	const replay = plan(...CHANGED_4F22);
	expect(replay.tests).toContain("tests/cli/bead-replayable.test.ts");
	expect(replay.tests).not.toContain("tests/cli/diagnostics.test.ts");
	expect(replay.shards.length).toBeGreaterThanOrEqual(2);
	expect(replay.shards.length).toBeLessThanOrEqual(3);
	const covered = replay.shards.flatMap((shard) => shard.tests);
	expect(new Set(covered)).toEqual(new Set(replay.tests));
	expect(covered).toHaveLength(replay.tests.length);
	for (const shard of replay.shards) expect(shard.seconds).toBeLessThanOrEqual(Math.max(250, replay.seconds / 2));
	const small = plan("scripts/check-commit-gate.sh");
	expect(small.shards).toHaveLength(1);
	expect(small.shards[0]?.tests).toContain("tests/cli/save.test.ts");
}, fixtureDeadlineS(30) * 1000);

test("pr-long four landed failures and long-only pipeline tests map to their long tests", () => {
	const picked = selected(
		"scripts/bead_lint.py",
		"src/doctor-tool-inventory.ts",
		"scripts/check-commit-gate.sh",
		"scripts/release-verdict-start.py",
		"src/bead-pipeline.ts",
	);
	for (const target of [
		"tests/cli/bead-replayable.test.ts",
		"tests/cli/diagnostics.test.ts",
		"tests/cli/save.test.ts",
		"tests/cli/release-verdict-batch.test.ts",
		"tests/pipeline/pitfalls.test.ts",
	]) expect(picked).toContain(target);
}, fixtureDeadlineS(30) * 1000);

test("pr-long ci runs sharded selected tests after fast-lint without delaying cli-contracts", () => {
	const workflow = Bun.YAML.parse(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")) as {
		jobs: Record<string, { outputs?: Record<string, string>; if?: string; needs?: string[]; strategy?: { matrix?: { shard?: number[] } }; steps?: { id?: string; if?: string; run?: string; env?: Record<string, string> }[] }>;
	};
	const fastLint = workflow.jobs["fast-lint"];
	expect(fastLint?.outputs?.long_plan).toContain("steps.pr-long.outputs.plan");
	expect(fastLint?.outputs?.long_shard_count).toContain("steps.pr-long.outputs.shard_count");
	const selector = fastLint?.steps?.find((step) => step.id === "pr-long");
	expect(selector?.if).toContain("pull_request");
	expect(selector?.run).toContain("long-tier-tools.py pr-long");
	expect(selector?.run).toContain("--plan");
	expect(selector?.run).toContain("--base");
	expect(selector?.run).toContain("--head");
	const prLong0 = workflow.jobs["pr-long-tests-0"];
	const prLong1 = workflow.jobs["pr-long-tests-1"];
	const prLong2 = workflow.jobs["pr-long-tests-2"];
	expect(prLong0?.if).toContain("pull_request");
	expect(prLong0?.if).toContain("needs.fast-lint.outputs.long_shard_count == '1'");
	expect(prLong1?.if).toContain("needs.fast-lint.outputs.long_shard_count == '3'");
	expect(prLong2?.if).toContain("needs.fast-lint.outputs.long_shard_count == '3'");
	for (const job of [prLong0, prLong1, prLong2]) {
		expect(job?.needs).toContain("fast-lint");
		expect(job?.steps?.length).toBeGreaterThan(0);
	}
	const prLongRun = (prLong0?.steps ?? []).map((step) => step.run ?? "").join("\n");
	expect(prLongRun).toContain("LONG_PLAN");
	expect(prLongRun).toContain("LONG_SHARD");
	expect(prLongRun).toContain('plan["shards"][int(os.environ["LONG_SHARD"])]');
	expect(prLongRun).toContain("test-quarantine.ts run");
	expect(prLongRun).toContain('bun test --timeout 120000 "${files[@]}"');
	const gate = workflow.jobs["cli-contracts"];
	expect(gate?.needs).not.toContain("pr-long-tests");
	const gateEnvs = (gate?.steps ?? []).map((step) => step.env ?? {});
	expect(gateEnvs.some((env) => env.PR_LONG_RESULT !== undefined || env.LONG_TESTS !== undefined)).toBe(false);
	const gateRun = (gate?.steps ?? []).map((step) => step.run ?? "").join("\n");
	expect(gateRun).not.toContain("PR long tests:");
});

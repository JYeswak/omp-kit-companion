import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runPlanningScore } from "../../src/planning-score.ts";
import { readBatteryResult, readPlanProcessVersion, runPlanningProcessCompare } from "../../src/planning-version.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

const repoRoot = resolve(import.meta.dir, "../..");
const decoder = new TextDecoder();

function fixture(label: string): string {
	const root = ownedTmp("planning-version-" + label).path;
	mkdirSync(join(root, ".omp"), { recursive: true });
	mkdirSync(join(root, ".beads"), { recursive: true });
	writeFileSync(join(root, ".omp", "plan.toml"), "[plan]\nname = \"demo\"\npath = \"PLAN_demo.md\"\n");
	writeFileSync(join(root, ".beads", "issues.jsonl"), JSON.stringify({ id: "demo-1", title: "Demo", description: "Plan: PLAN_demo.md", acceptance_criteria: "verified", status: "open", dependencies: [] }) + "\n");
	const git = (args: string[]) => runSync(["git", ...args], { cwd: root, deadline_s: fixtureDeadlineS(30) });
	git(["init", "-q"]);
	git(["config", "user.email", "planning-version@example.invalid"]);
	git(["config", "user.name", "Planning Version Fixture"]);
	return root;
}

function commitPlan(root: string, version: string): void {
	const lines = Array.from({ length: 100 }, (_, index) => `plan line ${index}`);
	lines.push(`planning-process@${version}`);
	writeFileSync(join(root, "PLAN_demo.md"), lines.join("\n") + "\n");
	runSync(["git", "add", "-A"], { cwd: root, deadline_s: fixtureDeadlineS(30) });
	runSync(["git", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "plan fixture [test]"], { cwd: root, deadline_s: fixtureDeadlineS(30) });
}

test("PLANVERSION1-print: planning score prints process_version and refuses an unknown recorded version", () => {
	const root = fixture("print");
	const current = readPlanProcessVersion("planning-process@v1\n");
	expect(current).toMatchObject({ ok: true, version: "v1", recorded: true });
	expect(readPlanProcessVersion("planning-process@v1.2\n")).toMatchObject({ ok: false });
	expect(readPlanProcessVersion("planning-process@v1-beta\n")).toMatchObject({ ok: false });
	expect(readPlanProcessVersion("planning process: v1.2\n")).toMatchObject({ ok: false });
	expect(readPlanProcessVersion("planning process version: v1\n")).toMatchObject({ ok: true, version: "v1", recorded: true });
	commitPlan(root, "v1");
	const scored = runPlanningScore({ kitRoot: repoRoot, repoPath: root, home: root });
	expect(scored.data).toMatchObject({ process_version: "v1" });
	const recorded = runPlanningScore({ kitRoot: repoRoot, repoPath: root, home: root, record: true });
	expect(recorded.data).toMatchObject({ record: { process_version: "v1" } });
	commitPlan(root, "v99");
	const refused = runPlanningScore({ kitRoot: repoRoot, repoPath: root, home: root });
	expect(refused.code).not.toBe(0);
	expect(refused.errors?.[0]?.code).toBe("PLANNING_PROCESS_VERSION_UNKNOWN");
});

test("PLANVERSION1-regress: compare refuses a candidate that drops a planted-defect catch", () => {
	const root = fixture("regress");
	const battery = join(root, "battery");
	mkdirSync(battery, { recursive: true });
	const write = (version: string, caught: number, falseRefusals: number) => writeFileSync(join(battery, `battery-${version}.json`), JSON.stringify({
		version, process_version: `planning-process@${version}`, bar_sha256: "64eabaf7772807a10821f82169cd45aaaaa5adfa3525c7bec50f01008cf737bd",
		real_plans: 12, planted: 12, caught_planted: caught, false_refusals: falseRefusals,
		personas: ["novice", "skeptical", "confused"],
	}) + "\n");
	write("v1", 10, 1);
	write("v2", 9, 1);
	const refused = runPlanningProcessCompare({ current: "v1", candidate: "v2", kitRoot: repoRoot, batteryDir: battery });
	expect(refused.code).not.toBe(0);
	expect(refused.data).toMatchObject({ decision: "KEEP_CURRENT" });
	expect(refused.errors?.[0]?.code).toBe("PLANNING_PROCESS_REGRESSION");
	const cli = runSync([process.execPath, "src/cli.ts", "planning", "process", "compare", "--current", "v1", "--candidate", "v2", "--battery", battery, "--json"], { cwd: repoRoot, deadline_s: fixtureDeadlineS(30) });
	expect(cli.rc).toBe(1);
	expect(JSON.parse(decoder.decode(cli.stdout)).data).toMatchObject({ decision: "KEEP_CURRENT" });
	write("v2", 10, 2);
	const falseRefusal = runPlanningProcessCompare({ current: "v1", candidate: "v2", kitRoot: repoRoot, batteryDir: battery });
	expect(falseRefusal.code).not.toBe(0);
	expect(falseRefusal.data).toMatchObject({ decision: "KEEP_CURRENT" });
	write("v2", 10, 1);
	writeFileSync(join(battery, "battery-v2.json"), JSON.stringify({
		version: "v2", process_version: "planning-process@v2", bar_sha256: "64eabaf7772807a10821f82169cd45aaaaa5adfa3525c7bec50f01008cf737bd",
		real_plans: 12, planted: 100, caught_planted: 10, false_refusals: 1,
		personas: ["novice", "skeptical", "confused"],
	}) + "\n");
	const shape = runPlanningProcessCompare({ current: "v1", candidate: "v2", kitRoot: repoRoot, batteryDir: battery });
	expect(shape.errors?.[0]?.code).toBe("PLANNING_PROCESS_BATTERY_MISMATCH");
	write("v2", 10, 1);
	const accepted = runPlanningProcessCompare({ current: "v1", candidate: "v2", kitRoot: repoRoot, batteryDir: battery });
	expect(accepted.code).toBe(0);
	expect(accepted.data).toMatchObject({ decision: "KEEP_CANDIDATE" });
	const acceptedCli = runSync([process.execPath, "src/cli.ts", "planning", "process", "compare", "--current", "v1", "--candidate", "v2", "--battery", battery, "--json"], { cwd: repoRoot, deadline_s: fixtureDeadlineS(30) });
	expect(acceptedCli.rc).toBe(0);
	expect(JSON.parse(decoder.decode(acceptedCli.stdout)).data).toMatchObject({ decision: "KEEP_CANDIDATE" });
});

test("PLANVERSION1-print: v1 battery evidence is recorded as unverified until a runner exists", () => {
	const raw = JSON.parse(readFileSync(join(repoRoot, "docs", "evidence", "planversion1", "battery-v1.json"), "utf8")) as Record<string, unknown>;
	expect(raw).toMatchObject({ version: "v1", verification: "UNVERIFIED", personas: ["novice", "skeptical", "confused"] });
	expect(readBatteryResult(join(repoRoot, "docs", "evidence", "planversion1"), "v1").ok).toBe(false);
});

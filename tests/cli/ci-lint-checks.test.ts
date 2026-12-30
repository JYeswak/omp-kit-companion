import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The finished default-pack-neutral and negative-evidence checks must run on the
// core CI shards, so a leaked fleet protocol rule or an invalid negative-evidence
// row turns main red instead of passing unreferenced.
const REPO_ROOT = join(import.meta.dir, "..", "..");
const WORKFLOW_FILE = process.env.CI_WORKFLOW_FILE ?? join(REPO_ROOT, ".github/workflows/ci.yml");
const STEP_NAME = "Check default-pack neutrality and negative-evidence ledger";
const STEP_IF = "matrix.suite == 'core' || matrix.suite == 'core-1'";
const COMMANDS = [
	"sh scripts/check-default-pack-neutral.sh --check",
	"sh scripts/check-default-pack-neutral.sh --selftest",
	"sh scripts/check-negative-evidence.sh",
	"sh scripts/check-negative-evidence.sh --selftest",
];
type Step = { name?: string; if?: string; run?: string; "continue-on-error"?: unknown };
type Workflow = { on?: unknown; jobs: Record<string, { steps?: Step[] }> };

function scriptLines(run: string): string[] {
	return run
		.split("\n")
		.map(line => line.trim())
		.filter(line => line.length > 0);
}

function findStep(workflow: Workflow): Step | undefined {
	const steps = workflow.jobs["cli-contracts-suites"]?.steps ?? [];
	return steps.find(step => scriptLines(String(step.run ?? "")).some(line => COMMANDS.includes(line)));
}

test("cli-contracts-suites core runs the default-pack-neutral and negative-evidence checks", () => {
	const workflow = Bun.YAML.parse(readFileSync(WORKFLOW_FILE, "utf8")) as Workflow;
	const step = findStep(workflow);
	const missing = `missing CI step "${STEP_NAME}" in cli-contracts-suites running the default-pack-neutral and negative-evidence checks`;
	expect(step, missing).toBeDefined();
	expect(scriptLines(String(step!.run)), `${STEP_NAME}: run block must be set -euo pipefail followed by exactly the four checks`).toEqual([
		"set -euo pipefail",
		...COMMANDS,
	]);
	expect(step!.if, `${STEP_NAME}: if must be ${STEP_IF}`).toBe(STEP_IF);
	expect(step!["continue-on-error"], `${STEP_NAME}: must not set continue-on-error`).toBeUndefined();
	const on = workflow.on;
	const pushes =
		typeof on === "string" ? on === "push" : Array.isArray(on) ? on.includes("push") : on !== null && typeof on === "object" && "push" in on;
	expect(pushes, `${STEP_NAME}: CI workflow must be triggered on push`).toBe(true);
});

import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp";
import { runFixture } from "./fixture-process.ts";

// E2EDIS1 (ompkit-8baf90): the live verdict takes the switched-off list from the one place the kit
// ships it, policy/ttsr.json, so a scenario of a switched-off rule proves that rule stays silent.
// This file plants both directions. A switched-off rule that still fires must be refused by name,
// and a rule that is not switched off must still be refused when it stays silent. Both refusals come
// from the same verdict the suite runs, not from a second copy of the rule list.

type Scenario = { id: string; rule: string };
const root = resolve(import.meta.dir, "../..");
const scenarios = (await Bun.file(join(root, "tests/live/scenarios.json")).json()) as Scenario[];
const policy = (await Bun.file(join(root, "policy/ttsr.json")).json()) as { disabledRules?: unknown };
const disabled = new Set(Array.isArray(policy.disabledRules) ? (policy.disabledRules as string[]) : []);

// pipe-exit-fire is the scenario long-suites core-1 lost on 2026-12-25; glob-silenced-fire is a
// reminder that is not on the shipped list and still has to fire.
const offIndex = scenarios.findIndex(s => s.id === "pipe-exit-fire");
const onIndex = scenarios.findIndex(s => s.id === "glob-silenced-fire");
if (offIndex < 0 || onIndex < 0) throw new Error("the disabled-rule scenarios are missing from tests/live/scenarios.json");
const offRule = scenarios[offIndex]!.rule;
const onRule = scenarios[onIndex]!.rule;
const fixture = ownedTmp("e2e-disabled-rules").path;
const project = join(fixture, "project");
mkdirSync(project, { recursive: true });

/** Run the shipped verdict: the last model request names `namedRule`, or names nothing. */
function verdict(index: number, namedRule: string | null, policyMode?: string): string {
	const log = join(fixture, `requests-${index}-${namedRule ?? "silent"}${policyMode ?? ""}.jsonl`);
	const last = namedRule === null ? [{ role: "user", content: "go" }] : [{ role: "user", content: `rule="${namedRule}"` }];
	writeFileSync(log, [0, 1, 2].map(n => JSON.stringify({
		n, main: true, body: { messages: n === 2 ? last : [{ role: "user", content: "go" }] },
	})).join("\n") + "\n");
	const argv = [process.execPath, join(root, "tests/live/lib.mjs"), "verdict", String(index), log, project, "0"];
	if (policyMode !== undefined) argv.push(policyMode);
	const run = runFixture(argv, { cwd: root, label: "e2e-disabled-rules" });
	if (run.rc !== 0) throw new Error(`verdict parser failed: ${Buffer.from(run.stderr).toString()}`);
	return Buffer.from(run.stdout).toString().trim();
}

test("a switched-off rule that still fires is refused by name", () => {
	expect(disabled.has(offRule), `${offRule} must be on policy/ttsr.json's disabledRules for this plant`).toBe(true);
	writeFileSync(join(project, `.ran_${scenarios[offIndex]!.id}`), "");
	expect(verdict(offIndex, offRule)).toBe(`FAIL: rule ${offRule} is switched off in policy/ttsr.json but named 1x`);
});

test("the same switched-off scenario passes when the rule stays silent", () => {
	expect(verdict(offIndex, null)).toBe("ok");
});

test("a rule that is not switched off and stays silent is refused by name", () => {
	expect(disabled.has(onRule), `${onRule} must not be on policy/ttsr.json's disabledRules for this plant`).toBe(false);
	writeFileSync(join(project, `.ran_${scenarios[onIndex]!.id}`), "");
	expect(verdict(onIndex, null)).toBe(`FAIL: rule ${onRule} named 0x, want >=1`);
});

test("a run under omp's own defaults does not apply the shipped switched-off list", () => {
	writeFileSync(join(project, `.ran_${scenarios[offIndex]!.id}`), "");
	expect(verdict(offIndex, offRule, "default")).toBe("ok");
});

afterAll(() => cleanupAllOwnedTmp());

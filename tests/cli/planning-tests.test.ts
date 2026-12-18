import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as KickoffModule from "../../src/planning-kickoff.ts";
import { checkTestsTable, parseTestsTable } from "../../src/planning-tests.ts";

// Runtime-selected on purpose: the planted-parent box points
// PLANNING_KICKOFF_MODULE at the parent commit's copy, which has no Tests wiring.
async function kickoff(): Promise<typeof KickoffModule> {
	const module = await import(process.env.PLANNING_KICKOFF_MODULE ?? "../../src/planning-kickoff.ts").catch(() => null);
	expect(module, "planning-kickoff module must load").not.toBeNull();
	return module as typeof KickoffModule;
}

const BASE = `# Kickoff — Ledger

## What it is
A small tool that reconciles our two invoice exports.

## Who uses it
Dana in accounts payable, every Friday.

## End state
Dana's Friday reconciliation takes minutes and shows only real mismatches.

## Constraints
Runs offline; no new vendor.
`;

const VALID_TESTS = `
## Tests

| what | why | how | gate | kill evidence |
|---|---|---|---|---|
| Reconcile exports | catch mismatches | bun test x | gate-invoices | kill-mismatch-fixture |
| Reject empty file | refuse bad input | bun test y | gate-empty | kill-empty-fixture |
`;

const INCOMPLETE_TESTS = `
## Tests

| what | why | how | gate | kill evidence |
|---|---|---|---|---|
| Reconcile exports |  | bun test x | gate-invoices | kill-mismatch-fixture |
`;

test("PLANTEST1 table refuses a kickoff with no Tests table", async () => {
	const { checkKickoff } = await kickoff();
	const report = checkKickoff(BASE, { requireTestsTable: true });
	expect(report.overall).toBe("FAIL");
	expect(report.tests.code).toBe("TESTS_TABLE_MISSING");
});

test("PLANTEST1 table refuses a Tests row missing why/how/gate/kill", async () => {
	const { checkKickoff } = await kickoff();
	const report = checkKickoff(`${BASE}${INCOMPLETE_TESTS}`, { requireTestsTable: true });
	expect(report.overall).toBe("FAIL");
	expect(report.tests.code).toBe("TESTS_ROW_INCOMPLETE");
});

test("PLANTEST1 table passes a valid Tests table", async () => {
	const { checkKickoff } = await kickoff();
	const report = checkKickoff(`${BASE}${VALID_TESTS}`, { requireTestsTable: true });
	expect(report.overall).toBe("PASS");
	expect(report.tests.code).toBe("TESTS_OK");
});

test("PLANTEST1 table runPlanningKickoff refuses a missing Tests table", async () => {
	const { runPlanningKickoff } = await kickoff();
	mkdirSync(join(import.meta.dir, "../../var/agent-tmp"), { recursive: true });
	const file = join(import.meta.dir, "../../var/agent-tmp", `plantest1-${Date.now()}.md`);
	writeFileSync(file, BASE);
	const result = runPlanningKickoff({ file, cwd: "/" , requireTestsTable: true });
	expect(result.code).toBe(1);
	expect((result.errors ?? []).map((error) => error.code)).toContain("TESTS_TABLE_MISSING");
});

test("planning tests pure parser keeps one row per behaviour", async () => {
	const parsed = parseTestsTable(`${BASE}${VALID_TESTS}`);
	expect(parsed.found).toBe(true);
	expect(parsed.rows).toHaveLength(2);
	expect(checkTestsTable(`${BASE}${VALID_TESTS}`).code).toBe("TESTS_OK");
	expect(checkTestsTable(BASE).code).toBe("TESTS_TABLE_MISSING");
	expect(checkTestsTable(`${BASE}${INCOMPLETE_TESTS}`).code).toBe("TESTS_ROW_INCOMPLETE");
});

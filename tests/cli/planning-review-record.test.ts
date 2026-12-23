// Coverage: src/planning-review-record.ts, src/cli.ts (planning review), src/commands.ts
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type * as RecordModule from "../../src/planning-review-record.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const scratch = ownedTmp("planning-review-record-test", { root: scratchRoot }).path;
const cli = join(repoRoot, "src/cli.ts");

const evidencePath = join(scratch, "review.md");
writeFileSync(evidencePath, "The inputs and positive/negative oracle were checked independently.\n");

// Runtime-selected on purpose: the planted-parent box points REVIEW_RECORD_MODULE at the parent commit's copy.
async function record(): Promise<typeof RecordModule> {
	if (process.env.REVIEW_RECORD_MODULE !== undefined) return await import(process.env.REVIEW_RECORD_MODULE);
	return await import("../../src/planning-review-record.ts");
}

const lineOf = (result: { data: Record<string, unknown> }): string => {
	const line = result.data.line;
	if (typeof line !== "string") throw new Error("review record did not return a Planning-Review line");
	return line;
};

const baseArgs = (extra: string[] = []): string[] => [
	"planning", "review", "record",
	"--reviewer", "FixtureReviewer",
	"--evidence", evidencePath,
	"--elapsed-minutes", "1",
	"--budget-minutes", "3",
	"--marginal-value", "The planted defect and the control resolved the last material objection.",
	...extra,
];

const runCli = (extra: string[] = []): { rc: number; out: string; err: string } => {
	const result = runFixture([process.execPath, cli, ...baseArgs(extra), "--json"], {
		cwd: scratch, env: { ...process.env, HOME: scratch }, floor_s: 60,
	});
	return { rc: result.rc, out: new TextDecoder().decode(result.stdout), err: new TextDecoder().decode(result.stderr) };
};

test("planning review record prints one Planning-Review line the admission parser reads", async () => {
	const { runPlanningReviewRecord } = await record();
	const result = runPlanningReviewRecord({
		reviewer: "FixtureReviewer", evidence: evidencePath, elapsedMinutes: 1, budgetMinutes: 3,
		openObjections: [], marginalValue: "The planted defect and the control resolved the last material objection.",
		delivery: { kind: "independent" }, cwd: scratch,
	});
	expect(result.code).toBe(0);
	const line = lineOf(result);
	expect(line.startsWith("Planning-Review: ")).toBe(true);
	expect(line.split("\n")).toHaveLength(1);
	const parsed = JSON.parse(line.slice("Planning-Review:".length));
	expect(parsed).toEqual({
		reviewer: "FixtureReviewer", evidence: evidencePath, elapsed_minutes: 1, budget_minutes: 3,
		open_objections: [],
		marginal_value: "The planted defect and the control resolved the last material objection.",
		delivery: { kind: "independent" },
	});
});

test("planning review record witnesses the exact CLI line and its JSON envelope", () => {
	const run = runCli();
	expect(run.rc, run.out + run.err).toBe(0);
	const envelope = JSON.parse(run.out);
	expect(envelope.data.kind).toBe("planning-review-record");
	expect(typeof envelope.data.line).toBe("string");
	expect(String(envelope.data.text)).toBe(String(envelope.data.line));
}, Math.round(fixtureDeadlineS(120) * 1000));

test("planning review record refuses a missing evidence file instead of emitting JSON", async () => {
	const { runPlanningReviewRecord } = await record();
	const result = runPlanningReviewRecord({
		reviewer: "FixtureReviewer", evidence: join(scratch, "no-such-evidence.md"), elapsedMinutes: 1, budgetMinutes: 3,
		openObjections: [], marginalValue: "Checked the oracles.", delivery: { kind: "independent" }, cwd: scratch,
	});
	expect(result.code).toBe(2);
	expect(result.errors?.[0]?.code).toBe("REVIEW_EVIDENCE_UNREADABLE");
	const cliRun = runCli(["--evidence", join(scratch, "no-such-evidence.md")]);
	expect(cliRun.rc).toBe(2);
}, Math.round(fixtureDeadlineS(120) * 1000));

test("planning review record parses repeated, comma and JSON-array objections and release delivery", async () => {
	const { collectOpenObjections, runPlanningReviewRecord } = await record();
	expect(collectOpenObjections('["first objection", "second objection"]')).toEqual(["first objection", "second objection"]);
	expect(collectOpenObjections("one,two")).toEqual(["one", "two"]);
	expect(collectOpenObjections(undefined)).toEqual([]);
	const result = runPlanningReviewRecord({
		reviewer: "FixtureReviewer", author: "PlanAuthor", evidence: evidencePath, elapsedMinutes: 1, budgetMinutes: 3,
		openObjections: ["only objection"], marginalValue: "Checked the oracles.",
		delivery: { kind: "release", integration: "core8-int", release: "core8-rel", optional: ["core8-opt"] }, cwd: scratch,
	});
	expect(result.code).toBe(0);
	const parsed = JSON.parse(lineOf(result).slice("Planning-Review:".length));
	expect(parsed.author).toBe("PlanAuthor");
	expect(parsed.delivery).toEqual({ kind: "release", integration: "core8-int", release: "core8-rel", optional: ["core8-opt"] });
	const cliRun = runCli(["--delivery", "release", "--integration", "core8-int", "--release", "core8-rel", "--optional", "core8-opt", "--author", "PlanAuthor"]);
	expect(cliRun.rc, cliRun.out + cliRun.err).toBe(0);
	expect(JSON.parse(cliRun.out).data.line).toContain('"kind":"release"');
}, Math.round(fixtureDeadlineS(120) * 1000));

/**
 * GATENAMES1 (ompkit-6k0eg): a land RED from a shell or python test reaches
 * the rework builder naming the failing file and its exact command from the
 * gate's own run record, instead of "none named".
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts, where
 * gateRecordFailureNames does not exist and every test below fails.
 */
import { expect, test } from "bun:test";
import type * as PipelineModule from "../../src/bead-pipeline.ts";

const { gateRecordFailureNames } = (await import(
	process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts"
)) as typeof PipelineModule;

const CANDIDATE = "abc123def456abc123def456abc123def456abc12345";
const SHELL_FILE = "tests/cli/release-advance-reparent.test.sh";

function row(commit: string, files: unknown[]): string {
	return JSON.stringify({ version: 2, commit, evidence: { complete: false, files } });
}

const shellRow = row(CANDIDATE, [
	{ path: SHELL_FILE, runner: "sh", rc: 2, command: ["sh", SHELL_FILE], complete: true },
	{ path: "tests/pipeline/ok.test.ts", runner: "bun", rc: 0, command: ["bun", "tests/pipeline/ok.test.ts"], complete: true },
]);

test("a shell test RED names the file, rc and command from the gate record", () => {
	const names = gateRecordFailureNames(`${row("other-sha", [])}\n${shellRow}\n`, CANDIDATE);
	expect(names).toHaveLength(1);
	expect(names[0]).toContain(SHELL_FILE);
	expect(names[0]).toContain("rc 2");
	expect(names[0]).toContain(`sh ${SHELL_FILE}`);
});

test("the newest row for the candidate wins; rows for other commits are ignored", () => {
	const stale = row(CANDIDATE, [
		{ path: "tests/cli/stale.test.sh", runner: "sh", rc: 1, command: ["sh", "tests/cli/stale.test.sh"] },
	]);
	const names = gateRecordFailureNames(`${stale}\n${shellRow}\n`, CANDIDATE);
	expect(names.join("; ")).not.toContain("stale");
	expect(names.join("; ")).toContain(SHELL_FILE);
});

test("no row for the candidate names nothing, keeping today's none-named reason", () => {
	expect(gateRecordFailureNames(`${shellRow}\n`, "missing-sha")).toEqual([]);
	expect(gateRecordFailureNames("", CANDIDATE)).toEqual([]);
	expect(gateRecordFailureNames("not json\n", CANDIDATE)).toEqual([]);
});

test("passing rows and rows without evidence name nothing", () => {
	const passRow = row(CANDIDATE, [
		{ path: SHELL_FILE, runner: "sh", rc: 0, command: ["sh", SHELL_FILE] },
	]);
	expect(gateRecordFailureNames(`${passRow}\n`, CANDIDATE)).toEqual([]);
	expect(gateRecordFailureNames(`${JSON.stringify({ version: 2, commit: CANDIDATE })}\n`, CANDIDATE)).toEqual([]);
});

test("a bare record without a command array still names the file and rc", () => {
	const bareRow = row(CANDIDATE, [{ path: SHELL_FILE, runner: "sh", rc: 1 }]);
	const names = gateRecordFailureNames(`${bareRow}\n`, CANDIDATE);
	expect(names).toHaveLength(1);
	expect(names[0]).toContain(SHELL_FILE);
	expect(names[0]).toContain("rc 1");
});

// PUSHVERDICTREUSE1 (ompkit-ey4i2.6, SDLC B13): the push hook may reuse an exact fresh-gate decision, and
// must never reuse an inexact one. This covers the reader; the hook wiring is exercised by the push fixtures.
import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { runSync } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);

const ROOT = join(import.meta.dir, "..", "..");
const LEDGER = join(ROOT, "scripts", "fresh-gate-ledger.py");
const COMMIT = "a".repeat(40);
const BASE = "b".repeat(40);
const JUDGE = "c".repeat(64);
const FILES = ["scripts/pre-push-gate.sh", "tests/cli/x.test.ts"];
const DEADLINE_MS = fixtureDeadlineS(120) * 1_000;

const row = (overrides: Record<string, unknown> = {}) => ({
	version: 2,
	ts: new Date().toISOString(),
	commit: COMMIT,
	base: BASE,
	changed: FILES.length,
	selected_files: [...FILES],
	tests_ran: 7,
	rc: 0,
	judge: { sha256: JUDGE, scope: "focused" },
	evidence: { complete: true, declared_files: [], files: [] },
	...overrides,
});

function reuse(argv: readonly string[]) {
	const result = runSync(["python3", "scripts/fresh-gate-ledger.py", "reuse", ...argv],
		{ cwd: ROOT, deadline_s: fixtureDeadlineS(60) });
	return { rc: result.rc, out: new TextDecoder().decode(result.stdout).trim() };
}

function withLedger(rows: unknown[], maxAge = "43200") {
	const dir = ownedTmp("push-verdict-reuse").path;
	const ledger = join(dir, "runs.jsonl");
	const files = join(dir, "changed-files");
	writeFileSync(ledger, rows.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
	writeFileSync(files, FILES.join("\n") + "\n");
	return reuse(["--ledger", ledger, "--commit", COMMIT, "--base", BASE, "--judge", JUDGE,
		"--files", files, "--max-age-s", maxAge]);
}

describe("B13 push verdict reuse", () => {
	test("B13-exact: the one row that matches every axis is reused", () => {
		const result = withLedger([row()]);
		expect(result.rc).toBe(0);
		expect(JSON.parse(result.out)).toMatchObject({ commit: COMMIT, base: BASE, judge: JUDGE, tests_ran: 7 });
	}, DEADLINE_MS);

	test("B13-mismatch: a row that differs in exactly one axis is not reused", () => {
		const cases: Array<[string, unknown]> = [
			["commit", row({ commit: "d".repeat(40) })],
			["base", row({ base: "e".repeat(40) })],
			["judge", row({ judge: { sha256: "f".repeat(64), scope: "focused" } })],
			["files", row({ selected_files: [FILES[0]] })],
			["rc", row({ rc: 1 })],
			["evidence", row({ evidence: { complete: false, declared_files: [], files: [] } })],
			["schema", row({ version: 1 })],
		];
		for (const [label, entry] of cases) {
			const result = withLedger([entry]);
			expect(result.rc, label).toBe(1);
			expect(result.out, label).toBe("");
		}
	}, DEADLINE_MS);

	test("B13-mismatch: a matching row older than the bound is not reused, and the bound is honoured exactly", () => {
		const stale = row({ ts: "2020-01-01T00:00:00+00:00" });
		expect(withLedger([stale]).rc).toBe(1);
		// The same row is admitted when the caller raises the bound far enough: the age is the only difference.
		expect(withLedger([stale], "999999999").rc).toBe(0);
	}, DEADLINE_MS);

	test("B13-mismatch: a malformed or missing ledger falls through instead of admitting", () => {
		expect(withLedger([]).rc).toBe(1);
		const dir = ownedTmp("push-verdict-missing").path;
		const result = reuse(["--ledger", join(dir, "absent.jsonl"), "--commit", COMMIT, "--base", BASE,
			"--judge", JUDGE, "--files", join(dir, "absent.txt"), "--max-age-s", "60"]);
		expect(result.rc).toBe(1);
	}, DEADLINE_MS);
});

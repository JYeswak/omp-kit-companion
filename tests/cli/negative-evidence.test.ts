import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { runFixture } from "./fixture-process.ts";

const root = resolve(import.meta.dir, "../..");
function checker(...args: string[]) {
	const result = runFixture(["sh", "scripts/check-negative-evidence.sh", ...args], { cwd: root });
	return { rc: result.rc, out: new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr) };
}

test("the shipped ledger holds NE-1..NE-44 and every entry carries its required fields", () => {
	// 44 is the count after the 2026-12-07 failures (NE-35..NE-44) were recorded; the parent ledger has 34.
	expect(checker("--min-entries", "44", "NEGATIVE_EVIDENCE.md")).toEqual({ rc: 0, out: "" });
});

test("a ledger short of the required entry count is refused and names the shortfall", () => {
	const result = checker("--min-entries", "45", "NEGATIVE_EVIDENCE.md");
	expect(result.rc).toBe(1);
	expect(result.out).toContain("fewer than --min-entries 45");
});

test("an entry without a Retry-condition is refused", () => {
	const result = checker("tests/fixtures/ne-missing-retry.md");
	expect(result.rc).toBe(1);
	expect(result.out).toContain("missing Retry-condition:");
});

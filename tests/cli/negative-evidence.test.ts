import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { runFixture } from "./fixture-process.ts";

const root = resolve(import.meta.dir, "../..");
function checker(...args: string[]) {
	const result = runFixture(["sh", "scripts/check-negative-evidence.sh", ...args], { cwd: root });
	return { rc: result.rc, out: new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr) };
}

test("the shipped ledger holds NE-1..NE-34 and every entry carries its required fields", () => {
	// 34 is the count after the conveyor failure classes (NE-18..NE-34) were recorded; the parent ledger has 17.
	expect(checker("--min-entries", "34", "NEGATIVE_EVIDENCE.md")).toEqual({ rc: 0, out: "" });
});

test("a ledger short of the required entry count is refused and names the shortfall", () => {
	const result = checker("--min-entries", "35", "NEGATIVE_EVIDENCE.md");
	expect(result.rc).toBe(1);
	expect(result.out).toContain("fewer than --min-entries 35");
});

test("an entry without a Retry-condition is refused", () => {
	const result = checker("tests/fixtures/ne-missing-retry.md");
	expect(result.rc).toBe(1);
	expect(result.out).toContain("missing Retry-condition:");
});

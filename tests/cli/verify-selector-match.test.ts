// SELMATCH1 (ompkit-v8a2x): a box whose test-name filter matches no test is a stale acceptance
// selector, not a behavioural failure. The older behaviour reported a plain FAIL ("summary 0 fail:
// not found"), which five beads on 2026-12-18 were reworked for (ompkit-syw53, e7xq3.1, h3pto.43,
// 3ze6a, r7ke4); the fix names the stale selector at replay time.
// Affected-test source dependencies: src/verify.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { judgeReplay, selectorMiss } from "../../src/verify.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

setDefaultTimeout(fixtureDeadlineS(30) * 1_000);

const result = (rc: number) => ({ rc, timed_out: false, killed: false, truncated: false, total_truncated: false });

// Verbatim shape from the 2026-12-18 replays (ompkit-3ze6a box [a]).
const BUN_ZERO_MATCH = `bun test v1.4.5 (a7733435c)

error: regex "advance" matched 0 tests. Searched 1 file (skipping 4 tests) [38.00ms]
`;
const BUN_PASS = `bun test v1.4.5 (a7733435c)

 1 pass
 0 fail
 15 expect() calls
Ran 1 test across 1 file. [893.00ms]
`;
// Verbatim shape from ompkit-syw53 box [a] at rc 0: unittest ran nothing.
const PY_ZERO_MATCH = `
----------------------------------------------------------------------
Ran 0 tests in 0.000s

OK
`;
const PY_PASS = `
----------------------------------------------------------------------
Ran 1 test in 0.021s

OK
`;

test("SELMATCH1: a failing bun run whose -t filter matched nothing names the selector, its file, and the file's real test names", () => {
	const root = ownedTmp("selmatch-bun").path;
	mkdirSync(join(root, "tests/cli"), { recursive: true });
	writeFileSync(join(root, "tests/cli/x.test.ts"), 'test("advance the window", () => {});\ntest("hold the line", () => {});\n');
	const v = judgeReplay("0 fail", result(1), BUN_ZERO_MATCH, "bun test tests/cli/x.test.ts -t advance", root);
	expect(v.pass).toBe(false);
	expect(v.detail.startsWith("SELECTOR_MATCHED_NOTHING")).toBe(true);
	expect(v.detail).toContain('"advance"');
	expect(v.detail).toContain("tests/cli/x.test.ts");
	expect(v.detail).toContain('"advance the window"');
	expect(v.detail).toContain('"hold the line"');
});

test("SELMATCH1: a -k filter that ran zero tests at rc 0 names the selector, its file, and the real test names", () => {
	const root = ownedTmp("selmatch-py").path;
	mkdirSync(join(root, "tests/scripts"), { recursive: true });
	writeFileSync(join(root, "tests/scripts/x.py"), "def test_census_window_control():\n    pass\n\n\ndef test_other_case():\n    pass\n");
	const v = judgeReplay("rc 0", result(0), PY_ZERO_MATCH, "python3 -B tests/scripts/x.py -k census_window_control", root);
	expect(v.pass).toBe(false);
	expect(v.detail).toContain("SELECTOR_MATCHED_NOTHING");
	expect(v.detail).toContain("census_window_control");
	expect(v.detail).toContain("tests/scripts/x.py");
	expect(v.detail).toContain("test_census_window_control");
});

test("SELMATCH1: a selector miss whose file cannot be read still names the file without inventing test names", () => {
	const v = judgeReplay("0 fail", result(1), BUN_ZERO_MATCH, "bun test tests/cli/missing.test.ts -t advance", "/nonexistent-selmatch-root");
	expect(v.pass).toBe(false);
	expect(v.detail).toContain("SELECTOR_MATCHED_NOTHING");
	expect(v.detail).toContain("tests/cli/missing.test.ts");
	expect(v.detail).toContain("could not be read");
});

test("SELMATCH1 control: a matching filter's pass and an unfiltered failure keep their own verdicts", () => {
	const pass = judgeReplay("0 fail", result(0), BUN_PASS, "bun test f -t advance");
	expect(pass.pass).toBe(true);
	const pythonPass = judgeReplay("rc 0", result(0), PY_PASS, "python3 -B tests/x.py -k a_real_test");
	expect(pythonPass.pass).toBe(true);
	const plain = judgeReplay("0 fail", result(1), "boom\n1 fail\n", "bun test f");
	expect(plain.pass).toBe(false);
	expect(plain.detail).not.toContain("SELECTOR_MATCHED_NOTHING");
});

test("SELMATCH1 planted: PLANT_SELECTOR_NOOP=1 disables the naming, so the stale selector reads as a plain failure", () => {
	process.env.PLANT_SELECTOR_NOOP = "1";
	try {
		expect(selectorMiss("bun test f -t advance", BUN_ZERO_MATCH)).toBeNull();
		const v = judgeReplay("0 fail", result(1), BUN_ZERO_MATCH, "bun test tests/cli/x.test.ts -t advance");
		expect(v.pass).toBe(false);
		expect(v.detail).not.toContain("SELECTOR_MATCHED_NOTHING");
	} finally {
		delete process.env.PLANT_SELECTOR_NOOP;
	}
});

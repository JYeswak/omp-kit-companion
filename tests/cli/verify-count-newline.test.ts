// ACCOUNT1 (ompkit-9ilhy): a summary judge must not read a count the run never wrote.
// Measured 2026-12-10: the previous `counts()` used `\s+`, which crosses a newline, so an expectation of
// `3 pass` was satisfied by a run that printed `0 pass` and then `3 filtered out`. A bead entered review on
// that verdict. These cases pin the token boundary in both directions.
import { expect, test } from "bun:test";
import { judge } from "../../src/verify.ts";

test("ACCOUNT1: a count and its word are one summary token, never split across lines", () => {
	// Controls: the real summaries still judge.
	expect(judge("3 pass", 0, " 3 pass\n 0 fail\n").pass).toBe(true);
	expect(judge("3 pass 0 fail", 0, " 3 pass\n 0 fail\n").pass).toBe(true);
	expect(judge("0 fail", 0, " 3 pass\n 0 fail\n").pass).toBe(true);

	// Planted negatives: none of these runs wrote "3 pass".
	expect(judge("3 pass", 0, " 0 pass\n 3 filtered out\n").pass).toBe(false);
	expect(judge("3 pass", 0, " 2 pass\n 3 filtered out\n").pass).toBe(false);
	expect(judge("3 pass", 0, "RUN pass\n 3 filtered out\n").pass).toBe(false);
	// And the same for failures: a `3 fail` expectation cannot be met by `0 fail` + a `3 ...` line.
	expect(judge("3 fail", 1, " 5 pass\n 0 fail\n 3 filtered out\n").pass).toBe(false);
});

test("ACCOUNT1: a genuine higher count is not read as the lower one", () => {
	expect(judge("3 pass", 0, " 13 pass\n 0 fail\n").pass).toBe(false);
	expect(judge("3 pass", 0, " 3 passed\n 0 fail\n").pass).toBe(false);
});

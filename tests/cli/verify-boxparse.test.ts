// BOXPARSE1 (ompkit-lpy38): `rc N, prints TEXT` / `rc N, contains TEXT` is an rc-and-output
// conjunction, and an rc/exit clause that cannot be parsed is refused by name rather than
// falling through to a positive rc-0 literal substring match.
import { expect, test } from "bun:test";
import { judge } from "../../src/verify.ts";

test("BOXPARSE1: exit-code-only expectations still judge", () => {
	expect(judge("rc 1", 1, "anything").pass).toBe(true);
	expect(judge("exit 0", 0, "anything").pass).toBe(true);
	expect(judge("rc 1", 0, "anything").pass).toBe(false);
	expect(judge("exit 0", 2, "anything").pass).toBe(false);
});

test("BOXPARSE1: rc N with prints/contains judges rc and output together", () => {
	expect(judge("rc 1, prints boom", 1, "status: boom").pass).toBe(true);
	expect(judge("rc 1, prints boom", 0, "status: boom").pass).toBe(false);
	expect(judge("rc 1, prints boom", 1, "status: ok").pass).toBe(false);

	expect(judge("rc 0, prints ok", 0, "status: ok").pass).toBe(true);
	expect(judge("rc 0, prints ok", 1, "status: ok").pass).toBe(false);

	expect(judge('rc 1, contains "status: boom"', 1, "status: boom").pass).toBe(true);
	expect(judge('rc 1, contains "status: boom"', 1, "status: ok").pass).toBe(false);
	expect(judge("rc 1,contains boom", 1, "status: boom").pass).toBe(true);

	// Count semantics, including the token boundary from ACCOUNT1, are preserved.
	expect(judge("rc 1, contains 3 pass", 1, " 3 pass\n 0 fail\n").pass).toBe(true);
	expect(judge("rc 1, contains 3 pass", 1, " 0 pass\n 3 filtered out\n").pass).toBe(false);

	// Existing `and` spelling is unchanged.
	expect(judge("rc 1 and prints boom", 1, "status: boom").pass).toBe(true);
	expect(judge("exit 0 and contains ok", 0, "ok").pass).toBe(true);
});

test("BOXPARSE1: unparseable rc/exit expectations are refused by name", () => {
	for (const expectation of ["rc 1 prints boom", "exit 0 something", "rc 1 and 0 fail"]) {
		const verdict = judge(expectation, 0, expectation);
		expect(verdict.pass).toBe(false);
		expect(verdict.detail).toContain("UNPARSEABLE EXPECTATION");
		expect(verdict.detail).not.toContain("positive output expectation");
	}
	// Ordinary literal expectations are not mistaken for status clauses.
	expect(judge("literal text", 0, "a literal text line").pass).toBe(true);
	expect(judge("rc.config loaded", 0, "rc.config loaded").pass).toBe(true);
});

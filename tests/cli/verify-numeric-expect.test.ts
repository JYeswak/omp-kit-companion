import { expect, test } from "bun:test";
import { expectedOf, judge, parseBoxes } from "../../src/verify.ts";

// VERIFYNUMERIC1 (ompkit-1ra0d.242): live readbacks on 0.2.130 failed boxes whose output met the
// stated expectation, because prose numeric shapes were searched for literally.
test("VERIFYNUMERIC1: numeric expectation shapes judge an unambiguous integer", () => {
	// The four live-readback cases from 2026-11-13.
	expect(judge("prints a count", 0, "346\n").pass).toBe(true);
	expect(judge("prints a number", 0, "35132564\t/Users/x/.local/state/ovnfs/uppers\n").pass).toBe(true);
	expect(judge("prints a count above 0", 0, "173\n").pass).toBe(true);
	expect(judge("prints a count above 0", 0, "0\n").pass).toBe(false);
	// A real miss stays a miss: STATERETAIN1's 29 GB state dir against a 5 GB bound.
	expect(judge("<= 5242880", 0, "29719136\t/Users/x/.local/state/omp-kit\n").pass).toBe(false);
	expect(judge("<= 5242880", 0, "4096\t/Users/x/.local/state/omp-kit\n").pass).toBe(true);
	expect(judge("> 10", 0, "11").pass).toBe(true);
	expect(judge(">= 11", 0, "11").pass).toBe(true);
	expect(judge("< 11", 0, "11").pass).toBe(false);
	expect(judge("= 7", 0, "count 7 rows").pass).toBe(true);
	expect(judge("prints a count below 5", 0, "4").pass).toBe(true);
	// No integer in the output fails, never passes vacuously.
	expect(judge("prints a number", 0, "no digits here\n").pass).toBe(false);
	// A version string is not taken as the integer count.
	expect(judge("prints a count", 0, "omp-kit 0.2.130").pass).toBe(false);
	// Other wording keeps the literal behavior.
	expect(judge("prints 7", 0, "7").pass).toBe(true);
	expect(judge("prints a counter", 0, "a counter").pass).toBe(true);
	// Planted negative: the pre-fix literal judge failed the first case.
	expect("346\n".includes("a count")).toBe(false);
});

test("F04: numeric output refuses ambiguous fields and supports explicit field selection", () => {
	expect(judge("> 10", 0, "Build 2026\naccepted_count=0\n").pass).toBe(false);
	expect(judge("= 7", 0, "count 7\nother 7").pass).toBe(false);
	expect(judge("<= 5242880", 0, "4096\t/Users/user2/state\n").pass).toBe(false);
	expect(judge("> 10", 0, "-11").pass).toBe(false);
	expect(judge("prints a count", 0, "9007199254740993").pass).toBe(false);
	expect(judge("<= 9007199254740993", 0, "7").pass).toBe(false);
	expect(judge("field accepted_count > 10", 0, "Build 2026\naccepted_count=11\n").pass).toBe(true);
	expect(judge("field accepted_count > 10", 0, "Build 2026\naccepted_count=0\n").pass).toBe(false);
	expect(judge("field accepted_count = 7", 0, "accepted_count=7\naccepted_count=7").pass).toBe(false);
	expect(judge("field accepted_count = 7", 0, "accepted_count=7\naccepted_count=-8").pass).toBe(false);
	expect(judge("field accepted_count = 7", 0, "accepted_count=7 accepted_count=8").pass).toBe(false);
	expect(judge("field accepted_count = 7", 0, "other_accepted_count=7").pass).toBe(false);
	expect(judge("field accepted_count = 7", 0, "accepted_count=-7").pass).toBe(false);
	expect(judge("field accepted_count = 7", 0, "accepted_count=7.5").pass).toBe(false);
	expect(judge("field accepted_count > 10", 1, "accepted_count=11").pass).toBe(false);
});

test("F04: a named field requires a complete plain integer value", () => {
	const plain = judge("field jobs_done <= 2", 0, "jobs_done=1\n");
	expect(plain.pass, plain.detail).toBe(true);
	const grouped = judge("field jobs_done <= 2", 0, "jobs_done=1,000\n");
	expect(grouped.pass, grouped.detail).toBe(false);
	expect(judge("field jobs_done <= 2", 0, "jobs_done=1 000\n").pass).toBe(false);
	expect(judge("field jobs_done <= 2", 0, "jobs_done=1% done\n").pass).toBe(false);
	expect(judge("field jobs_done <= 2", 0, "jobs_done=1 jobs_failed=0\n").pass).toBe(true);
});

test("F04: box replay judges dotted as well as underscore field names", () => {
	const boxes = parseBoxes([
		"- [ ] [a] [landed] `printf 'jobs_done=7\\n'` -> field jobs_done = 7; count checked",
		"- [ ] [b] [landed] `printf 'jobs.done=7\\n'` expect: field jobs.done = 7. Count checked.",
	].join("\n"));
	const underscore = judge(expectedOf(boxes[0]!.body)!, 0, "jobs_done=7\n");
	expect(underscore.pass, underscore.detail).toBe(true);
	const dottedExpected = expectedOf(boxes[1]!.body);
	expect(dottedExpected).not.toBeNull();
	const dotted = judge(dottedExpected!, 0, "jobs.done=7\n");
	expect(dotted.pass, dotted.detail).toBe(true);
});

test("F04: malformed named-field clauses cannot pass on echoed text", () => {
	const expected = "field jobs$done = 7";
	const result = judge(expected, 0, expected);
	expect(result.pass, result.detail).toBe(false);
});

test("F04: malformed dotted named-field clauses cannot pass as literal prefixes", () => {
	const expected = expectedOf("`printf diagnostic` -> field jobs.d$one = 7; count checked");
	expect(expected).not.toBeNull();
	const result = judge(expected!, 0, "invalid numeric field jobs.d$one");
	expect(result.pass, result.detail).toBe(false);
	expect(expected).toBe("field jobs.d$one = 7");

	const invalidBound = expectedOf("`printf jobs.done=7` -> field jobs.done = 7.invalid");
	expect(invalidBound).not.toBeNull();
	const boundResult = judge(invalidBound!, 0, "jobs.done=7");
	expect(boundResult.pass, boundResult.detail).toBe(false);

	const trailingDotName = expectedOf("`printf jobs.=7` -> field jobs. = 7. Count checked.");
	expect(trailingDotName).not.toBeNull();
	const valid = judge(trailingDotName!, 0, "jobs.=7");
	expect(valid.pass, valid.detail).toBe(true);
});

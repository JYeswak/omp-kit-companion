/** VERIFYEXPECTCOMMA1 (ompkit-verify-expect-comma-qrx91): `rc N, prints X` judges by its own parts.
 *
 * Measured defect this pins: before the fix the comma form matched no branch of judgeExpectation and
 * fell through to the literal-needle judge, so a box whose command exited 0 and printed the text
 * reported `output lacks "rc 0, prints X"` - with the same detail line recording the child's rc 0 and
 * the printed text. 41 acceptance boxes in one tracker's export use that spelling against 5 for the
 * `and` form, so the boxes were unpassable and those beads could never close.
 */
import { expect, test } from "bun:test";
import { judgeExpectation } from "../../src/verify.ts";

test("comma-compound: a comma-separated compound judges rc and the needle, not the whole phrase", () => {
	const out = "Validating skill at: /somewhere\nValidation passed.\n";
	const comma = judgeExpectation("rc 0, prints Validation passed", 0, out);
	expect(comma.pass).toBe(true);
	expect(comma.detail).toBe('rc 0; output contains "Validation passed"');

	// `and` is the same separator, not a second grammar: both spellings judge identically.
	const andForm = judgeExpectation('rc 0 and prints "Validation passed"', 0, out);
	expect(andForm.pass).toBe(true);
	expect(andForm.detail).toBe(comma.detail);

	// contains reads the same way, quoted or bare.
	expect(judgeExpectation("rc 0, contains SELFTEST PASS", 0, "SELFTEST PASS").pass).toBe(true);
	expect(judgeExpectation('rc 0, contains "SELFTEST PASS"', 0, "SELFTEST PASS").pass).toBe(true);

	// A failed rc is still named, never excused by a needle that happens to be present.
	const wrongRc = judgeExpectation("rc 0, prints Validation passed", 2, out);
	expect(wrongRc.pass).toBe(false);
	expect(wrongRc.detail).toContain("rc 2");

	// A needle that is absent still fails: the change widens the separator, not the search.
	expect(judgeExpectation("rc 0, prints not-there", 0, out).pass).toBe(false);

	// The plant: the separator expression in force before this change matched neither comma form, which
	// is what made the box judge the whole expectation as one literal phrase. If the product change were
	// reverted, the two assertions above would fail exactly as this one describes.
	const BEFORE = /^(?:rc|exit)\s+(\d+)\s+and\s+((?:prints|contains)\s+.+)$/i;
	expect(BEFORE.test("rc 0, prints Validation passed")).toBe(false);
	expect(BEFORE.test("rc 0, contains SELFTEST PASS")).toBe(false);
	expect(BEFORE.test('rc 0 and prints "Validation passed"')).toBe(true);
});

test("preserved-forms: bare rc, summary heads and genuine literal needles judge as before", () => {
	expect(judgeExpectation("rc 0", 0, "").pass).toBe(true);
	expect(judgeExpectation("rc 1", 0, "").pass).toBe(false);
	expect(judgeExpectation("1 pass 0 fail", 0, " 1 pass\n 0 fail").pass).toBe(true);
	expect(judgeExpectation("0 fail", 0, " 1 pass\n 0 fail").pass).toBe(true);
	// A bare needle keeps its literal behaviour, including a needle that merely starts with "rc".
	expect(judgeExpectation('prints "status: ok"', 0, "status: ok").pass).toBe(true);
	expect(judgeExpectation('prints "status: ok"', 0, "nothing here").pass).toBe(false);
	// The `and` form did not become permissive: an absent needle still fails there too.
	expect(judgeExpectation("rc 0 and prints absent", 0, "present").pass).toBe(false);
});

/** VERIFYEXPECTCOMMA1 (ompkit-verify-expect-comma-qrx91): `rc N, prints X` is a compound, not a literal needle. */
import { expect, test } from "bun:test";
import { judge } from "../../src/verify.ts";

test("comma-compound: a comma-separated expectation is judged by its rc and its needle, never as one literal", () => {
	const out = "Validating skill at: /x\nValidation passed.\n";
	expect(out.includes("rc 0, prints Validation passed")).toBe(false);
	const verdict = judge("rc 0, prints Validation passed", 0, out);
	expect(verdict).toEqual({ pass: true, detail: 'rc 0; output contains "Validation passed"' });

	// The planted negative: the same compound with the wrong needle fails on the part, naming the needle,
	// not on the whole expression — a literal-needle fallback would report the whole string instead.
	const wrong = judge("rc 0, prints Validation passed", 0, "nothing matched\n");
	expect(wrong.pass).toBe(false);
	expect(wrong.detail).toContain("rc 0; output lacks \"Validation passed\"");

	const wrongRc = judge("exit 3, prints ok", 0, "ok");
	expect(wrongRc.pass).toBe(false);
	expect(wrongRc.detail).toBe("rc 0, expected 3");

	const contains = judge("rc 0, contains ok", 0, "all ok");
	expect(contains.pass).toBe(true);
});

test("preserved-forms: bare rc, summary counts and genuine literal needles judge exactly as before", () => {
	expect(judge("rc 0", 0, "")).toEqual({ pass: true, detail: "rc 0, expected 0" });
	expect(judge("rc 1", 0, "")).toEqual({ pass: false, detail: "rc 0, expected 1" });
	expect(judge("2 pass 0 fail", 0, " 2 pass\n 0 fail\n")).toEqual({ pass: true, detail: "summary 2 pass 0 fail: found" });
	expect(judge("prints hello", 0, "hello")).toEqual({ pass: true, detail: 'output contains "hello"' });
	expect(judge("contains world", 0, "hello")).toEqual({ pass: false, detail: 'output lacks "world"' });
	expect(judge("hello, world", 0, "hello, world")).toEqual({ pass: true, detail: 'output contains "hello, world"' });
	expect(judge("rc 0 and prints ok", 0, "ok")).toEqual({ pass: true, detail: 'rc 0; output contains "ok"' });
});

test("malformed-refused: an unparseable compound refuses by name instead of silently becoming a literal needle", () => {
	const bad = judge("rc 0, rc 1", 0, "rc 0, rc 1");
	expect(bad.pass).toBe(false);
	expect(bad.detail).toContain("unsupported expectation form");
	expect(bad.detail).not.toContain("lacks");
	const count = judge("3 pass, boom", 0, "3 pass\n 0 fail\n boom");
	expect(count.pass).toBe(false);
	expect(count.detail).toContain("unsupported expectation form");
});

test("live-22cq-shape: the two real comma boxes are judged pass where they were judged a literal miss", () => {
	const b = judge("rc 0, prints Validation passed", 0, "Validating skill at: /x\nskill.md\nValidation passed.\n");
	const c = judge("rc 0, prints SELFTEST PASS", 0, "SELFTEST PASS\n");
	expect(b.pass).toBe(true);
	expect(c.pass).toBe(true);
});

// Affected-test source dependencies: src/pr.ts
// PUSHGATESWEEP1 (ompkit-jf3gt): the publication push ran a bare 300 s deadline, which sits only ~15% above
// the measured p95 (257.3 s) and far below the observed max (1543.6 s), so the heavy half of all pushes died
// at the bound and code candidates could not be published at all. Measured 2026-12-14: 300.23 s, 300.27 s and
// 300.43 s on three candidates, against 7.35 s for a docs-only one.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PR_PUSH_DEADLINE_ENV, prPushDeadlineSeconds } from "../../src/pr.ts";

test("PUSHGATESWEEP1: the publication push deadline is the shared 2400 s default, not a bare 300 s", () => {
	const saved = process.env[PR_PUSH_DEADLINE_ENV];
	try {
		delete process.env[PR_PUSH_DEADLINE_ENV];
		// Reverting to the pre-fix literal fails both of these: 300 is the value the three candidates died at.
		expect(prPushDeadlineSeconds()).toBe(2400);
		expect(prPushDeadlineSeconds()).not.toBe(300);
	} finally {
		if (saved === undefined) delete process.env[PR_PUSH_DEADLINE_ENV];
		else process.env[PR_PUSH_DEADLINE_ENV] = saved;
	}
});

test("PUSHGATESWEEP1: the boundary argument is honoured and clamped to 1..7200", () => {
	const saved = process.env[PR_PUSH_DEADLINE_ENV];
	const at = (value: string): number => {
		process.env[PR_PUSH_DEADLINE_ENV] = value;
		return prPushDeadlineSeconds();
	};
	try {
		expect(at("900")).toBe(900);
		expect(at("0")).toBe(1);
		expect(at("99999")).toBe(7200);
		// A non-integer or blank value falls back to the default rather than to NaN or Infinity, which would
		// otherwise reach kitlib as a deadline of zero or never.
		expect(at("abc")).toBe(2400);
		expect(at("  ")).toBe(2400);
	} finally {
		if (saved === undefined) delete process.env[PR_PUSH_DEADLINE_ENV];
		else process.env[PR_PUSH_DEADLINE_ENV] = saved;
	}
});

test("PUSHGATESWEEP1: the push call site uses the helper, so a later edit cannot quietly restore the literal", () => {
	// This guard is on source text on purpose: the defect was a literal at the call site, and the value
	// function above would still pass with the literal restored. It is the only assertion that fails if
	// someone reverts `deadline_s: prPushDeadlineSeconds()` back to `deadline_s: 300`.
	const source = readFileSync(join(import.meta.dir, "..", "..", "src", "pr.ts"), "utf8");
	const pushLine = source.split("\n").find((line) => line.includes('"push"') && line.includes("HEAD:"));
	expect(pushLine).toBeDefined();
	expect(pushLine).toContain("deadline_s: prPushDeadlineSeconds()");
	expect(pushLine).not.toContain("deadline_s: 300");
});

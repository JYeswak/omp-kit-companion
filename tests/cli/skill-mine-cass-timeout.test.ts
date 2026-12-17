// CASSTIMEOUT1 (ompkit-gqkdi): the primary `cass sessions` list call may use half the cass share.
// Measured 2026-12-17 on the current index: `cass sessions --since 21d --json --limit 1000` took
// 32.41 s cold (and 4.18 s warm), so the old 30 s per-call cap killed a call that would have
// finished, marked the cass source UNAVAILABLE, and made the daily skill-mine job exit 1.
// Planted: the parent primary cap (30 s) is below the measured cold call and fails this test
// (sh scripts/plant-parent.sh src/skill-mine.ts SKILLMINE_TIMEOUT_MODULE -- bun test tests/cli/skill-mine-cass-timeout.test.ts).
import { expect, test } from "bun:test";

// Runtime-selected module: the planted-negative box points SKILLMINE_TIMEOUT_MODULE at the parent's copy.
const mine = await import(process.env.SKILLMINE_TIMEOUT_MODULE ?? "../../src/skill-mine.ts") as {
	cassPrimaryListTimeoutS?: (deadlineMs: number, nowMs?: number) => number;
};

test("CASSTIMEOUT1: the primary cass sessions list timeout covers a cold 33 s call inside a 120 s share and still clamps to what remains", () => {
	const timeout = mine.cassPrimaryListTimeoutS;
	if (typeof timeout !== "function") throw new Error("skill-mine does not export cassPrimaryListTimeoutS");
	const now = 1_000_000;
	// A 120 s cass share leaves room for the measured 32.41 s cold list call (cap >= 33 s), never more than the share.
	const fullShare = timeout(now + 120_000, now);
	expect(fullShare).toBeGreaterThanOrEqual(33);
	expect(fullShare).toBeLessThanOrEqual(120);
	// The same clamp as sourceTimeoutS: never beyond the remaining share, and one bounded second when spent.
	expect(timeout(now + 5_000, now)).toBe(5);
	expect(timeout(now + 500, now)).toBe(1);
	expect(timeout(now - 1, now)).toBe(1);
});

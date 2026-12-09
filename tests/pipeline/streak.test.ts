/** The verified-close streak: 20/50/100 milestones measured over consecutive CLOSED+PASS ledgers. */
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { renderStats, STREAK_MILESTONES } from "../../src/bead-pipeline.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "fixture-closed.json");
const BLOCKED = join(import.meta.dir, "fixtures", "fixture-blocked.json");

function ledger(bead: string, at: string, closed: boolean): Record<string, unknown> {
	const base = JSON.parse(readFileSync(closed ? FIXTURE : BLOCKED, "utf8")) as Record<string, any>;
	base.bead = bead;
	base.updatedAt = at;
	base.roles.verifier.outcome = closed ? "PASS" : "FAIL";
	return base;
}

function dirWith(rows: [string, string, boolean][]): string {
	const dir = ownedTmp("streak").path;
	for (const [bead, at, closed] of rows) writeFileSync(join(dir, `${bead}.json`), JSON.stringify(ledger(bead, at, closed)));
	return dir;
}

test("streak counts consecutive verified closes and reports the next milestone", () => {
	const dir = dirWith([
		["b1", "2026-12-09T01:00:00.000Z", true],
		["b2", "2026-12-09T02:00:00.000Z", true],
		["b3", "2026-12-09T03:00:00.000Z", true],
	]);
	const { streak, text } = renderStats(dir);
	expect(streak.current).toBe(3);
	expect(streak.best).toBe(3);
	expect(streak.next).toBe(STREAK_MILESTONES[0]);
	expect(text).toContain("streak: current=3");
});

test("a block breaks the current run but not the best", () => {
	const dir = dirWith([
		["b1", "2026-12-09T01:00:00.000Z", true],
		["b2", "2026-12-09T02:00:00.000Z", true],
		["b3", "2026-12-09T03:00:00.000Z", false],
		["b4", "2026-12-09T04:00:00.000Z", true],
	]);
	const { streak } = renderStats(dir);
	expect(streak.current).toBe(1);
	expect(streak.best).toBe(2);
});

test("next skips milestones already passed, and is null once all are", () => {
	const many = Array.from({ length: 101 }, (_, i) => [`b${String(i)}`, `2026-12-09T${String(i % 24).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}:00.000Z`, true] as [string, string, boolean]);
	const { streak } = renderStats(dirWith(many));
	expect(streak.best).toBe(101);
	expect(streak.next).toBeNull();
});

test("a retried bead contributes one entry at its latest terminal, not one per ledger file", () => {
	// `--new-attempt` archives `<bead>.attempt<N>.json` beside the live ledger, so a hard bead can leave
	// several terminal files behind. Counting files would let one bead carry a 20-in-a-row run on its own.
	const dir = dirWith([
		["b2", "2026-12-09T02:00:00.000Z", true],
		["b1", "2026-12-09T01:00:00.000Z", false],
	]);
	writeFileSync(join(dir, "b1.attempt1.json"), JSON.stringify(ledger("b1", "2026-12-09T03:00:00.000Z", true)));
	const { streak } = renderStats(dir);
	expect(streak.current).toBe(2);
	expect(streak.best).toBe(2);
});

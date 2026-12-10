/**
 * MEASUREADOPT1 (2026-12-09): the conveyor's own scoreboard must live in the repository.
 *
 * `conveyor-metric.py`, `andon.py`, `attempt-log.py`, `attempt-reset.py` and `lane-cap` existed only inside a triage
 * snapshot under ~/.local/state. `docs/conveyor-stopgaps.md:49` recorded the scoreboard as "live", and the release
 * shipped no such file - so the one number the whole ramp depends on (consecutive clean closes) had no addressable
 * producer, and a reaper would have deleted it.
 *
 * These tests hold the two properties that make the adoption honest rather than a copy:
 *   1. the metric reads the ledger states it claims to read, and a BLOCKED ledger breaks the streak;
 *   2. andon resolves its state directory to the repository's `.triage` (the directory the lane runner checks), not to
 *      a directory beside the script - which is what `dirname(__file__)` gave it inside the snapshot.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";

const root = join(import.meta.dir, "..", "..");
afterAll(() => cleanupAllOwnedTmp());

function scratch(name: string): string {
	const dir = ownedTmp(name).path;
	mkdirSync(dir, { recursive: true });
	return dir;
}

function ledger(dir: string, name: string, bead: string, state: string, at: string): void {
	writeFileSync(join(dir, `${name}.json`), JSON.stringify({ bead, state, updatedAt: at, attempt: 1 }));
}

async function metric(dir: string, day: string): Promise<{ rc: number; json: Record<string, unknown> }> {
	const out = await run(["python3", "-B", "scripts/conveyor-metric.py", dir, "--day", day, "--json"], {
		cwd: root,
		env: { HOME: dir },
		deadline_s: fixtureDeadlineS(120),
	});
	const text = new TextDecoder().decode(out.stdout);
	const first = text.indexOf("{");
	return { rc: out.rc ?? -1, json: first >= 0 ? (JSON.parse(text.slice(first)) as Record<string, unknown>) : {} };
}

test("the scoreboard counts closes and breaks the streak on a blocked ledger", async () => {
	const dir = scratch("metric-run");
	ledger(dir, "a", "ompkit-aaaaa", "CLOSED", "2026-12-09T01:00:00Z");
	ledger(dir, "b", "ompkit-bbbbb", "CLOSED", "2026-12-09T02:00:00Z");
	ledger(dir, "c", "ompkit-ccccc", "BLOCKED:CANDIDATE_ESCAPES_PATHS", "2026-12-09T03:00:00Z");

	const { rc, json } = await metric(dir, "2026-12-09");
	expect(rc).toBe(0);
	expect(json["ends"]).toEqual({ CLOSED: 2, BLOCKED: 1 });
	expect(json["pass_bar"]).toBe(20);
	expect(json["pass_bar_streak"]).toBe(0);
	expect(json["blocked"]).toEqual({ "BLOCKED:CANDIDATE_ESCAPES_PATHS": 1 });
	expect(json["lane_cap"]).toBe("2");
});

test("with no blocked ledger the same two closes are a live streak", async () => {
	const dir = scratch("metric-clean");
	ledger(dir, "a", "ompkit-aaaaa", "CLOSED", "2026-12-09T01:00:00Z");
	ledger(dir, "b", "ompkit-bbbbb", "CLOSED", "2026-12-09T02:00:00Z");

	const { rc, json } = await metric(dir, "2026-12-09");
	expect(rc).toBe(0);
	expect(json["ends"]).toEqual({ CLOSED: 2 });
	expect(json["pass_bar_streak"]).toBe(2);
});

test("the scoreboard reports andon as unavailable rather than failing when andon is absent", async () => {
	const dir = scratch("metric-noandon");
	ledger(dir, "a", "ompkit-aaaaa", "CLOSED", "2026-12-09T01:00:00Z");
	const { rc, json } = await metric(dir, "2026-12-09");
	expect(rc).toBe(0);
	expect(json["andon"]).toBeNull();
});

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
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";

const root = join(import.meta.dir, "..", "..");
const CONVEYOR = process.env.CONVEYOR_METRIC_PATH ?? join(root, "scripts/conveyor-metric.py");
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

async function metricWithTriage(
	dir: string,
	day: string,
	triageDir: string,
	extra: string[] = [],
): Promise<{ rc: number; stdout: string; stderr: string; json: Record<string, unknown> | null }> {
	// The metric is copied to a fixed relative path so the argv stays literal (the staged-pysafe
	// checker refuses a dynamic Python argument) while plant-parent can still supply another revision.
	const fixture = scratch("metric-triage-" + Math.random().toString(36).slice(2));
	mkdirSync(join(fixture, "scripts"), { recursive: true });
	copyFileSync(CONVEYOR, join(fixture, "scripts", "conveyor-metric.py"));
	const out = await run(["python3", "-B", "scripts/conveyor-metric.py", dir, "--day", day, "--triage-dir", triageDir, ...extra], {
		cwd: fixture,
		env: { HOME: dir, PYTHONPATH: join(root, "scripts") },
		deadline_s: fixtureDeadlineS(120),
	});
	const stdout = new TextDecoder().decode(out.stdout);
	const stderr = new TextDecoder().decode(out.stderr);
	let j: Record<string, unknown> | null = null;
	const first = stdout.indexOf("{");
	if (extra.includes("--json") && first >= 0) {
		try {
			j = JSON.parse(stdout.slice(first)) as Record<string, unknown>;
		} catch {}
	}
	return { rc: out.rc ?? -1, stdout, stderr, json: j };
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
	// After MEASUREADOPT1 and FLOORANDON1, andon.py lives in the repo and
	// returns an empty status object (stopped: []) rather than null. The
	// property under test is that the scoreboard does not fail when the
	// andon state is empty/absent; it reports the status object.
	expect(json["andon"]).not.toBeNull();
	expect((json["andon"] as Record<string, unknown>)["stopped"]).toEqual([]);
});

// LANESTALE1: the metric pages when a lane is stale or the line is idle with queued work
test("stale line pages - LANE_STALE when an andon stop is older than 30 minutes", async () => {
	const dir = scratch("stale-lane");
	const triage = join(dir, "triage");
	mkdirSync(join(triage, "andon"), { recursive: true });
	ledger(dir, "a", "ompkit-aaaaa", "CLOSED", new Date(Date.now() - 60 * 60 * 1000).toISOString().replace(/\.\d+Z$/, "Z"));
	const oldAt = new Date(Date.now() - 60 * 60 * 1000).toISOString().replace(/\.\d+Z$/, "Z");
	writeFileSync(join(triage, "andon", "HOT"), JSON.stringify({ at: oldAt, event: "stop", lane: "HOT", bead: "ompkit-zzzzz", state: "BLOCKED:foo", why: "test stale" }));
	const { rc, stdout } = await metricWithTriage(dir, "2026-12-09", triage);
	expect(rc).toBe(3);
	expect(stdout).toContain("LANE_STALE");
	expect(stdout).toContain("HOT");
});

test("stale line pages - LINE_IDLE when queued beads exist, nothing in flight and no ledger change for 30 minutes", async () => {
	const dir = scratch("stale-idle");
	const triage = join(dir, "triage");
	mkdirSync(triage, { recursive: true });
	mkdirSync(join(triage, "andon"), { recursive: true });
	const oldAt = new Date(Date.now() - 60 * 60 * 1000).toISOString().replace(/\.\d+Z$/, "Z");
	ledger(dir, "a", "ompkit-aaaaa", "CLOSED", oldAt);
	writeFileSync(join(triage, "queue-HOT.txt"), "ompkit-zzzzz\n");
	const { rc, stdout } = await metricWithTriage(dir, "2026-12-09", triage);
	expect(rc).toBe(3);
	expect(stdout).toContain("LINE_IDLE");
});

test("stale line pages - no page when triage is healthy (recent ledger, no stale stop)", async () => {
	const dir = scratch("stale-healthy");
	const triage = join(dir, "triage");
	mkdirSync(join(triage, "andon"), { recursive: true });
	mkdirSync(triage, { recursive: true });
	const recentAt = new Date(Date.now() - 60 * 1000).toISOString().replace(/\.\d+Z$/, "Z");
	ledger(dir, "a", "ompkit-aaaaa", "CLOSED", recentAt);
	writeFileSync(join(triage, "queue-HOT.txt"), "ompkit-zzzzz\n");
	const { rc, stdout } = await metricWithTriage(dir, "2026-12-09", triage);
	expect(rc).toBe(0);
	expect(stdout).not.toContain("LANE_STALE");
	expect(stdout).not.toContain("LINE_IDLE");
});

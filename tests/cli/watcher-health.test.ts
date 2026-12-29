import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	createWatcherHealthState,
	probeWatcherHealth,
	type HealthBeadDraft,
	type WatcherReading,
} from "../../src/watcher-health.ts";

const FIXTURES = join(import.meta.dir, "../fixtures/watcher-health");
const NOW_MS = Date.parse("2026-11-20T00:00:00Z");
const OPTIONS = { nowMs: NOW_MS };

function readings(name: string): WatcherReading[] {
	const raw = JSON.parse(readFileSync(join(FIXTURES, name), "utf8")) as { readings: WatcherReading[] };
	return raw.readings;
}

function fakeSink() {
	let next = 1;
	const filed: HealthBeadDraft[] = [];
	const updated: { beadId: string; bead: HealthBeadDraft }[] = [];
	return {
		filed,
		updated,
		sink: {
			file(bead: HealthBeadDraft): string {
				filed.push(bead);
				return `health-${next++}`;
			},
			update(beadId: string, bead: HealthBeadDraft): void {
				updated.push({ beadId, bead });
			},
		},
	};
}

describe("watcher health nightly probe", () => {
	test("healthy and paused watchers report green without filing", () => {
		const fakes = fakeSink();
		const result = probeWatcherHealth({ readings: readings("green.json"), options: OPTIONS, sink: fakes.sink });
		expect(result.allGreen).toBe(true);
		expect(result.report.map(row => `${row.watcher}:${row.status}:${row.action}`)).toEqual([
			"discovery-watcher:green:none",
			"upstream-watch:green:none",
			"skill-mine:green:none",
		]);
		expect(fakes.filed).toHaveLength(0);
	});

	test("a watcher over the failure threshold files one bead naming its failing class", () => {
		const fakes = fakeSink();
		const result = probeWatcherHealth({ readings: readings("failing.json"), options: OPTIONS, sink: fakes.sink });
		expect(result.allGreen).toBe(false);
		expect(fakes.filed).toHaveLength(2);
		const discovery = result.report.find(row => row.watcher === "discovery-watcher")!;
		expect(discovery).toMatchObject({ status: "failing", failingClass: "skills.sh-hot", beadId: "health-1", action: "filed" });
		expect(fakes.filed[0]!.title).toContain("discovery-watcher");
		expect(fakes.filed[0]!.title).toContain("skills.sh-hot");
		expect(fakes.filed[0]!.description).toContain("147 consecutive failures");
		const mine = result.report.find(row => row.watcher === "skill-mine")!;
		expect(mine).toMatchObject({ status: "failing", failingClass: "failure-streak", beadId: "health-2", action: "filed" });
	});

	test("a repeated failing probe updates the same bead instead of filing another", () => {
		const fakes = fakeSink();
		const first = probeWatcherHealth({ readings: readings("failing.json"), options: OPTIONS, sink: fakes.sink });
		const second = probeWatcherHealth({
			readings: [
				{ name: "discovery-watcher", status: "failing", consecutiveFailures: 148, failingSource: "skills.sh-hot", lastRunAt: "2026-11-19T23:45:00Z" },
			],
			options: OPTIONS,
			state: first.state,
			sink: fakes.sink,
		});
		expect(fakes.filed).toHaveLength(2);
		expect(fakes.updated).toEqual([expect.objectContaining({ beadId: "health-1" })]);
		expect(second.report[0]).toMatchObject({ beadId: "health-1", action: "updated", consecutiveFailures: 148 });
	});

	test("planted negative: a killed feed files a health bead within 24 h instead of silence", () => {
		const fakes = fakeSink();
		const result = probeWatcherHealth({ readings: readings("killed-feed.json"), options: OPTIONS, sink: fakes.sink });
		expect(result.allGreen).toBe(false);
		expect(result.report[0]).toMatchObject({ watcher: "discovery-watcher", status: "failing", failingClass: "stale", action: "filed" });
		expect(result.report[0]!.reason).toContain("28h");
		expect(fakes.filed).toHaveLength(1);
		expect(fakes.filed[0]!.title).toContain("stale");
	});

	test("below-threshold failures stay green and missing watchers file a bead", () => {
		const state = createWatcherHealthState();
		const fakes = fakeSink();
		const result = probeWatcherHealth({
			readings: [
				{ name: "discovery-watcher", status: "failing", consecutiveFailures: 2, failingSource: "skills.sh-hot", lastRunAt: "2026-11-19T23:00:00Z" },
				{ name: "upstream-watch", status: "missing", lastRunAt: null },
			],
			options: { ...OPTIONS, failureThreshold: 3 },
			state,
			sink: fakes.sink,
		});
		expect(result.report[0]).toMatchObject({ watcher: "discovery-watcher", status: "green", failingClass: null });
		expect(result.report[1]).toMatchObject({ watcher: "upstream-watch", status: "failing", failingClass: "missing", action: "filed" });
		expect(fakes.filed).toHaveLength(1);
		expect(fakes.filed[0]!.title).toContain("upstream-watch");
	});
});

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { run } from "../../src/kitlib/run.ts";
import { resolveRealBr } from "../../src/kitlib/readonly-br.ts";
import { KNOWN_JOBS, renderLaunchdPlist } from "../../src/service.ts";
import { RUN_TIME_CAPS_MS } from "../../src/service-run.ts";
import {
	MAX_OBSERVATION_DELAY_HOURS,
	PROBE_INTERVAL_SECONDS,
	SILENCE_AFTER_HOURS,
	createWatcherHealthState,
	evaluateWatcherReading,
	probeWatcherHealth,
	type HealthBeadDraft,
	type WatcherReading,
} from "../../src/watcher-health.ts";
import { WATCHER_HEALTH_JOB, WATCHER_HEALTH_LABEL, watcherHealthStatePath } from "../../src/watcher-health-service.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const FIXTURES = join(import.meta.dir, "../fixtures/watcher-health");
const NOW_MS = Date.parse("2026-11-20T00:00:00Z");
const OPTIONS = { nowMs: NOW_MS };
const CLI = resolve(import.meta.dir, "..", "..", "src", "cli.ts");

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

function serviceEnv(root: string, configPath: string, extra: Record<string, string> = {}): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (typeof value === "string") env[key] = value;
	for (const key of ["BEADS_DIR", "BEADS_JSONL", "BEADS_CACHE_DIR", "BD_DB", "BD_DATABASE", "BR_REAL", "BR_BIN", "BR_ACTOR", "BR_AGENT_NAME", "BR_OUTPUT_FORMAT",
		"WATCHER_HEALTH_REPO", "WATCHER_HEALTH_READINGS"]) delete env[key];
	return {
		...env, HOME: root, XDG_STATE_HOME: join(root, ".local", "state"), TMPDIR: join(root, "tmp"),
		OMP_KIT_FLEET_WATCH_CONFIG: configPath, OMP_KIT_LOAD_OVERRIDE: "0/8",
		OMP_KIT_TEST_LABEL_NAMESPACE: `com.omp-kit.test.watcherhealth${Math.random().toString(36).slice(2, 8)}`,
		...extra,
	};
}

function decode(buffer: Uint8Array): string {
	return new TextDecoder().decode(buffer);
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

	test("exactly 24 h and the pinned 23 h window boundary count as failing", () => {
		const lastRunAt = "2026-11-18T20:00:00Z";
		const at24h = evaluateWatcherReading({ name: "discovery-watcher", status: "ok", consecutiveFailures: 0, lastRunAt },
			{ nowMs: Date.parse("2026-11-19T20:00:00Z"), silenceAfterHours: 24 });
		expect(at24h).toMatchObject({ status: "failing", failingClass: "stale" });
		const defaultAt23h = evaluateWatcherReading({ name: "discovery-watcher", status: "ok", consecutiveFailures: 0, lastRunAt },
			{ nowMs: Date.parse("2026-11-19T19:00:00Z") });
		expect(defaultAt23h).toMatchObject({ status: "green" });
		const serviceAt23h = evaluateWatcherReading({ name: "discovery-watcher", status: "ok", consecutiveFailures: 0, lastRunAt },
			{ nowMs: Date.parse("2026-11-19T19:00:00Z"), silenceAfterHours: SILENCE_AFTER_HOURS });
		expect(serviceAt23h).toMatchObject({ status: "failing", failingClass: "stale" });
		expect(SILENCE_AFTER_HOURS + PROBE_INTERVAL_SECONDS / 3600).toBe(MAX_OBSERVATION_DELAY_HOURS);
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

describe("watcher-health scheduled service", () => {
	test("is an admitted hourly service job within the 24 h observation budget", () => {
		expect(KNOWN_JOBS[WATCHER_HEALTH_JOB]).toMatchObject({
			name: WATCHER_HEALTH_JOB, label: "com.omp-kit.watcher-health", kind: "interval",
			intervalSeconds: PROBE_INTERVAL_SECONDS, runAtLoad: false,
		});
		expect(RUN_TIME_CAPS_MS[WATCHER_HEALTH_JOB]).toBe(300_000);
		const plist = renderLaunchdPlist("/fixture/home", KNOWN_JOBS[WATCHER_HEALTH_JOB]!, "/fixture/bin/omp-kit", null).text;
		expect(plist).toContain("<string>service</string>");
		expect(plist).toContain("<string>run</string>");
		expect(plist).toContain(`<string>${WATCHER_HEALTH_JOB}</string>`);
	});

	test("service run files one durable keyed bead within 24 h and a restart updates the same bead", async () => {
		const root = ownedTmp("watcher-health-service").path;
		const repo = join(root, "repo");
		mkdirSync(repo, { recursive: true });
		const real = resolveRealBr(process.env.PATH);
		if (!real.ok) throw new Error(real.reason);
		const bin = join(root, "bin");
		mkdirSync(bin, { recursive: true });
		symlinkSync(real.path, join(bin, "br"));
		const readingsPath = join(root, "readings.json");
		const configPath = join(root, ".config", "omp-kit", "fleet-watch.json");
		mkdirSync(join(root, ".config", "omp-kit"), { recursive: true });
		mkdirSync(join(root, ".local", "bin"), { recursive: true });
		writeFileSync(join(root, ".local", "bin", "omp-kit"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
		writeFileSync(configPath, JSON.stringify({ watcherHealth: { repo, readings: readingsPath } }));
		const db = join(repo, ".beads", "beads.db");
		const env = serviceEnv(root, configPath, {
			PATH: `${bin}:${process.env.PATH ?? ""}`,
			AGENT_NAME: "WatcherHealthFixture",
			BEADS_DB: db,
		});
		mkdirSync(env.TMPDIR, { recursive: true });
		const init = await run(["br", "init", "--db", join(repo, ".beads", "beads.db")], { cwd: repo, deadline_s: fixtureDeadlineS(60), env });
		expect(init.rc).toBe(0);
		const plan = await runFixtureAsync([process.execPath, CLI, "service", "install", WATCHER_HEALTH_JOB, "--plan", "--json"], {
			cwd: root, env, floor_s: 60, label: "service install watcher-health plan",
		});
		expect(plan.rc).toBe(0);
		const planEnvelope = JSON.parse(decode(plan.stdout));
		const planData = planEnvelope.data;
		const rendered = typeof planData.plist === "string"
			? planData.plist
			: [planData.service, planData.timer, planData.path].filter((value: unknown): value is string => typeof value === "string").join("\n");
		expect(rendered).toContain(WATCHER_HEALTH_JOB);

		const killedAt = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
		writeFileSync(readingsPath, JSON.stringify({ readings: [
			{ name: "discovery-watcher", status: "ok", consecutiveFailures: 0, lastRunAt: killedAt },
		] }));
		const first = await runFixtureAsync([process.execPath, CLI, "service", "run", WATCHER_HEALTH_JOB, "--json"], {
			cwd: root, env, floor_s: 60, label: "service run watcher-health first",
		});
		expect(first.rc).toBe(0);
		const firstEnvelope = JSON.parse(decode(first.stdout));
		expect(firstEnvelope.data.report[0]).toMatchObject({ watcher: "discovery-watcher", status: "failing", failingClass: "stale", action: "filed" });
		const filedId = firstEnvelope.data.filed[0] as string;
		expect(typeof filedId).toBe("string");

		const statePath = watcherHealthStatePath(root, env);
		expect(existsSync(statePath)).toBe(true);
		const state = JSON.parse(readFileSync(statePath, "utf8"));
		expect(state.beads["discovery-watcher"].beadId).toBe(filedId);

		const listed = await run(["br", "list", "--db", join(repo, ".beads", "beads.db"), "--json"], { cwd: repo, deadline_s: fixtureDeadlineS(60), env });
		expect(listed.rc).toBe(0);
		const beaded = JSON.parse(decode(listed.stdout));
		const rows = beaded.issues ?? beaded;
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ id: filedId, status: "open" });
		expect(rows[0].title).toContain("discovery-watcher");
		expect(rows[0].title).toContain("stale");
		expect(rows[0].labels).toContain(WATCHER_HEALTH_LABEL);
		expect(rows[0].labels).toContain(`${WATCHER_HEALTH_LABEL}:discovery-watcher`);

		const second = await runFixtureAsync([process.execPath, CLI, "service", "run", WATCHER_HEALTH_JOB, "--json"], {
			cwd: root, env, floor_s: 60, label: "service run watcher-health restart",
		});
		expect(second.rc).toBe(0);
		const secondEnvelope = JSON.parse(decode(second.stdout));
		expect(secondEnvelope.data.filed).toEqual([]);
		expect(secondEnvelope.data.updated).toEqual([filedId]);
		expect(secondEnvelope.data.report[0]).toMatchObject({ watcher: "discovery-watcher", action: "updated", beadId: filedId });
		const after = await run(["br", "list", "--db", join(repo, ".beads", "beads.db"), "--json"], { cwd: repo, deadline_s: fixtureDeadlineS(60), env });
		const afterRows = JSON.parse(decode(after.stdout)).issues ?? JSON.parse(decode(after.stdout));
		expect(afterRows).toHaveLength(1);
	}, fixtureDeadlineS(180) * 1000);
});

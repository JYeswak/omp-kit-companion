import { expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";

type ScheduleModule = typeof import("../../src/rch/reclaim-schedule.ts");
let schedule: ScheduleModule | null = null;
let importError: string | null = null;
try {
	schedule = (await import(process.env.RCH_RECLAIM_SCHEDULE_MODULE ?? "../../src/rch/reclaim-schedule.ts")) as ScheduleModule;
} catch (error) {
	importError = error instanceof Error ? error.message : String(error);
}

type Command = { args: readonly string[]; deadlineS: number; ok: boolean; exit: number | null; stdout: string; timedOut: boolean };
type GcWorker = {
	id: string; ok?: boolean; phase?: string; error?: string | null; timed_out?: boolean;
	would_remove?: number; would_free_kb?: number; removed?: number; freed_kb?: number;
	skipped?: { path?: string; reason?: string; kb?: number }[];
	dirs?: { path: string; class?: string; verdict?: string; reason?: string; kb?: number }[];
};
type StatusWorker = {
	id: string; status?: string; used_slots: number; total_slots: number;
	pressure_state?: string; pressure_build_disk_free_gb?: number | null;
	pressure_build_disk_free_bytes?: number | null; pressure_telemetry_fresh?: boolean;
	pressure_confidence?: string; pressure_memory_pressure?: number | null;
};

function statusResponse(workers: StatusWorker[], activeBuilds: Record<string, unknown>[] = []): Record<string, unknown> {
	return { success: true, data: { daemon: { workers, active_builds: activeBuilds, queued_builds: [] } } };
}
function statusWorker(overrides: Partial<StatusWorker> = {}): StatusWorker {
	return {
		id: "contabo-1", status: "healthy", used_slots: 0, total_slots: 4,
		pressure_state: "healthy", pressure_build_disk_free_gb: 32,
		pressure_build_disk_free_bytes: null, pressure_telemetry_fresh: true,
		pressure_confidence: "high", pressure_memory_pressure: 5,
		...overrides,
	};
}
function gcResponse(worker: GcWorker, apply: boolean): Record<string, unknown> {
	return { success: true, data: { dry_run: !apply, applied: apply, workers: [worker] } };
}

interface FixtureOptions {
	statuses: string[];
	preview?: GcWorker;
	apply?: GcWorker;
	drainExit?: number;
	previewExit?: number;
	applyExit?: number;
	enableExits?: number[];
	probeExit?: number;
	previewText?: string;
	cacheClean?: { exit?: number; restored?: string; removedCount?: number; removedBytes?: number; failedCount?: number };
}

function fixture(options: FixtureOptions) {
	const commands: Command[] = [];
	const cacheCleanCalls: { worker: string; base: string; deadlineS: number }[] = [];
	const events: string[] = [];
	let statusIndex = 0;
	let enableIndex = 0;
	const statuses = options.statuses;
	const records: unknown[] = [];
	const pages: { text: string; labels: Record<string, string>; taskId?: string }[] = [];
	const state = new Map<string, string>();
	function consume(args: readonly string[]): { exit: number | null; stdout: string } {
		if (args[0] === "status") return { exit: 0, stdout: statuses[Math.min(statusIndex++, statuses.length - 1)] ?? "" };
		if (args[0] === "workers" && args[1] === "drain") return { exit: options.drainExit ?? 0, stdout: JSON.stringify({ success: (options.drainExit ?? 0) === 0, data: { id: args[2], status: "drained" } }) };
		if (args[0] === "workers" && args[1] === "enable") {
			const exit = options.enableExits?.[enableIndex++] ?? 0;
			return { exit, stdout: JSON.stringify({ success: exit === 0, data: { id: args[2] } }) };
		}
		if (args[0] === "workers" && args[1] === "probe") {
			const exit = options.probeExit ?? 0;
			return { exit, stdout: JSON.stringify({ success: exit === 0, data: { results: [{ id: args[2], status: exit === 0 ? "ok" : "failed" }] } }) };
		}
		if (args[0] === "gc") {
			const apply = args.includes("--apply");
			const exit = apply ? (options.applyExit ?? 0) : (options.previewExit ?? 0);
			const stdout = !apply && options.previewText !== undefined
				? options.previewText
				: JSON.stringify(gcResponse(apply ? (options.apply ?? { id: "contabo-1", ok: true, phase: "complete", freed_kb: 0 }) : (options.preview ?? { id: "contabo-1", ok: true, phase: "complete", would_remove: 0, would_free_kb: 0, dirs: [] }), apply));
			return { exit, stdout };
		}
		throw new Error(`unexpected rch command: ${args.join(" ")}`);
	}
	const deps = {
		now: () => 1_800_000_000_000,
		executor: {
			async run(args: readonly string[], deadlineS: number) {
				const outcome = consume(args);
				commands.push({ args, deadlineS, ok: outcome.exit === 0, exit: outcome.exit, stdout: outcome.stdout, timedOut: false });
				events.push(`run:${args.join(" ")}`);
				return outcome;
			},
			async runWorkerCacheClean(worker: string, base: string, deadlineS: number) {
				cacheCleanCalls.push({ worker, base, deadlineS });
				events.push(`cacheClean:${worker}`);
				const exit = options.cacheClean?.exit ?? 0;
				const stdout = options.cacheClean?.restored ?? JSON.stringify({
					success: exit === 0,
					data: {
						removed_count: options.cacheClean?.removedCount ?? 0,
						removed_bytes: options.cacheClean?.removedBytes ?? 0,
						failed: Array.from({ length: options.cacheClean?.failedCount ?? 0 }, (_, i) => `failed-${i}`),
					},
				});
				return { exit, ok: exit === 0, stdout, timedOut: false };
			},
		},
		readState: (path: string) => state.get(path) ?? null,
		writeState: (path: string, text: string) => { state.set(path, text); },
		log: (record: unknown) => { records.push(record); },
		async page(task: { text: string; labels: Record<string, string> }) {
			pages.push({ ...task, taskId: "812" });
			return { ok: true, taskId: "812" };
		},
	};
	return { commands, cacheCleanCalls, events, records, pages, deps, state };
}

const home = join(homedir(), "synthetic-reclaim-schedule-home");
const projectPool = join(homedir(), "Developer", "control-plane", ".rch-target-contabo-1-pool-f728c03b61be0d5a8aa55d44b3fadee7");
const projectTree = join(homedir(), "Developer", "omp-kit-companion");
const offroot = join(homedir(), "rch-build", "rch-remote", "offroot", "clean-overlay");
const autoPool = join(homedir(), "rch-build", "rch-remote", ".rch-target-contabo-1-pool-aabbccdd");
const autoCargoCache = "/data/tmp/rch-cargo-cache-contabo-1";

test("reclaim-control: an over-floor worker logs its free space and does NOT drain or reclaim", async () => {
	expect(schedule, importError ?? "reclaim schedule module did not load").not.toBeNull();
	const fixtureContext = fixture({
		statuses: [JSON.stringify(statusResponse([
			statusWorker({ id: "contabo-1", pressure_build_disk_free_gb: 32.5 }),
			statusWorker({ id: "contabo-2", pressure_build_disk_free_gb: 31 }),
		]))],
	});
	const result = await schedule!.runRchReclaimSchedule({ home }, fixtureContext.deps);
	expect(result.status).toBe("SKIPPED-OVER-FLOOR");
	expect(result.reclaimedBytes).toBe(0);
	expect(fixtureContext.commands.map(row => row.args)).toEqual([["status", "--json"]]);
	expect(fixtureContext.pages).toEqual([]);
	const record = fixtureContext.records[0] as { status: string; worker: string; reclaimedBytes: number; workers: { id: string; freeGb: number | null }[] };
	expect(record.status).toBe("SKIPPED-OVER-FLOOR");
	expect(record.worker).toBe("contabo-1");
	expect(record.reclaimedBytes).toBe(0);
	expect(record.workers).toEqual([
		{ id: "contabo-1", freeGb: 32.5 },
		{ id: "contabo-2", freeGb: 31 },
	]);
});

test("reclaim-plants-floor-alert: planted negative - a below-floor worker with runbook-sanctioned candidates is reclaimed by one tick and a worker still under the floor pages", async () => {
	expect(schedule, importError ?? "reclaim schedule module did not load").not.toBeNull();
	const belowFloor = statusWorker({ id: "contabo-1", pressure_build_disk_free_gb: 21.38 });
	const afterReclaim = statusWorker({ id: "contabo-1", pressure_build_disk_free_gb: 22.0 });
	const drained = statusWorker({ id: "contabo-1", status: "drained", pressure_build_disk_free_gb: 21.38 });
	const fixtureContext = fixture({
		statuses: [
			JSON.stringify(statusResponse([belowFloor, statusWorker({ id: "contabo-2", pressure_build_disk_free_gb: 25.09 })])),
			JSON.stringify(statusResponse([drained])),
			JSON.stringify(statusResponse([afterReclaim])),
		],
		preview: {
			id: "contabo-1", ok: true, phase: "complete", would_remove: 2, would_free_kb: 900_000,
			dirs: [
				{ path: autoPool, class: "pooled", verdict: "collect", reason: "pooled-ttl", kb: 400_000 },
				{ path: projectPool, class: "pooled", verdict: "collect", reason: "pooled-ttl", kb: 500_000 },
				{ path: projectTree, class: "project", verdict: "keep", reason: "source-ownership", kb: 8_000_000 },
			],
		},
		apply: {
			id: "contabo-1", ok: true, phase: "complete", removed: 1, freed_kb: 400_000,
			skipped: [{ path: projectPool, reason: "source-ownership", kb: 500_000 }],
		},
	});
	const result = await schedule!.runRchReclaimSchedule({ home }, fixtureContext.deps);
	expect(result.status).toBe("RECLAIMED");
	expect(result.reclaimedBytes).toBe(400_000 * 1024);
	expect(fixtureContext.commands.map(row => row.args)).toEqual([
		["status", "--json"],
		["workers", "drain", "contabo-1", "--yes", "--json"],
		["status", "--json"],
		["gc", "--workers", "contabo-1", "--json"],
		["gc", "--workers", "contabo-1", "--apply", "--json"],
		["workers", "enable", "contabo-1", "--json"],
		["workers", "probe", "contabo-1", "--json"],
		["status", "--json"],
	]);
	expect(fixtureContext.pages).toHaveLength(1);
	const page = fixtureContext.pages[0]!;
	expect(page.text).toContain("contabo-1");
	expect(page.text).toContain("22.00");
	expect(page.text).toContain("30");
	expect(page.text).toContain("OWNER-ONLY");
	expect(page.text).toContain(projectPool);
	expect(page.text).toContain(projectTree);
	expect(page.text).toContain("7.63 GiB");
	expect(page.labels.worker).toBe("contabo-1");
	const record = fixtureContext.records[0] as {
		status: string; reclaimedBytes: number; freeBeforeGb: number | null; freeAfterGb: number | null;
		workers: { id: string; freeGb: number | null }[];
	};
	expect(record.reclaimedBytes).toBe(400_000 * 1024);
	expect(record.freeBeforeGb).toBe(21.38);
	expect(record.freeAfterGb).toBe(22.0);
	expect(record.workers).toEqual([
		{ id: "contabo-1", freeGb: 22.0 },
	]);
	expect(result.page?.posted).toBe(true);
});

test("reclaim-plants-cache-clean: a drained below-floor worker runs rch cache clean before gc and reports its removed bytes", async () => {
	expect(schedule, importError ?? "reclaim schedule module did not load").not.toBeNull();
	const belowFloor = statusWorker({ id: "contabo-1", pressure_build_disk_free_gb: 21.38 });
	const drained = statusWorker({ id: "contabo-1", status: "drained", pressure_build_disk_free_gb: 21.38 });
	const afterReclaim = statusWorker({ id: "contabo-1", pressure_build_disk_free_gb: 23.5 });
	const fixtureContext = fixture({
		statuses: [
			JSON.stringify(statusResponse([belowFloor])),
			JSON.stringify(statusResponse([drained])),
			JSON.stringify(statusResponse([afterReclaim])),
		],
		preview: { id: "contabo-1", ok: true, phase: "complete", would_remove: 1, would_free_kb: 1_000, dirs: [] },
		apply: { id: "contabo-1", ok: true, phase: "complete", removed: 1, freed_kb: 1_000 },
		cacheClean: { removedCount: 2, removedBytes: 2_000_000_000 },
	});
	const result = await schedule!.runRchReclaimSchedule({ home }, fixtureContext.deps);
	expect(fixtureContext.cacheCleanCalls).toEqual([{
		worker: "contabo-1",
		base: join(homedir(), "rch-build", "rch-remote"),
		deadlineS: schedule!.RCH_RECLAIM_CACHE_CLEAN_DEADLINE_S,
	}]);
	const cacheIndex = fixtureContext.events.indexOf("cacheClean:contabo-1");
	const gcIndex = fixtureContext.events.indexOf("run:gc --workers contabo-1 --json");
	expect(cacheIndex).toBeGreaterThan(0);
	expect(gcIndex).toBeGreaterThan(cacheIndex);
	expect(result.status).toBe("RECLAIMED");
	expect(result.reclaimedBytes).toBe(2_000_000_000 + 1_000 * 1024);
	expect(result.cacheClean).toEqual({ ok: true, removedCount: 2, removedBytes: 2_000_000_000, failedCount: 0 });
	const record = fixtureContext.records[0] as { cacheClean: unknown; reclaimedBytes: number };
	expect(record.cacheClean).toEqual(result.cacheClean);
	expect(record.reclaimedBytes).toBe(result.reclaimedBytes);
});

test("reclaim-plants-cache-clean-failure: cache clean failure still runs gc and re-enables the worker, reporting CACHE_CLEAN_FAILED", async () => {
	expect(schedule, importError ?? "reclaim schedule module did not load").not.toBeNull();
	const belowFloor = statusWorker({ id: "contabo-1", pressure_build_disk_free_gb: 21.38 });
	const drained = statusWorker({ id: "contabo-1", status: "drained", pressure_build_disk_free_gb: 21.38 });
	const afterReclaim = statusWorker({ id: "contabo-1", pressure_build_disk_free_gb: 31.0 });
	const fixtureContext = fixture({
		statuses: [
			JSON.stringify(statusResponse([belowFloor])),
			JSON.stringify(statusResponse([drained])),
			JSON.stringify(statusResponse([afterReclaim])),
		],
		preview: { id: "contabo-1", ok: true, phase: "complete", would_remove: 0, would_free_kb: 0, dirs: [] },
		apply: { id: "contabo-1", ok: true, phase: "complete", removed: 0, freed_kb: 0 },
		cacheClean: { exit: 1 },
	});
	const result = await schedule!.runRchReclaimSchedule({ home }, fixtureContext.deps);
	expect(result.status).toBe("CACHE_CLEAN_FAILED");
	expect(result.overall).toBe("FINDINGS");
	expect(result.cacheClean?.ok).toBe(false);
	expect(result.page).toBeNull();
	expect(fixtureContext.commands.some(row => row.args[0] === "workers" && row.args[1] === "enable")).toBe(true);
	expect(fixtureContext.commands.some(row => row.args[0] === "workers" && row.args[1] === "probe")).toBe(true);
});

test("reclaim-plants-owner-only: planted negative - the guard classifies an owner-only project tree as OWNER-ONLY, never auto-reclaimable", () => {
	expect(schedule?.classifyReclaimCandidate({ path: projectPool, verdict: "collect", reason: "pooled-ttl", kb: 111_757 })).toBe("OWNER-ONLY");
	expect(schedule!.classifyReclaimCandidate({ path: projectTree, verdict: "collect", reason: "ttl", kb: 7_800_000 })).toBe("OWNER-ONLY");
	expect(schedule!.classifyReclaimCandidate({ path: offroot, verdict: "collect", reason: "pooled-ttl", kb: 200_000 })).toBe("OWNER-ONLY");
	expect(schedule!.classifyReclaimCandidate({ path: autoPool, verdict: "collect", reason: "source-ownership", kb: 100 })).toBe("OWNER-ONLY");
	expect(schedule!.classifyReclaimCandidate({ path: autoPool, verdict: "collect", reason: "pooled-ttl", kb: 400_000 })).toBe("AUTO");
	expect(schedule!.classifyReclaimCandidate({ path: "/var/old/.rch-target", verdict: "collect", reason: "ttl", kb: 100 })).toBe("AUTO");
	expect(schedule!.classifyReclaimCandidate({ path: autoCargoCache, verdict: "collect", reason: "cargo-cache-ttl", kb: 300_000 })).toBe("AUTO");
	expect(schedule!.classifyReclaimCandidate({ path: autoCargoCache, verdict: "keep", reason: "too_young", kb: 300_000 })).toBe("IGNORE");
});

test("reclaim-plants-enable-retry: a drained worker whose enable returns RCH-E504 is enabled by one retry and probed, never left drained", async () => {
	expect(schedule, importError ?? "reclaim schedule module did not load").not.toBeNull();
	const belowFloor = statusWorker({ id: "contabo-1", pressure_build_disk_free_gb: 21.38 });
	const drained = statusWorker({ id: "contabo-1", status: "drained", pressure_build_disk_free_gb: 21.38 });
	const fixtureContext = fixture({
		statuses: [
			JSON.stringify(statusResponse([belowFloor])),
			JSON.stringify(statusResponse([drained])),
			JSON.stringify(statusResponse([statusWorker({ id: "contabo-1", pressure_build_disk_free_gb: 21.38 })])),
		],
		preview: { id: "contabo-1", ok: true, phase: "complete", would_remove: 1, would_free_kb: 0, dirs: [] },
		apply: { id: "contabo-1", ok: true, phase: "complete", removed: 0, freed_kb: 0 },
		enableExits: [1, 0],
	});
	const result = await schedule!.runRchReclaimSchedule({ home }, fixtureContext.deps);
	const enableCommands = fixtureContext.commands.filter(row => row.args[0] === "workers" && row.args[1] === "enable");
	expect(enableCommands).toHaveLength(2);
	expect(fixtureContext.commands.at(-2)!.args).toEqual(["workers", "probe", "contabo-1", "--json"]);
	expect(result.probeOk).toBe(true);
	expect(result.page?.posted).toBe(true);
});

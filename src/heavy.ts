import { randomBytes, randomUUID } from "node:crypto";
import { linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmdirSync, statSync, statfsSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, cpus, loadavg } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import process from "node:process";
import { inspectStateRoot } from "./state-root.ts";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { PrivateLockError, tryPrivateLock } from "./kitlib/lock.ts";
import { incarnation, incarnationSync, isDead, normalizeStart, probeIncarnation, probeIncarnationSync, safePid } from "./kitlib/proc.ts";
import type { ProbeState } from "./kitlib/proc.ts";
import { run } from "./kitlib/run.ts";
import type { RunTimings } from "./kitlib/run.ts";
import { appendJsonl } from "./kitlib/jsonl.ts";
import { loadBlockReason, sampleCpuBusy } from "./kitlib/load.ts";
import { admitDiskWork } from "./disk-stage.ts";
import { censusLoad, writeCensus } from "./load-doctor.ts";
import type { LoadCensus, LoadJob } from "./load-doctor.ts";
import labelBudgets from "../config/heavy-labels.json";

// ADMITFIX1 (ompkit-yqqzg): the old 2.5x bound lives on as HEAVY_LOAD1_LEGACY_FACTOR
// in kitlib/load.ts (the no-CPU-reading fallback).
const RELEASE_LOAD_LIMIT = 120;
const RELEASE_WAIT_SECONDS = 3600;
const STATUS_INTERVAL_MS = 30_000;
const LOCK_POLL_MS = 100;
// HEAVYLOCK1: a lock directory is published by renaming a fully written sibling into place, so `mutex`
// never exists without owner.json. Only the exact names this code generates are ever reclaimed:
// `mutex.staging-<pid>-<hex>` (LOCK_STAGING_HEX random bytes) and `.owner.json.<pid>.<hex>.tmp`.
const LOCK_STAGING_PREFIX = ".staging-";
const LOCK_STAGING_HEX = 8;
const LOCK_STAGING_MAX_AGE_MS = 3_600_000;
const LOCK_OWNER_TEMP = /^\.owner\.json\.\d+\.[0-9a-f]+\.tmp$/;
/** The staging name this code writes, exactly: `.staging-<positive pid>-<LOCK_STAGING_HEX lowercase hex>`. */
const LOCK_STAGING_NAME = new RegExp(`^\\.staging-[1-9][0-9]*-[0-9a-f]{${LOCK_STAGING_HEX}}$`);
const QUEUE_POLL_MS = 1_000;
const MAX_WAIT_SECONDS = 900;

// HEAVYNEST1 (ompkit-j5c4k): an admitted heavy parent hands its children a slot token in the
// environment. A nested `omp-kit heavy` that proves that token against the parent's live ledger
// record — same job id, same nonce, and a living holder that is an ancestor of this caller —
// reuses the parent's slot instead of acquiring a second one. A plain env var cannot grant
// admission: the nonce exists only in the parent's 0600 slot record, and only while it runs.
export const HEAVY_SLOT_ENV = "OMP_KIT_HEAVY_SLOT";
const HEAVY_SLOT_NONCE_HEX = 32;
/** `<job-uuid>.<32 lowercase hex>`: anchored and exclusive, so a malformed token is never parsed. */
const HEAVY_SLOT_TOKEN = new RegExp(`^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\.([0-9a-f]{${HEAVY_SLOT_NONCE_HEX}})$`);
const HEAVY_SLOT_NONCE = new RegExp(`^[0-9a-f]{${HEAVY_SLOT_NONCE_HEX}}$`);

const LOAD_DIAGNOSTIC_MAX_BYTES = 4096;
const LOAD_DIAGNOSTIC_MAX_ROWS = 10;
const LOAD_CAUSE_CLASSES = ["active", "over-budget", "suspended-work", "orphaned-work", "aged-session-mcp", "zombie", "unreaped-children"] as const;
function writeLoadDiagnostic(load: MachineLoad, census: LoadCensus): void {
	const totals = new Map<string, number>(LOAD_CAUSE_CLASSES.map((cause) => [cause, 0]));
	for (const item of census.processes) totals.set(item.cause_class, (totals.get(item.cause_class) ?? 0) + 1);
	const causes = [...totals].map(([cause, count]) => `${cause}:${count}`).join(",");
	const prefix = `LOAD_DIAGNOSIS load1=${load.load1} ncpu=${load.ncpu} causes=${causes} `;
	const rows: string[] = [];
	// Reserve the largest possible omitted-count field before appending whole rows.
	let bytes = Buffer.byteLength(`${prefix}omitted=${census.processes.length}\n`);
	for (const item of census.processes) {
		if (rows.length === LOAD_DIAGNOSTIC_MAX_ROWS) break;
		const row = `LOAD_CONSUMER ${JSON.stringify({ pid: item.pid, ppid: item.ppid, cause_class: item.cause_class, cpu_pct: item.cpu_pct, rss_bytes: item.rss_bytes, owner_kind: item.job_id ? "kit-job" : "other" })}\n`;
		const rowBytes = Buffer.byteLength(row);
		if (bytes + rowBytes > LOAD_DIAGNOSTIC_MAX_BYTES) break;
		rows.push(row);
		bytes += rowBytes;
	}
	const omitted = census.processes.length - rows.length;
	process.stderr.write(`${prefix}omitted=${omitted}\n${rows.join("")}`);
}

type HeavyJob = LoadJob & { argv: string[]; process_start: string; queued_at: string; started_at?: string; lane?: string; nonce?: string; nested_of?: string; priority?: "release" };
type DiskObserver = "sbh" | "statfs" | "auto";
const DISK_OBSERVERS: readonly DiskObserver[] = ["sbh", "statfs", "auto"];
type HeavyConfig = { slots: number; max_wait_s: number; disk_observer: DiskObserver; disk_floor_pct: number | null; sbh_deadline_s?: number; runtime_budget_s?: Record<string, number>; lane_slots?: Record<string, number>; release_load1_max?: number };
type MachineLoad = { load1: number; ncpu: number; cpuBusy: number };
type HeavySignal = "SIGINT" | "SIGTERM";
type HeavyChild = { pid: number; exited: Promise<number>; kill(signal: HeavySignal | "SIGKILL"): void };
const SIGNAL_EXIT_CODES: Record<HeavySignal, number> = { SIGINT: 130, SIGTERM: 143 };

function errorCode(error: unknown): string | undefined {
	return error instanceof Error && "code" in error ? String(error.code) : undefined;
}


function ensurePrivateDirectory(path: string): void {
	mkdirSync(path, { recursive: true, mode: 0o700 });
	const issue = inspectStateRoot(path);
	if (issue) throw new Error(`unsafe heavy-work state directory ${path}: ${issue.problem} ${issue.mode}; expected ${issue.expected}`);
}

function ensureStorage(root: string): { jobs: string; lock: string } {
	ensurePrivateDirectory(root);
	const jobs = join(root, "jobs");
	ensurePrivateDirectory(jobs);
	return { jobs, lock: join(root, "mutex") };
}

/**
 * SAVEFIRST1 (ompkit-774u.16): `override` is `--disk-observer`; it replaces
 * load.json's disk_observer for one call, so a save path (the pre-push gate)
 * can admit on physical bytes alone while sbh's policy floor stays a flag, not
 * a veto. A caller override to statfs also ignores load.json's percentage floor;
 * every other setting remains unchanged.
 */
function loadConfig(override?: DiskObserver): HeavyConfig {
	const path = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "omp-kit", "load.json");
	let raw: string;
	try { raw = readFileSync(path, "utf8"); }
	catch (error) {
		if (errorCode(error) === "ENOENT") return { slots: 2, max_wait_s: MAX_WAIT_SECONDS, disk_observer: override ?? "auto", disk_floor_pct: null };
		throw error;
	}
	const value: unknown = JSON.parse(raw);
	if (typeof value !== "object" || value === null)
		throw new TypeError("invalid heavy-work config: expected a JSON object");
	const slots = "slots" in value ? value.slots : 2;
	const maxWait = "max_wait_s" in value ? value.max_wait_s : MAX_WAIT_SECONDS;
	const observer: unknown = "disk_observer" in value ? value.disk_observer : "auto";
	const floor: unknown = "disk_floor_pct" in value ? value.disk_floor_pct : null;
	const sbhDeadline = "sbh_deadline_s" in value ? value.sbh_deadline_s : SBH_CHECK_DEADLINE_S;
	const runtimeBudgets: unknown = "runtime_budget_s" in value ? value.runtime_budget_s : {};
	const laneSlots: unknown = "lane_slots" in value ? value.lane_slots : {};
	const releaseLoadLimit = "release_load1_max" in value ? value.release_load1_max : RELEASE_LOAD_LIMIT;
	if (typeof releaseLoadLimit !== "number" || !Number.isFinite(releaseLoadLimit) || releaseLoadLimit <= 0 || releaseLoadLimit > RELEASE_LOAD_LIMIT)
		throw new Error(`invalid heavy-work config: release_load1_max must be greater than 0 and at most ${RELEASE_LOAD_LIMIT}`);
	if (typeof laneSlots !== "object" || laneSlots === null || Array.isArray(laneSlots) ||
		Object.entries(laneSlots).some(([lane, count]) => !validLane(lane) || typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 64))
		throw new Error("invalid heavy-work config: lane_slots must map lane names to slot counts 1..64");
	if (typeof runtimeBudgets !== "object" || runtimeBudgets === null || Array.isArray(runtimeBudgets) ||
		Object.values(runtimeBudgets).some(budget => typeof budget !== "number" || !Number.isSafeInteger(budget) || budget <= 0))
		throw new Error("invalid heavy-work config for --max-runtime: runtime_budget_s values must be positive integer seconds");
	if (typeof slots !== "number" || !Number.isInteger(slots) || slots < 1 || slots > 64 ||
		typeof maxWait !== "number" || !Number.isFinite(maxWait) || maxWait < 0 || maxWait > MAX_WAIT_SECONDS)
		throw new Error(`invalid heavy-work config: slots must be 1..64 and max_wait_s must be 0..${MAX_WAIT_SECONDS}`);
	if (observer !== "sbh" && observer !== "statfs" && observer !== "auto")
		throw new Error(`invalid heavy-work config: disk_observer must be "sbh", "statfs" or "auto": ${path}`);
	if (floor !== null && (typeof floor !== "number" || !Number.isFinite(floor) || floor < 0 || floor > 50))
		throw new Error(`invalid heavy-work config: disk_floor_pct must be 0..50: ${path}`);
	if (typeof sbhDeadline !== "number" || !Number.isFinite(sbhDeadline) || sbhDeadline <= 0)
		throw new Error(`invalid heavy-work config: sbh_deadline_s must be positive finite seconds: ${path}`);
	return { slots, max_wait_s: maxWait, disk_observer: override ?? observer, disk_floor_pct: override === "statfs" ? null : floor, sbh_deadline_s: sbhDeadline, runtime_budget_s: runtimeBudgets as Record<string, number>, lane_slots: laneSlots as Record<string, number>, release_load1_max: releaseLoadLimit };
}

/**
 * ADMITFIX1 (ompkit-yqqzg, J-2026-12-17-08): heavy admission keys on measured
 * CPU saturation, not the load1 thread count. The third leg defaults to a live
 * per-core tick sample; tests pin it with OMP_KIT_CPU_BUSY_FAKE.
 */
export function machineLoadBlockReason(load1: number, ncpu: number, cpuBusy: number = sampleCpuBusy()): string | null {
	return loadBlockReason(load1, ncpu, cpuBusy);
}

/**
 * Test-only load injection for planted contention cases. Production never
 * sets OMP_KIT_HEAVY_FAKE_LOAD1; the real one-minute load average applies.
 */
function testFakeLoad(): number | undefined {
	const raw = process.env.OMP_KIT_HEAVY_FAKE_LOAD1;
	if (raw === undefined || raw === "") return undefined;
	const value = Number(raw);
	return Number.isFinite(value) ? value : undefined;
}

/**
 * HEAVYDISK1 (ompkit-fp72.52): disk admission uses the fleet sbh floor.
 * sbh contract: exit 0 healthy, 1 pressure, 2 error. sbhBin is a test seam
 * (fixture PATH shadows the real binary); production always uses "sbh".
 * HEAVYCI1 (ompkit-fp72.117): an observer that cannot run, or answers outside
 * that contract, is a missing prerequisite rather than pressure. Waiting cannot
 * fix it, so admission fails fast with HEAVY_PREREQ_MISSING instead of
 * deferring 75; the disk check is never skipped.
 * HEAVYDEFER1: a deadline expiry is temporary uncertainty, not evidence that an
 * observer is missing. It defers with 75, without admitting or falling back.
 * oq1h.1 (portable default): admission prefers OS-native statfs on the cwd,
 * with sbh as an auto-detected adapter. disk_observer "sbh" keeps the strict
 * contract above byte-for-byte; "statfs" never touches sbh; "auto" (default)
 * takes sbh's 0/1 verdict when sbh resolves on PATH and falls back to statfs
 * when it does not. A statfs failure is unavailable, never healthy.
 */
export const HEAVY_DISK_NEED = "10G";
/** Bytes side of HEAVY_DISK_NEED; keep consistent with the sbh --need flag above. */
export const HEAVY_DISK_NEED_BYTES = 10 * 1024 ** 3;
/** EX_UNAVAILABLE (sysexits.h): a required observer is missing; distinct from the 75 deferral. */
export const HEAVY_PREREQ_MISSING = 69;
export type DiskVerdict = { kind: "ok"; observer: DiskObserver } | { kind: "pressure"; text: string; observer: DiskObserver } | { kind: "unavailable"; text: string; observer: DiskObserver } | { kind: "timeout"; text: string; observer: DiskObserver };
type ObserverTiming = {
	/** Parent-observed Bun.spawn return, never a claim about the child's first instruction. */
	start_boundary: "spawn-return" | null;
	spawn_to_start_ms: number | null;
	start_to_exit_ms: number | null;
	cleanup_ms: number | null;
	/** Epoch milliseconds of the observer answer (or observed spawn failure), before decision/cleanup. */
	answer_observed_at_ms: number;
	total_ms: number;
	deadline_ms: number | null;
};
type ObservedDiskVerdict = DiskVerdict & { timing: ObserverTiming };
/** `statfs: 129.2 GB free (13.6%)` for the cwd, or the reason there is no reading; never throws. */
export function statfsSummary(cwd: string): string {
	const capacity = statfsCapacity(cwd);
	if (capacity === null) return "statfs: no reading";
	return `statfs: ${(capacity.freeBytes / 1024 ** 3).toFixed(1)} GB free (${capacity.freePct.toFixed(1)}%)`;
}
// HEAVYDEFER1: this is a hang guard, not a latency budget. A 15 s diagnostic
// window completed 33 probes at load1 19.30–19.76: spawn-return to first child
// clock median 779.809 ms/max 3090.082 ms; child body median 8.252 ms/max 41.632 ms;
// child-end to observed exit median 1.029 ms/max 1.681 ms. Data:
// var/agent-tmp/heavy-observer-window.79959/observations.jsonl. Four seconds cut
// the startup tail under load 25–40; 30 s guards hangs above that observed tail.
// load.json sbh_deadline_s selects an explicit shorter guard when required.
const SBH_CHECK_DEADLINE_S = 30;

async function sbhVerdict(sbhBin: string, cwd: string, timings: RunTimings, deadlineS: number): Promise<DiskVerdict> {
	let code: number;
	try {
		const result = await run([sbhBin, "check", "--need", HEAVY_DISK_NEED], {
			cwd, deadline_s: deadlineS, grace_s: 0.2, max_output_bytes: 0, timings,
		});
		if (result.timed_out) return { kind: "timeout", text: `sbh check timed out after ${deadlineS}s`, observer: "sbh" };
		if (result.rc === null || result.killed) return { kind: "unavailable", text: "sbh check did not complete", observer: "sbh" };
		code = result.rc;
	} catch {
		return { kind: "unavailable", text: "sbh binary not runnable", observer: "sbh" };
	}
	if (code === 0) return { kind: "ok", observer: "sbh" };
	// MACHINEMEASURES1 (ompkit-774u.9.22): the sbh verdict and the OS reading side by side, so a wedge (sbh pressure
	// while statfs shows free space, 2026-10-25: rc 75 all day at 129 GB free) is visible in the refusal itself.
	if (code === 1) return { kind: "pressure", text: `disk low: sbh check --need ${HEAVY_DISK_NEED} reports pressure; ${statfsSummary(cwd)}`, observer: "sbh" };
	return { kind: "unavailable", text: `sbh check exited ${code}`, observer: "sbh" };
}
export type DiskCapacity = { freeBytes: number; freePct: number };
function statfsCapacity(cwd: string): DiskCapacity | null {
	let stats: { bavail: number; blocks: number; bsize: number };
	try {
		const observed = statfsSync(cwd);
		stats = { bavail: Number(observed.bavail), blocks: Number(observed.blocks), bsize: Number(observed.bsize) };
	} catch {
		return null;
	}
	if (!Number.isFinite(stats.bavail) || !Number.isFinite(stats.blocks) || !Number.isFinite(stats.bsize) ||
		stats.blocks <= 0 || stats.bavail < 0 || stats.bsize <= 0) return null;
	return { freeBytes: stats.bavail * stats.bsize, freePct: Math.min(100, (stats.bavail / stats.blocks) * 100) };
}
/** Pure statfs verdict: capacity in, judgment out. Unit-tested directly with
 * fabricated capacities; production always passes the real statfs reading,
 * so no environment variable can forge a healthy disk. */
export function decideDiskPressure(capacity: DiskCapacity | null, floorPct: number | null): DiskVerdict {
	if (capacity === null) return { kind: "unavailable", text: "no disk observer available", observer: "statfs" };
	if (capacity.freeBytes < HEAVY_DISK_NEED_BYTES) return { kind: "pressure", text: "disk low (statfs)", observer: "statfs" };
	if (floorPct !== null && capacity.freePct < floorPct)
		return { kind: "pressure", text: `disk low (statfs): ${capacity.freePct.toFixed(1)}% free below floor ${floorPct}%`, observer: "statfs" };
	return { kind: "ok", observer: "statfs" };
}
function sbhResolvable(): boolean {
	for (const directory of (process.env.PATH ?? "").split(delimiter)) {
		const candidate = resolve(directory || ".", "sbh");
		try {
			const stat = statSync(candidate);
			if (stat.isFile() && (stat.mode & 0o111) !== 0) return true;
		} catch { /* not here; keep looking */ }
	}
	return false;
}
function observerTiming(started: number, observer: DiskObserver, timings?: RunTimings, deadlineS = SBH_CHECK_DEADLINE_S): ObserverTiming {
	const finished = performance.now();
	const spawning = timings?.spawn_started_ms ?? null;
	const spawned = timings?.started_ms ?? null;
	const exited = timings?.exited_ms ?? null;
	return {
		start_boundary: spawned === null ? null : "spawn-return",
		spawn_to_start_ms: spawning === null || spawned === null ? null : spawned - spawning,
		start_to_exit_ms: spawned === null || exited === null ? null : exited - spawned,
		cleanup_ms: exited === null ? null : finished - exited,
		answer_observed_at_ms: performance.timeOrigin + (exited ?? finished),
		total_ms: finished - started,
		deadline_ms: observer === "sbh" ? deadlineS * 1000 : null,
	};
}

export async function diskVerdict(input?: { config?: HeavyConfig; cwd?: string; sbhBin?: string }): Promise<ObservedDiskVerdict> {
	const started = performance.now();
	const observer = input?.config?.disk_observer ?? "auto";
	const floor = input?.config?.disk_floor_pct ?? null;
	const cwd = input?.cwd ?? process.cwd();
	const sbhBin = input?.sbhBin ?? "sbh";
	const deadlineS = input?.config?.sbh_deadline_s ?? SBH_CHECK_DEADLINE_S;
	let timings: RunTimings | undefined;
	let verdict: DiskVerdict;
	if (observer === "sbh" || (observer === "auto" && sbhResolvable())) {
		timings = { spawn_started_ms: null, started_ms: null, exited_ms: null };
		verdict = await sbhVerdict(sbhBin, cwd, timings, deadlineS);
		if (observer === "auto" && verdict.kind === "unavailable")
			verdict = { ...verdict, text: `${verdict.text} (set disk_observer to "statfs" for OS-native admission)` };
	} else {
		verdict = decideDiskPressure(statfsCapacity(cwd), floor);
	}
	return { ...verdict, timing: observerTiming(started, verdict.observer, timings, deadlineS) };
}

/**
 * HEAVYDEFER1: a separate append-only ledger survives removal (or absence) of
 * the queued job. Read with kitlib readJsonl at $XDG_STATE_HOME/omp-kit/load/
 * observer-refusals.jsonl. The canonical writer locks, completes the line and
 * fsyncs before returning; an append failure propagates and never admits work.
 * Null subprocess boundaries mean no observed process (e.g. missing sbh or statfs).
 */
async function recordObserverRefusal(root: string, job: Pick<HeavyJob, "id" | "label">, phase: "disk-stage" | "precheck" | "admission", verdict: Exclude<ObservedDiskVerdict, { kind: "ok" }>): Promise<void> {
	ensurePrivateDirectory(root);
	await appendJsonl(join(root, "observer-refusals.jsonl"), () => ({
		schema_version: 1, ts: new Date().toISOString(), job_id: job.id, pid: process.pid,
		label: job.label, phase, observer: verdict.observer, kind: verdict.kind, reason: verdict.text,
		load1: loadavg()[0] ?? null, timing: verdict.timing,
	}), { deadline_s: 5, durable: true, state_dir: root });
}

function refuseObserver(verdict: Extract<DiskVerdict, { kind: "unavailable" | "timeout" }>): number {
	if (verdict.kind === "timeout") {
		process.stderr.write(`RESOURCE_DEFERRED: ${verdict.text}; disk state unknown; no command was run\n`);
		process.stderr.write(`deferred: ${verdict.text}\n`);
		return 75;
	}
	process.stderr.write(`heavy: ${verdict.observer} unavailable: ${verdict.text}; disk admission requires ${verdict.observer === "sbh" ? "sbh" : "an observer"}; no command was run\n`);
	return HEAVY_PREREQ_MISSING;
}



function currentRepo(cwd: string): string {
	try {
		const result = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"], { cwd, stdout: "pipe", stderr: "ignore" });
		const root = result.stdout.toString().trim();
		if (result.exitCode === 0 && root) return root;
	} catch { /* Standalone commands are attributed to their working directory. */ }
	return cwd;
}

function validLane(value: string): boolean {
	if (value.length < 1 || value.length > 64) return false;
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		const alphanumeric = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
		if (!alphanumeric && (index === 0 || (code !== 45 && code !== 46 && code !== 95))) return false;
	}
	return true;
}

function validJob(value: unknown): value is HeavyJob {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	return "id" in value && typeof value.id === "string" && "pid" in value && typeof value.pid === "number" && Number.isInteger(value.pid) && value.pid > 0 &&
		"process_start" in value && typeof value.process_start === "string" && normalizeStart(value.process_start) !== "" && "label" in value && typeof value.label === "string" &&
		"repo" in value && typeof value.repo === "string" && "cwd" in value && typeof value.cwd === "string" &&
		"agent" in value && typeof value.agent === "string" && "tmux_pane" in value && typeof value.tmux_pane === "string" &&
		(!("lane" in value) || (typeof value.lane === "string" && validLane(value.lane))) &&
		(!("priority" in value) || value.priority === "release") &&
		(!("nonce" in value) || (typeof value.nonce === "string" && HEAVY_SLOT_NONCE.test(value.nonce))) &&
		(!("nested_of" in value) || (typeof value.nested_of === "string" && value.nested_of !== "")) &&
		"state" in value && (value.state === "queued" || value.state === "running") && "argv" in value && Array.isArray(value.argv) &&
		value.argv.every((item: unknown) => typeof item === "string") && "queued_at" in value && typeof value.queued_at === "string";
}

const PPID_OPTIONS = { deadline_s: 10, max_output_bytes: 256, env: { LC_ALL: "C", PATH: "/usr/bin:/bin" } };

/** The live parent pid of `pid`, or null when ps cannot read it. */
async function parentPid(pid: number): Promise<number | null> {
	try {
		const result = await run(["ps", "-o", "ppid=", "-p", String(pid)], PPID_OPTIONS);
		if (result.timed_out || result.rc !== 0) return null;
		const text = new TextDecoder().decode(result.stdout).trim();
		if (!/^[0-9]+$/.test(text)) return null;
		const value = Number(text);
		return Number.isSafeInteger(value) && value > 0 && value !== pid ? value : null;
	} catch { return null; }
}

/** True when `pid` is a strict ancestor of `caller`, walking the live process table (bounded). */
async function isAncestorOf(pid: number, caller: number): Promise<boolean> {
	let cursor = caller;
	for (let hop = 0; hop < 64; hop++) {
		const parent = await parentPid(cursor);
		if (parent === null || parent <= 1) return false;
		if (parent === pid) return true;
		cursor = parent;
	}
	return false;
}

/**
 * HEAVYNEST1: the admitted parent slot this caller proves it descends from, or null.
 * The ledger is the authority, never the environment: the record must still be running, the nonce
 * must match, the parent must actually hold one of the machine's global slots, and its recorded
 * incarnation must be a live process this caller descends from.
 */
export async function inheritedSlot(stateRoot: string, raw: string | undefined, caller: number, requestedLane?: string): Promise<HeavyJob | null> {
	if (raw === undefined || raw === "") return null;
	const match = HEAVY_SLOT_TOKEN.exec(raw);
	if (!match) return null;
	const id = match[1]!;
	const nonce = match[2]!;
	let record: unknown;
	try { record = JSON.parse(readFileSync(join(stateRoot, "jobs", `${id}.json`), "utf8")); }
	catch { return null; }
	if (!validJob(record) || record.id !== id || record.state !== "running") return null;
	// A lane-exempt parent (remote-verdict) takes no global slot, so it has none to lend; a nested
	// caller that asks for a lane may ride only the very lane its parent already holds.
	if (!holdsGlobalSlot(record)) return null;
	if (requestedLane !== undefined && record.lane !== requestedLane) return null;
	if (record.nonce !== nonce) return null;
	const holder = { pid: record.pid, start: record.process_start };
	if ((await probeIncarnation(holder)).state !== "live") return null;
	if (!(await isAncestorOf(record.pid, caller))) return null;
	// A pid can be reused while the walk runs; the recorded incarnation must still be the live one.
	if ((await probeIncarnation(holder)).state !== "live") return null;
	return record;
}

function heavyStateRoot(): string {
	return join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "omp-kit", "load");
}

/** Read-only proof of a live ancestor slot with the requested label and, if specified, priority. */
export async function hasInheritedHeavyLease(label: string, priority?: HeavyJob["priority"]): Promise<boolean> {
	const lease = await inheritedSlot(heavyStateRoot(), process.env[HEAVY_SLOT_ENV], process.pid);
	return lease?.label === label && (priority === undefined || lease.priority === priority);
}

async function readJobs(directory: string): Promise<HeavyJob[]> {
	const jobs: HeavyJob[] = [];
	for (const name of readdirSync(directory).filter((item) => item.endsWith(".json")).sort()) {
		const path = join(directory, name);
		let value: unknown;
		try { value = JSON.parse(readFileSync(path, "utf8")); }
		catch (error) { throw new Error(`cannot read heavy-work ledger ${name}: ${error instanceof Error ? error.message : String(error)}`); }
		if (!validJob(value)) throw new Error(`invalid heavy-work ledger ${name}; refusing admission`);
		// Reclaimable only when kitlib proc proves the incarnation dead, reused or a zombie; unknown is kept.
		if (isDead(await probeIncarnation({ pid: value.pid, start: value.process_start }))) {
			unlinkSync(path);
			continue;
		}
		jobs.push(value);
	}
	return jobs;
}

type LockOwner = { pid: number; process_start: string };
/** True when two records name the same process incarnation. */
const sameOwner = (a: LockOwner, b: LockOwner): boolean => a.pid === b.pid && normalizeStart(a.process_start) === normalizeStart(b.process_start);

function parseOwner(text: string): LockOwner | null {
	let value: unknown;
	try { value = JSON.parse(text); } catch { return null; }
	if (typeof value !== "object" || value === null || Array.isArray(value) || !("pid" in value) || !("process_start" in value)) return null;
	return typeof value.pid === "number" && Number.isInteger(value.pid) && value.pid > 0 && typeof value.process_start === "string" && normalizeStart(value.process_start) !== ""
		? { pid: value.pid, process_start: value.process_start }
		: null;
}

function readOwnerFile(file: string): LockOwner | null {
	try { return parseOwner(readFileSync(file, "utf8")); } catch { return null; }
}

/** HEAVYLOCK1: the lock has two shapes. This release publishes a regular FILE holding the owner JSON
 * (hard-linked into place, which cannot replace); a release before it published a DIRECTORY holding
 * owner.json. Both are read, so a lock left by either version is judged, never mistaken for free. */
function readLockOwner(path: string): LockOwner | null {
	let info;
	try { info = lstatSync(path); } catch { return null; }
	if (info.isSymbolicLink()) return null;
	if (info.isFile()) return readOwnerFile(path);
	if (info.isDirectory()) return readOwnerFile(join(path, "owner.json"));
	return null;
}

/** Every name in a lock directory that is a staged owner a writer left behind, or null when
 * the directory holds anything else (a live owner, foreign debris): never reclaimed then. */
function stagedOwnerNames(entries: readonly string[]): string[] | null {
	if (entries.length === 0) return null;
	return entries.every((name) => LOCK_OWNER_TEMP.test(name)) ? [...entries] : null;
}

/** What a lock path says about its holder: a proven owner, nothing provable, or nobody there. */
export type LockVerdict = "reclaimed" | "owned" | "unowned" | "absent";

/** dev+ino of whatever object occupies the lock path now; null when nothing does. */
function lockIdentity(path: string): { dev: number; ino: number } | null {
	try { const info = lstatSync(path); return { dev: info.dev, ino: info.ino }; }
	catch { return null; }
}

/** HEAVYLOCK1: the interleave point a test uses to force an order between a reclaim's re-read and its
 * removal. Production passes nothing, so the seam costs one undefined check. */
export interface ReclaimSeam { beforeRemove?(): void | Promise<void> }

/** Serializes reclaimers with a kernel flock (kitlib `privateLock`: released by the kernel when the
 * holder dies, so it can never strand, unlike the lock it guards) and proves, immediately before
 * acting, that the path still holds the object that was read: same inode, same dead owner. Without
 * that proof two reclaimers could each see the dead lock, one could unlink it, a live holder could
 * link in, and the other's unlink would then remove the live holder. */
async function underReclaimLock(path: string, seam: ReclaimSeam, verify: () => boolean, act: () => void): Promise<LockVerdict> {
	let lock;
	try {
		lock = tryPrivateLock({ namespace: "heavy-lock-reclaim", path }, { state_dir: dirname(path) });
	} catch (error) {
		// A lock that cannot be taken means no proof of exclusivity, so nothing is removed; a
		// programming error (a bad namespace, an unsupported platform) stays loud.
		if (error instanceof PrivateLockError) return "owned";
		throw error;
	}
	// Another reclaimer is mid-removal; the lock is still there, so this attempt defers rather than waits.
	if (lock === null) return "owned";
	try {
		const before = lockIdentity(path);
		if (before === null) return "absent";
		if (!verify()) return "owned";
		await seam.beforeRemove?.();
		const after = lockIdentity(path);
		if (after === null || after.dev !== before.dev || after.ino !== before.ino) return "owned";
		if (!verify()) return "owned";
		act();
		return "reclaimed";
	} catch { return "owned"; }
	finally { lock.release(); }
}

/** HEAVYLOCK1 reclaim, under the same proof the owner path uses: a directory whose only entries are
 * staged owners of dead writers was stranded by a release that made the directory visible before its
 * owner.json existed. A live or unknown writer, or any other entry, keeps the lock. */
async function reclaimStagedOwners(path: string, names: readonly string[], seam: ReclaimSeam): Promise<LockVerdict> {
	const staged: Array<{ name: string } & LockOwner> = [];
	for (const name of names) {
		const record = readOwnerFile(join(path, name));
		// An unreadable staged owner is a writer mid-write (older releases created the temp before its
		// bytes existed), so it is a live claim, not proof of death.
		if (!record) return "owned";
		if (!isDead(await probeIncarnation({ pid: record.pid, start: record.process_start }))) return "owned";
		staged.push({ name, pid: record.pid, process_start: record.process_start });
	}
	// Re-read each staged owner before acting: a file rewritten since the probe is not ours to delete.
	const unchanged = (): boolean => staged.every((item) => {
		const current = readOwnerFile(join(path, item.name));
		return current !== null && sameOwner(current, item);
	});
	return underReclaimLock(path, seam, unchanged, () => {
		for (const item of staged) unlinkSync(join(path, item.name));
		rmdirSync(path);
	});
}

/** Removes a dead owner's lock in either shape, under the reclaim lock and only while the path still
 * holds the very object whose owner was read. */
async function removeLockedPath(path: string, before: LockOwner, seam: ReclaimSeam): Promise<LockVerdict> {
	const unchanged = (): boolean => {
		const current = readLockOwner(path);
		return current !== null && sameOwner(current, before);
	};
	return underReclaimLock(path, seam, unchanged, () => {
		const info = lstatSync(path);
		if (info.isFile()) unlinkSync(path);
		else { unlinkSync(join(path, "owner.json")); rmdirSync(path); }
	});
}

function inspectUnreadableLock(path: string, before: { dev: number; ino: number }): LockVerdict {
	try {
		const current = lstatSync(path);
		// A different inode is a new lock, not evidence about the one whose owner read failed.
		return current.dev === before.dev && current.ino === before.ino ? "unowned" : "owned";
	} catch (error) {
		return errorCode(error) === "ENOENT" ? "absent" : "unowned";
	}
}

/** Classifies a held lock, reclaiming only what incarnation proves dead. An empty or unreadable lock
 * that still exists has no provable holder: it is `unowned`, never reclaimed on age. A holder that
 * releases during inspection is normal contention; the acquisition loop must try again. */
export async function reclaimStaleLock(path: string, seam: ReclaimSeam = {}): Promise<LockVerdict> {
	let info;
	try { info = lstatSync(path); } catch (error) { return errorCode(error) === "ENOENT" ? "absent" : "unowned"; }
	if (info.isSymbolicLink()) return "unowned";
	const owner = readLockOwner(path);
	if (owner) {
		if (!isDead(await probeIncarnation({ pid: owner.pid, start: owner.process_start }))) return "owned";
		return removeLockedPath(path, owner, seam);
	}
	if (!info.isDirectory()) return inspectUnreadableLock(path, info);
	let entries: string[];
	try { entries = readdirSync(path); } catch { return inspectUnreadableLock(path, info); }
	const names = stagedOwnerNames(entries);
	if (names === null) return inspectUnreadableLock(path, info);
	return reclaimStagedOwners(path, names, seam);
}

/** Removes a staging entry this function created, in either shape; never recurses into anything else. */
function discardStaging(staging: string): void {
	try {
		const info = lstatSync(staging);
		if (info.isDirectory()) {
			try { unlinkSync(join(staging, "owner.json")); } catch { /* A partial stage has no owner file. */ }
			rmdirSync(staging);
		} else unlinkSync(staging);
	} catch { /* Leftover stage entries are swept by age, never fatal. */ }
}

/** Publishes the lock by hard-linking a fully written staging FILE into place. `link(2)` is atomic
 * and never replaces: it fails EEXIST whether the target is an older release's directory or a newer
 * file, so two writers — of either version — exclude each other with no check-then-act window. */
function publishLock(path: string, owner: LockOwner): "published" | "held" | "retry" {
	const staging = `${path}${LOCK_STAGING_PREFIX}${owner.pid}-${randomUUID().slice(0, LOCK_STAGING_HEX)}`;
	try {
		writeFileSync(staging, `${JSON.stringify(owner)}\n`, { mode: 0o600, flag: "wx" });
	} catch (error) {
		// A name collision costs one retry; anything else is a real failure.
		if (errorCode(error) === "EEXIST") return "retry";
		throw error;
	}
	try {
		linkSync(staging, path);
		return "published";
	} catch (error) {
		const code = errorCode(error);
		if (code === "EEXIST") return "held";
		if (code === "ENOENT") return "retry";
		throw error;
	} finally {
		try { unlinkSync(staging); } catch { /* Swept as a leftover if it outlives us. */ }
	}
}

/** Older releases left a staging entry behind when a writer died between its creation and its link.
 * Such an entry is inert (nothing reads it), so the sweep is bounded by age and best effort — and by
 * name: only the exact shape this code generates is ever touched. */
function sweepAbandonedStaging(path: string): void {
	const parent = dirname(path);
	let entries: string[];
	try { entries = readdirSync(parent); } catch { return; }
	const prefix = `${basename(path)}${LOCK_STAGING_PREFIX}`;
	const cutoff = Date.now() - LOCK_STAGING_MAX_AGE_MS;
	for (const name of entries) {
		if (!name.startsWith(prefix) || !LOCK_STAGING_NAME.test(name.slice(basename(path).length))) continue;
		const staging = join(parent, name);
		try { if (statSync(staging).mtimeMs > cutoff) continue; } catch { continue; }
		discardStaging(staging);
	}
}

async function acquireLock(path: string, owner: LockOwner, deadline: number, noWait: boolean): Promise<"acquired" | "busy" | "unowned"> {
	while (true) {
		const attempt = publishLock(path, owner);
		if (attempt === "published") return "acquired";
		if (attempt === "held") {
			const verdict = await reclaimStaleLock(path);
			if (verdict === "reclaimed" || verdict === "absent") continue;
			// A lock nobody can prove a holder for is reported, never waited out: no deadline heals it.
			if (verdict === "unowned") return "unowned";
		}
		if (noWait || Date.now() >= deadline) return "busy";
		await Bun.sleep(Math.min(LOCK_POLL_MS, Math.max(1, deadline - Date.now())));
	}
}

function releaseLock(path: string, owner: LockOwner): void {
	const current = readLockOwner(path);
	if (!current || !sameOwner(current, owner)) return;
	try {
		let info;
		try { info = lstatSync(path); } catch { info = null; }
		if (info?.isFile()) unlinkSync(path);
		else if (info?.isDirectory()) { unlinkSync(join(path, "owner.json")); rmdirSync(path); }
	} catch { /* A stale lock is reclaimed by the next bounded admission attempt. */ }
	sweepAbandonedStaging(path);
}

function writeJob(directory: string, job: HeavyJob): void {
	atomicReplaceBytes(join(directory, `${job.id}.json`), Buffer.from(`${JSON.stringify(job)}\n`), { mode: 0o600, durability: "none" });
}

/** The ledger row `id` names, or null when it is absent or unreadable. */
function readJob(directory: string, id: string): HeavyJob | null {
	try {
		const value: unknown = JSON.parse(readFileSync(join(directory, `${id}.json`), "utf8"));
		return validJob(value) && value.id === id ? value : null;
	} catch { return null; }
}

function removeJob(directory: string, id: string): void {
	try { unlinkSync(join(directory, `${id}.json`)); }
	catch (error) { if (errorCode(error) !== "ENOENT") throw error; }
}


/**
 * VERDICTSLOT1: lanes whose command runs its work on remote workers. A job in one of these lanes serializes
 * on its own lane (lane_slots, default 1) but takes none of the machine's global slots and never
 * waits for one, and its running holder leaves every global slot to local work.
 */
const GLOBAL_EXEMPT_LANES: readonly string[] = ["remote-verdict"];

/** True when this job asks for one of the machine's global slots (a lane-exempt job takes none). */
function holdsGlobalSlot(job: HeavyJob): boolean {
	return job.lane === undefined || !GLOBAL_EXEMPT_LANES.includes(job.lane);
}

/** The fields of a parent row that decide whether it can lend its slot. */
export type SlotLender = { id: string; pid: number; process_start: string; state: "queued" | "running"; lane?: string };

/**
 * HEAVYNEST1: positive proof that `parent` may lend its slot to a nested row. It is never true
 * without a live recorded incarnation — an unreadable (unknown) liveness read lends nothing, and an
 * unknown read is never treated as an observed death either — and never true for a parent that holds
 * no global slot, is not running, or holds another lane. `probe` is a test seam; production omits it.
 */
export function parentLendsSlot(
	parent: SlotLender | null,
	nested_of: string | undefined,
	lane: string | undefined,
	probe: (pid: number, start: string) => ProbeState = (pid, start) => probeIncarnationSync({ pid, start }).state,
): boolean {
	if (parent === null || nested_of === undefined || parent.id !== nested_of) return false;
	if (parent.state !== "running") return false;
	if (parent.lane !== undefined && GLOBAL_EXEMPT_LANES.includes(parent.lane)) return false;
	if (lane !== undefined && parent.lane !== lane) return false;
	return probe(parent.pid, parent.process_start) === "live";
}

/** Nested rows that still ride a named parent which positively holds a slot. Once the parent is
 * released, reaped, unreadable or no longer live, the nested row is no longer exempt. */
function exemptNestedRows(jobs: readonly HeavyJob[]): Set<string> {
	const exempt = new Set<string>();
	// The candidate's own row is still queued when this decides its admission, so the row's state
	// does not matter here: only the parent's does.
	for (const job of jobs) {
		if (job.nested_of === undefined) continue;
		if (parentLendsSlot(jobs.find((entry) => entry.id === job.nested_of) ?? null, job.nested_of, job.lane)) exempt.add(job.id);
	}
	return exempt;
}

function countsGlobally(job: HeavyJob, exempt: ReadonlySet<string>): boolean {
	// A nested job rides its parent's slot; counting it would charge the machine twice. The exemption
	// ends with the parent row, so a nested child that outlives its parent occupies a slot again.
	if (exempt.has(job.id)) return false;
	return holdsGlobalSlot(job);
}

function laneCapacity(config: HeavyConfig, lane: string): number {
	const slots = config.lane_slots;
	return slots && Object.hasOwn(slots, lane) ? slots[lane] ?? 1 : 1;
}

/** Running rows that occupy `lane`. A nested row covered by its parent occupies none: the parent
 * already holds the lane for the pair, so counting both would charge the lane twice. */
function laneHolders(running: readonly HeavyJob[], lane: string, exempt: ReadonlySet<string>): HeavyJob[] {
	return running.filter((job) => job.lane === lane && !exempt.has(job.id));
}

function holderDescription(job: HeavyJob): string {
	const age = job.started_at ? `${Math.max(0, (Date.now() - Date.parse(job.started_at)) / 1000).toFixed(1)}s` : "unknown";
	return `${job.label}@${job.repo}[${job.agent}; pane=${job.tmux_pane || "none"}; pid=${job.pid}; held=${age}]`;
}

function jobLoadBlockReason(load: MachineLoad, config: HeavyConfig, priority: HeavyJob["priority"]): string | null {
	if (process.env.GITHUB_ACTIONS === "true") return null;
	const normal = machineLoadBlockReason(load.load1, load.ncpu, load.cpuBusy);
	if (priority !== "release" || normal === "machine load unavailable") return normal;
	const limit = config.release_load1_max ?? RELEASE_LOAD_LIMIT;
	return load.load1 >= limit ? `LOAD1 ${load.load1.toFixed(2)} reaches release ceiling ${limit.toFixed(2)}` : null;
}

function compareQueuedJobs(left: HeavyJob, right: HeavyJob): number {
	return Number(right.priority === "release") - Number(left.priority === "release") ||
		left.queued_at.localeCompare(right.queued_at) || left.id.localeCompare(right.id);
}

function admissionReason(jobs: readonly HeavyJob[], id: string, config: HeavyConfig, load: MachineLoad): string | null {
	const own = jobs.find((job) => job.id === id);
	const exempt = exemptNestedRows(jobs);
	const loadReason = jobLoadBlockReason(load, config, own?.priority);
	if (loadReason) return loadReason;
	// HEAVYNEST1: a nested job still riding its parent's admitted slot needs no slot, lane or pane
	// gate of its own — but the machine load ceiling above applies to it exactly as to any caller.
	// It stops riding the moment that parent row is released (see exemptNestedRows).
	if (own !== undefined && exempt.has(own.id)) return null;
	const running = jobs.filter((job) => job.state === "running");
	if (own?.lane) {
		const holders = laneHolders(running, own.lane, exempt);
		const slots = laneCapacity(config, own.lane);
		if (holders.length >= slots) return `lane ${own.lane}: all ${slots} slot${slots === 1 ? " is" : "s are"} occupied; holders=${holders.map(holderDescription).join(", ")}`;
	}
	const allQueued = jobs.filter((job) => job.state === "queued" &&
		(job.priority === own?.priority || !jobLoadBlockReason(load, config, job.priority))).sort(compareQueuedJobs);
	if (own && !countsGlobally(own, exempt)) {
		// A global-exempt lane waits only for its own lane's holders and queue head, never for a global slot.
		const head = allQueued.find((job) => job.lane === own.lane);
		return head?.id === id ? null : head ? `queued behind ${head.label} (${head.repo}) in lane ${own.lane}` : "waiting for an available slot";
	}
	const counted = running.filter((job) => countsGlobally(job, exempt));
	if (counted.length >= config.slots) return `all ${config.slots} heavy-work slot${config.slots === 1 ? " is" : "s are"} occupied`;
	// A full lane must not strand other lanes (or unlaned work) behind its queue head; exempt lanes never take a global slot.
	const eligible = allQueued.filter((job) => countsGlobally(job, exempt)).find((job) =>
		(!job.tmux_pane || !counted.some((active) => active.tmux_pane === job.tmux_pane)) &&
		(!job.lane || laneHolders(running, job.lane, exempt).length < laneCapacity(config, job.lane)));
	if (eligible?.id === id) return null;
	const paneJob = own?.tmux_pane ? counted.find((job) => job.tmux_pane === own.tmux_pane) : undefined;
	if (paneJob) return `pane already has running job ${paneJob.label} (${paneJob.repo})`;
	return eligible ? `queued behind ${eligible.label} (${eligible.repo})` : "waiting for an available slot";
}

function statusLine(jobs: readonly HeavyJob[], id: string, reason: string): string {
	const active = jobs.filter((job) => job.state === "running");
	const running = active.length ? active.map((job) => `${job.label}@${job.repo}[${job.agent}; pane=${job.tmux_pane || "none"}]`).join(", ") : "none";
	const queued = jobs.filter((job) => job.state === "queued").sort(compareQueuedJobs);
	const position = queued.findIndex((job) => job.id === id) + 1;
	return `heavy: queue position ${position}; running=${running}; waiting: ${reason}`;
}


/** Diagnose before any retry or --no-wait refusal. Only expired, incarnation-bound kit children may be stopped. */
async function diagnoseLoadAdmission(stateRoot: string, jobs: readonly HeavyJob[], load: MachineLoad): Promise<void> {
	const census = censusLoad({ stateRoot, jobs, machine: load });
	// censusLoad already orders exceptional findings before active work, then by CPU.
	writeLoadDiagnostic(load, census);
	writeCensus(stateRoot, census);
	for (const job of jobs) {
		if (job.state !== "running" || job.pid === process.pid || !job.started_at ||
			!Number.isSafeInteger(job.max_runtime_s) || job.max_runtime_s! <= 0) continue;
		const elapsed = (Date.now() - Date.parse(job.started_at)) / 1000;
		if (!Number.isFinite(elapsed) || elapsed <= job.max_runtime_s!) continue;
		// Ledger custody plus start identity, never an age, command-name or bare-pid kill.
		const path = join(stateRoot, "jobs", `${job.id}.json`);
		let current: HeavyJob;
		try { current = JSON.parse(readFileSync(path, "utf8")); } catch { continue; }
		if (current.pid !== job.pid || current.process_start !== job.process_start || current.state !== "running" ||
			current.started_at !== job.started_at || current.max_runtime_s !== job.max_runtime_s) continue;
		if ((await probeIncarnation({ pid: job.pid, start: job.process_start })).state !== "live") continue;
		try {
			process.kill(safePid(job.pid), "SIGTERM");
			process.stderr.write(`LOAD_ACTION stopped-expired-kit-job pid=${job.pid} budget_s=${job.max_runtime_s}\n`);
		} catch (error) {
			process.stderr.write(`LOAD_ACTION stop-failed pid=${job.pid}: ${String(error)}\n`);
		}
	}
	process.stderr.write("LOAD_ACTION new kit work remains queued; foreign and unbudgeted processes require their named owner; no command runs above the load limit\n");
}

export async function runHeavy(command: readonly string[], options: { label?: string; lane?: string; noWait: boolean; diskObserver?: string; maxRuntime?: string; priority?: string }): Promise<number> {
	if (command.length === 0 || !command[0]) {
		process.stderr.write("heavy: expected `omp-kit heavy [--priority release] [--label LABEL] [--lane NAME] [--no-wait] [--max-runtime SECONDS] [--disk-observer statfs|sbh|auto] -- <command...>`\n");
		return 2;
	}
	if (options.priority !== undefined && options.priority !== "release") {
		process.stderr.write("heavy: --priority must be release; no command was run\n");
		return 2;
	}
	if (options.lane !== undefined && !validLane(options.lane)) {
		process.stderr.write("heavy: --lane must be 1..64 ASCII letters, digits, dots, underscores or hyphens, starting with a letter or digit; no command was run\n");
		return 2;
	}
	const flagRuntime = options.maxRuntime === undefined ? undefined : Number(options.maxRuntime);
	if (flagRuntime !== undefined && (!Number.isSafeInteger(flagRuntime) || flagRuntime <= 0)) {
		process.stderr.write("heavy: --max-runtime must be positive integer seconds; no command was run\n");
		return 2;
	}
	const envObserver = process.env.OMP_KIT_DISK_OBSERVER;
	const envOverride = envObserver === undefined || envObserver === "" ? undefined : envObserver;
	// SAVEFIRST1 (ompkit-774u.16): OMP_KIT_DISK_OBSERVER is the ambient form of
	// --disk-observer for callers that cannot take a flag (ladder.sh heavy calls
	// nested inside a save). Precedence: flag, then env, then load.json. An invalid
	// env value refuses loudly (exit 2), never silently changes admission.
	const override = options.diskObserver ?? envOverride;
	if (override !== undefined && !DISK_OBSERVERS.includes(override as DiskObserver)) {
		const source = options.diskObserver !== undefined ? "--disk-observer" : "OMP_KIT_DISK_OBSERVER";
		process.stderr.write(`heavy: ${source} must be "statfs", "sbh" or "auto", got "${override}"; no command was run\n`);
		return 2;
	}
	// RELFAILFAST1 (ompkit-fp72.120.16.104, Joshua J-2026-11-03-34): OMP_KIT_HEAVY_MAX_WAIT_S caps the queue wait for a
	// caller whose own budget is shorter than the default. The release's packaged ladder had a 900 s test budget against
	// the 900 s default queue wait, so a held queue surfaced only as that test's timeout. It only lowers the wait; a value
	// that is not 0-9999 whole seconds refuses loudly (exit 2), never silently changes admission.
	const envMaxWait = process.env.OMP_KIT_HEAVY_MAX_WAIT_S;
	let waitCapS: number | null = null;
	if (envMaxWait !== undefined && envMaxWait !== "") {
		if (!/^[0-9]{1,4}$/.test(envMaxWait)) {
			process.stderr.write(`heavy: OMP_KIT_HEAVY_MAX_WAIT_S must be whole seconds 0..9999, got "${envMaxWait}"; no command was run\n`);
			return 2;
		}
		waitCapS = Number(envMaxWait);
	}
	const cwd = process.cwd();
	const id = randomUUID();
	const label = options.label || basename(command[0] ?? "heavy");
	const stateRoot = heavyStateRoot();
	// HEAVYNEST1: resolve any inherited slot token against the parent's live ledger record before
	// anything else. Only a caller that proves it descends from an admitted, still-running holder
	// reuses that slot; every other caller (forged env, dead holder, released slot) admits normally.
	const inherited = await inheritedSlot(stateRoot, process.env[HEAVY_SLOT_ENV], process.pid, options.lane);
	// A caller-selected statfs observer makes the physical 10 GiB verdict
	// authoritative; the later check still refuses low or unavailable capacity.
	const stageStarted = performance.now();
	const staged = admitDiskWork("heavy", cwd, { allowLowPercentForStatfs: override === "statfs" });
	if (!staged.allowed) {
		await recordObserverRefusal(stateRoot, { id, label }, "disk-stage", {
			kind: staged.code === "DISK_OBSERVER_UNAVAILABLE" ? "unavailable" : "pressure",
			observer: "statfs", text: staged.code, timing: observerTiming(stageStarted, "statfs"),
		});
		process.stdout.write(`${staged.code}\n`);
		return staged.code === "DISK_OBSERVER_UNAVAILABLE" ? HEAVY_PREREQ_MISSING : 10;
	}
	const observerOverride = override as DiskObserver | undefined;
	let config: HeavyConfig;
	let storage: { jobs: string; lock: string };
	try {
		config = loadConfig(observerOverride);
		storage = ensureStorage(stateRoot);
	} catch (error) {
		process.stderr.write(`heavy: ${error instanceof Error ? error.message : String(error)}\n`);
		return 2;
	}
	const ownStart = (await incarnation(process.pid))?.start;
	if (!ownStart) {
		process.stderr.write("heavy: cannot establish this process start identity; no command was run\n");
		return 2;
	}
	const owner = { pid: process.pid, process_start: ownStart };
	const nonce = randomBytes(16).toString("hex");
	// HEAVYNEST1: a nested job keeps its parent's lane, so while the parent is gone but the nested
	// child still runs, that lane stays occupied and its neighbours keep queueing.
	const lane = inherited === null ? options.lane : inherited.lane;
	// The parent's live, incarnation-bound record is the authority for inherited priority.
	const priority = inherited === null ? options.priority : inherited.priority;
	// HEAVYNEST1: the child inherits its parent's slot token as an environment assignment carried in
	// its own argv, so the spawn call below keeps the exact line text the kitlib ratchet already
	// allows. `env` execs the command in place, so its pid, niceness, stdio and signal handling are
	// unchanged; the ledger still records the command, never the assignment.
	const argv = ["env", `${HEAVY_SLOT_ENV}=${id}.${nonce}`, ...command];
	const queuedAt = new Date().toISOString();
	const job: HeavyJob = {
		id, pid: process.pid, process_start: ownStart, label,
		repo: currentRepo(cwd), cwd, agent: process.env.AGENT_NAME ?? process.env.OMP_AGENT_NAME ?? "unknown",
		tmux_pane: process.env.TMUX_PANE ?? "", argv: [...command], state: "queued", queued_at: queuedAt,
		nonce,
		// A nested job rides its parent's slot and keeps that parent's lane while it runs.
		...(inherited === null ? {} : { nested_of: inherited.id }),
		...(lane === undefined ? {} : { lane }),
		...(priority === undefined ? {} : { priority }),
	};
	const declared = Object.hasOwn(labelBudgets, job.label) ? labelBudgets[job.label as keyof typeof labelBudgets] : undefined;
	const configured = Object.hasOwn(config.runtime_budget_s ?? {}, job.label) ? config.runtime_budget_s?.[job.label] : undefined;
	const runtimeSeconds = flagRuntime ?? configured ?? declared?.seconds;
	const runtimeSource = flagRuntime !== undefined ? "flag --max-runtime" :
		configured !== undefined ? `label table load.json runtime_budget_s.${job.label}` :
		declared ? `label table config/heavy-labels.json (${declared.source})` : "none";
	// HEAVYCI1: a missing observer fails now, before queueing or waiting on the
	// state mutex, whatever load and slots say. This reading only decides that;
	// admission below observes the disk again inside the mutex, because a
	// reading taken before a lock wait can be stale (QuietBadger AM57798).
	const precheck = await diskVerdict({ config, cwd });
	if (precheck.kind !== "ok") await recordObserverRefusal(stateRoot, job, "precheck", precheck);
	if (precheck.kind === "unavailable" || precheck.kind === "timeout") return refuseObserver(precheck);
	// SAVEFIRST1: explicit statfs pressure is the physical floor, not retryable queue contention.
	if (precheck.kind === "pressure" && observerOverride === "statfs") {
		process.stderr.write(`heavy: REFUSED reason=DISK_BELOW_FLOOR need=${HEAVY_DISK_NEED} need_bytes=${HEAVY_DISK_NEED_BYTES} observer=statfs path=${cwd}: ${precheck.text}; free at least 10 GiB and retry; no command was run\n`);
		return 1;
	}

	const waitSeconds = priority === "release" ? RELEASE_WAIT_SECONDS : config.max_wait_s;
	const waitBudgetS = waitCapS === null ? waitSeconds : Math.min(waitSeconds, waitCapS);
	// WAITBUDGET1 (ompkit-yqqzg, 2026-12-17): max_wait_s bounds WAITING for admission, not the
	// caller's own admission work. A loaded host spends seconds inside the first attempt (ps
	// ledger reads, the disk verdict, the CPU-saturation sample); starting the clock at process
	// start let that work spend the whole budget and refuse a free slot with 75 (measured: two
	// heavy.test.ts rows failed at 11435 ms = 10 s probe + 1 s budget under gate load). The
	// clock starts at the first deferral, so a first attempt that can admit always admits.
	// A zero budget is the SCANNERADMIT contract: never start, and name the expired admission
	// deadline. A positive budget starts its clock at the first deferral below.
	let waitDeadline: number | null = waitBudgetS <= 0 ? Date.now() : null;
	let nextStatus = 0;
	let nextDiagnosis = 0;
	let signal: HeavySignal | null = null;
	let child: HeavyChild | undefined;
	let childStartedAt = 0;
	let rowCreated = false;
	const onSignal = (name: HeavySignal) => {
		signal = name;
		if (child) {
			try { child.kill(name); } catch { /* The child may have exited between the event and kill. */ }
		}
	};
	const onInterrupt = () => onSignal("SIGINT");
	const onTerminate = () => onSignal("SIGTERM");
	process.on("SIGINT", onInterrupt);
	process.on("SIGTERM", onTerminate);
	try {
		while (true) {
			if (rowCreated && waitDeadline !== null && Date.now() >= waitDeadline) {
				await removeQueuedJob(storage, job.id, owner);
				process.stderr.write("RESOURCE_DEFERRED: queue timeout\n");
				process.stderr.write("deferred: queue timeout\n");
				return 75;
			}
			if (signal) {
				if (rowCreated) await removeQueuedJob(storage, job.id, owner);
				return SIGNAL_EXIT_CODES[signal] ?? 1;
			}
			if (rowCreated) {
				// A waiting job re-reads the disk settings each poll, so a config change reaches it before
				// its deadline (2026-10-18: one stale job held the queue head for 900 s). Slots and the
				// wait deadline stay as first read.
				const fresh = loadConfig(observerOverride);
				config = { ...config, disk_observer: fresh.disk_observer, disk_floor_pct: fresh.disk_floor_pct, sbh_deadline_s: fresh.sbh_deadline_s };
			}
			const acquired = await acquireLock(storage.lock, owner, waitDeadline ?? Date.now() + waitBudgetS * 1000, options.noWait);
			// HEAVYLOCK1: a lock with no provable holder cannot be waited out — no deadline makes it
			// readable — so it is refused by name for the doctor and the chief instead of a silent 75.
			if (acquired === "unowned") {
				process.stderr.write(`heavy: REFUSED reason=HEAVY_LOCK_UNOWNED path=${storage.lock}: the heavy queue lock exists but holds no provable owner, so no holder can be proven dead; remove it by hand only if no heavy process is running\n`);
				return 1;
			}
			if (acquired !== "acquired") {
				const reason = options.noWait ? "state lock is busy" : "timed out waiting for the state lock";
				process.stderr.write(`RESOURCE_DEFERRED: ${reason}\n`);
				process.stderr.write(`deferred: ${reason}\n`);
				return 75;
			}
			let waitingJobs: HeavyJob[] = [];
			let reason: string | null = null;
			let observerFailure: Extract<DiskVerdict, { kind: "unavailable" | "timeout" }> | null = null;
			let load: MachineLoad;
			try {
				waitingJobs = await readJobs(storage.jobs);
				if (!waitingJobs.some((entry) => entry.id === id)) {
					writeJob(storage.jobs, job);
					rowCreated = true;
					waitingJobs = [...waitingJobs, job];
				}
				load = { load1: testFakeLoad() ?? loadavg()[0] ?? Number.NaN, ncpu: cpus().length, cpuBusy: sampleCpuBusy() };
				reason = admissionReason(waitingJobs, id, config, load);
				if (!reason) {
					const disk = await diskVerdict({ config, cwd: job.cwd });
					if (disk.kind !== "ok") await recordObserverRefusal(stateRoot, job, "admission", disk);
					if (disk.kind === "unavailable" || disk.kind === "timeout") {
						removeJob(storage.jobs, id);
						rowCreated = false;
						observerFailure = disk;
					} else if (disk.kind === "pressure") reason = disk.text;
				}
				// HEAVYNEST1: the parent can go away while the disk verdict awaits, so the borrowed slot
				// is re-proven against the ledger immediately before the child starts.
				if (!reason && observerFailure === null && job.nested_of !== undefined &&
					!parentLendsSlot(readJob(storage.jobs, job.nested_of), job.nested_of, job.lane)) {
					reason = "inherited slot is no longer held";
				}
				// This deadline covers admission only; runtime starts when the child does.
				if (!reason && observerFailure === null && waitDeadline !== null && Date.now() >= waitDeadline) {
					reason = "admission deadline expired before child start";
				}
				if (!reason && observerFailure === null) {
					const running: HeavyJob = { ...job, state: "running", started_at: new Date().toISOString(), ...(runtimeSeconds === undefined ? {} : { max_runtime_s: runtimeSeconds }) };
					writeJob(storage.jobs, running);
					rowCreated = true;
					childStartedAt = Date.now();
					child = Bun.spawn(["nice", "-n", "10", ...argv], { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
					// Synchronous on purpose: an await here let a SIGINT kill the child mid-probe, so the probe found no
					// process and heavy exited 1 ("cannot establish ... identity") instead of 130 with the slot released.
					const childStart = incarnationSync(child.pid)?.start;
					if (!childStart) {
						child.kill("SIGTERM");
						await child.exited;
						removeJob(storage.jobs, id);
						rowCreated = false;
						throw new Error("cannot establish child process start identity; command was stopped");
					}
					writeJob(storage.jobs, { ...running, pid: child.pid, process_start: childStart });
				}
			} finally {
				releaseLock(storage.lock, owner);
			}
			if (observerFailure !== null) return refuseObserver(observerFailure);
			if (!child && jobLoadBlockReason(load, config, priority) && Date.now() >= nextDiagnosis) {
				await diagnoseLoadAdmission(stateRoot, waitingJobs, load);
				nextDiagnosis = Date.now() + STATUS_INTERVAL_MS;
			}
			if (child) {
				let timer: NodeJS.Timeout | undefined;
				const timeout = Promise.withResolvers<"deadline">();
				const checkRuntime = () => {
					if (runtimeSeconds === undefined) return;
					const remaining = runtimeSeconds * 1000 - (Date.now() - childStartedAt);
					if (remaining <= 0) timeout.resolve("deadline");
					// Native timers overflow above 2^31-1 ms; long declared budgets stay bounded.
					else timer = setTimeout(checkRuntime, Math.min(remaining, 2_147_483_647));
				};
				checkRuntime();
				const result = await Promise.race([child.exited, timeout.promise]);
				clearTimeout(timer);
				if (result === "deadline") {
					try { child.kill("SIGTERM"); } catch { /* child may have exited at the boundary */ }
					const grace = Promise.withResolvers<false>();
					const graceTimer = setTimeout(() => grace.resolve(false), 10_000);
					try {
						const stopped = await Promise.race([
							child.exited.then(() => true),
							grace.promise,
						]);
						if (!stopped) {
							try { child.kill("SIGKILL"); } catch { /* child may have exited at the boundary */ }
							await child.exited;
						}
					} finally {
						clearTimeout(graceTimer);
					}
					await removeQueuedJob(storage, id, owner);
					process.stderr.write(`RUNTIME_BUDGET_EXCEEDED: child ran ${((Date.now() - childStartedAt) / 1000).toFixed(2)}s > --max-runtime ${runtimeSeconds}s (label ${job.label}); source=${runtimeSource}; override with --max-runtime\n`);
					return 124;
				}
				await removeQueuedJob(storage, id, owner);
				return signal ? SIGNAL_EXIT_CODES[signal] : result;
			}
			if (waitDeadline === null) waitDeadline = Date.now() + waitBudgetS * 1000;
			if (options.noWait || Date.now() >= waitDeadline) {
				await removeQueuedJob(storage, id, owner);
				process.stderr.write(`RESOURCE_DEFERRED: ${reason ?? "admission unavailable"}${options.noWait ? " (--no-wait)" : " (queue timeout)"}\n`);
				process.stderr.write(`deferred: ${reason ?? "admission unavailable"}${options.noWait ? " (--no-wait)" : " (queue timeout)"}\n`);
				return 75;
			}
			const now = Date.now();
			if (now >= nextStatus) {
				process.stderr.write(`${statusLine(waitingJobs, id, reason ?? "waiting for admission")}\n`);
				nextStatus = now + STATUS_INTERVAL_MS;
			}
			await Bun.sleep(Math.min(QUEUE_POLL_MS, Math.max(1, waitDeadline - Date.now())));
		}
	} catch (error) {
		if (rowCreated) await removeQueuedJob(storage, id, owner);
		process.stderr.write(`heavy: ${error instanceof Error ? error.message : String(error)}\n`);
		return 1;
	} finally {
		process.off("SIGINT", onInterrupt);
		process.off("SIGTERM", onTerminate);
	}
}

async function removeQueuedJob(storage: { jobs: string; lock: string }, id: string, owner: LockOwner): Promise<void> {
	const deadline = Date.now() + 5_000;
	if (await acquireLock(storage.lock, owner, deadline, false) !== "acquired") return;
	try { removeJob(storage.jobs, id); }
	finally { releaseLock(storage.lock, owner); }
}

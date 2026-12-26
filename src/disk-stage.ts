import { appendFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, statfsSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { normalizeStart, probeIncarnationSync, safePid, type Incarnation, type Probe } from "./kitlib/proc.ts";
import { runScratchPressureTrigger, type ServiceRunner } from "./service.ts";

export * from "./disk-admission.ts";

export const DISK_WARN_BELOW = 20;
export const DISK_STOP_BELOW = 10;
export const DISK_CRITICAL_BELOW = 5;
export const WRITER_WINDOW_MS = 15 * 60 * 1000;
const BEAD = "ompkit-774u.9.8.1";
export type DiskStage = "ok" | "warn" | "stop" | "critical" | "unknown";
export type DiskRefusal = "DISK_HEAVY_REFUSED" | "DISK_WAVE_REFUSED" | "DISK_OBSERVER_UNAVAILABLE";
export type DiskAdmission = { allowed: true; stage: DiskStage; freePct: number } | { allowed: false; stage: DiskStage; freePct: number | null; code: DiskRefusal; reaper: ReaperObservation };
export type DiskStageOptions = { stateDir?: string; platform?: string; reaper?: ServiceRunner; readFreePct?: (path: string) => number | null; nowMs?: number; allowLowPercentForStatfs?: boolean };
export type ReaperObservation = {
	action: "NOOP" | "WARN" | "UNKNOWN" | "UNSUPPORTED" | "RECLAIM_TRIGGERED" | "RECLAIM_TRIGGER_FAILED";
	command: readonly string[] | null;
	code: number | null;
	stdout: string;
	stderr: string;
};
export type WriterObservation = {
	dir: string;
	bytes: number;
	pid: number | null;
	/** The writer's start time as its `.owner` file recorded it (`process_start=`); null when the file has none. */
	start: string | null;
	seat: string;
	bead: string | null;
	alive: boolean;
	interrupted: boolean;
	/** Why the writer was or was not signalled (DISKPID1). */
	interruptReason: string;
	notifyPath: string | null;
};
type UnmeasuredWrite = { dir: string; reason: "incomplete-read"; interrupted: true };
export type DiskTickResult = {
	stage: DiskStage;
	freePct: number | null;
	reaper: ReaperObservation;
	writer: WriterObservation | null;
	/** An interrupted measurement, not a signal sent to a process. */
	unmeasured?: UnmeasuredWrite[];
	receiptPath: string;
};

// `unreadable` lists dirs that were PRESENT but could not be measured completely. A snapshot without
// the key predates this record, so its completeness is unknown; both are inadmissible as a baseline.
type Snapshot = { ts: number; dirs: Record<string, number>; unreadable?: string[]; rootsUnread?: string[]; legacy?: boolean };

export function statvfsFreePercent(path = process.cwd()): number | null {
	try {
		const s = statfsSync(path);
		const blocks = Number(s.blocks);
		const available = Number(s.bavail);
		if (!Number.isFinite(blocks) || blocks <= 0 || !Number.isFinite(available) || available < 0) return null;
		return Math.max(0, Math.min(100, available / blocks * 100));
	} catch { return null; }
}
export function diskStage(freePct: number | null): DiskStage {
	if (freePct === null || !Number.isFinite(freePct) || freePct < 0) return "unknown";
	if (freePct < DISK_CRITICAL_BELOW) return "critical";
	if (freePct < DISK_STOP_BELOW) return "stop";
	if (freePct < DISK_WARN_BELOW) return "warn";
	return "ok";
}

function stateRoot(explicit?: string): string {
	return explicit ?? process.env.OMPKIT_DISK_STAGE_STATE ?? join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "omp-kit", "disk-stage");
}

function ensureState(root: string): void {
	mkdirSync(root, { recursive: true, mode: 0o700 });
	mkdirSync(join(root, "outbox"), { recursive: true, mode: 0o700 });
}

function receipt(root: string, stage: DiskStage, freePct: number | null, action: string, detail: Record<string, unknown> = {}): string {
	ensureState(root);
	const path = join(root, "receipts.jsonl");
	appendFileSync(path, `${JSON.stringify({ ts: new Date().toISOString(), bead: BEAD, stage, free_pct: freePct, observer: "statvfs", action, ...detail })}\n`, { mode: 0o600 });
	return path;
}

function nativeReaperRunner(args: readonly string[]): { code: number; stdout: string; stderr: string } {
	try {
		const child = spawnSync(args[0]!, [...args.slice(1)], { stdio: ["ignore", "pipe", "pipe"] });
		return { code: child.status ?? 127, stdout: child.stdout?.toString() ?? "", stderr: child.stderr?.toString() ?? "" };
	} catch (error) {
		return { code: 127, stdout: "", stderr: error instanceof Error ? error.message : String(error) };
	}
}
export function admitDiskWork(kind: "heavy" | "wave", path = process.cwd(), options: DiskStageOptions = {}): DiskAdmission {
	const freePct = (options.readFreePct ?? statvfsFreePercent)(path);
	const stage = diskStage(freePct);
	const root = stateRoot(options.stateDir);
	if (freePct === null || stage === "unknown") {
		const empty: ReaperObservation = { action: "UNKNOWN", command: null, code: null, stdout: "", stderr: "" };
		receipt(root, stage, freePct, "observer-unavailable");
		return { allowed: false, stage: "unknown", freePct, code: "DISK_OBSERVER_UNAVAILABLE", reaper: empty };
	}
	if (stage === "stop" || stage === "critical") {
		if (kind === "heavy" && options.allowLowPercentForStatfs) {
			receipt(root, stage, freePct, "heavy-admit-statfs-physical-check");
			return { allowed: true, stage, freePct };
		}
		const action = reaper(root, freePct, options);
		const code = kind === "heavy" ? "DISK_HEAVY_REFUSED" : "DISK_WAVE_REFUSED";
		receipt(root, stage, freePct, `${kind}-refused`, { code, reaper: action });
		return { allowed: false, stage, freePct, code, reaper: action };
	}
	receipt(root, stage, freePct, `${kind}-admit`);
	return { allowed: true, stage, freePct };
}

function reaper(root: string, freePct: number, options: DiskStageOptions): ReaperObservation {
	const trigger = runScratchPressureTrigger(freePct, options.platform ?? process.platform,
		options.reaper ?? nativeReaperRunner);
	const result = trigger.result;
	const observation: ReaperObservation = {
		action: trigger.action,
		command: trigger.command,
		code: result?.code ?? null,
		stdout: result?.stdout ?? "",
		stderr: result?.stderr ?? "",
	};
	receipt(root, diskStage(freePct), freePct, "reaper", { reaper: observation });
	return observation;
}


// A dir that cannot be read is NOT an empty dir. Returning a bare number made a failed or
// root-limited read indistinguishable from zero bytes, so a pre-existing directory that merely
// became readable scored its whole size as growth and was named the top writer (measured
// 2026-12-14: chmod 000 -> 755 on one 8 KiB subdir gave bytes 8192, interrupted false).
function directoryBytes(root: string): { bytes: number; complete: boolean } {
	let total = 0;
	let complete = true;
	const pending = [root];
	for (let scanned = 0; pending.length > 0 && scanned < 100_000; scanned++) {
		const current = pending.pop()!;
		let names: string[];
		try { names = readdirSync(current); } catch (error) {
			// A vanished dir (concurrent scratch release) is genuinely gone; anything else is a gap.
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") complete = false;
			continue;
		}
		for (const name of names) {
			const path = join(current, name);
			try {
				const item = lstatSync(path);
				if (item.isSymbolicLink()) continue;
				if (item.isDirectory()) pending.push(path);
				else if (item.isFile()) total += item.size;
			} catch (error) {
				// Vanished entries are fine; an unreadable one makes this dir a lower bound, not a total.
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") complete = false;
			}
		}
	}
	return { bytes: total, complete: complete && pending.length === 0 };
}

function snapshotWrites(root: string, roots: readonly string[], nowMs: number): Snapshot {
	const dirs: Record<string, number> = {};
	const unreadable: string[] = [];
	const rootsUnread: string[] = [];
	for (const watchRoot of roots) {
		let names: string[];
		try { names = readdirSync(watchRoot); } catch (error) {
			// An unread whole root tells us nothing about which entries existed, so no dir from this
			// pass can be compared at all; a per-dir gap is narrower and only skips that dir.
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") rootsUnread.push(watchRoot);
			continue;
		}
		for (const name of names) {
			const path = join(watchRoot, name);
			try {
				if (!lstatSync(path).isDirectory()) continue;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") unreadable.push(path);
				continue;
			}
			const measured = directoryBytes(path);
			dirs[path] = measured.bytes;
			// Measure and exclude at the same granularity: the top-level entry.
			if (!measured.complete) unreadable.push(path);
		}
	}
	const current = { ts: nowMs, dirs, unreadable, rootsUnread };
	ensureState(root);
	appendFileSync(join(root, "writes.jsonl"), `${JSON.stringify(current)}\n`, { mode: 0o600 });
	return current;
}

function readSnapshots(root: string): Snapshot[] {
	try {
		return readFileSync(join(root, "writes.jsonl"), "utf8").split("\n").flatMap((line): Snapshot[] => {
			try {
				const value: unknown = JSON.parse(line);
				if (typeof value !== "object" || value === null || Array.isArray(value) || !("ts" in value) || !("dirs" in value) || typeof value.ts !== "number" || typeof value.dirs !== "object" || value.dirs === null || Array.isArray(value.dirs)) return [];
				const dirs: Record<string, number> = {};
				for (const [path, bytes] of Object.entries(value.dirs)) if (typeof bytes === "number" && Number.isFinite(bytes)) dirs[path] = bytes;
				const snapshot: Snapshot = { ts: value.ts, dirs };
				// A row written before `unreadable` existed records no completeness at all: keep it for
				// history but mark it legacy so it can never authorize an attribution.
				if (!("unreadable" in value) || !Array.isArray(value.unreadable)) return [{ ...snapshot, legacy: true }];
				snapshot.unreadable = value.unreadable.filter((item): item is string => typeof item === "string");
				if ("rootsUnread" in value && Array.isArray(value.rootsUnread)) {
					snapshot.rootsUnread = value.rootsUnread.filter((item): item is string => typeof item === "string");
				}
				return [snapshot];
			} catch { return []; }
		});
	} catch { return []; }
}

function owner(dir: string): { pid: number | null; start: string | null; seat: string; bead: string | null } {
	try {
		const text = readFileSync(join(dir, ".owner"), "utf8").slice(0, 4096);
		const pidMatch = /\bpid\s*[=:]\s*([0-9]{1,7})\b/.exec(text);
		const startLine = text.split("\n").find(line => line.startsWith("process_start="));
		const start = startLine === undefined ? "" : normalizeStart(startLine.slice("process_start=".length));
		const seatMatch = /\b(?:seat|agent|owner|actor)\s*[=:]\s*([A-Za-z0-9_.-]+)/.exec(text);
		const beadMatch = /\b(ompkit-[A-Za-z0-9_.-]+)\b/.exec(text);
		return { pid: pidMatch ? Number(pidMatch[1]) : null, start: start === "" ? null : start, seat: seatMatch?.[1]?.slice(0, 64) ?? "", bead: beadMatch?.[1] ?? null };
	} catch { return { pid: null, start: null, seat: "", bead: null }; }
}

function processAlive(pid: number | null): boolean {
	if (pid === null || pid <= 1 || pid === process.pid) return false;
	try { process.kill(pid, 0); return true; } catch (error) { return error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "EPERM"; }
}

function writerBaseline(root: string, nowMs: number): Snapshot | undefined {
	let baseline: Snapshot | undefined;
	for (const snapshot of readSnapshots(root)) {
		if (snapshot.legacy || nowMs - snapshot.ts < WRITER_WINDOW_MS) continue;
		if (!baseline || snapshot.ts > baseline.ts) baseline = snapshot;
	}
	return baseline;
}

function measurementGaps(current: Snapshot, baseline?: Snapshot): Set<string> | undefined {
	let gaps: Set<string> | undefined;
	for (const paths of [current.unreadable, current.rootsUnread, baseline?.unreadable, baseline?.rootsUnread]) {
		if (paths?.length) {
			gaps ??= new Set();
			for (const path of paths) gaps.add(path);
		}
	}
	return gaps;
}

function topWriter(current: Snapshot, baseline: Snapshot | undefined, gaps: Set<string> | undefined): Omit<WriterObservation, "interrupted" | "interruptReason" | "notifyPath"> | null {
	// With a whole root missing, no fleet-wide top writer can be measured.
	if (!baseline || baseline.rootsUnread?.length || current.rootsUnread?.length) return null;
	let selected: { dir: string; bytes: number } | null = null;
	for (const [dir, bytes] of Object.entries(current.dirs)) {
		if (gaps?.has(dir)) continue;
		const growth = bytes - (baseline.dirs[dir] ?? 0);
		if (growth > (selected?.bytes ?? 0)) selected = { dir, bytes: growth };
	}
	if (!selected) return null;
	const identity = owner(selected.dir);
	return { ...selected, ...identity, alive: processAlive(identity.pid) };
}

/**
 * DISKPID1 (ompkit-vh8v9b; an instance of ompkit-a0vy1): a pid in an `.owner` file is a number somebody wrote down. It names the writer
 * only while a process with that number still runs with the start time written beside it. Measured
 * 2026-12-26 over the 963 owner files under one scratch root: none named a living creator, 563 named a dead
 * pid, and 3 named a pid that another process held by then; the old code would have sent SIGINT to that
 * process's group. So: no recorded start, or anything but a live process with the same start, is never signalled.
 *
 * What this costs: the interrupt now fires rarely. On that day no owner file named a living creator with a
 * start time, and the JSON owner form of `omp-kit scratch new` names the creating command, which has exited.
 * Disk protection at critical pressure rests on the reaper request and the seat notice, not on this signal.
 */
export function interruptDecision(identity: { pid: number | null; start: string | null }, probe: (recorded: Incarnation) => Probe = probeIncarnationSync): { signal: boolean; reason: string } {
	const { pid, start } = identity;
	if (pid === null || !Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return { signal: false, reason: "no-usable-pid" };
	if (start === null || normalizeStart(start) === "") return { signal: false, reason: "no-recorded-start" };
	let state: Probe["state"];
	try { state = probe({ pid, start }).state; } catch { return { signal: false, reason: "identity-probe-failed" }; }
	return state === "live" ? { signal: true, reason: "live-same-start" } : { signal: false, reason: `not-the-writer:${state}` };
}

/** Test seam. Production callers pass nothing. */
export type InterruptSeam = { probe?: (recorded: Incarnation) => Probe; signalGroup?: (pid: number) => void; signalProcess?: (pid: number) => void };

/**
 * Sends SIGINT to the verified writer and to nothing else: to the process group it leads when there is one
 * (a group with the writer's own pid as its id exists only while the writer leads it), otherwise to the
 * process alone. The reason says which. safePid refuses 0, 1 and negatives once more at each call.
 */
export function interruptWriter(identity: { pid: number | null; start: string | null }, seam: InterruptSeam = {}): { interrupted: boolean; interruptReason: string } {
	const decision = interruptDecision(identity, seam.probe);
	if (!decision.signal || identity.pid === null) return { interrupted: false, interruptReason: decision.reason };
	const pid = identity.pid;
	const signalGroup = seam.signalGroup ?? ((target: number) => { process.kill(-safePid(target), "SIGINT"); });
	const signalProcess = seam.signalProcess ?? ((target: number) => { process.kill(safePid(target), "SIGINT"); });
	try { signalGroup(pid); return { interrupted: true, interruptReason: `${decision.reason}:group` }; } catch {
		try { signalProcess(pid); return { interrupted: true, interruptReason: `${decision.reason}:process` }; } catch { return { interrupted: false, interruptReason: "signal-failed" }; }
	}
}

function notify(root: string, writer: Omit<WriterObservation, "notifyPath">, freePct: number): string | null {
	const seat = writer.seat || "unknown-seat";
	const path = join(root, "outbox", `seat-notify-${seat}.txt`);
	try {
		ensureState(root);
		const signalled = writer.interrupted ? "top writer interrupted" : `top writer not signalled (${writer.interruptReason})`;
		writeFileSync(path, `DISKSTAGE1 CRITICAL (${freePct.toFixed(1)}% free): pid=${writer.pid ?? "unknown"} seat=${seat} bytes=${writer.bytes} dir=${writer.dir}; ${signalled}; reaper requested\n`, { mode: 0o600 });
		return path;
	} catch { return null; }
}

export function runDiskStageTick(options: DiskTickOptions = {}): DiskTickResult {
	const path = options.path ?? process.cwd();
	const root = stateRoot(options.stateDir);
	const freePct = (options.readFreePct ?? statvfsFreePercent)(path);
	const stage = diskStage(freePct);
	const roots = options.watchRoots ?? [join(path, "var", "agent-tmp")];
	if (freePct === null || stage === "unknown") {
		const empty: ReaperObservation = { action: "UNKNOWN", command: null, code: null, stdout: "", stderr: "" };
		const receiptPath = receipt(root, "unknown", freePct, "observer-unavailable");
		return { stage: "unknown", freePct, reaper: empty, writer: null, receiptPath };
	}
	const nowMs = options.nowMs ?? Date.now();
	const pressured = stage === "stop" || stage === "critical";
	const action = pressured
		? reaper(root, freePct, options)
		: { action: stage === "warn" ? "WARN" as const : "NOOP" as const, command: null, code: null, stdout: "", stderr: "" };
	const baseline = stage === "critical" ? writerBaseline(root, nowMs) : undefined;
	const current = snapshotWrites(root, roots, nowMs);
	const gaps = measurementGaps(current, baseline);
	const detail = gaps && { unmeasured: Array.from(gaps, (dir): UnmeasuredWrite => ({ dir, reason: "incomplete-read", interrupted: true })) };
	if (!pressured) {
		const receiptPath = receipt(root, stage, freePct, stage === "warn" ? "warn" : "none", detail);
		return { stage, freePct, reaper: action, writer: null, ...detail, receiptPath };
	}
	const candidate = stage === "critical" ? topWriter(current, baseline, gaps) : null;
	let writer: WriterObservation | null = null;
	if (candidate) {
		const signalled = interruptWriter(candidate);
		const notifyPath = notify(root, { ...candidate, ...signalled }, freePct);
		writer = { ...candidate, ...signalled, notifyPath };
	}
	const receiptPath = receipt(root, stage, freePct, stage === "critical" ? "interrupt-top-writer" : "stop-plus-reaper", { reaper: action, writer, ...detail });
	return { stage, freePct, reaper: action, writer, ...detail, receiptPath };
}

export type DiskTickOptions = DiskStageOptions & { path?: string; watchRoots?: readonly string[] };

if (import.meta.main) {
	const args = process.argv.slice(2);
	const mode = args[0];
	const pathAt = args.indexOf("--path");
	const stateAt = args.indexOf("--state-dir");
	const watchAt = args.indexOf("--watch-root");
	const path = pathAt >= 0 ? args[pathAt + 1] : undefined;
	const stateDir = stateAt >= 0 ? args[stateAt + 1] : undefined;
	const watchRoot = watchAt >= 0 ? args[watchAt + 1] : undefined;
	if (mode === "--tick") {
		const result = runDiskStageTick({ ...(path ? { path } : {}), ...(stateDir ? { stateDir } : {}), ...(watchRoot ? { watchRoots: [watchRoot] } : {}) });
		process.stdout.write(`DISKSTAGE1 ${result.stage.toUpperCase()} free=${result.freePct === null ? "unknown" : result.freePct.toFixed(1)}%\n`);
		process.exitCode = result.stage === "unknown" ? 69 : result.stage === "ok" || result.stage === "warn" ? 0 : 1;
	} else if (mode === "--admit" && (args[1] === "heavy" || args[1] === "wave")) {
		const result = admitDiskWork(args[1], path ?? process.cwd(), stateDir ? { stateDir } : {});
		if (!result.allowed) process.stdout.write(`${result.code}\n`);
		process.exitCode = result.allowed ? 0 : result.code === "DISK_OBSERVER_UNAVAILABLE" ? 69 : 10;
	} else {
		process.stderr.write("disk-stage: use --tick or --admit heavy|wave; for bytes use omp-kit disk-admit --bytes N\n");
		process.exitCode = 2;
	}
}

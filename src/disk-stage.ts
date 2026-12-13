import { appendFileSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statfsSync, type BigIntStats } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import process from "node:process";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { normalizeStart } from "./kitlib/proc.ts";
import { runSync } from "./kitlib/run.ts";
import { parseOwnerFile, type ScratchOwner } from "./scratch.ts";
import { runScratchPressureTrigger, type ServiceRunner } from "./service.ts";
import { isRecord } from "./type-guards.ts";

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
	seat: string;
	bead: string | null;
	alive: boolean;
	interrupted: boolean;
	notifyPath: string | null;
};
export type DiskTickResult = {
	stage: DiskStage;
	freePct: number | null;
	reaper: ReaperObservation;
	writer: WriterObservation | null;
	receiptPath: string;
};

const CENSUS_MAX_ENTRIES = 100_000;
const CENSUS_MAX_MS = 5_000;
const BASELINE_MAX_MS = 2 * WRITER_WINDOW_MS;

type WriterSample = { root: string; identity: string; bytes: number };
type Census = { ok: true; roots: Record<string, string>; dirs: Record<string, WriterSample> }
	| { ok: false; reason: "root-unreadable" | "subtree-incomplete" | "scan-budget" | "snapshot-write-failed" };
type Baseline = { ok: true; ts: number; census: Extract<Census, { ok: true }> }
	| { ok: false; reason: "baseline-missing" | "baseline-stale" | "baseline-invalid" | "baseline-incomplete" };
type WriterCandidate = WriterSample & { dir: string; rootIdentity: string };
type WriterProbes = {
	readDirectory?: (path: string) => string[];
	entryBudget?: number;
	signalGroup?: (pgid: number) => void;
};

function directoryIdentity(stat: BigIntStats): string | null {
	return stat.isDirectory() && stat.birthtimeNs > 0n ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : null;
}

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


function writerStat(path: string): BigIntStats {
	return lstatSync(path, { bigint: true });
}

function measureWriter(dir: string, identity: string, readDirectory: (path: string) => string[],
	admitEntry: () => boolean): number | "scan-budget" | "subtree-incomplete" {
	let bytes = 0n;
	const pending = [{ path: dir, identity }];
	while (pending.length) {
		if (!admitEntry()) return "scan-budget";
		const next = pending.pop()!;
		if (directoryIdentity(writerStat(next.path)) !== next.identity) return "subtree-incomplete";
		for (const name of readDirectory(next.path)) {
			if (!admitEntry()) return "scan-budget";
			const path = join(next.path, name);
			const item = writerStat(path);
			if (item.isDirectory()) {
				const childIdentity = directoryIdentity(item);
				if (childIdentity === null) return "subtree-incomplete";
				pending.push({ path, identity: childIdentity });
			} else if (item.isFile()) bytes += item.size;
		}
		if (directoryIdentity(writerStat(next.path)) !== next.identity) return "subtree-incomplete";
	}
	const measured = Number(bytes);
	return Number.isSafeInteger(measured) ? measured : "subtree-incomplete";
}

function censusWrites(watchRoots: readonly string[], probes: WriterProbes | undefined): Census {
	const readDirectory = probes?.readDirectory ?? readdirSync;
	const roots: Record<string, string> = {};
	const dirs: Record<string, WriterSample> = {};
	const deadline = performance.now() + CENSUS_MAX_MS;
	let entries = Math.min(CENSUS_MAX_ENTRIES, probes?.entryBudget ?? CENSUS_MAX_ENTRIES);
	const admitEntry = () => entries-- > 0 && performance.now() < deadline;
	const budget = { ok: false, reason: "scan-budget" } as const;
	const partial = { ok: false, reason: "subtree-incomplete" } as const;
	for (const input of watchRoots) {
		let root: string;
		let names: string[];
		let identity: string | null;
		try {
			root = resolve(input);
			if (realpathSync(root) !== root) return { ok: false, reason: "root-unreadable" };
			if (Object.hasOwn(roots, root)) continue;
			identity = directoryIdentity(writerStat(root));
			if (identity === null) return { ok: false, reason: "root-unreadable" };
			names = readDirectory(root);
			if (performance.now() >= deadline) return budget;
		} catch { return { ok: false, reason: "root-unreadable" }; }
		roots[root] = identity;
		try {
			for (const name of names) {
				if (!admitEntry()) return budget;
				const dir = join(root, name);
				const item = writerStat(dir);
				if (!item.isDirectory()) continue;
				const original = directoryIdentity(item);
				if (original === null) return partial;
				const bytes = measureWriter(dir, original, readDirectory, admitEntry);
				if (typeof bytes !== "number") return { ok: false, reason: bytes };
				dirs[dir] = { root, identity: original, bytes };
			}
			if (performance.now() >= deadline) return budget;
			if (directoryIdentity(writerStat(root)) !== identity) return { ok: false, reason: "root-unreadable" };
		} catch { return partial; }
	}
	return { ok: true, roots, dirs };
}

function snapshotWrites(root: string, roots: readonly string[], nowMs: number, probes: WriterProbes | undefined): Census {
	const census = censusWrites(roots, probes);
	try {
		ensureState(root);
		appendFileSync(join(root, "writes.jsonl"), `${JSON.stringify({ version: 2, ts: nowMs, census })}\n`, { mode: 0o600 });
		return census;
	} catch { return { ok: false, reason: "snapshot-write-failed" }; }
}

function isCompleteCensus(value: unknown): value is Extract<Census, { ok: true }> {
	if (!isRecord(value) || value.ok !== true || !isRecord(value.roots) || !isRecord(value.dirs)) return false;
	const roots = value.roots;
	return Object.values(roots).every(identity => typeof identity === "string" && identity !== "")
		&& Object.values(value.dirs).every(dir => isRecord(dir) && typeof dir.root === "string"
			&& Object.hasOwn(roots, dir.root) && typeof dir.identity === "string" && dir.identity !== ""
			&& typeof dir.bytes === "number" && Number.isSafeInteger(dir.bytes) && dir.bytes >= 0);
}

function previousSnapshot(root: string, nowMs: number): Baseline {
	const missing = { ok: false, reason: "baseline-missing" } as const;
	const invalid = { ok: false, reason: "baseline-invalid" } as const;
	let log: string;
	try { log = readFileSync(join(root, "writes.jsonl"), "utf8"); }
	catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? missing : invalid; }
	for (let end = log.length; end > 0;) {
		const start = log.lastIndexOf("\n", end - 1);
		const line = log.slice(start + 1, end);
		end = start;
		if (!line.trim()) continue;
		let row: unknown;
		try { row = JSON.parse(line); } catch { return invalid; }
		if (!isRecord(row) || typeof row.ts !== "number" || !Number.isFinite(row.ts) || row.ts > nowMs) return invalid;
		const age = nowMs - row.ts;
		if (age < WRITER_WINDOW_MS) continue;
		if (age > BASELINE_MAX_MS) return { ok: false, reason: "baseline-stale" };
		// Do not skip a newer invalid or incomplete observation to authorize a signal from an older one.
		if (row.version !== 2) return invalid;
		if (isRecord(row.census) && row.census.ok === false) return { ok: false, reason: "baseline-incomplete" };
		return isCompleteCensus(row.census) ? { ok: true, ts: row.ts, census: row.census } : invalid;
	}
	return missing;
}

function topWriter(current: Extract<Census, { ok: true }>, baseline: Extract<Baseline, { ok: true }>): WriterCandidate | "roots-changed" | null {
	const roots = Object.entries(current.roots);
	if (roots.length !== Object.keys(baseline.census.roots).length
		|| roots.some(([root, identity]) => baseline.census.roots[root] !== identity)) return "roots-changed";
	let selected: WriterCandidate | null = null;
	for (const [dir, sample] of Object.entries(current.dirs)) {
		const prior = baseline.census.dirs[dir];
		if (!prior || prior.root !== sample.root || prior.identity !== sample.identity) continue;
		const growth = sample.bytes - prior.bytes;
		if (growth > (selected?.bytes ?? 0)) selected = { ...sample, dir, bytes: growth, rootIdentity: current.roots[sample.root]! };
	}
	return selected;
}

function markerIdentity(stat: BigIntStats): string {
	return `${stat.dev}:${stat.ino}:${stat.uid}:${stat.mode}:${stat.nlink}:${stat.size}:${stat.ctimeNs}:${stat.mtimeNs}`;
}

function protectedOwner(candidate: WriterCandidate): { owner: ScratchOwner; marker: string } | null {
	const marker = join(candidate.dir, ".owner");
	const uid = process.getuid?.();
	if (uid === undefined) return null;
	try {
		const dir = writerStat(candidate.dir);
		if (dir.uid !== BigInt(uid) || (dir.mode & 0o022n) !== 0n || directoryIdentity(dir) !== candidate.identity
			|| directoryIdentity(writerStat(candidate.root)) !== candidate.rootIdentity || realpathSync(candidate.dir) !== candidate.dir) return null;
		const fd = openSync(marker, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const initial = fstatSync(fd, { bigint: true });
			if (!initial.isFile() || initial.uid !== BigInt(uid) || initial.nlink !== 1n || (initial.mode & 0o077n) !== 0n
				|| initial.size === 0n || initial.size > 4096n) return null;
			const bytes = Buffer.allocUnsafe(Number(initial.size));
			if (readSync(fd, bytes) !== bytes.length) return null;
			const identity = markerIdentity(initial);
			if (identity !== markerIdentity(fstatSync(fd, { bigint: true })) || identity !== markerIdentity(writerStat(marker))) return null;
			const owner = parseOwnerFile(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
			if (owner === null || owner.processStart === null || owner.agent === null || owner.session === null
				|| owner.pid <= 1 || owner.pid === process.pid) return null;
			const expected = join(realpathSync(owner.repo), "var", "agent-tmp");
			return (candidate.root === expected || candidate.root.startsWith(expected + sep)) ? { owner, marker: identity } : null;
		} finally { closeSync(fd); }
	} catch { return null; }
}

function groupRefusal(owner: ScratchOwner): string | null {
	try {
		const result = runSync(["ps", "-o", "pid=", "-o", "pgid=", "-o", "uid=", "-o", "stat=", "-o", "lstart=", "-p",
			`${owner.pid},${process.pid}`], { env: { LC_ALL: "C", PATH: "/usr/bin:/bin" }, deadline_s: 2, max_output_bytes: 4096 });
		if (result.rc !== 0 || result.timed_out || result.truncated) return "process-unreadable";
		const rows = new TextDecoder().decode(result.stdout).trim().split("\n").map(line => line.trim().split(/\s+/));
		if (rows.length !== 2 || rows.some(row => row.length !== 9)) return "process-unreadable";
		const target = rows.find(row => row[0] === String(owner.pid));
		const self = rows.find(row => row[0] === String(process.pid));
		if (!target || !self) return "process-unreadable";
		if (target[3]!.startsWith("Z") || target.slice(4).join(" ") !== normalizeStart(owner.processStart!)) return "incarnation-changed";
		if (target[2] !== String(process.getuid?.())) return "foreign-group";
		if (target[1] !== String(owner.pid)) return "not-group-leader";
		return target[1] === self[1] ? "observer-group" : null;
	} catch { return "process-unreadable"; }
}

function notify(root: string, writer: WriterObservation, freePct: number): string | null {
	const path = resolve(root, "outbox", `seat-notify-${writer.seat}.txt`);
	try {
		const contents = `DISKSTAGE1 CRITICAL (${freePct.toFixed(1)}% free): pid=${writer.pid} seat=${writer.seat} bytes=${writer.bytes} dir=${writer.dir}; SIGINT sent to verified process group; reaper requested\n`;
		atomicReplaceBytes(path, Buffer.from(contents), { mode: 0o600, durability: "none" });
		return path;
	} catch { return null; }
}

function interruptWriter(root: string, candidate: WriterCandidate, freePct: number, probes: WriterProbes | undefined): {
	action: string; detail: Record<string, unknown>; writer: WriterObservation | null;
} {
	const proof = protectedOwner(candidate);
	if (!proof) return { action: "writer-no-authority", detail: { reason: "owner-unproven" }, writer: null };
	const { owner } = proof;
	const refusal = groupRefusal(owner);
	if (refusal) return { action: "writer-no-authority", detail: { reason: refusal }, writer: null };
	try {
		if (directoryIdentity(writerStat(candidate.dir)) !== candidate.identity
			|| directoryIdentity(writerStat(candidate.root)) !== candidate.rootIdentity
			|| markerIdentity(writerStat(join(candidate.dir, ".owner"))) !== proof.marker)
			return { action: "writer-no-authority", detail: { reason: "owner-changed" }, writer: null };
	} catch { return { action: "writer-no-authority", detail: { reason: "owner-changed" }, writer: null }; }
	const writer: WriterObservation = { dir: candidate.dir, bytes: candidate.bytes, pid: owner.pid, seat: owner.agent!,
		bead: owner.bead, alive: true, interrupted: false, notifyPath: null };
	const detail = { pgid: owner.pid, start: owner.processStart };
	try {
		if (probes?.signalGroup) probes.signalGroup(owner.pid);
		else process.kill(-owner.pid, "SIGINT");
	} catch { return { action: "writer-interrupt-failed", detail, writer }; }
	writer.interrupted = true;
	writer.notifyPath = notify(root, writer, freePct);
	return { action: "interrupt-top-writer", detail, writer };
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
	const now = options.nowMs ?? Date.now();
	if (stage === "ok" || stage === "warn") {
		const census = snapshotWrites(root, roots, now, options.writerProbes);
		const receiptPath = receipt(root, stage, freePct, stage === "warn" ? "warn" : "none",
			{ census: census.ok ? "complete" : census.reason });
		return { stage, freePct, reaper: { action: stage === "warn" ? "WARN" : "NOOP", command: null, code: null, stdout: "", stderr: "" }, writer: null, receiptPath };
	}
	const action = reaper(root, freePct, options);
	const finish = (event: string, writer: WriterObservation | null, detail: Record<string, unknown> = {}) => ({
		stage, freePct, reaper: action, writer, receiptPath: receipt(root, stage, freePct, event, { reaper: action, writer, ...detail }),
	});
	if (stage !== "critical") return finish("stop-plus-reaper", null);
	const baseline = previousSnapshot(root, now);
	const current = snapshotWrites(root, roots, now, options.writerProbes);
	if (!current.ok) return finish("writer-no-census", null, { reason: current.reason });
	if (!baseline.ok) return finish("writer-no-census", null, { reason: baseline.reason });
	const candidate = topWriter(current, baseline);
	if (candidate === "roots-changed") return finish("writer-no-census", null, { reason: candidate, baseline_ts: baseline.ts });
	if (candidate === null) return finish("writer-no-growth", null, { baseline_ts: baseline.ts });
	const outcome = interruptWriter(root, candidate, freePct, options.writerProbes);
	return finish(outcome.action, outcome.writer, { baseline_ts: baseline.ts, ...outcome.detail });
}

export type DiskTickOptions = DiskStageOptions & { path?: string; watchRoots?: readonly string[]; writerProbes?: WriterProbes };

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

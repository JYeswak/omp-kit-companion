import { createHash } from "node:crypto";
import { existsSync, lstatSync, opendirSync, readFileSync, realpathSync, rmSync, type BigIntStats } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { appendJsonl } from "./kitlib/jsonl.ts";
import { defaultRunner, snapshotClear, takeLsofSnapshot, type ScratchRunner } from "./scratch.ts";
import { redactFullTestCause } from "./full-test-runner.ts";
import { LEDGER_PRUNE_GRACE_MS, pruneDeadRepoLedgerFiles } from "./kit-write-ledger.ts";

const DAY = 86_400_000;
const JOURNAL_ADMISSION_BYTES = 8 << 20;
const CACHE_RETAIN_CURSOR_VERSION = 1;
const CURSOR_CHECKPOINT_ENTRIES = 256;
interface CacheRetainCursor {
	version: 1;
	targetIndex: number;
	targetId: string;
	targetRoot: string;
	anchorDev: string;
	anchorIno: string;
	lastEntry: string | null;
}
function readCacheRetainCursor(path: string): CacheRetainCursor | null {
	try {
		const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<CacheRetainCursor>;
		if (raw.version !== CACHE_RETAIN_CURSOR_VERSION || !Number.isInteger(raw.targetIndex) || (raw.targetIndex as number) < 0 ||
			typeof raw.targetId !== "string" || typeof raw.targetRoot !== "string" ||
			typeof raw.anchorDev !== "string" || typeof raw.anchorIno !== "string" ||
			(raw.lastEntry !== null && typeof raw.lastEntry !== "string")) return null;
		return { version: 1, targetIndex: raw.targetIndex as number, targetId: raw.targetId, targetRoot: raw.targetRoot,
			anchorDev: raw.anchorDev, anchorIno: raw.anchorIno, lastEntry: raw.lastEntry ?? null };
	} catch { return null; }
}
function writeCacheRetainCursor(path: string, cursor: CacheRetainCursor | null): void {
	try {
		if (cursor === null) { rmSync(path, { force: true }); return; }
		atomicReplaceBytes(path, Buffer.from(`${JSON.stringify(cursor)}\n`), { mode: 0o600, durability: "file" });
	} catch { /* best effort; the next run rescans what this one could not save */ }
}
export type CacheRetentionKind = "cache" | "log" | "receipt" | "browser-cache";
/** Conservative shipped expiry decisions; paths and liveness are discovered, never copied from a census. */
export const CACHE_RETENTION_AGE_MS: Readonly<Record<CacheRetentionKind, number>> = {
	cache: 30 * DAY, log: 30 * DAY, receipt: 90 * DAY, "browser-cache": 30 * DAY,
};
export interface CacheRetentionTarget {
	id: string;
	root: string;
	/** Selected namespace boundary: operator home or the explicitly selected kit state root. */
	anchorRoot: string;
	kind: CacheRetentionKind;
	maxAgeMs: number;
	/** Any open descendant of this owner keeps the whole target, including between cache accesses. */
	guardRoot: string | null;
	selection: "all" | "logs" | "operational-receipts";
}
export interface CacheRetentionDirectory {
	id: string; max_age_ms: number; status: "COMPLETE" | "PARTIAL" | "ABSENT" | "HELD" | "UNSAFE" | "FAILED";
	removed: number; kept: number; held: number;
}
export interface CacheRetentionReport {
	overall: "OK" | "PARTIAL" | "FINDINGS" | "UNVERIFIED";
	removed: number; kept: number; held: number; bytesRemoved: number;
	directories: CacheRetentionDirectory[]; errors: string[];
}
export interface CacheRetentionOptions {
	nowMs?: number;
	/** SCHEDULEDBOUND1: wall-clock scan budget below the service cap. A run stops at the deadline,
	 *  persists the cursor and returns PARTIAL; the next run continues from the saved place. */
	budgetMs?: number;
	/** Test seam for the scan clock; production uses Date.now. */
	clockMs?: () => number;
	/** Cursor home; defaults beside the per-run journal. */
	cursorPath?: string;
	/** WLEDGERPRUNE1: injectable liveness for the write-ledger prune; production asks the filesystem. */
	ledgerPrune?: { nowMs?: number; graceMs?: number; exists?: (repoRoot: string) => boolean };
	/** Bind the job's existing XDG/private-state selection rather than cleaning an unrelated default. */
	stateRoot?: string;
	/** A caller may share an already collected system-wide observation. Null never grants deletion. */
	openFiles?: Set<string> | null;
	/** The bounded-capture runner for the observation. Production uses scratch.ts's defaultRunner;
	 *  a fixture injects a truncated or failing one to exercise the classification (RECLAIMEXIT1). */
	lsofRunner?: ScratchRunner;
}

const BROWSER_CACHE_NAMES = ["Cache", "Code Cache", "GPUCache", "DawnCache", "GraphiteDawnCache", "ShaderCache", "GrShaderCache"] as const;
const PROTECTED_NAMES: Readonly<Record<string, true>> = {
	"Cookies": true, "Login Data": true, "Web Data": true, "Local State": true,
	"Preferences": true, "Secure Preferences": true, ".owner": true, ".users": true,
	"browser-profiles": true, "chrome-jfp": true,
};

function info(path: string): BigIntStats | null {
	try { return lstatSync(path, { bigint: true }); }
	catch (error) {
		if (error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT") return null;
		throw error;
	}
}
function childDirectories(path: string): string[] {
	const stat = info(path);
	if (stat === null || !stat.isDirectory() || stat.isSymbolicLink()) return [];
	const names: string[] = [];
	const directory = opendirSync(path);
	try {
		for (let entry = directory.readSync(); entry !== null; entry = directory.readSync()) {
			if (entry.isDirectory() || entry.isSymbolicLink()) names.push(entry.name);
		}
	} finally { directory.closeSync(); }
	return names.sort();
}

function browserOwners(base: string): string[] {
	const owners = [base];
	for (const name of childDirectories(base)) {
		const path = join(base, name), stat = info(path);
		if (stat === null || stat.isSymbolicLink() || !stat.isDirectory()) continue;
		if (info(join(path, "Default"))?.isDirectory() || info(join(path, "Local State"))?.isFile()) owners.push(path);
	}
	return owners;
}

/** Canonical kit-managed browser namespaces, shared by retention and isolated-test snapshots. */
export function managedBrowserProfileRoots(home: string, stateRoot?: string): string[] {
	const omp = join(home, ".omp"), kit = stateRoot ?? join(home, ".local", "state", "omp-kit");
	const bases = [join(kit, "chrome-jfp"), join(kit, "browser-profiles"), join(omp, "browser-profiles"),
		join(omp, "agent", "cache", "browser-profiles")];
	for (const profile of childDirectories(join(omp, "profiles"))) {
		const owner = join(omp, "profiles", profile);
		if (info(owner)?.isSymbolicLink() === true) continue;
		bases.push(join(owner, "agent", "cache", "browser-profiles"));
		const daemons = join(owner, "run", "daemons");
		for (const daemon of childDirectories(daemons)) {
			if (info(join(daemons, daemon))?.isSymbolicLink() !== true)
				bases.push(join(daemons, daemon, "omp.browser.headless.profile"));
		}
	}
	return bases;
}

/** Only explicitly regenerable namespaces are registered. Session journals and operator configuration are not caches. */
export function cacheRetentionTargets(home: string, stateRoot?: string): CacheRetentionTarget[] {
	if (!isAbsolute(home) || resolve(home) !== home || home.includes("\0")) throw new Error("CACHE_RETAIN_HOME_INVALID");
	const omp = join(home, ".omp"), kit = stateRoot ?? join(home, ".local", "state", "omp-kit");
	if (!isAbsolute(kit) || resolve(kit) !== kit || kit.includes("\0")) throw new Error("CACHE_RETAIN_STATE_ROOT_INVALID");
	const targets: CacheRetentionTarget[] = [];
	const browserBases = managedBrowserProfileRoots(home, kit);
	const add = (id: string, root: string, kind: CacheRetentionKind, guardRoot: string | null = null,
		selection: CacheRetentionTarget["selection"] = "all") => {
		const anchorRoot = root === kit || root.startsWith(`${kit}/`) ? kit : home;
		targets.push({ id, root, anchorRoot, kind, guardRoot, selection, maxAgeMs: CACHE_RETENTION_AGE_MS[kind] });
	};
	add("omp-cache", join(omp, "cache"), "cache");
	add("omp-web-cache", join(omp, "webcache"), "cache");
	add("omp-agent-cache", join(omp, "agent", "cache"), "cache", join(omp, "agent"));
	add("omp-logs", join(omp, "logs"), "log");
	for (const profile of childDirectories(join(omp, "profiles"))) {
		const owner = join(omp, "profiles", profile);
		add(`omp-profile-cache:${profile}`, join(owner, "agent", "cache"), "cache", owner);
		add(`omp-profile-logs:${profile}`, join(owner, "logs"), "log");
	}
	add("kit-receipts", join(kit, "receipts"), "receipt");
	add("kit-operational-receipts", kit, "receipt", null, "operational-receipts");
	add("kit-job-logs", join(kit, "jobs"), "log", null, "logs");
	for (const name of ["composer", "tracker-snapshot", "reopen-rate", "diagnostics"]) {
		add(`kit-cache:${name}`, join(kit, name), "cache");
	}
	// These are cache leaves, not permission to expire a Chrome user-data directory or its login data.
	for (const base of browserBases) for (const owner of browserOwners(base)) {
		const profiles = childDirectories(owner).filter(name => name === "Default" || name.startsWith("Profile "));
		if (!profiles.includes("Default")) profiles.push("Default");
		for (const profile of profiles) for (const cache of BROWSER_CACHE_NAMES) {
			add(`browser-cache:${relative(home, owner)}:${profile}:${cache}`, join(owner, profile, cache), "browser-cache", owner);
		}
		for (const cache of ["GraphiteDawnCache", "ShaderCache", "component_crx_cache", "extensions_crx_cache"]) {
			add(`browser-cache:${relative(home, owner)}:${cache}`, join(owner, cache), "browser-cache", owner);
		}
	}
	return targets;
}

function safeRoot(anchor: string, root: string): BigIntStats | null {
	const parts = relative(anchor, root).split(sep);
	if (parts[0] === ".." || isAbsolute(relative(anchor, root))) throw new Error("CACHE_RETAIN_OUTSIDE_HOME");
	let path = anchor;
	const anchorInfo = info(anchor);
	if (anchorInfo === null) return null;
	if (anchorInfo.isSymbolicLink() || !anchorInfo.isDirectory()) throw new Error("CACHE_RETAIN_UNSAFE_DIRECTORY");
	let current = anchorInfo;
	for (const part of parts) {
		if (part === "") continue;
		path = join(path, part);
		const next = info(path);
		if (next === null) return null;
		if (next.isSymbolicLink() || !next.isDirectory()) throw new Error("CACHE_RETAIN_UNSAFE_DIRECTORY");
		current = next;
	}
	return current;
}
function selected(target: CacheRetentionTarget, name: string): boolean {
	if (target.selection === "logs") return name.endsWith(".log") || name.includes(".log.") || name.endsWith(".out") || name.endsWith(".err");
	if (target.selection === "operational-receipts") {
		// STATERETAIN1: upgrade-notice-* and git-lock-rate.* are per-run files no
		// reader needs after the fact: a missing notice marker only re-notices once
		// (readSentReleases falls back to []), and git-lock-rate.* has no reader at
		// all. Plugin and kit activation receipts are durable undo/hold evidence.
		if (name.startsWith("upgrade-notice-") || name.startsWith("git-lock-rate.")) return true;
		return name.endsWith(".json") &&
			(name.startsWith("claude-save-") || name.startsWith("kit-reconcile-"));
	}
	return true;
}
function protectedEntry(target: CacheRetentionTarget, path: string, name: string): boolean {
	if (PROTECTED_NAMES[name] === true || name.endsWith(".lock") || name.endsWith("-wal") || name.endsWith("-shm")) return true;
	if (existsSync(`${path}-wal`) || existsSync(`${path}-shm`)) return true;
	return target.kind === "receipt" && name.endsWith(".json") &&
		existsSync(join(target.anchorRoot, "backups", name.slice(0, -5)));
}

/** A cache bundle is retired whole, never left as a partially deleted reusable environment. */
function expiredBytes(path: string, cutoff: bigint): bigint | null {
	let bytes = 0n;
	const pending = [path];
	while (pending.length > 0) {
		const current = pending.pop()!;
		const stat = info(current);
		if (stat === null || stat.isSymbolicLink() || stat.mtimeNs > cutoff || PROTECTED_NAMES[basename(current)] === true) return null;
		if (stat.isFile()) {
			if (stat.nlink !== 1n) return null;
			bytes += stat.size;
		} else if (stat.isDirectory()) {
			const directory = opendirSync(current);
			try {
				for (let entry = directory.readSync(); entry !== null; entry = directory.readSync()) pending.push(join(current, entry.name));
			} finally { directory.closeSync(); }
		} else return null;
	}
	return bytes;
}
/** The class of the liveness readback failure, one sanitized token: the producer reason carries
 *  file names and stderr text, and this value is written to the report (RECLAIMEXIT1). */
let lsofFailureClass: string | null = null;
function failureClass(why: string): string {
	const token = why.split(/[^A-Za-z0-9_-]+/).find(part => part !== "") ?? "";
	return token.slice(0, 40) || "unknown";
}
/** The one bounded-capture contract: scratch.ts's defaultRunner keeps timedOut/truncated and the
 *  complete-spool fallback, so a cut-off capture is classified as truncation (and retried through
 *  the full name walk) instead of collapsing into an anonymous rc that no fallback can select. */
function sdkSnapshot(run: ScratchRunner = defaultRunner): Set<string> | null {
	lsofFailureClass = null;
	// LOADSCALE1: omit the fixed timeout so the shared liveness probe uses its load-scaled window;
	// a 15 s fixed cap times out on a loaded Studio and makes a Live-valid run unverifiable.
	return takeLsofSnapshot(run, undefined, why => { lsofFailureClass = failureClass(why); });
}
function heldEntries(snapshot: Set<string>, root: string): Set<string> {
	const names = new Set<string>(), roots = new Set([root]);
	// lsof reports the canonical path while a temp root may be reached through /var ->
	// /private/var; both names denote the same directory and both must count as held.
	try { roots.add(realpathSync(root)); } catch { /* keep the caller's spelling when it cannot resolve */ }
	for (const base of roots) {
		const prefix = `${base}/`;
		for (const path of snapshot) if (path.startsWith(prefix)) {
			const tail = path.slice(prefix.length), slash = tail.indexOf("/");
			names.add(slash < 0 ? tail : tail.slice(0, slash));
		}
	}
	return names;
}
function safeText(text: string, home: string): string {
	return redactFullTestCause({ cause_code: "", cause_name: "", cause_message: text, cause_stack_head: null }, [home]).cause_message;
}

/** Enforce registered expiry only; no browser/process is stopped and no production job is enabled here. */
export async function retainFleetCaches(home: string, recordPath: string, options: CacheRetentionOptions = {}): Promise<CacheRetentionReport> {
	const now = options.nowMs ?? Date.now();
	if (!Number.isSafeInteger(now) || now < 0 || !isAbsolute(recordPath) || resolve(recordPath) !== recordPath) throw new Error("CACHE_RETAIN_ARGUMENT_INVALID");
	if (options.budgetMs !== undefined && (!Number.isFinite(options.budgetMs) || options.budgetMs < 0)) throw new Error("CACHE_RETAIN_ARGUMENT_INVALID");
	const clockMs = options.clockMs ?? Date.now;
	const deadline = options.budgetMs === undefined ? Infinity : clockMs() + options.budgetMs;
	const budgetExhausted = (): boolean => clockMs() >= deadline;
	const cursorPath = options.cursorPath ?? join(dirname(recordPath), "cache-retain.cursor.json");
	const targets = cacheRetentionTargets(home, options.stateRoot);
	let cursor = readCacheRetainCursor(cursorPath);
	if (cursor !== null) {
		const target = targets[cursor.targetIndex];
		if (target === undefined || target.id !== cursor.targetId || target.root !== cursor.targetRoot) cursor = null;
		else {
			try {
				const rootInfo = safeRoot(target.anchorRoot, target.root);
				if (rootInfo === null || rootInfo.dev.toString() !== cursor.anchorDev || rootInfo.ino.toString() !== cursor.anchorIno) cursor = null;
			} catch { cursor = null; }
		}
	}
	const cursorFor = (targetIndex: number, lastEntry: string | null): CacheRetainCursor | null => {
		const target = targets[targetIndex];
		if (target === undefined) return null;
		try {
			const rootInfo = safeRoot(target.anchorRoot, target.root);
			if (rootInfo === null) return null;
			return { version: CACHE_RETAIN_CURSOR_VERSION, targetIndex, targetId: target.id, targetRoot: target.root,
				anchorDev: rootInfo.dev.toString(), anchorIno: rootInfo.ino.toString(), lastEntry };
		} catch { return null; }
	};
	let partial = false;
	// Persistent coordination, not a temp directory: fixtures and alternate state roots stay isolated.
	const journalState = join(dirname(recordPath), "cache-retain.locks");
	const journalOptions = { deadline_s: 5, durable: true, mode: 0o600, state_dir: journalState };
	const report: CacheRetentionReport = { overall: "OK", removed: 0, kept: 0, held: 0, bytesRemoved: 0, directories: [], errors: [] };
	// The class belongs to the run that performed the readback: a caller supplying its own
	// observation must never inherit the previous invocation's reason token (review finding, P2).
	const readback = options.openFiles === undefined;
	// The repeated check keeps TypeScript's narrowing on options.openFiles (undefined is not a
	// snapshot, and only the readback branch can carry a failure class).
	const snapshot = options.openFiles === undefined ? sdkSnapshot(options.lsofRunner) : options.openFiles;
	if (snapshot === null) {
		report.overall = "UNVERIFIED";
		report.errors.push("CACHE_RETAIN_LIVENESS_UNAVAILABLE");
		// The class only: the raw producer reason carries file names, and one token is enough for a
		// detector to tell a cut-off capture from a missing lsof (RECLAIMEXIT1) - never for a run
		// that took its observation from the caller instead of reading it.
		if (readback && lsofFailureClass !== null && lsofFailureClass !== "unknown")
			report.errors.push(`CACHE_RETAIN_LIVENESS_REASON_${lsofFailureClass.toUpperCase().replace(/-/g, "_")}`);
		return report;
	}
	let processedSinceCheckpoint = 0;
	for (let targetIndex = 0; targetIndex < targets.length; targetIndex++) {
		if (cursor !== null && targetIndex < cursor.targetIndex) continue;
		const target = targets[targetIndex]!;
		const row: CacheRetentionDirectory = { id: safeText(target.id, home), max_age_ms: target.maxAgeMs, status: "COMPLETE", removed: 0, kept: 0, held: 0 };
		report.directories.push(row);
		try {
			const rootInfo = safeRoot(target.anchorRoot, target.root);
			if (rootInfo === null) { row.status = "ABSENT"; continue; }
			if (snapshot.has(target.root) || (target.guardRoot !== null && snapshotClear(snapshot, target.guardRoot) !== true)) {
				row.status = "HELD"; row.held++; report.held++; continue;
			}
			if (budgetExhausted()) {
				row.status = "PARTIAL"; partial = true;
				writeCacheRetainCursor(cursorPath, cursorFor(targetIndex, cursor !== null && cursor.targetIndex === targetIndex ? cursor.lastEntry : null));
				break;
			}
			const held = target.guardRoot === null ? heldEntries(snapshot, target.root) : null;
			const cutoff = BigInt(now - target.maxAgeMs) * 1_000_000n;
			const names: string[] = [];
			const directory = opendirSync(target.root);
			try {
				for (let entry = directory.readSync(); entry !== null; entry = directory.readSync()) names.push(entry.name);
			} finally { directory.closeSync(); }
			names.sort();
			const resumeAfter = cursor !== null && cursor.targetIndex === targetIndex ? cursor.lastEntry : null;
			let lastProcessed = resumeAfter;
			let stopped = false;
			for (const name of names) {
				if (resumeAfter !== null && name <= resumeAfter) continue;
				const path = join(target.root, name);
				if (path === recordPath || recordPath.startsWith(`${path}/`) || path === journalState ||
					journalState.startsWith(`${path}/`) || !selected(target, name)) continue;
				if (budgetExhausted()) {
					row.status = "PARTIAL"; partial = true; stopped = true;
					writeCacheRetainCursor(cursorPath, cursorFor(targetIndex, lastProcessed));
					break;
				}
				const before = info(path);
				if (before === null) continue;
				if (held?.has(name) || protectedEntry(target, path, name)) { row.held++; report.held++; }
				else {
					const bytes = expiredBytes(path, cutoff);
					if (bytes === null) { row.kept++; report.kept++; }
					else {
						const total = BigInt(report.bytesRemoved) + bytes;
						if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("CACHE_RETAIN_BYTES_UNREPRESENTABLE");
						const event = { at: new Date(now).toISOString(), target: safeText(target.id, home), entry: safeText(name, home),
							path_sha256: createHash("sha256").update(path).digest("hex"), bytes: Number(bytes) };
						await appendJsonl(recordPath, state => {
							if (state.size >= JOURNAL_ADMISSION_BYTES) throw new Error("CACHE_RETAIN_JOURNAL_FULL");
							return { ...event, event: "planned" };
						}, journalOptions);
						const currentRoot = safeRoot(target.anchorRoot, target.root), current = info(path);
						if (currentRoot === null || currentRoot.dev !== rootInfo.dev || currentRoot.ino !== rootInfo.ino ||
							current === null || current.dev !== before.dev || current.ino !== before.ino || current.mtimeNs !== before.mtimeNs || current.size !== before.size) {
							row.held++; report.held++;
						} else if (expiredBytes(path, cutoff) !== bytes) {
							// The durable journal can wait on another writer; a directory inode alone misses refreshed descendants.
							row.held++; report.held++;
						} else {
							rmSync(path, { recursive: before.isDirectory() });
							row.removed++; report.removed++; report.bytesRemoved = Number(total);
							await appendJsonl(recordPath, () => ({ ...event, event: "removed" }), journalOptions);
						}
					}
				}
				lastProcessed = name;
				processedSinceCheckpoint++;
				if (processedSinceCheckpoint >= CURSOR_CHECKPOINT_ENTRIES) {
					writeCacheRetainCursor(cursorPath, cursorFor(targetIndex, lastProcessed));
					processedSinceCheckpoint = 0;
				}
			}
			if (stopped) break;
		} catch (error) {
			const reason = error instanceof Error ? error.message : "CACHE_RETAIN_IO_FAILED";
			row.status = reason.includes("UNSAFE") || reason.includes("OUTSIDE_HOME") ? "UNSAFE" : "FAILED";
			report.overall = "FINDINGS";
			report.errors.push(`${safeText(target.id, home)}: ${safeText(reason, home)}`);
		}
	}
	if (partial) {
		if (report.overall === "OK") report.overall = "PARTIAL";
	} else {
		try {
			const kit = options.stateRoot ?? join(home, ".local", "state", "omp-kit");
			const grace = options.ledgerPrune?.graceMs ?? LEDGER_PRUNE_GRACE_MS;
			const pruned = pruneDeadRepoLedgerFiles(kit, {
				nowMs: options.ledgerPrune?.nowMs ?? now,
				graceMs: grace,
				exists: options.ledgerPrune?.exists,
			});
			report.directories.push({ id: "kit-write-ledger", max_age_ms: grace, status: "COMPLETE",
				removed: pruned.removed, kept: pruned.kept, held: 0 });
			report.removed += pruned.removed;
			report.kept += pruned.kept;
			if (pruned.errors.length > 0) {
				report.overall = "FINDINGS";
				for (const error of pruned.errors.slice(0, 5)) report.errors.push(`kit-write-ledger: ${safeText(error, home)}`);
			}
		} catch (error) {
			report.overall = "FINDINGS";
			report.errors.push(`kit-write-ledger: ${safeText(error instanceof Error ? error.message : "LEDGER_PRUNE_FAILED", home)}`);
		}
		writeCacheRetainCursor(cursorPath, null);
	}
	return report;
}

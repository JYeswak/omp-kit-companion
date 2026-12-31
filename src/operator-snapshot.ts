import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync, unwatchFile, watchFile, type Stats } from "node:fs";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { installedJobOwnedState, type OwnedStatePath } from "./service.ts";
import { managedBrowserProfileRoots } from "./cache-retain.ts";
import { CLAUDE_SAVE_RECEIPT_PATTERN } from "./ledger-retain.ts";
import { relativePathWithinRoot } from "./paths.ts";

/** Profile files the kit could write; agent.db, sessions and caches change under normal agent use and are not watched. */
const PROFILE_FILES = ["config.yml", "config.yaml", "config.json", "settings.json"] as const;
const MAX_ENTRIES_PER_ROOT = 20_000;
const MAX_BYTES_PER_ROOT = 512 * 1024 * 1024;
/**
 * The kit state root holds tens of thousands of small service records plus gigabyte release tarballs on a
 * real machine; lstat is cheap but content-hashing is not. Roots carrying the watched state root (see
 * WatchedPaths.stateRoot) allow far more entries, hash only small files, and record larger files by stable
 * metadata. The hash/metadata line is per-file size, never a cumulative position, so before/after snapshots
 * classify every path identically. Every other watched root keeps the strict budgets above.
 */
const MAX_STATE_ENTRIES_PER_ROOT = 500_000;
const MAX_STATE_FILE_HASH_BYTES = 1_048_576;
const MAX_CONCURRENT_WRITER_CANDIDATES = 50;
const CONCURRENT_WRITER_PROBE_MS = 1_000; // Timeout never counts as writer evidence; unobserved changes remain failures.
const EMPTY_CONCURRENT_WRITER_PATHS: ReadonlySet<string> = new Set();
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
// cc-spool writes one UTC day file directly under its kit producer directory.
const KIT_DAY_FILE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}\.jsonl$/;
const SELF_REPLAY_BEAD = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function kitDayFile(directory: string, path: string): boolean {
	if (!path.startsWith(directory) || dirname(path) !== directory) return false;
	const name = basename(path);
	return name.length === 16 && KIT_DAY_FILE.test(name);
}

function selfReplayFile(directory: string, path: string): boolean {
	if (!path.startsWith(directory) || dirname(path) !== directory) return false;
	const name = basename(path);
	return name.endsWith(".json") && SELF_REPLAY_BEAD.test(name.slice(0, -5));
}

function fencedFileIdentity(stat: Stats): string | undefined {
	if (!stat.isFile() || !Number.isSafeInteger(stat.dev) || !Number.isSafeInteger(stat.ino) ||
		!Number.isSafeInteger(stat.nlink)) return undefined;
	return `${stat.nlink}:${stat.dev}:${stat.ino}:${stat.mode}`;
}

/**
 * Volatile browser cache directory names: regenerable HTTP/GPU/code caches a browser rewrites on its own
 * clock (tonight: a long-running Chrome's Cache/Cache_Data under the state root). The kit never writes these
 * names under a watched root — its own caches live in the isolated run's private XDG dirs and release bytecode
 * caches are pre-sealed read-only — so skipping the subtree cannot mask a kit write. Matching is exact and
 * case-sensitive (Chromium's on-disk spellings); profile data beside the caches stays watched.
 */
const VOLATILE_CACHE_DIR_NAMES: Record<string, true> = {
 Cache: true, Cache_Data: true, "Code Cache": true, GPUCache: true, DawnCache: true,
};

/**
 * Live-fleet namespaces of the kit state root: every seat's guard/wake/write-ledger/upgrade-notice extensions
 * append their own records, seats' `omp-kit send` drops land in send-drop, scratch accounting churns on its own
 * clock, the installed kit-update job records its own runs, and live seats rewrite their own runtime state on
 * their own clock: goal-state records (extensions/kit-goal-state.ts), the imessage-bridge relay cursors and
 * delivery ledgers (src/imessage-bridge.ts), and the send plane's locks and pending proofs (src/send.ts).
 * UPDPOST1 (0.2.138 and 0.2.139 installs ended PARTIAL on these): the chief's tick and fleet-guard state (chief/),
 * the model-evidence ledgers (model-evidence/) and the native-tool attempt counters (native-tool-attempts.json),
 * all rewritten every few seconds by running seats and chief ticks, never by an install.
 * None are kit install writes, and the post-run concurrent-writer probe cannot catch writes minutes apart,
 * so the snapshot does not judge them. Matched by exact top-level name, literal top-level prefix, whole
 * subdirectory, or anchored file prefix inside one named subdirectory (never a broad pattern).
 * UPDPOST1 again (0.2.147 install, receipt 95d0b12e ended PARTIAL on `pregrade/skill-library-growth-fy7c.json`): eight more
 * state-root directories written by fleet processes on their own clock, measured by newest mtime under the state root on
 * 2026-11-23 (all within 4 h): pregrade/ (SkillGrowth's pre-close gate evidence), verify-evidence/ and verify-ledger-control/
 * (omp-kit verify, src/verify-ledger.ts), tracker-snapshot/ and reopen-rate/ (src/cache-retain.ts), suite-lease/ (the
 * full-suite lease, scripts/suite-lease.sh), checkout-archive/ (src/checkout-reap.ts) and scratch-quarantine/ (src/scratch.ts).
 * UPDPOST1 a third time (0.2.149 install, receipt 67237002 ended PARTIAL on `model-activity/2026-11-24.jsonl`): model-activity/ (the
 * per-day model-work ledgers every seat's extensions/kit-model-activity.ts appends to) and kitlib-jsonl/ (the lock files each
 * kitlib jsonl writer takes beside such a ledger, src/kitlib/jsonl.ts), both rewritten by running seats on their own clock.
 * UPDPOST1 build-box replay (2026-12-31): the installed default service jobs and seat extensions write these
 * state-root paths on their own clocks and were still watched: seat/ and seat-names/ (extensions/kit-seat.ts,
 * extensions/kit-seat-identity.ts), fleet-lessons/ (src/fleet-lessons.ts, the installed fleet-lessons job),
 * close-permit/ (src/verify-close-permit.ts, written and removed by the installed close-pass job's verify),
 * approval/ (src/approval-binding.ts), brief-cache/ (src/brief.ts), checkouts/ (src/fleet-guard/checkout-lifecycle.ts),
 * land-fleet/ (src/land-fleet-lock.ts), loop-close.json and loop-close-runs.jsonl (src/loop-close.ts, the
 * loop-close job), and ovnfs-reap.json (src/checkout-reap-command.ts, the ovnfs-reaper job). A write by any
 * other process to an operator file still fails.
 * Everything else under the state root stays watched.
 */
const LIVE_FLEET_TOP_FILES: Record<string, true> = {
	"gate-events.jsonl": true, "mail-wake.jsonl": true, "native-tool-attempts.json": true, "scratch-budgets.json": true,
	"loop-close.json": true, "loop-close-runs.jsonl": true, "ovnfs-reap.json": true,
};
const LIVE_FLEET_TOP_PREFIXES: readonly string[] = ["kit-update-job-", "git-lock-rate.", "upgrade-notice-"];
const LIVE_FLEET_SUBDIRS: Record<string, true> = {
	"chief": true, "goal-state": true, "inbox-wake": true, "model-evidence": true, "scratch-users": true, "send-drop": true, "send-locks": true, "tern-pending": true, "write-ledger": true,
	"pregrade": true, "verify-evidence": true, "verify-ledger-control": true, "tracker-snapshot": true, "reopen-rate": true, "suite-lease": true, "checkout-archive": true, "scratch-quarantine": true,
	"model-activity": true, "kitlib-jsonl": true,
	"seat": true, "seat-names": true, "fleet-lessons": true, "close-permit": true, "approval": true, "brief-cache": true,
	"checkouts": true, "land-fleet": true,
};
/** Anchored file prefixes inside one named subdirectory: the rest of that subdirectory stays watched. */
const LIVE_FLEET_SUBDIR_PREFIXES: Record<string, readonly string[]> = { "jobs": ["imessage-bridge."] };

/**
 * POSTCHECKQUEUE1 (ompkit-3isy.2): the hand-fed lane queues. The chief appends bead ids to feed a lane
 * (docs/factory-floor-map.md P1) and `lane-queue.sh` pops one per loop iteration (docs/conveyor-stopgaps.md),
 * so a postcheck taken while the lane layer is live sees these files change. Each EXACT state-root path is
 * mapped to its declared producers; `triage/` itself, an unregistered sibling under it, a nested path, a
 * look-alike suffix and any other state-root file stay watched, so this is never a directory or wildcard
 * exemption. A plain append carries no writer identity the kit can verify, so the mapping is a declaration:
 * an unregistered path is still a postcheck failure, and a registered path written by something else is
 * indistinguishable from its producer — the limit is stated in changelog.d/3isy2.md rather than implied.
 */
export type LaneQueueProducer = "chief" | "lane-queue.sh";
export const LANE_QUEUE_PRODUCERS: Record<string, readonly LaneQueueProducer[]> = {
	"triage/queue-HOT.txt": ["chief", "lane-queue.sh"],
	"triage/queue-HOT2.txt": ["chief", "lane-queue.sh"],
	"triage/queue-COLD.txt": ["chief", "lane-queue.sh"],
	"triage/queue-COLD2.txt": ["chief", "lane-queue.sh"],
	"triage/queue-REMOTE.txt": ["chief", "lane-queue.sh"],
};

/**
 * The declared producers for one exact lane-queue path under `stateRoot`, or null when the path is not one of
 * the registered files. Matching is exact: no prefix, suffix, nested or normalised form qualifies.
 */
export function laneQueueProducers(stateRoot: string, path: string): readonly LaneQueueProducer[] | null {
	const rel = relative(stateRoot, path);
	if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
	return Object.hasOwn(LANE_QUEUE_PRODUCERS, rel) ? LANE_QUEUE_PRODUCERS[rel]! : null;
}

/**
 * The live-fleet anchor for a path under the state root, or null when the path stays watched. Top-level
 * live files anchor at themselves; anything under a live subdirectory anchors at that subdirectory; a file
 * directly under a prefixed subdirectory whose name carries the anchored prefix anchors at itself.
 */
function liveFleetAnchor(stateRoot: string, path: string): string | null {
	const rel = relative(stateRoot, path);
	if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
	// A registered lane queue anchors at its own exact path; `triage/` never becomes live state as a whole.
	if (Object.hasOwn(LANE_QUEUE_PRODUCERS, rel)) return path;
	const slash = rel.indexOf("/");
	if (slash === -1) {
		if (LIVE_FLEET_TOP_FILES[rel] === true || LIVE_FLEET_SUBDIRS[rel] === true) return path;
		if (LIVE_FLEET_TOP_PREFIXES.some(prefix => rel.startsWith(prefix))) return path;
		return null;
	}
	const top = rel.slice(0, slash);
	if (LIVE_FLEET_SUBDIRS[top] === true) return join(stateRoot, top);
	const rest = rel.slice(slash + 1);
	if (!rest.includes("/")) {
		const prefixes = LIVE_FLEET_SUBDIR_PREFIXES[top];
		if (prefixes !== undefined && prefixes.some(prefix => rest.startsWith(prefix))) return path;
	}
	return null;
}

/** True when `path` is, or lies under, state an installed service job writes on its own clock. */
export function isOwnedState(owned: readonly OwnedStatePath[], path: string): boolean {
	return owned.some(entry => {
		const rel = relative(entry.path, path);
		if (rel.startsWith("..") || isAbsolute(rel)) return false;
		if (!entry.names) return true;
		return rel !== "" && entry.names(rel.split("/")[0]!);
	});
}

export type WatchedPaths = string[] & { owned?: readonly OwnedStatePath[]; liveState?: readonly string[]; stateRoot?: string | null };
type FencedDirectorySnapshot = { directory: string; physical: string | null; identity: string | null; files: Map<string, string> };
type WakeLedgerSnapshot = {
	path: string;
	file?: { physical: string; identity: string; size: number };
};
type RetentionDirectorySnapshot = FencedDirectorySnapshot & { images: Map<string, string> };
type IsolatedStateSnapshot = {
	directory: string; physical: string | null; identity: string | null; unsafe: Set<string>;
};
export type WatchedSnapshot = {
	entries: Map<string, string>; incomplete: string[]; liveState?: string[];
	kitSpool?: FencedDirectorySnapshot; selfReplay?: FencedDirectorySnapshot;
	wakeLedger?: WakeLedgerSnapshot; retainedReceipts?: RetentionDirectorySnapshot;
	isolatedState?: IsolatedStateSnapshot;
	/** Git work trees under the state root recorded by directory identity only (POSTCHECKWORKTREE1). */
	opaqueWorkTrees?: string[];
};
export type WatchedComparison = {
	unchanged: boolean; complete: boolean; watched: number;
	changed_paths: string[]; incomplete_paths: string[];
	/** Declared live namespaces (kit-managed browser profiles, live-fleet state), not hashed or judged as operator files. */
	live_state_paths?: string[];
	skipped_paths: { path: string; reason: "skipped-concurrent-writer" }[];
	/** Changes under the live-fleet namespaces the isolated test ran fenced off from (operatorWriteFence). */
	skipped_live_writer_paths?: { path: string; reason: "skipped-live-writer"; evidence: LiveWriterEvidence }[];
};

/**
 * Watch operator-side paths a kit run could plausibly write: OMP profile config files, rule and extension
 * directories, installed plugins, and the kit state root. Live scenarios run in a private HOME, so these
 * paths are compared before and after the run. Installed service-owned state, canonical kit-managed browser
 * profiles and known volatile browser cache subtrees are ignored as declared exceptions. A changed regular
 * file elsewhere is skipped only when its contents change again after the test runner exits, or when it lies
 * under a live-fleet namespace every isolated-test process ran write-fenced off from (liveWriterPaths).
 */
export function operatorWatchedPaths(home: string, stateRoot: string | null, owned: readonly OwnedStatePath[] = installedJobOwnedState(home)): WatchedPaths {
	const profileDirs = [join(home, ".omp", "agent")];
	const pluginDirs = [join(home, ".omp", "plugins")];
	try {
		for (const name of readdirSync(join(home, ".omp", "profiles")).sort()) {
			const root = join(home, ".omp", "profiles", name);
			profileDirs.push(join(root, "agent"));
			pluginDirs.push(join(root, "plugins"));
		}
	} catch { /* no named profiles */ }
	const paths: WatchedPaths = [join(home, ".omp", "settings.json"), join(home, ".agents", "rules"), join(home, ".agents", "omp-kit-ownership.json"),
		join(home, ".omp", "omp-extensions")];
	for (const dir of profileDirs) paths.push(...PROFILE_FILES.map(name => join(dir, name)), join(dir, "rules"));
	// OMP links one package and updates these two registry files; plugin caches are unrelated state.
	for (const dir of pluginDirs) paths.push(join(dir, "node_modules", "omp-kit-companion"),
		join(dir, "installed_plugins.json"), join(dir, "omp-plugins.lock.json"));
	if (stateRoot) paths.push(stateRoot);
	paths.owned = owned;
	paths.liveState = managedBrowserProfileRoots(home, stateRoot ?? undefined);
	paths.stateRoot = stateRoot;
	return paths;
}

function observeIsolatedState(state: IsolatedStateSnapshot, path: string, stat: Stats, ownerUid: number | undefined): void {
	if (stat.uid !== ownerUid || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))) {
		state.unsafe.add(path);
		return;
	}
	if (path !== state.directory || !stat.isDirectory() || !Number.isSafeInteger(stat.dev) || !Number.isSafeInteger(stat.ino)) return;
	try {
		state.physical = realpathSync(path);
		state.identity = `${stat.dev}:${stat.ino}`;
	} catch { /* No physical root proof: keep comparing without attribution. */ }
}

/** Compare content and mode; kit day files also pin file identity for out-of-process writer attribution. */
export function snapshotWatched(
	paths: readonly string[] & { owned?: readonly OwnedStatePath[]; liveState?: readonly string[]; stateRoot?: string | null },
	options?: { trackRetainedReceipts?: boolean; trackIsolatedState?: boolean; opaqueWorkTrees?: boolean },
): WatchedSnapshot {
	const entries = new Map<string, string>();
	const incomplete: string[] = [];
	const liveState = new Set<string>();
	const opaque: string[] = [];
	const namespaces = paths.stateRoot ? fenceNamespaces(paths.stateRoot) : null;
	const kitSpool: FencedDirectorySnapshot | undefined = namespaces
		? { directory: namespaces.kitSpool, physical: null, identity: null, files: new Map() } : undefined;
	const selfReplay: FencedDirectorySnapshot | undefined = namespaces
		? { directory: namespaces.selfReplay, physical: null, identity: null, files: new Map() } : undefined;
	const wakeLedger: WakeLedgerSnapshot | undefined = namespaces ? { path: namespaces.wakeLedger } : undefined;
	const retainedReceipts: RetentionDirectorySnapshot | undefined = options?.trackRetainedReceipts && paths.stateRoot
		? { directory: paths.stateRoot, physical: null, identity: null, files: new Map(), images: new Map() } : undefined;
	const retentionPrefix = retainedReceipts && join(retainedReceipts.directory, "claude-save-");
	const isolatedState: IsolatedStateSnapshot | undefined = options?.trackIsolatedState && paths.stateRoot
		? { directory: paths.stateRoot, physical: null, identity: null, unsafe: new Set() } : undefined;
	const ownerUid = isolatedState ? process.getuid?.() : undefined;
	for (const root of paths) {
		if (!isAbsolute(root)) throw new Error("watched paths must be absolute");
		// Only the state root relaxes: every profile, rule, extension and plugin root keeps the strict caps.
		const relaxed = paths.stateRoot != null && root === paths.stateRoot;
		const maxEntries = relaxed ? MAX_STATE_ENTRIES_PER_ROOT : MAX_ENTRIES_PER_ROOT;
		let count = 0, bytes = 0, overflow = false;
		const visit = (path: string): void => {
			if (overflow) return;
			const retentionName = retentionPrefix && path.startsWith(retentionPrefix) && dirname(path) === retainedReceipts?.directory
				? basename(path) : null;
			const retention = retentionName !== null &&
				CLAUDE_SAVE_RECEIPT_PATTERN.test(retentionName.endsWith(".gz") ? retentionName.slice(0, -3) : retentionName)
				? retainedReceipts : undefined;
			const owned = paths.owned && isOwnedState(paths.owned, path);
			if (owned && !retention) return;
			if (retention) retention.images.set(path, "unverified");
			// Do not traverse live profiles: SQLite/LevelDB files can disappear or change mid-read.
			if (paths.liveState?.includes(path)) { liveState.add(path); return; }
			// Live-fleet namespaces of the state root churn on their own clock during the isolated run and
			// are never kit install writes: skip them like the live browser profiles, anchored for the report.
			if (relaxed) {
				const anchor = liveFleetAnchor(paths.stateRoot!, path);
				if (anchor !== null) { liveState.add(anchor); return; }
			}
			let stat;
			try { stat = lstatSync(path); }
			catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") {
					retention?.images.delete(path);
					if (!owned) entries.set(path, "absent");
					return;
				}
				if (!owned) incomplete.push(path);
				return;
			}
			if (relaxed && isolatedState) observeIsolatedState(isolatedState, path, stat, ownerUid);
			if (owned && (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_STATE_FILE_HASH_BYTES)) return;
			if (++count > maxEntries) { overflow = true; incomplete.push(root); return; }
			const mode = (stat.mode & 0o7777).toString(8);
			// POSTCHECKWORKTREE1: a git work tree under the state root (a research repository, a gate checkout) is
			// another program's tree: 1.6 million files and 13,000-file scratch exports in one of them overflowed the
			// entry cap and the attribution cap on the Studio (0.2.230 update, receipt c667ebaa). The caller asks for
			// this only when the whole state root is write-denied for the isolated test; the tree is recorded by its
			// directory identity, and unprovenOpaqueWorkTrees fails it when that fence is not proven after the run.
			if (relaxed && options?.opaqueWorkTrees && path !== root && stat.isDirectory() && existsSync(join(path, ".git"))) {
				entries.set(path, `worktree:${mode}:${stat.dev}:${stat.ino}`);
				opaque.push(path);
				liveState.add(path);
				return;
			}
			if (stat.isSymbolicLink()) { entries.set(path, `link:${readlinkSync(path)}`); return; }
			if (stat.isFile()) {
				if (path === wakeLedger?.path) {
					const wakeIdentity = fencedFileIdentity(stat);
					const uid = process.getuid?.();
					if (wakeIdentity?.startsWith("1:") && uid !== undefined && stat.uid === uid) {
						try {
							const physical = realpathSync(path);
							const observed = lstatSync(path);
							if (fencedFileIdentity(observed) === wakeIdentity && observed.uid === uid && observed.size === stat.size)
								wakeLedger.file = { physical, identity: wakeIdentity, size: stat.size };
						} catch { /* An unproved file stays watched, without writer attribution. */ }
					}
				}
				const retained = retention && stat.size <= MAX_STATE_FILE_HASH_BYTES && stat.nlink === 1 ? retention : undefined;
				const fencedDirectory = kitSpool && kitDayFile(kitSpool.directory, path) ? kitSpool
					: selfReplay && selfReplayFile(selfReplay.directory, path) ? selfReplay : retained;
				const fileIdentity = fencedDirectory && fencedFileIdentity(stat);
				// A large state file is recorded by stable metadata, never content-hashed: an append or
				// rewrite still changes size or mtime, while the bulk never counts toward a byte budget.
				// The `file:` prefix keeps concurrent-writer attribution working on these entries.
				if (relaxed && stat.size > MAX_STATE_FILE_HASH_BYTES) {
					entries.set(path, `file:${mode}:meta:${stat.size}:${stat.mtimeMs}`);
					if (fileIdentity !== undefined) fencedDirectory!.files.set(path, fileIdentity);
					return;
				}
				if (!relaxed) {
					bytes += stat.size;
					if (bytes > MAX_BYTES_PER_ROOT) { overflow = true; incomplete.push(root); return; }
				}
				try {
					const entry = `file:${mode}:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
					if (!owned) entries.set(path, entry);
					if (fileIdentity !== undefined && fileIdentity === fencedFileIdentity(lstatSync(path))) {
						fencedDirectory!.files.set(path, fileIdentity);
						retained?.images.set(path, entry);
					}
				} catch { if (!owned) incomplete.push(path); }
				return;
			}
		if (stat.isDirectory()) {
			// A volatile browser cache is never operator state the kit could corrupt: skip the subtree
			// wholesale, so neither its churn nor its bulk counts toward changes, reads, or budgets.
			// The watched root itself is by construction kit-relevant and is never skipped.
			if (path !== root && VOLATILE_CACHE_DIR_NAMES[basename(path)] === true) return;
			entries.set(path, `dir:${mode}`);
			const fencedDirectory = kitSpool?.directory === path ? kitSpool : selfReplay?.directory === path ? selfReplay
				: retainedReceipts?.directory === path ? retainedReceipts : undefined;
			if (fencedDirectory) {
				try { fencedDirectory.physical = realpathSync(path); } catch { incomplete.push(path); }
				if (Number.isSafeInteger(stat.dev) && Number.isSafeInteger(stat.ino))
					fencedDirectory.identity = `${stat.dev}:${stat.ino}`;
			}
			let children: string[];
			try { children = readdirSync(path).sort(); } catch { incomplete.push(path); return; }
			for (const child of children) visit(join(path, child));
			return;
		}
			entries.set(path, `other:${mode}`);
		};
		visit(root);
	}
	return { entries, incomplete, ...(liveState.size ? { liveState: [...liveState].sort() } : {}),
		...(kitSpool && { kitSpool }), ...(selfReplay && { selfReplay }), ...(wakeLedger && { wakeLedger }),
		...(retainedReceipts && { retainedReceipts }), ...(isolatedState && { isolatedState }),
		...(opaque.length ? { opaqueWorkTrees: opaque } : {}) };
}

/**
 * The work trees a snapshot recorded by identity only, when the run's fence does not prove the isolated test was
 * denied writes to the whole physical state root: their contents were never compared, so each is a failure.
 */
export function unprovenOpaqueWorkTrees(before: WatchedSnapshot, after: WatchedSnapshot, fence: WriteFence | null): string[] {
	const trees = [...new Set([...(before.opaqueWorkTrees ?? []), ...(after.opaqueWorkTrees ?? [])])].sort();
	return trees.length && provenStateRoot(before, after, fence) === null ? trees : [];
}

/** A path fence cannot explain a write through an existing hard link or redirected ancestor. */
export function ambiguousIsolatedStatePath(path: string, before: WatchedSnapshot, after: WatchedSnapshot): boolean {
	const state = before.isolatedState ?? after.isolatedState;
	if (!state || relativePathWithinRoot(state.directory, path) === null) return false;
	if (!before.isolatedState || after.isolatedState?.directory !== state.directory) return true;
	for (let current = path; current !== state.directory; current = dirname(current)) {
		if (before.isolatedState.unsafe.has(current) || after.isolatedState.unsafe.has(current)) return true;
	}
	return false;
}

function changedWatchedPaths(before: WatchedSnapshot, after: WatchedSnapshot): string[] {
	const changed = new Set<string>();
	for (const [path, value] of before.entries) if (after.entries.get(path) !== value) changed.add(path);
	for (const path of after.entries.keys()) if (!before.entries.has(path)) changed.add(path);
	for (const [path, identity] of before.kitSpool?.files ?? [])
		if (after.kitSpool?.files.get(path) !== identity) changed.add(path);
	for (const path of after.kitSpool?.files.keys() ?? [])
		if (!before.kitSpool?.files.has(path)) changed.add(path);
	const wake = before.wakeLedger;
	if (wake && wake.path === after.wakeLedger?.path && wake.file?.identity !== after.wakeLedger.file?.identity)
		changed.add(wake.path);
	return [...changed];
}

/** Only a post-run content hash change marks a changed file as concurrent; timed-out or unobserved changes remain failures. */
export async function activeConcurrentWriterPaths(before: WatchedSnapshot, after: WatchedSnapshot): Promise<ReadonlySet<string>> {
	const state = before.isolatedState?.directory;
	const candidates = changedWatchedPaths(before, after)
		.filter(path => after.entries.get(path)?.startsWith("file:") &&
			// A later outside writer cannot vouch for an earlier ambiguous write to fenced state.
			(state === undefined || relativePathWithinRoot(state, path) === null) &&
			path !== before.wakeLedger?.path && path !== after.wakeLedger?.path &&
			!(after.kitSpool && kitDayFile(after.kitSpool.directory, path)))
		.sort()
		.slice(0, MAX_CONCURRENT_WRITER_CANDIDATES);
	if (!candidates.length) return EMPTY_CONCURRENT_WRITER_PATHS;

	// This project targets a lib without Promise.withResolvers; the watcher lifecycle owns its resolver here.
	return new Promise<ReadonlySet<string>>(resolve => {
		const active = new Set<string>();
		const listeners: { path: string; listener: (current: Stats, previous: Stats) => void }[] = [];
		let timer: NodeJS.Timeout | undefined;
		let finished = false;
		const finish = () => {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			for (const { path, listener } of listeners) unwatchFile(path, listener);
			resolve(active);
		};
		const inspect = (path: string) => {
			if (finished || active.has(path)) return;
			const finalValue = after.entries.get(path);
			if (!finalValue?.startsWith("file:")) return;
			let stat;
			try { stat = lstatSync(path); }
			catch { return; }
			if (!stat.isFile()) return;
			const mode = (stat.mode & 0o7777).toString(8);
			if (finalValue.includes(":meta:")) {
				// A large state-root file is recorded by stable metadata, not a content hash: compare
				// metadata against metadata, or every probe would disagree with the snapshot.
				if (`file:${mode}:meta:${stat.size}:${stat.mtimeMs}` !== finalValue) {
					active.add(path);
					if (active.size === candidates.length) finish();
				}
				return;
			}
			let currentHash: string;
			try { currentHash = createHash("sha256").update(readFileSync(path)).digest("hex"); }
			catch { return; }
			if (currentHash !== finalValue.slice(finalValue.lastIndexOf(":") + 1)) {
				active.add(path);
				if (active.size === candidates.length) finish();
			}
		};
		// Bun's macOS fs.watch backend missed writes; poll only the bounded changed-file set.
		timer = setTimeout(finish, CONCURRENT_WRITER_PROBE_MS);
		for (const path of candidates) {
			if (finished) break;
			const listener = (_current: Stats, _previous: Stats) => inspect(path);
			try {
				watchFile(path, { persistent: false, interval: 100 }, listener);
				listeners.push({ path, listener });
			} catch {
				// A path we cannot watch remains an ordinary changed path.
			}
		}
		if (!listeners.length) finish();
	});
}

/**
 * POSTFENCE (ompkit-6gbej): the live fleet writes three state-root namespaces on its own clock during a kit
 * update's isolated test: seat composer records, full-suite verdict logs, and disk-stage admission rows. A
 * file's content (a record's pid, a `.running.<pid>` segment, a row's pid) is written by whoever writes the
 * file, so it never proves who wrote it. Provenance is the fence instead: on darwin every isolated-test
 * process runs under sandbox-exec with this deny-list profile, so a change under these paths cannot be the
 * test's own write.
 * - file-write* is denied on <stateRoot>/composer, <stateRoot>/full-suite-verdicts (subpaths) and
 *   <stateRoot>/disk-stage/receipts.jsonl: create, overwrite, append, unlink, rename and hard links all EPERM.
 * - file-write-unlink is denied on every ancestor directory, so the test cannot rename a namespace away and
 *   recreate it; mkdir -p, touch and writes elsewhere stay allowed.
 * - /bin/ps runs unsandboxed: a sandboxed process cannot exec the setuid ps (rc 126, measured), and ps writes nothing.
 * Nested sandbox-exec still fails (rc 71); no fast or ladder stage uses it.
 * Accepted residual: the fence covers the isolated test's own processes, not IPC. An unsandboxed broker the test
 * can reach (the operator's tmux server, a launchd service, a live omp-kit seat) could write these paths on its
 * behalf. The isolated environment hands the test no such socket or session, and these namespaces are written by
 * seats, verdict runners and `omp-kit heavy`, not by request; such a write would be skipped.
 * Where the platform has no sandbox-exec (Linux), there is no fence and every change under these paths fails.
 */
export type WriteFence = {
	/** The logical state root the comparison judges (as watched); the profile names its physical path. */
	stateRoot: string;
	denied: string[];
	ancestors: string[];
	profile: string;
	profile_sha256: string;
	executable: string;
};
/** Evidence for one skipped change: the fenced namespace and the exact profile every isolated-test process ran under. */
export type LiveWriterEvidence = { source: "write-fence"; namespace: string; profile_sha256: string };
export type LiveWriterContext = {
	stateRoot: string | null;
	/** The fence every isolated-test process in this snapshot window ran under; null means none and nothing is skipped. */
	fence: WriteFence | null;
};

/** The physical path: the deepest existing ancestor resolved, the rest appended (the sandbox judges resolved paths). */
function physicalPath(path: string): string {
	const rest: string[] = [];
	let current = path;
	for (;;) {
		try { return join(realpathSync(current), ...rest.reverse()); }
		catch {
			const parent = dirname(current);
			if (parent === current) return path;
			rest.push(basename(current));
			current = parent;
		}
	}
}

function fenceNamespaces(stateRoot: string) {
	return { composer: join(stateRoot, "composer"), verdicts: join(stateRoot, "full-suite-verdicts"),
		receipts: join(stateRoot, "disk-stage", "receipts.jsonl"), kitSpool: join(stateRoot, "cc", "spool", "kit"),
		selfReplay: join(stateRoot, "self-replay"), wakeLedger: join(stateRoot, "fleet-liveset-wake.jsonl") };
}

function stateWriteDeny(physicalRoot: string): string {
	return `(deny file-write* (subpath ${JSON.stringify(physicalRoot)}))`;
}

/** The write fence for an isolated run, or null where it cannot be applied (not darwin, or no sandbox-exec). */
export function operatorWriteFence(stateRoot: string | null, platform: NodeJS.Platform = process.platform,
	executable: string = SANDBOX_EXEC): WriteFence | null {
	if (!stateRoot || !isAbsolute(stateRoot) || platform !== "darwin" || !existsSync(executable)) return null;
	const physical = fenceNamespaces(physicalPath(stateRoot));
	const denied = [physical.composer, physical.verdicts, physical.receipts, physical.kitSpool, physical.selfReplay, physical.wakeLedger];
	const parents = new Set<string>();
	for (const leaf of [physical.receipts, physical.kitSpool, physical.selfReplay])
		for (let dir = dirname(leaf); dir !== dirname(dir); dir = dirname(dir)) parents.add(dir);
	const ancestors = [...parents];
	const quote = (path: string) => JSON.stringify(path);
	const profile = [
		"(version 1)",
		"(allow default)",
		`(deny file-write* (subpath ${quote(physical.composer)}) (subpath ${quote(physical.verdicts)}) (literal ${quote(physical.receipts)} ${quote(physical.wakeLedger)}) (subpath ${quote(physical.kitSpool)}) (subpath ${quote(physical.selfReplay)}))`,
		`(deny file-write-unlink ${ancestors.map(dir => `(literal ${quote(dir)})`).join(" ")})`,
		'(allow process-exec (literal "/bin/ps") (with no-sandbox))',
		"",
	].join("\n");
	return { stateRoot, denied, ancestors, profile, profile_sha256: createHash("sha256").update(profile).digest("hex"), executable };
}

/** In the installed postcheck, deny the physical state tree while leaving its private HOME/XDG writable. */
export function protectOperatorState(fence: WriteFence | null): WriteFence | null {
	if (!fence) return null;
	const physicalRoot = physicalPath(fence.stateRoot);
	if (dirname(physicalRoot) === physicalRoot || !fence.ancestors.includes(physicalRoot)) return fence;
	const profile = `${fence.profile}${stateWriteDeny(physicalRoot)}\n`;
	return { ...fence, denied: [...fence.denied, physicalRoot], profile,
		profile_sha256: createHash("sha256").update(profile).digest("hex") };
}

function provenStateRoot(before: WatchedSnapshot, after: WatchedSnapshot, fence: WriteFence | null): string | null {
	if (fence?.executable !== SANDBOX_EXEC) return null;
	const prev = before.isolatedState, next = after.isolatedState;
	if (prev?.directory !== fence.stateRoot || next?.directory !== fence.stateRoot ||
		prev.identity === null || prev.identity !== next.identity) return null;
	const physical = prev.physical;
	if (physical === null || physical !== next.physical || !fence.denied.includes(physical) ||
		!fence.ancestors.includes(physical) || !fence.profile.split("\n").includes(stateWriteDeny(physical))) return null;
	return createHash("sha256").update(fence.profile).digest("hex") === fence.profile_sha256 ? physical : null;
}

function fencedStateNamespace(path: string, stateRoot: string, physical: string | null, after: WatchedSnapshot): string | null {
	if (physical === null) return null;
	const rel = relativePathWithinRoot(stateRoot, path);
	if (rel === null) return null;
	if (dirname(path) === stateRoot && CLAUDE_SAVE_RECEIPT_PATTERN.test(basename(path).replace(/\.gz$/, ""))) return null;
	const postimage = after.entries.get(path);
	if (postimage === undefined || postimage === "absent") return stateRoot;
	try { return realpathSync(path) === join(physical, rel) ? stateRoot : null; }
	catch { return null; }
}

/**
 * Changed paths under a fenced live-fleet namespace, when this run's isolated test ran under that fence.
 * Without a fence, or for any other path, nothing is skipped: the change stays a failure.
 */
export function liveWriterPaths(before: WatchedSnapshot, after: WatchedSnapshot, context: LiveWriterContext,
	exclude: ReadonlySet<string> = EMPTY_CONCURRENT_WRITER_PATHS): ReadonlyMap<string, LiveWriterEvidence> {
	const attributed = new Map<string, LiveWriterEvidence>();
	const { stateRoot, fence } = context;
	if (!stateRoot || !fence || fence.stateRoot !== stateRoot) return attributed;
	const namespaces = fenceNamespaces(stateRoot);
	const physicalState = provenStateRoot(before, after, fence);
	// An existing external hard link can bypass a path fence. Pin a single-link inode and
	// mode across both observations, inside the physical directory actually fenced. As
	// elsewhere, the private child has no live write descriptors or broker credentials;
	// the fence does not authenticate arbitrary outside IPC.
	const physicalSpool = before.kitSpool?.physical;
	const spoolFenced = fence?.executable === SANDBOX_EXEC && physicalSpool !== null && physicalSpool !== undefined &&
		after.kitSpool?.physical === physicalSpool && fence.denied.includes(physicalSpool) &&
		before.kitSpool?.directory === namespaces.kitSpool && after.kitSpool.directory === namespaces.kitSpool;
	const priorReplay = before.selfReplay, nextReplay = after.selfReplay;
	// A self-replay receipt is atomically replaced, so pin the parent directory,
	// not the file inode. Both file images still have to be single-link receipts.
	const selfReplayFenced = fence?.executable === SANDBOX_EXEC && priorReplay?.physical != null &&
		priorReplay.physical === nextReplay?.physical && fence.denied.includes(priorReplay.physical) &&
		priorReplay.directory === namespaces.selfReplay && nextReplay.directory === namespaces.selfReplay &&
		priorReplay.identity !== null && priorReplay.identity === nextReplay.identity;
	// .187 rolled back when an already-running seat appended to this exact ledger.
	// Keep it watched: no fence, aliases, replacement, and non-growing writes remain failures.
	const priorWake = before.wakeLedger?.file, nextWake = after.wakeLedger?.file;
	const wakeFenced = fence?.executable === SANDBOX_EXEC && priorWake !== undefined && nextWake !== undefined &&
		before.wakeLedger?.path === namespaces.wakeLedger && after.wakeLedger?.path === namespaces.wakeLedger &&
		priorWake.physical === nextWake.physical && fence.denied.includes(priorWake.physical) &&
		priorWake.identity === nextWake.identity && nextWake.size > priorWake.size;
	const namespaceOf = (path: string) => {
		if (ambiguousIsolatedStatePath(path, before, after)) return null;
		if (wakeFenced && path === namespaces.wakeLedger) return namespaces.wakeLedger;
		if (path === namespaces.receipts) return namespaces.receipts;
		if (relativePathWithinRoot(namespaces.composer, path, true) !== null) return namespaces.composer;
		if (relativePathWithinRoot(namespaces.verdicts, path, true) !== null) return namespaces.verdicts;
		if (spoolFenced && kitDayFile(namespaces.kitSpool, path)) {
			const identity = before.kitSpool?.files.get(path);
			if (identity?.startsWith("1:") && identity === after.kitSpool?.files.get(path)) return namespaces.kitSpool;
		}
		if (selfReplayFenced && selfReplayFile(namespaces.selfReplay, path)) {
			const oldReceipt = !before.entries.has(path) ||
				(before.entries.get(path)?.startsWith("file:600:") && priorReplay.files.get(path)?.startsWith("1:"));
			const newReceipt = after.entries.get(path)?.startsWith("file:600:") && nextReplay.files.get(path)?.startsWith("1:");
			if (oldReceipt && newReceipt) return namespaces.selfReplay;
		}
		// Preserve the stricter rules above even when the isolated test cannot write the broader state tree.
		if (path === namespaces.wakeLedger || relativePathWithinRoot(namespaces.kitSpool, path, true) !== null ||
			relativePathWithinRoot(namespaces.selfReplay, path, true) !== null) return null;
		return fencedStateNamespace(path, stateRoot, physicalState, after);
	};
	// Every changed path is judged: the snapshot entry budgets bound this walk, and an attribution cap
	// let early gate-work churn hide a later independently fenced write (GATECHURN2, ompkit-i58nup.1).
	for (const path of changedWatchedPaths(before, after).sort()) {
		if (exclude.has(path)) continue;
		const namespace = namespaceOf(path);
		if (namespace === null) continue;
		attributed.set(path, { source: "write-fence", namespace, profile_sha256: fence.profile_sha256 });
	}
	return attributed;
}

export function compareWatched(
	before: WatchedSnapshot,
	after: WatchedSnapshot,
	home: string,
	skippedConcurrentWriter?: ReadonlySet<string>,
	skippedLiveWriter?: ReadonlyMap<string, LiveWriterEvidence>,
	fence: WriteFence | null = null,
): WatchedComparison {
	const changed = changedWatchedPaths(before, after);
	const display = (path: string) => path === home || path.startsWith(home + "/") ? `~/${relative(home, path)}` : path;
	// A work tree recorded by identity only counts as unread unless the fence proves the test could not write it.
	const incomplete = [...new Set([...before.incomplete, ...after.incomplete, ...unprovenOpaqueWorkTrees(before, after, fence)])]
		.map(display).sort();
	const concurrent = (path: string) => skippedConcurrentWriter?.has(path) === true;
	const live = (path: string) => !concurrent(path) && skippedLiveWriter?.has(path) === true;
	const changedPaths = changed.filter(path => !concurrent(path) && !live(path)).map(display).sort();
	const skippedPaths = changed.filter(concurrent).map(display).sort()
		.map(path => ({ path, reason: "skipped-concurrent-writer" as const }));
	const liveWriterSkips = changed.filter(live)
		.map(path => ({ path: display(path), reason: "skipped-live-writer" as const, evidence: skippedLiveWriter!.get(path)! }))
		.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
	return {
		unchanged: changed.length === 0,
		complete: incomplete.length === 0,
		watched: before.entries.size,
		changed_paths: changedPaths.slice(0, 50),
		incomplete_paths: incomplete.slice(0, 50),
		live_state_paths: [...new Set([...(before.liveState ?? []), ...(after.liveState ?? [])])].map(display).sort(),
		skipped_paths: skippedPaths.slice(0, 50),
		skipped_live_writer_paths: liveWriterSkips.slice(0, 50),
	};
}

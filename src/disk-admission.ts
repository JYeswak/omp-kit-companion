/**
 * DISKADMIT1 (ompkit-774u.9.8): the kit's one admission rule for creators of large bytes.
 *
 * PACKLEAF1 (ompkit-774u.9.8): this is a leaf module on purpose. `land`, `cli` and the packager's
 * bundled scripts import it, so it may reach only `node:` builtins and kitlib/run — never
 * disk-stage.ts, which statically imports service.ts and, through kit-update, an embedded
 * installer asset that would make every bundle emit two outputs.
 */
import { realpathSync, statfsSync } from "node:fs";
import { isAbsolute } from "node:path";
import process from "node:process";
import { runSync } from "./kitlib/run.ts";

export const DISK_FLOOR_PCT_DEFAULT = 14;
export const DISK_BURST_DEFAULT_BYTES = 5 * 1024 ** 3;
/**
 * `free` is the plain free space (statfs bavail); `important`, when present, is the capacity Apple
 * documents as available to important user writes - counted free plus the purgeable space the OS
 * reclaims on demand. DISKPURGEABLE1 ompkit-qxu1h: admission judges `important` because a land is an
 * important write, and counted free under-reports it by the purgeable amount. `important` is present
 * only with Foundation's own reading behind it: when that reading is missing, `important` is absent
 * and the judged capacity is `free`. It is never a relabelled copy of `free`.
 */
type DiskObservation = {
	free: number;
	size: number;
	important?: number;
	// Absent on ordinary filesystems. Null means APFS capacity could not be established.
	container?: { free: number; size: number } | null;
};
export type DiskByteProbe = (path: string) => DiskObservation | null;
export type DiskBurstReader = () => number | null;
export type DiskByteAdmission =
	| { allowed: true; freeBytes: number; neededBytes: number; floorBytes: number }
	| { allowed: false; code: "DISK_ADMISSION_REFUSED" | "DISK_OBSERVER_UNAVAILABLE"; freeBytes: number | null; neededBytes: number; floorBytes: number; detail: string };

/**
 * Refuses when the capacity available to an important write, less the expected bytes, would fall under
 * floor + burst. The capacity is Apple's `volumeAvailableCapacityForImportantUsage` when the observer
 * can read it (`important`), else counted free: a land is an important write, and judging counted free
 * refuses work the OS would supply - measured 2026-12-14 as a ~13.6 GB gap (132.48 GB counted free
 * against ~146 GB available to an important write) while every land in the fleet was refused
 * (DISKPURGEABLE1 ompkit-qxu1h). On quota-limited APFS volumes, both the volume and its shared
 * backing container must retain their floor, using counted bytes rather than container-wide
 * purgeable credit. Floor is a percentage of each size (14% by default), burst is sbh's reserve q99
 * or a 5 GiB default when sbh is absent or its status cannot be read. A probe error refuses; it never
 * silently admits. Overrides: OMP_KIT_DISK_FLOOR_PCT and OMP_KIT_DISK_BURST_BYTES. The test hooks
 * OMP_KIT_TEST_DISK_FREE_BYTES and OMP_KIT_TEST_DISK_IMPORTANT_BYTES force their readings, but only
 * beside a case root (OMP_KIT_TEST_CASE_CWD, an absolute directory): production sets neither, so the
 * hooks are inert there and the volume's real capacities decide.
 */
export function admitLargeByteWork(path: string, expectedBytes: number,
	options: { probe?: DiskByteProbe; burst?: DiskBurstReader } = {}): DiskByteAdmission {
	const neededBytes = Number.isFinite(expectedBytes) ? Math.max(0, Math.ceil(expectedBytes)) : 0;
	const probe = options.probe ?? statfsBytes;
	const observation = probe(path);
	if (observation === null || !Number.isFinite(observation.free) || !Number.isFinite(observation.size) ||
		observation.free < 0 || observation.size <= 0) {
		return { allowed: false, code: "DISK_OBSERVER_UNAVAILABLE", freeBytes: null, neededBytes, floorBytes: 0,
			detail: `free=unknown needed=${neededBytes} floor=unknown` };
	}
	const floorRaw = process.env.OMP_KIT_DISK_FLOOR_PCT;
	const floorPct = floorRaw === undefined || floorRaw === "" ? DISK_FLOOR_PCT_DEFAULT : Number(floorRaw);
	if (!Number.isFinite(floorPct) || floorPct < 0 || floorPct > 100) {
		return { allowed: false, code: "DISK_OBSERVER_UNAVAILABLE", freeBytes: observation.free, neededBytes, floorBytes: 0,
			detail: "OMP_KIT_DISK_FLOOR_PCT must be a percentage between 0 and 100; refusing rather than admitting blind" };
	}
	const burstRaw = process.env.OMP_KIT_DISK_BURST_BYTES;
	// Bun 1.4 reads `(f ?? g)()` as `f ?? (g())`: name the burst source so the reader is called and its
	// null still takes the fixed default.
	const burstSource = options.burst ?? sbhBurstBytes;
	const burstBytes = burstRaw === undefined || burstRaw === ""
		? burstSource() ?? DISK_BURST_DEFAULT_BYTES
		: Number(burstRaw);
	if (!Number.isFinite(burstBytes) || burstBytes < 0) {
		return { allowed: false, code: "DISK_OBSERVER_UNAVAILABLE", freeBytes: observation.free, neededBytes, floorBytes: 0,
			detail: "OMP_KIT_DISK_BURST_BYTES must be a non-negative byte count; refusing rather than admitting blind" };
	}
	const pool = observation.container;
	if (pool === null || (pool && (!Number.isSafeInteger(pool.size) || pool.size < observation.size ||
		!Number.isSafeInteger(pool.free) || pool.free < 0 || pool.free > pool.size))) {
		return { allowed: false, code: "DISK_OBSERVER_UNAVAILABLE", freeBytes: null, neededBytes, floorBytes: 0,
			detail: `scope=container free=unknown needed=${neededBytes} floor=unknown` };
	}
	// On quota volumes sbh's important reading is container-wide, not spare quota.
	// Compare headroom, not raw free: each limit has its own denominator and the same burst.
	const quota = pool !== undefined && pool.size > observation.size;
	const important = quota ? undefined : observation.important;
	const burst = Math.ceil(burstBytes);
	let floorBytes = Math.ceil(observation.size * floorPct / 100) + burst;
	let free = observation.free;
	let scope = quota ? "scope=volume " : "";
	if (pool) {
		const poolFloor = Math.ceil(pool.size * floorPct / 100) + burst;
		if (pool.free - poolFloor < free - floorBytes) {
			free = pool.free;
			floorBytes = poolFloor;
			scope = "scope=container ";
		}
	}
	const capacity = important !== undefined && Number.isFinite(important) && important > free ? important : free;
	if (capacity - neededBytes < floorBytes) {
		const detail = `${scope}capacity=${capacity} free=${free} important=${important ?? "unknown"} needed=${neededBytes} floor=${floorBytes}`;
		return { allowed: false, code: "DISK_ADMISSION_REFUSED", freeBytes: capacity, neededBytes, floorBytes, detail };
	}
	return { allowed: true, freeBytes: capacity, neededBytes, floorBytes };
}

/**
 * The kit's test-hook convention (cf. runtime.ts's callerScratchRoot): a forced reading is honored only when
 * a case root names this run too, so an exported or production process that merely sets the value is ignored.
 */
function forcedFreeBytes(): number | null {
	const forced = process.env.OMP_KIT_TEST_DISK_FREE_BYTES;
	const caseRoot = process.env.OMP_KIT_TEST_CASE_CWD;
	if (forced === undefined || forced === "" || caseRoot === undefined || caseRoot === "" || !isAbsolute(caseRoot)) return null;
	const value = Number(forced);
	return Number.isFinite(value) && value >= 0 ? value : null;
}

/** The second half of the same convention: the important-usage reading, forced only beside a case root. */
function forcedImportantBytes(): number | null {
	const forced = process.env.OMP_KIT_TEST_DISK_IMPORTANT_BYTES;
	const caseRoot = process.env.OMP_KIT_TEST_CASE_CWD;
	if (forced === undefined || forced === "" || caseRoot === undefined || caseRoot === "" || !isAbsolute(caseRoot)) return null;
	const value = Number(forced);
	return Number.isFinite(value) && value >= 0 ? value : null;
}

function statfsBytes(path: string): DiskObservation | null {
	try {
		const target = realpathSync.native(path);
		const fs = statfsSync(target);
		const blockSize = Number(fs.bsize);
		const blocks = Number(fs.blocks);
		const available = Number(fs.bavail);
		if (![blockSize, blocks, available].every(Number.isFinite) || blockSize <= 0 || blocks <= 0 || available < 0) return null;
		const forced = forcedFreeBytes();
		const free = forced ?? available * blockSize;
		if (!Number.isFinite(free) || free < 0) return null;
		// A forced free reading makes the fixture hermetic: the host's own sbh must not inject an important
		// figure into a test that asked for a specific plain free. Only an explicitly forced important
		// reading is honored beside it, so a low-free fixture still refuses unless it says otherwise.
		const size = blocks * blockSize;
		const observation: DiskObservation = { free, size };
		if (forced === null && process.platform === "darwin") {
			const pool = backingPool(target, size);
			if (pool === null) return null;
			if (pool !== undefined) {
				observation.container = pool;
				if (pool.size !== size) return observation;
			}
		}
		const important = forcedImportantBytes() ?? (forced === null
			? importantFromSbhReport(sbhReport(target), Math.min(free, observation.container?.free ?? free)) : null);
		if (important !== null) observation.important = Math.min(important, size);
		return observation;
	} catch { return null; }
}

// sbh can retain an earlier pool balance across calls. Ask the kernel for this mount
// and diskutil for its current container rather than using a cached admission balance.
function backingPool(path: string, size: number) {
	const options = { deadline_s: 2, max_output_bytes: 65536 };
	const df = runSync(["/bin/df", "-PY", path], options);
	if (df.rc !== 0 || df.truncated) return null;
	const line = new TextDecoder().decode(df.stdout).split("\n")[1];
	const mount = line?.match(/^(.+?)\s+(\S+)\s+\d+\s+\d+\s+-?\d+\s+\d+%/);
	if (!mount) return null;
	if (mount[2] !== "apfs") return undefined;
	const info = runSync(["/usr/sbin/diskutil", "info", "-plist", mount[1]], options);
	if (info.rc !== 0 || info.truncated) return null;
	const xml = new TextDecoder().decode(info.stdout);
	if (Number(xml.match(/<key>TotalSize<\/key>\s*<integer>(\d+)<\/integer>/)?.[1]) !== size) return null;
	return {
		size: Number(xml.match(/<key>APFSContainerSize<\/key>\s*<integer>(\d+)<\/integer>/)?.[1]),
		free: Number(xml.match(/<key>APFSContainerFree<\/key>\s*<integer>(\d+)<\/integer>/)?.[1]),
	};
}

function sbhReport(path: string): Record<string, unknown> | null {
	try {
		const result = runSync(["sbh", "check", "--json", "--need", "1G", path], { deadline_s: SBH_STATUS_DEADLINE_S, max_output_bytes: SBH_STATUS_MAX_BYTES });
		if (result.rc !== 0 && result.rc !== 1) return null;
		if (result.truncated || result.stdout.length === 0) return null;
		const first = new TextDecoder().decode(result.stdout).split("\n")[0];
		if (first.trim() === "") return null;
		const parsed: unknown = JSON.parse(first);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
		const report = parsed as Record<string, unknown>;
		return report.path === path ? report : null;
	} catch { return null; }
}

/**
 * The important-usage capacity, from sbh's own report (pure, exported for tests). Null unless
 * Foundation's own reading is behind the number.
 *
 * sbh does NOT emit Apple's figure as a field: `volume_available_bytes` is `blocks_available *
 * block_size`, byte-identical to plain free, and the report says so (`free_excludes_purgeable: true`).
 * Foundation's reading reaches the report only as a delta - `platform.darwin.apfs
 * .estimated_reclaimable_by_snapshot_thinning` with `method: "foundation"` - which is the purgeable
 * space the OS would hand an important write. So the capacity is counted-available plus that delta,
 * and ONLY when the delta is present and labelled `foundation`: an estimate is not a capacity, and a
 * report without the Foundation reading yields null so the caller falls back to counted free rather
 * than printing a figure with no Foundation evidence behind it.
 */
export function importantFromSbhReport(report: unknown, currentFree?: number): number | null {
	const root = report as Record<string, unknown> | null;
	if (root === null || typeof root !== "object") return null;
	const counted = firstFinite(root.free_bytes, root.container_available_bytes);
	if (counted === null) return null;
	const apfs = (root.platform as Record<string, unknown> | undefined)?.darwin as Record<string, unknown> | undefined;
	const apfsBlock = apfs?.apfs as Record<string, unknown> | undefined;
	const estimate = apfsBlock?.estimated_reclaimable_by_snapshot_thinning as Record<string, unknown> | undefined;
	if (estimate === undefined || estimate === null) return null;
	const bytes = estimate.bytes;
	const method = estimate.method;
	if (method !== "foundation") return null;
	if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return null;
	// Only the Foundation delta may raise a fresh reading, not cached free space.
	return Math.min(counted, currentFree ?? counted) + bytes;
}

function firstFinite(...values: unknown[]): number | null {
	for (const value of values) {
		if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
	}
	return null;
}

const SBH_STATUS_DEADLINE_S = 2;
const SBH_STATUS_MAX_BYTES = 4 << 20;

/** sbh's reserve burst q99 in bytes; null when sbh is absent or its status is unreadable. */
function sbhBurstBytes(): number | null {
	try {
		const result = runSync(["sbh", "status", "--json"], { deadline_s: SBH_STATUS_DEADLINE_S, max_output_bytes: SBH_STATUS_MAX_BYTES });
		if (result.rc !== 0 || result.truncated || result.stdout.length === 0) return null;
		const status: unknown = JSON.parse(new TextDecoder().decode(result.stdout));
		return findBurstBytes(status, 0);
	} catch { return null; }
}

/**
 * sbh nests the reserve under pressure.mount_controllers[]; older builds under daemon. Take the
 * largest readable q99 so a mount without a reserve cannot shrink the floor.
 */
function findBurstBytes(value: unknown, depth: number): number | null {
	if (depth > 6 || value === null || typeof value !== "object") return null;
	if (Array.isArray(value)) {
		let best: number | null = null;
		for (const item of value) {
			const found = findBurstBytes(item, depth + 1);
			if (found !== null && (best === null || found > best)) best = found;
		}
		return best;
	}
	const record = value as Record<string, unknown>;
	const reserve = record.reserve_state;
	if (reserve !== null && typeof reserve === "object" && !Array.isArray(reserve)) {
		const burst = (reserve as Record<string, unknown>).burst;
		if (burst !== null && typeof burst === "object" && !Array.isArray(burst)) {
			const q99 = (burst as Record<string, unknown>).q99_bytes;
			if (typeof q99 === "number" && Number.isFinite(q99) && q99 >= 0) return q99;
		}
	}
	let best: number | null = null;
	for (const item of Object.values(record)) {
		const found = findBurstBytes(item, depth + 1);
		if (found !== null && (best === null || found > best)) best = found;
	}
	return best;
}

/**
 * Admit one revision's tracked tree on repo's volume. A revision whose tree cannot be measured refuses
 * (never admits): the caller must not create bytes it cannot size.
 */
export function admitTrackedTree(repo: string, revision: string): DiskByteAdmission {
	const expected = trackedTreeBytes(repo, revision);
	if (expected === null)
		return { allowed: false, code: "DISK_OBSERVER_UNAVAILABLE", freeBytes: null, neededBytes: 0, floorBytes: 0,
			detail: `free=unknown needed=unknown floor=unknown (the tracked tree of ${revision} could not be measured)` };
	return admitLargeByteWork(repo, expected);
}

const GIT_LIST_DEADLINE_S = 30;
const GIT_LIST_MAX_BYTES = 128 << 20;

/** Bytes a commit's tracked tree occupies as blobs; null when the listing cannot be read whole. */
export function trackedTreeBytes(repo: string, commit: string): number | null {
	try {
		const result = runSync(["git", "-C", repo, "ls-tree", "-r", "-l", "-z", commit],
			{ deadline_s: GIT_LIST_DEADLINE_S, max_output_bytes: GIT_LIST_MAX_BYTES });
		if (result.rc !== 0 || result.truncated) return null;
		let total = 0;
		for (const record of new TextDecoder().decode(result.stdout).split("\0")) {
			if (record === "") continue;
			const tab = record.indexOf("\t");
			const fields = (tab < 0 ? record : record.slice(0, tab)).trim().split(/\s+/);
			if (fields.length < 4 || fields[1] !== "blob") continue;
			const size = Number(fields[3]);
			if (!Number.isSafeInteger(size) || size < 0) return null;
			total += size;
		}
		return total;
	} catch { return null; }
}

/**
 * DISKADMIT1 (ompkit-774u.9.8): the kit's one admission rule for creators of large bytes.
 *
 * PACKLEAF1 (ompkit-774u.9.8): this is a leaf module on purpose. `land`, `cli` and the packager's
 * bundled scripts import it, so it may reach only `node:` builtins and kitlib/run — never
 * disk-stage.ts, which statically imports service.ts and, through kit-update, an embedded
 * installer asset that would make every bundle emit two outputs.
 */
import { statfsSync } from "node:fs";
import { isAbsolute } from "node:path";
import process from "node:process";
import { runSync } from "./kitlib/run.ts";

export const DISK_FLOOR_PCT_DEFAULT = 14;

/**
 * DISKREMEDY1 (ompkit-h3pto): the one remediation every disk-admission refusal carries. FoggyValley twice
 * released sbh ballast after `omp-kit land` refused with "Free disk (sbh) or land after freeing space",
 * so this text is written once here and reused by land, `scratch new` and `scratch new --export`.
 * `FULL_SUITE_REMOTE=1` is this kit's own switch (scripts/full-suite-verdict.sh, set by
 * scripts/release-verdict.sh); `rch lease` is commands.ts's remote-build lane. `disk-stage.ts`'s
 * `--admit` prints no remediation (its caller, `heavy`, captures the verdict line).
 */
export const DISK_RECOVERY_REMEDIATION = "This host is at its disk floor; nothing was created. Do not free space by hand or release sbh ballast. Run the work on a remote worker (FULL_SUITE_REMOTE=1 or rch) or report the refusal with `sbh blame`; the kit's reaper reclaims owned scratch.";
export const DISK_BURST_DEFAULT_BYTES = 5 * 1024 ** 3;
export type DiskByteProbe = (path: string) => { free: number; size: number } | null;
export type DiskBurstReader = () => number | null;
export type DiskByteAdmission =
	| { allowed: true; freeBytes: number; neededBytes: number; floorBytes: number }
	| { allowed: false; code: "DISK_ADMISSION_REFUSED" | "DISK_OBSERVER_UNAVAILABLE"; freeBytes: number | null; neededBytes: number; floorBytes: number; detail: string };

/**
 * Refuses when free bytes on the target volume, less the expected bytes, would fall under
 * floor + burst. floor is a percentage of the volume size (14% by default), burst is sbh's
 * reserve q99 or a 5 GiB default when sbh is absent or its status cannot be read. A probe
 * error refuses; it never silently admits. Overrides: OMP_KIT_DISK_FLOOR_PCT and
 * OMP_KIT_DISK_BURST_BYTES. The test hook OMP_KIT_TEST_DISK_FREE_BYTES forces the free reading, but
 * only beside a case root (OMP_KIT_TEST_CASE_CWD, an absolute directory): production sets neither, so
 * the hook is inert there and the volume's real free bytes decide.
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
	const floorBytes = Math.ceil(observation.size * floorPct / 100) + Math.ceil(burstBytes);
	const detail = `free=${observation.free} needed=${neededBytes} floor=${floorBytes}`;
	if (observation.free - neededBytes < floorBytes)
		return { allowed: false, code: "DISK_ADMISSION_REFUSED", freeBytes: observation.free, neededBytes, floorBytes, detail };
	return { allowed: true, freeBytes: observation.free, neededBytes, floorBytes };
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

function statfsBytes(path: string): { free: number; size: number } | null {
	try {
		const fs = statfsSync(path);
		const blockSize = Number(fs.bsize);
		const blocks = Number(fs.blocks);
		const available = Number(fs.bavail);
		if (![blockSize, blocks, available].every(Number.isFinite) || blockSize <= 0 || blocks <= 0 || available < 0) return null;
		const forced = forcedFreeBytes();
		const free = forced ?? available * blockSize;
		return Number.isFinite(free) && free >= 0 ? { free, size: blocks * blockSize } : null;
	} catch { return null; }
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

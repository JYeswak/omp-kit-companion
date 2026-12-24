import { lstatSync, readdirSync, readFileSync, rmSync } from "node:fs";
import type { Stats } from "node:fs";
import { join } from "node:path";
import { parseOwnerFile } from "./scratch.ts";
import { incarnationSync, normalizeStart } from "./kitlib/proc.ts";

export type VerifyScratchSweep = {
	root: string;
	swept: string[];
	kept: Array<{ name: string; reason: string }>;
};

/** Documented age bar before a dead owner's export is swept; live owners are always kept. */
export const VERIFY_SCRATCH_MIN_AGE_MS = 3_600_000;

/**
 * EXITCLEAN1 (ompkit-4ssfue.4): sweep stale `verify.<pid>.*` exports left by a SIGKILL'd or
 * crashed verifier. A directory is removed only when its `.owner` is a valid kitlib owner,
 * its PID is provably dead or reused, and its creation is older than `minAgeMs`. Live,
 * unreadable, unowned or this-process directories are kept and named.
 */
export function sweepStaleVerifyScratch(root: string, opts: { now?: number; minAgeMs?: number; pidAlive?: (pid: number, processStart: string | null) => boolean } = {}): VerifyScratchSweep {
	const result: VerifyScratchSweep = { root, swept: [], kept: [] };
	const now = opts.now ?? Date.now();
	const minAgeMs = opts.minAgeMs ?? VERIFY_SCRATCH_MIN_AGE_MS;
	const pidAlive = opts.pidAlive ?? ((pid: number, start: string | null): boolean => {
		try {
			const inc = incarnationSync(pid);
			if (inc === null) return false;
			if (start !== null && normalizeStart(inc.start) !== normalizeStart(start)) return false;
			return true;
		} catch {
			return true;
		}
	});
	let entries: string[];
	try {
		entries = readdirSync(root);
	} catch {
		return result;
	}
	for (const name of entries) {
		if (!/^verify\.[0-9]+\.[a-z0-9]+$/.test(name)) continue;
		const dir = join(root, name);
		try {
			const stat = lstatSync(dir);
			if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
			const ownerPath = join(dir, ".owner");
			let ownerStat: Stats;
			try {
				ownerStat = lstatSync(ownerPath);
			} catch {
				result.kept.push({ name, reason: "unowned" });
				continue;
			}
			if (!ownerStat.isFile() || ownerStat.isSymbolicLink()) {
				result.kept.push({ name, reason: "unowned" });
				continue;
			}
			const owner = parseOwnerFile(readFileSync(ownerPath, "utf8"));
			if (owner === null) {
				result.kept.push({ name, reason: "unreadable-owner" });
				continue;
			}
			if (owner.pid === process.pid) {
				result.kept.push({ name, reason: "self" });
				continue;
			}
			const created = Date.parse(owner.createdAt);
			if (Number.isFinite(created) && now - created < minAgeMs) {
				result.kept.push({ name, reason: "too-young" });
				continue;
			}
			if (pidAlive(owner.pid, owner.processStart)) {
				result.kept.push({ name, reason: "live-owner" });
				continue;
			}
			rmSync(dir, { recursive: true, force: true, maxRetries: 2 });
			result.swept.push(name);
		} catch {
			result.kept.push({ name, reason: "unreadable-dir" });
		}
	}
	return result;
}

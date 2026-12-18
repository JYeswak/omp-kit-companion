/**
 * No-follow symlink guards for scratch root discovery and candidate enumeration (REAPSYMLINK1).
 *
 * The launchd scratch-reaper follows symlinks into TCC/NFS-blocked mounts during root discovery
 * and candidate enumeration, blocks in openat and dies TIMEOUT at the 30-minute cap. Every helper
 * here uses lstatSync only, which never follows a symlink target, so a worker can never block on a
 * mount the probes marked blocked. Callers check these (and underBlockedMount, a pure string-prefix
 * check) BEFORE any statSync/realpathSync/readdirSync on the path.
 */

import { lstatSync } from "node:fs";

/** True when path itself is a symlink. lstatSync never follows the target. */
export function isSymlinkNoFollow(path: string): boolean {
	try {
		return lstatSync(path).isSymbolicLink();
	} catch {
		return false;
	}
}

/**
 * True only when path itself is a real directory (not a symlink, not another type).
 * lstatSync never opens the target, so this is safe on entries whose target sits on a
 * blocked mount. False for missing paths and on any error (e.g. concurrent deletion).
 */
export function isRealDirectoryNoFollow(path: string): boolean {
	try {
		const stat = lstatSync(path);
		return stat.isDirectory() && !stat.isSymbolicLink();
	} catch {
		return false;
	}
}

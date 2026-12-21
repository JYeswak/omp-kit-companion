import { lstatSync, realpathSync, statfsSync, statSync, type Stats } from "node:fs";
import { dirname, isAbsolute, resolve, sep } from "node:path";

const PROC_SUPER_MAGIC = 0x9fa0n;

/** A mountpoint check refused because writing could fall through to its parent filesystem. */
export class MountpointGuardError extends Error {
	readonly code = "NOT_MOUNTPOINT";
	readonly path: string;
	readonly observed: string;

	constructor(path: string, observed: string, cause?: unknown) {
		super(`kitlib-mountpoint: REFUSED: ${path}: not a mountpoint (${observed}); writes could land on the containing filesystem`,
			cause === undefined ? undefined : { cause });
		this.name = "MountpointGuardError";
		this.path = path;
		this.observed = observed;
	}
}

/**
 * Check the exact directory before writing: it must be a filesystem root or have a different
 * device from its parent. This does not recognize same-device bind mounts or prove the expected
 * physical disk is attached. A directory on an unidentifiable device or on Linux procfs is
 * not admissible archive storage. This is a pre-write check, not a fence against a later unmount.
 * Automatic archive detection is limited to macOS `/Volumes`; other mounts must be declared
 * via `OMP_KIT_ARCHIVE_MOUNT` to distinguish them from ordinary state directories.
 */
export function requireMountpoint(path: string): void {
	mountDevice(resolve(path));
}

function mountDevice(target: string): bigint {
	let targetStat;
	try {
		targetStat = lstatSync(target, { bigint: true });
	} catch (cause) {
		throw new MountpointGuardError(target, `cannot inspect path: ${cause instanceof Error ? cause.message : String(cause)}`, cause);
	}
	if (targetStat.isSymbolicLink()) {
		throw new MountpointGuardError(target, "path is a symbolic link, not a mounted directory");
	}
	if (!targetStat.isDirectory()) {
		throw new MountpointGuardError(target, "path is not a directory");
	}

	if (targetStat.dev === 0n || targetStat.ino === 0n)
		throw new MountpointGuardError(target, "cannot establish the directory's volume identity");

	const parent = dirname(target);
	if (parent !== target) {
		let parentStat;
		try {
			parentStat = statSync(parent, { bigint: true });
		} catch (cause) {
			throw new MountpointGuardError(target, `cannot inspect parent ${parent}: ${cause instanceof Error ? cause.message : String(cause)}`, cause);
		}
		if (parentStat.dev === 0n || parentStat.ino === 0n)
			throw new MountpointGuardError(target, `cannot establish parent ${parent} volume identity`);
		if (targetStat.dev === parentStat.dev)
			throw new MountpointGuardError(target, `device ${targetStat.dev} matches parent ${parent}; this directory is on the parent filesystem`);
	}
	if (process.platform === "linux") {
		let fsType;
		try {
			fsType = statfsSync(target, { bigint: true }).type;
		} catch (cause) {
			throw new MountpointGuardError(target, "cannot establish the filesystem type", cause);
		}
		if (fsType === 0n) throw new MountpointGuardError(target, "filesystem type is unknown");
		if (fsType === PROC_SUPER_MAGIC) throw new MountpointGuardError(target, "procfs is not an archive volume");
	}
	return targetStat.dev;
}

function missing(error: unknown): boolean {
	return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

/** Inspect a final archive component without trusting symlinks or special files. */
export function statArchiveFile(path: string): Stats | undefined {
	let entry: Stats;
	try {
		entry = lstatSync(path);
	} catch (error) {
		if (missing(error)) return undefined;
		throw error;
	}
	if (entry.isSymbolicLink()) throw new Error(`refusing archive symlink ${path}`);
	if (!entry.isFile()) throw new Error(`refusing non-regular archive file ${path}`);
	return entry;
}

function resolveArchivePath(target: string): { path: string; ancestor: string } {
	let probe = target;
	try {
		for (;;) {
			try {
				const ancestor = realpathSync.native(probe);
				const offset = probe.endsWith(sep) ? probe.length : probe.length + 1;
				return { path: probe === target ? ancestor : resolve(ancestor, target.slice(offset)), ancestor };
			} catch (error) {
				const parent = dirname(probe);
				if (!missing(error) || parent === probe) throw error;
				// A dangling symlink is not a missing directory whose name can safely be appended.
				try {
					lstatSync(probe);
				} catch (inspectError) {
					if (!missing(inspectError)) throw inspectError;
					probe = parent;
					continue;
				}
				throw error;
			}
		}
	} catch (cause) {
		throw new MountpointGuardError(target, `cannot resolve archive path through ${probe}`, cause);
	}
}

function macVolume(path: string): string | undefined {
	const prefix = "/volumes/";
	if (path.slice(0, prefix.length).toLowerCase() !== prefix) return;
	const end = path.indexOf("/", prefix.length);
	return end === -1 ? path : path.slice(0, end);
}

/** Check declared archive mounts and both the written and resolved names of macOS volume paths. */
export function requireArchiveVolume(destination: string): void {
	const configured = process.env.OMP_KIT_ARCHIVE_MOUNT;
	const darwin = process.platform === "darwin";
	if (configured === undefined && !darwin) return;
	const target = resolve(destination);
	const physical = resolveArchivePath(target);
	const named = darwin ? macVolume(target) : undefined;
	const reached = darwin ? macVolume(physical.path) : undefined;
	if (configured !== undefined && !isAbsolute(configured))
		throw new MountpointGuardError(target, "OMP_KIT_ARCHIVE_MOUNT must name an absolute mountpoint");

	if (configured === undefined && named === undefined && reached === undefined) return;
	const path = darwin ? physical.path.toLowerCase() : physical.path;
	let dev: bigint | undefined;
	const mounts = [configured, named, reached];
	for (let i = 0; i < mounts.length; i++) {
		const mount = mounts[i];
		if (mount === undefined || mounts.indexOf(mount) !== i) continue;
		const device = mountDevice(resolve(mount));
		let canonical: string;
		try {
			canonical = realpathSync.native(mount);
			dev ??= statSync(physical.ancestor, { bigint: true }).dev;
		} catch (cause) {
			throw new MountpointGuardError(mount, `cannot establish the archive volume for ${target}`, cause);
		}
		if (darwin) canonical = canonical.toLowerCase();
		const prefix = canonical.endsWith(sep) ? canonical : canonical + sep;
		if (dev !== device || (path !== canonical && !path.startsWith(prefix)))
			throw new MountpointGuardError(mount, `archive destination ${target} resolves outside the validated mount to ${physical.path}`);
	}
}

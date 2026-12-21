import { lstatSync, statfsSync, statSync } from "node:fs";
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
 */
export function requireMountpoint(path: string): void {
	const target = resolve(path);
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
}

/** Local state directories need not be mounts. Explicit archive mounts and macOS volume paths do. */
export function requireArchiveVolume(destination: string): void {
	const configured = process.env.OMP_KIT_ARCHIVE_MOUNT;
	if (configured === undefined && process.platform !== "darwin") return;
	const target = resolve(destination);
	let mount: string | undefined;
	if (configured !== undefined) {
		mount = resolve(configured);
		if (!isAbsolute(configured) || (target !== mount && !target.startsWith(mount.endsWith(sep) ? mount : mount + sep)))
			throw new MountpointGuardError(mount, `archive destination ${target} must be on the absolute mount named by OMP_KIT_ARCHIVE_MOUNT`);
		requireMountpoint(mount);
	}
	const volumePrefix = "/Volumes/";
	if (process.platform === "darwin" && target.startsWith(volumePrefix)) {
		const end = target.indexOf("/", volumePrefix.length);
		const volume = end === -1 ? target : target.slice(0, end);
		if (volume !== mount) requireMountpoint(volume);
	}
}

import { lstatSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";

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

/** Refuse before creating or writing under a path unless that exact directory is a mountpoint. */
export function requireMountpoint(path: string): void {
	const target = resolve(path);
	let targetStat;
	try {
		targetStat = lstatSync(target);
	} catch (cause) {
		throw new MountpointGuardError(target, `cannot inspect path: ${cause instanceof Error ? cause.message : String(cause)}`, cause);
	}
	if (targetStat.isSymbolicLink()) {
		throw new MountpointGuardError(target, "path is a symbolic link, not a mounted directory");
	}
	if (!targetStat.isDirectory()) {
		throw new MountpointGuardError(target, "path is not a directory");
	}

	const parent = dirname(target);
	if (parent === target) return;
	let parentStat;
	try {
		parentStat = statSync(parent);
	} catch (cause) {
		throw new MountpointGuardError(target, `cannot inspect parent ${parent}: ${cause instanceof Error ? cause.message : String(cause)}`, cause);
	}
	if (targetStat.dev !== parentStat.dev || targetStat.ino === parentStat.ino) return;
	throw new MountpointGuardError(target,
		`device ${targetStat.dev} matches parent ${parent} device ${parentStat.dev}; this directory is on the parent filesystem`);
}

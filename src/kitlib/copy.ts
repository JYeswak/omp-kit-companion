import { chmodSync, cpSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * kitlib copy: the kit's one recursive tree copy (NFS-COPY1, ompkit-u7pw8; OVNFSFIXTURE1, ompkit-i26dt).
 *
 * Bun's `cpSync(dir, dir, { recursive: true })` from an ovnfs checkout to a local disk throws
 * `ENOTSUP: operation not supported on socket, copyfile <first nested subdir>` (errno -45), and Node's
 * copyfile refuses directory copies on that NFS mount as well. Every conveyor build, replay and verify
 * checkout is ovnfs. This copies entry by entry with plain reads and writes instead, works on any
 * filesystem, preserves file and directory modes and symlink target text, and refuses to overwrite an
 * existing destination (EEXIST) like `cpSync({ errorOnExist: true, force: false })`. Special entries
 * (socket, FIFO, device) throw CopyTreeSpecialFileError naming the path by default; only fixture
 * callers pass `skipSpecial: true` to skip and report them on stderr (COPYSOCKET1, ompkit-s0wo9).
 * Directories are created owner-writable so write-protected folders (0555 __pycache__ trees) can be
 * filled, then their source mode is restored after the children are written.
 */
export interface CopyTreeOptions {
	/** Restore source atime/mtime on copied files and directories (apply-plugin backups). */
	preserveTimestamps?: boolean;
	/** Fixture-only opt-in: skip sockets, FIFOs and devices with a stderr report instead of throwing. */
	skipSpecial?: boolean;
}

/** Thrown when `copyTreeSync` would overwrite a path that already exists. */
export class CopyTreeExistsError extends Error {
	readonly code = "EEXIST";

	constructor(destination: string) {
		super(`copyTreeSync: destination exists: ${destination}`);
		this.name = "CopyTreeExistsError";
	}
}

/** Thrown when a source tree holds a socket, FIFO or device and the caller did not opt into skipping it. */
export class CopyTreeSpecialFileError extends Error {
	constructor(readonly path: string) {
		super(`copyTreeSync: special file is not copyable: ${path}`);
		this.name = "CopyTreeSpecialFileError";
	}
}

function existsError(destination: string): never {
	throw new CopyTreeExistsError(destination);
}

function isExists(error: unknown): boolean {
	return (error as NodeJS.ErrnoException).code === "EEXIST";
}

function makeDirectory(destination: string, mode: number): void {
	try {
		mkdirSync(destination, { mode });
	} catch (error) {
		if (isExists(error)) existsError(destination);
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		mkdirSync(dirname(destination), { recursive: true });
		try {
			mkdirSync(destination, { mode });
		} catch (retry) {
			if (isExists(retry)) existsError(destination);
			throw retry;
		}
	}
}

export function copyTreeSync(source: string, destination: string, options: CopyTreeOptions = {}): void {
	const stat = lstatSync(source);
	const mode = stat.mode & 0o7777;
	const umask = process.umask();
	if (stat.isSymbolicLink()) {
		try {
			symlinkSync(readlinkSync(source), destination);
		} catch (error) {
			if (isExists(error)) existsError(destination);
			throw error;
		}
	} else if (stat.isDirectory()) {
		makeDirectory(destination, (mode | 0o700) & 0o7777);
		for (const name of readdirSync(source)) copyTreeSync(join(source, name), join(destination, name), options);
		chmodSync(destination, mode);
		if (options.preserveTimestamps) utimesSync(destination, stat.atime, stat.mtime);
	} else if (stat.isFile()) {
		try {
			writeFileSync(destination, readFileSync(source), { flag: "wx", mode });
		} catch (error) {
			if (isExists(error)) existsError(destination);
			throw error;
		}
		if ((mode & ~umask) !== mode) chmodSync(destination, mode);
		if (options.preserveTimestamps) utimesSync(destination, stat.atime, stat.mtime);
	} else if (options.skipSpecial === true) {
		console.warn(`fixture copy: skipping ${source}: is not a file, a directory or a symlink`);
	} else {
		throw new CopyTreeSpecialFileError(source);
	}
}

/**
 * Probe whether this platform's native recursive copy fails the way the ovnfs NFS mount does
 * (ENOTSUP on the first nested subdirectory). Returns the error code, or undefined when it copied.
 * Used only by `copyHostile` in tmp.ts so scratch-root routing still recognizes the mount even
 * though `copyTreeSync` itself works there.
 */
export function recursiveCopyFailureCode(source: string, destination: string): string | undefined {
	try {
		cpSync(source, destination, { recursive: true });
		return undefined;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code ?? "UNKNOWN";
	}
}

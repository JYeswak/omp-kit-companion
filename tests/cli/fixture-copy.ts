import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Copies a source tree for a test fixture (OVNFSCOPY1, ompkit-9igw7).
 *
 * Bun's `cpSync(dir, dir, { recursive: true })` from an ovnfs checkout to a local disk throws
 * `ENOTSUP: operation not supported on socket, copyfile <first nested subdir>`, and every conveyor
 * build, replay and verify checkout is ovnfs. This copies entry by entry with plain reads and writes
 * instead (precedent: src/verify.ts copyTree). Symlink target text and file and directory modes
 * are preserved. Special entries are skipped and reported on stderr (COPYSOCKET1, ompkit-s0wo9):
 * a socket or FIFO left in a fixture template must not abort the next case before assertions run.
 */
export function copyTreeSync(source: string, destination: string): void {
	const stat = lstatSync(source);
	if (stat.isSymbolicLink()) {
		symlinkSync(readlinkSync(source), destination);
	} else if (stat.isDirectory()) {
		mkdirSync(destination, { recursive: true });
		for (const name of readdirSync(source)) copyTreeSync(join(source, name), join(destination, name));
		chmodSync(destination, stat.mode & 0o7777);
	} else if (stat.isFile()) {
		writeFileSync(destination, readFileSync(source));
		chmodSync(destination, stat.mode & 0o7777);
	} else {
		console.warn(`fixture copy: skipping ${source}: is not a file, a directory or a symlink`);
	}
}

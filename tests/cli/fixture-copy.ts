import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Copies a source tree for a test fixture (OVNFSCOPY1, ompkit-9igw7).
 *
 * Bun's `cpSync(dir, dir, { recursive: true })` from an ovnfs checkout to a local disk throws
 * `ENOTSUP: operation not supported on socket, copyfile <first nested subdir>`, and every conveyor
 * build, replay and verify checkout is ovnfs. This copies entry by entry with plain reads and writes
 * instead (precedent: src/verify.ts copyTree). A symlink is recreated with its target text unchanged,
 * so a relative target stays relative; a directory recurses; a file is written and then given the
 * A socket, FIFO or device is SKIPPED and appended to `skipped` (COPYSOCKET1, ompkit-s0wo9): a test
 * that binds a UNIX socket inside a git fixture template leaves it behind, and the next case that
 * copies that template aborted with ENOTSUP in 6 ms - 125 such aborts in one gate run, every one of
 * them read as a RED test failure although no assertion had run. A fixture copy must carry the
 * regular files a case needs, never another case's fallout.
 */
export function copyTreeSync(source: string, destination: string, skipped: string[] = []): void {
	const stat = lstatSync(source);
	if (stat.isSymbolicLink()) {
		symlinkSync(readlinkSync(source), destination);
	} else if (stat.isDirectory()) {
		mkdirSync(destination, { recursive: true });
		for (const name of readdirSync(source)) copyTreeSync(join(source, name), join(destination, name), skipped);
		chmodSync(destination, stat.mode & 0o7777);
	} else if (stat.isFile()) {
		writeFileSync(destination, readFileSync(source));
		chmodSync(destination, stat.mode & 0o7777);
	} else {
		skipped.push(source);
	}
}

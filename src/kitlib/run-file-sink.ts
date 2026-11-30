import { closeSync, fstatSync, openSync } from "node:fs";
import { resolve } from "node:path";
import { runSync, type RunResult, type RunSyncOptions } from "./run.ts";
import { ownedTmp } from "./tmp.ts";

/**
 * Run a synchronous leaf with stdout sent to an owned file rather than the bounded pipe.
 * The hard POSIX file-size limit bounds disk writes even if the reader never runs.
 * The reader borrows a private descriptor only after the child exits.
 */
export function runSyncToFile(argv: readonly string[], options: RunSyncOptions & { max_stdout_bytes: number; stdout_file_root?: string },
	readStdout: (fd: number, bytes: number) => void): RunResult {
	const { max_stdout_bytes: maxBytes, stdout_file_root: root, ...runOptions } = options;
	if (!Number.isSafeInteger(maxBytes) || maxBytes < 512 || maxBytes % 512 !== 0)
		throw new RangeError("max_stdout_bytes must be a positive multiple of 512");
	if (!Array.isArray(argv) || argv.length === 0 || argv.some(arg => typeof arg !== "string"))
		throw new TypeError("kitlib runSyncToFile needs a non-empty argv array of strings");
	const owned = ownedTmp("run-sync-stdout", { root });
	let fd: number | undefined;
	try {
		const path = resolve(owned.path, "stdout");
		fd = openSync(path, "wx+", 0o600);
		// macOS /bin/sh is Bash 3.2 and uses 1024-byte blocks even in POSIX mode.
		// The system zsh (-f skips user startup files) and Linux sh use 512-byte blocks.
		const shell = process.platform === "darwin" ? ["/bin/zsh", "-f"] : ["/bin/sh"];
		const result = runSync([...shell, "-c", 'ulimit -S -f "$1" && ulimit -H -f "$1" || exit 126; file=$2; shift 2; exec "$@" > "$file"',
			"kitlib-stdout-limit", String(maxBytes / 512), path, ...argv], runOptions);
		const size = fstatSync(fd).size;
		if (size >= maxBytes) return { ...result, rc: null, truncated: true };
		if (!result.timed_out && !result.truncated && result.rc !== null && result.rc >= 0 &&
			result.stdout.byteLength === 0 && result.stderr.byteLength === 0) readStdout(fd, size);
		return result;
	} finally {
		try {
			if (fd !== undefined) closeSync(fd);
		} finally {
			owned.cleanup();
		}
	}
}

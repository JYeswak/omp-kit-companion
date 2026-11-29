import { dlopen, FFIType } from "bun:ffi";
import { basename } from "node:path";

/** Darwin KERN_PROCARGS2 is argc, executable, zero padding, then argc NUL-terminated arguments. */
export function decodeChromeArgv(bytes: Buffer): string[] | null {
	if (bytes.length < 5) return null;
	const count = bytes.readInt32LE();
	const exeEnd = bytes.indexOf(0, 4);
	if (count <= 0 || count > bytes.length || exeEnd <= 4) return null;
	let start = exeEnd + 1;
	while (start < bytes.length && bytes[start] === 0) start++;
	const result: string[] = [];
	for (let i = 0; i < count; i++) {
		const end = bytes.indexOf(0, start);
		if (end < 0) return null;
		result.push(bytes.toString("utf8", start, end));
		start = end + 1;
	}
	return result;
}

interface DarwinProcessApi {
	system: { sysctl: (mib: Int32Array, size: number, data: Buffer, len: BigUint64Array, newData: null, newSize: bigint) => number };
	proc: { proc_pidpath: (pid: number, path: Buffer, size: number) => number };
	path: Buffer;
	data: Buffer;
	len: BigUint64Array;
	mib: Int32Array;
}
let native: DarwinProcessApi | undefined;
function openDarwinProcessApi(): DarwinProcessApi {
	const system = dlopen("/usr/lib/libSystem.B.dylib", {
		sysctl: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
	});
	const proc = dlopen("/usr/lib/libproc.dylib", {
		proc_pidpath: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
	});
	return { system: system.symbols, proc: proc.symbols, path: Buffer.allocUnsafe(4096), data: Buffer.allocUnsafe(1024 * 1024),
		len: new BigUint64Array(1), mib: new Int32Array([1, 49, 0]) }; // CTL_KERN, KERN_PROCARGS2, PID
}

export function chromeExecutableMatches(actualExe: string, expectedExe: string): boolean {
	if (actualExe === expectedExe) return true;
	// LaunchServices' code-sign clone executes from the login's Darwin app cache,
	// but ps comm and kernel argv[0] retain the original app executable.
	const prefix = actualExe.startsWith("/private/var/folders/") ? "/private/var/folders/" : "/var/folders/";
	if (!actualExe.startsWith(prefix)) return false;
	const parts = actualExe.slice(prefix.length).split("/");
	const name = basename(expectedExe);
	return parts.length === 9 && parts[2] === "X" && parts[3].endsWith(".code_sign_clone") &&
		parts[4].startsWith("code_sign_clone.") && parts[5] === `${name}.app.bundle` &&
		parts[6] === "Contents" && parts[7] === "MacOS" && parts[8] === name;
}

/** Reads only the NUL-delimited argv, never the environment following it. */
export function readChromeArgv(pid: number, expectedExe: string): string[] | null {
	const { system, proc, path, data, len, mib } = native ??= openDarwinProcessApi();
	const readPath = () => {
		const size = proc.proc_pidpath(pid, path, path.length);
		return size > 0 && size < path.length ? path.toString("utf8", 0, size) : null;
	};
	const actualExe = readPath();
	if (actualExe === null || !chromeExecutableMatches(actualExe, expectedExe)) return null;
	len[0] = BigInt(data.length);
	mib[2] = pid;
	if (system.sysctl(mib, mib.length, data, len, null, 0n) !== 0 || len[0] > BigInt(data.length) || readPath() !== actualExe) return null;
	const argv = decodeChromeArgv(data.subarray(0, Number(len[0])));
	return argv && (argv[0] === expectedExe || argv[0] === actualExe) ? argv.slice(1) : null;
}

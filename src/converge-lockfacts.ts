/** Host and ref-store facts the converge lock judges: the local boot id and Git ref-store lock files. */
import { lstatSync, readFileSync } from "node:fs";
import type { Stats } from "node:fs";
import { loadFactor } from "./kitlib/load.ts";
import { run, runSync } from "./kitlib/run.ts";

export const BOOT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function errno(error: unknown, code: string): boolean { return error instanceof Error && "code" in error && error.code === code; }

/** CONVERGEBOOT2: sysctl itself answers with p99 50 ms at load 71 (300 runs, 2026-12-22), but a fixed 1 s bound
 * timed out twice at load 100+ when the spawn stalled, and a same-boot live lock was then judged unverified. The
 * bound is a 5 s floor scaled by host load (up to 20 s), retried once; a persistent timeout is named, never unverified. */
const BOOT_QUERY_FLOOR_S = 5;
export async function readBootId(): Promise<string | { timedOut: string }> {
	if (process.platform === "linux") {
		try { return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim().toLowerCase(); }
		catch (error) { if (errno(error, "ENOENT") || errno(error, "EACCES") || errno(error, "EPERM")) return ""; throw error; }
	}
	if (process.platform !== "darwin") return "";
	const argv = ["/usr/sbin/sysctl", "-n", "kern.bootsessionuuid"], limits = { deadline_s: BOOT_QUERY_FLOOR_S * loadFactor(), max_output_bytes: 128 };
	const first = await run(argv, limits);
	const result = first.timed_out ? await run(argv, limits) : first;
	if (result.timed_out) return { timedOut: `sysctl kern.bootsessionuuid timed out twice (${first.elapsed_s}s, ${result.elapsed_s}s; ${limits.deadline_s}s deadline per attempt)` };
	return result.rc === 0 && !result.killed && !result.truncated ? new TextDecoder().decode(result.stdout).trim().toLowerCase() : "";
}

export type RefStoreShape = { kind: "regular" } | { kind: "absent" } | { kind: "unverified"; detail: string };
export function refStoreShape(path: string): RefStoreShape {
	let stat: Stats;
	try { stat = lstatSync(path); }
	catch (error) {
		if (errno(error, "ENOENT") || errno(error, "ENOTDIR")) return { kind: "absent" };
		if (errno(error, "EACCES") || errno(error, "EPERM")) return { kind: "unverified", detail: `${path} cannot be inspected` };
		throw error;
	}
	if (stat.isFile()) return { kind: "regular" };
	return { kind: "unverified", detail: `${path} is not a regular file` };
}
export type StaleRefLockVerdict = "stale" | "held" | "unverified";
/** Holder proof for a ref-store lock: stale only for an unchanged regular empty file older than custody with no holder; never unlinks. */
export function judgeStaleRefLock(path: string, custodySinceMs: number): StaleRefLockVerdict {
	const shape = refStoreShape(path);
	if (shape.kind !== "regular") return "unverified";
	let first: Stats, second: Stats; try { first = lstatSync(path); } catch { return "unverified"; }
	if (!first.isFile() || first.size !== 0) return first.isFile() ? "held" : "unverified";
	if (!(first.mtimeMs < custodySinceMs)) return "held";
	let clear: boolean | null = null;
	try { const run = runSync(["lsof", "-F", "pc", "--", path], { deadline_s: 5, max_output_bytes: 65536 }), stdout = new TextDecoder().decode(run.stdout), stderr = new TextDecoder().decode(run.stderr); clear = run.rc === null || run.timed_out || run.truncated || stderr.trim() !== "" ? null : run.rc === 1 && stdout.trim() === "" ? true : run.rc === 0 && /^p\d+/m.test(stdout) ? false : null; } catch { clear = null; }
	if (clear === false) return "held";
	if (clear !== true) return "unverified";
	try { second = lstatSync(path); } catch { return "unverified"; }
	return second.isFile() && second.size === 0 && second.dev === first.dev && second.ino === first.ino && second.mtimeMs === first.mtimeMs && second.ctimeMs === first.ctimeMs ? "stale" : "unverified";
}

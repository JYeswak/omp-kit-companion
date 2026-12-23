/** Host and ref-store facts the converge lock judges: the local boot id and Git ref-store lock files. */
import { randomUUID } from "node:crypto";
import { closeSync, lstatSync, openSync, readFileSync, statSync, unlinkSync } from "node:fs";
import type { BigIntStats, Stats } from "node:fs";
import { dirname, join } from "node:path";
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
/** A custody reference: our own file in the lock's directory, carrying the same filesystem clock. */
export interface CustodyRef { path: string; mtimeNs: bigint; }
/** Create our own custody reference file in `dir`; the caller removes it with unlinkCustodyRef. */
export function createCustodyRef(dir: string): CustodyRef | null {
	const path = join(dir, `omp-kit-custody-${process.pid}-${randomUUID()}`);
	let opened = false;
	try {
		const fd = openSync(path, "wx", 0o600);
		opened = true;
		try { closeSync(fd); } catch { /* fd is closed or closing; stat below still decides */ }
		return { path, mtimeNs: statSync(path, { bigint: true }).mtimeNs };
	} catch {
		if (opened) { try { unlinkSync(path); } catch { /* best effort; a stale unique name harms nothing */ } }
		return null;
	}
}
/** Best-effort removal of a file createCustodyRef made; never touches anything else. */
export function unlinkCustodyRef(ref: CustodyRef | null): void {
	if (ref === null) return;
	try { unlinkSync(ref.path); } catch { /* our file or nothing; the next custody name is unique */ }
}
/**
 * Holder proof for a ref-store lock: stale only for a regular empty file older than custody with
 * no holder and unchanged identity; the observed lock is never unlinked, renamed or written.
 *
 * Both timestamps come from the SAME filesystem clock: custody is a file of our own created in the
 * lock's directory, and the lock is stale only when its mtimeNs predates the custody file's
 * mtimeNs. Comparing against Date.now() misfires because filesystem mtime can read milliseconds
 * ahead of Date.now() taken just after the write on the same machine (CONVERGELOCK2-release judged
 * a 24 ms-old holderless packed-refs.lock CONVERGE_REF_LOCKED on hosted macos-15 run 51187258686);
 * Date.now is never consulted, so CPU clock skew cannot change the verdict. Equal or newer is not
 * stale ("held"). A custody file that cannot be created fails closed ("unverified").
 * The lsof holder check and the before/after identity check (dev/ino/mtimeNs/ctimeNs) are unchanged.
 */
export function judgeStaleRefLock(path: string, custodyMtimeNs?: bigint): StaleRefLockVerdict {
	const shape = refStoreShape(path);
	if (shape.kind !== "regular") return "unverified";
	let custody: CustodyRef | null = null;
	let reference = custodyMtimeNs;
	if (reference === undefined) {
		custody = createCustodyRef(dirname(path));
		if (custody === null) return "unverified";
		reference = custody.mtimeNs;
	}
	try {
		let first: BigIntStats;
		try { first = lstatSync(path, { bigint: true }); } catch { return "unverified"; }
		if (!first.isFile() || first.size !== 0n) return first.isFile() ? "held" : "unverified";
		if (!(first.mtimeNs < reference)) return "held";
		let clear: boolean | null = null;
		try { const run = runSync(["lsof", "-F", "pc", "--", path], { deadline_s: 5, max_output_bytes: 65536 }), stdout = new TextDecoder().decode(run.stdout), stderr = new TextDecoder().decode(run.stderr); clear = run.rc === null || run.timed_out || run.truncated || stderr.trim() !== "" ? null : run.rc === 1 && stdout.trim() === "" ? true : run.rc === 0 && /^p\d+/m.test(stdout) ? false : null; } catch { clear = null; }
		if (clear === false) return "held";
		if (clear !== true) return "unverified";
		let second: BigIntStats;
		try { second = lstatSync(path, { bigint: true }); } catch { return "unverified"; }
		if (!second.isFile() || second.size !== 0n) return "held";
		return second.dev === first.dev && second.ino === first.ino && second.mtimeNs === first.mtimeNs && second.ctimeNs === first.ctimeNs ? "stale" : "held";
	} finally { unlinkCustodyRef(custody); }
}

/**
 * STALE-HOLDER-RECLAIM2 (ompkit-p3yg1): the live claim path carries the holder's process start, so a
 * claim whose pid now belongs to another program is provably stale and reclaimed instead of stranding
 * the job behind a reused pid. The gate is kitlib proc's incarnation classifier (`ps -o lstart=`), the
 * same one seat-end and the scratch owner use. A legacy claim that named no start keeps the signal-0
 * rule; unreadable or unproven liveness is never permission to steal.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acquireRunLock, readRunClaim } from "../../src/service-run.ts";
import { incarnationSync, type PsRead } from "../../src/kitlib/proc.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

const owned: Array<{ cleanup(): void }> = [];
afterEach(() => {
	for (const root of owned.splice(0)) root.cleanup();
});

function jobsDir(): string {
	const root = ownedTmp("claim-pid-reuse");
	owned.push(root);
	return root.path;
}

function writeClaim(dir: string, claim: Record<string, unknown>): void {
	const lock = join(dir, "load-watch.lock");
	mkdirSync(lock, { mode: 0o700 });
	writeFileSync(join(lock, "pid"), JSON.stringify(claim), { mode: 0o600 });
}

const RECORDED = "Thu Oct 22 07:50:28 2026";
const OTHER = "Fri Oct 23 08:51:29 2026";
const psRead = (stat: string, start: string): PsRead => ({ rc: 0, timed_out: false, stdout: `${stat} ${start}\n` });

test("RECLAIM2: the live claim path records the holder's process start and excludes a second live run", () => {
	const dir = jobsDir();
	const first = acquireRunLock(dir, "load-watch", 1_000_000);
	expect(first.status).toBe("ACQUIRED");
	try {
		expect(readRunClaim(dir, "load-watch")?.processStart).toBe(incarnationSync(process.pid)?.start ?? null);
		expect(acquireRunLock(dir, "load-watch", 1_001_000).status).toBe("OVERLAP");
	} finally {
		if (first.status === "ACQUIRED") first.lock.release();
	}
});

test("RECLAIM2 planted: a ps read with a different start proves the holder stale", () => {
	const dir = jobsDir();
	writeClaim(dir, { pid: process.pid, startedAt: 1_000_000, token: "reused-pid", processStart: RECORDED });
	const next = acquireRunLock(dir, "load-watch", 1_001_000, { ps: () => psRead("S", OTHER) });
	expect(next.status).toBe("ACQUIRED");
	try {
		expect(readRunClaim(dir, "load-watch")?.processStart).toBe(OTHER);
	} finally {
		if (next.status === "ACQUIRED") next.lock.release();
	}
});

test("RECLAIM2: a live holder recording this process's own start keeps the claim", () => {
	const dir = jobsDir();
	const start = incarnationSync(process.pid)?.start ?? null;
	if (start === null) throw new Error("ps did not report this process's start");
	writeClaim(dir, { pid: process.pid, startedAt: 1_000_000, token: "live-holder", processStart: start });
	const next = acquireRunLock(dir, "load-watch", 1_001_000);
	expect(next.status).toBe("OVERLAP");
	if (next.status !== "OVERLAP") return;
	expect(next.holderPid).toBe(process.pid);
	expect(readRunClaim(dir, "load-watch")?.token).toBe("live-holder");
});

test("RECLAIM2: a zombie holder is stale even at the recorded start", () => {
	const dir = jobsDir();
	writeClaim(dir, { pid: process.pid, startedAt: 1_000_000, token: "zombie-holder", processStart: RECORDED });
	const next = acquireRunLock(dir, "load-watch", 1_001_000, { ps: () => psRead("Z+", RECORDED) });
	expect(next.status).toBe("ACQUIRED");
	if (next.status === "ACQUIRED") next.lock.release();
});

test("RECLAIM2: an unreadable ps read never authorizes stealing a start-bearing claim", () => {
	const dir = jobsDir();
	writeClaim(dir, { pid: process.pid, startedAt: 1_000_000, token: "unknown-start", processStart: RECORDED });
	const next = acquireRunLock(dir, "load-watch", 1_001_000, { ps: () => ({ rc: null, timed_out: true, stdout: "" }) });
	expect(next.status).toBe("OVERLAP");
	expect(readRunClaim(dir, "load-watch")?.token).toBe("unknown-start");
});

test("RECLAIM2: a legacy claim that named no start keeps the signal-0 death rule", () => {
	const dir = jobsDir();
	writeClaim(dir, { pid: process.pid, startedAt: 1_000_000, token: "legacy-holder" });
	const next = acquireRunLock(dir, "load-watch", 1_001_000, { ps: () => psRead("S", RECORDED) });
	expect(next.status).toBe("OVERLAP");
	if (next.status !== "OVERLAP") return;
	expect(next.holderPid).toBe(process.pid);
	expect(readRunClaim(dir, "load-watch")?.token).toBe("legacy-holder");
});

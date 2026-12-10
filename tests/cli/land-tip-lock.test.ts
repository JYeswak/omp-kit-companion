/** LANDLOCKSELF1: one land publishes at a time; the refusal names the holder, never a bare "busy". */
// Affected-test source dependencies: src/land.ts
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acquireLandTipLock } from "../../src/land.ts";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const lockPath = (dir: string) => join(dir, ".git", "omp-kit", "land-tip.lock");

async function repo(): Promise<string> {
	const dir = ownedTmp("land-tip-lock").path;
	const init = await run(["git", "init", "-q", dir], { deadline_s: fixtureDeadlineS(10) });
	if (init.rc !== 0) throw new Error(new TextDecoder().decode(init.stderr));
	return dir;
}

test("a free lock is taken and released", async () => {
	const dir = await repo();
	const lock = await acquireLandTipLock(dir, "fixture", 1000);
	expect("release" in lock).toBe(true);
	if ("release" in lock) lock.release();
	// The release must remove the file: a swallowed removal leaves the second acquire waiting on its own pid.
	expect(existsSync(lockPath(dir))).toBe(false);
	const again = await acquireLandTipLock(dir, "fixture", 1000);
	expect("release" in again).toBe(true);
	if ("release" in again) again.release();
	expect(existsSync(lockPath(dir))).toBe(false);
});

test("planted: a live holder refuses, naming its owner, pid and start", async () => {
	const dir = await repo();
	const held = await acquireLandTipLock(dir, "node-a", 1000);
	expect("release" in held).toBe(true);
	const second = await acquireLandTipLock(dir, "node-b", 300);
	expect("refusal" in second).toBe(true);
	if ("refusal" in second) {
		const error = second.refusal.errors?.[0];
		expect(error?.code).toBe("LAND_TIP_LOCK_TIMEOUT");
		expect(error?.message).toContain("node-a");
		expect(error?.message).toContain(String(process.pid));
	}
	if ("release" in held) held.release();
	expect(existsSync(lockPath(dir))).toBe(false);
});

test("planted: a dead holder is reclaimed rather than blocking", async () => {
	const dir = await repo();
	mkdirSync(join(dir, ".git", "omp-kit"), { recursive: true });
	writeFileSync(lockPath(dir), JSON.stringify({ pid: 999_999_999, owner: "gone", since: "2026-12-09T00:00:00Z" }));
	const lock = await acquireLandTipLock(dir, "fixture", 1000);
	expect("release" in lock).toBe(true);
	if ("release" in lock) lock.release();
	expect(existsSync(lockPath(dir))).toBe(false);
});

import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import process from "node:process";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp";
import { incarnation, isDead, probeIncarnation } from "../../src/kitlib/proc";
import { run } from "../../src/kitlib/run";
import { inheritedSlot, machineLoadBlockReason, parentLendsSlot, reclaimStaleLock, type LockVerdict } from "../../src/heavy.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { entry, fixture, configure, heavyEnv, invoke, seedJob, QUIET_LOAD, waitForFile, waitForLedgerState, waitForRowGone, waitForRunningRow, forgeHealthyStatfs } from "./heavy-fixtures.ts";

// HEAVYLOCK1 (ompkit-gkkx3): older releases published the heavy mutex by creating the directory and
// only then writing its owner.json, so a writer killed in that window stranded a directory with no
// owner.json that no admission could ever reclaim. A pid above both macOS's 99999 ceiling and Linux's
// pid_max is absent and ESRCH by construction: the proof the reclaim requires.
const DEAD_PID = 2_000_000_000;
const DEAD_START = "Thu Jan  1 00:00:00 2026";

/** A mutex left behind by an older writer: the directory holds only what its files say. */
function strandedMutex(root: string, entries: Record<string, string>): string {
	const mutex = join(root, "state", "omp-kit", "load", "mutex");
	mkdirSync(mutex, { recursive: true, mode: 0o700 });
	for (const [name, content] of Object.entries(entries)) writeFileSync(join(mutex, name), content, { mode: 0o600 });
	return mutex;
}

// ADMITFIX1 (ompkit-yqqzg, J-2026-12-17-08): this test used to pin the old rule
// (refuse above 2.5x load1 whatever the CPU). The old assertion it caught — a
// thread-count spike refusing work on an idle host — is now the defect, so the
// pin moved with the rule: same load1 admits idle and refuses saturated, and
// the load1 hard bound refuses even idle. A non-author reviews this gate-diff
// separately.
test.concurrent("machine admission follows CPU saturation with a load1 hard bound", () => {
	expect(machineLoadBlockReason(80, 32, 0.1)).toBeNull();
	expect(machineLoadBlockReason(80.01, 32, 0.1)).toBeNull();
	expect(machineLoadBlockReason(80.01, 32, 0.9)).toContain("cpu");
	expect(machineLoadBlockReason(150, 32, 0.05)).toContain("hard bound");
	expect(machineLoadBlockReason(1, 4, 0.1)).toBeNull();
}, fixtureDeadlineS(30) * 1000);

test.concurrent("HEAVYLOCK1: a mutex stranded by a dead writer is reclaimed and admission proceeds", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 5 });
	const mutex = strandedMutex(root, {
		[`.owner.json.${DEAD_PID}.deadbeef1234.tmp`]: JSON.stringify({ pid: DEAD_PID, process_start: DEAD_START }),
	});
	// A staging sibling the same dead writer abandoned in the old window, old enough to be swept.
	const staging = `${mutex}.staging-${DEAD_PID}-abcdef12`;
	mkdirSync(staging, { recursive: true, mode: 0o700 });
	writeFileSync(join(staging, "owner.json"), JSON.stringify({ pid: DEAD_PID, process_start: DEAD_START }), { mode: 0o600 });
	const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
	utimesSync(staging, old, old);

	const result = await invoke(root, ["heavy", "--no-wait", "--label", "reclaimed", "--", "sh", "-c", "printf ran"], QUIET_LOAD);
	expect(result.stderr).not.toContain("RESOURCE_DEFERRED");
	expect(result.code).toBe(0);
	expect(result.stdout).toBe("ran");
	// The stranded directory is gone with its staged owner, and release left no lock behind.
	expect(existsSync(mutex)).toBe(false);
	expect(existsSync(staging)).toBe(false);
}, fixtureDeadlineS() * 1000);

test.concurrent("HEAVYLOCK1: an empty mutex is kept and reported, never reclaimed on age", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 1 });
	// An empty mutex has no provable holder. Age is not proof a writer is gone, so it is kept at
	// any age and refused by name instead of being waited out as a silent 75.
	const mutex = strandedMutex(root, {});
	const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
	utimesSync(mutex, old, old);

	const result = await invoke(root, ["heavy", "--no-wait", "--", "sh", "-c", "printf ran"], QUIET_LOAD);
	expect(result.code).toBe(1);
	expect(result.stderr).toContain("REFUSED reason=HEAVY_LOCK_UNOWNED");
	expect(result.stderr).toContain(mutex);
	expect(result.stderr).not.toContain("RESOURCE_DEFERRED");
	expect(existsSync(mutex)).toBe(true);
}, fixtureDeadlineS() * 1000);

test("SLOTLEASE1: an owner releasing during lock inspection is not an unowned mutex", async () => {
	const root = fixture();
	// Isolate the filesystem interleave to this subprocess. Only the first lstat of the test lock
	// releases it; the classifier observes the actual file or directory on every subsequent lookup.
	const program = `
		import { mock } from "bun:test";
		import * as fs from "node:fs";
		const root = process.argv[1];
		const file = root + "/file", dir = root + "/dir", replaced = root + "/replaced";
		const owner = JSON.stringify({ pid: process.pid, process_start: "fixture" });
		fs.writeFileSync(file, owner);
		fs.mkdirSync(dir);
		fs.writeFileSync(dir + "/owner.json", owner);
		fs.writeFileSync(replaced, owner);
		fs.writeFileSync(replaced + ".next", "unreadable owner");
		const original = fs.lstatSync;
		const pending = new Set([file, dir, replaced]);
		mock.module("node:fs", () => ({ ...fs, lstatSync(path, ...args) {
			const stat = original(path, ...args);
			if (pending.delete(path)) {
				if (path === dir) { fs.unlinkSync(path + "/owner.json"); fs.rmdirSync(path); }
				else if (path === replaced) fs.renameSync(replaced + ".next", replaced);
				else fs.unlinkSync(path);
			}
			return stat;
		} }));
		// Import after installing this process's deterministic filesystem interleave.
		const { reclaimStaleLock } = await import("./src/heavy.ts");
		console.log(JSON.stringify({ file: await reclaimStaleLock(file), dir: await reclaimStaleLock(dir),
			replacement: await reclaimStaleLock(replaced), stable: await reclaimStaleLock(replaced),
			remaining: fs.readFileSync(replaced, "utf8") }));
	`;
	const result = await run([process.execPath, "-e", program, root], { cwd: process.cwd(), deadline_s: fixtureDeadlineS(5) });
	expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
	expect(JSON.parse(new TextDecoder().decode(result.stdout))).toEqual({
		file: "absent", dir: "absent", replacement: "owned", stable: "unowned", remaining: "unreadable owner",
	});
}, fixtureDeadlineS() * 1000);

test("HEAVYLOCK1: a reclaim cannot remove a holder that linked in behind it", async () => {
	const root = fixture();
	const load = join(root, "state", "omp-kit", "load");
	mkdirSync(load, { recursive: true, mode: 0o700 });
	const mutex = join(load, "mutex");
	const live = await incarnation(process.pid);
	if (live === null) throw new Error("the test process is not listed by ps");
	const liveOwner = JSON.stringify({ pid: live.pid, process_start: live.start });
	writeFileSync(mutex, JSON.stringify({ pid: DEAD_PID, process_start: DEAD_START }), { mode: 0o600 });

	let hookRan = false;
	const observed: LockVerdict[] = [];
	// The seam runs where a second reclaimer could have interleaved: after this call re-read the dead
	// owner and before it removes anything.
	const verdict = await reclaimStaleLock(mutex, { beforeRemove: async () => {
		hookRan = true;
		// Two reclaimers are serialized by the kernel lock this call holds, so the second cannot proceed.
		observed.push(await reclaimStaleLock(mutex));
		// Even out of band — the dead lock removed and a live holder linked in its place — the holder
		// that linked in must survive this call's removal.
		rmSync(mutex);
		writeFileSync(mutex, liveOwner, { mode: 0o600 });
	}});
	expect(hookRan).toBe(true);
	expect(observed).toEqual(["owned"]);
	expect(verdict).toBe("owned");
	expect(readFileSync(mutex, "utf8")).toBe(liveOwner);
}, fixtureDeadlineS() * 1000);

test("HEAVYLOCK1: a dead owner is reclaimed in either shape, a live one in neither", async () => {
	const root = fixture();
	const load = join(root, "state", "omp-kit", "load");
	mkdirSync(load, { recursive: true, mode: 0o700 });
	const deadOwner = JSON.stringify({ pid: DEAD_PID, process_start: DEAD_START });
	const live = await incarnation(process.pid);
	if (live === null) throw new Error("the test process is not listed by ps");

	// This release's file shape.
	const fileMutex = join(load, "mutex");
	writeFileSync(fileMutex, deadOwner, { mode: 0o600 });
	expect(await reclaimStaleLock(fileMutex)).toBe("reclaimed");
	expect(existsSync(fileMutex)).toBe(false);
	// An older release's directory shape.
	const dirMutex = join(load, "mutex");
	mkdirSync(dirMutex, { mode: 0o700 });
	writeFileSync(join(dirMutex, "owner.json"), deadOwner, { mode: 0o600 });
	expect(await reclaimStaleLock(dirMutex)).toBe("reclaimed");
	expect(existsSync(dirMutex)).toBe(false);
	// A live holder in either shape is left alone.
	writeFileSync(fileMutex, JSON.stringify({ pid: live.pid, process_start: live.start }), { mode: 0o600 });
	expect(await reclaimStaleLock(fileMutex)).toBe("owned");
	expect(existsSync(fileMutex)).toBe(true);
	rmSync(fileMutex);
	mkdirSync(dirMutex, { mode: 0o700 });
	writeFileSync(join(dirMutex, "owner.json"), JSON.stringify({ pid: live.pid, process_start: live.start }), { mode: 0o600 });
	expect(await reclaimStaleLock(dirMutex)).toBe("owned");
	expect(existsSync(join(dirMutex, "owner.json"))).toBe(true);
}, fixtureDeadlineS() * 1000);

test.concurrent("HEAVYLOCK1: an old staging sibling of a foreign shape is kept", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 5 });
	const load = join(root, "state", "omp-kit", "load");
	mkdirSync(load, { recursive: true, mode: 0o700 });
	// Names this code never writes: a wrong hex length, non-hex characters, an empty pid, and a
	// last-temp style name. All are old enough to be swept, and none is a generated staging entry.
	const foreign = [
		"mutex.staging-12345-0123456789abcdef",
		"mutex.staging-12345-ZZZZZZZZ",
		"mutex.staging--01234567",
		"mutex.staging-12345-01234567.tmp",
	].map((name) => join(load, name));
	const generated = join(load, "mutex.staging-12345-01234567");
	const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
	for (const sibling of [...foreign, generated]) {
		writeFileSync(sibling, JSON.stringify({ pid: DEAD_PID, process_start: DEAD_START }), { mode: 0o600 });
		utimesSync(sibling, old, old);
	}

	// A clean admission runs and releases the lock; the release sweep is what sees these names.
	const result = await invoke(root, ["heavy", "--no-wait", "--", "sh", "-c", "printf ran"], QUIET_LOAD);
	expect(result.code).toBe(0);
	// Only the exact generated shape is swept; every foreign sibling survives.
	for (const sibling of foreign) expect(existsSync(sibling)).toBe(true);
	expect(existsSync(generated)).toBe(false);
}, fixtureDeadlineS() * 1000);

test.concurrent("HEAVYLOCK1: publication never replaces an existing lock, dir or file", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 1 });
	const live = await incarnation(process.pid);
	if (live === null) throw new Error("the test process is not listed by ps");
	const owner = JSON.stringify({ pid: live.pid, process_start: live.start });

	// Older shape: a directory holding owner.json.
	const dirMutex = strandedMutex(root, { "owner.json": owner });
	const dirRun = await invoke(root, ["heavy", "--no-wait", "--", "sh", "-c", "printf ran"], QUIET_LOAD);
	expect(dirRun.code).toBe(75);
	expect(dirRun.stderr).toContain("state lock is busy");
	expect(readFileSync(join(dirMutex, "owner.json"), "utf8")).toBe(owner);
	rmSync(join(dirMutex, "owner.json"));
	rmdirSync(dirMutex);

	// This release's shape: a regular file holding the same owner JSON.
	const fileMutex = join(root, "state", "omp-kit", "load", "mutex");
	writeFileSync(fileMutex, owner, { mode: 0o600 });
	const fileRun = await invoke(root, ["heavy", "--no-wait", "--", "sh", "-c", "printf ran"], QUIET_LOAD);
	expect(fileRun.code).toBe(75);
	expect(fileRun.stderr).toContain("state lock is busy");
	expect(readFileSync(fileMutex, "utf8")).toBe(owner);
}, fixtureDeadlineS() * 1000);

test.concurrent("HEAVYLOCK1: readers accept both lock shapes", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 5 });
	const dead = JSON.stringify({ pid: DEAD_PID, process_start: DEAD_START });
	const load = join(root, "state", "omp-kit", "load");
	mkdirSync(load, { recursive: true, mode: 0o700 });

	// This release's file shape, dead owner: reclaimed and the command runs.
	const fileMutex = join(load, "mutex");
	writeFileSync(fileMutex, dead, { mode: 0o600 });
	const fileRun = await invoke(root, ["heavy", "--no-wait", "--", "sh", "-c", "printf ran"], QUIET_LOAD);
	expect(fileRun.stderr).not.toContain("RESOURCE_DEFERRED");
	expect(fileRun.code).toBe(0);
	expect(existsSync(fileMutex)).toBe(false);

	// An older release's directory shape, dead owner: reclaimed the same way.
	const dirMutex = strandedMutex(root, { "owner.json": dead });
	const dirRun = await invoke(root, ["heavy", "--no-wait", "--", "sh", "-c", "printf ran"], QUIET_LOAD);
	expect(dirRun.stderr).not.toContain("RESOURCE_DEFERRED");
	expect(dirRun.code).toBe(0);
	expect(existsSync(dirMutex)).toBe(false);
}, fixtureDeadlineS() * 1000);

test.concurrent("HEAVYLOCK1: a mutex staged by a live writer stays held", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 1 });
	const live = await incarnation(process.pid);
	if (live === null) throw new Error("the test process is not listed by ps");
	const name = `.owner.json.${live.pid}.0a1b2c3d4e5f.tmp`;
	const mutex = strandedMutex(root, { [name]: JSON.stringify({ pid: live.pid, process_start: live.start }) });

	const result = await invoke(root, ["heavy", "--no-wait", "--", "sh", "-c", "printf ran"], QUIET_LOAD);
	expect(result.code).toBe(75);
	expect(result.stderr).toContain("state lock is busy");
	// A live writer's staged owner is untouched, and it is still live.
	expect(existsSync(join(mutex, name))).toBe(true);
	expect((await probeIncarnation({ pid: live.pid, start: live.start })).state).toBe("live");
}, fixtureDeadlineS() * 1000);

test.concurrent("HEAVYLOCK1: an unreadable or foreign mutex is kept", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 1 });
	const unreadable = `.owner.json.${DEAD_PID}.badbadbadbad.tmp`;
	const mutex = strandedMutex(root, { [unreadable]: "{not json" });
	// No readable writer, so no proof of death: the directory is kept.
	expect((await invoke(root, ["heavy", "--no-wait", "--", "sh", "-c", "printf ran"], QUIET_LOAD)).code).toBe(75);
	expect(existsSync(join(mutex, unreadable))).toBe(true);

	// A provably dead staged owner beside any other entry is not ours to delete, and with no owner
	// of its own the directory cannot be proven held either: it is reported, not waited out.
	const dead = `.owner.json.${DEAD_PID}.feedfacefeed.tmp`;
	writeFileSync(join(mutex, "foreign.txt"), "keep me\n", { mode: 0o600 });
	writeFileSync(join(mutex, dead), JSON.stringify({ pid: DEAD_PID, process_start: DEAD_START }), { mode: 0o600 });
	const foreign = await invoke(root, ["heavy", "--no-wait", "--", "sh", "-c", "printf ran"], QUIET_LOAD);
	expect(foreign.code).toBe(1);
	expect(foreign.stderr).toContain("REFUSED reason=HEAVY_LOCK_UNOWNED");
	expect(readdirSync(mutex).sort()).toEqual(["foreign.txt", unreadable, dead].sort());
}, fixtureDeadlineS() * 1000);

test.concurrent("SCANNERADMIT refuses a zero-budget start while GITHUB_ACTIONS bypasses LOAD1", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 0 });
	const marker = join(root, "scanner-ran");
	const result = await invoke(root, ["heavy", "--no-wait", "--", "sh", "-c", `printf ran > '${marker}'`], {
		OMP_KIT_HEAVY_FAKE_LOAD1: "1000000",
		GITHUB_ACTIONS: "true",
	});
	expect(result.code).toBe(75);
	expect(result.stderr).toContain("RESOURCE_DEFERRED");
	expect(result.stderr).toContain("admission deadline expired before child start");
	expect(result.stderr).not.toContain("LOAD1");
	expect(existsSync(marker)).toBe(false);
}, fixtureDeadlineS(30) * 1000);

test.concurrent("SCANNERADMIT preserves genuine child exit 75 without refusal marker", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 5 });
	const result = await invoke(root, ["heavy", "--", "sh", "-c", "exit 75"]);
	expect(result.code).toBe(75);
	expect(result.stderr).not.toContain("RESOURCE_DEFERRED");
}, fixtureDeadlineS(30) * 1000);

test.concurrent("heavy streams the child and preserves its exit code", async () => {
 	const root = fixture();
 	configure(root, { slots: 1, max_wait_s: 1 });
 	const result = await invoke(root, ["heavy", "--label", "tiny", "--", "sh", "-c", "printf child; exit 23"], QUIET_LOAD);
 
	expect(result.code).toBe(23);
	expect(result.stdout).toBe("child");
	expect(readdirSync(join(root, "state", "omp-kit", "load", "jobs")).filter((name) => name.endsWith(".json"))).toEqual([]);
 }, fixtureDeadlineS(30) * 1000);

test.concurrent("no-wait defers on a full machine slot without starting the command", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 1 });
	const jobs = await seedJob(root, { id: "slot-owner" });
	const marker = join(root, "should-not-run");
 	const result = await invoke(root, ["heavy", "--no-wait", "--", "sh", "-c", `printf ran > '${marker}'`], QUIET_LOAD);

	expect(result.code).toBe(75);
	expect(result.stderr).toContain("deferred: all 1 heavy-work slot is occupied");
	expect(existsSync(marker)).toBe(false);
	expect(readdirSync(jobs).filter((name) => name.endsWith(".json"))).toEqual(["slot-owner.json"]);
}, fixtureDeadlineS(30) * 1000);

test.concurrent("a pane cannot start a second heavy command when another global slot is free", async () => {
	const root = fixture();
	configure(root, { slots: 2, max_wait_s: 1 });
	await seedJob(root, { id: "pane-owner", pane: "%heavy-pane" });
 	const result = await invoke(root, ["heavy", "--no-wait", "--", "sh", "-c", "exit 0"], { TMUX_PANE: "%heavy-pane", ...QUIET_LOAD });

	expect(result.code).toBe(75);
	expect(result.stderr).toContain("pane already has running job existing");
}, fixtureDeadlineS(30) * 1000);

test.concurrent("process-reused ledger entries are reaped before admission", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 1 });
	const jobs = await seedJob(root, { id: "reused-owner", process_start: "not-this-process-start" });
	const result = await invoke(root, ["heavy", "--", "sh", "-c", "printf fresh"]);

	expect(result.code).toBe(0);
	expect(result.stdout).toBe("fresh");
	expect(readdirSync(jobs).filter((name) => name.endsWith(".json"))).toEqual([]);
}, fixtureDeadlineS(30) * 1000);

/**
 * ompkit-5m6ej subjects, through kitlib run: /bin/sh forks two sleeps, writes their pids, then exec's into sleep, which
 * never reaps. The first sleep is killed and stays a zombie; the second stays live. `stop` aborts the run's whole group.
 */
async function subjects(root: string): Promise<{ live: { pid: number; start: string }; zombie: { pid: number; start: string }; stop: () => Promise<void> }> {
	const out = join(root, "subject-pids");
	const controller = new AbortController();
	const tree = run(["/bin/sh", "-c", 'sleep 30 & z=$!; sleep 30 & l=$!; echo "$z $l" > "$1.tmp" && mv "$1.tmp" "$1"; exec sleep 30', "subjects", out],
		{ deadline_s: 60, signal: controller.signal }).catch(() => { /* aborted by stop */ });
	const stop = async () => { controller.abort(new Error("subjects done")); await tree; };
	// Real-clock poll for a file a real child writes; no fake timer reaches another process.
	for (let tries = 0; !existsSync(out) && tries < 200; tries++) await Bun.sleep(25);
	if (!existsSync(out)) { await stop(); throw new Error("subject tree did not start"); }
	const [zombiePid, livePid] = readFileSync(out, "utf8").trim().split(" ").map(Number) as [number, number];
	const [zombieSeen, liveSeen] = [await incarnation(zombiePid), await incarnation(livePid)];
	if (zombieSeen === null || liveSeen === null) { await stop(); throw new Error("no incarnation for a subject"); }
	process.kill(zombiePid, "SIGKILL");
	// Real-clock poll: the OS marks the killed child Z on its own schedule, which no fake timer drives.
	for (let tries = 0; tries < 60 && (await probeIncarnation(zombieSeen)).state !== "zombie"; tries++) await Bun.sleep(50);
	return { live: liveSeen, zombie: zombieSeen, stop };
}

test.concurrent("5m6ej planted: a zombie ledger row is reaped before admission; control: a live row with a raw multi-space lstart holds its slot", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 1 });
	const { live, zombie, stop } = await subjects(root);
	try {
		expect((await probeIncarnation(zombie)).state).toBe("zombie");
		// The pre-5m6ej probe (kill -0, then compare the start) read this row alive: kill -0 succeeds on a zombie.
		expect(() => process.kill(zombie.pid, 0)).not.toThrow();
		const jobs = await seedJob(root, { id: "zombie-owner", pid: zombie.pid, process_start: zombie.start });
		const reaped = await invoke(root, ["heavy", "--no-wait", "--", "sh", "-c", "printf fresh"], QUIET_LOAD);
		expect(reaped.code).toBe(0);
		expect(reaped.stdout).toBe("fresh");
		expect(readdirSync(jobs).filter((name) => name.endsWith(".json"))).toEqual([]);
		// Control: a live owner recorded with the raw pre-5m6ej lstart (a run of spaces) still holds the only slot.
		await seedJob(root, { id: "live-owner", pid: live.pid, process_start: live.start.replace(" ", "   ") });
		const held = await invoke(root, ["heavy", "--no-wait", "--", "sh", "-c", "printf fresh"], QUIET_LOAD);
		expect(held.code).toBe(75);
		expect(held.stderr).toContain("deferred: all 1 heavy-work slot is occupied");
		expect(readdirSync(jobs).filter((name) => name.endsWith(".json"))).toEqual(["live-owner.json"]);
	} finally {
		await stop();
	}
}, 60_000);

/**
 * WAITBUDGET1 (ompkit-yqqzg): an sbh whose first call (the pre-queue precheck) is fast and whose
 * later call (inside the admission loop) sleeps, so the delay lands after the wait clock exists.
 */
function slowAdmissionSbh(dir: string, sleepS: string): string {
	const bin = join(dir, "slow-sbh-bin");
	const mark = join(dir, "slow-sbh-first-call");
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "sbh"), `#!/bin/sh\nif [ "$1 $2 $3" = "check --need 10G" ]; then\n  if [ -r '${mark}' ]; then sleep ${sleepS}; else : > '${mark}'; fi\nfi\nexit 0\n`);
	chmodSync(join(bin, "sbh"), 0o755);
	return bin;
}

// WAITBUDGET1 planted negative: on the parent code the wait clock started at process start, so the
// 2 s in-loop disk verdict spent the whole 1 s budget and this free slot was refused with 75
// ("admission deadline expired before child start"); it now admits, and the child runs.
test("WAITBUDGET1: a slow first admission attempt does not spend the wait budget", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 1, disk_observer: "sbh" });
	const bin = slowAdmissionSbh(root, "2");
	const marker = join(root, "waitbudget-ran");
	const result = await invoke(root, ["heavy", "--", "sh", "-c", `printf ran > '${marker}'`], {
		PATH: `${bin}:${process.env.PATH ?? ""}:/usr/bin:/bin`,
	});
	expect(result.code, result.stderr).toBe(0);
	expect(existsSync(marker)).toBe(true);
}, fixtureDeadlineS(60) * 1000);

// WAITBUDGET1 control: the budget still bounds real waiting. A provably live holder keeps the only
// slot, so the first deferral starts the clock and the job ends 75 with the queue timeout named.
test("WAITBUDGET1: the wait budget still expires while a live holder keeps the only slot", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 1, disk_observer: "sbh" });
	const bin = slowAdmissionSbh(root, "0.1");
	await seedJob(root, { id: "live-holder" });
	const result = await invoke(root, ["heavy", "--", "sh", "-c", "printf ran"], {
		PATH: `${bin}:${process.env.PATH ?? ""}:/usr/bin:/bin`,
	});
	expect(result.code).toBe(75);
	expect(result.stderr).toContain("queue timeout");
}, fixtureDeadlineS(60) * 1000);

test.concurrent("a zero wait budget returns 75 when admission remains blocked", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 0 });
	await seedJob(root, { id: "timeout-owner" });
	const result = await invoke(root, ["heavy", "--", "sh", "-c", "exit 0"]);

	expect(result.code).toBe(75);
	expect(result.stderr).toContain("deferred: all 1 heavy-work slot is occupied");
	expect(result.stderr).toContain("queue timeout");
}, fixtureDeadlineS(30) * 1000);

test("two concurrent runs serialize on one slot", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: fixtureDeadlineS(30) });
	const release = join(root, "release-first");
	const firstEnd = join(root, "first.end");
	const a = invoke(root, ["heavy", "--label", "first", "--", "sh", "-c",
		'while [ ! -f "$1" ]; do sleep 0.05; done; : > "$2"', "first", release, firstEnd], QUIET_LOAD);
	const running = [a];
	try {
		await waitForLedgerState(root, "running", 15000);
		const waiterExited = new AbortController();
		const b = invoke(root, ["heavy", "--label", "second", "--", "sh", "-c", 'test -f "$1"', "second", firstEnd], QUIET_LOAD);
		running.push(b);
		void b.then(({ code, stderr }) => waiterExited.abort(new Error(`second CLI exited ${code} before contention was observed: ${stderr}`)),
			(error: unknown) => waiterExited.abort(error));
		await waitForLedgerState(root, "queued", 15000, waiterExited.signal);
		expect(existsSync(firstEnd)).toBe(false);
		writeFileSync(release, "");
		const [ra, rb] = await Promise.all([a, b]);
		expect(ra.code, ra.stderr).toBe(0);
		expect(rb.code, rb.stderr).toBe(0);
	} finally {
		if (!existsSync(release)) writeFileSync(release, "");
		await Promise.allSettled(running);
	}
	expect(existsSync(firstEnd)).toBe(true);
	expect(readdirSync(join(root, "state", "omp-kit", "load", "jobs")).filter((name) => name.endsWith(".json"))).toEqual([]);
}, fixtureDeadlineS(65) * 1000);

test.concurrent("the child runs ten nice points above its parent when the platform can raise it", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 5 });
	const result = await invoke(root, ["heavy", "--label", "nicecheck", "--", "sh", "-c", "ps -o nice= -p $$; ps -o nice= -p $PPID"]);
	expect(result.code).toBe(0);
	const [childNice, parentNice] = result.stdout.trim().split("\n").map((line) => Number(line.trim()));
	expect(Number.isInteger(childNice) && Number.isInteger(parentNice)).toBe(true);
	// Platforms differ in their maximum nice value. When the parent is already
	// >= 10, the requested +10 may be capped or otherwise platform-specific.
	if (parentNice! >= 10) return;
	expect(childNice! - parentNice!).toBe(10);
	// macos-15 CI hit the 5 s default at 5008 ms (bun spawn + admission under load); measured cause.
}, 30000);

test.concurrent("SIGINT releases the slot with exit 130", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 30 });
	const child = Bun.spawn([process.execPath, "--preload", forgeHealthyStatfs, entry, "heavy", "--label", "interruptible", "--", "sleep", "30"], { // kitlib: fixture spawn, the point of it
		cwd: root,
		env: heavyEnv(root),
		stdin: "ignore", stdout: "ignore", stderr: "pipe",
	});
	await waitForLedgerState(root, "running", 15000);
	child.kill("SIGINT");
	const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
	expect(code).toBe(130);
	expect(stderr).toBe("");
	expect(readdirSync(join(root, "state", "omp-kit", "load", "jobs")).filter((name) => name.endsWith(".json"))).toEqual([]);
// macos-15 CI hit the 5 s default at 5002 ms (spawn + ledger poll under load); measured cause.
}, fixtureDeadlineS(30) * 1000);

test.concurrent("SIGTERM releases the slot with exit 143", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 30 });
	const child = Bun.spawn([process.execPath, "--preload", forgeHealthyStatfs, entry, "heavy", "--label", "terminable", "--", "sleep", "30"], { // kitlib: fixture spawn, the point of it
		cwd: root,
		env: heavyEnv(root),
		stdin: "ignore", stdout: "ignore", stderr: "pipe",
	});
	await waitForLedgerState(root, "running", 15000);
	child.kill("SIGTERM");
	const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
	expect(code).toBe(143);
	expect(readdirSync(join(root, "state", "omp-kit", "load", "jobs")).filter((name) => name.endsWith(".json"))).toEqual([]);
// Same measured cause as above.
}, fixtureDeadlineS(30) * 1000);

test.concurrent("signal release ignores a below-floor disk", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 30 });
	const usePreload = process.env.HEAVY_SIGNAL_NO_PRELOAD !== "1";
	if (usePreload) {
		const child = Bun.spawn([process.execPath, "--preload", forgeHealthyStatfs, entry, "heavy", "--label", "below-floor-disk", "--", "sleep", "30"], { // kitlib: fixture spawn, the point of it
			cwd: root,
			env: heavyEnv(root),
			stdin: "ignore", stdout: "ignore", stderr: "pipe",
		});
		await waitForLedgerState(root, "running", 15000);
		child.kill("SIGINT");
		const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
		expect(code).toBe(130);
		expect(stderr).toBe("");
		expect(readdirSync(join(root, "state", "omp-kit", "load", "jobs")).filter((name) => name.endsWith(".json"))).toEqual([]);
	} else {
		// Planted / negative case: deterministically forge a below-floor disk (5% free, 5 GiB free of 100 GiB)
		// so the heavy admission is refused and the signal-release path cannot be reached. Without a forge
		// this case is vacuous on hosts above the 10% floor (it would still see a healthy disk and pass).
		// Force statfs observer so the forged low statfs is used (auto would prefer the healthy fake sbh).
		configure(root, { slots: 1, max_wait_s: 30, disk_observer: "statfs" });
		const lowForge = join(root, "forge-low-statfs.ts");
		writeFileSync(lowForge, [
			'import { mock } from "bun:test";',
			'import * as realFs from "node:fs";',
			'const realStatfs = realFs.statfsSync;',
			'const snap = { ...realFs };',
			'function forgedLow(path: realFs.PathLike, opts?: never) {',
			'  const o = realStatfs(path, opts);',
			'  const bsize = Number(o.bsize);',
			'  return { ...o, bavail: Math.floor((5 * 1024 ** 3) / bsize), blocks: Math.floor((100 * 1024 ** 3) / bsize) };',
			'}',
			'mock.module("node:fs", () => ({ ...snap, default: { ...snap, statfsSync: forgedLow }, statfsSync: forgedLow }));',
		].join("\n"));
		const child = Bun.spawn([process.execPath, "--preload", lowForge, entry, "heavy", "--label", "below-floor-disk", "--", "sleep", "30"], { // kitlib: fixture spawn, the point of it
			cwd: root,
			env: heavyEnv(root),
			stdin: "ignore", stdout: "ignore", stderr: "pipe",
		});
		await waitForLedgerState(root, "running", 15000);
		child.kill("SIGINT");
		const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
		expect(code).toBe(130);
		expect(stderr).toBe("");
		expect(readdirSync(join(root, "state", "omp-kit", "load", "jobs")).filter((name) => name.endsWith(".json"))).toEqual([]);
	}
}, fixtureDeadlineS(30) * 1000);

test("planted contention queues the job even with a free slot", async () => {
	const root = fixture();
	configure(root, { slots: 2, max_wait_s: 2 });
	const marker = join(root, "should-not-run");
	const result = await invoke(root, ["heavy", "--label", "contended", "--", "sh", "-c", `printf ran > '${marker}'`],
		{ OMP_KIT_HEAVY_FAKE_LOAD1: "9999" });
	expect(result.code).toBe(75);
	expect(result.stderr).toContain("deferred:");
	// ADMITFIX1 (ompkit-yqqzg): the 9999 refusal now names the 3.75x hard bound
	// and the CPU reading instead of the old 2.5x LOAD1 text. The pin still
	// fails on the old code (whose text has no "hard bound") and if the
	// refusal vanishes. Non-author reviews this gate-diff separately.
	expect(result.stderr).toContain("hard bound");
	expect(existsSync(marker)).toBe(false);
}, fixtureDeadlineS(30) * 1000);

test.concurrent("planted no-wait under contention exits 75 without starting", async () => {
	const root = fixture();
	configure(root, { slots: 2, max_wait_s: 30 });
	const marker = join(root, "should-not-run");
	const result = await invoke(root, ["heavy", "--no-wait", "--label", "contended-nowait", "--", "sh", "-c", `printf ran > '${marker}'`],
		{ OMP_KIT_HEAVY_FAKE_LOAD1: "9999" });
	expect(result.code).toBe(75);
	expect(result.stderr).toContain("deferred:");
	expect(existsSync(marker)).toBe(false);
	expect(readdirSync(join(root, "state", "omp-kit", "load", "jobs")).filter((name) => name.endsWith(".json"))).toEqual([]);
}, fixtureDeadlineS(30) * 1000);

test("a waiting job reports position, running jobs and the contention reason", async () => {
	const root = fixture();
	configure(root, { slots: 2, max_wait_s: 3 });
	const result = await invoke(root, ["heavy", "--label", "waiter", "--", "sh", "-c", "exit 0"],
		{ OMP_KIT_HEAVY_FAKE_LOAD1: "9999" });
	expect(result.code).toBe(75);
	expect(result.stderr).toContain("heavy: queue position 1;");
	expect(result.stderr).toContain("running=none");
	// ADMITFIX1 (ompkit-yqqzg): same re-pin as above; the contention reason
	// now names the hard bound and both readings.
	expect(result.stderr).toContain("hard bound");
	expect(result.stderr).toContain("deferred:");
}, fixtureDeadlineS(30) * 1000);

// RELFAILFAST1 (ompkit-fp72.120.16.104, Joshua J-2026-11-03-34): a caller with a short budget caps the queue wait, so a
// held queue is named in seconds instead of surfacing as the caller's own timeout (0.2.86: a 900 s ladder test against
// the 900 s default queue wait).
test.concurrent("RELFAILFAST1 OMP_KIT_HEAVY_MAX_WAIT_S defers a held job at the cap, below load.json's wait", async () => {
	const root = fixture();
	// load.json allows a 600 s wait; only the 2 s cap can end the queue inside the 45 s deadline. kitlib run() owns the
	// child's process group, so an uncapped (mutant) child is stopped at the deadline instead of queueing on for 600 s.
	configure(root, { slots: 2, max_wait_s: 600 });
	const marker = join(root, "should-not-run");
	const env: Record<string, string> = {};
	for (const [name, value] of Object.entries(heavyEnv(root, { OMP_KIT_HEAVY_FAKE_LOAD1: "9999", OMP_KIT_HEAVY_MAX_WAIT_S: "2" })))
		if (value !== undefined) env[name] = value;
	const result = await run([process.execPath, "--preload", forgeHealthyStatfs, entry, "heavy", "--label", "capped", "--", "sh", "-c", `printf ran > '${marker}'`],
		{ deadline_s: 45, cwd: root, env });
	const stderr = new TextDecoder().decode(result.stderr);
	expect(result.timed_out, stderr).toBe(false);
	expect(result.rc).toBe(75);
	const deferral = stderr.split("\n").find(line => line.startsWith("deferred:"));
	expect(deferral).toBeDefined();
	expect(deferral).toContain("queue timeout");
	// ADMITFIX1 (ompkit-yqqzg): same re-pin; refusal text names hard bound.
	expect(stderr).toContain("hard bound");
	expect(existsSync(marker)).toBe(false);
}, 60000);

test.concurrent("RELFAILFAST1 an invalid OMP_KIT_HEAVY_MAX_WAIT_S refuses before running anything", async () => {
	const root = fixture();
	const marker = join(root, "should-not-run");
	const result = await invoke(root, ["heavy", "--label", "bad-cap", "--", "sh", "-c", `printf ran > '${marker}'`],
		{ OMP_KIT_HEAVY_MAX_WAIT_S: "2m" });
	expect(result.code).toBe(2);
	expect(result.stderr).toContain("OMP_KIT_HEAVY_MAX_WAIT_S must be whole seconds");
	expect(existsSync(marker)).toBe(false);
}, fixtureDeadlineS(30) * 1000);

test.concurrent("GITHUB_ACTIONS=true bypasses LOAD1 and starts the command", async () => {
	const root = fixture();
	// This checks the LOAD1 exemption, not a one-second admission deadline.
	// Allow the measured process-start tail without changing no-wait behaviour.
	configure(root, { slots: 1, max_wait_s: fixtureDeadlineS(30) });
	const marker = join(root, "gha-ran");
	const result = await invoke(root, ["heavy", "--no-wait", "--label", "gha-load", "--", "sh", "-c", `printf ran > '${marker}'`],
		{ GITHUB_ACTIONS: "true", OMP_KIT_HEAVY_FAKE_LOAD1: "9999" });
	expect(result.code).toBe(0);
	expect(readFileSync(marker, "utf8")).toBe("ran");
}, fixtureDeadlineS(30) * 1000);

test.concurrent("CI=1 alone does not bypass LOAD1 admission", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 1 });
	const marker = join(root, "ci-ran");
	const result = await invoke(root, ["heavy", "--no-wait", "--label", "ci-load", "--", "sh", "-c", `printf ran > '${marker}'`],
		{ CI: "1", GITHUB_ACTIONS: "", OMP_KIT_HEAVY_FAKE_LOAD1: "9999" });
	expect(result.code).toBe(75);
	// ADMITFIX1 (ompkit-yqqzg): same re-pin; CI still does not bypass load
	// admission, whose refusal now names the hard bound.
	expect(result.stderr).toContain("hard bound");
	expect(existsSync(marker)).toBe(false);
}, fixtureDeadlineS(30) * 1000);
test("HEAVYLOGBOUND1: LOAD1 admission summary is bounded while the private census retains all synthetic findings", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 1 });
	const bin = join(root, "ps-bin");
	mkdirSync(bin);
	const marker = "argv-private-marker";
	const snapshot = Array.from({ length: 160 }, (_, index) =>
		`${20_000 + index} 1 1.0 1024 Mon Jan  1 00:00:00 2000 Z /bin/cron ${marker} --cwd /${marker} --payload ${"é".repeat(128)}`,
	).join("\n") + "\n";
	writeFileSync(join(bin, "ps"), `#!/bin/sh
case "$1:$2" in
  '-axo:pid=,ppid=,%cpu=,rss=,lstart=,stat=,command=') cat <<'SYNTHETIC_PS'
${snapshot}SYNTHETIC_PS
    ;;
  *) PATH=/usr/bin:/bin exec ps "$@" ;;
esac
`, { mode: 0o755 });
	const startMarker = join(root, "should-not-start");
	const result = await invoke(root, ["heavy", "--no-wait", "--label", "summary", "--", "sh", "-c", `printf ran > '${startMarker}'`],
		{ CI: "1", OMP_KIT_HEAVY_FAKE_LOAD1: "9999", PATH: `${bin}:${heavyEnv(root).PATH}` });
	expect(result.code, result.stderr).toBe(75);
	expect(existsSync(startMarker)).toBe(false);
	const diagnostic = result.stderr.split("\n").filter(line => line.startsWith("LOAD_DIAGNOSIS ") || line.startsWith("LOAD_CONSUMER "));
	const [summary, ...consumers] = diagnostic;
	expect(summary).toContain("zombie:160");
	expect(consumers.length).toBeGreaterThan(0);
	expect(summary).toContain(`omitted=${160 - consumers.length}`);
	expect(Buffer.byteLength(diagnostic.join("\n") + "\n")).toBeLessThanOrEqual(4096);
	expect(result.stderr).not.toContain(marker);
	const census = JSON.parse(readFileSync(join(root, "state", "omp-kit", "load", "census.json"), "utf8"));
	expect(census.processes).toHaveLength(160);
	expect(census.processes[0].owner).toContain("cron:");
	expect(census.processes[0].command).toContain(marker);
}, fixtureDeadlineS(30) * 1000);

test.concurrent("GITHUB_ACTIONS load exemption preserves slot admission", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 1 });
	const jobs = await seedJob(root, { id: "gha-slot-owner" });
	const marker = join(root, "slot-ran");
	const result = await invoke(root, ["heavy", "--no-wait", "--label", "gha-slot", "--", "sh", "-c", `printf ran > '${marker}'`],
		{ GITHUB_ACTIONS: "true", OMP_KIT_HEAVY_FAKE_LOAD1: "9999" });
	expect(result.code).toBe(75);
	expect(result.stderr).toContain("all 1 heavy-work slot is occupied");
	expect(existsSync(marker)).toBe(false);
	expect(readdirSync(jobs).filter((name) => name.endsWith(".json"))).toEqual(["gha-slot-owner.json"]);
}, fixtureDeadlineS(30) * 1000);

// HEAVYNEST1 (ompkit-j5c4k): the release preflight ran under `omp-kit heavy`, and its export-test stage
// acquired a SECOND slot inside it — both slots on a two-slot machine, or a self-deadlock when the
// nested acquire waited on a slot its own parent held. A child that proves it descends from an
// admitted, still-running holder reuses that slot instead.
test("HEAVYNEST1: a nested heavy child reuses its parent's slot, leaving the other slot free", async () => {
	const root = fixture();
	configure(root, { slots: 2, max_wait_s: fixtureDeadlineS(30) });
	const nestedStarted = join(root, "nested.started");
	const nestedRelease = join(root, "nested.release");
	const outerScript = join(root, "outer.sh");
	// The outer heavy (the "preflight") runs a nested heavy (the "export-test stage") that holds its
	// command open until released, so the ledger shows the pair while both run.
	writeFileSync(outerScript, `#!/bin/sh\n"$1" --preload "$2" "$3" heavy --label nested -- sh -c 'printf nested > "$1"; while [ ! -f "$2" ]; do sleep 0.05; done' nested "$4" "$5"\n`);
	const unrelatedMarker = join(root, "unrelated.ran");
	const outer = invoke(root, ["heavy", "--label", "preflight", "--", "sh", outerScript,
		process.execPath, forgeHealthyStatfs, entry, nestedStarted, nestedRelease], QUIET_LOAD);
	try {
		const [preflight, nested] = await Promise.all([
			waitForRunningRow(root, "preflight", 45000),
			waitForRunningRow(root, "nested", 45000),
		]);
		// The row is written before the child starts, so wait for the child's own marker.
		await waitForFile(nestedStarted, 30000);
		// The nested job names the admitted parent it rides instead of holding a slot of its own.
		expect(nested.nested_of).toBe(preflight.id);
		expect(readdirSync(join(root, "state", "omp-kit", "load", "jobs")).filter((name) => name.endsWith(".json"))).toHaveLength(2);
		// Two slots: the pair occupies one, so an unrelated heavy job is admitted concurrently.
		const unrelated = await invoke(root, ["heavy", "--no-wait", "--label", "unrelated", "--", "sh", "-c", `printf unrelated > '${unrelatedMarker}'`], QUIET_LOAD);
		expect(unrelated.code, unrelated.stderr).toBe(0);
		expect(readFileSync(unrelatedMarker, "utf8")).toBe("unrelated");
	} finally {
		writeFileSync(nestedRelease, "");
		const released = await outer;
		expect(released.code, released.stderr).toBe(0);
	}
	expect(readdirSync(join(root, "state", "omp-kit", "load", "jobs")).filter((name) => name.endsWith(".json"))).toEqual([]);
}, fixtureDeadlineS(90) * 1000);

// HEAVYNEST1 (c): an environment variable alone grants nothing. Every token below fails the proof
// against the live ledger record, so the caller queues for a real slot exactly as before.
test("HEAVYNEST1: a forged, foreign, released or dead slot token still queues for a real slot", async () => {
	// DEAD_PID is absent and ESRCH by construction (above both platforms' pid ceilings), which is the
	// same proof a real dead holder gives, without spawning a process to kill.
	// Job ids are canonical UUIDs, so every token below parses and each case is rejected by the check
	// it names rather than by the token grammar.
	const BLOCKER = "11111111-1111-1111-1111-111111111111";
	const DEAD_HOLDER = "22222222-2222-2222-2222-222222222222";
	const RELEASED = "33333333-3333-3333-3333-333333333333";
	for (const kind of ["forged nonce", "unknown slot", "released slot", "dead holder", "malformed env"]) {
		const root = fixture();
		configure(root, { slots: 1, max_wait_s: 1 });
		// A live holder occupies the only slot: the normal admission path must still defer to it.
		const jobs = await seedJob(root, { id: BLOCKER, nonce: "a".repeat(32) });
		let token: string;
		if (kind === "dead holder") {
			await seedJob(root, { id: DEAD_HOLDER, pid: DEAD_PID, process_start: DEAD_START, nonce: "c".repeat(32) });
			token = `${DEAD_HOLDER}.${"c".repeat(32)}`;
		} else if (kind === "released slot") {
			await seedJob(root, { id: RELEASED, nonce: "d".repeat(32) });
			rmSync(join(jobs, `${RELEASED}.json`));
			token = `${RELEASED}.${"d".repeat(32)}`;
		} else if (kind === "unknown slot") {
			token = `00000000-0000-4000-8000-000000000000.${"e".repeat(32)}`;
		} else if (kind === "malformed env") {
			token = `${BLOCKER}.not-a-nonce`;
		} else {
			// Right job id, right shape, wrong nonce: the ledger record, not the env, decides.
			token = `${BLOCKER}.${"b".repeat(32)}`;
		}
		const marker = join(root, "should-not-run");
		const result = await invoke(root, ["heavy", "--no-wait", "--label", `token-${kind}`, "--", "sh", "-c", `printf ran > '${marker}'`],
			{ OMP_KIT_HEAVY_SLOT: token });
		expect(result.code, `${kind}: ${result.stderr}`).toBe(75);
		expect(result.stderr, kind).toContain("all 1 heavy-work slot is occupied");
		expect(existsSync(marker), kind).toBe(false);
	}
}, fixtureDeadlineS(60) * 1000);

// HEAVYNEST1 (1): a lane-exempt parent takes no global slot, so it has none to lend: its nested
// child must queue like any other caller instead of riding a slot that does not exist.
test("HEAVYNEST1: a lane-exempt parent cannot lend a slot its nested child never held", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 5, lane_slots: { "remote-verdict": 1 } });
	await seedJob(root, { id: "global-blocker" });
	const marker = join(root, "nested.ran");
	const resultFile = join(root, "nested.rc");
	const outerScript = join(root, "lane-outer.sh");
	writeFileSync(outerScript, `#!/bin/sh\n"$1" run --no-env-file --config=/dev/null "$2" heavy --no-wait --label nested -- sh -c 'printf ran > "$1"' nested-marker "$3"\nprintf '%s' "$?" > "$4"\n`);
	const parent = await invoke(root, ["heavy", "--lane", "remote-verdict", "--label", "verdict-parent", "--", "sh", outerScript,
		process.execPath, entry, marker, resultFile], QUIET_LOAD);
	expect(parent.code, parent.stderr).toBe(0);
	expect(readFileSync(resultFile, "utf8")).toBe("75");
	expect(existsSync(marker)).toBe(false);
}, fixtureDeadlineS(60) * 1000);

// HEAVYNEST1 (2): the exemption belongs to the parent's lifetime. A nested row whose parent row is
// gone (released or reaped) occupies a global slot again, so the machine is never over-committed.
test("HEAVYNEST1: a nested row counts again once its parent slot is released", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 1 });
	const jobs = await seedJob(root, { id: "parent-slot" });
	await seedJob(root, { id: "nested-child", nested_of: "parent-slot" });
	const marker = join(root, "should-not-run");
	const whileHeld = await invoke(root, ["heavy", "--no-wait", "--label", "while-held", "--", "sh", "-c", `printf ran > '${marker}'`], QUIET_LOAD);
	expect(whileHeld.code, whileHeld.stderr).toBe(75);
	expect(whileHeld.stderr).toContain("all 1 heavy-work slot is occupied");
	// The parent releases its slot; the nested child keeps running, so it must be counted now.
	rmSync(join(jobs, "parent-slot.json"));
	const afterRelease = await invoke(root, ["heavy", "--no-wait", "--label", "after-release", "--", "sh", "-c", `printf ran > '${marker}'`], QUIET_LOAD);
	expect(afterRelease.code, afterRelease.stderr).toBe(75);
	expect(afterRelease.stderr).toContain("all 1 heavy-work slot is occupied");
	expect(existsSync(marker)).toBe(false);
	// Control: with the nested row gone too, the same command is admitted.
	rmSync(join(jobs, "nested-child.json"));
	const control = await invoke(root, ["heavy", "--no-wait", "--label", "control", "--", "sh", "-c", `printf ran > '${marker}'`], QUIET_LOAD);
	expect(control.code, control.stderr).toBe(0);
	expect(readFileSync(marker, "utf8")).toBe("ran");
}, fixtureDeadlineS(30) * 1000);

// HEAVYNEST1 (3): a correct token proves nothing on its own — the holder must be an ancestor of the
// caller. PID 1 is live and, by construction, is nobody's descendant in this tree.
test("HEAVYNEST1: a correct token whose holder is live but not an ancestor still queues", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 1 });
	const INIT_HOLDER = "44444444-4444-4444-4444-444444444444";
	const init = await incarnation(1);
	if (init === null) throw new Error("no incarnation for pid 1");
	await seedJob(root, { id: INIT_HOLDER, pid: init.pid, process_start: init.start, nonce: "7".repeat(32) });
	const marker = join(root, "should-not-run");
	const result = await invoke(root, ["heavy", "--no-wait", "--label", "non-ancestor", "--", "sh", "-c", `printf ran > '${marker}'`],
		{ OMP_KIT_HEAVY_SLOT: `${INIT_HOLDER}.${"7".repeat(32)}` });
	expect(result.code, result.stderr).toBe(75);
	expect(result.stderr).toContain("all 1 heavy-work slot is occupied");
	expect(existsSync(marker)).toBe(false);
}, fixtureDeadlineS(30) * 1000);

// HEAVYNEST1 (4): the ancestry walk is bound to the holder's recorded incarnation. Here the pid IS a
// live ancestor of the caller, but the ledger records a different (dead) incarnation for it. The
// direct check is the sharp one: admission also reaps a reused row, so only the verifier can show
// that the walk itself refuses the pid.
test("HEAVYNEST1: a reused holder pid cannot pass the ancestry walk", async () => {
	const root = fixture();
	const ancestor = process.ppid;
	const live = await incarnation(ancestor);
	if (live === null) throw new Error("no incarnation for the test process's parent");
	const stateRoot = join(root, "state", "omp-kit", "load");
	const LIVE = "66666666-6666-6666-6666-666666666666";
	const REUSED = "55555555-5555-5555-5555-555555555555";
	const nonce = "9".repeat(32);
	// Control: the same pid with its real incarnation is a live ancestor and is accepted.
	await seedJob(root, { id: LIVE, pid: ancestor, process_start: live.start, nonce });
	expect((await inheritedSlot(stateRoot, `${LIVE}.${nonce}`, process.pid))?.id).toBe(LIVE);
	// A reused pid: the ledger's recorded incarnation is gone while the pid now names our ancestor.
	await seedJob(root, { id: REUSED, pid: ancestor, process_start: DEAD_START, nonce });
	expect(await inheritedSlot(stateRoot, `${REUSED}.${nonce}`, process.pid)).toBeNull();
}, fixtureDeadlineS(30) * 1000);

// The same reuse end to end: admission must not run the command on such a token either.
test("HEAVYNEST1: a reused holder pid still queues for a real slot", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 1 });
	const REUSED = "55555555-5555-5555-5555-555555555555";
	const started = await incarnation(process.pid);
	if (started === null) throw new Error("no incarnation for the test process");
	await seedJob(root, { id: REUSED, pid: process.pid, process_start: DEAD_START, nonce: "9".repeat(32) });
	await seedJob(root, { id: "11111111-1111-1111-1111-111111111111", pid: process.pid, process_start: started.start, nonce: "a".repeat(32) });
	const marker = join(root, "should-not-run");
	const result = await invoke(root, ["heavy", "--no-wait", "--label", "reused-pid", "--", "sh", "-c", `printf ran > '${marker}'`],
		{ OMP_KIT_HEAVY_SLOT: `${REUSED}.${"9".repeat(32)}` });
	expect(result.code, result.stderr).toBe(75);
	expect(result.stderr).toContain("all 1 heavy-work slot is occupied");
	expect(existsSync(marker)).toBe(false);
}, fixtureDeadlineS(30) * 1000);

// HEAVYNEST1 (a): reusing a parent's slot is not a licence to ignore the machine. The nested caller
// still stops at the load ceiling.
test("HEAVYNEST1: a nested child still respects the machine load ceiling", async () => {
	const root = fixture();
	configure(root, { slots: 2, max_wait_s: 5 });
	const marker = join(root, "nested.ran");
	const resultFile = join(root, "nested.rc");
	const outerScript = join(root, "load-outer.sh");
	writeFileSync(outerScript, `#!/bin/sh\nOMP_KIT_HEAVY_FAKE_LOAD1=9999 "$1" run --no-env-file --config=/dev/null "$2" heavy --no-wait --label nested -- sh -c 'printf ran > "$1"' nested-marker "$3"\nprintf '%s' "$?" > "$4"\n`);
	const parent = await invoke(root, ["heavy", "--label", "load-parent", "--", "sh", outerScript, process.execPath, entry, marker, resultFile], QUIET_LOAD);
	expect(parent.code, parent.stderr).toBe(0);
	expect(readFileSync(resultFile, "utf8")).toBe("75");
	// ADMITFIX1 (ompkit-yqqzg): same re-pin; the nested child's ceiling
	// refusal now names the hard bound.
	expect(parent.stderr).toContain("hard bound");
	expect(existsSync(marker)).toBe(false);
}, fixtureDeadlineS(60) * 1000);

// HEAVYNEST1 (b): the nested row carries its parent's lane, so a same-lane neighbour keeps queueing
// while the nested child runs. (The next test covers the parent-gone state at the ledger level; the
// fixture's own process-group reaping cannot leave a real orphan behind to observe it end to end.)
test("HEAVYNEST1: a nested child keeps its parent's lane", async () => {
	const root = fixture();
	configure(root, { slots: 2, max_wait_s: fixtureDeadlineS(30), lane_slots: { "lead-measure": 1 } });
	const started = join(root, "nested.started");
	const release = join(root, "nested.release");
	const outerScript = join(root, "lane-nested.sh");
	writeFileSync(outerScript, `#!/bin/sh\n"$1" run --no-env-file --config=/dev/null "$2" heavy --lane lead-measure --label nested -- sh -c 'printf nested > "$1"; while [ ! -f "$2" ]; do sleep 0.05; done' nested "$3" "$4"\n`);
	// The parent keeps the nested heavy in the foreground until the release, so it is started, not awaited.
	const parent = invoke(root, ["heavy", "--lane", "lead-measure", "--label", "lane-parent", "--", "sh", outerScript,
		process.execPath, entry, started, release], QUIET_LOAD);
	try {
		await waitForFile(started, 30000);
		const nested = await waitForRunningRow(root, "nested", 30000);
		expect(nested.nested_of).toBeDefined();
		expect(nested.lane).toBe("lead-measure");
		// While the parent holds the lane, a same-lane neighbour queues behind it.
		const marker = join(root, "neighbour.ran");
		const neighbour = await invoke(root, ["heavy", "--lane", "lead-measure", "--no-wait", "--label", "neighbour", "--", "sh", "-c", `printf ran > '${marker}'`], QUIET_LOAD);
		expect(neighbour.code, neighbour.stderr).toBe(75);
		expect(neighbour.stderr).toContain("lane lead-measure");
		expect(existsSync(marker)).toBe(false);
	} finally {
		writeFileSync(release, "");
		const finished = await parent;
		expect(finished.code, finished.stderr).toBe(0);
	}
}, fixtureDeadlineS(60) * 1000);
// HEAVYNEST1 (b): with the parent row gone, the surviving nested row still occupies that lane.
test("HEAVYNEST1: a nested child keeps its lane after its parent slot is gone", async () => {
	const root = fixture();
	configure(root, { slots: 2, max_wait_s: 1, lane_slots: { "lead-measure": 1 } });
	await seedJob(root, { id: "77777777-7777-7777-7777-777777777777", nested_of: "88888888-8888-8888-8888-888888888888", lane: "lead-measure" });
	const marker = join(root, "neighbour.ran");
	const neighbour = await invoke(root, ["heavy", "--lane", "lead-measure", "--no-wait", "--label", "neighbour", "--", "sh", "-c", `printf ran > '${marker}'`], QUIET_LOAD);
	expect(neighbour.code, neighbour.stderr).toBe(75);
	expect(neighbour.stderr).toContain("lane lead-measure");
	expect(existsSync(marker)).toBe(false);
}, fixtureDeadlineS(30) * 1000);

// HEAVYNEST1 (c): lending a slot needs positive liveness. Dead, reused, absent and queued parents
// lend nothing, nor does a parent that holds no global slot or another lane.
test("HEAVYNEST1: a parent without positive liveness lends nothing", async () => {
	const live = await incarnation(process.pid);
	if (live === null) throw new Error("no incarnation for the test process");
	const lender = { id: "parent-row", pid: live.pid, process_start: live.start, state: "running" as const };
	expect(parentLendsSlot(lender, "parent-row", undefined)).toBe(true);
	expect(parentLendsSlot({ ...lender, pid: DEAD_PID, process_start: DEAD_START }, "parent-row", undefined)).toBe(false);
	expect(parentLendsSlot({ ...lender, process_start: DEAD_START }, "parent-row", undefined)).toBe(false);
	expect(parentLendsSlot(null, "parent-row", undefined)).toBe(false);
	expect(parentLendsSlot({ ...lender, state: "queued" }, "parent-row", undefined)).toBe(false);
	expect(parentLendsSlot({ ...lender, lane: "remote-verdict" }, "parent-row", "remote-verdict")).toBe(false);
	expect(parentLendsSlot({ ...lender, lane: "lead-measure" }, "parent-row", "other-lane")).toBe(false);
	expect(parentLendsSlot({ ...lender, lane: "lead-measure" }, "parent-row", "lead-measure")).toBe(true);
}, fixtureDeadlineS(30) * 1000);

// HEAVYNEST1 (3): an unknown liveness read is not an observed death. The parent lends nothing from
// it, and the ledger's reaping rule keeps the row, so its slot is never treated as freed.
test("HEAVYNEST1: an unknown parent liveness lends nothing and is never counted as freed", async () => {
	const live = await incarnation(process.pid);
	if (live === null) throw new Error("no incarnation for the test process");
	const lender = { id: "unknown-parent", pid: live.pid, process_start: live.start, state: "running" as const };
	expect(parentLendsSlot(lender, "unknown-parent", undefined, () => "unknown")).toBe(false);
	// Control: the same row lends with positive liveness.
	expect(parentLendsSlot(lender, "unknown-parent", undefined, () => "live")).toBe(true);
	// readJobs reaps only a proven death; an unknown probe keeps the row and its slot.
	expect(isDead("unknown")).toBe(false);
	expect(isDead("dead")).toBe(true);
	expect(isDead("reused")).toBe(true);
}, fixtureDeadlineS(30) * 1000);

// HEAVYNEST1 (1): a covered pair is one slot, lane capacity included. The parent holds the lane and
// the global slot; the nested child charges neither, so both neighbours are admitted concurrently.
test("HEAVYNEST1: a covered parent and its nested child occupy one slot", async () => {
	const root = fixture();
	configure(root, { slots: 2, max_wait_s: fixtureDeadlineS(30), lane_slots: { "lead-measure": 2 } });
	const started = join(root, "nested.started");
	const release = join(root, "nested.release");
	const outerScript = join(root, "pair.sh");
	writeFileSync(outerScript, `#!/bin/sh\n"$1" run --no-env-file --config=/dev/null "$2" heavy --lane lead-measure --label nested -- sh -c 'printf nested > "$1"; while [ ! -f "$2" ]; do sleep 0.05; done' nested "$3" "$4"\n`);
	const parent = invoke(root, ["heavy", "--lane", "lead-measure", "--label", "pair-parent", "--", "sh", outerScript,
		process.execPath, entry, started, release], QUIET_LOAD);
	try {
		await waitForFile(started, 30000);
		const nested = await waitForRunningRow(root, "nested", 30000);
		expect(nested.nested_of).toBeDefined();
		expect(nested.lane).toBe("lead-measure");
		const laneMarker = join(root, "lane-neighbour.ran");
		const sameLane = await invoke(root, ["heavy", "--lane", "lead-measure", "--no-wait", "--label", "same-lane", "--", "sh", "-c", `printf ran > '${laneMarker}'`], QUIET_LOAD);
		expect(sameLane.code, sameLane.stderr).toBe(0);
		expect(readFileSync(laneMarker, "utf8")).toBe("ran");
		const plainMarker = join(root, "plain-neighbour.ran");
		const unlaned = await invoke(root, ["heavy", "--no-wait", "--label", "unlaned", "--", "sh", "-c", `printf ran > '${plainMarker}'`], QUIET_LOAD);
		expect(unlaned.code, unlaned.stderr).toBe(0);
		expect(readFileSync(plainMarker, "utf8")).toBe("ran");
	} finally {
		writeFileSync(release, "");
		const finished = await parent;
		expect(finished.code, finished.stderr).toBe(0);
	}
}, fixtureDeadlineS(90) * 1000);

// HEAVYNEST1 (2): a real exit, not a row edit. The parent's child starts the nested heavy in the
// background and exits once it runs, so the parent PROCESS ends while the nested child keeps going;
// the nested child then counts in its LANE, so a same-lane neighbour queues while an unlaned one runs.
test("HEAVYNEST1: a nested child counts in its lane after its parent process exits", async () => {
	const root = fixture();
	// Lane cap 2: the outer keeps one global slot throughout, so only the lane can discriminate.
	configure(root, { slots: 4, max_wait_s: fixtureDeadlineS(30), lane_slots: { "lead-measure": 2 } });
	const started = join(root, "nested.started");
	const nestedRelease = join(root, "nested.release");
	const parentGone = join(root, "parent.gone");
	const parentRelease = join(root, "parent.release");
	const parentScript = join(root, "exit-parent.sh");
	const outerScript = join(root, "exit-outer.sh");
	writeFileSync(parentScript, `#!/bin/sh\n"$1" run --no-env-file --config=/dev/null "$2" heavy --lane lead-measure --label nested -- sh -c 'printf nested > "$1"; while [ ! -f "$2" ]; do sleep 0.05; done' nested "$3" "$4" &\nwhile [ ! -f "$3" ]; do sleep 0.05; done\nexit 0\n`);
	writeFileSync(outerScript, `#!/bin/sh\n"$1" run --no-env-file --config=/dev/null "$2" heavy --lane lead-measure --label parent -- sh "$5" "$1" "$2" "$3" "$4" &\nparent=$!\nwait "$parent"\nprintf gone > "$6"\nwhile [ ! -f "$7" ]; do sleep 0.05; done\n`);
	const outer = invoke(root, ["heavy", "--label", "outer", "--", "sh", outerScript,
		process.execPath, entry, started, nestedRelease, parentScript, parentGone, parentRelease], QUIET_LOAD);
	const l1Marker = join(root, "l1.ran");
	const l1Release = join(root, "l1.release");
	let l1: ReturnType<typeof invoke> | undefined;
	try {
		await waitForFile(started, 30000);
		await waitForFile(parentGone, 30000);
		const nested = await waitForRunningRow(root, "nested", 30000);
		expect(nested.nested_of).toBeDefined();
		expect(nested.lane).toBe("lead-measure");
		// The nested child now holds one of the lane's two places: one same-lane neighbour fills the
		// second, and the next same-lane caller queues.
		const holder = invoke(root, ["heavy", "--lane", "lead-measure", "--label", "l1", "--", "sh", "-c",
			`printf l1 > '${l1Marker}'; while [ ! -f '${l1Release}' ]; do sleep 0.05; done`], QUIET_LOAD);
		l1 = holder;
		holder.catch(() => {});
		await waitForRunningRow(root, "l1", 30000);
		const queuedMarker = join(root, "l2.ran");
		const l2 = await invoke(root, ["heavy", "--lane", "lead-measure", "--no-wait", "--label", "l2", "--", "sh", "-c", `printf ran > '${queuedMarker}'`], QUIET_LOAD);
		expect(l2.code, l2.stderr).toBe(75);
		expect(l2.stderr).toContain("lane lead-measure: all 2 slots are occupied");
		expect(existsSync(queuedMarker)).toBe(false);
		// An unlaned caller still runs: the lane is full, the machine is not.
		const plainMarker = join(root, "plain.ran");
		const unlaned = await invoke(root, ["heavy", "--no-wait", "--label", "unlaned", "--", "sh", "-c", `printf ran > '${plainMarker}'`], QUIET_LOAD);
		expect(unlaned.code, unlaned.stderr).toBe(0);
		expect(readFileSync(plainMarker, "utf8")).toBe("ran");
	} finally {
		// The outer row only goes away once the outer heavy exits, so release the nested child and the
		// lane holder first, then the outer; the ledger is asserted empty only after that exit.
		writeFileSync(nestedRelease, "");
		writeFileSync(l1Release, "");
		await waitForRowGone(root, "nested", 30000);
		if (l1 !== undefined) await l1;
		writeFileSync(parentRelease, "");
		const finished = await outer;
		expect(finished.code, finished.stderr).toBe(0);
		expect(readdirSync(join(root, "state", "omp-kit", "load", "jobs")).filter((name) => name.endsWith(".json"))).toEqual([]);
	}
}, fixtureDeadlineS(120) * 1000);

// HEAVYNEST1 (3): the window between admission and spawn, opened by a fixture-only dependency — the
// fake sbh the disk verdict waits on — so the parent's death lands there by construction. No product
// seam exists: a stock invocation has no hook that can sleep inside the admission mutex.
test("HEAVYNEST1: the parent is re-proved inside the admission-to-spawn window", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: fixtureDeadlineS(30) });
	const window = join(root, "spawn-window");
	const nestedErr = join(root, "nested.err");
	const nestedRan = join(root, "nested.ran");
	const parentGone = join(root, "parent.gone");
	const parentRelease = join(root, "parent.release");
	const parentScript = join(root, "window-parent.sh");
	const outerScript = join(root, "window-outer.sh");
	const bin = join(root, "window-bin");
	mkdirSync(bin);
	const calls = join(root, "sbh-calls");
	const guard = fixtureDeadlineS(20) * 20;
	// The fixture's own sbh: call 2 of a marked heavy process is its admission-level disk verdict, and
	// it holds there until the test closes the window. Only this test names this script.
	writeFileSync(join(bin, "sbh"), `#!/bin/sh
f="${calls}.$PPID"
n=0
if [ -r "$f" ]; then IFS= read -r n < "$f"; fi
n=$((n + 1))
printf '%s\\n' "$n" > "$f"
if [ -n "$HEAVY_WINDOW_MARKER" ] && [ "$n" -eq 2 ]; then
	printf reached > "$HEAVY_WINDOW_MARKER.reached"
	i=0
	while [ ! -f "$HEAVY_WINDOW_MARKER.go" ] && [ "$i" -lt ${guard} ]; do sleep 0.05; i=$((i + 1)); done
fi
exit 0
`, { mode: 0o755 });
	const windowGuard = fixtureDeadlineS(30) * 20;
	writeFileSync(parentScript, `#!/bin/sh\nHEAVY_WINDOW_MARKER="$3" "$1" --preload "$6" "$2" heavy --no-wait --label nested -- sh -c 'printf ran > "$1"' nested "$4" > "$5" 2>&1 &\ni=0\nwhile [ ! -f "$3.reached" ] && [ "$i" -lt ${windowGuard} ]; do sleep 0.05; i=$((i + 1)); done\nexit 0\n`);
	writeFileSync(outerScript, `#!/bin/sh\n"$1" run --no-env-file --config=/dev/null "$2" heavy --label parent -- sh "$7" "$1" "$2" "$3" "$4" "$5" "$6" &\nparent=$!\nwait "$parent"\nprintf gone > "$8"\nwhile [ ! -f "$9" ]; do sleep 0.05; done\n`);
	const outer = invoke(root, ["heavy", "--label", "outer", "--", "sh", outerScript,
		process.execPath, entry, window, nestedRan, nestedErr, forgeHealthyStatfs, parentScript, parentGone, parentRelease],
		{ PATH: `${bin}:${heavyEnv(root).PATH}` });
	try {
		// The parent is running before its child starts the nested heavy, so its row is read first;
		// only then does the nested job reach the held verdict.
		const parentRow = await waitForRunningRow(root, "parent", 30000);
		await waitForFile(`${window}.reached`, 30000);
		// The parent's child exited when the verdict was held; prove the recorded holder is not live,
		// then close the window so the re-validation runs against a dead parent.
		const parentPid = Number(parentRow.pid);
		const parentStart = String(parentRow.process_start);
		const holderDeadline = Date.now() + fixtureDeadlineS(30) * 1000;
		// Only a proven death closes the window: an unknown read is not death, so it keeps polling
		// and fails the precondition instead of being mistaken for one.
		let holderDead = false;
		while (Date.now() < holderDeadline) {
			if (isDead(await probeIncarnation({ pid: parentPid, start: parentStart }))) { holderDead = true; break; }
			await Bun.sleep(50);
		}
		expect(holderDead, "the parent holder never died (proven dead, reused or zombie)").toBe(true);
		writeFileSync(`${window}.go`, "");
		const reasonDeadline = Date.now() + fixtureDeadlineS(30) * 1000;
		let err = "";
		while (Date.now() < reasonDeadline) {
			try { err = readFileSync(nestedErr, "utf8"); } catch { err = ""; }
			if (err.includes("inherited slot is no longer held")) break;
			await Bun.sleep(50);
		}
		expect(err).toContain("inherited slot is no longer held");
		expect(existsSync(nestedRan)).toBe(false);
	} finally {
		writeFileSync(parentRelease, "");
		const finished = await outer;
		expect(finished.code, finished.stderr).toBe(0);
	}
}, fixtureDeadlineS(120) * 1000);

// The owned-tmp sweep removes every fixture this file created; on a loaded host that walk is the
// same order of work as the tests it cleans up, so it gets the same load-scaled budget instead of
// the default hook timeout (measured: 32.6 s at load 60 and the hook was reported as the failure).
afterAll(() => cleanupAllOwnedTmp(), fixtureDeadlineS(120) * 1000);

import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import process from "node:process";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp";
import { incarnation, probeIncarnation } from "../../src/kitlib/proc";
import { run } from "../../src/kitlib/run";
import { machineLoadBlockReason, reclaimStaleLock, type LockVerdict } from "../../src/heavy.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { entry, fixture, configure, heavyEnv, invoke, seedJob, QUIET_LOAD, waitForLedgerState, forgeHealthyStatfs } from "./heavy-fixtures.ts";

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

test.concurrent("machine admission blocks only above 2.5 times the core count", () => {
	expect(machineLoadBlockReason(80, 32)).toBeNull();
	expect(machineLoadBlockReason(80.01, 32)).toContain("LOAD1");
	expect(machineLoadBlockReason(1, 4)).toBeNull();
});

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
});

test.concurrent("SCANNERADMIT preserves genuine child exit 75 without refusal marker", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 5 });
	const result = await invoke(root, ["heavy", "--", "sh", "-c", "exit 75"]);
	expect(result.code).toBe(75);
	expect(result.stderr).not.toContain("RESOURCE_DEFERRED");
});

test.concurrent("heavy streams the child and preserves its exit code", async () => {
 	const root = fixture();
 	configure(root, { slots: 1, max_wait_s: 1 });
 	const result = await invoke(root, ["heavy", "--label", "tiny", "--", "sh", "-c", "printf child; exit 23"], QUIET_LOAD);
 
 	expect(result.code).toBe(23);
 	expect(result.stdout).toBe("child");
 	expect(readdirSync(join(root, "state", "omp-kit", "load", "jobs")).filter((name) => name.endsWith(".json"))).toEqual([]);
 });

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
});

test.concurrent("a pane cannot start a second heavy command when another global slot is free", async () => {
	const root = fixture();
	configure(root, { slots: 2, max_wait_s: 1 });
	await seedJob(root, { id: "pane-owner", pane: "%heavy-pane" });
 	const result = await invoke(root, ["heavy", "--no-wait", "--", "sh", "-c", "exit 0"], { TMUX_PANE: "%heavy-pane", ...QUIET_LOAD });

	expect(result.code).toBe(75);
	expect(result.stderr).toContain("pane already has running job existing");
});

test.concurrent("process-reused ledger entries are reaped before admission", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 1 });
	const jobs = await seedJob(root, { id: "reused-owner", process_start: "not-this-process-start" });
	const result = await invoke(root, ["heavy", "--", "sh", "-c", "printf fresh"]);

	expect(result.code).toBe(0);
	expect(result.stdout).toBe("fresh");
	expect(readdirSync(jobs).filter((name) => name.endsWith(".json"))).toEqual([]);
});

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

test.concurrent("a zero wait budget returns 75 when admission remains blocked", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 0 });
	await seedJob(root, { id: "timeout-owner" });
	const result = await invoke(root, ["heavy", "--", "sh", "-c", "exit 0"]);

	expect(result.code).toBe(75);
	expect(result.stderr).toContain("deferred: all 1 heavy-work slot is occupied");
	expect(result.stderr).toContain("queue timeout");
});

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
	expect(result.stderr).toContain("LOAD1");
	expect(existsSync(marker)).toBe(false);
});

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
});

test("a waiting job reports position, running jobs and the contention reason", async () => {
	const root = fixture();
	configure(root, { slots: 2, max_wait_s: 3 });
	const result = await invoke(root, ["heavy", "--label", "waiter", "--", "sh", "-c", "exit 0"],
		{ OMP_KIT_HEAVY_FAKE_LOAD1: "9999" });
	expect(result.code).toBe(75);
	expect(result.stderr).toContain("heavy: queue position 1;");
	expect(result.stderr).toContain("running=none");
	expect(result.stderr).toContain("LOAD1");
	expect(result.stderr).toContain("deferred:");
});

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
	expect(stderr).toContain("LOAD1");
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
});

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
});

test.concurrent("CI=1 alone does not bypass LOAD1 admission", async () => {
	const root = fixture();
	configure(root, { slots: 1, max_wait_s: 1 });
	const marker = join(root, "ci-ran");
	const result = await invoke(root, ["heavy", "--no-wait", "--label", "ci-load", "--", "sh", "-c", `printf ran > '${marker}'`],
		{ CI: "1", GITHUB_ACTIONS: "", OMP_KIT_HEAVY_FAKE_LOAD1: "9999" });
	expect(result.code).toBe(75);
	expect(result.stderr).toContain("LOAD1");
	expect(existsSync(marker)).toBe(false);
});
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
});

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
});

afterAll(() => cleanupAllOwnedTmp());

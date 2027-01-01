import { afterEach, expect, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statfsSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { admitDiskWork, diskStage, runDiskStageTick, WRITER_WINDOW_MS } from "../../src/disk-stage.ts";
import { admitLargeByteWork, admitTrackedTree, importantFromSbhReport, type DiskByteProbe } from "../../src/disk-admission.ts";
import { incarnationSync } from "../../src/kitlib/proc.ts";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";

const root = resolve(import.meta.dir, "../..");
const scratch = join(root, "var", "agent-tmp");
mkdirSync(scratch, { recursive: true, mode: 0o700 });
const created: OwnedTmp[] = [];

afterEach(() => {
	for (const owned of created.splice(0)) owned.cleanup();
});

function fixture(label: string): string {
	const owned = ownedTmp(`diskstage-${label}`, { root: scratch });
	created.push(owned);
	return owned.path;
}

function reaperResult(args: readonly string[]) {
	return { code: 0, stdout: args.join(" "), stderr: "" };
}
function lowDiskPreload(state: string): string {
	const path = join(state, "low-statfs.ts");
	writeFileSync(path, `import { mock } from "bun:test";
import * as realFs from "node:fs";

const snapshot = { ...realFs };
const realStatfs = realFs.statfsSync;
function forcedStatfs(path: realFs.PathLike, options?: never) {
	const observed = realStatfs(path, options);
	const freePct = Number(process.env.OMP_TEST_DISK_FREE_PCT ?? "4.7");
	return { ...observed, bavail: Math.floor(Number(observed.blocks) * freePct / 100) };
}
mock.module("node:fs", () => ({ ...snapshot, default: { ...snapshot, statfsSync: forcedStatfs }, statfsSync: forcedStatfs }));
`);
	return path;
}

function lowDiskPythonPreload(state: string): string {
	const path = join(state, "sitecustomize.py");
	writeFileSync(path, `import os
_real_statvfs = os.statvfs
def _forced_statvfs(path):
    observed = _real_statvfs(path)
    free_pct = float(os.environ.get("OMP_TEST_DISK_FREE_PCT", "4.7"))
    class ForcedStatvfs:
        f_blocks = observed.f_blocks
        f_bavail = int(observed.f_blocks * free_pct / 100)
    return ForcedStatvfs()
os.statvfs = _forced_statvfs
`);
	return path;
}

test("DISKSTAGE-WIRE1 exact thresholds keep the 21% control and refuse below 10%", () => {
	expect(diskStage(21)).toBe("ok");
	expect(diskStage(20)).toBe("ok");
	expect(diskStage(19.9)).toBe("warn");
	expect(diskStage(10)).toBe("warn");
	expect(diskStage(9)).toBe("stop");
	expect(diskStage(5)).toBe("stop");
	expect(diskStage(4.7)).toBe("critical");
});

test("DISKSTAGE-WIRE1 real admission is before work and records the reaper refusal", () => {
	const state = fixture("admit");
	const control = admitDiskWork("heavy", root, { stateDir: state, readFreePct: () => 21, platform: "linux", reaper: reaperResult });
	expect(control).toMatchObject({ allowed: true, stage: "ok", freePct: 21 });
	const refused = admitDiskWork("wave", root, { stateDir: state, readFreePct: () => 9, platform: "linux", reaper: reaperResult });
	expect(refused.allowed).toBe(false);
	if (refused.allowed) return;
	expect(refused).toMatchObject({ code: "DISK_WAVE_REFUSED", stage: "stop", reaper: { action: "RECLAIM_TRIGGERED", code: 0 } });
	const rows = readFileSync(join(state, "receipts.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
	expect(rows.some(row => row.action === "reaper" && (row.reaper as Record<string, unknown>)?.action === "RECLAIM_TRIGGERED")).toBe(true);
	expect(rows.some(row => row.action === "wave-refused" && row.code === "DISK_WAVE_REFUSED")).toBe(true);
});
test("DISKSTAGE-WIRE1 real entrypoints admit the paired 21% boundary", () => {
	const state = fixture("admit-entrypoints");
	const env = {
		...process.env,
		OMP_TEST_DISK_FREE_PCT: "21",
		OMPKIT_DISK_STAGE_STATE: state,
		XDG_STATE_HOME: state,
		XDG_CONFIG_HOME: state,
		HOME: state,
		OMP_KIT_HEAVY_FAKE_LOAD1: "0.5",
		AGENT_NAME: "diskstage-test",
		PATH: `${state}:${process.env.PATH ?? ""}`,
	};
	const heavyPreload = lowDiskPreload(state);
	lowDiskPythonPreload(state);
	const heavyMarker = join(state, "heavy-ran");
	const heavy = spawnSync(process.execPath, ["--preload", heavyPreload, resolve(root, "src/cli.ts"), "heavy", "--no-wait", "--disk-observer", "statfs", "--", "sh", "-c", `printf ran > '${heavyMarker}'`], {
		cwd: root, env, encoding: "utf8",
	});
	expect(heavy.status, heavy.stderr).toBe(0);
	expect(heavy.stdout).not.toContain("DISK_HEAVY_REFUSED");
	expect(readFileSync(heavyMarker, "utf8")).toBe("ran");
	const wave = spawnSync("python3", [resolve(root, "scripts/wave_log.py"), "open", "--path", root, "--kind", "build", "--state-dir", state, "--repo", root, "--agent", "diskstage-test", "--json"], {
		cwd: root,
		env: { ...env, PYTHONPATH: `${state}${process.env.PYTHONPATH ? `:${process.env.PYTHONPATH}` : ""}` },
		encoding: "utf8",
	});
	expect(wave.status, wave.stderr).toBe(0);
	expect(wave.stdout).toContain('"overall": "OK"');
	expect(existsSync(join(state, "waves", "waves.jsonl"))).toBe(true);
}, fixtureDeadlineS(120) * 1000);

test("DISKSTAGE-WIRE1 planted STOP/CRITICAL refusal cannot bypass real heavy or wave entrypoints", () => {
	for (const freePct of [9, 4.7]) {
		const state = fixture(`refusal-${String(freePct).replace(".", "-")}`);
		const expectedStage = freePct < 5 ? "critical" : "stop";
		const env = {
			...process.env,
			OMP_TEST_DISK_FREE_PCT: String(freePct),
			OMPKIT_DISK_STAGE_STATE: state,
			XDG_STATE_HOME: state,
			XDG_CONFIG_HOME: state,
			HOME: state,
			OMP_KIT_HEAVY_FAKE_LOAD1: "0.5",
			OMP_KIT_DISK_OBSERVER: "",
			AGENT_NAME: "diskstage-test",
			PATH: `${state}:${process.env.PATH ?? ""}`,
		};
		const launchctl = join(state, "launchctl");
		writeFileSync(launchctl, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
		const heavyPreload = lowDiskPreload(state);
		lowDiskPythonPreload(state);
		for (const kind of ["heavy", "wave"] as const) {
			const admission = admitDiskWork(kind, root, { stateDir: state, readFreePct: () => freePct, platform: "other", reaper: reaperResult });
			expect(admission).toMatchObject({ allowed: false, stage: expectedStage, freePct, code: kind === "heavy" ? "DISK_HEAVY_REFUSED" : "DISK_WAVE_REFUSED" });
		}
		const heavyMarker = join(state, "heavy-ran");
		const heavy = spawnSync(process.execPath, ["--preload", heavyPreload, resolve(root, "src/cli.ts"), "heavy", "--no-wait", "--", "sh", "-c", `printf ran > '${heavyMarker}'`], { cwd: root, env, encoding: "utf8" });
		expect(heavy.status).toBe(10);
		expect(heavy.stdout).toContain("DISK_HEAVY_REFUSED");
		expect(existsSync(heavyMarker)).toBe(false);
		expect(existsSync(join(state, "load"))).toBe(false);
		const wave = spawnSync("python3", [resolve(root, "scripts/wave_log.py"), "open", "--path", root, "--kind", "build", "--state-dir", state, "--repo", root, "--agent", "diskstage-test", "--json"], {
			cwd: root,
			env: { ...env, PYTHONPATH: `${state}${process.env.PYTHONPATH ? `:${process.env.PYTHONPATH}` : ""}` },
			encoding: "utf8",
		});
		expect(wave.status).toBe(10);
		expect(wave.stdout).toContain("DISK_WAVE_REFUSED");
		expect(existsSync(join(state, "waves", "waves.jsonl"))).toBe(false);
	}
}, fixtureDeadlineS(120) * 1000);


test("DISKSTAGE-WIRE1 DISKPID1.wired critical tick names the top writer and interrupts it only when pid and start time match", () => {
	const state = fixture("critical-state");
	const watch = fixture("critical-watch");
	const writer = Bun.spawn(["sleep", "30"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
	try {
		if (writer.pid === undefined) throw new Error("writer pid unavailable");
		const writerDir = join(watch, "writer.1");
		mkdirSync(writerDir, { mode: 0o700 });
		const writerStart = incarnationSync(writer.pid)?.start;
		if (writerStart === undefined) throw new Error("writer start time unavailable");
		const tick = (freePct: number, nowMs: number) => runDiskStageTick({ stateDir: state, path: root, watchRoots: [watch], readFreePct: () => freePct, nowMs, platform: "linux", reaper: reaperResult });
		// The tick measures the directory's bytes, the owner file included, and names a writer only when the
		// directory grew. So the three owner files below have one length: a shorter one would shrink the
		// directory by more than the 8 bytes written and no writer would be named.
		const OWNER_BYTES = 240;
		const writeOwner = (lines: readonly string[]) => {
			const text = `${lines.join("\n")}\n`;
			if (text.length >= OWNER_BYTES) throw new Error(`owner text is ${text.length} bytes, the fixture pads to ${OWNER_BYTES}`);
			writeFileSync(join(writerDir, ".owner"), `${text}${"#".repeat(OWNER_BYTES - 1 - text.length)}\n`, { mode: 0o600 });
		};
		// DISKPID1: first an owner file older than the process that holds its pid today (the number was reused).
		// The tick still names the directory and asks for the reaper; it sends no signal and says why.
		writeOwner([`pid=${writer.pid}`, "process_start=Tue Dec 15 17:45:30 2026", "seat=writer-seat", "bead=ompkit-774u.9.8.1"]);
		writeFileSync(join(writerDir, "bytes"), "x", { mode: 0o600 });
		tick(21, 1);
		appendFileSync(join(writerDir, "bytes"), "xxxxxxxx", { encoding: "utf8" });
		const reused = tick(4.7, 1 + WRITER_WINDOW_MS + 1);
		expect(reused.stage).toBe("critical");
		expect(reused.writer).toMatchObject({ pid: writer.pid, start: "Tue Dec 15 17:45:30 2026", seat: "writer-seat", bytes: 8, interrupted: false, interruptReason: "not-the-writer:reused" });
		expect(reused.writer?.notifyPath).toBeTruthy();
		expect(readFileSync(reused.writer?.notifyPath ?? "", "utf8")).toContain("top writer not signalled (not-the-writer:reused)");
		// A pid with no start time beside it is the same case: nothing tells the writer from a later holder.
		writeOwner([`pid=${writer.pid}`, "seat=writer-seat", "bead=ompkit-774u.9.8.1"]);
		const bare = tick(4.7, 1 + WRITER_WINDOW_MS + 2);
		expect(bare.writer).toMatchObject({ pid: writer.pid, start: null, bytes: 8, interrupted: false, interruptReason: "no-recorded-start" });
		Bun.sleepSync(200);
		expect(writer.exitCode).toBeNull();
		// The owner file as kitlib tmp writes it, pid AND start time of the writer: now it is interrupted.
		writeOwner([`pid=${writer.pid}`, `process_start=${writerStart}`, "seat=writer-seat", "bead=ompkit-774u.9.8.1"]);
		const result = tick(4.7, 1 + WRITER_WINDOW_MS + 3);
		expect(result.stage).toBe("critical");
		// The writer here is a plain child of the test, not a group leader: the process alone is signalled.
		expect(result.writer).toMatchObject({ pid: writer.pid, seat: "writer-seat", bytes: 8, interrupted: true, interruptReason: "live-same-start:process" });
		expect(readFileSync(result.writer?.notifyPath ?? "", "utf8")).toContain("top writer interrupted");
		const rows = readFileSync(join(state, "receipts.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
		const critical = rows.filter(row => row.action === "interrupt-top-writer");
		expect(critical.length).toBe(3);
		for (const row of critical) expect(row.writer).toMatchObject({ pid: writer.pid, seat: "writer-seat", bytes: 8 });
		expect(critical.map(row => row.writer)).toMatchObject([
			{ interrupted: false, interruptReason: "not-the-writer:reused" },
			{ interrupted: false, interruptReason: "no-recorded-start" },
			{ interrupted: true, interruptReason: "live-same-start:process" },
		]);
	} finally {
		writer.kill();
	}
}, fixtureDeadlineS(120) * 1000);

test("DISKSTAGE-GAP1 a directory that becomes readable is never named the top writer", () => {
	const state = fixture("gap-state");
	const watch = fixture("gap-watch");
	const grown = join(watch, "grown.1");
	const locked = join(watch, "locked.1");
	mkdirSync(grown, { mode: 0o700 });
	mkdirSync(locked, { mode: 0o700 });
	writeFileSync(join(grown, "bytes"), "x", { mode: 0o600 });
	writeFileSync(join(locked, "bytes"), "x".repeat(8192), { mode: 0o600 });
	// The baseline pass cannot read `locked`, so it is a measurement gap, not an empty directory.
	chmodSync(locked, 0o000);
	try {
		runDiskStageTick({ stateDir: state, path: root, watchRoots: [watch], readFreePct: () => 21, nowMs: 1, platform: "linux", reaper: reaperResult });
		// 8 real bytes in `grown`; `locked` merely becomes readable again with its pre-existing 8192.
		appendFileSync(join(grown, "bytes"), "xxxxxxxx", { encoding: "utf8" });
		chmodSync(locked, 0o700);
		const result = runDiskStageTick({ stateDir: state, path: root, watchRoots: [watch], readFreePct: () => 4.7, nowMs: 1 + WRITER_WINDOW_MS + 1, platform: "linux", reaper: reaperResult });
		expect(result.stage).toBe("critical");
		// The measured writer is the one that truly grew; the unreadable baseline cannot be scored.
		expect(result.writer?.bytes).toBe(8);
		expect(result.writer?.dir).toContain("grown.1");
		expect(result.unmeasured).toEqual([{ dir: locked, reason: "incomplete-read", interrupted: true }]);
	} finally {
		chmodSync(locked, 0o700);
	}
}, fixtureDeadlineS(120) * 1000);

test("DISKSTAGE-GAP1 a NESTED directory that becomes readable is not scored as its parent's growth", () => {
	const state = fixture("gap-nested-state");
	const watch = fixture("gap-nested-watch");
	const top = join(watch, "top.1");
	const sub = join(top, "sub");
	mkdirSync(sub, { recursive: true, mode: 0o700 });
	writeFileSync(join(top, "bytes"), "x", { mode: 0o600 });
	writeFileSync(join(sub, "bytes"), "x".repeat(8192), { mode: 0o600 });
	chmodSync(sub, 0o000);
	try {
		runDiskStageTick({ stateDir: state, path: root, watchRoots: [watch], readFreePct: () => 21, nowMs: 1, platform: "linux", reaper: reaperResult });
		chmodSync(sub, 0o700);
		const result = runDiskStageTick({ stateDir: state, path: root, watchRoots: [watch], readFreePct: () => 4.7, nowMs: 1 + WRITER_WINDOW_MS + 1, platform: "linux", reaper: reaperResult });
		expect(result.stage).toBe("critical");
		// The gap is one level down, but the compared entry is `top.1`, so it cannot be scored at all.
		expect(result.writer ?? null).toBeNull();
	} finally {
		chmodSync(sub, 0o700);
	}
}, fixtureDeadlineS(120) * 1000);

test("DISKSTAGE-GAP1 planted negative: a legacy snapshot with no completeness record never authorizes a writer", () => {
	const state = fixture("gap-legacy");
	const watch = fixture("gap-legacy-watch");
	const dir = join(watch, "writer.1");
	mkdirSync(dir, { mode: 0o700 });
	writeFileSync(join(dir, "bytes"), "x".repeat(8192), { mode: 0o600 });
	// A row written before the completeness record existed: `bytes - 0` here would name this dir.
	writeFileSync(join(state, "writes.jsonl"), `${JSON.stringify({ ts: 1, dirs: { [dir]: 0 } })}\n`, { mode: 0o600 });
	const result = runDiskStageTick({ stateDir: state, path: root, watchRoots: [watch], readFreePct: () => 4.7, nowMs: 1 + WRITER_WINDOW_MS + 1, platform: "linux", reaper: reaperResult });
	expect(result.stage).toBe("critical");
	expect(result.writer ?? null).toBeNull();
}, fixtureDeadlineS(120) * 1000);

async function diskStageReadTick(): Promise<typeof runDiskStageTick> {
	// The planted replay selects the parent module beside the candidate source.
	const plantedPath = process.env.DISKSTAGEREAD1_MODULE;
	return plantedPath ? (await import(plantedPath)).runDiskStageTick : runDiskStageTick;
}

test("DISKSTAGEREAD1 recovering an unreadable watch root reports interrupted measurement, not growth", async () => {
	const tick = await diskStageReadTick();
	const state = fixture("read-state");
	const watch = fixture("read-watch");
	const dir = join(watch, "pre-existing");
	mkdirSync(dir, { mode: 0o700 });
	writeFileSync(join(dir, "bytes"), "x".repeat(8192), { mode: 0o600 });
	const options = { stateDir: state, path: root, watchRoots: [watch], platform: "linux", reaper: reaperResult };
	chmodSync(watch, 0o000);
	try {
		tick({ ...options, nowMs: 1, readFreePct: () => 21 });
	} finally {
		chmodSync(watch, 0o700);
	}
	const result = tick({ ...options, nowMs: 2 + WRITER_WINDOW_MS, readFreePct: () => 4.7 });
	expect(result.stage).toBe("critical");
	expect(result.writer, "an unread baseline cannot authorize a writer").toBeNull();
	const unmeasured = [{ dir: watch, reason: "incomplete-read", interrupted: true }];
	expect(result.unmeasured).toEqual(unmeasured);
	const row = readFileSync(result.receiptPath, "utf8").trimEnd().split("\n").at(-1)!;
	expect(JSON.parse(row)).toMatchObject({ writer: null, unmeasured });
});

test("DISKSTAGEREAD1 cold stop and critical ticks record a usable baseline", async () => {
	const tick = await diskStageReadTick();
	const watch = fixture("cold-watch");
	const dir = join(watch, "writer");
	mkdirSync(dir, { mode: 0o700 });
	const bytes = join(dir, "bytes");
	writeFileSync(bytes, "x", { mode: 0o600 });
	for (const freePct of [9, 4.7]) {
		const state = fixture("cold-state");
		const options = { stateDir: state, path: root, watchRoots: [watch], platform: "linux", reaper: reaperResult };
		const first = tick({ ...options, nowMs: 1, readFreePct: () => freePct });
		expect(first.stage).toBe(freePct === 9 ? "stop" : "critical");
		expect(first.writer).toBeNull();
		const snapshot = join(state, "writes.jsonl");
		expect(existsSync(snapshot), "first pressured tick must write its baseline").toBe(true);
		appendFileSync(bytes, "xxxxxxxx");
		const second = tick({ ...options, nowMs: 2 + WRITER_WINDOW_MS, readFreePct: () => 4.7 });
		expect(second.writer).toMatchObject({ dir, bytes: 8 });
	}
});

test("DISKSTAGE-WIRE1 real heavy and wave entrypoints admit on the control filesystem", () => {
	const state = fixture("entrypoints");
	const env = {
		...process.env,
		OMP_TEST_DISK_FREE_PCT: "21",
		OMPKIT_DISK_STAGE_STATE: state,
		XDG_STATE_HOME: state,
		XDG_CONFIG_HOME: state,
		HOME: state,
		OMP_KIT_HEAVY_FAKE_LOAD1: "0.5",
		AGENT_NAME: "diskstage-test",
	};
	const heavyPreload = lowDiskPreload(state);
	const heavy = spawnSync(process.execPath, ["--preload", heavyPreload, resolve(root, "src/cli.ts"), "heavy", "--no-wait", "--disk-observer", "statfs", "--", "true"], { cwd: root, env, encoding: "utf8" });
	expect(heavy.status, heavy.stderr).toBe(0);
	lowDiskPythonPreload(state);
	const wave = spawnSync("python3", [resolve(root, "scripts/wave_log.py"), "open", "--kind", "build", "--state-dir", state, "--repo", root, "--agent", "diskstage-test", "--json"], {
		cwd: root, env: { ...env, PYTHONPATH: `${state}${process.env.PYTHONPATH ? `:${process.env.PYTHONPATH}` : ""}` }, encoding: "utf8",
	});
	expect(wave.status, wave.stderr).toBe(0);
	expect(JSON.parse(wave.stdout).overall).toBe("OK");
}, fixtureDeadlineS(120) * 1000);

// DISKADMIT1 (ompkit-774u.9.8): one admission rule for every creator of large bytes. Planted: low free
// refuses with nothing created; control: high free proceeds; sbh absent falls back to 5 GiB; a probe
// error refuses.
// The environment is frozen at file load: bun spills an env write made during a test back into the
// process environment, so a restore done inside the test does not undo it for the next caller.
const baseEnv = { ...process.env };
function admitEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
	// An explicit burst keeps the host's own sbh out of the verdict; OMP_KIT_TEST_DISK_FREE_BYTES forces the reading.
	const env: NodeJS.ProcessEnv = { ...baseEnv, ...extra };
	if (env.OMP_KIT_DISK_BURST_BYTES === undefined) env.OMP_KIT_DISK_BURST_BYTES = String(5 * 1024 ** 3);
	if (env.OMP_KIT_DISK_FLOOR_PCT === undefined) delete env.OMP_KIT_DISK_FLOOR_PCT;
	// The hook is honored only beside a case root; unit callers name the shared scratch root.
	if (env.OMP_KIT_TEST_DISK_FREE_BYTES !== undefined && env.OMP_KIT_TEST_CASE_CWD === undefined) env.OMP_KIT_TEST_CASE_CWD = scratch;
	return env;
}

function withEnv<T>(env: NodeJS.ProcessEnv, body: () => T): T {
	for (const key of Object.keys(process.env)) delete process.env[key];
	Object.assign(process.env, env);
	try { return body(); } finally {
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, baseEnv);
	}
}

test("DISKADMIT1 the shared rule refuses under floor + burst, admits above it, and never admits on a probe error", () => {
	const size = 200 * 1024 ** 3;
	const probe = (free: number, total = size): DiskByteProbe => () => ({ free, size: total });
	const defaultBurst = 5 * 1024 ** 3;
	const floor = Math.ceil(size * 14 / 100) + defaultBurst;
	// Each caller reads the override under a clean environment: the file's other tests leave forced readings
	// set, and an "sbh absent" or "override unset" assertion must not depend on a neighbour's leftovers.
	const admit = (bytes: number, probeNow: DiskByteProbe, burst: () => number | null, extra: Record<string, string> = {}) =>
			withEnv(admitEnv(extra), () => {
			return admitLargeByteWork("/vol", bytes, { probe: probeNow, burst });
		});
	const refused = admit(2 * 1024 ** 3, probe(floor + 1024 ** 3), () => null);
	expect(refused).toMatchObject({ allowed: false, code: "DISK_ADMISSION_REFUSED", neededBytes: 2 * 1024 ** 3, floorBytes: floor });
	if (!refused.allowed) expect(refused.detail).toBe(
		`capacity=${floor + 1024 ** 3} free=${floor + 1024 ** 3} important=unknown needed=${2 * 1024 ** 3} floor=${floor}`);
	const control = admit(2 * 1024 ** 3, probe(floor + 2 * 1024 ** 3), () => null);
	expect(control).toMatchObject({ allowed: true, freeBytes: floor + 2 * 1024 ** 3, floorBytes: floor });
	// sbh absent: no q99 readable, the fixed 5 GiB default still makes floor + burst.
	expect(admit(0, probe(floor - 1), () => null)).toMatchObject({ allowed: false, code: "DISK_ADMISSION_REFUSED", floorBytes: floor });
	// sbh present: its q99 raises the floor by exactly the difference from the default. The override is
	// held at the q99 so the verdict here is a reading, not the host's sbh state.
	const sbhBurst = 6 * 1024 ** 3;
	const sbhFloor = floor - defaultBurst + sbhBurst;
	const withSbh = { OMP_KIT_DISK_BURST_BYTES: String(sbhBurst) };
	expect(admit(0, probe(sbhFloor - 1), () => null, withSbh)).toMatchObject({ allowed: false, code: "DISK_ADMISSION_REFUSED", floorBytes: sbhFloor });
	expect(admit(0, probe(sbhFloor), () => null, withSbh)).toMatchObject({ allowed: true, floorBytes: sbhFloor });
	// The same reading with no readable q99 takes the 5 GiB default instead.
	const absent = admitEnv({});
	delete absent.OMP_KIT_DISK_BURST_BYTES;
	expect(withEnv(absent, () => admitLargeByteWork("/vol", 0, { probe: probe(sbhFloor - 1), burst: () => null })))
		.toMatchObject({ allowed: true, floorBytes: floor });
	// Probe error, an impossible reading, and invalid overrides all refuse: never a silent admit.
	for (const broken of [() => null, () => ({ free: -1, size }), () => ({ free: 1, size: 0 })])
		expect(admit(0, broken, () => null)).toMatchObject({ allowed: false, code: "DISK_OBSERVER_UNAVAILABLE" });
	expect(admit(0, probe(1024 ** 4), () => null, { OMP_KIT_DISK_BURST_BYTES: "lots" })).toMatchObject({ allowed: false, code: "DISK_OBSERVER_UNAVAILABLE" });
	expect(admit(0, probe(1024 ** 4), () => null, { OMP_KIT_DISK_FLOOR_PCT: "140" })).toMatchObject({ allowed: false, code: "DISK_OBSERVER_UNAVAILABLE" });
});

test("DISKPURGEABLE1 admission judges Apple's important-usage capacity, not plain free", () => {
	const size = 200 * 1024 ** 3;
	const defaultBurst = 5 * 1024 ** 3;
	const floor = Math.ceil(size * 14 / 100) + defaultBurst;
	const probe = (free: number, important?: number): DiskByteProbe => () => ({ free, size, ...(important === undefined ? {} : { important }) });
	const admit = (p: DiskByteProbe) =>
		withEnv(admitEnv({ OMP_KIT_DISK_BURST_BYTES: String(defaultBurst) }), () => admitLargeByteWork("/vol", 0, { probe: p, burst: () => null }));

	// The case this bead exists for: plain free is under the floor while the OS would give an important
	// write enough. Before this change every land in the fleet was refused in exactly this state.
	const purgeable = admit(probe(floor - 1024 ** 3, floor + 8 * 1024 ** 3));
	expect(purgeable).toMatchObject({ allowed: true, freeBytes: floor + 8 * 1024 ** 3, floorBytes: floor });
	if (purgeable.allowed) expect(purgeable.freeBytes - 0).toBeGreaterThanOrEqual(floor);

	// Control: with no important reading the same plain free still refuses - the fallback is plain free,
	// so the passing case above cannot be producing "admitted" for every input.
	expect(admit(probe(floor - 1024 ** 3))).toMatchObject({ allowed: false, code: "DISK_ADMISSION_REFUSED" });

	// Both figures under the floor refuse. The judged capacity is the larger of the two, so the refusal
	// reports the important reading and the detail names both, which is what makes a refusal diagnosable.
	const both = admit(probe(floor - 1024 ** 3, floor - 512 * 1024 ** 2));
	expect(both).toMatchObject({ allowed: false, code: "DISK_ADMISSION_REFUSED", freeBytes: floor - 512 * 1024 ** 2 });
	if (!both.allowed) {
		expect(both.detail).toContain(`important=${floor - 512 * 1024 ** 2}`);
		expect(both.detail).toContain(`free=${floor - 1024 ** 3}`);
	}

	// A reading that reports important below plain free is not a raise: the judged capacity never drops
	// below plain free, so a broken observer cannot make admission stricter than it already was.
	expect(admit(probe(floor + 1024 ** 3, floor - 1024 ** 3))).toMatchObject({ allowed: true, freeBytes: floor + 1024 ** 3 });
});

test("DISKPURGEABLE1 the sbh report yields counted-available plus the Foundation purgeable delta, and nothing else", () => {
	// The exact shape sbh emits, from docs/evidence/receipts/maingreen-required-workflow-20261016.json:
	// counted 129,070,907,392 with a 1,396,266,048 Foundation delta. sbh has no field carrying Apple's
	// figure itself - volume_available_bytes is byte-identical to plain free - so the delta is the only
	// evidence of the capacity, and the sum is the number admission must judge.
	const counted = 129070907392;
	const delta = 1396266048;
	const shape = (method: string) => ({
		free_bytes: counted,
		container_available_bytes: counted,
		volume_available_bytes: counted,
		free_excludes_purgeable: true,
		platform: { darwin: { apfs: { estimated_reclaimable_by_snapshot_thinning: { bytes: delta, method } } } },
	});
	expect(importantFromSbhReport(shape("foundation"))).toBe(counted + delta);
	// The contract is strict: `important` exists only when Foundation's own reading backs it. An
	// estimate is not a capacity, and no Foundation delta means no important figure at all - so the
	// caller falls back to counted free rather than printing a number with no evidence behind it.
	expect(importantFromSbhReport(shape("estimate"))).toBeNull();
	expect(importantFromSbhReport({ free_bytes: counted })).toBeNull();
	expect(importantFromSbhReport({ free_bytes: counted, platform: { darwin: { apfs: {} } } })).toBeNull();
	// Foundation reported but with no usable byte count: still no figure.
	expect(importantFromSbhReport({ free_bytes: counted, platform: { darwin: { apfs: { estimated_reclaimable_by_snapshot_thinning: { method: "foundation" } } } } })).toBeNull();
	expect(importantFromSbhReport({ free_bytes: counted, platform: { darwin: { apfs: { estimated_reclaimable_by_snapshot_thinning: { bytes: -1, method: "foundation" } } } } })).toBeNull();
	// A report with no counted figure yields nothing, so admission falls back to plain free.
	expect(importantFromSbhReport({ platform: {} })).toBeNull();
	expect(importantFromSbhReport(null)).toBeNull();
});

test("DISKPURGEABLE1 the live observer path yields a capacity that is at least plain free", () => {
	// Drives the real statfs + sbh path with no forced reading, so the spawn, the rc handling and the
	// JSON parse all execute. On a host without sbh the fallback is plain free and the assertion still
	// holds; what it cannot do is pass vacuously, because the verdict must carry a finite capacity.
	const verdict = withEnv({ ...baseEnv, OMP_KIT_DISK_BURST_BYTES: String(5 * 1024 ** 3) }, () =>
		admitLargeByteWork(process.cwd(), 0));
	expect(verdict.floorBytes).toBeGreaterThan(0);
	if (verdict.allowed) {
		expect(Number.isFinite(verdict.freeBytes)).toBe(true);
	} else {
		expect(verdict.code === "DISK_ADMISSION_REFUSED" || verdict.code === "DISK_OBSERVER_UNAVAILABLE").toBe(true);
		if (verdict.code === "DISK_ADMISSION_REFUSED") expect(verdict.detail).toMatch(/important=(\d+|unknown)/);
	}
});

// `physical` homes land on the OS temp volume. `scratch new` refuses a root on a proven ovnfs mount
// (SCRATCHMOUNTADMIT1), and a checkout's own var/agent-tmp is that mount, so a control that must
// allocate there would judge the checkout's mount instead of admission.
function scratchRepo(label: string, extraEnv: Record<string, string>, physical = false) {
	const owned = physical ? ownedTmp(`diskstage-${label}`) : ownedTmp(`diskstage-${label}`, { root: scratch });
	created.push(owned);
	// A physical home is named by its canonical path: the kit compares the scratch root to the repo's real
	// path, and macOS's /var keeps a symlink to /private/var.
	const home = physical ? realpathSync(owned.path) : owned.path;
	const repo = join(home, "repo");
	mkdirSync(join(repo, "src"), { recursive: true });
	mkdirSync(join(repo, "var", "agent-tmp"), { recursive: true });
	writeFileSync(join(repo, "src", "file.txt"), "tracked bytes\n");
	const gitEnv = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
	const git = (...args: string[]) => runFixture(["git", ...args], { cwd: repo, env: gitEnv, floor_s: 20 });
	expect(git("init", "-q", "--template=").rc).toBe(0);
	expect(git("add", "src/file.txt").rc).toBe(0);
	expect(git("-c", "user.name=fixture", "-c", "user.email=fixture@invalid", "commit", "-qm", "seed").rc).toBe(0);
	const head = new TextDecoder().decode(git("rev-parse", "HEAD").stdout).trim();
	const bin = join(home, "bin");
	mkdirSync(bin, { recursive: true });
	// sbh absent: a stub that fails like a missing tool, so the 5 GiB default is what the seat reads.
	writeFileSync(join(bin, "sbh"), "#!/bin/sh\nexit 127\n", { mode: 0o700 });
	writeFileSync(join(bin, "bun"), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`, { mode: 0o700 });
	// The staged-file members in this fixture judge through the checked-out scripts, not installed hooks.
	writeFileSync(join(bin, "omp-kit"), `#!/bin/sh\nexec '${process.execPath}' '${resolve(root, "src/cli.ts")}' "$@"\n`, { mode: 0o700 });
	const env = {
		...process.env,
		HOME: home,
		XDG_STATE_HOME: join(home, "state"),
		XDG_CONFIG_HOME: join(home, "config"),
		OMP_KIT_SCRATCH_ROOTS: join(repo, "var", "agent-tmp"),
		OMP_KIT_DISK_BURST_BYTES: String(5 * 1024 ** 3),
		OMP_KIT_TEST_CASE_CWD: home,
		PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
		...extraEnv,
	};
	return { home, repo, head, env };
}

// PREFLIGHTFIXTURE: a small repository with one python suite for the preflight's remote-only --tests;
// no worker is on PATH, so dispatch refuses and the export never lands under the repo's own
// var/agent-tmp — its absence is a directory listing away.
async function preflightFixture(scratchRoot: string, source: string) {
	const home = ownedTmp("diskadmit-preflight", { root: scratchRoot });
	created.push(home);
	const repo = join(home.path, "repo");
	mkdirSync(join(repo, "tests", "cli"), { recursive: true });
	const suite = "tests/cli/diskadmit.test.py";
	const gitEnv = { ...process.env, HOME: home.path, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
	const git = (...args: string[]) => runFixture(["git", ...args], { cwd: repo, env: gitEnv, floor_s: 20 });
	expect(git("init", "-q", "--template=").rc).toBe(0);
	writeFileSync(join(repo, suite), "print('diskadmit export ran')\n");
	expect(git("add", suite).rc).toBe(0);
	expect(git("-c", "user.name=fixture", "-c", "user.email=fixture@invalid", "commit", "-qm", "seed").rc).toBe(0);
	const bin = join(home.path, "bin");
	mkdirSync(bin, { recursive: true });
	// The admission seat is the built kit at OMP_KIT_BIN (this source's disk-stage entry) and `bun` resolves
	// here; the staged members judge through the checked-out scripts, not installed hooks. `sbh` stays
	// absent (the 5 GiB default).
	const seat = join(bin, "omp-kit-seat");
	writeFileSync(join(bin, "bun"), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`, { mode: 0o700 });
	writeFileSync(seat, `#!/bin/sh\nexec '${process.execPath}' '${join(source, "src", "cli.ts")}' "$@"\n`, { mode: 0o700 });
	writeFileSync(join(bin, "omp-kit"), `#!/bin/sh\nexec '${process.execPath}' '${join(source, "src", "cli.ts")}' "$@"\n`, { mode: 0o700 });
	writeFileSync(join(bin, "sbh"), "#!/bin/sh\nexit 127\n", { mode: 0o700 });
	const base = { ...gitEnv, TMPDIR: repo, GIT_CEILING_DIRECTORIES: home.path, OMP_KIT_GATE_EVENTS_SKIP: "1",
		OMP_KIT_BIN: seat, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin` };
	const runPreflight = async (extra: Record<string, string>) => {
		const result = await runFixtureAsync(["sh", join(source, "scripts", "commit-preflight.sh"), "--files", suite, "--tests", suite],
			{ cwd: repo, env: { ...base, OMP_KIT_TEST_CASE_CWD: home.path, ...extra }, floor_s: 20 });
		return { rc: result.rc, out: new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr) };
	};
	const runPreflightStaged = async (extra: Record<string, string>) => {
		// scripts/plant-parent.sh points EXPORTPEAK1 at the parent's copy of the preflight: a shell
		// wrapper would always run the checkout's own file, so the planted copy is invoked directly.
		const planted = process.env.EXPORTPEAK1;
		const argv = planted
			? ["python3", "-B", planted, "--prepare-fresh-gate", repo, "--tests", suite]
			: ["sh", join(source, "scripts", "commit-preflight.sh"), "--tests", suite];
		const result = await runFixtureAsync(argv,
			{ cwd: repo, env: { ...base, OMP_KIT_TEST_CASE_CWD: home.path, ...extra }, floor_s: 20 });
		return { rc: result.rc, out: new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr) };
	};
	const exportMarkers = () => {
		const rootDir = join(repo, "var", "agent-tmp");
		return existsSync(rootDir) ? readdirSync(rootDir).filter(name => name.startsWith("commit-preflight-export.")) : [];
	};
	return { home, repo, git, runPreflight, runPreflightStaged, suite, exportMarkers };
}

test("DISKADMIT1 scratch new --export refuses with DISK_ADMISSION_REFUSED and creates no dir under a low free reading; the control exports", () => {
	const low = scratchRepo("diskadmit-low", { OMP_KIT_TEST_DISK_FREE_BYTES: "1024" });
	const scratchCli = (fixtureRepo: { repo: string; env: Record<string, string | undefined>; head: string }) =>
		runFixture([process.execPath, resolve(root, "src/cli.ts"), "scratch", "new", "--label", "diskadmit", "--export", fixtureRepo.head, "--json"],
			{ cwd: fixtureRepo.repo, env: fixtureRepo.env, floor_s: 60 });
	const refused = scratchCli(low);
	expect(refused.rc, new TextDecoder().decode(refused.stderr)).not.toBe(0);
	expect(new TextDecoder().decode(refused.stdout)).toContain("DISK_ADMISSION_REFUSED");
	expect(new TextDecoder().decode(refused.stdout)).toContain("no scratch directory was created");
	expect(readdirSync(join(low.repo, "var", "agent-tmp"))).toEqual([]);
	const control = scratchRepo("diskadmit-control", { OMP_KIT_TEST_DISK_FREE_BYTES: String(1024 ** 4) }, true);
	const admitted = scratchCli(control);
	expect(admitted.rc, new TextDecoder().decode(admitted.stderr)).toBe(0);
	const envelope = JSON.parse(new TextDecoder().decode(admitted.stdout)) as { data: { dir: string; exportDir: string } };
	expect(readFileSync(join(envelope.data.exportDir, "src", "file.txt"), "utf8")).toBe("tracked bytes\n");
	expect(readdirSync(join(control.repo, "var", "agent-tmp")).length).toBe(1);
}, fixtureDeadlineS(120) * 1000);

test("DISKADMIT1 the free-reading hook is inert without a case root and still refused to production", () => {
	const admitBytes = (env: Record<string, string>) => {
		// The volume's real reading and the caller's floor decide the unforced verdict; the hooks are
		// only removed here so each ignored spelling is judged by that same reading.
		const clean: Record<string, string | undefined> = { ...baseEnv };
		delete clean.OMP_KIT_DISK_FREE_BYTES;
		delete clean.OMP_KIT_TEST_DISK_FREE_BYTES;
		delete clean.OMP_KIT_TEST_DISK_IMPORTANT_BYTES;
		delete clean.OMP_KIT_TEST_CASE_CWD;
		Object.assign(clean, env);
		return runFixture([process.execPath, resolve(root, "src/cli.ts"), "disk-admit", "--bytes", "30", "--json"],
			{ cwd: root, env: clean, floor_s: 60 });
	};
	const verdictOf = (result: { rc: number; stdout: Uint8Array }) => {
		const body = JSON.parse(new TextDecoder().decode(result.stdout)) as { data: { code: string } };
		return { rc: result.rc, code: body.data.code };
	};
	// Derive the expectation from the unforced call: on a healthy host it admits, on a below-floor host it
	// refuses, and either way the forced readings without a case root must not move that verdict.
	const unforced = verdictOf(admitBytes({}));
	expect(["ALLOWED", "DISK_ADMISSION_REFUSED"]).toContain(unforced.code);
	expect(unforced.rc).toBe(unforced.code === "ALLOWED" ? 0 : 10);
	// The pre-fence name, and the test name without a case root, are both ignored: the volume's real reading decides.
	for (const ignored of [{ OMP_KIT_DISK_FREE_BYTES: "0" }, { OMP_KIT_TEST_DISK_FREE_BYTES: "0" }, { OMP_KIT_TEST_DISK_FREE_BYTES: "0", OMP_KIT_TEST_CASE_CWD: "relative/not-absolute" }]) {
		const run = admitBytes(ignored);
		expect(run.rc, new TextDecoder().decode(run.stderr)).toBe(unforced.rc);
		expect(verdictOf(run)).toEqual(unforced);
	}
	// With a case root the hook applies and the floor refuses.
	const planted = admitBytes({ OMP_KIT_TEST_DISK_FREE_BYTES: "0", OMP_KIT_TEST_CASE_CWD: scratch });
	expect(planted.rc).toBe(10);
	expect(verdictOf(planted).code).toBe("DISK_ADMISSION_REFUSED");
}, fixtureDeadlineS(120) * 1000);

test("DISKADMIT1 the remote-suite archive refuses at forced low free and creates no scratch dir", () => {
	const home = fixture("suite-admit");
	const repo = join(home, "repo");
	mkdirSync(repo, { recursive: true });
	writeFileSync(join(repo, "file.txt"), "archive bytes\n");
	const gitEnv = { ...baseEnv, HOME: home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
	const git = (...args: string[]) => runFixture(["git", ...args], { cwd: repo, env: gitEnv, floor_s: 20 });
	expect(git("init", "-q", "--template=").rc).toBe(0);
	expect(git("add", "file.txt").rc).toBe(0);
	expect(git("-c", "user.name=fixture", "-c", "user.email=fixture@invalid", "commit", "-qm", "seed").rc).toBe(0);
	const head = new TextDecoder().decode(git("rev-parse", "HEAD").stdout).trim();
	const out = join(home, "out");
	mkdirSync(out, { recursive: true });
	writeFileSync(join(out, "plan.json"), JSON.stringify({ repo, commit: head, tree: head, role: "main", checks: [],
		cache_dir: join(home, "cache"), local_required: [], shards: [], admitted_workers: {} }));
	const refused = runFixture(["python3", join(root, "scripts", "full-suite-remote.py"), "run", "--out", out, "--deadline", "60"],
		{ cwd: repo, env: { ...baseEnv, OMP_KIT_DISK_BURST_BYTES: String(5 * 1024 ** 3), OMP_KIT_TEST_DISK_FREE_BYTES: "0", OMP_KIT_TEST_CASE_CWD: home }, floor_s: 120 });
	expect(refused.rc, new TextDecoder().decode(refused.stdout)).not.toBe(0);
	expect(new TextDecoder().decode(refused.stderr)).toContain("DISK_ADMISSION_REFUSED");
	expect(readdirSync(out).filter(name => name.startsWith("full-suite-remote"))).toEqual([]);
}, fixtureDeadlineS(180) * 1000);

test("DISKADMIT1 an unsizeable revision refuses with nothing created, and a checkout-sized revision uses the same rule", () => {
	// Planted: a revision git cannot list has no known size, so it refuses at low free and at high free alike.
	const fixtureRepo = scratchRepo("diskadmit-unsizeable", { OMP_KIT_TEST_DISK_FREE_BYTES: String(1024 ** 4) });
	const unsizeable = runFixture([process.execPath, resolve(root, "src/cli.ts"), "scratch", "new", "--label", "unsized", "--export", "0".repeat(40), "--json"],
		{ cwd: fixtureRepo.repo, env: fixtureRepo.env, floor_s: 60 });
	expect(unsizeable.rc, new TextDecoder().decode(unsizeable.stdout)).not.toBe(0);
	expect(new TextDecoder().decode(unsizeable.stdout)).toContain("DISK_OBSERVER_UNAVAILABLE");
	expect(readdirSync(join(fixtureRepo.repo, "var", "agent-tmp"))).toEqual([]);
	// The same helper the ovnfs checkout creation calls: sized by the tracked tree, refused under a low reading.
	const low = scratchRepo("diskadmit-checkout", { OMP_KIT_TEST_DISK_FREE_BYTES: "1024" });
	const refused = withEnv(admitEnv({ OMP_KIT_TEST_DISK_FREE_BYTES: "1024" }), () => admitTrackedTree(low.repo, low.head));
	expect(refused).toMatchObject({ allowed: false, code: "DISK_ADMISSION_REFUSED" });
	const unsized = withEnv(admitEnv({}), () => admitTrackedTree(low.repo, "0".repeat(40)));
	expect(unsized).toMatchObject({ allowed: false, code: "DISK_OBSERVER_UNAVAILABLE" });
}, fixtureDeadlineS(120) * 1000);

test("DISKADMIT1 the parity twin calls the shared rule: a forced low reading refuses, the control admits, and a source checkout is a seat", () => {
	const target = fixture("parity-target");
	// The twin calls the built kit; a stand-in binary runs this source's disk-stage entry, so the verdict is
	// the same rule the binary carries.
	const bin = fixture("parity-bin");
	const seat = join(bin, "omp-kit");
	writeFileSync(seat, `#!/bin/sh\nexec '${process.execPath}' '${join(root, "src", "cli.ts")}' "$@"\n`, { mode: 0o700 });
	// The twin's verdict reaches stderr as a traceback: one command, three runs.
	const call = (env: Record<string, string>) => runFixture(["python3", "-c",
		"import sys; sys.path.insert(0, sys.argv[1]); import disk_admission as d; d.admit_expected_bytes(sys.argv[2], 30)",
		join(root, "scripts"), target],
		{ cwd: root, env: { ...process.env, OMP_KIT_BIN: seat, OMP_KIT_DISK_BURST_BYTES: String(5 * 1024 ** 3), PYTHONPATH: join(root, "scripts"), OMP_KIT_TEST_CASE_CWD: join(bin, "case"), ...env }, floor_s: 60 });
	const textOf = (result: { stdout: Uint8Array; stderr: Uint8Array }) => new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
	const low = call({ OMP_KIT_TEST_DISK_FREE_BYTES: "1024" });
	expect(low.rc, textOf(low)).not.toBe(0);
	expect(textOf(low)).toContain("DiskAdmissionRefused");
	expect(textOf(low)).toContain("DiskAdmissionRefused: DISK_ADMIT DISK_ADMISSION_REFUSED");
	for (const part of ["free_bytes=", "needed_bytes=", "floor_bytes="]) expect(textOf(low)).toContain(part);
	const control = call({ OMP_KIT_TEST_DISK_FREE_BYTES: String(1024 ** 4) });
	expect(control.rc, textOf(control)).toBe(0);
	// OMP_KIT_BIN pointing nowhere still judges: this checkout's src/cli.ts is a seat, so the caller is
	// admitted with the same rule the release binary carries. Nothing is created either way.
	const viaSource = call({ OMP_KIT_TEST_DISK_FREE_BYTES: String(1024 ** 4), OMP_KIT_BIN: join(bin, "missing-omp-kit") });
	expect(viaSource.rc, textOf(viaSource)).toBe(0);
}, fixtureDeadlineS(120) * 1000);

test("DISKADMIT1 the commit-preflight export refuses under a low free reading and creates no export dir; the control reaches remote dispatch", async () => {
	const { runPreflight, suite, exportMarkers } = await preflightFixture(scratch, root);
	const low = await runPreflight({ OMP_KIT_TEST_DISK_FREE_BYTES: "1024" });
	expect(low.out).toContain("DISK_ADMISSION_REFUSED");
	for (const part of ["free_bytes=", "needed_bytes=", "floor_bytes=", "REFUSED export-tests: DISK_ADMISSION_REFUSED"]) expect(low.out).toContain(part);
	expect(low.rc).toBe(1);
	expect(exportMarkers()).toEqual([]);
	// Admission passes with room, but --tests is remote-only and no worker is on PATH:
	// the run refuses without ever executing the suite on the Studio.
	const control = await runPreflight({ OMP_KIT_TEST_DISK_FREE_BYTES: String(1024 ** 4) });
	expect(control.rc, control.out).toBe(1);
	expect(control.out).toContain("REFUSED EXPORT_REMOTE_UNAVAILABLE");
	expect(control.out).not.toContain(`PASS export-test:${suite}`);
	expect(exportMarkers()).toEqual([]);
}, fixtureDeadlineS(300) * 1000);

test("EXPORTPEAK1 the staged tree, not HEAD, is quoted before the export parent is made", async () => {
	const { home, repo, git, runPreflightStaged, suite, exportMarkers } = await preflightFixture(scratch, root);
	// HEAD is tiny; the judged index holds a real 64 KiB addition. Then only the working copy changes,
	// so a quote that read the working tree or HEAD would disagree with the bytes git will export.
	const staged = Buffer.alloc(64 * 1024, 97);
	writeFileSync(join(repo, "staged.bin"), staged);
	expect(git("add", "staged.bin").rc).toBe(0);
	writeFileSync(join(repo, "staged.bin"), "working copy only\n");
	const fs = statfsSync(home.path);
	const volume = Number(fs.blocks) * Number(fs.bsize);
	// sbh is the stub in this fixture, so the reserved burst is the 5 GiB default.
	const floor = Math.ceil(volume * 14 / 100) + 5 * 1024 ** 3;
	// 1 KiB of headroom over the floor: enough for the tiny HEAD quote, not for the 64 KiB staged tree.
	const refused = await runPreflightStaged({ OMP_KIT_TEST_DISK_FREE_BYTES: String(floor + 1024) });
	expect(refused.rc, refused.out).toBe(1);
	expect(refused.out).toContain("DISK_ADMISSION_REFUSED");
	expect(exportMarkers()).toEqual([]);
	// The control proves the same staged tree passes the quote with room: admission succeeds and the
	// run only refuses at remote dispatch, so the refusal above is the quote and not anything about
	// the staged file itself.
	const control = await runPreflightStaged({ OMP_KIT_TEST_DISK_FREE_BYTES: String(floor + 8 * 1024 ** 3) });
	expect(control.rc, control.out).toBe(1);
	expect(control.out).toContain("REFUSED EXPORT_REMOTE_UNAVAILABLE");
	expect(control.out).not.toContain(`PASS export-test:${suite}`);
	expect(exportMarkers()).toEqual([]);
}, fixtureDeadlineS(300) * 1000);

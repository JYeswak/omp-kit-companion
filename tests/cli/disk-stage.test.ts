import { afterEach, expect, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { admitDiskWork, diskStage, runDiskStageTick, WRITER_WINDOW_MS } from "../../src/disk-stage.ts";
import { admitLargeByteWork, admitTrackedTree, type DiskByteProbe } from "../../src/disk-admission.ts";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { incarnationSync } from "../../src/kitlib/proc.ts";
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
});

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
});


function writerFixture(detached = true) {
	// The deliberately untrusted OVNFS view may have no birthtime; use physical fixture storage.
	const diskRoot = lstatSync(scratch, { bigint: true }).birthtimeNs > 0n ? scratch : undefined;
	const owned = ownedTmp("diskstage-writer", diskRoot ? { root: diskRoot } : {});
	created.push(owned);
	const repo = realpathSync(owned.path);
	const state = join(repo, "state");
	const watch = join(repo, "var", "agent-tmp");
	const dir = join(watch, "writer.1");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const writer = Bun.spawn(["sleep", "30"], { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached });
	const birth = incarnationSync(writer.pid);
	if (!birth) { writer.kill(); throw new Error("fixture writer incarnation unavailable"); }
	const ownerFile = join(dir, ".owner");
	const owner = { pid: writer.pid, process_start: birth.start, label: "writer", repo,
		created_at: new Date().toISOString(), argv0: "sleep", agent: "writer-seat", session: "writerSession",
		bead: "ompkit-774u.9.8.1" };
	writeFileSync(ownerFile, JSON.stringify(owner), { mode: 0o600 });
	writeFileSync(join(dir, "bytes"), "x", { mode: 0o600 });
	let reaps = 0;
	const tick = (nowMs: number, pct: number, extra: Partial<Parameters<typeof runDiskStageTick>[0]> = {}) =>
		runDiskStageTick({ stateDir: state, path: repo, watchRoots: [watch], readFreePct: () => pct, nowMs,
			platform: "linux", reaper: args => { reaps++; return reaperResult(args); }, ...extra });
	const lastReceipt = () => JSON.parse(readFileSync(join(state, "receipts.jsonl"), "utf8").trim().split("\n").at(-1)!) as Record<string, unknown>;
	return { state, watch, dir, writer, ownerFile, owner, tick, lastReceipt, reapCount: () => reaps };
}

test("DISKSTAGE-WIRE1 critical tick sends only to the measured, verified writer group", async () => {
	const f = writerFixture();
	try {
		f.tick(1, 21);
		appendFileSync(join(f.dir, "bytes"), "xxxxxxxx");
		const result = f.tick(WRITER_WINDOW_MS + 2, 4.7);
		expect(result.stage).toBe("critical");
		expect(result.writer).toMatchObject({ pid: f.writer.pid, seat: "writer-seat", bytes: 8, interrupted: true });
		expect(result.writer?.notifyPath).not.toBeNull();
		expect(readFileSync(result.writer!.notifyPath!, "utf8")).toContain("SIGINT sent to verified process group");
		await f.writer.exited;
		expect(f.writer.signalCode).toBe("SIGINT");
		expect(f.lastReceipt()).toMatchObject({ action: "interrupt-top-writer", baseline_ts: 1, pgid: f.writer.pid,
			writer: { pid: f.writer.pid, seat: "writer-seat", bytes: 8 } });
		expect(f.reapCount()).toBe(1);
	} finally { f.writer.kill(); }
});

test.each([
	["baseline-root", "baseline-incomplete"], ["baseline-subtree", "baseline-incomplete"],
	["baseline-budget", "baseline-incomplete"], ["current-root", "root-unreadable"],
	["current-subtree", "subtree-incomplete"], ["current-budget", "scan-budget"],
	["legacy-newest", "baseline-invalid"], ["torn-newest", "baseline-invalid"],
	["stale", "baseline-stale"], ["other-roots", "roots-changed"], ["root-recreated", "roots-changed"],
] as const)("DISKSTAGE1 no effect on %s census evidence", (scenario, reason) => {
	const f = writerFixture();
	try {
		const signals: number[] = [];
		const unreadable = (path: string) => {
			const bad = scenario.endsWith("root") ? f.watch : f.dir;
			if (path === bad) throw new Error("fixture unreadable");
			return readdirSync(path);
		};
		const baseline = scenario === "baseline-budget" ? { entryBudget: 1 }
			: scenario.startsWith("baseline-") ? { readDirectory: unreadable } : {};
		f.tick(1, 21, { writerProbes: baseline });
		if (scenario === "legacy-newest") appendFileSync(join(f.state, "writes.jsonl"), `${JSON.stringify({ ts: 2, dirs: {} })}\n`);
		if (scenario === "torn-newest") appendFileSync(join(f.state, "writes.jsonl"), '{"version":2,"ts":2');
		if (scenario === "root-recreated") {
			renameSync(f.watch, `${f.watch}-old`);
			mkdirSync(f.watch, { mode: 0o700 });
			renameSync(join(`${f.watch}-old`, "writer.1"), f.dir);
		}
		appendFileSync(join(f.dir, "bytes"), "growth");
		const extra = join(f.watch, "second-root");
		if (scenario === "other-roots") mkdirSync(extra, { mode: 0o700 });
		const result = f.tick(scenario === "stale" ? 2 * WRITER_WINDOW_MS + 2 : WRITER_WINDOW_MS + 2, 4,
			{ watchRoots: scenario === "other-roots" ? [f.watch, extra] : [f.watch],
				writerProbes: { signalGroup: group => signals.push(group),
					...(scenario === "current-budget" ? { entryBudget: 1 } : scenario.startsWith("current-") ? { readDirectory: unreadable } : {}) } });
		expect(result.writer).toBeNull();
		expect(f.lastReceipt()).toMatchObject({ action: "writer-no-census", reason });
		expect(signals).toEqual([]);
		expect(readdirSync(join(f.state, "outbox"))).toEqual([]);
		expect(f.reapCount()).toBe(1);
	} finally { f.writer.kill(); }
});

test("DISKSTAGE1 critical bootstrap does not credit a recreated path or an unchanged directory", () => {
	const f = writerFixture();
	try {
		const signals: number[] = [];
		const writerProbes = { signalGroup: (group: number) => { signals.push(group); } };
		f.tick(1, 4, { writerProbes });
		expect(f.lastReceipt()).toMatchObject({ action: "writer-no-census", reason: "baseline-missing" });
		f.tick(WRITER_WINDOW_MS + 2, 4, { writerProbes });
		expect(f.lastReceipt()).toMatchObject({ action: "writer-no-growth", baseline_ts: 1 });
		renameSync(f.dir, join(f.watch, "replaced"));
		mkdirSync(f.dir, { mode: 0o700 });
		writeFileSync(f.ownerFile, JSON.stringify(f.owner), { mode: 0o600 });
		writeFileSync(join(f.dir, "bytes"), "new allocation");
		f.tick(WRITER_WINDOW_MS + 3, 4, { writerProbes });
		expect(f.lastReceipt()).toMatchObject({ action: "writer-no-growth", baseline_ts: 1 });
		expect(signals).toEqual([]);
		expect(readdirSync(join(f.state, "outbox"))).toEqual([]);
		expect(f.reapCount()).toBe(3);
	} finally { f.writer.kill(); }
});

test.each([
	["not-leader", "not-group-leader", "writer-no-authority"],
	["reused", "incarnation-changed", "writer-no-authority"],
	["legacy", "owner-unproven", "writer-no-authority"],
	["unprotected", "owner-unproven", "writer-no-authority"],
	["wrong-root", "owner-unproven", "writer-no-authority"],
	["signal-error", undefined, "writer-interrupt-failed"],
] as const)("DISKSTAGE1 no notice on %s writer authority", (scenario, reason, action) => {
	const f = writerFixture(scenario !== "not-leader");
	try {
		if (scenario === "reused") writeFileSync(f.ownerFile, JSON.stringify({ ...f.owner, process_start: "Thu Jan  1 00:00:01 1970" }));
		if (scenario === "legacy") writeFileSync(f.ownerFile, `pid=${f.writer.pid}\nlabel=writer\nrepo=${f.owner.repo}\ncreated=${f.owner.created_at}\n`);
		if (scenario === "unprotected") chmodSync(f.ownerFile, 0o644);
		if (scenario === "wrong-root") writeFileSync(f.ownerFile, JSON.stringify({ ...f.owner, repo: f.state }));
		f.tick(1, 21);
		appendFileSync(join(f.dir, "bytes"), "growth");
		const signals: number[] = [];
		const signalGroup = (group: number) => { signals.push(group); throw new Error("fixture signal failure"); };
		const result = f.tick(WRITER_WINDOW_MS + 2, 4, { writerProbes: { signalGroup } });
		expect(result.writer?.interrupted ?? false).toBe(false);
		expect(f.lastReceipt()).toMatchObject({ action, ...(reason ? { reason } : {}) });
		expect(signals).toEqual(scenario === "signal-error" ? [f.writer.pid] : []);
		expect(readdirSync(join(f.state, "outbox"))).toEqual([]);
		expect(f.reapCount()).toBe(1);
	} finally { f.writer.kill(); }
});

test("DISKSTAGE1 refuses a writer replaced after measurement before the signal", () => {
	const f = writerFixture();
	try {
		const extra = `${f.watch}-second`;
		mkdirSync(extra, { mode: 0o700 });
		const watchRoots = [f.watch, extra];
		f.tick(1, 21, { watchRoots });
		appendFileSync(join(f.dir, "bytes"), "growth");
		const signals: number[] = [];
		const readDirectory = (path: string) => {
			if (path === extra) {
				renameSync(f.dir, join(f.watch, "moved"));
				mkdirSync(f.dir, { mode: 0o700 });
				writeFileSync(f.ownerFile, JSON.stringify(f.owner), { mode: 0o600 });
			}
			return readdirSync(path);
		};
		const result = f.tick(WRITER_WINDOW_MS + 2, 4, { watchRoots,
			writerProbes: { readDirectory, signalGroup: group => signals.push(group) } });
		expect(result.writer).toBeNull();
		expect(f.lastReceipt()).toMatchObject({ action: "writer-no-authority", reason: "owner-unproven" });
		expect(signals).toEqual([]);
		expect(readdirSync(join(f.state, "outbox"))).toEqual([]);
		expect(f.reapCount()).toBe(1);
	} finally { f.writer.kill(); }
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
});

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
	if (!refused.allowed) expect(refused.detail).toBe(`free=${floor + 1024 ** 3} needed=${2 * 1024 ** 3} floor=${floor}`);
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

function scratchRepo(label: string, extraEnv: Record<string, string>) {
	const home = fixture(label);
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

// PREFLIGHTFIXTURE: a small repository with one python suite the preflight's export runs through the gate's
// runner; the export lands under the repo's own var/agent-tmp, so its absence is a directory listing away.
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
	const exportMarkers = () => {
		const rootDir = join(repo, "var", "agent-tmp");
		return existsSync(rootDir) ? readdirSync(rootDir).filter(name => name.startsWith("commit-preflight-export.")) : [];
	};
	return { runPreflight, suite, exportMarkers };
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
	const control = scratchRepo("diskadmit-control", { OMP_KIT_TEST_DISK_FREE_BYTES: String(1024 ** 4) });
	const admitted = scratchCli(control);
	expect(admitted.rc, new TextDecoder().decode(admitted.stderr)).toBe(0);
	const envelope = JSON.parse(new TextDecoder().decode(admitted.stdout)) as { data: { dir: string; exportDir: string } };
	expect(readFileSync(join(envelope.data.exportDir, "src", "file.txt"), "utf8")).toBe("tracked bytes\n");
	expect(readdirSync(join(control.repo, "var", "agent-tmp")).length).toBe(1);
}, fixtureDeadlineS(120) * 1000);

test("DISKADMIT1 the free-reading hook is inert without a case root and still refused to production", () => {
	const admitBytes = (env: Record<string, string>) => {
		const clean: Record<string, string | undefined> = { ...baseEnv, ...env };
		delete clean.OMP_KIT_DISK_FREE_BYTES;
		delete clean.OMP_KIT_TEST_DISK_FREE_BYTES;
		delete clean.OMP_KIT_TEST_CASE_CWD;
		Object.assign(clean, env);
		return runFixture([process.execPath, resolve(root, "src/cli.ts"), "disk-admit", "--bytes", "30", "--json"],
			{ cwd: root, env: clean, floor_s: 60 });
	};
	const bodyOf = (result: { stdout: Uint8Array }) => JSON.parse(new TextDecoder().decode(result.stdout)) as { data: { code: string } };
	// The pre-fence name, and the test name without a case root, are both ignored: the volume's real reading decides.
	for (const ignored of [{ OMP_KIT_DISK_FREE_BYTES: "0" }, { OMP_KIT_TEST_DISK_FREE_BYTES: "0" }, { OMP_KIT_TEST_DISK_FREE_BYTES: "0", OMP_KIT_TEST_CASE_CWD: "relative/not-absolute" }]) {
		const run = admitBytes(ignored);
		expect(run.rc, new TextDecoder().decode(run.stderr)).toBe(0);
		expect(bodyOf(run).data.code).toBe("ALLOWED");
	}
	// With a case root the hook applies and the floor refuses.
	const planted = admitBytes({ OMP_KIT_TEST_DISK_FREE_BYTES: "0", OMP_KIT_TEST_CASE_CWD: scratch });
	expect(planted.rc).toBe(10);
	expect(bodyOf(planted).data.code).toBe("DISK_ADMISSION_REFUSED");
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
});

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

test("DISKADMIT1 the commit-preflight export refuses under a low free reading and creates no export dir; the control exports", async () => {
	const { runPreflight, suite, exportMarkers } = await preflightFixture(scratch, root);
	const low = await runPreflight({ OMP_KIT_TEST_DISK_FREE_BYTES: "1024" });
	expect(low.out).toContain("DISK_ADMISSION_REFUSED");
	for (const part of ["free_bytes=", "needed_bytes=", "floor_bytes=", "REFUSED export-tests: DISK_ADMISSION_REFUSED"]) expect(low.out).toContain(part);
	expect(low.rc).toBe(1);
	expect(exportMarkers()).toEqual([]);
	const control = await runPreflight({ OMP_KIT_TEST_DISK_FREE_BYTES: String(1024 ** 4) });
	expect(control.rc, control.out).toBe(0);
	expect(control.out).toContain(`PASS export-test:${suite}`);
}, fixtureDeadlineS(300) * 1000);

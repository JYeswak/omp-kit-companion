import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { KNOWN_JOBS } from "../../src/service.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureLauncherTableBin } from "./launcher-table-fixture.ts";

// SVC1 box 2: the fleet view. `service status --all` and `service list` must
// report loaded state, last exit, last run age and run count per job.
// RED until the parser --all exemption + row enrichment land in src/cli.ts.
//
// Launchd-domain safety: every CLI spawn below gets its own
// OMP_KIT_TEST_LABEL_NAMESPACE via extraEnv (never process.env, so this file
// cannot clobber service.test.ts's namespace when bun shares one process).
// The host process table is fixture-owned the same way: every `service run`
// below sees only this file's own launchers.
const LAUNCHER_TABLE = fixtureLauncherTableBin();

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function namespace(): string {
	return `com.omp-kit.test.fleet${Math.random().toString(36).slice(2, 10)}`;
}

function fixtureHome(): string {
	const home = ownedTmp("service-fleet", { root: join(import.meta.dir, "../../var/agent-tmp") }).path;
	roots.push(home);
	const bin = join(home, ".local", "bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "omp-kit"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	chmodSync(join(bin, "omp-kit"), 0o755);
	// A fixture-owned OMP package: omp-watch's watch target must never resolve the machine's OMP,
	// whose source a fresh HOME fetches over the network (~860 MB, 20-45 s per spawn).
	const pkg = join(home, "fixture-omp", "package");
	for (const dir of ["dist", "src/export", "src/capability", "src/discovery", "node_modules/@oh-my-pi/pi-natives"]) {
		mkdirSync(join(pkg, dir), { recursive: true });
	}
	writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-coding-agent", version: "1.0.0" }));
	writeFileSync(join(pkg, "dist", "cli.js"), "#!/bin/sh\nprintf 'omp/1.0.0\\n'\n", { mode: 0o755 });
	writeFileSync(join(pkg, "node_modules", "@oh-my-pi", "pi-natives", "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-natives" }));
	for (const file of ["export/ttsr.ts", "capability/rule.ts", "discovery/helpers.ts"]) writeFileSync(join(pkg, "src", file), "export {};\n");
	mkdirSync(join(home, "fixture-omp", "bin"));
	symlinkSync(join(pkg, "dist", "cli.js"), join(home, "fixture-omp", "bin", "omp"));
	return home;
}

function cli(args: string[], home: string, ns: string, extraEnv: Record<string, string> = {}) {
	const env: Record<string, string | undefined> = {
		...process.env, HOME: home, XDG_STATE_HOME: join(home, ".local", "state"), OMP_KIT_TEST_LABEL_NAMESPACE: ns, ...extraEnv,
		PATH: `${LAUNCHER_TABLE}:${join(home, "fixture-omp", "bin")}:${process.env.PATH ?? ""}`,
	};
	for (const key of ["OMP", "OMP_BIN", "OMP_PATH", "OMP_SRC"]) delete env[key];
	const child = Bun.spawnSync([process.execPath, resolve(import.meta.dir, "../../src/cli.ts"), ...args, "--json"], {
		cwd: home, env, stdout: "pipe", stderr: "pipe",
	});
	return { code: child.exitCode, envelope: JSON.parse(child.stdout.toString()), stderr: child.stderr.toString() };
}

// Hermeticity plant: spawns resolve the fixture OMP, never the machine's, and fetch no OMP source.
// With the inherited PATH, every omp-watch spawn fetched the machine's OMP source into the fresh
// HOME, outlived bun's 5 s default timeout and left an empty stdout (JSON Parse error: Unexpected EOF).
test("planted: fleet spawns resolve the fixture OMP package and fetch no OMP source", () => {
	const home = fixtureHome();
	const result = cli(["service", "install", "omp-watch", "--dry-run"], home, namespace());
	expect(result.code, JSON.stringify(result.envelope.errors)).toBe(0);
	expect(process.platform === "darwin" ? result.envelope.data.plist : result.envelope.data.path).toContain(join(realpathSync(home), "fixture-omp", "package", "package.json"));
	expect(existsSync(join(home, ".local", "opt", "omp-kit", "omp-src"))).toBe(false);
});

const JOB_NAMES = Object.keys(KNOWN_JOBS);

test("service status --all reports one row per known job", () => {
	const home = fixtureHome();
	const result = cli(["service", "status", "--all"], home, namespace());
	expect(result.envelope.errors ?? []).toEqual([]);
	const rows = result.envelope.data.status;
	expect(rows.map((row: { name: string }) => row.name).sort()).toEqual([...JOB_NAMES].sort());
});

test("service status --all rows carry loaded, last exit and run count", () => {
	const home = fixtureHome();
	const result = cli(["service", "status", "--all"], home, namespace());
	for (const row of result.envelope.data.status) {
		expect(typeof row.loaded, row.name).toBe("boolean");
		expect("lastExit" in row, row.name).toBe(true);
		expect("runs" in row, row.name).toBe(true);
	}
});

test("planted: a loaded job is reported loaded, never shadowed", () => {
	if (process.platform !== "darwin") {
		console.info("skip: launchd labels exist only on macOS");
		return;
	}
	const home = fixtureHome();
	const ns = namespace();
	const label = `${ns}.omp-watch`;
	try {
		const installed = cli(["service", "install", "omp-watch", "--apply", "--yes"], home, ns);
		expect(installed.code).toBe(0);
		const result = cli(["service", "status", "--all"], home, ns);
		const row = result.envelope.data.status.find((entry: { name: string }) => entry.name === "omp-watch");
		expect(row.loaded).toBe(true);
		expect(row.label).toBe(label);
	} finally {
		Bun.spawnSync(["launchctl", "bootout", `gui/${process.getuid?.() ?? 501}/${label}`], { stdout: "pipe", stderr: "pipe" });
	}
});

test("service status --all rows carry last run age from the job receipt", () => {
	const home = fixtureHome();
	const finished = "2026-10-04T12:00:00.000Z";
	const dir = join(home, ".local", "state", "omp-kit", "jobs");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	writeFileSync(join(dir, "omp-watch.json"),
		`${JSON.stringify({ started_at: finished, finished_at: finished, exit: 0, omp_version: null })}\n`, { mode: 0o600 });
	const result = cli(["service", "status", "--all"], home, namespace());
	const row = result.envelope.data.status.find((entry: { name: string }) => entry.name === "omp-watch");
	expect(row.last_run_at).toBe(finished);
});

test("service list rows carry loaded, last exit, runs and last run age", () => {
	const home = fixtureHome();
	const result = cli(["service", "list"], home, namespace());
	expect(result.code).toBe(0);
	for (const row of result.envelope.data.jobs) {
		expect(typeof row.loaded, row.name).toBe("boolean");
		expect("lastExit" in row, row.name).toBe(true);
		expect("runs" in row, row.name).toBe(true);
		expect("last_run_at" in row, row.name).toBe(true);
	}
});

test("service doctor --all reaches the handler", () => {
	const home = fixtureHome();
	const result = cli(["service", "doctor", "--all"], home, namespace());
	expect(result.envelope.errors ?? []).toEqual([]);
	expect(result.envelope.data.checks.length).toBeGreaterThan(0);
});

function jobsDir(home: string): string {
	const dir = join(home, ".local", "state", "omp-kit", "jobs");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	return dir;
}

function readReceipt(home: string, job: string): Record<string, unknown> {
	return JSON.parse(readFileSync(join(home, ".local", "state", "omp-kit", "jobs", `${job}.json`), "utf8"));
}

test("SVC1 planted: an overlapping run exits SKIPPED-OVERLAP with no work", () => {
	const home = fixtureHome();
	const ns = namespace();
	const dir = jobsDir(home);
	mkdirSync(join(dir, "load-watch.lock"), { recursive: true, mode: 0o700 });
	writeFileSync(join(dir, "load-watch.lock", "pid"), JSON.stringify({ pid: process.pid, startedAt: Date.now() }));
	const result = cli(["service", "run", "load-watch"], home, ns, { OMP_KIT_LOAD_OVERRIDE: "500/1" });
	expect(result.envelope.data.status).toBe("SKIPPED-OVERLAP");
	expect(result.code).toBe(4);
	expect(readReceipt(home, "load-watch")).toMatchObject({ status: "SKIPPED-OVERLAP", load1: 500, ncpu: 1 });
	expect(existsSync(join(home, ".local", "state", "omp-kit", "load"))).toBe(false);
});

// ompkit-reaper-disk-admission-747za: no load gate on service runs — a run under high load does its
// work instead of skipping.
test("SVC1 planted: a run under high load does its work", () => {
	const home = fixtureHome();
	const store = ownedTmp("service-fleet-amstore", { root: join(import.meta.dir, "../../var/agent-tmp") }).path;
	roots.push(store);
	const result = cli(["service", "run", "am-retain"], home, namespace(),
		{ OMP_KIT_LOAD_OVERRIDE: "500/1", AGENT_MAIL_STORAGE_ROOT: store });
	expect(result.code, JSON.stringify(result.envelope)).toBe(0);
	expect(result.envelope.data.status, JSON.stringify(result.envelope)).not.toBe("SKIPPED-LOAD");
	expect(readReceipt(home, "am-retain")).toMatchObject({ status: "OK", load1: 500, ncpu: 1 });
});

test("SVC1 planted: a slow run is killed at the cap and recorded TIMEOUT", () => {
	const home = fixtureHome();
	// The launcher must outlive the cap by oceans: on a loaded 2-core CI
	// runner the 1 ms deadline timer can fire late, and an instant launcher
	// won that race (2026-10-06: OK envelope, status undefined). sleep 20
	// makes TIMEOUT deterministic under any timer jitter.
	writeFileSync(join(home, ".local", "bin", "omp-kit"), "#!/bin/sh\nsleep 20\nexit 0\n", { mode: 0o755 });
	const result = cli(["service", "run", "omp-watch"], home, namespace(), { OMP_KIT_RUN_CAP_MS: "1", OMP_KIT_LOAD_OVERRIDE: "0.05/8" });
	expect(result.envelope.data.status).toBe("TIMEOUT");
	expect(result.envelope.errors[0].code).toBe("TIMEOUT");
	expect(readReceipt(home, "omp-watch")).toMatchObject({ status: "TIMEOUT" });
});

test("SVC1 planted: a disabled job produces no run and no receipt", () => {
	const home = fixtureHome();
	mkdirSync(join(home, ".local", "state", "omp-kit"), { recursive: true, mode: 0o700 });
	writeFileSync(join(home, ".local", "state", "omp-kit", "load-watch.off"), "paused in test\n");
	const result = cli(["service", "run", "load-watch"], home, namespace());
	expect(result.envelope.data.status).toBe("OFF");
	expect(result.code).toBe(0);
	expect(existsSync(join(home, ".local", "state", "omp-kit", "jobs", "load-watch.json"))).toBe(false);
	expect(existsSync(join(home, ".local", "state", "omp-kit", "load"))).toBe(false);
});

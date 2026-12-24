// LOADGATE747ZA (ompkit-reaper-disk-admission-747za): CPU load is a recorded diagnostic on kit
// service runs and infra check, never a refusal. Single-flight, the wall-clock time cap and disk
// admission still hold. The load plants below run red at parent 02388cc5f2 (infra check refuses
// LOAD_TOO_HIGH) and green at the candidate.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { fixtureLauncherTableBin } from "./launcher-table-fixture.ts";
import { makeWorldRepo } from "./scratch-world.ts";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const SCRATCH_ROOT = join(REPO_ROOT, "var", "agent-tmp");
mkdirSync(SCRATCH_ROOT, { recursive: true });
const LAUNCHER_TABLE = fixtureLauncherTableBin();
const utf8 = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function ownedDir(label: string): string {
	const owned = ownedTmp(label, { root: SCRATCH_ROOT });
	roots.push(owned.path);
	return owned.path;
}

function namespace(): string {
	return `com.omp-kit.test.loadgate${Math.random().toString(36).slice(2, 10)}`;
}

/** Hermetic fixture HOME: fixture OMP package, stable launcher, ovnfs stub, browser-inventory preload. */
function fixtureHome(label: string, launcherScript = "#!/bin/sh\nexit 0\n"): string {
	const home = ownedDir(label);
	const bin = join(home, ".local", "bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "omp-kit"), launcherScript, { mode: 0o755 });
	chmodSync(join(bin, "omp-kit"), 0o755);
	writeFileSync(join(bin, "ovnfs"), [
		"#!/bin/sh",
		"case \"$1\" in",
		"  ls) printf '%s\\n' '{\"checkouts\":[]}' ;;",
		"  *) printf 'loadgate fixture: unsupported ovnfs command: %s\\n' \"$1\" >&2; exit 1 ;;",
		"esac",
		"",
	].join("\n"), { mode: 0o755 });
	chmodSync(join(bin, "ovnfs"), 0o755);
	const pkg = join(home, "fixture-omp", "package");
	for (const dir of ["dist", "src/export", "src/capability", "src/discovery", "node_modules/@oh-my-pi/pi-natives"]) {
		mkdirSync(join(pkg, dir), { recursive: true });
	}
	writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-coding-agent", version: "1.0.0" }));
	writeFileSync(join(pkg, "dist", "cli.js"), "#!/bin/sh\nprintf 'omp/1.0.0\\n'\n", { mode: 0o755 });
	writeFileSync(join(pkg, "node_modules", "@oh-my-pi", "pi-natives", "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-natives" }));
	for (const file of ["export/ttsr.ts", "capability/rule.ts", "discovery/helpers.ts"]) writeFileSync(join(pkg, "src", file), "export {};\n");
	mkdirSync(join(home, "fixture-omp", "bin"), { recursive: true });
	symlinkSync(join(pkg, "dist", "cli.js"), join(home, "fixture-omp", "bin", "omp"));
	writeFileSync(join(home, "browser-inventory.ts"), `
const spawnSync = Bun.spawnSync.bind(Bun);
Bun.spawnSync = ((command, options) => {
  if (Array.isArray(command) && command[0] === "/bin/ps" && command[1] === "-axo") {
    return spawnSync(["/usr/bin/true"], options);
  }
  return spawnSync(command, options);
});
`);
	return home;
}

function cli(args: string[], home: string, extraEnv: Record<string, string> = {}, extraPath: string[] = []) {
	const stateRoot = join(home, ".local", "state");
	mkdirSync(join(stateRoot, "omp-kit"), { recursive: true, mode: 0o700 });
	const env: Record<string, string | undefined> = {
		...process.env, HOME: home, XDG_STATE_HOME: stateRoot, OMP_KIT_TEST_LABEL_NAMESPACE: namespace(),
		...extraEnv,
		PATH: [LAUNCHER_TABLE, join(home, "fixture-omp", "bin"), join(home, ".local", "bin"), ...extraPath, process.env.PATH ?? ""].join(":"),
		BUN_OPTIONS: `--preload=${join(home, "browser-inventory.ts")}`,
	};
	for (const key of ["OMP", "OMP_BIN", "OMP_PATH", "OMP_SRC"]) delete env[key];
	const result = runFixture([process.execPath, resolve(REPO_ROOT, "src", "cli.ts"), ...args, "--json"], {
		cwd: home, env, label: `load-gate-${args.join("-")}`,
	});
	return { code: result.rc ?? 1, envelope: JSON.parse(utf8(result.stdout)), stderr: utf8(result.stderr) };
}

function deadPid(): number {
	for (let pid = 60000; pid > 1000; pid--) {
		try { process.kill(pid, 0); } catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ESRCH") return pid;
		}
	}
	throw new Error("no dead pid fixture");
}

function fakeBins(home: string): string[] {
	const ps = join(home, "fake-ps");
	const lsof = join(home, "fake-lsof");
	mkdirSync(ps, { recursive: true });
	mkdirSync(lsof, { recursive: true });
	writeFileSync(join(ps, "ps"), "#!/bin/sh\nif [ \"$1\" = \"-axo\" ] && [ \"$2\" = \"pid=,ppid=,etime=,command=\" ]; then exit 1; fi\nexec /bin/ps \"$@\"\n", { mode: 0o755 });
	chmodSync(join(ps, "ps"), 0o755);
	writeFileSync(join(lsof, "lsof"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	chmodSync(join(lsof, "lsof"), 0o755);
	return [ps, lsof];
}

function git(cwd: string, ceiling: string, ...args: string[]): string {
	const result = runFixture(["git", "-c", "core.hooksPath=/dev/null", "-c", "user.name=LoadGateFixture",
		"-c", "user.email=loadgate@example.invalid", ...args], {
		cwd, env: { ...process.env, GIT_CEILING_DIRECTORIES: ceiling }, label: "load-gate-git",
	});
	expect(result.rc, utf8(result.stderr)).toBe(0);
	return utf8(result.stdout).trim();
}

test("LOADGATE747ZA planted: infra check proceeds under simulated high load and records load1/ncpu", () => {
	const root = ownedDir("load-gate-infra");
	const bare = join(root, "origin.git");
	const work = join(root, "work");
	const hosted = join(root, "hosted");
	const home = join(root, "home");
	const prefix = join(root, "prefix");
	const ladder = "scripts/ladder.sh";
	const runtime = join(root, "candidate");
	const hostSample = join(root, "host-sample.ts");
	mkdirSync(home);
	mkdirSync(join(prefix, "export"), { recursive: true });
	writeFileSync(join(prefix, "export", "private-sentinel"), "do not touch");
	git(root, root, "init", "--quiet", "--bare", bare);
	git(root, root, "init", "--quiet", "-b", "main", work);
	mkdirSync(join(work, "scripts"));
	writeFileSync(join(work, ladder), "#!/bin/sh\nprintf 'RED stale-origin producer_rc=1\\n'\nexit 1\n");
	git(work, root, "add", ladder);
	git(work, root, "commit", "--quiet", "-m", "old tracking ref");
	git(work, root, "remote", "add", "origin", bare);
	git(work, root, "push", "--quiet", "-u", "origin", "main");
	git(root, root, "clone", "--quiet", "-b", "main", bare, hosted);
	writeFileSync(join(hosted, ladder), "#!/bin/sh\ntest ! -e ../private-sentinel && test ! -e private-sentinel || exit 2\nprintf 'GREEN hosted-exact producer_rc=0\\nLADDER: GREEN\\n'\n");
	git(hosted, root, "add", ladder);
	git(hosted, root, "commit", "--quiet", "-m", "hosted exact candidate");
	git(hosted, root, "push", "--quiet", "origin", "main");
	const exact = git(hosted, root, "rev-parse", "HEAD");
	writeFileSync(join(work, ladder), "#!/bin/sh\nprintf 'RED dirty-origin producer_rc=1\\n'\nexit 1\n");
	writeFileSync(runtime, `#!/bin/sh\nprintf '%s\\n' '${Bun.version}'\n`, { mode: 0o700 });
	// Supply the OS sample only in this CLI child, never the live host load.
	writeFileSync(hostSample, `
import { mock } from "bun:test";
import * as os from "node:os";
const load = Number(process.env.LOADGATE_FIXTURE_HOST_LOAD);
const cpu = os.cpus()[0];
mock.module("node:os", () => ({
	...os, loadavg: () => [load, load, load], cpus: () => Array(32).fill(cpu),
}));
`);
	git(work, root, "fetch", "--quiet", "origin", exact);
	const result = runFixture([process.execPath, "--preload", hostSample, resolve(REPO_ROOT, "src", "cli.ts"),
		"infra", "check", "--tool", "bun", "--candidate", Bun.version, "--binary", runtime, "--prefix", prefix, "--json"], {
		cwd: work, label: "load-gate-infra-check",
		env: { ...process.env, HOME: home, XDG_STATE_HOME: join(home, "state"), LOADGATE_FIXTURE_HOST_LOAD: "49" },
	});
	expect(result.rc, utf8(result.stderr)).toBe(0);
	const envelope = JSON.parse(utf8(result.stdout));
	expect(envelope.errors ?? []).toEqual([]);
	expect(envelope.data).toMatchObject({ status: "PASS", load1: 49, ncpu: 32,
		stages: [{ label: "hosted-exact", status: "GREEN", producerRc: 0 }] });
}, fixtureDeadlineS(60) * 1000);

test("LOADGATE747ZA planted: compute job am-retain runs under high load and records load1/ncpu", () => {
	const home = fixtureHome("load-gate-compute");
	const store = ownedDir("load-gate-amstore");
	const result = cli(["service", "run", "am-retain"], home,
		{ OMP_KIT_LOAD_OVERRIDE: "500/1", AGENT_MAIL_STORAGE_ROOT: store });
	expect(result.code, JSON.stringify(result.envelope)).toBe(0);
	expect(result.envelope.data.status, JSON.stringify(result.envelope.errors ?? [])).not.toBe("SKIPPED-LOAD");
	const receipt = JSON.parse(readFileSync(join(home, ".local", "state", "omp-kit", "jobs", "am-retain.json"), "utf8"));
	expect(receipt).toMatchObject({ status: "OK", load1: 500, ncpu: 1 });
}, fixtureDeadlineS(30) * 1000);

test("LOADGATE747ZA planted: disk job scratch-reaper runs under high load and records load1/ncpu", () => {
	const home = fixtureHome("load-gate-disk-job");
	const world = makeWorldRepo("load-gate-world");
	try {
		const repo = realpathSync(world.repo);
		const scratchRoot = join(world.agentTmp, "scan");
		mkdirSync(scratchRoot, { recursive: true });
		const dead = join(scratchRoot, `gone.${deadPid()}`);
		mkdirSync(dead, { recursive: true });
		writeFileSync(join(dead, ".owner"), [
			`pid=${dead.split(".").at(-1)}`, "process_start=Thu Jan  1 00:00:00 1970", "label=gone",
			`repo=${repo}`, "created_at=2026-10-01T00:00:00Z", "argv0=test", "",
		].join("\n"));
		const result = cli(["service", "run", "scratch-reaper"], home,
			{ OMP_KIT_LOAD_OVERRIDE: "500/1", OMP_KIT_SCRATCH_ROOTS: scratchRoot, XDG_STATE_HOME: join(home, ".local", "state") },
			fakeBins(home));
		expect(result.code, JSON.stringify(result.envelope)).toBe(0);
		expect(result.envelope.data).toMatchObject({ overall: "OK", job: "scratch-reaper", scanComplete: true });
		expect(existsSync(dead)).toBe(false);
		const receipt = JSON.parse(readFileSync(join(home, ".local", "state", "omp-kit", "jobs", "scratch-reaper.json"), "utf8"));
		expect(receipt).toMatchObject({ status: "COMPLETE", exit: 0, load1: 500, ncpu: 1 });
	} finally {
		world.remove();
	}
}, fixtureDeadlineS(30) * 1000);

test("LOADGATE747ZA planted: single-flight still refuses a concurrent second run", () => {
	const home = fixtureHome("load-gate-singleflight");
	const dir = join(home, ".local", "state", "omp-kit", "jobs");
	mkdirSync(join(dir, "load-watch.lock"), { recursive: true, mode: 0o700 });
	writeFileSync(join(dir, "load-watch.lock", "pid"), JSON.stringify({ pid: process.pid, startedAt: Date.now() }), { mode: 0o600 });
	const result = cli(["service", "run", "load-watch"], home, { OMP_KIT_LOAD_OVERRIDE: "500/1" });
	expect(result.code).toBe(4);
	expect(result.envelope.data.status).toBe("SKIPPED-OVERLAP");
	expect(result.envelope.data.receipt).toMatchObject({ status: "SKIPPED-OVERLAP", load1: 500, ncpu: 1 });
	expect(existsSync(join(home, ".local", "state", "omp-kit", "load"))).toBe(false);
}, fixtureDeadlineS(30) * 1000);

test("LOADGATE747ZA planted: the time cap still stops an over-budget run", () => {
	const home = fixtureHome("load-gate-timecap", "#!/bin/sh\nsleep 20\nexit 0\n");
	const result = cli(["service", "run", "omp-watch"], home,
		{ OMP_KIT_RUN_CAP_MS: "1", OMP_KIT_LOAD_OVERRIDE: "500/1" });
	expect(result.code).toBe(1);
	expect(result.envelope.data.status).toBe("TIMEOUT");
	expect(result.envelope.errors?.[0]?.code).toBe("TIMEOUT");
	const receipt = JSON.parse(readFileSync(join(home, ".local", "state", "omp-kit", "jobs", "omp-watch.json"), "utf8"));
	expect(receipt).toMatchObject({ status: "TIMEOUT", load1: 500, ncpu: 1 });
}, fixtureDeadlineS(30) * 1000);

test("LOADGATE747ZA planted: disk admission still refuses a simulated full disk", () => {
	const caseDir = ownedDir("load-gate-disk-admit");
	const result = runFixture([process.execPath, resolve(REPO_ROOT, "src", "cli.ts"), "disk-admit",
		"--bytes", "3221225472", "--path", caseDir, "--json"], {
		cwd: caseDir, label: "load-gate-disk-admit",
		env: { ...process.env, HOME: caseDir, XDG_STATE_HOME: join(caseDir, "state"),
			OMP_KIT_TEST_CASE_CWD: caseDir, OMP_KIT_TEST_DISK_FREE_BYTES: "1024", OMP_KIT_DISK_BURST_BYTES: "0" },
	});
	expect(result.rc).toBe(10);
	const envelope = JSON.parse(utf8(result.stdout));
	expect(envelope.errors ?? []).toEqual([]);
	expect(envelope.data).toMatchObject({ overall: "FINDINGS", code: "DISK_ADMISSION_REFUSED" });
	expect(String(envelope.data.line)).toContain("DISK_ADMISSION_REFUSED");
}, fixtureDeadlineS(30) * 1000);

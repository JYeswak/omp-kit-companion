import { afterAll, afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { applyScratch, defaultLiveness } from "../../src/scratch.ts";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { fixtureLauncherTableBin } from "./launcher-table-fixture.ts";
import { makeWorldRepo } from "./scratch-world.ts";

// TICKSCANREC1 (ompkit-0xi4o): the scheduled scratch-reaper log carries one compact JSON line with a top-level
// scanComplete boolean, the record the CEO tick's jobs signal reads (ceo_tick.py m_jobs, json.loads(line)).
const roots: string[] = [];
const world = makeWorldRepo("scratch-scan-record");
afterAll(world.remove);
const savedRoots = process.env.OMP_KIT_SCRATCH_ROOTS;
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
	if (savedRoots === undefined) delete process.env.OMP_KIT_SCRATCH_ROOTS;
	else process.env.OMP_KIT_SCRATCH_ROOTS = savedRoots;
});

const LAUNCHER_TABLE = fixtureLauncherTableBin();

function agentTmp(label: string): string {
	const owned = ownedTmp(label, { root: world.agentTmp });
	roots.push(owned.path);
	return owned.path;
}

function deadPid(): number {
	for (let pid = 60000; pid > 1000; pid--) {
		try {
			process.kill(pid, 0);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ESRCH") return pid;
		}
	}
	throw new Error("no dead pid fixture");
}

function ownerText(fields: Record<string, string>): string {
	return `${Object.entries(fields).map(([key, value]) => `${key}=${value}`).join("\n")}\n`;
}

function sessionDir(root: string, label: string, pid: number): string {
	const dir = join(root, `${label}.${pid}`);
	mkdirSync(dir, { recursive: true });
	return dir;
}

function fakeBin(name: string, script: string): string {
	const dir = agentTmp("fakebin");
	writeFileSync(join(dir, name), script, { mode: 0o755 });
	chmodSync(join(dir, name), 0o755);
	return dir;
}

function cliHome(): { home: string; state: string } {
	const home = agentTmp("scratch-scan-home");
	const state = join(home, "state");
	mkdirSync(state, { recursive: true });
	mkdirSync(join(state, "omp-kit"), { recursive: true, mode: 0o700 });
	const bin = join(home, ".local", "bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "omp-kit"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	chmodSync(join(bin, "omp-kit"), 0o755);
	writeFileSync(join(bin, "ovnfs"), [
		"#!/bin/sh",
		"case \"$1\" in",
		"  ls) printf '%s\\n' '{\"checkouts\":[]}' ;;",
		"  *) printf 'scratch scan fixture: unsupported ovnfs command: %s\\n' \"$1\" >&2; exit 1 ;;",
		"esac",
		"",
	].join("\n"), { mode: 0o755 });
	chmodSync(join(bin, "ovnfs"), 0o755);
	// Keep the browser inventory empty in both the keeper and its inherited worker; the real /bin/ps is absolute.
	writeFileSync(join(home, "browser-inventory.ts"), `
const spawnSync = Bun.spawnSync.bind(Bun);
Bun.spawnSync = ((command, options) => {
  if (Array.isArray(command) && command[0] === "/bin/ps" && command[1] === "-axo") {
    return spawnSync(["/usr/bin/true"], options);
  }
  return spawnSync(command, options);
});
`);
	return { home, state };
}

test("TICKSCANREC1 a complete scheduled reaper run logs one compact scanComplete record the tick can parse", async () => {
	const { home, state } = cliHome();
	const root = agentTmp("scratch-scans");
	const dead = sessionDir(root, "gone", deadPid());
	writeFileSync(join(dead, ".owner"), ownerText({
		pid: String(Number(dead.split(".").at(-1))), process_start: "Thu Jan  1 00:00:00 1970", label: "gone",
		repo: world.repo, created_at: "2026-10-01T00:00:00Z", argv0: "test",
	}));
	const lsof = fakeBin("lsof", "#!/bin/sh\nexit 1\n");
	const ps = fakeBin("ps", "#!/bin/sh\nif [ \"$1\" = \"-axo\" ] && [ \"$2\" = \"pid=,ppid=,etime=,command=\" ]; then exit 1; fi\nexec /bin/ps \"$@\"\n");
	const env = { ...process.env, HOME: home, OMP_KIT_SCRATCH_ROOTS: root, XDG_STATE_HOME: state, OMP_KIT_LOAD_OVERRIDE: "0.5/8",
		PATH: `${LAUNCHER_TABLE}:${join(home, ".local", "bin")}:${ps}:${lsof}:${process.env.PATH ?? ""}`,
		BUN_OPTIONS: `--preload=${join(home, "browser-inventory.ts")}` };
	// The scheduled launchd invocation runs with no --json flag: raw stdout carries the scan record and the pretty result.
	const child = await run([process.execPath, resolve(import.meta.dir, "../../src/cli.ts"), "service", "run", "scratch-reaper"], {
		deadline_s: fixtureDeadlineS(30), cwd: home, env });
	expect(child.rc).toBe(0);
	const lines = new TextDecoder().decode(child.stdout).split("\n").filter(line => line.length > 0);
	// The CEO tick scans this log from the tail for the first line containing "scanComplete" (ceo_tick.py m_jobs).
	const hitIndex = lines.map(line => line.includes('"scanComplete"')).lastIndexOf(true);
	expect(hitIndex).toBeGreaterThanOrEqual(0);
	const record = JSON.parse(lines[hitIndex]!);
	expect(record).toMatchObject({ scanComplete: true, job: "scratch-reaper", overall: "OK" });
	// The pretty result printed after the record names no scanComplete key: a pretty `"scanComplete": true,` line
	// would make the tick's json.loads(line) throw and hide every older scan row.
	const pretty = lines.slice(hitIndex + 1).join("\n");
	expect(pretty).not.toMatch(/^\s*"scanComplete"\s*:/m);
	expect(JSON.parse(pretty)).toMatchObject({ overall: "OK", job: "scratch-reaper" });
}, fixtureDeadlineS(30) * 1000);

test("TICKSCANREC1 planted negative: a run stopped before its planned slice finishes scans incomplete", () => {
	const home = agentTmp("scratch-scan-deadline");
	const root = agentTmp("scratch-scan-deadline-root");
	process.env.OMP_KIT_SCRATCH_ROOTS = root;
	const dir = sessionDir(root, "waiting", deadPid());
	writeFileSync(join(dir, ".owner"), ownerText({
		pid: String(Number(dir.split(".").at(-1))), process_start: "Thu Jan  1 00:00:00 1970", label: "waiting",
		repo: world.repo, created_at: "2026-10-01T00:00:00Z", argv0: "test",
	}));
	const deps = { liveness: defaultLiveness(), run: () => ({ code: 1, stdout: "", stderr: "" }) };
	// Past the deadline before the walk starts: no row of the planned slice is judged, the run is incomplete.
	const stopped = applyScratch(home, { ...deps, home, deadlineMs: Date.now() - 1 });
	expect(stopped.scanComplete).toBe(false);
	// Control: the same census with time left finishes its slice and records complete.
	const complete = applyScratch(home, { ...deps, home });
	expect(complete.scanComplete).toBe(true);
});

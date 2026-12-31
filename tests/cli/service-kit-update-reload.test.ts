import { afterAll, afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { installService, KNOWN_JOBS, launchdCrashLooping, launchdReloadRequired, parseLaunchctlPrint, renderLaunchdPlist, type ServiceRunner } from "../../src/service.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS, mutableFixtureRoot } from "./fixture-process.ts";

const AGENT_TMP = mutableFixtureRoot(join(import.meta.dir, "../../var/agent-tmp"));
const TEST_NS = `com.omp-kit.test.reload${Math.random().toString(36).slice(2, 8)}`;
const UPDATE_ENV = { OMP_KIT_UPDATE_ENABLED: "1", OMP_KIT_UPDATE_POLL: "github", OMP_KIT_UPDATE_REPO: "o/r", OMP_KIT_TEST_LABEL_NAMESPACE: TEST_NS };
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
afterAll(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fakeLaunchctlScript(): string {
	return `#!/bin/sh
state="$HOME/fixture-launchctl"
case "$1" in
  print-disabled) printf 'disabled services = {\\n}\\n' ;;
  print)
    if [ -f "$state/loaded" ]; then
      printf 'path = %s\\nstate = %s\\nruns = %s\\nlast exit code = %s\\n' "$(cat "$state/path")" "$(cat "$state/state")" "$(cat "$state/runs")" "$(cat "$state/last")"
    else
      echo 'Could not find service' >&2; exit 113
    fi ;;
  bootout) rm -f "$state/loaded"; echo bootout >> "$state/calls"; exit 0 ;;
  bootstrap)
    mkdir -p "$state"
    printf '%s\\n' "$3" > "$state/path"
    printf 'running\\n' > "$state/state"
    printf '1\\n' > "$state/runs"
    printf '0\\n' > "$state/last"
    touch "$state/loaded"
    echo bootstrap >> "$state/calls"; exit 0 ;;
  enable|disable) echo "$1" >> "$state/calls"; exit 0 ;;
  *) exit 72 ;;
esac
`;
}

function fixture(): { home: string; release: string } {
	const home = ownedTmp("reload", { root: AGENT_TMP }).path;
	roots.push(home);
	const stable = join(home, ".local", "bin", "omp-kit");
	mkdirSync(dirname(stable), { recursive: true });
	writeFileSync(stable, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	chmodSync(stable, 0o755);
	const prefix = join(home, ".local", "opt", "omp-kit");
	const release = join(prefix, "releases", "0.2.242", "bin", "omp-kit");
	mkdirSync(dirname(release), { recursive: true });
	writeFileSync(release, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	chmodSync(release, 0o755);
	mkdirSync(join(prefix, "bin"), { recursive: true });
	// The stable symlink launchd jobs select; ensureServiceLauncher copies its target.
	symlinkSync("../releases/0.2.242/bin/omp-kit", join(prefix, "bin", "omp-kit"));
	mkdirSync(join(home, "fixture-bin"));
	const shim = join(home, "fixture-bin", "launchctl");
	writeFileSync(shim, fakeLaunchctlScript(), { mode: 0o755 });
	chmodSync(shim, 0o755);
	mkdirSync(join(home, "fixture-launchctl"), { recursive: true });
	return { home, release };
}

function cli(args: string[], home: string, extraEnv: Record<string, string> = {}) {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	Object.assign(env, { HOME: home, XDG_STATE_HOME: join(home, ".local", "state"), OMP_KIT_LOAD_OVERRIDE: "0/1", ...extraEnv });
	for (const key of ["OMP", "OMP_BIN", "OMP_PATH", "OMP_SRC"]) delete env[key];
	env.PATH = `${join(home, "fixture-bin")}:${extraEnv.PATH ?? process.env.PATH ?? ""}`;
	const child = runSync([process.execPath, resolve(import.meta.dir, "../../src/cli.ts"), ...args, "--json"], { deadline_s: fixtureDeadlineS(30), cwd: home, env });
	const decoder = new TextDecoder();
	return { code: child.rc ?? 1, envelope: JSON.parse(decoder.decode(child.stdout)), stderr: decoder.decode(child.stderr) };
}

function fakeDir(home: string): string { return join(home, "fixture-launchctl"); }
function clearCalls(home: string): void { rmSync(join(fakeDir(home), "calls"), { force: true }); }
function readCalls(home: string): string[] {
	try { return readFileSync(join(fakeDir(home), "calls"), "utf8").split("\n").filter(Boolean); } catch { return []; }
}

test("launchdReloadRequired reloads on changed launcher or crash loop, not an unchanged healthy job", () => {
	const healthy = parseLaunchctlPrint("path = /x\nstate = running\npid = 42\nruns = 1\nlast exit code = 0\n");
	const crashing = parseLaunchctlPrint("path = /x\nstate = spawn scheduled\nruns = 391\nlast exit code = 78\n");
	expect(launchdCrashLooping(healthy)).toBe(false);
	expect(launchdCrashLooping(crashing)).toBe(true);
	expect(launchdReloadRequired(false, healthy)).toBe(false);
	expect(launchdReloadRequired(true, healthy)).toBe(true);
	expect(launchdReloadRequired(false, crashing)).toBe(true);
});

test.skipIf(process.platform !== "darwin")("changed launcher bytes reload an otherwise identical healthy loaded kit-update job", () => {
	const f = fixture();
	const first = cli(["service", "install", "kit-update", "--apply", "--yes"], f.home, UPDATE_ENV);
	expect(first.code, JSON.stringify(first.envelope.errors)).toBe(0);
	expect(first.envelope.data.changed).toBe(true);
	const launcher = join(f.home, ".local", "opt", "omp-kit", "service", "omp-kit-svc");
	writeFileSync(launcher, "stale-launcher-bytes\n", { mode: 0o755 });
	clearCalls(f.home);
	const second = cli(["service", "install", "kit-update", "--apply", "--yes"], f.home, UPDATE_ENV);
	expect(second.code, JSON.stringify(second.envelope.errors)).toBe(0);
	expect(second.envelope.data.changed).toBe(true);
	expect(readFileSync(launcher, "utf8")).not.toBe("stale-launcher-bytes\n");
	const calls = readCalls(f.home);
	expect(calls).toContain("bootout");
	expect(calls).toContain("bootstrap");
	expect(calls.indexOf("bootout")).toBeLessThan(calls.lastIndexOf("bootstrap"));
}, fixtureDeadlineS(20) * 1000);

test.skipIf(process.platform !== "darwin")("service doctor --fix reloads a crash-looping loaded kit-update job despite an identical plist", () => {
	const f = fixture();
	const first = cli(["service", "install", "kit-update", "--apply", "--yes"], f.home, UPDATE_ENV);
	expect(first.code, JSON.stringify(first.envelope.errors)).toBe(0);
	const state = fakeDir(f.home);
	writeFileSync(join(state, "state"), "spawn scheduled\n");
	writeFileSync(join(state, "runs"), "391\n");
	writeFileSync(join(state, "last"), "78\n");
	clearCalls(f.home);
	const fixed = cli(["service", "doctor", "kit-update", "--fix", "--apply", "--yes"], f.home, UPDATE_ENV);
	expect(fixed.envelope.data.fixed).toBeGreaterThanOrEqual(1);
	const calls = readCalls(f.home);
	expect(calls).toContain("bootout");
	expect(calls).toContain("bootstrap");
	expect(readFileSync(join(state, "state"), "utf8").trim()).toBe("running");
}, fixtureDeadlineS(20) * 1000);

test.skipIf(process.platform !== "darwin")("unchanged healthy loaded kit-update job stays a no-op for install and doctor --fix", () => {
	const f = fixture();
	const first = cli(["service", "install", "kit-update", "--apply", "--yes"], f.home, UPDATE_ENV);
	expect(first.code, JSON.stringify(first.envelope.errors)).toBe(0);
	clearCalls(f.home);
	const second = cli(["service", "install", "kit-update", "--apply", "--yes"], f.home, UPDATE_ENV);
	expect(second.code, JSON.stringify(second.envelope.errors)).toBe(0);
	expect(second.envelope.data).toMatchObject({ changed: false, detail: "Identical bytes and loaded; no-op." });
	expect(readCalls(f.home)).toEqual([]);
	const doctor = cli(["service", "doctor", "kit-update", "--fix", "--apply", "--yes"], f.home, UPDATE_ENV);
	expect(doctor.envelope.data.fixed).toBe(0);
	expect(readCalls(f.home)).toEqual([]);
}, fixtureDeadlineS(20) * 1000);

test("portable installService reloads on changed launcher or crash loop and stays no-op when healthy", () => {
	const home = ownedTmp("reload-direct", { root: AGENT_TMP }).path;
	roots.push(home);
	const savedXdg = process.env.XDG_STATE_HOME;
	process.env.XDG_STATE_HOME = join(home, ".local", "state");
	try {
		const job = KNOWN_JOBS["kit-update"]!;
		const launcher = join(home, ".local", "bin", "omp-kit");
		const dest = join(home, "Library", "LaunchAgents", `${job.label}.plist`);
		const rendered = renderLaunchdPlist(home, job, launcher, null).text;
		const healthy = parseLaunchctlPrint(`path = ${dest}\nstate = running\npid = 7\nruns = 1\nlast exit code = 0\n`);
		const crashed = parseLaunchctlPrint(`path = ${dest}\nstate = spawn scheduled\nruns = 391\nlast exit code = 78\n`);
		const runner = (calls: string[][]): ServiceRunner => args => {
			calls.push([...args]);
			if (args[0] === "launchctl" && args[1] === "print")
				return { code: 0, stdout: `path = ${dest}\nstate = running\npid = 7\nruns = 1\nlast exit code = 0\n`, stderr: "" };
			return { code: 0, stdout: "", stderr: "" };
		};
		const noopCalls: string[][] = [];
		const noop = installService(home, job, launcher, null, { path: dest, text: rendered }, healthy,
			runner(noopCalls), false, false, launchdReloadRequired(false, healthy));
		expect(noop).toMatchObject({ ok: true, changed: false, detail: "Identical bytes and loaded; no-op." });
		expect(noopCalls.some(args => args[1] === "bootout" || args[1] === "bootstrap")).toBe(false);
		const cases: readonly [string, typeof healthy, boolean][] = [["changed launcher", healthy, true], ["crash loop", crashed, false]];
		for (const [label, print, launcherChanged] of cases) {
			const calls: string[][] = [];
			const reloaded = installService(home, job, launcher, null, { path: dest, text: rendered }, print,
				runner(calls), false, false, launchdReloadRequired(launcherChanged, print));
			expect(reloaded, label).toMatchObject({ ok: true, changed: true });
			const verbs = calls.filter(args => args[0] === "launchctl").map(args => args[1]);
			expect(verbs, label).toContain("bootout");
			expect(verbs, label).toContain("bootstrap");
		}
	} finally {
		if (savedXdg === undefined) delete process.env.XDG_STATE_HOME;
		else process.env.XDG_STATE_HOME = savedXdg;
	}
});

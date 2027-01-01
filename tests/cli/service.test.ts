import { afterAll, afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fixtureLauncherTableBin } from "./launcher-table-fixture.ts";
import { checkService, checkServiceLinux, ciPollerEnvironment, installService, installServiceDisabled, installSystemd, installSystemdDisabled, KNOWN_JOBS, lockedJobCapMs, notifyJobFailure, parseLaunchctlPrint, planInstall, plistDiff, queryPrint, renderLaunchdPlist, renderSystemdUnits, serviceLabel, systemctlState, systemdTimer, uninstallService, uninstallSystemd, validateLabel, type ServiceJobDef, type ServiceRunResult } from "../../src/service.ts";
import { backupDir, launchdLoaded, superviseScratchJob } from "../../src/service.ts";
import { classifyLastExit } from "../../src/cli.ts";
import { checkPlistContract, checkSystemdContract } from "../../src/service-contract.ts";
import { collectBrowserProcesses } from "../../src/browser-doctor.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { run, runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS, fixtureLoad, mutableFixtureRoot, runFixtureAsync } from "./fixture-process.ts";
import { pollUntil } from "../../src/kitlib/poll.ts";
import { createHash } from "node:crypto";
import { defaultLiveness } from "../../src/scratch.ts";
// Fresh clones have no var/agent-tmp; ownedTmp below requires its root to exist. The root must also
// pin by birth time and host a FIFO: an ovnfs checkout's mount does neither, so a repo-local fixture
// there fails on the checkout's filesystem instead of the code under test.
const AGENT_TMP = mutableFixtureRoot(join(import.meta.dir, "../../var/agent-tmp"));

// Every CLI spawn below inherits this namespace, so even real launchctl calls address
// test-only labels: an isolated HOME does not isolate the per-uid launchd domain. Save whatever the
// process started with: bun shares one process across test files, and a file that maps a job label
// through serviceLabel() would see this file's namespace and misread a host-disabled job.
const savedLabelNamespace = process.env.OMP_KIT_TEST_LABEL_NAMESPACE;
const testNamespace = `com.omp-kit.test.s1${Math.random().toString(36).slice(2, 10)}`;
process.env.OMP_KIT_TEST_LABEL_NAMESPACE = testNamespace;
const testLabel = `${testNamespace}.omp-watch`;
// Same for the host process table: every `service run` below sees only this file's own launchers.
const LAUNCHER_TABLE = fixtureLauncherTableBin();

const job: ServiceJobDef = { name: "omp-watch", label: "com.omp-kit.omp-watch", kind: "watch", intervalSeconds: 0 };
const intervalJob = KNOWN_JOBS["scratch-reaper"]!;
const savedXdgStateHome = process.env.XDG_STATE_HOME;
const savedTmuxTmpDir = process.env.TMUX_TMPDIR;
const SERVICE_TMP_OWNER = "owner=omp-kit\npurpose=service-tmp\nversion=1\n";
function serviceTmpDir(home: string): string {
  return join(home, ".local", "state", "omp-kit", "service-tmp");
}
function seedServiceTmp(home: string): void {
  const dir = serviceTmpDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const owner = join(dir, ".owner");
  writeFileSync(owner, SERVICE_TMP_OWNER, { mode: 0o600 });
  chmodSync(owner, 0o600);
}
function expectPrivateServiceTmp(home: string): void {
  const dir = serviceTmpDir(home);
  expect(existsSync(dir)).toBe(true);
  if (!existsSync(dir)) return;
  expect(statSync(dir).isDirectory()).toBe(true);
  expect(statSync(dir).mode & 0o777).toBe(0o700);
  const owner = join(dir, ".owner");
  expect(existsSync(owner)).toBe(true);
  if (!existsSync(owner)) return;
  expect(statSync(owner).mode & 0o777).toBe(0o600);
  expect(readFileSync(owner, "utf8")).toBe(SERVICE_TMP_OWNER);
}
const roots: string[] = [];
afterAll(() => {
  if (savedLabelNamespace === undefined) delete process.env.OMP_KIT_TEST_LABEL_NAMESPACE;
  else process.env.OMP_KIT_TEST_LABEL_NAMESPACE = savedLabelNamespace;
});
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (savedXdgStateHome === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = savedXdgStateHome;
  if (savedTmuxTmpDir === undefined) delete process.env.TMUX_TMPDIR;
  else process.env.TMUX_TMPDIR = savedTmuxTmpDir;
});

function fixture(): { home: string; launcher: string; watch: string } {
  const home = ownedTmp("service", { root: AGENT_TMP }).path;
  roots.push(home);
  process.env.XDG_STATE_HOME = join(home, ".local", "state");
  const launcher = join(home, ".local", "bin", "omp-kit");
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  writeFileSync(launcher, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  chmodSync(launcher, 0o755);
  const watch = join(home, "pkg.json");
  writeFileSync(watch, "{}\n");
  return { home, launcher, watch };
}

test("liveset-enforce: fleet-flush service is disabled before its launcher is inspected in report-only", async () => {
  const { home } = fixture();
  const config = join(home, ".config", "omp-kit");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "fleet-liveset.v1.json"), JSON.stringify({ schema_version: 1, enforcement: "report-only", rows: [] }));
  const result = await runFixtureAsync([process.execPath, resolve(import.meta.dir, "../../src/cli.ts"), "service", "run", "fleet-flush", "--json"],
    { cwd: home, env: { ...process.env, HOME: home } });
  expect(result.rc).toBe(2);
  expect(JSON.parse(new TextDecoder().decode(result.stdout)).errors[0].code).toBe("LIVESET_FLUSH_DISABLED");
  expect(existsSync(join(home, ".local", "state", "omp-kit", "fleet-flush.jsonl"))).toBe(false);
});

function runner(calls: string[][], behavior?: (args: readonly string[]) => ServiceRunResult) {
  let disabledLabel: string | undefined;
  return (args: readonly string[]): ServiceRunResult => {
    calls.push([...args]);
    if (args[1] === "disable") {
      disabledLabel = args[2]?.split("/").at(-1);
      return { code: 0, stdout: "", stderr: "" };
    }
    if (args[1] === "print-disabled") return { code: 0,
      stdout: `disabled services = {\n${disabledLabel ? `"${disabledLabel}" => disabled\n` : ""}}\n`, stderr: "" };
    if (behavior) return behavior(args);
    if (args[0] === "plutil") return { code: 0, stdout: "OK", stderr: "" };
    if (args[1] === "bootout") return { code: 0, stdout: "", stderr: "" };
    if (args[1] === "bootstrap") return { code: 0, stdout: "", stderr: "" };
    if (args[1] === "print") return { code: 113, stdout: "", stderr: "Could not find service" };
    return { code: 0, stdout: "", stderr: "" };
  };
}

function healthyPrint(plist: string): string {
  return ["path = " + plist, "state = running", "pid = 123", "runs = 5", "last exit code = 0", ""].join("\n");
}
test("service launchctl query reports loaded state and plist identity", () => {
  const result = queryPrint("com.omp-kit.omp-watch", () => ({
    code: 0,
    stdout: healthyPrint("/Users/test/Library/LaunchAgents/com.omp-kit.omp-watch.plist"),
    stderr: "",
  }));
  expect(result).toMatchObject({
    loaded: true,
    query_ok: true,
    query_error: null,
    path: "/Users/test/Library/LaunchAgents/com.omp-kit.omp-watch.plist",
  });
});

test("service launchctl query distinguishes a missing label from a failed query", () => {
  const absent = queryPrint("com.omp-kit.omp-watch", () => ({
    code: 113,
    stdout: "",
    stderr: "Could not find service",
  }));
  expect(absent).toMatchObject({ loaded: null, query_ok: false, query_error: "LAUNCHCTL_NOT_FOUND_LABEL", path: null });

  const failed = queryPrint("com.omp-kit.omp-watch", () => ({
    code: 113,
    stdout: "",
    stderr: "launchd domain unavailable",
  }));
  expect(failed).toMatchObject({ loaded: null, query_ok: false, query_error: "LAUNCHCTL_EXIT_113", path: null });
});

test("service launchctl query reports parse failure instead of unloaded", () => {
  const result = queryPrint("com.omp-kit.omp-watch", () => ({ code: 0, stdout: "state = running\n", stderr: "" }));
  expect(result).toMatchObject({ loaded: null, query_ok: false, query_error: "LAUNCHCTL_PARSE_FAILED" });
});

// Planted: fleet rows (`service list`, `service status`) read launchd's not-found answer as an
// unloaded job. Read as unknown (null), `loaded === false` was unreachable on macOS, so status never
// reported an unloaded job down and every fleet row's loaded was null.
test("fleet rows read a not-found label as unloaded and any other failed query as unknown (planted)", () => {
  const rowLoaded = (code: number, stdout: string, stderr: string) => launchdLoaded(queryPrint("com.omp-kit.omp-watch", () => ({ code, stdout, stderr })));
  expect(rowLoaded(0, healthyPrint("/Users/test/Library/LaunchAgents/com.omp-kit.omp-watch.plist"), "")).toBe(true);
  expect(rowLoaded(113, "", "Could not find service")).toBe(false);
  expect(rowLoaded(113, "", "launchd domain unavailable")).toBeNull();
  expect(rowLoaded(5, "", "Input/output error")).toBeNull();
  expect(rowLoaded(0, "state = running\n", "")).toBeNull();
});

function healthyInput(home: string, launcher: string, watch: string) {
  seedServiceTmp(home);
  const rendered = renderLaunchdPlist(home, job, launcher, watch).text;
  mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
  writeFileSync(join(home, "Library", "LaunchAgents", `${job.label}.plist`), rendered);
  mkdirSync(join(home, "Library", "Logs", "omp-kit"), { recursive: true, mode: 0o750 });
  chmodSync(join(home, "Library", "Logs", "omp-kit"), 0o750);
  return { home, job, launcher, watch, rendered,
    installed: { path: "x", text: rendered },
    print: parseLaunchctlPrint(healthyPrint(join(home, "Library", "LaunchAgents", `${job.label}.plist`))) };
}

test("labels accept dots and reject spaces and shell metacharacters", () => {
  expect(validateLabel("com.omp-kit.omp-watch")).toBe(true);
  expect(validateLabel("bad label!")).toBe(false);
  expect(validateLabel("x;rm")).toBe(false);
  expect(validateLabel("")).toBe(false);
});

test("rendered plist calls the stable launcher directly with fixed env and watch trigger", () => {
  const { home, launcher, watch } = fixture();
  const text = renderLaunchdPlist(home, job, launcher, watch).text;
  expect(text).toContain(`<string>${launcher}</string>`);
  expect(text).toContain("<string>service</string>");
  expect(text).toContain("<string>run</string>");
  expect(text).not.toContain("/bin/sh -c");
  const expectedPath = [join(home, ".local", "bin"), join(home, ".bun", "bin"), join(home, ".cargo", "bin"),
    "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
  expect(text).toContain(`<string>${expectedPath}</string>`);
  expect(text).toContain(`<string>${watch}</string>`);
  expect(text).toContain("<integer>60</integer>");
});
test("ci-poller persists explicit repo scope in native launchd and systemd definitions", () => {
  const { home, launcher } = fixture();
  const ciJob = KNOWN_JOBS["ci-poller"]!;
  const saved = process.env.OMP_KIT_CI_REPOS;
  process.env.OMP_KIT_CI_REPOS = "JYeswak/omp-kit-companion, JYeswak/zestroku, JYeswak/zestroku";
  try {
    expect(ciPollerEnvironment(ciJob)).toEqual([["OMP_KIT_CI_REPOS", "JYeswak/omp-kit-companion,JYeswak/zestroku"]]);
    expect(renderLaunchdPlist(home, ciJob, launcher, null).text).toContain("<key>OMP_KIT_CI_REPOS</key>\n\t\t<string>JYeswak/omp-kit-companion,JYeswak/zestroku</string>");
    expect(renderSystemdUnits(home, ciJob, launcher, null).service).toContain("Environment=OMP_KIT_CI_REPOS=\"JYeswak/omp-kit-companion,JYeswak/zestroku\"");
  } finally {
    if (saved === undefined) delete process.env.OMP_KIT_CI_REPOS;
    else process.env.OMP_KIT_CI_REPOS = saved;
  }
});

test("planted: ci-poller rejects empty, malformed, and oversized explicit scope", () => {
  const ciJob = KNOWN_JOBS["ci-poller"]!;
  const saved = process.env.OMP_KIT_CI_REPOS;
  try {
    for (const value of ["", "JYeswak/zestroku;rm", "x"]) {
      process.env.OMP_KIT_CI_REPOS = value;
      expect(() => ciPollerEnvironment(ciJob)).toThrow(/CI_REPOS_INVALID/);
    }
    process.env.OMP_KIT_CI_REPOS = "a".repeat(4097);
    expect(() => ciPollerEnvironment(ciJob)).toThrow(/CI_REPOS_INVALID/);
  } finally {
    if (saved === undefined) delete process.env.OMP_KIT_CI_REPOS;
    else process.env.OMP_KIT_CI_REPOS = saved;
  }
});

test("rendered plist uses private service scratch under the XDG state root", () => {
  const { home, launcher, watch } = fixture();
  const text = renderLaunchdPlist(home, job, launcher, watch).text;
  expect(text).toContain(`<key>TMPDIR</key>\n\t\t<string>${serviceTmpDir(home)}</string>`);
  expect(text).toContain(`<key>XDG_STATE_HOME</key>\n\t\t<string>${join(home, ".local", "state")}</string>`);
});

test("launchd no-op install provisions private service scratch with an owner marker", () => {
  const { home, launcher, watch } = fixture();
  const rendered = renderLaunchdPlist(home, job, launcher, watch).text;
  const dest = join(home, "Library", "LaunchAgents", `${job.label}.plist`);
  mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
  writeFileSync(dest, rendered);
  const result = installService(home, job, launcher, watch, { path: dest, text: rendered },
    { loaded: true, path: dest, state: "running", pid: 1, runs: 1, lastExit: 0 }, runner([]));
  expect(result).toMatchObject({ ok: true, changed: false });
  expectPrivateServiceTmp(home);
});

test("rendered plist escapes XML metacharacters in paths", () => {
  const { home, launcher } = fixture();
  const text = renderLaunchdPlist(home, job, launcher, "/pkg/a&b.json").text;
  expect(text).toContain("a&amp;b.json");
  expect(text).not.toContain("a&b.json");
});

test("interval jobs render their configured cadence without run-at-load", () => {
  const { home, launcher } = fixture();
  const text = renderLaunchdPlist(home, intervalJob, launcher, null).text;
  expect(text).toContain("<key>StartInterval</key>");
  expect(text).toContain("<integer>21600</integer>");
  expect(text).toContain("<key>RunAtLoad</key>\n\t<false/>");
  expect(text).not.toContain("WatchPaths");
});
test("fleet-lessons is a six-hour interval without run-at-load", () => {
  expect(Object.hasOwn(KNOWN_JOBS, "fleet-lessons")).toBe(true);
  const job = KNOWN_JOBS["fleet-lessons"]!;
  expect(job).toMatchObject({ kind: "interval", intervalSeconds: 21600, runAtLoad: false });
  const { home, launcher } = fixture();
  const plist = renderLaunchdPlist(home, job, launcher, null).text;
  expect(plist).toContain("<string>fleet-lessons</string>");
  expect(plist).toContain("<integer>21600</integer>");
  const units = renderSystemdUnits(home, job, launcher, null);
  expect(units.service).toContain("service run fleet-lessons");
  expect(systemdTimer(job)).toContain("OnUnitActiveSec=21600s");
});

test("systemd scratch timer repeats at the configured interval without a boot start", () => {
  const timer = systemdTimer(intervalJob);
  expect(timer).not.toContain("OnBootSec=0");
  expect(timer).toContain("OnUnitActiveSec=21600s");
  expect(timer).not.toContain("OnCalendar=daily");
});


test("rendered plist passes plutil -lint on macOS", () => {
  if (process.platform !== "darwin") {
    console.info("skip: plutil exists only on macOS");
    return;
  }
  const { home, launcher, watch } = fixture();
  const rendered = renderLaunchdPlist(home, job, launcher, watch);
  const file = join(home, "lint.plist");
  writeFileSync(file, rendered.text);
  const lint = Bun.spawnSync(["plutil", "-lint", file], { stdout: "pipe", stderr: "pipe" });
  expect(lint.exitCode).toBe(0);
});

test("identical plists diff empty; drifted plists diff both ways", () => {
  const { home, launcher, watch } = fixture();
  const text = renderLaunchdPlist(home, job, launcher, watch).text;
  expect(plistDiff(text, text)).toEqual([]);
  expect(plistDiff(text, text.replace("ThrottleInterval", "Other"))).not.toEqual([]);
});

test("launchctl print parses state, pid, runs and last exit", () => {
  const parsed = parseLaunchctlPrint("path = /x.plist\nstate = running\npid = 123\nruns = 5\nlast exit code = 0\n");
  expect(parsed).toMatchObject({ loaded: true, path: "/x.plist", state: "running", pid: 123, runs: 5, lastExit: 0 });
  expect(parseLaunchctlPrint("").loaded).toBe(false);
});

test("install is a no-op without touching launchctl when bytes match and the job is loaded", () => {
  const { home, launcher, watch } = fixture();
  const rendered = renderLaunchdPlist(home, job, launcher, watch).text;
  const calls: string[][] = [];
  const print = parseLaunchctlPrint(healthyPrint(join(home, "Library", "LaunchAgents", `${job.label}.plist`)));
  const result = installService(home, job, launcher, watch, { path: "x", text: rendered }, print, runner(calls));
  expect(result).toMatchObject({ ok: true, changed: false, backup: null });
  expect(calls).toEqual([]);
});

test("install backs up replaced bytes and runs bootout, bootstrap and verify in order", () => {
  const { home, launcher, watch } = fixture();
  const calls: string[][] = [];
  const run = runner(calls, args => {
    if (args[1] === "print") return { code: 0, stdout: healthyPrint(join(home, "Library", "LaunchAgents", `${job.label}.plist`)), stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  });
  const old = renderLaunchdPlist(home, job, launcher, watch).text.replace("ThrottleInterval", "Other");
  const result = installService(home, job, launcher, watch, { path: "x", text: old }, { loaded: false, path: null, state: null, pid: null, runs: null, lastExit: null }, run);
  expect(result.ok).toBe(true);
  expect(result.changed).toBe(true);
  expect(result.backup).toContain("service-backups");
  expect(readFileSync(result.backup!, "utf8")).toBe(old);
	expect(calls.map(call => call[1])).toEqual(["print-disabled", "bootout", "-lint", "bootstrap", "print"]);
});

test("install boots out with a single domain/label target", () => {
  const { home, launcher, watch } = fixture();
  const calls: string[][] = [];
  const run = runner(calls, args => {
    if (args[1] === "print") return { code: 0, stdout: healthyPrint(join(home, "Library", "LaunchAgents", `${job.label}.plist`)), stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  });
  const result = installService(home, job, launcher, watch, null, { loaded: false, path: null, state: null, pid: null, runs: null, lastExit: null }, run);
  expect(result.ok).toBe(true);
  // Separate domain and label arguments fail with exit 5; launchctl wants one target.
  const bootouts = calls.filter(call => call[1] === "bootout");
  expect(bootouts.length).toBeGreaterThan(0);
  for (const call of bootouts) expect(call).toHaveLength(3);
});

test("install unloads before replacing bytes so launchd never sees a hot swap", () => {
  const { home, launcher, watch } = fixture();
  const calls: string[][] = [];
  let bytesAtBootout: string | null = null;
  const run = runner(calls, args => {
    if (args[1] === "bootout") bytesAtBootout = readFileSync(join(home, "Library", "LaunchAgents", `${job.label}.plist`), "utf8");
    if (args[1] === "print") return { code: 0, stdout: healthyPrint(join(home, "Library", "LaunchAgents", `${job.label}.plist`)), stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  });
	const old = renderLaunchdPlist(home, job, launcher, watch).text.replace("ThrottleInterval", "Other");
	mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
	writeFileSync(join(home, "Library", "LaunchAgents", `${job.label}.plist`), old);
  const result = installService(home, job, launcher, watch, { path: "x", text: old }, { loaded: true, path: join(home, "Library", "LaunchAgents", `${job.label}.plist`), state: "running", pid: 1, runs: 1, lastExit: 0 }, run);
  expect(result.ok).toBe(true);
  expect(bytesAtBootout).toBe(old);
});

test("disabled install writes Disabled bytes, disables, and never bootstraps or enables", () => {
  const { home, launcher } = fixture();
  const job = { ...KNOWN_JOBS["pipeline-serve"]!, program: { argv: [launcher, "pipeline", "serve", "--once", "--repo", "/r"], cwd: home } };
  const calls: string[][] = [];
  const result = installServiceDisabled(home, job, launcher, null, null,
    { loaded: false, path: null, state: null, pid: null, runs: null, lastExit: null }, runner(calls));
  expect(result.ok).toBe(true);
  expect(result.changed).toBe(true);
  const text = readFileSync(join(home, "Library", "LaunchAgents", `${job.label}.plist`), "utf8");
  expect(text).toContain("<key>Disabled</key>");
  const verbs = calls.map(call => call[1]);
  expect(verbs).toContain("disable");
  expect(verbs).not.toContain("bootstrap");
  expect(verbs).not.toContain("enable");
});

test("disabled install is a no-op when Disabled bytes match and the label is already disabled", () => {
  const { home, launcher } = fixture();
  const job = { ...KNOWN_JOBS["pipeline-serve"]!, program: { argv: [launcher, "pipeline", "serve", "--once", "--repo", "/r"], cwd: home } };
  const calls: string[][] = [];
  const run = runner(calls);
  const absent = { loaded: false, path: null, state: null, pid: null, runs: null, lastExit: null };
  const first = installServiceDisabled(home, job, launcher, null, null, absent, run);
  expect(first.ok).toBe(true);
  const installed = { path: join(home, "Library", "LaunchAgents", `${job.label}.plist`), text: readFileSync(join(home, "Library", "LaunchAgents", `${job.label}.plist`), "utf8") };
  calls.length = 0;
  const second = installServiceDisabled(home, job, launcher, null, installed, absent, run);
  expect(second).toMatchObject({ ok: true, changed: false });
  // Only the disabled-state read; no bootout, lint, write or disable.
  expect(calls.map(call => call[1])).toEqual(["print-disabled"]);
});

test("systemd disabled install writes units, disables, and never enables or starts", () => {
  const { home, launcher } = fixture();
  const job = { ...KNOWN_JOBS["pipeline-serve"]!, program: { argv: [launcher, "pipeline", "serve", "--once", "--repo", "/r"], cwd: home } };
  const units = renderSystemdUnits(home, job, launcher, null);
  const calls: string[][] = [];
  const run = runner(calls, args => {
    if (args[2] === "is-enabled") return { code: 1, stdout: "disabled", stderr: "" };
    if (args[2] === "is-active") return { code: 3, stdout: "inactive", stderr: "" };
    if (args[2] === "show") return { code: 1, stdout: "", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  });
  const result = installSystemdDisabled(home, job, units, run);
  expect(result.ok).toBe(true);
  expect(result.changed).toBe(true);
  expect(existsSync(join(home, ".config", "systemd", "user", `omp-kit-${job.name}.service`))).toBe(true);
  const subcommands = calls.filter(call => call[0] === "systemctl").map(call => call[2]);
  expect(subcommands).toContain("disable");
  expect(subcommands).not.toContain("enable");
  expect(subcommands).not.toContain("restart");
  expect(subcommands).not.toContain("start");
});

test("locked-run cap floors pipeline-serve at six driver deadlines unless overridden", () => {
  const saved = process.env.OMP_KIT_RUN_CAP_MS;
  try {
    delete process.env.OMP_KIT_RUN_CAP_MS;
    // The old interval-fraction formula gave 48 s here and killed a pass mid-bead. The floor is six driver
    // deadlines (PIPELINEDEADLINE1 raised DEFAULT_TIMEOUT_S to 2400 s, so six of them is 4 h).
    expect(lockedJobCapMs({ name: "pipeline-serve", intervalSeconds: 60 })).toBe(14_400_000);
    // Other jobs keep the interval fraction: no behavior change outside pipeline-serve.
    expect(lockedJobCapMs({ name: "close-pass", intervalSeconds: 300 })).toBe(240_000);
    expect(lockedJobCapMs({ name: "loop-close", intervalSeconds: 86400 })).toBe(69_120_000);
    process.env.OMP_KIT_RUN_CAP_MS = "12345";
    expect(lockedJobCapMs({ name: "pipeline-serve", intervalSeconds: 60 })).toBe(12345);
    expect(lockedJobCapMs({ name: "close-pass", intervalSeconds: 300 })).toBe(12345);
  } finally {
    if (saved === undefined) delete process.env.OMP_KIT_RUN_CAP_MS;
    else process.env.OMP_KIT_RUN_CAP_MS = saved;
  }
});

test("install retries bootout plus bootstrap when already loaded", () => {
  const { home, launcher, watch } = fixture();
  const calls: string[][] = [];
  let bootstraps = 0;
  const run = runner(calls, args => {
    if (args[1] === "bootstrap" && bootstraps++ === 0) return { code: 5, stdout: "", stderr: "Bootstrap failed: 5: already loaded" };
    if (args[1] === "print") return { code: 0, stdout: healthyPrint(join(home, "Library", "LaunchAgents", `${job.label}.plist`)), stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  });
  const result = installService(home, job, launcher, watch, null, { loaded: false, path: null, state: null, pid: null, runs: null, lastExit: null }, run);
  expect(result.ok).toBe(true);
  expect(calls.filter(call => call[1] === "bootstrap")).toHaveLength(2);
  expect(calls.filter(call => call[1] === "bootout")).toHaveLength(2);
});

/** INSTALLROLLBACK1 [a]: what is wrong with the backup a rolled-back install reports (empty when it holds). The
 * reported path must be parsed from the detail, equal result.backup, exist, be a file the install had written
 * before its first bootout, and hold the pre-apply plist bytes. */
function reportedBackupProblems(result: { backup: string | null; detail: string }, preApply: string,
  beforeBootout: ReadonlyMap<string, string>): string[] {
  const reported = /\(backup ([^)]+)\)/.exec(result.detail)?.[1] ?? null;
  if (reported === null) return ["no backup path in the detail"];
  const problems: string[] = [];
  if (reported !== result.backup) problems.push(`detail path ${reported} differs from result.backup ${result.backup}`);
  if (!existsSync(reported)) return [...problems, `reported backup ${reported} does not exist`];
  if (!beforeBootout.has(reported)) problems.push(`reported backup ${reported} was not written before bootout`);
  else if (beforeBootout.get(reported) !== preApply) problems.push("backup held other bytes at bootout");
  if (readFileSync(reported, "utf8") !== preApply) problems.push("reported backup bytes differ from the pre-apply plist");
  return problems;
}

// INSTALLROLLBACK1 (ompkit-fp72.120.16.84): a failed install never leaves the job unloaded.
test("INSTALLROLLBACK1: a bootstrap that fails after bootout restores the previous plist and reloads it", () => {
  const { home, launcher, watch } = fixture();
  const calls: string[][] = [];
  const dest = join(home, "Library", "LaunchAgents", `${job.label}.plist`);
  const old = renderLaunchdPlist(home, job, launcher, watch).text.replace("ThrottleInterval", "Other");
  mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
  writeFileSync(dest, old);
  let bootstraps = 0;
  let bytesAtLastBootstrap: string | null = null;
  // The backup dir as the first bootout saw it: path -> bytes.
  const backupsAtBootout = new Map<string, string>();
  let bootouts = 0;
  const run = runner(calls, args => {
    if (args[1] === "bootout" && bootouts++ === 0 && existsSync(backupDir(home)))
      for (const name of readdirSync(backupDir(home))) backupsAtBootout.set(join(backupDir(home), name), readFileSync(join(backupDir(home), name), "utf8"));
    if (args[1] === "bootstrap") {
      bootstraps++;
      bytesAtLastBootstrap = readFileSync(dest, "utf8");
      // first: already loaded (forces the retry path); second: the 2026-11-02 failure; third: the restore succeeds
      if (bootstraps === 1) return { code: 5, stdout: "", stderr: "Bootstrap failed: 5: already loaded" };
      if (bootstraps === 2) return { code: 5, stdout: "", stderr: "Bootstrap failed: 5: Input/output error" };
      return { code: 0, stdout: "", stderr: "" };
    }
    if (args[1] === "print") return bootstraps === 3
      ? { code: 0, stdout: healthyPrint(dest), stderr: "" }
      : { code: 113, stdout: "", stderr: "Could not find service" };
    return { code: 0, stdout: "", stderr: "" };
  });
  const result = installService(home, job, launcher, watch, { path: dest, text: old },
    { loaded: true, path: dest, state: "running", pid: 1, runs: 1, lastExit: 0 }, run);
  expect(result.ok).toBe(false);
  expect(result.detail).toContain("INSTALL_ROLLED_BACK");
  expect(result.detail).toContain("reloaded it");
  expect(readFileSync(dest, "utf8")).toBe(old);
  expect(bytesAtLastBootstrap).toBe(old);
  expect(bootstraps).toBe(3);
  // [a] the reported backup path exists, was written before bootout, and holds the pre-apply plist.
  expect(result.backup).toStartWith(backupDir(home));
  expect(reportedBackupProblems(result, old, backupsAtBootout)).toEqual([]);
  // Mutants: a detail naming a wrong path, no path, or a path written only after bootout each fail the check.
  const wrong = join(backupDir(home), "other.plist");
  expect(reportedBackupProblems({ ...result, detail: result.detail.replace(result.backup ?? "", wrong) }, old, backupsAtBootout).length).toBeGreaterThan(0);
  expect(reportedBackupProblems({ ...result, detail: result.detail.replace(/ \(backup [^)]+\)/, "") }, old, backupsAtBootout)).toEqual(["no backup path in the detail"]);
  writeFileSync(wrong, old);
  expect(reportedBackupProblems({ backup: wrong, detail: result.detail.replace(result.backup ?? "", wrong) }, old, backupsAtBootout))
    .toEqual([`reported backup ${wrong} was not written before bootout`]);
  expect(reportedBackupProblems(result, old.replace("Other", "Changed"), backupsAtBootout).length).toBeGreaterThan(0);
});

test("SVCDISABLED1: generic bootstrap exit 5 cannot prove rollback registration", () => {
  const { home, launcher, watch } = fixture();
  const dest = join(home, "Library", "LaunchAgents", `${job.label}.plist`);
  const old = renderLaunchdPlist(home, job, launcher, watch).text.replace("ThrottleInterval", "Other");
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, old);
  const run = runner([], args => {
    if (args[1] === "bootstrap") return { code: 5, stdout: "", stderr: "Bootstrap failed: 5: Input/output error" };
    if (args[1] === "print") return { code: 113, stdout: "", stderr: "Could not find service" };
    return { code: 0, stdout: "", stderr: "" };
  });
  const result = installService(home, job, launcher, watch, { path: dest, text: old },
    { loaded: false, path: null, state: null, pid: null, runs: null, lastExit: null }, run);
  expect(result.ok).toBe(false);
  expect(readFileSync(dest, "utf8")).toBe(old);
  expect(result.detail).toContain("previous unloaded state confirmed; no reload attempted");
  expect(result.detail).not.toContain("reloaded it");
});

test("WATCHREGISTRY1 leaves previously unloaded watch unloaded after the exact registration is refused", () => {
  const { home, launcher, watch } = fixture();
  const dest = join(home, "Library", "LaunchAgents", `${job.label}.plist`);
  const old = renderLaunchdPlist(home, job, launcher, watch).text.replace("ThrottleInterval", "Other");
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, old);
  const bootstrapped: string[] = [];
  const run = runner([], args => {
    if (args[1] === "bootstrap") {
      bootstrapped.push(args.at(-1)!);
      // A later bootstrap of the old file could succeed; rollback must not attempt it.
      if (bootstrapped.length === 1) {
        return { code: 4, stdout: "", stderr: `REFUSED: launchctl bootstrap of unregistered plist, label ${job.label}` };
      }
    }
    if (args[1] === "print") return bootstrapped.length > 1
      ? { code: 0, stdout: healthyPrint(dest), stderr: "" }
      : { code: 113, stdout: "", stderr: "Could not find service" };
    return { code: 0, stdout: "", stderr: "" };
  });
  const result = installService(home, job, launcher, watch, { path: dest, text: old }, queryPrint(job.label, run), run);
  expect(result.ok).toBe(false);
  expect(result.detail).toContain("bootstrap of unregistered plist");
  expect(bootstrapped).toEqual([dest]);
  expect(launchdLoaded(queryPrint(job.label, run))).toBe(false);
  expect(readFileSync(dest, "utf8")).toBe(old);
});

test("WATCHREGISTRY1 leaves a healthy generation untouched when the label belongs to a foreign plist", () => {
  const { home, launcher, watch } = fixture();
  const dest = join(home, "Library", "LaunchAgents", `${job.label}.plist`);
  const foreignPath = join(home, "other", `${job.label}.plist`);
  const old = renderLaunchdPlist(home, job, launcher, watch).text;
  mkdirSync(dirname(dest), { recursive: true });
  mkdirSync(dirname(foreignPath), { recursive: true });
  writeFileSync(dest, old);
  writeFileSync(foreignPath, old);
  const print = queryPrint(job.label, () => ({ code: 0, stdout: healthyPrint(foreignPath), stderr: "" }));
  const result = installService(home, job, launcher, watch, { path: dest, text: old }, print,
    () => { throw new Error("foreign label must not be operated on"); });
  expect(result).toMatchObject({ ok: false, changed: false, backup: null, error: "LABEL_LOADED_ELSEWHERE" });
  expect(readFileSync(dest, "utf8")).toBe(old);
  expect(readFileSync(foreignPath, "utf8")).toBe(old);
});

test("INSTALLROLLBACK1: the retry bootstrap waits until the old label reads absent", () => {
  const { home, launcher, watch } = fixture();
  const calls: string[][] = [];
  let bootstraps = 0;
  let printsBeforeRetry = 0;
  let lingering = 2;
  const run = runner(calls, args => {
    if (args[1] === "bootstrap" && bootstraps++ === 0) return { code: 5, stdout: "", stderr: "Bootstrap failed: 5: already loaded" };
    if (args[1] === "print" && bootstraps === 1) {
      printsBeforeRetry++;
      if (lingering-- > 0) return { code: 0, stdout: healthyPrint(join(home, "Library", "LaunchAgents", `${job.label}.plist`)), stderr: "" };
      return { code: 113, stdout: "", stderr: "Could not find service" };
    }
    if (args[1] === "print") return { code: 0, stdout: healthyPrint(join(home, "Library", "LaunchAgents", `${job.label}.plist`)), stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  });
  const result = installService(home, job, launcher, watch, null, { loaded: false, path: null, state: null, pid: null, runs: null, lastExit: null }, run);
  expect(result.ok).toBe(true);
  expect(printsBeforeRetry).toBe(3);
});

test("uninstall on an absent job reports already_absent without a write", () => {
  const { home } = fixture();
  const calls: string[][] = [];
  const result = uninstallService(home, job, runner(calls), false);
  expect(result).toMatchObject({ ok: true, changed: false, alreadyAbsent: true });
  expect(calls.map(call => call[1])).toEqual(["print"]);
});

test("uninstall moves the plist into the backup dir outside LaunchAgents", () => {
  const { home, launcher, watch } = fixture();
  const calls: string[][] = [];
  const run = runner(calls, args => {
    if (args[1] === "print") return { code: 0, stdout: healthyPrint(join(home, "Library", "LaunchAgents", `${job.label}.plist`)), stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  });
  const installed = installService(home, job, launcher, watch, null, { loaded: false, path: null, state: null, pid: null, runs: null, lastExit: null }, run);
  expect(installed.ok).toBe(true);
  const dest = join(home, "Library", "LaunchAgents", `${job.label}.plist`);
  const removed = uninstallService(home, job, runner(calls), false);
  expect(removed.ok).toBe(true);
  expect(removed.backup).toContain("service-backups");
  expect(() => readFileSync(dest, "utf8")).toThrow();
  expect(readFileSync(removed.backup!, "utf8")).toContain(job.label);
  expect(calls.some(call => call[1] === "disable" && call[2]?.endsWith(`/${job.label}`))).toBe(true);
});

const stickyScenarios = ["reinstall clears disabled label", "uninstall survives refresh with the label disabled"] as const;
test.each(stickyScenarios)("SVCUNINSTALLSTICKY1 %s", (scenario: typeof stickyScenarios[number]) => {
  const { home, launcher, watch } = fixture();
  const dest = join(home, "Library", "LaunchAgents", `${testLabel}.plist`);
  const candidate = { ...job, label: testLabel };
  const uninstallFirst = scenario === "uninstall survives refresh with the label disabled";
  let disabled = !uninstallFirst;
  let loaded = uninstallFirst;
  if (uninstallFirst) {
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, renderLaunchdPlist(home, candidate, launcher, watch).text);
  }
  const run = (argv: readonly string[]): ServiceRunResult => {
    switch (argv[1]) {
      case "print-disabled":
        return { code: 0, stdout: `disabled services = {\n "${testLabel}" => ${disabled ? "disabled" : "enabled"}\n}\n`, stderr: "" };
      case "disable":
        expect(argv[2]?.endsWith(`/${testLabel}`)).toBe(true);
        disabled = true;
        return { code: 0, stdout: "", stderr: "" };
      case "enable":
        expect(argv[2]?.endsWith(`/${testLabel}`)).toBe(true);
        disabled = false;
        return { code: 0, stdout: "", stderr: "" };
      case "bootout":
        loaded = false;
        return { code: 113, stdout: "", stderr: "Could not find service" };
      case "bootstrap":
        if (disabled) return { code: 1, stdout: "", stderr: "Service is disabled" };
        expect(argv[3]).toBe(dest);
        loaded = true;
        return { code: 0, stdout: "", stderr: "" };
      case "print":
        return loaded ? { code: 0, stdout: healthyPrint(dest), stderr: "" }
          : { code: 113, stdout: "", stderr: "Could not find service" };
      default:
        return { code: 0, stdout: "", stderr: "" };
    }
  };
  if (uninstallFirst) {
    const removed = uninstallService(home, candidate, run, false);
    expect(removed).toMatchObject({ ok: true, changed: true, alreadyAbsent: false });
    expect(readFileSync(removed.backup!, "utf8")).toContain(testLabel);
    const refresh = installService(home, candidate, launcher, watch, null, parseLaunchctlPrint(""), run, false, true);
    expect(refresh).toMatchObject({ ok: true, changed: false, skipped: "disabled" });
    expect(disabled).toBe(true);
    expect(loaded).toBe(false);
    expect(existsSync(dest)).toBe(false);
    return;
  }
  const result = installService(home, candidate, launcher, watch, null, parseLaunchctlPrint(""), run);
  expect(result.ok, result.detail).toBe(true);
  expect(disabled).toBe(false);
  expect(loaded).toBe(true);
  expect(readFileSync(dest, "utf8")).toContain(testLabel);
});

test("SVCUNINSTALLSTICKY1 unreadable override leaves a queued refresh untouched", () => {
  const { home, launcher, watch } = fixture();
  const dest = join(home, "Library", "LaunchAgents", `${testLabel}.plist`);
  const attempted: string[] = [];
  const result = installService(home, { ...job, label: testLabel }, launcher, watch, null, parseLaunchctlPrint(""), argv => {
    attempted.push(argv[1]!);
    return { code: 0, stdout: "incomplete overrides", stderr: "" };
  }, false, true);
  expect(result).toMatchObject({ ok: false, changed: false, error: "SERVICE_DISABLED_STATE_UNREADABLE" });
  expect(attempted).toEqual(["print-disabled"]);
  expect(existsSync(dest)).toBe(false);
});

test("a healthy install passes every doctor check", () => {
  const { home, launcher, watch } = fixture();
  const input = healthyInput(home, launcher, watch);
  const byId = Object.fromEntries(checkService(input).map(check => [check.id, check]));
  for (const id of ["plist-present", "plist-valid", "plist-matches-renderer", "binary-resolves", "loaded", "tmpdir-present",
    "last-exit", "crash-loop", "duplicate-jobs", "log-dir-logs", "trigger-target-exists", "scope-sanity"]) {
    expect(byId[id]?.status, id).toBe("PASS");
  }
});

function planted(id: string, mutate: (input: {
  home: string; launcher: string; watch: string | null; rendered: string;
  installed: { path: string; text: string } | null;
}) => void): string {
  const { home, launcher, watch } = fixture();
  const boxed = { home, job, launcher, watch: watch as string | null, rendered: "",
    installed: null as { path: string; text: string } | null };
  mutate(boxed);
  if (!boxed.rendered) boxed.rendered = renderLaunchdPlist(home, job, boxed.launcher, boxed.watch).text;
  if (boxed.installed === null && id !== "plist-present") {
    mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
    writeFileSync(join(home, "Library", "LaunchAgents", `${job.label}.plist`), boxed.rendered);
    boxed.installed = { path: "x", text: boxed.rendered };
  }
  const print = parseLaunchctlPrint(healthyPrint(join(home, "Library", "LaunchAgents", `${job.label}.plist`)));
  const found = checkService({ home: boxed.home, job, launcher: boxed.launcher, watch: boxed.watch, installed: boxed.installed, print, rendered: boxed.rendered }).find(check => check.id === id);
  if (!found) throw new Error(`check ${id} missing`);
  return found.status;
}

test("planted: absent plist fails plist-present", () => {
  expect(planted("plist-present", () => {})).toBe("FAIL");
});
test("planted: mismatched label fails plist-valid", () => {
  expect(planted("plist-valid", boxed => {
    boxed.installed = { path: "x", text: boxed.rendered.replace(job.label, "com.evil.other") };
  })).toBe("FAIL");
});

test("planted: drifted bytes warn on plist-matches-renderer", () => {
  expect(planted("plist-matches-renderer", boxed => {
    boxed.installed = { path: "x", text: boxed.rendered.replace("ThrottleInterval", "Other") };
  })).toBe("WARN");
});

test("planted: missing launcher fails binary-resolves", () => {
  expect(planted("binary-resolves", boxed => { boxed.launcher = join(boxed.home, "nope"); })).toBe("FAIL");
});

test("planted: versioned symlink target warns on binary-resolves", () => {
  expect(planted("binary-resolves", boxed => {
    const target = join(boxed.home, "releases", "v9", "bin", "omp-kit");
    mkdirSync(join(boxed.home, "releases", "v9", "bin"), { recursive: true });
    writeFileSync(target, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    chmodSync(target, 0o755);
    rmSync(boxed.launcher);
    symlinkSync(target, boxed.launcher);
  })).toBe("WARN");
});

test("planted: unloaded job fails loaded", () => {
  const { home, launcher, watch } = fixture();
  const rendered = renderLaunchdPlist(home, job, launcher, watch).text;
  const found = checkService({ home, job, launcher, watch, rendered,
    installed: { path: "x", text: rendered },
    print: { loaded: false, path: null, state: null, pid: null, runs: null, lastExit: null } }).find(check => check.id === "loaded");
  expect(found?.status).toBe("FAIL");
});

test("planted: foreign plist path fails loaded", () => {
  const { home, launcher, watch } = fixture();
  const rendered = renderLaunchdPlist(home, job, launcher, watch).text;
  const found = checkService({ home, job, launcher, watch, rendered,
    installed: { path: "x", text: rendered },
    print: { loaded: true, path: "/tmp/evil.plist", state: "running", pid: 1, runs: 1, lastExit: 0 } }).find(check => check.id === "loaded"); // tempsafe: fake launchctl plist path, never touched on disk
  expect(found?.status).toBe("FAIL");
});

test("planted: nonzero last exit warns on last-exit", () => {
  const { home, launcher, watch } = fixture();
  const rendered = renderLaunchdPlist(home, job, launcher, watch).text;
  const found = checkService({ home, job, launcher, watch, rendered,
    installed: { path: "x", text: rendered },
    print: { loaded: true, path: "x", state: "running", pid: 1, runs: 3, lastExit: 1 } }).find(check => check.id === "last-exit");
  expect(found?.status).toBe("WARN");
});

test("CC14: a running daemon whose previous instance ended on SIGTERM passes last-exit; SIGKILL, not running, or an interval job warns", () => {
  const { home, launcher, watch } = fixture();
  const daemon = KNOWN_JOBS["cc"]!;
  const lastExit = (target: ServiceJobDef, print: { state: string; pid: number | null; lastExit: number }) =>
    checkService({ home, job: target, launcher, watch, rendered: renderLaunchdPlist(home, target, launcher, watch).text,
      installed: { path: "x", text: renderLaunchdPlist(home, target, launcher, watch).text },
      print: { loaded: true, path: "x", runs: 4, ...print } }).find(check => check.id === "last-exit")?.status;
  expect(lastExit(daemon, { state: "running", pid: 6040, lastExit: 143 })).toBe("PASS");
  expect(lastExit(daemon, { state: "running", pid: 6040, lastExit: 137 })).toBe("WARN");
  expect(lastExit(daemon, { state: "spawn scheduled", pid: null, lastExit: 143 })).toBe("WARN");
  expect(lastExit(job, { state: "running", pid: 1, lastExit: 143 })).toBe("WARN");
});

test("SVCSKIP1: exit 4 is a deferred attempt and passes last-exit; a real failure still warns", () => {
  const { home, launcher, watch } = fixture();
  const status = (lastExit: number) => checkService({ home, job, launcher, watch,
    rendered: renderLaunchdPlist(home, job, launcher, watch).text,
    installed: { path: "x", text: renderLaunchdPlist(home, job, launcher, watch).text },
    print: { loaded: true, path: "x", state: "not running", pid: null, runs: 291, lastExit } }).find(check => check.id === "last-exit");
  const deferred = status(4);
  expect(deferred?.status).toBe("PASS");
  expect(deferred?.message).toContain("deferred");
  expect(deferred?.message).toContain("no mutation ran");
  // Planted negative: the same row with a body failure must still warn, or the skip would mask it.
  expect(status(1)?.status).toBe("WARN");
  expect(status(0)?.status).toBe("PASS");
});

test("SVCSKIP1: a job running its own program keeps its own exit meanings - autocut exit 4 is a failure, not a skip", () => {
  // The deferred contract belongs to the kit's supervising launcher. A job whose own argv is rendered directly
  // never goes through it, and scripts/autocut.sh documents 4 as "refused or failed" - reading that as a skip
  // reported a failed release cut as OK.
  const { home, launcher, watch } = fixture();
  // A configured program (autocut carries its commandConfigKey) is what renderLaunchdPlist puts in ProgramArguments.
  const directEntry = join(home, "releases", "1.0.0", "scripts", "autocut-entry.sh"); const direct: ServiceJobDef = { ...KNOWN_JOBS["autocut"]!, program: { argv: [directEntry, "run", "--repo", home], cwd: home } };
  const directText = renderLaunchdPlist(home, direct, launcher, watch).text;
  // Planted renderer check: the direct fixture really installs its own argv, not the supervising launcher.
  expect(directText).toContain(`<string>${directEntry}</string>`);
  expect(renderLaunchdPlist(home, job, launcher, watch).text).not.toContain(`<string>${directEntry}</string>`);
  const row = (target: ServiceJobDef, lastExit: number) => checkService({ home, job: target, launcher, watch,
    rendered: renderLaunchdPlist(home, target, launcher, watch).text,
    installed: { path: "x", text: renderLaunchdPlist(home, target, launcher, watch).text },
    print: { loaded: true, path: "x", state: "not running", pid: null, runs: 252, lastExit } }).find(check => check.id === "last-exit");
  expect(row(direct, 4)?.status).toBe("WARN");
  // A kit-supervised job on the same exit keeps the deferred PASS the fix is for.
  expect(row(job, 4)?.status).toBe("PASS");
});

test("SVCSKIP1: the last-exit class comes from the exit code alone, and a direct-program job keeps exit 4 as failed", () => {
  expect(classifyLastExit(1)).toBe("failed");
  expect(classifyLastExit(3)).toBe("failed");
  expect(classifyLastExit(4)).toBe("deferred");
  expect(classifyLastExit(0)).toBe("ok");
  expect(classifyLastExit(null)).toBe("unknown");
  expect(classifyLastExit(4, true)).toBe("failed");
  expect(classifyLastExit(0, true)).toBe("ok");
});

test("planted: spawn-scheduled flood fails crash-loop", () => {
  const { home, launcher, watch } = fixture();
  const rendered = renderLaunchdPlist(home, job, launcher, watch).text;
  const found = checkService({ home, job, launcher, watch, rendered,
    installed: { path: "x", text: rendered },
    print: { loaded: true, path: "x", state: "spawn scheduled", pid: null, runs: 30966, lastExit: 2 } }).find(check => check.id === "crash-loop");
  expect(found?.status).toBe("FAIL");
});

test("planted: second label on the same binary fails duplicate-jobs", () => {
  const { home, launcher, watch } = fixture();
  const input = healthyInput(home, launcher, watch);
  writeFileSync(join(home, "Library", "LaunchAgents", "com.omp-kit.shadow.plist"),
    renderLaunchdPlist(home, { ...job, label: "com.omp-kit.shadow" }, launcher, watch).text.replace(job.label, "com.omp-kit.shadow"));
  const found = checkService(input).find(check => check.id === "duplicate-jobs");
  expect(found?.status).toBe("FAIL");
});

test("planted: stale bak sibling fails duplicate-jobs", () => {
  const { home, launcher, watch } = fixture();
  const input = healthyInput(home, launcher, watch);
  writeFileSync(join(home, "Library", "LaunchAgents", `${job.label}.plist.bak-1`), "stale\n");
  const found = checkService(input).find(check => check.id === "duplicate-jobs");
  expect(found?.status).toBe("FAIL");
});

test("planted: foreign disabled file passes duplicate-jobs", () => {
  const { home, launcher, watch } = fixture();
  const input = healthyInput(home, launcher, watch);
  writeFileSync(join(home, "Library", "LaunchAgents", "ai.example.other.plist.DISABLED-duplicate-server-20260830T141426Z"), "foreign\n");
  const found = checkService(input).find(check => check.id === "duplicate-jobs");
  expect(found?.status).toBe("PASS");
});

test("planted: oversized own log warns on log-dir-logs", () => {
  const { home, launcher, watch } = fixture();
  const input = healthyInput(home, launcher, watch);
  const big = join(home, "Library", "Logs", "omp-kit", `${job.name}.err.log`);
  writeFileSync(big, "x");
  truncateSync(big, 51 * 1024 * 1024);
  const found = checkService(input).find(check => check.id === "log-dir-logs");
  expect(found?.status).toBe("WARN");
});

test("planted: unknown watch target fails trigger-target-exists", () => {
  const { home, launcher } = fixture();
  const rendered = renderLaunchdPlist(home, job, launcher, null).text;
  const found = checkService({ home, job, launcher, watch: null, rendered,
    installed: { path: "x", text: rendered },
    print: { loaded: true, path: "x", state: "running", pid: 1, runs: 1, lastExit: 0 } }).find(check => check.id === "trigger-target-exists");
  expect(found?.status).toBe("FAIL");
});

test("planted: a matching launchd plist without TMPDIR fails tmpdir-present", () => {
  const { home, launcher, watch } = fixture();
  const rendered = renderLaunchdPlist(home, job, launcher, watch).text
    .replace(/\t<key>TMPDIR<\/key>\n\t\t<string>[^<]*<\/string>\n/, "");
  const plistPath = join(home, "Library", "LaunchAgents", `${job.label}.plist`);
  mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
  writeFileSync(plistPath, rendered);
  const checks = checkService({ home, job, launcher, watch, rendered,
    installed: { path: plistPath, text: rendered },
    print: parseLaunchctlPrint(healthyPrint(plistPath)) });
  expect(checks.find(check => check.id === "plist-matches-renderer")?.status).toBe("PASS");
  expect(checks.find(check => check.id === "tmpdir-present")?.status).toBe("FAIL");
});
test("planted: launchd doctor rejects TMPDIR outside private state scratch", () => {
  const { home, launcher, watch } = fixture();
  const input = healthyInput(home, launcher, watch);
  for (const wrong of ["/var/folders/aa/bb/T/omp-kit", "/tmp"]) {
    const installed = { ...input.installed!, text: input.installed!.text.replace(serviceTmpDir(home), wrong) };
    const check = checkService({ ...input, installed }).find(row => row.id === "tmpdir-present");
    expect(check?.status, wrong).toBe("FAIL");
  }
});

test("linux units render service plus path trigger with fixed env", () => {
  const { home, launcher, watch } = fixture();
  const units = renderSystemdUnits(home, job, launcher, watch);
  expect(units.service).toContain(`ExecStart=${launcher} service run omp-watch`);
  expect(units.service).toContain("Environment=PATH=");
  expect(units.path).toContain(`PathChanged=${watch}`);
  expect(units.path).toContain("WantedBy=default.target");
});

test("linux service uses private service scratch under the XDG state root", () => {
  const { home, launcher, watch } = fixture();
  const units = renderSystemdUnits(home, job, launcher, watch);
  expect(units.service).toContain(`Environment=TMPDIR="${serviceTmpDir(home)}"`);
  expect(units.service).toContain(`Environment=XDG_STATE_HOME="${join(home, ".local", "state")}"`);
});

test("linux install is a no-op when bytes match and the trigger is enabled", () => {
  const { home, launcher, watch } = fixture();
  const units = renderSystemdUnits(home, job, launcher, watch);
  const calls: string[][] = [];
  const run = runner(calls, args => {
    if (args[2] === "is-enabled") return { code: 0, stdout: "enabled", stderr: "" };
    if (args[2] === "is-active") return { code: 0, stdout: "active", stderr: "" };
    if (args[2] === "show") return { code: 0, stdout: join(home, ".config", "systemd", "user", `omp-kit-${job.name}.service`) + "\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  });
  const dir = join(home, ".config", "systemd", "user");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `omp-kit-${job.name}.service`), units.service);
  const result = installSystemd(home, job, units, run);
  expect(result).toMatchObject({ ok: true, changed: false });
  expectPrivateServiceTmp(home);
  expect(calls.some(call => call.includes("daemon-reload"))).toBe(false);
});
test("linux interval lifecycle state uses the timer trigger", () => {
  const { home, launcher } = fixture();
  const units = renderSystemdUnits(home, intervalJob, launcher, null);
  const serviceFile = join(home, ".config", "systemd", "user", `omp-kit-${intervalJob.name}.service`);
  const timerUnit = `omp-kit-${intervalJob.name}.timer`;
  const calls: string[][] = [];
  const run = runner(calls, args => {
    if (args[2] === "is-enabled" || args[2] === "is-active") {
      return args[3] === timerUnit
        ? { code: 0, stdout: args[2] === "is-enabled" ? "enabled" : "active", stderr: "" }
        : { code: 1, stdout: "", stderr: "trigger absent" };
    }
    if (args[2] === "show") return { code: 0, stdout: `${serviceFile}\n`, stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  });
  const installed = installSystemd(home, intervalJob, units, run);
  expect(installed.ok).toBe(true);
  const state = systemctlState(intervalJob, run);
  expect(state).toEqual({ enabled: true, active: true, fragmentPath: serviceFile });
  const triggerQueries = calls.filter(call => call[2] === "is-enabled" || call[2] === "is-active").map(call => call[3]);
  expect(triggerQueries.length).toBeGreaterThan(0);
  expect(triggerQueries.every(trigger => trigger === timerUnit)).toBe(true);
  const doctorChecks = checkServiceLinux({
    home, job: intervalJob, launcher, unit: `omp-kit-${intervalJob.name}.service`,
    timer: timerUnit, pathUnit: null, renderedService: units.service, ...state,
  });
  expect(doctorChecks.find(check => check.id === "loaded")?.status).toBe("PASS");
  const watchCalls: string[][] = [];
  systemctlState(job, runner(watchCalls));
  expect(watchCalls.filter(call => call[2] === "is-enabled" || call[2] === "is-active").map(call => call[3]))
    .toEqual([`omp-kit-${job.name}.path`, `omp-kit-${job.name}.path`]);
  expect(readFileSync(join(home, ".config", "systemd", "user", `omp-kit-${intervalJob.name}.timer`), "utf8"))
    .toBe(systemdTimer(intervalJob));
});

test("Linux service status and doctor read interval timer state", () => {
  if (process.platform !== "linux") {
    console.info("skip: systemd CLI integration requires Linux; timer state is covered by the runner test");
    return;
  }
  const { home, launcher } = fixture();
  seedServiceTmp(home);
  const units = renderSystemdUnits(home, intervalJob, launcher, null);
  const unitDir = join(home, ".config", "systemd", "user");
  const serviceFile = join(unitDir, `omp-kit-${intervalJob.name}.service`);
  mkdirSync(unitDir, { recursive: true });
  writeFileSync(serviceFile, units.service);
  writeFileSync(join(unitDir, `omp-kit-${intervalJob.name}.timer`), systemdTimer(intervalJob));
  const fakeBin = join(home, "fake-bin");
  mkdirSync(fakeBin);
  writeFileSync(join(fakeBin, "systemctl"), [
    "#!/bin/sh",
    'printf "%s\\n" "$*" >> "$SYSTEMCTL_LOG"',
    'case "$2" in',
    '  is-enabled|is-active) [ "$3" = "omp-kit-scratch-reaper.timer" ] || exit 1; echo "$2"; exit 0 ;;',
    '  show) printf "%s\\n" "$SYSTEMD_SERVICE_FILE"; exit 0 ;;',
    '  *) exit 0 ;;',
    "esac",
    "",
  ].join("\n"), { mode: 0o755 });
  chmodSync(join(fakeBin, "systemctl"), 0o755);
  const log = join(home, "systemctl.log");
  const env = {
    PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
    SYSTEMCTL_LOG: log,
    SYSTEMD_SERVICE_FILE: serviceFile,
  };
  const status = cli(["service", "status", intervalJob.name], home, env);
  expect(status.code).toBe(0);
  expect(status.envelope.data.status[0]).toMatchObject({ installed: true, loaded: true, state: "active" });
  const doctor = cli(["service", "doctor", intervalJob.name], home, env);
  expect(doctor.code).toBe(0);
  expect(doctor.envelope.data.checks.find((check: { id: string }) => check.id === "loaded")?.status).toBe("PASS");
  const triggerCalls = readFileSync(log, "utf8").trim().split("\n").map(call => call.split(" "));
  const stateQueries = triggerCalls.filter(call => call[1] === "is-enabled" || call[1] === "is-active");
  expect(stateQueries.length).toBeGreaterThan(0);
  expect(stateQueries.every(call => call[2] === `omp-kit-${intervalJob.name}.timer`)).toBe(true);
});

test("linux uninstall moves units to the backup dir", () => {
  const { home } = fixture();
  const calls: string[][] = [];
  const dir = join(home, ".config", "systemd", "user");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `omp-kit-${job.name}.service`), "unit\n");
  const result = uninstallSystemd(home, job, runner(calls));
  expect(result.ok).toBe(true);
  expect(result.backup).toContain("service-backups");
  expect(() => readFileSync(join(dir, `omp-kit-${job.name}.service`), "utf8")).toThrow();
});

test("linux doctor flags a missing unit and a stopped trigger", () => {
  const { home, launcher, watch } = fixture();
  const units = renderSystemdUnits(home, job, launcher, watch);
  const found = checkServiceLinux({ home, job, launcher, unit: `omp-kit-${job.name}.service`, timer: null, pathUnit: null,
    renderedService: units.service, enabled: false, active: false, fragmentPath: null }).filter(check => check.status !== "PASS").map(check => check.id).sort();
  expect(found).toEqual(["loaded", "tmpdir-present", "unit-matches-renderer", "unit-present"]);
});

test("planted: a matching systemd unit without TMPDIR fails tmpdir-present", () => {
  const { home, launcher, watch } = fixture();
  const units = renderSystemdUnits(home, job, launcher, watch);
  const rendered = units.service.replace(/^Environment=TMPDIR=.*\n/m, "");
  const unitDir = join(home, ".config", "systemd", "user");
  mkdirSync(unitDir, { recursive: true });
  const serviceFile = join(unitDir, `omp-kit-${job.name}.service`);
  writeFileSync(serviceFile, rendered);
  const checks = checkServiceLinux({ home, job, launcher, unit: `omp-kit-${job.name}.service`, timer: null, pathUnit: null,
    renderedService: rendered, enabled: true, active: true, fragmentPath: serviceFile });
  expect(checks.find(check => check.id === "unit-matches-renderer")?.status).toBe("PASS");
  expect(checks.find(check => check.id === "tmpdir-present")?.status).toBe("FAIL");
});
test("planted: systemd doctor rejects TMPDIR outside private state scratch", () => {
  const { home, launcher, watch } = fixture();
  seedServiceTmp(home);
  const units = renderSystemdUnits(home, job, launcher, watch);
  const unitDir = join(home, ".config", "systemd", "user");
  mkdirSync(unitDir, { recursive: true });
  const serviceFile = join(unitDir, `omp-kit-${job.name}.service`);
  for (const wrong of ["/var/folders/aa/bb/T/omp-kit", "/tmp"]) {
    writeFileSync(serviceFile, units.service.replace(`Environment=TMPDIR="${serviceTmpDir(home)}"`, `Environment=TMPDIR="${wrong}"`));
    const checks = checkServiceLinux({ home, job, launcher, unit: `omp-kit-${job.name}.service`, timer: null, pathUnit: null,
      renderedService: units.service, enabled: true, active: true, fragmentPath: serviceFile });
    expect(checks.find(check => check.id === "tmpdir-present")?.status, wrong).toBe("FAIL");
  }
});

function cliOmpBin(home: string): string {
  const prefix = join(home, "fixture-omp");
  const bin = join(prefix, "bin");
  if (existsSync(join(bin, "omp"))) return bin;
  const pkg = join(prefix, "package");
  for (const dir of ["dist", "src/export", "src/capability", "src/discovery", "node_modules/@oh-my-pi/pi-natives"]) {
    mkdirSync(join(pkg, dir), { recursive: true });
  }
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-coding-agent", version: "1.0.0" }));
  writeFileSync(join(pkg, "dist", "cli.js"), "#!/bin/sh\nprintf 'omp/1.0.0\\n'\n", { mode: 0o755 });
  writeFileSync(join(pkg, "node_modules", "@oh-my-pi", "pi-natives", "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-natives" }));
  for (const file of ["export/ttsr.ts", "capability/rule.ts", "discovery/helpers.ts"]) writeFileSync(join(pkg, "src", file), "export {};\n");
  mkdirSync(bin, { recursive: true });
  symlinkSync(join(pkg, "dist", "cli.js"), join(bin, "omp"));
  return bin;
}

function cli(args: string[], home: string, extraEnv: Record<string, string> = {}) {
  const env: Record<string, string | undefined> = {
    ...process.env, HOME: home, XDG_STATE_HOME: extraEnv.XDG_STATE_HOME ?? join(home, ".local", "state"),
    // Fixture-owned admission (load, launcher table) and OMP metadata; production observers remain independently tested.
    OMP_KIT_LOAD_OVERRIDE: "0/1", ...extraEnv,
    PATH: `${LAUNCHER_TABLE}:${cliOmpBin(home)}:${extraEnv.PATH ?? process.env.PATH ?? ""}`,
  };
  for (const key of ["OMP", "OMP_BIN", "OMP_PATH", "OMP_SRC"]) delete env[key];
  const child = Bun.spawnSync([process.execPath, resolve(import.meta.dir, "../../src/cli.ts"), ...args, "--json"], {
    cwd: home, env, stdout: "pipe", stderr: "pipe",
  });
  return { code: child.exitCode, envelope: JSON.parse(child.stdout.toString()), stderr: child.stderr.toString() };
}

test("service run executes the stable launcher and writes a job receipt", () => {
  const home = ownedTmp("service-run", { root: AGENT_TMP }).path;
  roots.push(home);
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "omp-kit"), "#!/bin/sh\necho '{\"ok\":true}'\nexit 0\n", { mode: 0o755 });
  chmodSync(join(bin, "omp-kit"), 0o755);
  mkdirSync(join(home, ".local", "state", "omp-kit"), { recursive: true, mode: 0o700 });
  chmodSync(join(home, ".local", "state", "omp-kit"), 0o700);
  const result = cli(["service", "run", "omp-watch"], home);
  expect(result.code, JSON.stringify(result.envelope)).toBe(0);
  expect(result.envelope.data).toMatchObject({ overall: "OK", job: "omp-watch" });
  const receipt = JSON.parse(readFileSync(join(home, ".local", "state", "omp-kit", "jobs", "omp-watch.json"), "utf8"));
  expect(receipt).toMatchObject({ exit: 0 });
  expect(typeof receipt.started_at).toBe("string");
  expect(result.stderr).toBe("");
});

test("service run maps a failing launcher to FINDINGS without losing the receipt", () => {
  const home = ownedTmp("service-run", { root: AGENT_TMP }).path;
  roots.push(home);
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "omp-kit"), "#!/bin/sh\necho boom >&2\nexit 3\n", { mode: 0o755 });
  chmodSync(join(bin, "omp-kit"), 0o755);
  mkdirSync(join(home, ".local", "state", "omp-kit"), { recursive: true, mode: 0o700 });
  chmodSync(join(home, ".local", "state", "omp-kit"), 0o700);
  const result = cli(["service", "run", "omp-watch"], home);
  expect(result.code, JSON.stringify(result.envelope)).toBe(1);
  expect(result.envelope.data).toMatchObject({ overall: "FINDINGS", job: "omp-watch" });
  expect(result.envelope.errors[0].code).toBe("JOB_FAILED");
  const receipt = JSON.parse(readFileSync(join(home, ".local", "state", "omp-kit", "jobs", "omp-watch.json"), "utf8"));
  expect(receipt.exit).toBe(3);
});

function kitUpdateLauncher(home: string): void {
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "omp-kit"), "#!/bin/sh\necho '{\"ok\":true}'\nexit 0\n", { mode: 0o755 });
  chmodSync(join(bin, "omp-kit"), 0o755);
  mkdirSync(join(home, ".local", "state", "omp-kit"), { recursive: true, mode: 0o700 });
  chmodSync(join(home, ".local", "state", "omp-kit"), 0o700);
}

test("planted: service run kit-update with no tuple and no poll refuses KIT_UPDATE_JOB_CONFIG", () => {
  const home = ownedTmp("service-run", { root: AGENT_TMP }).path;
  roots.push(home);
  kitUpdateLauncher(home);
  const result = cli(["service", "run", "kit-update"], home, { OMP_KIT_LOAD_OVERRIDE: "0/1" });
  // Refusals exit 2 by CLI-wide contract (refusal()); the bead text says 1 but
  // every refusal code, including this one, maps to 2. The stable pin is the error code.
  expect(result.code).toBe(2);
  expect(result.envelope.errors[0].code).toBe("KIT_UPDATE_JOB_CONFIG");
}, fixtureDeadlineS(60) * 1000);

test("service run kit-update with poll-only config reaches the job instead of refusing", () => {
  const home = ownedTmp("service-run", { root: AGENT_TMP }).path;
  roots.push(home);
  kitUpdateLauncher(home);
  const result = cli(["service", "run", "kit-update"], home,
    { OMP_KIT_LOAD_OVERRIDE: "0/1", OMP_KIT_UPDATE_POLL: "github", OMP_KIT_UPDATE_REPO: "o/r" });
  expect(result.code).toBe(0);
  expect(result.envelope.data).toMatchObject({ overall: "OK", job: "kit-update", status: "DISABLED" });
}, fixtureDeadlineS(60) * 1000);

const KIT_UPDATE_ENV_KEYS = ["OMP_KIT_UPDATE_ENABLED", "OMP_KIT_UPDATE_POLL", "OMP_KIT_UPDATE_REPO", "OMP_KIT_UPDATE_INDEX", "OMP_KIT_UPDATE_ARCHIVE", "OMP_KIT_UPDATE_VERSION", "OMP_KIT_UPDATE_SOURCE_TAG"];

test("KITUPDATELIVE1: re-render without update env keeps installed kit-update settings", () => {
  const { home, launcher } = fixture();
  const job = KNOWN_JOBS["kit-update"]!;
  const saved = new Map(KIT_UPDATE_ENV_KEYS.map(key => [key, process.env[key]]));
  try {
    process.env.OMP_KIT_UPDATE_ENABLED = "1";
    process.env.OMP_KIT_UPDATE_POLL = "github";
    process.env.OMP_KIT_UPDATE_REPO = "o/r";
    const installedText = renderLaunchdPlist(home, job, launcher, null).text;
    expect(installedText).toContain("<key>OMP_KIT_UPDATE_REPO</key>\n\t\t<string>o/r</string>");
    const dest = join(home, "Library", "LaunchAgents", `${job.label}.plist`);
    mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
    writeFileSync(dest, installedText);
    const installedUnits = renderSystemdUnits(home, job, launcher, null).service;
    mkdirSync(join(home, ".config", "systemd", "user"), { recursive: true });
    writeFileSync(join(home, ".config", "systemd", "user", `omp-kit-${job.name}.service`), installedUnits);
    // A later re-render from a shell without OMP_KIT_UPDATE_* keeps the installed settings.
    for (const key of KIT_UPDATE_ENV_KEYS) delete process.env[key];
    const rerendered = renderLaunchdPlist(home, job, launcher, null).text;
    expect(rerendered).toContain("<key>OMP_KIT_UPDATE_ENABLED</key>\n\t\t<string>1</string>");
    expect(rerendered).toContain("<key>OMP_KIT_UPDATE_REPO</key>\n\t\t<string>o/r</string>");
    const units = renderSystemdUnits(home, job, launcher, null).service;
    expect(units).toContain("Environment=OMP_KIT_UPDATE_POLL=\"github\"");
    // A kept value containing & or $ is byte-identical after two re-renders: no entity or
    // quoting layer accumulates. Uses a static tuple so both metacharacters validate.
    const trickyDir = join(home, "rel", "a&b$c");
    process.env.OMP_KIT_UPDATE_ENABLED = "1";
    process.env.OMP_KIT_UPDATE_INDEX = join(trickyDir, "index.json");
    process.env.OMP_KIT_UPDATE_ARCHIVE = join(trickyDir, "kit.tar");
    process.env.OMP_KIT_UPDATE_VERSION = "1.2.4";
    process.env.OMP_KIT_UPDATE_SOURCE_TAG = "v1.2.4";
    writeFileSync(dest, renderLaunchdPlist(home, job, launcher, null).text);
    const unitDest = join(home, ".config", "systemd", "user", `omp-kit-${job.name}.service`);
    writeFileSync(unitDest, renderSystemdUnits(home, job, launcher, null).service);
    for (const key of KIT_UPDATE_ENV_KEYS) delete process.env[key];
    const plistA = renderLaunchdPlist(home, job, launcher, null).text;
    expect(plistA).toContain("a&amp;b$c");
    expect(plistA).not.toContain("&amp;amp;");
    writeFileSync(dest, plistA);
    expect(renderLaunchdPlist(home, job, launcher, null).text).toBe(plistA);
    const unitsA = renderSystemdUnits(home, job, launcher, null).service;
    expect(unitsA).toContain("a&b$$c");
    expect(unitsA).not.toContain("$$$$");
    writeFileSync(unitDest, unitsA);
    expect(renderSystemdUnits(home, job, launcher, null).service).toBe(unitsA);
    // Explicit settings replace the installed ones instead of merging.
    process.env.OMP_KIT_UPDATE_ENABLED = "1";
    process.env.OMP_KIT_UPDATE_POLL = "github";
    process.env.OMP_KIT_UPDATE_REPO = "n/e";
    const replaced = renderLaunchdPlist(home, job, launcher, null).text;
    expect(replaced).toContain("<key>OMP_KIT_UPDATE_REPO</key>\n\t\t<string>n/e</string>");
    expect(replaced).not.toContain("<string>o/r</string>");
  } finally {
    for (const key of KIT_UPDATE_ENV_KEYS) {
      const prior = saved.get(key);
      if (prior === undefined) delete process.env[key];
      else process.env[key] = prior;
    }
  }
}, fixtureDeadlineS(60) * 1000);

test("scratch worker refuses a forged keeper before inspecting its root", () => {
  const { home } = fixture();
  const root = join(home, "var", "agent-tmp");
  const blocked = join(root, "blocked.59999");
  mkdirSync(blocked, { recursive: true });
  expect(Bun.spawnSync(["mkfifo", join(blocked, ".owner")]).exitCode).toBe(0);
  const result = cli(["service", "run", "scratch-reaper"], home, {
    OMP_KIT_SCRATCH_ROOTS: root, OMP_KIT_SCRATCH_CLAIM: "forged", OMP_KIT_LOAD_OVERRIDE: "0/1",
  });
  expect(result.code).toBe(2);
  expect(result.envelope.errors[0].code).toBe("SCRATCH_KEEPER_CHANGED");
  expect(existsSync(join(blocked, ".owner"))).toBe(true);
  expect(existsSync(join(home, ".local", "state", "omp-kit", "jobs", "scratch-reaper.lock"))).toBe(false);
  expect(existsSync(join(home, ".local", "state", "omp-kit", "jobs", "scratch-reaper.json"))).toBe(false);
});

test("REAP1 whole scheduled scratch job preempts a synchronous owner read and releases single-flight", () => {
  const { home } = fixture();
  const root = join(home, "var", "agent-tmp");
  const blocked = join(root, "blocked.59999");
  const untouched = join(root, "unrelated");
  mkdirSync(blocked, { recursive: true });
  mkdirSync(untouched);
  writeFileSync(join(untouched, "keep"), "not ours to reclaim");
  const fifo = Bun.spawnSync(["mkfifo", join(blocked, ".owner")], { stdout: "pipe", stderr: "pipe" });
  expect(fifo.exitCode).toBe(0);
  const bin = join(home, ".local", "bin");
  const lsof = join(bin, "lsof");
  writeFileSync(lsof, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  // The worker execs this stub (its lsof snapshot) before its first INSPECT, and macOS assesses a newly
  // written executable on its first exec (0.18-0.55 s measured in this worker, 1.3 s under load, over 5 s
  // at load 30+ on 32 cores; ~20 ms after, from any process). Finish that one-time exec before the
  // cap, which must time the worker's owner read, not the stub's first launch.
  const warm = runSync([lsof], { deadline_s: fixtureDeadlineS(5) });
  expect({ rc: warm.rc, timedOut: warm.timed_out }).toEqual({ rc: 1, timedOut: false });
  const started = Date.now(); const capMs = Math.round(2000 * fixtureLoad().factor);
  const result = cli(["service", "run", "scratch-reaper"], home, {
    OMP_KIT_SCRATCH_ROOTS: root, TMPDIR: home, OMP_KIT_LOAD_OVERRIDE: "0/1", OMP_KIT_RUN_CAP_MS: String(capMs),
    PATH: `${bin}:${process.env.PATH ?? ""}`,
  });
  // The cap preempts the blocked owner read; the rest is the CLI's own start, which load slows.
  expect(Date.now() - started).toBeLessThan((capMs + 3000) * fixtureLoad().factor);
  expect(result.code).toBe(1);
  expect(result.envelope.data.status).toBe("TIMEOUT");
  expect(result.envelope.data.interruptedAction).toMatchObject({ action: "INSPECT", path: blocked });
  expect(result.envelope.data.receipt).toMatchObject({ status: "TIMEOUT", exit: 1, cap_ms: capMs });
  expect(result.envelope.errors[0].code).toBe("TIMEOUT");
  expect(existsSync(join(blocked, ".owner"))).toBe(true);
  expect(readFileSync(join(untouched, "keep"), "utf8")).toBe("not ours to reclaim");
  expect(existsSync(join(home, ".local", "state", "omp-kit", "jobs", "scratch-reaper.lock"))).toBe(false);
  const receipt = JSON.parse(readFileSync(join(home, ".local", "state", "omp-kit", "jobs", "scratch-reaper.json"), "utf8"));
  expect(receipt.status).toBe("TIMEOUT");
}, fixtureDeadlineS(30) * 1000);

test("REAP1 supervisor caps synchronous browser work and kills its owned process group", async () => {
  const { home } = fixture();
  const blocked = join(home, "browser-probe");
  expect(Bun.spawnSync(["mkfifo", blocked]).exitCode).toBe(0);
  const browserModule = resolve(import.meta.dir, "../../src/browser-doctor.ts");
  const code = `import {collectBrowserProcesses} from ${JSON.stringify(browserModule)}; const {readFileSync,writeFileSync}=require("node:fs"); collectBrowserProcesses(() => { writeFileSync(${JSON.stringify(join(home, "entered"))},String(process.pid)); readFileSync(${JSON.stringify(blocked)}); return {exitCode:1,stdout:""}; });`;
  const result = await superviseScratchJob([process.execPath, "-e", code], { ...process.env, HOME: home }, 500);
  expect(result.status).toBe("TIMEOUT");
  expect(result.elapsedMs).toBeLessThan(2000); // asserts the 500 ms cap itself; wallclock: p99=533ms headroom=3.75x (20 runs, load1 161 on 32 cores)
  const pid = Number(readFileSync(join(home, "entered"), "utf8"));
  expect(() => process.kill(pid, 0)).toThrow();
  expect(existsSync(blocked)).toBe(true);
});

test("service status reports HOME-scoped install state from source", () => {
  const home = ownedTmp("service-run", { root: AGENT_TMP }).path;
  roots.push(home);
  const status = cli(["service", "status", "omp-watch"], home);
  expect(status.envelope.data.job).toBe("omp-watch");
  expect(status.envelope.data.status[0]).toMatchObject({ name: "omp-watch", installed: false });
  expect(["OK", "FINDINGS"]).toContain(status.envelope.data.overall);
});
function deadPid(): number {
  for (let pid = 59999; pid > 1000; pid--) {
    try { process.kill(pid, 0); continue; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") continue;
      const out = runSync(["ps", "-p", String(pid), "-o", "pid="], { deadline_s: fixtureDeadlineS() });
      if (out.rc !== 0) return pid;
    }
  }
  throw new Error("no dead pid fixture");
}

test("SCRATCHREAP2 reclaim runs below the disk floor without bypassing its keeper", async () => {
  // A fast fixture `lsof`: empty snapshot and clear per-dir walks, but seat-lease reads stay
  // unavailable so unprovable seats stay unprovable. Keeps supervised runs load-independent.
  const stubLsof = (home: string): string => {
    const bin = join(home, "fixture-bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "lsof"), "#!/bin/sh\nif [ \"$1\" = \"-t\" ]; then echo \"lsof: unavailable\" >&2; exit 2; fi\nexit 1\n", { mode: 0o755 });
    return bin;
  };
  // One supervised `service run scratch-reaper` through the full keeper admission (no claim
  // override, no actuator bypass): a dead owner's scratch reaps, a registered user keeps its
  // dir, and a released dir with an unprovable seat is skipped with evidence.
  {
    const { home } = fixture();
    const root = join(home, "var", "agent-tmp");
    mkdirSync(root, { recursive: true });
    const lsofPath = `${stubLsof(home)}:${process.env.PATH ?? ""}`;
    const gonePid = deadPid();
    const gone = join(root, `gone.${gonePid}`);
    mkdirSync(gone);
    writeFileSync(join(gone, ".owner"), `pid=${gonePid}\nlabel=gone\nrepo=${home}\ncreated=2026-10-01T00:00:00Z\n`);
    writeFileSync(join(gone, "data"), "reclaim me\n");
    const heldPid = deadPid();
    const held = join(root, `held.${heldPid}`);
    mkdirSync(held);
    writeFileSync(join(held, ".owner"), `pid=${heldPid}\nlabel=held\nrepo=${home}\ncreated=2026-10-01T00:00:00Z\n`);
    const start = defaultLiveness().processStart(process.pid);
    if (start === null) throw new Error("process identity unavailable");
    writeFileSync(join(held, ".users"), JSON.stringify({ version: 1, users: [{ pid: process.pid, start }] }));
    const zzPid = deadPid();
    const zz = join(root, `zz.${zzPid}`);
    mkdirSync(zz);
    const owner = `pid=${zzPid}\nlabel=zz\nrepo=${home}\ncreated=2026-10-01T00:00:00Z\nagent=QuietSeat\nsession=a-valid-session-01\n`;
    writeFileSync(join(zz, ".owner"), owner);
    const st = statSync(zz);
    writeFileSync(join(zz, ".omp-kit-release"),
      `version=1\nowner_sha256=${createHash("sha256").update(owner).digest("hex")}\ndevice=${st.dev}\ninode=${st.ino}\nreleased_at=${new Date().toISOString()}\n`);
    const owners = join(home, "owners");
    mkdirSync(owners, { recursive: true });
    symlinkSync("elsewhere", join(owners, "a-valid-session-01.lock"));
    const result = cli(["service", "run", "scratch-reaper"], home, { OMP_KIT_SCRATCH_ROOTS: root,
      OMP_KIT_SESSION_OWNERS_DIR: owners, PATH: lsofPath });
    expect(result.code, JSON.stringify(result.envelope).slice(0, 2000)).toBe(0);
    expect(result.envelope.data.receipt.status).toBe("COMPLETE");
    expect(existsSync(gone)).toBe(false);
    expect(existsSync(held)).toBe(true);
    expect(result.envelope.data.sessions.find((v: { dir: string }) => v.dir === held))
      .toMatchObject({ action: "LIVE", reason: "user-live" });
    expect(existsSync(zz)).toBe(true);
    expect(result.envelope.data.sessions.find((v: { dir: string }) => v.dir === zz))
      .toMatchObject({ action: "SKIP", reason: "owner-seat-liveness-unproven" });
    expect(existsSync(join(home, ".local", "state", "omp-kit", "jobs", "scratch-reaper.lock"))).toBe(false);
  }
  // Below-floor lane: at a simulated below-floor disk the reclaim lane still runs (RECLAIM pressure
  // engages the 12 h idle bound), while the same tree at a normal reading stays LIVE.
  {
    const { home } = fixture();
    const root = join(home, "var", "agent-tmp");
    mkdirSync(root, { recursive: true });
    const backdate = (dir: string, ageMs: number) => {
      const past = new Date(Date.now() - ageMs);
      for (const path of [dir, join(dir, "data")]) utimesSync(path, past, past);
    };
    const oldA = join(root, "old-a.9");
    const oldB = join(root, "old-b.9");
    for (const dir of [oldA, oldB]) {
      mkdirSync(dir);
      writeFileSync(join(dir, "data"), "idle\n");
      backdate(dir, 13 * 3600 * 1000);
    }
    const env = { OMP_KIT_SCRATCH_ROOTS: root, PATH: `${stubLsof(home)}:${process.env.PATH ?? ""}` };
    const normal = cli(["scratch", "apply", "--apply", "--yes"], home, { ...env, OMP_KIT_SCRATCH_FREE_PCT: "40" });
    expect(normal.code).toBe(0);
    for (const dir of [oldA, oldB]) {
      expect(normal.envelope.data.sessions.find((v: { dir: string }) => v.dir === dir)).toMatchObject({ action: "LIVE" });
      expect(existsSync(dir)).toBe(true);
    }
    const low = cli(["scratch", "apply", "--apply", "--yes"], home, { ...env, OMP_KIT_SCRATCH_FREE_PCT: "5" });
    expect(low.code).toBe(0);
    expect(low.envelope.data.receipt).toMatchObject({ failed_count: 0 });
    for (const dir of [oldA, oldB]) expect(existsSync(dir)).toBe(false);
    expect(low.envelope.data.sessions.filter((v: { action: string }) => v.action === "QUARANTINE").length).toBe(2);
  }
  // Forged keeper: the worker refuses before inspecting anything (no actuator bypass).
  {
    const { home } = fixture();
    const root = join(home, "var", "agent-tmp");
    mkdirSync(root, { recursive: true });
    const result = cli(["service", "run", "scratch-reaper"], home, {
      OMP_KIT_SCRATCH_ROOTS: root, OMP_KIT_SCRATCH_CLAIM: "forged",
    });
    expect(result.code).toBe(2);
    expect(result.envelope.errors[0].code).toBe("SCRATCH_KEEPER_CHANGED");
    expect(existsSync(join(home, ".local", "state", "omp-kit", "jobs", "scratch-reaper.lock"))).toBe(false);
    expect(existsSync(join(home, ".local", "state", "omp-kit", "jobs", "scratch-reaper.json"))).toBe(false);
  }
  // Extra launcher: a second live launcher outside the keeper claim refuses admission.
  {
    const { home } = fixture();
    const marker = `reapx-launcher-${process.pid}`;
    const stop = new AbortController();
    const sleeper = run([process.execPath, "-e", `await Bun.sleep(60000) // ${marker}`, "service", "run", "scratch-reaper"],
      { deadline_s: fixtureDeadlineS(90), signal: stop.signal, cwd: home });
    try {
      const seen = await pollUntil(() => new TextDecoder().decode(runSync([join(LAUNCHER_TABLE, "ps"), "-axo", "pid=,args="], { deadline_s: fixtureDeadlineS(30) }).stdout),
        { deadline_s: fixtureDeadlineS(30), interval_s: 0.05, classify: table => table.includes(marker) ? "success" : "retry" });
      expect(seen.outcome).toBe("success");
      const refused = cli(["service", "run", "scratch-reaper"], home, { OMP_KIT_SCRATCH_ROOTS: join(home, "var", "agent-tmp") });
      expect(refused.code).toBe(4);
      expect(refused.envelope.data).toMatchObject({ status: "SKIPPED-ADMISSION" });
    } finally {
      const stopping = new Error("reapx: stopping the planted launcher");
      stop.abort(stopping);
      await sleeper.catch(error => { if (error !== stopping) throw error; });
    }
  }
  console.log("(pass) SCRATCHREAP2 reclaim runs below the disk floor without bypassing its keeper");
}, fixtureDeadlineS(90) * 1000);


test("service install without --apply refuses and writes no plist", () => {
  const { home } = fixture();
  const result = cli(["service", "install", "omp-watch"], home);
  expect(result.code).toBe(2);
  expect(result.envelope.errors[0].code).toBe("INSTALL_REQUIRES_APPLY");
  expect(() => readFileSync(join(home, "Library", "LaunchAgents", `${testLabel}.plist`), "utf8")).toThrow();
});

test("retired fleet-watch cannot be installed even with an existing config", () => {
  const { home } = fixture();
  const configDir = join(home, ".config", "omp-kit");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "fleet-watch.json"), JSON.stringify({ sessions: [] }));
  const result = cli(["service", "install", "fleet-watch", "--dry-run"], home);
  expect(result.code).not.toBe(0);
  expect(KNOWN_JOBS["fleet-watch"]).toBeUndefined();
});

test("service uninstall without --apply refuses and keeps the plist", () => {
  const { home } = fixture();
  mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
  const dest = join(home, "Library", "LaunchAgents", `${testLabel}.plist`);
  writeFileSync(dest, "stale-bytes\n");
  const result = cli(["service", "uninstall", "omp-watch"], home);
  expect(result.code).toBe(2);
  expect(result.envelope.errors[0].code).toBe("UNINSTALL_REQUIRES_APPLY");
  expect(readFileSync(dest, "utf8")).toBe("stale-bytes\n");
});

test("service uninstall reports already_absent through the CLI wire", () => {
  const { home } = fixture();
  const result = cli(["service", "uninstall", "omp-watch", "--apply", "--yes"], home);
  expect(result.code).toBe(0);
  expect(result.envelope.data).toMatchObject({ overall: "OK", job: "omp-watch", label: testLabel, already_absent: true });
  expect("alreadyAbsent" in result.envelope.data).toBe(false);
});

test("service uninstall moves a stale install to backup through the CLI wire", () => {
  const { home } = fixture();
  if (process.platform === "darwin") {
    mkdirSync(join(home, "Library", "LaunchAgents"), { recursive: true });
    const dest = join(home, "Library", "LaunchAgents", `${testLabel}.plist`);
    writeFileSync(dest, "stale-bytes\n");
    // The real CLI runs against a fixture-owned launchctl transport; do not leave
    // persistent overrides behind in the host's per-user launchd database.
    const bin = join(home, "fixture-bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "launchctl"), `#!/bin/sh
case "$1" in
  print|bootout) echo 'Could not find service' >&2; exit 113 ;;
  disable) [ "\${2##*/}" = '${testLabel}' ] || exit 71; touch "$HOME/fixture-disabled" ;;
  print-disabled)
    printf 'disabled services = {\\n'
    if [ -f "$HOME/fixture-disabled" ]; then printf '"%s" => disabled\\n' '${testLabel}'; fi
    printf '}\\n' ;;
  *) exit 72 ;;
esac
`, { mode: 0o755 });
    const result = cli(["service", "uninstall", "omp-watch", "--apply", "--yes"], home, { PATH: `${bin}:${process.env.PATH ?? ""}` });
    expect(result.code).toBe(0);
    expect(result.envelope.data.label).toBe(testLabel);
    expect(result.envelope.data.backup).toContain("service-backups");
    expect(() => readFileSync(dest, "utf8")).toThrow();
    expect(readFileSync(result.envelope.data.backup, "utf8")).toBe("stale-bytes\n");
    expect(existsSync(join(home, "fixture-disabled"))).toBe(true);
    return;
  }
  const dir = join(home, ".config", "systemd", "user");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "omp-kit-omp-watch.service"), "stale-service\n");
  writeFileSync(join(dir, "omp-kit-omp-watch.path"), "stale-path\n");
  const result = cli(["service", "uninstall", "omp-watch", "--apply", "--yes"], home);
  expect(result.code).toBe(0);
  expect(result.envelope.data.label).toBe(testLabel);
  expect(result.envelope.data.backup).toContain("service-backups");
  expect(() => readFileSync(join(dir, "omp-kit-omp-watch.service"), "utf8")).toThrow();
  expect(() => readFileSync(join(dir, "omp-kit-omp-watch.path"), "utf8")).toThrow();
  expect(readFileSync(join(result.envelope.data.backup, "omp-kit-omp-watch.service"), "utf8")).toBe("stale-service\n");
  expect(readFileSync(join(result.envelope.data.backup, "omp-kit-omp-watch.path"), "utf8")).toBe("stale-path\n");
});

test("systemd install addresses real unit names and backs up replaced bytes", () => {
  const { home, launcher, watch } = fixture();
  const units = renderSystemdUnits(home, job, launcher, watch);
  const calls: string[][] = [];
  const run = runner(calls, args => {
    if (args[2] === "is-enabled") return { code: 0, stdout: "enabled", stderr: "" };
    if (args[2] === "is-active") return { code: 0, stdout: "active", stderr: "" };
    if (args[2] === "show") return { code: 0, stdout: join(home, ".config", "systemd", "user", `omp-kit-${job.name}.service`) + "\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  });
  const dir = join(home, ".config", "systemd", "user");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `omp-kit-${job.name}.service`), "old-bytes\n");
  const result = installSystemd(home, job, units, run);
  expect(result.ok).toBe(true);
  expect(result.backup).toContain("service-backups");
  expect(readFileSync(join(result.backup!, `omp-kit-${job.name}.service`), "utf8")).toBe("old-bytes\n");
  expect(readFileSync(join(dir, `omp-kit-${job.name}.path`), "utf8")).toBe(units.path);
  for (const call of calls) for (const word of call) expect(word).not.toContain("[object Object]");
  expect(calls.some(call => call.at(-1) === `omp-kit-${job.name}.path`)).toBe(true);
});


test("systemd uninstall disables both path and timer triggers", () => {
  const { home } = fixture();
  const calls: string[][] = [];
  const dir = join(home, ".config", "systemd", "user");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `omp-kit-${job.name}.service`), "unit\n");
  const result = uninstallSystemd(home, job, runner(calls));
  expect(result.ok).toBe(true);
  const disabled = calls.filter(call => call[2] === "disable").map(call => call.at(-1)).sort();
  expect(disabled).toEqual([`omp-kit-${job.name}.path`, `omp-kit-${job.name}.timer`]);
});

test("examples omp-watch renders the managed plist and installs nothing", () => {
  const { home } = fixture();
  const result = cli(["examples", "omp-watch"], home);
  expect(result.code).toBe(0);
  // Planted anchor: drop the test namespace and this label is the production one.
  expect(result.envelope.data.label).toBe(testLabel);
  expect(result.envelope.data.launchd_plist).toContain(`<string>${testLabel}</string>`);
  expect(result.envelope.data.launchd_plist).toContain("<string>service</string>");
  expect(result.envelope.data.launchd_plist).not.toContain("/bin/sh -c");
  expect(result.envelope.data.systemd_service_unit).toContain("service run omp-watch");
  expect(() => readFileSync(join(home, "Library", "LaunchAgents", `${testLabel}.plist`), "utf8")).toThrow();
});

test("service labels stay production without the test namespace and namespace under it", () => {
  const saved = process.env.OMP_KIT_TEST_LABEL_NAMESPACE;
  delete process.env.OMP_KIT_TEST_LABEL_NAMESPACE;
  expect(serviceLabel("omp-watch")).toBe("com.omp-kit.omp-watch");
  process.env.OMP_KIT_TEST_LABEL_NAMESPACE = testNamespace;
  expect(serviceLabel("omp-watch")).toBe(testLabel);
  expect(() => { process.env.OMP_KIT_TEST_LABEL_NAMESPACE = "com.omp-kit.omp-watch"; serviceLabel("omp-watch"); }).toThrow();
  expect(() => { process.env.OMP_KIT_TEST_LABEL_NAMESPACE = "evil;rm"; serviceLabel("omp-watch"); }).toThrow();
  if (saved === undefined) delete process.env.OMP_KIT_TEST_LABEL_NAMESPACE;
  else process.env.OMP_KIT_TEST_LABEL_NAMESPACE = saved;
});

test("service commands refuse a non-test label namespace", () => {
  const { home } = fixture();
  const result = cli(["service", "status", "omp-watch"], home, { OMP_KIT_TEST_LABEL_NAMESPACE: "com.evil.job" });
  expect(result.code).toBe(2);
  expect(result.envelope.errors[0].code).toBe("TEST_LABEL_NAMESPACE_INVALID");
});

test("install refuses a label loaded from a different plist and names both paths", () => {
  const { home, launcher, watch } = fixture();
  const foreign = { loaded: true, path: "/tmp/foreign.plist", state: "running", pid: 1, runs: 1, lastExit: 0 }; // tempsafe: fake launchctl plist path, never touched on disk
  const refused = installService(home, job, launcher, watch, null, foreign, runner([]));
  expect(refused.ok).toBe(false);
  expect(refused.error).toBe("LABEL_LOADED_ELSEWHERE");
  expect(refused.detail).toContain("/tmp/foreign.plist"); // tempsafe: fake launchctl plist path, never touched on disk
  expect(refused.detail).toContain(join(home, "Library", "LaunchAgents", `${job.label}.plist`));
  const calls: string[][] = [];
  const taken = installService(home, job, launcher, watch, null, foreign,
    runner(calls, args => {
      if (args[1] === "print") return { code: 0, stdout: healthyPrint(join(home, "Library", "LaunchAgents", `${job.label}.plist`)), stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    }), true);
  expect(taken.ok).toBe(true);
});

test("systemd install refuses a unit enabled from elsewhere unless replaced", () => {
  const { home, launcher, watch } = fixture();
  const units = renderSystemdUnits(home, job, launcher, watch);
  const foreign = (args: readonly string[]): ServiceRunResult => {
    if (args[2] === "is-enabled" || args[2] === "is-active") return { code: 0, stdout: "yes", stderr: "" };
    if (args[2] === "show") return { code: 0, stdout: "/etc/systemd/user/foreign.service\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const refused = installSystemd(home, job, units, foreign);
  expect(refused.ok).toBe(false);
  expect(refused.error).toBe("LABEL_LOADED_ELSEWHERE");
  const taken = installSystemd(home, job, units, foreign, true);
  expect(taken.ok).toBe(true);
});

test("notify posts osascript on darwin failure, notify-send on linux, and nothing elsewhere", () => {
  const calls: string[][] = [];
  const run = (code: number) => (args: readonly string[]): ServiceRunResult => {
    calls.push([...args]);
    return { code, stdout: "", stderr: "" };
  };
  const quote = notifyJobFailure({ title: "omp-kit", message: 'bad "quote" \\ back', platform: "darwin", run: run(0), notifySendPresent: false });
  expect(quote).toEqual({ attempted: true, method: "osascript" });
  expect(calls[0]?.[2]).toContain('\\"quote\\"');
  const failed = notifyJobFailure({ title: "t", message: "m", platform: "darwin", run: run(3), notifySendPresent: false });
  expect(failed).toEqual({ attempted: false, method: "osascript" });
  const linux = notifyJobFailure({ title: "t", message: "m", platform: "linux", run: run(0), notifySendPresent: true });
  expect(linux).toEqual({ attempted: true, method: "notify-send" });
  const headless = notifyJobFailure({ title: "t", message: "m", platform: "linux", run: run(0), notifySendPresent: false });
  expect(headless).toEqual({ attempted: false, method: "none" });
  const throwing = notifyJobFailure({ title: "t", message: "m", platform: "darwin", run: () => { throw new Error("nope"); }, notifySendPresent: false });
  expect(throwing).toEqual({ attempted: false, method: "none" });
});

function fakebin(): { dir: string; log: string } {
  const dir = ownedTmp("fakebin", { root: AGENT_TMP }).path;
  roots.push(dir);
  const log = join(dir, "notify.log");
  const shim = "#!/bin/sh\nprintf '%s\\n' \"$@\" >> \"$NOTIFY_LOG\"\nexit 0\n";
  writeFileSync(join(dir, "osascript"), shim, { mode: 0o755 });
  chmodSync(join(dir, "osascript"), 0o755);
  writeFileSync(join(dir, "notify-send"), shim, { mode: 0o755 });
  chmodSync(join(dir, "notify-send"), 0o755);
  return { dir, log };
}

function runHome(exitCode: number): string {
  const home = ownedTmp("service-run", { root: AGENT_TMP }).path;
  roots.push(home);
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "omp-kit"), `#!/bin/sh\necho failing >&2\nexit ${exitCode}\n`, { mode: 0o755 });
  chmodSync(join(bin, "omp-kit"), 0o755);
  mkdirSync(join(home, ".local", "state", "omp-kit"), { recursive: true, mode: 0o700 });
  chmodSync(join(home, ".local", "state", "omp-kit"), 0o700);
  return home;
}

test("service run under explicit overload executes the launcher and records the load", () => {
  const home = runHome(0);
  const marker = join(home, "launcher-ran");
  writeFileSync(join(home, ".local", "bin", "omp-kit"), "#!/bin/sh\n: > \"$HOME/launcher-ran\"\nexit 0\n", { mode: 0o755 });
  const result = cli(["service", "run", "omp-watch"], home, { OMP_KIT_LOAD_OVERRIDE: "500/1" });
  expect(result.envelope.data, JSON.stringify(result.envelope)).not.toMatchObject({ status: "SKIPPED-LOAD" });
  expect(existsSync(marker)).toBe(true);
  expect(JSON.parse(readFileSync(join(home, ".local", "state", "omp-kit", "jobs", "omp-watch.json"), "utf8"))).toMatchObject({ load1: 500, ncpu: 1 });
});

test("service run notifies on failure and stays silent on success", () => {
  if (process.platform !== "darwin" && process.platform !== "linux") {
    console.info("skip: desktop notification only exists on macOS and Linux");
    return;
  }
  const { dir, log } = fakebin();
  const path = `${dir}:${process.env.PATH ?? ""}`;
  const failing = cli(["service", "run", "omp-watch"], runHome(3), { PATH: path, NOTIFY_LOG: log });
  expect(failing.code, JSON.stringify(failing.envelope)).toBe(1);
  expect(failing.envelope.data.notification.attempted).toBe(true);
  expect(readFileSync(log, "utf8")).toContain("omp-kit test did not pass after an OMP update");
  rmSync(log, { force: true });
  const passing = cli(["service", "run", "omp-watch"], runHome(0), { PATH: path, NOTIFY_LOG: log });
  expect(passing.code).toBe(0);
  expect(passing.envelope.data.notification).toEqual({ attempted: false, method: "none" });
  expect(existsSync(log)).toBe(false);
}, fixtureDeadlineS(5) * 1000);

function realLaunchctlPath(label: string): { code: number; path: string | null } {
  const child = Bun.spawnSync(["launchctl", "print", `gui/${process.getuid?.() ?? 501}/${label}`], { stdout: "pipe", stderr: "pipe" });
  const line = child.stdout.toString().split("\n").find(entry => entry.trim().startsWith("path ="));
  return { code: child.exitCode, path: line?.trim() ?? null };
}

test("a fixture install never takes over a foreign label, and --replace does it openly", () => {
  if (process.platform !== "darwin") {
    console.info("skip: launchd labels exist only on macOS");
    return;
  }
  const prodBefore = realLaunchctlPath("com.omp-kit.omp-watch"); const realLaunchd = { OMP_KIT_LAUNCHD_ALLOW_REAL: "1", PATH: `/bin:${process.env.PATH ?? ""}` };
  const first = fixture();
  const second = fixture();
  try {
    const installed = cli(["service", "install", "omp-watch", "--apply", "--yes"], first.home, realLaunchd);
    expect(installed.envelope.data.label).toBe(testLabel);
    expect(installed.code, JSON.stringify(installed.envelope.errors)).toBe(0);
    expect(realLaunchctlPath(testLabel).path).toContain(join(first.home, "Library", "LaunchAgents", `${testLabel}.plist`));
    const refused = cli(["service", "install", "omp-watch", "--apply", "--yes"], second.home, realLaunchd);
    expect(refused.code).toBe(1);
    expect(refused.envelope.errors[0].code).toBe("LABEL_LOADED_ELSEWHERE");
    expect(refused.envelope.errors[0].message).toContain(first.home);
    expect(refused.envelope.errors[0].message).toContain(second.home);
    const replaced = cli(["service", "install", "omp-watch", "--apply", "--yes", "--replace"], second.home, realLaunchd);
    expect(replaced.code).toBe(0);
    expect(realLaunchctlPath(testLabel).path).toContain(join(second.home, "Library", "LaunchAgents", `${testLabel}.plist`));
  } finally {
    runSync(["launchctl", "bootout", `gui/${process.getuid?.() ?? 501}/${testLabel}`], { deadline_s: fixtureDeadlineS(5), env: { ...(process.env as Record<string, string>), ...realLaunchd } });
  }
  expect(realLaunchctlPath(testLabel).code).not.toBe(0);
  expect(realLaunchctlPath("com.omp-kit.omp-watch")).toEqual(prodBefore);
});

test("REAP1 contract refuses empty PATH components and relative log paths", () => {
  const { home } = fixture();
  const rendered = renderLaunchdPlist(home, KNOWN_JOBS["scratch-reaper"]!, join(home, ".local/bin/omp-kit"), null).text;
  const emptyPath = rendered.replace("<key>PATH</key>\n\t\t<string>", "<key>PATH</key>\n\t\t<string>:");
  expect(checkPlistContract("scratch-reaper", emptyPath).find(row => row.id === "contract-env")?.status).toBe("FAIL");
  const relativeLogs = rendered.replace(join(home, "Library", "Logs", "omp-kit", "scratch-reaper.out.log"), "relative.out.log");
  expect(checkPlistContract("scratch-reaper", relativeLogs).find(row => row.id === "contract-log-paths")?.status).toBe("FAIL");
  const unit = renderSystemdUnits(home, KNOWN_JOBS["scratch-reaper"]!, join(home, ".local/bin/omp-kit"), null).service;
  expect(checkSystemdContract("scratch-reaper", unit.replace("Environment=PATH=\"", "Environment=PATH=\":")).find(row => row.id === "contract-systemd-env")?.status).toBe("FAIL");
});

test("scheduled kit-update persists only its validated local tuple, not arbitrary environment", () => {
  const { home } = fixture();
  const tuple = {
    OMP_KIT_UPDATE_ENABLED: "1",
    OMP_KIT_UPDATE_INDEX: join(home, "durable&assets", "index.json"),
    OMP_KIT_UPDATE_ARCHIVE: join(home, "durable&assets", "omp-kit.tar.gz"),
    OMP_KIT_UPDATE_VERSION: "0.2.10",
    OMP_KIT_UPDATE_SOURCE_TAG: "v0.2.10",
  };
  const keys = [...Object.keys(tuple), "NONSECRET_UNRELATED_RENDER_INPUT"];
  const prior = keys.map(key => process.env[key]);
  try {
    Object.assign(process.env, tuple, { NONSECRET_UNRELATED_RENDER_INPUT: "must-not-persist" });
    const plist = renderLaunchdPlist(home, KNOWN_JOBS["kit-update"]!, join(home, ".local/bin/omp-kit"), null).text;
    expect(plist).not.toContain("must-not-persist");
    if (process.platform === "darwin") {
      const path = join(home, "kit-update.plist");
      writeFileSync(path, plist);
      const readback = Bun.spawnSync(["plutil", "-extract", "EnvironmentVariables", "json", "-o", "-", path]);
      expect(readback.exitCode).toBe(0);
      const installedEnvironment = JSON.parse(readback.stdout.toString());
      for (const [key, value] of Object.entries(tuple)) expect(installedEnvironment[key]).toBe(value);
    }
    const systemd = renderSystemdUnits(home, KNOWN_JOBS["kit-update"]!, join(home, ".local/bin/omp-kit"), null).service;
    expect(systemd).not.toContain("must-not-persist");
    for (const [key, value] of Object.entries(tuple)) expect(systemd.split("\n")).toContain(`Environment=${key}="${value}"`);
    process.env.OMP_KIT_UPDATE_ARCHIVE = join(home, "different-parent", "omp-kit.tar.gz");
    expect(() => renderLaunchdPlist(home, KNOWN_JOBS["kit-update"]!, join(home, ".local/bin/omp-kit"), null)).toThrow("KIT_UPDATE_LOCAL_TUPLE_REQUIRED");
    Object.assign(process.env, tuple);
    delete process.env.OMP_KIT_UPDATE_VERSION;
    expect(() => renderSystemdUnits(home, KNOWN_JOBS["kit-update"]!, join(home, ".local/bin/omp-kit"), null)).toThrow("KIT_UPDATE_LOCAL_TUPLE_REQUIRED");
    for (const key of Object.keys(tuple)) delete process.env[key];
    expect(renderLaunchdPlist(home, KNOWN_JOBS["kit-update"]!, join(home, ".local/bin/omp-kit"), null).text).not.toContain("<key>OMP_KIT_UPDATE_ENABLED</key>");
  } finally {
    keys.forEach((key, index) => { if (prior[index] === undefined) delete process.env[key]; else process.env[key] = prior[index]; });
  }
});

test("scheduled kit-update persists a validated poll-only config without a static tuple", () => {
  const { home } = fixture();
  const keys = ["OMP_KIT_UPDATE_ENABLED", "OMP_KIT_UPDATE_POLL", "OMP_KIT_UPDATE_REPO",
    "OMP_KIT_UPDATE_INDEX", "OMP_KIT_UPDATE_ARCHIVE", "OMP_KIT_UPDATE_VERSION", "OMP_KIT_UPDATE_SOURCE_TAG"];
  const prior = keys.map(key => process.env[key]);
  try {
    for (const key of keys) delete process.env[key];
    Object.assign(process.env, { OMP_KIT_UPDATE_ENABLED: "1", OMP_KIT_UPDATE_POLL: "github", OMP_KIT_UPDATE_REPO: "o/r" });
    const plist = renderLaunchdPlist(home, KNOWN_JOBS["kit-update"]!, join(home, ".local/bin/omp-kit"), null).text;
    expect(plist).toContain("<key>OMP_KIT_UPDATE_POLL</key>");
    expect(plist).toContain("<key>OMP_KIT_UPDATE_REPO</key>");
    expect(plist).not.toContain("OMP_KIT_UPDATE_INDEX");
    const systemd = renderSystemdUnits(home, KNOWN_JOBS["kit-update"]!, join(home, ".local/bin/omp-kit"), null).service;
    expect(systemd.split("\n")).toContain(`Environment=OMP_KIT_UPDATE_REPO="o/r"`);
    expect(systemd).not.toContain("OMP_KIT_UPDATE_INDEX");
    process.env.OMP_KIT_UPDATE_REPO = "not a slug!";
    expect(() => renderLaunchdPlist(home, KNOWN_JOBS["kit-update"]!, join(home, ".local/bin/omp-kit"), null)).toThrow("KIT_UPDATE_LOCAL_TUPLE_REQUIRED");
  } finally {
    keys.forEach((key, index) => { if (prior[index] === undefined) delete process.env[key]; else process.env[key] = prior[index]; });
  }
});

test("kit-update ticks every 300 s and a stale 3600 plist is rewritten on install", () => {
  expect(KNOWN_JOBS["kit-update"]!.intervalSeconds).toBe(300);
  const { home, launcher } = fixture();
  const keys = ["OMP_KIT_UPDATE_ENABLED", "OMP_KIT_UPDATE_POLL", "OMP_KIT_UPDATE_REPO",
    "OMP_KIT_UPDATE_INDEX", "OMP_KIT_UPDATE_ARCHIVE", "OMP_KIT_UPDATE_VERSION", "OMP_KIT_UPDATE_SOURCE_TAG"];
  const prior = keys.map(key => process.env[key]);
  try {
    for (const key of keys) delete process.env[key];
    Object.assign(process.env, { OMP_KIT_UPDATE_ENABLED: "1", OMP_KIT_UPDATE_POLL: "github", OMP_KIT_UPDATE_REPO: "o/r" });
    const jobDef = KNOWN_JOBS["kit-update"]!;
    const rendered = renderLaunchdPlist(home, jobDef, launcher, null).text;
    expect(rendered).toContain("<key>StartInterval</key>\n\t<integer>300</integer>");
    const stale = rendered.replace("<key>StartInterval</key>\n\t<integer>300</integer>",
      "<key>StartInterval</key>\n\t<integer>3600</integer>");
    const plan = planInstall(home, jobDef, launcher, null, { path: "x", text: stale });
    expect(plan.alreadyInstalled).toBe(false);
    expect(plan.diff).not.toEqual([]);
    const calls: string[][] = [];
    const dest = join(home, "Library", "LaunchAgents", `${jobDef.label}.plist`);
    const run = runner(calls, args => {
      if (args[1] === "print") return { code: 0, stdout: healthyPrint(dest), stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    });
    const result = installService(home, jobDef, launcher, null, { path: "x", text: stale },
      { loaded: false, path: null, state: null, pid: null, runs: null, lastExit: null }, run);
    expect(result).toMatchObject({ ok: true, changed: true });
    const onDisk = readFileSync(dest, "utf8");
    expect(onDisk).toContain("<key>StartInterval</key>\n\t<integer>300</integer>");
    expect(onDisk).not.toContain("<integer>3600</integer>");
  } finally {
    keys.forEach((key, index) => { if (prior[index] === undefined) delete process.env[key]; else process.env[key] = prior[index]; });
  }
});

test("REAP1 failed process census is explicit UNKNOWN evidence rather than an empty success", () => {
  const inventory = collectBrowserProcesses(() => ({ exitCode: 1, stdout: "", stderr: "permission denied" }));
  expect(inventory.probeError).toBe("browser-ps-probe-failed: exit 1; permission denied");
  expect(inventory.processes).toEqual([]);
  expect(inventory.clones).toEqual([]);
});

test("REAP1 concurrent actual service invocation cannot enter a blocked scratch worker", async () => {
  const { home } = fixture();
  const root = join(home, "var", "agent-tmp");
  const blocked = join(root, "blocked.59999");
  mkdirSync(blocked, { recursive: true });
  expect(Bun.spawnSync(["mkfifo", join(blocked, ".owner")]).exitCode).toBe(0);
  const bin = join(home, ".local", "bin");
  writeFileSync(join(bin, "lsof"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const realPs = Bun.which("ps");
  if (realPs === null) throw new Error("REAP1 fixture needs ps for real liveness probes");
  // Admission is this case's precondition, not the process-census behavior under test.
  // The file-wide table includes transient sibling launchers; report the actual caller
  // for admission only, and leave lock liveness/start-identity probes on the real ps.
  writeFileSync(join(bin, "ps"), [
    "#!/bin/sh",
    'if [ "$#" -eq 2 ] && [ "$1" = "-axo" ] && [ "$2" = "pid=,args=" ]; then',
    '\tprintf "%s service run scratch-reaper\\n" "$PPID"',
    "\texit 0",
    "fi",
    `exec '${realPs.replaceAll("'", "'\\''")}' "$@"`,
    "",
  ].join("\n"), { mode: 0o700 });
  const extraEnv = { OMP_KIT_SCRATCH_ROOTS: root, TMPDIR: home, OMP_KIT_LOAD_OVERRIDE: "0/1", OMP_KIT_RUN_CAP_MS: "1200", PATH: `${bin}:${LAUNCHER_TABLE}:${process.env.PATH ?? ""}` };
  // A separate CLI process exercises the real platform deadline; parent fake timers cannot drive it.
  const jobs = join(home, ".local", "state", "omp-kit", "jobs");
  mkdirSync(jobs, { recursive: true, mode: 0o700 });
  const first = Bun.spawn([process.execPath, resolve(import.meta.dir, "../../src/cli.ts"), "service", "run", "scratch-reaper", "--json"], {
    cwd: home, env: { ...process.env, ...extraEnv, HOME: home, XDG_STATE_HOME: join(home, ".local", "state") }, stdout: "pipe", stderr: "pipe",
  });
  const firstOutput = new Response(first.stdout).text();
  const firstErrors = new Response(first.stderr).text();
  try {
    const lock = join(jobs, "scratch-reaper.lock");
    // FSEvents may coalesce a short-lived nested marker. Read the actual lock,
    // bounded by the existing test deadline and the owned child's termination.
    while (!existsSync(join(lock, "pid"))) {
      if (first.exitCode !== null) throw new Error(`first job exited before its live single-flight marker: ${await firstOutput}`);
      await Bun.sleep(10);
    }
    expect(existsSync(lock)).toBe(true);
    // Freeze the actual owner while the second CLI starts: startup latency
    // must not let the 1200 ms worker deadline turn this into a sequential run.
    // A stopped but live keeper still owns its claim and must exclude overlap.
    first.kill("SIGSTOP");
    try {
      const overlap = cli(["service", "run", "scratch-reaper"], home, extraEnv);
      expect(overlap.envelope.data).toMatchObject({ status: "SKIPPED-OVERLAP", receipt: { status: "SKIPPED-OVERLAP" } });
    } finally {
      first.kill("SIGCONT");
    }
    const firstExit = await first.exited;
    const firstStdout = await firstOutput;
    const firstStderr = await firstErrors;
    expect(firstExit, `first service pid=${first.pid} signal=${first.signalCode}\nstdout=${firstStdout}\nstderr=${firstStderr}`).toBe(1);
    const terminal = JSON.parse(firstStdout);
    expect(terminal.data).toMatchObject({ status: "TIMEOUT", receipt: { status: "TIMEOUT" } });
    expect(existsSync(lock)).toBe(false);
    expect(existsSync(join(blocked, ".owner"))).toBe(true);
  } finally {
    if (first.exitCode === null) first.kill("SIGCONT");
    if (first.exitCode === null) first.kill("SIGTERM");
    await first.exited;
    await firstErrors;
  }
});

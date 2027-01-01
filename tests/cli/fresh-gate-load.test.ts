import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cpus } from "node:os";
import { ownedTmp } from "../../src/kitlib/tmp";
import { runSync } from "../../src/kitlib/run";
import { gateFunctions, validationReceipt } from "./fresh-gate.helpers";
import { fixtureDeadlineS } from "./fixture-process.ts";

const root = resolve(import.meta.dir, "../..");
const metrics = join(root, "scripts/suite-metrics.py");
const width = Math.max(2, Math.min(6, Math.floor(cpus().length / 4)));
const tree = "a".repeat(40);
type FocusFixture = { dir: string; invoke: (argv: string[], deadline?: number) => { rc: number | null; out: string } };

function fixture(qualificationCeiling = 1_000_000) {
	const scratch = ownedTmp("fresh-load-test", { root: join(root, "var/agent-tmp") });
	const receiptScratch = ownedTmp("fresh-load-receipt", { root: join(root, "var/agent-tmp") });
	const dir = scratch.path;
	for (const path of ["tests/cli", "var/agent-tmp", ".github", "home/.config", "home/.cache", "home/.local/share", "home/.state", "audit", "active"]) mkdirSync(join(dir, path), { recursive: true });
	mkdirSync(join(dir, "home/.bun/bin"), { recursive: true });
	symlinkSync(process.execPath, join(dir, "home/.bun/bin/bun"));
	writeFileSync(join(dir, "bunfig.toml"), "[test]\ntimeout = 120000\n");
	writeFileSync(join(dir, "changed"), "tests/cli/control.test.ts\n");
	writeFileSync(join(dir, "queued.secs"), "0\n");
	writeFileSync(join(dir, "home/runtime-canary"), "linked-runtime-present");
	writeFileSync(join(dir, "home/.gitconfig"), "");
	const receipt = validationReceipt(receiptScratch.path, dir);
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	Object.assign(env, { HOME: join(dir, "home"), TMPDIR: join(dir, "var/agent-tmp"),
		XDG_CONFIG_HOME: join(dir, "home/.config"), XDG_CACHE_HOME: join(dir, "home/.cache"),
		XDG_DATA_HOME: join(dir, "home/.local/share"), XDG_STATE_HOME: join(dir, "home/.state"),
		GIT_CONFIG_GLOBAL: join(dir, "home/.gitconfig"),
		// RED fixtures exercise the runner on a qualified host, regardless of ambient load or a caller's ceiling.
		OMP_KIT_LOADGATE_CEILING: String(qualificationCeiling),
		OMP_KIT_SUITE_HERMETIC_ENABLE: "0", OMP_KIT_CC: "0",
		OMP_KIT_ARCHIVE_VALIDATED: receipt });
	const invoke = (argv: string[], deadline = fixtureDeadlineS(30)) => {
		const result = runSync(argv, { cwd: dir, env, deadline_s: deadline });
		return { ...result, out: Buffer.from(result.stdout).toString() + Buffer.from(result.stderr).toString() };
	};
	const load = (paths: string[], policyRoot = root, workers = width, deadline = fixtureDeadlineS(30)) => invoke([
		"python3", metrics, "load", "--cwd", dir, "--tree", tree,
		"--records", join(dir, `records-${Math.random().toString(36).slice(2)}`), "--changed-files", join(dir, "changed"),
		"--policy-root", policyRoot, "--workers", String(workers), ...paths,
	], deadline);
	const cleanup = () => { scratch.cleanup(); receiptScratch.cleanup(); };
	return { dir, scratch: { cleanup }, env, invoke, load };
}

function control(dir: string, name: string) {
	writeFileSync(join(dir, "tests/cli", name), `
import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
test("hermetic fixed-name control", async () => {
  expect(process.env.HOME).toBe(${JSON.stringify(join(dir, "home"))});
  for (const name of ["XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "GIT_CONFIG_GLOBAL"])
    expect(process.env[name]).toBeUndefined();
  expect(readFileSync(join(process.env.HOME!, "runtime-canary"), "utf8")).toBe("linked-runtime-present");
  writeFileSync(join(process.env.TMPDIR!, ${JSON.stringify(`exclusive-${name}`)}), "owned", { flag: "wx" });
  expect(existsSync(join(process.env.TMPDIR!, ".owner"))).toBe(true);
  writeFileSync(${JSON.stringify(join(dir, "audit"))} + "/${name}-" + process.pid,
    JSON.stringify({ home: process.env.HOME, tmp: process.env.TMPDIR,
      wave: dirname(process.env.TMPDIR!), parentOwned: existsSync(join(process.env.TMPDIR!, "..", ".owner")) }));
  // Real overlap is the behavior being tested; fake time cannot share OS processes.
  await Bun.sleep(100);
});
`);
}

function focused(fx: FocusFixture, paths: string[], changed: string[]) {
	for (const argv of [["git", "init", "-q"], ["git", "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "fixture"]]) {
		const result = fx.invoke(argv);
		expect(result.rc, result.out).toBe(0);
	}
	const probe = join(fx.dir, "focused.sh");
	writeFileSync(probe, `set -eu
ARCHIVE_DIR=${JSON.stringify(fx.dir)}
WORK=${JSON.stringify(fx.dir)}
ROOT=${JSON.stringify(fx.dir)}
SCRIPT_DIR=${JSON.stringify(join(root, "scripts"))}
COMMIT=HEAD
CHANGED=${JSON.stringify(changed.join("\n"))}
heavy_step() { shift; "$@"; }
record_run() { :; }
tier_gate() { return 1; }
${gateFunctions(readFileSync(process.env.FRESH_GATE_SCRIPT ?? join(root, "scripts/fresh-gate.sh"), "utf8"), ["fail", "test_workers", "run_affected_tests"])}
run_affected_tests ${paths.map(path => JSON.stringify(path)).join(" ")}
`);
	return fx.invoke(["sh", probe]);
}

test("LOADGATE1: changed file keeps the linked runtime with K private temp copies; unchanged importer runs only once", () => {
	const fx = fixture();
	try {
		control(fx.dir, "control.test.ts");
		control(fx.dir, "unchanged.test.ts");
		const result = focused(fx, ["tests/cli/control.test.ts", "tests/cli/unchanged.test.ts"], ["tests/cli/control.test.ts"]);
		expect(result.rc, result.out).toBe(0);
		expect(result.out).toContain(`LOADGATE1 GREEN file=tests/cli/control.test.ts concurrency=${width}`);
		expect(result.out).not.toContain("LOADGATE1 GREEN file=tests/cli/unchanged.test.ts");
		const audits = readdirSync(join(fx.dir, "audit"));
		expect(audits.filter(name => name.startsWith("control.test.ts-"))).toHaveLength(width + 1);
		expect(audits.filter(name => name.startsWith("unchanged.test.ts-"))).toHaveLength(1);
		const copies = audits.filter(name => name.startsWith("control.test.ts-")).map(name => JSON.parse(readFileSync(join(fx.dir, "audit", name), "utf8")));
		expect(new Set(copies.map(copy => copy.home))).toEqual(new Set([join(fx.dir, "home")]));
		expect(new Set(copies.map(copy => copy.tmp)).size).toBe(width + 1);
		const loadCopies = copies.filter(copy => copy.parentOwned);
		expect(loadCopies).toHaveLength(width);
		expect(loadCopies.every(copy => copy.parentOwned)).toBe(true);
		expect(loadCopies.every(copy => !existsSync(copy.tmp) && !existsSync(copy.wave))).toBe(true);
		console.log(result.out.split("\n").find(line => line.startsWith("LOADGATE1 GREEN")));
	} finally { fx.scratch.cleanup(); }
}, fixtureDeadlineS(30) * 1000);

test("LOADGATE1: an explicitly enabled scrubbed suite keeps the same wrapper mode", () => {
	const fx = fixture();
	try {
		fx.env.OMP_KIT_SUITE_HERMETIC_ENABLE = "1";
		writeFileSync(join(fx.dir, "changed"), "tests/cli/control.test.sh\n");
		writeFileSync(join(fx.dir, "tests/cli/control.test.sh"),
			'test "$HOME" = "$TMPDIR/home" && test -f "$TMPDIR/.owner" || exit 1\nprintf owned > "$TMPDIR/exclusive-control"\n');
		const result = fx.load(["tests/cli/control.test.sh"], root, 2);
		expect(result.rc, result.out).toBe(0);
		expect(result.out.split("\n").find(line => line.startsWith("LOADGATE1 GREEN"))).toContain(" env=scrubbed ");
	} finally { fx.scratch.cleanup(); }
}, fixtureDeadlineS(20) * 1000);

test("LOADGATE1 planted deadline holds alone but the concurrent wave refuses, naming case, concurrency and load1", () => {
	const fx = fixture();
	try {
		writeFileSync(join(fx.dir, "tests/cli/control.test.ts"), `
import { test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const wave = dirname(process.env.TMPDIR!);
const isWave = existsSync(join(wave, ".owner"));
if (isWave) {
  // All copies cross the rendezvous before any test deadline begins. The
  // producer owns this directory and removes the markers with the wave.
  writeFileSync(join(wave, "rendezvous-" + process.pid), "ready");
  const release = join(wave, "release");
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && !existsSync(release)) {
    if (readdirSync(wave).filter(name => name.startsWith("rendezvous-")).length === ${width}) {
      mkdirSync(release, { recursive: true });
    } else {
      // The real child processes publish the markers; fake time cannot drive them.
      await Bun.sleep(10);
    }
  }
  if (!existsSync(release)) throw new Error("concurrent rendezvous timed out");
}
test("deadline-only-alone plant", async () => {
  // Deliberately exercise Bun's actual per-test deadline; fake timers cannot verify it.
  if (isWave) await Bun.sleep(2300);
}, 1500);
`);
		// The first run_affected_tests process is the lone baseline; it must pass.
		const result = focused(fx, ["tests/cli/control.test.ts"], ["tests/cli/control.test.ts"]);
		expect(result.rc, result.out).toBe(1);
		expect(result.out).toContain(" 1 pass\n 0 fail\nRan 1 test across 1 file.");
		expect(result.out).not.toContain("concurrent rendezvous timed out");
		const logs = result.out.split("\n");
		expect(logs.filter(line => line.includes("(fail) deadline-only-alone plant"))).toHaveLength(width);
		expect(logs.filter(line => line.includes("timed out after 1500ms"))).toHaveLength(width);
		expect(result.out).toContain(`LOADGATE1 file=tests/cli/control.test.ts concurrency=${width} load1=`);
		expect(result.out).toContain("affected tests did not pass");
	} finally { fx.scratch.cleanup(); }
}, fixtureDeadlineS(30) * 1000);

test("LOADGATE1: a load-wave RED keeps the judged file even without a failing assertion", () => {
	const fx = fixture();
	const file = "tests/cli/control.test.ts";
	try {
		writeFileSync(join(fx.dir, file), `
import { test } from "bun:test";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
if (existsSync(join(dirname(process.env.TMPDIR!), ".owner"))) process.kill(process.pid, "SIGKILL");
test("isolated pass", () => {});
`);
		const result = focused(fx, [file], [file]);
		expect(result.out).toContain(" 1 pass\n 0 fail\nRan 1 test across 1 file.");
		expect(result.out).not.toContain("(fail)");
		expect(result.rc, result.out).toBe(1);
		expect(result.out).toContain(`the push is refused; step=load-tests file=${file}`);
	} finally { fx.scratch.cleanup(); }
}, fixtureDeadlineS(20) * 1000);

test("LOADWAVEART1: a RED load wave keeps its evidence artifact", () => {
	const fx = fixture();
	const file = "tests/cli/control.test.ts";
	try {
		writeFileSync(join(fx.dir, file), `
import { test } from "bun:test";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
test("wave failure marker", () => {
  if (existsSync(join(dirname(process.env.TMPDIR!), ".owner"))) throw new Error("LOADWAVEART1 failing copy marker");
});
`);
		const red = focused(fx, [file], [file]);
		expect(red.rc, red.out).toBe(1);
		const match = red.out.match(/artifact=([^\s"]+)/);
		expect(match?.[1], red.out).toBeTruthy();
		const artifact = readFileSync(match![1], "utf8");
		expect(artifact).toContain("LOADWAVEART1 failing copy marker");
		expect(artifact).toContain("concurrency=");
		expect(artifact).toContain("load1=");
		expect(artifact).toContain("load1_end=");
		expect(artifact).toContain("copies=");
	} finally { fx.scratch.cleanup(); }
}, fixtureDeadlineS(30) * 1000);

test("LOADWAVEART1: a green load wave writes no failure artifact", () => {
	const green = fixture();
	try {
		control(green.dir, "control.test.ts");
		const result = focused(green, ["tests/cli/control.test.ts"], ["tests/cli/control.test.ts"]);
		expect(result.rc, result.out).toBe(0);
		expect(result.out).not.toContain("artifact=");
		expect(readdirSync(green.dir).filter(name => name.includes("failure"))).toHaveLength(0);
	} finally { green.scratch.cleanup(); }
}, fixtureDeadlineS(30) * 1000);

test("LOADGATE1: an above-ceiling load wave remains UNQUALIFIED", () => {
	const fx = fixture(0);
	const file = "tests/cli/load-qualification.test.sh";
	try {
		writeFileSync(join(fx.dir, file), "printf 'qualification plant ran\\n'\nexit 1\n");
		writeFileSync(join(fx.dir, "changed"), `${file}\n`);
		const result = fx.load([file], root, 2);
		expect(result.rc, result.out).toBe(76);
		expect(result.out.split("\n").filter((line) => line === "qualification plant ran")).toHaveLength(2);
		expect(result.out).toContain(`FRESH-GATE: UNQUALIFIED: LOADGATE1 file=${file} concurrency=2`);
		expect(result.out).not.toContain("FRESH-GATE: RED:");
	} finally { fx.scratch.cleanup(); }
}, fixtureDeadlineS(20) * 1000);

test("LOADGATE1: no changed selected files means no copies, including deleted paths", () => {
	const fx = fixture();
	try {
		const result = fx.load(["tests/cli/unchanged.test.ts", "tests/cli/deleted.test.ts"]);
		expect(result.rc, result.out).toBe(0);
		expect(result.out).toContain("no changed focused test files; no copies run");
		expect(result.out).not.toContain("SUITE-HERMETIC");
	} finally { fx.scratch.cleanup(); }
});

function policy(dir: string, ceiling: number, defaultCap = Math.min(90, ceiling / 2)) {
	const budget = JSON.parse(readFileSync(join(root, ".github/test-budget.json"), "utf8"));
	budget.changed_file_budget.cap_s = defaultCap;
	budget.changed_file_budget.grandfathered["tests/cli/grandfather.test.sh"] = {
		measured_s: ceiling, evidence: "load-wave regression fixture",
	};
	writeFileSync(join(dir, ".github/test-budget.json"), JSON.stringify(budget));
	writeFileSync(join(dir, "changed"), "tests/cli/grandfather.test.sh\n");
}

test("LOADGATE1: canonical grandfather ceiling passes above default cap and bounds a hung copy", () => {
	const fx = fixture();
	try {
		// Two copies multiply both caps by two. A real 0.8s workload cannot
		// pass the 0.6s default bound, but has room for setup under 4s.
		policy(fx.dir, 2, 0.3);
		writeFileSync(join(fx.dir, "tests/cli/grandfather.test.sh"), "sleep 0.8\nprintf 'grandfather control passed\\n'\n");
		const green = fx.load(["tests/cli/grandfather.test.sh"], fx.dir, 2);
		expect(green.rc, green.out).toBe(0);
		expect(green.out).toContain("grandfather control passed");
		expect(green.out).toContain("ceiling_s=2 contention_allowance=2");
		writeFileSync(join(fx.dir, "tests/cli/grandfather.test.sh"), "printf 'grandfather timeout plant\\n'\nsleep 5\n");
		const red = fx.load(["tests/cli/grandfather.test.sh"], fx.dir, 2);
		expect(red.rc, red.out).toBe(1);
		expect(red.out).toContain("grandfather timeout plant");
		expect(red.out).toContain("LOADGATE1 RED file=tests/cli/grandfather.test.sh concurrency=2");
	} finally { fx.scratch.cleanup(); }
}, fixtureDeadlineS(20) * 1000);

test.skipIf(process.env.OMP_KIT_LITERAL_LOAD_BUDGET !== "1")("LOADGATE1 literal grandfather: 91 seconds passes above 90 under its 100-second ceiling", () => {
	const fx = fixture();
	try {
		policy(fx.dir, 100);
		writeFileSync(join(fx.dir, "tests/cli/grandfather.test.sh"), "sleep 91\nprintf 'literal 91-second grandfather control passed\\n'\n");
		const result = fx.load(["tests/cli/grandfather.test.sh"], fx.dir, 2, 120);
		expect(result.rc, result.out).toBe(0);
		expect(result.out).toContain("literal 91-second grandfather control passed");
		expect(result.out).toContain("ceiling_s=100 contention_allowance=2");
		console.log(result.out);
	} finally { fx.scratch.cleanup(); }
}, fixtureDeadlineS(120) * 1000);

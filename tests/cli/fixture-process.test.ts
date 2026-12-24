import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fixtureDeadlineS, fixtureLoad, runFixture, runFixtureAsync, seedFixtureRole } from "./fixture-process";
import type { RunResult } from "../../src/kitlib/run";
import { ownedTmp } from "../../src/kitlib/tmp";

const cwd = process.cwd();

test("the isolated land role selects pinned tools after the judge resets PATH", () => {
	const root = ownedTmp("land-fixed-tools");
	try {
		const home = join(root.path, "inner");
		const runnerHome = join(root.path, "runner");
		const role = ".local/share/omp-kit/test-role/active/bin";
		mkdirSync(join(runnerHome, role), { recursive: true });
		symlinkSync("/usr/bin/python3", join(runnerHome, role, "python3"));
		writeFileSync(join(root.path, "bun"), "#!/bin/sh\nexit 97\n", { mode: 0o700 });
		const fixedEnv = resolve(import.meta.dir, "../../scripts/fixed-env.sh");
		const check = () => runFixture(["/bin/sh", "-c", `
. "$1"
[ "$(command -v python3)" = "$2/python3" ] || exit 77
[ "$(command -v bun || :)" = "$2/bun" ] || exit 78
exec bun --version
`, "fixture", fixedEnv, join(home, role)], {
			cwd, env: { HOME: home, PATH: `${root.path}:/usr/bin:/bin` }, floor_s: 5,
		});
		expect(check().rc).toBe(77);
		seedFixtureRole(home, runnerHome);
		const seeded = check();
		expect(seeded.rc, new TextDecoder().decode(seeded.stderr)).toBe(0);
		expect(new TextDecoder().decode(seeded.stdout).trim()).toBe(Bun.version);
	} finally {
		root.cleanup();
	}
});

test("fixture deadlines keep the quiet floor and bounded load policy", () => {
	for (const factor of [1, 2, 4]) {
		const load = { load1: factor, ncpu: 4, factor, workers: "2" };
		expect(fixtureDeadlineS(undefined, load)).toBe(10 * factor);
		expect(fixtureDeadlineS(3, load)).toBe(3 * factor);
	}
	const load = fixtureLoad();
	expect(load.ncpu).toBeGreaterThan(0);
	const loadFactor = Math.max(1, Math.min(4, load.load1 / load.ncpu * 4));
	if (process.env.OMP_KIT_TEST_WORKERS === undefined) expect(load.factor).toBe(loadFactor);
	else expect(load.factor).toBeGreaterThanOrEqual(loadFactor);
	expect(load.factor).toBeLessThanOrEqual(4);
});

test("fixture commands retain stdout, stderr, cwd, environment and nonzero status", () => {
	const result = runFixture(["python3", "-c", 'import os,sys; print(os.getcwd()); print(os.environ["FIXTURE_VALUE"]); sys.stderr.write("assertion failed\\n"); sys.exit(7)'], {
		cwd, env: { ...process.env, FIXTURE_VALUE: "actual value" },
	});
	expect(result.rc).toBe(7);
	expect(result.timed_out).toBe(false);
	expect(new TextDecoder().decode(result.stdout)).toBe(`${cwd}\nactual value\n`);
	expect(new TextDecoder().decode(result.stderr)).toBe("assertion failed\n");
});

test("real deadline expiry reports machine context and retains original stderr", () => {
	let failure: unknown;
	try {
		runFixture(["python3", "-c", 'import sys,time; sys.stderr.write("before timeout\\n"); sys.stderr.flush(); time.sleep(5)'], {
			cwd, floor_s: 0.2, label: "deadline\ncase",
		});
	} catch (error) { failure = error; }
	expect(failure).toBeInstanceOf(Error);
	const error = failure as Error;
	expect(error.message).toMatch(/^TIMEOUT_UNDER_LOAD /);
	expect(error.message).toContain('label="deadline\\ncase"');
	expect(error.message).toMatch(/deadline_s=[\d.]+ elapsed_s=[\d.]+ loadavg=[\d.]+ ncpu=\d+ workers=/);
	expect(error.message).not.toContain("\n");
	const result = (error as Error & { cause: RunResult }).cause;
	expect(result.timed_out).toBe(true);
	expect(new TextDecoder().decode(result.stderr)).toBe("before timeout\n");
});

test("finite planted delay executes the original argv without shell interpolation", () => {
	const result = runFixture(["python3", "-c", "import sys; print(sys.argv[1])", "literal $HOME ; quote'"], {
		cwd, floor_s: 2, planted_sleep_s: 0.01,
	});
	expect(result.rc).toBe(0);
	expect(new TextDecoder().decode(result.stdout)).toBe("literal $HOME ; quote'\n");
});

test("invalid planted delays are rejected before launching a command", () => {
	for (const planted_sleep_s of [-1, Infinity, NaN]) {
		expect(() => runFixture(["python3", "-c", "pass"], { cwd, planted_sleep_s })).toThrow("planted_sleep_s");
	}
});

test("async fixtures retain command failure and classify real expiry", async () => {
	const result = await runFixtureAsync(["python3", "-c", 'import sys; print("async output"); sys.stderr.write("async failure\\n"); sys.exit(9)'], { cwd });
	expect(result.rc).toBe(9);
	expect(result.timed_out).toBe(false);
	expect(new TextDecoder().decode(result.stdout)).toBe("async output\n");
	expect(new TextDecoder().decode(result.stderr)).toBe("async failure\n");
	await expect(runFixtureAsync(["python3", "-c", "import time; time.sleep(5)"], {
		cwd, floor_s: 0.2, label: "async expiry",
	})).rejects.toThrow("TIMEOUT_UNDER_LOAD");
});

test("sync fixtures refuse stdin instead of silently dropping it; async fixtures deliver it", async () => {
	const argv = ["python3", "-c", "import sys; sys.stdout.buffer.write(sys.stdin.buffer.read())"];
	for (const stdin of ["x", "", Uint8Array.of(0, 120, 255)]) {
		expect(() => runFixture(argv, { cwd, stdin })).toThrow("runFixtureAsync");
		const result = await runFixtureAsync(argv, { cwd, stdin });
		expect(result.rc).toBe(0);
		expect(result.timed_out).toBe(false);
		expect(Array.from(result.stdout)).toEqual(Array.from(typeof stdin === "string" ? new TextEncoder().encode(stdin) : stdin));
	}
	const result = runFixture(argv, { cwd });
	expect(result.rc).toBe(0);
	expect(result.stdout.byteLength).toBe(0);
});

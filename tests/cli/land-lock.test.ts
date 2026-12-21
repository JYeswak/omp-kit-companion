// LANDSERIAL1 (ompkit-auqbu): land takes the fleet lock itself; two seats queue.
// Affected-test source dependencies: src/land.ts src/land-fleet-lock.ts
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { acquireFleetLandLock, readFleetLandHolder } from "../../src/land-fleet-lock.ts";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { COMMANDS } from "../../src/commands.ts";
import type { ParsedCommand } from "../../src/cli.ts";
import type * as LandModule from "../../src/land.ts";
import { exactParentSetup } from "./land-exact-parent.helpers.ts";
import { cliPath, commandEnvironment, git, remoteHead, stringEnvironment } from "./private-index-land.helpers.ts";

// The planted replay selects the parent's land module at runtime.
const { landCommand } = (await import(process.env.LAND_MODULE ?? "../../src/land.ts")) as typeof LandModule;

declare global { var fixtureNumber: number }
const stateDir = (name: string) => join(ownedTmp(`land-lock-${name}-${++globalThis.fixtureNumber}`).path, "omp-kit");

test("two lands started together queue, then both publish, never LAND_EXACT_PARENT_NOT_TIP", async () => {
	const setup = exactParentSetup();
	const { work, fakeBin } = setup;
	const makeSecond = async (): Promise<string> => {
		git(work, ["switch", "-q", "-c", "second", setup.reviewed]);
		writeFileSync(join(work, "second.txt"), "second bytes\n");
		git(work, ["add", "--", "second.txt"]);
		git(work, ["commit", "-qm", "feat(land): second reviewed candidate [test]"]);
		const sha = git(work, ["rev-parse", "HEAD"]).trim();
		git(work, ["switch", "-q", "main"]);
		return sha;
	};
	const second = await makeSecond();
	const env = commandEnvironment(work, setup.hold, { amDir: fakeBin, gitEnv: setup.env });
	env.OMP_KIT_TEST_DISK_FREE_BYTES = "1000000000000000";
	env.OMP_KIT_TEST_CASE_CWD = work;
	const command = COMMANDS.find((entry) => entry.name === "land");
	if (command === undefined) throw new Error("land is not registered");
	const previousCwd = process.cwd();
	const previousEnv = { ...process.env };
	try {
		process.chdir(work);
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, env);
		const start = (sha: string) => {
			const flags: ParsedCommand["flags"] = new Map<string, string | true>([
				["--exact-parent", sha], ["--apply", true], ["--yes", true],
			]);
			return landCommand({ command, flags, json: true, robot: false });
		};
		const outcomes = await Promise.all([start(setup.reviewed), start(second)]);
		for (const outcome of outcomes) {
			expect(outcome.code, JSON.stringify(outcome)).toBe(0);
			expect(outcome.errors ?? []).not.toContainEqual(expect.objectContaining({ code: "LAND_EXACT_PARENT_NOT_TIP" }));
		}
	} finally {
		process.chdir(previousCwd);
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, previousEnv);
	}
	expect(remoteHead(work)).toBe(second);
}, fixtureDeadlineS(60) * 1000);

test("busy and release: a held lock reports LAND_BUSY and leaves it free after release", async () => {
	const state = stateDir("busy");
	const held = await acquireFleetLandLock("holder", fixtureDeadlineS(10) * 1000, state);
	expect("release" in held).toBe(true);
	if ("release" in held) {
		expect(readFleetLandHolder(state)?.owner).toBe("holder");
		const contender = await acquireFleetLandLock("contender", 75, state);
		expect("refusal" in contender).toBe(true);
		if ("refusal" in contender) {
			expect(contender.refusal.code).toBe("LAND_BUSY");
			expect(contender.refusal.message).toContain("holder");
		}
		held.release();
	}
	const again = await acquireFleetLandLock("next", fixtureDeadlineS(10) * 1000, state);
	expect("release" in again).toBe(true);
	if ("release" in again) {
		expect(readFleetLandHolder(state)?.owner).toBe("next");
		again.release();
	}
	expect(readFleetLandHolder(state)).toBeNull();
});

test("busy and release: a killed holder releases the lock", async () => {
	const state = stateDir("release");
	mkdirSync(state, { recursive: true, mode: 0o700 });
	const ready = join(state, "ready");
	const script = join(state, "holder.ts");
	writeFileSync(script, [
		`import { mkdirSync, writeFileSync } from "node:fs";`,
		`import { acquireFleetLandLock } from ${JSON.stringify(join(import.meta.dir, "../../src/land-fleet-lock.ts"))};`,
		`const lock = await acquireFleetLandLock("killed", 1000, ${JSON.stringify(state)});`,
		`if ("refusal" in lock) process.exit(2);`,
		`writeFileSync(${JSON.stringify(ready)}, "held\\n");`,
		`await new Promise(() => {});`,
		``,
	].join("\n"));
	const controller = new AbortController();
	const child = run(["bun", script], { deadline_s: fixtureDeadlineS(30), signal: controller.signal }).catch(() => undefined);
	const deadline = performance.now() + fixtureDeadlineS(18) * 1000;
	while (!existsSync(ready) && performance.now() < deadline) await Bun.sleep(20);
	expect(existsSync(ready), "holder child did not publish").toBe(true);
	const contender = await acquireFleetLandLock("contender", 75, state);
	expect("refusal" in contender).toBe(true);
	if ("refusal" in contender) expect(contender.refusal.code).toBe("LAND_BUSY");
	controller.abort(new Error("land-lock holder killed"));
	await child;
	const after = await acquireFleetLandLock("after", fixtureDeadlineS(10) * 1000, state);
	expect("release" in after).toBe(true);
	if ("release" in after) after.release();
	expect(readFleetLandHolder(state)).toBeNull();
}, fixtureDeadlineS(60) * 1000);

	test("busy and release: LAND_BUSY does not publish when the fleet lock is held", async () => {
	const setup = exactParentSetup();
	const state = stateDir("busy-cli");
	const stateRoot = state;
	const lock = await acquireFleetLandLock("blocker", fixtureDeadlineS(10) * 1000, stateRoot);
	expect("release" in lock).toBe(true);
	if (!("release" in lock)) throw new Error("holder not acquired");
	const env = commandEnvironment(setup.work, setup.hold, { amDir: setup.fakeBin, gitEnv: setup.env });
	env.OMP_KIT_TEST_DISK_FREE_BYTES = "1000000000000000";
	env.OMP_KIT_TEST_CASE_CWD = setup.work;
	// The CLI resolves XDG_STATE_HOME/omp-kit, and stateRoot already carries that suffix.
	const stateHome = dirname(stateRoot);
	env.OMP_KIT_LAND_LOCK_WAIT_MS = "2000";
	const outcome = await runFixtureAsync(
		["bun", cliPath, "land", "--exact-parent", setup.reviewed, "--apply", "--yes", "--json"],
		{ cwd: setup.work, env: { ...stringEnvironment(env), XDG_STATE_HOME: stateHome }, floor_s: fixtureDeadlineS(40), label: "land-lock busy cli" },
	);
	const body = JSON.parse(new TextDecoder().decode(outcome.stdout)) as { errors?: Array<{ code: string }> };
	expect(outcome.rc).toBe(1);
	expect(body.errors?.[0]?.code).toBe("LAND_BUSY");
	lock.release();
	const after = await acquireFleetLandLock("after-cli", fixtureDeadlineS(10) * 1000, state);
	expect("release" in after).toBe(true);
	if ("release" in after) after.release();
	expect(readFleetLandHolder(state)).toBeNull();
}, fixtureDeadlineS(60) * 1000);

test("a stale holder record does not block acquisition once the flock is free", async () => {
	const state = stateDir("stale");
	const lock = await acquireFleetLandLock("gone", fixtureDeadlineS(10) * 1000, state);
	expect("release" in lock).toBe(true);
	if ("release" in lock) {
		const dir = join(state, "land-fleet");
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		writeFileSync(join(dir, "holder.json"), JSON.stringify({ pid: 999999999, owner: "gone", since: "2026-12-09T00:00:00Z" }), { mode: 0o600 });
		lock.release();
	}
	const again = await acquireFleetLandLock("next", fixtureDeadlineS(10) * 1000, state);
	expect("release" in again).toBe(true);
	if ("release" in again) again.release();
	expect(existsSync(join(state, "land-fleet"))).toBe(true);
});

// LANDSERIAL1 (ompkit-auqbu): land takes the fleet lock itself; two seats queue.
// Affected-test source dependencies: src/land.ts src/land-fleet-lock.ts
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { acquireFleetLandLock, fleetLandLockScope, readFleetLandHolder, underFleetLandLock } from "../../src/land-fleet-lock.ts";
import { LAND_FLEET_LOCK_NAME, LAND_FLEET_LOCK_NAMESPACE } from "../../src/land-fleet-lock.ts";
import { tryPrivateLock } from "../../src/kitlib/lock.ts";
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

	test("busy and release: LAND_BUSY does not publish when the repository lock is held", async () => {
	const setup = exactParentSetup();
	const state = stateDir("busy-cli");
	const stateRoot = state;
	const scope = fleetLandLockScope(setup.work);
	const lock = await acquireFleetLandLock("blocker", fixtureDeadlineS(10) * 1000, stateRoot, scope);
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
	expect(readFleetLandHolder(state, scope)).toBeNull();
}, fixtureDeadlineS(60) * 1000);

test("different repository slots hold concurrently while the same slot serializes", async () => {
	const root = ownedTmp(`land-lock-scopes-${++globalThis.fixtureNumber}`).path;
	const repoFor = (name: string, url: string): string => {
		const dir = join(root, name);
		mkdirSync(dir, { recursive: true });
		git(dir, ["init", "-b", "main"]);
		git(dir, ["remote", "add", "origin", url]);
		return dir;
	};
	const scopeA = fleetLandLockScope(repoFor("a", "https://github.com/example/repo-a.git"));
	const scopeB = fleetLandLockScope(repoFor("b", "https://github.com/example/repo-b.git"));
	expect(scopeA).not.toBe(scopeB);
	const state = stateDir("scopes");
	const first = await acquireFleetLandLock("repo-a", fixtureDeadlineS(10) * 1000, state, scopeA);
	const second = await acquireFleetLandLock("repo-b", fixtureDeadlineS(10) * 1000, state, scopeB);
	expect("release" in first).toBe(true);
	expect("release" in second).toBe(true);
	const same = await acquireFleetLandLock("repo-a-second", 75, state, scopeA);
	expect("refusal" in same).toBe(true);
	if ("refusal" in same) expect(same.refusal.code).toBe("LAND_BUSY");
	if ("release" in first) first.release();
	if ("release" in second) second.release();
	expect(readFleetLandHolder(state, scopeA)).toBeNull();
	expect(readFleetLandHolder(state, scopeB)).toBeNull();
}, fixtureDeadlineS(60) * 1000);

test("linked worktrees share one repository slot without calling git", async () => {
	const root = ownedTmp(`land-lock-wt-${++globalThis.fixtureNumber}`).path;
	const main = join(root, "main");
	mkdirSync(main, { recursive: true });
	git(main, ["init", "-b", "main"]);
	git(main, ["remote", "add", "origin", "https://github.com/example/repo.git"]);
	writeFileSync(join(main, "a.txt"), "a bytes\n");
	git(main, ["add", "--", "a.txt"]);
	git(main, ["commit", "-qm", "feat(land): fixture candidate [test]"]);
	const wt = join(root, "wt");
	git(main, ["worktree", "add", "--detach", wt, "HEAD"]);
	const fakeBin = join(root, "fakebin");
	mkdirSync(fakeBin, { recursive: true });
	writeFileSync(join(fakeBin, "git"), "#!/bin/sh\nsleep 6\nexit 1\n", { mode: 0o755 });
	const previousPath = process.env.PATH ?? "";
	const state = stateDir("worktree");
	try {
		process.env.PATH = `${fakeBin}${delimiter}${previousPath}`;
		expect(fleetLandLockScope(main)).toBe(fleetLandLockScope(wt));
		const held = await acquireFleetLandLock("main", fixtureDeadlineS(10) * 1000, state, fleetLandLockScope(main));
		expect("release" in held).toBe(true);
		if ("release" in held) {
			const contender = await acquireFleetLandLock("wt", 75, state, fleetLandLockScope(wt));
			expect("refusal" in contender).toBe(true);
			if ("refusal" in contender) expect(contender.refusal.code).toBe("LAND_BUSY");
			held.release();
		}
	} finally {
		process.env.PATH = previousPath;
	}
	expect(readFleetLandHolder(state, fleetLandLockScope(main))).toBeNull();
}, fixtureDeadlineS(60) * 1000);

test("an unresolvable scope refuses through underFleetLandLock without running the body", async () => {
	let ran = false;
	let seen: { code: string; message: string; remediation: string } | undefined;
	const missing = join(ownedTmp(`land-lock-missing-${++globalThis.fixtureNumber}`).path, "no-repo");
	const result = await underFleetLandLock(
		"owner",
		1000,
		(code, message, remediation) => { seen = { code, message, remediation }; return `refused:${code}`; },
		async () => { ran = true; return "ran"; },
		() => fleetLandLockScope(missing),
	);
	expect(result).toBe("refused:LAND_LOCK_SCOPE_UNRESOLVED");
	expect(ran).toBe(false);
	expect(seen?.code).toBe("LAND_LOCK_SCOPE_UNRESOLVED");
	expect(seen?.remediation).toContain("nothing was published");
});

test("an ovnfs-like checkout shares the main copy's slot for the same push target", async () => {
	const root = ownedTmp(`land-lock-ovnfs-${++globalThis.fixtureNumber}`).path;
	const main = join(root, "main");
	mkdirSync(main, { recursive: true });
	git(main, ["init", "-b", "main"]);
	git(main, ["remote", "add", "origin", "https://github.com/Example/Repo.git"]);
	const store = join(root, "store");
	mkdirSync(store, { recursive: true });
	writeFileSync(join(store, "config"), `[remote "origin"]\n\turl = https://github.com/Example/Repo.git\n`);
	const ovnfsLike = join(root, "ovnfs");
	mkdirSync(ovnfsLike, { recursive: true });
	writeFileSync(join(ovnfsLike, ".git"), "gitdir: ../store\n");
	expect(fleetLandLockScope(main)).toBe(fleetLandLockScope(ovnfsLike));
}, fixtureDeadlineS(60) * 1000);

test("ssh and https forms of one repo share a slot; a different repo does not", async () => {
	const root = ownedTmp(`land-lock-forms-${++globalThis.fixtureNumber}`).path;
	const repoFor = (name: string, url: string): string => {
		const dir = join(root, name);
		mkdirSync(dir, { recursive: true });
		git(dir, ["init", "-b", "main"]);
		git(dir, ["remote", "add", "origin", url]);
		return dir;
	};
	const ssh = fleetLandLockScope(repoFor("ssh", "git@github.com:Owner/Repo.git"));
	const https = fleetLandLockScope(repoFor("https", "https://github.com/Owner/Repo.git"));
	const other = fleetLandLockScope(repoFor("other", "https://github.com/Owner/Other.git"));
	expect(ssh).toBe(https);
	expect(ssh).not.toBe(other);
}, fixtureDeadlineS(60) * 1000);

test("an old machine-wide lock refuses a new land with LAND_BUSY without running the body", async () => {
	const root = ownedTmp(`land-lock-legacy-${++globalThis.fixtureNumber}`).path;
	const repo = join(root, "repo");
	mkdirSync(repo, { recursive: true });
	git(repo, ["init", "-b", "main"]);
	git(repo, ["remote", "add", "origin", "https://github.com/example/legacy.git"]);
	const stateHome = join(root, "statehome");
	mkdirSync(stateHome, { recursive: true });
	const state = join(stateHome, "omp-kit");
	const previous = process.env.XDG_STATE_HOME;
	process.env.XDG_STATE_HOME = stateHome;
	try {
		const legacy = await acquireFleetLandLock("old", fixtureDeadlineS(10) * 1000, state);
		expect("release" in legacy).toBe(true);
		if (!("release" in legacy)) throw new Error("legacy holder not acquired");
		let ran = false;
		let seen: { code: string; message: string; remediation: string } | undefined;
		const refused = await underFleetLandLock(
			"new",
			1000,
			(code, message, remediation) => { seen = { code, message, remediation }; return `refused:${code}`; },
			async () => { ran = true; return "ran"; },
			() => fleetLandLockScope(repo),
		);
		expect(refused).toBe("refused:LAND_BUSY");
		expect(ran).toBe(false);
		expect(seen?.message).toContain("old machine-wide lock");
		legacy.release();
		const after = await underFleetLandLock(
			"new",
			1000,
			(code) => `refused:${code}`,
			async () => { ran = true; return "ran"; },
			() => fleetLandLockScope(repo),
		);
		expect(after).toBe("ran");
		expect(ran).toBe(true);
		// A legacy holder with no holder sidecar refuses LAND_BUSY instead of crashing on the record.
		const raw = tryPrivateLock({ namespace: LAND_FLEET_LOCK_NAMESPACE, name: LAND_FLEET_LOCK_NAME }, { state_dir: state });
		expect(raw).not.toBeNull();
		const rawRefused = await underFleetLandLock(
			"new",
			1000,
			(code) => `refused:${code}`,
			async () => "ran",
			() => fleetLandLockScope(repo),
		);
		expect(rawRefused).toBe("refused:LAND_BUSY");
		raw?.release();
	} finally {
		if (previous === undefined) delete process.env.XDG_STATE_HOME;
		else process.env.XDG_STATE_HOME = previous;
	}
}, fixtureDeadlineS(60) * 1000);

test("concurrent new lands probing the legacy machine-wide lock coexist", async () => {
	const root = ownedTmp(`land-lock-probe-${++globalThis.fixtureNumber}`).path;
	const stateHome = join(root, "statehome");
	mkdirSync(stateHome, { recursive: true });
	const previous = process.env.XDG_STATE_HOME;
	process.env.XDG_STATE_HOME = stateHome;
	const waitMs = fixtureDeadlineS(10) * 1000;
	const refused: string[] = [];
	try {
		for (let i = 0; i < 25; i++) {
			const [a, b] = await Promise.all([`probe-a-${i}`, `probe-b-${i}`].map((scope) => underFleetLandLock(
				"new",
				waitMs,
				(code) => `refused:${code}`,
				async () => "ran",
				scope,
			)));
			if (a !== "ran" || b !== "ran") refused.push(`${String(i)}:${a},${b}`);
		}
		expect(refused).toEqual([]);
	} finally {
		if (previous === undefined) delete process.env.XDG_STATE_HOME;
		else process.env.XDG_STATE_HOME = previous;
	}
}, fixtureDeadlineS(60) * 1000);

test("a missing push target refuses LAND_LOCK_SCOPE_UNRESOLVED without running the body", async () => {
	const repo = join(ownedTmp(`land-lock-no-origin-${++globalThis.fixtureNumber}`).path, "repo");
	mkdirSync(repo, { recursive: true });
	git(repo, ["init", "-b", "main"]);
	let ran = false;
	let seen: { code: string; message: string; remediation: string } | undefined;
	const result = await underFleetLandLock(
		"owner",
		1000,
		(code, message, remediation) => { seen = { code, message, remediation }; return `refused:${code}`; },
		async () => { ran = true; return "ran"; },
		() => fleetLandLockScope(repo),
	);
	expect(result).toBe("refused:LAND_LOCK_SCOPE_UNRESOLVED");
	expect(ran).toBe(false);
	expect(seen?.remediation).toContain("nothing was published");
}, fixtureDeadlineS(60) * 1000);

test("two publishers with the same parent serialize on push: the second push fails and the tip stays first", async () => {
	const root = ownedTmp(`land-lock-same-parent-${++globalThis.fixtureNumber}`).path;
	const bare = join(root, "remote.git");
	const seed = join(root, "seed");
	mkdirSync(seed, { recursive: true });
	git(seed, ["init", "-b", "main"]);
	writeFileSync(join(seed, "base.txt"), "base bytes\n");
	git(seed, ["add", "--", "base.txt"]);
	git(seed, ["commit", "-qm", "feat(land): base candidate [test]"]);
	git(seed, ["init", "--bare", "-b", "main", bare]);
	git(seed, ["remote", "add", "origin", bare]);
	git(seed, ["push", "-q", "origin", "HEAD:refs/heads/main"]);
	git(root, ["clone", "-q", bare, "first"]);
	git(root, ["clone", "-q", bare, "second"]);
	const first = join(root, "first");
	const second = join(root, "second");
	writeFileSync(join(first, "first.txt"), "first bytes\n");
	git(first, ["add", "--", "first.txt"]);
	git(first, ["commit", "-qm", "feat(land): first candidate [test]"]);
	writeFileSync(join(second, "second.txt"), "second bytes\n");
	git(second, ["add", "--", "second.txt"]);
	git(second, ["commit", "-qm", "feat(land): second candidate [test]"]);
	const firstSha = git(first, ["rev-parse", "HEAD"]).trim();
	git(first, ["push", "-q", "origin", "HEAD:refs/heads/main"]);
	expect(() => git(second, ["push", "origin", "HEAD:refs/heads/main"])).toThrow();
	expect(git(bare, ["rev-parse", "refs/heads/main"]).trim()).toBe(firstSha);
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

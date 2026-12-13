// Affected-test source dependencies: src/land.ts, src/scratch.ts, src/fleet-guard/seat-end.ts
// LANDCWD1 (ompkit-kevpv): `omp-kit land` and `omp-kit scratch new` started inside an ovnfs checkout must run in the
// checkout's source folder, the canonical repository. The checkout tree is an NFS view (the parent gate export under it
// fails ENOTSUP) and its tags are a copy from when it opened; an unresolvable source is refused LAND_CANONICAL_REQUIRED.
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import type * as LandModule from "../../src/land.ts";
import type { ParsedCommand } from "../../src/cli.ts";
import { COMMANDS } from "../../src/commands.ts";
import { createScratch, parseOwnerFile, resolveCheckoutRoot, type InspectDeps, type LivenessDeps, type ScratchRunner } from "../../src/scratch.ts";
import { createSeatScratch } from "../../src/fleet-guard/seat-end.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";
import { LAND_DEFAULT_TIMEOUT_MS, cliPath, commandEnvironment, git, remoteHead, responseCode, scratch, templateBare } from "./private-index-land.helpers.ts";

// The module is runtime-selected: a planted box sets LAND_MODULE to the parent commit's src/land.ts (relative to this
// file), so this one test file runs against either implementation. A static import cannot express that.
const land = (await import(process.env.LAND_MODULE ?? "../../src/land.ts")) as typeof LandModule;

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

/** `ovnfs new --name N --rev R` as a git clone of the calling repository detached at R (no cpSync: the suite also runs in an
 * ovnfs NFS checkout, where copyfile fails ENOTSUP), keeping the same origin; `rm N` removes it. */
function writeOvnfs(fakeBin: string): void {
	const script = [
		"#!/bin/sh",
		'case "$1" in',
		"  new)",
		'    shift; name=""; rev=""',
		'    while [ $# -gt 0 ]; do case "$1" in --name) name="$2"; shift 2 ;; --rev) rev="$2"; shift 2 ;; *) shift ;; esac; done',
		'    dest="$OVNFS_COPY_ROOT/$name"',
		'    git clone -q --no-hardlinks "$PWD" "$dest" || exit 1',
		'    git -C "$dest" remote set-url origin "$(git remote get-url origin)" || exit 1',
		'    git -C "$dest" checkout -q --detach "$rev" || exit 1',
		'    printf "%s\\n" "$dest" ;;',
		"  rm)",
		'    rm -rf "$OVNFS_COPY_ROOT/$2" ;;',
		"  *) exit 2 ;;",
		"esac",
		"",
	].join("\n");
	writeFileSync(join(fakeBin, "ovnfs"), script);
	chmodSync(join(fakeBin, "ovnfs"), 0o755);
}

/** A work clone of a bare origin whose parent ships its own gate (so land exports and runs the parent's gate), one reviewed
 * commit built directly on the origin tip, and a fake-ovnfs state root (OVNFS_STATE) under which checkouts keep their git dirs. */
function setup(gateLog: string, registered?: { script: string; input: string; hidden?: boolean }) {
	const id = globalThis.fixtureNumber++;
	const bare = join(scratch, `cwd-origin-${id}.git`);
	const work = realpathSync((() => { const path = join(scratch, `cwd-work-${id}`); git(scratch, ["clone", "-q", "--bare", "--no-hardlinks", templateBare, bare]); git(scratch, ["clone", "-q", "--no-hardlinks", bare, path]); return path; })());
	mkdirSync(join(work, ".git", "info"), { recursive: true });
	writeFileSync(join(work, ".git", "info", "exclude"), "/var/agent-tmp/\n", { flag: "a" });
	mkdirSync(join(work, "scripts"), { recursive: true });
	mkdirSync(join(work, "var", "agent-tmp"), { recursive: true });
	// The parent's own gate: records the repository it was told judges objects and the directory it runs from.
	writeFileSync(join(work, "scripts", "fresh-gate.sh"), `#!/bin/sh\nprintf 'repo=%s cwd=%s\\n' "$FRESH_GATE_REPO" "$(pwd)" >> ${JSON.stringify(gateLog)}\nprintf 'FRESH-GATE: GREEN commit=%s\\n' "$2"\n`);
	git(work, ["add", "--", "scripts/fresh-gate.sh"]);
	if (registered !== undefined) {
		mkdirSync(join(work, ".omp"), { recursive: true });
		writeFileSync(join(work, ".omp", "push-check"), registered.script, { mode: 0o755 });
		git(work, ["add", "--", ".omp/push-check"]);
	}
	git(work, ["commit", "-m", "feat(gate): the parent ships its own gate [test]"]);
	git(work, ["-c", "core.hooksPath=/dev/null", "push", "-q", "origin", "HEAD:refs/heads/main"]);
	const base = remoteHead(work);
	git(work, ["switch", "-q", "-c", "reviewed"]);
	writeFileSync(join(work, "reviewed.txt"), registered?.input ?? "reviewed bytes\n");
	git(work, ["add", "--", "reviewed.txt"]);
	if (registered?.hidden) {
		writeFileSync(join(work, ".gitattributes"), "/reviewed.txt export-ignore export-subst\n");
		git(work, ["add", "--", ".gitattributes"]);
	}
	git(work, ["commit", "-m", "feat(land): reviewed exact-parent commit [test]"]);
	const reviewed = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["switch", "-q", "main"]);
	const fakeBin = join(scratch, `cwd-bin-${id}`);
	mkdirSync(fakeBin);
	writeOvnfs(fakeBin);
	const copyRoot = join(scratch, `cwd-co-${id}`);
	mkdirSync(copyRoot);
	const state = join(scratch, `cwd-ovnfs-state-${id}`);
	mkdirSync(join(state, "git"), { recursive: true });
	const hold = [{ agent: "DarkFern", path: "reviewed.txt", exclusive: true, remaining_seconds: 3600 }];
	return { id, work, bare, base, reviewed, fakeBin, hold, state, env: { OVNFS_COPY_ROOT: copyRoot, OVNFS_STATE: state } };
}

/** An ovnfs-style checkout of `work`: its git dir lives under the ovnfs state root, and its git config names the checkout and its source. */
function checkoutOf(fixture: ReturnType<typeof setup>, source: string): string {
	const name = `kevpv-co-${fixture.id}`;
	const checkout = join(scratch, `cwd-checkout-${fixture.id}`);
	git(scratch, ["clone", "-q", "--no-hardlinks", "--separate-git-dir", join(fixture.state, "git", name), fixture.work, checkout]);
	git(checkout, ["config", "ovnfs.checkout", name]);
	git(checkout, ["config", "ovnfs.source", source]);
	return realpathSync(checkout);
}

/** Run landCommand in this process from `cwd` under exactly `env`, restoring cwd and every variable afterwards. */
async function landIn(cwd: string, env: NodeJS.ProcessEnv, flags: [string, string | true][]) {
	const before = process.cwd();
	const saved = { ...process.env };
	for (const key of Object.keys(process.env)) delete process.env[key];
	for (const [key, value] of Object.entries(env)) if (value !== undefined) process.env[key] = value;
	try {
		process.chdir(cwd);
		const command = COMMANDS.find((entry) => entry.name === "land");
		if (command === undefined) throw new Error("land is not registered");
		const request: ParsedCommand = { command, flags: new Map(flags), json: true, robot: false };
		return await land.landCommand(request);
	} finally {
		process.chdir(before);
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, saved);
	}
}

test("LANDCWD1 land started inside an ovnfs checkout gates and publishes from the canonical repository", async () => {
	const gateLog = join(scratch, `cwd-gate-${globalThis.fixtureNumber}.log`);
	writeFileSync(gateLog, "");
	const fixture = setup(gateLog);
	const checkout = checkoutOf(fixture, fixture.work);
	const env = commandEnvironment(fixture.work, fixture.hold, { amDir: fixture.fakeBin, gitEnv: fixture.env });
	// This file never declares the pull-request CI seam itself, so a value a sibling file left on process.env
	// (CI runs the shard in one process) would otherwise decide the reading: with OMP_KIT_GH left set, land asks
	// the real gh for a pull request that cannot exist and refuses LAND_PR_CI_UNAVAILABLE. Pin both to the
	// fixture's declared scope, which is what an unreachable GitHub remote means for this isolated bare origin.
	env.OMP_KIT_PR_CI_SCOPE = "not-applicable";
	delete env.OMP_KIT_GH;
	const result = await landIn(checkout, env, [["--exact-parent", fixture.reviewed], ["--apply", true], ["--yes", true]]);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(result.data).toMatchObject({ overall: "PUSHED" });
	expect(remoteHead(fixture.work)).toBe(fixture.reviewed);
	// The parent's gate ran once, told the canonical repository (never the checkout) judges objects, from an export
	// under the canonical repository's own var/agent-tmp (never one under the checkout's NFS view).
	const rows = readFileSync(gateLog, "utf8").trim().split("\n");
	expect(rows).toHaveLength(1);
	expect(rows[0]!.startsWith(`repo=${fixture.work} cwd=${join(fixture.work, "var", "agent-tmp")}/`), rows[0]).toBe(true);
	expect(existsSync(join(checkout, "var", "agent-tmp"))).toBe(false);
});

test("LANDCWD1 land started inside a checkout whose source cannot be resolved is refused LAND_CANONICAL_REQUIRED before anything runs", async () => {
	const gateLog = join(scratch, `cwd-gate-${globalThis.fixtureNumber}.log`);
	writeFileSync(gateLog, "");
	const fixture = setup(gateLog);
	const checkout = checkoutOf(fixture, join(scratch, `cwd-no-such-source-${fixture.id}`));
	const env = commandEnvironment(fixture.work, fixture.hold, { amDir: fixture.fakeBin, gitEnv: fixture.env });
	const result = await landIn(checkout, env, [["--exact-parent", fixture.reviewed], ["--apply", true], ["--yes", true]]);
	expect(result.code).not.toBe(0);
	expect(responseCode({ errors: result.errors })).toBe("LAND_CANONICAL_REQUIRED");
	expect(remoteHead(fixture.work)).toBe(fixture.base);
	expect(readFileSync(gateLog, "utf8")).toBe("");
});

test.each(["good", "bad", "disk"] as const)("LANDCHECKROOT1 exact-parent registered check: %s", async (sample) => {
	const id = globalThis.fixtureNumber;
	const gateLog = join(scratch, `registered-gate-${id}.log`);
	const checkLog = join(scratch, `registered-check-${id}.log`);
	// The healthy case also proves that committed archive attributes cannot hide or
	// change the checked bytes. It needs no second checkout or publication fixture.
	const input = sample === "good" ? "candidate good $Format:%H$\n" : "candidate bad\n";
	const canonical = sample === "good" ? "candidate bad\n" : "candidate good $Format:%H$\n";
	const body = [
		"#!/bin/sh",
		"set -eu",
		'body=$(cat reviewed.txt)',
		'printf "%s\\n" "$OMP_LAND_REPOSITORY" "$OMP_LAND_CANDIDATE_SHA" "$body" >> "$REGISTERED_CHECK_LOG"',
		'[ "$body" = \'candidate good $Format:%H$\' ]',
		"",
	].join("\n");
	const fixture = setup(gateLog, { script: body, input, hidden: sample === "good" });
	writeFileSync(join(fixture.work, "reviewed.txt"), canonical);
	const hold = sample === "good"
		? [...fixture.hold, { agent: "DarkFern", path: ".gitattributes", exclusive: true, remaining_seconds: 3600 }]
		: fixture.hold;
	const env = commandEnvironment(fixture.work, hold, { amDir: fixture.fakeBin, gitEnv: fixture.env });
	delete env.OMP_KIT_GH;
	env.REGISTERED_CHECK_LOG = checkLog;
	if (sample === "disk") {
		// Start Bun with the fixture PATH: spawnSync's implicit environment is the
		// launch environment, not the process.env edits made by landIn.
		env.TMPDIR = join(fixture.work, "var", "agent-tmp", "check-source");
		mkdirSync(env.TMPDIR);
		env.PROBE_LOG = join(scratch, `registered-disk-${id}.log`);
		writeFileSync(join(fixture.fakeBin, "sbh"), [
			"#!/bin/sh",
			'set -- "$OVNFS_COPY_ROOT"/*',
			'q=0',
			'if [ -d "$1" ]; then',
			'  q=9000000000000000',
			'  set -- "$TMPDIR"/land-check-source.*',
			'  if [ -e "$1" ]; then echo created; else echo absent; fi >> "$PROBE_LOG"',
			'fi',
			`printf '{"reserve_state":{"burst":{"q99_bytes":%s}}}\\n' "$q"`,
			"",
		].join("\n"), { mode: 0o755 });
		delete env.OMP_KIT_DISK_BURST_BYTES;
		env.OMP_KIT_TEST_DISK_FREE_BYTES = "1000000000000000";
		env.OMP_KIT_TEST_CASE_CWD = fixture.work;
		const replay = await runFixtureAsync([process.execPath, "-e", `
			const { landCommand } = await import(process.argv[1]);
			const { COMMANDS } = await import(process.argv[2]);
			const result = await landCommand({ command: COMMANDS.find((entry) => entry.name === "land"),
				flags: new Map([["--exact-parent", process.argv[3]], ["--apply", true], ["--yes", true]]),
				json: true, robot: false });
			console.log(JSON.stringify(result));
			process.exitCode = result.code;
		`, process.env.LAND_MODULE ?? resolve(import.meta.dir, "../../src/land.ts"),
			resolve(import.meta.dir, "../../src/commands.ts"), fixture.reviewed],
			{ cwd: fixture.work, env, label: "LANDCHECKROOT1 destination disk refusal" });
		const output = new TextDecoder().decode(replay.stdout);
		expect(replay.rc, output).toBe(77);
		expect(JSON.parse(output).data).toMatchObject({ check: { status: "UNRUN", reason: "candidate_source_disk_refused" } });
		expect(readFileSync(env.PROBE_LOG, "utf8")).toBe("absent\n");
		expect(existsSync(checkLog)).toBe(false);
		expect(remoteHead(fixture.work)).toBe(fixture.base);
		return;
	}
	const result = await landIn(fixture.work, env, [["--exact-parent", fixture.reviewed], ["--apply", true], ["--yes", true]]);
	const output = JSON.stringify(result);
	// Read the actual registered program's observation first so the planted parent
	// fails for the wrong root, not for setup, a refused gate, or missing tooling.
	expect(existsSync(checkLog), output).toBe(true);
	expect(readFileSync(checkLog, "utf8"), "LANDCHECKROOT1 registered program read the wrong source root")
		.toBe(`${fixture.work}\n${fixture.reviewed}\n${input}`);
	const passed = sample !== "bad";
	expect(result.code, output).toBe(passed ? 0 : 1);
	expect(result.data).toMatchObject({ check: { status: passed ? "PASS" : "FAIL", checked_sha: fixture.reviewed } });
	expect(remoteHead(fixture.work)).toBe(passed ? fixture.reviewed : fixture.base);
	expect(readFileSync(join(fixture.work, "reviewed.txt"), "utf8")).toBe(canonical);
});

const clearRun: ScratchRunner = () => ({ code: 1, stdout: "", stderr: "" });
const live: LivenessDeps = { signalAlive: () => false, psVisible: () => false, processStart: () => "Mon Oct 18 17:32:44 2026",
	probe: (owner) => ({ state: "dead", evidence: { pid: owner.pid, recorded_start: owner.start, observed_start: null, stat: null, signal0: "esrch", reason: "planted: no such pid" } }) };
const scratchDeps: InspectDeps = { liveness: live, run: clearRun, now: Date.parse("2026-12-04T20:00:00.000Z"), callerSeat: () => ({ agent: null, sessions: [], main: null }) };

/** `scratch new` as the CLI runs it: the working directory is the repo that will own the scratch. */
function scratchNewIn(cwd: string, state: string, root: string) {
	const before = process.cwd();
	const savedRoots = process.env.OMP_KIT_SCRATCH_ROOTS;
	const savedState = process.env.OVNFS_STATE;
	process.env.OMP_KIT_SCRATCH_ROOTS = root;
	process.env.OVNFS_STATE = state;
	try {
		process.chdir(cwd);
		return createScratch("kevpv", resolve(process.cwd()), scratchDeps, {}, false, join(state, "scratch-budgets.json"));
	} finally {
		process.chdir(before);
		for (const [key, value] of [["OMP_KIT_SCRATCH_ROOTS", savedRoots], ["OVNFS_STATE", savedState]] as const) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

test("LANDCWD1 scratch new started inside an ovnfs checkout creates its dir under the canonical repository", () => {
	const fixture = setup(join(scratch, `cwd-gate-${globalThis.fixtureNumber}.log`));
	const checkout = checkoutOf(fixture, fixture.work);
	const root = join(fixture.work, "var", "agent-tmp");
	const created = scratchNewIn(checkout, fixture.state, root);
	expect(created, JSON.stringify(created)).toMatchObject({ ok: true, reason: "created" });
	expect(created.dir.startsWith(`${root}/`), created.dir).toBe(true);
	expect(parseOwnerFile(readFileSync(join(created.dir, ".owner"), "utf8"))).toMatchObject({ repo: fixture.work });
	expect(existsSync(join(checkout, "var", "agent-tmp"))).toBe(false);
});

test("LANDCWD1 scratch new started inside a checkout whose source cannot be resolved is refused and creates nothing", () => {
	const fixture = setup(join(scratch, `cwd-gate-${globalThis.fixtureNumber}.log`));
	const checkout = checkoutOf(fixture, join(scratch, `cwd-no-such-source-${fixture.id}`));
	const refused = scratchNewIn(checkout, fixture.state, join(fixture.work, "var", "agent-tmp"));
	expect(refused).toMatchObject({ ok: false, reason: "checkout-source-unresolved" });
	expect(existsSync(join(checkout, "var"))).toBe(false);
});

test("LANDCWD1 land --paths started inside a checkout is refused LAND_CANONICAL_REQUIRED naming the canonical command, before anything runs", async () => {
	const gateLog = join(scratch, `cwd-gate-${globalThis.fixtureNumber}.log`);
	writeFileSync(gateLog, "");
	const fixture = setup(gateLog);
	const checkout = checkoutOf(fixture, fixture.work);
	const env = commandEnvironment(fixture.work, fixture.hold, { amDir: fixture.fakeBin, gitEnv: fixture.env });
	const result = await landIn(checkout, env, [["--paths", "reviewed.txt"], ["--apply", true], ["--yes", true]]);
	expect(result.code).not.toBe(0);
	expect(responseCode({ errors: result.errors })).toBe("LAND_CANONICAL_REQUIRED");
	expect(JSON.stringify(result.errors)).toContain(`cd ${fixture.work} && omp-kit land --checkout kevpv-co-${fixture.id}`);
	expect(remoteHead(fixture.work)).toBe(fixture.base);
	expect(readFileSync(gateLog, "utf8")).toBe("");
});

test("LANDCWD1 a source folder that is a subdirectory of a repository, not its top, is unresolved: land and scratch new refuse", async () => {
	const gateLog = join(scratch, `cwd-gate-${globalThis.fixtureNumber}.log`);
	writeFileSync(gateLog, "");
	const fixture = setup(gateLog);
	const checkout = checkoutOf(fixture, join(fixture.work, "scripts"));
	const located = withEnv({ OVNFS_STATE: fixture.state }, () => resolveCheckoutRoot(checkout));
	expect(located).toMatchObject({ kind: "unresolved" });
	expect(JSON.stringify(located)).toContain("is not the top of a git work tree");
	const env = commandEnvironment(fixture.work, fixture.hold, { amDir: fixture.fakeBin, gitEnv: fixture.env });
	const result = await landIn(checkout, env, [["--exact-parent", fixture.reviewed], ["--apply", true], ["--yes", true]]);
	expect(responseCode({ errors: result.errors })).toBe("LAND_CANONICAL_REQUIRED");
	expect(remoteHead(fixture.work)).toBe(fixture.base);
	expect(readFileSync(gateLog, "utf8")).toBe("");
	expect(scratchNewIn(checkout, fixture.state, join(fixture.work, "var", "agent-tmp"))).toMatchObject({ ok: false, reason: "checkout-source-unresolved" });
});

/** Run `fn` with these variables set (undefined deletes them), restoring each afterwards. */
function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
	const saved: Record<string, string | undefined> = {};
	for (const key of Object.keys(vars)) saved[key] = process.env[key];
	const apply = (values: Record<string, string | undefined>) => {
		for (const [key, value] of Object.entries(values)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	};
	apply(vars);
	try { return fn(); } finally { apply(saved); }
}

function plainRepo(id: number, tag: string): string {
	const dir = join(scratch, `cwd-plain-${id}-${tag}`);
	mkdirSync(dir);
	git(dir, ["init", "-q"]);
	return realpathSync(dir);
}

/** `omp-kit scratch new` as a subprocess, so git sees exactly this environment (a test process's later process.env edits never reach a child it spawns
 * without an explicit env). Both roots are allowed, so a wrongly resolved root shows as the wrong dir, not as an unrecognised root. */
function cliScratchNew(cwd: string, fixture: ReturnType<typeof setup>, label: string, roots: string[], extra: Record<string, string> = {}): { rc: number | null; out: string; err: string; dir: string | null } {
	const home = join(scratch, `cwd-home-${fixture.id}-${label}`);
	mkdirSync(join(home, ".local", "state"), { recursive: true });
	const run = runFixture([process.execPath, cliPath, "scratch", "new", "--label", label, "--json"], { cwd, label: `scratch new ${label}`,
		env: { PATH: process.env.PATH, HOME: home, XDG_STATE_HOME: join(home, ".local", "state"), OVNFS_STATE: fixture.state,
			OMP_KIT_SCRATCH_ROOTS: roots.join(delimiter), GIT_CONFIG_GLOBAL: "/dev/null", ...extra } });
	const decoder = new TextDecoder();
	const out = decoder.decode(run.stdout);
	let dir: string | null = null;
	try {
		const envelope: { data?: { dir?: string } } = JSON.parse(out);
		dir = envelope.data?.dir ?? null;
	} catch { /* a refusal prints no dir */ }
	return { rc: run.rc, out, err: decoder.decode(run.stderr), dir };
}

test("LANDCWD1 ovnfs.* from global, GIT_CONFIG_COUNT or -c config never makes a plain repository a checkout", () => {
	const fixture = setup(join(scratch, `cwd-gate-${globalThis.fixtureNumber}.log`));
	const globalFile = join(scratch, `cwd-global-${fixture.id}.gitconfig`);
	writeFileSync(globalFile, `[ovnfs]\n\tcheckout = leak-co\n\tsource = ${fixture.work}\n`);
	const planted: Record<string, Record<string, string>> = {
		global: { GIT_CONFIG_GLOBAL: globalFile },
		count: { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "ovnfs.checkout", GIT_CONFIG_VALUE_0: "leak-co", GIT_CONFIG_KEY_1: "ovnfs.source", GIT_CONFIG_VALUE_1: fixture.work },
		dashC: { GIT_CONFIG_PARAMETERS: `'ovnfs.checkout=leak-co' 'ovnfs.source=${fixture.work}'` },
	};
	const sourceRoot = join(fixture.work, "var", "agent-tmp");
	for (const [tag, vars] of Object.entries(planted)) {
		const plain = plainRepo(fixture.id, tag);
		const plainRoot = join(plain, "var", "agent-tmp");
		// The plant is live: plain `git config` in the repository sees the foreign source.
		expect(withEnv(vars, () => git(plain, ["config", "--get", "ovnfs.source"]).trim()), tag).toBe(fixture.work);
		// And scratch new still keeps the plain repository's own root, never the planted source's.
		const made = cliScratchNew(plain, fixture, `kevpv${tag}`, [plainRoot, sourceRoot], vars);
		expect(made.rc, `${tag} ${made.out} ${made.err}`).toBe(0);
		expect(made.dir?.startsWith(`${plainRoot}/`), `${tag} ${made.dir}`).toBe(true);
		expect(readdirSync(sourceRoot), tag).toEqual([]);
	}
});

test("LANDCWD1 an inherited GIT_DIR or GIT_WORK_TREE never makes the directory asked about a checkout", () => {
	const fixture = setup(join(scratch, `cwd-gate-${globalThis.fixtureNumber}.log`));
	const checkout = checkoutOf(fixture, fixture.work);
	const plain = plainRepo(fixture.id, "gitdir");
	const plainRoot = join(plain, "var", "agent-tmp");
	const sourceRoot = join(fixture.work, "var", "agent-tmp");
	const made = cliScratchNew(plain, fixture, "kevpvgitdir", [plainRoot, sourceRoot],
		{ GIT_DIR: join(fixture.state, "git", `kevpv-co-${fixture.id}`), GIT_WORK_TREE: checkout });
	expect(made.rc, `${made.out} ${made.err}`).toBe(0);
	expect(made.dir?.startsWith(`${plainRoot}/`), `${made.dir}`).toBe(true);
	expect(readdirSync(sourceRoot)).toEqual([]);
});

test("LANDCWD1 the seat scratch dir made twice by one process inside a checkout is the same dir under the canonical source", () => {
	const fixture = setup(join(scratch, `cwd-gate-${globalThis.fixtureNumber}.log`));
	const checkout = checkoutOf(fixture, fixture.work);
	const root = join(fixture.work, "var", "agent-tmp");
	const identity = { agent: "KevpvFix", session: "01a1502a-5647-76ba-89c5-949087f3e281" };
	const ledgerPath = join(fixture.state, "seat-budgets.json");
	withEnv({ OVNFS_STATE: fixture.state, OMP_KIT_SCRATCH_ROOTS: root }, () => {
		const first = createSeatScratch(checkout, { ledgerPath }, identity);
		expect(first, JSON.stringify(first)).toEqual({ dir: join(root, `omp.${process.pid}`) });
		// Same-process re-init: createScratch refuses the existing name, and the owner check must find it where it was made.
		expect(createSeatScratch(checkout, { ledgerPath }, identity)).toEqual(first);
	});
	expect(existsSync(join(checkout, "var"))).toBe(false);
});

test("LANDCWD1 the scratch new command run in an ovnfs checkout prints a dir under the canonical source and leaves the checkout alone", () => {
	const fixture = setup(join(scratch, `cwd-gate-${globalThis.fixtureNumber}.log`));
	const checkout = checkoutOf(fixture, fixture.work);
	const root = join(fixture.work, "var", "agent-tmp");
	const made = cliScratchNew(checkout, fixture, "kevpvcli", [root]);
	expect(made.rc, `${made.out} ${made.err}`).toBe(0);
	expect(made.dir?.startsWith(`${root}/`), `${made.dir}`).toBe(true);
	expect(existsSync(join(made.dir ?? "", ".owner"))).toBe(true);
	expect(existsSync(join(checkout, "var"))).toBe(false);
});

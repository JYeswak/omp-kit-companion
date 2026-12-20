import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type * as DetailModule from "../../src/land-checkout-detail.ts";
import type * as LandModule from "../../src/land.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";

// PLANTWIRE1 (ompkit-4id49): plant-parent.sh sets LAND_MODULE / LAND_CHECKOUT_DETAIL_MODULE
// to the parent module copies for the planted run; a static import cannot. Parent fab5380f
// exports landGitDetail but NOT git (and has no hookfreeSwitchSync or detail module), so every
// test fails counted at the parent BEFORE touching a parent-missing symbol: each opens with a
// behavioral anchor through parent-exported symbols only (landGitDetail, runFixture, typeof),
// and the live candidate-side calls below it never run there. The lazy detail-module imports are
// belt and braces for the same reason.
const land = (await import(process.env.LAND_MODULE ?? "../../src/land.ts")) as typeof LandModule;

// LANDCHECKOUTSILENT1 (ompkit-4id49): land's private exact-parent checkout refusal names its cause.
// Four deterministic fixture replays, no ovnfs, no tracker, no network.

const ROOT = join(import.meta.dir, "..", "..");
const SCRIPTS = join(ROOT, "scripts");

// Planted product deadline under test (not a fixture timeout): the timeout test's hook sleeps 5x
// longer, so the deadline kill is deterministic rather than a timing race.
const SWITCH_DEADLINE_MS = 200;
// Elapsed basis: hook-free git ops in this tiny fixture measure ~0.05 s on this host and every
// run has stayed under the bound; p99=0.5 s is claimed conservatively with 4x headroom to the
// 2000 ms bound, so a loaded host still passes while any hook run (3 s sleep) exceeds it.
const HOOKFREE_SWITCH_BOUND_MS = 2000;
// Product deadline for the ordinary-switch side (not a fixture timeout): the hook alone sleeps
// 3 s and a loaded host adds scheduling delay, so 120 s keeps the proof off the deadline.
const ORDINARY_SWITCH_DEADLINE_MS = 120_000;
const HOOK_SLEEP_S = 3;

function gitEnv(base: string): Record<string, string> {
	const env: Record<string, string> = { ...(process.env as Record<string, string>) };
	for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) delete env[name];
	return { ...env, GIT_CEILING_DIRECTORIES: base, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
}

function initRepo(dir: string, env: Record<string, string>): void {
	expect(runFixture(["git", "init", "-q", "-b", "main"], { cwd: dir, env }).rc).toBe(0);
	expect(runFixture(["git", "config", "user.email", "t@example.invalid"], { cwd: dir, env }).rc).toBe(0);
	expect(runFixture(["git", "config", "user.name", "t"], { cwd: dir, env }).rc).toBe(0);
	expect(runFixture(["git", "commit", "-q", "--allow-empty", "-m", "[test] seed"], { cwd: dir, env }).rc).toBe(0);
}

function headOf(dir: string, env: Record<string, string>): string {
	const rev = runFixture(["git", "rev-parse", "HEAD"], { cwd: dir, env });
	expect(rev.rc).toBe(0);
	return Buffer.from(rev.stdout).toString("utf8").trim();
}

function commitTree(dir: string, env: Record<string, string>, message: string): string {
	const parent = headOf(dir, env);
	const made = runFixture(["git", "commit-tree", `${parent}^{tree}`, "-p", parent, "-m", message], { cwd: dir, env });
	expect(made.rc).toBe(0);
	return Buffer.from(made.stdout).toString("utf8").trim();
}

function installHook(dir: string, body: string): string {
	const path = join(dir, ".git", "hooks", "reference-transaction");
	writeFileSync(path, body);
	chmodSync(path, 0o755);
	return path;
}

function installMember(dir: string): void {
	const hooks = join(dir, ".git", "hooks");
	// PLANTWIRE1: the runner-planted box loads the member under test through REF_TXN_BEAD_SH.
	const member = process.env.REF_TXN_BEAD_SH ?? join(SCRIPTS, "ref-txn-bead.sh");
	writeFileSync(join(hooks, "reference-transaction"), readFileSync(member, "utf8"));
	chmodSync(join(hooks, "reference-transaction"), 0o755);
	writeFileSync(join(hooks, "commit-msg-bead.sh"), readFileSync(join(SCRIPTS, "commit-msg-bead.sh"), "utf8"));
	writeFileSync(join(hooks, "kitlib-tmp.sh"), readFileSync(join(SCRIPTS, "kitlib-tmp.sh"), "utf8"));
}

function fixtureDir(label: string): { dir: string; cleanup: () => void } {
	const dir = realpathSync(ownedTmp(label).path);
	mkdirSync(dir, { recursive: true });
	return { dir, cleanup: () => { rmSync(dir, { recursive: true, force: true }); } };
}

test("LANDCHECKOUTSILENT1 timeout: a switch killed at its deadline names the subcommand and deadline", async () => {
	const f = fixtureDir("land-checkout-timeout");
	try {
		const env = gitEnv(f.dir);
		initRepo(f.dir, env);
		const target = commitTree(f.dir, env, "candidate fix");
		installHook(f.dir, `#!/bin/sh\nsleep 1\n`);
		// Planted-negative anchor through the parent-exported landGitDetail alone: a timed-out
		// result must name the subcommand and deadline. At the parent the old detail ignores
		// timedOut and reads "git exited 1 with no output", so this counted assertion fails and
		// the test stops before touching parent-missing symbols below.
		const killed = { code: 1, out: "", err: "", interrupted: true, timedOut: true, subcommand: "switch", deadlineMs: SWITCH_DEADLINE_MS };
		expect(land.landGitDetail(killed)).toBe("git switch timed out after 0.2 s");
		const switched = land.git(f.dir, ["switch", "-q", "-C", "main", target], undefined, SWITCH_DEADLINE_MS);
		expect(switched.timedOut).toBe(true);
		expect(switched.subcommand).toBe("switch");
		expect(switched.deadlineMs).toBe(SWITCH_DEADLINE_MS);
		const detail = land.landGitDetail(switched);
		expect(detail).toBe("git switch timed out after 0.2 s");
		expect(detail).not.toContain("no output");
		// The detail module is new: at the parent this import rejects only after the counted
		// assertions above have already failed.
		const { formatSwitchTimeout, checkoutSwitchRemediation } = (await import(
			process.env.LAND_CHECKOUT_DETAIL_MODULE ?? "../../src/land-checkout-detail.ts")) as typeof DetailModule;
		expect(formatSwitchTimeout(switched)).toBe("git switch timed out after 0.2 s");
		const remedy = checkoutSwitchRemediation(true, switched);
		expect(remedy).toContain("deadline");
		expect(remedy.toLowerCase()).not.toContain("lock");
	} finally { f.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("LANDCHECKOUTSILENT1 runner: a planted kitlib_tmp refusal in prepared state names hook and step", async () => {
	const f = fixtureDir("land-checkout-runner");
	try {
		const notADir = join(f.dir, "not-a-dir");
		const env = { ...gitEnv(f.dir), KITLIB_TMP_ROOT: notADir };
		initRepo(f.dir, gitEnv(f.dir));
		writeFileSync(notADir, "a file, not a directory\n");
		installMember(f.dir);
		const before = headOf(f.dir, env);
		const planted = commitTree(f.dir, env, "plumbing commit with no identity");
		// Behavioral anchor through the repo's own script: the hook itself must name hook and
		// step on stderr. The fixture installs this tree's installer even in a planted run, so
		// these assertions hold at the parent too; the planted failure lands on the capability
		// anchor below, before touching parent-missing symbols.
		const raw = runFixture(["git", "switch", "-q", "-C", "main", planted], { cwd: f.dir, env });
		expect(raw.rc).not.toBe(0);
		expect(headOf(f.dir, env)).toBe(before);
		const rawErr = Buffer.from(raw.stderr).toString("utf8");
		expect(rawErr).toContain("ref-txn-bead");
		expect(rawErr).toContain("kitlib-tmp-scratch");
		// Capability anchor: the candidate threads hook stderr through its own git runner.
		// The parent exports landGitDetail but NOT git, so this counted assertion fails there
		// and the test stops before the parent-missing call below.
		expect(typeof land.git).toBe("function");
		const switched = land.git(f.dir, ["switch", "-q", "-C", "main", planted], undefined, 30_000, { KITLIB_TMP_ROOT: notADir });
		expect(switched.code).not.toBe(0);
		expect(headOf(f.dir, env)).toBe(before);
		const err = switched.err;
		expect(err).toContain("ref-txn-bead");
		expect(err).toContain("kitlib-tmp-scratch");
		expect(err).toContain("reference-transaction");
		const detail = land.landGitDetail(switched);
		expect(detail).toContain("ref-txn-bead");
		expect(detail).toContain("kitlib-tmp-scratch");
		// Same lazy detail import as the timeout test: the hook/step assertions above fail first.
		const { checkoutSwitchRemediation } = (await import(
			process.env.LAND_CHECKOUT_DETAIL_MODULE ?? "../../src/land-checkout-detail.ts")) as typeof DetailModule;
		const remedy = checkoutSwitchRemediation(true, switched);
		expect(remedy).toContain("git's own message is above");
		expect(remedy.toLowerCase()).not.toContain("lock");

		// The member's other silent prepared-state paths name their step too.
		const hook = join(f.dir, ".git", "hooks", "reference-transaction");
		const txn = `${"a".repeat(40)} ${"b".repeat(40)} refs/heads/main\n`;
		const fakebin = join(f.dir, "fakebin");
		mkdirSync(fakebin, { recursive: true });
		symlinkSync("/bin/cat", join(fakebin, "cat"));
		symlinkSync("/usr/bin/dirname", join(fakebin, "dirname"));
		const gitless = await runFixtureAsync(["/bin/sh", hook, "prepared"], { cwd: f.dir, env: { ...env, PATH: fakebin }, stdin: txn });
		expect(gitless.rc).toBe(4);
		expect(Buffer.from(gitless.stderr).toString("utf8")).toContain("step git-dir");

		const failingCat = join(f.dir, "failingbin");
		mkdirSync(failingCat, { recursive: true });
		writeFileSync(join(failingCat, "cat"), "#!/bin/sh\nexit 1\n");
		chmodSync(join(failingCat, "cat"), 0o755);
		symlinkSync("/usr/bin/dirname", join(failingCat, "dirname"));
		const noInput = await runFixtureAsync(["/bin/sh", hook, "prepared"], { cwd: f.dir, env: { ...env, PATH: failingCat }, stdin: txn });
		expect(noInput.rc).toBe(4);
		expect(Buffer.from(noInput.stderr).toString("utf8")).toContain("step input-capture");

		// The staged message file write has its own step name: a shim kitlib_tmp points the
		// scratch dir at an existing file, so the write (not the read) fails.
		const blocked = join(f.dir, "blocked");
		writeFileSync(blocked, "a file, not a directory\n");
		const shimEnv: Record<string, string | undefined> = { ...env, SHIM_MSG_DIR: blocked };
		shimEnv.KITLIB_TMP_ROOT = undefined;
		writeFileSync(join(f.dir, ".git", "hooks", "kitlib-tmp.sh"),
			'kitlib_tmp() { eval "$1=\\"$SHIM_MSG_DIR\\""; return 0; }\nkitlib_tmp_cleanup() { return 0; }\n');
		const realTxn = `${before} ${planted} refs/heads/main\n`;
		const unwritable = await runFixtureAsync(["/bin/sh", hook, "prepared"], { cwd: f.dir, env: { ...shimEnv, PATH: `/usr/bin:/bin:${process.env.PATH ?? ""}` }, stdin: realTxn });
		expect(unwritable.rc).toBe(4);
		expect(Buffer.from(unwritable.stderr).toString("utf8")).toContain("step message-file");
	} finally { f.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("LANDCHECKOUTSILENT1 control: a real git refusal keeps git's own first stderr line", () => {
	const f = fixtureDir("land-checkout-control");
	try {
		const env = gitEnv(f.dir);
		initRepo(f.dir, env);
		const absent = "ab".repeat(20);
		// Control runs no parent-missing symbol: the raw switch plus the parent-exported
		// landGitDetail behave identically at parent and candidate, so this stays green at both.
		const raw = runFixture(["git", "switch", "-q", "-C", "main", absent], { cwd: f.dir, env });
		expect(raw.rc).not.toBe(0);
		const rawErr = Buffer.from(raw.stderr).toString("utf8");
		const first = rawErr.split("\n").map((text) => text.trim()).find((text) => text !== "") ?? "";
		// The wording of git's refusal varies with its version ("unable to read tree" here, "reference is
		// not a tree" on the full-suite worker's git); the claim is that git's own first line survives
		// and names the absent tree, not one version's phrase.
		expect(first).toMatch(/unable to read tree|reference is not a tree/i);
		expect(first).toContain(absent);
		expect(land.landGitDetail({ code: raw.rc ?? 1, out: Buffer.from(raw.stdout).toString("utf8"), err: rawErr, interrupted: false, timedOut: false })).toBe(first);
	} finally { f.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("LANDCHECKOUTSILENT1 hookfree: the bookkeeping switch skips the hook while an ordinary switch runs it", () => {
	const f = fixtureDir("land-checkout-hookfree");
	try {
		const env = gitEnv(f.dir);
		initRepo(f.dir, env);
		const base = headOf(f.dir, env);
		const target = commitTree(f.dir, env, "candidate fix");
		const marker = join(f.dir, "hook-marker");
		installHook(f.dir, `#!/bin/sh\nsleep ${HOOK_SLEEP_S}\ntouch "${marker}"\n`);
		expect(existsSync(marker)).toBe(false);
		// Capability anchor: the bookkeeping switch is its own function. At the parent it does
		// not exist, so this counted assertion fails and the test stops here.
		expect(typeof land.hookfreeSwitchSync).toBe("function");
		const started = performance.now();
		const switched = land.hookfreeSwitchSync(f.dir, target);
		const elapsed = performance.now() - started;
		expect(switched.code).toBe(0);
		expect(switched.timedOut).toBe(false);
		expect(headOf(f.dir, env)).toBe(target);
		expect(existsSync(marker)).toBe(false);
		expect(elapsed).toBeLessThan(HOOKFREE_SWITCH_BOUND_MS); // wallclock: p99=0.5s headroom=4x
		// The ordinary side proves the hook runs; it carries no bound, only a load-sized
		// deadline, since a sleeping hook plus a loaded host is slow by nature.
		const ordinary = land.git(f.dir, ["switch", "-q", "-C", "main", base], undefined, ORDINARY_SWITCH_DEADLINE_MS);
		expect(ordinary.code).toBe(0);
		expect(headOf(f.dir, env)).toBe(base);
		expect(existsSync(marker)).toBe(true);
	} finally { f.cleanup(); }
}, fixtureDeadlineS(120) * 1000);

// PLANTED (ompkit-4id49): verify replays these in a clean export of the landed commit with the
// module under test replaced by its parent copy (plant-parent.sh). Each passes at the candidate
// and fails on a counted assertion at the parent. Selections: -t "timeout planted" with
// LAND_MODULE=parent src/land.ts, -t "runner planted" with REF_TXN_BEAD_SH=parent member,
// -t "hookfree planted" with LAND_MODULE=parent src/land.ts.

test("LANDCHECKOUTSILENT1 timeout planted: killed switch names subcommand and deadline", () => {
	const killed = { code: 1, out: "", err: "", interrupted: true, timedOut: true, subcommand: "switch", deadlineMs: SWITCH_DEADLINE_MS };
	expect(land.landGitDetail(killed)).toBe("git switch timed out after 0.2 s");
}, fixtureDeadlineS() * 1000);

test("LANDCHECKOUTSILENT1 runner planted: kitlib_tmp refusal names hook and step", () => {
	const f = fixtureDir("land-checkout-runner-planted");
	try {
		const blocker = join(f.dir, "blocker");
		const env = { ...gitEnv(f.dir), KITLIB_TMP_ROOT: blocker };
		initRepo(f.dir, gitEnv(f.dir));
		writeFileSync(blocker, "a file, not a directory\n");
		installMember(f.dir);
		const before = headOf(f.dir, env);
		const planted = commitTree(f.dir, env, "plumbing commit with no identity");
		const raw = runFixture(["git", "switch", "-q", "-C", "main", planted], { cwd: f.dir, env });
		expect(raw.rc).not.toBe(0);
		expect(headOf(f.dir, env)).toBe(before);
		const rawErr = Buffer.from(raw.stderr).toString("utf8");
		expect(rawErr).toContain("ref-txn-bead");
		expect(rawErr).toContain("kitlib-tmp-scratch");
	} finally { f.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("LANDCHECKOUTSILENT1 hookfree planted: the bookkeeping switch skips the hook", () => {
	const f = fixtureDir("land-checkout-hookfree-planted");
	try {
		const env = gitEnv(f.dir);
		initRepo(f.dir, env);
		const target = commitTree(f.dir, env, "candidate fix");
		const marker = join(f.dir, "hook-marker");
		installHook(f.dir, `#!/bin/sh\nsleep ${HOOK_SLEEP_S}\ntouch "${marker}"\n`);
		// Capability anchor: absent at the parent, so this counted assertion fails there first.
		expect(typeof land.hookfreeSwitchSync).toBe("function");
		const started = performance.now();
		const switched = land.hookfreeSwitchSync(f.dir, target);
		expect(switched.code).toBe(0);
		expect(headOf(f.dir, env)).toBe(target);
		expect(existsSync(marker)).toBe(false);
		expect(performance.now() - started).toBeLessThan(HOOKFREE_SWITCH_BOUND_MS);
	} finally { f.cleanup(); }
}, fixtureDeadlineS() * 1000);

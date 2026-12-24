// land-hookchain-provision.test.ts — HOOKCHECKOUT1 (ompkit-6mv1e): a commit in an ovnfs checkout
// used to run NO kit member at all, because the checkout's private git dir has no hooks of its own.
// The installer now provisions two files per kind there — a hook entry and the managed dispatcher —
// and the dispatcher resolves the SOURCE repository's member directory at run time. When that
// directory cannot be resolved the dispatcher refuses with HOOKCHECKOUT_SOURCE_HOOKS_UNRESOLVED
// instead of exiting 0, so a checkout can never commit with the gate silently off.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, chmodSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const DEADLINE = fixtureDeadlineS(180) * 1000;

// Every case here shells the real installer, which runs live hook probes; the default 5 s
// per-test deadline is far below that. One seam keeps the deadline identical for all seven.
const it = (name: string, body: () => void): void => {
	test(name, body, DEADLINE);
};

const root = resolve(import.meta.dir, "../..");
// INSTALLER_SCRIPT points the same assertions at another revision's installer, so a planted run
// against the parent commit proves these cases fail without the HOOKCHECKOUT1 change.
const installer = resolve(root, process.env.INSTALLER_SCRIPT ?? "scripts/install-commit-msg-bead.sh");

const cleanEnv = (tmp: string): Record<string, string> => {
	const env: Record<string, string> = { ...(process.env as Record<string, string>) };
	for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) delete env[name];
	return { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", TMPDIR: tmp };
};

type Run = { rc: number; out: string; err: string };
// runFixture owns the spawn (kitlib): no raw process creation in a test.
function run(argv: string[], cwd: string, env: Record<string, string>, extraEnv: Record<string, string> = {}): Run {
	// A full source install runs every live probe; 40 s was not enough at load 125 (2026-12-24).
	const result = runFixture(argv, { cwd, env: { ...env, ...extraEnv }, floor_s: 120 });
	// A signal-killed child reports no code; -1 keeps every assertion explicit about that.
	return { rc: result.rc ?? -1, out: Buffer.from(result.stdout).toString("utf8"), err: Buffer.from(result.stderr).toString("utf8") };
}

function gitRepo(dir: string, env: Record<string, string>): void {
	mkdirSync(dir, { recursive: true });
	const init = run(["git", "init", "-q"], dir, env);
	expect(init.rc, init.err).toBe(0);
	expect(run(["git", "config", "user.email", "fixture@invalid"], dir, env).rc).toBe(0);
	expect(run(["git", "config", "user.name", "fixture"], dir, env).rc).toBe(0);
}

/** A source repo carrying one real kit member for commit-msg under the ordinary hooks.d layout. */
function sourceWithMember(tmp: string, env: Record<string, string>, memberBody: string | null): string {
	const source = join(tmp, "source");
	gitRepo(source, env);
	if (memberBody !== null) {
		const members = join(source, ".git", "hooks", "hooks.d", "commit-msg");
		mkdirSync(members, { recursive: true });
		const member = join(members, "55-omp-kit-commit-gate");
		writeFileSync(member, memberBody);
		chmodSync(member, 0o755);
	}
	writeFileSync(join(source, "README"), "source\n");
	expect(run(["git", "-C", source, "add", "README"], source, env).rc).toBe(0);
	expect(run(["git", "-C", source, "commit", "-qm", "init", "--no-verify"], source, env).rc).toBe(0);
	return source;
}

/** A checkout-shaped repo: its own git dir, local ovnfs keys, and an object link to the source. */
function checkoutOf(tmp: string, env: Record<string, string>, source: string, name: string, withConfig: boolean): string {
	const work = join(tmp, name);
	gitRepo(work, env);
	const gitdir = join(work, ".git");
	mkdirSync(join(gitdir, "objects", "info"), { recursive: true });
	writeFileSync(join(gitdir, "objects", "info", "alternates"), `${join(source, ".git", "objects")}\n`);
	if (withConfig) {
		expect(run(["git", "-C", work, "config", "--local", "ovnfs.checkout", name], work, env).rc).toBe(0);
		expect(run(["git", "-C", work, "config", "--local", "ovnfs.source", source], work, env).rc).toBe(0);
	}
	return work;
}

const dispatcherOf = (work: string): string => join(work, ".git", "hooks", "hooks.d", "commit-msg", "99-omp-kit-managed");
const entryOf = (work: string): string => join(work, ".git", "hooks", "commit-msg");

function provision(work: string, tmp: string, env: Record<string, string>): Run {
	const result = run(["sh", installer, work], tmp, env, { TMPDIR: tmp });
	return result;
}

it("HOOKCHECKOUT1 installs the checkout entry and dispatcher and copies no member", () => {
	const held = ownedTmp("hookcheckout-provision", { root: process.env.TMPDIR ?? join(root, "var", "agent-tmp") });
	try {
		const tmp = held.path;
		const env = cleanEnv(tmp);
		const source = sourceWithMember(tmp, env, "#!/bin/sh\nexit 3\n");
		const work = checkoutOf(tmp, env, source, "seat-a", true);
		const result = provision(work, tmp, env);
		expect(result.rc, result.err).toBe(0);
		expect(existsSync(entryOf(work))).toBe(true);
		expect(existsSync(dispatcherOf(work))).toBe(true);
		// Members are never copied into a checkout: only the dispatcher lives in its hooks.d.
		expect(readdirSync(join(work, ".git", "hooks", "hooks.d", "commit-msg"))).toEqual(["99-omp-kit-managed"]);
	} finally {
		rmSync(held.path, { recursive: true, force: true });
	}
});

it("HOOKCHECKOUT1 the checkout entry execs the dispatcher beside it", () => {
	const held = ownedTmp("hookcheckout-entry", { root: process.env.TMPDIR ?? join(root, "var", "agent-tmp") });
	try {
		const tmp = held.path;
		const env = cleanEnv(tmp);
		const source = sourceWithMember(tmp, env, "#!/bin/sh\nexit 3\n");
		const work = checkoutOf(tmp, env, source, "seat-b", true);
		expect(provision(work, tmp, env).rc).toBe(0);
		const entry = readFileSync(entryOf(work), "utf8");
		expect(entry).toContain("99-omp-kit-managed");
		expect(entry).toContain("commit-msg");
	} finally {
		rmSync(held.path, { recursive: true, force: true });
	}
});

it("HOOKCHECKOUT1 the dispatcher runs the source member and returns its refusal", () => {
	const held = ownedTmp("hookcheckout-runs", { root: process.env.TMPDIR ?? join(root, "var", "agent-tmp") });
	try {
		const tmp = held.path;
		const env = cleanEnv(tmp);
		const source = sourceWithMember(tmp, env, "#!/bin/sh\necho 'member refused this commit' >&2\nexit 7\n");
		// A checkout may record its source through a symlinked path: macOS /tmp and /var, a symlinked
		// home, a mount alias. Trust must be decided by canonical identity - comparing git's resolved
		// toplevel against the raw configured path silently turned this gate off, which is fail-open on
		// exactly the checkouts it protects (measured 2026-12-14, TMPDIR=/var/folders/... -> 4 pass 3 fail).
		const sourceAlias = join(tmp, "source-alias");
		symlinkSync(source, sourceAlias);
		const work = checkoutOf(tmp, env, sourceAlias, "seat-c", true);
		expect(provision(work, tmp, env).rc).toBe(0);
		const ran = run(["sh", dispatcherOf(work), "COMMIT_EDITMSG"], work, env, { GIT_DIR: join(work, ".git") });
		expect(ran.rc).toBe(7);
		expect(ran.err).toContain("member refused this commit");
	} finally {
		rmSync(held.path, { recursive: true, force: true });
	}
});

it("HOOKCHECKOUT1 a checkout whose source has no member directory refuses, never exits 0", () => {
	const held = ownedTmp("hookcheckout-failclosed", { root: process.env.TMPDIR ?? join(root, "var", "agent-tmp") });
	try {
		const tmp = held.path;
		const env = cleanEnv(tmp);
		const source = sourceWithMember(tmp, env, null); // source exists, members do not
		const work = checkoutOf(tmp, env, source, "seat-d", true);
		expect(provision(work, tmp, env).rc).toBe(0);
		const ran = run(["sh", dispatcherOf(work), "COMMIT_EDITMSG"], work, env, { GIT_DIR: join(work, ".git") });
		expect(ran.rc).toBe(1);
		expect(ran.err).toContain("HOOKCHECKOUT_SOURCE_HOOKS_UNRESOLVED");
	} finally {
		rmSync(held.path, { recursive: true, force: true });
	}
});

it("HOOKCHECKOUT1 the object link alone resolves the source when ovnfs.source is absent", () => {
	const held = ownedTmp("hookcheckout-alternates", { root: process.env.TMPDIR ?? join(root, "var", "agent-tmp") });
	try {
		const tmp = held.path;
		const env = cleanEnv(tmp);
		const source = sourceWithMember(tmp, env, "#!/bin/sh\necho 'member ran via alternates' >&2\nexit 9\n");
		const work = checkoutOf(tmp, env, source, "seat-e", true);
		expect(provision(work, tmp, env).rc).toBe(0);
		// The object link alone must carry the source: drop the config key the installer used.
		expect(run(["git", "-C", work, "config", "--local", "--unset", "ovnfs.source"], work, env).rc).toBe(0);
		const ran = run(["sh", dispatcherOf(work), "COMMIT_EDITMSG"], work, env, { GIT_DIR: join(work, ".git") });
		expect(ran.rc).toBe(9);
		expect(ran.err).toContain("member ran via alternates");
	} finally {
		rmSync(held.path, { recursive: true, force: true });
	}
});

it("HOOKCHECKOUT1 a plain repo with no mirror and no source still passes silently", () => {
	const held = ownedTmp("hookcheckout-plain", { root: process.env.TMPDIR ?? join(root, "var", "agent-tmp") });
	try {
		const tmp = held.path;
		const env = cleanEnv(tmp);
		const source = sourceWithMember(tmp, env, "#!/bin/sh\nexit 3\n");
		const checkout = checkoutOf(tmp, env, source, "seat-g", true);
		expect(provision(checkout, tmp, env).rc).toBe(0);
		const plain = join(tmp, "plain");
		gitRepo(plain, env);
		expect(existsSync(join(plain, ".git", "hooks", "hooks.d", "commit-msg", "99-omp-kit-managed"))).toBe(false);
		// Same dispatcher bytes, a repo with no mirror, no source and no object link: silent pass.
		const ran = run(["sh", dispatcherOf(checkout), "COMMIT_EDITMSG"], plain, env, { GIT_DIR: join(plain, ".git") });
		expect(ran.rc, ran.err).toBe(0);
		expect(ran.err).not.toContain("HOOKCHECKOUT_SOURCE_HOOKS_UNRESOLVED");
	} finally {
		rmSync(held.path, { recursive: true, force: true });
	}
});

it("HOOKCHECKOUT1 --check names a missing checkout dispatcher instead of passing", () => {
	const held = ownedTmp("hookcheckout-check", { root: process.env.TMPDIR ?? join(root, "var", "agent-tmp") });
	try {
		const tmp = held.path;
		const env = cleanEnv(tmp);
		const source = sourceWithMember(tmp, env, "#!/bin/sh\nexit 3\n");
		const work = checkoutOf(tmp, env, source, "seat-f", true);
		expect(provision(work, tmp, env).rc).toBe(0);
		expect(run(["sh", installer, "--check", work], tmp, env, { TMPDIR: tmp }).rc).toBe(0);
		rmSync(dispatcherOf(work));
		const broken = run(["sh", installer, "--check", work], tmp, env, { TMPDIR: tmp });
		expect(broken.rc).toBe(1);
		expect(broken.err).toContain("checkout dispatcher");
	} finally {
		rmSync(held.path, { recursive: true, force: true });
	}
});

const KINDS = ["commit-msg", "post-commit", "pre-commit", "pre-push", "reference-transaction"] as const;
const hooksOf = (repo: string): string => join(repo, ".git", "hooks");
/** One owned scratch per case, removed whatever the case did. */
function withScratch(label: string, body: (tmp: string, env: Record<string, string>) => void): void {
	const held = ownedTmp(label, { root: process.env.TMPDIR ?? join(root, "var", "agent-tmp") });
	try {
		body(held.path, cleanEnv(held.path));
	} finally {
		held.cleanup();
	}
}

it("HOOKSELF1 provisioning a checkout that runs the source's hooks dir writes nothing there", () => {
	withScratch("hookself-shared", (tmp, env) => {
		const source = sourceWithMember(tmp, env, "#!/bin/sh\nexit 3\n");
		const runner = "#!/bin/sh\n# source chain runner (fixture)\nexit 3\n";
		writeFileSync(entryOf(source), runner);
		chmodSync(entryOf(source), 0o755);
		const work = checkoutOf(tmp, env, source, "seat-shared", true);
		// What scripts/hookchain-provision.sh sets: the checkout runs the source's hooks directly.
		expect(run(["git", "-C", work, "config", "--local", "core.hooksPath", hooksOf(source)], work, env).rc).toBe(0);
		const listing = (): string[] => readdirSync(hooksOf(source), { recursive: true }).map(String).sort();
		const before = listing();

		const result = provision(work, tmp, env);
		expect(result.rc, result.err).toBe(0);
		expect(readFileSync(entryOf(source), "utf8")).toBe(runner);
		expect(listing()).toEqual(before);
		expect(run(["sh", installer, "--check", work], tmp, env).rc).toBe(0);

		// A shared dir that holds no commit-msg hook judges nothing, so it is a refusal that names it.
		rmSync(entryOf(source));
		const refused = provision(work, tmp, env);
		expect(refused.rc).toBe(1);
		expect(refused.err).toContain("HOOKS_DIR_NOT_OWNED");
	});
});

it("HOOKSELF1 a dispatcher inside the member directory runs every member once and never itself", () => {
	withScratch("hookself-once", (tmp, env) => {
		const calls = join(tmp, "calls");
		const members = join(tmp, "source", ".git", "hooks", "hooks.d", "commit-msg");
		const stray = join(members, "99-omp-kit-managed");
		// The fifth call disarms the stray copy, so a dispatcher that does run itself still ends here.
		const source = sourceWithMember(tmp, env, `#!/bin/sh\necho call >> '${calls}'\n[ "$(grep -c . '${calls}')" -lt 5 ] || chmod a-x '${stray}'\nexit 7\n`);
		const work = checkoutOf(tmp, env, source, "seat-self", true);
		expect(provision(work, tmp, env).rc).toBe(0);
		writeFileSync(stray, readFileSync(dispatcherOf(work)));
		chmodSync(stray, 0o755);

		const ran = run(["sh", dispatcherOf(work), "COMMIT_EDITMSG"], work, env, { GIT_DIR: join(work, ".git") });
		expect(ran.rc).toBe(7);
		expect(readFileSync(calls, "utf8")).toBe("call\n");

		// With the member gone the directory holds only a dispatcher: nothing judged, so a refusal.
		rmSync(join(members, "55-omp-kit-commit-gate"));
		chmodSync(stray, 0o755);
		const empty = run(["sh", dispatcherOf(work), "COMMIT_EDITMSG"], work, env, { GIT_DIR: join(work, ".git") });
		expect(empty.rc).toBe(1);
		expect(empty.err).toContain("HOOKCHECKOUT_SOURCE_HOOKS_UNRESOLVED");
	});
});

it("HOOKSELF1 installing on the source replaces misplaced checkout entries and strays", () => {
	withScratch("hookself-heal", (tmp, env) => {
		const source = sourceWithMember(tmp, env, null);
		const installed = provision(source, tmp, env);
		expect(installed.rc, installed.err).toBe(0);
		const runner = readFileSync(entryOf(source), "utf8");

		// Damage the source exactly as the incident did: checkout entries over its runners, plus strays.
		const donor = checkoutOf(tmp, env, source, "donor", true);
		expect(provision(donor, tmp, env).rc).toBe(0);
		for (const kind of KINDS) {
			for (const file of [kind, join("hooks.d", kind, "99-omp-kit-managed")]) {
				writeFileSync(join(hooksOf(source), file), readFileSync(join(hooksOf(donor), file)));
				chmodSync(join(hooksOf(source), file), 0o755);
			}
		}
		const message = join(tmp, "message");
		writeFileSync(message, "no bead here\n");
		expect(run(["sh", entryOf(source), message], source, env).rc).toBe(0); // the source judges nothing
		const check = run(["sh", installer, "--check", source], tmp, env);
		expect(check.rc).toBe(3);
		expect(check.err).toContain("STALE chain runner");
		expect(check.err).toContain("MISPLACED checkout dispatcher");

		const healed = provision(source, tmp, env);
		expect(healed.rc, healed.err).toBe(0);
		for (const kind of KINDS) {
			expect(readFileSync(join(hooksOf(source), kind), "utf8")).toBe(runner);
			expect(existsSync(join(hooksOf(source), "hooks.d", kind, "99-omp-kit-managed"))).toBe(false);
		}
		expect(run(["sh", entryOf(source), message], source, env).rc).not.toBe(0);
		expect(run(["sh", installer, "--check", source], tmp, env).rc).toBe(0);
	});
});

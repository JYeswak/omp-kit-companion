// ompkit-774u.15 SCRATCHBIN1 delete-at-once + SCRATCHRETIRE1 (ompkit-fp72.120.16.37): `release --bin <bin> --now`
// retires the dir in the same turn after the reaper-grade rechecks (pinned device+inode, unchanged owner, owner inside
// the root, no open files): throwaway at once, evidence and promote after their reference verified. Any doubt keeps the
// marked dir and is NOT success (ok false, now-held-*); --now is refused without a bin, on free-prose owners, and never
// touches a hold.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, closeSync, existsSync, linkSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { applyScratch, createScratch, defaultRunner, inspectOne, LSOF_TIMEOUT_MS, quarantineDir, quarantineEntryFor, releaseScratch, reapLogPath, lsofClear, resolveCheckoutRoot, takeLsofSnapshot,
	type InspectDeps, type LivenessDeps, type ScratchRunner } from "../../src/scratch.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";

const decoder = new TextDecoder();

const repo = resolve(import.meta.dir, "../..");
// LANDCWD1: an ovnfs checkout's var/agent-tmp is NFS (quarantine copyfile ENOTSUP), so the fixture runs
// against the checkout's source repository's physical var/agent-tmp.
const checkoutLocated = resolveCheckoutRoot(repo);
const scratchRepo = checkoutLocated.kind === "checkout" ? checkoutLocated.source : repo;
const scratchParent = join(scratchRepo, "var", "agent-tmp");
mkdirSync(scratchParent, { recursive: true });
const NOW = Date.parse("2026-10-20T07:00:00.000Z");
const CREATED = "2026-10-20T06:00:00.000Z";

const cleanup: string[] = [];
const saved = { roots: process.env.OMP_KIT_SCRATCH_ROOTS, state: process.env.XDG_STATE_HOME };
afterEach(() => {
	for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
	for (const [key, value] of [["OMP_KIT_SCRATCH_ROOTS", saved.roots], ["XDG_STATE_HOME", saved.state]] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

const clearRun: ScratchRunner = () => ({ code: 1, stdout: "", stderr: "" });
// No such pid: the kitlib proc incarnation probe is planted dead to match (ompkit-5m6ej).
const noPid: LivenessDeps = { signalAlive: () => false, psVisible: () => false, processStart: () => null,
	probe: (owner) => ({ state: "dead", evidence: { pid: owner.pid, recorded_start: owner.start, observed_start: null, stat: null, signal0: "esrch", reason: "planted: no such pid" } }) };
const deps = (extra: Partial<InspectDeps> = {}): InspectDeps => ({ liveness: noPid, run: clearRun, now: NOW, ...extra });
const ownerText = (pid: number, extra = "", created = CREATED) => `pid=${pid}\nlabel=work\nrepo=${scratchRepo}\ncreated=${created}\n${extra}`;
function isolatedCliEnv(home: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	env.HOME = home;
	env.XDG_STATE_HOME = join(home, "state");
	delete env.OMP_KIT_SCRATCH_ROOTS;
	return env;
}

function fixture(owner: string, label = "work", root = ownedTmp("now", { root: scratchParent }).path): { dir: string; home: string } {
	const home = ownedTmp("now-home", { root: scratchParent }).path;
	cleanup.push(root, home);
	process.env.OMP_KIT_SCRATCH_ROOTS = root;
	process.env.XDG_STATE_HOME = join(home, "state");
	mkdirSync(process.env.XDG_STATE_HOME, { recursive: true });
	const dir = join(root, `${label}.${process.pid}`);
	mkdirSync(dir);
	writeFileSync(join(dir, ".owner"), owner);
	return { dir, home };
}

function logEvents(home: string): Array<Record<string, unknown>> {
	const path = reapLogPath(home);
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8").split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line));
}

test("a throwaway release with now deletes the dir at once and logs the deletion", () => {
	const { dir, home } = fixture(ownerText(process.pid, "bin=throwaway\npurpose=probe\n"));
	writeFileSync(join(dir, "work.txt"), "done");
	const released = releaseScratch(dir, home, deps(), { bin: "throwaway", now: true });
	expect(released).toMatchObject({ ok: true, changed: true, reason: "owner-released-deleted" });
	expect(existsSync(dir)).toBe(false);
	const events = logEvents(home);
	expect(events.filter((e) => e.event === "release" && e.dir === dir)).toHaveLength(1);
	expect(events.filter((e) => e.event === "release-deleted" && e.dir === dir && e.bin === "throwaway")).toHaveLength(1);
});

test("now without a bin is refused and the dir stays unmarked", () => {
	const plain = fixture(ownerText(process.pid, "bin=throwaway\npurpose=probe\n"));
	expect(releaseScratch(plain.dir, plain.home, deps(), { now: true })).toMatchObject({ ok: false, reason: "now-needs-bin" });
	expect(existsSync(plain.dir)).toBe(true);
	expect(existsSync(join(plain.dir, ".omp-kit-release"))).toBe(false);
});

function transferredFixture(declared = true, container = scratchParent) {
	if (container !== scratchParent) cleanup.push(container);
	const project = ownedTmp("now-artifact-repo", { root: container }).path;
	const remote = ownedTmp("now-artifact-remote", { root: container }).path;
	cleanup.push(project, remote);
	const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: project, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
	const git = (...args: string[]) => {
		const child = runFixture(["git", "-c", "user.name=Fixture", "-c", "user.email=f@invalid",
			"-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: project, env });
		expect(child.rc, decoder.decode(child.stderr)).toBe(0);
	};
	git("init", "-q", "-b", "main");
	git("init", "-q", "--bare", remote);
	for (const name of ["saved.out", "other.out", "untracked.out"]) writeFileSync(join(project, name), "measured");
	git("add", "saved.out", "other.out");
	git("commit", "-qm", "retain artifact");
	git("remote", "add", "origin", remote);
	git("push", "-qu", "origin", "main");
	const owner = `pid=${process.pid}\nlabel=work\nrepo=${project}\ncreated=${CREATED}\n${declared ? "bin=evidence\nbead=ompkit-774u.15\n" : ""}`;
	const root = join(project, "var", "agent-tmp");
	mkdirSync(root, { recursive: true, mode: 0o700 });
	const row = fixture(owner, "work", root);
	writeFileSync(join(row.dir, "run.out"), "measured");
	const run: ScratchRunner = (args, opts) => args[0] === "env" || args[0] === "git" ? defaultRunner(args, opts) : clearRun(args);
	return { ...row, project, run, opts: { bin: "evidence", ref: "file:saved.out" } as const };
}

test("SCRATCHRETIRE1 AC2: evidence whose reference proves the transfer retires its source at once", () => {
	const evidenced = transferredFixture();
	expect(releaseScratch(evidenced.dir, evidenced.home, deps({ run: evidenced.run }), { ...evidenced.opts, now: true }))
		.toMatchObject({ ok: true, changed: true, reason: "owner-released-deleted" });
	expect(existsSync(evidenced.dir)).toBe(false);
	expect(logEvents(evidenced.home).filter((e) => e.event === "release-deleted" && e.bin === "evidence")).toHaveLength(1);
});

test("TRANSFERCOPY1: a payload rewritten during final fd proof is restored, not retired", () => {
	const f = transferredFixture();
	const owner = readFileSync(join(f.dir, ".owner"), "utf8");
	const before = statSync(f.dir);
	let changed = false;
	const run: ScratchRunner = (args, opts) => {
		if (!changed && args[0] === "lsof") {
			const stage = readdirSync(dirname(f.dir)).find(name => name.startsWith(".omp-kit-retiring-"));
			if (stage !== undefined) {
				writeFileSync(join(dirname(f.dir), stage, "run.out"), "changed while lsof observed");
				changed = true;
			}
		}
		return f.run(args, opts);
	};
	const attempted = releaseScratch(f.dir, f.home, deps({ run }), { ...f.opts, now: true });
	expect(changed).toBe(true);
	expect(attempted).toMatchObject({ ok: false, reason: "ref-transfer-unproven" });
	expect(statSync(f.dir)).toMatchObject({ dev: before.dev, ino: before.ino });
	expect(readFileSync(join(f.dir, ".owner"), "utf8")).toBe(owner);
	expect(readFileSync(join(f.dir, ".omp-kit-release"), "utf8")).toContain("ref=file:saved.out");
	expect(readFileSync(join(f.dir, "run.out"), "utf8")).toBe("changed while lsof observed");
	expect(readFileSync(join(f.project, "saved.out"), "utf8")).toBe("measured");
	expect(logEvents(f.home).some(row => row.event === "release-deleted")).toBe(false);
});

test("SCRATCHRETIRE1 AC2 planted: an untracked reference refuses and preserves the source, unmarked", () => {
	const evidenced = transferredFixture();
	expect(releaseScratch(evidenced.dir, evidenced.home, deps({ run: evidenced.run }), { ...evidenced.opts, ref: "file:untracked.out", now: true }))
		.toMatchObject({ ok: false, changed: false, reason: "ref-not-tracked" });
	expect(existsSync(evidenced.dir)).toBe(true);
	expect(existsSync(join(evidenced.dir, ".omp-kit-release"))).toBe(false);
});

test("an open file or missing lsof evidence keeps the marked dir and is not success", () => {
	const busy = fixture(ownerText(process.pid, "bin=throwaway\npurpose=probe\n"));
	writeFileSync(join(busy.dir, "open.txt"), "held");
	const held = releaseScratch(busy.dir, busy.home, deps({ lsofSnapshot: new Set([join(busy.dir, "open.txt")]) }), { bin: "throwaway", now: true });
	expect(held).toMatchObject({ ok: false, changed: true, reason: "now-held-open-fds" });
	expect(held.detail).toContain("still yours to retire");
	expect(existsSync(busy.dir)).toBe(true);
	expect(existsSync(join(busy.dir, ".omp-kit-release"))).toBe(true);
	const blind = fixture(ownerText(process.pid, "bin=throwaway\npurpose=probe\n"));
	const unknown = releaseScratch(blind.dir, blind.home, deps({ lsofSnapshot: null }), { bin: "throwaway", now: true });
	expect(unknown).toMatchObject({ ok: false, changed: true, reason: "now-held-lsof-unavailable" });
	expect(existsSync(blind.dir)).toBe(true);
	expect(existsSync(join(blind.dir, ".omp-kit-release"))).toBe(true);
});

test("LSOFLOAD1: one bounded timeout retry never licenses retirement without fresh evidence", () => {
	const original = process.env.OMP_KIT_LOAD_OVERRIDE;
	process.env.OMP_KIT_LOAD_OVERRIDE = "40/32";
	try {
		for (const recovers of [true, false]) {
			const { dir, home } = fixture(ownerText(process.pid, "bin=throwaway\n"));
			writeFileSync(join(dir, "work.txt"), "done");
			const deadlines: number[] = [];
			const run: ScratchRunner = (argv, opts) => {
				if (argv[0] !== "lsof") return clearRun(argv);
				if (argv.includes("+D")) return clearRun(argv);
				expect(argv).toEqual(["lsof", "-nP", "-Fn"]);
				deadlines.push(opts?.timeoutMs ?? 0);
				if (recovers && deadlines.length === 2) return clearRun(argv);
				return { code: null, stdout: "", stderr: "", timedOut: true };
			};
			const result = releaseScratch(dir, home, deps({ run }), { bin: "throwaway", now: true });
			expect(deadlines).toEqual([60_000, 60_000]);
			if (recovers) {
				expect(result).toMatchObject({ ok: true, reason: "owner-released-deleted" });
				expect(existsSync(dir)).toBe(false);
			} else {
				expect(result).toMatchObject({ ok: false, changed: true, reason: "now-held-lsof-timeout" });
				expect(result.detail).toContain("deadline_ms=60000");
				expect(existsSync(join(dir, ".omp-kit-release"))).toBe(true);
				expect(readFileSync(join(dir, "work.txt"), "utf8")).toBe("done");
			}
		}
	} finally {
		if (original === undefined) delete process.env.OMP_KIT_LOAD_OVERRIDE;
		else process.env.OMP_KIT_LOAD_OVERRIDE = original;
	}
});

test.each(["timeout", "overflow"] as const)("LSOFLOAD1 scoped fallback: a clear directory retires after snapshot %s", (failure) => {
	const { dir, home } = fixture(ownerText(process.pid, "bin=throwaway\n"));
	writeFileSync(join(dir, "payload"), "finished");
	const run: ScratchRunner = (argv, opts) => {
		if (argv[0] !== "lsof") return clearRun(argv);
		if (argv.includes("+D")) return defaultRunner(argv, opts);
		if (opts?.readStdoutFile === undefined) return failure === "timeout"
			? { code: null, stdout: "p1\n", stderr: "", timedOut: true }
			: defaultRunner([process.execPath, "-e", "process.stdout.write(Buffer.alloc(9 * 1024 * 1024, 88))"], opts);
		expect(argv).toEqual(["lsof", "-nP", "-O", "+w", "-Fn"]);
		expect(opts?.timeoutMs).toBe(LSOF_TIMEOUT_MS);
		return defaultRunner(argv, opts);
	};
	expect(releaseScratch(dir, home, deps({ run, lsofTimeoutMs: LSOF_TIMEOUT_MS }), { bin: "throwaway", now: true }))
		.toMatchObject({ ok: true, changed: true, reason: "owner-released-deleted" });
	expect(existsSync(dir)).toBe(false);
}, fixtureDeadlineS(LSOF_TIMEOUT_MS / 1000 + 5) * 1000);

test("LSOFLOAD1: overflow retires exported TMPDIR without touching an open DIRX sibling", () => {
	const { dir, home } = fixture(ownerText(process.pid, "bin=throwaway\n"));
	const sibling = `${dir}X`, payload = join(sibling, "open");
	writeFileSync(join(dir, "retire"), "clear");
	mkdirSync(sibling);
	writeFileSync(payload, "held sibling");
	const fd = openSync(payload, "r");
	const prior = process.env.TMPDIR;
	process.env.TMPDIR = dir;
	try {
		const native = defaultRunner(["lsof", "-nP", "-a", "-p", String(process.pid), "-d", String(fd), "-Fn"],
			{ timeoutMs: LSOF_TIMEOUT_MS });
		expect(native.code).toBe(0);
		expect(native.stdout).toContain(`n${payload}\n`);
		let spoolOutside = false;
		const run: ScratchRunner = (argv, opts) => {
			if (argv.join(" ") === "lsof -nP -Fn") return { code: null, stdout: "", stderr: "", truncated: true };
			const reader = opts?.readStdoutFile;
			if (reader === undefined) return defaultRunner(argv, opts);
			expect(existsSync(dir)).toBe(false);
			expect(opts?.stdoutFileRoot).toBe(dirname(dir));
			return defaultRunner(["/bin/sh", "-c", 'printf "%s" "$1"', "lsof-fixture", native.stdout], {
				...opts, readStdoutFile: (out, size) => {
					spoolOutside = readdirSync(dirname(dir)).some(name => name.startsWith(`run-sync-stdout.${process.pid}.`));
					reader(out, size);
				},
			});
		};
		expect(releaseScratch(dir, home, deps({ run }), { bin: "throwaway", now: true }))
			.toMatchObject({ ok: true, changed: true, dir, reason: "owner-released-deleted" });
		expect(spoolOutside).toBe(true);
		expect(existsSync(dir)).toBe(false);
		expect(readdirSync(sibling)).toEqual(["open"]);
		expect(readFileSync(fd, "utf8")).toBe("held sibling");
	} finally {
		closeSync(fd);
		if (prior === undefined) delete process.env.TMPDIR;
		else process.env.TMPDIR = prior;
	}
}, fixtureDeadlineS(20) * 1000);

test("LSOFLOAD1 scoped fallback: a native open descriptor holds the directory after snapshot timeout", () => {
	const { dir, home } = fixture(ownerText(process.pid, "bin=throwaway\n"));
	const nested = join(dir, "nested");
	mkdirSync(nested);
	const payload = join(nested, "payload");
	writeFileSync(payload, "still open");
	const fd = openSync(payload, "r");
	try {
		const run: ScratchRunner = (argv, opts) => argv[0] !== "lsof" ? clearRun(argv) : opts?.readStdoutFile === undefined
			? { code: null, stdout: "", stderr: "", timedOut: true }
			: defaultRunner(argv, opts);
		expect(releaseScratch(dir, home, deps({ run, lsofTimeoutMs: LSOF_TIMEOUT_MS }), { bin: "throwaway", now: true }))
			.toMatchObject({ ok: false, changed: true, reason: "now-held-open-fds" });
		expect(readFileSync(payload, "utf8")).toBe("still open");
		expect(existsSync(join(dir, ".omp-kit-release"))).toBe(true);
	} finally {
		closeSync(fd);
	}
}, fixtureDeadlineS(LSOF_TIMEOUT_MS / 1000 + 5) * 1000);

test("LSOFLOAD1: an opened and unlinked file still vetoes retirement during overflow", () => {
	const { dir, home } = fixture(ownerText(process.pid, "bin=throwaway\n"));
	const payload = join(dir, "open-then-unlinked");
	writeFileSync(payload, "still open");
	const fd = openSync(payload, "r");
	try {
		unlinkSync(payload);
		const run: ScratchRunner = (argv, opts) => argv[0] !== "lsof" ? clearRun(argv) : opts?.readStdoutFile === undefined
			? { code: null, stdout: "", stderr: "", truncated: true } : defaultRunner(argv, opts);
		expect(releaseScratch(dir, home, deps({ run }), { bin: "throwaway", now: true }))
			.toMatchObject({ ok: false, changed: true, reason: "now-held-open-fds" });
		expect(existsSync(join(dir, ".omp-kit-release"))).toBe(true);
	} finally {
		closeSync(fd);
	}
}, fixtureDeadlineS(LSOF_TIMEOUT_MS / 1000 + 5) * 1000);

test("LSOFLOAD1: a native outside hard link vetoes retirement during name snapshot overflow", () => {
	const { dir, home } = fixture(ownerText(process.pid, "bin=throwaway\n"));
	const inside = join(dir, "linked-payload"), outside = join(home, "outside-link");
	writeFileSync(outside, "still open");
	const fd = openSync(outside, "r");
	try {
		const name = defaultRunner(["lsof", "-nP", "-a", "-p", String(process.pid), "-d", String(fd), "-Fn"],
			{ timeoutMs: LSOF_TIMEOUT_MS });
		expect(name.code).toBe(0);
		expect(name.stdout).toContain(`n${outside}\n`);
		// APFS can report the inside hard-link name for an FD opened outside; add the link while the FD
		// is held so the initial -Fn capture names the outside path and the +D walk still must find it.
		linkSync(outside, inside);
		let inodeProbed = false;
		const run: ScratchRunner = (argv, opts) => {
			if (argv.join(" ") === "lsof -nP -Fn") return { code: null, stdout: "", stderr: "", truncated: true };
			if (argv.includes("+D")) inodeProbed = true;
			// APFS can choose either hard-link name in a bulk listing. Keep this
			// fixture on the native outside-name observation to require the inode veto.
			if (opts?.readStdoutFile !== undefined)
				return defaultRunner(["/bin/sh", "-c", 'printf "%s" "$1"', "lsof-fixture", name.stdout], opts);
			return defaultRunner(argv, opts);
		};
		expect(releaseScratch(dir, home, deps({ run }), { bin: "throwaway", now: true }))
			.toMatchObject({ ok: false, changed: true, reason: "now-held-open-fds" });
		expect(inodeProbed).toBe(true);
		expect(readFileSync(inside, "utf8")).toBe("still open");
		expect(existsSync(join(dir, ".omp-kit-release"))).toBe(true);
	} finally {
		closeSync(fd);
	}
}, fixtureDeadlineS(LSOF_TIMEOUT_MS / 1000 + 5) * 1000);

test("LSOFLOAD1: target-last fallback veto sees the inode held through a real outside hard link", () => {
	const { dir, home } = fixture(ownerText(process.pid, "bin=throwaway\n"));
	const inside = join(dir, "linked-payload"), outside = join(home, "outside-link");
	writeFileSync(outside, "held only by inode identity");
	const fd = openSync(outside, "r");
	try {
		const nativeName = defaultRunner(["lsof", "-nP", "-a", "-p", String(process.pid), "-d", String(fd), "-Fn"],
			{ timeoutMs: LSOF_TIMEOUT_MS });
		expect(nativeName.code).toBe(0);
		expect(nativeName.stdout).toContain(`n${outside}\n`);
		linkSync(outside, inside);
		let scopedTarget: string | undefined;
		let nativeHolder = false;
		const run: ScratchRunner = (argv, opts) => {
			if (argv.join(" ") === "lsof -nP -Fn") return { code: null, stdout: "", stderr: "", truncated: true };
			if (opts?.readStdoutFile !== undefined)
				return defaultRunner(["/bin/sh", "-c", 'printf "%s" "$1"', "lsof-fixture", nativeName.stdout], opts);
			if (!argv.includes("+D")) return clearRun(argv);
			// Exercise a path-scoped runner: the probe must identify its tree
			// by its trailing operand before invoking the native inode walk.
			const staged = stagedReleasePath(dir);
			if (argv.at(-1) !== staged) return clearRun(argv);
			scopedTarget = staged;
			const answer = defaultRunner(argv, opts);
			nativeHolder = answer.stderr === "" && answer.stdout.includes(`p${process.pid}\0\n`);
			return answer;
		};
		expect(releaseScratch(dir, home, deps({ run, lsofTimeoutMs: LSOF_TIMEOUT_MS }), { bin: "throwaway", now: true }))
			.toMatchObject({ ok: false, changed: true, reason: "now-held-open-fds" });
		expect(nativeHolder).toBe(true);
		expect(scopedTarget).toBeDefined();
		expect(readFileSync(inside, "utf8")).toBe("held only by inode identity");
		expect(readFileSync(fd, "utf8")).toBe("held only by inode identity");
	} finally {
		closeSync(fd);
	}
}, fixtureDeadlineS(LSOF_TIMEOUT_MS / 1000 + 5) * 1000);

test("LSOFLOAD1: a real FD opened and unlinked during release byte accounting holds the tree", () => {
	const { dir, home } = fixture(ownerText(process.pid));
	const program = `
import { mock } from "bun:test";
import * as realFs from "node:fs";
import { join } from "node:path";
const [root, home, repo, sourceRepo] = process.argv.slice(-4);
const dir = join(root, "sized." + process.pid), payload = join(dir, "open-me");
realFs.mkdirSync(dir);
realFs.writeFileSync(join(dir, ".owner"), "pid=" + process.pid + "\\nlabel=sized\\nrepo=" + sourceRepo + "\\ncreated=2026-10-20T06:00:00Z\\n");
realFs.writeFileSync(payload, "held");
realFs.writeFileSync(join(dir, "preserved"), "must survive");
const original = { ...realFs };
let opened, nativeObserved = false;
function readDirectory(path, ...options) {
	const entries = original.readdirSync(path, ...options);
	if (path === dir && opened === undefined && new Error().stack?.includes("dirSize")) {
		opened = original.openSync(payload, "r");
		original.unlinkSync(payload);
	}
	return entries;
}
mock.module("node:fs", () => ({ ...original, readdirSync: readDirectory }));
// Import after installing the narrowly scoped filesystem rendezvous.
const { defaultRunner, releaseScratch } = await import(${JSON.stringify(join(repo, "src", "scratch.ts"))});
try {
	const result = releaseScratch(dir, home, { run: (argv, opts) => {
		if (argv.join(" ") !== "lsof -nP -Fn") return defaultRunner(argv, opts);
		if (opened === undefined) return { code: 1, stdout: "", stderr: "" };
		const readback = defaultRunner(["lsof", "-nP", "-a", "-p", String(process.pid), "-d", String(opened), "-Fn"], opts);
		nativeObserved = readback.code === 0 && readback.stdout.includes("/open-me");
		return readback;
	}, liveness: { signalAlive: () => false, psVisible: () => false, processStart: () => null } }, { now: true, bin: "throwaway" });
	console.log(JSON.stringify({ result, opened: opened !== undefined, nativeObserved,
		retained: original.existsSync(join(dir, "preserved")) }));
} finally {
	if (opened !== undefined) original.closeSync(opened);
}`;
	const child = runFixture([process.execPath, "--eval", program, "--", dirname(dir), home, repo, scratchRepo], {
		cwd: repo, env: { ...process.env }, floor_s: 20 });
	expect(child.rc, decoder.decode(child.stderr)).toBe(0);
	expect(JSON.parse(decoder.decode(child.stdout))).toMatchObject({
		result: { ok: false, changed: true, reason: "now-held-open-fds" }, opened: true, nativeObserved: true, retained: true,
	});
}, fixtureDeadlineS(25) * 1000);

test.each([
	{ code: 127, stdout: "", stderr: "lsof: command not found" },
	{ code: 1, stdout: "garbled\n", stderr: "" },
	{ code: 1, stdout: " \n", stderr: "" },
	{ code: 1, stdout: "", stderr: "lsof: WARNING: can't stat() /inaccessible" },
	{ code: null, stdout: "", stderr: "", truncated: true },
	{ code: null, stdout: "", stderr: "", timedOut: true },
])("LSOFLOAD1 scoped fallback: incomplete or garbled lsof never retires a marked directory: %j", (failure) => {
	const { dir, home } = fixture(ownerText(process.pid, "bin=throwaway\n"));
	const payload = join(dir, "payload");
	writeFileSync(payload, "preserve");
	const run: ScratchRunner = (argv, opts) => argv[0] !== "lsof" ? clearRun(argv) : opts?.readStdoutFile === undefined
		? { code: 0, stdout: "garbled snapshot\n", stderr: "" }
		: failure.stdout === "" ? failure : defaultRunner(["/bin/sh", "-c", 'printf "%s" "$1"; exit 1', "lsof-fixture", failure.stdout], opts);
	expect(releaseScratch(dir, home, deps({ run }), { bin: "throwaway", now: true }))
		.toMatchObject({ ok: false, changed: true, reason: "now-held-lsof-unavailable" });
	expect(readFileSync(payload, "utf8")).toBe("preserve");
	expect(existsSync(join(dir, ".omp-kit-release"))).toBe(true);
});

test.each([
	["stdout", "printf '\\357\\273\\277'; exit 1"],
	["stderr", "printf '\\357\\273\\277' >&2; exit 1"],
])("LSOFLOAD1 scoped fallback: a native BOM on %s is not an empty probe", (_stream, script) => {
	const { dir, home } = fixture(ownerText(process.pid, "bin=throwaway\n"));
	const payload = join(dir, "payload");
	writeFileSync(payload, "preserve");
	const run: ScratchRunner = (argv, opts) => argv[0] !== "lsof" ? clearRun(argv) : opts?.readStdoutFile === undefined
		? { code: null, stdout: "", stderr: "", truncated: true }
		: defaultRunner(["/bin/sh", "-c", script], opts);
	expect(releaseScratch(dir, home, deps({ run }), { bin: "throwaway", now: true }))
		.toMatchObject({ ok: false, changed: true, reason: "now-held-lsof-unavailable" });
	expect(readFileSync(payload, "utf8")).toBe("preserve");
	expect(existsSync(join(dir, ".omp-kit-release"))).toBe(true);
});

test.each(["permission", "timeout"] as const)("final-inode-diagnostic: %s keeps the original released tree", (failure) => {
	// Exclusive retirement rename is supported on physical scratch, not an ovnfs checkout's NFS.
	const work = ownedTmp("now-inode-proof").path;
	cleanup.push(work);
	const physical = realpathSync(work);
	const root = join(physical, "var", "agent-tmp");
	mkdirSync(root, { recursive: true, mode: 0o700 });
	const { dir, home } = fixture(ownerText(process.pid, "bin=throwaway\n").replace(`repo=${scratchRepo}\n`, `repo=${physical}\n`), "work", root);
	const payload = join(dir, "payload");
	writeFileSync(payload, "preserve");
	const run: ScratchRunner = (argv) => {
		if (argv[0] !== "lsof" || !argv.includes("+D")) return clearRun(argv);
		if (failure === "timeout") return { code: null, stdout: "", stderr: "", timedOut: true };
		return { code: 1, stdout: "", stderr: `lsof: WARNING: can't opendir(${argv.at(-1)}/child/perm-probe2): Permission denied\nUNRELATED_STDERR_SENTINEL\n` };
	};
	const held = releaseScratch(dir, home, deps({ run }), { bin: "throwaway", now: true });
	expect(held).toMatchObject({ ok: false, changed: true, dir, reason: "now-held-lsof-unavailable" });
	expect(readFileSync(payload, "utf8")).toBe("preserve");
	expect(existsSync(join(dir, ".omp-kit-release"))).toBe(true);
	expect(held.detail).toContain(failure === "timeout" ? "final inode proof timed out" : 'permission denied at "child/perm-probe2"');
	expect(held.detail).not.toContain("UNRELATED_STDERR_SENTINEL");
	expect(releaseScratch(dir, home, deps(), { bin: "throwaway", now: true }))
		.toMatchObject({ ok: true, reason: "owner-released-deleted" });
	expect(existsSync(dir)).toBe(false);
});

function stagedReleasePath(dir: string): string {
	const parent = dirname(dir);
	const staged = readdirSync(parent).filter(name => name.startsWith(".omp-kit-retiring-"));
	expect(staged).toHaveLength(1);
	return join(parent, staged[0]!);
}

// Exit the subprocess after the real exclusive rename, before the first final
// descriptor observation. No restoration, manual rename or fabricated stage.
const stageModule = process.env.SCRATCH_MODULE ?? join(repo, "src/scratch.ts");
// The planted parent is a runtime-selected sibling module.
const retry: typeof releaseScratch = (await import(stageModule)).releaseScratch;

async function interruptRetirement(f: { dir: string; home: string }, opts: { bin: "throwaway" | "evidence"; ref?: string }) {
	const script = `
		const {releaseScratch, defaultRunner} = await import(process.env.STAGE_MODULE);
		const outcome = releaseScratch(process.env.STAGE_DIR, process.env.HOME, {
			liveness: {}, run: (args, options) => {
				if (args.join(" ") === "lsof -nP -Fn") process.exit(93);
				return defaultRunner(args, options);
			},
		}, {...JSON.parse(process.env.STAGE_OPTIONS), now: true});
		throw new Error(JSON.stringify(outcome));
	`;
	const interrupted = await runFixtureAsync([process.execPath, "--eval", script], {
		cwd: f.home, env: { ...isolatedCliEnv(f.home), OMP_KIT_SCRATCH_ROOTS: dirname(f.dir),
			STAGE_MODULE: stageModule, STAGE_DIR: f.dir, STAGE_OPTIONS: JSON.stringify(opts),
			AGENT_NAME: "", PI_SESSION_ID: "" },
	});
	expect(interrupted.rc, decoder.decode(interrupted.stderr)).toBe(93);
	expect(existsSync(f.dir)).toBe(false);
	return stagedReleasePath(f.dir);
}

test("SCRATCHSTAGERESUME1: the same owner release finishes the interrupted physical retirement", async () => {
	const f = physicalStageFixture();
	writeFileSync(join(f.dir, "payload"), "complete");
	const before = statSync(f.dir);
	const opts = { bin: "throwaway", now: true } as const;
	const staged = await interruptRetirement(f, opts);
	expect(statSync(staged)).toMatchObject({ dev: before.dev, ino: before.ino });
	expect(retry(staged, f.home, deps(), opts)).toMatchObject({ ok: false, reason: "retirement-stage-held" });
	expect(retry(f.dir, f.home, deps(), opts)).toMatchObject({ ok: true, changed: true, dir: f.dir, reason: "owner-released-deleted" });
	expect(existsSync(staged)).toBe(false);
	expect(logEvents(f.home).filter(row => row.event === "release-deleted"))
		.toEqual([expect.objectContaining({ dir: f.dir, sizeBytes: expect.any(Number) })]);
	expect(retry(f.dir, f.home, deps(), opts)).toMatchObject({ ok: false, reason: "directory-gone" });
}, fixtureDeadlineS(20) * 1000);

function physicalStageFixture() {
	const outer = ownedTmp("now-stage-physical").path;
	cleanup.push(outer);
	const physical = realpathSync(outer);
	const root = join(physical, "var", "agent-tmp");
	mkdirSync(root, { recursive: true, mode: 0o700 });
	return fixture(ownerText(process.pid, "bin=throwaway\n").replace(`repo=${scratchRepo}\n`, `repo=${physical}\n`), "work", root);
}

test.each(["inode", "occupied", "owner", "marker", "journal", "descriptor", "missing-copy"] as const)(
	"SCRATCHSTAGERESUME1: %s refuses without changing the held tree", async defect => {
		const artifact = defect === "missing-copy" ? transferredFixture(true, ownedTmp("now-transfer-physical").path) : null;
		const f = artifact ?? physicalStageFixture();
		const run = artifact?.run ?? clearRun;
		const opts = { ...(artifact?.opts ?? { bin: "throwaway" as const }), now: true };
		const payload = "run.out";
		writeFileSync(join(f.dir, payload), "measured");
		const originalFd = defect === "descriptor" ? openSync(join(f.dir, "open-data"), "w+") : undefined;
		try {
			if (originalFd !== undefined) unlinkSync(join(f.dir, "open-data"));
			const staged = await interruptRetirement(f, opts);
			const ownerPath = join(staged, ".owner"), markerPath = join(staged, ".omp-kit-release");
			if (defect === "inode") {
				const owner = readFileSync(ownerPath), marker = readFileSync(markerPath);
				renameSync(staged, join(dirname(staged), "retained-original"));
				mkdirSync(staged);
				writeFileSync(ownerPath, owner);
				writeFileSync(markerPath, marker);
				writeFileSync(join(staged, payload), "replacement");
			}
			if (defect === "occupied") {
				mkdirSync(f.dir);
				writeFileSync(join(f.dir, ".owner"), ownerText(process.pid, "bin=throwaway\n"));
				writeFileSync(join(f.dir, payload), "do not touch the new directory");
			}
			if (defect === "owner") writeFileSync(ownerPath, ownerText(process.pid, "bin=throwaway\npurpose=changed\n"));
			if (defect === "marker") writeFileSync(markerPath, `${readFileSync(markerPath, "utf8")}\n`);
			if (defect === "journal") {
				const row = logEvents(f.home).find(event => event.event === "retirement-stage" && event.dir === staged);
				expect(typeof row?.journal).toBe("string");
				writeFileSync(String(row?.journal), "invalid retirement record\n");
			}
			if (artifact !== null) unlinkSync(join(artifact.project, "saved.out"));
			const status = statSync(staged);
			const saved = [ownerPath, markerPath, join(staged, payload)].map(path => [path, readFileSync(path, "utf8")] as const);
			const attempted = retry(f.dir, f.home, deps({ run: defect === "descriptor" ? defaultRunner : run }), opts);
			expect(attempted).toMatchObject({ ok: false });
			expect(attempted.reason).not.toBe("directory-gone");
			if (defect === "descriptor") expect(attempted.reason).toBe("now-held-open-fds");
			expect(statSync(staged)).toMatchObject({ dev: status.dev, ino: status.ino });
			for (const [path, text] of saved) expect(readFileSync(path, "utf8")).toBe(text);
			expect(logEvents(f.home).some(row => row.event === "release-deleted")).toBe(false);
			if (defect === "occupied") {
				expect(readFileSync(join(f.dir, payload), "utf8")).toBe("do not touch the new directory");
				expect(existsSync(join(f.dir, ".omp-kit-release"))).toBe(false);
			}
		} finally {
			if (originalFd !== undefined) closeSync(originalFd);
		}
	}, fixtureDeadlineS(25) * 1000);

test("LSOFLOAD1: a completed observation cannot retire a directory with a replaced owner", () => {
	const { dir, home } = fixture(ownerText(process.pid, "bin=throwaway\n"));
	const payload = join(dir, "work.txt");
	writeFileSync(payload, "still owned");
	let changedOwner = false;
	const run: ScratchRunner = (argv) => {
		if (argv.join(" ") === "lsof -nP -Fn") {
			writeFileSync(join(stagedReleasePath(dir), ".owner"), ownerText(process.pid + 1, "bin=throwaway\n"));
			changedOwner = true;
		}
		return clearRun(argv);
	};
	expect(releaseScratch(dir, home, deps({ run }), { bin: "throwaway", now: true }))
		.toMatchObject({ ok: false, changed: true, reason: "now-held-owner-changed" });
	expect(readFileSync(payload, "utf8")).toBe("still owned");
	expect(changedOwner).toBe(true);
});

test("LSOFLOAD1: never restore over an original name recreated while the pinned tree is staged", () => {
	const { dir, home } = fixture(ownerText(process.pid, "bin=throwaway\n"));
	writeFileSync(join(dir, "original-payload"), "must survive");
	let staged: string | undefined;
	const run: ScratchRunner = argv => {
		if (argv.join(" ") === "lsof -nP -Fn") {
			staged = stagedReleasePath(dir);
			expect(existsSync(dir)).toBe(false);
			mkdirSync(dir);
			writeFileSync(join(dir, ".owner"), "replacement owner");
		}
		return clearRun(argv);
	};
	const result = releaseScratch(dir, home, deps({ run }), { bin: "throwaway", now: true });
	if (staged === undefined) throw new Error("replacement seam never reached");
	expect(result).toMatchObject({ ok: false, changed: true, dir: staged, reason: "now-held-quarantine-rollback-failed" });
	expect(result.detail).toContain(dir);
	expect(result.detail).toContain(staged);
	expect(readFileSync(join(dir, ".owner"), "utf8")).toBe("replacement owner");
	expect(readFileSync(join(staged, "original-payload"), "utf8")).toBe("must survive");
	expect(existsSync(join(staged, ".omp-kit-release"))).toBe(true);
	expect(inspectOne(staged, dirname(dir), deps())).toMatchObject({ action: "SKIP", reason: "retirement-stage-held" });
	expect(releaseScratch(staged, home, deps(), { bin: "throwaway", now: true }))
		.toMatchObject({ ok: false, changed: false, reason: "retirement-stage-held" });
	expect(readFileSync(join(staged, "original-payload"), "utf8")).toBe("must survive");
});

test("LSOFLOAD1: an FD opened through the original path after a clean preflight is held after staging", () => {
	const { dir, home } = fixture(ownerText(process.pid, "bin=throwaway\n"));
	const payload = join(dir, "open-me");
	writeFileSync(payload, "still open");
	writeFileSync(join(dir, "preserved"), "must survive");
	const earlier = takeLsofSnapshot(argv => argv.join(" ") === "lsof -nP -Fn"
		? { code: 0, stdout: "p1\nn/outside\n", stderr: "" } : clearRun(argv), LSOF_TIMEOUT_MS);
	expect(earlier).not.toBeNull();
	const fd = openSync(payload, "r");
	try {
		unlinkSync(payload);
		const inodeMiss = defaultRunner(["lsof", "-nP", "-O", "+w", "-x", "f", "+D", dir, "-F0p"], { timeoutMs: LSOF_TIMEOUT_MS });
		expect(inodeMiss).toMatchObject({ code: 1, stdout: "", stderr: "" });
		let staged: string | undefined;
		const run: ScratchRunner = (argv, opts) => {
			if (argv.join(" ") !== "lsof -nP -Fn") return defaultRunner(argv, opts);
			staged = stagedReleasePath(dir);
			expect(existsSync(dir)).toBe(false);
			const real = defaultRunner(["lsof", "-nP", "-a", "-p", String(process.pid), "-d", String(fd), "-Fn"], opts);
			expect(real.code).toBe(0);
			return real;
		};
		const result = releaseScratch(dir, home, deps({ run, lsofSnapshot: earlier }), { bin: "throwaway", now: true });
		expect(result).toMatchObject({ ok: false, changed: true, dir, reason: "now-held-open-fds" });
		if (staged === undefined) throw new Error("fresh staged census never ran");
		expect(existsSync(staged)).toBe(false);
		expect(readFileSync(join(dir, "preserved"), "utf8")).toBe("must survive");
		expect(readFileSync(fd, "utf8")).toBe("still open");
	} finally {
		closeSync(fd);
	}
}, fixtureDeadlineS(20) * 1000);

// SCRATCHRETIRE1 AC5: a delete that fails partway keeps the released dir, reports non-success with the retained
// responsibility, and claims no reclaimed bytes; once the cause clears, the same release retires it. A read-only nested
// dir is no longer a cause (REAPRO1 grants owner rwx and retries), so the failure is injected through the removeTree
// seam: the real remover takes `top.txt`, then the nested `locked` dir refuses, on every OS.
test("a partial delete failure keeps the marked dir, is not success, and claims no bytes; a later --now retires it", () => {
	const stuck = fixture(ownerText(process.pid, "bin=throwaway\npurpose=probe\n"));
	writeFileSync(join(stuck.dir, "top.txt"), "first");
	const locked = join(stuck.dir, "locked");
	mkdirSync(locked);
	writeFileSync(join(locked, "inner.txt"), "second");
	let refusedRemoval = false;
	const failingOnLocked = (path: string): void => {
		if (basename(path) === "locked" && basename(dirname(path)).startsWith(".omp-kit-retiring-")) {
			refusedRemoval = true;
			throw Object.assign(new Error("EACCES: injected"), { code: "EACCES" });
		}
		rmSync(path, { recursive: true, force: true });
	};
	{
		const held = releaseScratch(stuck.dir, stuck.home, deps({ lsofSnapshot: new Set(), removeTree: failingOnLocked }), { bin: "throwaway", now: true });
		expect(held).toMatchObject({ ok: false, changed: true, reason: "now-held-delete-failed" });
		expect(refusedRemoval).toBe(true);
		expect(held.detail).toContain("still yours to retire");
		expect(Object.keys(held).filter((key) => ["bytes", "reclaimedBytes", "freedBytes", "bytesReclaimed"].includes(key))).toEqual([]);
		expect(existsSync(stuck.dir)).toBe(true);
		expect(existsSync(join(stuck.dir, ".omp-kit-release"))).toBe(true);
	}
	expect(releaseScratch(stuck.dir, stuck.home, deps({ lsofSnapshot: new Set() }), { bin: "throwaway", now: true }))
		.toMatchObject({ ok: true, reason: "owner-released-deleted" });
	expect(existsSync(stuck.dir)).toBe(false);
});

// SCRATCHRETIRE1 AC3 planted: the old marker-only release (a delete that removes nothing) must fail the physical-absence
// check and be held, never success; the paired control, the real remover on the same shape, retires the dir.
test("a delete that removes nothing is held by the physical-absence check; the real remover retires the dir", () => {
	const planted = fixture(ownerText(process.pid, "bin=throwaway\npurpose=probe\n"));
	writeFileSync(join(planted.dir, "data.txt"), "kept");
	const noop = releaseScratch(planted.dir, planted.home, deps({ lsofSnapshot: new Set(), removeTree: () => {} }), { bin: "throwaway", now: true });
	expect(noop).toMatchObject({ ok: false, reason: "now-held-delete-failed" });
	expect(existsSync(planted.dir)).toBe(true);
	const control = fixture(ownerText(process.pid, "bin=throwaway\npurpose=probe\n"));
	writeFileSync(join(control.dir, "data.txt"), "gone");
	expect(releaseScratch(control.dir, control.home, deps({ lsofSnapshot: new Set() }), { bin: "throwaway", now: true }))
		.toMatchObject({ ok: true, reason: "owner-released-deleted" });
	expect(existsSync(control.dir)).toBe(false);
});

test("a hold is never deleted by now", () => {
	const hold = fixture(ownerText(process.pid, "bin=hold\nbead=ompkit-774u.15\nexpires=2026-10-27\n"));
	expect(releaseScratch(hold.dir, hold.home, deps(), { bin: "hold", now: true })).toMatchObject({ ok: false });
	expect(existsSync(hold.dir)).toBe(true);
	expect(releaseScratch(hold.dir, hold.home, deps(), { bin: "hold" })).toMatchObject({ ok: false, reason: "hold-is-declared-at-creation" });
});

// SCRATCHRETIRE1 (ompkit-fp72.120.16.37): disposal follows job completion, not the reaper (Joshua). A throwaway its owner
// released marker-only stayed on disk for the paused reaper: on 2026-10-22 one such dir held 64 GB of an 83 GB-free disk.
test("planted: a throwaway released without now is retired by the owner's later release with now", () => {
	const marked = fixture(ownerText(process.pid, "bin=throwaway\npurpose=probe\n"));
	writeFileSync(join(marked.dir, "residue.bin"), "x".repeat(4096));
	expect(releaseScratch(marked.dir, marked.home, deps(), { bin: "throwaway" })).toMatchObject({ ok: true, reason: "owner-released" });
	expect(existsSync(marked.dir)).toBe(true);
	expect(releaseScratch(marked.dir, marked.home, deps(), { bin: "throwaway", now: true }))
		.toMatchObject({ ok: true, changed: true, reason: "owner-released-deleted" });
	expect(existsSync(marked.dir)).toBe(false);
	expect(logEvents(marked.home).filter((e) => e.event === "release-deleted" && e.dir === marked.dir)).toHaveLength(1);
});

test("control: a re-release without now, or under a different bin or ref, keeps the dir", () => {
	const marked = fixture(ownerText(process.pid, "bin=throwaway\npurpose=probe\n"));
	releaseScratch(marked.dir, marked.home, deps(), { bin: "throwaway" });
	expect(releaseScratch(marked.dir, marked.home, deps(), { bin: "throwaway" })).toMatchObject({ ok: true, changed: false, reason: "already-released" });
	expect(existsSync(marked.dir)).toBe(true);
	const evidenced = transferredFixture();
	expect(releaseScratch(evidenced.dir, evidenced.home, deps({ run: evidenced.run }), evidenced.opts))
		.toMatchObject({ ok: true, reason: "owner-released" });
	const asThrowaway = releaseScratch(evidenced.dir, evidenced.home, deps(), { bin: "throwaway", now: true });
	expect(asThrowaway).toMatchObject({ ok: false, reason: "ref-transfer-unproven" });
	const otherRef = releaseScratch(evidenced.dir, evidenced.home, deps({ run: evidenced.run }),
		{ ...evidenced.opts, ref: "file:other.out", now: true });
	expect(otherRef).toMatchObject({ ok: false, reason: "now-held-bin-mismatch" });
	expect(existsSync(evidenced.dir)).toBe(true);
});

test("TRANSFERCOPY1: a stale transfer marker can be rebound only to another complete copy in the same bin", () => {
	const f = transferredFixture();
	const checks = deps({ run: f.run });
	const marker = join(f.dir, ".omp-kit-release");
	expect(releaseScratch(f.dir, f.home, checks, f.opts)).toMatchObject({ ok: true, reason: "owner-released" });
	const before = readFileSync(marker, "utf8");
	const readUnavailable: ScratchRunner = (args, opts) => args.includes("ls-files") && args.at(-1) === "saved.out"
		? { code: null, stdout: "", stderr: "", timedOut: true } : f.run(args, opts);
	expect(releaseScratch(f.dir, f.home, deps({ run: readUnavailable }), { ...f.opts, ref: "file:other.out", now: true }))
		.toMatchObject({ ok: false, reason: "now-held-bin-mismatch", detail: expect.stringContaining("cannot be checked") });
	expect(readFileSync(marker, "utf8")).toBe(before);
	unlinkSync(join(f.project, "saved.out"));
	expect(releaseScratch(f.dir, f.home, checks, { ...f.opts, ref: "file:untracked.out", now: true }))
		.toMatchObject({ ok: false, changed: false, reason: "ref-not-tracked" });
	expect(readFileSync(marker, "utf8")).toBe(before);
	expect(readFileSync(join(f.dir, "run.out"), "utf8")).toBe("measured");
	expect(releaseScratch(f.dir, f.home, checks, { ...f.opts, ref: "file:other.out", now: true }))
		.toMatchObject({ ok: true, changed: true, reason: "owner-released-deleted" });
	expect(existsSync(f.dir)).toBe(false);
	expect(readFileSync(join(f.project, "other.out"), "utf8")).toBe("measured");
});

test("planted: evidence released without now is retired by the owner's later same-ref release with now", () => {
	const evidenced = transferredFixture();
	expect(releaseScratch(evidenced.dir, evidenced.home, deps({ run: evidenced.run }), evidenced.opts)).toMatchObject({ ok: true });
	expect(existsSync(evidenced.dir)).toBe(true);
	expect(releaseScratch(evidenced.dir, evidenced.home, deps({ run: evidenced.run }), { ...evidenced.opts, now: true }))
		.toMatchObject({ ok: true, changed: true, reason: "owner-released-deleted" });
	expect(existsSync(evidenced.dir)).toBe(false);
});

test("retiring a marker-only throwaway with an open file keeps the dir and its marker, not success", () => {
	const busy = fixture(ownerText(process.pid, "bin=throwaway\npurpose=probe\n"));
	writeFileSync(join(busy.dir, "open.txt"), "held");
	releaseScratch(busy.dir, busy.home, deps(), { bin: "throwaway" });
	const held = releaseScratch(busy.dir, busy.home, deps({ lsofSnapshot: new Set([join(busy.dir, "open.txt")]) }), { bin: "throwaway", now: true });
	expect(held).toMatchObject({ ok: false, reason: "now-held-open-fds" });
	expect(existsSync(join(busy.dir, ".omp-kit-release"))).toBe(true);
});

// RELNOW2 (ompkit-fp72.120.16.216): on 2026-11-04 jevrehearse.8375 (824 MB, raw private objects) was released by its
// capability without a bin; then `release --bin throwaway --now`, from the agent and from the lead, answered ok, action
// RELEASED, changed false, deleted false, and the dir stayed. A bin never equalled the unbinned marker, so every retry
// was already-released. The later --now now records the bin in the marker and retires the dir under the same rechecks.
test("RELNOW2 planted: a release without a bin, then --bin throwaway --now, records the bin and deletes the dir", () => {
	const marked = fixture(ownerText(process.pid));
	writeFileSync(join(marked.dir, "objects.pack"), "x".repeat(8192));
	expect(releaseScratch(marked.dir, marked.home, deps(), {})).toMatchObject({ ok: true, changed: true, reason: "owner-released" });
	expect(readFileSync(join(marked.dir, ".omp-kit-release"), "utf8")).not.toContain("bin=");
	expect(releaseScratch(marked.dir, marked.home, deps({ lsofSnapshot: new Set() }), { bin: "throwaway", now: true }))
		.toMatchObject({ ok: true, changed: true, reason: "owner-released-deleted" });
	expect(existsSync(marked.dir)).toBe(false);
	const events = logEvents(marked.home).filter((e) => e.dir === marked.dir).map((e) => [e.event, e.bin]);
	expect(events).toEqual([["release", "unbinned"], ["release-bin", "throwaway"], ["release-deleted", "throwaway"]]);
	// A second --now on the retired dir names that it is gone; it never answers ok.
	expect(releaseScratch(marked.dir, marked.home, deps({ lsofSnapshot: new Set() }), { bin: "throwaway", now: true }))
		.toMatchObject({ ok: false, changed: false, reason: "directory-gone" });
});

test("RELNOW2 planted: an open file holds the upgraded dir as now-held-open-fds, and the recorded bin retires it once the file closes", () => {
	const busy = fixture(ownerText(process.pid));
	writeFileSync(join(busy.dir, "open.txt"), "held");
	releaseScratch(busy.dir, busy.home, deps(), {});
	const held = releaseScratch(busy.dir, busy.home, deps({ lsofSnapshot: new Set([join(busy.dir, "open.txt")]) }), { bin: "throwaway", now: true });
	expect(held).toMatchObject({ ok: false, changed: true, reason: "now-held-open-fds" });
	expect(existsSync(join(busy.dir, "open.txt"))).toBe(true);
	expect(readFileSync(join(busy.dir, ".omp-kit-release"), "utf8")).toContain("bin=throwaway\n");
	expect(releaseScratch(busy.dir, busy.home, deps({ lsofSnapshot: new Set() }), { bin: "throwaway", now: true })).toMatchObject({ ok: true, reason: "owner-released-deleted" });
});

test("RELNOW2: an unbinned marker takes an evidence bin only with its verified ref; a conflicting bin is held with the recorded one named, never ok", () => {
	const evidenced = transferredFixture(false);
	expect(releaseScratch(evidenced.dir, evidenced.home, deps(), {})).toMatchObject({ ok: true });
	expect(releaseScratch(evidenced.dir, evidenced.home, deps({ run: evidenced.run }), { ...evidenced.opts, ref: "file:untracked.out", now: true }))
		.toMatchObject({ ok: false, changed: false, reason: "ref-not-tracked" });
	expect(readFileSync(join(evidenced.dir, ".omp-kit-release"), "utf8")).not.toContain("bin=");
	expect(releaseScratch(evidenced.dir, evidenced.home, deps({ run: evidenced.run, lsofSnapshot: new Set() }), { ...evidenced.opts, now: true }))
		.toMatchObject({ ok: true, reason: "owner-released-deleted" });
	const legacy = transferredFixture(false);
	expect(releaseScratch(legacy.dir, legacy.home, deps(), {})).toMatchObject({ ok: true });
	const marker = join(legacy.dir, ".omp-kit-release");
	writeFileSync(marker, `${readFileSync(marker, "utf8")}bin=evidence\nref=bead:ompkit-774u.15\n`);
	expect(releaseScratch(legacy.dir, legacy.home, deps({ run: legacy.run }), { ...legacy.opts, now: true }))
		.toMatchObject({ ok: true, reason: "owner-released-deleted" });
	expect(existsSync(legacy.dir)).toBe(false);
});

interface ReleaseEnvelope { ok: boolean; data?: { deleted?: boolean; changed?: boolean }; errors?: { code: string; message: string }[] }

test("RELNOW2 CLI: after a bin-less release, --bin throwaway --now reports deleted true; with a real open file it exits SCRATCH_RELEASE_HELD now-held-open-fds", () => {
	const cli = (dir: string, home: string): ReleaseEnvelope => {
		const child = runFixture([process.execPath, join(repo, "src", "cli.ts"), "scratch", "release", dir, "--bin", "throwaway", "--now", "--json"], {
			cwd: repo, env: { ...process.env, HOME: home } });
		return JSON.parse(decoder.decode(child.stdout)) as ReleaseEnvelope;
	};
	const busy = fixture(ownerText(process.pid));
	writeFileSync(join(busy.dir, "open.txt"), "held");
	expect(releaseScratch(busy.dir, busy.home, deps(), {})).toMatchObject({ ok: true, reason: "owner-released" });
	const fd = openSync(join(busy.dir, "open.txt"), "r");
	let held: ReleaseEnvelope;
	try {
		// A loaded host can leave the complete observation unproven. Re-observe only that held outcome.
		let attempt = 0;
		do held = cli(busy.dir, busy.home); while (++attempt < 3 && /now-held-lsof-(?:unavailable|timeout)/.test(held.errors?.[0]?.message ?? ""));
	} finally {
		closeSync(fd);
	}
	expect(held.ok).toBe(false);
	expect(held.errors?.[0]?.code).toBe("SCRATCH_RELEASE_HELD");
	expect(held.errors?.[0]?.message).toContain("now-held-open-fds");
	expect(existsSync(join(busy.dir, "open.txt"))).toBe(true);
	const done = cli(busy.dir, busy.home);
	expect({ ok: done.ok, deleted: done.data?.deleted }).toEqual({ ok: true, deleted: true });
	expect(existsSync(busy.dir)).toBe(false);
}, fixtureDeadlineS(60) * 1000);

// The --now path existed in cli.ts but the command registry never declared the flag, so `omp-kit scratch release
// DIR --bin throwaway --now` failed UNKNOWN_FLAG and delete-at-once was unreachable from the CLI (2026-10-22).
test("the CLI accepts --now and retires the directory", () => {
	const { dir, home } = fixture(ownerText(process.pid, "bin=throwaway\npurpose=probe\n"));
	writeFileSync(join(dir, "work.txt"), "done");
	const cli = runFixture([process.execPath, join(repo, "src", "cli.ts"), "scratch", "release", dir, "--bin", "throwaway", "--now", "--json"], {
		cwd: repo, env: { ...process.env, HOME: home },
	});
	const out = JSON.parse(decoder.decode(cli.stdout)) as { ok: boolean; data?: { reason?: string }; errors?: { code: string }[] };
	expect(out.errors?.map((e) => e.code) ?? []).not.toContain("UNKNOWN_FLAG");
	expect(out.ok).toBe(true);
	expect(existsSync(dir)).toBe(false);
}, fixtureDeadlineS(60) * 1000);

test("scratch new refuses an unregistered hidden repository before creating a scratch directory", async () => {
	const home = ownedTmp("hidden-home", { root: scratchParent }).path;
	cleanup.push(home);
	const hiddenRepo = join(home, ".claude");
	mkdirSync(join(hiddenRepo, ".git"), { recursive: true });
	const result = await runFixtureAsync([process.execPath, join(repo, "src", "cli.ts"), "scratch", "new",
		"--label", "hidden-root", "--json"], { floor_s: 15, cwd: hiddenRepo, env: isolatedCliEnv(home) });
	const out = JSON.parse(new TextDecoder().decode(result.stdout)) as {
		errors?: { code: string; message: string; remediation: string }[];
	};
	expect(result.rc).toBe(2);
	expect(result.timed_out).toBe(false);
	expect(out.errors?.[0]?.code).toBe("SCRATCH_NEW_REFUSED");
	expect(out.errors?.[0]?.message).toContain("scratch-root-unrecognized");
	expect(out.errors?.[0]?.remediation).toContain("OMP_KIT_SCRATCH_ROOTS");
	const root = join(hiddenRepo, "var", "agent-tmp");
	const leafDirs = existsSync(root) ? readdirSync(root).filter(name => name.startsWith("hidden-root.")) : [];
	expect(leafDirs).toEqual([]);
});

test("scratch new and release roundtrip under a registered Developer root", async () => {
	const home = ownedTmp("developer-home", { root: scratchParent }).path;
	cleanup.push(home);
	const project = join(home, "Developer", "project");
	mkdirSync(join(project, ".git"), { recursive: true });
	const env = isolatedCliEnv(home);
	const created = await runFixtureAsync([process.execPath, join(repo, "src", "cli.ts"), "scratch", "new",
		"--label", "registered-root", "--json"], { floor_s: 15, cwd: project, env });
	const createdOutput = JSON.parse(new TextDecoder().decode(created.stdout)) as {
		data?: { overall?: string; dir?: string; capability?: string };
	};
	expect(created.rc).toBe(0);
	expect(created.timed_out).toBe(false);
	expect(createdOutput.data?.overall).toBe("OK");
	const dir = createdOutput.data?.dir;
	const capability = createdOutput.data?.capability;
	if (!dir || !capability) throw new Error("scratch new returned no directory or capability");
	expect(dir.startsWith(join(project, "var", "agent-tmp", "registered-root."))).toBe(true);
	const released = await runFixtureAsync([process.execPath, join(repo, "src", "cli.ts"), "scratch", "release", dir,
		"--bin", "throwaway", "--now", "--capability", capability, "--json"],
	{ floor_s: 15, cwd: project, env });
	const releasedOutput = JSON.parse(new TextDecoder().decode(released.stdout)) as {
		data?: { overall?: string; deleted?: boolean };
	};
	expect(released.rc).toBe(0);
	expect(released.timed_out).toBe(false);
	expect(releasedOutput.data?.overall).toBe("CHANGED");
	expect(releasedOutput.data?.deleted).toBe(true);
	expect(existsSync(dir)).toBe(false);
}, fixtureDeadlineS(60) * 1000);


test("--now without an injected snapshot requires one system name census and one bounded inode walk", () => {
	const { dir, home } = fixture(ownerText(process.pid, "bin=throwaway\npurpose=probe\n"));
	writeFileSync(join(dir, "residue.bin"), "x");
	const calls: unknown[] = [];
	let staged: string | undefined;
	const run: ScratchRunner = (args, opts) => {
		if (args[0] === "lsof") calls.push([args, opts?.timeoutMs]);
		if (args.join(" ") === "lsof -nP -Fn") {
			staged = stagedReleasePath(dir);
			expect(existsSync(dir)).toBe(false);
			return { code: 0, stdout: "p1\nn/somewhere/else.txt\n", stderr: "" };
		}
		return clearRun(args);
	};
	expect(releaseScratch(dir, home, deps({ run, lsofTimeoutMs: LSOF_TIMEOUT_MS }), { bin: "throwaway", now: true })).toMatchObject({ ok: true, reason: "owner-released-deleted" });
	expect(existsSync(dir)).toBe(false);
	if (staged === undefined) throw new Error("staged name proof never ran");
	expect(calls).toEqual([
		[["lsof", "-nP", "-Fn"], LSOF_TIMEOUT_MS],
		[["lsof", "-nP", "-O", "+w", "-x", "f", "-F0p", "+D", staged], LSOF_TIMEOUT_MS],
	]);
});

test("now on a free-prose owner is refused: structured ownership first (79c377fe42 still applies)", () => {
	const { dir, home } = fixture("just-a-label");
	const released = releaseScratch(dir, home, deps(), { now: true });
	expect(released).toMatchObject({ ok: false, reason: "now-needs-structured-owner" });
	expect(existsSync(dir)).toBe(true);
});

test("createScratch dirs release with now through the same path", () => {
	// The recorded start is this stub's; the owner's incarnation probe is planted live (ompkit-5m6ej) to match it.
	const live: LivenessDeps = { ...noPid, signalAlive: () => true, processStart: () => "Mon Oct 20 06:00:00 2026",
		probe: (owner) => ({ state: "live", evidence: { pid: owner.pid, recorded_start: owner.start, observed_start: owner.start, stat: "S", signal0: null, reason: "planted" } }) };
	const ownerRepo = ownedTmp("now-proof-repo", { root: scratchParent, autoCleanup: false }).path;
	const ownerRoot = join(ownerRepo, "var", "agent-tmp");
	mkdirSync(join(ownerRepo, ".git"), { recursive: true });
	mkdirSync(ownerRoot, { recursive: true });
	process.env.OMP_KIT_SCRATCH_ROOTS = ownerRoot;
	const home = ownedTmp("now-home", { root: scratchParent, autoCleanup: false }).path;
	cleanup.push(ownerRepo, home);
	const created = createScratch("nowproof", ownerRepo, deps({ liveness: live }), { bin: "throwaway", purpose: "probe" }, false, join(home, "scratch-budgets.json"));
	expect(created.ok).toBe(true);
	cleanup.push(created.dir);
	const released = releaseScratch(created.dir, home, deps({ liveness: live }), { bin: "throwaway", now: true });
	expect(released).toMatchObject({ ok: true, changed: true, reason: "owner-released-deleted" });
	expect(existsSync(created.dir)).toBe(false);
});

function legacyCliFixture(owner = "legacy task owner") {
	const root = ownedTmp("legacy-cli", { root: scratchParent, autoCleanup: false }).path;
	const home = ownedTmp("legacy-home", { root: scratchParent, autoCleanup: false }).path;
	cleanup.push(root, home);
	const dir = join(root, `legacy.${process.pid}`);
	mkdirSync(dir);
	writeFileSync(join(dir, ".owner"), owner);
	writeFileSync(join(dir, "payload"), "preserve original task data");
	const env = { ...isolatedCliEnv(home), OMP_KIT_SCRATCH_ROOTS: root };
	const cli = async (args: string[], overrides: Record<string, string> = {}) => {
		const result = await runFixtureAsync([process.execPath, join(repo, "src", "cli.ts"), "scratch", ...args, "--json"],
			{ cwd: repo, env: { ...env, ...overrides }, floor_s: 20 });
		const output = JSON.parse(new TextDecoder().decode(result.stdout));
		expect(result.timed_out).toBe(false);
		return { result, output };
	};
	return { root, home, dir, env, cli };
}

test("legacy release CLI records original owners and quarantines only released tasks while their session lives", async () => {
	const f = legacyCliFixture();
	const held = join(f.root, `held.${process.pid}`);
	mkdirSync(held);
	writeFileSync(join(held, ".owner"), "still working");
	writeFileSync(join(held, "payload"), "live task data");
	const reason = "completed isolated task; retain original ownership evidence";
	for (const [index, owner] of ["bare task owner", "pid=42\nlabel=partial\n", '{"label":"partial-json"}'].entries()) {
		const dir = index === 0 ? f.dir : join(f.root, `legacy-${index}.${process.pid}`);
		if (index !== 0) mkdirSync(dir);
		writeFileSync(join(dir, ".owner"), owner);
		const { result, output } = await f.cli(["release", dir, "--legacy-owner", "--reason", reason, "--yes"]);
		expect(result.rc).toBe(0);
		expect(output.data.action).toBe("RELEASED");
		const marker = readFileSync(join(dir, ".omp-kit-release"), "utf8");
		expect(marker).toContain(`legacy_owner_b64=${Buffer.from(owner).toString("base64")}\n`);
		expect(marker).toContain(`release_reason=${reason}\n`);
		expect(Number(marker.split("\n").find(line => line.startsWith("release_actor="))?.split("=")[1])).toBeGreaterThan(0);
		expect(readFileSync(join(dir, ".owner"), "utf8")).toBe(owner);
	}
	// Only narrow the bulk lsof snapshot: both the fixture scratch root and its
	// destination remain covered, without relying on the host-wide output cap.
	const lsof = Bun.which("lsof");
	if (lsof === null) throw new Error("lsof is required for the legacy apply fixture");
	const bin = join(f.home, "bin");
	const quarantine = join(f.env.XDG_STATE_HOME, "omp-kit", "scratch-quarantine");
	mkdirSync(bin);
	mkdirSync(quarantine, { recursive: true });
	writeFileSync(join(bin, "lsof"), `#!/bin/sh
if [ "$#" = 2 ] && [ "$1" = "-nP" ] && [ "$2" = "-Fn" ]; then
	exec "$LEGACY_FIXTURE_LSOF" -nP -O +w -x f -Fn +D "$OMP_KIT_SCRATCH_ROOTS" +D "$LEGACY_FIXTURE_QUARANTINE"
fi
exec "$LEGACY_FIXTURE_LSOF" "$@"
`, { mode: 0o755 });
	const lsofEnv = { PATH: `${bin}:${f.env.PATH ?? ""}`, LEGACY_FIXTURE_LSOF: lsof, LEGACY_FIXTURE_QUARANTINE: quarantine };
	const planned = await f.cli(["plan"], lsofEnv);
	expect(planned.result.rc).toBe(0);
	expect(planned.output.data.sessions.find((row: { dir: string }) => row.dir === held)?.action).toBe("LIVE");
	const applied = await f.cli(["apply", "--apply", "--yes"], lsofEnv);
	if (applied.result.rc !== 0)
		throw new Error(`legacy apply exited ${applied.result.rc}: ${JSON.stringify(applied.output.data?.receipt)}\n${decoder.decode(applied.result.stderr)}`);
	expect(applied.result.rc).toBe(0);
	expect(existsSync(f.dir)).toBe(false);
	expect(existsSync(held)).toBe(true);
	expect(readFileSync(join(held, "payload"), "utf8")).toBe("live task data");
	// Read the child's receipt from the same isolated state root, not the test runner's ambient state.
	process.env.XDG_STATE_HOME = f.env.XDG_STATE_HOME;
	expect(logEvents(f.home).filter(row => row.event === "release" && row.legacy === true)).toHaveLength(3);
}, 120_000);

test("LSOFLOAD1: owner-released quarantine restores a file opened after the owner check but before the rename", () => {
	const { dir, home } = fixture("legacy task owner");
	const payload = join(dir, "payload");
	writeFileSync(payload, "late holder");
	expect(releaseScratch(dir, home, deps(), { legacyOwner: true, reason: "finished task" })).toMatchObject({ ok: true });
	let fd: number | undefined;
	let nameCaptures = 0;
	let nativeHolder = false;
	try {
		const run: ScratchRunner = (argv, opts) => {
			if (argv.join(" ") !== "lsof -nP -Fn") return clearRun(argv);
			nameCaptures++;
			if (fd === undefined) return clearRun(argv);
			expect(existsSync(dir)).toBe(false);
			const observed = defaultRunner(["lsof", "-nP", "-a", "-p", String(process.pid), "-d", String(fd), "-Fn"], opts);
			nativeHolder = observed.code === 0 && observed.stdout.includes("/payload");
			return observed;
		};
		const applied = applyScratch(home, { ...deps({ run }), home, systemTempBases: [], cursorStore: null,
			renameDir: (from, to) => {
				if (from === dir) {
					fd = openSync(payload, "r");
					expect(nameCaptures).toBe(1); // only planning, not a redundant mutation probe
				}
				renameSync(from, to);
			} });
		expect(applied.applied.find(row => row.dir === dir)).toMatchObject({ action: "SKIP", reason: "final-recheck-refused" });
		expect(nativeHolder).toBe(true);
		expect(nameCaptures).toBe(2);
		expect(readdirSync(quarantineDir(home))).toEqual([]);
		expect(readFileSync(payload, "utf8")).toBe("late holder");
		if (fd === undefined) throw new Error("the pre-rename open-FD seam did not run");
		expect(readFileSync(fd, "utf8")).toBe("late holder");
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}, fixtureDeadlineS(20) * 1000);

test("LSOFLOAD1: owner-released quarantine cannot replace an existing empty destination", () => {
	const { dir, home } = fixture("legacy task owner");
	writeFileSync(join(dir, "payload"), "keep source");
	expect(releaseScratch(dir, home, deps(), { legacyOwner: true, reason: "finished task" })).toMatchObject({ ok: true });
	const destination = join(quarantineDir(home), quarantineEntryFor(basename(dir), new Date(NOW)));
	mkdirSync(destination, { recursive: true });
	const inode = statSync(destination).ino;
	const applied = applyScratch(home, { ...deps(), home, systemTempBases: [], cursorStore: null });
	const held = applied.applied.find(row => row.dir === dir);
	expect(held).toMatchObject({ action: "SKIP", reason: "atomic-quarantine-failed" });
	expect(held?.error).toContain("EEXIST");
	expect(held?.error).toContain(destination);
	expect(readFileSync(join(dir, "payload"), "utf8")).toBe("keep source");
	expect(existsSync(join(dir, ".omp-kit-release"))).toBe(true);
	expect(statSync(destination).ino).toBe(inode);
	expect(readdirSync(destination)).toEqual([]);
});

test.each([
	{ flags: ["--legacy-owner", "--reason", "completed"] },
	{ flags: ["--legacy-owner", "--yes"] },
	{ flags: ["--reason", "completed", "--yes"] },
])("legacy CLI confirmation requires the complete explicit operator request: %j", async ({ flags }) => {
	const f = legacyCliFixture();
	const before = readFileSync(join(f.dir, ".owner"), "utf8");
	const { result } = await f.cli(["release", f.dir, ...flags]);
	expect(result.rc).not.toBe(0);
	expect(existsSync(join(f.dir, ".omp-kit-release"))).toBe(false);
	expect(readFileSync(join(f.dir, ".owner"), "utf8")).toBe(before);
	expect(readFileSync(join(f.dir, "payload"), "utf8")).toBe("preserve original task data");
}, 30_000);

test("legacy CLI refuses a real open descriptor without marking or changing the task", async () => {
	const f = legacyCliFixture();
	const fd = openSync(join(f.dir, "payload"), "r");
	try {
		const { result, output } = await f.cli(["release", f.dir, "--legacy-owner", "--reason", "completed", "--yes"]);
		expect(result.rc).not.toBe(0);
		expect(output.errors[0].message).toContain("release-open-fds-present");
		expect(existsSync(join(f.dir, ".omp-kit-release"))).toBe(false);
		expect(readFileSync(join(f.dir, "payload"), "utf8")).toBe("preserve original task data");
	} finally { closeSync(fd); }
}, 30_000);

test("legacy CLI keeps unknown lsof evidence and foreign roots unmodified", async () => {
	const f = legacyCliFixture();
	const bin = join(f.home, "bin");
	mkdirSync(bin);
	writeFileSync(join(bin, "lsof"), "#!/bin/sh\nprintf 'lsof unavailable\\n' >&2\nexit 1\n", { mode: 0o755 });
	const flags = ["--legacy-owner", "--reason", "completed", "--yes"];
	const unknown = await f.cli(["release", f.dir, ...flags], { PATH: `${bin}:${f.env.PATH ?? ""}` });
	expect(unknown.result.rc).not.toBe(0);
	expect(unknown.output.errors[0].message).toContain("lsof-evidence-unavailable");
	expect(existsSync(join(f.dir, ".omp-kit-release"))).toBe(false);
	const foreign = await f.cli(["release", f.dir, ...flags], { OMP_KIT_SCRATCH_ROOTS: f.home });
	expect(foreign.result.rc).not.toBe(0);
	expect(foreign.output.errors[0].message).toContain("outside-scratch-root");
	expect(readFileSync(join(f.dir, ".owner"), "utf8")).toBe("legacy task owner");
	expect(readFileSync(join(f.dir, "payload"), "utf8")).toBe("preserve original task data");
	expect(existsSync(join(f.dir, ".omp-kit-release"))).toBe(false);
}, 45_000);

test.each(["owner", "directory"])("legacy release rechecks %s identity after its lsof probe, before creating a marker", (changed) => {
	const f = fixture("original legacy task");
	const run: ScratchRunner = (args) => {
		if (args[0] === "lsof") {
			if (changed === "owner") writeFileSync(join(f.dir, ".owner"), "different legacy task");
			else {
				renameSync(f.dir, `${f.dir}.original`);
				mkdirSync(f.dir);
				writeFileSync(join(f.dir, ".owner"), "original legacy task");
			}
		}
		return clearRun(args);
	};
	const released = releaseScratch(f.dir, f.home, deps({ run }), { legacyOwner: true, reason: "completed isolated task" });
	expect(released).toMatchObject({ ok: false, changed: false, reason: "directory-changed-during-release" });
	expect(existsSync(join(f.dir, ".omp-kit-release"))).toBe(false);
	expect(readFileSync(join(f.dir, ".owner"), "utf8")).toBe(changed === "owner" ? "different legacy task" : "original legacy task");
});

test.each(["owner", "directory"])("legacy CLI refuses a %s replacement made by the open-file probe without marking it", async (changed) => {
	const f = legacyCliFixture();
	const bin = join(f.home, "bin");
	mkdirSync(bin);
	const replacement = changed === "owner"
		? 'writeFileSync(join(dir, ".owner"), "replacement task");'
		: 'renameSync(dir, dir + ".original"); mkdirSync(dir); writeFileSync(join(dir, ".owner"), "legacy task owner");';
	writeFileSync(join(bin, "lsof"), `#!${process.execPath}\n`
		+ 'import { writeFileSync, renameSync, mkdirSync } from "node:fs";\n'
		+ 'import { join } from "node:path";\n'
		+ `const dir = ${JSON.stringify(f.dir)};\n${replacement}\nprocess.exit(1);\n`, { mode: 0o755 });
	const { result, output } = await f.cli(["release", f.dir, "--legacy-owner", "--reason", "completed", "--yes"],
		{ PATH: `${bin}:${f.env.PATH ?? ""}` });
	expect(result.rc).not.toBe(0);
	expect(output.errors[0].message).toContain("directory-changed-during-release");
	expect(existsSync(join(f.dir, ".omp-kit-release"))).toBe(false);
	expect(readFileSync(join(f.dir, ".owner"), "utf8")).toBe(changed === "owner" ? "replacement task" : "legacy task owner");
	const original = changed === "owner" ? f.dir : `${f.dir}.original`;
	expect(readFileSync(join(original, "payload"), "utf8")).toBe("preserve original task data");
}, 45_000);

test.each([
	{ code: 1, stdout: "", stderr: "probe unavailable" },
	{ code: 2, stdout: "", stderr: "" },
])("open-file probe failures remain unknown for both directory and snapshot guards: %j", (failed) => {
	const run: ScratchRunner = () => failed;
	expect(lsofClear("/isolated/task", run)).toBeNull();
	expect(takeLsofSnapshot(run)).toBeNull();
});

test("a quiet native no-match exit remains valid empty open-file evidence", () => {
	expect(lsofClear("/isolated/task", clearRun)).toBe(true);
	expect(takeLsofSnapshot(clearRun)).toEqual(new Set<string>());
});

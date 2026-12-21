import { expect, test } from "bun:test";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve, sep } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { applyScratch, defaultLiveness, defaultRunner, parseOwnerFile, reapLogPath } from "../../src/scratch.ts";
import { fixtureDeadlineS, fixtureDiskObservation, runFixtureAsync } from "./fixture-process.ts";

const base = ownedTmp("preflight-ovnfs-test").path;
const kitScripts = new URL("../../scripts/", import.meta.url).pathname;

const MARKER = "OVNFS_SOURCE_MARKER_1ra0d_238";
const REQUIRED_MEMBERS = [
	"50-omp-kit-staged-tempsafe",
	"51-omp-kit-staged-kitlib",
	"54-omp-kit-staged-portable-paths",
	"55-omp-kit-staged-wallclock",
];

function cleanEnv(path: string, extra: Record<string, string> = {}): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env))
		if (value !== undefined) env[key] = value;
	for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"])
		delete env[key];
	env["GIT_CEILING_DIRECTORIES"] = base;
	env["PATH"] = path;
	return { ...env, ...extra };
}

function pathWithoutOvnfs(): string {
	return (process.env["PATH"] ?? "").split(delimiter).filter((part) => {
		if (!part) return false;
		try {
			return !existsSync(join(part, "ovnfs"));
		} catch {
			return true;
		}
	}).join(delimiter);
}

async function git(cwd: string, args: string[], env: Record<string, string>): Promise<void> {
	const result = await runFixtureAsync(["git", ...args], { cwd, env, floor_s: 60, label: "git" });
	if (result.rc !== 0)
		throw new Error("git " + args.join(" ") + " -> " + result.rc + ": " + new TextDecoder().decode(result.stderr));
}

async function initRepo(dir: string, env: Record<string, string>): Promise<void> {
	mkdirSync(dir, { recursive: true });
	await git(dir, ["init", "-q"], env);
	await git(dir, ["-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "--allow-empty", "-m", "root [test]"], env);
}

async function setupPair(name: string): Promise<{ checkout: string; source: string; withOvnfs: Record<string, string>; withoutOvnfs: Record<string, string> }> {
	const root = join(base, name);
	const seedEnv = cleanEnv(process.env["PATH"] ?? "", { GIT_CEILING_DIRECTORIES: base });
	const source = join(root, "source");
	const checkout = join(root, "checkout");
	await initRepo(source, seedEnv);
	await initRepo(checkout, seedEnv);
	const chain = join(source, ".git", "hooks", "hooks.d", "pre-commit");
	mkdirSync(chain, { recursive: true });
	for (const member of REQUIRED_MEMBERS) {
		const body = member === REQUIRED_MEMBERS[0]
			? "#!/bin/sh\nprintf '%s\\n' '" + MARKER + "'\nexit 0\n"
			: "#!/bin/sh\nexit 0\n";
		writeFileSync(join(chain, member), body);
		chmodSync(join(chain, member), 0o755);
	}
	const runner = join(source, ".git", "hooks", "pre-commit");
	writeFileSync(runner, "#!/bin/sh\nexit 0\n");
	chmodSync(runner, 0o755);
	const bin = join(root, "bin");
	mkdirSync(bin, { recursive: true });
	const stub = join(bin, "ovnfs");
	writeFileSync(stub, [
		"#!/bin/sh",
		'if [ -n "${OVNFS_REQUIRE_NAME:-}" ]; then',
		'  [ "$#" -eq 3 ] && [ "$1" = ls ] && [ "$2" = "$OVNFS_REQUIRE_NAME" ] && [ "$3" = --json ] || exit 3',
		"fi",
		'printf \'%s\' "$OVNFS_JSON"',
		"",
	].join("\n"));
	chmodSync(stub, 0o755);
	writeFileSync(join(checkout, "probe.txt"), "probe\n");
	const listing = JSON.stringify({ checkouts: [{ name: name + "-checkout", path: checkout, source }] });
	const disk = fixtureDiskObservation(root);
	const withOvnfs = cleanEnv(bin + delimiter + (process.env["PATH"] ?? ""), { ...disk, OVNFS_JSON: listing });
	const withoutOvnfs = cleanEnv(pathWithoutOvnfs(), disk);
	return { checkout, source, withOvnfs, withoutOvnfs };
}

async function runPreflight(checkout: string, env: Record<string, string>, args = ["--files", "probe.txt"]): Promise<{ rc: number; text: string }> {
	const result = await runFixtureAsync(
		["python3", "-B", join(kitScripts, "commit-preflight.py"), ...args],
		{ cwd: checkout, env, floor_s: 60, label: "commit-preflight" },
	);
	const decode = new TextDecoder();
	return { rc: result.rc, text: decode.decode(result.stdout) + decode.decode(result.stderr) };
}

test("preflight ovnfs fallback uses the source hooks chain", { timeout: fixtureDeadlineS(90) * 1000 }, async () => {
	const { checkout, withOvnfs } = await setupPair("fallback");
	const { rc, text } = await runPreflight(checkout, withOvnfs);
	expect(text).toContain("installed-gate: using source hooks ");
	expect(text).toContain(MARKER);
	expect(text).not.toContain("no installed hook chain");
	expect(rc).toBe(0);
});

test("preflight without ovnfs keeps the exact no-chain UNKNOWN", { timeout: fixtureDeadlineS(90) * 1000 }, async () => {
	const { checkout, withoutOvnfs } = await setupPair("negative");
	const { rc, text } = await runPreflight(checkout, withoutOvnfs);
	expect(text).toContain("UNKNOWN installed-gate: no installed hook chain");
	expect(text).not.toContain(MARKER);
	expect(rc).toBe(0);
});

test("PREFLIGHTNFS1: export tests use registered source scratch and refuse missing checkout provenance", { timeout: fixtureDeadlineS(90) * 1000 }, async () => {
	const name = "local-export";
	const { checkout, source, withOvnfs, withoutOvnfs } = await setupPair(name);
	const testPath = "tests/cli/placement.test.py";
	mkdirSync(join(checkout, "tests/cli"), { recursive: true });
	// Assert the actual child cwd in the host test. Its staged Python must not
	// inject the runner's temporary path as an executable source literal.
	const specimen = [
		"import os",
		"from pathlib import Path",
		"assert Path(os.environ['TMPDIR']).resolve().is_relative_to(Path.cwd()), 'TMPDIR escaped the export'",
		"print('PREFLIGHT_EXPORT_CWD ' + str(Path.cwd().resolve()))",
		"",
	].join("\n");
	const args = ["--files", testPath, "--tests", testPath];
	writeFileSync(join(checkout, testPath), specimen);
	const local = await runPreflight(checkout, withoutOvnfs, args);
	expect(local.rc, local.text).toBe(0);
	expect(local.text).toContain(`PASS export-test:${testPath}`);
	expect(local.text).toContain(`PREFLIGHT_EXPORT_CWD ${join(realpathSync(checkout), "var", "agent-tmp")}${sep}`);
	const exportScratch = (repo: string) => join(realpathSync(repo), "var", "agent-tmp");
	expect(readdirSync(exportScratch(checkout))).toEqual([]);
	await git(checkout, ["config", "--local", "ovnfs.checkout", `${name}-checkout`], withOvnfs);
	// The injected mount metadata serves a named checkout even when a fleet-wide
	// listing is unavailable. Reproduce that failure without a machine's ovnfs.
	const byName = { ...withOvnfs, OVNFS_REQUIRE_NAME: `${name}-checkout` };
	const resolved = await runPreflight(checkout, byName, args);
	expect(resolved.rc, resolved.text).toBe(0);
	expect(resolved.text).toContain(`PASS export-test:${testPath}`);
	expect(resolved.text).toContain(`PREFLIGHT_EXPORT_CWD ${join(realpathSync(source), "var", "agent-tmp")}${sep}`);
	expect(readdirSync(exportScratch(source))).toEqual([]);
	writeFileSync(join(checkout, testPath), specimen + "raise SystemExit(7)\n");
	const failed = await runPreflight(checkout, byName, args);
	expect(failed.rc, failed.text).toBe(1);
	expect(failed.text).toContain(`PREFLIGHT_EXPORT_CWD ${exportScratch(source)}${sep}`);
	expect(failed.text).toContain(`REFUSED EXPORT_TEST_FAILED ${testPath}`);
	expect(readdirSync(exportScratch(source))).toEqual([]);
	const refuses = async (env: Record<string, string>) => {
		const unresolved = await runPreflight(checkout, env, args);
		expect(unresolved.rc, unresolved.text).toBe(1);
		expect(unresolved.text).toContain("UNJUDGED export-tests: cannot prove the registered ovnfs source");
		expect(unresolved.text).not.toContain(`== export-test:${testPath}`);
		expect(unresolved.text).toContain("0 export test file(s) run");
	};
	await refuses({ ...byName, OVNFS_JSON: '{"checkouts":[]}' });
	await refuses({ ...byName, OVNFS_JSON: JSON.stringify({ checkouts: [{ name: `${name}-checkout`, path: ".", source }] }) });
	await git(checkout, ["config", "--local", "--replace-all", "ovnfs.checkout", `${name}-checkout `], withOvnfs);
	await refuses(withOvnfs);
	await git(checkout, ["config", "--local", "--replace-all", "ovnfs.checkout", `${name}-checkout`], withOvnfs);
	await git(checkout, ["config", "--local", "--add", "ovnfs.checkout", `${name}-checkout`], withOvnfs);
	await refuses(withOvnfs);
});

const exportScript = process.env.PREFLIGHT_EXPORT_SCRIPT
	? resolve(process.env.PREFLIGHT_EXPORT_SCRIPT)
	: join(kitScripts, "commit-preflight.py");
const ownerProbePath = "tests/cli/export-owner.test.py";
const ownerProbeArgs = ["--files", ownerProbePath, "--tests", ownerProbePath];

async function ownerFixture(name: string) {
	const { checkout, source, withOvnfs, withoutOvnfs } = await setupPair(name);
	await git(checkout, ["config", "--local", "ovnfs.checkout", `${name}-checkout`], withOvnfs);
	mkdirSync(join(checkout, "tests", "cli"), { recursive: true });
	writeFileSync(join(checkout, ownerProbePath), [
		"import os",
		"from pathlib import Path",
		"assert Path(os.environ['TMPDIR']).resolve().is_relative_to(Path.cwd())",
		"",
	].join("\n"));
	return { checkout, source: realpathSync(source), withOvnfs, withoutOvnfs };
}

// Observe the real allocation after its export tests run, just before the
// producer's context manager cleans it up. _exit models process death without
// running cleanup, after all subprocesses have already exited.
const observeExport = [
	"import json, os, runpy, sys",
	"from pathlib import Path",
	"script, mode = sys.argv[1:3]",
	"sys.argv = [script, *sys.argv[3:]]",
	"sys.path.insert(0, str(Path(script).parent))",
	"scope = runpy.run_path(script)",
	"run_export_tests = scope['run_export_tests']",
	"def observe(*args, **kwargs):",
	"    rc = run_export_tests(*args, **kwargs)",
	"    if rc == 0:",
	"        scratch = args[2]",
	"        with (scratch / '.owner').open(encoding='utf-8') as marker:",
	"            owner = marker.read(4096)",
	"        print('EXPORTOWNER ' + json.dumps([str(scratch), os.getpid(), owner]), flush=True)",
	"        if mode == 'abandon':",
	"            os._exit(73)",
	"    return rc",
	"scope['main'].__globals__['run_export_tests'] = observe",
	"sys.exit(scope['main']())",
].join("\n");

async function observeOwner(checkout: string, env: Record<string, string>, mode: "observe" | "abandon") {
	const result = await runFixtureAsync(
		["python3", "-B", "-c", observeExport, exportScript, mode, ...ownerProbeArgs],
		{ cwd: checkout, env, floor_s: 60, label: "preflight-export-owner" },
	);
	const text = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
	expect(result.rc, text).toBe(mode === "abandon" ? 73 : 0);
	expect(text).toContain(`PASS export-test:${ownerProbePath}`);
	const line = text.split("\n").find(row => row.startsWith("EXPORTOWNER "));
	if (line === undefined) throw new Error(text);
	const [dir, pid, owner] = JSON.parse(line.slice("EXPORTOWNER ".length)) as [string, number, string];
	return { dir, pid, owner: parseOwnerFile(owner) };
}

test("EXPORTOWNER1 producer", { timeout: fixtureDeadlineS(90) * 1000 }, async () => {
	const { checkout, source, withOvnfs, withoutOvnfs } = await ownerFixture("export-owner-producer");
	const { dir, pid, owner } = await observeOwner(checkout, withOvnfs, "observe");
	expect(dirname(dir)).toBe(join(source, "var", "agent-tmp"));
	expect(owner?.pid).toBe(pid);
	expect(owner?.repo).toBe(source);
	expect(existsSync(dir)).toBe(false);

	const unresolved = await runPreflight(checkout, withoutOvnfs, ownerProbeArgs);
	expect(unresolved.rc, unresolved.text).toBe(1);
	expect(unresolved.text).toContain("UNJUDGED export-tests: cannot prove the registered ovnfs source");
	expect(unresolved.text).toContain("0 export test file(s) run");
	expect(readdirSync(join(source, "var", "agent-tmp"))).toEqual([]);
});

test("EXPORTOWNER1 reaper", { timeout: fixtureDeadlineS(180) * 1000 }, async () => {
	const { checkout, source, withOvnfs } = await ownerFixture("export-owner-reaper");
	const scratch = join(source, "var", "agent-tmp");
	const dead = await observeOwner(checkout, withOvnfs, "abandon");
	const held = await observeOwner(checkout, withOvnfs, "abandon");
	for (const dir of [dead.dir, held.dir]) {
		expect(dirname(dir)).toBe(scratch);
		expect(existsSync(join(dir, ".owner"))).toBe(true);
	}
	const previousCwd = process.cwd();
	const live = (() => {
		process.chdir(source);
		try { return ownedTmp("live-owner", { root: scratch, autoCleanup: false }); }
		finally { process.chdir(previousCwd); }
	})();
	const nameOnly = join(scratch, `commit-preflight-export.${dead.pid}.noownr`);
	mkdirSync(nameOnly, { mode: 0o700 });
	const payload = join(held.dir, "open-control");
	writeFileSync(payload, "still open\n");
	const fd = openSync(payload, "r");

	const home = join(dirname(source), "home");
	mkdirSync(home);
	const fixtureEnv = {
		OMP_KIT_SCRATCH_ROOTS: scratch,
		XDG_CONFIG_HOME: join(home, "config"),
		XDG_STATE_HOME: join(home, "state"),
		TMPDIR: home,
	};
	const saved = Object.fromEntries(Object.keys(fixtureEnv).map(key => [key, process.env[key]]));
	try {
		Object.assign(process.env, fixtureEnv);
		const applied = applyScratch(home, {
			home,
			systemTempBases: [],
			liveness: defaultLiveness(),
			// Use the real open-file probe but never enumerate harness orphans or file gaps.
			run: (argv, options) => argv[0] === "lsof" ? defaultRunner(argv, options) : { code: 1, stdout: "", stderr: "" },
		});
		expect(applied.applied).toContainEqual(expect.objectContaining({ dir: dead.dir, action: "REAP", reason: "owner-dead-no-open-fds-applied" }));
		expect(applied.sessions).toContainEqual(expect.objectContaining({ dir: live.path, action: "LIVE" }));
		expect(applied.sessions).toContainEqual(expect.objectContaining({ dir: held.dir, action: "LIVE", reason: "owner-dead-but-open-fds-present" }));
		expect(existsSync(dead.dir)).toBe(false);
		expect(readFileSync(join(live.path, ".owner"), "utf8")).toContain(`pid=${process.pid}\n`);
		expect(readFileSync(payload, "utf8")).toBe("still open\n");
		expect(readdirSync(nameOnly)).toEqual([]);
		const receipts = readFileSync(reapLogPath(home), "utf8").trim().split("\n").map(line => JSON.parse(line));
		expect(receipts.filter(row => row.event === "reap").map(row => row.dir)).toEqual([dead.dir]);
	} finally {
		closeSync(fd);
		for (const [key, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
});

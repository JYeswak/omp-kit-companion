import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, fixtureDiskObservation, preflightPathWithoutRch, runFixtureAsync } from "./fixture-process.ts";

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

// --tests is remote-only: hermetic refusal tests strip any rch from PATH so no
// remote worker can be reached, while the ovnfs stub stays on PATH.
function withoutRch(env: Record<string, string>): Record<string, string> {
	return { ...env, PATH: preflightPathWithoutRch(base, env.PATH) };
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

test("PREFLIGHTNFS1: export tests refuse remote-unavailable with no local run and refuse missing checkout provenance", { timeout: fixtureDeadlineS(90) * 1000 }, async () => {
	const name = "local-export";
	const { checkout, source, withOvnfs, withoutOvnfs } = await setupPair(name);
	const testPath = "tests/cli/placement.test.py";
	mkdirSync(join(checkout, "tests/cli"), { recursive: true });
	// --tests never executes on the Studio: the specimen must never run.
	const specimen = [
		"raise SystemExit('this fixture must never execute on the Studio')",
		"",
	].join("\n");
	const args = ["--files", testPath, "--tests", testPath];
	writeFileSync(join(checkout, testPath), specimen);
	const exportScratch = (repo: string) => join(realpathSync(repo), "var", "agent-tmp");
	const refusedRemote = async (env: Record<string, string>, label: string) => {
		const run = await runPreflight(checkout, withoutRch(env), args);
		expect(run.rc, label + run.text).toBe(1);
		expect(run.text).toContain("REFUSED EXPORT_REMOTE_UNAVAILABLE");
		expect(run.text).not.toContain(`PASS export-test:${testPath}`);
		expect(run.text).not.toContain("== export-test:");
		return run;
	};
	await refusedRemote(withoutOvnfs, "no-ovnfs refusal: ");
	expect(readdirSync(exportScratch(checkout))).toEqual([]);
	await git(checkout, ["config", "--local", "ovnfs.checkout", `${name}-checkout`], withOvnfs);
	// The injected mount metadata serves a named checkout even when a fleet-wide
	// listing is unavailable. Reproduce that failure without a machine's ovnfs.
	const byName = { ...withOvnfs, OVNFS_REQUIRE_NAME: `${name}-checkout` };
	await refusedRemote(byName, "resolved-source refusal: ");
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

// The Studio-local export runner is gone: --tests dispatches remote-only, so no local
// export is ever allocated and there is no .owner file to observe. Provenance-resolved
// runs refuse remote-unavailable and leave the source scratch empty.
test("EXPORTOWNER1 producer", { timeout: fixtureDeadlineS(90) * 1000 }, async () => {
	const { checkout, source, withOvnfs, withoutOvnfs } = await ownerFixture("export-owner-producer");

	// The fixture supplies its own admitted case reading, so a below-floor host still reaches remote dispatch.
	const resolved = await runPreflight(checkout, withoutRch(withOvnfs), ownerProbeArgs);
	expect(resolved.rc, resolved.text).toBe(1);
	expect(resolved.text).toContain("REFUSED EXPORT_REMOTE_UNAVAILABLE");
	expect(resolved.text).not.toContain(`PASS export-test:${ownerProbePath}`);
	expect(resolved.text).not.toContain("== export-test:");
	expect(readdirSync(join(source, "var", "agent-tmp"))).toEqual([]);

	// A low case reading still refuses at admission before any export is created.
	const low = await runPreflight(checkout, withoutRch({ ...withOvnfs, OMP_KIT_TEST_DISK_FREE_BYTES: "1024" }), ownerProbeArgs);
	expect(low.rc, low.text).toBe(1);
	expect(low.text).toContain("DISK_ADMISSION_REFUSED");
	expect(low.text).not.toContain("REFUSED EXPORT_REMOTE_UNAVAILABLE");
	expect(low.text).not.toContain(`PASS export-test:${ownerProbePath}`);
	expect(readdirSync(join(source, "var", "agent-tmp"))).toEqual([]);

	const unresolved = await runPreflight(checkout, withoutOvnfs, ownerProbeArgs);
	expect(unresolved.rc, unresolved.text).toBe(1);
	expect(unresolved.text).toContain("UNJUDGED export-tests: cannot prove the registered ovnfs source");
	expect(unresolved.text).toContain("0 export test file(s) run");
	expect(readdirSync(join(source, "var", "agent-tmp"))).toEqual([]);
});

test("EXPORTOWNER1 reaper", { timeout: fixtureDeadlineS(180) * 1000 }, async () => {
	// No local export is ever allocated by --tests, so there is nothing for the
	// reaper to collect from a refused run: the source scratch stays empty.
	// Reaper live/dead-owner classification is covered by the scratch unit tests.
	const { checkout, source, withOvnfs } = await ownerFixture("export-owner-reaper");
	const scratch = join(source, "var", "agent-tmp");
	const refused = await runPreflight(checkout, withoutRch(withOvnfs), ownerProbeArgs);
	expect(refused.rc, refused.text).toBe(1);
	expect(refused.text).toContain("REFUSED EXPORT_REMOTE_UNAVAILABLE");
	expect(readdirSync(scratch)).toEqual([]);
});

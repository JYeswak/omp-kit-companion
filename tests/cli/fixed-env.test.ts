import { afterAll, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";

const kit = resolve(import.meta.dir, "../..");
const scratch = ownedTmp("fixed-env", { bead: "ompkit-1ra0d.31" });
afterAll(() => scratch.cleanup());
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const poison = join(scratch.path, "poison");
mkdirSync(poison);
for (const tool of ["python3", "bun", "git", "tsc"]) {
	writeFileSync(join(poison, tool), "#!/bin/sh\necho CALLER_TOOL_WAS_USED >&2\nexit 97\n");
	chmodSync(join(poison, tool), 0o755);
}
const foreignOmp = join(poison, "omp");
writeFileSync(foreignOmp, "#!/bin/sh\nexit 97\n");
chmodSync(foreignOmp, 0o755);
const foreignIdentity = { OMP_PATH: foreignOmp, OMP_BIN: foreignOmp, OMP: foreignOmp, OMP_SRC: poison };
const hostileParent = {
	...foreignIdentity, OMP_PROFILE: "muse", PI_PROFILE: "muse",
	PI_CODING_AGENT_DIR: poison, PI_SESSION_FILE: join(poison, "session"),
	PI_SESSION_ID: "foreign-session", PI_TOOL_CALL_ID: "foreign-call",
	GIT_DIR: poison, GIT_WORK_TREE: poison, BEADS_DB: join(poison, "beads.db"),
	FIXED_ENV_RANDOM_CALLER_VALUE: "must-not-reach-qualification",
};
const env = (path: string, agent = "caller-a") => ({
	HOME: process.env.HOME, PATH: path, LANG: "caller-locale", LC_ALL: "C", AGENT_NAME: agent,
	TMPDIR: process.env.TMPDIR!, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
	GIT_DIR: undefined, GIT_INDEX_FILE: undefined, GIT_WORK_TREE: undefined,
});
function command(argv: string[], environment = env(process.env.PATH!)) {
	const r = runFixture(argv, { cwd: kit, env: environment, floor_s: 60 });
	expect({ rc: r.rc, err: text(r.stderr), out: text(r.stdout) }).toMatchObject({ rc: 0 });
	return text(r.stdout).trim();
}
// fresh-gate refuses caller Git/tracker authority outright (HERMETIC1, tested there); every other hostile
// variable must leave each gate's constructed suite environment unchanged.
const { GIT_DIR: _gd, GIT_WORK_TREE: _gw, BEADS_DB: _bd, ...gateHostile } = hostileParent;
function probe(script: string, path: string, agent?: string, hostile = false) {
	return JSON.parse(command([script.endsWith("release-local.sh") ? "/bin/bash" : "/bin/sh",
		join(kit, "scripts", script), "--check-env"], { ...env(path, agent), ...(hostile ? gateHostile : {}) }));
}

test("release, post-push and suite gates ignore reordered/extended caller PATH and identity", () => {
	const paths = [`${poison}:/usr/bin:/bin`, `/bin:/usr/bin:${poison}`];
	const control = probe("full-suite-verdict.sh", process.env.PATH!);
	for (const script of ["release-local.sh", "release-verdict.sh", "full-suite-verdict.sh", "fresh-gate.sh"]) {
		for (const path of paths) {
			const observed = probe(script, path, "another-agent", true);
			expect(observed).toEqual(control);
			expect(observed.environment.PATH.split(":" )).not.toContain(poison);
			expect(observed.environment.LANG).toBe("C");
		}
	}
}, fixtureDeadlineS(60) * 1000); // eight gate probes, each a python constructor run

test("RELCOPYENV1: the copied runner uses the source environment without a scratch-root diagnostic", () => {
	const path = `${poison}:/usr/bin:/bin`;
	const control = probe("full-suite-verdict.sh", path);
	const result = runFixture(["/bin/bash", join(kit, "scripts/release-local.sh"), "--check-env"], {
		cwd: kit, env: { ...env(path), TMPDIR: scratch.path }, floor_s: 60,
	});
	const diagnostic = text(result.stderr);
	expect(result.rc, diagnostic).toBe(0);
	expect(diagnostic).not.toContain("fixed-env.sh");
	expect(JSON.parse(text(result.stdout))).toEqual(control);
	expect(readFileSync(join(scratch.path, "release-local-copy/release-local.sh")).length).toBeGreaterThan(0);
}, fixtureDeadlineS(30) * 1_000);

test("shell and Python qualification construct the same environment despite arbitrary caller inputs", () => {
	const resolver = `import { resolveOmpIdentity } from ${JSON.stringify(join(kit, "src/paths.ts"))}; console.log(JSON.stringify(resolveOmpIdentity()));`;
	const shell = ["/bin/sh", "-c", '. "$1"; fixed_env_exec "$2" bun -e "$3"', "fixture",
		join(kit, "scripts/fixed-env.sh"), join(kit, "scripts"), resolver];
	const python = ["/usr/bin/python3", "-c",
		"import os,runpy,sys; runpy.run_path(sys.argv[1])['pin_runtime'](); os.execvp('bun', ['bun', '-e', sys.argv[2]])",
		join(kit, "scripts/suite-metrics.py"), resolver];
	const control = command(python);
	// Compare the complete environment without exposing any admitted gate credential on failure.
	const snapshot = "import os,json,hashlib; print(hashlib.sha256(json.dumps(dict(os.environ), sort_keys=True).encode()).hexdigest())";
	const snapshotArgv = ["/usr/bin/python3", "-c",
		"import os,runpy,sys; runpy.run_path(sys.argv[1])['pin_runtime'](); exec(sys.argv[2])",
		join(kit, "scripts/suite-metrics.py"), snapshot];
	expect(command(snapshotArgv, { ...env(process.env.PATH!), ...hostileParent })).toBe(command(snapshotArgv));
	for (const argv of [shell, python]) {
		expect(command(argv, { ...env(process.env.PATH!), ...hostileParent })).toBe(control);
	}
}, fixtureDeadlineS(30) * 1000);

test("a real stored suite PASS is reused across caller shells and retains the judged PATH", async () => {
	const repo = join(scratch.path, "repo");
	const cache = join(scratch.path, "cache");
	mkdirSync(join(repo, "scripts"), { recursive: true });
	mkdirSync(join(repo, "tests/cli"), { recursive: true });
	const closure = command(["/usr/bin/python3", join(kit, "scripts/suite-metrics.py"), "judging-files"]).split("\n");
	for (const path of [...closure, "scripts/gate-ci-only.tsv", "scripts/release-verdict.sh",
		"scripts/kitlib_io.py", "scripts/kitlib_jsonl.py"]) {
		mkdirSync(dirname(join(repo, path)), { recursive: true });
		copyFileSync(join(kit, path), join(repo, path));
	}
	mkdirSync(join(repo, "src", "kitlib"), { recursive: true });
	// omp-source-cache.ts reads the npm registry through kitlib run (OMPSRCLAG1); run.ts embeds pysafe-source.ts.
	for (const file of ["paths.ts", "omp-source-cache.ts", "kitlib/run.ts", "kitlib/pysafe-source.ts"]) copyFileSync(join(kit, "src", file), join(repo, "src", file));
	// This inner fixture tests main-role cache identity, not worker placement. Use the
	// main role's declared local-required slots so it never needs a nested Linux shard.
	const identityPath = "tests/cli/operator-snapshot.test.ts";
	const identitySuite = join(repo, identityPath);
	// The inner suite resolves OMP in the constructed suite environment (which names the operator's OMP source
	// cache), so the expected identity is computed in exactly that environment, not the test runner's.
	const expectedIdentity = JSON.parse(command(["/usr/bin/python3", "-c",
		"import os,runpy,sys; e=runpy.run_path(sys.argv[1])['suite_environment'](); os.execvpe('bun', ['bun', '-e', sys.argv[2]], e)",
		join(kit, "scripts/suite-metrics.py"),
		`import { resolveOmpIdentity } from ${JSON.stringify(join(kit, "src/paths.ts"))}; console.log(JSON.stringify(resolveOmpIdentity()));`]));
	const identityControl = `import { expect, test } from "bun:test";\nimport { resolveOmpIdentity } from "../../src/paths.ts";\ntest("qualification resolves the pinned OMP identity without caller state", () => { expect(resolveOmpIdentity()).toEqual(${JSON.stringify(expectedIdentity)}); for (const name of ${JSON.stringify(Object.keys(hostileParent))}) expect(process.env[name]).toBeUndefined(); });\n`;
	writeFileSync(identitySuite, identityControl);
	writeFileSync(join(repo, "tests/cli/br-create-guard-lockfd.test.sh"), "#!/bin/sh\nprintf 'ACTUAL_SUITE_RAN\\n'\n");
	const git = (...args: string[]) => command(["git", "-C", repo, ...args]);
	git("init", "-q", "--template=", "-b", "main");
	git("config", "user.name", "fixture");
	git("config", "user.email", "fixture@example.invalid");
	git("add", "--", "scripts", "src", "tests", ".github");
	git("commit", "-qm", "[test] fixture");
	// This fixture must not inherit the caller's live quarantine rows. Its private
	// source boundary carries the empty list the store resolves beside its own path.
	writeFileSync(join(repo, "tests/flake-quarantine.json"), "[]\n");
	const argv = ["/bin/sh", join(repo, "scripts/full-suite-verdict.sh"), "--repo", repo,
		"--commit", "HEAD", "--judge-role", "main", "--cache-dir", cache];
	const firstRun = await runFixtureAsync(argv, { cwd: kit, env: env(`${poison}:/usr/bin:/bin`), floor_s: 30 });
	expect({ rc: firstRun.rc, out: text(firstRun.stdout), err: text(firstRun.stderr) }).toMatchObject({ rc: 0 });
	const first = text(firstRun.stdout);
	expect(first).toContain("VERDICT PASS");
	const records = readdirSync(cache).filter(name => name.endsWith(".json"));
	expect(records).toHaveLength(1);
	const record = JSON.parse(readFileSync(join(cache, records[0]!), "utf8"));
	expect(readFileSync(join(cache, records[0]!.slice(0, -5) + ".log"), "utf8")).toContain("ACTUAL_SUITE_RAN");
	const release = probe("release-local.sh", `/bin:/usr/bin:${poison}`);
	expect(record.runtime).toBe(release.runtime);
	expect(record.environment).toEqual(release.environment);
	const secondRun = await runFixtureAsync(argv, { cwd: kit,
		env: { ...env(`/bin:/usr/bin:${poison}`, "caller-b"), ...hostileParent }, floor_s: 30 });
	expect({ rc: secondRun.rc, out: text(secondRun.stdout), err: text(secondRun.stderr) }).toMatchObject({ rc: 0 });
	const second = text(secondRun.stdout);
	expect(second).toContain("VERDICT REUSED PASS");
	expect(second).not.toContain("ACTUAL_SUITE_RAN");
	// A cold verdict must also pass: reuse alone would hide poisoned suite execution.
	const foreignRun = await runFixtureAsync([...argv.slice(0, -1), join(scratch.path, "foreign-cache")], {
		cwd: kit, env: { ...env(`${poison}:/usr/bin:/bin`), ...hostileParent }, floor_s: 30,
	});
	expect({ rc: foreignRun.rc, out: text(foreignRun.stdout), err: text(foreignRun.stderr) }).toMatchObject({ rc: 0 });
	expect(text(foreignRun.stdout)).toContain("VERDICT PASS");
	const foreignRecordName = readdirSync(join(scratch.path, "foreign-cache")).find(name => name.endsWith(".json"))!;
	const foreignRecord = JSON.parse(readFileSync(join(scratch.path, "foreign-cache", foreignRecordName), "utf8"));
	expect(foreignRecord.runtime).toBe(record.runtime);
	expect(foreignRecord.environment).toEqual(record.environment);
	const postPush = await runFixtureAsync(["/bin/sh", join(repo, "scripts/release-verdict.sh"),
		"--commit", "HEAD", "--no-fetch"], { cwd: repo,
		env: { ...env(`${poison}:/usr/bin:/bin`), FULL_SUITE_VERDICT_CACHE_DIR: cache }, floor_s: 30 });
	expect({ rc: postPush.rc, out: text(postPush.stdout), err: text(postPush.stderr) }).toMatchObject({ rc: 0 });
	expect(text(postPush.stdout)).toContain("reusing exact-tree main PASS");
	// Changing a real admitted input must still refuse reuse, not normalize a mismatch into PASS.
	const tree = git("rev-parse", "HEAD^{tree}");
	const lookup = ["/usr/bin/python3", join(kit, "scripts/full-suite-verdict-store.py"), "require-pass",
		"--repo", repo, "--tree", tree, "--role", "main", "--judge-root", kit, "--suite-root", repo, "--cache-dir", cache];
	expect(command(lookup, env(`${poison}:/usr/bin:/bin`))).toBe("PASS");
	const changed = runFixture(lookup, { cwd: kit, env: { ...env(process.env.PATH!), FULL_SUITE_RUNTIME_ID: "planted-change" }, floor_s: 60 });
	expect(changed.rc).toBe(1);
	expect(text(changed.stdout)).toContain("RUNTIME_MISMATCH");
	// Candidate-owned overrides are defects, not caller contamination to discard.
	writeFileSync(identitySuite, `process.env.OMP_PATH = ${JSON.stringify(foreignOmp)};\n${identityControl}`);
	git("add", "--", identityPath);
	git("commit", "-qm", "[test] candidate mixed OMP identity");
	// Planted: a quarantine row lacking evidence must still refuse the FAIL.
	writeFileSync(join(repo, "tests/flake-quarantine.json"),
		JSON.stringify([{ path: "tests/cli/operator-snapshot.test.ts", bead: "ompkit-5ijlp" }]));
	const broken = await runFixtureAsync(argv, { cwd: kit, env: env(process.env.PATH!), floor_s: 30 });
	expect(broken.rc).toBe(1);
	expect(text(broken.stdout) + text(broken.stderr)).toContain("VERDICT FAIL");
	expect(text(broken.stdout) + text(broken.stderr)).toContain("QUARANTINE_REFUSED");
	const brokenLogs = readdirSync(cache).filter(name => name.endsWith(".log"))
		.map(name => readFileSync(join(cache, name), "utf8")).join("\n");
	expect(brokenLogs).toContain("OMP_PATH conflicts with the PATH-selected OMP launcher");
	// The fixture runs five bounded verdict invocations, a separate identity
	// lookup, and Git setup. The outer watchdog must not preempt those checks.
}, fixtureDeadlineS(240) * 1000);

// FIXEDENVBUN1 (ompkit-eeh5y4): the fixed list's only bun entry is ${HOME}/.bun/bin, so a gate started under another
// HOME (a fixture, a service account, a container) found no bun and refused RED without judging a suite - the two land
// cases of release-suite-lease on ci-long's core-4, where bun exists only under the installer's HOME. Planted: the
// policy below carries the hosted layout (no /usr/bin, no /opt/homebrew, bun reachable only under an installer HOME),
// so only the interpreter the kit named can supply one. The same policy without it is the negative.
test("FIXEDENVBUN1: an isolated HOME keeps the interpreter the kit named, and nothing else", () => {
	const hosted = join(scratch.path, "hosted-policy");
	mkdirSync(hosted, { recursive: true });
	const policy = readFileSync(join(kit, "scripts/fixed-env.sh"), "utf8");
	// The hosted runner's toolchain: setup-bun installs into the installer's HOME, and the image ships no bun.
	const layout = policy.replace(/^PATH=.*$/m, `PATH="${join(scratch.path, "absent-tools")}:${"${HOME}"}/.bun/bin"`);
	expect(layout).not.toBe(policy);
	const hostedPolicy = join(hosted, "fixed-env.sh");
	writeFileSync(hostedPolicy, layout, { mode: 0o755 });
	const home = join(scratch.path, "isolated-home");
	mkdirSync(home, { recursive: true, mode: 0o700 });
	const probe = (extra: Record<string, string> = {}) => {
		const result = runFixture(["/bin/sh", "-c",
			'. "$1"; b=$(command -v bun || true); printf "bun=%s\\npinned=%s\\n" "${b:-none}" "${OMP_KIT_FIXED_BUN:-none}"',
			"fixture", hostedPolicy], {
			cwd: kit, env: { HOME: home, PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C", TMPDIR: scratch.path, ...extra }, floor_s: 30,
		});
		expect({ rc: result.rc, err: text(result.stderr) }).toMatchObject({ rc: 0 });
		const lines = text(result.stdout).trim().split("\n");
		return { bun: lines[0]!.slice("bun=".length), pinned: lines[1]!.slice("pinned=".length) };
	};
	// Named by the kit: the gate finds it and says which file it took.
	expect(probe({ OMP_KIT_BUN: process.execPath })).toEqual({ bun: process.execPath, pinned: process.execPath });
	// Planted negative: the same policy and HOME with no named interpreter, which is every gate that refused on the
	// hosted runner. Nothing else supplies bun, so the judge's named RED is the only honest outcome.
	expect(probe()).toEqual({ bun: "none", pinned: "none" });
	// Fail closed on a name that is not an executable: a stale path never becomes the tool order.
	expect(probe({ OMP_KIT_BUN: join(scratch.path, "no-such-bun") })).toEqual({ bun: "none", pinned: "none" });
}, fixtureDeadlineS(60) * 1_000);

// FIXEDENVROLE1 (ompkit-eeh5y4): the pinned test role is account provisioning under $HOME, so a gate started under
// another HOME sees no role and the Darwin role gate compares the host's tools with the tree's pins, refusing
// RELEASE_ROLE_DRIFT before any test (node 26.13.0 pinned, 26.15.0 observed on ci-long's core-4). Planted: the hosted
// layout carries no node, so only the role the kit names can supply one - the same layout without it is the negative.
test("FIXEDENVROLE1: an isolated HOME keeps the test role the kit named, and nothing else", () => {
	const hosted = join(scratch.path, "hosted-role-policy");
	mkdirSync(hosted, { recursive: true });
	const policy = readFileSync(join(kit, "scripts/fixed-env.sh"), "utf8");
	const layout = policy.replace(/^PATH=.*$/m, `PATH="${join(scratch.path, "no-tools")}:${"${HOME}"}/.bun/bin"`);
	expect(layout).not.toBe(policy);
	const hostedPolicy = join(hosted, "fixed-env.sh");
	writeFileSync(hostedPolicy, layout, { mode: 0o755 });
	const home = join(scratch.path, "role-home");
	mkdirSync(home, { recursive: true, mode: 0o700 });
	const role = join(scratch.path, "role-bin");
	mkdirSync(role, { recursive: true });
	writeFileSync(join(role, "node"), "#!/bin/sh\necho v26.13.0\n", { mode: 0o755 });
	const node = (extra: Record<string, string> = {}) => {
		const result = runFixture(["/bin/sh", "-c",
			'. "$1"; n=$(command -v node || true); printf "%s\\n" "${n:-none}"', "fixture", hostedPolicy], {
			cwd: kit, env: { HOME: home, PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C", TMPDIR: scratch.path, ...extra }, floor_s: 30,
		});
		expect({ rc: result.rc, err: text(result.stderr) }).toMatchObject({ rc: 0 });
		return text(result.stdout).trim();
	};
	// Named by the kit: the role's own node, which is the binary the role gate compares against the tree's pins.
	expect(node({ OMP_KIT_TEST_ROLE: role })).toBe(join(role, "node"));
	// Planted negative: the same hosted layout without the name, which is the isolated-HOME refusal on hosted macOS.
	expect(node()).toBe("none");
	// A name that is not a directory is never adopted.
	expect(node({ OMP_KIT_TEST_ROLE: join(scratch.path, "no-such-role") })).toBe("none");
}, fixtureDeadlineS(60) * 1_000);

// FIXEDENVROLE1b (ompkit-eeh5y4): pins and observation must come from the same PATH. A healthy role reached through
// OMP_KIT_TEST_ROLE lives outside $HOME, so the role program's own `ready` must come from the role the policy selected;
// derived from $HOME it named a foreign path, the native shellcheck branch was skipped for `docker image inspect`, and
// a healthy macOS role refused RELEASE_ROLE_DRIFT. Planted: every pinned tool answers its pin from a role $HOME does
// not own, so the only refusal this case can report is the derived-path one.
test("FIXEDENVROLE1b: a healthy role outside $HOME is not refused", () => {
	// The tree's own pin table; a wrong shape makes the probes below mismatch, never a silent read.
	const roleFile = JSON.parse(readFileSync(join(kit, "scripts/test-role.json"), "utf8")) as { tools: Record<string, { version: string }> };
	const pins = roleFile.tools;
	const role = join(scratch.path, "healthy-role/active/bin");
	mkdirSync(role, { recursive: true });
	const spoke: Record<string, string> = {
		node: `v${pins.node!.version}`, npm: pins.npm!.version, bun: pins.bun!.version, tsc: `Version ${pins.typescript!.version}`,
		"typescript-language-server": pins["typescript-language-server"]!.version, br: `br ${pins.br!.version}`,
		python311: `Python ${pins.python311!.version}`, uv: `uv ${pins.uv!.version}`,
		rch: `rch ${pins.rch!.version}`, shellcheck: "version: 0.9.0",
		// regexploit resolves its scanner's sibling python and asks that interpreter for the installed version.
		regexploit: pins.regexploit!.version, python: pins.regexploit!.version,
	};
	for (const [name, line] of Object.entries(spoke)) writeFileSync(join(role, name), `#!/bin/sh\necho '${line}'\n`, { mode: 0o755 });
	writeFileSync(join(scratch.path, "healthy-role/active/READY.json"), "{\"marker\":\"planted\"}\n");
	const home = join(scratch.path, "foreign-home");
	mkdirSync(home, { recursive: true, mode: 0o700 });
	// A healthy macOS host without the hosted shellcheck image: the fallback probe cannot satisfy the pin.
	const noDocker = join(scratch.path, "no-docker-image");
	mkdirSync(noDocker, { recursive: true });
	writeFileSync(join(noDocker, "docker"), "#!/bin/sh\necho 'Error: No such image' >&2\nexit 1\n", { mode: 0o755 });
	const result = runFixture(["python3", "-B", "-m", "full-suite-remote", "runtime", "--root", kit, "--check-role"], {
		cwd: join(kit, "scripts"),
		env: { HOME: home, PATH: `${noDocker}:/usr/bin:/bin`, LANG: "C", LC_ALL: "C", TMPDIR: scratch.path, OMP_KIT_TEST_ROLE: role },
		floor_s: 60,
	});
	// A healthy role must be accepted. Planted failure: without the selected role the shellcheck branch compares a
	// foreign path and falls through to `docker image inspect`, which a healthy host without that image cannot satisfy.
	expect(text(result.stderr), text(result.stderr)).toBe("");
}, fixtureDeadlineS(60) * 1_000);

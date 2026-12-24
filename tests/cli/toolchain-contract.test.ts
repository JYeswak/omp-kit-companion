// TOOLCHAIN1 (ompkit-lutir): repository conventions that AGENTS.md used to state as prose and a fresh
// agent could silently break: no runtime npm dependencies, a stdlib-only Python installer, and no
// parallel `*_v2` / `*_new` / `*_copy` modules. This suite scans a whole scope instead of importing one
// file, so it declares that scope here and the selector runs it whenever a file in it changes.
// AFFECTED-SCAN: package.json installer/** src/** scripts/** extensions/**
import { expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkInfraCandidate, diffInfraPins, parseInfraPins, promoteInfra, updatePinVersion } from "../../src/infra.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const utf8 = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

const HOSTED_ROLE_JOBS = { "ci.yml": "cli-contracts-suites", "ci-long.yml": "long-suites" } as const;
const HOSTED_ROLE_COMMAND = "bash scripts/hosted-test-role.sh";
type HostedJob = { uses?: string; steps?: { run?: string; if?: string; uses?: string; with?: Record<string, string> }[] };
type HostedWorkflow = { jobs: Record<string, HostedJob> };
const hostedWorkflow = (file: string) => Bun.YAML.parse(readFileSync(join(REPO_ROOT, ".github/workflows", file), "utf8")) as HostedWorkflow;

function hostedRoleProblems(workflow: HostedWorkflow, jobName: string, pins: { tools: Record<string, { version: string }> }): string[] {
	const job = workflow.jobs[jobName];
	if (!job?.steps) return [`missing suite job: ${jobName}`];
	const setup = job.steps.filter(step => !step.if && step.run?.trim() === HOSTED_ROLE_COMMAND);
	const problems = setup.length === 1 ? [] : [`${jobName}: node must be installed by the shared test role before any suite`];
	for (const step of job.steps) {
		for (const word of (step.run ?? "").split(/\s+/)) {
			const [tool, version] = word.replace(/^['"]|['"]$/g, "").split("@");
			if (tool && version && !version.startsWith("$") && Object.hasOwn(pins.tools, tool) && version !== pins.tools[tool]!.version) {
				problems.push(`${jobName}: ${tool} expected ${pins.tools[tool]!.version}, found ${version}`);
			}
		}
		for (const tool of Object.keys(pins.tools)) {
			const version = step.with?.[`${tool}-version`];
			if (version && version !== pins.tools[tool]!.version) problems.push(`${jobName}: ${tool} expected ${pins.tools[tool]!.version}, found ${version}`);
		}
	}
	return problems;
}

test("HOSTEDPARITY1 control: both hosted suites use the same pinned role and release reaches it", async () => {
	const pins = JSON.parse(readFileSync(join(REPO_ROOT, "scripts/test-role.json"), "utf8"));
	for (const [source, job] of Object.entries(HOSTED_ROLE_JOBS)) {
		expect({ source, problems: hostedRoleProblems(hostedWorkflow(source), job, pins) }).toEqual({ source, problems: [] });
	}
	const plan = await runFixtureAsync(["bash", "scripts/hosted-test-role.sh", "--print-pins"],
		{ cwd: REPO_ROOT, floor_s: 30, label: "hosted-role-pins" });
	expect({ rc: plan.rc, timedOut: plan.timed_out, truncated: plan.truncated, stderr: utf8(plan.stderr) })
		.toEqual({ rc: 0, timedOut: false, truncated: false, stderr: "" });
	expect(Object.fromEntries(utf8(plan.stdout).trim().split("\n").map(row => row.split("\t"))))
		.toEqual(Object.fromEntries(Object.entries(pins.tools as Record<string, { version: string }>).map(([tool, pin]) => [tool, pin.version])));
	const release = hostedWorkflow("release.yml");
	expect(Object.values(release.jobs).some(job => job.uses === "./.github/workflows/ci.yml")).toBe(true);
}, fixtureDeadlineS(35) * 1_000);

test("HOSTEDPARITY1 planted: out-of-date br and absent Node are individually refused by name", () => {
	const pins = JSON.parse(readFileSync(join(REPO_ROOT, "scripts/test-role.json"), "utf8"));
	const jobName = HOSTED_ROLE_JOBS["ci.yml"];
	const workflow = hostedWorkflow("ci.yml");
	const steps = workflow.jobs[jobName]?.steps;
	const setup = steps?.find(step => !step.if && step.run?.trim() === HOSTED_ROLE_COMMAND);
	if (!steps || !setup) throw new Error(`${jobName}: required pinned-role setup is absent from the control`);
	// Another job can run the same command; plant drift only in the job the check judges.
	steps.push({ run: "npm install --global br@0.0.0" });
	expect(hostedRoleProblems(workflow, jobName, pins)).toContain(`${jobName}: br expected ${pins.tools.br.version}, found 0.0.0`);
	steps.pop();
	setup.run = "echo no-role";
	expect(hostedRoleProblems(workflow, jobName, pins)).toContain(`${jobName}: node must be installed by the shared test role before any suite`);
});

const RUNTIME_DEPENDENCY_FIELDS = ["dependencies", "optionalDependencies", "peerDependencies", "bundledDependencies", "bundleDependencies"];

/** The runtime dependency fields of a package.json that declare anything. devDependencies are build-time and not judged. */
function runtimeDependencyFields(pkg: Record<string, unknown>): string[] {
	return RUNTIME_DEPENDENCY_FIELDS.filter((field) => {
		const value = pkg[field];
		if (Array.isArray(value)) return value.length > 0;
		return value !== null && typeof value === "object" && Object.keys(value as object).length > 0;
	});
}

/** `foo_v2.ts`, `foo-new.sh`, `foo_copy.py`, `foo.copy.py`; a dotted data-format version such as `events.v1.json` is a schema name, not a copy. */
const PARALLEL_MODULE_NAME = /(?:[_-](?:v\d+|new|copy)|\.copy)(?=\.[^./]+$)/;

function parallelModules(paths: readonly string[]): string[] {
	return paths.filter((path) => PARALLEL_MODULE_NAME.test(path.slice(path.lastIndexOf("/") + 1)));
}

function filesUnder(root: string, rel: string): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
		const child = `${rel}/${entry.name}`;
		if (entry.isDirectory()) {
			if (entry.name !== "node_modules" && entry.name !== "__pycache__") out.push(...filesUnder(root, child));
		} else if (entry.isFile()) out.push(child);
	}
	return out;
}

/** Reads each file's imports and prints `<file> <module>` for every top-level module that is not Python standard library. */
const NON_STDLIB_IMPORTS = `
import ast, importlib.util, os, sys, sysconfig
std = os.path.realpath(sysconfig.get_paths()["stdlib"])
for path in sys.argv[1:]:
    with open(path, encoding="utf-8") as handle:
        tree = ast.parse(handle.read(), path)
    for node in ast.walk(tree):
        names = []
        if isinstance(node, ast.Import):
            names = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            names = [node.module]
        for name in names:
            top = name.split(".")[0]
            if top in sys.builtin_module_names:
                continue
            spec = importlib.util.find_spec(top)
            origin = getattr(spec, "origin", None)
            if spec is None:
                print(path, top)
            elif origin not in (None, "frozen", "built-in") and (not os.path.realpath(origin).startswith(std) or "site-packages" in origin):
                print(path, top)
`;

function nonStdlibImports(cwd: string, files: readonly string[]): string[] {
	if (files.length === 0) return [];
	const result = runFixture(["python3", "-I", "-B", "-c", NON_STDLIB_IMPORTS, ...files], { cwd, label: "python-stdlib-imports" });
	expect({ rc: result.rc, stderr: utf8(result.stderr) }).toEqual({ rc: 0, stderr: "" });
	return utf8(result.stdout).split("\n").filter((line) => line !== "");
}

test("runtime npm dependencies: a planted dependency is found, devDependencies and an empty map are not, and the repo declares none", () => {
	expect(runtimeDependencyFields({ name: "x", dependencies: { "left-pad": "1.3.0" } })).toEqual(["dependencies"]);
	expect(runtimeDependencyFields({ name: "x", optionalDependencies: { fsevents: "2.3.3" }, peerDependencies: { react: "19" } })).toEqual(["optionalDependencies", "peerDependencies"]);
	expect(runtimeDependencyFields({ name: "x", dependencies: {}, devDependencies: { typescript: "5.9.3" } })).toEqual([]);
	const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as Record<string, unknown>;
	expect(runtimeDependencyFields(pkg)).toEqual([]);
});

test("parallel modules: planted *_v2, *-new and *.copy names are found, lookalikes are not, and the code trees have none", () => {
	expect(parallelModules(["src/cli_v2.ts", "scripts/land-new.sh", "installer/install.copy.py", "extensions/guard_v10.ts"]))
		.toEqual(["src/cli_v2.ts", "scripts/land-new.sh", "installer/install.copy.py", "extensions/guard_v10.ts"]);
	expect(parallelModules(["src/new-user.ts", "src/review.ts", "scripts/renew.sh", "src/v2/index.ts", "src/copyright.ts", "src/cc-events.v1.json"])).toEqual([]);
	const files = ["src", "scripts", "extensions", "installer"].flatMap((dir) => filesUnder(REPO_ROOT, dir));
	expect(files.length).toBeGreaterThan(50);
	expect(parallelModules(files)).toEqual([]);
});

test("installer: a planted third-party import is found, standard-library imports are not, and every installer .py is stdlib-only", () => {
	const dir = ownedTmp("toolchain-contract").path;
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "planted.py"), "import json, os.path\nimport zz_kit_not_a_stdlib_module\nfrom zz_other_third_party.sub import thing\n");
	writeFileSync(join(dir, "control.py"), "import json, os.path, hashlib\nfrom urllib.request import urlopen\nfrom . import sibling\n");
	expect(nonStdlibImports(dir, ["planted.py"])).toEqual(["planted.py zz_kit_not_a_stdlib_module", "planted.py zz_other_third_party"]);
	expect(nonStdlibImports(dir, ["control.py"])).toEqual([]);
	const installerPy = readdirSync(join(REPO_ROOT, "installer")).filter((name) => name.endsWith(".py")).map((name) => `installer/${name}`);
	expect(installerPy.length).toBeGreaterThan(0);
	expect(nonStdlibImports(REPO_ROOT, installerPy)).toEqual([]);
});

test("TOOL1 pinned role parses both Node archives and reports bundled npm drift separately", () => {
	const text = readFileSync(join(REPO_ROOT, "scripts", "test-role.json"), "utf8");
	const pins = parseInfraPins(text);
	if (!pins?.testRole) throw new Error("the canonical test role could not be parsed");
	const artifacts = pins.testRole.nodeSha256;
	expect(artifacts["darwin-arm64"]).toMatch(/^[0-9a-f]{64}$/);
	expect(artifacts["linux-x64"]).toMatch(/^[0-9a-f]{64}$/);
	expect(artifacts["darwin-arm64"]).not.toBe(artifacts["linux-x64"]);
	const linuxOnly = (artifacts["linux-x64"] === "1".repeat(64) ? "2" : "1").repeat(64);
	const changed = parseInfraPins(text.replace(artifacts["linux-x64"], linuxOnly));
	expect(changed?.testRole?.nodeSha256).toEqual({ ...artifacts, "linux-x64": linuxOnly });
	const installed = Object.fromEntries(Object.entries(pins.tools).map(([tool, pin]) => [tool, pin.version]));
	installed.node = `v${installed.node}`;
	expect(diffInfraPins(pins, installed)).toEqual([]);
	const npm = pins.tools.npm?.version;
	if (!npm) throw new Error("the canonical test role omitted npm");
	installed.npm = npm === "12.2.1" ? "10.9.8" : "12.2.1";
	expect(diffInfraPins(pins, installed)).toEqual([{ tool: "npm", pinned: npm, installed: installed.npm }]);
	// MACQUALIFY2 (ompkit-x9msas.109): the test role names no omp, so no installed omp release is ever drift.
	expect(pins.tools.omp).toBeUndefined();
	installed.npm = npm;
	expect(diffInfraPins(pins, { ...installed, omp: "18.11.3" })).toEqual([]);
	const invalidHash = text.replace(artifacts["linux-x64"], "0000");
	expect(parseInfraPins(invalidHash)).toBeNull();
	expect(parseInfraPins(text.replace(/^\s*"npm": \{[^\n]+\n/m, ""))).toBeNull();
	expect(parseInfraPins(text.replace('"bun":', '"omp": {"version": "19.8.9", "receipt": "pin"},\n    "bun":'))).toBeNull();
	expect(updatePinVersion(invalidHash, "npm", "12.2.1")).toBeNull();
});

test("TOOL1 an exact single-tool check cannot promote half of a pinned test role", async () => {
	const text = readFileSync(join(REPO_ROOT, "scripts", "test-role.json"), "utf8");
	let installed = false;
	const result = await promoteInfra({
		tool: "npm", version: "12.2.1", pins: parseInfraPins(text)!,
		check: { tool: "npm", version: "12.2.1", status: "PASS" }, human: true,
		install: () => { installed = true; return Promise.resolve(true); },
	});
	expect(result).toEqual({ status: "REFUSED", reason: "Test-role tools are promoted together, never one at a time." });
	expect(installed).toBe(false);
	expect(updatePinVersion(text, "npm", "12.2.1")).toBeNull();
});

test("TOOL1 refuses a ladder that exits nonzero after printing its green footer", async () => {
	const root = ownedTmp("toolchain-ladder-exit").path;
	const scripts = join(root, "scripts");
	mkdirSync(scripts);
	const ladder = join(scripts, "ladder.sh");
	const check = () => checkInfraCandidate({
		tool: "bun", version: Bun.version, repoRoot: root, pathPrefix: root, baseEnv: {},
		exec: { run: (argv, opts) => {
			const result = runFixture(argv, { ...opts, label: "toolchain-ladder-exit" });
			if (result.rc === null || result.timed_out || result.truncated) throw new Error("ladder fixture did not exit normally");
			return Promise.resolve({ code: result.rc, out: utf8(result.stdout) });
		} },
	});
	for (const code of [1, 0]) {
		writeFileSync(ladder, `printf 'GREEN manifest producer_rc=0\\nLADDER: GREEN\\n'\nexit ${code}\n`);
		const report = await check();
		expect(report.logTail).toContain("LADDER: GREEN");
		expect({ status: report.status, failedStage: report.failedStage }).toEqual(code === 0
			? { status: "PASS", failedStage: null }
			: { status: "FAIL", failedStage: "ladder-exit" });
	}
});

test("TOOL1 infra check refuses missing hosted history and exports only the exact hosted tree", () => {
	const root = ownedTmp("toolchain-hosted-export").path;
	const bare = join(root, "origin.git");
	const work = join(root, "work");
	const hosted = join(root, "hosted");
	const home = join(root, "home");
	const prefix = join(root, "prefix");
	const ladder = "scripts/ladder.sh";
	const runtime = join(root, "candidate");
	const hostSample = join(root, "host-sample.ts");
	mkdirSync(home);
	const hooks = join(root, "empty-hooks");
	mkdirSync(hooks);
	mkdirSync(join(prefix, "export"), { recursive: true });
	writeFileSync(join(prefix, "export", "private-sentinel"), "do not touch");
	const git = (cwd: string, ...args: string[]) => {
		const result = runFixture(["git", "-c", `core.hooksPath=${hooks}`, "-c", "user.name=ToolFixture",
			"-c", "user.email=infra@example.invalid", ...args],
			{ cwd, label: "toolchain-hosted-git" });
		expect(result.rc, utf8(result.stderr)).toBe(0);
		return utf8(result.stdout).trim();
	};
	git(root, "init", "--quiet", "--bare", bare);
	git(root, "init", "--quiet", "-b", "main", work);
	mkdirSync(join(work, "scripts"));
	writeFileSync(join(work, ladder), "#!/bin/sh\nprintf 'RED stale-origin producer_rc=1\\n'\nexit 1\n");
	git(work, "add", ladder);
	git(work, "commit", "--quiet", "-m", "old tracking ref");
	git(work, "remote", "add", "origin", bare);
	git(work, "push", "--quiet", "-u", "origin", "main");
	git(root, "clone", "--quiet", "-b", "main", bare, hosted);
	writeFileSync(join(hosted, ladder), "#!/bin/sh\ntest ! -e ../private-sentinel && test ! -e private-sentinel || exit 2\nprintf 'GREEN hosted-exact producer_rc=0\\nLADDER: GREEN\\n'\n");
	git(hosted, "add", ladder);
	git(hosted, "commit", "--quiet", "-m", "hosted exact candidate");
	git(hosted, "push", "--quiet", "origin", "main");
	const exact = git(hosted, "rev-parse", "HEAD");
	writeFileSync(join(work, ladder), "#!/bin/sh\nprintf 'RED dirty-origin producer_rc=1\\n'\nexit 1\n");
	writeFileSync(runtime, `#!/bin/sh\nprintf '%s\\n' '${Bun.version}'\n`, { mode: 0o700 });
	// Supply the OS sample only in this CLI child. Do not change the live load gate or inherit Studio load.
	writeFileSync(hostSample, `
import { mock } from "bun:test";
import * as os from "node:os";
const load = Number(process.env.TOOL1_FIXTURE_HOST_LOAD);
const cpu = os.cpus()[0];
mock.module("node:os", () => ({
	...os, loadavg: () => [load, load, load], cpus: () => Array(32).fill(cpu),
}));
`);
	const cli = process.env.TOOL1_EXPORT_CLI_UNDER_TEST ?? join(REPO_ROOT, "src/cli.ts");
	const check = (load: number, gitDir?: string) => runFixture([process.execPath, "--preload", hostSample, cli, "infra", "check",
		"--tool", "bun", "--candidate", Bun.version, "--binary", runtime, "--prefix", prefix, "--json"],
		{ cwd: work, label: "toolchain-hosted-export-cli", env: { ...process.env, HOME: home,
			XDG_STATE_HOME: join(home, "state"), TOOL1_FIXTURE_HOST_LOAD: String(load),
			...(gitDir === undefined ? {} : { GIT_DIR: gitDir }) } });
	const overloaded = check(49);
	expect(overloaded.rc).not.toBe(0);
	expect(JSON.parse(utf8(overloaded.stdout)).errors?.[0]).toMatchObject({ code: "LOAD_TOO_HIGH" });
	const missing = check(16);
	const rejected = JSON.parse(utf8(missing.stdout));
	if (process.env.TOOL1_EXPORT_CLI_UNDER_TEST && rejected.data?.failed_stage === "stale-origin") {
		console.log("TOOL1_EXPORT_PARENT_ASSERTION stale-origin-executed");
	}
	expect(rejected.errors?.[0]).toMatchObject({ code: "ARCHIVE_FAILED", message: expect.stringContaining(exact) });
	expect(missing.rc).not.toBe(0);
	git(work, "fetch", "--quiet", "origin", exact);
	const report = check(16, join(root, "not-the-worktree.git"));
	expect(report.rc, utf8(report.stderr)).toBe(0);
	expect(JSON.parse(utf8(report.stdout)).data).toMatchObject({ status: "PASS", stages: [{ label: "hosted-exact", status: "GREEN", producerRc: 0 }] });
	expect(git(work, "rev-parse", "origin/main")).not.toBe(exact);
	expect(readFileSync(join(prefix, "export", "private-sentinel"), "utf8")).toBe("do not touch");
});

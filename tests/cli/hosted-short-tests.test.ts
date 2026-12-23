import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const root = resolve(import.meta.dir, "../..");
const ciPath = join(root, ".github/workflows/ci.yml");

// The macOS/host-only shell+Python suites: the store's LOCAL_REQUIRED members
// with a shell or Python suffix. The Ubuntu quick job must exclude them and the
// macOS release lane (which judges local-required on the host) keeps them.
const MACOS_SHELL_PYTHON = [
	"tests/cli/br-create-guard-lockfd.test.sh",
	"tests/cli/snapshot-publication.test.py",
	"tests/scripts/kitlib_lock_test.py",
];

const STORE_HELPERS = [
	"full-suite-verdict-store.py",
	"pysafe.py",
	"kitlib_run.py",
	"kitlib_tmp.py",
	"kitlib_proc.py",
	"suite-metrics.py",
];

type Step = { name?: string; run?: string };
type Workflow = { jobs: Record<string, ShortShellPythonJob> };

interface ShortShellPythonJob {
	"runs-on"?: unknown;
	needs?: unknown;
	steps?: Step[];
}

function ciJob(): ShortShellPythonJob | null {
	const workflow = Bun.YAML.parse(readFileSync(ciPath, "utf8")) as Workflow;
	return workflow.jobs["short-shell-python"] ?? null;
}

function runBlocks(job: ShortShellPythonJob): string[] {
	return (job.steps ?? []).map(step => step.run ?? "").filter(run => run.includes("short-shell-python"));
}

async function makeFixture(scratchPath: string, suites: Record<string, string>): Promise<string> {
	const repo = join(scratchPath, "repo");
	for (const dir of ["scripts", "tests/cli", "tests/scripts", "tests/kit-gate", ".github"]) {
		mkdirSync(join(repo, dir), { recursive: true });
	}
	for (const helper of STORE_HELPERS) copyFileSync(join(root, "scripts", helper), join(repo, "scripts", helper));
	for (const [relative, content] of Object.entries(suites)) writeFileSync(join(repo, relative), content);
	return repo;
}

/** The list step reads the release tier manifest, so each fixture seals its own:
 * every measured suite runs short except the ones measured over the tier threshold. */
async function writeTiersManifest(repo: string, measures: Record<string, number>): Promise<void> {
	const code = [
		"import importlib.util, json, sys",
		"from pathlib import Path",
		"repo, script, raw = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]",
		"spec = importlib.util.spec_from_file_location('tiergen', script / 'full-suite-verdict-store.py')",
		"store = importlib.util.module_from_spec(spec)",
		"sys.modules['tiergen'] = store",
		"spec.loader.exec_module(store)",
		"doc = store.tier_document({'commit': 'a' * 40, 'tree': 'b' * 40, 'verdict_sha256': 'c' * 64}, json.loads(raw))",
		"(repo / '.github' / 'release-test-tiers.json').write_bytes(store.tier_bytes(doc))",
	].join("\n");
	const result = await runFixtureAsync(
		["python3", "-B", "-c", code, repo, join(root, "scripts"), JSON.stringify(measures)],
		{ cwd: join(root, "scripts"), floor_s: 30 },
	);
	expect(result.rc, text(result.stderr)).toBe(0);
}

async function runBlock(
	block: string,
	cwd: string,
	extraEnv: Record<string, string | undefined> = {},
	floorS = 30,
) {
	const script = join(cwd, "job-step.sh");
	writeFileSync(script, block + "\n");
	return runFixtureAsync(["bash", script], { cwd, floor_s: floorS, env: { ...process.env, ...extraEnv } });
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

test("short-shell-python job lists exactly the store's short suites and picks up new files", async () => {
	const scratch = ownedTmp("hosted-short-tests", { bead: "ompkit-vsg6s" });
	try {
		const job = ciJob();
		expect(job, "ci.yml has no short-shell-python job").not.toBeNull();
		expect(String(JSON.stringify(job!["runs-on"]))).toContain("ubuntu-24.04");
		const needs = job !== null ? job.needs : undefined;
		expect(needs ?? null, "quick job must run in parallel with no serial dependency").toBeNull();
		const blocks = runBlocks(job!);
		expect(blocks.length).toBeGreaterThan(0);
		const combined = blocks.join("\n");
		expect(combined).toContain("full-suite-verdict-store");
		// A literal tests/<dir>/<file>.test.(sh|py) path bakes the list into the
		// workflow; globs (tests/cli/*.test.sh) do not. Comments are not code.
		const hardcoded = combined
			.split("\n")
			.filter(line => !line.trimStart().startsWith("#"))
			.map(line => line.match(/tests\/[a-z0-9_-]+\/[a-z0-9_.-]*\.test\.(?:sh|py)/g) ?? [])
			.flat();
		expect(hardcoded, "workflow must not hardcode the suite list").toEqual([]);

		const repo = await makeFixture(scratch.path, {
			"tests/cli/alpha.test.sh": "#!/bin/sh\nprintf 'ALPHA_RAN\\n'\n",
			"tests/cli/beta_test.py": "print('BETA_RAN')\n",
			"tests/scripts/gamma.test.py": "print('GAMMA_RAN')\n",
			"tests/cli/neighbor.test.ts": "import { test } from \"bun:test\"; test(\"neighbor\", () => {});\n",
			// Over-threshold suites are long-tier, not short: excluded upstream by tier-selection.
			"tests/cli/slow.test.sh": "#!/bin/sh\nprintf 'SLOW_RAN\\n'\n",
			// A macOS-only suite planted in the fixture is excluded from the Ubuntu list.
			"tests/cli/br-create-guard-lockfd.test.sh": "#!/bin/sh\nprintf 'LOCAL_RAN\\n'\n",
		});
		mkdirSync(join(repo, "tests/cli/nested"), { recursive: true });
		writeFileSync(join(repo, "tests/cli/nested/delta.test.sh"), "#!/bin/sh\nprintf 'NESTED_RAN\\n'\n");
		await writeTiersManifest(repo, { "tests/cli/alpha.test.sh": 100, "tests/cli/slow.test.sh": 20000 });
		const listed = await runBlock(blocks[0]!, repo, { RUNNER_TEMP: repo });
		expect(listed.rc, text(listed.stderr)).toBe(0);
		expect(readFileSync(join(repo, "short-shell-python.txt"), "utf8").split("\n").filter(line => line.length > 0)).toEqual([
			"tests/cli/alpha.test.sh",
			"tests/cli/beta_test.py",
			"tests/scripts/gamma.test.py",
		]);
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(30) * 1_000);

test("macOS-only shell/Python suites stay in local-required and out of the Ubuntu quick list", async () => {
	const scratch = ownedTmp("hosted-short-tests", { bead: "ompkit-vsg6s" });
	try {
		const job = ciJob();
		expect(job, "ci.yml has no short-shell-python job").not.toBeNull();
		const blocks = runBlocks(job!);
		expect(blocks.length).toBeGreaterThan(0);
		// The macOS lane owns local-required (header comment); the list step subtracts
		// exactly that set via the store's local_required helper, so no name is baked in.
		expect(blocks.join("\n")).toContain("local_required");

		const store = join(root, "scripts/full-suite-verdict-store.py");
		const required = await runFixtureAsync(
			["python3", "-B", store, "local-required", "--suite-root", root],
			{ cwd: root, floor_s: 30 },
		);
		expect(required.rc, text(required.stderr)).toBe(0);
		const requiredShellPython = text(required.stdout)
			.split("\n")
			.filter(line => line.endsWith(".test.sh") || line.endsWith("_test.py") || line.endsWith(".test.py"));
		expect(requiredShellPython.sort()).toEqual([...MACOS_SHELL_PYTHON].sort());

		const listed = await runBlock(blocks[0]!, root, { RUNNER_TEMP: scratch.path });
		expect(listed.rc, text(listed.stderr)).toBe(0);
		const quick = readFileSync(join(scratch.path, "short-shell-python.txt"), "utf8").split("\n").filter(line => line.length > 0);
		expect(quick.length).toBeGreaterThan(0);
		for (const macos of MACOS_SHELL_PYTHON) expect(quick).not.toContain(macos);
		for (const line of quick) {
			expect(line.endsWith(".test.sh") || line.endsWith("_test.py") || line.endsWith(".test.py")).toBe(true);
		}
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(60) * 1_000);

test("a planted failing shell suite makes the job runner exit nonzero", async () => {
	const scratch = ownedTmp("hosted-short-tests", { bead: "ompkit-vsg6s" });
	try {
		const job = ciJob();
		expect(job, "ci.yml has no short-shell-python job").not.toBeNull();
		const blocks = runBlocks(job!);
		expect(blocks.length).toBe(2);

		const green = await makeFixture(scratch.path, {
			"tests/cli/ok.test.sh": "#!/bin/sh\nprintf 'OK_SH_RAN\\n'\n",
			"tests/cli/ok_test.py": "print('OK_PY_RAN')\n",
		});
		await writeTiersManifest(green, { "tests/cli/ok.test.sh": 100 });
		const greenList = await runBlock(blocks[0]!, green, { RUNNER_TEMP: green });
		expect(greenList.rc, text(greenList.stderr)).toBe(0);
		const greenRun = await runBlock(blocks[1]!, green, { RUNNER_TEMP: green });
		expect(greenRun.rc, text(greenRun.stderr)).toBe(0);
		expect(text(greenRun.stdout)).toContain("OK_SH_RAN");
		expect(text(greenRun.stdout)).toContain("OK_PY_RAN");

		const red = join(scratch.path, "red");
		mkdirSync(join(red, "scripts"), { recursive: true });
		mkdirSync(join(red, "tests/cli"), { recursive: true });
		for (const helper of STORE_HELPERS) copyFileSync(join(root, "scripts", helper), join(red, "scripts", helper));
		writeFileSync(join(red, "tests/cli/ok.test.sh"), "#!/bin/sh\nprintf 'OK_SH_RAN\\n'\n");
		writeFileSync(join(red, "tests/cli/boom.test.sh"), "#!/bin/sh\nprintf 'PLANTED_BOOM_MARKER\\n'\nexit 4\n");
		mkdirSync(join(red, ".github"), { recursive: true });
		await writeTiersManifest(red, { "tests/cli/ok.test.sh": 100, "tests/cli/boom.test.sh": 100 });
		const redList = await runBlock(blocks[0]!, red, { RUNNER_TEMP: red });
		expect(redList.rc, text(redList.stderr)).toBe(0);
		const redRun = await runBlock(blocks[1]!, red, { RUNNER_TEMP: red });
		expect(redRun.rc, "planted failing shell suite must red the runner").not.toBe(0);
		const redOut = text(redRun.stdout) + text(redRun.stderr);
		expect(redOut).toContain("boom.test.sh");
		expect(redOut).toContain("PLANTED_BOOM_MARKER");
		expect(redOut).toContain("OK_SH_RAN");
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(60) * 1_000);

import { expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
	"pinned_python.py",
	"fixed-env.sh",
];

type Step = { name?: string; run?: string };
type Workflow = { jobs: Record<string, ShortShellPythonJob> };

interface ShortShellPythonJob {
	"runs-on"?: unknown;
	needs?: unknown;
	strategy?: { "fail-fast"?: boolean; matrix?: { part?: number[] } };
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
	part = "1",
) {
	const script = join(cwd, "job-step.sh");
	// The run step reads its matrix leg from ${{ matrix.part }}; fixtures pin one leg.
	writeFileSync(script, block.replaceAll("${{ matrix.part }}", part) + "\n");
	const bash = process.platform === "darwin" ? "/bin/bash" : "bash";
	return runFixtureAsync([bash, script], { cwd, floor_s: floorS, env: { ...process.env, ...extraEnv } });
}

/** Suites the job's run step reported PASS, in output order. */
function passedSuites(output: string): string[] {
	return output.split("\n").flatMap(line => {
		const match = line.match(/^short-shell-python: PASS (\S+)$/);
		return match?.[1] === undefined ? [] : [match[1]];
	});
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

test("short-shell-python job lists exactly the store's short suites and picks up new files", async () => {
	const scratch = ownedTmp("hosted-short-tests", { bead: "ompkit-vsg6s" });
	try {
		const job = ciJob();
		expect(job, "ci.yml has no short-shell-python job").not.toBeNull();
		expect(String(JSON.stringify(job!["runs-on"]))).toContain("ubuntu-24.04");
		const needs = job !== null ? job.needs : undefined;
		expect(needs, "quick job waits only for version resolution").toEqual("resolve-omp-versions");
		const strategy = job !== null ? job.strategy : undefined;
		expect(strategy?.matrix?.part, "quick job splits the list across three matrix parts").toEqual([1, 2, 3]);
		expect(strategy?.["fail-fast"]).toBe(false);
		const stepTexts = (job!.steps ?? []).map(step => JSON.stringify(step));
		expect(stepTexts.some(text => text.includes("scripts/hosted-test-role.sh")),
			"quick job provisions the pinned hosted test role").toBe(true);
		expect(stepTexts.some(text => text.includes("needs.resolve-omp-versions.outputs.certified")),
			"role installs the resolved certified OMP").toBe(true);
		expect(stepTexts.some(text => text.includes("regexploit-py")),
			"quick job exposes the role venv's regexploit-py entrypoint").toBe(true);
		const blocks = runBlocks(job!);
		expect(blocks.join("\n")).toContain("timeout 300");
		expect(blocks.length).toBeGreaterThan(0);
		const combined = blocks.join("\n");
		expect(combined).toContain("full-suite-verdict-store");
		expect(combined).toContain('export TMPDIR="$RUNNER_TEMP"');
		expect(combined).toContain("fail=$((fail + 1))");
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

test("each matrix part runs its third; a planted failure reds only its part", async () => {
	const scratch = ownedTmp("hosted-short-tests", { bead: "ompkit-vsg6s" });
	try {
		const job = ciJob();
		expect(job, "ci.yml has no short-shell-python job").not.toBeNull();
		const blocks = runBlocks(job!);
		expect(blocks.length).toBe(2);

		const green = await makeFixture(scratch.path, {
			"tests/cli/ok-a.test.sh": "#!/bin/sh\nprintf 'OK_A_RAN\\n'\n",
			"tests/cli/ok-b.test.sh": "#!/bin/sh\nprintf 'OK_B_RAN\\n'\n",
			"tests/cli/ok-c.test.py": "print('OK_C_RAN')\n",
			// Fails with KeyError unless the run block exports TMPDIR itself.
			"tests/cli/tmpdir_test.py": "import os\nprint('TMPDIR_IS_' + os.environ['TMPDIR'])\n",
		});
		await writeTiersManifest(green, { "tests/cli/ok-a.test.sh": 100 });
		const greenList = await runBlock(blocks[0]!, green, { RUNNER_TEMP: green });
		expect(greenList.rc, text(greenList.stderr)).toBe(0);
		// Sorted [ok-a, ok-b, ok-c, tmpdir] land on parts 1, 2, 3, 1: disjoint and jointly complete.
		// Every leg runs with a decoy TMPDIR so only the block's own export can satisfy the planted suite.
		const greenParts = [];
		const greenOutputs: string[] = [];
		for (const part of ["1", "2", "3"]) {
			const run = await runBlock(blocks[1]!, green, { RUNNER_TEMP: green, TMPDIR: "/nonexistent-tmpdir-decoy" }, 30, part);
			expect(run.rc, `green part ${part} must pass:\n${text(run.stderr)}`).toBe(0);
			greenParts.push(passedSuites(text(run.stdout)));
			greenOutputs.push(text(run.stdout));
		}
		expect(greenOutputs[0], "run block must export TMPDIR itself, not inherit it").toContain(`TMPDIR_IS_${green}`);
		expect(greenParts).toEqual([["tests/cli/ok-a.test.sh", "tests/cli/tmpdir_test.py"], ["tests/cli/ok-b.test.sh"], ["tests/cli/ok-c.test.py"]]);

		const red = join(scratch.path, "red");
		mkdirSync(join(red, "scripts"), { recursive: true });
		mkdirSync(join(red, "tests/cli"), { recursive: true });
		for (const helper of STORE_HELPERS) copyFileSync(join(root, "scripts", helper), join(red, "scripts", helper));
		writeFileSync(join(red, "tests/cli/ok1.test.sh"), "#!/bin/sh\nprintf 'OK1_RAN\\n'\n");
		writeFileSync(join(red, "tests/cli/ok2.test.sh"), "#!/bin/sh\nprintf 'OK2_RAN\\n'\n");
		writeFileSync(join(red, "tests/cli/boom.test.sh"), "#!/bin/sh\nprintf 'PLANTED_BOOM_MARKER\\n'\nexit 4\n");
		mkdirSync(join(red, ".github"), { recursive: true });
		await writeTiersManifest(red, {
			"tests/cli/boom.test.sh": 100, "tests/cli/ok1.test.sh": 100, "tests/cli/ok2.test.sh": 100,
		});
		const redList = await runBlock(blocks[0]!, red, { RUNNER_TEMP: red });
		expect(redList.rc, text(redList.stderr)).toBe(0);
		// Sorted [boom, ok1, ok2]: the failure reds only part 1 and names itself.
		const bad = await runBlock(blocks[1]!, red, { RUNNER_TEMP: red }, 30, "1");
		expect(bad.rc, "planted failing shell suite must red its part").not.toBe(0);
		const badOut = text(bad.stdout) + text(bad.stderr);
		expect(badOut).toContain("boom.test.sh");
		expect(badOut).toContain("PLANTED_BOOM_MARKER");
		expect(passedSuites(text(bad.stdout))).toEqual([]);
		const good = await runBlock(blocks[1]!, red, { RUNNER_TEMP: red }, 30, "2");
		expect(good.rc, "a part without the failure must pass").toBe(0);
		expect(passedSuites(text(good.stdout))).toEqual(["tests/cli/ok1.test.sh"]);
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(60) * 1_000);

test("the provisioning retry runs inside one step and fails after two attempts", async () => {
	const workflow = Bun.YAML.parse(readFileSync(ciPath, "utf8")) as { jobs: Record<string, { steps?: Step[] }> };
	const block = workflow.jobs["fast-tests"]?.steps?.find(step => step.name === "Provision the pinned tools and containment together")?.run;
	expect(block, "ci.yml has no provisioning step").toBeDefined();
	const scratch = ownedTmp("hosted-provision-retry", { bead: "ompkit-vsg6s.3.1" });
	const bin = join(scratch.path, "bin");
	mkdirSync(bin, { recursive: true });
	mkdirSync(join(scratch.path, "scripts"), { recursive: true });
	mkdirSync(join(scratch.path, "br-bin"), { recursive: true });
	writeFileSync(join(scratch.path, "br-bin", "half.bin"), "half");
	writeFileSync(join(bin, "timeout"), `#!/bin/sh
state="\${FAKE_TIMEOUT_STATE:?}"
n=$(cat "$state" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$state"
if [ "\${FAKE_TIMEOUT_ALWAYS:-0}" = 1 ] || [ "$n" -le 1 ]; then exit 124; fi
shift 2
exec "$@"
`);
	writeFileSync(join(scratch.path, "scripts", "ci-prep-parallel.sh"), "#!/bin/sh\n[ ! -e \"$RUNNER_TEMP/br-bin/half.bin\" ] || { echo LEFTOVER >&2; exit 7; }\nexit 0\n");
	chmodSync(join(bin, "timeout"), 0o755);
	const one = await runBlock(block!.replaceAll("${{ matrix.shard == 1 }}", "false"), scratch.path, {
		PATH: `${bin}:${process.env.PATH ?? ""}`, RUNNER_TEMP: scratch.path, FAKE_TIMEOUT_STATE: join(scratch.path, "one.count"),
	});
	expect(text(one.stderr)).toContain("provision attempt 1/2 failed");
	expect(one.rc).toBe(0);
	const two = await runBlock(block!.replaceAll("${{ matrix.shard == 1 }}", "false"), scratch.path, {
		PATH: `${bin}:${process.env.PATH ?? ""}`, RUNNER_TEMP: scratch.path, FAKE_TIMEOUT_STATE: join(scratch.path, "two.count"), FAKE_TIMEOUT_ALWAYS: "1",
	});
	expect(two.rc).toBe(1);
	scratch.cleanup();
});

test("a matrix part with zero suites reds instead of passing silently", async () => {
	const scratch = ownedTmp("hosted-short-tests", { bead: "ompkit-vsg6s" });
	try {
		const job = ciJob();
		expect(job, "ci.yml has no short-shell-python job").not.toBeNull();
		const blocks = runBlocks(job!);
		expect(blocks.length).toBe(2);
		expect(blocks[1]).toContain("must run at least one suite");

		const repo = await makeFixture(scratch.path, {
			"tests/cli/only.test.sh": "#!/bin/sh\nprintf 'ONLY_RAN\\n'\n",
		});
		await writeTiersManifest(repo, { "tests/cli/only.test.sh": 100 });
		const listed = await runBlock(blocks[0]!, repo, { RUNNER_TEMP: repo });
		expect(listed.rc, text(listed.stderr)).toBe(0);
		// Sorted [only] runs on part 1; parts 2 and 3 get no suites and must red.
		const one = await runBlock(blocks[1]!, repo, { RUNNER_TEMP: repo }, 30, "1");
		expect(one.rc, `the part holding the suite must pass:\n${text(one.stderr)}`).toBe(0);
		expect(passedSuites(text(one.stdout))).toEqual(["tests/cli/only.test.sh"]);
		for (const part of ["2", "3"]) {
			const empty = await runBlock(blocks[1]!, repo, { RUNNER_TEMP: repo }, 30, part);
			expect(empty.rc, `empty part ${part} must red, not pass silently`).not.toBe(0);
			const out = text(empty.stdout) + text(empty.stderr);
			expect(out).toContain("ran=0");
			expect(out).toContain("must run at least one suite");
		}
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(60) * 1_000);

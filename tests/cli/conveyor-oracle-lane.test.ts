import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveExtensionRequest } from "../../src/bead-pipeline.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const repo = join(import.meta.dir, "../..");
const tool = ".github/long-tier-tools.py";
const oracle = "tests/pipeline/oracle.test.ts";
const neighbor = "tests/pipeline/neighbor.test.ts";
const core = "tests/cli/core.test.ts";
const cover = ["fast-cover", "--shards", "5", "--strict-coverage"];
const decoder = new TextDecoder();
type Run = (argv: string[]) => Promise<{ rc: number | null; out: string; err: string }>;

async function fixture(use: (root: string, run: Run) => Promise<void>) {
	const scratch = ownedTmp("conveyor-oracle-lane", { bead: "ompkit-lvx48z.1" });
	const root = join(scratch.path, "repo");
	const env: NodeJS.ProcessEnv = { ...process.env };
	for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
	Object.assign(env, { GIT_CEILING_DIRECTORIES: scratch.path, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
	const run: Run = async argv => {
		const result = await runFixtureAsync(argv, { cwd: root, env });
		return { rc: result.rc, out: decoder.decode(result.stdout), err: decoder.decode(result.stderr) };
	};
	try {
		mkdirSync(root);
		expect((await run(["git", "init", "-q"])).rc).toBe(0);
		await use(root, run);
	} finally {
		scratch.cleanup();
	}
}

function installPlanner(root: string, module = join(repo, tool)) {
	for (const dir of [".github/workflows", "scripts", "tests/cli", "tests/fleet-guard", "tests/pipeline"])
		mkdirSync(join(root, dir), { recursive: true });
	for (const path of [".github/workflows/ci.yml", "scripts/pysafe.py"])
		copyFileSync(join(repo, path), join(root, path));
	copyFileSync(module, join(root, tool));
	// A timing classification is not a hosted selector. The oracle is tracked and listed long.
	writeFileSync(join(root, ".github/release-test-tiers.json"), JSON.stringify({ long: [oracle] }));
}

function writeCase(root: string, path: string, name: string) {
	writeFileSync(join(root, `${path}.input`), name);
	writeFileSync(join(root, path), `import { expect, test } from "bun:test";\n`
		+ `test(${JSON.stringify(name)}, async () => {\n`
		+ `  expect(await Bun.file(import.meta.path + ".input").text()).toBe(${JSON.stringify(name)});\n});\n`);
}

function assertUncovered(result: { rc: number | null; out: string; err: string }, paths: string[]) {
	expect(result.rc, result.out + result.err).toBe(1);
	expect(result.out.split("\n").map(line => line.trim()).filter(line => line.startsWith("UNCOVERED ")))
		.toEqual(paths.map(path => `UNCOVERED ${path}`));
	expect(result.out).toContain(`declared coverage failed (${paths.length})`);
}

test("conveyor oracle_lane P_ORACLE_LANE", async () => {
	await fixture(async (root, run) => {
		installPlanner(root, process.env.CONVEYOR_PARENT_MODULE);
		writeCase(root, core, "fast neighbor still owned");
		writeCase(root, oracle, "tracked conveyor oracle executed");
		expect((await run(["git", "add", "--", core, oracle])).rc).toBe(0);
		const witness = await run(["bun", "test", `./${oracle}`, "-t", "^tracked conveyor oracle executed$"]);
		expect(witness.rc, witness.out + witness.err).toBe(0);
		expect(witness.err).toContain("1 pass");
		const result = await run(["python3", "-B", tool, ...cover]);
		if (result.rc === 1 && result.out.includes(`  UNCOVERED ${oracle}\n`)) {
			assertUncovered(result, [oracle]);
			console.error("not ok P_ORACLE_LANE");
		}
		expect(result.rc, result.out + result.err).toBe(0);

		// Remove just the owning root; leave the tracked file, the timing entry and fast neighbor intact.
		const source = readFileSync(join(root, tool), "utf8");
		const registration = 'LANE_ROOTS_RUN = (*FAST_ROOTS, PIPELINE_ROOT)';
		expect(source).toContain(registration);
		writeFileSync(join(root, tool), source.replace(registration, "LANE_ROOTS_RUN = FAST_ROOTS"));
		assertUncovered(await run(["python3", "-B", tool, ...cover]), [oracle]);
	});
}, fixtureDeadlineS(10) * 1000);

test("conveyor oracle_lane P_ORACLE_SELECTOR", async () => {
	await fixture(async (root, run) => {
		installPlanner(root);
		writeCase(root, oracle, "required oracle case");
		writeCase(root, neighbor, "neighbor oracle case");
		expect((await run(["git", "add", "--", oracle, neighbor])).rc).toBe(0);
		mkdirSync(join(root, "reports"));
		const selection = await run(["python3", "-B", tool, "lane-roots"]);
		expect(selection.rc, selection.err).toBe(0);
		const roots = selection.out.trim().split("\n");
		expect(roots).toEqual(["tests/cli", "tests/fleet-guard", "tests/pipeline"]);
		const junit = "reports/core.xml";
		writeFileSync(join(root, "tests/quarantine.json"), JSON.stringify({ schema_version: 1, entries: [] }));
		const select = ["bun", join(repo, "scripts/test-quarantine.ts"), "run", "--file", "tests/quarantine.json",
			"--junit", junit, "--", "bun", "test", ...roots.map(path => `./${path}`)];
		const strict = ["python3", "-B", tool, "fast-cover", "--strict-coverage", "--pipeline-junit-dir", "reports"];
		const selected = await run(select);
		expect(selected.rc, selected.err).toBe(0);
		const both = readFileSync(join(root, junit), "utf8");
		expect(both).toContain("required oracle case");
		expect(both).toContain("neighbor oracle case");
		const complete = await run(strict);
		expect(complete.rc, complete.out + complete.err).toBe(0);

		// Keep lane registration and the neighboring execution, but omit one file from the Bun selector.
		const partial = await run([...select, "--path-ignore-patterns=**/oracle.test.ts"]);
		expect(partial.rc, partial.err).toBe(0);
		const onlyNeighbor = readFileSync(join(root, junit), "utf8");
		expect(onlyNeighbor).toContain("neighbor oracle case");
		expect(onlyNeighbor).not.toContain("required oracle case");
		assertUncovered(await run(strict), [oracle]);
	});
}, fixtureDeadlineS(10) * 1000);

test("strict conveyor coverage counts nested cases only when they execute", async () => {
	await fixture(async (root, run) => {
		installPlanner(root);
		writeCase(root, oracle, "tracked nested oracle");
		expect((await run(["git", "add", "--", oracle])).rc).toBe(0);
		mkdirSync(join(root, "reports"));
		for (const skipped of [false, true]) {
			writeFileSync(join(root, oracle), `import { describe, expect, test } from "bun:test";
describe("nested oracle suite", () => {
	${skipped ? "test.skip" : "test"}("checks the fixture", async () => {
		expect(await Bun.file(import.meta.path + ".input").text()).toBe("tracked nested oracle");
	});
});
`);
			const executed = await run(["bun", "test", `./${oracle}`, "--reporter=junit", "--reporter-outfile=reports/nested.xml"]);
			expect(executed.rc, executed.out + executed.err).toBe(0);
			const coverage = await run(["python3", "-B", tool, ...cover, "--pipeline-junit-dir", "reports"]);
			if (skipped) assertUncovered(coverage, [oracle]);
			else {
				expect(coverage.rc, coverage.out + coverage.err).toBe(0);
				expect(coverage.out).toContain("conveyor coverage: 1/1");
			}
		}
	});
}, fixtureDeadlineS(10) * 1000);

test("conveyor oracle_lane P_CACHE_CONTROL", async () => {
	await fixture(async (root, run) => {
		copyFileSync(join(repo, ".gitignore"), join(root, ".gitignore"));
		const cache = "formal/conveyor/.lake/build/Audit.olean";
		const source = "formal/conveyor/Audit.lean";
		const otherCache = "formal/other/.lake/Audit.olean";
		for (const dir of ["formal/conveyor/.lake/build", "formal/other/.lake"])
			mkdirSync(join(root, dir), { recursive: true });
		writeFileSync(join(root, source), "def old := true\n");
		expect((await run(["git", "add", "--", ".gitignore", source])).rc).toBe(0);
		writeFileSync(join(root, cache), "generated object");
		const status = () => run(["git", "status", "--porcelain", "--untracked-files=all"]);
		const generated = await status();
		expect(generated.rc, generated.err).toBe(0);
		expect(generated.out).not.toContain(cache);
		writeFileSync(join(root, source), "def changed := false\n");
		writeFileSync(join(root, otherCache), "not the Conveyor cache");
		const changed = await status();
		expect(changed.rc, changed.err).toBe(0);
		const paths = changed.out.trimEnd().split("\n").filter(line => !line.startsWith("A  ")).map(line => line.slice(3));
		expect(paths).toEqual([source, otherCache]);
		expect(() => resolveExtensionRequest(paths, [])).toThrow(`candidate touches unowned paths: ${source}, ${otherCache}`);
	});
}, fixtureDeadlineS(10) * 1000);

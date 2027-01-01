import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { AMPLE, MANIFEST_HEADER, affectedArchive, gate, gateTree, runFocused, runProbe, saveFixture } from "./fresh-gate.helpers.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// CIGATE1 (ompkit-v66l.27.1): the selector the pre-push gate uses to pick the tests a diff affects.
const root = resolve(import.meta.dir, "../..");
const scratchRoot = root.includes("/fresh-gate.") ? resolve(root, "..") : resolve(root, "var/agent-tmp");
// AFFECTEDCALLERS1 (ompkit-th9gj): the module under test comes through AFFECTED_TESTS so the planted
// box runs these tests against the parent selector and fails on its assertion, not on import.
const selector = process.env.AFFECTED_TESTS ?? join(root, "src/affected-tests.ts");
const { declaredScanGlobs } = await import(process.env.AFFECTED_TESTS ?? "../../src/affected-tests.ts");
const decoder = new TextDecoder();

const owned: OwnedTmp[] = [];
afterAll(() => {
	for (const t of owned) t.cleanup();
});

function tree(files: Record<string, string>): string {
	const t = ownedTmp("affected-tests", { root: scratchRoot });
	owned.push(t);
	const dir = t.path;
	for (const [path, body] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), body);
	}
	return dir;
}

function select(dir: string, changed: string[], script = selector): { code: number; tests: string[]; err: string } {
	const result = runSync([process.execPath, "run", "--no-env-file", "--config=/dev/null", script, "--root", dir, "--explain", ...changed.flatMap((path) => ["--changed-file", path])], { deadline_s: 120 });
	return { code: result.rc ?? -1, tests: decoder.decode(result.stdout).split("\n").filter(Boolean), err: decoder.decode(result.stderr) };
}

function scanOnly(dir: string, changed: string[], script = selector): { code: number; tests: string[]; err: string } {
	const result = runSync([process.execPath, "run", "--no-env-file", "--config=/dev/null", script, "--root", dir, "--scan-only", ...changed.flatMap((path) => ["--changed-file", path])], { deadline_s: fixtureDeadlineS(120) });
	return { code: result.rc ?? -1, tests: decoder.decode(result.stdout).split("\n").filter(Boolean), err: decoder.decode(result.stderr) };
}

const FILES: Record<string, string> = {
	"src/leaf.ts": "export const leaf = 1;\n",
	"src/mid.ts": 'import { leaf } from "./leaf.js";\nexport const mid = leaf + 1; // see docs/guide.md\n',
	"src/cli.ts": 'import { mid } from "./mid.ts";\nconsole.log(mid);\n',
	"src/runner.ts": 'export const script = "scripts/tool.sh";\n',
	"scripts/tool.sh": "#!/bin/sh\necho tool\n",
	"docs/guide.md": "# guide\n",
	"tests/cli/leaf.test.ts": 'import { leaf } from "../../src/leaf.ts";\nleaf;\n',
	"tests/cli/via-cli.test.ts": 'import "../../src/cli.ts";\n',
	"tests/cli/spawn-cli.test.ts": 'const cli = resolve(import.meta.dir, "../../src/cli.ts");\n',
	"tests/cli/runner.test.ts": 'import { script } from "../../src/runner.ts";\nscript;\n',
	"tests/cli/tool-gating.test.ts": "export const guard = 1;\n",
	"tests/cli/docs.test.ts": 'readFileSync("docs/guide.md");\n',
	"tests/cli/helper.ts": 'export const help = 1;\n',
	"tests/cli/uses-helper.test.ts": 'import { help } from "./helper.ts";\nhelp;\n',
	"tests/fixtures/sample.test.ts": "fixture input, never a suite\n",
	"tests/cli/tool.test.sh": '#!/bin/sh\nsh "$ROOT/scripts/tool.sh"\n',
	"tests/scripts/runner_test.py": 'open("src/runner.ts")\n',
};

test("imports are followed transitively; a test that names a file runs only when that file changes", () => {
	const dir = tree(FILES);
	try {
		// leaf <- mid (via ./leaf.js meaning leaf.ts) <- cli <- via-cli; spawn-cli names cli.ts, so it is not pulled by leaf.
		const leaf = select(dir, ["src/leaf.ts"]);
		expect(leaf.code).toBe(0);
		expect(leaf.tests).toEqual(["tests/cli/leaf.test.ts", "tests/cli/via-cli.test.ts"]);
		expect(leaf.err).toContain("affected: tests/cli/via-cli.test.ts <- src/leaf.ts");
		expect(select(dir, ["src/cli.ts"]).tests).toEqual(["tests/cli/spawn-cli.test.ts", "tests/cli/tool-gating.test.ts", "tests/cli/via-cli.test.ts"]);
		// A script a source names is a dependency of that source and of the tests importing it; a shell
		// suite naming "$ROOT/scripts/tool.sh" runs too.
		expect(select(dir, ["scripts/tool.sh"]).tests).toEqual(["tests/cli/runner.test.ts", "tests/cli/tool.test.sh"]);
		expect(select(dir, ["src/runner.ts"]).tests).toEqual(["tests/cli/runner.test.ts", "tests/scripts/runner_test.py"]);
		expect(select(dir, ["tests/cli/helper.ts"]).tests).toEqual(["tests/cli/uses-helper.test.ts"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("SELECTRECALL1 a named .md path in source is an edge; a test reading the doc runs; unnamed docs select nothing", () => {
	const dir = tree(FILES);
	try {
		// SELECTRECALL1 (ompkit-rrxut): .md is in the closed NAMED_DATA_EXT list, so src/mid.ts naming
		// docs/guide.md selects the test importing mid.ts too.
		expect(select(dir, ["docs/guide.md"]).tests).toEqual(["tests/cli/docs.test.ts", "tests/cli/via-cli.test.ts"]);
		expect(select(dir, ["CHANGELOG.md", "changelog.d/x.md"]).tests).toEqual([]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});


test("toolchain-and-named-data: a toolchain pin selects every test; a named data file selects its direct and source-naming tests only", () => {
	const allTests = ["tests/cli/direct-data.test.ts", "tests/cli/named-data.test.ts", "tests/cli/unrelated.test.ts"];
	const dir = tree({
		".bun-version": "1.4.5\n",
		"bun.lock": "{}\n",
		".rch/config.toml": "[workers]\n",
		"cases/cases.tsv": "id\tname\n1\talpha\n",
		"src/reads-cases.ts": 'export const cases = readFileSync("cases/cases.tsv", "utf8");\ncases;\n',
		"src/unrelated.ts": "export const unrelated = 1;\n",
		"tests/cli/direct-data.test.ts": 'readFileSync("cases/cases.tsv");\n',
		"tests/cli/named-data.test.ts": 'import { cases } from "../../src/reads-cases.ts";\ncases;\n',
		"tests/cli/unrelated.test.ts": 'import { unrelated } from "../../src/unrelated.ts";\nunrelated;\n',
	});
	try {
		for (const pin of [".bun-version", "bun.lock", ".rch/config.toml"]) {
			const full = selectWithStatus(dir, [pin]);
			expect(full.code, full.err).toBe(0);
			expect(full.tests).toEqual(allTests);
			expect(full.status).toBe(`FULL ${pin}\n`);
		}
		const data = select(dir, ["cases/cases.tsv"]);
		expect(data.code, data.err).toBe(0);
		expect(data.tests).toContain("tests/cli/direct-data.test.ts");
		expect(data.tests).toContain("tests/cli/named-data.test.ts");
		expect(data.tests).not.toContain("tests/cli/unrelated.test.ts");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
test("changed tests run themselves; deleted paths and fixture trees select nothing", () => {
	const dir = tree(FILES);
	try {
		expect(select(dir, ["tests/cli/leaf.test.ts"]).tests).toEqual(["tests/cli/leaf.test.ts"]);
		expect(select(dir, ["tests/cli/gone.test.ts", "src/gone.ts"]).tests).toEqual([]);
		expect(select(dir, ["tests/fixtures/sample.test.ts"]).tests).toEqual([]);
		const bad = select(join(dir, "missing"), ["src/leaf.ts"]);
		expect(bad.code).toBe(2);
		expect(bad.err).toContain("--root is not a directory");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("deleted modules report their tip importers for the changed set", () => {
	const dir = tree(FILES);
	try {
		const run = (changed: string[]) => {
			const result = runSync([process.execPath, "run", "--no-env-file", "--config=/dev/null", selector, "--root", dir, "--importers", ...changed.flatMap((path) => ["--changed-file", path])], { deadline_s: fixtureDeadlineS(120) });
			expect(result.rc).toBe(0);
			return decoder.decode(result.stdout).split("\n").filter(Boolean);
		};
		// src/leaf.ts is imported by src/mid.ts (via ./leaf.js) and tests/cli/leaf.test.ts.
		expect(run(["src/leaf.ts"])).toEqual(["src/mid.ts", "tests/cli/leaf.test.ts"]);
		// An importer reached through a with-extension specifier counts too.
		expect(run(["src/mid.ts"])).toEqual(["src/cli.ts"]);
		// No deletions, no importers.
		expect(run([])).toEqual([]);
		expect(run(["docs/guide.md"])).toEqual([]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("deleted shell libs report tip sourcers: quoted, nested, escaped, heredoc, junk", () => {
	const dir = tree({
		"scripts/lib.sh": "lib_msg() { printf 'ok'; }\n",
		"scripts/tool.sh": '#!/bin/sh\n. "$(dirname "$0")/lib.sh"\necho tool\n',
		"scripts/esc.sh": "#!/bin/sh\nsource my\\ dir/lib.sh\n",
		"my dir/lib.sh": "#!/bin/sh\n",
		"scripts/doc.sh": "#!/bin/sh\ncat <<'EOF'\nsource scripts/lib.sh\nEOF\n",
		"scripts/junk.sh": "#!/bin/sh\necho foo.source bar\na.b; echo hi\n",
		"scripts/exec.sh": '#!/bin/sh\nsh "$ROOT/scripts/lib.sh"\n',
		"scripts/broken.sh": '#!/bin/sh\nsource "never closed\n',
	});
	try {
		const run = (changed: string[]) => {
			const result = runSync([process.execPath, "run", "--no-env-file", "--config=/dev/null", selector, "--root", dir, "--importers", ...changed.flatMap((path) => ["--changed-file", path])], { deadline_s: fixtureDeadlineS(120) });
			expect(result.rc).toBe(0);
			return decoder.decode(result.stdout).split("\n").filter(Boolean);
		};
		// Nested dirname quotes resolve; a heredoc body counts conservatively.
		expect(run(["scripts/lib.sh"])).toEqual(["scripts/doc.sh", "scripts/tool.sh"]);
		// Backslash-escaped blanks resolve to the spaced path.
		expect(run(["my dir/lib.sh"])).toEqual(["scripts/esc.sh"]);
		// Mid-word dots and execution (not sourcing) select nothing.
		expect(run(["scripts/tool.sh"])).toEqual([]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("mutant: without transitive import edges, a src change misses the test that reaches it through cli.ts", () => {
	const dir = tree(FILES);
	try {
		const source = readFileSync(selector, "utf8");
		const oneHop = source.replace("for (const next of importers.get(node) ?? []) {", "for (const next of node === start ? importers.get(node) ?? [] : []) {");
		expect(oneHop).not.toBe(source);
		const mutant = join(dir, "mutant-selector.ts");
		writeFileSync(mutant, oneHop);
		expect(select(dir, ["src/leaf.ts"], mutant).tests).toEqual(["tests/cli/leaf.test.ts"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// FRESHGATEFIXTURE1 (ompkit-fp72.120.16.87): on 2026-11-02 a fixture read by joined path segments and a script module
// imported by a Python test both selected nothing at the push gate, and each failed a release full suite instead.
const MISSED: Record<string, string> = {
	"tests/fixtures/legacy.patch": "diff\n",
	"tests/fixtures/unread.patch": "diff\n",
	"tests/cli/land.test.ts": 'const patch = readFileSync(join(repoRoot, "tests", "fixtures", "legacy.patch"));\n',
	"scripts/bead_lint.py": "def lint(): pass\n",
	"scripts/other_tool.py": "def other(): pass\n",
	"tests/scripts/bead_lint_goal_path_test.py": "import sys\nsys.path.insert(0, str(SCRIPTS))\nimport bead_lint  # noqa: E402\nfrom pysafe import run_bounded\n",
	"tests/scripts/unrelated_test.py": "import json, os.path as p\n",
};

test("FRESHGATEFIXTURE1 a fixture read by joined segments and a script a Python test imports select that test", () => {
	const dir = tree(MISSED);
	try {
		expect(select(dir, ["tests/fixtures/legacy.patch"]).tests).toEqual(["tests/cli/land.test.ts"]);
		expect(select(dir, ["scripts/bead_lint.py"]).tests).toEqual(["tests/scripts/bead_lint_goal_path_test.py"]);
		// Planted negatives: a fixture no test reads and a script no test imports still select nothing.
		expect(select(dir, ["tests/fixtures/unread.patch"]).tests).toEqual([]);
		expect(select(dir, ["scripts/other_tool.py"]).tests).toEqual([]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("FRESHGATEFIXTURE1 mutants: without the fixture or Python-import edges the missed suites select 0 files", () => {
	const dir = tree(MISSED);
	try {
		const source = readFileSync(selector, "utf8");
		// EMBEDDEP1's joined-segment edge also reads join(root, "tests", "fixtures", "legacy.patch"): each
		// edge alone still selects land.test.ts, and only removing both misses it.
		const fixtureEdge = "for (const fixture of fixtures) edge(namers, rel, fixture);";
		const joinedEdge = "if (files.has(joined)) { found.push(joined); break; }";
		const noFixture = source.replace(fixtureEdge, "void fixtures;");
		const noJoined = source.replace(joinedEdge, "void joined;");
		const noBoth = noFixture.replace(joinedEdge, "void joined;");
		const noPython = source.replace("if (files.has(target)) edge(importers, rel, target);", "void target;");
		for (const mutant of [noFixture, noJoined, noPython]) expect(mutant).not.toBe(source);
		expect(noBoth).not.toBe(noFixture);
		for (const [name, text] of [["no-fixture", noFixture], ["no-joined", noJoined], ["no-both", noBoth], ["no-python", noPython]]) writeFileSync(join(dir, `${name}.ts`), text as string);
		expect(select(dir, ["tests/fixtures/legacy.patch"], join(dir, "no-fixture.ts")).tests).toEqual(["tests/cli/land.test.ts"]);
		expect(select(dir, ["tests/fixtures/legacy.patch"], join(dir, "no-joined.ts")).tests).toEqual(["tests/cli/land.test.ts"]);
		// AFFECTEDCALLERS1 rule (f) still reaches land.test.ts: it holds "tests", "fixtures" and
		// "legacy.patch" as separate string literals, so the mutant's selected set stays one suite.
		const noBothSelected = select(dir, ["tests/fixtures/legacy.patch"], join(dir, "no-both.ts"));
		expect(noBothSelected.tests).toEqual(["tests/cli/land.test.ts"]);
		expect(noBothSelected.err).toContain("affected: tests/cli/land.test.ts <- tests/fixtures/legacy.patch (dir-and-basename)");
		expect(select(dir, ["scripts/bead_lint.py"], join(dir, "no-python.ts")).tests).toEqual([]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("wall-budget plan keeps changed tests and the nearest importers, and defers the rest by name", () => {
	const dir = tree({ "timings.json": JSON.stringify({ version: 1, files: { "tests/a.test.ts": 50_000, "tests/b.test.ts": 50_000, "tests/c.test.ts": 50_000, "tests/big.test.ts": 400_000 } }) });
	try {
		const plan = (budget: number, tests: string[], changed: string[] = [], script = selector) => {
			const deferred = join(dir, `deferred-${Math.random().toString(36).slice(2)}`);
			const result = runSync([process.execPath, "run", "--no-env-file", "--config=/dev/null", script, "--plan", "--budget-secs", String(budget), "--workers", "2", "--timings", join(dir, "timings.json"), "--deferred-out", deferred, ...changed.flatMap((path) => ["--changed-file", path]), "--", ...tests], { deadline_s: 120 });
			return { code: result.rc ?? -1, run: decoder.decode(result.stdout).split("\n").filter(Boolean), deferred: existsSync(deferred) ? readFileSync(deferred, "utf8").split("\n").filter(Boolean) : [], err: decoder.decode(result.stderr) };
		};
		// 2 workers, 60 s: a + b predict 50 s; adding c predicts 75 s, so c is deferred.
		const fits = plan(60, ["tests/a.test.ts", "tests/b.test.ts", "tests/c.test.ts"]);
		expect(fits.code).toBe(0);
		expect(fits.run).toEqual(["tests/a.test.ts", "tests/b.test.ts"]);
		expect(fits.deferred).toEqual(["tests/c.test.ts"]);
		expect(fits.err).toContain("focused: deferred tests/c.test.ts (over the 60 s wall budget); the release's full suite runs it");
		// A changed test always runs, even past the budget; the first test always runs.
		expect(plan(60, ["tests/big.test.ts", "tests/a.test.ts"], ["tests/a.test.ts"]).run).toEqual(["tests/big.test.ts", "tests/a.test.ts"]);
		expect(plan(360, ["tests/a.test.ts", "tests/b.test.ts", "tests/c.test.ts"]).deferred).toEqual([]);
		expect(plan(0, ["tests/a.test.ts"]).code).toBe(2);
		// Mutant: a plan that ignores the changed set defers the changed test once the budget is spent.
		const source = readFileSync(selector, "utf8");
		const blind = source.replace("if (pinned.has(test) || changed.has(test) || run.length === 0 || predicted <= budgetMs) {", "if (run.length === 0 || predicted <= budgetMs) {");
		expect(blind).not.toBe(source);
		const mutant = join(dir, "mutant-plan.ts");
		writeFileSync(mutant, blind);
		expect(plan(60, ["tests/big.test.ts", "tests/a.test.ts"], ["tests/a.test.ts"], mutant).deferred).toEqual(["tests/a.test.ts"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a later timing table overrides an earlier one, so an untimed shell suite is planned at its measured time", () => {
	const dir = tree({
		"ci.json": JSON.stringify({ version: 1, files: { "tests/a.test.ts": 10_000 } }),
		"measured.json": JSON.stringify({ version: 1, files: { "tests/slow.test.sh": 300_000 } }),
	});
	try {
		const plan = (...tables: string[]) => {
			const args = tables.flatMap((table) => ["--timings", join(dir, table)]);
			const result = runSync([process.execPath, "run", "--no-env-file", "--config=/dev/null", selector, "--plan", "--budget-secs", "120", "--workers", "4", ...args, "--", "tests/a.test.ts", "tests/slow.test.sh"], { deadline_s: 30 });
			expect(result.rc).toBe(0);
			return new TextDecoder().decode(result.stdout).split("\n").filter(Boolean);
		};
		// Only the CI table: the shell suite is planned at the 10 s default and runs past the budget.
		expect(plan("ci.json")).toEqual(["tests/a.test.ts", "tests/slow.test.sh"]);
		// With the measured table after it, the 300 s suite is known and deferred.
		expect(plan("ci.json", "measured.json")).toEqual(["tests/a.test.ts"]);
		// A missing table is skipped, not fatal.
		expect(plan("ci.json", "absent.json", "measured.json")).toEqual(["tests/a.test.ts"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("--order distance puts changed tests first, then the nearest importers", () => {
	const dir = tree(FILES);
	try {
		const result = runSync([process.execPath, "run", "--no-env-file", "--config=/dev/null", selector, "--root", dir, "--order", "distance", "--changed-file", "src/leaf.ts", "--changed-file", "tests/cli/via-cli.test.ts"], { deadline_s: 120 });
		expect(result.rc).toBe(0);
		expect(decoder.decode(result.stdout).split("\n").filter(Boolean)).toEqual(["tests/cli/via-cli.test.ts", "tests/cli/leaf.test.ts"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// EMBEDDEP1 (ompkit-fp72.120.16.197): four escapes through this selector on 2026-11-04. GROUPREAP1
// changed scripts/pysafe.py and src/kitlib/run.ts; the push ran 4 files and deferred the rest to a
// paused CI, so installer-bootstrap, scratch-orphan-reap and private-index-land-3c broke main. G5
// narrowed rules-fleet/kit-no-force-push.md and broke rx2-rules, which loads rules by id.
function selectWithStatus(dir: string, changed: string[]): { code: number; tests: string[]; err: string; status: string } {
	// The status file lives in its own owned dir, never in DIR: DIR may be the live checkout.
	const holder = ownedTmp("affected-status", { root: scratchRoot });
	try {
		const status = join(holder.path, "status");
		const result = runSync([process.execPath, "run", "--no-env-file", "--config=/dev/null", selector, "--root", dir, "--explain", "--status-out", status,
			...changed.flatMap((path) => ["--changed-file", path])], { deadline_s: fixtureDeadlineS(120) });
		return { code: result.rc ?? -1, tests: decoder.decode(result.stdout).split("\n").filter(Boolean), err: decoder.decode(result.stderr),
			status: existsSync(status) ? readFileSync(status, "utf8") : "" };
	} finally { holder.cleanup(); }
}
const ALL_FILES_TESTS = ["tests/cli/docs.test.ts", "tests/cli/leaf.test.ts", "tests/cli/runner.test.ts", "tests/cli/spawn-cli.test.ts",
	"tests/cli/tool-gating.test.ts", "tests/cli/tool.test.sh", "tests/cli/uses-helper.test.ts", "tests/cli/via-cli.test.ts", "tests/scripts/runner_test.py"];

test("EMBEDDEP1 a planted shared-runtime change (scripts/pysafe.py) is a FULL plan: every test file, status FULL", () => {
	const dir = tree({ ...FILES, "scripts/pysafe.py": "def run():\n    return 0\n" });
	try {
		const full = selectWithStatus(dir, ["scripts/pysafe.py"]);
		expect(full.code, full.err).toBe(0);
		// No fixture test reaches pysafe.py: a path walk alone selects nothing here.
		expect(full.tests).toEqual(ALL_FILES_TESTS);
		expect(full.status).toBe("FULL scripts/pysafe.py\n");
		expect(full.err).toContain("affected-tests: FULL plan: scripts/pysafe.py is a shared runtime, so all 9 test files are affected");
		expect(selectWithStatus(dir, ["src/leaf.ts"]).status).toBe("SELECTED\n");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	// The live tree: each declared shared runtime and toolchain pin is FULL.
	for (const trigger of ["scripts/pysafe.py", "scripts/kitlib_run.py", "src/kitlib/run.ts", ".bun-version", "bun.lock", ".rch/config.toml"]) {
		expect(selectWithStatus(root, [trigger]).status).toBe(`FULL ${trigger}\n`);
	}
}, fixtureDeadlineS(120) * 1000);

test("EMBEDDEP1 a planted embed-input change selects installer-bootstrap through the producer's declared EMBEDS", () => {
	const producer = "#!/usr/bin/env python3\nEMBEDS = {\n    \"installer/install.py\": [\"scripts/payload.py\"]\n}\n";
	const dir = tree({
		...FILES,
		"installer/embed-bootstrap.py": producer,
		"installer/install.py": "# generated from scripts/payload\n",
		"scripts/payload.py": "PAYLOAD = 1\n",
		"tests/cli/installer-bootstrap.test.ts": 'const installer = "installer/install.py";\n',
	});
	try {
		const input = selectWithStatus(dir, ["scripts/payload.py"]);
		expect(input.code, input.err).toBe(0);
		expect(input.tests).toEqual(["tests/cli/installer-bootstrap.test.ts"]);
		expect(input.err).toContain("affected: tests/cli/installer-bootstrap.test.ts <- scripts/payload.py (2 hops)");
		expect(input.status).toBe("SELECTED\n");
		// A malformed declaration fails the plan; it never selects silently from a partial map.
		writeFileSync(join(dir, "installer/embed-bootstrap.py"), "#!/usr/bin/env python3\nEMBEDS = {\n    \"installer/install.py\": \"scripts/payload.py\"\n}\n");
		const malformed = selectWithStatus(dir, ["scripts/payload.py"]);
		expect(malformed.code).toBe(2);
		expect(malformed.err).toContain("EMBEDS in installer/embed-bootstrap.py: installer/install.py must map to a non-empty list of input paths");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	// The live producer's EMBEDS is the map the selector reads, and the one the producer lists.
	const listed = runSync(["python3", "-I", "installer/embed-bootstrap.py", "--list"], { cwd: root, deadline_s: fixtureDeadlineS(30) });
	expect(listed.rc, decoder.decode(listed.stderr)).toBe(0);
	expect(decoder.decode(listed.stdout).split("\n").filter(Boolean)).toEqual(["installer/install.py", "scripts/pysafe.py", "scripts/kitlib_run.py", "src/kitlib/pysafe-source.ts"]);
	expect(selectWithStatus(root, ["installer/embed-bootstrap.py"]).tests).toContain("tests/cli/installer-bootstrap.test.ts");
}, fixtureDeadlineS(120) * 1000);

test("EMBEDDEP1 a planted rules-fleet change selects the suite loading that rule by id; a rules/ change selects the pack harness suite", () => {
	const dir = tree({
		...FILES,
		"scripts/rule-class.ts": "export function loadRuleFile(file: string): string { return file; }\nexport function loadRules(dir: string): string[] { return [dir]; }\n",
		"scripts/harness.ts": 'import { join } from "node:path";\nimport { loadRules } from "./rule-class.ts";\nloadRules(join(process.cwd(), "rules"));\n',
		"rules/kit-y.md": "---\ncondition: y\n---\n",
		"rules-fleet/kit-x.md": "---\ncondition: x\n---\n",
		"rules-fleet/kit-z.md": "---\ncondition: z\n---\n",
		"tests/cli/rx2.test.ts": 'import { loadRuleFile } from "../../scripts/rule-class.ts";\nfor (const name of ["kit-x"]) loadRuleFile(`rules-fleet/${name}.md`);\n',
		"tests/cli/harness.test.ts": 'import { join } from "node:path";\nconst harness = join(import.meta.dir, "../..", "scripts", "harness.ts");\n',
		"tests/cli/unrelated-rule.test.ts": 'import { loadRuleFile } from "../../scripts/rule-class.ts";\nloadRuleFile(process.argv[2] ?? "");\n',
	});
	try {
		const byId = selectWithStatus(dir, ["rules-fleet/kit-x.md"]);
		expect(byId.code, byId.err).toBe(0);
		expect(byId.tests).toEqual(["tests/cli/rx2.test.ts"]);
		expect(selectWithStatus(dir, ["rules-fleet/kit-z.md"]).tests).toEqual([]);
		expect(selectWithStatus(dir, ["rules/kit-y.md"]).tests).toEqual(["tests/cli/harness.test.ts"]);
		// A join("scripts", "harness.ts") segment run names the harness, as a literal path would.
		expect(selectWithStatus(dir, ["scripts/harness.ts"]).tests).toEqual(["tests/cli/harness.test.ts"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	// The live tree: the G5 escape, and the echo-literal and harness suites for a rules/ rule.
	expect(selectWithStatus(root, ["rules-fleet/kit-no-pattern-kill.md"]).tests).toContain("tests/cli/rx2-rules.test.ts");
	const shipped = selectWithStatus(root, ["rules/kit-rea-runtime-shipped.md"]).tests;
	expect(shipped).toContain("tests/cli/echo-literal-rules.test.ts");
	expect(shipped).toContain("tests/cli/ttsr-harness.test.ts");
}, fixtureDeadlineS(30) * 1000);

test("EMBEDDEP1 control: a README-only change selects only the tests that read README, status SELECTED", () => {
	const dir = tree({ ...FILES, "README.md": "# readme\n", "tests/cli/readme.test.ts": "readFileSync(`${ROOT}/README.md`);\n", "scripts/pysafe.py": "X = 1\n" });
	try {
		const readme = selectWithStatus(dir, ["README.md"]);
		expect(readme.code, readme.err).toBe(0);
		expect(readme.tests).toEqual(["tests/cli/readme.test.ts"]);
		expect(readme.status).toBe("SELECTED\n");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test.skipIf(!AMPLE)("EMBEDDEP1 fresh-gate reports a FULL plan as FULL, never as over budget; an exact-tree main-role PASS admits it (needs >= 10 GiB free)", () => {
	const source = readFileSync(gate, "utf8");
	const fx = saveFixture(0, { slots: 8, max_wait_s: 30 });
	try {
		const archive = affectedArchive(fx, 42, 42);
		mkdirSync(join(archive, "scripts"));
		writeFileSync(join(archive, "scripts/pysafe.py"), "def run():\n    return 0\n");
		// A 5 s budget would defer an ordinary selection; a FULL plan is never budgeted.
		fx.env.FRESH_GATE_TEST_BUDGET_SECS = "5";
		const scripts = gateTree(fx, MANIFEST_HEADER);
		const refused = runFocused(fx, source, archive, "scripts/pysafe.py", scripts);
		expect(refused.code, refused.out).toBe(1);
		expect(refused.out).toContain("FRESH-GATE: PLAN FULL trigger=scripts/pysafe.py files=1: a shared runtime changed");
		expect(refused.out).toContain("FRESH-GATE: REFUSED reason=FULL_SUITE_REQUIRED trigger=scripts/pysafe.py files=1 verdict=");
		expect(refused.out).toContain("scripts/full-suite-verdict.sh");
		expect(refused.out).toContain("--judge-role main");
		expect(refused.out).not.toContain("affected-tests plan:");
		expect(refused.out).not.toContain("wall budget");
		expect(refused.out).not.toContain("VERDICT PARTIAL");
		// The exact tree's PASS readback (a stub store standing in for a recorded verdict) admits it.
		const store = join(scripts, "full-suite-verdict-store.py");
		rmSync(store);
		writeFileSync(store, "import sys\nprint('PASS')\nsys.exit(0)\n");
		const reused = runFocused(fx, source, archive, "scripts/pysafe.py", scripts);
		expect(reused.code, reused.out).toBe(0);
		expect(reused.out).toContain("FRESH-GATE: VERDICT FULL_SUITE_REUSED tree=");
		expect(reused.out).not.toContain("affected-tests plan:");
		// FULLHANDOFF1: the br handoff shim admits a DONE claim only from a row whose evidence is complete.
		// The row a reused PASS writes must be complete and name its tree; the refused run's row must not be.
		const row = (out: string) => {
			const line = out.split("\n").findLast((text) => text.startsWith("FRESH-GATE: measured-verdict "));
			expect(line, out).toBeDefined();
			return JSON.parse((line as string).slice("FRESH-GATE: measured-verdict ".length));
		};
		const reusedTree = /FULL_SUITE_REUSED tree=([0-9a-f]{40}) /.exec(reused.out)?.[1];
		expect(row(reused.out).evidence).toEqual({ complete: true, full_suite: { tree: reusedTree, role: "main" }, declared_files: [], files: [] });
		expect(row(refused.out).evidence.complete).toBe(false);
	} finally {
		rmSync(fx.dir, { recursive: true, force: true });
	}
}, 120_000);

test.skipIf(!AMPLE)("EMBEDDEP1 a deferral while ci.yml is paused prints DEFERRED_TO_PAUSED_CI on the verdict and GREEN lines; control: with CI enabled, no such line (needs >= 10 GiB free)", () => {
	const source = readFileSync(gate, "utf8");
	const fx = saveFixture(0, { slots: 8, max_wait_s: 30 });
	try {
		// The gate reads ci.yml's state through gh; this fixture gh answers from FAKE_CI_STATE.
		const gh = join(fx.dir, "bin", "gh");
		writeFileSync(gh, '#!/bin/sh\n[ "$1 $2" = "api repos/{owner}/{repo}/actions/workflows/ci.yml" ] || exit 9\nprintf \'%s\\n\' "$FAKE_CI_STATE"\n');
		chmodSync(gh, 0o755);
		const archive = affectedArchive(fx, 42, 42);
		for (const n of [2, 3]) writeFileSync(join(archive, `tests/cli/mod${n}.test.ts`), `import { expect, test } from "bun:test";\nimport { answer } from "../../lib/mod.ts";\ntest("answer ${n}", () => { expect(answer()).toBe(42); });\n`);
		fx.env.FRESH_GATE_TEST_BUDGET_SECS = "5";
		const marker = "FRESH-GATE: DEFERRED_TO_PAUSED_CI: 2 files (ci.yml state=disabled_manually): CI is not running, so these were not tested";
		fx.env.FAKE_CI_STATE = "disabled_manually";
		const paused = runFocused(fx, source, archive, "lib/mod.ts\ntests/cli/mod3.test.ts");
		expect(paused.code, paused.out).toBe(0);
		expect(paused.out).toContain("FRESH-GATE: VERDICT PARTIAL files=1 ran=1 deferred=tests/cli/mod.test.ts,tests/cli/mod2.test.ts: CI runs the deferred files");
		expect(paused.out).toContain(marker);
		fx.env.FAKE_CI_STATE = "active";
		const enabled = runFocused(fx, source, archive, "lib/mod.ts\ntests/cli/mod3.test.ts");
		expect(enabled.code, enabled.out).toBe(0);
		expect(enabled.out).toContain("FRESH-GATE: VERDICT PARTIAL files=1 ran=1");
		expect(enabled.out).not.toContain("DEFERRED_TO_PAUSED_CI");
		// The GREEN line carries the deferral and its list; with CI enabled it does not.
		const green = (state: string) => runProbe(fx, source,
			`mkdir -p "$WORK"\nprintf 'tests/cli/mod.test.ts\\ntests/cli/mod2.test.ts\\n' >"$WORK/excluded"\nprintf '${state}\\n' >"$WORK/ci-state"\nCOMMIT=abc\njudge_budget 10 2 0`);
		const pausedGreen = green("disabled_manually");
		expect(pausedGreen.code, pausedGreen.out).toBe(0);
		const pausedLine = pausedGreen.out.split("\n").find(line => line.startsWith("FRESH-GATE: GREEN commit=abc elapsed=10s tests=2s queued=0s judged=8s "));
		expect(pausedLine).toContain("judged_basis=wall");
		expect(pausedLine).toContain("DEFERRED_TO_PAUSED_CI: 2 files (ci.yml state=disabled_manually): tests/cli/mod.test.ts,tests/cli/mod2.test.ts");
		const enabledGreen = green("active");
		const enabledLine = enabledGreen.out.split("\n").find(line => line.startsWith("FRESH-GATE: GREEN commit=abc elapsed=10s tests=2s queued=0s judged=8s "));
		expect(enabledLine).toContain("judged_basis=wall");
		expect(enabledGreen.out).not.toContain("DEFERRED_TO_PAUSED_CI");
	} finally {
		rmSync(fx.dir, { recursive: true, force: true });
	}
}, 240_000);

test("EXTLOADGATE1 a staged extensions/*.ts or package.json change selects the package load gate suite", () => {
	const dir = tree({
		...FILES,
		"extensions/kit-mail-wake.ts": 'import { woken } from "../src/plane-tern.ts";\nexport const woken = 1;\n',
		"src/plane-tern.ts": "export const woken = 1;\n",
		"src/only.ts": "export const only = 1;\n",
		"tests/cli/only.test.ts": 'import { only } from "../../src/only.ts";\nonly;\n',
		"tests/cli/package-release.test.ts": 'import { expect, test } from "bun:test";\ntest("loads", () => { expect(1).toBe(1); });\n',
		"package.json": '{ "name": "fixture" }\n',
	});
	try {
		// Planted: the shipped extension is imported by no test, yet the load gate suite is selected.
		expect(select(dir, ["extensions/kit-mail-wake.ts"]).tests).toEqual(["tests/cli/package-release.test.ts"]);
		expect(select(dir, ["package.json"]).tests).toEqual(["tests/cli/package-release.test.ts"]);
		// Control: a src-only change no extension imports selects only its own suite.
		expect(select(dir, ["src/only.ts"]).tests).toEqual(["tests/cli/only.test.ts"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// NAMEDSUITE1 (ompkit-1ra0d.218.1): tests/cli/br-shim.test.sh builds the path of scripts/br-shim.sh at run time, so no literal
// reference selected it when REVIEWROUTE1 changed the script; it failed five cases at the release verdict instead.
const NAMED: Record<string, string> = {
	"scripts/shim.sh": "#!/bin/sh\necho shim\n",
	"tests/cli/shim.test.sh": '#!/bin/sh\nDIR=scripts\nsh "$ROOT/$DIR/sh""im.sh"\n',
	"scripts/lib.py": "def lib(): pass\n",
	"tests/cli/lib.test.sh": '#!/bin/sh\nPY=li\npython3 "$ROOT/scripts/${PY}b.py"\n',
	"tests/cli/orphan.test.sh": "#!/bin/sh\necho orphan\n",
};

test("NAMEDSUITE1 a suite named after the script it judges is selected when that script changes, whatever path it builds at run time", () => {
	const dir = tree(NAMED);
	try {
		expect(select(dir, ["scripts/shim.sh"]).tests).toEqual(["tests/cli/shim.test.sh"]);
		expect(select(dir, ["scripts/lib.py"]).tests).toEqual(["tests/cli/lib.test.sh"]);
		// Controls: a suite with no same-stem source is selected only by itself, and the named edge is one hop only.
		expect(select(dir, ["tests/cli/orphan.test.sh"]).tests).toEqual(["tests/cli/orphan.test.sh"]);
		expect(select(dir, ["scripts/shim.sh"]).err).toContain("affected: tests/cli/shim.test.sh <- scripts/shim.sh");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("NAMEDSUITE1 mutant: without the naming edge the same change selects nothing", () => {
	const dir = tree(NAMED);
	try {
		const source = readFileSync(selector, "utf8");
		const mutated = source.replace("for (const target of suiteNamedTargets(rel, files)) edge(namers, rel, target);", "");
		expect(mutated).not.toBe(source);
		const mutant = join(dir, "mutant-selector.ts");
		writeFileSync(mutant, mutated);
		expect(select(dir, ["scripts/shim.sh"], mutant).tests).toEqual([]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
// TREESCAN1 (ompkit-fl9ry): PIPELINE1 (f70ba27f) landed with the fresh gate GREEN, then
// tests/cli/ownership-registry.test.ts failed on main (UNREGISTERED_PID_WRITER for the new
// src/bead-pipeline.ts): the suite scans the whole src tree, so no import edge reaches a brand-new
// file. A suite declares its scanned scope in a marker comment line (the marker name is assembled
// below so this file's own text never reads as a declaration); the selector runs the suite whenever
// a file under that scope is added or modified. The planted test replays the PIPELINE1 miss.
const SCAN_MARK = "AFFECTED" + "-SCAN:";
const SCANNED: Record<string, string> = {
	"src/old.ts": "export const old = 1;\n",
	"src/new.ts": "export const added = 1;\n",
	"tests/cli/ownership-registry.test.ts":
		`// ${SCAN_MARK} src/**/*.ts extensions/**/*.ts\n` +
		'import { old } from "../../src/old.ts";\nold;\n',
	"tests/cli/unrelated.test.ts": 'import { old } from "../../src/old.ts";\nold;\n',
};

test("TREESCAN1 control: a change adding a new src file selects the suite declaring that scope", () => {
	const dir = tree(SCANNED);
	try {
		const selected = select(dir, ["src/new.ts"]);
		expect(selected.code).toBe(0);
		expect(selected.tests).toEqual(["tests/cli/ownership-registry.test.ts"]);
		expect(selected.err).toContain("affected: tests/cli/ownership-registry.test.ts <- src/new.ts");
		// A modified file under the scope selects it too, without pulling anything else in.
		expect(select(dir, ["src/old.ts"]).tests).toEqual(["tests/cli/ownership-registry.test.ts", "tests/cli/unrelated.test.ts"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("TREESCAN1 planted: without the scope declaration the same new src file selects nothing", () => {
	const undeclared = {
		...SCANNED,
		"tests/cli/ownership-registry.test.ts": 'import { old } from "../../src/old.ts";\nold;\n',
	};
	const dir = tree(undeclared);
	try {
		// No import or naming edge reaches a brand-new file, so dropping the declaration drops the
		// suite: this is the PIPELINE1 miss replayed, and the control above fails on this tree.
		expect(select(dir, ["src/new.ts"]).tests).toEqual([]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("TREESCAN1 scan-only control: declared scan suite is pinned and unrelated suite omitted", () => {
	const dir = tree({ ...SCANNED, "src/brief.ts": "export const brief = 1;\n" });
	try {
		const selected = scanOnly(dir, ["src/brief.ts"]);
		expect(selected.code).toBe(0);
		expect(selected.tests).toEqual(["tests/cli/ownership-registry.test.ts"]);
		expect(selected.err).toContain("affected-tests scan-only: 1 pinned source-scan test(s)");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("TREESCAN1 scan-only planted: without the declaration the suite is not pinned", () => {
	const dir = tree({ ...SCANNED, "src/brief.ts": "export const brief = 1;\n", "tests/cli/ownership-registry.test.ts": 'import { old } from "../../src/old.ts";\nold;\n' });
	try {
		const selected = scanOnly(dir, ["src/brief.ts"]);
		expect(selected.code).toBe(0);
		expect(selected.tests).toEqual([]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// TREESCAN1 production wiring: the suites that declare a scanned scope in the real tree must be
// selected for a brand-new file under that scope. This reads the production declaration lines, so
// deleting one fails this test; the synthetic fixture control above cannot catch that.
const PRODUCTION_SCANS = [
	"tests/cli/ownership-registry.test.ts",
	"tests/cli/absolute-imports.test.ts",
	"tests/cli/no-agent-mail-restart.test.ts",
];

test("TREESCAN1 production: every declared suite is selected for a new file in its scope", () => {
	for (const suite of PRODUCTION_SCANS) {
		const globs = declaredScanGlobs(readFileSync(join(root, suite), "utf8"));
		expect({ suite, declared: globs.length > 0 }).toEqual({ suite, declared: true });
	}
	const probe = "src/zz-treescan-probe-do-not-add.ts";
	expect(existsSync(join(root, probe))).toBe(false);
	const selected = select(root, [probe]);
	expect(selected.code).toBe(0);
	expect(selected.tests).toEqual(expect.arrayContaining(PRODUCTION_SCANS));
}, fixtureDeadlineS(120) * 1000);

const PLAN_DEADLINE_S = 120;
function planWithRoot(dir: string, changed: string[], tests: string[], planner = selector): { code: number; run: string[]; deferred: string[]; err: string } {
	const deferred = join(dir, `deferred-${Math.random().toString(36).slice(2)}`);
	const result = runSync([process.execPath, "run", "--no-env-file", "--config=/dev/null", planner, "--plan", "--root", dir,
		"--budget-secs", "120", "--workers", "2", "--timings", join(dir, "timings.json"), "--deferred-out", deferred,
		...changed.flatMap((path) => ["--changed-file", path]), "--", ...tests], { deadline_s: PLAN_DEADLINE_S });
	return {
		code: result.rc ?? -1,
		run: decoder.decode(result.stdout).split("\n").filter(Boolean),
		deferred: existsSync(deferred) ? readFileSync(deferred, "utf8").split("\n").filter(Boolean) : [],
		err: decoder.decode(result.stderr),
	};
}

test("TREESCAN1 pinned: a declared scan test runs and is never deferred at 2 workers", () => {
	const decl = `// ${SCAN_MARK} src/**/*.ts extensions/**/*.ts\n`;
	const heavy = ["tests/cli/heavy-a.test.ts", "tests/cli/heavy-b.test.ts", "tests/cli/heavy-c.test.ts"];
	const files: Record<string, string> = {
		"src/new.ts": "export const added = 1;\n",
		"tests/cli/ownership-registry.test.ts": `${decl}export const x = 1;\n`,
		"timings.json": JSON.stringify({ version: 1, files: {
			"tests/cli/heavy-a.test.ts": 200000,
			"tests/cli/heavy-b.test.ts": 200000,
			"tests/cli/heavy-c.test.ts": 200000,
			"tests/cli/ownership-registry.test.ts": 5000,
		} }),
	};
	for (const test of heavy) files[test] = "export const heavy = 1;\n";
	const dir = tree(files);
	try {
		const first = heavy[0] as string;
		const ordering = [first, "tests/cli/ownership-registry.test.ts", ...heavy.slice(1)];
		const planned = planWithRoot(dir, ["src/new.ts"], ordering);
		expect(planned.code).toBe(0);
		// The first test always runs; the pinned scan suite runs with it even though the 200 s
		// heavies blow the 120 s budget at 2 workers; the rest defer to CI.
		expect(planned.run).toEqual([first, "tests/cli/ownership-registry.test.ts"]);
		expect(planned.deferred).toEqual(heavy.slice(1));
		expect(planned.err).toContain("affected-tests plan: run 2, defer 2,");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// AFFECTEDCALLERS1 (ompkit-th9gj): a suite that builds a script path as join(root, "scripts", file)
// over a bare-name array holds the directory and basename literals apart, so no literal path names
// scripts/tool.py and it was never selected when the script changed. Rule (f): every directory
// component and the basename as separate string literals selects the suite, one hop out.
// CLIGUARDPIN1 (ompkit-rrxut.1): a change to src/cli.ts or src/commands.ts can drop a tool-backed
// verb from a stock runner while the optional wall budget defers tests/cli/tool-gating.test.ts.
// The guard is pinned on exactly those two registry paths, stays deferrable otherwise, and a
// missing guard refuses the route instead of reporting complete coverage. Only this fixture reads
// AFFECTED_TEST_SELECTOR so the planted box can run the parent planner.
test("CLIGUARDPIN1 stock-runner guard is pinned past the budget on registry changes only", () => {
	const planner = process.env.AFFECTED_TEST_SELECTOR ?? join(root, "src/affected-tests.ts");
	const guard = "tests/cli/tool-gating.test.ts";
	const heavy = ["tests/cli/pin-heavy-a.test.ts", "tests/cli/pin-heavy-b.test.ts", "tests/cli/pin-heavy-c.test.ts"];
	const files: Record<string, string> = {
		"src/cli.ts": "export const cli = 1;\n",
		"src/commands.ts": "export const commands = 1;\n",
		"src/other.ts": "export const other = 1;\n",
		[guard]: 'const paths = ["../../src/cli.ts", "../../src/commands.ts", "../../src/other.ts"];\npaths;\n',
		"timings.json": JSON.stringify({ version: 1, files: {
			"tests/cli/pin-heavy-a.test.ts": 200000,
			"tests/cli/pin-heavy-b.test.ts": 200000,
			"tests/cli/pin-heavy-c.test.ts": 200000,
			"tests/cli/tool-gating.test.ts": 5000,
		} }),
	};
	for (const test of heavy) files[test] = "export const heavy = 1;\n";
	const dir = tree(files);
	try {
		const first = heavy[0] as string;
		const ordering = [first, guard, ...heavy.slice(1)];
		for (const route of ["src/cli.ts", "src/commands.ts"]) {
			const planned = planWithRoot(dir, [route], ordering, planner);
			expect(planned.code, planned.err).toBe(0);
			expect(planned.err).toContain("affected-tests plan:");
			// The 200 s first test exhausts the 120 s budget at 2 workers; only the pinned guard
			// still runs with it, and the remaining optional suites defer.
			expect(planned.run).toEqual([first, guard]);
			expect(planned.deferred).toEqual(heavy.slice(1));
		}
		// Without a registry change the guard is selected only through its naming edge, so the
		// exhausted budget defers it like any other optional suite.
		const optional = planWithRoot(dir, ["src/other.ts"], ordering, planner);
		expect(optional.code, optional.err).toBe(0);
		expect(optional.run).toEqual([first]);
		expect(optional.deferred).toEqual([guard, ...heavy.slice(1)]);
		const missing = tree({
			"src/cli.ts": "export const cli = 1;\n",
			"src/commands.ts": "export const commands = 1;\n",
		});
		try {
			for (const route of ["src/cli.ts", "src/commands.ts"]) {
				const refused = select(missing, [route], planner);
				expect(refused.code).toBe(2);
				expect(refused.err).toContain(`stock-runner guard ${guard} is missing on ${route}`);
			}
		} finally {
			rmSync(missing, { recursive: true, force: true });
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("AFFECTEDCALLERS1 dir-and-basename: a test joining scripts and a bare-name array is selected with the rule's explain line", () => {
	const dir = tree({
		"scripts/tool.py": "print('tool')\n",
		"scripts/nested/sub.py": "print('sub')\n",
		"tests/cli/copy-tool.test.ts":
			'import { join } from "node:path";\nconst root = join(import.meta.dir, "../..");\nfor (const file of ["tool.py"]) copyFileSync(join(root, "scripts", file), file);\n',
		"tests/cli/copy-nested.test.ts":
			'import { join } from "node:path";\nconst root = join(import.meta.dir, "../..");\nfor (const file of ["sub.py"]) copyFileSync(join(root, "scripts", "nested", file), file);\n',
		"tests/cli/missing-nested.test.ts":
			'import { join } from "node:path";\nconst root = join(import.meta.dir, "../..");\nfor (const file of ["sub.py"]) copyFileSync(join(root, "scripts", file), file);\n',
	});
	try {
		const selected = select(dir, ["scripts/tool.py"]);
		expect(selected.code, selected.err).toBe(0);
		expect(selected.tests).toEqual(["tests/cli/copy-tool.test.ts"]);
		expect(selected.err).toContain("affected: tests/cli/copy-tool.test.ts <- scripts/tool.py (dir-and-basename)");
		// A nested changed path needs every directory component, not just the outer one.
		const nested = select(dir, ["scripts/nested/sub.py"]);
		expect(nested.code, nested.err).toBe(0);
		expect(nested.tests).toEqual(["tests/cli/copy-nested.test.ts"]);
		expect(nested.err).toContain("affected: tests/cli/copy-nested.test.ts <- scripts/nested/sub.py (dir-and-basename)");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("AFFECTEDCALLERS1 basename-alone-not-selected: only the basename, only the directory, or a quoted comment does not select", () => {
	const dir = tree({
		"scripts/tool.py": "print('tool')\n",
		"tests/cli/basename-only.test.ts": 'const name = "tool.py";\nexport { name };\n',
		"tests/cli/dir-only.test.ts": 'const dir = "scripts";\nexport { dir };\n',
		"tests/cli/comment-only.test.ts": '// "scripts" and "tool.py" are joined at runtime\nexport {};\n',
	});
	try {
		expect(select(dir, ["scripts/tool.py"]).tests).toEqual([]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// GATEPREEXISTING1 (ompkit-ae77j): a candidate is excused for an affected test that is already red at
// the base on this host, with a named row carrying both the base and candidate results; a file green
// at base and red at the candidate still refuses. The quarantine store validates rows independently:
// a store error on a row unrelated to the failing files is reported and the valid member still excuses.
import { afterAll, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const root = resolve(import.meta.dir, "../..");
const store = process.env.FULL_SUITE_STORE ?? join(root, "scripts/full-suite-verdict-store.py");
const scratch = ownedTmp("gate-pre-existing");
afterAll(cleanupAllOwnedTmp);

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function fixtureEnv(dir: string, extra: Record<string, string> = {}): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	delete env.GIT_DIR;
	delete env.GIT_WORK_TREE;
	env.GIT_CEILING_DIRECTORIES = dir;
	return { ...env, ...extra };
}

function command(argv: string[], cwd: string, dir: string, extra: Record<string, string> = {}) {
	return runFixture(argv, { cwd, env: fixtureEnv(dir, extra), floor_s: fixtureDeadlineS(120) });
}

function git(repo: string, dir: string, ...args: string[]) {
	const result = command(["git", ...args], repo, dir);
	expect(decode(result.stderr)).toBe("");
	expect(result.rc).toBe(0);
	return decode(result.stdout).trim();
}

interface BaseFixture {
	dir: string;
	repo: string;
	base: string;
	candidateRows: string;
	failing: string;
}

/** Two commits: base has always-red failing and always-green passing; candidate keeps red red and turns green red. */
function baseFixture(label: string): BaseFixture {
	const owned = ownedTmp(`gate-pre-existing-${label}`);
	const dir = owned.path;
	const repo = join(dir, "repo");
	const hooks = join(dir, "empty-hooks");
	mkdirSync(repo, { recursive: true });
	mkdirSync(hooks, { recursive: true });
	git(repo, dir, "init", "-b", "main", "-q");
	git(repo, dir, "config", "user.name", "t");
	git(repo, dir, "config", "user.email", "t@t");
	mkdirSync(join(repo, "tests"), { recursive: true });
	writeFileSync(join(repo, "tests", "always-red.test.sh"), "#!/bin/sh\nexit 1\n");
	writeFileSync(join(repo, "tests", "always-green.test.sh"), "#!/bin/sh\nexit 0\n");
	git(repo, dir, "-c", `core.hooksPath=${hooks}`, "add", ".");
	git(repo, dir, "-c", `core.hooksPath=${hooks}`, "commit", "-qm", "base [test]");
	const base = git(repo, dir, "rev-parse", "HEAD");
	writeFileSync(join(repo, "tests", "always-red.test.sh"), "#!/bin/sh\n# candidate edit\nexit 1\n");
	writeFileSync(join(repo, "tests", "always-green.test.sh"), "#!/bin/sh\nexit 1\n");
	git(repo, dir, "-c", `core.hooksPath=${hooks}`, "add", ".");
	git(repo, dir, "-c", `core.hooksPath=${hooks}`, "commit", "-qm", "candidate [test]");
	const candidateRows = join(dir, "candidate-rows.json");
	writeFileSync(candidateRows, JSON.stringify([
		{ path: "tests/always-red.test.sh", rc: 1, test_failures: 1 },
		{ path: "tests/always-green.test.sh", rc: 1, test_failures: 1 },
	]));
	return { dir, repo, base, candidateRows, failing: join(dir, "failing.txt") };
}

function runBaseRed(f: BaseFixture, failing: string[]) {
	writeFileSync(f.failing, failing.join("\n") + "\n");
	const done = command(
		["bun", join(root, "scripts", "base-red.ts"), "--repo", f.repo, "--base", f.base,
			"--work-dir", join(f.dir, "work"), "--failing-file", f.failing, "--candidate-rows", f.candidateRows],
		f.dir, f.dir,
	);
	return { rc: done.rc, out: decode(done.stdout) + decode(done.stderr) };
}

test("base red: candidate whose only failure is red at base pushes green with the named base and candidate row", () => {
	const f = baseFixture("base-red");
	const result = runBaseRed(f, ["tests/always-red.test.sh"]);
	expect(result.rc).toBe(0);
	expect(result.out).toContain("BASE_RED tests/always-red.test.sh base_rc=1 candidate_rc=1");
	expect(result.out).toContain("verdict=ALLOW");
}, fixtureDeadlineS(120) * 1000);

test("parent reproduction: green at base and red at candidate still refuses", () => {
	const f = baseFixture("parent-reproduction");
	const result = runBaseRed(f, ["tests/always-green.test.sh"]);
	expect(result.rc).toBe(1);
	expect(result.out).toContain("TURNED_RED tests/always-green.test.sh base_rc=0 candidate_rc=1");
	expect(result.out).toContain("verdict=TURNED_RED");
}, fixtureDeadlineS(120) * 1000);

const FILE = "tests/cli/f0.test.ts";
const BEAD = "ompkit-flk1";
const FLAKY = "flaky one";

interface StoreFixture {
	repo: string;
	tree: string;
	record: string;
}

function storeFixture(label: string, alwaysFail: boolean, cache: string): StoreFixture {
	const dir = join(scratch.path, label);
	const repo = join(dir, "repo");
	mkdirSync(join(repo, "tests/cli"), { recursive: true });
	mkdirSync(join(repo, "scripts"), { recursive: true });
	mkdirSync(cache, { recursive: true });
	copyFileSync(join(root, "scripts/kitlib-tmp.sh"), join(repo, "scripts/kitlib-tmp.sh"));
	writeFileSync(join(repo, "tests/cli/f0.test.ts"),
		`import { expect, test } from "bun:test";\nimport { existsSync, readFileSync, writeFileSync } from "node:fs";\n` +
		`const n = (existsSync("attempt-0") ? Number(readFileSync("attempt-0", "utf8")) : 0) + 1;\n` +
		`writeFileSync("attempt-0", String(n));\n` +
		`test(${JSON.stringify(FLAKY)}, () => { expect(n).toBeGreaterThan(${alwaysFail ? 99 : 1}); });\n`);
	git(repo, dir, "init", "-q", "--template=", "-b", "main");
	git(repo, dir, "config", "user.email", "fixture@example.invalid");
	git(repo, dir, "config", "user.name", "fixture");
	git(repo, dir, "add", ".");
	git(repo, dir, "commit", "-qm", "fixture [test]");
	const sha = git(repo, dir, "rev-parse", "HEAD");
	const tree = git(repo, dir, "rev-parse", "HEAD^{tree}");
	const before = new Set(existsSync(cache) ? readdirSync(cache) : []);
	command(["sh", join(root, "scripts/full-suite-verdict.sh"), "--repo", repo, "--commit", sha,
		"--judge-role", "main", "--archive-dir", repo, "--cache-dir", cache], root, dir,
		{ FULL_SUITE_JOBS: "1", FULL_SUITE_REMOTE: "0" });
	const record = readdirSync(cache).find(file => file.endsWith(".json") && file.startsWith(tree) && !before.has(file));
	expect(record).toBeDefined();
	return { repo, tree, record: record! };
}

test("quarantine row: store error on an unrelated row reports and continues", () => {
	const dir = join(scratch.path, "quarantine-row");
	const cache = join(dir, "cache");
	mkdirSync(cache, { recursive: true });
	const evidence = storeFixture("quarantine-evidence", false, cache);
	const failingRecord = storeFixture("quarantine-failing", true, cache);
	const fakeBr = join(dir, "br");
	writeFileSync(fakeBr, "#!/bin/sh\nprintf '[{\"id\":\"%s\",\"status\":\"open\"}]\\n' \"$2\"\n", { mode: 0o755 });
	const validRow = { path: FILE, bead: BEAD, evidence: evidence.record };
	const unrelatedBrokenRow = { path: "tests/cli/apply-policy.test.ts", bead: BEAD };
	const quarantine = join(dir, "quarantine.json");
	writeFileSync(quarantine, JSON.stringify([validRow, unrelatedBrokenRow]));
	const rows = join(dir, "rows.json");
	const declared = join(dir, "declared");
	const log = join(dir, "tests.out");
	writeFileSync(rows, JSON.stringify([
		{ path: FILE, rc: 1, test_failures: 1 },
		{ path: "tests/cli/ok.test.ts", rc: 0 },
	]));
	writeFileSync(declared, `${FILE}\ntests/cli/ok.test.ts\n`);
	writeFileSync(log, `${FILE}:\n(fail) ${FLAKY} [12.00ms]\n`);
	const excused = command(["python3", store, "quarantine-excuse", "--repo", root, "--cache-dir", cache,
		"--quarantine", quarantine, "--rows", rows, "--declared", declared, "--judge-root", root,
		"--log", log, "--br", fakeBr], root, dir);
	const excusedErr = decode(excused.stderr);
	expect(excused.rc).toBe(0);
	expect(decode(excused.stdout)).toContain(`QUARANTINED ${FILE} (${BEAD})`);
	expect(excusedErr).toContain("QUARANTINE_ROW_ERROR: quarantine row tests/cli/apply-policy.test.ts");
	expect(excusedErr).not.toContain("VERDICT_STORE_ERROR");
	// The complete-suite read path also reports the unrelated row error and still reads the valid member PASS.
	const read = command(["python3", store, "require-pass", "--repo", failingRecord.repo, "--tree", failingRecord.tree,
		"--role", "main", "--judge-root", root, "--suite-root", failingRecord.repo, "--cache-dir", cache,
		"--quarantine", quarantine, "--br", fakeBr], root, dir);
	expect(read.rc).toBe(0);
	expect(decode(read.stdout).trim()).toBe("PASS");
	expect(decode(read.stderr)).toContain("QUARANTINED ");
	expect(decode(read.stderr)).toContain("QUARANTINE_ROW_ERROR: quarantine row tests/cli/apply-policy.test.ts");
}, fixtureDeadlineS(180) * 1000);

import { afterAll, expect, test } from "bun:test";
import { basename, delimiter, join, resolve } from "node:path";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

// VERDICTPYTHON1: the expected local producer python comes from the pinned runtime
// the reader computes itself (fixed-env's python3 via suite-metrics), never the store
// caller's sys.version and never a field of the record itself.
const root = resolve(import.meta.dir, "../..");
const scratch = ownedTmp("verdict-producer-python").path;
afterAll(cleanupAllOwnedTmp);
const baseEnv = { ...process.env, GIT_CEILING_DIRECTORIES: scratch, FULL_SUITE_JOBS: "1", FULL_SUITE_REMOTE: "0" };
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
// RERUNEXEC1: the store module under test; a planted-parent box points this at the parent copy.
const storeUnderTest = process.env.FULL_SUITE_STORE_UNDER_TEST ?? join(root, "scripts/full-suite-verdict-store.py");
const verdictUnderTest = process.env.FULL_SUITE_VERDICT_UNDER_TEST ?? join(root, "scripts/full-suite-verdict.sh");
const judgeRootUnderTest = process.env.FULL_SUITE_JUDGE_ROOT_UNDER_TEST ?? root;
type Env = Record<string, string | undefined>;
function command(argv: string[], cwd: string, env: Env = baseEnv) {
	return runFixture(argv, { cwd, env, floor_s: 120 });
}
function git(repo: string, ...args: string[]) {
	const result = command(["git", "-C", repo, ...args], repo);
	expect(decode(result.stderr)).toBe("");
	expect(result.rc).toBe(0);
	return decode(result.stdout).trim();
}
function produce(name: string) {
	const repo = join(scratch, name);
	const cache = join(scratch, `${name}-cache`);
	mkdirSync(join(repo, "tests/cli"), { recursive: true });
	mkdirSync(join(repo, "scripts"));
	copyFileSync(join(root, "scripts/kitlib-tmp.sh"), join(repo, "scripts/kitlib-tmp.sh"));
	writeFileSync(join(repo, "tests/cli/green_test.py"), "print('green ok')\n");
	git(repo, "init", "-q", "--template=", "-b", "main");
	git(repo, "config", "user.email", "fixture@example.invalid");
	git(repo, "config", "user.name", "fixture");
	git(repo, "add", ".");
	git(repo, "commit", "-qm", "fixture [test]");
	const sha = git(repo, "rev-parse", "HEAD");
	const tree = git(repo, "rev-parse", "HEAD^{tree}");
	const result = command(["sh", verdictUnderTest, "--repo", repo, "--commit", sha,
		"--judge-role", "main", "--archive-dir", repo, "--cache-dir", cache], root);
	expect(decode(result.stderr)).not.toContain("VERDICT FAIL");
	expect(result.rc).toBe(0);
	const filename = readdirSync(cache).find(file => file.endsWith(".json") && file.startsWith(tree));
	expect(filename).toBeDefined();
	const recordPath = join(cache, filename!);
	const record = JSON.parse(readFileSync(recordPath, "utf8"));
	expect(record.verdict).toBe("PASS");
	return { repo, cache, recordPath, record, tree };
}
function plantMutated(box: string, recordPath: string, record: unknown) {
	const cache = join(scratch, `${box}-cache`);
	mkdirSync(cache, { recursive: true });
	const name = basename(recordPath);
	writeFileSync(join(cache, name), JSON.stringify(record));
	copyFileSync(recordPath.slice(0, -5) + ".log", join(cache, name.slice(0, -5) + ".log"));
	return cache;
}
function requirePass(repo: string, cache: string, tree: string, env: Env = baseEnv) {
	return command(["python3", storeUnderTest, "require-pass", "--repo", repo, "--tree", tree, "--role", "main",
		"--judge-root", judgeRootUnderTest, "--suite-root", repo, "--cache-dir", cache], root, env);
}
function listRecords(repo: string, cache: string) {
	const result = command(["python3", storeUnderTest, "list", "--repo", repo,
		"--judge-root", judgeRootUnderTest, "--cache-dir", cache], root);
	expect(result.rc).toBe(0);
	return JSON.parse(decode(result.stdout)) as { records: { record: string; integrity: string; reason: string }[] };
}

test("a row with a foreign python version is refused", () => {
	const f = produce("foreign-python");
	const tampered = JSON.parse(JSON.stringify(f.record));
	tampered.evidence.files[0].judge.python = "0.0.0-foreign";
	const cache = plantMutated("foreign-python", f.recordPath, tampered);
	const refused = requirePass(f.repo, cache, f.tree);
	expect(refused.rc).toBe(1);
	expect(decode(refused.stdout).trim()).toBe("MISS");
	const entry = listRecords(f.repo, cache).records.find(row => row.record === basename(f.recordPath));
	expect(entry?.integrity).toBe("INVALID");
	expect(entry?.reason).toContain("incomplete");
}, fixtureDeadlineS(180) * 1000);

test("a record from another environment digest is refused", () => {
	const f = produce("foreign-env");
	expect(typeof f.record.environment?.PATH).toBe("string");
	const tampered = JSON.parse(JSON.stringify(f.record));
	tampered.environment.PATH = `${tampered.environment.PATH}:/nonexistent-fixture-entry`;
	const cache = plantMutated("foreign-env", f.recordPath, tampered);
	const refused = requirePass(f.repo, cache, f.tree);
	expect(refused.rc).toBe(1);
	expect(decode(refused.stdout).trim()).toBe("MISS");
	const entry = listRecords(f.repo, cache).records.find(row => row.record === basename(f.recordPath));
	expect(entry?.integrity).toBe("INVALID");
	expect(entry?.reason).toContain("differs from its runtime");
}, fixtureDeadlineS(180) * 1000);

test("the store accepts a valid record when the caller python differs from the pinned runtime", () => {
	const f = produce("caller-differs");
	const sane = requirePass(f.repo, f.cache, f.tree);
	expect(sane.rc).toBe(0);
	expect(decode(sane.stdout).trim()).toBe("PASS");
	const realPython = decode(command(["/bin/sh", "-c", "command -v python3"], root).stdout).trim();
	expect(realPython).toContain("/python3");
	const shimDir = join(scratch, "shim-python3");
	mkdirSync(shimDir, { recursive: true });
	const shim = join(shimDir, "python3");
	writeFileSync(shim, `#!/bin/sh\nexec "${realPython}" -c 'import sys,runpy; sys.version="3.99.0 (fake)"; sys.argv=sys.argv[1:]; runpy.run_path(sys.argv[0], run_name="__main__")' "$@"\n`);
	chmodSync(shim, 0o755);
	const viaShim = requirePass(f.repo, f.cache, f.tree, { ...baseEnv, PATH: `${shimDir}${delimiter}${process.env.PATH}` });
	expect(viaShim.rc).toBe(0);
	expect(decode(viaShim.stdout).trim()).toBe("PASS");
	// The macos-15 runner failure shape: Homebrew python3 first on PATH.
	if (existsSync("/opt/homebrew/bin/python3")) {
		const viaBrew = requirePass(f.repo, f.cache, f.tree,
			{ ...baseEnv, PATH: `/opt/homebrew/bin${delimiter}${process.env.PATH}` });
		expect(viaBrew.rc).toBe(0);
		expect(decode(viaBrew.stdout).trim()).toBe("PASS");
	}
}, fixtureDeadlineS(300) * 1000);

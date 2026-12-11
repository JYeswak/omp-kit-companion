import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

// RELFLAKE1: exercise the real producer and canonical reader on tiny committed suites.
const root = resolve(import.meta.dir, "../..");
const scratch = ownedTmp("full-suite-flakes").path;
afterAll(cleanupAllOwnedTmp);
const env = { ...process.env, GIT_CEILING_DIRECTORIES: scratch, FULL_SUITE_JOBS: "1", FULL_SUITE_REMOTE: "0" };
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
// RERUNEXEC1: the store module under test; the planted-parent box points this at the parent copy.
const storeUnderTest = process.env.FULL_SUITE_STORE_UNDER_TEST ?? join(root, "scripts/full-suite-verdict-store.py");
function command(argv: string[], cwd: string) {
	return runFixture(argv, { cwd, env, floor_s: 120 });
}
function git(repo: string, ...args: string[]) {
	const result = command(["git", "-C", repo, ...args], repo);
	expect(decode(result.stderr)).toBe("");
	expect(result.rc).toBe(0);
	return decode(result.stdout).trim();
}
function fixture(name: string, files: number, alwaysFail = false, role = "main") {
	const repo = join(scratch, name);
	const cache = join(scratch, `${name}-cache`);
	mkdirSync(join(repo, "tests/cli"), { recursive: true });
	mkdirSync(join(repo, "scripts"));
	copyFileSync(join(root, "scripts/kitlib-tmp.sh"), join(repo, "scripts/kitlib-tmp.sh"));
	for (let i = 0; i < files; i++) {
		writeFileSync(join(repo, `tests/cli/f${i}_test.py`), `from pathlib import Path\nimport sys\np = Path('attempt-${i}')\nn = int(p.read_text()) + 1 if p.exists() else 1\np.write_text(str(n))\nprint('attempt', n, flush=True)\nsys.exit(1 if ${alwaysFail ? "True" : "n == 1"} else 0)\n`);
	}
	git(repo, "init", "-q", "--template=", "-b", "main");
	git(repo, "config", "user.email", "fixture@example.invalid");
	git(repo, "config", "user.name", "fixture");
	git(repo, "add", ".");
	git(repo, "commit", "-qm", "fixture [test]");
	const sha = git(repo, "rev-parse", "HEAD");
	const tree = git(repo, "rev-parse", "HEAD^{tree}");
	const result = command(["sh", process.env.FULL_SUITE_VERDICT_UNDER_TEST ?? join(root, "scripts/full-suite-verdict.sh"),
		"--repo", repo, "--commit", sha, "--judge-role", role, "--archive-dir", repo, "--cache-dir", cache], root);
	const filename = readdirSync(cache).find(file => file.endsWith(".json") && file.startsWith(tree));
	expect(filename).toBeDefined();
	const recordPath = join(cache, filename!);
	const record = JSON.parse(readFileSync(recordPath, "utf8"));
	const lookup = () => command(["python3", join(root, "scripts/full-suite-verdict-store.py"), "require-pass",
		"--repo", repo, "--tree", tree, "--role", role, "--judge-root", root, "--suite-root", repo, "--cache-dir", cache]);
	return { repo, cache, result, recordPath, record, lookup, tree };
}

test("one failing file gets exactly one rerun, named PASS evidence and an intact original log", () => {
	const f = fixture("once", 1);
	expect(decode(f.result.stderr)).not.toContain("VERDICT FAIL");
	expect(f.result.rc).toBe(0);
	expect(f.record.verdict).toBe("PASS");
	expect(f.record.flakes).toEqual([{ file: "tests/cli/f0_test.py", first_fail_tests: 1, rerun: "pass" }]);
	expect(readFileSync(join(f.repo, "attempt-0"), "utf8")).toBe("2");
	const log = readFileSync(f.recordPath.slice(0, -5) + ".log", "utf8");
	expect(log).toContain("attempt 1");
	expect(log).toContain("attempt 2");
	expect(f.record.evidence.files[0].rc).toBe(1);
	expect(f.record.evidence.reruns[0].rc).toBe(0);
	expect(decode(f.lookup().stdout).trim()).toBe("PASS");
	// A label alone is never permission to ignore a failure.
	f.record.evidence.reruns[0].rc = 1;
	writeFileSync(f.recordPath, JSON.stringify(f.record));
	expect(f.lookup().rc).toBe(1);
}, fixtureDeadlineS(180) * 1000);

test("a twice-failing file remains FAIL and is named", () => {
	const f = fixture("twice", 1, true);
	expect(f.result.rc).not.toBe(0);
	expect(f.record.verdict).toBe("FAIL");
	expect(decode(f.result.stderr)).toContain("twice-failing file: tests/cli/f0_test.py");
	expect(readFileSync(join(f.repo, "attempt-0"), "utf8")).toBe("2");
	expect(f.lookup().rc).toBe(1);
}, fixtureDeadlineS(180) * 1000);

test("four failing files are broad failure, never rerun", () => {
	const f = fixture("broad", 4);
	expect(f.result.rc).not.toBe(0);
	expect(f.record.verdict).toBe("FAIL");
	for (let i = 0; i < 4; i++) expect(readFileSync(join(f.repo, `attempt-${i}`), "utf8")).toBe("1");
	expect(f.record.evidence.reruns ?? []).toEqual([]);
}, fixtureDeadlineS(180) * 1000);

test("base-role FAIL never receives release flake policy", () => {
	const f = fixture("base", 1, false, "base");
	expect(f.result.rc).not.toBe(0);
	expect(readFileSync(join(f.repo, "attempt-0"), "utf8")).toBe("1");
	expect(f.record.flakes).toBeUndefined();
}, fixtureDeadlineS(180) * 1000);

// RERUNEXEC1: a Linux-first RED is never rerun on the Studio; the eligible Darwin
// row still gets its one local rerun and the Linux row stays twice-failing.
test("RERUNEXEC1 writer reruns the local failure but never starts the Linux-origin file", () => {
	const dir = join(scratch, "rerunexec-writer");
	mkdirSync(join(dir, "tests/cli"), { recursive: true });
	writeFileSync(join(dir, "tests/cli/rerunexec_local_test.py"),
		"from pathlib import Path\nPath('ran-local.marker').write_text('started')\nprint('local ok')\n");
	writeFileSync(join(dir, "tests/cli/rerunexec_remote_test.py"),
		"from pathlib import Path\nPath('ran-remote.marker').write_text('started')\nprint('remote ok')\n");
	writeFileSync(join(dir, "rows.json"), JSON.stringify([
		{ path: "tests/cli/rerunexec_local_test.py", runner: "python3", rc: 1 },
		{ path: "tests/cli/rerunexec_remote_test.py", runner: "python3", rc: 1, origin: "remote", worker: "contabo-1" },
	]));
	writeFileSync(join(dir, "suite.log"), "");
	const result = command(["python3", storeUnderTest, "rerun-failures",
		"--rows", join(dir, "rows.json"), "--archive", dir, "--tree", "a".repeat(40),
		"--log", join(dir, "suite.log"), "--deadline", "120"], dir);
	expect(result.rc).toBe(0);
	const out = JSON.parse(decode(result.stdout));
	expect(out.twice_failing_files).toEqual(["tests/cli/rerunexec_remote_test.py"]);
	expect(out.reruns.map((row: { path: string }) => row.path)).toEqual(["tests/cli/rerunexec_local_test.py"]);
	expect(out.reruns[0].rc).toBe(0);
	expect(out.flakes).toEqual([{ file: "tests/cli/rerunexec_local_test.py", first_fail_tests: 1, rerun: "pass" }]);
	expect(readFileSync(join(dir, "ran-local.marker"), "utf8")).toBe("started");
	expect(existsSync(join(dir, "ran-remote.marker"))).toBe(false);
	expect(readFileSync(join(dir, "suite.log"), "utf8")).toContain("remote worker first failure");
}, fixtureDeadlineS(180) * 1000);

// RERUNEXEC1: the real cached composed PASS with a Linux-first failure excused by a
// matching-tree Darwin rc 0 is refused; the identical-shape clean remote PASS is accepted.
test("RERUNEXEC1 old cross-platform PASS", () => {
	const repo = join(scratch, "rerunexec-plant");
	const cache = join(scratch, "rerunexec-plant-cache");
	mkdirSync(join(repo, "tests/cli"), { recursive: true });
	mkdirSync(join(repo, "tests/scripts"), { recursive: true });
	mkdirSync(join(repo, "scripts"));
	copyFileSync(join(root, "scripts/kitlib-tmp.sh"), join(repo, "scripts/kitlib-tmp.sh"));
	writeFileSync(join(repo, "tests/cli/rerunexec_flaky_test.py"),
		"from pathlib import Path\nimport sys\np = Path('plant-attempt')\n"
		+ "n = int(p.read_text()) + 1 if p.exists() else 1\np.write_text(str(n))\n"
		+ "print('attempt', n, flush=True)\nsys.exit(1 if n == 1 else 0)\n");
	writeFileSync(join(repo, "tests/scripts/kitlib_lock_test.py"), "print('lock ok')\n");
	git(repo, "init", "-q", "--template=", "-b", "main");
	git(repo, "config", "user.email", "fixture@example.invalid");
	git(repo, "config", "user.name", "fixture");
	git(repo, "add", ".");
	git(repo, "commit", "-qm", "fixture [test]");
	const sha = git(repo, "rev-parse", "HEAD");
	const tree = git(repo, "rev-parse", "HEAD^{tree}");
	const produce = () => command(["sh", process.env.FULL_SUITE_VERDICT_UNDER_TEST ?? join(root, "scripts/full-suite-verdict.sh"),
		"--repo", repo, "--commit", sha, "--judge-role", "main", "--archive-dir", repo, "--cache-dir", cache], root);
	const recordFile = () => {
		const filename = readdirSync(cache).find(file => file.endsWith(".json") && file.startsWith(tree));
		expect(filename).toBeDefined();
		return join(cache, filename!);
	};
	const requirePass = () => command(["python3", storeUnderTest, "require-pass",
		"--repo", repo, "--tree", tree, "--role", "main",
		"--judge-root", root, "--suite-root", repo, "--cache-dir", cache], root);
	// Run 1: the flaky file fails once, passes on its single rerun: a real PASS.
	expect(produce().rc).toBe(0);
	const flaky = "tests/cli/rerunexec_flaky_test.py";
	const environment = { LANG: "C", LC_ALL: "C", PATH: "/usr/bin:/bin" };
	const digest = createHash("sha256")
		.update(JSON.stringify(environment, Object.keys(environment).sort())).digest("hex");
	const remoteFor = (judge: unknown, files: string[]) => ({
		shards: [{
			worker: "contabo-1",
			runtime: `Linux/x86_64/bun-1.0.0/python-3.11.0/omp-0.0.0/env-${digest}`,
			judge, files, environment,
		}],
		local_required: ["tests/scripts/kitlib_lock_test.py"],
	});
	// Reshape the real PASS into the previously accepted cross-executor form.
	const recordPath = recordFile();
	const record = JSON.parse(readFileSync(recordPath, "utf8"));
	expect(record.verdict).toBe("PASS");
	const failed = record.evidence.files.find((row: { path: string }) => row.path === flaky);
	expect(failed.rc).toBe(1);
	failed.origin = "remote";
	failed.worker = "contabo-1";
	record.evidence.remote = remoteFor(failed.judge, [flaky]);
	writeFileSync(recordPath, JSON.stringify(record));
	// The current reader refuses it for the cross-executor reason; release sees MISS, never PASS.
	const refused = requirePass();
	expect(refused.rc).toBe(1);
	expect(decode(refused.stdout).trim()).toBe("MISS");
	const listed = JSON.parse(decode(command(["python3", storeUnderTest, "list",
		"--repo", repo, "--tree", tree, "--judge-root", root, "--cache-dir", cache], root).stdout));
	const entry = listed.records.find((row: { record: string }) => row.record === basename(recordPath));
	expect(entry.integrity).toBe("INVALID");
	expect(entry.reason).toContain("crossed executors");
	// Bound control: the identical-shape clean remote PASS (no failures at all) is still accepted.
	expect(produce().rc).toBe(0);
	const cleanPath = recordFile();
	const clean = JSON.parse(readFileSync(cleanPath, "utf8"));
	expect(clean.verdict).toBe("PASS");
	expect(clean.evidence.files.every((row: { rc: number }) => row.rc === 0)).toBe(true);
	const green = clean.evidence.files.find((row: { path: string }) => row.path === flaky);
	green.origin = "remote";
	green.worker = "contabo-1";
	clean.evidence.remote = remoteFor(green.judge, [flaky]);
	writeFileSync(cleanPath, JSON.stringify(clean));
	const accepted = requirePass();
	expect(accepted.rc).toBe(0);
	expect(decode(accepted.stdout).trim()).toBe("PASS");
}, fixtureDeadlineS(300) * 1000);

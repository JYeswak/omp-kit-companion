import { expect } from "bun:test";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { installFixtureRole } from "./full-suite-role-fixture.ts";

const root = resolve(import.meta.dir, "../..");
const judge = process.env.FULL_SUITE_JUDGE_UNDER_TEST ?? join(root, "scripts/full-suite-verdict.sh");
const bad = "tests/cli/runtime.test.ts";
const held = "tests/cli/service.test.ts";
const failureName = "first failure on the native Darwin route";
const noticePrefix = "FULL-SUITE: FIRST_FILE_FAILURE ";
const decoder = new TextDecoder();

async function git(cwd: string, ...args: string[]): Promise<string> {
	const result = await run(["git", "-c", "core.hooksPath=/dev/null", ...args], { cwd, deadline_s: fixtureDeadlineS(10) });
	if (result.rc !== 0) throw new Error(`fixture git ${args[0]}: ${decoder.decode(result.stderr)}`);
	return decoder.decode(result.stdout).trim();
}

function readFailedCompletion(cache: string): { path: string; complete: boolean; rc: number } | undefined {
	for (const dir of readdirSync(cache, { withFileTypes: true })) {
		if (!dir.isDirectory() || !dir.name.includes(".running.") || !dir.name.includes(".files.")) continue;
		for (const entry of readdirSync(join(cache, dir.name), { withFileTypes: true })) {
			if (!entry.isFile() || !/^bun-\d+\.json$/.test(entry.name)) continue;
			const row = JSON.parse(readFileSync(join(cache, dir.name, entry.name), "utf8"));
			if (row.path === bad) return row;
		}
	}
	return undefined;
}

// Both declared paths are in the production judge's Darwin-only complement.
// The sibling writes its latch in the archive (inside the normal suite fence),
// and stays alive until the observer has read the producer's direct output.
export async function localFailureBeforeDrain(): Promise<void> {
	const tmp = ownedTmp("first-failure-darwin", { autoCleanup: false });
	const repo = join(tmp.path, "repo");
	const archive = join(tmp.path, "archive");
	const cache = join(tmp.path, "cache");
	const output = join(tmp.path, "judge.out");
	const latch = join(archive, "firstfail-latch");
	const ready = join(latch, "firstfail-sibling-ready");
	const resume = join(latch, "firstfail-sibling-release");
	let releaseFd: number | undefined;
	try {
		for (const dir of [join(repo, "tests", "cli"), join(repo, "scripts"), cache, latch]) mkdirSync(dir, { recursive: true });
		writeFileSync(join(repo, "scripts/kitlib-tmp.sh"), readFileSync(join(root, "scripts/kitlib-tmp.sh")));
		writeFileSync(join(repo, bad), `import { test, expect } from "bun:test";
			test(${JSON.stringify(failureName)}, () => {
				${process.platform === "darwin" ? 'expect(Bun.spawnSync(["/usr/bin/sw_vers", "-productVersion"]).exitCode).toBe(0);' : ""}
				expect("defect").toBe("healthy");
			});`);
		writeFileSync(join(repo, held), `import { expect, test } from "bun:test";
			import { closeSync, openSync, readSync, writeFileSync } from "node:fs";
			test("unrelated sibling", () => {
				const fd = openSync(${JSON.stringify(resume)}, "r");
				try {
					writeFileSync(${JSON.stringify(ready)}, "entered\\n");
					const token = Buffer.alloc(1);
					expect(readSync(fd, token)).toBe(1);
					expect(token.toString()).toBe("y");
				} finally {
					closeSync(fd);
				}
			});`);
		await git(repo, "init", "-q");
		await git(repo, "add", "tests", "scripts");
		await git(repo, "-c", "user.name=FIRSTFAIL fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "first failure fixture");
		const commit = await git(repo, "rev-parse", "HEAD");
		const tree = await git(repo, "rev-parse", "HEAD^{tree}");
		const stage = await run(["sh", "-c", 'set -e; git -C "$1" archive --format=tar -o "$2/design.tar" "$3"; tar -xf "$2/design.tar" -C "$2"', "sh", repo, archive, commit], { cwd: repo, deadline_s: fixtureDeadlineS(10) });
		expect(stage.rc, decoder.decode(stage.stderr)).toBe(0);
		const fifo = await run(["mkfifo", ready, resume], { cwd: archive, deadline_s: fixtureDeadlineS(5) });
		expect(fifo.rc, decoder.decode(fifo.stderr)).toBe(0);
		releaseFd = openSync(resume, "r+");
		const env: Record<string, string> = { FULL_SUITE_JOBS: "1", FULL_SUITE_REMOTE: "0", OMP_KIT_OMP_SRC_FETCH: "0", FULL_SUITE_LEASE_DIR: join(tmp.path, "lease") };
		for (const key of ["HOME", "PATH", "LANG", "LC_ALL", "TMPDIR"] as const) {
			const value = process.env[key];
			if (value !== undefined) env[key] = value;
		}
		const child = run(["sh", "-c", 'out=$1; shift; exec "$@" >"$out" 2>&1', "sh", output, "sh", judge, "--repo", repo, "--commit", commit,
			"--judge-role", "base", "--cache-dir", cache, "--archive-dir", archive], { cwd: repo, env, deadline_s: fixtureDeadlineS(60) });
		const entered = run(["sh", "-c", 'IFS= read -r signal <"$1" && [ "$signal" = entered ]', "sh", ready],
			{ cwd: archive, env, deadline_s: fixtureDeadlineS(35) });
		let observed = false;
		try {
			const signal = await entered;
			observed = signal.rc === 0;
			const before = existsSync(output) ? readFileSync(output, "utf8") : "";
			expect(observed, before).toBe(true);
			expect(readFailedCompletion(cache)).toMatchObject({ path: bad, complete: true, rc: 1 });
			const notices = before.split("\n").filter(line => line.startsWith(noticePrefix));
			if (notices.length === 0 && process.env.FULL_SUITE_JUDGE_UNDER_TEST) {
				console.log("FIRSTFAIL_PARENT_ASSERTION named_completed_failure_hidden_by_drain");
			}
			expect(notices, "named failure must precede the held sibling's completion").toHaveLength(1);
			expect(JSON.parse(notices[0]!.slice(noticePrefix.length))).toMatchObject({ commit, tree, role: "base", path: bad, test: failureName, origin: "local", rc: 1 });
		} finally {
			if (observed) writeSync(releaseFd, "y");
			await child;
		}
		const done = await child;
		const log = readFileSync(output, "utf8");
		expect(done.timed_out, log).toBe(false);
		expect(done.rc, log).toBe(1);
		expect(log).toContain("VERDICT FAIL");
		const verdicts = readdirSync(cache).filter(name => name.startsWith(`${tree}.base.`) && name.endsWith(".json"));
		expect(verdicts).toHaveLength(1);
		const record = JSON.parse(readFileSync(join(cache, verdicts[0]!), "utf8"));
		expect(record.evidence.declared_files).toEqual([bad, held]);
		expect(record.evidence.files).toMatchObject([
			{ path: bad, complete: true, rc: 1 },
			{ path: held, complete: true, rc: 0 },
		]);
	} finally {
		if (releaseFd !== undefined) closeSync(releaseFd);
		tmp.cleanup();
	}
}

export async function preflightShortCircuit(): Promise<void> {
	const tmp = ownedTmp("first-failure-preflight", { autoCleanup: false });
	const repo = join(tmp.path, "repo");
	const broken = join(tmp.path, "broken-archive");
	const healthy = join(tmp.path, "healthy-archive");
	const ssh = join(tmp.path, "ssh-fixture");
	const fanout = join(tmp.path, "fanout-started");
	try {
		for (const dir of [join(repo, "tests", "cli"), join(repo, "scripts"), broken, healthy]) mkdirSync(dir, { recursive: true });
		writeFileSync(join(repo, "scripts/kitlib-tmp.sh"), readFileSync(join(root, "scripts/kitlib-tmp.sh")));
		const paths = ["tests/cli/preflight-native.test.ts", held];
		for (const path of paths) {
			writeFileSync(join(repo, path), `import { test, expect } from "bun:test";
				test(${JSON.stringify(path)}, () => {
					expect(Bun.spawnSync(["/usr/bin/sw_vers", "-productVersion"]).exitCode).toBe(0);
				});`);
		}
		await git(repo, "init", "-q");
		await git(repo, "add", "tests", "scripts");
		await git(repo, "-c", "user.name=FIRSTFAIL fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "preflight fixture");
		const commit = await git(repo, "rev-parse", "HEAD");
		const staged = await run(["sh", "-c", 'set -e; tarball=$2; git -C "$1" archive --format=tar -o "$tarball" "$3"; shift 3; for dir do tar -xf "$tarball" -C "$dir"; done',
			"sh", repo, join(tmp.path, "source.tar"), commit, broken, healthy], { cwd: repo, deadline_s: fixtureDeadlineS(10) });
		expect(staged.rc, decoder.decode(staged.stderr)).toBe(0);
		writeFileSync(ssh, '#!/bin/sh\nprintf "%s\\n" "transport reached" >"$FIRSTFAIL_FANOUT"\nexit 1\n', { mode: 0o700 });
		const common = { ...process.env, OMP_KIT_OMP_SRC_FETCH: "0", FULL_SUITE_LEASE_DIR: join(tmp.path, "lease") };
		const execute = (archive: string, cache: string, width: string, withTransport: boolean, script = judge) => run([
			"sh", script, "--repo", repo, "--commit", commit, "--judge-role", "main", "--cache-dir", cache, "--archive-dir", archive,
		], {
			cwd: repo, deadline_s: fixtureDeadlineS(60),
			env: { ...common, FULL_SUITE_JOBS: width,
				FULL_SUITE_REMOTE: withTransport ? "1" : "0", FULL_SUITE_REMOTE_WORKERS: "omp-suite@fixture",
				FULL_SUITE_REMOTE_SSH: ssh, FIRSTFAIL_FANOUT: fanout },
		});
		for (const invalid of ["invalid-width", "00"]) {
			const failed = await execute(broken, join(tmp.path, "broken-cache"), invalid, true);
			const report = decoder.decode(failed.stdout) + decoder.decode(failed.stderr);
			if (existsSync(fanout) && process.env.FULL_SUITE_JUDGE_UNDER_TEST) {
				console.log("FIRSTFAIL_PARENT_ASSERTION bad_source_reached_fanout");
			}
			expect(existsSync(fanout), report).toBe(false);
			expect(failed.timed_out, report).toBe(false);
			expect(failed.rc, report).toBe(1);
			expect(report).toContain("FULL_SUITE_PREFLIGHT_CONFIG: FULL_SUITE_JOBS must be a positive integer; no suite started");
			expect(report).not.toContain("FULL-SUITE: REMOTE: shards started");
			expect(report).not.toContain("global timing-split pool");
		}
		const healthyCache = join(tmp.path, "healthy-cache");
		const passed = await execute(healthy, healthyCache, "01", false);
		const green = decoder.decode(passed.stdout) + decoder.decode(passed.stderr);
		expect(passed.rc, green).toBe(0);
		expect(green).toContain("VERDICT PASS");
		const verdicts = readdirSync(healthyCache).filter(name => name.includes(".main.") && name.endsWith(".json"));
		expect(verdicts).toHaveLength(1);
		const record = JSON.parse(readFileSync(join(healthyCache, verdicts[0]!), "utf8"));
		expect(record.evidence.declared_files).toEqual(paths);
		expect(record.evidence.files).toMatchObject(paths.map(path => ({ path, complete: true, rc: 0 })));
		const fixtureJudge = join(tmp.path, "judge");
		mkdirSync(join(fixtureJudge, "scripts"), { recursive: true });
		for (const path of ["src", "tests", ".github"]) symlinkSync(join(root, path), join(fixtureJudge, path));
		for (const path of readdirSync(join(root, "scripts"))) {
			if (path !== "full-suite-verdict.sh") symlinkSync(join(root, "scripts", path), join(fixtureJudge, "scripts", path));
		}
		const variant = join(fixtureJudge, "scripts", "full-suite-verdict.sh");
		const source = readFileSync(judge, "utf8");
		const start = source.indexOf("pool_override=${FULL_SUITE_JOBS");
		const end = source.indexOf("\nfi\n", start) + "\nfi\n".length;
		expect(start).toBeGreaterThan(0);
		expect(end).toBeGreaterThan(start);
		const delayed = (source.slice(0, start) + source.slice(end))
			.replace('POOL_JOBS=${pool_override:-$pool_default}', source.slice(start, end) + 'POOL_JOBS=${pool_override:-$pool_default}');
		writeFileSync(variant, delayed);
		const planted = await execute(broken, join(tmp.path, "planted-cache"), "invalid-width", true, variant);
		expect(planted.timed_out, decoder.decode(planted.stderr)).toBe(false);
		expect(planted.rc, decoder.decode(planted.stderr)).toBe(1);
		expect(readFileSync(fanout, "utf8")).toBe("transport reached\n");
		console.log("FIRSTFAIL_PREFLIGHT=named,fanout_absent,healthy_exact,variant_fired");
	} finally {
		tmp.cleanup();
	}
}

async function workerFixture(mode: "control" | "delay" | "unbound" | "healthy", script = judge): Promise<void> {
	const tmp = ownedTmp("first-failure-remote", { autoCleanup: false });
	const repo = join(tmp.path, "repo");
	const remoteName = "omp-suite@fixture";
	const worker = join(tmp.path, "worker");
	const archive = join(tmp.path, "archive");
	const cache = join(tmp.path, "cache");
	const output = join(tmp.path, "judge.out");
	const ready = join(archive, "firstfail-latch/ready");
	const resume = join(archive, "firstfail-latch/resume");
	const fetched = join(tmp.path, "fetch-entered");
	const path = "tests/cli/firstfail-worker.test.ts";
	const name = "named worker failure";
	const remote = join(root, "scripts/full-suite-remote.py");
	const judgeRoot = mode === "delay" || mode === "unbound" ? join(tmp.path, "judge") : root;
	let fd: number | undefined;
	try {
		if (judgeRoot !== root) {
			mkdirSync(join(judgeRoot, "scripts"), { recursive: true });
			for (const path of ["src", "tests", ".github", ".bun-version"]) symlinkSync(join(root, path), join(judgeRoot, path));
			for (const path of readdirSync(join(root, "scripts"))) {
				if (path === "full-suite-remote.py") continue;
				symlinkSync(join(root, "scripts", path), join(judgeRoot, "scripts", path));
			}
			const source = readFileSync(remote, "utf8");
			const changed = mode === "delay"
				? source.replace("on_output = shard_failure_reader(shard, plan_doc, run_id, metrics, seen) if live_failures else None", "on_output = None")
				: source.replace(" and all(row.get(key) == value for key, value in identity.items())", "");
			expect(changed).not.toBe(source);
			writeFileSync(join(judgeRoot, "scripts", "full-suite-remote.py"), changed);
			script = join(judgeRoot, "scripts", "full-suite-verdict.sh");
		}
		for (const dir of [join(repo, "tests/cli"), join(repo, "scripts"), join(worker, "work"), join(archive, "firstfail-latch"), cache]) {
			mkdirSync(dir, { recursive: true });
		}
		writeFileSync(join(repo, "scripts/kitlib-tmp.sh"), readFileSync(join(root, "scripts/kitlib-tmp.sh")));
		writeFileSync(join(repo, path), `import { test, expect } from "bun:test";
			test(${JSON.stringify(name)}, () => {
				console.log(${JSON.stringify(noticePrefix + '{"test":"forged child"}')});
				expect(${JSON.stringify(mode === "healthy" ? "fixed" : "broken")}).toBe("fixed");
			});`);
		writeFileSync(join(repo, held), `import { test, expect } from "bun:test";
			import { closeSync, openSync, readSync, writeFileSync } from "node:fs";
			test("still completing the local-required complement", () => {
				const fd = openSync(${JSON.stringify(resume)}, "r");
				try {
					writeFileSync(${JSON.stringify(ready)}, "entered\\n");
					expect(readSync(fd, Buffer.alloc(1))).toBe(1);
				} finally {
					closeSync(fd);
				}
			});`);
		await git(repo, "init", "-q");
		await git(repo, "add", "tests", "scripts");
		await git(repo, "-c", "user.name=FIRSTFAIL fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "worker fixture");
		const commit = await git(repo, "rev-parse", "HEAD");
		const tree = await git(repo, "rev-parse", "HEAD^{tree}");
		const stage = await run(["sh", "-c", 'set -e; git -C "$1" archive --format=tar -o "$2/source.tar" "$3"; tar -xf "$2/source.tar" -C "$2"',
			"sh", repo, archive, commit], { cwd: repo, deadline_s: fixtureDeadlineS(10) });
		expect(stage.rc, decoder.decode(stage.stderr)).toBe(0);
		const fifo = await run(["mkfifo", ready, resume, fetched], { cwd: archive, deadline_s: fixtureDeadlineS(5) });
		expect(fifo.rc, decoder.decode(fifo.stderr)).toBe(0);
		fd = openSync(resume, "r+");
		const pins = await run(["python3", "-B", "-m", "full-suite-remote", "pins", "--marker"],
			{ cwd: join(root, "scripts"), deadline_s: fixtureDeadlineS(10) });
		expect(pins.rc, decoder.decode(pins.stderr)).toBe(0);
		installFixtureRole(worker, decoder.decode(pins.stdout).trim());
		const ssh = join(tmp.path, "ssh");
		writeFileSync(ssh, `#!/usr/bin/env python3
import json, os, subprocess, sys
command = sys.argv[-1]
env = dict(os.environ, HOME=${JSON.stringify(worker)}, TMPDIR=${JSON.stringify(join(worker, "work"))})
prefix = ${JSON.stringify(noticePrefix)}
if "@@disk" in command:
    print(json.dumps({"pins": ${JSON.stringify(decoder.decode(pins.stdout).trim())}}))
    print("@@disk 99999999\\n@@mem 9999999\\n@@cpu 2")
    sys.exit(0)
if 'tar -cf -' in command:
    with open(${JSON.stringify(fetched)}, "w") as latch:
        latch.write("entered\\n")
if "--shard-files" not in command:
    os.execvpe("sh", ["sh", "-c", command], env)
worker = subprocess.Popen(["sh", "-c", command], env=env, stdout=subprocess.PIPE, text=True)
for line in worker.stdout:
    if line.startswith(prefix):
        receipt = json.loads(line[len(prefix):])
        for changed in (dict(receipt, tree="0"*40, test="wrong tree"), dict(receipt, run_id="stale", test="wrong run")):
            print(prefix + json.dumps(changed), flush=True)
        print(line, end="", flush=True)
    print(line, end="", flush=True)
sys.exit(worker.wait())
`, { mode: 0o700 });
		const env: Record<string, string> = { ...process.env, FULL_SUITE_JOBS: "1", OMP_KIT_OMP_SRC_FETCH: "0",
			FULL_SUITE_REMOTE: "1", FULL_SUITE_REMOTE_WORKERS: remoteName, FULL_SUITE_REMOTE_SSH: ssh,
			FULL_SUITE_LEASE_DIR: join(tmp.path, "lease"),
			FULL_SUITE_TIMEOUT_SECS: String(Math.ceil(fixtureDeadlineS(90))) };
		const latches = new AbortController();
		const entered = (fifoPath: string) => run(["sh", "-c", 'IFS= read -r word <"$1" && [ "$word" = entered ]', "sh", fifoPath],
			{ cwd: root, env, deadline_s: fixtureDeadlineS(45), signal: latches.signal });
		const localReady = entered(ready);
		const fetchReady = entered(fetched);
		const child = run(["sh", "-c", 'out=$1; shift; exec "$@" >"$out" 2>&1', "sh", output, "sh", script,
			"--repo", repo, "--commit", commit, "--judge-role", "main", "--cache-dir", cache, "--archive-dir", archive],
			{ cwd: repo, env, deadline_s: fixtureDeadlineS(95) }).finally(() => latches.abort());
		try {
			const [local, fetching] = await Promise.allSettled([localReady, fetchReady]);
			const before = readFileSync(output, "utf8");
			if (latches.signal.aborted) throw new Error(`judge exited before both latches were held:\n${before}`);
			if (local.status === "rejected") throw local.reason;
			if (fetching.status === "rejected") throw fetching.reason;
			expect(local.value.rc, before).toBe(0);
			expect(fetching.value.rc, before).toBe(0);
			const notices = before.split("\n").filter(line => line.startsWith(noticePrefix));
			if (notices.length === 0 && process.env.FULL_SUITE_JUDGE_UNDER_TEST) {
				console.log("FIRSTFAIL_PARENT_ASSERTION named_completed_failure_hidden_by_drain");
			}
			if (mode === "delay" || mode === "healthy") {
				expect(notices, before).toHaveLength(0);
			} else {
				expect(notices, "worker completion must be visible while local-required work is still held").toHaveLength(1);
				const notice = JSON.parse(notices[0]!.slice(noticePrefix.length));
				expect(notice).toMatchObject({
					commit, tree, role: "main", origin: "remote", path, worker: remoteName,
					test: mode === "unbound" ? "wrong tree" : name, rc: 1,
				});
				expect(notice.elapsed_ms).toBeGreaterThan(0);
			}
			const partial = await run(["python3", "-B", "-m", "full-suite-verdict-store", "require-pass",
				"--repo", repo, "--tree", tree, "--role", "main", "--judge-root", judgeRoot, "--suite-root", repo, "--cache-dir", cache],
				{ cwd: join(root, "scripts"), env, deadline_s: fixtureDeadlineS(10) });
			expect(partial.timed_out).toBe(false);
			expect(partial.rc).toBe(1);
			expect(before).not.toContain("VERDICT PASS");
		} finally {
			writeSync(fd, "y");
			await child;
		}
		const finished = await child;
		const log = readFileSync(output, "utf8");
		expect(finished.timed_out, log).toBe(false);
		expect(finished.rc, log).toBe(mode === "healthy" ? 0 : 1);
		expect(log).toContain(mode === "healthy" ? "VERDICT PASS" : "VERDICT FAIL");
		const verdicts = readdirSync(cache).filter(file => file.startsWith(`${tree}.main.`) && file.endsWith(".json"));
		expect(verdicts).toHaveLength(1);
		const record = JSON.parse(readFileSync(join(cache, verdicts[0]!), "utf8"));
		expect(record.evidence.files).toMatchObject([
			{ path, complete: true, origin: "remote", rc: mode === "healthy" ? 0 : 1 },
			{ path: held, complete: true, rc: 0 },
		]);
	} finally {
		if (fd !== undefined) closeSync(fd);
		tmp.cleanup();
	}
}

// The held sibling and worker's FETCH entry prove progress before drain, without a latency threshold.
export async function remoteFailureBeforeDrain(): Promise<void> {
	await workerFixture("control");
	if (process.env.FULL_SUITE_JUDGE_UNDER_TEST) throw new Error("immutable parent unexpectedly published the early worker notice");
	await workerFixture("delay");
	await workerFixture("unbound");
	await workerFixture("healthy");
	console.log("FIRSTFAIL_LIVE=local,remote,before_drain,relay_variant_fired");
	console.log("FIRSTFAIL_AUTHORITY=identity_bound,spoof_rejected,deduped,unjudged_not_green,full_unchanged,variant_fired");
}

export async function atomicDarwinFailureNotice(): Promise<void> {
	const name = "first failure on the native Darwin route";
	const result = await run(["python3", "-B", "-c", `
import importlib, json, os, sys
remote = importlib.import_module("full-suite-remote")
metrics = importlib.import_module("suite-metrics")
path = "tests/cli/full-suite-first-failure.test.ts"
host = "omp-suite@192.0.2.46"
run_id = "run-3e6c1f6c93d4e5e0"
plan = {"commit": "a"*40, "tree": "b"*40, "role": "main", "checks": "c"*64}
record = dict(plan, origin="shard", run_id=run_id, path=path, rc=1, elapsed_ms=530.6512080000001,
              output_sha256="d"*64, test=sys.argv[1])
read_fd, write_fd = os.pipe()
os.dup2(write_fd, 9)
os.set_blocking(read_fd, False)
def receive():
    # The pipe is non-blocking: an empty read raises EAGAIN, which is "nothing pending".
    try:
        chunk = os.read(read_fd, 4096)
    except BlockingIOError:
        return None
    return None if chunk == b"" else json.loads(chunk[len(metrics.FILE_FAILURE_PREFIX):])
metrics.emit_failure_notice(9, dict(record, origin="remote", worker=host))
assert receive()["test"] is None, "the redundant hash must crush the old display packet on a Darwin pipe"
# LONGRED1: the reader takes the coordinator-wide seen set it dedupes against; passing it is what
# the product has required since shard records could arrive from more than one worker.
seen = set()
relay = remote.shard_failure_reader({"worker": host, "files": [path]}, plan, run_id, metrics, seen)
relay("stdout", metrics.FILE_FAILURE_PREFIX + json.dumps(record).encode() + b"\\n")
first = receive()
relay("stdout", metrics.FILE_FAILURE_PREFIX + json.dumps(record).encode() + b"\\n")
print(json.dumps({"first": first, "seen": sorted(seen), "replay": receive()}))
`, name], { cwd: join(root, "scripts"), deadline_s: fixtureDeadlineS(10) });
	expect(result.rc, decoder.decode(result.stderr)).toBe(0);
	const relayed = JSON.parse(decoder.decode(result.stdout)) as { first: Record<string, unknown>; seen: string[]; replay: unknown };
	expect(relayed.first).toMatchObject({ origin: "remote", test: name, rc: 1 });
	// The dedupe key is recorded, and a replayed packet is crushed rather than emitted twice.
	expect(relayed.seen).toContain("tests/cli/full-suite-first-failure.test.ts");
	expect(relayed.replay).toBeNull();
}

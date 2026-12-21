import { afterAll, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { safePid } from "../../src/kitlib/proc.ts";
import { run } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";
import { helperScript, hostPreflight, releaseShellArg, releaseStage } from "./release-local-fixture.ts";

afterAll(cleanupAllOwnedTmp);
const ROOT = join(import.meta.dir, "..", "..");

// RELSCRIPTCOPY1 (ompkit-1ra0d.187): execute the production startup-copy block with an owned mutable source.
const RELCOPY_PAD_LINES = 2048;
const releaseLocalBootstrap = releaseStage(
	'if [ -z "${OMP_KIT_RELEASE_LOCAL_COPIED:-}" ]; then',
	'REPO="${OMP_KIT_REPO:-JYeswak/omp-kit-companion}"',
);
function relcopyFixture(root: string, withCopy: boolean): string {
	const bootstrap = withCopy ? `${releaseLocalBootstrap}\n` : "";
	let script = `#!/usr/bin/env bash
set -euo pipefail
ROOT=${releaseShellArg(root)}
die() { echo "release-local: refused: $*" >&2; exit 4; }
${bootstrap}touch "$1"
sleep 5
`;
	for (let i = 0; i < RELCOPY_PAD_LINES; i++) script += `# pad ${i} ` + "x".repeat(100) + "\n";
	script += `printf 'behavior: original\\n'
printf 'argv: <%s>|<%s>|<%s>\\n' "$1" "$2" "$3"
printf 'self: %s\\n' "\${BASH_SOURCE[0]}"
[ -f "\${BASH_SOURCE[0]}" ] || exit 91
exit "$3"
`;
	return script;
}
async function relcopyRun(withCopy: boolean) {
	const work = realpathSync(ownedTmp(withCopy ? "release-copy" : "release-nocopy", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const scripts = join(work, "scripts"), fixture = join(scripts, "release-local.sh");
	const ready = join(work, "ready"), sentinel = join(work, "argv-sentinel");
	const argument = `literal ; $(/usr/bin/touch ${releaseShellArg(sentinel)}) *`, exitCode = "23";
	try {
		mkdirSync(scripts);
		if (withCopy) cpSync(join(ROOT, "scripts/limit-process-tree.sh"), join(scripts, "limit-process-tree.sh"));
		writeFileSync(fixture, relcopyFixture(work, withCopy));
		chmodSync(fixture, 0o755);
		const env = {
			...process.env, HOME: work, TMPDIR: work,
			OMP_KIT_RELEASE_LOCAL_COPIED: undefined, OMP_KIT_RELEASE_LOCAL_ROOT: undefined,
		};
		const started = runFixtureAsync(["bash", fixture, ready, argument, exitCode], { cwd: ROOT, env, floor_s: 30 });
		// Poll a marker from the actual runner; fake clocks cannot advance its real sleep.
		const limit = Date.now() + fixtureDeadlineS(30) * 1_000;
		while (!existsSync(ready)) {
			if (Date.now() > limit) throw new Error("RELSCRIPTCOPY1 fixture never reached its marked point");
			await Bun.sleep(50);
		}
		// Keep the same parsed prefix and padding; only the live source's tail changes.
		const mutation = relcopyFixture(work, false).replace("behavior: original", "behavior: MUTATED");
		writeFileSync(fixture, mutation);
		const result = await started;
		const stdout = new TextDecoder().decode(result.stdout);
		const source = stdout.split("\n").find(line => line.startsWith("self: "))?.slice("self: ".length) ?? "";
		const helperCopy = source === "" ? "" : join(dirname(source), "limit-process-tree.sh");
		return {
			rc: result.rc, stdout, source, sourceExists: source !== "" && existsSync(source),
			helperCopyMatches: existsSync(helperCopy)
				&& readFileSync(helperCopy, "utf8") === readFileSync(join(ROOT, "scripts/limit-process-tree.sh"), "utf8"),
			sentinelExists: existsSync(sentinel), ready, argument, exitCode, fixture,
		};
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
test("RELSCRIPTCOPY1 runs the production bootstrap from an immutable owned copy with exact argv and status", async () => {
	const result = await relcopyRun(true);
	expect(result.rc).toBe(Number(result.exitCode));
	expect(result.stdout).toContain("behavior: original");
	expect(result.stdout).not.toContain("behavior: MUTATED");
	expect(result.stdout).toContain(`argv: <${result.ready}>|<${result.argument}>|<${result.exitCode}>`);
	expect(result.source).toBe(join(dirname(result.fixture), "..", "release-local-copy", "release-local.sh"));
	expect(result.sourceExists).toBe(true);
	expect(result.helperCopyMatches).toBe(true);
	expect(result.sentinelExists).toBe(false);
}, fixtureDeadlineS(30) * 1_000);
test("RELSCRIPTCOPY1 planted negative: without the bootstrap a mid-run rewrite replaces behavior", async () => {
	const result = await relcopyRun(false);
	expect(result.rc).toBe(Number(result.exitCode));
	expect(result.stdout).toContain("behavior: MUTATED");
	expect(result.stdout).not.toContain("behavior: original");
	expect(result.stdout).toContain(`argv: <${result.ready}>|<${result.argument}>|<${result.exitCode}>`);
	expect(result.source).toBe(result.fixture);
	expect(result.sourceExists).toBe(true);
	expect(result.helperCopyMatches).toBe(false);
	expect(result.sentinelExists).toBe(false);
}, fixtureDeadlineS(30) * 1_000);
test("RELSCRIPTCOPY1 missing copied helper refuses without running source body", async () => {
	const work = realpathSync(ownedTmp("release-copy-no-helper", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const scripts = join(work, "scripts"), fixture = join(scripts, "release-local.sh"), ready = join(work, "ready");
	try {
		mkdirSync(scripts);
		writeFileSync(fixture, relcopyFixture(work, true));
		chmodSync(fixture, 0o755);
		const env = {
			...process.env, HOME: work, TMPDIR: work,
			OMP_KIT_RELEASE_LOCAL_COPIED: undefined, OMP_KIT_RELEASE_LOCAL_ROOT: undefined,
		};
		const result = await runFixtureAsync(["bash", fixture, ready, "unreachable", "23"], { cwd: ROOT, env, floor_s: 10 });
		expect(result.rc).not.toBe(0);
		expect(existsSync(ready)).toBe(false);
		const output = new TextDecoder().decode(result.stdout);
		expect(output).not.toContain("behavior: original");
		expect(output).not.toContain("behavior: MUTATED");
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(15) * 1_000);
const RELEASEDEADLINE1_BYTES = 256 * 4097;
// Poll a real fixture-created marker: fake timers cannot advance the real child,
// so poll on a short interval under a load-scaled fixtureDeadlineS bound.
async function waitForReleaseFile(marker: string, timeoutMs: number, label: string): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!existsSync(marker)) {
		if (Date.now() >= deadline) throw new Error(`${label}: fixture did not reach its marker`);
		await Bun.sleep(20);
	}
}

function releaseDeadlineEnv(work: string) {
	const path = join(work, "path-without-timeout");
	mkdirSync(path);
	// Expose only real tools reached before the fixture's downstream refusal, plus sleep for the
	// in-fixture signal waiter that polls a marker (the supervisor owns the deadline, not the waiter).
	const tools = ["bash", "sh", "python3", "git", "jq", "head", "tr", "mkdir", "date", "uname", "rm",
		"chmod", "grep", "awk", "sed", "cat", "dirname", "basename", "shasum", "openssl", "curl", "tar", "sleep"];
	if (process.platform === "darwin") tools.push("codesign", "xcrun", "security", "spctl", "ditto", "plutil");
	for (const name of tools) {
		const source = Bun.which(name);
		if (source !== null) symlinkSync(source, join(path, name));
	}
	symlinkSync(process.execPath, join(path, "bun"));
	return {
		PATH: path, HOME: work, TMPDIR: work, LC_ALL: "C",
		GIT_CEILING_DIRECTORIES: work, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
	};
}

function boundedConsumerFixture(work: string, body: string): string {
	const fixture = join(work, "bounded-consumer.sh");
	writeFileSync(fixture, `set -euo pipefail
ROOT=${releaseShellArg(ROOT)}
WORK=$1
STAGE_LOG="$WORK/stages"; : >"$STAGE_LOG"
CHILD=''
${helperScript}
${body}
`);
	chmodSync(fixture, 0o755);
	return fixture;
}

function writeReleaseExecutable(path: string, body: string): void {
	writeFileSync(path, `#!/bin/sh\n${body}\n`);
	chmodSync(path, 0o755);
}

function releasePattern(length: number, inverse = false): Uint8Array {
	const bytes = new Uint8Array(length);
	for (let index = 0; index < length; index++) bytes[index] = inverse ? 255 - (index & 255) : index & 255;
	return bytes;
}

test("RELEASEDEADLINE1 bounded preserves literal argv without evaluating shell syntax", async () => {
	const work = realpathSync(ownedTmp("release-deadline-argv", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	try {
		const sentinel = join(work, "argv-sentinel");
		const shellLooking = `$(/usr/bin/touch ${releaseShellArg(sentinel)}); *; literal`;
		const fixture = boundedConsumerFixture(work,
			`bounded 10 python3 -c ${releaseShellArg("import json,sys; print(json.dumps(sys.argv[1:]))")} ${releaseShellArg(shellLooking)}`);
		const result = await runFixtureAsync(["bash", fixture, work], { cwd: ROOT, env: releaseDeadlineEnv(work), floor_s: 15 });
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
		expect(JSON.parse(new TextDecoder().decode(result.stdout))).toEqual([shellLooking]);
		expect(existsSync(sentinel)).toBe(false);
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(30) * 1_000);

test("RELEASEDEADLINE1 bounded gives the command EOF even when its caller has stdin", async () => {
	const work = realpathSync(ownedTmp("release-deadline-stdin", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	try {
		const fixture = boundedConsumerFixture(work,
			`bounded 10 python3 -c ${releaseShellArg("import sys; print('stdin-eof' if sys.stdin.buffer.read() == b'' else 'stdin-data')")}`);
		const result = await runFixtureAsync(["bash", fixture, work], {
			cwd: ROOT, env: releaseDeadlineEnv(work), stdin: "caller input must not reach bounded child", floor_s: 15,
		});
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
		expect(new TextDecoder().decode(result.stdout).trim()).toBe("stdin-eof");
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(30) * 1_000);

test("RELEASEDEADLINE1 delivers distinct binary streams above 1 MiB before the child exits", async () => {
	const work = realpathSync(ownedTmp("release-deadline-binary", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const release = join(work, "allow-child-exit");
	try {
		const code = `import os,signal,sys,time
signal.alarm(6)
size=${RELEASEDEADLINE1_BYTES}
out=bytes(range(256)) * (size // 256)
err=bytes(255 - (i & 255) for i in range(size))
def write_all(fd, data):
    view=memoryview(data)
    while view:
        count=os.write(fd, view)
        view=view[count:]
write_all(1, out)
write_all(2, err)
while not os.path.exists(sys.argv[1]): time.sleep(0.005)
`;
		const fixture = boundedConsumerFixture(work, `bounded 20 python3 -c ${releaseShellArg(code)} ${releaseShellArg(release)}`);
		let stdoutBytes = 0, stderrBytes = 0;
		const { promise: reached, resolve: resolveReached } = Promise.withResolvers<void>();
		// kitlib run owns the group and drains both pipes; on_output observes
		// live delivery while the child still waits on the release marker.
		const running = run(["bash", fixture, work], {
			cwd: ROOT, env: releaseDeadlineEnv(work), deadline_s: fixtureDeadlineS(40),
			max_output_bytes: RELEASEDEADLINE1_BYTES + 65536,
			on_output: (stream, chunk) => {
				if (stream === "stdout") stdoutBytes += chunk.byteLength;
				else stderrBytes += chunk.byteLength;
				if (stdoutBytes >= RELEASEDEADLINE1_BYTES && stderrBytes >= RELEASEDEADLINE1_BYTES) resolveReached();
			},
		});
		// Both streams reach 1 MiB before the run settles: delivery precedes exit.
		const settledEarly = await Promise.race([running.then(() => true), reached.then(() => false)]);
		expect(settledEarly).toBe(false);
		writeFileSync(release, "exit\n");
		const result = await running;
		expect(result.timed_out).toBe(false);
		expect(result.rc).toBe(0);
		expect(Buffer.from(result.stdout).equals(releasePattern(RELEASEDEADLINE1_BYTES))).toBe(true);
		expect(Buffer.from(result.stderr).equals(releasePattern(RELEASEDEADLINE1_BYTES, true))).toBe(true);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}, fixtureDeadlineS(45) * 1_000);

test("RELEASEDEADLINE1 bounded preserves ordinary exit status 75", async () => {
	const work = realpathSync(ownedTmp("release-deadline-75", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	try {
		const fixture = boundedConsumerFixture(work, "bounded 10 /bin/sh -c 'exit 75'");
		const result = await runFixtureAsync(["bash", fixture, work], { cwd: ROOT, env: releaseDeadlineEnv(work), floor_s: 15 });
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(75);
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(30) * 1_000);

test("RELEASEDEADLINE1 bounded preserves a signaled command status", async () => {
	const work = realpathSync(ownedTmp("release-deadline-signal", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	try {
		const fixture = boundedConsumerFixture(work,
			`bounded 10 python3 -c ${releaseShellArg("import os,signal; os.kill(os.getpid(), signal.SIGTERM)")}`);
		const result = await runFixtureAsync(["bash", fixture, work], { cwd: ROOT, env: releaseDeadlineEnv(work), floor_s: 15 });
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(143);
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(30) * 1_000);

test("RELEASEDEADLINE1 launch failure neither evaluates argv nor leaks a sentinel", async () => {
	const work = realpathSync(ownedTmp("release-deadline-launch", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	try {
		const sentinel = join(work, "launch-sentinel");
		const shellLookingCommand = `$(/usr/bin/touch ${releaseShellArg(sentinel)})`;
		const fixture = boundedConsumerFixture(work, `bounded 10 ${releaseShellArg(shellLookingCommand)}`);
		const result = await runFixtureAsync(["bash", fixture, work], { cwd: ROOT, env: releaseDeadlineEnv(work), floor_s: 15 });
		expect(result.rc).not.toBe(0);
		expect(new TextDecoder().decode(result.stderr)).not.toContain(sentinel);
		expect(existsSync(sentinel)).toBe(false);
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(30) * 1_000);

test("RELEASEDEADLINE1 the two-hour release verdict does not widen other callers' one-hour ceiling", () => {
	const helper = join(ROOT, "scripts", "limit-process-tree.sh");
	const ceiling = (...limits: string[]) => runFixture(["/bin/sh", helper, ...limits, "/bin/sh", "-c", "exit 75"], { cwd: ROOT, floor_s: 10 }).rc;
	expect(ceiling("3600")).toBe(75);
	expect(ceiling("3601")).toBe(2);
	expect(ceiling("--release", "7200")).toBe(75);
	expect(ceiling("--release", "7201")).toBe(2);
});

for (const fd of [1, 2] as const) test(`RELEASEDEADLINE1 timeout returns 124 with fd ${fd} blocked and cleans the process group`, async () => {
	const work = realpathSync(ownedTmp("release-deadline-backpressure", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const started = join(work, "writer-started"), sentinel = join(work, "backpressure-sentinel");
	try {
		const code = `import os,signal,sys,time
signal.alarm(4)
pid=os.fork()
if pid == 0:
    signal.alarm(4)
    time.sleep(1.5)
    open(sys.argv[1],"wb").write(b"leaked")
    os._exit(0)
block=b"x" * 65536
os.set_blocking(${fd}, False)
try:
    for _ in range(1024): os.write(${fd}, block)
    sys.exit("kernel pipe did not fill")
except BlockingIOError:
    open(sys.argv[2],"wb").close()
os.set_blocking(${fd}, True)
os.write(${fd}, block)
`;
		const fixture = boundedConsumerFixture(work,
			`bounded 1 python3 -c ${releaseShellArg(code)} ${releaseShellArg(sentinel)} ${releaseShellArg(started)}`);
		// Popen leaves both kernel pipes unread. Bun's own subprocess streams can eagerly buffer gigabytes.
		const reader = `import os,subprocess,sys
p=subprocess.Popen(sys.argv[1:], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
try:
    status=p.wait(timeout=int(os.environ["PROBE_WAIT_S"]))
    p.communicate(timeout=int(os.environ["PROBE_COMM_S"]))
finally:
    if p.poll() is None: p.kill(); p.wait()
sys.exit(status)`;
		const result = await runFixtureAsync(["python3", "-c", reader, "bash", fixture, work], {
			cwd: ROOT, env: { ...releaseDeadlineEnv(work), PROBE_WAIT_S: String(Math.ceil(fixtureDeadlineS(8))), PROBE_COMM_S: String(Math.ceil(fixtureDeadlineS(6))) }, floor_s: 15,
		});
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(124);
		expect(existsSync(started)).toBe(true);
		expect(existsSync(sentinel)).toBe(false);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}, fixtureDeadlineS(30) * 1_000);

test("RELEASEDEADLINE1 normal leader exit cleans a still-running descendant group", async () => {
	const work = realpathSync(ownedTmp("release-deadline-normal-leader", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const armed = join(work, "descendant-armed"), sentinel = join(work, "normal-leader-sentinel");
	try {
		const code = `import os,sys,time
pid=os.fork()
if pid == 0:
    open(sys.argv[2],"wb").close()
    time.sleep(0.5)
    open(sys.argv[1],"wb").write(b"leaked")
    os._exit(0)
while not os.path.exists(sys.argv[2]): time.sleep(0.005)
`;
		const fixture = boundedConsumerFixture(work,
			`bounded 10 python3 -c ${releaseShellArg(code)} ${releaseShellArg(sentinel)} ${releaseShellArg(armed)}`);
		const result = await runFixtureAsync(["bash", fixture, work], {
			cwd: ROOT, env: releaseDeadlineEnv(work), floor_s: 15,
		});
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
		expect(existsSync(armed)).toBe(true);
		expect(existsSync(sentinel)).toBe(false);
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(30) * 1_000);

test("RELEASEDEADLINE1 cancellation during command substitution kills the actual helper session", async () => {
	const work = realpathSync(ownedTmp("release-deadline-cancel-substitution", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const armed = join(work, "cancel-descendant-armed"), ready = join(work, "cancel-ready"), sentinel = join(work, "cancel-sentinel");
	const runnerPid = join(work, "runner.pid");
	try {
		const code = `import os,signal,sys,time
signal.alarm(4)
pid=os.fork()
if pid == 0:
    signal.alarm(4)
    open(sys.argv[2],"wb").close()
    time.sleep(1.5)
    open(sys.argv[3],"wb").write(b"leaked")
    os._exit(0)
while not os.path.exists(sys.argv[2]): time.sleep(0.005)
open(sys.argv[1],"wb").close()
while True: time.sleep(1)
`;
		const fixture = boundedConsumerFixture(work,
			`captured="$(bounded 30 python3 -c ${releaseShellArg(code)} ${releaseShellArg(ready)} ${releaseShellArg(armed)} ${releaseShellArg(sentinel)})"\nprintf '%s\\n' "$captured"`);
		// exec preserves the reported PID. Signal the actual release supervisor rather
		// than a raw Bash group, where the shell can defer TERM during substitution.
		const running = runFixtureAsync(["/bin/sh", "-c", 'printf "%s\\n" "$$" >"$1"; shift; exec "$@"', "release-cancel", runnerPid,
			"/bin/sh", join(ROOT, "scripts", "limit-process-tree.sh"), "--release-runner", "--", "/bin/bash", fixture, work], {
			cwd: ROOT, env: releaseDeadlineEnv(work), floor_s: 20,
		});
		await waitForReleaseFile(runnerPid, fixtureDeadlineS(10) * 1_000, "release supervisor pid");
		await waitForReleaseFile(ready, fixtureDeadlineS(10) * 1_000, "command substitution descendant");
		process.kill(safePid(Number(readFileSync(runnerPid, "utf8"))), "SIGTERM");
		const result = await running;
		expect(result.timed_out).toBe(false);
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(143);
		expect(existsSync(sentinel)).toBe(false);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}, fixtureDeadlineS(30) * 1_000);

for (const [signal, status] of [["SIGHUP", 129], ["SIGINT", 130], ["SIGTERM", 143]] as const)
test.skipIf(process.platform !== "darwin")(`RELEASEDEADLINE1 real release runner forwards ${signal} during command substitution`, async () => {
	const work = realpathSync(ownedTmp("release-deadline-real-cancel", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const ready = join(work, "curl-ready"), armed = join(work, "curl-descendant-armed"), sentinel = join(work, "curl-sentinel");
	const runnerPidFile = join(work, "runner.pid");
	try {
		const bin = join(work, "bin");
		mkdirSync(bin);
		const executable = hostPreflight(work);
		mkdirSync(join(work, "gh-config"));
		writeReleaseExecutable(join(bin, "gh"), `printf '%s\\n' "$*" >> ${releaseShellArg(join(work, "gh-calls"))}\nexit 1`);
		const curl = `import os,signal,sys,time
signal.alarm(4)
pid=os.fork()
if pid == 0:
    signal.alarm(4)
    open(sys.argv[2],"wb").close()
    time.sleep(1.5)
    open(sys.argv[3],"wb").write(b"leaked")
    os._exit(0)
while not os.path.exists(sys.argv[2]): time.sleep(0.005)
open(sys.argv[1],"wb").close()
while True: time.sleep(1)
`;
		writeReleaseExecutable(join(bin, "curl"),
			`exec python3 -c ${releaseShellArg(curl)} ${releaseShellArg(ready)} ${releaseShellArg(armed)} ${releaseShellArg(sentinel)}`);
		const env = {
			...releaseDeadlineEnv(work),
			RELEASE_TEST_BIN: bin,
			GH_CONFIG_DIR: join(work, "gh-config"),
			RELEASE_TEST_PIDFILE: runnerPidFile,
		};
		// The entry records the supervisor pid; the driver signals that exact
		// incarnation, the same single process the handle-based driver reached.
		const running = runFixtureAsync(["bash", executable, "--dry-run", "--version", "9.9.9"], {
			cwd: ROOT, env, floor_s: 20,
		});
		await waitForReleaseFile(runnerPidFile, fixtureDeadlineS(10) * 1_000, "release runner pid");
		await waitForReleaseFile(ready, fixtureDeadlineS(10) * 1_000, "real release curl probe");
		process.kill(safePid(Number(readFileSync(runnerPidFile, "utf8"))), signal);
		const result = await running;
		expect(result.timed_out).toBe(false);
		// The runner traps the signal and exits with the 128+signal status.
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(status);
		expect(existsSync(sentinel)).toBe(false);
		expect(existsSync(join(work, "gh-calls"))).toBe(false);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}, fixtureDeadlineS(30) * 1_000);

for (const [sig, status] of [["HUP", 129], ["INT", 130], ["TERM", 143]] as const)
test(`RELEASEDEADLINE1 outer cleanup re-locks under stdout backpressure on ${sig}`, async () => {
	const owned = ownedTmp("release-cleanup-pipe", { root: process.env.TMPDIR });
	const work = realpathSync(owned.path), scripts = join(work, "scripts"), bin = join(work, "bin");
	try {
		mkdirSync(scripts); mkdirSync(bin);
		for (const file of ["kitlib-tmp.sh", "kitlib-proc.sh", "limit-process-tree.sh", "release-local-process.sh"]) cpSync(join(ROOT, "scripts", file), join(scripts, file));
		for (const tool of ["date", "head", "tr", "mkdir", "rm", "chmod", "ps", "sed", "python3"]) {
			const executable = Bun.which(tool);
			if (!executable) throw new Error(`missing fixture tool: ${tool}`);
			symlinkSync(executable, join(bin, tool));
		}
		// This is the only security executable on PATH. No signing tools, accounts or keychains are used.
		writeReleaseExecutable(join(bin, "security"), `[ "$#" -eq 2 ] && [ "$1" = lock-keychain ] && [ "$2" = "$TMPDIR/synthetic" ] || exit 92
printf 'locked\\n' >>"$TMPDIR/relocks"`);
		const fixture = join(scripts, "cleanup-witness.sh");
		const target = `import os,signal,time
signal.alarm(6)
if os.fork()==0:
    signal.signal(signal.SIGHUP,signal.SIG_IGN); signal.signal(signal.SIGINT,signal.SIG_IGN); signal.signal(signal.SIGTERM,signal.SIG_IGN)
    open("armed","w").close()
    time.sleep(3)
    open("leaked","w").close()
    os._exit(0)
while not os.path.exists("armed"): time.sleep(.005)
open("ready","w").close()
signal.pause()`;
		writeFileSync(fixture, `set -eu
ROOT=${releaseShellArg(work)}
${releaseLocalBootstrap}
. "$ROOT/scripts/kitlib-tmp.sh"
. "$ROOT/scripts/kitlib-proc.sh"
. "$ROOT/scripts/release-local-process.sh"
kitlib_tmp WORK release-cleanup
say() { echo "== $*"; }
${releaseStage("release_cutter_lock_acquire() {", "DRY_RUN=0\n")}
${releaseStage("CHILD=''\nPACKAGE_PENDING=0\nUNLOCKED=0", "# ---------------------------------------------------------------------------------------------- 1. preflight")}
KEYCHAIN="$TMPDIR/synthetic"; UNLOCKED=1; STAGE=sign; SUBSTEP=keychain
result="$(bounded 10 python3 -c ${releaseShellArg(target)})"
exit 93`);
		// A real, full OS pipe: do not drain it to make the runner terminate. Only the outer PID receives the signal.
		const probe = `import os,signal,subprocess,sys,time
r,w=os.pipe()
os.set_blocking(w,False)
try:
    while True: os.write(w,b"x"*4096)
except BlockingIOError: pass
os.set_blocking(w,True)
p=subprocess.Popen(["/bin/bash",sys.argv[1]],stdout=w,stderr=subprocess.PIPE)
os.close(w)
try:
    stop=time.monotonic()+3
    while not os.path.exists("ready"):
        if p.poll() is not None:
            _,err=p.communicate(timeout=int(os.environ["PROBE_COMM_S"]))
            raise RuntimeError(("command exited before arming",p.returncode,err))
        if time.monotonic()>stop: raise RuntimeError("command did not arm")
        time.sleep(.01)
    p.send_signal(getattr(signal,"SIG"+sys.argv[2]))
    rc=p.wait(timeout=int(os.environ["PROBE_WAIT_S"]))
    _,err=p.communicate(timeout=int(os.environ["PROBE_COMM_S"]))
    if rc!=int(sys.argv[3]): raise RuntimeError((rc,err))
finally:
    os.close(r)
    if p.poll() is None:
        try: p.wait(timeout=int(os.environ["PROBE_KILLWAIT_S"]))
        except subprocess.TimeoutExpired: p.kill(); p.wait()`;
		const result = await runFixtureAsync(["python3", "-c", probe, fixture, sig, String(status)], {
			cwd: work, env: { HOME: work, TMPDIR: work, PATH: bin, PROBE_WAIT_S: String(Math.ceil(fixtureDeadlineS(8))), PROBE_COMM_S: String(Math.ceil(fixtureDeadlineS(6))), PROBE_KILLWAIT_S: String(Math.ceil(fixtureDeadlineS(3))) }, floor_s: 18,
		});
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
		expect(readFileSync(join(work, "relocks"), "utf8")).toBe("locked\n");
		expect(existsSync(join(work, "leaked"))).toBe(false);
	} finally { owned.cleanup(); }
}, fixtureDeadlineS(25) * 1_000);

test("RELEASEDEADLINE1 outer cleanup removes a TERM-ignoring same-group survivor after a normal exit", async () => {
	const owned = ownedTmp("release-runner-survivor", { root: process.env.TMPDIR });
	try {
		const code = `import os,signal,time
if os.fork()==0:
    signal.alarm(4)
    signal.signal(signal.SIGTERM,signal.SIG_IGN)
    open("armed","w").close()
    time.sleep(1.5)
    open("leaked","w").close()
    os._exit(0)
while not os.path.exists("armed"): time.sleep(.005)
os._exit(75)`;
		// The descendant holds the captured descriptors until it exits.
		const result = await runFixtureAsync(["/bin/sh", join(ROOT, "scripts/limit-process-tree.sh"), "--release-runner", "--", "python3", "-c", code],
			{ cwd: owned.path, floor_s: 8 });
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(75);
		expect(existsSync(join(owned.path, "armed"))).toBe(true);
		expect(existsSync(join(owned.path, "leaked"))).toBe(false);
	} finally { owned.cleanup(); }
}, fixtureDeadlineS(12) * 1_000);

test.skipIf(process.platform !== "darwin")("RELEASEDEADLINE1 normal, advance-only, and resume entry modes reach real guards without GNU timeout", () => {
	const work = realpathSync(ownedTmp("release-deadline-entry-modes", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	try {
		const bin = join(work, "bin");
		mkdirSync(bin);
		mkdirSync(join(work, "gh-config"));
		const executable = hostPreflight(work), root = join(work, "release-root");
		const repro = join(bin, "repro");
		writeReleaseExecutable(repro, `printf '%s\\n' '{"ok":true,"data":{"result":"IDENTICAL"}}'`);
		const env = {
			...releaseDeadlineEnv(work),
			RELEASE_TEST_BIN: bin,
			GH_CONFIG_DIR: join(work, "gh-config"),
			OMP_KIT_REPRO_CHECK_CMD: repro,
		};
		writeReleaseExecutable(join(bin, "gh"), `printf '%s\\n' "$*" >> ${releaseShellArg(join(work, "gh-calls"))}\nexit 1`);
		expect(existsSync(join(env.PATH, "timeout"))).toBe(false);
		expect(existsSync(join(env.PATH, "gtimeout"))).toBe(false);
		const initialized = runFixture(["git", "-C", root, "init", "-q", "-b", "main"], { cwd: ROOT, env, floor_s: 10 });
		expect(initialized.rc, new TextDecoder().decode(initialized.stderr)).toBe(0);
		const cases = [
			{ name: "normal", args: ["--dry-run", "--version", "9.9.9"], guard: "gh is not authenticated to github.com", needsGh: true },
			{ name: "advance-only", args: ["--advance-only", "--version", "9.9.9"], guard: "ADVANCE_ONLY_NOT_PUBLISHED: origin tag lookup failed", needsGh: false },
			{ name: "resume-from-draft", args: ["--resume-from-draft", "--version", "9.9.9"], guard: "gh is not authenticated to github.com", needsGh: true },
		] as const;
		for (const entry of cases) {
			rmSync(join(work, "gh-calls"), { force: true });
			const result = runFixture(["bash", executable, ...entry.args], { cwd: ROOT, env, floor_s: 30 });
			const stderr = new TextDecoder().decode(result.stderr);
			expect(result.rc, `${entry.name}: ${stderr}`).toBe(4);
			expect(stderr, entry.name).toContain(entry.guard);
			expect(stderr, entry.name).not.toContain("missing tool: timeout");
			if (entry.needsGh) {
				expect(readFileSync(join(work, "gh-calls"), "utf8")).toContain("auth status --hostname github.com");
			} else {
				expect(stderr, entry.name).toContain("fatal:");
				expect(existsSync(join(work, "gh-calls"))).toBe(false);
			}
		}
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(120) * 1_000);

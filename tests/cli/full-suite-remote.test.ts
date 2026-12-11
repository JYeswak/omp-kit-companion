// SUITEREMOTE1 (ompkit-qsktr): the full suite's Linux share runs on remote workers and composes ONE
// verdict with the local-required (macOS-only) remainder judged here. The workers are fixture hosts
// behind a fixture ssh transport (no network): each runs the shipped judge in a private HOME, exactly
// the worker-side commands full-suite-remote.py sends, so the shard, transfer and validation paths are
// the real ones.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyTreeSync } from "./fixture-copy.ts";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { gunzipSync } from "node:zlib";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { atomicDarwinFailureNotice, localFailureBeforeDrain, preflightShortCircuit, remoteFailureBeforeDrain } from "./full-suite-first-failure-fixture.ts";
import "./full-suite-likely-first-fixture.ts";

const repoRoot = resolve(import.meta.dir, "../..");
const verdict = join(repoRoot, "scripts", "full-suite-verdict.sh");
const store = join(repoRoot, "scripts", "full-suite-verdict-store.py");
const remote = join(repoRoot, "scripts", "full-suite-remote.py");
const scratch = ownedTmp("suite-remote", { root: process.env.TMPDIR, bead: "ompkit-qsktr" });
afterAll(() => cleanupAllOwnedTmp());
const CASE_MS = fixtureDeadlineS(240) * 1_000;
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

// The fixture transport: ssh [-o OPT]... TARGET COMMAND. A probe gets the worker's canned answers (its
// READY.json, disk, memory, cores); every other command runs for real in that host's private HOME.
// A target containing "bogus" is unreachable; FIXTURE_DROP names a host whose shard connection drops.
// SHARDPHASE1 captures the real tar streams and puts reset/corruption at the transport boundary.
const SSH = String.raw`#!/bin/sh
while [ "$#" -gt 0 ]; do case "$1" in -o) shift 2 ;; *) break ;; esac; done
target=$1; command=$2
case "$target" in *bogus*) echo "ssh: Could not resolve hostname $target" >&2; exit 255 ;; esac
host="$FIXTURE_HOSTS/$target"
mkdir -p "$host/work"
worker() { HOME="$host" PATH="$FIXTURE_BIN:$PATH" /bin/sh -c "$command"; }
case "$command" in
	*@@disk*) cat "$FIXTURE_HOSTS/READY.json"; echo; echo "@@disk 99999999"; echo "@@mem 9999999"; echo "@@cpu 2"; exit 0 ;;
	*FENCED_PRESTART*)
		if [ -n "$FIXTURE_FALSE_FENCE" ]; then printf 'FENCED_PRESTART foreign deadbeef\n'; exit 0; fi
		[ "$target" != "$FIXTURE_DROP" ] || [ -n "$FIXTURE_PRESTART" ] || exit 255 ;;
	*--shard-files*)
		if [ "$target" = "$FIXTURE_DROP" ]; then echo "Connection reset by peer" >&2; exit 255; fi
		if [ -n "$FIXTURE_DROP_RETRY" ]; then
			case "$command" in *-retry*) echo "Connection reset after reassigning shard" >&2; exit 255 ;; esac
		fi
		if [ -n "$FIXTURE_CAPTURE" ]; then
			worker || exit "$?"
			set -- "$host"/work/run-*/out/result.json
			[ "$#" -eq 1 ] && cp "$1" "$host/terminal.json" || exit 42
			printf 'terminal\n' >>"$host/child-runs"
			if [ "$target" = "$FIXTURE_BAD_STATUS" ]; then
				python3 -c 'import json, pathlib, sys; p = pathlib.Path(sys.argv[1]); d = json.loads(p.read_bytes()); d["status"].append("RED"); p.write_text(json.dumps(d))' "$1" || exit "$?"
			fi
			if [ "$target" = "$FIXTURE_DENY_RED_CHECKPOINT" ]; then
				find "$FIXTURE_CAPTURE" -name plan.json -exec sh -c 'printf blocked >"$(dirname "$1").red"' sh {} \;
			fi
			if [ "$target" = "$FIXTURE_DROP_AFTER" ]; then echo "Connection reset by peer" >&2; exit 255; fi
			exit 0
		fi ;;
	*'tar -xf -'*)
		if [ -n "$FIXTURE_CAPTURE" ]; then
			find "$FIXTURE_CAPTURE" -name plan.json -exec cp {} "$host/plan.json" \;
			cat >"$host/upload.tar" && worker <"$host/upload.tar" || exit "$?"
			set -- "$host"/work/run-*/cand.tar.gz
			suffix=.gz
			# The immutable SHARDPHASE1 parent plant still sends plain tar.
			if [ ! -f "$1" ]; then set -- "$host"/work/run-*/cand.tar; suffix=; fi
			[ "$#" -eq 1 ] && [ -f "$1" ] || exit 42
			dir=$(dirname "$1")
			for name in cand.tar git.tar judge.tar; do
				wc -c <"$dir/$name$suffix" || exit "$?"
			done >"$host/upload-parts.bytes" || exit "$?"
			if [ "$target" = "$FIXTURE_BAD_GZIP" ]; then
				printf 'not gzip' >"$dir/cand.tar.gz" || exit "$?"
				printf 'cand.tar.gz\n' >"$host/corrupted-member" || exit "$?"
			fi
			exit 0
		fi ;;
	*'tar -cf -'*)
		if [ "$target" = "$FIXTURE_BAD_FETCH" ]; then printf 'not a tar file'; exit 0; fi
		if [ -n "$FIXTURE_CAPTURE" ]; then worker >"$host/fetch.tar" && cat "$host/fetch.tar"; exit "$?"; fi ;;
	*'rm -rf "$HOME/work/$1"'*)
		if [ "$target" = "$FIXTURE_NO_CLEANUP" ]; then exit 255; fi ;;
esac
HOME="$host" PATH="$FIXTURE_BIN:$PATH" exec /bin/sh -c "$command"
`;
// Workers carry util-linux flock; the fixture host has none of its own.
const FLOCK = `#!/bin/sh
verbose=
if [ "$1" = --verbose ]; then verbose=1; shift; fi
[ "$1" = -w ] && shift 2
shift
[ -z "$FIXTURE_CAPTURE" ] || : >"$HOME/entered-flock"
if [ -n "$verbose" ] && [ -n "$FIXTURE_LOCK_WAIT" ]; then
	rc=0
	"$@" || rc=$?
	if [ "$HOME" = "$FIXTURE_HOSTS/omp-suite@worker-2" ]; then FIXTURE_LOCK_WAIT=0.000009; fi
	printf 'flock: getting lock took %s seconds\\nflock: executing env\\n' "$FIXTURE_LOCK_WAIT"
	exit "$rc"
fi
exec "$@"
`;

async function sh(argv: string[], cwd: string, env: Record<string, string>, floor = 30) {
	return runFixtureAsync(argv, { cwd, env, floor_s: floor, label: argv.slice(0, 3).join(" ") });
}

async function git(cwd: string, ...args: string[]): Promise<string> {
	const r = await sh(["git", ...args], cwd, cleanEnv());
	if (r.rc !== 0) throw new Error(`git ${args.join(" ")}: ${text(r.stderr)}`);
	return text(r.stdout).trim();
}

function cleanEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && !key.startsWith("FULL_SUITE_REMOTE") && !key.startsWith("FIXTURE_")) env[key] = value;
	}
	env.OMP_KIT_OMP_SRC_FETCH = "0";
	return env;
}

interface Fixture { dir: string; repo: string; cache: string; commit: string; tree: string; env: Record<string, string> }

// A candidate with Bun, shell and Python suites, and tests/cli/service.test.ts, the local-required file.
async function fixture(name: string, failing: boolean | number = false): Promise<Fixture> {
	const dir = join(scratch.path, name);
	const repo = join(dir, "repo");
	const hosts = join(dir, "hosts");
	const bin = join(dir, "bin");
	for (const path of [join(repo, "tests", "cli"), join(repo, "tests", "scripts"), join(repo, "scripts"), hosts, bin]) mkdirSync(path, { recursive: true });
	// The runner sources the candidate's own kitlib-tmp.sh for every suite's private scratch.
	copyTreeSync(join(repoRoot, "scripts", "kitlib-tmp.sh"), join(repo, "scripts", "kitlib-tmp.sh"));
	const pass = (label: string) => `import { expect, test } from "bun:test";\ntest("${label}", () => expect(1).toBe(1));\n`;
	writeFileSync(join(repo, "tests/cli/alpha.test.ts"), pass("alpha"));
	writeFileSync(join(repo, "tests/cli/beta.test.ts"), failing
		? `import { expect, test } from "bun:test";\nfor (let i = 1; i <= ${Number(failing)}; i++) test(i === 1 ? "beta planted failure" : "beta named failure " + i, () => expect(1).toBe(2));\n`
		: pass("beta"));
	writeFileSync(join(repo, "tests/cli/service.test.ts"), pass("service on this host"));
	writeFileSync(join(repo, "tests/cli/gamma.test.sh"), "#!/bin/sh\necho gamma ok\n");
	writeFileSync(join(repo, "tests/scripts/delta_test.py"), "print('delta ok')\n");
	await git(repo, "init", "-q");
	await git(repo, "config", "user.name", "SUITEREMOTE1 test");
	await git(repo, "config", "user.email", "suiteremote1@example.invalid");
	await git(repo, "add", "tests", "scripts");
	await git(repo, "commit", "-q", "-m", "[test] SUITEREMOTE1 fixture");
	writeFileSync(join(hosts, "..", "ssh"), SSH);
	chmodSync(join(hosts, "..", "ssh"), 0o755);
	writeFileSync(join(bin, "flock"), FLOCK);
	chmodSync(join(bin, "flock"), 0o755);
	// A fixture host stands in for a real suite worker, which carries bun at
	// ~/.bun/bin (suite-worker-setup.sh parity). The worker shell rebuilds PATH
	// from its own HOME (fixed-env.sh), so a coordinator PATH entry cannot reach
	// it: on this Mac /opt/homebrew/bin survives, but on a stock runner bun lives
	for (const worker of ["omp-suite@worker-1", "omp-suite@worker-2"]) {
		const workerBunDir = join(hosts, worker, ".bun", "bin");
		mkdirSync(workerBunDir, { recursive: true });
		symlinkSync(process.execPath, join(workerBunDir, "bun"));
	}
	const marker = await sh(["python3", remote, "pins", "--marker"], repoRoot, cleanEnv());
	writeFileSync(join(hosts, "READY.json"), JSON.stringify({ pins: text(marker.stdout).trim() }));
	const env = cleanEnv();
	Object.assign(env, {
		FULL_SUITE_REMOTE: "1", FULL_SUITE_REMOTE_WORKERS: "omp-suite@worker-1 omp-suite@worker-2",
		FULL_SUITE_REMOTE_SSH: join(dir, "ssh"), FIXTURE_HOSTS: hosts, FIXTURE_BIN: bin,
	});
	return { dir, repo, cache: join(dir, "cache"), commit: await git(repo, "rev-parse", "HEAD"),
		tree: await git(repo, "rev-parse", "HEAD^{tree}"), env };
}

async function judge(f: Fixture, extra: Record<string, string | undefined> = {}, judgeScript = verdict) {
	const env = { ...f.env };
	for (const [key, value] of Object.entries(extra)) {
		if (value === undefined) delete env[key]; else env[key] = value;
	}
	const r = await sh(["sh", judgeScript, "--repo", f.repo, "--commit", f.commit, "--judge-role", "main", "--cache-dir", f.cache],
		f.repo, env, 200);
	return { rc: r.rc, out: `${text(r.stdout)}\n${text(r.stderr)}` };
}

// The record path the store resolves for this judge and runtime (the same environment the run saw).
async function recordPath(f: Fixture): Promise<string> {
	const r = await sh(["python3", store, "path", "--repo", f.repo, "--tree", f.tree, "--role", "main",
		"--judge-root", repoRoot, "--cache-dir", f.cache], f.repo, f.env);
	if (r.rc !== 0) throw new Error(`store path: ${text(r.stderr)}`);
	return text(r.stdout).trim();
}

// release-local's reader: require-pass for the main role on the exact source tree.
async function requirePass(f: Fixture, cache = f.cache) {
	const r = await sh(["python3", store, "require-pass", "--repo", f.repo, "--tree", f.tree, "--role", "main",
		"--judge-root", repoRoot, "--suite-root", f.repo, "--cache-dir", cache], f.repo, f.env);
	return { rc: r.rc, out: text(r.stdout).trim() };
}

let passing: Fixture | undefined;

test("remote shards and the local-required remainder compose one main-role PASS release-local accepts", async () => {
	const f = await fixture("pass");
	const run = await judge(f);
	expect(run.rc, run.out).toBe(0);
	expect(run.out).toContain("FULL-SUITE: REMOTE: 4 files on Linux workers; this host runs bun=1 shell=0 python=0 (local-required)");
	expect(run.out).toContain("FULL-SUITE: VERDICT PASS");
	const record = JSON.parse(readFileSync(await recordPath(f), "utf8"));
	const shards = record.evidence.remote.shards as { worker: string; files: string[] }[];
	expect(shards.map(shard => shard.worker).sort()).toEqual(["omp-suite@worker-1", "omp-suite@worker-2"]);
	expect(shards.flatMap(shard => shard.files).sort()).toEqual(
		["tests/cli/alpha.test.ts", "tests/cli/beta.test.ts", "tests/cli/gamma.test.sh", "tests/scripts/delta_test.py"]);
	expect(record.evidence.remote.local_required).toEqual(["tests/cli/service.test.ts"]);
	const local = record.evidence.files.filter((row: { origin?: string }) => row.origin !== "remote");
	expect(local.map((row: { path: string }) => row.path)).toEqual(["tests/cli/service.test.ts"]);
	expect(await requirePass(f)).toEqual({ rc: 0, out: "PASS" });
	passing = f;
}, CASE_MS);

test("a planted failing test in a remote shard makes the composed verdict FAIL", async () => {
	const f = await fixture("planted-fail", true);
	const run = await judge(f);
	expect(run.rc, run.out).not.toBe(0);
	expect(run.out).toContain("FULL-SUITE: VERDICT FAIL");
	expect(run.out).toContain("beta planted failure");
	const record = JSON.parse(readFileSync(await recordPath(f), "utf8"));
	expect(record.verdict).toBe("FAIL");
	expect(record.evidence.bun_fail).toBe(1);
	const reader = await requirePass(f);
	expect(reader).toEqual({ rc: 1, out: "FAIL" });
}, CASE_MS);

test("a shard whose connection drops leaves no verdict, never PASS", async () => {
	const f = await fixture("dropped-shard");
	const run = await judge(f, { FIXTURE_DROP: "omp-suite@worker-2" });
	expect(run.rc, run.out).not.toBe(0);
	expect(run.out).toContain("INCOMPLETE shard omp-suite@worker-2");
	expect(run.out).toContain("remote shards ended without complete evidence");
	expect(existsSync(await recordPath(f))).toBe(false);
	expect((await requirePass(f)).out).toBe("MISS");
	// The shard that finished still records its files' times for the next split; the dropped one adds none.
	const tables = readdirSync(f.cache, { recursive: true }).map(String).filter(path => path.endsWith(join("timings", "remote-linux.json")));
	expect(tables.length).toBe(1);
	const timed = Object.keys(JSON.parse(readFileSync(join(f.cache, tables[0]!), "utf8")).files);
	const remoteFiles = ["tests/cli/alpha.test.ts", "tests/cli/beta.test.ts", "tests/cli/gamma.test.sh", "tests/scripts/delta_test.py"];
	expect(timed.length).toBeGreaterThan(0);
	expect(timed.length).toBeLessThan(remoteFiles.length);
	for (const path of timed) expect(remoteFiles).toContain(path);
}, CASE_MS);

test("SHARDRETRY1: only a fenced prestart loss reassigns the same files to another worker", async () => {
	const f = await fixture("fenced-prestart-retry");
	const run = await judge(f, { FIXTURE_DROP: WORKER_2, FIXTURE_PRESTART: "1" });
	expect(run.rc, run.out).toBe(0);
	expect(run.out).toContain("FULL-SUITE: VERDICT PASS");
	const record = JSON.parse(readFileSync(await recordPath(f), "utf8"));
	const rows = record.evidence.files as { path: string; worker?: string }[];
	expect(rows.map(row => row.path).sort()).toEqual(
		["tests/cli/alpha.test.ts", "tests/cli/beta.test.ts", "tests/cli/gamma.test.sh",
		 "tests/cli/service.test.ts", "tests/scripts/delta_test.py"]);
	expect(rows.filter(row => row.worker).map(row => row.worker)).toEqual(Array(4).fill(WORKER_1));
	expect(rows.find(row => row.path === "tests/cli/service.test.ts")?.worker).toBeUndefined();
	expect(await requirePass(f)).toEqual({ rc: 0, out: "PASS" });
}, CASE_MS);

test("SHARDRETRY1: losing the replacement leaves no PASS", async () => {
	const f = await fixture("fenced-replacement-loss");
	const run = await judge(f, { FIXTURE_DROP: WORKER_2, FIXTURE_PRESTART: "1", FIXTURE_DROP_RETRY: "1" });
	expect(run.rc, run.out).toBe(1);
	expect(run.out).toContain("retry exhausted");
	expect((await requirePass(f)).out).toBe("MISS");
}, CASE_MS);

test("SHARDRETRY1: an exit-zero fence receipt for a different attempt cannot retry", async () => {
	const f = await fixture("fenced-foreign-receipt");
	const run = await judge(f, { FIXTURE_DROP: WORKER_2, FIXTURE_PRESTART: "1", FIXTURE_FALSE_FENCE: "1" });
	expect(run.rc, run.out).toBe(1);
	expect(run.out).toContain("no verified prestart fence for a retry");
	expect(run.out).not.toContain("retrying the same files");
	expect((await requirePass(f)).out).toBe("MISS");
}, CASE_MS);

// The macOS transport fixture has a fake flock only for existing portability cases. This case
// runs both actual worker commands with Linux flock so the race cannot be masked by that shim.
test.skipIf(process.platform !== "linux")("SHARDRETRY1: real flock orders the start and the durable fence", async () => {
	const probe = String.raw`
import io, os, pathlib, runpy, select, subprocess, sys, tarfile

mod = runpy.run_path(sys.argv[1])
home = pathlib.Path(sys.argv[2])
timeout = int(sys.argv[3])
(home / "work").mkdir(parents=True)
env = dict(os.environ, HOME=str(home))

def archive(entries):
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz") as tf:
        for name, body in entries:
            member = tarfile.TarInfo(name)
            member.size = len(body)
            tf.addfile(member, io.BytesIO(body))
    return out.getvalue()

payload = io.BytesIO()
worker = b'printf "entered\\n"; read x; printf "%s\\n" "$x" > "$HOME/exited"\n'
with tarfile.open(fileobj=payload, mode="w") as tf:
    for name, body in [
        ("cand.tar.gz", archive([])), ("git.tar.gz", archive([])),
        ("judge.tar.gz", archive([("scripts/full-suite-verdict.sh", worker)])), ("files.list", b"x\n"),
    ]:
        member = tarfile.TarInfo(name)
        member.size = len(body)
        tf.addfile(member, io.BytesIO(body))

def command(action, run, token):
    args = ["sh", "-c", mod[action], action, run, token]
    return args + (["commit", "main", "1", str(timeout)] if action == "SHARD" else [])

def call(action, run, token, data=b""):
    return subprocess.run(command(action, run, token), env=env, input=data, capture_output=True, timeout=timeout)

first, second = "run-0000000000000001", "run-0000000000000002"
key = "a" * 64
assert call("UPLOAD", first, key, payload.getvalue()).returncode == 0
assert call("FENCE", first, "b" * 64).returncode == 23
fenced = call("FENCE", first, key)
assert fenced.returncode == 0 and fenced.stdout == f"FENCED_PRESTART {first} {key}\n".encode(), fenced
assert call("SHARD", first, key).returncode == 23
assert call("UPLOAD", first, key, payload.getvalue()).returncode != 0
assert (home / "work" / first / "state").read_text() == "FENCED_PRESTART\n"
assert not (home / "exited").exists()

# A judge admitted at the coordinator does not get a fresh timeout by starting late.
late = "run-0000000000000003"
assert call("UPLOAD", late, key, payload.getvalue()).returncode == 0
past_budget = ["flock", "-w", str(timeout), str(home / "work" / ".suite.lock"), "sh", "-c",
               mod["START"], "suite-attempt", late, key, "commit", "main", "1", "0"]
expired = subprocess.run(past_budget, env=env, input=b"", capture_output=True, timeout=timeout)
assert expired.returncode == 24 and not (home / "work" / late / "state").exists(), expired
assert call("FENCE", late, key).returncode == 0

assert call("UPLOAD", second, key, payload.getvalue()).returncode == 0
with subprocess.Popen(command("SHARD", second, key), env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as started:
    try:
        assert select.select([started.stdout], [], [], timeout)[0], "judge never entered"
        assert started.stdout.readline() == b"entered\n"
        assert call("FENCE", second, key).returncode == 1, "fence did not find the inherited lock busy"
        assert (home / "work" / second / "state").read_text() == "STARTED\n"
    finally:
        started.communicate(b"drained\n", timeout=timeout)
assert started.returncode == 0
assert (home / "exited").read_text() == "drained\n"
assert call("FENCE", second, key).returncode == 23
print("real flock: fenced cannot start; started cannot be fenced before or after drain")
`;
	const home = join(scratch.path, "real-flock");
	const r = await sh(["python3", "-B", "-c", probe, remote, home, String(fixtureDeadlineS(10))], repoRoot, cleanEnv());
	expect(r.rc, text(r.stderr)).toBe(0);
	expect(text(r.stdout)).toContain("fenced cannot start; started cannot be fenced");
}, CASE_MS);

// SHARDEVIDENCE1: a shard that finished with a FAIL holds the only copy of its failing test names (the worker's run
// directory is cleaned once its evidence is fetched). An INCOMPLETE sibling used to end the run before they were printed.
// Whichever worker holds the planted failure, dropping the OTHER one must still name it in the coordinator output.
test("SHARDEVIDENCE1: a failing shard's test names reach the log even when a sibling shard is INCOMPLETE", async () => {
	const outputs: string[] = [];
	for (const dropped of ["omp-suite@worker-1", "omp-suite@worker-2"]) {
		const f = await fixture(`fail-then-drop-${dropped.slice(-1)}`, true);
		const run = await judge(f, { FIXTURE_DROP: dropped });
		expect(run.rc, run.out).not.toBe(0);
		expect(run.out).toContain(`INCOMPLETE shard ${dropped}`);
		expect(existsSync(await recordPath(f))).toBe(false);
		outputs.push(run.out);
	}
	const named = outputs.filter(out => out.includes("failing rows follow") && out.includes("beta planted failure"));
	expect(named.length, outputs.join("\n----\n")).toBe(1);
}, CASE_MS * 2);

test("SHARDREDKEEP1: a lost sibling cannot truncate a validated failure report", async () => {
	const f = await fixture("partial-red-81", 81);
	const judgeScript = phaseJudge(f);
	const run = await judge(f, { FIXTURE_CAPTURE: f.cache, FIXTURE_DROP: WORKER_1 }, judgeScript);
	expect(run.rc, run.out).toBe(1);
	expect(run.out).toContain(`INCOMPLETE shard ${WORKER_1}`);
	expect(run.out).toContain("beta planted failure");
	const partial = run.out.split("\n").find(line => line.includes("nothing was cached; partial log: "));
	expect(partial).toBeDefined();
	const path = partial!.split("partial log: ").at(-1)!;
	const judgeRoot = dirname(dirname(judgeScript));
	const lookup = await sh(["python3", store, "require-pass", "--repo", f.repo, "--tree", f.tree, "--role", "main",
		"--judge-root", judgeRoot, "--suite-root", f.repo, "--cache-dir", f.cache], f.repo, f.env);
	expect({ rc: lookup.rc, out: text(lookup.stdout).trim() }).toEqual({ rc: 1, out: "MISS" });
	const log = readFileSync(path, "utf8");
	const marker = "FULL-SUITE: REMOTE: VALIDATED_PARTIAL_RED ";
	const rows = log.split("\n").filter(line => line.startsWith(marker));
	if (process.env.SHARDPHASE_MODULE) {
		expect(rows).toHaveLength(0);
		expect(log).not.toContain("beta named failure 81");
		throw new Error("SHARDREDKEEP1_PARENT_TRUNCATED_TERMINAL_RED");
	}
	expect(log).toContain("beta named failure 81");
	expect(rows).toHaveLength(1);
	const receipt = JSON.parse(rows[0]!.slice(marker.length));
	const terminal = JSON.parse(readFileSync(join(f.dir, "hosts", WORKER_2, "terminal.json"), "utf8"));
	expect(receipt).toMatchObject({ commit: f.commit, tree: f.tree, role: "main", worker: WORKER_2, log_sha256: terminal.log_sha256 });
	expect(receipt.failed).toMatchObject([{ path: "tests/cli/beta.test.ts", rc: 1, test_failures: 81 }]);
}, CASE_MS);

// plant-parent supplies only the alternate coordinator. The actual verdict shell, CI pins, helpers,
// judge identity and worker commands keep the same layout and code in both arms.
function phaseJudge(f: Fixture): string {
	const plant = process.env.SHARDPHASE_MODULE;
	if (!plant) return verdict;
	const root = join(f.dir, "judge");
	mkdirSync(root);
	const scripts = join(repoRoot, "scripts");
	mkdirSync(join(root, "scripts"));
	for (const name of readdirSync(scripts)) {
		const source = join(scripts, name);
		if (name !== "full-suite-remote.py" && source !== plant) copyTreeSync(source, join(root, "scripts", name));
	}
	copyTreeSync(plant, join(root, "scripts", "full-suite-remote.py"));
	for (const path of [".bun-version", ".github", "src", "tests"]) symlinkSync(join(repoRoot, path), join(root, path));
	return join(root, "scripts", "full-suite-verdict.sh");
}

interface PhaseReceipt {
	version: number;
	phase: string;
	run_id: string;
	tree: string;
	commit: string;
	role: string;
	checks: string;
	plan_sha256: string;
	worker: string | null;
	started_ms: number;
	finished_ms: number;
	elapsed_ms: number;
	rc?: number;
}
const PHASE_PREFIX = "FULL-SUITE: REMOTE: SHARDPHASE1 ";
const WORKER_1 = "omp-suite@worker-1";
const WORKER_2 = "omp-suite@worker-2";

function phaseReceipts(f: Fixture, output: string): PhaseReceipt[] {
	const receipts = output.split("\n").filter(line => line.startsWith(PHASE_PREFIX))
		.map(line => JSON.parse(line.slice(PHASE_PREFIX.length)) as PhaseReceipt);
	expect(receipts.length, "SHARDPHASE1 exact transport evidence receipt").toBeGreaterThan(0);
	const plan = readFileSync(join(f.dir, "hosts", WORKER_1, "plan.json"));
	const planDoc = JSON.parse(text(plan));
	const planSha = createHash("sha256").update(plan).digest("hex");
	const shipping = output.split("\n").find(line => line.includes("archive bytes for") && line.includes(f.commit));
	expect(shipping).toBeDefined();
	const runId = shipping!.slice(shipping!.lastIndexOf("(") + 1, -1);
	for (const row of receipts) {
		expect(row).toMatchObject({ version: 1, tree: f.tree, commit: f.commit, role: "main",
			plan_sha256: planSha, run_id: runId, checks: planDoc.checks });
		expect(Number.isSafeInteger(row.started_ms) && row.started_ms >= 0).toBe(true);
		expect(Number.isSafeInteger(row.finished_ms) && row.finished_ms >= row.started_ms).toBe(true);
		expect(row.elapsed_ms).toBe(row.finished_ms - row.started_ms);
	}
	return receipts;
}

test("SHARDPHASE1 exact transport evidence receipt preserves the composed PASS", async () => {
	const f = await fixture("phase-pass");
	const run = await judge(f, { FIXTURE_CAPTURE: f.cache, FIXTURE_LOCK_WAIT: "0.124688" }, phaseJudge(f));
	expect(run.rc, run.out).toBe(0);
	expect(run.out).toContain("FULL-SUITE: VERDICT PASS");
	expect(await requirePass(f)).toEqual({ rc: 0, out: "PASS" });
	const logPath = (await recordPath(f)).replace(/\.json$/, ".log");
	const receipts = phaseReceipts(f, readFileSync(logPath, "utf8"));
	const parts = readFileSync(join(f.dir, "hosts", WORKER_1, "upload-parts.bytes"), "utf8");
	const [archive, git, judgeTar] = parts.trim().split(/\s+/).map(Number);
	const expected = await sh(["git", "archive", "--format=tar", f.commit], f.repo, f.env);
	expect(expected.rc, text(expected.stderr)).toBe(0);
	const expectedDigest = createHash("sha256").update(expected.stdout).digest("hex");
	const packaging = receipts.filter(row => row.worker === null);
	expect(packaging).toHaveLength(1);
	expect(packaging[0]).toMatchObject({ phase: "archive_pack", status: "OK",
		archive_bytes: archive, git_bytes: git, judge_bytes: judgeTar });
	for (const worker of [WORKER_1, WORKER_2]) {
		const host = join(f.dir, "hosts", worker);
		const uploadBytes = statSync(join(host, "upload.tar")).size;
		const compressed = await sh(["tar", "-xOf", join(host, "upload.tar"), "cand.tar.gz"], f.repo, f.env);
		expect(compressed.rc, text(compressed.stderr)).toBe(0);
		expect(compressed.stdout.byteLength).toBeLessThan(expected.stdout.byteLength);
		expect(createHash("sha256").update(gunzipSync(compressed.stdout)).digest("hex")).toBe(expectedDigest);
		const fetchBytes = statSync(join(host, "fetch.tar")).size;
		const terminal = JSON.parse(readFileSync(join(host, "terminal.json"), "utf8"));
		const rows = receipts.filter(row => row.worker === worker);
		expect(rows).toMatchObject([
			{ phase: "payload_pack", status: "OK", payload_bytes: uploadBytes },
			{ phase: "upload", status: "OK", payload_bytes: uploadBytes, rc: 0, timed_out: false },
			{ phase: "execute", status: "OK", rc: 0, timed_out: false,
				worker_lock_wait_us: worker === WORKER_1 ? 124688 : 9 },
			{ phase: "fetch", status: "OK", stdout_bytes: fetchBytes, rc: 0, timed_out: false, truncated: false },
			{ phase: "validate", status: "OK", worker_wall_ms: terminal.wall_ms, log_sha256: terminal.log_sha256 },
		]);
		expect(rows.every((row, i) => i === 0 || row.started_ms >= rows[i - 1]!.finished_ms)).toBe(true);
	}
}, CASE_MS);

test("SHARDPHASE1: reset before terminal keeps evidence incomplete and preserves a sibling RED", async () => {
	const f = await fixture("phase-no-terminal", true);
	const run = await judge(f, { FIXTURE_CAPTURE: f.cache, FIXTURE_LOCK_WAIT: "0.124688", FIXTURE_DROP: WORKER_1 }, phaseJudge(f));
	expect(run.rc, run.out).toBe(1);
	expect(run.out).toContain(`INCOMPLETE shard ${WORKER_1}`);
	expect(run.out).toContain(`shard ${WORKER_2}: failing rows follow`);
	expect(run.out).toContain("beta planted failure");
	expect(existsSync(await recordPath(f))).toBe(false);
	expect((await requirePass(f)).out).toBe("MISS");
	const resetHost = join(f.dir, "hosts", WORKER_1);
	expect(existsSync(join(resetHost, "terminal.json"))).toBe(false);
	expect(existsSync(join(resetHost, "child-runs"))).toBe(false);
	const receipts = phaseReceipts(f, run.out);
	expect(receipts.find(row => row.worker === WORKER_1 && row.phase === "execute")).not.toHaveProperty("worker_lock_wait_us");
	expect(receipts.filter(row => row.worker === WORKER_1)).toMatchObject([
		{ phase: "payload_pack", status: "OK" },
		{ phase: "upload", status: "OK" },
		{ phase: "execute", status: "START_UNKNOWN", rc: 255, timed_out: false },
		{ phase: "fetch", status: "ERROR" },
	]);
	expect(readdirSync(join(resetHost, "work")).filter(path => path.startsWith("run-"))).toHaveLength(1);
	expect(receipts.filter(row => row.worker === WORKER_2 && row.phase === "validate")).toMatchObject([
		{ status: "OK", log_sha256: JSON.parse(readFileSync(join(f.dir, "hosts", WORKER_2, "terminal.json"), "utf8")).log_sha256 },
	]);
}, CASE_MS);

test("SHARDSAMERECOVER1: recover the named RED after its real child lost the execute reply", async () => {
	const f = await fixture("phase-terminal-reply-lost", true);
	const run = await judge(f, { FIXTURE_CAPTURE: f.cache, FIXTURE_LOCK_WAIT: "0.124688",
		FIXTURE_DROP_AFTER: WORKER_2, FIXTURE_NO_CLEANUP: WORKER_2 }, phaseJudge(f));
	const resetHost = join(f.dir, "hosts", WORKER_2);
	expect(readFileSync(join(resetHost, "child-runs"), "utf8")).toBe("terminal\n");
	const terminal = JSON.parse(readFileSync(join(resetHost, "terminal.json"), "utf8"));
	expect(terminal.files).toContainEqual(expect.objectContaining({ path: "tests/cli/beta.test.ts", rc: 1 }));
	const path = await recordPath(f);
	expect(run.rc, run.out).toBe(1);
	if (process.env.SHARDPHASE_MODULE) {
		expect(run.out).toContain(`INCOMPLETE shard ${WORKER_2}`);
		expect(run.out).not.toContain("FULL-SUITE: VERDICT FAIL");
		expect(existsSync(path)).toBe(false);
		expect(phaseReceipts(f, run.out).find(row => row.worker === WORKER_2 && row.phase === "fetch")).toBeUndefined();
		throw new Error("SHARDSAMERECOVER1_PARENT_LOST_TERMINAL_RED");
	}
	const log = readFileSync(path.slice(0, -".json".length) + ".log", "utf8");
	const recovery = phaseReceipts(f, log).filter(row => row.worker === WORKER_2);
	expect(recovery.find(row => row.phase === "execute")).not.toHaveProperty("worker_lock_wait_us");
	expect(recovery.filter(row => row.phase === "fetch")).toHaveLength(1);
	expect(log).toContain("cleanup incomplete (rc=255); validated evidence retained");
	expect(readdirSync(join(resetHost, "work")).filter(name => name.startsWith("run-"))).toHaveLength(1);
	expect(run.out).toContain("FULL-SUITE: VERDICT FAIL");
	expect(run.out).toContain("beta planted failure");
	expect(run.out).not.toContain(`INCOMPLETE shard ${WORKER_2}`);
	expect(recovery.slice(-3)).toMatchObject([
		{ phase: "execute", status: "START_UNKNOWN", rc: 255, timed_out: false },
		{ phase: "fetch", status: "OK" },
		{ phase: "validate", status: "OK", log_sha256: terminal.log_sha256 },
	]);
	const record = JSON.parse(readFileSync(path, "utf8"));
	expect(record.verdict).toBe("FAIL");
	expect(record.evidence.files.map((row: { path: string }) => row.path).sort()).toEqual(
		["tests/cli/alpha.test.ts", "tests/cli/beta.test.ts", "tests/cli/gamma.test.sh",
		 "tests/cli/service.test.ts", "tests/scripts/delta_test.py"]);
	expect(record.evidence.files).toContainEqual(expect.objectContaining({ path: "tests/cli/beta.test.ts", worker: WORKER_2, rc: 1 }));
	expect(await requirePass(f)).toEqual({ rc: 1, out: "FAIL" });
}, CASE_MS);

test("SHARDREDKEEP1: a refused checkpoint write cannot downgrade a complete validated FAIL", async () => {
	const f = await fixture("checkpoint-write-refused", true);
	const run = await judge(f, { FIXTURE_CAPTURE: f.cache, FIXTURE_DENY_RED_CHECKPOINT: WORKER_2 });
	expect(run.rc, run.out).toBe(1);
	expect(run.out).toContain("FULL-SUITE: VERDICT FAIL");
	const path = (await recordPath(f)).slice(0, -".json".length);
	expect(readFileSync(path + ".log", "utf8")).toContain("partial RED checkpoint failed (FileExistsError); original worker evidence retained");
	expect(readdirSync(join(f.dir, "hosts", WORKER_2, "work")).filter(name => name.startsWith("run-"))).toHaveLength(1);
	expect(await requirePass(f)).toEqual({ rc: 1, out: "FAIL" });
}, CASE_MS);

test("SHARDPHASE1: corrupt fetched bytes are observed but never earn validated timings", async () => {
	const f = await fixture("phase-bad-fetch");
	const run = await judge(f, { FIXTURE_CAPTURE: f.cache, FIXTURE_LOCK_WAIT: "0.12468", FIXTURE_BAD_FETCH: WORKER_1 }, phaseJudge(f));
	expect(run.rc, run.out).toBe(1);
	expect(run.out).toContain(`INCOMPLETE shard ${WORKER_1}`);
	expect((await requirePass(f)).out).toBe("MISS");
	const rows = phaseReceipts(f, run.out).filter(row => row.worker === WORKER_1);
	expect(rows.find(row => row.phase === "execute")).not.toHaveProperty("worker_lock_wait_us");
	expect(rows.slice(-2)).toMatchObject([
		{ phase: "fetch", status: "OK", stdout_bytes: "not a tar file".length },
		{ phase: "validate", status: "ERROR" },
	]);
	expect(rows.at(-1)).not.toHaveProperty("worker_wall_ms");
	expect(rows.at(-1)).not.toHaveProperty("log_sha256");
}, CASE_MS);

test("SHARDSAMERECOVER1: a malformed recovered terminal cannot swallow a sibling's genuine RED", async () => {
	const f = await fixture("phase-malformed-recovery", true);
	const run = await judge(f, { FIXTURE_CAPTURE: f.cache, FIXTURE_DROP_AFTER: WORKER_1, FIXTURE_BAD_STATUS: WORKER_1 });
	expect(run.rc, run.out).toBe(1);
	expect(run.out).toContain(`INCOMPLETE shard ${WORKER_1}: shard script status is malformed`);
	expect(run.out).toContain(`shard ${WORKER_2}: failing rows follow`);
	expect(run.out).toContain("beta planted failure");
	expect(await requirePass(f)).toEqual({ rc: 1, out: "MISS" });
}, CASE_MS);

test("SHARDWIREZIP1: a damaged compressed candidate never starts the worker judge", async () => {
	const f = await fixture("phase-bad-gzip");
	const run = await judge(f, { FIXTURE_CAPTURE: f.cache, FIXTURE_BAD_GZIP: WORKER_1 });
	const host = join(f.dir, "hosts", WORKER_1);
	expect(readFileSync(join(host, "corrupted-member"), "utf8")).toBe("cand.tar.gz\n");
	expect(run.rc, run.out).toBe(1);
	expect(run.out).toContain(`INCOMPLETE shard ${WORKER_1}`);
	expect(run.out).toMatch(/not in gzip format|Unrecognized archive format|decompression failed/i);
	expect(existsSync(join(host, "entered-flock"))).toBe(false);
	expect(existsSync(join(f.dir, "hosts", WORKER_2, "entered-flock"))).toBe(true);
	expect(existsSync(join(host, "fetch.tar"))).toBe(false);
	expect((await requirePass(f)).out).toBe("MISS");
	const failed = phaseReceipts(f, run.out).filter(row => row.worker === WORKER_1);
	expect(failed).toMatchObject([
		{ phase: "payload_pack", status: "OK" },
		{ phase: "upload", status: "OK", rc: 0, timed_out: false },
		{ phase: "execute", status: "START_UNKNOWN", timed_out: false },
	]);
	expect(failed).toHaveLength(3);
	expect(failed[2]?.rc).toBeGreaterThan(0);
}, CASE_MS);

// Planted negatives on the reader: each edits one copy of the passing record; the log and filename stay.
interface Row { path: string; origin?: string; worker?: string; judge: Record<string, unknown> }
interface Composed { evidence: { files: Row[]; remote: { shards: { worker: string; files: string[] }[]; local_required: string[] } } }
async function mutated(name: string, edit: (record: Composed) => void) {
	const f = passing;
	if (f === undefined) throw new Error("the passing case did not run");
	const cache = join(f.dir, `cache-${name}`);
	copyTreeSync(f.cache, cache);
	const path = (await recordPath(f)).replace(f.cache, cache);
	const record: Composed = JSON.parse(readFileSync(path, "utf8"));
	edit(record);
	writeFileSync(path, JSON.stringify(record, null, 2));
	return requirePass(f, cache);
}

test("reader control: an unedited copy of the composed record is PASS", async () => {
	expect(await mutated("control", () => {})).toEqual({ rc: 0, out: "PASS" });
}, CASE_MS);

test("reader refuses a record judged wholly on workers (no local-required subset)", async () => {
	const result = await mutated("linux-only", record => {
		const shard = record.evidence.remote.shards[0];
		for (const row of record.evidence.files) {
			if (row.origin === "remote") continue;
			Object.assign(row, { origin: "remote", worker: shard.worker });
			shard.files.push(row.path);
		}
	});
	expect(result).toEqual({ rc: 1, out: "MISS" });
}, CASE_MS);

test("reader refuses a shard whose rows mix producers", async () => {
	const result = await mutated("mixed-producer", record => {
		const row = record.evidence.files.find(item => item.origin === "remote");
		if (row === undefined) throw new Error("the composed record has no worker row");
		row.judge = { ...row.judge, python: "0.0.0" };
	});
	expect(result).toEqual({ rc: 1, out: "MISS" });
}, CASE_MS);

test("reader refuses a record whose local-required set was dropped", async () => {
	expect(await mutated("no-local-required", record => { record.evidence.remote.local_required = []; }))
		.toEqual({ rc: 1, out: "MISS" });
}, CASE_MS);

test("fallback: an unreachable worker runs the complete suite on this host and says so", async () => {
	const f = await fixture("fallback-bogus");
	const run = await judge(f, { FULL_SUITE_REMOTE_WORKERS: "omp-suite@bogus.invalid" });
	expect(run.rc, run.out).toBe(0);
	expect(run.out).toContain("FULL-SUITE: REMOTE: worker omp-suite@bogus.invalid: not used: unreachable");
	expect(run.out).toContain("running the complete suite on this host");
	expect(run.out).toContain("FULL-SUITE: VERDICT PASS");
	const record = JSON.parse(readFileSync(await recordPath(f), "utf8"));
	expect(record.evidence.remote).toBeUndefined();
	expect(record.evidence.files).toHaveLength(5);
	expect(await requirePass(f)).toEqual({ rc: 0, out: "PASS" });
}, CASE_MS);

test("fallback: with no adapter configured (no rch, no worker list) the run is today's local run", async () => {
	const f = await fixture("fallback-absent");
	const home = join(f.dir, "home");
	mkdirSync(home);
	// A stock Linux runner has bun only under the real HOME; carry it the way a host does
	// (CI run 42570554579: "bun is not on PATH" here). Nothing else, so still no rch.
	mkdirSync(join(home, ".bun", "bin"), { recursive: true });
	symlinkSync(process.execPath, join(home, ".bun", "bin", "bun"));
	// The pinned PATH holds no rch under this HOME; nothing names a worker.
	const run = await judge(f, { FULL_SUITE_REMOTE_WORKERS: undefined, HOME: home });
	expect(run.rc, run.out).toBe(0);
	// A suite worker carries the rch client on its pinned PATH but no worker config of its own.
	expect(run.out).toMatch(/FULL-SUITE: REMOTE: off \((no rch on PATH and FULL_SUITE_REMOTE_WORKERS is unset|rch lists no enabled Linux worker|rch workers list failed[^)]*\))/);
	expect(run.out).not.toContain("shards started");
	expect(run.out).toContain("FULL-SUITE: VERDICT PASS");
}, CASE_MS);

test("fallback: the adapter is opt-in; FULL_SUITE_REMOTE unset or 0 runs locally even with workers named", async () => {
	for (const value of [undefined, "0"]) {
		const f = await fixture(`fallback-off-${value ?? "unset"}`); // a fresh cache: a second run would reuse the first PASS
		const run = await judge(f, { FULL_SUITE_REMOTE: value });
		expect(run.rc, run.out).toBe(0);
		expect(run.out).toContain(`FULL-SUITE: REMOTE: off (FULL_SUITE_REMOTE=${value ?? "unset"}; set 1 to use workers)`);
		expect(run.out).not.toContain("shards started");
		expect(run.out).toContain("FULL-SUITE: VERDICT PASS");
	}
}, CASE_MS);

test("SUITELOAD1: the default remote pool width leaves one core free and FULL_SUITE_REMOTE_JOBS still overrides", async () => {
	// No worker is contacted: the probe's transport is stubbed to a canned READY answer.
	const driver = [
		"import importlib.util, json, os, sys",
		"spec = importlib.util.spec_from_file_location('full_suite_remote', sys.argv[1])",
		"mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)",
		"for cpus, want in [(1, 1), (2, 1), (4, 3), (8, 4)]:",
		"    got = mod.default_pool_width(cpus)",
		"    assert got == want, (cpus, got, want)",
		"marker = 'SUITELOAD1-marker'",
		"class Canned:",
		"    timed_out = False; rc = 0; stderr = b''",
		"    def __init__(self, out): self.stdout = out",
		"def canned(cpus):",
		"    out = (json.dumps({'pins': marker}) + '\\n@@disk 99999999\\n@@mem 9999999\\n@@cpu %d\\n' % cpus).encode()",
		"    return lambda *a, **k: Canned(out)",
		"os.environ.pop('FULL_SUITE_REMOTE_JOBS', None)",
		"mod.remote = canned(4)",
		"assert mod.probe('omp-suite@worker-1', marker)[1] == 3",
		"os.environ['FULL_SUITE_REMOTE_JOBS'] = '6'",
		"mod.remote = canned(4)",
		"assert mod.probe('omp-suite@worker-1', marker)[1] == 6",
		"print('ok')",
	].join("\n");
	const r = await sh(["python3", "-c", driver, remote], repoRoot, cleanEnv());
	expect(r.rc, `${text(r.stdout)}\n${text(r.stderr)}`).toBe(0);
	expect(text(r.stdout).trim().split("\n").at(-1)).toBe("ok");
}, CASE_MS);

test("worker probe admits only the exact CI pins and their terminal worker_tools=2 variant", async () => {
	const env = { ...cleanEnv(), PYTHONDONTWRITEBYTECODE: "1" };
	const pins = await sh(["python3", remote, "pins", "--marker"], repoRoot, env);
	expect(pins.rc, text(pins.stderr)).toBe(0);
	const driver = [
		"import importlib.util, json, sys",
		"from types import SimpleNamespace",
		"spec = importlib.util.spec_from_file_location('full_suite_remote', sys.argv[1])",
		"mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)",
		"marker = sys.argv[2]",
		"suffix = ',worker_tools=2'",
		"first, rest = marker.split(',', 1)",
		"fields = marker.split(',')",
		"bun_pin, = (field for field in fields if field.startswith('bun='))",
		"major, minor, patch = bun_pin.removeprefix('bun=').split('.')",
		"wrong_bun = ','.join(f'bun={major}.{minor}.{int(patch) + 1}' if field == bun_pin else field for field in fields)",
		"cases = (",
		"    ('legacy', marker, True),",
		"    ('worker_tools v2', marker + suffix, True),",
		"    ('wrong Bun', wrong_bun + suffix, False),",
		"    ('unknown extra key', marker + ',unknown=1' + suffix, False),",
		"    ('duplicate worker_tools', marker + suffix + suffix, False),",
		"    ('worker_tools v3', marker + ',worker_tools=3', False),",
		"    ('non-terminal worker_tools', first + suffix + ',' + rest, False),",
		"    ('missing required key', rest + suffix, False),",
		")",
		"target = 'omp-suite@worker-1'",
		"for label, record, admit in cases:",
		"    stdout = (json.dumps({'pins': record}) + '\\n@@disk 99999999\\n@@mem 9999999\\n@@cpu 4\\n').encode()",
		"    mod.remote = lambda *a, **k: SimpleNamespace(rc=0, timed_out=False, stdout=stdout)",
		"    worker, width, reason = mod.probe(target, marker)",
		"    assert worker == target, (label, worker)",
		"    if admit:",
		"        assert (width, reason) == (3, ''), (label, width, reason)",
		"    else:",
		"        assert width == 0 and reason.startswith(\"not set up for this tree's CI pins\"), (label, width, reason)",
	].join("\n");
	const r = await sh(["python3", "-c", driver, remote, text(pins.stdout).trim()], repoRoot, env);
	expect(r.rc, text(r.stderr)).toBe(0);
}, CASE_MS);

describe("FIRSTFAIL", () => {
	test("first completed failure on the Darwin-classified local route", localFailureBeforeDrain, fixtureDeadlineS(90) * 1_000);
	test.skipIf(process.platform !== "darwin")("preflight short circuit on Darwin", preflightShortCircuit, fixtureDeadlineS(90) * 1_000);
	test.skipIf(process.platform !== "linux")("first completed failure / partial is never qualification (remote route)", remoteFailureBeforeDrain, fixtureDeadlineS(300) * 1_000);
	test.skipIf(process.platform !== "darwin")("Darwin relay keeps the test name within its native pipe limit", atomicDarwinFailureNotice, fixtureDeadlineS(15) * 1_000);
});

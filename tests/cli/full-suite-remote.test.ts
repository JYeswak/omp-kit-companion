// SUITEREMOTE1 (ompkit-qsktr): the full suite's Linux share runs on remote workers and composes ONE
// verdict with the local-required (macOS-only) remainder judged here. The workers are fixture hosts
// behind a fixture ssh transport (no network): each runs the shipped judge in a private HOME, exactly
// the worker-side commands full-suite-remote.py sends, so the shard, transfer and validation paths are
// the real ones.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyTreeSync } from "./fixture-copy.ts";
import { chmodSync, existsSync, mkdirSync, readlinkSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, fixtureDiskObservation, runFixtureAsync } from "./fixture-process.ts";
import { atomicDarwinFailureNotice, localFailureBeforeDrain, preflightShortCircuit, remoteFailureBeforeDrain } from "./full-suite-first-failure-fixture.ts";
import "./full-suite-likely-first-fixture.ts";

const repoRoot = resolve(import.meta.dir, "../..");
const verdict = join(repoRoot, "scripts", "full-suite-verdict.sh");
const store = join(repoRoot, "scripts", "full-suite-verdict-store.py");
const remote = join(repoRoot, "scripts", "full-suite-remote.py");
const scratch = ownedTmp("suite-remote", { root: process.env.TMPDIR, bead: "ompkit-qsktr" });
afterAll(() => { if (!process.env.FIXTURE_KEEP) cleanupAllOwnedTmp(); });
const CASE_MS = fixtureDeadlineS(240) * 1_000;
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

// Fixture ssh runs the worker programs in separate HOMEs. Only the host-level READY path,
// capacity inputs and provisioned tool commands are stand-ins; the admission shell runs for real.
// A target containing "bogus" is unreachable; FIXTURE_DROP names a host whose shard connection drops.
// SHARDPHASE1 captures the real tar streams and puts reset/corruption at the transport boundary.
const SSH = String.raw`#!/bin/sh
while [ "$#" -gt 0 ]; do case "$1" in -o) shift 2 ;; *) break ;; esac; done
target=$1; command=$2
case "$target" in
	root@worker-1|root@worker-2)
		exec python3 -c '
import hashlib, json, os, pathlib, shlex, sys
host, command = sys.argv[1:]
argv = shlex.split(command)
arg = lambda name: argv[argv.index("--" + name) + 1]
case = os.environ["FIXTURE_STORAGE_CASE"]
op = arg("operation")
directory = pathlib.Path(os.environ["FIXTURE_HOSTS"])
payload = sys.stdin.buffer.read()
with (directory / "storage-wire.jsonl").open("a") as log:
    log.write(json.dumps({"operation": op, "target": host, "stdin_bytes": len(payload)}) + "\n")
if op == "offer" and not payload:
    result = {"actor": arg("actor"), "size": int(arg("size"))}
    if host == "root@worker-1" and case == "ambiguous":
        print(json.dumps({**result, "outcome": "HEADROOM_UNAVAILABLE", "actor": "foreign"}))
        sys.exit(2)
    if host == "root@worker-1":
        print(json.dumps({**result, "outcome": "HEADROOM_UNAVAILABLE"}))
        sys.exit(2)
    print(json.dumps({**result, "outcome": "READY", "nonce": "a" * 64}))
elif op == "receive-suite" and len(payload) == int(arg("size")) \
        and hashlib.sha256(payload).hexdigest() == arg("sha256"):
    # Deliberate boundary fault: receiving bytes is not publication to the suite UID.
    print(json.dumps({"outcome": "RECEIVED", "size": len(payload), "sha256": arg("sha256")}))
else:
    sys.exit(42)
' "$target" "$command" ;;
	*bogus*) echo "ssh: Could not resolve hostname $target" >&2; exit 255 ;;
esac
host="$FIXTURE_HOSTS/$target"
mkdir -p "$host/work"
worker() { HOME="$host" PATH="$FIXTURE_BIN:$PATH" /bin/sh -c "$command"; }
case "$command" in
	*@@disk*)
		case "$command" in
			*ROLE_RUNTIME*) worker; exit "$?" ;;
			*) # The immutable SHARDPHASE1 parent plant predates the runtime check.
				cat "$FIXTURE_HOSTS/legacy-READY.json"; echo; echo "@@disk 99999999"; echo "@@mem 9999999"; echo "@@cpu 2"; exit 0 ;;
		esac ;;
	*FENCED_PRESTART*)
		if [ -n "$FIXTURE_FALSE_FENCE" ]; then printf 'FENCED_PRESTART foreign deadbeef\n'; exit 0; fi
		[ "$target" != "$FIXTURE_DROP" ] || [ -n "$FIXTURE_PRESTART" ] || exit 255 ;;
	*--shard-files*)
		if [ -n "$FIXTURE_RETRY_TRACE" ]; then
			case "$command" in *-retry-*) attempt=replacement ;; *) attempt=original ;; esac
			printf '%s\n' "$attempt" >>"$host/execute-attempts" || exit "$?"
		fi
		if [ "$target" = "$FIXTURE_NPM_DRIFT_BEFORE_JUDGE" ]; then
			printf '11.0.0\n' >"$host/npm-version"
		fi
		if [ "$target" = "$FIXTURE_OMP_DRIFT_BEFORE_JUDGE" ]; then
			printf 'omp/99.1.9\n' >"$host/versions/omp"
		fi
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
		printf 'TARGET=%s\n' "$target" >"$host/debug-target"
		if [ -n "$FIXTURE_CAPTURE" ]; then
			find "$FIXTURE_CAPTURE" -name plan.json -exec cp {} "$host/plan.json" \;
			cat >"$host/upload.tar" && worker <"$host/upload.tar" || exit "$?"
			set -- "$host"/work/run-*/git.tar.gz
			suffix=.gz
			# The immutable SHARDPHASE1 parent plant still sends plain tar.
			if [ ! -f "$1" ]; then set -- "$host"/work/run-*/git.tar; suffix=; fi
			[ "$#" -eq 1 ] && [ -f "$1" ] || exit 42
			dir=$(dirname "$1")
			if [ "$target" = "$FIXTURE_OCCUPIED_GIT" ]; then
				mkdir "$dir/git" && printf '%s\n' keeper >"$dir/git/keeper" || exit "$?"
			fi
			cp "$dir/files.list" "$host/files.list" 2>/dev/null || true
			cp "$dir/../plan.json" "$host/plan.json" 2>/dev/null || true
			# SHARDWIREGIT1: the wire is the Git bundle and the judge closure; the candidate arrives as a digest.
			for name in git.tar judge.tar; do
				wc -c <"$dir/$name$suffix" || exit "$?"
			done >"$host/upload-parts.bytes" || exit "$?"
			cp "$dir/archive.sha256" "$host/archive.sha256" 2>/dev/null || true
 			if [ "$target" = "$FIXTURE_BAD_GZIP" ]; then
 				printf 'not gzip' >"$dir/git.tar.gz" || exit "$?"
 				printf 'git.tar.gz\n' >"$host/corrupted-member" || exit "$?"
 			fi
			# SHARDWIREGIT1: both bundles hold a real object store that git archive serves without
			# complaint, so only the explicit commit/tree proof can stop them. The foreign store is the
			# judged commit's parent alone: the requested object is absent and a bare archive would still work.
			# The wrong-tree store carries the requested commit too, but under another name while the wire
			# ref points at the parent — so the commit proof passes and only the wire-tree proof refuses.
			# The judged file set and pins are what the fixture wrote (the archive is built from them), so
			# each planted store is a depth-1 fetch of a real commit, not a synthetic one. The retar keeps
			# the production layout (a top-level .git dir): a flat tar of the git dir's contents would fail
			# while unpacking on the worker, before any proof runs, and the tests would pass for that wrong reason.
			if [ "$target" = "$FIXTURE_FOREIGN_COMMIT" ] || [ "$target" = "$FIXTURE_WRONG_TREE" ]; then
				commit=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["commit"])' "$host/plan.json") || exit "$?"
				head=$(cat "$host/parent.commit") || exit "$?"
				git -c init.defaultBranch=main init -q "$host/foreign" || exit "$?"
				git -C "$host/foreign" config user.name fixture || exit "$?"
				git -C "$host/foreign" config user.email fixture@example.invalid || exit "$?"
				repo=$(cat "$host/fixture.repo") || exit "$?"
				git -C "$host/foreign" fetch -q --depth 1 --no-write-fetch-head "$repo" "$head:refs/heads/wire" || exit "$?"
				if [ "$target" = "$FIXTURE_WRONG_TREE" ]; then
					# The judged commit itself is present too, and archives cleanly: only the tree proof refuses.
					git -C "$host/foreign" fetch -q --depth 1 --no-write-fetch-head "$repo" "$commit:refs/heads/judged" || exit "$?"
					git --git-dir "$host/foreign/.git" archive --format=tar -o /dev/null refs/heads/judged || exit "$?"
				fi
				git --git-dir "$host/foreign/.git" archive --format=tar -o /dev/null refs/heads/wire || exit "$?"
				rm -rf "$host/pkg" || exit "$?"
				mkdir -p "$host/pkg" || exit "$?"
				cp -R "$host/foreign/.git" "$host/pkg/.git" || exit "$?"
				tar -czf "$dir/git.tar.gz" -C "$host/pkg" .git || exit "$?"
				echo "verified $target $head" > "$host/store-archivable"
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

const HOST_PRIMITIVES: Record<string, string> = {
	df: "printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\nfixture 999999999 0 99999999 0%% /\\n'",
	awk: `for arg in "$@"; do
	if [ "$arg" = /proc/meminfo ]; then printf '9999999\\n'; exit 0; fi
done
exec /usr/bin/awk "$@"`,
	nproc: "printf '%s\\n' \"\${FIXTURE_CORES:-2}\"",
};

const ROLE_TOOL = String.raw`#!/bin/sh
tool=$(basename "$0")
# ROLEPROBESTATUS1: a planted hang, so a probe can consume the shared budget instead of answering.
if [ -f "$HOME/hang/$tool" ]; then exec sleep 30; fi
if [ "$tool" = bun ] && [ "$1" != --version ]; then exec "$(cat "$HOME/real-bun")" "$@"; fi
if [ "$tool" = npm ] && [ -f "$HOME/npm-version" ]; then exec cat "$HOME/npm-version"; fi
case "$tool" in
	docker) [ "$1" = image ] && [ "$2" = inspect ] && [ "$3" = "$(cat "$HOME/versions/docker")" ]; exit "$?" ;;
esac
exec cat "$HOME/versions/$tool"
`;

function executable(path: string, body: string) {
	writeFileSync(path, body, { mode: 0o755 });
}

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

function installFixtureRole(home: string, pins: Record<string, string>, ready: string) {
	const selected = join(home, ".local/share/omp-kit/test-role", "active");
	const role = join(home, "roles", pins.role_digest!);
	const active = join(role, "bin");
	const versions = join(home, "versions");
	const regex = join(home, "regex");
	for (const dir of [active, versions, regex]) mkdirSync(dir, { recursive: true });
	mkdirSync(dirname(selected), { recursive: true });
	symlinkSync(role, selected);
	writeFileSync(join(dirname(active), "READY.json"), JSON.stringify({ pins: ready }));
	writeFileSync(join(home, "real-bun"), process.execPath);
	const outputs = {
		node: `v${pins.node}`, npm: pins.npm, bun: pins.bun, omp: `omp/${pins.omp}`,
		tsc: `Version ${pins.ts}`, "typescript-language-server": pins.tsls, br: `br ${pins.br}`,
		"python3.11": `Python ${pins.python311}`, uv: `uv ${pins.uv} (fixture)`, rch: `rch ${pins.rch} (fixture)`,
		python: pins.regexploit, regexploit: "usage: regexploit", "regexploit-js": "usage: regexploit-js",
		docker: pins.shellcheck, bwrap: "bubblewrap fixture", gh: "gh fixture", tsserver: "",
	};
	for (const [name, output] of Object.entries(outputs)) {
		writeFileSync(join(versions, name), `${output}\n`);
		executable(join(name === "python" || name === "regexploit" ? regex : active, name), ROLE_TOOL);
	}
	symlinkSync(join(regex, "regexploit"), join(active, "regexploit"));
	return active;
}

async function studioRole(name: string) {
	const home = join(scratch.path, name);
	mkdirSync(home);
	const env = { ...cleanEnv(), HOME: home, PYTHONPATH: join(repoRoot, "scripts") };
	const module = process.env.SHARDPHASE_MODULE ?? remote;
	const marker = await sh(["python3", module, "pins", "--root", repoRoot, "--marker"], home, env);
	if (marker.rc !== 0) throw new Error(text(marker.stderr));
	const ready = text(marker.stdout).trim();
	const pins = Object.fromEntries(ready.split(",").map(field => field.split("=")));
	const bin = installFixtureRole(home, pins, `${ready},worker_tools=3`);
	return { home, bin, env,
		check: () => sh(["python3", module, "runtime", "--root", repoRoot, "--check-role"], home, env) };
}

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
	// The judged commit has a real parent: the planted bundles fetch both from this same repository, and a
	// depth-1 bundle of the judged commit alone carries neither.
	writeFileSync(join(repo, "tests/cli/history.test.ts"), pass("fixture history"));
	await git(repo, "add", "tests/cli/history.test.ts");
	await git(repo, "commit", "-q", "-m", "[test] SUITEREMOTE1 fixture history");
	await git(repo, "add", "tests", "scripts");
	await git(repo, "commit", "-q", "-m", "[test] SUITEREMOTE1 fixture");
	// SHARDWIREGIT1: the transport reads these from each worker home ($host/parent.commit,
	// $host/fixture.repo), so they live beside the stores that fetch from them — not in the
	// shared hosts dir, where the transport never looks.
	const parent = await git(repo, "rev-parse", "HEAD~1");
	writeFileSync(join(hosts, "..", "ssh"), SSH);
	chmodSync(join(hosts, "..", "ssh"), 0o755);
	writeFileSync(join(bin, "flock"), FLOCK);
	chmodSync(join(bin, "flock"), 0o755);
	for (const [name, body] of Object.entries(HOST_PRIMITIVES)) executable(join(bin, name), `#!/bin/sh\n${body}\n`);
	// SHARDREDKEEP1: an explicit SHARDPHASE_MODULE runs that immutable coordinator, so it reads exactly the
	// pins it prints. Ask it (with this tree's scripts beside it in PYTHONPATH, so its imports resolve)
	// through stock `pins --root <repoRoot> --marker`; every other case keeps this tree's own pins.
	const plant = process.env.SHARDPHASE_MODULE;
	const module = plant ? join(repoRoot, "scripts") : undefined;
	const marker = plant
		? await sh(["python3", plant, "pins", "--root", repoRoot, "--marker"], repoRoot, { ...cleanEnv(), PYTHONPATH: module! })
		: await sh(["python3", remote, "pins", "--marker"], repoRoot, cleanEnv());
	if (marker.rc !== 0) throw new Error(text(marker.stderr));
	const pins = Object.fromEntries(text(marker.stdout).trim().split(",").map((field) => field.split("=")));
	// The immutable plant predates role_digest in its pins record, but it still checks the selected role
	// directory by that digest. It is a property of this tree's role record, not of the coordinator.
	pins.role_digest ??= createHash("sha256").update(readFileSync(join(repoRoot, "scripts", "test-role.json"))).digest("hex");
	const ready = `${text(marker.stdout).trim()},worker_tools=3`;
	writeFileSync(join(hosts, "legacy-READY.json"), JSON.stringify({
		pins: text(marker.stdout).trim().split(",").filter((field) => !/^(npm|role_digest)=/.test(field)).join(","),
	}));
	for (const worker of ["omp-suite@worker-1", "omp-suite@worker-2"]) {
		const home = join(hosts, worker);
		mkdirSync(home, { recursive: true });
		writeFileSync(join(home, "parent.commit"), `${parent}\n`);
		writeFileSync(join(home, "fixture.repo"), `${repo}\n`);
		installFixtureRole(home, pins, ready);
	}
	const env = cleanEnv();
	Object.assign(env, fixtureDiskObservation(dir), {
		FULL_SUITE_REMOTE: "1", FULL_SUITE_REMOTE_WORKERS: "omp-suite@worker-1 omp-suite@worker-2",
		FULL_SUITE_REMOTE_SSH: join(dir, "ssh"), FIXTURE_HOSTS: hosts, FIXTURE_BIN: bin,
	});
	if (process.env.FIXTURE_KEEP) console.log("FIXTURE_KEEP_DIR=" + dir);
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
	expect(run.out).toContain("FULL-SUITE: REMOTE: 5 files on Linux workers; this host runs bun=1 shell=0 python=0 (local-required)");
	expect(run.out).toContain("FULL-SUITE: VERDICT PASS");
	const record = JSON.parse(readFileSync(await recordPath(f), "utf8"));
	const shards = record.evidence.remote.shards as { worker: string; files: string[] }[];
	expect(shards.map(shard => shard.worker).sort()).toEqual(["omp-suite@worker-1", "omp-suite@worker-2"]);
	expect(shards.flatMap(shard => shard.files).sort()).toEqual(
		["tests/cli/alpha.test.ts", "tests/cli/beta.test.ts", "tests/cli/gamma.test.sh", "tests/cli/history.test.ts",
		 "tests/scripts/delta_test.py"]);
	expect(record.evidence.remote.local_required).toEqual(["tests/cli/service.test.ts"]);
	const local = record.evidence.files.filter((row: { origin?: string }) => row.origin !== "remote");
	expect(local.map((row: { path: string }) => row.path)).toEqual(["tests/cli/service.test.ts"]);
	expect(await requirePass(f)).toEqual({ rc: 0, out: "PASS" });
	passing = f;
}, CASE_MS);

test("a planted failing test in a remote shard makes the composed verdict FAIL", async () => {
	const f = await fixture("planted-fail", true);
	const run = await judge(f, { FIXTURE_RETRY_TRACE: "1" });
	expect(executeAttempts(f, WORKER_1)).toEqual(["original"]);
	expect(executeAttempts(f, WORKER_2)).toEqual(["original"]);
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
	const remoteFiles = ["tests/cli/alpha.test.ts", "tests/cli/beta.test.ts", "tests/cli/gamma.test.sh", "tests/cli/history.test.ts",
		"tests/scripts/delta_test.py"];
	expect(timed.length).toBeGreaterThan(0);
	expect(timed.length).toBeLessThan(remoteFiles.length);
	for (const path of timed) expect(remoteFiles).toContain(path);
}, CASE_MS);

function executeAttempts(f: Fixture, worker: string): string[] {
	return readFileSync(join(f.dir, "hosts", worker, "execute-attempts"), "utf8").trim().split("\n").sort();
}

test("SHARDRETRY1: only a fenced prestart loss reassigns the same files to another worker", async () => {
	const f = await fixture("fenced-prestart-retry");
	const judgeScript = phaseJudge(f);
	const run = await judge(f, {
		FIXTURE_DROP: WORKER_2, FIXTURE_PRESTART: "1", FIXTURE_RETRY_TRACE: "1",
	}, judgeScript);
	expect(executeAttempts(f, WORKER_2)).toEqual(["original"]);
	if (process.env.SHARDPHASE_MODULE) {
		expect(run.rc, run.out).toBe(1);
		expect(run.out).toContain(`INCOMPLETE shard ${WORKER_2}`);
		expect(run.out).not.toContain("FULL-SUITE: VERDICT PASS");
		expect(executeAttempts(f, WORKER_1)).toEqual(["original"]);
		const lookup = await sh(["python3", store, "require-pass", "--repo", f.repo, "--tree", f.tree, "--role", "main",
			"--judge-root", dirname(dirname(judgeScript)), "--suite-root", f.repo, "--cache-dir", f.cache], f.repo, f.env);
		expect({ rc: lookup.rc, out: text(lookup.stdout).trim() }).toEqual({ rc: 1, out: "MISS" });
		throw new Error("SHARDRETRY1_PARENT_FENCED_PRESTART_MISS");
	}
	expect(executeAttempts(f, WORKER_1)).toEqual(["original", "replacement"]);
	expect(run.rc, run.out).toBe(0);
	expect(run.out).toContain("FULL-SUITE: VERDICT PASS");
	// The retry re-uploads the same payload, so 2 planned payloads cost 3 upload attempts. Merge echoes
	// the aggregate to judge output, so the count is visible on a PASS (coordinator chatter otherwise
	// lives in the progress file, relayed only on failure).
	expect(run.out).toContain("in 3 upload attempts");
	const record = JSON.parse(readFileSync(await recordPath(f), "utf8"));
	const rows = record.evidence.files as { path: string; worker?: string }[];
	expect(rows.map(row => row.path).sort()).toEqual(
		["tests/cli/alpha.test.ts", "tests/cli/beta.test.ts", "tests/cli/gamma.test.sh", "tests/cli/history.test.ts",
		 "tests/cli/service.test.ts", "tests/scripts/delta_test.py"]);
	expect(rows.filter(row => row.worker).map(row => row.worker)).toEqual(Array(5).fill(WORKER_1));
	expect(rows.find(row => row.path === "tests/cli/service.test.ts")?.worker).toBeUndefined();
	expect(await requirePass(f)).toEqual({ rc: 0, out: "PASS" });
}, CASE_MS);

test("SHARDRETRY1: losing the replacement leaves no PASS", async () => {
	const f = await fixture("fenced-replacement-loss");
	const run = await judge(f, {
		FIXTURE_DROP: WORKER_2, FIXTURE_PRESTART: "1", FIXTURE_DROP_RETRY: "1", FIXTURE_RETRY_TRACE: "1",
	});
	expect(run.rc, run.out).toBe(1);
	expect(run.out).toContain("retry exhausted");
	expect(run.out).toContain(`INCOMPLETE shard ${WORKER_2}`);
	expect(run.out).not.toContain("FULL-SUITE: VERDICT PASS");
	expect(executeAttempts(f, WORKER_1)).toEqual(["original", "replacement"]);
	expect(executeAttempts(f, WORKER_2)).toEqual(["original"]);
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
import io, json, os, pathlib, runpy, select, subprocess, sys, tarfile, time

mod = runpy.run_path(sys.argv[1])
home = pathlib.Path(sys.argv[2])
# FIXTUREBUDGET1: the fixture wait is fractional under load, so subprocess deadlines keep the float
# and only SHARD's existing whole-second wire field is rounded (it shells flock -w with that value).
budget = float(sys.argv[3])
wait = max(1, round(budget))
root = pathlib.Path(sys.argv[1]).resolve().parent.parent
pins = mod["ci_pins"](root)
ready_path = mod["READY_PATH"]
(home / "work").mkdir(parents=True)
env = dict(os.environ, HOME=str(home))

# ROLEARGS1: START now derives the fixed-env policy and its two role arguments ($7 pins, $8 READY
# path) and re-runs the exact role check before the judge. Give it a provisioned-shape role that
# answers every pinned tool, or the case aborts at the check instead of testing flock ordering.
role = home / "roles" / pins["role_digest"]
role_bin = role / "bin"
answers = home / "answers"
role_bin.mkdir(parents=True)
answers.mkdir()
(role / "READY.json").write_text(json.dumps({"pins": ",".join(f"{key}={pins[key]}" for key in sorted(pins)) + ",worker_tools=3"}))
active = home / ready_path
active.parent.parent.mkdir(parents=True)
active.parent.symlink_to(role)
for tool, answer in {
    "node": f"v{pins['node']}", "npm": pins["npm"], "bun": pins["bun"], "omp": f"omp/{pins['omp']}",
    "tsc": f"Version {pins['ts']}", "typescript-language-server": pins["tsls"], "br": f"br {pins['br']}",
    "python3.11": f"Python {pins['python311']}", "uv": f"uv {pins['uv']} (probe)",
    "rch": f"rch {pins['rch']} (probe)", "regexploit": "usage: regexploit", "regexploit-js": "usage",
    "tsserver": "", "git": "", "gh": "", "bwrap": "",
}.items():
    (answers / tool).write_text(answer + "\n")
(answers / "docker-pin").write_text(pins["shellcheck"])
shim = answers / "shim"
shim.write_text('#!/bin/sh\ntool=$(basename "$0")\n'
                'if [ "$tool" = docker ]; then [ "$1" = image ] && [ "$2" = inspect ] && [ "$3" = "$(cat "$HOME/answers/docker-pin")" ] && exit 0; exit 1; fi\n'
                'exec cat "$HOME/answers/$tool"\n')
shim.chmod(0o755)
# regexploit's console script resolves to the shim, so its sibling python must answer the metadata read.
(answers / "python").write_text(f'#!/bin/sh\necho {pins["regexploit"]}\n')
(answers / "python").chmod(0o755)
for tool in ("node", "npm", "bun", "omp", "tsc", "typescript-language-server", "br", "python3.11", "uv",
             "regexploit", "regexploit-js", "rch", "docker", "tsserver", "git", "gh", "bwrap"):
    (role_bin / tool).symlink_to(shim)

def archive(entries):
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz") as tf:
        for name, body in entries:
            member = tarfile.TarInfo(name)
            member.size = len(body)
            tf.addfile(member, io.BytesIO(body))
    return out.getvalue()

# The real START checks the shipped Git commit, tree and archive bytes before it runs the rendezvous child.
repo, staging = home / "fixture", home / "package"
repo.mkdir()
staging.mkdir()
(repo / "tracked").write_text("real source\n")
def git(*args):
    return subprocess.check_output(["git", "-C", str(repo), *args], env=env, timeout=budget).decode().strip()
git("init", "-q")
git("add", "tracked")
git("-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "real flock source")
commit, tree = git("rev-parse", "HEAD"), git("rev-parse", "HEAD^{tree}")
digest, _, git_bundle, _ = mod["package"](str(repo), commit, staging, (), time.monotonic() + budget)
worker = b'printf "entered\\n"; read x; printf "%s\\n" "$x" > "$HOME/exited"\n'
judge = archive([("scripts/full-suite-verdict.sh", worker),
                 ("scripts/fixed-env.sh", (root / "scripts" / "fixed-env.sh").read_bytes())])
payload = mod["upload_bytes"](mod["upload_members"](digest, git_bundle, judge, ["tracked"]))

def subject(seconds):
    return [commit, "main", "1", str(seconds), json.dumps(pins), ready_path, tree, digest]

def command(action, run, token):
    args = ["sh", "-c", mod[action], action, run, token]
    return args + (subject(wait) if action == "SHARD" else [])

def call(action, run, token, data=b""):
    return subprocess.run(command(action, run, token), env=env, input=data, capture_output=True, timeout=budget)

first, second = "run-0000000000000001", "run-0000000000000002"
key = "a" * 64
assert call("UPLOAD", first, key, payload).returncode == 0
assert call("FENCE", first, "b" * 64).returncode == 23
fenced = call("FENCE", first, key)
assert fenced.returncode == 0 and fenced.stdout == f"FENCED_PRESTART {first} {key}\n".encode(), fenced
assert call("SHARD", first, key).returncode == 23
assert call("UPLOAD", first, key, payload).returncode != 0
assert (home / "work" / first / "state").read_text() == "FENCED_PRESTART\n"
assert not (home / "exited").exists()

# A judge admitted at the coordinator does not get a fresh timeout by starting late.
late = "run-0000000000000003"
assert call("UPLOAD", late, key, payload).returncode == 0
past_budget = ["flock", "-w", str(wait), str(home / "work" / ".suite.lock"), "sh", "-c",
               mod["START"], "suite-attempt", late, key, *subject(0)]
expired = subprocess.run(past_budget, env=env, input=b"", capture_output=True, timeout=budget)
assert expired.returncode == 24 and not (home / "work" / late / "state").exists(), expired
assert call("FENCE", late, key).returncode == 0

assert call("UPLOAD", second, key, payload).returncode == 0
with subprocess.Popen(command("SHARD", second, key), env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as started:
    try:
        assert select.select([started.stdout], [], [], budget)[0], "judge never entered"
        assert started.stdout.readline() == b"entered\n"
        assert call("FENCE", second, key).returncode == 1, "fence did not find the inherited lock busy"
        assert (home / "work" / second / "state").read_text() == "STARTED\n"
    finally:
        started.communicate(b"drained\n", timeout=budget)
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
	deadline_s?: number;
	worker_deadline_s?: number;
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
 	// SHARDWIREGIT1: the wire carries the depth-1 Git bundle and the judge closure, not an archive, so the
 	// coordinator reports the bytes it actually sends.
 	const shipping = output.split("\n").find(line => line.includes("wire bytes for") && line.includes(f.commit));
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
	// SHARDWIREGIT1: the wire carries the depth-1 Git bundle and the judge closure; the candidate archive is
	// reproduced on the worker from the bundled commit and proven against the digest shipped beside it.
	const parts = readFileSync(join(f.dir, "hosts", WORKER_1, "upload-parts.bytes"), "utf8");
	const [git, judgeTar] = parts.trim().split(/\s+/).map(Number);
	const expected = await sh(["git", "archive", "--format=tar", f.commit], f.repo, f.env);
	expect(expected.rc, text(expected.stderr)).toBe(0);
	const expectedDigest = createHash("sha256").update(expected.stdout).digest("hex");
	const packaging = receipts.filter(row => row.worker === null);
	expect(packaging).toHaveLength(1);
	// WIREBYTES1: wire bytes are exactly what the shards upload, which is more than the two members.
	const uploadedBytes = [WORKER_1, WORKER_2]
		.reduce((sum, worker) => sum + statSync(join(f.dir, "hosts", worker, "upload.tar")).size, 0);
	expect(uploadedBytes).toBeGreaterThan(git + judgeTar);
	expect(packaging[0]).toMatchObject({ phase: "archive_pack", status: "OK",
		archive_bytes: expected.stdout.byteLength, archive_sha256: expectedDigest,
		wire_bytes: uploadedBytes, git_bytes: git, judge_bytes: judgeTar });
	for (const worker of [WORKER_1, WORKER_2]) {
		const host = join(f.dir, "hosts", worker);
		const uploadBytes = statSync(join(host, "upload.tar")).size;
		const digestMember = await sh(["tar", "-xOf", join(host, "upload.tar"), "archive.sha256"], f.repo, f.env);
		expect(digestMember.rc, text(digestMember.stderr)).toBe(0);
		expect(text(digestMember.stdout).trim()).toBe(expectedDigest);
		const bundle = await sh(["tar", "-xOf", join(host, "upload.tar"), "git.tar.gz"], f.repo, f.env);
		expect(bundle.rc, text(bundle.stderr)).toBe(0);
		expect(bundle.stdout.byteLength).toBe(git);
		expect(bundle.stdout.byteLength).toBeLessThan(expected.stdout.byteLength);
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

test("QUALIFICATIONDEADLINE: a 60s run leaves time to recover evidence", async () => {
	const f = await fixture("qualification-deadline-control");
	// The timeout is part of the runtime fingerprint; the producer and reader must agree.
	f.env.FULL_SUITE_TIMEOUT_SECS = "60";
	const run = await judge(f, { FIXTURE_CAPTURE: f.cache }, phaseJudge(f));
	expect(run.rc, run.out).toBe(0);
	expect(run.out).toContain(`FULL-SUITE: VERDICT PASS tree=${f.tree} role=main`);
	expect(await requirePass(f)).toEqual({ rc: 0, out: "PASS" });
	const path = await recordPath(f);
	expect(JSON.parse(readFileSync(path, "utf8")).verdict).toBe("PASS");
	const receipts = phaseReceipts(f, readFileSync(path.replace(/\.json$/, ".log"), "utf8"));
	for (const worker of [WORKER_1, WORKER_2]) {
		const execute = receipts.find(row => row.worker === worker && row.phase === "execute")!;
		const upload = receipts.find(row => row.worker === worker && row.phase === "upload")!;
		const fetch = receipts.find(row => row.worker === worker && row.phase === "fetch")!;
		expect(upload.started_ms + upload.deadline_s! * 1_000).toBeLessThan(30_000);
		expect(execute.started_ms + execute.deadline_s! * 1_000).toBeLessThan(30_000);
		expect(execute.worker_deadline_s).toBeGreaterThanOrEqual(10);
		expect(fetch.started_ms + fetch.deadline_s! * 1_000).toBeLessThan(60_000);
		expect(existsSync(join(f.dir, "hosts", worker, "fetch.tar"))).toBe(true);
	}
}, CASE_MS);

test("QUALIFICATIONDEADLINE: insufficient execution window refuses without uploading", async () => {
	const f = await fixture("qualification-deadline-refused");
	f.env.FULL_SUITE_TIMEOUT_SECS = "40";
	const run = await judge(f, { FIXTURE_CAPTURE: f.cache }, phaseJudge(f));
	expect(run.rc, run.out).toBe(1);
	expect(run.out).toContain("QUALIFICATION_DEADLINE: insufficient time before shard upload");
	expect(await requirePass(f)).toEqual({ rc: 1, out: "MISS" });
	for (const worker of [WORKER_1, WORKER_2]) {
		const host = join(f.dir, "hosts", worker);
		expect(existsSync(join(host, "upload.tar"))).toBe(false);
		expect(existsSync(join(host, "entered-flock"))).toBe(false);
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
		["tests/cli/alpha.test.ts", "tests/cli/beta.test.ts", "tests/cli/gamma.test.sh", "tests/cli/history.test.ts",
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

test("SHARDGITSTAGE1: an occupied Git destination is not changed or started", async () => {
	const f = await fixture("phase-occupied-git");
	const run = await judge(f, { FIXTURE_CAPTURE: f.cache, FIXTURE_OCCUPIED_GIT: WORKER_1 }, phaseJudge(f));
	const host = join(f.dir, "hosts", WORKER_1);
	const attempts = readdirSync(join(host, "work")).filter(name => name.startsWith("run-"));
	expect(attempts).toHaveLength(1);
	const attempt = join(host, "work", attempts[0]!);
	expect(readdirSync(join(attempt, "git"))).toEqual(["keeper"]);
	expect(readFileSync(join(attempt, "git", "keeper"), "utf8")).toBe("keeper\n");
	expect(existsSync(join(attempt, "state"))).toBe(false);
	expect(existsSync(join(host, "terminal.json"))).toBe(false);
	expect(existsSync(join(f.dir, "hosts", WORKER_2, "terminal.json"))).toBe(true);
	expect(run.rc, run.out).toBe(1);
	expect((await requirePass(f)).out).toBe("MISS");
}, CASE_MS);

test("SHARDWIREZIP1: a damaged compressed candidate never starts the worker judge", async () => {
	const f = await fixture("phase-bad-gzip");
	const run = await judge(f, { FIXTURE_CAPTURE: f.cache, FIXTURE_BAD_GZIP: WORKER_1 });
	const host = join(f.dir, "hosts", WORKER_1);
 	expect(readFileSync(join(host, "corrupted-member"), "utf8")).toBe("git.tar.gz\n");
	expect(run.rc, run.out).toBe(1);
	expect(run.out).toContain(`INCOMPLETE shard ${WORKER_1}`);
	expect(run.out).toMatch(/not in gzip format|Unrecognized archive format|decompression failed/i);
	// SHARDWIREZIP1: the real worker takes its flock before it decodes and writes STARTED only after a
	// successful decode, so "no flock" was never the property. The property is that the damaged shard
	// started nothing: no STARTED state, no judge output and no child evidence — while a healthy
	// sibling did all three.
	const attempts = readdirSync(join(host, "work")).filter(name => name.startsWith("run-"));
	expect(attempts).toHaveLength(1);
	expect(existsSync(join(host, "work", attempts[0]!, "state"))).toBe(false);
	expect(existsSync(join(host, "work", attempts[0]!, "out"))).toBe(false);
	expect(existsSync(join(host, "terminal.json"))).toBe(false);
	expect(existsSync(join(host, "child-runs"))).toBe(false);
	expect(existsSync(join(f.dir, "hosts", WORKER_2, "terminal.json"))).toBe(true);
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

test("SHARDWIREGIT1: a well-formed bundle that lacks the judged commit never starts the worker judge", async () => {
	const f = await fixture("phase-foreign-commit");
	const run = await judge(f, { FIXTURE_CAPTURE: f.cache, FIXTURE_FOREIGN_COMMIT: WORKER_1 });
	// The control that makes this proof meaningful: the transport shipped the judged commit's parent and
	// its own git archived that store cleanly (it writes this marker), so the store is not corrupt — the
	// refusal is the foreign request, never a broken bundle. Any of the worker's Git steps would reject
	// the absent commit; the commit-existence proof fires first, before STARTED.
	expect(existsSync(join(f.dir, "hosts", WORKER_1, "store-archivable"))).toBe(true);
	expect(run.rc, run.out).toBe(1);
	expect(run.out).toContain(`INCOMPLETE shard ${WORKER_1}`);
	// The bundle decodes, so the worker takes its flock; the commit proof fails before STARTED, so the
	// shard leaves no state, no judge output and no child evidence, and no PASS can be manufactured.
	const host = join(f.dir, "hosts", WORKER_1);
	const attempts = readdirSync(join(host, "work")).filter(name => name.startsWith("run-"));
	expect(attempts).toHaveLength(1);
	expect(existsSync(join(host, "work", attempts[0]!, "state"))).toBe(false);
	expect(existsSync(join(host, "work", attempts[0]!, "out"))).toBe(false);
	expect(existsSync(join(host, "terminal.json"))).toBe(false);
	expect(existsSync(join(host, "child-runs"))).toBe(false);
	expect(existsSync(join(f.dir, "hosts", WORKER_2, "terminal.json"))).toBe(true);
	expect((await requirePass(f)).out).toBe("MISS");
	const failed = phaseReceipts(f, run.out).filter(row => row.worker === WORKER_1);
	expect(failed).toMatchObject([
		{ phase: "payload_pack", status: "OK" },
		{ phase: "upload", status: "OK", rc: 0, timed_out: false },
		{ phase: "execute", status: "START_UNKNOWN", timed_out: false },
	]);
	expect(failed).toHaveLength(3);
	expect(failed[2]?.rc).toBe(23);
}, CASE_MS);

test("SHARDWIREGIT1: a judged commit stored under the wrong name is refused by the tree proof, not by Git", async () => {
	const f = await fixture("phase-wrong-tree");
	const run = await judge(f, { FIXTURE_CAPTURE: f.cache, FIXTURE_WRONG_TREE: WORKER_1 });
	// The judged commit is present and archivable under its own object id; the request names another, so
	// only the commit/tree proof refuses it.
	expect(existsSync(join(f.dir, "hosts", WORKER_1, "store-archivable"))).toBe(true);
	expect(run.rc, run.out).toBe(1);
	expect(run.out).toContain(`INCOMPLETE shard ${WORKER_1}`);
	const host = join(f.dir, "hosts", WORKER_1);
	const attempts = readdirSync(join(host, "work")).filter(name => name.startsWith("run-"));
	expect(attempts).toHaveLength(1);
	expect(existsSync(join(host, "work", attempts[0]!, "state"))).toBe(false);
	expect(existsSync(join(host, "work", attempts[0]!, "out"))).toBe(false);
	expect(existsSync(join(host, "terminal.json"))).toBe(false);
	expect(existsSync(join(host, "child-runs"))).toBe(false);
	expect(existsSync(join(f.dir, "hosts", WORKER_2, "terminal.json"))).toBe(true);
	expect((await requirePass(f)).out).toBe("MISS");
	const failed = phaseReceipts(f, run.out).filter(row => row.worker === WORKER_1);
	expect(failed).toMatchObject([
		{ phase: "payload_pack", status: "OK" },
		{ phase: "upload", status: "OK", rc: 0, timed_out: false },
		{ phase: "execute", status: "START_UNKNOWN", timed_out: false },
	]);
	expect(failed).toHaveLength(3);
	expect(failed[2]?.rc).toBe(23);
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
	expect(record.evidence.files).toHaveLength(6);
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

test("SUITELOAD1: the remote pool leaves one core free and FULL_SUITE_REMOTE_JOBS overrides it", async () => {
	const f = await fixture("pool-width");
	for (const [label, override, want] of [["default", undefined, 3], ["override", "6", 6]] as const) {
		const run = await planWorker(f, label, { FIXTURE_CORES: "4", FULL_SUITE_REMOTE_JOBS: override });
		expect(run.rc, run.out).toBe(0);
		expect(run.out).toContain(`admitted, ${want} slots`);
	}
}, CASE_MS);

test("WORKERSTORAGE1: an ambiguous prewrite refusal sends zero bytes; a typed refusal routes only once", async () => {
	const f = await fixture("storage-prewrite");
	const marker = join(f.env.FIXTURE_HOSTS, "storage-wire.jsonl");
	executable(join(f.env.FIXTURE_BIN, "rch"), "#!/bin/sh\nprintf '%s\\n' " +
		"'{" + '"data":{"workers":[{"id":"one","host":"worker-1","user":"root","tags":["linux"]},' +
		'{"id":"two","host":"worker-2","user":"root","tags":["linux"]}]}}' + "'\n");
	for (const probe of ["ambiguous", "reroute"] as const) {
		const env = { ...f.env, PATH: `${f.env.FIXTURE_BIN}:${f.env.PATH}`, FIXTURE_STORAGE_CASE: probe };
		const out = join(f.dir, probe);
		mkdirSync(out);
		const files = join(out, "files");
		const local = join(out, "local");
		writeFileSync(files, "tests/cli/alpha.test.ts\n");
		writeFileSync(local, "tests/cli/service.test.ts\n");
		const plan = await sh(["python3", remote, "plan", "--repo", f.repo, "--commit", f.commit, "--tree",
			f.tree, "--role", "main", "--checks", "fixture", "--files", files, "--local-required", local,
			"--cache-dir", f.cache, "--out", out, "--storage-pilot"], f.repo, env);
		expect(plan.rc, text(plan.stderr)).toBe(0);
		// Pick the same primary in both cases so the probe distinguishes receipt classification.
		const planPath = join(out, "plan.json");
		const doc = JSON.parse(readFileSync(planPath, "utf8"));
		expect(Object.keys(doc.admitted_workers).sort()).toEqual([WORKER_1, WORKER_2]);
		doc.shards[0].worker = WORKER_1;
		writeFileSync(planPath, JSON.stringify(doc));
		writeFileSync(marker, "");
		const run = await sh(["python3", remote, "run", "--out", out, "--deadline", "90"], f.repo, env);
		const output = text(run.stdout) + text(run.stderr);
		expect(run.rc, output).toBe(1);
		expect(existsSync(join(out, "rows.json"))).toBe(false);
		const calls = readFileSync(marker, "utf8").trim().split("\n").map(line => JSON.parse(line));
		expect(calls).toEqual([
			{ operation: "offer", target: "root@worker-1", stdin_bytes: 0 },
			...(probe === "ambiguous" ? [] : [
				{ operation: "offer", target: "root@worker-2", stdin_bytes: 0 },
				{ operation: "receive-suite", target: "root@worker-2", stdin_bytes: expect.any(Number) },
			]),
		]);
		if (probe === "reroute") expect(calls[2].stdin_bytes).toBeGreaterThan(0);
		expect(output).toContain(probe === "ambiguous" ? "worker storage offer missing or ambiguous; no payload offered"
			: "guarded worker upload did not return an exact completion receipt");
		for (const target of [WORKER_1, WORKER_2])
			expect(readdirSync(join(f.env.FIXTURE_HOSTS, target, "work")).filter(name => name.startsWith("run-"))).toEqual([]);
	}
}, CASE_MS);

async function planWorker(f: Fixture, label: string, extra: Record<string, string | undefined> = {}, requireFleet = false, coordinator = remote) {
	const out = join(f.dir, label);
	mkdirSync(out);
	writeFileSync(join(out, "files"), "tests/cli/alpha.test.ts\ntests/cli/service.test.ts\n");
	writeFileSync(join(out, "local"), "tests/cli/service.test.ts\n");
	const env: Record<string, string> = { ...f.env, FULL_SUITE_REMOTE_WORKERS: "omp-suite@worker-1" };
	for (const [key, value] of Object.entries(extra)) {
		if (value === undefined) delete env[key]; else Object.assign(env, { [key]: value });
	}
	const r = await sh(["python3", coordinator, "plan", "--repo", f.repo, "--commit", f.commit, "--tree", f.tree,
		"--role", "main", "--checks", "fixture", "--files", join(out, "files"), "--local-required",
		join(out, "local"), "--cache-dir", f.cache, "--out", out, ...(requireFleet ? ["--require-role-fleet"] : [])], f.repo, env);
	return { rc: r.rc, out: `${text(r.stdout)}\n${text(r.stderr)}`, plan: join(out, "plan.json") };
}

test("worker probe rejects exact-marker mismatch and npm-only runtime drift before payload admission", async () => {
	const f = await fixture("npm-admission");
	const home = join(f.env.FIXTURE_HOSTS, "omp-suite@worker-1");
	const ready = join(home, ".local/share/omp-kit/test-role/active/READY.json");
	const original = readFileSync(ready, "utf8");
	const { pins } = JSON.parse(original) as { pins: string };
	const control = await planWorker(f, "control");
	expect(control.rc, control.out).toBe(0);
	expect(existsSync(control.plan)).toBe(true);
	for (const [label, record] of [
		["legacy", pins.replace(/,worker_tools=3$/, ",worker_tools=2")],
		["duplicate", `${pins},worker_tools=3`],
		["non-terminal", `${pins.split(",").at(-1)},${pins.split(",").slice(0, -1).join(",")}`],
		["missing-required", pins.replace(/(^|,)npm=[^,]+/, "")],
		["wrong-bun", pins.replace(/bun=[^,]+/, "bun=99.1.9")],
	]) {
		writeFileSync(ready, JSON.stringify({ pins: record }));
		const refused = await planWorker(f, label);
		expect(refused.rc, refused.out).toBe(1);
		expect(refused.out).toContain("not set up for this tree's CI pins");
		expect(existsSync(refused.plan)).toBe(false);
	}
	writeFileSync(ready, original);
	writeFileSync(join(home, "npm-version"), "11.0.0\n");
	const drift = await planWorker(f, "drift");
	expect(drift.rc, drift.out).toBe(1);
	expect(drift.out).toContain("npm");
	expect(drift.out).toContain("11.0.0");
	expect(existsSync(drift.plan)).toBe(false);
	expect(readdirSync(join(home, "work"))).toEqual([]);
}, CASE_MS);

test("npm-only drift after admission refuses before the worker judge and earns no verdict", async () => {
	const f = await fixture("npm-prejudge");
	const target = "omp-suite@worker-1";
	const run = await judge(f, { FULL_SUITE_REMOTE_WORKERS: target, FIXTURE_NPM_DRIFT_BEFORE_JUDGE: target });
	expect(run.rc, run.out).not.toBe(0);
	expect(run.out).toContain("admitted");
	expect(run.out).toContain("NO_JUDGEMENT");
	expect(run.out).toContain("11.0.0");
	const work = join(f.env.FIXTURE_HOSTS, target, "work");
	const attempt = readdirSync(work).find((name) => name.startsWith("run-"));
	expect(attempt).toBeDefined();
	expect(existsSync(join(work, attempt!, "state"))).toBe(false);
	expect(existsSync(join(work, attempt!, "out", "result.json"))).toBe(false);
	expect(existsSync(await recordPath(f))).toBe(false);
}, CASE_MS);

test("ROLEPROBESTATUS1: every qualification failure keeps its own typed cause", async () => {
	const f = await fixture("roleprobe-status");
	const home = join(f.env.FIXTURE_HOSTS, "omp-suite@worker-1");
	const roleBin = join(home, ".local/share/omp-kit/test-role/active/bin");
	const versions = join(home, "versions");
	const hang = join(home, "hang");
	const nodeShim = join(roleBin, "node");
	const nodeShimBody = readFileSync(nodeShim);
	const nodeVersion = join(versions, "node");
	const nodeVersionBody = readFileSync(nodeVersion);
	const control = await planWorker(f, "roleprobe-control");
	expect(control.rc, control.out).toBe(0);
	expect(existsSync(control.plan)).toBe(true);

	// One plant per failure cause: each refuses before any payload and names its own reason, where the
	// old reading called all five `missing or unverified`.
	const plants = [
		{ label: "missing", reason: "MISSING",
			plant: () => rmSync(nodeShim),
			restore: () => writeFileSync(nodeShim, nodeShimBody, { mode: 0o755 }) },
		{ label: "malformed", reason: "MALFORMED_OUTPUT",
			plant: () => writeFileSync(nodeVersion, "not-a-version\n"),
			restore: () => writeFileSync(nodeVersion, nodeVersionBody) },
		{ label: "failed", reason: "PROBE_FAILED",
			plant: () => rmSync(nodeVersion),
			restore: () => writeFileSync(nodeVersion, nodeVersionBody) },
		{ label: "wrong-version", reason: "WRONG_VERSION",
			plant: () => writeFileSync(nodeVersion, "v99.0.0\n"),
			restore: () => writeFileSync(nodeVersion, nodeVersionBody) },
		{ label: "timeout", reason: "TIMEOUT",
			plant: () => { mkdirSync(hang, { recursive: true }); writeFileSync(join(hang, "node"), ""); },
			restore: () => rmSync(hang, { recursive: true, force: true }) },
	];
	for (const { label, reason, plant, restore } of plants) {
		plant();
		try {
			const refused = await planWorker(f, `roleprobe-${label}`);
			expect(refused.rc, refused.out).toBe(1);
			expect(refused.out).toContain(`node:`);
			expect(refused.out).toContain(`(${reason})`);
			expect(existsSync(refused.plan)).toBe(false);
			expect(readdirSync(join(home, "work"))).toEqual([]);
		} finally {
			restore();
		}
	}

	// BUDGET_EXHAUSTED is a later probe that never started, so it needs the inventory path: one hung
	// first probe consumes the shared thirty seconds and the next one is starved. The inventory payload
	// itself is unchanged — one key per tool, version string or null — and the causes ride on stderr.
	mkdirSync(hang, { recursive: true });
	writeFileSync(join(hang, "node"), "");
	try {
		const observe = await sh(["python3", remote, "runtime", "--json"], f.repo, { ...f.env, HOME: home });
		expect(observe.rc, text(observe.stderr)).toBe(0);
		const reasons = text(observe.stderr);
	expect(reasons).toContain("node: observed killed at the shared thirty-second deadline (TIMEOUT)");
	expect(reasons).toContain("npm: observed the shared thirty-second budget was gone before it could start (BUDGET_EXHAUSTED)");
		const inventory = JSON.parse(text(observe.stdout)) as Record<string, unknown>;
		expect(Object.keys(inventory).sort()).toEqual([
			"br", "bun", "node", "npm", "omp", "python311", "rch", "regexploit", "shellcheck", "typescript",
			"typescript-language-server", "uv",
		]);
		for (const value of Object.values(inventory)) expect(value === null || typeof value === "string").toBe(true);
	} finally {
		rmSync(hang, { recursive: true, force: true });
	}
}, CASE_MS);

test("ROLEOVERLAP1: OMP and Node can rendezvous within the unchanged role deadline", async () => {
	const f = await fixture("role-overlap");
	const home = join(f.env.FIXTURE_HOSTS, "omp-suite@worker-1");
	const bin = join(home, ".local/share/omp-kit/test-role/active/bin");
	const fifo = await sh(["mkfifo", join(home, "role-probe")], f.repo, f.env);
	expect(fifo.rc, text(fifo.stderr)).toBe(0);
	// The old serial loop blocks on Node before ever starting the OMP writer.
	executable(join(bin, "node"), `#!/bin/sh
IFS= read -r token <"$HOME/role-probe" && [ "$token" = omp ] || exit 1
printf '%s\\n' "$token" >"$HOME/role-probe-joined"
exec cat "$HOME/versions/node"
`);
	executable(join(bin, "omp"), `#!/bin/sh
printf 'omp\\n' >"$HOME/role-probe" || exit 1
exec cat "$HOME/versions/omp"
`);
	const result = await planWorker(f, "overlap-plan", {}, false, process.env.SHARDPHASE_MODULE ?? remote);
	expect(result.rc, result.out).toBe(0);
	expect(existsSync(result.plan)).toBe(true);
	expect(readFileSync(join(home, "role-probe-joined"), "utf8")).toBe("omp\n");
	expect(readdirSync(join(home, "work"))).toEqual([]);
}, CASE_MS);

test("ROLESTUDIO1: Studio checks Docker and language tools while Node is still starting", async () => {
	const { home, bin, env, check } = await studioRole("studio-role-overlap");
	const fifo = await sh(["mkfifo", join(home, "role-docker"), join(home, "role-node")], home, env);
	expect(fifo.rc, text(fifo.stderr)).toBe(0);
	// Node waits for npm, which waits for Docker. This completes only if the
	// coordinator starts the three lanes before joining their results.
	executable(join(bin, "node"), `#!/bin/sh
IFS= read -r token <"$HOME/role-node" && [ "$token" = npm ] || exit 1
exec cat "$HOME/versions/node"
`);
	executable(join(bin, "npm"), `#!/bin/sh
IFS= read -r token <"$HOME/role-docker" && [ "$token" = docker ] || exit 1
printf 'npm\\n' >"$HOME/role-node" || exit 1
exec cat "$HOME/versions/npm"
`);
	executable(join(bin, "docker"), `#!/bin/sh
[ "$1" = image ] && [ "$2" = inspect ] && [ "$3" = "$(cat "$HOME/versions/docker")" ] || exit 1
printf 'docker\\n' >"$HOME/role-docker"
`);
	const result = await check();
	expect(result.rc, text(result.stderr)).toBe(0);
	expect(existsSync(join(home, "work"))).toBe(false);
}, CASE_MS);

test("ROLESTUDIO1: Studio refuses wrong Node, missing image and hung Docker with the original typed order", async () => {
	const { home, check } = await studioRole("studio-role-refusals");
	const versions = join(home, "versions");
	const node = join(versions, "node");
	const pinnedNode = readFileSync(node);
	const docker = join(versions, "docker");
	const pinnedImage = readFileSync(docker);
	const refused = async (tool: string, reason: string) => {
		const result = await check();
		expect(result.rc, text(result.stderr)).toBe(25);
		expect(text(result.stderr).trim()).toMatch(new RegExp(`^${tool}:.*\\(${reason}\\)$`));
		expect(existsSync(join(home, "work"))).toBe(false);
	};
	writeFileSync(docker, "not-the-pinned-image\n");
	writeFileSync(node, "v0.0.0\n");
	await refused("node", "WRONG_VERSION");
	writeFileSync(node, pinnedNode);
	await refused("shellcheck", "PROBE_FAILED");
	writeFileSync(docker, pinnedImage);
	mkdirSync(join(home, "hang"));
	writeFileSync(join(home, "hang", "docker"), "");
	await refused("shellcheck", "TIMEOUT");
}, CASE_MS);

test("ROLEREGEX1: Studio starts JS help before the npm lane finishes", async () => {
	const { home, bin, env, check } = await studioRole("studio-regex-overlap");
	const fifo = await sh(["mkfifo", join(home, "regex-js-ready")], home, env);
	expect(fifo.rc, text(fifo.stderr)).toBe(0);
	// On the old coordinator npm exits through this bounded fallback before JS
	// starts, so the named JS child hangs and the actual regex probe times out.
	executable(join(bin, "npm"), `#!/bin/sh
exec python3 -I -B -c '
import os, select, sys
from pathlib import Path
home = Path.home()
fd = os.open(home / "regex-js-ready", os.O_RDONLY | os.O_NONBLOCK)
if select.select([fd], [], [], 3)[0] and os.read(fd, 8) == b"ready":
    (home / "regex-js-joined").touch()
os.close(fd)
(home / "npm-settled").touch()
sys.stdout.write((home / "versions" / "npm").read_text())
'
`);
	executable(join(home, "regex", "regexploit"), `#!/bin/sh
[ "$1" = --help ] || exit 1
printf 'help\\n' >"$HOME/regex-scanner-seen"
`);
	executable(join(bin, "regexploit-js"), `#!/bin/sh
[ "$1" = --help ] && [ -s "$HOME/regex-scanner-seen" ] || exit 1
printf '%s\\n' "$$" >"$HOME/regex-js-pid"
[ ! -e "$HOME/npm-settled" ] || exec sleep 30
printf ready >"$HOME/regex-js-ready"
`);
	executable(join(home, "regex", "python"), `#!/bin/sh
[ "$1" = -I ] && [ "$2" = -c ] && [ -s "$HOME/regex-js-pid" ] || exit 1
exec cat "$HOME/versions/python"
`);
	const result = await check();
	expect(result.rc, text(result.stderr)).toBe(0);
	expect(existsSync(join(home, "regex-js-joined"))).toBe(true);
	expect(existsSync(join(home, "work"))).toBe(false);
}, CASE_MS);

test("ROLEREGEX1: Studio refuses a hung JS child and invalid venv pins before worker work", async () => {
	await Promise.all((["TIMEOUT", "MALFORMED_OUTPUT", "WRONG_VERSION"] as const).map(async reason => {
		const { home, bin, env, check } = await studioRole(`studio-regex-${reason}`);
		const pidFile = join(home, "hung-js-pid");
		if (reason === "TIMEOUT") {
			executable(join(bin, "regexploit-js"), `#!/bin/sh
[ "$1" = --help ] || exit 1
printf '%s\\n' "$$" >"$HOME/hung-js-pid"
exec sleep 30
`);
		} else {
			writeFileSync(join(home, "versions", "python"), reason === "WRONG_VERSION" ? "99.0.0\n" : "garbage\n");
		}
		const result = await check();
		expect(result.rc, text(result.stderr)).toBe(25);
		expect(text(result.stderr).trim()).toMatch(new RegExp(`^regexploit:.*\\(${reason}\\)$`));
		expect(existsSync(join(home, "work"))).toBe(false);
		if (reason === "TIMEOUT") {
			const pid = readFileSync(pidFile, "utf8").trim();
			expect(pid).toMatch(/^[1-9]\d+$/);
			const process = await sh(["ps", "-o", "stat=", "-p", pid], home, env);
			expect(text(process.stdout).trim()).toMatch(/^(?:Z\S*)?$/);
		}
	}));
}, CASE_MS);

test("OMPROLE1: the same child OMP pin is checked before Studio and worker admission", async () => {
	const f = await fixture("omp-admission");
	const home = join(f.env.FIXTURE_HOSTS, "omp-suite@worker-1");
	const pin = JSON.parse(readFileSync(join(repoRoot, "scripts", "test-role.json"), "utf8")).tools.omp.version;
	const compat = JSON.parse(readFileSync(join(repoRoot, "scripts", "omp-compat.json"), "utf8"));
	expect(compat.certified).not.toBe(pin);
	const coordinator = () => sh(["python3", remote, "runtime", "--check-role"], f.repo, { ...f.env, HOME: home });
	const control = await coordinator();
	expect(control.rc, text(control.stderr)).toBe(0);
	const accepted = await planWorker(f, "omp-control");
	expect(accepted.rc, accepted.out).toBe(0);
	const ready = join(home, ".local/share/omp-kit/test-role/active/READY.json");
	const marker = readFileSync(ready, "utf8");
	writeFileSync(join(home, "versions", "omp"), `omp/${compat.certified}\n`);
	const local = await coordinator();
	expect(local.rc, text(local.stderr)).toBe(25);
	expect(text(local.stderr)).toContain(`omp: expected ${pin}, observed ${compat.certified}`);
	const refused = await planWorker(f, "omp-wrong-child");
	expect(refused.rc, refused.out).toBe(1);
	expect(refused.out).toContain(`expected ${pin}, observed ${compat.certified}`);
	expect(existsSync(refused.plan)).toBe(false);
	expect(readdirSync(join(home, "work"))).toEqual([]);
	expect(readFileSync(ready, "utf8")).toBe(marker);
}, CASE_MS);

test("OMPROLE1: qualification does not start with a partially updated worker role", async () => {
	const f = await fixture("role-fleet");
	const workers = { FULL_SUITE_REMOTE_WORKERS: f.env.FULL_SUITE_REMOTE_WORKERS };
	const first = await planWorker(f, "healthy-fleet", workers, true);
	expect(first.rc, first.out).toBe(0);
	expect(existsSync(first.plan)).toBe(true);
	const oldWorker = join(f.env.FIXTURE_HOSTS, "omp-suite@worker-2");
	writeFileSync(join(oldWorker, "versions", "omp"), "omp/18.11.3\n");
	const mixed = await planWorker(f, "mixed-fleet", workers, true);
	expect(mixed.rc, mixed.out).toBe(25);
	expect(mixed.out).toContain("RELEASE_ROLE_DRIFT: only 1/2 workers verified; no tests started");
	expect(existsSync(mixed.plan)).toBe(false);
	expect(readdirSync(join(oldWorker, "work"))).toEqual([]);
}, CASE_MS);

test("OMPROLE1: an OMP replacement after admission cannot start the judge", async () => {
	const f = await fixture("omp-prejudge");
	const target = "omp-suite@worker-1";
	const run = await judge(f, { FULL_SUITE_REMOTE_WORKERS: target, FIXTURE_OMP_DRIFT_BEFORE_JUDGE: target });
	expect(run.rc, run.out).not.toBe(0);
	expect(run.out).toContain("admitted");
	expect(run.out).toContain("NO_JUDGEMENT");
	expect(run.out).toContain("observed 99.1.9");
	const work = join(f.env.FIXTURE_HOSTS, target, "work");
	const attempt = readdirSync(work).find((name) => name.startsWith("run-"));
	expect(attempt).toBeDefined();
	expect(existsSync(join(work, attempt!, "state"))).toBe(false);
	expect(existsSync(join(work, attempt!, "out", "result.json"))).toBe(false);
	expect(existsSync(await recordPath(f))).toBe(false);
}, CASE_MS);

test("OMPROLE1: provisioner refuses an unverified candidate and rolls back a failed active readback", async () => {
	const base = join(scratch.path, "role-cutover");
	const home = join(base, "home");
	const bin = join(base, "host-tools");
	const roleDir = join(home, ".local/share/omp-kit/test-role");
	const active = join(roleDir, "active");
	const oldDigest = "1".repeat(64);
	const old = join(base, "roles", oldDigest);
	const installer = join(repoRoot, "scripts/suite-worker-setup.sh");
	const markerResult = await sh(["python3", remote, "pins", "--marker"], repoRoot, cleanEnv());
	expect(markerResult.rc, text(markerResult.stderr)).toBe(0);
	const marker = `${text(markerResult.stdout).trim()},worker_tools=3`;
	const pairs = marker.split(",").slice(0, -1);
	const pins = Object.fromEntries(pairs.map((field) => field.split("=")));
	const candidate = join(base, "roles", pins.role_digest!);
	for (const dir of [join(home, "work"), bin, roleDir, join(old, "bin"), join(candidate, "bin")]) {
		mkdirSync(dir, { recursive: true });
	}
	writeFileSync(join(home, "work", ".suite.lock"), "");
	symlinkSync(old, active);
	const legacyReceipt = `${JSON.stringify({ pins: `role_digest=${oldDigest}` })}\n`;
	writeFileSync(join(old, "READY.json"), legacyReceipt);
	writeFileSync(join(base, "READY.json"), legacyReceipt);
	writeFileSync(join(candidate, "READY.json"), JSON.stringify({ pins: marker }));
	for (const [tool, body] of Object.entries({
		id: "printf '0\\n'", uname: '[ "$1" = -s ] && echo Linux || echo x86_64',
		getent: 'printf "omp-suite:x:1:1:Fixture:%s:/bin/sh\\n" "$ROLE_FIXTURE_HOME"',
		runuser: 'for arg do last=$arg; done; if [ -e "$ROLE_FIXTURE_BASE/restore-blocked" ] && [ "$last" = "$ROLE_FIXTURE_OLD" ]; then exit 91; fi\nshift 3; exec "$@"',
		flock: '[ "$2" != 8 ] || [ ! -e "$ROLE_FIXTURE_BASE/lease-held" ]',
	})) executable(join(bin, tool), `#!/bin/sh\n${body}\n`);
	// Only the transport and OS identity are stand-ins. The real controller captures and validates
	// the final receipt from the unmodified worker entry apart from fixture root and OS paths.
	executable(join(bin, "ssh"), String.raw`#!/bin/sh
		while [ "$1" = -o ]; do shift 2; done
		shift
		if [ "$ROLE_FIXTURE_NO_RECEIPT" = 1 ]; then echo "connected but no terminal receipt"; exit 0; fi
		sed -e 's@^SUITE_HOME=/opt/omp-kit-suite$@SUITE_HOME=$ROLE_FIXTURE_BASE@' \
		    -e 's@^\. /etc/os-release$@ID=ubuntu@' | "$@"
	`);
	executable(join(old, "bin", "omp"), "#!/bin/sh\nprintf 'omp/18.11.3\\n'\n");
	for (const [tool, output] of Object.entries({
		node: `v${pins.node}`, npm: pins.npm, bun: pins.bun, tsc: `Version ${pins.ts}`,
		"typescript-language-server": pins.tsls, br: `br ${pins.br}`, rch: `rch ${pins.rch}`,
		uv: `uv ${pins.uv}`, "python3.11": `Python ${pins.python311}`,
		tsserver: "", regexploit: "", "regexploit-js": "", bwrap: "",
		python: pins.regexploit, docker: `version: ${pins.shellcheck!.split(":v").at(-1)}`,
	})) executable(join(candidate, "bin", tool), `#!/bin/sh\nprintf '%s\\n' '${output}'\n`);
	executable(join(candidate, "bin", "timeout"), '#!/bin/sh\nshift 3; exec "$@"\n');
	const omp = (body: string) => executable(join(candidate, "bin", "omp"), `#!/bin/sh\n${body}\n`);
	const good = `printf '%s\\n' 'omp/${pins.omp}'`;
	const command = (mode: string, noReceipt = false) => sh(["/bin/sh", installer, "--host", "root@fixture", `--${mode}`],
		base, { ...cleanEnv(), PATH: `${bin}:${process.env.PATH}`, ROLE_FIXTURE_BASE: base, ROLE_FIXTURE_HOME: home,
			ROLE_FIXTURE_OLD: old, ROLE_FIXTURE_NO_RECEIPT: noReceipt ? "1" : "0" }, 15);
	const result = (mode: string, restored = "-", reason = "-") =>
		`ROLE_RESULT root@fixture ${mode} ${pins.role_digest} ${restored} ${reason}`;
	const previous = async () => {
		expect(readlinkSync(active)).toBe(old);
		expect(readFileSync(join(active, "READY.json"), "utf8")).toBe(legacyReceipt);
		expect(readFileSync(join(base, "READY.json"), "utf8")).toBe(legacyReceipt);
		const probe = await sh([join(active, "bin", "omp"), "--version"], base, cleanEnv());
		expect(text(probe.stdout)).toBe("omp/18.11.3\n");
	};
	omp(good);
	const hold = join(base, "lease-held");
	writeFileSync(hold, "");
	const busy = await command("activate");
	expect(busy.rc).toBe(1);
	expect(text(busy.stderr)).toContain("worker owns a suite lease");
	expect(text(busy.stdout)).toContain(result("FAILED", "-", "worker_lease_unavailable"));
	await previous();
	unlinkSync(hold);
	omp("printf 'omp/99.1.9\\n'");
	const bad = await command("activate");
	expect(bad.rc).toBe(1);
	expect(text(bad.stderr)).toContain("candidate failed before activation");
	expect(text(bad.stdout)).toContain(result("FAILED", "-", "preactivation_refused"));
	await previous();
	omp(good);
	const pinTool = (tool: string, value: string) =>
		executable(join(candidate, "bin", tool), `#!/bin/sh\nprintf '%s\\n' '${value}'\n`);
	for (const [tool, wrong, correct] of [
		["python", "9.9.9", pins.regexploit!],
		["docker", "version: 9.9.9", `version: ${pins.shellcheck!.split(":v").at(-1)}`],
	]) {
		pinTool(tool!, wrong!);
		const drift = await command("activate");
		expect(drift.rc).toBe(1);
		expect(text(drift.stdout)).toContain(result("FAILED", "-", "preactivation_refused"));
		expect(readlinkSync(active)).toBe(old);
		pinTool(tool!, correct!);
	}
	omp(`case "$0" in */active/bin/omp) exit 33;; esac\n${good}`);
	const readback = await command("activate");
	expect(readback.rc).toBe(1);
	expect(text(readback.stderr)).toContain("activation readback failed");
	expect(text(readback.stdout)).toContain(result("FAILED", oldDigest, "activation_readback_restored"));
	await previous();
	const blockRestore = join(base, "restore-blocked");
	writeFileSync(blockRestore, "");
	const lost = await command("activate");
	expect(lost.rc).toBe(1);
	expect(text(lost.stdout)).toContain(result("FAILED", "unknown", "rollback_failed"));
	expect(readlinkSync(active)).toBe(candidate);
	unlinkSync(blockRestore);
	const repaired = await command("rollback");
	expect(repaired.rc).toBe(0);
	expect(text(repaired.stdout)).toContain(result("ROLLED_BACK", oldDigest));
	await previous();
	const incomplete = await command("activate", true);
	expect(incomplete.rc).toBe(1);
	expect(text(incomplete.stdout)).toContain(result("FAILED", "unknown", "missing_or_invalid_worker_receipt"));
	await previous();
	omp(good);
	const applied = await command("activate");
	expect(applied.rc, text(applied.stderr)).toBe(0);
	expect(text(applied.stdout)).toContain(result("ACTIVE"));
	expect(readlinkSync(active)).toBe(candidate);
	expect((await command("check")).rc).toBe(0);
	expect((await command("rollback")).rc).toBe(0);
	await previous();
	// A worker converted from the legacy role has no active selector to restore.
	unlinkSync(active);
	expect((await command("activate")).rc).toBe(0);
	const noPrevious = await command("rollback");
	expect(noPrevious.rc).toBe(0);
	expect(text(noPrevious.stdout)).toContain(result("ROLLED_BACK", "none"));
	expect(existsSync(active)).toBe(false);
	expect(readFileSync(join(base, "READY.json"), "utf8")).toBe(legacyReceipt);
}, CASE_MS);

describe("FIRSTFAIL", () => {
	test("first completed failure on the Darwin-classified local route", localFailureBeforeDrain, fixtureDeadlineS(90) * 1_000);
	test.skipIf(process.platform !== "darwin")("preflight short circuit on Darwin", preflightShortCircuit, fixtureDeadlineS(90) * 1_000);
	test.skipIf(process.platform !== "linux")("first completed failure / partial is never qualification (remote route)", remoteFailureBeforeDrain, fixtureDeadlineS(300) * 1_000);
	test.skipIf(process.platform !== "darwin")("Darwin relay keeps the test name within its native pipe limit", atomicDarwinFailureNotice, fixtureDeadlineS(15) * 1_000);
});

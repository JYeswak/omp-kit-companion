// FRESHLOAD1 (ompkit-6c4va). A fresh gate whose affected files all ran on the Linux workers, with a changed test file in
// the selection, must still end GREEN: the LOADGATE1 step reads the changed-files list, which the budget step alone used to
// write. The gate's own run_affected_tests and FRESHREMOTE1 block are cut out of the script under test (FRESH_GATE_SCRIPT,
// default scripts/fresh-gate.sh) and run on a tiny archive against a stub transport (FRESH_GATE_REMOTE_CMD).
// Coverage: scripts/fresh-gate.sh
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp";
import { runSync } from "../../src/kitlib/run";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { gateFunctions } from "./fresh-gate.helpers";

const root = resolve(import.meta.dir, "../..");
const gatePath = process.env.FRESH_GATE_SCRIPT ?? join(root, "scripts/fresh-gate.sh");
const A = "tests/cli/a.test.sh";
const B = "tests/cli/b.test.sh";

const STUB = `#!/bin/sh
set -eu
action=$1
shift
out=
files=
required=
rows=
declared=
while [ "$#" -gt 0 ]; do
	case $1 in
		--rows) rows=$2 ;;
		--declared) declared=$2 ;;
		--out) out=$2 ;;
		--files) files=$2 ;;
		--local-required) required=$2 ;;
	esac
	shift
done
case $action in
	plan)
		grep -vxFf "$required" "$files" >"$out/remote-files" || :
		;;
	run)
		if [ "\${STUB_MODE:-}" = runfail ]; then
			echo "FULL-SUITE: REMOTE: INCOMPLETE shard omp-suite@stub-1: upload failed"
			exit 1
		fi
		OUT=$out python3 - <<'PY'
import json, os
out = os.environ["OUT"]
names = open(os.path.join(out, "remote-files")).read().split()
red = os.environ.get("STUB_RED", "")
rows, status = [], []
for index, name in enumerate(names):
    rows.append({"path": name, "runner": "sh", "complete": True, "rc": 0, "origin": "remote", "worker": "omp-suite@stub-1",
                 "started_ms": 1000 + index, "finished_ms": 1100 + index, "elapsed_ms": 100, "cpu_user_ms": 10, "cpu_system_ms": 5,
                 "wait_ms": 0, "setup_ms": 1, "run_ms": 99})
    status.append(("RED " if name == red else "GREEN ") + "script-suite " + name)
json.dump(rows, open(os.path.join(out, "rows.json"), "w"))
json.dump([{"worker": "omp-suite@stub-1", "files": names}], open(os.path.join(out, "shards.json"), "w"))
json.dump({"planned_bytes": 10240, "uploaded_bytes": 10240, "upload_attempts": 1},
          open(os.path.join(out, "wire.json"), "w"))
open(os.path.join(out, "status"), "w").write("".join(line + "\\n" for line in status))
open(os.path.join(out, "remote.log"), "w").write("".join(
    ("RED stub-failing-test " + name if name == red else "ok " + name) + "\\n" for name in names))
PY
		echo "FULL-SUITE: REMOTE: all 1 shards complete"
		;;
	merge)
		exec python3 -B "$KITROOT_DIR/scripts/full-suite-remote.py" merge --out "$out" --rows "$rows" --declared "$declared"
		;;
esac
`;

function sh(dir: string, args: string[], env: Record<string, string> = {}) {
	const result = runSync(args, { cwd: dir, env: { ...process.env, ...env } as Record<string, string>, deadline_s: fixtureDeadlineS(120) });
	return { rc: result.rc ?? 1, out: Buffer.from(result.stdout).toString() + Buffer.from(result.stderr).toString() };
}

function gateRun(mode: Record<string, string>) {
	const scratch = ownedTmp("fresh-gate-remote-load", { root: join(root, "var/agent-tmp") });
	try {
		const dir = scratch.path;
		const source = readFileSync(gatePath, "utf8");
		const block = source.match(/^# FRESHREMOTE1 begin[\s\S]*?^# FRESHREMOTE1 end$/m);
		expect(block).not.toBeNull();
		const harness = [
			"set -eu",
			"heavy_step() { shift; echo 0 >>\"$WORK/queued.secs\"; \"$@\"; }",
			gateFunctions(source, ["fail", "test_workers", "record_run", "run_affected_tests"]),
			block![0],
			"run_affected_tests \"$@\"",
		].join("\n");
		writeFileSync(join(dir, "harness.sh"), harness);
		writeFileSync(join(dir, "stub.sh"), STUB);
		chmodSync(join(dir, "stub.sh"), 0o755);
		// The candidate: a commit that adds two shell suites, and the archive the gate runs.
		const repo = join(dir, "repo");
		mkdirSync(join(repo, "tests/cli"), { recursive: true });
		for (const name of ["a", "b"]) writeFileSync(join(repo, `tests/cli/${name}.test.sh`), "#!/bin/sh\nexit 0\n");
		const git = (args: string[], cwd = repo) => {
			const result = sh(cwd, ["git", "-c", "user.name=fresh-gate-remote-load", "-c", "user.email=fresh-gate@example.invalid", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args]);
			expect(result.rc).toBe(0);
			return result.out.trim();
		};
		git(["init", "-q"]);
		git(["add", "-A"]);
		git(["commit", "-q", "-m", "[test] fixture"]);
		const commit = git(["rev-parse", "HEAD"]);
		const archive = join(dir, "archive");
		mkdirSync(archive);
		expect(sh(dir, ["sh", "-c", `git -C '${repo}' archive --format=tar ${commit} | tar -xf - -C '${archive}'`]).rc).toBe(0);
		git(["init", "-q"], archive);
		const work = join(dir, "work");
		mkdirSync(work);
		const home = join(dir, "home");
		const state = join(dir, "state");
		mkdirSync(home, { recursive: true, mode: 0o700 });
		mkdirSync(state, { recursive: true, mode: 0o700 });
		const archiveReal = realpathSync(archive);
		const archiveStat = statSync(archiveReal);
		const validationReceipt = join(state, "export-validated");
		writeFileSync(validationReceipt, `${archiveReal}\n${archiveStat.dev}:${archiveStat.ino}\n`, { mode: 0o600 });
		chmodSync(validationReceipt, 0o600);
		const run = sh(dir, ["sh", join(dir, "harness.sh"), A, B], {
			HOME: home, XDG_STATE_HOME: state,
			OMP_KIT_ARCHIVE_VALIDATED: validationReceipt,
			ARCHIVE_SUPPLIED: "0", WORK: work, ARCHIVE_DIR: archive, ROOT: repo, COMMIT: commit, SCRIPT_DIR: join(root, "scripts"),
			// Both suites are added by the candidate: the load step judges every changed selected file.
			CHANGED: `${A}\n${B}`, KITROOT_DIR: root, FRESH_GATE_LEDGER: join(work, "runs.jsonl"), FRESH_GATE_REMOTE: "1",
			FRESH_GATE_REMOTE_CMD: `sh ${join(dir, "stub.sh")}`, FRESH_GATE_TEST_WORKERS: "2", OMP_KIT_TEST_WORK_ROOT: "", ...mode,
		});
		return run;
	} finally { scratch.cleanup(); }
}

test("every selected file passes on the workers and a changed test file loads: GREEN", () => {
	const run = gateRun({});
	expect(run.out).toContain("FRESH-GATE: remote: ran=2 fail=0 on Linux workers");
	expect(run.out).not.toContain("SUITE_TIMING_INVALID");
	expect(run.out).toMatch(new RegExp(`LOADGATE1 GREEN file=${A} `));
	expect(run.out).toMatch(new RegExp(`LOADGATE1 GREEN file=${B} `));
	expect(run.out).toContain("FRESH-GATE: VERDICT TESTED files=2 ran=2");
	expect(run.rc).toBe(0);
}, fixtureDeadlineS(300) * 1000);

test("a file that fails on a worker still ends RED and never reaches the load step", () => {
	const run = gateRun({ STUB_RED: B });
	expect(run.out).toContain("RED stub-failing-test " + B);
	expect(run.out).toContain("FRESH-GATE: RED: affected tests did not pass");
	expect(run.out).not.toContain("LOADGATE1");
	expect(run.rc).not.toBe(0);
}, fixtureDeadlineS(300) * 1000);

test("the workers' share falls back to this host with no local share: GREEN, with a valid worker width for the budget", () => {
	const run = gateRun({ STUB_MODE: "runfail" });
	expect(run.out).toContain("remote-unavailable: the shards did not finish");
	expect(run.out).not.toContain("INVALID_ARGUMENT");
	expect(run.out).toContain("FRESH-GATE: VERDICT TESTED files=2 ran=2");
	expect(run.rc).toBe(0);
}, fixtureDeadlineS(300) * 1000);

import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

// SHARDSUITE1 (shardsuite1): the remote split ships the candidate's own
// worker-declared suite. This capsule drives fresh-gate.sh's real
// remote-selection (remote_select) and rc-mapping (remote_settle) on fixtures:
// (a) long-tier files are excluded from the remote selection and run in the
// routed lane; (b) an INCOMPLETE remote result reports its refused files and
// never maps to remote-unavailable or a local rerun; (c) an unreachable remote
// still falls back locally; (d) the worker still refuses an undeclared file.
const root = resolve(import.meta.dir, "../..");
const gate = process.env.SHARDSUITE_GATE ?? join(root, "scripts/fresh-gate.sh");
const runner = process.env.SHARDSUITE_RUNNER ?? join(root, "scripts/full-suite-verdict.sh");
const manifest = ".github/release-test-tiers.json";
const ok = "tests/cli/ok.test.ts";
const extraLong = "tests/cli/extra-long.test.ts";
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

async function fixture() {
	const scratch = ownedTmp("shardsuite-remote-select", { bead: "shardsuite1" });
	const repo = join(scratch.path, "repo");
	const exportDir = join(scratch.path, "export");
	const work = join(scratch.path, "work");
	for (const dir of ["scripts", "tests/cli", ".github"]) mkdirSync(join(repo, dir), { recursive: true });
	for (const dir of ["scripts", "tests/cli", ".github"]) mkdirSync(join(exportDir, dir), { recursive: true });
	mkdirSync(work, { recursive: true });
	const env = { ...process.env, OMP_KIT_OMP_SRC_FETCH: "0", FULL_SUITE_JOBS: "1", FULL_SUITE_REMOTE: "0" };
	const run = async (argv: string[], cwd = repo, floor_s = 30) => {
		const result = await runFixtureAsync(argv, { cwd, env, floor_s });
		return { rc: result.rc, out: text(result.stdout), err: text(result.stderr) };
	};
	const git = async (...args: string[]) => {
		const result = await run(["git", ...args]);
		expect(result.rc, result.err).toBe(0);
		return result.out.trim();
	};
	writeFileSync(join(repo, "scripts/full-suite-verdict.sh"), readFileSync(join(root, "scripts/full-suite-verdict.sh")));
	writeFileSync(join(repo, ok), "import { test, expect } from 'bun:test';\ntest('ok', () => { expect(1).toBe(1); });\n");
	writeFileSync(join(repo, extraLong), "import { test, expect } from 'bun:test';\ntest('extra long', () => { expect(2).toBe(2); });\n");
	const generated = await run(["python3", "-B", "-c", `
from importlib import import_module
import json, sys
store = import_module('full-suite-verdict-store')
fast, slow = json.loads(sys.argv[1])
measurements = {**dict.fromkeys(fast, 5), **dict.fromkeys(slow, 25088)}
sys.stdout.buffer.write(store.tier_bytes(store.tier_document(
    {'commit': 'a' * 40, 'tree': 'b' * 40, 'verdict_sha256': 'c' * 64}, measurements)))`,
		JSON.stringify([[ok], [extraLong]])], join(root, "scripts"));
	expect(generated.rc, generated.err).toBe(0);
	writeFileSync(join(repo, manifest), generated.out);
	await git("init", "-q");
	await git("add", "scripts/full-suite-verdict.sh", ok, extraLong, manifest);
	await git("-c", "user.name=ShardSuite fixture", "-c", "user.email=shardsuite@example.invalid", "commit", "-qm", "[test] shardsuite tier fixture");
	const commit = await git("rev-parse", "HEAD");
	for (const name of [ok, extraLong]) writeFileSync(join(exportDir, name), readFileSync(join(repo, name)));
	writeFileSync(join(exportDir, manifest), generated.out);
	for (const name of ["fixed-env.sh", "kitlib-proc.sh", "kitlib-tmp.sh", "suite-lease.sh"]) {
		writeFileSync(join(exportDir, "scripts", name), readFileSync(join(root, "scripts", name)));
	}
	const stub = join(scratch.path, "stub.sh");
	writeFileSync(stub, `#!/bin/sh
set -u
action=$1
shift
out=
files=
required=
while [ "$#" -gt 0 ]; do
	case $1 in
		--out) out=$2 ;;
		--files) files=$2 ;;
		--local-required) required=$2 ;;
	esac
	shift
done
case $action in
	plan)
		printf 'plan files=%s required=%s\\n' "$(tr '\\n' , <"$files")" "$(tr '\\n' , <"$required")" >>"$STUB_LOG"
		grep -vxFf "$required" "$files" >"$out/remote-files" || :
		;;
	run)
		echo run >>"$STUB_LOG"
		exit 0
		;;
esac
`);
	chmodSync(stub, 0o755);
	const driver = join(scratch.path, "driver.sh");
	writeFileSync(driver, `#!/bin/sh
set -u
STAGE=$1
fn() { awk -v name="$1" '$0 ~ "^" name "\\\\(\\\\) \\\\{$" { on = 1 } on { print } on && /^}$/ { exit }' "$GATE"; }
{
	fn remote_run_cmd
	fn remote_select
	fn remote_settle
} >"$WORK/extracted.sh"
# shellcheck source=/dev/null
. "$WORK/extracted.sh"
remote_fallback() { printf 'FALLBACK_CALLED\\n' >>"$WORK/fallback.marker"; }
	case "$STAGE" in
	select)
		set -- ${ok} ${extraLong}
		if remote_select "$@"; then echo "SELECT_RC=0"; else echo "SELECT_RC=$?"; fi
		echo "REMOTE_FILES:"; cat "$WORK/remote/remote-files" 2>/dev/null || :
		echo "LOCAL_FILES:"; cat "$WORK/remote/local-files" 2>/dev/null || :
		echo "ROUTED:"; cat "$WORK/remote/routed-local" 2>/dev/null || :
		echo "STUB_PLAN:"; cat "$STUB_LOG" 2>/dev/null || :
		wait "$remote_pid" 2>/dev/null || :
		;;
	select-all-routed)
		set -- ${extraLong}
		if remote_select "$@"; then echo "SELECT_RC=0"; else echo "SELECT_RC=$?"; fi
		echo "LOCAL_FILES:"; cat "$WORK/remote/local-files" 2>/dev/null || :
		echo "STUB_PLAN:"; cat "$STUB_LOG" 2>/dev/null || :
		;;
	settle-refused|settle-unreachable)
		set -- ${ok} ${extraLong}
		STUB_MODE=ok remote_select "$@" >/dev/null 2>&1 || { echo "SETUP_SELECT_FAILED"; exit 2; }
		wait "$remote_pid" 2>/dev/null || :
		if [ "$STAGE" = settle-refused ]; then
			printf 'FULL-SUITE: REMOTE: INCOMPLETE shard omp-suite@w1: shard ended without complete evidence (rc=1, timed_out=False): FULL-SUITE: RED: shard file ${extraLong} is not in the candidate'"'"'s declared suite\\n' >"$WORK/remote/run.out"
		else
			printf 'FULL-SUITE: REMOTE: INCOMPLETE shard omp-suite@stub-1: upload failed (rc=1): connection reset\\n' >"$WORK/remote/run.out"
		fi
		sh -c 'exit 1' & remote_pid=$!
		remote_settle >"$WORK/settle.out" 2>&1
		cat "$WORK/settle.out"
		echo "REFUSED=\${remote_refused:-0} OK=\${remote_ok:-0}"
		if [ "\${remote_refused:-0}" = 1 ]; then echo "DECISION=refused-no-fallback"
		elif [ "$remote_ok" != 1 ]; then remote_fallback; echo "DECISION=fallback"; fi
		;;
esac
`);
	chmodSync(driver, 0o755);
	const drive = async (stage: string) => {
		// The hermetic suite wrapper always sets OMP_KIT_TEST_WORK_ROOT, which forces
		// remote_select into local-only mode (fresh-gate.sh: the auto-mode early return).
		// This capsule tests remote engagement itself, so it clears that override to
		// restore the seat-like condition the gate runs under outside a measured suite.
		const driverBase: Record<string, string | undefined> = { ...env };
		delete driverBase.OMP_KIT_TEST_WORK_ROOT;
		const driverEnv = {
			...driverBase,
			ARCHIVE_SUPPLIED: "0",
			WORK: work,
			ARCHIVE_DIR: exportDir,
			SCRIPT_DIR: join(root, "scripts"),
			FRESH_GATE_REPO: repo,
			COMMIT: commit,
			FRESH_GATE_REMOTE: "1",
			FRESH_GATE_REMOTE_CMD: `sh ${stub}`,
			STUB_LOG: join(scratch.path, "stub.log"),
			GATE: gate,
		};
		const result = await runFixtureAsync(["sh", driver, stage], { cwd: repo, env: driverEnv, floor_s: 30 });
		return { rc: result.rc, out: text(result.stdout), err: text(result.stderr) };
	};
	const shard = async (files: string[], outDir: string) => {
		const list = join(scratch.path, "shard.list");
		writeFileSync(list, files.join("\n") + "\n");
		return run(["sh", runner, "--repo", repo, "--commit", commit, "--judge-role", "main",
			"--archive-dir", exportDir, "--shard-files", list, "--shard-out", join(scratch.path, outDir)], repo, 60);
	};
	return { scratch, drive, shard };
}

test("shardsuite select: long-tier files leave the remote selection for the routed lane", async () => {
	const { scratch, drive } = await fixture();
	try {
		const selected = await drive("select");
		expect(selected.rc, selected.out + selected.err).toBe(0);
		expect(selected.out).toContain("SELECT_RC=0");
		const section = (name: string) => {
			const lines = selected.out.split("\n");
			const start = lines.indexOf(name) + 1;
			const rest = lines.slice(start);
			const end = rest.findIndex(line => line.endsWith(":"));
			return (end === -1 ? rest : rest.slice(0, end)).filter(line => line.length > 0);
		};
		expect(section("REMOTE_FILES:")).toEqual([ok]);
		expect(section("LOCAL_FILES:")).toEqual([extraLong]);
		expect(section("ROUTED:")).toEqual([extraLong]);
		expect(selected.out).toContain(`plan files=${ok},`);
		expect(selected.out).toContain("(routed locally: 1)");
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(60) * 1_000);

test("shardsuite select-all-routed: an all-long-tier selection skips the remote leg, not remote-unavailable", async () => {
	const { scratch, drive } = await fixture();
	try {
		const selected = await drive("select-all-routed");
		expect(selected.rc, selected.out + selected.err).toBe(0);
		expect(selected.out).toContain("SELECT_RC=1");
		expect(selected.out).toContain("remote leg skipped: every selected file routed locally");
		expect(selected.out).not.toContain("remote-unavailable");
		const lines = selected.out.split("\n");
		const start = lines.indexOf("LOCAL_FILES:") + 1;
		const rest = lines.slice(start);
		const end = rest.findIndex(line => line.endsWith(":"));
		expect((end === -1 ? rest : rest.slice(0, end)).filter(line => line.length > 0)).toEqual([extraLong]);
		expect(selected.out).not.toContain("plan files=");
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(60) * 1_000);

test("shardsuite settle-refused: INCOMPLETE reports the refused file, never a local rerun", async () => {
	const { scratch, drive } = await fixture();
	try {
		const settled = await drive("settle-refused");
		expect(settled.rc, settled.out + settled.err).toBe(0);
		expect(settled.out).toContain("the workers refused 1 file(s) outside the candidate declared suite");
		expect(settled.out).toContain(extraLong);
		expect(settled.out).not.toContain("remote-unavailable");
		expect(settled.out).toContain("REFUSED=1 OK=0");
		expect(settled.out).toContain("DECISION=refused-no-fallback");
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(60) * 1_000);

test("shardsuite settle-unreachable: an unreachable remote still falls back locally", async () => {
	const { scratch, drive } = await fixture();
	try {
		const settled = await drive("settle-unreachable");
		expect(settled.rc, settled.out + settled.err).toBe(0);
		expect(settled.out).toContain("remote-unavailable");
		expect(settled.out).toContain("REFUSED=0 OK=0");
		expect(settled.out).toContain("DECISION=fallback");
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(60) * 1_000);

test("SHARDSUITE_PLANT_REFUSED: the worker still refuses a file outside the declared suite", async () => {
	const { scratch, shard } = await fixture();
	try {
		const planted = await shard([extraLong], "plant-out");
		expect(planted.rc, planted.out + planted.err).toBe(1);
		expect(planted.out + planted.err).toContain(
			`FULL-SUITE: RED: shard file ${extraLong} is not in the candidate's declared suite`);
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(90) * 1_000);

test("shardsuite control: a shard drawn from the candidate declared suite completes", async () => {
	const { scratch, shard } = await fixture();
	try {
		const control = await shard([ok], "control-out");
		expect(control.rc, control.out + control.err).toBe(0);
		expect(control.out).toContain("FULL-SUITE: SHARD COMPLETE");
		expect(control.out).toContain("verdict=PASS");
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(90) * 1_000);

#!/bin/sh
# fresh-gate-remote.test.sh — FRESHREMOTE1 (ompkit-e5uf8). land's fresh gate runs the selected affected files that are not
# local-required on the Linux workers (scripts/full-suite-remote.py transport) and the rest here, merges both into one
# verdict, and records where each file ran; with no worker it runs everything here and says so. The real gate's own
# run_affected_tests and its FRESHREMOTE1 block are cut out of the script under test (FRESH_GATE_SCRIPT, default
# scripts/fresh-gate.sh) and run against a tiny archive of shell/python suites, with a stub transport
# (FRESH_GATE_REMOTE_CMD) standing in for the workers. Planted: the parent gate runs every file here whatever
# FRESH_GATE_REMOTE says, so the stub is never consulted and every engaged-path check fails. The real
# `full-suite-remote.py plan --selection` is checked against a stub ssh.
set -u
KITROOT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
GATE=${FRESH_GATE_SCRIPT:-"$KITROOT_DIR/scripts/fresh-gate.sh"}
REPO_TMP="$KITROOT_DIR/var/agent-tmp"
mkdir -p "$REPO_TMP"
# shellcheck source=scripts/kitlib-tmp.sh
. "$KITROOT_DIR/scripts/kitlib-tmp.sh"
# shellcheck disable=SC2034 # read by kitlib_tmp
KITLIB_TMP_ROOT=$REPO_TMP
kitlib_tmp TMP fresh-gate-remote-test || exit 1
TMP=$(cd "$TMP" && pwd -P)
pass=0
fail=0
ok() { if [ "$1" = 0 ]; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'FAIL %s\n' "$2"; fi; }

# --- the gate's own code, cut out of the script under test -------------------------------------------------------------
fn() { awk -v name="$1" '$0 ~ "^" name "\\(\\) \\{$" { on = 1 } on { print } on && /^}$/ { exit }' "$GATE"; }
{
	for name in fail test_workers record_run run_affected_tests; do fn "$name"; done
	awk '/^# FRESHREMOTE1 begin/ { on = 1 } on { print } /^# FRESHREMOTE1 end/ { exit }' "$GATE"
} >"$TMP/gate-code.sh"
is=0; grep -q '^run_affected_tests() {' "$TMP/gate-code.sh" || is=1
ok "$is" "run_affected_tests was found in the gate under test"
is=0; grep -q '^remote_select() {' "$TMP/gate-code.sh" && grep -q '^remote_merge() {' "$TMP/gate-code.sh" || is=1
ok "$is" "the FRESHREMOTE1 block was found in the gate under test"

cat >"$TMP/harness.sh" <<'HARNESS'
set -eu
# The admission queue is not under test: run the step and record the zero-second wait the real one records.
heavy_step() { shift; echo 0 >>"$WORK/queued.secs"; "$@"; }
HARNESS
cat "$TMP/gate-code.sh" >>"$TMP/harness.sh"
printf '%s\n' 'run_affected_tests "$@"' >>"$TMP/harness.sh"

# --- a tiny candidate: a git commit, its archive, and three suites (one is local-required) ------------------------------
REPO="$TMP/repo"
mkdir -p "$REPO/tests/cli"
for name in a b; do printf '#!/bin/sh\nexit 0\n' >"$REPO/tests/cli/$name.test.sh"; done
printf 'raise SystemExit(0)\n' >"$REPO/tests/cli/snapshot-publication.test.py"
: >"$REPO/bunfig.toml"
printf 'export const noTests = true;\n' >"$REPO/tests/cli/no-tests.test.ts"
printf 'process.kill(process.pid, "SIGKILL");\n' >"$REPO/tests/cli/killed.test.ts"
git -C "$REPO" init -q
git -C "$REPO" add -A
git -C "$REPO" -c user.name=fresh-gate-remote-test -c user.email=fresh-gate-remote@example.invalid -c core.hooksPath=/dev/null -c commit.gpgsign=false commit -q -m '[test] fixture'
COMMIT=$(git -C "$REPO" rev-parse HEAD)
ARCHIVE="$TMP/archive"
mkdir -p "$ARCHIVE"
git -C "$REPO" archive --format=tar "$COMMIT" | tar -xf - -C "$ARCHIVE"
git -C "$ARCHIVE" init -q
A=tests/cli/a.test.sh
B=tests/cli/b.test.sh
P=tests/cli/snapshot-publication.test.py

# --- the stub transport: plan, run and merge with the shard contract's files ------------------------------------------
cat >"$TMP/stub.sh" <<'STUB'
#!/bin/sh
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
		printf 'plan files=%s required=%s\n' "$(tr '\n' , <"$files")" "$(tr '\n' , <"$required")" >>"$STUB_LOG"
		if [ "${STUB_MODE:-}" = down ]; then
			echo "FULL-SUITE: REMOTE: off (the stub transport is down); running the selected files on this host"
			exit 3
		fi
		grep -vxFf "$required" "$files" >"$out/remote-files" || :
		;;
	run)
		echo run >>"$STUB_LOG"
		if [ "${STUB_MODE:-}" = runfail ]; then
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
    runner = "python3" if name.endswith(".py") else "sh"
    rows.append({"path": name, "runner": runner, "complete": True, "rc": int(name == red), "origin": "remote", "worker": "omp-suite@stub-1",
                 "started_ms": 1000 + index, "finished_ms": 1100 + index, "elapsed_ms": 100, "cpu_user_ms": 10, "cpu_system_ms": 5,
                 "wait_ms": 0, "setup_ms": 1, "run_ms": 99})
    kind = "python-suite" if name.endswith(".py") else "script-suite"
    status.append(("RED " if name == red else "GREEN ") + kind + " " + name)
json.dump(rows, open(os.path.join(out, "rows.json"), "w"))
json.dump([{"worker": "omp-suite@stub-1", "files": names}], open(os.path.join(out, "shards.json"), "w"))
json.dump({"planned_bytes": 10240, "uploaded_bytes": 10240, "upload_attempts": 1},
          open(os.path.join(out, "wire.json"), "w"))
open(os.path.join(out, "status"), "w").write("".join(line + "\n" for line in status))
open(os.path.join(out, "remote.log"), "w").write("".join(
    ("RED stub-failing-test " + name if name == red else "ok " + name) + "\n" for name in names))
PY
		echo "FULL-SUITE: REMOTE: all 1 shards complete"
		;;
	merge)
		echo merge >>"$STUB_LOG"
		exec python3 -B "$KITROOT_DIR/scripts/full-suite-remote.py" merge --out "$out" --rows "$rows" --declared "$declared"
		;;
esac
STUB

# run_case LABEL [ENV=VALUE ...] -- FILE...: the gate's run_affected_tests on FILE... ; rc in $rc, output in $TMP/LABEL.out,
# the stub's call log in $TMP/LABEL.log, the ledger line in $TMP/LABEL.work/runs.jsonl.
run_case() {
	label=$1
	shift
	envs=
	while [ "$1" != -- ]; do envs="$envs $1"; shift; done
	shift
	work="$TMP/$label.work"
	mkdir -p "$work"
	: >"$TMP/$label.log"
	rc=0
	# shellcheck disable=SC2086
	env ARCHIVE_SUPPLIED=0 $envs WORK="$work" ARCHIVE_DIR="$ARCHIVE" ROOT="$REPO" COMMIT="$COMMIT" SCRIPT_DIR="$KITROOT_DIR/scripts" CHANGED="$1" \
		FRESH_GATE_LEDGER="$work/runs.jsonl" STUB_LOG="$TMP/$label.log" KITROOT_DIR="$KITROOT_DIR" \
		FRESH_GATE_REMOTE_CMD="sh $TMP/stub.sh" FRESH_GATE_TEST_WORKERS=2 \
		sh "$TMP/harness.sh" "$@" >"$TMP/$label.out" 2>&1 || rc=$?
}
# where LABEL: "path=executor" for every measured file in the ledger line, sorted; "complete=" is its completeness flag.
where() {
	python3 - "$TMP/$1.work/runs.jsonl" <<'PY'
import json, sys
entry = json.loads(open(sys.argv[1]).read().splitlines()[-1])
files = entry["evidence"]["files"]
print(" ".join(sorted(row["path"] + "=" + row.get("executor", "none") for row in files)),
      "complete=" + str(entry["evidence"]["complete"]), "rc=" + str(entry["rc"]), "ran=" + str(entry["tests_ran"]))
PY
}

# 1. default (auto) on a commit export: the stub gets all three files and the local-required list, the workers' share is
#    every non-local-required file, the local share is the local-required one, and one ledger line merges both.
run_case engaged FRESH_GATE_REMOTE=auto -- "$A" "$B" "$P"
got=$(where engaged)
want="$A=remote:omp-suite@stub-1 $B=remote:omp-suite@stub-1 $P=local complete=True rc=0 ran=3"
is=0; { [ "$rc" = 0 ] && [ "$got" = "$want" ]; } || is=1
ok "$is" "engaged: rc=$rc ledger=[$got] want=[$want] out=$(cat "$TMP/engaged.out")"
is=0; { grep -qx "plan files=$A,$B,$P, required=$P," "$TMP/engaged.log" && grep -qx run "$TMP/engaged.log" && grep -qx merge "$TMP/engaged.log"; } || is=1
ok "$is" "engaged: the stub planned all three files with the local-required list, ran the shard and merged: $(cat "$TMP/engaged.log")"
is=0; { grep -q 'FRESH-GATE: VERDICT TESTED files=3 ran=3' "$TMP/engaged.out" && grep -q 'FRESH-GATE: remote: 2 files on Linux workers; this host runs 1' "$TMP/engaged.out"; } || is=1
ok "$is" "engaged: one verdict names all three files and the split is printed"

# 2. no worker answers: every file runs here, the gate says so, nothing is skipped.
run_case down FRESH_GATE_REMOTE=1 STUB_MODE=down -- "$A" "$B" "$P"
got=$(where down)
want="$A=local $B=local $P=local complete=True rc=0 ran=3"
is=0; { [ "$rc" = 0 ] && [ "$got" = "$want" ] && grep -q 'remote-unavailable: .*running 3 files locally' "$TMP/down.out" && ! grep -qx run "$TMP/down.log"; } || is=1
ok "$is" "no-worker: rc=$rc ledger=[$got] out=$(cat "$TMP/down.out")"

# 3. the shards end without complete evidence: the workers' files run here, still one verdict over all three.
run_case runfail FRESH_GATE_REMOTE=1 STUB_MODE=runfail -- "$A" "$B" "$P"
got=$(where runfail)
is=0; { [ "$rc" = 0 ] && [ "$got" = "$want" ] && grep -q 'remote-unavailable: the shards did not finish' "$TMP/runfail.out" && grep -q 'FRESH-GATE: VERDICT TESTED files=3 ran=3' "$TMP/runfail.out"; } || is=1
ok "$is" "shard-incomplete-falls-back-to-local: rc=$rc ledger=[$got] out=$(cat "$TMP/runfail.out")"

# A deterministic no-run selection stays RED; a killed fallback child remains UNJUDGED with its own file and signal.
run_case fallback_no_tests FRESH_GATE_REMOTE=1 STUB_MODE=runfail -- tests/cli/no-tests.test.ts
is=0; { [ "$rc" = 1 ] && grep -q 'FRESH-GATE: RED: 1 affected bun test files were selected but bun reported no test run' "$TMP/fallback_no_tests.out"; } || is=1
ok "$is" "fallback-no-tests-is-red: rc=$rc out=$(cat "$TMP/fallback_no_tests.out")"
run_case fallback_killed FRESH_GATE_REMOTE=1 STUB_MODE=runfail -- tests/cli/killed.test.ts
is=0; { [ "$rc" = 77 ] && grep -q 'FRESH-GATE: UNJUDGED: step=tests-remote-fallback file=tests/cli/killed.test.ts signal=signal:9' "$TMP/fallback_killed.out"; } || is=1
ok "$is" "killed-fallback-is-unjudged: rc=$rc out=$(cat "$TMP/fallback_killed.out")"

# 4. a file fails on a worker: the gate is RED and shows the worker's failing row.
run_case red FRESH_GATE_REMOTE=1 STUB_RED="$B" -- "$A" "$B" "$P"
is=0; { [ "$rc" != 0 ] && grep -q 'RED stub-failing-test tests/cli/b.test.sh' "$TMP/red.out" && grep -q 'FRESH-GATE: RED: affected tests did not pass' "$TMP/red.out"; } || is=1
ok "$is" "worker-failure-is-red: rc=$rc out=$(cat "$TMP/red.out")"
is=0; grep -q 'affected tests: .*fail=1 rc=1 ' "$TMP/red.out" && grep -Fq "producers_failed=[\"$B\"]" "$TMP/red.out" || is=1
ok "$is" "GATECOUNT1 worker failure is named and counted once: $(grep 'affected tests:' "$TMP/red.out")"

# GATECOUNT1: exercise both real script stages against the archived producer, not a hand-built result row.
printf '#!/bin/sh\nexit 1\n' >"$ARCHIVE/$B"
printf 'raise SystemExit(1)\n' >"$ARCHIVE/$P"
run_case two_local_failures FRESH_GATE_REMOTE=0 -- "$A" "$B" "$P"
is=0; { [ "$rc" = 1 ] && grep -q 'affected tests: .*fail=2 rc=1 ' "$TMP/two_local_failures.out" && grep -Fq "producers_failed=[\"$B\",\"$P\"]" "$TMP/two_local_failures.out"; } || is=1
ok "$is" "GATECOUNT1 local shell and Python failures: rc=$rc $(grep 'affected tests:' "$TMP/two_local_failures.out")"
run_case two_split_failures FRESH_GATE_REMOTE=1 STUB_MODE=runfail -- "$A" "$B" "$P"
is=0; { [ "$rc" = 1 ] && grep -q 'remote-unavailable: the shards did not finish' "$TMP/two_split_failures.out" && grep -q 'affected tests: .*fail=2 rc=1 ' "$TMP/two_split_failures.out" && grep -Fq "producers_failed=[\"$B\",\"$P\"]" "$TMP/two_split_failures.out"; } || is=1
ok "$is" "GATECOUNT1 one local failure and one fallback failure: rc=$rc $(grep 'affected tests:' "$TMP/two_split_failures.out")"
printf '#!/bin/sh\nexit 0\n' >"$ARCHIVE/$B"
printf 'raise SystemExit(0)\n' >"$ARCHIVE/$P"

Q='tests/cli/escaped\b.test.sh'
printf '#!/bin/sh\nexit 1\n' >"$ARCHIVE/$Q"
run_case escaped_producer FRESH_GATE_REMOTE=0 -- "$Q"
is=0
{ [ "$rc" = 1 ] && grep -q 'affected tests: .*fail=1 rc=1 ' "$TMP/escaped_producer.out" && python3 -c '
import json, sys
with open(sys.argv[1]) as log:
    line = next(line for line in log if line.startswith("affected tests:"))
assert json.loads(line.split(" producers_failed=", 1)[1]) == [sys.argv[2]]
' "$TMP/escaped_producer.out" "$Q"; } || is=1
ok "$is" "GATECOUNT1 escaped producer path survives JSON round-trip: $(grep 'affected tests:' "$TMP/escaped_producer.out")"

# 5. every selected file is local-required: nothing goes to the workers, the gate runs it here and says why.
run_case allocal FRESH_GATE_REMOTE=1 -- "$P"
got=$(where allocal)
is=0; { [ "$rc" = 0 ] && [ "$got" = "$P=local complete=True rc=0 ran=1" ] && ! grep -qx run "$TMP/allocal.log" && grep -q 'remote-unavailable: every selected file is local-required' "$TMP/allocal.out"; } || is=1
ok "$is" "all-local-required-stays-local: rc=$rc ledger=[$got] out=$(cat "$TMP/allocal.out")"
is=0; grep -q 'affected tests: .*fail=0 rc=0 ' "$TMP/allocal.out" || is=1
ok "$is" "GATECOUNT1 successful script suite keeps fail=0 rc=0"

# 6. off by request, by a caller-supplied archive (no commit names the files), and inside a measured suite (auto).
run_case off FRESH_GATE_REMOTE=0 -- "$A"
is=0; { [ "$rc" = 0 ] && [ ! -s "$TMP/off.log" ]; } || is=1
ok "$is" "FRESH_GATE_REMOTE=0 never consults the transport: rc=$rc log=$(cat "$TMP/off.log")"
run_case supplied FRESH_GATE_REMOTE=auto ARCHIVE_SUPPLIED=1 -- "$A"
is=0; { [ "$rc" = 0 ] && [ ! -s "$TMP/supplied.log" ]; } || is=1
ok "$is" "a supplied archive never consults the transport: rc=$rc log=$(cat "$TMP/supplied.log")"
run_case suite FRESH_GATE_REMOTE=auto OMP_KIT_TEST_WORK_ROOT=/nonexistent -- "$A"
is=0; { [ "$rc" = 0 ] && [ ! -s "$TMP/suite.log" ]; } || is=1
ok "$is" "auto inside a measured suite never consults the transport: rc=$rc log=$(cat "$TMP/suite.log")"

# 7. the real plan: a selection with no local-required file goes wholly to the workers with --selection (and is still
#    refused without it), through a stub ssh that answers as a ready worker.
marker=$(PYTHONPATH="$KITROOT_DIR/scripts" python3 -B -m full-suite-remote pins --marker)
cat >"$TMP/ssh-stub.sh" <<STUB
#!/bin/sh
printf '{"pins": "%s"}\n\n@@disk 20000000\n@@mem 8000000\n@@cpu 4\n' '$marker'
STUB
chmod +x "$TMP/ssh-stub.sh"
mkdir -p "$TMP/plan-out" "$TMP/plan-cache"
printf '%s\n%s\n' "$A" "$B" >"$TMP/plan-files"
: >"$TMP/plan-required"
plan_cmd() { FULL_SUITE_REMOTE_WORKERS=omp-suite@stub-1 FULL_SUITE_REMOTE_SSH="$TMP/ssh-stub.sh" python3 -B "$KITROOT_DIR/scripts/full-suite-remote.py" plan \
	--repo "$REPO" --commit "$COMMIT" --tree t --role main --checks c --files "$TMP/plan-files" --local-required "$TMP/plan-required" \
	--cache-dir "$TMP/plan-cache" --out "$TMP/plan-out" "$@"; }
plan_cmd --selection >"$TMP/plan.out" 2>&1
prc=$?
is=0; { [ "$prc" = 0 ] && [ "$(cat "$TMP/plan-out/remote-files")" = "$(printf '%s\n%s' "$A" "$B")" ]; } || is=1
ok "$is" "plan --selection sends a selection with no local-required file to the worker: rc=$prc $(cat "$TMP/plan.out")"
rm -f "$TMP/plan-out/remote-files"
plan_cmd >"$TMP/plan2.out" 2>&1
prc=$?
is=0; { [ "$prc" = 3 ] && [ ! -e "$TMP/plan-out/remote-files" ]; } || is=1
ok "$is" "plan without --selection still refuses a record with no local-required file: rc=$prc $(cat "$TMP/plan2.out")"

kitlib_tmp_cleanup "$TMP" 2>/dev/null || :
printf 'fresh-gate-remote: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" = 0 ]

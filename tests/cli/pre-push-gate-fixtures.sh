#!/bin/sh
# shellcheck disable=SC1091
# shellcheck source=tests/cli/git-env-fixtures.sh
. "$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)/git-env-fixtures.sh"
# The base anchors policy checks; the candidate must pass its own contracts
# and judge its own pushed tree. Every verdict uses the real adapter boundary.
set -u

ADAPTER=$(CDPATH='' cd -- "$(dirname -- "$0")/../../scripts" && pwd)/pre-push-gate.sh
ADAPTER=${OMP_KIT_PRE_PUSH_ADAPTER:-$ADAPTER}
KITREPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
REPO_TMP=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)/var/agent-tmp
mkdir -p "$REPO_TMP"
# shellcheck source=scripts/kitlib-tmp.sh
. "$REPO_TMP/../../scripts/kitlib-tmp.sh"
# shellcheck source=scripts/kitlib-proc.sh
. "$KITREPO/scripts/kitlib-proc.sh"
printenv TMPDIR >/dev/null || KITLIB_TMP_ROOT=$REPO_TMP
kitlib_tmp TMP pre-push-gate-test || exit 1
# Product reports use physical paths; preserve exact path comparisons through macOS /var aliases.
TMP=$(CDPATH='' cd -- "$TMP" && pwd -P) || exit 1
unset FULL_SUITE_VERDICT_CACHE_DIR
# GATESPEED1: the full suite now gates the release by default. These cases exercise the in-push
# runner, which stays available, so they opt in; DEFER1 below covers the default.
export PRE_PUSH_FULL_SUITE=push
# Tiny adapter fixtures run one file at a time, including on shared hosts and ovnfs.
export FULL_SUITE_JOBS=1
export XDG_CONFIG_HOME="$TMP/xdg-config"
export XDG_STATE_HOME="$TMP/xdg-state"

pass=0
fail=0

# Fixture repositories exercise the adapter, not hooks inherited from the host's Git template.
# The immutable anchor needs its real bounded executor. These are declared
# fixture dependencies, copied once; they are not fixture verdicts.
carry_suite_executor() {
	if [ -f "$1/scripts/suite-metrics.py" ] && [ -f "$1/scripts/suite-hermetic-env.sh" ] && [ -f "$1/scripts/fixed-env.sh" ] \
		&& [ -f "$1/scripts/kitlib_run.py" ] && [ -f "$1/scripts/kitlib_tmp.py" ] && [ -f "$1/scripts/pysafe.py" ]; then
		return 0
	fi
	python3 -B - "$KITREPO/scripts" "$1/scripts" <<'PY'
from pathlib import Path
import sys
source, destination = Path(sys.argv[1]), sys.argv[2]
sys.path.insert(0, str(source))
import kitlib_run
import pysafe
def main():
    names = ("suite-metrics.py", "suite-hermetic-env.sh", "fixed-env.sh", "kitlib_run.py", "kitlib_tmp.py", "pysafe.py")
    result = kitlib_run.run(["cp", *[str(source / name) for name in names], destination], deadline_s=30)
    sys.stdout.buffer.write(result.stdout)
    sys.stderr.buffer.write(result.stderr)
    if result.rc is None or result.timed_out or result.killed or result.truncated:
        return 125
    return result.rc
pysafe.run_main(main)
PY
}

create_checker_test_stubs() {
	repo=$1
	failing_test=${2:-}
	mkdir -p "$repo/tests/cli"
	for checker_test in publishability.test.sh doc-drift.test.sh derived-check.test.sh dispatch-check.test.sh br-shim.test.sh public-files.test.sh commit-msg-bead.test.sh check-pushed-beads.test.sh release-train.test.sh check-staged-br-init.test.sh full-suite-verdict-incomplete.test.sh pre-push-gate.test.sh; do
		test_path="$repo/tests/cli/$checker_test"
		if [ "$checker_test" = "$failing_test" ]; then
			printf '#!/bin/sh\nprintf "CHECKER-FAIL: %s\\n" >&2\nexit 7\n' "$checker_test" > "$test_path"
		else
			printf '#!/bin/sh\nprintf "CHECKER-PASS: %s\\n"\n' "$checker_test" > "$test_path"
		fi
	done
	carry_suite_executor "$repo"
}

# Build the expensive, path-independent fixture once in the owning shell, not
# inside mkrepo's command substitution. Clonefile copies retain independent
# Git indexes, configs and working files; ordinary recursive copies do too on
# filesystems without clonefile. Never hardlink mutable fixture files.
FIXTURE_COPY=-R
if cp -c "$KITREPO/scripts/pysafe.py" "$TMP/clonefile-probe" 2>/dev/null; then
	FIXTURE_COPY=-cR
fi
copy_fixture() {
	mkdir -p "$2" || return 1
	cp "$FIXTURE_COPY" "$1/." "$2"
}
REPO_SEED="$TMP/repo-seed"
mkdir -p "$REPO_SEED/scripts" "$REPO_SEED/var/agent-tmp"
git -C "$REPO_SEED" init --template= -q
git -C "$REPO_SEED" config user.email "test@example.invalid"
git -C "$REPO_SEED" config user.name "worker-1"
printf '#!/usr/bin/env python3\nimport sys\nsys.exit(0)\n' > "$REPO_SEED/scripts/regexploit-gate.py"
create_checker_test_stubs "$REPO_SEED"


mkrepo() {
	name=$1
	base_body=$2
	failing_test=${4:-}
	head_body=${3:-$base_body}
	fixture_value=${5:-}
	head_failing_checker=${6:-}
	head_verdict_body=${7:-}
	repo="$TMP/$name"
	rm -rf "$repo"
	copy_fixture "$REPO_SEED" "$repo" || exit 1
	printf '#!/bin/sh\n%s\n' "$base_body" > "$repo/scripts/fresh-gate.sh"
	if [ -n "$failing_test" ]; then
		create_checker_test_stubs "$repo" "$failing_test"
	fi
	if [ -n "$fixture_value" ]; then
		printf '%s\n' "$fixture_value" > "$repo/tests/cli/runner-fixture-value"
	fi
	git -C "$repo" add -A
	git -C "$repo" commit -qm "[test] base gate"
	printf '#!/bin/sh\n# Pushed fixture revision.\n%s\n' "$head_body" > "$repo/scripts/fresh-gate.sh"
	if [ -n "$head_failing_checker" ]; then
		create_checker_test_stubs "$repo" "$head_failing_checker"
	fi
	if [ -n "$head_verdict_body" ]; then
		printf '#!/bin/sh\n%s\n' "$head_verdict_body" > "$repo/scripts/full-suite-verdict.sh"
	fi
	git -C "$repo" add -A
	git -C "$repo" commit -qm "[test] head gate"
	printf '%s' "$repo"
}

run_adapter() {
	repo=$1
	base=$(git -C "$repo" rev-parse HEAD~1)
	head=$(git -C "$repo" rev-parse HEAD)
	printf 'refs/heads/main %s refs/heads/main %s\n' "$head" "$base" | (cd -- "$repo" && GIT_DIR="$repo/.git" GIT_WORK_TREE="$repo" sh "$ADAPTER" > "$TMP/out" 2>&1)
	printf '%s' "$?"
}
if [ "${OMP_KIT_CHECKER_CONTRACT_DRIFT_PROBE:-0}" = 1 ]; then
	repo=$(mkrepo checker-contract 'echo BASE-GATE')
	rc=$(run_adapter "$repo")
	out=$(cat "$TMP/out")
	if [ "$rc" = "0" ] && printf '%s' "$out" | grep -Fq 'GREEN checker-contract check-staged-br-init.test.sh'; then
		printf 'checker-contract fixture control PASS\n'
		exit 0
	fi
	printf '%s\n' "$out"
	exit 1
fi

# RUNFROMTREE1: the candidate judge evaluates a real fixture input that the
# incumbent judge did not check. A refusal must come from that check (23).
judge_closure() {
	input_root=${1:-$KITREPO}
	python3 -B - "$input_root/scripts/suite-metrics.py" <<'PY'
import ast, pathlib, sys
source = pathlib.Path(sys.argv[1]).read_text(encoding="utf-8")
for node in ast.parse(source).body:
    if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "JUDGING_FILES" for t in node.targets):
        names = ast.literal_eval(node.value)
        break
else:
    sys.exit(f"JUDGING_FILES is not a literal assignment in {sys.argv[1]}")
for name in names:
    print(name)
PY
}
judge_closure_resolves() {
	resolve_root=${1:-$KITREPO}
	resolve_file=${2:-$TMP/judge-closure}
	resolve_missing=""
	while IFS= read -r closure_name; do
		[ -f "$resolve_root/$closure_name" ] || resolve_missing="$resolve_missing $closure_name"
	done < "$resolve_file"
	if [ -n "$resolve_missing" ] || [ ! -s "$resolve_file" ]; then
		printf 'FAIL judge-closure-resolves: JUDGING_FILES names files absent from the repo:%s\n' "$resolve_missing"
		return 1
	fi
	return 0
}
carry_measurement() {
	measure_root=${1:-$KITREPO}
	mdir=$2
	msub=${3:-scripts}
	if [ "$measure_root" = "$KITREPO" ] && [ "$msub" = scripts ] && [ -n "${MEASUREMENT_SEED:-}" ]; then
		copy_fixture "$MEASUREMENT_SEED" "$mdir"
		return $?
	fi
	measure_closure="$TMP/judge-closure-carry"
	judge_closure "$measure_root" > "$measure_closure" || return 1
	judge_closure_resolves "$measure_root" "$measure_closure" || return 1
	while IFS= read -r closure_name; do
		case "$closure_name" in
			scripts/*) closure_dest="$mdir/$msub/${closure_name#scripts/}" ;;
			*) closure_dest="$mdir/$closure_name" ;;
		esac
		mkdir -p "${closure_dest%/*}" || return 1
		cp "$measure_root/$closure_name" "$closure_dest" || return 1
	done < "$measure_closure"
}
# Snapshot only the production judging closure; foreign-root and relocated
# closure probes still exercise the resolver/copier above without this cache.
MEASUREMENT_SEED=
carry_measurement "$KITREPO" "$TMP/measurement-seed" || exit 1
MEASUREMENT_SEED="$TMP/measurement-seed"
verdictcache() {
	repo=$1
	role=${2:-main}
	cache=${3:-}
	tree=$(git -C "$repo" rev-parse "HEAD^{tree}")
	if [ -n "$cache" ]; then
		"$repo/scripts/full-suite-verdict-store.py" path --repo "$repo" --cache-dir "$cache" \
			--tree "$tree" --role "$role" --judge-root "$repo"
	else
		"$repo/scripts/full-suite-verdict-store.py" path --repo "$repo" --tree "$tree" \
			--role "$role" --judge-root "$repo"
	fi
}
candidate_fixture_gate="fixture_archive=
while [ \"\$#\" -gt 0 ]; do
	case \"\$1\" in
		--archive-dir) fixture_archive=\$2; shift 2 ;;
		*) shift ;;
	esac
done
fixture_value=
IFS= read -r fixture_value < \"\$fixture_archive/tests/cli/runner-fixture-value\"
if [ \"\$fixture_value\" != healthy ]; then
	printf 'RUNFROMTREE-FIXTURE-REJECTED: %s\n' \"\$fixture_value\" >&2
	exit 23
fi"

# Opt-in measurement at the real Git transport boundary. Each sample publishes
# a new commit; no force, reset, reused verdict or synthetic adapter invocation.
latency_pushes() {
	for push_kind in ordinary gate; do
		repo=$(mkrepo "latency-$push_kind" "$candidate_fixture_gate
printf 'LATENCY-POLICY-CHECK\n'" "$candidate_fixture_gate
printf 'LATENCY-POLICY-CHECK\n'" "" healthy)
		remote="$repo.origin.git"
		git init --template= -q --bare --initial-branch=main "$remote" || return 1
		git -C "$repo" remote add origin "$remote" || return 1
		git -C "$repo" push -q origin HEAD:refs/heads/main || return 1
		mkdir -p "$repo/.git/hooks"
		cp "$ADAPTER" "$repo/.git/hooks/pre-push"
		chmod +x "$repo/.git/hooks/pre-push"
		git -C "$repo" config core.hooksPath "$repo/.git/hooks"
		sample=1
		while [ "$sample" -le 5 ]; do
			if [ "$push_kind" = gate ]; then
				printf '# measured revision %s\n' "$sample" >>"$repo/scripts/fresh-gate.sh"
				push_path=scripts/fresh-gate.sh
			else
				printf 'measured revision %s\n' "$sample" >"$repo/ordinary.txt"
				push_path=ordinary.txt
			fi
			git -C "$repo" add -- "$push_path" || return 1
			git -C "$repo" commit -qm "[test] latency $push_kind $sample" || return 1
			python3 -B - "$KITREPO/scripts" "$repo" "$push_kind" "$sample" <<'PY'
import os, sys, time
helpers, repo, kind, sample = sys.argv[1:]
sys.path.insert(0, helpers)
import kitlib_run
start_load = os.getloadavg()
start = time.monotonic()
result = kitlib_run.run(["git", "-C", repo, "push", "origin", "HEAD:refs/heads/main"], deadline_s=120)
elapsed = time.monotonic() - start
sys.stdout.buffer.write(result.stdout)
sys.stdout.buffer.write(result.stderr)
sys.stdout.flush()
base_runs = result.stdout.count(b"== fresh-gate role=base")
print(f"LATENCY kind={kind} sample={sample} elapsed_s={elapsed:.6f} "
      f"rc={result.rc} base_runs={base_runs} load_start={start_load} load_end={os.getloadavg()}")
sys.exit(125 if result.timed_out or result.killed or result.truncated or result.rc is None else result.rc)
PY
			latency_rc=$?
			[ "$latency_rc" = 0 ] || return "$latency_rc"
			sample=$((sample + 1))
		done
	done
}
# Scenario families mutate only their own fixture root; execute them independently.
adapter_cases() {
# GATE1-B: a candidate replaces fresh-gate with exit 0. The committed base
# must still judge candidate data, through a real local push to a bare origin.
for fixture_value in broken healthy; do
	repo=$(mkrepo "base-policy-$fixture_value" "$candidate_fixture_gate
printf 'BASE-POLICY-CHECK\n'" 'exit 0' "" "$fixture_value")
	base=$(git -C "$repo" rev-parse HEAD~1)
	head=$(git -C "$repo" rev-parse HEAD)
	remote="$repo.origin.git"
	git init --template= -q --bare --initial-branch=main "$remote"
	git -C "$repo" remote add origin "$remote"
	git -C "$repo" push -q origin "$base:refs/heads/main" || exit 1
	git -C "$repo" config core.hooksPath "$repo/.git/hooks"
	mkdir -p "$repo/.git/hooks"
	cp "$ADAPTER" "$repo/.git/hooks/pre-push"
	chmod +x "$repo/.git/hooks/pre-push"
	git -C "$repo" push origin HEAD:refs/heads/main >"$TMP/base-policy-$fixture_value.out" 2>&1
	push_rc=$?
	remote_after=$(git --git-dir="$remote" rev-parse refs/heads/main)
	if [ "$fixture_value" = broken ] && [ "$push_rc" != 0 ] && [ "$remote_after" = "$base" ] \
		&& grep -Fq 'RUNFROMTREE-FIXTURE-REJECTED: broken' "$TMP/base-policy-$fixture_value.out"; then
		pass=$((pass + 1))
		printf 'PASS base-policy-exit-zero-refused: push rc=%s; base gate rc=23; origin unchanged\n' "$push_rc"
	elif [ "$fixture_value" = healthy ] && [ "$push_rc" = 0 ] && [ "$remote_after" = "$head" ] \
		&& grep -Fq BASE-POLICY-CHECK "$TMP/base-policy-$fixture_value.out"; then
		pass=$((pass + 1))
		printf 'PASS base-policy-exit-zero-control: push rc=0; base step ran; origin advanced\n'
	else
		fail=$((fail + 1))
		printf 'FAIL base-policy-%s: push_rc=%s base=%s head=%s remote=%s out<<<%s>>>\n' \
			"$fixture_value" "$push_rc" "$base" "$head" "$remote_after" "$(cat "$TMP/base-policy-$fixture_value.out")"
	fi
done

# The unchanged candidate policy still runs, but an ordinary push pays once.
repo=$(mkrepo ordinary-policy "$candidate_fixture_gate
printf 'ORDINARY-POLICY-CHECK\n'" "" "" healthy)
printf 'ordinary change\n' >"$repo/ordinary.txt"
git -C "$repo" add -- ordinary.txt
git -C "$repo" commit -qm '[test] ordinary fixture change'
rc=$(run_adapter "$repo")
policy_runs=$(grep -Fc ORDINARY-POLICY-CHECK "$TMP/out")
if [ "$rc" = 0 ] && [ "$policy_runs" = 1 ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1))
	printf 'FAIL ordinary-policy-once: rc=%s policy_runs=%s <<<%s>>>\n' "$rc" "$policy_runs" "$(cat "$TMP/out")"
fi

# A helper-only edit cannot remove the predecessor's judging pass.
for gate_helper in scripts/check-example.sh scripts/kitlib_run.py scripts/readme-check.ts src/kitlib/run.ts tests/cli/helper.sh; do
	repo=$(mkrepo "helper-${gate_helper##*/}" "$candidate_fixture_gate" "" "" broken)
	mkdir -p "$repo/${gate_helper%/*}"
	printf '# helper revision\n' >"$repo/$gate_helper"
	git -C "$repo" add -- "$gate_helper"
	git -C "$repo" commit -qm '[test] change only judging helper'
	rc=$(run_adapter "$repo")
	if [ "$rc" = 23 ] && grep -Fq '== fresh-gate role=base' "$TMP/out" \
		&& grep -Fq 'RUNFROMTREE-FIXTURE-REJECTED: broken' "$TMP/out"; then
		pass=$((pass + 1))
	else
		fail=$((fail + 1))
		printf 'FAIL base-policy-helper %s: rc=%s <<<%s>>>\n' "$gate_helper" "$rc" "$(cat "$TMP/out")"
	fi
done
# Git's rename detection must not hide the removed executable input behind a
# non-gate destination name (the last fixture above carries tests/cli/helper.sh).
git -C "$repo" mv -- tests/cli/helper.sh ordinary.txt
git -C "$repo" commit -qm '[test] move judging helper outside its input tree'
rc=$(run_adapter "$repo")
if [ "$rc" = 23 ] && grep -Fq '== fresh-gate role=base' "$TMP/out"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1))
	printf 'FAIL base-policy-renamed-helper: rc=%s <<<%s>>>\n' "$rc" "$(cat "$TMP/out")"
fi

# GATESPEED1 (ompkit-774u.71): the candidate pass skips the base pass's GREEN files only when the
# candidate's judging files hash to the judge the base pass recorded for this exact tree.
# shellcheck disable=SC2016 # the fixture gate body expands when the gate runs it, not here
reuse_gate='commit=; archive=
while [ "$#" -gt 0 ]; do case "$1" in --commit) commit=$2; shift 2 ;; --archive-dir) archive=$2; shift 2 ;; *) shift ;; esac; done
case "${FRESH_GATE_PASSED_OUT:-}" in
	*/base-focused-passed.txt)
		judge=$(cat "$archive/judge-under-test")
		[ "$judge" = same ] && judge=$(python3 -B "$archive/scripts/suite-metrics.py" identity --root "$archive" --scope focused)
		printf "tree %s\njudge %s\nruntime r\ntests/cli/reused.test.ts\n" "$(git -C "$FRESH_GATE_REPO" rev-parse "$commit^{tree}")" "$judge" >"$FRESH_GATE_PASSED_OUT" ;;
	*) if grep -Fqx tests/cli/reused.test.ts "${FRESH_GATE_PASSED_IN:-/dev/null}"; then echo CANDIDATE-SKIPS-REUSED; else echo CANDIDATE-RUNS-REUSED; fi ;;
esac'
for judge_case in same different; do
	repo=$(mkrepo "base-reuse-$judge_case" "$reuse_gate" "$reuse_gate" "" healthy)
	for judged in $(python3 -B -c 'import runpy, sys; print(" ".join(runpy.run_path(sys.argv[1])["JUDGING_FILES"]))' "$KITREPO/scripts/suite-metrics.py"); do
		[ "$judged" = scripts/fresh-gate.sh ] && continue  # the fixture gate above stays the runner
		mkdir -p "$repo/${judged%/*}" && cp "$KITREPO/$judged" "$repo/$judged"
	done
	printf '%s\n' "$judge_case" >"$repo/judge-under-test"
	git -C "$repo" add -A && git -C "$repo" commit -qm "[test] judging files, judge $judge_case"
	rc=$(run_adapter "$repo")
	# GATEBASE-NOTES1/GATEATTR1: rc 75 is the adapter's own SKIP (here: `SKIP push-identity: checker
	# absent from base archive`). Counting it as a failure made this suite red in every environment
	# without the archived checker - which is the land gate's own run - so the candidate was refused
	# for a skip. Print the skip, count it as neither pass nor fail, and keep the assertion for the
	# environments where the adapter can judge.
	if [ "$rc" = 75 ]; then
		skip_case "base-reuse-$judge_case"
		continue
	fi
	want=CANDIDATE-RUNS-REUSED
	[ "$judge_case" = same ] && want=CANDIDATE-SKIPS-REUSED
	if [ "$rc" = 0 ] && grep -Fq '== fresh-gate role=base' "$TMP/out" && grep -Fqx "$want" "$TMP/out"; then
		pass=$((pass + 1))
	else
		fail=$((fail + 1)); printf 'FAIL base-reuse-%s: rc=%s want=%s <<<%s>>>\n' "$judge_case" "$rc" "$want" "$(cat "$TMP/out")"
	fi
done

repo=$(mkrepo candidate-runner-refuses 'exit 0' "$candidate_fixture_gate" "" broken)
rc=$(run_adapter "$repo")
if [ "$rc" = 23 ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL candidate-runner-must-refuse-fixture: rc=%s (want 23)\n' "$rc"
fi
repo=$(mkrepo candidate-runner-control 'exit 0' "$candidate_fixture_gate" "" healthy)
rc=$(run_adapter "$repo")
if [ "$rc" = 0 ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL candidate-runner-fixed-fixture: rc=%s\n' "$rc"
fi
# A candidate checker contract must pass before its judge is used; the base
# contract is healthy here, so checking only the base silently admits this.
repo=$(mkrepo candidate-contract-refuses 'exit 0' 'exit 0' "" "" publishability.test.sh)
rc=$(run_adapter "$repo")
if [ "$rc" = 7 ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL candidate-contract-must-refuse: rc=%s (want 7)\n' "$rc"
fi

 # 1a. the installed archive gate binds its run ledger to the pushing checkout,
 # not the temporary exact-commit export (which has no .git directory).
 # shellcheck disable=SC2016
repo=$(mkrepo ledger-bound 'mkdir -p "$(dirname "$FRESH_GATE_LEDGER")"; printf "%s\n" "$FRESH_GATE_LEDGER" > "$FRESH_GATE_LEDGER.probe"')
rc=$(run_adapter "$repo")
ledger_probe="$repo/.git/omp-kit/fresh-gate-runs.jsonl.probe"
if [ "$rc" = "0" ] && [ -s "$ledger_probe" ] && [ "$(cat "$ledger_probe")" = "$repo/.git/omp-kit/fresh-gate-runs.jsonl" ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL ledger-binding: rc=%s probe=%s out<<<%s>>>\n' "$rc" "$(cat "$ledger_probe" 2>/dev/null || true)" "$(cat "$TMP/out")"
fi


# 2a. fixture identity writes from the gate must not reach the hook repository.
fixture="$TMP/git-env-fixture"
mkdir -p "$fixture"
git -C "$fixture" init --template= -q
git -C "$fixture" config user.name "Sentinel"
repo=$(mkrepo scrub-git-env "git -C $fixture config user.name 'Fixture Identity'")
rc=$(run_adapter "$repo")
hook_name=$(git -C "$repo" config --local user.name)
fixture_name=$(git -C "$fixture" config --local user.name)
if [ "$rc" = "0" ] && [ "$hook_name" = "worker-1" ] && [ "$fixture_name" = "Fixture Identity" ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL scrub-git-env: rc=%s hook=%s fixture=%s out<<<%s>>>\n' "$rc" "$hook_name" "$fixture_name" "$(cat "$TMP/out")"
fi

# 3. planted: a commit built on base B that deletes lines added at B+1 is
# refused, naming the commit that added them
stalerepo="$TMP/stale"
rm -rf "$stalerepo"
copy_fixture "$REPO_SEED" "$stalerepo" || exit 1
mkdir -p "$stalerepo/src"
cp "$KITREPO/src/land-guard.ts" "$stalerepo/src/land-guard.ts"
printf '#!/bin/sh\nexit 0\n' > "$stalerepo/scripts/fresh-gate.sh"
chmod +x "$stalerepo/scripts/fresh-gate.sh"
printf 'one\n' > "$stalerepo/f.ts"
git -C "$stalerepo" add -A
git -C "$stalerepo" commit -qm "[test] base B"
base=$(git -C "$stalerepo" rev-parse HEAD)
printf 'one\ntwo added at B+1\n' > "$stalerepo/f.ts"
git -C "$stalerepo" add -A
git -C "$stalerepo" commit -qm "[test] B+1 adds line two"
tip=$(git -C "$stalerepo" rev-parse HEAD)
git -C "$stalerepo" checkout -q "$base"
printf 'one\nmine without line two\n' > "$stalerepo/f.ts"
git -C "$stalerepo" add -A
git -C "$stalerepo" commit -qm "[test] stale candidate"
candidate=$(git -C "$stalerepo" rev-parse HEAD)
printf 'refs/heads/main %s refs/heads/main %s\n' "$candidate" "$tip" | (cd -- "$stalerepo" && sh "$ADAPTER" > "$TMP/out" 2>&1)
rc=$?
if [ "$rc" != "0" ] && grep -q "stale deletion from $tip" "$TMP/out"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL stale-refused: rc=%s out<<<%s>>>\n' "$rc" "$(cat "$TMP/out")"
fi

# 4. control: the same candidate rebased onto the tip passes
git -C "$stalerepo" checkout -q "$tip"
printf 'one\ntwo added at B+1\nmine on top\n' > "$stalerepo/f.ts"
git -C "$stalerepo" add -A
git -C "$stalerepo" commit -qm "[test] fresh candidate"
fresh=$(git -C "$stalerepo" rev-parse HEAD)
printf 'refs/heads/main %s refs/heads/main %s\n' "$fresh" "$tip" | (cd -- "$stalerepo" && sh "$ADAPTER" > "$TMP/out" 2>&1)
rc=$?
if [ "$rc" = "0" ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL fresh-passes: rc=%s out<<<%s>>>\n' "$rc" "$(cat "$TMP/out")"
fi

# 5. every checker contract is invoked from the base archive and blocks on failure
for checker_test in publishability.test.sh doc-drift.test.sh derived-check.test.sh dispatch-check.test.sh br-shim.test.sh public-files.test.sh commit-msg-bead.test.sh check-pushed-beads.test.sh; do
	repo=$(mkrepo "checker-$checker_test" 'echo BASE-GATE' "" "$checker_test")
	rc=$(run_adapter "$repo")
	out=$(cat "$TMP/out")
	if [ "$rc" = "7" ] && printf '%s' "$out" | grep -q "CHECKER-FAIL: $checker_test"; then
		pass=$((pass + 1))
	else
		fail=$((fail + 1)); printf 'FAIL checker-contract-%s: rc=%s out<<<%s>>>\n' "$checker_test" "$rc" "$out"
	fi
done

# 6. planted: base archive carrying a failing doc-drift checker refuses, naming the surface
driftrepo="$TMP/drift"
rm -rf "$driftrepo"
copy_fixture "$REPO_SEED" "$driftrepo" || exit 1
printf '#!/bin/sh\nexit 0\n' > "$driftrepo/scripts/fresh-gate.sh"
printf '#!/bin/sh\nprintf "doc-drift: serve|flag:--port\\n" >&2\nexit 1\n' > "$driftrepo/scripts/doc-drift-check.sh"
git -C "$driftrepo" add -A
git -C "$driftrepo" commit -qm "[test] base with failing drift checker"
printf '#!/bin/sh\n# head gate\nexit 0\n' > "$driftrepo/scripts/fresh-gate.sh"
git -C "$driftrepo" add -A
git -C "$driftrepo" commit -qm "[test] head"
driftbase=$(git -C "$driftrepo" rev-parse HEAD~1)
drifthead=$(git -C "$driftrepo" rev-parse HEAD)
printf 'refs/heads/main %s refs/heads/main %s\n' "$drifthead" "$driftbase" | (cd -- "$driftrepo" && sh "$ADAPTER" > "$TMP/out" 2>&1)
rc=$?
if [ "$rc" != "0" ] && grep -q "RED doc-drift" "$TMP/out" && grep -q "serve|flag:--port" "$TMP/out"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL drift-wired-refuses: rc=%s out<<<%s>>>\n' "$rc" "$(cat "$TMP/out")"
fi

# 7. control: a base archive with a passing doc-drift checker lets the push through
printf '#!/bin/sh\nexit 0\n' > "$driftrepo/scripts/doc-drift-check.sh"
git -C "$driftrepo" add -A
git -C "$driftrepo" commit -qm "[test] base with passing drift checker"
printf '#!/bin/sh\nexit 0\n' > "$driftrepo/scripts/fresh-gate.sh"
git -C "$driftrepo" add -A
git -C "$driftrepo" commit -qm "[test] head over passing drift base"
driftbase2=$(git -C "$driftrepo" rev-parse HEAD~1)
drifthead2=$(git -C "$driftrepo" rev-parse HEAD)
printf 'refs/heads/main %s refs/heads/main %s\n' "$drifthead2" "$driftbase2" | (cd -- "$driftrepo" && sh "$ADAPTER" > "$TMP/out" 2>&1)
rc=$?
if [ "$rc" = "0" ] && grep -q "GREEN doc-drift" "$TMP/out"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL drift-wired-passes: rc=%s out<<<%s>>>\n' "$rc" "$(cat "$TMP/out")"
fi

# 8. A red former contract does not prevent a passing candidate repair.
g2="$TMP/g2base"
rm -rf "$g2"
copy_fixture "$REPO_SEED" "$g2" || exit 1
printf '#!/bin/sh\nexit 0\n' > "$g2/scripts/fresh-gate.sh"
create_checker_test_stubs "$g2" "br-shim.test.sh"
git -C "$g2" add -A
git -C "$g2" commit -qm "[test] base with red br-shim contract"
printf '#!/bin/sh\nprintf "CHECKER-PASS: br-shim.test.sh\\n"\n' > "$g2/tests/cli/br-shim.test.sh"
git -C "$g2" add -A
git -C "$g2" commit -qm "[test] head fixes br-shim contract"
g2base=$(git -C "$g2" rev-parse HEAD~1)
g2head=$(git -C "$g2" rev-parse HEAD)
printf 'refs/heads/main %s refs/heads/main %s\n' "$g2head" "$g2base" | (cd -- "$g2" && sh "$ADAPTER" > "$TMP/out" 2>&1)
rc=$?
if [ "$rc" = "0" ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL base-red-accepts-fix: rc=%s out<<<%s>>>\n' "$rc" "$(cat "$TMP/out")"
fi

# 9. GATE2 row B: base-red contract plus a still-red candidate is refused, never accepted
printf '#!/bin/sh\nexit 0\n' > "$g2/scripts/fresh-gate.sh"
printf '#!/bin/sh\nprintf "CHECKER-FAIL: br-shim.test.sh\\n" >&2\nexit 7\n' > "$g2/tests/cli/br-shim.test.sh"
git -C "$g2" add -A
git -C "$g2" commit -qm "[test] head still red"
g2head2=$(git -C "$g2" rev-parse HEAD)
printf 'refs/heads/main %s refs/heads/main %s\n' "$g2head2" "$g2base" | (cd -- "$g2" && sh "$ADAPTER" > "$TMP/out" 2>&1)
rc=$?
if [ "$rc" = "7" ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL base-red-refuses-still-red: rc=%s out<<<%s>>>\n' "$rc" "$(cat "$TMP/out")"
fi

# 10. GATE2 row C: green base plus a candidate that adds a vulnerable regex is refused by the base gate scripts judging the candidate tree
g3="$TMP/g3base"
rm -rf "$g3"
copy_fixture "$REPO_SEED" "$g3" || exit 1
printf '#!/bin/sh\nexit 0\n' > "$g3/scripts/fresh-gate.sh"
cat > "$g3/scripts/regexploit-gate.py" <<'PYEOF'
#!/usr/bin/env python3
import subprocess, sys
args = sys.argv[1:]
head = args[args.index("--head") + 1] if "--head" in args else "HEAD"
base = args[args.index("--base") + 1] if "--base" in args else None
changed = subprocess.run(["git", "diff-tree", "--root", "--no-commit-id", "--name-only", "-r", base, head] if base else ["git", "ls-tree", "-r", "--name-only", head], capture_output=True, text=True).stdout.split()
bad = [p for p in changed if p.endswith(".ts") and "(a+)+b" in subprocess.run(["git", "show", f"{head}:{p}"], capture_output=True, text=True).stdout]
print("vulnerable: " + ", ".join(bad) if bad else "clean")
sys.exit(1 if bad else 0)
PYEOF
git -C "$g3" add -A
git -C "$g3" commit -qm "[test] green base"
printf 'const ok = /(a+)+b/.test(source);\n' > "$g3/evil.ts"
git -C "$g3" add -A
git -C "$g3" commit -qm "[test] head adds vulnerable regex"
g3base=$(git -C "$g3" rev-parse HEAD~1)
g3head=$(git -C "$g3" rev-parse HEAD)
printf 'refs/heads/main %s refs/heads/main %s\n' "$g3head" "$g3base" | (cd -- "$g3" && sh "$ADAPTER" > "$TMP/out" 2>&1)
rc=$?
if [ "$rc" != "0" ] && grep -q "vulnerable: evil.ts" "$TMP/out"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL green-base-refuses-break: rc=%s out<<<%s>>>\n' "$rc" "$(cat "$TMP/out")"
fi

}

routing_cases() {
# 5. planted: a scratch remote ref exports the budget skip; a main ref does not.
# The stub gate echoes the skip value so routing is proven without timing.
run_adapter_ref() {
	repo=$1
	remote=$2
	base=$(git -C "$repo" rev-parse HEAD~1)
	head=$(git -C "$repo" rev-parse HEAD)
	printf 'refs/heads/perf %s %s %s\n' "$head" "$remote" "$base" | (cd -- "$repo" && sh "$ADAPTER" > "$TMP/out" 2>&1)
	printf '%s' "$?"
}
s4="$TMP/skiproute"
rm -rf "$s4"
copy_fixture "$REPO_SEED" "$s4" || exit 1
printf "#!/bin/sh\nprintf \"SKIPVAL=%%s\\\\n\" \"\$FRESH_GATE_SKIP_REGEX\"\n" > "$s4/scripts/fresh-gate.sh"
git -C "$s4" add -A
git -C "$s4" commit -qm "[test] skip routing base"
git -C "$s4" commit -qm "[test] skip routing head" --allow-empty
rc=$(run_adapter_ref "$s4" "refs/heads/scratch/x")
out=$(cat "$TMP/out")
if [ "$rc" = "0" ] && printf '%s' "$out" | grep -q "SKIPVAL=scratch measurement ref; main pushes still judged"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL scratch-exports-skip: rc=%s out<<<%s>>>\n' "$rc" "$out"
fi
rc=$(run_adapter_ref "$s4" "refs/heads/main")
out=$(cat "$TMP/out")
if [ "$rc" = "0" ] && printf '%s' "$out" | grep -q "SKIPVAL=$" && ! printf '%s' "$out" | grep -q "scratch measurement ref"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL main-no-skip: rc=%s out<<<%s>>>\n' "$rc" "$out"
fi

# ompkit-fp72.40: the gate removes its archive extracts on green; on red it keeps exactly one dir
# holding .owner and gate.log (the failing output), and keeps its exit code. An `exec` into the
# last step replaced the shell owning the EXIT trap, so every push leaked its extract.
leftover() { find "$1/var/agent-tmp" -maxdepth 1 -name 'pre-push-gate*' | wc -l | tr -d ' '; }
repo=$(mkrepo cleangreen 'echo BASE-GATE')
rc=$(run_adapter "$repo")
if [ "$rc" = "0" ] && [ "$(leftover "$repo")" = "0" ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL green-leaves-no-extract: rc=%s leftover=%s\n' "$rc" "$(leftover "$repo")"
fi
repo=$(mkrepo cleanred 'echo BASE-GATE-FAIL; exit 5')
rc=$(run_adapter "$repo")
kept=$(find "$repo/var/agent-tmp" -maxdepth 1 -name 'pre-push-gate.*' ! -name 'pre-push-gate-base.*')
files=$( [ -n "$kept" ] && (cd "$kept" && find . ! -type d | sort | tr '\n' ' ') )
if [ "$rc" = "5" ] && [ "$(leftover "$repo")" = "1" ] && [ "$files" = "./.owner ./gate.log " ] && grep -q 'BASE-GATE-FAIL' "$kept/gate.log"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL red-keeps-only-log-and-rc: rc=%s leftover=%s files=<%s>\n' "$rc" "$(leftover "$repo")" "$files"
fi
# ompkit-fp72.40: a red before fresh-gate (an early checker) also keeps exactly its log and its
# exit code, and fresh-gate never runs after it.
repo=$(mkrepo earlyred 'echo FRESH-GATE-RAN' "" publishability.test.sh)
rc=$(run_adapter "$repo")
kept=$(find "$repo/var/agent-tmp" -maxdepth 1 -name 'pre-push-gate.*' ! -name 'pre-push-gate-base.*')
files=$( [ -n "$kept" ] && (cd "$kept" && find . ! -type d | sort | tr '\n' ' ') )
if [ "$rc" = "7" ] && [ "$(leftover "$repo")" = "1" ] && [ "$files" = "./.owner ./gate.log " ] \
	&& grep -q 'RED checker-contract publishability.test.sh' "$kept/gate.log" && ! grep -q 'FRESH-GATE-RAN' "$kept/gate.log"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL early-red-keeps-log-and-rc: rc=%s leftover=%s files=<%s>\n' "$rc" "$(leftover "$repo")" "$files"
fi
# ompkit-fp72.40: a step that fails without an explicit exit (the regexploit gate) still stops the
# push: set -e must hold inside the logged body (POSIX drops it inside an AND-OR list).
printf '#!/usr/bin/env python3\nimport sys\nprint("REGEXPLOIT-RED")\nsys.exit(3)\n' > "$TMP/regexploit-red.py"
repo=$(mkrepo setered 'echo FRESH-GATE-RAN')
git -C "$repo" checkout -q HEAD~1
cp "$TMP/regexploit-red.py" "$repo/scripts/regexploit-gate.py"
git -C "$repo" commit -qam "[test] base regexploit red"
git -C "$repo" commit -q --allow-empty -m "[test] head"
rc=$(run_adapter "$repo")
out=$(cat "$TMP/out")
if [ "$rc" = "3" ] && printf '%s' "$out" | grep -q 'REGEXPLOIT-RED' && ! printf '%s' "$out" | grep -q 'FRESH-GATE-RAN'; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL set-e-holds-in-logged-body: rc=%s out<<<%s>>>\n' "$rc" "$out"
fi

# ompkit-fp72.40: a symlink inside the extract (a kit-update test fixture's prefix/bin/omp-kit link)
# kept its parent dirs non-empty, so cleanup that deleted only regular files left the whole tree.
repo=$(mkrepo cleansymlink "a=\$2; mkdir -p \"\$a/var/agent-tmp/kit-update-x/prefix/bin\"; ln -s ../releases/0.2.3/bin/omp-kit \"\$a/var/agent-tmp/kit-update-x/prefix/bin/omp-kit\"; echo BASE-GATE")
rc=$(run_adapter "$repo")
if [ "$rc" = "0" ] && [ "$(leftover "$repo")" = "0" ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL symlink-tree-leaves-no-extract: rc=%s leftover=%s\n' "$rc" "$(leftover "$repo")"
fi

# ompkit-fp72.40 planted negative: SIGKILL skips the trap, so the extract survives; it must carry an
# .owner naming the dead gate pid in a pid-named dir, and the real scratch reaper must judge it REAP.
repo=$(mkrepo killed "echo \$\$ > \"\$GATE_PIDFILE.tmp\" && mv \"\$GATE_PIDFILE.tmp\" \"\$GATE_PIDFILE\" || exit 1; exec sleep 30")
printf 'refs/heads/main %s refs/heads/main %s\n' "$(git -C "$repo" rev-parse HEAD)" "$(git -C "$repo" rev-parse HEAD~1)" > "$TMP/killed.in"
rm -f "$TMP/gate.pid"
( cd -- "$repo" && GATE_PIDFILE="$TMP/gate.pid" exec sh "$ADAPTER" ) < "$TMP/killed.in" > "$TMP/killed.out" 2>&1 &
apid=$!
i=0
while [ ! -s "$TMP/gate.pid" ] && [ "$i" -lt 300 ]; do sleep 0.1; i=$((i + 1)); done
kill -9 "$apid" 2>/dev/null
[ -s "$TMP/gate.pid" ] && kill -9 "$(cat "$TMP/gate.pid")" 2>/dev/null
wait "$apid" 2>/dev/null
verdicts=""
for owned in "$repo"/var/agent-tmp/pre-push-gate."$apid".* "$repo"/var/agent-tmp/pre-push-gate-base."$apid".*; do
	[ -d "$owned" ] || { verdicts="$verdicts missing"; continue; }
	grep -qx "pid=$apid" "$owned/.owner" || { verdicts="$verdicts no-owner-pid"; continue; }
	v=$(OMP_KIT_SCRATCH_ROOTS="$repo/var/agent-tmp" bun "$KITREPO/src/cli.ts" scratch plan --json 2>>"$TMP/plan.err" | jq -r --arg d "$owned" '[.. | objects | select(.dir? == $d) | .action] | first // "absent"')
	verdicts="$verdicts $v"
done
if [ -s "$TMP/gate.pid" ] && [ "$verdicts" = " REAP REAP" ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL killed-gate-extract-reapable: verdicts=%s plan-stderr<<<%s>>> out<<<%s>>>\n' "$verdicts" "$(cat "$TMP/plan.err" 2>/dev/null)" "$(cat "$TMP/killed.out" 2>/dev/null)"
fi
# ompkit-fp72.40: SIGTERM interrupts the gate mid-run. The trap marks the run red BEFORE
# cleanup, so the extract tree is removed (AC2) while the failed parent keeps exactly .owner
# + gate.log naming the dead gate pid (AC3). Never SIGKILL here: that skips the trap and
# tests a different path (see killed-gate-extract-reapable above).
repo=$(mkrepo termred "echo \$\$ > \"\$GATE_PIDFILE.tmp\" && mv \"\$GATE_PIDFILE.tmp\" \"\$GATE_PIDFILE\" || exit 1; exec sleep 30")
printf 'refs/heads/main %s refs/heads/main %s\n' "$(git -C "$repo" rev-parse HEAD)" "$(git -C "$repo" rev-parse HEAD~1)" > "$TMP/term.in"
rm -f "$TMP/term.pid"
( cd -- "$repo" && GATE_PIDFILE="$TMP/term.pid" exec sh "$ADAPTER" ) < "$TMP/term.in" > "$TMP/term.out" 2>&1 &
tapid=$!
ti=0
while [ ! -s "$TMP/term.pid" ] && [ "$ti" -lt 300 ]; do sleep 0.1; ti=$((ti + 1)); done
kill -TERM "$tapid" 2>/dev/null
wait "$tapid" 2>/dev/null
trc=$?
tkept=$(find "$repo/var/agent-tmp" -maxdepth 1 -name 'pre-push-gate.*' ! -name 'pre-push-gate-base.*')
tfiles=$( [ -n "$tkept" ] && (cd "$tkept" && find . ! -type d | sort | tr '\n' ' ') )
tdead=0; kill -0 "$tapid" 2>/dev/null || tdead=1
tbase=$(find "$repo/var/agent-tmp" -maxdepth 1 -name 'pre-push-gate-base.*')
if [ "$trc" = "143" ] && [ -n "$tkept" ] && [ "$tfiles" = "./.owner ./gate.log " ] \
	&& [ ! -d "$tkept/tree" ] && grep -qx "pid=$tapid" "$tkept/.owner" && [ "$tdead" = "1" ] \
	&& [ -z "$tbase" ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL term-interrupt-keeps-log-not-tree: rc=%s kept=%s files=<%s> base=<%s>\n' "$trc" "$tkept" "$tfiles" "$tbase"
fi
# RX5: a real local Git push must run the archive gate and refuse a planted vulnerable regex.
realrepo="$TMP/real-regexploit-push"
remote="$TMP/real-regexploit-origin.git"
mkdir -p "$realrepo/scripts" "$realrepo/src" "$realrepo/var/agent-tmp"
git -C "$realrepo" init --template= -q --initial-branch=main
git -C "$realrepo" config user.email "test@example.invalid"
git -C "$realrepo" config user.name "worker-1"
git -C "$realrepo" config core.hooksPath "$realrepo/.git/hooks"
mkdir -p "$realrepo/.git/hooks"
cp "$ADAPTER" "$realrepo/scripts/pre-push-gate.sh"
cp "$KITREPO/scripts/regexploit-gate.py" "$realrepo/scripts/regexploit-gate.py"
cp "$KITREPO/scripts/pysafe.py" "$realrepo/scripts/pysafe.py"
cp "$KITREPO/scripts/kitlib_tmp.py" "$realrepo/scripts/kitlib_tmp.py"
git -C "$realrepo" add -- scripts/pre-push-gate.sh scripts/regexploit-gate.py scripts/pysafe.py scripts/kitlib_tmp.py
git -C "$realrepo" commit -qm "[test] ompkit-xade baseline"
git init --template= -q --bare "$remote"
git -C "$realrepo" remote add origin "$remote"
git -C "$realrepo" push -q origin main >"$TMP/real-regexploit-baseline.out" 2>&1
base_push_rc=$?
base=$(git -C "$realrepo" rev-parse HEAD)
printf 'export const vulnerable = /(a+)+b/;\n' > "$realrepo/src/xade-vuln.ts"
git -C "$realrepo" add -- src/xade-vuln.ts
git -C "$realrepo" commit -qm "[test] ompkit-xade planted regex"
head=$(git -C "$realrepo" rev-parse HEAD)
origin_before=$(git --git-dir="$remote" rev-parse refs/heads/main)
printf '#!/bin/sh\nexec sh "%s/scripts/pre-push-gate.sh"\n' "$realrepo" > "$realrepo/.git/hooks/pre-push"
chmod +x "$realrepo/.git/hooks/pre-push"
git -C "$realrepo" push origin main >"$TMP/real-regexploit-push.out" 2>&1
push_rc=$?
origin_after=$(git --git-dir="$remote" rev-parse refs/heads/main)
out=$(cat "$TMP/real-regexploit-push.out")
if [ "$base_push_rc" = "0" ] && [ "$head" != "$base" ] && [ "$push_rc" = "1" ] \
	&& [ "$origin_before" = "$base" ] && [ "$origin_after" = "$base" ] \
	&& printf '%s' "$out" | grep -Fq 'src/xade-vuln.ts:1: regexploit found a vulnerable regular expression'; then
	pass=$((pass + 1))
	printf 'PASS real-git-regexploit-refused: push exit 1; origin main unchanged at %s\n' "$origin_after"
else
	fail=$((fail + 1)); printf 'FAIL real-git-regexploit-refused: base_push_rc=%s push_rc=%s before=%s after=%s out<<<%s>>>\n' "$base_push_rc" "$push_rc" "$origin_before" "$origin_after" "$out"
fi
# SAVEFIRST1 (ompkit-774u.16): a local Git push crosses the real pre-push adapter and the production
# fresh-gate disk-pressure/heavy-step functions from the exact archive. Its owner exists only in
# the pushing checkout; only OMP_KIT_CASE_CWD may find it. Other checker contracts are fixture controls.
save_repo="$TMP/real-savefirst-push"
save_remote="$TMP/real-savefirst-origin.git"
save_bin="$TMP/real-savefirst-bin"
mkdir -p "$save_repo/scripts" "$save_repo/src" "$save_repo/var/agent-tmp/savefirst-top-owner.1" "$save_repo/config/omp-kit" "$save_bin"
git -C "$save_repo" init --template= -q --initial-branch=main
git -C "$save_repo" config user.email "test@example.invalid"
git -C "$save_repo" config user.name "worker-1"
git -C "$save_repo" config core.hooksPath "$save_repo/.git/hooks"
mkdir -p "$save_repo/.git/hooks"
cp "$ADAPTER" "$save_repo/scripts/pre-push-gate.sh"
printf '#!/usr/bin/env python3\nimport sys\nsys.exit(0)\n' > "$save_repo/scripts/regexploit-gate.py"
create_checker_test_stubs "$save_repo"
cat > "$save_bin/sbh" <<'SBH'
#!/bin/sh
if [ "$1 $2 $3" = "check --need 10G" ]; then
	printf '{"command":"check","exit_code":1,"free_pct":11.7}\n'
	exit 1
fi
exit 0
SBH
chmod +x "$save_bin/sbh"
printf 'label=savefirst-top-owner\npid=%s\nrepo=%s\ncreated=%s\n' "$$" "$save_repo" "$(date -u +%FT%TZ)" > "$save_repo/var/agent-tmp/savefirst-top-owner.1/.owner"
dd if=/dev/zero of="$save_repo/var/agent-tmp/savefirst-top-owner.1/blob" bs=1024 count=4096 2>/dev/null
extract_fresh_function() {
	awk -v opener="$1() {" '
		index($0, opener) > 0 { copying = 1 }
		copying { print }
		copying && $0 == "}" { exit }
	' "$KITREPO/scripts/fresh-gate.sh"
}
{
	cat <<'SAVEFIRST_HEAD'
#!/bin/sh
set -eu
SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname "$0")" && pwd -P)
ROOT=$(CDPATH='' cd -- "$SCRIPT_DIR/.." && pwd -P)
WORK="$ROOT/var/agent-tmp/savefirst-work"
mkdir -p "$WORK"
SAVEFIRST_HEAD
	extract_fresh_function disk_pressure_flag
	extract_fresh_function heavy_step
	cat <<'SAVEFIRST_RUN'
cd "$SAVEFIRST_TEST_KITROOT"
control="$SAVEFIRST_TEST_ROOT/default-observer.marker"
control_rc=0
bun run --no-env-file --config=/dev/null src/cli.ts heavy --no-wait --label savefirst-control -- sh -c 'touch "$1"' sh "$control" || control_rc=$?
[ "$control_rc" -eq 75 ] && [ ! -e "$control" ]
disk_pressure_flag
marker="$SAVEFIRST_TEST_ROOT/saved.marker"
heavy_step cli-compile touch "$marker"
[ -e "$marker" ]
SAVEFIRST_RUN
} > "$save_repo/scripts/fresh-gate.sh"
chmod +x "$save_repo/scripts/fresh-gate.sh"
printf '{"slots":8,"max_wait_s":1,"disk_observer":"auto"}\n' > "$save_repo/config/omp-kit/load.json"
printf 'export const baseline = true;\n' > "$save_repo/src/base.ts"
git -C "$save_repo" add -- scripts src tests/cli config/omp-kit/load.json
git -C "$save_repo" commit -qm "[test] SAVEFIRST1 pre-push baseline"
git init --template= -q --bare --initial-branch=main "$save_remote"
git -C "$save_repo" remote add origin "$save_remote"
save_base_push_rc=0
git -C "$save_repo" push -q origin main >"$TMP/real-savefirst-baseline.out" 2>&1 || save_base_push_rc=$?
save_base=$(git -C "$save_repo" rev-parse HEAD)
save_origin_before=$(git --git-dir="$save_remote" rev-parse --verify refs/heads/main 2>/dev/null) || save_origin_before=
cat > "$save_repo/.git/hooks/pre-push" <<'SAVEFIRST_HOOK'
#!/bin/sh
exec sh "$SAVEFIRST_TEST_ROOT/scripts/pre-push-gate.sh"
SAVEFIRST_HOOK
chmod +x "$save_repo/.git/hooks/pre-push"
printf 'export const candidate = true;\n' > "$save_repo/src/trigger.ts"
git -C "$save_repo" add -- src/trigger.ts
git -C "$save_repo" commit -qm "[test] SAVEFIRST1 candidate [test]" -m "Bead: ompkit-774u.16"
save_head=$(git -C "$save_repo" rev-parse HEAD)
save_push_rc=0
SAVEFIRST_TEST_ROOT="$save_repo" SAVEFIRST_TEST_KITROOT="$KITREPO" \
	HOME="$save_repo/home" XDG_CONFIG_HOME="$save_repo/config" XDG_STATE_HOME="$save_repo/state" \
	XDG_DATA_HOME="$save_repo/data" XDG_CACHE_HOME="$save_repo/cache" TMPDIR="$TMP" \
	OMP_KIT_DISK_OBSERVER="" OMP_KIT_HEAVY_FAKE_LOAD1=0.5 AGENT_NAME=SaveFirstProbe TMUX_PANE="" \
	PATH="$save_bin:$PATH" git -C "$save_repo" push origin main >"$TMP/real-savefirst-push.out" 2>&1 || save_push_rc=$?
save_origin_after=$(git --git-dir="$save_remote" rev-parse --verify refs/heads/main 2>/dev/null) || save_origin_after=
save_out=$(cat "$TMP/real-savefirst-push.out")
printf 'SAVEFIRST1 local push rc=%s base=%s head=%s remote_after=%s\n%s\n' "$save_push_rc" "$save_base" "$save_head" "$save_origin_after" "$save_out"
case "$save_out" in
	*'WARN disk-pressure: sbh reports 11.7% free'*'top_scratch=savefirst-top-owner:'*) save_pressure_named=1 ;;
	*) save_pressure_named=0 ;;
esac
if [ "$save_base_push_rc" = "0" ] && [ "$save_origin_before" = "$save_base" ] && [ "$save_push_rc" = "0" ] && [ "$save_origin_after" = "$save_head" ] \
	&& [ -e "$save_repo/saved.marker" ] && [ "$save_pressure_named" = "1" ]; then
	pass=$((pass + 1))
	printf 'PASS real-git-savefirst: pressure flagged with owner; default sbh control refused; statfs save step admitted; local origin advanced\n'
else
	fail=$((fail + 1)); printf 'FAIL real-git-savefirst: base_push_rc=%s push_rc=%s before=%s base=%s after=%s head=%s marker=%s pressure_named=%s\n' \
		"$save_base_push_rc" "$save_push_rc" "$save_origin_before" "$save_base" "$save_origin_after" "$save_head" "$([ -e "$save_repo/saved.marker" ] && echo yes || echo no)" "$save_pressure_named"
fi


}

scratch_cases() {
# GATESCR1 (ompkit-fp72.40): every per-push extract is removed on every exit path, now, not later.
# An extract is a gate dir holding anything besides .owner and gate.log (the red record a refused or
# interrupted push keeps). Each case below names the mutant it fails on.
extracts() {
	n=0
	for d in "$1"/var/agent-tmp/pre-push-gate.* "$1"/var/agent-tmp/pre-push-gate-base.* "$1"/var/agent-tmp/fresh-gate.*; do
		[ -d "$d" ] || continue
		find "$d" -mindepth 1 -maxdepth 1 ! -name .owner ! -name gate.log | grep -q . && n=$((n + 1))
	done
	printf '%s' "$n"
}
alive() { s=$(ps -o stat= -p "$1" 2>/dev/null) || return 1; case "$s" in *Z*|'') return 1 ;; esac; }
# wait_gone PID TICKS: status 0 once PID has exited, polling every 0.1 s for at most TICKS polls.
wait_gone() { i=0; while alive "$1" && [ "$i" -lt "$2" ]; do sleep 0.1; i=$((i + 1)); done; ! alive "$1"; }
wait_files() {
	for f; do
		i=0
		while [ ! -s "$f" ] && [ "$i" -lt 300 ]; do sleep 0.1; i=$((i + 1)); done
		[ -s "$f" ] || { printf 'FAIL fixture did not publish %s\n' "$f" >&2; return 1; }
	done
}
reap() { for f; do [ -s "$f" ] && kill -9 "$(cat "$f")" 2>/dev/null; done; return 0; }
# The hanging base gate: a plain child, plus a child that leads its own process group and leaves an
# orphan in that group (reparented to init, so only the process-group stop reaches it).
cat > "$TMP/orphan.py" <<'PYEOF'
import os, sys, time
os.setpgid(0, 0)
if os.fork() == 0:
    if os.fork() == 0:
        open(sys.argv[1] + ".tmp", "w").write(str(os.getpid()))
        os.rename(sys.argv[1] + ".tmp", sys.argv[1])
        time.sleep(300)
    os._exit(0)
time.sleep(300)
PYEOF
HANG="echo \$\$ > \"\$GATE_PIDFILE.tmp\" && mv \"\$GATE_PIDFILE.tmp\" \"\$GATE_PIDFILE\" || exit 1; python3 '$TMP/orphan.py' \"\$ORPHAN_PIDFILE\" & echo \$! > \"\$ORPHAN_PIDFILE.leader.tmp\" && mv \"\$ORPHAN_PIDFILE.leader.tmp\" \"\$ORPHAN_PIDFILE.leader\" || exit 1; sleep 300 & echo \$! > \"\$SLEEP_PIDFILE.tmp\" && mv \"\$SLEEP_PIDFILE.tmp\" \"\$SLEEP_PIDFILE\" || exit 1; wait"
# start_hanging NAME [setsid]: run the adapter on a fresh hanging repo in the background; sets repo,
# hpid (the adapter) and the pidfiles under $TMP/NAME.*. A background job of this shell inherits an
# ignored SIGINT, which a shell cannot trap, so the launcher restores the default disposition a
# terminal push has; setsid gives the adapter its own process group, as git_converge spawns git.
start_hanging() {
	repo=$(mkrepo "$1" "$HANG")
	printf 'refs/heads/main %s refs/heads/main %s\n' "$(git -C "$repo" rev-parse HEAD)" "$(git -C "$repo" rev-parse HEAD~1)" > "$TMP/$1.in"
	rm -f "$TMP/$1.gate" "$TMP/$1.orphan" "$TMP/$1.orphan.leader" "$TMP/$1.sleep"
	( cd -- "$repo" && GATE_PIDFILE="$TMP/$1.gate" ORPHAN_PIDFILE="$TMP/$1.orphan" SLEEP_PIDFILE="$TMP/$1.sleep" SETSID="${2:-}" \
		exec python3 -c 'import os, signal, sys
signal.signal(signal.SIGINT, signal.SIG_DFL)
if os.environ.pop("SETSID") == "setsid":
    os.setsid()
os.execvp("sh", ["sh"] + sys.argv[1:])' "$ADAPTER" ) < "$TMP/$1.in" > "$TMP/$1.out" 2>&1 &
	hpid=$!
	wait_files "$TMP/$1.gate" "$TMP/$1.orphan" "$TMP/$1.orphan.leader" "$TMP/$1.sleep" ||
		{ kitlib_signal TERM "$hpid" 2>/dev/null; wait "$hpid" 2>/dev/null; exit 1; }
}
# judge_signalled NAME RC [PROCS]: the adapter exited within 15 s with RC, every listed gate process
# is gone (default: the stub, its plain child, the group leader and its orphan), and no extract is left.
judge_signalled() {
	prompt=1; wait_gone "$hpid" 150 || prompt=0
	[ "$prompt" = 1 ] || kill -9 "$hpid" 2>/dev/null
	wait "$hpid" 2>/dev/null
	src=$?
	survivors=""
	for f in ${3:-gate sleep orphan.leader orphan}; do alive "$(cat "$TMP/$1.$f" 2>/dev/null || echo 0)" && survivors="$survivors $f"; done
	reap "$TMP/$1.gate" "$TMP/$1.orphan" "$TMP/$1.orphan.leader" "$TMP/$1.sleep"
	left=$(extracts "$repo")
	if [ "$prompt" = 1 ] && [ "$src" = "$2" ] && [ -z "$survivors" ] && [ "$left" = "0" ]; then
		pass=$((pass + 1))
	else
		fail=$((fail + 1)); printf 'FAIL %s: prompt=%s rc=%s (want %s) survivors=<%s> extracts=%s out<<<%s>>>\n' "$1" "$prompt" "$src" "$2" "$survivors" "$left" "$(cat "$TMP/$1.out")"
	fi
}
# Mutants: the pre-fix foreground body (trap deferred: not prompt), no stop_descendants (children
# survive), no process-group stop (the orphan survives), no trap for the signal (extracts stay).
start_hanging scr-term; kill -s TERM "$hpid"; judge_signalled scr-term 143
start_hanging scr-hup; kill -s HUP "$hpid"; judge_signalled scr-hup 129
# Ctrl-C reaches the hook shell; the backgrounded body ignores SIGINT, so the handler must stop it.
start_hanging scr-int; kill -s INT "$hpid"; judge_signalled scr-int 130
# A timeout (timeout(1), a harness deadline) TERMs the whole process group at once. The orphan's
# group is not judged here: its leader's parent (the stub shell) dies on that same signal before the
# handler snapshots the tree, so nothing left in the tree names that group (a residual of
# group-wide signals that no handler can close).
start_hanging scr-timeout setsid; kill -s TERM -- "-$hpid"; judge_signalled scr-timeout 143 "gate sleep"

# Success and failure leave 0 extracts (a red keeps only its .owner + gate.log record).
repo=$(mkrepo scr-green 'echo BASE-GATE')
grc=$(run_adapter "$repo"); gleft=$(extracts "$repo")
repo=$(mkrepo scr-red 'echo BASE-GATE-FAIL; exit 5')
rrc=$(run_adapter "$repo"); rleft=$(extracts "$repo")
if [ "$grc" = "0" ] && [ "$gleft" = "0" ] && [ "$rrc" = "5" ] && [ "$rleft" = "0" ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL scr-green-red-zero-extracts: green rc=%s extracts=%s red rc=%s extracts=%s\n' "$grc" "$gleft" "$rrc" "$rleft"
fi

# SIGKILL skips every trap, so the extracts stay; while a process still holds one the next run's
# sweep keeps it (mutant: held() always false), and once nothing holds it the sweep removes it
# (mutant: no sweep call). The kept red record (.owner + gate.log) is not an extract.
start_hanging scr-kill
kill -9 "$hpid" 2>/dev/null; reap "$TMP/scr-kill.gate" "$TMP/scr-kill.orphan" "$TMP/scr-kill.orphan.leader" "$TMP/scr-kill.sleep"
wait "$hpid" 2>/dev/null
i=0; while [ "$(extracts "$repo")" = "0" ] && [ "$i" -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
for f in gate orphan orphan.leader sleep; do
	wait_gone "$(cat "$TMP/scr-kill.$f")" 50 || { printf 'FAIL scr-kill %s still running after reap\n' "$f" >&2; exit 1; }
done
kleft=$(extracts "$repo")
ktree=$(find "$repo/var/agent-tmp" -maxdepth 1 -name "pre-push-gate.$hpid.*")
# The holder keeps an open descriptor on a file inside the extract, as a still-running test would.
# shellcheck disable=SC2217
sleep 60 < "$ktree/tree/scripts/fresh-gate.sh" &
holder=$!
printf '#!/bin/sh\necho BASE-GATE\n' > "$repo/scripts/fresh-gate.sh"
git -C "$repo" commit -qam "[test] green base"
git -C "$repo" commit -q --allow-empty -m "[test] green head"
hrc=$(run_adapter "$repo"); hout=$(cat "$TMP/out"); hleft=$(extracts "$repo")
htree=0; [ -d "$ktree/tree" ] && htree=1
kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null
src=$(run_adapter "$repo"); sout=$(cat "$TMP/out"); sleft=$(extracts "$repo")
if [ "$kleft" -ge 1 ] && [ -n "$ktree" ] && [ "$hrc" = "0" ] && [ "$hleft" -ge 1 ] && [ "$htree" = 1 ] \
	&& printf '%s' "$hout" | grep -q "gate-sweep: kept $ktree" \
	&& [ "$src" = "0" ] && [ "$sleft" = "0" ] && printf '%s' "$sout" | grep -q "gate-sweep: removed extract $ktree" \
	&& [ -f "$ktree/.owner" ] && [ -f "$ktree/gate.log" ] && [ ! -d "$ktree/tree" ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL scr-kill-held-then-swept: killed=%s tree=%s kept=<%s> held rc=%s left=%s swept rc=%s left=%s held<<<%s>>> swept<<<%s>>>\n' "$kleft" "$ktree" "$( [ -d "$ktree" ] && (cd "$ktree" && find . | sort | tr '\n' ' '))" "$hrc" "$hleft" "$src" "$sleft" "$hout" "$sout"
fi

# A live gate's extract is never swept, even with nothing holding it (mutant: owner_running always
# false); a recorded pid that now names a different process (process_start differs: pid reuse) is
# not that gate, so its extract goes (mutant: owner_running ignores process_start).
repo=$(mkrepo scr-live 'echo BASE-GATE')
sleep 120 &
livepid=$!
livestart=$(ps -p "$livepid" -o lstart= | sed 's/^ *//;s/ *$//')
mkdir -p "$repo/var/agent-tmp/pre-push-gate.$livepid.LIVE01/tree" "$repo/var/agent-tmp/pre-push-gate-base.$livepid.REUSE1/tree"
printf 'x\n' > "$repo/var/agent-tmp/pre-push-gate.$livepid.LIVE01/tree/f"
printf 'x\n' > "$repo/var/agent-tmp/pre-push-gate-base.$livepid.REUSE1/tree/f"
printf 'pid=%s\nprocess_start=%s\nlabel=pre-push-gate\n' "$livepid" "$livestart" > "$repo/var/agent-tmp/pre-push-gate.$livepid.LIVE01/.owner"
printf 'pid=%s\nprocess_start=Thu Jan  1 00:00:00 1970\nlabel=pre-push-gate-base\n' "$livepid" > "$repo/var/agent-tmp/pre-push-gate-base.$livepid.REUSE1/.owner"
lrc=$(run_adapter "$repo"); lout=$(cat "$TMP/out")
kill "$livepid" 2>/dev/null; wait "$livepid" 2>/dev/null
if [ "$lrc" = "0" ] && [ -f "$repo/var/agent-tmp/pre-push-gate.$livepid.LIVE01/tree/f" ] \
	&& [ ! -e "$repo/var/agent-tmp/pre-push-gate-base.$livepid.REUSE1" ] \
	&& ! printf '%s' "$lout" | grep -q "LIVE01"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL scr-live-kept-reused-swept: rc=%s out<<<%s>>>\n' "$lrc" "$lout"
fi

# stdin: a base gate that reads stdin to EOF (omp -p's readPipedInput shape). Fed through a pipe
# whose writer stays open (a harness with pty off), the pre-fix gate blocks until the writer goes;
# with stdin closed it finishes at once. Mutant: the pre-fix body (foreground, inheriting stdin).
# Control: a writerless pipe (the writer already closed, as git's chain runner leaves it) reads EOF
# and finishes either way, so it is not what wedged a push.
repo=$(mkrepo scr-stdin 'cat >/dev/null; echo STDIN-EOF')
line=$(printf 'refs/heads/main %s refs/heads/main %s' "$(git -C "$repo" rev-parse HEAD)" "$(git -C "$repo" rev-parse HEAD~1)")
kill_tree() {
	for p in $(ps -A -o pid= -o ppid= | awk -v r="$1" '{ p[$1] = $2 } END { m[r] = 1; g = 1; while (g) { g = 0; for (x in p) if (!(x in m) && (p[x] in m)) { m[x] = 1; g = 1 } } for (x in m) print x }'); do
		kill -9 "$p" 2>/dev/null
	done
	return 0
}
rm -f "$TMP/stdin.pid"
# shellcheck disable=SC2016
( { printf '%s\n' "$line"; sleep 20; } | sh -c 'echo $$ > "$1.tmp" && mv "$1.tmp" "$1" || exit 1; cd -- "$2" && exec sh "$3"' sh "$TMP/stdin.pid" "$repo" "$ADAPTER" > "$TMP/stdin-open.out" 2>&1 ) &
spid=$!
wait_files "$TMP/stdin.pid" || { kill_tree "$spid"; wait "$spid" 2>/dev/null; exit 1; }
sdone=1; wait_gone "$(cat "$TMP/stdin.pid")" 100 || sdone=0
kill_tree "$spid"
wait "$spid" 2>/dev/null
printf '%s\n' "$line" | (cd -- "$repo" && exec sh "$ADAPTER") > "$TMP/stdin-closed.out" 2>&1
crc=$?
if [ "$sdone" = 1 ] && grep -q STDIN-EOF "$TMP/stdin-open.out" && [ "$crc" = "0" ] && grep -q STDIN-EOF "$TMP/stdin-closed.out"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL scr-stdin-open-writer: finished=%s writerless rc=%s open<<<%s>>>\n' "$sdone" "$crc" "$(cat "$TMP/stdin-open.out")"
fi

# SUITEBUDGET1 (ompkit-kup44.1): fresh-gate.sh and full-suite-verdict.sh judge through
# suite-metrics.py, which hashes the full judging closure (its JUDGING_FILES). JUDGECLOSURE1
# (ompkit-t3x4u): carry_measurement copies exactly that closure, read from suite-metrics.py's own
# source, never a list kept here: a file added to the closure reaches every fixture with no edit to
# this test (e9d81a33ff added four and this list, kept by hand, refused the 0.2.83 publish).
# Files under scripts/ go in the destination subdir (default scripts); other paths keep their repo path.
# Reader, resolver and copier use the same root argument; omitted or empty roots default to KITREPO.
judge_closure > "$TMP/judge-closure" || { printf 'FAIL judge-closure-readable: scripts/suite-metrics.py JUDGING_FILES\n'; exit 1; }
if judge_closure_resolves "$KITREPO" "$TMP/judge-closure"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1))
fi
judge_fixture="$TMP/judge-closure-root"
judge_fixture_list="$TMP/judge-closure-root.list"
judge_fixture_carried="$TMP/judge-closure-carried"
mkdir -p "$judge_fixture/scripts"
cat > "$judge_fixture/scripts/suite-metrics.py" <<'PY'
JUDGING_FILES = ("scripts/suite-metrics.py", "scripts/planted-judge.py")
PY
printf 'planted judge input\n' > "$judge_fixture/scripts/planted-judge.py"
if judge_closure "$judge_fixture" > "$judge_fixture_list"; then
	fixture_added=0
	while IFS= read -r closure_name; do
		[ "$closure_name" = "scripts/planted-judge.py" ] && fixture_added=1
	done < "$judge_fixture_list"
else
	fixture_added=0
fi
carry_measurement "$judge_fixture" "$judge_fixture_carried" scripts
if [ "$fixture_added" = 1 ] && [ -f "$judge_fixture_carried/scripts/planted-judge.py" ] \
	&& cmp -s "$judge_fixture/scripts/planted-judge.py" "$judge_fixture_carried/scripts/planted-judge.py"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL judge-closure-added-input: closure entry was not carried from the fixture root\n'
fi

ghost_root="$TMP/judge-closure-ghost"
ghost_list="$TMP/judge-closure-ghost.list"
ghost_output="$TMP/judge-closure-ghost.out"
mkdir -p "$ghost_root/scripts"
cat > "$ghost_root/scripts/suite-metrics.py" <<'PY'
JUDGING_FILES = ("scripts/ghost-judge.py",)
PY
if judge_closure "$ghost_root" > "$ghost_list"; then
	if judge_closure_resolves "$ghost_root" "$ghost_list" > "$ghost_output" 2>&1; then
		ghost_rc=0
	else
		ghost_rc=$?
	fi
else
	ghost_rc=125
fi
case "$(cat "$ghost_output" 2>/dev/null)" in
	*scripts/ghost-judge.py*) ghost_named=1 ;;
	*) ghost_named=0 ;;
esac
if [ "$ghost_rc" -ne 0 ] && [ "$ghost_named" = 1 ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL judge-closure-missing-input: absent fixture entry did not fail with its path\n'
fi

# fresh-gate.sh itself: its WORK dir is pid-named with .owner, traps are set before it exists, a
# TERM mid-run stops its tree promptly and removes WORK (mutants: foreground steps, trap after
# mktemp); a SIGKILLed fresh-gate leaves WORK, which the next push's sweep removes.
repo=$(mkrepo scr-fresh 'echo BASE-GATE')
mkdir -p "$repo/tools" "$TMP/fg-archive/scripts" "$TMP/fg-archive/.git"
cp "$KITREPO/scripts/fresh-gate.sh" "$repo/tools/fresh-gate.sh"
# The gate runs from tools/ (its SCRIPT_DIR) but binds the judging files at repo-root scripts/.
carry_measurement "$KITREPO" "$repo" tools
carry_measurement "$KITREPO" "$repo"
# shellcheck disable=SC2016
printf '#!/bin/sh\necho $$ > "$FG_PIDFILE.tmp" && mv "$FG_PIDFILE.tmp" "$FG_PIDFILE" || exit 1\nsleep 300 &\necho $! > "$FG_SLEEPFILE.tmp" && mv "$FG_SLEEPFILE.tmp" "$FG_SLEEPFILE" || exit 1\nwait\n' > "$TMP/fg-archive/scripts/build-manifest.sh"
: > "$TMP/fg-archive/scripts/ttsr-harness.ts"
fg_run() {
	rm -f "$TMP/fg.pid" "$TMP/fg.sleep"
	( cd -- "$repo" && FG_PIDFILE="$TMP/fg.pid" FG_SLEEPFILE="$TMP/fg.sleep" FRESH_GATE_LEDGER='' \
		exec sh "$repo/tools/fresh-gate.sh" --archive-dir "$TMP/fg-archive" --changed-file rules/fixture.md ) > "$TMP/fg.out" 2>&1 &
	fgpid=$!
	wait_files "$TMP/fg.pid" "$TMP/fg.sleep" ||
		{ kitlib_signal TERM "$fgpid" 2>/dev/null; wait "$fgpid" 2>/dev/null; exit 1; }
}
fg_run
fgwork=$(find "$repo/var/agent-tmp" -maxdepth 1 -name "fresh-gate.$fgpid.*")
fgowner=$(grep -c "^pid=$fgpid\$" "$fgwork/.owner" 2>/dev/null)
kill -s TERM "$fgpid"
fprompt=1; wait_gone "$fgpid" 150 || fprompt=0
[ "$fprompt" = 1 ] || kill -9 "$fgpid" 2>/dev/null
wait "$fgpid" 2>/dev/null
frc=$?
fsleep=0; alive "$(cat "$TMP/fg.sleep")" && fsleep=1
reap "$TMP/fg.pid" "$TMP/fg.sleep"
fleft=$(extracts "$repo")
fg_run
kill -9 "$fgpid"; reap "$TMP/fg.pid" "$TMP/fg.sleep"; wait "$fgpid" 2>/dev/null
for f in pid sleep; do
	wait_gone "$(cat "$TMP/fg.$f")" 50 || { printf 'FAIL killed fresh-gate %s still running after reap\n' "$f" >&2; exit 1; }
done
kwork=$(find "$repo/var/agent-tmp" -maxdepth 1 -name "fresh-gate.$fgpid.*")
wrc=$(run_adapter "$repo"); wout=$(cat "$TMP/out")
if [ -n "$fgwork" ] && [ "$fgowner" = "1" ] && [ "$fprompt" = 1 ] && [ "$frc" = "143" ] && [ "$fsleep" = 0 ] && [ "$fleft" = "0" ] \
	&& [ -n "$kwork" ] && [ "$wrc" = "0" ] && [ ! -e "$kwork" ] && printf '%s' "$wout" | grep -q "gate-sweep: removed extract $kwork"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL scr-fresh-gate-work: work=%s owner=%s prompt=%s rc=%s sleep_alive=%s left=%s killed_work=%s sweep rc=%s out<<<%s>>> sweep<<<%s>>>\n' "$fgwork" "$fgowner" "$fprompt" "$frc" "$fsleep" "$fleft" "$kwork" "$wrc" "$(cat "$TMP/fg.out")" "$wout"
fi

}

verdict_cases() {
# DOCKERSKIP1: report a case the adapter could not judge on this host as a NAMED skip - the
# adapter's own `SKIP <capability>: <reason>` when it printed one, else a generic reason - and
# count it so the summary cannot report 0 skipped while skip lines were printed.
skip_case() {
	label="$1"
	reason=$(grep -m1 '^SKIP ' "$TMP/out" 2>/dev/null | sed 's/^SKIP //')
	[ -n "$reason" ] || reason="the adapter cannot judge here (rc=75)"
	printf 'skip - %s: %s\n' "$label" "$reason"
	skip=$((skip + 1))
}
# LAND1 (ompkit-rhy9.12): the full-suite verdict for the exact candidate tree. The fixture base
# archive carries the REAL scripts/full-suite-verdict.sh beside a stub fresh-gate, so every case
# below runs the real judging code against a tiny real suite. Case B is the enforcement specimen:
# removing the verdict step from the adapter lets the red tree through, so the case fails.
create_verdict_gate_stub() {
	cat > "$1/scripts/fresh-gate.sh" <<'GATE_STUB'
#!/bin/sh
if [ "$#" -eq 1 ] && [ "$1" = "--test-workers" ]; then
	printf '1\n'
	exit 0
fi
echo VERDICT-STUB-GATE
GATE_STUB
}

# Keep the common root commit, judge and three language suites outside every
# case's command substitution. Cases with a base input amend only their copy.
VERDICT_SEED="$TMP/verdict-seed"
copy_fixture "$REPO_SEED" "$VERDICT_SEED" || exit 1
carry_measurement "$KITREPO" "$VERDICT_SEED" || exit 1
create_verdict_gate_stub "$VERDICT_SEED"
printf 'import { test, expect } from "bun:test";\ntest("green", () => { expect(1 + 1).toBe(2); });\n' > "$VERDICT_SEED/tests/cli/green.test.ts"
printf '#!/bin/sh\necho shell-suite-ok\n' > "$VERDICT_SEED/tests/cli/green.test.sh"
printf 'import unittest\nclass T(unittest.TestCase):\n    def test_ok(self):\n        self.assertEqual(1, 1)\nif __name__ == "__main__":\n    unittest.main()\n' > "$VERDICT_SEED/tests/cli/green_test.py"
git -C "$VERDICT_SEED" add -A
git -C "$VERDICT_SEED" commit -qm "[test] verdict base"

mkverdictrepo() {
	name=$1
	head_verdict_body=${2:-}
	fixture_value=${3:-}
	repo="$TMP/$name"
	rm -rf "$repo"
	copy_fixture "$VERDICT_SEED" "$repo" || exit 1
	if [ -n "$fixture_value" ]; then
		printf '%s\n' "$fixture_value" > "$repo/tests/cli/runner-fixture-value"
		git -C "$repo" add -A
		git -C "$repo" commit --amend -qm "[test] verdict base"
	fi
	printf '#!/bin/sh\necho shell-suite-ok\nprintf "extra-ok\\n"\n' > "$repo/tests/cli/extra.test.sh"
	if [ -n "$head_verdict_body" ]; then
		printf '#!/bin/sh\n%s\n' "$head_verdict_body" > "$repo/scripts/full-suite-verdict.sh"
	fi
	git -C "$repo" add -A
	git -C "$repo" commit -qm "[test] verdict head"
	printf '%s' "$repo"
}

# Explicit local selector for the detached-scheduling contract; the suite
# still runs all case families when invoked with no arguments.
if [ "${1:-}" = --relfast ]; then
	vrepro=$(mkverdictrepo relfast)
else

# The full-suite runner itself, not only fresh-gate, comes from the candidate.
vrepro=$(mkverdictrepo candidate-verdict-refuses "$candidate_fixture_gate" broken)
rc=$(run_adapter "$vrepro")
if [ "$rc" = 23 ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL candidate-full-suite-must-refuse-fixture: rc=%s (want 23)\n' "$rc"
fi
vrepro=$(mkverdictrepo candidate-verdict-control "$candidate_fixture_gate" healthy)
rc=$(run_adapter "$vrepro")
if [ "$rc" = 0 ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL candidate-full-suite-fixed-fixture: rc=%s\n' "$rc"
fi
# The first version introducing a full-suite runner must also be judged, even
# when the base predates that capability.
vrepro=$(mkrepo candidate-introduces-verdict 'exit 0' 'exit 0' "" broken "" "$candidate_fixture_gate")
rc=$(run_adapter "$vrepro")
if [ "$rc" = 23 ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL newly-introduced-verdict-must-refuse-fixture: rc=%s (want 23)\n' "$rc"
fi

# LAND1-A control: a green tree passes and records a complete PASS verdict for its exact tree.
vrepro=$(mkverdictrepo land1a)
rc=$(run_adapter "$vrepro")
out=$(cat "$TMP/out")
if [ "$rc" = "0" ] && printf '%s' "$out" | grep -q "GREEN full-suite-verdict" && [ -f "$(verdictcache "$vrepro")" ]; then
	pass=$((pass + 1))
elif [ "$rc" = 75 ]; then
	skip_case 'land1a-control'
else
	fail=$((fail + 1)); printf 'FAIL land1a-control: rc=%s out<<<%s>>>\n' "$rc" "$out"
fi
fi

# Both push modes wake the reconciler. After the first request is settled,
# the second must not start the same exact commit again.
git init --bare -q --template= "$TMP/relfast-origin.git"
git -C "$vrepro" remote add origin "$TMP/relfast-origin.git"
git -C "$vrepro" push -q origin HEAD:refs/heads/main
export RV_PUSH_LOG="$TMP/push-judgments"
cat >"$vrepro/scripts/release-verdict.sh" <<'RV_PRODUCER'
#!/bin/sh
if [ "$1" = --stored-trees ]; then exit 0; fi
if [ "${4:-}" = --readback ]; then
	if [ -s "$RV_PUSH_LOG" ]; then printf '{"result":"PASS"}\n'; else printf 'null\n'; fi
	exit 0
fi
# RELFAST1 (scripts/release-verdict.sh verdict.store-lookup): an exact-tree verdict already
# in the store is reused, never re-run. A second wake may legitimately reach the producer;
# only a suite start appends the judging argv, so the log counts starts, not wake hints.
if [ -s "$RV_PUSH_LOG" ]; then
	printf 'release-verdict: VERDICT reusing exact-tree main PASS for %s\n' "${2:-}"
	exit 0
fi
printf '%s\n' "$*" >>"$RV_PUSH_LOG"
RV_PRODUCER
cp "$KITREPO/scripts/release-verdict-start.py" "$KITREPO/scripts/kitlib_lock.py" "$vrepro/scripts/"
# The sparse fixture judges the detached argv, not host admission. LOADSEAT1's
# load-doctor fixture independently drives the real heavy command and ledger.
rv_fixture_bin="$TMP/relfast-bin"
mkdir "$rv_fixture_bin"
cat >"$rv_fixture_bin/omp-kit" <<'HEAVY_FIXTURE'
#!/bin/sh
[ "${1:-}" = heavy ] || exit 2
while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do shift; done
[ "$#" -gt 1 ] || exit 2
shift
exec "$@"
HEAVY_FIXTURE
chmod +x "$rv_fixture_bin/omp-kit"
rv_log="$vrepro/.git/omp-kit/release-verdict.log"
: >"$RV_PUSH_LOG"
for push_mode in push release; do
	rc=$(unset OMP_KIT_RELEASE_VERDICT; PATH="$rv_fixture_bin:$PATH" OMP_KIT_RELEASE_VERDICT_QUIET_S=0 PRE_PUSH_FULL_SUITE=$push_mode run_adapter "$vrepro")
	if [ "$rc" = 75 ]; then
		skip_case "relfast1-main-push-starts-qualification mode=$push_mode"
		continue
	fi
	expected="--commit $(git -C "$vrepro" rev-parse HEAD) --no-fetch"
	# Wait on what the detached reconciler durably emitted: `reconciliation finished` is logged
	# once per drain of the worker lock, and a second wake for the same settled commit is served
	# by the store or by the worker already holding the lock (release-verdict-start.py returns 0
	# without draining), so the reachable target is one drain for the commit — never one line per
	# judged attempt. The stub reuses an exact-tree verdict, so RV_PUSH_LOG holds one suite-start
	# argv even when both wakes reach the producer; the byte-equal comparison is that assertion.
	finished=0
	attempt=0
	while [ "$finished" -lt 1 ] && [ "$attempt" -lt 50 ]; do
		finished=$(grep -c 'reconciliation finished' "$rv_log" 2>/dev/null || :)
		case "$finished" in ''|*[!0-9]*) finished=0 ;; esac
		[ "$finished" -ge 1 ] && break
		sleep 0.1; attempt=$((attempt + 1))
	done
	if [ "$rc" = "0" ] && [ "$finished" -ge 1 ] && [ "$(cat "$RV_PUSH_LOG")" = "$expected" ]; then
		pass=$((pass + 1))
	else
		fail=$((fail + 1)); printf 'FAIL relfast1-main-push-starts-qualification mode=%s rc=%s drains=%s log=%s\n' "$push_mode" "$rc" "$finished" "$(cat "$RV_PUSH_LOG")"
		if [ -f "$rv_log" ]; then cat "$rv_log"; fi
	fi
done
# FULLONRELEASE1 now follows J-2026-11-10-03: an explicit 0 opts out. Its own log keeps the
# store marker above intact: a detached wake from the previous mode may still be running, and
# it must neither be mistaken for a start here nor see an emptied store.
rv_optout_log="$TMP/push-judgments-optout"
: >"$rv_optout_log"
rc=$(RV_PUSH_LOG="$rv_optout_log" OMP_KIT_RELEASE_VERDICT=0 PRE_PUSH_FULL_SUITE=push run_adapter "$vrepro")
if [ "$rc" = 0 ] && [ ! -s "$rv_optout_log" ] && ! grep -q 'release verdict: scheduled' "$TMP/out"; then
	pass=$((pass + 1))
elif [ "$rc" = 75 ]; then
	skip_case 'relfast1-explicit-optout-schedules-nothing'
else
	fail=$((fail + 1)); printf 'FAIL relfast1-explicit-optout-schedules-nothing rc=%s log=%s\n' "$rc" "$(cat "$rv_optout_log")"
fi
export PRE_PUSH_FULL_SUITE=push

[ "${1:-}" != --relfast ] || return 0

# DEFER1 (GATESPEED1, J-2026-10-31-09): by default the push does not run the complete suite. A tree
# whose only failure is an unselected suite is admitted at push, names the release command, and
# runs nothing; release-local's require-pass readback is what refuses it.
drepro=$(mkverdictrepo defer1)
printf '#!/bin/sh\necho unselected-suite-runs\nexit 3\n' > "$drepro/tests/cli/unselected.test.sh"
git -C "$drepro" add -A
git -C "$drepro" commit -qm "[test] deferred red head"
rc=$(PRE_PUSH_FULL_SUITE='' run_adapter "$drepro")
out=$(cat "$TMP/out")
if [ "$rc" = "0" ] && printf '%s' "$out" | grep -q "DEFERRED full-suite-verdict: the complete suite gates the release" \
	&& ! printf '%s' "$out" | grep -q "running the complete suite" && ! printf '%s' "$out" | grep -q "unselected-suite-runs"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL defer1-push-skips-full-suite: rc=%s out<<<%s>>>\n' "$rc" "$out"
fi
# A prefix assignment on a shell function call may persist in a POSIX shell; restore the opt-in.
export PRE_PUSH_FULL_SUITE=push

# LAND1-B planted: a tree failing an otherwise-unselected shell suite is refused. fresh-gate is a
# passing stub, so only the full-suite verdict can refuse this tree.
vrepro=$(mkverdictrepo land1b)
printf '#!/bin/sh\necho unselected-suite-runs\nexit 3\n' > "$vrepro/tests/cli/unselected.test.sh"
git -C "$vrepro" add -A
git -C "$vrepro" commit -qm "[test] verdict red head"
rc=$(run_adapter "$vrepro")
out=$(cat "$TMP/out")
if [ "$rc" != "0" ] && printf '%s' "$out" | grep -q "RED full-suite-verdict"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL land1b-refuse-unselected: rc=%s out<<<%s>>>\n' "$rc" "$out"
fi

# LAND1-C: retrying the same red tree reuses the cached RED without rerunning.
rc=$(run_adapter "$vrepro")
out=$(cat "$TMP/out")
if [ "$rc" != "0" ] && printf '%s' "$out" | grep -q "VERDICT REUSED FAIL" && ! printf '%s' "$out" | grep -q "running the complete suite"; then
	pass=$((pass + 1))
elif [ "$rc" = 75 ]; then
	skip_case 'land1c-reuse-red'
else
	fail=$((fail + 1)); printf 'FAIL land1c-reuse-red: rc=%s out<<<%s>>>\n' "$rc" "$out"
fi

# LAND1-D: a changed tree cannot reuse the old verdict; it reruns the complete suite.
printf '#!/bin/sh\necho another-green-suite\n' > "$vrepro/tests/cli/another.test.sh"
git -C "$vrepro" add -A
git -C "$vrepro" commit -qm "[test] verdict changed tree"
rc=$(run_adapter "$vrepro")
out=$(cat "$TMP/out")
if [ "$rc" != "0" ] && printf '%s' "$out" | grep -q "running the complete suite" && ! printf '%s' "$out" | grep -q "VERDICT REUSED"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL land1d-changed-tree-reruns: rc=%s out<<<%s>>>\n' "$rc" "$out"
fi


# LAND1-F: the same tree under a changed runtime identity cannot reuse the old verdict.
frepro=$(mkverdictrepo land1f)
rc=$(run_adapter "$frepro")
rc2=$(FULL_SUITE_RUNTIME_ID=legB run_adapter "$frepro")
out=$(cat "$TMP/out")
if [ "$rc" = "0" ] && [ "$rc2" = "0" ] && printf '%s' "$out" | grep -q "running the complete suite" && ! printf '%s' "$out" | grep -q "VERDICT REUSED"; then
	pass=$((pass + 1))
elif [ "$rc" = 75 ] && [ "$rc2" = 75 ]; then
	skip_case 'land1f-changed-runtime-reruns'
else
	fail=$((fail + 1)); printf 'FAIL land1f-changed-runtime-reruns: rc=%s rc2=%s out<<<%s>>>\n' "$rc" "$rc2" "$out"
fi

# LAND1-G: a corrupt cache entry is a miss, never a pass; the suite reruns and passes.
grepro=$(mkverdictrepo land1g)
rc=$(run_adapter "$grepro")
printf 'corrupt{{{' > "$(verdictcache "$grepro")"
rc=$(run_adapter "$grepro")
out=$(cat "$TMP/out")
if [ "$rc" = "0" ] && printf '%s' "$out" | grep -q "running the complete suite" && printf '%s' "$out" | grep -q "GREEN full-suite-verdict"; then
	pass=$((pass + 1))
elif [ "$rc" = 75 ]; then
	skip_case 'land1g-corrupt-reruns'
else
	fail=$((fail + 1)); printf 'FAIL land1g-corrupt-reruns: rc=%s out<<<%s>>>\n' "$rc" "$out"
fi

# LAND1-H: a timed-out suite is non-pass and caches nothing, so a retry would rerun.
hrepro="$TMP/land1h"
rm -rf "$hrepro"
copy_fixture "$REPO_SEED" "$hrepro" || exit 1
carry_measurement "$KITREPO" "$hrepro"
create_verdict_gate_stub "$hrepro"
printf '#!/bin/sh\necho hanging-suite-start\nsleep 120\necho hanging-suite-end\n' > "$hrepro/tests/cli/hang.test.sh"
git -C "$hrepro" add -A
git -C "$hrepro" commit -qm "[test] h base"
git -C "$hrepro" commit -q --allow-empty -m "[test] h head"
htree=$(git -C "$hrepro" rev-parse "HEAD^{tree}")
rc=$(FULL_SUITE_TIMEOUT_SECS=10 run_adapter "$hrepro")
out=$(cat "$TMP/out")
hentry=$(verdictcache "$hrepro")
if [ "$rc" != "0" ] && printf '%s' "$out" | grep -q "timed out" && [ ! -f "$hentry" ]; then
	pass=$((pass + 1))
elif [ "$rc" = 75 ]; then
	skip_case 'land1h-timeout-nocache'
else
	fail=$((fail + 1)); printf 'FAIL land1h-timeout-nocache: rc=%s out<<<%s>>>\n' "$rc" "$out"
fi


# Removing a required candidate runner cannot fall back to the base judge or
# turn a previously required full judgment into a bootstrap SKIP.
missing_verdict_repo=$(mkverdictrepo candidate-verdict-missing)
if python3 -B - "$KITREPO/scripts" "$missing_verdict_repo" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
import kitlib_run
import pysafe
def main():
    repo = sys.argv[2]
    commands = [
        ["git", "-C", repo, "rm", "scripts/full-suite-verdict.sh"],
        ["git", "-C", repo, "commit", "-qm", "[test] candidate removes required runner"],
    ]
    for command in commands:
        result = kitlib_run.run(command, deadline_s=30)
        sys.stdout.buffer.write(result.stdout)
        sys.stderr.buffer.write(result.stderr)
        if result.rc is None or result.timed_out or result.killed or result.truncated:
            return 125
        if result.rc != 0:
            return result.rc
    return 0
pysafe.run_main(main)
PY
then
	rc=$(run_adapter "$missing_verdict_repo")
	missing_marker=0
	while IFS= read -r output_line; do
		case "$output_line" in *CANDIDATE_RUNNER_MISSING*) missing_marker=1 ;; esac
	done < "$TMP/out"
	if [ "$rc" = 1 ] && [ "$missing_marker" = 1 ]; then
		pass=$((pass + 1))
	else
		fail=$((fail + 1)); printf 'FAIL missing-candidate-runner-must-refuse: rc=%s marker=%s\n' "$rc" "$missing_marker"
	fi
else
	fail=$((fail + 1)); printf 'FAIL missing-candidate-runner-fixture-setup\n'
fi

# DOCKERSKIP1 (ompkit-7210j): a staged shell file reaches commit-preflight's shellcheck check.
# When the daemon cannot be reached the check must SKIP BY NAME and must not count as a refusal;
# when it can be reached the check must RUN. Without this case no fixture in this file stages a
# .sh at all, so the Docker branch was never exercised and the box could not discriminate.
dockerskip_repo="$TMP/dockerskip-repo"
rm -rf "$dockerskip_repo"
mkdir -p "$dockerskip_repo"
if (
	cd "$dockerskip_repo" &&
	git init -q &&
	git config user.email t@t &&
	git config user.name t &&
	printf '#!/bin/sh\necho hi\n' > a.sh &&
	git add a.sh &&
	git commit -qm 'chore: dockerskip fixture [test]' &&
	printf '#!/bin/sh\necho hi2\n' > a.sh &&
	git add a.sh &&
	printf 'chore: change dockerskip fixture [test]\n' > msg.txt
); then
	ds_absent=unix:///var/run/absent-dockerskip.sock
	ds_rc=0
	ds_out=$(cd "$dockerskip_repo" && DOCKER_HOST="$ds_absent" sh "$KITREPO/scripts/commit-preflight.sh" --message msg.txt --files a.sh 2>&1) || ds_rc=$?
	if [ "$ds_rc" = 0 ] && printf '%s' "$ds_out" | grep -Fq "SKIP savefirst: no Docker socket at $ds_absent"; then
		pass=$((pass + 1))
	else
		fail=$((fail + 1)); printf 'FAIL dockerskip-absent-daemon: rc=%s tail<<<%s>>>\n' "$ds_rc" "$(printf '%s' "$ds_out" | tail -2)"
	fi
	if docker info >/dev/null 2>&1; then
		ds2_rc=0
		ds2_out=$(cd "$dockerskip_repo" && sh "$KITREPO/scripts/commit-preflight.sh" --message msg.txt --files a.sh 2>&1) || ds2_rc=$?
		ds2_skips=$(printf '%s' "$ds2_out" | grep -c 'SKIP savefirst')
		if [ "$ds2_rc" = 0 ] && [ "$ds2_skips" = 0 ]; then
			pass=$((pass + 1))
		else
			fail=$((fail + 1)); printf 'FAIL dockerskip-reachable-daemon: rc=%s skips=%s\n' "$ds2_rc" "$ds2_skips"
		fi
	else
		skip=$((skip + 1)); printf 'skip - dockerskip-no-daemon: no Docker socket at /var/run/docker.sock (no Docker daemon reachable on this host)\n'
	fi
else
	fail=$((fail + 1)); printf 'FAIL dockerskip-repo-setup\n'
fi

}

tag_cases() {
# TAGPUSHGATE1 (ompkit-t7cn7.2): a new tag at a commit already on the pushed-to
# remote's main is admitted with a named reason and never runs fresh-gate; a
# tag off main, a tag move, and a branch push all still run the full gate.
ZERO40=0000000000000000000000000000000000000000
run_adapter_line() {
	repo=$1
	line=$2
	shift 2
	printf '%s\n' "$line" | (cd -- "$repo" && sh "$ADAPTER" "$@" > "$TMP/out" 2>&1)
	printf '%s' "$?"
}
# A tag case owns both ends of the remote. Copying the initialized bare repo
# preserves the real push/fetch boundary without recreating its base history.
TAG_SEED="$TMP/tag-seed"
copy_fixture "$REPO_SEED" "$TAG_SEED" || exit 1
printf '#!/bin/sh\necho FRESH-GATE-RAN\n' > "$TAG_SEED/scripts/fresh-gate.sh"
git -C "$TAG_SEED" add scripts tests
git -C "$TAG_SEED" commit -qm "[test] tag base"
git -C "$TAG_SEED" commit -q --allow-empty -m "[test] tag head"
git init --template= -q --bare --initial-branch=main "$TAG_SEED.origin.git"
git -C "$TAG_SEED" remote add origin "$TAG_SEED.origin.git"
git -C "$TAG_SEED" push -q origin HEAD:refs/heads/main
mktagrepo() {
	name=$1
	repo="$TMP/$name"
	rm -rf "$repo" "$repo.origin.git"
	copy_fixture "$TAG_SEED" "$repo" || exit 1
	copy_fixture "$TAG_SEED.origin.git" "$repo.origin.git" || exit 1
	git -C "$repo" remote set-url origin "$repo.origin.git"
	printf '%s' "$repo"
}
trepo=$(mktagrepo tagpush)
ttip=$(git -C "$trepo" rev-parse HEAD)
# planted negative: new tag at a commit NOT on origin/main still runs the gate
git -C "$trepo" checkout -q -b tagside
printf 'side\n' > "$trepo/side.txt"
git -C "$trepo" add side.txt
git -C "$trepo" commit -qm "[test] tag side"
tside=$(git -C "$trepo" rev-parse HEAD)
git -C "$trepo" checkout -q -
rc=$(run_adapter_line "$trepo" "refs/tags/vOff $tside refs/tags/vOff $ZERO40")
out=$(cat "$TMP/out")
if [ "$rc" = "0" ] && printf '%s' "$out" | grep -q "FRESH-GATE-RAN" && ! printf '%s' "$out" | grep -q "ADMIT new tag"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL tagpush-offmain-runs-gate: rc=%s out<<<%s>>>\n' "$rc" "$out"
fi
# planted negative: a tag move (remote sha set) still runs the gate
tbase=$(git -C "$trepo" rev-parse HEAD~1)
rc=$(run_adapter_line "$trepo" "refs/tags/v1 $ttip refs/tags/v1 $tbase")
out=$(cat "$TMP/out")
if [ "$rc" = "0" ] && printf '%s' "$out" | grep -q "FRESH-GATE-RAN" && ! printf '%s' "$out" | grep -q "ADMIT new tag"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL tagpush-move-runs-gate: rc=%s out<<<%s>>>\n' "$rc" "$out"
fi
# planted negative: a branch push of the same commit still runs the gate
rc=$(run_adapter_line "$trepo" "refs/heads/main $ttip refs/heads/main $tbase")
out=$(cat "$TMP/out")
if [ "$rc" = "0" ] && printf '%s' "$out" | grep -q "FRESH-GATE-RAN" && ! printf '%s' "$out" | grep -q "ADMIT new tag"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL tagpush-branch-runs-gate: rc=%s out<<<%s>>>\n' "$rc" "$out"
fi
# TAGPUSHGATE1 follow-up: the admit judgment uses git's pre-push $1 remote, not
# always origin. Second remote "upstream" has main at the base commit only, so
# the head tag is not on its main while it is on origin's main. The lean
# fixture carries no verdict checker, so the fall-through runs the fast gate.
urepo=$(mktagrepo tagpushremote)
utag=$(git -C "$urepo" rev-parse HEAD)
ubase=$(git -C "$urepo" rev-parse HEAD~1)
git init --template= -q --bare --initial-branch=main "$urepo.upstream.git"
git -C "$urepo" remote add upstream "$urepo.upstream.git"
git -C "$urepo" push -q upstream "$ubase:refs/heads/main"
# pushed to upstream whose main lacks the target: gate runs, no admit
rc=$(run_adapter_line "$urepo" "refs/tags/v2 $utag refs/tags/v2 $ZERO40" upstream)
out=$(cat "$TMP/out")
if [ "$rc" = "0" ] && printf '%s' "$out" | grep -q "FRESH-GATE-RAN" && ! printf '%s' "$out" | grep -q "ADMIT new tag"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL tagpush-remote-mismatch-runs-gate: rc=%s out<<<%s>>>\n' "$rc" "$out"
fi
# TAGPUSHGATE1 rework: a new tag on main skips fresh-gate but never the
# full-suite verdict. The verdict fixtures below carry the real judging script,
# and each seeds its cache by running that script once (the suite runs at seed
# time, never inside the tag push). The gate reads the entry back.
tag_judge_closure="$TMP/tag-judge-closure"
judge_closure "$KITREPO" > "$tag_judge_closure" || exit 1
mktagverdictrepo() {
	name=$1
	failing_suite=${2:-}
	repo=$(mktagrepo "$name")
	# The canonical judge closure includes verdict, store and their PIDGUARD1 helper.
	carry_measurement "$KITREPO" "$repo" || return 1
	# TAGVERDICTSEED1 (ompkit-fehxh): this fixture repo has no remote workers. A main-role verdict
	# takes the release-set branch when the candidate commit carries the tiers marker
	# (scripts/full-suite-verdict.sh:371-378), and that branch refuses every non-local-required file
	# with RELEASE_WORKER_UNAVAILABLE when FULL_SUITE_REMOTE is unset (:644-651) - exit 75 at seed
	# time, so no verdict is ever recorded. Strip the marker from this copy so the seed takes the
	# local complete-suite path over the fixture's stub checkers, as it did before the tiers change.
	grep -v '^# release-test-tiers-v1$' "$repo/scripts/full-suite-verdict.sh" > "$repo/scripts/full-suite-verdict.sh.x" \
		&& mv "$repo/scripts/full-suite-verdict.sh.x" "$repo/scripts/full-suite-verdict.sh" || return 1
	# The judge asks the gate for its worker count (fresh-gate.sh --test-workers) when it records timings.
	# shellcheck disable=SC2016 # literal $#/$1: the generated stub script expands them, not this shell
	printf '#!/bin/sh\nif [ "$#" -eq 1 ] && [ "$1" = "--test-workers" ]; then printf "1\\n"; exit 0; fi\necho FRESH-GATE-RAN\n' > "$repo/scripts/fresh-gate.sh"
	if [ -n "$failing_suite" ]; then
		printf '#!/bin/sh\necho RED-FAIL; exit 1\n' > "$repo/tests/cli/$failing_suite"
		git -C "$repo" add -- "tests/cli/$failing_suite" || return 1
	fi
	git -C "$repo" --literal-pathspecs add --pathspec-from-file="$tag_judge_closure" || return 1
	git -C "$repo" commit -qm "[test] tag verdict judge"
	git -C "$repo" push -q origin HEAD:refs/heads/main
	printf '%s' "$repo"
}
seed_verdict() {
	repo=$1
	sha=$2
	cache=$3
	tag=$4
	seed_arch="$TMP/seed-arch-$tag"
	rm -rf "$seed_arch" "$cache"
	mkdir -p "$seed_arch" "$cache"
	git -C "$repo" archive "$sha" | tar -xf - -C "$seed_arch"
		sh "$repo/scripts/full-suite-verdict.sh" --repo "$repo" --commit "$sha" --judge-role main --archive-dir "$seed_arch" --cache-dir "$cache" >"$TMP/seed-$tag.out" 2>&1
	printf '%s' "$?"
}
# (a) a new tag at main with a cached PASS is admitted and names the verdict;
# fresh-gate never runs and the suite never reruns (no "running the complete suite").
vpass=$(mktagverdictrepo tagpushverdictpass)
vptip=$(git -C "$vpass" rev-parse HEAD)
vpcache="$TMP/tag-verdict-pass-cache"
vseedrc=$(seed_verdict "$vpass" "$vptip" "$vpcache" vpass)
if [ "$vseedrc" = "0" ] && [ -f "$(verdictcache "$vpass" main "$vpcache")" ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL tagpush-verdict-seed-pass: rc=%s out<<<%s>>>\n' "$vseedrc" "$(cat "$TMP/seed-vpass.out")"
fi
export FULL_SUITE_VERDICT_CACHE_DIR="$vpcache"
rc=$(run_adapter_line "$vpass" "refs/tags/v3 $vptip refs/tags/v3 $ZERO40" origin)
out=$(cat "$TMP/out")
if [ "$rc" = "0" ] && printf '%s' "$out" | grep -q "ADMIT new tag v3: .* is an ancestor of origin/main; FULL-SUITE: VERDICT REUSED PASS" \
	&& ! printf '%s' "$out" | grep -q "FRESH-GATE-RAN" && ! printf '%s' "$out" | grep -q "running the complete suite"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL tagpush-admit-verdict-pass: rc=%s out<<<%s>>>\n' "$rc" "$out"
fi
# $1 empty (chain runner drops argv): origin fallback with visible reason, same verdict
rc=$(run_adapter_line "$vpass" "refs/tags/v3 $vptip refs/tags/v3 $ZERO40")
out=$(cat "$TMP/out")
if [ "$rc" = "0" ] && printf '%s' "$out" | grep -q "remote unknown to the hook; judged against origin/main; FULL-SUITE: VERDICT REUSED PASS" \
	&& ! printf '%s' "$out" | grep -q "running the complete suite"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL tagpush-admit-verdict-fallback: rc=%s out<<<%s>>>\n' "$rc" "$out"
fi
unset FULL_SUITE_VERDICT_CACHE_DIR
# (b) a valid cached FAIL is refused; it never admits the tag or runs a suite inside the push.
vfail=$(mktagverdictrepo tagpushverdictfail fail.test.sh)
vftip=$(git -C "$vfail" rev-parse HEAD)
vfcache="$TMP/tag-verdict-fail-cache"
vfseedrc=$(seed_verdict "$vfail" "$vftip" "$vfcache" vfail)
if [ "$vfseedrc" != "0" ] && [ -f "$(verdictcache "$vfail" main "$vfcache")" ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL tagpush-verdict-seed-fail: rc=%s out<<<%s>>>\n' "$vfseedrc" "$(cat "$TMP/seed-vfail.out")"
fi
export FULL_SUITE_VERDICT_CACHE_DIR="$vfcache"
rc=$(run_adapter_line "$vfail" "refs/tags/v4 $vftip refs/tags/v4 $ZERO40" origin)
out=$(cat "$TMP/out")
if [ "$rc" != "0" ] && ! printf '%s' "$out" | grep -q "ADMIT new tag" \
	&& ! printf '%s' "$out" | grep -q "running the complete suite"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL tagpush-verdict-fail-refused: rc=%s out<<<%s>>>\n' "$rc" "$out"
fi
unset FULL_SUITE_VERDICT_CACHE_DIR
# (c) an empty cache is refused; the suite never runs inside the push.
vmiss=$(mktagverdictrepo tagpushverdictmiss)
vmtip=$(git -C "$vmiss" rev-parse HEAD)
vmcache="$TMP/tag-verdict-miss-cache"
mkdir -p "$vmcache"
export FULL_SUITE_VERDICT_CACHE_DIR="$vmcache"
rc=$(run_adapter_line "$vmiss" "refs/tags/v5 $vmtip refs/tags/v5 $ZERO40" origin)
out=$(cat "$TMP/out")
if [ "$rc" != "0" ] && ! printf '%s' "$out" | grep -q "ADMIT new tag" \
	&& ! printf '%s' "$out" | grep -q "running the complete suite"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL tagpush-verdict-miss-refused: rc=%s out<<<%s>>>\n' "$rc" "$out"
fi
unset FULL_SUITE_VERDICT_CACHE_DIR

# COMMITPARITY1: prepare the same gate outside the commit lock and record its
# pass; the push of that same commit reuses it. Any changed input misses.
reuse_count="$TMP/commit-reuse-count"
: > "$reuse_count"
reuse=$(mkrepo commit-reuse 'exit 0' "printf 'x\n' >> '$reuse_count'")
git -C "$reuse" branch -M main
reuse_base=$(git -C "$reuse" rev-parse HEAD)
git -C "$reuse" update-ref refs/remotes/origin/main "$reuse_base"
reuse_member="$reuse/.git/hooks/hooks.d/pre-push/40-omp-kit-fresh-gate"
mkdir -p "${reuse_member%/*}"
cp "$ADAPTER" "$reuse_member"
chmod +x "$reuse_member"
printf 'new\n' > "$reuse/new.txt"
git -C "$reuse" add new.txt
printf '[test] add new\n\nBead: x-1\n' > "$TMP/reuse-msg"
(cd -- "$reuse" && PRE_PUSH_FULL_SUITE=release sh "$KITREPO/scripts/check-commit-gate.sh" --prepare "$TMP/reuse-msg") > "$TMP/reuse-commit-out" 2>&1
reuse_commit_rc=$?
git -C "$reuse" commit -q -F "$TMP/reuse-msg"
reuse_tip=$(git -C "$reuse" rev-parse HEAD)
reuse_push() {
	printf 'refs/heads/main %s refs/heads/main %s\n' "$1" "$reuse_base" | (cd -- "$reuse" && PRE_PUSH_FULL_SUITE=release sh "$reuse_member" origin url > "$TMP/out" 2>&1)
	printf '%s' "$?"
}
rc=$(reuse_push "$reuse_tip")
if [ "$reuse_commit_rc" = 0 ] && [ "$rc" = 0 ] && grep -q 'FRESH-GATE: VERDICT REUSED commit-gate PASS' "$TMP/out" && [ "$(wc -l < "$reuse_count" | tr -d ' ')" = 1 ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL commit-gate-verdict-reused: commit_rc=%s rc=%s runs=%s commit<<<%s>>> out<<<%s>>>\n' "$reuse_commit_rc" "$rc" "$(wc -l < "$reuse_count")" "$(cat "$TMP/reuse-commit-out")" "$(cat "$TMP/out")"
fi
# planted: the same tree and parent under another message is a different commit; the gate runs.
reuse_other=$(git -C "$reuse" commit-tree "$reuse_tip^{tree}" -p "$reuse_base" -m '[test] another message')
rc=$(reuse_push "$reuse_other")
if [ "$rc" = 0 ] && ! grep -q 'VERDICT REUSED' "$TMP/out" && [ "$(wc -l < "$reuse_count" | tr -d ' ')" = 2 ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL commit-gate-other-message-judged: rc=%s runs=%s out<<<%s>>>\n' "$rc" "$(wc -l < "$reuse_count")" "$(cat "$TMP/out")"
fi
# planted: an edited gate file never reuses a record made by the previous gate.
printf '# edited gate\n' >> "$reuse_member"
rc=$(reuse_push "$reuse_tip")
if [ "$rc" = 0 ] && ! grep -q 'VERDICT REUSED' "$TMP/out" && [ "$(wc -l < "$reuse_count" | tr -d ' ')" = 3 ]; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL commit-gate-edited-gate-judged: rc=%s runs=%s out<<<%s>>>\n' "$rc" "$(wc -l < "$reuse_count")" "$(cat "$TMP/out")"
fi

}


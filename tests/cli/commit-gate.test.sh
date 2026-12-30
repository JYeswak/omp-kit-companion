#!/bin/sh
# commit-gate.test.sh -- COMMITPARITY1 (ompkit-9d9fx) contract for scripts/check-commit-gate.sh.
# A fixture repo carries a stub pre-push fresh-gate member that records the ref line and its
# environment, and refuses when the candidate tree holds a file named BROKEN. The real push gate's
# own behavior is covered by pre-push-gate.test.sh; this suite pins how the commit member hands it
# the commit being made.
set -u

REPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
CHECK="${COMMIT_GATE_CHECK:-$REPO/scripts/check-commit-gate.sh}"
PUSH_GATE_CHECK="${PRE_PUSH_GATE_UNDER_TEST:-$REPO/scripts/pre-push-gate.sh}"
case "$PUSH_GATE_CHECK" in /*) ;; *) PUSH_GATE_CHECK="$(pwd -P)/$PUSH_GATE_CHECK" ;; esac
mkdir -p "$REPO/var/agent-tmp" || exit 1
TMP=$(mktemp -d "$REPO/var/agent-tmp/commit-gate-test.$$.XXXXXX") || exit 1 # tempsafe: owned test dir with .owner, removed on exit
printf 'pid=%s label=commit-gate-test repo=%s\n' "$$" "$REPO" > "$TMP/.owner"
trap 'chmod -R u+w "$TMP" 2>/dev/null; find "$TMP" -depth -delete 2>/dev/null' EXIT
pass=0
fail=0
ok() { pass=$((pass + 1)); }
bad() { fail=$((fail + 1)); printf 'FAIL %s\n' "$1"; }

unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
remote="$TMP/remote.git"
git init -q --bare "$remote"
repo="$TMP/repo"
git init -q -b main "$repo"
git -C "$repo" config user.email test@example.invalid
git -C "$repo" config user.name commit-gate-test
printf 'base\n' > "$repo/a.txt"
git -C "$repo" add a.txt
git -C "$repo" commit -qm base --no-verify
git -C "$repo" remote add origin "$remote"
git -C "$repo" push -q origin main 2>/dev/null
git -C "$repo" fetch -q origin
hooks=$(git -C "$repo" rev-parse --git-path hooks)
case "$hooks" in /*) ;; *) hooks="$repo/$hooks" ;; esac
mkdir -p "$hooks/hooks.d/pre-push"
gate="$hooks/hooks.d/pre-push/40-omp-kit-fresh-gate"
cat > "$gate" <<'EOF'
#!/bin/sh
read -r lref lsha rref rsha
printf '%s %s %s %s|%s|%s\n' "$lref" "$lsha" "$rref" "$rsha" "${OMP_KIT_RELEASE_VERDICT:-unset}" "$1" > "$GATE_LOG"
if git ls-tree --name-only "$lsha" | grep -qx BROKEN; then echo "stub gate: RED BROKEN present" >&2; exit 7; fi
exit 0
EOF
chmod +x "$gate"
export GATE_LOG="$TMP/gate.log"
msg="$TMP/msg"
printf 'change [test]\n\nBead: x-1\n' > "$msg"

# 1. GREEN: a staged harmless change is judged; the ref line names a commit whose tree is the staged
#    tree and whose parent is HEAD, against origin/main; the release verdict is opted out.
printf 'more\n' >> "$repo/a.txt"
git -C "$repo" add a.txt
if (cd "$repo" && sh "$CHECK" --prepare "$msg" > "$TMP/out" 2>&1); then ok; else bad "green: rc!=0 $(cat "$TMP/out")"; fi
same() { if [ "$1" = "$2" ]; then ok; else bad "$3: got '$1' want '$2'"; fi; }
refs=$(cut -d'|' -f1 "$GATE_LOG")
IFS=' ' read -r lref cand rref rsha <<EOF
$refs
EOF
same "$lref $rref $rsha" "refs/heads/main refs/heads/main $(git -C "$repo" rev-parse origin/main)" "green: ref line"
same "$(git -C "$repo" rev-parse "$cand^{tree}")" "$(git -C "$repo" write-tree)" "green: candidate tree is the staged tree"
same "$(git -C "$repo" rev-parse "$cand^")" "$(git -C "$repo" rev-parse HEAD)" "green: candidate parent is HEAD"
same "$(cut -d'|' -f2 "$GATE_LOG")" 0 "green: release verdict opted out"
same "$(git -C "$repo" rev-parse HEAD)" "$(git -C "$repo" rev-parse origin/main)" "green: no ref moved"

# 2. RED: a staged file the push gate refuses makes the commit refuse with the gate's status.
printf 'x\n' > "$repo/BROKEN"
git -C "$repo" add BROKEN
if (cd "$repo" && sh "$CHECK" --prepare "$msg" > "$TMP/out" 2>&1); then bad "red: rc=0"; else
	rc=$?
	if [ "$rc" = 7 ] && grep -q 'commit-gate: REFUSED' "$TMP/out"; then ok; else bad "red: rc=$rc $(cat "$TMP/out")"; fi
fi

# 3. GIT_INDEX_FILE (commit --only) is honored: a private index without BROKEN is GREEN even though
#    the shared index stages it.
idx="$TMP/only.index"
GIT_INDEX_FILE="$idx" git -C "$repo" read-tree HEAD
if (cd "$repo" && GIT_INDEX_FILE="$idx" sh "$CHECK" --prepare "$msg" > "$TMP/out" 2>&1); then ok; else bad "only-index: rc!=0 $(cat "$TMP/out")"; fi

# 4. Nothing to mirror: no installed fresh-gate member, or a branch other than main -> admitted.
mv "$gate" "$gate.off"
if (cd "$repo" && sh "$CHECK" --prepare "$msg" > "$TMP/out" 2>&1); then ok; else bad "no-gate: rc!=0"; fi
mv "$gate.off" "$gate"
git -C "$repo" checkout -q -b side
if (cd "$repo" && sh "$CHECK" --prepare "$msg" > "$TMP/out" 2>&1); then ok; else bad "side-branch: rc!=0"; fi


# COMMITONCE1: exercise the real phase dispatcher, not a second selection table.
# Phase bodies are bounded fixture checks here; staged-candidate smoke runs cover
# the actual compiler/harness. An unrelated broken compiler must not block docs,
# while a changed compiler input must still refuse with its original status.
fresh_source=${FRESH_GATE_SOURCE:-$REPO/scripts/fresh-gate.sh}
python3 - "$fresh_source" "$TMP/dispatch-functions.sh" <<'PY'
import sys
from pathlib import Path
source = Path(sys.argv[1]).read_text()
functions = []
for name in ("phase_needed", "run_step", "judge_budget", "run_gate"):
    start = source.find("\n" + name + "() {")
    if start < 0:
        if name == "phase_needed":
            continue  # Incumbent dispatcher has no selector; docs must fail below.
        raise SystemExit("missing gate function: " + name)
    end = source.index("\n}\n", start)
    functions.append(source[start + 1:end + 3])
Path(sys.argv[2]).write_text("".join(functions))
PY
cat > "$TMP/dispatch.sh" <<'EOF'
set -eu
FAST_ONLY=0
. "$1"
SCRIPT_DIR=$2
WORK=$3
CHANGED=$4
COMMIT=fixture
BASE=fixture-base
disk_pressure_flag() { :; }
record_run() { :; }
gate_manifest() { echo manifest >>"$WORK/calls"; }
gate_file_budget_policy() { echo file-budget-policy >>"$WORK/calls"; }
gate_cli_compile() {
	echo cli-compile >>"$WORK/calls"
	[ ! -f "$WORK/BROKEN" ] || return 7
}
gate_cli_boot() { echo cli-boot >>"$WORK/calls"; }
gate_harness() { echo harness-gate >>"$WORK/calls"; }
gate_notes() { echo notes >>"$WORK/calls"; }
gate_readme() { echo readme >>"$WORK/calls"; }
gate_staged() { echo staged >>"$WORK/calls"; }
gate_focused() { echo focused >>"$WORK/calls"; }
run_gate
EOF
dispatch() {
	mkdir -p "$TMP/dispatch-work"
	: >"$TMP/dispatch-work/calls"
	if sh "$TMP/dispatch.sh" "$TMP/dispatch-functions.sh" "$REPO/scripts" "$TMP/dispatch-work" "$1" >"$TMP/dispatch.out" 2>&1; then
		dispatch_rc=0
	else
		dispatch_rc=$?
	fi
}
all_phases='manifest file-budget-policy cli-compile cli-boot harness-gate notes readme staged focused'
dispatch 'src/cli.ts'
same "$dispatch_rc" 0 "code: passing control"
same "$(paste -sd ' ' "$TMP/dispatch-work/calls")" "$all_phases" "code: ordered phases"
printf 'broken compiler input\n' >"$TMP/dispatch-work/BROKEN"
for path in docs/guide.md changelog.d/x-1.md; do
	dispatch "$path"
	same "$dispatch_rc" 0 "$path: unrelated broken compiler skipped"
	same "$(paste -sd ' ' "$TMP/dispatch-work/calls")" 'notes staged focused' "$path: no broad runtime phases"
done
dispatch 'src/cli.ts'
same "$dispatch_rc" 7 "code: planted broken read input refuses"
same "$(paste -sd ' ' "$TMP/dispatch-work/calls")" 'manifest file-budget-policy cli-compile' "code: stop at first red"
rm "$TMP/dispatch-work/BROKEN"
for path in README.md rules/example.md cases/cases.tsv .github/test-budget.json tests/cli/example.test.ts; do
	case "$path" in
		README.md) expected='notes readme staged focused' ;;
		rules/*) expected='manifest harness-gate notes readme staged focused' ;;
		cases/*) expected='harness-gate notes staged focused' ;;
		.github/test-budget.json) expected='file-budget-policy notes staged focused' ;;
		tests/*) expected='notes staged focused' ;;
	esac
	dispatch "$path"
	same "$dispatch_rc" 0 "$path: passing control"
	same "$(paste -sd ' ' "$TMP/dispatch-work/calls")" "$expected" "$path: input-scoped phases"
done
# A mixed diff must take the union, not let its first docs path hide code.
dispatch 'docs/guide.md
src/cli.ts'
same "$(paste -sd ' ' "$TMP/dispatch-work/calls")" "$all_phases" "mixed diff: code still judged"

# HOOKMODE1 (ompkit-jjywbn): a byte-identical 55 aggregator installed without
# +x is skipped by the chain runner. The pre-push member must name that mode
# precondition, not a legacy 41-omp-kit-commit-msg-vlevel that was retired.
pp="$hooks/hooks.d/pre-push/41-omp-kit-pushed-vlevel"
cm="$hooks/hooks.d/commit-msg"
mkdir -p "$hooks/hooks.d/pre-push" "$cm/scripts"
cp "$REPO/scripts/pre-push-verification-level.sh" "$pp" && chmod +x "$pp"
cp "$REPO/scripts/commit-msg-verification-level.sh" "$cm/scripts/commit-msg-verification-level.sh"
cp "$REPO/scripts/check-commit-gate.sh" "$cm/55-omp-kit-commit-gate"
chmod 644 "$cm/55-omp-kit-commit-gate"
head_sha=$(git -C "$repo" rev-parse HEAD)
pair_line="refs/heads/main $head_sha refs/heads/main $head_sha"
if printf '%s\n' "$pair_line" | (cd "$repo" && sh "$pp" origin x) > "$TMP/pp.out" 2>&1; then pp_rc=0; else pp_rc=$?; fi
same "$pp_rc" 4 "hookmode1: non-executable 55 refused"
if grep -q 'not executable' "$TMP/pp.out" && grep -q 'mode' "$TMP/pp.out" && grep -q '55-omp-kit-commit-gate' "$TMP/pp.out"; then ok; else bad "hookmode1: refusal names mode: $(cat "$TMP/pp.out")"; fi
if grep -q '41-omp-kit-commit-msg-vlevel' "$TMP/pp.out"; then bad "hookmode1: refusal names nonexistent legacy 41"; else ok; fi
chmod 755 "$cm/55-omp-kit-commit-gate"
if printf '%s\n' "$pair_line" | (cd "$repo" && sh "$pp" origin x) > "$TMP/pp2.out" 2>&1; then pp_rc=0; else pp_rc=$?; fi
same "$pp_rc" 0 "hookmode1: executable 55 passes level check"

# COMMITADMISSION1 (ompkit-commit-admission-t1qyz): exact sole-parent enrolled main advances use
# one parent-owned bounded admission, bind every verdict input and mode, keep range guards, and
# preserve refs on RED or stalled requests.
# Keep the gate sweep's diagnostic lsof bound short inside these fixture trees.
export OMP_KIT_GATE_SWEEP_LSOF_TICKS=1
ca_fixture() {
	ca_name=$1
	ca_enrolled=${2:-1}
	ca_remote="$TMP/ca-$ca_name-remote.git"
	ca_repo="$TMP/ca-$ca_name"
	git init -q --bare "$ca_remote"
	git init -q -b main "$ca_repo"
	git -C "$ca_repo" config user.email test@example.invalid
	git -C "$ca_repo" config user.name commit-gate-test
	mkdir -p "$ca_repo/scripts" "$ca_repo/tests/cli"
	cp "$REPO/scripts/pysafe.py" "$ca_repo/scripts/pysafe.py"
	cat > "$ca_repo/scripts/suite-metrics.py" <<'SUITE_STUB'
#!/usr/bin/env python3
import sys

raise SystemExit(0)
SUITE_STUB
	printf 'process.exit(0);\n' > "$ca_repo/scripts/affected-tests.ts"
	for ca_test in publishability.test.sh doc-drift.test.sh derived-check.test.sh dispatch-check.test.sh \
		br-shim.test.sh public-files.test.sh commit-msg-bead.test.sh check-pushed-beads.test.sh \
		release-train.test.sh check-staged-br-init.test.sh full-suite-verdict-incomplete.test.sh \
		pre-push-gate.test.sh; do
		printf '#!/bin/sh\nexit 0\n' > "$ca_repo/tests/cli/$ca_test"
	done
	if [ "$ca_enrolled" = 1 ]; then
		printf '#!/bin/sh\n# omp-kit land-admission v1\n' > "$ca_repo/scripts/fresh-gate.sh"
	else
		printf '#!/bin/sh\n' > "$ca_repo/scripts/fresh-gate.sh"
	fi
	cat >> "$ca_repo/scripts/fresh-gate.sh" <<'FRESH_STUB'
mode=legacy
commit=
base=
prev=
for arg in "$@"; do
	if [ "$arg" = --admission ]; then mode=admission; fi
	if [ "$prev" = --commit ]; then commit=$arg; fi
	if [ "$prev" = --base ]; then base=$arg; fi
	prev=$arg
done
if [ "$mode" = admission ]; then
	if [ "${STALL_ADMISSION:-0}" = 1 ]; then sleep 30; fi
	if [ "${RED_ADMISSION:-0}" = 1 ]; then
		printf 'FRESH-GATE: RED: required admission check staged refused the candidate\n' >&2
		exit 3
	fi
	printf '%s %s\n' "$commit" "$base" >> "$ADMISSION_JUDGE_LOG"
	printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\n' "$commit" "$base"
	exit 0
fi
printf 'legacy %s\n' "$*" >> "$LEGACY_TEST_MARKER"
exit 0
FRESH_STUB
	cat > "$ca_repo/scripts/check-push-identity.sh" <<'IDENTITY_STUB'
#!/bin/sh
if [ "${RANGE_RED_PUSH:-0}" = 1 ]; then
	printf 'fixture push-identity RED range guard\n' >&2
	exit 9
fi
printf 'seat=fixture\n'
IDENTITY_STUB
	git -C "$ca_repo" add scripts tests
	git -C "$ca_repo" commit -qm base --no-verify
	git -C "$ca_repo" remote add origin "$ca_remote"
	git -C "$ca_repo" push -q origin main 2>/dev/null
	git -C "$ca_repo" fetch -q origin
	ca_hooks=$(git -C "$ca_repo" rev-parse --git-path hooks)
	case "$ca_hooks" in /*) ;; *) ca_hooks="$ca_repo/$ca_hooks" ;; esac
	mkdir -p "$ca_hooks/hooks.d/pre-push"
	cp "$PUSH_GATE_CHECK" "$ca_hooks/hooks.d/pre-push/40-omp-kit-fresh-gate"
	chmod +x "$ca_hooks/hooks.d/pre-push/40-omp-kit-fresh-gate"
	printf '#!/bin/sh\nexec sh %s "$@"\n' "$CHECK" > "$ca_hooks/commit-msg"
	chmod +x "$ca_hooks/commit-msg"
	printf '#!/bin/sh\nexec sh %s "$@"\n' "$ca_hooks/hooks.d/pre-push/40-omp-kit-fresh-gate" > "$ca_hooks/pre-push"
	chmod +x "$ca_hooks/pre-push"
	ca_base=$(git -C "$ca_repo" rev-parse HEAD)
	ca_msg="$TMP/ca-$ca_name.msg"
	ca_judge="$TMP/ca-$ca_name.admission"
	ca_legacy="$TMP/ca-$ca_name.legacy"
	: > "$ca_judge"
	: > "$ca_legacy"
}
ca_prepare() {
	(cd "$ca_repo" && PRE_PUSH_FULL_SUITE=release OMP_KIT_COMMIT_ADMISSION=0 \
		ADMISSION_JUDGE_LOG="$ca_judge" LEGACY_TEST_MARKER="$ca_legacy" \
		RED_ADMISSION="${RED_ADMISSION:-0}" STALL_ADMISSION="${STALL_ADMISSION:-0}" \
		OMP_KIT_COMMIT_ADMISSION_TIMEOUT_S="${OMP_KIT_COMMIT_ADMISSION_TIMEOUT_S:-60}" \
		sh "$CHECK" --prepare "$ca_msg" > "$ca_out" 2>&1)
}
ca_push() {
	(cd "$ca_repo" && PRE_PUSH_FULL_SUITE="${PUSH_POLICY:-release}" OMP_KIT_COMMIT_ADMISSION=0 \
		ADMISSION_JUDGE_LOG="$ca_judge" LEGACY_TEST_MARKER="$ca_legacy" \
		RANGE_RED_PUSH="${RANGE_RED_PUSH:-0}" \
		git push origin main > "$ca_out" 2>&1)
}
ca_count() { wc -l < "$1" | tr -d ' '; }

# [a] Control: staged exact enrolled main candidate and its bare-origin push use one parent judge
# and zero legacy-test marker runs.
ca_fixture control 1
ca_out="$TMP/ca-control.out"
printf 'change\n' > "$ca_repo/change.txt"
git -C "$ca_repo" add change.txt
printf '[test] admission candidate\n\nBead: fixture-1\n' > "$ca_msg"
if ca_prepare; then ca_rc=0; else ca_rc=$?; fi
same "$ca_rc" 0 "admission control: prepare"
if grep -q 'commit-gate: ADMITTED' "$ca_out" && ! grep -q 'commit-gate: GREEN' "$ca_out"; then ok; else bad "admission control: prepared output not typed admission: $(cat "$ca_out")"; fi
same "$(ca_count "$ca_judge")" 1 "admission control: one parent admission judge on prepare"
same "$(ca_count "$ca_legacy")" 0 "admission control: zero legacy marker runs on prepare"
if (cd "$ca_repo" && PRE_PUSH_FULL_SUITE=release OMP_KIT_COMMIT_ADMISSION=0 \
	ADMISSION_JUDGE_LOG="$ca_judge" LEGACY_TEST_MARKER="$ca_legacy" \
	sh "$CHECK" "$ca_msg" > "$ca_out" 2>&1); then ca_rc=0; else ca_rc=$?; fi
same "$ca_rc" 0 "admission control: commit-msg verifies admission record"
if grep -q 'VERIFIED prepared tree' "$ca_out" && grep -q 'bounded admission' "$ca_out"; then ok; else bad "admission control: verify output: $(cat "$ca_out")"; fi
same "$(ca_count "$ca_judge")" 1 "admission control: verify does not rerun parent judge"
if (cd "$ca_repo" && PRE_PUSH_FULL_SUITE=release OMP_KIT_COMMIT_ADMISSION=0 \
	ADMISSION_JUDGE_LOG="$ca_judge" LEGACY_TEST_MARKER="$ca_legacy" \
	git commit -q -F "$ca_msg" > "$ca_out" 2>&1); then ca_rc=0; else ca_rc=$?; fi
same "$ca_rc" 0 "admission control: commit through commit-msg"
ca_control_tip=$(git -C "$ca_repo" rev-parse HEAD)
if ca_push; then ca_rc=0; else ca_rc=$?; fi
same "$ca_rc" 0 "admission control: bare-origin push"
same "$(git -C "$ca_remote" rev-parse refs/heads/main)" "$ca_control_tip" "admission control: public ref advanced"
if grep -q 'FRESH-GATE: VERDICT REUSED commit-admission PASS' "$ca_out"; then ok; else bad "admission control: push did not reuse admission: $(cat "$ca_out")"; fi
same "$(ca_count "$ca_judge")" 1 "admission control: prepare plus push use one parent judge"
same "$(ca_count "$ca_legacy")" 0 "admission control: zero legacy-test marker runs"

# [a/c] Range guard: a push with a valid admission record still runs the remaining range checks
# before its receipt, so RED leaves the public and local refs unchanged.
ca_fixture range-red 1
ca_out="$TMP/ca-range-red.out"
printf 'change\n' > "$ca_repo/change.txt"
git -C "$ca_repo" add change.txt
printf '[test] range guard candidate\n\nBead: fixture-2\n' > "$ca_msg"
	ca_prepare
	ca_before_remote=$(git -C "$ca_remote" rev-parse refs/heads/main)
if (cd "$ca_repo" && PRE_PUSH_FULL_SUITE=release OMP_KIT_COMMIT_ADMISSION=0 \
	ADMISSION_JUDGE_LOG="$ca_judge" LEGACY_TEST_MARKER="$ca_legacy" \
	git commit -q -F "$ca_msg" >/dev/null 2>&1); then ca_rc=0; else ca_rc=$?; fi
same "$ca_rc" 0 "range red: controlled commit"
ca_range_local=$(git -C "$ca_repo" rev-parse HEAD)
if (RANGE_RED_PUSH=1; ca_push); then ca_rc=0; else ca_rc=$?; fi
if [ "$ca_rc" != 0 ] && grep -q 'RED push-identity' "$ca_out" && ! grep -q 'VERDICT REUSED commit-admission' "$ca_out"; then ok; else bad "range red: expected range refusal before reuse: rc=$ca_rc $(cat "$ca_out")"; fi
same "$(git -C "$ca_remote" rev-parse refs/heads/main)" "$ca_before_remote" "range red: public ref unchanged"
same "$(git -C "$ca_repo" rev-parse HEAD)" "$ca_range_local" "range red: local ref unchanged"
same "$(ca_count "$ca_judge")" 1 "range red: range failure ran no second parent judge"

# [a] RED request refuses and leaves local and public refs unchanged.
ca_fixture red-request 1
ca_out="$TMP/ca-red-request.out"
printf 'change\n' > "$ca_repo/change.txt"
git -C "$ca_repo" add change.txt
printf '[test] red admission candidate\n\nBead: fixture-3\n' > "$ca_msg"
if (RED_ADMISSION=1; ca_prepare); then ca_rc=0; else ca_rc=$?; fi
if [ "$ca_rc" != 0 ] && grep -q 'RED commit-admission' "$ca_out"; then ok; else bad "red request: rc=$ca_rc $(cat "$ca_out")"; fi
same "$(git -C "$ca_repo" rev-parse HEAD)" "$ca_base" "red request: local ref unchanged"
same "$(git -C "$ca_remote" rev-parse refs/heads/main)" "$ca_base" "red request: public ref unchanged"
if ls "$ca_repo/.git/omp-kit/commit-gate-pass"/admission-* >/dev/null 2>&1; then bad "red request: wrote admission record"; else ok; fi

# [a] Stalled request refuses within its bound and leaves refs unchanged.
ca_fixture stall-request 1
ca_out="$TMP/ca-stall-request.out"
printf 'change\n' > "$ca_repo/change.txt"
git -C "$ca_repo" add change.txt
printf '[test] stalled admission candidate\n\nBead: fixture-4\n' > "$ca_msg"
if (STALL_ADMISSION=1; OMP_KIT_COMMIT_ADMISSION_TIMEOUT_S=1; ca_prepare); then ca_rc=0; else ca_rc=$?; fi
if [ "$ca_rc" != 0 ] && grep -q 'RED commit-admission' "$ca_out"; then ok; else bad "stall request: rc=$ca_rc $(cat "$ca_out")"; fi
same "$(git -C "$ca_repo" rev-parse HEAD)" "$ca_base" "stall request: local ref unchanged"
same "$(git -C "$ca_remote" rev-parse refs/heads/main)" "$ca_base" "stall request: public ref unchanged"
if ls "$ca_repo/.git/omp-kit/commit-gate-pass"/admission-* >/dev/null 2>&1; then bad "stall request: wrote admission record"; else ok; fi

# [c] Binding: changed tree, message, parent, remote base, gate and mode cannot reuse admission.
ca_fixture bind-tree 1
ca_out="$TMP/ca-bind.out"
printf 'one\n' > "$ca_repo/change.txt"
git -C "$ca_repo" add change.txt
printf '[test] binding candidate\n\nBead: fixture-5\n' > "$ca_msg"
ca_prepare
(cd "$ca_repo" && PRE_PUSH_FULL_SUITE=release OMP_KIT_COMMIT_ADMISSION=0 \
	ADMISSION_JUDGE_LOG="$ca_judge" LEGACY_TEST_MARKER="$ca_legacy" \
	git commit -q -F "$ca_msg" >/dev/null 2>&1)
ca_bound_tip=$(git -C "$ca_repo" rev-parse HEAD)
ca_bound_tree=$(git -C "$ca_repo" rev-parse "HEAD^{tree}")
# changed tree: a same-message sibling commit misses admission and runs legacy judgment.
ca_new_blob=$(printf 'two\n' | git -C "$ca_repo" hash-object -w --stdin)
ca_bind_index="$TMP/ca-bind-tree.index"
GIT_INDEX_FILE="$ca_bind_index" git -C "$ca_repo" read-tree "$ca_bound_tree"
GIT_INDEX_FILE="$ca_bind_index" git -C "$ca_repo" update-index --add --cacheinfo 100644 "$ca_new_blob" change.txt
ca_new_tree=$(GIT_INDEX_FILE="$ca_bind_index" git -C "$ca_repo" write-tree)
ca_sibling=$(git -C "$ca_repo" commit-tree "$ca_new_tree" -p "$ca_base" -F "$ca_msg")
if ca_push; then ca_rc=0; else ca_rc=$?; fi
same "$ca_rc" 0 "binding: reused control push"
same "$(ca_count "$ca_judge")" 1 "binding: control push reused without judge"
if ! grep -q 'VERDICT REUSED commit-admission' "$ca_out"; then bad "binding: control push output missing reuse"; else ok; fi
# The remote main is ca_bound_tip; a same-message/parent/base sibling tree is non-FF, so invoke
# the installed gate directly at the exact push boundary.
if printf 'refs/heads/main %s refs/heads/main %s\n' "$ca_sibling" "$ca_base" | \
	(cd "$ca_repo" && PRE_PUSH_FULL_SUITE=release OMP_KIT_COMMIT_ADMISSION=0 \
		ADMISSION_JUDGE_LOG="$ca_judge" LEGACY_TEST_MARKER="$ca_legacy" \
		sh "$ca_hooks/hooks.d/pre-push/40-omp-kit-fresh-gate" origin origin) > "$ca_out" 2>&1; then ca_rc=0; else ca_rc=$?; fi
same "$ca_rc" 0 "binding changed tree: judged without admission"
if ! grep -q 'VERDICT REUSED commit-admission' "$ca_out" && [ "$(ca_count "$ca_judge")" = 1 ] && [ "$(ca_count "$ca_legacy")" -gt 0 ]; then ok; else bad "binding changed tree reused admission: $(cat "$ca_out")"; fi
# changed message: same tree/parent/base, different normalized message.
ca_other_msg=$(git -C "$ca_repo" commit-tree "$ca_bound_tree" -p "$ca_base" -m 'test: another message [test]')
: > "$ca_legacy"
if printf 'refs/heads/main %s refs/heads/main %s\n' "$ca_other_msg" "$ca_base" | \
	(cd "$ca_repo" && PRE_PUSH_FULL_SUITE=release OMP_KIT_COMMIT_ADMISSION=0 \
		ADMISSION_JUDGE_LOG="$ca_judge" LEGACY_TEST_MARKER="$ca_legacy" \
		sh "$ca_hooks/hooks.d/pre-push/40-omp-kit-fresh-gate" origin origin) > "$ca_out" 2>&1; then ca_rc=0; else ca_rc=$?; fi
same "$ca_rc" 0 "binding changed message: judged without admission"
if ! grep -q 'VERDICT REUSED commit-admission' "$ca_out" && [ "$(ca_count "$ca_judge")" = 1 ] && [ "$(ca_count "$ca_legacy")" -gt 0 ]; then ok; else bad "binding changed message reused admission: $(cat "$ca_out")"; fi
# changed parent: a sole-parent advance whose parent is not the remote base does not enter exact admission.
ca_side=$(git -C "$ca_repo" commit-tree "$ca_bound_tree" -p "$ca_base" -m 'test: intermediate [test]')
ca_parent_changed=$(git -C "$ca_repo" commit-tree "$ca_bound_tree" -p "$ca_side" -m 'test: binding candidate [test]')
: > "$ca_legacy"
if printf 'refs/heads/main %s refs/heads/main %s\n' "$ca_parent_changed" "$ca_base" | \
	(cd "$ca_repo" && PRE_PUSH_FULL_SUITE=release OMP_KIT_COMMIT_ADMISSION=0 \
		ADMISSION_JUDGE_LOG="$ca_judge" LEGACY_TEST_MARKER="$ca_legacy" \
		sh "$ca_hooks/hooks.d/pre-push/40-omp-kit-fresh-gate" origin origin) > "$ca_out" 2>&1; then ca_rc=0; else ca_rc=$?; fi
same "$ca_rc" 0 "binding changed parent: legacy path"
if ! grep -q 'VERDICT REUSED commit-admission' "$ca_out" && [ "$(ca_count "$ca_judge")" = 1 ] && [ "$(ca_count "$ca_legacy")" -gt 0 ]; then ok; else bad "binding changed parent reused admission: $(cat "$ca_out")"; fi
# non-sole-parent merge cannot enter exact admission.
ca_merge=$(git -C "$ca_repo" commit-tree "$ca_bound_tree" -p "$ca_base" -p "$ca_side" -m 'test: merge candidate [test]')
: > "$ca_legacy"
if printf 'refs/heads/main %s refs/heads/main %s\n' "$ca_merge" "$ca_base" | \
	(cd "$ca_repo" && PRE_PUSH_FULL_SUITE=release OMP_KIT_COMMIT_ADMISSION=0 \
		ADMISSION_JUDGE_LOG="$ca_judge" LEGACY_TEST_MARKER="$ca_legacy" \
		sh "$ca_hooks/hooks.d/pre-push/40-omp-kit-fresh-gate" origin origin) > "$ca_out" 2>&1; then ca_rc=0; else ca_rc=$?; fi
same "$ca_rc" 0 "binding merge: legacy path"
if ! grep -q 'VERDICT REUSED commit-admission' "$ca_out" && [ "$(ca_count "$ca_judge")" = 1 ] && [ "$(ca_count "$ca_legacy")" -gt 0 ]; then ok; else bad "binding merge entered exact admission: $(cat "$ca_out")"; fi
# changed actual remote base: the recorded admission was bound to the old base.
: > "$ca_legacy"
if printf 'refs/heads/main %s refs/heads/main %s\n' "$ca_bound_tip" "$ca_side" | \
	(cd "$ca_repo" && PRE_PUSH_FULL_SUITE=release OMP_KIT_COMMIT_ADMISSION=0 \
		ADMISSION_JUDGE_LOG="$ca_judge" LEGACY_TEST_MARKER="$ca_legacy" \
		sh "$ca_hooks/hooks.d/pre-push/40-omp-kit-fresh-gate" origin origin) > "$ca_out" 2>&1; then ca_rc=0; else ca_rc=$?; fi
same "$ca_rc" 0 "binding moved base: refused stale exact admission, judged legacy"
if ! grep -q 'VERDICT REUSED commit-admission' "$ca_out" && [ "$(ca_count "$ca_judge")" = 1 ] && [ "$(ca_count "$ca_legacy")" -gt 0 ]; then ok; else bad "binding moved base reused admission: $(cat "$ca_out")"; fi
# changed installed gate: same commit/tree/parent/base/message, edited mirror blob misses.
printf '\n# edited installed mirror\n' >> "$ca_hooks/hooks.d/pre-push/40-omp-kit-fresh-gate"
: > "$ca_legacy"
if printf 'refs/heads/main %s refs/heads/main %s\n' "$ca_bound_tip" "$ca_base" | \
	(cd "$ca_repo" && PRE_PUSH_FULL_SUITE=release OMP_KIT_COMMIT_ADMISSION=0 \
		ADMISSION_JUDGE_LOG="$ca_judge" LEGACY_TEST_MARKER="$ca_legacy" \
		sh "$ca_hooks/hooks.d/pre-push/40-omp-kit-fresh-gate" origin origin) > "$ca_out" 2>&1; then ca_rc=0; else ca_rc=$?; fi
same "$ca_rc" 0 "binding changed gate: judged without admission"
if ! grep -q 'VERDICT REUSED commit-admission' "$ca_out" && [ "$(ca_count "$ca_judge")" = 1 ] && [ "$(ca_count "$ca_legacy")" -gt 0 ]; then ok; else bad "binding changed gate reused admission: $(cat "$ca_out")"; fi

# [c] Full release policy neither reads nor upgrades short admission PASS.
ca_fixture full-mode 1
ca_out="$TMP/ca-full.out"
printf 'full\n' > "$ca_repo/full.txt"
git -C "$ca_repo" add full.txt
printf '[test] full policy candidate\n\nBead: fixture-6\n' > "$ca_msg"
ca_prepare
if (cd "$ca_repo" && PRE_PUSH_FULL_SUITE=release OMP_KIT_COMMIT_ADMISSION=0 \
	ADMISSION_JUDGE_LOG="$ca_judge" LEGACY_TEST_MARKER="$ca_legacy" \
	git commit -q -F "$ca_msg" >/dev/null 2>&1); then ca_rc=0; else ca_rc=$?; fi
same "$ca_rc" 0 "full mode: controlled commit"
: > "$ca_legacy"
if printf 'refs/heads/main %s refs/heads/main %s\n' "$(git -C "$ca_repo" rev-parse HEAD)" "$ca_base" | \
	(cd "$ca_repo" && PRE_PUSH_FULL_SUITE=push OMP_KIT_COMMIT_ADMISSION=0 \
		ADMISSION_JUDGE_LOG="$ca_judge" LEGACY_TEST_MARKER="$ca_legacy" \
		sh "$ca_hooks/hooks.d/pre-push/40-omp-kit-fresh-gate" origin origin) > "$ca_out" 2>&1; then ca_rc=0; else ca_rc=$?; fi
same "$ca_rc" 0 "full mode: push-policy path ran"
if ! grep -q 'VERDICT REUSED commit-admission' "$ca_out" && [ "$(ca_count "$ca_judge")" = 1 ] && [ "$(ca_count "$ca_legacy")" -gt 0 ]; then ok; else bad "full mode read short PASS: $(cat "$ca_out")"; fi
# Full policy prepare also does not mint short admission.
ca_fixture full-prepare 1
ca_out="$TMP/ca-full-prepare.out"
printf 'full\n' > "$ca_repo/full.txt"
git -C "$ca_repo" add full.txt
printf '[test] full prepare candidate\n\nBead: fixture-7\n' > "$ca_msg"
if (cd "$ca_repo" && PRE_PUSH_FULL_SUITE=push OMP_KIT_COMMIT_ADMISSION=0 \
	ADMISSION_JUDGE_LOG="$ca_judge" LEGACY_TEST_MARKER="$ca_legacy" \
	sh "$CHECK" --prepare "$ca_msg" > "$ca_out" 2>&1); then ca_rc=0; else ca_rc=$?; fi
same "$ca_rc" 0 "full prepare: legacy path succeeds"
if [ "$(ca_count "$ca_judge")" = 0 ] && [ "$(ca_count "$ca_legacy")" -gt 0 ] && ! grep -q 'ADMITTED' "$ca_out"; then ok; else bad "full prepare entered short admission: $(cat "$ca_out")"; fi

# [c] Unenrolled parent never enters exact admission.
ca_fixture unenrolled 0
ca_out="$TMP/ca-unenrolled.out"
printf 'unenrolled\n' > "$ca_repo/unenrolled.txt"
git -C "$ca_repo" add unenrolled.txt
printf '[test] unenrolled candidate\n\nBead: fixture-8\n' > "$ca_msg"
if ca_prepare; then ca_rc=0; else ca_rc=$?; fi
same "$ca_rc" 0 "unenrolled: legacy prepare succeeds"
if [ "$(ca_count "$ca_judge")" = 0 ] && [ "$(ca_count "$ca_legacy")" -gt 0 ] && ! grep -q 'ADMITTED' "$ca_out"; then ok; else bad "unenrolled entered exact admission: $(cat "$ca_out")"; fi

printf 'commit-gate: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" -eq 0 ]

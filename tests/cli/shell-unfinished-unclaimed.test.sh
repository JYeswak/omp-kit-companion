#!/bin/sh
# shell-unfinished-unclaimed.test.sh — CHKCONTRACT1 (ompkit-lt9kl).
# A kept shell suite with no complete record before the deadline is unfinished even when no
# worker ever claimed it. shell_unfinished is read from the judge under test (the default is
# scripts/full-suite-verdict.sh; FULL_SUITE_VERDICT_UNDER_TEST lets a planted-negative run
# point at the parent's copy). With one claimed suite and one unclaimed suite, both without a
# complete JSON record, the unclaimed suite must be named; the parent function names only the
# claimed one, so this test fails by assertion against the parent judge.
set -u

KITROOT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
VERDICT=${FULL_SUITE_VERDICT_UNDER_TEST:-"$KITROOT_DIR/scripts/full-suite-verdict.sh"}
# OVNFSARCHIVE1 (ompkit-z0ck6): an ovnfs checkout (.git is a file) hangs access() on var/agent-tmp; stage scratch on the local gate-work root.
REPO_TMP="$KITROOT_DIR/var/agent-tmp"; [ ! -f "$KITROOT_DIR/.git" ] || REPO_TMP="${OMP_KIT_GATE_WORK_ROOT:-${XDG_STATE_HOME:-$HOME/.local/state}/omp-kit/gate-work}"
mkdir -p "$REPO_TMP" || exit 1
# shellcheck source=scripts/kitlib-tmp.sh
. "$KITROOT_DIR/scripts/kitlib-tmp.sh"
KITLIB_TMP_ROOT=$REPO_TMP
kitlib_tmp TMP shell-unfinished-unclaimed-test || exit 1

pass=0
fail=0
ok() { pass=$((pass + 1)); echo "ok - $1"; }
not_ok() { fail=$((fail + 1)); echo "not ok - $1"; }

# shell_unfinished: the judge's own function text, so its parent version is compared exactly.
awk -v name=shell_unfinished '$0 ~ "^" name "\\(\\) \\{$" { on = 1 } on { print } on && /^}$/ { exit }' "$VERDICT" >"$TMP/shell_unfinished.sh"
if ! grep -q '^shell_unfinished() {$' "$TMP/shell_unfinished.sh"; then
	not_ok "could not read shell_unfinished from $VERDICT"
	echo "shell-unfinished-unclaimed: pass=$pass fail=$fail"
	exit 1
fi
# shellcheck disable=SC1090,SC1091
. "$TMP/shell_unfinished.sh"

# Suite 1 was claimed (its claim dir exists) and has no complete record; suite 2 was never
# claimed (no claim dir and no native log) and has no complete record either.
SHELL_DIR="$TMP/shell-stage"
METRICS_DIR="$TMP/metrics"
mkdir -p "$SHELL_DIR/1.claim" "$METRICS_DIR" || exit 1
# shellcheck disable=SC2034 # shell_unfinished reads kept_shell and timeout_at_ms after sourcing
kept_shell="tests/cli/claimed.test.sh tests/cli/unclaimed.test.sh"
# shellcheck disable=SC2034 # shell_unfinished reads kept_shell and timeout_at_ms after sourcing
timeout_at_ms=0
unfinished=$(shell_unfinished)

if [ "$unfinished" = " tests/cli/claimed.test.sh tests/cli/unclaimed.test.sh" ]; then
	ok "an unclaimed kept shell suite is named unfinished at the deadline"
else
	not_ok "an unclaimed kept shell suite is not named unfinished at the deadline (got '$unfinished')"
fi

echo "shell-unfinished-unclaimed: pass=$pass fail=$fail"
[ "$fail" -eq 0 ]

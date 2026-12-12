#!/bin/sh
# CIPREPPAR1 (ompkit-vsg6s.3): run the hosted fast lane's two independent provisioning branches together.
#
# The lane installs pinned user-space tools (npm/TS/OMP plus the verified br asset) and signed Ubuntu
# bubblewrap. They share nothing, so this join launches both, waits for both, and only then lets the
# caller continue: either branch failing ends provisioning with the failing side named, and the caller's
# later steps (test selection, quarantine, tests) never start. No catch-and-continue, no silent branch.
#
# Usage:
#   PREP_LEFT=path/to/left.sh PREP_RIGHT=path/to/right.sh \
#     [PREP_LEFT_NAME='pinned tools (npm, br)'] [PREP_RIGHT_NAME='bubblewrap (apt)'] \
#     sh scripts/ci-prep-parallel.sh [advisory-command ...]
#
# Each PREP_* is a shell script run with bash (the workflow's own step shell; the apt branch keeps the
# array form it was written with), so the branch bodies (version pins, br checksum, apt sources
# lock-down) stay exactly where they already live; the join only owns the schedule, the wait, the named
# failure and the child reaping. Success prints both start markers before either finish line, then one
# gate line; the caller may proceed only after that gate line.
set -u

# PIDGUARD1: destructive signals go through the kit's own helper (rejects pid 0/1 and sentinels).
# shellcheck source=kitlib-proc.sh
# shellcheck disable=SC1091
. "$(CDPATH='' cd -- "$(/usr/bin/dirname "$0")" && pwd -P)/kitlib-proc.sh"

LEFT=${PREP_LEFT:?PREP_LEFT names the first branch script}
RIGHT=${PREP_RIGHT:?PREP_RIGHT names the second branch script}
LEFT_NAME=${PREP_LEFT_NAME:-left}
RIGHT_NAME=${PREP_RIGHT_NAME:-right}
# TEMPSAFE: no bare /tmp default; the caller (the workflow step, or the test) names the log dir.
LOG_DIR=${PREP_LOG_DIR:-${RUNNER_TEMP:?PREP_LOG_DIR or RUNNER_TEMP must name the log directory for this join}}
BRANCH_SHELL=${PREP_BRANCH_SHELL:-bash}
command -v "$BRANCH_SHELL" >/dev/null 2>&1 || { echo "CIPREPPAR1 FAILED branches: $BRANCH_SHELL not on PATH" >&2; exit 1; }
mkdir -p "$LOG_DIR"

left_pid=
right_pid=
advisory_pid=
reap() {
	# Signal only children this launcher started.
	[ -z "$left_pid" ] || kitlib_signal TERM "$left_pid" 2>/dev/null || true
	[ -z "$right_pid" ] || kitlib_signal TERM "$right_pid" 2>/dev/null || true
	[ -z "$advisory_pid" ] || kitlib_signal TERM "$advisory_pid" 2>/dev/null || true
}
trap 'reap; exit 1' INT TERM HUP

printf 'CIPREPPAR1 start %s\n' "$LEFT_NAME"
"$BRANCH_SHELL" "$LEFT" >"$LOG_DIR/left.log" 2>&1 &
left_pid=$!
printf 'CIPREPPAR1 start %s\n' "$RIGHT_NAME"
"$BRANCH_SHELL" "$RIGHT" >"$LOG_DIR/right.log" 2>&1 &
right_pid=$!
if [ "$#" -gt 0 ]; then
	printf 'CITSCOVERLAP1 start advisory typecheck\n'
	"$@" >"$LOG_DIR/advisory.log" 2>&1 &
	advisory_pid=$!
fi

left_rc=0
right_rc=0
wait "$left_pid" || left_rc=$?
left_pid=
printf 'CIPREPPAR1 finish %s rc=%s\n' "$LEFT_NAME" "$left_rc"
wait "$right_pid" || right_rc=$?
right_pid=
printf 'CIPREPPAR1 finish %s rc=%s\n' "$RIGHT_NAME" "$right_rc"

failed=0
if [ "$left_rc" != 0 ]; then
	printf 'CIPREPPAR1 FAILED %s rc=%s\n' "$LEFT_NAME" "$left_rc" >&2
	sed 's/^/  [left] /' "$LOG_DIR/left.log" >&2 || true
	failed=1
fi
if [ "$right_rc" != 0 ]; then
	printf 'CIPREPPAR1 FAILED %s rc=%s\n' "$RIGHT_NAME" "$right_rc" >&2
	sed 's/^/  [right] /' "$LOG_DIR/right.log" >&2 || true
	failed=1
fi
if [ "$failed" != 0 ]; then
	# Required RED never pays the advisory deadline. Cancel only this owned child.
	if [ -n "$advisory_pid" ]; then
		kitlib_signal TERM "$advisory_pid" 2>/dev/null || true
		wait "$advisory_pid" || true
	fi
	exit 1
fi
if [ -n "$advisory_pid" ]; then
	advisory_rc=0
	wait "$advisory_pid" || advisory_rc=$?
	advisory_pid=
	printf 'CITSCOVERLAP1 joined advisory typecheck rc=%s\n' "$advisory_rc"
	sed 's/^/  [typecheck] /' "$LOG_DIR/advisory.log" || true
	if [ "$advisory_rc" != 0 ] && [ "${GITHUB_ACTIONS:-}" = true ]; then
		printf '::warning title=Advisory TypeScript ratchet::TypeScript ratchet exited %s; see provisioning logs.\n' "$advisory_rc"
	fi
fi
printf 'CIPREPPAR1 both branches passed\n'

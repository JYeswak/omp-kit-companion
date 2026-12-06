#!/bin/sh
# run-isolation-matrix.sh — run one test under both isolation modes (ompkit-bfcdo, MATRIXRUN1).
#
#   sh scripts/run-isolation-matrix.sh TEST [BUN-TEST-ARG...]
#
# Runs `bun test ./TEST [ARG...]` twice: once with OMP_KIT_ISOLATION=ovnfs, then with
# OMP_KIT_ISOLATION=shared. Every argument after TEST goes to `bun test` unchanged in each
# leg, so `-t NAME` selects the same case under both modes. Both legs always run; each leg's
# exit status is printed as `MATRIX mode=<mode> rc=<rc>`. Exit 0 when both pass, 1 when either
# fails (a missing TEST fails both legs), 2 for a usage error.
#
# The variable is set on each leg's command only, so the caller's own OMP_KIT_ISOLATION
# (set or unset) is untouched when the runner returns.

set -u

if [ "$#" -lt 1 ] || [ -z "$1" ]; then
	printf 'usage: sh scripts/run-isolation-matrix.sh TEST [BUN-TEST-ARG...]\n' >&2
	exit 2
fi
TEST=$1
shift

case $TEST in
	/* | ./* | ../*) path=$TEST ;;
	*) path=./$TEST ;;
esac

rc_all=0
for mode in ovnfs shared; do
	if [ -f "$TEST" ]; then
		OMP_KIT_ISOLATION=$mode bun test "$path" "$@"
		rc=$?
	else
		printf 'MATRIX_TEST_MISSING: %s is not a file\n' "$TEST" >&2
		rc=1
	fi
	printf 'MATRIX mode=%s rc=%s\n' "$mode" "$rc"
	if [ "$rc" -ne 0 ]; then rc_all=1; fi
done

if [ "$rc_all" -eq 0 ]; then
	printf 'MATRIX PASS: %s passed under ovnfs and shared\n' "$TEST"
else
	printf 'MATRIX FAIL: %s failed under at least one mode\n' "$TEST"
fi
exit "$rc_all"

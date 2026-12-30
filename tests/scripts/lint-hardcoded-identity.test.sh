#!/bin/sh
# IDENTLINT1 (ompkit-zum7i.345.1): hardcoded seat names and home paths are
# refused in source, while a fixture constant marked with `identlint:allow`
# passes. IDENT_LINT overrides the script under test so plant-parent can run
# this box against the parent (where the module is absent).
set -u

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P) || exit 1
LINT=${IDENT_LINT:-"$ROOT/scripts/lint-hardcoded-identity.py"}
case "$LINT" in
	/*) ;;
	*) LINT="$PWD/$LINT" ;;
esac

if [ ! -f "$LINT" ]; then
	printf 'FAIL: lint script is missing: %s\n' "$LINT" >&2
	exit 1
fi

# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
kitlib_tmp TMP identlint-test || exit 1
TMP=$(CDPATH='' cd -- "$TMP" && pwd -P) || exit 1

run_lint() {
	python3 -B -c '
import runpy
import sys

lint = sys.argv[1]
sys.argv = sys.argv[1:]
runpy.run_path(lint, run_name="__main__")
' "$LINT" "$@"
}

# 1. A literal seat name in source is refused and reported with its location.
printf '%s\n' 'const actor = "RoseSquirrel-w1";' >"$TMP/seat.ts"
out=$(run_lint "$TMP/seat.ts" 2>&1)
rc=$?
if [ "$rc" -ne 1 ]; then
	printf 'FAIL: planted seat name rc=%s, want 1\n%s\n' "$rc" "$out" >&2
	exit 1
fi
case "$out" in
	*"$TMP/seat.ts:1:16: hardcoded seat name 'RoseSquirrel-w1'"*) ;;
	*)
		printf 'FAIL: planted seat name was not reported at its location\n%s\n' "$out" >&2
		exit 1
		;;
esac

# 2. A home path is refused on stdin too.
out=$(printf '%s\n' 'const root = "/Users/josh/Developer/omp-kit";' | run_lint - 2>&1)
rc=$?
if [ "$rc" -ne 1 ]; then
	printf 'FAIL: planted home path rc=%s, want 1\n%s\n' "$rc" "$out" >&2
	exit 1
fi
case "$out" in
	*"hardcoded home path '/Users/josh'"*) ;;
	*)
		printf 'FAIL: planted home path was not reported\n%s\n' "$out" >&2
		exit 1
		;;
esac

# 3. Other seat names from the vocabulary (TealPuma/PeachLeopard/FoggyTower) are refused.
for seat in TealPuma PeachLeopard FoggyTower; do
	printf 'export AGENT_NAME=%s\n' "$seat" >"$TMP/$seat.sh"
	if run_lint "$TMP/$seat.sh" >/dev/null 2>&1; then
		printf 'FAIL: planted seat name %s passed\n' "$seat" >&2
		exit 1
	fi
done

# 4. Control fixture constant with the explicit marker passes.
cat >"$TMP/fixture.ts" <<'FIXTURE'
const fixtureSeat = "RoseSquirrel-w1"; // identlint:allow fixture constant
const fixtureHome = "/Users/josh/example"; // identlint:allow fixture constant
FIXTURE
out=$(run_lint "$TMP/fixture.ts" 2>&1)
rc=$?
if [ "$rc" -ne 0 ] || [ -n "$out" ]; then
	printf 'FAIL: marked fixture constant rc=%s output=%s\n' "$rc" "$out" >&2
	exit 1
fi

# 5. Control clean source passes with rc 0.
cat >"$TMP/clean.ts" <<'CLEAN'
const label = "ordinary source line";
CLEAN
if ! run_lint "$TMP/clean.ts" >/dev/null 2>&1; then
	printf 'FAIL: clean source was refused\n' >&2
	exit 1
fi

printf 'ok: hardcoded identity lint refuses planted literals and allows marked fixtures\n'

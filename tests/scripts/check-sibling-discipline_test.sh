#!/bin/sh
# check-sibling-discipline_test.sh -- SIBLING1 (ompkit-0ckbe.15) contract test.
# Box [a]: --root rust passes. Box [b]: --surface SIBLING-SURFACE.md passes.
# Box [c]: the patch fixture is refused naming the patched crate. Plus the
# path-edge, caret-range, clean-good and --selftest controls.
set -u

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P) || exit 1
CHECK="$ROOT/scripts/check-sibling-discipline.sh"
SURFACE="$ROOT/docs/rust-port/SIBLING-SURFACE.md"
FIX="$ROOT/tests/fixtures"

fail() {
	printf 'FAIL check-sibling-discipline: %s\n' "$1" >&2
	exit 1
}

[ -x "$CHECK" ] || fail "check script missing or not executable: $CHECK"
[ -f "$SURFACE" ] || fail "surface file missing: $SURFACE"

# Box [a]: the port tree carries no patch table, path edge or ranged pin.
[ -d "$ROOT/rust" ] || fail "rust/ workspace missing"
t_out=$("$CHECK" --root "$ROOT/rust" 2>&1) || fail "box [a]: --root rust refused a clean tree: $t_out"
case "$t_out" in
	*PASS*) printf 'ok: box [a] --root rust passes\n' ;;
	*) fail "box [a]: no PASS line: $t_out" ;;
esac

# Box [b]: the recorded surface matches manifests and consumed symbols.
t_out=$("$CHECK" --surface "$SURFACE" 2>&1) || fail "box [b]: --surface refused the recorded surface: $t_out"
case "$t_out" in
	*PASS*) printf 'ok: box [b] --surface passes\n' ;;
	*) fail "box [b]: no PASS line: $t_out" ;;
esac

# Box [c]: the patch fixture is refused and names the patched crate.
t_out=$("$CHECK" --root "$FIX/rust-patch-bad" 2>&1) && fail "box [c]: patch fixture passed (guard cannot fail)"
case "$t_out" in
	*asupersync*) printf 'ok: box [c] patch fixture refused, crate named\n' ;;
	*) fail "box [c]: refusal did not name the patched crate: $t_out" ;;
esac

# Control: a relative path edge is refused.
t_out=$("$CHECK" --root "$FIX/rust-path-bad" 2>&1) && fail "path fixture passed (guard cannot fail)"
case "$t_out" in
	*path*) printf 'ok: path fixture refused\n' ;;
	*) fail "path refusal did not name the edge: $t_out" ;;
esac

# Control: a caret range on the fleet edge is refused.
t_out=$("$CHECK" --root "$FIX/rust-caret-bad" 2>&1) && fail "caret fixture passed (guard cannot fail)"
case "$t_out" in
	*asupersync*) printf 'ok: caret fixture refused\n' ;;
	*) fail "caret refusal did not name the crate: $t_out" ;;
esac

# Control: exact pin behind a feature gate passes.
t_out=$("$CHECK" --root "$FIX/rust-clean-good" 2>&1) || fail "clean-good fixture refused: $t_out"
printf 'ok: clean-good fixture passes\n'

# Negative drill: the guard proves it can still fail.
t_out=$("$CHECK" --selftest 2>&1) || fail "--selftest failed: $t_out"
case "$t_out" in
	*'SELFTEST PASS'*) printf 'ok: --selftest passes\n' ;;
	*) fail "--selftest printed no PASS: $t_out" ;;
esac

printf 'check-sibling-discipline contract passed\n'

#!/bin/sh
# run-isolation-matrix.test.sh — MATRIXRUN1 (ompkit-bfcdo): the both-modes runner.
# Usage: sh tests/scripts/run-isolation-matrix.test.sh [fires|shared-only-fails|forwards-args]
#   fires              both pass -> rc 0 with both legs reported; the ovnfs leg failing alone -> rc 1
#                      and the shared leg still ran; a missing test -> rc 1; the caller's
#                      OMP_KIT_ISOLATION is the same after the runner as before.
#   shared-only-fails  a test that fails only under OMP_KIT_ISOLATION=shared -> runner rc 1.
#   forwards-args      arguments after TEST reach `bun test` in both legs (-t selects one case).
#   (no argument)      all of the above.
# The runner is reached through ${RUNNER_MODULE:-scripts/run-isolation-matrix.sh}; a planted box
# points RUNNER_MODULE at the parent's copy or at a path that does not exist, and the cases fail.
set -u

CASE=${1:-all}
case $CASE in
	all | fires | shared-only-fails | forwards-args) ;;
	*)
		printf 'usage: sh tests/scripts/run-isolation-matrix.test.sh [fires|shared-only-fails|forwards-args]\n' >&2
		exit 2
		;;
esac

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
RUNNER=${RUNNER_MODULE:-$ROOT/scripts/run-isolation-matrix.sh}
# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
kitlib_tmp TMP run-isolation-matrix-test || exit 1
TMP=$(CDPATH='' cd -- "$TMP" && pwd -P) || exit 1

pass=0
fail=0
ok() { # ok <got> <want> <name>
	if [ "$1" = "$2" ]; then
		pass=$((pass + 1))
	else
		fail=$((fail + 1))
		printf 'FAIL %s: got %s want %s\n' "$3" "$1" "$2"
	fi
}
has() { # has <haystack> <needle> <name>: needle present
	case $1 in
		*"$2"*) pass=$((pass + 1)) ;;
		*)
			fail=$((fail + 1))
			printf 'FAIL %s: output lacks %s\n' "$3" "$2"
			;;
	esac
}

# Fixtures: each records the mode it ran under into $MATRIX_LOG so a case can tell which legs ran.
cd "$TMP" || exit 1
cat >pass.test.ts <<'EOF'
import { test } from "bun:test";
import { appendFileSync } from "node:fs";
test("alpha", () => appendFileSync(process.env["MATRIX_LOG"] ?? "/dev/null", `pass ${process.env["OMP_KIT_ISOLATION"] ?? "unset"}\n`));
EOF
cat >ovnfs-fails.test.ts <<'EOF'
import { expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
test("alpha", () => {
	appendFileSync(process.env["MATRIX_LOG"] ?? "/dev/null", `ovnfs-fails ${process.env["OMP_KIT_ISOLATION"] ?? "unset"}\n`);
	expect(process.env["OMP_KIT_ISOLATION"]).not.toBe("ovnfs");
});
EOF
cat >shared-fails.test.ts <<'EOF'
import { expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
test("alpha", () => {
	appendFileSync(process.env["MATRIX_LOG"] ?? "/dev/null", `shared-fails ${process.env["OMP_KIT_ISOLATION"] ?? "unset"}\n`);
	expect(process.env["OMP_KIT_ISOLATION"]).not.toBe("shared");
});
EOF
cat >two-cases.test.ts <<'EOF'
import { expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
const log = (name: string): void => appendFileSync(process.env["MATRIX_LOG"] ?? "/dev/null", `${name} ${process.env["OMP_KIT_ISOLATION"] ?? "unset"}\n`);
test("alpha", () => log("alpha"));
test("beta", () => {
	log("beta");
	expect(true).toBe(false);
});
EOF
export MATRIX_LOG="$TMP/log"

# runit <name> <runner-args...>: sets $rc and $out (stdout+stderr), clears the log first.
runit() {
	: >"$MATRIX_LOG"
	out=$(sh "$RUNNER" "$@" 2>&1)
	rc=$?
}

if [ "$CASE" = all ] || [ "$CASE" = fires ]; then
	runit pass.test.ts
	ok "$rc" 0 "both-pass rc"
	has "$out" "MATRIX mode=ovnfs rc=0" "both-pass ovnfs leg"
	has "$out" "MATRIX mode=shared rc=0" "both-pass shared leg"
	ok "$(tr '\n' ',' <"$MATRIX_LOG")" "pass ovnfs,pass shared," "both-pass modes seen in order"

	runit ovnfs-fails.test.ts
	ok "$rc" 1 "ovnfs-fails rc"
	has "$out" "MATRIX mode=ovnfs rc=1" "ovnfs-fails ovnfs leg"
	has "$out" "MATRIX mode=shared rc=0" "ovnfs-fails shared leg still ran"
	ok "$(tr '\n' ',' <"$MATRIX_LOG")" "ovnfs-fails ovnfs,ovnfs-fails shared," "ovnfs-fails both legs ran"

	runit does-not-exist.test.ts
	ok "$rc" 1 "missing test rc"
	has "$out" "MATRIX mode=ovnfs rc=1" "missing test ovnfs leg"
	has "$out" "MATRIX mode=shared rc=1" "missing test shared leg"

	runit
	ok "$rc" 2 "no-argument usage rc"

	# The caller's variable survives the runner, set or unset.
	got=$(OMP_KIT_ISOLATION=sentinel sh -c 'sh "$1" pass.test.ts >/dev/null 2>&1; printf "%s" "$OMP_KIT_ISOLATION"' sh "$RUNNER")
	ok "$got" sentinel "caller value restored"
	got=$(unset OMP_KIT_ISOLATION; sh -c 'sh "$1" pass.test.ts >/dev/null 2>&1; printf "%s" "${OMP_KIT_ISOLATION-unset}"' sh "$RUNNER")
	ok "$got" unset "caller unset stays unset"
fi

if [ "$CASE" = all ] || [ "$CASE" = shared-only-fails ]; then
	runit shared-fails.test.ts
	ok "$rc" 1 "shared-only-fails rc"
	has "$out" "MATRIX mode=ovnfs rc=0" "shared-only-fails ovnfs leg passed"
	has "$out" "MATRIX mode=shared rc=1" "shared-only-fails shared leg failed"
fi

if [ "$CASE" = all ] || [ "$CASE" = forwards-args ]; then
	runit two-cases.test.ts
	ok "$rc" 1 "no filter runs the failing case"
	runit two-cases.test.ts -t alpha
	ok "$rc" 0 "-t alpha rc"
	ok "$(tr '\n' ',' <"$MATRIX_LOG")" "alpha ovnfs,alpha shared," "-t alpha selected the same case in both legs"
fi

printf 'run-isolation-matrix.test.sh %s: %s passed, %s failed\n' "$CASE" "$pass" "$fail"
[ "$fail" -eq 0 ]

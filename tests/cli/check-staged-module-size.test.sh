#!/bin/sh
# check-staged-module-size.test.sh — MODULESIZE1 (ompkit-g3ex2n) contract for
# scripts/check-staged-module-size.sh and scripts/module-size-check.ts.
# Lays the member and checker out as the installer places them and runs the
# member on fixture repos:
#   - new and under-cap modules above 800 lines are refused;
#   - modules already over the cap at HEAD may not grow past their parent line count;
#   - non-code paths are out of scope;
#   - the staged index is judged, never the worktree; GIT_INDEX_FILE is honored;
#   - a missing checker copy refuses instead of passing.
# MODULE_SIZE_GATE lets scripts/plant-parent.sh substitute the parent copy.
set -u
# shellcheck source=tests/cli/git-env-fixtures.sh
. "$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)/git-env-fixtures.sh"

SCRIPTS=$(CDPATH='' cd -- "$(dirname -- "$0")/../../scripts" && pwd -P)
GATE=${MODULE_SIZE_GATE:-$SCRIPTS/check-staged-module-size.sh}
CHECKER=${MODULE_SIZE_CHECKER:-$SCRIPTS/module-size-check.ts}
[ -f "$GATE" ] || { printf 'FAIL: module-size gate missing: %s\n' "$GATE" >&2; exit 1; }
[ -f "$CHECKER" ] || { printf 'FAIL: module-size checker missing: %s\n' "$CHECKER" >&2; exit 1; }
# shellcheck source=scripts/kitlib-tmp.sh
. "$SCRIPTS/kitlib-tmp.sh"
kitlib_tmp TMP staged-module-size-test || exit 1

pass=0
fail=0
check() { # check LABEL WANT_RC PATTERN OUTPUT (rc from run_gate)
	if [ "$rc" = "$2" ] && { [ -z "$3" ] || printf '%s' "$4" | grep -q -- "$3"; }; then pass=$((pass + 1));
	else fail=$((fail + 1)); printf 'FAIL %s: rc=%s want %s out<<<%s>>>\n' "$1" "$rc" "$2" "$4"; fi
}

members="$TMP/members"
mkdir -p "$members" || exit 1
cp "$GATE" "$members/57-omp-kit-staged-module-size" || exit 1
cp "$CHECKER" "$members/module-size-check.ts" || exit 1
cp "$SCRIPTS/kitlib-tmp.sh" "$members/kitlib-tmp.sh" || exit 1
member="$members/57-omp-kit-staged-module-size"

lines() { awk -v n="$1" -v tag="$2" 'BEGIN { for (i = 1; i <= n; i++) print "// " tag " line " i }'; }

repo="$TMP/repo"
git init -q -b main "$repo" || exit 1
git -C "$repo" config user.email t@example.invalid
git -C "$repo" config user.name t
mkdir -p "$repo/src" "$repo/scripts" "$repo/docs"
lines 20 under > "$repo/src/under.ts"
lines 800 atcap > "$repo/src/atcap.ts"
lines 801 legacy > "$repo/scripts/legacy.sh"
printf 'documentation\n' > "$repo/docs/notes.md"
git -C "$repo" add -A
git -C "$repo" commit -q -m base --no-verify || exit 1

run_gate() {
	out=$(CDPATH='' cd -- "$repo" && sh "$member" 2>&1)
	rc=$?
}
reset_index() { git -C "$repo" read-tree HEAD || exit 1; }

# 1. a new module at exactly 800 lines passes
lines 800 new-cap > "$repo/src/new-cap.ts"
git -C "$repo" add src/new-cap.ts
run_gate
check "new-800-passes" 0 "" "$out"

# 2. a new module at 801 lines is refused naming the cap
lines 801 over > "$repo/src/over.ts"
git -C "$repo" rm -q --cached --ignore-unmatch src/new-cap.ts
rm -f "$repo/src/new-cap.ts"
git -C "$repo" add src/over.ts
run_gate
check "new-801-refused" 1 "src/over.ts: 801 lines exceeds the 800-line cap" "$out"
check "new-801-refusal-prefix" 1 "staged-module-size: REFUSED" "$out"

# 3. an under-cap module may grow to 800, not to 801
reset_index
lines 800 under > "$repo/src/under.ts"
git -C "$repo" add src/under.ts
run_gate
check "under-to-800-passes" 0 "" "$out"
lines 801 under > "$repo/src/under.ts"
git -C "$repo" add src/under.ts
run_gate
check "under-801-refused" 1 "src/under.ts: 801 lines exceeds the 800-line cap" "$out"

# 4. a module at the cap may edit at 800, not grow to 801
reset_index
lines 800 atcap > "$repo/src/atcap.ts"
git -C "$repo" add src/atcap.ts
run_gate
check "atcap-800-passes" 0 "" "$out"
lines 801 atcap > "$repo/src/atcap.ts"
git -C "$repo" add src/atcap.ts
run_gate
check "atcap-801-refused" 1 "src/atcap.ts: 801 lines exceeds the 800-line cap" "$out"

# 5. an over-cap module at HEAD may stay at 801 or shrink, not grow to 802
reset_index
lines 801 legacy > "$repo/scripts/legacy.sh"
git -C "$repo" add scripts/legacy.sh
run_gate
check "legacy-801-same-passes" 0 "" "$out"
lines 802 legacy > "$repo/scripts/legacy.sh"
git -C "$repo" add scripts/legacy.sh
run_gate
check "legacy-802-refused" 1 "scripts/legacy.sh: over the 800-line cap and grew from 801 to 802 lines" "$out"
lines 700 legacy > "$repo/scripts/legacy.sh"
git -C "$repo" add scripts/legacy.sh
run_gate
check "legacy-shrink-passes" 0 "" "$out"

# 6. non-code paths are out of scope
reset_index
lines 900 notes > "$repo/docs/notes.md"
git -C "$repo" add docs/notes.md
run_gate
check "docs-ignored" 0 "" "$out"
reset_index

# 7. the staged index is judged, not the worktree
lines 100 staged-only > "$repo/src/worktree.ts"
git -C "$repo" add src/worktree.ts
lines 900 staged-only > "$repo/src/worktree.ts"
run_gate
check "worktree-ignored" 0 "" "$out"

# 8. GIT_INDEX_FILE is honored: a private index without the offender passes
reset_index
lines 801 over > "$repo/src/over.ts"
git -C "$repo" add src/over.ts
idx="$TMP/private.index"
GIT_INDEX_FILE="$idx" git -C "$repo" read-tree HEAD || exit 1
out=$(CDPATH='' cd -- "$repo" && GIT_INDEX_FILE="$idx" sh "$member" 2>&1)
rc=$?
check "private-index-passes" 0 "" "$out"
run_gate
check "shared-index-refuses" 1 "src/over.ts: 801 lines exceeds the 800-line cap" "$out"

# 9. a missing checker copy refuses instead of passing
reset_index
lines 801 over > "$repo/src/over.ts"
git -C "$repo" add src/over.ts
mv "$members/module-size-check.ts" "$TMP/module-size-check.saved" || exit 1
run_gate
check "missing-checker-refused" 1 "module-size-check.ts is missing beside" "$out"
mv "$TMP/module-size-check.saved" "$members/module-size-check.ts" || exit 1

# 10. an unborn HEAD judges staged new modules against the same cap
unborn="$TMP/unborn"
git init -q -b main "$unborn" || exit 1
git -C "$unborn" config user.email t@example.invalid
git -C "$unborn" config user.name t
mkdir -p "$unborn/src"
lines 801 first > "$unborn/src/first.ts"
git -C "$unborn" add src/first.ts
out=$(CDPATH='' cd -- "$unborn" && sh "$member" 2>&1)
rc=$?
check "unborn-801-refused" 1 "src/first.ts: 801 lines exceeds the 800-line cap" "$out"

printf 'check-staged-module-size: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" = "0" ]

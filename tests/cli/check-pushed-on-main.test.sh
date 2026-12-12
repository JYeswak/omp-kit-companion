#!/bin/sh
# check-pushed-on-main.test.sh -- PUSHGUARD1 member contract (ompkit-rc-epic-land-fix-release-dogfood-rz5.139).
# Fixture: main holds c1 <- c2; X is a private-index style candidate on c1
# (commit-tree -p c1) that main does not hold. Lines are fed the way git's
# pre-push protocol does: <local ref> <local sha> <remote ref> <remote sha>.
set -u
# shellcheck source=tests/cli/git-env-fixtures.sh
. "$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)/git-env-fixtures.sh"

MEMBER=$(CDPATH='' cd -- "$(dirname -- "$0")/../../scripts" && pwd)/check-pushed-on-main.sh
REPO_TMP=$(CDPATH='' cd -- "$(dirname -- "$0")/../../var/agent-tmp" && pwd)
if ! printenv TMPDIR >/dev/null; then KITLIB_TMP_ROOT=$REPO_TMP; fi
# shellcheck source=scripts/kitlib-tmp.sh
. "$(CDPATH='' cd -- "$(dirname -- "$0")/../../scripts" && pwd)/kitlib-tmp.sh"
kitlib_tmp TMP on-main-test || exit 1

pass=0
fail=0
ok() {
	if [ "$1" = "$2" ]; then pass=$((pass + 1));
	else fail=$((fail + 1)); printf 'FAIL %s: got %s want %s\n' "$3" "$1" "$2"; fi
}

R="$TMP/repo"
git init -q -b main "$R"
git -C "$R" config user.email "test@invalid.example"
git -C "$R" config user.name "Test"
git -C "$R" commit -q --no-verify --allow-empty -m c1
C1=$(git -C "$R" rev-parse HEAD)
git -C "$R" commit -q --no-verify --allow-empty -m c2
C2=$(git -C "$R" rev-parse HEAD)
X=$(printf 'candidate\n' | git -C "$R" commit-tree "$C1^{tree}" -p "$C1")
Z=0000000000000000000000000000000000000000

# judge <repo> <lines>: run the member from the repo top level like git does.
judge() {
	printf '%s' "$2" | (CDPATH='' cd -- "$1" && sh "$MEMBER") 2> "$TMP/err"
}

judge "$R" "refs/heads/main $C2 refs/heads/main $C1
"
ok "$?" "0" "main-tip-passes"
judge "$R" "refs/heads/main $C1 refs/heads/main $Z
"
ok "$?" "0" "main-ancestor-passes"

judge "$R" "refs/heads/cand $X refs/heads/main $C1
"
ok "$?" "4" "candidate-refused"
grep -q "REFUSED $X" "$TMP/err"
ok "$?" "0" "candidate-named"

judge "$R" "(delete) $Z refs/heads/main $C2
"
ok "$?" "4" "deletion-refused"

# SNAPSHOTPUB1 AC2 (ompkit-v66l.14): pre-fix this exited 0 (an off-main commit published to a topic branch).
judge "$R" "refs/heads/cand $X refs/heads/feature $Z
"
ok "$?" "4" "other-branch-push-refused"
grep -q "only main is published" "$TMP/err"
ok "$?" "0" "other-branch-push-named"
judge "$R" "refs/heads/main $C2 refs/heads/feature $Z
"
ok "$?" "4" "main-sha-to-other-branch-refused"
# Controls: tags and other non-branch refs pass; deleting a stray remote branch passes.
judge "$R" "refs/tags/v1 $C2 refs/tags/v1 $Z
"
ok "$?" "0" "tag-passes"
judge "$R" "(delete) $Z refs/heads/feature $C1
"
ok "$?" "0" "other-branch-deletion-passes"

# PRBRANCH1 (J-2026-12-11-34): a seat publishes a candidate to its own wip prefix, creation or
# fast-forward only. Everything else about branches stays refused.
judge_env() { printf '%s' "$3" | (CDPATH='' cd -- "$1" && AGENT_NAME="$2" sh "$MEMBER") 2> "$TMP/err"; }
judge_env "$R" "DarkFern" "refs/heads/cand $X refs/heads/wip/darkfern/ompkit-x $Z
"
ok "$?" "0" "own-wip-creation-passes"
judge_env "$R" "DarkFern" "refs/heads/cand $X refs/heads/wip/darkfern/ompkit-x $C1
"
ok "$?" "0" "own-wip-fast-forward-passes"
judge_env "$R" "DarkFern" "refs/heads/cand $X refs/heads/wip/otherseat/ompkit-x $Z
"
ok "$?" "4" "other-seat-wip-refused"
grep -q "another seat" "$TMP/err"
ok "$?" "0" "other-seat-wip-named"
judge_env "$R" "" "refs/heads/cand $X refs/heads/wip/darkfern/ompkit-x $Z
"
ok "$?" "4" "wip-without-agent-refused"
judge_env "$R" "DarkFern" "(delete) $Z refs/heads/wip/darkfern/ompkit-x $C2
"
ok "$?" "4" "wip-deletion-refused"
judge_env "$R" "DarkFern" "refs/heads/main $C1 refs/heads/wip/darkfern/ompkit-x $C2
"
ok "$?" "4" "wip-force-push-refused"
judge_env "$R" "DarkFern" "refs/heads/cand $X refs/heads/wip/darkfern/.. $Z
"
ok "$?" "4" "wip-traversal-refused"
judge_env "$R" "DarkFern" "refs/heads/cand $X refs/heads/wip/darkfern/ $Z
"
ok "$?" "4" "wip-empty-slug-refused"
judge_env "$R" "DarkFern" "refs/heads/main $C2 refs/heads/main $C1
"
ok "$?" "0" "main-still-passes-with-wip-permit"

# A refused line is not cleared by a passing line after it, and only the
# off-main sha is named.
judge "$R" "refs/heads/cand $X refs/heads/main $C1
refs/heads/main $C2 refs/heads/main $C1
"
ok "$?" "4" "mixed-lines-refused"
grep -c REFUSED "$TMP/err" > "$TMP/count"
ok "$(cat "$TMP/count")" "1" "mixed-lines-one-refusal"

judge "$R" "refs/heads/main deadbeefdeadbeefdeadbeefdeadbeefdeadbeef refs/heads/main $C2
"
ok "$?" "4" "unknown-object-refused"

M="$TMP/nomain"
git init -q -b trunk "$M"
git -C "$M" config user.email "test@invalid.example"
git -C "$M" config user.name "Test"
git -C "$M" commit -q --no-verify --allow-empty -m t1
T1=$(git -C "$M" rev-parse HEAD)
judge "$M" "refs/heads/trunk $T1 refs/heads/main $Z
"
ok "$?" "4" "no-local-main-refused"

printf 'check-pushed-on-main: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" = "0" ]

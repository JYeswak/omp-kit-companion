#!/bin/sh
# stale-worktree-replace.test.sh — STALEREPL1: a replaced landed line is not a
# stale revert (ompkit-huwrf). Plants: a stale modification blob and a stale
# pure-insertion blob still refuse, while an extended line and a renamed call
# pass. The defect message had a valid Authored-On trailer directly after body
# prose (no blank line), which Git does not parse as a trailer block.
# Production literals for affected-tests.ts: scripts/check-stale-worktree.sh scripts/stale_worktree_hunks.py scripts/kitlib-tmp.sh scripts/install-commit-msg-bead.sh
set -u
# shellcheck source=tests/cli/git-env-fixtures.sh
. "$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)/git-env-fixtures.sh"

INSTALLER=$(CDPATH='' cd -- "$(dirname -- "$0")/../../scripts" && pwd)/install-commit-msg-bead.sh
REPO_TMP="${INSTALLER%/scripts/install-commit-msg-bead.sh}/var/agent-tmp"
printenv TMPDIR >/dev/null || KITLIB_TMP_ROOT=$REPO_TMP
# shellcheck source=scripts/kitlib-tmp.sh
. "$(CDPATH='' cd -- "$(dirname -- "$0")/../../scripts" && pwd)/kitlib-tmp.sh"
kitlib_tmp TMP stale-worktree-replace-test || exit 1
BR_BIN=/usr/bin/false
export BR_BIN

pass=0
fail=0
check() {
	if [ "$1" = "$2" ] && { [ -z "$5" ] || printf '%s' "$4" | grep -q -- "$5"; }; then pass=$((pass + 1));
	else fail=$((fail + 1)); printf 'FAIL %s: rc=%s want %s out<<<%s>>>\n' "$3" "$1" "$2" "$4"; fi
}

only_stale_member() {
	for member in "$1"/.git/hooks/hooks.d/*/*; do
		[ -f "$member" ] || continue
		case "$member" in
			*/commit-msg/49-omp-kit-stale-worktree | */commit-msg/stale_worktree_hunks.py | */commit-msg/kitlib-tmp.sh | \
			*/commit-msg/gate-event.sh | */commit-msg/gate_event_replay.py | */commit-msg/gate_registry.py | */commit-msg/kitlib_jsonl.py | \
			*/commit-msg/kitlib_lock.py | */commit-msg/kitlib_run.py | */commit-msg/kitlib_tmp.py | */commit-msg/pysafe.py) ;;
			*) rm -f "$member" ;;
		esac
	done
	rm -f "$1/.git/hooks/pre-commit" "$1/.git/hooks/pre-push" "$1/.git/hooks/reference-transaction"
	git -C "$1" config maintenance.auto false
}

seeded_template="$TMP/.stale-worktree-replace-seeded-template"
new_repo() {
	dir="$TMP/$1"
	if [ ! -x "$seeded_template/.git/hooks/hooks.d/commit-msg/49-omp-kit-stale-worktree" ]; then
		mkdir -p "$seeded_template/pkg"
		git -C "$seeded_template" init -q --template= 2>/dev/null
		git -C "$seeded_template" config user.email "test@invalid.example"
		git -C "$seeded_template" config user.name "Test"
		rm -f "$seeded_template/.git/hooks/commit-msg" "$seeded_template/.git/hooks/commit-msg-"* "$seeded_template/.git/hooks/pre-commit"
		printf 'base line\nlanded line L\n' > "$seeded_template/pkg/f.txt"
		git -C "$seeded_template" add pkg/f.txt
		git -C "$seeded_template" commit -q --message "[test] land L" --message "Bead: t-land"
		out=$(sh "$INSTALLER" "$seeded_template" 2>&1) || { printf 'FAIL install %s: %s\n' "$1" "$out" >&2; exit 1; }
		only_stale_member "$seeded_template"
	fi
	mkdir -p "$dir"
	cp -Rp "$seeded_template/." "$dir/" || { printf 'FAIL copy %s from template\n' "$1" >&2; exit 1; }
	[ -x "$dir/.git/hooks/hooks.d/commit-msg/49-omp-kit-stale-worktree" ] || { printf 'FAIL copy %s: member absent\n' "$1" >&2; exit 1; }
	printf '%s' "$dir"
}

# (a) stale blob of a modification (-Y +X): refused naming the peer commit.
R=$(new_repo modification) || exit 1
A0=$(git -C "$R" rev-parse HEAD) || exit 1
printf 'base line\npeer wording\n' > "$R/pkg/f.txt"
git -C "$R" add pkg/f.txt || exit 1
git -C "$R" commit -q --message "[test] peer wording" --message "Bead: t-peer" --message "Supersedes: $A0" || exit 1
A=$(git -C "$R" rev-parse HEAD) || exit 1
printf 'base line\nlanded line L\n' > "$R/pkg/f.txt"
git -C "$R" add pkg/f.txt || exit 1
printf '[test] restore stale modification\n\nBead: t-other\nAuthored-On: %s\n' "$A" > "$TMP/modification.msg"
out=$(git -C "$R" commit -F "$TMP/modification.msg" 2>&1)
check "$?" "1" "modification-caught" "$out" "STALE_WORKTREE pkg/f.txt reverts $A"
check "$(printf '%s\n' "$out" | grep -c "from bead t-peer")" "1" "modification-foreign-bead" "$out" ""
check "$(git -C "$R" rev-list --count HEAD)" "2" "modification-unmoved" "$out" ""

# (b) stale blob of a pure insertion (the inserted line simply gone): refused
# even with a valid Authored-On base, because the staged blob restores the
# version before the peer commit.
R=$(new_repo insertion) || exit 1
A0=$(git -C "$R" rev-parse HEAD) || exit 1
printf 'base line\nlanded line L\ninserted line\n' > "$R/pkg/f.txt"
git -C "$R" add pkg/f.txt || exit 1
git -C "$R" commit -q --message "[test] peer insertion" --message "Bead: t-peer" --message "Supersedes: $A0" || exit 1
A=$(git -C "$R" rev-parse HEAD) || exit 1
printf 'base line\nlanded line L\n' > "$R/pkg/f.txt"
git -C "$R" add pkg/f.txt || exit 1
printf '[test] delete landed insertion\n\nBead: t-other\nAuthored-On: %s\n' "$A" > "$TMP/insertion.msg"
out=$(git -C "$R" commit -F "$TMP/insertion.msg" 2>&1)
check "$?" "1" "insertion-caught" "$out" "STALE_WORKTREE pkg/f.txt reverts $A"
check "$(printf '%s\n' "$out" | grep -c "from bead t-peer")" "1" "insertion-foreign-bead" "$out" ""
check "$(git -C "$R" rev-list --count HEAD)" "2" "insertion-unmoved" "$out" ""

# (c) extended line (Y -> Y;Z): passes with the trailing Authored-On block.
R=$(new_repo extend) || exit 1
A0=$(git -C "$R" rev-parse HEAD) || exit 1
printf 'base line\npeer wording\n' > "$R/pkg/f.txt"
git -C "$R" add pkg/f.txt || exit 1
git -C "$R" commit -q --message "[test] peer wording" --message "Bead: t-peer" --message "Supersedes: $A0" || exit 1
A=$(git -C "$R" rev-parse HEAD) || exit 1
printf 'base line\npeer wording; extended\n' > "$R/pkg/f.txt"
git -C "$R" add pkg/f.txt || exit 1
printf '[test] extend peer line\n\nBody prose.\nAuthored-On: %s\nBead: t-other\n' "$A" > "$TMP/extend.msg"
out=$(git -C "$R" commit -F "$TMP/extend.msg" 2>&1)
check "$?" "0" "extend-passes" "$out" ""
check "$(git -C "$R" show HEAD:pkg/f.txt)" "$(printf 'base line\npeer wording; extended')" "extend-committed" "$out" ""

# (d) rename of a call (Y -> Z, Z never existed before): passes likewise.
R=$(new_repo rename) || exit 1
A0=$(git -C "$R" rev-parse HEAD) || exit 1
printf 'base line\npeer wording\n' > "$R/pkg/f.txt"
git -C "$R" add pkg/f.txt || exit 1
git -C "$R" commit -q --message "[test] peer wording" --message "Bead: t-peer" --message "Supersedes: $A0" || exit 1
A=$(git -C "$R" rev-parse HEAD) || exit 1
printf 'base line\nrenamed call\n' > "$R/pkg/f.txt"
git -C "$R" add pkg/f.txt || exit 1
printf '[test] rename peer call\n\nBody prose.\nAuthored-On: %s\nBead: t-other\n' "$A" > "$TMP/rename.msg"
out=$(git -C "$R" commit -F "$TMP/rename.msg" 2>&1)
check "$?" "0" "rename-passes" "$out" ""
check "$(git -C "$R" show HEAD:pkg/f.txt)" "$(printf 'base line\nrenamed call')" "rename-committed" "$out" ""

printf 'stale-worktree-replace: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" -eq 0 ]

#!/bin/sh
# WORKTREERESYNC1: exercise the real CLI on an isolated repository.
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
# shellcheck source=tests/cli/git-env-fixtures.sh
. "$root/tests/cli/git-env-fixtures.sh"
# shellcheck source=scripts/kitlib-tmp.sh
. "$root/scripts/kitlib-tmp.sh"
KITLIB_TMP_ROOT=${TMPDIR:-$root/var/agent-tmp} # tempsafe: selects the parent; kitlib_tmp owns the fixture directory.
mkdir -p "$KITLIB_TMP_ROOT"
work='' # assigned by kitlib_tmp
kitlib_tmp work worktree-resync-test
export GIT_CEILING_DIRECTORIES="$work" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export HOME="$work/home" XDG_CONFIG_HOME="$work/config" OMP_KIT_CC=0
mkdir -p "$HOME"
repo="$work/repo"
bead=ompkit-worktree-resync-h94jk
g() { git -C "$repo" "$@"; }
resync() { bun run --no-env-file --config=/dev/null "$root/src/cli.ts" worktree resync --repo "$repo" --reason "$bead"; }
pass=0
fail=0
check() {
	label=$1; shift
	if "$@"; then pass=$((pass + 1)); else
		fail=$((fail + 1)); printf 'FAIL %s\n%s\n' "$label" "$out"
	fi
}
contains() { printf '%s\n' "$out" | grep -Fq -- "$1"; }

git init -q --template= -b main "$repo"
g config user.name Fixture
g config user.email fixture@example.invalid
stale=':(glob)literal [file].txt'
printf 'old, already committed\n' > "$repo/$stale"
printf 'unique target at HEAD\n' > "$work/head"
printf 'unique, never committed\n' > "$work/unique"
printf 'base\n' > "$repo/unique.txt"
printf 'receipt target\n' > "$repo/approved.txt"
printf 'staged target\n' > "$repo/staged.txt"
mkdir -p "$repo/blocked" "$work/outside"
printf 'tracked under a directory\n' > "$repo/blocked/file.txt"
printf '{"paths":[{"path":"approved.txt","disposition":"keep-origin"},{"path":"unique.txt","disposition":"commit"},{"path":"blocked/file.txt","disposition":"keep-origin"}]}\n' > "$repo/reconcile-receipt.json"
g add -- .
g commit -qm base
cp "$work/head" "$repo/$stale"
g --literal-pathspecs add -- "$stale"
g commit -qm head
head=$(g rev-parse HEAD)
cp "$repo/.git/index" "$work/index"
identity=$(ls -di "$repo/$stale")

rc=0
out=$(resync 2>&1) || rc=$?
check clean-exits-zero test "$rc" -eq 0
check clean-index-unchanged cmp -s "$work/index" "$repo/.git/index"
check clean-file-not-replaced test "$(ls -di "$repo/$stale")" = "$identity"
check clean-bytes-unchanged cmp -s "$work/head" "$repo/$stale"

g show "HEAD^:$stale" > "$repo/$stale"
cp "$work/unique" "$repo/unique.txt"
# An object present locally but unreachable from every ref is still unique work.
g hash-object -w --no-filters -- unique.txt > /dev/null
printf 'approved stale bytes absent from refs\n' > "$repo/approved.txt"
printf 'uncommitted untracked bytes\n' > "$work/untracked"
cp "$work/untracked" "$repo/untracked.txt"
printf 'unique staged bytes\n' > "$repo/staged.txt"
g add -- staged.txt
staged=$(g rev-parse :staged.txt)
printf 'old, already committed\n' > "$repo/staged.txt"
printf '{"paths":[{"path":"unique.txt","disposition":"keep-origin"}]}\n' > "$work/dirty-receipt"
cp "$work/dirty-receipt" "$repo/reconcile-receipt.json"
# A missing tracked leaf must not authorize replacing an untracked ancestor.
mv "$repo/blocked" "$work/original-directory"
ln -s "$work/outside" "$repo/blocked"

rc=0
out=$(resync 2>&1) || rc=$?
check partial-exits-nonzero test "$rc" -eq 1
check stale-restored-to-head cmp -s "$work/head" "$repo/$stale"
check receipt-approved-restored test "$(cat "$repo/approved.txt")" = 'receipt target'
check unique-bytes-unchanged cmp -s "$work/unique" "$repo/unique.txt"
check unique-named-with-reason contains '"unique.txt": current bytes are not reachable from a Git ref'
check untracked-bytes-unchanged cmp -s "$work/untracked" "$repo/untracked.txt"
check untracked-named-with-reason contains '"untracked.txt": untracked path'
check staged-blob-unchanged test "$(g rev-parse :staged.txt)" = "$staged"
check staged-worktree-unchanged test "$(cat "$repo/staged.txt")" = 'old, already committed'
check staged-named-with-reason contains '"staged.txt": staged or unmerged changes'
check dirty-receipt-unchanged cmp -s "$work/dirty-receipt" "$repo/reconcile-receipt.json"
check dirty-receipt-cannot-authorize contains '"reconcile-receipt.json": current bytes are not reachable from a Git ref'
check symlink-ancestor-untouched test "$(readlink "$repo/blocked" 2>/dev/null || :)" = "$work/outside"
check symlink-target-untouched test ! -e "$work/outside/file.txt"
check symlink-blocks-approved-descendant contains '"blocked/file.txt": an ancestor is not a real directory'
check head-unchanged test "$(g rev-parse HEAD)" = "$head"
printf 'worktree-resync: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" -eq 0 ]

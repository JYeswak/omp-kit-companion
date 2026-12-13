#!/bin/sh
# HOOKCHECKOUT1 (ompkit-6mv1e): a commit made in an ovnfs checkout must run the source repo's Git hooks. The
# checkout's private git dir holds no dispatcher, so before this fix a commit there exited 0 while the same
# message in the canonical repo was refused. hookchain-provision.sh points the checkout's core.hooksPath at
# the source hooks; these cases pin that it does, that it is idempotent, and that it refuses when the source
# hooks cannot be found.
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
script="$here/scripts/hookchain-provision.sh"
REPO_TMP=$(CDPATH='' cd -- "$(dirname -- "$0")/../../var/agent-tmp" && pwd)
# shellcheck source=scripts/kitlib-tmp.sh
. "$here/scripts/kitlib-tmp.sh"
printenv TMPDIR >/dev/null || KITLIB_TMP_ROOT=$REPO_TMP
kitlib_tmp TMP hookchain-provision || exit 1
trap 'kitlib_tmp_cleanup "$TMP"' EXIT INT TERM HUP
pass=0
fail=0
ok() { pass=$((pass + 1)); }
no() { fail=$((fail + 1)); printf 'FAIL %s\n' "$1"; }

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=Fixture GIT_AUTHOR_EMAIL=f@invalid GIT_COMMITTER_NAME=Fixture GIT_COMMITTER_EMAIL=f@invalid

# A source repo with an installed commit-msg hook that refuses, and a checkout whose objects point at it.
source_repo="$TMP/source"
mkdir -p "$source_repo"
git -C "$source_repo" init -q
git -C "$source_repo" commit -q --allow-empty -m "init [test]"
printf '#!/bin/sh\nprintf "SOURCE_COMMIT_MSG ran\\n" >&2\nexit 1\n' > "$source_repo/.git/hooks/commit-msg"
chmod +x "$source_repo/.git/hooks/commit-msg"

checkout="$TMP/checkout"
mkdir -p "$checkout"
git -C "$checkout" init -q
mkdir -p "$checkout/.git/objects/info"
printf '%s\n' "$source_repo/.git/objects" > "$checkout/.git/objects/info/alternates"

# 1. before provisioning, a commit runs no hook and succeeds: this is the defect.
if git -C "$checkout" commit -q --allow-empty -m "no bead here" >/dev/null 2>&1; then ok; else no "control: an unprovisioned checkout should accept the commit"; fi

# 2. the provisioner points the checkout at the source hooks and says so.
if out=$(sh "$script" "$checkout" 2>&1) && printf '%s' "$out" | grep -q "hookchain-provision:" \
	&& [ "$(git -C "$checkout" config --local --get core.hooksPath)" = "$source_repo/.git/hooks" ]; then
	ok
else
	no "provision: expected core.hooksPath to name the source hooks, got: $out"
fi

# 3. after provisioning the same commit is refused by the source hook.
if git -C "$checkout" commit -q --allow-empty -m "no bead here" >/dev/null 2>"$TMP/err"; then
	no "planted: a provisioned checkout must refuse the bad-message commit"
elif grep -q "SOURCE_COMMIT_MSG ran" "$TMP/err"; then
	ok
else
	no "planted: the commit failed but the source hook did not run: $(cat "$TMP/err")"
fi

# 4. a second run is a silent no-op: no output, same setting, rc 0.
if out=$(sh "$script" "$checkout" 2>&1) && [ -z "$out" ] \
	&& [ "$(git -C "$checkout" config --local --get core.hooksPath)" = "$source_repo/.git/hooks" ]; then
	ok
else
	no "idempotent: second run should be silent, got: $out"
fi

# 5. a canonical repo (no alternates) is left alone.
if out=$(sh "$script" "$source_repo" 2>&1) && [ -z "$out" ] \
	&& [ -z "$(git -C "$source_repo" config --local --get core.hooksPath || true)" ]; then
	ok
else
	no "canonical: a repo without alternates must be untouched, got: $out"
fi

# 6. a checkout whose source installs no commit-msg refuses with a named code, never a silent 0.
bare_source="$TMP/bare-source"
mkdir -p "$bare_source"
git -C "$bare_source" init -q
bare_checkout="$TMP/bare-checkout"
mkdir -p "$bare_checkout"
git -C "$bare_checkout" init -q
mkdir -p "$bare_checkout/.git/objects/info"
printf '%s\n' "$bare_source/.git/objects" > "$bare_checkout/.git/objects/info/alternates"
set +e
out=$(sh "$script" "$bare_checkout" 2>&1)
rc=$?
set -e
if [ "$rc" = 2 ] && printf '%s' "$out" | grep -q "HOOKCHECKOUT_UNRESOLVED"; then ok; else no "unresolved: expected rc 2 and HOOKCHECKOUT_UNRESOLVED, got rc=$rc out=$out"; fi

# 7. alternates that name no objects directory refuses rather than guessing.
printf 'not-a-git-dir\n' > "$bare_checkout/.git/objects/info/alternates"
set +e
out=$(sh "$script" "$bare_checkout" 2>&1)
rc=$?
set -e
if [ "$rc" = 2 ] && printf '%s' "$out" | grep -q "HOOKCHAIN_UNRESOLVED"; then ok; else no "malformed alternates: expected rc 2 and HOOKCHAIN_UNRESOLVED, got rc=$rc out=$out"; fi

printf 'hookchain-provision: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" = 0 ]

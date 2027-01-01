#!/bin/sh
# autocut-advance-autoland.test.sh -- LANDORWAIT1 focused cases for scripts/autocut.sh.
# A clean next-version advance PR is landed once; a stale or unreadable one still waits.
set -u
REPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
AUTOCUT="${AUTOCUT_UNDER_TEST:-$REPO/scripts/autocut.sh}"
mkdir -p "$REPO/var/agent-tmp" || exit 1
. "$REPO/scripts/kitlib-tmp.sh"
KITLIB_TMP_ROOT="$REPO/var/agent-tmp" kitlib_tmp TMP autocut-advance-autoland || exit 1
pass=0
fail=0
ok() { pass=$((pass + 1)); }
bad() { fail=$((fail + 1)); printf 'FAIL %s\n' "$1"; }
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1

origin="$TMP/origin.git"
git init -q --bare "$origin"
repo="$TMP/repo"
git init -q -b main "$repo"
git -C "$repo" config user.email t@example.invalid
export GIT_CEILING_DIRECTORIES="$TMP"
git -C "$repo" config user.name t
printf '{"name":"fixture","version":"0.1.0"}\n' > "$repo/package.json"
printf 'base\n' > "$repo/note.txt"
git -C "$repo" add -A
git -C "$repo" commit -q -m base --no-verify
git -C "$repo" tag v0.1.0
git -C "$repo" remote add origin "$origin"
git -C "$repo" push -q origin main --tags 2>/dev/null
git -C "$repo" fetch -q origin
export AUTOCUT_NO_FETCH=1 TMPDIR="$TMP" OMP_KIT_AUTOCUT_DEV=1
export AUTOCUT_RELEASES_JSON="$TMP/releases.json"
export AUTOCUT_PRS_JSON="$TMP/prs.json"
printf '[[{"tag_name":"v0.1.0","draft":false,"prerelease":false,"published_at":"2026-01-01T00:00:00Z"}]]\n' > "$TMP/releases.json"
export ADV_CALLS="$TMP/advance-calls"
cat > "$TMP/advance-stub" <<'SH'
#!/bin/sh
exit 0
SH
mkdir -p "$TMP/bin"
cat > "$TMP/bin/omp-kit" <<'SH'
#!/bin/sh
printf '%s\n' "$*" >> "$LAND_CALLS"
exit 0
SH
chmod +x "$TMP/bin/omp-kit" "$TMP/advance-stub"
export LAND_CALLS="$TMP/land-calls"

# build a clean next-version commit whose parent is origin/main
version_commit() {
	printf '{"name":"fixture","version":"0.1.1"}\n' > "$repo/package.json"
	git -C "$repo" add package.json
	git -C "$repo" commit -q -m 'chore(release): next version 0.1.1 [pending]' --no-verify
	git -C "$repo" rev-parse HEAD
}
clean=$(version_commit)
git -C "$repo" push -q origin HEAD:refs/pull/42/head 2>/dev/null
git -C "$repo" reset -q --hard HEAD^
printf '[{"url":"https://example.invalid/pr/42","title":"chore(release): next version 0.1.1","headRefName":"next-version-0.1.1"}]\n' > "$TMP/prs.json"
rm -f "$LAND_CALLS"
out=$(PATH="$TMP/bin:$PATH" AUTOCUT_ADVANCE="sh $TMP/advance-stub" sh "$AUTOCUT" run --repo "$repo" 2>&1)
rc=$?
last=$(tail -n 1 "$repo/.git/omp-kit/autocut.log" 2>/dev/null)
action=$(printf '%s\n' "$last" | jq -r .action 2>/dev/null)
calls=0
[ -e "$LAND_CALLS" ] && calls=$(wc -l < "$LAND_CALLS" | tr -d ' ')
if [ "$rc" = 0 ] && [ "$calls" = 1 ] && [ "$action" = "ADVANCE_OK" ] \
	&& grep -q "^land --exact-parent $clean --queue --approved-diff " "$LAND_CALLS"; then ok; else bad "clean advance PR must be landed once and log ADVANCE_OK: rc=$rc calls=$calls action=$action calls_text=$(cat "$LAND_CALLS" 2>/dev/null)"; fi

# planted negative: the PR head's parent is no longer main, so it must wait, not land
version_commit >/dev/null
git -C "$repo" commit -q --allow-empty -m 'not the advance' --no-verify
git -C "$repo" push -q origin HEAD:refs/pull/43/head 2>/dev/null
git -C "$repo" reset -q --hard HEAD~2
printf '[{"url":"https://example.invalid/pr/43","title":"chore(release): next version 0.1.1","headRefName":"next-version-0.1.1"}]\n' > "$TMP/prs.json"
rm -f "$LAND_CALLS"
out=$(PATH="$TMP/bin:$PATH" AUTOCUT_ADVANCE="sh $TMP/advance-stub" sh "$AUTOCUT" run --repo "$repo" 2>&1)
rc=$?
last=$(tail -n 1 "$repo/.git/omp-kit/autocut.log" 2>/dev/null)
action=$(printf '%s\n' "$last" | jq -r .action 2>/dev/null)
calls=0
[ -e "$LAND_CALLS" ] && calls=$(wc -l < "$LAND_CALLS" | tr -d ' ')
if [ "$rc" = 0 ] && [ "$calls" = 0 ] && [ "$action" = "ADVANCE_PENDING" ]; then ok; else bad "off-main advance PR must wait: rc=$rc calls=$calls action=$action out=$out"; fi

printf 'autocut-advance-autoland: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" -eq 0 ]

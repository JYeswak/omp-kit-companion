#!/bin/sh
# autocut-advance-heal.test.sh -- ADVANCEHEAL1 (ompkit-67w0m) focused cases for scripts/autocut.sh.
# Lives here, not in tests/cli/autocut.test.sh: that file is over the 90 s push cap
# (BUDGETTRAP1 ompkit-aw0fh), and the ratchet refuses a new grandfather entry. This file
# builds only the fixture repo and stubs it needs and runs well under 60 s.
# The controller under test loads through AUTOCUT_UNDER_TEST (as autocut.test.sh does) so
# scripts/plant-parent.sh can swap in the parent script for the planted run.
set -u
REPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
AUTOCUT="${AUTOCUT_UNDER_TEST:-$REPO/scripts/autocut.sh}"
mkdir -p "$REPO/var/agent-tmp" || exit 1
. "$REPO/scripts/kitlib-tmp.sh"
KITLIB_TMP_ROOT="$REPO/var/agent-tmp" kitlib_tmp TMP autocut-advance-heal || exit 1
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
printf '[]\n' > "$TMP/prs.json"
export ADV_CALLS="$TMP/advance-calls"
cat > "$TMP/advance-stub" <<'SH'
#!/bin/sh
printf '%s\n' "$*" >> "$ADV_CALLS"
exit 0
SH

# 1. ADVANCEHEAL1: main states the published version and no advance PR is open, so one
# run tick calls the guarded advance-only stub exactly once and logs ADVANCE_OK, not WAIT.
rm -f "$ADV_CALLS"
out=$(AUTOCUT_ADVANCE="sh $TMP/advance-stub" sh "$AUTOCUT" run --repo "$repo" 2>&1)
rc=$?
if [ -e "$ADV_CALLS" ]; then calls=$(wc -l < "$ADV_CALLS" | tr -d ' '); else calls=0; fi
last=$(tail -n 1 "$repo/.git/omp-kit/autocut.log" 2>/dev/null)
action=$(printf '%s\n' "$last" | jq -r .action 2>/dev/null)
if [ "$rc" = 0 ] && [ "$calls" = 1 ] && [ "$(cat "$ADV_CALLS")" = "--advance-only --fresh-main --version 0.1.0" ] \
	&& [ "$action" = "ADVANCE_OK" ] && ! printf '%s\n' "$out" | grep -q '"action":"WAIT"'; then ok; else bad "stuck advance must call the advance stub once and log ADVANCE_OK: rc=$rc calls=$calls action=$action out=$out"; fi

# 2. With the advance PR open, the next tick calls the stub zero times and logs
# ADVANCE_PENDING with the PR URL instead of opening a second PR.
printf '[{"url":"https://example.invalid/pr/42","title":"chore(release): next version 0.1.1 after v0.1.0","headRefName":"next-version-0.1.1"}]\n' > "$TMP/prs.json"
rm -f "$ADV_CALLS"
out=$(AUTOCUT_ADVANCE="sh $TMP/advance-stub" sh "$AUTOCUT" run --repo "$repo" 2>&1)
rc=$?
if [ -e "$ADV_CALLS" ]; then calls=$(wc -l < "$ADV_CALLS" | tr -d ' '); else calls=0; fi
last=$(tail -n 1 "$repo/.git/omp-kit/autocut.log" 2>/dev/null)
action=$(printf '%s\n' "$last" | jq -r .action 2>/dev/null)
reason=$(printf '%s\n' "$last" | jq -r .reason 2>/dev/null)
if [ "$rc" = 0 ] && [ "$calls" = 0 ] && [ "$action" = "ADVANCE_PENDING" ] \
	&& printf '%s' "$reason" | grep -q 'https://example.invalid/pr/42'; then ok; else bad "open advance PR must log ADVANCE_PENDING with its URL and call nothing: rc=$rc calls=$calls action=$action reason=$reason out=$out"; fi

printf 'autocut-advance-heal: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" -eq 0 ]

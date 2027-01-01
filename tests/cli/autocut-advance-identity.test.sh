#!/bin/sh
# autocut-advance-identity.test.sh -- ADVANCEIDENT1 (ompkit-zxrgx) focused cases for scripts/autocut.sh.
# Lives here, not in tests/cli/autocut.test.sh: that file runs ~250 s alone and ~1,227 s inside the
# pre-push fresh gate, so any push changing it is refused FILE_OVER_BUDGET against the 90 s per-file
# cap (BUDGETTRAP1 ompkit-aw0fh), and the ratchet refuses a new grandfather entry. This file builds
# only the fixture repo and stubs it needs and runs well under 60 s.
# The controller under test loads through AUTOCUT_UNDER_TEST (as autocut.test.sh does) so
# scripts/plant-parent.sh can swap in the parent script for the planted run.
set -u
REPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
AUTOCUT="${AUTOCUT_UNDER_TEST:-$REPO/scripts/autocut.sh}"
mkdir -p "$REPO/var/agent-tmp" || exit 1
. "$REPO/scripts/kitlib-tmp.sh"
KITLIB_TMP_ROOT="$REPO/var/agent-tmp" kitlib_tmp TMP autocut-advance-identity || exit 1
pass=0
fail=0
ok() { pass=$((pass + 1)); }
bad() { fail=$((fail + 1)); printf 'FAIL %s\n' "$1"; }
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM

origin="$TMP/origin.git"
git init -q --bare "$origin"
repo="$TMP/repo"
git init -q -b main "$repo"
git -C "$repo" config user.email t@example.invalid
export GIT_CEILING_DIRECTORIES="$TMP"
git -C "$repo" config user.name t
mkdir -p "$repo/scripts"
printf '# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-01-01\n\n- Base.\n' > "$repo/CHANGELOG.md"
mkdir -p "$repo/src" "$repo/changelog.d"
commit() { # VERSION MESSAGE -> prints the new sha
	printf '{"name":"fixture","version":"%s"}\n' "$1" > "$repo/package.json"
	printf '%s\n' "$2" > "$repo/note.txt"
	git -C "$repo" add -A
	git -C "$repo" commit -q -m "$2" --no-verify
	git -C "$repo" rev-parse HEAD
}
base=$(commit 0.1.0 base)
git -C "$repo" tag v0.1.0 "$base"
git -C "$repo" remote add origin "$origin"
git -C "$repo" push -q origin main --tags 2>/dev/null
for i in 1 2; do
	printf 'fixture %s\n' "$i" > "$repo/src/product-$i.txt"
	printf '### Added\n- Fixture %s.\n' "$i" > "$repo/changelog.d/ompkit-auto$i.md"
	git -C "$repo" add -- "src/product-$i.txt" "changelog.d/ompkit-auto$i.md"
	git -C "$repo" commit -qm "deliver test product $i" -m "Bead: ompkit-auto$i" --no-verify || exit 1
done
c5=$(commit 0.1.2 "work five")
git -C "$repo" push -q origin main 2>/dev/null
git -C "$repo" fetch -q origin
export AUTOCUT_NO_FETCH=1 TMPDIR="$TMP" AUTOCUT_ADVANCE=true OMP_KIT_AUTOCUT_DEV=1
printf '[[{"tag_name":"v0.1.0","draft":false,"prerelease":false,"published_at":"2026-01-01T00:00:00Z"}]]\n' > "$TMP/releases.json"
export AUTOCUT_RELEASES_JSON="$TMP/releases.json"
field() { printf '%s\n' "$1" | jq -Rr 'fromjson? | select(.action and .action != "ADVANCE_OK" and .action != "ADVANCE_FAILED" and .action != "ADVANCE_PENDING") | .'"$2" | tail -n 1; }

# Exact source workflow lookup; all other GitHub calls in this fixture use
# the existing local release-list and publication seams.
mkdir -p "$TMP/ci-bin"
cat > "$TMP/ci-bin/gh" <<'SH'
#!/bin/sh
[ "$1 $2 $3 $5 $7 $9 ${10}" = 'run list --repo --workflow --commit --branch main' ] || exit 92
case "$6" in ci.yml|ci-long.yml) ;; *) exit 92 ;; esac
jq -cn --arg sha "$8" \
	'[{databaseId:1,headSha:$sha,headBranch:"main",event:"push",status:"completed",conclusion:"success"}]'
SH
chmod +x "$TMP/ci-bin/gh"
PATH="$TMP/ci-bin:$PATH"
export PATH

printf '#!/bin/sh\nprintf "%%s\\n" "$*" > "%s/release-args"\n' "$TMP" > "$TMP/release-stub"
cat > "$TMP/install-record" <<EOF
#!/bin/sh
printf '%s\n' "\$1" > "$TMP/installed-version"
printf '%s\n' "\$1"
EOF

# 1. ADVANCEIDENT1 (ompkit-zxrgx): the unattended advance runs under the service identity, and a
# metadata PR waiting for review is pending, not a failure.
export ADVANCE_AGENT_FILE="$TMP/advance-agent-name"
cat > "$TMP/advance-identity" <<'SH'
#!/bin/sh
printf '%s\n' "${AGENT_NAME-unset}" > "$ADVANCE_AGENT_FILE"
[ "$*" = "--advance-only --fresh-main --version 0.1.2" ] || exit 99
exit 0
SH
rm -f "$ADVANCE_AGENT_FILE" "$TMP/installed-version"
out=$(env -u AGENT_NAME -u TERN_PANE AUTOCUT_RELEASE_LOCAL="sh $TMP/release-stub" AUTOCUT_ADVANCE="sh $TMP/advance-identity" AUTOCUT_INSTALL="sh $TMP/install-record" sh "$AUTOCUT" run --repo "$repo" 2>&1)
rc=$?
if [ "$rc" = 0 ] && [ "$(cat "$ADVANCE_AGENT_FILE" 2>/dev/null)" = "omp-kit-autocut" ] \
	&& [ "$(cat "$TMP/installed-version" 2>/dev/null)" = 0.1.2 ]; then ok; else bad "unset AGENT_NAME must reach the advance as omp-kit-autocut: rc=$rc agent=$(cat "$ADVANCE_AGENT_FILE" 2>/dev/null) $out"; fi
rm -f "$ADVANCE_AGENT_FILE" "$TMP/installed-version"
out=$(AGENT_NAME=CustomSeat-1 TERN_PANE=9 AUTOCUT_RELEASE_LOCAL="sh $TMP/release-stub" AUTOCUT_ADVANCE="sh $TMP/advance-identity" AUTOCUT_INSTALL="sh $TMP/install-record" sh "$AUTOCUT" run --repo "$repo" 2>&1)
rc=$?
if [ "$rc" = 0 ] && [ "$(cat "$ADVANCE_AGENT_FILE" 2>/dev/null)" = "CustomSeat-1" ]; then ok; else bad "a set AGENT_NAME must be kept for the advance: rc=$rc agent=$(cat "$ADVANCE_AGENT_FILE" 2>/dev/null) $out"; fi
cat > "$TMP/advance-pending" <<'SH'
#!/bin/sh
[ "$*" = "--advance-only --fresh-main --version 0.1.2" ] || exit 99
printf 'NEXT_VERSION_PR_PENDING https://example.invalid/pr/42\n'
exit 3
SH
rm -f "$TMP/installed-version"
out=$(env -u AGENT_NAME -u TERN_PANE AUTOCUT_RELEASE_LOCAL="sh $TMP/release-stub" AUTOCUT_ADVANCE="sh $TMP/advance-pending" AUTOCUT_INSTALL="sh $TMP/install-record" sh "$AUTOCUT" run --repo "$repo" 2>&1)
rc=$?
if [ "$rc" = 0 ] && [ "$(cat "$TMP/installed-version" 2>/dev/null)" = 0.1.2 ] \
	&& tail -n 1 "$repo/.git/omp-kit/autocut.log" | jq -e --arg sha "$c5" '.action == "ADVANCE_PENDING" and .source == $sha and .version == "0.1.2" and (.reason | contains("https://example.invalid/pr/42")) and (.reason | contains("retry") | not)' >/dev/null \
	&& printf '%s\n' "$out" | grep -q '"action":"CUT"'; then ok; else bad "rc 3 with a pending PR line must log ADVANCE_PENDING with its url: rc=$rc $out"; fi
cat > "$TMP/advance-rc3" <<'SH'
#!/bin/sh
[ "$*" = "--advance-only --fresh-main --version 0.1.2" ] || exit 99
echo "fixture advance rc3 without a PR line" >&2
exit 3
SH
rm -f "$TMP/installed-version"
out=$(env -u AGENT_NAME -u TERN_PANE AUTOCUT_RELEASE_LOCAL="sh $TMP/release-stub" AUTOCUT_ADVANCE="sh $TMP/advance-rc3" AUTOCUT_INSTALL="sh $TMP/install-record" sh "$AUTOCUT" run --repo "$repo" 2>&1)
rc=$?
if [ "$rc" = 0 ] && [ "$(cat "$TMP/installed-version" 2>/dev/null)" = 0.1.2 ] \
	&& tail -n 1 "$repo/.git/omp-kit/autocut.log" | jq -e --arg sha "$c5" '.action == "ADVANCE_FAILED" and .source == $sha and .version == "0.1.2"' >/dev/null; then ok; else bad "rc 3 without a pending PR line must stay ADVANCE_FAILED: rc=$rc $out"; fi
rm -f "$TMP/installed-version"

printf 'autocut-advance-identity: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" -eq 0 ]

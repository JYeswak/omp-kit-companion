#!/bin/sh
export var bound_test;
bound_test=`
# autocut-preflight-bound.test.ts -- AUTOCUTPREFLIGHTBOUND1 (ompkit-z6l1s6) contract for time-bounded
# preflight calls in scripts/autocut.sh. A product_beads preflight that hangs past the
# AUTOCUT_PREFLIGHT_TIMEOUT_S bound is killed and logged as a bounded preflight timeout instead of
# wedging the hourly cut, and a fast stub still selects its candidate unchanged.
#
# Dual-carrier file: TypeScript sees a shebang, an exported var declaration, and one template-literal
# assignment, so the commit gates parse it and bun executes it as zero tests; bash runs the export as
# a silent builtin and executes the shell test below in a command substitution whose status is the
# file status. Shell body rules: no backquote and no dollar-brace anywhere, so the template literal
# stays intact (plain dollar and paren-substitution are fine). PASS lines go to stderr because the
# substitution captures stdout.
#
# Usage: bash tests/cli/autocut-preflight-bound.test.ts planted|control
# planted: the product_beads stub sleeps 60s; autocut must finish in well under that with a WAIT
#   decision that names the bounded preflight timeout (rc 0). Against the parent commit the same
#   mode waits out the whole sleep and cuts, so the WAIT assertion below is what goes red there.
# control: two phases in one file so the box proves the change, not just the fast path. Phase A runs
#   an instant stub and must CUT the candidate (passes before and after, guards the fast path).
#   Phase B sleeps 10s with a 2s bound and must WAIT naming the timeout in well under 10s (fails on
#   the parent, which has no bound and waits the full sleep, then cuts). Control is rc 0 only when
#   both phases pass, so it is red at the parent and green with the fix.
if [ $# -eq 0 ]; then printf 'usage: %s planted|control\n' "$0" >&2; exit 2; fi
mode=$1
case "$mode" in planted|control) ;; *) printf 'usage: %s planted|control\n' "$0" >&2; exit 2 ;; esac
REPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
if [ -z "$TMPDIR" ]; then TMPDIR=/tmp; fi
TMP=$(mktemp -d "$TMPDIR/autocut-preflight-bound.XXXXXX") || exit 1
trap 'rm -rf "$TMP"' EXIT HUP INT TERM
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
export GIT_CEILING_DIRECTORIES="$TMP"

origin="$TMP/origin.git"
git init -q --bare "$origin"
repo="$TMP/repo"
git init -q -b main "$repo"
git -C "$repo" config user.email t@example.invalid
git -C "$repo" config user.name t
printf '{"name":"fixture","version":"0.1.0"}\n' > "$repo/package.json"
printf 'base\n' > "$repo/note.txt"
git -C "$repo" add -A
git -C "$repo" commit -qm base --no-verify
git -C "$repo" tag v0.1.0
git -C "$repo" remote add origin "$origin"
git -C "$repo" push -q origin main --tags 2>/dev/null
printf '{"name":"fixture","version":"0.1.1"}\n' > "$repo/package.json"
printf 'work\n' > "$repo/note.txt"
git -C "$repo" add -A
git -C "$repo" commit -qm "work 0.1.1" --no-verify
candidate=$(git -C "$repo" rev-parse HEAD)
git -C "$repo" push -q origin main 2>/dev/null
git -C "$repo" fetch -q origin
printf '[[{"tag_name":"v0.1.0","draft":false,"prerelease":false,"published_at":"2026-01-01T00:00:00Z"}]]\n' > "$TMP/releases.json"

# The driver shadows release-preflight.sh: product_beads sleeps PREFLIGHT_BOUND_SLEEP_S seconds
# (0 is instant) so each phase below chooses its own hang length; verdict/ci answer instantly so
# only the product_beads bound is exercised; everything else delegates to the real script.
mkdir -p "$TMP/driver/scripts"
for name in autocut.sh kitlib-tmp.sh pysafe.py release-preflight.sh release-notes.sh release-notes.ts; do
	ln -s "$REPO/scripts/$name" "$TMP/driver/scripts/$name"
done
mv "$TMP/driver/scripts/release-preflight.sh" "$TMP/driver/scripts/real-release-preflight.sh"
export PREFLIGHT_BOUND_TMP="$TMP"
cat > "$TMP/driver/scripts/release-preflight.sh" <<'WRAPPER_EOF'
#!/bin/sh
set -u
REAL="$PREFLIGHT_BOUND_TMP/driver/scripts/real-release-preflight.sh"
case "$1" in
	product_beads)
		case "$PREFLIGHT_BOUND_SLEEP_S" in ""|0) ;; *) sleep "$PREFLIGHT_BOUND_SLEEP_S" ;; esac
		exit 0 ;;
	verdict) printf 'PASS\n'; exit 0 ;;
	ci) printf 'CI_GREEN fixture\n'; exit 0 ;;
	*) exec sh "$REAL" "$@" ;;
esac
WRAPPER_EOF
chmod +x "$TMP/driver/scripts/release-preflight.sh"

if [ "$mode" = planted ]; then
	start=$(date +%s)
	out=$(PREFLIGHT_BOUND_SLEEP_S=60 AUTOCUT_PREFLIGHT_TIMEOUT_S=3 AUTOCUT_NO_FETCH=1 TMPDIR="$TMP" \
		AUTOCUT_RELEASES_JSON="$TMP/releases.json" AUTOCUT_RELEASE_LOCAL="echo" AUTOCUT_INSTALL="echo" \
		sh "$TMP/driver/scripts/autocut.sh" plan --repo "$repo" --now 2>&1)
	rc=$?
	end=$(date +%s)
	elapsed=$((end - start))
	action=$(printf '%s\n' "$out" | jq -Rr 'fromjson? | select(.action and .action != "ADVANCE_OK" and .action != "ADVANCE_FAILED") | .action' | tail -n 1)
	if [ "$rc" = 0 ] && [ "$action" = WAIT ] && [ "$elapsed" -lt 30 ] \
		&& printf '%s\n' "$out" | grep -Fq 'product_beads preflight timed out after 3s'; then
		printf 'PASS planted: hung product_beads killed after a 3s bound (elapsed %ss), WAIT names the timeout\n' "$elapsed" >&2
		exit 0
	fi
	printf 'FAIL planted: rc=%s action=%s elapsed=%ss\n%s\n' "$rc" "$action" "$elapsed" "$out" >&2
	exit 1
fi

# control phase A: instant stub must CUT the candidate unchanged.
out_a=$(PREFLIGHT_BOUND_SLEEP_S=0 AUTOCUT_PREFLIGHT_TIMEOUT_S=3 AUTOCUT_NO_FETCH=1 TMPDIR="$TMP" \
	AUTOCUT_RELEASES_JSON="$TMP/releases.json" AUTOCUT_RELEASE_LOCAL="echo" AUTOCUT_INSTALL="echo" \
	sh "$TMP/driver/scripts/autocut.sh" plan --repo "$repo" --now 2>&1)
rc_a=$?
action_a=$(printf '%s\n' "$out_a" | jq -Rr 'fromjson? | select(.action and .action != "ADVANCE_OK" and .action != "ADVANCE_FAILED") | .action' | tail -n 1)
source_a=$(printf '%s\n' "$out_a" | jq -Rr 'fromjson? | select(.action and .action != "ADVANCE_OK" and .action != "ADVANCE_FAILED") | .source' | tail -n 1)
if [ "$rc_a" != 0 ] || [ "$action_a" != CUT ] || [ "$source_a" != "$candidate" ]; then
	printf 'FAIL control phase A: fast stub must CUT the candidate: rc=%s action=%s source=%s want=%s\n%s\n' "$rc_a" "$action_a" "$source_a" "$candidate" "$out_a" >&2
	exit 1
fi

# control phase B: a 10s hang with a 2s bound must WAIT naming the timeout in well under 10s.
# The parent has no bound, so it waits the full sleep and cuts: red there, green here.
start=$(date +%s)
out_b=$(PREFLIGHT_BOUND_SLEEP_S=10 AUTOCUT_PREFLIGHT_TIMEOUT_S=2 AUTOCUT_NO_FETCH=1 TMPDIR="$TMP" \
	AUTOCUT_RELEASES_JSON="$TMP/releases.json" AUTOCUT_RELEASE_LOCAL="echo" AUTOCUT_INSTALL="echo" \
	sh "$TMP/driver/scripts/autocut.sh" plan --repo "$repo" --now 2>&1)
rc_b=$?
end=$(date +%s)
elapsed=$((end - start))
action_b=$(printf '%s\n' "$out_b" | jq -Rr 'fromjson? | select(.action and .action != "ADVANCE_OK" and .action != "ADVANCE_FAILED") | .action' | tail -n 1)
if [ "$rc_b" = 0 ] && [ "$action_b" = WAIT ] && [ "$elapsed" -lt 8 ] \
	&& printf '%s\n' "$out_b" | grep -Fq 'product_beads preflight timed out after 2s'; then
	printf 'PASS control: fast stub CUTs %s and a 10s hang is bounded to 2s (elapsed %ss), WAIT names the timeout\n' "$candidate" "$elapsed" >&2
	exit 0
fi
printf 'FAIL control phase B: rc=%s action=%s elapsed=%ss\n%s\n' "$rc_b" "$action_b" "$elapsed" "$out_b" >&2
exit 1
`;

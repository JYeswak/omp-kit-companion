#!/bin/sh
# autocut-qualify.test.sh -- AUTOCUTQUALIFY1 (ompkit-hbt6q.1) contract for scripts/autocut.sh.
# Lands defer qualification to the release owner (DEFERRED_TO_RELEASE), so a head with no
# main-role verdict yet reads NOT_QUALIFIED(MISS). A run tick must then start the reconciler
# once and log QUALIFYING with that sha instead of WAIT; a request already in flight logs
# QUALIFYING without a second start; FAIL and plan/--dry-run stay read-only and keep WAIT.
# The fixture's verdict stub answers PASS only for trees listed in $PASS_TREES (else MISS).
set -u
REPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
AUTOCUT="${AUTOCUT_UNDER_TEST:-$REPO/scripts/autocut.sh}"
mkdir -p "$REPO/var/agent-tmp" || exit 1
. "$REPO/scripts/kitlib-tmp.sh"
KITLIB_TMP_ROOT="$REPO/var/agent-tmp" kitlib_tmp TMP autocut-qualify-test || exit 1
export TMP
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
mkdir -p "$repo/scripts"
cat > "$repo/scripts/full-suite-verdict-store.py" <<'PY'
import os, sys
assert sys.argv[1] in ("require-pass", "qualification-state") and sys.argv[sys.argv.index("--role") + 1] == "main"
tree = sys.argv[sys.argv.index("--tree") + 1]
if tree == os.environ.get("FAIL_TREE", ""):
    print("FAIL" if sys.argv[1] == "qualification-state" else "FAIL 1")
    sys.exit(1)
if sys.argv[1] == "qualification-state" and tree == os.environ.get("UNAVAILABLE_TREE", ""):
    print("UNAVAILABLE")
    print("VERDICT_STORE_REASON: corrupt exact record", file=sys.stderr)
    sys.exit(1)
listed = open(os.environ["PASS_TREES"]).read().split() if os.path.exists(os.environ.get("PASS_TREES", "")) else []
print("PASS" if tree in listed else "MISS")
sys.exit(0 if tree in listed else 1)
PY
# shellcheck disable=SC2016 # the fixture fixed-env.sh expands PINNED_DIR when sourced, not this shell
printf 'PATH="${PINNED_DIR:+$PINNED_DIR:}$PATH"\nexport PATH\n' > "$repo/scripts/fixed-env.sh"
# shellcheck disable=SC2016 # the suite probe expands its own fixture environment
printf 'printf "suite started\\n" >"$PASS_TREES.suite"\nexit 4\n' > "$repo/scripts/release-verdict.sh"
printf '# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-01-01\n\n- Base.\n' > "$repo/CHANGELOG.md"
mkdir -p "$repo/src" "$repo/changelog.d"
# The fixture repo configures no hooks, so these commits run no gate by construction.
commit() { # VERSION MESSAGE -> prints the new sha
	printf '{"name":"fixture","version":"%s"}\n' "$1" > "$repo/package.json"
	printf '%s\n' "$2" > "$repo/note.txt"
	git -C "$repo" add -A
	git -C "$repo" commit -q -m "$2"
	git -C "$repo" rev-parse HEAD
}
base=$(commit 0.1.0 base)
git -C "$repo" tag v0.1.0 "$base"
git -C "$repo" remote add origin "$origin"
git -C "$repo" push -q origin main --tags 2>/dev/null
printf 'fixture\n' > "$repo/src/product-1.txt"
printf '### Added\n- Fixture.\n' > "$repo/changelog.d/ompkit-auto1.md"
git -C "$repo" add -- "src/product-1.txt" "changelog.d/ompkit-auto1.md"
git -C "$repo" commit -qm "deliver test product" -m "Bead: ompkit-auto1" || exit 1
c1=$(commit 0.1.1 "work one")
git -C "$repo" push -q origin main 2>/dev/null
git -C "$repo" fetch -q origin
export PASS_TREES="$TMP/pass-trees" AUTOCUT_NO_FETCH=1 TMPDIR="$TMP" AUTOCUT_ADVANCE=true OMP_KIT_AUTOCUT_DEV=1
: > "$PASS_TREES"
printf '[[{"tag_name":"v0.1.0","draft":false,"prerelease":false,"published_at":"2026-01-01T00:00:00Z"}]]\n' > "$TMP/releases.json"
export AUTOCUT_RELEASES_JSON="$TMP/releases.json"
field() { printf '%s\n' "$1" | jq -Rr 'fromjson? | select(.action and .action != "ADVANCE_OK" and .action != "ADVANCE_FAILED") | .'"$2" | tail -n 1; }

# AUTOCUTENTRY1: hosted exact CI is checked before verdict lookup; answer green for the exact
# queried main-push sha so the planted run stays offline and deterministic.
mkdir -p "$TMP/ci-bin"
cat > "$TMP/ci-bin/gh" <<'SH'
#!/bin/sh
sha=
prev=
for arg in "$@"; do
	[ "$prev" = "--commit" ] && sha=$arg
	prev=$arg
done
printf '[{"databaseId":2,"headSha":"%s","headBranch":"main","event":"push","status":"completed","conclusion":"success"}]\n' "$sha"
SH
chmod +x "$TMP/ci-bin/gh"
PATH="$TMP/ci-bin:$PATH"
export PATH

# One snapshot prefilter reads the verdict store directory; a stored family member makes the
# candidate PRESENT so the candidate-owned typed lookup runs.
export FULL_SUITE_VERDICT_CACHE_DIR="$TMP/verdict-cache"
mkdir -p "$FULL_SUITE_VERDICT_CACHE_DIR"
: > "$FULL_SUITE_VERDICT_CACHE_DIR/$(git -C "$repo" rev-parse "$c1^{tree}").main.fixture.json"

gdb=$(git -C "$repo" rev-parse --absolute-git-dir)
mkdir -p "$gdb/omp-kit/release-qualification"
export QUALIFY_STATE="$gdb/omp-kit/release-qualification"
: > "$TMP/qualify-calls"
cat > "$TMP/qualify-stub.sh" <<'SH'
#!/bin/sh
printf '%s\n' "$1" >> "$TMP/qualify-calls"
python3 - "$QUALIFY_STATE" "$1" <<'PY'
import os, sqlite3, sys
os.makedirs(sys.argv[1], exist_ok=True, mode=0o700)
con = sqlite3.connect(os.path.join(sys.argv[1], "requests-v1.sqlite3"))
con.executescript("CREATE TABLE IF NOT EXISTS frontier (id INTEGER PRIMARY KEY CHECK (id = 1), sha TEXT NOT NULL);CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY, sha TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, owner TEXT, done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)), overdue INTEGER NOT NULL DEFAULT 0 CHECK (overdue IN (0, 1)));")
con.execute("INSERT OR IGNORE INTO requests(sha, created) VALUES (?, 1)", (sys.argv[2],))
con.execute("INSERT OR REPLACE INTO frontier(id, sha) VALUES (1, ?)", (sys.argv[2],))
con.commit()
PY
SH
chmod +x "$TMP/qualify-stub.sh"
export AUTOCUT_QUALIFY="sh $TMP/qualify-stub.sh"
calls() { wc -l < "$TMP/qualify-calls" | tr -d ' '; }

# 1. One MISS candidate: a run tick starts the reconciler exactly once and logs QUALIFYING.
out=$(sh "$AUTOCUT" run --repo "$repo" --floor-hours 0 2>&1); rc=$?
if [ "$rc" = 0 ] && [ "$(field "$out" action)" = QUALIFYING ] && [ "$(field "$out" source)" = "$c1" ] \
	&& [ "$(field "$out" version)" = 0.1.1 ] && [ "$(calls)" = 1 ] \
	&& [ "$(cat "$TMP/qualify-calls")" = "$c1" ]; then ok; else bad "run tick qualifies the MISS head once: rc=$rc $out"; fi

# 2. The same sha already requested: QUALIFYING without a second starter call.
python3 - "$gdb/omp-kit/release-qualification/requests-v1.sqlite3" "$c1" <<'PY'
import sqlite3, sys
con = sqlite3.connect(sys.argv[1])
con.executescript("CREATE TABLE IF NOT EXISTS frontier (id INTEGER PRIMARY KEY CHECK (id = 1), sha TEXT NOT NULL);CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY, sha TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, owner TEXT, done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)), overdue INTEGER NOT NULL DEFAULT 0 CHECK (overdue IN (0, 1)));")
con.execute("INSERT OR IGNORE INTO requests(sha, created) VALUES (?, 1)", (sys.argv[2],))
con.commit()
PY
out=$(sh "$AUTOCUT" run --repo "$repo" --floor-hours 0 2>&1); rc=$?
reason=$(field "$out" reason)
if [ "$rc" = 0 ] && [ "$(field "$out" action)" = QUALIFYING ] && [ "$(field "$out" source)" = "$c1" ] \
	&& [ "$(calls)" = 1 ]; then
	case "$reason" in *already*) ok ;; *) bad "in-flight tick must say already requested: $reason" ;; esac
else
	bad "in-flight tick qualifies without a second call: rc=$rc $out"
fi

# 3. Plan is read-only: WAIT, and the starter stays uncalled.
out=$(sh "$AUTOCUT" plan --repo "$repo" 2>&1); rc=$?
if [ "$rc" = 0 ] && [ "$(field "$out" action)" = WAIT ] && [ "$(calls)" = 1 ]; then ok; else bad "plan must wait read-only: rc=$rc $out"; fi

# 4. A dry run never starts the suite either: WAIT, and the starter stays uncalled.
out=$(sh "$AUTOCUT" run --repo "$repo" --dry-run 2>&1); rc=$?
if [ "$rc" = 0 ] && [ "$(field "$out" action)" = WAIT ] && [ "$(calls)" = 1 ]; then ok; else bad "dry-run must wait read-only: rc=$rc $out"; fi

# 5. A FAIL verdict is not a qualification request: WAIT, and the starter stays uncalled.
out=$(FAIL_TREE=$(git -C "$repo" rev-parse "$c1^{tree}") sh "$AUTOCUT" run --repo "$repo" 2>&1); rc=$?
if [ "$rc" = 0 ] && [ "$(field "$out" action)" = WAIT ] && [ "$(calls)" = 1 ]; then ok; else bad "FAIL must wait without starting qualification: rc=$rc $out"; fi
# 6. Typed UNAVAILABLE (corrupt stored family) keeps a typed WAIT and dispatches nothing.
corrupt_tree=$(git -C "$repo" rev-parse "$c1^{tree}")
printf '{not json\n' > "$FULL_SUITE_VERDICT_CACHE_DIR/$corrupt_tree.main.fixture.json"
out=$(UNAVAILABLE_TREE="$corrupt_tree" sh "$AUTOCUT" run --repo "$repo" 2>&1); rc=$?
if [ "$rc" = 0 ] && [ "$(field "$out" action)" = WAIT ] && [ "$(calls)" = 1 ] \
	&& printf '%s' "$out" | grep -q 'verdict UNAVAILABLE' \
	&& printf '%s' "$out" | grep -q 'no qualification intent dispatched'; then ok; else bad "UNAVAILABLE must wait typed without qualification: rc=$rc $out"; fi
printf '{"verdict":"FAIL"}\n' > "$FULL_SUITE_VERDICT_CACHE_DIR/$corrupt_tree.main.fixture.json"

printf 'autocut-qualify: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" -eq 0 ]

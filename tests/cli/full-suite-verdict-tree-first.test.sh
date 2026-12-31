#!/bin/sh
# full-suite-verdict-tree-first.test.sh — TREEFIRST1 (ompkit-trr2u, ompkit-194d3).
# The verdict store validates --tree before any repository, judge, runtime probe or store access.
# Control: an invalid tree with valid roots is refused with VERDICT_STORE_ERROR (rc 2), and a
# well-formed but absent tree still flows through to MISS. Planted: an invalid tree with missing
# --repo/--judge-root/--suite-root roots must report VERDICT_STORE_ERROR naming the tree with no
# traceback; before the fix repository_root raised first and the command died with a traceback
# (rc 1). List, culprit and rerun-failures share the boundary: before ompkit-194d3 they read
# or scanned the store/work inputs before rejecting the malformed tree.
set -u
KITROOT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
REPO_TMP="$KITROOT_DIR/var/agent-tmp"
mkdir -p "$REPO_TMP"
# shellcheck source=scripts/kitlib-tmp.sh
. "$KITROOT_DIR/scripts/kitlib-tmp.sh"
KITLIB_TMP_ROOT=$REPO_TMP
kitlib_tmp TMP full-suite-verdict-tree-first-test || exit 1
pass=0
fail=0
TREE_ERROR='VERDICT_STORE_ERROR: tree must be a full Git tree hash'
ok() { if [ "$1" = 0 ]; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'FAIL %s\n' "$2"; fi; }
run_store() { python3 "$KITROOT_DIR/scripts/full-suite-verdict-store.py" "$@"; }
check_tree_error() {
  rc=$2
  out=$3
  printf '%s' "$out" | grep -qF "$TREE_ERROR" && [ "$rc" = 2 ] \
    && ! printf '%s' "$out" | grep -q 'Traceback'
  ok $? "$1: rc=$rc out=$out"
}
rc=0
out=$(run_store require-pass --repo "$KITROOT_DIR" --tree not-a-hash --role main \
  --judge-root "$KITROOT_DIR" --suite-root "$KITROOT_DIR" --cache-dir "$TMP/cache" 2>&1) || rc=$?
check_tree_error "control-invalid-tree-valid-roots-refused" "$rc" "$out"

# Planted 1: require-pass with an invalid tree and missing roots still names the tree first.
rc=0
out=$(run_store require-pass --repo "$KITROOT_DIR/no-such-repo" --tree not-a-hash --role main \
  --judge-root "$KITROOT_DIR/no-such-judge" --suite-root "$KITROOT_DIR/no-such-suite" \
  --cache-dir "$TMP/cache" 2>&1) || rc=$?
check_tree_error "tree-first-require-pass" "$rc" "$out"

# Planted 2: path with an invalid tree and a missing repo still names the tree first.
rc=0
out=$(run_store path --repo "$KITROOT_DIR/no-such-repo" --tree not-a-hash --role main \
  --cache-dir "$TMP/cache" 2>&1) || rc=$?
check_tree_error "tree-first-path" "$rc" "$out"

# Planted 3: lookup with an invalid tree and a missing repo still names the tree first.
rc=0
out=$(run_store lookup --repo "$KITROOT_DIR/no-such-repo" --tree NOTHEX --role main \
  --checks 0000000000000000000000000000000000000000000000000000000000000000 --runtime tree-first-test \
  --judge-root "$KITROOT_DIR/no-such-judge" --suite-root "$KITROOT_DIR/no-such-suite" \
  --cache-dir "$TMP/cache" 2>&1) || rc=$?
check_tree_error "tree-first-lookup" "$rc" "$out"

# Planted 4: flakes with an invalid tree and missing roots still names the tree first.
rc=0
out=$(run_store flakes --repo "$KITROOT_DIR/no-such-repo" --tree '!!!' --role main \
  --judge-root "$KITROOT_DIR/no-such-judge" --suite-root "$KITROOT_DIR/no-such-suite" \
  --cache-dir "$TMP/cache" 2>&1) || rc=$?
check_tree_error "tree-first-flakes" "$rc" "$out"

# Planted 5: list with an invalid tree names the tree before reading the store.
rc=0
out=$(run_store list --repo "$KITROOT_DIR" --tree not-a-hash --judge-root "$KITROOT_DIR" \
  --cache-dir "$TMP/cache" 2>&1) || rc=$?
check_tree_error "tree-first-list" "$rc" "$out"

# Planted 6: culprit with an invalid tree names the tree before searching for a FAIL record.
rc=0
out=$(run_store culprit --repo "$KITROOT_DIR" --tree not-a-hash --role main --judge-root "$KITROOT_DIR" \
  --sha 0000000000000000000000000000000000000000 --author fixture \
  --failing-file tests/cli/fixture.test.ts --cache-dir "$TMP/cache" 2>&1) || rc=$?
check_tree_error "tree-first-culprit" "$rc" "$out"

# Planted 7: rerun-failures with an invalid tree names the tree before reading its rows.
rc=0
out=$(run_store rerun-failures --rows "$TMP/missing-rows.json" --archive "$KITROOT_DIR" \
  --tree not-a-hash --log "$TMP/suite.log" --deadline 30 2>&1) || rc=$?
check_tree_error "tree-first-rerun-failures" "$rc" "$out"

# Control: a well-formed but absent tree still flows through to MISS, not a tree refusal.
rc=0
out=$(run_store require-pass --repo "$KITROOT_DIR" --tree 0000000000000000000000000000000000000000 \
  --role main --judge-root "$KITROOT_DIR" --suite-root "$KITROOT_DIR" --cache-dir "$TMP/cache" 2>&1) || rc=$?
[ "$rc" = 1 ] && [ "$out" = "MISS" ] && ! printf '%s' "$out" | grep -q 'VERDICT_STORE_ERROR'
ok $? "control-valid-tree-passes-through: rc=$rc out=$out"

# Control: list without --tree still reads the store and reports OK.
rc=0
out=$(run_store list --repo "$KITROOT_DIR" --judge-root "$KITROOT_DIR" --cache-dir "$TMP/cache" 2>&1) || rc=$?
printf '%s' "$out" | grep -q '"overall":"OK"' && [ "$rc" = 0 ]
ok $? "control-list-without-tree-ok: rc=$rc out=$out"

printf 'full-suite-verdict-tree-first: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" = 0 ]

#!/bin/sh
# full-suite-verdict-tree-first.test.sh — TREEFIRST1 (ompkit-trr2u).
# The verdict store refuses a malformed --tree before any repository, judge or suite access.
# Control: an invalid tree with valid roots is refused with VERDICT_STORE_ERROR (rc 2), and a
# well-formed but absent tree still flows through to MISS. Planted: an invalid tree with missing
# --repo/--judge-root/--suite-root roots must still report VERDICT_STORE_ERROR naming the tree
# with no traceback; before the fix repository_root raised first and the command died with a
# traceback (rc 1) and no VERDICT_STORE_ERROR.
set -u
KITROOT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
pass=0
fail=0
ok() { if [ "$1" = 0 ]; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'FAIL %s\n' "$2"; fi; }
run_store() { python3 "$KITROOT_DIR/scripts/full-suite-verdict-store.py" "$@"; }
rc=0
out=$(run_store require-pass --repo "$KITROOT_DIR" --tree not-a-hash --role main \
  --judge-root "$KITROOT_DIR" --suite-root "$KITROOT_DIR" 2>&1) || rc=$?
echo "$out" | grep -q 'VERDICT_STORE_ERROR: tree must be a full Git tree hash' && [ "$rc" = 2 ] \
  && ! echo "$out" | grep -q 'Traceback'
ok $? "control-invalid-tree-valid-roots-refused: rc=$rc out=$out"

# Planted 1: require-pass with an invalid tree and missing roots still names the tree first.
rc=0
out=$(run_store require-pass --repo "$KITROOT_DIR/no-such-repo" --tree not-a-hash --role main \
  --judge-root "$KITROOT_DIR/no-such-judge" --suite-root "$KITROOT_DIR/no-such-suite" 2>&1) || rc=$?
echo "$out" | grep -q 'VERDICT_STORE_ERROR: tree must be a full Git tree hash' && [ "$rc" = 2 ] \
  && ! echo "$out" | grep -q 'Traceback'
ok $? "tree-first-require-pass: rc=$rc out=$out"

# Planted 2: path with an invalid tree and a missing repo still names the tree first.
rc=0
out=$(run_store path --repo "$KITROOT_DIR/no-such-repo" --tree not-a-hash --role main 2>&1) || rc=$?
echo "$out" | grep -q 'VERDICT_STORE_ERROR: tree must be a full Git tree hash' && [ "$rc" = 2 ] \
  && ! echo "$out" | grep -q 'Traceback'
ok $? "tree-first-path: rc=$rc out=$out"

# Planted 3: lookup with an invalid tree and a missing repo still names the tree first.
rc=0
out=$(run_store lookup --repo "$KITROOT_DIR/no-such-repo" --tree NOTHEX --role main \
  --checks 0000000000000000000000000000000000000000000000000000000000000000 --runtime tree-first-test \
  --judge-root "$KITROOT_DIR/no-such-judge" --suite-root "$KITROOT_DIR/no-such-suite" 2>&1) || rc=$?
echo "$out" | grep -q 'VERDICT_STORE_ERROR: tree must be a full Git tree hash' && [ "$rc" = 2 ] \
  && ! echo "$out" | grep -q 'Traceback'
ok $? "tree-first-lookup: rc=$rc out=$out"

# Planted 4: flakes with an invalid tree and missing roots still names the tree first.
rc=0
out=$(run_store flakes --repo "$KITROOT_DIR/no-such-repo" --tree '!!!' --role main \
  --judge-root "$KITROOT_DIR/no-such-judge" --suite-root "$KITROOT_DIR/no-such-suite" 2>&1) || rc=$?
echo "$out" | grep -q 'VERDICT_STORE_ERROR: tree must be a full Git tree hash' && [ "$rc" = 2 ] \
  && ! echo "$out" | grep -q 'Traceback'
ok $? "tree-first-flakes: rc=$rc out=$out"

# Control: a well-formed but absent tree still flows through to MISS, not a tree refusal.
rc=0
out=$(run_store require-pass --repo "$KITROOT_DIR" --tree 0000000000000000000000000000000000000000 \
  --role main --judge-root "$KITROOT_DIR" --suite-root "$KITROOT_DIR" 2>&1) || rc=$?
[ "$rc" = 1 ] && [ "$out" = "MISS" ] && ! echo "$out" | grep -q 'VERDICT_STORE_ERROR'
ok $? "control-valid-tree-passes-through: rc=$rc out=$out"

printf 'full-suite-verdict-tree-first: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" = 0 ]

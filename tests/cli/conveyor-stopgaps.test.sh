#!/bin/sh
# conveyor-stopgaps.test.sh: the check passes on the committed inventory and
# refuses a fixture with one empty bead or one malformed bead suffix, naming the script.
# Fails closed: any unexpected rc fails the suite.
set -u

pass=0
fail=0

ok() { pass=$((pass + 1)); echo "ok: $1"; }
no() { fail=$((fail + 1)); echo "NOT OK: $1"; }

out=$(sh scripts/conveyor-stopgaps-check.sh 2>&1); rc=$?
case "$rc:$out" in
  0:*"unretired=0"*) ok "control: committed inventory exits 0 with unretired=0 ($out)" ;;
  *) no "control: expected rc 0 with unretired=0, got rc $rc: $out" ;;
esac

out=$(sh scripts/conveyor-stopgaps-check.sh --doc tests/fixtures/conveyor-stopgaps/empty-bead.md 2>&1); rc=$?
case "$rc:$out" in
  1:*"route.py"*) ok "planted: empty bead exits 1 and names route.py ($out)" ;;
  *) no "planted: expected rc 1 naming route.py, got rc $rc: $out" ;;
esac
out=$(sh scripts/conveyor-stopgaps-check.sh --doc tests/fixtures/conveyor-stopgaps/bad-suffix-bead.md 2>&1); rc=$?
case "$rc:$out" in
  1:*"route.py"*) ok "malformed suffix exits 1 and names route.py ($out)" ;;
  *) no "malformed suffix: expected rc 1 naming route.py, got rc $rc: $out" ;;
esac


echo "conveyor-stopgaps tests: pass=$pass fail=$fail"
[ "$fail" -eq 0 ]

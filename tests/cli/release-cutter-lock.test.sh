#!/bin/sh
# release-cutter-lock.test.sh -- ONECUTTER1 (ompkit-fl3o9): one machine-wide cutter lease.
set -u
REPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
mkdir -p "$REPO/var/agent-tmp" || exit 1
. "$REPO/scripts/kitlib-tmp.sh"
KITLIB_TMP_ROOT="$REPO/var/agent-tmp" kitlib_tmp TMP release-cutter-lock || exit 1
# The shipped functions live inline in release-local.sh; extract exactly those definitions.
sed -n '/^release_cutter_lock_acquire()/,/^}/p; /^release_cutter_lock_release()/,/^}/p' \
	"$REPO/scripts/release-local.sh" > "$TMP/lock-fns.sh"
# shellcheck source=/dev/null # the extracted copy of the shipped inline functions
. "$TMP/lock-fns.sh"
# shellcheck source=scripts/kitlib-proc.sh
. "$REPO/scripts/kitlib-proc.sh"
pass=0
fail=0
ok() { pass=$((pass + 1)); }
bad() { fail=$((fail + 1)); printf 'FAIL %s\n' "$1"; }
lock="$TMP/release-cutter.lock"

# 1. A live holder is refused by name, and the holder's record is untouched.
sleep 30 & holder=$!
mkdir -p "$lock"
printf 'pid=%s\nseat=SeatA\nversion=0.2.215\nsource=abc1234\nstarted=2026-12-17T00:00:00Z\n' "$holder" >"$lock/owner"
unset OMP_KIT_RELEASE_CUTTER_HELD
( release_cutter_lock_acquire "$lock" "$holder" "SeatB" "0.2.216" "def5678" ) 2>"$TMP/second.err"
rc2=$?
owner=$(tr '\n' ' ' <"$lock/owner" 2>/dev/null)
	if [ "$rc2" = 4 ] && grep -q 'REFUSED: another release cutter holds' "$TMP/second.err" \
	&& grep -q 'seat=SeatA' "$TMP/second.err" && grep -q 'version=0.2.215' "$TMP/second.err" \
	&& printf '%s' "$owner" | grep -q 'seat=SeatA'; then ok; else bad "live holder refuses the second cutter by name: rc=$rc2 err=$(cat "$TMP/second.err") owner=$owner"; fi
kitlib_signal TERM "$holder" 2>/dev/null || true
wait "$holder" 2>/dev/null || true
rm -f "$lock/owner"
rmdir "$lock" 2>/dev/null || true

# 2. A stale holder that no longer exists is reclaimed once, with no leftover directory.
mkdir -p "$lock"
printf 'pid=999999\nseat=DeadCutter\nversion=0.2.210\nsource=dead\nstarted=2026-01-01T00:00:00Z\n' >"$lock/owner"
unset OMP_KIT_RELEASE_CUTTER_HELD
release_cutter_lock_acquire "$lock" "$$" "SeatC" "0.2.217" "fed9876" 2>"$TMP/stale.err"
rc3=$?
owner3=$(tr '\n' ' ' <"$lock/owner" 2>/dev/null)
if [ "$rc3" = 0 ] && printf '%s' "$owner3" | grep -q 'seat=SeatC'; then ok; else bad "stale dead holder is reclaimed once: rc=$rc3 owner=$owner3"; fi
release_cutter_lock_release "$lock"

# 3. A conflicted mkdir refuses instead of adopting or clobbering another process's lease.
mkdir -p "$lock"
mkdir "$lock/owner" 2>/dev/null || true
unset OMP_KIT_RELEASE_CUTTER_HELD
( release_cutter_lock_acquire "$lock" "$$" "SeatD" "0.2.218" "0bad" ) 2>"$TMP/conflict.err"
rc4=$?
if [ "$rc4" = 4 ] && grep -q 'REFUSED' "$TMP/conflict.err" && [ -d "$lock/owner" ]; then ok; else bad "a conflicted lease refuses without clobbering: rc=$rc4 err=$(cat "$TMP/conflict.err")"; fi

printf 'release-cutter-lock: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" -eq 0 ]

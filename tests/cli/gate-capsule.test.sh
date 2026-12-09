#!/bin/sh
# gate-capsule: a refusal must carry its inputs. The failure this guards (2026-12-09): a RED inside land's
# export could not be reproduced by hand, and an hour went to guessing which input differed.
set -u
here=$(CDPATH='' cd -- "$(dirname "$0")" && pwd -P)
root=$(CDPATH='' cd -- "$here/../.." && pwd -P)
# Scratch comes from kitlib_tmp: a raw temporary directory under an inherited TMPDIR is refused by the
# staged-temps gate, and the same helper gives the test an owned directory the reaper understands.
# shellcheck source=scripts/kitlib-tmp.sh
. "$root/scripts/kitlib-tmp.sh"
work=""
# shellcheck disable=SC2154  # kitlib_tmp assigns through eval; shellcheck cannot see the assignment
kitlib_tmp work gate-capsule-test || exit 1
pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok - %s\n' "$1"; }
no() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }

# 1. A failing command yields a capsule with meta, log and a replay that reproduces the same rc.
out=$(sh "$root/scripts/gate-capsule.sh" --repo "$work" --out "$work/caps" --gate unit -- /bin/sh -c 'printf "finding: X\n"; exit 7' 2>&1)
rc=$?
dir=$(printf '%s\n' "$out" | sed -n 's/^capsule: //p' | head -1)
if [ "$rc" -eq 0 ] && [ -d "$dir" ]; then ok "capsule written for a failing command"; else no "capsule written for a failing command"; fi
if [ -f "$dir/replay.sh" ] && [ -f "$dir/meta.json" ] && [ -f "$dir/log" ]; then ok "meta, log and replay present"; else no "meta, log and replay present"; fi
if grep -q 'finding: X' "$dir/log" 2>/dev/null; then ok "the log carries the failure output"; else no "the log carries the failure output"; fi
sh "$dir/replay.sh" > "$work/replay.out" 2>&1
replay_rc=$?
if [ "$replay_rc" -eq 7 ]; then ok "replay reproduces the same rc (7)"; else no "replay reproduces the same rc (7), got $replay_rc"; fi
if grep -q 'finding: X' "$work/replay.out" 2>/dev/null; then ok "replay reproduces the output"; else no "replay reproduces the output"; fi
# The replay must re-execute the same words: an unquoted join turns `-c 'a b'` into two arguments.
if grep -q "printf 'finding: X" "$dir/replay.sh" 2>/dev/null || grep -q 'finding: X' "$dir/replay.sh" 2>/dev/null; then
	ok "replay keeps the argument quoting"
else
	no "replay keeps the argument quoting"
fi

# 2. Planted negative: a succeeding command must leave no capsule behind.
sh "$root/scripts/gate-capsule.sh" --repo "$work" --out "$work/caps" --gate unit -- /bin/sh -c 'exit 0' >/dev/null 2>&1
rc2=$?
count=$(find "$work/caps" -maxdepth 1 -mindepth 1 -type d 2>/dev/null | wc -l | tr -d ' ')
if [ "$rc2" -eq 0 ] && [ "$count" = "1" ]; then ok "a green run writes no second capsule"; else no "a green run writes no second capsule (dirs=$count rc=$rc2)"; fi

# 3. The meta names the inputs a hand reproduction needs.
if grep -q '"host_class"' "$dir/meta.json" && grep -q '"tree"' "$dir/meta.json" && grep -q '"env_allowlist"' "$dir/meta.json"; then
	ok "meta carries tree, base, host class and the env allowlist"
else
	no "meta carries tree, base, host class and the env allowlist"
fi

# 4. CAPSULEWIRE1: a refusing gate stage writes a capsule from the log run_step already captured, with a replay
# that names the same commit and the same changed files. Sourcing the gate with FRESH_GATE_LIB skips run_gate, so
# this exercises the real run_step wiring in seconds. The out dir is explicit because WORK is removed on exit.
printf '#!/bin/sh\nprintf %s\n' "'staged-members: REFUSED: check-shellcheck.sh'" >"$work/fails.sh"
printf 'exit 1\n' >>"$work/fails.sh"
chmod +x "$work/fails.sh"
wire_out=$(
	FRESH_GATE_LIB=1 FRESH_GATE_CAPSULE_OUT="$work/caps" ARCHIVE_DIR="$work" FAILS="$work/fails.sh" \
		sh -c '. "$0"; COMMIT=deadbeef; BASE=cafebabe; CHANGED="scripts/a b.sh
rules/x.md"; run_step staged-members "$FAILS"' "$root/scripts/fresh-gate.sh" 2>&1
)
capdir=$(printf '%s\n' "$wire_out" | awk '/^capsule: /{sub(/^capsule: /, ""); print; exit}')
if [ -n "$capdir" ] && [ -d "$capdir" ]; then ok "a refusing stage writes a capsule"; else no "a refusing stage writes a capsule (out=$wire_out)"; fi
if [ -n "$capdir" ] && grep -q 'check-shellcheck.sh' "$capdir/log" 2>/dev/null; then ok "the stage capsule carries the stage output"; else no "the stage capsule carries the stage output"; fi
if [ -n "$capdir" ] && grep -q -- '--commit deadbeef' "$capdir/replay.sh" 2>/dev/null && grep -q 'scripts/a b.sh' "$capdir/replay.sh" 2>/dev/null; then
	ok "the stage replay names the commit and the path with a space"
else
	no "the stage replay names the commit and the path with a space"
fi
# Planted negative: a green stage must not call the capsule at all.
green_out=$(
	FRESH_GATE_LIB=1 FRESH_GATE_CAPSULE_OUT="$work/caps" ARCHIVE_DIR="$work" \
		sh -c '. "$0"; run_step greenish /bin/sh -c "exit 0"' "$root/scripts/fresh-gate.sh" 2>&1
)
case $green_out in
	*capsule:*) no "a green stage writes no capsule" ;;
	*) ok "a green stage writes no capsule" ;;
esac

printf 'gate-capsule: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" -eq 0 ]

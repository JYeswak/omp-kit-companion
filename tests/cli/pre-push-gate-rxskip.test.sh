#!/bin/sh
# RXSKIP1 (ompkit-80kzx): a base archive without the regexploit module skips the block
# by name and lets the push proceed; the candidate's own tree carries the checker.
# shellcheck source=tests/cli/pre-push-gate-fixtures.sh
. "$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)/pre-push-gate-fixtures.sh"
repo=$(mkrepo regexskip 'echo FRESH-GATE-RAN')
git -C "$repo" checkout -q HEAD~1
git -C "$repo" rm -q scripts/regexploit-gate.py
git -C "$repo" commit -qm "[test] base without regexploit module"
cp "$KITREPO/scripts/regexploit-gate.py" "$repo/scripts/regexploit-gate.py"
git -C "$repo" add -- scripts/regexploit-gate.py
git -C "$repo" commit -qm "[test] head restores regexploit module"
rc=$(run_adapter "$repo")
out=$(cat "$TMP/out")
if [ "$rc" = "0" ] && printf '%s' "$out" | grep -q 'SKIP regexploit-range: checker absent from base archive' \
	&& printf '%s' "$out" | grep -q 'FRESH-GATE-RAN'; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL base-without-regexploit-skips: rc=%s out<<<%s>>>\n' "$rc" "$out"
fi
printf 'pre-push-gate-rxskip: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" = "0" ]

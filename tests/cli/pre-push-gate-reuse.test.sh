#!/bin/sh
# GATEREUSE1 (2026-12-17): the pre-push adapter used to run the same fresh gate omp-kit land had
# already run on the exact candidate, doubling every landing to 4-11 minutes. A land that judged
# GREEN writes a verdict record; a fresh PASS record naming this exact pushed commit skips the
# duplicate run. Every control below proves the gate still runs whenever the record is absent,
# stale, or for another commit.
pass=0
fail=0
. "$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)/pre-push-gate-fixtures.sh"

with_verdict() { # repo createdMs candidate
	store="$1/.git/omp-kit/gate-verdicts"
	mkdir -p "$store"
	cat > "$store/case.json" <<EOF
{"version":1,"key":{"schema":"omp-kit-land-gate-verdict-v1","candidate":"$3"},"verdict":"PASS","createdMs":$2}
EOF
}

marker="$TMP/reuse-marker"
: > "$marker"
export GATEREUSE_MARKER="$marker"
mkrepo reuse-case 'exit 0' 'printf "%s\n" gate-ran >> "$GATEREUSE_MARKER"; exit 0' > /dev/null
repo="$TMP/reuse-case"
head=$(git -C "$repo" rev-parse HEAD)
base=$(git -C "$repo" rev-parse HEAD~1)
now=$(python3 -c 'import time; print(int(time.time() * 1000))')

# 1. Fresh PASS record for this exact commit: the duplicate run is skipped.
: > "$marker"
with_verdict "$repo" "$now" "$head"
rc=$(run_adapter "$repo")
out=$(cat "$TMP/out")
if [ "$rc" = 0 ] && printf '%s' "$out" | grep -Fq 'reuse land verdict' && ! grep -Fqx 'gate-ran' "$marker"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1))
	printf 'GATEREUSE1 fresh-skip FAILED rc=%s marker=[%s]\n%s\n' "$rc" "$(cat "$marker")" "$out"
fi

# 2. Stale record: it is not a pass for this push, so the gate runs.
: > "$marker"
with_verdict "$repo" "$((now - 20 * 60 * 1000))" "$head"
run_adapter "$repo" > /dev/null
if grep -Fqx 'gate-ran' "$marker"; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'GATEREUSE1 stale-record FAILED: the gate did not run\n'; fi

# 3. Record for another commit: the gate runs.
: > "$marker"
with_verdict "$repo" "$now" "$base"
run_adapter "$repo" > /dev/null
if grep -Fqx 'gate-ran' "$marker"; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'GATEREUSE1 foreign-record FAILED: the gate did not run\n'; fi

# 4. No store at all: the gate runs.
: > "$marker"
rm -rf "$repo/.git/omp-kit/gate-verdicts"
run_adapter "$repo" > /dev/null
if grep -Fqx 'gate-ran' "$marker"; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'GATEREUSE1 no-store FAILED: the gate did not run\n'; fi

printf 'pre-push-gate-reuse: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" = 0 ]

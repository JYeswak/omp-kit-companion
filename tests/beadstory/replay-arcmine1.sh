#!/bin/sh
# ARCMINE1's four acceptance boxes, replayable from a clean checkout with one literal command per box.
#
#   sh tests/beadstory/replay-arcmine1.sh <state-dir> a   # selftest, expect rc 0
#   sh tests/beadstory/replay-arcmine1.sh <state-dir> b   # determinism, expect rc 0
#   sh tests/beadstory/replay-arcmine1.sh <state-dir> c   # pipeline runs, expect rc 0
#   sh tests/beadstory/replay-arcmine1.sh <state-dir> e   # missing tracker refused, expect rc 2
#
# The two inputs are pinned explicitly because the original boxes read a mutable file and never said so:
#
#   code   the checkout this script is run from, at whatever revision it is on. The boxes assert
#          behaviour, not metric values, so they are replayable at any revision that carries the tool.
#          The script cd's into it and calls the tools by literal relative path, so a replayer's working
#          directory cannot silently change which code runs.
#   corpus the tracker at a pinned commit of the repository that versions it, verified by sha256 before
#          it is used. A drifted snapshot fails closed with both digests named instead of silently
#          producing different numbers.
#
# ARCMINE1_TRACKER_REPO must name that repository. It has no default: an absolute machine path baked into
# a shipped file is refused by the portable-paths check, and a guessed path would be the same silent
# preconditions problem in a new place.
set -u

STATE=${1:-}
BOX=${2:-}
if [ -z "$STATE" ] || [ -z "$BOX" ]; then
	printf 'usage: sh tests/beadstory/replay-arcmine1.sh <state-dir> {a|b|c|e}\n' >&2
	exit 2
fi
case $BOX in a|b|c|e) ;; *) printf 'replay: unknown box %s\n' "$BOX" >&2; exit 2 ;; esac

: "${ARCMINE1_TRACKER_REPO:?replay: set ARCMINE1_TRACKER_REPO to the repository that versions .beads/issues.jsonl}"
SNAP_REV=82c7771e
SNAP_SHA=89750ead01f6868dd3f20f44622c8d076b80c8b5c741d03a6c8044dc6a988203

# Absolute state before the cd below, so a relative <state-dir> keeps meaning what the caller meant.
ORIGIN=$PWD
case $STATE in /*) ;; *) STATE=$ORIGIN/$STATE ;; esac
mkdir -p "$STATE" || exit 2

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P) || exit 2
cd "$ROOT" || exit 2

# Box e needs no corpus: it asserts that a missing tracker is refused, that nothing is written, and that
# the refusal names the exact --beads path that was asked for. rc 2 alone is not enough: an argparse
# error, or a fallback to the repository's default tracker, would also exit 2 without proving the
# explicit input was honoured - and a clean checkout has no default tracker to fall back to, which is
# the whole reason the acceptance names one.
if [ "$BOX" = e ]; then
	absent=$STATE/absent-tracker.jsonl
	python3 scripts/beadstory/extract.py --repo "$ROOT" \
		--beads "$absent" --out "$STATE/never.jsonl" 2>"$STATE/e.err"
	rc=$?
	if [ "$rc" -ne 2 ]; then printf 'replay e: expected rc 2, got %s\n' "$rc" >&2; exit 1; fi
	if [ -e "$STATE/never.jsonl" ]; then printf 'replay e: refused but still wrote output\n' >&2; exit 1; fi
	if ! grep -qxF "beadstory: $absent not found" "$STATE/e.err"; then
		printf 'replay e: refusal did not name the exact absent --beads path\n  want: %s\n  got:  %s\n' \
			"beadstory: $absent not found" "$(cat "$STATE/e.err")" >&2
		exit 1
	fi
	printf 'replay e: rc 2, no output file, and the refusal names %s\n' "$absent"
	exit 0
fi

# Materialise the pinned corpus and verify it before anything reads it.
TRACKER=$STATE/tracker.jsonl
git -C "$ARCMINE1_TRACKER_REPO" show "$SNAP_REV:.beads/issues.jsonl" > "$TRACKER" 2>"$STATE/snapshot.err" || {
	printf 'replay: cannot materialise %s from %s\n' "$SNAP_REV" "$ARCMINE1_TRACKER_REPO" >&2; exit 2; }
got=$(shasum -a 256 < "$TRACKER" | cut -d' ' -f1)
if [ "$got" != "$SNAP_SHA" ]; then
	printf 'replay: snapshot digest mismatch\n  expected %s\n  got      %s\n' "$SNAP_SHA" "$got" >&2
	exit 2
fi
printf 'replay: corpus %s bytes, sha256 %s verified\n' "$(wc -c < "$TRACKER" | tr -d ' ')" "$(printf %s "$got" | cut -c1-16)..."

if [ "$BOX" = a ]; then
	python3 tests/beadstory/selftest.py "$STATE/selftest" > "$STATE/a.out" 2>&1
	rc=$?
	tail -1 "$STATE/a.out"
	[ "$rc" -eq 0 ] || { printf 'replay a: selftest rc %s\n' "$rc" >&2; exit 1; }
	grep -q '0 failure(s)' "$STATE/a.out" || { printf 'replay a: no failure line\n' >&2; exit 1; }
	exit 0
fi

# Boxes b and c each build their own state so neither depends on the other.
WORK=$STATE/run-$BOX
python3 scripts/beadstory.py run --repo "$ROOT" --state "$WORK" \
	--beads "$TRACKER" --since 2026-11-01 > "$STATE/$BOX.run.out" 2>&1
rc=$?
if [ "$rc" -ne 0 ]; then printf 'replay %s: pipeline rc %s\n' "$BOX" "$rc" >&2; tail -3 "$STATE/$BOX.run.out" >&2; exit 1; fi
printf 'replay %s: pipeline ok\n' "$BOX"
[ "$BOX" = c ] && exit 0

# b: two ranks, stdout only, each parsed before the bytes are compared. An empty or non-JSON file must
# fail here rather than pass a cmp of two empty files; jq exits non-zero on unparseable input, so this
# is also the parse check.
for n in 1 2; do
	python3 scripts/beadstory.py rank --repo "$ROOT" --state "$WORK" \
		--since 2026-11-01 --evaluate --json > "$STATE/d$n.json" 2>"$STATE/d$n.err"
	rrc=$?
	if [ "$rrc" -ne 0 ]; then printf 'replay b: rank %s rc %s\n' "$n" "$rrc" >&2; exit 1; fi
	jq -e '(.scored // 0) > 0 and (.hybrid != null)' "$STATE/d$n.json" > /dev/null || {
		printf 'replay b: run %s produced no parsed metrics\n' "$n" >&2; exit 1; }
	jq -r '"  run scored=" + (.scored|tostring) + " cohort=" + (.cohort_sha256[0:12])' "$STATE/d$n.json"
done
cmp -s "$STATE/d1.json" "$STATE/d2.json" || { printf 'replay b: the two runs differ\n' >&2; exit 1; }
printf 'replay b: two parsed runs byte-identical\n'
exit 0

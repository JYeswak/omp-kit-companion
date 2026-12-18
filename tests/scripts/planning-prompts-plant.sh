#!/bin/sh
# planning-prompts-plant.sh — PLANPROMPTS1 (ompkit-54pd2) box [b]: the pinned planning prompts must
# notice a changed word, and `planning prompt refine` without --plan must be refused with a remedy.
#
# Exit 1 means the pin caught the planted word (the expected, passing outcome of this planted box).
# Exit 0 means the pin did NOT fail on the planted copy (the pin is blind). Exit 4 means the harness
# itself broke: a control failed, the plant did not change the file, or bun did not run the test.
#
# It never edits the working-tree prompts file: the plant goes into a COPY in an owned scratch dir and
# the test reads it through PLANNING_PROMPTS_FILE.
set -u

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P) || exit 4
: "${KITLIB_TMP_ROOT:=$ROOT/var/agent-tmp}"
export KITLIB_TMP_ROOT
mkdir -p "$KITLIB_TMP_ROOT" || exit 4
# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
work='' # assigned by kitlib_tmp via eval
kitlib_tmp work planning-prompts-plant || exit 4

SRC="$ROOT/skills/jeff-planning-enhanced/references/prompts.md"
CLEAN="$work/prompts.clean.md"
PLANTED="$work/prompts.planted.md"
mkdir -p "$work/home" || exit 4
cd "$ROOT" || exit 4

# 1. Refusal: refine without --plan is rc 2 and names the remedy on a second line.
HOME="$work/home" bun src/cli.ts planning prompt refine >"$work/refuse.out" 2>"$work/refuse.err"
rc=$?
if [ "$rc" -ne 2 ] || [ -s "$work/refuse.out" ] || [ "$(grep -c . "$work/refuse.err")" -lt 2 ] || ! grep -q 'planning prompt refine --plan' "$work/refuse.err"; then
	printf 'harness: refine without --plan gave rc=%s, expected rc=2 with a remedy line\n' "$rc" >&2
	exit 4
fi

# 2. Passing control on an unplanted copy, then the planted copy (one changed word in the refine prompt).
cp "$SRC" "$CLEAN" || exit 4
sed 's/Carefully review this entire plan/Carefully skim this entire plan/' "$SRC" >"$PLANTED" || exit 4
if cmp -s "$CLEAN" "$PLANTED"; then
	printf 'harness: the plant did not change the prompts copy\n' >&2
	exit 4
fi

PLANNING_PROMPTS_FILE="$CLEAN" bun test ./tests/cli/planning-prompts.test.ts -t 'recorded sha256' >"$work/control.log" 2>&1
rc=$?
if [ "$rc" -ne 0 ]; then
	printf 'harness: the pin test fails on the unplanted copy (rc=%s)\n' "$rc" >&2
	cat "$work/control.log" >&2
	exit 4
fi

PLANNING_PROMPTS_FILE="$PLANTED" bun test ./tests/cli/planning-prompts.test.ts -t 'recorded sha256' >"$work/planted.log" 2>&1
rc=$?
if [ "$rc" -eq 0 ]; then
	printf 'pin is blind: the test passed on a prompt with a changed word\n' >&2
	exit 0
fi
if grep -q '(fail) recorded sha256' "$work/planted.log"; then
	printf 'pin caught the planted word (rc=1)\n'
	exit 1
fi
printf 'harness: bun failed without the pin test failing (rc=%s)\n' "$rc" >&2
cat "$work/planted.log" >&2
exit 4

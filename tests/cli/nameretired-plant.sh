#!/bin/sh
# NAMERETIRED1 plant: restore the pre-fix project-add.ts, prove PROJECTSTATUS109 fails, restore the candidate.
# A green run here means the new assertion is live and cannot pass vacuously.
set -u
ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P) || exit 2
BAK="$(git -C "$ROOT" rev-parse --git-dir)/nameretired-plant.bak"
cp "$ROOT/src/project-add.ts" "$BAK" || exit 2
restore() { cp "$BAK" "$ROOT/src/project-add.ts"; rm -f "$BAK"; }
trap restore EXIT INT TERM
git -C "$ROOT" show HEAD^:src/project-add.ts > "$ROOT/src/project-add.ts" || exit 2
if (cd "$ROOT" && bun test tests/cli/project-add.test.ts -t PROJECTSTATUS109 >/dev/null 2>&1); then
	printf 'nameretired-plant: FAIL, the test passed with the fix removed\n' >&2
	exit 1
fi
printf 'nameretired-plant: ok, the test fails with the fix removed\n'

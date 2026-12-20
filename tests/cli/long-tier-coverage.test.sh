#!/bin/sh
# ORACLELANE1: enabling strict conveyor coverage must not narrow the global gate.
set -eu
ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
# shellcheck source=tests/cli/git-env-fixtures.sh
. "$ROOT/tests/cli/git-env-fixtures.sh"
# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
kitlib_tmp FIXTURE oracle-lane-cover
export GIT_CEILING_DIRECTORIES="$FIXTURE" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
cd "$FIXTURE"
mkdir -p .github/workflows scripts tests/cli tests/unowned
cp "${CONVEYOR_PARENT_MODULE:-$ROOT/.github/long-tier-tools.py}" .github/long-tier-tools.py
cp "$ROOT/.github/workflows/ci.yml" .github/workflows/ci.yml
cp "$ROOT/scripts/pysafe.py" scripts/pysafe.py
printf '%s\n' '{"long":[]}' > .github/release-test-tiers.json
printf '%s\n' '// A tracked fast test.' > tests/cli/neighbor.test.ts
printf '%s\n' '// A tracked test with no hosted owner.' > tests/unowned/oracle.test.ts
git init -q
git add -- tests/cli/neighbor.test.ts
cover() { python3 -B .github/long-tier-tools.py fast-cover --shards 5 "$@"; }
cover --strict-coverage
git add -- tests/unowned/oracle.test.ts
missing='  UNCOVERED tests/unowned/oracle.test.ts'
advisory=$(cover)
printf '%s\n' "$advisory" | grep -Fx "$missing"
if strict=$(cover --strict-coverage); then
    printf 'not ok ORACLELANE1: uncovered file passed strict fast-cover\n%s\n' "$strict" >&2
    exit 1
else
    [ "$?" -eq 1 ]
fi
printf '%s\n' "$strict" | grep -Fx "$missing"
printf '%s\n' "$strict" | grep -F 'declared coverage failed (1)'
printf 'ok ORACLELANE1\n'

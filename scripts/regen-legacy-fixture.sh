#!/bin/sh
# regen-legacy-fixture.sh [--check]
#
# tests/cli/private-index-land-3.test.ts reconstructs a helperless legacy judge by reverse-applying
# tests/fixtures/legacy-suite-metrics.patch to scripts/suite-metrics.py. That fixture is a diff, so every
# edit to scripts/suite-metrics.py invalidates its context - measured 2026-12-10: two of the night's own
# land-wave changes re-broke it, and the failure reads as a product defect ("a legacy base without HERMETIC1
# helpers still runs its archived judge" with `Expected 0, Received 1`) rather than as a stale fixture.
#
# The legacy source is fixed (tests/fixtures/legacy-suite-metrics.source.py.txt - data, not product code:
# the kitlib scanner refuses a historical os.kill(os.getpid()) in a *.py path, and rightly so for real code);
# only the diff needs redoing.
#   - no flag: rewrite the patch from source -> current file, verify the round trip, report.
#   - --check: change nothing; exit 3 if the patch no longer reproduces the source (CI/test guard).
set -eu
ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P)
SOURCE="$ROOT/tests/fixtures/legacy-suite-metrics.source.py.txt"
LIVE="$ROOT/scripts/suite-metrics.py"
FIXTURE="$ROOT/tests/fixtures/legacy-suite-metrics.patch"
mode=${1:-write}

[ -f "$SOURCE" ] || { echo "regen-legacy-fixture: missing $SOURCE" >&2; exit 2; }
[ -f "$LIVE" ] || { echo "regen-legacy-fixture: missing $LIVE" >&2; exit 2; }

# The kit's own temp helper: the preflight refuses `mktemp` in a staged script, and it is right to -
# this workspace is named, visible and bounded instead of a bare /var/folders path.
# shellcheck source=kitlib-tmp.sh
# shellcheck disable=SC1091
. "$ROOT/scripts/kitlib-tmp.sh"
kitlib_tmp WORKDIR regen-legacy-fixture || exit 2
tmp=$WORKDIR
mkdir -p "$tmp/scripts"
cp "$LIVE" "$tmp/scripts/suite-metrics.py"

if [ "$mode" = "--check" ]; then
  if ! (cd "$tmp" && patch -R -p1 --batch --quiet <"$FIXTURE") 2>/dev/null; then
    echo "regen-legacy-fixture: the fixture no longer applies to scripts/suite-metrics.py; run scripts/regen-legacy-fixture.sh" >&2
    exit 3
  fi
  if ! cmp -s "$tmp/scripts/suite-metrics.py" "$SOURCE"; then
    echo "regen-legacy-fixture: the fixture applies but does not reproduce the legacy source; run scripts/regen-legacy-fixture.sh" >&2
    exit 3
  fi
  echo "regen-legacy-fixture: fresh"
  exit 0
fi

diff -u --label b/scripts/suite-metrics.py --label a/scripts/suite-metrics.py "$SOURCE" "$LIVE" >"$FIXTURE" || true
cp "$LIVE" "$tmp/scripts/suite-metrics.py"
(cd "$tmp" && patch -R -p1 --batch --quiet <"$FIXTURE")
if ! cmp -s "$tmp/scripts/suite-metrics.py" "$SOURCE"; then
  echo "regen-legacy-fixture: round trip does not reproduce the legacy source" >&2
  exit 4
fi
echo "regen-legacy-fixture: wrote $(wc -l <"$FIXTURE") fixture lines; round trip OK"

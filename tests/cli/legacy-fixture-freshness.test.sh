#!/bin/sh
# legacy-fixture-freshness.test.sh — LEGACYFIX1.
#
# The helperless-judge fixture is a diff against scripts/suite-metrics.py, so an edit to that file silently
# invalidates it. Measured 2026-12-10: two of the night's own land-wave commits re-broke it, and the failure
# showed up as `(fail) a legacy base without HERMETIC1 helpers still runs its archived judge` with
# `Expected 0, Received 1` - i.e. as a product defect, not as a stale fixture. This test is the tripwire:
# it fails with the one command that repairs it, before any land has to discover the same thing.
set -u
ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
if out=$(sh "$ROOT/scripts/regen-legacy-fixture.sh" --check 2>&1); then
  echo "legacy-fixture-freshness: pass ($out)"
  exit 0
fi
echo "$out" >&2
echo "legacy-fixture-freshness: FAIL - regenerate with: sh scripts/regen-legacy-fixture.sh" >&2
exit 1

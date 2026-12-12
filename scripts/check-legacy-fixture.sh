#!/bin/sh
# LEGACYFIXTURE1 (ompkit-774u.9.8): judge the legacy reverse-patch fixture against the STAGED tree.
#
# tests/fixtures/legacy-suite-metrics.patch is a diff against scripts/suite-metrics.py, and
# tests/cli/legacy-fixture-freshness.test.sh reconstructs the immutable legacy judge by reverse-applying
# it. A suite-metrics.py edit without a regenerated patch ships a stale fixture, and the failure reads as
# a product defect rather than a stale fixture (measured twice: TOOL1/BUNEXTRACTOWNER1 and GapGrill's
# judging-list change). commit-preflight runs this member only when scripts/suite-metrics.py is judged.
#
# The judged bytes come from the caller's index (commit-preflight's private GIT_INDEX_FILE), never the
# dirty working tree: an unstaged regeneration must not make a stale staged patch look fresh.
set -eu
ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P)
# shellcheck source=kitlib-tmp.sh
# shellcheck disable=SC1091
. "$ROOT/scripts/kitlib-tmp.sh"
kitlib_tmp WORKDIR legacy-fixture-check || exit 2
export_root="$WORKDIR/export"
mkdir -p "$export_root"
if ! git -C "$ROOT" checkout-index -a --prefix="$export_root/"; then
	echo 'LEGACY_FIXTURE_UNAVAILABLE: the judged index could not be exported; nothing was judged' >&2
	exit 2
fi
rc=0
sh "$export_root/scripts/regen-legacy-fixture.sh" --check >"$WORKDIR/check.out" 2>&1 || rc=$?
if [ "$rc" = 0 ]; then
	echo 'legacy-fixture: fresh'
	exit 0
fi
cat "$WORKDIR/check.out" >&2
echo "LEGACY_FIXTURE_STALE: the staged scripts/suite-metrics.py no longer round-trips through tests/fixtures/legacy-suite-metrics.patch (check exit $rc); run sh scripts/regen-legacy-fixture.sh and stage the result" >&2
exit 1

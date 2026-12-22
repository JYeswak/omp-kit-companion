#!/bin/sh
# Real-daemon acceptance. Run only on a host permitted to open an isolated ovnfs mount.
set -eu
cd "$(dirname "$0")/../.."
if ! command -v ovnfs >/dev/null 2>&1; then
    printf '%s\n' 'SKIP: ovnfs is not on PATH; the real-daemon soak needs an isolated ovnfs mount.'
    exit 0
fi

# A small positive window still requires one complete five-lane round.
control=$(python3 -B scripts/ovnfs-leak-soak.py --workers 5 --minutes 0.001 --repos companion)
printf '%s\n' "$control"
rc=0
plant=$(python3 -B scripts/ovnfs-leak-soak.py --workers 5 --minutes 0.001 --repos companion --plant-no-reaper) || rc=$?
printf '%s\n' "$plant"
[ "$rc" -eq 1 ]
printf '%s\n%s\n' "$control" "$plant" | python3 -c '
import json
import sys

control, plant = map(json.loads, sys.stdin)
for result in (control, plant):
    assert result["isolation"] == "private-mount", result
    assert set(result["scenarios"]) == {"land", "abandon", "crash", "long-active", "handoff"}, result
    assert all(count > 0 for count in result["scenarios"].values()), result
    assert result["peak_parallel_workers"] == 5 and result["live"] == 0, result
    assert result["lost_commits"] == 0 and result["remaining_after_teardown"] == 0, result
assert control["verdict"] == "PASS" and control["total"] == control["orphaned_unlanded"] == 0, control
assert plant["verdict"] == "LEAK" and plant["total"] == plant["orphaned_unlanded"] == 2, plant
'

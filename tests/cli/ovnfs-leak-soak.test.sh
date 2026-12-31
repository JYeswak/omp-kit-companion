#!/bin/sh
# OVNFS-SOAK1 real-daemon acceptance. Run on a host permitted to open an isolated
# ovnfs mount. --qualify is non-skippable and requires both complete receipts.
set -eu
ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
cd "$ROOT"
MODE=${1:-control}
case "$MODE" in
    --qualify|control) ;;
    *) printf 'usage: %s [--qualify]\n' "$0" >&2; exit 2 ;;
esac
ovnfs_bin=${OVNFS_BIN:-$(command -v ovnfs 2>/dev/null || true)}
if [ -z "$ovnfs_bin" ] || [ ! -x "$ovnfs_bin" ]; then
    if [ "$MODE" = "--qualify" ]; then
        printf '%s\n' 'SOAK1 REFUSED: ovnfs is required for qualification (no SKIP admitted).' >&2
        exit 2
    fi
    printf '%s\n' 'SKIP: ovnfs is not on PATH; the real-daemon soak needs an isolated ovnfs mount.'
    exit 0
fi
BIN_DIR=$(dirname -- "$ovnfs_bin")
PATH="$BIN_DIR:$PATH"
export PATH
. "$ROOT/scripts/kitlib-tmp.sh"
kitlib_tmp work soak || exit 1
# shellcheck disable=SC2154
control="$work/control.json"
# shellcheck disable=SC2154
plant="$work/plant.json"
set +e
python3 -B scripts/ovnfs-leak-soak.py --workers 5 --minutes 0.001 --repos companion > "$control"
control_rc=$?
python3 -B scripts/ovnfs-leak-soak.py --workers 5 --minutes 0.001 --repos companion --plant-no-reaper > "$plant"
plant_rc=$?
set -e
if [ "$MODE" = "--qualify" ]; then
    [ "$control_rc" -eq 0 ] || { printf 'SOAK1 assertion failed: control rc=%s\n' "$control_rc" >&2; cat "$control" >&2; exit 1; }
    [ "$plant_rc" -eq 1 ] || { printf 'SOAK1 assertion failed: plant rc=%s (want 1)\n' "$plant_rc" >&2; cat "$plant" >&2; exit 1; }
else
    [ "$control_rc" -eq 0 ] || exit "$control_rc"
    [ "$plant_rc" -eq 1 ] || exit 1
fi
python3 -B - "$control" "$plant" <<'PY'
import json
import sys


def load(path, label):
    with open(path, "rb") as handle:
        raw = handle.read(4 * 1024 * 1024)
    try:
        value = json.loads(raw)
    except Exception as exc:  # named assertion, not a startup failure
        raise AssertionError(f"SOAK1 assertion failed: {label} receipt is not JSON: {exc}")
    if not isinstance(value, dict) or not value:
        raise AssertionError(f"SOAK1 assertion failed: {label} receipt missing")
    return value


def need(obj, key, label, kind=None):
    if not isinstance(obj, dict) or key not in obj:
        raise AssertionError(f"SOAK1 assertion failed: {label} missing {key}")
    value = obj[key]
    if kind is not None and not isinstance(value, kind):
        raise AssertionError(f"SOAK1 assertion failed: {label}.{key} wrong type")
    return value


control, plant = load(sys.argv[1], "control"), load(sys.argv[2], "plant")
roles = {"land", "abandon", "crash", "long-active", "handoff"}
for label, receipt in (("control", control), ("plant", plant)):
    if need(receipt, "schema_version", label) != 1 or need(receipt, "kind", label) != "ovnfs-leak-soak":
        raise AssertionError(f"SOAK1 assertion failed: {label} schema/kind")
    if need(receipt, "isolation", label) != "private-mount":
        raise AssertionError(f"SOAK1 assertion failed: {label} not private-mount")
    scenarios = need(receipt, "scenarios", label, dict)
    if set(scenarios) != roles or not all(isinstance(v, int) and v > 0 for v in scenarios.values()):
        raise AssertionError(f"SOAK1 assertion failed: {label} scenarios")
    if need(receipt, "peak_parallel_workers", label) != 5 or need(receipt, "workers_per_repo", label) != 5:
        raise AssertionError(f"SOAK1 assertion failed: {label} five-worker overlap")
    if need(receipt, "remaining_after_teardown", label) != 0 or need(receipt, "lost_commits", label) != 0:
        raise AssertionError(f"SOAK1 assertion failed: {label} teardown/lost commits")
    if need(receipt, "unarchived_unique_bytes", label) != 0 or need(receipt, "reachable_sentinel_oids", label) != 5:
        raise AssertionError(f"SOAK1 assertion failed: {label} sentinel OID custody")
    per_repo = need(receipt, "per_repo", label, dict)
    repo = need(per_repo, "companion", f"{label}.per_repo", dict)
    overlap = need(repo, "overlap", f"{label}.companion", dict)
    if (need(overlap, "workers", label) != 5 or need(overlap, "distinct_sessions", label) != 5
            or need(overlap, "arrived", label) != 5 or need(overlap, "departed", label) != 5
            or need(overlap, "overlap", label) is not True):
        raise AssertionError(f"SOAK1 assertion failed: {label} five-session overlap receipt")
    oids = need(repo, "sentinel_oids", f"{label}.companion", list)
    if len(oids) != 5 or len(set(oids)) != 5 or not all(isinstance(o, str) and len(o) == 40
                                                       and all(c in "0123456789abcdef" for c in o) for o in oids):
        raise AssertionError(f"SOAK1 assertion failed: {label} five sentinel OIDs")
    if need(repo, "unarchived_unique_bytes", label) != 0:
        raise AssertionError(f"SOAK1 assertion failed: {label} unarchived unique bytes")
    sessions = need(receipt, "sessions", label, list)
    if len(sessions) != 5 or len({need(s, "session", label) for s in sessions}) != 5:
        raise AssertionError(f"SOAK1 assertion failed: {label} distinct sessions")
    if {need(s, "role", label) for s in sessions} != roles or {need(s, "repo", label) for s in sessions} != {"companion"}:
        raise AssertionError(f"SOAK1 assertion failed: {label} role/repo coverage")
    for session in sessions:
        need(session, "checkout_id", label)
        need(session, "manifest", label, dict)
        need(session, "sentinel_oid", label)
        if need(session, "departed_at", label) < need(session, "arrived_at", label):
            raise AssertionError(f"SOAK1 assertion failed: {label} session interval")
    barrier = max(need(s, "barrier_at", label) for s in sessions)
    if max(need(s, "arrived_at", label) for s in sessions) > barrier or min(need(s, "departed_at", label) for s in sessions) < barrier:
        raise AssertionError(f"SOAK1 assertion failed: {label} sessions did not overlap at barrier")
    lease = need(receipt, "lease", label, dict)
    checks = need(lease, "checks", label, list)
    if (need(lease, "production_override", label) is not False or need(lease, "lease_duration_s", label) != 60
            or len(checks) != 2 or need(checks[0], "state", label) != "live"
            or need(checks[1], "state", label) != "expired"):
        raise AssertionError(f"SOAK1 assertion failed: {label} lease expiry receipt")
    census = need(receipt, "census", label, dict)
    if need(census, "baseline", label, dict) != {"total": 1, "live": 1, "keep": 0, "orphaned_unlanded": 0}:
        raise AssertionError(f"SOAK1 assertion failed: {label} frozen baseline")
if need(control, "verdict", "control") != "PASS" or need(control, "primary", "control") != "PASS":
    raise AssertionError("SOAK1 assertion failed: control verdict")
cc, pc = need(control, "census", "control"), need(plant, "census", "plant")
if (need(cc, "total", "control") != 1 or need(cc, "live", "control") != 1 or need(cc, "keep", "control") != 0
        or need(cc, "orphaned_unlanded", "control") != 0 or need(cc, "growth", "control") != 0
        or need(cc, "within_cohort_ceiling", "control") is not True):
    raise AssertionError("SOAK1 assertion failed: control baseline/cohort ceiling")
if need(plant, "verdict", "plant") != "ORPHANED_UNLANDED" or need(plant, "primary", "plant") != "ORPHANED_UNLANDED":
    raise AssertionError("SOAK1 assertion failed: plant primary ORPHANED_UNLANDED")
instance = need(plant, "orphaned_instance", "plant")
if not isinstance(instance, str) or not instance.startswith(need(plant, "namespace", "plant") + "-"):
    raise AssertionError("SOAK1 assertion failed: plant orphaned_instance name")
if (need(pc, "total", "plant") != need(cc, "total", "control") + 1
        or need(pc, "orphaned_unlanded", "plant") != need(cc, "orphaned_unlanded", "control") + 1
        or need(pc, "growth", "plant") != need(cc, "growth", "control") + 1):
    raise AssertionError("SOAK1 assertion failed: correlated +1 total/orphan/growth deltas")
if need(pc, "live", "plant") != need(cc, "live", "control") or need(pc, "keep", "plant") != need(cc, "keep", "control"):
    raise AssertionError("SOAK1 assertion failed: live/keep changed")
if need(pc, "within_cohort_ceiling", "plant") is not False:
    raise AssertionError("SOAK1 assertion failed: plant cohort ceiling")
if control["reachable_sentinel_oids"] != plant["reachable_sentinel_oids"]:
    raise AssertionError("SOAK1 assertion failed: reachability changed")
print("SOAK1 qualification receipts ok")
PY

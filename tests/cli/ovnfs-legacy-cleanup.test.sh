#!/bin/sh
# OVNFS-CRUFT1 (ompkit-4ssfue.8) control and planted-negative acceptance.
# Fixture-only: never removes a real checkout and never runs a live drain.
set -eu
ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
. "$ROOT/scripts/kitlib-tmp.sh"
kitlib_tmp work legacy-cleanup || exit 1
mode=${1:-control}
mode=${mode#--}
# shellcheck disable=SC2154
python3 -B - "$ROOT" "$work" "$mode" <<'PY'
import json
import os
import sys
from pathlib import Path

root = Path(sys.argv[1])
work = Path(sys.argv[2])
sys.path.insert(0, str(root / "scripts"))
import kitlib_run
mode = sys.argv[3]
script = root / "scripts" / "ovnfs-legacy-cleanup.py"
assert script.exists(), script


def days_ago(hours=100):
    import datetime
    return (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")


def row(base, idx, name, state="idle", dirty=False, touched_hours=100, keep=False, corrupt=None, size=10):
    path = base / "checkouts" / name
    path.mkdir(parents=True, exist_ok=True)
    if size:
        (path / "f.txt").write_text("x" * size, encoding="utf-8")
    value = {
        "id": f"id-{idx}-{name}",
        "name": name,
        "path": str(path),
        "source": str(base / "source"),
        "state": state,
        "dirty": dirty,
        "touched": days_ago(touched_hours),
        "keep": keep,
    }
    if corrupt == "touched":
        value["touched"] = None
    elif corrupt == "path":
        value["path"] = "relative/path"
    return value


def invoke(args, expect=None):
    result = kitlib_run.run([sys.executable, "-B", str(script), *args], deadline_s=60, max_output_bytes=4 * 1024 * 1024)
    stdout = result.stdout.decode("utf-8", "replace")
    stderr = result.stderr.decode("utf-8", "replace")
    rc = result.rc if result.rc is not None else -1
    if expect is not None and rc != expect:
        raise AssertionError(f"rc {rc} != {expect} for {args}\nstdout={stdout}\nstderr={stderr}")
    data = json.loads(stdout) if stdout.strip() else {}
    return rc, data, result


def inventory_file(base, rows, **extra):
    base.mkdir(parents=True, exist_ok=True)
    payload = {"rows": rows, "available_bytes": 100000, "floor_bytes": 10000, "reserve_bytes": 10000}
    payload.update(extra)
    inv = base / "inventory.json"
    inv.write_text(json.dumps(payload), encoding="utf-8")
    return inv


def fresh(name):
    base = work / name
    base.mkdir(parents=True, exist_ok=True)
    return base


if mode == "control":
    base = fresh("control")
    rows = []
    for i in range(51):
        rows.append(row(base, i, f"clean-{i}", dirty=False))
    for i in range(50):
        rows.append(row(base, 100 + i, f"dirty-{i}", dirty=True))
    rows.append(row(base, 200, "live-row", state="live"))
    rows.append(row(base, 201, "keep-row", state="keep"))
    rows.append(row(base, 202, "unknown-row", state="unknown"))
    rows.append(row(base, 203, "corrupt-row", corrupt="touched"))
    inv = inventory_file(base, rows, keep=["keep-*"])
    archive = base / "archive"
    receipts = base / "receipts"
    rc, first, _ = invoke(["--apply", "--source", str(base / "source"), "--inventory", str(inv), "--archive-root", str(archive), "--receipt-dir", str(receipts), "--batch-size", "100"], expect=0)
    assert first["before_census"]["total"] == 105, first
    assert len(first["reaped"]) == 100, len(first["reaped"])
    assert len(first["pending"]) == 1, first["pending"]
    pending_id = first["pending"][0]
    pending_row = next(r for r in rows if r["id"] == pending_id)
    assert pending_row["name"] == "dirty-49", pending_row
    assert first["after_census"]["total"] == 5, first["after_census"]
    assert first["after_census"]["live"] == 1 and first["after_census"]["keep"] == 1 and first["after_census"]["unknown"] == 1 and first["after_census"]["corrupt"] == 1, first["after_census"]
    records = first["records"]
    assert any(rec["disposition"] == "reaped-clean" for rec in records.values()), records
    assert any(rec["disposition"] == "reaped-dirty" for rec in records.values()), records
    for row_id in first["reaped"]:
        record = records[row_id]
        assert record["disposition"] in ("reaped-clean", "reaped-dirty"), record
        assert record["disposition"].startswith("reaped"), record
        assert Path(record["proof_path"]).exists(), record["proof_path"]
        assert not Path(record["path"]).exists(), record["path"]
    assert Path(pending_row["path"]).exists()
    index_path = receipts / "index.json"
    assert index_path.exists()

    rc, second, _ = invoke(["--resume", str(index_path)], expect=0)
    assert sorted(second["reaped"]) == sorted(r["id"] for r in rows[:101]), len(second["reaped"])
    assert second["pending"] == [], second["pending"]
    assert second["after_census"]["total"] == 4, second["after_census"]
    for held in ("live-row", "keep-row", "unknown-row", "corrupt-row"):
        held_row = next(r for r in rows if r["name"] == held)
        assert Path(held_row["path"]).exists(), held

    rc, restored, _ = invoke(["--restore", str(index_path)], expect=0)
    assert len(restored["restored"]) == 101, len(restored["restored"])
    for row_value in rows[:101]:
        path = Path(row_value["path"])
        assert path.exists(), path
        assert (path / "f.txt").exists(), path

    # Floor and reserve boundaries: headroom = (available - floor - reserve) // 2.
    base = fresh("capacity")
    one = [row(base, 0, "one", size=100)]
    inv = inventory_file(base, one)
    exact = 1000 + 1000 + 2 * 100
    rc, admitted, _ = invoke(["--apply", "--inventory", str(inv), "--archive-root", str(base / "a1"), "--receipt-dir", str(base / "r1"), "--available-bytes", str(exact), "--floor-bytes", "1000", "--reserve-bytes", "1000"], expect=0)
    assert admitted["after_census"]["total"] == 0, admitted
    Path(one[0]["path"]).mkdir(parents=True, exist_ok=True)
    (Path(one[0]["path"]) / "f.txt").write_text("x" * 100, encoding="utf-8")
    rc, refused, _ = invoke(["--apply", "--inventory", str(inv), "--archive-root", str(base / "a2"), "--receipt-dir", str(base / "r2"), "--available-bytes", str(exact - 1), "--floor-bytes", "1000", "--reserve-bytes", "1000"], expect=4)
    assert refused["code"] == "CAPACITY_REFUSED", refused
    assert Path(one[0]["path"]).exists(), "capacity refusal must not remove"
    rc, floor_refused, _ = invoke(["--apply", "--inventory", str(inv), "--archive-root", str(base / "a3"), "--receipt-dir", str(base / "r3"), "--available-bytes", "1000", "--floor-bytes", "1000", "--reserve-bytes", "0"], expect=4)
    assert floor_refused["code"] == "CAPACITY_REFUSED", floor_refused
    print("legacy-cleanup control ok")
    sys.exit(0)

if mode == "plants":
    # Plant 1: skip preserve -> custody check must fail before removal.
    base = fresh("plant-preserve")
    rows = [row(base, 0, "skip-preserve")]
    inv = inventory_file(base, rows)
    rc, data, _ = invoke(["--apply", "--inventory", str(inv), "--archive-root", str(base / "archive"), "--receipt-dir", str(base / "receipts"), "--plant-skip-preserve"], expect=5)
    assert data["code"] == "CUSTODY_MISSING", data
    assert Path(rows[0]["path"]).exists(), "custody failure must not remove"

    # Plant 2: admit a live owner -> live set changes and fails owner invariant.
    base = fresh("plant-live")
    rows = [row(base, 0, "live-owner", state="live")]
    inv = inventory_file(base, rows)
    rc, data, _ = invoke(["--apply", "--inventory", str(inv), "--archive-root", str(base / "archive"), "--receipt-dir", str(base / "receipts"), "--plant-admit-live"], expect=3)
    assert data["code"] == "OWNER_LIVE_CHANGED", data
    assert data["after_census"]["live"] == 0 and data["before_census"]["live"] == 1, data

    # Plant 3: dispatch a 101st row in one batch -> batch limit failure, 101st stays pending.
    base = fresh("plant-batch")
    rows = [row(base, i, f"batch-{i}", dirty=(i % 2 == 0)) for i in range(101)]
    inv = inventory_file(base, rows)
    rc, data, _ = invoke(["--apply", "--inventory", str(inv), "--archive-root", str(base / "archive"), "--receipt-dir", str(base / "receipts"), "--batch-size", "101", "--plant-dispatch-101"], expect=6)
    assert data["code"] == "BATCH_LIMIT_EXCEEDED", data
    assert len(data["reaped"]) == 100, len(data["reaped"])
    assert len(data["pending"]) == 1, data["pending"]
    pending_id = data["pending"][0]
    pending_row = next(r for r in rows if r["id"] == pending_id)
    assert Path(pending_row["path"]).exists(), "101st row must not be removed"
    rc, bad_batch, _ = invoke(["--apply", "--inventory", str(inv), "--archive-root", str(base / "archive2"), "--receipt-dir", str(base / "receipts2"), "--batch-size", "101"], expect=2)
    assert bad_batch["code"] == "BATCH_SIZE_INVALID", bad_batch

    # Plant 4: bypass headroom independently -> capacity refusal normally, headroom failure when bypassed.
    base = fresh("plant-headroom")
    rows = [row(base, 0, "headroom-row", size=100)]
    inv = inventory_file(base, rows)
    args = ["--apply", "--inventory", str(inv), "--available-bytes", "2100", "--floor-bytes", "1000", "--reserve-bytes", "1000"]
    rc, refused, _ = invoke([*args, "--archive-root", str(base / "archive1"), "--receipt-dir", str(base / "receipts1")], expect=4)
    assert refused["code"] == "CAPACITY_REFUSED", refused
    assert Path(rows[0]["path"]).exists(), "capacity refusal must not remove"
    rc, bypassed, _ = invoke([*args, "--archive-root", str(base / "archive2"), "--receipt-dir", str(base / "receipts2"), "--plant-bypass-headroom"], expect=4)
    assert bypassed["code"] == "CAPACITY_HEADROOM_EXCEEDED", bypassed
    print("legacy-cleanup plants ok")
    sys.exit(0)

raise SystemExit(f"unknown mode {mode}")
PY

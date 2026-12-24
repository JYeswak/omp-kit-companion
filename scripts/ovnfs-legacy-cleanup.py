#!/usr/bin/env python3
"""OVNFS-CRUFT1 legacy checkout drain: custody-first batches, capacity admission,
per-ID proof receipts, resumable index and exact before/after census.

Read-only unless --apply; never touches live-checkout custody during fixture runs.
"""
import argparse
import fnmatch
import hashlib
import json
import os
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path

import kitlib_run

SCHEMA_VERSION = 1
MAX_BATCH = 100
IDLE_FLOOR_MS = 72 * 3_600_000
CEILING_BYTES = 100 * 1024 ** 3

EXIT_OK = 0
EXIT_USAGE = 2
EXIT_OWNER = 3
EXIT_CAPACITY = 4
EXIT_CUSTODY = 5
EXIT_BATCH = 6


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_time(value):
    if not isinstance(value, str) or not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000
    except ValueError:
        return None


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + f".{os.getpid()}.tmp")
    temp.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    os.replace(temp, path)


def tree_bytes(root):
    total = 0
    root = Path(root)
    if not root.exists():
        return 0
    if root.is_file():
        return root.stat().st_size
    for dirpath, _dirnames, filenames in os.walk(root):
        for name in filenames:
            try:
                total += os.lstat(os.path.join(dirpath, name)).st_size
            except OSError:
                pass
    return total


def copy_payload(source, destination):
    source = Path(source)
    destination = Path(destination)
    destination.mkdir(parents=True, exist_ok=True)
    if source.is_dir():
        shutil.copytree(source, destination / source.name, symlinks=True, dirs_exist_ok=True)
    elif source.is_file():
        shutil.copy2(source, destination / source.name)


def restore_payload(payload, target):
    payload = Path(payload)
    target = Path(target)
    if not payload.exists() or target.exists():
        return False
    children = list(payload.iterdir())
    if len(children) == 1 and children[0].is_dir():
        shutil.copytree(children[0], target, symlinks=True)
    elif len(children) == 1 and children[0].is_file():
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(children[0], target)
    else:
        shutil.copytree(payload, target, symlinks=True)
    return True


def valid_row(row):
    if not isinstance(row, dict):
        return False
    row_id = row.get("id")
    name = row.get("name")
    path = row.get("path")
    if not isinstance(row_id, str) or not row_id or any(c in row_id for c in "/\\ "):
        return False
    if not isinstance(name, str) or not name:
        return False
    if not isinstance(path, str) or not path.startswith("/"):
        return False
    if not Path(path).exists():
        return False
    if parse_time(row.get("touched")) is None:
        return False
    return row.get("state", "idle") in ("idle", "live", "keep", "unknown")


def census(rows):
    counts = {"total": len(rows), "live": 0, "keep": 0, "unknown": 0, "idle": 0, "corrupt": 0, "dirty": 0, "clean": 0}
    for row in rows:
        if not valid_row(row):
            counts["corrupt"] += 1
            continue
        state = row.get("state", "idle")
        counts[state] += 1
        if row.get("dirty") is True:
            counts["dirty"] += 1
        else:
            counts["clean"] += 1
    return counts


def row_sets(rows):
    sets = {"live": set(), "keep": set(), "unknown": set(), "corrupt": set()}
    for row in rows:
        if not isinstance(row, dict):
            continue
        row_id = row.get("id")
        if not isinstance(row_id, str):
            continue
        if not valid_row(row):
            sets["corrupt"].add(row_id)
        elif row.get("state") in sets:
            sets[row["state"]].add(row_id)
    return sets


def load_inventory(args):
    if args.inventory:
        return read_json(args.inventory)
    completed = kitlib_run.run(["ovnfs", "ls", "--json"], deadline_s=60, max_output_bytes=16 * 1024 * 1024)
    if completed.rc != 0 or completed.timed_out or completed.killed or completed.truncated:
        raise RuntimeError("inventory unavailable")
    return json.loads(completed.stdout.decode("utf-8"))


def capacity_for(args, inventory):
    available = args.available_bytes if args.available_bytes is not None else inventory.get("available_bytes")
    floor = args.floor_bytes if args.floor_bytes is not None else inventory.get("floor_bytes", 0)
    reserve = args.reserve_bytes if args.reserve_bytes is not None else inventory.get("reserve_bytes", 0)
    if not isinstance(available, int) or available < 0 or not isinstance(floor, int) or floor < 0 or not isinstance(reserve, int) or reserve < 0:
        return None
    usable = available - max(floor, 0) - max(reserve, 0)
    headroom = min(max(0, usable // 2), CEILING_BYTES)
    return {"available_bytes": available, "floor_bytes": floor, "reserve_bytes": reserve, "headroom_bytes": headroom}


def build_index(args, inventory, rows, cap):
    return {
        "schema_version": SCHEMA_VERSION,
        "kind": "ovnfs-legacy-cleanup",
        "created_at": now_iso(),
        "source": args.source,
        "archive_root": args.archive_root,
        "receipt_dir": args.receipt_dir,
        "batch_size": args.batch_size,
        "apply": bool(args.apply),
        "capacity": cap,
        "before_census": census(rows),
        "after_census": None,
        "rows": rows,
        "batches": [],
        "completed": [],
        "pending": [],
        "records": {},
        "failure": None,
        "stopped": "none",
        "options": {
            "plant_skip_preserve": bool(args.plant_skip_preserve),
            "plant_admit_live": bool(args.plant_admit_live),
            "plant_dispatch_101": bool(args.plant_dispatch_101),
            "plant_bypass_headroom": bool(args.plant_bypass_headroom),
        },
    }


def eligible_ids(index):
    keep_patterns = index.get("keep_patterns", [])
    admit_live = bool(index.get("options", {}).get("plant_admit_live"))
    ids = []
    for row in index["rows"]:
        if not valid_row(row):
            continue
        state = row.get("state", "idle")
        if state in ("keep", "unknown"):
            continue
        if state == "live" and not admit_live:
            continue
        if state not in ("idle", "live"):
            continue
        if row.get("keep") is True or any(fnmatch.fnmatch(row["name"], pat) for pat in keep_patterns):
            continue
        touched = parse_time(row.get("touched"))
        if touched is None or int(datetime.now(timezone.utc).timestamp() * 1000 - touched) < IDLE_FLOOR_MS:
            continue
        if str(row["id"]) in index["completed"]:
            continue
        ids.append(row["id"])
    return ids


def write_record(index, row_id, disposition, reason, archive_dir=None, proof_path=None, receipt_path=None, **extra):
    record = {"id": row_id, "disposition": disposition, "reason": reason}
    if archive_dir is not None:
        record["archive_dir"] = str(archive_dir)
    if proof_path is not None:
        record["proof_path"] = str(proof_path)
    if receipt_path is not None:
        record["receipt_path"] = str(receipt_path)
    record.update(extra)
    index["records"][row_id] = record


def preserve_row(index, row, archive_root, receipt_dir):
    row_id = row["id"]
    archive_dir = Path(archive_root) / row_id
    payload = archive_dir / "payload"
    manifest_path = archive_dir / "manifest.json"
    files = []
    source = Path(row["path"])
    if source.is_dir():
        for dirpath, _dirnames, filenames in os.walk(source):
            for name in sorted(filenames):
                full = Path(dirpath) / name
                rel = str(full.relative_to(source))
                try:
                    digest = hashlib.sha256(full.read_bytes()).hexdigest()
                    size = full.stat().st_size
                except OSError:
                    digest, size = None, 0
                files.append({"path": rel, "size": size, "sha256": digest})
    copy_payload(source, payload)
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "kind": "ovnfs-legacy-preservation",
        "id": row_id,
        "name": row["name"],
        "path": row["path"],
        "source": row.get("source"),
        "dirty": bool(row.get("dirty")),
        "bytes": tree_bytes(source),
        "files": files,
        "created_at": now_iso(),
    }
    write_json(manifest_path, manifest)
    receipt_path = Path(receipt_dir) / "instances" / f"{row_id}.json"
    write_json(receipt_path, {"schema_version": SCHEMA_VERSION, "id": row_id, "proof_path": str(manifest_path), "archive_dir": str(archive_dir), "disposition": "preserved", "created_at": now_iso()})
    return archive_dir, manifest_path, receipt_path


def restore_command(index_path):
    index = read_json(index_path)
    restored = []
    for row_id, record in sorted(index.get("records", {}).items()):
        if not str(record.get("disposition", "")).startswith("reaped"):
            continue
        payload = Path(record.get("archive_dir", "")) / "payload"
        if restore_payload(payload, record.get("path", "")):
            record["disposition"] = "restored"
            restored.append(record.get("path"))
    write_json(index_path, index)
    print(json.dumps({"ok": True, "restored": restored, "index": str(index_path)}, sort_keys=True))
    return EXIT_OK


def run(args):
    if args.restore:
        return restore_command(args.restore)
    if args.resume:
        index_path = Path(args.resume)
        if not index_path.exists():
            print(json.dumps({"ok": False, "code": "RESUME_INDEX_MISSING", "message": f"missing resume index {index_path}"}, sort_keys=True))
            return EXIT_USAGE
        index = read_json(index_path)
        args.archive_root = args.archive_root or index.get("archive_root")
        args.receipt_dir = args.receipt_dir or index.get("receipt_dir")
        args.source = args.source or index.get("source")
        args.apply = bool(args.apply or index.get("apply"))
        if not args.archive_root or not args.receipt_dir:
            print(json.dumps({"ok": False, "code": "RESUME_ARGUMENTS_MISSING", "message": "resume needs archive_root and receipt_dir"}, sort_keys=True))
            return EXIT_USAGE
    else:
        if not args.archive_root or not args.receipt_dir:
            print(json.dumps({"ok": False, "code": "ARGUMENTS_MISSING", "message": "--archive-root and --receipt-dir are required"}, sort_keys=True))
            return EXIT_USAGE
        try:
            inventory = load_inventory(args)
        except Exception as error:
            print(json.dumps({"ok": False, "code": "INVENTORY_UNAVAILABLE", "message": str(error)}, sort_keys=True))
            return EXIT_USAGE
        rows = inventory.get("rows", inventory.get("checkouts", []))
        if not isinstance(rows, list):
            print(json.dumps({"ok": False, "code": "INVENTORY_INVALID", "message": "inventory rows must be a list"}, sort_keys=True))
            return EXIT_USAGE
        cap = capacity_for(args, inventory if isinstance(inventory, dict) else {})
        if cap is None:
            print(json.dumps({"ok": False, "code": "CAPACITY_UNKNOWN", "message": "capacity measurement is unknown"}, sort_keys=True))
            return EXIT_CAPACITY
        index = build_index(args, inventory if isinstance(inventory, dict) else {}, rows, cap)
        keep_list = inventory.get("keep") if isinstance(inventory, dict) else []
        index["keep_patterns"] = keep_list if isinstance(keep_list, list) else []
        index_path = Path(args.receipt_dir) / "index.json"
        write_json(index_path, index)

    batch_size = index["batch_size"]
    plant_dispatch = bool(index["options"].get("plant_dispatch_101"))
    if not isinstance(batch_size, int) or batch_size < 1 or (batch_size > MAX_BATCH and not (plant_dispatch and batch_size == 101)):
        failure = {"code": "BATCH_SIZE_INVALID", "message": f"batch-size must be 1..{MAX_BATCH}"}
        index["failure"] = failure
        write_json(index_path, index)
        print(json.dumps({"ok": False, **failure, "index": str(index_path)}, sort_keys=True))
        return EXIT_USAGE

    before_sets_snapshot = row_sets(index["rows"])
    eligible = eligible_ids(index)
    index["pending"] = eligible
    capacity = index["capacity"]
    headroom = capacity["headroom_bytes"]
    batch_limit = batch_size
    batch = eligible[:batch_limit]
    if plant_dispatch and len(batch) > MAX_BATCH:
        batch = batch[:MAX_BATCH + 1]
    needed = sum(tree_bytes(row["path"]) for row in index["rows"] if row.get("id") in set(batch))
    bypass = bool(index["options"].get("plant_bypass_headroom"))
    failure = None
    exit_code = EXIT_OK
    if needed > headroom and not bypass:
        failure = {"code": "CAPACITY_REFUSED", "message": f"batch needs {needed} bytes, headroom is {headroom}"}
        index["failure"] = failure
        index["stopped"] = "capacity"
        write_json(index_path, index)
        print(json.dumps({"ok": False, **failure, "index": str(index_path), "before_census": index["before_census"]}, sort_keys=True))
        return EXIT_CAPACITY

    processed = []
    archived_bytes = 0
    rows_by_id = {row.get("id"): row for row in index["rows"] if isinstance(row, dict)}
    for position, row_id in enumerate(batch):
        if plant_dispatch and position >= MAX_BATCH:
            failure = {"code": "BATCH_LIMIT_EXCEEDED", "message": f"dispatch attempted row {position + 1} in one batch"}
            index["failure"] = failure
            index["stopped"] = "batch-limit"
            exit_code = EXIT_BATCH
            break
        row = rows_by_id.get(row_id)
        if row is None:
            continue
        archive_dir = Path(args.archive_root) / row_id
        manifest_path = archive_dir / "manifest.json"
        receipt_path = Path(args.receipt_dir) / "instances" / f"{row_id}.json"
        if not index["options"].get("plant_skip_preserve"):
            archive_dir, manifest_path, receipt_path = preserve_row(index, row, args.archive_root, args.receipt_dir)
        if not manifest_path.exists():
            failure = {"code": "CUSTODY_MISSING", "message": f"custody manifest missing before removal: {manifest_path}"}
            write_record(index, row_id, "custody-missing", failure["code"], archive_dir, manifest_path, receipt_path, path=row["path"])
            index["failure"] = failure
            index["stopped"] = "custody"
            exit_code = EXIT_CUSTODY
            break
        archived_bytes += tree_bytes(row["path"])
        disposition = "reaped-dirty" if row.get("dirty") is True else "reaped-clean"
        if args.apply:
            path = Path(row["path"])
            if path.is_dir():
                shutil.rmtree(path)
            elif path.exists():
                path.unlink()
        else:
            disposition = "planned-dirty" if row.get("dirty") is True else "planned-clean"
        write_record(index, row_id, disposition, "eligible-idle", archive_dir, manifest_path, receipt_path, path=row["path"], bytes=tree_bytes(archive_dir) if archive_dir.exists() else 0)
        write_json(receipt_path, {"schema_version": SCHEMA_VERSION, "id": row_id, "proof_path": str(manifest_path), "archive_dir": str(archive_dir), "disposition": disposition, "created_at": now_iso()})
        if row_id not in index["completed"]:
            index["completed"].append(row_id)
        processed.append(row_id)
        index["rows"] = [candidate for candidate in index["rows"] if candidate.get("id") != row_id]

    index["batches"].append({"batch": len(index["batches"]) + 1, "dispatched": len(batch), "processed": processed, "bytes": archived_bytes})
    index["after_census"] = census(index["rows"])
    remaining_ids = [row.get("id") for row in index["rows"] if isinstance(row, dict)]
    index["pending"] = [row_id for row_id in eligible_ids(index) if row_id in remaining_ids]
    if not failure and index["pending"]:
        index["stopped"] = "batch"

    if failure is None:
        # Owner/live/keep/unknown invariants: only rows that were never live/keep/unknown may disappear,
        # except the planted live admission which must be caught here.
        after_sets_calc = row_sets(index["rows"])
        for state, code in (("live", "OWNER_LIVE_CHANGED"), ("keep", "KEEP_CHANGED"), ("unknown", "UNKNOWN_CHANGED")):
            if before_sets_snapshot[state] != after_sets_calc[state]:
                failure = {"code": code, "message": f"{state} rows changed during drain"}
                exit_code = EXIT_OWNER
                break
        if failure is None and archived_bytes > headroom and bypass:
            failure = {"code": "CAPACITY_HEADROOM_EXCEEDED", "message": f"archived {archived_bytes} bytes over headroom {headroom}"}
            exit_code = EXIT_CAPACITY
        if failure is not None:
            index["failure"] = failure
            index["stopped"] = "invariant"
    if failure is None and plant_dispatch and len(batch) > MAX_BATCH:
        failure = {"code": "BATCH_LIMIT_EXCEEDED", "message": "batch exceeded 100 rows"}
        exit_code = EXIT_BATCH
        index["failure"] = failure

    write_json(index_path, index)
    print(json.dumps({
        "ok": exit_code == EXIT_OK,
        "exit_code": exit_code,
        "code": failure["code"] if failure else "OK",
        "failure": failure,
        "index": str(index_path),
        "before_census": index["before_census"],
        "after_census": index["after_census"],
        "reaped": index["completed"],
        "pending": index["pending"],
        "batches": index["batches"],
        "records": index["records"],
    }, sort_keys=True))
    return exit_code


def main(argv):
    parser = argparse.ArgumentParser(description="custody-first legacy checkout drain (OVNFS-CRUFT1)")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--source")
    parser.add_argument("--archive-root")
    parser.add_argument("--receipt-dir")
    parser.add_argument("--inventory")
    parser.add_argument("--batch-size", type=int, default=MAX_BATCH)
    parser.add_argument("--resume")
    parser.add_argument("--restore")
    parser.add_argument("--available-bytes", type=int)
    parser.add_argument("--floor-bytes", type=int)
    parser.add_argument("--reserve-bytes", type=int)
    parser.add_argument("--plant-skip-preserve", action="store_true")
    parser.add_argument("--plant-admit-live", action="store_true")
    parser.add_argument("--plant-dispatch-101", action="store_true")
    parser.add_argument("--plant-bypass-headroom", action="store_true")
    args = parser.parse_args(argv)
    return run(args)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

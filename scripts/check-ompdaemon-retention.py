#!/usr/bin/env python3
"""OMPRUNRETENTION1: declared ceiling, owner row and dry-run reaper receipt for
~/.omp/run/daemon/services delivery-* and teal-* records.

The declaration lives in config/ompdaemon-retention.json (schema
ompdaemon-retention.v1): one row per owned services directory carrying its
retention class, record globs, byte/age ceiling and owner row. The OMP runtime
owns the directory; this is the kit-side contract check and reaper.

Receipt: every run prints one `ompdaemon-retention: receipt` line naming
`kept=<n> reaped=<n>` plus byte totals and the ceiling that produced them.
Dry-run (the default) never deletes: an over-age or over-byte record planned
for reap is reported as `FAIL <path>: above retention ceiling and not reaped`
and exits 1. `--reap` deletes exactly the planned records under the declared
root and exits 1 naming any record that could not be removed. Missing owner
row or ceiling refuses with the declaration path. Exit 0 clean, 1 findings,
2 usage error.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import stat
import sys
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_CONFIG = REPO_ROOT / "config" / "ompdaemon-retention.json"
SCHEMA = "ompdaemon-retention.v1"


def matches(name: str, patterns: list[str]) -> bool:
    for pattern in patterns:
        if pattern.endswith("*"):
            if name.startswith(pattern[:-1]):
                return True
        elif name == pattern:
            return True
    return False


def load_rows(config_path: Path):
    try:
        raw = config_path.read_text(encoding="utf-8")
    except OSError as exc:
        print(f"FAIL {config_path}: unreadable declaration: {exc}")
        return None
    try:
        data = json.loads(raw)
    except (ValueError, TypeError) as exc:
        print(f"FAIL {config_path}: invalid declaration JSON: {exc}")
        return None
    if not isinstance(data, dict) or data.get("schema") != SCHEMA:
        print(f"FAIL {config_path}: declaration schema must be {SCHEMA}")
        return None
    rows = data.get("rows")
    if not isinstance(rows, list) or not rows:
        print(f"FAIL {config_path}: declaration has no retention rows")
        return None
    return rows


def row_problem(config_path: Path, row) -> str | None:
    if not isinstance(row, dict):
        return "retention row is not an object"
    rid = row.get("id") or row.get("path") or "<unnamed>"
    owner_row = row.get("owner_row")
    if not isinstance(owner_row, dict):
        return f"owner row absent for {rid}"
    for key in ("surface", "owner", "contract"):
        value = owner_row.get(key)
        if not isinstance(value, str) or not value.strip():
            return f"owner row absent ({key}) for {rid}"
    path_value = row.get("path")
    if not isinstance(path_value, str) or not path_value.strip():
        return f"missing path for {rid}"
    patterns = row.get("record_globs")
    if not isinstance(patterns, list) or not patterns or not all(isinstance(item, str) and item for item in patterns):
        return f"missing record_globs for {rid}"
    max_bytes = row.get("max_bytes")
    if isinstance(max_bytes, bool) or not isinstance(max_bytes, int) or max_bytes < 1:
        return f"invalid max_bytes ceiling for {rid}"
    max_age_days = row.get("max_age_days")
    if isinstance(max_age_days, bool) or not isinstance(max_age_days, (int, float)) or max_age_days <= 0:
        return f"invalid max_age_days ceiling for {rid}"
    return None


def record_stats(path: Path) -> tuple[int, float]:
    try:
        st = os.lstat(path)
    except OSError:
        return 0, 0.0
    newest = float(st.st_mtime)
    if stat.S_ISDIR(st.st_mode) and not stat.S_ISLNK(st.st_mode):
        total = 0
        for dirpath, dirnames, filenames in os.walk(path, followlinks=False):
            for name in filenames:
                child = os.path.join(dirpath, name)
                try:
                    cst = os.lstat(child)
                except OSError:
                    continue
                if stat.S_ISREG(cst.st_mode):
                    total += cst.st_size
                if cst.st_mtime > newest:
                    newest = float(cst.st_mtime)
            for name in list(dirnames):
                child = os.path.join(dirpath, name)
                if os.path.islink(child):
                    try:
                        cst = os.lstat(child)
                    except OSError:
                        continue
                    if cst.st_mtime > newest:
                        newest = float(cst.st_mtime)
        return total, newest
    return (st.st_size if stat.S_ISREG(st.st_mode) else 0), newest


def delete_record(root: Path, path: Path) -> str | None:
    root_real = os.path.realpath(root)
    parent_real = os.path.realpath(path.parent)
    if parent_real != root_real and not parent_real.startswith(root_real + os.sep):
        return f"refused path outside services root: {path}"
    try:
        if os.path.islink(path) or os.path.isfile(path):
            os.unlink(path)
        elif os.path.isdir(path):
            shutil.rmtree(path)
        elif os.path.exists(path):
            os.unlink(path)
    except OSError as exc:
        return str(exc)
    return None


def scan(root: Path, patterns: list[str]):
    records = []
    uncovered = []
    for child in sorted(root.iterdir(), key=lambda item: item.name):
        if matches(child.name, patterns):
            uncovered.append(child)
            continue
        if child.is_symlink() or not child.is_dir():
            continue
        for entry in sorted(child.iterdir(), key=lambda item: item.name):
            if matches(entry.name, patterns):
                records.append(entry)
    return records, uncovered


def run_row(row, args) -> int:
    root = Path(os.path.expanduser(args.root if args.root is not None else row["path"]))
    if not root.exists() or not root.is_dir():
        print(f"FAIL {root}: services directory missing or not a directory")
        return 1
    patterns = row["record_globs"]
    records, uncovered = scan(root, patterns)
    max_age_days = float(row["max_age_days"])
    max_bytes = int(row["max_bytes"])
    now = args.now if args.now is not None else time.time()
    infos = []
    for path in records:
        size, newest = record_stats(path)
        infos.append({"path": path, "bytes": size, "newest": newest, "age_s": max(0.0, now - newest)})
    infos.sort(key=lambda info: (info["newest"], str(info["path"])))
    max_age_s = max_age_days * 86400.0
    planned = []
    planned_ids = set()
    for info in infos:
        if info["age_s"] > max_age_s:
            planned.append((info, "age"))
            planned_ids.add(id(info))
    kept_bytes = sum(info["bytes"] for info in infos if id(info) not in planned_ids)
    for info in infos:
        if kept_bytes <= max_bytes:
            break
        if id(info) in planned_ids:
            continue
        planned.append((info, "bytes"))
        planned_ids.add(id(info))
        kept_bytes -= info["bytes"]
    total_bytes = sum(info["bytes"] for info in infos)
    reaped_bytes = sum(info["bytes"] for info, _reason in planned)
    owner = row["owner_row"]["owner"]
    mode = "reap" if args.reap else "dry-run"
    print(
        f"ompdaemon-retention: receipt mode={mode} root={root} records={len(infos)} "
        f"kept={len(infos) - len(planned)} reaped={len(planned)} bytes={total_bytes} "
        f"kept_bytes={kept_bytes} reaped_bytes={reaped_bytes} "
        f"max_age_days={row['max_age_days']} max_bytes={max_bytes} owner={owner}"
    )
    rc = 0
    for path in uncovered:
        print(f"FAIL {path}: delivery/teal record outside services/<shard>/<record> layout is not covered by the reaper")
        rc = 1
    if args.reap:
        for info, _reason in planned:
            problem = delete_record(root, info["path"])
            if problem is not None:
                print(f"FAIL {info['path']}: reap failed: {problem}")
                rc = 1
            elif info["path"].exists() or info["path"].is_symlink():
                print(f"FAIL {info['path']}: reap left record behind")
                rc = 1
        return rc
    for info, reason in planned:
        age_days = info["age_s"] / 86400.0
        print(
            f"FAIL {info['path']}: above retention ceiling and not reaped "
            f"({reason}; age_days={age_days:.1f} max_age_days={row['max_age_days']} "
            f"bytes={info['bytes']} max_bytes={max_bytes})"
        )
        rc = 1
    return rc


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="OMPRUNRETENTION1 daemon services retention check and dry-run reaper")
    parser.add_argument("--config", default=str(DEFAULT_CONFIG), help="retention declaration JSON")
    parser.add_argument("--root", default=None, help="override the declared services directory")
    parser.add_argument("--now", type=float, default=None, help="override the current epoch seconds")
    parser.add_argument("--reap", action="store_true", help="delete the planned records instead of dry-run reporting")
    args = parser.parse_args(argv)
    config_path = Path(args.config)
    rows = load_rows(config_path)
    if rows is None:
        return 1
    rc = 0
    for row in rows:
        problem = row_problem(config_path, row)
        if problem is not None:
            print(f"FAIL {config_path}: {problem}")
            rc = 1
            continue
        if run_row(row, args):
            rc = 1
    return rc


if __name__ == "__main__":
    sys.exit(main())

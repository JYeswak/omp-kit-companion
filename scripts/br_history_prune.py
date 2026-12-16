#!/usr/bin/env python3
"""BRHIST1: bound `.beads/.br_history` with the tool's own prune, scheduled.

Walks the canonical `.beads/.br_history` directories under the scan roots,
deduplicates them by the directory's real identity (device + inode) so a
checkout or symlinked `.beads` that resolves to its canonical repo is counted
once, and runs `br history prune --keep <keep> --max-bytes <budget>` in each.
The newest five pairs stay restorable; older pairs are removed by `br` itself.

The `--max-bytes` bound is always passed and is the point of the job: without
it a directory can grow past any byte ceiling while `--keep 5` is satisfied.
The test `planted_budget_ignored` exists so dropping the bound fails.

Usage:
  python3 scripts/br_history_prune.py --json
  python3 scripts/br_history_prune.py --root /path/to/repos --keep 5 --max-bytes 134217728 --json

Exit codes: 0 every scanned directory is at or under the budget; 1 at least
one directory is still over budget after the prune; 2 the scan could not run.
"""
import argparse
import json
import os
import pathlib
import sys
import time

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

import pysafe  # noqa: E402

DEFAULT_KEEP = 5
DEFAULT_MAX_BYTES = 128 * 1024 * 1024
DEFAULT_ROOTS = ("~/Developer", "~/checkouts")
BR = "br"
PRUNE_TIMEOUT_S = 60


def history_dir_bytes(directory):
    """(bytes on disk, number of complete pairs) for one history directory."""
    total = 0
    pairs = 0
    try:
        names = os.listdir(directory)
    except OSError:
        return 0, 0
    for name in names:
        if not name.startswith("issues."):
            continue
        try:
            total += os.path.getsize(os.path.join(directory, name))
        except OSError:
            continue
    for name in names:
        if name.startswith("issues.") and name.endswith(".jsonl"):
            pairs += 1
    return total, pairs


def canonical_history_dirs(roots):
    """History directories under roots, deduplicated by (st_dev, st_ino)."""
    seen = {}
    directories = []
    for root in roots:
        root_path = pathlib.Path(os.path.expanduser(root))
        try:
            candidates = list(root_path.glob("*/.beads/.br_history"))
        except OSError:
            continue
        for candidate in candidates:
            try:
                real = os.path.realpath(candidate)
                stat = os.stat(real)
            except OSError:
                continue
            key = (stat.st_dev, stat.st_ino)
            if key in seen:
                continue
            seen[key] = real
            directories.append(real)
    return sorted(directories)


def unprotected(directory):
    """True only when every history meta record is readable and not protected.

    Pinned br 0.7.6 `history prune` deletes by count and age without checking
    `protected`, so a directory carrying a protected salvage pair (or a record
    we cannot read) is never passed to the explicit prune. Unknown stays in use.
    """
    try:
        names = os.listdir(directory)
    except OSError:
        return False
    for name in names:
        if not (name.startswith("issues.") and name.endswith(".jsonl")):
            continue
        meta = pathlib.Path(directory, name + ".meta.json")
        try:
            record = json.loads(meta.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return False  # no readable record: unverifiable stays in use
        if not isinstance(record, dict) or record.get("protected") is not False:
            return False
    return True


def prune_dir(directory, keep, max_bytes, br_bin=BR, timeout_s=PRUNE_TIMEOUT_S):
    """Run the tool's own prune in one history dir's repo root; report the delta."""
    repo_root = pathlib.Path(directory).parent.parent
    before_bytes, before_pairs = history_dir_bytes(directory)
    if not unprotected(directory):
        return {"repo": str(repo_root), "history_dir": str(directory), "rc": 0,
                "detail": "SKIPPED_PROTECTED_OR_UNVERIFIABLE", "pairs_before": before_pairs,
                "pairs_after": before_pairs, "removed_pairs": 0, "bytes_before": before_bytes,
                "bytes_after": before_bytes, "removed_bytes": 0,
                "within_budget": before_bytes <= max_bytes}
    argv = [br_bin, "history", "prune", "--keep", str(keep), "--max-bytes", str(max_bytes), "--json"]
    try:
        done = pysafe.run_bounded(argv, timeout_s, cwd=str(repo_root), cap_bytes=65536, merge_stderr=True)
        rc = done.returncode if done.outcome == pysafe.OK and done.returncode is not None else 127
        detail = done.stdout.decode("utf-8", errors="replace").strip()[:400]
    except OSError as exc:
        rc = 127
        detail = str(exc)[:400]
    if rc not in (0, 1):
        # Only br's own success/refusal are read; anything else (127, a signal)
        # is reported untouched and never treated as a completed prune.
        detail = f"unexpected exit {rc}: {detail}"
    after_bytes, after_pairs = history_dir_bytes(directory)
    return {
        "repo": str(repo_root),
        "history_dir": str(directory),
        "rc": rc,
        "detail": detail,
        "pairs_before": before_pairs,
        "pairs_after": after_pairs,
        "removed_pairs": max(0, before_pairs - after_pairs),
        "bytes_before": before_bytes,
        "bytes_after": after_bytes,
        "removed_bytes": max(0, before_bytes - after_bytes),
        "within_budget": after_bytes <= max_bytes,
    }


def run(roots, keep, max_bytes, br_bin=BR, timeout_s=PRUNE_TIMEOUT_S, prune=True):
    started = time.time()
    directories = canonical_history_dirs(roots)
    entries = []
    for directory in directories:
        if prune:
            entries.append(prune_dir(directory, keep, max_bytes, br_bin, timeout_s))
        else:
            size, pairs = history_dir_bytes(directory)
            entries.append({"repo": str(pathlib.Path(directory).parent.parent),
                            "history_dir": directory, "rc": 0, "detail": "scan-only",
                            "pairs_before": pairs, "pairs_after": pairs, "removed_pairs": 0,
                            "bytes_before": size, "bytes_after": size, "removed_bytes": 0,
                            "within_budget": size <= max_bytes})
    over = [entry for entry in entries if not entry["within_budget"]]
    return {
        "job": "br-history-prune",
        "keep": keep,
        "max_bytes": max_bytes,
        "scanned_directories": len(directories),
        "pruned_directories": sum(1 for entry in entries if entry["removed_pairs"] > 0),
        "removed_pairs": sum(entry["removed_pairs"] for entry in entries),
        "removed_bytes": sum(entry["removed_bytes"] for entry in entries),
        "over_budget": len(over),
        "entries": entries,
        "elapsed_s": round(time.time() - started, 3),
    }


def main(argv):
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--root", action="append", default=None)
    parser.add_argument("--keep", type=int, default=DEFAULT_KEEP)
    parser.add_argument("--max-bytes", type=int, default=DEFAULT_MAX_BYTES)
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--scan-only", action="store_true")
    args = parser.parse_args(argv)
    roots = args.root or list(DEFAULT_ROOTS)
    report = run(roots, args.keep, args.max_bytes, prune=not args.scan_only)
    if args.json:
        sys.stdout.write(json.dumps(report) + "\n")
    else:
        sys.stdout.write(
            f"br-history-prune: scanned {report['scanned_directories']} directories, "
            f"removed {report['removed_pairs']} pairs ({report['removed_bytes']} bytes), "
            f"over budget {report['over_budget']}\n")
    return 1 if report["over_budget"] else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

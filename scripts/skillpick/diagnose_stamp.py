#!/usr/bin/env python3
"""Diagnose the stale-stamp divergence: is the fingerprint stable across processes and time?

  diagnose_stamp.py --index DIR [--home DIR]...

Prints the manifest stamp, the live stamp computed now, the file count on each side, and
recomputes twice a few seconds apart. A mismatch names which side moved.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import corpus_live_sha, read_json, skill_files  # noqa: E402


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--index", required=True)
    ap.add_argument("--home", action="append", default=None)
    ap.add_argument("--wait", type=float, default=5.0)
    args = ap.parse_args(argv)
    homes = tuple(args.home or ())
    stamp = read_json(os.path.join(args.index, "manifest.json"))["corpus_live_sha256"]
    files = skill_files(homes)
    first = corpus_live_sha(homes)
    time.sleep(args.wait)
    second = corpus_live_sha(homes)
    report = {
        "homes": homes,
        "manifest_stamp": stamp,
        "live_first": first,
        "live_second": second,
        "file_count": len(files),
        "stable_across_time": first == second,
        "matches": stamp == first,
    }
    print(json.dumps(report, indent=2, sort_keys=True))
    return 0 if stamp == first else 1


if __name__ == "__main__":
    sys.exit(main())
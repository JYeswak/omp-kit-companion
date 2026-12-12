#!/usr/bin/env python3
"""Shard, time and cover-check the hosted long tier.

The long tier itself lives in `.github/release-test-tiers.json` (LONGTIER1
owns that file; this tool only reads it). Three read-only modes:

  shard    print the short test files (everything discovered under the roots
           that is not in `.long`) assigned to shard K of N, greedily balanced
           by measured milliseconds so every fast shard finishes together.
           Files the manifest never measured get the threshold weight, so a
           brand-new file still runs somewhere on day one.
  fast-cover
           prove the fast matrix runs every short file exactly once: fail
           when the --shards count differs from ci.yml's fast-tests matrix,
           on any short file no shard runs, or on any duplicate.
  timings  aggregate every JUnit XML under --junit-dir to per-file
           {ms, rc} and write --out (the long-lane timing artifact a file
           graduates back on).
  check    require every `.long` entry that is a TypeScript test under
           tests/cli or tests/fleet-guard and still exists on disk to appear
           in the JUnit files (shell/python lanes and other roots have no
           JUnit and are reported, not gated; missing-on-disk entries are
           skipped so a deletion race never reds the lane).
"""

from __future__ import annotations
import argparse
import json
import math
import os
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
REPO = Path(__file__).resolve().parent.parent


def fast_tests_matrix_shards(ci_path: Path) -> list[int] | None:
    """Read the fast-tests job's `shard: [...]` list out of ci.yml, or None."""
    try:
        lines = ci_path.read_text().splitlines()
    except OSError:
        return None
    start = next((i for i, line in enumerate(lines) if line == "  fast-tests:"), None)
    if start is None:
        return None
    end = next((i for i in range(start + 1, len(lines)) if re.match(r"^  \S", lines[i])),
               len(lines))
    match = re.search(r"shard:\s*\[([^\]]*)\]", "\n".join(lines[start:end]))
    if not match:
        return None
    try:
        return [int(part) for part in match.group(1).split(",") if part.strip()]
    except ValueError:
        return None

sys.path.insert(0, os.path.join(os.path.dirname(os.path.realpath(__file__)), "..", "scripts"))
from pysafe import run_bounded  # repo-idiomatic bounded spawn

DEFAULT_TIERS = REPO / ".github" / "release-test-tiers.json"

# bun test discovery, same convention as scripts/ci-shard-coverage.py.
TEST_SUFFIXES = tuple(f"{sep}{kind}.{ext}" for sep in (".", "_") for kind in ("test", "spec")
                      for ext in ("ts", "tsx", "js", "jsx"))

# Lanes whose tests report JUnit the check can see.
JUNIT_ROOTS = ("tests/cli/", "tests/fleet-guard/")


def load_tiers(path: Path) -> dict:
    return json.loads(path.read_text())


def discover(root: Path, roots: list[str]) -> list[str]:
    result = run_bounded(["git", "ls-files", "-z", "--", *roots], cwd=root, timeout=60)
    if result.outcome != "OK":
        raise RuntimeError(f"git ls-files failed: {result.outcome}")
    if result.returncode != 0:
        raise RuntimeError("git ls-files exited non-zero")
    return [path for path in result.text("stdout").split("\0")
            if path.endswith(TEST_SUFFIXES)]


def partition(weights: dict[str, int], shards: int) -> list[list[str]]:
    loads = [0] * shards
    assignment: list[list[str]] = [[] for _ in range(shards)]
    for path in sorted(weights, key=lambda p: (-weights[p], p)):
        lightest = min(range(shards), key=lambda i: (loads[i], i))
        assignment[lightest].append(path)
        loads[lightest] += weights[path]
    return assignment


def short_weights(tiers_path: Path, roots: list[str]) -> dict[str, int]:
    tiers = load_tiers(tiers_path)
    long = set(tiers["long"])
    measured = tiers.get("measured_ms", {})
    default_weight = int(tiers.get("threshold_ms", 10000))
    return {path: int(measured.get(path, default_weight))
            for path in discover(REPO, roots) if path not in long}


def cmd_shard(tiers_path: Path, shard: int, shards: int, roots: list[str]) -> int:
    if not 1 <= shard <= shards:
        raise ValueError(f"shard {shard} outside 1..{shards}")
    assignment = partition(short_weights(tiers_path, roots), shards)
    for path in sorted(assignment[shard - 1]):
        print(path)
    return 0


def cmd_fast_cover(tiers_path: Path, shards: int, roots: list[str]) -> int:
    """Prove the fast matrix runs every short file exactly once on this tree."""
    matrix = fast_tests_matrix_shards(REPO / ".github" / "workflows" / "ci.yml")
    if matrix != list(range(1, shards + 1)):
        print(f"shard mismatch: ci.yml fast-tests matrix is {matrix}, fast-cover --shards is {shards}")
        return 1
    weights = short_weights(tiers_path, roots)
    assignment = partition(weights, shards)
    seen: dict[str, int] = {}
    for index, shard_files in enumerate(assignment, start=1):
        for path in shard_files:
            if path in seen:
                print(f"duplicate: {path} in shards {seen[path]} and {index}")
                return 1
            seen[path] = index
    missing = sorted(set(weights) - set(seen))
    if missing:
        print(f"missing from every shard ({len(missing)}):")
        for path in missing:
            print(f"  missing: {path}")
        return 1
    print(f"fast cover ok: {len(seen)} short files in {shards} shards, no miss, no duplicate")
    return 0


def parse_junit_files(junit_dir: Path) -> dict[str, dict[str, int]]:
    files: dict[str, dict[str, int]] = {}

    def normalize(raw: str | None) -> str | None:
        if not raw:
            return None
        name = raw.strip().removeprefix("./")
        candidate = Path(name)
        if candidate.is_absolute():
            try:
                return str(candidate.relative_to(REPO))
            except ValueError:
                return candidate.name
        return name or None

    def elapsed_ms(raw: str | None) -> float | None:
        if not raw:
            return None
        try:
            ms = float(raw) * 1000
        except ValueError:
            return None
        return ms if math.isfinite(ms) and ms >= 0 else None

    def case_failed(case: ET.Element) -> bool:
        return case.find("failure") is not None or case.find("error") is not None

    def record(name: str | None, ms: int, failed: bool) -> None:
        if not name:
            return
        entry = files.setdefault(name, {"ms": 0, "rc": 0})
        entry["ms"] += ms
        if failed:
            entry["rc"] = 1

    for xml_path in sorted(junit_dir.rglob("*.xml")):
        try:
            root = ET.parse(xml_path).getroot()
        except ET.ParseError:
            continue
        suites = root.findall("testsuite") if root.tag == "testsuites" else [root]
        for suite in suites:
            if suite.tag != "testsuite":
                continue
            label = normalize(suite.get("file") or suite.get("name"))
            suite_ms = elapsed_ms(suite.get("time"))
            suite_failed = (suite.get("failures", "0") not in ("0", "")
                            or suite.get("errors", "0") not in ("0", ""))
            cases = suite.findall("testcase")
            if not cases:
                record(label, int(suite_ms or 0), suite_failed)
                continue
            # Bun reports a file's elapsed time separately from its overlapping cases.
            if (suite_ms is not None and label and label.endswith(TEST_SUFFIXES)
                    and all((normalize(case.get("file")) or label) == label for case in cases)):
                record(label, round(suite_ms), suite_failed or any(case_failed(case) for case in cases))
                continue
            for case in cases:
                record(normalize(case.get("file")) or label, int(elapsed_ms(case.get("time")) or 0),
                       suite_failed or case_failed(case))
    return files


def cmd_timings(tiers_path: Path, junit_dir: Path, out: Path) -> int:
    tiers = load_tiers(tiers_path)
    files = parse_junit_files(junit_dir)
    payload = {
        "version": 1,
        "tiers_commit": tiers["source"]["commit"],
        "files": {path: files[path] for path in sorted(files)},
    }
    out.write_text(json.dumps(payload, indent=2) + "\n")
    failed = sum(1 for entry in files.values() if entry["rc"] != 0)
    print(f"wrote {out}: {len(files)} files, {failed} failed")
    return 0


def in_scope(path: str) -> bool:
    return (path.startswith(JUNIT_ROOTS)
            and path.endswith((".test.ts", ".test.tsx", ".test.js", ".spec.ts"))
            and (REPO / path).is_file())


def cmd_check(tiers_path: Path, junit_dir: Path) -> int:
    tiers = load_tiers(tiers_path)
    seen = set(parse_junit_files(junit_dir))
    missing = sorted(path for path in tiers["long"] if in_scope(path) and path not in seen)
    skipped = sorted(path for path in tiers["long"] if not (REPO / path).is_file())
    outside = sorted(path for path in tiers["long"]
                     if (REPO / path).is_file() and not in_scope(path))
    for path in skipped:
        print(f"  skip (not on disk): {path}")
    for path in outside:
        print(f"  out of scope (no JUnit lane): {path}")
    if missing:
        print("long entries with no JUnit evidence:")
        for path in missing:
            print(f"  missing: {path}")
        return 1
    print(f"long-tier coverage ok: {len(tiers['long']) - len(skipped) - len(outside)} ran, "
          f"{len(skipped)} skipped, {len(outside)} out of scope")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    tier_parent = argparse.ArgumentParser(add_help=False)
    tier_parent.add_argument("--tiers", type=Path, default=DEFAULT_TIERS)
    sub = parser.add_subparsers(dest="mode", required=True)
    shard_cmd = sub.add_parser("shard", parents=[tier_parent])
    shard_cmd.add_argument("--shard", type=int, required=True)
    shard_cmd.add_argument("--shards", type=int, required=True)
    shard_cmd.add_argument("--roots", nargs="+", default=["tests/cli", "tests/fleet-guard"])
    cover_cmd = sub.add_parser("fast-cover", parents=[tier_parent])
    cover_cmd.add_argument("--shards", type=int, required=True)
    cover_cmd.add_argument("--roots", nargs="+", default=["tests/cli", "tests/fleet-guard"])
    timings_cmd = sub.add_parser("timings", parents=[tier_parent])
    timings_cmd.add_argument("--junit-dir", type=Path, required=True)
    timings_cmd.add_argument("--out", type=Path, required=True)
    check_cmd = sub.add_parser("check", parents=[tier_parent])
    check_cmd.add_argument("--junit-dir", type=Path, required=True)
    args = parser.parse_args(argv)
    if args.mode == "shard":
        return cmd_shard(args.tiers, args.shard, args.shards, args.roots)
    if args.mode == "fast-cover":
        return cmd_fast_cover(args.tiers, args.shards, args.roots)
    if args.mode == "timings":
        return cmd_timings(args.tiers, args.junit_dir, args.out)
    return cmd_check(args.tiers, args.junit_dir)


if __name__ == "__main__":
    sys.exit(main())

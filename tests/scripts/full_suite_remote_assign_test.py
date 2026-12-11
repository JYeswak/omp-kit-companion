"""SHARDHINTSCOPE1: only selected file timings may affect a remote allocation."""
from __future__ import annotations

import importlib.util
import os
import sys
from collections import Counter
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SCRIPTS = REPO / "scripts"
sys.path.insert(0, str(SCRIPTS))
PROGRAM = os.environ.get("REMOTE_ASSIGN_PROGRAM", str(SCRIPTS / "full-suite-remote.py"))
spec = importlib.util.spec_from_file_location("full_suite_remote", PROGRAM)
if spec is None or spec.loader is None:
    raise ImportError(f"Cannot load the allocator from {PROGRAM}")
remote = importlib.util.module_from_spec(spec)
spec.loader.exec_module(remote)


def check_coverage(assignment: dict[str, list[str]], files: list[str]) -> None:
    if Counter(path for shard in assignment.values() for path in shard) != Counter(files):
        raise AssertionError("each selected file must be assigned exactly once")


def main() -> int:
    widths = {lane: 3 for lane in "abcd"}
    hints = {f"selected-{index:03}.test.ts": 5.0 for index in range(113)}
    files = [*hints, "cold.test.ts"]
    clean = remote.assign(files, widths, hints)
    contaminated = remote.assign(files, widths, {**hints, "not-selected.test.ts": 900.0})
    check_coverage(clean, files)
    check_coverage(contaminated, files)
    if contaminated != clean:
        raise AssertionError(
            "SHARDHINTSCOPE1 irrelevant-hint invariance: "
            f"{[len(paths) for paths in clean.values()]} != {[len(paths) for paths in contaminated.values()]}"
        )

    selected_heavy = remote.assign(files, widths, {**hints, files[0]: 900.0})
    check_coverage(selected_heavy, files)
    if selected_heavy.get("a") != ["cold.test.ts"] or selected_heavy.get("b") != [files[0]]:
        raise AssertionError("selected outliers must still affect placement")

    cold_files = ["y.test.ts", "x.test.ts", "z.test.ts"]
    if remote.assign(cold_files, {"a": 1, "b": 2}, {}) != {
        "a": ["x.test.ts"], "b": ["y.test.ts", "z.test.ts"],
    }:
        raise AssertionError("all-cold files must keep deterministic ordering and respect worker width")
    print("SHARDHINTSCOPE1 selected_scope,selected_weight,all_cold,exact_coverage")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""SHARDHINTSCOPE1: only selected file timings may affect a remote allocation."""
from __future__ import annotations

import importlib.util
import json
import os
import sys
from collections import Counter
from pathlib import Path
from time import perf_counter_ns
from unittest.mock import patch

REPO = Path(__file__).resolve().parents[2]
SCRIPTS = REPO / "scripts"
sys.path.insert(0, str(SCRIPTS))
PROGRAM = os.environ.get("REMOTE_ASSIGN_PROGRAM", str(SCRIPTS / "full-suite-remote.py"))


def load_remote(program: str):
    spec = importlib.util.spec_from_file_location("full_suite_remote", program)
    if spec is None or spec.loader is None:
        raise ImportError(f"Cannot load the allocator from {program}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


remote = load_remote(PROGRAM)


def check_coverage(assignment: dict[str, list[str]], files: list[str]) -> None:
    if Counter(path for shard in assignment.values() for path in shard) != Counter(files):
        raise AssertionError("each selected file must be assigned exactly once")


def check_timing_history() -> None:
    with remote.owned_tmp("selected-hint-history") as scratch:
        cache = Path(scratch)
        primary = cache / "timings" / "remote-linux.json"
        primary.parent.mkdir()
        primary.write_text(json.dumps({"files": {"a": 500, "not-selected": 999999}}))
        for mtime, name, values in (
            (3, "newest.json", {"a": 99000, "b": 250}),
            (2, "older.json", {"b": 88000, "c": 125}),
            (1, "oldest.json", {"other": 77000}),
        ):
            record = cache / name
            record.write_text(json.dumps({"evidence": {"files": [
                {"path": path, "elapsed_ms": value} for path, value in values.items()
            ]}}))
            os.utime(record, (mtime, mtime))

        selected = ["a", "b", "c"]
        with patch.object(remote, "read_text", wraps=remote.read_text) as reads:
            assert remote.timing_hints(cache, selected) == {"a": 0.5, "b": 0.25, "c": 0.125}
            assert [call.args[0].name for call in reads.call_args_list] == [
                "remote-linux.json", "newest.json", "older.json"
            ]
        warm = ["a"]
        widths = {lane: 3 for lane in "abcd"}
        with patch.object(remote, "read_text", wraps=remote.read_text) as reads:
            started = perf_counter_ns()
            timing = remote.timing_hints(cache, warm)
            elapsed = perf_counter_ns() - started
            assert timing == {"a": 0.5}
            assert [call.args[0].name for call in reads.call_args_list] == ["remote-linux.json"]
        if parent_path := os.environ.get("REMOTE_HINT_PARENT"):
            parent = load_remote(parent_path)
            with patch.object(parent, "read_text", wraps=parent.read_text) as old_reads:
                started = perf_counter_ns()
                old = parent.timing_hints(cache)
                old_elapsed = perf_counter_ns() - started
            assert [call.args[0].name for call in old_reads.call_args_list] == [
                "remote-linux.json", "newest.json", "older.json", "oldest.json"
            ]
            encode = lambda assignment: json.dumps(assignment, sort_keys=True).encode()
            assert encode(remote.assign(warm, widths, timing)) == encode(parent.assign(warm, widths, old))
            print(f"SHARDHINTIO1_PARENT warm_reads={old_reads.call_count}->{reads.call_count} "
                  f"wall_ns={old_elapsed}->{elapsed} same_plan=1")
        assert remote.timing_hints(cache, ["cold"]) == {}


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
    check_timing_history()
    print("SHARDHINTSCOPE1 selected_scope,selected_weight,all_cold,exact_coverage")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""SHARDHINTSCOPE1: only selected file timings may affect a remote allocation."""
from __future__ import annotations

import importlib.util
import json
import os
import sys
from collections import Counter
from inspect import signature
from pathlib import Path
from time import perf_counter_ns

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
        warm = ["a", *(f"warm-{index:03}.test.ts" for index in range(101))]
        known_ms = {path: 500 for path in warm}
        primary.write_text(json.dumps({"files": {**known_ms, "not-selected": 999999}}))
        malformed = cache / "malformed.json"
        malformed.write_text("{")
        os.utime(malformed, (4, 4))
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

        prefix = str(cache) + os.sep
        opens: list[str] | None = None

        def audit(event, args):
            if opens is not None and event == "open" and isinstance(args[0], str) and args[0].startswith(prefix):
                opens.append(args[0][len(prefix):])

        sys.addaudithook(audit)

        def observe(planner, selected):
            nonlocal opens
            hints_fn = planner.timing_hints
            args = (cache,) if len(signature(hints_fn).parameters) == 1 else (cache, selected)
            actual: list[str] = []
            started = perf_counter_ns()
            opens = actual
            try:
                hints = hints_fn(*args)
            finally:
                opens = None
            # The bounded reader can open one file twice; count every event, but judge file order separately.
            return hints, list(dict.fromkeys(actual)), len(actual), perf_counter_ns() - started

        table = "timings/remote-linux.json"
        full_history = [table, "malformed.json", "newest.json", "older.json", "oldest.json"]
        widths = {lane: 3 for lane in "abcd"}
        parent_path = os.environ.get("REMOTE_HINT_PARENT") or os.environ.get("REMOTE_HINT_PLANT")
        parent = load_remote(parent_path) if parent_path else None
        for selected in (warm[:1], warm):
            timing, reads, open_count, elapsed = observe(remote, selected)
            oracle = {path: known_ms[path] / 1000 for path in selected}
            assert timing == oracle and reads == [table], (timing, reads)
            assignment = remote.assign(selected, widths, timing)
            check_coverage(assignment, selected)
            if parent is not None:
                old, old_reads, old_count, old_elapsed = observe(parent, selected)
                assert old_reads == full_history, old_reads
                assert list(assignment.items()) == list(parent.assign(selected, widths, old).items())
                print(f"SHARDHINTIO1_PARENT warm_files={len(old_reads)}->{len(reads)} "
                      f"opens={old_count}->{open_count} wall_ns={old_elapsed}->{elapsed} "
                      f"same_plan=1 paths={len(selected)}")

        timing, reads, _, _ = observe(remote, ["a", "b", "c"])
        assert timing == {"a": 0.5, "b": 0.25, "c": 0.125} and reads == full_history[:-1], (timing, reads)
        timing, reads, _, _ = observe(remote, ["cold"])
        assert timing == {} and reads == full_history, (timing, reads)
        if parent is not None and "REMOTE_HINT_PLANT" in os.environ:
            raise AssertionError(f"SHARDHINTIO1_PARENT_HISTORICAL_OPEN {full_history[1]} same_plan=1")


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

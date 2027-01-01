#!/usr/bin/env python3
"""Typed MISS/FAIL/UNAVAILABLE verdict lookup for an exported autocut candidate.

Runs the candidate's judge identity and record validator, keeps corrupt,
unreadable or runtime-mismatched records out of genuine MISS, and prints one
token: PASS, FAIL, MISS or UNAVAILABLE (reason on stderr).
"""
from __future__ import annotations
import argparse
import importlib.util
import os
import stat
import sys
from pathlib import Path


def load_candidate_store(candidate_root: Path):
    scripts = candidate_root / "scripts"
    path = scripts / "full-suite-verdict-store.py"
    if not path.is_file():
        raise RuntimeError("candidate verdict store is missing")
    sys.path.insert(0, str(scripts))
    spec = importlib.util.spec_from_file_location("omp_kit_candidate_verdict_store", path)
    if spec is None or spec.loader is None:
        raise RuntimeError("candidate verdict store cannot be loaded")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def unavailable(detail: str) -> int:
    print("UNAVAILABLE")
    print(f"VERDICT_STORE_REASON: {detail}", file=sys.stderr)
    return 1


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--candidate-root", required=True)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--tree", required=True)
    parser.add_argument("--role", choices=("base", "main"), required=True)
    parser.add_argument("--judge-root", required=True)
    parser.add_argument("--suite-root", required=True)
    parser.add_argument("--cache-dir")
    args = parser.parse_args(argv)
    try:
        store = load_candidate_store(Path(args.candidate_root).resolve())
        judge_root = Path(args.judge_root).expanduser().resolve()
        suite_root = Path(args.suite_root).expanduser().resolve()
        identity = argparse.Namespace(checks=None, runtime=None)
        checks, runtime = store.command_identity(identity, judge_root)
        tree, role, checks, runtime = store.normalized_identity(args.tree, args.role, checks, runtime)
        directory = store.cache_directory(Path(args.repo), args.cache_dir)
        if directory.exists():
            if not stat.S_ISDIR(directory.lstat().st_mode):
                raise OSError("verdict store path is not a directory")
            names = [path.name for path in directory.iterdir()]
        else:
            names = []
    except Exception as error:
        return unavailable(str(error))
    key_name = store.record_key(tree, role, checks, runtime) + ".json"
    exact_path = directory / key_name
    if os.path.lexists(exact_path):
        entry, reason = store.validate_record(exact_path, judge_root=judge_root, tree=tree, role=role,
                                              checks=checks, runtime=runtime, suite_root=suite_root,
                                              exact_filename=True)
        if entry is None:
            return unavailable(reason)
        print("PASS" if entry["verdict"] == "PASS" else "FAIL")
        return 0 if entry["verdict"] == "PASS" else 1
    related = sorted(directory / name for name in names
                     if name.startswith(f"{tree}.{role}.") and name.endswith(".json"))
    if related:
        for path in related:
            entry, reason = store.validate_record(path, judge_root=judge_root, tree=tree, role=role,
                                                  suite_root=suite_root)
            if entry is not None:
                return unavailable("RUNTIME_MISMATCH or judge identity differs for a valid record")
            print(f"VERDICT_STORE_REASON: invalid related record {path.name}: {reason}", file=sys.stderr)
        return unavailable("related record present but not a readable exact verdict")
    print("MISS")
    return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

#!/usr/bin/env python3
"""One snapshot verdict-store prefilter for autocut (AUTOCUTENTRY1).

Reads the verdict store directory once for a bounded candidate list and prints
`<tree> MISS|PRESENT|UNAVAILABLE` per tree. PRESENT is only a negative
shortlist marker: the candidate-owned typed lookup still authorizes PASS/FAIL.
"""
from __future__ import annotations
import argparse
import importlib.util
import re
import stat
import sys
from pathlib import Path

SHA_TREE = re.compile(r"^(?:[0-9a-f]{40}|[0-9a-f]{64})$")


def load_store():
    path = Path(__file__).resolve().with_name("full-suite-verdict-store.py")
    sys.path.insert(0, str(path.parent))
    spec = importlib.util.spec_from_file_location("omp_kit_verdict_store_prefilter", path)
    if spec is None or spec.loader is None:
        raise RuntimeError("verdict store module is unavailable")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--role", choices=("base", "main"), required=True)
    parser.add_argument("--trees", nargs="+", required=True)
    parser.add_argument("--cache-dir")
    args = parser.parse_args(argv)
    if any(not SHA_TREE.fullmatch(tree) for tree in args.trees):
        print("VERDICT_STORE_ERROR: tree must be a full Git tree hash", file=sys.stderr)
        return 2
    try:
        store = load_store()
        directory = store.cache_directory(Path(args.repo), args.cache_dir)
        if directory.exists():
            if not stat.S_ISDIR(directory.lstat().st_mode):
                raise OSError("verdict store path is not a directory")
            names = [path.name for path in directory.iterdir()]
        else:
            names = []
    except Exception as error:
        print(f"VERDICT_STORE_ERROR: {error}", file=sys.stderr)
        return 1
    for tree in args.trees:
        prefix = f"{tree}.{args.role}."
        state = "PRESENT" if any(name.startswith(prefix) and name.endswith(".json") for name in names) else "MISS"
        print(f"{tree} {state}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

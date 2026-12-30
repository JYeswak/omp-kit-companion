#!/usr/bin/env python3
"""SUITEDECLARE1 (ompkit-h8m9y): prove a suite directory is declared and nothing is silently exempt.

`--print-suite PREFIX` prints the declared files under PREFIX (one per line), then checks:

1. every test file the tree holds under PREFIX is in the declared suite, so the focused gate and the
   release verdict can select it;
2. the bead's designated conveyor roots (tests/pipeline, tests/rules, tests/live, tests/extensions) are
   all decided the same way - declared, or exempted in scripts/gate-ci-only.tsv with a bead id and an
   unexpired date - so a new root cannot stay invisible; and
3. no file under PREFIX is exempted without a bead id and an unexpired date.

Exit 0 when all hold; 1 with the offending paths on stderr otherwise. Read-only.

FULL_SUITE_VERDICT_STORE names the store module under test (scripts/plant-parent.sh's parent copy).
"""
from __future__ import annotations

import argparse
from datetime import date
import importlib.util
import os
from pathlib import Path
import re
import sys

REPO = Path(__file__).resolve().parent.parent
MANIFEST = REPO / "scripts" / "gate-ci-only.tsv"
BEAD_ID = re.compile(r"[a-z][a-z0-9]*-[a-z0-9]+(?:\.[a-z0-9]+)*")
BUN_ROOTS = ("tests/cli", "tests/fleet-guard", "tests/pipeline", "tests/rules", "tests/live",
             "tests/extensions", "extensions", "src")
# The roots SUITEDECLARE1 (ompkit-h8m9y) decides explicitly; the parent omits the last three.
DESIGNATED_ROOTS = ("tests/pipeline", "tests/rules", "tests/live", "tests/extensions")
PY_SUITE_ROOTS = ("tests/cli", "tests/scripts", "tests/kit-gate")


def load_store():
    planted = os.environ.get("FULL_SUITE_VERDICT_STORE")
    path = Path(planted) if planted else REPO / "scripts" / "full-suite-verdict-store.py"
    spec = importlib.util.spec_from_file_location("full_suite_verdict_store_selftest", path)
    if spec is None or spec.loader is None:
        raise SystemExit(f"selftest: cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def suite_files(prefix: str) -> set[str]:
    """Every test file the declared-suite rules count under PREFIX."""
    root = REPO / prefix
    if not root.is_dir():
        return set()
    paths: set[str] = set()
    normalized = prefix.rstrip("/")
    if normalized in BUN_ROOTS:
        for path in root.rglob("*.test.ts"):
            rel = path.relative_to(REPO).as_posix()
            if path.is_file() and "var/agent-tmp/" not in rel:
                paths.add(rel)
    if normalized == "tests/cli":
        paths.update(path.relative_to(REPO).as_posix() for path in root.glob("*.test.sh") if path.is_file())
    if normalized in PY_SUITE_ROOTS:
        paths.update(path.relative_to(REPO).as_posix() for path in root.iterdir()
                     if path.is_file() and (path.name.endswith("_test.py") or path.name.endswith(".test.py")))
    return paths


def manifest_rows() -> list[list[str]]:
    if not MANIFEST.is_file():
        return []
    info = MANIFEST.lstat()
    if info.st_size > 1 << 20:
        raise SystemExit("selftest: scripts/gate-ci-only.tsv exceeds its 1 MiB bound")
    rows: list[list[str]] = []
    for line in MANIFEST.read_text(encoding="utf-8").splitlines()[1:]:
        if line:
            rows.append(line.split("\t"))
    return rows


def row_problem(cells: list[str], today: date, require_date: bool) -> str | None:
    path = cells[0] if cells else "<empty>"
    if len(cells) != 5 or not cells[0] or not cells[4]:
        return f"malformed exemption row: {path}"
    kind, bead, expires = cells[1], cells[2], cells[3]
    if not bead or not BEAD_ID.fullmatch(bead):
        return f"exempt without a bead id: {path}"
    if require_date:
        if expires in ("", "-"):
            return f"exempt without an unexpired date: {path}"
        try:
            if date.fromisoformat(expires) < today:
                return f"exempt with an expired date ({expires}): {path}"
        except ValueError:
            return f"exempt with an unreadable date ({expires!r}): {path}"
        return None
    if kind == "ci-only":
        if expires != "-":
            return f"ci-only exemption must expire '-': {path}"
        return None
    if kind != "hermeticity":
        return f"exemption kind is not ci-only or hermeticity: {path}"
    if expires in ("", "-"):
        return f"exempt without an expiry: {path}"
    try:
        if date.fromisoformat(expires) < today:
            return f"exempt with an expired date ({expires}): {path}"
    except ValueError:
        return f"exempt with an unreadable date ({expires!r}): {path}"
    return None


def main() -> int:
    ap = argparse.ArgumentParser(description="Prove a suite prefix is declared and its exemptions are bounded")
    ap.add_argument("--print-suite", metavar="PREFIX", required=True)
    args = ap.parse_args()
    prefix = args.print_suite.rstrip("/")

    store = load_store()
    declared = store.declared_suite_files(REPO, role="main")
    today = date.today()
    problems: list[str] = []

    declared_under = sorted(path for path in declared if path.startswith(prefix + "/"))
    for path in declared_under:
        print(path)

    if not declared_under:
        problems.append(f"no declared files under {prefix}")

    exempt_paths: set[str] = set()
    designated_prefixes = tuple(root + "/" for root in DESIGNATED_ROOTS)
    for cells in manifest_rows():
        path = cells[0] if cells else ""
        under_prefix = path.startswith(prefix + "/")
        under_designated = path.startswith(designated_prefixes)
        if not (under_prefix or under_designated):
            continue
        # Box [a]: every exemption at a SUITEDECLARE1 root carries a bead id and an unexpired date;
        # permanent ci-only '-' rows remain valid only outside those roots.
        problem = row_problem(cells, today, require_date=under_designated)
        if problem:
            problems.append(problem)
        else:
            exempt_paths.add(path)

    for root in dict.fromkeys((prefix,) + DESIGNATED_ROOTS):
        on_disk = suite_files(root)
        missing = sorted(path for path in on_disk - declared if path not in exempt_paths)
        if missing:
            problems.append(f"not declared under {root}: {', '.join(missing)}")

    if problems:
        for problem in problems:
            print(f"selftest: {problem}", file=sys.stderr)
        return 1
    count = len(suite_files(prefix))
    print(f"selftest: {count} file(s) under {prefix} are declared; exemptions are bounded", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

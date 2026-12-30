#!/usr/bin/env python3
"""TESTPATH1: lint changed bead acceptance rows in the staged tree with scripts/box-lint.ts.

Reads the staged index (GIT_INDEX_FILE is honored), compares each changed acceptance row
with HEAD by id, and runs the same box-lint grammar the create/update guards run. A newly
introduced bare relative `bun test` path is refused naming the file and the `./` shape;
unchanged legacy boxes stay legacy through the HEAD baseline.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys
from typing import Optional

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
from kitlib_run import run  # noqa: E402

ROOT = Path(__file__).resolve().parent
GIT_TIMEOUT_S = 15
BOX_TIMEOUT_S = 20
MAX_OUTPUT = 16 * 1024 * 1024


def bounded(argv: list[str], *, stdin: Optional[bytes] = None, deadline_s: float = GIT_TIMEOUT_S):
    result = run(argv, deadline_s=deadline_s, grace_s=0.2, max_output_bytes=MAX_OUTPUT,
                 stdin=stdin, env=dict(os.environ))
    if result.timed_out or result.truncated:
        raise RuntimeError("command did not complete: " + " ".join(argv[:3]))
    return result


def staged_acceptance_paths(paths: list[str]) -> list[str]:
    selected = []
    for path in paths:
        name = Path(path).name.lower()
        if path.endswith((".json", ".jsonl")) or "bead" in name or "acceptance" in name:
            selected.append(path)
    return selected


def acceptance_rows(text: str) -> dict[str, str]:
    def rows_from(value) -> dict[str, str]:
        entries = value if isinstance(value, list) else [value]
        rows: dict[str, str] = {}
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            acceptance = entry.get("acceptance_criteria")
            if not isinstance(acceptance, str):
                acceptance = entry.get("acceptance")
            if not isinstance(acceptance, str):
                continue
            ident = entry.get("id") if isinstance(entry.get("id"), str) and entry.get("id") else "row"
            rows[ident] = acceptance
        return rows

    try:
        whole = json.loads(text)
    except ValueError:
        whole = None
    if whole is not None:
        return rows_from(whole)
    rows: dict[str, str] = {}
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            value = json.loads(line)
        except ValueError:
            continue
        rows.update(rows_from(value))
    return rows


def repository_root() -> str:
    argv = sys.argv[1:]
    if len(argv) == 2 and argv[0] == "--repo":
        return argv[1]
    top = bounded(["git", "rev-parse", "--show-toplevel"])
    if top.rc != 0:
        raise RuntimeError("cannot resolve repository root")
    return top.stdout.decode(errors="replace").strip()


def staged_acceptance() -> tuple[int, str]:
    os.chdir(repository_root())
    diff = bounded(["git", "--no-optional-locks", "diff", "--cached", "--name-only", "-z", "--diff-filter=ACMRT"])
    if diff.rc != 0:
        raise RuntimeError("cannot list staged paths (git diff exit " + str(diff.rc) + ")")
    changed = staged_acceptance_paths([os.fsdecode(raw) for raw in diff.stdout.split(b"\0") if raw])
    if not changed:
        return 0, ""
    items = []
    for path in changed:
        staged = bounded(["git", "--no-optional-locks", "show", ":" + path])
        if staged.rc != 0:
            continue
        head = bounded(["git", "--no-optional-locks", "show", "HEAD:" + path])
        current = acceptance_rows(staged.stdout.decode(errors="replace"))
        before = acceptance_rows(head.stdout.decode(errors="replace")) if head.rc == 0 else {}
        for ident, acceptance in current.items():
            baseline = before.get(ident)
            if baseline == acceptance:
                continue
            items.append({"id": path + ":" + ident, "acceptance": acceptance, "baseline": baseline})
    if not items:
        return 0, ""
    result = bounded(["bun", str(ROOT / "box-lint.ts")], stdin=json.dumps({"items": items}).encode(),
                     deadline_s=BOX_TIMEOUT_S)
    if result.rc != 0:
        raise RuntimeError("box-lint did not answer (exit " + str(result.rc) + ")")
    try:
        document = json.loads(result.stdout)
    except ValueError as error:
        raise RuntimeError("box-lint output unreadable: " + str(error))
    if not isinstance(document, dict) or document.get("schema") != "box-lint/v1" or not isinstance(document.get("items"), list):
        raise RuntimeError("box-lint answered off-contract")
    lines = []
    refused = 0
    for row in document["items"]:
        for finding in row.get("refused", []):
            refused += 1
            lines.append("staged-acceptance: REFUSED " + str(row.get("id")) + " " + str(finding.get("detail")) + "\n")
    if refused:
        return 1, "".join(lines)
    return 0, "staged-acceptance: PASS " + str(len(items)) + " changed bead acceptance row(s)\n"


def main() -> int:
    try:
        status, text = staged_acceptance()
    except (OSError, RuntimeError, ValueError) as error:
        sys.stderr.write("staged-acceptance: ERROR " + str(error) + "\n")
        return 2
    if text:
        sys.stdout.write(text)
    return status


if __name__ == "__main__":
    sys.exit(main())

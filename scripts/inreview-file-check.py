#!/usr/bin/env python3
"""BOXFILE1 sweep: report acceptance file tokens that do not exist at the submitted tree.

Read-only over one tracker (`br list --status in_review`) and one git tree (`--rev`,
default HEAD). Every in_review bead gets one row with verdict `ok` or
`BEAD_BOX_FILE_MISSING`. The per-token decision is scripts/box-lint.ts judgeItem;
this sweep only feeds it the bead rows and shapes the table, so the gate and the
sweep cannot disagree. A token whose parent directory exists stays admissible
(the bead intends to create that file); absent file AND absent parent directory is
the refusal. Exit 0 after printing the report; exit 3 when the tracker or tree is
unreadable.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bead_lint import BoxGrammarUnavailable, box_verdicts  # noqa: E402
from kitlib_run import run  # noqa: E402

LIST_TIMEOUT_S = 600.0
MAX_OUTPUT_BYTES = 64 * 1024 * 1024


def br_argv(repo: str, db: str, args: list[str]) -> list[str]:
    real = (os.environ.get("BR_UPDATE_REAL") or os.environ.get("BR_CREATE_REAL")
            or os.environ.get("BR_REAL") or "br")
    argv = [real]
    if db:
        argv.extend(["--db", db])
    argv.extend(args)
    return argv


def default_repo() -> str:
    explicit = os.environ.get("BR_INREVIEW_REPO")
    if explicit:
        return explicit
    cwd = os.getcwd()
    if (Path(cwd) / ".beads").is_dir():
        return cwd
    return os.environ.get("BR_UPDATE_PROJECT") or cwd


def list_in_review(repo: str, db: str) -> list[dict]:
    result = run(br_argv(repo, db, ["list", "--status", "in_review", "--json", "--limit", "0"]),
                 deadline_s=LIST_TIMEOUT_S, max_output_bytes=MAX_OUTPUT_BYTES, cwd=repo)
    if result.rc != 0 or result.timed_out or result.truncated:
        detail = result.stderr.decode("utf-8", "replace")[:300]
        raise RuntimeError(f"br list rc={result.rc} timed_out={result.timed_out} "
                           f"truncated={result.truncated}: {detail}")
    try:
        parsed = json.loads(result.stdout)
    except ValueError as exc:
        raise RuntimeError(f"br list returned unparsable JSON: {exc}") from exc
    rows = parsed.get("issues", parsed) if isinstance(parsed, dict) else parsed
    if not isinstance(rows, list):
        raise RuntimeError("br list returned no row list")
    return [row for row in rows
            if isinstance(row, dict) and row.get("id") and row.get("status") == "in_review"]


def audit(repo: str, rev: str, db: str) -> dict:
    beads = list_in_review(repo, db)
    items = [{
        "id": str(bead["id"]),
        "title": str(bead.get("title") or ""),
        "acceptance": str(bead.get("acceptance_criteria") or ""),
        "description": str(bead.get("description") or ""),
        "baseline": None,
        "repo": repo,
        "rev": rev,
    } for bead in beads]
    if items:
        verdicts = box_verdicts(items)
    else:
        probe = box_verdicts([{"id": "<tree-check>", "acceptance": "", "description": "",
                               "baseline": None, "repo": repo, "rev": rev}])[0]
        if probe.get("treeError"):
            raise RuntimeError(str(probe["treeError"]))
        verdicts = []
    rows = []
    for item, verdict in zip(items, verdicts):
        if verdict.get("treeError"):
            raise RuntimeError(str(verdict["treeError"]))
        missing = [str(path) for path in verdict.get("missingFiles") or []]
        if not missing:
            missing = [str(finding.get("line") or "")
                       for finding in list(verdict.get("refused") or []) + list(verdict.get("legacy") or [])
                       if finding.get("reason") == "box-file-missing" and finding.get("line")]
        rows.append({
            "id": item["id"],
            "title": item["title"],
            "status": "in_review",
            "verdict": "BEAD_BOX_FILE_MISSING" if missing else "ok",
            "missing_files": missing,
        })
    return {
        "schema": "inreview-file-check/v1",
        "repo": repo,
        "rev": rev,
        "total": len(rows),
        "missing": sum(1 for row in rows if row["verdict"] == "BEAD_BOX_FILE_MISSING"),
        "rows": rows,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Report in_review beads whose acceptance names absent files")
    parser.add_argument("--repo", default=None, help="git repository whose tree is checked")
    parser.add_argument("--rev", default="HEAD", help="submitted tree revision (default HEAD)")
    parser.add_argument("--db", default="", help="tracker database path")
    parser.add_argument("--json", action="store_true", help="machine-readable report")
    args = parser.parse_args()
    repo = os.path.realpath(args.repo or default_repo())
    db = args.db
    if not db:
        candidate = Path(repo) / ".beads" / "beads.db"
        if candidate.is_file():
            db = str(candidate)
    try:
        report = audit(repo, args.rev, db)
    except (OSError, RuntimeError, BoxGrammarUnavailable) as exc:
        print(f"inreview-file-check: {exc}", file=sys.stderr)
        return 3
    if args.json:
        print(json.dumps(report, sort_keys=True))
        return 0
    print(f"{'ID':<24} {'VERDICT':<24} FILES")
    for row in report["rows"]:
        print(f"{row['id']:<24} {row['verdict']:<24} {','.join(row['missing_files'])}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

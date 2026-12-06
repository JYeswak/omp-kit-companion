#!/usr/bin/env python3
"""Plan pillar check for .omp/mission.toml (PLANRECORD1, ompkit-q7e42).

Registered as `python3 scripts/mission-pillar-plan.py --pillar plan --json`. It runs
`omp-kit planning score --repo <this repo> --json` and maps the overall verdict to an
exit code so the plan pillar can neither read green on a plan nobody can read nor stay
green on a failing one:

  PASS     -> 0
  FAIL     -> 1
  UNKNOWN  -> 3   (also: omp-kit missing, timeout, unparseable output, NOT_APPLICABLE,
                   or a PASS verdict that omp-kit did not exit 0 with)
  usage    -> 2   (argparse)

The score is diagnostic only (src/planning-score.ts); this check measures whether the
plan record is present and scoreable, nothing more.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from pysafe import run_bounded  # noqa: E402  (own process group, stdin /dev/null, hard deadline)

PILLAR = "plan"
TIMEOUT_S = 120.0
CAP_BYTES = 8 * 1024 * 1024
EXIT = {"PASS": 0, "FAIL": 1, "UNKNOWN": 3}


def overall_status(stdout: str) -> str | None:
    """Status of the last `kind: overall` row of the JSONL that `planning score --json` prints."""
    status = None
    for line in stdout.splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            row = json.loads(line)
        except ValueError:
            continue
        data = row.get("data") if isinstance(row, dict) else None
        if isinstance(data, dict) and data.get("kind") == "overall" and isinstance(data.get("status"), str):
            status = data["status"]
    return status


def measure(repo: Path) -> tuple[int, str, str]:
    """Return (exit code, status, reason) for the plan pillar of `repo`."""
    try:
        result = run_bounded(["omp-kit", "planning", "score", "--repo", str(repo), "--json"],
                             timeout=TIMEOUT_S, cap_bytes=CAP_BYTES)
    except OSError as error:
        return EXIT["UNKNOWN"], "UNKNOWN", f"omp-kit could not start: {error}"
    if result.outcome != "OK":
        return EXIT["UNKNOWN"], "UNKNOWN", f"planning score {result.outcome} after {TIMEOUT_S:.0f}s"
    status = overall_status(result.text())
    if status is None:
        return EXIT["UNKNOWN"], "UNKNOWN", "planning score printed no overall verdict"
    if status not in EXIT:
        return EXIT["UNKNOWN"], "UNKNOWN", f"planning score verdict {status} is not a pass or a fail"
    if status == "PASS" and result.returncode != 0:
        return EXIT["UNKNOWN"], "UNKNOWN", f"planning score said PASS but exited {result.returncode}"
    return EXIT[status], status, ""


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Plan pillar check: planning score verdict as an exit code.")
    parser.add_argument("--pillar", required=True, choices=[PILLAR])
    parser.add_argument("--json", action="store_true", help="print the verdict as one JSON object")
    parser.add_argument("--repo", default=str(Path(__file__).resolve().parents[1]),
                        help="repository to score (default: the repository holding this script)")
    args = parser.parse_args(argv)
    code, status, reason = measure(Path(args.repo))
    if args.json:
        print(json.dumps({"pillar": args.pillar, "status": status, "exit_code": code,
                          **({"reason": reason} if reason else {})}))
    else:
        print(f"{args.pillar}: {status}" + (f" ({reason})" if reason else ""))
    return code


if __name__ == "__main__":
    sys.exit(main())

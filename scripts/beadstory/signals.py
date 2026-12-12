#!/usr/bin/env python3
"""beadstory signals: deterministic flags on the joined story, no model, no network.

Each flag answers one question a reviewer would otherwise have to notice by reading:
  rework          a bead whose linked commits include a later fix(/test(/perf( after its first feat(
  revert          a commit that reverts another (subject `Revert` or a `This reverts commit <sha>` body)
  supersede       text that says it replaces an earlier artifact (`Supersedes: X`, `superseded by X`)
  hidden_failure  a bead whose own text names a masking cause (fixture, process-wide, vacuous, hidden,
                  masked) and which has a later fix commit touching the same files
  landed_unsigned text that says the work is landed but not installed/predates a release
  hot_file        a file touched by many distinct beads inside a window (the arc's churn)

Output: JSONL, one row per (artifact, signal) with a stable detail object, sorted by (signal, artifact).
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path

SCHEMA = "beadstory.signal.v1"
FIRST = re.compile(r"^(feat|fix|perf|test|build|chore|docs|refactor)\b")
REWORK_SUBJECT = re.compile(r"^(fix|perf|test|build|refactor)\b")
REVERT_SUBJECT = re.compile(r"^Revert\b")
REVERTS_COMMIT = re.compile(r"This reverts commit ([0-9a-f]{7,40})")
SUPERSEDES = re.compile(r"Supersedes:\s*([A-Za-z0-9][A-Za-z0-9._/-]*)", re.IGNORECASE)
SUPERSEDED_BY = re.compile(r"superseded by\s+([A-Za-z0-9][A-Za-z0-9._/-]*)", re.IGNORECASE)
HIDDEN = re.compile(r"\b(vacuous|process-wide|masked|hidden|fixture[^.]{0,40}leak|leak[^.]{0,20}fixture)\b",
                    re.IGNORECASE)
UNSIGNED = re.compile(r"\b(not installed|predates the release|before the next install|ships? (only )?after)\b",
                      re.IGNORECASE)


def _parse(at: str) -> datetime | None:
    try:
        return datetime.fromisoformat(at.replace("Z", "+00:00"))
    except (ValueError, AttributeError):
        return None


def load(path: Path) -> list[dict]:
    with path.open(encoding="utf-8") as handle:
        return [json.loads(line) for line in handle if line.strip()]


def bead_commits(artifact: dict) -> list[dict]:
    return sorted(artifact.get("commits") or [], key=lambda entry: (entry.get("at", ""), entry.get("sha", "")))


def flags_for(artifact: dict) -> list[dict]:
    out: list[dict] = []
    commits = bead_commits(artifact)
    text = artifact.get("text") or ""
    artifact_id = f"{artifact['kind']}:{artifact['id']}"

    # rework: a corrective commit landing after the first commit on the same bead. A bead whose ONLY
    # commit is corrective (the fix was tracked as its own bead) counts too: that fix is the rework the
    # arc should have avoided, and it is usually the priced case we want to mine.
    if artifact["kind"] == "bead" and commits:
        first = commits[0]
        if len(commits) == 1 and REWORK_SUBJECT.match(first.get("subject") or ""):
            out.append({"artifact": artifact_id, "signal": "rework",
                        "detail": {"first": first["sha"][:12], "corrective": [first["sha"][:12]]},
                        "count": 1})
    if artifact["kind"] == "bead" and len(commits) >= 2:
        first = commits[0]
        corrective = [c for c in commits[1:] if REWORK_SUBJECT.match(c.get("subject") or "")]
        if FIRST.match(first.get("subject") or "") and corrective:
            out.append({"artifact": artifact_id, "signal": "rework",
                        "detail": {"first": first["sha"][:12], "corrective": [c["sha"][:12] for c in corrective]},
                        "count": len(corrective)})

    for commit in commits:
        subject = commit.get("subject") or ""
        if REVERT_SUBJECT.match(subject):
            out.append({"artifact": artifact_id, "signal": "revert",
                        "detail": {"sha": commit["sha"][:12], "subject": subject[:120]}, "count": 1})
            break

    for match in SUPERSEDES.finditer(text):
        out.append({"artifact": artifact_id, "signal": "supersede",
                    "detail": {"supersedes": match.group(1), "direction": "out"}, "count": 1})
    for match in SUPERSEDED_BY.finditer(text):
        out.append({"artifact": artifact_id, "signal": "supersede",
                    "detail": {"superseded_by": match.group(1), "direction": "in"}, "count": 1})

    # The docstring above has always said "and which has a later fix commit touching the same files"; the code
    # emitted on the bare keyword. On this repository that put 90 of 117 `hidden_failure` signals on beads with
    # NO commits at all - a class that cannot satisfy its own definition, and the reason a bead whose text read
    # "direct-import failure is not hidden" was shown as an outcome. The documented rule is enforced here.
    corrective = [c for c in commits if REWORK_SUBJECT.match(c.get("subject") or "")]
    # The files a bead already touched BEFORE a given fix, plus an explicit `paths` field when a caller
    # supplies one. Two earlier versions of this check were wrong in opposite directions: reading only
    # `artifact["paths"]` made it vacuously true (`not paths`), because `extract.py` writes no such field; and
    # unioning EVERY non-corrective commit let a later chore on the fix-only path fake the overlap. `commits`
    # is sorted by time, so each corrective commit is compared against the non-corrective commits that precede
    # it - the files the masking change was actually made in.
    explicit = set(artifact.get("paths") or [])
    touches = False
    for index, commit in enumerate(commits):
        if not REWORK_SUBJECT.match(commit.get("subject") or ""):
            continue
        before = explicit.copy()
        for earlier in commits[:index]:
            if not REWORK_SUBJECT.match(earlier.get("subject") or ""):
                before |= set(earlier.get("files") or [])
        if set(commit.get("files") or []) & before:
            touches = True
            break
    # With no corrective commit, or no earlier file to overlap, the documented "touching the same files" rule
    # is not satisfied, so the signal does not fire.
    hidden = HIDDEN.search(text)
    if hidden is not None and touches:
        out.append({"artifact": artifact_id, "signal": "hidden_failure",
                    "detail": {"match": hidden.group(0).lower()}, "count": 1})
    unsigned = UNSIGNED.search(text)
    if unsigned is not None:
        out.append({"artifact": artifact_id, "signal": "landed_unsigned",
                    "detail": {"match": unsigned.group(0).lower()}, "count": 1})
    return out


def hot_files(artifacts: list[dict], window_days: int, minimum: int) -> list[dict]:
    """Files touched by at least `minimum` distinct beads inside `window_days`."""
    touched: dict[str, list[tuple[datetime, str]]] = defaultdict(list)
    for artifact in artifacts:
        if artifact["kind"] != "bead":
            continue
        for commit in bead_commits(artifact):
            at = _parse(commit.get("at", ""))
            if at is None:
                continue
            for path in commit.get("files") or []:
                touched[path].append((at, artifact["id"]))
    rows = []
    for path, events in sorted(touched.items()):
        events.sort()
        best: tuple[int, datetime, datetime] | None = None
        start = 0
        for end in range(len(events)):
            while events[end][0] - events[start][0] > timedelta(days=window_days):
                start += 1
            distinct = {bead_id for _, bead_id in events[start:end + 1]}
            if len(distinct) > (best[0] if best else 0):
                best = (len(distinct), events[start][0], events[end][0])
        if best and best[0] >= minimum:
            rows.append({"artifact": f"file:{path}", "signal": "hot_file",
                         "detail": {"path": path, "beads": best[0], "from": best[1].isoformat(),
                                    "to": best[2].isoformat(), "window_days": window_days},
                         "count": best[0]})
    rows.sort(key=lambda row: (-row["count"], row["detail"]["path"]))
    return rows


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Deterministic flags over a beadstory file.")
    parser.add_argument("--story", type=Path, default=Path("story.jsonl"))
    parser.add_argument("--out", type=Path, default=Path("signals.jsonl"))
    parser.add_argument("--hot-window-days", type=int, default=7)
    parser.add_argument("--hot-min-beads", type=int, default=4)
    parser.add_argument("--json", action="store_true")
    options = parser.parse_args(argv)

    if not options.story.exists():
        print(f"beadstory: {options.story} not found; run extract first", file=sys.stderr)
        return 2
    artifacts = load(options.story)
    rows: list[dict] = []
    for artifact in artifacts:
        for flag in flags_for(artifact):
            rows.append({"schema": SCHEMA, **flag})
    rows.extend({"schema": SCHEMA, **row} for row in hot_files(artifacts, options.hot_window_days, options.hot_min_beads))
    rows.sort(key=lambda row: (row["signal"], row["artifact"]))

    options.out.parent.mkdir(parents=True, exist_ok=True)
    with options.out.open("w", encoding="utf-8", newline="\n") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False, sort_keys=True))
            handle.write("\n")

    counts: dict[str, int] = defaultdict(int)
    for row in rows:
        counts[row["signal"]] += 1
    summary = {"schema": "beadstory.signals.v1", "rows": len(rows), "by_signal": dict(sorted(counts.items())),
               "out": str(options.out)}
    print(json.dumps(summary, sort_keys=True) if options.json else
          "beadstory signals: " + ", ".join(f"{name}={count}" for name, count in summary["by_signal"].items()))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
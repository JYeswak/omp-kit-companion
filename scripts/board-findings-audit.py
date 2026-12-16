#!/usr/bin/env python3
"""board-findings-audit: count Board findings that never became a bead (ORPHANFINDINGS1).

A finding that lives only in a message has no owner, no acceptance and no replay, so the same
defect is re-derived later. This reads the Board text the seats actually see (`vb read <channel>`)
and reports, per channel, how many finding-like messages cite no repository bead id.

Report-only: it never writes to the Board, the tracker or any file, and it exits 0 whether or not
orphans exist (the tick decides what to do with the counts).

Usage:
  board-findings-audit.py --channels omp-kit skill-library-growth [--json]
  board-findings-audit.py --channels-fixture PATH [--channel NAME] [--json]

Classification, deliberately mechanical and quoted in the output:
  finding-like  message text matches the FINDING pattern below
  cited         message text names a repository bead id (ompkit-*, skill-library-growth-*, cfs-*)
  orphan        finding-like and not cited
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import kitlib_run  # noqa: E402

SCHEMA_VERSION = 1
READ_CAP_BYTES = 8 << 20
FINDING = re.compile(
    r"\b(?:FAIL|defect|bug|cause|found|wrong|missing|broken|regress\w*|red|RC\s*=\s*-?\d+)\b",
    re.IGNORECASE,
)
BEAD = re.compile(r"\b(?:ompkit-[a-z0-9][a-z0-9.-]*|skill-library-growth-[a-z0-9][a-z0-9.-]*|cfs-[a-z0-9][a-z0-9.-]*)\b")
# `32 pass 0 fail` is a green report, not a finding; strip the counts before classification so a
# passing suite is not counted as an orphan.
COUNTS = re.compile(r"\b\d+\s+(?:pass|fail)\b", re.IGNORECASE)
# `#155030  FoggyTower via josh · 5h` and its reply form `  ↳ #155786  RoseSquirrel via josh · 1h`.
HEADER = re.compile(r"^\s*(?:↳\s*)?#(\d{4,})\s+(\S+)\s+via\s+(\S+)\s*·\s*(.*)$")


def messages(text: str) -> list[dict[str, str]]:
    """Split a `vb read` dump into messages: id, author, age, body."""
    out: list[dict[str, str]] = []
    current: dict[str, str] | None = None
    for line in text.splitlines():
        match = HEADER.match(line)
        if match is not None:
            if current is not None:
                out.append(current)
            current = {"id": match.group(1), "author": match.group(2), "age": match.group(4).strip(), "body": ""}
            continue
        if current is not None:
            current["body"] += line.strip() + " "
    if current is not None:
        out.append(current)
    return out


def classify(text: str) -> dict[str, object]:
    rows = messages(text)
    orphan_rows = []
    finding_like = cited = 0
    for row in rows:
        blob = COUNTS.sub(" ", f"{row['id']} {row['author']} {row['body']}")
        if FINDING.search(blob) is None:
            continue
        finding_like += 1
        bead = BEAD.search(blob)
        if bead is not None:
            cited += 1
            continue
        orphan_rows.append({
            "id": f"#{row['id']}",
            "author": row["author"],
            "age": row["age"],
            "excerpt": " ".join(row["body"].split())[:160],
        })
    return {
        "messages": len(rows),
        "finding_like": finding_like,
        "cited": cited,
        "orphans": len(orphan_rows),
        "orphan_rows": orphan_rows,
    }


def read_fixture(path: Path) -> str:
    with path.open("rb") as handle:
        data = handle.read(READ_CAP_BYTES + 1)
    if len(data) > READ_CAP_BYTES:
        raise ValueError(f"fixture {path} exceeds {READ_CAP_BYTES} bytes; split it")
    return data.decode("utf-8", errors="replace")


def read_channel(channel: str) -> str:
    result = kitlib_run.run(["vb", "read", channel], deadline_s=180)
    if result.rc != 0 or result.timed_out or result.killed or result.truncated:
        raise RuntimeError(
            f"vb read {channel} failed: rc={result.rc}, timed_out={result.timed_out}, "
            f"killed={result.killed}, truncated={result.truncated}"
        )
    return result.stdout.decode("utf-8", errors="replace")


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--channels", nargs="+", default=[])
    parser.add_argument("--channels-fixture", type=Path)
    parser.add_argument("--channel", default="fixture", help="channel name to report for --channels-fixture")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    if not args.channels and args.channels_fixture is None:
        parser.error("pass --channels NAME... or --channels-fixture PATH")

    sources: list[tuple[str, str]] = []
    try:
        for channel in args.channels:
            sources.append((channel, read_channel(channel)))
        if args.channels_fixture is not None:
            sources.append((args.channel, read_fixture(args.channels_fixture)))
    except (RuntimeError, ValueError, OSError) as exc:
        print(f"board-findings-audit: {exc}", file=sys.stderr)
        return 2

    report = {"schema_version": SCHEMA_VERSION, "channels": [], "total_orphans": 0}
    for channel, text in sources:
        summary = classify(text)
        report["channels"].append({"channel": channel, **summary})
        report["total_orphans"] += summary["orphans"]

    if args.json:
        print(json.dumps(report, sort_keys=True))
        return 0
    for entry in report["channels"]:
        print(f"{entry['channel']}: {entry['messages']} messages, {entry['finding_like']} finding-like, "
              f"{entry['cited']} cite a bead, {entry['orphans']} orphan")
        for row in entry["orphan_rows"]:
            print(f"  {row['id']} {row['author']} ({row['age']}): {row['excerpt']}")
    print(f"total orphan findings: {report['total_orphans']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

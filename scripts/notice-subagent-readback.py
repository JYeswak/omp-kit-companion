#!/usr/bin/env python3
"""Read back upgrade notices in task subagent transcripts, without changing HOME."""
from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import datetime
from io import BytesIO
import json
import math
from pathlib import Path
import re
import signal
import sys
import time
from types import FrameType

# `python3 script.py` must not create a bytecode cache beside the script.
sys.dont_write_bytecode = True
from kitlib_artifact import ArtifactError, read_local_artifact  # noqa: E402

MAX_FILE_BYTES = 16 * 1024 * 1024
FIX_TOKEN = re.compile(rb"\bUPGNOTICESUB2\b")
VERSION = re.compile(r"[0-9]+(?:\.[0-9]+)*")
NOTICE_CONTENT = re.compile(
    r"^kit-upgrade-notice UPGRADE_NOTICE: omp-kit (\d+(?:\.\d+)*) is installed;"
    r" this seat runs (\d+(?:\.\d+)*);", re.ASCII
)


class ReadbackDeadline(Exception):
    pass


@dataclass
class Counts:
    scanned: int = 0
    attributed: int = 0
    notices: int = 0
    skipped: int = 0


@dataclass(frozen=True)
class Session:
    started: datetime | None
    parent: Path | None
    saw_notice: bool
    first_fixed_notice: datetime | None


def version_tuple(text: str) -> tuple[int, ...] | None:
    if not VERSION.fullmatch(text):
        return None
    try:
        return tuple(int(part) for part in text.split("."))
    except ValueError:
        return None


def read_bounded(path: Path, root: Path) -> bytes:
    return read_local_artifact(str(path), allowed_root=str(root), max_bytes=MAX_FILE_BYTES)["bytes"]


def fix_release(releases: Path, counts: Counts) -> tuple[tuple[int, ...], str] | None:
    fix = None
    for changelog in releases.glob("*/CHANGELOG.md"):
        name = changelog.parent.name
        version = version_tuple(name)
        if version is None or (fix is not None and (version, name) >= fix):
            continue
        try:
            data = read_bounded(changelog, releases)
        except ArtifactError as error:
            if error.code not in {"EMPTY", "MISSING"}:
                counts.skipped += 1
            continue
        if FIX_TOKEN.search(data):
            fix = (version, name)
    return fix


def timestamp(value: object) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value[:-1] + "+00:00" if value.endswith("Z") else value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else None


def parent_path(value: object, profiles: Path) -> Path | None:
    if not isinstance(value, str):
        return None
    path = Path(value)
    if not path.is_relative_to(profiles) or path.suffix != ".jsonl" or path.name == "changes.jsonl":
        return None
    parts = path.relative_to(profiles).parts
    return path if len(parts) >= 5 and parts[1:3] == ("agent", "sessions") else None


def scan_session(path: Path, profiles: Path, fix: tuple[int, ...]) -> Session | None:
    try:
        if path.stat().st_size > MAX_FILE_BYTES:
            return None
        data = read_bounded(path, profiles)
    except (OSError, ArtifactError):
        return None

    header_seen = saw_notice = False
    started = parent = first_fixed_notice = None
    for i, line in enumerate(BytesIO(data)):
        try:
            row = json.loads(line)
        except (ValueError, RecursionError):
            continue  # Not a JSONL record (including a partially appended tail).
        if not isinstance(row, dict):
            continue
        kind = row.get("type")
        if i < 5 and not header_seen and kind == "session":
            header_seen = True
            started = timestamp(row.get("timestamp"))
            parent = parent_path(row.get("parentSession"), profiles)
        if kind != "custom_message" or row.get("customType") != "kit-upgrade-notice":
            continue
        saw_notice = True
        content = row.get("content")
        match = NOTICE_CONTENT.match(content) if isinstance(content, str) else None
        loaded = version_tuple(match[2]) if match else None
        if loaded is not None and loaded >= fix:
            seen_at = timestamp(row.get("timestamp"))
            if seen_at is not None and (first_fixed_notice is None or seen_at < first_fixed_notice):
                first_fixed_notice = seen_at
    return Session(started, parent, saw_notice, first_fixed_notice)


def scan_nested(profiles: Path, cutoff: float, fix: tuple[int, ...], counts: Counts) -> None:
    cache: dict[Path, Session | None] = {}

    def session(path: Path) -> Session | None:
        if path not in cache:
            cache[path] = scan_session(path, profiles, fix)
        return cache[path]

    for path in profiles.glob("*/agent/sessions/*/*/*.jsonl"):
        if path.name == "changes.jsonl":
            continue
        try:
            if path.stat().st_mtime < cutoff:
                continue
        except OSError:
            counts.scanned += 1
            counts.skipped += 1
            continue
        counts.scanned += 1
        child = session(path)
        if child is None or child.started is None or child.parent is None or child.parent == path:
            counts.skipped += 1
            continue
        parent = session(child.parent)
        if parent is None:
            counts.skipped += 1
            continue
        if parent.first_fixed_notice is not None and parent.first_fixed_notice < child.started:
            counts.attributed += 1
            counts.notices += child.saw_notice


def expire(_signum: int, _frame: FrameType | None) -> None:
    raise ReadbackDeadline


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--days", type=int, default=7, help="nested transcript mtime window in days (default: 7)")
    parser.add_argument("--deadline", type=float, default=120, help="scan deadline in seconds (default: 120)")
    args = parser.parse_args()
    if args.days < 0:
        parser.error("--days must be non-negative")
    if not math.isfinite(args.deadline) or args.deadline < 0:
        parser.error("--deadline must be a finite non-negative number")

    counts = Counts()
    fix = None
    expired = False
    # A real-time alarm also bounds directory walks that yield no matches.
    signal.signal(signal.SIGALRM, expire)
    try:
        if args.deadline == 0:
            raise ReadbackDeadline
        signal.setitimer(signal.ITIMER_REAL, args.deadline)
        home = Path.home()
        fix = fix_release(home / ".local/opt/omp-kit/releases", counts)
        if fix is not None:
            scan_nested(home / ".omp/profiles", time.time() - args.days * 86400, fix[0], counts)
        signal.setitimer(signal.ITIMER_REAL, 0)
    except ReadbackDeadline:
        expired = True
        print("deadline")

    print(f"scanned={counts.scanned} attributed={counts.attributed} notices={counts.notices}"
          f" skipped={counts.skipped} fix={fix[1] if fix is not None else 'none'}")
    return 0 if not expired and counts.attributed > 0 and counts.notices == 0 else 1


if __name__ == "__main__":
    sys.exit(main())

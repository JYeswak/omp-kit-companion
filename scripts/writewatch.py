#!/usr/bin/env python3
"""Bounded path observations from a NUL-delimited fswatch -x stream (WATCHCAP1).

The existing service owns fswatch and feeds `record` on stdin. Use
`--allow-overflow`, comma-separated flags, and no event filter on that pipe;
this reader filters ordinary events so it cannot filter out overflow. The
versioned private directory never rewrites legacy daily TSVs. Ordinary rows
retain timestamp, observed allocation, flags, and path as four TSV fields.
A path observation is not a syscall, byte delta, or writer identity.
"""
from __future__ import annotations

import argparse
from collections.abc import Iterator, Sequence
import datetime as dt
import fcntl
import json
import os
from pathlib import Path
import re
import select
import stat
import sys
import time
from typing import BinaryIO

from kitlib_run import run as bounded_run  # type: ignore[reportMissingImports]  # noqa: E402

SCHEMA = "omp-kit.writewatch.v1"
SOURCE = "fswatch-path-observations"
CAP_BYTES = 64 * 1024**2
STATUS_BYTES = 4096
SLOTS = 8
CHUNK = 65536
MAX_RECORD = 16384
HEARTBEAT_S = 5
STALE_S = 30
WATCHED = {b"Created", b"Updated", b"Removed", b"Renamed"}
GAP_FLAGS = {b"Overflow", b"UserDropped", b"KernelDropped", b"MustScanSubDirs", b"RootChanged", b"EventIdsWrapped"}
# The legacy logger's roots and exclusions, kept verbatim so a cutover changes no observed path.
ROOTS = ["/Users/josh", "/opt/homebrew/var", "/private/var/folders", "/Users/Shared", "/Library/Caches"]
FSWATCH = "/opt/homebrew/bin/fswatch"
CHILD_GRACE_S = 5.0
SESSION_S = 300.0
READ_LINES = 50
READ_BYTES = 8 * 1024**2


def _utc() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def _private(info: os.stat_result) -> os.stat_result:
    if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
            or info.st_uid != os.geteuid() or info.st_mode & 0o077):
        raise OSError("UNSAFE_WRITEWATCH_FILE")
    return info


def _directory(root: Path) -> int:
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    info = os.fstat(fd)
    if info.st_uid == os.geteuid() and not info.st_mode & 0o077:
        return fd
    os.close(fd)
    raise OSError("UNSAFE_WRITEWATCH_DIRECTORY")


def _file(root: int, name: str, flags: int) -> int:
    fd = os.open(name, flags | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600, dir_fd=root)
    try:
        _private(os.fstat(fd))
    except OSError:
        os.close(fd)
        raise
    return fd


def _stat(root: int, name: str) -> os.stat_result | None:
    try:
        return _private(os.stat(name, dir_fd=root, follow_symlinks=False))
    except FileNotFoundError:
        return None


def _slot(i: int) -> str:
    return f"slot-{i}.tsv"


def _own_root(root: Path) -> Path:
    """Create an absent state directory owner-only; refuse a symlink or a foreign existing path."""
    try:
        os.mkdir(root, 0o700)
    except FileExistsError:
        pass
    info = os.lstat(root)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
        raise OSError("UNSAFE_WRITEWATCH_DIRECTORY")
    return root


def _replace(root: int, payload: bytes) -> None:
    if len(payload) > STATUS_BYTES:
        raise OSError("WRITEWATCH_STATUS_TOO_LARGE")
    # One fixed-size reserve for each name, including a crash before rename.
    fd = _file(root, "coverage.next", os.O_WRONLY | os.O_CREAT)
    try:
        os.ftruncate(fd, 0)
        if os.write(fd, payload) != len(payload):
            raise OSError("WRITEWATCH_STATUS_SHORT_WRITE")
    finally:
        os.close(fd)
    os.replace("coverage.next", "coverage.json", src_dir_fd=root, dst_dir_fd=root)


def account_drops(recorder: Recorder, result: object) -> None:
    """A dropped or truncated observation is a gap in the receipt, never a silent loss (SINKGAP1)."""
    dropped = getattr(result, "stream_dropped_bytes", 0)
    if isinstance(dropped, int) and dropped > 0:
        recorder.gaps.add("SINK_DROPPED")
    if getattr(result, "total_truncated", False):
        recorder.gaps.add("SINK_TRUNCATED")
    if getattr(result, "sink_error", None):
        recorder.gaps.add("SINK_ERROR")


class Session:
    """One bounded collection session over fswatch, run through kitlib_run.run.

    `run` owns the child's process group and ends it at the session budget, so this module
    never spawns, never signals a pid and never matches a process by name. A supervisor
    (launchd) starts the next session; each start marks RESTART in the receipt.
    """

    def __init__(self, root: Path, *, fswatch: str = FSWATCH, roots: Sequence[str] = ROOTS,
                 budget: float = SESSION_S, grace: float = CHILD_GRACE_S,
                 sink_queue_bytes: int | None = None) -> None:
        self.root = root
        self.fswatch = fswatch
        self.roots = list(roots)
        self.budget = budget
        self.grace = grace
        self.sink_queue_bytes = sink_queue_bytes

    def argv(self) -> list[str]:
        # Flags first: the Linux event root is "-", which would read as a flag anywhere later.
        # -0 is not cosmetic: frames_of splits the stream on NUL, so a newline-delimited stream would
        # never complete a record (FRAMING1). -x prints the event flags; fswatch 1.22 has no
        # --print-flags and rejects the whole invocation with it.
        return [self.fswatch, "-0", "--allow-overflow", "-x", "--event-flag-separator=,",
                *self.roots, "-"]

    def run(self) -> int:
        self.root = _own_root(self.root)
        with Recorder(self.root) as recorder:
            recorder.publish(_utc())
            pending = b""
            last = _utc()

            def frames_of(stream: str, chunk: bytes) -> list[bytes | None]:
                """Complete records in order; one None for a record over MAX_RECORD. Only stdout carries events."""
                nonlocal pending
                if stream != "stdout":
                    return []
                parts = (pending + chunk).split(b"\0")
                tail = parts.pop()
                out = [None if len(part) > MAX_RECORD else part for part in parts]
                if len(tail) > MAX_RECORD:
                    tail = b""
                    out.append(None)
                pending = tail
                return out

            def on_output(stream: str, chunk: bytes) -> None:
                nonlocal last
                for frame in frames_of(stream, chunk):
                    if frame is None:
                        recorder.oversize()
                    elif frame:
                        recorder.record(frame, _utc())
                now = _utc()
                if (now - last).total_seconds() >= HEARTBEAT_S:
                    recorder.publish(now)
                    last = now

            try:
                if self.sink_queue_bytes is None:
                    result = bounded_run(self.argv(), deadline_s=self.budget, grace_s=self.grace,
                                         on_output=on_output, max_output_bytes=HEARTBEAT_S * MAX_RECORD,
                                         env=dict(os.environ))
                else:
                    result = bounded_run(self.argv(), deadline_s=self.budget, grace_s=self.grace,
                                         on_output=on_output, max_output_bytes=HEARTBEAT_S * MAX_RECORD,
                                         env=dict(os.environ), max_sink_queue_bytes=self.sink_queue_bytes)
            except OSError:
                recorder.publish(_utc(), alive=False)
                raise
            else:
                account_drops(recorder, result)
                if pending:
                    # TAILGAP1: the session ended inside a record. Those bytes are an observation we
                    # saw and could not delimit, so they are an omitted observation with a named gap,
                    # never a quiet loss (the writer was killed mid-write: the case that matters).
                    recorder.unterminated(len(pending))
            finally:
                recorder.publish(_utc(), alive=False)
        # A planned budget end is a clean session, not a failure; an early exit is not.
        return 0 if result.rc in (0, 128 + 15, 143) or result.timed_out else 1


class Recorder:
    def __init__(self, root: Path, limit: int = CAP_BYTES, slots: int = SLOTS) -> None:
        self.root = root
        self.limit = limit
        self.slots = slots
        self.slot_limit = (limit - 2 * STATUS_BYTES) // slots
        if self.slot_limit <= 0:
            raise ValueError("no writewatch data budget")
        self.directory = self.lock = self.wire = -1
        self.seen = self.recorded = self.omitted = self.evicted_bytes = 0
        self.gaps: set[str] = set()
        self.started: str | None = None
        self.slot = self.size = self.inode = 0
        self.extents: list[tuple[int, int] | None] = [None] * slots

    def __enter__(self) -> Recorder:
        self.root = _own_root(self.root)
        self.directory = _directory(self.root)
        try:
            self.lock = _file(self.directory, "writer.lock", os.O_CREAT | os.O_RDWR)
            if os.fstat(self.lock).st_size:
                raise OSError("UNSAFE_WRITEWATCH_LOCK")
            fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            for name in ("coverage.next", "coverage.json"):
                current = _stat(self.directory, name)
                if current is not None and current.st_size > STATUS_BYTES:
                    raise OSError("WRITEWATCH_STATUS_TOO_LARGE")
                if current is not None:
                    self.gaps.add("RESTART")
            newest: tuple[int, int] | None = None
            for i in range(self.slots):
                info = _stat(self.directory, _slot(i))
                if info is None:
                    continue
                if info.st_size > self.slot_limit:
                    raise OSError("WRITEWATCH_CAP_BREACH")
                self.extents[i] = (info.st_ino, info.st_size)
                self.gaps.add("RESTART")
                item = (info.st_mtime_ns, i)
                newest = item if newest is None else max(newest, item)
            if newest is not None:
                self.slot = newest[1]
            self._open_slot()
            if self.size and os.pread(self.wire, 1, self.size - 1) != b"\n":
                self.gaps.add("TORN_TAIL")
                self._rotate(_utc())
        except (OSError, ValueError):
            self.close()
            raise
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def close(self) -> None:
        for key in ("wire", "lock", "directory"):
            fd = getattr(self, key)
            if fd >= 0:
                setattr(self, key, -1)
                os.close(fd)

    def _open_slot(self) -> None:
        self.wire = _file(self.directory, _slot(self.slot), os.O_CREAT | os.O_RDWR | os.O_APPEND)
        info = os.fstat(self.wire)
        self.inode, self.size = info.st_ino, info.st_size

    def _rotate(self, now: dt.datetime) -> None:
        self.extents[self.slot] = (self.inode, self.size)
        os.close(self.wire)
        self.wire = -1
        self.slot = (self.slot + 1) % self.slots
        self._open_slot()
        if self.size:
            if "RETENTION" not in self.gaps:
                self.gaps.add("RETENTION")
                # Also during restart: an older receipt may still look fresh.
                self.publish(now)
            os.ftruncate(self.wire, 0)
            self.evicted_bytes += self.size
            self.size = 0

    def _omit(self, reason: str) -> None:
        self.omitted += 1
        self.gaps.add(reason)

    def oversize(self) -> None:
        self.seen += 1
        self._omit("OVERSIZE")

    def unterminated(self, size: int) -> None:
        """A trailing frame the session ended inside: seen, undelimitable, and named as a gap (TAILGAP1)."""
        if size <= 0:
            return
        self.seen += 1
        self._omit("TAIL_UNTERMINATED")

    def fits(self, size: int) -> bool:
        return self.size + size <= self.slot_limit

    def record(self, record: bytes, now: dt.datetime) -> None:
        self.seen += 1
        path, sep, flags = record.rpartition(b" ")
        tokens = set(flags.split(b","))
        if tokens & GAP_FLAGS:
            self._omit("OVERFLOW")
            return
        # fswatch 1.22 FSEvents maps dropped/rescan/root-change events and
        # some ordinary metadata changes to the same PlatformSpecific flag.
        # Keep any known write, but the stream cannot prove gap-free coverage.
        if b"PlatformSpecific" in tokens:
            self.gaps.add("SOURCE_PLATFORM_EVENT")
        if not sep or not path.startswith(b"/") or any(c in record for c in (b"\r", b"\n", b"\t")):
            self._omit("AMBIGUOUS_PATH")
            return
        if not tokens & WATCHED:
            self.omitted += 1  # filtered observation; no loss of monitored event types
            return
        try:
            path.decode("utf-8")
        except UnicodeDecodeError:
            self._omit("AMBIGUOUS_PATH")
            return
        try:
            info = os.lstat(path)
            size = 0 if stat.S_ISDIR(info.st_mode) else info.st_blocks * 512
        except OSError:
            size = -1
            if b"Removed" not in tokens:
                self.gaps.add("ALLOCATION_UNKNOWN")
        clock = now.astimezone().replace(tzinfo=None).isoformat(timespec="seconds").encode()
        row = b"\t".join((clock, str(size).encode(), flags, path)) + b"\n"
        if len(row) > self.slot_limit:
            self._omit("RECORD_OVER_CAP")
            return
        if not self.fits(len(row)):
            self._rotate(now)
        if os.write(self.wire, row) != len(row):
            os.ftruncate(self.wire, self.size)
            raise OSError("WRITEWATCH_SHORT_WRITE")
        self.size += len(row)
        self.recorded += 1

    def publish(self, now: dt.datetime, alive: bool = True) -> None:
        at = now.isoformat(timespec="seconds")
        if self.started is None:
            self.started = at
        if not alive:
            self.gaps.add("COLLECTOR_EXIT")
        self.extents[self.slot] = (self.inode, self.size)
        receipt = {"schema_version": SCHEMA, "source": SOURCE, "at": at,
                   "started": self.started, "cap_bytes": self.limit, "slots": self.slots, "alive": alive,
                   "active_slot": self.slot, "slot_extents": self.extents,
                   "seen": self.seen, "recorded": self.recorded, "omitted": self.omitted,
                   "evicted_bytes": self.evicted_bytes, "gaps": sorted(self.gaps), "writer_identity": "UNKNOWN"}
        _replace(self.directory, (json.dumps(receipt, separators=(",", ":")) + "\n").encode())


def frames(stream: BinaryIO, cap: int = MAX_RECORD, *, idle: float | None = None) -> Iterator[bytes | None]:
    """An empty frame is an idle heartbeat; None is a discarded record, not a path."""
    pending = bytearray()
    discarded = False
    while True:
        if idle is not None and not select.select([stream], [], [], idle)[0]:
            yield b""
            continue
        chunk = os.read(stream.fileno(), CHUNK) if idle is not None else stream.read(CHUNK)
        if not chunk:
            if pending or discarded:
                yield None
            return
        *complete, tail = chunk.split(b"\0")
        for index, part in enumerate(complete):
            if index == 0 and discarded:
                yield None
            elif len(pending) + len(part) > cap:
                yield None
            else:
                yield bytes(pending) + part if pending else part
            pending.clear()
            discarded = False
        if not discarded:
            if len(pending) + len(tail) <= cap:
                pending.extend(tail)
            else:
                pending.clear()
                discarded = True


def coverage(root: Path, now: dt.datetime) -> dict[str, object]:
    try:
        directory = _directory(root)
        try:
            fd = _file(directory, "coverage.json", os.O_RDONLY)
            try:
                marker = os.fstat(fd)
                if marker.st_size > STATUS_BYTES:
                    raise ValueError("oversized coverage status")
                value = json.loads(os.read(fd, STATUS_BYTES))
                if (not isinstance(value, dict) or value["schema_version"] != SCHEMA
                        or value["source"] != SOURCE or value["writer_identity"] != "UNKNOWN"
                        or type(value["slots"]) is not int or not 1 <= value["slots"] <= SLOTS
                        or type(value["cap_bytes"]) is not int
                        or not 2 * STATUS_BYTES < value["cap_bytes"] <= CAP_BYTES
                        or not isinstance(value["alive"], bool)
                        or not isinstance(value["gaps"], list)
                        or any(not isinstance(gap, str) or not gap for gap in value["gaps"])
                        or any(type(value[field]) is not int or value[field] < 0
                               for field in ("seen", "recorded", "omitted", "evicted_bytes"))):
                    raise ValueError("invalid coverage status")
                at = dt.datetime.fromisoformat(value["at"])
                started = dt.datetime.fromisoformat(value["started"])
                if at.tzinfo is None or started.tzinfo is None or started > at:
                    raise ValueError("invalid coverage interval")
                extents, active = value["slot_extents"], value["active_slot"]
                if (not isinstance(extents, list) or len(extents) != value["slots"]
                        or type(active) is not int or not 0 <= active < len(extents)
                        or extents[active] is None):
                    raise ValueError("invalid coverage extents")
                lock = _stat(directory, "writer.lock")
                if lock is None or lock.st_size:
                    raise ValueError("missing or invalid writer lock")
                staging = _stat(directory, "coverage.next")
                size = marker.st_size + (staging.st_size if staging is not None else 0)
                for i, extent in enumerate(extents):
                    info = _stat(directory, _slot(i))
                    if extent is None and info is None:
                        continue
                    if (not isinstance(extent, list) or len(extent) != 2
                            or any(type(n) is not int or n < 0 for n in extent)
                            or info is None or info.st_ino != extent[0] or info.st_size < extent[1]):
                        raise ValueError("coverage slot missing, replaced or truncated")
                    size += info.st_size
                current = _stat(directory, "coverage.json")
                if (current is None or current.st_ino != marker.st_ino
                        or current.st_ctime_ns != marker.st_ctime_ns):
                    raise ValueError("coverage snapshot changed during read")
            finally:
                os.close(fd)
        finally:
            os.close(directory)
        age = (now - at).total_seconds()
        state = ("CAP_BREACH" if size > value["cap_bytes"] else
                 "STALE" if not value["alive"] or not 0 <= age <= STALE_S else
                 "DEGRADED" if value["gaps"] else "ADVISORY")
        return {**value, "state": state, "state_bytes": size}
    except (OSError, KeyError, TypeError, ValueError) as error:
        return {"schema_version": SCHEMA, "state": "UNKNOWN", "reason": type(error).__name__}


def read_lines(root: Path, matcher: "re.Pattern[str] | None", limit: int, days: int) -> tuple[int, int]:
    """Bounded raw rows across current slots and today's legacy TSVs, newest first."""
    day = _utc().date()
    names: list[tuple[float, Path]] = []
    try:
        directory = _directory(root)
        try:
            for i in range(SLOTS):
                info = _stat(directory, _slot(i))
                if info is not None:
                    names.append((info.st_mtime, root / _slot(i)))
        finally:
            os.close(directory)
    except OSError:
        pass
    legacy = Path(os.path.expanduser("~/.local/state/writewatch"))
    for offset in range(max(1, days)):
        candidate = legacy / f"{(day - dt.timedelta(days=offset)).isoformat()}.tsv"
        try:
            if candidate.is_file():
                names.append((candidate.stat().st_mtime, candidate))
        except OSError:
            continue
    shown = skipped = 0
    for _seen, name in sorted(names, reverse=True):
        try:
            total = name.stat().st_size
            start = max(0, total - READ_BYTES)
            with name.open("rb") as stream:
                stream.seek(start)
                data = stream.read(READ_BYTES)
        except OSError:
            skipped += 1
            continue
        if start:
            data = data.partition(b"\n")[2]
            skipped += 1
        for row in reversed(data.splitlines()):
            text = row.decode("utf-8", "backslashreplace")
            if matcher is not None and not matcher.search(text):
                continue
            print(text)
            shown += 1
            if shown >= limit:
                return shown, skipped
    return shown, skipped


def legacy_top(hours: float, depth: int) -> int:
    """Bytes every observed path held at its last event, newest event per path, last `hours`."""
    day = _utc().date()
    held: dict[str, tuple[float, int]] = {}
    base = Path(os.path.expanduser("~/.local/state/writewatch"))
    for offset in range(2):
        name = base / f"{(day - dt.timedelta(days=offset)).isoformat()}.tsv"
        try:
            with name.open("rb") as stream:
                stream.seek(max(0, name.stat().st_size - READ_BYTES))
                rows = stream.read().splitlines()
        except OSError:
            continue
        for row in rows:
            fields = row.split(b"\t", 3)
            if len(fields) != 4:
                continue
            try:
                when = dt.datetime.fromisoformat(fields[0].decode()).timestamp()
                size = int(fields[1])
                path = fields[3].decode("utf-8", "backslashreplace")
            except (ValueError, UnicodeDecodeError):
                continue
            if time.time() - when > hours * 3600:
                continue
            held[path] = (when, size)
    grouped: dict[str, int] = {}
    for path, (_when, size) in held.items():
        key = "/".join(path.split("/")[:depth])
        grouped[key] = grouped.get(key, 0) + size
    print(f"observed writes in the last {hours:g} h: bytes each path held at its last event, grouped to depth {depth}")
    gone = sum(1 for _w, size in held.values() if size == -1)
    for key, size in sorted(grouped.items(), key=lambda item: -item[1])[:30]:
        print(f"{size / 1e9:9.3f} GB {key}")
    print(f"{sum(grouped.values()) / 1e9:.3f} GB total held by {len(held)} distinct paths; {gone} gone at their last event")
    print("A lost path's earlier bytes are not subtracted; use `coverage` for collector gaps.")
    return 0


def run(root: Path, stream: BinaryIO) -> None:
    with Recorder(root) as recorder:
        recorder.publish(_utc())
        last = _utc()
        try:
            for frame in frames(stream, idle=HEARTBEAT_S):
                now = _utc()
                if frame is None:
                    recorder.oversize()
                elif frame:
                    recorder.record(frame, now)
                if not frame or (now - last).total_seconds() >= HEARTBEAT_S:
                    recorder.publish(now)
                    last = now
        finally:
            recorder.publish(_utc(), alive=False)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    state = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state")
    parser.add_argument("--state", type=Path, default=state / "writewatch" / "bounded-v1")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("record", help="Read NUL-delimited flagged fswatch events from stdin")
    serve = commands.add_parser("run", help="Collect one bounded session from fswatch over the legacy roots")
    serve.add_argument("--fswatch", default=FSWATCH, help="fswatch executable kitlib supervises")
    serve.add_argument("--root", action="append", dest="roots", default=[], help="A watched root (repeatable)")
    serve.add_argument("--budget", type=float, default=SESSION_S, help="Seconds before this session ends")
    serve.add_argument("--grace", type=float, default=CHILD_GRACE_S, help="Seconds between TERM and KILL at the budget")
    serve.add_argument("--sink-queue-bytes", type=int, default=None,
                       help="Cap on queued unread output; a burst past it is reported as SINK_DROPPED")
    top = commands.add_parser("top", help="Bytes every observed path held at its last event")
    top.add_argument("hours", nargs="?", type=float, default=1.0)
    top.add_argument("depth", nargs="?", type=int, default=5)
    tail = commands.add_parser("tail", help="Newest raw rows across bounded slots and legacy TSVs")
    tail.add_argument("lines", nargs="?", type=int, default=READ_LINES)
    tail.add_argument("--days", type=int, default=2)
    grep = commands.add_parser("grep", help="Bounded raw rows whose text matches REGEX")
    grep.add_argument("pattern")
    grep.add_argument("--limit", type=int, default=READ_LINES)
    grep.add_argument("--days", type=int, default=2)
    status = commands.add_parser("coverage", help="Read journal bound, heartbeat and gap state")
    gates = status.add_mutually_exclusive_group()
    gates.add_argument("--require-bounded", action="store_true", help="Require fresh, in-budget state; reported gaps are allowed")
    gates.add_argument("--require-gap-free", action="store_true", help="Reject reported gaps as well as stale, unknown or over-budget state")
    status.add_argument("--json", action="store_true", help="Emit the coverage JSON (default)")
    args = parser.parse_args()
    if args.command == "coverage":
        result = coverage(args.state, _utc())
        print(json.dumps(result, separators=(",", ":")))
        if args.require_gap_free:
            return int(result["state"] != "ADVISORY")
        return int(args.require_bounded and result["state"] not in ("ADVISORY", "DEGRADED"))
    if args.command in ("top", "tail", "grep"):
        if args.command == "top":
            return legacy_top(args.hours, max(1, args.depth))
        if args.command == "tail":
            shown, skipped = read_lines(args.state, None, max(0, args.lines), max(1, args.days))
        else:
            try:
                matcher = re.compile(args.pattern)
            except re.error as error:
                print(f"writewatch: invalid pattern: {error}", file=sys.stderr)
                return 2
            shown, skipped = read_lines(args.state, matcher, max(0, args.limit), max(1, args.days))
        if skipped:
            print(f"writewatch: {skipped} file(s) skipped or cut at the read bound", file=sys.stderr)
        return 0 if shown else 1
    try:
        if args.command == "run":
            return Session(args.state, fswatch=args.fswatch, roots=args.roots or ROOTS,
                           budget=max(0.5, args.budget), grace=max(0.05, args.grace),
                           sink_queue_bytes=args.sink_queue_bytes).run()
        run(args.state, sys.stdin.buffer)
    except (OSError, ValueError) as error:
        print(f"writewatch: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

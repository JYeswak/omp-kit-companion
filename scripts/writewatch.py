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
from collections.abc import Callable, Iterator, Sequence
import datetime as dt
import fcntl
import hashlib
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

FUTURE_SKEW_S = 300.0  # rows dated further ahead than this are clock skew, not activity
SCHEMA = "omp-kit.writewatch.v1"
SOURCE = "fswatch-path-observations"


# WRITEWATCHGEN1 (ompkit-2f67o): the producer names the process that wrote the receipt. The
# chief tick reported "native writewatch generation UNKNOWN" for three runs in a row because
# the receipt said writer_identity UNKNOWN, so a reader could neither name a producer nor see a
# daemon restart. The identity is stable for one producer instance (pid + the receipt's own
# `started` instant) and a reader binds it to a live process: a dead pid or a malformed value is
# refused as UNKNOWN evidence, so a forged receipt cannot claim coverage.
_WRITER_IDENTITY = re.compile(r"^pid:([1-9][0-9]{0,9})@(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))$")


def writer_identity(pid: int, started: str) -> str:
    return f"pid:{pid}@{started}"


def _valid_writer_identity(value: object, started: str, alive: bool) -> bool:
    # A receipt from before this identity existed says UNKNOWN and is refused: an unnameable
    # producer is UNKNOWN evidence, not coverage.
    if not isinstance(value, str):
        return False
    match = _WRITER_IDENTITY.match(value)
    if match is None or match.group(2) != started:
        return False
    if alive:
        try:
            os.kill(int(match.group(1)), 0)
        except ProcessLookupError:
            return False
        except PermissionError:
            return True
        except OSError:
            return False
    return True
CAP_BYTES = 64 * 1024**2
STATUS_BYTES = 4096
SLOTS = 8
CHUNK = 65536
ROLLUP_HOURS = 48          # completed hour buckets kept beside the ring
ROLLUP_TOP_PATHS = 2000    # per-bucket path rows kept; overflow is counted, never silent
ROLLUP_BUCKET_BYTES = 2 * 1024 * 1024  # per-bucket size bound: 2000 x 16 KiB paths would be 32 MiB
ROLLUP_FLUSH_S = 60        # a dirty bucket is written at most this often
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


def _fs_readonly(path: str) -> bool:
    """The volume's own read-only flag, not this user's permission on its root.

    ZestData is mounted read-write while its root directory is not writable by a seat -
    the writes land in subdirectories. Judging by `os.access(path, W_OK)` would drop
    exactly the volume this discovery exists to watch.
    """
    try:
        return bool(os.statvfs(path).f_flag & os.ST_RDONLY)
    except OSError:
        return True


def external_roots(base: str = "/Volumes", *, stat_fn=os.stat, listdir_fn=os.listdir,
                   readonly_fn=_fs_readonly) -> list[str]:
    """Writable mount points under `base`, for volumes ROOTS does not cover (VOLWATCH1).

    ROOTS is frozen so a cutover changes no observed path, so an external volume is added
    only by discovery. A name is accepted as a mount when its device differs from `base`
    - a pathname is not a mount, and a plain directory under /Volumes would otherwise be
    watched as if it were the drive. A read-only volume is skipped: nothing is written to
    it, and fswatch would only report other processes' failures.
    """
    try:
        base_dev = stat_fn(base).st_dev
    except OSError:
        return []
    try:
        names = sorted(listdir_fn(base))
    except OSError:
        return []
    found: list[str] = []
    for name in names:
        path = os.path.join(base, name)
        try:
            info = stat_fn(path)
        except OSError:
            continue
        if info.st_dev == base_dev:
            continue
        if readonly_fn(path):
            continue
        found.append(path)
    return found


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


def _replace_named(root: int, name: str, payload: bytes) -> None:
    """Atomically replace one named file inside the bounded directory (rollup buckets)."""
    fd = _file(root, name + ".next", os.O_WRONLY | os.O_CREAT)
    try:
        os.ftruncate(fd, 0)
        if os.write(fd, payload) != len(payload):
            raise OSError("WRITEWATCH_ROLLUP_SHORT_WRITE")
    finally:
        os.close(fd)
    os.replace(name + ".next", name, src_dir_fd=root, dst_dir_fd=root)


def account_drops(recorder: Recorder, result: object) -> None:
    """A dropped or truncated observation is a gap in the receipt, never a silent loss (SINKGAP1).

    These reach the floor through the same helper as every other loss, so a sink drop at
    t0+60s moves the floor instead of leaving t0's (RoseSquirrel #160879)."""
    dropped = getattr(result, "stream_dropped_bytes", 0)
    if isinstance(dropped, int) and dropped > 0:
        recorder._mark_loss("SINK_DROPPED")
    if getattr(result, "total_truncated", False):
        recorder._mark_loss("SINK_TRUNCATED")
    if getattr(result, "sink_error", None):
        recorder._mark_loss("SINK_ERROR")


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
        with Recorder(self.root, roots=self.roots) as recorder:
            recorder.publish(_utc())
            last = _utc()
            # One bounded discard-until-NUL decoder for the whole session: an over-length
            # frame is one omission however the subprocess chunks it, and its suffix is
            # never read as a path of its own (TealPuma #160793).
            scan, unfinished = frame_scanner()

            def frames_of(stream: str, chunk: bytes) -> list[bytes | None]:
                """Complete records in order; one None for a record over MAX_RECORD. Only stdout carries events."""
                return scan(chunk) if stream == "stdout" else []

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
                held = unfinished()
                if held:
                    # TAILGAP1: the session ended inside a record. Those bytes are an observation we
                    # saw and could not delimit, so they are an omitted observation with a named gap,
                    # never a quiet loss (the writer was killed mid-write: the case that matters).
                    # An over-length frame already counted its omission and is not counted again.
                    recorder.unterminated(held)
            finally:
                recorder.publish(_utc(), alive=False)
        # A planned budget end is a clean session, not a failure; an early exit is not.
        return 0 if result.rc in (0, 128 + 15, 143) or result.timed_out else 1


def fold_prefix_digests(digests: Sequence[bytes | None]) -> str:
    """Bind the ordered slot prefixes, including absent slots, to one fixed-size marker field."""
    aggregate = hashlib.sha256(b"omp-kit.writewatch.slot-prefixes.v1\0")
    for digest in digests:
        aggregate.update(b"\0" if digest is None else b"\1" + digest)
    return aggregate.hexdigest()


class Recorder:
    def __init__(self, root: Path, limit: int = CAP_BYTES, slots: int = SLOTS,
                 roots: Sequence[str] = ()) -> None:
        # The observed root set is published with the status so a reader can see which
        # volumes were watched instead of inferring coverage from the absence of rows.
        self.roots: list[str] = list(roots)
        self.root = root
        self.limit = limit
        self.slots = slots
        self.slot_limit = (limit - 2 * STATUS_BYTES) // slots
        if self.slot_limit <= 0:
            raise ValueError("no writewatch data budget")
        self.directory = self.lock = self.wire = -1
        self.seen = self.recorded = self.omitted = self.evicted_bytes = 0
        self.gaps: set[str] = set()
        # Clearance metadata (TealPuma #160785, RoseSquirrel #160787): the whole-history
        # `gaps` never clear, so every loss also stamps the floor it invalidates. One
        # path does both, so no loss can be reported without moving (or voiding) the
        # floor: `loss_at` is the newest loss instant, and `floor_void` means the stream
        # cannot be ordered at all (a loss with no clock, or a clock that went backwards).
        self.loss_at: dt.datetime | None = None
        self.floor_void = False
        # A loss is pinned to the publication that carries it, never to the previous row's
        # clock: a sink drop or an oversize between two records has no observation instant of
        # its own, and the publication boundary is the conservative side (TealPuma #160877).
        self.loss_pending = False
        self.started: str | None = None
        self.slot = self.size = self.inode = 0
        self.extents: list[tuple[int, int] | None] = [None] * slots
        self.prefix_hashes = [hashlib.sha256() for _ in range(slots)]
        # A bounded hourly rollup beside the ring: the ring holds minutes, the buckets let a
        # 24 h census rest on completed hours instead of on event retention (WRITEROLLUP1).
        self._classes: list | None = None
        self.rollup_hour: str | None = None
        self.rollup_classes: dict[str, list[int]] = {}
        self.rollup_paths: dict[str, list[int]] = {}
        self.rollup_path_bytes = 0
        self.rollup_overflow: dict[str, int] = {"paths": 0, "bytes": 0, "counts": 0}
        self.rollup_dirty = False
        self.rollup_flushed_at = 0.0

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
                    # A prior writer's receipt proves nothing about this process: the floor
                    # cannot be ordered across the boundary, so the floor is void until the
                    # first clocked loss or the first publish re-anchors it at `started`.
                    self._mark_loss("RESTART")
            newest: tuple[int, int] | None = None
            for i in range(self.slots):
                info = _stat(self.directory, _slot(i))
                if info is None:
                    continue
                if info.st_size > self.slot_limit:
                    raise OSError("WRITEWATCH_CAP_BREACH")
                fd = _file(self.directory, _slot(i), os.O_RDONLY)
                try:
                    remaining = info.st_size
                    while remaining:
                        chunk = os.read(fd, min(CHUNK, remaining))
                        if not chunk:
                            raise OSError("WRITEWATCH_PREFIX_SHORT")
                        self.prefix_hashes[i].update(chunk)
                        remaining -= len(chunk)
                    after = os.fstat(fd)
                    if (after.st_dev, after.st_ino, after.st_size, after.st_ctime_ns) != (
                            info.st_dev, info.st_ino, info.st_size, info.st_ctime_ns):
                        raise OSError("WRITEWATCH_PREFIX_CHANGED")
                finally:
                    os.close(fd)
                self.extents[i] = (info.st_ino, info.st_size)
                self._mark_loss("RESTART")
                item = (info.st_mtime_ns, i)
                newest = item if newest is None else max(newest, item)
            if newest is not None:
                self.slot = newest[1]
            self._open_slot()
            if self.size and os.pread(self.wire, 1, self.size - 1) != b"\n":
                self._mark_loss("TORN_TAIL")
                self._rotate(_utc())
        except (OSError, ValueError):
            self.close()
            raise
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    # ---------------------------------------------------------------- hourly rollup
    def _rollup_class(self, path: str) -> str:
        """The declared class for one path; an unreadable registry means undeclared, never dropped."""
        if self._classes is None:
            try:
                self._classes = load_registry(DEFAULT_REGISTRY).get("classes") or []
            except (OSError, ValueError):
                self._classes = []
            except json.JSONDecodeError:
                self._classes = []
        entry = classify(path, self._classes) if self._classes else None
        return entry["id"] if entry else "(undeclared)"

    def _rollup_hour_key(self, now: dt.datetime) -> str:
        return now.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H")

    def _rollup_load(self) -> None:
        """Continue an existing bucket after a restart inside the same hour."""
        if self.rollup_hour is None or self.directory < 0:
            return
        name = f"rollup-{self.rollup_hour}.json"
        info = _stat(self.directory, name)
        if info is None:
            return
        fd = _file(self.directory, name, os.O_RDONLY)
        try:
            data = os.read(fd, min(info.st_size, 32 * 1024 * 1024))
        finally:
            os.close(fd)
        try:
            doc = json.loads(data)
        except ValueError:
            return
        if doc.get("schema_version") != "omp-kit.writewatch-rollup.v1" or doc.get("hour") != self.rollup_hour:
            return
        classes = doc.get("classes")
        paths = doc.get("paths")
        # A bucket whose counts are not numeric is unreadable, not fatal: the observer that owns this hour
        # must stay alive and overwrite it. Keep the empty defaults and name the gap.
        try:
            if isinstance(classes, dict):
                self.rollup_classes = {str(k): [int(v[0]), int(v[1])] for k, v in classes.items()
                                       if isinstance(v, list) and len(v) == 2}
            if isinstance(paths, dict):
                self.rollup_paths = {str(k): [int(v[0]), int(v[1])] for k, v in paths.items()
                                     if isinstance(v, list) and len(v) == 2}
            overflow = doc.get("overflow")
            if isinstance(overflow, dict):
                self.rollup_overflow = {k: int(overflow.get(k) or 0) for k in ("paths", "bytes", "counts")}
        except (ValueError, TypeError):
            self.rollup_classes = {}
            self.rollup_paths = {}
            self.rollup_overflow = {"paths": 0, "bytes": 0, "counts": 0}
            self.gaps.add("ROLLUP_UNAVAILABLE")
        self.rollup_path_bytes = sum(len(k) + 40 for k in self.rollup_paths)

    def _rollup_tick(self, now: dt.datetime, size: int, path: str) -> None:
        hour = self._rollup_hour_key(now)
        if self.rollup_hour != hour:
            if self.rollup_hour is not None:
                self._rollup_flush_safe(force=True)
            self.rollup_hour = hour
            self.rollup_classes = {}
            self.rollup_paths = {}
            self.rollup_path_bytes = 0
            self.rollup_overflow = {"paths": 0, "bytes": 0, "counts": 0}
            self._rollup_load()
        cid = self._rollup_class(path)
        row = self.rollup_classes.setdefault(cid, [0, 0])
        row[0] += max(0, size)
        row[1] += 1
        current = self.rollup_paths.get(path)
        if current is not None:
            current[0] += max(0, size)
            current[1] += 1
        elif (len(self.rollup_paths) < ROLLUP_TOP_PATHS
              and self.rollup_path_bytes + len(path) + 40 <= ROLLUP_BUCKET_BYTES):
            self.rollup_paths[path] = [max(0, size), 1]
            self.rollup_path_bytes += len(path) + 40
        else:
            self.rollup_overflow["paths"] += 1
            self.rollup_overflow["bytes"] += max(0, size)
            self.rollup_overflow["counts"] += 1
        self.rollup_dirty = True

    def _rollup_flush(self, force: bool = False) -> None:
        if not self.rollup_dirty or self.rollup_hour is None or self.directory < 0:
            return
        now = time.monotonic()
        if not force and self.rollup_flushed_at and now - self.rollup_flushed_at < ROLLUP_FLUSH_S:
            return
        doc = {"schema_version": "omp-kit.writewatch-rollup.v1", "hour": self.rollup_hour,
               "classes": self.rollup_classes, "paths": self.rollup_paths,
               "overflow": self.rollup_overflow, "omitted": self.omitted}
        _replace_named(self.directory, f"rollup-{self.rollup_hour}.json",
                       json.dumps(doc, separators=(",", ":")).encode())
        self.rollup_dirty = False
        self.rollup_flushed_at = now
        self._rollup_prune()

    def _rollup_flush_safe(self, force: bool = False) -> None:
        """A bucket write that fails (ENOSPC, EACCES) must not kill the observer session."""
        try:
            self._rollup_flush(force)
        except OSError:
            self.gaps.add("ROLLUP_UNAVAILABLE")

    def _rollup_prune(self) -> None:
        try:
            entries = os.listdir(self.directory)
        except OSError:
            return
        names = sorted(n for n in entries if n.startswith("rollup-") and n.endswith(".json"))
        for name in names[:-ROLLUP_HOURS]:
            try:
                os.unlink(name, dir_fd=self.directory)
            except OSError:
                continue

    def close(self) -> None:
        try:
            self._rollup_flush(force=True)
        except OSError:
            pass
        for key in ("wire", "lock", "directory"):
            fd = getattr(self, key)
            if fd >= 0:
                setattr(self, key, -1)
                os.close(fd)

    def _open_slot(self) -> None:
        self.wire = _file(self.directory, _slot(self.slot), os.O_CREAT | os.O_RDWR | os.O_APPEND)
        info = os.fstat(self.wire)
        self.inode, self.size = info.st_ino, info.st_size
        expected = self.extents[self.slot]
        if (expected is not None and expected != (self.inode, self.size)) or (expected is None and self.size):
            raise OSError("WRITEWATCH_PREFIX_CHANGED")

    def _rotate(self, now: dt.datetime) -> None:
        previous_slot, previous_inode, previous_size = self.slot, self.inode, self.size
        self.extents[previous_slot] = (previous_inode, previous_size)
        os.close(self.wire)
        self.wire = -1
        self.slot = (previous_slot + 1) % self.slots
        self._open_slot()
        if self.size:
            # The recycled slot still held bytes: this rotation is a retention loss. Its
            # invalidation must be PERSISTED before the bytes go - a failed status write may
            # not be followed by a truncate that leaves the previous clean receipt standing
            # (TealPuma #160877, RoseSquirrel #160879). On failure the old slot is reopened
            # and the observation stops; nothing is destroyed and no second writer starts.
            self._mark_loss("RETENTION")
            try:
                self.publish(now)
            except OSError:
                os.close(self.wire)
                self.wire = -1
                self.slot = previous_slot
                self._open_slot()
                self.inode, self.size = previous_inode, previous_size
                raise OSError("WRITEWATCH_ROTATE_UNPROVEN") from None
            os.ftruncate(self.wire, 0)
            self.evicted_bytes += self.size
            self.size = 0
            self.prefix_hashes[self.slot] = hashlib.sha256()

    def _mark_loss(self, name: str) -> None:
        """The one place a loss is recorded: its gap name, and that the floor is owed.

        The floor moves at the next successful publication, which is the earliest instant the
        loss can be proven at; a loss raised while handling a record has no earlier claim than
        the row it arrived with (TealPuma #160877, RoseSquirrel #160879)."""
        self.gaps.add(name)
        self.loss_pending = True

    def _omit(self, reason: str) -> None:
        self.omitted += 1
        self._mark_loss(reason)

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
        now = self._instant(now)
        path, sep, flags = record.rpartition(b" ")
        tokens = set(flags.split(b","))
        if tokens & GAP_FLAGS:
            self._omit("OVERFLOW")
            return
        # fswatch 1.22 FSEvents maps dropped/rescan/root-change events and
        # some ordinary metadata changes to the same PlatformSpecific flag.
        # Keep any known write, but the stream cannot prove gap-free coverage.
        if b"PlatformSpecific" in tokens:
            self._mark_loss("SOURCE_PLATFORM_EVENT")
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
                self._mark_loss("ALLOCATION_UNKNOWN")
        self._rollup_tick(now, size, path.decode("utf-8"))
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
        self.prefix_hashes[self.slot].update(row)
        self.size += len(row)
        self.recorded += 1

    def _instant(self, fallback: dt.datetime) -> dt.datetime:
        """The clock this recorder stamps with: the one passed to it, else the real clock.

        A caller with no clock (the service) must not have its losses stamped from an
        argument that never moves; the seams that inject a clock keep seeing it used."""
        return self.clock() if getattr(self, "clock", None) is not None else fallback
    def _rollup_observe(self, now: dt.datetime) -> None:
        """Mark the current hour as observed even when no event arrived in it.

        Without this a quiet hour has no bucket and a span-based coverage would claim it anyway;
        a bucket per observed hour means a missing hour is a real gap (recorder down)."""
        hour = self._rollup_hour_key(now)
        if self.rollup_hour == hour:
            return
        if self.rollup_hour is not None:
            self._rollup_flush_safe(force=True)
        self.rollup_hour = hour
        self.rollup_classes = {}
        self.rollup_paths = {}
        self.rollup_path_bytes = 0
        self.rollup_overflow = {"paths": 0, "bytes": 0, "counts": 0}
        self._rollup_load()
        self.rollup_dirty = True
        # First observation of a new hour goes through publish(), not record(); a failed bucket write
        # (ENOSPC, EACCES) must name ROLLUP_UNAVAILABLE and keep the observer alive, never raise.
        self._rollup_flush_safe(force=True)

    def publish(self, now: dt.datetime, alive: bool = True) -> None:
        # The marker pins the recorder's observation clock, not fswatch delivery completeness.
        # The instant clock must come first so the rollup hour is the one the receipt stamps.
        now = self._instant(now)
        self._rollup_observe(now)
        at = now.isoformat(timespec="seconds")
        # Compute the candidate state locally: a publication that fails to land must not
        # consume a pending loss or move the floor (TealPuma #160947). Everything below is
        # committed to self only after _replace succeeds, so the retry that actually lands
        # is the one that stamps the floor.
        started = self.started if self.started is not None else at
        loss_at = self.loss_at
        floor_void = self.floor_void
        gaps = set(self.gaps)
        loss_pending = self.loss_pending
        if loss_at is not None and now < loss_at:
            # The loss clock ran ahead of this publish: the two cannot be ordered.
            floor_void = True
        if not alive:
            gaps.add("COLLECTOR_EXIT")
            loss_pending = True
        extents = list(self.extents)
        extents[self.slot] = (self.inode, self.size)
        named_gaps = sorted(gaps)
        # The floor is the newest loss occurrence, not the newest reason: a repeated
        # omission or rotation must move it too. Reads are stamped from the record clock;
        # a loss with no record behind it is pinned to this publication boundary, which is
        # the conservative side. A void floor stays void.
        if loss_pending:
            # The publication boundary is the conservative stamp: it is never earlier than
            # the loss, so the floor can only vouch for less, never for more.
            loss_at = now
        if loss_at is not None and loss_at > now:
            # The loss clock ran ahead of this publish: the two cannot be ordered.
            floor_void = True
        floor_at = loss_at if loss_at is not None else dt.datetime.fromisoformat(started)
        contiguous_from = (None if floor_void or floor_at is None
                           else floor_at.astimezone(dt.timezone.utc).isoformat(timespec="seconds"))
        receipt = {"schema_version": SCHEMA, "source": SOURCE, "at": at,
                   "started": started, "cap_bytes": self.limit, "slots": self.slots, "alive": alive,
                   "active_slot": self.slot, "slot_extents": extents,
                   "slot_prefixes_sha256": fold_prefix_digests(
                       [h.digest() if extent is not None else None for h, extent in zip(self.prefix_hashes, extents)]),
                   "seen": self.seen, "recorded": self.recorded, "omitted": self.omitted,
                   "evicted_bytes": self.evicted_bytes, "gaps": named_gaps,
                   "writer_identity": writer_identity(os.getpid(), started),
                   # `contiguous_from` is the earliest instant this receipt can vouch for: the
                   # last gap, else the first publish. It clears nothing by itself - a reader must
                   # still bind it to a signed prefix receipt and see no gap inside the window.
                   "contiguous_from": contiguous_from, "floor_void": floor_void,
                   "roots": self.roots}
        _replace(self.directory, (json.dumps(receipt, separators=(",", ":")) + "\n").encode())
        self.started = started
        self.extents = extents
        self.loss_at = loss_at
        self.loss_pending = False
        self.floor_void = floor_void
        self._rollup_flush_safe()


def frame_scanner(cap: int = MAX_RECORD):
    """A bounded discard-until-NUL decoder for one stdin frame stream.

    An over-length frame is one omission, and every byte up to its terminating NUL
    belongs to that same frame: the decoder stays in discard mode across chunk
    boundaries, so a split just past the cap can never let the frame's suffix be read
    as a path of its own (TealPuma #160793).

    `feed(chunk)` returns the complete frames in order, None for one over-length frame.
    `unfinished()` is the byte count held inside a frame the stream ended in, or 0 when
    an over-length frame was already counted and must not be counted twice."""
    pending = b""
    discarding = False

    def feed(chunk: bytes) -> list[bytes | None]:
        nonlocal pending, discarding
        data = pending + chunk
        pending = b""
        out: list[bytes | None] = []
        start = 0
        while True:
            end = data.find(b"\0", start)
            if end < 0:
                rest = data[start:]
                if discarding:
                    # Still inside the discarded frame: keep nothing, and keep waiting for
                    # its NUL so the next row is not read as this frame's suffix.
                    pending = b"" if len(rest) > cap else rest
                    return out
                if len(rest) > cap:
                    out.append(None)
                    discarding = True
                    return out
                pending = rest
                return out
            frame = data[start:end]
            start = end + 1
            if discarding:
                discarding = False   # this NUL ended the over-length frame
                continue
            out.append(None if len(frame) > cap else frame)

    def unfinished() -> int:
        return 0 if discarding else len(pending)

    return feed, unfinished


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
                        or value["source"] != SOURCE
                        or not isinstance(value.get("started"), str)
                        or not isinstance(value.get("alive"), bool)
                        or not _valid_writer_identity(value.get("writer_identity"), value["started"], value["alive"])
                        or type(value["slots"]) is not int or not 1 <= value["slots"] <= SLOTS
                        or type(value["cap_bytes"]) is not int
                        or not 2 * STATUS_BYTES < value["cap_bytes"] <= CAP_BYTES
                        or not isinstance(value["alive"], bool)
                        or not isinstance(value["gaps"], list)
                        or any(not isinstance(gap, str) or not gap for gap in value["gaps"])
                        or any(type(value[field]) is not int or value[field] < 0
                               for field in ("seen", "recorded", "omitted", "evicted_bytes"))):
                    raise ValueError("invalid coverage status")
                prefix = value.get("slot_prefixes_sha256")
                if "slot_prefixes_sha256" in value and (not isinstance(prefix, str) or len(prefix) != 64
                        or any(c not in "0123456789abcdef" for c in prefix)):
                    raise ValueError("invalid slot prefix digest")
                at = dt.datetime.fromisoformat(value["at"])
                started = dt.datetime.fromisoformat(value["started"])
                if at.tzinfo is None or started.tzinfo is None or started > at:
                    raise ValueError("invalid coverage interval")
                # Clearance metadata is optional so an older receipt stays readable, but a
                # present value must be a real instant inside [started, at]; anything else is
                # UNKNOWN rather than a floor a reader could vouch for.
                stamps = {}
                for field in ("last_gap_at", "contiguous_from"):
                    if field not in value or value[field] is None:
                        continue
                    stamp = dt.datetime.fromisoformat(value[field]) if isinstance(value[field], str) else None
                    if stamp is None or stamp.tzinfo is None or not started <= stamp <= at:
                        raise ValueError(f"invalid {field}")
                    stamps[field] = stamp
                if len(stamps) == 2 and stamps["last_gap_at"] > stamps["contiguous_from"]:
                    # The newest loss may not sit after the floor it is supposed to be.
                    raise ValueError("last_gap_at after contiguous_from")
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
        # `clear_from` is always present so a consumer never has to guess: None means this
        # receipt carries no proven contiguous floor and cannot clear any window.
        return {**value, "state": state, "state_bytes": size, "clear_from": value.get("contiguous_from")}
    except (OSError, KeyError, TypeError, ValueError) as error:
        return {"schema_version": SCHEMA, "state": "UNKNOWN", "reason": type(error).__name__}


def tick_rows(root: Path, receipt: dict, row: Callable[[str], None], *, max_rows: int = 400_000) -> tuple[int, int, str]:
    """Read the published prefixes newest-first; the caller must discard rows if verification fails.

    Appended bytes are not read, including when a later receipt is already published. Extra
    extent and row-cap evidence is partial, not clearance. A legacy receipt needs the strict
    generation reader instead. This proves recorder bytes, not coverage of a time window.
    """
    expected = receipt.get("slot_prefixes_sha256")
    extents = receipt.get("slot_extents")
    active = receipt.get("active_slot")
    if (not isinstance(expected, str) or not isinstance(extents, list) or not 1 <= len(extents) <= SLOTS
            or type(active) is not int or not 0 <= active < len(extents) or extents[active] is None
            or type(max_rows) is not int or not 0 <= max_rows <= 400_000):
        raise ValueError("invalid pinned writewatch receipt or row limit")
    digests: list[bytes | None] = [None] * len(extents)
    shown = skipped = 0
    capped = False
    directory = _directory(root)
    try:
        for offset in range(len(extents)):
            i = (active - offset) % len(extents)
            name = _slot(i)
            extent = extents[i]
            if extent is None:
                continue
            if (not isinstance(extent, list) or len(extent) != 2
                    or any(type(n) is not int or n < 0 for n in extent) or extent[1] > READ_BYTES):
                raise ValueError("invalid pinned writewatch extent")
            inode, size = extent
            fd = _file(directory, name, os.O_RDONLY)
            with os.fdopen(fd, "rb") as stream:
                info = os.fstat(fd)
                if info.st_ino != inode or info.st_size < size:
                    raise OSError("pinned writewatch slot replaced or truncated")
                data = stream.read(size)
                if len(data) != size:
                    raise OSError("pinned writewatch slot read was short")
            if data and not data.endswith(b"\n"):
                raise ValueError("pinned writewatch slot has a torn final row")
            digests[i] = hashlib.sha256(data).digest()
            end = len(data) - 1
            while end >= 0:
                if shown == max_rows:
                    capped = True
                    break
                start = data.rfind(b"\n", 0, end) + 1
                row(data[start:end].decode("utf-8", "backslashreplace"))
                shown += 1
                end = start - 1
        for i in range(SLOTS):
            current = _stat(directory, _slot(i))
            extent = extents[i] if i < len(extents) else None
            if extent is None:
                skipped += int(current is not None)
            elif current is None or current.st_ino != extent[0] or current.st_size < extent[1]:
                raise OSError("pinned writewatch slot replaced or truncated")
            else:
                skipped += int(current.st_size > extent[1])
    finally:
        os.close(directory)
    digest = fold_prefix_digests(digests)
    if digest != expected:
        raise OSError("pinned writewatch slot prefix digest mismatch")
    return shown, skipped + int(capped), digest


def read_lines(root: Path, matcher: "re.Pattern[str] | None", limit: int, days: int,
               legacy: Path | None = None) -> tuple[int, int]:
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
    # The bounded slots live in <state>/bounded-v1 and the legacy daily TSVs in <state>, so the
    # sibling is the honest default and an explicit path is still honoured (census --legacy).
    legacy = legacy if legacy is not None else root.parent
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


def bounded_top(hours: float, depth: int, root: Path | None = None, legacy: Path | None = None) -> int:
    """Bytes every observed path held at its last event, from the SAME bounded reader as census.

    WATCHTOPLIVE1 (ompkit-o721n): this used to read only the two legacy daily TSVs, so on a live bounded
    journal it printed `0.000 GB ... 0 distinct paths` and exited 0 while the census counted 326,306
    observations - a pressure owner saw a green zero. Now the held-at-last-observation rows come from
    observed_rows, which spans the bounded slots and the legacy TSVs, and the source is named. A journal whose
    history has rolled over or cannot be read is reported as UNKNOWN with a nonzero exit, never as a zero that
    reads healthy; a genuinely quiet window stays rc 0 and says it is known empty.
    """
    root = root if root is not None else Path(os.path.expanduser("~/.local/state/writewatch")) / "bounded-v1"
    legacy = legacy if legacy is not None else root.parent
    now = time.time()
    window = hours * 3600
    held: dict[str, tuple[float, int]] = {}
    rows = 0
    future = 0
    for when, size, path in observed_rows(root, max(1, int(hours // 24) + 1), legacy):
        rows += 1
        # The emitter strips the zone, so a consumer in another offset reads the same row as hours in the
        # future and `now - when` is negative - which a window check happily includes (AmberHeron #149768
        # measured 0 s old in Denver, 7 h in UTC, 3 h future in Honolulu). Exclude anything beyond a small
        # skew and count it, so a window cannot be inflated by a clock the producer never sent.
        if when - now > FUTURE_SKEW_S:
            future += 1
            continue
        if now - when > window:
            continue
        if path not in held or when > held[path][0]:
            held[path] = (when, size)
    status = coverage(root, _utc())
    state = str(status.get("state") or "UNKNOWN")
    # A fresh heartbeat is not a covered window. ADVISORY only says "no gap since this collector started", so a
    # collector two seconds old asked for 24 h answers "nothing happened" about 23:59:58 it never saw
    # (AmberHeron #149795). A quiet claim needs the observed interval to span the requested window.
    started_raw = status.get("started")
    started = None
    if isinstance(started_raw, str):
        try:
            started = dt.datetime.fromisoformat(started_raw.replace("Z", "+00:00")).timestamp()
        except ValueError:
            started = None
    covered = None if started is None else max(0.0, now - started)
    unproven = covered is None or covered < window
    grouped: dict[str, int] = {}
    for path, (_when, size) in held.items():
        key = "/".join(path.split("/")[:depth])
        grouped[key] = grouped.get(key, 0) + size
    print(f"observed writes in the last {hours:g} h: bytes each path held at its last event, grouped to depth {depth}")
    print(f"source: bounded journal slots + legacy daily TSVs ({rows} rows read); collector coverage {state}")
    if future:
        print(f"excluded {future} future-dated row(s) beyond {FUTURE_SKEW_S:g} s: the emitter strips the zone, so "
              f"a consumer in another offset sees them as future")
    for field in ("omitted", "evicted_bytes"):
        value = status.get(field)
        if isinstance(value, int) and value > 0:
            print(f"collector {field}: {value}")
    for gap in (status.get("gaps") or []):
        print(f"collector gap: {gap}")
    gone = sum(1 for _w, size in held.values() if size == -1)
    for key, size in sorted(grouped.items(), key=lambda item: -item[1])[:30]:
        print(f"{size / 1e9:9.3f} GB {key}")
    total = sum(grouped.values()) / 1e9
    if not held:
        print(f"0.000 GB total held by 0 distinct paths; {gone} gone at their last event")
        if future:
            print(f"TOP_CLOCK_SKEW: {future} future-dated row(s) were excluded, so this window cannot be called empty")
            return 2
        if state != "ADVISORY":
            print(f"TOP_COVERAGE_UNKNOWN: collector coverage is {state}, so an empty window is not a quiet window")
            return 2
        if unproven:
            span = "an unreadable span" if covered is None else f"{covered:g} s"
            print(f"TOP_INTERVAL_UNPROVEN: collector coverage is ADVISORY but its observed span is {span} of the "
                  f"{hours:g} h asked, so an empty window is not a quiet window")
            return 2
        print(f"known empty: collector coverage is ADVISORY over the whole {hours:g} h window, so it genuinely "
              f"observed no writes")
        return 0
    print(f"{total:.3f} GB total held by {len(held)} distinct paths; {gone} gone at their last event")
    if state != "ADVISORY":
        print(f"TOP_COVERAGE_UNKNOWN: collector coverage is {state}, so these bytes are not a complete window")
        return 2
    if unproven:
        span = "an unreadable span" if covered is None else f"{covered:g} s"
        print(f"TOP_INTERVAL_UNPROVEN: collector has observed {span} of the {hours:g} h asked; the bytes above "
              f"are real partial evidence, not a complete window")
        return 2
    print("A lost path's earlier bytes are not subtracted; use `coverage` for collector gaps.")
    return 0


def legacy_top(hours: float, depth: int, base: Path | None = None) -> int:
    """DEPRECATED, dated evidence only: the two legacy daily TSVs, ignoring the bounded journal.

    WATCHTOPLIVE1 keeps this reachable so an old receipt can be reproduced, but nothing dispatches to it: the
    `top` command runs bounded_top() above, and this output is labelled with its source so it cannot be mistaken for
    the live census.
    """
    day = _utc().date()
    held: dict[str, tuple[float, int]] = {}
    base = base if base is not None else Path(os.path.expanduser("~/.local/state/writewatch"))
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
            if path not in held or when > held[path][0]:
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


REGISTRY_SCHEMA = "omp-kit.writewatch-producers.v1"
DEFAULT_REGISTRY = Path(__file__).resolve().parent / "writewatch-producers.json"


def observed_rows(root: Path, days: int, legacy: Path | None = None) -> Iterator[tuple[float, int, str]]:
    """Parsed (epoch, size, path) rows across the bounded slots and the legacy daily TSVs.

    Rows carry no ordering guarantee - the observer's slots are read by index while it rotates
    through them by mtime - so no caller may assume the last row for a path is the newest one;
    the census keeps the greatest timestamp instead. A size of -1 means the path was gone at
    its last event.
    """
    day = _utc().date()
    names: list[Path] = []
    try:
        directory = _directory(root)
        try:
            for i in range(SLOTS):
                if _stat(directory, _slot(i)) is not None:
                    names.append(root / _slot(i))
        finally:
            os.close(directory)
    except OSError:
        pass
    legacy = legacy if legacy is not None else root.parent
    # Offsets 0..days cover today and `days` earlier day-files, so a window that starts inside
    # yesterday still reads yesterday's file (WRITECENSUS1 review F2).
    for offset in range(max(1, int(days)) + 1):
        candidate = legacy / f"{(day - dt.timedelta(days=offset)).isoformat()}.tsv"
        try:
            if candidate.is_file():
                names.append(candidate)
        except OSError:
            continue
    for name in names:
        try:
            total = name.stat().st_size
            with name.open("rb") as stream:
                stream.seek(max(0, total - READ_BYTES))
                data = stream.read(READ_BYTES)
        except OSError:
            continue
        for row in data.splitlines():
            fields = row.split(b"\t", 3)
            if len(fields) != 4:
                continue
            try:
                when = dt.datetime.fromisoformat(fields[0].decode()).timestamp()
                size = int(fields[1])
                path = fields[3].decode("utf-8", "backslashreplace")
            except (ValueError, UnicodeDecodeError):
                continue
            yield when, size, path


def load_registry(path: Path) -> dict:
    """A declared-producer registry, refused rather than guessed when it is not v1-shaped."""
    value = json.loads(path.read_text("utf-8"))
    if value.get("schema_version") != REGISTRY_SCHEMA: raise ValueError("REGISTRY_SCHEMA_UNSUPPORTED")
    classes = value.get("classes")
    if not isinstance(classes, list): raise ValueError("REGISTRY_CLASSES_MISSING")
    if any("${HOME}/" in (e.get("rules") or []) for e in classes[:-1]): raise ValueError("REGISTRY_RESIDUAL_NOT_LAST")
    return value


def _resolved(rule: str) -> str:
    """A registry rule may name the user home as ${HOME}; a machine path is never assumed."""
    return rule.replace("${HOME}", os.path.expanduser("~"))


def classify(path: str, classes: list) -> dict | None:
    """First declared rule matches; None means undeclared. A rule is a prefix, a leading `*`
    matches a file tail, and a `*` component matches one directory level."""
    for entry in classes:
        for rule in entry.get("rules") or []:
            resolved = _resolved(rule)
            if resolved.startswith("*"):
                if path.endswith(resolved[1:]):
                    return entry
            elif "*" in resolved:
                pattern = re.escape(resolved).replace(r"\*", "[^/]*")
                if re.match(pattern, path):
                    return entry
            elif path.startswith(resolved):
                return entry
    return None


COLD_MARKER = ".omp-cold"
UNLINKED_BUDGET_BYTES = 2 * 1024**3


def _parse_unlinked(text: str) -> list[dict]:
    """Rows from `lsof +L1 -F pcsn`: one entry per descriptor with a size."""
    entries: list[dict] = []
    pid = command = name = None
    size = None

    def flush() -> None:
        nonlocal size, name
        if pid is not None and size is not None:
            entries.append({"pid": pid, "command": command or "", "size": size, "name": name or ""})
        size = name = None

    for line in text.splitlines():
        if not line:
            continue
        tag, value = line[0], line[1:]
        if tag == "p":
            flush()
            pid, command = value, None
        elif tag == "c":
            command = value
        elif tag == "f":
            flush()
        elif tag == "s":
            try:
                size = int(value)
            except ValueError:
                size = None
        elif tag == "n":
            name = value
    flush()
    return entries


def scan_unlinked(timeout_s: float = 20.0, runner=None) -> dict:
    """Deleted-but-open allocations per process (UNLINKED1).

    A path-based census cannot see a file with no name left, so this is the one bucket
    that must come from the kernel: `lsof +L1` lists every descriptor whose link count
    is zero. Compaction in a resident seat produces exactly one such file per process
    (RoseSquirrel's isolated control), so the class is named rather than left in "other".

    A scan that times out, cannot spawn or cannot parse is UNAVAILABLE - never zero.
    "No rows" and "no answer" must not look the same, which is how a leak hides.
    """
    run = runner or _default_unlinked_runner
    try:
        text = run(timeout_s)
    except Exception as error:  # noqa: BLE001 - any failure is "no answer", reported as such
        return {"status": "UNAVAILABLE", "reason": type(error).__name__,
                "session_cold_bytes": None, "other_bytes": None,
                "budget_bytes": UNLINKED_BUDGET_BYTES, "processes": []}
    per: dict[tuple[str, str, str], int] = {}
    for entry in _parse_unlinked(text):
        kind = "session-cold" if COLD_MARKER in entry["name"] else "unlinked-other"
        key = (entry["pid"], entry["command"], kind)
        per[key] = per.get(key, 0) + max(0, entry["size"])
    processes = [{"pid": pid, "command": command, "kind": kind, "bytes": size}
                 for (pid, command, kind), size in per.items()]
    processes.sort(key=lambda row: -row["bytes"])
    cold = sum(row["bytes"] for row in processes if row["kind"] == "session-cold")
    other = sum(row["bytes"] for row in processes if row["kind"] == "unlinked-other")
    return {"status": "OK", "session_cold_bytes": cold, "other_bytes": other,
            "budget_bytes": UNLINKED_BUDGET_BYTES, "processes": processes[:20]}


def _default_unlinked_runner(timeout_s: float) -> str:
    # One bounded spawn through the kitlib primitive: its own deadline, process-group
    # cancel and output cap (kitlib-range refuses a hand-rolled subprocess here).
    completed = bounded_run(["lsof", "+L1", "-F", "pcsn", "-n", "-P"], deadline_s=timeout_s)
    if completed.timed_out:
        raise RuntimeError("lsof deadline exceeded")
    # lsof exits 1 when nothing matches, which is an empty answer rather than a failure.
    if completed.rc not in (0, 1):
        raise RuntimeError(f"lsof exited {completed.rc}")
    return completed.stdout.decode("utf-8", "replace")
def read_rollups(root: Path, hours: float, now: float | None = None) -> dict:
    """Completed-hour buckets inside the window: census knowledge that outlives event retention.

    A bucket whose hour has not ended is the live ring's job, so only completed hours are merged
    here; an unreadable bucket is counted, never silently skipped."""
    now = time.time() if now is None else now
    cutoff = now - hours * 3600
    out = {"hours": [], "classes": {}, "paths": {}, "overflow_paths": 0,
           "overflow_bytes": 0, "omitted": 0, "unreadable": 0}
    try:
        directory = _directory(root)
    except OSError:
        return out
    try:
        names = sorted(n for n in os.listdir(directory) if n.startswith("rollup-") and n.endswith(".json"))
        for name in names:
            hour = name[len("rollup-"):-len(".json")]
            try:
                start = dt.datetime.strptime(hour, "%Y-%m-%dT%H").replace(tzinfo=dt.timezone.utc).timestamp()
            except ValueError:
                out["unreadable"] += 1
                continue
            if start + 3600 > now or start < cutoff - 3600:
                continue
            try:
                info = _stat(directory, name)
                if info is None:
                    raise OSError("bucket vanished")
                fd = _file(directory, name, os.O_RDONLY)
                try:
                    data = os.read(fd, min(info.st_size, 32 * 1024 * 1024))
                finally:
                    os.close(fd)
            except OSError:
                # One unreadable or foreign bucket is counted, never fatal to the whole census.
                out["unreadable"] += 1
                continue
            try:
                doc = json.loads(data)
            except ValueError:
                out["unreadable"] += 1
                continue
            if doc.get("schema_version") != "omp-kit.writewatch-rollup.v1" or doc.get("hour") != hour:
                out["unreadable"] += 1
                continue
            out["hours"].append(hour)
            for cid, row in (doc.get("classes") or {}).items():
                if isinstance(row, list) and len(row) == 2:
                    acc = out["classes"].setdefault(str(cid), [0, 0])
                    acc[0] += int(row[0])
                    acc[1] += int(row[1])
            for path, row in (doc.get("paths") or {}).items():
                if isinstance(row, list) and len(row) == 2:
                    acc = out["paths"].setdefault(str(path), [0, 0])
                    acc[0] += int(row[0])
                    acc[1] += int(row[1])
            overflow = doc.get("overflow") or {}
            out["overflow_paths"] += int(overflow.get("paths") or 0)
            out["overflow_bytes"] += int(overflow.get("bytes") or 0)
            out["omitted"] += int(doc.get("omitted") or 0)
    finally:
        os.close(directory)
    out["hours"].sort()
    return out


def census(root: Path, registry_path: Path, hours: float, top_n: int, legacy: Path | None = None) -> int:
    registry = load_registry(registry_path)
    classes = registry["classes"]
    window = hours * 3600
    now = time.time()
    buckets = read_rollups(root, hours, now)
    covered_hours = set(buckets["hours"])
    held: dict[str, tuple[float, int]] = {}
    volume: dict[str, int] = {}
    counts: dict[str, int] = {}
    events = 0
    first = last = None
    for when, size, path in observed_rows(root, int(hours // 24) + 2, legacy):
        if now - when > window:
            continue
        if dt.datetime.fromtimestamp(when, dt.timezone.utc).strftime("%Y-%m-%dT%H") in covered_hours:
            # The completed bucket is authoritative for that hour; counting the same rows
            # again from the ring would double every number (WRITEROLLUP1).
            continue
        events += 1
        # Greatest timestamp wins: the reader iterates slots by index and day-files ascending,
        # so "last row seen" is not "last written" (WRITECENSUS1 review F1).
        if path not in held or when > held[path][0]:
            held[path] = (when, size)
        volume[path] = volume.get(path, 0) + max(0, size)
        # Count the events per path, not just the sum: `volume` adds the file's size at each
        # write, so 23 rewrites of a 10 GB file read as 226 GB. Without the count a reader
        # cannot tell a big file from a busy small one, and I published exactly that mistake
        # (self-description fix on CENSUSWINDOW1, ompkit-syw53 comment 39650).
        counts[path] = counts.get(path, 0) + 1
        first = when if first is None or when < first else first
        last = when if last is None or when > last else last
    by_class: dict[str, dict] = {}
    undeclared_bytes, undeclared_paths = 0, 0
    for path, (_when, size) in held.items():
        entry = classify(path, classes)
        # A residual class labels a path without claiming an owner (`declared: false`), so its
        # bytes still count as undeclared; otherwise a `${HOME}/` catch-all would silence the
        # verdict on every live run (WRITECENSUS1 review F4).
        silences = bool(entry) and entry.get("declared", True)
        key = entry["id"] if entry else "(undeclared)"
        row = by_class.setdefault(key, {"id": key, "owner": entry.get("owner") if entry else None,
                                        "lifecycle": entry.get("lifecycle") if entry else None,
                                        # A residual class still carries the budget its producer table
                                        # declares; `declared: false` only decides whether its bytes
                                        # count as undeclared (WRITECENSUS1 review, residual budgets).
                                        "budget_bytes": entry.get("budget_bytes") if entry else None,
                                        "volume_budget_bytes": entry.get("volume_budget_bytes") if entry else None,
                                        # Churn paths are reported per class so an over-volume row names the
                                        # file that trips it instead of only the class it was filed under.
                                        "top_paths": [],
                                        "counts_as_undeclared": not silences,
                                        "bytes": 0, "volume": 0, "paths": 0})
        row["bytes"] += max(0, size)
        row["volume"] += volume.get(path, 0)
        row["top_paths"].append({"path": path, "volume": volume.get(path, 0),
                                 "events": counts.get(path, 0)})
        row["paths"] += 1
        if not silences:
            undeclared_bytes += max(0, size)
            undeclared_paths += 1
    bucket_events = sum(count for _bytes, count in buckets["classes"].values())
    for cid, (bucket_bytes, _count) in buckets["classes"].items():
        entry = next((c for c in classes if c.get("id") == cid), None)
        silences = bool(entry) and entry.get("declared", True)
        row = by_class.setdefault(cid, {"id": cid, "owner": entry.get("owner") if entry else None,
                                        "lifecycle": entry.get("lifecycle") if entry else None,
                                        "budget_bytes": entry.get("budget_bytes") if entry else None,
                                        "volume_budget_bytes": entry.get("volume_budget_bytes") if entry else None,
                                        "top_paths": [],
                                        "counts_as_undeclared": not silences,
                                        "bytes": 0, "volume": 0, "paths": 0})
        row["bytes"] += bucket_bytes
        row["volume"] += bucket_bytes
        if not silences:
            undeclared_bytes += bucket_bytes
    events += bucket_events
    live_first, live_last = first, last
    live_hours = (0.0 if live_first is None or live_last is None or live_last <= live_first
                  else (live_last - live_first) / 3600)
    bucket_from = bucket_to = None
    if buckets["hours"]:
        bucket_from = dt.datetime.strptime(buckets["hours"][0], "%Y-%m-%dT%H")\
            .replace(tzinfo=dt.timezone.utc).timestamp()
        bucket_to = dt.datetime.strptime(buckets["hours"][-1], "%Y-%m-%dT%H")\
            .replace(tzinfo=dt.timezone.utc).timestamp() + 3600
        first = bucket_from if first is None or bucket_from < first else first
        last = bucket_to if last is None or bucket_to > last else last
    covered_number = 0.0 if first is None else len(buckets["hours"]) + live_hours
    budget = int(registry.get("undeclared_budget_bytes") or 0)
    over = [row["id"] for row in by_class.values()
            if row["budget_bytes"] and row["bytes"] > row["budget_bytes"]]
    over_volume = [row["id"] for row in by_class.values()
                   if row["volume_budget_bytes"] and row["volume"] > row["volume_budget_bytes"]]
    state = ("UNDECLARED" if undeclared_bytes > budget else
             "OVER_BUDGET" if over else
             "OVER_VOLUME" if over_volume else "OK")
    for row in by_class.values():
        row["top_paths"] = sorted(row["top_paths"], key=lambda item: -item["volume"])[:3]
        # `volume` sums the file's allocated size on every observed event, so it is an
        # event-weighted churn proxy, not bytes written, growth or reclaim (TealPuma #160702:
        # two 1-byte pwrites to a 65,536-byte file read 131,072). `rewrite_bytes` is the
        # honest name; `volume` stays as a one-release alias for existing readers.
        row["rewrite_bytes"] = row["volume"]
    rows = sorted(by_class.values(), key=lambda item: -item["bytes"])
    # One bounded ordering serves both held fields: the real census sees ~176k distinct
    # paths, so sorting the whole map twice for the same bound is wasted work (TealPuma #160753).
    depth = max(1, top_n)
    top_held = sorted(held.items(), key=lambda item: -item[1][1])[:depth]
    result = {
        "schema_version": "omp-kit.write-census.v1",
        "window_hours": hours, "events": events,
        # With rollup buckets the path list is the per-hour top-N, so the union is a lower bound.
        "distinct_paths": len(set(held) | set(buckets["paths"])),
        "distinct_paths_partial": bool(buckets["hours"]),
        # The read is bounded to each file's tail, so the covered span is what the verdict
        # actually rests on and is reported rather than assumed (WRITECENSUS1 review F3).
        "covered_from": first, "covered_to": last,
        "covered_hours": (None if first is None
                          else round(len(buckets["hours"]) + live_hours, 3)),
        "clearance": ("FULL" if (len(buckets["hours"]) >= max(1, int(hours) - 1)
                                 or covered_number >= hours * 0.9) else "PARTIAL"),
        "window_gap_hours": round(max(0.0, hours - covered_number), 3),
        "undeclared_bytes": undeclared_bytes, "undeclared_paths": undeclared_paths,
        "undeclared_budget_bytes": budget, "over_budget": over,
        "over_volume": over_volume, "state": state,
        "classes": rows,
        # `top` rows stay exactly {path, bytes}: the chief tick validates them with a
        # strict schema (ceo_tick.py _ST_CENSUS_TOP) that rejects an extra key, and a
        # measured breach must not become UNKNOWN over a reporting field (TealPuma #160733).
        "top": [{"path": path, "bytes": max(0, size)} for path, (_when, size) in top_held],
        # Per-path event counts for the held rows live beside `top` instead of inside it.
        "top_event_counts": {path: counts.get(path, 0) for path, (_when, size) in top_held},
        # `bytes` in top_volume is a REWRITE PROXY: the file's size at each write, summed.
        # `events` is what makes that legible, so a reader never has to infer it.
        # `bytes` here is the same rewrite proxy under its honest name; `rewrite_bytes`
        # repeats it and `bytes` stays for the one-release alias window.
        "top_volume": [{"path": path, "bytes": total, "rewrite_bytes": total,
                        "events": counts.get(path, 0)}
                       for path, total in
                       sorted(volume.items(), key=lambda item: -item[1])[:depth]],
        "rollup_hours": len(buckets["hours"]), "rollup_from": bucket_from, "rollup_to": bucket_to,
        "rollup_gap_hours": (0.0 if not buckets["hours"] else
                             round(max(0.0, (bucket_to - bucket_from) / 3600 - len(buckets["hours"])), 3)),
        "rollup_events": bucket_events, "rollup_dropped_paths": buckets["overflow_paths"],
        "rollup_dropped_bytes": buckets["overflow_bytes"], "rollup_unreadable": buckets["unreadable"],
        "rollup_omitted": buckets["omitted"],
        "top_rollup": [{"path": path, "bytes": max(0, value[0])} for path, value in
                       sorted(buckets["paths"].items(), key=lambda item: -item[1][0])[:max(1, top_n)]],
    }
    return result


def print_census(result: dict) -> None:
    print(f"write census: last {result['window_hours']:g} h asked, {result['events']} events over "
          f"{'at least ' if result.get('distinct_paths_partial') else ''}{result['distinct_paths']} distinct paths")
    print(f"clearance: {result.get('clearance', 'UNKNOWN')} ({result.get('window_gap_hours', 'unknown')} h of the "
          f"{result['window_hours']:g} h request not covered)")
    if result.get("covered_from") is not None:
        start = dt.datetime.fromtimestamp(result["covered_from"], dt.timezone.utc).strftime("%Y-%m-%dT%H:%MZ")
        end = dt.datetime.fromtimestamp(result["covered_to"], dt.timezone.utc).strftime("%Y-%m-%dT%H:%MZ")
        print(f"covered {start}..{end} ({result['covered_hours']:g} h of the window actually read; "
              f"each file's last {READ_BYTES // 1024**2} MiB only)")
    print(f"{'class':<20}{'owner':<24}{'held':>10}{'written':>12}{'paths':>8}  budget  status")
    for row in result["classes"]:
        budget = "--" if not row["budget_bytes"] else f"{row['budget_bytes'] / 1e9:.1f}G"
        status = ("OVER" if row["id"] in result["over_budget"] else
                  "CHURN" if row["id"] in result.get("over_volume", []) else
                  "UNDECL" if row.get("counts_as_undeclared") else "ok")
        print(f"{row['id']:<20}{(row['owner'] or 'undeclared'):<24}"
              f"{row['bytes'] / 1e9:>8.3f}GB{row.get('rewrite_bytes', row['volume']) / 1e9:>10.3f}GB"
              f"{row['paths']:>8}  {budget:>6}  {status}")
    for row in result["classes"]:
        if row["id"] in result.get("over_volume", []) and row.get("top_paths"):
            top = row["top_paths"][0]
            print(f"churn in {row['id']}: top path is {top['volume'] / 1e9:.2f} GB by rewrite proxy "
                  f"from {top['events']} events: {top['path']}")
    if result["undeclared_paths"]:
        print(f"UNDECLARED: {result['undeclared_paths']} path(s), {result['undeclared_bytes'] / 1e9:.3f} GB "
              f"held by paths no class claims (budget {result['undeclared_budget_bytes'] / 1e9:.1f} GB); "
              f"residual classes are labelled above and still counted here")
    print("top paths held at their last event:")
    held_events = result.get("top_event_counts") or {}
    for item in result["top"][:10]:
        print(f"{item['bytes'] / 1e9:>10.3f} GB held  {held_events.get(item['path'], 0):>7} events  {item['path']}")
    print("top paths by rewrite volume (the file's size summed over every observed write, so a "
          "rewritten file counts each time; the count is shown per path):")
    for item in result.get("top_volume", [])[:10]:
        print(f"{item['bytes'] / 1e9:>10.3f} GB rewritten {item.get('events', 0):>7} events  {item['path']}")
    unlinked = result.get("unlinked") or {}
    if unlinked.get("status") == "OK":
        print(f"deleted-but-open: {unlinked['session_cold_bytes'] / 1e9:.3f} GB in session-cold files, "
              f"{unlinked['other_bytes'] / 1e9:.3f} GB in other unlinked files "
              f"(budget {unlinked['budget_bytes'] / 1e9:.1f} GB); no path can show these")
        for row in unlinked["processes"][:8]:
            print(f"{row['bytes'] / 1e9:>10.3f} GB  pid {row['pid']:<8}{row['kind']:<14}{row['command'][:28]}")
    else:
        print(f"deleted-but-open: UNAVAILABLE ({unlinked.get('reason', 'not scanned')}) - this is not zero")
    if result.get("rollup_hours"):
        print(f"rollup: {result['rollup_hours']} completed hour bucket(s) merged; "
              f"{result.get('rollup_dropped_paths', 0)} path(s) beyond the per-bucket cap "
              f"({result.get('rollup_dropped_bytes', 0)} B), {result.get('rollup_unreadable', 0)} unreadable bucket(s)")
    print(f"state: {result['state']}")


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
    census_cmd = commands.add_parser("census", help="Bytes per declared producer class, undeclared paths named")
    census_cmd.add_argument("hours", nargs="?", type=float, default=24.0)
    census_cmd.add_argument("--registry", type=Path, default=DEFAULT_REGISTRY)
    census_cmd.add_argument("--legacy", type=Path, default=None,
                            help="Directory of legacy daily TSVs; default is the state root's parent")
    census_cmd.add_argument("--top", type=int, default=15)
    census_cmd.add_argument("--unlinked-timeout", type=float, default=20.0,
                            help="Seconds the deleted-but-open scan may take before it reports UNAVAILABLE")
    census_cmd.add_argument("--json", action="store_true", help="Emit the census JSON instead of the table")
    census_cmd.add_argument("--require-clearance", action="store_true",
                            help="Exit 5 unless the read covers the requested window (clearance FULL)")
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
    if args.command == "census":
        try:
            result = census(args.state, args.registry, max(0.1, args.hours), max(1, args.top), args.legacy)
            # UNLINKED1: a file with no name left cannot appear in any path-based row, so the
            # deleted-but-open bucket is scanned once here and reported beside the classes.
            result["unlinked"] = scan_unlinked(max(1.0, args.unlinked_timeout))
        except (OSError, ValueError, KeyError) as error:
            print(f"writewatch: {error}", file=sys.stderr)
            return 1
        if args.json:
            print(json.dumps(result, separators=(",", ":")))
        else:
            print_census(result)
        rc = {"OK": 0, "UNDECLARED": 3, "OVER_BUDGET": 4, "OVER_VOLUME": 4}[result["state"]]
        if args.require_clearance and rc == 0 and result.get("clearance") != "FULL":
            return 5
        return rc
    if args.command in ("top", "tail", "grep"):
        if args.command == "top":
            return bounded_top(args.hours, max(1, args.depth), args.state, args.state.parent)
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
            return Session(args.state, fswatch=args.fswatch,
                           roots=args.roots or (ROOTS + external_roots()),
                           budget=max(0.5, args.budget), grace=max(0.05, args.grace),
                           sink_queue_bytes=args.sink_queue_bytes).run()
        run(args.state, sys.stdin.buffer)
    except (OSError, ValueError) as error:
        print(f"writewatch: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

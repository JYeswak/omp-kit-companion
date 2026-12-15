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
import hashlib
import json
import os
from pathlib import Path
import re
import select
import stat
import struct
import sys
import time
from typing import BinaryIO
import uuid

from kitlib_run import run as bounded_run  # type: ignore[reportMissingImports]  # noqa: E402

SCHEMA = "omp-kit.writewatch.v1"
SOURCE = "fswatch-path-observations"
CAP_BYTES = 64 * 1024**2
STATUS_BYTES = 4096
SLOTS = 8
CHUNK = 65536
MAX_RECORD = 16384
HEARTBEAT_S = 5
FUTURE_SKEW_S = 300.0  # rows dated further ahead than this are clock skew, not activity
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


def _open_sample(entry: dict) -> int:
    """Pin the named mount before descent. Never fall back to a directory under /Volumes."""
    import ctypes

    mount = entry["mount"]
    if sys.platform != "darwin" or not os.path.ismount(mount):
        raise OSError("VOLUME_NOT_MOUNTED")
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    fd = os.open(mount, flags)
    try:
        device = os.fstat(fd).st_dev
        # Darwin attr.h: ATTR_VOL_INFO | ATTR_VOL_UUID; 4-byte length then uuid_t.
        request = (ctypes.c_uint32 * 6)(5, 0, 0x80040000, 0, 0, 0)
        payload = ctypes.create_string_buffer(20)
        if (ctypes.CDLL(None).fgetattrlist(fd, request, payload, len(payload), 0) != 0
                or payload.raw[4:] != uuid.UUID(entry["uuid"]).bytes
                or device == os.stat("/Volumes").st_dev):
            raise OSError("VOLUME_IDENTITY_MISMATCH")
        for component in entry["directory"].split("/"):
            child = os.open(component, flags, dir_fd=fd)
            os.close(fd)
            fd = child
            if os.fstat(fd).st_dev != device:
                raise OSError("VOLUME_CROSSED_MOUNT")
        return fd
    except BaseException:
        os.close(fd)
        raise


def _sample_files(fd: int, limit: int = 512) -> dict[str, os.stat_result]:
    files = {}
    with os.scandir(fd) as entries:
        for index, item in enumerate(entries):
            if index >= limit:
                raise OverflowError("VOLUME_DIRECTORY_LIMIT")
            if item.is_file(follow_symlinks=False):
                files[item.name] = item.stat(follow_symlinks=False)
    return files


def _private_sample(fd: int, files: dict[str, os.stat_result]) -> dict:
    """Snapshot only. Never infer exclusive or reclaimable bytes from st_blocks."""
    result = {"allocated_bytes": sum(s.st_blocks * 512 for s in files.values()),
              "known_private_bytes": 0, "unknown_files": len(files)}
    if sys.platform != "darwin" or not files:
        return result
    import ctypes

    # Darwin attr.h: returned bitmap, file ID, link count, extended private size.
    # getattrlistat pins the directory; FSOPT_NOFOLLOW | FSOPT_ATTR_CMN_EXTENDED.
    query = ctypes.CDLL(None).getattrlistat
    request = (ctypes.c_uint32 * 6)(5, 0x82000000, 0, 0, 1, 8)
    response = struct.Struct("=6IQIq")
    buf = ctypes.create_string_buffer(response.size)
    for name, item in files.items():
        if item.st_nlink != 1 or query(fd, os.fsencode(name), request, buf, len(buf), 0x21):
            continue
        length, common, _, _, filebits, ext, inode, links, private = response.unpack(buf.raw)
        if (length == len(buf) and common & 0x02000000 and filebits & 1 and ext & 8
                and links == 1 and inode == item.st_ino and private >= 0):
            result["known_private_bytes"] += private
            result["unknown_files"] -= 1
    return result


def _scope_id(entries: list[dict]) -> str:
    return hashlib.sha256(json.dumps(entries, sort_keys=True).encode()).hexdigest()


class VolumeSampler:
    """Sample bounded leaf directories; even a successful sample misses transient writes."""

    def __init__(self, entries: list[dict]) -> None:
        self.entries = entries
        self.previous: dict[str, dict[str, os.stat_result]] = {}
        self.generation = uuid.uuid4().hex
        self.receipt = {"registry": _scope_id(entries), "generation": self.generation,
                        "monitor": "directory-sample", "roots": {}, "snapshots": {}}

    def observe(self, recorder: Recorder, now: dt.datetime) -> None:
        recorder.gaps.add("VOLUME_SAMPLED")
        roots = self.receipt["roots"]
        for entry in self.entries:
            key = entry["id"]
            try:
                fd = _open_sample(entry)
                try:
                    info = os.fstat(fd)
                    identity = [info.st_dev, info.st_ino]
                    if key in roots and roots[key] != identity:
                        raise OSError("VOLUME_REPLACED")
                    files = _sample_files(fd)
                    self.receipt["snapshots"][key] = _private_sample(fd, files)
                finally:
                    os.close(fd)
            except (OSError, OverflowError):
                recorder.gaps.add("VOLUME_UNAVAILABLE")
                self.receipt["snapshots"].pop(key, None)
                roots[key] = None  # Latch the loss until a fresh session, even if the disk returns.
                continue
            roots[key] = identity
            prior = self.previous.get(key)
            self.previous[key] = files
            if prior is None:
                continue
            base = Path(entry["mount"]) / entry["directory"]
            for name, current in files.items():
                old = prior.get(name)
                if old and (old.st_ino, old.st_ctime_ns, old.st_size, old.st_blocks) == (
                        current.st_ino, current.st_ctime_ns, current.st_size, current.st_blocks):
                    continue
                recorder.sample(base / name, current.st_blocks * 512, self.generation, now)
            for name in prior.keys() - files.keys():
                recorder.sample(base / name, -1, self.generation, now)


class Session:
    """One bounded collection session over fswatch, run through kitlib_run.run.

    `run` owns the child's process group and ends it at the session budget, so this module
    never spawns, never signals a pid and never matches a process by name. A supervisor
    (launchd) starts the next session; each start marks RESTART in the receipt.
    """

    def __init__(self, root: Path, *, fswatch: str = FSWATCH, roots: Sequence[str] = ROOTS,
                 budget: float = SESSION_S, grace: float = CHILD_GRACE_S,
                 sink_queue_bytes: int | None = None, volumes: Sequence[dict] = ()) -> None:
        self.root = root
        self.fswatch = fswatch
        self.roots = list(roots)
        self.budget = budget
        self.grace = grace
        self.sink_queue_bytes = sink_queue_bytes
        self.volumes = volumes

    def argv(self) -> list[str]:
        # Flags first: the Linux event root is "-", which would read as a flag anywhere later.
        # -0 is not cosmetic: frames_of splits the stream on NUL, so a newline-delimited stream would
        # never complete a record (FRAMING1). -x prints the event flags; fswatch 1.22 has no
        # --print-flags and rejects the whole invocation with it.
        return [self.fswatch, "-0", "--allow-overflow", "-x", "--event-flag-separator=,",
                *(["--fire-idle-event"] if self.volumes else []), *self.roots, "-"]

    def run(self) -> int:
        self.root = _own_root(self.root)
        with Recorder(self.root) as recorder:
            recorder.start_sampling(self.volumes)
            recorder.heartbeat(_utc())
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
                    recorder.heartbeat(now)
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
                recorder.heartbeat(_utc(), alive=False)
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
        self.volume_sampler: VolumeSampler | None = None
        self.slot_hashes = {}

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
            self.slot_hashes.pop(self.slot, None)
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

    def start_sampling(self, entries: Sequence[dict]) -> None:
        if entries:
            self.volume_sampler = VolumeSampler(list(entries))

    def heartbeat(self, now: dt.datetime, alive: bool = True) -> None:
        if self.volume_sampler:
            self.volume_sampler.observe(self, now)
        self.publish(now, alive)

    def record(self, record: bytes, now: dt.datetime) -> None:
        if record.endswith(b" NoOp"):
            return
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
        self._append(now, size, flags, path)

    def sample(self, path: Path, size: int, generation: str, now: dt.datetime) -> None:
        self.seen += 1
        try:
            encoded = str(path).encode("utf-8")
        except UnicodeEncodeError:
            self._omit("AMBIGUOUS_PATH")
            return
        if any(c in encoded for c in (b"\r", b"\n", b"\t")):
            self._omit("AMBIGUOUS_PATH")
            return
        self._append(now, size, b"Sample:" + generation.encode(), encoded)

    def _append(self, now: dt.datetime, size: int, flags: bytes, path: bytes) -> None:
        clock = (now.isoformat(timespec="microseconds") if flags.startswith(b"Sample:")
                 else now.astimezone().replace(tzinfo=None).isoformat(timespec="seconds")).encode()
        row = b"\t".join((clock, str(size).encode(), flags, path)) + b"\n"
        if len(row) > self.slot_limit:
            self._omit("RECORD_OVER_CAP")
            return
        if not self.fits(len(row)):
            self._rotate(now)
        if os.write(self.wire, row) != len(row):
            os.ftruncate(self.wire, self.size)
            raise OSError("WRITEWATCH_SHORT_WRITE")
        if self.slot in self.slot_hashes:
            self.slot_hashes[self.slot].update(row)
        self.size += len(row)
        self.recorded += 1

    def _seal_slots(self) -> dict:
        # A ring slot can be truncated and regrown on the same inode. Hash existing bytes
        # once on enrollment, then extend the digest on append and discard it on rotation.
        for i, extent in enumerate(self.extents):
            if extent is None or i in self.slot_hashes:
                continue
            fd = _file(self.directory, _slot(i), os.O_RDONLY)
            try:
                digest = hashlib.sha256()
                remaining = extent[1]
                while remaining:
                    chunk = os.read(fd, min(CHUNK, remaining))
                    if not chunk:
                        raise OSError("WRITEWATCH_SLOT_SHORT_READ")
                    digest.update(chunk)
                    remaining -= len(chunk)
                self.slot_hashes[i] = digest
            finally:
                os.close(fd)
        return {str(i): h.hexdigest() for i, h in self.slot_hashes.items()}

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
        if self.volume_sampler:
            receipt["volume_scope"] = self.volume_sampler.receipt
            receipt["slot_sha256"] = self._seal_slots()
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
    for when, size, path, _ in observed_rows(root, max(1, int(hours // 24) + 1), legacy):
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


def _read_observations(name: Path, proof: dict | None) -> bytes:
    if proof is None:
        with name.open("rb") as stream:
            stream.seek(max(0, os.fstat(stream.fileno()).st_size - READ_BYTES))
            return stream.read(READ_BYTES)
    expected = proof.pop(name.name, None)
    if expected is None:
        return b""  # Created after the sampled heartbeat.
    inode, size, digest = expected
    with name.open("rb") as stream:
        if os.fstat(stream.fileno()).st_ino != inode or not 0 <= size <= READ_BYTES:
            raise ValueError("WRITEWATCH_SLOT_REPLACED")
        data = stream.read(size)
    if len(data) != size or hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("WRITEWATCH_SLOT_REUSED")
    return data


def observed_rows(root: Path, days: int, legacy: Path | None = None,
                  proof: dict | None = None) -> Iterator[tuple[float, int, str, bytes]]:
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
        yield from _parse_observations(name, name.parent == root, proof)


def _parse_observations(name: Path, bounded: bool, proof: dict | None) -> Iterator[tuple[float, int, str, bytes]]:
    try:
        data = _read_observations(name, proof if bounded else None)
    except (OSError, ValueError):
        if proof is not None:
            proof["invalid"] = True
        return
    for row in data.splitlines():
        try:
            clock, size, flags, raw_path = row.split(b"\t", 3)
            when = dt.datetime.fromisoformat(clock.decode()).timestamp()
            path = raw_path.decode("utf-8", "backslashreplace")
            # Legacy data cannot attest to an enrolled slot's generation.
            yield when, int(size), path, flags if bounded else b""
        except (ValueError, OSError, OverflowError):
            if bounded and proof is not None:
                proof["invalid"] = True


def load_registry(path: Path) -> dict:
    """A declared-producer registry, refused rather than guessed when it is not v1-shaped."""
    value = json.loads(path.read_text("utf-8"))
    if value.get("schema_version") != REGISTRY_SCHEMA:
        raise ValueError("REGISTRY_SCHEMA_UNSUPPORTED")
    if not isinstance(value.get("classes"), list):
        raise ValueError("REGISTRY_CLASSES_MISSING")
    entries = value.get("volumes", [])
    if path == DEFAULT_REGISTRY:
        config = Path(os.environ.get("OMP_KIT_FLEET_WATCH_CONFIG") or Path.home() / ".config/omp-kit/fleet-watch.json")
        try:
            fleet = json.loads(config.read_text("utf-8"))
        except FileNotFoundError:
            fleet = {}
        if not isinstance(fleet, dict):
            raise ValueError("WRITEWATCH_CONFIG_INVALID")
        entries = fleet.get("writewatchVolumes", entries)
    _validate_volumes(entries, {entry["id"] for entry in value["classes"]})
    value["volumes"] = entries
    return value


def _validate_volumes(entries: list, ids: set[str]) -> None:
    # The fixed 4 KiB heartbeat holds eight slot hashes plus two copies of each root ID.
    if not isinstance(entries, list) or len(entries) > 6:
        raise ValueError("REGISTRY_VOLUME_LIMIT")
    roots = set()
    for entry in entries:
        if not isinstance(entry, dict) or any(not isinstance(entry.get(k), str) or not entry[k].strip()
                for k in ("id", "owner", "mount", "directory", "uuid")):
            raise ValueError("REGISTRY_VOLUME_INVALID")
        mount, directory = entry["mount"], entry["directory"]
        if (not re.fullmatch(r"/Volumes/[^/\x00-\x1f]+", mount) or mount.split("/")[-1] in (".", "..")
                or any(part in ("", ".", "..") for part in directory.split("/"))
                or any(ord(ch) < 32 for ch in directory)
                or not re.fullmatch("[a-z0-9-]{1,48}", entry["id"]) or entry["id"] in ids
                or (mount, directory) in roots or not uuid.UUID(entry["uuid"]).int
                or type(entry.get("budget_bytes")) is not int or entry["budget_bytes"] <= 0
                or entry.get("source", "directory") not in ("directory", "archive-v2")
                or (entry.get("source") == "archive-v2" and Path(directory).name != "v2")
                or set(entry) - {"mount", "directory", "uuid", "id", "owner", "budget_bytes", "source",
                                 "volume_budget_bytes"}
                or ("volume_budget_bytes" in entry and (type(entry["volume_budget_bytes"]) is not int
                                                       or entry["volume_budget_bytes"] <= 0))):
            raise ValueError("REGISTRY_VOLUME_INVALID")
        ids.add(entry["id"])
        roots.add((mount, directory))


def _volume_scope(root: Path, entries: list[dict]) -> dict:
    if not entries:
        return {"state": "NOT_ENROLLED"}
    status = coverage(root, _utc())
    scope = status.get("volume_scope")
    unknown = {"state": "UNVERIFIED"}
    if (status["state"] not in ("ADVISORY", "DEGRADED") or not isinstance(scope, dict)
            or scope.get("registry") != _scope_id(entries) or scope.get("monitor") != "directory-sample"
            or not isinstance(scope.get("roots"), dict)
            or set(scope["roots"]) != {e["id"] for e in entries}
            or not isinstance(scope.get("generation"), str)
            or not re.fullmatch("[a-f0-9]{32}", scope["generation"])):
        return unknown
    for entry in entries:
        try:
            fd = _open_sample(entry)
            try:
                info = os.fstat(fd)
                if scope["roots"].get(entry["id"]) != [info.st_dev, info.st_ino]:
                    return unknown
            finally:
                os.close(fd)
        except OSError:
            return unknown
    snapshots = scope.get("snapshots")
    if (not isinstance(snapshots, dict) or snapshots.keys() != scope["roots"].keys()
            or any(not isinstance(item, dict) or any(type(item.get(k)) is not int or item[k] < 0
                   for k in ("allocated_bytes", "known_private_bytes", "unknown_files"))
                   for item in snapshots.values())):
        return unknown
    digests = status.get("slot_sha256")
    if not isinstance(digests, dict):
        return unknown
    slots = {_slot(i): (*extent, digests.get(str(i))) for i, extent in enumerate(status["slot_extents"])
             if extent is not None}
    return {"state": "SAMPLED", "generation": scope["generation"], "snapshots": snapshots,
            "slots": slots}


def _read_archive_tail(entry: dict) -> tuple[list[bytes], bool]:
    directory = _open_sample(entry)
    try:
        fd = os.open("runs.jsonl", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    finally:
        os.close(directory)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError("INVALID_RUN_FILE")
        offset = max(0, info.st_size - READ_BYTES)
        data = os.pread(fd, info.st_size - offset, offset)
        if len(data) != info.st_size - offset or not data.endswith(b"\n"):
            raise ValueError("INCOMPLETE_RUN_FILE")
    finally:
        os.close(fd)
    records = data.splitlines()
    if offset:
        del records[:1]  # The first line may be partial.
    return records, bool(offset)


def _archive_runs(entry: dict, records: list[bytes]) -> Iterator[tuple[float, int]]:
    parent = str(Path(entry["mount"], entry["directory"]).parent)
    volume = entry["uuid"].lower()
    for line in records:
        row = json.loads(line)
        if not isinstance(row, dict):
            raise ValueError("INVALID_RUN")
        if row.get("cmd") != "run" or row.get("dry_run") is not False:
            continue
        if (row.get("root") != parent or not isinstance(row.get("volume_uuid"), str)
                or row["volume_uuid"].lower() != volume):
            continue
        at = row.get("ts")
        if type(at) not in (int, float) or not 0 < at < float("inf"):
            raise ValueError("INVALID_RUN_TIME")
        yield at, row.get("bytes_out")


def _archive_output(entry: dict, start: float, now: float) -> dict:
    """The archive producer measures nested segment output. Never add it to path-size samples."""
    records, limited = _read_archive_tail(entry)
    runs = {}
    ambiguous = False
    for at, size in _archive_runs(entry, records):
        if not start <= at <= now:
            continue
        if type(size) is not int or size < 0:
            raise ValueError("INVALID_OUTPUT_BYTES")
        # The ledger has no stable run ID. Even identical rows can be distinct runs.
        # Count only the largest proven output at a repeated tick and withhold clearance.
        if at in runs:
            ambiguous = True
            size = max(size, runs[at])
        runs[at] = size
    return {"runs": len(runs), "bytes_out": sum(runs.values()), "tail_limited": limited,
            "ambiguous_timestamp": ambiguous}


def _resolved(rule: str) -> str:
    """A registry rule may name the user home as ${HOME}; a machine path is never assumed."""
    return rule.replace("${HOME}", os.path.expanduser("~"))


def classify(path: str, classes: list) -> dict | None:
    """First declared rule that prefixes the path wins; None means undeclared."""
    for entry in classes:
        for rule in entry.get("rules") or []:
            if path.startswith(_resolved(rule)):
                return entry
    return None


def _window(rows: Iterator[tuple[float, int, str, bytes]], since: float, generation: str | None) -> tuple:
    tag = b"Sample:" + generation.encode() if generation else None
    sampled: dict[str, int] = {}
    held: dict[str, tuple[float, int]] = {}
    volume: dict[str, int] = {}
    events = 0
    first = last = None
    for when, size, path, flags in rows:
        if when < since:
            continue
        events += 1
        # Greatest timestamp wins: the reader iterates slots by index and day-files ascending,
        # so "last row seen" is not "last written" (WRITECENSUS1 review F1).
        if path not in held or when > held[path][0]:
            held[path] = (when, size)
        if flags == tag:
            sampled[path] = sampled.get(path, 0) + max(0, size)
        volume[path] = volume.get(path, 0) + max(0, size)
        first = when if first is None or when < first else first
        last = when if last is None or when > last else last
    return held, volume, sampled, events, first, last


def _volume_classes(entries: list[dict], scope: dict, start: float, now: float) -> dict:
    by_class = {}
    for entry in entries:
        key = entry["id"]
        row = {"id": key, "owner": entry["owner"], "lifecycle": None,
               "budget_bytes": entry["budget_bytes"], "counts_as_undeclared": False,
               "volume_budget_bytes": entry.get("volume_budget_bytes"),
               "bytes": scope["snapshots"][key]["allocated_bytes"], "volume": 0, "paths": 0}
        if entry.get("source") == "archive-v2":
            try:
                output = _archive_output(entry, start, now)
                row["volume"] = output["bytes_out"]
            except (OSError, ValueError, RecursionError):
                output = None
            row["archive_output"] = output
            # Neither append order nor run identity follows from wall-clock time.
            if output is None or output["tail_limited"] or output["ambiguous_timestamp"]:
                row["archive_unverified"] = True
                scope["archive_output"] = "UNVERIFIED"
            row["sampled_volume"] = 0
        by_class[key] = row
    return by_class


def _classify_window(registry: dict, held: dict, volume: dict, sampled: dict, by_class: dict) -> tuple:
    directories = {os.path.join(e["mount"], e["directory"]): by_class[e["id"]]
                   for e in registry["volumes"] if e["id"] in by_class}
    undeclared_bytes, undeclared_paths = 0, 0
    for path, (_when, size) in held.items():
        if path in sampled and (external := directories.get(os.path.dirname(path))):
            external["sampled_volume" if "archive_output" in external else "volume"] += sampled[path]
            external["paths"] += 1
            continue
        entry = classify(path, registry["classes"])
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
                                        "counts_as_undeclared": not silences,
                                        "bytes": 0, "volume": 0, "paths": 0})
        row["bytes"] += max(0, size)
        row["volume"] += volume[path]
        row["paths"] += 1
        if not silences:
            undeclared_bytes += max(0, size)
            undeclared_paths += 1
    return undeclared_bytes, undeclared_paths


def census(root: Path, registry_path: Path, hours: float, top_n: int, legacy: Path | None = None) -> dict:
    registry = load_registry(registry_path)
    entries = registry["volumes"]
    scope = _volume_scope(root, entries)
    now = time.time()
    start = now - hours * 3600
    proof = scope.pop("slots", None)
    observations = observed_rows(root, int(hours // 24) + 2, legacy, proof)
    held, volume, sampled, events, first, last = _window(observations, start, scope.get("generation"))
    by_class = {}
    if scope["state"] == "SAMPLED":
        by_class = _volume_classes(entries, scope, start, now)
        if proof or scope["generation"] != _volume_scope(root, entries).get("generation"):
            scope = {"state": "UNVERIFIED"}
            by_class.clear()
            sampled.clear()
    undeclared_bytes, undeclared_paths = _classify_window(registry, held, volume, sampled, by_class)
    budget = int(registry.get("undeclared_budget_bytes") or 0)
    over = [row["id"] for row in by_class.values()
            if row["budget_bytes"] and row["bytes"] > row["budget_bytes"]]
    over_volume = [row["id"] for row in by_class.values()
                   if row["volume_budget_bytes"] and row["volume"] > row["volume_budget_bytes"]]
    state = ("UNDECLARED" if undeclared_bytes > budget else
             "OVER_BUDGET" if over else
             "OVER_VOLUME" if over_volume else
             "UNVERIFIED" if "UNVERIFIED" in (scope["state"], scope.get("archive_output")) else "OK")
    rows = sorted(by_class.values(), key=lambda item: -item["bytes"])
    result = {
        "schema_version": "omp-kit.write-census.v1",
        "volume_scope": scope,
        "window_hours": hours, "events": events, "distinct_paths": len(held),
        # The read is bounded to each file's tail, so the covered span is what the verdict
        # actually rests on and is reported rather than assumed (WRITECENSUS1 review F3).
        "covered_from": first, "covered_to": last,
        "covered_hours": None if first is None else round((last - first) / 3600, 3),
        "undeclared_bytes": undeclared_bytes, "undeclared_paths": undeclared_paths,
        "undeclared_budget_bytes": budget, "over_budget": over,
        "over_volume": over_volume, "state": state,
        "classes": rows,
        "top": [{"path": path, "bytes": max(0, size)} for path, (_when, size) in
                sorted(held.items(), key=lambda item: -item[1][1])[:max(1, top_n)]],
        "top_volume": [{"path": path, "bytes": total} for path, total in
                       sorted(volume.items(), key=lambda item: -item[1])[:max(1, top_n)]],
    }
    return result


def print_census(result: dict) -> None:
    print(f"write census: last {result['window_hours']:g} h asked, {result['events']} events over "
          f"{result['distinct_paths']} distinct paths")
    if result.get("covered_from") is not None:
        start = dt.datetime.fromtimestamp(result["covered_from"], dt.timezone.utc).strftime("%Y-%m-%dT%H:%MZ")
        end = dt.datetime.fromtimestamp(result["covered_to"], dt.timezone.utc).strftime("%Y-%m-%dT%H:%MZ")
        print(f"covered {start}..{end} ({result['covered_hours']:g} h of the window actually read; "
              f"each file's last {READ_BYTES // 1024**2} MiB only)")
    print(f"external directories: {result['volume_scope']['state']} (direct files only; unenrolled volumes excluded)")
    print(f"{'class':<20}{'owner':<24}{'held':>10}{'observed':>12}{'paths':>8}  budget  status")
    for row in result["classes"]:
        budget = "--" if not row["budget_bytes"] else f"{row['budget_bytes'] / 1e9:.1f}G"
        status = ("OVER" if row["id"] in result["over_budget"] else
                  "CHURN" if row["id"] in result.get("over_volume", []) else
                  "UNVERIFIED" if row.get("archive_unverified") else
                  "UNDECL" if row.get("counts_as_undeclared") else "ok")
        print(f"{row['id']:<20}{(row['owner'] or 'undeclared'):<24}"
              f"{row['bytes'] / 1e9:>8.3f}GB{row['volume'] / 1e9:>10.3f}GB{row['paths']:>8}  {budget:>6}  {status}")
    if result["undeclared_paths"]:
        print(f"UNDECLARED: {result['undeclared_paths']} path(s), {result['undeclared_bytes'] / 1e9:.3f} GB "
              f"held by paths no class claims (budget {result['undeclared_budget_bytes'] / 1e9:.1f} GB); "
              f"residual classes are labelled above and still counted here")
    print("top paths held at their last event:")
    for item in result["top"][:10]:
        print(f"{item['bytes'] / 1e9:>10.3f} GB held   {item['path']}")
    for row in result["classes"]:
        if "archive_output" in row:
            print(f"{row['id']} archive producer output: {row['archive_output'] or 'UNVERIFIED'}")
    print("top paths by summed observations (not actual bytes written):")
    for item in result.get("top_volume", [])[:10]:
        print(f"{item['bytes'] / 1e9:>10.3f} GB observed {item['path']}")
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
    serve = commands.add_parser("run", help="Collect local events and sample enrolled external directories")
    serve.add_argument("--registry", type=Path, default=DEFAULT_REGISTRY)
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
    census_cmd.add_argument("--json", action="store_true", help="Emit the census JSON instead of the table")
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
        except (OSError, ValueError, KeyError) as error:
            print(f"writewatch: {error}", file=sys.stderr)
            return 1
        if args.json:
            print(json.dumps(result, separators=(",", ":")))
        else:
            print_census(result)
        return {"OK": 0, "UNVERIFIED": 2, "UNDECLARED": 3, "OVER_BUDGET": 4, "OVER_VOLUME": 4}[result["state"]]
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
            return Session(args.state, fswatch=args.fswatch, roots=args.roots or ROOTS,
                           budget=max(0.5, args.budget), grace=max(0.05, args.grace),
                           sink_queue_bytes=args.sink_queue_bytes,
                           volumes=[] if args.roots else load_registry(args.registry)["volumes"]).run()
        run(args.state, sys.stdin.buffer)
    except (OSError, ValueError) as error:
        print(f"writewatch: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

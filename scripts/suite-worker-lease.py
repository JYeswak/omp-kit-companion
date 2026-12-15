"""Worker-local admission before a suite sender creates a directory or sends a payload.

The worker adapter supplies the protected reservation ledger and owner-proven
reclaimer. This module serializes their measure/reclaim/reserve transaction per
filesystem. A green placement probe or a completed reclaim command is not a
reservation. The executor retains its separate check just before starting work.
"""
from __future__ import annotations

import argparse
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import asdict, dataclass, replace
import hashlib
import json
import math
import os
from pathlib import Path
import pwd
import secrets
from select import select
import stat
import sys
import time
from typing import Literal, Protocol

from kitlib_io import atomic_replace_bytes
from kitlib_lock import PrivateLockError, private_lock
from kitlib_run import run

MAX_BYTES = (1 << 63) - 1
LOCK_NAMESPACE = "suite-storage"
MAX_GRANTS = 256
MAX_LEDGER_BYTES = 256 * 1024
UPLOAD_CHUNK_BYTES = 64 * 1024
# This is the existing Contabo floor; the receiving caller cannot lower it.
WORKER_FLOOR_BYTES = 30 << 30
MAX_RECLAIM_ATTEMPTS = 8
RECLAIM_WINDOW_S = 3.0
SUITE_USER = "omp-suite"
HEX = frozenset("0123456789abcdef")


@dataclass(frozen=True)
class TransferNeed:
    floor_bytes: int
    build_bytes: int
    stage_bytes: int


@dataclass(frozen=True)
class Headroom:
    device: int
    free_bytes: int
    peer_remaining_bytes: int


@dataclass(frozen=True)
class Admission:
    outcome: Literal["READY", "HEADROOM_UNAVAILABLE", "PROOF_UNAVAILABLE", "DEADLINE", "FLOCK_UNAVAILABLE"]
    before_bytes: int | None = None
    after_bytes: int | None = None
    required_bytes: int | None = None
    nonce: str | None = None


@dataclass(frozen=True)
class Grant:
    actor: str
    inode: int
    remaining: int
    stage: int
    expires_ns: int
    floor: int
    entered: bool = False


def _byte_counts(*values: int) -> bool:
    return all(type(value) is int and 0 <= value <= MAX_BYTES for value in values)


def _valid_nonce(value: object) -> bool:
    return isinstance(value, str) and len(value) == 64 and all(char in HEX for char in value)


def _valid_actor(value: object) -> bool:
    return (isinstance(value, str) and 1 <= len(value) <= 128 and value.isascii() and value[0].isalnum()
            and all(char.isalnum() or char in "._:@-" for char in value))


def _unique_fields(fields: list[tuple[str, object]]) -> dict[str, object]:
    found = dict(fields)
    if len(found) != len(fields):
        raise ValueError("duplicate storage ledger field")
    return found


def _private_json(path: Path, limit: int) -> object:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
            raise PermissionError("worker authority file is not private")
        raw = stream.read(limit + 1)
    if len(raw) > limit:
        raise ValueError("worker authority file exceeds the bounded size")
    return json.loads(raw, object_pairs_hook=_unique_fields)


def _root_identity(root: Path) -> tuple[int, int]:
    info = root.lstat()
    if not stat.S_ISDIR(info.st_mode):
        raise NotADirectoryError(os.fspath(root))
    return info.st_dev, info.st_ino


def _required(snapshot: Headroom | None, device: int, need: TransferNeed) -> int | None:
    if snapshot is None or snapshot.device != device or not _byte_counts(snapshot.free_bytes, snapshot.peer_remaining_bytes):
        return None
    total = need.floor_bytes + snapshot.peer_remaining_bytes + need.build_bytes + need.stage_bytes
    return total if total <= MAX_BYTES else None


def reserve_before_upload(
    root: Path,
    state_dir: Path,
    need: TransferNeed,
    measure: Callable[[], Headroom | None],
    reserve: Callable[[int, int, int, float], bool],
    reclaim: Callable[[int, float], None],
    *,
    deadline_at: float,
) -> Admission:
    """Reserve remaining build + simultaneous staging bytes before the first payload write.

    Use the same private worker state directory for all roots on a device. The
    adapter's ``measure`` must read physical free bytes and the remaining bytes
    of *other* grants under this fence; already-allocated bytes are reflected in
    free space, and our demand is not included in peers. ``reserve`` must
    persist the device, root inode, bytes and monotonic expiry before returning
    true. An expired grant is not usable by the transfer receiver, even if
    persisting it started on time. ``reclaim`` runs outside the device fence so
    it cannot deadlock a running judge settling a grant. It uses the owning
    run's own liveness fence and the original deadline, and its return conveys
    no free-byte authority.
    """
    if not _byte_counts(need.floor_bytes, need.build_bytes, need.stage_bytes) or not math.isfinite(deadline_at):
        return Admission("PROOF_UNAVAILABLE")
    before: int | None = None
    reclaimed = False
    try:
        device, inode = identity = _root_identity(root)
        key = {"namespace": LOCK_NAMESPACE, "name": f"device-{device}"}
        while True:
            remaining = deadline_at - time.monotonic()
            if remaining <= 0:
                return Admission("DEADLINE", before)
            with private_lock(key, deadline_s=remaining, state_dir=os.fspath(state_dir)):
                if _root_identity(root) != identity:
                    return Admission("PROOF_UNAVAILABLE", before)
                snapshot = measure()
                required = _required(snapshot, device, need)
                if snapshot is None or required is None or _root_identity(root) != identity:
                    return Admission("PROOF_UNAVAILABLE", before)
                after = snapshot.free_bytes
                if before is None:
                    before = after
                if time.monotonic() >= deadline_at:
                    return Admission("DEADLINE", before, after, required)
                if after >= required:
                    granted = reserve(device, inode, need.build_bytes + need.stage_bytes, deadline_at)
                    if time.monotonic() >= deadline_at:
                        return Admission("DEADLINE", before, after, required)
                    return Admission("READY" if granted else "PROOF_UNAVAILABLE", before, after, required)
                if reclaimed:
                    return Admission("HEADROOM_UNAVAILABLE", before, after, required)
            reclaim(required - after, deadline_at)
            reclaimed = True
    except PrivateLockError as error:
        if error.code == "DEADLINE":
            return Admission("DEADLINE", before)
        return Admission("FLOCK_UNAVAILABLE", before)
    except OSError:
        return Admission("PROOF_UNAVAILABLE", before)


class UploadStartError(Exception):
    def __init__(self, outcome: Literal["NO_UPLOAD", "START_UNKNOWN", "PAYLOAD_INCOMPLETE", "HEADROOM_LOST"]):
        super().__init__(outcome)
        self.outcome = outcome


@dataclass(frozen=True)
class Upload:
    directory_fd: int
    lease_fd: int


@dataclass(frozen=True)
class ReceivedPayload:
    size: int
    sha256: str


class PayloadSource(Protocol):
    def read(self, size: int) -> bytes: ...


class WorkerReservations:
    """Durable admission state of one worker principal, not a client-side cache.

    The launcher supplies the verified actor and worker-local nonce. All
    operations share the device lock; no caller path or executable is taken
    from a grant. The role must provision the private directory and an empty
    table only after proving no previous live writers; missing state refuses.
    """

    def __init__(self, root: Path, state_dir: Path, boot_id: str):
        self.root = root
        self.state_dir = state_dir
        self.boot_id = boot_id

    def _path(self, device: int) -> Path:
        return self.state_dir / f"storage-device-{device}.json"

    def _load(self, device: int) -> dict[str, Grant]:
        path = self._path(device)
        # The root controller owns this directory. Refuse unsafe metadata and
        # special files before any operation can count an apparent empty table.
        state = self.state_dir.lstat()
        if not stat.S_ISDIR(state.st_mode) or state.st_uid != os.geteuid() or state.st_mode & 0o077:
            raise PermissionError("storage ledger directory is not private")
        doc = _private_json(path, MAX_LEDGER_BYTES)
        if (type(doc) is not dict or set(doc) != {"version", "boot", "device", "grants"}
                or type(doc["version"]) is not int or doc["version"] != 1
                or doc["boot"] != self.boot_id or type(doc["device"]) is not int or doc["device"] != device
                or type(doc["grants"]) is not dict or len(doc["grants"]) > MAX_GRANTS):
            raise ValueError("storage ledger identity or schema differs")
        grants: dict[str, Grant] = {}
        for nonce, item in doc["grants"].items():
            if (not _valid_nonce(nonce) or type(item) is not dict
                    or set(item) != {"actor", "inode", "remaining", "stage", "expires_ns", "floor", "entered"}
                    or not _valid_actor(item["actor"])
                    or not _byte_counts(item["inode"], item["remaining"], item["stage"], item["expires_ns"], item["floor"])
                    or item["stage"] > item["remaining"] or item["inode"] == 0
                    or item["expires_ns"] == 0 or type(item["entered"]) is not bool):
                raise ValueError("storage grant is malformed")
            grants[nonce] = Grant(**item)
        return grants

    def _save(self, device: int, grants: dict[str, Grant]) -> None:
        doc = {"version": 1, "boot": self.boot_id, "device": device,
               "grants": {nonce: asdict(grant) for nonce, grant in grants.items()}}
        atomic_replace_bytes(os.fspath(self._path(device)), json.dumps(doc, sort_keys=True).encode(),
                             mode=0o600, durability="full")

    def issue(self, actor: str, need: TransferNeed, reclaim: Callable[[int, float], None],
              *, deadline_at: float) -> Admission:
        """The worker mints the nonce; the authenticated launcher binds the exact attempt actor."""
        nonce = secrets.token_hex(32)
        result = self._reserve(actor, nonce, need, reclaim, deadline_at=deadline_at)
        return replace(result, nonce=nonce) if result.outcome == "READY" else result

    def _reserve(self, actor: str, nonce: str, need: TransferNeed, reclaim: Callable[[int, float], None],
                 *, deadline_at: float) -> Admission:
        if not _valid_actor(actor) or not _valid_nonce(nonce):
            return Admission("PROOF_UNAVAILABLE")
        grants: dict[str, Grant] | None = None

        def measure() -> Headroom | None:
            nonlocal grants
            device, _ = _root_identity(self.root)
            all_grants = self._load(device)
            now = time.monotonic_ns()
            # Once a receiver enters, expiry is not permission to forget it.
            # An expired unused grant cannot enter, so its unpaid debt is zero.
            grants = all_grants
            # An offer whose reply was lost still owns its actor until exact
            # settlement. A reconnection cannot mint a competing writer.
            if nonce in grants or len(grants) >= MAX_GRANTS or any(row.actor == actor for row in grants.values()):
                return None
            fs = os.statvfs(self.root)
            peer_bytes = sum(row.remaining for row in grants.values() if row.entered or row.expires_ns > now)
            return Headroom(device, fs.f_bavail * fs.f_frsize, peer_bytes)

        def reserve(device: int, inode: int, remaining: int, deadline: float) -> bool:
            assert grants is not None  # only possible after a valid measure under the same device lock
            expires = int(deadline * 1_000_000_000)
            if not _byte_counts(expires) or expires <= time.monotonic_ns():
                return False
            grants[nonce] = Grant(actor, inode, remaining, need.stage_bytes, expires, need.floor_bytes)
            self._save(device, grants)
            return True

        try:
            return reserve_before_upload(self.root, self.state_dir, need, measure, reserve, reclaim,
                                         deadline_at=deadline_at)
        except (ValueError, RecursionError):  # Malformed ledger fails closed.
            return Admission("PROOF_UNAVAILABLE")

    def enter(self, actor: str, nonce: str, *, deadline_at: float, root_fd: int | None = None,
              payload_bytes: int = 0) -> bool:
        """Consume the exact unused grant once; false gives no authority to write."""
        try:
            device, inode = _root_identity(self.root)
            if root_fd is not None:
                held = os.fstat(root_fd)
                if not stat.S_ISDIR(held.st_mode) or (held.st_dev, held.st_ino) != (device, inode):
                    return False
            remaining = deadline_at - time.monotonic()
            if not math.isfinite(remaining) or remaining <= 0:
                return False
            with private_lock({"namespace": LOCK_NAMESPACE, "name": f"device-{device}"}, deadline_s=remaining,
                              state_dir=os.fspath(self.state_dir)):
                grants = self._load(device)
                grant = grants.get(nonce)
                if (grant is None or grant.actor != actor or grant.inode != inode or grant.entered
                        or not _byte_counts(payload_bytes) or payload_bytes > grant.stage
                        or _root_identity(self.root) != (device, inode)
                        or time.monotonic_ns() >= grant.expires_ns or time.monotonic() >= deadline_at):
                    return False
                now = time.monotonic_ns()
                live = (row for row in grants.values() if row.entered or row.expires_ns > now)
                required = grant.floor + sum(row.remaining for row in live)
                fs = os.fstatvfs(root_fd) if root_fd is not None else os.statvfs(self.root)
                if fs.f_bavail * fs.f_frsize < required or _root_identity(self.root) != (device, inode):
                    return False
                grants[nonce] = replace(grant, entered=True)
                self._save(device, grants)
                return time.monotonic_ns() < grant.expires_ns and time.monotonic() < deadline_at
        except (PrivateLockError, OSError, ValueError, RecursionError):
            return False

    @contextmanager
    def open_upload(self, actor: str, nonce: str, *, deadline_at: float, payload_bytes: int = 0) -> Iterator[Upload]:
        """Create the owned attempt only after admission, and hold its lock through the writer.

        The launcher passes both descriptors explicitly to any upload child. A
        lost launcher must not release the lease while a child still writes.
        No failure after the mkdir boundary is evidence of no payload.
        """
        remaining = deadline_at - time.monotonic()
        if (not _valid_actor(actor) or not _valid_nonce(nonce)
                or not math.isfinite(remaining) or remaining <= 0):
            raise UploadStartError("NO_UPLOAD")
        entered = False
        try:
            lease = private_lock({"namespace": "suite-upload", "name": nonce}, deadline_s=remaining,
                                 state_dir=os.fspath(self.state_dir))
        except PrivateLockError as error:
            raise UploadStartError("NO_UPLOAD") from error
        with lease:
            try:
                root_fd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            except OSError as error:
                raise UploadStartError("NO_UPLOAD") from error
            try:
                if not self.enter(actor, nonce, deadline_at=deadline_at, root_fd=root_fd, payload_bytes=payload_bytes):
                    raise UploadStartError("NO_UPLOAD")
                try:
                    os.mkdir(nonce, mode=0o700, dir_fd=root_fd)
                    entered = True
                    directory_fd = os.open(nonce, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root_fd)
                    try:
                        os.fsync(root_fd)
                    except BaseException:
                        os.close(directory_fd)
                        raise
                except OSError as error:
                    # A failed open/fsync after mkdir is not retryable placement.
                    raise UploadStartError("START_UNKNOWN" if entered or isinstance(error, FileExistsError)
                                           else "NO_UPLOAD") from error
            finally:
                os.close(root_fd)
            try:
                yield Upload(directory_fd, lease.fd)
            finally:
                os.close(directory_fd)

    def receive(self, actor: str, nonce: str, source: PayloadSource, *, size: int, sha256: str,
                deadline_at: float) -> ReceivedPayload:
        with self._receive_locked(actor, nonce, source, size=size, sha256=sha256,
                                  deadline_at=deadline_at) as (_, receipt):
            return receipt

    @contextmanager
    def _receive_locked(self, actor: str, nonce: str, source: PayloadSource, *, size: int, sha256: str,
                        deadline_at: float) -> Iterator[tuple[Upload, ReceivedPayload]]:
        """Spool verified input and keep its attempt lease until publication returns.

        The launcher supervises the transport deadline, including a blocked
        read. Partial bytes stay under the entered owner for safe settlement;
        only an exact hash/length can publish the ready filename.
        """
        if not _byte_counts(size) or not _valid_nonce(sha256):
            raise UploadStartError("NO_UPLOAD")
        with self.open_upload(actor, nonce, deadline_at=deadline_at, payload_bytes=size) as upload:
            directory = upload.directory_fd
            digest = hashlib.sha256()
            left = size
            try:
                fd = os.open("payload.partial", os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                             0o600, dir_fd=directory)
                with os.fdopen(fd, "wb") as output:
                    while left:
                        if time.monotonic() >= deadline_at:
                            raise UploadStartError("PAYLOAD_INCOMPLETE")
                        block = source.read(min(left, UPLOAD_CHUNK_BYTES))
                        if not block or len(block) > left:
                            raise UploadStartError("PAYLOAD_INCOMPLETE")
                        output.write(block)
                        digest.update(block)
                        left -= len(block)
                    if source.read(1) or digest.hexdigest() != sha256 or time.monotonic() >= deadline_at:
                        raise UploadStartError("PAYLOAD_INCOMPLETE")
                    output.flush()
                    os.fsync(output.fileno())
                os.rename("payload.partial", "payload", src_dir_fd=directory, dst_dir_fd=directory)
                os.fsync(directory)
            except OSError as error:
                # The ready name may be visible if the final fsync failed.
                raise UploadStartError("START_UNKNOWN") from error
            yield upload, ReceivedPayload(size, sha256)

    def reclaim_expired_suite_spools(self, deficit: int, deadline_at: float, *, suite_work: Path) -> int:
        """Retire only this broker's expired spool attempts, then let admission remeasure."""
        stop_at = min(deadline_at, time.monotonic() + RECLAIM_WINDOW_S)
        retired = 0
        try:
            device, inode = _root_identity(self.root)
            if _root_identity(suite_work)[0] != device:
                return 0
            # Atomic ledger replacement permits this snapshot; each effect
            # re-reads the grant and checks the pins under the attempt fence.
            rows = self._load(device)
            now = time.monotonic_ns()
            candidates = sorted((row.expires_ns, nonce, row.actor) for nonce, row in rows.items()
                                if row.inode == inode and row.expires_ns <= now and _suite_run(row.actor) is not None)
            before = os.statvfs(self.root)
            target = before.f_bavail * before.f_frsize + deficit
            for _expired, nonce, actor in candidates[:MAX_RECLAIM_ATTEMPTS]:
                if time.monotonic() >= stop_at:
                    break
                if not _retire_suite_spool(self, actor, nonce, suite_work, stop_at, require_expired=True):
                    continue
                retired += 1
                after = os.statvfs(self.root)
                if after.f_bavail * after.f_frsize >= target:
                    break
        except (OSError, ValueError, RecursionError):
            # A failed proof is a retention decision. It is not free bytes.
            pass
        return retired

    def settle(self, actor: str, nonce: str, *, deadline_at: float) -> bool:
        """Drop debt only after the attempt is gone and no writer holds its lease.

        This reconciles accounting; it never removes files. The broker mints
        a new nonce for every request, and an uncertain reply must not mint a
        replacement until the original attempt is resolved.
        """
        remaining = deadline_at - time.monotonic()
        if (not _valid_actor(actor) or not _valid_nonce(nonce)
                or not math.isfinite(remaining) or remaining <= 0):
            return False
        try:
            # Same order as opening an upload. Reclaim never holds the device
            # lock while waiting on a writer, and settlement never waits on one.
            with private_lock({"namespace": "suite-upload", "name": nonce}, deadline_s=0,
                              state_dir=os.fspath(self.state_dir)):
                root_fd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
                try:
                    held = os.fstat(root_fd)
                    identity = held.st_dev, held.st_ino
                    remaining = deadline_at - time.monotonic()
                    if remaining <= 0:
                        return False
                    with private_lock({"namespace": LOCK_NAMESPACE, "name": f"device-{held.st_dev}"},
                                      deadline_s=remaining, state_dir=os.fspath(self.state_dir)):
                        grants = self._load(held.st_dev)
                        grant = grants.get(nonce)
                        if (grant is None or grant.actor != actor or grant.inode != held.st_ino
                                or (not grant.entered and time.monotonic_ns() < grant.expires_ns)):
                            return False
                        try:
                            os.stat(nonce, dir_fd=root_fd, follow_symlinks=False)
                        except FileNotFoundError:
                            pass
                        else:
                            return False
                        if _root_identity(self.root) != identity or time.monotonic() >= deadline_at:
                            return False
                        del grants[nonce]
                        self._save(held.st_dev, grants)
                        return True
                finally:
                    os.close(root_fd)
        except (PrivateLockError, OSError, ValueError, RecursionError):
            return False

    def _check_publication_space(self, actor: str, nonce: str, destination_fd: int, staged: os.stat_result,
                                 deadline_at: float) -> None:
        """Refuse the second write if intervening allocations consumed the reserved space."""
        device, inode = _root_identity(self.root)
        remaining = deadline_at - time.monotonic()
        if staged.st_dev != device or os.fstat(destination_fd).st_dev != device or remaining <= 0:
            raise UploadStartError("START_UNKNOWN")
        with private_lock({"namespace": LOCK_NAMESPACE, "name": f"device-{device}"},
                          deadline_s=remaining, state_dir=os.fspath(self.state_dir)):
            grants = self._load(device)
            grant = grants.get(nonce)
            now = time.monotonic_ns()
            if (grant is None or not grant.entered or grant.actor != actor or grant.inode != inode
                    or grant.stage != 2 * staged.st_size or _root_identity(self.root) != (device, inode)):
                raise UploadStartError("START_UNKNOWN")
            # The spool is already reflected in statvfs. Only credit its own
            # verified bytes, and never infer occupied space from logical size.
            staged_bytes = min(staged.st_blocks * 512, staged.st_size)
            required = grant.floor + sum(row.remaining for row in grants.values()
                                         if row.entered or row.expires_ns > now) - staged_bytes
            fs = os.fstatvfs(destination_fd)
            if fs.f_bavail * fs.f_frsize < required:
                raise UploadStartError("HEADROOM_LOST")


class _DeadlineInput:
    """Unbuffered stdin from SSH; the final EOF check is bounded too."""

    def __init__(self, fd: int, deadline_at: float):
        self.fd = fd
        self.deadline_at = deadline_at

    def read(self, size: int) -> bytes:
        remaining = self.deadline_at - time.monotonic()
        if remaining <= 0 or not select([self.fd], [], [], remaining)[0]:
            raise UploadStartError("PAYLOAD_INCOMPLETE")
        return os.read(self.fd, size)


def _receiving_worker(config: Path) -> WorkerReservations:
    doc = _private_json(config, 4096)
    if (type(doc) is not dict or set(doc) != {"version", "root", "state_dir"}
            or type(doc["version"]) is not int or doc["version"] != 1):
        raise ValueError("invalid receiver authority")
    roots: list[Path] = []
    for key in ("root", "state_dir"):
        value = doc[key]
        if type(value) is not str:
            raise ValueError("missing worker authority path")
        path = Path(value)
        if not path.is_absolute() or path.parent == path or path != path.resolve(strict=True):
            raise ValueError("worker authority path is not canonical")
        roots.append(path)
    root, state_dir = roots
    if root == state_dir or root in state_dir.parents:
        raise ValueError("authority state must be outside the upload root")
    boot_id = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    if not boot_id:
        raise ValueError("missing Linux boot identity")
    return WorkerReservations(root, state_dir, boot_id)


def _suite_run(actor: str) -> str | None:
    prefix = "suite:run-"
    if len(actor) == len(prefix) + 16 and actor.startswith(prefix) and all(ch in HEX for ch in actor[len(prefix):]):
        return actor.removeprefix("suite:")
    return None


def _suite_destination(receiver: WorkerReservations, actor: str, run_id: str) -> Path:
    if _suite_run(actor) != run_id:
        raise ValueError("suite attempt identity differs")
    home = Path(pwd.getpwnam(SUITE_USER).pw_dir)
    work = home / "work"
    if _root_identity(work)[0] != _root_identity(receiver.root)[0]:
        raise ValueError("suite work and receiving spool do not share a device")
    return work


def _publish_suite(receiver: WorkerReservations, actor: str, nonce: str, upload: Upload, work: Path,
                   work_identity: tuple[int, int], run_id: str, identity: str, deadline_at: float) -> None:
    """Measure the pinned destination and extract the verified tar as the suite user."""
    destination = os.open(work, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        pinned = os.fstat(destination)
        if (pinned.st_dev, pinned.st_ino) != work_identity:
            raise UploadStartError("START_UNKNOWN")
        candidate = os.open("payload", os.O_RDONLY | os.O_NOFOLLOW, dir_fd=upload.directory_fd)
        with os.fdopen(candidate, "rb") as payload:
            staged = os.fstat(payload.fileno())
            if not stat.S_ISREG(staged.st_mode):
                raise ValueError("staged suite payload not regular")
            receiver._check_publication_space(actor, nonce, destination, staged, deadline_at)
            remaining = deadline_at - time.monotonic()
            if remaining <= 0:
                raise UploadStartError("PAYLOAD_INCOMPLETE")
            account = pwd.getpwnam(SUITE_USER)
            os.mkdir(run_id, mode=0o700, dir_fd=destination)
            child = os.open(run_id, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=destination)
            try:
                own = os.fstat(child)
                if own.st_dev != pinned.st_dev or own.st_uid != os.geteuid() or own.st_mode & 0o077:
                    raise UploadStartError("START_UNKNOWN")
                os.fchown(child, account.pw_uid, account.pw_gid)
                remaining = deadline_at - time.monotonic()
                if remaining <= 0:
                    raise UploadStartError("START_UNKNOWN")
                # The child writes relative to the pinned attempt, not its
                # replaceable name under the worker-owned parent.
                result = run(
                    ["/bin/bash", "-c", 'fd=$1; shift; exec "$@" <&"$fd"', "suite-payload", str(payload.fileno()),
                     "/usr/sbin/runuser", "-u", SUITE_USER, "--", "/bin/sh", "-c",
                     'set -euC; [ "$(stat -c "%d:%i" .)" = "$1" ] || exit 23; '
                     'printf "%s\\n" "$2" >identity; '
                     'tar --keep-old-files -xf -; : >uploaded',
                     "suite-storage", f"{own.st_dev}:{own.st_ino}", identity],
                    deadline_s=remaining, max_output_bytes=4096,
                    cwd=f"/proc/self/fd/{child}",
                    inherit_fds=(payload.fileno(), child, upload.lease_fd),
                    env={"PATH": "/usr/bin:/bin"},
                )
                current = os.stat(run_id, dir_fd=destination, follow_symlinks=False)
                if (result.timed_out or result.rc != 0 or not os.path.samestat(own, current)
                        or _root_identity(work) != work_identity):
                    raise UploadStartError("START_UNKNOWN")
            finally:
                os.close(child)
    finally:
        os.close(destination)


def _absent(path: Path) -> bool:
    try:
        path.lstat()
    except FileNotFoundError:
        return True
    return False


def _spool_clear(path: Path, stop_at: float) -> bool:
    """lsof's only complete empty result is exit 1 with both streams empty."""
    remaining = stop_at - time.monotonic()
    if remaining <= 0:
        return False
    binary = next((candidate for candidate in ("/usr/bin/lsof", "/usr/sbin/lsof")
                   if os.access(candidate, os.X_OK)), None)
    if binary is None:
        return False
    try:
        # Exclude this reclaimer's own pinned directory descriptor, but
        # include all other processes, including descendants and the suite UID.
        reply = run([binary, "-nP", "-t", "-a", "-p", f"^{os.getpid()}", "+D", os.fspath(path)],
                    deadline_s=remaining, grace_s=0.05, max_output_bytes=4096,
                    env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"})
    except OSError:
        return False
    return (not reply.timed_out and not reply.truncated and reply.rc == 1
            and not reply.stdout and not reply.stderr)


def _spool_manifest(fd: int) -> dict[str, tuple[int, ...]] | None:
    with os.scandir(fd) as entries:
        found = {}
        for entry in entries:
            if entry.name not in ("payload", "payload.partial"):
                return None
            item = entry.stat(follow_symlinks=False)
            if not stat.S_ISREG(item.st_mode) or item.st_uid != os.geteuid() or item.st_nlink != 1:
                return None
            found[entry.name] = (item.st_dev, item.st_ino, item.st_mode, item.st_uid, item.st_nlink,
                                 item.st_size, item.st_mtime_ns, item.st_ctime_ns)
        return found


def _retire_suite_spool(receiver: WorkerReservations, actor: str, nonce: str, work: Path,
                        stop_at: float, *, require_expired: bool) -> bool:
    """Never traverse a candidate path or release the unprivileged suite workspace."""
    run_id = _suite_run(actor)
    if run_id is None or not _valid_nonce(nonce) or time.monotonic() >= stop_at:
        return False
    try:
        with private_lock({"namespace": "suite-upload", "name": nonce}, deadline_s=0,
                          state_dir=os.fspath(receiver.state_dir)):
            root_fd = os.open(receiver.root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                root = os.fstat(root_fd)
                device, inode = root.st_dev, root.st_ino
                grant = receiver._load(device).get(nonce)
                child = work / run_id
                if (root.st_uid != os.geteuid() or root.st_mode & 0o077
                        or _root_identity(work)[0] != device or grant is None or grant.actor != actor
                        or grant.inode != inode or ((require_expired or not grant.entered)
                                                    and grant.expires_ns > time.monotonic_ns())
                        or not _absent(child)):
                    return False
                try:
                    descriptor = os.open(nonce, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root_fd)
                except FileNotFoundError:
                    pass
                else:
                    try:
                        own = os.fstat(descriptor)
                        if not grant.entered or own.st_dev != device or own.st_uid != os.geteuid() or own.st_mode & 0o077:
                            return False
                        manifest = _spool_manifest(descriptor)
                        if manifest is None or not _spool_clear(receiver.root / nonce, stop_at):
                            return False
                        current = os.stat(nonce, dir_fd=root_fd, follow_symlinks=False)
                        if (time.monotonic() >= stop_at or _root_identity(receiver.root) != (device, inode)
                                or (current.st_dev, current.st_ino) != (own.st_dev, own.st_ino)
                                or not _absent(child) or _spool_manifest(descriptor) != manifest):
                            return False
                        for name in manifest:
                            os.unlink(name, dir_fd=descriptor)
                        os.rmdir(nonce, dir_fd=root_fd)
                        os.fsync(root_fd)
                    finally:
                        os.close(descriptor)
            finally:
                os.close(root_fd)
    except (PrivateLockError, OSError, ValueError, RecursionError):
        return False
    return receiver.settle(actor, nonce, deadline_at=stop_at)


def _finish_suite(receiver: WorkerReservations, actor: str, nonce: str, run_id: str, deadline: float) -> bool:
    work = _suite_destination(receiver, actor, run_id)
    return _retire_suite_spool(receiver, actor, nonce, work, deadline, require_expired=False)


def _receive_main() -> int:
    # Internal fixed invocation of the worker role, not an operator entrypoint.
    parser = argparse.ArgumentParser(description="Receive one worker-admitted payload over stdin.")
    parser.add_argument("--authority", type=Path, required=True)
    parser.add_argument("--operation", choices=("receive", "offer", "receive-suite", "finish-suite"), default="receive")
    parser.add_argument("--actor", required=True)
    parser.add_argument("--nonce")
    parser.add_argument("--size", type=int, default=0)
    parser.add_argument("--build-bytes", type=int, default=0)
    parser.add_argument("--sha256")
    parser.add_argument("--run-id")
    parser.add_argument("--identity")
    parser.add_argument("--deadline-s", type=int, required=True)
    args = parser.parse_args()
    try:
        if not 1 <= args.deadline_s <= 180:
            raise ValueError("invalid receive budget")
        receiver = _receiving_worker(args.authority)
    except (OSError, ValueError, RecursionError):
        print(json.dumps({"outcome": "NO_UPLOAD"}), flush=True)
        return 2
    deadline = time.monotonic() + args.deadline_s
    if args.operation == "offer":
        try:
            work = _suite_destination(receiver, args.actor, args.actor.removeprefix("suite:"))
        except (OSError, ValueError, KeyError):
            print(json.dumps({"outcome": "PROOF_UNAVAILABLE"}), flush=True)
            return 2
        retired = 0

        def reclaim(deficit: int, stop_at: float) -> None:
            nonlocal retired
            retired = receiver.reclaim_expired_suite_spools(deficit, stop_at, suite_work=work)

        # Both the root-owned wire spool and the suite extraction can coexist.
        result = receiver.issue(args.actor, TransferNeed(WORKER_FLOOR_BYTES, args.build_bytes, 2 * args.size),
                                reclaim, deadline_at=deadline)
        print(json.dumps({**asdict(result), "actor": args.actor, "size": args.size,
                          "reclaimed_attempts": retired}), flush=True)
        return 0 if result.outcome == "READY" else 2
    if not _valid_nonce(args.nonce):
        print(json.dumps({"outcome": "NO_UPLOAD"}), flush=True)
        return 2
    active = False
    try:
        if args.operation == "finish-suite":
            active = True  # a failed settlement does not say anything about prior input
            settled = _finish_suite(receiver, args.actor, args.nonce, args.run_id or "", deadline)
            print(json.dumps({"outcome": "SETTLED" if settled else "RETAINED"}), flush=True)
            return 0 if settled else 3
        suite = None
        if args.operation == "receive-suite":
            if not isinstance(args.run_id, str) or not isinstance(args.identity, str) or not _valid_nonce(args.identity):
                raise ValueError("invalid suite proof binding")
            work = _suite_destination(receiver, args.actor, args.run_id)
            suite = (work, _root_identity(work), args.run_id, args.identity)
            device, _ = _root_identity(receiver.root)
            grant = receiver._load(device).get(args.nonce)
            if grant is None or grant.stage != 2 * args.size:
                raise ValueError("payload size differs from the reserved suite frame")
        with receiver._receive_locked(args.actor, args.nonce, _DeadlineInput(sys.stdin.fileno(), deadline),
                                      size=args.size, sha256=args.sha256, deadline_at=deadline) as (upload, receipt):
            active = True
            if suite is not None:
                work, work_identity, run_id, identity = suite
                _publish_suite(receiver, args.actor, args.nonce, upload, work, work_identity, run_id, identity, deadline)
                response = {"outcome": "UPLOADED", "run_id": run_id,
                            "identity": identity, "sha256": receipt.sha256}
            else:
                response = {"outcome": "RECEIVED", **asdict(receipt)}
    except UploadStartError as error:
        print(json.dumps({"outcome": error.outcome}), flush=True)
        return 2 if error.outcome == "NO_UPLOAD" else 3
    except (KeyError, ValueError, OSError, PrivateLockError, RecursionError):
        print(json.dumps({"outcome": "START_UNKNOWN" if active else "NO_UPLOAD"}), flush=True)
        return 3 if active else 2
    print(json.dumps(response), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(_receive_main())

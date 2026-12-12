"""Before-upload disk contract: decisions and writes, never a simulated cleanup receipt."""
from __future__ import annotations

from collections.abc import Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
from dataclasses import replace
import hashlib
import importlib
import io
import json
import os
from pathlib import Path
import sys
import tarfile
from threading import Event
import time
from types import SimpleNamespace
from typing import TYPE_CHECKING, BinaryIO, Protocol
import unittest
from unittest.mock import patch

if TYPE_CHECKING:
    from scripts.kitlib_run import RunResult

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
worker = importlib.import_module("suite-worker-lease")
locks = importlib.import_module("kitlib_lock")
owned_tmp = importlib.import_module("kitlib_tmp").owned_tmp
run = importlib.import_module("kitlib_run").run

# Fixture custody, not the receiver's separate product deadline. An outer
# watchdog reaps the entire child group, including when a test assertion fails.
CHILD_WATCH_S = 10.0
# The group runner may spend its termination grace and final drain reaping.
CHILD_JOIN_S = CHILD_WATCH_S + 3


@contextmanager
def open_input_child(argv: list[str], *, fds: tuple[int, ...] = (),
                     ready_line: bytes | None = None) -> Iterator[tuple[BinaryIO, Event, Future[RunResult]]]:
    """Use a real pipe whose write end stays open until the test lets it close."""
    input_fd, write_fd = os.pipe()
    ready = Event()
    prefix = bytearray()

    def observe(stream: str, data: bytes) -> None:
        if stream == "stdout" and ready_line is not None and not ready.is_set():
            prefix.extend(data[:len(ready_line) - len(prefix)])
            if prefix == ready_line:
                ready.set()

    try:
        with ThreadPoolExecutor(max_workers=1) as pool, os.fdopen(write_fd, "wb", buffering=0) as pipe:
            result = pool.submit(run, ["/bin/bash", "-c", 'fd=$1; shift; exec "$@" <&"$fd"',
                                       "fixture-input", str(input_fd), *argv],
                                 deadline_s=CHILD_WATCH_S, inherit_fds=(input_fd, *fds), on_output=observe)
            yield pipe, ready, result
    finally:
        # Keep the inherited descriptor open until the runner has reaped its group.
        os.close(input_fd)

FLOOR = 32_212_254_720
STAGE = 136_462_336
PEER = 4_194_304
BUILD = 2_097_152
NEEDED = FLOOR + STAGE + PEER + BUILD


class AdmissionReceipt(Protocol):
    outcome: str
    before_bytes: int | None
    after_bytes: int | None
    required_bytes: int | None


class BeforeUpload(unittest.TestCase):
    def exercise(self, free: list[int | None], *, now_expired: bool = False, foreign: bool = False,
                 reserve_ok: bool = True, busy: bool = False, expired_in_reserve: bool = False,
                 added_peer_bytes: int = 0) -> tuple[AdmissionReceipt, list[object]]:
        events: list[object] = []
        with owned_tmp("suite-storage-admission-test") as directory:
            root = Path(directory) / "work"
            root.mkdir()
            state = Path(directory) / "state"
            state.mkdir(mode=0o700)
            root_info = root.stat()
            device = root_info.st_dev
            key = {"namespace": "suite-storage", "name": f"device-{device}"}
            readings = iter(free)
            clock = time.monotonic()
            expires = clock + (-1 if now_expired else 2)
            peers = PEER

            def measure() -> object:
                value = next(readings)
                events.append(("measure", value))
                if value is None:
                    return None
                return worker.Headroom(device + int(foreign), value, peers)

            def reclaim(deficit: int, deadline: float) -> None:
                nonlocal peers
                self.assertEqual(deadline, expires)
                self.assertGreater(deadline, clock)
                # A retiring owner may itself need the device lock to settle its grant.
                with locks.private_lock(key, deadline_s=0, state_dir=os.fspath(state)):
                    peers += added_peer_bytes
                events.append(("reclaim", deficit))
                # A successful return conveys no available-byte evidence.

            def reserve(device_id: int, inode: int, reserved: int, deadline: float) -> bool:
                nonlocal clock
                events.append(("reserve", reserved))
                self.assertEqual((device_id, inode, deadline), (device, root_info.st_ino, expires))
                if expired_in_reserve:
                    clock = expires
                return reserve_ok

            def admit() -> AdmissionReceipt:
                with patch.object(worker, "time", SimpleNamespace(monotonic=lambda: clock)):
                    return worker.reserve_before_upload(
                        root, state, worker.TransferNeed(FLOOR, BUILD, STAGE), measure, reserve, reclaim,
                        deadline_at=expires,
                    )

            if busy:
                with locks.private_lock(key, deadline_s=0, state_dir=os.fspath(state)):
                    result = admit()
            else:
                result = admit()
        return result, events

    def test_recovers_before_first_upload_reservation(self) -> None:
        result, events = self.exercise([FLOOR + 15_405_056, NEEDED])
        self.assertEqual(result.outcome, "READY")
        self.assertEqual(result.required_bytes, NEEDED)
        self.assertEqual(result.before_bytes, FLOOR + 15_405_056)
        self.assertEqual(result.after_bytes, NEEDED)
        self.assertEqual(events, [("measure", FLOOR + 15_405_056),
                                  ("reclaim", NEEDED - FLOOR - 15_405_056),
                                  ("measure", NEEDED), ("reserve", BUILD + STAGE)])

    def test_still_short_never_publishes_a_source_reservation(self) -> None:
        result, events = self.exercise([32_091_197_440, NEEDED - 1])
        self.assertEqual(result.outcome, "HEADROOM_UNAVAILABLE")
        self.assertEqual(result.after_bytes, NEEDED - 1)
        self.assertEqual(events, [("measure", 32_091_197_440), ("reclaim", NEEDED - 32_091_197_440),
                                  ("measure", NEEDED - 1)])

    def test_peer_reservation_during_reclaim_is_charged_before_own_upload(self) -> None:
        result, events = self.exercise([NEEDED - 1, NEEDED], added_peer_bytes=1)
        self.assertEqual(result.outcome, "HEADROOM_UNAVAILABLE")
        self.assertEqual(result.required_bytes, NEEDED + 1)
        self.assertEqual(events, [("measure", NEEDED - 1), ("reclaim", 1), ("measure", NEEDED)])

    def test_expiry_during_durable_reserve_never_returns_ready(self) -> None:
        result, events = self.exercise([NEEDED], expired_in_reserve=True)
        self.assertEqual(result.outcome, "DEADLINE")
        self.assertEqual(events, [("measure", NEEDED), ("reserve", BUILD + STAGE)])

    def test_healthy_worker_reserves_once_without_reclaim(self) -> None:
        result, events = self.exercise([NEEDED])
        self.assertEqual(result.outcome, "READY")
        self.assertEqual(events, [("measure", NEEDED), ("reserve", BUILD + STAGE)])

    def test_unknown_or_other_mount_authorizes_no_action(self) -> None:
        for free, foreign in ((None, False), (NEEDED, True)):
            with self.subTest(free=free, foreign=foreign):
                result, events = self.exercise([free], foreign=foreign)
                self.assertEqual(result.outcome, "PROOF_UNAVAILABLE")
                self.assertEqual(events, [("measure", free)])

    def test_conflicting_fence_and_missing_persisted_reservation_refuse(self) -> None:
        result, events = self.exercise([], now_expired=True)
        self.assertEqual((result.outcome, events), ("DEADLINE", []))
        result, events = self.exercise([], busy=True)
        self.assertEqual((result.outcome, events), ("DEADLINE", []))
        result, events = self.exercise([NEEDED], reserve_ok=False)
        self.assertEqual(result.outcome, "PROOF_UNAVAILABLE")
        self.assertEqual(events, [("measure", NEEDED), ("reserve", BUILD + STAGE)])


class DurableWorkerGrant(unittest.TestCase):
    def setUp(self) -> None:
        context = owned_tmp("worker-grant-durable")
        self.addCleanup(context.__exit__, None, None, None)
        self.directory = Path(context.__enter__())
        self.root = self.directory / "work"
        self.root.mkdir()
        self.state = self.directory / "state"
        self.state.mkdir(mode=0o700)
        self.device = self.root.stat().st_dev
        self.table = self.state / f"storage-device-{self.device}.json"
        self.boot = "boot-a"
        self.ledger = worker.WorkerReservations(self.root, self.state, self.boot)

    def initialize(self) -> None:
        self.table.touch(mode=0o600)
        self.table.write_text(json.dumps({"version": 1, "boot": self.boot, "device": self.device, "grants": {}}))

    def request(self, nonce: str, actor: str = "rch:one") -> AdmissionReceipt:
        def must_not_reclaim(_deficit: int, _deadline: float) -> None:
            self.fail("small grants must not reclaim in the owned fixture")
        return self.ledger._reserve(actor, nonce, worker.TransferNeed(0, 4096, 4096), must_not_reclaim,
                                    deadline_at=time.monotonic() + 2)

    def test_competing_offers_for_one_authenticated_attempt_issue_one_nonce(self) -> None:
        self.initialize()
        deadline = time.monotonic() + 2

        def offer(_index: int):
            ledger = worker.WorkerReservations(self.root, self.state, self.boot)
            return ledger.issue("suite:attempt", worker.TransferNeed(0, 4096, 4096),
                                lambda _deficit, _deadline: self.fail("unexpected disk deficit"),
                                deadline_at=deadline)

        with ThreadPoolExecutor(max_workers=2) as workers:
            results = list(workers.map(offer, range(2)))
        self.assertCountEqual([result.outcome for result in results], ["READY", "PROOF_UNAVAILABLE"])
        winner = next(result.nonce for result in results if result.outcome == "READY")
        self.assertIsNone(next(result.nonce for result in results if result.outcome != "READY"))
        with self.ledger.open_upload("suite:attempt", winner, deadline_at=deadline):
            self.assertEqual(sorted(path.name for path in self.root.iterdir()), [winner])

    def test_durable_grant_enters_once_after_reconnect_and_refuses_foreign_actor(self) -> None:
        self.initialize()
        nonce = "a" * 64
        self.assertEqual(self.request(nonce).outcome, "READY")
        reopened = worker.WorkerReservations(self.root, self.state, self.boot)
        deadline = time.monotonic() + 1
        self.assertFalse(reopened.enter("suite:foreign", nonce, deadline_at=deadline))
        self.assertTrue(reopened.enter("rch:one", nonce, deadline_at=deadline))
        self.assertFalse(reopened.enter("rch:one", nonce, deadline_at=deadline))
        self.assertEqual(self.request(nonce).outcome, "PROOF_UNAVAILABLE")
        self.assertEqual(list(self.root.iterdir()), [])

    def test_first_payload_write_is_inside_the_grant_and_writer_lease(self) -> None:
        self.initialize()
        nonce = "e" * 64
        self.assertEqual(self.request(nonce).outcome, "READY")
        deadline = time.monotonic() + 1
        self.assertEqual(list(self.root.iterdir()), [])
        with self.assertRaisesRegex(worker.UploadStartError, "^NO_UPLOAD$"):
            with self.ledger.open_upload("suite:foreign", nonce, deadline_at=deadline):
                self.fail("foreign actor reached the first payload write")
        self.assertEqual(list(self.root.iterdir()), [])
        with self.ledger.open_upload("rch:one", nonce, deadline_at=deadline) as upload:
            with self.assertRaises(locks.PrivateLockError):
                locks.private_lock({"namespace": "suite-upload", "name": nonce}, deadline_s=0,
                                   state_dir=os.fspath(self.state))
            fd = os.open("payload", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=upload.directory_fd)
            with os.fdopen(fd, "wb") as output:
                output.write(b"worker-payload")
        with self.assertRaisesRegex(worker.UploadStartError, "^NO_UPLOAD$"):
            with self.ledger.open_upload("rch:one", nonce, deadline_at=deadline):
                self.fail("replayed grant reached the first payload write")
        self.assertEqual((self.root / nonce / "payload").read_bytes(), b"worker-payload")

    def test_child_keeps_writer_lease_when_launcher_disconnects(self) -> None:
        self.initialize()
        nonce = "2" * 64
        self.assertEqual(self.request(nonce).outcome, "READY")
        deadline = time.monotonic() + 2
        with ExitStack() as children:
            with self.ledger.open_upload("rch:one", nonce, deadline_at=deadline) as upload:
                pipe, ready, child = children.enter_context(open_input_child(
                    [sys.executable, "-I", "-B", "-c",
                     "import os, sys; print('ready', flush=True); assert sys.stdin.buffer.read(1) == b'x'; "
                     "fd = os.open('child', os.O_WRONLY|os.O_CREAT|os.O_EXCL, 0o600, dir_fd=int(sys.argv[1])); "
                     "os.write(fd, b'held'); os.close(fd)", str(upload.directory_fd)],
                    fds=(upload.directory_fd, upload.lease_fd), ready_line=b"ready\n"))
                self.assertTrue(ready.wait(CHILD_WATCH_S), "child did not inherit the writer lease")
            key = {"namespace": "suite-upload", "name": nonce}
            self.assertFalse(self.ledger.settle("rch:one", nonce, deadline_at=deadline))
            with self.assertRaises(locks.PrivateLockError):
                locks.private_lock(key, deadline_s=0, state_dir=os.fspath(self.state))
            pipe.write(b"x")
            result = child.result(timeout=CHILD_JOIN_S)
            self.assertEqual(result.rc, 0, result.stderr.decode())
            with locks.private_lock(key, deadline_s=0, state_dir=os.fspath(self.state)):
                self.assertEqual((self.root / nonce / "child").read_bytes(), b"held")
            self.assertFalse(self.ledger.settle("rch:one", nonce, deadline_at=time.monotonic() + 1))
            with self.assertRaisesRegex(worker.UploadStartError, "^NO_UPLOAD$"):
                with self.ledger.open_upload("rch:one", nonce, deadline_at=time.monotonic() + 1):
                    self.fail("settled child allowed a second writer")

    def test_expired_grant_and_short_headroom_leave_no_upload_directory(self) -> None:
        self.initialize()
        nonce = "f" * 64
        self.assertEqual(self.request(nonce).outcome, "READY")
        record = json.loads(self.table.read_text())
        record["grants"][nonce]["expires_ns"] = time.monotonic_ns()
        self.table.write_text(json.dumps(record))
        deadline = time.monotonic() + 2
        with self.assertRaisesRegex(worker.UploadStartError, "^NO_UPLOAD$"):
            with self.ledger.open_upload("rch:one", nonce, deadline_at=deadline):
                self.fail("expired grant reached first write")
        tried: list[int] = []
        short = self.ledger._reserve("rch:second", "1" * 64, worker.TransferNeed(worker.MAX_BYTES - 8192, 4096, 4096),
                                    lambda deficit, _deadline: tried.append(deficit), deadline_at=deadline)
        self.assertEqual(short.outcome, "HEADROOM_UNAVAILABLE")
        self.assertEqual(len(tried), 1)
        self.assertGreater(tried[0], 0)
        with self.assertRaisesRegex(worker.UploadStartError, "^NO_UPLOAD$"):
            with self.ledger.open_upload("rch:second", "1" * 64, deadline_at=deadline):
                self.fail("short worker reached first write")
        self.assertEqual(list(self.root.iterdir()), [])

    def test_receive_uses_stage_budget_not_remaining_build_bytes(self) -> None:
        self.initialize()
        nonce = "3" * 64
        self.assertEqual(self.request(nonce).outcome, "READY")
        blob = b"x" * 4097  # Larger than staging, smaller than staging + build.
        source = io.BytesIO(blob)
        with self.assertRaisesRegex(worker.UploadStartError, "^NO_UPLOAD$"):
            self.ledger.receive("rch:one", nonce, source, size=len(blob), sha256=hashlib.sha256(blob).hexdigest(),
                                deadline_at=time.monotonic() + 1)
        self.assertEqual(source.tell(), 0)
        self.assertEqual(list(self.root.iterdir()), [])

    def test_receive_publishes_only_identical_bytes_within_declared_stage(self) -> None:
        self.initialize()
        data = b"payload"
        checksum = hashlib.sha256(data).hexdigest()
        for i, body, digest in (("4", data + b"x", checksum), ("5", data[:-1], checksum),
                                ("6", data, "0" * 64), ("7", data, checksum)):
            nonce = i * 64
            with self.subTest(nonce=i):
                actor = f"rch:{i}"
                self.assertEqual(self.request(nonce, actor).outcome, "READY")
                source = io.BytesIO(body)
                kwargs = {"size": len(data), "sha256": digest, "deadline_at": time.monotonic() + 1}
                if i == "7":
                    receipt = self.ledger.receive(actor, nonce, source, **kwargs)
                    self.assertEqual((receipt.size, receipt.sha256), (len(data), checksum))
                    self.assertEqual((self.root / nonce / "payload").read_bytes(), data)
                    self.assertFalse((self.root / nonce / "payload.partial").exists())
                else:
                    with self.assertRaisesRegex(worker.UploadStartError, "^PAYLOAD_INCOMPLETE$"):
                        self.ledger.receive(actor, nonce, source, **kwargs)
                    self.assertFalse((self.root / nonce / "payload").exists())
                    self.assertLessEqual((self.root / nonce / "payload.partial").stat().st_size, len(data))

    def test_settlement_releases_absent_owned_debt_without_granting_second_entry(self) -> None:
        self.initialize()
        nonce = "8" * 64
        self.assertEqual(self.request(nonce).outcome, "READY")
        deadline = time.monotonic() + 2
        self.assertFalse(self.ledger.settle("rch:one", nonce, deadline_at=deadline))
        # Model a worker dying after the entered grant is durable but before
        # its first namespace write: no attempt directory or writer survives.
        self.assertTrue(self.ledger.enter("rch:one", nonce, deadline_at=deadline))
        before = self.request("9" * 64, "rch:second")
        self.assertEqual(before.required_bytes, 2 * 8192)
        self.assertFalse(self.ledger.settle("suite:foreign", nonce, deadline_at=deadline))
        self.assertTrue(self.ledger.settle("rch:one", nonce, deadline_at=deadline))
        self.assertFalse(self.ledger.enter("rch:one", nonce, deadline_at=deadline))
        after = self.request("a" * 64, "rch:next")
        self.assertEqual(after.required_bytes, before.required_bytes)
        self.assertEqual(list(self.root.iterdir()), [])

    @unittest.skipUnless(sys.platform.startswith("linux"), "worker boot identity uses Linux procfs")
    def test_receiver_process_refuses_before_read_and_bounds_missing_eof(self) -> None:
        self.boot = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
        self.ledger = worker.WorkerReservations(self.root, self.state, self.boot)
        self.initialize()
        config = self.state / "receiver.json"
        config.touch(mode=0o600)
        config.write_text(json.dumps({"version": 1, "root": str(self.root), "state_dir": str(self.state)}))
        program = worker.__file__
        assert program is not None

        def command(nonce: str, data: bytes, actor: str = "rch:one") -> list[str]:
            return [sys.executable, "-B", program, "--authority", str(config), "--actor", actor,
                    "--nonce", nonce, "--size", str(len(data)), "--sha256", hashlib.sha256(data).hexdigest(),
                    "--deadline-s", "1"]

        nonce = "b" * 64
        self.assertEqual(self.request(nonce).outcome, "READY")
        with open_input_child(command(nonce, b"x" * 4097)) as (_pipe, _ready, oversized):
            result = oversized.result(timeout=CHILD_JOIN_S)  # stdin is still open; it must not have been read
            self.assertEqual(result.rc, 2)
            self.assertEqual(json.loads(result.stdout), {"outcome": "NO_UPLOAD"})
            self.assertEqual(list(self.root.iterdir()), [])

        with open_input_child(command(nonce, b"x")) as (pipe, _ready, held):
            pipe.write(b"x")
            result = held.result(timeout=CHILD_JOIN_S)  # sender never half-closes the pipe
            self.assertEqual(result.rc, 3)
            self.assertEqual(json.loads(result.stdout), {"outcome": "PAYLOAD_INCOMPLETE"})
            self.assertFalse((self.root / nonce / "payload").exists())

        other = "c" * 64
        self.assertEqual(self.request(other, "rch:second").outcome, "READY")
        done = run(command(other, b"x", "rch:second"), stdin=b"x", deadline_s=CHILD_WATCH_S)
        self.assertEqual(done.rc, 0, done.stderr.decode())
        self.assertEqual(json.loads(done.stdout), {"outcome": "RECEIVED", "size": 1,
                                                  "sha256": hashlib.sha256(b"x").hexdigest()})
        self.assertEqual((self.root / other / "payload").read_bytes(), b"x")

    def test_stage_transport_carries_the_complete_isolated_receiver(self) -> None:
        scripts = Path(__file__).resolve().parents[2] / "scripts"
        uploaded = self.directory / "captured-storage-closure"
        bin_dir = self.directory / "bin"
        bin_dir.mkdir()
        ssh = bin_dir / "ssh"
        ssh.write_text(f"#!{sys.executable}\n" + """
import base64, hashlib, json, os, pathlib, runpy, sys, zlib
expected, wire = sys.argv[-2:]
if len(wire) > 90_000: raise SystemExit("receiver closure cannot fit transport argv")
plain = zlib.decompress(base64.b64decode(wire, validate=True))
if hashlib.sha256(plain).hexdigest() != expected: raise SystemExit("transport digest mismatch")
root = pathlib.Path(os.environ["SUITE_TEST_UPLOAD"])
root.mkdir(mode=0o700)
files = json.loads(plain)
for name, source in files.items():
    if pathlib.Path(name).name != name: raise SystemExit("nonlocal closure entry")
    (root / name).write_bytes(source.encode())
# Run the true delivered worker module from the captured wire, not the source tree.
sys.path.insert(0, str(root))
runpy.run_path(str(root / "suite-worker-lease.py"))
for module in ("kitlib_io", "kitlib_lock", "kitlib_run", "pysafe"):
    if pathlib.Path(sys.modules[module].__file__).parent != root:
        raise SystemExit("missing isolated receiver import " + module)
print("STORAGE_RECEIVER_STAGED " + expected)
""")
        ssh.chmod(0o700)
        result = run(["/bin/sh", scripts / "suite-worker-setup.sh", "--host", "root@fixture.invalid", "--stage-storage"],
                     env={**os.environ, "PATH": f"{bin_dir}:/usr/bin:/bin", "PYTHONNOUSERSITE": "1",
                          "PYTHONDONTWRITEBYTECODE": "1", "SUITE_TEST_UPLOAD": str(uploaded)},
                     deadline_s=CHILD_WATCH_S)
        self.assertEqual(result.rc, 0, result.stderr.decode())
        self.assertTrue(result.stdout.startswith(b"STORAGE_RECEIVER_STAGED "), result.stdout)
        self.assertEqual({file.name for file in uploaded.iterdir()},
                         {"suite-worker-lease.py", "kitlib_io.py", "kitlib_lock.py", "kitlib_run.py", "pysafe.py"})
        for child in uploaded.iterdir():
            self.assertEqual(child.read_bytes(), (scripts / child.name).read_bytes())

    def test_publisher_extracts_verified_payload_only_with_inherited_writer_lease(self) -> None:
        self.initialize()
        home = self.directory / "suite-home"
        work = home / "work"
        work.mkdir(parents=True)
        run_id, identity = "run-" + "3" * 16, "b" * 64
        actor = f"suite:{run_id}"
        payload = b"candidate bytes are streamed through the suite publisher\n"
        archive = io.BytesIO()
        with tarfile.open(fileobj=archive, mode="w") as tar:
            entry = tarfile.TarInfo("candidate.txt")
            entry.size = len(payload)
            tar.addfile(entry, io.BytesIO(payload))
        wire = archive.getvalue()
        offered = self.ledger.issue(actor, worker.TransferNeed(0, 0, 2 * len(wire)),
                                    lambda *_: self.fail("fixture exhausted disk"),
                                    deadline_at=time.monotonic() + 2)
        self.assertEqual(offered.outcome, "READY")
        nonce = offered.nonce
        self.assertIsNotNone(nonce)
        self.ledger.receive(actor, nonce, io.BytesIO(wire), size=len(wire),
                            sha256=hashlib.sha256(wire).hexdigest(), deadline_at=time.monotonic() + 2)
        lock_path = locks.resolve_lock({"namespace": "suite-upload", "name": nonce}, os.fspath(self.state))["path"]
        lease_gate = """
import fcntl, os, sys
expected = os.stat(sys.argv[1])
for name in os.listdir("/dev/fd"):
    if not name.isdecimal():
        continue
    fd = int(name)
    try:
        actual = os.fstat(fd)
    except OSError:
        continue
    if (actual.st_dev, actual.st_ino) == (expected.st_dev, expected.st_ino):
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        break
else:
    raise SystemExit("publisher did not inherit the attempt's writer lease")
os.execv(sys.argv[2], sys.argv[2:])
"""

        diagnostic = b""

        def run_as_fixture_user(argv, **kwargs):
            # Substitute only the host privilege changer. Descriptor
            # restoration, the group runner and the extraction are real.
            nonlocal diagnostic
            i = argv.index("/usr/sbin/runuser")
            suite_command = argv[argv.index("--", i) + 1:]
            result = run([*argv[:i], sys.executable, "-I", "-B", "-c", lease_gate, lock_path, *suite_command], **kwargs)
            diagnostic = result.stderr
            return result

        with patch.object(worker.pwd, "getpwnam", return_value=SimpleNamespace(pw_dir=str(home))), \
                patch.object(worker, "run", side_effect=run_as_fixture_user):
            try:
                worker._publish_suite(self.ledger, actor, nonce, run_id, identity, time.monotonic() + CHILD_WATCH_S)
            except worker.UploadStartError as error:
                self.fail(f"verified payload could not publish under its writer lease: {error}: {diagnostic.decode()}")
        published = work / run_id
        self.assertEqual((published / "identity").read_text(), identity + "\n")
        self.assertEqual((published / "candidate.txt").read_bytes(), payload)
        self.assertTrue((published / "uploaded").is_file())

    def test_actual_open_file_blocks_reclaim_and_only_its_expired_owner_can_retire(self) -> None:
        self.initialize()
        self.root.chmod(0o700)
        work = self.directory / "suite-work"
        work.mkdir()
        actor, nonce = "suite:run-" + "8" * 16, "8" * 64
        live_actor, live_nonce = "suite:run-" + "9" * 16, "9" * 64
        unknown = self.root / ("a" * 64)
        unknown.mkdir(mode=0o700)
        (unknown / "payload").write_bytes(b"foreign")
        payload = b"owned bytes"
        digest = hashlib.sha256(payload).hexdigest()
        for owner, token in ((actor, nonce), (live_actor, live_nonce)):
            self.assertEqual(self.request(token, owner).outcome, "READY")
            self.ledger.receive(owner, token, io.BytesIO(payload), size=len(payload), sha256=digest,
                                deadline_at=time.monotonic() + 2)
        rows = self.ledger._load(self.device)
        rows[nonce] = replace(rows[nonce], expires_ns=time.monotonic_ns() - 1)
        # Keep the control unexpired while lsof scans a loaded host.
        rows[live_nonce] = replace(rows[live_nonce], expires_ns=time.monotonic_ns() + 60_000_000_000)
        self.ledger._save(self.device, rows)
        held_payload = self.root / nonce / "payload"
        claimed = "suite:run-" + "7" * 16
        need = worker.TransferNeed(8192, 0, 2048)

        def offer():
            # Hold filesystem traffic outside our fixture constant, but tie
            # the refreshed reading to the physical fate of this exact spool.
            def measured(_root: Path) -> SimpleNamespace:
                return SimpleNamespace(f_bavail=4 if held_payload.exists() else 5, f_frsize=4096)
            with patch.object(worker.os, "statvfs", side_effect=measured):
                return self.ledger.issue(claimed, need, lambda deficit, stop_at:
                                         self.ledger.reclaim_expired_suite_spools(deficit, stop_at, suite_work=work),
                                         deadline_at=time.monotonic() + 4)

        with open_input_child([sys.executable, "-I", "-B", "-c",
                               "import sys; f=open(sys.argv[1], 'rb'); print('held', flush=True); "
                               "sys.stdin.buffer.read(1); print(f.read().decode())",
                               os.fspath(held_payload)], ready_line=b"held\n") as (pipe, ready, child):
            self.assertTrue(ready.wait(CHILD_WATCH_S), "holder did not open its fd")
            refused = offer()
            self.assertEqual((refused.outcome, refused.before_bytes, refused.after_bytes),
                             ("HEADROOM_UNAVAILABLE", 16_384, 16_384))
            self.assertIsNone(refused.nonce)
            with self.assertRaisesRegex(worker.UploadStartError, "^NO_UPLOAD$"):
                with self.ledger.open_upload(claimed, "7" * 64, deadline_at=time.monotonic() + 1):
                    self.fail("short worker reached the first payload write")
            self.assertFalse((self.root / ("7" * 64)).exists())
            self.assertEqual(held_payload.read_bytes(), payload)
            pipe.write(b"x")
            result = child.result(timeout=CHILD_JOIN_S)
            self.assertEqual((result.rc, result.stdout, result.stderr), (0, b"held\n" + payload + b"\n", b""))

        queued = work / actor.removeprefix("suite:")
        queued.mkdir()
        self.assertEqual(self.ledger.reclaim_expired_suite_spools(
            1, time.monotonic() + 4, suite_work=work), 0, "queued/active workspace was ignored")
        queued.rmdir()
        admitted = offer()
        self.assertEqual((admitted.outcome, admitted.before_bytes, admitted.after_bytes, admitted.required_bytes),
                         ("READY", 16_384, 20_480, 18_432))
        self.assertIn(admitted.nonce, self.ledger._load(self.device))
        self.assertFalse(held_payload.parent.exists())
        self.assertNotIn(nonce, self.ledger._load(self.device))
        self.assertEqual((self.root / live_nonce / "payload").read_bytes(), payload)
        self.assertIn(live_nonce, self.ledger._load(self.device))
        self.assertEqual((unknown / "payload").read_bytes(), b"foreign")

    def test_stale_retry_refuses_when_the_owner_grant_is_renewed_before_effect(self) -> None:
        self.initialize()
        self.root.chmod(0o700)
        work = self.directory / "suite-work"
        work.mkdir()
        nonce = "6" * 64
        actor = "suite:run-" + "6" * 16
        self.assertEqual(self.request(nonce, actor).outcome, "READY")
        protected = b"the renewed owner's spool"
        self.ledger.receive(actor, nonce, io.BytesIO(protected), size=len(protected),
                            sha256=hashlib.sha256(protected).hexdigest(), deadline_at=time.monotonic() + 2)
        spool = self.root / nonce / "payload"
        inode = spool.stat().st_ino
        rows = self.ledger._load(self.device)
        expired = replace(rows[nonce], expires_ns=time.monotonic_ns() - 1)
        rows[nonce] = expired
        self.ledger._save(self.device, rows)
        retired = worker._retire_suite_spool
        renewed = replace(expired, expires_ns=time.monotonic_ns() + 60_000_000_000)
        entered: list[str] = []

        def publish_new_expiry(receiver, who, token, path, stop, *, require_expired):
            entered.append(token)
            # The sweep already selected the expired snapshot. Publish the
            # replacement under the real device lock before the effect recheck.
            with locks.private_lock({"namespace": "suite-storage", "name": f"device-{self.device}"},
                                    deadline_s=0, state_dir=os.fspath(self.state)):
                current = self.ledger._load(self.device)
                self.assertEqual(current[nonce], expired)
                current[nonce] = renewed
                self.ledger._save(self.device, current)
            return retired(receiver, who, token, path, stop, require_expired=require_expired)

        with patch.object(worker, "_retire_suite_spool", side_effect=publish_new_expiry):
            count = self.ledger.reclaim_expired_suite_spools(1, time.monotonic() + 4, suite_work=work)
        self.assertEqual(entered, [nonce], "the stale sweep must reach the actual retirement boundary")
        self.assertEqual(count, 0, "a stale retry would overwrite the renewed grant")
        self.assertEqual(self.ledger._load(self.device)[nonce], renewed)
        self.assertEqual((spool.stat().st_ino, spool.read_bytes()), (inode, protected))

    def test_boot_change_and_replaced_work_root_do_not_authorize_transfer(self) -> None:
        self.initialize()
        nonce = "b" * 64
        self.assertEqual(self.request(nonce).outcome, "READY")
        deadline = time.monotonic() + 1
        after_boot = worker.WorkerReservations(self.root, self.state, "boot-b")
        self.assertFalse(after_boot.enter("rch:one", nonce, deadline_at=deadline))
        self.root.rename(self.directory / "old-work")
        self.root.mkdir()
        self.assertFalse(self.ledger.enter("rch:one", nonce, deadline_at=deadline))
        self.assertEqual(list(self.root.iterdir()), [])

    def test_missing_or_ambiguous_ledger_cannot_advertise_empty_peer_debt(self) -> None:
        self.assertEqual(self.request("c" * 64).outcome, "PROOF_UNAVAILABLE")
        self.initialize()
        good = self.table.read_text()
        self.table.write_text(good[:-1] + ', "grants": {}}')
        self.assertEqual(self.request("c" * 64).outcome, "PROOF_UNAVAILABLE")
        self.assertEqual(list(self.root.iterdir()), [])

    def test_identifier_boundaries_are_rejected_without_opening_a_grant(self) -> None:
        self.initialize()
        for actor, nonce in (("rch☃", "d" * 64), ("rch:" + "e" * 100_000, "d" * 64),
                             ("rch:one", "d" * 63 + "\n"), ("rch:one", "D" * 64)):
            with self.subTest(actor_length=len(actor), nonce_length=len(nonce)):
                self.assertEqual(self.request(nonce, actor).outcome, "PROOF_UNAVAILABLE")
        self.assertEqual(self.request("d" * 64).outcome, "READY")


if __name__ == "__main__":
    unittest.main()

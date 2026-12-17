#!/usr/bin/env python3
"""WATCHCAP1 control and isolated budget-enforcement plant."""
from __future__ import annotations

import contextlib
import datetime as dt
import hashlib
import io
import json
import os
import re
import shutil
import signal
import sys
import threading
import time
from pathlib import Path
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"
sys.path.insert(0, str(SCRIPTS))
from kitlib_run import run  # type: ignore[reportMissingImports]  # noqa: E402
from kitlib_tmp import owned_tmp  # type: ignore[reportMissingImports]  # noqa: E402
import writewatch as watch  # type: ignore[reportMissingImports]  # noqa: E402

NOW = dt.datetime(2026, 12, 13, 23, 59, 59, tzinfo=dt.timezone.utc)
LATER = NOW + dt.timedelta(seconds=2)
CAP = 4096
SLOTS = 2
STATUS_BYTES = 768  # the receipt carries the folded slot-prefix digest; 512 was below it (540 B)


def fixture(root: Path, plant: bool = False) -> None:
    source = root / "writer 🍊"
    source.write_bytes(b"observed")
    state = root / "bounded"
    historical = root / "2026-12-13.tsv"
    historical.write_bytes(b"existing retention, outside managed root\n")
    before = historical.read_bytes()
    stock_status_bytes = watch.STATUS_BYTES
    watch.STATUS_BYTES = STATUS_BYTES
    path = os.fsencode(source)
    event = path + b" Created,Updated"
    with watch.Recorder(state, CAP, SLOTS) as recorder:
        recorder.record(event, NOW)
        row = next(state.glob("slot-*.tsv")).read_bytes().splitlines()[0]
        assert row.split(b"\t", 3)[2:] == [b"Created,Updated", path]
        recorder.record(path + b"\non-the-next-line Updated", NOW)
        recorder.record(path + b" KernelDropped,MustScanSubDirs", NOW)
        recorder.oversize()
        recorder.publish(NOW)
        status = watch.coverage(state, NOW)
        assert status["state"] == "DEGRADED" and status["seen"] == 4
        assert set(status["gaps"]) == {"AMBIGUOUS_PATH", "OVERFLOW", "OVERSIZE"}
        assert status["omitted"] == 3 and status["recorded"] == 1
        try:
            with watch.Recorder(state, CAP, SLOTS):
                raise AssertionError("two writers entered the same directory")
        except BlockingIOError:
            pass
        if plant:
            watch.Recorder.fits = lambda _self, _size: True
        truncate = os.ftruncate
        evictions = 0

        def observed_truncate(fd: int, size: int) -> None:
            nonlocal evictions
            if fd == recorder.wire:
                if evictions == 0:
                    assert "RETENTION" in watch.coverage(state, LATER)["gaps"]
                evictions += 1
            truncate(fd, size)

        with patch.object(os, "ftruncate", observed_truncate):
            for _ in range(180):
                recorder.record(event, LATER)
        recorder.publish(LATER)
        size = sum(item.stat().st_size for item in state.iterdir())
        assert size <= CAP, f"WRITEWATCH_CAP_BREACH: {size} > {CAP}"
        assert evictions, "rollover did not exercise an overwrite"
        assert sum(p.stat().st_size for p in state.glob("slot-*.tsv")) <= CAP - 2 * STATUS_BYTES
        assert "RETENTION" in watch.coverage(state, LATER)["gaps"]
    assert historical.read_bytes() == before
    with watch.Recorder(state, CAP, SLOTS) as recorder:
        recorder.record(event, LATER)
        recorder.publish(LATER)
        assert "RESTART" in watch.coverage(state, LATER)["gaps"]
    assert watch.coverage(state, LATER + dt.timedelta(minutes=2))["state"] == "STALE"
    assert watch.coverage(root / "absent", NOW)["state"] == "UNKNOWN"
    for name in state.glob("slot-*.tsv"):
        assert name.read_bytes().endswith(b"\n")
        assert all(len(row.split(b"\t", 3)) == 4 for row in name.read_bytes().splitlines())
    frames = list(watch.frames(io.BytesIO(b"x" * 12 + b"\0ok\0torn"), 8))
    assert frames == [None, b"ok", None], frames
    assert json.loads((state / "coverage.json").read_bytes())["schema_version"] == "omp-kit.writewatch.v1"
    watch.STATUS_BYTES = stock_status_bytes


def check_cli_gate(root: Path) -> None:
    state = root / "cli"
    cli = [sys.executable, "-B", str(SCRIPTS / "writewatch.py"), "--state", str(state), "coverage", "--json"]

    def expect(flag: str, expected: str, rc: int) -> None:
        result = run([*cli, flag], deadline_s=10, stdin=b"")
        assert not result.timed_out and result.rc == rc and json.loads(result.stdout)["state"] == expected, result

    expect("--require-gap-free", "UNKNOWN", 1)
    now = dt.datetime.now(dt.timezone.utc)
    source = root / "cli input"
    source.write_bytes(b"record me")
    with watch.Recorder(state) as recorder:
        recorder.publish(now)
        expect("--require-gap-free", "ADVISORY", 0)  # quiet, but present
        recorder.record(os.fsencode(source) + b" Created", now)
        recorder.publish(now)
        expect("--require-gap-free", "ADVISORY", 0)
        slot = next(state.glob("slot-*.tsv"))
        saved = root / "saved-slot"
        slot.rename(saved)
        expect("--require-gap-free", "UNKNOWN", 1)
        slot.write_bytes(saved.read_bytes())
        expect("--require-bounded", "UNKNOWN", 1)  # equal bytes, wrong file
        saved.rename(slot)
        data = slot.read_bytes()
        slot.write_bytes(data[:-1])
        expect("--require-gap-free", "UNKNOWN", 1)
        slot.write_bytes(data)
        status = state / "coverage.json"
        published = watch.coverage(state, now)
        for bad in (
            {"alive": "not a bool", "gaps": 0},
            {"source": "other-observer"},
            {"started": None},
            {"started": (now + dt.timedelta(seconds=1)).isoformat()},
            {"started": now.replace(tzinfo=None).isoformat()},
            {"writer_identity": "invented-writer"},
        ):
            status.write_text(json.dumps({**published, **bad}))
            expect("--require-bounded", "UNKNOWN", 1)
        status.write_text(json.dumps({k: v for k, v in published.items() if k != "source"}))
        expect("--require-bounded", "UNKNOWN", 1)
        future = (now + dt.timedelta(minutes=2)).isoformat()
        status.write_text(json.dumps({**published, "at": future}))
        expect("--require-bounded", "STALE", 1)
        recorder.publish(now)
        expect("--require-gap-free", "ADVISORY", 0)
        recorder.record(b"/irrelevant PlatformSpecific", now)
        recorder.publish(now)
        expect("--require-bounded", "DEGRADED", 0)
        expect("--require-gap-free", "DEGRADED", 1)
        observed = watch.coverage(state, now)
        assert observed["gaps"] == ["SOURCE_PLATFORM_EVENT"] and observed["recorded"] == 1
        recorder.record(os.fsencode(source) + b" PlatformSpecific,Updated", now)
        recorder.record(b"/irrelevant Overflow", now)
        recorder.publish(now)
        observed = watch.coverage(state, now)
        assert set(observed["gaps"]) == {"SOURCE_PLATFORM_EVENT", "OVERFLOW"}
        assert observed["recorded"] == 2  # known Updated event is not discarded
        expect("--require-bounded", "DEGRADED", 0)
        expect("--require-gap-free", "DEGRADED", 1)
        recorder.publish(now, alive=False)
        expect("--require-bounded", "STALE", 1)


def check_sink_gap(root: Path) -> None:
    # SINKGAP1: dropped output is a receipt gap, never a silent loss. The accounting is planted
    # in-process so --plant-ignore-sink disables exactly the accounting and nothing else.
    class DropResult:
        stream_dropped_bytes = 4096
        total_truncated = False
        sink_error = None

    sink_state = root / "sink-accounting"
    accounting = watch.account_drops
    if PLANT_IGNORE_SINK:
        watch.account_drops = lambda *_a: None
    try:
        with watch.Recorder(sink_state) as recorder:
            recorder.publish(watch._utc())
            watch.account_drops(recorder, DropResult())
            recorder.publish(watch._utc(), alive=False)
    finally:
        watch.account_drops = accounting
    accounted = watch.coverage(sink_state, dt.datetime.now(dt.timezone.utc))
    assert "SINK_DROPPED" in accounted["gaps"], accounted

    # End to end: a real burst past a forced 64-byte queue loses frames and says so.
    sink = root / "sink"
    sink_events = root / "sink-events"
    sink_events.mkdir()
    sink_fake = root / "sink-fswatch"
    sink_fake.write_text(
        "#!" + sys.executable + "\n"
        "import os, sys, time\n"
        "roots = [a for a in sys.argv[1:] if not a.startswith('-')]\n"
        "for i in range(60):\n"
        "    target = os.path.join(roots[0], 'sink-%02d.txt' % i)\n"
        "    open(target, 'w').write('x')\n"
        "    sys.stdout.write(target + ' Created' + chr(0))\n"
        "sys.stdout.flush()\n"
        "time.sleep(60)\n",
    )
    sink_fake.chmod(0o755)
    sink_run = __import__("subprocess").run(
        [sys.executable, "-B", str(SCRIPTS / "writewatch.py"), "--state", str(sink), "run",
         "--fswatch", str(sink_fake), "--root", str(sink_events), "--budget", "2", "--grace", "1",
         "--sink-queue-bytes", "64"],
        stdin=__import__("subprocess").DEVNULL, capture_output=True, timeout=60)
    sink_status = watch.coverage(sink, dt.datetime.now(dt.timezone.utc))
    assert sink_run.returncode == 0, sink_run.stderr[-300:]
    assert "SINK_DROPPED" in sink_status["gaps"], sink_status
    assert sink_status["state"] in ("STALE", "DEGRADED"), sink_status
    assert sink_status["recorded"] < 60, sink_status



def check_producer_and_readers(root: Path) -> None:
    state = root / "producer"
    # A watched tree named "watch" would be excluded by the legacy /writewatch/ rule.
    events = root / "fswatch-events"
    events.mkdir()
    sentinel = root / "sentinel"
    sentinel.write_bytes(b"never touched")
    fake = root / "fake-fswatch"
    fake.write_text(
        "#!" + sys.executable + "\n"
        "import os, sys, time\n"
        "roots = [a for a in sys.argv[1:] if not a.startswith('-')]\n"
        "target = os.path.join(roots[0], 'witness.txt')\n"
        "open(target, 'w').write('x')\n"
        "sys.stdout.write(target + ' Created' + chr(0))\n"
        "sys.stdout.flush()\n"
        "time.sleep(60)\n",
    )
    fake.chmod(0o755)
    started = time.monotonic()
    ended = __import__("subprocess").run(
        [sys.executable, "-B", str(SCRIPTS / "writewatch.py"), "--state", str(state), "run",
         "--fswatch", str(fake), "--root", str(events), "--budget", "2", "--grace", "1"],
        stdin=__import__("subprocess").DEVNULL, capture_output=True, timeout=60)
    elapsed = time.monotonic() - started
    status = watch.coverage(state, dt.datetime.now(dt.timezone.utc))
    assert ended.returncode == 0 and 2 <= elapsed < 20, (ended.returncode, elapsed, ended.stderr[-400:])
    assert status["recorded"] == 1 and status["omitted"] == 0, status
    assert status["alive"] is False and "COLLECTOR_EXIT" in status["gaps"], status
    assert sentinel.read_bytes() == b"never touched"
    orphan = __import__("subprocess").run(["pgrep", "-f", str(fake)], capture_output=True, text=True)
    assert orphan.returncode != 0, f"the session left {fake} running"

    # A burst in one write is recorded in full.
    burst = root / "burst"
    burst_events = root / "burst-events"
    burst_events.mkdir()
    burst_fake = root / "burst-fswatch"
    burst_fake.write_text(
        "#!" + sys.executable + "\n"
        "import os, sys, time\n"
        "roots = [a for a in sys.argv[1:] if not a.startswith('-')]\n"
        "paths = []\n"
        "for i in range(3):\n"
        "    target = os.path.join(roots[0], 'burst-%d.txt' % i)\n"
        "    open(target, 'w').write('x')\n"
        "    paths.append(target)\n"
        "sys.stdout.write(''.join(p + ' Created' + chr(0) for p in paths))\n"
        "sys.stdout.flush()\n"
        "time.sleep(60)\n",
    )
    burst_fake.chmod(0o755)
    burst_run = __import__("subprocess").run(
        [sys.executable, "-B", str(SCRIPTS / "writewatch.py"), "--state", str(burst), "run",
         "--fswatch", str(burst_fake), "--root", str(burst_events), "--budget", "2", "--grace", "1"],
        stdin=__import__("subprocess").DEVNULL, capture_output=True, timeout=60)
    burst_status = watch.coverage(burst, dt.datetime.now(dt.timezone.utc))
    assert burst_run.returncode == 0, burst_run.stderr[-300:]
    assert burst_status["recorded"] == 3 and burst_status["omitted"] == 0, burst_status

    check_sink_gap(root)
    # The control: an unforced queue reports no sink gap.
    assert not [g for g in burst_status["gaps"] if g.startswith("SINK_")], burst_status

    # Complete records before an oversized unterminated tail are still recorded, with one discard.
    over = root / "oversize"
    over_events = root / "oversize-events"
    over_events.mkdir()
    over_fake = root / "oversize-fswatch"
    over_fake.write_text(
        "#!" + sys.executable + "\n"
        "import os, sys, time\n"
        "roots = [a for a in sys.argv[1:] if not a.startswith('-')]\n"
        "paths = []\n"
        "for i in range(2):\n"
        "    target = os.path.join(roots[0], 'over-%d.txt' % i)\n"
        "    open(target, 'w').write('x')\n"
        "    paths.append(target)\n"
        "sys.stdout.write(''.join(p + ' Created' + chr(0) for p in paths) + 'X' * 20000)\n"
        "sys.stdout.flush()\n"
        "time.sleep(60)\n",
    )
    over_fake.chmod(0o755)
    over_run = __import__("subprocess").run(
        [sys.executable, "-B", str(SCRIPTS / "writewatch.py"), "--state", str(over), "run",
         "--fswatch", str(over_fake), "--root", str(over_events), "--budget", "2", "--grace", "1"],
        stdin=__import__("subprocess").DEVNULL, capture_output=True, timeout=60)
    over_status = watch.coverage(over, dt.datetime.now(dt.timezone.utc))
    assert over_run.returncode == 0, over_run.stderr[-300:]
    assert over_status["recorded"] == 2 and "OVERSIZE" in over_status["gaps"], over_status

    # A producer that exits at once ends the session early instead of hanging or spinning.
    ends = root / "ends"
    ends_events = root / "ends-events"
    ends_events.mkdir()
    ends_fake = root / "ends-fswatch"
    ends_fake.write_text("#!" + sys.executable + "\nimport sys\nsys.exit(0)\n")
    ends_fake.chmod(0o755)
    quick = time.monotonic()
    ended_early = __import__("subprocess").run(
        [sys.executable, "-B", str(SCRIPTS / "writewatch.py"), "--state", str(ends), "run",
         "--fswatch", str(ends_fake), "--root", str(ends_events), "--budget", "30", "--grace", "1"],
        stdin=__import__("subprocess").DEVNULL, capture_output=True, timeout=60)
    early_elapsed = time.monotonic() - quick
    ends_status = watch.coverage(ends, dt.datetime.now(dt.timezone.utc))
    assert ended_early.returncode in (0, 1) and early_elapsed < 15, (ended_early.returncode, early_elapsed)
    assert ends_status["alive"] is False and "COLLECTOR_EXIT" in ends_status["gaps"], ends_status

    legacy = root / "legacy-read"
    legacy.mkdir(mode=0o700)
    rows = {"slot-0.tsv": b"2026-12-14T00:00:00\t1\tCreated\t/kept/one\n"
                          b"2026-12-14T00:00:01\t2\tUpdated\t/dropped/two\n",
            "slot-1.tsv": b"2026-12-14T00:00:02\t3\tCreated\t/kept/three\n"}
    for name, data in rows.items():
        # The reader only accepts private owner-only files, exactly as the Recorder writes them.
        (legacy / name).write_bytes(data)
        (legacy / name).chmod(0o600)
    printed = io.StringIO()
    with contextlib.redirect_stdout(printed):
        shown, skipped = watch.read_lines(legacy, re.compile(r"/kept/"), 10, 1)
        limited = watch.read_lines(legacy, re.compile(r"/kept/"), 1, 1)
    assert (shown, skipped) == (2, 0), (shown, skipped)
    assert limited == (1, 0)
    assert printed.getvalue().count("/kept/") == 3 and "/dropped/" not in printed.getvalue()
    try:
        watch.read_lines(legacy, re.compile("(unclosed"), 1, 1)
    except re.error:
        pass
    else:
        raise AssertionError("an invalid pattern was accepted")
    client = run([sys.executable, "-B", str(SCRIPTS / "writewatch.py"), "--state", str(legacy), "top", "1", "3"],
                 deadline_s=10, stdin=b"")
    # A legacy-only state has no coverage receipt, so an empty window is not a
    # quiet window: the reader must name the unknown coverage and exit nonzero
    # while still proving it read the legacy rows.
    assert client.rc == 2 and b"TOP_COVERAGE_UNKNOWN" in client.stdout and b"3 rows read" in client.stdout, client
    foreign = root / "foreign"
    foreign.mkdir()
    foreign.chmod(0o755)
    linked = root / "linked"
    linked.symlink_to(foreign)
    for candidate in (foreign, linked):
        try:
            with watch.Recorder(candidate):
                raise AssertionError(f"an unsafe state root was accepted: {candidate}")
        except OSError as error:
            assert "UNSAFE_WRITEWATCH_DIRECTORY" in str(error), error


def check_published_prefixes(root: Path) -> None:
    state = root / "prefix"
    source = root / "prefix input"
    source.write_bytes(b"observed")
    event = os.fsencode(source) + b" Created"

    def actual(receipt):
        prefixes = []
        for i, extent in enumerate(receipt["slot_extents"]):
            if extent is None:
                prefixes.append(None)
                continue
            path = state / f"slot-{i}.tsv"
            assert path.stat().st_ino == extent[0]
            with path.open("rb") as stream:
                prefix = stream.read(extent[1])
            assert len(prefix) == extent[1]
            prefixes.append(hashlib.sha256(prefix).digest())
        return watch.fold_prefix_digests(prefixes)

    with watch.Recorder(state, slots=2) as recorder:
        recorder.record(event, NOW)
        recorder.publish(NOW)
        before = watch.coverage(state, NOW)
        assert before["slot_prefixes_sha256"] == actual(before)
        rows = []
        assert watch.tick_rows(state, before, rows.append) == (1, 0, before["slot_prefixes_sha256"])
        first, = rows
        def append_during_read(record):
            assert record == first
            recorder.record(event, LATER)
        assert watch.tick_rows(state, before, append_during_read) == (1, 1, before["slot_prefixes_sha256"])
        assert actual(before) == before["slot_prefixes_sha256"]  # an unpublished suffix is not part of this receipt
        recorder.publish(LATER)
        after = watch.coverage(state, LATER)
        assert after["recorded"] == 2 and before["recorded"] == 1
        assert actual(after) == after["slot_prefixes_sha256"] != before["slot_prefixes_sha256"]
        rows.clear()
        assert watch.tick_rows(state, before, rows.append) == (1, 1, before["slot_prefixes_sha256"])
        assert rows == [first]
        rows.clear()
        assert watch.tick_rows(state, after, rows.append) == (2, 0, after["slot_prefixes_sha256"])
        assert rows[1:] == [first] and rows[0] != first
        assert watch.tick_rows(state, after, rows.append, max_rows=0) == (0, 1, after["slot_prefixes_sha256"])
        recorder._rotate(LATER)
        recorder.record(event, LATER)
        recorder._rotate(LATER)
        recorder.record(event, LATER)
        recorder.publish(LATER)
        rotated = watch.coverage(state, LATER)
        assert "RETENTION" in rotated["gaps"] and actual(rotated) == rotated["slot_prefixes_sha256"]
    with watch.Recorder(state, slots=2) as recorder:
        recorder.publish(LATER)
        restarted = watch.coverage(state, LATER)
        assert "RESTART" in restarted["gaps"]
        assert actual(restarted) == restarted["slot_prefixes_sha256"] == rotated["slot_prefixes_sha256"]
    path = state / "slot-0.tsv"
    before_stat = path.stat()
    data = path.read_bytes()
    path.write_bytes(b"X" + data[1:])
    after_stat = path.stat()
    assert (before_stat.st_ino, before_stat.st_size) == (after_stat.st_ino, after_stat.st_size)
    assert actual(restarted) != restarted["slot_prefixes_sha256"]  # rewrite cannot match the recorded prefix
    try:
        watch.tick_rows(state, restarted, lambda _: None, max_rows=0)
    except OSError as error:
        assert str(error) == "pinned writewatch slot prefix digest mismatch"
    else:
        raise AssertionError("same-inode rewrite was accepted after the row limit")


def check_startup_retention(root: Path) -> None:
    state = root / "startup"
    source = root / "startup input"
    source.write_bytes(b"restart witness")
    event = os.fsencode(source) + b" Updated"
    with watch.Recorder(state, slots=2) as recorder:
        recorder.record(event, NOW)
        recorder._rotate(NOW)
        recorder.record(event, NOW)
        recorder.publish(NOW)
    prior = state / "slot-0.tsv"
    torn = state / "slot-1.tsv"
    before = prior.read_bytes()
    identity = prior.stat().st_ino
    with torn.open("ab") as out:
        out.write(b"torn tail")
    newer = prior.stat().st_mtime_ns + 1_000_000
    os.utime(torn, ns=(newer, newer))
    assert watch.coverage(state, NOW)["state"] == "ADVISORY"
    truncate = os.ftruncate
    witnessed = False

    def observed_truncate(fd: int, size: int) -> None:
        nonlocal witnessed
        if os.fstat(fd).st_ino == identity:
            receipt = watch.coverage(state, LATER)
            assert receipt["state"] == "DEGRADED"
            assert {"RESTART", "TORN_TAIL", "RETENTION"} <= set(receipt["gaps"])
            assert prior.read_bytes() == before
            witnessed = True
        truncate(fd, size)

    with patch.object(watch, "_utc", return_value=LATER), patch.object(os, "ftruncate", observed_truncate):
        with watch.Recorder(state, slots=2):
            assert witnessed and prior.stat().st_size == 0


def check_tail_gap(root: Path) -> None:
    # TAILGAP1: a session that ends inside a record accounts that tail as an omitted observation with a
    # named gap. The accounting is planted in-process so --plant-drop-tail disables exactly it.
    class EndedSession:
        rc = 0
        timed_out = False
        stream_dropped_bytes = 0
        total_truncated = False
        sink_error = None

    state = root / "tail"
    events = root / "tail-events"
    events.mkdir()
    complete = str(events / "complete.txt").encode() + b" Created"
    trailing = str(events / "trailing.txt").encode() + b" Created"

    def fake_bounded_run(argv, *, deadline_s, grace_s, on_output, max_output_bytes, env, **_rest):
        on_output("stdout", complete + b"\0")
        on_output("stdout", trailing)  # no terminating NUL: the session ended inside this record
        return EndedSession()

    runner = watch.bounded_run
    accounting = watch.Recorder.unterminated
    watch.bounded_run = fake_bounded_run
    if PLANT_DROP_TAIL:
        watch.Recorder.unterminated = lambda *_a: None
    try:
        rc = watch.Session(state, fswatch="fswatch", roots=[str(events)], budget=1.0, grace=1.0).run()
    finally:
        watch.bounded_run = runner
        watch.Recorder.unterminated = accounting
    coverage = watch.coverage(state, dt.datetime.now(dt.timezone.utc))
    assert rc == 0, rc
    assert coverage["recorded"] == 1, coverage
    assert "TAIL_UNTERMINATED" in coverage["gaps"], coverage
    assert coverage["omitted"] == 1, coverage
    assert coverage["seen"] == 2, coverage  # the complete record and the unterminated tail


def check_argv_real(root: Path) -> None:
    # FRAMING1: the argv must be one the installed fswatch accepts and must ask for NUL framing,
    # because frames_of splits on NUL. Proved against the real binary, not a fake producer.
    real = shutil.which("fswatch")
    assert real, "fswatch is not installed: this box needs the real binary"
    state = root / "argv-state"
    watched = root / "argv-watch"
    watched.mkdir()
    session = watch.Session(state, fswatch=real, roots=[str(watched)], budget=6.0)
    argv = session.argv()
    assert "-0" in argv, argv
    assert "-x" in argv, argv
    assert "--print-flags" not in argv, argv
    original_argv = watch.Session.argv
    if PLANT_NO_NUL:
        watch.Session.argv = lambda self: [a for a in argv if a != "-0"]
    try:
        worker = threading.Thread(target=session.run, daemon=True)
        worker.start()
        for index in range(2):
            (watched / ("argv-%d.txt" % index)).write_text("x")
            time.sleep(1.0)
        worker.join(timeout=40)
    finally:
        watch.Session.argv = original_argv
    coverage = watch.coverage(state, dt.datetime.now(dt.timezone.utc))
    assert coverage["recorded"] >= 1, coverage
    assert "TAIL_UNTERMINATED" not in coverage["gaps"], coverage


PLANT_IGNORE_SINK = False
PLANT_DROP_TAIL = False
PLANT_NO_NUL = False
KNOWN_FLAGS = ("--argv-real", "--plant-no-nul", "--tail-gap", "--plant-drop-tail",
               "--sink-drop", "--plant-ignore-sink", "--plant-no-cap")

def check_writer_identity(root: Path) -> None:
    """WRITEWATCHGEN1: the receipt names its producer and refuses a dead, foreign or unnameable one."""
    source = root / "identity-writer"
    source.write_bytes(b"observed")
    state = root / "identity-state"
    watch.STATUS_BYTES = STATUS_BYTES  # the receipt carries the folded digest; 4096 leaves no slot budget
    with watch.Recorder(state, CAP, SLOTS) as recorder:
        recorder.record(os.fsencode(source) + b" Created", NOW)
        recorder.publish(NOW)
        receipt = json.loads((state / "coverage.json").read_text())
        identity = receipt["writer_identity"]
        assert identity != "UNKNOWN", identity
        assert identity == watch.writer_identity(os.getpid(), receipt["started"]), identity
        observed = watch.coverage(state, NOW)
        assert observed["state"] != "UNKNOWN" and observed["writer_identity"] == identity, observed
        # planted: a receipt naming a dead producer is refused as UNKNOWN evidence
        dead = dict(receipt, writer_identity=watch.writer_identity(999999, receipt["started"]))
        (state / "coverage.json").write_text(json.dumps(dead) + "\n")
        assert watch.coverage(state, NOW)["state"] == "UNKNOWN"
        # planted: an identity that does not match the receipt's own start is refused
        foreign = dict(receipt, writer_identity=watch.writer_identity(os.getpid(), "1999-01-01T00:00:00+00:00"))
        (state / "coverage.json").write_text(json.dumps(foreign) + "\n")
        assert watch.coverage(state, NOW)["state"] == "UNKNOWN"
        # planted: the pre-identity constant is refused as UNKNOWN evidence
        legacy = dict(receipt, writer_identity="UNKNOWN")
        (state / "coverage.json").write_text(json.dumps(legacy) + "\n")
        assert watch.coverage(state, NOW)["state"] == "UNKNOWN"
        # a restarted producer is a different identity
        assert watch.writer_identity(os.getpid() + 1, receipt["started"]) != identity
    print("WRITEWATCHGEN1: the receipt names its producer; dead, foreign and UNKNOWN identities are refused")


if __name__ == "__main__":
    # `-k identity` selects the WRITEWATCHGEN1 identity check (the rest of this file is one
    # script, so the substring is the only name it carries).
    arguments = list(sys.argv[1:])
    if "-k" in arguments:
        at = arguments.index("-k")
        if at + 1 >= len(arguments) or arguments[at + 1] != "identity":
            print("writewatch_test: only -k identity is a known selection", file=sys.stderr)
            raise SystemExit(2)
        del arguments[at:at + 2]
        SELECT_IDENTITY = True
    else:
        SELECT_IDENTITY = False
    unknown = [a for a in arguments if a not in KNOWN_FLAGS]
    if unknown:
        printf_stderr = "writewatch_test: unknown argument(s) %s; known: %s\n"
        print(printf_stderr % (", ".join(unknown), ", ".join(KNOWN_FLAGS)), file=sys.stderr)
        raise SystemExit(2)
    if "--sink-drop" in sys.argv[1:] and "--plant-no-cap" in sys.argv[1:]:
        # The cap plant lives in the full run; asking for both would silently skip it.
        print("writewatch_test: --sink-drop cannot be combined with --plant-no-cap", file=sys.stderr)
        raise SystemExit(2)
    if "--tail-gap" in sys.argv[1:] and "--plant-drop-tail" in sys.argv[1:]:
        print("writewatch_test: --tail-gap cannot be combined with --plant-drop-tail", file=sys.stderr)
        raise SystemExit(2)
    PLANT_IGNORE_SINK = "--plant-ignore-sink" in sys.argv[1:]
    PLANT_DROP_TAIL = "--plant-drop-tail" in sys.argv[1:]
    PLANT_NO_NUL = "--plant-no-nul" in sys.argv[1:]
    with owned_tmp("writewatch-test") as directory:
        if SELECT_IDENTITY:
            check_writer_identity(Path(directory))
        elif "--argv-real" in sys.argv[1:] or "--plant-no-nul" in sys.argv[1:]:
            check_argv_real(Path(directory))
        elif "--tail-gap" in sys.argv[1:] or "--plant-drop-tail" in sys.argv[1:]:
            check_tail_gap(Path(directory))
        elif "--sink-drop" in sys.argv[1:]:
            check_sink_gap(Path(directory))
        else:
            fixture(Path(directory), "--plant-no-cap" in sys.argv[1:])
            check_cli_gate(Path(directory))
            check_producer_and_readers(Path(directory))
            check_startup_retention(Path(directory))
            check_published_prefixes(Path(directory))
    print("WATCHCAP1: bounded wire state, framing, rollover, overflow, lease and stale coverage; "
          "WATCHWIRE1: supervised producer, owned-child cleanup and bounded readers")

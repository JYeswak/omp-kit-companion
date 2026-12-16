#!/usr/bin/env python3
"""Clearance-metadata conformance for scripts/writewatch.py (TealPuma #160785, RoseSquirrel #160787).

A prefix proof alone cannot clear a window after any prior loss, and the whole-history
`gaps` list never clears. Every loss - an omission (_omit), a direct gap (restart,
torn tail, platform event, collector exit) and a destructive rotation - now goes
through one path that stamps the floor it invalidates. The cases pin:

1. a clocked loss moves the floor and a clean publish does not;
2. a window reaching into the loss is not vouched for;
3. a process boundary voids the floor (a restart cannot be ordered against a clock);
4. a destructive rotation is its own loss point, not the first one ever seen;
5. a loss with no clock leaves no floor rather than an unsafe earlier one;
6. metadata validation: out-of-interval floor reads UNKNOWN, a missing floor is None.

Producer/reader metadata only: nothing here clears a window. Clearance still needs a
signed prefix receipt and a reader that re-checks the same interval.
"""
from __future__ import annotations

import datetime as dt
import importlib.util
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


writewatch = _load("writewatch", ROOT / "scripts" / "writewatch.py")

NOW = dt.datetime(2026, 12, 16, 12, 0, 0, tzinfo=dt.timezone.utc)


def _seconds(later: int) -> dt.datetime:
    return NOW + dt.timedelta(seconds=later)


class ClearanceTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="writewatch-clearance-")  # tempsafe: unittest setUp/tearDown owns one bounded dir per case
        self.root = Path(self._tmp.name)
        self.state = self.root / "bounded"
        self.path = os.fsencode(self.root / "observed")
        self.event = self.path + b" Updated"

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _receipt(self) -> dict:
        return json.loads((self.state / "coverage.json").read_bytes())

    def _event(self, name: str) -> bytes:
        # A real path, so the record reaches the loss point instead of dying on a bad path.
        target = self.root / name
        target.write_bytes(b"observed")
        return os.fsencode(target) + b" Updated"

    def _write_receipt(self, **changes: object) -> None:
        receipt = self._receipt()
        receipt.update(changes)
        for key in [key for key, value in changes.items() if value is None]:
            receipt.pop(key, None)
        (self.state / "coverage.json").write_text(json.dumps(receipt), "utf-8")

    def test_each_loss_occurrence_moves_the_floor_to_its_publication(self) -> None:
        with writewatch.Recorder(self.state) as recorder:
            recorder.record(self._event("first.txt"), NOW)
            recorder.publish(NOW)
            recorder.oversize()
            recorder.publish(_seconds(10))
            first = self._receipt()["contiguous_from"]
            # Same reason again: the set does not grow, the occurrence still counts.
            recorder.record(self._event("second.txt"), _seconds(30))
            recorder.oversize()
            recorder.publish(_seconds(35))
            second = self._receipt()["contiguous_from"]
            recorder.record(self._event("third.txt"), _seconds(50))
            recorder.publish(_seconds(60))
            third = self._receipt()["contiguous_from"]
        self.assertEqual(first, _seconds(10).isoformat(timespec="seconds"),
                         "a loss with no record behind it is pinned to its publication boundary")
        self.assertEqual(second, _seconds(35).isoformat(timespec="seconds"),
                         "a repeated omission is a fresh occurrence and moves the floor")
        self.assertEqual(third, second, "a clean publish may not vouch past the loss")

    def test_a_window_before_the_floor_is_not_vouched_for(self) -> None:
        with writewatch.Recorder(self.state) as recorder:
            recorder.record(self._event("first.txt"), NOW)
            recorder.publish(NOW)
            recorder.record(self._event("mid.txt"), _seconds(600))
            recorder.oversize()
            recorder.publish(_seconds(600))
            recorder.record(self._event("after.txt"), _seconds(1200))
            recorder.publish(_seconds(1200))
        status = writewatch.coverage(self.state, _seconds(1200))
        floor = dt.datetime.fromisoformat(status["clear_from"])
        self.assertEqual(floor, _seconds(600))
        self.assertLess(floor, dt.datetime.fromisoformat(status["at"]))
        self.assertTrue(_seconds(300) < floor, "a window reaching into the loss is not vouched for")
        self.assertGreaterEqual(_seconds(900), floor)

    def test_a_process_boundary_voids_the_floor(self) -> None:
        with writewatch.Recorder(self.state) as recorder:
            recorder.record(self._event("first.txt"), NOW)
            recorder.publish(NOW)
            anchored = self._receipt()["contiguous_from"]
        self.assertIsNotNone(anchored)
        with writewatch.Recorder(self.state) as recorder:
            # The prior receipt cannot be ordered against this process's clock: the restart
            # drops the floor rather than inheriting a stale one.
            self.assertIsNone(recorder.loss_at, "a restart must not inherit the prior floor")
            recorder.record(self._event("second.txt"), _seconds(600))
            recorder.publish(_seconds(600))
            self.assertEqual(self._receipt()["contiguous_from"],
                             _seconds(600).isoformat(timespec="seconds"),
                             "the first publish after the restart re-anchors the floor")
        status = writewatch.coverage(self.state, _seconds(600))
        self.assertIn("RESTART", status["gaps"])

    def test_a_loss_without_a_clock_re_anchors_at_the_next_publish(self) -> None:
        with writewatch.Recorder(self.state) as recorder:
            recorder.record(self._event("first.txt"), NOW)
            recorder.publish(NOW)
            recorder._mark_loss("SINK_ERROR")
            recorder.publish(_seconds(40))
            floor = self._receipt()["contiguous_from"]
        self.assertIn("SINK_ERROR", self._receipt()["gaps"])
        self.assertEqual(floor, _seconds(40).isoformat(timespec="seconds"),
                         "an unclocked loss is pinned to the publication that carries it")

    def test_a_destructive_rotation_is_its_own_loss_point(self) -> None:
        # slots=1 with a small ring: every rotation recycles the only slot, so each one is
        # a real retention and the floor must be the last of them.
        stock = writewatch.STATUS_BYTES
        writewatch.STATUS_BYTES = 768  # receipt carries the folded slot-prefix digest
        try:
            with writewatch.Recorder(self.state, limit=4096, slots=1) as recorder:
                for index in range(200):
                    event = self._event(f"observed-{index}")
                    recorder.record(event, NOW + dt.timedelta(seconds=index))
                    recorder.publish(NOW + dt.timedelta(seconds=index))
        finally:
            writewatch.STATUS_BYTES = stock
        receipt = self._receipt()
        self.assertIn("RETENTION", receipt["gaps"])
        self.assertGreater(dt.datetime.fromisoformat(receipt["contiguous_from"]),
                          dt.datetime.fromisoformat(receipt["started"]),
                          "the newest floor is the newest rotation, not the first one the process saw")
        self.assertGreater(receipt["evicted_bytes"], 0)

    def test_no_gaps_with_a_valid_floor_reads_advisory(self) -> None:
        with writewatch.Recorder(self.state) as recorder:
            recorder.record(self.event, NOW)
            recorder.publish(NOW)
            recorder.publish(_seconds(60))
        self._write_receipt(gaps=[], last_gap_at=None,
                            contiguous_from=_seconds(60).isoformat(timespec="seconds"))
        status = writewatch.coverage(self.state, _seconds(60))
        self.assertEqual(status["state"], "ADVISORY")
        self.assertEqual(status["clear_from"], _seconds(60).isoformat(timespec="seconds"))

    def test_a_floor_outside_its_interval_reads_unknown(self) -> None:
        with writewatch.Recorder(self.state) as recorder:
            recorder.record(self.event, NOW)
            recorder.publish(NOW)
        self._write_receipt(contiguous_from=_seconds(-60).isoformat(timespec="seconds"))
        status = writewatch.coverage(self.state, NOW)
        self.assertEqual(status["state"], "UNKNOWN")
        self.assertEqual(status["reason"], "ValueError")

    def test_a_receipt_without_metadata_reports_no_floor(self) -> None:
        with writewatch.Recorder(self.state) as recorder:
            recorder.record(self.event, NOW)
            recorder.publish(NOW)
        self._write_receipt(gaps=[], contiguous_from=None, last_gap_at=None)
        status = writewatch.coverage(self.state, NOW)
        self.assertEqual(status["state"], "ADVISORY", "an older receipt stays readable")
        self.assertIsNone(status["clear_from"], "no metadata means no floor to vouch for")


class LossPathTest(unittest.TestCase):
    """TealPuma #160877 and RoseSquirrel #160879: the two paths the clearance cases missed.

    (1) an oversize between two records must not inherit the previous row's clock: the
    floor is pinned to the publication that carries it.
    (2) a rotation whose invalidation cannot be written must not truncate: the old slot
    stays intact and the previous clean receipt is not left standing over a truncation.
    (3) a sink drop is a loss like any other and moves the floor.
    """

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="writewatch-loss-")  # tempsafe: unittest setUp/tearDown owns one bounded dir per case
        self.root = Path(self._tmp.name)
        self.state = self.root / "bounded"
        self.stock = writewatch.STATUS_BYTES

    def tearDown(self) -> None:
        writewatch.STATUS_BYTES = self.stock
        self._tmp.cleanup()

    def _event(self, name: str) -> bytes:
        target = self.root / name
        target.write_bytes(b"observed")
        return os.fsencode(target) + b" Updated"

    def _receipt(self) -> dict:
        return json.loads((self.state / "coverage.json").read_bytes())

    def test_an_oversize_between_records_uses_its_own_publication(self) -> None:
        with writewatch.Recorder(self.state) as recorder:
            recorder.record(self._event("first.txt"), _seconds(10))
            recorder.oversize()
            recorder.publish(_seconds(35))
            floor = self._receipt()["contiguous_from"]
        self.assertEqual(floor, _seconds(35).isoformat(timespec="seconds"),
                         "the previous row's clock must not stamp a later loss")

    def test_a_rotation_whose_invalidation_fails_keeps_the_old_slot(self) -> None:
        writewatch.STATUS_BYTES = 768  # receipt carries the folded slot-prefix digest
        with writewatch.Recorder(self.state, limit=4096, slots=1) as recorder:
            recorder.record(self._event("first.txt"), _seconds(0))
            recorder.publish(_seconds(0))
            clean = self._receipt()
            self.assertEqual(clean["gaps"], [])
            held = next(self.state.glob("slot-*.tsv")).read_bytes()
            # A receipt that cannot be written must stop the rotation, not follow it.
            blocked = patch.object(writewatch, "_replace", side_effect=OSError("WRITEWATCH_STATUS_TOO_LARGE"))
            with blocked:
                with self.assertRaises(OSError) as caught:
                    recorder._rotate(_seconds(60))
            self.assertIn("WRITEWATCH_ROTATE_UNPROVEN", str(caught.exception))
            self.assertEqual(next(self.state.glob("slot-*.tsv")).read_bytes(), held,
                             "a failed invalidation must not be followed by a truncate")
            self.assertEqual(self._receipt()["gaps"], [], "the on-disk receipt is the previous one, untouched")
            self.assertEqual(recorder.slot, 0, "the writer goes back to the old slot")

    def test_a_failed_publish_does_not_consume_the_pending_loss(self) -> None:
        """TealPuma #160947: publish() must commit its state only after _replace succeeds, so
        the retry that actually lands is the one that stamps the floor - not the failed attempt."""
        with writewatch.Recorder(self.state) as recorder:
            recorder.record(self._event("first.txt"), _seconds(0))
            recorder.publish(_seconds(0))
            recorder.record(self._event("mid.txt"), _seconds(25))
            recorder.oversize()
            with patch.object(writewatch, "_replace", side_effect=OSError("WRITEWATCH_STATUS_TOO_LARGE")):
                with self.assertRaises(OSError):
                    recorder.publish(_seconds(25))
            self.assertTrue(recorder.loss_pending, "a failed publication must not consume the pending loss")
            self.assertEqual(self._receipt()["contiguous_from"], _seconds(0).isoformat(timespec="seconds"),
                             "the on-disk receipt is the previous one, untouched")
            recorder.publish(_seconds(35))
        self.assertEqual(self._receipt()["contiguous_from"], _seconds(35).isoformat(timespec="seconds"),
                         "the retry that lands stamps the floor, not the failed attempt")

    def test_a_failed_publication_cannot_publish_the_pending_gap(self) -> None:
        """TealPuma #161180: the stored receipt at a failed publish is untouched, and the
        retry that lands must still carry the pending loss - not publish it at t25, and not
        drop it. The acknowledgment follows _replace, never precedes it."""
        with writewatch.Recorder(self.state) as recorder:
            recorder.record(self._event("first.txt"), _seconds(0))
            recorder.publish(_seconds(0))
            recorder.record(self._event("mid.txt"), _seconds(25))
            recorder.oversize()
            with patch.object(writewatch, "_replace", side_effect=OSError("WRITEWATCH_STATUS_TOO_LARGE")):
                with self.assertRaises(OSError):
                    recorder.publish(_seconds(25))
            self.assertEqual(self._receipt()["gaps"], [], "a failed write must not publish the pending gap")
            recorder.publish(_seconds(35))
        self.assertEqual(self._receipt()["gaps"], ["OVERSIZE"], "the landing retry publishes the pending gap")
        self.assertEqual(self._receipt()["contiguous_from"], _seconds(35).isoformat(timespec="seconds"))

    def test_a_sink_drop_moves_the_floor(self) -> None:
        class Dropped:
            stream_dropped_bytes = 128
            total_truncated = False
            sink_error = None

        with writewatch.Recorder(self.state) as recorder:
            recorder.record(self._event("first.txt"), _seconds(0))
            recorder.publish(_seconds(0))
            writewatch.account_drops(recorder, Dropped())
            recorder.publish(_seconds(60))
            floor = self._receipt()["contiguous_from"]
        self.assertIn("SINK_DROPPED", self._receipt()["gaps"])
        self.assertEqual(floor, _seconds(60).isoformat(timespec="seconds"),
                         "a sink drop at t0+60s must not leave t0's floor")


class FrameScannerTest(unittest.TestCase):
    """TealPuma #160793: an over-length frame is one omission however it is chunked.

    The session used to decide an over-length record from the chunk boundary, so a
    split just past the cap read the frame's suffix as a path of its own while the
    summary still said OVERSIZE/omitted=1. The scanner discards to the frame's NUL.
    """

    CAP = 32
    LONG = b"/very/long/path/that/exceeds/the/cap/for/sure"   # 44 bytes > CAP
    ROW = b"/short/row Updated"

    def _scan(self, chunks: list[bytes]) -> list:
        scan, unfinished = writewatch.frame_scanner(self.CAP)
        out: list = []
        for chunk in chunks:
            out.extend(scan(chunk))
        self.unfinished = unfinished()
        return out

    def test_coalesced_stream_reads_one_omission_and_the_following_row(self) -> None:
        self.assertEqual(self._scan([self.LONG + b"\0" + self.ROW + b"\0"]),
                         [None, self.ROW])
        self.assertEqual(self.unfinished, 0)

    def test_a_split_past_the_cap_cannot_turn_the_suffix_into_a_path(self) -> None:
        split = self.CAP + 1
        self.assertEqual(self._scan([self.LONG[:split], self.LONG[split:] + b"\0" + self.ROW + b"\0"]),
                         [None, self.ROW], "the frame suffix must be discarded, not recorded")
        self.assertEqual(self.unfinished, 0)

    def test_a_split_inside_the_cap_still_yields_the_row_whole(self) -> None:
        self.assertEqual(self._scan([self.ROW[:5], self.ROW[5:] + b"\0"]), [self.ROW])

    def test_an_over_length_frame_at_eof_is_counted_once(self) -> None:
        self.assertEqual(self._scan([self.LONG]), [None])
        self.assertEqual(self.unfinished, 0, "an already-counted frame is not an unterminated tail")

    def test_a_short_unterminated_tail_is_reported_for_the_tail_gap(self) -> None:
        self.assertEqual(self._scan([b"/partial"]), [])
        self.assertEqual(self.unfinished, len(b"/partial"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
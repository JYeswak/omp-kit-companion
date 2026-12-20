#!/usr/bin/env python3
"""BR_CREATE_SWEEP_PAGE1: a creation sweep page goes to a Tern decimal coordinator block only; any other coordinator shape keeps the review list and sends nothing."""
from __future__ import annotations

import contextlib
import datetime as dt
import io as _io
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import br_create_guard_core as core  # noqa: E402

NOW = dt.datetime(2026, 12, 19, 12, 0, 0, tzinfo=dt.timezone.utc)


def rows(count: int) -> list[dict]:
    return [{"id": f"ompkit-sweep{index:02d}", "title": f"title {index}", "created_by": "AmberHeron",
             "created_at": (NOW - dt.timedelta(minutes=index)).strftime("%Y-%m-%dT%H:%M:%SZ"),
             "priority": 1}
            for index in range(count, 0, -1)]


class FakeResult:
    def __init__(self, rc: int = 0, stdout: bytes = b"", stderr: bytes = b"") -> None:
        self.rc = rc
        self.stdout = stdout
        self.stderr = stderr
        self.timed_out = False
        self.truncated = False


class SweepPageTest(unittest.TestCase):
    def run_page(self, policy, results=None):
        calls = []
        queue = list(results or [])

        def fake_run(argv, deadline_s=30, cwd=None, **kwargs):
            calls.append(list(argv))
            return queue.pop(0) if queue else FakeResult()

        saved = core.kitlib_run.run
        core.kitlib_run.run = fake_run
        out, err = _io.StringIO(), _io.StringIO()
        try:
            with mock.patch.dict(os.environ, {"BR_SHIM_PROJECT": str(ROOT)}):
                with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                    core.send_sweep_page(policy, rows(21), "AmberHeron", NOW)
        finally:
            core.kitlib_run.run = saved
        return calls, out.getvalue(), err.getvalue()

    def test_decimal_tern_coordinator_is_addressed_by_block_id(self):
        calls, out, err = self.run_page((2, ("ompkit", "tern:9501438321360898")))
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0][:4], ["tern", "send", "9501438321360898", "paste"])
        self.assertIn("Creation sweep: 21 beads by AmberHeron", calls[0][4])
        self.assertIn("Review each as real work", calls[0][4])
        self.assertEqual(calls[1], ["tern", "send", "9501438321360898", "keys", "Enter"])
        self.assertEqual(err, "")
        self.assertEqual(out, "")

    def test_bare_decimal_coordinator_is_addressed_by_block_id(self):
        calls, _, err = self.run_page((2, ("ompkit", "57")))
        self.assertEqual([call[:3] for call in calls], [["tern", "send", "57"], ["tern", "send", "57"]])
        self.assertEqual(err, "")

    def test_planted_tmux_shaped_coordinator_sends_nothing_and_keeps_review_list(self):
        calls, _, err = self.run_page((2, ("ompkit", "%57")))
        self.assertEqual(calls, [])
        self.assertIn("BR_CREATE_SWEEP_PAGE_UNVERIFIED", err)
        self.assertIn("Creation sweep: 21 beads", err)

    def test_planted_leading_zero_block_is_refused(self):
        calls, _, err = self.run_page((2, ("ompkit", "tern:07")))
        self.assertEqual(calls, [])
        self.assertIn("BR_CREATE_SWEEP_PAGE_UNVERIFIED", err)

    def test_planted_failed_paste_keeps_review_list(self):
        calls, _, err = self.run_page((2, ("ompkit", "tern:42")), [FakeResult(rc=1), FakeResult(rc=0)])
        self.assertEqual(len(calls), 1)
        self.assertIn("BR_CREATE_SWEEP_PAGE_UNVERIFIED rc=1", err)
        self.assertIn("Creation sweep: 21 beads", err)


if __name__ == "__main__":
    unittest.main()

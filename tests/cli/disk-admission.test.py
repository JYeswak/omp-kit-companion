#!/usr/bin/env python3
"""DISKADMIT2 (ompkit-774u.9.8): the Python admission seat admits only a parsed `ok` envelope with rc 0.

AmberHeron's fail-open: `admit_expected_bytes` read an `ALLOWED` word out of any text and never looked
at the seat's exit status, so a seat that printed ALLOWED and then crashed (or printed prose) admitted
the write. Each case below plants that seat answer and requires a refusal with its typed reason.
"""
from __future__ import annotations

import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import disk_admission as admission  # noqa: E402

ALLOWED_LINE = "DISK_ADMIT ALLOWED free_bytes=150000000000 needed_bytes=30 floor_bytes=140000000000"


class SeatResult:
    """The fields the module reads from kitlib_run's RunResult."""

    def __init__(self, rc, stdout=b"", timed_out=False, truncated=False):
        self.rc = rc
        self.stdout = stdout
        self.timed_out = timed_out
        self.truncated = truncated


def envelope(*, ok, code, line):
    return json.dumps({"ok": ok, "data": {"code": code, "line": line}, "meta": {}, "errors": []}).encode()


class AdmissionVerdictTests(unittest.TestCase):
    def verdict(self, result):
        with patch.object(admission, "run", lambda *args, **kwargs: result):
            admission.admit_expected_bytes(str(ROOT), 30)

    def test_control_the_seats_ok_envelope_with_rc0_admits(self):
        self.verdict(SeatResult(0, envelope(ok=True, code="ALLOWED", line=ALLOWED_LINE)))

    def test_planted_allowed_text_with_a_non_zero_rc_refuses(self):
        # The seat printed the ALLOWED line and the ok envelope, then exited non-zero: never admit.
        with self.assertRaises(admission.DiskAdmissionRefused) as caught:
            self.verdict(SeatResult(1, envelope(ok=True, code="ALLOWED", line=ALLOWED_LINE)))
        self.assertEqual(caught.exception.code, "DISK_OBSERVER_UNAVAILABLE")
        self.assertIn("ALLOWED but did not admit", caught.exception.line)

    def test_planted_allowed_prose_without_an_envelope_refuses(self):
        # The old line fallback took this text as consent; it must refuse now.
        with self.assertRaises(admission.DiskAdmissionRefused) as caught:
            self.verdict(SeatResult(0, (ALLOWED_LINE + "\n").encode()))
        self.assertEqual(caught.exception.code, "DISK_OBSERVER_UNAVAILABLE")
        self.assertIn("no JSON envelope", caught.exception.line)

    def test_planted_malformed_output_refuses(self):
        for text in (b"", b"{not json", b'{"ok":true,"data":{"line":42}}', b'{"ok":true}'):
            with self.subTest(text=text):
                with self.assertRaises(admission.DiskAdmissionRefused) as caught:
                    self.verdict(SeatResult(0, text))
                self.assertEqual(caught.exception.code, "DISK_OBSERVER_UNAVAILABLE")

    def test_planted_truncated_output_refuses(self):
        with self.assertRaises(admission.DiskAdmissionRefused) as caught:
            self.verdict(SeatResult(0, envelope(ok=True, code="ALLOWED", line=ALLOWED_LINE), truncated=True))
        self.assertEqual(caught.exception.code, "DISK_OBSERVER_UNAVAILABLE")
        self.assertIn("output truncated", caught.exception.line)

    def test_a_refusal_envelope_keeps_its_typed_reason(self):
        line = "DISK_ADMIT DISK_ADMISSION_REFUSED free_bytes=1024 needed_bytes=30 floor_bytes=140000000000"
        with self.assertRaises(admission.DiskAdmissionRefused) as caught:
            self.verdict(SeatResult(10, envelope(ok=False, code="DISK_ADMISSION_REFUSED", line=line)))
        self.assertEqual(caught.exception.code, "DISK_ADMISSION_REFUSED")
        self.assertEqual(caught.exception.line, line)


if __name__ == "__main__":
    unittest.main(verbosity=2)

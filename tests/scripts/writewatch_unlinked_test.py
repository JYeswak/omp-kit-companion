#!/usr/bin/env python3
"""Conformance tests for the deleted-but-open scan in scripts/writewatch.py (UNLINKED1).

A path-based census cannot see a file whose name is gone, yet compaction in a resident
seat leaves exactly one such file open per process - 12.2 GiB across 13 processes when
this was written. These cases pin the bucket, its class split, and the rule that an
absent answer must never read as zero.

Cases:
  a  a held, unlinked descriptor is reported under session-cold with its bytes
  b  planted: with the scan disabled the bucket is absent and the check fails
  c  planted: a scan that times out reports UNAVAILABLE, not zero
  d  other unlinked files stay in their own bucket rather than being called session-cold
"""
from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path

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


def _rows(*entries: tuple[str, str, str, int]) -> str:
    """Build `lsof -F pcsn` output: (pid, command, name, size)."""
    body = []
    for pid, command, name, size in entries:
        body.append(f"p{pid}\nc{command}\nf1\ns{size}\nn{name}")
    return "\n".join(body) + "\n"


class UnlinkedScanTest(unittest.TestCase):
    def _scan(self, text: str):
        return writewatch.scan_unlinked(5.0, runner=lambda _timeout: text)

    def test_held_unlinked_cold_file_is_reported(self) -> None:
        text = _rows(("70123", "19.5.1", "/Users/x/.omp/profiles/a/sessions/.omp-cold-70123-abc", 497076511))
        result = self._scan(text)
        self.assertEqual(result["status"], "OK")
        self.assertEqual(result["session_cold_bytes"], 497076511)
        self.assertEqual(result["other_bytes"], 0)
        self.assertEqual(result["processes"][0]["pid"], "70123")
        self.assertEqual(result["processes"][0]["kind"], "session-cold")

    def test_other_unlinked_files_are_not_called_session_cold(self) -> None:
        text = _rows(("9", "node", "/private/var/folders/x/T/.Chrome.tmp", 2048))
        result = self._scan(text)
        self.assertEqual(result["session_cold_bytes"], 0)
        self.assertEqual(result["other_bytes"], 2048)
        self.assertEqual(result["processes"][0]["kind"], "unlinked-other")

    def test_planted_scan_disabled_reports_no_bucket(self) -> None:
        # Plant: the same observation with the scan switched off must not be able to
        # claim a cold bucket. A missing scan is UNAVAILABLE, and the test asserts that
        # UNAVAILABLE is not mistaken for a zero-byte result.
        def disabled(_timeout):
            raise RuntimeError("scan disabled")

        result = writewatch.scan_unlinked(5.0, runner=disabled)
        self.assertEqual(result["status"], "UNAVAILABLE")
        self.assertIsNone(result["session_cold_bytes"])
        self.assertNotEqual(result["session_cold_bytes"], 0)

    def test_planted_timeout_is_unavailable_not_zero(self) -> None:
        def timeout(_timeout):
            raise TimeoutError("deadline")

        result = writewatch.scan_unlinked(5.0, runner=timeout)
        self.assertEqual(result["status"], "UNAVAILABLE")
        self.assertEqual(result["reason"], "TimeoutError")
        self.assertIsNone(result["other_bytes"])
        self.assertEqual(result["processes"], [])

    def test_sizes_sum_per_process_and_kind(self) -> None:
        text = _rows(("7", "19.5.1", "/s/.omp-cold-7-a", 100),
                     ("7", "19.5.1", "/s/.omp-cold-7-b", 250),
                     ("7", "19.5.1", "/s/other.tmp", 5))
        result = self._scan(text)
        self.assertEqual(result["session_cold_bytes"], 350)
        self.assertEqual(result["other_bytes"], 5)
        self.assertEqual(len(result["processes"]), 2)


if __name__ == "__main__":
    unittest.main()

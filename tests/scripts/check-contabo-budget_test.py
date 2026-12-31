#!/usr/bin/env python3
"""CONTABO1 (ompkit-0ckbe.22) box a-e: scripts/check-contabo-budget.py budget.

Hermetic replays of the five acceptance boxes against checked-in fixtures,
plus owned-temp-dir fixtures for the held/telemetry-gap shapes the live fleet
shows today (contabo-4). Every box command must exit 0 with a `0 fail`
summary: REFUSE verdicts are correct probe behavior, not checker failures.

Run: python3 tests/scripts/check-contabo-budget_test.py
"""
from __future__ import annotations

import json
import shutil
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "scripts"
FIXTURES = ROOT / "tests" / "fixtures"
sys.path.insert(0, str(SCRIPTS))
import kitlib_tmp  # noqa: E402  (owned temp dirs: removed on exit and HUP/INT/TERM)
from pysafe import run_bounded  # noqa: E402

PROBE = [sys.executable, str(SCRIPTS / "check-contabo-budget.py")]
WARNING = FIXTURES / "contabo-warning"
RULESRC = FIXTURES / "contabo-rule-source"

CONFIG_TOML = """\
[selection]
min_free_gb = 10.0
[admission]
min_disk_free_gb = 5.0
[remediation.disk_pressure]
warning_avail_pct = 15.0
critical_avail_pct = 5.0
"""


def write_fixture(workdir: Path, workers: list[dict], claim: int, daemon: dict) -> Path:
    root = workdir / "fx"
    root.mkdir(parents=True, exist_ok=True)
    (root / "workers.json").write_text(json.dumps({"workers": workers}), encoding="utf-8")
    (root / "daemon.json").write_text(json.dumps(daemon), encoding="utf-8")
    (root / "claim.json").write_text(json.dumps({"usable_slots_claimed": claim}), encoding="utf-8")
    (root / "rch-config.toml").write_text(CONFIG_TOML, encoding="utf-8")
    return root


def healthy(wid: str, slots: int, free_gb: float) -> dict:
    return {
        "id": wid,
        "total_slots": slots,
        "disk_free_gb": free_gb,
        "disk_free_ratio": round(free_gb / 95.82, 3),
        "disk_pressure_state": "healthy",
        "disk_pressure_reason": "pressure_healthy",
    }


def warning(wid: str, slots: int, free_gb: float) -> dict:
    row = healthy(wid, slots, free_gb)
    row["disk_pressure_state"] = "warning"
    row["disk_pressure_reason"] = "disk_free_below_warning_gb"
    return row


class Budget(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.work = kitlib_tmp.owned_tmp("contabo-budget-test")

    @classmethod
    def tearDownClass(cls) -> None:
        cls.work.cleanup()

    def run_probe(self, *args: str) -> tuple[int, str]:
        res = run_bounded([*PROBE, *args], 60, cwd=str(ROOT))
        return res.returncode, res.stdout.decode("utf-8")

    def test_a_probe_names_lanes_and_refuses_below_floor(self) -> None:
        rc, out = self.run_probe("--root", str(WARNING))
        self.assertEqual(rc, 0, out)
        for lane in ("rust-gate", "nightly-matrix", "ts-release"):
            self.assertIn("lane %s:" % lane, out)
        self.assertIn("slot ceiling 2", out)
        self.assertIn("rule=rch-build-headroom unit=gb value=30.0", out)
        self.assertIn("contabo-2", out)
        self.assertIn("20.66", out)
        self.assertIn("REFUSE", out)
        self.assertIn("rch-build-headroom", out)
        self.assertIn("0 fail", out)

    def test_a_bare_default_evaluates_live(self) -> None:
        if shutil.which("rch") is None:
            self.skipTest("no live rch on this host")
        rc, out = self.run_probe()
        self.assertEqual(rc, 0, out)
        self.assertIn("0 fail", out)
        self.assertIn("lane rust-gate:", out)

    def test_b_warning_records_reason_and_lane_why(self) -> None:
        rc, out = self.run_probe("--workers", "--root", str(WARNING))
        self.assertEqual(rc, 0, out)
        self.assertIn("disk_free_below_warning_gb", out)
        self.assertIn("lane ts-release keeps use:", out)
        self.assertIn("3 GiB", out)
        self.assertIn("0 fail", out)

    def test_c_fourteen_slot_claim_refused(self) -> None:
        rc, out = self.run_probe("--root", str(WARNING))
        self.assertEqual(rc, 0, out)
        self.assertIn("claim usable-slots 14: REFUSED", out)
        self.assertIn("contabo-2 warning (disk_free_below_warning_gb 20.66 gb free", out)
        self.assertIn("usable 10 < claimed 14", out)
        self.assertIn("0 fail", out)

    def test_d_json_artifact_is_machine_readable(self) -> None:
        rc, out = self.run_probe("--json", "--root", str(WARNING))
        self.assertEqual(rc, 0, out)
        doc = json.loads(out)
        self.assertEqual(doc["bead"], "ompkit-0ckbe.22")
        self.assertEqual({lane["id"] for lane in doc["lanes"]}, {"rust-gate", "nightly-matrix", "ts-release"})
        by_id = {w["id"]: w for w in doc["workers"]}
        row = by_id["contabo-2"]
        for key in ("pressure_state", "pressure_reason", "circuit_state", "admission", "verdicts", "lane_use"):
            self.assertIn(key, row, key)
        self.assertEqual(row["verdicts"]["rust-gate"]["verdict"], "REFUSE")
        self.assertEqual(row["verdicts"]["ts-release"]["verdict"], "ADMIT")
        floor = next(r for r in doc["rules"] if r["name"] == "rch-build-headroom")
        for key in ("name", "unit", "value", "source"):
            self.assertIn(key, floor, key)
        self.assertIn("0 fail", doc["summary"])

    def test_e_pct_mismatch_names_daemon_rule_and_source(self) -> None:
        rc, out = self.run_probe("--root", str(RULESRC))
        self.assertEqual(rc, 0, out)
        self.assertIn("MISMATCH", out)
        self.assertIn("disk_free_below_warning_gb", out)
        self.assertIn("rch-config.toml", out)
        self.assertIn("0.240", out)
        self.assertIn("warning_avail_pct=15.0", out)
        self.assertIn("0 fail", out)

    def test_held_and_telemetry_gap_refuse_without_disk_blame(self) -> None:
        root = write_fixture(
            Path(self.work.path),
            [
                healthy("contabo-1", 2, 33.0),
                {
                    "id": "contabo-3",
                    "total_slots": 4,
                    "disk_free_gb": None,
                    "disk_free_ratio": None,
                    "disk_pressure_state": "telemetry_gap",
                    "disk_pressure_reason": "disk_metrics_unavailable",
                },
                {
                    "id": "contabo-4",
                    "total_slots": 4,
                    "disk_free_gb": None,
                    "disk_free_ratio": None,
                    "disk_pressure_state": "telemetry_gap",
                    "disk_pressure_reason": "disk_metrics_unavailable",
                    "admin_disable": {"reason": "reserved for lab work"},
                },
            ],
            6,
            {"admission": "open", "posture": "degraded"},
        )
        rc, out = self.run_probe("--workers", "--root", str(root))
        self.assertEqual(rc, 0, out)
        self.assertIn("class=held", out)
        self.assertIn("class=unknown", out)
        self.assertIn("usable 2 < claimed 6", out)
        self.assertIn("0 fail", out)

    def test_two_floors_share_one_row(self) -> None:
        root = write_fixture(
            Path(self.work.path),
            [warning("contabo-2", 4, 21.0)],
            4,
            {"admission": "open", "posture": "remote_ready"},
        )
        rc, out = self.run_probe("--workers", "--root", str(root))
        self.assertEqual(rc, 0, out)
        self.assertIn("lane rust-gate: REFUSE class=disk", out)
        self.assertIn("lane ts-release: ADMIT class=disk", out)
        self.assertIn("lane ts-release keeps use:", out)
        self.assertIn("0 fail", out)


if __name__ == "__main__":
    unittest.main(verbosity=2)

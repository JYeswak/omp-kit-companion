#!/usr/bin/env python3
"""Unit tests for scripts/check-plan-register.py (ompkit-0ckbe.16, PLANREG1).

Builds good and bad registers in owned scratch dirs and asserts the checker accepts
the shipped register and refuses TBD cells, unknown beads, unknown gates, and short
round logs while naming the offending row.
"""
from __future__ import annotations

import contextlib
import importlib.util
import io
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "check-plan-register.py"


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


checker = _load("check_plan_register", SCRIPT)
kitlib_tmp = _load("kitlib_tmp", ROOT / "scripts" / "kitlib_tmp.py")

GOOD_REQ_ROW = "| REQ-01 | Sample question? | {disp} | {resolver} | {close} |"


def _write_register(tmp: Path, rows: list[str], known: str = "") -> None:
    doc = tmp / "docs" / "rust-port"
    doc.mkdir(parents=True, exist_ok=True)
    body = "\n".join(
        [
            "# Register",
            "",
            "| ID | Question | Disposition | Resolver | Close condition |",
            "|---|---|---|---|---|",
            *rows,
            "",
            "## Known beads",
            "",
            "- `ompkit-z33ty` — OPEN fence.",
            "- `ompkit-qs8hr` — OPEN gate.",
            *([known] if known else []),
            "",
            "## Known gates",
            "",
            "- `joshua-cutover` — cutover call.",
            "- `RUSTGATE1` — start gate.",
            "",
        ]
    )
    (doc / "REQUIREMENTS.md").write_text(body + "\n", encoding="utf-8")


def _write_rounds(tmp: Path, count: int) -> None:
    doc = tmp / "docs" / "rust-port"
    doc.mkdir(parents=True, exist_ok=True)
    rows = [
        f"| R{i} | Luna/Muse authoring pass {i} | AUTHORING | Pass integrated; not review evidence. | rev-{i} | 2026-12-09 |"
        for i in range(1, count + 1)
    ]
    body = "\n".join(
        [
            "# Round log",
            "",
            "| Round | Model | Verdict | Disposition | Plan rev | Date |",
            "|---|---|---|---|---|---|",
            *rows,
            "",
        ]
    )
    (doc / "ROUND-LOG.md").write_text(body + "\n", encoding="utf-8")


def _good_rows() -> list[str]:
    rows = []
    for i in range(1, 21):
        rows.append(
            GOOD_REQ_ROW.format(
                disp="BLOCKS_BUILD",
                resolver="-",
                close=f"Blocks the slice until fixture {i} is frozen in tree.",
            ).replace("REQ-01", f"REQ-{i:02d}")
        )
    for i in range(1, 4):
        rows.append(
            f"| UNK-0{i} | Open shape {i}? | BLOCKS_BUILD | - "
            f"| Blocks the slice until shape {i} is fixture-pinned. |"
        )
    rows.append(
        "| DEC-01 | Review-evidence gate? | HUMAN_DECISION | joshua-cutover "
        "| Joshua confirms the blend round happened or waives it. |"
    )
    rows.append(
        "| UNK-04 | Extra probe? | ASSUME_REVERSIBLY | - "
        "| Falsifier: the probe surfaces a flag and this row is re-cut. |"
    )
    return rows


class PlanRegisterTest(unittest.TestCase):
    def setUp(self) -> None:
        scratch_root = ROOT / "var" / "agent-tmp"
        scratch_root.mkdir(parents=True, exist_ok=True)
        self._owned = kitlib_tmp.owned_tmp(
            "planreg-test", root=str(scratch_root), bead="ompkit-0ckbe.16"
        )
        self.tmp = Path(self._owned.path)
        self.addCleanup(self._owned.cleanup)

    def test_shipped_register_is_clean(self) -> None:
        findings, checked = checker.check_register(ROOT, resolve=False)
        self.assertEqual(findings, [])
        self.assertGreaterEqual(checked, 24)
        findings, _ = checker.check_register(ROOT, resolve=True)
        self.assertEqual(findings, [])

    def test_shipped_round_log_is_clean(self) -> None:
        findings, count = checker.check_rounds(ROOT)
        self.assertEqual(findings, [])
        self.assertGreaterEqual(count, 7)

    def test_tbd_cell_is_refused_naming_row(self) -> None:
        rows = _good_rows()
        rows[3] = rows[3].replace("BLOCKS_BUILD", "TBD")
        _write_register(self.tmp, rows)
        findings, _ = checker.check_register(self.tmp, resolve=False)
        self.assertTrue(findings)
        self.assertTrue(any("REQ-04" in finding for finding in findings))

    def test_unknown_bead_is_refused_naming_row(self) -> None:
        rows = _good_rows()
        rows.append(
            "| REQ-21 | Stray question? | DEFER_TO_BEAD | ompkit-nope-unknown "
            "| Some other bead handles this work item. |"
        )
        _write_register(self.tmp, rows)
        findings, _ = checker.check_register(self.tmp, resolve=True)
        self.assertTrue(
            any("REQ-21" in finding and "unknown bead" in finding for finding in findings)
        )

    def test_unknown_gate_is_refused_naming_row(self) -> None:
        rows = _good_rows()
        rows.append(
            "| REQ-21 | Stray question? | HUMAN_DECISION | joshua-nope "
            "| Someone with authority decides this open item. |"
        )
        _write_register(self.tmp, rows)
        findings, _ = checker.check_register(self.tmp, resolve=True)
        self.assertTrue(
            any("REQ-21" in finding and "unknown gate" in finding for finding in findings)
        )

    def test_assumption_without_falsifier_is_refused(self) -> None:
        rows = _good_rows()
        rows.append(
            "| REQ-21 | Stray question? | ASSUME_REVERSIBLY | - "
            "| The working default stands until someone re-cuts this row later. |"
        )
        _write_register(self.tmp, rows)
        findings, _ = checker.check_register(self.tmp, resolve=True)
        self.assertTrue(
            any("REQ-21" in finding and "falsifier" in finding for finding in findings)
        )

    def test_short_round_log_is_refused(self) -> None:
        _write_register(self.tmp, _good_rows())
        _write_rounds(self.tmp, 2)
        findings, _ = checker.check_rounds(self.tmp)
        self.assertTrue(findings)

    def test_main_prints_zero_fail_summary(self) -> None:
        buffer = io.StringIO()
        with contextlib.redirect_stdout(buffer):
            rc = checker.main(["--root", str(ROOT)])
        self.assertEqual(rc, 0)
        self.assertIn("0 fail", buffer.getvalue().splitlines()[-1])

    def test_rounds_mode_prints_zero_fail_summary(self) -> None:
        buffer = io.StringIO()
        with contextlib.redirect_stdout(buffer):
            rc = checker.main(["--rounds", "--root", str(ROOT)])
        self.assertEqual(rc, 0)
        self.assertIn("0 fail", buffer.getvalue().splitlines()[-1])

    def test_planted_fixture_is_refused_naming_row(self) -> None:
        fixture = ROOT / "tests" / "fixtures" / "plan-register-bad"
        buffer = io.StringIO()
        with contextlib.redirect_stdout(buffer):
            rc = checker.main(["--root", str(fixture)])
        output = buffer.getvalue()
        self.assertNotEqual(rc, 0)
        self.assertIn("REQ-07", output)
        self.assertNotIn("0 fail", output)
        self.assertIn("1 fail", output)


if __name__ == "__main__":
    unittest.main()

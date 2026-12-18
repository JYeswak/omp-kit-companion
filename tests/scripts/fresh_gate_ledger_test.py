#!/usr/bin/env python3
"""BASERED1 (ompkit-mcbyb): the fresh-gate ledger names the failing tests excused as BASE_RED.

A push that is refused only for a suite the candidate turned red must be told apart from one excused
because the suite was already red at the base, so the row carries the excused names. This runs the real
writer (scripts/fresh-gate-ledger.py) with a fixture environment, so the block is proved on the path a
push takes rather than on a copy of the logic.
"""
from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import kitlib_run  # noqa: E402
from kitlib_tmp import owned_tmp  # noqa: E402

LEDGER = str(ROOT / "scripts" / "fresh-gate-ledger.py")


def fixture_environment(work: str, ledger: str, **overrides: str) -> dict[str, str]:
    """The minimum environment the writer reads, plus whatever a case overrides."""
    Path(work).mkdir(parents=True, exist_ok=True)
    (Path(work) / "metrics.json").write_text("[]", encoding="utf-8")
    (Path(work) / "declared.txt").write_text("", encoding="utf-8")
    (Path(work) / "phases.txt").write_text("", encoding="utf-8")
    environment = {
        "METRICS": str(Path(work) / "metrics.json"),
        "DECLARED": str(Path(work) / "declared.txt"),
        "GATE_PHASES": str(Path(work) / "phases.txt"),
        "WORKDIR": work,
        "START_MS": "0",
        "RUN_CHANGED": "",
        "RUN_FILES": "0",
        "RUN_TESTS": "0",
        "RUN_RC": "0",
        "RUN_COMMIT": "a" * 40,
        "RUN_BASE": "b" * 40,
        "WORKER_COUNT": "0",
        "LOAD_START": "[0, 0, 0]",
        "JUDGE": LEDGER,
        "JUDGE_ID": "basered1",
        "LEDGER": ledger,
    }
    environment.update(overrides)
    return environment


class BaseRedLedgerTests(unittest.TestCase):
    def write_row(self, **overrides: str) -> dict:
        with owned_tmp("basered1") as work:
            ledger = str(Path(work) / "runs.jsonl")
            environment = fixture_environment(work, ledger, **overrides)
            result = kitlib_run.run([sys.executable, "-B", LEDGER], cwd=str(ROOT),
                                    env=environment, deadline_s=60)
            self.assertEqual(result.rc, 0, result.stderr.decode("utf-8", "replace"))
            rows = [json.loads(line) for line in Path(ledger).read_text(encoding="utf-8").splitlines()
                    if line.strip()]
            self.assertEqual(len(rows), 1)
            return rows[0]

    def test_no_excused_name_leaves_the_block_absent(self):
        row = self.write_row()
        self.assertNotIn("base_red", row)
        self.assertEqual(row["version"], 2)
        self.assertEqual(row["commit"], "a" * 40)

    def test_excused_names_are_recorded_named_and_unknown(self):
        row = self.write_row(
            BASE_RED_NAMES="tests/cli/always-red.test.sh\ntests/cli/other-red.test.sh\n",
            BASE_UNKNOWN_NAMES="tests/cli/added.test.sh\n",
        )
        self.assertEqual(row["base_red"]["named"],
                         ["tests/cli/always-red.test.sh", "tests/cli/other-red.test.sh"])
        self.assertEqual(row["base_red"]["unknown"], ["tests/cli/added.test.sh"])
        # Additive: the row keeps every field a reader already relied on.
        self.assertEqual(row["version"], 2)
        self.assertEqual(row["base"], "b" * 40)
        self.assertEqual(row["rc"], 0)
        self.assertIn("evidence_level", row)

    def test_a_turned_red_suite_is_not_recorded_as_an_excuse(self):
        # A suite the candidate turned red is named in the refusal, not in the excuse, so only the base
        # names reach the row; an empty unknown list must not invent an entry.
        row = self.write_row(BASE_RED_NAMES="tests/cli/always-red.test.sh\n")
        self.assertEqual(row["base_red"], {"named": ["tests/cli/always-red.test.sh"], "unknown": []})


if __name__ == "__main__":
    unittest.main()

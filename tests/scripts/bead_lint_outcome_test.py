#!/usr/bin/env python3
"""OUTCOMEGRAMMAR1 (ompkit-hybr0): bead-lint refuses an acceptance box whose outcome after `-> rc N`
carries free prose.

Allowed after `-> rc N`: nothing, `and prints <text>`, or `and contains <text>`. Anything else
(`with the control case passing`, `or 4`, ...) is literal output to src/verify.ts's judgeExpectation,
so a green run fails verify on text it never printed (J-2026-12-09, ompkit-ipctz.2).

Create and update refuse a new/changed prose box naming it with the corrected form; an unchanged
stored box is a legacy notice (like REPLAYABLE1). A claim refuses every prose box, old and new.

BR_UPDATE_LINT points at the br-update-lint.py under test (scripts/plant-parent.sh plants the parent).

Run: python3 tests/scripts/bead_lint_outcome_test.py
"""
from __future__ import annotations

import json
import os
import sys
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "scripts"
sys.path.insert(0, str(SCRIPTS))
import bead_lint  # noqa: E402
import kitlib_tmp  # noqa: E402  (owned temp dirs: removed on exit and HUP/INT/TERM)
from pysafe import run_bounded  # noqa: E402  (cancel-safe spawn: own process group, hard deadline)

UPDATE_LINT = os.environ.get("BR_UPDATE_LINT", str(SCRIPTS / "br-update-lint.py"))
ENFORCED_AT = "2026-10-24T00:00:00.000001Z"
PRIORART_SUFFIX = (
    "\nGOAL: fixture bead for a lint test; measured by this test.\nNATIVE: none needed for a fixture.\n"
    "EXISTING: none, a fixture.\nDECISION: EXTEND the lint under test; no new tool.\nBEST: none, a fixture."
)
CLEAN_DESC = "WHAT: (a) gate parser tags. WHY: early submissions bounce." + PRIORART_SUFFIX

PLANTED_BOX = "- [ ] [b] [build] planted: a refused box is caught `false` -> rc 1"
PROSE_BOX = "- [ ] [a] [build] control: the suite passes `true` -> rc 0 with the control case passing"
ALLOWED_BOXES = (
    ("rc", "- [ ] [a] [build] control: the suite passes `true` -> rc 0"),
    ("prints", '- [ ] [a] [build] control: the suite passes `true` -> rc 0 and prints "ok"'),
    ("contains", "- [ ] [a] [build] control: the suite passes `true` -> rc 0 and contains ok"),
)


def acceptance(control: str) -> str:
    """One control box plus the planted box every build bead's acceptance needs (d-negative-specimen)."""
    return control + "\n" + PLANTED_BOX

FAKE_BR = """#!/usr/bin/env python3
import json, os, sys
bead = json.load(open(os.environ["FAKE_BR_BEAD"], encoding="utf-8"))
args = sys.argv[1:]
if "show" in args or "list" in args:
    print(json.dumps([bead]))
    sys.exit(0)
sys.exit(2)
"""


def fixture(acceptance: str) -> dict:
    return {
        "id": "ocg-1", "title": "Outcome grammar fixture", "status": "open", "priority": 2,
        "issue_type": "task", "labels": ["gate"], "description": CLEAN_DESC,
        "acceptance_criteria": acceptance, "created_at": ENFORCED_AT, "assignee": None,
        "dependencies": [],
    }


class OutcomeGrammar(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.work = kitlib_tmp.owned_tmp("bead-lint-outcome-test")
        cls.root = Path(cls.work.path)
        cls.fake_br = cls.root / "br"
        cls.fake_br.write_text(FAKE_BR, encoding="utf-8")
        cls.fake_br.chmod(0o700)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.work.cleanup()

    def run_update(self, bead: dict, *flags: str) -> tuple[int, str]:
        state = self.root / f"state-{self.id().rsplit('.', 1)[-1]}-{time.monotonic_ns()}"
        (state / ".beads").mkdir(parents=True)
        bead_file = state / "bead.json"
        bead_file.write_text(json.dumps(bead), encoding="utf-8")
        env = {
            "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
            "HOME": str(state),
            "XDG_STATE_HOME": str(state),
            "BR_UPDATE_REAL": str(self.fake_br),
            "BR_UPDATE_PROJECT": str(state),
            "FAKE_BR_BEAD": str(bead_file),
        }
        result = run_bounded([sys.executable, UPDATE_LINT, "update", bead["id"], *flags], 60, env=env, cwd=str(state))
        self.assertEqual(result.outcome, "OK")
        return result.returncode, result.stderr.decode("utf-8", "replace")

    def test_update_refuses_a_prose_outcome_naming_the_box_and_showing_the_corrected_form(self) -> None:
        rc, err = self.run_update(fixture(acceptance("- [ ] [a] [build] placeholder `true` -> rc 0")), "--acceptance-criteria", acceptance(PROSE_BOX))
        self.assertEqual(rc, 4, err)
        self.assertIn("LINT_REFUSED", err)
        self.assertIn(bead_lint.OUTCOME_CHECK, err)
        # names the box and shows the corrected form: the prose dropped, `-> rc 0` kept
        self.assertIn("with the control case passing", err)
        self.assertIn("corrected form: - [ ] [a] [build] control: the suite passes `true` -> rc 0", err)
        for name, box in ALLOWED_BOXES:
            with self.subTest(form=name):
                rc_ok, err_ok = self.run_update(fixture(acceptance(box)), "--acceptance-criteria", acceptance(box))
                self.assertEqual((rc_ok, err_ok), (0, ""))

    def test_claim_refuses_a_prose_outcome_and_admits_every_allowed_form(self) -> None:
        # The claim gate reads the stored acceptance: an old prose box must be migrated before the bead is claimed.
        rc, err = self.run_update(fixture(acceptance(PROSE_BOX)), "--claim")
        self.assertEqual(rc, 4, err)
        self.assertIn("REFUSED_NOT_REPLAYABLE", err)
        self.assertIn("with the control case passing", err)
        self.assertIn("corrected form: - [ ] [a] [build] control: the suite passes `true` -> rc 0", err)
        for name, box in ALLOWED_BOXES:
            with self.subTest(form=name):
                rc_ok, err_ok = self.run_update(fixture(acceptance(box)), "--claim")
                self.assertEqual((rc_ok, err_ok), (0, ""))

    def test_create_refuses_prose_and_reports_an_unchanged_stored_box_as_legacy(self) -> None:
        # Create path: a new bead's prose box is a failure from the replayable admission the create guard calls.
        failures, _ = bead_lint.replayable_findings(fixture(acceptance(PROSE_BOX)), None)
        self.assertTrue(any(f.startswith(f"{bead_lint.OUTCOME_CHECK}:") for f in failures), failures)
        self.assertIn("with the control case passing", " ".join(failures))
        for name, box in ALLOWED_BOXES:
            with self.subTest(form=name):
                ok_failures, _ = bead_lint.replayable_findings(fixture(acceptance(box)), None)
                self.assertEqual([f for f in ok_failures if f.startswith(f"{bead_lint.OUTCOME_CHECK}:")], [])
        # Update path over an unchanged stored box: reported, not refused.
        legacy_failures, legacy_notices = bead_lint.replayable_findings(fixture(acceptance(PROSE_BOX)), acceptance(PROSE_BOX))
        self.assertEqual([f for f in legacy_failures if f.startswith(f"{bead_lint.OUTCOME_CHECK}:")], [])
        self.assertTrue(any(n.startswith("OUTCOME_PROSE_LEGACY ") for n in legacy_notices), legacy_notices)
        rc, err = self.run_update(fixture(acceptance(PROSE_BOX)), "--description", CLEAN_DESC)
        self.assertEqual(rc, 0, err)
        self.assertIn("OUTCOME_PROSE_LEGACY", err)


if __name__ == "__main__":
    unittest.main(verbosity=2)

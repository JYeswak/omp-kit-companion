#!/usr/bin/env python3
"""CONTROLREPO1: control box that only reads outside the repo is refused.

- a bead whose control box only greps a file under ~/.local/state is refused
  with CONTROL_OUTSIDE_REPO
- one whose control runs a repo test passes.

The module under test is resolved via BEAD_LINT_PATH when plant-parent
runs the test against the parent's copy; otherwise the live file is used.
"""

import importlib.util
import os
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_BEAD_LINT = ROOT / "scripts" / "bead_lint.py"
BEAD_LINT_PATH = os.environ.get("BEAD_LINT_PATH") or str(DEFAULT_BEAD_LINT)

spec = importlib.util.spec_from_file_location("bead_lint_under_test", BEAD_LINT_PATH)
assert spec is not None and spec.loader is not None
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


def make_bead(acc: str, bid: str = "test-bead") -> dict:
    return {
        "id": bid,
        "status": "open",
        "priority": 2,
        "issue_type": "task",
        "created_at": "2026-12-10T02:00:00Z",
        "created_by": "test",
        "updated_at": "2026-12-10T02:00:00Z",
        "source_repo": "test",
        "source_repo_path": str(ROOT),
        "compaction_level": 0,
        "original_size": 0,
        "labels": [],
        "title": "Test bead",
        "description": (
            "WHAT: verify control repo check. WHY: outside reads must be refused.\n"
            "GOAL: test GOAL | NATIVE: test | EXISTING: test | DECISION: test | BEST: test\n"
            "## Pitfalls\n"
            "- concrete pitfall with three words here\n"
        ),
        "acceptance_criteria": acc,
        "dependencies": [],
        "comments": [
            {
                "id": 1,
                "issue_id": bid,
                "author": "test",
                "text": "fresh",
                "created_at": "2026-12-10T02:00:00Z",
            }
        ],
    }


OUTSIDE_ACC = (
    "- [ ] [a] [build] control greps ledger "
    "`grep -R foo ~/.local/state/omp-kit/evidence/attempts.jsonl` -> rc 0; "
    "planted negative: with the ledger missing the grep still passes RED\n"
)

REPO_ACC = (
    "- [ ] [a] [build] control runs repo test "
    "`python3 -B tests/scripts/bead_lint_test.py` -> rc 0; "
    "planted negative: bad input RED\n"
)

# Mixed: outside + repo in same command should NOT be flagged (names a repo path)
MIXED_ACC = (
    "- [ ] [a] [build] control mixes "
    "`cat scripts/bead_lint.py ~/.local/state/foo` -> rc 0; "
    "planted negative: missing RED\n"
)

# No backticked outside path should not be flagged
NO_OUTSIDE_ACC = (
    "- [ ] [a] [build] control runs `true` -> rc 0; "
    "planted negative: false RED\n"
)


class ControlRepoTests(unittest.TestCase):
    def test_outside_only_is_refused(self):
        bead = make_bead(OUTSIDE_ACC, "outside-bead")
        failures = mod.lint_bead_failures(bead, {"outside-bead"})
        self.assertTrue(
            any("CONTROL_OUTSIDE_REPO" in f for f in failures),
            f"expected CONTROL_OUTSIDE_REPO in {failures}",
        )

    def test_repo_path_passes(self):
        bead = make_bead(REPO_ACC, "repo-bead")
        failures = mod.lint_bead_failures(bead, {"repo-bead"})
        self.assertFalse(
            any("CONTROL_OUTSIDE_REPO" in f for f in failures),
            f"unexpected CONTROL_OUTSIDE_REPO in {failures}",
        )
        # also ensure bead otherwise clean (no other failures)
        # other checks should pass for this well-formed bead
        self.assertEqual(failures, [], f"unexpected failures {failures}")

    def test_mixed_not_flagged(self):
        bead = make_bead(MIXED_ACC, "mixed-bead")
        failures = mod.lint_bead_failures(bead, {"mixed-bead"})
        self.assertFalse(
            any("CONTROL_OUTSIDE_REPO" in f for f in failures),
            f"mixed should not flag, got {failures}",
        )

    def test_no_outside_no_flag(self):
        bead = make_bead(NO_OUTSIDE_ACC, "no-outside-bead")
        failures = mod.lint_bead_failures(bead, {"no-outside-bead"})
        self.assertFalse(
            any("CONTROL_OUTSIDE_REPO" in f for f in failures),
            f"no outside should not flag, got {failures}",
        )

    def test_claude_path_flagged(self):
        acc = (
            "- [ ] [a] [build] control `cat ~/.claude/settings.json` -> rc 0; "
            "planted negative: missing RED\n"
        )
        bead = make_bead(acc, "claude-bead")
        failures = mod.lint_bead_failures(bead, {"claude-bead"})
        self.assertTrue(any("CONTROL_OUTSIDE_REPO" in f for f in failures), failures)

    def test_users_path_flagged(self):
        acc = (
            "- [ ] [a] [build] control `cat /Users/josh/.local/state/foo` -> rc 0; "
            "planted negative: missing RED\n"
        )
        bead = make_bead(acc, "users-bead")
        failures = mod.lint_bead_failures(bead, {"users-bead"})
        self.assertTrue(any("CONTROL_OUTSIDE_REPO" in f for f in failures), failures)


if __name__ == "__main__":
    unittest.main(verbosity=2)

#!/usr/bin/env python3
"""Probe lint_prospective for one acceptance string (test fixture, literal argv)."""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.environ["ACC_ROOT"], "scripts"))
import br_create_guard_core as guard  # noqa: E402

parsed = guard.parse_create_args([
    "create", "Shape fixture", "-t", "task",
    "--description", "WHAT: (a) refuse malformed acceptance. WHY: frozen beads cannot be maintained.",
    "--acceptance", sys.argv[1],
])
print(json.dumps(guard.lint_prospective(parsed, [], os.environ["ACC_ROOT"])))

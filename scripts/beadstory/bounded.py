"""beadstory: every child process runs bounded, through the kit's own pysafe runner.

pysafe's ratchet refuses a bare subprocess.run in changed Python: a timeout alone leaves descendants alive
after the direct child is killed. This wrapper is the one place the stages call out to git or to a stage,
so a hang cannot outlive the call and no caller has to remember the rule.
"""
from __future__ import annotations

import sys
from pathlib import Path

_KIT = Path(__file__).resolve().parents[2]
if str(_KIT / "scripts") not in sys.path:
    sys.path.insert(0, str(_KIT / "scripts"))

import pysafe  # noqa: E402


def run(argv: list[str], *, timeout: float, cwd: str | None = None, env: dict | None = None) -> pysafe.RunResult:
    return pysafe.run_bounded(argv, timeout, cwd=cwd, env=env)


def text(result: pysafe.RunResult) -> str:
    return result.stdout.decode("utf-8", "replace")


def stderr_text(result: pysafe.RunResult) -> str:
    return result.stderr.decode("utf-8", "replace")

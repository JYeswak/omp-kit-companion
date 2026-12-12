"""beadstory: every child process runs bounded, through the kit's own pysafe runner.

pysafe's ratchet refuses a bare subprocess.run in changed Python: a timeout alone leaves descendants alive
after the direct child is killed. This wrapper is the one place the stages call out to git or to a stage.

ARCMINE1 rework (ReviewVerifyGate2): `run_bounded` does not raise on a timeout - it returns
`outcome=TIMEOUT`, `rc=-15`, empty stdout. Decoding that stdout alone turns a hang into an empty
"successful" answer, which would silently shrink the corpus and move the recall numbers. `checked()` is the
one call every stage uses: it raises on any non-OK outcome or non-zero exit, carrying the stderr, so a
non-repository path or a hung child fails the stage loudly instead of returning nothing.
"""
from __future__ import annotations

import sys
from pathlib import Path

_KIT = Path(__file__).resolve().parents[2]
if str(_KIT / "scripts") not in sys.path:
    sys.path.insert(0, str(_KIT / "scripts"))

import pysafe  # noqa: E402


class ChildFailed(RuntimeError):
    """A child exited non-zero, timed out, or could not be started."""


def run(argv: list[str], *, timeout: float, cwd: str | None = None, env: dict | None = None) -> pysafe.RunResult:
    return pysafe.run_bounded(argv, timeout, cwd=cwd, env=env)


def text(result: pysafe.RunResult) -> str:
    return result.stdout.decode("utf-8", "replace")


def stderr_text(result: pysafe.RunResult) -> str:
    return result.stderr.decode("utf-8", "replace")


def checked(argv: list[str], *, timeout: float, cwd: str | None = None, env: dict | None = None,
            allow: tuple[int, ...] = (0,)) -> str:
    """Run `argv` and return its stdout, raising unless it completed with an allowed exit status.

    A timeout is a failure, not an empty answer: `run_bounded` reports it as outcome TIMEOUT with rc -15.
    """
    result = run(argv, timeout=timeout, cwd=cwd, env=env)
    if result.outcome != pysafe.OK or result.returncode not in allow:
        detail = stderr_text(result).strip()[:400] or "no stderr"
        raise ChildFailed(f"{' '.join(argv[:3])}: outcome={result.outcome} rc={result.returncode}: {detail}")
    return text(result)

"""beadstory: every child process runs bounded, through the kit's own pysafe runner.

pysafe's ratchet refuses a bare subprocess.run in changed Python: a timeout alone leaves descendants alive
after the direct child is killed. This wrapper is the one place the stages call out to git or to a stage.

ARCMINE1 rework (ReviewVerifyGate2, rounds 1 and 2):
  - `run_bounded` does not raise on a timeout - it returns `outcome=TIMEOUT` with a returncode that can read
    as success when the child traps SIGTERM and exits 0. `checked()` raises on any non-OK outcome, so a hang
    can never be mistaken for an empty answer.
  - `run_bounded` caps each stream at 1 MiB by default and reports `stdout_truncated`. The commit query for
    this repository is ~3.6 MB, so the default silently cut it to a prefix and the stage accepted the partial
    corpus. `checked()` refuses a truncated stream, and the cap here is measured with headroom over that
    query rather than left at the default.
"""
from __future__ import annotations

import sys
from pathlib import Path

_KIT = Path(__file__).resolve().parents[2]
if str(_KIT / "scripts") not in sys.path:
    sys.path.insert(0, str(_KIT / "scripts"))

import pysafe  # noqa: E402

# Measured 2026-12-12: `git log --format=%H%x00%aI%x00%s%x00%B%x1e` for this repository is 3.6 MB, and a
# repository an order of magnitude bigger must still fit, so the cap is 64 MiB - 17x the measured query.
CAP_BYTES = 64 << 20


class ChildFailed(RuntimeError):
    """A child exited non-zero, timed out, was truncated, or could not be started."""


def run(argv: list[str], *, timeout: float, cwd: str | None = None, env: dict | None = None,
        cap_bytes: int = CAP_BYTES) -> pysafe.RunResult:
    return pysafe.run_bounded(argv, timeout, cwd=cwd, env=env, cap_bytes=cap_bytes)


def text(result: pysafe.RunResult) -> str:
    return result.stdout.decode("utf-8", "replace")


def stderr_text(result: pysafe.RunResult) -> str:
    return result.stderr.decode("utf-8", "replace")


def checked(argv: list[str], *, timeout: float, cwd: str | None = None, env: dict | None = None,
            allow: tuple[int, ...] = (0,), cap_bytes: int = CAP_BYTES) -> str:
    """Run `argv` and return its stdout, raising unless it completed with an allowed exit status.

    A timeout is a failure even when the child's own exit status reads 0, and a truncated stream is a failure
    even when the exit status is 0: both would otherwise be accepted as a complete answer.
    """
    result = run(argv, timeout=timeout, cwd=cwd, env=env, cap_bytes=cap_bytes)
    if result.outcome != pysafe.OK:
        detail = stderr_text(result).strip()[:400] or "no stderr"
        raise ChildFailed(f"{' '.join(argv[:3])}: outcome={result.outcome} rc={result.returncode}: {detail}")
    if result.stdout_truncated or result.stderr_truncated:
        raise ChildFailed(
            f"{' '.join(argv[:3])}: output truncated at {cap_bytes} bytes per stream, so the answer is a "
            f"prefix and cannot be trusted")
    if result.returncode not in allow:
        detail = stderr_text(result).strip()[:400] or "no stderr"
        raise ChildFailed(f"{' '.join(argv[:3])}: rc={result.returncode}: {detail}")
    return text(result)

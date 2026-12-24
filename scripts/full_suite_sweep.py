"""Remove abandoned full-suite ``$HOME/work/run-*`` directories before a run.

The shell text stays in ``remote-run-sweep.sh`` so it can be tested on its own;
this module only ships it to each planned worker and reports what it did.
"""
from __future__ import annotations

from pathlib import Path
from typing import Callable, Iterable

SHELL = Path(__file__).with_name("remote-run-sweep.sh")
SWEEP_DEADLINE_S = 30.0


def sweep_workers(
    workers: Iterable[str],
    deadline_s: float,
    remote: Callable[..., object],
    say: Callable[[str], None],
) -> None:
    """Best-effort sweep; a worker that cannot sweep never stops the run."""
    if deadline_s <= 0:
        return
    try:
        script = SHELL.read_bytes()
    except OSError as error:
        say(f"run sweep unavailable ({type(error).__name__}); run continues")
        return
    for worker in sorted(workers):
        try:
            result = remote(
                worker,
                "sh -s",
                deadline_s=min(deadline_s, SWEEP_DEADLINE_S),
                stdin=script,
            )
        except Exception as error:  # network or transport failure is not a run failure
            say(f"shard {worker}: run sweep could not start ({type(error).__name__}); run continues")
            continue
        for line in getattr(result, "stdout", b"").decode("utf-8", "replace").splitlines():
            say(f"shard {worker}: {line}")
        if getattr(result, "rc", 1) != 0 or getattr(result, "timed_out", False):
            say(f"shard {worker}: run sweep incomplete; run continues")

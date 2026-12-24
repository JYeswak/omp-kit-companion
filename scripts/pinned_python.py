#!/usr/bin/env python3
"""Pinned producer identity for suite readers (VERDICTPYTHON1).

The full-suite runner executes under scripts/fixed-env.sh, so every valid row's
judge.python is that environment's `python3` version. A reader invoked outside the
pinned environment (a macOS login PATH with Homebrew first, a caller shim) must
compare against the pinned value, never its own sys.version, and never a field of
the record being judged. The caller supplies the pinned environment it computed
itself (metrics.suite_environment()); this module only runs `python3 --version`
under it and shapes the expected-producer dicts.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from kitlib_run import run

_PINNED_PYTHON: str | None = None
_PINNED_PYTHON_PROBED = False


def pinned_python_version(environment: dict[str, str]) -> str | None:
    """Short `sys.version`-style version of the pinned suite `python3`; None when it cannot be determined."""
    global _PINNED_PYTHON, _PINNED_PYTHON_PROBED
    if _PINNED_PYTHON_PROBED:
        return _PINNED_PYTHON
    _PINNED_PYTHON_PROBED = True
    try:
        result = run(["python3", "--version"], env=environment, deadline_s=10)
        if result.rc != 0 or result.timed_out or result.truncated:
            return None
        match = re.fullmatch(r"Python (\d+\.\d+\.\d+\S{0,16})", result.stdout.decode("utf-8", errors="strict").strip())
        _PINNED_PYTHON = match[1] if match else None
    except (OSError, ValueError, TypeError, KeyError):
        _PINNED_PYTHON = None
    return _PINNED_PYTHON


def required_python_version(environment: dict[str, str]) -> str:
    """The pinned version, or a refusal: a guess (the caller's own python) would let an unproven producer pass."""
    version = pinned_python_version(environment)
    if version is None:
        raise ValueError("PINNED_PYTHON_UNAVAILABLE: python3 --version gave no version in the pinned suite environment")
    return version


def default_producer(sha256: str, environment: dict[str, str]) -> dict:
    """Expected local producer: the judge bytes with the pinned python."""
    return {"sha256": sha256, "python": required_python_version(environment)}


def historical_producer(first_judge: object, environment: dict[str, str], default_sha256: str) -> dict:
    """Historical reference producer. Historical rows establish only a reference, never a reusable current
    PASS: the record keeps its own judge bytes (judge evolution), but never its own python, so the record
    cannot judge itself. A malformed record judge falls back to the strict current default (still refused
    unless the rows genuinely match it)."""
    sha256 = first_judge.get("sha256") if isinstance(first_judge, dict) else None
    if (not isinstance(sha256, str) or len(sha256) != 64
            or any(char not in "0123456789abcdef" for char in sha256)):
        sha256 = default_sha256
    return {"sha256": sha256, "python": required_python_version(environment)}

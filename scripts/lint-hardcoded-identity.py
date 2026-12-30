#!/usr/bin/env python3
"""Reject hardcoded fleet seat names and machine-local home paths in source.

Usage:
    python3 scripts/lint-hardcoded-identity.py [FILE ...]
    python3 scripts/lint-hardcoded-identity.py -    # read stdin
    python3 scripts/lint-hardcoded-identity.py      # read stdin

Deterministic rule:
  * A seat-name token is an adjective+noun pair from the native seat mint
    vocabulary (for example Rose+Squirrel, Teal+Puma, Peach+Leopard,
    Foggy+Tower), optionally followed by a hyphen suffix such as ``-w1``.
  * A home path is the literal machine-local home prefix ``/Users/`` +
    ``josh`` followed by a path separator or a non-name character.
  * A line containing the literal marker ``identlint:allow`` is exempt in
    full. Use it only for a named fixture constant, with a short reason in a
    comment on the same line, e.g.
        fixture = "RoseSquirrel-w1"  # identlint:allow fixture constant

Exit status is 0 when every scanned input is clean, 1 when any finding is
reported, and 2 for an unreadable input.
"""
from __future__ import annotations

import argparse
import re
import sys
from collections.abc import Iterable, Iterator

# Assemble the patterns from pieces so this file passes its own scan.
SEAT_ADJECTIVES = (
    "Amber", "Crimson", "Foggy", "Jade", "Peach", "Rose", "Teal", "Turquoise",
    "Silver", "Golden", "Blazing", "Copper", "Emerald", "Frosty", "Hazel",
    "Indigo", "Lively", "Misty", "Nimble", "Onyx", "Quiet", "Radiant",
    "Saffron", "Violet",
)
SEAT_NOUNS = (
    "Heron", "Horizon", "Leopard", "Lake", "Summit", "Puma", "Squirrel",
    "Tower", "Valley", "Wren", "Badger", "Falcon", "Fox", "Grove", "Harbor",
    "Ibis", "Kestrel", "Lynx", "Meadow", "Osprey", "Quail", "Raven", "Swift",
    "Tiger",
)
HOME_PREFIX = "/Users/" + "josh"
SEAT_PATTERN = re.compile(
    r"\b(?:"
    + "|".join(
        adjective + noun
        for adjective in SEAT_ADJECTIVES
        for noun in SEAT_NOUNS
    )
    + r")(?:-[A-Za-z0-9][A-Za-z0-9-]*)?\b"
)
HOME_PATH_PATTERN = re.compile(re.escape(HOME_PREFIX) + r"(?=/|$|[^A-Za-z0-9_])")
ALLOW_MARKER = "identlint:allow"


def scan_text(text: str, label: str) -> Iterator[str]:
    for number, line in enumerate(text.splitlines(), start=1):
        if ALLOW_MARKER in line:
            continue
        for match in SEAT_PATTERN.finditer(line):
            yield (
                f"{label}:{number}:{match.start() + 1}: hardcoded seat name "
                f"'{match.group(0)}' (add `{ALLOW_MARKER}` for a named fixture)"
            )
        for match in HOME_PATH_PATTERN.finditer(line):
            yield (
                f"{label}:{number}:{match.start() + 1}: hardcoded home path "
                f"'{match.group(0)}' (add `{ALLOW_MARKER}` for a named fixture)"
            )


def _iter_inputs(paths: list[str]) -> Iterable[tuple[str, str]]:
    if not paths:
        paths = ["-"]
    for path in paths:
        if path == "-":
            if sys.stdin.isatty():
                raise OSError("stdin is a terminal; pipe input or pass file paths")
            yield "<stdin>", sys.stdin.read()
            continue
        try:
            with open(path, encoding="utf-8", errors="replace") as handle:
                yield path, handle.read()
        except OSError as exc:
            raise OSError(f"{path}: {exc.strerror or exc}") from exc


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=f"Reject hardcoded fleet seat names and {HOME_PREFIX} home paths.",
        epilog=(
            f"Rule: native seat-mint adjective+noun tokens and the {HOME_PREFIX} "
            f"prefix are findings; any line containing `{ALLOW_MARKER}` is exempt."
        ),
    )
    parser.add_argument("files", nargs="*", help="files to scan; `-` or none reads stdin")
    args = parser.parse_args(argv)

    findings = 0
    try:
        for label, text in _iter_inputs(args.files):
            for finding in scan_text(text, label):
                print(finding)
                findings += 1
    except OSError as exc:
        print(f"lint-hardcoded-identity: {exc}", file=sys.stderr)
        return 2

    if findings:
        print(
            f"lint-hardcoded-identity: {findings} hardcoded identity finding(s) refused",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

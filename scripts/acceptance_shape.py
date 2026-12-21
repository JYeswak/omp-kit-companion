"""ACCSHAPE1 (ompkit-glsgc): acceptance must be a checkbox list.

Shared by the create guard (br_create_guard_core.lint_prospective) and the
update gate (br-update-lint.py) so both refusal paths use one definition.
Mirrors src/bead-acceptance.ts; repair rewrites only the bullet prefix.
"""
from __future__ import annotations

import re

_CHECKBOX = re.compile(r"^[ \t]*-\s*\[[ xX]\]")
_BULLET_BRACKET = re.compile(r"^([ \t]*)(-\s*)\[([^\]]*)\](.*)$")


def repair_acceptance_line(line: str) -> str:
    """Repair one line's bullet prefix only; non-bullet lines pass through."""
    if _CHECKBOX.match(line):
        return line
    match = _BULLET_BRACKET.match(line)
    if not match or not re.fullmatch(r"\S+", match.group(3)):
        return line
    return f"{match.group(1)}{match.group(2)}[ ] [{match.group(3)}]{match.group(4)}"


def repair_acceptance_shape(acceptance: str) -> str:
    """Rewrite only bullet prefixes; every other byte is preserved."""
    return "\n".join(repair_acceptance_line(line) for line in acceptance.split("\n"))


def acceptance_shape_offense(acceptance: str) -> tuple[int, str, str] | None:
    """First bullet line that is not a `- [ ]`/`- [x]` checkbox, or None."""
    for index, line in enumerate(acceptance.split("\n")):
        stripped = line.lstrip()
        if not stripped.startswith("-"):
            continue
        if _CHECKBOX.match(stripped):
            continue
        repaired = repair_acceptance_line(stripped)
        if repaired != stripped:
            return index + 1, stripped, repaired
    return None


def acceptance_shape_refusal(acceptance: str) -> str | None:
    """Refusal text naming the first offending line and the fix, or None."""
    offense = acceptance_shape_offense(acceptance)
    if offense is None:
        return None
    number, line, fix = offense
    return (
        f"acceptance is not a checkbox list: line {number} is {line!r}; "
        f"rewrite it as {fix!r} (bullet prefix must start \"- [ ] \") "
        f"before creating or updating the bead"
    )


def acceptance_shape_failure(acceptance: str) -> list[str]:
    """Failure entries for lint admission (empty when shaped)."""
    refusal = acceptance_shape_refusal(acceptance)
    return [f"ACCSHAPE1: {refusal}"] if refusal else []

#!/usr/bin/env python3
"""bead_shell_syntax.py -- SUBMISSIONGATE1 (ompkit-2e494).

A bead can reach a verifier with acceptance boxes whose commands cannot run, and
the verifier pays for it. verify replays each box through `sh -c`, so a command
`sh -n` cannot parse can never execute; an angle-bracket placeholder such as
`<export of 3134e295cd>` dies at `&&` before the command starts. This sibling
module owns the shell-syntax half and its selftest cases; bead_lint.py imports
it and keeps its own line count flat beside the release gate.

The placeholder half lives in bead_lint.py's PLACEHOLDER_RE.
"""
from __future__ import annotations

import os
import re
import shlex

import ac_phase
import kitlib_run

SHELL_CHECK = "r-shell-syntax"
_SHELL_SYNTAX_TIMEOUT_S = 5
_BOX_BACKTICK_COMMAND = re.compile(r"`([^`]+)`")
_BOX_LEADING_TAGS = re.compile(r"\s*(?:\[[^\[\]]*\]\s*)*")
_BOX_TAG_TOKEN = re.compile(r"\[([^\[\]]*)\]")


def _box_letter_body(text: str) -> tuple[str | None, str]:
    """Leading bracketed tag run -> (box letter, body), matching verify's parseBoxes."""
    match = _BOX_LEADING_TAGS.match(text)
    head = match.group(0) if match is not None else ""
    tags = _BOX_TAG_TOKEN.findall(head)
    rest = text[len(head):].lstrip()
    if tags and re.fullmatch(r"[A-Za-z]", tags[0].strip()) and len(tags) <= 2:
        return tags[0].strip(), rest
    return None, rest


def _nested_shell_commands(command: str) -> list[str]:
    """Inner command strings of `sh -c '<inner>'` (bash/dash/zsh alike), bounded to simple forms."""
    try:
        tokens = shlex.split(command, posix=True)
    except ValueError:
        return []
    if len(tokens) < 3 or os.path.basename(tokens[0]) not in ("sh", "bash", "dash", "zsh"):
        return []
    flag = tokens[1]
    if not flag.startswith("-") or flag.startswith("--") or "c" not in flag[1:]:
        return []
    return [tokens[2]]


def _shell_parse_error(command: str) -> str | None:
    """The shell's own syntax error for `command` from `sh -n`, or None when it parses."""
    try:
        result = kitlib_run.run(
            ["sh", "-n"], deadline_s=_SHELL_SYNTAX_TIMEOUT_S,
            stdin=command.encode("utf-8"), max_output_bytes=64 << 10)
    except OSError as exc:
        return f"sh -n did not start: {exc}"
    if result.timed_out:
        return f"sh -n timed out after {_SHELL_SYNTAX_TIMEOUT_S}s"
    if result.rc != 0:
        lines = [line for line in result.stderr.decode("utf-8", "replace").splitlines() if line.strip()]
        return lines[0].strip() if lines else f"sh -n rc={result.rc}"
    for inner in _nested_shell_commands(command):
        error = _shell_parse_error(inner)
        if error is not None:
            return error
    return None


def shell_syntax_failures(bead: dict) -> list[str]:
    """Acceptance boxes whose first backticked command cannot be parsed by `sh -n`.

    Each failure names the bead, the box number and letter, the command and the
    shell's own error. Boxes without a backticked command and judgement `[v]`
    boxes are skipped.
    """
    acceptance = str(bead.get("acceptance_criteria") or "")
    bead_id = str(bead.get("id") or "<new>")
    failures: list[str] = []
    box_no = 0
    for item in ac_phase.checklist_lines(acceptance):
        if item is None:
            continue
        box_no += 1
        letter, body = _box_letter_body(item.text)
        if letter is not None and letter.lower() == "v":
            continue
        match = _BOX_BACKTICK_COMMAND.search(body)
        if match is None:
            continue
        command = match.group(1)
        error = _shell_parse_error(command)
        if error is None:
            continue
        label = f"box {box_no} [{letter}]" if letter else f"box {box_no}"
        failures.append(
            f"{SHELL_CHECK}: {bead_id} {label} command {command[:160]!r} "
            f"cannot run: {error[:240]}"
        )
    return failures


def extend_selftest_beads(beads: list[dict], expected: dict[str, list[str]], clean_bead, clean_acc: str) -> None:
    """Add the angle-placeholder planted and control fixtures to the selftest bead set."""
    beads.append(clean_bead(
        "st-v-h-angle",
        acc=clean_acc + "- [ ] [b] [build] planted: export path is set "
        "`cd <export of 3134e295cd> && bun test ./x.test.ts` -> rc 0\n",
    ))
    beads.append(clean_bead(
        "st-clean-h-angle",
        acc=clean_acc + "- [ ] [b] [build] control: export path is set "
        "`cd ./export-3134e295cd && bun test ./x.test.ts` -> rc 0\n",
    ))
    beads.append(clean_bead(
        "st-clean-h-angle-text",
        acc=clean_acc + "- [ ] [b] [build] control: generics Promise<RunResult>, "
        "Map<string, boolean | null>, Vec<String>, sort <in >out, see <https://example.com> "
        "are not placeholders; planted negative: bad input refused.\n",
    ))
    expected["h-placeholders"] = ["st-v-h", "st-v-h-angle"]
    expected[SHELL_CHECK] = ["st-v-h-angle"]


def run_selftest(loaded: list[dict], got: dict[str, list[str]], clean_bead, clean_acc: str, lint_bead_failures) -> tuple[dict, list[str]]:
    """Planted and control checks for the nested-shell and angle-placeholder cases."""
    fails: list[str] = []
    shell_planted = clean_bead(
        "st-shell-planted",
        acc=clean_acc + "- [ ] [c] [build] planted: nested shell command "
        "`sh -c 'cd <foo> && true'` -> rc 0\n",
    )
    shell_control = clean_bead(
        "st-shell-control",
        acc=clean_acc + "- [ ] [c] [build] control: nested shell command "
        "`sh -c 'cd ./export && true'` -> rc 0\n",
    )
    shell_plant_failures = shell_syntax_failures(shell_planted)
    shell_control_failures = shell_syntax_failures(shell_control)
    shell_plant_gate = [line for line in lint_bead_failures(shell_planted, {"st-shell-planted"})
                        if line.startswith(SHELL_CHECK + ":")]
    if not (shell_plant_gate and "syntax error" in shell_plant_gate[0].lower()
            and "[c]" in shell_plant_gate[0] and "st-shell-planted" in shell_plant_gate[0]):
        fails.append(f"{SHELL_CHECK}: planted nested shell not refused with shell error and box letter: {shell_plant_gate}")
    if shell_control_failures:
        fails.append(f"{SHELL_CHECK}: control nested shell refused: {shell_control_failures}")
    angle_control = next((b for b in loaded if b["id"] == "st-clean-h-angle"), None)
    angle_control_gate = lint_bead_failures(angle_control, {b["id"] for b in loaded}) if angle_control else ["missing st-clean-h-angle"]
    if angle_control_gate:
        fails.append(f"placeholder angle control flagged: {angle_control_gate}")
    angle_text = next((b for b in loaded if b["id"] == "st-clean-h-angle-text"), None)
    angle_text_gate = lint_bead_failures(angle_text, {b["id"] for b in loaded}) if angle_text else ["missing st-clean-h-angle-text"]
    if angle_text_gate or "st-clean-h-angle-text" in got["h-placeholders"]:
        fails.append(f"placeholder angle-text control flagged: {angle_text_gate} got={got['h-placeholders']}")
    log = {
        "angle_placeholder": {
            "planted": "st-v-h-angle",
            "refused_names_bead": "st-v-h-angle" in got["h-placeholders"],
            "control": "st-clean-h-angle",
            "control_passes": "st-clean-h-angle" not in got["h-placeholders"],
            "angle_text_control": "st-clean-h-angle-text",
            "angle_text_control_passes": angle_text is not None and not angle_text_gate
                and "st-clean-h-angle-text" not in got["h-placeholders"],
        },
        "shell_syntax": {
            "planted_command": "sh -c 'cd <foo> && true'",
            "planted_failures": shell_plant_failures,
            "planted_gate_failures": shell_plant_gate,
            "control": "st-shell-control",
            "control_failures": shell_control_failures,
        },
    }
    return log, fails

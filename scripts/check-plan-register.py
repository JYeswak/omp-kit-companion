#!/usr/bin/env python3
"""PLANREG1: every plan unknown carries a stable id and exactly one disposition.

Reads docs/rust-port/REQUIREMENTS.md (the register) and, with --rounds,
docs/rust-port/ROUND-LOG.md (the review history). With --root DIR both are read
under DIR instead of the repository root.

Exit 0: clean. Exit 1: a finding is printed as PATH:LINE: ID message, naming the
offending row (a TBD cell or an unresolved bead/gate id refuses the same way).
Every run ends with one machine-readable summary line, `plan-register: N fail
(M rows checked)`, so a clean run prints `0 fail` and a refused run prints a
non-zero count.
Exit 2: usage error.
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

DISPOSITIONS = (
    "BLOCKS_PLAN",
    "BLOCKS_BUILD",
    "ASSUME_REVERSIBLY",
    "DEFER_TO_BEAD",
    "HUMAN_DECISION",
    "OUT_OF_SCOPE",
)
DISP_RE = re.compile(
    r"\b(BLOCKS_PLAN|BLOCKS_BUILD|ASSUME_REVERSIBLY|DEFER_TO_BEAD|HUMAN_DECISION|OUT_OF_SCOPE)\b"
)
TBD_RE = re.compile(r"(?i)\btbd\b|\bto be decided\b|\?\?\?")
BEAD_RE = re.compile(r"ompkit-[A-Za-z0-9][A-Za-z0-9.\-]*")
GATE_RE = re.compile(r"\b(joshua-[a-z][a-z0-9\-]*|RUSTGATE1)\b")
SHORT_CELL = {"-", "", "n/a", "none", "later"}
ROUND_VERDICTS = {"AUTHORING", "CHANGES_REQUIRED", "ACCEPT_WITH_NOTES", "CONVERGED"}
MAX_READ_BYTES = 1_000_000
DEFAULT_ROOT = Path(__file__).resolve().parents[1]


def _words(text: str) -> int:
    return len(text.split())


def summary_line(fail_count: int, checked: int) -> str:
    """One final line the acceptance boxes can read mechanically."""
    noun = "row" if checked == 1 else "rows"
    return f"plan-register: {fail_count} fail ({checked} {noun} checked)"


def _read_text(path: Path):
    """Read at most MAX_READ_BYTES of UTF-8 text. Returns (text, error)."""
    try:
        with path.open("rb") as handle:
            data = handle.read(MAX_READ_BYTES + 1)
    except OSError as exc:
        return None, f"cannot read {path}: {exc}"
    if len(data) > MAX_READ_BYTES:
        return None, f"cannot read {path}: exceeds {MAX_READ_BYTES} bytes"
    try:
        return data.decode("utf-8"), None
    except UnicodeDecodeError as exc:
        return None, f"cannot read {path}: not UTF-8 ({exc})"


def _table_rows(path: Path):
    """Return (text, rows, error); rows are (line_number, cells) for pipe-table body rows."""
    text, error = _read_text(path)
    if text is None:
        return None, None, error
    rows = []
    for lineno, line in enumerate(text.splitlines(), start=1):
        stripped = line.strip()
        if not stripped.startswith("|"):
            continue
        cells = [cell.strip() for cell in stripped.strip("|").split("|")]
        if any(re.fullmatch(r":?-{2,}:?", cell or "-") for cell in cells):
            continue
        if cells and cells[0].upper() in {"ID", "ROUND"}:
            continue
        rows.append((lineno, cells))
    return text, rows, None


def _section(text: str, heading: str) -> str:
    if heading not in text:
        return ""
    tail = text.split(heading, 1)[1]
    return re.split(r"^## ", tail, maxsplit=1, flags=re.M)[0]


def check_register(root: Path, resolve: bool):
    """Check REQUIREMENTS.md. Returns (findings, checked_rows)."""
    req = root / "docs" / "rust-port" / "REQUIREMENTS.md"
    text, rows, error = _table_rows(req)
    if text is None or rows is None:
        return [f"{req}:0: REQ-01 register unreadable under root {root} ({error})"], 0
    known_beads = set(BEAD_RE.findall(_section(text, "## Known beads")))
    known_gates = set(GATE_RE.findall(_section(text, "## Known gates")))
    findings: list[str] = []
    seen: dict[str, int] = {}
    counts = {"REQ-": 0, "UNK-": 0, "DEC-": 0}
    for lineno, cells in rows:
        if len(cells) < 5:
            findings.append(f"{req}:{lineno}: ROW malformed register row: {len(cells)} cells, need 5")
            continue
        rid, question, disposition, resolver, close = cells[:5]
        if not re.fullmatch(r"(REQ|UNK|DEC)-\d+", rid):
            continue  # not a register row (e.g. prose table); ignore
        prefix = rid.split("-")[0] + "-"
        counts[prefix] = counts.get(prefix, 0) + 1
        if rid in seen:
            findings.append(f"{req}:{lineno}: {rid} duplicate id (first at line {seen[rid]})")
            continue
        seen[rid] = lineno
        tokens = DISP_RE.findall(disposition)
        if len(tokens) != 1:
            findings.append(
                f"{req}:{lineno}: {rid} needs exactly one disposition, found {len(tokens)}"
            )
            continue
        disp = tokens[0]
        for cell in (question, disposition, resolver, close):
            if TBD_RE.search(cell):
                findings.append(
                    f"{req}:{lineno}: {rid} undecided cell (TBD-shaped text refuses the row)"
                )
                break
        if disp == "DEFER_TO_BEAD":
            bead = BEAD_RE.search(resolver)
            if not bead:
                findings.append(
                    f"{req}:{lineno}: {rid} DEFER_TO_BEAD names no bead id (unresolved)"
                )
            elif resolve and bead.group(0) not in known_beads:
                findings.append(
                    f"{req}:{lineno}: {rid} defers to unknown bead {bead.group(0)} (unresolved)"
                )
        elif disp == "HUMAN_DECISION":
            gate = GATE_RE.search(resolver)
            if not gate and resolver.strip().lower() in SHORT_CELL:
                findings.append(
                    f"{req}:{lineno}: {rid} HUMAN_DECISION names no gate (unresolved)"
                )
            elif resolve and gate and gate.group(0) not in known_gates:
                findings.append(
                    f"{req}:{lineno}: {rid} decides at unknown gate {gate.group(0)} (unresolved)"
                )
            elif resolve and not gate:
                findings.append(
                    f"{req}:{lineno}: {rid} HUMAN_DECISION names no known gate (unresolved)"
                )
        elif disp == "ASSUME_REVERSIBLY":
            if close.strip().lower() in SHORT_CELL or _words(close) < 5:
                findings.append(
                    f"{req}:{lineno}: {rid} ASSUME_REVERSIBLY carries no falsifier"
                )
            elif resolve and "falsif" not in close.lower():
                findings.append(
                    f"{req}:{lineno}: {rid} assumption records no falsifier"
                )
        elif disp == "OUT_OF_SCOPE":
            if close.strip().lower() in SHORT_CELL or _words(close) < 5:
                findings.append(
                    f"{req}:{lineno}: {rid} OUT_OF_SCOPE carries no rationale"
                )
        else:  # BLOCKS_PLAN / BLOCKS_BUILD
            if close.strip().lower() in SHORT_CELL:
                findings.append(
                    f"{req}:{lineno}: {rid} blocking row names no close condition"
                )
    if counts.get("REQ-", 0) < 20:
        findings.append(
            f"{req}:0: REQ-01 register holds {counts.get('REQ-', 0)} REQ rows, need at least 20"
        )
    if counts.get("UNK-", 0) < 3:
        findings.append(
            f"{req}:0: UNK-01 register holds {counts.get('UNK-', 0)} UNK rows, need at least 3"
        )
    if counts.get("DEC-", 0) < 1:
        findings.append(
            f"{req}:0: DEC-01 register holds no DEC row for the review-evidence gate"
        )
    return findings, len(seen)


def check_rounds(root: Path):
    """Check ROUND-LOG.md. Returns (findings, round_count)."""
    log = root / "docs" / "rust-port" / "ROUND-LOG.md"
    _, rows, error = _table_rows(log)
    if rows is None:
        return [f"{log}:0: R1 round log unreadable under root {root} ({error})"], 0
    findings: list[str] = []
    seen: dict[str, int] = {}
    count = 0
    for lineno, cells in rows:
        if len(cells) < 4:
            continue  # not a round row; ignore
        rid = cells[0]
        if not re.fullmatch(r"R\d+", rid):
            continue
        count += 1
        if rid in seen:
            findings.append(
                f"{log}:{lineno}: {rid} duplicate round id (first at line {seen[rid]})"
            )
            continue
        seen[rid] = lineno
        model, verdict = cells[1], cells[2]
        if not model or model.strip().lower() in SHORT_CELL or TBD_RE.search(model):
            findings.append(f"{log}:{lineno}: {rid} names no review model")
        if verdict.strip() not in ROUND_VERDICTS:
            findings.append(
                f"{log}:{lineno}: {rid} verdict {verdict.strip()!r} is not a recorded verdict"
            )
        if not cells[3] or cells[3].strip().lower() in SHORT_CELL or TBD_RE.search(cells[3]):
            findings.append(f"{log}:{lineno}: {rid} records no disposition")
    expected = {f"R{i}" for i in range(1, 8)}
    missing = sorted(expected - set(seen), key=lambda value: int(value[1:]))
    if missing:
        findings.append(
            f"{log}:0: R1 round log is missing rounds {', '.join(missing)} (the seven authoring passes)"
        )
    return findings, count


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="PLANREG1 register and round-log checker")
    parser.add_argument("--resolve", action="store_true", help="prove each disposition resolves")
    parser.add_argument("--rounds", action="store_true", help="check the round log")
    parser.add_argument("--root", default=None, help="repo root holding docs/rust-port")
    args = parser.parse_args(argv)
    root = Path(args.root).resolve() if args.root else DEFAULT_ROOT
    if not root.is_dir():
        print(f"{root}:0: REQ-01 root {root} is not a directory (refused)")
        print(summary_line(1, 0))
        return 1
    findings: list[str] = []
    checked = 0
    if args.rounds and not args.resolve:
        round_findings, checked = check_rounds(root)
        findings.extend(round_findings)
    else:
        reg_findings, reg_checked = check_register(root, resolve=args.resolve)
        findings.extend(reg_findings)
        checked += reg_checked
        if args.rounds:
            round_findings, round_checked = check_rounds(root)
            findings.extend(round_findings)
            checked += round_checked
    for finding in findings:
        print(finding)
    print(summary_line(len(findings), checked))
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

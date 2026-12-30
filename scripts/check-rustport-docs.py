#!/usr/bin/env python3
"""RUSTDOCS1: rust-port docs state the current conveyor truth.

Checks docs/rust-port/*.md for claims that cancellation is unlanded or still
cites the old cancel-76zaf checkout, requires the current seven-command
grammar (run|serve|digest|resume|stats|andon|cancel), and recomputes the
quoted src/bead-pipeline.ts line count and tracked tests/pipeline file count
from the tree instead of trusting the numbers in prose.

Exit 0: clean. Exit 1: one or more findings (each printed as PATH:LINE: msg).
Exit 2: usage error. Every run ends with `rustport-docs: N fail (M checks)`.
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import kitlib_run  # noqa: E402

DEFAULT_ROOT = Path(__file__).resolve().parents[1]
DOCS_DIR = Path("docs/rust-port")
GRAMMAR = "run|serve|digest|resume|stats|andon|cancel"
UNLANDED_RE = re.compile(r"(?i)\bunlanded\b")
STALE_CANCEL_RE = re.compile(r"cancel-76zaf")
LINE_RE = re.compile(r"src/bead-pipeline\.ts[^\n]{0,40}?(\d+)\s+lines")
TRACKED_RE = re.compile(r"tests/pipeline[^\n]{0,40}?(\d+)\s+(?:tracked\s+)?files?")
MAX_READ_BYTES = 1_000_000


def _read(path: Path):
    try:
        data = path.read_bytes()
    except OSError as exc:
        return None, f"cannot read {path}: {exc}"
    if len(data) > MAX_READ_BYTES:
        return None, f"cannot read {path}: exceeds {MAX_READ_BYTES} bytes"
    try:
        return data.decode("utf-8"), None
    except UnicodeDecodeError as exc:
        return None, f"cannot read {path}: not UTF-8 ({exc})"


def _driver_lines(root: Path):
    path = root / "src" / "bead-pipeline.ts"
    try:
        return len(path.read_text(encoding="utf-8").splitlines()), None
    except OSError as exc:
        return None, f"cannot recompute driver line count from {path}: {exc}"


def _tracked_pipeline_files(root: Path):
    try:
        result = kitlib_run.run(
            ["git", "-C", str(root), "ls-files", "tests/pipeline"], deadline_s=10
        )
    except (OSError, ValueError) as exc:
        return None, f"cannot recompute tracked tests/pipeline count at {root}: {exc}"
    if result.rc != 0 or result.timed_out:
        return None, f"cannot recompute tracked tests/pipeline count at {root}: rc={result.rc}"
    out = result.stdout.decode("utf-8", errors="replace")
    return len([line for line in out.splitlines() if line.strip()]), None


def check(root: Path, counts_only: bool):
    docs = root / DOCS_DIR
    findings = []
    checks = 0
    if not docs.is_dir():
        return [f"{docs}: missing rust-port docs directory"], checks + 1
    files = sorted(docs.glob("*.md"))
    if not files:
        return [f"{docs}: no markdown docs found"], checks + 1
    texts = []
    for path in files:
        text, error = _read(path)
        if error:
            findings.append(f"{path}: {error}")
            continue
        if text is None:
            continue
        texts.append(text)
        if counts_only:
            continue
        for lineno, line in enumerate(text.splitlines(), start=1):
            checks += 1
            if UNLANDED_RE.search(line):
                findings.append(f"{path}:{lineno}: docs still claim behavior is unlanded")
            if STALE_CANCEL_RE.search(line):
                findings.append(f"{path}:{lineno}: stale cancel-76zaf checkout citation")
    joined = "\n".join(texts)
    if not counts_only:
        checks += 1
        if GRAMMAR not in joined:
            findings.append(f"{docs}: missing current grammar {GRAMMAR}")
    actual_lines, line_error = _driver_lines(root)
    actual_files, file_error = _tracked_pipeline_files(root)
    checks += 2
    if line_error:
        findings.append(line_error)
    if file_error:
        findings.append(file_error)
    quoted_lines = []
    quoted_files = []
    for path in files:
        text, error = _read(path)
        if error or text is None:
            continue
        for lineno, line in enumerate(text.splitlines(), start=1):
            for match in LINE_RE.finditer(line):
                quoted_lines.append((path, lineno, int(match.group(1))))
            for match in TRACKED_RE.finditer(line):
                quoted_files.append((path, lineno, int(match.group(1))))
    checks += 1
    if not quoted_lines:
        findings.append(f"{docs}: no quoted src/bead-pipeline.ts line count found")
    for path, lineno, value in quoted_lines:
        if actual_lines is not None and value != actual_lines:
            findings.append(f"{path}:{lineno}: quoted driver lines {value} != actual {actual_lines}")
    checks += 1
    if not quoted_files:
        findings.append(f"{docs}: no quoted tests/pipeline tracked-file count found")
    for path, lineno, value in quoted_files:
        if actual_files is not None and value != actual_files:
            findings.append(f"{path}:{lineno}: quoted tests/pipeline files {value} != actual {actual_files}")
    return findings, checks


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", default=None, help="directory containing docs/rust-port")
    parser.add_argument("--counts", action="store_true", help="check counts only")
    args = parser.parse_args()
    if args.root:
        root = Path(args.root)
        if not root.is_absolute():
            root = Path.cwd() / root
        root = root.resolve()
    else:
        root = DEFAULT_ROOT
    findings, checks = check(root, args.counts)
    for finding in findings:
        print(finding)
    print(f"rustport-docs: {len(findings)} fail ({checks} checks)")
    return 0 if not findings else 1


if __name__ == "__main__":
    sys.exit(main())

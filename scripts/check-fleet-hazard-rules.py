#!/usr/bin/env python3
"""HAZARDRULE1: validate the companion pin for the external DCG fleet-hazard rules.

Reads policy/fleet-hazard-rules.tsv, expands its source YAML and checks that the
manifest names every active zeststream.fleet_hazards rule id with the owning
source, owner, version and source digest. A removed manifest row, a new rule in
the source, a changed source digest or an unreadable source exits non-zero.
"""
from __future__ import annotations

import argparse
import hashlib
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_MANIFEST = ROOT / "policy" / "fleet-hazard-rules.tsv"
META_KEYS = {"pack", "version", "source", "owner", "source_sha256"}
REQUIRED_COLUMNS = ("id", "source", "owner", "status")
RULE_NAME_RE = re.compile(r"^  - name:\s*(['\"]?)([^'\"#\s]+)\1\s*(?:#.*)?$")
MAX_BYTES = 1_000_000


def _read(path: Path) -> tuple[str | None, str | None]:
    try:
        data = path.read_bytes()
    except OSError as exc:
        return None, f"cannot read {path}: {exc}"
    if len(data) > MAX_BYTES:
        return None, f"cannot read {path}: exceeds {MAX_BYTES} bytes"
    try:
        return data.decode("utf-8"), None
    except UnicodeDecodeError as exc:
        return None, f"cannot read {path}: not UTF-8 ({exc})"


def parse_manifest(path: Path) -> tuple[dict[str, str] | None, list[dict[str, str]] | None, list[str]]:
    text, error = _read(path)
    if text is None:
        return None, None, [error or "manifest unreadable"]
    meta: dict[str, str] = {}
    header: list[str] | None = None
    rows: list[dict[str, str]] = []
    findings: list[str] = []
    for lineno, line in enumerate(text.splitlines(), 1):
        if not line.strip():
            continue
        if line.startswith("#"):
            body = line[1:].strip()
            if ":" in body:
                key, value = body.split(":", 1)
                if key.strip() in META_KEYS:
                    meta[key.strip()] = value.strip()
            continue
        cells = line.split("\t")
        if header is None:
            header = cells
            if tuple(header) != REQUIRED_COLUMNS:
                findings.append(
                    f"manifest header must be {'/'.join(REQUIRED_COLUMNS)}, got {'/'.join(header)}"
                )
                return meta, rows, findings
            continue
        if len(cells) != len(header):
            findings.append(f"manifest line {lineno}: expected {len(header)} columns, got {len(cells)}")
            continue
        row = dict(zip(header, cells))
        if not all(row.get(column, "").strip() for column in REQUIRED_COLUMNS):
            findings.append(f"manifest line {lineno}: empty manifest cell")
            continue
        rows.append({column: row[column].strip() for column in REQUIRED_COLUMNS})
    if header is None:
        findings.append("manifest has no header row")
    for key in sorted(META_KEYS):
        if not meta.get(key):
            findings.append(f"manifest metadata missing {key}")
    return meta, rows, findings


def parse_source(path: Path) -> tuple[str | None, str | None, list[str], str | None, list[str]]:
    text, error = _read(path)
    if text is None:
        return None, None, [], None, [error or "source unreadable"]
    pack_id: str | None = None
    version: str | None = None
    rules: list[str] = []
    findings: list[str] = []
    in_patterns = False
    for line in text.splitlines():
        if in_patterns:
            if line and not line[0].isspace() and not line.startswith("#"):
                in_patterns = False
            else:
                match = RULE_NAME_RE.match(line)
                if match:
                    rules.append(match.group(2))
                continue
        if line.startswith("id:"):
            pack_id = line.split(":", 1)[1].strip().strip("'\"")
        elif line.startswith("version:"):
            version = line.split(":", 1)[1].strip().strip("'\"")
        elif line.startswith("destructive_patterns:"):
            in_patterns = True
    if pack_id is None:
        findings.append("source has no top-level id")
    if version is None:
        findings.append("source has no top-level version")
    if not rules:
        findings.append("source has no destructive_patterns rule names")
    seen: set[str] = set()
    duplicates = sorted({rule for rule in rules if rule in seen or seen.add(rule)})
    if duplicates:
        findings.append(f"source has duplicate rule names: {', '.join(duplicates)}")
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
    return pack_id, version, rules, digest, findings


def resolve_source(meta_source: str, override: str | None, manifest: Path) -> Path:
    if override:
        return Path(override).expanduser()
    env = os.environ.get("OMP_KIT_FLEET_HAZARD_SOURCE", "").strip()
    if env:
        return Path(env).expanduser()
    candidate = Path(meta_source).expanduser()
    if not candidate.is_absolute():
        candidate = manifest.resolve().parent / candidate
    return candidate


def check(manifest_path: Path, source_override: str | None) -> tuple[int, list[str], str]:
    meta, rows, findings = parse_manifest(manifest_path)
    if meta is None or rows is None:
        return 2, findings, "fleet-hazard-rules: manifest unreadable"
    if findings:
        return 1, findings, f"fleet-hazard-rules: {len(findings)} fail"
    source = resolve_source(meta["source"], source_override, manifest_path)
    pack_id, version, source_rules, actual_digest, source_findings = parse_source(source)
    if pack_id is None or source_rules is None or actual_digest is None:
        findings.extend(source_findings)
        if not source_findings:
            findings.append(f"source unreadable: {source}")
        return 2, findings, f"fleet-hazard-rules: {len(findings)} fail"
    findings.extend(source_findings)
    if pack_id != meta["pack"]:
        findings.append(f"source pack id {pack_id!r} != manifest pack {meta['pack']!r}")
    if version != meta["version"]:
        findings.append(f"source version {version!r} != manifest version {meta['version']!r}")
    expected_digest = meta.get("source_sha256", "").lower()
    if expected_digest != actual_digest:
        findings.append(
            f"source digest mismatch for {source}: manifest {expected_digest or '-'} != actual {actual_digest}"
        )
    expected_ids = {f"{pack_id}:{name}" for name in (source_rules or [])}
    manifest_ids: list[str] = []
    for row in rows:
        manifest_ids.append(row["id"])
        if row["source"] != meta["source"]:
            findings.append(f"{row['id']}: manifest row source {row['source']!r} != {meta['source']!r}")
        if row["owner"] != meta["owner"]:
            findings.append(f"{row['id']}: manifest row owner {row['owner']!r} != {meta['owner']!r}")
        if row["status"] != "active":
            findings.append(f"{row['id']}: manifest row status {row['status']!r} is not active")
    counts: dict[str, int] = {}
    for rule_id in manifest_ids:
        counts[rule_id] = counts.get(rule_id, 0) + 1
    for rule_id in sorted(rule_id for rule_id, count in counts.items() if count > 1):
        findings.append(f"DUPLICATE manifest row: {rule_id}")
    manifest_set = set(manifest_ids)
    for rule_id in sorted(expected_ids - manifest_set):
        findings.append(f"MISSING manifest row for active hazard id: {rule_id}")
    for rule_id in sorted(manifest_set - expected_ids):
        findings.append(f"EXTRA manifest row not in source: {rule_id}")
    checked = len(expected_ids)
    if findings:
        return 1, findings, f"fleet-hazard-rules: {len(findings)} fail ({checked} active ids checked)"
    return 0, [], f"fleet-hazard-rules: 0 fail ({checked} active ids checked against {source})"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", default=str(DEFAULT_MANIFEST), help="companion provenance TSV")
    parser.add_argument("--source", default=None, help="override source YAML path (defaults to manifest source)")
    args = parser.parse_args(argv)
    rc, findings, summary = check(Path(args.manifest), args.source)
    for finding in findings:
        print(f"fleet-hazard-rules: {finding}", file=sys.stderr)
    print(summary)
    return rc


if __name__ == "__main__":
    raise SystemExit(main())

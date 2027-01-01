#!/usr/bin/env python3
"""HAZARDRULE1: validate the companion pin for the external DCG fleet-hazard rules.

Reads policy/fleet-hazard-rules.tsv, which names every active
zeststream.fleet_hazards rule id with its kind, owning source, owner, status and
source digest. The committed manifest is validated on its own (so an exact Git
export with no home-directory pack still passes); when the external source YAML
is present (or passed with --source) it is parsed and compared, and a removed
manifest row, a fake rule id in the source, a changed source digest or an
unreadable source exits non-zero naming the offending id.

Exit 0: manifest valid and, when checked, source agrees.
Exit 1: findings.
Exit 2: manifest unreadable.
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
REQUIRED_COLUMNS = ("id", "kind", "source", "owner", "status")
REQUIRED_META = (
    "pack",
    "version",
    "source",
    "owner",
    "source_sha256",
    "skill_copy",
    "skill_copy_version",
    "skill_copy_sha256",
    "destructive_count",
    "safe_count",
)
KINDS = ("destructive", "safe")
RULE_NAME_RE = re.compile(r"^  - name:\s*(['\"]?)([^'\"#\s]+)\1\s*(?:#.*)?$")
SECTION_RE = re.compile(r"^(safe_patterns|destructive_patterns):\s*(?:#.*)?$")
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
MAX_BYTES = 1_000_000


def _read(path: Path) -> tuple[bytes | None, str | None]:
    try:
        data = path.read_bytes()
    except OSError as exc:
        return None, f"cannot read {path}: {exc}"
    if len(data) > MAX_BYTES:
        return None, f"cannot read {path}: exceeds {MAX_BYTES} bytes"
    return data, None


def _decode(data: bytes, path: Path) -> tuple[str | None, str | None]:
    try:
        return data.decode("utf-8"), None
    except UnicodeDecodeError as exc:
        return None, f"cannot read {path}: not UTF-8 ({exc})"


def parse_manifest(
    path: Path,
) -> tuple[dict[str, str] | None, list[dict[str, str]] | None, list[str]]:
    data, error = _read(path)
    if data is None:
        return None, None, [error or "manifest unreadable"]
    text, decode_error = _decode(data, path)
    if text is None:
        return None, None, [decode_error or "manifest unreadable"]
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
                key = key.strip()
                if key in REQUIRED_META:
                    meta[key] = value.strip()
            continue
        cells = line.split("\t")
        if header is None:
            header = cells
            if tuple(header) != REQUIRED_COLUMNS:
                findings.append(
                    f"manifest header must be {'/'.join(REQUIRED_COLUMNS)}, got {'/'.join(header)}"
                )
                return meta, [], findings
            continue
        if len(cells) != len(header):
            findings.append(
                f"manifest line {lineno}: expected {len(header)} columns, got {len(cells)}"
            )
            continue
        row = dict(zip(header, cells))
        if not all(row.get(column, "").strip() for column in REQUIRED_COLUMNS):
            findings.append(f"manifest line {lineno}: empty manifest cell")
            continue
        rows.append({column: row[column].strip() for column in REQUIRED_COLUMNS})
    if header is None:
        findings.append("manifest has no header row")
    for key in REQUIRED_META:
        if not meta.get(key):
            findings.append(f"manifest metadata missing {key}")
    if len(rows) == 0 and not findings:
        findings.append("manifest has no hazard rows")
    return meta, rows, findings


def parse_source(
    path: Path,
) -> tuple[str | None, str | None, list[tuple[str, str]] | None, str | None, list[str]]:
    data, error = _read(path)
    if data is None:
        return None, None, None, None, [error or "source unreadable"]
    text, decode_error = _decode(data, path)
    if text is None:
        return None, None, None, None, [decode_error or "source unreadable"]
    pack_id: str | None = None
    version: str | None = None
    rules: list[tuple[str, str]] = []
    findings: list[str] = []
    section: str | None = None
    for line in text.splitlines():
        if line.lstrip().startswith("#"):
            continue
        if line and not line[0].isspace():
            match = SECTION_RE.match(line)
            section = match.group(1) if match else None
            if line.startswith("id:") and pack_id is None:
                pack_id = line.split(":", 1)[1].strip().strip("'\"")
            elif line.startswith("version:") and version is None:
                version = line.split(":", 1)[1].strip().strip("'\"")
            continue
        if section is not None:
            match = RULE_NAME_RE.match(line)
            if match:
                kind = "safe" if section == "safe_patterns" else "destructive"
                rules.append((kind, match.group(2)))
    if pack_id is None:
        findings.append("source has no top-level id")
    if version is None:
        findings.append("source has no top-level version")
    if not rules:
        findings.append("source has no safe_patterns or destructive_patterns rule names")
    seen: set[str] = set()
    duplicates: set[str] = set()
    for _kind, name in rules:
        if name in seen:
            duplicates.add(name)
        seen.add(name)
    if duplicates:
        findings.append(
            f"source has duplicate rule names: {', '.join(sorted(duplicates))}"
        )
    digest = hashlib.sha256(data).hexdigest()
    return pack_id, version, rules, digest, findings


def resolve_source(meta_source: str, override: str | None, manifest: Path) -> tuple[Path, bool]:
    """Return (path, explicitly_requested)."""
    if override:
        return Path(override).expanduser(), True
    env = os.environ.get("OMP_KIT_FLEET_HAZARD_SOURCE", "").strip()
    if env:
        return Path(env).expanduser(), True
    candidate = Path(meta_source).expanduser()
    if not candidate.is_absolute():
        candidate = manifest.resolve().parent / candidate
    return candidate, False


def check(
    manifest_path: Path, source_override: str | None
) -> tuple[int, list[str], str]:
    meta, rows, findings = parse_manifest(manifest_path)
    if meta is None or rows is None:
        return 2, findings, "fleet-hazard-rules: manifest unreadable"
    if any(finding.startswith("manifest header must be") for finding in findings):
        return 1, findings, f"fleet-hazard-rules: {len(findings)} fail"
    assert meta is not None
    for key in ("source_sha256", "skill_copy_sha256"):
        value = meta.get(key, "")
        if value and not SHA256_RE.match(value.lower()):
            findings.append(f"manifest metadata {key} is not a sha256 digest")
    pack = meta.get("pack", "")
    manifest_kind: dict[str, str] = {}
    for row in rows:
        rule_id = row["id"]
        if rule_id in manifest_kind:
            findings.append(f"DUPLICATE manifest row: {rule_id}")
        manifest_kind[rule_id] = row["kind"]
        if not rule_id.startswith(f"{pack}:"):
            findings.append(f"{rule_id}: manifest id does not start with {pack}:")
        if row["kind"] not in KINDS:
            findings.append(
                f"{rule_id}: manifest kind {row['kind']!r} is not one of {'/'.join(KINDS)}"
            )
        if row["source"] != meta.get("source", ""):
            findings.append(
                f"{rule_id}: manifest row source {row['source']!r} != {meta.get('source', '')!r}"
            )
        if row["owner"] != meta.get("owner", ""):
            findings.append(
                f"{rule_id}: manifest row owner {row['owner']!r} != {meta.get('owner', '')!r}"
            )
        if row["status"] != "active":
            findings.append(f"{rule_id}: manifest row status {row['status']!r} is not active")
    for kind, meta_key in (("destructive", "destructive_count"), ("safe", "safe_count")):
        declared = meta.get(meta_key, "")
        actual = sum(1 for row in rows if row["kind"] == kind)
        if declared and declared != str(actual):
            findings.append(
                f"manifest declares {meta_key} {declared!r} but has {actual} {kind} row(s)"
            )

    source, explicit = resolve_source(meta.get("source", ""), source_override, manifest_path)
    if not explicit and not source.exists():
        summary = (
            f"fleet-hazard-rules: 0 fail ({len(rows)} active ids checked; "
            f"live source absent at {source}, manifest-only)"
            if not findings
            else f"fleet-hazard-rules: {len(findings)} fail ({len(rows)} active ids checked)"
        )
        return (0 if not findings else 1), findings, summary

    pack_id, version, source_rules, actual_digest, source_findings = parse_source(source)
    if source_rules is None or actual_digest is None:
        findings.extend(source_findings or [f"source unreadable: {source}"])
        return 1, findings, f"fleet-hazard-rules: {len(findings)} fail"
    findings.extend(source_findings)
    if pack_id != meta.get("pack", ""):
        findings.append(
            f"source pack id {pack_id!r} != manifest pack {meta.get('pack', '')!r}"
        )
    if version != meta.get("version", ""):
        findings.append(
            f"source version {version!r} != manifest version {meta.get('version', '')!r}"
        )
    expected_digest = meta.get("source_sha256", "").lower()
    if expected_digest != actual_digest:
        findings.append(
            f"source digest mismatch for {source}: manifest {expected_digest or '-'} != actual {actual_digest}"
        )
    source_kind: dict[str, str] = {}
    for kind, name in source_rules:
        rule_id = f"{pack_id}:{name}"
        source_kind[rule_id] = kind
    expected_ids = set(source_kind)
    manifest_ids = set(manifest_kind)
    for rule_id in sorted(expected_ids - manifest_ids):
        findings.append(f"MISSING manifest row for active hazard id: {rule_id}")
    for rule_id in sorted(manifest_ids - expected_ids):
        findings.append(f"EXTRA manifest row not in source: {rule_id}")
    for rule_id in sorted(expected_ids & manifest_ids):
        if manifest_kind[rule_id] != source_kind[rule_id]:
            findings.append(
                f"KIND mismatch for {rule_id}: manifest {manifest_kind[rule_id]} != source {source_kind[rule_id]}"
            )
    checked = len(expected_ids)
    if findings:
        return 1, findings, f"fleet-hazard-rules: {len(findings)} fail ({checked} active ids checked)"
    return 0, [], f"fleet-hazard-rules: 0 fail ({checked} active ids checked against {source})"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--manifest",
        default=str(DEFAULT_MANIFEST),
        help="path to the fleet hazard rules manifest (default: policy/fleet-hazard-rules.tsv)",
    )
    parser.add_argument(
        "--source",
        default=None,
        help="optional external pack YAML; overrides manifest source and OMP_KIT_FLEET_HAZARD_SOURCE",
    )
    args = parser.parse_args(argv)
    rc, findings, summary = check(Path(args.manifest), args.source)
    for finding in findings:
        print(f"fleet-hazard-rules: {finding}", file=sys.stderr)
    print(summary)
    return rc


if __name__ == "__main__":
    raise SystemExit(main())

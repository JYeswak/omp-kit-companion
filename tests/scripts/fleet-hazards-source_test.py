#!/usr/bin/env python3
"""HAZARDRULE1: prove the fleet-hazard source pin passes on the committed
manifest and refuses a removed manifest row or a fake hazard id added to the
source, naming the offending id, without depending on home-directory paths."""
from __future__ import annotations

import hashlib
import importlib.util
import os
import sys
import unittest
from pathlib import Path
from types import ModuleType

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "check-fleet-hazard-rules.py"
MANIFEST = ROOT / "policy" / "fleet-hazard-rules.tsv"


def _load(name: str, path: Path) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


kitlib_tmp = _load("kitlib_tmp", ROOT / "scripts" / "kitlib_tmp.py")
kitlib_run = _load("kitlib_run", ROOT / "scripts" / "kitlib_run.py")


def _run(argv: list[str], env: dict[str, str] | None = None) -> tuple[int, str]:
    result = kitlib_run.run(
        [sys.executable, str(SCRIPT), *argv],
        deadline_s=30,
        cwd=ROOT,
        env=env if env is not None else os.environ.copy(),
        stdin=b"",
    )
    output = (result.stdout + result.stderr).decode("utf-8", errors="replace")
    if result.timed_out:
        return 124, f"{output}\nkitlib-run: test exceeded 30s"
    if result.rc is None:
        return 125, f"{output}\nkitlib-run: process exit status unavailable"
    return result.rc, output


def _meta() -> dict[str, str]:
    meta: dict[str, str] = {}
    for line in MANIFEST.read_text(encoding="utf-8").splitlines():
        if line.startswith("#") and ":" in line:
            key, value = line[1:].split(":", 1)
            meta.setdefault(key.strip(), value.strip())
    return meta


def _rows() -> list[dict[str, str]]:
    lines = [
        line
        for line in MANIFEST.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.startswith("#")
    ]
    header = lines[0].split("\t")
    return [dict(zip(header, line.split("\t"))) for line in lines[1:]]


def _write_source(
    path: Path, rows: list[dict[str, str]], extra_destructive: list[str] | None = None
) -> None:
    meta = _meta()
    pack = meta["pack"]
    safe = [row["id"].split(":", 1)[1] for row in rows if row["kind"] == "safe"]
    destructive = [row["id"].split(":", 1)[1] for row in rows if row["kind"] == "destructive"]
    lines = [f"id: {pack}", f'version: "{meta["version"]}"']
    if safe:
        lines.append("safe_patterns:")
        lines.extend(f"  - name: {name}" for name in safe)
    else:
        lines.append("safe_patterns: []")
    lines.append("destructive_patterns:")
    lines.extend(f"  - name: {name}" for name in destructive + list(extra_destructive or []))
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _write_manifest_variant(
    path: Path, *, drop_id: str | None, source_digest: str
) -> None:
    kept: list[str] = []
    for line in MANIFEST.read_text(encoding="utf-8").splitlines():
        if drop_id and line.startswith(f"{drop_id}\t"):
            continue
        kept.append(line)
    row_lines = [line for line in kept if line and not line.startswith("#")][1:]
    safe_count = sum(1 for line in row_lines if line.split("\t")[1] == "safe")
    destructive_count = len(row_lines) - safe_count
    updated: list[str] = []
    for line in kept:
        if line.startswith("# source_sha256:"):
            line = f"# source_sha256: {source_digest}"
        elif line.startswith("# destructive_count:"):
            line = f"# destructive_count: {destructive_count}"
        elif line.startswith("# safe_count:"):
            line = f"# safe_count: {safe_count}"
        updated.append(line)
    path.write_text("\n".join(updated) + "\n", encoding="utf-8")


class FleetHazardRuleSourceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._tmp = kitlib_tmp.owned_tmp("fleet-hazards-source-test")
        cls.tmp = Path(cls._tmp.path)

    @classmethod
    def tearDownClass(cls) -> None:
        cls._tmp.cleanup()

    def test_control_exact_export_manifest_only_passes(self) -> None:
        empty_home = self.tmp / "empty-home"
        empty_home.mkdir()
        env = os.environ.copy()
        env["HOME"] = str(empty_home)
        env.pop("OMP_KIT_FLEET_HAZARD_SOURCE", None)
        rc, output = _run([], env=env)
        self.assertEqual(rc, 0, output)
        self.assertIn("0 fail", output)
        self.assertIn("16 active ids", output)
        self.assertIn("manifest-only", output)

    def test_control_real_tree_passes(self) -> None:
        rc, output = _run([])
        self.assertEqual(rc, 0, output)
        self.assertIn("0 fail", output)
        self.assertIn("16 active ids", output)

    def test_planted_fake_hazard_id_in_source_is_refused_naming_it(self) -> None:
        rows = _rows()
        fake = "hazardrule1-planted-fake"
        source = self.tmp / "fake-source.yaml"
        _write_source(source, rows, extra_destructive=[fake])
        manifest = self.tmp / "fake-source-manifest.tsv"
        _write_manifest_variant(
            manifest,
            drop_id=None,
            source_digest=hashlib.sha256(source.read_bytes()).hexdigest(),
        )
        rc, output = _run(["--manifest", str(manifest), "--source", str(source)])
        self.assertNotEqual(rc, 0, output)
        self.assertIn("MISSING manifest row for active hazard id: zeststream.fleet_hazards:" + fake, output)
        self.assertNotIn("digest mismatch", output)

    def test_planted_removed_manifest_row_is_refused_naming_it(self) -> None:
        rows = _rows()
        target = next(row["id"] for row in rows if row["kind"] == "destructive")
        source = self.tmp / "removed-row-source.yaml"
        _write_source(source, rows)
        manifest = self.tmp / "removed-row-manifest.tsv"
        _write_manifest_variant(
            manifest,
            drop_id=target,
            source_digest=hashlib.sha256(source.read_bytes()).hexdigest(),
        )
        rc, output = _run(["--manifest", str(manifest), "--source", str(source)])
        self.assertNotEqual(rc, 0, output)
        self.assertIn(f"MISSING manifest row for active hazard id: {target}", output)
        self.assertNotIn("digest mismatch", output)


if __name__ == "__main__":
    unittest.main()

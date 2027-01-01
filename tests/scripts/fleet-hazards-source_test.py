#!/usr/bin/env python3
"""HAZARDRULE1: prove the fleet-hazard source pin passes on the real manifest
and refuses a removed manifest row or a fake hazard id added to the source."""
from __future__ import annotations

import importlib.util
import os
import shutil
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


checker = _load("check_fleet_hazard_rules", SCRIPT)
kitlib_tmp = _load("kitlib_tmp", ROOT / "scripts" / "kitlib_tmp.py")
kitlib_run = _load("kitlib_run", ROOT / "scripts" / "kitlib_run.py")


def _run(args: list[str]) -> tuple[int, str]:
    result = kitlib_run.run(
        [sys.executable, str(SCRIPT), *args],
        deadline_s=30,
        cwd=ROOT,
        env=os.environ.copy(),
        stdin=b"",
    )
    output = (result.stdout + result.stderr).decode("utf-8", errors="replace")
    if result.timed_out:
        return 124, f"{output}\nkitlib-run: test exceeded 30s"
    if result.rc is None:
        return 125, f"{output}\nkitlib-run: process exit status unavailable"
    return result.rc, output


class FleetHazardRuleSourceTest(unittest.TestCase):
    def test_control_real_manifest_and_source_pass(self) -> None:
        meta, rows, findings = checker.parse_manifest(MANIFEST)
        self.assertEqual(findings, [])
        self.assertIsNotNone(meta)
        self.assertIsNotNone(rows)
        source = checker.resolve_source(meta["source"], None, MANIFEST)
        self.assertTrue(source.is_file(), f"external hazard source missing: {source}")
        rc, output = _run([])
        self.assertEqual(rc, 0, output)
        self.assertIn("0 fail", output)
        active = {row["id"] for row in rows if row["status"] == "active"}
        self.assertIn("zeststream.fleet_hazards:sqlite-open-beads-tracker", active)
        self.assertIn("zeststream.fleet_hazards:python-sqlite-connect-beads-tracker", active)
        self.assertIn("zeststream.fleet_hazards:dcg-self-approval", active)
        self.assertIn("zeststream.fleet_hazards:double-quoted-substitution-in-tracker-or-commit-text", active)

    def test_planted_removed_manifest_row_is_refused_naming_it(self) -> None:
        scratch_root = ROOT / "var" / "agent-tmp"
        scratch_root.mkdir(parents=True, exist_ok=True)
        with kitlib_tmp.owned_tmp("fleet-hazards-removed", root=str(scratch_root)) as scratch:
            work = Path(scratch)
            mutated = work / "fleet-hazard-rules.tsv"
            lines = MANIFEST.read_text(encoding="utf-8").splitlines(keepends=True)
            target = "zeststream.fleet_hazards:sqlite-open-beads-tracker"
            kept = [line for line in lines if not line.startswith(target + "\t")]
            self.assertEqual(len(kept), len(lines) - 1)
            mutated.write_text("".join(kept), encoding="utf-8")
            rc, output = _run(["--manifest", str(mutated)])
            self.assertNotEqual(rc, 0, output)
            self.assertIn(target, output)

    def test_planted_fake_hazard_id_in_source_is_refused_naming_it(self) -> None:
        meta, _rows, findings = checker.parse_manifest(MANIFEST)
        self.assertEqual(findings, [])
        self.assertIsNotNone(meta)
        source = checker.resolve_source(meta["source"], None, MANIFEST)
        self.assertTrue(source.is_file(), f"external hazard source missing: {source}")
        scratch_root = ROOT / "var" / "agent-tmp"
        scratch_root.mkdir(parents=True, exist_ok=True)
        with kitlib_tmp.owned_tmp("fleet-hazards-fake", root=str(scratch_root)) as scratch:
            work = Path(scratch)
            mutated = work / "zeststream-fleet-hazards.yaml"
            shutil.copyfile(source, mutated)
            fake = "hazardrule1-planted-fake"
            with mutated.open("a", encoding="utf-8") as handle:
                handle.write(f"\n  - name: {fake}\n")
            rc, output = _run(["--source", str(mutated)])
            self.assertNotEqual(rc, 0, output)
            self.assertIn(f"zeststream.fleet_hazards:{fake}", output)


if __name__ == "__main__":
    unittest.main()

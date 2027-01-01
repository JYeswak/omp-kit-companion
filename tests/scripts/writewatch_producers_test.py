#!/usr/bin/env python3
"""Conformance tests for the ordered writewatch producer registry (TOOLLOGS1).

The registry is the only place a writer becomes visible: rules are ordered, the first
match wins, and the home catch-all must stay last so it cannot swallow a declared class.
These cases use fixture slots and a fixture registry written into owned scratch.

Cases match the bead's acceptance filters:
  a  registry parses, keeps first-match order, leaves residuals last; an out-of-order
     registry with `home-other` before `tool-logs` is refused;
  b  a 300 MB path under `Library/Application Support/<tool>/logs/` resolves to
     `tool-logs` with a budget verdict, not `home-other`;
  c  the planted registry without `tool-logs` sends the same path to `home-other` and
     loses the budget verdict;
  d  an unmatched path under the home directory still reports UNDECLARED.
"""
from __future__ import annotations

import datetime as dt
import importlib.util
import json
import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


writewatch = _load("writewatch", ROOT / "scripts" / "writewatch.py")
owned_tmp = _load("kitlib_tmp", ROOT / "scripts" / "kitlib_tmp.py").owned_tmp

SIZE_300_MB = 300 * 1024 * 1024
UNDECLARED_BUDGET = 100 * 1024 * 1024


class ProducersTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._scratch = owned_tmp("writewatch-producers")
        cls.owned = Path(os.path.realpath(cls._scratch.__enter__()))
        cls.shipped = json.loads(writewatch.DEFAULT_REGISTRY.read_text("utf-8"))

    @classmethod
    def tearDownClass(cls) -> None:
        cls._scratch.__exit__(None, None, None)

    def setUp(self) -> None:
        self.dir = self.owned / self._testMethodName
        self.dir.mkdir()
        self.slots = self.dir / "bounded-v1"
        self.slots.mkdir(mode=0o700)
        os.chmod(self.slots, 0o700)
        self.legacy = self.dir / "legacy"
        self.legacy.mkdir()
        self.registry = self.dir / "registry.json"

    def _write_registry(self, classes: list | None = None,
                        undeclared_budget_bytes: int | None = UNDECLARED_BUDGET) -> Path:
        doc = dict(self.shipped)
        if classes is not None:
            doc["classes"] = classes
        if undeclared_budget_bytes is not None:
            doc["undeclared_budget_bytes"] = undeclared_budget_bytes
        self.registry.write_text(json.dumps(doc), "utf-8")
        return self.registry

    def _rows(self, size: int, path: str) -> None:
        when = dt.datetime.now(dt.timezone.utc).isoformat()
        target = self.slots / "slot-0.tsv"
        target.write_text(f"{when}\t{size}\tCreated,Updated\t{path}\n", "utf-8")
        os.chmod(target, 0o600)

    def _census(self) -> dict:
        return writewatch.census(self.slots, self.registry, 24.0, 5, self.legacy)

    def _classes(self) -> list:
        return json.loads(json.dumps(self.shipped["classes"]))

    def test_registry_parses_keeps_first_match_and_residuals_last(self) -> None:
        registry = writewatch.load_registry(writewatch.DEFAULT_REGISTRY)
        classes = registry["classes"]
        ids = [entry["id"] for entry in classes]
        self.assertEqual(ids[-1], "home-other")
        self.assertIs(classes[-1].get("declared"), False)
        self.assertLess(ids.index("tool-logs"), ids.index("home-other"))
        self.assertLess(ids.index("tool-state"), ids.index("home-other"))

        by_id = {entry["id"]: entry for entry in classes}
        tool_logs = by_id["tool-logs"]
        self.assertEqual(tool_logs["owner"],
                         "the tool that writes it (per-path owner map; unlisted tool = owning pod)")
        self.assertEqual(tool_logs["budget_bytes"], 2147483648)
        self.assertEqual(tool_logs["volume_budget_bytes"], 1073741824)
        self.assertEqual(tool_logs["rules"],
                         ["${HOME}/Library/Application Support/*/logs/", "${HOME}/Library/Logs/"])
        tool_state = by_id["tool-state"]
        self.assertEqual(tool_state["owner"], "owning tool")
        self.assertEqual(tool_state["budget_bytes"], 268435456)
        for rule in ("${HOME}/.ee/", "${HOME}/.localbench/",
                     "${HOME}/.codex/logs_2.sqlite", "${HOME}/.local/share/"):
            self.assertIn(rule, tool_state["rules"])

        # First-match order: a duplicate-rule fixture must select the earlier class.
        first = {"id": "first", "rules": ["/overlap/"]}
        second = {"id": "second", "rules": ["/overlap/"]}
        self.assertIs(writewatch.classify("/overlap/x", [first, second]), first)

        home = os.path.expanduser("~")
        expected = {
            "/Volumes/ZestWork/lean-toolchains/x": "lean-toolchains",
            "/Volumes/ZestWork/fuzz-corpora/x": "fuzz-corpora",
            "/Volumes/ZestWork/mutation-sandboxes/x": "mutation-sandboxes",
            f"{home}/Library/Caches/x": "package-caches",
            f"{home}/.local/state/omp-kit/x": "kit-state",
            f"{home}/.local/state/writewatch/x": "writewatch-self",
            f"{home}/.config/tern-web/x": "tern-web-logs",
            f"{home}/.config/other/x": "agent-home-state",
            f"{home}/Developer/x": "repo-worktree",
            "/Users/Shared/x": "shared-space",
            "/private/var/folders/ab/T/xcrun_db": "toolchain-temp-db",
            "/private/var/folders/ab/T/process.tmp": "system-temp",
            f"{home}/Library/Application Support/jsm/logs/a.log": "tool-logs",
            f"{home}/Library/Logs/a.log": "tool-logs",
            f"{home}/.ee/ee.db": "tool-state",
            f"{home}/.localbench/x": "tool-state",
            f"{home}/.codex/logs_2.sqlite": "tool-state",
            f"{home}/.local/share/omp-kit/board-trial/local.db": "tool-state",
            f"{home}/unknown.txt": "home-other",
        }
        for path, class_id in expected.items():
            entry = writewatch.classify(path, classes)
            self.assertIsNotNone(entry, f"{path} matched no rule")
            self.assertEqual(entry["id"], class_id, path)

    def test_planted_out_of_order_home_other_before_tool_logs_is_refused(self) -> None:
        classes = self._classes()
        home_other = next(entry for entry in classes if entry["id"] == "home-other")
        classes.remove(home_other)
        index = next(i for i, entry in enumerate(classes) if entry["id"] == "tool-logs")
        classes.insert(index, home_other)
        self._write_registry(classes)
        with self.assertRaisesRegex(ValueError, "REGISTRY_RESIDUAL_NOT_LAST"):
            writewatch.load_registry(self.registry)

    def test_tool_logs_names_the_writer(self) -> None:
        self._write_registry()
        path = (f"{os.path.expanduser('~')}/Library/Application Support/"
                "jsm/logs/2026-12-16.log")
        self._rows(SIZE_300_MB, path)
        result = self._census()
        self.assertEqual(result["state"], "OK")
        self.assertEqual(result["undeclared_bytes"], 0)
        rows = {row["id"]: row for row in result["classes"]}
        self.assertIn("tool-logs", rows)
        self.assertNotIn("home-other", rows)
        row = rows["tool-logs"]
        self.assertEqual(row["bytes"], SIZE_300_MB)
        self.assertEqual(row["budget_bytes"], 2147483648)
        self.assertEqual(row["volume_budget_bytes"], 1073741824)
        self.assertFalse(row["counts_as_undeclared"])

    def test_planted_without_tool_logs(self) -> None:
        classes = [entry for entry in self._classes() if entry["id"] != "tool-logs"]
        self._write_registry(classes)
        path = (f"{os.path.expanduser('~')}/Library/Application Support/"
                "jsm/logs/2026-12-16.log")
        self._rows(SIZE_300_MB, path)
        result = self._census()
        self.assertEqual(result["state"], "UNDECLARED")
        self.assertEqual(result["undeclared_bytes"], SIZE_300_MB)
        self.assertEqual(result["over_budget"], [])
        rows = {row["id"]: row for row in result["classes"]}
        self.assertNotIn("tool-logs", rows)
        self.assertIn("home-other", rows)
        self.assertTrue(rows["home-other"]["counts_as_undeclared"])

    def test_planted_unmatched_stays_undeclared(self) -> None:
        self._write_registry()
        path = f"{os.path.expanduser('~')}/unmatched-store/data.bin"
        self._rows(SIZE_300_MB, path)
        result = self._census()
        self.assertEqual(result["state"], "UNDECLARED")
        self.assertEqual(result["undeclared_bytes"], SIZE_300_MB)
        self.assertEqual(result["top"][0]["path"], path)
        rows = {row["id"]: row for row in result["classes"]}
        self.assertIn("home-other", rows)
        self.assertTrue(rows["home-other"]["counts_as_undeclared"])

    def test_tool_state_names_local_share_store(self) -> None:
        self._write_registry()
        path = (f"{os.path.expanduser('~')}/.local/share/"
                "omp-kit/board-trial/local.db")
        self._rows(SIZE_300_MB, path)
        result = self._census()
        self.assertEqual(result["undeclared_bytes"], 0)
        self.assertEqual(result["state"], "OVER_BUDGET")
        self.assertIn("tool-state", result["over_budget"])
        rows = {row["id"]: row for row in result["classes"]}
        self.assertIn("tool-state", rows)
        self.assertNotIn("home-other", rows)
        self.assertEqual(rows["tool-state"]["bytes"], SIZE_300_MB)
        self.assertEqual(rows["tool-state"]["budget_bytes"], 268435456)

    def test_planted_without_local_share_rule(self) -> None:
        classes = self._classes()
        tool_state = next(entry for entry in classes if entry["id"] == "tool-state")
        tool_state["rules"] = [rule for rule in tool_state["rules"]
                               if rule != "${HOME}/.local/share/"]
        self._write_registry(classes)
        path = (f"{os.path.expanduser('~')}/.local/share/"
                "omp-kit/board-trial/local.db")
        self._rows(SIZE_300_MB, path)
        result = self._census()
        self.assertEqual(result["state"], "UNDECLARED")
        self.assertEqual(result["undeclared_bytes"], SIZE_300_MB)
        self.assertEqual(result["over_budget"], [])
        rows = {row["id"]: row for row in result["classes"]}
        self.assertNotIn("tool-state", rows)
        self.assertIn("home-other", rows)
        self.assertTrue(rows["home-other"]["counts_as_undeclared"])


if __name__ == "__main__":
    unittest.main(verbosity=2)

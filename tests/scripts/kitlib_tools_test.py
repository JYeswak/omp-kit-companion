#!/usr/bin/env python3
"""Conformance tests for scripts/kitlib_tools.py against the same fixture as the TS catalog."""
from __future__ import annotations

from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import kitlib_tmp  # noqa: E402
import kitlib_tools  # noqa: E402


class ToolCatalogTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = kitlib_tmp.owned_tmp("tool-catalog-py")
        self.work = Path(self._tmp.__enter__())
        self.bin = self.work / "bin"
        self.bin.mkdir()
        for name, body in (("available-tool", "#!/bin/sh\necho v1\n"), ("unknown-tool", "#!/bin/sh\nexit 1\n"), ("extra-tool", "#!/bin/sh\necho extra\n")):
            path = self.bin / name
            path.write_text(body)
            path.chmod(0o755)
        self.catalog = self.work / "tools.tsv"
        self.catalog.write_text("\n".join([
            "name\tprofiles\tkind\tjob\tskill\tprobe\tinstall",
            "available-tool\ttest\tcli\tavailable fixture\tskill\t--version\tbrew install available-tool",
            "missing-tool\ttest\tcli\tmissing fixture\t-\t--version\tbrew install missing-tool",
            "unknown-tool\ttest\tcli\tunknown fixture\t-\t--version\tbrew install unknown-tool",
            "manual-tool\ttest\tmcp\tmanual fixture\tskill\tmanual\tsee skill",
            "builtin-tool\ttest\tbuiltin\tbuiltin fixture\t-\tnone\t-",
            "omp-tool\ttest\tomp\tOMP fixture\t-\tnone\tOMP builtin",
            "",
        ]))

    def tearDown(self) -> None:
        self._tmp.__exit__(None, None, None)

    def test_statuses_and_install_plan(self) -> None:
        report = kitlib_tools.catalog_report("test", self.catalog, env={"PATH": str(self.bin)}, discover=True)
        self.assertEqual((report["total"], report["available"], report["missing"], report["unknown"]), (6, 2, 2, 2))
        self.assertEqual(report["overall"], "FINDINGS")
        by_name = {tool["name"]: tool for tool in report["tools"]}
        self.assertEqual(by_name["available-tool"]["status"], "available")
        self.assertEqual(by_name["available-tool"]["version"], "v1")
        self.assertEqual(by_name["missing-tool"]["status"], "missing")
        self.assertEqual(by_name["unknown-tool"]["status"], "unknown")
        self.assertEqual(by_name["manual-tool"]["status"], "unknown")
        self.assertEqual(by_name["builtin-tool"]["status"], "missing")
        self.assertEqual(by_name["omp-tool"]["status"], "available")
        self.assertEqual(report["install_plan"], ["brew install missing-tool"])
        self.assertEqual(report["discovery"]["scanned"], 3)
        self.assertIn("extra-tool", [tool["name"] for tool in report["discovery"]["uncatalogued"]])
        self.assertNotIn("available-tool", [tool["name"] for tool in report["discovery"]["uncatalogued"]])
        filtered = kitlib_tools.catalog_report("test", self.catalog, env={"PATH": str(self.bin)}, query="available fixture")
        self.assertEqual([tool["name"] for tool in filtered["tools"]], ["available-tool"])
        no_match = kitlib_tools.catalog_report("test", self.catalog, env={"PATH": str(self.bin)}, query="no-such-tool")
        self.assertEqual((no_match["overall"], no_match["total"]), ("FINDINGS", 0))
        with self.assertRaises(kitlib_tools.ToolCatalogError):
            kitlib_tools.catalog_report("no-such-profile", self.catalog, env={"PATH": str(self.bin)})

    def test_shipped_catalog_excludes_retired_cass(self) -> None:
        names = [tool["name"] for tool in kitlib_tools.load_catalog(ROOT / "scripts" / "kitlib-tools.tsv")]
        self.assertNotIn("cass", names)
        for name in ("fw", "ft", "fmd", "focr", "ftts", "fsqlite", "frankenmermaid"):
            self.assertIn(name, names)
        for name in ("git", "gh", "bun", "uv", "cargo", "rustc", "tmux", "fzf"):
            self.assertIn(name, names)

    @staticmethod
    def _assert_mcp_profile(tools) -> None:
        for tool in tools:
            if tool["kind"] == "mcp" and "mcp" not in tool["profiles"]:
                raise AssertionError(f"mcp row {tool['name']} lacks the mcp profile")

    def test_every_mcp_row_carries_the_mcp_profile(self) -> None:
        tools = kitlib_tools.load_catalog(ROOT / "scripts" / "kitlib-tools.tsv")
        self.assertGreater(len([tool for tool in tools if tool["kind"] == "mcp"]), 0)
        self._assert_mcp_profile(tools)

    def test_planted_mcp_row_without_profile_is_rejected(self) -> None:
        with self.assertRaises(AssertionError):
            self._assert_mcp_profile([{"name": "mcp-without-profile", "kind": "mcp", "profiles": ["research"]}])

    def test_duplicate_and_malformed_refuse(self) -> None:
        with self.assertRaises(kitlib_tools.ToolCatalogError):
            kitlib_tools.parse_catalog("name\tprofiles\tkind\tjob\tskill\tprobe\tinstall\n"
                                       "x\ttest\tcli\tjob\t-\tnone\tinstall\n"
                                       "x\ttest\tcli\tjob\t-\tnone\tinstall\n")
        with self.assertRaises(kitlib_tools.ToolCatalogError):
            kitlib_tools.parse_catalog("name\tprofiles\tkind\tjob\tskill\tprobe\tinstall\nx\ttest\tcli\tjob\n")
        with self.assertRaises(kitlib_tools.ToolCatalogError):
            kitlib_tools.parse_catalog("name\tprofiles\tkind\tjob\tskill\tprobe\tinstall\nx\ttest\tbogus\tjob\t-\tnone\tinstall\n")
        for name in ("FOO", "a/b", "cass"):
            with self.assertRaises(kitlib_tools.ToolCatalogError):
                kitlib_tools.parse_catalog(f"name\tprofiles\tkind\tjob\tskill\tprobe\tinstall\n{name}\ttest\tcli\tjob\t-\tnone\tinstall\n")


if __name__ == "__main__":
    unittest.main(verbosity=2)

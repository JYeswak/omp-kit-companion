#!/usr/bin/env python3
"""Conformance tests for external-volume discovery in scripts/writewatch.py (VOLWATCH1).

ROOTS is frozen so a cutover changes no observed path, and it names no external volume -
0 of 303,382 live journal rows had a path under /Volumes while ZestData holds every
backup and recovery target. These cases pin the discovery that closes the gap without
editing ROOTS, and the status field that makes coverage visible instead of inferred.

Cases:
  a  a writable mount under the base is returned
  b  planted: a plain directory (same device) is not a mount and is skipped; a read-only
     mount is skipped too, and removing either check makes the case fail
  c  the published status names every observed root, so an unwatched volume shows up
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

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

BASE_DEV = 100


def _devices(mapping: dict[str, int]):
    def stat_fn(path: str):
        if path not in mapping:
            raise FileNotFoundError(path)
        return SimpleNamespace(st_dev=mapping[path])

    return stat_fn


class ExternalRootsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._scratch = owned_tmp("writeroots")
        cls.owned = Path(os.path.realpath(cls._scratch.__enter__()))

    @classmethod
    def tearDownClass(cls) -> None:
        cls._scratch.__exit__(None, None, None)

    def test_writable_mount_is_returned(self) -> None:
        devices = {"/Volumes": BASE_DEV, "/Volumes/ZestData": 200}
        found = writewatch.external_roots(
            "/Volumes", stat_fn=_devices(devices), listdir_fn=lambda _b: ["ZestData"],
            readonly_fn=lambda _p: False)
        self.assertEqual(found, ["/Volumes/ZestData"])

    def test_planted_plain_directory_is_not_a_mount(self) -> None:
        # Plant: the same name with the base device is a directory, not a drive. If the
        # device comparison is dropped the case returns a path that is not a mount.
        devices = {"/Volumes": BASE_DEV, "/Volumes/notadrive": BASE_DEV}
        found = writewatch.external_roots(
            "/Volumes", stat_fn=_devices(devices), listdir_fn=lambda _b: ["notadrive"],
            readonly_fn=lambda _p: False)
        self.assertEqual(found, [])

    def test_planted_readonly_mount_is_skipped(self) -> None:
        # Plant: a real mount whose filesystem is mounted read-only (Time Machine, a
        # sealed image). Removing the read-only check would watch it and report other
        # processes' failures as our writes.
        devices = {"/Volumes": BASE_DEV, "/Volumes/ro": 300}
        found = writewatch.external_roots(
            "/Volumes", stat_fn=_devices(devices), listdir_fn=lambda _b: ["ro"],
            readonly_fn=lambda _p: True)
        self.assertEqual(found, [])

    def test_missing_base_is_empty_not_an_error(self) -> None:
        found = writewatch.external_roots("/Volumes", stat_fn=_devices({}),
                                          listdir_fn=lambda _b: ["x"], readonly_fn=lambda _p: False)
        self.assertEqual(found, [])

    def test_status_names_every_observed_root(self) -> None:
        root = self.owned / self._testMethodName
        root.mkdir(mode=0o700)
        os.chmod(root, 0o700)
        roots = ["/Users/josh", "/Volumes/ZestData"]
        with writewatch.Recorder(root, roots=roots) as recorder:
            recorder.publish(writewatch._utc())
        status = json.loads((root / "coverage.json").read_text("utf-8"))
        self.assertEqual(status["roots"], roots)
        self.assertLessEqual(len(json.dumps(status)), writewatch.STATUS_BYTES)


class ShippedRegistryExternalVolume(unittest.TestCase):
    """The shipped registry must claim an external volume as a class of its own.

    Without the class a path under /Volumes matches no rule and is reported UNDECLARED
    with its bytes, so every backup and recovery target on the external disk inflates
    the undeclared budget the kit uses to catch owners nobody declared.
    """

    @classmethod
    def setUpClass(cls) -> None:
        cls.registry = Path(writewatch.__file__).with_name("writewatch-producers.json")
        cls.classes = json.loads(cls.registry.read_text(encoding="utf-8"))["classes"]

    def test_shipped_registry_declares_the_class(self) -> None:
        entry = writewatch.classify("/Volumes/ZestData/home-models/x.bin", self.classes)
        self.assertIsNotNone(entry, "an external-volume path matched no rule")
        self.assertEqual(entry["id"], "external-volume")
        self.assertTrue(entry.get("declared", True))
        self.assertIn("/Volumes/", entry["rules"])

    def test_class_ids_are_unique(self) -> None:
        ids = [c["id"] for c in self.classes]
        self.assertEqual(len(ids), len(set(ids)), f"duplicate class ids: {ids}")

    def test_xcrun_db_is_toolchain_churn_not_system_temp(self) -> None:
        # A suffix rule reaches a shared toolchain DB inside a random per-user TMPDIR, which
        # no prefix rule can name without claiming every process's temp directory.
        entry = writewatch.classify("/private/var/folders/d0/09qgt_0n1m1ff8/T/xcrun_db", self.classes)
        self.assertIsNotNone(entry)
        self.assertEqual(entry["id"], "toolchain-temp-db")
        other = writewatch.classify("/private/var/folders/d0/09qgt_0n1m1ff8/T/some-tmp-file", self.classes)
        self.assertEqual(other["id"], "system-temp", "the suffix rule must not claim other temp files")

    def test_tern_web_log_is_its_own_owner(self) -> None:
        home = os.path.expanduser("~")
        entry = writewatch.classify(f"{home}/.config/tern-web/deflate.err", self.classes)
        self.assertIsNotNone(entry)
        self.assertEqual(entry["id"], "tern-web-logs")
        agent = writewatch.classify(f"{home}/.config/other/x", self.classes)
        self.assertEqual(agent["id"], "agent-home-state", "agent state must keep its own class")

    def test_home_path_is_not_stolen_by_the_external_class(self) -> None:
        # Planted: a prefix rule written as "/Volumes" instead of "/Volumes/" would still
        # not match the home tree, but a careless catch-all placed first would. The home path
        # must keep its own class. The home is read, not hardcoded: the shipped registry
        # expands ${HOME}/, so a literal /Users/josh path matched nothing on a Linux worker
        # and the main-role verdict went RED on 36b382d63a for a macOS-only fixture.
        home = os.path.expanduser("~")
        entry = writewatch.classify(f"{home}/Developer/x", self.classes)
        self.assertIsNotNone(entry, "a path under the running home matched no rule")
        self.assertNotEqual(entry["id"], "external-volume")

    def test_zestwork_producer_classes_win_before_external_volume(self) -> None:
        expected = {
            "lean-toolchains": 16106127360,
            "fuzz-corpora": 21474836480,
            "mutation-sandboxes": 32212254720,
        }
        for class_id, budget in expected.items():
            entry = writewatch.classify(f"/Volumes/ZestWork/{class_id}/probe.bin", self.classes)
            self.assertIsNotNone(entry, f"{class_id} path matched no rule")
            self.assertEqual(entry["id"], class_id)
            self.assertTrue(entry.get("declared", True))
            self.assertEqual(entry["budget_bytes"], budget)
        for path in ("/Volumes/ZestWork/ovnfs/store/x", "/Volumes/ZestData/home-models/x.bin"):
            entry = writewatch.classify(path, self.classes)
            self.assertIsNotNone(entry, f"{path} matched no rule")
            self.assertEqual(entry["id"], "external-volume")

    def test_planted_zestwork_order_gives_external_volume(self) -> None:
        # Planted: the three new classes appended AFTER external-volume. The catch-all
        # /Volumes/ rule then matches first, so a ZestWork producer path silently falls
        # back to external-volume and loses its own owner and budget.
        ids = {"lean-toolchains", "fuzz-corpora", "mutation-sandboxes"}
        new_entries = [c for c in self.classes if c["id"] in ids]
        self.assertEqual({c["id"] for c in new_entries}, ids)
        rest = [c for c in self.classes if c["id"] not in ids]
        external = [c for c in rest if c["id"] == "external-volume"]
        others = [c for c in rest if c["id"] != "external-volume"]
        reordered = external + new_entries + others
        entry = writewatch.classify("/Volumes/ZestWork/lean-toolchains/probe.bin", reordered)
        self.assertIsNotNone(entry)
        self.assertEqual(entry["id"], "external-volume")


if __name__ == "__main__":
    unittest.main()

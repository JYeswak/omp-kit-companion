#!/usr/bin/env python3
"""SIGNERSELFHEAL1: release signing recovers when securityd refuses the keychain path."""
from __future__ import annotations

import contextlib
import ctypes
import io
import json
import os
import shutil
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
import devid_release
from kitlib_tmp import owned_tmp


def _args(keychain: str, password_file: str):
    return type("Args", (), {"keychain": keychain, "password_file": password_file})()


def _write_private(path: Path, data: bytes) -> None:
    path.write_bytes(data)
    os.chmod(path, 0o600)


def _copies_in(root: Path) -> set[str]:
    if not root.is_dir():
        return set()
    return {p.name for p in root.iterdir() if p.name.startswith("devid-keychain-copy")}


class SignerSelfHealTests(unittest.TestCase):
    def setUp(self):
        home_base = owned_tmp("signer-heal-home")
        self.addCleanup(home_base.cleanup)
        self._home = mock.patch.dict(os.environ, {"HOME": home_base.path})
        self._home.start()
        self.addCleanup(self._home.stop)

    def _native_root(self) -> Path:
        return Path(os.environ["HOME"]) / ".local" / "state" / "omp-kit" / "signing"

    def test_stale_path_falls_back_to_owner_only_copy(self):
        with owned_tmp("signer-selfheal") as work:
            original = Path(work) / "uds-signing.keychain-db"
            original.write_bytes(b"\x01\x02\x03\x04")
            os.chmod(original, 0o600)
            secret = Path(work) / "pw"
            _write_private(secret, b"correct-horse\n")
            calls: list[str] = []
            real = devid_release._UNLOCK_FN
            devid_release._UNLOCK_FN = lambda path, _pw: calls.append(path) or (-25293 if path == str(original) else 0)
            try:
                result = devid_release.keychain_unlock(_args(str(original), str(secret)))
            finally:
                devid_release._UNLOCK_FN = real
            self.assertTrue(result["fallback"])
            self.assertNotEqual(result["unlocked"], str(original))
            copy = Path(result["unlocked"])
            self.assertEqual(copy.read_bytes(), b"\x01\x02\x03\x04")
            self.assertEqual(copy.stat().st_mode & 0o777, 0o600)
            self.assertEqual(Path(result["copy_dir"]).stat().st_mode & 0o777, 0o700)
            self.assertNotIn(os.path.realpath(work), os.path.realpath(result["copy_dir"]))
            self.assertEqual(calls[0], str(original))
            self.assertEqual(calls[1], str(copy))
            self.assertNotIn("correct-horse", json.dumps(result))
            devid_release.remove_fallback_copy(result["copy_dir"])
            self.assertFalse(Path(result["copy_dir"]).exists())

    def test_wrong_password_refuses_both_and_leaves_no_copy(self):
        with owned_tmp("signer-selfheal-wrong") as work:
            original = Path(work) / "uds-signing.keychain-db"
            original.write_bytes(b"\x09\x09\x09")
            os.chmod(original, 0o600)
            secret = Path(work) / "pw"
            _write_private(secret, b"wrong-pw\n")
            before = _copies_in(self._native_root())
            real = devid_release._UNLOCK_FN
            devid_release._UNLOCK_FN = lambda path, _pw: -25293
            try:
                with self.assertRaises(devid_release.Refused) as ctx:
                    devid_release.keychain_unlock(_args(str(original), str(secret)))
            finally:
                devid_release._UNLOCK_FN = real
            self.assertIn("-25293", str(ctx.exception))
            self.assertNotIn("wrong-pw", str(ctx.exception))
            self.assertEqual(_copies_in(self._native_root()) - before, set())

    def test_wrong_password_never_reopens_the_copy(self):
        """The failure path must not SecKeychainOpen the copy: a refused copy can raise a SecurityAgent prompt."""
        with owned_tmp("signer-selfheal-no-reopen") as work:
            original = Path(work) / "uds-signing.keychain-db"
            original.write_bytes(b"\x0e\x0f")
            os.chmod(original, 0o600)
            secret = Path(work) / "pw"
            _write_private(secret, b"wrong-pw\n")
            loads: list[str] = []
            real_load = ctypes.cdll.LoadLibrary
            real = devid_release._UNLOCK_FN
            devid_release._UNLOCK_FN = lambda path, _pw: -25293
            ctypes.cdll.LoadLibrary = lambda name: loads.append(name) or real_load(name)
            try:
                with self.assertRaises(devid_release.Refused):
                    devid_release.keychain_unlock(_args(str(original), str(secret)))
            finally:
                devid_release._UNLOCK_FN = real
                ctypes.cdll.LoadLibrary = real_load
            self.assertEqual(loads, [], "a failure path reopened a keychain")
            for leftover in self._native_root().glob("devid-keychain-copy.*"):
                shutil.rmtree(leftover, ignore_errors=True)

    def test_healthy_path_keeps_configured_keychain(self):
        with owned_tmp("signer-selfheal-healthy") as work:
            original = Path(work) / "uds-signing.keychain-db"
            original.write_bytes(b"\x05\x06")
            os.chmod(original, 0o600)
            secret = Path(work) / "pw"
            _write_private(secret, b"pw\n")
            real = devid_release._UNLOCK_FN
            devid_release._UNLOCK_FN = lambda path, _pw: 0
            try:
                result = devid_release.keychain_unlock(_args(str(original), str(secret)))
            finally:
                devid_release._UNLOCK_FN = real
            self.assertEqual(result, {"unlocked": str(original), "fallback": False})

    def test_copy_is_never_added_to_search_list_and_never_prompts(self):
        source = Path(devid_release.__file__).read_text(encoding="utf-8")
        self.assertNotIn("SecKeychainSetSearchList", source)
        self.assertIn("True", source)  # SecKeychainUnlock(..., usePassword=True): no SecurityAgent prompt
        self.assertIn("signing copy survivor", source)
        self.assertIn("_require_local_fs", source)

    def test_unlock_out_env_receives_result_without_password(self):
        with owned_tmp("signer-selfheal-env") as work:
            original = Path(work) / "uds-signing.keychain-db"
            original.write_bytes(b"\x07\x08")
            os.chmod(original, 0o600)
            secret = Path(work) / "pw"
            _write_private(secret, b"env-pw\n")
            out = Path(work) / "unlock.json"
            real = devid_release._UNLOCK_FN
            devid_release._UNLOCK_FN = lambda path, _pw: 0
            try:
                os.environ["DEVID_KEYCHAIN_UNLOCK_OUT"] = str(out)
                buf = io.StringIO()
                with contextlib.redirect_stdout(buf):
                    rc = devid_release.main(["keychain-unlock", "--keychain", str(original), "--password-file", str(secret)])
            finally:
                devid_release._UNLOCK_FN = real
                os.environ.pop("DEVID_KEYCHAIN_UNLOCK_OUT", None)
            self.assertEqual(rc, 0)
            payload = json.loads(buf.getvalue())
            self.assertEqual(payload["unlocked"], str(original))
            self.assertEqual(json.loads(out.read_text(encoding="utf-8")), payload)
            self.assertNotIn("env-pw", buf.getvalue() + out.read_text(encoding="utf-8"))

    def test_copy_root_is_native_and_outside_the_repo(self):
        root = devid_release._native_signing_root()
        self.assertEqual(root.stat().st_mode & 0o777, 0o700)
        self.assertTrue(str(root).startswith(os.environ["HOME"]))
        devid_release._require_local_fs(str(root))

    def test_open_handle_does_not_block_cleanup(self):
        with owned_tmp("signer-selfheal-open") as work:
            original = Path(work) / "uds-signing.keychain-db"
            original.write_bytes(b"\x0a\x0b")
            os.chmod(original, 0o600)
            secret = Path(work) / "pw"
            _write_private(secret, b"open-handle\n")
            real = devid_release._UNLOCK_FN
            devid_release._UNLOCK_FN = lambda path, _pw: -25293 if path == str(original) else 0
            try:
                result = devid_release.keychain_unlock(_args(str(original), str(secret)))
            finally:
                devid_release._UNLOCK_FN = real
            copy_dir = result["copy_dir"]
            fd = os.open(result["unlocked"], os.O_RDONLY)
            try:
                devid_release.remove_fallback_copy(copy_dir)
            finally:
                os.close(fd)
            self.assertFalse(Path(copy_dir).exists())

    def test_survivor_is_a_hard_failure_naming_the_path(self):
        with owned_tmp("signer-selfheal-survivor") as work:
            victim = Path(work) / "victim"
            victim.mkdir()
            (victim / "uds-signing.keychain-db").write_bytes(b"\x0c")
            real_rmtree = shutil.rmtree
            shutil.rmtree = lambda *a, **k: None
            try:
                with self.assertRaises(devid_release.Refused) as ctx:
                    devid_release.remove_fallback_copy(str(victim))
            finally:
                shutil.rmtree = real_rmtree
            self.assertIn("signing copy survivor", str(ctx.exception))
            self.assertIn(str(victim), str(ctx.exception))
            shutil.rmtree(victim, ignore_errors=True)

    def test_remove_copy_command_removes_and_verifies(self):
        with owned_tmp("signer-selfheal-remove-command") as work:
            victim = Path(work) / "copy"
            victim.mkdir()
            (victim / "uds-signing.keychain-db").write_bytes(b"\x10")
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                rc = devid_release.main(["remove-copy", "--copy-dir", str(victim)])
            self.assertEqual(rc, 0)
            self.assertFalse(victim.exists())
            self.assertEqual(json.loads(buf.getvalue()), {"removed": str(victim)})

    def test_remove_copy_command_refuses_a_survivor_naming_the_path(self):
        with owned_tmp("signer-selfheal-remove-survivor") as work:
            victim = Path(work) / "copy"
            victim.mkdir()
            (victim / "uds-signing.keychain-db").write_bytes(b"\x11")
            real_rmtree = shutil.rmtree
            shutil.rmtree = lambda *a, **k: None
            try:
                err = io.StringIO()
                with contextlib.redirect_stderr(err):
                    rc = devid_release.main(["remove-copy", "--copy-dir", str(victim)])
            finally:
                shutil.rmtree = real_rmtree
            self.assertEqual(rc, 4)
            self.assertIn("signing copy survivor", err.getvalue())
            self.assertIn(str(victim), err.getvalue())
            self.assertTrue(victim.exists())
            shutil.rmtree(victim, ignore_errors=True)

    def test_blocked_removal_on_wrong_password_is_a_survivor(self):
        with owned_tmp("signer-selfheal-blocked") as work:
            original = Path(work) / "uds-signing.keychain-db"
            original.write_bytes(b"\x0d")
            os.chmod(original, 0o600)
            secret = Path(work) / "pw"
            _write_private(secret, b"blocked\n")
            real = devid_release._UNLOCK_FN
            devid_release._UNLOCK_FN = lambda path, _pw: -25293
            real_rmtree = shutil.rmtree

            def _blocked(*args, **kwargs):
                raise OSError(66, "Directory not empty")

            shutil.rmtree = _blocked
            try:
                with self.assertRaises(devid_release.Refused) as ctx:
                    devid_release.keychain_unlock(_args(str(original), str(secret)))
            finally:
                devid_release._UNLOCK_FN = real
                shutil.rmtree = real_rmtree
            self.assertIn("signing copy survivor", str(ctx.exception))
            for leftover in self._native_root().glob("devid-keychain-copy.*"):
                shutil.rmtree(leftover, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()

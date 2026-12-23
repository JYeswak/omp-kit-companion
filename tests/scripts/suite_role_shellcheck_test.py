"""The fixed role never accepts an ambient or wrongly versioned ShellCheck."""

import os
from pathlib import Path
from shutil import copyfile
import sys
from types import SimpleNamespace
from unittest.mock import patch

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO))
from scripts.kitlib_run import run  # noqa: E402
from scripts.kitlib_tmp import owned_tmp  # noqa: E402
from scripts import suite_role_shellcheck as subject  # noqa: E402


def probe(status, value=None, detail=""):
    return SimpleNamespace(status=status, value=value, detail=detail)


def observe(argv):
    result = run(argv, deadline_s=30, max_output_bytes=4096)
    if result.rc or result.timed_out or result.truncated:
        return probe("PROBE_FAILED", detail=f"rc={result.rc}")
    return probe("OK", result.stdout.decode().strip())


def check():
    pin = "koalaman/shellcheck:v0.9.0"
    with owned_tmp("suite-role-shellcheck") as work:
        ready = Path(work) / "role" / "READY.json"
        native = ready.parent / "bin" / "shellcheck"
        native.parent.mkdir(parents=True)
        docker = native.with_name("docker")
        docker.write_text(f'#!/bin/sh\n[ "$*" = "image inspect {pin}" ]\n')
        docker.chmod(0o700)

        def install_report(version):
            native.write_text(f'#!/bin/sh\n[ "$1" = --version ] || exit 2\nprintf "version: %s\\n" "{version}"\n')
            native.chmod(0o700)

        def check_role(worker=False):
            return subject.shellcheck_probe(ready, worker, pin, observe, probe, "OK", "MALFORMED_OUTPUT")

        with patch.dict(os.environ, {"PATH": str(native.parent)}):
            with patch.object(subject, "sys", SimpleNamespace(platform="darwin")):
                install_report("0.9.0")
                assert check_role().value == pin
                install_report("0.0.0")
                assert check_role().value == "koalaman/shellcheck:v0.0.0"
                install_report("not-a-version")
                assert check_role().status == "MALFORMED_OUTPUT"
                assert check_role(worker=True).value == pin
                assert subject.shellcheck_probe(ready.with_name("other") / "READY.json", False, pin, observe, probe,
                                                "OK", "MALFORMED_OUTPUT").value == pin
            with patch.object(subject, "sys", SimpleNamespace(platform="linux")):
                assert check_role().value == pin


def check_judging_export():
    python = [sys.executable, "-I", "-B"]
    listing = run([*python, str(REPO / "scripts/suite-metrics.py"), "judging-files"],
                  deadline_s=30, max_output_bytes=16_384)
    assert listing.rc == 0 and not listing.timed_out and not listing.truncated, (
        f"judging-files rc={listing.rc} timed_out={listing.timed_out} truncated={listing.truncated}: {listing.stderr.decode()}"
    )
    with owned_tmp("suite-role-judge-export") as work:
        root = Path(work)
        for name in listing.stdout.decode().splitlines():
            destination = root / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            copyfile(REPO / name, destination)
        marker = run([*python, str(root / "scripts/full-suite-remote.py"), "pins",
                      "--root", str(root), "--marker"], deadline_s=30, max_output_bytes=8192)
        assert marker.rc == 0 and not marker.timed_out and not marker.truncated, (
            f"pins rc={marker.rc} timed_out={marker.timed_out} truncated={marker.truncated}: {marker.stderr.decode()}"
        )
        assert "shellcheck=" in marker.stdout.decode()


if __name__ == "__main__":
    check()
    check_judging_export()

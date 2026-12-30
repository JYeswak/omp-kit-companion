#!/usr/bin/env python3
"""STACKMAP1a (ompkit-xe0m7.1): planted negatives for the stack-map checker.

A checker that never says no is prose. This suite builds one fixture tree inside the
checkout's own scratch root (var/agent-tmp, never the system temp directory), with its
own git init and GIT_CEILING_DIRECTORIES so git never discovers the parent checkout,
and plants:

  OVER   a test file that no declared suite and no map row names; an unmapped rule file;
         an unmapped hook member
  UNDER  a map row whose launchd label has no plist and is not loaded; a map row whose
         rule is absent; a non-executable hook member; a retired row that still exists
  PASS   a fixture whose map is exactly its reality

Run: python3 tests/scripts/stackmap_test.py
"""
from __future__ import annotations

import json
import os
import stat
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "scripts"
sys.path.insert(0, str(SCRIPTS))
import kitlib_run  # bounded argv spawn: own process group, deadline, output cap
import kitlib_tmp  # owned scratch dirs, removed on exit and HUP/INT/TERM

STACKMAP = SCRIPTS / "stackmap.py"
HEADER = "id\tclass\tsubject\trole\tentry\tproof\towner\texpires\n"
DEADLINE_S = 180.0
MAX_BYTES = 8 << 20


def run(argv: list[str], cwd: Path, env: dict[str, str] | None = None) -> tuple[int, str]:
    result = kitlib_run.run(argv, cwd=str(cwd), deadline_s=DEADLINE_S,
                            max_output_bytes=MAX_BYTES, env=env)
    if result.timed_out:
        raise AssertionError(f"command timed out: {argv}")
    return (result.rc if result.rc is not None else -1), result.stdout.decode("utf-8", errors="replace")


def write(path: Path, text: str, executable: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    if executable:
        path.chmod(path.stat().st_mode | stat.S_IXUSR)


def make_fixture(base: Path) -> Path:
    fixture = base / "fixture"
    fixture.mkdir()
    env = {
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "HOME": str(base / "home"),
        "GIT_CEILING_DIRECTORIES": str(base.parent),
    }
    (base / "home").mkdir()
    assert run(["git", "init", "-q", str(fixture)], fixture, env)[0] == 0
    write(fixture / "tests" / "cli" / "declared.test.ts", "// declared-suite test\n")
    write(fixture / "tests" / "unlisted" / "manual.test.ts", "// accepted over test, mapped\n")
    write(fixture / "rules" / "mapped.md", "# mapped rule\n")
    write(fixture / "src" / "service.ts",
          'export const KNOWN_JOBS: Record<string, ServiceJobDef> = {\n'
          '\t"other": { name: "other", label: "com.omp-kit.other", kind: "interval" },\n'
          '};\n')
    (fixture / "launchd").mkdir()
    write(fixture / "launchd" / "com.omp-kit.cc.plist", "<plist/>\n")
    write(fixture / ".githooks" / "hooks.d" / "pre-commit" / "10-mapped",
          "#!/bin/sh\nexit 0\n", executable=True)
    write(fixture / "docs" / "stack-map.tsv",
          HEADER
          + "M-tests-unlisted-manual-tests-ts\ttests\ttests/unlisted/manual.test.ts\tmanual\tnone\tnone\tompkit-test1\t2027-01-31\n"
          + "M-rules-mapped\trules\trules/mapped.md\trun\tnone\tnone\t-\t-\n"
          + "M-hooks-10-mapped\thooks\thook:pre-commit/10-mapped\trun\thook:pre-commit\tnone\t-\t-\n"
          + "M-launchd-cc\tlaunchd\tlabel:com.omp-kit.cc\tmanual\tlaunchd:com.omp-kit.cc\tnone\tompkit-test1\t2027-01-31\n")
    assert run(["git", "-C", str(fixture), "add", "-A"], fixture, env)[0] == 0
    code, out = run(["git", "-C", str(fixture), "-c", "user.name=stackmap", "-c", "user.email=stackmap@example.invalid",
                     "commit", "-q", "-m", "fixture"], fixture, env)
    assert code == 0, out
    return fixture


def check(fixture: Path, classes: list[str], extra: list[str] | None = None) -> tuple[int, dict, str]:
    argv = [sys.executable, str(STACKMAP), "check", "--root", str(fixture),
            "--map", str(fixture / "docs" / "stack-map.tsv"), "--json"]
    for name in classes:
        argv.extend(["--class", name])
    argv.extend(extra or [])
    code, out = run(argv, fixture)
    start = out.find("{")
    if start < 0:
        raise AssertionError(f"check printed no JSON (rc {code}): {out}")
    try:
        report = json.loads(out[start:])
    except ValueError as error:
        raise AssertionError(f"check printed unreadable JSON (rc {code}): {out}") from error
    return code, report, out


def test_clean_fixture_passes(fixture: Path) -> None:
    code, report, raw = check(fixture, ["tests", "rules", "hooks", "launchd"],
                              ["--launchd-dir", str(fixture / "launchd")])
    assert code == 0, raw
    assert report["over"] == 0 and report["under"] == 0, report
    assert report["classes"]["tests"]["rows"] == 1
    assert report["classes"]["rules"]["rows"] == 1
    assert report["classes"]["hooks"]["rows"] == 1
    assert report["classes"]["launchd"]["rows"] == 1


def test_unregistered_test_is_over(fixture: Path) -> None:
    planted = fixture / "tests" / "unlisted" / "planted.test.ts"
    write(planted, 'import { test } from "bun:test";\ntest("x", () => {});\n')
    try:
        code, report, raw = check(fixture, ["tests"])
        assert code == 1, raw
        subjects = [item["subject"] for item in report["findings"] if item["kind"] == "OVER"]
        assert "tests/unlisted/planted.test.ts" in subjects, raw
        assert report["classes"]["tests"]["over"] == 1, report
    finally:
        planted.unlink()


def test_unmapped_rule_is_over_and_missing_rule_is_under(fixture: Path) -> None:
    planted = fixture / "rules" / "planted.md"
    write(planted, "# planted rule\n")
    try:
        code, report, raw = check(fixture, ["rules"])
        assert code == 1, raw
        assert any(item["kind"] == "OVER" and item["subject"] == "rules/planted.md"
                   for item in report["findings"]), raw
        assert report["classes"]["rules"]["over"] == 1, report
    finally:
        planted.unlink()
    map_path = fixture / "docs" / "stack-map.tsv"
    original = map_path.read_text(encoding="utf-8")
    map_path.write_text(original + "M-rules-ghost\trules\trules/ghost.md\trun\tnone\tnone\t-\t-\n",
                       encoding="utf-8")
    try:
        code, report, raw = check(fixture, ["rules"])
        assert code == 1, raw
        assert any(item["kind"] == "UNDER" and item["subject"] == "rules/ghost.md"
                   for item in report["findings"]), raw
        assert report["classes"]["rules"]["under"] == 1, report
    finally:
        map_path.write_text(original, encoding="utf-8")


def test_hook_member_over_and_non_executable_under(fixture: Path) -> None:
    planted = fixture / ".githooks" / "hooks.d" / "pre-commit" / "20-planted"
    write(planted, "#!/bin/sh\nexit 0\n", executable=True)
    try:
        code, report, raw = check(fixture, ["hooks"])
        assert code == 1, raw
        assert any(item["kind"] == "OVER" and item["subject"] == "hook:pre-commit/20-planted"
                   for item in report["findings"]), raw
        assert report["classes"]["hooks"]["over"] == 1, report
    finally:
        planted.unlink()
    member = fixture / ".githooks" / "hooks.d" / "pre-commit" / "10-mapped"
    mode = member.stat().st_mode
    try:
        member.chmod(mode & ~stat.S_IXUSR)
        code, report, raw = check(fixture, ["hooks"])
        assert code == 1, raw
        assert any(item["kind"] == "UNDER" and item["subject"] == "hook:pre-commit/10-mapped"
                   for item in report["findings"]), raw
        assert report["classes"]["hooks"]["under"] == 1, report
    finally:
        member.chmod(mode)


def test_map_row_with_missing_launchd_label_is_under(fixture: Path) -> None:
    map_path = fixture / "docs" / "stack-map.tsv"
    original = map_path.read_text(encoding="utf-8")
    ghost = ("M-launchd-ghost\tlaunchd\tlabel:com.omp-kit.ghost\trun\t"
             "launchd:com.omp-kit.ghost\tnone\t-\t-\n")
    map_path.write_text(original + ghost, encoding="utf-8")
    try:
        code, report, raw = check(fixture, ["launchd"], ["--launchd-dir", str(fixture / "launchd")])
        assert code == 1, raw
        under = [item["subject"] for item in report["findings"] if item["kind"] == "UNDER"]
        assert "label:com.omp-kit.ghost" in under, raw
        assert report["classes"]["launchd"]["under"] == 1, report
    finally:
        map_path.write_text(original, encoding="utf-8")


def test_retired_still_installed_is_refused(fixture: Path) -> None:
    map_path = fixture / "docs" / "stack-map.tsv"
    original = map_path.read_text(encoding="utf-8")
    retired = ("M-launchd-cc-retired\tlaunchd\tlabel:com.omp-kit.cc\tretired\t"
               "launchd:com.omp-kit.cc\tnone\tompkit-test1\t2027-01-31\n")
    map_path.write_text(original.replace(
        "M-launchd-cc\tlaunchd\tlabel:com.omp-kit.cc\tmanual\tlaunchd:com.omp-kit.cc\tnone\tompkit-test1\t2027-01-31\n",
        retired), encoding="utf-8")
    try:
        code, report, raw = check(fixture, ["launchd"], ["--launchd-dir", str(fixture / "launchd")])
        assert code == 1, raw
        assert any(item["kind"] == "UNDER" and item["subject"] == "label:com.omp-kit.cc"
                   for item in report["findings"]), raw
    finally:
        map_path.write_text(original, encoding="utf-8")


def main() -> int:
    scratch_root = ROOT / "var" / "agent-tmp"
    scratch_root.mkdir(parents=True, exist_ok=True)
    passed = 0
    with kitlib_tmp.owned_tmp("stackmap-test", root=str(scratch_root)) as base:
        base_path = Path(base)
        fixture = make_fixture(base_path)
        for test in (test_clean_fixture_passes, test_unregistered_test_is_over,
                     test_unmapped_rule_is_over_and_missing_rule_is_under,
                     test_hook_member_over_and_non_executable_under,
                     test_map_row_with_missing_launchd_label_is_under,
                     test_retired_still_installed_is_refused):
            test(fixture)
            passed += 1
            print(f"ok {test.__name__}")
    print(f"stackmap_test: PASS {passed} test(s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())

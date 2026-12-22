#!/usr/bin/env python3
"""MACQUALIFY2 (ompkit-x9msas.109): OMP moves daily, so it is evidence, never identity.

OMPUPDATE1 (ompkit-8a3hp) keyed the runtime identity on the resolved OMP release and cached nothing when Tern
updated OMP mid-run; every Tern update then killed every stored PASS and blocked releases (0.2.226, 2026-12-22,
omp 19.8.8 -> 19.8.9). Joshua, 2026-12-22: release checks are never pinned to an OMP version. The identity now
names no OMP, the runner records a complete run whatever OMP did meanwhile, and `suite-metrics omp` reports the
release as evidence.

The module under test is SUITE_METRICS_MODULE when set (scripts/plant-parent.sh points it at the parent
commit's copy), else scripts/suite-metrics.py. The pinned suite PATH ignores the caller's PATH, so the CLI and
runner tests give the pinned PATH's first entry (Tern's omp directory under HOME) a fake launcher. The runner
test always runs this tree's own scripts/full-suite-verdict.sh against a one-file fixture repository.
"""
from __future__ import annotations

import importlib.util
import json
import os
from pathlib import Path
import shutil
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from kitlib_run import run
from kitlib_tmp import owned_tmp

MODULE = Path(os.environ.get("SUITE_METRICS_MODULE") or ROOT / "scripts/suite-metrics.py")
spec = importlib.util.spec_from_file_location("suite_metrics_under_test", MODULE)
if spec is None or spec.loader is None:
    raise RuntimeError(f"suite metrics module unavailable: {MODULE}")
metrics = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = metrics
spec.loader.exec_module(metrics)

# Each call answers with the first line of the answers file and drops it while another line follows, so the
# last answer repeats. `exit:N` exits N without printing a release.
FAKE_OMP = """#!/bin/sh
answers=${0%/*}/answers
IFS= read -r answer <"$answers"
if [ "$(/usr/bin/wc -l <"$answers")" -gt 1 ]; then
	/usr/bin/sed 1d "$answers" >"$answers.next" && /bin/mv "$answers.next" "$answers"
fi
case $answer in
	exit:*) exit "${answer#exit:}" ;;
esac
printf '%s\\n' "$answer"
"""


def fake_omp(directory: Path, answers: list[str]) -> dict[str, str]:
    """Install a fake `omp` that gives `answers` in order; return an environment that resolves it."""
    directory.mkdir(parents=True)
    launcher = directory / "omp"
    launcher.write_text(FAKE_OMP, encoding="utf-8")
    launcher.chmod(0o755)
    (directory / "answers").write_text("".join(answer + "\n" for answer in answers), encoding="utf-8")
    return {"PATH": str(directory)}


def suite_repo(repo: Path, suite: str, home: Path) -> None:
    """A candidate repository whose whole suite is one python file with body `suite`."""
    (repo / "scripts").mkdir(parents=True)
    (repo / "tests/cli").mkdir(parents=True)
    shutil.copyfile(ROOT / "scripts/kitlib-tmp.sh", repo / "scripts/kitlib-tmp.sh")
    (repo / "tests/cli/fixture_test.py").write_text(suite, encoding="utf-8")
    # No caller GIT_* selector, global config or hook template reaches the fixture.
    environment = {"HOME": str(home), "PATH": os.environ.get("PATH", "/usr/bin:/bin")}
    for arguments in (["init", "-q", "--template="], ["add", "--", "scripts", "tests"],
                      ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid",
                       "commit", "-q", "-m", "[test] fixture"]):
        result = run(["git", *arguments], deadline_s=60, cwd=str(repo), env=environment)
        if result.rc != 0:
            raise AssertionError("fixture git " + arguments[0] + ": " + result.stderr.decode("utf-8", errors="replace"))


class OmpEvidenceVerdictTests(unittest.TestCase):
    def test_the_identity_never_names_omp(self) -> None:
        with owned_tmp("omp-evidence-verdict-test") as directory:
            home = Path(directory) / "home"
            fake_omp(home / "Library/Application Support/Tern/omp/bin", ["omp/19.8.8", "omp/19.8.9"])
            bun = shutil.which("bun")
            if bun is not None:  # the pinned PATH finds a per-user Bun only under HOME
                (home / ".bun/bin").mkdir(parents=True)
                os.symlink(bun, home / ".bun/bin/bun")
            identities = []
            for _release in ("19.8.8", "19.8.9"):
                result = run([sys.executable, str(MODULE), "runtime"], deadline_s=60,
                             env={"HOME": str(home), "PATH": "/usr/bin:/bin"})
                self.assertEqual(result.rc, 0, result.stderr.decode("utf-8", errors="replace"))
                identities.append(result.stdout.decode("utf-8").strip())
            self.assertNotIn("/omp-", identities[0])
            self.assertEqual(identities[0], identities[1], "an OMP update changed the runtime identity")

    def test_the_omp_command_reports_evidence_through_the_pinned_environment(self) -> None:
        with owned_tmp("omp-evidence-verdict-test") as directory:
            home = Path(directory) / "home"
            fake_omp(home / "Library/Application Support/Tern/omp/bin", ["omp/19.8.9"])
            # The caller's PATH offers 19.8.8; the pinned PATH must not see it.
            caller = fake_omp(Path(directory) / "caller", ["omp/19.8.8"])["PATH"]
            result = run([sys.executable, str(MODULE), "omp"], deadline_s=60,
                         env={"HOME": str(home), "PATH": caller + ":/usr/bin:/bin"})
            self.assertEqual((result.rc, result.stdout.decode("utf-8")), (0, "19.8.9\n"),
                             result.stderr.decode("utf-8", errors="replace"))

    def test_the_runner_records_a_run_whose_omp_moved_while_the_suite_ran(self) -> None:
        failing = "import sys\nprint('FIXTURE_SUITE_RAN')\nsys.exit(1)\n"
        with owned_tmp("omp-evidence-verdict-test") as directory:
            root = Path(directory)
            home, flag = root / "home", root / "omp-updated"
            # Tern's launcher: 19.4.7 until the flag exists; the "moved" suite writes the flag mid-run.
            tern = home / "Library/Application Support/Tern/omp/bin"
            tern.mkdir(parents=True)
            (tern / "omp").write_text(
                f'#!/bin/sh\nif [ -e "{flag}" ]; then echo omp/19.4.8; else echo omp/19.4.7; fi\n', encoding="utf-8")
            (tern / "omp").chmod(0o755)
            bun = shutil.which("bun")
            if bun is not None:  # the pinned PATH finds a per-user Bun only under HOME
                (home / ".bun/bin").mkdir(parents=True)
                os.symlink(bun, home / ".bun/bin/bun")
            outcomes = {}
            for name, body in (("stable", failing),
                               ("moved", f"open({str(flag)!r}, 'w').close()\n{failing}")):
                repo, cache = root / name, root / f"{name}.cache"
                suite_repo(repo, body, home)
                result = run(["/bin/sh", str(ROOT / "scripts/full-suite-verdict.sh"), "--repo", str(repo),
                              "--commit", "HEAD", "--judge-role", "main", "--cache-dir", str(cache)],
                             deadline_s=300, cwd=str(root),
                             env={"HOME": str(home), "PATH": "/usr/bin:/bin", "FULL_SUITE_JOBS": "2"})
                outcomes[name] = (result.rc, result.stdout.decode("utf-8", errors="replace"),
                                  result.stderr.decode("utf-8", errors="replace"),
                                  sorted(path.name for path in cache.glob("*.json")),
                                  sorted(path.name for path in cache.glob("*.log")))
            runtimes = []
            for name, release in (("stable", "19.4.7"), ("moved", "19.4.8")):
                rc, out, err, records, logs = outcomes[name]
                self.assertTrue(name == "stable" or flag.exists(), "the fixture suite did not run: " + out + err)
                self.assertEqual(rc, 1, out + err)
                self.assertIn("FULL-SUITE: VERDICT FAIL", err)
                self.assertIn(f"FULL-SUITE: OMP {release} (evidence only; never part of the verdict)", err)
                self.assertEqual((len(records), len(logs)), (1, 1), out + err)
                record = json.loads((root / f"{name}.cache" / records[0]).read_text(encoding="utf-8"))
                self.assertEqual(record["verdict"], "FAIL")
                self.assertNotIn("/omp-", record["runtime"])
                runtimes.append(record["runtime"])
            self.assertEqual(runtimes[0], runtimes[1], "the OMP update changed the recorded runtime")


if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
"""OMPUPDATE1 (ompkit-8a3hp): an OMP update during a full-suite run is not a product failure.

On 2026-12-07 Tern moved omp 19.4.7 -> 19.4.8 while a main-role suite ran. The runner had probed 19.4.7 at
the start, 43 tests then could not locate the 19.4.8 source, and the run was cached as FAIL under the
19.4.7 identity. The runner now asks `runtime_disposition` after the suite and caches nothing when the
resolved release moved.

The module under test is SUITE_METRICS_MODULE when set (scripts/plant-parent.sh points it at the parent
commit's copy), else scripts/suite-metrics.py. The pinned suite PATH ignores the caller's PATH, so the
function tests pass an environment in, and the CLI and runner tests give the pinned PATH's first entry
(Tern's omp directory under HOME) a fake launcher. The runner test always runs this tree's own
scripts/full-suite-verdict.sh against a one-file fixture repository.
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


def finish_failed_run(start: str, environment: dict[str, str], record: Path) -> str:
    """The runner's last step for a complete run with failing tests, as scripts/full-suite-verdict.sh takes it:
    one end probe, and a FAIL record under the start identity only when the answer is RECORD. A metrics module
    with no end probe is the parent runner, which recorded every complete run."""
    probe = getattr(metrics, "runtime_disposition", None)
    answer = "RECORD" if probe is None else probe(start, environment)
    if answer == "RECORD":
        record.write_text(json.dumps({"verdict": "FAIL", "runtime_omp": start}) + "\n", encoding="utf-8")
    return answer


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


class OmpUpdateVerdictTests(unittest.TestCase):
    def test_a_release_switch_during_the_run_is_unverified_and_nothing_is_cached(self) -> None:
        with owned_tmp("omp-update-verdict-test") as directory:
            environment = fake_omp(Path(directory) / "bin", ["omp/19.4.7", "omp/19.4.8"])
            record = Path(directory) / "verdict.json"
            start = metrics.resolve_omp_version(environment)
            self.assertEqual(start, "19.4.7")
            answer = finish_failed_run(start, environment, record)
            self.assertFalse(record.exists(), "cached FAIL under omp-19.4.7 while the end probe is omp-19.4.8")
            self.assertEqual(answer, "UNVERIFIED")
            self.assertEqual(metrics.resolve_omp_version(environment), "19.4.8")

    def test_a_failure_under_one_release_is_still_recorded(self) -> None:
        with owned_tmp("omp-update-verdict-test") as directory:
            environment = fake_omp(Path(directory) / "bin", ["omp/19.4.7"])
            record = Path(directory) / "verdict.json"
            start = metrics.resolve_omp_version(environment)
            self.assertEqual(finish_failed_run(start, environment, record), "RECORD")
            self.assertEqual(json.loads(record.read_text(encoding="utf-8")),
                             {"verdict": "FAIL", "runtime_omp": "19.4.7"})

    def test_a_release_that_stops_answering_or_disappears_is_unverified(self) -> None:
        with owned_tmp("omp-update-verdict-test") as directory:
            root = Path(directory)
            (root / "empty").mkdir()
            cases = {
                "unavailable": fake_omp(root / "broken", ["omp/19.4.7", "exit:1"]),
                "garbled": fake_omp(root / "garbled", ["omp/19.4.7", "omp/19.4"]),
            }
            for name, environment in cases.items():
                with self.subTest(end=name):
                    record = root / f"{name}.json"
                    start = metrics.resolve_omp_version(environment)
                    self.assertEqual(start, "19.4.7")
                    self.assertEqual(finish_failed_run(start, environment, record), "UNVERIFIED")
                    self.assertFalse(record.exists())
            with self.subTest(end="none"):
                record = root / "none.json"
                self.assertEqual(metrics.resolve_omp_version({"PATH": str(root / "empty")}), "none")
                self.assertEqual(finish_failed_run("19.4.7", {"PATH": str(root / "empty")}, record), "UNVERIFIED")
                self.assertFalse(record.exists())

    def test_a_host_without_omp_at_both_ends_still_records(self) -> None:
        with owned_tmp("omp-update-verdict-test") as directory:
            (Path(directory) / "empty").mkdir()
            environment = {"PATH": str(Path(directory) / "empty")}
            record = Path(directory) / "verdict.json"
            start = metrics.resolve_omp_version(environment)
            self.assertEqual(start, "none")
            self.assertEqual(finish_failed_run(start, environment, record), "RECORD")
            self.assertTrue(record.exists())

    def test_the_command_answers_the_runner_through_the_pinned_environment(self) -> None:
        # full-suite-verdict.sh matches `0:RECORD` and `2:UNVERIFIED`; anything else is "no answer".
        with owned_tmp("omp-update-verdict-test") as directory:
            home = Path(directory) / "home"
            fake_omp(home / "Library/Application Support/Tern/omp/bin", ["omp/19.4.8"])
            # The caller's PATH offers 19.4.7; the pinned PATH must not see it.
            caller = fake_omp(Path(directory) / "caller", ["omp/19.4.7"])["PATH"]
            for start, rc, answer in (("19.4.8", 0, "RECORD"), ("19.4.7", 2, "UNVERIFIED")):
                with self.subTest(start=start):
                    result = run([sys.executable, str(MODULE), "runtime-disposition", "--start-omp", start],
                                 deadline_s=60, env={"HOME": str(home), "PATH": caller + ":/usr/bin:/bin"})
                    self.assertEqual((result.rc, result.stdout.decode("utf-8")), (rc, answer + "\n"),
                                     result.stderr.decode("utf-8", errors="replace"))

    def test_the_runner_caches_nothing_when_omp_moves_while_the_suite_runs(self) -> None:
        failing = "import sys\nprint('FIXTURE_SUITE_RAN')\nsys.exit(1)\n"
        with owned_tmp("omp-update-verdict-test") as directory:
            root = Path(directory)
            home, flag = root / "home", root / "omp-updated"
            # Tern's launcher: 19.4.7 until the flag exists. The second fixture suite writes the flag, as the
            # update landed while the incident's suite was running.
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
                                  sorted(path.name for path in cache.glob("*.log")),
                                  sorted(path.name for path in (repo / "var/agent-tmp").glob("*")))
            # Control: the same failing suite under one release is recorded as FAIL, as before.
            rc, out, err, records, logs, archives = outcomes["stable"]
            self.assertEqual(rc, 1, out + err)
            self.assertIn("FULL-SUITE: VERDICT FAIL", err)
            self.assertEqual((len(records), len(logs), archives), (1, 1, []), out + err)
            record = json.loads((root / "stable.cache" / records[0]).read_text(encoding="utf-8"))
            self.assertEqual(record["verdict"], "FAIL")
            self.assertIn("/omp-19.4.7/", record["runtime"])
            # The release moved while the suite ran: no verdict of either kind, no record, no log, exit 2.
            rc, out, err, records, logs, archives = outcomes["moved"]
            self.assertTrue(flag.exists(), "the fixture suite did not run: " + out + err)
            self.assertEqual(rc, 2, out + err)
            self.assertIn("FULL-SUITE: UNVERIFIED runtime changed; nothing cached\n", err)
            self.assertRegex(err, r"(?m)^FULL-SUITE: UNVERIFIED start runtime=\S*/omp-19\.4\.7/\S*$")
            self.assertRegex(err, r"(?m)^FULL-SUITE: UNVERIFIED end runtime=\S*/omp-19\.4\.8/\S*$")
            self.assertNotIn("VERDICT", out + err)
            self.assertEqual((records, logs, archives), ([], [], []), out + err)


if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
"""SUITEBUDGET1 record completeness and merge invariants."""
from __future__ import annotations

from concurrent.futures import Future, TimeoutError as FutureTimeout
from contextlib import contextmanager
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import signal
import socket
import sys
import threading
from typing import Iterator
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
spec = importlib.util.spec_from_file_location("suite_metrics", ROOT / "scripts/suite-metrics.py")
if spec is None or spec.loader is None:
    raise RuntimeError("suite metrics module unavailable")
metrics = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = metrics
spec.loader.exec_module(metrics)
from kitlib_tmp import owned_tmp
from kitlib_run import RunResult

HELPER = Path(os.environ.get("SUITE_METRICS_UNDER_TEST", str(ROOT / "scripts/suite-metrics.py")))
JUDGING_FILES = metrics.JUDGING_FILES


def row(path: str, rc: int = 0) -> dict:
    return {"path": path, "runner": "sh", "elapsed_ms": 10.0, "rc": rc,
            "command": ["sh", path], "cpu_user_ms": 1.0, "cpu_system_ms": 1.0,
            "started_ms": 1000, "finished_ms": 1010, "wait_ms": 0.0,
            "setup_ms": 2.0, "run_ms": 8.0, "phase_basis": "stage-queue+exec-marker",
            "workers": 1, "load_1m": 1.0,
            "judge": {"sha256": metrics.JUDGE_SHA256, "python": sys.version.split()[0]},
            "output_sha256": hashlib.sha256(b"output").hexdigest(),
            "complete": True, "closure": {"kind": "whole-source-tree", "tree": "a" * 40}}


class SuiteMetricsTests(unittest.TestCase):
    def test_judging_files_command_preserves_an_added_member(self) -> None:
        import contextlib
        import io
        from unittest.mock import patch
        planted = "scripts/planted-judge.py"
        with patch.object(metrics, "JUDGING_FILES", (*metrics.JUDGING_FILES, planted)):
            with patch.object(sys, "argv", [str(HELPER), "judging-files"]):
                output = io.StringIO()
                with contextlib.redirect_stdout(output):
                    self.assertEqual(metrics.main(), 0)
                self.assertEqual(output.getvalue().splitlines(), [*JUDGING_FILES, planted])

    def test_literal_closure_copy_is_reported(self) -> None:
        with owned_tmp("judging-copy-test") as directory:
            planted = Path(directory) / "fixture.test.ts"
            planted.write_text("const files = " + json.dumps(list(JUDGING_FILES)) + ";\n")
            self.assertEqual(metrics.judging_file_copies([planted]), [str(planted)])
            planted.write_text('const files = readCanonicalClosure();\n')
            self.assertEqual(metrics.judging_file_copies([planted]), [])

    def test_migrated_fixtures_use_the_canonical_closure(self) -> None:
        fixtures = [
            "tests/cli/fresh-gate.helpers.ts",
            "tests/cli/package-release.test.ts", "tests/cli/portable-paths.test.ts",
            "tests/cli/savefirst-pre-push.test.sh", "tests/cli/tag-after-green.test.sh",
        ]
        paths = [ROOT / name for name in fixtures]
        self.assertEqual(metrics.judging_file_copies(paths), [])
        for path in paths:
            with self.subTest(path=path):
                self.assertIn("judging-files", path.read_text())

    def test_missing_declared_file_cannot_certify_complete(self) -> None:
        self.assertFalse(metrics.complete_records([row("a")], ["a", "b"]))

    def test_duplicate_file_cannot_replace_an_omission(self) -> None:
        self.assertFalse(metrics.complete_records([row("a"), row("a")], ["a", "b"]))

    def test_failure_is_retained_in_complete_record(self) -> None:
        self.assertTrue(metrics.complete_records([row("a", 4), row("b")], ["a", "b"]))

    def test_unknown_closure_is_cold(self) -> None:
        r = row("a")
        r["closure"] = None
        self.assertFalse(metrics.complete_records([r], ["a"]))

    def test_invalid_or_incomplete_measurements_are_not_evidence(self) -> None:
        for field, value in (("elapsed_ms", float("nan")), ("rc", None),
                             ("cpu_user_ms", -1), ("complete", False),
                             ("started_ms", None), ("started_ms", float("inf")), ("started_ms", 1000.0),
                             ("finished_ms", float("nan")), ("finished_ms", 999), ("finished_ms", 1010.0),
                             ("wait_ms", float("nan")), ("setup_ms", -1), ("run_ms", float("inf")),
                             ("phase_basis", "elapsed-minus-inferred"),
                             ("output_sha256", "x" * 64), ("output_sha256", "a" * 63),
                             ("judge", None), ("judge", {}),
                             ("judge", {"sha256": metrics.JUDGE_SHA256}),
                             ("judge", {"python": sys.version.split()[0]}),
                             ("judge", {"sha256": "b" * 64, "python": sys.version.split()[0]}),
                             ("judge", {"sha256": metrics.JUDGE_SHA256, "python": "different"})):
            r = row("a")
            r[field] = value
            self.assertFalse(metrics.complete_records([r], ["a"]), field)

    def test_every_required_field_omission_is_cold(self) -> None:
        for field in ("path", "runner", "elapsed_ms", "rc", "command", "cpu_user_ms",
                      "cpu_system_ms", "started_ms", "finished_ms", "wait_ms", "setup_ms",
                      "run_ms", "phase_basis", "complete", "closure", "judge", "output_sha256"):
            with self.subTest(field=field):
                r = row("a")
                del r[field]
                self.assertFalse(metrics.complete_records([r], ["a"]))

    def test_each_judge_field_omission_is_cold(self) -> None:
        for field in ("sha256", "python"):
            r = row("a")
            del r["judge"][field]
            self.assertFalse(metrics.complete_records([r], ["a"]), field)

    def test_merge_refreshes_all_observed_and_preserves_deleted_file(self) -> None:
        previous = {"version": 1, "files": {"gone": 99, "a": 90, "b": 80}}
        merged = metrics.merge_timings(previous, [row("a"), row("b"), row("c")])
        self.assertEqual(merged, {"version": 1, "files": {"gone": 99, "a": 10.0, "b": 10.0, "c": 10.0}})
        self.assertEqual(previous["files"]["a"], 90)

    def test_focused_reuse_retains_uncalibrated_budget_without_granting_credit(self) -> None:
        with owned_tmp("suite-budget-reuse") as directory:
            root = Path(directory)
            records = root / "records"
            records.mkdir()
            declared, covered, output = root / "declared", root / "covered.json", root / "output.json"
            declared.write_text("a\n")
            observed = row("a")
            observed["file_budget"] = {"status": "NOT_CALIBRATED", "qualified": False}
            covered.write_text(json.dumps([observed]))
            args = metrics.argparse.Namespace(
                records=str(records), declared=str(declared), covered=str(covered),
                output=str(output), csv=str(root / "metrics.csv"),
                cwd=str(root), tables_dir=str(root / "tables"),
            )
            self.assertEqual(metrics.collect(args), 0)
            reused = json.loads(output.read_text())[0]
            self.assertEqual(reused["rc"], 0)
            self.assertEqual(reused["origin"], "focused")
            self.assertEqual(reused["file_budget"], {"status": "NOT_CALIBRATED", "qualified": False})


class JudgeIdentityTests(unittest.TestCase):
    def setUp(self) -> None:
        self.scratch = owned_tmp("suite-identity-test")
        self.addCleanup(self.scratch.cleanup)
        self.root = Path(self.scratch.path)
        for name in JUDGING_FILES:
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(("fixture " + name).encode())

    def identity_cli(self, scope: str) -> RunResult:
        return metrics.run([sys.executable, str(HELPER), "identity", "--root", str(self.root),
                            "--scope", scope], deadline_s=10)

    def test_cli_prints_only_stable_hex_digest(self) -> None:
        first = self.identity_cli("full")
        second = self.identity_cli("full")
        self.assertEqual((first.rc, second.rc), (0, 0), first.stderr)
        self.assertEqual(first.stdout, second.stdout)
        self.assertEqual(first.stdout, (metrics.judge_identity(self.root, "full") + "\n").encode())
        self.assertEqual(len(first.stdout), 65)
        self.assertTrue(all(c in b"0123456789abcdef" for c in first.stdout[:-1]))

    def test_runtime_binds_constructed_inputs_not_arbitrary_parent_state(self) -> None:
        from unittest.mock import patch
        with patch.dict(os.environ, {}, clear=False):
            before = metrics.runtime_identity()
            environment = metrics.runtime_parts()[1]
            os.environ.update({
                "PATH": "/untrusted/bin", "OMP_PATH": "/untrusted/omp",
                "OMP_PROFILE": "muse", "PI_PROFILE": "muse",
                "PI_CODING_AGENT_DIR": "/untrusted/profile",
                "PI_SESSION_FILE": "/untrusted/session", "GIT_DIR": "/untrusted/git",
                "BEADS_DB": "/untrusted/beads.db", "RANDOM_CALLER_INPUT": "hostile",
            })
            self.assertEqual(metrics.runtime_identity(), before)
            self.assertEqual(metrics.runtime_parts()[1], environment)
            self.assertEqual(environment, metrics.suite_environment())
            os.environ["FULL_SUITE_RUNTIME_ID"] = "different-declared-runtime"
            self.assertNotEqual(metrics.runtime_identity(), before)


    def test_relocated_checkout_has_identical_identity(self) -> None:
        relocated = self.root / "relocated"
        for name in JUDGING_FILES:
            path = relocated / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes((self.root / name).read_bytes())
        for scope in ("full", "focused"):
            self.assertEqual(metrics.judge_identity(self.root, scope),
                             metrics.judge_identity(relocated, scope))

    def test_every_required_dependency_byte_change_changes_identity(self) -> None:
        for scope in ("full", "focused"):
            for name in JUDGING_FILES:
                if scope == "focused" and name == "scripts/full-suite-verdict.sh":
                    continue
                with self.subTest(scope=scope, path=name):
                    before = metrics.judge_identity(self.root, scope)
                    path = self.root / name
                    original = path.read_bytes()
                    path.write_bytes(original + b"\nchanged")
                    self.assertNotEqual(before, metrics.judge_identity(self.root, scope))
                    path.write_bytes(original)

    def test_missing_required_dependency_fails_closed(self) -> None:
        for scope in ("full", "focused"):
            for name in JUDGING_FILES:
                if scope == "focused" and name == "scripts/full-suite-verdict.sh":
                    continue
                with self.subTest(scope=scope, path=name):
                    path = self.root / name
                    original = path.read_bytes()
                    path.unlink()
                    result = self.identity_cli(scope)
                    self.assertNotEqual(result.rc, 0)
                    self.assertEqual(result.stdout, b"")
                    path.write_bytes(original)

    def test_focused_excludes_full_writer_and_both_bind_optional_registry(self) -> None:
        full = metrics.judge_identity(self.root, "full")
        focused = metrics.judge_identity(self.root, "focused")
        (self.root / "scripts/full-suite-verdict.sh").unlink()
        self.assertEqual(focused, metrics.judge_identity(self.root, "focused"))
        (self.root / "scripts/full-suite-verdict.sh").write_bytes(b"changed")
        self.assertNotEqual(full, metrics.judge_identity(self.root, "full"))
        for content in (b"tests/first.sh\tci\n", b"tests/second.sh\tci\n"):
            before = {scope: metrics.judge_identity(self.root, scope) for scope in ("full", "focused")}
            (self.root / "scripts/gate-ci-only.tsv").write_bytes(content)
            for scope in before:
                self.assertNotEqual(before[scope], metrics.judge_identity(self.root, scope))

    def test_identity_binds_paths_not_just_concatenated_bytes(self) -> None:
        first = self.root / "scripts/fresh-gate.sh"
        second = self.root / "scripts/kitlib_run.py"
        first.write_bytes(b"a")
        second.write_bytes(b"bc")
        before = metrics.judge_identity(self.root, "full")
        first.write_bytes(b"ab")
        second.write_bytes(b"c")
        self.assertNotEqual(before, metrics.judge_identity(self.root, "full"))


class LoadWaveQualificationTests(unittest.TestCase):
    """LOADGATE1 (ompkit-pux2z): a wave that fails above the ceiling judged nothing; below it, the failure is real."""

    def test_a_failing_wave_above_the_ceiling_is_unqualified(self):
        self.assertEqual(metrics.wave_verdict(1, 40.0, 16.0), ("UNQUALIFIED", 76))

    def test_a_failing_wave_below_the_ceiling_stays_red(self):
        self.assertEqual(metrics.wave_verdict(1, 3.0, 16.0), ("RED", 1))

    def test_a_passing_wave_prints_no_verdict(self):
        self.assertEqual(metrics.wave_verdict(0, 40.0, 16.0), ("", 0))

class LoadWaveRowTests(unittest.TestCase):
    """WAVEROW1 (ompkit-765ia): a failing wave prints one row land can name."""

    def test_the_row_names_the_wave_the_file_and_the_load(self):
        row = metrics.wave_row("tests/cli/x.test.ts", 20.004, 16.0, 4)
        self.assertEqual(row, "LOADGATE1-FAIL file=tests/cli/x.test.ts load1=20.00 ceiling=16.0 concurrency=4")

    def test_the_row_is_not_a_bun_assertion_failure(self):
        self.assertNotIn("(fail)", metrics.wave_row("a.sh", 1.0, 2.0, 2))

    def test_the_ceiling_is_two_and_a_half_times_the_cores(self):
        self.assertEqual(metrics.wave_ceiling(), max(1.0, (os.cpu_count() or 1) * 2.5))


class DeclaredWorkerWidthTests(unittest.TestCase):
    def test_declared_width_reaches_hermetic_child_independent_of_caller_env(self):
        with owned_tmp("suite-declared-worker-width") as directory:
            root = Path(directory)
            fixture = root / "declared_width.py"
            fixture.write_text(
                "import os\n"
                "print(os.environ.get('OMP_KIT_TEST_WORKERS', '<unset>'), flush=True)\n",
                encoding="utf-8",
            )
            for workers, ambient in ((1, None), (1, "3"), (3, None), (3, "1")):
                with self.subTest(workers=workers, ambient=ambient):
                    record = root / f"workers-{workers}-{ambient or 'absent'}.json"
                    command = [
                        sys.executable, str(HELPER), "run", "--record", str(record),
                        "--path", "declared_width.py", "--runner", "python3",
                        "--cwd", directory, "--tree", "a" * 40, "--deadline", "5",
                        "--workers", str(workers), "--", sys.executable, str(fixture),
                    ]
                    saved_width = os.environ.pop("OMP_KIT_TEST_WORKERS", None)
                    try:
                        if ambient is not None:
                            os.environ["OMP_KIT_TEST_WORKERS"] = ambient
                        result = metrics.run(command, deadline_s=15)
                    finally:
                        os.environ.pop("OMP_KIT_TEST_WORKERS", None)
                        if saved_width is not None:
                            os.environ["OMP_KIT_TEST_WORKERS"] = saved_width
                    self.assertEqual(result.rc, 0, result.stderr.decode("utf-8", "replace"))
                    native_log = record.with_suffix(".native.log")
                    output = native_log.read_text(encoding="utf-8")
                    self.assertEqual(output.splitlines()[-1], str(workers), output)
                    measured = json.loads(record.read_text(encoding="utf-8"))
                    self.assertEqual(measured["workers"], workers)


class SuiteMetricsNativeLogTests(unittest.TestCase):
    def test_flushed_native_log_survives_child_killing_helper_and_control_replays_raw_bytes(self) -> None:
        with owned_tmp("suite-native-log-test") as directory:
            root = Path(directory)
            fixture = root / "native.py"
            fixture.write_text(
                "import os, signal, sys\n"
                "print('PARTIAL', flush=True)\n"
                "sys.stderr.buffer.write(b'NATIVE-ERR\\x00\\xff\\n')\n"
                "sys.stderr.buffer.flush()\n"
                "print(sys.argv[2], flush=True)\n"
                "if sys.argv[1] == 'kill':\n"
                "    os.kill(os.getppid(), signal.SIGKILL)\n"
            )
            expected = b"PARTIAL\nNATIVE-ERR\x00\xff\nargument with spaces\n"
            for mode in ("control", "kill"):
                with self.subTest(mode=mode):
                    record = root / (mode + ".json")
                    command = [sys.executable, str(fixture), mode, "argument with spaces"]
                    result = metrics.run(
                        [sys.executable, str(HELPER), "run", "--record", str(record),
                         "--path", "native.py", "--runner", "python3", "--cwd", directory,
                         "--tree", "a" * 40, "--deadline", "5", "--", *command],
                        deadline_s=10,
                    )
                    self.assertEqual(result.rc, -signal.SIGKILL if mode == "kill" else 0, result.stderr)
                    # The child flushed before killing its parent: no polling or
                    # helper-side replay is needed for these bytes to survive.
                    captured = record.with_suffix(".native.log").read_bytes()
                    self.assertIn(b"SUITE-HERMETIC suite=native.py ", captured)
                    self.assertTrue(captured.endswith(expected), captured)
                    if mode == "kill":
                        self.assertFalse(record.exists())
                    else:
                        self.assertEqual(result.stdout, captured)
                        measured = json.loads(record.read_text())
                        self.assertTrue(metrics.complete_records([measured], ["native.py"]))
                        self.assertEqual(measured["command"], command)
                        self.assertEqual(measured["launcher"][-len(command):], command)
                        self.assertEqual(measured["output_sha256"], hashlib.sha256(captured).hexdigest())
                        self.assertGreaterEqual(measured["wait_ms"], 0)
                        self.assertGreaterEqual(measured["setup_ms"], 0)
                        self.assertGreaterEqual(measured["run_ms"], 0)
                        self.assertIsInstance(measured["ncpu"], int)
                        self.assertGreater(measured["ncpu"], 0)
                        self.assertGreaterEqual(measured["load_1m"], 0)
                        self.assertGreaterEqual(measured["load_1m_end"], 0)


    def test_hermetic_helper_marks_the_exec_boundary_before_the_child(self) -> None:
        with owned_tmp("suite-exec-marker-test") as directory:
            root = Path(directory)
            archive, scratch = root / "archive", root / "scratch"
            archive.mkdir()
            scratch.mkdir()
            marker, child_started = scratch / "exec.ns", root / "child.started"
            command = [
                "sh", str(ROOT / "scripts/suite-hermetic-env.sh"),
                "--archive", str(archive), "--scratch", str(scratch),
                "--suite", "exec-marker-test", "--exec-marker", str(marker), "--",
                sys.executable, "-c",
                "import pathlib,sys,time; pathlib.Path(sys.argv[1]).write_text(str(time.time_ns()))",
                str(child_started),
            ]
            result = metrics.run(command, cwd=str(archive), deadline_s=10)
            self.assertEqual(result.rc, 0, result.stderr)
            self.assertLessEqual(int(marker.read_text()), int(child_started.read_text()))

    def test_stage_replays_native_output_after_helper_dies_and_keeps_other_results(self) -> None:
        with owned_tmp("suite-stage-native-log-test") as directory:
            root = Path(directory)
            (root / "interrupted.py").write_text(
                "import os, signal, time\n"
                "print('INTERRUPTED-NATIVE-DETAIL', flush=True)\n"
                "time.sleep(0.15)\n"
                "os.kill(os.getppid(), signal.SIGKILL)\n"
            )
            (root / "control.py").write_text("print('SUCCESSFUL-CONTROL-DETAIL', flush=True)\n")
            records, summary = root / "records", root / "summary.json"
            result = metrics.run(
                [sys.executable, str(HELPER), "stage", "--records", str(records),
                 "--cwd", directory, "--tree", "a" * 40, "--summary", str(summary),
                 "--runner", "python3", "--workers", "1", "--deadline", "5",
                 "interrupted.py", "control.py"], deadline_s=15,
            )
            self.assertEqual(result.rc, 125, result.stderr)
            self.assertIn(b"INTERRUPTED-NATIVE-DETAIL", result.stdout)
            self.assertIn(b"SUCCESSFUL-CONTROL-DETAIL", result.stdout)
            self.assertFalse((records / "python3-0.json").exists())
            measured = json.loads((records / "python3-1.json").read_text())
            self.assertEqual(measured["rc"], 0)
            self.assertGreaterEqual(measured["wait_ms"], 100)
            self.assertGreaterEqual(measured["setup_ms"], 0)
            self.assertGreaterEqual(measured["run_ms"], 0)
            self.assertFalse(summary.exists())


class SuiteMetricsCancellationTests(unittest.TestCase):
    @contextmanager
    def running(self, stage: bool, *, file_deadline: float = 30,
                outer_budget_after_ready: bool = False
                ) -> Iterator[tuple[Future[RunResult], int, dict[str, socket.socket], Path]]:
        with owned_tmp("suite-cancel-test") as directory:
            root = Path(directory)
            listener = socket.socket()
            listener.bind(("127.0.0.1", 0))
            listener.listen(3)
            listener.settimeout(10)
            port = listener.getsockname()[1]
            fixture = root / "native.py"
            fixture.write_text(
                "import json, os, signal, socket\n"
                "signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
                "def ready(role):\n"
                f"    conn = socket.create_connection(('127.0.0.1', {port}), timeout=10)\n"
                "    conn.settimeout(None)\n"
                "    conn.sendall((json.dumps({'role': role, 'pid': os.getpid(), "
                "'parent': os.getppid()}) + '\\n').encode())\n"
                "    conn.recv(1)\n"
                "    conn.close()\n"
                "child = os.fork()\n"
                "if child == 0:\n"
                "    ready('descendant')\n"
                "    os._exit(0)\n"
                "ready('native')\n"
                "os.waitpid(child, 0)\n"
                "print('native finished', flush=True)\n"
            )
            (root / "pending.py").write_text("from pathlib import Path\nPath('pending-ran').write_text('ran')\n")
            if stage:
                command = [sys.executable, str(HELPER), "stage", "--records", str(root / "records"),
                           "--summary", str(root / "summary.json"), "--runner", "python3",
                           "--workers", "1", "--cwd", directory, "--tree", "a" * 40,
                           "--deadline", str(file_deadline), "--loopback-port", str(port),
                           "native.py", "pending.py"]
            else:
                command = [sys.executable, str(HELPER), "run", "--record", str(root / "record.json"),
                           "--path", "native.py", "--runner", "python3", "--cwd", directory,
                           "--tree", "a" * 40, "--deadline", str(file_deadline),
                           "--loopback-port", str(port), "--", sys.executable, str(fixture)]
            if outer_budget_after_ready:
                # The real outer supervisor must expire with both native roles
                # already blocked. Give startup its own real watchdog below;
                # only the outer supervisor's view of the clock is adjustable.
                command = [sys.executable, "-c", """
from pathlib import Path
import sys
import time

sys.path.insert(0, sys.argv[1])
import pysafe

expire = Path(sys.argv[2])
budget = float(sys.argv[3])

class ReadinessClock:
    def monotonic(self):
        return time.monotonic() + (budget if expire.exists() else 0)

    def __getattr__(self, name):
        return getattr(time, name)

pysafe.time = ReadinessClock()
pysafe.run_main(lambda: pysafe._cli(["run", "--timeout", sys.argv[3], "--", *sys.argv[4:]]))
""", str(ROOT / "scripts"), str(root / "expire-outer"), "30", *command]
            # Report the runner-owned PID, then exec the real supervisor without
            # changing that PID. This is a test fixture, not a production API.
            command = [
                sys.executable, "-c",
                "import json,os,socket,sys; "
                f"conn=socket.create_connection(('127.0.0.1',{port}),timeout=10); "
                "conn.sendall((json.dumps({'role':'supervisor','pid':os.getpid()})+'\\n').encode()); "
                "conn.close(); os.execv(sys.argv[1],sys.argv[1:])",
                *command,
            ]
            future: Future[RunResult] = Future()

            def supervise() -> None:
                try:
                    future.set_result(metrics.run(command, deadline_s=20))
                except BaseException as error:
                    future.set_exception(error)

            worker = threading.Thread(target=supervise, name="suite-test-supervisor", daemon=True)
            worker.start()
            channels = {}
            pids = {}
            connections = []
            settled = False
            try:
                for _ in range(3):
                    connection, _address = listener.accept()
                    connections.append(connection)
                    connection.settimeout(10)
                    # Native/descendant sockets stay open while blocked in recv.
                    # EOF without a sent token therefore observes its real death.
                    data = bytearray()
                    while not data.endswith(b"\n") and len(data) < 4096:
                        chunk = connection.recv(1)
                        if not chunk:
                            break
                        data.extend(chunk)
                    identity = json.loads(data)
                    if identity["role"] == "supervisor":
                        connection.close()
                    else:
                        channels[identity["role"]] = connection
                    pids[identity["role"]] = identity
                    os.kill(identity["pid"], 0)
                self.assertEqual(set(channels), {"native", "descendant"})
                yield future, pids["supervisor"]["pid"], channels, root
                settled = True
            finally:
                # On regression, drain only groups/PIDs this fixture owns before
                # killing wrappers; cleanup must not leave the planted orphan.
                if not future.done() and "supervisor" in pids:
                    try:
                        os.kill(pids["supervisor"]["pid"], signal.SIGTERM)
                    except ProcessLookupError:
                        pass
                if not settled:
                    if "native" in pids:
                        try:
                            os.killpg(pids["native"]["pid"], signal.SIGKILL)
                        except ProcessLookupError:
                            pass
                    for role in ("native", "descendant"):
                        if role not in pids:
                            continue
                        try:
                            os.kill(pids[role]["pid"], signal.SIGKILL)
                        except ProcessLookupError:
                            pass
                    if stage and "native" in pids:
                        try:
                            os.kill(pids["native"]["parent"], signal.SIGTERM)
                        except ProcessLookupError:
                            pass
                try:
                    future.result(timeout=25)
                except FutureTimeout:
                    if not future.done() and "supervisor" in pids:
                        try:
                            os.kill(pids["supervisor"]["pid"], signal.SIGKILL)
                        except ProcessLookupError:
                            pass
                    future.result(timeout=5)
                finally:
                    worker.join(timeout=1)
                    for connection in connections:
                        connection.close()
                    listener.close()
                    if worker.is_alive():
                        raise RuntimeError("bounded suite supervisor thread did not finish")

    def test_direct_file_term_and_int_kill_actual_descendant(self) -> None:
        for signum in (signal.SIGTERM, signal.SIGINT):
            with self.subTest(signum=signum), self.running(False) as (future, supervisor, channels, root):
                os.kill(supervisor, signum)
                result = future.result(timeout=10)
                self.assertEqual(result.rc, 128 + signum, result.stderr)
                for role, connection in channels.items():
                    self.assertEqual(connection.recv(1), b"", role + " survived cancellation")
                self.assertFalse((root / "record.json").exists())

    def test_stage_signals_and_supervisor_sigkill_kill_descendants_without_starting_pending(self) -> None:
        for signum in (signal.SIGTERM, signal.SIGINT, signal.SIGKILL):
            with self.subTest(signum=signum), self.running(True) as (future, supervisor, channels, root):
                os.kill(supervisor, signum)
                result = future.result(timeout=10)
                expected = -signal.SIGKILL if signum == signal.SIGKILL else 128 + signum
                self.assertEqual(result.rc, expected, result.stderr)
                for role, connection in channels.items():
                    self.assertEqual(connection.recv(1), b"", role + " survived stage cancellation")
                self.assertFalse((root / "pending-ran").exists())
                self.assertFalse((root / "summary.json").exists())

    def test_native_deadlines_drain_descendants_and_refuse_complete_evidence(self) -> None:
        for stage in (False, True):
            with self.subTest(stage=stage), self.running(stage, file_deadline=4) as (future, _supervisor, channels, root):
                result = future.result(timeout=15)
                self.assertEqual(result.rc, 1 if stage else 125, result.stderr)
                for role, connection in channels.items():
                    self.assertEqual(connection.recv(1), b"", role + " survived file deadline")
                record = root / "records/python3-0.json" if stage else root / "record.json"
                self.assertFalse(json.loads(record.read_text())["complete"])
                if stage:
                    self.assertFalse(json.loads((root / "summary.json").read_text())["complete"])

    def test_outer_budget_expiry_cancels_nested_stage_and_native_groups(self) -> None:
        with self.running(True, outer_budget_after_ready=True) as (future, _supervisor, channels, root):
            self.assertFalse(future.done(), "outer supervisor settled before readiness was released")
            (root / "expire-outer").touch()
            result = future.result(timeout=15)
            self.assertEqual(result.rc, 124, result.stderr)
            for role, connection in channels.items():
                self.assertEqual(connection.recv(1), b"", role + " survived outer budget expiry")
            self.assertFalse((root / "pending-ran").exists())
            self.assertFalse((root / "summary.json").exists())

    def test_normal_file_and_stage_wait_for_children_and_record_complete_evidence(self) -> None:
        for stage in (False, True):
            with self.subTest(stage=stage), self.running(stage) as (future, _supervisor, channels, root):
                channels["descendant"].sendall(b"x")
                channels["native"].sendall(b"x")
                result = future.result(timeout=10)
                self.assertEqual(result.rc, 0, result.stderr)
                self.assertIn(b"native finished", result.stdout)
                if stage:
                    summary = json.loads((root / "summary.json").read_text())
                    self.assertTrue(summary["complete"])
                    self.assertTrue((root / "pending-ran").exists())
                    rows = summary["files"]
                    declared = ["native.py", "pending.py"]
                else:
                    rows = [json.loads((root / "record.json").read_text())]
                    declared = ["native.py"]
                self.assertTrue(metrics.complete_records(rows, declared))


if __name__ == "__main__":
    unittest.main()

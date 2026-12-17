"""WRITEROLLUP1: a bounded hourly rollup carries write knowledge past ring retention.

Run: python3 -B tests/scripts/writewatch_rollup_test.py [case]
Cases match the bead's five acceptance filters.
"""
import datetime as dt
import json
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent.parent / "scripts"))
import writewatch  # noqa: E402
from kitlib_tmp import owned_tmp  # noqa: E402  (owned scratch: no raw tempfile)
from pysafe import run_bounded  # noqa: E402  (cancel-safe spawn: own process group, hard deadline)


class _Scratch:
    """owned_tmp with the .name/.cleanup() surface this test used from TemporaryDirectory."""

    def __init__(self, label: str) -> None:
        self._tmp = owned_tmp(label)

    @property
    def name(self) -> str:
        return self._tmp.path

    def cleanup(self) -> None:
        self._tmp.cleanup()

FIXED = dt.datetime(2026, 12, 16, 12, 30, tzinfo=dt.timezone.utc)


def _fixed_time():
    return FIXED.timestamp()


class RollupTest(unittest.TestCase):
    def setUp(self) -> None:
        self.scratch = _Scratch("writewatch-rollup")
        self.root = Path(self.scratch.name) / "bounded-v1"
        self.patch = mock.patch.object(writewatch.time, "time", _fixed_time)
        self.patch.start()

    def tearDown(self) -> None:
        self.patch.stop()
        self.scratch.cleanup()

    def _recorder(self, limit: int = 1 << 20, slots: int = 4):
        return writewatch.Recorder(self.root, limit, slots)

    def _buckets(self):
        directory = writewatch._directory(self.root)
        try:
            return sorted(n for n in os.listdir(directory) if n.startswith("rollup-"))
        finally:
            os.close(directory)

    def _bucket_doc(self, name: str):
        directory = writewatch._directory(self.root)
        try:
            fd = writewatch._file(directory, name, os.O_RDONLY)
            try:
                return json.loads(os.read(fd, 1 << 20))
            finally:
                os.close(fd)
        finally:
            os.close(directory)

    def _event(self, path: Path) -> bytes:
        path.write_bytes(b"x")
        return os.fsencode(path) + b" Created,Updated"

    def test_rollup_totals_equal_class_totals(self) -> None:
        two_hours = [FIXED - dt.timedelta(hours=2), FIXED - dt.timedelta(hours=1)]
        with self._recorder() as recorder:
            for when in two_hours:
                recorder.record(self._event(Path(self.scratch.name) / "s.txt"), when)
                recorder.publish(when)
        names = self._buckets()
        self.assertEqual(len(names), 2, names)
        totals = {}
        for name in names:
            doc = self._bucket_doc(name)
            for cid, row in doc["classes"].items():
                acc = totals.setdefault(cid, [0, 0])
                acc[0] += row[0]
                acc[1] += row[1]
        result = writewatch.census(self.root, writewatch.DEFAULT_REGISTRY, 6, 20)
        self.assertEqual(result["rollup_hours"], 2)
        self.assertEqual(result["events"], 2)
        for row in result["classes"]:
            if row["id"] in totals:
                self.assertEqual(row["bytes"], totals[row["id"]][0], row["id"])
        self.assertIsNotNone(result["rollup_from"])
        self.assertGreaterEqual(result["covered_hours"], 2.0)
        self.assertEqual(result["clearance"], "PARTIAL")
        self.assertGreater(result["window_gap_hours"], 0.0)

    def test_restart_keeps_completed_buckets(self) -> None:
        hour = FIXED - dt.timedelta(hours=1)
        with self._recorder() as recorder:
            recorder.record(self._event(Path(self.scratch.name) / "a.txt"), hour)
        with self._recorder() as recorder:
            recorder.record(self._event(Path(self.scratch.name) / "b.txt"), hour + dt.timedelta(minutes=10))
        doc = self._bucket_doc(self._buckets()[0])
        counts = sum(row[1] for row in doc["classes"].values())
        self.assertEqual(counts, 2, doc)

    def test_rotation_keeps_completed_buckets(self) -> None:
        hour = FIXED - dt.timedelta(hours=1)
        with self._recorder(limit=20000, slots=2) as recorder:
            recorder.record(self._event(Path(self.scratch.name) / "first.txt"), hour)
            for index in range(200):
                recorder.record(self._event(Path(self.scratch.name) / f"many-{index}.txt"), hour)
        doc = self._bucket_doc(self._buckets()[0])
        counts = sum(row[1] for row in doc["classes"].values())
        self.assertEqual(counts, 201, doc)

    def test_overflow_reports_dropped_paths(self) -> None:
        hour = FIXED - dt.timedelta(hours=1)
        with mock.patch.object(writewatch, "ROLLUP_TOP_PATHS", 2):
            with self._recorder() as recorder:
                for index in range(3):
                    recorder.record(self._event(Path(self.scratch.name) / f"p{index}.txt"), hour)
        doc = self._bucket_doc(self._buckets()[0])
        self.assertEqual(doc["overflow"]["paths"], 1, doc)

    def test_24_hour_window_reports_24_covered_hours(self) -> None:
        first = FIXED.replace(minute=0, second=0, microsecond=0) - dt.timedelta(hours=24)
        total_bytes = 0
        with self._recorder() as recorder:
            for index in range(24):
                hour = (first + dt.timedelta(hours=index)).strftime("%Y-%m-%dT%H")
                payload = {"schema_version": "omp-kit.writewatch-rollup.v1", "hour": hour,
                           "classes": {"agent-home-state": [1000 + index, 2]},
                           "paths": {}, "overflow": {"paths": 0, "bytes": 0, "counts": 0}, "omitted": 0}
                writewatch._replace_named(recorder.directory, f"rollup-{hour}.json",
                                          json.dumps(payload).encode())
                total_bytes += 1000 + index
        result = writewatch.census(self.root, writewatch.DEFAULT_REGISTRY, 25, 20)
        self.assertEqual(result["clearance"], "FULL")
        self.assertEqual(result["rollup_hours"], 24)
        self.assertAlmostEqual(result["covered_hours"], 24.0, places=2)
        self.assertEqual(result["events"], 48)
        row = next(r for r in result["classes"] if r["id"] == "agent-home-state")
        self.assertEqual(row["bytes"], total_bytes)

    def test_require_clearance_gate_returns_5_on_a_partial_window(self) -> None:
        real_now = dt.datetime.now(dt.timezone.utc).replace(minute=0, second=0, microsecond=0)
        first = real_now - dt.timedelta(hours=24)
        with self._recorder() as recorder:
            for index in range(24):
                hour = (first + dt.timedelta(hours=index)).strftime("%Y-%m-%dT%H")
                payload = {"schema_version": "omp-kit.writewatch-rollup.v1", "hour": hour,
                           "classes": {"agent-home-state": [1000, 1]}, "paths": {},
                           "overflow": {"paths": 0, "bytes": 0, "counts": 0}, "omitted": 0}
                writewatch._replace_named(recorder.directory, f"rollup-{hour}.json", json.dumps(payload).encode())
        full = run_bounded([sys.executable, "-B", str(Path(writewatch.__file__)), "--state", str(self.root),
                            "census", "25", "--require-clearance"], timeout=60)
        self.assertEqual(full.returncode, 0, full.text("stderr"))
        partial_root = Path(self.scratch.name) / "partial"
        partial_root.mkdir(mode=0o700)
        with self._recorder() as recorder:
            pass
        partial_root = Path(self.scratch.name) / "partial"
        with writewatch.Recorder(partial_root) as recorder:
            hour = first.strftime("%Y-%m-%dT%H")
            payload = {"schema_version": "omp-kit.writewatch-rollup.v1", "hour": hour,
                       "classes": {"agent-home-state": [1000, 1]}, "paths": {},
                       "overflow": {"paths": 0, "bytes": 0, "counts": 0}, "omitted": 0}
            writewatch._replace_named(recorder.directory, f"rollup-{hour}.json", json.dumps(payload).encode())
        partial = run_bounded([sys.executable, "-B", str(Path(writewatch.__file__)), "--state", str(partial_root),
                               "census", "25", "--require-clearance"], timeout=60)
        self.assertEqual(partial.returncode, 5, partial.text("stderr"))

    def test_failed_bucket_write_keeps_the_session_alive_and_names_the_gap(self) -> None:
        hour = FIXED - dt.timedelta(hours=1)
        with self._recorder() as recorder:
            real = writewatch._replace_named
            calls = {"n": 0}

            def failing(root, name, payload):
                calls["n"] += 1
                raise OSError("ENOSPC")

            with mock.patch.object(writewatch, "_replace_named", failing):
                recorder.record(self._event(Path(self.scratch.name) / "a.txt"), hour)
                recorder.publish(hour)  # must not raise
            self.assertIn("ROLLUP_UNAVAILABLE", recorder.gaps)
            self.assertEqual(calls["n"] > 0, True)
            recorder.publish(hour)  # retry with the real writer
        self.assertEqual(len(self._buckets()), 1)
        doc = self._bucket_doc(self._buckets()[0])
        self.assertEqual(sum(row[1] for row in doc["classes"].values()), 1)

    def test_publish_at_a_new_hour_survives_a_failed_bucket_write(self) -> None:
        # REJECT blocker: the first observation of a new hour arrives through publish(), not record().
        # A failed bucket write there must name ROLLUP_UNAVAILABLE and keep the session alive.
        hour = FIXED.replace(minute=0, second=0, microsecond=0) + dt.timedelta(hours=1)

        def failing(root, name, payload):
            raise OSError("ENOSPC")

        with self._recorder() as recorder:
            with mock.patch.object(writewatch, "_replace_named", failing):
                recorder.publish(hour)  # planted path: would raise OSError before the fix
            self.assertIn("ROLLUP_UNAVAILABLE", recorder.gaps)
            recorder.publish(hour)  # retry with the real writer
        self.assertEqual(len(self._buckets()), 1)

    def test_a_non_numeric_bucket_is_unreadable_not_fatal(self) -> None:
        hour = FIXED.replace(minute=0, second=0, microsecond=0)
        bad = {"schema_version": "omp-kit.writewatch-rollup.v1", "hour": hour.strftime("%Y-%m-%dT%H"),
               "classes": {"agent-home-state": ["not-a-number", 1]}, "paths": {},
               "overflow": {"paths": 0, "bytes": 0, "counts": 0}, "omitted": 0}
        with self._recorder() as recorder:
            writewatch._replace_named(recorder.directory, f"rollup-{hour.strftime('%Y-%m-%dT%H')}.json",
                                      json.dumps(bad).encode())
            recorder.publish(hour)  # must not raise on the malformed bucket it is about to overwrite
            self.assertIn("ROLLUP_UNAVAILABLE", recorder.gaps)

    def test_bucket_byte_cap_bounds_paths_while_class_total_stays_exact(self) -> None:
        hour = FIXED - dt.timedelta(hours=1)
        with mock.patch.object(writewatch, "ROLLUP_BUCKET_BYTES", 2048):
            with self._recorder() as recorder:
                for index in range(60):
                    name = "x" * 90 + f"-{index:02d}.txt"
                    recorder.record(self._event(Path(self.scratch.name) / name), hour)
        name = self._buckets()[0]
        doc = self._bucket_doc(name)
        self.assertGreater(doc["overflow"]["paths"], 0, doc["overflow"])
        self.assertLessEqual((self.root / name).stat().st_size, 4096, (self.root / name).stat().st_size)
        class_total = sum(row[1] for row in doc["classes"].values())
        self.assertEqual(class_total, 60)

    def test_quiet_hours_are_bucketed_and_a_missing_hour_is_a_gap(self) -> None:
        base = FIXED.replace(minute=0, second=0, microsecond=0)
        with self._recorder() as recorder:
            recorder.publish(base - dt.timedelta(hours=3))
            # hour -2 never observed (recorder down); hour -1 observed with events
            recorder.record(self._event(Path(self.scratch.name) / "late.txt"),
                            base - dt.timedelta(hours=1))
            recorder.publish(base)
        result = writewatch.census(self.root, writewatch.DEFAULT_REGISTRY, 4, 20)
        self.assertEqual(result["rollup_hours"], 2, result["rollup_hours"])
        self.assertEqual(result["rollup_gap_hours"], 1.0, result["rollup_gap_hours"])
        self.assertAlmostEqual(result["covered_hours"], 2.0, places=2)

    def test_unreadable_bucket_is_counted_not_fatal(self) -> None:
        hour = FIXED - dt.timedelta(hours=1)
        with self._recorder() as recorder:
            recorder.record(self._event(Path(self.scratch.name) / "good.txt"), hour)
        bad = self.root / "rollup-2026-12-16T10.json"
        bad.write_text("{}")
        os.chmod(bad, 0o644)
        result = writewatch.census(self.root, writewatch.DEFAULT_REGISTRY, 6, 20)
        self.assertEqual(result["rollup_unreadable"], 1, result["rollup_unreadable"])
        self.assertEqual(result["rollup_hours"], 1)

    def test_rollup_stays_within_its_cap(self) -> None:
        with self._recorder() as recorder:
            recorder.record(self._event(Path(self.scratch.name) / "seed.txt"), FIXED - dt.timedelta(hours=1))
            for index in range(60):
                name = f"rollup-2026-12-{(index % 28) + 1:02d}T{index % 24:02d}.json"
                writewatch._replace_named(recorder.directory, name, b'{"schema_version":"omp-kit.writewatch-rollup.v1","hour":"x"}')
            recorder._rollup_prune()
            names = self._buckets()
        self.assertLessEqual(len(names), writewatch.ROLLUP_HOURS, names)


CASES = {
    "rollup totals equal class totals": RollupTest.test_rollup_totals_equal_class_totals,
    "restart keeps completed buckets": RollupTest.test_restart_keeps_completed_buckets,
    "rotation keeps completed buckets": RollupTest.test_rotation_keeps_completed_buckets,
    "overflow reports dropped paths": RollupTest.test_overflow_reports_dropped_paths,
    "rollup stays within its cap": RollupTest.test_rollup_stays_within_its_cap,
}

if __name__ == "__main__":
    if len(sys.argv) > 1:
        case = CASES.get(sys.argv[1])
        if case is None:
            print(f"unknown case: {sys.argv[1]}; known: {sorted(CASES)}", file=sys.stderr)
            raise SystemExit(2)
        suite = unittest.TestSuite([RollupTest(case.__name__)])
        result = unittest.TextTestRunner(verbosity=2).run(suite)
        raise SystemExit(0 if result.wasSuccessful() else 1)
    unittest.main()

#!/usr/bin/env python3
"""Conformance tests for the write census in scripts/writewatch.py (WRITECENSUS1).

The census answers one question from the observed write stream: which declared
producer class each path belongs to, what is over budget, and what is left over.
The cases below use fixture slots and a fixture registry so the verdict does not
depend on this machine's live state.

The first four cases are the review's blocking findings, each pinned by a case:
F1 the newest row for a path must win even when it sits in a lower-index slot;
F2 a row 12 h old, filed yesterday, must still be inside a 24 h window;
F3 the covered span is reported rather than assumed from the window asked for;
F4 a residual class (`declared: false`) must not silence the undeclared verdict.
"""
from __future__ import annotations

import datetime as dt
import importlib.util
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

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
from pysafe import run_bounded  # noqa: E402  (cancel-safe spawn: own process group, stdin DEVNULL, hard deadline)

REGISTRY = {
    "schema_version": "omp-kit.writewatch-producers.v1",
    "undeclared_budget_bytes": 1000,
    "classes": [
        {"id": "repo-worktree", "owner": "seat", "lifecycle": "land-or-discard",
         "budget_bytes": None, "rules": ["/work/"]},
        {"id": "kit-state", "owner": "omp-kit", "lifecycle": "pruned",
         "budget_bytes": 10_000, "rules": ["/state/omp-kit/"]},
        {"id": "home-other", "owner": "unowned (home)", "lifecycle": "reported",
         "budget_bytes": None, "declared": False, "rules": ["/home/"]},
    ],
}


def _stamp(hours_ago: float) -> str:
    return (dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=hours_ago)).isoformat()


class CensusFixture(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._scratch = owned_tmp("writecensus")
        cls.owned = Path(os.path.realpath(cls._scratch.__enter__()))

    @classmethod
    def tearDownClass(cls) -> None:
        cls._scratch.__exit__(None, None, None)

    def setUp(self) -> None:
        self.dir = self.owned / self._testMethodName
        self.dir.mkdir()
        self.slots = self.dir / "bounded-v1"
        self.slots.mkdir(mode=0o700)
        os.chmod(self.slots, 0o700)
        self.registry = self.dir / "registry.json"
        self.registry.write_text(json.dumps(REGISTRY), "utf-8")
        self.legacy = self.dir / "legacy"
        self.legacy.mkdir()

    def _census(self, hours: float = 24.0):
        return writewatch.census(self.slots, self.registry, hours, 5, self.legacy)

    def _write(self, name: str, rows: list[tuple[str, int, str]], where: Path | None = None) -> None:
        body = "".join(f"{when}\t{size}\tCreated,Updated\t{path}\n" for when, size, path in rows)
        target = (where or self.slots) / name
        target.write_text(body, "utf-8")
        os.chmod(target, 0o600)

    def _rows(self, rows: list[tuple[int, str]]) -> None:
        self._write("slot-0.tsv", [(_stamp(0.1), size, path) for size, path in rows])


class CensusTest(CensusFixture):
    def test_declared_paths_are_ok(self) -> None:
        self._rows([(500, "/work/checkout/src/a.ts"), (700, "/state/omp-kit/write-ledger/x.jsonl")])
        result = self._census()
        self.assertEqual(result["state"], "OK")
        self.assertEqual(result["undeclared_bytes"], 0)
        ids = {row["id"]: row for row in result["classes"]}
        self.assertEqual(ids["repo-worktree"]["bytes"], 500)
        self.assertEqual(ids["kit-state"]["bytes"], 700)

    def test_newest_row_wins_even_from_a_lower_slot(self) -> None:
        # F1: slot order is not time order. The newer row sits in slot-0 and the stale one in slot-1.
        self._write("slot-0.tsv", [(_stamp(1), 5000, "/private/x/held")])
        self._write("slot-1.tsv", [(_stamp(20), 5, "/private/x/held")])
        result = self._census()
        self.assertEqual(result["undeclared_bytes"], 5000)
        self.assertEqual(result["state"], "UNDECLARED")

    def test_yesterday_row_inside_the_window_is_read(self) -> None:
        # F2: a 12 h old row filed in yesterday's day-file is inside a 24 h window.
        yesterday = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=1)).date().isoformat()
        self._write(f"{yesterday}.tsv", [(_stamp(12), 5000, "/private/x/yesterday")], where=self.legacy)
        result = self._census(24.0)
        self.assertGreaterEqual(result["events"], 1)
        self.assertEqual(result["undeclared_bytes"], 5000)

    def test_covered_span_is_reported(self) -> None:
        # F3: the window asked for is not the window read.
        self._rows([(500, "/work/a.ts")])
        result = self._census(24.0)
        self.assertIsNotNone(result["covered_from"])
        self.assertLessEqual(result["covered_hours"], 0.5)
        self.assertEqual(result["window_hours"], 24.0)

    def test_residual_class_does_not_silence_undeclared(self) -> None:
        # F4: `declared: false` labels the path but its bytes still count as undeclared.
        self._rows([(5000, "/home/somebody/thing.log")])
        result = self._census()
        self.assertEqual(result["undeclared_bytes"], 5000)
        self.assertEqual(result["state"], "UNDECLARED")

    def test_residual_class_budget_still_fires(self) -> None:
        # A residual class is counted as undeclared AND keeps the budget its producer table declares.
        grown = dict(REGISTRY)
        grown["classes"] = [dict(entry) for entry in REGISTRY["classes"]]
        grown["classes"][2] = dict(grown["classes"][2], budget_bytes=1000)
        self.registry.write_text(json.dumps(grown), "utf-8")
        self._rows([(5000, "/home/somebody/thing.log")])
        over_undeclared = self._census()
        self.assertEqual(over_undeclared["state"], "UNDECLARED")
        self.assertIn("home-other", over_undeclared["over_budget"])
        # Under the undeclared budget the class's own budget is the only thing that can fire.
        grown["undeclared_budget_bytes"] = 10_000
        self.registry.write_text(json.dumps(grown), "utf-8")
        over_class = self._census()
        self.assertEqual(over_class["state"], "OVER_BUDGET")
        self.assertEqual(over_class["over_budget"], ["home-other"])
        row = next(r for r in over_class["classes"] if r["id"] == "home-other")
        self.assertTrue(row["counts_as_undeclared"])
        self.assertEqual(row["budget_bytes"], 1000)

    def test_undeclared_over_budget_is_flagged_and_named(self) -> None:
        self._rows([(500, "/work/checkout/src/a.ts"), (5000, "/private/var/folders/T/xcrun_db")])
        result = self._census()
        self.assertEqual(result["state"], "UNDECLARED")
        self.assertEqual(result["undeclared_paths"], 1)
        self.assertEqual(result["top"][0]["path"], "/private/var/folders/T/xcrun_db")

    def test_declaring_the_path_restores_ok(self) -> None:
        self._rows([(5000, "/private/var/folders/T/xcrun_db")])
        before = self._census()
        self.assertEqual(before["state"], "UNDECLARED")
        grown = dict(REGISTRY)
        grown["classes"] = REGISTRY["classes"] + [
            {"id": "system-temp", "owner": "per-process TMPDIR", "lifecycle": "ephemeral",
             "budget_bytes": None, "rules": ["/private/var/folders/"]}]
        self.registry.write_text(json.dumps(grown), "utf-8")
        after = self._census()
        self.assertEqual(after["state"], "OK")
        self.assertEqual(after["undeclared_bytes"], 0)

    def test_class_over_budget_is_over_budget(self) -> None:
        self._rows([(20_000, "/state/omp-kit/pipeline/big.log")])
        result = self._census()
        self.assertEqual(result["state"], "OVER_BUDGET")
        self.assertEqual(result["over_budget"], ["kit-state"])

    def test_volume_over_budget_is_over_volume(self) -> None:
        # One 4 KB file rewritten 300 times: held bytes are small, write volume is 1.2 MB.
        self._write("slot-0.tsv", [(_stamp(0.1), 4096, "/work/checkout/src/hot.ts")] * 300)
        grown = dict(REGISTRY)
        grown["classes"] = [dict(entry) for entry in REGISTRY["classes"]]
        grown["classes"][0]["volume_budget_bytes"] = 100_000
        self.registry.write_text(json.dumps(grown), "utf-8")
        result = self._census()
        self.assertEqual(result["state"], "OVER_VOLUME")
        self.assertEqual(result["over_volume"], ["repo-worktree"])
        row = next(r for r in result["classes"] if r["id"] == "repo-worktree")
        self.assertEqual(row["bytes"], 4096)
        self.assertEqual(row["volume"], 300 * 4096)

    def _cli(self):
        script = str(ROOT / "scripts" / "writewatch.py")
        return run_bounded([sys.executable, "-B", script, "--state", str(self.slots), "census", "24",
                            "--registry", str(self.registry), "--legacy", str(self.legacy), "--json"], 120)

    def test_cli_return_codes_match_the_verdict(self) -> None:
        # Every verdict must be reachable from the CLI, not only from the function.
        cases = [([], 0), ([(5000, "/private/x/orphan")], 3),
                 ([(20_000, "/state/omp-kit/big.log")], 4)]
        volreg = dict(REGISTRY)
        volreg["classes"] = [dict(entry) for entry in REGISTRY["classes"]]
        volreg["classes"][0]["volume_budget_bytes"] = 1000
        for rows, expected in cases:
            if rows:
                self._rows(rows)
            done = self._cli()
            self.assertEqual(done.returncode, expected, done.stderr.decode())
            self.assertEqual(json.loads(done.stdout.decode())["state"],
                             {0: "OK", 3: "UNDECLARED", 4: "OVER_BUDGET"}[expected])
        self.registry.write_text(json.dumps(volreg), "utf-8")
        self._write("slot-0.tsv", [(_stamp(0.1), 4096, "/work/hot.ts")] * 300)
        done = self._cli()
        self.assertEqual(done.returncode, 4, done.stderr.decode())
        self.assertEqual(json.loads(done.stdout.decode())["state"], "OVER_VOLUME")

    def test_top_reports_the_newest_row_not_the_last_file_read(self) -> None:
        # `top` reads today then yesterday, so an unconditional overwrite lets yesterday win.
        import contextlib
        import io
        today = dt.datetime.now(dt.timezone.utc)
        yesterday = today - dt.timedelta(days=1)
        (self.legacy / f"{today.date().isoformat()}.tsv").write_text(
            f"{today.isoformat()}\t5000000000\tUpdated\t/work/big.tsv\n", "utf-8")
        (self.legacy / f"{yesterday.date().isoformat()}.tsv").write_text(
            f"{yesterday.isoformat()}\t1000\tUpdated\t/work/big.tsv\n", "utf-8")
        printed = io.StringIO()
        # A 48 h window keeps both rows: at 24 h the yesterday row is filtered out by the window
        # itself and the ordering defect cannot show (the first version of this test proved that).
        with contextlib.redirect_stdout(printed):
            writewatch.legacy_top(48.0, 3, self.legacy)
        self.assertIn("5.000 GB", printed.getvalue())
        self.assertNotIn("0.000 GB", printed.getvalue())


class VolumeTest(CensusFixture):
    def test_external_scope_rejects_ambiguous_or_unbudgeted_declarations(self) -> None:
        valid = {"id": "archive", "owner": "archiver", "budget_bytes": 500,
                 "mount": "/Volumes/Examples", "directory": "archive/v2",
                 "uuid": "1fd185da-c5bc-4712-b231-af1f7c679823"}
        for bad in ({"budget_bytes": 0}, {"owner": ""}, {"directory": "../other"},
                    {"directory": "/tmp"}, {"mount": "/Volumes"}, {"mount": "/Volumes/../tmp"},
                    {"uuid": "not-a-uuid"}, {"id": "kit-state"}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.registry.write_text(json.dumps(dict(REGISTRY, volumes=[dict(valid, **bad)])))
                self._census()

    def test_unenrolled_and_missing_mount_never_silence_unknown_paths(self) -> None:
        self._rows([(6000, "/Volumes/AbsentForCensus/archive/a")])
        self.assertEqual(self._census()["volume_scope"]["state"], "NOT_ENROLLED")
        declaration = {"id": "archive", "owner": "archive", "budget_bytes": 500,
                       "mount": "/Volumes/AbsentForCensus", "directory": "archive",
                       "uuid": "1fd185da-c5bc-4712-b231-af1f7c679823"}
        self.registry.write_text(json.dumps(dict(REGISTRY, volumes=[declaration])))
        result = self._census()
        self.assertEqual(result["volume_scope"]["state"], "UNVERIFIED")
        self.assertEqual(result["undeclared_bytes"], 6000)
        self.assertEqual(result["state"], "UNDECLARED")


class ArchiveOutputTest(CensusFixture):
    def test_archive_counts_real_output_once_and_rejects_torn_tail(self) -> None:
        declaration = {"mount": "/Volumes/Example", "directory": "archive/v2",
                       "uuid": "1fd185da-c5bc-4712-b231-af1f7c679823"}
        event = {"cmd": "run", "dry_run": False, "ts": 99, "bytes_out": 4200, "outcome": "partial",
                 "root": "/Volumes/Example/archive", "volume_uuid": declaration["uuid"]}
        rows = [event, event, dict(event, ts=2), dict(event, dry_run=True, ts=98),
                dict(event, ts=97, volume_uuid="other"), dict(event, ts=101)]
        runs = self.dir / "runs.jsonl"
        runs.write_text("".join(json.dumps(row) + "\n" for row in rows))
        with patch.object(writewatch, "_open_sample", side_effect=lambda _: os.open(self.dir, os.O_RDONLY)):
            self.assertEqual(writewatch._archive_output(declaration, 95, 100),
                             {"runs": 1, "bytes_out": 4200, "tail_limited": False,
                              "ambiguous_timestamp": True})
            with runs.open("a") as handle:
                handle.write("{")
            with self.assertRaises(ValueError):
                writewatch._archive_output(declaration, 95, 100)

    def test_same_clock_tick_is_not_a_run_identity(self) -> None:
        entry = {"id": "archive", "source": "archive-v2", "mount": "/Volumes/Example",
                 "directory": "archive/v2", "owner": "archive", "budget_bytes": 10000000,
                 "volume_budget_bytes": 1000, "uuid": "1fd185da-c5bc-4712-b231-af1f7c679823"}
        self.registry.write_text(json.dumps(dict(REGISTRY, volumes=[entry])))
        now = dt.datetime.now(dt.timezone.utc)
        event = {"cmd": "run", "dry_run": False, "ts": now.timestamp() - 5, "bytes_out": 600,
                 "outcome": "partial", "root": "/Volumes/Example/archive", "volume_uuid": entry["uuid"]}
        runs = self.dir / "runs.jsonl"
        with patch.object(writewatch, "_open_sample", side_effect=lambda _: os.open(self.dir, os.O_RDONLY)), \
                writewatch.Recorder(self.slots) as recorder:
            recorder.start_sampling([entry])
            for other, minimum, state, ambiguous in (
                    (dict(event, outcome="ok"), 600, "UNVERIFIED", True),
                    (event, 600, "UNVERIFIED", True),
                    (dict(event, bytes_out=1100), 1100, "OVER_VOLUME", True),
                    (dict(event, ts=event["ts"] - 1), 1200, "OVER_VOLUME", False),
                    (dict(event, dry_run=True), 600, "OK", False)):
                with self.subTest(other=other):
                    runs.write_text(json.dumps(event) + "\n" + json.dumps(other) + "\n")
                    recorder.heartbeat(now)
                    result = self._census(1)
                    self.assertEqual(result["state"], state)
                    self.assertEqual(result["classes"][0]["volume"], minimum)
                    self.assertIs(result["classes"][0]["archive_output"]["ambiguous_timestamp"], ambiguous)

    def test_bounded_archive_output_cannot_hide_an_overage(self) -> None:
        entry = {"id": "archive", "source": "archive-v2", "mount": "/Volumes/Example",
                 "directory": "archive/v2", "owner": "archive", "budget_bytes": 10000000,
                 "volume_budget_bytes": 1000, "uuid": "1fd185da-c5bc-4712-b231-af1f7c679823"}
        self.registry.write_text(json.dumps(dict(REGISTRY, volumes=[entry])))
        now = dt.datetime.now(dt.timezone.utc)
        event = {"cmd": "run", "dry_run": False, "ts": now.timestamp() - 5, "bytes_out": 400,
                 "root": "/Volumes/Example/archive", "volume_uuid": entry["uuid"]}
        runs = self.dir / "runs.jsonl"
        with patch.object(writewatch, "_open_sample", side_effect=lambda _: os.open(self.dir, os.O_RDONLY)), \
                writewatch.Recorder(self.slots) as recorder:
            recorder.start_sampling([entry])
            # The one-hour query maps the producer clock interval [100, 200] to UTC.
            def line(tick, size):
                return json.dumps(dict(event, ts=now.timestamp() - (200 - tick) * 36,
                                       bytes_out=size, padding="a" * 1000)) + "\n"

            for first, middle, last_size, full_total, full_state, clipped_state in (
                    (150, 90, 400, 2400, "OVER_VOLUME", "UNVERIFIED"),
                    (80, 90, 400, 400, "OK", "UNVERIFIED"),
                    (140, 150, 400, 2400, "OVER_VOLUME", "UNVERIFIED"),
                    (140, 150, 1500, 3500, "OVER_VOLUME", "OVER_VOLUME")):
                with self.subTest(first=first, middle=middle, last_size=last_size):
                    tail = line(middle, 0) + line(190, last_size)
                    runs.write_text(line(first, 2000) + tail)
                    recorder.heartbeat(now)
                    full = self._census(1)
                    self.assertEqual(full["state"], full_state)
                    self.assertEqual(full["classes"][0]["volume"], full_total)
                    with patch.object(writewatch, "READ_BYTES", len(tail.encode()) + 5):
                        clipped = self._census(1)
                    self.assertEqual(clipped["state"], clipped_state)
                    self.assertEqual(clipped["classes"][0]["volume"], last_size)
                    self.assertTrue(clipped["classes"][0]["archive_output"]["tail_limited"])


class SampleReceiptTest(CensusFixture):
    def test_sampler_records_changes_without_recursing_or_following_links(self) -> None:
        folder = self.dir / "leaf"
        folder.mkdir()
        (folder / "old").write_bytes(b"x")
        (folder / "nested").mkdir()
        (folder / "link").symlink_to(self.registry)
        descriptor = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
        try:
            before = writewatch._sample_files(descriptor)
            (folder / "new").write_bytes(b"y" * 1024)
            (folder / "nested" / "unobserved").write_bytes(b"z")
            (folder / "old").unlink()
            after = writewatch._sample_files(descriptor)
            self.assertEqual(set(before), {"old"})
            self.assertEqual(set(after), {"new"})
            self.assertEqual(after["new"].st_size, 1024)
            os.link(folder / "new", folder / "alias")
            metrics = writewatch._private_sample(descriptor, writewatch._sample_files(descriptor))
            self.assertEqual(metrics["unknown_files"], 2)
            self.assertEqual(metrics["known_private_bytes"], 0)
            with self.assertRaises(OverflowError):
                writewatch._sample_files(descriptor, limit=1)
        finally:
            os.close(descriptor)

    def test_sampled_scope_never_relabels_rows_from_another_mount(self) -> None:
        declaration = {"id": "test-sample", "owner": "probe", "budget_bytes": 500,
                       "mount": "/Volumes/Disk", "directory": "leaf",
                       "uuid": "1fd185da-c5bc-4712-b231-af1f7c679823"}
        self.registry.write_text(json.dumps(dict(REGISTRY, volumes=[declaration])))
        when = dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
        with writewatch.Recorder(self.slots) as recorder:
            scope = writewatch.VolumeSampler([declaration])
            recorder.volume_sampler = scope
            with patch.object(writewatch, "_open_sample") as probe:
                def opened(entry):
                    return os.open(self.dir, os.O_RDONLY | os.O_DIRECTORY)
                probe.side_effect = opened
                scope.observe(recorder, when)
                target = self.dir / "new"
                target.write_bytes(b"y" * 8192)
                scope.observe(recorder, when)
                recorder.publish(when)
                result = self._census()
                self.assertEqual(result["volume_scope"]["state"], "SAMPLED")
                self.assertEqual(result["over_budget"], ["test-sample"])
                self.assertEqual(result["classes"][0]["volume"], target.stat().st_blocks * 512)
                self.assertEqual(result["classes"][0]["bytes"],
                                 sum(p.stat().st_blocks * 512 for p in self.dir.iterdir() if p.is_file()))
                self.assertIn("VOLUME_SAMPLED", writewatch.coverage(self.slots, when)["gaps"])
                slot = self.slots / "slot-0.tsv"
                original = slot.read_bytes()
                self.assertIn(b"/new", original)
                inode = slot.stat().st_ino
                slot.write_bytes(original.replace(b"/new", b"/bad"))
                self.assertEqual(slot.stat().st_ino, inode)
                self.assertEqual(self._census()["volume_scope"]["state"], "UNVERIFIED")
                slot.write_bytes(original)
                # A matching path is insufficient: a later deployment cannot adopt a prior generation.
                replacement = writewatch.VolumeSampler([declaration])
                recorder.volume_sampler = replacement
                replacement.observe(recorder, when)
                recorder.publish(when)
                next_result = self._census()
                self.assertGreater(next_result["undeclared_bytes"], 500)
                self.assertEqual(next(row for row in next_result["classes"] if row["id"] == "test-sample")["volume"], 0)
                recorder.volume_sampler = scope
                probe.side_effect = OSError("wrong device")
                changed = self._census()
                self.assertEqual(changed["volume_scope"]["state"], "UNVERIFIED")
                self.assertGreater(changed["undeclared_bytes"], 500)
                scope.observe(recorder, when)
                recorder.publish(when)
                probe.side_effect = opened
                self.assertEqual(self._census()["volume_scope"]["state"], "UNVERIFIED")
                self.assertIn("VOLUME_UNAVAILABLE", writewatch.coverage(self.slots, when)["gaps"])

    def test_unsupported_registry_schema_is_refused(self) -> None:
        self.registry.write_text(json.dumps({"schema_version": "nope", "classes": []}), "utf-8")
        with self.assertRaises(ValueError):
            self._census()


if __name__ == "__main__":
    unittest.main(verbosity=2)

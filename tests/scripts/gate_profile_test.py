#!/usr/bin/env python3
"""GATESPEED1: measured spans stay distinct from unrecorded wait/setup/run time."""
from __future__ import annotations

import hashlib
import json
import os
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PROFILE_SCRIPT = str(ROOT / "scripts/gate_profile.py")
sys.path.insert(0, str(ROOT / "scripts"))
import gate_profile
from kitlib_jsonl import append_jsonl
from kitlib_run import run
from kitlib_tmp import owned_tmp


def observation(kind: str, number: int, wall: int = 1000, **changes) -> dict:
    record = {
        "ts": f"2026-11-01T00:00:{number:02d}Z",
        "recorded_at": f"2026-11-01T00:00:{number:02d}Z",
        "rc": 0,
        "verdict": "PASS",
        "timing": {"wall_ms": wall},
        "evidence": {"complete": True, "files": []},
    }
    record.update(changes)
    return {"kind": kind, "source": f"{kind}-{number}", "integrity": "VALID", "record": record}


class GateProfileTests(unittest.TestCase):
    def test_latest_selection_keeps_red_and_never_selects_only_green(self):
        records = [observation("push", i) for i in range(1, 5)]
        records[-1]["record"]["rc"] = 1
        report = gate_profile.summarize(records, 2)
        self.assertEqual([row["source"] for row in report["runs"]], ["push-4", "push-3"])
        self.assertEqual(report["runs"][0]["rc"], 1)

    def test_unrecorded_phases_remain_unknown_not_zero_or_elapsed(self):
        report = gate_profile.summarize([observation("push", 1)], 1)
        run = report["runs"][0]
        self.assertEqual(run["wall_s"], 1)
        self.assertIsNone(run["wait_s"])
        self.assertIsNone(run["setup_s"])
        self.assertIsNone(run["run_s"])
        self.assertEqual(report["status"], "PARTIAL")

    def test_zero_file_count_does_not_hide_missing_stage_phases(self):
        for file_count in (0, False, "0"):
            with self.subTest(file_count=file_count):
                records = [
                    observation("push", 1, timing={"wall_ms": 1500, "stages": {
                        "shell": {"wall_ms": 1000, "file_count": file_count,
                                  "phase_basis": "per-file-sum"},
                    }}, evidence={"complete": True, "files": [
                        {"path": "tests/a.sh", "complete": True, "wall_ms": 1000,
                         "wait_ms": 0, "setup_ms": 200, "run_ms": 800,
                         "phase_basis": "stage-queue+exec-marker"},
                    ]}),
                    observation("full", 1, timing={"wall_ms": 1500, "stages": {
                        "shell": {"wall_ms": 1000, "file_count": file_count,
                                  "phase_basis": "per-file-sum"},
                    }}, evidence={"complete": True, "files": [
                        {"path": "tests/a.sh", "complete": True, "wall_ms": 1000,
                         "wait_ms": 0, "setup_ms": 200, "run_ms": 800,
                         "phase_basis": "stage-queue+exec-marker"},
                    ]}),
                ]
                report = gate_profile.summarize(records, 1)
                self.assertEqual(report["status"], "PARTIAL")


    def test_empty_file_rows_keep_profile_partial(self):
        phase = {"wall_ms": 1000, "wait_ms": 0, "setup_ms": 200, "run_ms": 800,
                 "phase_basis": "per-file-sum"}
        records = [
            observation(kind, 1, timing={"wall_ms": 1500, "stages": {"shell": phase}},
                        evidence={"complete": True, "files": []})
            for kind in ("push", "full")
        ]
        self.assertEqual(gate_profile.summarize(records, 1)["status"], "PARTIAL")

    def test_missing_phase_basis_is_unknown_without_issue(self):
        phase = {"wall_ms": 1000, "wait_ms": 0, "setup_ms": 200, "run_ms": 800}
        records = [
            observation(kind, 1, timing={"wall_ms": 1500, "stages": {"shell": phase}},
                        evidence={"complete": True, "files": [
                            {"path": "tests/a.sh", "complete": True, **phase},
                        ]})
            for kind in ("push", "full")
        ]
        report = gate_profile.summarize(records, 1)
        self.assertEqual(report["status"], "PARTIAL")
        self.assertEqual(report["issues"], [])


    def test_inferred_stage_basis_keeps_profile_partial(self):
        phase = {"wall_ms": 1000, "wait_ms": 0, "setup_ms": 200, "run_ms": 800}
        records = [
            observation(kind, 1, timing={"wall_ms": 1500, "stages": {
                "shell": {**phase, "phase_basis": "elapsed-minus-inferred"},
            }}, evidence={"complete": True, "files": [
                {"path": "tests/a.sh", "complete": True, **phase,
                 "phase_basis": "stage-queue+exec-marker"},
            ]})
            for kind in ("push", "full")
        ]
        report = gate_profile.summarize(records, 1)
        self.assertEqual(report["status"], "PARTIAL")
        self.assertIn("STAGE_PHASE_BASIS_INVALID", {issue["code"] for issue in report["issues"]})

    def test_inferred_file_basis_keeps_profile_partial(self):
        phase = {"wall_ms": 1000, "wait_ms": 0, "setup_ms": 200, "run_ms": 800}
        records = [
            observation(kind, 1, timing={"wall_ms": 1500, "stages": {
                "shell": {**phase, "phase_basis": "per-file-sum"},
            }}, evidence={"complete": True, "files": [
                {"path": "tests/a.sh", "complete": True, **phase,
                 "phase_basis": "elapsed-minus-inferred"},
            ]})
            for kind in ("push", "full")
        ]
        report = gate_profile.summarize(records, 1)
        self.assertEqual(report["status"], "PARTIAL")
        self.assertIn("FILE_PHASE_BASIS_INVALID", {issue["code"] for issue in report["issues"]})


    def test_explicit_stage_and_file_phases_complete_without_top_level_phase_claims(self):
        phase = {"wall_ms": 1000, "wait_ms": 0, "setup_ms": 200, "run_ms": 800}
        stage = {**phase, "phase_basis": "per-file-sum"}
        file = {**phase, "phase_basis": "stage-queue+exec-marker"}
        records = [
            observation("push", 1, timing={"wall_ms": 1500, "stages": {"shell": stage}},
                        evidence={"complete": True, "files": [
                            {"path": "tests/a.sh", "complete": True, **file},
                        ]}),
            observation("full", 1, timing={"wall_ms": 1500, "stages": {"shell": stage}},
                        evidence={"complete": True, "files": [
                            {"path": "tests/a.sh", "complete": True, **file},
                        ]}),
        ]
        report = gate_profile.summarize(records, 1)
        self.assertEqual(report["status"], "COMPLETE")
        self.assertEqual(report["phase_scope"], "stages-and-files")
        for run in report["runs"]:
            self.assertEqual((run["wait_s"], run["setup_s"], run["run_s"]), (None, None, None))
            self.assertEqual((run["stages"][0]["wait_s"], run["stages"][0]["setup_s"],
                              run["stages"][0]["run_s"]), (0, .2, .8))
        file = report["file_hotspots"][0]
        self.assertEqual((file["wait_s"], file["setup_s"], file["run_s"]), (0, .2, .8))

    def test_overlapping_stage_envelopes_are_not_summed_as_wall(self):
        timing = {"wall_ms": 10000, "stages": {
            "focused": {"wall_ms": 8000}, "bun": {"wall_ms": 7000}, "sh": {"wall_ms": 6000},
        }}
        report = gate_profile.summarize([observation("push", 1, timing=timing)], 1)
        self.assertEqual(report["runs"][0]["wall_s"], 10)
        self.assertEqual({x["name"]: x["wall_s"] for x in report["runs"][0]["stages"]},
                         {"focused": 8, "bun": 7, "sh": 6})

    def test_file_hotspots_use_median_and_keep_push_and_full_separate(self):
        records = []
        for kind, times in (("push", (100, 900, 200)), ("full", (8000, 6000, 7000))):
            for number, elapsed in enumerate(times, 1):
                records.append(observation(kind, number, evidence={"complete": True, "files": [
                    {"path": "tests/slow.test.sh", "runner": "sh", "elapsed_ms": elapsed},
                    {"path": "tests/fast.test.sh", "runner": "sh", "elapsed_ms": 10},
                ]}))
        report = gate_profile.summarize(records, 3)
        slow = {x["kind"]: x for x in report["file_hotspots"] if x["path"] == "tests/slow.test.sh"}
        self.assertEqual(slow["push"]["wall_s"], .2)
        self.assertEqual(slow["full"]["wall_s"], 7)
        self.assertEqual(slow["push"]["samples"], 3)
        self.assertIsNone(slow["push"]["setup_s"])

    def test_native_bun_file_timing_is_not_pure_test_execution(self):
        report = gate_profile.summarize([observation("push", 1, evidence={"complete": True, "files": [
            {"path": "tests/a.test.ts", "runner": "bun", "elapsed_ms": 1200, "native_timing_ms": 1000},
        ]})], 1)
        row = report["file_hotspots"][0]
        self.assertEqual(row["native_file_s"], 1)
        self.assertIsNone(row["run_s"])
        self.assertIsNone(row["setup_s"])

    def test_invalid_integrity_is_visible_but_never_ranked_as_a_hotspot(self):
        bad = observation("full", 2, evidence={"files": [{"path": "bad", "elapsed_ms": 999999}]})
        bad["integrity"] = "INVALID"
        report = gate_profile.summarize([observation("full", 1), bad], 2)
        self.assertEqual(report["runs"][0]["integrity"], "INVALID")
        self.assertEqual(report["file_hotspots"], [])
        self.assertEqual(report["status"], "PARTIAL")

    def test_reports_never_emit_recorded_commands_or_native_output(self):
        record = observation("push", 1, evidence={"complete": True, "files": [
            {"path": "tests/a", "elapsed_ms": 10, "command": ["secret-canary"]},
        ]}, native_output="secret-canary")
        self.assertNotIn("secret-canary", str(gate_profile.summarize([record], 1)))

    def test_missing_wall_cannot_make_explicit_phases_complete(self):
        timing = {"wait_ms": 0, "setup_ms": 200, "run_ms": 800}
        report = gate_profile.summarize([
            observation("push", 1, timing=timing), observation("full", 1, timing=timing),
        ], 1)
        self.assertEqual(report["status"], "PARTIAL")

    def test_incomplete_file_remains_a_partial_profile(self):
        timing = {"wall_ms": 1000, "wait_ms": 0, "setup_ms": 200, "run_ms": 800}
        files = [{**timing, "path": "tests/a", "complete": False}]
        report = gate_profile.summarize([
            observation("push", 1, timing=timing, evidence={"complete": True, "files": files}),
            observation("full", 1, timing=timing),
        ], 1)
        self.assertEqual(report["status"], "PARTIAL")
        self.assertEqual(report["file_hotspots"][0]["incomplete_samples"], 1)

    def test_malformed_stage_container_is_visible_not_a_traceback(self):
        report = gate_profile.summarize([
            observation("push", 1, timing={"wall_ms": 1000, "stages": ["invalid"]}),
        ], 1)
        self.assertEqual(report["status"], "PARTIAL")
        self.assertIn("STAGE_TIMING_INVALID", [x["code"] for x in report["issues"]])

    def test_cli_uses_explicit_data_repo_and_keeps_missing_full_history_partial(self):
        with owned_tmp("gate-profile-cli") as directory:
            base = Path(directory)
            repo = base / "data"
            repo.mkdir()
            env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": directory,
                   "TMPDIR": directory, "XDG_STATE_HOME": str(base / "state"),
                   "FULL_SUITE_VERDICT_CACHE_DIR": str(base / "empty-store"),
                   "PYTHONDONTWRITEBYTECODE": "1"}
            init = run(["git", "init", "-q", "--template=", str(repo)],
                       cwd=ROOT, env=env, deadline_s=15)
            self.assertEqual(init.rc, 0, init.stderr.decode())
            ledger = repo / ".git/omp-kit/fresh-gate-runs.jsonl"
            ledger.parent.mkdir()
            value = observation("push", 1, timing={
                "wall_ms": 1000, "wait_ms": 0, "setup_ms": 200, "run_ms": 800,
            })["record"]
            append_jsonl(str(ledger), lambda _: value, deadline_s=5, state_dir=str(base / "locks"))
            cache = base / "empty-store"
            cache.mkdir()
            (cache / "inflight.running.123.log.files.123.json").write_text("{", encoding="utf-8")
            result = run([sys.executable, PROFILE_SCRIPT, "--repo", str(repo), "--runs", "1", "--json"],
                         cwd=ROOT, env=env, deadline_s=30)
            self.assertFalse(result.timed_out or result.truncated)
            self.assertEqual(result.rc, 3, result.stderr.decode())
            report = json.loads(result.stdout)
            self.assertEqual(report["status"], "PARTIAL")
            self.assertEqual(report["selected"], {"push": 1, "full": 0})
            self.assertEqual((report["runs"][0]["wait_s"], report["runs"][0]["setup_s"]), (0, .2))
            self.assertNotIn("FULL_RECORD_UNREADABLE", {issue["code"] for issue in report["issues"]})


class ReleaseDeltaShadowTests(unittest.TestCase):
    def test_output_capsule_projects_only_the_exact_git_archive_revision(self):
        source = "a" * 40
        git_blob = b'{"source_revision": "$Format:%H$", "version": "1"}'
        archived = git_blob.replace(b"$Format:%H$", source.encode())
        self.assertEqual(gate_profile.output_package_projection(archived, source), git_blob)
        self.assertEqual(gate_profile.output_package_projection(git_blob, source), git_blob)
        self.assertNotEqual(gate_profile.output_package_projection(archived.replace(b'"1"', b'"2"'), source), git_blob)
        with self.assertRaisesRegex(ValueError, "unexpected package.json source_revision"):
            gate_profile.output_package_projection(archived, "b" * 40)

    def test_output_observer_refuses_missing_failed_or_unclassified_path_evidence(self):
        start = '701 execve("/runtime/bun", ["/runtime/bun", "test"], 0x123) = 0\n'
        end = "701 +++ exited with 0 +++\n"
        expected = '701 openat(9</source/src>, "output.ts", O_RDONLY) = 8</source/src/output.ts>\n'
        missing = '701 openat(9</source/src>, "undeclared", O_RDONLY) = -1 ENOENT (No such file)\n'
        split_call = ('701 openat(9</source/src>, "output.ts", O_RDONLY <unfinished ...>\n'
                      '710 getcwd("/source", 4096) = 8\n'
                      '701 <... openat resumed>) = 8</source/src/output.ts>\n')
        self.assertEqual(gate_profile.output_trace_paths(start + expected + split_call + end), (0, 0))
        self.assertEqual(gate_profile.output_trace_paths(start + missing + end), (1, 0))
        self.assertGreater(gate_profile.output_trace_paths(start + expected)[1], 0)
        for uncertain in ('701 openat(9, "output.ts", O_RDONLY) = 8\n',
                          '701 open("out\\164side", O_RDONLY) = -1 ENOENT (No such file)\n',
                          '701 open("/source/outside"... , O_RDONLY) = -1 ENOENT (No such file)\n',
                          '701 io_uring_setup(10, 0x001) = -1 ENOSYS (Not implemented)\n',
                          '701 socket(AF_UNIX, SOCK_STREAM, 0) = 9\n'):
            with self.subTest(event=uncertain):
                self.assertGreater(gate_profile.output_trace_paths(start + uncertain + end)[1], 0)

    def test_ambiguous_pinned_authority_does_not_become_a_record(self):
        with owned_tmp("shadow-duplicate-key") as directory:
            path = Path(directory) / "proof.json"
            raw = b'{"prior_actions":{"pilot":{"rc":1,"rc":0}}}'
            path.write_bytes(raw)
            with self.assertRaisesRegex(ValueError, "duplicate keys"):
                gate_profile.pinned_profile_input(path, hashlib.sha256(raw).hexdigest())

    def test_exact_tree_profile_reuses_only_a_bound_unchanged_action(self):
        with owned_tmp("release-delta-shadow") as directory:
            base = Path(directory)
            repo = base / "source"
            repo.mkdir()
            env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": directory,
                   "TMPDIR": directory, "PYTHONDONTWRITEBYTECODE": "1"}
            _, load_factor = gate_profile.VERDICT_STORE.load_factor()

            def git(*args: str) -> str:
                result = run(["git", "-C", str(repo), *args], cwd=base, env=env, deadline_s=load_factor * 5)
                self.assertEqual(result.rc, 0, result.stderr.decode())
                return result.stdout.decode().strip()

            def write(path: str, data: str) -> None:
                file = repo / path
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text(data, encoding="utf-8")

            def snapshot() -> str:
                git("add", "-A")
                git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture")
                return git("rev-parse", "HEAD")

            git("init", "-q", "--template=")
            subject, other, dependency = "tests/cli/pilot.test.ts", "tests/cli/other.test.ts", "src/pilot.ts"
            for file in (subject, other, dependency, "scripts/suite-metrics.py"):
                write(file, "original\n")
            prior_source = snapshot()
            prior_tree = git("rev-parse", f"{prior_source}^{{tree}}")
            write("README.md", "unrelated\n")
            same_action = snapshot()
            write(dependency, "changed\n")
            changed_input = snapshot()
            write(dependency, "original\n")
            write("scripts/suite-metrics.py", "changed judge\n")
            changed_judge = snapshot()

            log = b"retained main judge fixture\n"
            checks, runtime = "a" * 64, "fixture-runtime"
            store = gate_profile.VERDICT_STORE
            verdict_path = base / (store.record_key(prior_tree, "main", checks, runtime) + ".json")
            verdict_path.with_suffix(".log").write_bytes(log)
            judge = {"sha256": gate_profile.SUITE_METRICS.JUDGE_SHA256, "python": sys.version.split()[0]}
            measured = [
                {"path": path, "runner": "bun", "complete": True, "rc": 0, "command": ["bun", "test", path],
                 "judge": judge, "output_sha256": "c" * 64, "closure": {"kind": "whole-source-tree", "tree": prior_tree},
                 "elapsed_ms": 5, "cpu_user_ms": 1, "cpu_system_ms": 0, "wait_ms": 0, "setup_ms": 1,
                 "run_ms": 4, "started_ms": 0, "finished_ms": 5, "phase_basis": "stage-queue+exec-marker"}
                for path in (subject, other)
            ]
            verdict = {"version": 3, "tree": prior_tree, "judge_role": "main", "checks": checks, "runtime": runtime,
                       "judge": {"role": "main", "runtime": runtime, "checks_sha256": checks},
                       "verdict": "PASS", "exit_code": 0,
                       "evidence": {"complete": True, "files": measured, "declared_files": [subject, other],
                                    "bun_files": 2, "bun_ran": 2, "bun_fail": 0, "shell_suites": 0, "shell_fail": 0,
                                    "py_suites": 0, "py_fail": 0, "log_sha256": hashlib.sha256(log).hexdigest()}}

            def pin(path: Path, value: dict) -> str:
                raw = json.dumps(value).encode()
                path.write_bytes(raw)
                return hashlib.sha256(raw).hexdigest()

            verdict_digest = pin(verdict_path, verdict)
            identities = {field: "b" * 64 for field in gate_profile.SHADOW_IDENTITY_FIELDS}
            identities.update(judge_sha256=checks, kernel_identity="fixture-kernel")
            action = {**identities, "cacheable": True, "inputs": [subject, dependency],
                      "argv": ["/runtime/bun", "test", "./" + subject], "cwd": "/source", "env": {"LC_ALL": "C"},
                      "stdin": "/dev/null", "tty": False}
            identity = gate_profile.shadow_action_identity(repo, prior_source, subject, action)
            if identity is None:
                self.fail("valid fixture action did not produce a Git-bound identity")
            key, manifest = identity
            receipt = {"schema": "omp-kit.release-delta-action.v1", "source": prior_source, "tree": prior_tree,
                       "run_id": "observer-fixture", "action_key": key, "rc": 0, "complete": True,
                       "output_sha256": "d" * 64, "containment": {
                           **identities, "undeclared_read_attempts": 0, "unclassified_events": 0,
                           "trace_sha256": "f" * 64, "git_input_manifest_sha256": manifest}}
            proof_path = base / "proof.json"

            def profile(candidate: str, spec: dict, observer: dict, *, pinned: str | None = verdict_digest) -> dict:
                proof = {"version": 1, "candidate": candidate, "candidate_tree": git("rev-parse", f"{candidate}^{{tree}}"),
                         "prior_verdict_sha256": pinned, "actions": {subject: spec}, "prior_actions": {subject: observer}}
                digest = pin(proof_path, proof)
                argv = [sys.executable, PROFILE_SCRIPT, "--repo", str(repo),
                        "--release-delta-shadow", prior_source, candidate]
                if pinned is not None:
                    argv += ["--shadow-authority", str(verdict_path), pinned, str(proof_path), digest]
                result = run(argv, cwd=base, env=env, deadline_s=load_factor * 8)
                self.assertEqual(result.rc, 3 if pinned == "0" * 64 else 0, result.stderr.decode() + result.stdout.decode())
                try:
                    report = json.loads(result.stdout)
                except json.JSONDecodeError as error:
                    self.fail(f"shadow profiler did not emit one JSON record: {error}")
                self.assertIs(report["publication_authority"], False)
                if result.rc == 0:
                    self.assertEqual({r["path"] for r in report["actions"]}, {subject, other})
                    self.assertEqual(len(report["actions"]), 2)
                return report

            yes = profile(same_action, {**action, "inputs": list(reversed(action["inputs"]))}, receipt)
            self.assertEqual(yes["would_reuse"], 1)
            hit = next(row for row in yes["actions"] if row["decision"] == "WOULD_REUSE")
            self.assertEqual((hit["path"], hit["source_run_id"], hit["output_sha256"]), (subject, "observer-fixture", "d" * 64))
            self.assertEqual(profile(same_action, action, receipt, pinned=None)["would_reuse"], 0)
            self.assertEqual(profile(same_action, action, receipt, pinned="0" * 64)["status"], "UNAVAILABLE")
            self.assertEqual(profile(changed_input, action, receipt)["would_reuse"], 0)
            self.assertEqual(profile(changed_judge, action, receipt)["would_reuse"], 0)
            # Mutants are evaluated at the consumer seam, not simulated by editing its verdict.
            for spec, observer in [
                ({**action, "cacheable": False}, receipt),
                ({**action, "platform_sha256": "e" * 64}, receipt),
                ({**action, "bun_sha256": "e" * 64}, receipt),
                ({**action, "argv": action["argv"][:-1]}, receipt),
                (action, {**receipt, "rc": 1}),
                (action, {**receipt, "output_sha256": None}),
                (action, {**receipt, "source": same_action}),
                (action, {**receipt, "containment": {**receipt["containment"], "undeclared_read_attempts": 1}}),
                (action, {**receipt, "containment": {**receipt["containment"], "undeclared_read_attempts": None}}),
                (action, {**receipt, "containment": {**receipt["containment"], "git_input_manifest_sha256": "e" * 64}}),
            ]:
                rows = gate_profile.shadow_action_rows(repo, same_action, {subject, other},
                                                       {"actions": {subject: spec}, "prior_actions": {subject: observer}},
                                                       verdict, prior_source)
                self.assertEqual({row["decision"] for row in rows}, {"RUN_REQUIRED"}, (spec, observer))

            for trace_fault in ({"unclassified_events": 1}, {"unclassified_events": False},
                                {"unclassified_events": None}, {"trace_sha256": "not-a-digest"},
                                {"trace_sha256": None}):
                with self.subTest(trace_fault=trace_fault):
                    observer = {**receipt, "containment": {**receipt["containment"], **trace_fault}}
                    report = profile(same_action, action, observer)
                    row = next(row for row in report["actions"] if row["path"] == subject)
                    self.assertEqual((row["decision"], row["reason"]),
                                     ("RUN_REQUIRED", "PRIOR_ACTION_NOT_PROVEN"))


class GateScoreTests(unittest.TestCase):
    def test_scope_decisions_cite_the_proof_and_do_not_credit_test_only_fixes(self):
        units = {name: "land-blocking" for name in ("real", "timing", "quiet", "unresolved", "missing")}
        sample = lambda unit, source, wall_s, outcome: dict(
            unit=unit, source=source, wall_s=wall_s, outcome=outcome)
        observations = [
            sample("real", "events#1", 2, "FAIL"),
            sample("real", "events#2", 4, "PASS"),
            sample("timing", "events#3", 75, "FALSE_STOP"),
            sample("quiet", "events#4", 2, "PASS"),
            sample("quiet", "events#5", 4, "PASS"),
            sample("unresolved", "events#6", 5, "FAIL"),
            sample("unresolved", "events#7", 1, "PASS"),
        ]
        repairs = [
            {"failure": "events#1", "pass": "events#2", "repair": "git:product", "paths": ["src/cli.ts"]},
            {"failure": "events#6", "pass": "events#7", "repair": "git:test-only", "paths": ["tests/example.test.ts"]},
        ]
        rows = {row["unit"]: row for row in gate_profile.score_observations(units, observations, repairs, set(units), 30)}
        self.assertEqual({unit: row["verdict"] for unit, row in rows.items()}, {
            "real": "KEEP", "timing": "BACKGROUND", "quiet": "DELETE", "unresolved": "KEEP", "missing": "KEEP",
        })
        self.assertEqual(rows["real"]["real_catches"], 1)
        self.assertIn("git:product", rows["real"]["citations"])
        self.assertEqual(rows["timing"]["budget_breaches"], 1)
        self.assertIn("events#3", rows["timing"]["citations"])
        self.assertEqual(rows["quiet"]["p50_s"], 3)
        self.assertEqual(rows["quiet"]["p95_s"], 4)
        self.assertEqual(rows["quiet"]["measured_seconds_per_day"], .2)
        self.assertEqual(rows["unresolved"]["real_catches"], 0)
        self.assertEqual(rows["unresolved"]["unresolved_failures"], 1)
        self.assertIsNone(rows["missing"]["total_s"])

        partial = gate_profile.score_observations({"quiet": "land-blocking"}, observations, [], set(), 30)
        self.assertEqual(partial[0]["verdict"], "KEEP")

    def test_inventory_lists_seventy_six_executable_members_with_their_hook(self):
        with owned_tmp("gate-score-hooks") as directory:
            root = Path(directory)
            expected = {}
            for hook, count in (("pre-commit", 30), ("commit-msg", 18), ("pre-push", 18),
                                ("reference-transaction", 7), ("post-commit", 3)):
                chain = root / "hooks.d" / hook
                chain.mkdir(parents=True)
                for i in range(count):
                    name = f"{i:02d}-fixture"
                    member = chain / name
                    member.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
                    member.chmod(0o755)
                    expected[f"hook:{hook}/{name}"] = "land-blocking"
                (chain / "99-inert").touch()
            self.assertEqual(gate_profile.hook_members(root), expected)

    def test_incomplete_release_line_does_not_drop_later_measured_interval(self):
        with owned_tmp("gate-score-release") as directory:
            log = Path(directory) / "release-verdict.log"
            log.write_text("== substep verdict.main-judge took \n"
                           "== substep verdict.main-judge took 301s start=1 end=302\n", encoding="utf-8")
            issues = []
            spans = list(gate_profile.release_spans(log, issues))
            self.assertEqual([(source, seconds) for source, _, seconds in spans], [(f"{log}:2", 301)])
            self.assertEqual(issues, [{"source": f"{log}:1", "code": "RELEASE_INTERVAL_MALFORMED"}])

    def test_exact_land_phase_coverage_does_not_inflate_gate_runs(self):
        with owned_tmp("gate-score-land-tail") as directory:
            repo = Path(directory) / "repo"
            env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": directory, "TMPDIR": directory,
                   "XDG_STATE_HOME": str(repo / "state"), "FULL_SUITE_VERDICT_CACHE_DIR": str(repo / "verdicts"),
                   "PYTHONDONTWRITEBYTECODE": "1"}
            for argv in (["git", "init", "--template=", "-q", str(repo)],
                         ["git", "-C", str(repo), "-c", "user.name=fixture", "-c", "user.email=fixture@example.com",
                          "commit", "--allow-empty", "--no-gpg-sign", "-qm", "fixture"]):
                result = run(argv, cwd=ROOT, env=env, deadline_s=10)
                self.assertEqual(result.rc, 0, result.stderr.decode())
            path = repo / ".git/omp-kit/land-tip-events.jsonl"
            path.parent.mkdir()
            now = datetime.now(timezone.utc).isoformat()
            common = {"version": 1, "at": now, "mode": "exact-parent", "event": "PUBLISHED",
                      "base": "0" * 40, "elapsed_ms": 35000}
            rows = [
                dict(common, candidate="a" * 40, timing_ms={"total": 61000, "tip_lock": 4000,
                     "attempts": [{"admission": 16000, "parent_export": 2500}, {"admission": 5000, "publication": 8000}]}),
                dict(common, candidate="b" * 40, timing_ms={"total": 60000, "tip_lock": 0,
                     "attempts": [{"admission": 6000, "publication": 9000}]}),
                dict(common, candidate="c" * 40),
                dict(common, candidate="d" * 40, timing_ms={"total": 65000, "tip_lock": 0,
                     "attempts": [{"admission": -4}]}),
                dict(common, candidate="e" * 40, timing_ms={"total": 66000, "tip_lock": 0, "attempts": "not-a-list"}),
                dict(common, candidate="f" * 40, mode="patch"),
            ]
            path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
            result = run([sys.executable, PROFILE_SCRIPT, "--repo", str(repo), "--since", "1d", "--json"],
                         cwd=ROOT, env=env, deadline_s=10)
            self.assertEqual(result.rc, 0, result.stderr.decode())
            report = json.loads(result.stdout)
            self.assertIn("land_timing", report)
            timing = report["land_timing"]
            self.assertEqual((timing["exact_published"], timing["timed"], timing["unrecorded"], timing["malformed"]), (5, 2, 1, 2))
            self.assertEqual((timing.get("budget_s"), timing.get("budget_breaches")), (60, 1))
            phases = timing["phases"]
            self.assertEqual([row["phase"] for row in phases], ["total", "admission", "publication", "tip_lock", "parent_export"])
            self.assertEqual((phases[1]["samples"], phases[1]["p95_s"], phases[1]["slowest_candidate"]), (2, 21, "a" * 40))
            self.assertEqual((phases[-1]["samples"], phases[-1]["p95_s"]), (1, 2.5))
            ref = next(row for row in report["rows"] if row["unit"] == "land:gate-to-hosted")
            self.assertEqual((ref["runs"], ref["timed_runs"], ref["p95_s"]), (6, 6, 35))
            human = run([sys.executable, PROFILE_SCRIPT, "--repo", str(repo), "--since", "1d"],
                        cwd=ROOT, env=env, deadline_s=10)
            self.assertEqual(human.rc, 0, human.stderr.decode())
            self.assertIn("2/5 published rows timed; 1 over 60 s", human.stdout.decode())


if __name__ == "__main__":
    unittest.main(verbosity=2)

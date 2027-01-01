#!/usr/bin/env python3
"""Replay exact-source long-CI release admission without any GitHub writes."""
from __future__ import annotations

import argparse
import contextlib
import hashlib
import io
import json
import os
import subprocess
import sys
import time
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import release_reuse as train  # type: ignore[import-not-found]
from kitlib_tmp import owned_tmp  # type: ignore[import-not-found]

REPOSITORY = "fixture/omp-kit-companion"
OLDER_RED = "0679d0e810abb5d652aac036e86a3d30c71192bc"
CROSSED_SOURCE = "f1f93e0f9ab1e9d1c6ddaca0aaf104cf65a04fa9"
PROVIDER_HEAD = "68b75100d66d33ef43ef5e8a6fbdd0a27b67a85d"
PUBLISHED = "2b8f6973d66fe0d3d642e82b2c2f117426d4271e"
TRAIN_ID = "51242722156"
CI_LONG = ".github/workflows/ci-long.yml"
NOTES = b"## Reliability\n\nExact-source CI qualification.\n"
WORKFLOW = ROOT / ".github/workflows/release-train.yml"


def verdict(source: str, path: str, run_id: int, **overrides: Any) -> dict[str, Any]:
    row = {"path": path, "id": run_id, "head_sha": source, "run_number": run_id, "run_attempt": 1,
           "head_branch": "main", "event": "push", "status": "completed", "conclusion": "success"}
    row.update(overrides)
    return row


class ReleaseAdmission(unittest.TestCase):
    def replay(self, rows: list[dict[str, Any]], *, source: str = CROSSED_SOURCE, stage: str = "prepare",
               root: Path | None = None, want_error: str | None = None, native_rows: list[dict[str, Any]] | None = None):
        owned = None if root is not None else owned_tmp("release-admission-test")
        if owned is not None:
            root = Path(owned.__enter__())
        assert root is not None
        try:
            plan_path, outputs = root / "plan.json", root / "github-output"
            if outputs.exists():
                outputs.unlink()
            notes_calls: list[str] = []
            args = argparse.Namespace(repository=REPOSITORY, train_id=TRAIN_ID, train_attempt="1", stage=stage,
                                      requested="", version="", rehearsal="false", plan=str(plan_path), timeout=60)

            def command(argv: list[str], **_kwargs: Any) -> str:
                if argv == ["git", "rev-parse", "--show-toplevel"]:
                    return str(root)
                if argv == ["git", "rev-parse", "origin/main"]:
                    return PROVIDER_HEAD
                if argv == ["git", "tag", "--list", "v*"]:
                    return "v0.2.227"
                if argv == ["git", "rev-parse", "v0.2.227^{commit}"]:
                    return PUBLISHED
                if argv[:3] == ["git", "rev-list", "--topo-order"]:
                    return f"{PROVIDER_HEAD}\n{source}\n"
                if argv[:4] == ["git", "show", "-s", "--format=%cI"]:
                    return "2026-12-23T19:46:08Z"
                if argv[:2] == ["git", "ls-tree"]:
                    return "\n".join(argv[4:])
                if argv[:2] == ["git", "show"] and argv[2].endswith("scripts/release-signing.json"):
                    return '{"schema_version":1,"darwin_signing":"adhoc"}\n'
                if argv[:2] == ["git", "show"] and argv[2].endswith(".github/workflows/ci.yml"):
                    return "on: push\njobs:\n  build-candidates:\n    runs-on: ubuntu-latest\n"
                raise AssertionError(argv)

            def api(repo: str, endpoint: str, *, paginate: bool = False) -> list[dict[str, Any]]:
                self.assertEqual(repo, REPOSITORY)
                if not paginate:
                    raise AssertionError(endpoint)
                if endpoint.startswith("actions/workflows/ci.yml/runs?"):
                    return [{"workflow_runs": [row for row in rows if row["path"] == train.CI_WORKFLOW]}]
                if endpoint.startswith("actions/workflows/ci-long.yml/runs?"):
                    return [{"workflow_runs": [row for row in rows if row["path"] == CI_LONG]}]
                raise AssertionError(endpoint)

            def shell(argv: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[str]:
                if Path(argv[1]).name == "release-train.sh" and argv[2] == "next-version":
                    return subprocess.CompletedProcess(argv, 0, "0.2.228\n", "")
                self.assertEqual(Path(argv[1]).name, "release-notes.sh")
                notes_calls.append(argv[argv.index("--head") + 1])
                Path(argv[argv.index("--output") + 1]).write_bytes(NOTES)
                return subprocess.CompletedProcess(argv, 0, "", "")

            stdout = io.StringIO()
            with patch.object(train, "_command", side_effect=command), \
                 patch.object(train, "_api", side_effect=api), \
                 patch.object(train, "_run_rows", return_value=native_rows or []), \
                 patch.object(train, "_publication_inventory", return_value={"v0.2.227": False}), \
                 patch.object(train, "_is_ancestor", return_value=True), \
                 patch.object(train, "_native_dispatch", side_effect=AssertionError("prepare cannot dispatch")), \
                 patch.object(train.subprocess, "run", side_effect=shell), \
                 patch.dict(os.environ, {"GITHUB_SHA": PROVIDER_HEAD, "RUNNER_TEMP": str(root),
                                         "GITHUB_OUTPUT": str(outputs)}), \
                 contextlib.redirect_stdout(stdout):
                start = time.perf_counter()
                error: Exception | None = None
                try:
                    rc = train._drive(args)
                except Exception as caught:  # noqa: BLE001 - exact refusal class is asserted below
                    error = caught
                    rc = None
                elapsed = time.perf_counter() - start
            if want_error is not None:
                self.assertIsInstance(error, ValueError, f"expected refusal matching {want_error!r}, got rc={rc}")
                self.assertRegex(str(error), want_error)
            else:
                self.assertIsNone(error)
                self.assertEqual(rc, 0)
            return {"root": root, "plan": json.loads(plan_path.read_bytes()) if plan_path.exists() else None,
                    "plan_path": plan_path, "outputs": outputs, "elapsed": elapsed, "stdout": stdout.getvalue(),
                    "notes_calls": notes_calls, "error": error}
        finally:
            if owned is not None:
                owned.__exit__(None, None, None)

    def test_red(self) -> None:
        # Planted parent red (0679d0e8, run 51229412647) and crossed source red (f1f93e0f9ab1, run 51238123558).
        with owned_tmp("release-admission-red-parent") as directory:
            root = Path(directory)
            failed_owner = root / "release-qualification" / "qualification.json"
            failed_owner.parent.mkdir(parents=True)
            failed_bytes = b'{"qualification_run_id":"51243723461"}\n'
            failed_owner.write_bytes(failed_bytes)
            for source, long_id, extra in (
                (OLDER_RED, 51229412647, []),
                (CROSSED_SOURCE, 51238123558, [verdict(PROVIDER_HEAD, CI_LONG, 51241697792, conclusion="failure")]),
            ):
                with self.subTest(source=source):
                    rows = [verdict(source, train.CI_WORKFLOW, 11),
                            verdict(source, CI_LONG, long_id, conclusion="failure"), *extra]
                    result = self.replay(rows, source=source, root=root)
                    self.assertIsNone(result["error"])
                    self.assertEqual(result["plan"]["kind"], "skip")
                    self.assertIn("TRAIN=skip REASON=no-qualified-unreleased-source", result["stdout"])
                    self.assertLess(result["elapsed"], 1, "red exact-source verdict must refuse under one second")
                    self.assertFalse((root / "release-allocation" / "allocation.json").exists())
                    self.assertEqual(result["notes_calls"], [])
                    self.assertEqual(failed_owner.read_bytes(), failed_bytes)
            # Provider green must not rescue a missing exact-source verdict, and provider red stays separate.
            result = self.replay([verdict(CROSSED_SOURCE, train.CI_WORKFLOW, 11),
                                  verdict(PROVIDER_HEAD, CI_LONG, 51241697792, conclusion="failure")],
                                 source=CROSSED_SOURCE, root=root)
            self.assertEqual(result["plan"], {"kind": "skip"})
            self.assertIn("TRAIN=skip REASON=no-qualified-unreleased-source", result["stdout"])
            self.assertFalse((root / "release-allocation").exists())
            # Provider failure run is recorded separately and never decides an exact-source green allocation.
            result = self.replay([verdict(CROSSED_SOURCE, train.CI_WORKFLOW, 11),
                                  verdict(CROSSED_SOURCE, CI_LONG, 51238123558),
                                  verdict(PROVIDER_HEAD, CI_LONG, 51241697792, conclusion="failure")],
                                 source=CROSSED_SOURCE, root=root)
            self.assertEqual(result["plan"]["kind"], "allocate")
            allocation = json.loads((root / "release-allocation" / "allocation.json").read_bytes())
            self.assertEqual((allocation["owner_sha"], allocation["provider_sha"], allocation["source_sha"]),
                             (PROVIDER_HEAD, PROVIDER_HEAD, CROSSED_SOURCE))
            self.assertEqual(allocation["long_ci"]["verdict"], "green")
            self.assertEqual(allocation["provider_long_ci"]["verdict"], "red")
            self.assertEqual(allocation["provider_long_ci"]["run_id"], "51241697792")
            self.assertEqual(failed_owner.read_bytes(), failed_bytes)

    def test_cancelled_long_ci_waits_not_refuses(self) -> None:
        # With branch-level long concurrency, a previous push's pending run can be
        # cancelled when the next push arrives. That is not a failure of this source:
        # wait for its exact run or a newer qualified source; never allocate on it.
        fast = verdict(CROSSED_SOURCE, train.CI_WORKFLOW, 11)
        cancelled = dict(verdict(CROSSED_SOURCE, CI_LONG, 51238123558), conclusion="cancelled")
        with owned_tmp("release-admission-cancelled") as directory:
            root = Path(directory)
            result = self.replay([fast, cancelled], source=CROSSED_SOURCE, root=root)
            self.assertIsNone(result["error"])
            self.assertEqual(result["plan"], {"kind": "skip"})
            self.assertIn("TRAIN=skip REASON=no-qualified-unreleased-source", result["stdout"])
            self.assertFalse((root / "release-allocation").exists())
            admitted = self.replay([fast, cancelled], source=CROSSED_SOURCE, stage="admit", root=root)
            self.assertEqual(admitted["plan"]["kind"], "admit")
            self.assertIs(admitted["plan"]["proceed"], False)
            self.assertEqual(admitted["plan"]["verdict"], "no-source")

    def test_three_quick_pushes_keep_exact_long_source(self) -> None:
        first = "1111111111111111111111111111111111111111"
        second = "2222222222222222222222222222222222222222"
        third = "3333333333333333333333333333333333333333"
        rows = [
            verdict(first, CI_LONG, 31, status="in_progress", conclusion=None),
            verdict(second, CI_LONG, 32, conclusion="cancelled"),
            verdict(third, CI_LONG, 33, status="queued", conclusion=None),
            verdict(first, train.CI_WORKFLOW, 41),
            verdict(second, train.CI_WORKFLOW, 42),
            verdict(third, train.CI_WORKFLOW, 43),
        ]
        picked = train.select_source({"workflow_runs": rows}, [third, second, first])
        self.assertEqual(picked, "")
        self.assertEqual(train.long_ci_verdict(rows, third)["run_id"], "33")
        self.assertEqual(train.long_ci_verdict(rows, third)["verdict"], "running")
        self.assertEqual(train.long_ci_verdict(rows, second)["verdict"], "cancelled")

    def test_green(self) -> None:
        fast = verdict(CROSSED_SOURCE, train.CI_WORKFLOW, 11)
        green = verdict(CROSSED_SOURCE, CI_LONG, 51238123558)
        provider_red = verdict(PROVIDER_HEAD, CI_LONG, 51241697792, conclusion="failure")
        with owned_tmp("release-admission-green") as directory:
            root = Path(directory)
            result = self.replay([fast, green, provider_red], source=CROSSED_SOURCE, root=root)
            self.assertEqual(result["plan"]["kind"], "allocate")
            self.assertEqual(result["notes_calls"], [CROSSED_SOURCE])
            self.assertEqual(result["outputs"].read_text(), "\n".join([
                "go=true", "allocate=true", "admit=green", f"source_sha={CROSSED_SOURCE}",
                f"provider_sha={PROVIDER_HEAD}", "long_ci_run_id=51238123558", "long_ci_conclusion=success",
                "release_train_active=held"]) + "\n")
            allocation_path = root / "release-allocation" / "allocation.json"
            allocation_bytes = allocation_path.read_bytes()
            allocation = json.loads(allocation_bytes)
            self.assertEqual(allocation, {
                "schema_version": 1, "protocol": train.ALLOCATION_PROTOCOL, "repository": REPOSITORY,
                "owner_sha": PROVIDER_HEAD, "provider_sha": PROVIDER_HEAD,
                "train_run_id": TRAIN_ID, "train_attempt": "1", "source_sha": CROSSED_SOURCE,
                "version": "0.2.228", "base_tag": "v0.2.227", "notes_sha256": hashlib.sha256(NOTES).hexdigest(),
                "rehearsal": False, "qualification_attempt_policy": "same-native-run",
                "long_ci": {"schema_version": 1, "workflow": CI_LONG, "event": "push", "branch": "main",
                            "source_sha": CROSSED_SOURCE, "head_sha": CROSSED_SOURCE,
                            "run_id": "51238123558", "run_number": 51238123558, "run_attempt": 1,
                            "status": "completed", "conclusion": "success", "verdict": "green",
                            "reason": "long-ci-green"},
                "provider_long_ci": {"schema_version": 1, "workflow": CI_LONG, "event": "push", "branch": "main",
                                     "source_sha": PROVIDER_HEAD, "head_sha": PROVIDER_HEAD,
                                     "run_id": "51241697792", "run_number": 51241697792, "run_attempt": 1,
                                     "status": "completed", "conclusion": "failure", "verdict": "red",
                                     "reason": "long-ci-failed"},
            })
            self.assertTrue(train.selection_matches(allocation, NOTES, source_sha=CROSSED_SOURCE,
                                                     version="0.2.228", train_id=TRAIN_ID))
            # Green allocates once: a replay keeps the immutable allocation and writes no notes.
            again = self.replay([fast, green, provider_red], source=CROSSED_SOURCE, root=root)
            self.assertEqual(again["plan"], {"kind": "skip", "reason": "allocation-already-exists",
                                             "source_sha": CROSSED_SOURCE, "provider_sha": PROVIDER_HEAD})
            self.assertEqual(again["notes_calls"], [])
            self.assertEqual(allocation_path.read_bytes(), allocation_bytes)
            self.assertEqual(again["outputs"].read_text(), "\n".join([
                "go=false", "allocate=false", "admit=", f"source_sha={CROSSED_SOURCE}",
                f"provider_sha={PROVIDER_HEAD}", "long_ci_run_id=", "long_ci_conclusion=",
                "release_train_active=held"]) + "\n")
            # Nonterminal, missing, stale, mismatched and partial verdicts never allocate.
            cases = {
                "missing": [fast],
                "partial-null": [fast, dict(green, conclusion=None)],
                "partial-status": [fast, dict(green, status="queued", conclusion=None)],
                "mismatched-branch": [fast, dict(green, head_branch="topic")],
                "mismatched-event": [fast, dict(green, event="pull_request")],
                "crossed-provider": [fast, dict(green, head_sha=PROVIDER_HEAD)],
                "stale-superseded": [fast, green, dict(green, id=51238123559, run_number=51238123559,
                                                       event="schedule", path=CI_LONG)],
                "running": [fast, dict(green, status="in_progress", conclusion=None)],
            }
            for label, rows in cases.items():
                with self.subTest(case=label), owned_tmp(f"release-admission-{label}") as case_dir:
                    sub = Path(case_dir)
                    replay = self.replay(rows, source=CROSSED_SOURCE, root=sub)
                    self.assertEqual(replay["plan"]["kind"], "skip")
                    self.assertFalse((sub / "release-allocation").exists())
                    self.assertIn("go=false\nallocate=false\n", replay["outputs"].read_text())
                    self.assertEqual(replay["notes_calls"], [])
            # Running long CI skips through admit without taking release-train-active, and prepares no allocation.
            with owned_tmp("release-admission-admit") as admit_dir:
                admit_root = Path(admit_dir)
                running = [fast, dict(green, status="in_progress", conclusion=None)]
                admitted = self.replay(running, source=CROSSED_SOURCE, stage="admit", root=admit_root)
                self.assertEqual(admitted["plan"]["kind"], "admit")
                self.assertIs(admitted["plan"]["proceed"], False)
                self.assertEqual(admitted["plan"]["verdict"], "no-source")
                self.assertEqual(admitted["outputs"].read_text(), "\n".join([
                    "proceed=false", "admit=no-source", "source_sha=",
                    f"provider_sha={PROVIDER_HEAD}", "long_ci_run_id=", "long_ci_conclusion=",
                    "release_train_active=not-held"]) + "\n")
                self.assertFalse((admit_root / "release-allocation").exists())
                ready = self.replay([fast, green, provider_red], source=CROSSED_SOURCE, stage="admit", root=admit_root)
                self.assertIs(ready["plan"]["proceed"], True)
                self.assertEqual(ready["outputs"].read_text(), "\n".join([
                    "proceed=true", "admit=green", f"source_sha={CROSSED_SOURCE}",
                    f"provider_sha={PROVIDER_HEAD}", "long_ci_run_id=51238123558", "long_ci_conclusion=success",
                    "release_train_active=not-held"]) + "\n")
            # A failed owner allocation is immutable and cannot be overwritten by another source/owner.
            with owned_tmp("release-admission-failed-owner") as failed_dir:
                failed_root = Path(failed_dir)
                existing = failed_root / "release-allocation" / "allocation.json"
                existing.parent.mkdir(parents=True)
                failed_bytes = b'{"train_run_id":"51242722156","train_attempt":"1","source_sha":"' + OLDER_RED.encode() + b'"}\n'
                existing.write_bytes(failed_bytes)
                refused = self.replay([fast, green], source=CROSSED_SOURCE, root=failed_root,
                                      want_error="immutable owner allocation already exists")
                self.assertLess(refused["elapsed"], 1)
                self.assertEqual(existing.read_bytes(), failed_bytes)
                self.assertEqual(refused["notes_calls"], [])
            # Exact dispatch/bind receipt fields from a fresh immutable allocation.
            with owned_tmp("release-admission-dispatch") as dispatch_dir:
                dispatch_root = Path(dispatch_dir)
                dispatched = self.replay([fast, green, provider_red], source=CROSSED_SOURCE, root=dispatch_root)
                self.assertEqual(dispatched["plan"]["kind"], "allocate")
                dispatch_allocation_bytes = (dispatch_root / "release-allocation" / "allocation.json").read_bytes()
                artifact = {"id": 900, "name": "release-allocation-1", "expired": False,
                            "created_at": "2026-12-30T00:10:00Z",
                            "workflow_run": {"id": int(TRAIN_ID), "head_sha": PROVIDER_HEAD}}
                owner = {"id": int(TRAIN_ID), "run_attempt": 1, "head_sha": PROVIDER_HEAD, "head_branch": "main",
                         "path": train.OWNER_WORKFLOW, "repository": {"full_name": REPOSITORY},
                         "status": "in_progress", "run_started_at": "2026-12-30T00:00:00Z",
                         "updated_at": "2026-12-30T01:00:00Z"}

                def dispatch_api(repo: str, endpoint: str, **_kwargs: Any) -> Any:
                    if endpoint == "actions/artifacts/900":
                        return artifact
                    if endpoint == f"actions/runs/{TRAIN_ID}/attempts/1":
                        return owner
                    raise AssertionError(endpoint)

                dispatch_args = argparse.Namespace(repository=REPOSITORY, plan=str(dispatch_root / "plan.json"),
                                                   allocation_artifact_id="900")
                with patch.object(train, "_api", side_effect=dispatch_api), \
                     patch.object(train, "_artifact_files", return_value={
                         "allocation.json": dispatch_allocation_bytes, "release-notes.md": NOTES}), \
                     patch.object(train, "_native_dispatch", return_value="9999") as dispatch:
                    self.assertEqual(train._dispatch_allocation(dispatch_args), 0)
                dispatch.assert_called_once_with(REPOSITORY, "release.yml", "main", {
                    "version": "0.2.228", "sha": CROSSED_SOURCE, "base_tag": "v0.2.227",
                    "train_run_id": TRAIN_ID, "train_attempt": "1", "rehearsal": False,
                    "mode": train.RELEASE_PIPELINE_MODE})
                self.assertEqual(json.loads((dispatch_root / "plan.json").read_bytes())["qualification_run_id"], "9999")
                qualification = json.loads((dispatch_root / "release-qualification" / "qualification.json").read_bytes())
                self.assertEqual(qualification, {
                    "schema_version": 1, "train_run_id": TRAIN_ID, "train_attempt": "1",
                    "allocation_artifact_id": "900", "allocation_sha256": hashlib.sha256(dispatch_allocation_bytes).hexdigest(),
                    "qualification_run_id": "9999", "qualification_minimum_attempt": 1})
            # Workflow lock/receipt structure: admit has no release-train-active concurrency; train keeps it.
            workflow = WORKFLOW.read_text()
            self.assertIn('workflows: ["CI", "CI long tier", "Unpublished release candidate"]', workflow)
            admit_block = workflow.split("  admit:", 1)[1].split("  train:", 1)[0]
            self.assertNotIn("concurrency:", admit_block)
            self.assertIn("release_train_active: ${{ steps.admit.outputs.release_train_active }}", admit_block)
            train_block = workflow.split("  train:", 1)[1].split("  publish:", 1)[0]
            self.assertIn("needs: admit", train_block)
            self.assertIn("group: release-train-active", train_block)
            self.assertIn("cancel-in-progress: false", train_block)
            self.assertIn("release-allocation-${{ github.run_attempt }}", workflow)
            self.assertIn("release-qualification-${{ github.run_attempt }}", workflow)
            self.assertIn("--stage dispatch", workflow)


    def test_watch(self) -> None:
        source, version, qualification_id = CROSSED_SOURCE, "0.2.20", "12345"
        owner = ({"source_sha": source, "version": version, "train_run_id": "810", "train_attempt": "1"},
                 {"qualification_run_id": qualification_id}, b"")
        with owned_tmp("release-admission-watch") as directory:
            root = Path(directory)
            plan_path = root / "plan.json"
            args = argparse.Namespace(repository=REPOSITORY, plan=str(plan_path), stage="watch", timeout=60)
            def plan_file(publisher_runs: dict[str, str] | None = None) -> None:
                plan = {"kind": "resume", "source_sha": source, "version": version, "train_id": "810",
                        "train_attempt": "1", "qualification_run_id": qualification_id, "rehearsal": "false",
                        "publisher_floor": 0, "recovery_ids": []}
                if publisher_runs is not None:
                    plan["publisher_runs"] = publisher_runs
                plan_path.write_text(json.dumps(plan))
            failed = {"id": 9001, "path": train.OWNER_WORKFLOW, "event": "workflow_dispatch",
                      "head_branch": "main", "repository": {"full_name": REPOSITORY},
                      "status": "completed", "conclusion": "failure"}
            # A terminal failed known publisher refuses before owner authority or any sleep.
            calls: list[str] = []
            def failed_api(repo: str, endpoint: str, **_kwargs: Any) -> dict[str, Any]:
                calls.append(endpoint)
                if endpoint == "actions/runs/9001":
                    return failed
                raise AssertionError(endpoint)
            plan_file({"9001": "qualify"})
            with patch.object(train, "_api", side_effect=failed_api), \
                 patch.object(train, "_load_owner_authority", side_effect=AssertionError("authority loaded before precheck")), \
                 patch.object(train.time, "sleep", side_effect=AssertionError("slept before precheck")):
                start = time.perf_counter()
                with self.assertRaisesRegex(ValueError, "exact native publisher failed; preserve artifacts for bounded recovery"):
                    train._watch_plan(args)
                elapsed = time.perf_counter() - start
            self.assertLess(elapsed, 1, "terminal publisher precheck must refuse under one second")
            self.assertEqual(calls, ["actions/runs/9001"])
            # A mismatched native publisher identity refuses immediately too.
            plan_file({"9001": "qualify"})
            with patch.object(train, "_api", return_value=dict(failed, event="workflow_run")), \
                 patch.object(train, "_load_owner_authority", side_effect=AssertionError("authority loaded before precheck")):
                with self.assertRaisesRegex(ValueError, "different native producer"):
                    train._watch_plan(args)
            # A running known publisher continues into normal watch with one precheck read.
            running = dict(failed, status="in_progress", conclusion=None)
            calls.clear()
            authority_calls: list[Any] = []
            def running_api(repo: str, endpoint: str, **_kwargs: Any) -> dict[str, Any]:
                calls.append(endpoint)
                if endpoint == "actions/runs/9001":
                    return running
                if endpoint == f"actions/runs/{qualification_id}":
                    return {"status": "completed", "conclusion": "failure"}
                raise AssertionError(endpoint)
            plan_file({"9001": "qualify"})
            with patch.object(train, "_api", side_effect=running_api), \
                 patch.object(train, "_load_owner_authority", side_effect=lambda *a, **k: authority_calls.append(a) or owner), \
                 patch.object(train.time, "sleep", side_effect=AssertionError("slept")):
                with self.assertRaisesRegex(ValueError, "qualification's latest native attempt failed"):
                    train._watch_plan(args)
            self.assertEqual(len(authority_calls), 1)
            self.assertEqual(calls, ["actions/runs/9001", f"actions/runs/{qualification_id}"])
            # No known publisher_runs: no invented full scan; only the normal qualification read runs.
            calls.clear()
            authority_calls.clear()
            plan_file()
            def empty_api(repo: str, endpoint: str, **_kwargs: Any) -> dict[str, Any]:
                calls.append(endpoint)
                if endpoint == f"actions/runs/{qualification_id}":
                    return {"status": "completed", "conclusion": "failure"}
                raise AssertionError(endpoint)
            with patch.object(train, "_api", side_effect=empty_api), \
                 patch.object(train, "_load_owner_authority", side_effect=lambda *a, **k: authority_calls.append(a) or owner):
                with self.assertRaisesRegex(ValueError, "qualification's latest native attempt failed"):
                    train._watch_plan(args)
            self.assertEqual(len(authority_calls), 1)
            self.assertEqual(calls, [f"actions/runs/{qualification_id}"])


if __name__ == "__main__":
    cases = sys.argv[1:] or ["red", "cancelled_long_ci_waits_not_refuses",
                             "three_quick_pushes_keep_exact_long_source", "green"]
    unittest.main(argv=[sys.argv[0], *(f"ReleaseAdmission.test_{case}" for case in cases)])

#!/usr/bin/env python3
"""Test exact-SHA release reuse decisions and archive integrity checks."""
from __future__ import annotations

import contextlib
import argparse
import copy
import hashlib
import importlib.util
import io
import os
import json
import unittest
from pathlib import Path
from typing import Any
import zipfile
import subprocess
import sys
from collections.abc import Iterator
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from kitlib_tmp import owned_tmp  # noqa: E402  (kitlib owned temp dirs: removed on exit and on HUP/INT/TERM)
_spec = importlib.util.spec_from_file_location("release_reuse", ROOT / "scripts" / "release_reuse.py")
if _spec is None or _spec.loader is None:
    raise ImportError("cannot load scripts/release_reuse.py")
release_reuse = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(release_reuse)

SOURCE_SHA = "a" * 40
RUN_ID = "12345"
BASE_VERSION = "0.2.20"
REPOSITORY = "JYeswak/omp-kit-companion"
OMP_VERSIONS = {"minimum": "18.4.2", "certified": "18.8.6"}
EXPECTED_VERSION = f"{BASE_VERSION}-rehearsal.{RUN_ID}.1"
def green_ci_runs(source_sha: str = SOURCE_SHA, workflow: str = release_reuse.CI_WORKFLOW) -> dict[str, Any]:
    return {
        "workflow_runs": [
            {
                "path": workflow,
                "event": "push",
                "head_branch": "main",
                "head_sha": source_sha,
                "status": "completed",
                "conclusion": "success",
            }
        ]
    }
def candidate_run(source_sha: str = SOURCE_SHA) -> dict[str, Any]:
    return {
        "id": int(RUN_ID),
        "path": release_reuse.RELEASE_WORKFLOW,
        "event": "workflow_dispatch",
        "head_branch": "main",
        "head_sha": source_sha,
        "status": "completed",
        "conclusion": "success",
        "run_attempt": 1,
        "repository": {"full_name": REPOSITORY},
        "created_at": "2026-10-17T01:00:00Z",
        "run_started_at": "2026-10-17T01:00:00Z",
        "updated_at": "2026-10-17T01:10:00Z",
    }
def candidate_artifacts(source_sha: str = SOURCE_SHA, attempt: int = 1) -> dict[str, Any]:
    names = release_reuse.required_candidate_artifacts(attempt)
    return {
        "artifacts": [
            {
                "id": 100 + number,
                "created_at": "2026-10-17T01:05:00Z",
                "name": name,
                "expired": False,
                "workflow_run": {"id": int(RUN_ID), "head_sha": source_sha},
            }
            for number, name in enumerate(sorted(names))
        ]
    }
def candidate_proof_and_index(source_sha: str = SOURCE_SHA) -> tuple[dict[str, Any], dict[str, Any]]:
    assets = {
        platform: {
            "filename": f"omp-kit-v{EXPECTED_VERSION}-{platform}.tar",
            "sha256": "a" * 64,
            "manifest_sha256": "b" * 64,
        }
        for platform in release_reuse.SHIPPING_PLATFORMS
    }
    proof = {
        "schema_version": 1,
        "source_sha": source_sha,
        "version": EXPECTED_VERSION,
        "certified_platforms": list(release_reuse.SHIPPING_PLATFORMS),
        "omp_versions": OMP_VERSIONS,
        "platform_omp_versions": {
            platform: OMP_VERSIONS for platform in release_reuse.SHIPPING_PLATFORMS
        },
        "publication": "NOT_AUTHORIZED",
    }
    index = {
        "schema_version": 1,
        "version": EXPECTED_VERSION,
        "source_tag": f"v{EXPECTED_VERSION}",
        "assets": assets,
    }
    return proof, index
def owner_fixture() -> tuple[dict[str, Any], dict[str, Any], bytes]:
    notes = b"### Fixed\n\n- Actual source-range fixture note.\n"
    allocation = {"schema_version": 1, "protocol": release_reuse.ALLOCATION_PROTOCOL, "repository": REPOSITORY,
                  "train_run_id": "810", "train_attempt": "1", "owner_sha": "e" * 40,
                  "source_sha": SOURCE_SHA, "version": BASE_VERSION, "base_tag": "v0.2.19",
                  "notes_sha256": hashlib.sha256(notes).hexdigest(), "rehearsal": False,
                  "qualification_attempt_policy": "same-native-run"}
    encoded = (json.dumps(allocation, sort_keys=True) + "\n").encode()
    bound = {"schema_version": 1, "train_run_id": "810", "train_attempt": "1",
             "allocation_artifact_id": "900", "allocation_sha256": hashlib.sha256(encoded).hexdigest(),
             "qualification_run_id": RUN_ID, "qualification_minimum_attempt": 1, "qualification_head_sha": "f" * 40}
    return allocation, bound, notes
def selected_owner(attempt: int = 1) -> dict[str, Any]:
    allocation, bound, _ = owner_fixture()
    return dict(allocation, qualification_run_id=RUN_ID, qualification_attempt=attempt,
                allocation_artifact_id=bound["allocation_artifact_id"], allocation_sha256=bound["allocation_sha256"])
@contextlib.contextmanager
def final_authority(values: dict[str, Any], latest: dict[str, Any] | None = None, qualified: dict[str, Any] | None = None):
    allocation, bound, notes = owner_fixture()
    index_files = {"candidate-proof.json": json.dumps(values["proof"]).encode(),
                   "release-index.json": json.dumps(values["index"]).encode()}
    selection_files = {"selection.json": json.dumps(values["binding"]).encode(), "release-notes.md": notes}
    def artifacts(repository, row, expected):
        if row["name"].startswith("signed-consumer-"):
            platform = row["name"].removeprefix("signed-consumer-").rsplit("-attempt-", 1)[0]
            return {"receipt.json": json.dumps(values["signed_consumers"][platform]).encode()}
        if row["name"].startswith("native-receipt-"):
            identity = row["name"].removeprefix("native-receipt-").rsplit("-attempt-", 1)[0]
            platform, track = identity.rsplit("-", 1)
            stage = {
                "schema_version": 1, "scope": "source-workflow-integrity",
                "source_sha": SOURCE_SHA, "archive_sha256": values["index"]["assets"][platform]["sha256"],
                "manifest_sha256": values["index"]["assets"][platform]["manifest_sha256"],
                "public_installation": "NOT_VERIFIED",
                "producer": {"repository": REPOSITORY,
                             "workflow_ref": f"{REPOSITORY}/{release_reuse.RELEASE_WORKFLOW}@refs/heads/main",
                             "run_id": str(values["run"]["id"]), "run_attempt": str(values["run"]["run_attempt"])},
            }
            stage.update(values.get("staging_overrides", {}).get(identity, {}))
            receipt = {"source_sha": SOURCE_SHA, "version": BASE_VERSION, "platform": platform,
                       "omp_track": track, "requested_omp_version": OMP_VERSIONS[track],
                       "omp_version": OMP_VERSIONS[track], "certified": True, "archive_staging": stage}
            return {"receipt.json": json.dumps(receipt).encode()}
        return index_files if row["name"].startswith("unpublished-candidate-index") else selection_files
    def api(repository, endpoint, **kwargs):
        if endpoint == "releases?per_page=100":
            return [[{"tag_name": tag, "draft": False, "prerelease": False}
                     for tag in values.get("published", ["v0.2.19"])]]
        return qualified if qualified is not None and endpoint == f"actions/runs/{RUN_ID}" else (latest or values["run"])
    with (patch.object(release_reuse, "_load_owner_authority", return_value=(allocation, bound, notes)),
          patch.object(release_reuse, "_api", side_effect=api), patch.object(release_reuse, "_artifact_files", side_effect=artifacts),
          patch.object(release_reuse, "darwin_signing", return_value="adhoc")):
        yield
class ReleaseReuseTest(unittest.TestCase):
    def select(self, ci_runs: dict[str, Any], run: dict[str, Any] | None = None, artifacts: dict[str, Any] | None = None) -> dict[str, str]:
        return release_reuse.select_reuse(
            ci_runs,
            run,
            artifacts,
            source_sha=SOURCE_SHA,
            base_version=BASE_VERSION,
            requested_run_id=RUN_ID if run is not None else "",
            repository=REPOSITORY,
        )

    def test_exact_sha_green_ci_and_complete_candidate_are_reusable(self) -> None:
        result = self.select(green_ci_runs(), candidate_run(), candidate_artifacts())
        self.assertEqual(
            result,
            {
                "reuse_fast_ci": "true",
                "candidate_run_id": RUN_ID,
                "candidate_version": EXPECTED_VERSION,
            },
        )

    def test_missing_green_ci_runs_full_candidate_even_with_complete_prior_artifacts(self) -> None:
        result = self.select({"workflow_runs": []}, candidate_run(), candidate_artifacts())
        self.assertEqual(result["reuse_fast_ci"], "false")
        self.assertEqual(result["candidate_run_id"], "")
        self.assertEqual(result["candidate_version"], "")

    def test_ci_for_different_sha_cannot_be_reused(self) -> None:
        result = self.select(green_ci_runs("c" * 40), candidate_run(), candidate_artifacts())
        self.assertEqual(result["reuse_fast_ci"], "false")
        self.assertEqual(result["candidate_run_id"], "")

    def test_release_bump_reuses_only_the_named_parent_ci(self) -> None:
        parent = "c" * 40
        inherited = release_reuse.select_reuse(
            green_ci_runs(parent), None, None, source_sha=SOURCE_SHA, base_version=BASE_VERSION,
            requested_run_id="", repository=REPOSITORY, ci_sha=parent,
        )
        self.assertEqual(inherited["reuse_fast_ci"], "true")
        other = release_reuse.select_reuse(
            green_ci_runs(parent), None, None, source_sha=SOURCE_SHA, base_version=BASE_VERSION,
            requested_run_id="", repository=REPOSITORY, ci_sha="d" * 40,
        )
        self.assertEqual(other["reuse_fast_ci"], "false")

    def test_malformed_source_sha_fails_closed(self) -> None:
        result = release_reuse.select_reuse(
            green_ci_runs(),
            candidate_run(),
            candidate_artifacts(),
            source_sha="g" * 40,
            base_version=BASE_VERSION,
            requested_run_id=RUN_ID,
            repository=REPOSITORY,
        )
        self.assertEqual(result["reuse_fast_ci"], "false")
        self.assertEqual(result["candidate_run_id"], "")

    def test_missing_native_receipt_disables_candidate_reuse(self) -> None:
        artifacts = candidate_artifacts()
        artifacts["artifacts"] = [
            item for item in artifacts["artifacts"]
            if item["name"] != "native-receipt-linux-arm64-gnu-certified-attempt-1"
        ]
        result = self.select(green_ci_runs(), candidate_run(), artifacts)
        self.assertEqual(result["reuse_fast_ci"], "true")
        self.assertEqual(result["candidate_run_id"], "")
        self.assertEqual(result["candidate_version"], "")

    def test_candidate_index_requires_exact_source_version_tracks_and_platforms(self) -> None:
        proof, index = candidate_proof_and_index()
        self.assertTrue(
            release_reuse.candidate_index_matches(
                proof,
                index,
                source_sha=SOURCE_SHA,
                base_version=BASE_VERSION,
                run_id=RUN_ID,
                omp_versions=OMP_VERSIONS,
            )
        )
        wrong_sha = dict(proof, source_sha="c" * 40)
        self.assertFalse(
            release_reuse.candidate_index_matches(
                wrong_sha,
                index,
                source_sha=SOURCE_SHA,
                base_version=BASE_VERSION,
                run_id=RUN_ID,
                omp_versions=OMP_VERSIONS,
            )
        )
        wrong_tracks = dict(proof, omp_versions={"minimum": "18.4.2", "certified": "18.8.5"})
        self.assertFalse(
            release_reuse.candidate_index_matches(
                wrong_tracks,
                index,
                source_sha=SOURCE_SHA,
                base_version=BASE_VERSION,
                run_id=RUN_ID,
                omp_versions=OMP_VERSIONS,
            )
        )

    def test_archive_reuse_checks_bytes_against_release_index(self) -> None:
        archive_bytes = b"certified archive bytes"
        digest = hashlib.sha256(archive_bytes).hexdigest()
        filename = "candidate.tar"
        index = {
            "assets": {
                "linux-x64-gnu": {"filename": filename, "sha256": digest},
            }
        }
        with owned_tmp("release-reuse-test") as directory:
            archive = Path(directory) / filename
            archive.write_bytes(archive_bytes)
            self.assertTrue(release_reuse.archive_matches_index(index, "linux-x64-gnu", Path(directory)))
            archive.write_bytes(b"changed archive bytes")
            self.assertFalse(release_reuse.archive_matches_index(index, "linux-x64-gnu", Path(directory)))

    def test_preflight_cli_rejects_reuse_without_green_ci(self) -> None:
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            ci_runs = root / "ci-runs.json"
            candidate = root / "candidate.json"
            artifacts = root / "artifacts.json"
            ci_runs.write_text(json.dumps({"workflow_runs": []}), encoding="utf-8")
            candidate.write_text(json.dumps({"id": 0}), encoding="utf-8")
            artifacts.write_text(json.dumps({"artifacts": []}), encoding="utf-8")
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(io.StringIO()):
                result = release_reuse.main(
                    [
                        "preflight",
                        "--ci-runs", str(ci_runs),
                        "--candidate-run", str(candidate),
                        "--artifacts", str(artifacts),
                        "--source-sha", SOURCE_SHA,
                        "--base-version", BASE_VERSION,
                        "--repository", REPOSITORY,
                    ]
                )
        self.assertEqual(result, 0)
        self.assertEqual(
            stdout.getvalue().splitlines(),
            ["reuse_fast_ci=false", "candidate_run_id=", "candidate_version="],
        )

    def test_invalid_reused_candidate_cli_fails_closed(self) -> None:
        proof, index = candidate_proof_and_index()
        proof["version"] = "0.2.21-rehearsal.12345.1"
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            proof_path = root / "proof.json"
            index_path = root / "index.json"
            omp_path = root / "omp.json"
            proof_path.write_text(json.dumps(proof), encoding="utf-8")
            index_path.write_text(json.dumps(index), encoding="utf-8")
            omp_path.write_text(json.dumps(OMP_VERSIONS), encoding="utf-8")
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(io.StringIO()):
                result = release_reuse.main(
                    [
                        "validate-index",
                        "--proof", str(proof_path),
                        "--index", str(index_path),
                        "--omp-config", str(omp_path),
                        "--source-sha", SOURCE_SHA,
                        "--base-version", BASE_VERSION,
                        "--run-id", RUN_ID,
                    ]
                )
        self.assertEqual(result, 1)
        self.assertEqual(stdout.getvalue().splitlines(), ["run_id=", "version="])
class RollingReleaseTest(unittest.TestCase):
    @contextlib.contextmanager
    def native_tag_repo(self) -> Iterator[tuple[Path, str, str]]:
        with owned_tmp("release-reuse-test") as directory, patch.dict(os.environ, {"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}):
            root = Path(directory)
            remote, repo = root / "origin.git", root / "repo"
            env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
            subprocess.run(["git", "init", "--bare", "--initial-branch=main", str(remote)], env=env,  # pysafe: leaf git fixture in a temp repo; timeout bounds the wait, DEVNULL stdin
                           check=True, capture_output=True, timeout=60, stdin=subprocess.DEVNULL)
            subprocess.run(["git", "init", "--initial-branch=main", str(repo)], env=env,  # pysafe: leaf git fixture in a temp repo; timeout bounds the wait, DEVNULL stdin
                           check=True, capture_output=True, timeout=60, stdin=subprocess.DEVNULL)
            def git(*args: str) -> subprocess.CompletedProcess[str]:
                return subprocess.run(["git", *args], cwd=repo, env=env, check=True,  # pysafe: leaf git fixture in a temp repo; timeout bounds the wait, DEVNULL stdin
                                      capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL)
            git("config", "user.name", "Native receipt fixture")
            git("config", "user.email", "fixture@example.invalid")
            git("remote", "add", "origin", str(remote))
            git("commit", "--allow-empty", "-m", "qualified fixture [test]")
            source = git("rev-parse", "HEAD").stdout.strip()
            git("commit", "--allow-empty", "-m", "newer fixture [test]")
            newer = git("rev-parse", "HEAD").stdout.strip()
            yield repo, source, newer

    def tag_ack_status(self, repo: Path, reply: str, source: str, *, version: str = "0.0.0", status: int = 0) -> int:
        ack = repo.parent / "push-ack.txt"
        ack.write_text(reply, encoding="utf-8")
        return subprocess.run([
            sys.executable, str(ROOT / "scripts/release_reuse.py"), "require-created-ref",
            "--ack", str(ack), "--source-sha", source, "--version", version, "--push-status", str(status),
            "--destination", str(repo.parent / "origin.git"),
        ], capture_output=True, text=True, timeout=120, stdin=subprocess.DEVNULL).returncode  # pysafe: script under test reaps its own trees via run_bounded; outer timeout bounds the wait, DEVNULL stdin

    def test_only_real_new_tag_creation_authorizes_signing(self) -> None:
        with self.native_tag_repo() as (repo, source, newer):
            command = ["git", "-c", "push.followTags=false", "push", "--porcelain", "origin"]
            first = subprocess.run([*command, f"{source}:refs/tags/v0.0.0"], cwd=repo,  # pysafe: local temp-repo git push; pack children exit when the client dies and its pipes close, timeout bounds the wait, DEVNULL stdin
                                   capture_output=True, text=True, timeout=120, stdin=subprocess.DEVNULL)
            self.assertEqual(first.returncode, 0, first.stderr)
            self.assertEqual(self.tag_ack_status(repo, first.stdout, source, status=first.returncode), 0)
            identical = subprocess.run([*command, f"{source}:refs/tags/v0.0.0"], cwd=repo,  # pysafe: local temp-repo git push; pack children exit when the client dies and its pipes close, timeout bounds the wait, DEVNULL stdin
                                       capture_output=True, text=True, timeout=120, stdin=subprocess.DEVNULL)
            self.assertEqual(identical.returncode, 0)
            self.assertEqual(self.tag_ack_status(repo, identical.stdout, source), 4)
            conflict = subprocess.run([*command, f"{newer}:refs/tags/v0.0.0"], cwd=repo,  # pysafe: local temp-repo git push; pack children exit when the client dies and its pipes close, timeout bounds the wait, DEVNULL stdin
                                      capture_output=True, text=True, timeout=120, stdin=subprocess.DEVNULL)

    def test_native_creation_ack_refuses_wrong_binding_or_missing_reply(self) -> None:
        with self.native_tag_repo() as (repo, source, newer):
            created = subprocess.run(["git", "push", "--porcelain", "origin", f"{source}:refs/tags/v0.0.0"],  # pysafe: local temp-repo git push; pack children exit when the client dies and its pipes close, timeout bounds the wait, DEVNULL stdin
                                     cwd=repo, capture_output=True, text=True, check=True, timeout=120, stdin=subprocess.DEVNULL)
            for reply, expected_source, version in (
                (created.stdout, newer, "0.0.0"), (created.stdout, source, "0.0.1"),
                ("", source, "0.0.0"), (created.stdout + "unexpected acknowledgment\n", source, "0.0.0"),
                (created.stdout.splitlines()[1] + "\n", source, "0.0.0"),
                (created.stdout + "Done\n", source, "0.0.0"),
                ("To \n" + "\n".join(created.stdout.splitlines()[1:]) + "\n", source, "0.0.0"),
                ("To bogus\n" + "\n".join(created.stdout.splitlines()[1:]) + "\n", source, "0.0.0"),
            ):
                self.assertEqual(self.tag_ack_status(repo, reply, expected_source, version=version), 4)

    def test_native_tag_ack_rejects_nonsemantic_version(self) -> None:
        with self.native_tag_repo() as (repo, source, _):
            created = subprocess.run(["git", "push", "--porcelain", "origin", f"{source}:refs/tags/vnot-a-version"],  # pysafe: local temp-repo git push; pack children exit when the client dies and its pipes close, timeout bounds the wait, DEVNULL stdin
                                     cwd=repo, capture_output=True, text=True, check=True, timeout=120, stdin=subprocess.DEVNULL)
            self.assertEqual(self.tag_ack_status(repo, created.stdout, source, version="not-a-version"), 4)

    def test_concurrent_native_tag_push_has_only_one_authorized_creator(self) -> None:
        with self.native_tag_repo() as (repo, source, _):
            command = ["git", "-c", "push.followTags=false", "push", "--porcelain", "origin", f"{source}:refs/tags/v0.0.0"]
            children = [subprocess.Popen(command, cwd=repo, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                         text=True, stdin=subprocess.DEVNULL) for _ in range(2)]
            replies = [(child, child.communicate(timeout=120)) for child in children]
            authorized = [self.tag_ack_status(repo, reply[0], source, status=child.returncode) for child, reply in replies]
            self.assertEqual(sorted(authorized), [0, 4])

    def test_creator_receipt_requires_actual_new_tag_ack_and_exact_selection(self) -> None:
        with self.native_tag_repo() as (repo, source, newer):
            result = subprocess.run(["git", "push", "--porcelain", "origin", f"{source}:refs/tags/v0.0.0"],  # pysafe: local temp-repo git push; pack children exit when the client dies and its pipes close, timeout bounds the wait, DEVNULL stdin
                                    cwd=repo, capture_output=True, text=True, check=True, timeout=120, stdin=subprocess.DEVNULL)
            ack, selection, output = (repo.parent / name for name in ("ack", "selection.json", "tag-creation.json"))
            ack.write_text(result.stdout)
            selection.write_text(json.dumps({"source_sha": source, "version": "0.0.0", "repository": REPOSITORY}))
            args = argparse.Namespace(ack=str(ack), selection=str(selection), output=str(output),
                                      source_sha=source, version="0.0.0", repository=REPOSITORY,
                                      destination=str(repo.parent / "origin.git"), push_status=0,
                                      publisher_id="90", publisher_attempt="1")
            self.assertEqual(release_reuse._tag_creation_receipt(args), 0)
            self.assertEqual(json.loads(output.read_text())["ack"], result.stdout)
            output.unlink()
            args.source_sha = newer
            with self.assertRaises(ValueError):
                release_reuse._tag_creation_receipt(args)
            self.assertFalse(output.exists())
            args.source_sha = source
            same = subprocess.run(["git", "push", "--porcelain", "origin", f"{source}:refs/tags/v0.0.0"],  # pysafe: local temp-repo git push; pack children exit when the client dies and its pipes close, timeout bounds the wait, DEVNULL stdin
                                  cwd=repo, capture_output=True, text=True, check=True, timeout=120, stdin=subprocess.DEVNULL)
            ack.write_text(same.stdout)
            with self.assertRaises(ValueError):
                release_reuse._tag_creation_receipt(args)
            self.assertFalse(output.exists())

    def test_retained_creator_recovers_missing_signer_but_never_foreign_or_unproved_tag(self) -> None:
        selection = selected_owner()
        source, version, train = selection["source_sha"], selection["version"], selection["train_run_id"]
        publisher = {"id": 90, "run_attempt": 1, "head_sha": "b" * 40, "head_branch": "main",
                     "path": release_reuse.OWNER_WORKFLOW, "event": "workflow_dispatch",
                     "repository": {"full_name": REPOSITORY}, "status": "completed", "conclusion": "failure",
                     "display_title": f"Promote run {RUN_ID}", "run_started_at": "2026-01-01T00:00:00Z",
                     "updated_at": "2026-01-01T00:02:00Z"}
        qualified = dict(candidate_run(), id=int(RUN_ID), run_attempt=1, status="completed", conclusion="success", display_title=release_reuse.release_title("qualify", version, source, train))
        destination = f"github.com:{REPOSITORY}.git"
        receipt = {"schema_version": 1, "repository": REPOSITORY, "publisher_id": "90", "publisher_attempt": "1",
                   "selection": selection, "destination": destination, "push_status": 0,
                   "ack": f"To {destination}\n*\t{source}:refs/tags/v{version}\t[new tag]\nDone\n"}
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            (root / "selection.json").write_text(json.dumps(selection))
            (root / "notes").write_bytes(b"notes")
            args = argparse.Namespace(repository=REPOSITORY, selection=str(root / "selection.json"),
                                      notes=str(root / "notes"), publisher_id="91", publisher_attempt="1")
            def run(*, proof: Any = receipt, ref: Any = source, artifact: Any = True, sign: Any = None,
                    rerun: Any = False, after_changed: Any = False, attempted: Any = False, prior_recovery: Any = False,
                    devid: bool = False, split: bool = False, skipped_job: bool = False):
                args.publisher_id, args.publisher_attempt = ("90", "2") if rerun else ("91", "1")
                historical_reads = 0
                recovery = dict(publisher, id=92, run_started_at="2026-01-01T00:03:00Z",
                                updated_at="2026-01-01T00:04:00Z")
                def api(repository, endpoint, **kwargs):
                    if endpoint.startswith("git/ref/"):
                        return {"object": {"type": "commit", "sha": ref}}
                    if endpoint == "actions/runs/90/artifacts?per_page=100":
                        return [{"artifacts": [{"id": 77, "name": "tag-creation-1", "expired": False,
                                                "created_at": "2026-01-01T00:01:00Z",
                                                "workflow_run": {"id": 90, "head_sha": publisher["head_sha"]}}]
                                  if artifact else []}]
                    if endpoint == "actions/runs/777" and sign:
                        return sign
                    if endpoint == "actions/runs/90/attempts/1/jobs?per_page=100":
                        name = "dispatch-tag-signing" if split else "tag-qualified"
                        steps = [] if skipped_job else [{
                            "name": "Dispatch signing after durable creation acknowledgment",
                            "status": "completed", "conclusion": "failure" if attempted else "skipped"}]
                        return [{"total_count": 1, "jobs": [{"name": name, "run_id": 90, "status": "completed",
                                  "conclusion": "skipped" if skipped_job else "failure", "steps": steps}]}]
                    if endpoint == "actions/runs/90/attempts/1":
                        nonlocal historical_reads
                        historical_reads += 1
                        return dict(publisher, conclusion="cancelled" if after_changed and historical_reads > 1 else "failure")
                    if endpoint == "actions/runs/92/artifacts?per_page=100":
                        return [{"artifacts": []}]
                    if endpoint == "actions/runs/92/attempts/1":
                        return recovery
                    if endpoint == "actions/runs/92/attempts/1/jobs?per_page=100":
                        return [{"total_count": 1, "jobs": [{"name": "tag-qualified", "run_id": 92,
                                  "status": "completed", "steps": [{
                                      "name": "Revalidate exact qualified authority immediately before tag creation",
                                      "status": "completed", "conclusion": "failure"}]}]}]
                    raise AssertionError(endpoint)
                def rows(repository, workflow, event="workflow_dispatch", **kwargs):
                    latest = dict(publisher, run_attempt=2, status="in_progress", conclusion=None) if rerun else publisher
                    publishers = [latest, recovery] if prior_recovery else [latest]
                    return ([sign] if sign else []) if workflow == "release.yml" else (publishers if event == "workflow_dispatch" else [])
                with patch.object(release_reuse, "_authorize_selection", return_value=qualified), \
                     patch.object(release_reuse, "_api", side_effect=api), \
                     patch.object(release_reuse, "_run_rows", side_effect=rows), \
                     patch.object(release_reuse, "_assert_main_execution"), \
                     patch.object(release_reuse, "_artifact_files", return_value={"tag-creation.json": json.dumps(proof).encode()}), \
                     patch.object(release_reuse, "devid_protocol", return_value=devid), \
                     patch.object(release_reuse, "_native_dispatch", return_value="777") as dispatch:
                    error = None
                    try:
                        release_reuse._recover_tag_creation(args)
                    except ValueError as caught:
                        error = caught
                    return error, dispatch
            error, dispatch = run()
            self.assertIsNone(error)
            dispatch.assert_called_once_with(REPOSITORY, "release.yml", f"v{version}", {
                "version": version, "sha": source, "train_run_id": train, "train_attempt": selection["train_attempt"],
                "base_tag": selection["base_tag"], "certified_run_id": RUN_ID, "mode": "ci-pipeline"})
            https = f"https://github.com/{REPOSITORY}.git"
            https_receipt = dict(receipt, destination=https, ack=receipt["ack"].replace(destination, https))
            split = dict(proof=https_receipt, split=True, skipped_job=True)
            for options in (dict(rerun=True), split):
                error, dispatch = run(**options)
                self.assertIsNone(error)
                dispatch.assert_called_once()
            foreign = "https://github.com/elsewhere/different.git"
            for options in (dict(after_changed=True), dict(split, after_changed=True), dict(artifact=False), dict(ref="f" * 40),
                            dict(proof=dict(https_receipt, destination=foreign, ack=https_receipt["ack"].replace(https, foreign)), split=True),
                            dict(proof=dict(receipt, publisher_attempt="2")), dict(proof=dict(receipt, push_status=True)),
                            dict(proof=dict(receipt, ack=receipt["ack"].replace("*\t", "=\t"))),
                            dict(proof=dict(receipt, selection=dict(selection, qualification_attempt=2)))):
                with self.subTest(options=options):
                    error, dispatch = run(**options)
                    self.assertIsInstance(error, ValueError)
                    dispatch.assert_not_called()
            for options in (dict(attempted=True), dict(prior_recovery=True), dict(proof=https_receipt, split=True, attempted=True)):
                error, dispatch = run(**options)
                self.assertIn("never retry", str(error))
                dispatch.assert_not_called()
            sign = dict(qualified, id=777, head_sha=source, head_branch=f"v{version}",
                        display_title=release_reuse.release_title("sign", version, source, train),
                        run_started_at="2026-01-01T00:00:00Z")
            for status, conclusion in (("queued", None), ("in_progress", None), ("requested", None),
                                       ("pending", None), ("completed", "success"), ("completed", "failure")):
                error, dispatch = run(sign=dict(sign, status=status, conclusion=conclusion))
                self.assertEqual(error is None, conclusion != "failure")
                dispatch.assert_not_called()
            # DEVID-SIGN-V1: a recovered creator never dispatches the source's signing; the local signer does.
            error, dispatch = run(devid=True)
            self.assertIsNone(error)
            dispatch.assert_not_called()
            error, dispatch = run(devid=True, attempted=True)
            self.assertIsNone(error)
            dispatch.assert_not_called()

    def test_devid_signer_dispatches_tag_ref_signing_exactly_once_behind_a_crash_receipt(self) -> None:
        selection = selected_owner()
        source, version, train = selection["source_sha"], selection["version"], selection["train_run_id"]
        qualified = dict(candidate_run(), id=int(RUN_ID), run_attempt=1, status="completed", conclusion="success", display_title=release_reuse.release_title("qualify", version, source, train))
        sign = dict(candidate_run(), id=777, head_sha=source, head_branch=f"v{version}", status="in_progress", conclusion=None,
                    display_title=release_reuse.release_title("sign", version, source, train), run_started_at="2026-01-01T00:00:00Z")
        darwin = "d" * 64
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            (root / "selection.json").write_text(json.dumps(selection))
            (root / "notes").write_bytes(b"notes")
            args = argparse.Namespace(repository=REPOSITORY, selection=str(root / "selection.json"), notes=str(root / "notes"),
                                      darwin_sha256=darwin, receipt_dir="")
            def run(receipts: Path, *, listed: Any = None, devid: bool = True, ref: str = source,
                    lost_response: bool = False, digest: str = darwin) -> tuple[Exception | None, Any]:
                args.receipt_dir, args.darwin_sha256 = str(receipts), digest
                def api(repository, endpoint, **kwargs):
                    if endpoint == f"git/ref/tags/v{version}":
                        return {"object": {"type": "commit", "sha": ref}}
                    if endpoint == "actions/runs/777" and listed:
                        return listed
                    raise AssertionError(endpoint)
                def rows(repository, workflow, event="workflow_dispatch", **kwargs):
                    return [listed] if listed and workflow == "release.yml" else []
                dispatched = {"side_effect": ValueError("native dispatch did not return HTTP 200 run details")} if lost_response \
                    else {"return_value": "777"}
                with patch.object(release_reuse, "_authorize_selection", return_value=qualified), \
                     patch.object(release_reuse, "_api", side_effect=api), \
                     patch.object(release_reuse, "_run_rows", side_effect=rows), \
                     patch.object(release_reuse, "devid_protocol", return_value=devid), \
                     patch.object(release_reuse, "_native_dispatch", **dispatched) as dispatch, \
                     contextlib.redirect_stdout(io.StringIO()):
                    try:
                        release_reuse._dispatch_devid_sign(args)
                    except ValueError as caught:
                        return caught, dispatch
                    return None, dispatch
            receipts = root / "receipts"
            receipts.mkdir()
            receipt = receipts / f"sign-{version}-{source}.json"
            error, dispatch = run(receipts)
            self.assertIsNone(error)
            dispatch.assert_called_once_with(REPOSITORY, "release.yml", f"v{version}", {
                "version": version, "sha": source, "train_run_id": train, "train_attempt": selection["train_attempt"],
                "base_tag": selection["base_tag"], "certified_run_id": RUN_ID, "darwin_sha256": darwin, "mode": "ci-pipeline"})
            self.assertEqual(json.loads(receipt.read_text())["run_id"], "777")
            # The run is not listed yet: the receipt alone refuses a replay.
            error, dispatch = run(receipts)
            self.assertIn("OUTCOME_UNKNOWN", str(error))
            dispatch.assert_not_called()
            # Once listed, the cut reports its run; a failed run is never redispatched.
            error, dispatch = run(receipts, listed=sign)
            self.assertIsNone(error)
            dispatch.assert_not_called()
            error, dispatch = run(receipts, listed=dict(sign, status="completed", conclusion="failure"))
            self.assertIn("never redispatch", str(error))
            dispatch.assert_not_called()
            # A lost POST response leaves a pending receipt that also refuses a replay.
            lost = root / "lost"
            lost.mkdir()
            error, dispatch = run(lost, lost_response=True)
            self.assertIsInstance(error, ValueError)
            dispatch.assert_called_once()
            self.assertIsNone(json.loads((lost / receipt.name).read_text())["run_id"])
            error, dispatch = run(lost)
            self.assertIn("OUTCOME_UNKNOWN", str(error))
            dispatch.assert_not_called()
            # Legacy sources, a tag on another commit and a malformed digest never dispatch or leave a receipt.
            for options in ({"devid": False}, {"ref": "f" * 40}, {"digest": "D" * 64}, {"digest": "d" * 63}):
                with self.subTest(options=options):
                    fresh = Path(directory) / f"fresh-{len(list(Path(directory).glob('fresh-*')))}"
                    fresh.mkdir()
                    error, dispatch = run(fresh, **options)
                    self.assertIsInstance(error, ValueError)
                    dispatch.assert_not_called()
                    self.assertEqual(list(fresh.iterdir()), [])

    def test_darwin_signing_mode_comes_from_the_exact_source_and_defaults_to_adhoc(self) -> None:
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            environment = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
            def git(*args: str) -> str:
                result = subprocess.run(["git", "-C", str(root), *args], env=environment, text=True,  # pysafe(subprocess-orphan): leaf git fixture in a temp repo with no descendants; the timeout bounds it
                                        capture_output=True, timeout=30, stdin=subprocess.DEVNULL)
                self.assertEqual(result.returncode, 0, result.stderr)
                return result.stdout.strip()
            git("init", "-q", "--initial-branch=main")
            git("config", "user.name", "Signing Mode Fixture")
            git("config", "user.email", "signing-mode@example.invalid")
            git("config", "commit.gpgsign", "false")
            git("config", "core.hooksPath", "/dev/null")
            (root / "README").write_text("before the switch\n")
            git("add", ".")
            git("commit", "-qm", "legacy source")
            commits = {"absent": git("rev-parse", "HEAD")}
            config = root / release_reuse.SIGNING_CONFIG
            config.parent.mkdir(parents=True)
            for name, body in (("adhoc", {"schema_version": 1, "darwin_signing": "adhoc"}),
                               ("developer-id", {"schema_version": 1, "darwin_signing": "developer-id"}),
                               ("unknown", {"schema_version": 1, "darwin_signing": "notarize-later"}),
                               ("schema", {"schema_version": 2, "darwin_signing": "developer-id"})):
                config.write_text(json.dumps(body) + "\n")
                git("add", ".")
                git("commit", "-qm", f"mode {name}")
                commits[name] = git("rev-parse", "HEAD")
            original = release_reuse._command
            with patch.object(release_reuse, "_command", side_effect=lambda argv, **kwargs: original(argv, cwd=str(root), **kwargs)), \
                 patch.dict(os.environ, environment, clear=True):
                self.assertEqual(release_reuse.darwin_signing(commits["absent"]), "adhoc")
                self.assertEqual(release_reuse.darwin_signing(commits["adhoc"]), "adhoc")
                self.assertFalse(release_reuse.devid_protocol(commits["adhoc"]))
                self.assertEqual(release_reuse.darwin_signing(commits["developer-id"]), "developer-id")
                self.assertTrue(release_reuse.devid_protocol(commits["developer-id"]))
                for name in ("unknown", "schema"):
                    with self.subTest(name=name), self.assertRaisesRegex(ValueError, "no valid darwin_signing"):
                        release_reuse.darwin_signing(commits[name])
                with self.assertRaisesRegex(ValueError, "not an exact commit"):
                    release_reuse.darwin_signing("HEAD")

    def test_running_and_red_descendants_do_not_starve_eligible_green(self) -> None:
        a, b, c = "a" * 40, "b" * 40, "c" * 40
        rows = [green_ci_runs(sha, path)["workflow_runs"][0] for sha in (a, b, c) for path in (".github/workflows/ci.yml", ".github/workflows/ci-long.yml")]
        for change in ({"status": "in_progress", "conclusion": None}, {"conclusion": "failure"}, {"conclusion": "cancelled"}, {"event": "pull_request"}, {"head_sha": "d" * 40}):
            with self.subTest(change=change):
                case = rows[:2] + [dict(rows[2], **change), rows[3], dict(rows[4], conclusion="failure"), rows[5]]
                self.assertEqual(release_reuse.select_source({"workflow_runs": case}, [c, b, a]), a)
                self.assertEqual(release_reuse.select_source({"workflow_runs": rows[:5] + [dict(rows[5], **change)]}, [c, b, a]), b)
        self.assertEqual(release_reuse.select_source({"workflow_runs": rows[:-1]}, [c, b, a]), b)
        self.assertEqual(release_reuse.select_source({"workflow_runs": list(reversed(rows))}, [c, b, a]), c)
        with self.assertRaisesRegex(ValueError, "superseded"):
            release_reuse.select_source({"workflow_runs": rows}, [c, b, a], a)
        newest_running = rows[:4] + [rows[4], dict(rows[5], status="in_progress", conclusion=None)]; red_older = rows[:2] + [rows[2], dict(rows[3], conclusion="failure"), rows[4], dict(rows[5], status="in_progress", conclusion=None)]
        self.assertEqual(release_reuse.select_source({"workflow_runs": newest_running}, [c, b, a]), b)
        self.assertEqual(release_reuse.select_source({"workflow_runs": red_older}, [c, b, a]), a)
        self.assertEqual(release_reuse.select_source({"workflow_runs": newest_running}, [c, b, a], b), b); self.assertEqual(release_reuse.select_source({"workflow_runs": newest_running}, [c, b]), b)

    def test_latest_attempt_and_exact_ci_workflow_are_authoritative(self) -> None:
        good = dict(green_ci_runs()["workflow_runs"][0], id=1, run_number=1, run_attempt=1)
        running = dict(good, run_attempt=2, status="in_progress", conclusion=None)
        self.assertFalse(release_reuse.has_green_main_ci({"workflow_runs": [running, good]}, SOURCE_SHA))
        for change in ({"path": ".github/workflows/omp-certify.yml"}, {"event": "schedule"},
                       {"head_branch": "other"}, {"conclusion": "failure"}, {"conclusion": "cancelled"}):
            self.assertFalse(release_reuse.has_green_main_ci({"workflow_runs": [dict(good, **change)]}, SOURCE_SHA))
        with self.assertRaisesRegex(ValueError, "outside"):
            release_reuse.select_source({"workflow_runs": [good]}, [SOURCE_SHA], "d" * 40)

    def final_fixture(self, root: Path) -> tuple[list[str], dict[str, Any]]:
        proof, index = candidate_proof_and_index()
        proof["version"] = BASE_VERSION
        index["version"] = BASE_VERSION
        index["source_tag"] = "v" + BASE_VERSION
        run = dict(candidate_run(), head_sha="f" * 40, display_title=release_reuse.release_title("qualify", BASE_VERSION, SOURCE_SHA, "810"))
        artifacts = candidate_artifacts("f" * 40)
        artifacts["artifacts"].append({"id": 999, "name": "release-selection-attempt-1", "expired": False,
                                      "created_at": "2026-10-17T01:05:00Z",
                                      "workflow_run": {"id": int(RUN_ID), "head_sha": "f" * 40}})
        _, _, notes = owner_fixture()
        binding = selected_owner()
        values = {"proof": proof, "index": index, "run": run, "artifacts": artifacts,
                  "binding": binding, "omp-config": OMP_VERSIONS}
        args = ["verify-final"]
        for name, value in values.items():
            path = root / f"{name}.json"
            path.write_text(json.dumps(value))
            args += [f"--{name}", str(path)]
        (root / "notes.md").write_bytes(notes)
        args += ["--notes", str(root / "notes.md"), "--repository", REPOSITORY, "--source-sha", SOURCE_SHA,
                 "--version", BASE_VERSION, "--train-id", "810", "--run-id", RUN_ID, "--phase", "qualify"]
        return args, values

    def signed_fixture(self, root: Path) -> tuple[list[str], dict[str, Any]]:
        args, values = self.final_fixture(root)
        values["qualified_run"] = copy.deepcopy(values["run"])
        run = values["run"]
        run.update(id=67890, head_sha=SOURCE_SHA, head_branch="v" + BASE_VERSION,
                   display_title=release_reuse.release_title("sign", BASE_VERSION, SOURCE_SHA, "810"))
        rows = values["artifacts"]["artifacts"]
        rows[:] = [row for row in rows if not row["name"].startswith("native-receipt-")]
        index_hash = hashlib.sha256((root / "index.json").read_bytes()).hexdigest()
        consumers = {}
        for number, platform in enumerate(release_reuse.SHIPPING_PLATFORMS):
            for offset, name in enumerate((f"sbom-{platform}-attempt-1", f"signed-consumer-{platform}-attempt-1")):
                rows.append({"id": 2000 + number * 2 + offset, "name": name, "expired": False,
                             "created_at": "2026-10-17T01:05:00Z"})
            consumers[platform] = {
                "schema_version": 1, "kind": "signed-native-consumer", "platform": platform,
                "version": BASE_VERSION, "source_sha": SOURCE_SHA,
                "archive_sha256": values["index"]["assets"][platform]["sha256"],
                "index_sha256": index_hash, "run_id": "67890", "run_attempt": 1,
                "previous_version": "0.2.19", "installed_version": BASE_VERSION,
                "checks": {"public_installer": True, "compiled_upgrade": True},
            }
        for row in rows:
            row["workflow_run"] = {"id": 67890, "head_sha": SOURCE_SHA}
        values["signed_consumers"] = consumers
        for name in ("run", "artifacts"):
            (root / f"{name}.json").write_text(json.dumps(values[name]))
        args[args.index("--phase") + 1] = "sign"
        args[args.index("--run-id") + 1] = "67890"
        return args, values

    def test_final_certification_accepts_historical_source_but_not_partial_or_foreign_proof(self) -> None:
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            args, original = self.final_fixture(root)
            with final_authority(original), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(release_reuse.main(args), 0)
                cases = [
                    ("run", dict(original["run"], head_branch="untrusted")),
                    ("run", dict(original["run"], path=".github/workflows/omp-certify.yml")),
                    ("run", dict(original["run"], repository={"full_name": "another/repository"})),
                    ("run", dict(original["run"], run_attempt=2)),
                    ("proof", dict(original["proof"], source_sha="e" * 40)),
                    ("proof", dict(original["proof"], version="0.2.21")),
                    ("proof", dict(original["proof"], certified_platforms=list(release_reuse.SHIPPING_PLATFORMS[:2]))),
                    ("proof", dict(original["proof"], platform_omp_versions={})),
                    ("proof", dict(original["proof"], omp_versions={"minimum": "18.4.2", "certified": "18.8.5"})),
                    ("binding", dict(original["binding"], qualification_run_id="999")),
                    ("binding", dict(original["binding"], source_sha="e" * 40)),
                ]
                artifacts = copy.deepcopy(original["artifacts"])
                artifacts["artifacts"] = [row for row in artifacts["artifacts"] if row["name"] != "native-receipt-linux-arm64-gnu-certified-attempt-1"]
                cases.append(("artifacts", artifacts))
                for field, value in (("expired", True), ("created_at", "2026-10-16T00:00:00Z"), ("created_at", None)):
                    changed = copy.deepcopy(original["artifacts"])
                    changed["artifacts"][0][field] = value
                    cases.append(("artifacts", changed))
                for name, changed in cases:
                    with self.subTest(name=name, changed=changed):
                        path = root / f"{name}.json"
                        path.write_text(json.dumps(changed))
                        with self.assertRaises(ValueError):
                            release_reuse.main(args)
                        path.write_text(json.dumps(original[name]))
                (root / "notes.md").write_text("- Tampered notes.\n")
                with self.assertRaises(ValueError):
                    release_reuse.main(args)

    def test_qualification_refuses_foreign_staging_context_or_public_installation_claim(self) -> None:
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            args, values = self.final_fixture(root)
            key = release_reuse.SHIPPING_PLATFORMS[0] + "-minimum"
            producer = {"repository": REPOSITORY,
                        "workflow_ref": f"{REPOSITORY}/{release_reuse.RELEASE_WORKFLOW}@refs/heads/main",
                        "run_id": RUN_ID, "run_attempt": "1"}
            changes = [
                {"source_sha": "e" * 40}, {"archive_sha256": "f" * 64}, {"manifest_sha256": "f" * 64},
                {"scope": "published-installation"}, {"public_installation": "VERIFIED"},
                {"producer": dict(producer, run_id="999")}, {"producer": dict(producer, run_attempt=2)},
                {"producer": dict(producer, run_attempt="2")},
                {"producer": dict(producer, workflow_ref="another/repository/workflow@refs/heads/main")},
            ]
            with final_authority(values), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(release_reuse.main(args), 0)
                for change in changes:
                    with self.subTest(change=change):
                        values["staging_overrides"] = {key: change}
                        with self.assertRaises(ValueError):
                            release_reuse.main(args)

    def test_tag_ref_signing_cannot_claim_main_execution_identity(self) -> None:
        run = dict(candidate_run(), head_branch="v" + BASE_VERSION, display_title=release_reuse.release_title("sign", BASE_VERSION, SOURCE_SHA, "810"))
        self.assertTrue(release_reuse.final_run_matches(run, repository=REPOSITORY, source_sha=SOURCE_SHA, version=BASE_VERSION, train_id="810", phase="sign"))
        for changed in (dict(run, head_branch="main"), dict(run, head_sha="f" * 40),
                        dict(run, display_title=release_reuse.release_title("qualify", BASE_VERSION, SOURCE_SHA, "810"))):
            self.assertFalse(release_reuse.final_run_matches(changed, repository=REPOSITORY, source_sha=SOURCE_SHA,
                                                            version=BASE_VERSION, train_id="810", phase="sign"))

    def test_red_producer_run_never_matches_final_authority(self) -> None:
        # BUMPCI1 (ompkit-fp72.65): a qualification whose certification is red
        # must never become tag/promote authority. Planted: the identical run
        # with a failure (or cancelled) conclusion, or a non-completed status,
        # is refused for both the qualify and sign phases.
        for phase, branch in (("qualify", "main"), ("sign", "v" + BASE_VERSION)):
            run = dict(candidate_run(), head_branch=branch, display_title=release_reuse.release_title(phase, BASE_VERSION, SOURCE_SHA, "810"))
            self.assertTrue(release_reuse.final_run_matches(run, repository=REPOSITORY, source_sha=SOURCE_SHA, version=BASE_VERSION, train_id="810", phase=phase))
            for changed in (dict(run, conclusion="failure"), dict(run, conclusion="cancelled"),
                            dict(run, conclusion="timed_out"), dict(run, status="in_progress"),
                            dict(run, status="in_progress", conclusion="success")):
                with self.subTest(phase=phase, changed={k: changed[k] for k in ("status", "conclusion")}):
                    self.assertFalse(release_reuse.final_run_matches(changed, repository=REPOSITORY, source_sha=SOURCE_SHA, version=BASE_VERSION,
                                                                     train_id="810", phase=phase))

    def test_signed_final_requires_actual_installer_and_upgrade_receipts(self) -> None:
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            args, values = self.signed_fixture(root)
            with final_authority(values, qualified=values["qualified_run"]), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(release_reuse.main(args), 0)
                rows = values["artifacts"]["artifacts"]
                rows[:] = [row for row in rows if not row["name"].startswith("signed-consumer-")]
                (root / "artifacts.json").write_text(json.dumps(values["artifacts"]))
                with self.assertRaises(ValueError):
                    release_reuse.main(args)

    def test_signed_consumer_refuses_noop_wrong_bytes_foreign_attempt_and_unpublished_previous(self) -> None:
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            args, values = self.signed_fixture(root)
            platform = release_reuse.SHIPPING_PLATFORMS[0]
            original = copy.deepcopy(values["signed_consumers"][platform])
            mutations = [
                {"checks": {"public_installer": True, "compiled_upgrade": False}},
                {"installed_version": "0.2.19"}, {"archive_sha256": "f" * 64},
                {"index_sha256": "f" * 64}, {"run_id": RUN_ID}, {"run_attempt": 2},
                {"previous_version": "0.0.0-ci.0"}, {"previous_version": BASE_VERSION},
                {"previous_version": "0.2.18"},
            ]
            with final_authority(values, qualified=values["qualified_run"]), contextlib.redirect_stdout(io.StringIO()):
                for mutation in mutations:
                    with self.subTest(mutation=mutation):
                        values["signed_consumers"][platform] = dict(original, **mutation)
                        with self.assertRaises(ValueError):
                            release_reuse.main(args)

    def test_active_q_and_version_wait_for_exact_publisher_not_release_existence(self) -> None:
        with owned_tmp("release-reuse-test") as directory:
            plan = {"kind": "resume", "source_sha": SOURCE_SHA, "version": BASE_VERSION, "train_id": "810", "train_attempt": "1",
                    "qualification_run_id": RUN_ID, "rehearsal": "false", "publisher_floor": 0, "recovery_ids": []}
            path = Path(directory) / "plan.json"
            path.write_text(json.dumps(plan))
            # The signer appears on the next poll, i.e. inside the publisher-delivery grace window this test is about.
            qualified = dict(candidate_run("f" * 40), updated_at="2999-01-01T00:00:00Z", display_title=release_reuse.release_title("qualify", BASE_VERSION, SOURCE_SHA, "810"))
            signed = dict(candidate_run(), id=67890, head_branch=f"v{BASE_VERSION}", display_title=release_reuse.release_title("sign", BASE_VERSION, SOURCE_SHA, "810"))
            calls = {"cycle": 0, "publisher": 0}
            def rows(repository, workflow, event="workflow_dispatch", **kwargs):
                if workflow == "release.yml":
                    calls["cycle"] += 1
                    return [] if calls["cycle"] == 1 else [signed]
                return []
            def api(repository, endpoint, **kwargs):
                if endpoint == f"actions/runs/{RUN_ID}":
                    calls["qualifier"] = calls.get("qualifier", 0) + 1
                    return qualified if calls["qualifier"] >= 2 else dict(qualified, status="in_progress", conclusion=None)
                if endpoint == "actions/runs/9001":
                    calls["publisher"] += 1
                    return dict(candidate_run(), id=9001, path=release_reuse.OWNER_WORKFLOW, status="in_progress" if calls["publisher"] == 1 else "completed",
                                conclusion=None if calls["publisher"] == 1 else "cancelled")
                if endpoint == "actions/runs/9001/attempts/1/jobs?per_page=100":
                    check = {"run_id": 9001, "status": "completed", "conclusion": "success"}
                    verified = {"name": f"verify-published v{BASE_VERSION} {SOURCE_SHA}", **check}
                    if calls["publisher"] == 1:
                        verified.update(status="in_progress", conclusion=None)
                    return [{"jobs": [{"name": "publish", **check}, verified,
                                      {"name": "dispatch-long release 812", **check, "conclusion": "cancelled"}]}]
                if endpoint == f"commits/refs%2Ftags%2Fv{BASE_VERSION}":
                    return {"sha": SOURCE_SHA}
                raise AssertionError(endpoint)
            args = argparse.Namespace(repository=REPOSITORY, plan=str(path), stage="watch", timeout=60)
            with patch.object(release_reuse, "_load_owner_authority", return_value=owner_fixture()), \
                 patch.object(release_reuse, "_run_rows", side_effect=rows), \
                 patch.object(release_reuse, "_api", side_effect=api), \
                 patch.object(release_reuse, "_published", return_value={f"v{BASE_VERSION}"}) as published, \
                 patch.object(release_reuse, "_native_dispatch", return_value="9001") as dispatch, \
                 patch.object(release_reuse, "devid_protocol", return_value=False), \
                 patch.object(release_reuse.time, "sleep"), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(release_reuse._drive(args), 0)
                dispatch.assert_called_once_with(REPOSITORY, "release-train.yml", "main", {"candidate_run_id": "67890"})
                self.assertEqual(calls["publisher"], 2)
                published.assert_called_once()

    def _watch_qualification(self, *, qualified_overrides: dict[str, Any] | None = None, publisher_rows: list[dict[str, Any]] | None = None,
                             sign_rows: list[dict[str, Any]] | None = None, devid: bool = False, tag: str | None = None,
                             recovery_ids: list[str] | None = None, publisher_runs: dict[str, str] | None = None,
                             publisher_outcome: dict[str, Any] | None = None, dispatch_id: str = "9001") -> tuple[Any, Exception | None, str]:
        """Drive the real watch loop for a finished qualification; returns the dispatch mock, the terminal error and stdout."""
        with owned_tmp("release-reuse-test") as directory:
            plan = {"kind": "resume", "source_sha": SOURCE_SHA, "version": BASE_VERSION, "train_id": "810", "train_attempt": "1",
                    "qualification_run_id": RUN_ID, "rehearsal": "false", "publisher_floor": 0, "recovery_ids": list(recovery_ids or []),
                    **({"publisher_runs": dict(publisher_runs)} if publisher_runs is not None else {})}
            path = Path(directory) / "plan.json"
            path.write_text(json.dumps(plan))
            qualified = dict(candidate_run("f" * 40), display_title=release_reuse.release_title("qualify", BASE_VERSION, SOURCE_SHA, "810"), **(qualified_overrides or {}))
            def rows(repository, workflow, event="workflow_dispatch", **kwargs):
                if workflow == "release.yml":
                    return list(sign_rows or [])
                return list(publisher_rows or [])
            def api(repository, endpoint, **kwargs):
                if endpoint == f"actions/runs/{RUN_ID}":
                    return qualified
                if endpoint == "actions/runs/9001":
                    return dict(publisher_outcome) if publisher_outcome is not None else dict(candidate_run(), id=9001, path=release_reuse.OWNER_WORKFLOW, status="in_progress", conclusion=None)
                if endpoint == f"actions/runs/{dispatch_id}": return dict(candidate_run(), id=int(dispatch_id), path=release_reuse.OWNER_WORKFLOW, status="in_progress", conclusion=None)
                if "/attempts/" in endpoint and endpoint.endswith("/jobs?per_page=100"): return [{"jobs": []}]
                if endpoint == f"git/ref/tags/v{BASE_VERSION}":
                    if tag is None:
                        raise ValueError("command failed (1): gh api: Not Found (HTTP 404)")
                    return {"object": {"type": "commit", "sha": tag}}
                raise AssertionError(endpoint)
            clock = iter([0, 1, 2, 3, 10_000])
            args = argparse.Namespace(repository=REPOSITORY, plan=str(path), stage="watch", timeout=60)
            error: Exception | None = None
            output = io.StringIO()
            with patch.object(release_reuse, "_load_owner_authority", return_value=owner_fixture()), \
                 patch.object(release_reuse, "_run_rows", side_effect=rows), \
                 patch.object(release_reuse, "_api", side_effect=api), \
                 patch.object(release_reuse, "_native_dispatch", return_value=dispatch_id) as dispatch, \
                 patch.object(release_reuse, "devid_protocol", return_value=devid), \
                 patch.object(release_reuse.time, "monotonic", side_effect=lambda: next(clock)), \
                 patch.object(release_reuse.time, "sleep"), contextlib.redirect_stdout(output):
                try:
                    release_reuse._drive(args)
                except ValueError as caught:
                    error = caught
            return dispatch, error, output.getvalue()

    def test_qualified_run_without_workflow_run_delivery_wakes_its_publisher_exactly_once(self) -> None:
        dispatch, error, _ = self._watch_qualification()
        dispatch.assert_called_once_with(REPOSITORY, "release-train.yml", "main", {"candidate_run_id": RUN_ID})
        self.assertRegex(str(error), "deadline expired")

    def test_tagged_devid_cut_releases_the_train_lock_while_awaiting_the_local_signer(self) -> None:
        title = release_reuse.release_title("qualify", BASE_VERSION, SOURCE_SHA, "810")
        delivered = [dict(candidate_run(), id=9100, display_title=f"Publish {title}", status="completed", conclusion="success")]
        dispatch, error, output = self._watch_qualification(publisher_rows=delivered, devid=True, tag=SOURCE_SHA)
        self.assertIsNone(error)
        dispatch.assert_not_called()
        self.assertIn(f"TRAIN=awaiting-developer-id source_sha={SOURCE_SHA} version={BASE_VERSION}", output)
        sign = dict(candidate_run(), id=67890, head_branch=f"v{BASE_VERSION}", status="in_progress", conclusion=None,
                    display_title=release_reuse.release_title("sign", BASE_VERSION, SOURCE_SHA, "810"),
                    run_started_at="2026-10-17T01:11:00Z")
        # Keep watching: before the tag exists, on another tag, for a legacy source, or once the signer has dispatched.
        for options in ({"devid": True, "tag": None}, {"devid": True, "tag": "f" * 40}, {"devid": False, "tag": SOURCE_SHA},
                        {"devid": True, "tag": SOURCE_SHA, "sign_rows": [sign]}):
            with self.subTest(options=options):
                dispatch, error, output = self._watch_qualification(publisher_rows=delivered, **options)
                self.assertRegex(str(error), "deadline expired")
                self.assertNotIn("awaiting-developer-id", output)
                dispatch.assert_not_called()

    def test_qualification_publisher_wake_refuses_failed_fresh_delivered_or_already_signing_runs(self) -> None:
        title = release_reuse.release_title("qualify", BASE_VERSION, SOURCE_SHA, "810")
        sign = dict(candidate_run(), id=67890, head_branch=f"v{BASE_VERSION}",
                    display_title=release_reuse.release_title("sign", BASE_VERSION, SOURCE_SHA, "810"), status="in_progress", conclusion=None,
                    run_started_at="2026-10-17T01:11:00Z")
        cases = {
            "failed qualification": dict(qualified_overrides={"conclusion": "failure"}),
            "delivery still inside its grace": dict(qualified_overrides={"updated_at": "2999-01-01T00:00:00Z"}),
            "completion time unknown": dict(qualified_overrides={"updated_at": None}),
            "natural workflow_run delivery exists": dict(publisher_rows=[dict(candidate_run(), id=9100, display_title=f"Publish {title}", status="in_progress", conclusion=None)]),
            "manual publisher already running": dict(publisher_rows=[self._publisher(id=9001, status="in_progress", conclusion=None)]),
            "signing already requested": dict(sign_rows=[sign]),
        }
        for name, options in cases.items():
            with self.subTest(name):
                dispatch, error, _ = self._watch_qualification(**options)
                dispatch.assert_not_called()
                self.assertIsNotNone(error)

    def test_completed_qualification_recovers_without_building_a_new_candidate(self) -> None:
        row = dict(candidate_run(), display_title=release_reuse.release_title("qualify", "0.2.21", SOURCE_SHA, "810"))
        self.assertIs(release_reuse.pending_candidate([row], {"v0.2.20"}, "0.2.20"), row)
        self.assertIsNone(release_reuse.pending_candidate([row], {"v0.2.21"}, "0.2.20"))
        self.assertIsNone(release_reuse.pending_candidate([dict(row, conclusion="failure")], set(), "0.2.20"))

    def test_existing_release_cannot_hide_a_failed_exact_publisher(self) -> None:
        with owned_tmp("release-reuse-test") as directory:
            plan = {"kind": "resume", "source_sha": SOURCE_SHA, "version": BASE_VERSION, "train_id": "810", "train_attempt": "1",
                    "qualification_run_id": RUN_ID, "rehearsal": "false", "publisher_floor": 0, "recovery_ids": [],
                    "publisher_runs": {"9001": "sign"}}
            path = Path(directory) / "plan.json"
            path.write_text(json.dumps(plan))
            failed = dict(candidate_run(), id=9001, path=release_reuse.OWNER_WORKFLOW, conclusion="failure")
            args = argparse.Namespace(repository=REPOSITORY, plan=str(path), stage="watch", timeout=60)
            with patch.object(release_reuse, "_load_owner_authority", return_value=owner_fixture()), \
                 patch.object(release_reuse, "_api", side_effect=[failed, [{"jobs": []}]]), \
                 patch.object(release_reuse, "_published", return_value={f"v{BASE_VERSION}"}) as published:
                with self.assertRaisesRegex(ValueError, "publisher failed"):
                    release_reuse._drive(args)
                published.assert_not_called()
            skipped = dict(failed, conclusion="success")
            def skipped_api(repository, endpoint, **kwargs):
                if endpoint == "actions/runs/9001":
                    return skipped
                return [{"jobs": [{"name": "publish", "run_id": 9001, "status": "completed", "conclusion": "skipped"}]}]
            with patch.object(release_reuse, "_load_owner_authority", return_value=owner_fixture()), \
                 patch.object(release_reuse, "_api", side_effect=skipped_api), \
                 patch.object(release_reuse, "_published", return_value={f"v{BASE_VERSION}"}) as published:
                with self.assertRaisesRegex(ValueError, "did not execute"):
                    release_reuse._drive(args)
                published.assert_not_called()

    def test_watch_handoff_recovery_sign_workflow_run_skip_and_tag_sweep_lock(self) -> None:
        title = release_reuse.release_title("sign", BASE_VERSION, SOURCE_SHA, "810")
        completed = dict(candidate_run(), id=777, head_branch=f"v{BASE_VERSION}", display_title=title, status="completed", conclusion="success", run_started_at="2026-10-17T01:11:00Z")
        dispatch, error, _ = self._watch_qualification(sign_rows=[completed], recovery_ids=["777"])
        dispatch.assert_called_once_with(REPOSITORY, "release-train.yml", "main", {"candidate_run_id": "777"}); self.assertRegex(str(error), "deadline expired")
        qtitle = release_reuse.release_title("qualify", BASE_VERSION, SOURCE_SHA, "810"); running = dict(candidate_run(), id=9001, path=release_reuse.OWNER_WORKFLOW, event="workflow_run", display_title=f"Publish {qtitle}", status="in_progress", conclusion=None)
        dispatch, error, _ = self._watch_qualification(publisher_runs={"9001": "qualify"}, publisher_outcome=running)
        dispatch.assert_not_called(); self.assertRegex(str(error), "deadline expired"); self.assertNotIn("different native producer", str(error))
        skipped = dict(running, status="completed", conclusion="skipped")
        dispatch, error, _ = self._watch_qualification(publisher_runs={"9001": "qualify"}, publisher_outcome=skipped, dispatch_id="9002")
        dispatch.assert_called_once_with(REPOSITORY, "release-train.yml", "main", {"candidate_run_id": RUN_ID}); self.assertRegex(str(error), "deadline expired")
        skipped_sign = dict(completed, id=9001, path=release_reuse.OWNER_WORKFLOW, event="workflow_run", display_title=f"Publish {title}", status="completed", conclusion="skipped"); dispatch, error, _ = self._watch_qualification(sign_rows=[completed], publisher_rows=[skipped_sign]); dispatch.assert_called_once_with(REPOSITORY, "release-train.yml", "main", {"candidate_run_id": "777"}); self.assertRegex(str(error), "deadline expired")
        workflow = (Path(__file__).resolve().parents[2] / ".github/workflows/tag-sweep.yml").read_text(encoding="utf-8")
        self.assertIn("  sweep:\n    runs-on: ubuntu-latest\n    concurrency:\n      group: release-train-watch\n      cancel-in-progress: false\n", workflow); self.assertIn('jq -r \'any(.[]; .status != "completed")\'', workflow)
    def test_qualification_cannot_borrow_owner_for_different_source_version_base_or_run(self) -> None:
        with owned_tmp("release-reuse-test") as directory:
            allocation, bound, notes = owner_fixture()
            args = argparse.Namespace(repository=REPOSITORY, train_id="810", train_attempt="1", qualification_id=RUN_ID,
                                      qualification_attempt=1, source_sha=SOURCE_SHA, version=BASE_VERSION,
                                      base_tag="v0.2.19", output=directory, timeout=0)
            producer = dict(candidate_run("f" * 40), status="in_progress", conclusion=None)
            with patch.object(release_reuse, "_load_owner_authority", return_value=(allocation, bound, notes)), \
                 patch.object(release_reuse, "_api", return_value=producer), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(release_reuse._require_allocation(args), 0)
                selected = Path(directory) / "selection.json"
                expected = selected.read_bytes()
                for key, changed in (("source_sha", "b" * 40), ("version", "0.2.19"), ("base_tag", "v0.2.18")):
                    original = getattr(args, key)
                    setattr(args, key, changed)
                    with self.assertRaisesRegex(ValueError, "does not own"):
                        release_reuse._require_allocation(args)
                    setattr(args, key, original)
                    self.assertEqual(selected.read_bytes(), expected)
                args.qualification_id = "99999"
                with patch.object(release_reuse, "_api", return_value=dict(producer, id=99999)):
                    with self.assertRaisesRegex(ValueError, "does not own"):
                        release_reuse._require_allocation(args)
                args.qualification_id = RUN_ID
                args.qualification_attempt = 2
                with patch.object(release_reuse, "_api", return_value=dict(producer, run_attempt=2)):
                    self.assertEqual(release_reuse._require_allocation(args), 0)
                self.assertEqual(json.loads(selected.read_text())["qualification_attempt"], 2)
                without_retry = dict(allocation)
                without_retry.pop("qualification_attempt_policy")
                with patch.object(release_reuse, "_load_owner_authority", return_value=(without_retry, bound, notes)), \
                     patch.object(release_reuse, "_api", return_value=dict(producer, run_attempt=2)):
                    with self.assertRaises(ValueError):
                        release_reuse._require_allocation(args)

    def test_real_git_promotion_cannot_displace_newer_source_or_rebind_a_tag(self) -> None:
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            git_env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
            def git(*args: str) -> str:
                result = release_reuse.subprocess.run(["git", "-C", str(root), *args], text=True,
                                                     stdout=release_reuse.subprocess.PIPE, stderr=release_reuse.subprocess.PIPE, timeout=30, env=git_env)
                self.assertEqual(result.returncode, 0, result.stderr)
                return result.stdout.strip()
            git("init", "-q")
            git("config", "user.name", "Promotion Fixture")
            git("config", "user.email", "promotion@example.invalid")
            git("config", "core.hooksPath", "/dev/null")
            git("config", "commit.gpgsign", "false")
            sources = []
            for number in range(3):
                (root / "source.txt").write_text(f"source {number}\n")
                git("add", "source.txt")
                git("commit", "-qm", f"fixture source {number}")
                sources.append(git("rev-parse", "HEAD"))
                if number < 2:
                    git("tag", f"v0.2.{19 + number}")
            git("update-ref", "refs/remotes/origin/main", sources[-1])
            with patch.dict(os.environ, {"GIT_DIR": str(root / ".git"), "GIT_WORK_TREE": str(root)}), \
                 patch.object(release_reuse, "_published", return_value={"v0.2.19", "v0.2.20"}), \
                 contextlib.redirect_stdout(io.StringIO()):
                with self.assertRaises(ValueError):
                    release_reuse.main(["promotion", "--repository", REPOSITORY, "--source-sha", sources[0], "--version", "9.9.9"])
                with self.assertRaises(ValueError):
                    release_reuse.main(["promotion", "--repository", REPOSITORY, "--source-sha", sources[1], "--version", "0.2.21"])
                self.assertEqual(release_reuse.main(["promotion", "--repository", REPOSITORY, "--source-sha", sources[2], "--version", "0.2.21"]), 0)
                git("tag", "v0.2.21", sources[2])
                self.assertEqual(release_reuse.main(["promotion", "--repository", REPOSITORY, "--source-sha", sources[2], "--version", "0.2.21"]), 0)
                with self.assertRaises(ValueError):
                    release_reuse.main(["promotion", "--repository", REPOSITORY, "--source-sha", sources[1], "--version", "0.2.21"])
    def test_authorized_latest_rerun_requires_its_complete_fresh_artifact_snapshot(self) -> None:
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            args, values = self.final_fixture(root)
            values["run"].update(run_attempt=2, run_started_at="2026-10-17T02:00:00Z", updated_at="2026-10-17T02:10:00Z")
            values["binding"]["qualification_attempt"] = 2
            for row in values["artifacts"]["artifacts"]:
                row["name"] = row["name"].removesuffix("-attempt-1") + "-attempt-2"
                row["id"] += 2000
                row["created_at"] = "2026-10-17T02:05:00Z"
            for name, value in values.items():
                (root / f"{name}.json").write_text(json.dumps(value))
            with final_authority(values), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(release_reuse.main(args), 0)
                mixed = copy.deepcopy(values["artifacts"])
                mixed["artifacts"][0]["created_at"] = "2026-10-17T01:05:00Z"
                (root / "artifacts.json").write_text(json.dumps(mixed))
                with self.assertRaisesRegex(ValueError, "attempt attribution"):
                    release_reuse.main(args)
                mixed["artifacts"][0].pop("created_at")
                (root / "artifacts.json").write_text(json.dumps(mixed))
                with self.assertRaises(ValueError):
                    release_reuse.main(args)
            (root / "artifacts.json").write_text(json.dumps(values["artifacts"]))
            for changed in (dict(values["run"], status="in_progress", conclusion=None),
                            dict(values["run"], conclusion="failure")):
                with final_authority(values, latest=changed):
                    with self.assertRaisesRegex(ValueError, "latest attempt"):
                        release_reuse.main(args)

    def test_signing_rerun_requires_fresh_sbom_snapshot_and_current_qualification_attempt(self) -> None:
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            args, values = self.signed_fixture(root)
            values["run"] = dict(candidate_run(), id=67890, head_branch=f"v{BASE_VERSION}", run_attempt=2,
                                 run_started_at="2026-10-17T02:00:00Z", updated_at="2026-10-17T02:10:00Z",
                                 display_title=release_reuse.release_title("sign", BASE_VERSION, SOURCE_SHA, "810"))
            names = release_reuse.required_candidate_artifacts(2)
            names -= {f"native-receipt-{platform}-{track}-attempt-2" for platform in release_reuse.SHIPPING_PLATFORMS for track in release_reuse.NATIVE_TRACKS}
            names |= {"release-selection-attempt-2", *(f"sbom-{platform}-attempt-2" for platform in release_reuse.SHIPPING_PLATFORMS),
                      *(f"signed-consumer-{platform}-attempt-2" for platform in release_reuse.SHIPPING_PLATFORMS)}
            values["artifacts"] = {"artifacts": [{"id": 3000 + index, "name": name, "expired": False,
                                                 "created_at": "2026-10-17T02:05:00Z",
                                                 "workflow_run": {"id": 67890, "head_sha": SOURCE_SHA}}
                                                for index, name in enumerate(sorted(names))]}
            for receipt in values["signed_consumers"].values():
                receipt["run_attempt"] = 2
            for name, value in values.items():
                (root / f"{name}.json").write_text(json.dumps(value))
            args[args.index("--run-id") + 1] = "67890"
            args[args.index("--phase") + 1] = "sign"
            qualified = dict(candidate_run("f" * 40), display_title=release_reuse.release_title("qualify", BASE_VERSION, SOURCE_SHA, "810"))
            with final_authority(values, qualified=qualified), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(release_reuse.main(args), 0)
                mixed = copy.deepcopy(values["artifacts"])
                next(row for row in mixed["artifacts"] if row["name"].startswith("sbom-"))["created_at"] = "2026-10-17T01:05:00Z"
                (root / "artifacts.json").write_text(json.dumps(mixed))
                with self.assertRaises(ValueError):
                    release_reuse.main(args)
                mixed = copy.deepcopy(values["artifacts"])
                next(row for row in mixed["artifacts"] if row["name"].startswith("signed-consumer-"))["created_at"] = "2026-10-17T01:05:00Z"
                (root / "artifacts.json").write_text(json.dumps(mixed))
                with self.assertRaises(ValueError):
                    release_reuse.main(args)
            (root / "artifacts.json").write_text(json.dumps(values["artifacts"]))
            for changed in (dict(qualified, run_attempt=2, status="in_progress", conclusion=None),
                            dict(qualified, run_attempt=2, conclusion="failure"), dict(qualified, run_attempt=2)):
                with final_authority(values, qualified=changed):
                    with self.assertRaises(ValueError):
                        release_reuse.main(args)

    def test_native_dispatch_pins_api_version_and_refuses_missing_or_ambiguous_run_details(self) -> None:
        payload = {"workflow_run_id": 12345, "run_url": f"https://api.github.com/repos/{REPOSITORY}/actions/runs/12345",
                   "html_url": f"https://github.com/{REPOSITORY}/actions/runs/12345"}
        positive = "HTTP/2.0 200 OK\r\ncontent-type: application/json\r\n\r\n" + json.dumps(payload)
        response = release_reuse.subprocess.CompletedProcess([], 0, positive, "")
        with patch.object(release_reuse.subprocess, "run", return_value=response) as invoke:
            self.assertEqual(release_reuse._native_dispatch(REPOSITORY, "release.yml", "main", {"sha": SOURCE_SHA}), RUN_ID)
            self.assertIn("X-GitHub-Api-Version: 2026-03-10", invoke.call_args.args[0])
            self.assertEqual(json.loads(invoke.call_args.kwargs["input"]), {"ref": "main", "inputs": {"sha": SOURCE_SHA}})
        invalid = [
            "HTTP/2.0 204 No Content\r\n\r\n",
            "not-http 200\n\n" + json.dumps(payload),
            "HTTP/2.0 201 Created\n\n" + json.dumps(payload),
            "HTTP/2.0 200 OK\r\n\r\n{}",
            "HTTP/2.0 200 OK\r\n\r\n" + json.dumps(dict(payload, workflow_run_id=True)),
            "HTTP/2.0 200 OK\r\n\r\n" + json.dumps(dict(payload, workflow_run_id="12345")),
            "HTTP/2.0 200 OK\r\n\r\n" + json.dumps(dict(payload, workflow_run_id=0)),
            "HTTP/2.0 200 OK\r\n\r\n" + json.dumps(dict(payload, run_url="https://example.invalid/not-this-run")),
            "HTTP/2.0 200 OK\r\n\r\n" + json.dumps(payload)[:-1] + ',"workflow_run_id":999}',
            "HTTP/2.0 200 OK\r\n\r\nnot-json",
        ]
        for output in invalid:
            with patch.object(release_reuse.subprocess, "run", return_value=release_reuse.subprocess.CompletedProcess([], 0, output, "")):
                with self.assertRaises(ValueError):
                    release_reuse._native_dispatch(REPOSITORY, "release.yml", "main", {"sha": SOURCE_SHA})

    def test_owner_artifacts_preserve_authority_after_completion_but_reject_foreign_attempts(self) -> None:
        allocation, bound, notes = owner_fixture()
        owner = dict(candidate_run("e" * 40), id=810, path=release_reuse.OWNER_WORKFLOW,
                     event="workflow_run", created_at="2026-10-17T00:50:00Z", run_started_at="2026-10-17T00:50:00Z",
                     updated_at="2026-10-17T01:20:00Z")
        artifacts = [
            {"id": 900, "name": "release-allocation-1", "expired": False, "created_at": "2026-10-17T00:55:00Z",
             "workflow_run": {"id": 810, "head_sha": "e" * 40}},
            {"id": 901, "name": "release-qualification-1", "expired": False, "created_at": "2026-10-17T01:01:00Z",
             "workflow_run": {"id": 810, "head_sha": "e" * 40}},
        ]
        def api(repository, endpoint, **kwargs):
            if endpoint == "actions/runs/810/attempts/1":
                return owner
            if endpoint == f"actions/runs/{RUN_ID}":
                return candidate_run("f" * 40)
            return [{"artifacts": artifacts}]
        def download(repository, artifact, expected):
            if artifact["id"] == 900:
                return {"allocation.json": (json.dumps(allocation, sort_keys=True) + "\n").encode(), "release-notes.md": notes}
            return {"qualification.json": json.dumps(bound).encode()}
        with patch.object(release_reuse, "_api", side_effect=api), patch.object(release_reuse, "_artifact_files", side_effect=download), \
             patch.object(release_reuse, "_assert_main_execution"):
            self.assertEqual(release_reuse._load_owner_authority(REPOSITORY, "810", "1"), (allocation, bound, notes))
            # The schedule fallback is a real train owner (release-train.yml `on: schedule`).
            with patch.object(release_reuse, "_api", side_effect=lambda r, e, **k: dict(owner, event="schedule") if e == "actions/runs/810/attempts/1" else api(r, e, **k)):
                self.assertEqual(release_reuse._load_owner_authority(REPOSITORY, "810", "1"), (allocation, bound, notes))
            for changed in (dict(owner, run_attempt=2), dict(owner, path=release_reuse.RELEASE_WORKFLOW),
                            dict(owner, repository={"full_name": "foreign/repository"}),
                            dict(owner, event="push"), dict(owner, event="pull_request"),
                            dict(owner, event="schedule", head_branch="other")):
                with patch.object(release_reuse, "_api", return_value=changed):
                    with self.assertRaises(ValueError):
                        release_reuse._load_owner_authority(REPOSITORY, "810", "1")
            for field, value in (("expired", True), ("created_at", "2026-10-16T00:00:00Z"), ("created_at", None)):
                original = artifacts[0][field]
                artifacts[0][field] = value
                with self.assertRaises(ValueError):
                    release_reuse._load_owner_authority(REPOSITORY, "810", "1")
                artifacts[0][field] = original
            bound["allocation_artifact_id"] = "999"
            with self.assertRaises(ValueError):
                release_reuse._load_owner_authority(REPOSITORY, "810", "1")

    def test_intel_probe_uses_bound_q_not_workflow_h_and_rejects_wrong_event(self) -> None:
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            _, values = self.final_fixture(root)
            values["artifacts"]["artifacts"].append({"id": 1500, "name": "candidate-darwin-x64-none-attempt-1",
                                                      "expired": False, "created_at": "2026-10-17T01:05:00Z",
                                                      "workflow_run": {"id": int(RUN_ID), "head_sha": "f" * 40}})
            (root / "artifacts.json").write_text(json.dumps(values["artifacts"]))
            args = argparse.Namespace(repository=REPOSITORY, event_run_id=RUN_ID, event_sha="f" * 40, event_attempt=1,
                                      run=str(root / "run.json"), proof=str(root / "proof.json"), index=str(root / "index.json"),
                                      artifacts=str(root / "artifacts.json"), omp_config=str(root / "omp-config.json"))
            with final_authority(values), patch.object(release_reuse, "_is_ancestor", return_value=True), \
                 contextlib.redirect_stdout(io.StringIO()) as output, contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(release_reuse._probe_source(args), 0)
                self.assertIn(f"source_sha={SOURCE_SHA}", output.getvalue())
                self.assertIn("has_probe=true", output.getvalue())
                args.event_sha = SOURCE_SHA
                with self.assertRaises(ValueError):
                    release_reuse._probe_source(args)



    def test_replayed_rehearsal_without_intel_is_an_explicit_nonshipping_skip(self) -> None:
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            _, values = self.final_fixture(root)
            values["proof"], values["index"] = candidate_proof_and_index()
            values["run"]["display_title"] = release_reuse.release_title("rehearse", BASE_VERSION, SOURCE_SHA, "810")
            values["artifacts"]["artifacts"] = [row for row in values["artifacts"]["artifacts"] if row["name"].startswith("unpublished-candidate-index")]
            for name, value in values.items():
                (root / f"{name}.json").write_text(json.dumps(value))
            args = argparse.Namespace(repository=REPOSITORY, event_run_id=RUN_ID, event_sha="f" * 40, event_attempt=1,
                                      run=str(root / "run.json"), proof=str(root / "proof.json"), index=str(root / "index.json"),
                                      artifacts=str(root / "artifacts.json"), omp_config=str(root / "omp-config.json"))
            with final_authority(values), patch.object(release_reuse, "_is_ancestor", return_value=True), \
                 contextlib.redirect_stdout(io.StringIO()) as output:
                self.assertEqual(release_reuse._probe_source(args), 0)
                self.assertIn("has_probe=false", output.getvalue())

    def test_dispatch_records_the_native_qualification_once_after_immutable_intent(self) -> None:
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            allocation, expected, notes = owner_fixture()
            plan = {"kind": "allocate", "source_sha": SOURCE_SHA, "version": BASE_VERSION, "base_tag": "v0.2.19",
                    "train_id": "810", "train_attempt": "1", "rehearsal": "false"}
            (root / "plan.json").write_text(json.dumps(plan))
            owner = dict(candidate_run("e" * 40), id=810, path=release_reuse.OWNER_WORKFLOW,
                         event="workflow_run", status="in_progress", created_at="2026-10-17T00:50:00Z", run_started_at="2026-10-17T00:50:00Z")
            artifact = {"id": 900, "name": "release-allocation-1", "expired": False, "created_at": "2026-10-17T00:55:00Z",
                        "workflow_run": {"id": 810, "head_sha": "e" * 40}}
            def api(repository, endpoint, **kwargs):
                if endpoint == "actions/artifacts/900":
                    return artifact
                if endpoint == "actions/runs/810/attempts/1":
                    return owner
                if endpoint == f"actions/runs/{RUN_ID}":
                    return dict(candidate_run("f" * 40), status="queued", conclusion=None)
                raise AssertionError(endpoint)
            native = {"workflow_run_id": int(RUN_ID), "run_url": f"https://api.github.com/repos/{REPOSITORY}/actions/runs/{RUN_ID}",
                      "html_url": f"https://github.com/{REPOSITORY}/actions/runs/{RUN_ID}"}
            response = release_reuse.subprocess.CompletedProcess([], 0, "HTTP/2.0 200 OK\n\n" + json.dumps(native), "")
            files = {"allocation.json": (json.dumps(allocation, sort_keys=True) + "\n").encode(), "release-notes.md": notes}
            args = argparse.Namespace(repository=REPOSITORY, plan=str(root / "plan.json"), allocation_artifact_id="900")
            reads: list[str] = []
            def artifact_api(repository, endpoint, **kwargs):
                if endpoint == "actions/artifacts/900":
                    reads.append(endpoint)
                    if len(reads) == 1:
                        raise release_reuse.ApiNotFound("command failed (1): gh api: Not Found (HTTP 404)")
                    return artifact
                return api(repository, endpoint, **kwargs)
            with patch.object(release_reuse, "_api", side_effect=artifact_api), \
                 patch.object(release_reuse, "_artifact_files", return_value=files), \
                 patch.object(release_reuse.time, "sleep"), \
                 patch.object(release_reuse.subprocess, "run", return_value=response) as invoke, \
                 patch.dict(os.environ, {"GITHUB_OUTPUT": str(root / "outputs")}):
                self.assertEqual(release_reuse._dispatch_allocation(args), 0)
                actual = json.loads((root / "release-qualification/qualification.json").read_text())
                expected_raw = dict(expected)
                expected_raw.pop("qualification_head_sha")
                self.assertEqual(actual, expected_raw)
                self.assertEqual(len(reads), 2)
                with self.assertRaisesRegex(ValueError, "second qualification"):
                    release_reuse._dispatch_allocation(args)
                self.assertEqual(invoke.call_count, 1)
            (root / "plan.json").write_text(json.dumps(plan))
            with patch.object(release_reuse, "_api", side_effect=api), \
                 patch.object(release_reuse, "_artifact_files", return_value=files), \
                 patch.object(release_reuse.subprocess, "run", return_value=response) as invoke, \
                 patch.dict(os.environ, {"GITHUB_OUTPUT": str(root / "outputs")}):
                self.assertEqual(release_reuse._dispatch_allocation(args), 0)
                actual = json.loads((root / "release-qualification/qualification.json").read_text())
                expected_raw = dict(expected)
                expected_raw.pop("qualification_head_sha")
                self.assertEqual(actual, expected_raw)
                with self.assertRaisesRegex(ValueError, "second qualification"):
                    release_reuse._dispatch_allocation(args)
                self.assertEqual(invoke.call_count, 1)

    def test_artifact_read_retries_a_fresh_404_and_still_refuses_a_permanent_one(self) -> None:
        # Measured: train run 50103835151 uploaded release-allocation-1 (artifact 17140376763)
        # and the next step read that same id as 404, while the identical call returned 200
        # minutes later with the same token.
        seen: list[str] = []

        def transient(repository, endpoint, **kwargs):
            seen.append(endpoint)
            if len(seen) == 1:
                raise release_reuse.ApiNotFound("command failed (1): gh api: Not Found (HTTP 404)")
            return {"id": 900, "name": "release-allocation-1"}

        with patch.object(release_reuse, "_api", side_effect=transient), \
             patch.object(release_reuse.time, "sleep") as slept, \
             patch.object(release_reuse.time, "monotonic", side_effect=[0.0, 0.0, 1.0]):
            self.assertEqual(release_reuse._api_artifact(REPOSITORY, "900")["id"], 900)
        self.assertEqual(seen, ["actions/artifacts/900", "actions/artifacts/900"])
        slept.assert_called_once_with(release_reuse.ARTIFACT_READ_POLL_S)

        attempts: list[str] = []

        def permanent(repository, endpoint, **kwargs):
            attempts.append(endpoint)
            raise release_reuse.ApiNotFound("command failed (1): gh api: Not Found (HTTP 404)")

        with patch.object(release_reuse, "_api", side_effect=permanent), \
             patch.object(release_reuse.time, "sleep") as slept, \
             patch.object(release_reuse.time, "monotonic", side_effect=[0.0, 1.0, 2.0, 3.0, 10_000.0]):
            with self.assertRaises(release_reuse.ApiNotFound):
                release_reuse._api_artifact(REPOSITORY, "900")
        self.assertEqual(len(attempts), 4)
        self.assertEqual(slept.call_count, 3)

    def test_artifact_read_non_404_api_failure_is_never_retried_as_a_missing_artifact(self) -> None:
        calls: list[str] = []

        def refused(repository, endpoint, **kwargs):
            calls.append(endpoint)
            raise ValueError("command failed (1): gh api: Forbidden (HTTP 403)")

        with patch.object(release_reuse, "_api", side_effect=refused):
            with self.assertRaises(ValueError) as caught:
                release_reuse._api_artifact(REPOSITORY, "900")
        self.assertNotIsInstance(caught.exception, release_reuse.ApiNotFound)
        self.assertEqual(len(calls), 1)

    def test_artifact_read_stderr_404_is_classified_by_the_real_command_path(self) -> None:
        # The P0 refused a just-uploaded artifact because gh reports 404 on STDERR while stdout carries
        # the JSON error body. _api classifies only because _command carries stderr in its refusal;
        # these drive subprocess.run itself, not a fabricated ValueError, so reverting that carry fails.
        stdout = '{"message":"Not Found","status":"404"}'
        stderr = "gh: Not Found (HTTP 404)\n"
        not_found = release_reuse.subprocess.CompletedProcess(
            ["gh", "api", "repos/o/r/actions/artifacts/17140376763"], 1, stdout, stderr)
        with patch.object(release_reuse.subprocess, "run", return_value=not_found):
            with self.assertRaises(release_reuse.ApiNotFound) as caught:
                release_reuse._api(REPOSITORY, "actions/artifacts/17140376763")
        self.assertIn("HTTP 404", str(caught.exception))
        # The same response shape without the 404 on stderr is an ordinary refusal, never a retryable
        # missing artifact: a 500-class failure must surface as a plain ValueError.
        other = release_reuse.subprocess.CompletedProcess(
            ["gh", "api", "repos/o/r/actions/artifacts/17140376763"], 1, stdout, "gh: Server Error (HTTP 502)\n")
        with patch.object(release_reuse.subprocess, "run", return_value=other):
            with self.assertRaises(ValueError) as raised:
                release_reuse._api(REPOSITORY, "actions/artifacts/17140376763")
        self.assertNotIsInstance(raised.exception, release_reuse.ApiNotFound)
        # And the reader that retries uses that classification end to end: one stderr 404 then a 200.
        ok = release_reuse.subprocess.CompletedProcess(
            ["gh", "api", "repos/o/r/actions/artifacts/17140376763"], 0, '{"id": 17140376763, "name": "release-allocation-1"}', "")
        with patch.object(release_reuse.subprocess, "run", side_effect=[not_found, ok]) as run, \
             patch.object(release_reuse.time, "sleep") as slept:
            self.assertEqual(release_reuse._api_artifact(REPOSITORY, "17140376763")["id"], 17140376763)
        self.assertEqual(run.call_count, 2)
        slept.assert_called_once_with(release_reuse.ARTIFACT_READ_POLL_S)

    def test_native_artifact_zip_reader_refuses_unexpected_or_oversized_members(self) -> None:
        for members, accepted in (({"allocation.json": b"{}", "release-notes.md": b"notes"}, True),
                                  ({"../allocation.json": b"{}", "release-notes.md": b"notes"}, False),
                                  ({"allocation.json": b"x" * (1024 * 1024 + 1), "release-notes.md": b"notes"}, False)):
            zipped = io.BytesIO()
            with zipfile.ZipFile(zipped, "w") as archive:
                for name, content in members.items():
                    archive.writestr(name, content)
            response = release_reuse.subprocess.CompletedProcess([], 0, zipped.getvalue(), b"")
            with patch.object(release_reuse.subprocess, "run", return_value=response):
                if accepted:
                    self.assertEqual(release_reuse._artifact_files(REPOSITORY, {"id": 900}, set(members)), members)
                else:
                    with self.assertRaises(ValueError):
                        release_reuse._artifact_files(REPOSITORY, {"id": 900}, {"allocation.json", "release-notes.md"})
    def test_failed_unowned_dispatch_cannot_poison_a_qualified_source(self) -> None:
        failed = dict(candidate_run("f" * 40), conclusion="failure")
        with patch.object(release_reuse, "_api", return_value=[{"artifacts": []}]):
            self.assertFalse(release_reuse._owned_failure(REPOSITORY, failed, SOURCE_SHA))
        artifact = {"id": 999, "name": "release-selection-attempt-1", "expired": False,
                    "created_at": "2026-10-17T01:05:00Z", "workflow_run": {"id": int(RUN_ID), "head_sha": "f" * 40}}
        def api(repository, endpoint, **kwargs):
            return failed if "/attempts/" in endpoint else [{"artifacts": [artifact]}]
        _, _, notes = owner_fixture()
        files = {"selection.json": json.dumps(selected_owner()).encode(), "release-notes.md": notes}
        with patch.object(release_reuse, "_api", side_effect=api), \
             patch.object(release_reuse, "_artifact_files", return_value=files), \
             patch.object(release_reuse, "_load_owner_authority", return_value=owner_fixture()):
            self.assertTrue(release_reuse._owned_failure(REPOSITORY, failed, SOURCE_SHA))

    def test_signer_retry_order_uses_actual_attempt_start_not_old_creation_id(self) -> None:
        old_id_retry = dict(candidate_run(), id=100, run_attempt=2, run_started_at="2026-10-17T02:00:00Z")
        later_id_old_attempt = dict(candidate_run(), id=200, run_started_at="2026-10-17T01:30:00Z")
        self.assertIs(max([later_id_old_attempt, old_id_retry], key=release_reuse._attempt_order), old_id_retry)
        latest_failed = dict(later_id_old_attempt, run_attempt=2, run_started_at="2026-10-17T03:00:00Z", conclusion="failure")
        self.assertIs(max([old_id_retry, latest_failed], key=release_reuse._attempt_order), latest_failed)
    def test_allocation_version_floor_reads_immutable_admission_main_not_stale_tools_checkout(self) -> None:
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            environment = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
            def git(*args):
                result = release_reuse.subprocess.run(["git", "-C", str(root), *args], text=True,
                                                     stdout=release_reuse.subprocess.PIPE, stderr=release_reuse.subprocess.PIPE,
                                                     timeout=30, env=environment)
                self.assertEqual(result.returncode, 0, result.stderr)
                return result.stdout.strip()
            git("init", "-q")
            git("config", "user.name", "Admission Fixture")
            git("config", "user.email", "admission@example.invalid")
            git("config", "core.hooksPath", "/dev/null")
            git("config", "commit.gpgsign", "false")
            old = "## [Unreleased]\n\n## [0.2.31] - 2026-10-10\n"
            (root / "CHANGELOG.md").write_text(old)
            git("add", "CHANGELOG.md")
            git("commit", "-qm", "old control checkout")
            git("tag", "v0.2.39")
            (root / "CHANGELOG.md").write_text("## [Unreleased]\n\n## [0.2.40] - 2026-10-17\n")
            git("commit", "-qam", "new admission metadata")
            admission = git("rev-parse", "HEAD")
            (root / "CHANGELOG.md").write_text(old)
            command = ["sh", str(ROOT / "scripts/release-train.sh"), "next-version", "--changelog-ref", admission]
            result = release_reuse.subprocess.run(command, cwd=root, input="v0.2.39\n", text=True,
                                                 stdout=release_reuse.subprocess.PIPE, stderr=release_reuse.subprocess.PIPE,
                                                 timeout=30, env=environment)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.strip(), "0.2.41")
            self.assertIn("max_changelog=0.2.40", result.stderr)
            self.assertEqual((root / "CHANGELOG.md").read_text(), old)
    def test_acknowledged_child_metadata_read_retries_only_with_a_bounded_unknown_window(self) -> None:
        producer = candidate_run("f" * 40)
        with patch.object(release_reuse, "_api", side_effect=[ValueError("HTTP 404"), {"id": int(RUN_ID), "head_sha": None}, producer]) as lookup, \
             patch.object(release_reuse.time, "sleep"):
            self.assertEqual(release_reuse._read_qualification_run(REPOSITORY, RUN_ID), producer)
            self.assertEqual(lookup.call_count, 3)
        with patch.object(release_reuse, "_api", side_effect=ValueError("HTTP 404")), \
             patch.object(release_reuse.time, "monotonic", side_effect=[0, 31]), \
             patch.object(release_reuse.time, "sleep") as sleep:
            with self.assertRaisesRegex(ValueError, "unavailable native metadata"):
                release_reuse._read_qualification_run(REPOSITORY, RUN_ID)
            sleep.assert_not_called()

    def test_post_identity_is_persisted_even_when_immediate_child_metadata_is_unavailable(self) -> None:
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            allocation, canonical, notes = owner_fixture()
            plan = {"kind": "allocate", "source_sha": SOURCE_SHA, "version": BASE_VERSION, "base_tag": "v0.2.19",
                    "train_id": "810", "train_attempt": "1", "rehearsal": "false"}
            owner = dict(candidate_run("e" * 40), id=810, path=release_reuse.OWNER_WORKFLOW,
                         event="workflow_run", status="in_progress", run_started_at="2026-10-17T00:50:00Z")
            artifact = {"id": 900, "name": "release-allocation-1", "expired": False, "created_at": "2026-10-17T00:55:00Z",
                        "workflow_run": {"id": 810, "head_sha": "e" * 40}}
            reads = []
            def api(repository, endpoint, **kwargs):
                reads.append(endpoint)
                if endpoint == "actions/artifacts/900":
                    return artifact
                if endpoint == "actions/runs/810/attempts/1":
                    return owner
                raise ValueError("HTTP 404: newly dispatched run is not visible yet")
            files = {"allocation.json": (json.dumps(allocation, sort_keys=True) + "\n").encode(), "release-notes.md": notes}
            args = argparse.Namespace(repository=REPOSITORY, plan=str(root / "plan.json"), allocation_artifact_id="900")
            for fail_after_binding in (False, True):
                (root / "plan.json").write_text(json.dumps(plan))
                with patch.object(release_reuse, "_api", side_effect=api), \
                     patch.object(release_reuse, "_artifact_files", return_value=files), \
                     patch.object(release_reuse, "_native_dispatch", return_value=RUN_ID):
                    try:
                        if fail_after_binding:
                            with patch.object(release_reuse, "_store_plan", side_effect=OSError("observer state write failed")):
                                release_reuse._dispatch_allocation(args)
                        else:
                            release_reuse._dispatch_allocation(args)
                    except (ValueError, OSError):
                        pass
                bound_path = root / "release-qualification/qualification.json"
                self.assertTrue(bound_path.is_file(), "the acknowledged POST identity was lost before owner binding")
                bound = json.loads(bound_path.read_text())
                self.assertEqual(bound["qualification_run_id"], RUN_ID)
                self.assertEqual(bound["allocation_artifact_id"], canonical["allocation_artifact_id"])
            self.assertNotIn(f"actions/runs/{RUN_ID}", reads)

    def test_terminal_unbound_candidate_cannot_poison_recovery_but_inflight_binding_stays_conservative(self) -> None:
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            unbound = dict(candidate_run(), id=50000, status="in_progress", conclusion=None,
                           display_title=release_reuse.release_title("qualify", BASE_VERSION, SOURCE_SHA, "888"))
            actual_unbound = dict(unbound, status="completed", conclusion="failure")
            bound = dict(candidate_run(), status="in_progress", conclusion=None,
                         display_title=release_reuse.release_title("qualify", BASE_VERSION, SOURCE_SHA, "810"))
            binding_artifact = {"id": 901, "name": "release-qualification-1", "expired": False}
            def api(repository, endpoint, **kwargs):
                if endpoint == "actions/runs/50000":
                    return actual_unbound
                return [{"artifacts": [] if "/888/" in endpoint else [binding_artifact]}]
            def command(argv, **kwargs):
                if argv[:3] == ["git", "rev-parse", "--show-toplevel"]:
                    return str(root)
                if argv[:3] == ["git", "tag", "--list"]:
                    return "v0.2.19"
                if argv == ["git", "rev-parse", "origin/main"]:
                    return SOURCE_SHA
                raise AssertionError(argv)
            _, canonical, _ = owner_fixture()
            args = argparse.Namespace(repository=REPOSITORY, train_id="900", train_attempt="1", stage="prepare",
                                      requested="", version="", rehearsal="false", plan=str(root / "plan.json"), timeout=60)
            with patch.object(release_reuse, "_api", side_effect=api), \
                 patch.object(release_reuse, "_command", side_effect=command), \
                 patch.object(release_reuse, "_publication_inventory", return_value={"v0.2.19": False}), \
                 patch.object(release_reuse, "_is_ancestor", return_value=True), \
                 patch.object(release_reuse, "_run_rows", return_value=[unbound, bound]), \
                 patch.object(release_reuse, "_artifact_files", return_value={"qualification.json": json.dumps(canonical).encode()}), \
                 patch.object(release_reuse, "_load_owner_authority", return_value=owner_fixture()), \
                 patch.dict(os.environ, {"GITHUB_OUTPUT": str(root / "outputs")}):
                self.assertEqual(release_reuse._drive(args), 0)
                recorded = Path(args.plan).read_bytes()
                self.assertEqual(json.loads(recorded)["qualification_run_id"], RUN_ID)
                for status, conclusion in (("in_progress", None), ("completed", None), ("completed", "success")):
                    actual_unbound.update(status=status, conclusion=conclusion)
                    with self.assertRaises(ValueError):
                        release_reuse._drive(args)
                    self.assertEqual(Path(args.plan).read_bytes(), recorded)

    def test_terminal_failed_or_canceled_unbound_selection_is_not_failure_authority(self) -> None:
        owner = dict(candidate_run("e" * 40), id=810, path=release_reuse.OWNER_WORKFLOW, event="workflow_run",
                     run_started_at="2026-10-17T00:50:00Z", updated_at="2026-10-17T01:20:00Z")
        selected_artifact = {"id": 999, "name": "release-selection-attempt-1", "expired": False,
                             "created_at": "2026-10-17T01:05:00Z", "workflow_run": {"id": int(RUN_ID), "head_sha": "f" * 40}}
        intent = {"id": 900, "name": "release-allocation-1", "expired": False,
                  "created_at": "2026-10-17T00:55:00Z", "workflow_run": {"id": 810, "head_sha": "e" * 40}}
        _, _, notes = owner_fixture()
        for conclusion in ("failure", "cancelled"):
            failed = dict(candidate_run("f" * 40), conclusion=conclusion)
            def api(repository, endpoint, **kwargs):
                if endpoint == f"actions/runs/{RUN_ID}/artifacts?per_page=100":
                    return [{"artifacts": [selected_artifact]}]
                if endpoint == f"actions/runs/{RUN_ID}/attempts/1":
                    return failed
                if endpoint == f"actions/runs/{RUN_ID}":
                    return failed
                if endpoint == "actions/runs/810/attempts/1":
                    return owner
                return [{"artifacts": [intent]}]
            with patch.object(release_reuse, "_api", side_effect=api), \
                 patch.object(release_reuse, "_artifact_files", return_value={"selection.json": json.dumps(selected_owner()).encode(), "release-notes.md": notes}):
                self.assertFalse(release_reuse._owned_failure(REPOSITORY, failed, SOURCE_SHA))
    @contextlib.contextmanager
    def published_floor_case(self, *, orphan=False, with_published_tag=False,
                             unpublished_tag: str | None = None, tag_on_source=False, published_off_main=False,
                             signer_drift: str | None = None, extra_release: dict[str, Any] | None = None,
                             with_remote=False, ci_test_job_drift: bool = False):
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            native_run = release_reuse.subprocess.run
            environment = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
            environment.update(RUNNER_TEMP=str(root), GITHUB_OUTPUT=str(root / "outputs"), GIT_NO_LAZY_FETCH="1",
                               GIT_DIR=str(root / ".git"), GIT_WORK_TREE=str(root), PWD=str(root))
            def git(*args):
                result = native_run(["git", "-C", str(root), *args], env=environment, text=True,
                                    stdout=release_reuse.subprocess.PIPE, stderr=release_reuse.subprocess.PIPE, timeout=30)
                self.assertEqual(result.returncode, 0, result.stderr)
                return result.stdout.strip()
            git("init", "-q", "--initial-branch=main")
            git("config", "user.name", "Published Floor Fixture")
            git("config", "user.email", "published-floor@example.invalid")
            git("config", "core.hooksPath", "/dev/null")
            git("config", "commit.gpgsign", "false")
            (root / ".github/workflows").mkdir(parents=True)
            for name in (".github/workflows/release.yml", ".github/workflows/ci.yml", "scripts/release_tag_receipt.py",
                         "scripts/release_reuse.py", "scripts/native-candidate.py", "scripts/release_signing_policy.py",
                         "tests/e2e/real-home-journey.sh", "scripts/devid_release.py",
                         "packaging/macos/omp-kit.entitlements.plist", "scripts/release-signing.json"):
                path = root / name; path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("name: CI\non: [workflow_call]\njobs:\n  fast-tests:\n    runs-on: ubuntu-latest\n  build-candidates:\n    runs-on: ubuntu-latest\n  native-certification:\n    runs-on: ubuntu-latest\n" if name == release_reuse.CI_WORKFLOW else ('{"schema_version":1,"darwin_signing":"adhoc"}\n' if name == release_reuse.SIGNING_CONFIG else "# ROLLING-RELEASE-V3: fixture protocol\n"))
            (root / "package.json").write_text(json.dumps({"name": "admission-fixture", "version": "0.2.19", "omp": {"version": "0.2.19"}}))
            (root / "CHANGELOG.md").write_text("# Changelog\n\n## [Unreleased]\n\n## [0.2.19] - 2026-10-17\n\n- Earlier note.\n")
            git("add", ".")
            git("commit", "-qm", "published baseline")
            git("tag", "v0.2.19")
            if with_published_tag:
                if published_off_main:
                    tree = git("rev-parse", "HEAD^{tree}")
                    detached = git("commit-tree", tree, "-m", "off-main published fixture")
                    git("tag", "v0.2.22", detached)
                else:
                    git("tag", "v0.2.22")
            if unpublished_tag and not tag_on_source:
                git("tag", unpublished_tag)
            (root / "changelog.d").mkdir()
            (root / "changelog.d/floor.md").write_text("- A new qualified source note.\n")
            git("add", "."); git("commit", "-qm", "eligible source")
            source = git("rev-parse", "HEAD")
            if ci_test_job_drift:
                path = root / release_reuse.CI_WORKFLOW; path.write_text(path.read_text().replace("  fast-tests:\n", "  added-test-job:\n    runs-on: ubuntu-latest\n  fast-tests:\n")); git("add", release_reuse.CI_WORKFLOW); git("commit", "-qm", "add a non-signing ci.yml test job")
            if signer_drift is not None:
                changed = (root / signer_drift).read_text().replace("  build-candidates:\n    runs-on: ubuntu-latest\n", "  build-candidates:\n    runs-on: macos-15\n") if signer_drift == release_reuse.CI_WORKFLOW else ('{"schema_version":1,"darwin_signing":"developer-id"}\n' if signer_drift == release_reuse.SIGNING_CONFIG else "# ROLLING-RELEASE-V3: changed signer, unchanged label\n")
                (root / signer_drift).write_text(changed); git("add", signer_drift); git("commit", "-qm", "signing implementation advanced beyond green source")
            owner = git("rev-parse", "HEAD")
            if unpublished_tag and tag_on_source:
                git("tag", unpublished_tag)
            git("update-ref", "refs/remotes/origin/main", owner)
            environment["GITHUB_SHA"] = owner
            if with_remote:
                clean_git_env = {key: value for key, value in environment.items() if not key.startswith("GIT_")}
                created = native_run(["git", "init", "--bare", str(root / "origin.git")], env=clean_git_env,
                                     text=True, stdout=release_reuse.subprocess.PIPE, stderr=release_reuse.subprocess.PIPE)
                self.assertEqual(created.returncode, 0, created.stderr)
                git("remote", "add", "origin", str(root / "origin.git"))
                git("push", "origin", "main", "--tags")
            stable = [{"tag_name": "v0.2.19", "draft": False, "prerelease": False}]
            if orphan or with_published_tag:
                stable.append({"tag_name": "v0.2.22", "draft": False, "prerelease": False})
            # Public prereleases are supplied explicitly by version-reservation cases.
            stable.append({"tag_name": "v0.2.99", "draft": True, "prerelease": False})
            if extra_release is not None:
                stable.append(extra_release)
            def api(repository, endpoint, **kwargs):
                if endpoint == "releases?per_page=100":
                    return [stable]
                if endpoint.startswith(("actions/workflows/ci.yml/runs?", "actions/workflows/ci-long.yml/runs?")):
                    return [green_ci_runs(source, ".github/workflows/" + endpoint.split("/")[2])]
                if endpoint.startswith("actions/workflows/release.yml/runs?"):
                    return [{"workflow_runs": []}]
                raise AssertionError(endpoint)
            original_command = release_reuse._command
            def command(argv, **kwargs):
                kwargs["cwd"] = str(root)
                return original_command(argv, **kwargs)
            def process(argv, **kwargs):
                if argv[0] == "git":
                    kwargs["cwd"] = str(root)
                return native_run(argv, **kwargs)
            args = argparse.Namespace(repository=REPOSITORY, train_id="900", train_attempt="1", stage="prepare",
                                      requested="", version="", rehearsal="false", plan=str(root / "plan.json"), timeout=60)
            with patch.object(release_reuse, "_api", side_effect=api), \
                 patch.object(release_reuse, "_command", side_effect=command), \
                 patch.object(release_reuse.subprocess, "run", side_effect=process), \
                 patch.object(release_reuse, "_native_dispatch") as dispatch, \
                 patch.dict(os.environ, environment, clear=True), contextlib.redirect_stdout(io.StringIO()), \
                 contextlib.redirect_stderr(io.StringIO()):
                yield args, root, source, dispatch

    def test_green_source_with_stale_signer_bytes_cannot_allocate_despite_unchanged_label(self) -> None:
        for path in (".github/workflows/release.yml", ".github/workflows/ci.yml", "scripts/release_tag_receipt.py",
                     "scripts/release_reuse.py", "scripts/native-candidate.py", "scripts/release_signing_policy.py",
                     "tests/e2e/real-home-journey.sh", "scripts/devid_release.py",
                     "packaging/macos/omp-kit.entitlements.plist", "scripts/release-signing.json"):
            with self.subTest(path=path), self.published_floor_case(signer_drift=path) as (args, root, _, dispatch):
                self.assertEqual(release_reuse._drive(args), 0)
                self.assertEqual(json.loads((root / "plan.json").read_text()), {"kind": "skip"})
                dispatch.assert_not_called()
    def test_ci_test_job_addition_does_not_starve_green_source(self) -> None:
        with self.published_floor_case(ci_test_job_drift=True) as (args, root, source, dispatch):
            self.assertEqual(release_reuse._drive(args), 0); plan = json.loads((root / "plan.json").read_text()); self.assertEqual(plan["kind"], "allocate"); self.assertEqual(plan["source_sha"], source); dispatch.assert_not_called()
    def test_unrelated_new_main_bytes_do_not_starve_the_latest_green_source(self) -> None:
        with self.published_floor_case(signer_drift="application.ts") as (args, root, source, dispatch):
            self.assertEqual(release_reuse._drive(args), 0)
            plan = json.loads((root / "plan.json").read_text())
            self.assertEqual(plan["kind"], "allocate")
            self.assertEqual(plan["source_sha"], source)
            dispatch.assert_not_called()

    def test_ready_signed_cut_recovers_without_waiting_for_an_unrelated_rehearsal(self) -> None:
        def rows(source):
            return self._prior_cut(sign={"conclusion": "success"}, source=source) + [
                dict(candidate_run(), id=99999, status="in_progress", conclusion=None, display_title="rehearse 0.0.1 " + SOURCE_SHA + " train-99999")]
        plan, error, _, dispatch = self._drive_prior_cut(rows, state="executed")
        self.assertIsNone(error)
        assert plan is not None
        self.assertEqual((plan["kind"], plan["version"]), ("resume", BASE_VERSION))
        self.assertEqual(plan["recovery_ids"], ["777"])
        dispatch.assert_not_called()

    def test_new_allocation_waits_for_native_idle_then_refreshes_reserved_versions(self) -> None:
        with self.published_floor_case(with_remote=True) as (args, root, source, dispatch):
            active = dict(candidate_run(), status="in_progress", conclusion=None, display_title="rehearse 0.0.1 " + SOURCE_SHA + " train-99999")
            state = {"idle": False}
            waited = []
            original_command = release_reuse._command
            def command(argv, **kwargs):
                if argv[0] == "sh" and len(argv) > 2 and argv[2] == "wait-release-idle":
                    waited.append(argv)
                    baseline = original_command(["git", "rev-parse", "v0.2.19^{commit}"])
                    original_command(["git", "--git-dir", str(root / "origin.git"), "update-ref",
                                      "refs/tags/v0.2.20", baseline])
                    state["idle"] = True
                    return "RELEASE=idle"
                return original_command(argv, **kwargs)
            with patch.object(release_reuse, "_run_rows", side_effect=lambda *a, **k: [] if state["idle"] else [active]), \
                 patch.object(release_reuse, "_command", side_effect=command):
                self.assertEqual(release_reuse._drive(args), 0)
            plan = json.loads(Path(args.plan).read_text())
            self.assertEqual((plan["kind"], plan["source_sha"], plan["version"]), ("allocate", source, "0.2.21"))
            self.assertEqual(len(waited), 1)
            dispatch.assert_not_called()

    def test_native_work_racing_an_idle_observation_cannot_allocate_or_wait_forever(self) -> None:
        with self.published_floor_case(with_remote=True) as (args, root, _, dispatch):
            active = dict(candidate_run(), status="in_progress", conclusion=None, display_title="rehearse 0.0.1 " + SOURCE_SHA + " train-99999")
            waited = []
            original_command = release_reuse._command
            def command(argv, **kwargs):
                if argv[0] == "sh" and len(argv) > 2 and argv[2] == "wait-release-idle":
                    waited.append(argv)
                    return "RELEASE=idle"
                return original_command(argv, **kwargs)
            with patch.object(release_reuse, "_run_rows", return_value=[active]), \
                 patch.object(release_reuse, "_command", side_effect=command):
                with self.assertRaisesRegex(ValueError, "native release work is still active"):
                    release_reuse._drive(args)
            self.assertEqual(len(waited), 1)
            self.assertFalse(Path(args.plan).exists())
            dispatch.assert_not_called()

    @staticmethod
    def _prior_cut(*, qualification: dict[str, Any] | None = None, sign: dict[str, Any] | None = None, source: str = SOURCE_SHA) -> list[dict[str, Any]]:
        """The owner-allocated 0.2.20 cut (train 810): its qualification plus, optionally, the tag-ref signing run listing."""
        qualify = dict(candidate_run(source), display_title=release_reuse.release_title("qualify", BASE_VERSION, source, "810"),
                       **(qualification or {}))
        rows = [qualify]
        if sign is not None:
            rows.append(dict(candidate_run(source), id=777, head_branch=f"v{BASE_VERSION}",
                             display_title=release_reuse.release_title("sign", BASE_VERSION, source, "810"), **sign))
        return rows

    def _drive_prior_cut(self, rows_for, *, state="unexecuted", native_sign=None, after_sign=None, owner=None, owns=None,
                         source_bound=False, publisher_rows=None, **case):
        """Drive the real prepare stage against a prior cut. `state` is what the fenced job snapshot proves; `native_sign`
        is the canonical run object the API returns for the signing run (default: a canonical terminal-green sign) and
        `after_sign` overrides fields on every later re-read of it (the attempt fence)."""
        with self.published_floor_case(unpublished_tag="v0.2.20", **case) as (args, root, source, dispatch):
            dispatch.return_value = "9001"
            rows = rows_for(source if source_bound else SOURCE_SHA)
            allocation, bound, notes = owner_fixture()
            if source_bound:
                allocation = dict(allocation, source_sha=source)
            canonical_sign = dict(candidate_run(allocation["source_sha"]), id=777, head_branch=f"v{BASE_VERSION}",
                                  display_title=release_reuse.release_title("sign", BASE_VERSION, allocation["source_sha"], "810"))
            if native_sign is not None:
                canonical_sign.update(native_sign)
            fixture_api = release_reuse._api
            reads = {"sign": 0}
            def api(repository, endpoint, **kwargs):
                if endpoint != "actions/runs/777":
                    return fixture_api(repository, endpoint, **kwargs)
                reads["sign"] += 1
                return canonical_sign if reads["sign"] == 1 or after_sign is None else dict(canonical_sign, **after_sign)
            def runs(repository, workflow, event="workflow_dispatch", **kwargs):
                if workflow == "release.yml":
                    return list(rows)
                return [row for row in (publisher_rows or []) if row.get("event") == event]
            lookup = owner if owner is not None else (lambda *a, **k: (allocation, bound, notes))
            patches = [patch.object(release_reuse, "_run_rows", side_effect=runs), patch.object(release_reuse, "_api", side_effect=api),
                       patch.object(release_reuse, "_find_owner_for_qualification", side_effect=lookup),
                       patch.object(release_reuse, "_sign_authority_state", return_value=state)]
            if owns is not None:
                patches.append(patch.object(release_reuse, "owner_allocation_matches", return_value=owns))
            with contextlib.ExitStack() as stack:
                for entered in patches:
                    stack.enter_context(entered)
                captured = io.StringIO()
                try:
                    with contextlib.redirect_stdout(captured):
                        release_reuse._drive(args)
                    error = None
                except Exception as caught:  # noqa: BLE001 - each test asserts the exact outcome
                    error = caught
            self.drive_output = captured.getvalue()
            plan = json.loads((root / "plan.json").read_text()) if (root / "plan.json").exists() else None
            return plan, error, source, dispatch

    def _publisher(self, event="workflow_dispatch", *, status="completed", conclusion="success", title=None, id=9002):
        qualification = self._prior_cut()[0]
        title = title or (f"Promote run {RUN_ID}" if event == "workflow_dispatch" else f"Publish {qualification['display_title']}")
        return dict(candidate_run(), id=id, path=release_reuse.OWNER_WORKFLOW, event=event, display_title=title, status=status, conclusion=conclusion)

    def _drive_publisher(self, publisher, rows_for=None, **kwargs):
        return self._drive_prior_cut(rows_for or (lambda _s: self._prior_cut()), publisher_rows=[publisher], **kwargs)

    def test_recovery_tracks_an_existing_publisher_without_duplicate_dispatch(self) -> None:
        for event in ("workflow_dispatch", "workflow_run"):
            for status in ("queued", "in_progress", "waiting", "completed"):
                with self.subTest(event=event, status=status):
                    conclusion = "success" if status == "completed" else None
                    plan, error, _, dispatch = self._drive_publisher(self._publisher(event, status=status, conclusion=conclusion))
                    self.assertIsNone(error)
                    self.assertEqual((plan["kind"], plan["publisher_runs"], plan["recovery_ids"]), ("resume", {"9002": "qualify"}, [RUN_ID]))
                    dispatch.assert_not_called()

    def test_failed_publisher_retains_the_pending_source_and_never_redispatches(self) -> None:
        for event in ("workflow_dispatch", "workflow_run"):
            for conclusion in ("failure", "cancelled", "timed_out"):
                with self.subTest(event=event, conclusion=conclusion):
                    plan, error, source, dispatch = self._drive_publisher(self._publisher(event, conclusion=conclusion))
                    self.assertIsNone(error)
                    self.assertEqual((plan["kind"], plan["source_sha"], plan["version"]), ("allocate", source, "0.2.21"))
                    self.assertNotEqual(plan["source_sha"], SOURCE_SHA)
                    self.assertIn(f"RETAINED=publisher-failed source_sha={SOURCE_SHA} version={BASE_VERSION} publisher_run_id=9002 attempt=1 conclusion={conclusion}", self.drive_output)
                    dispatch.assert_not_called()

    def test_failed_publisher_never_reallocates_the_same_pending_source(self) -> None:
        plan, error, _, dispatch = self._drive_publisher(self._publisher(conclusion="failure"), lambda source: self._prior_cut(source=source), source_bound=True, owns=True)
        self.assertIsNone(error)
        self.assertEqual(plan, {"kind": "skip"})
        self.assertIn("REASON=selected-source-signing-unrepairable", self.drive_output)
        self.assertIn("RETAINED=publisher-failed", self.drive_output)
        dispatch.assert_not_called()

    def test_successful_or_skipped_publisher_does_not_retain_a_green_candidate(self) -> None:
        for conclusion in ("success", "skipped"):
            with self.subTest(conclusion=conclusion):
                plan, error, _, dispatch = self._drive_publisher(self._publisher(conclusion=conclusion))
                self.assertIsNone(error)
                self.assertEqual((plan["kind"], plan["publisher_runs"]), ("resume", {"9002": "qualify"}))
                self.assertNotIn("RETAINED=publisher-failed", self.drive_output)
                dispatch.assert_not_called()

    def test_unrelated_publisher_does_not_discharge_recovery(self) -> None:
        plan, error, _, dispatch = self._drive_publisher(self._publisher(status="in_progress", conclusion=None, title="Promote run 999999"))
        self.assertIsNone(error)
        self.assertEqual(plan["publisher_runs"], {})
        dispatch.assert_not_called()

    def test_matching_publisher_with_unknown_or_foreign_identity_refuses_new_effects(self) -> None:
        for change in ({"path": ".github/workflows/foreign.yml"},
                       {"repository": {"full_name": "foreign/repository"}},
                       {"head_branch": "foreign"},
                       {"head_sha": "unknown"},
                       {"id": True},
                       {"run_attempt": 0},
                       {"status": "unknown"},
                       {"status": "completed", "conclusion": "unknown"}):
            with self.subTest(change=change):
                publisher = self._publisher(status="in_progress", conclusion=None)
                publisher.update(change)
                plan, error, _, dispatch = self._drive_prior_cut(
                    lambda source: self._prior_cut(), publisher_rows=[publisher])
                self.assertIsInstance(error, ValueError)
                self.assertIsNone(plan)
                dispatch.assert_not_called()

    def test_public_prerelease_without_a_tag_reserves_its_spent_version(self) -> None:
        for spent in (22, 98):
            with self.subTest(spent=spent), self.published_floor_case(extra_release={
                "tag_name": f"v0.2.{spent}", "draft": False, "prerelease": True
            }) as (args, root, source, dispatch):
                self.assertEqual(release_reuse._drive(args), 0)
                plan = json.loads((root / "plan.json").read_text())
                self.assertEqual((plan["kind"], plan["version"]), ("allocate", f"0.2.{spent + 1}"))
                self.assertEqual(plan["source_sha"], source)
                self.assertEqual(plan["base_tag"], "v0.2.19")
                self.assertNotIn(f"v0.2.{spent}", release_reuse._command(["git", "tag", "--list"]).splitlines())
                dispatch.assert_not_called()

    def test_public_prerelease_is_terminal_not_an_abandoned_stable_cut(self) -> None:
        plan, error, source, dispatch = self._drive_prior_cut(
            lambda _source: self._prior_cut(sign={"conclusion": "success"}), state="executed",
            extra_release={"tag_name": f"v{BASE_VERSION}", "draft": False, "prerelease": True})
        self.assertIsNone(error)
        self.assertEqual((plan["kind"], plan["source_sha"], plan["version"]), ("allocate", source, "0.2.21"))
        dispatch.assert_not_called()

    def test_unpublished_prerelease_draft_keeps_authenticated_recovery(self) -> None:
        plan, error, _, dispatch = self._drive_prior_cut(
            lambda _source: self._prior_cut(sign={"conclusion": "success"}), state="executed",
            extra_release={"tag_name": f"v{BASE_VERSION}", "draft": True, "prerelease": True})
        self.assertIsNone(error)
        self.assertEqual((plan["kind"], plan["version"]), ("resume", BASE_VERSION))
        dispatch.assert_not_called()

    def test_actual_all_skipped_authority_groups_do_not_trap_recovery_on_the_old_cut(self) -> None:
        plan, error, source, dispatch = self._drive_prior_cut(lambda _s: self._prior_cut(sign={"conclusion": "success"}))
        self.assertIsNone(error)
        self.assertEqual((plan["kind"], plan["source_sha"], plan["version"]), ("allocate", source, "0.2.21"))
        dispatch.assert_not_called()

    def test_unsignable_source_is_never_reallocated_while_it_is_the_newest_green_source(self) -> None:
        plan, error, source, dispatch = self._drive_prior_cut(
            lambda source: self._prior_cut(sign={"conclusion": "success"}, source=source), source_bound=True, owns=True)
        self.assertIsNone(error)
        self.assertEqual(plan, {"kind": "skip"})
        dispatch.assert_not_called()

    def test_only_a_positively_established_skipped_dag_on_an_owner_authorized_cut_is_abandoned(self) -> None:
        not_proved = {
            "every authority job executed": dict(state="executed"),
            "absent, incomplete or transient job snapshot": dict(state="unknown"),
            "signing run is not the canonical tag-ref run": dict(native_sign={"head_branch": "main"}),
            "signing run is foreign to this repository": dict(native_sign={"repository": {"full_name": "other/repo"}}),
            "signing run came from another event": dict(native_sign={"event": "push"}),
            "signing run is not terminal-green": dict(native_sign={"conclusion": "cancelled"}),
            "attempt metadata is unusable": dict(native_sign={"run_attempt": 0}),
        }
        for name, options in not_proved.items():
            with self.subTest(name):
                plan, error, _, dispatch = self._drive_prior_cut(lambda _s: self._prior_cut(sign={"conclusion": "success"}), **options)
                self.assertIsNone(error)
                self.assertEqual(plan["kind"], "resume", "an unproven cut must keep its normal recovery, never be abandoned")
                self.assertEqual(plan["version"], BASE_VERSION)
                dispatch.assert_not_called()
        with self.subTest("an in-flight qualification is never touched"):
            plan, error, _, dispatch = self._drive_prior_cut(
                lambda _s: self._prior_cut(qualification={"status": "in_progress", "conclusion": None}))
            self.assertIsNone(error)
            self.assertEqual(plan["kind"], "resume")
            dispatch.assert_not_called()

    def test_owner_bound_terminal_signing_failure_retains_the_old_cut_and_admits_a_corrected_new_source(self) -> None:
        for conclusion in release_reuse.TERMINAL_SIGNING_FAILURES:
            with self.subTest(conclusion):
                plan, error, source, dispatch = self._drive_prior_cut(
                    lambda _s: self._prior_cut(sign={"conclusion": conclusion}), native_sign={"conclusion": conclusion})
                self.assertIsNone(error)
                self.assertEqual((plan["kind"], plan["source_sha"], plan["version"]), ("allocate", source, "0.2.21"))
                self.assertNotEqual(plan["source_sha"], SOURCE_SHA, "the corrected source is a different source")
                self.assertIn(f"RETAINED=signing-failed source_sha={SOURCE_SHA} version={BASE_VERSION} sign_run_id=777 attempt=1",
                              self.drive_output)
                dispatch.assert_not_called()

    def test_failed_cut_is_never_recertified_resigned_or_reallocated_as_the_same_source(self) -> None:
        plan, error, source, dispatch = self._drive_prior_cut(
            lambda source: self._prior_cut(sign={"conclusion": "failure"}, source=source), native_sign={"conclusion": "failure"},
            source_bound=True, owns=True)
        self.assertIsNone(error)
        self.assertEqual(plan, {"kind": "skip"})
        self.assertIn("REASON=selected-source-signing-unrepairable", self.drive_output)
        dispatch.assert_not_called()

    def test_unproven_signing_failures_keep_the_diagnose_refusal(self) -> None:
        refused = {
            "cancelled is not a terminal failure": dict(listed="cancelled", native_sign={"conclusion": "cancelled"}),
            "signing run is not the canonical tag-ref run": dict(native_sign={"head_branch": "main"}),
            "signing run is foreign to this repository": dict(native_sign={"repository": {"full_name": "other/repo"}}),
            "signing run came from another event": dict(native_sign={"event": "push"}),
            "attempt changed on re-read": dict(after_sign={"run_attempt": 2}),
            "run no longer failed on re-read": dict(after_sign={"conclusion": "success"}),
            "cut not owned by its allocation": dict(owns=False),
        }
        for name, options in refused.items():
            with self.subTest(name):
                options = dict(options)
                listed = options.pop("listed", "failure")
                native = dict(options.pop("native_sign", {}), conclusion=listed)
                plan, error, _, dispatch = self._drive_prior_cut(
                    lambda _s: self._prior_cut(sign={"conclusion": listed}), native_sign=native, **options)
                self.assertRegex(str(error), "tag-ref signing 777 failed|does not own its claimed allocation")
                self.assertIsNone(plan)
                dispatch.assert_not_called()
        with self.subTest("a failed signing run on an unbound cut is never classified"):
            unbound = release_reuse.UnboundQualification("no owner authority binds this qualification")
            with patch.object(release_reuse, "_terminal_unbound_failure", return_value=False):
                plan, error, _, dispatch = self._drive_prior_cut(
                    lambda _s: self._prior_cut(sign={"conclusion": "failure"}), native_sign={"conclusion": "failure"},
                    owner=lambda *a, **k: (_ for _ in ()).throw(unbound))
            self.assertIs(error, unbound)
            self.assertIsNone(plan)

    def test_unbound_or_title_forged_cut_is_never_classified_or_abandoned(self) -> None:
        unbound = release_reuse.UnboundQualification("no owner authority binds this qualification")
        with patch.object(release_reuse, "_terminal_unbound_failure", return_value=False):
            plan, error, _, dispatch = self._drive_prior_cut(
                lambda _s: self._prior_cut(sign={"conclusion": "success"}), owner=lambda *a, **k: (_ for _ in ()).throw(unbound))
        self.assertIs(error, unbound)
        self.assertIsNone(plan)
        dispatch.assert_not_called()
        plan, error, _, dispatch = self._drive_prior_cut(lambda _s: self._prior_cut(sign={"conclusion": "success"}), owns=False)
        self.assertRegex(str(error), "does not own its claimed allocation")
        self.assertIsNone(plan)
        dispatch.assert_not_called()

    def test_signing_authority_is_proved_only_from_a_complete_attempt_fenced_job_snapshot(self) -> None:
        run = {"id": 777, "run_attempt": 1, "status": "completed", "conclusion": "success"}
        def job(name, conclusion="success", status="completed", run_id=777):
            return {"name": name, "status": status, "conclusion": conclusion, "run_id": run_id}
        def state(jobs, *, after=None, total=None, sign=None):
            def api(repository, endpoint, **kwargs):
                if endpoint == "actions/runs/777/attempts/1/jobs?per_page=100":
                    return [{"jobs": jobs, "total_count": len(jobs) if total is None else total}]
                if endpoint == "actions/runs/777":
                    return dict(run, **(after or {}))
                raise AssertionError(endpoint)
            with patch.object(release_reuse, "_api", side_effect=api):
                return release_reuse._sign_authority_state(REPOSITORY, sign or run)
        green = [job("attest (linux-x64-gnu)"), job("attest (darwin-arm64-none)"), job("attest-index"),
                 job("signed-consumers (linux-x64-gnu, ubuntu-24.04)"), job("validate-tag")]
        skipped = [job("attest", "skipped"), job("attest-index", "skipped"), job("signed-consumers", "skipped"), job("validate-tag")]
        self.assertEqual(state(green), "executed")
        self.assertEqual(state(skipped), "unexecuted")
        self.assertEqual(state([job("attest"), job("attest-index"), job("signed-consumers", "skipped")]), "unexecuted")
        for name, outcome in {
            "absent group (attest-index cannot stand in for attest)": state([job("attest-index"), job("signed-consumers (a)")]),
            "attest-index missing": state([j for j in green if j["name"] != "attest-index"]),
            "a failed consumer leg is failure, not a skipped DAG": state(green[:3] + [job("signed-consumers (a)", "failure")]),
            "a cancelled leg": state(green + [job("attest (linux-arm64-gnu)", "cancelled")]),
            "a job still in progress": state(green[:3] + [job("signed-consumers (a)", None, "in_progress")]),
            "incomplete page (total_count differs)": state(skipped, total=len(skipped) + 5),
            "a job from another run": state([job("attest", "skipped", run_id=1), *skipped[1:]]),
            "no jobs at all": state([]),
            "attempt changed after the snapshot": state(skipped, after={"run_attempt": 2}),
            "run no longer terminal-green after the snapshot": state(skipped, after={"conclusion": "failure"}),
            "unusable attempt": state(skipped, sign=dict(run, run_attempt=0)),
        }.items():
            with self.subTest(name):
                self.assertEqual(outcome, "unknown")

    def test_signing_classification_never_trusts_a_title_without_canonical_sign_metadata(self) -> None:
        allocation, _, _ = owner_fixture()
        row = self._prior_cut(sign={"conclusion": "success"})[1]
        canonical = dict(candidate_run(), id=777, head_branch=f"v{BASE_VERSION}", display_title=row["display_title"])
        def decide(native, rows=None, state="unexecuted"):
            with patch.object(release_reuse, "_api", return_value=native), \
                 patch.object(release_reuse, "_sign_authority_state", return_value=state):
                return release_reuse._signing_terminal_outcome(REPOSITORY, [row] if rows is None else rows, allocation)
        self.assertEqual(decide(canonical), {"outcome": "skipped-dag", "run_id": 777, "run_attempt": 1})
        self.assertIsNone(decide(canonical, state="executed"))
        self.assertIsNone(decide(canonical, state="unknown"))
        self.assertIsNone(decide(canonical, rows=[]))
        self.assertIsNone(decide(dict(canonical, display_title="sign 0.2.20 " + "c" * 40 + " train-810")))
        self.assertIsNone(decide(dict(canonical, head_sha="c" * 40)))
        self.assertIsNone(decide(None))
        failed = dict(canonical, conclusion="failure")
        self.assertEqual(decide(failed), {"outcome": "failed", "run_id": 777, "run_attempt": 1, "conclusion": "failure"})
        self.assertIsNone(decide(dict(failed, conclusion="cancelled")))
        self.assertIsNone(decide(dict(failed, status="in_progress", conclusion=None)))
        self.assertIsNone(decide(dict(failed, head_sha="c" * 40)))
        self.assertIsNone(decide(dict(failed, event="push")))

    def test_missing_published_tag_reserves_its_version_without_blocking_allocation(self) -> None:
        with self.published_floor_case(orphan=True) as (args, root, source, dispatch):
            self.assertEqual(release_reuse._drive(args), 0)
            plan = json.loads((root / "plan.json").read_text())
            self.assertEqual(plan["kind"], "allocate")
            self.assertEqual(plan["version"], "0.2.23")
            self.assertEqual(plan["source_sha"], source)
            self.assertEqual(plan["base_tag"], "v0.2.19")
            self.assertNotIn("v0.2.22", release_reuse._command(["git", "tag", "--list"]).splitlines())
            dispatch.assert_not_called()

    def test_published_version_floor_allows_new_allocation_once_its_tag_is_present(self) -> None:
        for tagged, expected in ((False, "0.2.20"), (True, "0.2.23")):
            with self.published_floor_case(with_published_tag=tagged) as (args, root, source, dispatch):
                self.assertEqual(release_reuse._drive(args), 0)
                plan = json.loads((root / "plan.json").read_text())
                self.assertEqual(plan["version"], expected)
                self.assertEqual(plan["source_sha"], source)
                self.assertEqual(plan["kind"], "allocate")
                dispatch.assert_not_called()

    def test_notes_floor_stays_bound_to_ci_source_after_main_publishes_a_descendant(self) -> None:
        with self.published_floor_case(with_published_tag=True, unpublished_tag="v0.2.47",
                                       tag_on_source=True) as (_, _, source, dispatch):
            tree = release_reuse._command(["git", "rev-parse", f"{source}^{{tree}}"])
            later = release_reuse._command(["git", "commit-tree", tree, "-p", source, "-m", "later publication"])
            release_reuse._command(["git", "update-ref", "refs/tags/v0.2.22", later])
            release_reuse._command(["git", "update-ref", "refs/remotes/origin/main", later])
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                self.assertEqual(release_reuse.main(["notes-floor", "--repository", REPOSITORY,
                                                    "--source-sha", source]), 0)
            self.assertEqual(output.getvalue().strip(), "v0.2.19")
            self.assertEqual(release_reuse._command(["git", "rev-parse", "HEAD"]), source)
            self.assertEqual(release_reuse._command(["git", "rev-parse", "v0.2.22"]), later)
            dispatch.assert_not_called()

    def test_unpublished_tags_reserve_versions_without_starving_qualified_source(self) -> None:
        for patch_number in (22, 47):
            for tag_on_source in (False, True):
                reserved = f"v0.2.{patch_number}"
                with self.subTest(tag=reserved, tag_on_source=tag_on_source), \
                     self.published_floor_case(unpublished_tag=reserved, tag_on_source=tag_on_source) as (args, root, source, dispatch):
                    before = release_reuse._command(["git", "rev-parse", reserved])
                    self.assertEqual(release_reuse._drive(args), 0)
                    plan = json.loads((root / "plan.json").read_text())
                    self.assertEqual(plan["kind"], "allocate")
                    self.assertEqual(plan["version"], f"0.2.{patch_number + 1}")
                    self.assertEqual(plan["source_sha"], source)
                    self.assertEqual(plan["base_tag"], "v0.2.19")
                    self.assertEqual(release_reuse._command(["git", "rev-parse", reserved]), before)
                    self.assertEqual(release_reuse._command(["git", "rev-parse", "HEAD"]), source)
                    dispatch.assert_not_called()

    def test_unpublished_high_tag_cannot_hide_authenticated_inflight_candidate(self) -> None:
        with self.published_floor_case(unpublished_tag="v0.2.47") as (args, root, _, dispatch):
            pending = dict(candidate_run(), status="in_progress", conclusion=None, display_title=release_reuse.release_title("qualify", BASE_VERSION, SOURCE_SHA, "810"))
            with patch.object(release_reuse, "_run_rows", return_value=[pending]), \
                 patch.object(release_reuse, "_find_owner_for_qualification", return_value=owner_fixture()):
                self.assertEqual(release_reuse._drive(args), 0)
            plan = json.loads((root / "plan.json").read_text())
            self.assertEqual(plan["kind"], "resume")
            self.assertEqual(plan["qualification_run_id"], RUN_ID)
            self.assertEqual(plan["version"], BASE_VERSION)
            dispatch.assert_not_called()

    def test_native_running_release_blocks_allocation_not_its_tag(self) -> None:
        for status in ("queued", "in_progress", "waiting", None):
            with self.subTest(status=status), \
                 self.published_floor_case(unpublished_tag="v0.2.22") as (args, root, _, dispatch):
                active = dict(candidate_run(), status=status, conclusion=None, display_title="Unrecognized active release")
                with patch.object(release_reuse, "_run_rows", return_value=[active]):
                    with self.assertRaises(ValueError):
                        release_reuse._drive(args)
                self.assertFalse((root / "plan.json").exists())
                dispatch.assert_not_called()

    def test_unpublished_tag_with_no_qualified_source_skips_without_allocating(self) -> None:
        with self.published_floor_case(unpublished_tag="v0.2.22") as (args, root, _, dispatch), \
             patch.object(release_reuse, "select_source", return_value=None):
            self.assertEqual(release_reuse._drive(args), 0)
            self.assertEqual(json.loads((root / "plan.json").read_text()), {"kind": "skip"})
            dispatch.assert_not_called()

    def test_terminal_unbound_failures_do_not_lock_future_qualified_allocation(self) -> None:
        for conclusion in ("failure", "cancelled", "timed_out"):
            with self.subTest(conclusion=conclusion), \
                 self.published_floor_case(unpublished_tag="v0.2.22") as (args, root, source, dispatch):
                terminal = dict(candidate_run(source), conclusion=conclusion,
                                display_title="Unrecognized terminal release")
                with patch.object(release_reuse, "_run_rows", return_value=[terminal]):
                    self.assertEqual(release_reuse._drive(args), 0)
                plan = json.loads((root / "plan.json").read_text())
                self.assertEqual(plan["kind"], "allocate")
                self.assertEqual(plan["version"], "0.2.23")
                self.assertEqual(plan["source_sha"], source)
                dispatch.assert_not_called()

    def test_off_main_published_tag_does_not_hide_or_block_authenticated_recovery(self) -> None:
        for status in ("in_progress", "completed"):
            with self.subTest(status=status), \
                 self.published_floor_case(with_published_tag=True, published_off_main=True) as (args, root, source, dispatch):
                allocation, binding, notes = owner_fixture()
                allocation["source_sha"] = source
                binding["allocation_sha256"] = hashlib.sha256((json.dumps(allocation, sort_keys=True) + "\n").encode()).hexdigest()
                pending = dict(candidate_run(source), status=status, conclusion="success" if status == "completed" else None,
                               display_title=release_reuse.release_title("qualify", BASE_VERSION, source, "810"))
                dispatch.return_value = "67890"
                def runs(repository, workflow, event="workflow_dispatch"):
                    return [pending] if workflow == "release.yml" else []
                with patch.object(release_reuse, "_run_rows", side_effect=runs), \
                     patch.object(release_reuse, "_find_owner_for_qualification", return_value=(allocation, binding, notes)):
                    self.assertEqual(release_reuse._drive(args), 0)
                plan = json.loads((root / "plan.json").read_text())
                self.assertEqual(plan["kind"], "resume")
                self.assertEqual(plan["qualification_run_id"], RUN_ID)
                self.assertEqual(plan["version"], BASE_VERSION)
                self.assertEqual(release_reuse._promotion(argparse.Namespace(repository=REPOSITORY, source_sha=source, version=BASE_VERSION)), 0)

    def test_unpublished_reservation_cannot_block_qualified_promotion_or_latest(self) -> None:
        with self.published_floor_case(unpublished_tag="v0.2.47", tag_on_source=True) as (_, _, source, dispatch):
            args = argparse.Namespace(repository=REPOSITORY, source_sha=source, version=BASE_VERSION)
            self.assertEqual(release_reuse._promotion(args), 0)
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                self.assertEqual(release_reuse._latest_flag(args), 0)
            self.assertEqual(output.getvalue().strip(), "--latest")
            dispatch.assert_not_called()

    def test_actual_newer_publication_still_prevents_version_and_latest_regression(self) -> None:
        with self.published_floor_case(with_published_tag=True) as (_, _, source, dispatch):
            args = argparse.Namespace(repository=REPOSITORY, source_sha=source, version=BASE_VERSION)
            with self.assertRaises(ValueError):
                release_reuse._promotion(args)
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                self.assertEqual(release_reuse._latest_flag(args), 0)
            self.assertEqual(output.getvalue().strip(), "--latest=false")
            dispatch.assert_not_called()
class ExecutionCodeTrustTest(unittest.TestCase):
    @contextlib.contextmanager
    def authority_case(self, *, owner_off=False, qualification_off=False, source_later=False):
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            environment = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
            native_run = release_reuse.subprocess.run
            def git(repo, *args):
                result = native_run(["git", "-C", str(repo), *args], text=True, stdout=release_reuse.subprocess.PIPE,
                                    stderr=release_reuse.subprocess.PIPE, timeout=30, env=environment)
                self.assertEqual(result.returncode, 0, result.stderr)
                return result.stdout.strip()
            writer = root / "writer"
            writer.mkdir()
            git(writer, "init", "-q", "--initial-branch=main")
            git(writer, "config", "user.name", "Execution Trust Fixture")
            git(writer, "config", "user.email", "execution@example.invalid")
            git(writer, "config", "core.hooksPath", "/dev/null")
            git(writer, "config", "commit.gpgsign", "false")
            history = []
            for number in range(4):
                (writer / "code.txt").write_text(f"main code {number}\n")
                git(writer, "add", "code.txt")
                git(writer, "commit", "-qm", f"main {number}")
                history.append(git(writer, "rev-parse", "HEAD"))
            source, historical_owner, historical_qualification, tip = history
            base = source
            if source_later:
                source, historical_qualification = historical_qualification, tip
            git(writer, "checkout", "-q", "--detach", base)
            (writer / "code.txt").write_text("off-main malicious execution\n")
            git(writer, "commit", "-qam", "off-main code")
            off_main = git(writer, "rev-parse", "HEAD")
            git(writer, "checkout", "-q", "--detach", tip)
            git(writer, "tag", "main", off_main)
            remote, evil = root / "trusted.git", root / "evil.git"
            git(root, "clone", "-q", "--bare", str(writer), str(remote))
            git(root, "clone", "-q", "--bare", str(remote), str(evil))
            git(evil, "update-ref", "refs/heads/main", off_main)
            checkout = root / "checkout"
            checkout.mkdir()
            git(checkout, "init", "-q")
            if source_later:
                git(checkout, "fetch", "-q", "--depth=1", remote.as_uri(), source)
                git(checkout, "checkout", "-q", "--detach", source)
            else:
                git(checkout, "fetch", "-q", "--depth=1", remote.as_uri(), "refs/heads/main:refs/remotes/origin/main")
                git(checkout, "checkout", "-q", "--detach", tip)
            git(checkout, "fetch", "-q", "--no-tags", remote.as_uri(), "refs/tags/main:refs/tags/main")
            git(checkout, "remote", "add", "origin", evil.as_uri())
            self.assertEqual(git(checkout, "rev-parse", "--is-shallow-repository"), "true")
            self.assertEqual(git(checkout, "rev-parse", "refs/tags/main^{commit}"), off_main)
            self.assertEqual(git(remote, "rev-parse", "refs/heads/main^{commit}"), tip)
            owner_head = off_main if owner_off else historical_owner
            qualification_head = off_main if qualification_off else historical_qualification
            allocation, canonical, notes = owner_fixture()
            allocation.update(source_sha=source, owner_sha=owner_head)
            allocation_bytes = (json.dumps(allocation, sort_keys=True) + "\n").encode()
            canonical.update(allocation_sha256=hashlib.sha256(allocation_bytes).hexdigest(), qualification_head_sha=qualification_head)
            selected = dict(allocation, qualification_run_id=RUN_ID, qualification_attempt=1,
                            allocation_artifact_id="900", allocation_sha256=canonical["allocation_sha256"])
            owner = dict(candidate_run(owner_head), id=810, path=release_reuse.OWNER_WORKFLOW, event="workflow_run",
                         created_at="2026-10-17T00:50:00Z", run_started_at="2026-10-17T00:50:00Z",
                         updated_at="2026-10-17T01:20:00Z", conclusion="failure")
            producer = dict(candidate_run(qualification_head),
                            display_title=release_reuse.release_title("qualify", BASE_VERSION, source, "810"))
            artifacts = [{"id": 900, "name": "release-allocation-1", "expired": False, "created_at": "2026-10-17T00:55:00Z",
                          "workflow_run": {"id": 810, "head_sha": owner_head}},
                         {"id": 901, "name": "release-qualification-1", "expired": False, "created_at": "2026-10-17T01:01:00Z",
                          "workflow_run": {"id": 810, "head_sha": owner_head}}]
            def api(repository, endpoint, **kwargs):
                if endpoint == "actions/runs/810/attempts/1":
                    return owner
                if endpoint == f"actions/runs/{RUN_ID}":
                    return producer
                if endpoint == "actions/runs/810/artifacts?per_page=100":
                    return [{"artifacts": artifacts}]
                raise AssertionError(endpoint)
            def artifact_files(repository, artifact, expected):
                if artifact["id"] == 900:
                    return {"allocation.json": allocation_bytes, "release-notes.md": notes}
                return {"qualification.json": json.dumps(canonical).encode()}
            fetches = []
            def transport(argv, **kwargs):
                self.assertEqual(argv[0], "git", "No live service calls belong in this fixture")
                actual = list(argv)
                if "fetch" in actual:
                    fetches.append(list(actual))
                    canonical_url = f"https://github.com/{REPOSITORY}.git"
                    self.assertIn(canonical_url, actual, "Caller-controlled origin is not execution-code authority")
                    actual = [remote.as_uri() if value == canonical_url else value for value in actual]
                kwargs.update(cwd=str(checkout), env=environment)
                return native_run(actual, **kwargs)
            args = argparse.Namespace(repository=REPOSITORY, train_id="810", train_attempt="1", qualification_id=RUN_ID,
                                      qualification_attempt=1, source_sha=source, version=BASE_VERSION, base_tag="v0.2.19",
                                      output=str(root / "selection"), timeout=0)
            with patch.object(release_reuse, "_api", side_effect=api), \
                 patch.object(release_reuse, "_artifact_files", side_effect=artifact_files), \
                 patch.object(release_reuse.subprocess, "run", side_effect=transport), \
                 contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                yield args, selected, notes, producer, checkout, tip, off_main, fetches

    def test_off_main_owner_with_main_label_and_legitimate_q_is_refused(self) -> None:
        with self.authority_case(owner_off=True) as (args, selected, notes, _, _, _, _, _):
            with self.assertRaisesRegex(ValueError, "refs/heads/main"):
                release_reuse._require_allocation(args)
            with self.assertRaisesRegex(ValueError, "refs/heads/main"):
                release_reuse._authorize_selection(REPOSITORY, selected, notes, args.source_sha, BASE_VERSION, "810")

    def test_off_main_qualification_with_main_label_and_legitimate_q_is_refused(self) -> None:
        with self.authority_case(qualification_off=True) as (args, selected, notes, _, _, _, _, _):
            with self.assertRaisesRegex(ValueError, "refs/heads/main"):
                release_reuse._require_allocation(args)
            with self.assertRaisesRegex(ValueError, "refs/heads/main"):
                release_reuse._authorize_selection(REPOSITORY, selected, notes, args.source_sha, BASE_VERSION, "810")

    def test_historical_main_execution_remains_authorized_after_owner_end_and_shallow_checkout(self) -> None:
        with self.authority_case(source_later=True) as (args, selected, notes, producer, checkout, tip, off_main, fetches):
            self.assertEqual(release_reuse._require_allocation(args), 0)
            self.assertEqual(release_reuse._authorize_selection(REPOSITORY, selected, notes, args.source_sha, BASE_VERSION, "810"), producer)
            result = release_reuse._command(["git", "rev-parse", "--is-shallow-repository"])
            self.assertEqual(result, "false")
            self.assertTrue(fetches)
            self.assertTrue(all(any(value.startswith("refs/heads/main:") for value in call) for call in fetches))
            self.assertNotEqual(tip, off_main)
class PublishedAssetsTest(unittest.TestCase):
    @contextlib.contextmanager
    def release_fixture(self, *, only_index=False, corrupt=None, race=None, deny_signature=False, consumer_failure=None):
        with owned_tmp("release-reuse-test") as directory:
            root = Path(directory)
            assets = {}
            files = {}
            for platform in release_reuse.SHIPPING_PLATFORMS:
                archive_dir, sbom_dir = root / "archives" / platform, root / "sboms" / platform
                archive_dir.mkdir(parents=True)
                sbom_dir.mkdir(parents=True)
                name = f"omp-kit-v{BASE_VERSION}-{platform}.tar"
                content = f"certified fixture bytes for {platform}".encode()
                (archive_dir / name).write_bytes(content)
                files[name] = content
                assets[platform] = {"filename": name, "sha256": hashlib.sha256(content).hexdigest(),
                                    "manifest_sha256": "a" * 64}
                sbom = f"sbom-{platform}.spdx.json"
                files[sbom] = json.dumps({"fixture": platform}).encode()
                (sbom_dir / sbom).write_bytes(files[sbom])
            index = {"schema_version": 1, "version": BASE_VERSION, "source_tag": f"v{BASE_VERSION}", "assets": assets}
            files["release-index.json"] = json.dumps(index).encode()
            (root / "release-index.json").write_bytes(files["release-index.json"])
            _, _, owner_notes = owner_fixture()
            (root / "notes.md").write_bytes(owner_notes)
            (root / "binding.json").write_text(json.dumps(selected_owner()))
            qualified = dict(candidate_run("f" * 40), display_title=release_reuse.release_title("qualify", BASE_VERSION, SOURCE_SHA, "810"))
            producer = dict(candidate_run(), id=67890, head_branch=f"v{BASE_VERSION}", display_title=release_reuse.release_title("sign", BASE_VERSION, SOURCE_SHA, "810"))
            (root / "producer.json").write_text(json.dumps(producer))
            remote = {name: {"id": 1000 + number, "name": name, "bytes": content}
                      for number, (name, content) in enumerate(files.items()) if not only_index or name == "release-index.json"}
            if corrupt:
                remote[corrupt]["bytes"] = b"!" * len(remote[corrupt]["bytes"])
            uploads = []
            attestations = []
            consumer_rows = []
            consumer_files = {}
            for number, platform in enumerate(release_reuse.SHIPPING_PLATFORMS):
                name = f"signed-consumer-{platform}-attempt-1"
                consumer_rows.append({"id": 3000 + number, "name": name, "expired": False,
                                      "created_at": "2026-10-17T01:05:00Z",
                                      "workflow_run": {"id": 67890, "head_sha": SOURCE_SHA}})
                receipt = {
                    "schema_version": 1, "kind": "signed-native-consumer", "platform": platform,
                    "version": BASE_VERSION, "source_sha": SOURCE_SHA,
                    "archive_sha256": assets[platform]["sha256"],
                    "index_sha256": hashlib.sha256(files["release-index.json"]).hexdigest(),
                    "run_id": "67890", "run_attempt": 1, "previous_version": "0.2.19",
                    "installed_version": BASE_VERSION, "checks": {"public_installer": True, "compiled_upgrade": True},
                }
                if consumer_failure == "noop":
                    receipt["checks"]["compiled_upgrade"] = False
                if consumer_failure == "foreign":
                    receipt["run_id"] = RUN_ID
                consumer_files[name] = {"receipt.json": json.dumps(receipt).encode()}
            if consumer_failure == "missing":
                consumer_rows.pop()
            def artifact_files(repository: str, artifact: dict[str, Any], expected: set[str]) -> dict[str, bytes]:
                self.assertEqual(expected, {"receipt.json"})
                return consumer_files[artifact["name"]]
            def api(repository, endpoint, **kwargs):
                if endpoint == "actions/runs/67890":
                    return producer
                if endpoint == "actions/runs/67890/artifacts?per_page=100":
                    return [{"artifacts": consumer_rows}]
                if endpoint == f"actions/runs/{RUN_ID}":
                    return qualified
                if endpoint == "releases?per_page=100":
                    return [[{"id": 55, "tag_name": f"v{BASE_VERSION}", "draft": False, "prerelease": False,
                              "body": owner_notes.decode()},
                             {"id": 54, "tag_name": "v0.2.19", "draft": False, "prerelease": False, "body": "previous"}]]
                if endpoint == f"commits/v{BASE_VERSION}":
                    return {"sha": SOURCE_SHA}
                if endpoint == "releases/55/assets?per_page=100":
                    return [[{"id": row["id"], "name": row["name"], "size": len(row["bytes"])} for row in remote.values()]]
                raise AssertionError(endpoint)
            def process(argv, **kwargs):
                if argv[:3] == ["gh", "attestation", "verify"]:
                    attestations.append(argv)
                    return release_reuse.subprocess.CompletedProcess(argv, 1 if deny_signature else 0, "", "invalid authority" if deny_signature else "")
                if argv[:3] == ["gh", "release", "upload"]:
                    self.assertNotIn("--clobber", argv)
                    path = Path(argv[4])
                    uploads.append(path.name)
                    content = path.read_bytes()
                    if race == "mismatch":
                        content = b"!" * len(content)
                    remote[path.name] = {"id": 2000 + len(uploads), "name": path.name, "bytes": content}
                    return release_reuse.subprocess.CompletedProcess(argv, 1 if race else 0, "", "upload race" if race else "")
                if argv[:2] == ["gh", "api"]:
                    asset_id = int(argv[-1].rsplit("/", 1)[1])
                    row = next(row for row in remote.values() if row["id"] == asset_id)
                    kwargs["stdout"].write(row["bytes"])
                    return release_reuse.subprocess.CompletedProcess(argv, 0, None, b"")
                raise AssertionError(argv)
            args = argparse.Namespace(repository=REPOSITORY, version=BASE_VERSION, source_sha=SOURCE_SHA,
                                      index=str(root / "release-index.json"), archives=str(root / "archives"),
                                      sboms=str(root / "sboms"), notes=str(root / "notes.md"), producer_run=str(root / "producer.json"),
                                      binding=str(root / "binding.json"))
            with patch.object(release_reuse, "_api", side_effect=api), \
                 patch.object(release_reuse, "_load_owner_authority", return_value=owner_fixture()), \
                 patch.object(release_reuse, "_artifact_files", side_effect=artifact_files), \
                 patch.object(release_reuse.subprocess, "run", side_effect=process), contextlib.redirect_stdout(io.StringIO()), \
                 contextlib.redirect_stderr(io.StringIO()):
                yield args, files, remote, uploads, attestations

    def test_missing_failed_or_foreign_signed_consumer_refuses_even_complete_release_assets(self) -> None:
        for failure in ("missing", "noop", "foreign"):
            with self.subTest(failure=failure), self.release_fixture(consumer_failure=failure) as (args, _, _, uploads, _):
                with self.assertRaises(ValueError):
                    release_reuse._repair_release(args)
                self.assertEqual(uploads, [])

    def test_matching_index_alone_repairs_all_missing_certified_assets(self) -> None:
        with self.release_fixture(only_index=True) as (args, files, remote, uploads, attestations):
            self.assertEqual(release_reuse._repair_release(args), 0)
            self.assertEqual(set(uploads), set(files) - {"release-index.json"})
            self.assertEqual({name: row["bytes"] for name, row in remote.items()}, files)
            self.assertEqual(len(attestations), 4)
            for command in attestations:
                self.assertIn("--source-digest", command)
                self.assertIn(SOURCE_SHA, command)
                self.assertIn("https://token.actions.githubusercontent.com", command)

    def test_complete_release_rechecks_assets_and_authority_without_overwriting(self) -> None:
        with self.release_fixture() as (args, _, _, uploads, attestations):
            self.assertEqual(release_reuse._repair_release(args), 0)
            self.assertEqual(uploads, [])
            self.assertEqual(len(attestations), 4)

    def test_mismatched_existing_archive_index_or_sbom_refuses_before_repair(self) -> None:
        for corrupt in ("release-index.json", f"omp-kit-v{BASE_VERSION}-linux-arm64-gnu.tar", "sbom-linux-x64-gnu.spdx.json"):
            with self.release_fixture(corrupt=corrupt) as (args, _, _, uploads, _):
                with self.assertRaisesRegex(ValueError, "mismatches certified hash"):
                    release_reuse._repair_release(args)
                self.assertEqual(uploads, [])
        with self.release_fixture(only_index=True, deny_signature=True) as (args, _, _, uploads, _):
            with self.assertRaises(ValueError):
                release_reuse._repair_release(args)
            self.assertEqual(uploads, [])

    def test_no_clobber_upload_race_is_accepted_only_after_exact_reread(self) -> None:
        with self.release_fixture(only_index=True, race="matching") as (args, _, _, uploads, _):
            self.assertEqual(release_reuse._repair_release(args), 0)
            self.assertEqual(len(uploads), 6)
        with self.release_fixture(only_index=True, race="mismatch") as (args, _, _, uploads, _):
            with self.assertRaises(ValueError):
                release_reuse._repair_release(args)
            self.assertEqual(len(uploads), 1)

class PostPublicationLong(unittest.TestCase):
    def call(self, kind: str, *, flaw: str = "", verify: bool = False):
        tag = f"v{BASE_VERSION}"
        release = {"id": 812, "tag_name": tag, "draft": False, "prerelease": False,
                   "published_at": "2026-12-11T12:00:00Z"}
        producer = candidate_run()
        execution = "c" * 40 if kind == "train" else SOURCE_SHA
        producer.update(path=release_reuse.OWNER_WORKFLOW if kind == "train" else release_reuse.RELEASE_WORKFLOW,
                        head_branch="main" if kind == "train" else tag, status="in_progress", conclusion=None)
        producer["head_sha"] = execution
        names = ["publish", f"verify-published {tag} {SOURCE_SHA}"] if kind == "train" else ["attest-local"]
        jobs = [{"name": name, "run_id": int(RUN_ID), "status": "completed", "conclusion": "success"} for name in names]
        jobs.append({"name": "dispatch-long release 812", "run_id": int(RUN_ID), "status": "in_progress"})
        served_sha = SOURCE_SHA
        if flaw == "draft":
            release["draft"] = True
        elif flaw == "unpublished":
            release["published_at"] = None
        elif flaw == "repository":
            producer["repository"] = {"full_name": "foreign/tool"}
        elif flaw == "other-workflow":
            producer["path"] = ".github/workflows/ci.yml"
        elif flaw == "rehearse":
            producer["head_branch"] = "main"
        elif flaw == "old-attempt":
            producer["run_attempt"] = 2
        elif flaw == "wrong-source-job":
            jobs[1]["name"] = f"verify-published {tag} {'b' * 40}"
        elif flaw == "promotion-noop":
            jobs.pop(1)
        elif flaw == "producer-red":
            jobs[1]["conclusion"] = "failure"
        elif flaw == "moved-tag":
            served_sha = "b" * 40
        elif flaw == "replacement-release":
            release["id"] = 813
        endpoints = {
            f"releases/tags/{tag}": release,
            f"commits/refs%2Ftags%2F{tag}": {"sha": served_sha},
            f"actions/runs/{RUN_ID}/attempts/1": producer,
            f"actions/runs/{RUN_ID}/attempts/1/jobs?per_page=100": [{"jobs": jobs}],
        }
        for commit in (SOURCE_SHA, execution):
            rejected = (flaw == "foreign-tag" and commit == SOURCE_SHA) or (flaw == "foreign-train" and commit == execution)
            endpoints[f"compare/{commit}...refs%2Fheads%2Fmain?per_page=1"] = {
                "status": "diverged" if rejected else "ahead", "merge_base_commit": {"sha": "b" * 40 if rejected else commit},
            }

        def api(repository, endpoint, **_options):
            self.assertEqual(repository, REPOSITORY)
            return endpoints[endpoint]

        params = ["--repository", REPOSITORY, "--version", BASE_VERSION, "--source-sha", SOURCE_SHA,
                  "--publisher-run-id", RUN_ID, "--publisher-attempt", "1"]
        requested = {"release-id": 999, "replacement-release": 813}.get(flaw, 812)
        params += ["--release-id", str(requested)]
        out = io.StringIO()
        with patch.object(release_reuse, "_api", side_effect=api), \
             patch.object(release_reuse, "_native_dispatch", return_value="956",
                          side_effect=ValueError("ambiguous dispatch response") if flaw == "ambiguous-post" else None) as dispatch, \
             contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            try:
                rc = release_reuse.main(["verify-long-source" if verify else "dispatch-long", *params])
            except ValueError:
                rc = 4  # CLI's REFUSED mapping; parser errors are unexpected.
        return rc, out.getvalue(), dispatch

    def test_both_publishers_emit_exact_identity_and_receiver_does_not_dispatch(self):
        for kind in ("train", "local-attest"):
            with self.subTest(kind=kind):
                rc, out, dispatch = self.call(kind)
                self.assertEqual(rc, 0)
                self.assertIn("run_id=956", out)
                dispatch.assert_called_once_with(REPOSITORY, "ci-long.yml", "main", {
                    "release_id": "812", "version": BASE_VERSION, "source_sha": SOURCE_SHA,
                    "publisher_run_id": RUN_ID, "publisher_attempt": "1",
                })
                rc, out, dispatch = self.call(kind, verify=True)
                self.assertEqual((rc, out.strip()), (0, SOURCE_SHA))
                dispatch.assert_not_called()

    def test_no_long_dispatch_for_prepublication_or_wrong_authority(self):
        for flaw in ("draft", "unpublished", "repository", "other-workflow", "old-attempt", "wrong-source-job",
                     "promotion-noop", "producer-red", "moved-tag", "rehearse"):
            with self.subTest(flaw=flaw):
                rc, out, dispatch = self.call("local-attest" if flaw == "rehearse" else "train", flaw=flaw)
                self.assertNotEqual(rc, 0)
                self.assertEqual(out, "")
                dispatch.assert_not_called()

    def test_ambiguous_dispatch_is_not_repeated_and_receiver_checks_release_id(self):
        rc, out, dispatch = self.call("train", flaw="ambiguous-post")
        self.assertNotEqual(rc, 0)
        self.assertEqual(out, "")
        dispatch.assert_called_once()
        rc, out, dispatch = self.call("train", flaw="release-id", verify=True)
        self.assertNotEqual(rc, 0)
        self.assertEqual(out, "")
        dispatch.assert_not_called()

    def test_replacement_at_same_tag_and_sha_cannot_borrow_successful_publisher_attempt(self):
        for kind in ("train", "local-attest"):
            for verify in (False, True):
                with self.subTest(kind=kind, verify=verify):
                    rc, out, dispatch = self.call(kind, flaw="replacement-release", verify=verify)
                    self.assertEqual((rc, out), (4, ""))
                    dispatch.assert_not_called()

    def test_green_job_names_cannot_authorize_an_unmerged_release_or_publisher(self):
        for kind, flaw in (("local-attest", "foreign-tag"), ("train", "foreign-train")):
            with self.subTest(kind=kind, flaw=flaw):
                rc, out, dispatch = self.call(kind, flaw=flaw, verify=True)
                self.assertEqual((rc, out), (4, ""))
                dispatch.assert_not_called()
if __name__ == "__main__":
    unittest.main()

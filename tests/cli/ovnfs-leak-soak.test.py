#!/usr/bin/env python3
"""OVNFSZEROLEAK1 acceptance: SOAK1 parser/contract, inventory, forced-exit,
live cleanup and T10 release-repro auditors with planted negatives."""
from __future__ import annotations

import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from kitlib_tmp import owned_tmp
from kitlib_run import run

SPEC = importlib.util.spec_from_file_location("ovnfs_leak_soak", ROOT / "scripts" / "ovnfs-leak-soak.py")
SOAK = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(SOAK)

OID = "0123456789abcdef0123456789abcdef01234567"
OID2 = "89abcdef0123456789abcdef0123456789abcdef"


def expect_refusal(code, fn, *args, **kwargs):
    try:
        fn(*args, **kwargs)
    except SOAK.AuditRefusal as error:
        assert error.code == code, f"wanted {code}, got {error.code}: {error}"
        return error
    raise AssertionError(f"expected {code}")


def sold_receipt(rows, removed):
    return {"rows": rows, "removed": removed}


def minimal_pair():
    roles = list(SOAK.SCENARIOS)
    oids = [f"{i:040x}" for i in range(1, 6)]
    repo_per = {"overlap": {"workers": 5, "distinct_sessions": 5, "arrived": 5,
                            "departed": 5, "overlap": True},
                "sentinel_oids": oids, "unarchived_unique_bytes": 0}
    sessions = [{"name": f"n-{r}", "repo": "companion", "role": r, "session": f"s-{r}",
                 "sentinel_oid": oids[i], "arrived_at": 1.0, "barrier_at": 2.0,
                 "departed_at": 3.0, "terminal": "landed" if r == "land" else "preserved_disposed"}
                for i, r in enumerate(roles)]
    base = {
        "schema_version": 1, "kind": SOAK.KIND, "isolation": "private-mount",
        "repos": ["companion"], "rounds": 1, "workers_per_repo": 5, "peak_parallel_workers": 5,
        "scenarios": {r: 1 for r in roles}, "per_repo": {"companion": repo_per},
        "sessions": sessions, "sentinel_oids": {"companion": oids},
        "reachable_sentinel_oids": 5, "unarchived_unique_bytes": 0,
        "lease": {"clock": "monotonic-fixture", "production_override": False,
                  "lease_duration_s": 60, "stamp_schema": 1, "lease_until": "2026-01-01T00:01:00Z",
                  "checks": [{"at": "leaseUntil-1ms", "state": "live", "fresh": True},
                             {"at": "leaseUntil", "state": "expired", "fresh": False}]},
        "baseline": {"total": 1, "live": 1, "keep": 0, "orphaned_unlanded": 0},
        "remaining_after_teardown": 0, "lost_commits": 0,
    }
    control = dict(base, verdict="PASS", primary="PASS", total=1, live=1, keep=0,
                   orphaned_unlanded=0, growth=0, cohort_ceiling=1,
                   within_cohort_ceiling=True, orphaned_instance=None,
                   census={"baseline": {"total": 1, "live": 1, "keep": 0, "orphaned_unlanded": 0},
                           "total": 1, "live": 1, "keep": 0, "orphaned_unlanded": 0,
                           "growth": 0, "cohort_ceiling": 1, "within_cohort_ceiling": True})
    plant = dict(base, verdict="ORPHANED_UNLANDED", primary="ORPHANED_UNLANDED",
                 total=2, live=1, keep=0, orphaned_unlanded=1, growth=1,
                 cohort_ceiling=1, within_cohort_ceiling=False,
                 orphaned_instance="n-crash",
                 census={"baseline": {"total": 1, "live": 1, "keep": 0, "orphaned_unlanded": 0},
                         "total": 2, "live": 1, "keep": 0, "orphaned_unlanded": 1,
                         "growth": 1, "cohort_ceiling": 1, "within_cohort_ceiling": False})
    return control, plant


def qualifier_tests():
    control, plant = minimal_pair()
    report = SOAK.qualify_receipts(control, plant, ovnfs_present=True)
    assert report["code"] == "SOAK1_QUALIFIED", report
    assert report["deltas"] == {"orphaned_unlanded": 1, "total": 1, "growth": 1}
    expect_refusal("OVNFS_MISSING", SOAK.qualify_receipts, control, plant, ovnfs_present=False)
    expect_refusal("RECEIPT_MISSING", SOAK.qualify_receipts, control, None)
    expect_refusal("RECEIPT_MISSING", SOAK.qualify_receipts, None, plant)
    expect_refusal("SKIP_REJECTED", SOAK.qualify_receipts, control, plant, skip=True)
    skipped = copy.deepcopy(control)
    skipped["skip"] = "SKIP: fake"
    expect_refusal("SKIP_REJECTED", SOAK.qualify_receipts, skipped, plant)
    no_primary = copy.deepcopy(plant)
    no_primary["primary"] = "PASS"
    no_primary["verdict"] = "PASS"
    expect_refusal("PRIMARY_VERDICT_MISSING", SOAK.qualify_receipts, control, no_primary)
    delta = copy.deepcopy(plant)
    delta["census"]["orphaned_unlanded"] = 0
    expect_refusal("CORRELATED_DELTA", SOAK.qualify_receipts, control, delta)
    live = copy.deepcopy(plant)
    live["census"]["live"] = 2
    expect_refusal("PROTECTED_CHANGED", SOAK.qualify_receipts, control, live)
    overlap = copy.deepcopy(control)
    overlap["per_repo"]["companion"]["overlap"]["overlap"] = False
    expect_refusal("OVERLAP_MISSING", SOAK.qualify_receipts, overlap, plant)
    lease = copy.deepcopy(control)
    lease["lease"]["checks"][1]["state"] = "live"
    expect_refusal("LEASE_EXPIRY_MISSING", SOAK.qualify_receipts, lease, plant)
    # The real shell qualifier must refuse a missing ovnfs without emitting SKIP.
    shell = owned_tmp("soak-qualifier", auto_cleanup=False)
    env = dict(os.environ, OVNFS_BIN="/nonexistent/ovnfs", TMPDIR=soak_scratch(shell))
    try:
        completed = run(["sh", str(ROOT / "tests" / "cli" / "ovnfs-leak-soak.test.sh"), "--qualify"],
                        cwd=ROOT, env=env, deadline_s=30, max_output_bytes=1024 * 1024)
        output = (completed.stdout + completed.stderr).decode("utf-8", "replace")
        assert completed.rc != 0, f"qualifier passed without ovnfs: {output}"
        assert "SKIP:" not in output, f"qualifier accepted SKIP: {output}"
    finally:
        shell.cleanup()
    print("qualifying-proof plants ok")


def soak_scratch(owner):
    path = Path(owner.path) / "agent-tmp"
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    return str(path)


def inventory_bundle(files):
    proof = files / "proof.json"
    proof.write_text('{"ok":true}\n', encoding="utf-8")
    manifest = files / "manifest.json"
    manifest.write_text('{"files":[]}\n', encoding="utf-8")
    patch = files / "checkout.patch"
    patch.write_text("diff --git a/a b/a\n", encoding="utf-8")
    rows_before = [
        {"id": "i-dirty", "name": "dirty-1", "source": "/src", "age_hours": 100.0,
         "dirty": True, "index_dirty": True, "owner_live": False, "state": "idle",
         "proof_path": str(proof)},
        {"id": "i-live", "name": "live-1", "source": "/src", "age_hours": 0.5,
         "dirty": False, "index_dirty": False, "owner_live": True, "state": "live",
         "proof_path": str(proof)},
        {"id": "i-clean", "name": "clean-1", "source": "/src", "age_hours": 90.0,
         "dirty": False, "index_dirty": False, "owner_live": False, "state": "idle",
         "proof_path": str(proof)},
    ]
    rows_after = [rows_before[1]]
    custody = [
        {"instance": "i-dirty", "name": "dirty-1", "source": "/src", "proof_path": str(proof),
         "manifest_path": str(manifest), "patch_path": str(patch), "disposition": "archived",
         "dirty": True, "index_dirty": True},
        {"instance": "i-clean", "name": "clean-1", "source": "/src", "proof_path": str(proof),
         "manifest_path": str(manifest), "disposition": "reaped-clean",
         "dirty": False, "index_dirty": False},
    ]
    return {"before": {"rows": rows_before}, "after": {"rows": rows_after}, "custody": custody}


def audit_inventory_tests(plants):
    tmp = owned_tmp("soak-inventory", auto_cleanup=False)
    try:
        bundle = inventory_bundle(Path(tmp.path))
        if not plants:
            report = SOAK.audit_inventory(bundle)
            assert report["ok"] and report["before_total"] == 3 and report["after_total"] == 1
            assert report["removed"] == 2 and report["live_untouched"] is True
            assert report["protected_live_ids"] == ["i-live"]
            print("inventory-audit control ok")
            return
        missing = copy.deepcopy(bundle)
        dirty = next(r for r in missing["custody"] if r["instance"] == "i-dirty")
        dirty["manifest_path"] = ""
        dirty["patch_path"] = ""
        dirty["bundle_path"] = ""
        dirty["abandonment_reason"] = ""
        expect_refusal("MISSING_PRESERVATION_PROOF", SOAK.audit_inventory, missing)
        uncovered = copy.deepcopy(bundle)
        uncovered["custody"] = [r for r in uncovered["custody"] if r["instance"] != "i-dirty"]
        expect_refusal("MISSING_RECEIPT_COVERAGE", SOAK.audit_inventory, uncovered)
        live = copy.deepcopy(bundle)
        live["after"]["rows"] = []
        live["custody"].append({"instance": "i-live", "name": "live-1", "source": "/src",
                                "proof_path": str(Path(tmp.path) / "proof.json"),
                                "eligible": True, "disposition": "reaped-clean"})
        expect_refusal("PROTECTED_REMOVAL", SOAK.audit_inventory, live)
        eligible = copy.deepcopy(bundle)
        eligible["custody"].append({"instance": "i-live", "name": "live-1", "source": "/src",
                                    "proof_path": str(Path(tmp.path) / "proof.json"),
                                    "eligible": True})
        expect_refusal("PROTECTED_REMOVAL", SOAK.audit_inventory, eligible)
        print("inventory-audit plants ok")
    finally:
        tmp.cleanup()


def forced_bundle():
    turn = "turn-7"
    owners = [
        {"instance": "inst-a1", "name": "land-a", "seat": "seat-a", "session": "sess-a1"},
        {"instance": "inst-a2", "name": "dirty-a", "seat": "seat-a", "session": "sess-a2"},
        {"instance": "inst-b1", "name": "other-b", "seat": "seat-b", "session": "sess-b1"},
    ]
    terminal = [
        {"schema_version": 1, "kind": "settle", "instance": "inst-a1", "name": "land-a",
         "result": "landed", "removed": True, "archived": False, "archive_dir": None,
         "code": "SETTLED", "turn": turn, "session_exit": True,
         "owner": {"seat": "seat-a", "session": "sess-a1", "turn": turn},
         "wip": {"ref": "refs/heads/wip/land-a", "oid": OID},
         "branch_deleted": True, "custody": {"clean": True, "head": OID, "base": OID2}},
        {"schema_version": 1, "kind": "settle", "instance": "inst-a2", "name": "dirty-a",
         "result": "abandoned", "removed": True, "archived": True, "archive_dir": "/archive/a2",
         "code": "SETTLED", "turn": turn, "session_exit": True,
         "owner": {"seat": "seat-a", "session": "sess-a2", "turn": turn},
         "wip": {"ref": "refs/heads/wip/dirty-a", "oid": OID2},
         "branch_deleted": False, "custody": {"clean": False, "head": OID2, "base": OID}},
    ]
    return {
        "expected_turn": turn, "owners": owners, "terminal": terminal,
        "checkouts": {
            "before": [{"instance": "inst-a1", "name": "land-a", "source": "/src"},
                       {"instance": "inst-a2", "name": "dirty-a", "source": "/src"},
                       {"instance": "inst-b1", "name": "other-b", "source": "/src"}],
            "after": [{"instance": "inst-b1", "name": "other-b", "source": "/src"}],
        },
        "wip": {
            "before": {"land-a": {"ref": "refs/heads/wip/land-a", "oid": OID},
                       "dirty-a": {"ref": "refs/heads/wip/dirty-a", "oid": OID2}},
            "after": {"dirty-a": {"ref": "refs/heads/wip/dirty-a", "oid": OID2}},
        },
        "seats": {
            "before": {"seat-a": ["inst-a1", "inst-a2"], "seat-b": ["inst-b1"]},
            "after": {"seat-a": [], "seat-b": ["inst-b1"]},
        },
        "land": {"by_instance": {"inst-a1": {
            "turn": turn, "pushed_sha": OID2, "main_after": OID2, "main_before": OID,
            "published": True, "ancestry": [{"oid": OID, "ancestor": True}]}}},
    }


def audit_forced_tests(plants):
    bundle = forced_bundle()
    if not plants:
        report = SOAK.audit_forced_cleanup(bundle)
        assert report["ok"] and report["joined_instances"] == ["inst-a1", "inst-a2"]
        assert report["same_turn_lands"] == 1 and report["second_seat_unchanged"] is True
        assert report["clean_or_preserved"] is True and report["per_seat_cap_ok"] is True
        print("forced-cleanup-audit control ok")
        return
    wrong_inst = copy.deepcopy(bundle)
    wrong_inst["terminal"][0]["instance"] = "inst-other"
    expect_refusal("OWNER_INSTANCE_MISMATCH", SOAK.audit_forced_cleanup, wrong_inst)
    wrong_turn = copy.deepcopy(bundle)
    wrong_turn["terminal"][0]["turn"] = "turn-8"
    expect_refusal("WRONG_TURN", SOAK.audit_forced_cleanup, wrong_turn)
    wrong_wip = copy.deepcopy(bundle)
    wrong_wip["terminal"][0]["wip"]["oid"] = OID2
    expect_refusal("WIP_ANCESTRY_MISSING", SOAK.audit_forced_cleanup, wrong_wip)
    cross = copy.deepcopy(bundle)
    cross["terminal"][0]["owner"]["seat"] = "seat-b"
    expect_refusal("CROSS_SEAT_REMOVAL", SOAK.audit_forced_cleanup, cross)
    divergent = copy.deepcopy(bundle)
    divergent["land"]["by_instance"]["inst-a1"]["ancestry"] = [{"oid": OID, "ancestor": False}]
    divergent["terminal"][0]["branch_deleted"] = True
    expect_refusal("DIVERGENT_REF_RECEIPT", SOAK.audit_forced_cleanup, divergent)
    dirty = copy.deepcopy(bundle)
    dirty["terminal"][1]["archived"] = False
    dirty["terminal"][1]["archive_dir"] = None
    expect_refusal("UNPRESERVED_DIRTY_REMOVAL", SOAK.audit_forced_cleanup, dirty)
    second = copy.deepcopy(bundle)
    second["seats"]["after"]["seat-b"] = []
    expect_refusal("SECOND_SEAT_CHANGED", SOAK.audit_forced_cleanup, second)
    print("forced-cleanup-audit plants ok")


def repro_bundle():
    files = [{"path": "dist/artifact.txt", "sha256": "a" * 64, "bytes": 12}]
    digest = hashlib.sha256(f"dist/artifact.txt\0{'a' * 64}\n".encode()).hexdigest()
    return {
        "release_sha": OID,
        "identical": {"overall": "IDENTICAL", "result": "IDENTICAL", "commit": OID,
                      "hosts": ["studio", "contabo-3"], "files": files,
                      "host_sha256": {"studio": digest, "contabo-3": digest}},
        "mutation": {"overall": "REPRO_MISMATCH", "result": "REPRO_MISMATCH", "class": "REPRO_MISMATCH",
                     "commit": OID, "hosts": ["studio", "contabo-3"],
                     "mismatch": {"file": "dist/artifact.txt", "offset": 10, "host": "contabo-3",
                                  "left": "73", "right": "32"}},
    }


def live_bundle():
    publication = {"overall": "PUSHED", "pushed_sha": OID, "commit": OID, "base": OID2,
                   "plan_only": False,
                   "exact_parent": {"candidate": OID, "base": OID2, "checkout": "exact-parent-1",
                                    "checkout_removed": True}}
    return {
        "land": {
            "publication": publication,
            "receipt": {"version": 1, "event": "PUBLISHED_RECEIPT", "candidate": OID,
                        "pushed_sha": OID, "base": OID2, "mode": "exact-parent",
                        "publication_ref": "refs/heads/main"},
            "tip": {"before": OID2, "after": OID, "parent_of_tip": OID2},
            "checkout": {"name": "exact-parent-1", "instance": "inst-1", "before": True, "after": False},
            "wip": {"ref": "refs/heads/wip/exact-parent-1", "oid": OID, "before": True, "after": False},
            "retirement_elapsed_ms": 1200,
        },
        "t2": {"terminal": [{"kind": "settle", "instance": "inst-1", "result": "landed",
                            "removed": True, "archived": False}]},
        "t4": {"reaper": {"installed_services": 1, "duplicates": [],
                          "last_receipt": {"schema_version": 1, "kind": "checkout-reap-run"}}},
        "t8": {"custody": {"ok": True, "proofs": ["manifest.json"]},
               "allocated_bytes": 10 * 1024 ** 3, "ceiling_bytes": 100 * 1024 ** 3},
        "t10": repro_bundle(),
        "install": {"package_path": "/Users/josh/.local/opt/omp-kit/releases/0.2.242/bin/omp-kit",
                    "source_path": "/Users/josh/Developer/omp-kit-companion",
                    "binary_sha256": "b" * 64, "manifest_sha256": "b" * 64},
        "live": {"inventory_total": 2, "baseline_total": 1925, "permission_blockers": 0, "live_untouched": True},
    }


def audit_live_tests(plants):
    bundle = live_bundle()
    if not plants:
        report = SOAK.audit_live_contract(bundle)
        assert report["ok"] and report["pushed_sha"] == OID and report["parent"] == OID2
        assert report["retirement_elapsed_ms"] == 1200 and report["reaper"] == 1
        assert report["t10"] == "RELEASE_REPRO_AUDIT_OK"
        print("live-audit-contract control ok")
        return
    plan = copy.deepcopy(bundle)
    plan["land"]["publication"]["overall"] = "PLAN"
    plan["land"]["publication"]["plan_only"] = True
    expect_refusal("PLAN_ONLY_LAND", SOAK.audit_live_contract, plan)
    parent = copy.deepcopy(bundle)
    parent["land"]["tip"]["before"] = OID
    expect_refusal("PARENT_MISMATCH", SOAK.audit_live_contract, parent)
    source = copy.deepcopy(bundle)
    source["install"]["package_path"] = "/Users/josh/Developer/omp-kit-companion/bin/omp-kit"
    expect_refusal("INSTALL_SOURCE_PATH", SOAK.audit_live_contract, source)
    excess = copy.deepcopy(bundle)
    excess["t8"]["allocated_bytes"] = 100 * 1024 ** 3 + 1
    expect_refusal("RETAINED_BYTES_CEILING", SOAK.audit_live_contract, excess)
    slow = copy.deepcopy(bundle)
    slow["land"]["retirement_elapsed_ms"] = 2501
    expect_refusal("RETIREMENT_TOO_SLOW", SOAK.audit_live_contract, slow)
    duplicate = copy.deepcopy(bundle)
    duplicate["t4"]["reaper"]["duplicates"] = ["com.omp-kit.ovnfs-reaper"]
    expect_refusal("REAPER_COUNT", SOAK.audit_live_contract, duplicate)
    unretired = copy.deepcopy(bundle)
    unretired["land"]["wip"]["after"] = True
    expect_refusal("WIP_NOT_RETIRED", SOAK.audit_live_contract, unretired)
    accepted = copy.deepcopy(bundle)
    accepted["t10"]["mutation"]["result"] = "IDENTICAL"
    accepted["t10"]["mutation"]["overall"] = "IDENTICAL"
    expect_refusal("HOST_METADATA_MUTATION_ACCEPTED", SOAK.audit_live_contract, accepted)
    wrong_sha = copy.deepcopy(bundle)
    wrong_sha["t10"]["release_sha"] = OID2
    expect_refusal("RELEASE_SHA_MISMATCH", SOAK.audit_live_contract, wrong_sha)
    terminal = copy.deepcopy(bundle)
    terminal["t2"]["terminal"][0]["removed"] = False
    expect_refusal("T2_TERMINAL_MISMATCH", SOAK.audit_live_contract, terminal)
    changed = copy.deepcopy(bundle)
    changed["live"]["live_untouched"] = False
    expect_refusal("LIVE_CHANGED", SOAK.audit_live_contract, changed)
    bad_kind = copy.deepcopy(bundle)
    bad_kind["t4"]["reaper"]["last_receipt"]["kind"] = "observe"
    expect_refusal("REAPER_RECEIPT_INVALID", SOAK.audit_live_contract, bad_kind)
    print("live-audit-contract plants ok")

def production_tests():
    control, _ = minimal_pair()
    SOAK.qualify_installed(control, 1)
    bad_oids = copy.deepcopy(control)
    bad_oids["per_repo"]["companion"]["sentinel_oids"].pop()
    expect_refusal("SENTINEL_OIDS_MISSING", SOAK.qualify_installed, bad_oids, 1)
    multi = copy.deepcopy(control)
    multi["rounds"] = 2
    SOAK.qualify_installed(multi, 1)
    bad_rounds = copy.deepcopy(control)
    bad_rounds["rounds"] = 0
    expect_refusal("RECEIPT_INVALID", SOAK.qualify_installed, bad_rounds, 1)

    class Res:
        def __init__(self, rc=0, stdout=b""):
            self.rc, self.stdout, self.stderr = rc, stdout, b""
            self.timed_out = self.killed = self.truncated = False
    class FakeLab:
        def __init__(self, root, _binary):
            self.root, self.mount, self.state = Path(root), Path(root) / "m", Path(root) / "s"
            self.env = {"HOME": str(Path(root) / "h")}; self.native = ["ovnfs"]; self.rows = {}
            for path in (self.mount, self.state, Path(self.env["HOME"])):
                path.mkdir(mode=0o700, parents=True, exist_ok=True)
        def command(self, *_a, **_k): return Res()
        def status(self): return {"ok": True}
        def ovnfs(self, verb, *args):
            if verb == "new":
                name = args[2]; (self.mount / name).mkdir(mode=0o700)
                self.rows[name] = {"name": name, "id": "inst-1"}
                return {"checkout": {"id": "inst-1"}}
            return {}

        def git(self, _cwd, *args): return OID + "\n" if args and args[0] == "rev-parse" else ""
        def inventory(self, _namespace): return dict(self.rows)
        def remove(self, row): self.rows.pop(row["name"], None)
    refs = {}
    def fake_git(_repo, *args):
        if args[:2] == ("checkout", "-B"): return ""
        if args[:2] == ("update-ref", "-d"): refs.pop(args[2], None); return ""
        if args[:1] == ("update-ref",): refs[args[1]] = args[2]; return ""
        if args[:2] == ("rev-parse", "--verify"): return refs[args[2]]
        if args[:2] == ("rev-parse", "refs/heads/main"): return OID
        if args[:1] == ("rev-parse",) and args[1].endswith("^"): return OID2
        return OID
    probe = SOAK.current_main_probe(Path("fake-repo"), OID, lab_cls=FakeLab, git_value=fake_git,
                                    runner=lambda *a, **k: Res(rc=1))
    assert probe["wip"]["before"] is True and probe["wip"]["after"] is False, probe
    assert probe["checkout"]["after"] is False and probe["terminal"]["removed"] is True, probe
    assert probe["terminal"]["instance"] == "inst-1", probe

    tmp = owned_tmp("soak-prod", auto_cleanup=False)
    try:
        repo = Path(tmp.path) / "repo"; repo.mkdir(); (repo / "a.txt").write_text("x\n", encoding="utf-8")
        for argv in (["git", "init", "-q", "-b", "main"], ["git", "add", "a.txt"],
                     ["git", "-c", "user.name=T", "-c", "user.email=t@example.invalid",
                      "-c", "commit.gpgsign=false", "commit", "--no-verify", "-qm", "root"], ["git", "tag", "v9.9.9"]):
            completed = run(["git", "-C", str(repo), *argv[1:]], deadline_s=20, max_output_bytes=256 * 1024)
            assert completed.rc == 0, completed.stderr
        sha = run(["git", "-C", str(repo), "rev-parse", "v9.9.9^{commit}"], deadline_s=20,
                  max_output_bytes=64 * 1024).stdout.decode().strip()
        def fake_report(_repo, commit, artifact, _target):
            files = [{"path": "dist/artifact.txt", "sha256": "a" * 64, "bytes": 12}]
            digest = hashlib.sha256(f"dist/artifact.txt\0{'a' * 64}\n".encode()).hexdigest()
            if "mkdir -p dist" in artifact and "uname" not in artifact:
                return {"overall": "IDENTICAL", "result": "IDENTICAL", "commit": commit,
                        "hosts": ["studio", "contabo-3"], "files": files,
                        "host_sha256": {"studio": digest, "contabo-3": digest}}
            return {"overall": "REPRO_MISMATCH", "result": "REPRO_MISMATCH", "class": "REPRO_MISMATCH",
                    "commit": commit, "hosts": ["studio", "contabo-3"], "file_count": 1, "host_sha256": {},
                    "mismatch": {"file": "dist/artifact.txt", "offset": 10, "host": "contabo-3",
                                 "left": "73", "right": "32"}}
        def fail_runner(*_a, **_k): raise SOAK.SoakError("omp-kit repro unavailable")
        live = SOAK.release_repro_live(repo, installed_fn=lambda: {"version": "9.9.9"},
                                       remote_target_fn=lambda: "root@example.invalid",
                                       report_fn=fake_report, runner=fail_runner, run_fn=fail_runner)
        assert live["release_sha"] == sha and live["method"] == "direct-ssh-fallback", live
        assert live["identical"]["result"] == "IDENTICAL" and live["mutation"]["result"] == "REPRO_MISMATCH"
        assert SOAK.audit_release_repro_command(repo, live_fn=lambda _repo: live) == 0
        repro = repro_bundle()
        home = Path(tmp.path) / "home"; (home / "Library" / "LaunchAgents").mkdir(parents=True)
        (home / "Library" / "LaunchAgents" / "ai.zeststream.ovnfs-reaper.plist").write_text("ovnfs-reaper")
        state_dir = home / ".local" / "state" / "omp-kit"; state_dir.mkdir(parents=True)
        (state_dir / "ovnfs-reap.json").write_text(json.dumps({"receipt": {"schema_version": 1,
                                                                          "kind": "checkout-reap-run"}}))
        archive = state_dir / "checkout-archive" / "a" / "b"; archive.mkdir(parents=True)
        (archive / "manifest.json").write_text("{}")
        journal = repo / ".git" / "omp-kit" / "land-tip-events.jsonl"; journal.parent.mkdir(parents=True)
        journal.write_text(json.dumps({"event": "PUBLISHED_RECEIPT", "pushed_sha": OID, "candidate": OID,
                                       "base": OID2, "mode": "exact-parent",
                                       "publication_ref": "refs/heads/main"}) + "\n")
        rows = [{"name": "one", "id": "i1", "path": "/x"}, {"name": "two", "id": "i2", "path": "/y"}]
        def fake_runner(_argv, **_k): return json.dumps({"checkouts": rows}).encode()
        def fake_run(*_a, **_k): return Res(stdout=json.dumps({"data": {"census": {
            "bytes": {"measured": 1024}}}}).encode())
        def fake_bundle_git(_repo, *args):
            if args == ("rev-parse", "refs/remotes/origin/main"): return OID
            if args == ("rev-parse", OID + "^"): return OID2
            if args == ("rev-parse", "--absolute-git-dir"): return str(repo / ".git")
            return OID
        live_probe = {"checkout": {"name": "p", "instance": "inst-1", "before": True, "after": False},
                      "tip": {"before": OID, "after": OID, "parent_of_tip": OID2}, "candidate": OID,
                      "elapsed_retirement_ms": 100, "wip": {"before": True, "after": False},
                      "terminal": {"kind": "settle", "instance": "inst-1", "removed": True}}
        bundle = SOAK.live_cleanup_bundle(repo, probe_fn=lambda _r, _t: live_probe, runner=fake_runner,
                                          run_fn=fake_run, installed_fn=lambda: live_bundle()["install"],
                                          repro_fn=lambda _r: repro, home=home, git_value=fake_bundle_git)
        assert bundle["live"]["live_untouched"] is True and bundle["t2"]["terminal"][0]["removed"] is True
        assert bundle["t8"]["custody"]["count"] == 1, bundle["t8"]
        assert SOAK.audit_live_cleanup_command(repo, bundle_fn=lambda _repo: bundle) == 0
        bad = copy.deepcopy(bundle)
        bad["t4"]["reaper"]["last_receipt"]["kind"] = "observe"
        expect_refusal("REAPER_RECEIPT_INVALID", SOAK.audit_live_contract, bad)
    finally:
        tmp.cleanup()
    print("production auditor tests ok")


def default_selftest():
    assert SOAK.SCENARIOS == ("land", "abandon", "crash", "long-active", "handoff")
    assert SOAK.LEASE_MIN_S == 60 and SOAK.FAST_RETIRE_MS == 2500
    assert SOAK.CEILING_BYTES == 100 * 1024 ** 3
    control, plant = minimal_pair()
    assert SOAK.qualify_receipts(control, plant)["ok"] is True
    production_tests()
    for bad in ("0", "-1", "241", "nan"):
        completed = run([sys.executable, "-B", str(ROOT / "scripts" / "ovnfs-leak-soak.py"),
                         "--minutes", bad, "--repos", "companion"],
                        cwd=ROOT, deadline_s=15, max_output_bytes=256 * 1024)
        assert completed.rc == 2, f"--minutes {bad} rc {completed.rc}"
    for text in ("", "Bad", "a,a", "a,b!"):
        try:
            SOAK.repo_list(text)
        except SOAK.SoakError:
            pass
        else:
            raise AssertionError(f"repo_list accepted {text!r}")
    assert SOAK.repo_list("companion,cfs,slg") == ["companion", "cfs", "slg"]
    broken = copy.deepcopy(control)
    broken["schema_version"] = 2
    expect_refusal("RECEIPT_INVALID", SOAK.qualify_receipts, broken, plant)
    malformed = copy.deepcopy(control)
    del malformed["per_repo"]
    expect_refusal("RECEIPT_INVALID", SOAK.qualify_receipts, malformed, plant)
    print("soak1 parser and receipt contract selftest ok")


def main():
    args = sys.argv[1:]
    if not args:
        default_selftest()
    elif args == ["--inventory-audit"]:
        audit_inventory_tests(False)
    elif args == ["--inventory-audit", "--plants"]:
        audit_inventory_tests(True)
    elif args == ["--forced-cleanup-audit"]:
        audit_forced_tests(False)
    elif args == ["--forced-cleanup-audit", "--plants"]:
        audit_forced_tests(True)
    elif args == ["--qualifying-proof", "--plants"]:
        qualifier_tests()
    elif args == ["--live-audit-contract"]:
        audit_live_tests(False)
    elif args == ["--live-audit-contract", "--plants"]:
        audit_live_tests(True)
    else:
        raise SystemExit(f"unknown arguments: {args}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

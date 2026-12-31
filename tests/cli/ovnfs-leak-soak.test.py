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


def refuse(condition, code, message):
    if not condition:
        raise SOAK.AuditRefusal(code, message)


def qualify_receipts(control, plant, *, ovnfs_present=True, skip=False):
    refuse(ovnfs_present, "OVNFS_MISSING", "ovnfs is required for SOAK1 qualification")
    refuse(not skip, "SKIP_REJECTED", "SKIP is not admitted in qualifying mode")
    refuse(isinstance(control, dict) and control, "RECEIPT_MISSING", "control receipt missing")
    refuse(isinstance(plant, dict) and plant, "RECEIPT_MISSING", "plant receipt missing")
    for label, receipt in (("control", control), ("plant", plant)):
        refuse(receipt.get("schema_version") == SOAK.SCHEMA_VERSION and receipt.get("kind") == SOAK.KIND,
               "RECEIPT_INVALID", f"{label} receipt schema/kind invalid")
        refuse(receipt.get("isolation") == "private-mount", "RECEIPT_INVALID", f"{label} not private-mount")
        refuse("SKIP" not in json.dumps(receipt), "SKIP_REJECTED", f"{label} contains SKIP")
        refuse(receipt.get("peak_parallel_workers", 0) >= 5 and receipt.get("workers_per_repo") == 5,
               "OVERLAP_MISSING", f"{label} lacks five-worker overlap")
        refuse(set(receipt.get("scenarios") or {}) == set(SOAK.SCENARIOS)
               and all(isinstance(v, int) and v > 0 for v in receipt["scenarios"].values()),
               "RECEIPT_INVALID", f"{label} scenarios incomplete")
        lease = receipt.get("lease") or {}
        checks = lease.get("checks") or []
        refuse(lease.get("production_override") is False and lease.get("lease_duration_s") == SOAK.LEASE_MIN_S
               and len(checks) == 2 and checks[0].get("state") == "live"
               and checks[0].get("fresh") is True and checks[1].get("state") == "expired"
               and checks[1].get("fresh") is False,
               "LEASE_EXPIRY_MISSING", f"{label} lease expiry receipt invalid")
        per_repo = receipt.get("per_repo") or {}
        refuse(per_repo, "RECEIPT_INVALID", f"{label} has no per-repo proof")
        for repo, data in per_repo.items():
            overlap = data.get("overlap") or {}
            refuse(overlap.get("workers") == 5 and overlap.get("distinct_sessions") == 5
                   and overlap.get("arrived") == 5 and overlap.get("departed") == 5
                   and overlap.get("overlap") is True,
                   "OVERLAP_MISSING", f"{label} {repo} lacks five distinct overlapping sessions")
            oids = data.get("sentinel_oids") or []
            refuse(len(oids) == 5 and len(set(oids)) == 5 and all(SOAK.OID_RE.match(o) for o in oids),
                   "SENTINEL_OIDS_MISSING", f"{label} {repo} lacks five sentinel OIDs")
            refuse(data.get("unarchived_unique_bytes") == 0, "UNARCHIVED_BYTES",
                   f"{label} {repo} has unarchived unique bytes")
        refuse(receipt.get("reachable_sentinel_oids") == 5 * len(per_repo),
               "SENTINEL_OIDS_MISSING", f"{label} sentinel reachability count")
        refuse(receipt.get("unarchived_unique_bytes") == 0, "UNARCHIVED_BYTES",
               f"{label} unarchived unique bytes")
        refuse(receipt.get("remaining_after_teardown") == 0 and receipt.get("lost_commits") == 0,
               "TEARDOWN_FAILED", f"{label} teardown/lost commits")
        census = receipt.get("census") or {}
        refuse(census.get("baseline") == {"total": 1, "live": 1, "keep": 0, "orphaned_unlanded": 0},
               "BASELINE_INVALID", f"{label} frozen baseline invalid")
    refuse(control.get("verdict") == "PASS" and control.get("primary") == "PASS"
           and control["census"].get("orphaned_unlanded") == 0
           and control["census"].get("growth") == 0
           and control["census"].get("within_cohort_ceiling") is True,
           "CONTROL_FAILED", "control did not reach frozen zero-orphan baseline/cohort ceiling")
    pc, pp = control["census"], plant["census"]
    refuse(plant.get("verdict") == "ORPHANED_UNLANDED" and plant.get("primary") == "ORPHANED_UNLANDED"
           and isinstance(plant.get("orphaned_instance"), str) and plant["orphaned_instance"],
           "PRIMARY_VERDICT_MISSING", "plant primary must be ORPHANED_UNLANDED naming instance")
    refuse(pp.get("orphaned_unlanded") == pc.get("orphaned_unlanded", 0) + 1,
           "CORRELATED_DELTA", "orphaned_unlanded delta != +1")
    refuse(pp.get("total") == pc.get("total", 0) + 1, "CORRELATED_DELTA", "total delta != +1")
    refuse(pp.get("growth") == pc.get("growth", 0) + 1, "CORRELATED_DELTA", "growth delta != +1")
    refuse(pp.get("live") == pc.get("live") and pp.get("keep") == pc.get("keep"),
           "PROTECTED_CHANGED", "live/keep changed between control and plant")
    refuse(pp.get("within_cohort_ceiling") is False, "COHORT_CEILING",
           "plant cohort ceiling check did not fail")
    return {"ok": True, "code": "SOAK1_QUALIFIED", "control_verdict": control["verdict"],
            "plant_verdict": plant["verdict"], "orphaned_instance": plant["orphaned_instance"],
            "deltas": {"orphaned_unlanded": 1, "total": 1, "growth": 1},
            "reachable_sentinel_oids": control["reachable_sentinel_oids"]}


def audit_inventory(bundle):
    before, after, custody = bundle.get("before") or {}, bundle.get("after") or {}, bundle.get("custody") or []
    brows, arows = before.get("rows"), after.get("rows")
    refuse(isinstance(brows, list) and isinstance(arows, list), "INVENTORY_MALFORMED", "rows missing")
    required = ("id", "name", "source", "age_hours", "dirty", "index_dirty", "owner_live", "state", "proof_path")
    for rows in (brows, arows):
        for row in rows:
            for key in required:
                refuse(key in row, "INVENTORY_MALFORMED", f"row missing {key}")
    before_by_id = {row["id"]: row for row in brows}
    after_by_id = {row["id"]: row for row in arows}
    refuse(len(before_by_id) == len(brows) and len(after_by_id) == len(arows),
           "INVENTORY_DUPLICATE_ID", "duplicate instance id")
    protected = {i for i, r in before_by_id.items()
                 if r["state"] in ("live", "keep", "quarantine", "unknown") or r["owner_live"]}
    for i in protected:
        refuse(i in after_by_id, "PROTECTED_REMOVAL", f"live/protected id {i} removed")
        refuse(before_by_id[i]["name"] in {r["name"] for r in arows}, "PROTECTED_REMOVAL",
               f"live/protected name {before_by_id[i]['name']} removed")
    removed = sorted(set(before_by_id) - set(after_by_id))
    added = set(after_by_id) - set(before_by_id)
    refuse(not added, "INVENTORY_COUNTS", f"unexpected added ids: {sorted(added)}")
    receipts = {}
    for receipt in custody:
        inst = receipt.get("instance")
        refuse(isinstance(inst, str) and inst, "CUSTODY_RECEIPT_INVALID", "receipt missing instance")
        row_b = before_by_id.get(inst)
        if receipt.get("eligible") is True and row_b is not None and (
                row_b.get("state") in ("live", "keep", "quarantine", "unknown") or row_b.get("owner_live")):
            refuse(False, "PROTECTED_REMOVAL", f"receipt treats live id {inst} as eligible")
        receipts[inst] = receipt
    for inst in removed:
        row = before_by_id[inst]
        refuse(inst in receipts, "MISSING_RECEIPT_COVERAGE", f"removed {inst} has no custody receipt")
        receipt = receipts[inst]
        refuse(receipt.get("name") == row["name"] and receipt.get("source") == row["source"],
               "CUSTODY_RECEIPT_INVALID", f"receipt join mismatch for {inst}")
        proof = receipt.get("proof_path")
        manifest = receipt.get("manifest_path")
        refuse(isinstance(proof, str) and proof and Path(proof).is_file(),
               "MISSING_RECEIPT_COVERAGE", f"proof path missing for {inst}")
        dirty = bool(row["dirty"] or row["index_dirty"] or receipt.get("dirty") or receipt.get("index_dirty"))
        if dirty:
            refuse(isinstance(manifest, str) and manifest and Path(manifest).is_file(),
                   "MISSING_PRESERVATION_PROOF", f"dirty {inst} lacks manifest")
            patch, bundle_path = receipt.get("patch_path"), receipt.get("bundle_path")
            abandon = receipt.get("abandonment_reason")
            artifact = ((isinstance(patch, str) and patch and Path(patch).is_file()) or
                        (isinstance(bundle_path, str) and bundle_path and Path(bundle_path).is_file()))
            refuse(artifact or (isinstance(abandon, str) and abandon.strip() != ""),
                   "MISSING_PRESERVATION_PROOF",
                   f"dirty {inst} lacks patch/bundle or explicit abandonment reason")
            if not artifact:
                refuse(receipt.get("disposition") == "abandoned", "MISSING_PRESERVATION_PROOF",
                       f"dirty {inst} abandonment not explicit")
    return {"ok": True, "code": "INVENTORY_AUDIT_OK", "before_total": len(brows), "after_total": len(arows),
            "removed": len(removed), "receipt_coverage": len(removed),
            "protected_live_ids": sorted(protected), "live_untouched": True}


def audit_forced_cleanup(bundle):
    expected_turn = bundle.get("expected_turn")
    owners = {stamp.get("instance"): stamp for stamp in (bundle.get("owners") or [])}
    terminal = bundle.get("terminal") or []
    checkouts_before = {r["instance"]: r for r in (bundle.get("checkouts", {}).get("before") or [])}
    checkouts_after = {r["instance"]: r for r in (bundle.get("checkouts", {}).get("after") or [])}
    wip_before = bundle.get("wip", {}).get("before") or {}
    wip_after = bundle.get("wip", {}).get("after") or {}
    seats_before = bundle.get("seats", {}).get("before") or {}
    seats_after = bundle.get("seats", {}).get("after") or {}
    landed = bundle.get("land", {}).get("by_instance") or {}
    refuse(terminal, "FORCED_CLEANUP_MALFORMED", "no terminal receipts")
    checked, changed_seats, closed_by_seat = [], set(), {}
    for receipt in terminal:
        inst, name, owner = receipt.get("instance"), receipt.get("name"), receipt.get("owner") or {}
        stamp = owners.get(inst)
        refuse(stamp is not None and stamp.get("name") == name,
               "OWNER_INSTANCE_MISMATCH", f"terminal {inst} does not join exact owner stamp")
        refuse(owner.get("seat") == stamp.get("seat") and owner.get("session") == stamp.get("session"),
               "CROSS_SEAT_REMOVAL", f"terminal {inst} owner/session does not match stamp")
        turn = owner.get("turn", receipt.get("turn"))
        refuse(turn == expected_turn and receipt.get("turn") == expected_turn,
               "WRONG_TURN", f"terminal {inst} turn {turn!r} != {expected_turn!r}")
        refuse(receipt.get("session_exit") is True, "SESSION_EXIT_MISSING", f"{inst} lacks session exit")
        row = checkouts_before.get(inst)
        refuse(row is not None and row.get("name") == name, "INSTANCE_MISMATCH",
               f"terminal {inst} does not match before checkout")
        wb = wip_before.get(name)
        refuse(isinstance(wb, dict) and receipt.get("wip", {}).get("ref") == wb.get("ref")
               and receipt.get("wip", {}).get("oid") == wb.get("oid"),
               "WIP_ANCESTRY_MISSING", f"terminal {inst} does not match original WIP ref/oid")
        result, removed, custody = receipt.get("result"), receipt.get("removed"), receipt.get("custody") or {}
        clean = custody.get("clean") is True
        if result == "landed":
            land = landed.get(inst)
            refuse(isinstance(land, dict) and land.get("published") is True,
                   "PLAN_ONLY_LAND", f"land for {inst} was not published")
            refuse(land.get("turn") == expected_turn, "WRONG_TURN", f"land for {inst} wrong turn")
            refuse(land.get("pushed_sha") == land.get("main_after"),
                   "MAIN_ANCESTRY_MISMATCH", f"land {inst} published tip mismatch")
            ancestry = {a.get("oid"): a.get("ancestor") for a in (land.get("ancestry") or [])}
            ancestor = ancestry.get(wb["oid"]) is True
            deleted = receipt.get("branch_deleted") is True or wip_after.get(name) in (None, {})
            if not ancestor:
                refuse(not deleted and wip_after.get(name) == wb,
                       "DIVERGENT_REF_RECEIPT", f"divergent WIP ref for {inst} was changed/deleted")
            else:
                refuse(wip_after.get(name) in (None, {}), "WIP_NOT_RETIRED",
                       f"WIP ref for {inst} still present after ancestry")
            refuse(removed is True and inst not in checkouts_after, "INSTANCE_MISMATCH",
                   f"landed instance {inst} was not removed")
            refuse(clean, "UNPRESERVED_DIRTY_REMOVAL", f"landed {inst} not clean at removal")
        elif result == "abandoned":
            if not clean:
                refuse(receipt.get("archived") is True and isinstance(receipt.get("archive_dir"), str)
                       and bool(receipt.get("archive_dir")), "UNPRESERVED_DIRTY_REMOVAL",
                       f"dirty {inst} removed without archive")
            if removed is True:
                refuse(clean or receipt.get("archived") is True, "UNPRESERVED_DIRTY_REMOVAL",
                       f"{inst} removed without clean/preserved custody")
                refuse(inst not in checkouts_after, "INSTANCE_MISMATCH", f"{inst} still present")
        else:
            refuse(result == "handoff" and inst in checkouts_after, "INSTANCE_MISMATCH",
                   f"handoff {inst} must remain in custody")
        changed_seats.add(owner["seat"])
        closed_by_seat.setdefault(owner["seat"], []).append(inst)
        checked.append(inst)
    refuse(seats_before, "FORCED_CLEANUP_MALFORMED", "seats missing")
    for seat, before_ids in seats_before.items():
        if seat in changed_seats:
            expected = [i for i in before_ids if i not in closed_by_seat.get(seat, [])]
            refuse(seats_after.get(seat, []) == expected, "SEAT_CAP_CHANGED",
                   f"seat {seat} active set did not drop exactly closed instances")
        else:
            refuse(seats_after.get(seat, []) == before_ids, "SECOND_SEAT_CHANGED",
                   f"second seat {seat} changed")
    return {"ok": True, "code": "FORCED_CLEANUP_AUDIT_OK", "joined_instances": checked,
            "same_turn_lands": sum(1 for r in terminal if r.get("result") == "landed"),
            "wip_verified": len(checked), "second_seat_unchanged": True,
            "clean_or_preserved": True, "per_seat_cap_ok": True}


def audit_release_repro(bundle):
    release_sha = bundle.get("release_sha")
    identical, mutation = bundle.get("identical") or {}, bundle.get("mutation") or {}
    refuse(isinstance(release_sha, str) and SOAK.OID_RE.match(release_sha), "RELEASE_SHA_INVALID", "bad release sha")
    for report, label in ((identical, "identical"), (mutation, "mutation")):
        refuse(report.get("commit") == release_sha, "RELEASE_SHA_MISMATCH",
               f"{label} receipt commit != {release_sha}")
        refuse(len(set(report.get("hosts") or [])) >= 2, "REPRO_RECEIPT_INVALID", f"{label} needs two hosts")
    refuse(identical.get("result") == "IDENTICAL" or identical.get("overall") == "IDENTICAL",
           "REPRO_RECEIPT_INVALID", "identical receipt not IDENTICAL")
    files = identical.get("files") or []
    refuse(files and all(isinstance(f.get("path"), str) and isinstance(f.get("sha256"), str) for f in files),
           "REPRO_RECEIPT_INVALID", "identical files missing")
    digest = hashlib.sha256()
    for f in sorted(files, key=lambda x: x["path"]):
        digest.update(f"{f['path']}\0{f['sha256']}\n".encode())
    expected = digest.hexdigest()
    host_sha = identical.get("host_sha256") or {}
    refuse(set(host_sha) == set(identical.get("hosts") or []) and
           all(value == expected for value in host_sha.values()),
           "REPRO_RECEIPT_INVALID", "host digests do not match exact files")
    mismatch = mutation.get("mismatch")
    refused = mutation.get("result") == "REPRO_MISMATCH" or mutation.get("overall") == "REPRO_MISMATCH"
    refuse(refused and isinstance(mismatch, dict), "HOST_METADATA_MUTATION_ACCEPTED",
           "host metadata mutation was not refused")
    refuse(mismatch.get("left") != mismatch.get("right") and isinstance(mismatch.get("file"), str),
           "HOST_METADATA_MUTATION_ACCEPTED", "mismatch receipt does not name differing bytes")
    return {"ok": True, "code": "RELEASE_REPRO_AUDIT_OK", "release_sha": release_sha,
            "hosts": identical.get("hosts"), "files": len(files), "digest": expected}


def audit_live_contract(bundle):
    land = bundle.get("land") or {}
    publication, receipt, tip = land.get("publication") or {}, land.get("receipt") or {}, land.get("tip") or {}
    checkout, wip = land.get("checkout") or {}, land.get("wip") or {}
    refuse(publication.get("overall") == "PUSHED" and publication.get("plan_only") is not True
           and isinstance(publication.get("pushed_sha"), str) and SOAK.OID_RE.match(publication["pushed_sha"])
           and receipt.get("event") == "PUBLISHED_RECEIPT",
           "PLAN_ONLY_LAND", "publication is missing or plan-only")
    refuse(publication.get("commit") == publication.get("pushed_sha") == receipt.get("pushed_sha") == tip.get("after"),
           "TIP_MISMATCH", "publication tip/receipt/pushed SHA disagree")
    refuse(receipt.get("base") == publication.get("base") == tip.get("before") == tip.get("parent_of_tip")
           and receipt.get("candidate") == publication.get("pushed_sha")
           and receipt.get("mode") == "exact-parent",
           "PARENT_MISMATCH", "publication receipt is not the exact parent of the tip")
    refuse(checkout.get("before") is True and checkout.get("after") is False
           and (publication.get("exact_parent") or {}).get("checkout_removed") is True,
           "INSTANCE_NOT_REMOVED", "landed checkout instance was not removed")
    refuse(wip.get("before") is True and wip.get("after") is False,
           "WIP_NOT_RETIRED", "original WIP ref was not retired")
    elapsed = land.get("retirement_elapsed_ms")
    refuse(isinstance(elapsed, (int, float)) and 0 <= elapsed <= SOAK.FAST_RETIRE_MS,
           "RETIREMENT_TOO_SLOW", f"checkout retirement readback {elapsed!r}ms exceeds {SOAK.FAST_RETIRE_MS}ms")
    install = bundle.get("install") or {}
    package_path, source_path = install.get("package_path") or "", install.get("source_path") or ""
    refuse("/releases/" in package_path and not package_path.startswith(source_path)
           and "/Developer/" not in package_path,
           "INSTALL_SOURCE_PATH", f"install resolves to source path: {package_path}")
    refuse(install.get("binary_sha256") == install.get("manifest_sha256"),
           "INSTALL_MISMATCH", "installed binary does not match release manifest")
    reaper = bundle.get("t4", {}).get("reaper") or {}
    last_receipt = reaper.get("last_receipt") or {}
    refuse(reaper.get("installed_services") == 1 and reaper.get("duplicates") == []
           and last_receipt.get("schema_version") == 1
           and last_receipt.get("kind") == "checkout-reap-run",
           "REAPER_COUNT", "expected exactly one installed reaper and one valid receipt")
    t8 = bundle.get("t8") or {}
    refuse(t8.get("custody", {}).get("ok") is True and t8.get("custody", {}).get("proofs"),
           "CUSTODY_MISSING", "cleanup custody receipts missing")
    allocated, ceiling = t8.get("allocated_bytes"), t8.get("ceiling_bytes")
    refuse(isinstance(allocated, int) and isinstance(ceiling, int) and ceiling > 0
           and allocated <= ceiling <= SOAK.CEILING_BYTES,
           "RETAINED_BYTES_CEILING", f"retained bytes {allocated!r} exceed ceiling {ceiling!r}")
    t10 = audit_release_repro(bundle.get("t10") or {})
    return {"ok": True, "code": "LIVE_AUDIT_OK", "pushed_sha": tip["after"],
            "parent": tip["before"], "retirement_elapsed_ms": elapsed,
            "installed": package_path, "reaper": 1, "allocated_bytes": allocated,
            "ceiling_bytes": ceiling, "t10": t10["code"]}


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
    report = qualify_receipts(control, plant, ovnfs_present=True)
    assert report["code"] == "SOAK1_QUALIFIED", report
    assert report["deltas"] == {"orphaned_unlanded": 1, "total": 1, "growth": 1}
    expect_refusal("OVNFS_MISSING", qualify_receipts, control, plant, ovnfs_present=False)
    expect_refusal("RECEIPT_MISSING", qualify_receipts, control, None)
    expect_refusal("RECEIPT_MISSING", qualify_receipts, None, plant)
    expect_refusal("SKIP_REJECTED", qualify_receipts, control, plant, skip=True)
    skipped = copy.deepcopy(control)
    skipped["skip"] = "SKIP: fake"
    expect_refusal("SKIP_REJECTED", qualify_receipts, skipped, plant)
    no_primary = copy.deepcopy(plant)
    no_primary["primary"] = "PASS"
    no_primary["verdict"] = "PASS"
    expect_refusal("PRIMARY_VERDICT_MISSING", qualify_receipts, control, no_primary)
    delta = copy.deepcopy(plant)
    delta["census"]["orphaned_unlanded"] = 0
    expect_refusal("CORRELATED_DELTA", qualify_receipts, control, delta)
    live = copy.deepcopy(plant)
    live["census"]["live"] = 2
    expect_refusal("PROTECTED_CHANGED", qualify_receipts, control, live)
    overlap = copy.deepcopy(control)
    overlap["per_repo"]["companion"]["overlap"]["overlap"] = False
    expect_refusal("OVERLAP_MISSING", qualify_receipts, overlap, plant)
    lease = copy.deepcopy(control)
    lease["lease"]["checks"][1]["state"] = "live"
    expect_refusal("LEASE_EXPIRY_MISSING", qualify_receipts, lease, plant)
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
            report = audit_inventory(bundle)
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
        expect_refusal("MISSING_PRESERVATION_PROOF", audit_inventory, missing)
        uncovered = copy.deepcopy(bundle)
        uncovered["custody"] = [r for r in uncovered["custody"] if r["instance"] != "i-dirty"]
        expect_refusal("MISSING_RECEIPT_COVERAGE", audit_inventory, uncovered)
        live = copy.deepcopy(bundle)
        live["after"]["rows"] = []
        live["custody"].append({"instance": "i-live", "name": "live-1", "source": "/src",
                                "proof_path": str(Path(tmp.path) / "proof.json"),
                                "eligible": True, "disposition": "reaped-clean"})
        expect_refusal("PROTECTED_REMOVAL", audit_inventory, live)
        eligible = copy.deepcopy(bundle)
        eligible["custody"].append({"instance": "i-live", "name": "live-1", "source": "/src",
                                    "proof_path": str(Path(tmp.path) / "proof.json"),
                                    "eligible": True})
        expect_refusal("PROTECTED_REMOVAL", audit_inventory, eligible)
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
        report = audit_forced_cleanup(bundle)
        assert report["ok"] and report["joined_instances"] == ["inst-a1", "inst-a2"]
        assert report["same_turn_lands"] == 1 and report["second_seat_unchanged"] is True
        assert report["clean_or_preserved"] is True and report["per_seat_cap_ok"] is True
        print("forced-cleanup-audit control ok")
        return
    wrong_inst = copy.deepcopy(bundle)
    wrong_inst["terminal"][0]["instance"] = "inst-other"
    expect_refusal("OWNER_INSTANCE_MISMATCH", audit_forced_cleanup, wrong_inst)
    wrong_turn = copy.deepcopy(bundle)
    wrong_turn["terminal"][0]["turn"] = "turn-8"
    expect_refusal("WRONG_TURN", audit_forced_cleanup, wrong_turn)
    wrong_wip = copy.deepcopy(bundle)
    wrong_wip["terminal"][0]["wip"]["oid"] = OID2
    expect_refusal("WIP_ANCESTRY_MISSING", audit_forced_cleanup, wrong_wip)
    cross = copy.deepcopy(bundle)
    cross["terminal"][0]["owner"]["seat"] = "seat-b"
    expect_refusal("CROSS_SEAT_REMOVAL", audit_forced_cleanup, cross)
    divergent = copy.deepcopy(bundle)
    divergent["land"]["by_instance"]["inst-a1"]["ancestry"] = [{"oid": OID, "ancestor": False}]
    divergent["terminal"][0]["branch_deleted"] = True
    expect_refusal("DIVERGENT_REF_RECEIPT", audit_forced_cleanup, divergent)
    dirty = copy.deepcopy(bundle)
    dirty["terminal"][1]["archived"] = False
    dirty["terminal"][1]["archive_dir"] = None
    expect_refusal("UNPRESERVED_DIRTY_REMOVAL", audit_forced_cleanup, dirty)
    second = copy.deepcopy(bundle)
    second["seats"]["after"]["seat-b"] = []
    expect_refusal("SECOND_SEAT_CHANGED", audit_forced_cleanup, second)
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
        "t2": {"terminal": [{"kind": "settle", "instance": "inst-1", "result": "landed", "removed": True}]},
        "t4": {"reaper": {"installed_services": 1, "duplicates": [],
                          "last_receipt": {"schema_version": 1, "kind": "checkout-reap-run"}}},
        "t8": {"custody": {"ok": True, "proofs": ["manifest.json"]},
               "allocated_bytes": 10 * 1024 ** 3, "ceiling_bytes": 100 * 1024 ** 3},
        "t10": repro_bundle(),
        "install": {"package_path": "/Users/josh/.local/opt/omp-kit/releases/0.2.242/bin/omp-kit",
                    "source_path": "/Users/josh/Developer/omp-kit-companion",
                    "binary_sha256": "b" * 64, "manifest_sha256": "b" * 64},
    }


def audit_live_tests(plants):
    bundle = live_bundle()
    if not plants:
        report = audit_live_contract(bundle)
        assert report["ok"] and report["pushed_sha"] == OID and report["parent"] == OID2
        assert report["retirement_elapsed_ms"] == 1200 and report["reaper"] == 1
        assert report["t10"] == "RELEASE_REPRO_AUDIT_OK"
        print("live-audit-contract control ok")
        return
    plan = copy.deepcopy(bundle)
    plan["land"]["publication"]["overall"] = "PLAN"
    plan["land"]["publication"]["plan_only"] = True
    expect_refusal("PLAN_ONLY_LAND", audit_live_contract, plan)
    parent = copy.deepcopy(bundle)
    parent["land"]["tip"]["before"] = OID
    expect_refusal("PARENT_MISMATCH", audit_live_contract, parent)
    source = copy.deepcopy(bundle)
    source["install"]["package_path"] = "/Users/josh/Developer/omp-kit-companion/bin/omp-kit"
    expect_refusal("INSTALL_SOURCE_PATH", audit_live_contract, source)
    excess = copy.deepcopy(bundle)
    excess["t8"]["allocated_bytes"] = 100 * 1024 ** 3 + 1
    expect_refusal("RETAINED_BYTES_CEILING", audit_live_contract, excess)
    slow = copy.deepcopy(bundle)
    slow["land"]["retirement_elapsed_ms"] = 2501
    expect_refusal("RETIREMENT_TOO_SLOW", audit_live_contract, slow)
    duplicate = copy.deepcopy(bundle)
    duplicate["t4"]["reaper"]["duplicates"] = ["com.omp-kit.ovnfs-reaper"]
    expect_refusal("REAPER_COUNT", audit_live_contract, duplicate)
    unretired = copy.deepcopy(bundle)
    unretired["land"]["wip"]["after"] = True
    expect_refusal("WIP_NOT_RETIRED", audit_live_contract, unretired)
    accepted = copy.deepcopy(bundle)
    accepted["t10"]["mutation"]["result"] = "IDENTICAL"
    accepted["t10"]["mutation"]["overall"] = "IDENTICAL"
    expect_refusal("HOST_METADATA_MUTATION_ACCEPTED", audit_live_contract, accepted)
    wrong_sha = copy.deepcopy(bundle)
    wrong_sha["t10"]["release_sha"] = OID2
    expect_refusal("RELEASE_SHA_MISMATCH", audit_live_contract, wrong_sha)
    print("live-audit-contract plants ok")


def default_selftest():
    assert SOAK.SCENARIOS == ("land", "abandon", "crash", "long-active", "handoff")
    assert SOAK.LEASE_MIN_S == 60 and SOAK.FAST_RETIRE_MS == 2500
    assert SOAK.CEILING_BYTES == 100 * 1024 ** 3
    control, plant = minimal_pair()
    assert qualify_receipts(control, plant)["ok"] is True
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
    expect_refusal("RECEIPT_INVALID", qualify_receipts, broken, plant)
    malformed = copy.deepcopy(control)
    del malformed["per_repo"]
    expect_refusal("RECEIPT_INVALID", qualify_receipts, malformed, plant)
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

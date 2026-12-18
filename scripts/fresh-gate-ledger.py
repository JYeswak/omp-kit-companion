#!/usr/bin/env python3
"""Canonical fresh-gate version-2 observation writer (shared by declared repo gates)."""
import hashlib, json, math, os, sys, time
from datetime import datetime, timezone
from pathlib import Path
rows_path = Path(os.environ["METRICS"]) if os.environ["METRICS"] else None
rows = json.loads(rows_path.read_text()) if rows_path and rows_path.is_file() else []
declared_path = Path(os.environ["DECLARED"]) if os.environ["DECLARED"] else None
declared = declared_path.read_text().splitlines() if declared_path and declared_path.is_file() else []
stages = {}
for runner in ("bun", "sh", "python3"):
    selected = [row for row in rows if row["runner"] == runner]
    def phase_total(field):
        values = [row.get(field) for row in selected]
        if not values:
            return 0
        if any(not isinstance(value, (int, float)) or isinstance(value, bool)
               or not math.isfinite(value) or value < 0 for value in values):
            return None
        return sum(values)
    stages[runner] = {
        "wall_ms": max(row["finished_ms"] for row in selected) - min(row["started_ms"] for row in selected) if selected else 0,
        "wait_ms": phase_total("wait_ms"),
        "setup_ms": phase_total("setup_ms"),
        "run_ms": phase_total("run_ms"),
        "file_count": len(selected),
        "phase_basis": "per-file-sum",
        "cpu_user_ms": sum(row["cpu_user_ms"] for row in selected),
        "cpu_system_ms": sum(row["cpu_system_ms"] for row in selected),
    }
phase_path = Path(os.environ["GATE_PHASES"])
if phase_path.is_file():
    for line in phase_path.read_text().splitlines():
        phase = json.loads(line)
        stages[phase["stage"]] = {key: phase[key] for key in
                                  ("wall_ms", "wait_ms", "setup_ms", "run_ms", "phase_basis", "rc")}
work_dir = Path(os.environ["WORKDIR"])
for phase_path in work_dir.glob("*.admission.json"):
    phase = json.loads(phase_path.read_text())
    stages[phase["stage"]] = {key: phase[key] for key in
                              ("wall_ms", "wait_ms", "setup_ms", "run_ms", "phase_basis", "rc")}
end = time.time_ns() // 1000000
start = int(os.environ["START_MS"])
# EMPTYGREEN1: a run that judged nothing must not be recorded as a verdict it did not reach.
# `changed` was an integer, so the ledger could not tell "nothing to run" from "the selector
# missed"; 112 code-touching rows with selected_files == 0 and rc == 0 were measured on 2026-12-09.
changed_paths = [path for path in os.environ["RUN_CHANGED"].splitlines() if path.strip()]
CODE_ROOTS = ("tests/", "src/", "scripts/", "extensions/", "checkers/", "installer/")
changed_code = [path for path in changed_paths if path.startswith(CODE_ROOTS)]
selected_files = int(os.environ["RUN_FILES"])
complete = bool(declared) and len(rows) == len(declared) and all(row["complete"] for row in rows)
# none: nothing was selected, so the run reached no verdict at all.
# shape: rows exist but the declared set is incomplete - a verdict about form, not behaviour.
# behavioural: every declared file ran to completion, so the verdict is about behaviour.
evidence_level = "none" if selected_files == 0 or not rows else ("behavioural" if complete else "shape")
entry = {"version": 2, "ts": datetime.now(timezone.utc).isoformat(),
         # REUSEMEASURE1 (PLAN D D1): additive producer label, empty for callers that name no origin.
         "origin": os.environ.get("OMP_KIT_LAND_GATE_ORIGIN", ""),
         "commit": os.environ["RUN_COMMIT"], "base": os.environ["RUN_BASE"],
         "changed": len(changed_paths),
         "selected_files": selected_files, "tests_ran": int(os.environ["RUN_TESTS"]),
         "rc": int(os.environ["RUN_RC"]),
         "evidence_level": evidence_level,
         # CI-CONTRACT: a count, never the path list. The refusal's own stdout is asserted not to
         # name a file the push did not offend against (fresh-gate-dispatch CIGATE1 deletion-mixed,
         # red on main for 14 commits), and the paths stay recoverable from commit..base.
         "selection": {"changed_code": len(changed_code), "gap": bool(changed_code) and selected_files == 0},
         "rig": {"runners": sorted({row["runner"] for row in rows}), "judge_scope": "focused" if os.environ["JUDGE_ID"] else "standalone-fixture"},
         "judge": {"sha256": os.environ["JUDGE_ID"] or hashlib.sha256(Path(os.environ["JUDGE"]).read_bytes()).hexdigest(),
                   "scope": "focused" if os.environ["JUDGE_ID"] else "standalone-fixture"},
         "timing": {"wall_ms": end - start if start else None, "started_ms": start or None,
                    "load_start": json.loads(os.environ["LOAD_START"]), "load_end": list(os.getloadavg()),
                    "workers": {"bun": int(os.environ["WORKER_COUNT"]), "scripts": int(any(row["runner"] != "bun" for row in rows))}, "stages": stages},
         "evidence": {"complete": bool(declared) and len(rows) == len(declared) and all(row["complete"] for row in rows),
                      "declared_files": declared, "files": rows}}
# BASERED1 (ompkit-mcbyb): a failing affected test excused because it is already red at the base is named
# in the row, so a reader can tell "nothing failed" from "the failure predates the candidate". Additive:
# the block is absent when the caller names no excused test.
base_red_named = [path for path in os.environ.get("BASE_RED_NAMES", "").splitlines() if path.strip()]
base_red_unknown = [path for path in os.environ.get("BASE_UNKNOWN_NAMES", "").splitlines() if path.strip()]
if base_red_named or base_red_unknown:
    entry["base_red"] = {"named": base_red_named, "unknown": base_red_unknown}
# FULLHANDOFF1: a FULL plan admitted by the exact tree's main-role full-suite PASS ran every suite,
# so its evidence is complete and names the tree that PASS was keyed to.
full_tree_path = Path(os.environ.get("FULL_SUITE_TREE_FILE") or "")
if os.environ.get("FULL_SUITE_TREE_FILE") and full_tree_path.is_file() and entry["rc"] == 0:
    full_tree = full_tree_path.read_text().strip()
    if len(full_tree) == 40 and all(char in "0123456789abcdef" for char in full_tree):
        entry["evidence"] = {"complete": True, "full_suite": {"tree": full_tree, "role": "main"},
                             "declared_files": [], "files": []}
        entry["evidence_level"] = "behavioural"
line = json.dumps(entry, allow_nan=False)
print("FRESH-GATE: measured-verdict " + line)
if entry["selection"]["gap"]:
    # Shadow first: the row and this line make the gap visible without refusing a land, because a
    # selector that legitimately finds nothing for a code path is a selector bug to fix, not a
    # candidate to punish. Enforcement is opt-in until the count is driven to zero.
    print(f"FRESH-GATE: SELECTION GAP: {entry['selection']['changed_code']} code path(s) changed "
          f"but 0 files selected; evidence_level=none; nothing was judged", file=sys.stderr)
    # EMPTYGREEN1: the refusal the bead asks for, behind a flag so it cannot stop the line before the
    # selector's own admission rule can. A refused run writes no row: an unjudged selection is not a
    # verdict, and recording one is how a green that judged nothing came to look like a pass.
    if os.environ.get("OMP_KIT_LEDGER_ENFORCE_SELECTION") == "1":
        print("FRESH-GATE: REFUSED: a code change selected no file; nothing was judged, so no verdict "
              "is recorded. Fix the selector, or justify the empty selection with a docs-only change.",
              file=sys.stderr)
        sys.exit(3)
LEDGER_MAX_BYTES = int(os.environ.get("OMP_KIT_LEDGER_MAX_BYTES") or 32 * 1024 * 1024)
LEDGER_KEEP_ROWS = int(os.environ.get("OMP_KIT_LEDGER_KEEP_ROWS") or 5000)


def cap_ledger(ledger):
    """LEDGERLIST1 (ompkit-ou3ik): keep the whole fresh-gate ledger bounded at its write site.

    Measured 2026-12-17: this file was 144,979 KB in .git/omp-kit and had never been rotated, because
    the state-retention rotation (src/ledger-retain.ts STATE_LEDGERS) walks the state root only and
    never named it. It is written on every push, so it grew with fleet throughput - the "same growth
    halts the fleet again" mechanism. Rows past the newest window move to `<name>.<UTC stamp>.gz`
    beside it, the same convention STATERETAIN1 uses, so mine-history (which matches
    `fresh-gate-runs.jsonl*`) keeps reading both. A failure here never fails the gate: rotation is
    housekeeping, and the verdict has already been printed above.
    """
    import fcntl, gzip
    try:
        if not ledger.is_file() or ledger.stat().st_size <= LEDGER_MAX_BYTES:
            return
        lock_path = ledger.with_name(ledger.name + ".lock")
        with lock_path.open("a+") as lock:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
            try:
                if ledger.stat().st_size <= LEDGER_MAX_BYTES:
                    return
                rows = ledger.read_text().splitlines(keepends=True)
                if len(rows) <= LEDGER_KEEP_ROWS:
                    return
                archived, kept = rows[:-LEDGER_KEEP_ROWS], rows[-LEDGER_KEEP_ROWS:]
                stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
                archive = ledger.with_name(f"{ledger.name}.{stamp}.gz")
                archive.write_bytes(gzip.compress("".join(archived).encode()))
                # The flock is held for this whole block, so a fixed sibling name cannot collide:
                # check-staged-tempsafe refuses tempfile here and names scripts/kitlib_tmp.py instead.
                tmp = ledger.with_name(ledger.name + ".tmp")
                with tmp.open("w") as handle:
                    handle.write("".join(kept))
                    handle.flush()
                    os.fsync(handle.fileno())
                os.replace(tmp, ledger)
            finally:
                fcntl.flock(lock.fileno(), fcntl.LOCK_UN)
    except Exception as exc:  # noqa: BLE001 - housekeeping must never fail a gate
        print(f"FRESH-GATE: ledger cap skipped: {exc}", file=sys.stderr)


if os.environ["LEDGER"]:
    ledger = Path(os.environ["LEDGER"])
    ledger.parent.mkdir(parents=True, exist_ok=True)
    with ledger.open("a") as handle:
        handle.write(line + "\n")
    cap_ledger(ledger)

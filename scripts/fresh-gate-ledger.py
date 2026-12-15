#!/usr/bin/env python3
"""Canonical fresh-gate version-2 observation writer (shared by declared repo gates)."""
import hashlib, json, math, os, sys, time
from datetime import datetime, timezone
from pathlib import Path


def _reuse(argv):
    """PUSHVERDICTREUSE1 (ompkit-ey4i2.6): the exact decision already recorded for this push.

    A fresh-gate row is the receipt for one decision: this commit, against this base, over this changed-file
    set, under this judge, with rc 0 and complete evidence. When every one of those matches and the row is
    inside the age bound, re-running the heavy focused stage would re-derive a decision we already hold.
    Anything else - a different field, an old row, an unreadable ledger - exits 1 so the caller runs the gate
    as it does today. This reader never refuses a push; it can only skip work.
    """
    import argparse
    parser = argparse.ArgumentParser(prog="fresh-gate-ledger.py reuse")
    parser.add_argument("--ledger", required=True)
    parser.add_argument("--commit", required=True)
    parser.add_argument("--base", required=True)
    parser.add_argument("--judge", required=True)
    parser.add_argument("--files", required=True)
    parser.add_argument("--max-age-s", type=float, required=True)
    args = parser.parse_args(argv)
    ledger = Path(args.ledger)
    files = Path(args.files)
    if not ledger.is_file() or not files.is_file() or args.max_age_s < 0:
        return 1
    want = sorted(path for path in files.read_text(errors="replace").splitlines() if path.strip())
    now = time.time()
    newest = None
    for line in ledger.read_text(errors="replace").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if not isinstance(row, dict) or row.get("version") != 2:
            continue
        if row.get("commit") != args.commit or row.get("base") != args.base:
            continue
        judge = row.get("judge")
        if not isinstance(judge, dict) or judge.get("sha256") != args.judge:
            continue
        if sorted(row.get("selected_files") or []) != want:
            continue
        if row.get("rc") != 0:
            continue
        evidence = row.get("evidence")
        if not isinstance(evidence, dict) or evidence.get("complete") is not True:
            continue
        try:
            # The producer writes +00:00 (datetime.now(timezone.utc).isoformat()); a Z suffix is equally
            # valid ISO-8601 and Python 3.9's fromisoformat rejects it, which would silently skip a good row.
            ts = datetime.fromisoformat(str(row.get("ts")).replace("Z", "+00:00")).timestamp()
        except (TypeError, ValueError):
            continue
        if now - ts > args.max_age_s:
            continue
        if newest is None or ts > newest[0]:
            newest = (ts, row)
    if newest is None:
        return 1
    ts, row = newest
    print(json.dumps({"age_s": int(now - ts), "base": row.get("base"), "commit": row.get("commit"),
                      "judge": args.judge, "tests_ran": row.get("tests_ran"), "ts": row.get("ts")},
                     sort_keys=True))
    return 0


if len(sys.argv) > 1 and sys.argv[1] == "reuse":
    sys.exit(_reuse(sys.argv[2:]))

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
if os.environ["LEDGER"]:
    ledger = Path(os.environ["LEDGER"])
    ledger.parent.mkdir(parents=True, exist_ok=True)
    with ledger.open("a") as handle:
        handle.write(line + "\n")

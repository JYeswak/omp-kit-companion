#!/usr/bin/env python3
"""GATESPEED1: rank retained gate costs; unrecorded phase durations remain UNKNOWN.

This is an opt-in measurement command, not a gate, cache writer or optimization.
It reuses the canonical verdict store and bounded JSONL reader. Runner envelopes
and their parent stages overlap: their durations must never be added as serial work.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import math
import os
import platform
import posixpath
import re
import runpy
import shutil
import stat
import sys
import uuid
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from statistics import median
from types import SimpleNamespace
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ac_phase
from kitlib_jsonl import JsonlError, read_jsonl
from kitlib_run import run as bounded_run
from kitlib_tmp import owned_tmp

ROOT = Path(__file__).resolve().parents[1]
PHASES = ("wait_s", "setup_s", "run_s")
STAGE_PHASE_BASES = frozenset(("per-file-sum", "wall-partition"))
FILE_PHASE_BASIS = "stage-queue+exec-marker"
LAND_ATTEMPT_PHASES = ("preflight", "parent_export", "admission", "checkout_construct", "publication",
                       "canonical_catch_up", "post_push_evidence", "checkout_release")


VERDICT_STORE = SimpleNamespace(**runpy.run_path(str(ROOT / "scripts/full-suite-verdict-store.py")))
SUITE_METRICS = VERDICT_STORE.load_metrics(ROOT)


def seconds(value: Any) -> float | None:
    return round(value / 1000, 6) if SUITE_METRICS.nonnegative(value) else None


def spans(value: dict) -> dict:
    return {
        "wall_s": seconds(value.get("wall_ms", value.get("elapsed_ms"))),
        "wait_s": seconds(value.get("wait_ms")),
        "setup_s": seconds(value.get("setup_ms")),
        "run_s": seconds(value.get("run_ms")),
    }


def ranked(groups: dict, label: str) -> list[dict]:
    result = []
    for (kind, role, name), samples in groups.items():
        row = {"kind": kind, "judge_role": role, label: name, "samples": len(samples)}
        for field in ("wall_s", *PHASES, "native_file_s"):
            values = [sample[field] for sample in samples if sample.get(field) is not None]
            row[field] = median(values) if values else None
            row[field + "_samples"] = len(values)
        row["run_ids"] = sorted({sample["run_id"] for sample in samples})
        row["incomplete_samples"] = sum(sample.get("complete") is False for sample in samples)
        result.append(row)
    return sorted(result, key=lambda row: (-(row["wall_s"] or 0), row["kind"], row[label]))


def summarize(observations: list[dict], runs: int, issues: list[dict] | None = None) -> dict:
    if runs < 1:
        raise ValueError("--runs must be positive")
    issues = list(issues or [])
    selected = []
    for kind in ("push", "full"):
        candidates = []
        for observation in observations:
            if observation["kind"] != kind:
                continue
            raw = observation["record"]
            at = raw.get("ts" if kind == "push" else "recorded_at")
            stamp = ac_phase.parse_ts(at)
            if stamp is None:
                issues.append({"source": observation["source"], "code": "RUN_TIMESTAMP_UNAVAILABLE"})
                continue
            candidates.append((stamp, observation["source"], observation))
        candidates.sort(key=lambda item: (item[0], item[1]), reverse=True)
        selected.extend(item[2] for item in candidates[:runs])
    stage_groups, file_groups = defaultdict(list), defaultdict(list)
    rows = []
    phase_complete = not issues
    for run_index, observation in enumerate(selected):
        raw = observation["record"]
        timing = raw.get("timing") if isinstance(raw.get("timing"), dict) else {}
        evidence = raw.get("evidence") if isinstance(raw.get("evidence"), dict) else {}
        role = (raw.get("judge") or {}).get("role") if isinstance(raw.get("judge"), dict) else None
        kind, source = observation["kind"], observation["source"]
        run_id = f"{kind}:{run_index + 1}"
        row = {"id": run_id, "kind": kind, "source": source, "judge_role": role,
               "at": raw.get("ts" if kind == "push" else "recorded_at"),
               "commit": raw.get("commit"), "tree": raw.get("tree"), "rc": raw.get("rc"),
               "verdict": raw.get("verdict"), "integrity": observation["integrity"],
               "complete": evidence.get("complete"), **spans(timing), "stages": []}
        trusted = observation["integrity"] == "VALID"
        phase_complete &= trusted and evidence.get("complete") is True and row["wall_s"] is not None
        stages = timing.get("stages")
        if stages is not None and not isinstance(stages, dict):
            issues.append({"source": source, "code": "STAGE_TIMING_INVALID"})
            phase_complete = False
            stages = {}
        if not stages:
            phase_complete = False
        for name, value in (stages or {}).items():
            if not isinstance(value, dict):
                issues.append({"source": source, "code": "STAGE_TIMING_INVALID", "stage": name})
                phase_complete = False
                continue
            stage = {"name": name, **spans(value),
                     "file_count": value.get("file_count"),
                     "phase_basis": value.get("phase_basis")}
            row["stages"].append(stage)
            phase_complete &= stage["wall_s"] is not None
            phase_complete &= all(stage[key] is not None for key in PHASES)
            if stage["phase_basis"] not in STAGE_PHASE_BASES:
                phase_complete = False
                if stage["phase_basis"] is not None:
                    issues.append({"source": source, "code": "STAGE_PHASE_BASIS_INVALID", "stage": name})
            if trusted:
                stage_groups[kind, role, name].append({**stage, "run_id": run_id})
        files = evidence.get("files")
        row["file_count"] = len(files) if isinstance(files, list) else None
        phase_complete &= isinstance(files, list) and bool(files)
        for value in files if isinstance(files, list) else []:
            if not isinstance(value, dict) or not isinstance(value.get("path"), str):
                issues.append({"source": source, "code": "FILE_TIMING_INVALID"})
                phase_complete = False
                continue
            sample = {**spans(value), "run_id": run_id, "complete": value.get("complete"),
                      "native_file_s": seconds(value.get("native_timing_ms"))}
            phase_complete &= sample["complete"] is True and all(sample[key] is not None for key in ("wall_s", *PHASES))
            if value.get("phase_basis") != FILE_PHASE_BASIS:
                phase_complete = False
                if value.get("phase_basis") is not None:
                    issues.append({"source": source, "code": "FILE_PHASE_BASIS_INVALID"})
            if trusted:
                file_groups[kind, role, value["path"]].append(sample)
        rows.append(row)
    counts = {kind: sum(row["kind"] == kind for row in rows) for kind in ("push", "full")}
    complete = phase_complete and all(value == runs for value in counts.values())
    return {
        "schema_version": 1, "advisory": True, "status": "COMPLETE" if complete else "PARTIAL",
        "requested_per_kind": runs, "selected": counts, "issues": issues,
        "phase_scope": "stages-and-files",
        "runs": rows, "stage_hotspots": ranked(stage_groups, "name"), "file_hotspots": ranked(file_groups, "path"),
        "limitations": [
            "Top-level gate wall time is reported, but its wait/setup/run decomposition is not claimed.",
            "Push rows describe fresh-gate, not unrecorded publisher lock/queue time or the entire push pipeline.",
            "wait_s/setup_s/run_s require explicit producer measurements; missing is UNKNOWN, never zero or inferred from elapsed time.",
            "Bun native file timing includes fixture work and is not pure test execution or setup.",
            "Parent stages and runner envelopes overlap; do not sum them as serial wall time.",
            "Runner-stage phase spans sum per-file worker time; concurrent workers may exceed stage wall time.",
            "These historical runs have different inputs, loads and judges; rankings are not a causal speedup or comparable benchmark.",
            "Cache-hit invocations and incomplete executions without retained records are not reconstructed.",
        ],
    }


def collect(repo: Path, runs: int) -> dict:
    store = VERDICT_STORE
    repo = store.repository_root(str(repo))
    git_dir = Path(store.text_output(store.checked_run(["git", "-C", str(repo), "rev-parse", "--absolute-git-dir"]), "git directory"))
    ledger = git_dir / "omp-kit/fresh-gate-runs.jsonl"
    window = read_jsonl(str(ledger), max_bytes=64 * 1024 * 1024)
    issues = [{"source": str(ledger), "code": error["reason"], "line": error["line"]} for error in window["errors"]]
    if window["missing"]:
        issues.append({"source": str(ledger), "code": "PUSH_HISTORY_MISSING"})
    if window["more"] or window["pending_tail_bytes"]:
        issues.append({"source": str(ledger), "code": "PUSH_HISTORY_INCOMPLETE", "pending_tail_bytes": window["pending_tail_bytes"]})
    observations = []
    # A bounded prefix is not the last N observations; refuse that selection rather than mislabel it.
    for index, raw in enumerate(window["rows"] if not window["more"] else []):
        if not isinstance(raw, dict):
            issues.append({"source": str(ledger), "code": "PUSH_RECORD_INVALID", "observation_index": index})
            continue
        observations.append({"kind": "push", "source": f"{ledger}#observation={index + 1}",
                             "integrity": "VALID", "record": raw})
    directory = store.cache_directory(repo, None)
    inventory = store.records(repo, directory, ROOT, None)
    for item in inventory["records"]:
        name = item["record"]
        if ".running." in name:
            continue
        path = directory / name
        try:
            raw = store.json_file(path)
        except (OSError, UnicodeError, ValueError) as error:
            issues.append({"source": str(path), "code": "FULL_RECORD_UNREADABLE", "reason": str(error)})
            continue
        observations.append({"kind": "full", "source": str(path), "record": raw,
                             "integrity": item["integrity"]})
    report = summarize(observations, runs, issues)
    report["repo"] = str(repo)
    report["sources"] = {"push_ledger": str(ledger), "full_suite_store": str(directory)}
    return report


HOOKS = ("pre-commit", "commit-msg", "pre-push", "reference-transaction", "post-commit")
BUDGETS = {"land-blocking": 60, "release-blocking": 300}
PRODUCT_ROOTS = ("src/", "scripts/", "extensions/", "rules/", "installer/")
INFRA_STOP = re.compile(r"\b(?:REFERENCE_RATIO_ABOVE_CLAMP|ENOTSUP|LAND_ORIGIN_UNAVAILABLE|SSH_WATCHDOG_EXPIRED|LOAD_OUTSIDE_QUALIFICATION)\b")
OBJECT_ID = re.compile(r"^[a-f0-9]{40,64}$")
VERDICT_NAME = re.compile(r"^[a-f0-9]{40,64}\.main\.[a-f0-9]{64}\.json$")
RECORD_DATE = re.compile(rb'"recorded_at"\s*:\s*"([^"]+)"')


def hook_members(root: Path) -> dict[str, str]:
    return {
        f"hook:{hook}/{member.name}": "land-blocking"
        for hook in HOOKS
        for member in sorted((root / "hooks.d" / hook).glob("[0-9][0-9]-*"))
        if member.is_file() and os.access(member, os.X_OK)
    }


def product_repair(paths: list[str]) -> bool:
    return (any(p.startswith(PRODUCT_ROOTS) for p in paths)
            and not any(p.startswith("tests/") or p.endswith((".test.ts", ".test.sh", "_test.py", ".test.py"))
                        for p in paths))


def score_observations(units, observations, repairs, complete, days: int) -> list[dict]:
    """Score measured observations only. Completeness is per unit, not inferred from silence."""
    repairs_by_ref = defaultdict(list)
    for proof in repairs:
        if product_repair(proof["paths"]):
            for key in ("failure", "pass"):
                repairs_by_ref[proof[key]].append(proof)
    rows = {unit: {"runs": 0, "times": [], "failures": set(), "false_stops": set(), "catches": set(),
                   "unknown_outcomes": 0,
                   "breaches": set(), "first": None, "last": None} for unit in units}
    seen_repairs = {}
    for run in observations:
        unit, source, outcome = (run[key] for key in ("unit", "source", "outcome"))
        if unit not in rows:
            continue
        row = rows[unit]
        row["runs"] += 1
        row["first"] = row["first"] or source
        row["last"] = source
        wall = run["wall_s"]
        if isinstance(wall, (float, int)) and not isinstance(wall, bool) and math.isfinite(wall) and wall >= 0:
            row["times"].append(wall)
            budget = BUDGETS.get(units[unit])
            if budget is not None and wall > budget:
                row["breaches"].add(source)
        if outcome == "UNKNOWN":
            row["unknown_outcomes"] += 1
        if outcome in ("FAIL", "FALSE_STOP"):
            row["failures"].add(source)
        if outcome == "FALSE_STOP":
            row["false_stops"].add(source)
        for proof in repairs_by_ref.get(source, ()):
            key = (proof["failure"], proof["pass"], proof["repair"])
            state = seen_repairs.setdefault(key, {})
            if (source == key[0] and outcome == "FAIL") or (source == key[1] and outcome == "PASS"):
                state[source] = unit
            if state.get(key[0]) == unit and state.get(key[1]) == unit:
                row["catches"].add(key)
    result = []
    for unit, row in sorted(rows.items()):
        times = sorted(row["times"])
        citations = set(filter(None, (row["first"], row["last"]))) | row["failures"] | row["breaches"]
        for catch in row["catches"]:
            citations.update(catch)
        real = len({catch[0] for catch in row["catches"]})
        false = len(row["false_stops"])
        unknown = len(row["failures"]) - real - false
        total = sum(times) if times else None
        exhaustive = unit in complete and len(times) == row["runs"] and not row["unknown_outcomes"]
        verdict, reason = "KEEP", "evidence_incomplete"
        if row["breaches"] or false > real + unknown:
            verdict, reason = "BACKGROUND", "observed_over_budget" if row["breaches"] else "false_stops_dominate"
        elif exhaustive and total and not real and not unknown:
            verdict, reason = "DELETE", "no_real_catch_in_observed_window"
        elif real:
            reason = "confirmed_product_catch"
        result.append({"unit": unit, "position": units[unit], "verdict": verdict, "reason": reason,
                       "runs": row["runs"], "timed_runs": len(times), "complete_window": exhaustive,
                       "p50_s": median(times) if times else None, "p95_s": times[math.ceil(len(times) * .95) - 1] if times else None,
                       "total_s": total, "measured_seconds_per_day": round(total / days, 6) if total is not None else None,
                       "unknown_outcomes": row["unknown_outcomes"],
                       "named_failures": len(row["failures"]), "real_catches": real, "false_stops": false,
                       "unresolved_failures": unknown, "budget_breaches": len(row["breaches"]) if times else None,
                       "citations": sorted(citations)})
    return result


def score_stream(path: Path, issues: list[dict]):
    """Stream native rows and keep physical line citations, including in retained gzip rotations."""
    if not path.is_file():
        issues.append({"source": str(path), "code": "HISTORY_MISSING"})
        return
    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rb") as file:
        for line, raw in enumerate(file, 1):
            source = f"{path}:{line}"
            try:
                if not raw.endswith(b"\n"):
                    raise ValueError("unterminated row")
                row = json.loads(raw)
                if not isinstance(row, dict):
                    raise ValueError("input is not an object")
            except (ValueError, UnicodeError):
                issues.append({"source": source, "code": "HISTORY_ROW_INVALID"})
                continue
            yield source, row


def release_spans(path: Path, issues: list[dict]):
    """The worker emits an elapsed interval even when its terminal status is not attributable."""
    if not path.is_file():
        issues.append({"source": str(path), "code": "RELEASE_LOG_MISSING"})
        return
    prefix = "== substep verdict.main-judge took "
    with path.open(encoding="utf-8", errors="replace") as log:
        for line, text in enumerate(log, 1):
            if not text.startswith(prefix):
                continue
            source = f"{path}:{line}"
            try:
                took, start, end = text[len(prefix):].split()
                if not took.endswith("s") or not start.startswith("start=") or not end.startswith("end="):
                    raise ValueError("not a complete interval")
                span, lo, hi = int(took[:-1]), int(start[6:]), int(end[4:])
                if span < 0 or hi - lo != span:
                    raise ValueError("inconsistent interval")
                yield source, datetime.fromtimestamp(hi, timezone.utc), span
            except (ValueError, OverflowError, OSError):
                issues.append({"source": source, "code": "RELEASE_INTERVAL_MALFORMED"})


def verified_repairs(path: Path, directory: Path, git, issues: list[dict]) -> list[dict]:
    """Verify explicit historical causal witnesses; do not infer them from nearby commits."""
    declared = VERDICT_STORE.json_value(path)
    if not isinstance(declared, list):
        raise ValueError("repair evidence must be a JSON array")

    def side(proof, label, state):
        anchor, index = proof[label], proof[label + "_row"]
        if not isinstance(anchor, str) or not VERDICT_NAME.fullmatch(anchor) or type(index) is not int or index < 0:
            raise ValueError("invalid record reference")
        record_path = directory / anchor
        record = VERDICT_STORE.json_file(record_path)
        evidence = record["evidence"]
        file = evidence["files"][index]
        if not isinstance(file, dict):
            raise ValueError("named file row is not an object")
        if (record["version"] != 3 or record["judge_role"] != "main" or evidence.get("complete") is not True
                or record["tree"] != git("rev-parse", proof[label + "_commit"] + "^{tree}")
                or not file.get("complete") or (file["rc"] == 0) != (state == "pass")):
            raise ValueError("record does not prove the expected file verdict and commit")
        log = record_path.with_suffix(".log")
        if log.stat().st_size > (8 << 20):
            raise ValueError("named-case log exceeds bound")
        raw = log.read_bytes()
        if hashlib.sha256(raw).hexdigest() != evidence["log_sha256"]:
            raise ValueError("named-case log digest mismatch")
        prefix = f"({state}) {proof['case']} [".encode()
        banner = f"SUITE-HERMETIC suite={file['path']} ".encode()
        inside = False
        for line in raw.splitlines():
            if line.startswith(b"SUITE-HERMETIC suite="):
                inside = line.startswith(banner)
            if inside and line.startswith(prefix):
                return file["path"], f"{record_path}#evidence.files[{index}]", ac_phase.parse_ts(record["recorded_at"])
        raise ValueError("exact named case absent from bound file log")

    verified = []
    for index, proof in enumerate(declared):
        try:
            before, fix, after = (proof[key] for key in ("failure_commit", "repair", "pass_commit"))
            if not all(isinstance(sha, str) and OBJECT_ID.fullmatch(sha) for sha in (before, fix, after)):
                raise ValueError("repair witness must use full commit identities")
            if before == fix or not isinstance(proof["case"], str) or not proof["case"].strip():
                raise ValueError("witness lacks a prior failing commit or named case")
            git("merge-base", "--is-ancestor", before, fix)
            git("merge-base", "--is-ancestor", fix, after)
            paths = git("diff-tree", "--no-commit-id", "--name-only", "-r", fix).splitlines()
            if not product_repair(paths):
                raise ValueError("witness does not name a product-only repair")
            failed_path, failed, failed_at = side(proof, "failure", "fail")
            passed_path, passed, passed_at = side(proof, "pass", "pass")
            if (failed_path != passed_path or git("rev-parse", f"{before}:{failed_path}") != git("rev-parse", f"{after}:{passed_path}")
                    or failed_at is None or passed_at is None or not timedelta(0) < passed_at - failed_at <= timedelta(days=7)):
                raise ValueError("test identity or ordered failure/pass window does not match")
            verified.append({"failure": failed, "pass": passed, "repair": "git:" + fix, "paths": paths})
        except (OSError, ValueError, IndexError, KeyError, TypeError):
            issues.append({"source": f"{path}#{index}", "code": "REPAIR_WITNESS_UNVERIFIED"})
    return verified


def land_phase_spans(raw: Any) -> dict[str, float]:
    """One sample per measured phase per exact publication; never add nested families."""
    if not isinstance(raw, dict) or not isinstance(raw.get("attempts"), list) or not raw["attempts"]:
        raise ValueError("expected timed land attempts")
    values = {}
    for phase in ("total", "tip_lock"):
        value = seconds(raw.get(phase))
        if value is None:
            raise ValueError("invalid land envelope duration")
        values[phase] = value
    for attempt in raw["attempts"]:
        if not isinstance(attempt, dict):
            raise ValueError("invalid land attempt")
        for phase in LAND_ATTEMPT_PHASES:
            if phase in attempt:
                value = seconds(attempt[phase])
                if value is None:
                    raise ValueError("invalid land phase duration")
                values[phase] = round(values.get(phase, 0) + value, 6)
    if any(value > values["total"] + len(raw["attempts"]) / 1_000_000 for value in values.values()):
        raise ValueError("land phase exceeds its envelope")
    return values


def rank_land_phases(samples: dict) -> list[dict]:
    rows = []
    for phase, observations in samples.items():
        observations.sort()
        slowest, candidate, citation = observations[-1]
        rows.append({"phase": phase, "samples": len(observations),
                     "p95_s": observations[math.ceil(len(observations) * .95) - 1][0],
                     "max_s": slowest, "slowest_candidate": candidate, "slowest_source": citation})
    return sorted(rows, key=lambda row: (-row["p95_s"], row["phase"]))


def collect_score(repo: Path, days: int, repairs_path: Path | None = None) -> dict:
    store = VERDICT_STORE
    repo = store.repository_root(str(repo))
    def resolve_git(*args):
        return store.text_output(store.checked_run(["git", "-C", str(repo), *args]), "git metadata").strip()

    git_dir = Path(resolve_git("rev-parse", "--absolute-git-dir")) / "omp-kit"
    hooks = Path(resolve_git("rev-parse", "--path-format=absolute", "--git-path", "hooks"))
    state = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state") / "omp-kit"
    tip = resolve_git("rev-parse", "HEAD")
    declared = store.declared_suite_files_from_git(repo, tip, "main")
    units = {**hook_members(hooks), **{f"test:{path}": "background" for path in declared},
             "land:gate-to-hosted": "land-blocking", "land:historical-focused": "land-blocking",
             "land:refused-attempt": "land-blocking",
             "release:qualification": "release-blocking", "install:postcheck": "install-blocking"}
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(days=days)
    issues, sources = [], []
    land_timing = {"exact_published": 0, "timed": 0, "unrecorded": 0, "malformed": 0,
                   "budget_s": BUDGETS["land-blocking"], "budget_breaches": 0}
    phase_samples = defaultdict(list)

    def in_window(raw):
        stamp = ac_phase.parse_ts(raw)
        return stamp is not None and cutoff <= stamp <= now

    def section(row, key):
        value = row.get(key)
        return value if isinstance(value, dict) else {}

    def sample(unit, source, wall_s, rc=None, infra=False):
        outcome = "FALSE_STOP" if infra else "PASS" if rc == 0 else "FAIL" if isinstance(rc, int) else "UNKNOWN"
        return dict(unit=unit, source=source, wall_s=wall_s, outcome=outcome)

    def files(rows, source, field="files", avoid_focused=False, reran_green=frozenset()):
        for i, row in enumerate(rows if isinstance(rows, list) else ()):
            if isinstance(row, dict) and isinstance(row.get("path"), str):
                if avoid_focused and row.get("origin") == "focused":
                    continue
                path = row["path"]
                infra = row.get("timed_out") is True or (row.get("rc") not in (None, 0) and path in reran_green)
                yield sample("test:" + path, f"{source}#evidence.{field}[{i}]",
                             seconds(row.get("elapsed_ms")), row.get("rc"), infra)

    def observations():
        # The state ledger is shared across repos. Only exact canonical rows count here.
        events = state / "gate-events.jsonl"
        hook_logs = sorted(state.glob(events.name + ".*.gz")) + [events]
        local_events = git_dir / events.name
        if local_events.is_file():
            hook_logs.append(local_events)
        seen = set()
        for path in hook_logs:
            sources.append(str(path))
            for source, row in score_stream(path, issues):
                if row.get("repo") != str(repo) or not in_window(row.get("ts")):
                    continue
                hook, member = row.get("hook"), row.get("member")
                unit = f"hook:{hook}/{member}"
                if unit not in units:
                    continue
                key = (row["ts"], hook, member, row.get("event_id"), row.get("rc"), row.get("started_at"))
                if key in seen:
                    continue
                seen.add(key)
                elapsed = row.get("duration_s") if row.get("started_at") != row.get("ts") else None
                infra = row.get("rc") != 0 and bool(INFRA_STOP.search(str(row.get("detail", ""))))
                yield sample(unit, source, elapsed, row.get("rc"), infra)
        for name, event in (("fresh-gate-runs.jsonl", "historical-focused"), ("land-tip-events.jsonl", "gate-to-hosted")):
            path = git_dir / name
            sources.append(str(path))
            for source, row in score_stream(path, issues):
                if not in_window(row.get("ts") or row.get("at")):
                    continue
                if event == "historical-focused":
                    timing, evidence = section(row, "timing"), section(row, "evidence")
                    yield sample("land:" + event, source, seconds(timing.get("wall_ms")), row.get("rc"), row.get("rc") == 76)
                    yield from files(evidence.get("files") or [], source)
                elif row.get("event") == "PUBLISHED":
                    yield sample("land:" + event, source, seconds(row.get("elapsed_ms")), 0)
                    if row.get("mode") == "exact-parent":
                        land_timing["exact_published"] += 1
                        if "timing_ms" not in row:
                            land_timing["unrecorded"] += 1
                            continue
                        try:
                            candidate = row.get("candidate")
                            if (not isinstance(candidate, str) or len(candidate) not in (40, 64)
                                    or any(c not in "0123456789abcdef" for c in candidate)):
                                raise ValueError("invalid candidate SHA")
                            spans = land_phase_spans(row["timing_ms"])
                        except (ValueError, OverflowError):
                            issues.append({"source": source, "code": "LAND_PHASE_TIMING_INVALID"})
                            land_timing["malformed"] += 1
                            continue
                        land_timing["timed"] += 1
                        land_timing["budget_breaches"] += row["timing_ms"]["total"] > land_timing["budget_s"] * 1000
                        for phase, elapsed in spans.items():
                            phase_samples[phase].append((elapsed, candidate, source))
                elif row.get("event") in {"NOT_TIP", "TIP_MOVED_DURING_GATE"}:
                    yield sample("land:refused-attempt", source, seconds(row.get("elapsed_ms")), 1)
        qualification = git_dir / "release-verdict.log"
        sources.append(str(qualification))
        for source, at, seconds_wall in release_spans(qualification, issues):
            if cutoff <= at <= now:
                yield sample("release:qualification", source, seconds_wall)
        directory = store.cache_directory(repo, None)
        sources.append(str(directory))
        if not directory.is_dir():
            issues.append({"source": str(directory), "code": "QUALIFICATION_HISTORY_MISSING"})
        for path in sorted(directory.glob("*.json")):
            if not VERDICT_NAME.fullmatch(path.name):
                continue
            try:
                # Only decode the large records whose producer timestamp is in the requested window.
                with path.open("rb") as file:
                    size = os.fstat(file.fileno()).st_size
                    file.seek(max(0, size - 65536))
                    stamped = RECORD_DATE.search(file.read(65536))
                if stamped is None:
                    issues.append({"source": str(path), "code": "QUALIFICATION_TIMESTAMP_UNAVAILABLE"})
                    continue
                if not in_window(stamped[1].decode("ascii")):
                    continue
                row = store.json_file(path)
                if row.get("version") != 3 or row.get("judge_role") != "main" or not in_window(row.get("recorded_at")):
                    raise ValueError("qualification identity changed or is incompatible")
                evidence = section(row, "evidence")
                reruns = evidence.get("reruns") or []
                reran_green = {option["path"] for option in reruns
                               if isinstance(option, dict) and isinstance(option.get("path"), str)
                               and option.get("rc") == 0 and option.get("complete") is True}
                yield from files(evidence.get("files"), str(path), avoid_focused=True, reran_green=reran_green)
                yield from files(reruns, str(path), "reruns")
            except (OSError, UnicodeError, ValueError, AttributeError):
                issues.append({"source": str(path), "code": "QUALIFICATION_ROW_UNREADABLE"})
        sources.append(str(state / "kit-update-job-*.json"))
        for path in sorted(state.glob("kit-update-job-*.json")):
            try:
                row = store.json_file(path)
                at = row.get("finished_at") or datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).isoformat()
                if not in_window(at) or row.get("postcheck") not in ("PASS", "FAIL", "DEFERRED"):
                    continue
                status = row["postcheck"]
                typed_stop = status == "DEFERRED" or bool(INFRA_STOP.search(str(row.get("postcheckReason", ""))))
                yield sample("install:postcheck", str(path), None, 0 if status == "PASS" else 1, typed_stop)
            except (OSError, UnicodeError, ValueError):
                issues.append({"source": str(path), "code": "POSTCHECK_ROW_UNREADABLE"})

    if repairs_path:
        sources.append(str(repairs_path))
    repairs = verified_repairs(repairs_path, store.cache_directory(repo, None), resolve_git, issues) if repairs_path else []
    rows = score_observations(units, observations(), repairs, set(), days)
    return {"schema_version": 1, "advisory": True, "status": "PARTIAL", "repo": str(repo), "inventory_commit": tip,
            "window": {"from": cutoff.isoformat(), "through": now.isoformat(), "days": days},
            "sources": sources, "issues": issues, "rows": rows,
            "land_timing": {**land_timing, "phases": rank_land_phases(phase_samples)}, "limits": [
                "Real catches are only linked, content-verified witnesses. Zero verified catches is not proof of no catches.",
                "Gate-to-hosted is a subphase; exact land totals use the command's measured wall time.",
                "Exact land phase samples are advisory and never counted as extra gate runs.",
                "Per-file and member seconds can overlap. Seconds/day is observed cost, not a guaranteed critical-path saving.",
                "Stored qualification rows are historical telemetry, not revalidated release authority.",
                "Release interval lines do not consistently bind a verdict. Stop counts for that clock are incomplete.",
                "A qualification file explicitly reused from focused proof is not charged twice.",
                "Postcheck durations are not encoded in these terminal receipts. mtime is a retention-window fallback only.",
            ]}


def show_score(report: dict) -> None:
    print(f"# Gate scoreboard — {report['status']}")
    print(f"\n{len(report['rows'])} units; {report['window']['days']}-day requested window. Advisory only.")
    for verdict in ("DELETE", "BACKGROUND"):
        rows = [row for row in report["rows"] if row["verdict"] == verdict]
        print(f"\n## {verdict} ({len(rows)})")
        for row in rows:
            print(f"- `{row['unit']}`: {row['reason']}; observed {row['measured_seconds_per_day']} s/day; "
                  f"{row['budget_breaches']} breaches; evidence: {', '.join(row['citations'][:3])}")
    land = report["land_timing"]
    print(f"\n## Exact land timing ({land['timed']}/{land['exact_published']} published rows timed; "
          f"{land['budget_breaches']} over {land['budget_s']} s)")
    for row in land["phases"]:
        print(f"- `{row['phase']}`: p95 {row['p95_s']} s over {row['samples']} observations; "
              f"slowest {row['slowest_candidate'][:12]} ({row['max_s']} s)")
    for limitation in report["limits"]:
        print(f"\n- {limitation}")


SHADOW_IDENTITY_FIELDS = ("judge_sha256", "launcher_sha256", "platform_sha256", "bun_sha256",
                          "dynamic_lib_manifest_sha256", "bwrap_sha256", "policy_sha256", "declared_mounts_sha256")
OUTPUT_PILOT = "tests/cli/output.test.ts"
OUTPUT_INPUTS = (
    "bunfig.toml", "package.json", "scripts/ovnfs-shim.sh", "src/output.ts",
    "tests/cli/lib/ambient-env.ts", "tests/cli/lib/fixture-pycache.ts", OUTPUT_PILOT,
    "tests/test-preload.ts", "tsconfig.json",
)
OUTPUT_LIBS = ("/lib64/ld-linux-x86-64.so.2", *(
    "/lib/x86_64-linux-gnu/" + name for name in ("libc.so.6", "libdl.so.2", "libm.so.6", "libpthread.so.0")
))
OUTPUT_ENV = {"PATH": "/runtime", "HOME": "/nonexistent", "NO_COLOR": "1", "TZ": "UTC",
              "BUN_RUNTIME_TRANSPILER_CACHE_PATH": "0"}
OUTPUT_ARGV = ["/runtime/bun", "test", "/source/" + OUTPUT_PILOT]
OUTPUT_OBSERVATION = "omp-kit.release-delta-observation.v1"
TRACE_LIMIT = 1 << 20
# This capsule covers one reviewed file, not arbitrary tests or all nondeterminism.
# The private PID namespace supplies Bun's startup probes; their results aren't test inputs.
OUTPUT_PROC = frozenset(("/proc/self/maps", "/proc/self/cgroup", "/proc/self/statm", "/proc/stat",
                         "/proc/sys/vm/overcommit_memory", "/proc/sys/vm/mmap_min_addr"))
OUTPUT_ABSENT = frozenset((
    "/etc/ld.so.cache", "/etc/ld.so.preload", "/usr/share/zoneinfo/UTC",
    "/sys/kernel/mm/transparent_hugepage/enabled", "/sys/devices/system/cpu/online",
    "/sys/fs/cgroup/cpu.max", "/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory.high",
    *(f"/sys/devices/system/node/node{i}" for i in range(1, 6)),
    *(f"/lib/x86_64-linux-gnu/glibc-hwcaps/x86-64-v{i}/{file}"
      for i in (2, 3, 4) for file in ("", "libc.so.6")),
))


def pinned_profile_input(path: Path, digest: str) -> dict:
    store = VERDICT_STORE
    if not store.valid_hex(digest, (64,)):
        raise ValueError("shadow input requires a pinned SHA-256")
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > store.MAX_RECORD_BYTES:
            raise ValueError("shadow input is not a bounded regular file")
        raw = stream.read(info.st_size + 1)
    if len(raw) != info.st_size or hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError("shadow input digest or size mismatch")

    def unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
        value = dict(pairs)
        if len(value) != len(pairs):
            raise ValueError("shadow input contains duplicate keys")
        return value

    try:
        value = json.loads(raw, object_pairs_hook=unique_object)
    except (json.JSONDecodeError, RecursionError) as error:
        raise ValueError("shadow input is not valid JSON") from error
    if not isinstance(value, dict):
        raise ValueError("shadow input is not an object")
    return value


def shadow_git(repo: Path, *args: str) -> bytes:
    return VERDICT_STORE.checked_run(["git", "--literal-pathspecs", "-C", str(repo), *args])


def shadow_tree(repo: Path, commit: str) -> str:
    store = VERDICT_STORE
    if not store.valid_hex(commit, (40, 64)):
        raise ValueError("shadow requires full source commit identifiers")
    if shadow_git(repo, "rev-parse", f"{commit}^{{commit}}").strip().decode("ascii") != commit:
        raise ValueError("shadow source must be a commit")
    return shadow_git(repo, "rev-parse", f"{commit}^{{tree}}").strip().decode("ascii")


def shadow_bytes(value: dict) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("ascii")


def shadow_action_hashes(subject: str, action: dict, blobs: dict) -> tuple[str, str]:
    key = hashlib.sha256(b"OMP-KIT-release-delta-action-v1\0main\0" + shadow_bytes(
        {**action, "subject": subject, "inputs": blobs})).hexdigest()
    manifest = hashlib.sha256(b"OMP-KIT-release-delta-git-inputs-v1\0" + shadow_bytes(blobs)).hexdigest()
    return key, manifest


def output_trace_paths(trace: str) -> tuple[int, int]:
    """Count undeclared paths and unclassified tracer events, including failed lookups."""
    files = {"/source/" + path for path in OUTPUT_INPUTS} | set(OUTPUT_LIBS)
    dirs = {"/", "/source"}
    for file in files:
        dirs.update(p.as_posix() for p in Path(file).parents)
    pending: dict[str, str] = {}
    subject = None
    stopped = False
    undeclared = unknown = 0
    for line in trace.splitlines():
        pid, _, event = line.partition(" ")
        if not pid.isascii() or not pid.isdigit():
            if subject is not None:
                unknown += 1
            continue
        event = event.lstrip()
        if subject is None:
            if event.startswith('execve("/runtime/bun", ') and event.endswith(" = 0"):
                subject = pid
            continue
        if event.startswith("+++ exited with "):
            if event != "+++ exited with 0 +++":
                unknown += 1
            if pid == subject:
                stopped = True
            continue
        if event.endswith("<unfinished ...>"):
            if pid in pending:
                unknown += 1
            pending[pid] = event.removesuffix("<unfinished ...>")
            continue
        if event.startswith("<... "):
            operation, sep, rest = event[5:].partition(" resumed>")
            prefix = pending.pop(pid, None)
            if not sep or prefix is None or not prefix.startswith(operation + "("):
                unknown += 1
                continue
            event = prefix.rstrip() + rest
        call, sep, result = event.rpartition(" = ")
        operation, start, args = call.rstrip().partition("(")
        if not sep or not start or not args.endswith(")"):
            unknown += 1
            continue
        args = args[:-1].rstrip()
        if operation == "getcwd" and args.startswith('"/source", '):
            continue
        # Only simple ASCII path operands are admitted. Escaped or truncated strings
        # are unknown, not evidence that the corresponding access did not occur.
        parts = args.split('"')
        if "\\" in args or len(parts) % 2 == 0 or any(p.startswith("...") for p in parts[2::2]):
            unknown += 1
            continue
        paths = parts[1::2]
        base = None
        if operation in ("openat", "newfstatat", "statx"):
            arg, _, _ = args.partition(", ")
            fd, delim, target = arg.partition("<")
            if not delim or not target.startswith("/") or not target.endswith(">") or (
                    fd != "AT_FDCWD" and not (fd.isascii() and fd.isdigit())):
                unknown += 1
                continue
            base = target[:-1]
        if operation not in ("access", "open", "openat", "newfstatat", "statx", "mkdir", "readlink",
                             "unlink", "symlink", "rename") or len(paths) != (2 if operation in ("symlink", "rename") else 1):
            unknown += 1
            continue
        for raw in paths:
            if (not raw or not raw.isascii() or not all(c.isalnum() or c in "._/@-" for c in raw)
                    or ".." in raw.split("/") or (not raw.startswith("/") and base is None)):
                unknown += 1
                continue
            path = posixpath.normpath(raw if raw.startswith("/") else posixpath.join(base or "/", raw))
            reading = operation in ("access", "open", "openat", "newfstatat", "statx", "readlink")
            if reading and not any(flag in args for flag in ("O_WRONLY", "O_RDWR", "O_CREAT", "O_TRUNC")):
                if path in files or path in dirs or path in OUTPUT_PROC:
                    continue
                if raw in OUTPUT_ABSENT and result.startswith("-1 ENOENT "):
                    continue
            # The existing project preload creates its own empty cache, with no host bind.
            if operation == "mkdir" and path in ("/source/var/agent-tmp", "/source/var/pycache",
                                                 "/source/var/agent-tmp/ovnfs-shim-bin"):
                continue
            shim = "/source/var/agent-tmp/ovnfs-shim-bin/ovnfs"
            if operation in ("readlink", "statx", "unlink", "symlink", "rename") and (
                    path == shim or path.startswith(shim + ".") and path[len(shim) + 1:].isdigit()):
                continue
            if operation == "symlink" and path == "/source/scripts/ovnfs-shim.sh":
                continue
            undeclared += 1
    return undeclared, unknown + len(pending) + int(not stopped or subject is None or not trace.endswith("\n"))


def output_package_projection(raw: bytes, source: str) -> bytes:
    """Undo only Git's source_revision substitution for this shadow-only capsule."""
    revision = '"source_revision": '
    source_field = (revision + json.dumps(source)).encode("ascii")
    blob_field = (revision + '"$Format:%H$"').encode("ascii")
    if raw.count(source_field) == 1 and blob_field not in raw:
        return raw.replace(source_field, blob_field)
    if raw.count(blob_field) == 1 and source_field not in raw:
        return raw
    raise ValueError("unexpected package.json source_revision in output capsule")


def observe_output_action(repo: Path, source: str, tree: str, checks: str) -> dict:
    """Run the one Linux x64 capsule from worker-verified Git blob bytes, not a checkout diff."""
    if sys.platform != "linux" or platform.machine() != "x86_64":
        raise ValueError("output capsule requires a Linux x86_64 worker")
    if not (VERDICT_STORE.valid_hex(source, (40,)) and VERDICT_STORE.valid_hex(tree, (40,))
            and VERDICT_STORE.valid_hex(checks, (64,))):
        raise ValueError("output capsule requires full SHA-1 commit/tree and SHA-256 judge identities")

    repo = repo.resolve(strict=True)
    paths = {path: repo / path for path in OUTPUT_INPUTS}
    blobs, input_sha256 = {}, {}
    package = b""
    for name, file in paths.items():
        info = file.stat()
        if file.resolve(strict=True) != file or not stat.S_ISREG(info.st_mode) or info.st_size > TRACE_LIMIT:
            raise ValueError(f"invalid capsule Git input: {name}")
        raw = file.read_bytes()
        if name == "package.json":
            package = raw = output_package_projection(raw, source)
        mode = "100755" if info.st_mode & stat.S_IXUSR else "100644"
        # Git blob naming only. The consumer independently verifies byte-level SHA-256.
        git_blob = hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw, usedforsecurity=False)
        blobs[name] = [mode, git_blob.hexdigest()]
        input_sha256[name] = hashlib.sha256(raw).hexdigest()

    def tool(name: str) -> Path:
        path = shutil.which(name)
        if path is None:
            raise ValueError(f"output capsule requires {name}")
        return Path(path).resolve(strict=True)

    def digest(path: Path) -> str:
        with path.open("rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest()

    bun, sandbox, tracer = map(tool, ("bun", "bwrap", "strace"))
    libs = {name: digest(Path(name)) for name in OUTPUT_LIBS}
    mounts = ["/proc:private-ro", "/source/var:empty", "/runtime/bun", "package.json:git-blob", *libs, *paths]
    layout = ["--unshare-all", "--die-with-parent", "--new-session", "--clearenv",
              "--dir", "/source", "--proc", "/proc", "--remount-ro", "/proc",
              "--tmpfs", "/source/var", "--chdir", "/source"]
    for name, value in OUTPUT_ENV.items():
        layout.extend(("--setenv", name, value))
    identities = {
        "judge_sha256": checks, "launcher_sha256": digest(Path(__file__)),
        "platform_sha256": hashlib.sha256(shadow_bytes({"machine": platform.machine(),
                                                       "affinity": sorted(os.sched_getaffinity(0))})).hexdigest(),
        "bun_sha256": digest(bun), "bwrap_sha256": digest(sandbox),
        "dynamic_lib_manifest_sha256": hashlib.sha256(shadow_bytes(libs)).hexdigest(),
        "policy_sha256": hashlib.sha256(shadow_bytes({"layout": layout, "tracer": digest(tracer)})).hexdigest(),
        "declared_mounts_sha256": hashlib.sha256(shadow_bytes({"paths": mounts})).hexdigest(),
        "kernel_identity": f"{platform.release()} {platform.version()}",
    }
    action = {**identities, "cacheable": True, "inputs": list(OUTPUT_INPUTS), "argv": OUTPUT_ARGV,
              "cwd": "/source", "env": OUTPUT_ENV, "stdin": "/dev/null", "tty": False}
    key, manifest = shadow_action_hashes(OUTPUT_PILOT, action, blobs)
    binds = {"/runtime/bun": bun, **{name: Path(name) for name in libs},
             **{"/source/" + name: path for name, path in paths.items()}}
    with owned_tmp("release-delta-trace", root=str(repo)) as directory:
        path = Path(directory) / "trace"
        projected_package = Path(directory) / "package.json"
        projected_package.write_bytes(package)
        binds["/source/package.json"] = projected_package
        for guest, host in binds.items():
            layout.extend(("--ro-bind", str(host), guest))
        launched = bounded_run(
            ["/bin/sh", "-ec", 'ulimit -c 0; ulimit -f 2048; exec "$@"', "shadow",
             tracer, "-f", "-yy", "-s", "2048", "-o", path,
             "-e", "trace=%file,%network,io_uring_setup,io_uring_enter,io_uring_register",
             "--", sandbox, *layout, "--", *OUTPUT_ARGV],
            cwd=repo, env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"}, deadline_s=10, max_total_bytes=65536)
        raw_trace = path.read_bytes() if path.is_file() else b""
    undeclared, unknown = output_trace_paths(raw_trace.decode("ascii", "replace"))
    output = launched.stdout + launched.stderr
    complete = (0 < len(raw_trace) < TRACE_LIMIT and not launched.timed_out and not launched.truncated
                and not launched.total_truncated and unknown == 0
                and {b"6 pass", b"0 fail", b"33 expect() calls"}.issubset(line.strip() for line in output.splitlines()))
    return {"schema": OUTPUT_OBSERVATION, "publication_authority": False,
            "input_sha256": input_sha256, "actions": {OUTPUT_PILOT: action},
            "prior_actions": {OUTPUT_PILOT: {
                "schema": "omp-kit.release-delta-action.v1", "source": source, "tree": tree,
                "run_id": uuid.uuid4().hex, "action_key": key, "rc": launched.rc, "complete": complete,
                "output_sha256": hashlib.sha256(output).hexdigest(),
                "containment": {**identities, "git_input_manifest_sha256": manifest,
                                "undeclared_read_attempts": undeclared, "unclassified_events": unknown,
                                "trace_sha256": hashlib.sha256(raw_trace).hexdigest()}}}}


def shadow_action_identity(repo: Path, commit: str, subject: str, action: object) -> tuple[str, str] | None:
    # Neither a source commit nor a prior run ID is part of the key.
    if (not isinstance(action, dict) or action.get("cacheable") is not True
            or set(action) != {"cacheable", "inputs", "argv", "cwd", "env", "stdin", "tty",
                               "kernel_identity", *SHADOW_IDENTITY_FIELDS}
            or not all(VERDICT_STORE.valid_hex(action[field], (64,)) for field in SHADOW_IDENTITY_FIELDS)
            or not isinstance(action["kernel_identity"], str) or not action["kernel_identity"]
            or not isinstance(action["argv"], list) or not action["argv"]
            or not all(isinstance(arg, str) and "\0" not in arg for arg in action["argv"])
            or action["cwd"] != "/source" or action["stdin"] != "/dev/null" or action["tty"] is not False
            or not isinstance(action["env"], dict)
            or not all(key and "\0" not in key and "=" not in key and isinstance(val, str) and "\0" not in val
                       for key, val in action["env"].items())):
        return None
    paths = action["inputs"]
    if (not isinstance(paths, list) or not all(
            isinstance(path, str) and not any(ord(char) < 32 for char in path)
            and not ({"", ".", ".."} & set(path.split("/"))) for path in paths)
            or subject not in paths or len(set(paths)) != len(paths)):
        return None
    blobs = {}
    for entry in shadow_git(repo, "ls-tree", "-rz", "--full-tree", commit, "--", *paths).split(b"\0"):
        if not entry:
            continue
        metadata, name = entry.split(b"\t", 1)
        mode, kind, blob = metadata.decode("ascii").split(" ")
        if kind != "blob" or mode not in ("100644", "100755"):
            return None
        blobs[name.decode("utf-8")] = [mode, blob]
    if blobs.keys() != set(paths):
        return None
    return shadow_action_hashes(subject, action, blobs)


def shadow_action_rows(repo: Path, candidate: str, roster: set[str], proof: dict,
                       prior: dict | None, prior_source: str) -> list[dict]:
    store = VERDICT_STORE
    actions, receipts = proof.get("actions"), proof.get("prior_actions")
    if not isinstance(actions, dict) or not isinstance(receipts, dict):
        raise ValueError("shadow proof must contain both action maps")
    local = set(store.local_required(roster))
    green = {row["path"] for row in prior["evidence"]["files"] if row["rc"] == 0} if prior else set()
    rows = []
    for path in sorted(roster):
        row = {"path": path, "decision": "RUN_REQUIRED",
               "reason": "LOCAL_REQUIRED" if path in local else "NO_PROVEN_CLOSURE"}
        receipt = receipts.get(path)
        if path not in local and path in actions:
            action = actions[path]
            identity = shadow_action_identity(repo, candidate, path, action)
            if identity is None or not isinstance(action, dict):
                row["reason"] = "UNCACHEABLE_OR_INVALID_CLOSURE"
            elif path not in green or prior is None or not isinstance(receipt, dict):
                row["reason"] = "NO_BOUND_PRIOR_PASS"
            elif action["judge_sha256"] != prior["checks"]:
                row["reason"] = "PRIOR_ACTION_IDENTITY_MISMATCH"
            else:
                key, _ = identity
                containment = receipt.get("containment")
                if (receipt.get("schema") != "omp-kit.release-delta-action.v1"
                        or receipt.get("source") != prior_source or receipt.get("tree") != prior["tree"]
                        or not isinstance(receipt.get("run_id"), str) or not receipt["run_id"]
                        or type(receipt.get("rc")) is not int or receipt["rc"] != 0
                        or receipt.get("complete") is not True
                        or not store.valid_hex(receipt.get("output_sha256"), (64,))
                        or not isinstance(containment, dict)
                        or type(containment.get("undeclared_read_attempts")) is not int
                        or containment["undeclared_read_attempts"] != 0
                        or type(containment.get("unclassified_events")) is not int
                        or containment["unclassified_events"] != 0
                        or not store.valid_hex(containment.get("trace_sha256"), (64,))):
                    row["reason"] = "PRIOR_ACTION_NOT_PROVEN"
                elif (receipt.get("action_key"), containment.get("git_input_manifest_sha256")) != shadow_action_identity(
                        repo, prior_source, path, action) or any(
                            containment.get(field) != action[field] for field in (*SHADOW_IDENTITY_FIELDS, "kernel_identity")):
                    row["reason"] = "PRIOR_ACTION_IDENTITY_MISMATCH"
                elif receipt["action_key"] != key:
                    row["reason"] = "ACTION_INPUT_CHANGED"
                else:
                    row.update(decision="WOULD_REUSE", reason="BOUND_ACTION_MATCH", action_key=key,
                               source_run_id=receipt["run_id"], source_tree=receipt["tree"],
                               output_sha256=receipt["output_sha256"])
        rows.append(row)
    return rows


def checked_shadow_proof(repo: Path, source: str, candidate: str, tree: str,
                         verdict_digest: str, proof_path: str, proof_digest: str) -> dict:
    proof = pinned_profile_input(Path(proof_path), proof_digest)
    if proof.get("schema") != OUTPUT_OBSERVATION:
        if (type(proof.get("version")) is not int or proof["version"] != 1
                or proof.get("prior_verdict_sha256") != verdict_digest
                or proof.get("candidate") != candidate or proof.get("candidate_tree") != tree):
            raise ValueError("shadow proof binding does not match the exact input")
        return proof

    actions, receipts = proof.get("actions"), proof.get("prior_actions")
    if (proof.get("publication_authority") is not False
            or not isinstance(actions, dict) or set(actions) != {OUTPUT_PILOT}
            or not isinstance(receipts, dict) or set(receipts) != {OUTPUT_PILOT}):
        raise ValueError("invalid output capsule observation")
    action, receipt = actions[OUTPUT_PILOT], receipts[OUTPUT_PILOT]
    if not isinstance(action, dict) or not isinstance(receipt, dict):
        raise ValueError("invalid output capsule action or receipt")
    containment = receipt.get("containment")
    if (action.get("inputs") != list(OUTPUT_INPUTS) or action.get("argv") != OUTPUT_ARGV
            or action.get("env") != OUTPUT_ENV
            or action.get("launcher_sha256") != hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
            or not isinstance(containment, dict) or not VERDICT_STORE.valid_hex(containment.get("trace_sha256"), (64,))):
        raise ValueError("output capsule identity does not match this observer")
    if containment.get("undeclared_read_attempts") != 0 or receipt.get("complete") is not True:
        return proof  # Failure evidence is still diagnosable; it can never be a reusable action.
    if type(containment.get("unclassified_events")) is not int or containment["unclassified_events"] != 0:
        raise ValueError("output capsule did not classify every observed event")
    expected = {name: hashlib.sha256(shadow_git(repo, "cat-file", "blob", f"{source}:{name}")).hexdigest()
                for name in OUTPUT_INPUTS}
    if proof.get("input_sha256") != expected:
        raise ValueError("output capsule bytes do not match the exact prior Git inputs")
    return proof


def release_delta_shadow(repo: Path, source: str, candidate: str, authority: list[str] | None) -> dict:
    store = VERDICT_STORE
    repo = store.repository_root(str(repo))
    source_tree, candidate_tree = shadow_tree(repo, source), shadow_tree(repo, candidate)
    roster = store.declared_suite_files_from_git(repo, candidate, "main")
    if store.tier_aware_git(repo, candidate):
        roster, _ = store.release_tiers(shadow_git(repo, "show", f"{candidate}:{store.TIER_MANIFEST}"), roster)
    proof: dict = {"actions": {}, "prior_actions": {}}
    prior = None
    if authority:
        verdict_path, verdict_digest, proof_path, proof_digest = authority
        path = Path(verdict_path)
        pinned = pinned_profile_input(path, verdict_digest)
        prior, status = store.validate_record(path, judge_root=ROOT, tree=source_tree, role="main",
                                              repo=repo, commit=source, exact_filename=True,
                                              historical=True, excuse=False)
        if status != "VALID" or prior is None or prior != pinned or prior["verdict"] != "PASS":
            raise ValueError("shadow origin is not the pinned exact prior main PASS")
        proof = checked_shadow_proof(repo, source, candidate, candidate_tree, verdict_digest, proof_path, proof_digest)
        judge_paths = (*SUITE_METRICS.JUDGING_FILES, "scripts/gate-ci-only.tsv")
        if shadow_git(repo, "ls-tree", "-rz", source, "--", *judge_paths) != shadow_git(
                repo, "ls-tree", "-rz", candidate, "--", *judge_paths):
            prior = None
    rows = shadow_action_rows(repo, candidate, roster, proof, prior, source)
    return {"schema_version": 1, "status": "SHADOW_ONLY", "source": source, "source_tree": source_tree,
            "candidate": candidate, "candidate_tree": candidate_tree, "actions": rows,
            "would_reuse": sum(row["decision"] == "WOULD_REUSE" for row in rows),
            "publication_authority": False}


def output_observer_command(repo: Path, inputs: list[str]) -> int:
    try:
        report = observe_output_action(repo, *inputs)
    except (OSError, ValueError) as error:
        print(json.dumps({"schema": OUTPUT_OBSERVATION, "publication_authority": False,
                          "status": "UNAVAILABLE", "reason": str(error)}))
        return 3
    print(json.dumps(report, sort_keys=True))
    row = report["prior_actions"][OUTPUT_PILOT]
    return 0 if row["complete"] and row["rc"] == 0 and not row["containment"]["undeclared_read_attempts"] else 3


def profile_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=ROOT)
    parser.add_argument("--runs", type=int, default=10)
    parser.add_argument("--json", action="store_true", help="emit the complete structured profile")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--since", metavar="Nd", help="score this many days instead of profiling recent runs")
    parser.add_argument("--repair-evidence", type=Path, help="explicit historical failure, repair and pass witnesses for --since")
    mode.add_argument("--release-delta-shadow", nargs=2, metavar=("PRIOR", "CANDIDATE"),
                      help="profile potential per-action reuse without changing qualification")
    parser.add_argument("--shadow-authority", nargs=4, metavar=("VERDICT", "VERDICT_SHA256", "PROOF", "PROOF_SHA256"),
                        help="independently pinned exact receipt and worker observation; absent means all actions run")
    mode.add_argument("--observe-output-action", nargs=3, metavar=("SOURCE", "TREE", "JUDGE_SHA256"),
                      help="run the bounded Linux output-test capsule from an exact source export; advisory only")
    args = parser.parse_args()
    if args.shadow_authority is not None and args.release_delta_shadow is None:
        parser.error("--shadow-authority requires --release-delta-shadow")
    if args.since is not None and not re.fullmatch(r"[1-9][0-9]?d", args.since):
        parser.error("--since requires 1d through 99d")
    return args


def main() -> int:
    args = profile_args()
    if args.observe_output_action is not None:
        return output_observer_command(args.repo, args.observe_output_action)
    if args.release_delta_shadow is not None:
        try:
            report = release_delta_shadow(args.repo, *args.release_delta_shadow, args.shadow_authority)
        except (OSError, UnicodeError, ValueError) as error:
            print(json.dumps({"schema_version": 1, "status": "UNAVAILABLE", "publication_authority": False,
                              "reason": str(error)}))
            return 3
        print(json.dumps(report, sort_keys=True, allow_nan=False))
        return 0
    if args.since is not None:
        try:
            report = collect_score(args.repo, int(args.since[:-1]), args.repair_evidence)
        except (OSError, UnicodeError, ValueError, JsonlError) as error:
            print(json.dumps({"schema_version": 1, "status": "UNAVAILABLE", "issues": [
                {"code": "SCORE_INPUT_UNAVAILABLE", "reason": str(error)}]}))
            return 3
        if args.json:
            print(json.dumps(report, sort_keys=True, allow_nan=False))
        else:
            show_score(report)
        return 0
    try:
        report = collect(args.repo, args.runs)
    except (OSError, UnicodeError, ValueError, JsonlError) as error:
        report = {"schema_version": 1, "status": "UNAVAILABLE", "issues": [{"code": "PROFILE_INPUT_UNAVAILABLE", "reason": str(error)}]}
    if args.json:
        print(json.dumps(report, sort_keys=True, allow_nan=False))
    else:
        print("Gate profile: " + report["status"])
        for row in report.get("file_hotspots", [])[:10]:
            phases = " ".join(key + "=" + (str(row[key]) if row[key] is not None else "UNKNOWN") for key in PHASES)
            print(f"{row['kind']} {row['path']} wall_s={row['wall_s']} {phases}")
        for issue in report["issues"]:
            print(json.dumps(issue, sort_keys=True))
    return 0 if report["status"] == "COMPLETE" else 3


if __name__ == "__main__":
    raise SystemExit(main())

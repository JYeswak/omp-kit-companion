#!/usr/bin/env python3
"""Shard, time and cover-check the hosted long tier.

The long tier itself lives in `.github/release-test-tiers.json` (LONGTIER1
owns that file; this tool only reads it). Read-only modes:

  shard    print the short test files (everything discovered under the roots
           that is not in `.long`) assigned to shard K of N, greedily balanced
           by measured milliseconds so every fast shard finishes together.
           Files the manifest never measured get the threshold weight, so a
           brand-new file still runs somewhere on day one.
  fast-cover
           prove the fast matrix runs every short file exactly once: fail
           when the --shards count differs from ci.yml's fast-tests matrix,
           on any short file no shard runs, or on any duplicate. With
           --pipeline-junit-dir, require a selected test case for every
           tracked tests/pipeline test file in the hosted reports.
  lane-roots
           print the roots passed to Bun by the hosted long lane.
  timings  aggregate every JUnit XML under --junit-dir to per-file
           {ms, rc} and write --out (the long-lane timing artifact a file
           graduates back on).
  timing-audit
           compare this run's JUnit file times with the tier manifest and
           report files with no measured time or times off by more than
           double; --fail-on-unmeasured blocks a new unseen file on a PR.
  refresh-timings
           merge this green main run's JUnit file times into the manifest,
           recompute the long classification, and record the source run.
  check    require every `.long` entry that is a TypeScript test under
           tests/cli or tests/fleet-guard and still exists on disk to appear
           in the JUnit files (shell/python lanes and other roots have no
           JUnit and are reported, not gated; missing-on-disk entries are
           skipped so a deletion race never reds the lane).
  pr-long  select the long-tier Bun tests whose direct subject files changed
           between --base and --head (or --changed-file), so PR CI runs only
           those long tests and a docs-only PR runs none.
"""

from __future__ import annotations
import argparse
import fnmatch
import hashlib
import json
import math
import os
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
REPO = Path(__file__).resolve().parent.parent


def fast_tests_matrix_shards(ci_path: Path) -> list[int] | None:
    """Read the fast-tests job's `shard: [...]` list out of ci.yml, or None."""
    try:
        lines = ci_path.read_text().splitlines()
    except OSError:
        return None
    start = next((i for i, line in enumerate(lines) if line == "  fast-tests:"), None)
    if start is None:
        return None
    end = next((i for i in range(start + 1, len(lines)) if re.match(r"^  \S", lines[i])),
               len(lines))
    match = re.search(r"shard:\s*\[([^\]]*)\]", "\n".join(lines[start:end]))
    if not match:
        return None
    try:
        return [int(part) for part in match.group(1).split(",") if part.strip()]
    except ValueError:
        return None

sys.path.insert(0, os.path.join(os.path.dirname(os.path.realpath(__file__)), "..", "scripts"))
from pysafe import run_bounded  # repo-idiomatic bounded spawn

DEFAULT_TIERS = REPO / ".github" / "release-test-tiers.json"

# bun test discovery, same convention as scripts/ci-shard-coverage.py.
TEST_SUFFIXES = tuple(f"{sep}{kind}.{ext}" for sep in (".", "_") for kind in ("test", "spec")
                      for ext in ("ts", "tsx", "js", "jsx"))

FAST_ROOTS = ("tests/cli", "tests/fleet-guard")
PIPELINE_ROOT = "tests/pipeline"
# decision: run conveyor tests in the existing long core lane; reason: CI must check the oracle without changing release qualification; who: Conveyor v6 C17a; when: 2026-12-20
LANE_ROOTS_RUN = (*FAST_ROOTS, PIPELINE_ROOT)


def load_tiers(path: Path) -> dict:
    return json.loads(path.read_text())


def discover(root: Path, roots: list[str]) -> list[str]:
    result = run_bounded(["git", "ls-files", "-z", "--", *roots], cwd=root, timeout=60)
    if result.outcome != "OK":
        raise RuntimeError(f"git ls-files failed: {result.outcome}")
    if result.returncode != 0:
        raise RuntimeError("git ls-files exited non-zero")
    return [path for path in result.text("stdout").split("\0")
            if path.endswith(TEST_SUFFIXES)]


def partition(weights: dict[str, int], shards: int) -> list[list[str]]:
    loads = [0] * shards
    assignment: list[list[str]] = [[] for _ in range(shards)]
    for path in sorted(weights, key=lambda p: (-weights[p], p)):
        lightest = min(range(shards), key=lambda i: (loads[i], i))
        assignment[lightest].append(path)
        loads[lightest] += weights[path]
    return assignment


def short_weights(tiers_path: Path, roots: list[str]) -> dict[str, int]:
    tiers = load_tiers(tiers_path)
    long = set(tiers["long"])
    measured = tiers.get("measured_ms", {})
    default_weight = int(tiers.get("threshold_ms", 10000))
    return {path: int(measured.get(path, default_weight))
            for path in discover(REPO, roots) if path not in long}


def cmd_shard(tiers_path: Path, shard: int, shards: int, roots: list[str]) -> int:
    if not 1 <= shard <= shards:
        raise ValueError(f"shard {shard} outside 1..{shards}")
    assignment = partition(short_weights(tiers_path, roots), shards)
    for path in sorted(assignment[shard - 1]):
        print(path)
    return 0


def build_fast_plan(root: Path, tiers_path: Path, shards: int, junit_dir: Path | None) -> dict:
    if shards < 1:
        raise ValueError("shards must be at least 1")
    tiers = load_tiers(tiers_path)
    long = set(tiers.get("long", []))
    measured = tiers.get("measured_ms", {})
    default_weight = int(tiers.get("threshold_ms", LONG_AFTER_MS))
    short = [path for path in discover(root, list(FAST_ROOTS)) if path not in long]
    artifact = parse_junit_files(junit_dir) if junit_dir is not None and junit_dir.exists() else {}
    weights: dict[str, int] = {}
    sources: dict[str, str] = {}
    missing: list[str] = []
    for path in short:
        entry = artifact.get(path)
        if entry is not None and int(entry.get("rc", 1)) == 0:
            weights[path] = int(entry["ms"])
            sources[path] = "junit"
        else:
            missing.append(path)
            if path in measured:
                weights[path] = int(measured[path])
                sources[path] = "committed"
            else:
                weights[path] = default_weight
                sources[path] = "default"
    assignment = partition(weights, shards)
    return {
        "version": 1,
        "threshold_ms": default_weight,
        "shard_count": shards,
        "artifact_used": any(source == "junit" for source in sources.values()),
        "artifact_files": len([path for path, source in sources.items() if source == "junit"]),
        "missing_from_artifact": sorted(missing),
        "weights_ms": weights,
        "sources": sources,
        "shards": assignment,
    }


def cmd_plan_fast(root: Path, tiers_path: Path, shards: int, junit_dir: Path | None, out: Path) -> int:
    plan = build_fast_plan(root.resolve(), tiers_path, shards, junit_dir)
    out.write_text(json.dumps(plan, sort_keys=True, indent=2) + "\n")
    counts = {name: sum(1 for source in plan["sources"].values() if source == name)
              for name in ("junit", "committed", "default")}
    print(f"fast plan: {len(plan['weights_ms'])} files in {shards} shards; "
          f"junit={counts['junit']} committed={counts['committed']} default={counts['default']} "
          f"missing_artifact={len(plan['missing_from_artifact'])}")
    return 0


def cmd_plan_shard(plan_path: Path, shard: int) -> int:
    plan = json.loads(plan_path.read_text())
    count = int(plan.get("shard_count", 0))
    if not 1 <= shard <= count:
        raise ValueError(f"shard {shard} outside 1..{count}")
    for path in sorted(plan["shards"][shard - 1]):
        print(path)
    return 0


def cmd_fast_cover(tiers_path: Path, shards: int | None, roots: list[str], strict_coverage: bool = False,
                   pipeline_junit_dir: Path | None = None) -> int:
    """Prove the fast matrix runs every short file exactly once on this tree, and report every file no lane runs."""
    matrix = fast_tests_matrix_shards(REPO / ".github" / "workflows" / "ci.yml")
    if shards is None and matrix:
        shards = len(matrix)
    if shards is None or shards <= 0 or matrix != list(range(1, shards + 1)):
        print(f"shard mismatch: ci.yml fast-tests matrix is {matrix}, fast-cover --shards is {shards}")
        return 1
    weights = short_weights(tiers_path, roots)
    assignment = partition(weights, shards)
    seen: dict[str, int] = {}
    for index, shard_files in enumerate(assignment, start=1):
        for path in shard_files:
            if path in seen:
                print(f"duplicate: {path} in shards {seen[path]} and {index}")
                return 1
            seen[path] = index
    missing = sorted(set(weights) - set(seen))
    if missing:
        print(f"missing from every shard ({len(missing)}):")
        for path in missing:
            print(f"  missing: {path}")
        return 1
    # Declaration checks don't qualify hosted execution: the conveyor check requires actual JUnit.
    if pipeline_junit_dir is None:
        problems, short, declared_long, left_out = coverage_problems(load_tiers(tiers_path), roots)
    else:
        tracked = discover(REPO, [PIPELINE_ROOT])
        selected = parse_junit_files(pipeline_junit_dir, executed_only=True) if PIPELINE_ROOT in LANE_ROOTS_RUN else {}
        problems = [f"UNCOVERED {path}" for path in sorted(tracked) if path not in selected]
    for problem in problems:
        print(f"  {problem}")
    print(f"fast cover ok: {len(seen)} short files in {shards} shards, no miss, no duplicate")
    if pipeline_junit_dir is None:
        print(f"declared coverage: {short} short, {declared_long} long, {left_out} excluded, "
              f"{len(problems)} in no lane (advisory; strict with --strict-coverage)")
    else:
        print(f"conveyor coverage: {len(tracked) - len(problems)}/{len(tracked)} tracked files ran a selected case")
    if problems and strict_coverage:
        print(f"declared coverage failed ({len(problems)}): a declared suite no hosted lane runs")
        return 1
    return 0


def parse_junit_files(junit_dir: Path, *, executed_only: bool = False) -> dict[str, dict[str, int]]:
    files: dict[str, dict[str, int]] = {}

    def normalize(raw: str | None) -> str | None:
        if not raw:
            return None
        name = raw.strip().removeprefix("./")
        candidate = Path(name)
        if candidate.is_absolute():
            try:
                return str(candidate.relative_to(REPO))
            except ValueError:
                return candidate.name
        return name or None

    def elapsed_ms(raw: str | None) -> float | None:
        if not raw:
            return None
        try:
            ms = float(raw) * 1000
        except ValueError:
            return None
        return ms if math.isfinite(ms) and ms >= 0 else None

    def case_failed(case: ET.Element) -> bool:
        return case.find("failure") is not None or case.find("error") is not None

    def record(name: str | None, ms: int, failed: bool) -> None:
        if not name:
            return
        entry = files.setdefault(name, {"ms": 0, "rc": 0})
        entry["ms"] += ms
        if failed:
            entry["rc"] = 1

    for xml_path in sorted(junit_dir.rglob("*.xml")):
        try:
            root = ET.parse(xml_path).getroot()
        except ET.ParseError:
            continue
        suites = root.findall("testsuite") if root.tag == "testsuites" else [root]
        for suite in suites:
            if suite.tag != "testsuite":
                continue
            label = normalize(suite.get("file") or suite.get("name"))
            suite_ms = elapsed_ms(suite.get("time"))
            suite_failed = (suite.get("failures", "0") not in ("0", "")
                            or suite.get("errors", "0") not in ("0", ""))
            # Bun puts cases in nested suites for describe blocks. Execution
            # coverage must count their cases without changing per-suite timings.
            cases = list(suite.iter("testcase")) if executed_only else suite.findall("testcase")
            if executed_only:
                cases = [case for case in cases if case.find("skipped") is None]
            if not cases:
                if not executed_only:
                    record(label, int(suite_ms or 0), suite_failed)
                continue
            # Bun reports a file's elapsed time separately from its overlapping cases.
            if (suite_ms is not None and label and label.endswith(TEST_SUFFIXES)
                    and all((normalize(case.get("file")) or label) == label for case in cases)):
                record(label, round(suite_ms), suite_failed or any(case_failed(case) for case in cases))
                continue
            for case in cases:
                record(normalize(case.get("file")) or label, int(elapsed_ms(case.get("time")) or 0),
                       suite_failed or case_failed(case))
    return files


def cmd_timings(tiers_path: Path, junit_dir: Path, out: Path) -> int:
    tiers = load_tiers(tiers_path)
    files = parse_junit_files(junit_dir)
    payload = {
        "version": 1,
        "tiers_commit": tiers["source"]["commit"],
        "files": {path: files[path] for path in sorted(files)},
    }
    out.write_text(json.dumps(payload, indent=2) + "\n")
    failed = sum(1 for entry in files.values() if entry["rc"] != 0)
    print(f"wrote {out}: {len(files)} files, {failed} failed")
    return 0


LONG_AFTER_MS = 10_000


def timing_findings(junit_dir: Path, tiers: dict) -> tuple[list[tuple[str, str, int | None, int]], dict[str, dict[str, int]]]:
    files = parse_junit_files(junit_dir)
    measured = tiers.get("measured_ms", {})
    findings: list[tuple[str, str, int | None, int]] = []
    for path, entry in sorted(files.items()):
        actual = int(entry["ms"])
        recorded = measured.get(path)
        if recorded is None:
            findings.append(("UNMEASURED", path, None, actual))
            continue
        recorded = int(recorded)
        if recorded == 0 and actual == 0:
            continue
        if recorded == 0 or actual == 0 or actual > 2 * recorded or recorded > 2 * actual:
            findings.append(("DRIFT", path, recorded, actual))
    return findings, files


def format_timing_findings(findings: list[tuple[str, str, int | None, int]]) -> list[str]:
    lines: list[str] = []
    for kind, path, recorded, actual in findings:
        if kind == "UNMEASURED":
            lines.append(f"UNMEASURED {path} actual_ms={actual}")
        else:
            lines.append(f"DRIFT {path} measured_ms={recorded} actual_ms={actual}")
    return lines


def cmd_timing_audit(tiers_path: Path, junit_dir: Path, summary: Path | None,
                     fail_on_unmeasured: bool, fail_on_drift: bool) -> int:
    tiers = load_tiers(tiers_path)
    findings, files = timing_findings(junit_dir, tiers)
    unmeasured = [row for row in findings if row[0] == "UNMEASURED"]
    drifted = [row for row in findings if row[0] == "DRIFT"]
    for line in format_timing_findings(findings):
        print(line)
    summary_lines = []
    if findings:
        summary_lines.append("### Tier timing audit findings\n")
        summary_lines.extend(f"- {line}" for line in format_timing_findings(findings))
    else:
        summary_lines.append(f"Tier timing audit: OK ({len(files)} files measured within 2x drift).\n")
    if summary is not None:
        with summary.open("a", encoding="utf-8") as handle:
            handle.write("\n".join(summary_lines) + "\n")
    print(f"timing audit: {len(files)} files, {len(unmeasured)} unmeasured, {len(drifted)} drift")
    if (fail_on_unmeasured and unmeasured) or (fail_on_drift and drifted):
        return 1
    return 0


def junit_digest(junit_dir: Path) -> str:
    digest = hashlib.sha256()
    for path in sorted(junit_dir.rglob("*.xml")):
        digest.update(path.relative_to(junit_dir).as_posix().encode("utf-8"))
        digest.update(b"\0")
        digest.update(path.read_bytes())
    return digest.hexdigest()


def tier_bytes(document: dict) -> bytes:
    return (json.dumps(document, sort_keys=True, indent=2, ensure_ascii=True) + "\n").encode()


def cmd_refresh_timings(tiers_path: Path, junit_dir: Path, source_commit: str, source_tree: str, force: bool) -> int:
    if not re.fullmatch(r"[0-9a-f]{40,64}", source_commit) or not re.fullmatch(r"[0-9a-f]{40,64}", source_tree):
        print("refresh-timings: --source-commit and --source-tree must be full commit/tree ids", file=sys.stderr)
        return 2
    tiers = load_tiers(tiers_path)
    findings, files = timing_findings(junit_dir, tiers)
    if not findings and not force:
        print(f"timing refresh: current ({len(files)} files, no drift)")
        return 0
    measured = {path: int(value) for path, value in tiers.get("measured_ms", {}).items()}
    updated = 0
    for path, entry in sorted(files.items()):
        if int(entry["rc"]) != 0:
            continue
        elapsed = int(entry["ms"])
        if measured.get(path) != elapsed:
            updated += 1
        measured[path] = elapsed
    document = {
        "version": 1,
        "threshold_ms": LONG_AFTER_MS,
        "source": {
            "commit": source_commit,
            "tree": source_tree,
            "verdict_sha256": junit_digest(junit_dir),
        },
        "measured_ms": measured,
        "long": sorted(path for path, elapsed in measured.items() if elapsed > LONG_AFTER_MS),
    }
    tiers_path.write_bytes(tier_bytes(document))
    print(f"timing refresh: {len(files)} files, {updated} updated, {len(document['long'])} long, findings={len(findings)}")
    return 0


def excluded(tiers: dict) -> dict[str, str]:
    """Tracked test files deliberately outside every hosted lane: glob -> reason.

    This is a decision, not a derived fact, so it lives here rather than in the generated tier manifest: that file is a
    timing projection with a checked digest, and a hand edit to it fails RELEASE_TIER_INVALID.
    # decision: tests/live/** has no hosted lane; reason: it is a live concatenation harness that targets a running
    # service, so CI cannot run it; who: GapGrill; when: 2026-12-14
    """
    del tiers  # the manifest is generated; the exclusion is not derived from it
    return {"tests/live/**": "live concatenation harness: it targets a running service, so no lane runs it"}


def is_excluded(path: str, globs: dict[str, str]) -> bool:
    return any(fnmatch.fnmatchcase(path, glob) for glob in globs)


def in_scope(path: str) -> bool:
    return (path.startswith(tuple(f"{root}/" for root in FAST_ROOTS))
            and path.endswith((".test.ts", ".test.tsx", ".test.js", ".spec.ts"))
            and (REPO / path).is_file())


def cmd_check(tiers_path: Path, junit_dir: Path) -> int:
    tiers = load_tiers(tiers_path)
    globs = excluded(tiers)
    seen = set(parse_junit_files(junit_dir))
    # The evidence requirement is what the lane runs, not a hand-kept list: every declared test file the fast gate does
    # not run must appear in a JUnit report the long lane produced, and a file the lane runs but never reports fails here.
    declared = sorted(set(discover(REPO, list(FAST_ROOTS)))
                      - {path for path in discover(REPO, []) if is_excluded(path, globs)})
    missing = sorted(path for path in declared if in_scope(path) and path not in seen)
    skipped = sorted(path for path in declared if not (REPO / path).is_file())
    outside = sorted(path for path in declared if (REPO / path).is_file() and not in_scope(path))
    left_out = sorted(path for path in declared if is_excluded(path, globs))
    for path in skipped:
        print(f"  skip (not on disk): {path}")
    for path in outside:
        print(f"  out of scope (no JUnit lane): {path}")
    for path in left_out:
        print(f"  excluded (declared): {path}")
    if missing:
        print("long entries with no JUnit evidence:")
        for path in missing:
            print(f"  missing: {path}")
        return 1
    print(f"long-tier coverage ok: {len(declared) - len(skipped) - len(outside) - len(left_out)} ran, "
          f"{len(skipped)} skipped, {len(outside)} out of scope, {len(left_out)} excluded")
    return 0


def coverage_problems(tiers: dict, fast_roots: list[str] | tuple[str, ...]) -> tuple[list[str], int, int, int]:
    """Every tracked test file must be run by a lane: the fast shards, what the long lane runs, or a declared exclusion.

    The lanes are root sets, not file lists: `git ls-files` is the probe, so a new test file is accounted for the day it
    is tracked and no list can go stale. Coverage is claimed only for roots the lane actually passes to its runner.
    """
    globs = excluded(tiers)
    long = set(tiers["long"])
    fast = set(discover(REPO, list(fast_roots)))
    pipeline_prefix = f"{PIPELINE_ROOT}/"
    pipeline_scheduled = PIPELINE_ROOT in LANE_ROOTS_RUN
    problems: list[str] = []
    short = 0
    declared_long = 0
    left_out = 0
    for path in sorted(discover(REPO, [])):
        if path in fast:
            # The fast roots are what both hosted lanes actually pass to their runner; the tier list only splits them.
            if path in long:
                declared_long += 1
            else:
                short += 1
        elif pipeline_scheduled and path.startswith(pipeline_prefix):
            declared_long += 1
        elif is_excluded(path, globs):
            left_out += 1
        else:
            problems.append(f"UNCOVERED {path}")
    # A long-tier entry outside every lane root is a classification, not a run: name it, because it reads as covered.
    # Shell and Python suites are a different runner's population, so this accounting is about bun test files only.
    in_long_only = sorted(path for path in long
                          if path.endswith(TEST_SUFFIXES) and path not in fast
                          and not (pipeline_scheduled and path.startswith(pipeline_prefix)) and not is_excluded(path, globs))
    for path in in_long_only:
        if f"UNCOVERED {path}" not in problems:
            problems.append(f"UNCOVERED {path} (listed in long, but no lane runs its root)")
    return problems, short, declared_long, left_out


def cmd_lane_roots() -> int:
    """Print the roots the long lane runs, so the workflow asks for them instead of copying a list that can go stale."""
    for root in LANE_ROOTS_RUN:
        print(root)
    return 0


PR_LONG_PRODUCT_ROOTS = ("src/", "scripts/", "extensions/")
PR_LONG_SHARD_TARGET_MS = 250_000
PR_LONG_MAX_SHARDS = 3
PR_LONG_PATH_RE = re.compile(
    r"(?<![A-Za-z0-9_.-])((?:src|scripts|extensions)/[A-Za-z0-9_./-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|sh|json))")
PR_LONG_IMPORT_RE = re.compile(r"""(?:from\s+|import\s*\(?\s*)["']([^"']+)["']""")
PR_LONG_PY_IMPORT_RE = re.compile(
    r"^\s*(?:from\s+([A-Za-z_][\w.]*)\s+import\b|import\s+([A-Za-z_][\w.]*(?:\s*,\s*[A-Za-z_][\w.]*)*))", re.M)


def tracked_paths(root: Path) -> set[str]:
    result = run_bounded(["git", "ls-files", "-z", "--"], cwd=root, timeout=60)
    if result.outcome != "OK" or result.returncode != 0:
        raise RuntimeError(f"git ls-files failed in {root}")
    return {path for path in result.text("stdout").split("\0") if path}


def resolve_product_import(tracked: set[str], test: str, specifier: str) -> str | None:
    if not specifier.startswith("."):
        return None
    base = Path(test).parent / specifier
    candidates = [str(base), *(str(base) + ext for ext in (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json"))]
    for candidate in candidates:
        normalized = os.path.normpath(candidate).replace(os.sep, "/")
        if normalized in tracked and normalized.startswith(PR_LONG_PRODUCT_ROOTS):
            return normalized
    return None


def python_import_targets(root: Path, tracked: set[str], rel: str) -> set[str]:
    try:
        text = (root / rel).read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return set()
    found: set[str] = set()
    for match in PR_LONG_PY_IMPORT_RE.finditer(text):
        modules = [match.group(1)] if match.group(1) else re.findall(r"[A-Za-z_][\w.]*", match.group(2))
        for module in modules:
            if not module:
                continue
            top = module.split(".")[0]
            for candidate in (f"scripts/{top}.py", f"{Path(rel).parent}/{top}.py"):
                normalized = os.path.normpath(candidate).replace(os.sep, "/")
                if normalized in tracked and normalized.startswith(PR_LONG_PRODUCT_ROOTS):
                    found.add(normalized)
    return found


def pr_long_subjects(root: Path, tracked: set[str], test: str) -> set[str]:
    """Direct product subjects of one long test: imports, named paths, same-stem source and Python imports."""
    try:
        text = (root / test).read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return {test}
    subjects = {test}
    for match in PR_LONG_IMPORT_RE.finditer(text):
        target = resolve_product_import(tracked, test, match.group(1))
        if target:
            subjects.add(target)
    for match in PR_LONG_PATH_RE.finditer(text):
        target = match.group(1).rstrip(".,;")
        if target in tracked:
            subjects.add(target)
    stem = re.sub(r"[._](?:test|spec)\.[^.]+$", "", Path(test).name)
    for directory, extensions in (("scripts", (".sh", ".py", ".ts")), ("src", (".ts", ".tsx", ".js")), ("extensions", (".ts",))):
        for extension in extensions:
            candidate = f"{directory}/{stem}{extension}"
            if candidate in tracked:
                subjects.add(candidate)
    queue = [path for path in subjects if path.endswith(".py") and path.startswith(PR_LONG_PRODUCT_ROOTS)]
    seen: set[str] = set()
    while queue:
        path = queue.pop()
        if path in seen:
            continue
        seen.add(path)
        for target in python_import_targets(root, tracked, path):
            if target not in subjects:
                subjects.add(target)
                queue.append(target)
    return subjects


def pr_long_selection(root: Path, changed: list[str], tiers_path: Path = DEFAULT_TIERS) -> dict[str, list[str]]:
    changed_set = {path.removeprefix("./") for path in changed if path}
    if not changed_set:
        return {}
    tracked = tracked_paths(root)
    tiers = load_tiers(tiers_path)
    lane_prefixes = tuple(f"{lane}/" for lane in LANE_ROOTS_RUN)
    # tests/cli and tests/fleet-guard short tests already run in fast-tests; the manifest's
    # long list is their long complement. The long-only roots (tests/pipeline) are not in
    # fast-tests at all, so every tracked Bun test there is a long-lane test even when the
    # timing manifest does not list it.
    long_only_prefixes = tuple(f"{lane}/" for lane in LANE_ROOTS_RUN if lane not in FAST_ROOTS)
    candidates = {
        path for path in tiers.get("long", [])
        if path in tracked and path.endswith(TEST_SUFFIXES)
        and path.startswith(lane_prefixes) and (root / path).is_file()
    }
    candidates.update(
        path for path in tracked
        if path.startswith(long_only_prefixes) and path.endswith(TEST_SUFFIXES)
        and (root / path).is_file())
    selected: dict[str, list[str]] = {}
    for test in sorted(candidates):
        hits = sorted(pr_long_subjects(root, tracked, test) & changed_set)
        if hits:
            selected[test] = hits
    return selected


def pr_long_plan(selection: dict[str, list[str]], tiers_path: Path = DEFAULT_TIERS) -> dict:
    """Split selected long tests onto one to three machines; only a >250s selection gets extra machines."""
    tiers = load_tiers(tiers_path)
    measured = tiers.get("measured_ms", {})
    default_weight = int(tiers.get("threshold_ms", 10000))
    weights = {test: int(measured.get(test, default_weight)) for test in selection}
    total_ms = sum(weights.values())
    if not selection:
        shard_count = 0
    elif total_ms <= PR_LONG_SHARD_TARGET_MS:
        shard_count = 1
    else:
        shard_count = min(PR_LONG_MAX_SHARDS, max(2, math.ceil(total_ms / PR_LONG_SHARD_TARGET_MS)))
        shard_count = min(shard_count, len(selection))
    shards = partition(weights, shard_count) if shard_count else []
    return {
        "tests": sorted(selection),
        "seconds": round(total_ms / 1000, 1),
        "shards": [
            {"index": index, "tests": sorted(shard), "seconds": round(sum(weights[test] for test in shard) / 1000, 1)}
            for index, shard in enumerate(shards)
        ],
    }


def git_changed_paths(root: Path, base: str, head: str) -> list[str]:
    result = run_bounded(["git", "diff", "--name-only", "--no-renames", "-z", base, head], cwd=root, timeout=60)
    if result.outcome != "OK" or result.returncode != 0:
        raise RuntimeError(f"git diff {base} {head} failed in {root}")
    return [path for path in result.text("stdout").split("\0") if path]


def cmd_pr_long(tiers_path: Path, root: Path, *, base: str | None, head: str | None,
                changed_files: list[str], as_json: bool, as_plan: bool = False) -> int:
    changed = list(changed_files)
    if not changed:
        if not base or not head:
            print("pr-long: --base and --head or at least one --changed-file is required", file=sys.stderr)
            return 2
        changed = git_changed_paths(root, base, head)
    selection = pr_long_selection(root, changed, tiers_path)
    if as_plan:
        print(json.dumps(pr_long_plan(selection, tiers_path), separators=(",", ":")))
        return 0
    for test, hits in sorted(selection.items()):
        print(f"pr-long: {test} <- {', '.join(hits)}", file=sys.stderr)
    if as_json:
        print(json.dumps(sorted(selection), separators=(",", ":")))
    else:
        for test in sorted(selection):
            print(test)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    tier_parent = argparse.ArgumentParser(add_help=False)
    tier_parent.add_argument("--tiers", type=Path, default=DEFAULT_TIERS)
    sub = parser.add_subparsers(dest="mode", required=True)
    shard_cmd = sub.add_parser("shard", parents=[tier_parent])
    shard_cmd.add_argument("--shard", type=int, required=True)
    shard_cmd.add_argument("--shards", type=int, required=True)
    shard_cmd.add_argument("--roots", nargs="+", default=["tests/cli", "tests/fleet-guard"])
    cover_cmd = sub.add_parser("fast-cover", parents=[tier_parent])
    cover_cmd.add_argument("--shards", type=int, help="expected fast matrix size (default: use ci.yml)")
    cover_cmd.add_argument("--roots", nargs="+", default=["tests/cli", "tests/fleet-guard"])
    cover_cmd.add_argument("--strict-coverage", action="store_true", help="fail on uncovered test files")
    cover_cmd.add_argument("--pipeline-junit-dir", type=Path,
                           help="judge only tests/pipeline coverage against actual long-lane JUnit")
    timings_cmd = sub.add_parser("timings", parents=[tier_parent])
    timings_cmd.add_argument("--junit-dir", type=Path, required=True)
    timings_cmd.add_argument("--out", type=Path, required=True)
    audit_cmd = sub.add_parser("timing-audit", parents=[tier_parent])
    audit_cmd.add_argument("--junit-dir", type=Path, required=True)
    audit_cmd.add_argument("--summary", type=Path)
    audit_cmd.add_argument("--fail-on-unmeasured", action="store_true")
    audit_cmd.add_argument("--fail-on-drift", action="store_true")
    refresh_cmd = sub.add_parser("refresh-timings", parents=[tier_parent])
    refresh_cmd.add_argument("--junit-dir", type=Path, required=True)
    refresh_cmd.add_argument("--source-commit", required=True)
    refresh_cmd.add_argument("--source-tree", required=True)
    refresh_cmd.add_argument("--force", action="store_true")
    check_cmd = sub.add_parser("check", parents=[tier_parent])
    check_cmd.add_argument("--junit-dir", type=Path, required=True)
    plan_fast_cmd = sub.add_parser("plan-fast", parents=[tier_parent])
    plan_fast_cmd.add_argument("--root", type=Path, default=REPO)
    plan_fast_cmd.add_argument("--shards", type=int, required=True)
    plan_fast_cmd.add_argument("--junit-dir", type=Path)
    plan_fast_cmd.add_argument("--out", type=Path, required=True)
    plan_shard_cmd = sub.add_parser("plan-shard")
    plan_shard_cmd.add_argument("--plan", type=Path, required=True)
    plan_shard_cmd.add_argument("--shard", type=int, required=True)
    pr_long_cmd = sub.add_parser("pr-long", parents=[tier_parent])
    pr_long_cmd.add_argument("--root", type=Path, default=REPO)
    pr_long_cmd.add_argument("--base")
    pr_long_cmd.add_argument("--head")
    pr_long_cmd.add_argument("--changed-file", action="append", default=[])
    pr_long_cmd.add_argument("--json", action="store_true")
    pr_long_cmd.add_argument("--plan", action="store_true", help="emit the weighted shard plan JSON")
    sub.add_parser("lane-roots", help="print the roots the long lane runs")
    args = parser.parse_args(argv)
    if args.mode == "lane-roots":
        return cmd_lane_roots()
    if args.mode == "shard":
        return cmd_shard(args.tiers, args.shard, args.shards, args.roots)
    if args.mode == "fast-cover":
        if args.shards is None and args.pipeline_junit_dir is None:
            cover_cmd.error("--shards is required without --pipeline-junit-dir")
        return cmd_fast_cover(args.tiers, args.shards, args.roots, args.strict_coverage, args.pipeline_junit_dir)
    if args.mode == "timings":
        return cmd_timings(args.tiers, args.junit_dir, args.out)
    if args.mode == "plan-fast":
        return cmd_plan_fast(args.root, args.tiers, args.shards, args.junit_dir, args.out)
    if args.mode == "plan-shard":
        return cmd_plan_shard(args.plan, args.shard)
    if args.mode == "pr-long":
        return cmd_pr_long(args.tiers, args.root.resolve(), base=args.base, head=args.head,
                           changed_files=args.changed_file, as_json=args.json, as_plan=args.plan)
    if args.mode == "timing-audit":
        return cmd_timing_audit(args.tiers, args.junit_dir, args.summary, args.fail_on_unmeasured, args.fail_on_drift)
    if args.mode == "refresh-timings":
        return cmd_refresh_timings(args.tiers, args.junit_dir, args.source_commit, args.source_tree, args.force)
    return cmd_check(args.tiers, args.junit_dir)


if __name__ == "__main__":
    sys.exit(main())

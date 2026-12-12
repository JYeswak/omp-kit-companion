#!/usr/bin/env python3
"""beadstory selftest: every slice against a fixture whose answer is known, each paired with a plant.

Run: python3 tests/beadstory/selftest.py [scratch-dir]
Exit: 0 every assertion held; 1 a check failed, including a planted negative that passed.

Each positive check has a sibling that must stay silent (a plant). A slice that answers the plant
positively is blind, and this file fails rather than reporting green.
"""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
SCRIPTS = REPO / "scripts" / "beadstory"
sys.path.insert(0, str(HERE))

import fixture  # noqa: E402

FAILURES: list[str] = []


def check(name: str, condition: bool) -> None:
    print(("PASS " if condition else "FAIL ") + name)
    if not condition:
        FAILURES.append(name)


def run(script: str, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, str(SCRIPTS / script), *args], capture_output=True, text=True)


def read_jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def main() -> int:
    work = Path(sys.argv[1]) if len(sys.argv) > 1 else REPO / "var/agent-tmp/beadstory-selftest"
    work = work.resolve()
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(parents=True)
    stamps = fixture.build(work)

    story = work / "story.jsonl"
    found = run("extract.py", "--repo", str(work), "--out", str(story), "--json")
    check("extract exits 0", found.returncode == 0)
    rows = read_jsonl(story)
    by_id = {row["id"]: row for row in rows}
    check("extract wrote every bead", {"bead-c1", "bead-c2", "bead-c3", "bead-intro"} <= set(by_id))
    check("extract linked the fix commit to its bead",
          [commit["sha"] for commit in by_id["bead-c3"]["commits"]] == [stamps["c3"]])
    check("extract kept file lists on commits",
          [commit["files"] for commit in by_id["bead-c2"]["commits"]] == [["src/b.ts"]])
    check("extract kept the last trailer line of a message",
          [commit["sha"] for commit in by_id["bead-intro"]["commits"]] == [stamps["c4"]])
    planted = run("extract.py", "--repo", str(work), "--beads", str(work / "missing.jsonl"), "--out", str(story))
    check("PLANT extract refuses a missing bead file", planted.returncode == 2)

    found = run("signals.py", "--story", str(story), "--out", str(work / "signals.jsonl"), "--json")
    check("signals exits 0", found.returncode == 0)
    flags = read_jsonl(work / "signals.jsonl")
    names = {(row["artifact"], row["signal"]) for row in flags}
    check("signals flags bead-c3 as rework", ("bead:bead-c3", "rework") in names)
    check("signals finds the supersede edge", ("bead:bead-intro", "supersede") in names)
    check("PLANT signals leaves bead-c1 and bead-c2 clean",
          not any(artifact in {"bead:bead-c1", "bead:bead-c2"} for artifact, _ in names))

    evaluate = run("precursors.py", "--repo", str(work), "--story", str(story),
                   "--signals", str(work / "signals.jsonl"), "--evaluate", "--json")
    check("precursors exits 0", evaluate.returncode == 0)
    report = json.loads(evaluate.stdout)
    check("precursors scored the rework", report["scored"] >= 1)
    check("precursors excludes the defect's own commits from the answer",
          all(not row["gold_is_own_commit"] for row in report["rows"]))
    check("the oracle names the earlier bead's commit",
          all(row["gold"] == stamps["c1"][:12] for row in report["rows"] if row["defect"] == "bead-c3"))
    check("PLANT a supersede-only bead is not scored as a rework", 
          all(row["defect"] == "bead-c3" for row in report["rows"]))
    check("precursors graph ranker finds the introducing commit at rank 1",
          report["graph"]["recall@1"] == 1.0)
    check("PLANT the text-only ranker does not beat the graph ranker on this fixture",
          report["text"]["recall@1"] <= report["graph"]["recall@1"])

    arc = run("precursors.py", "--repo", str(work), "--story", str(story),
              "--signals", str(work / "signals.jsonl"), "--arc")
    check("arc exits 0", arc.returncode == 0)
    arc_report = json.loads(arc.stdout)
    check("arc counts every bead", arc_report["counts"]["beads"] == 4)
    check("arc names the rework family", [row["family"] for row in arc_report["families"]] == ["bead-c3"])
    check("PLANT arc drops a supersede whose target is not a bead id", arc_report["supersede_edges"] == [])

    explain = run("precursors.py", "--repo", str(work), "--story", str(story),
                  "--signals", str(work / "signals.jsonl"), "--explain", "bead-c3", "--json")
    check("explain exits 0", explain.returncode == 0)
    payload = json.loads(explain.stdout)
    check("explain surfaces the introducing commit",
          any(row["artifact"].endswith(stamps["c1"]) for row in payload["graph"]))
    absent = run("precursors.py", "--repo", str(work), "--story", str(story),
                 "--signals", str(work / "signals.jsonl"), "--explain", "not-a-bead", "--json")
    check("PLANT explain refuses an unknown artifact", absent.returncode == 2)

    started = time.perf_counter()
    run("extract.py", "--repo", str(work), "--out", str(story), "--json")
    elapsed = time.perf_counter() - started
    check(f"extract on the fixture finishes in under 2 s ({elapsed:.3f}s)", elapsed < 2.0)

    print(f"\n{len(FAILURES)} failure(s)")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    raise SystemExit(main())

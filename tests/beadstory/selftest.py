#!/usr/bin/env python3
"""beadstory selftest: every slice against a fixture whose answer is known, each paired with a plant.

Run: python3 tests/beadstory/selftest.py [scratch-dir]
Exit: 0 every assertion held; 1 a check failed, including a planted negative that passed.

Each positive check has a sibling that must stay silent (a plant). A slice that answers the plant
positively is blind, and this file fails rather than reporting green.
"""
from __future__ import annotations

import json
import math
import shutil
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
SCRIPTS = REPO / "scripts" / "beadstory"
sys.path.insert(0, str(HERE))

import fixture  # noqa: E402
import bounded  # noqa: E402

FAILURES: list[str] = []


def check(name: str, condition: bool) -> None:
    print(("PASS " if condition else "FAIL ") + name)
    if not condition:
        FAILURES.append(name)


def run(script: str, *args: str):
    return bounded.run([sys.executable, str(SCRIPTS / script), *args], timeout=900)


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
    check("precursors answers from prior work only",
          all(row["rank"] is None or row["rank"] >= 1 for row in report["rows"]))
    check("the oracle names the earlier bead's commit",
          all(row["gold"] == stamps["c1"][:12] for row in report["rows"] if row["defect"] == "bead-c3"))
    # The intent is that a bead whose only relation to the arc is a supersede sentence is not a defect. Saying
    # "bead-intro is absent" states that; "only bead-c3 is present" also forbade every other real defect.
    check("PLANT a supersede-only bead is not scored as a rework",
          "bead-intro" not in {row["defect"] for row in report["rows"]})
    check("PLANT the honest hybrid ranker does not score the leaky graph leg", "graph" not in report)
    check("hybrid finds the introducing commit on the fixture", report["hybrid"]["recall@1"] == 1.0)

    arc = run("precursors.py", "--repo", str(work), "--story", str(story),
              "--signals", str(work / "signals.jsonl"), "--arc")
    check("arc exits 0", arc.returncode == 0)
    arc_report = json.loads(arc.stdout)
    check("arc counts every bead", arc_report["counts"]["beads"] == 32)
    check("arc names the rework families",
          [row["family"] for row in arc_report["families"]]
          == ["bead-c3", "bead-d2", "bead-dj", "bead-fam", "bead-hf", "bead-later", "bead-m1", "bead-two"])
    # hidden_failure must need BOTH the masking keyword and a corrective commit on the same files: `bead-hf`
    # has the fix and fires, `bead-nf` only mentions the word and must not. Firing on the bare keyword put 90
    # of 117 signals on beads with no commits at all.
    hidden = {row["artifact"] for row in flags if row["signal"] == "hidden_failure"}
    check("PLANT hidden_failure needs a corrective commit, not just the keyword",
          hidden == {"bead:bead-hf"})
    # The same-files half of the rule. `bead-dj` carries the masking keyword and has a corrective commit, but
    # that commit touches a file the bead never changed. The check used to be `not paths or ...`, which is true
    # whenever the story writes no top-level `paths` field - the shape `extract.py` actually produces - so a
    # corrective commit on unrelated files fired. `touches = True` passed the whole suite before this row.
    check("PLANT hidden_failure needs the corrective commit on the SAME files",
          "bead:bead-dj" not in hidden and hidden == {"bead:bead-hf"})
    # A LATER non-corrective touch on the fix-only path must not retroactively satisfy the overlap. Unioning
    # every non-corrective commit made `bead-later` fire; only commits that precede the fix may count.
    check("PLANT a later chore on the fix-only path does not satisfy the overlap",
          "bead:bead-later" not in hidden and hidden == {"bead:bead-hf"})
    check("PLANT arc drops a supersede whose target is not a bead id", arc_report["supersede_edges"] == [])
    # The old field was named `beads` but counted only REWORKED members, so `ompkit-1ra0d` read as a 177-bead
    # family when it has 346. These assertions pin the two numbers apart on the one fixture family where they
    # differ, so reintroducing the old counting fails them instead of passing quietly.
    fam = {row["family"]: row for row in arc_report["families"]}["bead-fam"]
    check("PLANT a family's `members` is its true size, not its reworked count",
          fam["members"] == 3 and fam["reworked_beads"] == 1)
    two = {row["family"]: row for row in arc_report["families"]}["bead-two"]
    check("PLANT a second family keeps members and reworked apart", two["members"] == 2 and two["reworked_beads"] == 1)
    check("arc states the rework denominator rather than leaving it to the reader",
arc_report["counts"]["beads_with_commits"] == 30
          and arc_report["counts"]["rework_rate_of_commit_beads"] == 0.2667)
    # An empty edge list must not read as "no supersession exists": the candidate count says one was proposed.
    check("PLANT a dropped supersede candidate is counted, so an empty edge list is not mistaken for none",
          arc_report["supersede_candidates"] == 1 and arc_report["supersede_edges"] == [])
    # The counts said a family reworked; they never said WHAT kept being fixed. A consumer could only learn
    # that by reading git by hand. The row now carries the corrective subjects, joined from the signal's shas
    # (12-char, truncated) to the commits nested in the story.
    check("PLANT a rework family names the corrective work, not just its count",
          any("repair the family file" in s for s in fam.get("top_corrective_subjects") or []))
    # An undotted bead is grouped under its own id, which is deliberate, but calling that a family contradicted
    # `extract --for` reporting `family: null` for the same id. The row must say it is one bead.
    single = {row["family"]: row for row in arc_report["families"]}["bead-c3"]
    check("PLANT a single-bead group says so instead of implying a family", single.get("single_bead") is True)
    check("PLANT a real family is not marked single", "single_bead" not in fam)
    # The tracker writes no parent_id, so the story's `parent` used to be null for every bead: a consumer
    # could not tell "no parent" from "not implemented". It is now derived from the id, and an undotted bead
    # must still report no parent rather than a fabricated one.
    check("PLANT a dotted bead's parent is derived from its id, not left null",
          by_id["bead-fam.1"].get("parent") == "bead-fam")
    check("PLANT an undotted bead reports no parent rather than a fabricated one",
          by_id["bead-fam"].get("parent") is None)

    # ARCMINE1 rework: the three leaks the reviewer found, each with a plant.
    sys.path.insert(0, str(SCRIPTS))
    import precursors  # noqa: E402
    defect_bead = by_id["bead-c3"]
    # Structural, not lexical: two artifacts identical except for their commits must have identical filing
    # bags, and the corpus bag must differ. That is the leak the reviewer named, stated exactly.
    bare = {"id": "x", "title": "a title", "description": "a description", "labels": [], "commits": []}
    with_fix = dict(bare, commits=[{"sha": "a" * 40, "subject": "fix(secret): the answer word", "files": ["src/answer.ts"]}])
    check("PLANT the filing query cannot see the fixing commit's subject or files",
          precursors.filing_terms(bare) == precursors.filing_terms(with_fix))
    check("the corpus query does see it, so the two are not the same bag",
          "repair" in precursors.terms(defect_bead))
    check("PLANT the evaluated graph leg uses only paths the bead names, never the fix's files",
          precursors.described_paths({"title": "no path here", "description": "plain words",
                                      "commits": [{"files": ["src/a.ts"]}]}, {"src/a.ts"}) == set())
    check("PLANT described paths resolve only to paths the repository has",
          precursors.described_paths({"title": "see src/a.ts and and/or", "description": "x"}, {"src/a.ts"}) == {"src/a.ts"})
    temporal = precursors.TemporalIndex(rows)
    temporal.advance(precursors.when(defect_bead["at"]))
    check("PLANT cutoff statistics exclude the defect's own and later artifacts",
          all(entry["id"] != "bead-c3" for entry in temporal.entries[:temporal.count]))
    report_digest = report.get("cohort_sha256", "")
    check("the cohort is pinned by a digest", isinstance(report_digest, str) and len(report_digest) == 32)

    # WAVE 5, corrected. The earlier version recomputed the weighting formula beside the implementation and
    # asserted on its own arithmetic, so a `graph_rank` that voted uniform would still have passed it - a plant
    # that cannot fail on the bug it exists to catch. These go through `graph_rank` and read its scores.
    #
    # one posting in src/rare.ts, three in src/popular.ts, so the two weightings must disagree.
    def seeded(**kwargs):
        index = precursors.TemporalIndex(rows, **kwargs)
        index.files["src/rare.ts"] = [0]
        index.files["src/popular.ts"] = [1, 2, 3]
        return index

    uniform_index = seeded()
    uniform_scores = {entry["id"]: score for score, entry, _ in
                      uniform_index.graph_rank({"src/rare.ts", "src/popular.ts"}, 5)}
    entry_ids = [entry["id"] for entry in uniform_index.entries]
    check("PLANT the DEFAULT path leg votes equal counts: one posting ties a popular path's posting",
          abs(uniform_scores[entry_ids[0]] - uniform_scores[entry_ids[1]]) < 1e-9)

    rare_index = seeded(rarity=True)
    rare_scores = {entry["id"]: score for score, entry, _ in
                   rare_index.graph_rank({"src/rare.ts", "src/popular.ts"}, 5)}
    check("PLANT rarity, when opted in, weights the single-posting path strictly above the popular one",
          rare_scores[entry_ids[0]] > rare_scores[entry_ids[1]])

    explain = run("precursors.py", "--repo", str(work), "--story", str(story),
                  "--signals", str(work / "signals.jsonl"), "--explain", "bead-c3", "--json")
    check("explain exits 0", explain.returncode == 0)
    payload = json.loads(explain.stdout)
    check("explain surfaces the introducing commit",
          any(row["artifact"].endswith(stamps["c1"]) for row in payload["graph"]))
    absent = run("precursors.py", "--repo", str(work), "--story", str(story),
                 "--signals", str(work / "signals.jsonl"), "--explain", "not-a-bead", "--json")
    check("PLANT explain refuses an unknown artifact", absent.returncode == 2)

    # ARCMINE1 rework: a failed or timed-out child must fail the stage loudly, not read as empty output.
    import bounded  # noqa: E402
    try:
        bounded.checked(["git", "-C", str(work / "not-a-repo"), "log", "--format=%H"], timeout=30)
        check("PLANT a non-repository path fails loudly", False)
    except bounded.ChildFailed:
        check("PLANT a non-repository path fails loudly", True)
    # The bound follows the plant's own child, which sleeps 30 s; a sub-second deadline is the only thing
    # that lets this test finish. It never bounds product work.
    bound = 0.3
    try:
        bounded.checked([sys.executable, "-c", "import time; time.sleep(30)"], timeout=bound)
        check("PLANT a forced timeout fails loudly instead of returning empty output", False)
    except bounded.ChildFailed as error:
        check("PLANT a forced timeout fails loudly instead of returning empty output", "TIMEOUT" in str(error))
    # A child that traps SIGTERM and exits 0 during a timeout must still fail: outcome, not rc, is the truth.
    # The same bound on the same throwaway child, which traps SIGTERM and would otherwise run its 30 s sleep.
    try:
        bounded.checked([sys.executable, "-c",
                         "import os,signal,time; signal.signal(signal.SIGTERM, lambda *a: os._exit(0)); time.sleep(30)"],
                        timeout=bound + 0.1)
        check("PLANT a child that exits 0 on SIGTERM during a timeout fails loudly", False)
    except bounded.ChildFailed as error:
        check("PLANT a child that exits 0 on SIGTERM during a timeout fails loudly", "TIMEOUT" in str(error))
    # Output past the cap is a prefix, not an answer: it must be refused rather than silently clipped.
    try:
        bounded.checked([sys.executable, "-c", "print('x' * 200000)"], timeout=60, cap_bytes=1024)
        check("PLANT truncated output is refused, not accepted as a short answer", False)
    except bounded.ChildFailed as error:
        check("PLANT truncated output is refused, not accepted as a short answer", "truncated" in str(error))
    # And the stage itself exits non-zero on the same condition, rather than printing a zero score.
    broken = run("precursors.py", "--repo", str(work / "not-a-repo"), "--story", str(story),
                 "--signals", str(work / "signals.jsonl"), "--evaluate", "--json")
    check("PLANT the evaluation stage exits non-zero when a child fails", broken.returncode != 0)

    # ARCVELOCITY1: the evaluation used to rebuild a whole-vocabulary idf table on every advance (60M
    # logarithms a round, most of the wall time). Computing it for the query's own terms is only safe if it
    # is EXACTLY the same statistic, and only fast if nothing stale survives an advance. Both halves are
    # pinned here: the score is recomputed from the formula, and it must move when the corpus grows.
    def artifact(name: str, at: str, body: str) -> dict:
        return {"kind": "bead", "id": name, "at": at, "title": body, "description": "", "labels": [], "commits": []}

    corpus = [artifact("a1", "2026-01-01T00:00:00+00:00", "zebra"), artifact("a2", "2026-01-02T00:00:00+00:00", "common")]
    corpus.extend(artifact(f"f{index:02d}", f"2026-01-05T00:{index:02d}:00+00:00", "common") for index in range(48))
    small = precursors.TemporalIndex(corpus)
    small.advance(precursors.when("2026-01-03T00:00:00+00:00"))
    first = small.rank(precursors.Counter({"zebra": 1}), 1)[0][0]
    # One document carries "zebra" of the two in the corpus, each of length one: the formula is exact here.
    k1, b = precursors.K1, precursors.B
    idf = math.log(1 + (2 - 1 + 0.5) / (1 + 0.5))
    expected = idf * 1 * 1 * (k1 + 1) / (1 + k1 * (1 - b + b * 1 / 1))
    check(f"the query-term idf equals the BM25 formula ({first:.6f} vs {expected:.6f})", abs(first - expected) < 1e-9)
    small.advance(precursors.when("2026-12-31T00:00:00+00:00"))
    # Recompute from the grown corpus, so the expectation cannot be satisfied by a table frozen earlier.
    grown_total = small.count
    grown_idf = math.log(1 + (grown_total - 1 + 0.5) / (1 + 0.5))
    grown_average = small.total_length / grown_total
    grown_length = next(small.lengths[index] for index, artifact_ in enumerate(small.entries) if artifact_["id"] == "a1")
    grown_norm = 1 - b + b * grown_length / grown_average
    grown_expected = grown_idf * 1 * 1 * (k1 + 1) / (1 + k1 * grown_norm)
    grown = small.rank(precursors.Counter({"zebra": 1}), 1)[0][0]
    check(f"PLANT the score follows the grown corpus, not a cached table ({grown:.6f} vs {grown_expected:.6f})",
          abs(grown - grown_expected) < 1e-9)
    check("PLANT the same term scores higher once the corpus around it grows",
          grown > first + 1e-9)

    # PLANT: a cited suffix that several real paths end with must resolve the same way in every process, not
    # to whichever the string hash yields first. Two processes, two hash seeds, same answer.
    probe = ("import sys; sys.path.insert(0, %r); import precursors as P; "
             "print(sorted(P.described_paths({'title': 'see references/foundations.md', 'description': ''}, "
             "{'skills/a/references/foundations.md', 'skills/b/references/foundations.md', "
             "'skills/c/references/foundations.md'})))" % str(SCRIPTS))
    answers = set()
    for seed in ("0", "1", "12345"):
        # The kit's own bounded runner: a bare subprocess.run has no deadline and inherits stdin.
        got = bounded.run([sys.executable, "-c", probe], timeout=120,
                          env={"PYTHONHASHSEED": seed, "PATH": "/usr/bin:/bin"})
        answers.add(bounded.text(got).strip())
    check("PLANT an ambiguous cited suffix resolves to every real match, identically under any hash seed",
          len(answers) == 1 and "skills/a/references/foundations.md" in answers.pop())

    # ARCARD1: the umbrella wires the card, and it is deterministic byte-for-byte on the same inputs. A card
    # that varied between runs could not be cited in a bead, and a subcommand that is not wired is not a
    # product — both are cheap to check here.
    umbrella = REPO / "scripts" / "beadstory.py"
    first_card = bounded.run([sys.executable, str(umbrella), "brief", "--repo", str(work),
                              "--story", str(story), "--signals", str(work / "signals.jsonl"),
                              "--bead", "bead-c3", "--json"], timeout=300)
    second_card = bounded.run([sys.executable, str(umbrella), "brief", "--repo", str(work),
                               "--story", str(story), "--signals", str(work / "signals.jsonl"),
                               "--bead", "bead-c3", "--json"], timeout=300)
    check("PLANT the umbrella command serves the card",
          first_card.returncode == 0 and "beadstory.brief.v1" in bounded.text(first_card))
    check("PLANT the card is byte-identical across two runs", bounded.text(first_card) == bounded.text(second_card))
    no_target = bounded.run([sys.executable, str(umbrella), "brief", "--repo", str(work),
                             "--story", str(story), "--signals", str(work / "signals.jsonl")], timeout=300)
    check("PLANT brief without a bead or --measure refuses instead of printing nothing",
          no_target.returncode != 0)
    # `--measure` is corpus-wide and `--bead` names one bead. Together they used to print the corpus numbers
    # and ignore the bead, so two different beads produced identical output that a caller could read as a
    # per-bead rate. It must refuse and name the combination, not answer a question nobody asked.
    both = bounded.run([sys.executable, str(umbrella), "brief", "--repo", str(work),
                        "--story", str(story), "--signals", str(work / "signals.jsonl"),
                        "--bead", "bead-c3", "--measure"], timeout=300)
    # argparse writes the refusal to stderr, so the message is read from there; `bounded.text` is stdout only.
    check("PLANT --bead with --measure refuses rather than reporting the corpus under a bead's name",
          both.returncode != 0 and "--measure" in bounded.stderr_text(both))
    # The card ended every non-warning in one word, "no", which read the same whether the bead named no path
    # (so nothing was looked up), named paths with no earlier add, or had prior art that carried no warning.
    # On this repository 54% of cards were the first case. Each state must name itself.
    all_cards = bounded.run([sys.executable, str(umbrella), "brief", "--repo", str(work),
                             "--story", str(story), "--signals", str(work / "signals.jsonl"),
                             "--all"], timeout=300)
    text_all = bounded.text(all_cards)
    check("PLANT a bead that names no path says 'unknown', not 'no'",
          "WOULD HAVE WARNED: unknown -" in text_all)
    check("PLANT a bead whose paths have no earlier add says 'none found', not 'no'",
          "WOULD HAVE WARNED: none found -" in text_all)
    check("PLANT no card collapses the distinct null states into a bare 'no'",
          "WOULD HAVE WARNED: no\n" not in text_all)
    # `revert` is the loudest "this went wrong" the arc records and it used to reach only signals.jsonl, so a
    # reverted bead's card read as if nothing had happened. Assert it on the card, not on the raw signal file.
    # Visible, but NOT under "WOULD HAVE WARNED": a revert is derived from this bead's own commit after the
    # fact, so counting it as a prior-art warning conflated outcome with hindsight. Both halves are asserted
    # so the placement cannot drift back.
    check("PLANT a reverted bead's own outcome is visible on its card",
          "this bead's own outcome: revert" in text_all)
    check("PLANT a bead's own revert is not reported as a prior-art warning",
          "WOULD HAVE WARNED: revert" not in text_all)

    started = time.perf_counter()
    run("extract.py", "--repo", str(work), "--out", str(story), "--json")
    elapsed = time.perf_counter() - started
    check(f"extract on the fixture finishes in under 2 s ({elapsed:.3f}s)", elapsed < 2.0)

    # DEPARC1: the tracker's `discovered-from` edge is read; every other edge type is not. The fixture writes
    # both on purpose - bead-c3 says it was discovered from bead-c1, the bead whose commit introduced the file
    # it repairs, while bead-intro merely blocks on bead-c1. Asserting only the first would pass a leg that
    # read every edge type; asserting only the second would pass a leg that read none.
    evaluated = bounded.run([sys.executable, str(SCRIPTS / "precursors.py"), "--repo", str(work),
                             "--story", str(story), "--signals", str(work / "signals.jsonl"),
                             "--evaluate", "--json"], timeout=300)
    check("PLANT the arc evaluation runs on the fixture", evaluated.returncode == 0)
    verdict = {}
    for line in bounded.text(evaluated).splitlines():
        if line.startswith("{"):
            verdict = json.loads(line)
            break
    by_defect = {row["defect"]: row for row in verdict.get("rows", [])}
    check("PLANT a discovered-from edge reaches the commit that introduced the file",
          by_defect.get("bead-c3", {}).get("dep_hit") is True)
    # The control reads the story rather than the verdict: bead-intro carries the wrong edge type and has no
    # gold of its own, so it never reaches `rows` - an assertion on its verdict row would be vacuous.
    # This is the assertion that proves the FUSION and not merely the edge: bead-d2 names no path and shares no
    # term with the commit that introduced the file it repairs, so the path and text legs cannot reach it. With
    # the leg removed from the fusion this reads None; the plant was verified that way.
    check("PLANT a defect reachable only through the arc edge is retrieved first",
          by_defect.get("bead-d2", {}).get("hybrid_rank") == 1)
    check("PLANT the arc edge is carried on the bead that wrote it",
          by_id["bead-c3"].get("deps") == ["bead-c1"])
    check("PLANT a blocks edge is not carried into the story at all",
          by_id["bead-intro"].get("deps") == [])

    # REPLAYB1: a clean checkout has no .beads (the tracker is local state, here a symlink to the owning repo),
    # so `run` must be pointable at an explicit tracker file. Without this flag a reviewer can only replay where
    # a tracker happens to exist, and the acceptance is unverifiable exactly where it matters.
    #
    # The positive case moves the default out of the way, or a `run` that IGNORED --beads would still succeed by
    # falling back to <repo>/.beads/issues.jsonl - the plant would pass on the bug it exists to catch.
    umbrella = REPO / "scripts" / "beadstory.py"
    named = work / ".beads" / "tracker-named.jsonl"
    (work / ".beads" / "issues.jsonl").rename(named)
    try:
        named_state = work / "replay-named"
        named_run = bounded.run([sys.executable, str(umbrella), "run", "--repo", str(work),
                                 "--state", str(named_state), "--beads", str(named), "--json"], timeout=300)
        honored = named_run.returncode == 0 and (named_state / "story.jsonl").exists()
        honored = honored and len(read_jsonl(named_state / "story.jsonl")) >= 4
    finally:
        named.rename(work / ".beads" / "issues.jsonl")
    check("PLANT run reads the tracker named by --beads, with no default present to fall back to", honored)
    absent_state = work / "replay-absent"
    absent_run = bounded.run([sys.executable, str(umbrella), "run", "--repo", str(work),
                              "--state", str(absent_state), "--beads", str(work / "no-such-tracker.jsonl"),
                              "--json"], timeout=300)
    check("PLANT an explicit --beads that does not exist refuses instead of falling back to the repo default",
          absent_run.returncode != 0 and not (absent_state / "story.jsonl").exists())

    # EXTRACTONE1: the one-bead extraction surface. Both assertions exist because the first version of this
    # module had exactly these two bugs and neither was visible in its output.
    single = bounded.run([sys.executable, str(REPO / "scripts" / "beadstory" / "extract_one.py"),
                          "--repo", str(work), "--story", str(story),
                          "--signals", str(work / "signals.jsonl"), "--bead", "bead-c3", "--json"],
                         timeout=300)
    check("PLANT extract returns one bead's arc as JSON", single.returncode == 0)
    # `extract` said "nothing - no warning class on this bead's prior art" whether or not there was any prior
    # art to examine - the same conflation `brief` already separates. It now names the state; this asserts the
    # looked-up-and-empty case and that the old conflated sentence is gone.
    conflated = bounded.run([sys.executable, str(REPO / "scripts" / "beadstory" / "extract_one.py"),
                             "--repo", str(work), "--story", str(story),
                             "--signals", str(work / "signals.jsonl"), "--bead", "bead-c3"], timeout=300)
    conflated_text = bounded.text(conflated)
    # bead-c3 has prior art (c1 introduced src/a.ts), so this is the examined-and-clean state; the old sentence
    # claimed a warning verdict without saying whether anything had been examined at all.
    # All three states are asserted, because the defect was that one sentence covered all of them and a reader
    # could not tell which question had been answered. `brief` assertions do not protect `extract`.
    check("PLANT extract separates 'nothing was looked up' from 'looked up, nothing there'",
          "no - 1 prior artifact(s) examined" in conflated_text
          and "nothing - no warning class on this bead's prior art" not in conflated_text)

    def extract_text(bead: str) -> str:
        result = bounded.run([sys.executable, str(REPO / "scripts" / "beadstory" / "extract_one.py"),
                              "--repo", str(work), "--story", str(story),
                              "--signals", str(work / "signals.jsonl"), "--bead", bead], timeout=300)
        return bounded.text(result)

    check("PLANT extract says 'unknown' when the bead names no path",
          "unknown - this bead names no path, so nothing was looked up" in extract_text("bead-nopath"))
    check("PLANT extract says 'none found' when the paths have no earlier add",
          "none found - looked up 1 path(s), no earlier add exists" in extract_text("bead-c1"))
    # `extract --for` cut its lists to four commits and three paths with no marker, so `commits (29): a,b,c,d`
    # read as a complete list. `bead-wide` has six commits over five paths, and the exact remainder is asserted
    # so removing either clause fails here instead of passing quietly.
    wide = bounded.run([sys.executable, str(REPO / "scripts" / "beadstory" / "extract_one.py"),
                        "--repo", str(work), "--story", str(story),
                        "--signals", str(work / "signals.jsonl"), "--bead", "bead-wide"], timeout=300)
    wide_text = bounded.text(wide)
    check("PLANT extract marks the commit cut with the exact remainder",
          wide.returncode == 0 and "commits (6):" in wide_text and "(+2 more)" in wide_text)
    check("PLANT extract marks the path cut with the exact remainder",
          "paths (5):" in wide_text and wide_text.count("(+2 more)") == 2)
    payload = {}
    for line in bounded.text(single).splitlines():
        if line.startswith("{"):
            payload = json.loads(line)
            break
    check("PLANT extract reports the family SIZE as a number, never the member list",
          isinstance(payload.get("family_beads"), int))
    # The first version asserted only the TYPE of family_beads against a bead with no dot in its id, so an
    # implementation that always returned no family and zero counts passed. These use the real family.
    family_probe = bounded.run([sys.executable, str(REPO / "scripts" / "beadstory" / "extract_one.py"),
                                "--repo", str(work), "--story", str(story),
                                "--signals", str(work / "signals.jsonl"), "--bead", "bead-fam.1", "--json"],
                               timeout=300)
    fam = {}
    for line in bounded.text(family_probe).splitlines():
        if line.startswith("{"):
            fam = json.loads(line)
            break
    check("PLANT extract finds the epic a dotted id belongs to",
          fam.get("family") == "bead-fam")
    check("PLANT extract counts the whole family, not just the bead",
          fam.get("family_beads") == 3)
    check("PLANT extract counts the reworked members of that family",
          fam.get("family_rework") == 1)
    family_text = bounded.run([sys.executable, str(REPO / "scripts" / "beadstory" / "extract_one.py"),
                               "--repo", str(work), "--story", str(story),
                               "--signals", str(work / "signals.jsonl"), "--bead", "bead-fam.1"],
                              timeout=300)
    check("PLANT extract renders the family percentage",
          "1 of 3 beads reworked (33%)" in bounded.text(family_text))
    # One introducing commit, two named paths: the row must carry BOTH, not one. The first version
    # deduplicated on the artifact and silently dropped the other path, and no fixture exercised it.
    two = bounded.run([sys.executable, str(REPO / "scripts" / "beadstory" / "extract_one.py"),
                       "--repo", str(work), "--story", str(story),
                       "--signals", str(work / "signals.jsonl"), "--bead", "bead-two.1", "--json"],
                      timeout=300)
    two_payload = {}
    for line in bounded.text(two).splitlines():
        if line.startswith("{"):
            two_payload = json.loads(line)
            break
    check("PLANT extract keeps every path one introducing artifact added",
          two_payload.get("prior")
          and sorted(two_payload["prior"][0]["paths"]) == ["src/two-a.ts", "src/two-b.ts"])
    # The docstring promised hot files while CONTEXT_SIGNALS was declared and never read. Four fixture beads
    # touch src/hot.ts inside the window, so this asserts the promise is kept rather than typed.
    hot_probe = bounded.run([sys.executable, str(REPO / "scripts" / "beadstory" / "extract_one.py"),
                             "--repo", str(work), "--story", str(story),
                             "--signals", str(work / "signals.jsonl"), "--bead", "bead-h1", "--json"],
                            timeout=300)
    hot_payload = {}
    for line in bounded.text(hot_probe).splitlines():
        if line.startswith("{"):
            hot_payload = json.loads(line)
            break
    check("PLANT extract reports the file this bead keeps returning to",
          [row["path"] for row in hot_payload.get("hot_files") or []] == ["src/hot.ts"])
    hot_text = bounded.run([sys.executable, str(REPO / "scripts" / "beadstory" / "extract_one.py"),
                            "--repo", str(work), "--story", str(story),
                            "--signals", str(work / "signals.jsonl"), "--bead", "bead-h1"],
                           timeout=300)
    check("PLANT extract renders the hot-file line",
          "files other beads keep returning to" in bounded.text(hot_text)
          and "src/hot.ts" in bounded.text(hot_text))
    # More prior art than the display limit, with the warning on the OLDEST artifact - outside the window.
    # Computing the total or the warnings after the limit loses both, which is what the first version did.
    many = bounded.run([sys.executable, str(REPO / "scripts" / "beadstory" / "extract_one.py"),
                        "--repo", str(work), "--story", str(story),
                        "--signals", str(work / "signals.jsonl"), "--bead", "bead-many.1", "--json"],
                       timeout=300)
    many_payload = {}
    for line in bounded.text(many).splitlines():
        if line.startswith("{"):
            many_payload = json.loads(line)
            break
    check("PLANT prior_total counts every earlier artifact, not just the displayed ones",
          many_payload.get("prior_total") == 8)
    check("PLANT the displayed prior list is still limited",
          len(many_payload.get("prior") or []) == 6)
    check("PLANT a warning beyond the displayed window is still reported",
          "bead-m1" in [row["bead"] for row in many_payload.get("would_have_warned") or []])
    many_text = bounded.run([sys.executable, str(REPO / "scripts" / "beadstory" / "extract_one.py"),
                             "--repo", str(work), "--story", str(story),
                             "--signals", str(work / "signals.jsonl"), "--bead", "bead-many.1"],
                            timeout=300)
    check("PLANT the text says how many were not shown",
          "2 more not shown; totals above cover all 8" in bounded.text(many_text))
    check("PLANT extract separates 'what we did here' from 'what would have warned us'",
          "prior" in payload and "would_have_warned" in payload and isinstance(payload["prior"], list))
    missing = bounded.run([sys.executable, str(REPO / "scripts" / "beadstory" / "extract_one.py"),
                           "--repo", str(work), "--story", str(story),
                           "--signals", str(work / "signals.jsonl"), "--bead", "bead-does-not-exist"],
                          timeout=300)
    check("PLANT extract refuses an unknown bead instead of printing an empty arc", missing.returncode == 2)

    print(f"\n{len(FAILURES)} failure(s)")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""beadstory: the arc of a project, machine-readable. One command, three stages, no model, no network.

  beadstory story    beads + commits -> one joined story.jsonl
  beadstory signals  the story -> deterministic flags (rework, revert, supersede, hidden failure, churn)
  beadstory rank     for a defect, the earlier work that would have warned us; score it with --evaluate,
                     or distill the whole arc's rework families and hot files with --arc
  beadstory brief    the prior-art card for ONE bead: the earlier artifacts that introduced its files, the
                     signals their beads carry, and whether any of it would have warned
  beadstory run      all three in one pass, with wall times

Every stage is a plain script under scripts/beadstory/ so it can be read, tested and replaced alone; this
entrypoint exists so a reviewer runs ONE command and gets ONE summary.
"""
from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent / "beadstory"
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import bounded  # noqa: E402  (the stage directory must be importable first)


def stage(script: str, *args: str) -> int:
    started = time.perf_counter()
    result = bounded.run([sys.executable, str(HERE / script), *args], timeout=900)
    elapsed = time.perf_counter() - started
    # A stage that timed out can still report exit 0 (a child that traps SIGTERM). The outcome is the truth:
    # a non-OK outcome fails the stage even when the returncode reads as success.
    if result.outcome != "OK":
        sys.stderr.write(f"beadstory: {script} outcome={result.outcome} rc={result.returncode} "
                         f"wall={elapsed:.2f}s\n")
        return 2
    # run_bounded captures the child's streams, so the stage's own report has to be re-emitted: otherwise
    # `beadstory run` would look silent and a caller would lose the numbers it came for.
    sys.stdout.write(bounded.text(result))
    sys.stdout.flush()
    sys.stderr.write(bounded.stderr_text(result))
    sys.stderr.flush()
    print(f"beadstory: {script} exit={result.returncode} wall={elapsed:.2f}s", file=sys.stderr)
    return result.returncode


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="beadstory", description="The arc of a project, machine-readable.")
    parser.add_argument("command", choices=("story", "signals", "rank", "brief", "run", "extract"))
    parser.add_argument("--repo", type=Path, default=Path.cwd())
    parser.add_argument("--state", type=Path, default=Path("var/agent-tmp/beadstory"),
                        help="where story.jsonl and signals.jsonl are written")
    parser.add_argument("--beads", type=Path, default=None,
                        help="the tracker to read; default <repo>/.beads/issues.jsonl. A clean checkout has "
                             "none (the tracker is local state, usually a symlink to the owning repo), so a "
                             "reviewer replays against a named path instead of an implied one")
    parser.add_argument("--since", default=None)
    parser.add_argument("--evaluate", action="store_true")
    parser.add_argument("--arc", action="store_true", help="rank: print the distilled arc")
    parser.add_argument("--for", dest="for_bead", default=None,
                        help="extract: one bead, in one call - what we did here, what would have warned us, "
                             "and what to avoid next time")
    parser.add_argument("--explain", default=None)
    parser.add_argument("--bead", default=None, help="brief: the bead whose card to print")
    parser.add_argument("--measure", action="store_true", help="brief: the card's warning rate over the arc")
    parser.add_argument("--all", dest="all_beads", action="store_true",
                        help="brief: every bead's card in one pass, failures counted")
    parser.add_argument("--k", type=int, default=5)
    parser.add_argument("--json", action="store_true")
    options, extra = parser.parse_known_args(argv)

    story = options.state / "story.jsonl"
    signals = options.state / "signals.jsonl"
    since = ["--since", options.since] if options.since else []
    beads = ["--beads", str(options.beads)] if options.beads else []
    verbose = ["--json"] if options.json else []

    # Explicit stage paths win over --state, so a caller can keep stage output beside an out-of-tree state.
    for flag, target in (("--story", "story"), ("--out", "signals")):
        if flag in extra:
            value = extra[extra.index(flag) + 1]
            if target == "story":
                story = Path(value)
            else:
                signals = Path(value)

    if options.command == "story":
        return stage("extract.py", "--repo", str(options.repo), "--out", str(story), *beads, *since, *verbose)
    if options.command == "signals":
        return stage("signals.py", "--story", str(story), "--out", str(signals), *verbose)
    if options.command == "extract":
        if not options.for_bead:
            parser.error("extract needs --for <bead-id>")
        return stage("extract_one.py", "--repo", str(options.repo), "--story", str(story),
                     "--signals", str(signals), "--bead", options.for_bead,
                     "--limit", str(options.k), *verbose, *extra)
    if options.command == "rank":
        return stage("precursors.py", "--repo", str(options.repo), "--story", str(story),
                     "--signals", str(signals), *since,
                     *(["--evaluate"] if options.evaluate else []),
                     *(["--arc"] if options.arc else []),
                     *(["--explain", options.explain] if options.explain else []),
                     "--k", str(options.k), *verbose, *extra)

    if options.command == "brief":
        if not options.bead and not options.measure and not options.all_beads:
            parser.error("brief needs --bead <id>, --all or --measure")
        return stage("brief.py", "--repo", str(options.repo), "--story", str(story),
                     "--signals", str(signals),
                     *(["--bead", options.bead] if options.bead else []),
                     *(["--measure"] if options.measure else []),
                     *(["--all"] if options.all_beads else []),
                     "--limit", str(options.k), *verbose, *extra)

    options.state.mkdir(parents=True, exist_ok=True)
    started = time.perf_counter()
    for script, args in (
        ("extract.py", ["--repo", str(options.repo), "--out", str(story), *beads, *since, "--json"]),
        ("signals.py", ["--story", str(story), "--out", str(signals), "--json"]),
        ("precursors.py", ["--repo", str(options.repo), "--story", str(story), "--signals", str(signals),
                           "--evaluate", *since]),
        ("precursors.py", ["--repo", str(options.repo), "--story", str(story), "--signals", str(signals),
                           "--arc"]),
    ):
        code = stage(script, *args)
        if code != 0:
            return code
    print(f"beadstory: whole pipeline wall={time.perf_counter() - started:.2f}s", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
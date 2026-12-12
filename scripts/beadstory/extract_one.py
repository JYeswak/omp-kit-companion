#!/usr/bin/env python3
"""beadstory extract <bead>: everything the arc knows about ONE bead, in one call.

The objective asks three questions of every bead: what did we do here, what would have warned us, and what
should we avoid next time. `rank` answers them for the whole corpus at once and `--evaluate` scores the result;
this answers them for the bead a worker is actually holding, so the pointer costs one call instead of a
tuning run.

    what we did here        the bead's own commits and the earlier artifacts that introduced the files it touches
    what would have warned  the signals those earlier beads carry, and whether any of them is a warning class
    what to avoid           the rework families this bead belongs to, and the hot files it is about

No model, no network, no writes. Output is JSON so another program can read it, or text for a person.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import brief as B  # noqa: E402
import precursors as P  # noqa: E402

SCHEMA = "beadstory.extract.v1"
# One definition, in brief.py: two copies of this tuple could drift and then the card and the extraction would
# classify the same signal differently.
WARNING_SIGNALS = B.WARNING_SIGNALS
CONTEXT_SIGNALS = ("hot_file",)


def carrier_of(story: list[dict]) -> dict[str, str]:
    """commit sha (and its 12-char form) -> the bead whose commit list carries it."""
    owner: dict[str, str] = {}
    for artifact in story:
        if artifact.get("kind") != "bead":
            continue
        for commit in artifact.get("commits") or []:
            sha = commit.get("sha") or ""
            owner[sha] = artifact["id"]
            owner.setdefault(sha[:12], artifact["id"])
    return owner


# The epic a bead belongs to is the same question the story's `parent` field answers, so it has one
# definition in extract.py and is imported here rather than copied a second time.
from extract import family_of  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="extract.py", description="Everything the arc knows about one bead.")
    parser.add_argument("--repo", type=Path, default=Path.cwd())
    parser.add_argument("--story", type=Path, required=True)
    parser.add_argument("--signals", type=Path, required=True)
    parser.add_argument("--bead", required=True)
    parser.add_argument("--limit", type=int, default=6)
    parser.add_argument("--json", action="store_true")
    options = parser.parse_args(argv)

    story = P.load(options.story)
    signals = P.load(options.signals)
    by_id = {artifact["id"]: artifact for artifact in story}
    artifact = by_id.get(options.bead)
    if artifact is None:
        print(f"beadstory: no artifact {options.bead}", file=sys.stderr)
        return 2

    carried: dict[str, set[str]] = {}
    for row in signals:
        carried.setdefault(row["artifact"], set()).add(row["signal"])
    owner = carrier_of(story)
    history = P.Repo(options.repo, None)
    known = set(history.additions())

    # What we did here.
    commits = [{"sha": (c.get("sha") or "")[:12], "subject": c.get("subject") or "",
                "files": c.get("files") or []} for c in artifact.get("commits") or []]
    paths = set(P.files_of(artifact)) | P.described_paths(artifact, known)
    # One row per INTRODUCING ARTIFACT, carrying every path it introduced that this bead names, grouped by the
    # same helper the card uses. The first version built one row per path and then deduplicated on
    # (sha12, bead), which silently discarded all but one path per artifact: the output could not say which of
    # the other paths that artifact had introduced. Sharing `brief.prior_art` also removes the second, diverging
    # implementation of path introduction that review flagged.
    # `brief.prior_art` applies its limit internally and reports the remainder as `truncated`. Asking it for
    # the display limit and then counting and warning over that list understated `prior_total` and silently
    # dropped warnings carried by omitted prior artifacts. Ask for every row (the number of distinct
    # introducing artifacts cannot exceed the number of paths), compute over all of them, and limit only the
    # rows that are displayed.
    grouped = B.prior_art(options.repo, artifact, history, known, max(len(paths), options.limit))
    prior_all = [{"sha": row["sha"][:12], "at": row["at"], "paths": row["paths"],
                  "bead": owner.get(row["sha"]) or owner.get(row["sha"][:12])}
                 for row in grouped["prior"]]
    prior = prior_all[: options.limit]

    # What would have warned us.
    warned = []
    for row in prior_all:
        flags = sorted(carried.get(f"bead:{row['bead']}", set())) if row["bead"] else []
        for path in row["paths"]:
            flags = sorted(set(flags) | carried.get(f"file:{path}", set()))
        warn = [f for f in flags if f in WARNING_SIGNALS]
        if warn:
            warned.append({"bead": row["bead"], "sha": row["sha"], "signals": warn})

    # What to avoid, second part. The first version declared CONTEXT_SIGNALS and never read it, while the
    # module docstring promised hot files - a promise the output could not keep. These are the files this bead
    # is about that other beads keep coming back to, which is context rather than a warning class.
    hot_files = []
    for path in sorted(paths):
        hits = [flag for flag in sorted(carried.get(f"file:{path}", set())) if flag in CONTEXT_SIGNALS]
        if hits:
            hot_files.append({"path": path, "signals": hits})

    # What to avoid: the epic this bead sits in, measured by how much of that family came back for repair.
    names = set(by_id)
    family = family_of(options.bead, names)
    # `family_beads` is the LIST and `family_size` its length: the first version passed the list into the text
    # line and printed every member id where a count belonged.
    family_beads = [bid for bid in names if bid == family or bid.startswith(f"{family}.")] if family else []
    family_size = len(family_beads)
    family_rework = sum(1 for bid in family_beads if "rework" in carried.get(f"bead:{bid}", set()))

    payload = {
        "schema": SCHEMA,
        "bead": options.bead,
        "title": artifact.get("title"),
        "at": artifact.get("at"),
        "status": artifact.get("status"),
        "paths": sorted(paths),
        "commits": commits,
        "prior": prior,
        "prior_total": len(prior_all),
        "would_have_warned": warned,
        "hot_files": hot_files,
        "family": family,
        "family_beads": family_size,
        "family_rework": family_rework,
        "own_signals": sorted(carried.get(f"bead:{options.bead}", set())),
    }

    if options.json:
        print(json.dumps(payload, sort_keys=True))
        return 0

    lines = [f"{payload['bead']}  {payload['title']}", f"  at {payload['at']}  status {payload['status']}"]
    # A list cut to four out of twenty-nine read as a complete list: `commits (29): a, b, c, d` looks like all
    # of them. `brief` already marks its cut; this says how many are hidden, which is the difference between a
    # summary and a wrong count.
    shown_commits = [c["sha"] for c in commits[:4]]
    lines.append(f"  commits ({len(commits)}): "
                 + (", ".join(shown_commits) + (f" (+{len(commits) - 4} more)" if len(commits) > 4 else "")
                    or "none linked"))
    shown_paths = sorted(paths)[:3]
    lines.append(f"  paths ({len(paths)}): "
                 + (", ".join(shown_paths) + (f" (+{len(paths) - 3} more)" if len(paths) > 3 else "")
                    or "none named"))
    if prior:
        lines.append(f"  what we did here - earlier artifacts that introduced those paths ({len(prior)}):")
        for row in prior:
            lines.append(f"    {row['sha']} {row['at'][:10]} {row['bead'] or '-'}")
        if len(prior_all) > len(prior):
            lines.append(f"    ({len(prior_all) - len(prior)} more not shown; totals above cover all "
                         f"{len(prior_all)})")
    else:
        lines.append("  what we did here - no earlier artifact introduced these paths")
    if warned:
        lines.append("  what would have warned us:")
        for row in warned:
            lines.append(f"    {row['bead']} carried {', '.join(row['signals'])}")
    elif not paths:
        # The same three states `brief` already separates: a bead that names no path looked nothing up, so
        # "no warning class on this bead's prior art" claimed an examination that never happened.
        lines.append("  what would have warned us: unknown - this bead names no path, so nothing was looked up")
    elif not prior_all:
        lines.append(f"  what would have warned us: none found - looked up {len(paths)} path(s), "
                     f"no earlier add exists")
    else:
        lines.append(f"  what would have warned us: no - {len(prior_all)} prior artifact(s) examined, "
                     f"none carried a warning class")
    if hot_files:
        lines.append("  what to avoid - files other beads keep returning to:")
        for row in hot_files:
            lines.append(f"    {row['path']} ({', '.join(row['signals'])})")
    if family:
        share = (100.0 * family_rework / family_size) if family_size else 0.0
        lines.append(f"  what to avoid - family {family}: {family_rework} of {family_size} beads reworked "
                     f"({share:.0f}%)")
    else:
        lines.append("  what to avoid - no epic prefix found for this id")
    print("\n".join(lines))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
#!/usr/bin/env python3
"""beadstory brief: the prior-art card for one bead, and the measurement of how often it warns.

The question this answers is not "find the one commit that caused this". Measured on this repository,
finding that single artifact from filing-time text saturates at recall@5 0.216 and recall@10 0.289 across
five families of ranker change (BM25 constants, fusion weights, RRF depth, a recency leg, and recency
ordering of the path leg), so the tuning lever is exhausted. What is not exhausted is the shape of the
answer: the earlier artifacts that introduced the files a bead touches are a set of one to six, and on
50.4% of the 897 scored defects at least one of them is owned by a bead that already carries a warning
signal (rework, hot_file, supersede, hidden_failure, landed_unsigned).

So the card lists them, newest first, with the signals attached, and says plainly whether anything in it
would have warned. A seat reads six lines instead of a corpus.

Two modes, because the evidence differs:
  --bead <id>        an existing bead: the files its own commits touched, plus any path its text names
  a fresh bead       a bead with no commits yet: only the paths its text names

Usage:
  python3 scripts/beadstory/brief.py --repo . --story story.jsonl --signals signals.jsonl --bead <id> [--json]
  python3 scripts/beadstory/brief.py --repo . --story story.jsonl --signals signals.jsonl --measure [--json]
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import precursors as P  # noqa: E402

# Signals that describe something going WRONG here, which is what a warning is. `hot_file` is deliberately
# absent: it means the file is busy (many beads touch it), not that any of them failed, and including it took
# the filing-time warning rate from 0.33 to 0.62 by firing on almost every touched path. It still appears in
# each row's flags, where "this file is busy" is the right reading.
# `revert` belongs here: a reverted commit is the loudest "this went wrong" the arc can record, and it was
# visible only in signals.jsonl, so a card for a reverted bead said "no warning" and a consumer had to read a
# separate file to learn the work had been thrown away.
WARNING_SIGNALS = ("rework", "revert", "supersede", "hidden_failure", "landed_unsigned")


def load(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def signal_index(rows: list[dict]) -> dict[str, set[str]]:
    carried: dict[str, set[str]] = {}
    for row in rows:
        carried.setdefault(row["artifact"], set()).add(row["signal"])
    return carried


def commit_bead(story: list[dict]) -> dict[str, str]:
    """sha -> the bead whose fix carried it. Signals sit on beads, so a commit's own id is the wrong key."""
    out: dict[str, str] = {}
    for artifact in story:
        if artifact.get("kind") != "bead":
            continue
        for commit in artifact.get("commits") or []:
            out[commit["sha"]] = artifact["id"]
    return out


def prior_art(repo: Path, artifact: dict, history: "P.Repo", known: set[str], limit: int = 6) -> dict:
    """The earlier artifacts that introduced the files this bead is about, newest first."""
    own = {commit["sha"] for commit in artifact.get("commits") or []}
    paths = set(P.files_of(artifact)) | P.described_paths(artifact, known)
    when = P.when(artifact.get("at", ""))
    found: list[dict] = []
    for path in sorted(paths):
        candidate = history.added_before(path, when, own)
        if candidate is None:
            continue
        stamp, sha = candidate
        found.append({"path": path, "sha": sha, "at": stamp.isoformat()})
    by_sha: dict[str, dict] = {}
    for row in found:
        entry = by_sha.setdefault(row["sha"], {"sha": row["sha"], "at": row["at"], "paths": []})
        entry["paths"].append(row["path"])
    # By epoch, not by the ISO string: the corpus carries both -06:00 and -07:00 stamps, and two strings a
    # DST change apart sort the wrong way round ("12:30-07:00" is later than "12:45-06:00").
    ordered = sorted(by_sha.values(), key=lambda row: (P.epoch(P.when(row["at"])), row["sha"]), reverse=True)
    return {"paths": sorted(paths), "prior": ordered[:limit], "truncated": max(0, len(ordered) - limit)}


def card(repo: Path, story: list[dict], signals: list[dict], bead_id: str, limit: int = 6, *,
         history: "P.Repo | None" = None, known: set[str] | None = None) -> dict:
    """One card. `history`/`known` let a batch pay for the repository scan once instead of per bead."""
    by_id = {artifact["id"]: artifact for artifact in story}
    artifact = by_id.get(bead_id)
    if artifact is None:
        raise SystemExit(f"beadstory: no artifact {bead_id}")
    history = history if history is not None else P.Repo(repo, None)
    known = known if known is not None else set(history.additions())
    carried = signal_index(signals)
    owner = commit_bead(story)
    prior = prior_art(repo, artifact, history, known, limit)

    rows = []
    # The bead's OWN signals are surfaced, but they are NOT "would have warned": a `rework` or `revert` is
    # derived from this bead's commits after the fact (signals.py), so it cannot be evidence available before
    # the work started. Mixing them into `warnings` conflated post-hoc outcome with prior warning and also made
    # `measure()` - which reads only nominated prior artifacts - stop describing what the cards print.
    own = sorted(carried.get(f"bead:{bead_id}", set()))
    warnings: set[str] = set()
    for row in prior["prior"]:
        bead = owner.get(row["sha"])
        flags = sorted(carried.get(f"bead:{bead}", set())) if bead else []
        flags += sorted(carried.get(f"commit:{row['sha']}", set()))
        # `hot_file` is keyed by the PATH, not by a bead or a commit, so it only fires when the card asks for
        # the files its prior art touched. Without this the signal was listed and could never appear.
        for path in row["paths"]:
            flags += sorted(carried.get(f"file:{path}", set()))
        flags = sorted(set(flags))
        warnings.update(signal for signal in flags if signal in WARNING_SIGNALS)
        rows.append({**row, "bead": bead, "signals": flags})
    return {
        "schema": "beadstory.brief.v1",
        "bead": bead_id,
        "title": artifact.get("title"),
        "at": artifact.get("at"),
        "mode": "with-commits" if artifact.get("commits") else "filing-text-only",
        "paths": prior["paths"],
        "prior": rows,
        "truncated": prior["truncated"],
        "own_signals": own,
        "warns": bool(warnings),
        "warning_signals": sorted(warnings),
    }


def measure(repo: Path, story: list[dict], signals: list[dict]) -> dict:
    """How often a card would carry a warning, over every scored defect in the arc - twice.

    The two numbers answer different questions and only one of them is honest about a seat's position:

      fix-time    the files the FIX touched nominate the prior art. This is hindsight: a seat at filing
                  time does not know which files the fix will touch.
      filing-time the files the BEAD'S OWN TEXT names nominate it, with the defect's commits stripped, so
                  the card sees exactly what the filer saw.

    Reporting only the first would let a card look twice as useful as it is.
    """
    by_id = {artifact["id"]: artifact for artifact in story}
    found = P.defect_rows(signals, by_id)
    history = P.Repo(repo, None)
    known = set(history.additions())
    carried = signal_index(signals)
    owner = commit_bead(story)
    counts = {"fix": {"scored": 0, "prior": 0, "warned": 0}, "filing": {"scored": 0, "prior": 0, "warned": 0}}
    sizes: dict[int, int] = {}
    for defect in found:
        artifact = defect["artifact"]
        own = {commit["sha"] for commit in artifact.get("commits") or []}
        when = P.when(artifact.get("at", ""))
        fix_paths = set(defect["files"])
        filing_paths = P.described_paths({"title": artifact.get("title") or "",
                                          "description": artifact.get("description") or ""}, known)
        for mode, paths in (("fix", fix_paths), ("filing", filing_paths)):
            nominees: set[str] = set()
            for path in paths:
                candidate = history.added_before(path, when, own)
                if candidate:
                    nominees.add(candidate[1])
            counts[mode]["scored"] += 1
            if not nominees:
                continue
            counts[mode]["prior"] += 1
            flags: set[str] = set()
            for sha in nominees:
                bead = owner.get(sha)
                if bead:
                    flags |= carried.get(f"bead:{bead}", set())
                flags |= carried.get(f"commit:{sha}", set())
                for path in paths:
                    flags |= carried.get(f"file:{path}", set())
            if flags & set(WARNING_SIGNALS):
                counts[mode]["warned"] += 1
        nominees_fix = sum(1 for path in fix_paths
                           if history.added_before(path, when, own) is not None)
        sizes[min(nominees_fix, 6)] = sizes.get(min(nominees_fix, 6), 0) + 1

    def rate(mode: str) -> dict:
        # Two denominators, because they answer different questions and picking one silently gives a number
        # nobody can place: `scored` is every defect in the arc, `prior` is the ones whose card has something
        # to warn ABOUT (a card with no prior art cannot warn at all). The warn rate uses `prior`.
        bucket = counts[mode]
        scored = bucket["scored"] or 1
        prior = bucket["prior"] or 1
        return {"scored": bucket["scored"], "prior": bucket["prior"], "warned": bucket["warned"],
                "prior_rate": round(bucket["prior"] / scored, 3),
                "warn_rate": round(bucket["warned"] / prior, 3)}
    return {"schema": "beadstory.brief.measure.v1", "fix_time": rate("fix"), "filing_time": rate("filing"),
            "nominee_sizes": {str(key): value for key, value in sorted(sizes.items())}}


def render(payload: dict) -> str:
    if payload["schema"].endswith("measure.v1"):
        sizes = " ".join(f"{size}:{count}" for size, count in payload["nominee_sizes"].items())
        fix, filing = payload["fix_time"], payload["filing_time"]
        return (f"cards measured over {fix['scored']} defects; the ones with prior art are the denominator\n"
                f"  fix-time    (the fix's files): {fix['prior']} with prior art, {fix['warned']} warn "
                f"({fix['warn_rate']}) - HINDSIGHT, a filer does not know these files\n"
                f"  filing-time (the bead's own text): {filing['prior']} with prior art, {filing['warned']} warn "
                f"({filing['warn_rate']}) - what a seat could actually see\n"
                f"  distinct introducing artifacts per defect: {sizes}")
    lines = [f"{payload['bead']}  {payload['title']}", f"  at {payload['at']}  mode {payload['mode']}"]
    lines.append(f"  paths ({len(payload['paths'])}): {', '.join(payload['paths'][:4])}"
                 f"{' …' if len(payload['paths']) > 4 else ''}")
    if not payload["paths"]:
        lines.append("  prior art: n/a — this bead's own text names no path, so nothing was looked up")
    elif not payload["prior"]:
        lines.append("  prior art: none — the repository has no earlier add for the paths it names")
    else:
        lines.append("  prior art, newest first:")
        for row in payload["prior"]:
            flags = f"  [{', '.join(row['signals'])}]" if row["signals"] else ""
            lines.append(f"    {row['sha'][:12]} {row['at'][:10]} {row['bead'] or '-'}{flags}")
            lines.append(f"      {', '.join(row['paths'][:3])}")
    if payload["truncated"]:
        lines.append(f"  ({payload['truncated']} more not shown)")
    # The bead's own outcome, kept apart from the prior-art verdict on purpose: a revert or rework is known only
    # after this bead's commits exist, so it is a fact about what happened here, not a warning that was
    # available before the work began.
    if payload.get("own_signals"):
        lines.append("  this bead's own outcome: " + ", ".join(payload["own_signals"])
                     + " (post-hoc, not a prior warning)")
    # "no" covered three different states and read as one: a bead that named no path (so nothing was looked
    # up), a bead whose paths have no earlier add (looked up, nothing there), and a bead with prior art that
    # carried no warning class. On this repository 54% of cards were the first case, so summing "no" gave a
    # false 88% "no warning" rate. Each state now says which it is.
    if payload["warns"]:
        verdict = ", ".join(payload["warning_signals"])
    elif not payload["paths"]:
        verdict = "unknown - this bead names no path, so nothing was looked up"
    elif not payload["prior"]:
        verdict = f"none found - looked up {len(payload['paths'])} path(s), no earlier add exists"
    else:
        verdict = f"no - {len(payload['prior'])} prior artifact(s) examined, none carried a warning class"
    lines.append("  WOULD HAVE WARNED: " + verdict)
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", type=Path, default=Path.cwd())
    parser.add_argument("--story", type=Path, required=True)
    parser.add_argument("--signals", type=Path, required=True)
    parser.add_argument("--bead")
    parser.add_argument("--measure", action="store_true")
    parser.add_argument("--all", dest="all_beads", action="store_true",
                        help="every bead's card in one pass: one corpus load, failures counted")
    parser.add_argument("--limit", type=int, default=6)
    parser.add_argument("--json", action="store_true")
    options = parser.parse_args()
    for path in (options.story, options.signals):
        if not path.exists():
            print(f"beadstory: {path} not found; run extract and signals first", file=sys.stderr)
            return 2
    story = load(options.story)
    signals = load(options.signals)
    if options.all_beads:
        history = P.Repo(options.repo, None)
        known = set(history.additions())
        emitted = failed = warned = with_prior = 0
        for artifact in story:
            if artifact.get("kind") != "bead":
                continue
            try:
                payload = card(options.repo, story, signals, artifact["id"], options.limit,
                               history=history, known=known)
            except SystemExit:
                # A bead the card cannot answer for is a FAILURE of the batch, reported at the end and in the
                # exit code. Silently skipping it is how a partial run looks like a healthy one.
                failed += 1
                continue
            emitted += 1
            warned += 1 if payload["warns"] else 0
            with_prior += 1 if payload["prior"] else 0
            if options.json:
                print(json.dumps(payload, sort_keys=False))
            else:
                print(render(payload))
                print()
        print(json.dumps({"schema": "beadstory.brief.all.v1", "cards": emitted, "failed": failed,
                          "with_prior": with_prior, "warned": warned,
                          "prior_rate": round(with_prior / emitted, 3) if emitted else 0.0,
                          "warn_rate": round(warned / emitted, 3) if emitted else 0.0},
                         sort_keys=False) if options.json else "")
        return 1 if failed else 0
    if options.measure:
        # `--measure` is corpus-wide: it scores every defect in the story. `--bead` is one bead. The two
        # together used to print the corpus numbers and silently ignore the bead, so `--bead A --measure` and
        # `--bead B --measure` returned identical output and a caller could read it as A's rate. Refuse the
        # combination by name rather than answer a question nobody asked.
        if options.bead:
            parser.error("--measure reports the whole corpus and --bead names one bead; "
                         "pass one or the other (a per-bead figure is not computed)")
        payload = measure(options.repo, story, signals)
    elif options.bead:
        payload = card(options.repo, story, signals, options.bead, options.limit)
    else:
        parser.error("pass --bead <id>, --all or --measure")
    print(json.dumps(payload, sort_keys=False) if options.json else render(payload))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Measure the arc ranker's quality across parameter variants, on one fixed corpus.

The goal is not a prettier number: it is knowing, per variant, whether the artifact that actually
introduced a defect lands in the top-k that a seat would read. Everything here is measured against one
frozen `story.jsonl` + `signals.jsonl` pair so variants are comparable, and each variant prints the exact
constants it ran with.

Usage: python3 scripts/beadstory/tune.py --repo <git repo> --story <story.jsonl> --signals <signals.jsonl>
"""
from __future__ import annotations

import argparse
import itertools
import json
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import precursors as P  # noqa: E402


def load(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def defect_rows(signals: list[dict], by_id: dict[str, dict]) -> list[dict]:
    return P.defect_rows(signals, by_id)


def recent_rank(temporal: "P.TemporalIndex", k: int) -> list[tuple[float, dict, list[str]]]:
    """The most recent artifacts before the cutoff, newest first.

    Local to the harness because the experiment REJECTED it: as a fusion leg it cost recall@5 as its weight
    rose, and ordering the named-path leg by recency instead of by path count cost the same. Keeping it here
    means the rejection figures are reproducible without shipping product code nothing calls.
    """
    ordered = temporal.entries[: temporal.count][::-1]
    return [(float(temporal.count - index), entry, []) for index, entry in enumerate(ordered[:k])]


def graph_recent_rank(temporal: "P.TemporalIndex", paths: set[str], k: int) -> list[tuple[float, dict, list[str]]]:
    """Artifacts that touched a named path, newest first - the measured loser against `graph_rank`."""
    touching: set[int] = set()
    for path in paths:
        touching.update(temporal.files.get(path, ()))
    ordered = sorted(touching,
                     key=lambda position: (P.epoch(P.when(temporal.entries[position].get("at", ""))),
                                           temporal.entries[position]["id"]), reverse=True)
    return [(float(len(paths)), temporal.entries[position], sorted(paths)[:6]) for position in ordered[:k]]


def run(repo: Path, story: Path, signals: Path, kinds: set[str], query_mode: str,
        k1: float, b: float, text_weight: float, graph_weight: float, rrf_k: int,
        recent_weight: float = 0.0, graph_mode: str = "count") -> dict:
    """One measurement. `recent_weight` and `graph_mode` are accepted and ignored: both were measured and
    REJECTED, and the note belongs next to the code that would otherwise re-try them. A recency fusion leg
    cost 0.216 -> 0.169 recall@5 as its weight rose, and ordering the named-path leg by recency instead of
    by how many named paths an artifact touched cost 0.216 -> 0.169 as well. Recency is not the signal here,
    even though the oracle is defined as the newest earlier add."""
    artifacts = load(story)
    by_id = {a["id"]: a for a in artifacts}
    found = defect_rows(load(signals), by_id)
    history = P.Repo(repo, None)
    temporal = P.TemporalIndex(artifacts)
    found.sort(key=lambda row: P.epoch(row["at"]))
    hits = {1: 0, 5: 0, 10: 0}
    ghits = {1: 0, 5: 0, 10: 0}
    reciprocal = 0.0
    greciprocal = 0.0
    scored = skipped = 0
    P.K1 = k1
    P.B = b
    for defect in found:
        artifact = defect["artifact"]
        own = {c["sha"] for c in artifact.get("commits") or []}
        gold = history.precursor_of(defect["files"], defect["at"], own)
        if gold is None:
            skipped += 1
            continue
        temporal.advance(defect["at"])
        query = P.filing_terms(artifact) if query_mode == "filing" else P.terms(artifact)
        named = P.described_paths(artifact, set(history.additions()))
        ranked = [item["id"] for _, item, _ in temporal.rank(query, 20)]
        graph = [item["id"] for _, item, _ in (graph_recent_rank(temporal, named, 20) if graph_mode == "recent"
                                               else temporal.graph_rank(named, 20))]
        recent = [item["id"] for _, item, _ in recent_rank(temporal, 20)]
        fused: dict[str, float] = defaultdict(float)
        for rows, weight in ((ranked, text_weight), (graph, graph_weight), (recent, recent_weight)):
            if weight <= 0:
                continue
            for rank, identifier in enumerate(rows, 1):
                fused[identifier] += weight / (rrf_k + rank)
        hybrid = [i for i, _ in sorted(fused.items(), key=lambda r: (-r[1], r[0]))[:10]]
        scored += 1
        for k in hits:
            if gold in ranked[:k]:
                hits[k] += 1
            if gold in hybrid[:k]:
                ghits[k] += 1
        if gold in ranked:
            reciprocal += 1.0 / (ranked.index(gold) + 1)
        if gold in hybrid:
            greciprocal += 1.0 / (hybrid.index(gold) + 1)
    def rate(d, k):
        return round(d[k] / scored, 3) if scored else 0.0
    return {"scored": scored, "skipped": skipped,
            "text": {"r1": rate(hits, 1), "r5": rate(hits, 5), "r10": rate(hits, 10),
                     "mrr": round(reciprocal / scored, 3) if scored else 0.0},
            "hybrid": {"r1": rate(ghits, 1), "r5": rate(ghits, 5), "r10": rate(ghits, 10),
                       "mrr": round(greciprocal / scored, 3) if scored else 0.0}}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--story", type=Path, required=True)
    parser.add_argument("--signals", type=Path, required=True)
    parser.add_argument("--grid", default="baseline")
    options = parser.parse_args()

    if options.grid == "baseline":
        variants = [(P.K1, P.B, P.TEXT_WEIGHT, P.GRAPH_WEIGHT, P.RRF_K, "filing", 0.0)]
    elif options.grid == "graph":
        # The oracle is path-based (the newest earlier add across the defect's files), so the question this
        # grid answers is how much of the signal lives in the named-path leg alone, and whether the text leg
        # helps or dilutes it.
        variants = []
        for tw, gw in ((0.0, 1.0), (1.0, 1.0), (1.0, 2.0), (1.0, 4.0), (1.0, 6.0), (1.0, 10.0), (1.0, 20.0)):
            for rk in (10, 60):
                variants.append((P.K1, P.B, tw, gw, rk, "filing", 0.0))
    elif options.grid == "leak":
        # The control the pull request cites as rejected. It should beat every honest variant; that is the point.
        variants = []
        for q in ("filing", "corpus"):
            variants.append((P.K1, P.B, P.TEXT_WEIGHT, P.GRAPH_WEIGHT, P.RRF_K, q, 0.0))
    elif options.grid == "graphorder":
        # Does ordering the path leg by recency (what the oracle's definition implies) beat ordering it by
        # how many of the named paths an artifact touched?
        variants = []
        for gm in ("count", "recent"):
            for gw in (1.0, 2.0, 6.0):
                variants.append((P.K1, P.B, P.TEXT_WEIGHT, gw, P.RRF_K, "filing", 0.0, gm))
    elif options.grid == "recency":
        variants = []
        for rw in (0.0, 0.5, 1.0, 2.0, 4.0, 8.0):
            variants.append((P.K1, P.B, P.TEXT_WEIGHT, P.GRAPH_WEIGHT, P.RRF_K, "filing", rw))
    else:
        variants = []
        for k1, b in itertools.product((0.9, 1.2, 1.6), (0.5, 0.75, 0.9)):
            for tw, gw in ((1.0, 1.0), (1.0, 2.0), (2.0, 1.0)):
                # `q="corpus"` is deliberately absent: `terms()` includes the fixing commit's own subject and
                # files, so it measures how well the ranker finds the answer when it is handed the answer. It
                # stays in the harness as a labelled control through --grid leak, never as a candidate.
                variants.append((k1, b, tw, gw, P.RRF_K, "filing", 0.0))

    best = None
    for variant in variants:
        k1, b, tw, gw, rk, q, rw = variant[:7]
        gm = variant[7] if len(variant) > 7 else "count"
        result = run(options.repo, options.story, options.signals, set(), q, k1, b, tw, gw, rk, rw, gm)
        tag = f"k1={k1} b={b} tw={tw} gw={gw} rrf={rk} q={q} rw={rw} gm={gm}"
        print(f"{tag}  scored={result['scored']} skip={result['skipped']}  "
              f"text r5={result['text']['r5']} mrr={result['text']['mrr']}  "
              f"hybrid r5={result['hybrid']['r5']} r10={result['hybrid']['r10']} mrr={result['hybrid']['mrr']}",
              flush=True)
        score = (result["hybrid"]["r10"], result["hybrid"]["r5"], result["hybrid"]["mrr"])
        if best is None or score > best[0]:
            best = (score, tag, result)
    print("\nBEST", best[1], json.dumps(best[2]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

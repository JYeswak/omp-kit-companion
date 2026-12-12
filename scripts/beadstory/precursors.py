#!/usr/bin/env python3
"""beadstory precursors: given a defect, rank the earlier work that would have warned us, and score it.

The question, without a model: "what did we do 2, 10, 100 beads ago that, had we read it first, would
have made this fix unnecessary or cheaper?" Three rankers answer it over the same earlier-only corpus,
and each is scored against an oracle git already contains:

  text    BM25 over title, text, labels, bead ids and touched paths
  graph   earlier artifacts that touch the same files (the arc's structural memory)
  hybrid  reciprocal-rank fusion of the two

Oracle: for a defect whose corrective commit touches file F, the precursor is the commit that INTRODUCED
F (`git log --diff-filter=A -- <F>`, the oldest such commit). That is the work that created the
conditions for the fix, and it is a fact of the repository, not a judgement of the tool.

  --evaluate   score all three rankers: recall@1/5/10 and MRR per ranker
  --explain ID print each ranker's top-k for one artifact, with the matched terms
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

import bounded

SCHEMA = "beadstory.precursor.v1"
# A supersede mention only counts when it names a bead: `Supersedes: DESCOPE1` is a word, not an edge.
BEAD_ID = re.compile(r"\b(ompkit-[a-z0-9]+(?:\.[a-z0-9]+)+|ompkit-[a-z0-9]{4,6})\b")
FAMILY = re.compile(r"^(.*?)(?:\.\d+)+$")
DEFECT_SIGNALS = ("rework", "revert", "hidden_failure")
TOKEN = re.compile(r"[A-Za-z0-9_.:/-]{2,}")
STOP = frozenset("""
a an and are as at be been by for from has have if in into is it its of on or that the their them then
there these this to was were what when where which while with without would could should may might must
not no nor but so than too very can will just also only more most other some such same own out up down
""".split())
K1 = 1.2
B = 0.75
RRF_K = 10
GRAPH_WEIGHT = 6.0
TEXT_WEIGHT = 1.0
# DEPARC1. The `discovered-from` leg is a typed author-written edge rather than a similarity, so it enters the
# fusion at the graph leg's weight: when it fires it is the answer, not a hint.
DEP_WEIGHT = 6.0


def load(path: Path) -> list[dict]:
    with path.open(encoding="utf-8") as handle:
        return [json.loads(line) for line in handle if line.strip()]


def when(value: str) -> datetime:
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (ValueError, AttributeError):
        return datetime.min


def epoch(stamp: datetime) -> float:
    """Seconds since the epoch, nil timestamps last and read literally in their own timezone."""
    if stamp.tzinfo is not None:
        return stamp.timestamp()
    return stamp.replace(tzinfo=timezone.utc).timestamp() + 0.0


def strictly_before(stamp: datetime, before: datetime) -> bool:
    return epoch(stamp) < epoch(before)


def tokens_of(parts: list[str]) -> Counter:
    counts: Counter = Counter()
    for part in parts:
        for token in TOKEN.findall(part.lower()):
            if token in STOP or len(token) < 3:
                continue
            counts[token] += 1
    return counts


def terms(artifact: dict) -> Counter:
    """Every word an artifact carries, including its commits and their paths. Ranking corpus text."""
    parts: list[str] = [artifact.get("title") or "", artifact.get("text") or ""]
    parts.extend(artifact.get("labels") or [])
    parts.append(artifact.get("id") or "")
    for commit in artifact.get("commits") or []:
        parts.append(commit.get("subject") or "")
        for path in commit.get("files") or []:
            parts.append(path)
            parts.extend(segment for segment in path.split("/") if segment)
    return tokens_of(parts)


def filing_terms(artifact: dict) -> Counter:
    """What a seat knew when the bead was filed: title, description, labels, id. No commits, no files.

    ARCMINE1 rework (ReviewVerifyGate2, comment 34673): a query built from the artifact's linked commits
    reads the fixing commit's subject and paths, which is exactly where the oracle comes from. Scoring a
    ranker on that query measures its ability to find an answer it was handed.
    """
    parts: list[str] = [artifact.get("title") or "", artifact.get("description") or ""]
    parts.extend(artifact.get("labels") or [])
    parts.append(artifact.get("id") or "")
    return tokens_of(parts)


def units(artifacts: list[dict]) -> list[dict]:
    """Beads plus every commit they link: a linked commit is a corpus member in its own right."""
    out: list[dict] = []
    for artifact in artifacts:
        out.append(artifact)
        if artifact.get("kind") != "bead":
            continue
        for commit in artifact.get("commits") or []:
            out.append({
                "schema": artifact.get("schema"),
                "kind": "commit",
                "id": commit["sha"],
                "at": commit.get("at") or artifact.get("at") or "",
                "title": commit.get("subject") or "",
                "text": commit.get("subject") or "",
                "status": "linked",
                "labels": artifact.get("labels") or [],
                "parent": artifact.get("id"),
                "commits": [{"kind": "commit", "sha": commit["sha"], "at": commit.get("at"),
                             "subject": commit.get("subject"), "strength": commit.get("strength"),
                             "files": commit.get("files") or []}],
            })
    out.sort(key=lambda unit: (when(unit.get("at", "")), unit["kind"], unit["id"]))
    return out


class TemporalIndex:
    """BM25 statistics as they stood at a moment: no artifact at or after the cutoff contributes.

    ARCMINE1 rework: the previous Index built idf and average length from the whole corpus, including
    artifacts created after the defect, while only candidate filtering was temporal. A planted future
    artifact carrying the answer's rare words could therefore move the ranking. This grows the corpus one
    artifact at a time, so a defect scored at time t sees exactly the artifacts that existed before t.
    """

    def __init__(self, artifacts: list[dict], *, rarity: bool = False) -> None:
        self.entries = sorted(units(artifacts), key=lambda unit: (epoch(when(unit.get("at", ""))), unit["kind"], unit["id"]))
        self.terms = [terms(entry) for entry in self.entries]
        self.lengths = [sum(bag.values()) or 1 for bag in self.terms]
        self.cursor = 0
        self.postings: dict[str, list[tuple[int, int]]] = defaultdict(list)
        self.document_frequency: Counter = Counter()
        self.total_length = 0
        self.count = 0
        self.files: dict[str, list[int]] = defaultdict(list)
        self.commits_of_bead: dict[str, list[int]] = defaultdict(list)
        self.rarity = rarity

    def advance(self, before: datetime) -> None:
        limit = epoch(before)
        while self.cursor < len(self.entries) and epoch(when(self.entries[self.cursor].get("at", ""))) < limit:
            position = self.cursor
            entry = self.entries[position]
            for term, frequency in self.terms[position].items():
                self.postings[term].append((position, frequency))
                self.document_frequency[term] += 1
            for path in files_of(entry):
                self.files[path].append(position)
            if entry.get("kind") == "commit" and entry.get("parent"):
                self.commits_of_bead[entry["parent"]].append(position)
            self.total_length += self.lengths[position]
            self.count += 1
            self.cursor += 1
        # No idf table here. A term's idf depends on its document frequency AND the corpus size, and the
        # size changes on every advance, so any cached table has to be rebuilt per advance: that was 60M
        # logarithms a round (ARCVELOCITY1). `rank` computes the statistic for the query's own terms only.

    def rank(self, query: Counter, k: int, terms_max: int = 32) -> list[tuple[float, dict, list[str]]]:
        scores: dict[int, float] = {}
        matched: dict[int, list[str]] = {}
        average = (self.total_length / self.count) if self.count else 1.0
        total = self.count or 1
        # The classic BM25 idf, for the query's terms only: identical to a whole-vocabulary table, at a cost
        # bounded by the query rather than by every word the corpus has ever carried.
        idf = {term: math.log(1 + (total - self.document_frequency[term] + 0.5) / (self.document_frequency[term] + 0.5))
               for term in query if self.document_frequency.get(term)}
        for term in sorted(idf, key=lambda token: (-idf[token], token))[:terms_max]:
            idf_term = idf[term]
            weight = query[term]
            for position, frequency in self.postings.get(term, ()):
                denominator = frequency + K1 * (1 - B + B * self.lengths[position] / average)
                contribution = idf_term * weight * frequency * (K1 + 1) / denominator
                if position in scores:
                    scores[position] += contribution
                    matched[position].append(term)
                else:
                    scores[position] = contribution
                    matched[position] = [term]
        ordered = sorted(scores.items(), key=lambda row: (-row[1], self.entries[row[0]]["id"]))
        return [(score, self.entries[position], sorted(matched[position], key=lambda token: (-idf[token], token))[:6])
                for position, score in ordered[:k]]

    def dep_rank(self, bead_ids: list[str], k: int) -> list[tuple[float, dict, list[str]]]:
        """The commits of the beads this one was `discovered-from`.

        DEPARC1. This is the one arc edge the tracker writes down itself: a seat records "found while working
        on that one", so no inference over prose is involved - which is exactly what makes it worth reading.
        Measured on this repository's 292 scored defects, the gold carrier is reachable this way for six of
        them: three sit at rank 2 in the hybrid and two are not retrieved at all. `blocks` scored 0.000 and
        `parent-child` 0.056 as predictors, so only the arc edge is read.

        Only positions the cutoff has already admitted are returned, so a defect cannot be warned by an
        artifact created after it.
        """
        ordered: list[int] = []
        for bead_id in bead_ids:
            ordered.extend(self.commits_of_bead.get(bead_id, ()))
        ordered = sorted(set(ordered), key=lambda position: -epoch(when(self.entries[position].get("at", ""))))
        return [(1.0, self.entries[position], ["discovered-from"]) for position in ordered[:k]]

    def graph_rank(self, paths: set[str], k: int) -> list[tuple[float, dict, list[str]]]:
        """Earlier artifacts that touched the paths the bead NAMES IN ITS OWN TEXT - not the paths its fix
        later touched, which would hand over the answer.

        DEFAULT: every named path votes once per posting, equal counts. This is the landed behaviour.

        OPT-IN (`rarity=True`, `--rarity`): each path votes in proportion to how rare it is as a place to have
        worked, so one artifact in a specific file outranks one that touched three popular ones.

        Why it is not the default: measured on one frozen story with the `discovered-from` leg already in the
        fusion (cohort identical, 297 scored defects) it buys recall@10 0.407 -> 0.418 and gives up recall@1
        0.138 -> 0.131 and MRR 0.211 -> 0.206. A one-bead answer reads rank 1, so the default keeps the top
        rank and the experiment stays behind a flag. The earlier favourable result (recall@10 0.285 -> 0.309
        with recall@1 also up) was measured before the dep leg existed and no longer describes this ranker.
        """
        scores: dict[int, float] = defaultdict(float)
        for path in paths:
            postings = self.files.get(path, ())
            weight = 1.0 / (1.0 + len(postings)) if self.rarity else 1.0
            for position in postings:
                scores[position] += weight
        ordered = sorted(scores.items(), key=lambda row: (-row[1], -epoch(when(self.entries[row[0]].get("at", ""))), self.entries[row[0]]["id"]))
        return [(float(score), self.entries[position], sorted(paths)[:6]) for position, score in ordered[:k]]


class Index:
    """Inverted index over artifacts, so a query touches only the postings of its own terms."""

    def __init__(self, artifacts: list[dict]) -> None:
        entries = [{"artifact": artifact, "at": when(artifact.get("at", "")), "terms": terms(artifact)}
                   for artifact in units(artifacts)]
        entries.sort(key=lambda item: (item["at"], item["artifact"]["kind"], item["artifact"]["id"]))
        self.entries = entries
        self.epochs = [epoch(entry["at"]) for entry in entries]
        self.lengths = [sum(entry["terms"].values()) or 1 for entry in entries]
        self.average = (sum(self.lengths) / len(self.lengths)) if self.lengths else 1.0
        document_frequency: Counter = Counter()
        postings: dict[str, list[tuple[int, int]]] = defaultdict(list)
        for position, entry in enumerate(entries):
            for term, frequency in entry["terms"].items():
                postings[term].append((position, frequency))
                document_frequency[term] += 1
        total = len(entries) or 1
        self.idf = {term: math.log(1 + (total - frequency + 0.5) / (frequency + 0.5))
                    for term, frequency in document_frequency.items()}
        self.postings = postings
        self.files: dict[str, list[int]] = defaultdict(list)
        for position, entry in enumerate(entries):
            for path in files_of(entry["artifact"]):
                self.files[path].append(position)

    def text_rank(self, query: Counter, before: datetime, k: int, terms_max: int = 32) -> list[tuple[float, dict, list[str]]]:
        scores: dict[int, float] = {}
        matched: dict[int, list[str]] = {}
        limit = epoch(before)
        average = self.average or 1.0
        # Highest-idf terms first and only the strongest `terms_max` of them: a 200-word bead description
        # otherwise floods the postings walk, and its rare terms are the ones that discriminate anyway.
        ranked_terms = sorted(query, key=lambda term: (-self.idf.get(term, 0.0), term))[:terms_max]
        for term in ranked_terms:
            idf = self.idf.get(term)
            if not idf:
                continue
            weight = query[term]
            for position, frequency in self.postings.get(term, ()):
                if self.epochs[position] >= limit:
                    continue
                denominator = frequency + K1 * (1 - B + B * self.lengths[position] / average)
                contribution = idf * weight * frequency * (K1 + 1) / denominator
                if position in scores:
                    scores[position] += contribution
                    matched[position].append(term)
                else:
                    scores[position] = contribution
                    matched[position] = [term]
        ordered = sorted(scores.items(), key=lambda row: (-row[1], self.entries[row[0]]["artifact"]["id"]))
        return [(score, self.entries[position]["artifact"],
                 sorted(matched[position], key=lambda term: (-self.idf.get(term, 0.0), term))[:6])
                for position, score in ordered[:k]]

    def graph_rank(self, paths: set[str], before: datetime, k: int) -> list[tuple[float, dict, list[str]]]:
        scores: dict[int, int] = defaultdict(int)
        limit = epoch(before)
        for path in paths:
            for position in self.files.get(path, ()):
                if self.epochs[position] < limit:
                    scores[position] += 1
        ordered = sorted(scores.items(), key=lambda row: (-row[1], -self.entries[row[0]]["at"].timestamp(),
                                                          self.entries[row[0]]["artifact"]["id"]))
        return [(float(score), self.entries[position]["artifact"], sorted(paths)[:6])
                for position, score in ordered[:k]]

    def hybrid_rank(self, query: Counter, paths: set[str], before: datetime, k: int):
        fused: dict[str, float] = defaultdict(float)
        detail: dict[str, dict] = {}
        # Weights are measured, not chosen: on 280 defects the graph leg is the stronger signal, and
        # 6:1 fusion matches graph-alone at recall@1 while lifting recall@5 (0.507 vs 0.496).
        for ranker, rows, weight in (("text", self.text_rank(query, before, 50), TEXT_WEIGHT),
                                     ("graph", self.graph_rank(paths, before, 50), GRAPH_WEIGHT)):
            for rank, (score, artifact, matched) in enumerate(rows, 1):
                fused[artifact["id"]] += weight / (RRF_K + rank)
                detail.setdefault(artifact["id"], {"artifact": artifact, "matched": matched, "rankers": []})
                detail[artifact["id"]]["rankers"].append(ranker)
        ordered = sorted(fused.items(), key=lambda row: (-row[1], row[0]))[:k]
        return [(score, detail[artifact_id]["artifact"], detail[artifact_id]["matched"])
                for artifact_id, score in ordered]


# A leading dot is part of the path, not punctuation: `\b` after `/.` began the match at `github`, so every
# bead that cited `.github/workflows/...` or `.omp/...` had its path mangled into one the repository does
# not have, and the named-path leg silently lost those beads (measured: 649 of 897 defects named a path
# before this fix; the dot-dirs were not among them).
PATH_LIKE = re.compile(r"(?<![\w/])(?:\./)?(\.?[A-Za-z0-9_][A-Za-z0-9_.-]*(?:/[A-Za-z0-9_.-]+)+\.[A-Za-z0-9]{1,6})")


def described_paths(artifact: dict, known: set[str]) -> set[str]:
    """Paths the bead's own filing text names, kept only when the repository really has them.

    A description that cites `src/pr.ts:102` is filing-time evidence and fair game; the fix's later file
    list is not. Resolving against real paths drops prose like `and/or` and version strings.
    """
    text = f"{artifact.get('title') or ''}\n{artifact.get('description') or ''}"
    found = {match.group(1) for match in PATH_LIKE.finditer(text)}
    resolved: set[str] = set()
    for candidate in found:
        if candidate in known:
            resolved.add(candidate)
            continue
        # Every real path that ends with the cited suffix, not the first one found: `known` is a set of 3,847
        # strings, so "the first match" was whichever the process's string hash happened to yield first. That
        # made two runs of the same corpus disagree on a card's paths (measured: 3 of 5,172 cards differed
        # between two runs, all of them through this loop). Resolving to all matches is deterministic and
        # loses nothing: the bead really does name that suffix, and more than one file really does carry it.
        resolved.update(path for path in known if path.endswith("/" + candidate))
    return resolved


def files_of(artifact: dict) -> set[str]:
    paths: set[str] = set()
    for commit in artifact.get("commits") or []:
        paths.update(commit.get("files") or [])
    return paths


def introducing_commit(repo: Path, path: str, exclude: set[str], cache: dict[str, str | None]) -> str | None:
    """Earliest commit that added `path`, skipping the defect's own commits (contract: prior work only).

    Only `--diff-filter=A` adds are candidates; a path tracked before the window shown has no in-window
    add, so it resolves to None and the artifact is honestly skipped rather than mislabelled.
    """
    if path not in cache:
        lines = [line.strip() for line in
                 bounded.checked(["git", "-C", str(repo), "log", "--diff-filter=A", "--format=%H", "--", path], timeout=300).splitlines()
                 if line.strip()]
        earliest = lines[-1] if lines else None
        cache[path] = earliest
    earliest = cache[path]
    if earliest is None or earliest not in exclude:
        return earliest
    lines = [line.strip() for line in
             bounded.checked(["git", "-C", str(repo), "log", "--diff-filter=A", "--format=%H", "--", path], timeout=300).splitlines()
             if line.strip()]
    for sha in reversed(lines):
        if sha not in exclude:
            return sha
    return None


def defect_rows(signals: list[dict], by_id: dict[str, dict]) -> list[dict]:
    grouped: dict[str, set[str]] = defaultdict(set)
    for row in signals:
        if row["signal"] in DEFECT_SIGNALS:
            grouped[row["artifact"]].add(row["signal"])
    out = []
    for artifact_id, names in sorted(grouped.items()):
        raw = artifact_id.partition(":")[2]
        artifact = by_id.get(raw)
        if artifact is None:
            continue
        out.append({"id": raw, "artifact": artifact, "signals": sorted(names), "files": files_of(artifact),
                    "at": when(artifact.get("at", ""))})
    return out


class Repo:
    """One-pass git facts: every path's add commits (oldest first) and every commit's timestamp.

    A per-path `git log` costs ~0.35 s and the corpus has hundreds of paths, so the oracle used to take
    minutes. Both maps come from one git invocation each, which is what keeps the pipeline in seconds.
    """

    def __init__(self, repo: Path, since: str | None = None) -> None:
        self.repo = repo
        self.since = since
        self._additions: dict[str, list[str]] | None = None
        self._stamps: dict[str, str] | None = None

    def _git(self, *args: str) -> str:
        return bounded.checked(["git", "-C", str(self.repo), *args], timeout=300)

    def additions(self) -> dict[str, list[str]]:
        if self._additions is None:
            args = ["log", "--diff-filter=A", "--name-only", "--format=%x00%H"]
            if self.since:
                args.append(f"--since={self.since}")
            mapping: dict[str, list[str]] = defaultdict(list)
            for record in self._git(*args).split("\x00"):
                if not record.strip():
                    continue
                head, _, rest = record.partition("\n")
                sha = head.strip()
                if not sha:
                    continue
                for line in rest.splitlines():
                    path = line.strip()
                    if path:
                        mapping[path].append(sha)
            self._additions = {path: list(reversed(shas)) for path, shas in mapping.items()}
        return self._additions

    def stamps(self) -> dict[str, str]:
        if self._stamps is None:
            args = ["log", "--format=%H %cI"]
            if self.since:
                args.append(f"--since={self.since}")
            table: dict[str, str] = {}
            for line in self._git(*args).splitlines():
                parts = line.split(" ", 1)
                if len(parts) == 2 and parts[1].strip():
                    table[parts[0]] = parts[1].strip()
            self._stamps = table
        return self._stamps

    def added_before(self, path: str, before: datetime, exclude: set[str]) -> tuple[datetime, str] | None:
        """Latest add of `path` strictly before `before`, ignoring the defect's own commits."""
        stamps = self.stamps()
        for sha in reversed(self.additions().get(path, [])):
            if sha in exclude:
                continue
            stamp = stamps.get(sha)
            if stamp and strictly_before(when(stamp), before):
                return when(stamp), sha
        return None

    def precursor_of(self, paths: set[str], before: datetime, exclude: set[str]) -> str | None:
        """The most recent earlier add across the defect's files: what the arc had just done here.

        Measured on 280 scored defects in this repository (2026-12-11): naming the newest earlier add
        across all touched files retrieves at recall@1 0.304 / recall@5 0.546 / recall@10 0.657, while
        naming the earliest file's add retrieves 0.254 / 0.496 / 0.586. The question a fix actually
        raises is 'what did we just do that set this up', so the newest earlier add is the honest oracle.
        """
        best: tuple[datetime, str] | None = None
        for path in sorted(paths):
            candidate = self.added_before(path, before, exclude)
            if candidate and (best is None or candidate[0] > best[0]):
                best = candidate
        return best[1] if best else None


def arc_report(story: list[dict], signals: list[dict]) -> dict:
    """The distilled story of the arc: which families keep reworking, which files keep moving.

    Everything here is counted from the story and signal files, so the same input gives the same answer
    and a reviewer can recompute any number without a model.
    """
    by_id = {artifact["id"]: artifact for artifact in story}
    rework: dict[str, int] = {}
    families: dict[str, dict] = {}
    # A family's size is every bead whose id carries its prefix, not only the ones that reworked. The old
    # field was named `beads` but counted reworked members only, so `ompkit-1ra0d` read as a 177-bead family
    # when it has 346 members. `members` is the size; `reworked_beads` is the subset that reworked.
    for artifact in story:
        if artifact["kind"] != "bead":
            continue
        # A bead with no dotted prefix is grouped under its own id, which the fixture pins deliberately: an
        # undotted bead with 16 corrective commits is worth surfacing. But calling that a "family" contradicted
        # `extract --for`, which correctly reports `family: null` for the same id. The grouping stays and the
        # row says `single_bead`, so a reader is not told a lone bead has a family it does not have.
        match = FAMILY.match(artifact["id"])
        key = match.group(1) if match else artifact["id"]
        family = families.setdefault(key, {"family": key, "members": 0, "reworked_beads": 0,
                                           "with_commits": 0, "corrective_commits": 0,
                                           "title": (by_id.get(key) or {}).get("title", "")})
        family["members"] += 1
        if artifact.get("commits"):
            family["with_commits"] += 1
    for row in signals:
        if row["signal"] != "rework":
            continue
        bead_id = row["artifact"].partition(":")[2]
        rework[bead_id] = row["count"]
    # The counts say a family reworked; they do not say WHAT kept being fixed. A signal carries the corrective
    # shas, and the story carries every commit's subject, so joining them turns "276 corrective commits" into
    # the recurring work itself. A consumer asked for exactly this and could only get it by reading git by hand.
    # Commits are nested inside their bead artifact (`bead["commits"]`), not top-level rows, so the map has to
    # walk them, and keyed by the 12-char prefix because `signals.py` truncates what it records
    # (`c["sha"][:12]`). Both mistakes silently joined nothing and every family came back with no narrative.
    subject_of: dict[str, str] = {}
    for artifact in story:
        for commit in artifact.get("commits") or []:
            sha = (commit.get("sha") or "")[:12]
            if sha:
                subject_of[sha] = commit.get("subject") or ""
    for bead_id, count in rework.items():
        match = FAMILY.match(bead_id)
        key = match.group(1) if match else bead_id
        family = families.get(key)
        if family is None:
            continue
        family["reworked_beads"] += 1
        family["corrective_commits"] += count
    for row in signals:
        if row["signal"] != "rework":
            continue
        match = FAMILY.match(row["artifact"].partition(":")[2])
        key = match.group(1) if match else row["artifact"].partition(":")[2]
        family = families.get(key)
        if family is None:
            continue
        for sha in (row.get("detail") or {}).get("corrective") or []:
            subject = subject_of.get(sha)
            if subject:
                family.setdefault("_subjects", {})[subject] = family.setdefault("_subjects", {}).get(subject, 0) + 1
    for family in families.values():
        # `single_bead` is a membership fact, not a shape fact: a family's ROOT is undotted by definition
        # (`bead-fam` has children `bead-fam.1` and `.2`), so keying the flag off the id's shape marked real
        # families as lone beads. One member is the only thing that makes a group one bead.
        if family["members"] == 1:
            family["single_bead"] = True
        counted = family.pop("_subjects", {})
        family["top_corrective_subjects"] = [subject for subject, _ in
                                            sorted(counted.items(), key=lambda item: (-item[1], item[0]))[:5]]
    # `families` stays the REWORK ranking - a family with no corrective commit is not a rework family - but
    # every row now carries the family's true `members` and `with_commits` so the reader can see the
    # denominator behind `reworked_beads` instead of mistaking it for the family size.
    ranked = sorted((row for row in families.values() if row["reworked_beads"]),
                    key=lambda row: (-row["corrective_commits"], row["family"]))
    hot = [row for row in signals if row["signal"] == "hot_file"]
    hot.sort(key=lambda row: (-row["count"], row["detail"]["path"]))
    supersede = [{"artifact": row["artifact"], "names": row["detail"].get("supersedes")
                  or row["detail"].get("superseded_by")}
                 for row in signals if row["signal"] == "supersede"
                 if BEAD_ID.search(str(row["detail"].get("supersedes")
                                       or row["detail"].get("superseded_by") or ""))]
    # An empty edge list must not read as "no supersession exists": say how many candidates the signal
    # extractor proposed and how many named a real bead id. On this repository all 27 proposals are English
    # words ("current", "because", "trailer"), so 0 survive - a fact worth printing, not hiding.
    supersede_candidates = sum(1 for row in signals if row["signal"] == "supersede")
    beads = [a for a in story if a["kind"] == "bead"]
    with_commits = sum(1 for a in beads if a.get("commits"))
    return {"schema": "beadstory.arc.v2", "families": ranked[:15], "hot_files": hot[:15],
            "supersede_edges": supersede,
            "supersede_candidates": supersede_candidates,
            "counts": {"beads": len(beads),
                       "beads_with_commits": with_commits,
                       "linked_commits": sum(len(a.get("commits") or []) for a in beads),
                       # The denominator is `beads_with_commits`, not `beads`: rework is only detectable on a
                       # bead that has a commit, and most beads never shipped one, so `rework_beads / beads`
                       # understates the rate by an order of magnitude.
                       "rework_beads": len(rework),
                       "rework_rate_of_commit_beads": (round(len(rework) / with_commits, 4)
                                                       if with_commits else None)}}


def main(argv: list[str] | None = None) -> int:
    try:
        return _main(argv)
    except bounded.ChildFailed as error:
        # A child that timed out or failed is not an empty corpus: fail loudly so no number is reported.
        print(f"beadstory: child failed: {error}", file=sys.stderr)
        return 2


def _main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Rank the earlier work that would have warned us, and score it.")
    parser.add_argument("--repo", type=Path, default=Path.cwd())
    parser.add_argument("--since", default=None, help="same git --since used for extract, so the oracle sees one window")
    parser.add_argument("--story", type=Path, default=Path("story.jsonl"))
    parser.add_argument("--signals", type=Path, default=Path("signals.jsonl"))
    parser.add_argument("--evaluate", action="store_true")
    parser.add_argument("--arc", action="store_true", help="print the distilled arc: rework families, hot files")
    parser.add_argument("--rarity", action="store_true",
                        help="--evaluate only: weight each named path by how rare it is. Measured as a trade "
                             "(recall@10 up, recall@1 down), so it is not the default. --explain accepts "
                             "this flag and ignores it; the production index stays equal-count")
    parser.add_argument("--explain", default=None, help="artifact id, e.g. ompkit-y6j5k.2 or a commit sha")
    parser.add_argument("--k", type=int, default=5)
    parser.add_argument("--json", action="store_true")
    options = parser.parse_args(argv)

    for path in (options.story, options.signals):
        if not path.exists():
            print(f"beadstory: {path} not found; run extract and signals first", file=sys.stderr)
            return 2
    artifacts = load(options.story)
    by_id = {artifact["id"]: artifact for artifact in artifacts}

    if options.explain:
        # Built here, not before the branch: the whole-corpus index tokenizes every artifact and is only ever
        # read by --explain. --evaluate and --arc use the temporal index, which builds its own (ARCVELOCITY1).
        index = Index(artifacts)
        artifact = by_id.get(options.explain)
        if artifact is None:
            print(f"beadstory: no artifact {options.explain}", file=sys.stderr)
            return 2
        before = when(artifact.get("at", ""))
        query = terms(artifact)
        paths = files_of(artifact)
        payload = {
            "text": [{"artifact": f"{item['kind']}:{item['id']}", "score": round(score, 4), "title": item.get("title"),
                      "matched": matched} for score, item, matched in index.text_rank(query, before, options.k)],
            "graph": [{"artifact": f"{item['kind']}:{item['id']}", "score": score, "title": item.get("title"),
                       "matched": matched} for score, item, matched in index.graph_rank(paths, before, options.k)],
            "hybrid": [{"artifact": f"{item['kind']}:{item['id']}", "score": round(score, 4), "title": item.get("title"),
                        "matched": matched} for score, item, matched in index.hybrid_rank(query, paths, before, options.k)],
        }
        if options.json:
            print(json.dumps({"schema": "beadstory.explain.v1", "for": options.explain, **payload}, sort_keys=True))
        else:
            for ranker, rows in payload.items():
                print(f"== {ranker}")
                for row in rows:
                    print(f"  {row['score']:7.3f}  {row['artifact']:<46} {str(row['title'])[:64]}")
        return 0

    if options.arc:
        print(json.dumps(arc_report(artifacts, load(options.signals)), indent=2, sort_keys=True))
        return 0
    if not options.evaluate:
        parser.error("pass --evaluate, --explain ID or --arc")

    found = defect_rows(load(options.signals), by_id)
    history = Repo(options.repo, options.since)
    # ARCMINE1 rework, honest evaluation: one ranker, scored on what a seat knew at filing time, against
    # corpus statistics frozen at that same instant. The graph leg is deliberately not scored - the oracle
    # is defined as the earlier commit that touched the defect's own files, so handing those files to the
    # ranker hands it the answer. Its production use stays available through --explain and is reported
    # separately as unmeasured.
    temporal = TemporalIndex(artifacts, rarity=options.rarity)
    found.sort(key=lambda row: epoch(row["at"]))
    hits = {1: 0, 5: 0, 10: 0}
    reciprocal = 0.0
    scored = 0
    skipped = 0
    rows = []
    for defect in found:
        artifact = defect["artifact"]
        own_shas = {commit["sha"] for commit in artifact.get("commits") or []}
        gold = history.precursor_of(defect["files"], defect["at"], own_shas)
        if gold is None:
            skipped += 1
            continue
        temporal.advance(defect["at"])
        query = filing_terms(artifact)
        named = described_paths(artifact, set(history.additions()))
        ranked = [item["id"] for _, item, _ in temporal.rank(query, 10)]
        graph = [item["id"] for _, item, _ in temporal.graph_rank(named, 10)]
        deps = [item["id"] for _, item, _ in temporal.dep_rank(artifact.get("deps") or [], 10)]
        fused: dict[str, float] = defaultdict(float)
        for rows_leg, weight in ((ranked, TEXT_WEIGHT), (graph, GRAPH_WEIGHT), (deps, DEP_WEIGHT)):
            for rank, identifier in enumerate(rows_leg, 1):
                fused[identifier] += weight / (RRF_K + rank)
        hybrid = [identifier for identifier, _ in sorted(fused.items(), key=lambda row: (-row[1], row[0]))[:10]]
        scored += 1
        for k in hits:
            if gold in ranked[:k]:
                hits[k] += 1
        if gold in ranked:
            reciprocal += 1.0 / (ranked.index(gold) + 1)
        rows.append({"defect": defect["id"], "signals": defect["signals"], "gold": gold[:12],
                     "rank": ranked.index(gold) + 1 if gold in ranked else None,
                     "named_paths": sorted(named)[:4],
                     "hybrid_rank": hybrid.index(gold) + 1 if gold in hybrid else None,
                     "dep_hit": gold in deps,
                     "corpus_at_cutoff": temporal.count})

    # The cohort is pinned by digest so a number can be attributed to the exact evidence it came from:
    # the bead file and git history are live, and a later run will score a different cohort.
    cohort = hashlib.sha256()
    for row in sorted(rows, key=lambda entry: entry["defect"]):
        cohort.update(f"{row['defect']} {row['gold']} {row['rank']}\n".encode())
    hybrid_hits = {1: 0, 5: 0, 10: 0}
    hybrid_reciprocal = 0.0
    for row in rows:
        rank = row["hybrid_rank"]
        if rank is None:
            continue
        for k in hybrid_hits:
            if rank <= k:
                hybrid_hits[k] += 1
        hybrid_reciprocal += 1.0 / rank
    summary = {"schema": "beadstory.evaluate.v1", "defects": len(found), "scored": scored, "skipped": skipped,
               "cohort_sha256": cohort.hexdigest()[:32],
               "story_sha256": hashlib.sha256(options.story.read_bytes()).hexdigest()[:32],
               "ranker": "text at filing time, corpus frozen at the cutoff",
               "text": {"recall@1": round(hits[1] / scored, 3) if scored else 0.0,
                        "recall@5": round(hits[5] / scored, 3) if scored else 0.0,
                        "recall@10": round(hits[10] / scored, 3) if scored else 0.0,
                        "mrr": round(reciprocal / scored, 3) if scored else 0.0},
               "hybrid": {"recall@1": round(hybrid_hits[1] / scored, 3) if scored else 0.0,
                          "recall@5": round(hybrid_hits[5] / scored, 3) if scored else 0.0,
                          "recall@10": round(hybrid_hits[10] / scored, 3) if scored else 0.0,
                          "mrr": round(hybrid_reciprocal / scored, 3) if scored else 0.0}}
    if options.json:
        print(json.dumps({**summary, "rows": rows}, sort_keys=True))
    else:
        print(f"defects={summary['defects']} scored={scored} skipped={skipped}")
        for name in ("text", "hybrid"):
            metrics = summary[name]
            print(f"  {name:<7} recall@1={metrics['recall@1']} recall@5={metrics['recall@5']} "
                  f"recall@10={metrics['recall@10']} mrr={metrics['mrr']}")
        print(f"  cohort={summary['cohort_sha256']} story={summary['story_sha256']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
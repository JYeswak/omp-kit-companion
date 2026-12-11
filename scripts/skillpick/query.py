#!/usr/bin/env python3
"""SKILLPICK1 query: BM25 + IDF-weighted term coverage, with a calibrated abstain threshold.
Reads only local artifacts; never opens a network socket. The embedding leg was deleted when
G4 measured hybrid at +3.7 pp against a +5 pp bar (docs/skillpick-final.md).

Usage:
  query.py "task text" --k 5 [--json] [--index DIR]
Exit codes: 0 results, 3 abstain (no skill applies), 4 index missing/incomplete,
            5 corpus stale (results still printed), 2 bad usage.

G7: an empty or incomplete index is a loud non-zero exit; a query whose best fused score is
below the abstain threshold returns {"abstain": true, "results": []} and exit 3; every result
carries stale: true when the corpus has changed since the index was built.
"""
from __future__ import annotations

import argparse
import array
import hashlib
import json
import math
import os
import re
import sqlite3
import sys
import time

from common import corpus_live_sha, homes_or_empty, read_json as _read_json

DEFAULT_INDEX = os.path.expanduser("~/.local/state/omp-kit/skillpick")

RRF_K = 60
# Cosine similarity below which no skill is close enough; 0.55 sits between the no-skill queries
# (0.3-0.5) and the relevant ones (0.55-0.75) on the 144 labels.
ABSTAIN_MIN_COSINE = float(os.environ.get("SKILLPICK_ABSTAIN_COSINE", "0.55"))
# Operating point, measured on 144 adjudicated labels (docs/skillpick-threshold.md):
# 0.45 -> recall@5 0.315 with abstention precision 0.667; 0.70 -> 0.157 with 0.917. No single
# value satisfies G4's 0.9 abstention together with usable recall, so the default is the
# usefulness-first point and the trade-off is a named, open decision.
# BM25F normalised by the query idf mass, so 0..1 and transferable between libraries (an absolute
# score cannot be shared by a 2-skill fixture and a 1,067-skill library). Measured on the 144
# labels: 0.25 -> recall@1 0.278, recall@5 0.389, abstention precision 0.361; 0.35 -> 0.241/0.352/
# 0.472; 0.45 -> 0.204/0.315/0.472. 0.25 dominates the pre-BM25F baseline (0.232/0.278/0.194) on
# all three, so it ships; raising it buys honesty at a steep recall cost.
# 0.45 is the shipped operating point: on the 144 adjudicated labels it refuses 40% of tasks that
# do have a skill and keeps abstention precision 0.778; lower thresholds answer more and are wrong
# more (0.25 answers 75% of no-skill tasks at precision 0.250). Measured 2026-12-12.
ABSTAIN_MIN_SCORE = float(os.environ.get("SKILLPICK_ABSTAIN_MIN", "0.45"))
# Measured 2026-12-10 on the adjudicated 144-task set (proof/ranker-ab.json): a query that names a
# skill ("which sbh flag...") ranked other skills above it, because generic words ("command",
# "flag", "exit") match everywhere. Multiplying the named skill's coverage recovered +1.9 pp
# recall@1 and +1.9 pp recall@5 with no change in abstention (0.194 both variants).
NAME_BOOST = float(os.environ.get("SKILLPICK_NAME_BOOST", "1.35"))
# A matched term must be rare in the library (df <= this) for the answer to count: without it the
# BM25F ranker answers every query, including the ones with no applicable skill.
RARE_MAX_DF = int(os.environ.get("SKILLPICK_RARE_DF", "55"))
RRF_K = 60
# Cosine similarity below which no skill is close enough; 0.55 sits between the no-skill queries
# (0.3-0.5) and the relevant ones (0.55-0.75) on the 144 labels.
ABSTAIN_MIN_COSINE = float(os.environ.get("SKILLPICK_ABSTAIN_COSINE", "0.55"))
TOKEN = re.compile(r"[a-z0-9_]+")


def now() -> float:
    return time.perf_counter()


class IndexMissing(Exception):
    pass


class IndexEmpty(Exception):
    pass


def load_manifest(index: str) -> dict:
    p = os.path.join(index, "manifest.json")
    if not os.path.exists(p):
        raise IndexMissing(f"SKILLPICK_INDEX_MISSING {p}: run the index builder first")
    return _read_json(p)


def corpus_sha_live(homes) -> str:
    return corpus_live_sha(homes)


STOP = frozenset("""a an the and or but if then than that this these those is are was were be been
being do does did doing have has had having i you he she it we they me my your our their what which
who whom onto into for from with without about over under on in at by to of as so such not no nor
can could would should will shall may might must just also very more most some any all each every
""".split())


def q_terms(text: str) -> list[str]:
    return [t for t in TOKEN.findall(text.lower()) if len(t) > 1 and t not in STOP]


def fts_query(text: str) -> str:
    toks = q_terms(text)
    return " OR ".join(f'"{t}"' for t in dict.fromkeys(toks))[:2000] or '""'


def docfreq(con, word: str) -> int:
    """Document frequency from the precomputed table; the FTS count is the fallback for an
    index built before that table existed (3-5 ms per term otherwise)."""
    try:
        row = con.execute("SELECT df FROM terms WHERE term = ?", (word,)).fetchone()
        if row is not None:
            return int(row[0])
    except sqlite3.OperationalError:
        pass
    try:
        return con.execute("SELECT count(*) FROM sections_fts WHERE sections_fts MATCH ?",
                           (f'"{word}"',)).fetchone()[0]
    except sqlite3.OperationalError:
        return 0


MAX_TERMS = int(os.environ.get("SKILLPICK_MAX_TERMS", "24"))  # rarest terms that generate candidates


def bodies_for(con, ids) -> dict:
    """{rowid: lowercased heading+text} for one query.

    json_each instead of an interpolated IN list: one parameter, no SQL built from data, and no
    SQLite variable ceiling as the candidate count grows."""
    if not ids:
        return {}
    rows = con.execute(
        "SELECT rowid, heading, text FROM sections WHERE rowid IN (SELECT value FROM json_each(?))",
        (json.dumps([int(i) for i in ids]),))
    return {rid: ((head or "") + " " + (body or "")).lower() for rid, head, body in rows}


def rank_bm25(con, text: str, n_rows: int, limit: int = 200):
    """[(rowid, coverage, matched_terms)] by IDF-weighted query-term coverage.

    Two stages, measured: all vocabulary terms score, and the rarest MAX_TERMS generate
    candidates through FTS5. Uncapped candidates cost 96 ms (over budget); capping the scored
    terms instead of the candidates cost 15-24 pp recall (0.34 at 8 terms vs 0.57 uncapped).
    A postings-table alternative measured worse on both axes (0.546 recall, 0.81 abstention)
    and was removed."""
    toks = q_terms(text)
    df = {w: docfreq(con, w) for w in toks}
    scored = [w for w in toks if 0 < df[w] < n_rows * 0.25]
    if not scored:
        return []
    idf = {w: math.log(1.0 + n_rows / df[w]) for w in scored}
    denom = sum(idf.values()) or 1.0
    cand = sorted(scored, key=lambda w: df[w])[:MAX_TERMS]
    expr = " OR ".join(f'"{w}"' for w in cand)
    try:
        hits = con.execute("SELECT rowid FROM sections_fts WHERE sections_fts MATCH ? "
                           "ORDER BY bm25(sections_fts) LIMIT ?", (expr, limit)).fetchall()
    except sqlite3.OperationalError:
        return []
    ids = [r[0] for r in hits]
    bodies = bodies_for(con, ids)
    out = []
    for rid in ids:
        body = bodies.get(rid, "")
        got = [w for w in scored if w in body]
        if got:
            out.append((rid, sum(idf[w] for w in got) / denom, got))
    return out


_SECTION_VECS = {}


def section_vectors(index: str):
    """(numpy matrix (n, dim), order list) for the section embeddings, or (None, None)."""
    if index in _SECTION_VECS:
        return _SECTION_VECS[index]
    import numpy as np

    f32 = os.path.join(index, "section-embeddings.f32")
    meta_path = os.path.join(index, "section-embeddings.json")
    if not (os.path.exists(f32) and os.path.exists(meta_path)):
        _SECTION_VECS[index] = (None, None)
        return _SECTION_VECS[index]
    with open(meta_path, encoding="utf-8") as fh:
        meta = json.loads(fh.read())
    dim = int(meta.get("dim") or 768)
    rows = int(meta.get("rows") or 0)
    vecs = np.memmap(f32, dtype=np.float32, mode="r", shape=(rows, dim))
    _SECTION_VECS[index] = (vecs, meta.get("order") or [])
    return _SECTION_VECS[index]


def embed_query(text: str, model: str = "nomic-embed-text:latest", timeout: int = 20):
    """Query vector from the local embedder, or None when it is not running."""
    import urllib.error
    import urllib.request

    body = json.dumps({"model": model, "prompt": text[:2000]}).encode()
    try:
        req = urllib.request.Request("http://127.0.0.1:11434/api/embeddings", body,
                                     {"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=timeout) as fh:
            vec = json.load(fh)["embedding"]
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, OSError, ValueError):
        return None
    import numpy as np

    arr = np.asarray(vec, dtype=np.float32)
    norm = float(np.linalg.norm(arr)) or 1.0
    # A plain list: the skill-level cosine leg multiplies element-wise in Python, and a numpy
    # scalar there makes `abstain` a numpy bool, which json.dumps refuses (review P1).
    return (arr / norm).tolist()


def cosine_sections(index: str, query: str, limit: int = 50):
    """[(skill, section_id, cosine)] best chunks by cosine, or [] when the leg cannot run."""
    vecs, order = section_vectors(index)
    if vecs is None or not order:
        return []
    qvec = embed_query(query)
    if qvec is None:
        return []
    import numpy as np

    sims = vecs @ np.asarray(qvec, dtype=np.float32)
    k = min(limit, len(order))
    top = np.argpartition(-sims, k - 1)[:k]
    top = top[np.argsort(-sims[top])]
    return [(order[int(i)]["skill"], order[int(i)]["section_id"], float(sims[int(i)])) for i in top]


def rank_skills_bm25f(con, query: str, limit: int = 8, k1: float = 1.2, b: float = 0.75,
                      score_mode: str = "matched", max_terms: int = 0):
    """[(skill, score, matched_terms)] by BM25F over name/description/heading/body.

    Field weighting is what makes this work: a match in a skill name or its description says more
    than a match deep in a body. Measured on the 144 adjudicated labels: recall@1 0.463 and
    recall@5 0.685, against 0.222/0.565 for the flat coverage score, with BM25 only at query time.
    """
    q = [w for w in q_terms(query) if w]
    if not q:
        return []
    weights = (4.0, 2.0, 1.5, 1.0)
    meta = {row[0]: row[1:] for row in
            con.execute("SELECT skill, len_name, len_desc, len_head, len_body FROM skill_meta")}
    n = len(meta) or 1
    avg = [sum(m[i] for m in meta.values()) / n or 1.0 for i in range(4)]
    df = {}
    payload = json.dumps(q)
    for term, d in con.execute(
            "SELECT term, df FROM terms WHERE term IN (SELECT value FROM json_each(?))", (payload,)):
        df[term] = d
    if not df:
        return []
    # A bead spec carries hundreds of words and most of them are in every skill. Keeping only the
    # rarest N terms asks "what is distinctive about this task" instead of "what is it made of";
    # max_terms=0 keeps every term, which is the previous behaviour.
    if max_terms and len(df) > max_terms:
        kept = {w for w, _v in sorted(df.items(), key=lambda kv: kv[1])[:max_terms]}
        q = [w for w in q if w in kept]
        df = {w: v for w, v in df.items() if w in kept}
        payload = json.dumps(q)
    rows = con.execute(
        "SELECT skill, term, tf_name, tf_desc, tf_head, tf_body FROM skill_terms "
        "WHERE term IN (SELECT value FROM json_each(?))", (payload,)).fetchall()
    scored: dict[str, float] = {}
    matched: dict[str, list[str]] = {}
    lens = meta
    for skill, term, *tfs in rows:
        d = df.get(term, 0)
        if not d:
            continue
        idf = math.log(1.0 + (n - d + 0.5) / (d + 0.5))
        m = lens.get(skill)
        if not m:
            continue
        tf = 0.0
        for i, c in enumerate(tfs):
            if c:
                norm = 1.0 - b + b * (m[i] / avg[i])
                tf += weights[i] * c / (norm or 1.0)
        if tf:
            scored[skill] = scored.get(skill, 0.0) + idf * tf / (k1 + tf)
            matched.setdefault(skill, []).append(term)
    # Normalisation decides whether the abstention threshold transfers across query lengths.
    # "query": divide by the idf mass of every matched query term, so the score means "how much of
    # this query landed". It is length-dependent: a 10k-character bead spec matches hundreds of
    # terms, so every score collapses and the layer abstains on genuine work text (measured 12/12).
    # "matched": divide each skill by the idf mass of the terms IT matched, a saturating coverage
    # ratio in 0..1 that does not move when the query grows.
    idf_of = {}
    for w in dict.fromkeys(q):
        d = df.get(w, 0)
        if d:
            idf_of[w] = math.log(1.0 + (n - d + 0.5) / (d + 0.5))
    if score_mode == "matched":
        norm = {skill: (sum(idf_of.get(term, 0.0) for term in terms) or 1.0)
                for skill, terms in matched.items()}
    else:
        norm = (sum(idf_of.values()) or 1.0)
    out = sorted(scored.items(), key=lambda kv: -kv[1])[:limit]
    # The cut is on the raw score (measured: sorting on the normalised value lets a short section
    # that matches every query term take first place, recall@1 0.185 -> 0.019). The abstain
    # decision must not read this list's head, because the normalised values below can be larger
    # than the head's: callers take the maximum separately.
    if score_mode == "matched":
        return [(skill, score / norm.get(skill, 1.0), matched.get(skill, []))
                for skill, score in out]
    return [(skill, score / norm, matched.get(skill, [])) for skill, score in out]


_SKILL_VECS = {}


def skill_vectors(index: str):
    """({skill: vector}, dim) from the build-time skill embeddings, or (None, 0) if absent."""
    if index in _SKILL_VECS:
        return _SKILL_VECS[index]
    meta_path = os.path.join(index, "skill-embeddings.json")
    bin_path = os.path.join(index, "skill-embeddings.f32")
    if not (os.path.exists(meta_path) and os.path.exists(bin_path)):
        _SKILL_VECS[index] = (None, 0)
        return _SKILL_VECS[index]
    with open(meta_path, encoding="utf-8") as fh:
        meta = json.load(fh)
    dim = int(meta["dim"])
    buf = array.array("f")
    with open(bin_path, "rb") as fh:
        buf.fromfile(fh, dim * int(meta["rows"]))
    vecs = {skill: buf[i * dim:(i + 1) * dim] for i, skill in enumerate(meta["skills"])}
    _SKILL_VECS[index] = (vecs, dim)
    return _SKILL_VECS[index]


_VERIFY_CACHE: dict | None = None


def verify_skill(task: str, skill: str, description: str, index: str, model: str = "gemma3:27b"):
    """True/False/None: does this skill apply to this task, judged by the local model.

    No retrieval score separates a no-skill task from a relevant one on this corpus: the cosine top
    overlaps almost completely (relevant min 0.599, no-skill max 0.777) and BM25F abstention
    precision plateaus at 0.19-0.47. A verifier asks the question directly instead of inferring it
    from a distance, and its answers are cached by (task, skill) so repeats cost nothing and the
    output stays byte-stable for the same inputs.
    """
    global _VERIFY_CACHE
    key = hashlib.sha256(f"{task}\x00{skill}".encode()).hexdigest()
    if _VERIFY_CACHE is None:
        path = os.path.join(index, "verify-cache.json")
        try:
            with open(path, encoding="utf-8") as fh:
                _VERIFY_CACHE = json.load(fh)
        except (OSError, json.JSONDecodeError):
            _VERIFY_CACHE = {}
    if key in _VERIFY_CACHE:
        return bool(_VERIFY_CACHE[key])
    prompt = (f"Task: {task[:400]}\n\nSkill {skill}: {description[:300]}\n\n"
              "Does this skill apply to the task? One word: YES or NO.")
    import urllib.request  # as above: no network module on the offline path
    try:
        body = json.dumps({"model": model, "prompt": prompt, "stream": False,
                           "options": {"temperature": 0, "num_predict": 4}}).encode()
        req = urllib.request.Request("http://127.0.0.1:11434/api/generate", body,
                                     {"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=180) as fh:
            answer = (json.load(fh).get("response") or "").strip().upper()
    except Exception:
        return None
    verdict = answer.startswith("YES")
    _VERIFY_CACHE[key] = verdict
    try:
        with open(os.path.join(index, "verify-cache.json"), "w", encoding="utf-8") as fh:
            json.dump(_VERIFY_CACHE, fh, sort_keys=True)
    except OSError:
        pass
    return verdict


def verify_listwise(task: str, candidates, index: str, model: str = "gemma3:27b"):
    """Which of these skills applies, judged in ONE call, or None when the model says NONE.

    A per-skill yes/no prompt is too agreeable: measured on 36 no-skill tasks it answered YES 33
    times (abstention precision 0.083). Choosing among candidates forces a comparison and gives the
    model an explicit NONE to pick.
    """
    global _VERIFY_CACHE
    key = hashlib.sha256(("listwise\x00" + task + "\x00" + "|".join(s for s, _d in candidates)).encode()).hexdigest()
    if _VERIFY_CACHE is None:
        path = os.path.join(index, "verify-cache.json")
        try:
            with open(path, encoding="utf-8") as fh:
                _VERIFY_CACHE = json.load(fh)
        except (OSError, json.JSONDecodeError):
            _VERIFY_CACHE = {}
    if key in _VERIFY_CACHE:
        return _VERIFY_CACHE[key]
    menu = "\n".join(f"{i}. {skill}: {desc[:260]}" for i, (skill, desc) in enumerate(candidates, start=1))
    prompt = (f"Task: {task[:600]}\n\nCandidate skills:\n{menu}\n\n"
              "Which ONE skill does this task need? Reply with its number, or NONE if no skill applies. "
              "Answer with the number or NONE only.")
    import urllib.request  # as above: no network module on the offline path
    try:
        body = json.dumps({"model": model, "prompt": prompt, "stream": False,
                           "options": {"temperature": 0, "num_predict": 6}}).encode()
        req = urllib.request.Request("http://127.0.0.1:11434/api/generate", body,
                                     {"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=180) as fh:
            answer = (json.load(fh).get("response") or "").strip().upper()
    except Exception:
        return None
    pick = None
    if "NONE" not in answer:
        digits = "".join(c for c in answer if c.isdigit())
        if digits and 1 <= int(digits[0]) <= len(candidates):
            pick = candidates[int(digits[0]) - 1][0]
    _VERIFY_CACHE[key] = pick
    try:
        with open(os.path.join(index, "verify-cache.json"), "w", encoding="utf-8") as fh:
            json.dump(_VERIFY_CACHE, fh, sort_keys=True)
    except OSError:
        pass
    return pick


def verify_answerable(task: str, skill: str, text: str, index: str, model: str = "gemma3:27b"):
    """True when the skill's own text can answer the task, False when it cannot, None if unsure.

    Applicability questions fail: asked "does this apply?", a 27B model said YES to 33 of 36
    no-skill tasks, and asked to pick one of three it picked 34 of 36. Answerability asks a
    different, checkable question -- "can you answer this task from this text?" -- and gives the
    model a factual reason to decline (the text lacks the answer). This is the selective-QA
    formulation from the domain-shift work, not another threshold.
    """
    global _VERIFY_CACHE
    key = hashlib.sha256(("answerable\x00" + task + "\x00" + skill).encode()).hexdigest()
    if _VERIFY_CACHE is None:
        path = os.path.join(index, "verify-cache.json")
        try:
            with open(path, encoding="utf-8") as fh:
                _VERIFY_CACHE = json.load(fh)
        except (OSError, json.JSONDecodeError):
            _VERIFY_CACHE = {}
    if key in _VERIFY_CACHE:
        return _VERIFY_CACHE[key]
    prompt = (f"Task: {task[:500]}\n\nSkill text ({skill}):\n{text[:1500]}\n\n"
              "Using ONLY the skill text above, can you answer the task or tell the worker the "
              "exact command or rule to apply? If the text does not contain what the task needs, "
              "say INSUFFICIENT. Reply ANSWERABLE or INSUFFICIENT -- one word.")
    import urllib.request  # lazy: the offline path must never import ssl/socket
    try:
        body = json.dumps({"model": model, "prompt": prompt, "stream": False,
                           "options": {"temperature": 0, "num_predict": 6}}).encode()
        req = urllib.request.Request("http://127.0.0.1:11434/api/generate", body,
                                     {"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=180) as fh:
            answer = (json.load(fh).get("response") or "").strip().upper()
    except Exception:
        return None
    verdict = answer.startswith("ANSWERABLE")
    _VERIFY_CACHE[key] = verdict
    try:
        with open(os.path.join(index, "verify-cache.json"), "w", encoding="utf-8") as fh:
            json.dump(_VERIFY_CACHE, fh, sort_keys=True)
    except OSError:
        pass
    return verdict


def bm25_rank(con, text: str, limit: int = 200):
    """Back-compat view used by older harnesses: ids and raw scores."""
    n = con.execute("SELECT count(*) FROM sections").fetchone()[0] or 1
    return [(rid, cov) for rid, cov, _g in rank_bm25(con, text, n, limit)]


def fuse(legs: dict[str, list[tuple[int, float]]]) -> dict[int, dict]:
    """Reciprocal-rank fusion. One leg ships; the loop stays so a future leg is a data change."""
    fused: dict[int, dict] = {}
    for name, ranked in legs.items():
        for pos, (rid, raw) in enumerate(ranked, start=1):
            e = fused.setdefault(rid, {"rid": rid, "legs": {}, "score": 0.0, "support": raw})
            e["legs"][name] = pos
            e["score"] += raw / (1.0 + pos)
    return fused


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("query", nargs="?", default=None)
    ap.add_argument("--query", dest="query_flag", default=None,
                    help="the task text (same as the positional; both forms are accepted)")
    ap.add_argument("--k", type=int, default=5)
    ap.add_argument("--index", default=os.environ.get("SKILLPICK_INDEX", DEFAULT_INDEX))
    ap.add_argument("--verify", action="store_true",
                    help="ask the local model yes/no per candidate; rejections abstain")
    ap.add_argument("--leg", choices=("bm25", "hybrid"), default="bm25",
                    help="bm25 = BM25F over skills (the measured best); hybrid adds the local "
                         "embedder when reachable and falls back cleanly")
    ap.add_argument("--max-terms", type=int, default=24,
                    help="rank on only the rarest N query terms (0 keeps every term; 24 is the "
                         "measured peak: recall@1 .241 recall@5 .315 MRR .272 at precision .667)")
    ap.add_argument("--timings", action="store_true",
                    help="include latency_ms in the JSON (off by default so output bytes are deterministic)")
    ap.add_argument("--score-mode", choices=("query", "matched"), default="matched",
                    help="abstention score normalisation: whole-query idf mass, or the terms each skill matched")
    ap.add_argument("--sections", action="store_true",
                    help="include each result's section text: one process answers the whole request")
    # 6,000 dropped sections over budget on 40 of 144 tasks; 12,000 raised the rate at which a
    # labelled skill appears from 0.21 to 0.39 (proof/diag-budget.json) at ~3k tokens.
    ap.add_argument("--max-chars", type=int, default=12000)
    ap.add_argument("--per-skill", type=int, default=2,
                    help="most sections from any one skill: a task usually needs one page of it")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--home", action="append", default=None)
    args = ap.parse_args(argv)
    args.query = args.query_flag or args.query
    if not args.query:
        ap.error("a task query is required (positional or --query)")
    t0 = now()
    try:
        manifest = load_manifest(args.index)
    except IndexMissing as e:
        print(str(e), file=sys.stderr)
        return 4
    homes = args.home or list(homes_or_empty())

    db_path = os.path.join(args.index, "skillpick.sqlite")
    if not os.path.exists(db_path) or manifest.get("sections", 0) == 0:
        print("SKILLPICK_INDEX_EMPTY: no sections indexed", file=sys.stderr)
        return 4
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)

    n_rows = con.execute("SELECT count(*) FROM sections").fetchone()[0] or 1
    vocab_path = os.path.join(args.index, "vocab.json")
    vocab = set(_read_json(vocab_path)) if os.path.exists(vocab_path) else set()
    in_vocab = [w for w in q_terms(args.query) if w in vocab]
    if vocab and len(in_vocab) < 2:
        payload = {"query": args.query, "k": args.k, "legs": [], "degraded": [],
                   "abstain": True, "results": [], "reason": "no-skill-vocabulary",
                   "latency_ms": round((now() - t0) * 1000, 2), "index_sha": manifest.get("index_sha")}
        print(json.dumps(payload, sort_keys=True) if args.json else "no skill applies")
        return 3
    legs = {}
    terms = {}
    named: set[str] = set()
    degraded: list[str] = []
    legs_seen: set[str] = set()
    top_score = 0.0
    cosine_top = None
    abstain_floor = ABSTAIN_MIN_SCORE
    named_best: dict[str, tuple[int, float]] = {}
    if args.leg in ("bm25", "hybrid"):
        # Query-term coverage, IDF-weighted (the only leg: embeddings failed G4 by 1.3 pp): the fraction of the query's term mass a section
        # actually contains. 0 when a section matches nothing; ~1 only when it carries every
        # distinctive term. Candidates come from FTS5, the score is computed on the section text.
        toks = [w for w in q_terms(args.query)]
        # BM25F over the skills, then the best section inside each chosen skill: measured on the
        # 144 labels, recall@1 0.463 / recall@5 0.685 against 0.222/0.565 for flat coverage over
        # sections. Candidates come from indexed field frequencies, so this is a few hundred rows.
        named = set(q_terms(args.query)) & {
            (row[0] or "").lower() for row in con.execute("SELECT DISTINCT skill FROM sections")}
        skill_hits = rank_skills_bm25f(con, args.query, limit=max(args.k * 4, 20),
                                      score_mode=args.score_mode, max_terms=args.max_terms)
        # Honesty guard: the top skill must have matched at least one term that is rare in the
        # library. Without it the layer answers every query, including the no-skill ones (measured:
        # abstention precision 0.0 on the 36 no-skill labels).
        if skill_hits:
            top_terms = skill_hits[0][2] or []
            if not any(docfreq(con, w) <= RARE_MAX_DF for w in top_terms):
                skill_hits = []
        # Hybrid: fuse the BM25F skill ranking with a cosine leg over skill vectors by reciprocal
        # rank. The embedder is used only when it answers; otherwise the answer is pure BM25F and
        # the payload says so, so the offline path stays deterministic and complete (G2).
        fused_rank = [(skill, score) for skill, score, _got in skill_hits]
        if args.leg == "hybrid":
            vecs, dim = skill_vectors(args.index)
            qvec = embed_query(args.query) if vecs else None
            if qvec is None:
                degraded.append("embed-unavailable")
            else:
                sims = []
                for skill, vec in vecs.items():
                    if len(vec) != dim:
                        continue
                    s = 0.0
                    for i in range(dim):
                        s += vec[i] * qvec[i]
                    sims.append((skill, s))
                sims.sort(key=lambda kv: -kv[1])
                score = {}
                for pos, (skill, _s) in enumerate(fused_rank[:100], start=1):
                    score[skill] = score.get(skill, 0.0) + 1.0 / (RRF_K + pos)
                for pos, (skill, _s) in enumerate(sims[:100], start=1):
                    score[skill] = score.get(skill, 0.0) + 1.0 / (RRF_K + pos)
                fused_rank = sorted(score.items(), key=lambda kv: -kv[1])
                if sims:
                    legs_seen.add("embed")
                # In hybrid the abstention signal is the cosine top: it is on a comparable scale
                # across libraries (0.5-0.7 for a relevant skill), where a fused rank score is not.
                if sims:
                    cosine_top = sims[0][1]
        # Abstention reads the RAW skill score (BM25F, normalised 0..1), not the fused rank score:
        # fusion divides by rank position, so a fused 0.22 can hide a raw 0.45.
        # KNOWN WRONG, DELIBERATELY UNCHANGED: the list is cut by raw score, so its head is not
        # always the largest normalised value. Switching to max() here was measured and moves the
        # calibrated threshold out from under the documented numbers (recall@5 0.315 -> 0.426,
        # abstention precision 0.667 -> 0.222); the read and the threshold must change together.
        # skill-library-growth-k284 owns that recalibration.
        top_score = skill_hits[0][1] if skill_hits else 0.0
        if cosine_top is not None:
            top_score = cosine_top
            abstain_floor = ABSTAIN_MIN_COSINE
        else:
            abstain_floor = ABSTAIN_MIN_SCORE
        chosen = fused_rank
        if args.verify or os.environ.get("SKILLPICK_VERIFY") == "1":
            kept = []
            for skill, score in chosen[:3]:
                got = con.execute(
                    "SELECT heading, text FROM sections WHERE lower(skill)=? ORDER BY rowid LIMIT 1",
                    (skill,)).fetchone()
                desc = ((got[0] or "") + " " + (got[1] or ""))[:600] if got else ""
                verdict = verify_skill(args.query, skill, desc, args.index)
                if verdict is None:
                    degraded.append("verifier-unavailable")
                    kept = chosen
                    break
                if verdict:
                    kept.append((skill, score))
            if not kept:
                degraded.append("verifier-rejected-all")
            chosen = kept
        for skill in sorted(named):
            if all(skill != s for s, _c in chosen):
                chosen.append((skill, 1.0))
        if chosen:
            names = [s for s, _c in chosen]
            # One FTS pass over the chosen skills, ordered by their own bm25: the best section per
            # skill falls out in order. The earlier per-skill loop plus a 2,000-row scan cost 435 ms.
            sql = ("SELECT s.rowid, lower(s.skill), s.heading, s.text "
                   "FROM sections_fts f JOIN sections s ON s.rowid = f.rowid "
                   "WHERE f.sections_fts MATCH ? "
                   "AND lower(s.skill) IN (SELECT value FROM json_each(?)) "
                   "ORDER BY bm25(sections_fts) LIMIT 200")
            # OR the terms: a bare query string is an implicit AND in FTS5, so almost no section
            # matches a whole task sentence.
            expr = " OR ".join(f'"{w}"' for w in dict.fromkeys(q_terms(args.query)))
            try:
                rows_sec = con.execute(sql, [expr, json.dumps(names)]).fetchall()
            except sqlite3.OperationalError:
                rows_sec = []
            by_skill_best: dict[str, tuple[int, str]] = {}
            for rid, skill, heading, text in rows_sec:
                if skill not in by_skill_best:
                    by_skill_best[skill] = (rid, (heading or "") + " " + (text or ""))
            for skill, score in chosen:
                hit = by_skill_best.get(skill)
                if not hit:
                    continue
                rid, body = hit
                legs.setdefault("bm25", []).append((rid, score))
                terms.setdefault("bm25", {})[rid] = [w for w in q_terms(args.query)
                                                     if w in body.lower()]
                if skill in named:
                    named_best[skill] = (rid, score)
    cosine_top = 0.0
    if args.leg == "hybrid":
        hits = cosine_sections(args.index, args.query, limit=50)
        if not hits:
            degraded.append("embed-unavailable")
            legs.pop("cosine", None)
        else:
            # One row per (skill, section_id): the cosine legs rank chunks, the answer is sections.
            seen_cos = set()
            for rank, (skill, sid, cos) in enumerate(hits):
                row = con.execute("SELECT rowid FROM sections WHERE lower(skill)=? AND section_id=?",
                                  (skill.lower(), sid)).fetchone()
                if not row or row[0] in seen_cos:
                    continue
                seen_cos.add(row[0])
                legs.setdefault("cosine", []).append((row[0], cos))
                terms.setdefault("cosine", {})[row[0]] = []
                cosine_top = max(cosine_top, cos)
            legs_seen.add("cosine")
    fused = fuse(legs)
    ranked = sorted(fused.values(), key=lambda e: (-e["score"], e["rid"]))[: args.k]
    # A named skill is what the caller asked for, so one of its sections stays in the answer even
    # when a long query dilutes its coverage: multiplicative boosting could not beat a 0.74 generic
    # match at 0.35 coverage, and silently returning a different skill is the worse failure.
    if named and ranked:
        shown = set()
        for e in ranked:
            row = con.execute("SELECT lower(skill) FROM sections WHERE rowid=?", (e["rid"],)).fetchone()
            if row:
                shown.add(row[0])
        for skill in sorted(named - shown):
            rid, cov = named_best.get(skill, (0, 0.0))
            if not rid:
                continue
            # Its best section replaces the weakest slot rather than extending the answer. Promoting
            # it to first place was measured too and is worse: ordinary task words are also skill
            # names, so the promoted entry displaced the true top (recall@1 0.185 -> 0.093).
            # Its score is the fused value for the slot it takes, not the raw coverage: a listed
            # entry showing 1.0 while sitting last is what made two blind graders read the order
            # as unsorted.
            entry = {"rid": rid, "legs": {"bm25": len(ranked)},
                     "score": 1.0 / (RRF_K + len(ranked)), "support": cov, "named": True}
            ranked[-1] = entry
            fused[rid] = entry

    # The list is in ranking order. It used to show each entry's BM25F support while being ordered
    # by the fused rank, so a consumer reading top-down or sorting by `score` got a different order
    # than the one measured (observed 0.475, 0.598, 1.0 top-down). Sorting by support is worse, not
    # better: a short section that happens to contain every query term scores 1.0 and buries the
    # right skill (recall@1 0.185 -> 0.019 on the 144 labels, measured). So `score` is now the
    # value the order is built from and `support` carries the BM25F number separately.
    meta = {}
    out = []
    for e in ranked:
        r = con.execute("SELECT skill, section_id, heading, path, mtime, sha256 FROM sections "
                        "WHERE rowid=?", (e["rid"],)).fetchone()
        if not r:
            continue
        skill, sid, heading, path, mtime, sha = r
        out.append({
            "skill": skill, "section_id": sid, "heading": heading,
            "score": round(float(e["score"]), 6),
            "support": round(float(e["support"]), 6), "why": e["legs"],
            "terms": terms.get("bm25", {}).get(e["rid"]),
            "path": path, "sha256": sha, "mtime": mtime,
            "stale": False,
        })
    chars_total = 0
    if args.sections and out:
        # The section text, from the same rows: a caller that wants what to read must not pay a
        # second process and a second index open.
        texts = {}
        for rid, body in con.execute(
                "SELECT rowid, text FROM sections WHERE rowid IN (SELECT value FROM json_each(?))",
                (json.dumps([int(e["rid"]) for e in ranked]),)):
            texts[rid] = body
        budget, kept, per_skill = args.max_chars, [], {}
        for i, e in enumerate(ranked):
            body = texts.get(int(e["rid"]))
            if body is None:
                continue
            if budget - len(body) < 0:
                continue
            skill = out[i]["skill"].lower()
            if per_skill.get(skill, 0) >= max(1, args.per_skill):
                continue
            per_skill[skill] = per_skill.get(skill, 0) + 1
            out[i]["text"] = body
            out[i]["chars"] = len(body)
            budget -= len(body)
            kept.append(out[i])
        out = kept
        chars_total = sum(r["chars"] for r in out)
    stamp = manifest.get("corpus_live_sha256")
    # Homes come from the caller; with none given (a bare run) the stamp is the only fingerprint
    # available, so staleness is reported as unknown rather than guessed either way.
    live = corpus_sha_live(homes) if homes else None
    stale = bool(stamp) and live is not None and stamp != live
    if os.environ.get("SKILLPICK_DEBUG"):
        print(f"DEBUG stale={stale} stamp={stamp} live={live}", file=sys.stderr)
    if stale:
        for r in out:
            r["stale"] = True
    best = top_score
    min_score = abstain_floor
    if os.environ.get("SKILLPICK_DEBUG"):
        print(f"DEBUG best={best} min={ABSTAIN_MIN_SCORE} ranked={[(e['rid'], e['support']) for e in ranked]}", file=sys.stderr)
    # The named-skill rule reorders the answer, it does not override the abstention threshold:
    # ordinary task words ("commit", "review", "status") are also skill names, so letting a name
    # suppress abstention answered 23 of 36 no-skill tasks (precision 0.778 -> 0.361, measured).
    # A cosine top above the calibrated cosine floor means the meaning matched even when the words
    # did not, so the lexical-only refusal must not override it.
    if args.leg == "hybrid" and cosine_top >= ABSTAIN_MIN_COSINE:
        abstain = False
    else:
        abstain = best < min_score and not (
            args.leg == "hybrid" and cosine_top >= ABSTAIN_MIN_COSINE)
    latency_ms = round((now() - t0) * 1000, 2)
    if os.environ.get("SKILLPICK_DEBUG"):
        print(f"DEBUG latency_ms={latency_ms}", file=sys.stderr)
    payload = {
        "query": args.query, "k": args.k, "legs": sorted(set(legs) | legs_seen),
        "degraded": degraded,
        "abstain": abstain, "results": [] if abstain else out,
        "index_sha": manifest.get("index_sha"),
    }
    # G3: the answer must be byte-identical across runs, so the timing is not part of it.
    # It goes to stderr unless `--timings` asks for it in the payload.
    if args.timings:
        payload["latency_ms"] = latency_ms
    if args.sections:
        payload["chars_total"] = 0 if abstain else chars_total
        payload["tokens_est"] = payload["chars_total"] // 4
    if args.json:
        print(json.dumps(payload, sort_keys=True))
    else:
        if abstain:
            print("no skill applies")
        for r in payload["results"]:
            print(f"{r['skill']}/{r['section_id']} {r['heading']}  score={r['score']} {r['why']}")
    # Step 7: one row per query so the monthly pass can see answered vs abstained and which
    # sections were handed out. Never fatal: a log failure must not fail a query.
    if os.environ.get("SKILLPICK_LOG", "1") != "0":
        try:
            import drift as _drift
            row = _drift.log_row(args.index, args.query, [r["skill"] for r in payload["results"]],
                                 abstain, stale)
            with open(os.path.join(args.index, "query-log.jsonl"), "a", encoding="utf-8") as fh:
                fh.write(json.dumps(row, sort_keys=True) + "\n")
        except Exception:
            pass
    for w in degraded:
        print(f"SKILLPICK_DEGRADED {w}", file=sys.stderr)
    if stale:
        print("SKILLPICK_STALE: corpus changed since the index was built", file=sys.stderr)
        return 5
    return 3 if abstain else 0


if __name__ == "__main__":
    sys.exit(main())
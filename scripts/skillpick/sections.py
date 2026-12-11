#!/usr/bin/env python3
"""Section selector over the shipped finder: skills first (omp-kit skills find), then the
exact sections to load.

The finder already ranks skills well (measured recall@5 0.709 at kappa 0.36 labels); returning
whole SKILL.md files costs a median 20.5k tokens for five files. This narrows each hit to the
sections whose text covers the task's terms, keeping the finder's skill ranking untouched.

  sections.py --find-json FIND.json --query "task" [--k 5] [--per-skill 2] [--max-chars N]
  sections.py --index DIR --query "task"            # local corpus instead of the finder

Output JSON: {results: [{skill, section_id, heading, chars, text}], chars_total}
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys

from common import read_json as _read_json, read_text

DEFAULT_CORPUS = os.path.join(os.path.expanduser("~/.local/state/omp-kit/skillpick"), "corpus.jsonl")
WORD = re.compile(r"[a-z0-9_]{2,}")
STOP = frozenset("""a an the and or but if then than that this these those is are was were be been
being do does did doing have has had having i you he she it we they me my your our their what which
who whom onto into for from with without about over under on in at by to of as so such not no nor
can could would should will shall may might must just also very more most some any all each every
""".split())


def terms(text: str) -> list[str]:
    return [w for w in WORD.findall(text.lower()) if w not in STOP]


def load_corpus(path: str, keep: set[str] | None = None,
                index: str | None = None) -> dict[str, list[dict]]:
    """{skill: rows} for the skills in `keep`.

    Reads the built index when it is there: the JSONL scan cost ~350 ms per call because it
    parsed all 19,246 rows to keep a handful. The index is the same data, queried by skill.
    """
    db = os.path.join(index, "skillpick.sqlite") if index else ""
    if keep and db and os.path.exists(db):
        import sqlite3
        con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        try:
            rows = con.execute(
                "SELECT skill, section_id, heading, text, path, mtime, sha256, byte_offset "
                "FROM sections WHERE lower(skill) IN (SELECT value FROM json_each(?))",
                (json.dumps(sorted(keep)),)).fetchall()
        finally:
            con.close()
        by_skill: dict[str, list[dict]] = {}
        for skill, sid, head, body, spath, mtime, sha, off in rows:
            by_skill.setdefault(skill.lower(), []).append({
                "skill": skill, "section_id": sid, "heading": head, "text": body,
                "path": spath, "mtime": mtime, "sha256": sha, "byte_offset": off})
        return by_skill
    by_skill = {}
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            r = json.loads(line)
            name = r["skill"].lower()
            if keep is not None and name not in keep:
                continue
            by_skill.setdefault(name, []).append(r)
    return by_skill


def score_sections(query: str, rows: list[dict], df: dict[str, int], n: int) -> list[tuple[float, dict]]:
    q = terms(query)
    if not q:
        return []
    idf = {w: math.log(1.0 + n / max(1, df.get(w, 0))) for w in q}
    denom = sum(idf.values()) or 1.0
    scored = []
    for r in rows:
        body = (r["heading"] + "\n" + r["text"]).lower()
        got = [w for w in q if w in body]
        if not got:
            continue
        scored.append((sum(idf[w] for w in got) / denom, r))
    scored.sort(key=lambda x: (-x[0], x[1]["section_id"]))
    return scored


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--query", required=True)
    ap.add_argument("--find-json", help="captured `omp-kit skills find --json` output")
    ap.add_argument("--skills", help="comma-separated skill names to section, in order")
    ap.add_argument("--corpus", default=DEFAULT_CORPUS)
    ap.add_argument("--k", type=int, default=5)
    ap.add_argument("--per-skill", type=int, default=2)
    ap.add_argument("--max-chars", type=int, default=6000)
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--home", action="append", default=None,
                    help="skill home(s) the corpus was built from; a missing one leaves staleness unchecked")
    ap.add_argument("--index", default=os.path.dirname(DEFAULT_CORPUS),
                    help="artifact directory holding the manifest whose stamp decides staleness")
    args = ap.parse_args(argv)
    if not os.path.exists(args.corpus):
        print(f"SKILLPICK_CORPUS_MISSING {args.corpus}", file=sys.stderr)
        return 4
    if args.skills is not None:
        order = [s.strip().lower() for s in args.skills.split(",") if s.strip()]
        if not order:
            # No finder hits is a valid answer, not an error: nothing to section.
            print(json.dumps({"query": args.query, "results": [], "chars_total": 0,
                              "tokens_est": 0}, sort_keys=True))
            return 0
    elif args.find_json:
        d = _read_json(args.find_json)
        hits = ((d.get("data") or d).get("hits") or [])
        order = [h.get("name", "").lower() for h in hits]
    else:
        print("need --skills or --find-json", file=sys.stderr)
        return 2
    # One pass over the corpus, keeping only the skills asked for. Document frequency is
    # computed over those rows alone: scoring only ever ranks within the requested skills, while
    # reading all 19,246 rows to count df cost 1.0 s and 361 MB per call.
    corpus = load_corpus(args.corpus, keep=set(order), index=args.index)
    df: dict[str, int] = {}
    n = 0
    for rows in corpus.values():
        for r in rows:
            n += 1
            for w in set(terms(r["heading"] + " " + r["text"])):
                df[w] = df.get(w, 0) + 1
    stamp = None
    live = None
    manifest_path = os.path.join(args.index, "manifest.json")
    if os.path.exists(manifest_path):
        try:
            stamp = _read_json(manifest_path).get("corpus_live_sha256")
        except Exception:
            stamp = None
    homes = list(args.home or [])
    if not homes:
        sidecar = os.path.join(os.path.dirname(os.path.abspath(args.corpus)), "corpus-homes.json")
        if os.path.exists(sidecar):
            try:
                homes = list(_read_json(sidecar).get("homes") or [])
            except Exception:
                homes = []
    try:
        from common import corpus_live_sha
        live = corpus_live_sha(tuple(homes)) if homes else None
    except Exception:
        live = None
    stale = bool(stamp) and live is not None and stamp != live
    if not os.path.exists(args.corpus):
        print(f"SKILLPICK_CORPUS_MISSING {args.corpus}", file=sys.stderr)
        return 4
    out, total = [], 0
    missing_skills: list[str] = []
    for skill in order:
        rows = corpus.get(skill)
        if not rows:
            missing_skills.append(skill)
            continue
        picked = 0
        for sc, r in score_sections(args.query, rows, df, n):
            if picked >= args.per_skill:
                break
            if r["heading"] == "" and len(r["text"]) < 200:
                continue
            if total + len(r["text"]) > args.max_chars:
                continue
            out.append({"skill": r["skill"], "section_id": r["section_id"],
                        "heading": r["heading"], "chars": len(r["text"]),
                        "score": round(sc, 4), "text": r["text"],
                        "path": r["path"], "sha256": r["sha256"], "mtime": r["mtime"],
                        "stale": stale})
            total += len(r["text"])
            picked += 1
            if len(out) >= args.k:
                break
        if len(out) >= args.k:
            break
    payload = {"query": args.query, "results": out, "chars_total": total,
               "tokens_est": total // 4, "stale": stale, "missing_skills": missing_skills}
    if args.json:
        print(json.dumps(payload, sort_keys=True))
    else:
        for r in out:
            print(f"{r['skill']}/{r['section_id']} {r['heading']} ({r['chars']} chars)")
    # No matching section is a valid empty answer, not a failure (G7: abstain is not an error
    # for a section request that already had its skills chosen by the finder).
    return 0


if __name__ == "__main__":
    sys.exit(main())
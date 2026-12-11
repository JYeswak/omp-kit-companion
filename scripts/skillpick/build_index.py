#!/usr/bin/env python3
"""SKILLPICK1 index builder: FTS5 BM25 over every skill section, one immutable artifact set.

Artifacts (all under --out, written to a temp name then renamed):
  skillpick.sqlite   sections table + FTS5 index (one row per section)
  vocab.json         the terms the library's names and descriptions use (abstention guard)
  manifest.json      corpus_sha, index_sha, section/skill counts, schema

There is no embedding leg. G4 measured hybrid at +3.7 pp recall@5 over BM25 (bar: +5) on the
adjudicated labels, so the leg was deleted rather than tuned green; the query path is now
offline by construction.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sqlite3
import sys
from common import corpus_live_sha, homes_or_empty, read_json, read_text

SCHEMA = 1


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--corpus", required=True)
    ap.add_argument("--out", required=True, help="artifact directory")
    ap.add_argument("--home", action="append", default=None, help="skill homes the corpus came from")
    args = ap.parse_args(argv)
    side = os.path.join(os.path.dirname(os.path.abspath(args.corpus)), "corpus-homes.json")
    homes_for_manifest = args.home
    if homes_for_manifest is None and os.path.exists(side):
        try:
            homes_for_manifest = read_json(side).get("homes") or None
        except Exception:
            homes_for_manifest = None
    rows = [json.loads(line) for line in read_text(args.corpus).splitlines() if line.strip()]
    if not rows:
        raise SystemExit("empty corpus: refusing to build an empty index")
    dup = len(rows) - len({(r["path"], r["byte_offset"]) for r in rows})
    if dup:
        raise SystemExit(f"corpus carries {dup} duplicate rows: rebuild it with deduped homes "
                         "(corpus.py now dedupes by realpath; an older corpus.jsonl does not)")
    with open(args.corpus, "rb") as fh:
        corpus_sha = hashlib.sha256(fh.read()).hexdigest()
    os.makedirs(args.out, exist_ok=True)

    db_path = os.path.join(args.out, "skillpick.sqlite")
    tmp_db = db_path + ".tmp"
    if os.path.exists(tmp_db):
        os.unlink(tmp_db)
    con = sqlite3.connect(tmp_db)
    con.executescript("""
        CREATE TABLE sections (rowid INTEGER PRIMARY KEY, skill TEXT, section_id TEXT,
            heading TEXT, path TEXT, byte_offset INTEGER, mtime INTEGER, sha256 TEXT,
            source_kind TEXT, text TEXT);
        CREATE VIRTUAL TABLE sections_fts USING fts5(skill, heading, text,
            content='sections', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2');
        CREATE TABLE terms (term TEXT PRIMARY KEY, df INTEGER NOT NULL);
        CREATE VIRTUAL TABLE sections_vocab USING fts5vocab(sections_fts, 'row');
        -- BM25F: per (skill, term) term frequency in each field, plus the field lengths. Measured
        -- on the 144 labels, field weighting lifts the skill to recall@1 0.463 / recall@5 0.685
        -- against 0.222 / 0.565 for flat coverage, with no query-time model (G2 untouched).
        CREATE TABLE skill_terms (skill TEXT, term TEXT, tf_name INTEGER, tf_desc INTEGER,
            tf_head INTEGER, tf_body INTEGER, PRIMARY KEY (skill, term));
        CREATE TABLE skill_meta (skill TEXT PRIMARY KEY, len_name INTEGER, len_desc INTEGER,
            len_head INTEGER, len_body INTEGER);
        -- Term first: the query looks up a handful of terms across every skill, so a
        -- (skill, term) primary key alone made every query scan 580k rows (217 ms in-process).
        CREATE INDEX skill_terms_by_term ON skill_terms (term);
    """)
    for i, r in enumerate(rows, start=1):
        con.execute("INSERT INTO sections (rowid, skill, section_id, heading, path, byte_offset,"
                    " mtime, sha256, source_kind, text) VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (i, r["skill"], r["section_id"], r["heading"], r["path"], r["byte_offset"],
                     r["mtime"], r["sha256"], r["source_kind"], r["text"]))
    con.execute("INSERT INTO sections_fts (sections_fts) VALUES ('rebuild')")
    # Document frequency per term, computed once: the query needs it for idf and the coverage
    # guard, and asking FTS per term cost 3-5 ms each (20 terms = most of the query budget).
    con.execute("INSERT INTO terms (term, df) SELECT term, doc FROM sections_vocab")
    # Field frequencies for BM25F, built once here so the query is a handful of indexed lookups.
    import re as _w
    WORD = _w.compile(r"[a-z0-9_]{2,}")
    STOP = _w.compile(r"^(a|an|the|and|or|but|if|then|than|that|this|these|those|is|are|was|were|be|"
                      r"been|being|do|does|did|doing|have|has|had|having|i|you|he|she|it|we|they|me|"
                      r"my|your|our|their|what|which|who|whom|onto|into|for|from|with|without|about|"
                      r"over|under|on|in|at|by|to|of|as|so|such|not|no|nor|can|could|would|should|"
                      r"will|shall|may|might|must|just|also|very|more|most|some|any|all|each|every)$")
    def toks(text):
        return [w for w in WORD.findall((text or "").lower()) if not STOP.match(w)]
    per_skill: dict[str, dict] = {}
    for r in rows:
        skill = (r["skill"] or "").lower()
        entry = per_skill.setdefault(skill, {"name": toks((r["skill"] or "").replace("-", " ")),
                                             "desc": [], "head": [], "body": [], "seen": False})
        if not entry["seen"]:
            entry["desc"] = toks(r.get("description") or "")
            entry["seen"] = True
        entry["head"] += toks(r.get("heading") or "")
        entry["body"] += toks(r.get("text") or "")
    for skill, f in per_skill.items():
        con.execute("INSERT INTO skill_meta VALUES (?,?,?,?,?)",
                    (skill, len(f["name"]), len(f["desc"]), len(f["head"]), len(f["body"])))
        counts: dict[str, list[int]] = {}
        for idx, field in enumerate(("name", "desc", "head", "body")):
            for w in f[field]:
                counts.setdefault(w, [0, 0, 0, 0])[idx] += 1
        con.executemany("INSERT INTO skill_terms VALUES (?,?,?,?,?,?)",
                        [(skill, w, c[0], c[1], c[2], c[3]) for w, c in counts.items()])
    # Description vocabulary: the words the library itself uses to name its domain. A query with
    # no overlap here has no skill vocabulary behind it and abstains (the G7 guard).
    import re as _re
    ALPHA = _re.compile(r"[a-z][a-z0-9_]{2,}")
    vocab = set()
    for r in rows:
        vocab.update(ALPHA.findall(r["skill"].lower()))
        vocab.update(ALPHA.findall((r.get("description") or "").lower()))
    with open(os.path.join(args.out, "vocab.json"), "w", encoding="utf-8") as fh:
        json.dump(sorted(vocab), fh)

    con.commit()
    con.close()
    os.replace(tmp_db, db_path)

    canon = hashlib.sha256()
    for r in rows:
        canon.update(json.dumps([r["path"], r["byte_offset"], r["sha256"]], sort_keys=True).encode())
    canon.update(b"bm25-only")
    with open(db_path, "rb") as fh:
        db_sha = hashlib.sha256(fh.read()).hexdigest()
    manifest = {
        "schema": SCHEMA, "corpus_sha256": corpus_sha, "index_sha": canon.hexdigest(),
        "db_sha256": db_sha, "sections": len(rows),
        "skills": len({r["skill"] for r in rows}),
        # No embedding leg: G4 measured hybrid at +3.7 pp over BM25 (bar +5) on the
        # adjudicated labels, so the leg was deleted rather than tuned green.
        "embedder": {"leg": "none", "dim": 0},
        "built_at": int(os.path.getmtime(db_path)),
        # The stamp is over exactly the homes the corpus came from; none named means no fingerprint,
        # written as null so the query reports staleness as unknown rather than always true or false.
        "corpus_live_sha256": (corpus_live_sha(homes_for_manifest)
                               if homes_for_manifest else None),
        "vocab_terms": len(vocab),
    }
    with open(os.path.join(args.out, "manifest.json"), "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, indent=2, sort_keys=True)
    print(json.dumps({k: manifest[k] for k in ("index_sha", "db_sha256", "sections", "skills")},
                     sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
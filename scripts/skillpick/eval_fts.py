"""Does FTS5's own bm25 ranking beat the coverage score?

The shipped ranker takes FTS candidates and re-scores them by query-term coverage. FTS5's bm25()
normalises for document length and term frequency, which coverage does not. Same labels, same
abstain rule (some matched term must be rare), one variable changed.

    python3 scripts/skillpick/eval_fts.py --index DIR --pool P --labels L [--rare N]
"""
import argparse
import json
import math
import os
import re
import sqlite3
import sys

WORD = re.compile(r"[a-z0-9_]{2,}")
STOP = frozenset("""a an the and or but if then than that this these those is are was were be been
being do does did doing have has had having i you he she it we they me my your our their what which
who whom onto into for from with without about over under on in at by to of as so such not no nor
can could would should will shall may might must just also very more most some any all each every
""".split())


def terms(text):
    return [w for w in WORD.findall(text.lower()) if w not in STOP]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--index", required=True)
    ap.add_argument("--pool", required=True)
    ap.add_argument("--labels", required=True)
    ap.add_argument("--k", type=int, default=5)
    ap.add_argument("--rare", type=int, default=55)
    args = ap.parse_args()
    con = sqlite3.connect(f"file:{os.path.join(args.index, 'skillpick.sqlite')}?mode=ro", uri=True)
    n = con.execute("SELECT count(*) FROM sections").fetchone()[0] or 1
    df = {t: d for t, d in con.execute("SELECT term, df FROM terms")}
    pool, labels = {}, {}
    for path, dest in ((args.pool, pool), (args.labels, labels)):
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                r = json.loads(line)
                dest[r["id"]] = r

    def rank(query, k):
        toks = [w for w in terms(query) if w in df and 0 < df[w] < n * 0.25]
        if not toks:
            return [], True
        rarest = sorted(toks, key=lambda w: df[w])[:5]
        expr = " OR ".join(f'"{w}"' for w in rarest)
        try:
            rows = con.execute(
                "SELECT rowid FROM sections_fts WHERE sections_fts MATCH ? ORDER BY bm25(sections_fts) LIMIT ?",
                (expr, 200)).fetchall()
        except sqlite3.OperationalError:
            return [], True
        ids = [r[0] for r in rows]
        if not ids:
            return [], True
        bodies = {rid: ((h or "") + " " + (b or "")).lower() for rid, h, b in con.execute(
            "SELECT rowid, heading, text FROM sections WHERE rowid IN (SELECT value FROM json_each(?))",
            (json.dumps(ids),))}
        out, seen = [], set()
        for rid in ids:
            row = con.execute("SELECT skill FROM sections WHERE rowid=?", (rid,)).fetchone()
            skill = (row[0] or "").lower() if row else ""
            if not skill or skill in seen:
                continue
            body = bodies.get(rid, "")
            got = [w for w in toks if w in body]
            if not any(df.get(w, n) <= args.rare for w in got):
                continue
            seen.add(skill)
            out.append(skill)
            if len(out) >= k:
                break
        return out, not out

    rel = [t for t, x in labels.items() if x["label"] == "RELEVANT" and t in pool]
    noskill = [t for t, x in labels.items() if x["label"] != "RELEVANT" and t in pool]
    r1 = r5 = 0
    for tid in rel:
        got, abstain = rank(pool[tid]["task"], args.k)
        if abstain:
            continue
        want = {s.lower() for s in labels[tid]["skills"]}
        if want & set(got[:1]):
            r1 += 1
        if want & set(got):
            r5 += 1
    false = 0
    for tid in noskill:
        _got, abstain = rank(pool[tid]["task"], args.k)
        if not abstain:
            false += 1
    print(json.dumps({"variant": "fts-bm25", "rare": args.rare,
                      "recall@1": round(r1 / max(1, len(rel)), 4),
                      "recall@5": round(r5 / max(1, len(rel)), 4),
                      "abstention_precision": round(1 - false / max(1, len(noskill)), 4)},
                     sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())

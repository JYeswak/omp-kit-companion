"""Term-expansion table built from the section embeddings, used by a BM25-only query path.

The measured problem is vocabulary: a task says "reclaim the over-ceiling paths" and the skill says
"free space", "ballast", "pressure". The embedding leg fixes that (recall@5 0.52 vs 0.28) but needs
the embedder at query time, which G2 forbids.

This moves the embedding work to BUILD time: for each frequent term, take the centroid of the
section vectors that contain it, then find the nearest terms. The result is a static
{term: [(neighbour, weight)]} table; the query path stays pure BM25 and offline.

    python3 scripts/skillpick/build_expansions.py --index DIR --matrix embeddings.f32 --out FILE
"""
import argparse
import array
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
one two three first second new use used using make made get got set put run runs way ways thing
things work works working need needs needed want wants keep keeps go goes see seen say said like
also may well back still even much many today day time now next last over into out up down
""".split())


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--index", required=True)
    ap.add_argument("--matrix", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--terms", type=int, default=6000, help="how many frequent terms to expand")
    ap.add_argument("--neighbours", type=int, default=8)
    args = ap.parse_args()
    import numpy as np

    con = sqlite3.connect(f"file:{os.path.join(args.index, 'skillpick.sqlite')}?mode=ro", uri=True)
    rows = con.execute("SELECT rowid, heading, text FROM sections ORDER BY rowid").fetchall()
    dim = 768
    mat = array.array("f")
    with open(args.matrix, "rb") as fh:
        mat.fromfile(fh, dim * len(rows))
    vecs = np.frombuffer(mat, dtype=np.float32).reshape(len(rows), dim)

    df = {}
    doc_terms = []
    for _rid, heading, text in rows:
        toks = {w for w in WORD.findall(((heading or "") + " " + (text or "")).lower())
                if w not in STOP and len(w) > 2}
        doc_terms.append(toks)
        for w in toks:
            df[w] = df.get(w, 0) + 1
    keep = sorted(df, key=lambda w: -df[w])[: args.terms]
    index = {w: i for i, w in enumerate(keep)}
    n_terms = len(keep)

    # Term centroid = mean of the section vectors that contain the term, weighted by 1/df so a
    # term in 2,000 sections does not drown the specific ones.
    acc = np.zeros((n_terms, dim), dtype=np.float32)
    cnt = np.zeros(n_terms, dtype=np.float32)
    for i, toks in enumerate(doc_terms):
        ids = [index[w] for w in toks if w in index]
        if not ids:
            continue
        acc[ids] += vecs[i]
        cnt[ids] += 1
    cnt[cnt == 0] = 1
    cent = acc / cnt[:, None]
    norms = np.linalg.norm(cent, axis=1)
    norms[norms == 0] = 1
    cent /= norms[:, None]

    table = {}
    chunk = 512
    for start in range(0, n_terms, chunk):
        block = cent[start:start + chunk] @ cent.T          # cosine, both sides normalised
        for row in range(block.shape[0]):
            i = start + row
            order = np.argsort(-block[row])[: args.neighbours + 1]
            neigh = []
            for j in order:
                if j == i or block[row][j] < 0.30:
                    continue
                neigh.append([keep[j], round(float(block[row][j]), 3)])
            if neigh:
                table[keep[i]] = neigh
        if start % 2048 == 0:
            print(f"  {start}/{n_terms}", file=sys.stderr)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(table, fh, sort_keys=True)
    print(json.dumps({"terms": len(table), "index": args.index, "bytes": os.path.getsize(args.out)}))
    return 0


if __name__ == "__main__":
    sys.exit(main())

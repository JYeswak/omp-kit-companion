"""The semantic leg, measured on the same 144 labels and the three probe tasks.

The matrix is the one the build produced (index-hybrid/embeddings.f32, nomic-embed-text, 768d,
normalised). This is a measurement of what a cosine leg would score, not a shipped path: G2
requires the query path to work with ollama absent, and a query embedding needs it.

    python3 scripts/skillpick/eval_embed.py --matrix DIR/embeddings.f32 --index DIR --pool P --labels L
"""
import argparse
import json
import os
import sqlite3
import sys
import urllib.request

import array


def embed(text: str, model: str = "nomic-embed-text:latest") -> array.array:
    body = json.dumps({"model": model, "prompt": text[:2000]}).encode()
    req = urllib.request.Request("http://127.0.0.1:11434/api/embeddings", body,
                                 {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as fh:
        vec = json.load(fh)["embedding"]
    out = array.array("f", vec)
    norm = sum(v * v for v in out) ** 0.5 or 1.0
    return array.array("f", [v / norm for v in out])


def load_matrix(path: str, dim: int, rows: int) -> array.array:
    buf = array.array("f")
    with open(path, "rb") as fh:
        buf.fromfile(fh, dim * rows)
    return buf


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--matrix", required=True)
    ap.add_argument("--index", required=True)
    ap.add_argument("--pool", required=True)
    ap.add_argument("--labels", required=True)
    ap.add_argument("--k", type=int, default=5)
    ap.add_argument("--cache", default="")
    args = ap.parse_args()
    with open(os.path.join(args.index, "embed-manifest.json"), encoding="utf-8") as fh:
        manifest = json.load(fh)
    dim, rows = manifest["embedder"]["dim"], manifest["embedder"]["rows"]
    mat = load_matrix(args.matrix, dim, rows)
    con = sqlite3.connect(f"file:{os.path.join(args.index, 'skillpick.sqlite')}?mode=ro", uri=True)
    meta = con.execute("SELECT rowid, skill, section_id, heading FROM sections ORDER BY rowid").fetchall()

    def rank(query, k):
        q = embed(query)
        sims = []
        for i in range(rows):
            base = i * dim
            s = 0.0
            for d in range(dim):
                s += mat[base + d] * q[d]
            sims.append(s)
        order = sorted(range(rows), key=lambda i: -sims[i])[:200]
        out, seen = [], set()
        for i in order:
            _rid, skill, sid, head = meta[i]
            key = (skill or "").lower()
            if not key or key in seen:
                continue
            seen.add(key)
            out.append({"skill": key, "section_id": sid, "heading": head, "score": round(sims[i], 4)})
            if len(out) >= k:
                break
        return out

    pool, labels = {}, {}
    for path, dest in ((args.pool, pool), (args.labels, labels)):
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                r = json.loads(line)
                dest[r["id"]] = r
    cache = {}
    if args.cache and os.path.exists(args.cache):
        with open(args.cache, encoding="utf-8") as fh:
            cache = json.load(fh)
    probe = ["707e00d951ac", "192b5dc47078", "d1afffd582e4"]
    for tid in probe:
        got = rank(pool[tid]["task"], args.k)
        print(json.dumps({"probe": tid, "top": [(g["skill"], g["score"]) for g in got[:3]]}))
    rel = [t for t, x in labels.items() if x["label"] == "RELEVANT" and t in pool]
    r1 = r5 = 0
    for tid in rel:
        key = pool[tid]["task"][:400]
        if key not in cache:
            cache[key] = [g["skill"] for g in rank(key, args.k)]
        names = cache[key]
        want = {s.lower() for s in labels[tid]["skills"]}
        if want & set(names[:1]):
            r1 += 1
        if want & set(names):
            r5 += 1
    if args.cache:
        with open(args.cache, "w", encoding="utf-8") as fh:
            json.dump(cache, fh)
    print(json.dumps({"variant": "embed-cosine", "recall@1": round(r1 / max(1, len(rel)), 4),
                      "recall@5": round(r5 / max(1, len(rel)), 4), "relevant": len(rel)},
                     sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())

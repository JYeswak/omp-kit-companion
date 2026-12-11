#!/usr/bin/env python3
"""Bulk pairwise cosines between labelled tasks and section embeddings, one Python run.

  cosine_sweep.py --index DIR --pool TASKS --labels LABELS.jsonl --out R.json [--limit N]

For every task: embed the query text (ollama, loopback), score every section row, and report
the ranked skill list plus recall@1/@5/MRR@10 and abstention precision over the agreed-label
subset. This exists because one subprocess per query costs ~1.2 s of process start and the n
is 144 tasks: the sweep keeps the full set affordable while measuring the real product path
(normalised vectors, one dot product per row).
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))


def load(path):
    return [json.loads(l) for l in open(path, encoding="utf-8") if l.strip()]


def agreed(a, b):
    B = {r["id"]: r for r in b}
    out = {}
    for r in a:
        o = B.get(r["id"])
        if not o or r["label"] != o["label"]:
            continue
        if r["label"] == "RELEVANT":
            fa = (r.get("skills") or [None])[0]
            if fa is None or fa != (o.get("skills") or [None])[0]:
                continue
            out[r["id"]] = [s.lower() for s in r["skills"]]
        else:
            out[r["id"]] = []
    return out


def embed(text, url, model):
    req = urllib.request.Request(url.rstrip("/") + "/api/embed",
                                 data=json.dumps({"model": model, "input": [text]}).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read(4 << 20))["embeddings"][0]


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--index", required=True)
    ap.add_argument("--pool", required=True)
    ap.add_argument("--labels", nargs=2, required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--leg", choices=("embed", "bm25", "hybrid"), default="embed")
    ap.add_argument("--rrf-k", type=int, default=60)
    ap.add_argument("--abstain-min", type=float, default=None,
                    help="coverage at which a query is answered; default: query.py's value")
    args = ap.parse_args(argv)
    manifest = json.load(open(os.path.join(args.index, "manifest.json"), encoding="utf-8"))
    dim = manifest["embedder"].get("dim") or 0
    if args.leg in ("embed", "hybrid") and not dim:
        print("no embedding leg in this index", file=sys.stderr)
        return 1
    # One matmul per query: 19,246 x 768 took 2.1 ms, where the per-row Python loop took seconds.
    import numpy as np
    mat = None
    rows = 0
    if dim:
        emb_path = os.path.join(args.index, "embeddings.f32")
        mat = np.fromfile(emb_path, dtype="<f4").reshape(-1, dim)
        rows = int(mat.shape[0])
    skills: dict[int, str] = {}
    import sqlite3
    con = sqlite3.connect(f"file:{os.path.join(args.index, 'skillpick.sqlite')}?mode=ro", uri=True)
    for rid, skill in con.execute("SELECT rowid, skill FROM sections"):
        skills[int(rid)] = skill.lower()
    sys.path.insert(0, HERE)
    import query as Q  # the product's own BM25 ranking and fusion, not a copy
    con2 = sqlite3.connect(f"file:{os.path.join(args.index, 'skillpick.sqlite')}?mode=ro", uri=True)
    n_rows = con2.execute("SELECT count(*) FROM sections").fetchone()[0] or 1
    pool = load(args.pool)
    lab = agreed(load(args.labels[0]), load(args.labels[1]))
    tasks = [t for t in pool if t["id"] in lab]
    if args.limit:
        tasks = tasks[: args.limit]
    rr, lat, abs_ok, abs_n, rows_out = [], [], 0, 0, []
    thresh = Q.ABSTAIN_MIN_SCORE if args.abstain_min is None else args.abstain_min
    for t in tasks:
        t0 = time.time()
        v = None
        if args.leg in ("embed", "hybrid") and mat is not None:
            try:
                v = embed(t["task"][:600], manifest["embedder"]["url"], manifest["embedder"]["id"])
            except Exception as e:
                rows_out.append({"id": t["id"], "error": repr(e)[:120]})
                continue
            q = np.asarray(v, dtype="<f4")
            qn = float(np.linalg.norm(q)) or 1.0
            q = q / qn
        legs: dict[str, list[tuple[int, float]]] = {}
        if args.leg in ("embed", "hybrid") and mat is not None:
            import numpy as np
            sims = mat @ q
            order = np.argsort(-sims)[:200]
            legs["embed"] = [(int(i) + 1, float(max(0.0, sims[i]))) for i in order]
        if args.leg in ("bm25", "hybrid"):
            for rid, cov, _got in Q.rank_bm25(con2, t["task"][:600], n_rows):
                legs.setdefault("bm25", []).append((rid, cov))
        fused = Q.fuse(legs)
        best: dict[str, float] = {}
        for rid, e in fused.items():
            name = skills.get(rid)
            if name and e["score"] > best.get(name, -1.0):
                best[name] = e["score"]
        ranked = sorted(best.items(), key=lambda kv: -kv[1])
        lat.append((time.time() - t0) * 1000)
        want = set(lab[t["id"]])
        names = [n for n, _ in ranked]
        if not want:
            abs_n += 1
            # Abstain on the product's own rule: the best fused support against the threshold.
            top = fused[max(fused, key=lambda r: fused[r]["score"])]["support"] if fused else 0.0
            abs_ok += 1 if top < thresh else 0
            rows_out.append({"id": t["id"], "want": [], "got": names[:3],
                             "top": round(ranked[0][1], 3) if ranked else None})
            continue
        # Post-abstain semantics: an abstained query returns nothing, so it cannot be a hit.
        top = fused[max(fused, key=lambda r: fused[r]["score"])]["support"] if fused else 0.0
        r = 0.0
        for i, n in enumerate([] if top < thresh else names[:10], start=1):
            if n in want:
                r = 1.0 / i
                break
        rr.append(r)
        rows_out.append({"id": t["id"], "want": sorted(want), "got": names[:5], "rr": r})
    n = len(rr) or 1
    res = {"retriever": args.leg, "scored": len(rr), "abstention_n": abs_n,
           "recall@1": round(sum(1 for x in rr if x == 1.0) / n, 4),
           "recall@5": round(sum(1 for x in rr if x >= 0.2) / n, 4),
           "mrr@10": round(sum(rr) / n, 4),
           "abstention_precision": round(abs_ok / abs_n, 4) if abs_n else None,
           "latency_p95_ms": round(sorted(lat)[max(0, int(len(lat) * 0.95) - 1)], 1) if lat else None,
           "rows": rows_out}
    json.dump(res, open(args.out, "w", encoding="utf-8"), indent=2, sort_keys=True)
    print(json.dumps({k: v for k, v in res.items() if k != "rows"}, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
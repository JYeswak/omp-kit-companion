#!/usr/bin/env python3
"""Compare skill retrievers on the agreed-label subset of the 144-task pool.

  measure.py --pool P --labels L1 L2 --retriever ompkit|proto --out R.json

Agreed tasks: both labellers give the same label AND (when RELEVANT) the same first skill.
Reported: recall@1, recall@5, MRR@10, abstention precision (agreed NO_SKILL tasks only),
latency p95, plus Cohen's kappa over the binary RELEVANT/NO_SKILL decision for all 144.
"""
from __future__ import annotations

import argparse
import json
import os
import statistics
import shutil
import sys
import time
from common import read_text
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))  # scripts/
import pysafe  # noqa: E402

QUERY = os.path.join(os.path.dirname(os.path.abspath(__file__)), "query.py")


def load(path):
    return [json.loads(l) for l in read_text(path).splitlines() if l.strip()]


def kappa(a, b):
    ids = {r["id"] for r in a} & {r["id"] for r in b}
    A = {r["id"]: r["label"] for r in a if r["id"] in ids}
    B = {r["id"]: r["label"] for r in b if r["id"] in ids}
    n = len(ids) or 1
    po = sum(1 for i in ids if A[i] == B[i]) / n
    pa = sum(1 for i in ids if A[i] == "RELEVANT") / n
    pb = sum(1 for i in ids if B[i] == "RELEVANT") / n
    pe = pa * pb + (1 - pa) * (1 - pb)
    return round((po - pe) / (1 - pe), 4) if pe != 1 else 0.0, n, round(po, 4)


def agreed(a, b):
    B = {r["id"]: r for r in b}
    out = {}
    for r in a:
        o = B.get(r["id"])
        if not o or r["label"] != o["label"]:
            continue
        if r["label"] == "RELEVANT":
            fa = (r.get("skills") or [None])[0]
            fb = (o.get("skills") or [None])[0]
            if fa is None or fa != fb:
                continue
            out[r["id"]] = {"skills": [s.lower() for s in r["skills"]], "label": "RELEVANT"}
        else:
            out[r["id"]] = {"skills": [], "label": "NO_SKILL_APPLIES"}
    return out


def ask_ompkit(task, k):
    t0 = time.time()
    kit = shutil.which("omp-kit") or os.path.join(os.path.expanduser("~"), ".local", "bin", "omp-kit")
    if not os.path.isabs(kit) or not os.access(kit, os.X_OK):
        return None, 0.0, f"omp-kit not runnable: {kit}"
    p = pysafe.run_bounded([kit, "skills", "find", task[:600], "--json", "--limit", str(k)],
                           timeout=300)
    ms = (time.time() - t0) * 1000
    if p.returncode != 0:
        return None, ms, p.stderr[:200]
    try:
        d = json.loads(p.stdout)
    except Exception:
        return None, ms, "unparsed"
    data = d.get("data") or {}
    hits = [h.get("name", "").lower() for h in data.get("hits", [])]
    strong = bool(data.get("strong"))
    return {"hits": hits, "abstain": not strong}, ms, ""


def ask_proto(task, k, index, leg):
    t0 = time.time()
    env = dict(os.environ)
    p = pysafe.run_bounded([sys.executable, QUERY, task[:600], "--k", str(k), "--index", index,
                            "--leg", leg, "--json"], timeout=300, env=env)
    ms = (time.time() - t0) * 1000
    try:
        d = json.loads(p.stdout.strip().splitlines()[-1])
    except Exception:
        return None, ms, p.stderr[:200]
    return {"hits": [r["skill"].lower() for r in d["results"]],
            "abstain": bool(d.get("abstain"))}, ms, ""


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pool", required=True)
    ap.add_argument("--labels", nargs=2, required=True)
    ap.add_argument("--retriever", required=True)
    ap.add_argument("--index", default="")
    ap.add_argument("--leg", default="bm25")
    ap.add_argument("--k", type=int, default=5)
    ap.add_argument("--out", required=True)
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args(argv)
    pool = load(args.pool)
    l1, l2 = load(args.labels[0]), load(args.labels[1])
    kap, n_common, po = kappa(l1, l2)
    agree = agreed(l1, l2)
    tasks = [t for t in pool if t["id"] in agree]
    if args.limit:
        tasks = tasks[:args.limit]
    rr, lat, abs_ok, abs_n, errs, rows = [], [], 0, 0, [], []
    for t in tasks:
        lab = agree[t["id"]]
        if args.retriever == "ompkit":
            got, ms, err = ask_ompkit(t["task"], args.k)
        else:
            got, ms, err = ask_proto(t["task"], args.k, args.index, args.leg)
        if got is None:
            errs.append({"id": t["id"], "err": err})
            continue
        lat.append(ms)
        if lab["label"] == "NO_SKILL_APPLIES":
            abs_n += 1
            abs_ok += 1 if got["abstain"] else 0
            rows.append({"id": t["id"], "want": [], "got": got["hits"][:3], "abstain": got["abstain"]})
            continue
        want = set(lab["skills"])
        r = 0.0
        for i, h in enumerate(got["hits"][:10], start=1):
            if h in want:
                r = 1.0 / i
                break
        rr.append(r)
        rows.append({"id": t["id"], "want": sorted(want), "got": got["hits"][:5], "rr": r})
    n = len(rr) or 1
    out = {
        "retriever": args.retriever,
        "kappa": kap, "kappa_n": n_common, "observed_agreement": po,
        "pool": len(pool), "agreed": len(agree), "scored": len(rr),
        "recall@1": round(sum(1 for x in rr if x == 1.0) / n, 4),
        "recall@5": round(sum(1 for x in rr if x >= 0.2) / n, 4),
        "mrr@10": round(sum(rr) / n, 4),
        "abstention_precision": round(abs_ok / abs_n, 4) if abs_n else None,
        "abstention_n": abs_n,
        "latency_p95_ms": round(statistics.quantiles(lat, n=20)[-1], 1) if len(lat) >= 20 else (max(lat) if lat else None),
        "errors": errs, "rows": rows,
    }
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(out, fh, indent=2, sort_keys=True)
    print(json.dumps({k: v for k, v in out.items() if k not in ("rows", "errors")}, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
"""BM25F: does field weighting beat flat coverage?

Everything measured so far scores one flat blob per skill. BM25F weights the fields a document is
made of (name, description, heading, body) separately, which is the standard way to say "a match
in the name matters more than a match in the body" without inventing a boost. It is pure BM25 at
query time, so G2 is untouched.

    python3 scripts/skillpick/eval_bm25f.py --index DIR --corpus C --pool P --labels L [--k 5]
"""
import argparse
import json
import math
import re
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
    ap.add_argument("--corpus", required=True)
    ap.add_argument("--pool", required=True)
    ap.add_argument("--labels", required=True)
    ap.add_argument("--k", type=int, default=5)
    ap.add_argument("--k1", type=float, default=1.2)
    ap.add_argument("--b", type=float, default=0.75)
    args = ap.parse_args()

    # Fields per skill, from the corpus rows.
    fields = {}
    with open(args.corpus, encoding="utf-8") as fh:
        for line in fh:
            r = json.loads(line)
            skill = (r["skill"] or "").lower()
            f = fields.setdefault(skill, {"name": [], "description": [], "heading": [], "body": []})
            if not f["name"]:
                f["name"] = terms(r["skill"].replace("-", " "))
                f["description"] = terms(r.get("description") or "")
            f["heading"] += terms(r.get("heading") or "")
            f["body"] += terms(r.get("text") or "")
    n = len(fields)
    weights = {"name": 4.0, "description": 2.0, "heading": 1.5, "body": 1.0}

    # Per-term document frequency over the concatenation, and average field lengths.
    df = {}
    for sk, f in fields.items():
        for w in set(f["name"] + f["description"] + f["heading"] + f["body"]):
            df[w] = df.get(w, 0) + 1
    avg = {}
    for field in weights:
        avg[field] = sum(len(f[field]) for f in fields.values()) / n or 1.0

    pool, labels = {}, {}
    for path, dest in ((args.pool, pool), (args.labels, labels)):
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                r = json.loads(line)
                dest[r["id"]] = r
    rel = [t for t, x in labels.items() if x["label"] == "RELEVANT" and t in pool]

    def score(query_terms, f):
        total = 0.0
        for w in query_terms:
            d = df.get(w, 0)
            if not d:
                continue
            idf = math.log(1.0 + (n - d + 0.5) / (d + 0.5))
            tf = 0.0
            for field, weight in weights.items():
                toks = f[field]
                c = toks.count(w)
                if not c:
                    continue
                norm = 1.0 - args.b + args.b * (len(toks) / (avg[field] or 1.0))
                tf += weight * c / (norm or 1.0)
            if tf:
                total += idf * tf / (args.k1 + tf)
        return total

    r1 = r5 = 0
    for tid in rel:
        q = terms(pool[tid]["task"])
        ranked = sorted(fields.items(), key=lambda kv: -score(q, kv[1]))[: args.k]
        got = [sk for sk, _f in ranked]
        want = {s.lower() for s in labels[tid]["skills"]}
        if want & set(got[:1]):
            r1 += 1
        if want & set(got):
            r5 += 1
    print(json.dumps({"variant": "bm25f", "weights": weights, "k1": args.k1, "b": args.b,
                      "recall@1": round(r1 / len(rel), 4), "recall@5": round(r5 / len(rel), 4),
                      "relevant": len(rel)}, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())

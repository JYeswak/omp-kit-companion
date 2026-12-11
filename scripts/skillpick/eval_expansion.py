"""Does the build-time term-expansion table close the vocabulary gap without the embedder?

Compares, on the same 144 labels, the skill-level coverage score with and without query expansion
from `expansions.json` (neighbours of each query term, built from the section embeddings).

    python3 scripts/skillpick/eval_expansion.py --index DIR --expansions F --pool P --labels L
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
    ap.add_argument("--expansions", required=True)
    ap.add_argument("--pool", required=True)
    ap.add_argument("--labels", required=True)
    ap.add_argument("--weight", type=float, default=0.5)
    ap.add_argument("--neighbours", type=int, default=4)
    args = ap.parse_args()
    with open(args.expansions, encoding="utf-8") as fh:
        table = json.load(fh)
    con = sqlite3.connect(f"file:{os.path.join(args.index, 'skillpick.sqlite')}?mode=ro", uri=True)
    docs = {}
    for skill, heading, text in con.execute("SELECT skill, heading, text FROM sections"):
        key = (skill or "").lower()
        docs[key] = docs.get(key, "") + " " + (heading or "") + " " + (text or "")
    sets = {k: set(terms(v)) for k, v in docs.items()}
    n = len(sets)
    df = {}
    for toks in sets.values():
        for w in toks:
            df[w] = df.get(w, 0) + 1

    def expand(q):
        out = {}
        for w in q:
            out[w] = out.get(w, 0.0) + 1.0
            for neigh, sim in table.get(w, [])[: args.neighbours]:
                out[neigh] = max(out.get(neigh, 0.0), args.weight * float(sim))
        return out

    def rank(q_weights):
        idf = {w: math.log(1.0 + n / df[w]) for w in q_weights if w in df}
        denom = sum(idf[w] * wt for w, wt in q_weights.items() if w in idf) or 1.0
        scored = []
        for skill, toks in sets.items():
            s = sum(idf[w] * wt for w, wt in q_weights.items() if w in idf and w in toks)
            if s:
                scored.append((skill, s / denom))
        scored.sort(key=lambda t: -t[1])
        return [s for s, _c in scored]

    pool, labels = {}, {}
    for path, dest in ((args.pool, pool), (args.labels, labels)):
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                r = json.loads(line)
                dest[r["id"]] = r
    rel = [t for t, x in labels.items() if x["label"] == "RELEVANT" and t in pool]
    noskill = [t for t, x in labels.items() if x["label"] != "RELEVANT" and t in pool]
    stats = {"base": [0, 0, 0], "expanded": [0, 0, 0]}
    for tid in rel:
        q = terms(pool[tid]["task"])
        want = {s.lower() for s in labels[tid]["skills"]}
        for name, ranked in (("base", rank({w: 1.0 for w in q})), ("expanded", rank(expand(q)))):
            if want & set(ranked[:1]):
                stats[name][0] += 1
            if want & set(ranked[:5]):
                stats[name][1] += 1
    for name in ("base", "expanded"):
        answered = 0
        for tid in noskill:
            q = terms(pool[tid]["task"])
            ranked = rank({w: 1.0 for w in q} if name == "base" else expand(q))
            if ranked:
                answered += 1
        stats[name][2] = answered
    out = {name: {"recall@1": round(v[0] / len(rel), 4), "recall@5": round(v[1] / len(rel), 4),
                  "no_skill_answered": v[2]} for name, v in stats.items()}
    out["relevant"] = len(rel)
    out["no_skill"] = len(noskill)
    out["weight"] = args.weight
    print(json.dumps(out, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())

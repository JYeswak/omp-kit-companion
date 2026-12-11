"""Does build-time query generation (doc2query) close the vocabulary gap?

The measured failure is that a task's words are not the skill's words. Two published results say
the fix is documentation rather than the index: doc2query appends predicted queries to each
document before indexing, and tool-retrieval-bench reports paraphrase recall@5 0.20 -> 0.93 from
two plain-language example requests per tool.

This compares, on the same 144 labels:
  base    the shipped coverage score over each skill's whole text
  d2q     BM25 between the task and the skill's generated example requests
  both    the two rankings fused by reciprocal rank

    python3 scripts/skillpick/eval_doc2query.py --index DIR --pool P --labels L --queries Q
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


def bm25_scores(query_terms, docs, k1=1.2, b=0.75):
    """{doc_id: score} for a set of tokenised documents."""
    n = len(docs) or 1
    df = {}
    for toks in docs.values():
        for w in set(toks):
            df[w] = df.get(w, 0) + 1
    avg = sum(len(t) for t in docs.values()) / n or 1.0
    out = {}
    for did, toks in docs.items():
        tf = {}
        for w in toks:
            tf[w] = tf.get(w, 0) + 1
        s = 0.0
        for w in query_terms:
            if w not in tf:
                continue
            idf = math.log(1.0 + (n - df[w] + 0.5) / (df[w] + 0.5))
            s += idf * tf[w] * (k1 + 1) / (tf[w] + k1 * (1 - b + b * len(toks) / avg))
        if s:
            out[did] = s
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--index", required=True)
    ap.add_argument("--pool", required=True)
    ap.add_argument("--labels", required=True)
    ap.add_argument("--queries", required=True)
    ap.add_argument("--k", type=int, default=5)
    args = ap.parse_args()
    con = sqlite3.connect(f"file:{os.path.join(args.index, 'skillpick.sqlite')}?mode=ro", uri=True)
    docs = {}
    for skill, heading, text in con.execute("SELECT skill, heading, text FROM sections"):
        key = (skill or "").lower()
        docs[key] = docs.get(key, "") + " " + (heading or "") + " " + (text or "")
    doc_tokens = {k: terms(v) for k, v in docs.items()}
    doc_sets = {k: set(v) for k, v in doc_tokens.items()}  # 115k rebuilds made this minutes-long
    n_skills = len(docs)
    df_skill = {}
    for toks in doc_tokens.values():
        for w in set(toks):
            df_skill[w] = df_skill.get(w, 0) + 1

    gen = {}
    with open(args.queries, encoding="utf-8") as fh:
        for line in fh:
            r = json.loads(line)
            gen[r["skill"].lower()] = " ".join(r["queries"])
    gen_tokens = {k: terms(v) for k, v in gen.items()}
    # doc2query proper: the generated queries are appended to the document, then scored exactly as
    # before. That is the published method (Nogueira et al.), not a second ranking to fuse.
    exp_sets = {k: doc_sets[k] | set(gen_tokens.get(k, [])) for k in doc_sets}

    pool, labels = {}, {}
    for path, dest in ((args.pool, pool), (args.labels, labels)):
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                r = json.loads(line)
                dest[r["id"]] = r
    rel = [t for t, x in labels.items() if x["label"] == "RELEVANT" and t in pool]

    def base_rank(q_terms):
        idf = {w: math.log(1.0 + n_skills / df_skill[w]) for w in q_terms if w in df_skill}
        denom = sum(idf.values()) or 1.0
        scored = []
        for skill, toks in doc_sets.items():
            got = [w for w in q_terms if w in toks]
            if got:
                scored.append((skill, sum(idf[w] for w in got) / denom))
        scored.sort(key=lambda t: -t[1])
        return [s for s, _c in scored]

    def expand_rank(q_terms):
        idf = {w: math.log(1.0 + n_skills / df_skill[w]) for w in q_terms if w in df_skill}
        denom = sum(idf.values()) or 1.0
        scored = []
        for skill, toks in exp_sets.items():
            got = [w for w in q_terms if w in toks]
            if got:
                scored.append((skill, sum(idf[w] for w in got) / denom))
        scored.sort(key=lambda t: -t[1])
        return [s for s, _c in scored]

    def d2q_rank(q_terms):
        scores = bm25_scores(q_terms, gen_tokens)
        return [s for s, _c in sorted(scores.items(), key=lambda t: -t[1])]

    def rrf(a, b, k=60):
        score = {}
        for ranked in (a, b):
            for pos, skill in enumerate(ranked[:100], start=1):
                score[skill] = score.get(skill, 0.0) + 1.0 / (k + pos)
        return [s for s, _c in sorted(score.items(), key=lambda t: -t[1])]

    stats = {"base": [0, 0], "d2q": [0, 0], "both": [0, 0], "expand": [0, 0]}
    for tid in rel:
        q = terms(pool[tid]["task"])
        want = {s.lower() for s in labels[tid]["skills"]}
        b = base_rank(q)
        d = d2q_rank(q)
        f = rrf(b, d)
        e = expand_rank(q)
        for name, ranked in (("base", b), ("d2q", d), ("both", f), ("expand", e)):
            if want & set(ranked[:1]):
                stats[name][0] += 1
            if want & set(ranked[: args.k]):
                stats[name][1] += 1
    out = {name: {"recall@1": round(v[0] / len(rel), 4), "recall@5": round(v[1] / len(rel), 4)}
           for name, v in stats.items()}
    out["relevant"] = len(rel)
    out["skills_with_queries"] = len(gen)
    print(json.dumps(out, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())

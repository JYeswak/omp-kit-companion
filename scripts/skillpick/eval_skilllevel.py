"""Does scoring the WHOLE SKILL.md beat scoring each section separately?

Sections are short, so a task's words may appear in the skill but not in the section that matches
best. This measures skill-level coverage on the same labels: for each task, score every skill by
IDF-weighted term coverage over the concatenation of its sections, then take that skill's best
section. Reports recall at skill level so it can be compared with the section-level number.

    python3 scripts/skillpick/eval_skilllevel.py --index DIR --pool P --labels L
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
    ap.add_argument("--threshold", type=float, default=0.45)
    ap.add_argument("--require-rare", type=int, default=0,
                    help="abstain unless some matched term has df <= this (0 = off)")
    args = ap.parse_args()
    con = sqlite3.connect(f"file:{os.path.join(args.index, 'skillpick.sqlite')}?mode=ro", uri=True)
    docs, sections = {}, {}
    for skill, heading, text, sid in con.execute(
            "SELECT skill, heading, text, section_id FROM sections"):
        key = (skill or "").lower()
        docs[key] = docs.get(key, "") + " " + (heading or "") + " " + (text or "")
        sections.setdefault(key, []).append((sid, (heading or "") + " " + (text or "")))
    n = len(docs)
    df = {}
    for body in docs.values():
        for w in set(terms(body)):
            df[w] = df.get(w, 0) + 1
    pool, labels = {}, {}
    for path, dest in ((args.pool, pool), (args.labels, labels)):
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                r = json.loads(line)
                dest[r["id"]] = r
    rel = [t for t, x in labels.items() if x["label"] == "RELEVANT" and t in pool]
    noskill = [t for t, x in labels.items() if x["label"] != "RELEVANT" and t in pool]
    r1 = r5 = 0.0
    answered = 0
    for tid in rel:
        q = set(terms(pool[tid]["task"]))
        if not q:
            continue
        idf = {w: math.log(1.0 + n / df.get(w, 1)) for w in q}
        denom = sum(idf.values()) or 1.0
        scored = []
        for skill, body in docs.items():
            got = [w for w in q if w in body]
            if got:
                rare = args.require_rare and any(df.get(w, 0) <= args.require_rare for w in got)
                if args.require_rare and not rare:
                    continue
                scored.append((sum(idf[w] for w in got) / denom, skill))
        scored.sort(reverse=True)
        if not scored or scored[0][0] < args.threshold:
            continue
        answered += 1
        top = [s for _c, s in scored[:5]]
        want = {s.lower() for s in labels[tid]["skills"]}
        if want & set(top[:1]):
            r1 += 1
        if want & set(top):
            r5 += 1
    false_answer = 0
    for tid in noskill:
        q = set(terms(pool[tid]["task"]))
        idf = {w: math.log(1.0 + n / df.get(w, 1)) for w in q}
        denom = sum(idf.values()) or 1.0
        best = 0.0
        for skill, body in docs.items():
            got = [w for w in q if w in body]
            if got:
                if args.require_rare and not any(df.get(w, 0) <= args.require_rare for w in got):
                    continue
                best = max(best, sum(idf[w] for w in got) / denom)
        if best >= args.threshold:
            false_answer += 1
    print(json.dumps({"variant": "skill-level", "threshold": args.threshold,
                      "require_rare": args.require_rare,
                      "recall@1": round(r1 / max(1, len(rel)), 4),
                      "recall@5": round(r5 / max(1, len(rel)), 4),
                      "abstention_precision": round(1 - false_answer / max(1, len(noskill)), 4),
                      "answered_relevant": answered, "relevant": len(rel)}, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())

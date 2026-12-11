"""Does a yes/no verifier give the abstention precision no score threshold reached?

Runs the shipped ranker for each labelled task, then asks the local model whether its top skill
applies. Reports how often the verifier says NO on the no-skill tasks (abstention precision) and
YES on the relevant ones (kept recall).

    python3 scripts/skillpick/eval_verifier.py --index DIR --pool P --labels L [--n 36]
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import query as Q  # noqa: E402
import sqlite3  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--index", required=True)
    ap.add_argument("--pool", required=True)
    ap.add_argument("--labels", required=True)
    ap.add_argument("--n", type=int, default=0)
    ap.add_argument("--mode", choices=("listwise", "answerable"), default="listwise")
    ap.add_argument("--out", default="")
    args = ap.parse_args()
    con = sqlite3.connect(f"file:{os.path.join(args.index, 'skillpick.sqlite')}?mode=ro", uri=True)
    pool, labels = {}, {}
    for path, dest in ((args.pool, pool), (args.labels, labels)):
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                r = json.loads(line)
                dest[r["id"]] = r
    rel = [t for t, x in labels.items() if x["label"] == "RELEVANT" and t in pool]
    non = [t for t, x in labels.items() if x["label"] != "RELEVANT" and t in pool]
    if args.n:
        rel, non = rel[: args.n], non[: args.n]
    stats = {"no_skill": [0, 0], "relevant": [0, 0], "unavailable": 0}
    for label, ids in (("no_skill", non), ("relevant", rel)):
        for tid in ids:
            hits = Q.rank_skills_bm25f(con, pool[tid]["task"], limit=3)
            if not hits:
                continue
            cands = []
            for skill, _score, _terms in hits:
                got = con.execute("SELECT heading, text FROM sections WHERE lower(skill)=? "
                                  "ORDER BY rowid LIMIT 1", (skill,)).fetchone()
                cands.append((skill, ((got[0] or "") + " " + (got[1] or ""))[:260] if got else ""))
            if args.mode == "answerable":
                skill, text = cands[0]
                body = con.execute("SELECT heading, text FROM sections WHERE lower(skill)=? "
                                   "ORDER BY length(text) DESC LIMIT 1", (skill,)).fetchone()
                pick = skill if Q.verify_answerable(pool[tid]["task"], skill,
                                                    ((body[0] or "") + " " + (body[1] or ""))[:1500],
                                                    args.index) else None
            else:
                pick = Q.verify_listwise(pool[tid]["task"], cands, args.index)
            if pick is None and not any(pool[tid]["task"] for _ in (0,)):
                pass
            stats[label][1] += 1
            if pick:
                stats[label][0] += 1
            print(json.dumps({"id": tid, "label": label, "pick": pick}), flush=True)
    out = {
        "no_skill_tasks": stats["no_skill"][1],
        "no_skill_yes": stats["no_skill"][0],
        "abstention_precision": round(1 - stats["no_skill"][0] / max(1, stats["no_skill"][1]), 4),
        "relevant_tasks": stats["relevant"][1],
        "relevant_yes": stats["relevant"][0],
        "kept_rate": round(stats["relevant"][0] / max(1, stats["relevant"][1]), 4),
        "unavailable": stats["unavailable"],
    }
    print(json.dumps(out, sort_keys=True))
    if args.out:
        with open(args.out, "w", encoding="utf-8") as fh:
            json.dump(out, fh, indent=1, sort_keys=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())

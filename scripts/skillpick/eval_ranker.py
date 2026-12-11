"""The shipped ranker, scored on the adjudicated 144-task set.

It runs the real command once per task rather than re-implementing the scoring: a harness that
scores its own copy measures something nobody ships. Recall counts only answers that were
actually given (an abstained query returns nothing), so the abstention threshold is part of the
number.

    python3 scripts/skillpick/eval_ranker.py --index DIR --pool P --labels L [--out F]
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # scripts/
import pysafe  # noqa: E402

ABSTAIN = float(os.environ.get("SKILLPICK_ABSTAIN_MIN", "0.45"))


def load(path):
    out = {}
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            if line.strip():
                r = json.loads(line)
                out[r["id"]] = r
    return out


def rank(query, index, k=5):
    """[(skill, score)] exactly as the shipped command returns them, by running the command.

    Evaluating a re-implementation is how a harness ends up measuring something nobody ships."""
    env = dict(os.environ)
    env.setdefault("SKILLPICK_LOG", "0")
    r = pysafe.run_bounded([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), "query.py"),
                              query[:600], "--k", str(k), "--index", index, "--sections", "--json"],
                             timeout=120, env=env)
    if r.returncode not in (0, 3):
        raise SystemExit(f"query failed rc={r.returncode}: {r.stderr[-300:]}")
    d = json.loads(r.stdout.strip().splitlines()[-1])
    return [(x["skill"].lower(), float(x["score"])) for x in d["results"]], bool(d.get("abstain"))


def evaluate(index, pool, labels):
    rel = [tid for tid, lab in labels.items() if lab["label"] == "RELEVANT" and tid in pool]
    noskill = [tid for tid, lab in labels.items() if lab["label"] != "RELEVANT" and tid in pool]
    r1 = r5 = mrr = 0.0
    answered_relevant = 0
    for tid in rel:
        got, abstain = rank(pool[tid]["task"], index)
        names = [s for s, _c in got]
        if abstain:
            continue  # abstained: cannot be a hit
        answered_relevant += 1
        want = {s.lower() for s in labels[tid]["skills"]}
        if want & set(names[:1]):
            r1 += 1
        if want & set(names[:5]):
            r5 += 1
        for pos, name in enumerate(names[:10], start=1):
            if name in want:
                mrr += 1.0 / pos
                break
    false_answer = 0
    for tid in noskill:
        _got, abstain = rank(pool[tid]["task"], index)
        if not abstain:
            false_answer += 1
    return {
        "variant": "shipped",
        "relevant": len(rel),
        "no_skill": len(noskill),
        "answered_relevant": answered_relevant,
        "recall@1": round(r1 / max(1, len(rel)), 4),
        "recall@5": round(r5 / max(1, len(rel)), 4),
        "mrr@10": round(mrr / max(1, len(rel)), 4),
        "abstention_precision": round(1 - false_answer / max(1, len(noskill)), 4),
        "abstain_threshold": ABSTAIN,
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--index", required=True)
    ap.add_argument("--pool", required=True)
    ap.add_argument("--labels", required=True)
    ap.add_argument("--out", default="")
    args = ap.parse_args()
    pool = load(args.pool)
    labels = load(args.labels)
    runs = [evaluate(args.index, pool, labels)]
    for r in runs:
        print(json.dumps(r, sort_keys=True))
    if args.out:
        with open(args.out, "w", encoding="utf-8") as fh:
            json.dump({"runs": runs, "index": args.index}, fh, indent=2, sort_keys=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())

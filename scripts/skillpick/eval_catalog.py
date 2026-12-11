"""Can the model pick the right skill from a catalogue, and how small can that catalogue be?

If a worker can name the skill from a compressed catalogue, no retriever is needed and the product
is a one-line-per-skill reference. If it cannot at any size, selection has to be done for it.

Two arms, same 20 labels:
  full   name + description for every skill (the status quo brief, ~290k chars)
  slim   name + the first 12 words of the description (~40k chars)

Graded by exact match against the adjudicated label. The answer is cached so a re-run costs
nothing.

    python3 scripts/skillpick/eval_catalog.py --corpus C --pool P --labels L --out F [--n 20]
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.request

URL = "http://127.0.0.1:11434/api/generate"
MODEL = "gemma3:27b"
PROMPT = """You are choosing ONE skill document for a worker's task.
Answer with the skill's exact name only, nothing else. If no skill applies, answer NONE.

TASK:
{task}

CATALOGUE:
{catalog}
"""


def call(task, catalog, timeout=300):
    body = json.dumps({"model": MODEL,
                       "prompt": PROMPT.format(task=task[:1500], catalog=catalog),
                       "stream": False,
                       "options": {"temperature": 0, "num_predict": 24}}).encode()
    req = urllib.request.Request(URL, body, {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as fh:
        return (json.load(fh).get("response") or "").strip()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--corpus", required=True)
    ap.add_argument("--pool", required=True)
    ap.add_argument("--labels", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--n", type=int, default=20)
    args = ap.parse_args()
    names, desc = {}, {}
    with open(args.corpus, encoding="utf-8") as fh:
        for line in fh:
            r = json.loads(line)
            name = r["skill"]
            names[name] = True
            if name not in desc and r.get("description"):
                desc[name] = " ".join(r["description"].split())
    full = "\n".join(f"- {n}: {desc.get(n, '')[:220]}" for n in sorted(names))
    slim = "\n".join(f"- {n}: {' '.join(desc.get(n, '').split()[:12])}" for n in sorted(names))
    pool, labels = {}, {}
    for path, dest in ((args.pool, pool), (args.labels, labels)):
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                r = json.loads(line)
                dest[r["id"]] = r
    picks = [(t, labels[t]) for t in labels if labels[t]["label"] == "RELEVANT" and t in pool][: args.n]
    cache = {}
    if os.path.exists(args.out):
        with open(args.out, encoding="utf-8") as fh:
            cache = json.load(fh)
    t0 = time.time()
    for tid, lab in picks:
        for arm, catalog in (("slim", slim),):
            key = f"{tid}|{arm}"
            if key in cache:
                continue
            try:
                cache[key] = call(pool[tid]["task"], catalog)
            except Exception as e:
                cache[key] = f"ERROR {e}"
            print(f"  {key}: {cache[key][:60]}", file=sys.stderr)
            with open(args.out, "w", encoding="utf-8") as fh:
                json.dump(cache, fh, indent=1, sort_keys=True)
    stats = {}
    for arm in ("slim",):
        hit = 0
        for tid, lab in picks:
            answer = (cache.get(f"{tid}|{arm}") or "").strip().strip(".`").lower()
            want = {s.lower() for s in lab["skills"]}
            name = next((w for w in want if w in answer), None)
            if name:
                hit += 1
        stats[arm] = {"correct": hit, "of": len(picks)}
    stats["catalog_chars"] = {"full": len(full), "slim": len(slim)}
    stats["seconds"] = round(time.time() - t0)
    print(json.dumps(stats, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""Generate the example requests a worker would type when they need a skill (doc2query).

Why: the measured failure is vocabulary mismatch. "Reclaim the safe regenerable part of the
over-ceiling paths" never says *sbh*. Two published results say the fix is documentation, not the
index: doc2query appends predicted queries to each document before indexing (BM25 unchanged at
query time), and tool-retrieval-bench reports paraphrase recall@5 0.20 -> 0.93 at 500 tools from
two plain-language example requests per tool.

This runs at BUILD time and writes a sidecar, so the query path stays BM25-only and offline (G2).

    python3 scripts/skillpick/gen_queries.py --corpus CORPUS --out QUERIES.jsonl [--limit N]
"""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request

URL = "http://127.0.0.1:11434/api/generate"
MODEL = "gemma3:27b"
PROMPT = """Write {n} example requests a worker might type when they need the skill below.
Rules: plain worker voice, 3 to 10 words each, one per line, no numbering, no quotes, no preamble,
no explanation. Describe the JOB, not the skill's name.

SKILL: {skill}
{description}

Excerpt:
{excerpt}
"""


def call(skill, description, excerpt, n, timeout=180):
    body = json.dumps({
        "model": MODEL,
        "prompt": PROMPT.format(n=n, skill=skill, description=description, excerpt=excerpt),
        "stream": False,
        "options": {"temperature": 0.7, "num_predict": 40 * n + 40},
    }).encode()
    req = urllib.request.Request(URL, body, {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as fh:
        out = json.load(fh)
    lines = []
    for raw in (out.get("response") or "").splitlines():
        line = raw.strip().lstrip("-*0123456789. ").strip().strip('"').strip()
        if 3 <= len(line.split()) <= 14 and not line.lower().startswith(("thinking", "here", "sure")):
            lines.append(line)
    return lines[:n]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--corpus", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--n", type=int, default=2)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--only", default="", help="comma-separated skill names to generate for")
    args = ap.parse_args()
    want = {s.strip().lower() for s in args.only.split(",") if s.strip()}
    by_skill: dict[str, dict] = {}
    with open(args.corpus, encoding="utf-8") as fh:
        for line in fh:
            r = json.loads(line)
            name = (r["skill"] or "").lower()
            if want and name not in want:
                continue
            entry = by_skill.setdefault(name, {"description": r.get("description", ""), "body": ""})
            if len(entry["body"]) < 600:
                entry["body"] += " " + (r["heading"] or "") + " " + (r["text"] or "")[:300]
    done = set()
    if os.path.exists(args.out):
        with open(args.out, encoding="utf-8") as fh:
            for line in fh:
                try:
                    done.add(json.loads(line)["skill"])
                except Exception:
                    pass
    todo = [s for s in sorted(by_skill) if s not in done]
    if args.limit:
        todo = todo[:args.limit]
    print(f"generating for {len(todo)} skills ({len(done)} already done)", file=sys.stderr)
    t0 = time.time()
    with open(args.out, "a", encoding="utf-8") as out:
        for i, skill in enumerate(todo, start=1):
            entry = by_skill[skill]
            try:
                lines = call(skill, entry["description"][:400], entry["body"][:600].strip(), args.n)
            except (urllib.error.URLError, TimeoutError, OSError) as e:
                print(f"  {skill}: {e}", file=sys.stderr)
                continue
            if not lines:
                print(f"  {skill}: no usable lines", file=sys.stderr)
                continue
            out.write(json.dumps({"skill": skill, "queries": lines}, sort_keys=True) + "\n")
            out.flush()
            if i % 5 == 0:
                print(f"  {i}/{len(todo)} in {time.time() - t0:.0f}s", file=sys.stderr)
    print(json.dumps({"generated": len(todo), "seconds": round(time.time() - t0)}))
    return 0


if __name__ == "__main__":
    sys.exit(main())

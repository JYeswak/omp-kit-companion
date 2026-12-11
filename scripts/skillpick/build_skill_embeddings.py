"""Embed each SKILL (not each section) so a cosine leg can fuse with the BM25F skill ranking.

Sections are 19k and cost ~35 minutes to embed; skills are 1,067 and cost minutes. The ranker
already chooses a skill first and a section second, so a skill-level vector is the right grain.

Writes DIR/skill-embeddings.f32 (float32, L2-normalised) and DIR/skill-embeddings.json with the
model id, digest, dimension and the skill order.

    python3 scripts/skillpick/build_skill_embeddings.py --index DIR [--model nomic-embed-text:latest]
"""
import argparse
import array
import hashlib
import json
import os
import sqlite3
import sys
import urllib.error
import urllib.request

URL = "http://127.0.0.1:11434/api/embeddings"


def embed(text, model, timeout=120):
    body = json.dumps({"model": model, "prompt": text[:6000]}).encode()
    req = urllib.request.Request(URL, body, {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as fh:
        vec = json.load(fh)["embedding"]
    norm = sum(v * v for v in vec) ** 0.5 or 1.0
    return [v / norm for v in vec]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--index", required=True)
    ap.add_argument("--model", default="nomic-embed-text:latest")
    args = ap.parse_args()
    con = sqlite3.connect(f"file:{os.path.join(args.index, 'skillpick.sqlite')}?mode=ro", uri=True)
    skills = [r[0] for r in con.execute("SELECT skill FROM skill_meta ORDER BY skill")]
    docs = {}
    for skill, heading, text in con.execute("SELECT lower(skill), heading, text FROM sections"):
        docs.setdefault(skill, []).append((heading or "") + " " + (text or ""))
    done = 0
    out = array.array("f")
    dim = 0
    for i, skill in enumerate(skills, start=1):
        body = " ".join(docs.get(skill, []))[:6000]
        try:
            vec = embed(f"{skill.replace('-', ' ')}. {body}", args.model)
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            print(f"  {skill}: {e}", file=sys.stderr)
            vec = [0.0] * (dim or 768)
        dim = len(vec)
        out.extend(vec)
        done += 1
        if i % 100 == 0:
            print(f"  {i}/{len(skills)}", file=sys.stderr)
    path = os.path.join(args.index, "skill-embeddings.f32")
    with open(path, "wb") as fh:
        out.tofile(fh)
    with open(path, "rb") as fh:
        digest = hashlib.sha256(fh.read()).hexdigest()
    payload = json.dumps({"model": args.model, "dim": dim, "rows": len(skills),
                          "skills": skills, "normalised": True, "sha256": digest},
                         sort_keys=True)
    with open(os.path.join(args.index, "skill-embeddings.json"), "w", encoding="utf-8") as fh:
        fh.write(payload)
    print(json.dumps({"skills": len(skills), "dim": dim, "bytes": os.path.getsize(path)}))
    return 0 if done else 1


if __name__ == "__main__":
    sys.exit(main())

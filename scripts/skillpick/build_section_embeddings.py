"""Embed every corpus chunk once: the section-level leg the v1 build never had.

v1 embedded one vector per SKILL (1,067 rows), so it could not rank sections at all — the leg lost
to BM25 by 1.3 pp and was deleted, which read as "embeddings do not help here". This embeds the
documents instead: 85,800 chunks from the v2 corpus, including the reference markdown beside each
skill and the 29 nested skills v1 dropped.

Checkpointed: every --flush rows the vectors so far are appended to `.f32` and their identities to
`.json`, so a killed run resumes instead of starting over.

    python3 scripts/skillpick/build_section_embeddings.py --corpus C --out DIR [--workers 8]
"""
import argparse
import array
import json
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

URL = "http://127.0.0.1:11434/api/embeddings"
MODEL = "nomic-embed-text:latest"
DIM = 768
PROMPT_CHARS = 2000


def embed_one(item):
    idx, text = item
    body = json.dumps({"model": MODEL, "prompt": text[:PROMPT_CHARS]}).encode()
    for attempt in range(3):
        try:
            req = urllib.request.Request(URL, body, {"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=120) as fh:
                vec = json.load(fh)["embedding"]
            norm = sum(v * v for v in vec) ** 0.5 or 1.0
            return idx, [v / norm for v in vec]
        except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, OSError):
            if attempt == 2:
                return idx, None
            time.sleep(1.0 + attempt)
    return idx, None


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--corpus", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--flush", type=int, default=2000)
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args(argv)

    os.makedirs(args.out, exist_ok=True)
    with open(args.corpus, encoding="utf-8") as fh:
        rows = [json.loads(line) for line in fh]
    if args.limit:
        rows = rows[: args.limit]
    f32 = os.path.join(args.out, "section-embeddings.f32")
    meta_path = os.path.join(args.out, "section-embeddings.json")
    done, vectors = 0, array.array("f")
    if os.path.exists(f32) and os.path.exists(meta_path):
        with open(meta_path, encoding="utf-8") as fh:
            meta = json.loads(fh.read())
        done = int(meta.get("rows", 0))
        with open(f32, "rb") as fh:
            vectors.fromfile(fh, os.path.getsize(f32) // 4)
        print(f"resuming at {done}", flush=True)
    order = [{"skill": r["skill"], "section_id": r["section_id"], "path": r["path"]}
             for r in rows[:done]]

    started = time.time()
    batch = []
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        for i in range(done, len(rows)):
            text = (rows[i].get("heading") or "") + "\n" + (rows[i].get("text") or "")
            batch.append((i, text))
            if len(batch) < args.workers * 4:
                continue
            for idx, vec in sorted(pool.map(embed_one, batch)):
                if vec is None:
                    print(f"FAILED at row {idx}", file=sys.stderr)
                    return 3
                vectors.extend(vec)
                r = rows[idx]
                order.append({"skill": r["skill"], "section_id": r["section_id"], "path": r["path"]})
            batch = []
            if len(order) - done >= args.flush:
                with open(f32, "wb") as fh:
                    vectors.tofile(fh)
                with open(meta_path, "w", encoding="utf-8") as fh:
                    fh.write(json.dumps(
                        {"model": MODEL, "dim": DIM, "rows": len(order), "order": order},
                        sort_keys=True))
                rate = (len(order) - done) / max(time.time() - started, 1e-6)
                print(f"{len(order)}/{len(rows)} ({rate:.1f}/s, "
                      f"eta {(len(rows)-len(order))/max(rate,1e-6)/60:.1f} min)", flush=True)
        for idx, vec in sorted(pool.map(embed_one, batch)):
            if vec is None:
                print(f"FAILED at row {idx}", file=sys.stderr)
                return 3
            vectors.extend(vec)
            r = rows[idx]
            order.append({"skill": r["skill"], "section_id": r["section_id"], "path": r["path"]})

    with open(f32, "wb") as fh:
        vectors.tofile(fh)
    with open(meta_path, "w", encoding="utf-8") as fh:
        fh.write(json.dumps(
            {"model": MODEL, "dim": DIM, "rows": len(order), "order": order,
             "corpus_rows": len(rows), "seconds": round(time.time() - started, 1)}, sort_keys=True))
    print(json.dumps({"rows": len(order), "bytes": os.path.getsize(f32),
                      "seconds": round(time.time() - started, 1)}, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
"""Independent check of stored byte offsets against the raw files.

The builder now verifies each offset as it writes, so this is a second, differently-written
check: it re-reads the corpus and the bytes, and it can fail. Run from the checkout root:
    python3 scripts/skillpick/check_offsets.py [--limit N]
Exit 0 only if every section with a heading starts on the line its offset names.
"""
import argparse
import json
import os
import sys

CORPUS = os.path.expanduser("~/.local/state/omp-kit/skillpick/corpus.jsonl")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--corpus", default=CORPUS)
    ap.add_argument("--limit", type=int, default=0, help="check at most this many rows (0 = all)")
    args = ap.parse_args()
    if not os.path.exists(args.corpus):
        print(f"no corpus at {args.corpus}", file=sys.stderr)
        return 2
    cache: dict[str, bytes] = {}
    bad, checked = [], 0
    with open(args.corpus, encoding="utf-8") as fh:
        for line in fh:
            r = json.loads(line)
            if args.limit and checked >= args.limit:
                break
            raw = cache.get(r["path"])
            if raw is None:
                with open(r["path"], "rb") as f:
                    raw = cache[r["path"]] = f.read()
            checked += 1
            head = r["heading"]
            if not head:
                continue
            at = r["byte_offset"]
            first = raw[at:at + 400].split(b"\n", 1)[0]
            if not first.lstrip().startswith(b"#") or head.encode("utf-8") not in first:
                bad.append({"path": r["path"], "section_id": r["section_id"], "at": at,
                            "bytes": first[:40].decode("utf-8", "replace")})
    print(json.dumps({"checked": checked, "bad": len(bad), "examples": bad[:5]}, indent=1))
    return 0 if not bad else 1


if __name__ == "__main__":
    sys.exit(main())

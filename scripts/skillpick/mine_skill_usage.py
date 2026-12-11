"""Mine real (task, skill) pairs from this machine's own sessions.

Why: doc2query works when the generator has seen queries from the target distribution. We have no
trained generator, but we do have the distribution itself — every session that read a SKILL.md was
a task that needed that skill. Those pairs are real worker voice, they cost nothing to generate,
and they are exactly what the published tool-retrieval result says matters (curated, user-voice
examples beat a better index).

Output: usage.jsonl {skill, task, session} — the task is the session's first real user message.

    python3 scripts/skillpick/mine_skill_usage.py --out usage.jsonl [--limit N]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys

ROOT = os.path.join(os.path.expanduser("~"), ".omp", "profiles")
SKILL_REF = re.compile(r"skills/([A-Za-z0-9_.-]+)/SKILL\.md|skill://([A-Za-z0-9_.-]+)")
SKIP = ("<", "[Request interrupted", "Caveat:", "Summarize", "Write a report",
        # harness templates: identical text across hundreds of sessions, so they teach the index
        # nothing and swamp every other pair
        "Complete assignment thoroughly", "You are a worker in pool")
MIN_CHARS, MAX_CHARS = 60, 400


def sessions(limit: int):
    seen = 0
    for dirpath, _dirs, files in os.walk(ROOT):
        for name in files:
            if not name.endswith(".jsonl"):
                continue
            yield os.path.join(dirpath, name)
            seen += 1
            if limit and seen >= limit:
                return


def first_user_text(lines) -> str | None:
    for i, line in enumerate(lines):
        if i > 40:
            break
        if '"role":"user"' not in line and '"role": "user"' not in line:
            continue
        try:
            rec = json.loads(line)
        except Exception:
            continue
        msg = rec.get("message") or rec
        if (msg.get("role") or rec.get("role")) != "user":
            continue
        content = msg.get("content") or rec.get("content")
        if isinstance(content, list):
            content = " ".join(part.get("text", "") for part in content if isinstance(part, dict))
        if not isinstance(content, str):
            continue
        text = " ".join(content.split())
        if len(text) < MIN_CHARS or text.startswith(SKIP):
            continue
        return text[:MAX_CHARS]
    return None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()
    pairs = 0
    scanned = 0
    with open(args.out, "w", encoding="utf-8") as out:
        for path in sessions(args.limit):
            scanned += 1
            try:
                with open(path, encoding="utf-8", errors="replace") as fh:
                    lines = fh.readlines()
            except OSError:
                continue
            hits = []
            for line in lines:
                for m in SKILL_REF.finditer(line):
                    name = (m.group(1) or m.group(2) or "").lower()
                    if name and name not in hits:
                        hits.append(name)
            if not hits:
                continue
            task = first_user_text(lines)
            if not task:
                continue
            # The FIRST skill a session opened is the one the task sent it to; later reads are
            # consequences (a skill citing another). One pair per session, not one per read.
            out.write(json.dumps({"skill": hits[0], "task": task, "session": os.path.basename(path)},
                                 sort_keys=True) + "\n")
            pairs += 1
            if scanned % 500 == 0:
                print(f"  scanned {scanned} sessions, {pairs} pairs", file=sys.stderr)
    print(json.dumps({"sessions_scanned": scanned, "pairs": pairs}))
    return 0


if __name__ == "__main__":
    sys.exit(main())

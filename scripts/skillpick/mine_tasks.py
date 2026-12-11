#!/usr/bin/env python3
"""Mine candidate evaluation tasks from this machine's own history.

Sources, in priority order:
  1. Session transcripts (~/.omp/profiles/*/agent/sessions/**/*.jsonl): the first user
     message of each top-level session that is a real request, truncated to 600 chars.
  2. The SkillGrowth tracker (br list -p 0 -n 0 --json): bead titles + the first paragraph
     of each description.
  3. Board task threads (vb tasks --for ... --state all --json) when Board is reachable.

Output: candidates.jsonl {id, source, task, path_ref, chars}. No label is attached here; two
independent labellers see only `id` and `task` in a shuffled file and assign the skill(s) in
a separate file (see blind_label.py).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))  # scripts/
import pysafe  # noqa: E402

SESSION_ROOTS = (os.path.join(os.path.expanduser("~"), ".omp", "profiles"),)
SKIP_PREFIXES = ("<", "[Request interrupted", "Caveat:", "Summarize", "Write a report")
MIN_CHARS, MAX_CHARS = 80, 600
# `--max-chars` and `--whole-message` exist because the 600-char, first-line-only default makes a
# pool whose tasks are cut mid-sentence: 15 of the 20 used for the end-to-end run stopped at the
# cap and 19 referred to context the pool did not carry, so no worker could finish them from their
# own text. The default keeps the original pool reproducible.
WHOLE_MESSAGE = False


def first_user_text(path: str) -> str | None:
    """First user-role message text of a session transcript, or None."""
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            for i, line in enumerate(fh):
                if i > 40:
                    break
                if '"role":"user"' not in line and '"role": "user"' not in line:
                    continue
                try:
                    rec = json.loads(line)
                except Exception:
                    continue
                msg = rec.get("message") or {}
                if msg.get("role") != "user":
                    continue
                c = msg.get("content")
                if isinstance(c, str):
                    text = c
                elif isinstance(c, list):
                    text = " ".join(p.get("text", "") for p in c if isinstance(p, dict))
                else:
                    continue
                text = " ".join(text.split())
                if not text or text.startswith(SKIP_PREFIXES):
                    return None
                for pre in ("Complete assignment thoroughly: ", "Complete assignment: "):
                    if text.startswith(pre):
                        text = text[len(pre):]
                        break
                head = text if WHOLE_MESSAGE else text.split("\n")[0]
                for pre in ("# Target ", "# Target Area: ", "# Goal "):
                    if head.startswith(pre):
                        head = head[len(pre):]
                        break
                if re.search(r"\b\d+(\.\d+)?\s*(hours?|hrs?|days?)\b", text, re.I):
                    return None  # multi-hour work does not fit one evaluation slot
                return head.replace("`", "")[:MAX_CHARS].strip()
    except OSError:
        return None
    return None


def add(out, seen, source, task, path_ref):
    task = " ".join(task.split())
    if not (MIN_CHARS <= len(task) <= MAX_CHARS):
        return
    if task.startswith(SKIP_PREFIXES):
        return
    tid = hashlib.sha256(task.encode()).hexdigest()[:12]
    if tid in seen:
        return
    seen.add(tid)
    out.append({"id": tid, "source": source, "task": task, "path_ref": path_ref,
                "chars": len(task)})


def from_sessions(out, seen, limit):
    n = 0
    for root in SESSION_ROOTS:
        for dirpath, dirs, files in os.walk(root):
            dirs.sort()
            if "agent/subagents" in dirpath or "/subagents/" in dirpath:
                continue
            for f in sorted(files):
                if not f.endswith(".jsonl"):
                    continue
                p = os.path.join(dirpath, f)
                t = first_user_text(p)
                if t:
                    add(out, seen, "session", t, p)
                    n += 1
                if n >= limit:
                    return n
    return n


def from_beads(out, seen, project, limit):
    try:
        # Resolve the binary to an absolute path before it becomes an argv[0]: a relative or
        # injected value must not pick what runs.
        br = shutil.which("br") or os.path.join(os.path.expanduser("~"), ".local", "bin", "br")
        if not os.path.isabs(br) or not os.access(br, os.X_OK):
            raise RuntimeError(f"br not runnable: {br}")
        raw = pysafe.run_bounded([br, "--no-auto-import", "--no-auto-flush",
                                  "-p", project, "list", "-n", "0", "--json"], timeout=60)
        d = json.loads(raw.stdout or "{}")
    except Exception as e:
        print(f"beads-unavailable: {e}", file=sys.stderr)
        return 0
    items = [b for b in (d if isinstance(d, list) else []) if isinstance(b, dict)]
    n = 0
    for b in items[:limit]:
        raw = (b.get("description") or "").strip()
        desc = raw if WHOLE_MESSAGE else raw.split("\n\n")[0]
        task = f"{b.get('title','')}. {desc}"
        add(out, seen, "bead", task, b.get("id", ""))
        n += 1
    return n


def main(argv=None) -> int:
    global MAX_CHARS, WHOLE_MESSAGE
    ap = argparse.ArgumentParser()
    ap.add_argument("--max-chars", type=int, default=MAX_CHARS,
                    help="task text cap (default 600, the original pool)")
    ap.add_argument("--whole-message", action="store_true",
                    help="keep the whole user message instead of its first line")
    ap.add_argument("--out", required=True)
    ap.add_argument("--sessions", type=int, default=400)
    ap.add_argument("--beads", type=int, default=60)
    ap.add_argument("--project", default="skill-library-growth")
    args = ap.parse_args(argv)
    MAX_CHARS = args.max_chars
    WHOLE_MESSAGE = args.whole_message
    out, seen = [], set()
    ns = from_sessions(out, seen, args.sessions)
    nb = from_beads(out, seen, args.project, args.beads)
    with open(args.out, "w", encoding="utf-8") as fh:
        for r in out:
            fh.write(json.dumps(r, sort_keys=True) + "\n")
    print(json.dumps({"candidates": len(out), "sessions": ns, "beads": nb}, sort_keys=True))
    return 0 if out else 1


if __name__ == "__main__":
    sys.exit(main())
#!/usr/bin/env python3
"""SKILLPICK1 corpus builder: every SKILL.md under the skill homes, sectioned and hashed.

Output (one JSON object per line, byte-stable ordering):
  {skill, section_id, heading, text, path, mtime, sha256, source_kind}

G1: every skill directory is either parsed or named in the report; nothing is skipped
silently. A directory with no SKILL.md at any depth is recorded as "no-skill-file", a
file that fails to parse as "parse-error", and the build exits 1 while any failure exists.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys

from common import homes_or_empty
from frontmatter import frontmatter  # shared with sections.py: one parser, two callers
HEADING = re.compile(r"^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$")


def sections(text: str) -> list[tuple[int, str, str]]:
    """[(char_offset, heading, body)]; text before the first heading has heading ''."""
    out = []
    cur_off, cur_head, buf, offset = 0, "", [], 0
    in_code = False
    for line in text.splitlines(keepends=True):
        stripped = line.lstrip()
        if stripped.startswith(("```", "~~~")):
            in_code = not in_code
        m = None if in_code else HEADING.match(line.rstrip("\n"))
        if m:
            if buf:
                out.append((cur_off, cur_head, "".join(buf)))
            cur_off, cur_head, buf = offset, m.group(2).strip(), [line]
        else:
            buf.append(line)
        offset += len(line)
    if buf:
        out.append((cur_off, cur_head, "".join(buf)))
    return out


def sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


SKIP_DIRS = {".git", "node_modules", "__pycache__", ".curator_backups", ".pre-edit-backups",
             ".non-skill-dirs-relocated-20260610", "iterations"}
MAX_DOCS = 24
CHUNK = 1600


def find_skill_files(root: str) -> list[str]:
    """Every SKILL.md under root, including nested ones.

    The v1 walk stopped at the first SKILL.md it met, on the belief that skills never nest. They
    do: `mlops/inference/vllm`, `media/youtube-content`, `.system/review-agent` and 26 more were
    skipped, and the G1 report read clean because the parent was named as "no-skill-file" rather
    than the documents being named as dropped.
    """
    found, stack = [], [root]
    while stack:
        d = stack.pop()
        try:
            entries = sorted(os.listdir(d))
        except OSError:
            continue
        if "SKILL.md" in entries:
            found.append(os.path.join(d, "SKILL.md"))
            if LAYOUT != "v2":
                # v1 stopped here on the belief that skills never nest; keeping that walk for v1 is
                # what makes the 2026-12-10 corpus reproducible.
                continue
        for e in entries:
            if LAYOUT == "v2" and (e in SKIP_DIRS or (e.startswith(".") and e != ".system")):
                continue
            p = os.path.join(d, e)
            if os.path.isdir(p) and not os.path.islink(p):
                stack.append(p)
    return sorted(found)


def reference_docs(skill_root: str, primary: str) -> list[str]:
    """Markdown files shipped beside a SKILL.md; MAX_DOCS per skill keeps one big skill bounded."""
    out = []
    for dirpath, dirs, files in os.walk(skill_root):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS and not d.startswith("."))
        for f in sorted(files):
            if not f.lower().endswith(".md"):
                continue
            if f == "SKILL.md":
                continue  # indexed as its own document by find_skill_files
            p = os.path.join(dirpath, f)
            if os.path.abspath(p) != os.path.abspath(primary):
                out.append(p)
    return out[:MAX_DOCS]


def chunked(parts, limit: int = CHUNK):
    """Split a section longer than `limit` at blank lines, keeping the heading on every part."""
    out = []
    for off, head, body in parts:
        if len(body) <= limit:
            out.append((off, head, body))
            continue
        start, buf = off, []
        for line in body.splitlines(keepends=True):
            buf.append(line)
            if len("".join(buf)) >= limit and not line.strip():
                out.append((start, head if not out or out[-1][1].split(" (cont.)")[0] != head
                            else f"{head} (cont.)", "".join(buf)))
                start += len("".join(buf))
                buf = []
        if buf:
            piece = "".join(buf)
            cont = out and out[-1][1].startswith(head)
            out.append((start, f"{head} (cont.)" if cont else head, piece))
    return out


def homes_sidecar(out_path: str) -> str:
    return os.path.join(os.path.dirname(os.path.abspath(out_path)), "corpus-homes.json")


LAYOUT = "v1"


def build(homes) -> tuple[list[dict], list[dict], list[dict]]:
    rows, failures, notes = [], [], []
    seen_docs: set[str] = set()
    seen_real = set()
    for home in homes:
        real = os.path.realpath(home)
        if not os.path.isdir(real):
            notes.append({"path": home, "reason": "home-missing"})
            continue
        for skill_dir in sorted(os.listdir(real)):
            d = os.path.join(real, skill_dir)
            if not os.path.isdir(d):
                continue
            rd = os.path.realpath(d)
            if rd in seen_real:
                notes.append({"path": rd, "reason": "duplicate-home"})
                continue
            seen_real.add(rd)
            files = find_skill_files(rd)
            for f in files:
                seen_docs.add(os.path.realpath(f))
            if not files:
                notes.append({"path": rd, "reason": "no-skill-file",
                              "entries": sorted(os.listdir(rd))[:12]})
                continue
            for path in files:
                try:
                    with open(path, "r", encoding="utf-8", errors="strict", newline="") as fh:
                        text = fh.read()
                    meta, fm_len = frontmatter(text)
                    body = text[fm_len:]
                    raw = text.encode("utf-8")
                    file_sha = sha256(path)
                    mtime = int(os.stat(path).st_mtime)
                    name = meta.get("name") or os.path.basename(os.path.dirname(path))
                    kind = "root" if path == os.path.join(rd, "SKILL.md") else "nested"
                    parts = sections(body)
                    if not parts:
                        # Frontmatter and nothing else is a legitimate short skill, not a defect.
                        notes.append({"path": path, "reason": "no-sections"})
                        continue
                    base = len(text[:fm_len].encode())
                    if LAYOUT == "v2":
                        parts = chunked(parts)
                    for idx, (off, head, chunk) in enumerate(parts):
                        # `off` indexes `body`, not `text`: using text[:off] shifted every section
                        # after a long frontmatter, which was 5,292 of 19,246 rows. Each offset is
                        # now checked against the raw bytes before it is stored.
                        at = base + len(body[:off].encode("utf-8"))
                        if head and not head.endswith("(cont.)"):
                            # `head` is the heading text without its #'s, so compare the line.
                            line = raw[at:at + 400].split(b"\n", 1)[0]
                            if not line.lstrip().startswith(b"#") or head.encode("utf-8") not in line:
                                failures.append({"path": path, "reason": "offset-mismatch",
                                                 "detail": f"section {idx:02d} at {at}"})
                                continue
                        rows.append({
                            "skill": name,
                            "section_id": f"{idx:02d}",
                            "heading": head,
                            "text": chunk,
                            "path": path,
                            "byte_offset": at,
                            "mtime": mtime,
                            "sha256": file_sha,
                            "source_kind": kind,
                            "description": meta.get("description", ""),
                        })
                    if LAYOUT == "v2":
                        skill_root = os.path.dirname(path)
                        for doc_index, doc in enumerate(reference_docs(skill_root, path)):
                            real_doc = os.path.realpath(doc)
                            if real_doc in seen_docs:
                                continue
                            seen_docs.add(real_doc)
                            try:
                                with open(doc, "r", encoding="utf-8", errors="strict") as fh:
                                    dtext = fh.read()
                            except Exception as e:  # named, never silent
                                failures.append({"path": doc, "reason": "doc-parse-error",
                                                 "detail": repr(e)})
                                continue
                            dsha = sha256(doc)
                            dmt = int(os.stat(doc).st_mtime)
                            rel = os.path.relpath(doc, skill_root)
                            for j, (off, head, chunk) in enumerate(chunked(sections(dtext))):
                                rows.append({
                                    "skill": name,
                                    "section_id": f"d{doc_index:02d}-{j:02d}",
                                    "heading": head,
                                    "text": chunk,
                                    "path": doc,
                                    "byte_offset": off,
                                    "mtime": dmt,
                                    "sha256": dsha,
                                    "source_kind": f"doc:{rel}",
                                    "description": "",
                                })
                except Exception as e:  # named, never silent
                    failures.append({"path": path, "reason": "parse-error", "detail": repr(e)})
    rows.sort(key=lambda r: (r["path"], r["byte_offset"]))
    return rows, failures, notes


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True, help="corpus.jsonl path")
    ap.add_argument("--report", required=True, help="corpus-report.json path")
    ap.add_argument("--home", action="append", default=None)
    ap.add_argument("--layout", choices=("v1", "v2"), default="v1",
                    help="v2 also indexes nested SKILL.md files and the markdown shipped beside "
                         "them; v1 is the section-only corpus the 2026-12-10 numbers came from")
    args = ap.parse_args(argv)
    global LAYOUT
    LAYOUT = args.layout
    homes = args.home or list(homes_or_empty())
    if not homes:
        print("no skill homes: pass --home/--root (the kit CLI does) or set OMP_KIT_SKILL_HOMES", file=sys.stderr)
        return 2
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    rows, failures, notes = build(homes)
    # Write last and atomically: a failing run used to truncate the good corpus in place while the
    # index still pointed at rows that no longer existed.
    tmp = args.out + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        for r in rows:
            fh.write(json.dumps(r, sort_keys=True, ensure_ascii=False) + "\n")
    with open(tmp, "rb") as fh:
        corpus_sha = hashlib.sha256(fh.read()).hexdigest()
    if not rows:
        # An empty corpus is a failure, not a success: the index would answer nothing and the
        # caller would never learn why (G7: an empty index is a loud non-zero exit).
        failures.append({"path": ", ".join(homes), "reason": "empty-corpus",
                         "detail": "no SKILL.md rows from these homes"})
    replaced = not failures
    if failures:
        os.replace(tmp, args.out + ".rejected")
    else:
        os.replace(tmp, args.out)
    # Library identity, not the command line: one configured home symlinks the other on this host, and
    # naming both once produced a corpus of 19,246 rows over 1,073 files (1,063 duplicated). The
    # report must say whether the counts describe the library or the arguments.
    if not replaced:
        # A rejected build must not re-stamp homes over a corpus it did not write, but it must
        # still say why it failed: skills-cli.ts tells the operator to read the report.
        with open(args.report + ".rejected", "w", encoding="utf-8") as fh:
            json.dump({"failures": failures, "notes": notes, "layout": LAYOUT}, fh,
                      indent=1, sort_keys=True)
        for f in failures[:20]:
            print(f"corpus: {f.get('reason')}: {f.get('path')}", file=sys.stderr)
        print(f"corpus: {len(failures)} failure(s); report at {args.report}.rejected", file=sys.stderr)
        return 1
    from common import unique_homes
    lib = unique_homes(homes)
    dup_paths = len(rows) - len({(r["path"], r["byte_offset"]) for r in rows})
    report = {
        "homes": homes,
        "homes_unique": list(lib),
        "duplicate_rows": dup_paths,
        "layout": LAYOUT,
        "skills_parsed": len(sorted({r["skill"] for r in rows})),
        "sections": len(rows),
        "files": len({r["path"] for r in rows}),
        "no_skill_file": [n for n in notes if n["reason"] == "no-skill-file"],
        "duplicates": [n for n in notes if n["reason"] == "duplicate-home"],
        "failures": failures,
        "corpus_sha256": corpus_sha,
    }
    with open(args.report, "w", encoding="utf-8") as fh:
        json.dump(report, fh, indent=2, sort_keys=True)
    # The build reads the report for the homes actually indexed, so its stamp cannot diverge.
    with open(homes_sidecar(args.out), "w", encoding="utf-8") as fh:
        json.dump({"homes": homes}, fh)
    print(json.dumps({
        "skills_parsed": report["skills_parsed"], "sections": report["sections"],
        "files": report["files"], "no_skill_file": len(report["no_skill_file"]),
        "failures": len(failures), "corpus_sha256": corpus_sha[:16],
    }, sort_keys=True))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
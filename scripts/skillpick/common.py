"""Shared pieces for the skillpick scripts: corpus fingerprint and stopwords.

One implementation on purpose: the builder stamps `corpus_live_sha256` and the query re-computes
it, so a divergence between two copies would silently disable the stale flag (G7).
"""
from __future__ import annotations

import hashlib
import json
import os
import re

def default_homes() -> tuple[str, ...]:
    """Skill homes: OMP_KIT_SKILL_HOMES (path-separated) or the two conventional homes under $HOME."""
    override = os.environ.get("OMP_KIT_SKILL_HOMES")
    if not override:
        # The kit CLI always exports this; a bare run names its homes explicitly.
        raise SystemExit("OMP_KIT_SKILL_HOMES is unset: pass --home/--root, or run through `omp-kit skills`")
    return tuple(os.path.expanduser(p) for p in override.split(os.pathsep) if p)


def homes_or_empty() -> tuple[str, ...]:
    try:
        return default_homes()
    except SystemExit:
        return ()
WORD = re.compile(r"[a-z0-9_]{2,}")
STOP = frozenset("""a an the and or but if then than that this these those is are was were be been
being do does did doing have has had having i you he she it we they me my your our their what which
who whom onto into for from with without about over under on in at by to of as so such not no nor
can could would should will shall may might must just also very more most some any all each every
""".split())


def tokens(text: str) -> list[str]:
    return [w for w in WORD.findall(text.lower()) if w not in STOP]


def unique_homes(homes) -> tuple[str, ...]:
    """Homes after realpath, in order: on this machine one home is a symlink to the other, and a
    second walk of it doubled every file, so the fingerprint described the list, not the library."""
    seen, out = set(), []
    for home in homes:
        real = os.path.realpath(home)
        if real not in seen and os.path.isdir(real):
            seen.add(real)
            out.append(real)
    return tuple(out)


def skill_files(homes) -> list[str]:
    paths = []
    for home in unique_homes(homes):
        for root, dirs, files in os.walk(home, followlinks=True):
            if "SKILL.md" in files:
                paths.append(os.path.join(root, "SKILL.md"))
                dirs[:] = []
    return sorted(paths)


def corpus_live_sha(homes) -> str:
    """Cheap fingerprint: every SKILL.md path with its mtime and size."""
    h = hashlib.sha256()
    for p in skill_files(homes):
        try:
            st = os.stat(p)
        except OSError:
            continue
        h.update(f"{p}:{int(st.st_mtime)}:{st.st_size}\n".encode())
    return h.hexdigest()

def read_text(path: str) -> str:
    with open(path, encoding="utf-8") as fh:
        return fh.read()


def read_json(path: str):
    return json.loads(read_text(path))

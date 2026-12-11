#!/usr/bin/env python3
"""G7 proof: the four honest-failure exits, on a fixture corpus that never touches the live one.

  g7_proof.py --out DIR   (writes DIR/g7-honest-failure.json and the fixture tree beside it)

Expected: match 0, unmatched 3 (abstain), missing index 4, empty index 4, stale corpus 5.
"""
from __future__ import annotations

import argparse
import json
import os
import pathlib
import shutil
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))


sys.path.insert(0, os.path.dirname(HERE))
from kitlib_run import run as _bounded_run  # noqa: E402  (the kit's one spawn primitive)


def run(*argv, **kw):
    """Run a probe child under the kit's bounded primitive; returns its rc and output."""
    rc = _bounded_run([sys.executable, *argv], deadline_s=300,
                      env=kw.get("env"), max_output_bytes=1 << 20)

    class _R:
        returncode = rc.rc or 0
        stdout = (rc.stdout or b"").decode("utf-8", "replace")
        stderr = (rc.stderr or b"").decode("utf-8", "replace")

    return _R()


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    args = ap.parse_args(argv)
    base = pathlib.Path(args.out)
    base.mkdir(parents=True, exist_ok=True)
    fx = base / f"fixtures-{os.getpid()}"
    home = fx / "skills"
    for name, body in {
        "alpha": ("---\nname: alpha-skill\ndescription: alpha does widgets\n---\n\n# Alpha\n\n"
                  "Use alpha to fix widgets.\n\n## Steps\n\nRun alpha --fix.\n"),
        "beta": "---\nname: beta-skill\ndescription: beta does gadgets\n---\n\n# Beta\n\nUse beta to build gadgets.\n",
    }.items():
        (home / name).mkdir(parents=True, exist_ok=True)
        (home / name / "SKILL.md").write_text(body)
    idx = fx / "index"
    c = run(os.path.join(HERE, "corpus.py"), "--out", str(fx / "corpus.jsonl"),
            "--report", str(fx / "report.json"), "--home", str(home))
    b = run(os.path.join(HERE, "build_index.py"), "--corpus", str(fx / "corpus.jsonl"),
            "--out", str(idx), "--home", str(home))
    if c.returncode or b.returncode:
        print(f"fixture build failed: corpus={c.returncode} index={b.returncode}\n{c.stderr}{b.stderr}", file=sys.stderr)
        return 1

    def q(text, index=idx):
        p = run(os.path.join(HERE, "query.py"), text, "--k", "3", "--index", str(index),
                "--leg", "bm25", "--json", "--home", str(home))
        return p.returncode, p.stdout.strip(), p.stderr.strip()

    cases = {
        "match": (q("fix widgets with alpha"), 0),
        "unmatched": (q("zebra quantum llama"), 3),
        "missing_index": (q("fix widgets", index=fx / "nope"), 4),
    }
    empty = fx / "empty"
    empty.mkdir(parents=True, exist_ok=True)
    shutil.copy(idx / "skillpick.sqlite", empty / "skillpick.sqlite")
    (empty / "manifest.json").write_text(json.dumps({
        "schema": 1, "sections": 0, "index_sha": "x", "corpus_sha256": "y",
        "embedder": {"leg": "none", "dim": 0}}))
    cases["empty_index"] = (q("fix widgets", index=empty), 4)
    time.sleep(1.1)  # a distinct mtime, so the fingerprint must differ
    (home / "alpha" / "SKILL.md").write_text((home / "alpha" / "SKILL.md").read_text()
                                             + "\n## Extra\n\nNew section here.\n")
    cases["stale"] = (q("fix widgets with alpha"), 5)

    out, ok = {}, True
    for name, ((rc, stdout, stderr), want) in cases.items():
        good = rc == want
        ok = ok and good
        out[name] = {"rc": rc, "expected": want, "pass": good,
                     "stdout": stdout[:300], "stderr": stderr[:160]}
        print(f"{name:14s} rc={rc} want={want} {'OK' if good else 'MISMATCH'} {stderr[:50]!r}")
    out["_all_pass"] = ok
    (base / "g7-honest-failure.json").write_text(json.dumps(out, indent=2, sort_keys=True))
    print(json.dumps({"all_pass": ok}, sort_keys=True))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
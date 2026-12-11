#!/usr/bin/env python3
"""SKILLPICK1 step 7: the query log reader and the drift check.

  drift.py status --index DIR [--home DIR]...   JSON: does the live corpus still match the index?
  drift.py log --index DIR --query Q [--skills A,B] [--abstain] [--stale]
                                                 append one query row to query-log.jsonl
  drift.py report --index DIR                   how often queries were answered, abstained, went
                                                 stale, and which skills were returned

The log holds no result text and no user identity: a query, the index sha it hit, a boolean
abstain and a boolean stale, and the skill names returned. Drift is the manifest stamp against
the live fingerprint (one stat per SKILL.md), which is the "corpus changed without a rebuild"
signal the monthly pass checks.
"""
from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import corpus_live_sha, default_homes, read_json, read_text  # noqa: E402


def log_row(index: str, query: str, skills, abstain: bool, stale: bool) -> dict:
    manifest_path = os.path.join(index, "manifest.json")
    index_sha = None
    if os.path.exists(manifest_path):
        index_sha = read_json(manifest_path).get("index_sha")
    return {"query": query, "index_sha": index_sha, "abstain": abstain, "stale": stale,
            "skills": sorted(set(skills))}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("sub", choices=("status", "log", "report"))
    ap.add_argument("--index", required=True)
    ap.add_argument("--home", action="append", default=None)
    ap.add_argument("--query")
    ap.add_argument("--skills", default="")
    ap.add_argument("--abstain", action="store_true")
    ap.add_argument("--stale", action="store_true")
    args = ap.parse_args(argv)
    try:
        homes = tuple(args.home) if args.home else default_homes()
    except SystemExit:
        homes = ()
    if args.sub == "status":
        manifest_path = os.path.join(args.index, "manifest.json")
        if not os.path.exists(manifest_path):
            print(json.dumps({"state": "NO_INDEX", "drift": True}))
            return 4
        manifest = read_json(manifest_path)
        stamp = manifest.get("corpus_live_sha256")
        live = corpus_live_sha(homes) if homes else None
        out = {"state": "OK", "index_sha": manifest.get("index_sha"), "stamp": stamp,
               "live": live, "drift": bool(stamp) and live is not None and stamp != live}
        print(json.dumps(out, sort_keys=True))
        return 5 if out["drift"] else 0
    if args.sub == "log":
        if not args.query:
            print("--query is required", file=sys.stderr)
            return 2
        row = log_row(args.index, args.query, [s for s in args.skills.split(",") if s],
                      args.abstain, args.stale)
        with open(os.path.join(args.index, "query-log.jsonl"), "a", encoding="utf-8") as fh:
            fh.write(json.dumps(row, sort_keys=True) + "\n")
        print(json.dumps(row, sort_keys=True))
        return 0
    path = os.path.join(args.index, "query-log.jsonl")
    if not os.path.exists(path):
        print(json.dumps({"rows": 0}, sort_keys=True))
        return 0
    rows = [json.loads(l) for l in read_text(path).splitlines() if l.strip()]
    counts = {s: sum(1 for r in rows if s in r["skills"]) for s in
              sorted({s for r in rows for s in r["skills"]})}
    out = {"rows": len(rows), "abstained": sum(1 for r in rows if r.get("abstain")),
           "stale": sum(1 for r in rows if r.get("stale")),
           "distinct_skills": len(counts), "top_skills": sorted(counts.items(), key=lambda kv: -kv[1])[:10]}
    print(json.dumps(out, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
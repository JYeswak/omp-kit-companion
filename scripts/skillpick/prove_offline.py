#!/usr/bin/env python3
"""G2/G3 proof harness: run the query with Python's network primitives disabled, twice, and
compare output bytes.

  prove_offline.py --index DIR --out proof.json [--query "task"]...

A query that opens any socket raises here, so a passing run proves the query path is local.
Two runs in separate processes must produce identical bytes for the same (index, query, k),
which is the determinism gate. Exit 0 only when both hold.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import socket
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
QUERY = os.path.join(HERE, "query.py")

BLOCKER = r"""
import os, socket, sys, runpy
class _Blocked(OSError):
    pass
def _deny(*a, **k):
    raise _Blocked("SKILLPICK_NETWORK_BLOCKED")
socket.socket = _deny
socket.create_connection = _deny
socket.getaddrinfo = _deny
script = sys.argv[1]
sys.path.insert(0, os.path.dirname(os.path.abspath(script)))
sys.argv = [script] + sys.argv[2:]
runpy.run_path(script, run_name="__main__")
"""


def run_offline(index: str, q: str, k: int) -> tuple[int, str, str]:
    # Through the kit's bounded run: the push gate's kitlib range refuses a raw subprocess here.
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    from kitlib_run import run as bounded_run

    r = bounded_run([sys.executable, "-c", BLOCKER, QUERY, q, "--k", str(k),
                     "--index", index, "--leg", "bm25", "--json"],
                    deadline_s=300, max_output_bytes=1 << 20)
    return (r.rc or 0, (r.stdout or b"").decode("utf-8", "replace").strip(),
            (r.stderr or b"").decode("utf-8", "replace").strip())


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--index", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--query", action="append", default=None)
    ap.add_argument("--k", type=int, default=5)
    args = ap.parse_args(argv)
    queries = args.query or ["fix a hanging pytest test", "design a postgres jsonb index"]
    results = []
    ok = True
    for q in queries:
        a_rc, a_out, a_err = run_offline(args.index, q, args.k)
        b_rc, b_out, b_err = run_offline(args.index, q, args.k)
        same = a_out == b_out and a_rc == b_rc
        blocked = "SKILLPICK_NETWORK_BLOCKED" in (a_err + b_err)
        # latency is measured per run; strip it before hashing so determinism is about content
        def stable(s: str) -> str:
            try:
                d = json.loads(s)
            except Exception:
                return s
            d.pop("latency_ms", None)
            return json.dumps(d, sort_keys=True)
        stable_a, stable_b = stable(a_out), stable(b_out)
        identical = stable_a == stable_b
        entry = {
            "query": q, "rc": a_rc, "offline_clean": not blocked,
            "results_identical": identical,
            "sha256": hashlib.sha256(stable_a.encode()).hexdigest(),
            "abstain": (json.loads(a_out).get("abstain") if a_out.startswith("{") else None),
            "stderr_head": (a_err.splitlines()[:1] or [""])[0][:140],
        }
        # A proof that never looks at the exit code is vacuous: an import failure produced two
        # identical empty outputs and reported pass. An answering query must exit 0.
        rc_ok = a_rc == b_rc and a_rc in (0, 3, 5)
        entry["rc_ok"] = rc_ok
        if a_out.startswith("{"):
            entry["abstain"] = json.loads(a_out).get("abstain")
        ok = ok and entry["offline_clean"] and identical and rc_ok
        results.append(entry)
    payload = {"index": args.index, "runs_per_query": 2, "results": results, "pass": ok}
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=2, sort_keys=True)
    print(json.dumps({"pass": ok, "queries": len(results)}, sort_keys=True))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
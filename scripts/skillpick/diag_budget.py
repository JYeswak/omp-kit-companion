"""Is the section budget or the per-skill cap the binding constraint?

Runs the shipped command on the first N relevant labels under two settings and prints the rate at
which a labelled skill appears in the returned sections. Not a gate: a diagnostic for the record.
"""
import json
import os
import subprocess
import sys

STATE = os.path.expanduser("~/.local/state/omp-kit/skillpick")
E = os.path.join(STATE, "evidence", "20261210")
INDEX = STATE
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE)))
import pysafe  # noqa: E402


def run(query, extra):
    r = pysafe.run_bounded([sys.executable, os.path.join(HERE, "query.py"), query[:400], "--k", "5",
                            "--index", INDEX, "--sections", "--json", *extra], timeout=60,
                           env=dict(os.environ, SKILLPICK_LOG="0"))
    return json.loads(r.stdout.strip().splitlines()[-1])


def main() -> int:
    pool = {}
    with open(os.path.join(E, "taskpool.jsonl"), encoding="utf-8") as fh:
        for line in fh:
            r = json.loads(line)
            pool[r["id"]] = r
    rel = []
    with open(os.path.join(E, "labels-consensus.jsonl"), encoding="utf-8") as fh:
        for line in fh:
            x = json.loads(line)
            if x["label"] == "RELEVANT" and x["id"] in pool:
                rel.append(x)
    for extra in (["--max-chars", "12000"], ["--per-skill", "5"]):
        hits = answered = 0
        for x in rel[:40]:
            d = run(pool[x["id"]]["task"], extra)
            if d["abstain"]:
                continue
            answered += 1
            want = {s.lower() for s in x["skills"]}
            if want & {y["skill"].lower() for y in d["results"]}:
                hits += 1
        print(json.dumps({"extra": extra, "answered": answered, "hits": hits,
                          "rate": round(hits / max(1, answered), 3)}, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())

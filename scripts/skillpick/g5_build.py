#!/usr/bin/env python3
"""Build the G5 A/B: ten tasks whose answer is a literal string in exactly one skill section.

Each task fixes (question, answer_key, source_skill). The harness verifies the key really
occurs in that skill's text, so the oracle is executable rather than judged. Arm A is shown the
sections the finder picks; arm B is shown the status-quo description catalog. Correctness is an
exact substring match of the key in the answer; cost is the prompt bytes each arm receives.

  g5_build.py --corpus CORPUS --index INDEX --out DIR
"""
from __future__ import annotations

import argparse
import json
import os
import pathlib
import sys
from common import read_text
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))  # scripts/
import pysafe  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
K = 5

# (id, question, answer_key, skill the key must come from)
TASKS = [
    ("t01", "Which plan file does the n8n dynamic validation gate read before a workflow deploy?",
     "DYNAMIC_VALIDATION_PLAN", "n8n-validation"),
    ("t02", "Which eidetic-engine command prints the machine-readable help JSON?",
     "ee --help-json", "eidetic-engine-cli"),
    ("t03", "Which environment variable holds an ovnfs checkout path?",
     "OVNFS_CHECKOUT", "ovnfs"),
    ("t04", "Which omp-kit subcommand closes a bead only with an exported commit hash?",
     "omp-kit verify", "omp-kit-guide"),
    ("t05", "Which omp-kit command publishes a reviewed change from a checkout?",
     "omp-kit land", "omp-kit-guide"),
    ("t06", "Which br flag syncs the tracker JSONL without importing first?",
     "--flush-only", "beads-br"),
    ("t07", "Which function name routes a cellular-automata bug straight to a fresh seed?",
     "route_direct_fresh", "cellular-automata-initializers"),
    ("t08", "Which Infisical client-id variable is used for universal auth?",
     "INFISICAL_UNIVERSAL_AUTH_CLIENT_ID", "infisical-secrets"),
    ("t09", "Which AWS access-key prefix does the pytest stdout-leak guard search for?",
     "AKIA", "pytest-stdout-fixture-leak-prevention"),
    ("t10", "Which Board command claims a task by id?",
     "vb tasks claim", "fleet-board"),
    ("t11", "Which fsw subcommand scans for reclaimable disk usage?",
     "fsw scan", "fsw"),
    ("t12", "Which sbh subcommand protects a path from the ballast cleaner?",
     "sbh protect", "sbh"),
    ("t13", "Which sbh flag states how much free space a check needs?",
     "sbh check --need", "sbh"),
    ("t14", "Which gh command creates a PR with a filled title and body?",
     "gh pr create --fill", "gh-cli"),
    ("t15", "Which git rm flags let a file keep deleted bytes out of history?",
     "delete-and-gitignore", "git-repo-janitor"),
    ("t16", "Which macro marks a Rust struct as a SQLModel table?",
     "#[derive(", "sqlmodel-rust"),
    ("t17", "Which cargo formatter check does the completion gate run on Rust?",
     "cargo fmt --check", "verification-before-completion"),
    ("t18", "Which python compile check gates a shipped Python file?",
     "python3 -m py_compile", "verification-before-completion"),
    ("t19", "Which Notion header carries the API version?",
     "Notion-Version:", "notion"),
    ("t20", "Which Notion token prefix reveals a leaked integration secret?",
     "secret_", "notion"),
]


def load_corpus(path, index):
    by_skill = {}
    for line in read_text(path).splitlines():
        r = json.loads(line)
        if r["skill"].lower() not in index:
            continue
        by_skill.setdefault(r["skill"], []).append(r)
    return by_skill


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--corpus", required=True)
    ap.add_argument("--index", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args(argv)
    out = pathlib.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    rows = [json.loads(l) for l in read_text(args.corpus).splitlines() if l.strip()]
    by_skill = {}
    for r in rows:
        by_skill.setdefault(r["skill"], []).append(r)
    missing = []
    for tid, q, key, skill in TASKS:
        text = "".join(r["text"] for r in by_skill.get(skill, []))
        if key not in text:
            missing.append({"id": tid, "skill": skill, "key": key})
    if missing:
        print(json.dumps({"missing_keys": missing}, indent=1))
        return 1

    # Arm A: sections from the corpus, chosen by the shipped finder's skills then term overlap.
    armA = []
    for tid, q, key, skill in TASKS:
        p = pysafe.run_bounded([sys.executable, os.path.join(HERE, "sections.py"), "--query", q,
                                "--skills", skill, "--k", str(K), "--corpus", args.corpus, "--json"],
                               timeout=120)
        sec = json.loads(p.stdout) if p.returncode == 0 else {"results": [], "chars_total": 0}
        armA.append({"id": tid, "question": q, "chars": sec["chars_total"],
                     "context": "\n\n".join(f"### {s['skill']} / {s['heading']}\n{s['text']}"
                                            for s in sec["results"])})
    # Arm B: the status quo, one line per skill: name + description.
    desc = {}
    for r in rows:
        if r["skill"] not in desc and r.get("description"):
            desc[r["skill"]] = r["description"]
    catalog = "\n".join(f"- {n}: {d}" for n, d in sorted(desc.items()))
    armB = [{"id": tid, "question": q, "chars": len(catalog), "context": catalog}
            for tid, q, _key, _skill in TASKS]
    key = {tid: {"answer": k, "skill": s} for tid, _q, k, s in TASKS}
    (out / "armA.json").write_text(json.dumps(armA, indent=1))
    (out / "armB.json").write_text(json.dumps(armB, indent=1))
    (out / "answer-key.json").write_text(json.dumps(key, indent=1, sort_keys=True))
    print(json.dumps({
        "tasks": len(TASKS),
        "armA_chars_median": sorted(a["chars"] for a in armA)[len(armA)//2],
        "armB_chars": len(catalog),
        "ratio": round(sorted(a["chars"] for a in armA)[len(armA)//2] / len(catalog), 4),
    }, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
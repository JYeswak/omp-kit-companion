#!/usr/bin/env python3
"""RELEASEK1: Linux K-copy wave for exact main-role qualification records.

Kept beside full-suite-remote.py so the remote runner stays within its module-size ceiling.
R binds the remote module before a wave so this shares its authenticated transport and package code.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import time

R = None


def bind(module) -> None:
    global R
    R = module


K_RUN_SCRIPT = (
    'set -eu; d="$HOME/work/kgate-$1"; rm -rf "$d"; mkdir -p "$d/a" "$d/judge" "$d/git"; '
    'tar -xf - -C "$d"; '
    'tar -xzf "$d/git.tar.gz" -C "$d/git" --strip-components=1 .git; '
    '[ "$(git -C "$d/git" cat-file -t "$2")" = commit ] || exit 23; '
    '[ "$(git -C "$d/git" rev-parse "$2^{tree}")" = "$3" ] || exit 23; '
    'git -C "$d/git" archive --format=tar "$2" | tar -x -C "$d/a"; '
    'tar -xzf "$d/judge.tar.gz" -C "$d/judge"; '
    'cd "$d/a"; set -- $(cat "$d/files.list"); '
    '. "$d/judge/scripts/fixed-env.sh"; '
    'python3 "$d/judge/scripts/suite-metrics.py" load --cwd "$d/a" --tree "$3" --records "$d/records" '
    '--policy-root "$d/judge" --changed-files "$d/files.list" --workers "$4" "$@"; '
    'python3 - "$d/records" "$d/judge" <<\'PY\'\n'
    'import importlib.util, json, sys\n'
    'from pathlib import Path\n'
    'records, judge = Path(sys.argv[1]), Path(sys.argv[2])\n'
    'rows = []\n'
    'for directory in sorted(records.iterdir(), key=lambda p: int(p.name) if p.name.isdigit() else 0):\n'
    '    for path in sorted(directory.glob("*.json")):\n'
    '        rows.append(json.loads(path.read_text()))\n'
    'sys.path.insert(0, str(judge / "scripts"))\n'
    'spec = importlib.util.spec_from_file_location("metrics", judge / "scripts" / "suite-metrics.py")\n'
    'metrics = importlib.util.module_from_spec(spec)\n'
    'spec.loader.exec_module(metrics)\n'
    'from pinned_python import default_producer\n'
    'prefix, environment = metrics.runtime_parts()\n'
    'runtime = prefix + "/env-" + metrics.environment_digest(environment)\n'
    'print("KPROOF_JSON " + json.dumps({"rows": rows, "runtime": runtime, "environment": environment,\n'
    '    "producer": default_producer(metrics.JUDGE_SHA256, metrics.suite_environment())}, sort_keys=True))\n'
    'PY'
)


def add_cli(actions) -> None:
    cmd = actions.add_parser("k-run")
    for name in ("--repo", "--commit", "--tree", "--role", "--checks", "--files", "--out"):
        cmd.add_argument(name, required=True)
    cmd.add_argument("--k", type=int, required=True)
    cmd.add_argument("--deadline-s", type=float, default=600.0)


def krun(args: argparse.Namespace, module=None) -> int:
    """Run K simultaneous copies of each selected Linux file on ONE admitted worker, using the same
    authenticated transport and judge closure as the suite shard runner. No local Linux substitute."""
    if module is not None:
        bind(module)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    files = R.read_text(Path(args.files)).split()
    if not files or len(set(files)) != len(files):
        raise ValueError("k-run needs a distinct selected file list")
    if not 2 <= args.k <= 6:
        raise ValueError("declared K must be 2..6")
    metrics = R.load_module("omp_kit_suite_metrics", "suite-metrics.py")
    targets, source = R.suite_targets()
    if not targets:
        raise ValueError(f"no Contabo worker for Linux K proof ({source})")
    pins_json = json.dumps(R.ci_pins(R.SCRIPTS.parent), separators=(",", ":"))
    policy = R.read_text(R.SCRIPTS / "fixed-env.sh")
    with ThreadPoolExecutor(max_workers=len(targets)) as pool:
        probes = list(pool.map(lambda target: R.probe(target, policy, pins_json), targets))
    admitted = [(target, width) for target, width, _reason, _fallback in probes if width]
    if not admitted:
        raise ValueError("no admitted Contabo worker for Linux K proof")
    target = admitted[0][0]
    deadline_at = time.monotonic() + max(30.0, args.deadline_s)
    scratch = out / "pkg"
    if scratch.exists():
        raise ValueError("k-run output directory already carries a package")
    scratch.mkdir(parents=True)
    archive_sha, _archive_len, gitdir, judge_bytes = R.package(args.repo, args.commit, scratch,
                                                               metrics.JUDGING_FILES, deadline_at)
    members = R.upload_members(archive_sha, gitdir, judge_bytes, files)
    payload = R.upload_bytes(members)
    run_id = f"k-{os.getpid()}-{int(time.time())}"
    remaining = max(10, int(deadline_at - time.monotonic()))
    result = R.remote(target, K_RUN_SCRIPT, run_id, args.commit, args.tree, str(args.k),
                      deadline_s=remaining, stdin=payload, max_output_bytes=64 << 20)
    if result.rc != 0 or result.timed_out or result.truncated:
        detail = result.stderr.decode("utf-8", "replace").strip()[-500:]
        raise ValueError(f"Linux K wave failed on {target} rc={result.rc}: {detail}")
    marker = "KPROOF_JSON "
    payloads = [line[len(marker):] for line in result.stdout.decode("utf-8", "replace").splitlines()
                if line.startswith(marker)]
    if len(payloads) != 1:
        raise ValueError("Linux K wave returned no single authenticated row set")
    received = json.loads(payloads[0])
    raw_rows = received.get("rows")
    if not isinstance(raw_rows, list):
        raise ValueError("Linux K wave rows are malformed")
    counts: dict[str, int] = {}
    normalized = []
    for row in sorted(raw_rows, key=lambda item: (item.get("path", ""), item.get("started_ms", 0))):
        path = row.get("path")
        if path not in files or row.get("closure", {}).get("tree") != args.tree:
            raise ValueError("Linux K wave row is not bound to this candidate file set")
        if row.get("workers") != args.k:
            raise ValueError("Linux K wave row ran another width")
        counts[path] = counts.get(path, 0) + 1
        normalized.append({
            "path": path, "platform": "linux", "copy": counts[path], "k": args.k,
            "commit": args.commit, "tree": args.tree, "origin": "remote", "worker": target,
            "runtime": received.get("runtime"), "environment": received.get("environment"),
            "judge": received.get("producer"), "rc": row.get("rc"), "complete": row.get("complete"),
            "output_sha256": row.get("output_sha256"),
        })
    for path in files:
        if counts.get(path) != args.k:
            raise ValueError(f"Linux K wave produced {counts.get(path, 0)} of {args.k} copies for {path}")
    (out / "k-linux-rows.json").write_text(json.dumps(normalized, indent=2, sort_keys=True) + "\n")
    R.say(f"K PROOF: {len(files)} Linux files x K={args.k} on {target}")
    return 0

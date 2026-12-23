#!/usr/bin/env python3
"""Repo-local OMP_KIT_GIT_CONVERGE entry: run the kit's own converge command.

release-local.sh calls `python3 "$converge" --repo ROOT --apply` or `--repo ROOT --push --expect-head SHA`.
The converge engine lives in src/converge.ts (`omp-kit converge`); this wrapper resolves the checkout
holding it and runs that command with the same intent. --expect-head refuses before converging when
local main is not the reviewed head.
"""
from __future__ import annotations

import argparse
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import kitlib_run  # noqa: E402  (bounded child runs; sibling in every release)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--push", action="store_true")
    parser.add_argument("--no-fetch", action="store_true")
    parser.add_argument("--expect-head")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--ours", action="append", default=[])
    parser.add_argument("--theirs", action="append", default=[])
    known, rest = parser.parse_known_args(argv)
    if rest:
        print("git_converge.py: unknown arguments: " + " ".join(rest), file=sys.stderr)
        return 2
    if known.expect_head is not None:
        read = kitlib_run.run(["git", "-C", known.repo, "rev-parse", "refs/heads/main"], deadline_s=30, max_output_bytes=4096)
        observed = read.stdout.decode("utf-8", "replace").strip()
        if read.rc != 0 or observed != known.expect_head:
            print(f"git_converge.py: PUBLISH_HEAD_MOVED: local main is {observed or 'unreadable'}, expected {known.expect_head}", file=sys.stderr)
            return 1
    root = Path(__file__).resolve().parent.parent
    command = [shutil.which("bun") or "bun", "run", "--no-env-file", "--config=/dev/null", str(root / "src" / "cli.ts"), "converge", "--repo", known.repo]
    if known.apply or known.push:
        command.append("--apply")
    if known.push:
        command.append("--push")
    if known.no_fetch:
        command.append("--no-fetch")
    for path in known.ours:
        command += ["--ours", path]
    for path in known.theirs:
        command += ["--theirs", path]
    if known.apply or known.push:
        command.append("--yes")
    if known.json:
        command.append("--json")
    completed = kitlib_run.run(command, deadline_s=1700, max_output_bytes=4 * 1024 * 1024, cwd=str(root))
    sys.stdout.buffer.write(completed.stdout)
    sys.stdout.buffer.flush()
    sys.stderr.buffer.write(completed.stderr)
    sys.stderr.buffer.flush()
    return completed.rc if completed.rc is not None else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

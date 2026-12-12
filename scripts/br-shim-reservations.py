#!/usr/bin/env python3
"""Board custody for the tracker paths a br write touches (SHIMREL1, ompkit-ch2dv.1).

The br shim calls this before any tracker write. It asks the kit's own
`reservations --path` verb (the Board is the only reservation backend; Agent Mail is
retired, J-2026-11-24-09) and prints one tab-separated row per hold another seat has:

    <path>	<holder>	<reservation-id>	<expires-iso>

No rows means no other seat holds either path. A read that cannot be judged prints a
reason on stderr and exits 2, so the shim never treats unknown custody as clear.

The read is bounded at DEADLINE_S: the Board is not a per-write dependency that may hold a
tracker write for the 15.7-33 s measured reserve reads. There is deliberately no cache: an
earlier clean answer cannot authorize a write while the Board is down or after a new
foreign hold appears, so every write asks again and fails closed when it cannot.

Usage: br-shim-reservations.py PROJECT PATH...
"""
from __future__ import annotations

import json
import os
import shutil
import sys

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import kitlib_run  # noqa: E402  (bounded child runs; sibling in every release)

# A tracker write waits at most this long for custody. Measured Board reads took 15.7-33 s
# and task creates 3.4-7.0 s, so 4 s keeps one stalled read well under the smallest observed
# successful round trip while still leaving a healthy read room to answer.
DEADLINE_S = 4
MAX_OUTPUT = 2 * 1024 * 1024


def refuse(detail: str) -> "NoReturn":
    print(detail, file=sys.stderr)
    sys.exit(2)


def kit_command() -> list[str]:
    """This shim's own release first (its launcher, else its source entrypoint on the Bun
    already running this kit), then omp-kit on PATH.

    The shim's bytes and the verb that judges custody should come from one release: a pane
    PATH may lead to a different installed version than the release the link names. A test or
    archive fixture release has no launcher, and its PATH omp-kit may be a stub."""
    scripts = os.path.dirname(os.path.realpath(__file__))
    release = os.path.dirname(scripts)
    launcher = os.path.join(release, "bin", "omp-kit")
    if os.access(launcher, os.X_OK):
        return [launcher]
    on_path = shutil.which("omp-kit")
    if on_path:
        return [on_path]
    source = os.path.join(release, "src", "cli.ts")
    bun = shutil.which("bun")
    if os.path.isfile(source) and bun:
        return [bun, "--no-env-file", "--config=/dev/null", source]
    return []


def parse_verdicts(stdout: bytes, project: str, stderr: str) -> dict[str, list[dict]]:
    """One conflict list per asked path; malformed or missing answers refuse."""
    try:
        envelope = json.loads(stdout.decode("utf-8", "replace"))
    except ValueError:
        refuse(f"the Board read for {project} returned no JSON: {stderr or 'empty output'}")
    data = envelope.get("data") if isinstance(envelope, dict) else None
    verdicts = data.get("verdicts") if isinstance(data, dict) else None
    if not isinstance(verdicts, list):
        refuse(f"the Board read for {project} returned no path verdicts: {stderr or 'missing data.verdicts'}")
    by_path: dict[str, list[dict]] = {}
    for row in verdicts:
        if not isinstance(row, dict) or not isinstance(row.get("path"), str):
            refuse(f"the Board read for {project} returned a malformed verdict")
        conflicts = row.get("conflicts")
        if not isinstance(conflicts, list):
            refuse(f"the Board read for {project} returned malformed conflicts for {row['path']}")
        holds = []
        for hold in conflicts:
            if not isinstance(hold, dict) or not all(isinstance(hold.get(key), str) for key in ("holder", "id", "until")):
                refuse(f"the Board read for {project} returned a malformed hold for {row['path']}")
            holds.append(hold)
        by_path[row["path"]] = holds
    return by_path


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        refuse("usage: br-shim-reservations.py PROJECT PATH...")
    project, paths = argv[0], argv[1:]
    # kitlib_run needs a real cwd; refusing here keeps a missing directory a named refusal
    # rather than an uncaught OSError from the spawn primitive.
    if not os.path.isdir(project):
        refuse(f"the tracker project directory {project} does not exist, so the Board cannot be asked")
    kit = kit_command()
    if not kit:
        refuse("no omp-kit launcher beyond the shim; install a release or put omp-kit on PATH")
    command = kit + ["reservations", "--project", project]
    for path in paths:
        command += ["--path", path]
    command.append("--json")
    try:
        result = kitlib_run.run(
            command,
            deadline_s=DEADLINE_S,
            cwd=project,
            env=dict(os.environ),
            max_output_bytes=MAX_OUTPUT,
        )
    except OSError as error:
        refuse(f"the Board read for {project} could not start: {error}")
    stderr = result.stderr.decode("utf-8", "replace").strip()
    if result.timed_out:
        refuse(f"the Board read for {project} did not answer within {DEADLINE_S} s: {stderr or 'no detail'}")
    if result.truncated or result.rc is None:
        refuse(f"the Board read for {project} did not complete within its bounds: {stderr or 'no detail'}")
    if result.rc != 0:
        refuse(f"the Board read for {project} failed (rc={result.rc}): {stderr or 'no detail'}")
    payload = parse_verdicts(result.stdout, project, stderr)
    missing = [path for path in paths if path not in payload]
    if missing:
        refuse(f"the Board read for {project} omitted {', '.join(missing)}")
    rows: list[list[str]] = []
    for path in paths:
        for hold in payload[path]:
            rows.append([path, hold["holder"], hold["id"], hold["until"]])
    if rows:
        sys.stdout.write("\n".join("\t".join(row) for row in rows) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

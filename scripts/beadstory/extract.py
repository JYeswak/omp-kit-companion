#!/usr/bin/env python3
"""beadstory extract: every bead and every commit in one joined story file, with no model in the loop.

The bead store (`.beads/issues.jsonl`) and the git log are the only inputs. Each bead becomes one
artifact; each commit becomes one artifact, linked to a bead by an explicit `Bead: <id>` trailer (or a
bead id appearing in the commit subject/body when no trailer exists, marked as a weaker link). Beads
and commits are joined in one index so the arc can be read as a single ordered stream.

Output (`--out`): JSONL, one artifact per line, stable field order, sorted by (at, kind, id) so two
runs on the same inputs produce identical bytes.

Determinism: no wall clock, no file mtimes, no dict iteration order in output. `at` is the bead's or
commit's own recorded timestamp.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

import bounded

SCHEMA = "beadstory.artifact.v1"
TRAILER = re.compile(r"^Bead:\s*(.+)$", re.MULTILINE)
BEAD_TOKEN = re.compile(r"\b([a-z][a-z0-9]*(?:-[a-z0-9.]+)+)\b")
SPLIT_TRAILER = re.compile(r"[,;\s]+")


def family_of(bead_id: str, known: set[str]) -> str | None:
    """The bead's parent, from its id prefix, because the tracker does not write `parent_id`.

    Measured on this repository: `parent_id` and `parent` are absent for every bead, so the field was null
    for all 1,514 commit-carrying beads and a consumer could not tell "no parent" from "not implemented".
    Ids carry the hierarchy - `ompkit-1ra0d.252.2` belongs to `ompkit-1ra0d` - so the longest known prefix
    is the parent. One definition, used by the story and by the one-bead extraction.
    """
    parts = bead_id.split(".")
    for cut in range(len(parts) - 1, 0, -1):
        candidate = ".".join(parts[:cut])
        if candidate in known:
            return candidate
    return None


def _git(repo: Path, *args: str) -> str:
    try:
        return bounded.checked(["git", "-C", str(repo), *args], timeout=300)
    except bounded.ChildFailed as error:
        raise SystemExit(f"beadstory: git {' '.join(args)} failed: {error}") from error


def _bead_ids_from_message(body: str) -> tuple[list[str], str]:
    """Explicit trailers first; a bare id token for the commit; empty means no link."""
    trailers = [part.strip() for line in TRAILER.findall(body) for part in SPLIT_TRAILER.split(line)]
    explicit = sorted({token for token in trailers if token})
    return explicit, ("trailer" if explicit else "none")


def _beads(path: Path) -> list[dict]:
    rows = []
    with path.open(encoding="utf-8") as handle:
        for number, line in enumerate(handle, 1):
            line = line.strip()
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError as error:
                raise SystemExit(f"beadstory: {path}:{number} is not JSON: {error}") from error
    return rows


def _commit_files(repo: Path, since: str | None) -> dict[str, list[str]]:
    """sha -> sorted files it touched, from one `--name-only` pass (no per-commit git call).

    Root commits are asked for explicitly: plain `git log` omits root(s) without `--root`, and every
    file such a commit added would otherwise look like it had no author.
    """
    args = ["log", "--root", "--name-only", "--format=%x00%H", "--no-color"]
    if since:
        args.append(f"--since={since}")
    files: dict[str, list[str]] = {}
    # Each record starts with the NUL from %x00%H, so the output begins with NUL. Split on it rather
    # than on lines: a line split would treat the very first sha as a file name.
    for record in _git(repo, *args).split("\x00"):
        if not record.strip():
            continue
        head, _, rest = record.partition("\n")
        sha = head.strip()
        if not sha:
            continue
        files[sha] = [line.strip() for line in rest.splitlines() if line.strip()]
    return {sha: sorted(set(paths)) for sha, paths in files.items()}


def _commits(repo: Path, since: str | None) -> list[dict]:
    args = ["log", "--format=%H%x00%aI%x00%s%x00%B%x1e", "--no-color"]
    if since:
        args.append(f"--since={since}")
    raw = _git(repo, *args)
    commits = []
    for record in raw.split("\x1e"):
        record = record.strip("\n")
        if not record:
            continue
        fields = record.split("\x00", 3)
        if len(fields) != 4:
            continue
        sha, when, subject, body = fields
        # %x1e ends the record, so the body carries a trailing "\n\n" that would hide the last trailer line.
        message = body.strip()
        commits.append({"sha": sha.strip(), "at": when.strip(), "subject": subject.strip(),
                        "body": message, "message": message})
    return commits


def build(repo: Path, beads_path: Path, since: str | None) -> list[dict]:
    beads = _beads(beads_path)
    commits = _commits(repo, since)
    files_by_sha = _commit_files(repo, since)
    known = {bead["id"] for bead in beads}

    by_bead: dict[str, list[dict]] = {bead_id: [] for bead_id in known}
    for commit in commits:
        explicit, strength = _bead_ids_from_message(commit["body"])
        links = [bead_id for bead_id in explicit if bead_id in known]
        implicit = [token for token in BEAD_TOKEN.findall(commit["subject"]) if token in known]
        if not links and implicit:
            links, strength = sorted(set(implicit)), "token"
        commit["_links"] = links
        commit["_link_strength"] = strength if links else "none"
        for bead_id in links:
            by_bead[bead_id].append(commit)

    artifacts: list[dict] = []
    for bead in beads:
        linked = sorted(by_bead[bead["id"]], key=lambda commit: (commit["at"], commit["sha"]))
        artifacts.append({
            "schema": SCHEMA,
            "kind": "bead",
            "id": bead["id"],
            "at": bead.get("created_at") or bead.get("updated_at") or "",
            "title": (bead.get("title") or "").strip(),
            "text": "\n".join(part for part in (
                (bead.get("title") or "").strip(),
                (bead.get("description") or "").strip(),
                (bead.get("acceptance_criteria") or "").strip(),
            ) if part),
            # What was known when the bead was filed, kept separately so a query can avoid the fixing
            # commit's subject and files: those are where the precursor oracle comes from.
            "description": (bead.get("description") or "").strip(),
            "status": bead.get("status") or "",
            "labels": sorted(bead.get("labels") or []),
            "parent": bead.get("parent_id") or bead.get("parent") or family_of(bead["id"], known),
            # DEPARC1: the tracker's own typed edges. `discovered-from` says, in the seat's words, "this was
            # found while working on that one" - a written arc edge, not an inference over prose. Measured on
            # this repository's 292 scored defects: of the six whose gold carrier is reachable this way, three
            # sit at rank 2 and two are not retrieved at all. `blocks` scored 0.000 and `parent-child` 0.056 as
            # predictors, so only the arc edge is carried.
            "deps": sorted({edge.get("depends_on_id") for edge in (bead.get("dependencies") or [])
                            if edge.get("type") == "discovered-from" and edge.get("depends_on_id")}),
            "commits": [{"kind": "commit", "sha": commit["sha"], "at": commit["at"],
                         "subject": commit["subject"], "strength": commit["_link_strength"],
                         "files": files_by_sha.get(commit["sha"], [])}
                        for commit in linked],
        })

    linked_shas: set[str] = set()
    for bead in artifacts:
        linked_shas.update(entry["sha"] for entry in bead["commits"])
    for commit in commits:
        if commit["sha"] in linked_shas:
            continue
        artifacts.append({
            "schema": SCHEMA,
            "kind": "commit",
            "id": commit["sha"],
            "at": commit["at"],
            "title": commit["subject"],
            "text": "\n".join(part for part in (commit["subject"], commit["body"]) if part),
            "status": "unlinked",
            "labels": [],
            "parent": None,
            "commits": [{"kind": "commit", "sha": commit["sha"], "at": commit["at"],
                         "subject": commit["subject"], "strength": "none",
                         "files": files_by_sha.get(commit["sha"], [])}],
        })

    artifacts.sort(key=lambda item: (item["at"], item["kind"], item["id"]))
    return artifacts


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Join every bead and commit into one ordered story file.")
    parser.add_argument("--repo", type=Path, default=Path.cwd())
    parser.add_argument("--beads", type=Path, default=None, help="default: <repo>/.beads/issues.jsonl")
    parser.add_argument("--out", type=Path, default=Path("story.jsonl"))
    parser.add_argument("--since", default=None, help="git --since for the commit side (e.g. 2026-11-01)")
    parser.add_argument("--json", action="store_true", help="print the summary as JSON")
    options = parser.parse_args(argv)

    repo = options.repo.resolve()
    beads_path = options.beads or (repo / ".beads" / "issues.jsonl")
    if not beads_path.exists():
        print(f"beadstory: {beads_path} not found", file=sys.stderr)
        return 2

    artifacts = build(repo, beads_path, options.since)
    options.out.parent.mkdir(parents=True, exist_ok=True)
    with options.out.open("w", encoding="utf-8", newline="\n") as handle:
        for artifact in artifacts:
            handle.write(json.dumps(artifact, ensure_ascii=False, sort_keys=True))
            handle.write("\n")

    link_strength: dict[str, int] = {}
    for artifact in artifacts:
        for entry in artifact["commits"]:
            link_strength[entry["strength"]] = link_strength.get(entry["strength"], 0) + 1
    summary = {
        "schema": "beadstory.extract.v1",
        "artifacts": len(artifacts),
        "beads": sum(1 for artifact in artifacts if artifact["kind"] == "bead"),
        "commits": sum(1 for artifact in artifacts if artifact["kind"] == "commit"),
        "linked_commits": sum(len(artifact["commits"]) for artifact in artifacts),
        "link_strength": dict(sorted(link_strength.items())),
        "out": str(options.out),
    }
    print(json.dumps(summary, sort_keys=True) if options.json else
          f"beadstory extract: {summary['beads']} beads, {summary['linked_commits']} linked commits, "
          f"{summary['commits']} unlinked commits -> {summary['out']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
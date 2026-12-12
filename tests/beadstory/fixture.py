"""A small real git repo and bead file whose answer is known, for the three beadstory slices.

Commits and the beads their `Bead:` trailers name:
  c1  adds src/a.ts        (bead-c1)  -- the earlier work a later fix repairs
  c2  adds src/b.ts        (bead-c2)
  c3  fix(a): touches a.ts (bead-c3)  -- the bead carries only a corrective commit, so it is rework
  c4  plain                (subject "repair(a)", bead-intro)  -- first commit plus a corrective one

Ground truth: the precursor of bead-c3 is c1, the earlier commit by a different bead that created
src/a.ts. Nothing in beads issue text is used by the rankers, so the answer is not leakage.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts" / "beadstory"))
import bounded  # noqa: E402

GIT_ENV = {"GIT_AUTHOR_NAME": "Fixture", "GIT_AUTHOR_EMAIL": "f@x", "GIT_COMMITTER_NAME": "Fixture",
           "GIT_COMMITTER_EMAIL": "f@x", "PATH": os.environ.get("PATH", "")}

SEQUENCE = [
    ("2026-01-01T00:00:00Z", "src/a.ts", "feat(a): introduce the first path", "bead-c1"),
    ("2026-01-02T00:00:00Z", "src/b.ts", "feat(b): introduce the second path", "bead-c2"),
    ("2026-01-03T00:00:00Z", "src/a.ts", "fix(a): repair the first path", "bead-c3"),
    ("2026-01-04T00:00:00Z", "src/c.ts", "repair(c): adjust the third path", "bead-intro"),
    # DEPARC1, the discriminating pair. bead-d2 repairs src/d.ts, which c5 introduced, and it names no path
    # and shares no term with c5's subject ("alpha bravo charlie" against "repair the delta path"). So neither
    # the path leg nor the text leg can reach the answer: only the `discovered-from` edge can. Without the leg
    # this defect is not retrieved at all, which is what makes the plant prove the FUSION, not just the edge.
    ("2026-01-05T00:00:00Z", "src/d.ts", "feat(d): alpha bravo charlie", "bead-d1"),
    ("2026-01-06T00:00:00Z", "src/d.ts", "fix(d): repair the delta path", "bead-d2"),
]

BEADS = [
    {"id": "bead-c1", "title": "first path", "description": "introduce src/a.ts", "status": "closed",
     "priority": 2, "labels": ["a"], "created_at": "2026-01-01T00:00:00Z",
     "updated_at": "2026-01-01T00:00:00Z", "issue_type": "feature"},
    {"id": "bead-c2", "title": "second path", "description": "introduce src/b.ts", "status": "closed",
     "priority": 2, "labels": ["b"], "created_at": "2026-01-02T00:00:00Z",
     "updated_at": "2026-01-02T00:00:00Z", "issue_type": "feature"},
    # DEPARC1: bead-c3 records, in the tracker's own words, that it was found while working on bead-c1 - the
    # bead whose commit c1 introduced src/a.ts. That is the ground truth for this fixture, written down as a
    # typed edge rather than left to be inferred. bead-intro carries a `blocks` edge to the same bead as a
    # control: only the arc edge is read, so that edge must change nothing.
    {"id":"bead-c3","title":"repair the first path","description":"fix(a) touches src/a.ts","status":"open","priority":1,"labels":["a"],"created_at":"2026-01-03T00:00:00Z","updated_at":"2026-01-03T00:00:00Z","issue_type":"bug",
     "dependencies":[{"issue_id":"bead-c3","depends_on_id":"bead-c1","type":"discovered-from","created_at":"2026-01-03T00:00:00Z"}]},
    {"id": "bead-intro", "title": "third path with a follow-up", "description": "Supersedes: bead-c2",
     "status": "open", "priority": 3, "labels": ["c"], "created_at": "2026-01-04T00:00:00Z",
     "updated_at": "2026-01-04T00:00:00Z", "issue_type": "task",
     "dependencies": [{"issue_id": "bead-intro", "depends_on_id": "bead-c1", "type": "blocks",
                       "created_at": "2026-01-04T00:00:00Z"}]},
    {"id": "bead-d1", "title": "the fourth path", "description": "introduce src/d.ts", "status": "closed",
     "priority": 2, "labels": ["d"], "created_at": "2026-01-05T00:00:00Z",
     "updated_at": "2026-01-05T00:00:00Z", "issue_type": "feature"},
    {"id": "bead-d2", "title": "repair the delta path", "description": "found while working on the fourth",
     "status": "open", "priority": 1, "labels": ["d"], "created_at": "2026-01-06T00:00:00Z",
     "updated_at": "2026-01-06T00:00:00Z", "issue_type": "bug",
     "dependencies": [{"issue_id": "bead-d2", "depends_on_id": "bead-d1", "type": "discovered-from",
                       "created_at": "2026-01-06T00:00:00Z"}]},
]


def git(repo: Path, *args: str, env: dict[str, str] | None = None) -> str:
    merged = dict(GIT_ENV)
    if env:
        merged.update(env)
    return bounded.checked(["git", "-C", str(repo), *args], timeout=120, env=merged).strip()


def build(root: Path) -> dict[str, str]:
    """Create the repo and bead file under `root`; return commit names -> sha."""
    root.mkdir(parents=True, exist_ok=True)
    git(root, "init", "-q", "-b", "main")
    stamps: dict[str, str] = {}
    for index, (stamp, path, subject, bead) in enumerate(SEQUENCE, 1):
        target = root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(f"// revision {index}\n")
        git(root, "add", path)
        git(root, "commit", "-q", "-m", f"{subject}\n\nBead: {bead}",
            env={"GIT_AUTHOR_DATE": stamp, "GIT_COMMITTER_DATE": stamp})
        stamps[f"c{index}"] = git(root, "rev-parse", "HEAD")
    (root / ".beads").mkdir(exist_ok=True)
    with (root / ".beads" / "issues.jsonl").open("w", encoding="utf-8") as handle:
        for bead in BEADS:
            handle.write(json.dumps(bead) + "\n")
    return stamps


if __name__ == "__main__":
    print(json.dumps(build(Path(sys.argv[1])), indent=2, sort_keys=True))

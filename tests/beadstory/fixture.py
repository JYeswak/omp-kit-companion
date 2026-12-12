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
    # DEPARC1 family coverage. Ids carry a dot, so `bead-fam.1` belongs to the family `bead-fam`: the parent
    # and two children exist as beads, and exactly one child ships a single corrective commit, so it is rework.
    # Without a real family the family assertions could pass against an implementation that always returns zero.
    ("2026-01-07T00:00:00Z", "src/fam.ts", "feat(fam): introduce the family file", "bead-fam"),
    ("2026-01-08T00:00:00Z", "src/fam.ts", "fix(fam): repair the family file", "bead-fam.1"),
    ("2026-01-09T00:00:00Z", "src/fam2.ts", "feat(fam): add the second family file", "bead-fam.2"),
    # One commit introduces TWO paths. bead-two.1 names both, so its prior art must be a single row carrying
    # both paths - the attribution the first version lost by deduplicating on the artifact.
    ("2026-01-10T00:00:00Z", ("src/two-a.ts", "src/two-b.ts"), "feat(two): introduce two paths at once", "bead-two"),
    ("2026-01-11T00:00:00Z", "src/two-a.ts", "fix(two): repair the first of the two", "bead-two.1"),
    # One bead whose work was thrown away. `revert` must reach the card as a warning class: a reverted bead is
    # the loudest "this went wrong" the arc records, and before this it was visible only in signals.jsonl, so
    # the card said "no warning" and a consumer had to read a separate file to learn the work was undone.
    # `Revert` is matched by REVERT_SUBJECT at signals.py, and the bead stays out of the rework family counts
    # because its subject is neither FIRST nor REWORK_SUBJECT.
    ("2026-01-12T00:00:00Z", "src/rv.ts", "Revert \"feat(rv): a change that was withdrawn\"", "bead-rv"),
    # hidden_failure needs BOTH a masking keyword in the bead's text and a corrective commit touching its files.
    # `bead-hf` has the fix; `bead-nf` only mentions the word. Before this pair existed the signal fired on the
    # bare keyword, which put 90 of 117 signals on beads with no commits at all.
    ("2026-01-13T00:00:00Z", "src/hf.ts", "feat(hf): a change whose failure was masked", "bead-hf"),
    ("2026-01-14T00:00:00Z", "src/hf.ts", "fix(hf): repair the masked failure", "bead-hf"),
    ("2026-01-15T00:00:00Z", "src/nf.ts", "feat(nf): text mentions hidden but nothing was fixed", "bead-nf"),
    # A corrective commit that touches a DIFFERENT file must not count. Without this the overlap test was
    # vacuously true and `bead-dj` fired; that is the exact defect the same-files rule exists to prevent.
    ("2026-01-16T00:00:00Z", "src/dj-a.ts", "feat(dj): a change whose failure was masked", "bead-dj"),
    ("2026-01-17T00:00:00Z", "src/dj-b.ts", "fix(dj): repair something unrelated", "bead-dj"),
    # A LATER non-corrective touch on the fix-only path must not retroactively satisfy the overlap. Unioning
    # every non-corrective commit made this fire; only commits that precede the fix may count.
    ("2026-01-18T00:00:00Z", "src/later-a.ts", "feat(lt): a change whose failure was masked", "bead-later"),
    ("2026-01-19T00:00:00Z", "src/later-b.ts", "fix(lt): repair something unrelated", "bead-later"),
    ("2026-01-20T00:00:00Z", "src/later-b.ts", "chore(lt): touch the fix-only path afterwards", "bead-later"),
    # Six commits over five paths, so the display cut (four commits, three paths) is actually exercised. Without
    # a bead this wide the `(+N more)` marker had no assertion and removing it changed nothing in the suite.
    ("2026-03-01T00:00:00Z", "src/w1.ts", "feat(w): the first of six", "bead-wide"),
    ("2026-03-02T00:00:00Z", "src/w2.ts", "feat(w): the second of six", "bead-wide"),
    ("2026-03-03T00:00:00Z", "src/w3.ts", "feat(w): the third of six", "bead-wide"),
    ("2026-03-04T00:00:00Z", "src/w4.ts", "feat(w): the fourth of six", "bead-wide"),
    ("2026-03-05T00:00:00Z", "src/w5.ts", "feat(w): the fifth of six", "bead-wide"),
    ("2026-03-06T00:00:00Z", "src/w5.ts", "chore(w): the sixth of six", "bead-wide"),
    # Four distinct beads touch one path inside the 7-day window, so `hot_file` fires (minimum 4). The subjects
    # are `chore`, which is not a corrective type, so these add no rework and the family/rework counts hold.
    ("2026-01-08T00:00:00Z", "src/hot.ts", "chore(hot): touch the churning file", "bead-h1"),
    ("2026-01-09T00:00:00Z", "src/hot.ts", "chore(hot): touch the churning file again", "bead-h2"),
    ("2026-01-10T00:00:00Z", "src/hot.ts", "chore(hot): touch the churning file once more", "bead-h3"),
    ("2026-01-11T00:00:00Z", "src/hot.ts", "chore(hot): touch the churning file a fourth time", "bead-h4"),
    # Eight distinct earlier artifacts, one path each, so a probe bead naming all eight has more prior art
    # than the display limit. The OLDEST of them carries a warning class, which lands outside the displayed
    # window: a count or a warning computed after the limit would lose it.
    ("2026-02-01T00:00:00Z", "src/m1.ts", "fix(m1): the oldest, and the one that came back", "bead-m1"),
    ("2026-02-02T00:00:00Z", "src/m2.ts", "feat(m2): second oldest", "bead-m2"),
    ("2026-02-03T00:00:00Z", "src/m3.ts", "feat(m3): third oldest", "bead-m3"),
    ("2026-02-04T00:00:00Z", "src/m4.ts", "feat(m4): fourth oldest", "bead-m4"),
    ("2026-02-05T00:00:00Z", "src/m5.ts", "feat(m5): fifth oldest", "bead-m5"),
    ("2026-02-06T00:00:00Z", "src/m6.ts", "feat(m6): sixth oldest", "bead-m6"),
    ("2026-02-07T00:00:00Z", "src/m7.ts", "feat(m7): seventh oldest", "bead-m7"),
    ("2026-02-08T00:00:00Z", "src/m8.ts", "feat(m8): newest of the eight", "bead-m8"),
    ("2026-02-09T00:00:00Z", "src/m1.ts", "chore(many): touch the first of the many paths", "bead-many.1"),
]

BEADS = [
    {"id": "bead-nopath", "title": "names no file at all", "description": "a bead whose text mentions nothing a repository could resolve", "status": "open", "priority": 3, "labels": ["nopath"], "created_at": "2026-01-20T00:00:00Z", "updated_at": "2026-01-20T00:00:00Z", "issue_type": "feature"},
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
    {"id": "bead-fam", "title": "the family epic", "description": "introduce the family file",
     "status": "open", "priority": 2, "labels": ["fam"], "created_at": "2026-01-07T00:00:00Z",
     "updated_at": "2026-01-07T00:00:00Z", "issue_type": "feature"},
    {"id": "bead-fam.1", "title": "repair the family file", "description": "fix(fam) touches src/fam.ts",
     "status": "closed", "priority": 1, "labels": ["fam"], "created_at": "2026-01-08T00:00:00Z",
     "updated_at": "2026-01-08T00:00:00Z", "issue_type": "bug"},
    {"id": "bead-fam.2", "title": "add a second family file", "description": "a clean sibling",
     "status": "open", "priority": 2, "labels": ["fam"], "created_at": "2026-01-09T00:00:00Z",
     "updated_at": "2026-01-09T00:00:00Z", "issue_type": "feature"},
    {"id": "bead-two", "title": "two paths in one commit", "description": "introduce both paths together",
     "status": "closed", "priority": 2, "labels": ["two"], "created_at": "2026-01-10T00:00:00Z",
     "updated_at": "2026-01-10T00:00:00Z", "issue_type": "feature"},
    {"id": "bead-two.1", "title": "repair the first of the two",
     "description": "fix(two) touches src/two-a.ts and src/two-b.ts",
     "status": "open", "priority": 1, "labels": ["two"], "created_at": "2026-01-11T00:00:00Z",
     "updated_at": "2026-01-11T00:00:00Z", "issue_type": "bug"},
    {"id":"bead-rv","title":"a change that was withdrawn","description":"Revert of feat(rv); the work was thrown away","status":"closed","priority":1,"labels":["rv"],"created_at":"2026-01-12T00:00:00Z","updated_at":"2026-01-12T00:00:00Z","issue_type":"bug"},
    {"id":"bead-hf","title":"a masked failure","description":"the failure was masked by a fixture and later fixed","status":"closed","priority":1,"labels":["hf"],"created_at":"2026-01-13T00:00:00Z","updated_at":"2026-01-14T00:00:00Z","issue_type":"bug"},
    {"id":"bead-nf","title":"text that mentions hidden","description":"this text says hidden but no fix commit ever landed on it","status":"open","priority":2,"labels":["nf"],"created_at":"2026-01-15T00:00:00Z","updated_at":"2026-01-15T00:00:00Z","issue_type":"feature"},
    {"id":"bead-dj","title":"a masked failure fixed on the wrong file","description":"the failure was masked and the corrective commit touches a file the bead never changed","status":"closed","priority":1,"labels":["dj"],"created_at":"2026-01-16T00:00:00Z","updated_at":"2026-01-17T00:00:00Z","issue_type":"bug"},
    {"id":"bead-later","title":"a masked failure followed by an unrelated chore","description":"the corrective commit touches a file the bead had not changed before it, and a later chore touches that same file","status":"closed","priority":1,"labels":["lt"],"created_at":"2026-01-18T00:00:00Z","updated_at":"2026-01-20T00:00:00Z","issue_type":"bug"},
    {"id":"bead-wide","title":"six commits over five paths","description":"wide enough that the display must mark its cut","status":"closed","priority":2,"labels":["wide"],"created_at":"2026-03-01T00:00:00Z","updated_at":"2026-03-06T00:00:00Z","issue_type":"feature"},
    {"id":"bead-h1","title":"touch the churning file", "description": "chore(hot) touches src/hot.ts",
     "status": "closed", "priority": 3, "labels": ["hot"], "created_at": "2026-01-08T00:00:00Z",
     "updated_at": "2026-01-08T00:00:00Z", "issue_type": "chore"},
    {"id": "bead-h2", "title": "touch the churning file again", "description": "chore(hot) touches src/hot.ts",
     "status": "closed", "priority": 3, "labels": ["hot"], "created_at": "2026-01-09T00:00:00Z",
     "updated_at": "2026-01-09T00:00:00Z", "issue_type": "chore"},
    {"id": "bead-h3", "title": "touch it once more", "description": "chore(hot) touches src/hot.ts",
     "status": "open", "priority": 3, "labels": ["hot"], "created_at": "2026-01-10T00:00:00Z",
     "updated_at": "2026-01-10T00:00:00Z", "issue_type": "chore"},
    {"id": "bead-h4", "title": "a fourth touch", "description": "chore(hot) touches src/hot.ts",
     "status": "open", "priority": 3, "labels": ["hot"], "created_at": "2026-01-11T00:00:00Z",
     "updated_at": "2026-01-11T00:00:00Z", "issue_type": "chore"},
    {"id": "bead-m1", "title": "the oldest of the eight", "description": "fix(m1) came back",
     "status": "closed", "priority": 2, "labels": ["many"], "created_at": "2026-02-01T00:00:00Z",
     "updated_at": "2026-02-01T00:00:00Z", "issue_type": "bug"},
    {"id": "bead-m2", "title": "second oldest", "description": "feat(m2)",
     "status": "closed", "priority": 2, "labels": ["many"], "created_at": "2026-02-02T00:00:00Z",
     "updated_at": "2026-02-02T00:00:00Z", "issue_type": "feature"},
    {"id": "bead-m3", "title": "third oldest", "description": "feat(m3)",
     "status": "closed", "priority": 2, "labels": ["many"], "created_at": "2026-02-03T00:00:00Z",
     "updated_at": "2026-02-03T00:00:00Z", "issue_type": "feature"},
    {"id": "bead-m4", "title": "fourth oldest", "description": "feat(m4)",
     "status": "closed", "priority": 2, "labels": ["many"], "created_at": "2026-02-04T00:00:00Z",
     "updated_at": "2026-02-04T00:00:00Z", "issue_type": "feature"},
    {"id": "bead-m5", "title": "fifth oldest", "description": "feat(m5)",
     "status": "closed", "priority": 2, "labels": ["many"], "created_at": "2026-02-05T00:00:00Z",
     "updated_at": "2026-02-05T00:00:00Z", "issue_type": "feature"},
    {"id": "bead-m6", "title": "sixth oldest", "description": "feat(m6)",
     "status": "closed", "priority": 2, "labels": ["many"], "created_at": "2026-02-06T00:00:00Z",
     "updated_at": "2026-02-06T00:00:00Z", "issue_type": "feature"},
    {"id": "bead-m7", "title": "seventh oldest", "description": "feat(m7)",
     "status": "closed", "priority": 2, "labels": ["many"], "created_at": "2026-02-07T00:00:00Z",
     "updated_at": "2026-02-07T00:00:00Z", "issue_type": "feature"},
    {"id": "bead-m8", "title": "newest of the eight", "description": "feat(m8)",
     "status": "closed", "priority": 2, "labels": ["many"], "created_at": "2026-02-08T00:00:00Z",
     "updated_at": "2026-02-08T00:00:00Z", "issue_type": "feature"},
    {"id": "bead-many", "title": "the many epic", "description": "eight earlier artifacts",
     "status": "open", "priority": 2, "labels": ["many"], "created_at": "2026-02-09T00:00:00Z",
     "updated_at": "2026-02-09T00:00:00Z", "issue_type": "feature"},
    {"id": "bead-many.1", "title": "the probe with more prior art than the display limit",
     "description": "touches src/m1.ts src/m2.ts src/m3.ts src/m4.ts src/m5.ts src/m6.ts src/m7.ts src/m8.ts",
     "status": "open", "priority": 1, "labels": ["many"], "created_at": "2026-02-09T00:00:00Z",
     "updated_at": "2026-02-09T00:00:00Z", "issue_type": "chore"},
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
        # `path` may be a tuple: one commit that introduces several paths at once, which is the case the
        # prior-art grouping has to preserve. A dedupe keyed on the introducing artifact alone would keep only
        # one of them, and nothing else in the fixture would notice.
        paths = (path,) if isinstance(path, str) else tuple(path)
        for one in paths:
            target = root / one
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(f"// revision {index}\n")
        git(root, "add", *paths)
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

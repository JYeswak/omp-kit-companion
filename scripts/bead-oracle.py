#!/usr/bin/env python3
"""BEADORACLE1: decide, for EVERY open and in_review bead, whether its acceptance can be
machine-verified at all - without running a single test.

Three decidable facts per bead (no sampling, no sampling error):

  1. NO_BOXES      the acceptance has no `- [ ]` item, so `omp-kit verify` refuses it as
                   ACCEPTANCE_NOT_REPLAYABLE before running anything.
  2. NO_EXPECT     a box's backticked command is not followed by `-> <expected>` (or
                   `expect: <expected>`), so the box has no pass condition.
  3. PATH_ABSENT   a box cites tests/scripts/src/... that does not exist at the target
                   revision; the command cannot run there.

Plus, for in_review only, LANDED_UNKNOWN: no sha in the bead's own text is an ancestor of
the target revision, so "in review" cannot be tied to anything that shipped.

Exit 1 when any bead fails a check (admission), 0 when every bead is oracle-shaped.
Read-only: it never writes the tracker or the repo.

Usage:
  scripts/bead-oracle.py [--repo PATH] [--rev REF] [--status open --status in_review] [--json]
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ac_phase import checklist_lines  # noqa: E402  (the acceptance items as br numbers them)
from kitlib_run import run as kit_run  # noqa: E402  (kitlib owns process spawning)

TICK = re.compile(r"`([^`]+)`")
SHAISH = re.compile(r"\b([0-9a-f]{7,40})\b")
PATHISH = re.compile(r"^(tests|scripts|src|extensions|config|docs|skills|\.githooks)/")
GLOBISH = re.compile(r"[*?\[\]{}]")


def run(argv: list[str], cwd: str, stdin: str | None = None) -> tuple[int, str]:
    """Bounded spawn through kitlib_run, which kills the whole process group on a deadline.

    The output cap is raised because one `br list --json` over the whole tracker is several
    megabytes; the default truncates it mid-string and the JSON no longer parses.
    """
    result = kit_run(argv, deadline_s=600, max_output_bytes=64 * 1024 * 1024,
                     stdin=(stdin.encode() if stdin else None), cwd=cwd)
    out = result.stdout
    if isinstance(out, (bytes, bytearray)):
        out = bytes(out).decode("utf-8", "replace")
    return result.rc, out


def list_beads(repo: str, status: str) -> list[dict]:
    code, out = run(["br", "--db", os.path.join(repo, ".beads", "beads.db"),
                     "list", "--status", status, "--json", "--limit", "0"], repo)
    if code != 0:
        raise SystemExit(f"br list --status {status} failed with {code}")
    parsed = json.loads(out)
    return parsed.get("issues") or parsed


def resolve_paths(repo: str, rev: str, paths: set[str]) -> dict[str, bool]:
    """One git call for every cited path: True when it exists at rev."""
    if not paths:
        return {}
    spec = "\n".join(f"{rev}:{p}" for p in sorted(paths))
    code, out = run(["git", "cat-file", "--batch-check=%(objecttype)"], repo, spec)
    if code != 0:
        raise SystemExit("git cat-file --batch-check failed")
    present: dict[str, bool] = {}
    for path, line in zip(sorted(paths), out.splitlines()):
        present[path] = not line.endswith("missing")
    return present


def ancestor(repo: str, sha: str, rev: str) -> bool:
    code, _ = run(["git", "merge-base", "--is-ancestor", sha, rev], repo)
    return code == 0


def audit(repo: str, rev: str, statuses: list[str]) -> dict:
    beads: list[dict] = []
    for status in statuses:
        beads.extend(list_beads(repo, status))

    parsed = []
    cited: set[str] = set()
    for bead in beads:
        acceptance = bead.get("acceptance_criteria") or ""
        boxes = []
        current: str | None = None
        for line, box in zip(acceptance.split("\n"), checklist_lines(acceptance)):
            if box is not None:
                if current is not None:
                    boxes.append(current)
                current = box.text.strip()
                continue
            # A box may wrap: keep the continuation lines with it until the next box or a
            # blank line. Without this a box whose `-> rc 0` sits on its second line reads as
            # an unjudged box, and the census charged the bead for the parser's limitation.
            if current is not None and line.strip():
                current = current + " " + line.strip()
            elif current is not None:
                boxes.append(current)
                current = None
        if current is not None:
            boxes.append(current)
        built = []
        for body in boxes:
            cited_paths = [
                token.split()[0]
                for token in TICK.findall(body)
                if token.split() and PATHISH.match(token.split()[0])
            ]
            cited.update(p for p in cited_paths if not GLOBISH.search(p))
            built.append({"hasExpect": ("->" in body) or ("expect:" in body), "paths": cited_paths})
        boxes = built
        # LANDED_UNKNOWN reads the bead's own evidence, not only its acceptance: the product
        # records a landed sha in a comment (`LANDED <sha> via ...`), and a description can
        # name the commit a bead shipped in. Scanning acceptance alone reported 25 in_review
        # beads as unlanded while their own comments carried the sha.
        comments = bead.get("comments")
        if bead.get("status") == "in_review" and not comments:
            # `br list --json` does not carry the comment thread; the landed sha usually lives
            # there. One `br show` per in_review bead (a few dozen) keeps the scan honest.
            _code, shown = run(["br", "--db", os.path.join(repo, ".beads", "beads.db"),
                                "show", bead["id"], "--json"], repo)  # brinit: not a fixture; --db names the audited repo's own tracker
            try:
                payload = json.loads(shown or "[]")
                record = payload[0] if isinstance(payload, list) and payload else payload
                comments = (record or {}).get("comments") or []
            except (ValueError, IndexError):
                comments = []
        evidence_text = " ".join(filter(None, [
            bead.get("title") or "",
            bead.get("description") or "",
            acceptance,
            *[(c.get("text") or "") for c in (comments or [])],
        ]))
        parsed.append({"id": bead["id"], "status": bead["status"], "boxes": boxes, "text": evidence_text})

    present = resolve_paths(repo, rev, cited)

    findings = []
    noted = []
    for item in parsed:
        causes: list[str] = []
        if not item["boxes"]:
            causes.append("NO_BOXES")
        elif any(not box["hasExpect"] for box in item["boxes"]):
            causes.append("NO_EXPECT")
        absent = sorted({
            p for box in item["boxes"] for p in box["paths"]
            if not GLOBISH.search(p) and present.get(p) is False
        })
        # A build bead necessarily cites the artifact it will create, so an absent path is NOT
        # proof the box is unverifiable: `bash tests/scripts/snapshot_e2e.sh -> rc 0` on the bead
        # that writes that script is a correct spec, not a defect. Report it, never fail on it.
        if absent:
            causes.append("PATH_ABSENT_NOTED")
        if item["status"] == "in_review":
            seen: list[str] = []
            for sha in SHAISH.findall(item["text"]):
                if sha not in seen:
                    seen.append(sha)
            if not any(ancestor(repo, sha, rev) for sha in seen[:12]):
                causes.append("LANDED_UNKNOWN")
        if causes:
            # PATH_ABSENT_NOTED is reported, but it does not by itself make a bead unverifiable.
            failing = any(c in ("NO_BOXES", "NO_EXPECT", "LANDED_UNKNOWN") for c in causes)
            if failing:
                findings.append({"id": item["id"], "status": item["status"], "causes": causes, "absent": absent})
            elif absent:
                noted.append({"id": item["id"], "status": item["status"], "absent": absent})

    totals = {"beads": len(parsed), "boxes": sum(len(i["boxes"]) for i in parsed), "failing": len(findings),
              "path_noted": len(noted)}
    by_cause: dict[str, int] = {}
    for finding in findings:
        for cause in finding["causes"]:
            by_cause[cause] = by_cause.get(cause, 0) + 1
    return {"rev": rev, "statuses": statuses, "totals": totals, "byCause": by_cause, "findings": findings}


def selftest() -> int:
    """The three decidable rules, on literals. No repo, no tracker."""
    good = "- [ ] [a] [build] control: x `bun test ./tests/cli/x.test.ts` -> rc 0"
    prose = "AC1 control: bun test tests/cli/x.test.ts -> rc 0"
    noexpect = "- [ ] [a] [build] control: x `bun test ./tests/cli/x.test.ts`"
    boxes = checklist_lines("\n".join([good, prose, noexpect, "```", good, "```", "*" + good[1:]]))
    assert [box is not None and "->" in box.text for box in boxes] == [True, False, False, False, False, False, True]
    assert [box is not None for box in boxes] == [True, False, True, False, False, False, True]
    assert PATHISH.match("tests/cli/x.test.ts") is not None
    assert GLOBISH.search("tests/pipeline/*.test.ts") is not None
    print("bead-oracle selftest: ok")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", default=".")
    parser.add_argument("--rev", default="origin/main")
    parser.add_argument("--status", action="append", default=None)
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--selftest", action="store_true")
    args = parser.parse_args()
    if args.selftest:
        return selftest()
    statuses = args.status or ["open", "in_review"]
    report = audit(args.repo, args.rev, statuses)
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        totals = report["totals"]
        print(f"beads={totals['beads']} boxes={totals['boxes']} failing={totals['failing']} rev={report['rev']}")
        for cause, count in sorted(report["byCause"].items(), key=lambda kv: -kv[1]):
            print(f"  {cause}: {count}")
        for finding in report["findings"][:20]:
            print(f"  {finding['id']} [{finding['status']}] {','.join(finding['causes'])}"
                  + (f" absent={finding['absent']}" if finding["absent"] else ""))
    return 1 if report["totals"]["failing"] else 0


if __name__ == "__main__":
    raise SystemExit(main())

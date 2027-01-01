#!/usr/bin/env python3
"""REPLAYGATE1 (ompkit-14ice): a bead close refuses prose acceptance.

WHAT THE GATE REQUIRES
  * every checkbox item in `acceptance_criteria` names a replay command in backticks
    followed by a named expected outcome (`-> rc N`, `-> N pass`, `-> 0 fail`,
    `-> contains TEXT`, `-> prints TEXT`, or the `expect:` spelling), and
  * at least one box is a planted negative (the leading word `planted:` or the
    phrase `planted negative`), and
  * the close reason cites an export sha (7-64 hex digits).

WHY
  Prose boxes pasted after the fact are evidence of a human read, not of a replay.
  Measured 2026-12-09 against the 1,617 closed beads then in this tracker: 1,093
  (68%) could not be replayed by a non-author.

MODES
  (no selector)                run the built-in control corpus: prose boxes, missing
                               outcomes, a missing planted negative and a missing
                               export sha must each be flagged; a good bead accepted.
  --json                       the same, as one JSON document whose summary says
                               `replaygate: 0 fail ...`.
  --bead ID [--db PATH]        judge one bead from the tracker; exit 0 only when it
                               passes, exit 1 with every finding when it does not.
  --close-reason TEXT          with --bead, judge TEXT as the pending close reason
                               (used by scripts/close-guard.sh before a close lands).
  --audit-history [--json]     report the 2026-12-09 ratchet baseline (1,093
                               non-replayable closes with four reason counts) and the
                               live count over every closed bead in the tracker.
  --root DIR                   judge the fixture bead(s) under DIR (`fixture.txt`,
                               optional `expect.json` {"expect":"refuse"|"pass"}).
                               A planted fixture that is refused prints the first
                               offending line and exits 0 with `0 fail`, because the
                               refusal is the expected control result.

Exit codes: 0 clean/pass (or expected fixture refusal / completed audit),
1 finding or control mismatch, 2 usage error. Read-only: every br call uses
`--no-auto-import --no-auto-flush`; it never writes the tracker.

The checklist reader is scripts/ac_phase.py `checklist_lines`, the Python twin of
src/acceptance-checklist.ts proved against br's own numbering.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ac_phase  # noqa: E402  (the one acceptance checklist reader)
from kitlib_run import run  # noqa: E402  (bounded child runs through kitlib)

SCHEMA = "replaygate/v1"
DEADLINE_S = 300.0
TRACKER_OUTPUT_BYTES = 256 * 1024 * 1024

# Canonical src/verify.ts boxRole: a `[build]` body starting `planted:` is the planted witness.
PLANTED_ROLE_RE = re.compile(r"^\s*planted\s*:", re.I)
LETTER_TAG_RE = re.compile(r"^[a-z]$")
COMMAND_RE = re.compile(r"`([^`]+)`")
TAG_HEAD_RE = re.compile(r"^\s*\[([^\[\]]*)\]")
ARROW_RE = re.compile(r"\s*(?:->|expect(?:ed)?:)\s*(.*)", re.S | re.I)
EXPORT_SHA_RE = re.compile(r"(?<![0-9a-fA-F])[0-9a-fA-F]{7,64}(?![0-9a-fA-F])")

# Expected-outcome predicates: the outcome half must be one of these forms.
PREDICATES = (
    re.compile(r"^(?:rc|exit)\s+\d+$", re.I),
    re.compile(r"^(?:rc|exit)\s+\d+(?:\s*,\s*|\s+and\s+)(?:prints|contains)\s+\S", re.I),
    re.compile(r"^\d+\s+pass(?:\s+\d+\s+fail(?:ures?)?)?$", re.I),
    re.compile(r"^\d+\s+fail(?:ures?)?$", re.I),
    re.compile(r"^fail(?:ures?)?\s*=\s*\d+$", re.I),
    re.compile(r"^(?:prints|contains)\s+\S", re.I),
    re.compile(r"^field\s+[A-Za-z_][\w.-]*\s*(?:<=|>=|<|>|=)\s*\d+$", re.I),
    re.compile(r"^(?:<=|>=|<|>|=)\s*\d+$"),
    re.compile(r"^prints\s+(?:a\s+)?(?:count|number)(?:\s+(?:above|below|over|under)\s+\d+)?$", re.I),
    # READBACKPRED1: mirror src/verify.ts JSON_PATH_PREDICATE, a dotted JSON field path with a value.
    re.compile(r"^[A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)+(?:\s*(?:==|=|:)\s*|\s+)\S.*$"),
)
LITERAL_RE = re.compile(r"^\S+$")

# Measured 2026-12-09 from br list --status closed --json --limit 0 (bead ompkit-14ice):
# 1,093 of 1,617 closed beads were not replayable. Four exclusive reason counts.
HISTORICAL_BASELINE = {
    "measured": "2026-12-09",
    "closed": 1617,
    "replayable": 524,
    "non_replayable": 1093,
    "reasons": {
        "no-boxes": 247,
        "unreplayable-box": 767,
        "no-planted-negative": 70,
        "no-export-sha": 9,
    },
}


class UsageError(Exception):
    pass


# --------------------------------------------------------------------------- boxes


def parse_boxes(acceptance: str) -> list[dict]:
    """Every checklist item, with leading [tag] tokens stripped like verify.parseBoxes."""
    lines = (acceptance or "").split("\n")
    boxes: list[dict] = []
    index = 0
    for at, item in enumerate(ac_phase.checklist_lines(acceptance)):
        if item is None:
            continue
        index += 1
        rest = item.text
        tags: list[str] = []
        for _ in range(len(rest) + 1):
            match = TAG_HEAD_RE.match(rest)
            if match is None:
                break
            tags.append(match.group(1))
            rest = rest[match.end():].lstrip()
        letter: str | None = None
        phase: str | None = None
        if tags and LETTER_TAG_RE.match(tags[0]) and len(tags) <= 2:
            letter = tags[0]
            phase = tags[1] if len(tags) > 1 else None
        elif tags:
            phase = " ".join(tags)
        boxes.append({
            "index": index,
            "line_number": at + 1,
            "line": lines[at].strip(),
            "tags": tags,
            "letter": letter,
            "phase": phase,
            "body": rest,
            "checked": item.checked,
        })
    return boxes


def expected_clause(tail: str) -> str | None:
    """The expected-outcome clause after the command, cut as verify's grammar cuts it."""
    match = ARROW_RE.match(tail)
    if match is None:
        return None
    rest = match.group(1)
    rest = rest.split(";", 1)[0]
    cut = len(rest)
    for i, ch in enumerate(rest):
        if ch == "." and (i + 1 == len(rest) or rest[i + 1].isspace()):
            cut = i
            break
    expected = rest[:cut].strip()
    return expected or None


def outcome_is_predicate(expected: str) -> bool:
    exp = expected.strip()
    if not exp:
        return False
    if any(pattern.match(exp) for pattern in PREDICATES):
        return True
    # VERIFYEXPECTHEAD1: a predicate head followed by `:` prose judges the head.
    if ":" in exp:
        head = exp.split(":", 1)[0].strip()
        if head and any(pattern.match(head) for pattern in PREDICATES):
            return True
    # verify also accepts a single literal needle; a prose sentence is not one.
    return LITERAL_RE.match(exp) is not None


def is_replayable_box(box: dict) -> bool:
    """Mirror verify.parseBoxes: no-tag items are ignored, and `[v]` boxes are judgements."""
    tags = box["tags"]
    return bool(tags) and tags[0].strip() != "v"


def box_is_planted_witness(box: dict) -> bool:
    """Canonical verify.isPlantedWitness: a `[build]` body whose leading role is `planted:`."""
    return box.get("phase") == "build" and PLANTED_ROLE_RE.match(box["body"]) is not None


def is_live_readback_admitted_acceptance(boxes: list[dict]) -> bool:
    """Mirror native live-readback admission: every OPEN replayable box is deferred `[live]`/`[after]`.

    A checked `[build]` box was already verified before the readback (verify.ts admits a bead whose open
    boxes are all live/after); verify then ticks the deferred boxes before its close act, so the close-time
    shape has every box checked. An unchecked `[build]` obligation is never waived, and there must be at
    least one deferred box to be a readback acceptance.
    """
    deferred = any(box.get("phase") in ("live", "after") for box in boxes)
    open_boxes = [box for box in boxes if not box.get("checked")]
    return deferred and all(box.get("phase") in ("live", "after") for box in open_boxes)


def cites_expected_export(close_reason: str, expected_export: str) -> bool:
    """True when the close reason cites the exact permit export, or a >=7 hex prefix of it."""
    want = expected_export.lower()
    for token in EXPORT_SHA_RE.findall(close_reason):
        cited = token.lower()
        if cited == want or (len(cited) >= 7 and want.startswith(cited)):
            return True
    return False


def box_shape_reason(body: str) -> str | None:
    match = COMMAND_RE.search(body)
    if match is None:
        return "no-command"
    expected = expected_clause(body[match.end():])
    if expected is None or not outcome_is_predicate(expected):
        return "no-expected-outcome"
    return None


def check_bead(
    bead: dict,
    close_reason_override: str | None = None,
    require_sha: bool | None = None,
    expected_export: str | None = None,
) -> list[dict]:
    """Every replay-gate finding for one bead, in box-line order then bead-level."""
    bead_id = str(bead.get("id") or "<bead>")
    acceptance = str(bead.get("acceptance_criteria") or "")
    findings: list[dict] = []
    boxes = [box for box in parse_boxes(acceptance) if box["tags"]]
    if not boxes:
        findings.append({
            "bead": bead_id, "reason": "no-boxes", "line_number": 0, "line": "",
            "detail": "acceptance has no checkbox boxes",
        })
    replayable_boxes = [box for box in boxes if is_replayable_box(box)]
    for box in replayable_boxes:
        reason = box_shape_reason(box["body"])
        if reason == "no-command":
            detail = "box names no backticked replay command"
        elif reason == "no-expected-outcome":
            detail = "box command is not followed by a named expected outcome"
        else:
            continue
        findings.append({
            "bead": bead_id, "reason": reason,
            "line_number": box["line_number"], "line": box["line"], "detail": detail,
        })
    # AmberHeron: a live-readback permit (`installed`) closes a bead whose every OPEN replayable box is
    # deferred [live]/[after] (checked [build] boxes were already verified; verify ticks the deferred boxes
    # before its close act), as a moved LIVEREADBACK child or an unlabeled all-live bead. An unchecked
    # [build] obligation and ordinary closes (export permit or no permit) still require a planted witness.
    live_readback_only = expected_export == "installed" and is_live_readback_admitted_acceptance(replayable_boxes)
    if boxes and not live_readback_only and not any(box_is_planted_witness(box) for box in replayable_boxes):
        findings.append({
            "bead": bead_id, "reason": "no-planted-negative", "line_number": 0, "line": "",
            "detail": "no `[build]` box is a planted negative (its body must start `planted:`)",
        })
    close_reason = (close_reason_override if close_reason_override is not None
                    else str(bead.get("close_reason") or ""))
    should_check_sha = (
        require_sha if require_sha is not None
        else (bead.get("status") == "closed" or bool(close_reason))
    )
    if expected_export == "installed":
        should_check_sha = False
    elif expected_export is not None:
        should_check_sha = True
    if should_check_sha:
        if expected_export is not None:
            matched = cites_expected_export(close_reason, expected_export)
            detail = (f"close reason cites no export sha matching the close permit export {expected_export}")
        else:
            matched = EXPORT_SHA_RE.search(close_reason) is not None
            detail = "close reason cites no export sha"
        if not matched:
            findings.append({
                "bead": bead_id, "reason": "no-export-sha", "line_number": 0, "line": "",
                "detail": detail,
            })
    return findings


def classify_closed(bead: dict) -> tuple[str, list[dict]]:
    """Exclusive audit bucket for one closed bead: replayable or one of four reasons."""
    findings = check_bead(bead)
    reasons = {finding["reason"] for finding in findings}
    if "no-boxes" in reasons:
        return "no-boxes", findings
    if "no-command" in reasons or "no-expected-outcome" in reasons:
        return "unreplayable-box", findings
    if "no-planted-negative" in reasons:
        return "no-planted-negative", findings
    if "no-export-sha" in reasons:
        return "no-export-sha", findings
    return "replayable", findings


# --------------------------------------------------------------------------- output


def finding_line(finding: dict) -> str:
    if finding["line_number"] > 0:
        return (f"{finding['bead']}: acceptance line {finding['line_number']}: "
                f"{finding['reason']}: {json.dumps(finding['line'], ensure_ascii=False)} "
                f"({finding['detail']})")
    return f"{finding['bead']}: {finding['reason']}: {finding['detail']}"


def per_reason_counts(findings: list[dict]) -> dict:
    counts = {"no-boxes": 0, "no-command": 0, "no-expected-outcome": 0,
              "no-planted-negative": 0, "no-export-sha": 0}
    for finding in findings:
        reason = finding["reason"]
        counts[reason] = counts.get(reason, 0) + 1
    return counts


def emit(doc: dict, as_json: bool) -> None:
    if as_json:
        print(json.dumps(doc, sort_keys=True))
        return
    for line in doc.get("lines", []):
        print(line)
    print(doc["summary"])


# --------------------------------------------------------------------------- tracker


def resolve_db(explicit: str | None) -> str | None:
    if explicit:
        return explicit
    env_db = os.environ.get("BEADS_DB")
    if env_db:
        return env_db
    roots = [Path.cwd(), Path(__file__).resolve().parent]
    seen: set[str] = set()
    for start in roots:
        for parent in (start, *start.parents):
            key = str(parent)
            if key in seen:
                continue
            seen.add(key)
            candidate = parent / ".beads" / "beads.db"
            if candidate.is_file():
                return str(candidate)
    return None


def br_argv(db: str | None, *args: str) -> list[str]:
    argv = ["br", *args]
    if db:
        argv += ["--db", db]
    argv += ["--no-auto-import", "--no-auto-flush"]
    return argv


def br_run(db: str | None, *args: str) -> tuple[int | None, str]:
    argv = br_argv(db, *args)
    try:
        result = run(argv, deadline_s=DEADLINE_S, max_output_bytes=TRACKER_OUTPUT_BYTES)
    except OSError as exc:
        return None, f"cannot spawn br: {exc}"
    if result.timed_out or result.truncated or result.total_truncated:
        return None, "br call did not complete within its bound"
    out = result.stdout.decode("utf-8", "replace")
    err = result.stderr.decode("utf-8", "replace")
    return result.rc, out + (err if result.rc != 0 else "")


def parse_issue_list(text: str) -> list[dict]:
    try:
        data = json.loads(text)
    except ValueError as exc:
        raise UsageError(f"br returned unreadable JSON: {exc}") from exc
    if isinstance(data, list):
        return [row for row in data if isinstance(row, dict)]
    if isinstance(data, dict) and isinstance(data.get("issues"), list):
        return [row for row in data["issues"] if isinstance(row, dict)]
    # A single-bead `br show` stub (and some br versions) returns the object itself.
    if isinstance(data, dict) and data.get("id") is not None:
        return [data]
    raise UsageError("br returned no issue list")


def load_bead(bead_id: str, db: str | None) -> dict:
    rc, out = br_run(db, "show", bead_id, "--json")
    if rc != 0:
        raise UsageError(f"br show {bead_id} failed (rc {rc}): {out.strip()[:400]}")
    rows = parse_issue_list(out)
    if not rows:
        raise UsageError(f"br show {bead_id} returned no bead")
    return rows[0]


# --------------------------------------------------------------------------- modes


def run_control(as_json: bool) -> int:
    good_acceptance = (
        "- [ ] [a] [build] control: the table prints ok `printf ok` -> rc 0\n"
        "- [ ] [b] [build] planted: a wrong row fails `printf '1 fail\\n'` -> rc 1"
    )
    good_reason = "verified by Reviewer on export 0123456789abcdef0123456789abcdef01234567"
    good = {"id": "control-good", "status": "closed",
            "acceptance_criteria": good_acceptance, "close_reason": good_reason}
    no_command = {"id": "control-no-command", "status": "closed",
                  "acceptance_criteria": good_acceptance + "\n"
                  "- [ ] [c] [build] prose box with no backticked command\n"
                  "- [ ] [d] [build] another prose box with no backticked command",
                  "close_reason": good_reason}
    no_expected = {"id": "control-no-expected", "status": "closed",
                   "acceptance_criteria": good_acceptance + "\n"
                   "- [ ] [c] [build] control: `printf ok` describes the behavior in prose\n"
                   "- [ ] [d] [build] control: `printf ok` has no arrow at all",
                   "close_reason": good_reason}
    no_planted = {"id": "control-no-planted", "status": "closed",
                  "acceptance_criteria": "- [ ] [a] [build] control: prints ok `printf ok` -> rc 0",
                  "close_reason": good_reason}
    no_sha = {"id": "control-no-sha", "status": "closed",
              "acceptance_criteria": good_acceptance,
              "close_reason": "verified by Reviewer after a human read, all green"}
    cases = [
        ("good", good, set()),
        ("no-command", no_command, {"no-command"}),
        ("no-expected-outcome", no_expected, {"no-expected-outcome"}),
        ("no-planted-negative", no_planted, {"no-planted-negative"}),
        ("no-export-sha", no_sha, {"no-export-sha"}),
    ]
    expected_box_counts = {"no-command": 2, "no-expected-outcome": 2,
                           "no-planted-negative": 1, "no-export-sha": 1}
    all_findings: list[dict] = []
    case_failures: list[str] = []
    for name, bead, want_reasons in cases:
        findings = check_bead(bead)
        got_reasons = {finding["reason"] for finding in findings}
        if got_reasons != want_reasons:
            case_failures.append(
                f"control {name}: expected reasons {sorted(want_reasons) or ['none']}, "
                f"got {sorted(got_reasons) or ['none']}")
        all_findings.extend(findings)
    counts = per_reason_counts(all_findings)
    for reason, expected_count in expected_box_counts.items():
        if counts[reason] != expected_count:
            case_failures.append(
                f"control count {reason}: expected {expected_count}, got {counts[reason]}")
    fail = len(case_failures)
    lines = list(case_failures)
    counts_text = ", ".join(
        f"{reason} {expected_box_counts.get(reason, 0)}"
        for reason in ("no-command", "no-expected-outcome", "no-planted-negative", "no-export-sha"))
    summary = (f"replaygate: {fail} fail "
               f"({fail} control mismatches, {len(cases)} controls; flagged per reason: {counts_text})")
    doc = {
        "schema": SCHEMA, "mode": "control", "fail": fail,
        "controls": len(cases), "mismatches": case_failures,
        "counts": counts, "findings": all_findings,
        "summary": summary, "lines": lines,
    }
    emit(doc, as_json)
    return 1 if fail else 0


def run_bead(args, as_json: bool) -> int:
    db = resolve_db(args.db)
    try:
        bead = load_bead(args.bead, db)
    except UsageError as exc:
        summary = f"replaygate: 1 fail (bead {args.bead}: {exc})"
        emit({"schema": SCHEMA, "mode": "bead", "bead": args.bead, "fail": 1,
              "error": str(exc), "findings": [], "summary": summary,
              "lines": [summary]}, as_json)
        return 1
    close_override = args.close_reason
    require_sha = (close_override is not None) or bead.get("status") == "closed" or bool(bead.get("close_reason"))
    findings = check_bead(bead, close_reason_override=close_override, require_sha=require_sha,
                          expected_export=args.permit_export)
    fail = len(findings)
    lines = [finding_line(finding) for finding in findings]
    summary = (f"replaygate: 0 fail (1 bead checked: {bead.get('id', args.bead)})" if fail == 0
               else f"replaygate: {fail} fail (1 bead checked: {bead.get('id', args.bead)})")
    doc = {
        "schema": SCHEMA, "mode": "bead", "bead": bead.get("id", args.bead),
        "fail": fail, "counts": per_reason_counts(findings),
        "findings": findings, "summary": summary, "lines": lines,
    }
    emit(doc, as_json)
    return 1 if fail else 0


def run_audit_history(args, as_json: bool) -> int:
    db = resolve_db(args.db)
    rc, out = br_run(db, "list", "--status", "closed", "--json", "--limit", "0")
    if rc != 0:
        summary = f"replaygate: 1 fail (audit-history tracker read failed, br rc {rc})"
        emit({"schema": SCHEMA, "mode": "audit-history", "fail": 1,
              "baseline": HISTORICAL_BASELINE, "error": out.strip()[:400],
              "summary": summary, "lines": [summary]}, as_json)
        return 1
    try:
        closed = parse_issue_list(out)
    except UsageError as exc:
        summary = f"replaygate: 1 fail (audit-history: {exc})"
        emit({"schema": SCHEMA, "mode": "audit-history", "fail": 1,
              "baseline": HISTORICAL_BASELINE, "error": str(exc),
              "summary": summary, "lines": [summary]}, as_json)
        return 1
    buckets = {"replayable": 0, "no-boxes": 0, "unreplayable-box": 0,
               "no-planted-negative": 0, "no-export-sha": 0}
    box_counts = {"no-command": 0, "no-expected-outcome": 0}
    for bead in closed:
        bucket, findings = classify_closed(bead)
        buckets[bucket] = buckets.get(bucket, 0) + 1
        for finding in findings:
            if finding["reason"] in box_counts:
                box_counts[finding["reason"]] += 1
    current = {
        "closed": len(closed),
        "replayable": buckets["replayable"],
        "non_replayable": len(closed) - buckets["replayable"],
        "reasons": {
            "no-boxes": buckets["no-boxes"],
            "unreplayable-box": buckets["unreplayable-box"],
            "no-planted-negative": buckets["no-planted-negative"],
            "no-export-sha": buckets["no-export-sha"],
        },
        "box_reasons": box_counts,
    }
    base = HISTORICAL_BASELINE
    base_reasons = base["reasons"]
    summary = (f"replaygate: 0 fail ({len(closed)} closed beads audited; "
               f"ratchet baseline {base['non_replayable']} non-replayable)")
    lines = [
        (f"replaygate: audit-history baseline {base['measured']}: closed {base['closed']}, "
         f"replayable {base['replayable']}, non-replayable {base['non_replayable']}, reasons "
         f"no-boxes {base_reasons['no-boxes']}, unreplayable-box {base_reasons['unreplayable-box']}, "
         f"no-planted-negative {base_reasons['no-planted-negative']}, "
         f"no-export-sha {base_reasons['no-export-sha']}"),
        (f"replaygate: audit-history current: closed {current['closed']}, "
         f"replayable {current['replayable']}, non-replayable {current['non_replayable']}, reasons "
         f"no-boxes {current['reasons']['no-boxes']}, "
         f"unreplayable-box {current['reasons']['unreplayable-box']}, "
         f"no-planted-negative {current['reasons']['no-planted-negative']}, "
         f"no-export-sha {current['reasons']['no-export-sha']}"),
        (f"replaygate: audit-history box lines: no-command {box_counts['no-command']}, "
         f"no-expected-outcome {box_counts['no-expected-outcome']}"),
    ]
    doc = {
        "schema": SCHEMA, "mode": "audit-history", "fail": 0,
        "baseline": base, "current": current,
        "counts": {
            "no-command": box_counts["no-command"],
            "no-expected-outcome": box_counts["no-expected-outcome"],
            "no-boxes": buckets["no-boxes"],
            "no-planted-negative": buckets["no-planted-negative"],
            "no-export-sha": buckets["no-export-sha"],
        },
        "summary": summary, "lines": lines,
    }
    emit(doc, as_json)
    return 0


def run_root(args, as_json: bool) -> int:
    root = Path(args.root)
    bead_file = root / "fixture.txt"
    if not bead_file.is_file():
        raise UsageError(f"fixture root {root} has no fixture.txt")
    raw = bead_file.read_text(encoding="utf-8")
    try:
        parsed = json.loads(raw)
    except ValueError as exc:
        raise UsageError(f"fixture fixture.txt is not JSON: {exc}") from exc
    if isinstance(parsed, list):
        beads = parsed
    elif isinstance(parsed, dict):
        beads = [parsed]
    else:
        raise UsageError(f"fixture fixture.txt must be a bead object or list of bead objects, got {type(parsed).__name__}")
    if not beads:
        raise UsageError("fixture fixture.txt has no bead objects")
    for index, bead in enumerate(beads, 1):
        if not isinstance(bead, dict):
            raise UsageError(f"fixture fixture.txt member {index} is not a bead object")
        bead_id = bead.get("id")
        if not isinstance(bead_id, str) or not bead_id.strip():
            raise UsageError(f"fixture fixture.txt member {index} has no string id")
    expect = "pass"
    expect_file = root / "expect.json"
    if expect_file.is_file():
        try:
            expect_doc = json.loads(expect_file.read_text(encoding="utf-8"))
        except ValueError as exc:
            raise UsageError(f"fixture expect.json is not JSON: {exc}") from exc
        got = expect_doc.get("expect") if isinstance(expect_doc, dict) else expect_doc
        if not isinstance(expect_doc, dict) or got not in ("refuse", "pass"):
            raise UsageError(f"fixture expect must be refuse or pass, got {got!r}")
        expect = got
    all_findings: list[dict] = []
    mismatches: list[str] = []
    lines: list[str] = []
    refused_count = 0
    for bead in beads:
        findings = check_bead(bead)
        if findings:
            refused_count += 1
        all_findings.extend(findings)
        refused = bool(findings)
        if expect == "refuse" and not refused:
            mismatches.append(f"fixture {bead.get('id', root)} was accepted; expected refusal")
        if expect == "pass" and refused:
            mismatches.append(f"fixture {bead.get('id', root)} was refused; expected pass")
        if findings:
            first = findings[0]
            if first["line_number"] > 0:
                lines.append(
                    f"REFUSED {bead.get('id', '<bead>')}: first offending line is "
                    f"acceptance line {first['line_number']}: {json.dumps(first['line'], ensure_ascii=False)} "
                    f"({first['reason']}: {first['detail']})")
            for finding in findings:
                lines.append(finding_line(finding))
        else:
            lines.append(f"ACCEPTED {bead.get('id', '<bead>')} at {root}")
    if expect == "refuse" and refused_count == 0 and not mismatches:
        mismatches.append(f"fixture {root} produced no real refusal; expected refuse")
    fail = len(mismatches)
    lines.extend(mismatches)
    if fail == 0 and expect == "refuse":
        summary = (f"replaygate: 0 fail (1 planted fixture refused as expected: {root})"
                   if len(beads) == 1 else
                   f"replaygate: 0 fail ({len(beads)} planted fixtures refused as expected: {root})")
    elif fail == 0:
        summary = (f"replaygate: 0 fail (1 fixture accepted: {root})"
                   if len(beads) == 1 else
                   f"replaygate: 0 fail ({len(beads)} fixtures accepted: {root})")
    else:
        summary = f"replaygate: {fail} fail ({fail} fixture mismatches under {root})"
    doc = {
        "schema": SCHEMA, "mode": "root", "root": str(root), "expect": expect,
        "fail": fail, "counts": per_reason_counts(all_findings),
        "findings": all_findings, "mismatches": mismatches,
        "summary": summary, "lines": lines,
    }
    emit(doc, as_json)
    return 1 if fail else 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="REPLAYGATE1 replayable acceptance checker")
    parser.add_argument("--json", action="store_true", help="emit one JSON document")
    parser.add_argument("--bead", metavar="ID", help="judge one bead from the tracker")
    parser.add_argument("--db", metavar="PATH", help="tracker database for --bead/--audit-history")
    parser.add_argument("--close-reason", metavar="TEXT",
                        help="judge TEXT as the pending close reason for --bead")
    parser.add_argument("--permit-export", metavar="SHA|installed",
                        help="bind the close reason sha to the export the verify close permit named")
    parser.add_argument("--audit-history", action="store_true",
                        help="report the 2026-12-09 ratchet baseline and the live closed-bead audit")
    parser.add_argument("--root", metavar="DIR",
                        help="judge the fixture bead(s) under DIR")
    return parser


def main(argv: list[str]) -> int:
    parser = build_parser()
    try:
        args = parser.parse_args(argv)
    except SystemExit as exc:
        return int(exc.code or 0)
    selectors = sum(bool(value) for value in (args.bead, args.audit_history, args.root))
    if selectors > 1:
        parser.error("choose one of --bead, --audit-history or --root")
    if args.close_reason is not None and not args.bead:
        parser.error("--close-reason requires --bead")
    try:
        if args.audit_history:
            return run_audit_history(args, args.json)
        if args.root:
            return run_root(args, args.json)
        if args.bead:
            return run_bead(args, args.json)
        return run_control(args.json)
    except UsageError as exc:
        summary = f"replaygate: 1 fail ({exc})"
        emit({"schema": SCHEMA, "mode": "error", "fail": 1, "error": str(exc),
              "summary": summary, "lines": [summary]}, args.json)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

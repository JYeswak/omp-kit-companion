#!/usr/bin/env python3
"""br-update-lint.py -- LINTGATE1 update path (ompkit-fp72.19.1.28).

Gate bead-lint content edits and claim/review moves before the write lands;
called by the kit-flywheel-guard extension and br-shim.sh (BR_UPDATE_REPLAYABLE_ONLY=1
is gate-only for claim/activation); exit 0 admit, 4 LINT_REFUSED, 3 UNVERIFIED.
Content flags run bead-lint and LINTREPAIR; ACPHASE1 gates in_review; REPLAYABLE1
refuses claim/in_review without replayable acceptance. Claim readiness
(J-2026-12-19-36): --claim and --status in_progress call the shared read-only
evaluatePlanGate contract and refuse REFUSED_PLAN_GATE with reasons/remedy before
custody; creation, non-claim moves and unconfigured repositories stay admitted.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shlex
import shutil
import stat
import sys
from datetime import datetime, timezone
from pathlib import Path
from collections.abc import Iterable
from contextlib import nullcontext
from itertools import chain

import kitlib_run
from kitlib_tmp import owned_tmp


def run(cmd: list[str], cwd: str, timeout: int = 60) -> tuple[int, str, str]:
    result = kitlib_run.run(cmd, cwd=cwd, deadline_s=timeout, stdin=b"",
                            max_output_bytes=64 * 1024 * 1024)
    return (127 if result.timed_out else result.rc,
            result.stdout.decode("utf-8", "replace"),
            result.stderr.decode("utf-8", "replace"))


def split_csv(values: list[str] | None) -> list[str]:
    out: list[str] = []
    for value in values or []:
        out.extend(token.strip() for token in value.split(",") if token.strip())
    return out


def parse_update(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(add_help=False, allow_abbrev=False)
    parser.add_argument("subcommand", nargs="?")
    parser.add_argument("bead_id", nargs="?")
    parser.add_argument("-s", "--status")
    parser.add_argument("--claim", action="store_true")
    parser.add_argument("--title")
    parser.add_argument("-d", "--description", "--body", dest="description")
    parser.add_argument("--description-file")
    parser.add_argument("--acceptance-criteria", "--acceptance",
                        dest="acceptance")
    parser.add_argument("--add-acceptance", action="append", default=[])
    parser.add_argument("--check-acceptance", action="append", default=[])
    parser.add_argument("--uncheck-acceptance", action="append", default=[])
    parser.add_argument("--set-labels")
    parser.add_argument("--add-label", action="append", default=[])
    parser.add_argument("--remove-label", action="append", default=[])
    parser.add_argument("-t", "--type")
    parser.add_argument("--actor")
    parser.add_argument("--db")
    parser.add_argument("--json", action="store_true")
    args, unknown = parser.parse_known_args(argv)
    args.unknown = unknown
    return args


def has_content_flags(args: argparse.Namespace) -> bool:
    # TIMEAC1 is a lifecycle gate: review entry is linted even when the
    # mutation contains workflow-only flags.
    return any([
        args.status == "in_review",
        args.title is not None,
        args.description is not None,
        args.description_file is not None,
        args.acceptance is not None,
        bool(args.add_acceptance),
        args.set_labels is not None,
        bool(args.add_label),
        bool(args.remove_label),
    ])


def show_bead(real: str, project: str, db: str, bead_id: str) -> dict:
    cmd = [real, "show", bead_id, "--json"]
    cmd.extend(["--no-auto-import", "--no-auto-flush"])
    if db:
        cmd.extend(["--db", db])
    rc, out, err = run(cmd, project)
    if rc != 0:
        raise RuntimeError(f"br show failed rc={rc}: {(err or out)[:300]}")
    try: data = json.loads(out)
    except json.JSONDecodeError as exc: raise RuntimeError(f"br show unparsable: {exc}")
    record = data[0] if isinstance(data, list) else data
    if not isinstance(record, dict) or record.get("id") != bead_id:
        raise RuntimeError(f"br show returned no such bead: {bead_id}")
    return record


def tracker_rows(real: str, project: str, db: str) -> list[dict]:
    cmd = [real, "list", "--status", "all", "--deferred", "--limit", "0", "--json"]
    cmd.extend(["--no-auto-import", "--no-auto-flush"])
    if db: cmd.extend(["--db", db])
    rc, out, err = run(cmd, project)
    if rc != 0: raise RuntimeError(f"br list failed rc={rc}: {(err or out)[:300]}")
    try: data = json.loads(out)
    except json.JSONDecodeError as exc: raise RuntimeError(f"br list unparsable: {exc}")
    rows = data.get("issues", data) if isinstance(data, dict) else data
    return [row for row in rows if isinstance(row, dict) and row.get("id")]


# Rust char::is_whitespace (native br), not Python's additional U+001C..U+001F separators.
AC_WHITESPACE = " \t\n\r\v\f\u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000"


def acceptance_markers(body: str) -> tuple[list[tuple[int, str, str, str]], bool]:
    """Native checklist marker offsets/text/bullets, excluding fenced examples."""
    entries: list[tuple[int, str, str, str]] = []
    fence: tuple[str, int] | None = None
    offset = 0
    for raw in body.split("\n"):
        content = raw.rstrip("\r")
        line = content.lstrip(AC_WHITESPACE)
        start = offset + len(content) - len(line)
        offset += len(raw) + 1
        if line[:1] in ("`", "~"):
            marker = line[0]
            width = len(line) - len(line.lstrip(marker))
            if width >= 3:
                suffix = line[width:]
                if fence is not None:
                    if marker == fence[0] and width >= fence[1] and not suffix.strip(" \t"):
                        fence = None
                    continue
                if marker != "`" or "`" not in suffix:
                    fence = (marker, width)
                    continue
        if fence is not None or line[:1] not in ("-", "*", "+"):
            continue
        cursor = 1
        while cursor < len(line) and line[cursor] in AC_WHITESPACE:
            cursor += 1
        if line[cursor:cursor + 1] != "[" or line[cursor + 2:cursor + 3] != "]":
            continue
        marker = line[cursor + 1]
        if marker not in ("x", "X") and marker not in AC_WHITESPACE:
            continue
        entries.append((start + cursor + 1, marker, line[cursor + 3:].strip(AC_WHITESPACE), line[0]))
    return entries, fence is not None


def project_acceptance(body: str, checks: list[str], unchecks: list[str], additions: list[str]) -> str:
    """Mirror native br's byte-preserving check/uncheck/append plan before lint."""
    entries, open_fence = acceptance_markers(body)

    def resolve(values: list[str]) -> set[int]:
        selected: set[int] = set()
        for raw in values:
            value = raw.strip(AC_WHITESPACE)
            if not value:
                raise ValueError("acceptance selector must not be empty")
            pieces = [piece.strip(AC_WHITESPACE) for piece in value.split(",")]
            if all(piece and all("0" <= char <= "9" for char in piece) for piece in pieces):
                indexes = [int(piece) - 1 for piece in pieces]
                if any(index < 0 or index >= len(entries) for index in indexes):
                    raise ValueError("acceptance item number is out of range")
                selected.update(indexes)
                continue
            needle = value.lower()
            matches = [index for index, entry in enumerate(entries) if entry[2].lower() == needle]
            if len(matches) != 1:
                matches = [index for index, entry in enumerate(entries) if needle in entry[2].lower()]
            if len(matches) != 1:
                raise ValueError("acceptance text selector must match exactly one item")
            selected.add(matches[0])
        return selected

    checked = resolve(checks)
    unchecked = resolve(unchecks)
    if checked & unchecked:
        raise ValueError("acceptance item requested both checked and unchecked")
    if additions and open_fence:
        raise ValueError("cannot append acceptance inside an unclosed code fence")
    texts = [text.strip(AC_WHITESPACE) for text in additions]
    if any(not text or "\n" in text or "\r" in text for text in texts):
        raise ValueError("appended acceptance must be a nonempty single line")
    chunks: list[str] = []
    cursor = 0
    for index, (position, marker, _text, _bullet) in enumerate(entries):
        want = True if index in checked else False if index in unchecked else None
        if want is None or want == (marker in ("x", "X")):
            continue
        chunks.extend((body[cursor:position], "x" if want else " "))
        cursor = position + 1
    chunks.append(body[cursor:])
    projected = "".join(chunks)
    if not texts:
        return projected
    newline = "\r\n" if "\r\n" in projected else "\n"
    bullet = entries[-1][3] if entries else "-"
    head = projected.rstrip("\r\n") if projected.strip(AC_WHITESPACE) else ""
    tail = projected[len(head):] if head else ""
    appended = newline.join(f"{bullet} [ ] {text}" for text in texts)
    return head + (newline if head else "") + appended + tail


def prospective(
    live: dict, args: argparse.Namespace, project: str
) -> dict:
    bead = {
        "id": live["id"],
        "title": live.get("title") or "",
        "status": live.get("status") or "open",
        "priority": live.get("priority", 2),
        "created_at": live.get("created_at"),
        "assignee": live.get("assignee"),
        "issue_type": args.type or live.get("issue_type") or "task",
        "labels": list(live.get("labels") or []),
        "description": live.get("description") or "",
        "acceptance_criteria": live.get("acceptance_criteria") or "",
        "dependencies": [
            {
                "depends_on_id": dep.get("depends_on_id", dep.get("id")),
                "type": dep.get("type", dep.get("dependency_type")),
            }
            for dep in (live.get("dependencies") or [])
        ],
    }
    if args.title is not None:
        bead["title"] = args.title
    if args.description_file is not None:
        path = args.description_file
        if not os.path.isabs(path):
            path = os.path.join(project, path)
        try:
            with open(path, encoding="utf-8") as handle:
                bead["description"] = handle.read()
        except (OSError, UnicodeError) as exc:
            raise RuntimeError(f"cannot read description file: {exc}")
    elif args.description is not None:
        bead["description"] = args.description
    if args.acceptance is not None:
        if args.check_acceptance or args.uncheck_acceptance or args.add_acceptance:
            raise ValueError("acceptance replacement cannot be combined with in-place checklist edits")
        bead["acceptance_criteria"] = args.acceptance
    if args.check_acceptance or args.uncheck_acceptance or args.add_acceptance:
        bead["acceptance_criteria"] = project_acceptance(
            live.get("acceptance_criteria") or "", args.check_acceptance,
            args.uncheck_acceptance, args.add_acceptance)
    if args.set_labels is not None:
        bead["labels"] = split_csv([args.set_labels])
    else:
        bead["labels"].extend(split_csv(args.add_label))
        bead["labels"] = [label for label in bead["labels"] if label not in set(split_csv(args.remove_label))]
    return bead


def tracker_repo(project: str, db: str) -> str:
    """The repo whose tracker this update writes (see module docstring)."""
    if db:
        beads_dir = os.path.dirname(os.path.realpath(db))
        if os.path.basename(beads_dir) == ".beads":
            return os.path.dirname(beads_dir)
    here = os.path.realpath(project)
    for _ in range(here.count(os.sep) + 1):  # one step per path component
        if os.path.isdir(os.path.join(here, ".beads")):
            return here
        here = os.path.dirname(here)
    return os.path.realpath(project)


def _handoff_source(payload: str, project: str) -> tuple[str, str] | None:
    """Read only the DONE subject, not hashes or email addresses in its explanation."""
    def token(value: str) -> str:
        words = value[:65].partition(":")[0].split(maxsplit=1)
        return words[0] if words else ""

    def sha(value: str) -> bool:
        return 7 <= len(value) <= 64 and all(c in "0123456789abcdefABCDEF" for c in value)

    bare = token(payload)
    if sha(bare):
        return project, bare
    sources: list[tuple[str, str]] = []
    for index, character in enumerate(payload):
        if character != "@":
            continue
        candidate = token(payload[index + 1:index + 66])
        if sha(candidate):
            repo = payload[:index].strip()
            if Path(repo).is_absolute() and Path(repo).is_dir():
                sources.append((repo, candidate))
                if len(sources) > 1:
                    return None
    return sources[0] if sources else None

def _is_commit_sha(value: str) -> bool:
    return 7 <= len(value) <= 64 and all(
        character in "0123456789abcdefABCDEF" for character in value
    )


def _has_absolute_repo_sha(value: str) -> bool:
    subject = value.partition(":")[0]
    for index, character in enumerate(subject):
        if character != "@":
            continue
        candidate = subject[index + 1:index + 66].partition(":")[0].split(maxsplit=1)
        repo = subject[:index].strip()
        if candidate and _is_commit_sha(candidate[0]) and Path(repo).is_absolute():
            return True
    return False


def _field_commit_shas(text: str, field: str) -> Iterable[str]:
    lower = text.lower()
    offset = 0
    hexadecimal = "0123456789abcdefABCDEF"
    while offset < len(lower):
        index = lower.find(field, offset)
        if index < 0:
            return
        offset = index + len(field)
        before = lower[index - 1] if index else ""
        after_index = index + len(field)
        after = lower[after_index] if after_index < len(lower) else ""
        if before.isalnum() or before == "_" or after.isalnum() or after == "_":
            continue
        start = after_index
        while start < len(text) and text[start] in " \t":
            start += 1
        end = start
        while end < len(text) and text[end] in hexadecimal and end - start <= 64:
            end += 1
        candidate = text[start:end]
        if _is_commit_sha(candidate) and (end == len(text) or text[end] not in hexadecimal):
            yield candidate.lower()


def publication_citations(argv: list[str]) -> int:
    """Print repository/SHA pairs for the close guard's fail-closed publication check."""
    if len(argv) != 3 or argv[0] not in ("close", "update"):
        print("PUBLISH_CITATION_UNKNOWN incomplete citation request", file=sys.stderr)
        return 2
    subcommand, project_arg, text = argv
    project = os.path.realpath(project_arg)
    if len(text.encode("utf-8")) > 1024 * 1024:
        print("PUBLISH_CITATION_UNKNOWN transition comment exceeds 1 MiB", file=sys.stderr)
        return 2

    citations: list[tuple[str, str]] = []
    for line in text.splitlines():
        stripped = line.strip()
        is_done = stripped == "DONE" or stripped.startswith("DONE ")
        if is_done:
            payload = stripped[4:].strip()
            source = _handoff_source(payload, project)
            if source is not None:
                citations.append(source)
            else:
                subject = payload.partition(":")[0]
                words = subject.split()
                if words and _is_commit_sha(words[0]):
                    citations.append((project, words[0]))
                elif len(words) > 1 and _is_commit_sha(words[1]):
                    citations.append((project, words[1]))
                elif _has_absolute_repo_sha(subject) and subcommand == "close":
                    print("PUBLISH_CITATION_UNKNOWN DONE source repository is ambiguous or unreadable",
                          file=sys.stderr)
                    return 2
        else:
            source = _handoff_source(line, project)
            if source is not None:
                citations.append(source)
            elif _has_absolute_repo_sha(line) and subcommand == "close":
                print("PUBLISH_CITATION_UNKNOWN cited repository is ambiguous or unreadable",
                      file=sys.stderr)
                return 2
        citations.extend((project, sha) for field in ("export", "commit")
                         for sha in _field_commit_shas(line, field))

    ordered: dict[str, list[str]] = {}
    for repo, sha in citations:
        if "\t" in repo or "\n" in repo or "\r" in repo:
            print("PUBLISH_CITATION_UNKNOWN cited repository path has unsupported control characters",
                  file=sys.stderr)
            return 2
        values = ordered.setdefault(repo, [])
        if sha.lower() not in values:
            values.append(sha.lower())
    for repo, shas in ordered.items():
        for sha in shas:
            print(f"{repo}\t{sha}")
    return 0


def _commit_identity(repo: str, commit: object, cache: dict) -> str | None:
    """The repo's own commit object minus only the author's and committer's `<epoch> <tz>`; None when unresolvable.

    Fresh-gate judges tree, parents, author, committer identity, signatures and message. The commit
    gate builds its candidate with commit-tree when judging starts and git commit writes the landed
    commit when judging ends, so both timestamps differ once the gate spans a second (FULLHANDOFF1:
    a 139 s gate on e67c648bae); only those two stamps are dropped.
    """
    if (not isinstance(commit, str) or len(commit) not in (40, 64)
            or not set(commit) <= set("0123456789abcdef")):
        return None
    if commit not in cache:
        rc, body, _ = run(["git", "-C", repo, "cat-file", "-p", commit], repo, 10)
        identity = None
        headers, separator, message = body.partition("\n\n")
        lines = headers.split("\n")
        stamped = [i for i, line in enumerate(lines) if line.startswith(("author ", "committer "))]
        # A lossy decode could make distinct bytes compare equal, so it is never admitted.
        if (rc == 0 and separator and "\ufffd" not in body and lines[0].startswith("tree ")
                and sum(lines[i].startswith("author ") for i in stamped) == 1
                and sum(lines[i].startswith("committer ") for i in stamped) == 1):
            identity = ""
            for i in stamped:
                name, _, stamp = lines[i].rpartition("> ")
                if not name or len(stamp.split(" ")) != 2:
                    identity = None
                    break
                lines[i] = name + ">"
            if identity is not None:
                # TRAILBLANK1: git commit's message cleanup strips trailing blank lines that commit-tree (the
                # gate's candidate) keeps, so only those are dropped; every other message byte must match.
                identity = "\n".join(lines) + separator + message.rstrip("\n") + "\n"
        cache[commit] = identity
    return cache[commit]


def _fresh_green(repo: str, commit: str) -> bool:
    """A candidate row admits the landed commit only when the objects differ in committer time alone."""
    rc, directory, _ = run(["git", "-C", repo, "rev-parse", "--absolute-git-dir"], repo, 10)
    if rc != 0:
        return False
    ledger = Path(directory.strip()) / "omp-kit" / "fresh-gate-runs.jsonl"
    limit = 8 * 1024 * 1024
    try:
        descriptor = os.open(ledger, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
        with os.fdopen(descriptor, "rb") as handle:
            if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
                return False
            size = handle.seek(0, os.SEEK_END)
            start = max(0, size - limit)
            handle.seek(start)
            data = handle.read(limit)
        if start:
            data = data.partition(b"\n")[2]
        if data and not data.endswith(b"\n"):
            return False
        identities: dict = {}
        landed = None
        for line in reversed(data.splitlines()):
            row = json.loads(line)
            if not isinstance(row, dict):
                return False
            if row.get("commit") != commit:
                if landed is None:
                    landed = _commit_identity(repo, commit, identities) or ()
                if not landed or _commit_identity(repo, row.get("commit"), identities) != landed:
                    continue
            evidence = row.get("evidence")
            # EMPTYROW1: a passing gate pass that selected nothing (no declared files, no full-suite reuse) is no
            # evidence either way; land's second fresh-gate pass writes one after the complete row and used to shadow it.
            if (row.get("rc") == 0 and isinstance(evidence, dict) and evidence.get("complete") is not True
                    and not evidence.get("declared_files") and not evidence.get("full_suite")):
                continue
            return (row.get("version") == 2 and type(row.get("rc")) is int and row["rc"] == 0
                    and isinstance(evidence, dict) and evidence.get("complete") is True)
    except (OSError, ValueError, UnicodeError):
        return False
    return False

def _push_check_head_sha256(repo: str) -> str | None:
    """sha256 of the .omp/push-check blob at HEAD; None when absent or unreadable."""
    try:
        result = kitlib_run.run(["git", "-C", repo, "cat-file", "-p", "HEAD:.omp/push-check"],
                                cwd=repo, deadline_s=10, stdin=b"",
                                max_output_bytes=4 * 1024 * 1024 + 1024)
        if result.rc != 0 or result.timed_out or result.truncated:
            return None
        data = bytes(result.stdout)
        if len(data) > 4 * 1024 * 1024:
            return None
        return hashlib.sha256(data).hexdigest()
    except (OSError, ValueError):
        return None


def _push_check_green(repo: str, commit: str) -> bool:
    """HANDOFFPUSHCHECK1: a version-1 rc-0 row admits the DONE commit under the same
    _commit_identity rule _fresh_green uses, only when its check_sha256 equals the
    sha256 of .omp/push-check at HEAD (a changed check needs a fresh run)."""
    head = _push_check_head_sha256(repo)
    if not head:
        return False
    rc, directory, _ = run(["git", "-C", repo, "rev-parse", "--absolute-git-dir"], repo, 10)
    if rc != 0:
        return False
    ledger = Path(directory.strip()) / "omp-kit" / "push-check-runs.jsonl"
    limit = 8 * 1024 * 1024
    try:
        descriptor = os.open(ledger, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
        with os.fdopen(descriptor, "rb") as handle:
            if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
                return False
            size = handle.seek(0, os.SEEK_END)
            start = max(0, size - limit)
            handle.seek(start)
            data = handle.read(limit)
        if start:
            data = data.partition(b"\n")[2]
        if data and not data.endswith(b"\n"):
            return False
        identities: dict = {}
        landed = None
        for line in reversed(data.splitlines()):
            row = json.loads(line)
            if not isinstance(row, dict):
                return False
            if row.get("commit") != commit:
                if landed is None:
                    landed = _commit_identity(repo, commit, identities) or ()
                if not landed or _commit_identity(repo, row.get("commit"), identities) != landed:
                    continue
            return (row.get("version") == 1 and type(row.get("rc")) is int and row["rc"] == 0
                    and isinstance(row.get("check_sha256"), str) and row["check_sha256"] == head)
    except (OSError, ValueError, UnicodeError):
        return False
    return False


def handoff_gate(argv: list[str]) -> int:
    if len(argv) < 3 or argv[0] not in ("0", "1"):
        print("br-shim: HANDOFF_UNGATED incomplete admission request; "
              "identify the source checkout with: git rev-parse --show-toplevel", file=sys.stderr)
        return 4
    return _handoff_check(argv[0] == "1", argv[1:3], argv[3:])


def _handoff_kind(repo: str) -> str:
    if repo == os.path.realpath(Path.home() / ".claude"):
        return "storegate"
    rc, _, _ = run(["git", "-C", repo, "cat-file", "-e",
                    "HEAD:scripts/fresh-gate.sh"], repo, 10)
    return "companion" if rc == 0 else "unknown"


def _storegate_green(repo: str, commit: str) -> bool:
    """Consume only the native marker, with exactly the producer's current key."""
    hook = Path(repo) / ".githooks/hooks.d/pre-push/10-pre-push"
    metrics = Path.home() / "Developer/omp-kit-companion/scripts/suite-metrics.py"
    inputs = [
        ["git", "-C", repo, "rev-parse", "--absolute-git-dir"],
        ["git", "-C", repo, "rev-parse", "-q", "--verify", f"{commit}^{{tree}}"],
        ["git", "-C", repo, "rev-parse", "-q", "--verify", f"{commit}^"],
        ["git", "-C", repo, "hash-object", "--", str(hook)],
        ["python3", str(metrics), "runtime"],
    ]
    values = []
    for cmd in inputs:
        rc, out, _ = run(cmd, repo, 10)
        if rc != 0 or not out.strip():
            return False
        values.append(out.strip())
    directory, tree, parent, hook_id, runtime = values
    payload = f"storegate-v2\n{tree}\n{parent}\n{hook_id}\n{runtime}\n".encode()
    result = kitlib_run.run(["git", "-C", repo, "hash-object", "--stdin"],
                            cwd=repo, deadline_s=10, stdin=payload,
                            max_output_bytes=4096)
    if result.rc != 0 or result.timed_out or result.truncated:
        return False
    key = result.stdout.decode().strip()
    return bool(key) and (Path(directory) / "omp-kit/storegate-pass" / key).is_file()


def _handoff_remedy(repo: str, target: str) -> str:
    kind = _handoff_kind(repo)
    if kind == "storegate":
        command = "python3 .githooks/hooks.d/pre-push/storegate-verdict.py"
        if (Path(repo) / ".githooks/hooks.d/pre-push/storegate-verdict.py").is_file():
            return f"cd {shlex.quote(repo)} && {command} queue {shlex.quote(target)}"
    elif kind == "companion" and (Path(repo) / "scripts/fresh-gate.sh").is_file():
        return f"cd {shlex.quote(repo)} && sh scripts/fresh-gate.sh --commit {shlex.quote(target)}"
    if kind == "unknown":
        check_rc, _, _ = run(["git", "-C", repo, "cat-file", "-e", "HEAD:.omp/push-check"], repo, 10)
        if check_rc == 0:
            return f"cd {shlex.quote(repo)} && omp-kit push-check --commit {shlex.quote(target)}"
        return ("commit an executable .omp/push-check that runs the repo's checks, then run: "
                f"cd {shlex.quote(repo)} && omp-kit push-check --commit {shlex.quote(target)}")
    for hook in (".githooks/hooks.d/pre-push/10-pre-push", ".githooks/pre-push"):
        if (Path(repo) / hook).is_file():
            return (f"no supported GREEN observation; declared gate: "
                    f"cd {shlex.quote(repo)} && bash {shlex.quote(hook)}")
    return "no declared gate exists in this repository"


def _handoff_published(repo: str, commit: str) -> bool:
    """in_review means a non-author can verify it now, so the DONE source must already be on origin/main.

    A repository without an `origin` remote has nothing to publish to and is unchanged. Only the local
    remote-tracking ref is read, never the network; a push from another checkout leaves it stale until
    `git fetch origin main`, which the refusal names."""
    rc, _, _ = run(["git", "-C", repo, "remote", "get-url", "origin"], repo, 10)
    if rc != 0:
        return True
    return run(["git", "-C", repo, "merge-base", "--is-ancestor", commit, "refs/remotes/origin/main"], repo, 10)[0] == 0


def _handoff_claim(repo: str, subject: str, request: list[str]) -> int:
    repo = os.path.realpath(repo)
    commit = ""
    if subject:
        rc, out, _ = run(["git", "-C", repo, "rev-parse", "--verify", f"{subject}^{{commit}}"], repo, 10)
        if rc == 0:
            commit = out.strip()
    if commit and (_storegate_green(repo, commit)
                   if repo == os.path.realpath(Path.home() / ".claude")
                   else _fresh_green(repo, commit) or _push_check_green(repo, commit)):
        if _handoff_published(repo, commit):
            return 0
        print("br-shim: HANDOFF_UNGATED NOT_PUBLISHED the DONE source "
              f"{repo}@{commit} is not on origin/main; publish it (omp-kit land, or "
              "omp-kit land --exact-parent SHA), run git fetch origin main if it is already pushed, and name "
              "the published sha in the DONE line", file=sys.stderr)
        return 4
    target = commit or subject or "<sha>"
    remedy = _handoff_remedy(repo, target)
    print("br-shim: HANDOFF_UNGATED requires a complete GREEN observation for the exact DONE source "
          f"{repo}@{target}; run: {remedy}", file=sys.stderr)
    return 4


def _handoff_check(required: bool, texts: Iterable[str], request: list[str]) -> int:
    project = os.path.realpath(os.environ.get("BR_HANDOFF_PROJECT", os.getcwd()))
    inflight = list(texts)
    claims: list[tuple[str, str]] = []
    for text in inflight:
        for line in text.splitlines():
            line = line.strip()
            if line == "DONE" or line.startswith("DONE "):
                source = _handoff_source(line[4:].strip(), project)
                if source is None:
                    claims.append((project, ""))
                else:
                    claims.append(source)
    if not claims and not required:
        return 0
    if not claims:
        # No DONE line can never be admitted (there is no source sha to judge), so name the missing
        # line itself rather than a fresh-gate run that would not help (2026-11-12: four retries).
        print("br-shim: HANDOFF_UNGATED in_review needs a DONE line naming the exact source; add "
              f"--transition-comment 'DONE {project}@<sha> <what landed>' after the GREEN gate for that "
              f"sha ({_handoff_remedy(project, '<sha>')})", file=sys.stderr)
        return 4
    for repo, subject in claims:
        refusal = _handoff_claim(repo, subject, request)
        if refusal:
            return refusal
    return 0


def handoff_file(argv: list[str]) -> int:
    """Validate and dispatch the same private file snapshot, including native -f -."""
    try:
        if len(argv) < 7 or argv[1] not in ("", "-f", "--file="):
            raise ValueError("incomplete file admission request")
        index = int(argv[0])
        command = argv[5:]
        if not 1 <= index < len(command):
            raise ValueError("invalid file argument position")
        if argv[2] == "-" and sys.stdin.isatty():
            raise ValueError("file '-' requires piped stdin, not an interactive terminal")
        with owned_tmp("br-handoff-comment") as directory:
            snapshot = Path(directory) / "comment"
            source = nullcontext(sys.stdin.buffer) if argv[2] == "-" else open(argv[2], "rb")
            with source as reader, snapshot.open("wb") as writer:
                shutil.copyfileobj(reader, writer)
            with snapshot.open(encoding="utf-8") as lines:
                refusal = _handoff_check(False, chain(argv[3:5], lines), command[1:])
            if refusal:
                return refusal
            command[index] = argv[1] + str(snapshot)
            rc, out, err = run(command, os.getcwd())
            sys.stdout.write(out)
            sys.stderr.write(err)
            return rc
    except (OSError, UnicodeError, ValueError) as error:
        print(f"br-shim: HANDOFF_UNGATED comment input could not be verified: {error}; "
              "identify the source checkout with: git rev-parse --show-toplevel", file=sys.stderr)
        return 4


# PARENTBLOCK1 (ompkit-rc-epic-land-fix-release-dogfood-rz5.134): `br dep add P C` with the default blocks type, where
# C is a parent-child descendant of P, parent-blocks every child of P and drops them from br ready. Measured: jev
# 2026-10-13 (54 edges in four waves); omp-kit 2026-11-01 (54 then 51 of ~60 release-train children hidden, four times).
DEP_VALUE_FLAGS = {"-t", "--type", "--metadata", "--db", "--actor", "--lock-timeout"}
PARENT_WALK_LIMIT = 8


def _dep_add_args(argv: list[str]) -> tuple[str, str, str, str] | None:
    """(issue, depends_on, type, db) from a br argv holding `dep add`, or None when it is not one."""
    words: list[str] = []
    dep_type, db, i = "blocks", "", 0
    while i < len(argv):
        arg = argv[i]
        if arg in DEP_VALUE_FLAGS and i + 1 < len(argv):
            if arg in ("-t", "--type"):
                dep_type = argv[i + 1]
            elif arg == "--db":
                db = argv[i + 1]
            i += 2
            continue
        if arg.startswith("--type="):
            dep_type = arg.split("=", 1)[1]
        elif arg.startswith("--db="):
            db = arg.split("=", 1)[1]
        elif not arg.startswith("-"):
            words.append(arg)
        i += 1
    if words[:2] != ["dep", "add"] or len(words) < 4:
        return None
    return words[2], words[3], dep_type, db


def dep_parent_gate(argv: list[str]) -> int:
    """Refuse a blocks edge from a bead onto one of its own parent-child descendants; 0 admits."""
    if not argv:
        return 0
    real, rest = argv[0], argv[1:]
    parsed = _dep_add_args(rest)
    if parsed is None:
        return 0
    issue, depends_on, dep_type, db = parsed
    if dep_type != "blocks" or issue == depends_on:
        return 0
    project = os.environ.get("BR_UPDATE_PROJECT", os.getcwd())
    chain, current = [depends_on], depends_on
    try:
        for _ in range(PARENT_WALK_LIMIT):
            record = show_bead(real, project, db, current)
            parents = [edge.get("id") for edge in record.get("dependencies") or []
                       if isinstance(edge, dict) and edge.get("dependency_type") == "parent-child"]
            if not parents or not isinstance(parents[0], str):
                return 0
            current = parents[0]
            chain.append(current)
            if current == issue:
                print(f"br-shim: PARENT_CHILD_BLOCKS refused: {depends_on} descends from {issue} by parent-child "
                      f"({' -> '.join(reversed(chain))}). A blocks edge from {issue} onto it parent-blocks every child "
                      f"of {issue} and drops them from br ready (rz5.134). {issue} already stays open while a child is "
                      f"open; give {depends_on} its goal path through a release train or a bead on that path instead.",
                      file=sys.stderr)
                return 4
    except RuntimeError as exc:
        print(f"br-shim: PARENT_BLOCK_UNVERIFIED {exc}; passing through", file=sys.stderr)
    return 0


PLAN_GATE_JS = r"""
const r = JSON.parse(process.env.OMP_KIT_PLAN_GATE_REQUEST || "{}");
const fail = (code, e) => console.log(JSON.stringify({ configured: true, ok: false, reasons: [code],
	detail: `plan gate refused: reasons: ${code} (${String(e)})` }));
const { loadPlanningScoreConfig, loadRepoPlanConfig } = await import(r.score);
const { evaluatePlanGate } = await import(r.gate);
let cfg;
try { cfg = loadRepoPlanConfig(r.repo, r.home); } catch (e) { fail("PLAN_CONFIG_INVALID", e); process.exit(0); }
if (cfg === null) console.log(JSON.stringify({ configured: false, ok: true, reasons: [], detail: "" }));
else {
	let tuning;
	try { tuning = loadPlanningScoreConfig(r.kitRoot, r.repo, r.home).tuning; } catch (e) { fail("SCORER_UNAVAILABLE", e); process.exit(0); }
	const e = evaluatePlanGate({ repoRoot: r.repo, mission: cfg.mission, planPath: cfg.planPath,
		beadExternalRef: r.externalRef, beadId: r.beadId, seat: r.seat, tuning });
	console.log(JSON.stringify({ configured: true, ok: e.ok, reasons: e.reasons, detail: e.detail }));
}
"""
PLAN_GATE_REMEDY = {
    ("VERDICT_MISSING", "VERDICT_INVALID", "SCORER_UNAVAILABLE", "STALE_GRAPH"): "record a current PASS grade: `omp-kit planning score --repo PATH --record`",
    ("REVIEW_MISSING", "REVIEW_STALE"): "record a current non-author slice review bound to this plan revision and bead",
    ("REVIEW_SELF_ADMIT", "REVIEW_SELF_REVIEW"): "record the review from a seat distinct from the plan author and admitting actor",
    ("SLICE_UNRESOLVED", "PLAN_UNREADABLE", "PLAN_CONFIG_INVALID"): "bind external_ref to <mission>:<slug> of a parsed plan slice and fix .omp/plan.toml",
}


def plan_claim_refusal(live: dict, args: argparse.Namespace, project: str) -> list[str]:
    """Read-only plan readiness at build custody: same evaluatePlanGate contract as build."""
    if not os.path.exists(os.path.join(project, ".omp", "plan.toml")):
        return []
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    release = os.path.join(root, "bin", "omp-kit")
    bun = os.environ.get("OMP_KIT_BUN") or shutil.which("bun")
    runner = release if os.path.isfile(release) and os.access(release, os.X_OK) else bun
    if not runner:
        return ["plan gate refused: reasons: SCORER_UNAVAILABLE (no bun runner); install bun or omp-kit, then retry"]
    argv, extra = [runner, "--eval", PLAN_GATE_JS], ({"BUN_BE_BUN": "1"} if runner == release else {})
    request = {"gate": os.path.join(root, "src", "plan-gate.ts"), "score": os.path.join(root, "src", "planning-score.ts"),
               "repo": os.path.abspath(project), "kitRoot": root, "home": os.environ.get("HOME", ""),
               "beadId": live.get("id"), "externalRef": live.get("external_ref"), "seat": args.actor or os.environ.get("AGENT_NAME", "")}
    env = {**os.environ, **extra, "OMP_KIT_PLAN_GATE_REQUEST": json.dumps(request)}
    try: result = kitlib_run.run(argv, deadline_s=30, stdin=b"", cwd=os.path.abspath(project),
                                 env=env, max_output_bytes=4 << 20)
    except OSError as exc:
        return [f"plan gate refused: reasons: PLAN_GATE_UNVERIFIED ({exc}); verify bun, then retry"]
    if result.rc == 0 and not result.timed_out and not result.truncated:
        try: doc = json.loads(result.stdout)
        except ValueError: doc = None
        if isinstance(doc, dict) and "ok" in doc:
            if doc.get("configured") is False or doc.get("ok") is True:
                return []
            reasons = [str(r) for r in doc.get("reasons") or []]
            detail = str(doc.get("detail") or f"plan gate refused: reasons: {','.join(reasons)}")
            remedy = next((text for keys, text in PLAN_GATE_REMEDY.items() if set(keys) & set(reasons)), "record current plan grade and slice review, then retry")
            return [f"{detail}; remedy: {remedy}; nothing was claimed"]
    tail = result.stderr.decode("utf-8", "replace").strip()[:200] or f"rc {result.rc}"
    return [f"plan gate refused: reasons: PLAN_GATE_UNVERIFIED ({tail}); verify the plan files, then retry"]


def main(argv: list[str]) -> int:
    if argv[:1] == ["dep-parent"]:
        return dep_parent_gate(argv[1:])
    if argv[:1] == ["handoff"]:
        return handoff_gate(argv[1:])
    if argv[:1] == ["handoff-file"]:
        return handoff_file(argv[1:])
    if argv[:1] == ["publication-citations"]:
        return publication_citations(argv[1:])
    real = os.environ.get("BR_UPDATE_REAL", "br")
    project = os.environ.get("BR_UPDATE_PROJECT", os.getcwd())
    db = os.environ.get("BR_UPDATE_DB", "")
    args = parse_update(argv)
    if args.subcommand != "update" or not args.bead_id:
        return 0
    # Claim and review keep their existing replay gate. An explicit in_progress
    # update enters that gate only when it actually moves a bead into active work.
    claim_gate = args.claim or args.status == "in_review"
    activating = args.status == "in_progress"
    # PRIORART1 (ompkit-dpbsq): a claim, including --status in_progress, needs the five prior-art lines.
    prior_gate = args.claim or activating
    replay_only = os.environ.get("BR_UPDATE_REPLAYABLE_ONLY") == "1"
    full = not replay_only and has_content_flags(args)
    acceptance_changed = args.acceptance is not None or bool(args.add_acceptance)
    if not (full or claim_gate or prior_gate):
        return 0
    if acceptance_changed:
        here = os.path.dirname(os.path.abspath(__file__))
        if here not in sys.path:
            sys.path.insert(0, here)
        from acceptance_shape import acceptance_shape_refusal
        try: live = show_bead(real, project, db, args.bead_id); refusal = acceptance_shape_refusal(prospective(live, args, project).get("acceptance_criteria") or "")
        except Exception as exc: print(f"br-shim: LINT_GATE_UNVERIFIED {exc}", file=sys.stderr); return 3
        if refusal: print(f"br-shim: LINT_REFUSED ACCSHAPE1: {refusal}", file=sys.stderr); return 4
    here = os.path.dirname(os.path.abspath(__file__))
    if here not in sys.path:
        sys.path.insert(0, here)
    failures: list[str] = []
    replay_notices: list[str] = []
    claim_refusal: list[str] = []
    prior_refusal: list[str] = []
    plan_refusal: list[str] = []
    repair_base = None
    admission = None
    try:
        from bead_lint import (BoxGrammarUnavailable, lint_bead_failures, outcome_prose_claim_refusal,
                               pitfalls_legacy, priorart_failure, replayable_claim_refusal,
                               replayable_findings)
        import ac_phase
        live = show_bead(real, project, db, args.bead_id)
        bead = prospective(live, args, project)
        authoring = (full and live.get("status") == "open" and args.status is None
                     and not args.claim and not args.unknown and args.type is None
                     and args.description_file is None
                     and not (args.check_acceptance or args.uncheck_acceptance))
        if prior_gate:
            prior_refusal = priorart_failure(bead)
            plan_refusal = plan_claim_refusal(live, args, project)
        if claim_gate or (activating and live.get("status") != "in_progress"):
            try:
                claim_refusal = replayable_claim_refusal(bead, repo=tracker_repo(project, db))
                # OUTCOMEGRAMMAR1 (ompkit-hybr0): prose after `-> rc N` reads as literal output to verify, so
                # a claim refuses it until the box names a rc, `and prints <text>` or `and contains <text>`.
                claim_refusal += outcome_prose_claim_refusal(bead)
            except BoxGrammarUnavailable as exc:
                if activating:
                    print(f"br-shim: REPLAYABLE_GATE_UNVERIFIED {exc}; explicit in_progress refused",
                          file=sys.stderr)
                    return 4
                replay_notices.append(f"REPLAYABLE_UNVERIFIED {exc}")
        if full:
            rows = tracker_rows(real, project, db)
            byid = {row["id"] for row in rows} | {bead["id"]}
            failures = lint_bead_failures(bead, byid)
            # BEADPITFALL1: a pre-cutover build bead without Pitfalls is reported, never refused.
            for line in pitfalls_legacy(bead):
                print(f"br-update-lint: {line}", file=sys.stderr)
        if full or ((claim_gate or activating) and acceptance_changed):
            try:
                replay_failures, notices = replayable_findings(bead, live.get("acceptance_criteria") or "",
                    authoring=authoring, repo=tracker_repo(project, db))
                failures.extend(replay_failures)
                # On an edit that didn't touch acceptance, keep unrelated legacy findings quiet; the outcome
                # grammar notice still rides an open bead's own edit so the prose box stays visible.
                replay_notices.extend(notice for notice in notices
                                      if acceptance_changed
                                      or notice.startswith(("ASSERTION_LIKE_SUFFIX ", "OUTCOME_PROSE_LEGACY ")))
            except BoxGrammarUnavailable as exc:
                if activating:
                    print(f"br-shim: REPLAYABLE_GATE_UNVERIFIED {exc}; explicit in_progress refused",
                          file=sys.stderr)
                    return 4
                replay_notices.append(f"REPLAYABLE_UNVERIFIED {exc}")
        if full:
            failures.sort()
            stored = prospective(live, parse_update([]), project)
            repair_base = lint_bead_failures(stored, byid) if failures and args.status is None and not args.claim else None
            if repair_base is not None and acceptance_changed: repair_base += replayable_findings(stored, None, authoring=False)[0]
            admission = (ac_phase.in_review_admission(bead)
                if args.status == "in_review" else None)
    except Exception as exc:  # the shim refuses unverified activation; other probes keep their contract
        print(f"br-shim: LINT_GATE_UNVERIFIED {exc}", file=sys.stderr)
        return 3
    for notice in replay_notices:
        print(f"br-shim: {notice}", file=sys.stderr)
    details: list[str] = []
    if claim_refusal:
        failures.insert(0, "REFUSED_NOT_REPLAYABLE")
        move = "claimed" if args.claim else f"moved to {args.status}"
        details.append(
            f"br-shim: REFUSED_NOT_REPLAYABLE {bead['id']}: omp-kit verify cannot replay this "
            f"bead's acceptance, so it cannot be {move} until each box below is rewritten in the "
            f"verify grammar (keep every obligation word for word; J-2026-10-29-22), then retry")
        details.extend(f"br-shim: REFUSED_NOT_REPLAYABLE {line}" for line in claim_refusal)
    if prior_refusal:
        failures.insert(0, "REFUSED_NO_PRIOR_ART")
        details.extend(f"br-shim: REFUSED_NO_PRIOR_ART {line}" for line in prior_refusal)
    if plan_refusal:
        failures.insert(0, "REFUSED_PLAN_GATE")
        details.extend(f"br-shim: REFUSED_PLAN_GATE {line}" for line in plan_refusal)
    if admission is not None:
        if admission["notice"]:
            print(f"br-shim: {admission['notice']}", file=sys.stderr)
        lint_tagged = any(f.startswith("l-ac-phase:") for f in failures)
        for code, detail in admission["refusals"]:
            # check l already names untagged/multi items for enforced beads.
            if lint_tagged and code in ("AC_PHASE_UNTAGGED", "AC_PHASE_MULTI"):
                continue
            failures.append(code)
            details.append(f"br-shim: {code} {detail}")
    if failures and repair_base is not None:
        strict = failures + (replayable_findings(bead, None, authoring=False)[0] if acceptance_changed else [])
        after = {f.split(":", 1)[0] for f in strict}
        before = {f.split(":", 1)[0] for f in repair_base}
        if after < before:
            print(f"br-shim: LINT_REPAIR_ADMITTED {bead['id']}: this edit clears "
                  f"{','.join(sorted(before - after))} and adds no failure; still failing "
                  f"{','.join(sorted(after))}, so a claim or review move stays refused until those pass",
                  file=sys.stderr)
            return 0
    if failures:
        print(f"br-shim: LINT_REFUSED {','.join(failures)}: this edit "
              f"would leave {bead['id']} failing bead-lint or in_review "
              f"admission; fix the named checks and retry", file=sys.stderr)
        for line in details:
            print(line, file=sys.stderr)
        return 4
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

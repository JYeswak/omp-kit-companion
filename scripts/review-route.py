#!/usr/bin/env python3
"""review-route.py -- REVIEWROUTE1 (ompkit-uikz9).

After a bead successfully enters in_review, assign a named non-author
reviewer of the same project and wake it with the exact verify command.

The project roster binds each eligible name to a Tern block. Select a
same-project seat other than the author or implementer, preferring another
model family, then least in_review load and seat name. Only the native send
receipt proves the wake. Record an undelivered wake as PENDING without
blocking or undoing the handoff.

Process spawns go through kitlib_run.run; no temp dirs are needed.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import kitlib_run

DONE_RE = re.compile(r"DONE\s+(\S+?)@([0-9a-f]{7,40})(?::|\s|$)")


def run(cmd: list[str], cwd: str, timeout: int = 60) -> tuple[int, str, str]:
    result = kitlib_run.run(
        cmd, cwd=cwd, deadline_s=timeout, stdin=b"", max_output_bytes=4 * 1024 * 1024
    )
    out = result.stdout.decode("utf-8", "replace") if result.stdout else ""
    err = result.stderr.decode("utf-8", "replace") if result.stderr else ""
    return result.rc if result.rc is not None else 3, out, err


def show_bead(real_br: str, db: str, bead_id: str, cwd: str) -> dict:
    rc, out, err = run([real_br, "--db", db, "show", bead_id, "--json"], cwd)
    if rc != 0:
        raise RuntimeError(f"br show {bead_id} rc={rc}: {err.strip()[:200]}")
    data = json.loads(out)
    if isinstance(data, list):
        data = data[0] if data else {}
    if not isinstance(data, dict):
        raise RuntimeError(f"br show {bead_id} returned no bead")
    return data


def in_review_loads(real_br: str, db: str, cwd: str) -> dict[str, int]:
    try:
        rc, out, _ = run(
            [real_br, "--db", db, "list", "--status", "in_review", "--json"], cwd
        )
        if rc != 0:
            return {}
        data = json.loads(out)
        rows = data.get("issues", data) if isinstance(data, dict) else data
        loads: dict[str, int] = {}
        for row in rows or []:
            name = row.get("assignee") if isinstance(row, dict) else None
            if name:
                loads[name] = loads.get(name, 0) + 1
        return loads
    except Exception:
        return {}


def registered_panes(seats: dict[str, dict]) -> dict[str, str]:
    claims: dict[str, str] = {}
    for name, seat in seats.items():
        block = seat.get("block") if isinstance(seat, dict) else None
        if type(block) not in (int, str):
            continue
        token = str(block).removeprefix("tern:")
        if token.isascii() and token.isdecimal() and not token.startswith("0"):
            claims[name] = f"tern:{token}"
    counts = Counter(claims.values())
    return {
        name: pane for name, pane in claims.items()
        if counts[pane] == 1 and not seats[name].get("stopped")
    }


def family_of(model: str) -> str:
    return model.split("/")[0] if "/" in model else (model or "unknown")


def pick_reviewer(
    seats: dict[str, dict],
    author: str,
    implementer: str,
    registered: dict[str, str],
    loads: dict[str, int],
    implementer_family: str,
) -> str | None:
    eligible = [
        name
        for name in seats
        if name in registered and name != author and name != implementer
    ]
    if not eligible:
        return None
    foreign_family = [
        name
        for name in eligible
        if family_of(str((seats[name] or {}).get("model", ""))) != implementer_family
    ]
    pool = foreign_family or eligible
    return sorted(pool, key=lambda n: (loads.get(n, 0), n))[0]


def resolve_session(
    fleet_watch_path: str, tracker_project: str
) -> tuple[str, str] | None:
    try:
        with open(fleet_watch_path) as fh:
            data = json.load(fh)
    except Exception:
        return None
    sessions = data.get("sessions", [])
    if isinstance(sessions, dict):
        sessions = sessions.values()
    for entry in sessions or []:
        if isinstance(entry, dict) and entry.get("repo") == tracker_project:
            name = entry.get("session")
            if name:
                return name, entry.get("repo", tracker_project)
    return None


def verify_command(bead_id: str, sha: str, code_repo: str, seat: str, fam: str) -> str:
    return (
        f"omp-kit verify {bead_id} --export {sha} --project {code_repo} "
        f"--actor {seat} --family {fam}"
    )


def wake_error(
    session: str, target: str, pane: str | None, message: str, project: str
) -> str | None:
    prefix = f"REVIEW_WAKE_UNDELIVERED target={target} code="
    if pane is None:
        return prefix + "NO_SEAT: no unique active Tern block in the project roster"
    try:
        rc, out, err = run(
            ["omp-kit", "send", session, pane, message, "--no-bead-reason",
             "review-route", "--until-delivered", "15", "--json"],
            project, timeout=30,
        )
    except OSError as exc:
        return prefix + f"NATIVE_START_FAILED: {str(exc)[:160]}"
    try:
        receipt = json.loads(out)
    except json.JSONDecodeError:
        return prefix + f"NATIVE_RECEIPT_UNAVAILABLE: rc={rc} {err.strip()[:160]}".rstrip()
    if not isinstance(receipt, dict) or not isinstance(receipt.get("data"), dict):
        return prefix + "NATIVE_RECEIPT_INVALID"
    data = receipt["data"]
    if (
        rc == 0 and receipt.get("ok") is True and data.get("overall") == "OK"
        and data.get("status") in ("OK", "DELIVERED") and data.get("pane") == pane
    ):
        return None
    errors = receipt.get("errors")
    error = errors[0] if isinstance(errors, list) and errors and isinstance(errors[0], dict) else {}
    code = data.get("tern_code") or error.get("code") or "NATIVE_RECEIPT_INVALID"
    detail = data.get("detail") or error.get("message") or ""
    return prefix + code + (f": {detail[:160]}" if detail else "")


def cmd_route(args: argparse.Namespace) -> int:
    tracker = args.project or os.getcwd()
    actor = args.actor or os.environ.get("AGENT_NAME", "")
    tcomment = "\n".join(
        part
        for part in [args.tcomment, args.treason, os.environ.get("BR_ROUTE_TCOMMENT", "")]
        if part
    )
    real_br = args.real_br or os.environ.get("BR_ROUTE_REAL_BR", "br")

    def pending(reason: str) -> int:
        msg = f"REVIEWROUTE PENDING {args.bead}: {reason}"
        try:
            rc, _, err = run(
                [real_br, "--db", args.db, "comments", "add", args.bead,
                 "-m", msg, "--actor", actor],
                tracker,
            )
            if rc != 0:
                print(f"review-route: pending record refused: {err.strip()[:160]}", file=sys.stderr)
        except Exception as exc:
            print(f"review-route: pending record also failed: {exc}", file=sys.stderr)
        print(msg)
        return 0

    try:
        bead = show_bead(real_br, args.db, args.bead, tracker)
        author = str(bead.get("created_by") or "")
        implementer = str(bead.get("assignee") or actor)
        match = DONE_RE.search(tcomment)
        if not match:
            return pending("no DONE <repo>@<sha> citation on the transition")
        code_repo, sha = match.group(1), match.group(2)
        resolved = resolve_session(args.fleet_watch, tracker)
        session_name = args.session or (resolved[0] if resolved else None)
        if not isinstance(session_name, str) or not session_name:
            return pending("roster session unresolvable, no candidate seats")
        try:
            with open(args.roster) as fh:
                roster = json.load(fh)
            session = roster.get("sessions", {}).get(session_name, {})
            seats = session.get("seats", {})
            director = session.get("director", "")
        except Exception:
            seats, director = {}, ""
        if not seats:
            return pending("roster session unresolvable, no candidate seats")
        registered = registered_panes(seats)
        impl_family = family_of(str((seats.get(implementer) or {}).get("model", "")))
        reviewer = pick_reviewer(
            seats, author, implementer, registered, in_review_loads(
                real_br, args.db, tracker), impl_family,
        )
        if reviewer is None:
            observer = args.observer or director or "observer"
            note = (
                f"no eligible registered non-author seat; implementer={implementer} "
                f"author={author}"
            )
            error = wake_error(
                session_name, observer, registered.get(observer),
                f"REVIEWROUTE PENDING {args.bead}: {note}", tracker,
            )
            return pending(f"{error}; {note}" if error else f"{note}; routed to observer {observer}")
        fam = family_of(str((seats[reviewer] or {}).get("model", "")))
        command = verify_command(args.bead, sha, code_repo, reviewer, fam)
        msg = f"REVIEWROUTE {reviewer}: {command}"
        rc, _, err = run(
            [real_br, "--db", args.db, "comments", "add", args.bead,
             "-m", msg, "--actor", actor],
            tracker,
        )
        if rc != 0:
            return pending(f"reviewer record refused: {err.strip()[:160]}")
        error = wake_error(session_name, reviewer, registered[reviewer], f"{reviewer}: {command}", tracker)
        if error:
            return pending(error)
        print(msg)
        return 0
    except Exception as exc:
        print(f"review-route: {exc}", file=sys.stderr)
        return pending(str(exc)[:200])


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="review-route.py")
    sub = parser.add_subparsers(dest="verb", required=True)
    route = sub.add_parser("route")
    route.add_argument("--bead", required=True)
    route.add_argument("--db", default=".beads/beads.db")
    route.add_argument("--project", default="")
    route.add_argument("--actor", default="")
    route.add_argument("--tcomment", default="")
    route.add_argument("--treason", default="")
    route.add_argument("--real-br", default="")
    route.add_argument("--session", default=os.environ.get("REVIEW_ROUTE_SESSION", ""))
    route.add_argument("--observer", default=os.environ.get("REVIEW_ROUTE_OBSERVER", ""))
    route.add_argument(
        "--roster",
        default=os.environ.get(
            "OMP_KIT_FLEET_ROSTER",
            str(
                Path.home()
                / ".claude"
                / "skills"
                / "omp-kit-orchestration"
                / "fleet-roster.json"
            ),
        ),
    )
    route.add_argument(
        "--fleet-watch",
        default=os.environ.get(
            "OMP_KIT_FLEET_WATCH_CONFIG",
            str(Path.home() / ".config" / "omp-kit" / "fleet-watch.json"),
        ),
    )
    args = parser.parse_args(argv)
    if args.verb == "route":
        return cmd_route(args)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

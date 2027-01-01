#!/usr/bin/env python3
"""Durable exact tree+role qualification intents for autocut (AUTOCUTENTRY1).

record ROOT TREE ROLE SHA -> NEW id | EXISTING id sha state | BLOCKED ... | BLOCKED_REQUEST sha
mark ROOT id STATE       -> OK | MISSING (STATE is DISPATCHED, FAILED or DONE)
queue ROOT SHA           -> QUEUED | ABSENT | MISSING | UNAVAILABLE
"""
from __future__ import annotations
from contextlib import closing
import re
import sqlite3
import sys
import time
from pathlib import Path
from kitlib_run import run

INTENTS_SCHEMA = """
CREATE TABLE IF NOT EXISTS intents (
    id INTEGER PRIMARY KEY, tree TEXT NOT NULL, role TEXT NOT NULL, sha TEXT NOT NULL,
    created INTEGER NOT NULL, state TEXT NOT NULL CHECK (state IN ('OPEN', 'DISPATCHED', 'DONE', 'FAILED')),
    UNIQUE (tree, role)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_intent ON intents(role) WHERE state IN ('OPEN', 'DISPATCHED');
"""
TREE = re.compile(r"^(?:[0-9a-f]{40}|[0-9a-f]{64})$")
OID = re.compile(r"^(?:[0-9a-f]{40}|[0-9a-f]{64})$")


def state_dir(root: Path) -> Path:
    result = run(["git", "-C", str(root), "rev-parse", "--path-format=absolute", "--git-common-dir"],
                 deadline_s=30, max_output_bytes=1 << 20)
    if result.rc != 0 or result.timed_out or result.truncated:
        raise SystemExit("qualification-intent: cannot resolve the repository state directory")
    directory = Path(result.stdout.decode().strip()) / "omp-kit" / "release-qualification"
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    return directory


def requests_done(root: Path) -> set[str]:
    path = state_dir(root) / "requests-v1.sqlite3"
    if not path.exists():
        return set()
    try:
        with closing(sqlite3.connect(path, timeout=5)) as db:
            return {row[0] for row in db.execute("SELECT sha FROM requests WHERE done=1")}
    except sqlite3.Error:
        return set()


def requests_open(root: Path) -> list[str]:
    path = state_dir(root) / "requests-v1.sqlite3"
    if not path.exists():
        return []
    with closing(sqlite3.connect(path, timeout=5)) as db:
        return [row[0] for row in db.execute("SELECT sha FROM requests WHERE done=0 ORDER BY id")]


def queue_state(root: Path, sha: str) -> str:
    if not OID.fullmatch(sha):
        return "UNAVAILABLE"
    path = state_dir(root) / "requests-v1.sqlite3"
    if not path.exists():
        return "MISSING"
    try:
        with closing(sqlite3.connect(path, timeout=5)) as db:
            return "QUEUED" if db.execute("SELECT 1 FROM requests WHERE sha=?", (sha,)).fetchone() is not None else "ABSENT"
    except sqlite3.Error:
        return "UNAVAILABLE"


def record(root: Path, tree: str, role: str, sha: str) -> int:
    if not TREE.fullmatch(tree):
        raise SystemExit("qualification-intent: invalid tree")
    if role not in ("base", "main"):
        raise SystemExit("qualification-intent: invalid role")
    if not OID.fullmatch(sha):
        raise SystemExit("qualification-intent: invalid sha")
    done = requests_done(root)
    try:
        open_requests = requests_open(root)
    except sqlite3.Error:
        print("UNAVAILABLE open-requests")
        return 2
    with closing(sqlite3.connect(state_dir(root) / "intents-v1.sqlite3", timeout=5)) as db:
        db.executescript(INTENTS_SCHEMA)
        with db:
            db.execute("BEGIN IMMEDIATE")
            for finished_sha in done:
                db.execute("UPDATE intents SET state='DONE' WHERE state != 'DONE' AND sha=?", (finished_sha,))
            existing = db.execute("SELECT id, sha, state FROM intents WHERE tree=? AND role=?", (tree, role)).fetchone()
            if existing is not None:
                ident, existing_sha, existing_state = existing
                if existing_state == "DONE":
                    print(f"EXISTING {ident} {existing_sha} DONE")
                    return 0
                if existing_sha in done:
                    db.execute("UPDATE intents SET state='DONE' WHERE id=?", (ident,))
                    print(f"EXISTING {ident} {existing_sha} DONE")
                    return 0
                if existing_sha in open_requests:
                    if existing_state != "DISPATCHED":
                        db.execute("UPDATE intents SET state='DISPATCHED' WHERE id=?", (ident,))
                    print(f"EXISTING {ident} {existing_sha} DISPATCHED")
                    return 0
                if open_requests and open_requests[0] != existing_sha:
                    print(f"BLOCKED_REQUEST {open_requests[0]}")
                    return 0
                print(f"EXISTING {ident} {existing_sha} {existing_state}")
                return 0
            opened = db.execute(
                "SELECT id, sha, tree, state FROM intents WHERE role=? AND state IN ('OPEN', 'DISPATCHED') ORDER BY id LIMIT 1",
                (role,)).fetchone()
            if opened is not None:
                print(f"BLOCKED {opened[0]} {opened[1]} {opened[2]} {opened[3]}")
                return 0
            if open_requests:
                if open_requests[0] == sha:
                    cursor = db.execute(
                        "INSERT INTO intents(tree, role, sha, created, state) VALUES (?, ?, ?, ?, 'DISPATCHED')",
                        (tree, role, sha, int(time.time())))
                    print(f"EXISTING {cursor.lastrowid} {sha} DISPATCHED")
                    return 0
                print(f"BLOCKED_REQUEST {open_requests[0]}")
                return 0
            cursor = db.execute("INSERT INTO intents(tree, role, sha, created, state) VALUES (?, ?, ?, ?, 'OPEN')",
                                (tree, role, sha, int(time.time())))
            print(f"NEW {cursor.lastrowid}")
            return 0


def mark(root: Path, ident: str, state_value: str) -> int:
    if not ident.isdigit() or state_value not in ("DISPATCHED", "FAILED", "DONE"):
        raise SystemExit("qualification-intent: invalid mark")
    with closing(sqlite3.connect(state_dir(root) / "intents-v1.sqlite3", timeout=5)) as db:
        db.executescript(INTENTS_SCHEMA)
        with db:
            db.execute("BEGIN IMMEDIATE")
            cursor = db.execute("UPDATE intents SET state=? WHERE id=?", (state_value, int(ident)))
            print("OK" if cursor.rowcount else "MISSING")
    return 0


def main(argv: list[str]) -> int:
    if len(argv) == 5 and argv[0] == "record":
        return record(Path(argv[1]).resolve(), argv[2], argv[3], argv[4])
    if len(argv) == 4 and argv[0] == "mark":
        return mark(Path(argv[1]).resolve(), argv[2], argv[3])
    if len(argv) == 3 and argv[0] == "queue":
        print(queue_state(Path(argv[1]).resolve(), argv[2]))
        return 0
    raise SystemExit(__doc__)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

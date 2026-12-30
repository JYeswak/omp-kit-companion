#!/usr/bin/env python3
"""Reconcile hosted first-parent main into durable qualification requests.

Usage: release-verdict-start.py ROOT {SHA [PREVIOUS_MAIN [LAND_OWNER]]|--reconcile}
       release-verdict-start.py --status [--json]
The first two forms detach; redirect stdout/stderr to the repo's release-verdict.log.
--status is read-only: it prints the newest validated stored main release verdict and its file list.
A pre-push wake is only a hint; fetch confirms what actually landed. The
frontier advances in the same transaction as its requests, never on a suite
exit code. The existing verdict store remains the only qualification authority.
"""
from __future__ import annotations

from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timezone
import importlib.util
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import time

QUIET_S = 0
OVERDUE_S = 3600
RUN_S = 7200  # Existing heavy admission + suite bound.
PUBLICATION_S = 120  # Bound an unaccepted pre-push hint.
BOARD_URL = "http://127.0.0.1:4178/api/board"
OID = re.compile(r"(?:[0-9a-f]{40}|[0-9a-f]{64})")
PROFILE = re.compile(r"[A-Za-z][A-Za-z0-9-]{0,31}")
BEAD = re.compile(r"ompkit-[a-z0-9][a-z0-9.]{0,63}")

SCHEMA = """
CREATE TABLE IF NOT EXISTS frontier (id INTEGER PRIMARY KEY CHECK (id = 1), sha TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS requests (
    id INTEGER PRIMARY KEY, sha TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, owner TEXT,
    done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
    overdue INTEGER NOT NULL DEFAULT 0 CHECK (overdue IN (0, 1))
);
CREATE INDEX IF NOT EXISTS open_requests ON requests(id) WHERE done=0;
"""


def log(message: str) -> None:
    print(f"release-verdict: {message}", flush=True)


def successful(result: RunResult) -> bool:
    return result.rc == 0 and not result.timed_out and not result.killed and not result.truncated


def git(root: Path, *args: str, deadline: int = 30) -> str:
    result = run(["git", "-C", str(root), *args], deadline_s=deadline, max_output_bytes=8 << 20)
    if not successful(result):
        sys.stderr.buffer.write(result.stderr)
        raise RuntimeError(f"git {args[0]} failed (rc={result.rc}, timeout={result.timed_out})")
    return result.stdout.decode().strip()


def producer(*args: str) -> list[str]:
    return ["sh", str(Path(__file__).resolve().with_name("release-verdict.sh")), *args]


def state_dir(root: Path) -> Path:
    return Path(git(root, "rev-parse", "--path-format=absolute", "--git-common-dir")) / "omp-kit" / "release-qualification"


def scratch_dir(root: Path) -> Path:
    # The detached producer owns its scratch under the repo: never the caller's TMPDIR (a cut releases that
    # while this worker still runs) and never /tmp, where kitlib_tmp falls back when TMPDIR is unset.
    scratch = state_dir(root) / "tmp"
    scratch.mkdir(parents=True, exist_ok=True, mode=0o700)
    return scratch


def producer_env(root: Path) -> dict[str, str]:
    env = dict(os.environ)
    env.pop("TMP", None)
    env.pop("TEMP", None)
    env["TMPDIR"] = str(scratch_dir(root))
    env.pop("RELEASE_VERDICT_ROOT", None)
    env.pop("RELEASE_VERDICT_COPY", None)
    env["RELEASE_VERDICT_REPO"] = str(root)
    return env


def readback(root: Path, sha: str) -> dict | None:
    result = run(producer("--commit", sha, "--no-fetch", "--readback"),
                 cwd=root, env=producer_env(root), deadline_s=30)
    if successful(result) and result.stdout.strip():
        try:
            evidence = json.loads(result.stdout.splitlines()[-1])
            if evidence is None or (isinstance(evidence, dict) and evidence.get("result") in ("PASS", "FAIL")):
                return evidence
        except ValueError:
            pass
    sys.stderr.buffer.write(result.stderr)
    log(f"readback unavailable for {sha} (rc={result.rc}, timeout={result.timed_out})")
    return None


def trailer(root: Path, sha: str, key: str, pattern: re.Pattern[str]) -> str | None:
    value = git(root, "show", "-s", f"--format=%(trailers:key={key},valueonly,unfold)", sha)
    return value if pattern.fullmatch(value) else None


BOARD_POST_LIMIT = 600  # Fleet rule J-2026-12-02-37: Kit refuses longer Board posts.
STORE_NOTE = "in the release-verdict store"


def board_sanitize(value: str | None) -> str:
    # Git paths are data, never additional mentions or Board formatting.
    return "".join(c if c.isprintable() and c not in "@[]`" else "?" for c in (value or "unknown"))


def board_text(value: str | None, limit: int) -> str:
    return board_sanitize(value)[:limit]


def notify(root: Path, sha: str, owner: str | None, evidence: dict | None) -> bool:
    author = trailer(root, sha, "Agent", PROFILE) or owner
    mention = f"@[local:user:josh+{author.lower()}] " if author else ""
    status = "FAIL" if evidence is not None else "PENDING/OVERDUE"
    if evidence is None:
        detail = "No verified terminal main-suite verdict after 60 minutes."
    else:
        # A Board evidence pointer must stay resolvable: post the whole log
        # path when the message fits the post cap, else the log's file name
        # (unique per verdict) plus the store note — never a cut path, whose
        # prefix no longer names an existing file. The failing file stays
        # capped: it is a repo path, short by construction.
        file_ref = board_text(evidence["file"], 160)
        head = f"{mention}VERDICT {sha} {status}. First failing file: {file_ref}. Log: "
        full_log = board_sanitize(evidence["log"])
        if len(head) + len(full_log) <= BOARD_POST_LIMIT:
            log_ref = full_log
        else:
            log_ref = f"{board_sanitize(Path(evidence['log'] or 'unknown').name)} {STORE_NOTE}"
        detail = f"First failing file: {file_ref}. Log: {log_ref}"
    args = ["vb", "post", "omp-kit", f"{mention}VERDICT {sha} {status}. {detail}",
            "--url", BOARD_URL, "--no-sync", "--label", "kind=verdict",
            "--idempotency-key", f"land-qualification:{sha}:{status}"]
    bead = trailer(root, sha, "Bead", BEAD)
    if bead:
        args.extend(["--label", f"bead={bead}"])
    result = run(args, cwd=root, deadline_s=15)
    if not successful(result):
        sys.stderr.buffer.write(result.stderr)
        log(f"Board delivery not confirmed for {sha} {status}; retry with the same key")
        return False
    log(f"Board delivered {sha} {status}")
    return True


def first_parent(root: Path) -> list[tuple[str, str]]:
    history = git(root, "log", "--first-parent", "--no-notes", "--no-show-signature",
                  "--format=%H %T", "refs/remotes/origin/main")
    return [(sha, tree) for sha, tree in (line.split() for line in history.splitlines())]


def published(root: Path, expected: str | None) -> list[tuple[str, str]]:
    until = time.monotonic() + PUBLICATION_S
    while True:
        try:
            git(root, "fetch", "-q", "origin", "refs/heads/main:refs/remotes/origin/main", deadline=120)
            rows = first_parent(root)
            if expected is None or any(sha == expected for sha, _ in rows):
                return rows
        except RuntimeError:
            if expected is None or time.monotonic() >= until:
                raise
        if time.monotonic() >= until:
            log(f"{expected} not observed on hosted first-parent main")
            return []
        time.sleep(min(2, max(0, until - time.monotonic())))


def enqueue(db: sqlite3.Connection, root: Path, rows: list[tuple[str, str]],
            expected: str | None, base: str | None, owner: str | None) -> None:
    # BEGIN IMMEDIATE serializes competing wakes. Fetching Git precedes it so a
    # slow transport cannot prevent the existing worker from posting overdue.
    with db:
        db.execute("BEGIN IMMEDIATE")
        saved = db.execute("SELECT sha FROM frontier WHERE id=1").fetchone()
        indices = {sha: i for i, (sha, _) in enumerate(rows)}
        if saved is not None and saved[0] not in indices:
            # A newer wake may have fetched and registered while our fetch
            # result waited for the transaction. Re-read the local tracking
            # ref under this transaction; never move the frontier backward.
            rows = first_parent(root)
            indices = {sha: i for i, (sha, _) in enumerate(rows)}
            if saved[0] not in indices:
                raise RuntimeError(f"hosted main no longer includes frontier {saved[0]}")
            if expected is not None and expected not in indices:
                raise RuntimeError(f"{expected} is no longer on hosted first-parent main")
        if saved is None:
            first = indices[expected] if expected else 0
            stop = len(rows) if base and not base.strip("0") else indices.get(base, first + 1)
            if stop <= first and expected:
                stop = first + 1
            if expected is None:
                stop = 0
            inventory = run(producer("--stored-trees"), cwd=root, env=producer_env(root), deadline_s=30)
            if not successful(inventory):
                raise RuntimeError("cannot list the existing verdict store; frontier unchanged")
            candidates = set(inventory.stdout.decode().splitlines())
            baseline = next((i for i in range(stop, len(rows))
                             if rows[i][1] in candidates and readback(root, rows[i][0]) is not None), None)
            stop = baseline if baseline is not None else max(stop, 1)
        else:
            stop = indices[saved[0]]
        if expected:
            # A later wake may have established the initial frontier before
            # this one. The specific observed push (including its range)
            # still owns a request, even if it precedes that bootstrap.
            first = indices[expected]
            through = indices.get(base, first + 1)
            stop = max(stop, first + 1, through)
        now = int(time.time())
        db.executemany("INSERT OR IGNORE INTO requests(sha, created) VALUES (?, ?)",
                       ((sha, now) for sha, _ in reversed(rows[:stop])))
        if owner is not None:
            db.execute("UPDATE requests SET owner=COALESCE(owner, ?) WHERE sha=?", (owner, expected))
        db.execute("INSERT OR REPLACE INTO frontier(id, sha) VALUES (1, ?)", (rows[0][0],))


def judge(root: Path, sha: str) -> dict | None:
    # VERDICTSLOT1: the suite runs on the remote workers, so it holds the global-exempt remote-verdict lane
    # (one verdict at a time, lane_slots default 1) and never one of the Mac's global heavy slots.
    cap = 16 << 20
    remaining = {"stdout": cap, "stderr": cap}

    def relay(stream: str, chunk: bytes) -> None:
        kept = min(remaining[stream], len(chunk))
        if kept == 0:
            return
        remaining[stream] -= kept
        output = sys.stdout.buffer if stream == "stdout" else sys.stderr.buffer
        output.write(chunk if kept == len(chunk) else chunk[:kept])
        output.flush()

    result = run(["omp-kit", "heavy", "--label", "release-verdict", "--lane", "remote-verdict", "--max-runtime", str(RUN_S), "--",
                  *producer("--commit", sha, "--no-fetch")],
                 cwd=root, env=producer_env(root), deadline_s=RUN_S, max_output_bytes=cap,
                 on_output=relay)
    if result.stream_dropped_bytes or result.sink_error is not None:
        log("qualification progress delivery was incomplete; use the retained verdict log")
    evidence = readback(root, sha)
    if evidence is None:
        log(f"qualification did not complete for {sha} rc={result.rc} timed_out={result.timed_out}")
    elif evidence["result"] == "PASS" and (root / "src/release-ready.ts").is_file():
        ready = run(["bun", str(root / "src/release-ready.ts"), "--repo", str(root)], cwd=root, deadline_s=120)
        sys.stdout.buffer.write(ready.stdout)
        sys.stderr.buffer.write(ready.stderr)
    return evidence


def settle(db: sqlite3.Connection, root: Path, sha: str, owner: str | None, evidence: dict,
           notify_fail: bool = True) -> None:
    # BATCHQUAL1: only the bisect's culprit is notified, so a batched FAIL settles silently and the batch
    # posts one verdict instead of one per commit it walked through.
    if evidence["result"] == "PASS" or not notify_fail or notify(root, sha, owner, evidence):
        with db:
            db.execute("UPDATE requests SET done=1 WHERE sha=?", (sha,))
        log(f"qualification finished for {sha} {evidence['result']}")


def covered(db: sqlite3.Connection, shas: list[str], tip: str) -> None:
    """BATCHQUAL1: a PASS tip settles every older request without judging it (J-2026-12-06-07)."""
    for sha in shas:
        if sha == tip:
            continue
        with db:
            db.execute("UPDATE requests SET done=1 WHERE sha=?", (sha,))
        log(f"covered by {tip}: {sha}")


def attach_culprit(root: Path, sha: str, evidence: dict | None) -> bool:
    """BATCHQUAL1: name the culprit commit on its own FAIL record; false when the record cannot carry it."""
    files = culprit_files(root, evidence)
    if not files:
        # A bisect attribution must name the files it broke (validate_culprit refuses an empty list), so a
        # verdict whose log names no file -- a shell suite row, for instance -- carries no culprit key.
        log(f"culprit not recorded for {sha}: its verdict names no failing file")
        return False
    author = git(root, "show", "-s", "--format=%an", sha).strip()
    bead = trailer(root, sha, "Bead", BEAD)
    result = run(["python3", "-B", str(Path(__file__).resolve().with_name("full-suite-verdict-store.py")),
                  "culprit", "--repo", str(root), "--tree", git(root, "rev-parse", f"{sha}^{{tree}}"),
                  "--role", "main", "--judge-root", str(Path(__file__).resolve().parent.parent),
                  "--sha", sha, "--author", author or "unknown", *(["--bead", bead] if bead else []),
                  *[f"--failing-file={name}" for name in files]],
                 deadline_s=120, max_output_bytes=1 << 20)
    if not successful(result):
        log(f"culprit not recorded for {sha}: {result.stderr.decode().strip()[:200] or f'rc {result.rc}'}")
        return False
    log(f"culprit {sha} recorded")
    return True


def culprit_files(root: Path, evidence: dict | None) -> list[str]:
    """The failing files the culprit's own verdict measured, from its paired log."""
    path = (evidence or {}).get("log")
    if not isinstance(path, str) or not path:
        return []
    # `failing-tests` takes only --log (the runner's status rows arrive on stdin, and the verdict removes its
    # status file), so passing --repo made it exit 2 and the culprit had no files at all.
    result = run(["python3", "-B", str(Path(__file__).resolve().with_name("full-suite-verdict-store.py")),
                  "failing-tests", "--log", path],
                 deadline_s=120, max_output_bytes=1 << 20, stdin=b"")
    if not successful(result):
        log(f"culprit files unreadable from {path}: {result.stderr.decode().strip()[:200] or f'rc {result.rc}'}")
        return []
    names = []
    for line in result.stdout.decode(errors="replace").splitlines():
        # A bun row is "  tests/x.test.ts (fail) ..."; an outer-runner row is "  RED script-suite name rc=N",
        # which names no file and must never be recorded as one.
        token = line.strip().split(" ", 1)[0] if line.strip() else ""
        if token.startswith(("RED", "GREEN", "(fail)")) or "/" not in token:
            continue
        if token.endswith((".ts", ".tsx", ".py", ".sh")) and token not in names:
            names.append(token)
    return names[:20]


def newest_pass(root: Path, order: list[str]) -> int | None:
    """BATCHQUAL1: the index of the newest request older than the tip that already has a PASS verdict, so the
    bisect starts from known-good ground instead of from the oldest open row (a FAIL there is not a culprit)."""
    for index in range(len(order) - 1, -1, -1):
        evidence = readback(root, order[index])
        if evidence is not None and evidence["result"] == "PASS":
            return index
    return None


def bisect(db: sqlite3.Connection, root: Path, order: list[str], owners: dict[str, str | None],
           tip: str, tip_evidence: dict) -> str | None:
    """BATCHQUAL1: the first failing commit between the anchor and the tip. `order` holds the requests older
    than the tip, oldest first; the tip is appended because it is known FAIL, so the search interval always
    ends on a failing commit and never on a pass. Judged evidence is settled as it arrives; only the culprit is
    notified. Returns the culprit sha, or None when a midpoint cannot be judged (the batch stays open)."""
    full = [*order, tip]
    evidence_at: dict[str, dict] = {tip: tip_evidence}
    lo, hi = 0, len(full) - 1
    while lo < hi:
        middle = (lo + hi) // 2
        sha = full[middle]
        evidence = readback(root, sha)
        if evidence is None:
            evidence = judge(root, sha)
            if evidence is None:
                log(f"bisect could not judge {sha}; the batch stays open for the next run")
                return None
        evidence_at[sha] = evidence
        if evidence["result"] == "PASS":
            # A passing midpoint is known-good ground: settling it is safe, and the next wake anchors on it.
            settle(db, root, sha, owners.get(sha), evidence, notify_fail=False)
            lo = middle + 1
        else:
            # A failing midpoint may be the culprit, so its row stays open: the next wake builds its window from
            # the open rows, and a settled FAIL here would drop the first-FAIL bound (true culprit c2, wake 2
            # would blame c3).
            hi = middle
    culprit = full[lo]
    evidence = evidence_at.get(culprit)
    if evidence is None:
        evidence = readback(root, culprit) or judge(root, culprit)
        if evidence is None:
            log(f"bisect could not judge the culprit {culprit}; the batch stays open for the next run")
            return None
    if evidence["result"] == "FAIL":
        # The record write is best effort; the notification is the batch's verdict, so it is not gated on it.
        attach_culprit(root, culprit, evidence)
    if notify(root, culprit, owners.get(culprit), evidence):
        # Settled only once the verdict is delivered: a Board outage leaves the row open for the next wake, which
        # retries the same idempotency key rather than losing the batch's one post.
        settle(db, root, culprit, owners.get(culprit), evidence, notify_fail=False)
    else:
        log(f"culprit {culprit} not settled: its verdict was not delivered")
    return culprit


def apply_tip_verdict(db: sqlite3.Connection, root: Path, rows: list, tip_sha: str, evidence: dict,
                      terminal_seen: set, *, settle_tip: bool) -> str:
    """Settle what one tip verdict settles: itself, the older requests it covers, or the culprit a bisect names.

    BATCHQUAL1 (ompkit-xnnjm, Joshua J-2026-12-06-07): only the frontier tip is judged. A PASS tip covers every
    older request; a FAIL tip is bisected to its culprit, which alone is notified. So one suite run settles a
    whole batch instead of one run per landed commit.

    WORKERHOLD1 (ompkit-sv861): a verdict read back from a previous wake takes this same path with
    `settle_tip=False`, so the tip is never posted twice (the pre-push suite pins three posts, never four) and
    the older requests still get covered or bisected instead of the worker spinning under its lock.
    """
    owners = dict((row[0], row[2]) for row in rows)
    older = [row[0] for row in rows if row[0] != tip_sha and row[0] not in terminal_seen]
    order = list(reversed(older))  # oldest first
    if evidence["result"] == "PASS":
        if settle_tip:
            settle(db, root, tip_sha, owners.get(tip_sha), evidence)
        terminal_seen.add(tip_sha)
        covered(db, order, tip_sha)
        terminal_seen.update(order)
        return "handled"
    if not order:
        # A lone red tip: the post is the whole verdict, and nothing was narrowed, so no culprit is claimed.
        if settle_tip:
            settle(db, root, tip_sha, owners.get(tip_sha), evidence)
        terminal_seen.add(tip_sha)
        return "handled"
    if settle_tip:
        settle(db, root, tip_sha, owners.get(tip_sha), evidence, notify_fail=False)
    terminal_seen.add(tip_sha)
    anchor = newest_pass(root, order)
    candidates = order[anchor + 1:] if anchor is not None else order
    culprit = bisect(db, root, candidates, owners, tip_sha, evidence)
    if culprit is None:
        return "left-open"
    for sha in order:
        if sha in terminal_seen or sha == culprit:
            continue
        with db:
            db.execute("UPDATE requests SET done=1 WHERE sha=?", (sha,))
        terminal_seen.add(sha)
        log(f"settled after bisect: {sha}")
    return "handled"


def drain(db: sqlite3.Connection, root: Path, lock: PrivateLock) -> None:
    attempted: set[str] = set()
    checked_due: set[str] = set()
    terminal_seen: set[str] = set()
    active: tuple[str, Future] | None = None
    # Bound a detached worker even under continuous ingress. The durable
    # backlog remains eligible for the next land or periodic reconciliation.
    deadline = time.monotonic() + 3 * RUN_S
    with ThreadPoolExecutor(max_workers=1) as pool:
        while time.monotonic() < deadline:
            finished_sha, finished_evidence = None, None
            tip_read_back = False
            progressed = False
            if active is not None and active[1].done():
                finished_sha, finished_evidence = active[0], active[1].result(timeout=0)
                active = None
            # WORKERHOLD1 (ompkit-sv861): a wake that finds the tip already settled reads its verdict back
            # instead of judging it again - and used to stop there, so the older requests could never be
            # covered or bisected and the loop spun, holding the worker lock and printing nothing, until the
            # 3*RUN_S deadline. Measured 2026-12-10: a second wake after the midpoint cleared made no progress
            # for 96 s (faulthandler: line 466 sleep), and a canonical worker held the lock 3 h 42 m.
            # The read-back verdict takes the same path as a fresh one, below.
            if active is None and finished_sha is None:
                tip_now = db.execute("SELECT sha FROM frontier WHERE id=1").fetchone()
                tip_now_sha = tip_now[0] if tip_now is not None else None
                if tip_now_sha is not None:
                    settled_now = db.execute("SELECT done FROM requests WHERE sha=?", (tip_now_sha,)).fetchone()
                    if settled_now is not None and settled_now[0] == 1:
                        read_back = readback(root, tip_now_sha)
                        if read_back is not None:
                            finished_sha, finished_evidence = tip_now_sha, read_back
                            tip_read_back = True
            # BATCHQUAL1 (ompkit-xnnjm, Joshua J-2026-12-06-07): only the frontier tip is judged. A PASS tip
            # covers every older request; a FAIL tip is bisected to its culprit, which alone is notified. So
            # one suite run settles a whole batch instead of one run per landed commit.
            rows = db.execute("SELECT sha, created, owner, overdue FROM requests WHERE done=0"
                              " ORDER BY sha = (SELECT sha FROM frontier WHERE id=1) DESC, id DESC").fetchall()
            now = int(time.time())
            if finished_sha is not None:
                tip = db.execute("SELECT sha FROM frontier WHERE id=1").fetchone()
                tip_sha = tip[0] if tip is not None else None
                if finished_sha == tip_sha and finished_evidence is not None:
                    verdict_kind = apply_tip_verdict(db, root, rows, finished_sha, finished_evidence,
                                                     terminal_seen, settle_tip=not tip_read_back)
                    progressed = True
                    if verdict_kind == "left-open":
                        # A batch that cannot narrow is left durable for the next wake: settling it would
                        # record a verdict nobody reached, and holding the lock would stall every other
                        # land for hours.
                        log("batch left open: the bisect could not judge a midpoint")
                        return
            for sha, created, owner, overdue in rows:
                if sha in terminal_seen:
                    continue
                due = not overdue and sha not in checked_due and now >= created + OVERDUE_S
                if due:
                    evidence = readback(root, sha)
                    if evidence is not None:
                        settle(db, root, sha, owner, evidence)
                        terminal_seen.add(sha)
                        progressed = True
                        continue
                    checked_due.add(sha)
                    if notify(root, sha, owner, None):
                        with db:
                            db.execute("UPDATE requests SET overdue=1 WHERE sha=?", (sha,))
                        progressed = True
            # Only the tip starts a suite run: an older request waits for the tip's verdict, which either
            # covers it or names the commit that broke it.
            tip = db.execute("SELECT sha FROM frontier WHERE id=1").fetchone()
            tip_sha = tip[0] if tip is not None else None
            if active is None and tip_sha is not None and tip_sha not in attempted and tip_sha not in terminal_seen:
                settled = db.execute("SELECT done FROM requests WHERE sha=?", (tip_sha,)).fetchone()
                # A second push of the same commit wakes the reconciler again, but
                # it must not start that commit's suite a second time: a settled
                # request is read back instead. A missing or corrupt record reads
                # as None, which is a miss and re-judges (LAND1-G).
                evidence = readback(root, tip_sha) if settled is not None and settled[0] == 1 else None
                if evidence is not None:
                    # Already settled and read back above (or in the previous wake): nothing to judge.
                    terminal_seen.add(tip_sha)
                    progressed = True
                else:
                    active = (tip_sha, pool.submit(judge, root, tip_sha))
                    attempted.add(tip_sha)
                    progressed = True
                    # WORKERHOLD1b (ompkit-sv861): say what the worker is doing. A judge runs the suite for
                    # minutes to hours; before this line the log stayed empty for the whole run and a live
                    # worker was indistinguishable from a hang (measured 2026-12-10: 96 s of silence, then
                    # `time.sleep(1)` under the lock).
                    log(f"qualification started for {tip_sha}")
            # A new enqueue cannot commit on the wrong side of releasing the
            # worker lock: it either appears here or can take the lock.
            if active is None:
                with db:
                    db.execute("BEGIN IMMEDIATE")
                    pending = db.execute("SELECT sha, overdue FROM requests WHERE done=0").fetchall()
                    open_shas = [sha for sha, _ in pending if sha not in terminal_seen]
                    if not open_shas:
                        lock.release()
                        return
                    if not progressed:
                        # WORKERHOLD1 (ompkit-sv861): a wake with nothing progressable (an attempted
                        # judge produced no verdict, or the remaining rows are not due yet) must not
                        # spin under the lock until the 3*RUN_S deadline. Release at once and say why;
                        # the open rows stay durable and the next wake retries from fresh `attempted`.
                        stalled = sorted(attempted & set(open_shas)) or open_shas
                        log(f"no progressable requests remain for {', '.join(stalled)}; releasing worker lock")
                        lock.release()
                        return
            time.sleep(1)
    log("worker deadline reached; unresolved requests remain durable")


def detach() -> None:
    """Fork the session-owning worker; the parent exits and the child drops the caller's reaper pipe.

    This bare fork (no exec) duplicates the write end of any pysafe reaper pipe the
    calling process holds. Closing that copy in the child lets the caller's reaper
    see EOF promptly instead of staying stranded; the worker starts its own reaper
    for the commands it runs (REAPERRESET1, ompkit-ryzi3). The parent exits only
    after the child signals that it left the caller's process group (setsid), so a
    launcher that kills the group when its child exits cannot race the detach."""
    read_fd, write_fd = os.pipe()
    pid = os.fork()
    if pid:
        os.close(write_fd)
        try:
            os.read(read_fd, 1)
        finally:
            os.close(read_fd)
        os._exit(0)
    os.close(read_fd)
    try:
        os.setsid()
        sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
        import pysafe  # noqa: E402  (sibling module; released and checkout layouts both keep it beside this file)
        pysafe.reaper_child_reset()
    finally:
        try:
            os.write(write_fd, b"1")
        finally:
            os.close(write_fd)


def record_timestamp(value: object) -> float | None:
    """The record's own UTC instant, or None when it is absent or unreadable."""
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.timestamp()


POLICY_STORE_BLOB = "f9782fe618353d48f7af4538b40b74fb2dd5d704"


def status_cutover_rank(root: Path, rows: list[tuple[str, str]]) -> int | None:
    """First-parent rank of the commit that introduced the current declared-suite policy producer."""
    try:
        log = git(root, "log", "--first-parent", "--root", "--format=%H", "--reverse",
                  "--find-object=" + POLICY_STORE_BLOB, "refs/remotes/origin/main",
                  "--", "scripts/full-suite-verdict-store.py")
    except RuntimeError:
        raise RuntimeError("published main history is unavailable") from None
    ledger = {sha: index for index, (sha, _tree) in enumerate(rows)}
    for sha in (line.strip() for line in log.splitlines() if line.strip()):
        if sha in ledger:
            return ledger[sha]
    return None


def status_pre_cutover(rank: int, cutover_rank: int | None) -> bool:
    """True when a published first-parent commit predates the declared-suite policy cutover."""
    return cutover_rank is None or rank > cutover_rank


def stored_status(root: Path) -> dict | None:
    """The newest verified stored main-role release verdict for ROOT, read without touching the queue.

    Every candidate goes through full-suite-verdict-store.py validate_record (schema v3, exact
    identity filename, complete file evidence, paired log digest). Selection uses the record's own
    recorded_at and its verified published main subject order (first-parent origin/main), never the
    receipt's file mtime or filename; an unvalidated or misordered receipt cannot shadow a verified one.
    """
    store_path = Path(__file__).resolve().with_name("full-suite-verdict-store.py")
    spec = importlib.util.spec_from_file_location("omp_kit_verdict_store_status", store_path)
    if spec is None or spec.loader is None:
        raise RuntimeError("cannot load the verdict store module")
    store = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(store)
    directory = store.cache_directory(root, None)
    if not directory.is_dir():
        return None
    try:
        rows = first_parent(root)
    except (OSError, RuntimeError, ValueError) as error:
        raise RuntimeError("published main history is unavailable") from error
    if not rows:
        raise RuntimeError("published main history is unavailable")
    subject_order: dict[str, tuple[int, str]] = {}
    for index, (sha, tree) in enumerate(rows):
        subject_order.setdefault(tree, (index, sha))
    cutover_rank = status_cutover_rank(root, rows)
    candidates: list[tuple[int, Path]] = []
    for path in directory.glob("*.main.*.json"):
        if path.is_symlink() or not path.is_file():
            continue
        info = path.lstat()
        if info.st_size > 8 << 20:
            continue
        candidates.append((info.st_mtime_ns, path))
    candidates.sort(key=lambda item: (item[0], item[1].name), reverse=True)
    ignored: list[dict] = []
    verified: list[tuple[int, float, str, Path, dict, str, list[str]]] = []
    for _mtime, path in candidates:
        tree = path.name.partition(".main.")[0]
        subject = subject_order.get(tree)
        if subject is None:
            if len(ignored) < 5:
                ignored.append({"path": str(path), "reason": "record tree is not a published main commit"})
            continue
        rank, commit = subject
        entry, reason = store.validate_record(path, judge_root=root, tree=tree, role="main",
                                              exact_filename=True, historical=True, excuse=False,
                                              repo=root, commit=commit)
        if entry is None:
            if len(ignored) < 5:
                ignored.append({"path": str(path), "reason": reason})
            continue
        evidence = entry.get("evidence")
        policy = evidence.get("suite_policy") if isinstance(evidence, dict) else None
        if not status_pre_cutover(rank, cutover_rank) and policy != "SUITEDECLARE1":
            if len(ignored) < 5:
                ignored.append({"path": str(path), "reason": "record lacks current suite policy for post-cutover subject"})
            continue
        stamp = record_timestamp(entry.get("recorded_at"))
        if stamp is None:
            if len(ignored) < 5:
                ignored.append({"path": str(path), "reason": "record time is missing or unreadable"})
            continue
        evidence = entry.get("evidence")
        files = evidence.get("files") if isinstance(evidence, dict) else None
        if not isinstance(files, list) or not files:
            continue
        paths: list[str] = []
        for row in files:
            if not isinstance(row, dict) or not isinstance(row.get("path"), str):
                paths = []
                break
            paths.append(row["path"])
        if len(paths) != len(files):
            continue
        verified.append((rank, stamp, path.name, path, entry, commit, paths))
    if not verified:
        return None
    _rank, _stamp, _name, path, entry, commit, paths = min(
        verified, key=lambda item: (item[0], -item[1], item[2]))
    recorded = entry.get("recorded_at")
    evidence = entry.get("evidence")
    policy = evidence.get("suite_policy") if isinstance(evidence, dict) else None
    coverage = "current" if policy == "SUITEDECLARE1" else "legacy"
    status = {
        "repo": str(root),
        "store": str(directory),
        "path": str(path),
        "tree": entry.get("tree"),
        "commit": commit,
        "published_subject": True,
        "subject_binding": "first-parent",
        "judge_role": "main",
        "suite_policy": policy if isinstance(policy, str) else "legacy",
        "coverage": coverage,
        "verdict": entry.get("verdict"),
        "exit_code": entry.get("exit_code"),
        "recorded_at": recorded if isinstance(recorded, str) and recorded else None,
        "verified": True,
        "files": paths,
    }
    if ignored:
        status["invalid_records"] = ignored
    return status


def report_status(root: Path, as_json: bool) -> int:
    try:
        status = stored_status(root)
    except (OSError, ValueError, RuntimeError) as error:
        print(f"release-verdict: status unavailable: {error}", file=sys.stderr)
        return 1
    if status is None:
        print("release-verdict: no stored main release verdict", file=sys.stderr)
        return 1
    if as_json:
        print(json.dumps(status, sort_keys=True))
    else:
        print(f"{status['verdict']} {status['tree']} {status['recorded_at']} files={len(status['files'])}")
    return 0


def main(argv: list[str]) -> int:
    if "--status" in argv[1:]:
        flags = argv[1:]
        if flags.count("--status") != 1 or any(flag not in ("--status", "--json") for flag in flags):
            raise SystemExit("release-verdict: invalid status request")
        return report_status(Path(__file__).resolve().parent.parent, "--json" in flags)
    if not 3 <= len(argv) <= 5:
        raise SystemExit(__doc__)
    root, hint, *fields = argv[1:]
    expected = None if hint == "--reconcile" else hint
    base, owner = (fields + [None, None])[:2]
    if expected is not None and base is None:
        base = os.environ.get("OMP_KIT_RELEASE_VERDICT_PREVIOUS_MAIN") or None
    if (expected is None and fields or expected is not None and not OID.fullmatch(expected)
            or base is not None and not OID.fullmatch(base)):
        raise SystemExit("release-verdict: invalid main qualification request")
    if owner is not None and not PROFILE.fullmatch(owner):
        owner = None
    root = Path(root).resolve()
    quiet = int(os.environ.get("OMP_KIT_RELEASE_VERDICT_QUIET_S", str(QUIET_S)))
    if not 0 <= quiet <= 86400:
        raise SystemExit("release-verdict: quiet interval must be 0..86400 seconds")
    detach()
    priority = os.getpriority(os.PRIO_PROCESS, 0)
    if priority < 10:
        os.nice(10 - priority)
    if quiet and expected is not None:
        log(f"publication wait {quiet}s for {expected}")
        time.sleep(quiet)
    state = state_dir(root)
    state.mkdir(parents=True, exist_ok=True, mode=0o700)
    scratch_dir(root)
    rows = published(root, expected)
    if not rows:
        log(f"reconciliation skipped: no hosted first-parent main rows to qualify"
            + (f" for {expected}" if expected else ""))
        return 1
    with closing(sqlite3.connect(state / "requests-v1.sqlite3", timeout=60)) as db:
        db.executescript(SCHEMA)
        enqueue(db, root, rows, expected, base, owner)
        try:
            lock = private_lock({"namespace": "release-qualification", "name": "worker"},
                                state_dir=str(state), deadline_s=0)
        except PrivateLockError as error:
            if error.code == "DEADLINE":
                # A wake that finds the worker held is not a failure, but it must
                # say so: a bare rc=0 with no line is indistinguishable from a
                # scheduler that did nothing at all.
                log(f"reconciliation deferred: worker held; {expected or 'hosted main'} stays requested for the holder")
                return 0  # Holder will see the committed requests.
            raise
        with lock:
            drain(db, root, lock)
    log("reconciliation finished")
    return 0


if __name__ == "__main__":
    from kitlib_lock import PrivateLock, PrivateLockError, private_lock
    from kitlib_run import RunResult, run

    try:
        raise SystemExit(main(sys.argv))
    except (OSError, RuntimeError, sqlite3.Error) as error:
        log(str(error))
        raise SystemExit(1) from error

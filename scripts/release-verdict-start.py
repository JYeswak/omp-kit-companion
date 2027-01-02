#!/usr/bin/env python3
"""Reconcile hosted main into durable qualification requests; --status is read-only."""
from __future__ import annotations
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timezone
import fcntl, hashlib, importlib.util, json, os, re, sqlite3, sys, time
from pathlib import Path
QUIET_S = 0; OVERDUE_S = 3600
RUN_S = 7200  # Existing heavy admission + suite bound.
PUBLICATION_S = 120  # Bound an unaccepted pre-push hint.
BOARD_URL = "http://127.0.0.1:4178/api/board"
OID = re.compile(r"(?:[0-9a-f]{40}|[0-9a-f]{64})")
PROFILE = re.compile(r"[A-Za-z][A-Za-z0-9-]{0,31}")
BEAD = re.compile(r"ompkit-[a-z0-9][a-z0-9.]{0,63}")
SCHEMA = "CREATE TABLE IF NOT EXISTS frontier (id INTEGER PRIMARY KEY CHECK (id = 1), sha TEXT NOT NULL); " \
    "CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY, sha TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, owner TEXT, done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)), overdue INTEGER NOT NULL DEFAULT 0 CHECK (overdue IN (0, 1)), reason TEXT); " \
    "CREATE INDEX IF NOT EXISTS open_requests ON requests(id) WHERE done=0;"
def migrate(db: sqlite3.Connection) -> None:
    columns = {row[1] for row in db.execute("PRAGMA table_info(requests)")}
    if "reason" not in columns: db.execute("ALTER TABLE requests ADD COLUMN reason TEXT"); db.commit()
def log(message: str) -> None: print(f"release-verdict: {message}", flush=True)
def successful(result: RunResult) -> bool: return result.rc == 0 and not result.timed_out and not result.killed and not result.truncated
def git(root: Path, *args: str, deadline: int = 30) -> str:
    result = run(["git", "-C", str(root), *args], deadline_s=deadline, max_output_bytes=8 << 20)
    if not successful(result):
        sys.stderr.buffer.write(result.stderr)
        raise RuntimeError(f"git {args[0]} failed (rc={result.rc}, timeout={result.timed_out})")
    return result.stdout.decode().strip()
def producer(*args: str) -> list[str]: return ["sh", str(Path(__file__).resolve().with_name("release-verdict.sh")), *args]
def state_dir(root: Path) -> Path: return Path(git(root, "rev-parse", "--path-format=absolute", "--git-common-dir")) / "omp-kit" / "release-qualification"
def scratch_dir(root: Path) -> Path:
    scratch = state_dir(root) / "tmp"; scratch.mkdir(parents=True, exist_ok=True, mode=0o700); return scratch
def producer_env(root: Path) -> dict[str, str]:
    env = {key: value for key, value in os.environ.items() if key not in ("TMP", "TEMP", "RELEASE_VERDICT_ROOT", "RELEASE_VERDICT_COPY")}
    env["TMPDIR"] = str(scratch_dir(root)); env["RELEASE_VERDICT_REPO"] = str(root); return env
def readback(root: Path, sha: str) -> dict | None:
    result = run(producer("--commit", sha, "--no-fetch", "--readback"), cwd=root, env=producer_env(root), deadline_s=30)
    if successful(result) and result.stdout.strip():
        try:
            evidence = json.loads(result.stdout.splitlines()[-1])
            if evidence is None or (isinstance(evidence, dict) and evidence.get("result") in ("PASS", "FAIL")): return evidence
        except ValueError: pass
    sys.stderr.buffer.write(result.stderr); log(f"readback unavailable for {sha} (rc={result.rc}, timeout={result.timed_out})"); return None
def trailer(root: Path, sha: str, key: str, pattern: re.Pattern[str]) -> str | None:
    value = git(root, "show", "-s", f"--format=%(trailers:key={key},valueonly,unfold)", sha); return value if pattern.fullmatch(value) else None
BOARD_POST_LIMIT = 600  # Fleet rule J-2026-12-02-37: Kit refuses longer Board posts.
STORE_NOTE = "in the release-verdict store"
def board_sanitize(value: str | None) -> str: return "".join(c if c.isprintable() and c not in "@[]`" else "?" for c in (value or "unknown"))
def board_text(value: str | None, limit: int) -> str: return board_sanitize(value)[:limit]
AUTOCUT_ACTIONS = frozenset({"FAILED", "REFUSED", "WAIT", "STALLED", "PUBLISHED"})
def page_reason(v: object, n: int) -> str: return board_sanitize(" ".join(str(v or "").split()))[:max(1, n)]
def page_read(path: Path, limit: int = 4 << 20) -> list[dict]:
    try: raw = path.read_text(encoding="utf-8", errors="replace")[-limit:]
    except OSError: return []
    rows = []
    for line in raw.splitlines():
        try: row = json.loads(line); rows.append(row) if isinstance(row, dict) else None
        except ValueError: pass
    return rows
def page_overdue(rows: list[dict], now: float) -> bool:
    live = lambda r: r.get("mode") == "run" and r.get("dry_run") is not True
    floor = lambda r: live(r) and r.get("action") == "WAIT" and str(r.get("reason", "")).startswith("candidate ready but ") and bool(r.get("source")) and bool(r.get("version"))
    sel = first = None
    for r in rows:
        st = record_timestamp(r.get("at")) if live(r) else None
        if st is None: continue
        if r.get("action") == "CUTTING" or floor(r): sel = st
        elif r.get("action") == "WAIT" and first is None: first = st
    return now - (sel if sel is not None else (first if first is not None else now)) > 86400
def page_write(path: Path, doc: dict) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700); text = json.dumps(doc, sort_keys=True)
        if len(text.encode("utf-8")) > 4096: text = json.dumps({"status": doc.get("status"), "truncated": True}, sort_keys=True)
        tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
        with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as h: h.write(text + "\n")
        os.replace(tmp, path)
    except OSError: pass
def page_identity(env: dict[str, str]) -> tuple[str | None, str | None]:
    raw = env.get("OMP_KIT_CHIEF_ACTOR") or env.get("AUTOCUT_CHIEF_ACTOR") or env.get("CHIEF_ACTOR") or ""
    m = re.fullmatch(r"local:user:josh\+([a-z][a-z0-9-]{0,31})", raw)
    chief = raw if m and m.group(1) == "peachleopard" else None
    if not raw:
        name = env.get("OMP_KIT_CHIEF_PROFILE") or env.get("AUTOCUT_CHIEF_PROFILE") or "peachleopard"; chief = "local:user:josh+" + name.lower() if PROFILE.fullmatch(name) and name.lower() == "peachleopard" else None
    profile = env.get("OMP_KIT_AUTOCUT_PROFILE") or env.get("BOARD_PROFILE") or env.get("AGENT_NAME") or "omp-kit-autocut"
    return chief, profile if isinstance(profile, str) and PROFILE.fullmatch(profile) else None
def page_dispatch(root: Path, log_path: Path, row: dict, env: dict[str, str]) -> None:
    action = row.get("action")
    if row.get("mode") != "run" or row.get("dry_run") is True or action not in AUTOCUT_ACTIONS: return
    now = record_timestamp(row.get("at")) or time.time()
    page_action, day = action, ""
    source = board_text(row.get("source"), 80) if isinstance(row.get("source"), str) and row.get("source").strip() else "unknown"; version = board_text(row.get("version"), 40) if isinstance(row.get("version"), str) and row.get("version").strip() else "unknown"
    if action == "WAIT":
        if not page_overdue(page_read(log_path) + [row], now):
            override = env.get("OMP_KIT_AUTOCUT_PAGE_DISPOSITION") or env.get("AUTOCUT_PAGE_DISPOSITION"); page_write(Path(override), {"action": "WAIT", "status": "recent-wait"}) if override else None
            return
        page_action, source, version = "WAIT_NO_PASS", "unknown", "unknown"
        day = datetime.fromtimestamp(now, timezone.utc).strftime("%Y-%m-%d")
    repo = row.get("repo") if isinstance(row.get("repo"), str) and row.get("repo").strip() else (env.get("OMP_KIT_REPO") or Path(root).resolve().name or "unknown")
    key = ":".join(["autocut-release", board_text(repo, 80), version, page_action]) if page_action == "PUBLISHED" else ":".join(["autocut-release", board_text(repo, 80), source, version, page_action] + ([day] if day else []))
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()
    base = env.get("OMP_KIT_AUTOCUT_PAGE_STATE") or env.get("AUTOCUT_PAGE_STATE"); state = Path(base) if base else log_path.parent / "autocut-page"
    for sub in ("ack", "locks", "dispositions"): (state / sub).mkdir(parents=True, exist_ok=True, mode=0o700)
    diag = Path(env.get("OMP_KIT_AUTOCUT_PAGE_DISPOSITION") or env.get("AUTOCUT_PAGE_DISPOSITION") or state / "dispositions" / (digest + ".json"))
    chief, profile = page_identity(env)
    lock_fd = os.open(str(state / "locks" / (digest + ".lock")), os.O_CREAT | os.O_RDWR, 0o600)
    try:
        try: fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError: page_write(diag, {"action": page_action, "status": "concurrent"}); return
        ack = state / "ack" / (digest + ".json")
        if ack.is_file(): page_write(diag, {"action": page_action, "key": key, "status": "already-delivered"}); return
        if not chief or not profile: page_write(diag, {"action": page_action, "status": "invalid-identity"}); return
        head = f"@[{chief}] RELEASE {page_action} source={source} version={version}: "
        message = (head + page_reason(row.get("reason"), BOARD_POST_LIMIT - len(head)))[:BOARD_POST_LIMIT]
        args = [env.get("OMP_KIT_BOARD_CLI") or "vb", "post", "releases", "-", "--url", BOARD_URL, "--no-sync", "--label", "kind=release-page", "--label", f"action={page_action}", "--idempotency-key", key, "--as", profile]
        vb_env = dict(env); vb_env["BOARD_PROFILE"] = profile
        result = run(args, cwd=root, env=vb_env, deadline_s=2.0, grace_s=0.2, stdin=message.encode("utf-8"), max_output_bytes=4096)
        ok = successful(result); raw = result.stdout[:2048].decode("utf-8", "replace")
        try: board = json.loads(raw) if raw.strip() else None
        except ValueError: board = raw[:512]
        report = {"action": page_action, "key": key, "status": "delivered" if ok else ("timeout" if result.timed_out else "unconfirmed"), "rc": result.rc, "timed_out": result.timed_out, "killed": result.killed, "board": board, "at": datetime.now(timezone.utc).isoformat()}
        token = env.get("BOARD_TOKEN") or ""; report["board"] = "redacted" if token and token in json.dumps(report) else report["board"]
        page_write(diag, report)
        if ok: page_write(ack, {"key": key, "repo": repo, "source": source, "version": version, "action": page_action, "at": datetime.now(timezone.utc).isoformat()})
    finally:
        try: fcntl.flock(lock_fd, fcntl.LOCK_UN)
        finally: os.close(lock_fd)
def detach_closed() -> None:
    detach()
    try:
        devnull = os.open(os.devnull, os.O_RDWR)
        for fd in (0, 1, 2): os.dup2(devnull, fd)
        os.close(devnull)
        try: max_fd = min(int(os.sysconf("SC_OPEN_MAX")), 4096)
        except (AttributeError, ValueError, OSError): max_fd = 256
        os.closerange(3, max_fd)
    except OSError: pass
def publish_record_main(root: Path, log_arg: str | None) -> int:
    raw = os.environ.pop("OMP_KIT_RELEASE_RECORD_JSON", None)
    if raw is None:
        if sys.stdin.isatty(): return 2
        raw = sys.stdin.read(65536)
    try: data = json.loads(raw[:65536])
    except ValueError: print("release-publish-record: invalid payload", file=sys.stderr); return 2
    if not isinstance(data, dict): return 2
    repo = board_text(str(data.get("repo") or ""), 120); version = board_text(str(data.get("version") or ""), 40); source = board_text(str(data.get("source") or ""), 80)
    if not repo or not version or not source: print("release-publish-record: missing repository, version or source", file=sys.stderr); return 2
    actor = board_text(str(data.get("actor") or "unknown"), 40); route = board_text(str(data.get("route") or "direct"), 24); controller = board_text(str(data.get("controller_sha256") or "unknown"), 80); cut_start = data.get("cut_start") if isinstance(data.get("cut_start"), str) and data.get("cut_start") else None; published = data.get("published_at") if isinstance(data.get("published_at"), str) and data.get("published_at") else None
    log_path = Path(log_arg).resolve() if log_arg else Path(git(root, "rev-parse", "--path-format=absolute", "--git-common-dir")) / "omp-kit" / "autocut.log"; state = log_path.parent / "autocut-publish"; state.mkdir(parents=True, exist_ok=True, mode=0o700); lock_fd = os.open(str(state / (hashlib.sha256(f"{repo}:{version}".encode("utf-8")).hexdigest() + ".lock")), os.O_CREAT | os.O_RDWR, 0o600)
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX); existing = next((r for r in page_read(log_path) if r.get("action") == "PUBLISHED" and r.get("repo") == repo and r.get("version") == version), None)
        if existing is not None and existing.get("source") != source:
            print(f"PUBLISHED_RECORD_CONFLICT: {repo} v{version} already recorded from {existing.get('source')}; refusing conflicting source {source}", file=sys.stderr); return 3
        if existing is not None: row = existing
        else:
            reason = f"hosted release v{version} published from {source} via {route} by {actor}; published_at={published or 'unavailable'}; installed_at=unknown"; row = {"at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "mode": "run", "action": "PUBLISHED", "reason": reason, "repo": repo, "source": source, "version": version, "cutter": {"actor": actor, "route": route, "controller_sha256": controller}, "cut_start": cut_start, "published_at": published, "installed_at": None, "dry_run": False}
            try: log_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700); open(log_path, "a", encoding="utf-8").write(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n")
            except OSError as error: print(f"PUBLISH_RECORD_APPEND_FAILED: {error}", file=sys.stderr); return 4
    finally: fcntl.flock(lock_fd, fcntl.LOCK_UN); os.close(lock_fd)
    detach_closed()
    try: page_dispatch(root, log_path, row, dict(os.environ))
    except (OSError, RuntimeError, ValueError, sqlite3.Error): pass
    return 0
def autocut_page_main(root: Path, log_arg: str | None) -> int:
    raw = os.environ.pop("OMP_KIT_AUTOCUT_PAGE_ROW", None)
    if raw is None:
        if sys.stdin.isatty(): return 0
        raw = sys.stdin.read(65536)
    try: row = json.loads(raw[:65536])
    except ValueError: return 0
    if not isinstance(row, dict) or row.get("mode") != "run" or row.get("dry_run") is True or row.get("action") not in AUTOCUT_ACTIONS: return 0
    log_path = Path(log_arg).resolve() if log_arg else Path(git(root, "rev-parse", "--path-format=absolute", "--git-common-dir")) / "omp-kit" / "autocut.log"
    detach_closed()
    try: page_dispatch(root, log_path, row, dict(os.environ))
    except (OSError, RuntimeError, ValueError, sqlite3.Error): pass
    return 0
def stall_claim(claim_dir: Path, run_key: str) -> bool:
    try: claim_dir.mkdir(parents=True, exist_ok=True, mode=0o700); (claim_dir / f"{run_key}.claim").mkdir(mode=0o700)
    except OSError: return False
    return True
def stall_state(path: Path) -> tuple[str, str, str, str, str]:
    try: line = path.read_text(encoding="utf-8", errors="replace").splitlines()[-1]
    except (OSError, IndexError): line = ""
    parts = (line.split("\t") if line else []) + [""] * 5
    return parts[0], parts[1], parts[2], parts[3], parts[4]
def stall_record(root: Path, log_path: Path, state_path: Path, claim_dir: Path, run_key: str, cycle: float, env: dict[str, str]) -> bool:
    if not stall_claim(claim_dir, run_key): return False
    stage, candidate, source, version, base = stall_state(state_path)
    source_text = board_text(source, 80) if source and source != "unknown" else "unknown"; version_text = board_text(version, 40) if version and version != "unknown" else "unknown"
    stage_text = board_text(stage, 80) if stage else "unavailable"; candidate_text = board_text(candidate, 80) if candidate else "unavailable"
    reason = f"run active after {cycle:g}s; stage={stage_text}; last candidate={candidate_text}"
    row = {"at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "mode": "run", "action": "STALLED", "reason": reason, "source": source_text, "version": version_text, "dry_run": False}
    if base and base != "unknown": row["base"] = board_text(base, 80)
    try:
        log_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with open(log_path, "a", encoding="utf-8") as h: h.write(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n")
    except OSError: pass
    try: page_dispatch(root, log_path, row, env)
    except (OSError, RuntimeError, ValueError, sqlite3.Error): pass
    return True
def stall_identity(pid: int) -> str:
    try: result = run(["ps", "-p", str(pid), "-o", "lstart="], deadline_s=1.0, max_output_bytes=2048)
    except Exception: return ""
    return " ".join(result.stdout.decode("utf-8", "replace").split()) if successful(result) else ""
def stall_alive(pid: int) -> bool:
    try: os.kill(pid, 0); return True
    except PermissionError: return True
    except OSError: return False
def autocut_stall_watch_main(root: Path, log_arg: str, state_arg: str, claims_arg: str, run_key: str, pid_arg: str, start: str, cycle_arg: str) -> int:
    try: pid = int(pid_arg); cycle = float(cycle_arg)
    except ValueError: return 0
    if pid <= 1 or not start or not (0 < cycle < 1000000000) or cycle != cycle: return 0
    detach_closed()
    if stall_identity(pid) != start: return 0
    deadline = time.monotonic() + cycle
    while stall_alive(pid):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            if stall_identity(pid) == start: stall_record(root, Path(log_arg).resolve(), Path(state_arg).resolve(), Path(claims_arg).resolve(), run_key, cycle, dict(os.environ))
            return 0
        time.sleep(min(remaining, 0.05 if cycle <= 5 else 0.5))
    return 0
def stable_tree(root: Path, sha: str) -> str | None:
    try: tree = git(root, "rev-parse", f"{sha}^{{tree}}"); return tree if OID.fullmatch(tree) else None
    except (RuntimeError, OSError, ValueError): return None
def stable_log_pointer(root: Path, sha: str, evidence: dict) -> str:
    if (tree := stable_tree(root, sha)): return f"{tree}.main.*.log {STORE_NOTE}"
    if isinstance(evidence.get("log"), str) and evidence.get("log"): return f"*.main.*.log in {board_sanitize(str(Path(evidence['log']).parent))}"
    return f"*.main.*.log {STORE_NOTE}"
def notify(root: Path, sha: str, owner: str | None, evidence: dict | None) -> bool:
    author = trailer(root, sha, "Agent", PROFILE) or owner
    mention = f"@[local:user:josh+{author.lower()}] " if author else ""
    status = "FAIL" if evidence is not None else "PENDING/OVERDUE"
    if evidence is None:
        detail = "No verified terminal main-suite verdict after 60 minutes."
    else:
        file_ref = board_text(evidence.get("file") or "unknown", 160)
        log_ref = board_text(stable_log_pointer(root, sha, evidence), 240)
        detail = f"First failing file: {file_ref}. Log: {log_ref}"
    args = ["vb", "post", "omp-kit", f"{mention}VERDICT {sha} {status}. {detail}"[:BOARD_POST_LIMIT],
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
            expected: str | None, base: str | None, owner: str | None, exact: bool = False) -> None:
    with db:
        db.execute("BEGIN IMMEDIATE")
        saved = db.execute("SELECT sha FROM frontier WHERE id=1").fetchone()
        indices = {sha: i for i, (sha, _) in enumerate(rows)}
        if exact:
            if expected is None or expected not in indices: raise RuntimeError(f"exact qualification requires {expected} on hosted first-parent main")
            try: pending = db.execute("SELECT sha FROM requests WHERE done=0 AND sha != ? LIMIT 1", (expected,)).fetchone()
            except sqlite3.Error: raise RuntimeError("pending qualification requests are unreadable; exact qualification refused") from None
            if pending is not None: raise RuntimeError(f"another qualification request {pending[0]} is still open; exact qualification refused")
            db.execute("INSERT OR IGNORE INTO requests(sha, created) VALUES (?, ?)", (expected, int(time.time())))
            if owner is not None: db.execute("UPDATE requests SET owner=COALESCE(owner, ?) WHERE sha=?", (owner, expected))
            db.execute("INSERT OR REPLACE INTO frontier(id, sha) VALUES (1, ?)", (expected,))
            return
        if saved is not None and saved[0] not in indices:
            rows = first_parent(root)
            indices = {sha: i for i, (sha, _) in enumerate(rows)}
            if saved[0] not in indices: raise RuntimeError(f"hosted main no longer includes frontier {saved[0]}")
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
            first = indices[expected]
            through = indices.get(base, first + 1)
            stop = max(stop, first + 1, through)
        now = int(time.time())
        db.executemany("INSERT OR IGNORE INTO requests(sha, created) VALUES (?, ?)",
                       ((sha, now) for sha, _ in reversed(rows[:stop])))
        if owner is not None:
            db.execute("UPDATE requests SET owner=COALESCE(owner, ?) WHERE sha=?", (owner, expected))
        db.execute("INSERT OR REPLACE INTO frontier(id, sha) VALUES (1, ?)", (rows[0][0],))
def refusal_label(result: RunResult, text: str) -> str:
    lower = text.lower()
    if "suite_lease" in lower or "no suite lease" in lower: kind = "LEASE_REFUSED"
    elif "resource_deferred" in lower or "admission" in lower or "heavy-work" in lower or "heavy_" in lower: kind = "ADMISSION_REFUSED"
    elif "unable to access" in lower or "could not resolve host" in lower or "could not read from remote" in lower or "fatal: repository" in lower or "transport" in lower: kind = "TRANSPORT_REFUSED"
    elif result.timed_out: kind = "EXECUTION_TIMEOUT"
    elif result.killed: kind = "EXECUTION_KILLED"
    else: kind = "EXECUTION_REFUSED"
    detail = " ".join(text.split())[:240]; return f"{kind}: {detail}" if detail else f"{kind}: rc={result.rc}"
def judge_with_reason(root: Path, sha: str) -> tuple[dict | None, str | None]:
    cap = 16 << 20
    remaining = {"stdout": cap, "stderr": cap}
    tail = bytearray()
    def relay(stream: str, chunk: bytes) -> None:
        tail.extend(chunk); kept = min(remaining[stream], len(chunk))
        del tail[:max(0, len(tail) - 65536)]
        if kept == 0: return
        remaining[stream] -= kept; output = sys.stdout.buffer if stream == "stdout" else sys.stderr.buffer
        output.write(chunk if kept == len(chunk) else chunk[:kept]); output.flush()
    result = run(["omp-kit", "heavy", "--label", "release-verdict", "--lane", "remote-verdict", "--max-runtime", str(RUN_S), "--",
                  *producer("--commit", sha, "--no-fetch")],
                 cwd=root, env=producer_env(root), deadline_s=RUN_S, max_output_bytes=cap,
                 on_output=relay)
    if result.stream_dropped_bytes or result.sink_error is not None:
        log("qualification progress delivery was incomplete; use the retained verdict log")
    evidence = readback(root, sha); reason = None
    if evidence is None:
        reason = refusal_label(result, tail.decode("utf-8", "replace")); log(f"qualification did not complete for {sha} rc={result.rc} timed_out={result.timed_out}")
    elif evidence["result"] == "PASS" and (root / "src/release-ready.ts").is_file():
        ready = run(["bun", str(root / "src/release-ready.ts"), "--repo", str(root)], cwd=root, deadline_s=120); sys.stdout.buffer.write(ready.stdout); sys.stderr.buffer.write(ready.stderr)
    return evidence, reason
def judge(root: Path, sha: str) -> dict | None: return judge_with_reason(root, sha)[0]
def record_refusal(db: sqlite3.Connection, root: Path, sha: str, reason: str) -> None: db.execute("UPDATE requests SET reason=?, overdue=0 WHERE sha=? AND done=0", (reason, sha)); db.commit(); log(f"qualification refused for {sha}: {reason}")
def settle(db: sqlite3.Connection, root: Path, sha: str, owner: str | None, evidence: dict,
           notify_fail: bool = True) -> None:
    if evidence["result"] == "PASS" or not notify_fail or notify(root, sha, owner, evidence):
        with db: db.execute("UPDATE requests SET done=1, reason=NULL WHERE sha=?", (sha,))
        log(f"qualification finished for {sha} {evidence['result']}")
def covered(db: sqlite3.Connection, shas: list[str], tip: str) -> None:
    for sha in shas:
        if sha == tip:
            continue
        with db: db.execute("UPDATE requests SET done=1, reason=NULL WHERE sha=?", (sha,))
        log(f"covered by {tip}: {sha}")
def attach_culprit(root: Path, sha: str, evidence: dict | None) -> bool:
    files = culprit_files(root, evidence)
    if not files:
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
    path = (evidence or {}).get("log")
    if not isinstance(path, str) or not path:
        return []
    result = run(["python3", "-B", str(Path(__file__).resolve().with_name("full-suite-verdict-store.py")),
                  "failing-tests", "--log", path],
                 deadline_s=120, max_output_bytes=1 << 20, stdin=b"")
    if not successful(result):
        log(f"culprit files unreadable from {path}: {result.stderr.decode().strip()[:200] or f'rc {result.rc}'}")
        return []
    names = []
    for line in result.stdout.decode(errors="replace").splitlines():
        token = line.strip().split(" ", 1)[0] if line.strip() else ""
        if token.startswith(("RED", "GREEN", "(fail)")) or "/" not in token:
            continue
        if token.endswith((".ts", ".tsx", ".py", ".sh")) and token not in names:
            names.append(token)
    return names[:20]
def newest_pass(root: Path, order: list[str]) -> int | None:
    for index in range(len(order) - 1, -1, -1):
        evidence = readback(root, order[index])
        if evidence is not None and evidence["result"] == "PASS":
            return index
    return None
def bisect(db: sqlite3.Connection, root: Path, order: list[str], owners: dict[str, str | None],
           tip: str, tip_evidence: dict) -> str | None:
    full = [*order, tip]
    evidence_at: dict[str, dict] = {tip: tip_evidence}
    lo, hi = 0, len(full) - 1
    while lo < hi:
        middle = (lo + hi) // 2
        sha = full[middle]
        evidence = readback(root, sha)
        if evidence is None:
            evidence, reason = judge_with_reason(root, sha)
            if evidence is None:
                if reason: record_refusal(db, root, sha, reason)
                log(f"bisect could not judge {sha}; the batch stays open for the next run")
                return None
        evidence_at[sha] = evidence
        if evidence["result"] == "PASS":
            settle(db, root, sha, owners.get(sha), evidence, notify_fail=False)
            lo = middle + 1
        else:
            hi = middle
    culprit = full[lo]
    evidence = evidence_at.get(culprit)
    if evidence is None:
        evidence = readback(root, culprit)
        if evidence is None:
            evidence, reason = judge_with_reason(root, culprit)
            if evidence is None:
                if reason: record_refusal(db, root, culprit, reason)
                log(f"bisect could not judge the culprit {culprit}; the batch stays open for the next run")
                return None
    if evidence["result"] == "FAIL":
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
        with db: db.execute("UPDATE requests SET done=1, reason=NULL WHERE sha=?", (sha,))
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
            finished_sha, finished_evidence, finished_reason = None, None, None
            tip_read_back = False
            progressed = False
            if active is not None and active[1].done():
                finished_evidence, finished_reason = active[1].result(timeout=0)
                finished_sha = active[0]
                active = None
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
            rows = db.execute("SELECT sha, created, owner, overdue, reason FROM requests WHERE done=0"
                              " ORDER BY sha = (SELECT sha FROM frontier WHERE id=1) DESC, id DESC").fetchall()
            now = int(time.time())
            if finished_sha is not None:
                tip = db.execute("SELECT sha FROM frontier WHERE id=1").fetchone()
                tip_sha = tip[0] if tip is not None else None
                if finished_evidence is None and finished_reason is not None:
                    record_refusal(db, root, finished_sha, finished_reason)
                elif finished_sha == tip_sha and finished_evidence is not None:
                    verdict_kind = apply_tip_verdict(db, root, rows, finished_sha, finished_evidence,
                                                     terminal_seen, settle_tip=not tip_read_back)
                    progressed = True
                    if verdict_kind == "left-open":
                        log("batch left open: the bisect could not judge a midpoint")
                        return
            for sha, created, owner, overdue, reason in rows:
                if sha in terminal_seen or reason is not None or (sha == finished_sha and finished_evidence is None and finished_reason is not None):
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
                        with db: db.execute("UPDATE requests SET overdue=1 WHERE sha=?", (sha,))
                        progressed = True
            tip = db.execute("SELECT sha FROM frontier WHERE id=1").fetchone()
            tip_sha = tip[0] if tip is not None else None
            if active is None and tip_sha is not None and tip_sha not in attempted and tip_sha not in terminal_seen:
                settled = db.execute("SELECT done FROM requests WHERE sha=?", (tip_sha,)).fetchone()
                evidence = readback(root, tip_sha) if settled is not None and settled[0] == 1 else None
                if evidence is not None:
                    terminal_seen.add(tip_sha)
                    progressed = True
                else:
                    active = (tip_sha, pool.submit(judge_with_reason, root, tip_sha))
                    attempted.add(tip_sha)
                    progressed = True
                    log(f"qualification started for {tip_sha}")
            if active is None:
                with db:
                    db.execute("BEGIN IMMEDIATE")
                    pending = db.execute("SELECT sha, overdue FROM requests WHERE done=0").fetchall()
                    open_shas = [sha for sha, _ in pending if sha not in terminal_seen]
                    if not open_shas:
                        lock.release()
                        return
                    if not progressed:
                        stalled = sorted(attempted & set(open_shas)) or open_shas
                        log(f"no progressable requests remain for {', '.join(stalled)}; releasing worker lock")
                        lock.release()
                        return
            time.sleep(1)
    log("worker deadline reached; unresolved requests remain durable")
def commit_exact(state, root, rows, expected, base, owner) -> bool:
    path = state / "requests-v1.sqlite3"
    with closing(sqlite3.connect(path, timeout=60)) as db: db.executescript(SCHEMA); enqueue(db, root, rows, expected, base, owner, exact=True)
    return True
def detach(commit=None) -> None:
    if os.environ.get("OMP_KIT_RELEASE_VERDICT_FOREGROUND") == "1":
        if commit is not None and not commit():
            raise RuntimeError("release-verdict: exact qualification commit was not acknowledged")
        return
    read_fd, write_fd = os.pipe()
    pid = os.fork()
    if pid:
        os.close(write_fd)
        try:
            ok = os.read(read_fd, 1) == b"1"
        finally:
            os.close(read_fd)
        os._exit(0 if ok else 1)
    os.close(read_fd); ok = False
    try:
        os.setsid(); sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
        import pysafe  # noqa: E402  (sibling module; released and checkout layouts both keep it beside this file)
        pysafe.reaper_child_reset()
        ok = commit() if commit is not None else True
    finally:
        try:
            os.write(write_fd, b"1" if ok else b"0")
        finally:
            os.close(write_fd)
def record_timestamp(value: object) -> float | None:
    if not isinstance(value, str) or not value: return None
    try: parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError: return None
    if parsed.tzinfo is None: parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.timestamp()
POLICY_STORE_BLOB = "f9782fe618353d48f7af4538b40b74fb2dd5d704"
def status_cutover_rank(root: Path, rows: list[tuple[str, str]]) -> int | None:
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
    return cutover_rank is None or rank > cutover_rank
def stored_status(root: Path) -> dict | None:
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
    if len(argv) >= 3 and argv[1] == "--autocut-page":
        return autocut_page_main(Path(argv[2]).resolve(), argv[3] if len(argv) > 3 else None)
    if len(argv) >= 3 and argv[1] == "--release-publish-record":
        return publish_record_main(Path(argv[2]).resolve(), argv[3] if len(argv) > 3 else None)
    if len(argv) >= 10 and argv[1] == "--autocut-stall-watch":
        return autocut_stall_watch_main(Path(argv[2]).resolve(), argv[3], argv[4], argv[5], argv[6], argv[7], argv[8], argv[9])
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
    exact = os.environ.get("OMP_KIT_RELEASE_VERDICT_EXACT") == "1"
    exact_tree = os.environ.get("OMP_KIT_RELEASE_VERDICT_EXACT_TREE") or None
    if exact and (expected is None or not OID.fullmatch(expected)):
        raise SystemExit("release-verdict: exact qualification requires an exact commit")
    if not exact:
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
    if exact and exact_tree and git(root, "rev-parse", f"{expected}^{{tree}}") != exact_tree:
        log(f"{expected} does not match admitted exact tree {exact_tree}; exact qualification refused")
        return 1
    if exact:
        detach(lambda: commit_exact(state, root, rows, expected, base, owner))
    with closing(sqlite3.connect(state / "requests-v1.sqlite3", timeout=60)) as db:
        db.executescript(SCHEMA); migrate(db)
        if not exact:
            enqueue(db, root, rows, expected, base, owner, exact=False)
        try:
            lock = private_lock({"namespace": "release-qualification", "name": "worker"},
                                state_dir=str(state), deadline_s=0)
        except PrivateLockError as error:
            if error.code == "DEADLINE":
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

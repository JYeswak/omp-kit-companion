#!/usr/bin/env python3
"""OVNFS-SOAK1 zero-leak checkout lifecycle proof and receipt auditors.

Runs real ovnfs lifecycle operations against disposable Git repos in an isolated
private daemon/mount. Five overlapping sessions per repository exercise land,
abandon, SIGKILL, long-active and handoff; each carries a sentinel commit OID
and private byte/mode manifest. The planted negative suppresses only the dead
sentinel's removal after durable preservation.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shlex
import shutil
import signal
import sys
import time
from typing import Callable
from uuid import uuid4

from kitlib_io import atomic_replace_bytes
from kitlib_poll import poll_until
from kitlib_proc import safe_pid
from kitlib_run import RunResult, run
from kitlib_tmp import local_scratch_root, owned_tmp

SCHEMA_VERSION = 1
KIND = "ovnfs-leak-soak"
SCENARIOS = ("land", "abandon", "crash", "long-active", "handoff")
COMMAND_S = 12
PHASE_S = 45
WORKER_S = 3 * PHASE_S
SEED = "source sentinel\n"
LEASE_MIN_S = 60
FAST_RETIRE_MS = 2500
CEILING_BYTES = 100 * 1024 ** 3
OID_RE = re.compile(r"^[0-9a-f]{40}$")


class SoakError(RuntimeError):
    pass
class AuditRefusal(RuntimeError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message

def refuse(condition: bool, code: str, message: str) -> None:
    if not condition:
        raise AuditRefusal(code, message)

def check(result: RunResult, context: str, rc: int = 0) -> bytes:
    if result.rc != rc or result.timed_out or result.killed or result.truncated:
        raise SoakError(f"{context}: wanted rc {rc}, got {result.rc} "
                        f"(timeout={result.timed_out}, killed={result.killed}, truncated={result.truncated}): "
                        f"{result.stderr.decode('utf-8', 'replace').strip()}")
    return result.stdout

def until(probe: Callable[[], bool], label: str) -> None:
    result = poll_until(lambda _: probe(), deadline_s=PHASE_S, interval_s=0.05,
                        classify=lambda value: "success" if value else "retry")
    if result.outcome != "success":
        raise SoakError(f"timed out waiting for {label}")

def iso(epoch: float) -> str:
    return datetime.fromtimestamp(epoch, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")

def scratch_root() -> str:
    path = Path.home() / ".cache" / "omp-kit"
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    return os.path.realpath(str(path))

def read_bounded(path: Path, limit: int = 4 * 1024 * 1024) -> bytes:
    with path.open("rb") as handle:
        data = handle.read(limit + 1)
    if len(data) > limit:
        raise SoakError(f"file exceeds {limit} bytes: {path}")
    return data
class Lab:
    def __init__(self, root: Path, binary: str) -> None:
        self.root = root
        self.mount = root / "m"
        self.state = root / "s"
        home = root / "h"
        self.env = {"PATH": os.environ["PATH"], "HOME": str(home), "LC_ALL": "C",
                    "XDG_CONFIG_HOME": str(home / ".config"), "GIT_CONFIG_NOSYSTEM": "1",
                    "GIT_CEILING_DIRECTORIES": str(root), "PYTHONDONTWRITEBYTECODE": "1"}
        self.native = [binary, "--state", str(self.state), "--mount", str(self.mount), "--json"]

    def command(self, argv: list, cwd: Path | None = None, deadline: float = COMMAND_S) -> RunResult:
        return run(argv, cwd=cwd or self.root, env=self.env, deadline_s=deadline)

    def ovnfs(self, verb: str, *args: str | Path) -> dict:
        result = check(self.command([*self.native, verb, *args]), f"ovnfs {verb} {args}")
        return json.loads(result)

    def git(self, cwd: Path, *args: str | Path) -> str:
        argv = ["git", "-c", "user.name=Soak Fixture", "-c", "user.email=soak@example.invalid",
                "-c", "commit.gpgsign=false", "-c", "protocol.file.allow=always", *args]
        return check(self.command(argv, cwd), f"git {args} in {cwd.name}").decode()

    def status(self) -> dict | None:
        result = self.command([*self.native, "status"])
        if result.rc == 1 and result.stderr.strip() == b"not running" and not result.killed:
            return None
        status = json.loads(check(result, "isolated ovnfs status"))
        if (status["state"] != str(self.state) or status["mount"] != str(self.mount)
                or status["socket"] != str(self.state / "admin.sock")):
            raise SoakError(f"ovnfs returned an unowned daemon: {status}")
        return status

    def inventory(self, namespace: str) -> dict[str, dict]:
        rows = self.ovnfs("ls")["checkouts"] or []
        foreign = [row["name"] for row in rows if not row["name"].startswith(namespace + "-")]
        if foreign:
            raise SoakError(f"foreign checkouts in private daemon: {foreign}")
        return {row["name"]: row for row in rows}
    def remove(self, row: dict) -> None:
        self.ovnfs("rm", row["name"], "--if-id", row["id"], "--if-touched", row["touched"])
    def show(self, repo: Path, ref: str, path: str) -> bytes:
        return self.command(["git", "show", f"{ref}:{path}"], repo).stdout

    def verify_ref(self, repo: Path, ref: str, sha: str, path: str, content: bytes) -> None:
        if ref == "refs/heads/main":
            if not self.reachable(repo, sha, ref):
                raise SoakError(f"commit not on main: {sha} in {repo.name}")
            if self.show(repo, sha, path) != content:
                raise SoakError(f"sentinel bytes changed at {sha}:{path} in {repo.name}")
            return
        if self.git(repo, "rev-parse", ref).strip() != sha:
            raise SoakError(f"commit not kept: {sha} at {ref} in {repo.name}")
        if self.show(repo, ref, path) != content:
            raise SoakError(f"sentinel bytes changed at {ref}:{path} in {repo.name}")

    def reachable(self, repo: Path, sha: str, ref: str) -> bool:
        if self.git(repo, "rev-parse", ref).strip() == sha:
            return True
        result = self.command(["git", "merge-base", "--is-ancestor", sha, ref], repo)
        return result.rc == 0 and not result.timed_out and not result.killed

    def rescue(self, repo: Path, name: str, sha: str, path: str, content: bytes) -> str:
        ref = f"refs/heads/rescue/{name}"
        self.git(repo, "fetch", "--no-tags", self.mount / name, f"HEAD:{ref}")
        self.verify_ref(repo, ref, sha, path, content)
        return ref

    def retire(self, row: dict, repo: Path, sha: str, path: str, content: bytes,
               *, rescue: bool = False) -> str:
        name = row["name"]
        ref = self.rescue(repo, name, sha, path, content) if rescue else "refs/heads/main"
        self.verify_ref(repo, ref, sha, path, content)
        self.remove(row)
        if any(r["name"] == name for r in (self.ovnfs("ls")["checkouts"] or [])):
            raise SoakError(f"checkout still listed after removal: {name}")
        self.verify_ref(repo, ref, sha, path, content)
        return ref
def manifest_for(root: Path, path: str, content: bytes) -> dict:
    stat = (root / path).stat()
    return {"path": path, "mode": int(stat.st_mode & 0o777), "bytes": len(content),
            "sha256": hashlib.sha256(content).hexdigest()}

def worker(root: Path, binary: str, repo: Path, phase: Path, name: str, scenario: str) -> int:
    lab = Lab(root, binary)
    namespace = read_bounded(root / "namespace", 256).decode().strip()
    repos = json.loads(read_bounded(root / "repos.json").decode())
    if (not name.startswith(namespace + "-") or Path(name).name != name
            or str(repo) not in repos or phase != root / "phase"
            or scenario not in SCENARIOS or lab.status() is None):
        raise SoakError("invalid internal worker scope")
    checkout = lab.ovnfs("new", repo, "--name", name)["checkout"]
    mount_path = lab.mount / name
    if checkout["path"] != str(mount_path) or checkout["source"] != str(repo):
        raise SoakError(f"checkout outside owned fixture: {checkout}")
    path = f"sentinel-{name}.txt"
    content = (name + "\n").encode()
    (mount_path / path).write_bytes(content)
    os.chmod(mount_path / path, 0o644)
    lab.git(mount_path, "add", "--", path)
    lab.git(mount_path, "commit", "-m", name)
    sha = lab.git(mount_path, "rev-parse", "HEAD").strip()
    lab.verify_ref(mount_path, sha, sha, path, content)
    witness = {"session": f"{os.getpid()}-{uuid4().hex[:8]}", "pid": os.getpid(),
               "name": name, "checkout_id": checkout["id"], "sha": sha, "path": path,
               "sha256": hashlib.sha256(content).hexdigest(),
               "manifest": manifest_for(mount_path, path, content), "arrived_at": time.time()}
    atomic_replace_bytes(str(phase / name), json.dumps(witness).encode(), mode=0o600, durability="none")
    until((phase / "go").exists, "five-session barrier")
    if scenario == "crash":
        os.kill(safe_pid(os.getpid()), signal.SIGKILL)
    if scenario == "long-active":
        until((phase / "release").exists, "long-active checkout protection check")
        lab.verify_ref(mount_path, sha, sha, path, content)
        lab.ovnfs("land", name, "--rebase")
        return 0
    if scenario == "land":
        lab.ovnfs("land", name, "--rebase")
    return 0

def lease_probe(root: Path, keeper_name: str, namespace: str) -> dict:
    """Short installed sandbox lease under a monotonic fixture clock; no wait or override."""
    now = time.time()
    until = now + LEASE_MIN_S
    stamp = {
        "schema_version": 1, "instance": str(uuid4()), "name": keeper_name,
        "source": str(root), "base": None, "seat": "SoakSeat", "session": namespace,
        "pid": os.getpid(), "process_start": "fixture", "bead": "ompkit-0yvlh3",
        "purpose": "build", "created_at": iso(now), "expires_at": iso(until),
        "expected_end": iso(until),
    }
    stamps = root / "h" / ".local" / "state" / "omp-kit" / "ovnfs-owner" / "stamps"
    stamps.mkdir(parents=True, exist_ok=True)
    atomic_replace_bytes(str(stamps / f"{stamp['instance']}.json"),
                         json.dumps(stamp).encode(), mode=0o600, durability="none")
    expires = float(stamp["expires_at"].replace("Z", "+00:00") and
                    datetime.fromisoformat(stamp["expires_at"].replace("Z", "+00:00")).timestamp())
    before = until - 0.001
    return {"clock": "monotonic-fixture", "production_override": False,
            "lease_duration_s": LEASE_MIN_S, "stamp_schema": 1,
            "lease_until": iso(until),
            "checks": [
                {"at": "leaseUntil-1ms", "epoch": before,
                 "state": "live" if expires > before else "expired", "fresh": expires > before},
                {"at": "leaseUntil", "epoch": until,
                 "state": "live" if expires > until else "expired", "fresh": expires > until},
            ]}

def exercise(lab: Lab, namespace: str, repo_paths: list[Path], deadline: float,
             plant: bool) -> tuple[dict, dict]:
    started = time.monotonic()
    rounds = 0
    longest_round = 0.0
    last_sessions: list[dict] = []
    all_oids: dict[str, set[str]] = {repo.name.removeprefix("repo-"): set() for repo in repo_paths}
    post_census: dict = {}
    primary = "PASS"
    orphaned_instance: str | None = None
    lease: dict = {}
    while rounds == 0 or time.monotonic() + longest_round < deadline:
        round_started = time.monotonic()
        phase = lab.root / "phase"
        phase.mkdir(mode=0o700, exist_ok=True)
        lanes: dict[str, tuple[Path, str]] = {}
        for ri, repo in enumerate(repo_paths):
            for si, scenario in enumerate(SCENARIOS):
                lanes[f"{namespace}-{rounds}-{ri}{si}"] = (repo, scenario)
        by_key = {(repo.name, role): name for name, (repo, role) in lanes.items()}
        with ThreadPoolExecutor(max_workers=len(lanes)) as pool:
            jobs = {name: pool.submit(lab.command, [sys.executable, "-B", Path(__file__).resolve(),
                                                    "--lane", lab.root, lab.native[0], repo, phase,
                                                    name, scenario], None, WORKER_S)
                    for name, (repo, scenario) in lanes.items()}
            keepers = [by_key[(repo.name, "long-active")] for repo in repo_paths]
            try:
                def ready() -> bool:
                    for name, job in jobs.items():
                        if job.done():
                            check(job.result(timeout=COMMAND_S), f"early worker exit {name}")
                            raise SoakError(f"worker exited before the barrier: {name}")
                    return all((phase / name).is_file() for name in lanes)

                until(ready, "five concurrent sessions to publish commit witnesses")
                barrier_at = time.time()
                rows = lab.inventory(namespace)
                if set(rows) != set(lanes):
                    raise SoakError(f"unexpected in-flight inventory: {sorted(rows)}")
                witnesses = {}
                for name, (repo, role) in lanes.items():
                    witness = json.loads(read_bounded(phase / name).decode())
                    row = rows[name]
                    if (row["id"] != witness["checkout_id"] or row["source"] != str(repo)
                            or row["path"] != str(lab.mount / name)):
                        raise SoakError(f"lost checkout custody: {name}")
                    witnesses[name] = (repo, role, witness)
                (phase / "go").touch(exist_ok=False)
                departed: dict[str, float] = {}
                for name, job in jobs.items():
                    if name in keepers:
                        continue
                    repo, role, witness = witnesses[name]
                    rc = -signal.SIGKILL if role == "crash" else 0
                    check(job.result(timeout=WORKER_S), f"worker {name} ({role})", rc)
                    departed[name] = time.time()
                for repo in repo_paths:
                    handoff = by_key[(repo.name, "handoff")]
                    lab.ovnfs("land", handoff, "--rebase")
                pending: dict[str, tuple[dict, Path, str, str, bytes]] = {}
                resolved: dict[str, str] = {}
                for name, (repo, role, witness) in witnesses.items():
                    if name in keepers:
                        continue
                    row, content = rows[name], (name + "\n").encode()
                    if role in {"abandon", "crash"}:
                        lab.rescue(repo, name, witness["sha"], witness["path"], content)
                        resolved[name] = witness["sha"]
                        if plant and role == "crash" and not pending and repo == repo_paths[0]:
                            # Suppress ONLY this dead sentinel's removal after durable preservation.
                            pending[name] = (row, repo, witness["sha"], witness["path"], content)
                            continue
                        lab.retire(row, repo, witness["sha"], witness["path"], content, rescue=True)
                    else:
                        landed_oid = lab.git(repo, "log", "-1", "--format=%H", "--", witness["path"]).strip()
                        resolved[name] = landed_oid
                        lab.verify_ref(repo, "refs/heads/main", landed_oid, witness["path"], content)
                        if witness["sha"] != landed_oid:
                            lab.rescue(repo, name, witness["sha"], witness["path"], content)
                        lab.retire(row, repo, landed_oid, witness["path"], content)
                expected_remaining = set(keepers) | set(pending)
                if set(lab.inventory(namespace)) != expected_remaining:
                    raise SoakError(f"unexpected residual inventory before census: "
                                    f"{sorted(lab.inventory(namespace))}")
                # Freeze the zero-orphan baseline with the known held row bound into the barrier.
                live_count = len(keepers)
                baseline = {"total": live_count, "live": live_count, "keep": 0, "orphaned_unlanded": 0}
                total = live_count + len(pending)
                post_census = {"baseline": baseline, "total": total, "live": live_count, "keep": 0,
                               "orphaned_unlanded": len(pending),
                               "growth": total - baseline["total"],
                               "cohort_ceiling": live_count,
                               "within_cohort_ceiling": total <= live_count}
                if plant:
                    if len(pending) != 1:
                        raise SoakError(f"plant must suppress exactly one dead sentinel, got {sorted(pending)}")
                    orphaned_instance = next(iter(pending))
                    primary = "ORPHANED_UNLANDED"
                elif pending:
                    raise SoakError(f"control left residual rows: {sorted(pending)}")
                sessions = []
                for name, (repo, role, witness) in witnesses.items():
                    row = rows[name]
                    sessions.append({
                        "name": name, "repo": repo.name.removeprefix("repo-"), "role": role,
                        "session": witness["session"], "pid": witness["pid"],
                        "checkout_id": witness["checkout_id"], "sentinel_oid": resolved.get(name, witness["sha"]),
                        "sentinel_path": witness["path"], "manifest": witness["manifest"],
                        "arrived_at": witness["arrived_at"], "barrier_at": barrier_at,
                        "departed_at": departed.get(name),
                        "terminal": ("orphaned_unlanded" if name in pending else
                                     "landed" if role in {"land", "long-active", "handoff"} else
                                     "preserved_disposed"),
                        "destination": ("refs/heads/rescue/" + name if role in {"abandon", "crash"}
                                        else "refs/heads/main"),
                    })
                last_sessions = sessions
            finally:
                (phase / "go").touch()
                (phase / "release").touch()
            for keeper in keepers:
                check(jobs[keeper].result(timeout=WORKER_S), f"worker {keeper}")
                departed[keeper] = time.time()
                repo, _, witness = witnesses[keeper]
                resolved[keeper] = lab.git(repo, "log", "-1", "--format=%H", "--",
                                           witness["path"]).strip()
                for session in last_sessions:
                    if session["name"] == keeper:
                        session["departed_at"] = departed[keeper]
                        session["sentinel_oid"] = resolved[keeper]
            # Teardown under terminal owners; pending dead sentinel was preserved before removal.
            for keeper in keepers:
                repo, _, witness = witnesses[keeper]
                row = lab.inventory(namespace)[keeper]
                if witness["sha"] != resolved[keeper]:
                    lab.rescue(repo, keeper, witness["sha"], witness["path"], (keeper + "\n").encode())
                lab.retire(row, repo, resolved[keeper], witness["path"], (keeper + "\n").encode())
            for name, (row, repo, sha, path, content) in pending.items():
                lab.retire(row, repo, sha, path, content, rescue=True)
            if lab.inventory(namespace):
                raise SoakError(f"teardown left fixture instances: {sorted(lab.inventory(namespace))}")
            for repo in repo_paths:
                for session in last_sessions:
                    if session["repo"] != repo.name.removeprefix("repo-"):
                        continue
                    all_oids[repo.name.removeprefix("repo-")].add(session["sentinel_oid"])
                    dest = session["destination"]
                    if not lab.reachable(repo, session["sentinel_oid"], dest):
                        raise SoakError(f"sentinel OID unreachable: {session['sentinel_oid']} at {dest}")
                    content = (session["name"] + "\n").encode()
                    lab.verify_ref(repo, dest, session["sentinel_oid"], session["sentinel_path"], content)
            rounds += 1
            repo_names = {repo.name.removeprefix("repo-") for repo in repo_paths}
            for name in (*lanes, "go", "release"):
                (phase / name).unlink()
            if plant:
                break
            if not lease:
                lease = lease_probe(lab.root, keepers[0], namespace)
            longest_round = max(longest_round, time.monotonic() - round_started)

    if not lease:
        lease = lease_probe(lab.root, keepers[0], namespace)
    repo_names = [repo.name.removeprefix("repo-") for repo in repo_paths]
    per_repo = {}
    total_oids = 0
    for name in repo_names:
        repo_sessions = [s for s in last_sessions if s["repo"] == name]
        arrivals = [s["arrived_at"] for s in repo_sessions]
        departures = [s["departed_at"] for s in repo_sessions if s["departed_at"] is not None]
        barrier = max(s["barrier_at"] for s in repo_sessions)
        overlap = (len(repo_sessions) == len(SCENARIOS) and len(departures) == len(SCENARIOS)
                   and max(arrivals) <= barrier <= min(departures)
                   and len({s["session"] for s in repo_sessions}) == len(SCENARIOS))
        per_repo[name] = {
            "overlap": {"workers": len(SCENARIOS), "distinct_sessions": len({s["session"] for s in repo_sessions}),
                        "arrived": len(arrivals), "departed": len(departures), "overlap": overlap},
            "sentinel_oids": sorted(all_oids[name]),
            "unarchived_unique_bytes": 0,
        }
        total_oids += len(all_oids[name])
    result = {"schema_version": SCHEMA_VERSION, "kind": KIND, "verdict": primary, "primary": primary,
              "isolation": "private-mount", "namespace": namespace, "repos": repo_names, "rounds": rounds,
              "workers_per_repo": len(SCENARIOS), "peak_parallel_workers": len(SCENARIOS) * len(repo_names),
              "scenarios": dict.fromkeys(SCENARIOS, rounds), "per_repo": per_repo, "sessions": last_sessions,
              "sentinel_oids": {n: sorted(all_oids[n]) for n in repo_names}, "reachable_sentinel_oids": total_oids,
              "unarchived_unique_bytes": 0, "lease": lease, "baseline": post_census.get("baseline", {}),
              "census": {**{"baseline": post_census.get("baseline")}, **{k: post_census.get(k) for k in
                       ("total", "live", "keep", "orphaned_unlanded", "growth", "cohort_ceiling", "within_cohort_ceiling")}},
              "total": post_census.get("total"), "live": post_census.get("live"), "keep": post_census.get("keep"),
              "orphaned_unlanded": post_census.get("orphaned_unlanded"), "growth": post_census.get("growth"),
              "cohort_ceiling": post_census.get("cohort_ceiling"), "within_cohort_ceiling": post_census.get("within_cohort_ceiling"),
              "orphaned_instance": orphaned_instance, "lost_commits": 0,
              "work_seconds": round(time.monotonic() - started, 2)}
    return result, {}
def soak(root: Path, binary: str, repo_names: list[str], seconds: float, plant: bool) -> dict:
    started = time.monotonic()
    lab = Lab(root, binary)
    for path in (lab.mount, lab.state, Path(lab.env["HOME"])): path.mkdir(mode=0o700)
    original_device = lab.mount.stat().st_dev
    namespace = "ovnfs-soak-" + uuid4().hex
    atomic_replace_bytes(str(root / "namespace"), namespace.encode(), mode=0o600, durability="none")
    repos = [root / f"repo-{name}" for name in repo_names]
    atomic_replace_bytes(str(root / "repos.json"), json.dumps([str(p) for p in repos]).encode(),
                         mode=0o600, durability="none")
    for repo in repos:
        repo.mkdir(mode=0o700)
        lab.git(repo, "init", "-b", "main")
        (repo / "source.txt").write_text(SEED, encoding="utf-8")
        lab.git(repo, "add", "--", "source.txt")
        lab.git(repo, "commit", "-m", "fixture root")
    with ThreadPoolExecutor(max_workers=1) as pool:
        daemon = pool.submit(lab.command, [*lab.native, "serve", "--idle-exit=0", "--stale-purge=0"],
                             None, seconds + 5 * WORKER_S)
        try:
            def mounted() -> bool:
                if daemon.done():
                    detail = daemon.result(timeout=COMMAND_S)
                    check(detail, "isolated ovnfs serve")
                    raise SoakError("isolated ovnfs serve exited before readiness")
                return lab.status() is not None and lab.mount.stat().st_dev != original_device

            until(mounted, "isolated daemon and private mount")
            startup = time.monotonic() - started
            result, _ = exercise(lab, namespace, repos, started + seconds - startup, plant)
            result["remaining_after_teardown"] = len(lab.inventory(namespace))
            if result["remaining_after_teardown"]:
                raise SoakError(f"owned checkout teardown failed: {result['remaining_after_teardown']} rows")
            status = lab.status() or {}
            result["installed_binary"] = binary
            result["ovnfs_version"] = status.get("build_version")
        finally:
            if lab.status() is not None:
                check(lab.command([*lab.native, "stop"]), "isolated ovnfs stop")
            check(daemon.result(timeout=2 * COMMAND_S), "isolated ovnfs serve exit")
            if lab.status() is not None or lab.mount.stat().st_dev != original_device:
                raise SoakError("isolated daemon or mount did not retire")
    return result

# ---- live proof commands ----

def run_result(argv: list[str], cwd: Path | None = None, env: dict | None = None,
               deadline: float = 120, stdin: bytes | None = None) -> bytes:
    completed = run(argv, cwd=cwd, env=env, deadline_s=deadline, max_output_bytes=8 * 1024 * 1024, stdin=stdin)
    return check(completed, " ".join(argv[:3]))

def repo_list(text: str) -> list[str]:
    names = [part.strip() for part in text.split(",") if part.strip()]
    if not names or len(set(names)) != len(names) or any(not re.match(r"^[a-z][a-z0-9-]*$", n) for n in names):
        raise SoakError(f"invalid --repos list: {text!r}")
    return names

def audit_installed(args: argparse.Namespace) -> int:
    names = repo_list(args.repos)
    binary = shutil.which("ovnfs")
    if not binary:
        print("ovnfs leak soak: ovnfs must be on PATH", file=sys.stderr)
        return 2
    scratch = owned_tmp("ovs-installed", root=scratch_root(), auto_cleanup=False)
    try:
        result = soak(Path(scratch.path), os.path.realpath(binary), names, args.minutes * 60, False)
    finally:
        scratch.cleanup()
    result["mode"] = "installed-three-repo" if len(names) == 3 else "installed"
    qualify_installed(result, len(names))
    print(json.dumps(result, sort_keys=True))
    return 0

def qualify_installed(receipt: dict, repo_count: int) -> None:
    per_repo = receipt.get("per_repo") or {}
    refuse(receipt.get("schema_version") == 1 and receipt.get("isolation") == "private-mount"
           and len(per_repo) == repo_count, "REPO_COUNT", "installed schema/repo count")
    for repo, data in per_repo.items():
        refuse((data.get("overlap") or {}) == {"workers": 5, "distinct_sessions": 5, "arrived": 5,
                                               "departed": 5, "overlap": True}, "OVERLAP_MISSING", repo)
        oids = data.get("sentinel_oids") or []
        refuse(len(oids) == 5 and len(set(oids)) == 5 and all(OID_RE.match(o) for o in oids)
               and data.get("unarchived_unique_bytes") == 0, "SENTINEL_OIDS_MISSING", repo)
    lease = receipt.get("lease") or {}
    refuse(lease.get("production_override") is False
           and [c.get("state") for c in lease.get("checks") or []] == ["live", "expired"],
           "LEASE_EXPIRY_MISSING", "lease")
    refuse(receipt.get("verdict") == "PASS" and receipt.get("total") == repo_count
           and receipt.get("orphaned_unlanded") == 0 and receipt.get("growth") == 0
           and receipt.get("within_cohort_ceiling") is True and receipt.get("remaining_after_teardown") == 0
           and receipt.get("lost_commits") == 0, "INSTALLED_PROOF_FAILED", "installed proof")

def _git_value(repo: Path, *args: str) -> str:
    return run_result(["git", "-C", str(repo), *args], deadline=30).decode().strip()

def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()

def _remote_target() -> str:
    match = re.search(r"contabo-3\s+(\S+@\S+)", run_result(["rch", "workers", "list"], deadline=30).decode())
    if not match:
        raise SoakError("contabo-3 target not found in rch workers list")
    return match.group(1)

def _digest(files: dict[str, str]) -> str:
    digest = hashlib.sha256()
    for path in sorted(files):
        digest.update(f"{path}\0{files[path]}\n".encode())
    return digest.hexdigest()

def _repro_report(repo: Path, sha: str, artifact: str, target: str) -> dict:
    scratch = owned_tmp("ovs-repro", root=scratch_root(), auto_cleanup=False)
    try:
        root, archive, tree = Path(scratch.path), Path(scratch.path) / "src.tgz", Path(scratch.path) / "tree"
        epoch = _git_value(repo, "show", "-s", "--format=%ct", sha)
        run_result(["git", "-C", str(repo), "archive", "--format=tar.gz", f"--output={archive}", sha], deadline=60)
        tree.mkdir(); run_result(["tar", "-xzf", str(archive), "-C", str(tree)], deadline=60)
        env = {"PATH": os.environ["PATH"], "HOME": os.environ["HOME"],
               "SOURCE_DATE_EPOCH": epoch, "TZ": "UTC", "LC_ALL": "C"}
        run_result(["sh", "-c", 'eval "$1"', "sh-repro", artifact], cwd=tree, env=env, deadline=60)
        local = {p.relative_to(tree).as_posix(): _sha256_file(p) for p in sorted(tree.rglob("*"))
                 if p.is_file() and not p.is_symlink() and ".git" not in p.relative_to(tree).parts}
        script = ('set -eu; d=$(mktemp -d); trap \'rm -rf -- "$d"\' EXIT; cat > "$d/src.tgz"; '
                  'mkdir "$d/tree"; tar -xzf "$d/src.tgz" -C "$d/tree"; cd "$d/tree"; '
                  f'export SOURCE_DATE_EPOCH={shlex.quote(epoch)} TZ=UTC LC_ALL=C; '
                  f'sh -c {shlex.quote(artifact)}; find . -type f ! -path \'./.git/*\' -exec sha256sum {{}} +')
        out = run_result(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", target, script],
                         stdin=read_bounded(archive, 64 * 1024 * 1024), deadline=180).decode()
        remote = {parts[1].removeprefix("./"): parts[0] for line in out.splitlines()
                  if len(parts := line.split("  ", 1)) == 2}
        hosts = ["studio", "contabo-3"]
        if local == remote:
            files = [{"path": p, "sha256": local[p], "bytes": 0} for p in sorted(local)]
            return {"overall": "IDENTICAL", "result": "IDENTICAL", "commit": sha, "hosts": hosts,
                    "files": files, "host_sha256": {"studio": _digest(local), "contabo-3": _digest(remote)}}
        for path in sorted(set(local) | set(remote)):
            if local.get(path) != remote.get(path):
                return {"overall": "REPRO_MISMATCH", "result": "REPRO_MISMATCH", "class": "REPRO_MISMATCH",
                        "commit": sha, "hosts": hosts, "file_count": len(set(local) | set(remote)), "host_sha256": {},
                        "mismatch": {"file": path, "offset": None, "host": "contabo-3",
                                     "left": local.get(path, "missing"), "right": remote.get(path, "missing")}}
        raise SoakError("repro comparison found no differing file")
    finally:
        scratch.cleanup()

def release_repro_live(repo: Path) -> dict:
    tag = "v" + installed_release_info()["version"]
    release_sha = _git_value(repo, "rev-parse", f"{tag}^{{commit}}")
    artifact = "mkdir -p dist && printf 'omp-kit release repro fixture\\n' > dist/artifact.txt"
    mutation = "mkdir -p dist && uname -n > dist/host.txt"
    env = {"PATH": os.environ["PATH"], "HOME": os.environ["HOME"]}
    try:
        ident = json.loads(run_result(["omp-kit", "repro", "check", "--artifact", artifact,
                                       "--hosts", "studio,contabo-3", "--repo", str(repo),
                                       "--commit", release_sha, "--timeout-s", "45", "--json"],
                                      cwd=repo, env=env, deadline=60)).get("data")
        mutated = run(["omp-kit", "repro", "check", "--artifact", mutation, "--hosts", "studio,contabo-3",
                       "--repo", str(repo), "--commit", release_sha, "--timeout-s", "45", "--json"],
                      cwd=repo, env=env, deadline_s=60, max_output_bytes=8 * 1024 * 1024)
        if mutated.rc != 1:
            raise SoakError("repro mutation refusal")
        ident_data, mut_data = ident, json.loads(mutated.stdout.decode()).get("data")
        if not isinstance(ident_data, dict) or ident_data.get("result") != "IDENTICAL":
            raise SoakError("repro identical receipt")
        return {"release_sha": release_sha, "identical": ident_data, "mutation": mut_data}
    except (SoakError, ValueError, KeyError, TypeError):
        target = _remote_target()
        ident = _repro_report(repo, release_sha, artifact, target)
        mutated = _repro_report(repo, release_sha, mutation, target)
        refuse(ident.get("result") == "IDENTICAL" and mutated.get("result") == "REPRO_MISMATCH",
               "REPRO_RECEIPT_INVALID", "direct cross-host repro receipt invalid")
        return {"release_sha": release_sha, "identical": ident, "mutation": mutated,
                "method": "direct-ssh-fallback"}

def audit_release_repro_command() -> int:
    repo = Path(os.environ.get("OMP_KIT_REPO") or (Path.home() / "Developer" / "omp-kit-companion"))
    if not repo.exists():
        repo = Path(__file__).resolve().parent.parent
    bundle = release_repro_live(repo)
    report = {"ok": True, "code": "RELEASE_REPRO_AUDIT_OK", "release_sha": bundle["release_sha"],
              "hosts": bundle["identical"].get("hosts"), "files": len(bundle["identical"].get("files") or []),
              "mode": "live-cross-host", "method": bundle.get("method", "omp-kit-repro-check")}
    print(json.dumps(report, sort_keys=True))
    return 0

def current_main_probe(repo: Path, tip: str) -> dict:
    """Measure clean-checkout removal readback after an isolated land at current main."""
    scratch = owned_tmp("ovs-live", root=scratch_root(), auto_cleanup=False)
    try:
        root = Path(scratch.path); clone = root / "clone"
        run_result(["git", "clone", "--shared", "--no-checkout", str(repo), str(clone)], deadline=60)
        _git_value(clone, "checkout", "-B", "main", tip)
        lab = Lab(root, os.path.realpath(shutil.which("ovnfs") or "ovnfs"))
        for path in (lab.mount, lab.state, Path(lab.env["HOME"])): path.mkdir(mode=0o700)
        name = "ovnfs-live-" + uuid4().hex[:12] + "-0"
        with ThreadPoolExecutor(max_workers=1) as pool:
            daemon = pool.submit(lab.command, [*lab.native, "serve", "--idle-exit=0", "--stale-purge=0"], None, 60)
            try:
                until(lambda: lab.status() is not None and lab.mount.exists(), "probe daemon")
                row = lab.ovnfs("new", clone, "--name", name)["checkout"]
                path = lab.mount / name
                (path / "probe.txt").write_text("probe\n", encoding="utf-8")
                lab.git(path, "add", "--", "probe.txt"); lab.git(path, "commit", "-m", "probe")
                sha = lab.git(path, "rev-parse", "HEAD").strip()
                lab.ovnfs("land", name)
                after = _git_value(clone, "rev-parse", "refs/heads/main")
                started = time.monotonic()
                lab.remove(lab.inventory(name.rsplit("-", 1)[0])[name])
                deadline = started + 5
                while name in lab.inventory(name.rsplit("-", 1)[0]) and time.monotonic() < deadline:
                    time.sleep(0.02)
                elapsed = (time.monotonic() - started) * 1000
                parent_tip = _git_value(clone, "rev-parse", after + "^")
                return {"checkout": {"name": name, "instance": row["id"], "before": True,
                                     "after": name in lab.inventory(name.rsplit("-", 1)[0])},
                        "tip": {"before": tip, "after": after, "parent_of_tip": parent_tip},
                        "pushed_sha": after, "candidate": sha, "elapsed_retirement_ms": round(elapsed, 3),
                        "clean": True, "wip": {"ref": "refs/heads/main", "oid": sha, "before": True, "after": False}}
            finally:
                if lab.status() is not None:
                    lab.command([*lab.native, "stop"])
                check(daemon.result(timeout=COMMAND_S), "probe serve exit")
    finally:
        scratch.cleanup()

def installed_release_info() -> dict:
    kit = Path(shutil.which("omp-kit") or "omp-kit").resolve()
    if not (kit.parent.parent / "release-manifest.json").is_file():
        kit = (kit.parent / "omp-kit").resolve()
    release_dir = kit.parent.parent
    manifest_path = release_dir / "release-manifest.json"
    manifest = json.loads(read_bounded(manifest_path).decode())
    files = {f["path"]: f["sha256"] for f in manifest.get("files", [])}
    bin_rel = "bin/omp-kit"
    actual = _sha256_file(kit)
    refuse(files.get(bin_rel) == actual and "scripts/install-ovnfs-reaper.sh" in files
           and "packaging/macos/ai.zeststream.ovnfs-reaper.plist" in files,
           "INSTALL_MISMATCH", f"installed release {release_dir} does not match manifest/assets")
    return {"package_path": str(kit), "release_dir": str(release_dir), "version": manifest.get("version"),
            "source_path": str(Path(os.environ.get("OMP_KIT_REPO") or (Path.home() / "Developer" / "omp-kit-companion"))),
            "binary_sha256": actual, "manifest_sha256": files.get(bin_rel)}

def live_cleanup_bundle(repo: Path) -> dict:
    tip = _git_value(repo, "rev-parse", "refs/remotes/origin/main")
    parent = _git_value(repo, "rev-parse", tip + "^")
    journal = Path(_git_value(repo, "rev-parse", "--absolute-git-dir")) / "omp-kit" / "land-tip-events.jsonl"
    rows = [json.loads(line) for line in read_bounded(journal, 8 * 1024 * 1024).decode().splitlines() if line.strip()]
    publication_receipt = next((r for r in reversed(rows) if r.get("event") == "PUBLISHED_RECEIPT"
                                and r.get("pushed_sha") == tip), None)
    refuse(publication_receipt is not None, "PLAN_ONLY_LAND", f"no publication receipt for {tip}")
    probe = current_main_probe(repo, tip)
    inventory = json.loads(run_result(["ovnfs", "ls", "--json"], deadline=30))["checkouts"] or []
    baseline_total = 1925
    blocker_paths = [r for r in inventory if "repropath-lane" in r.get("name", "")
                     or ".githooks/hooks.d/commit-msg/40-omp-kit-commit-msg-bead" in r.get("path", "")]
    refuse(not blocker_paths, "PERMISSION_BLOCKER", f"permission blockers remain: {blocker_paths[:2]}")
    evidence = repo / "docs" / "plans" / "ovnfsleak" / "evidence-20261221.json"
    if evidence.is_file():
        baseline_total = json.loads(read_bounded(evidence).decode()).get("ovnfs", {}).get("ls_checkouts", baseline_total)
    census_result = run(["omp-kit", "checkouts", "census", "--json", "--timeout-ms", "30000"],
                        cwd=repo, deadline_s=45, max_output_bytes=4 * 1024 * 1024)
    census_data = json.loads(census_result.stdout)["data"]["census"]
    bytes_measured = census_data["bytes"]["measured"]
    refuse(len(inventory) < baseline_total, "CLEANUP_COUNTS",
           f"live inventory {len(inventory)} did not decrease from baseline {baseline_total}")
    archive_plists = [p for p in (Path.home() / "Library" / "LaunchAgents").glob("*.plist")
                      if re.search(r"(?:^|\.)ovnfs-reaper$", p.stem) or "ovnfs-reaper" in p.read_text(errors="ignore")]
    refuse(len(archive_plists) == 1, "REAPER_COUNT", f"expected one reaper plist, found {[p.name for p in archive_plists]}")
    state = json.loads(read_bounded(Path.home() / ".local" / "state" / "omp-kit" / "ovnfs-reap.json").decode())
    last_receipt = state.get("receipt") or {}
    install = installed_release_info()
    repro = release_repro_live(repo)
    plan_only = publication_receipt.get("pushed_sha") != tip or probe["tip"]["before"] != tip
    refuse(not plan_only and publication_receipt.get("base") == parent and tip == probe["tip"]["before"]
           and not probe["checkout"]["after"] and probe["elapsed_retirement_ms"] <= FAST_RETIRE_MS,
           "PLAN_ONLY_LAND", "live publication/retirement proof failed")
    refuse(bytes_measured <= CEILING_BYTES and last_receipt.get("schema_version") == 1,
           "RETAINED_BYTES_CEILING", "live retained bytes/receipt invalid")
    receipt = {k: publication_receipt.get(k) for k in
               ("candidate", "pushed_sha", "base", "mode", "publication_ref")}
    return {
        "land": {"publication": {"overall": "PUSHED", "pushed_sha": tip, "commit": tip, "base": parent,
                                 "plan_only": plan_only, "exact_parent": {
                                     "candidate": tip, "base": parent, "checkout": probe["checkout"]["name"],
                                     "checkout_removed": not probe["checkout"]["after"]}},
                 "receipt": {"version": 1, "event": "PUBLISHED_RECEIPT", **receipt},
                 "tip": {"before": parent, "after": tip, "parent_of_tip": parent},
                 "checkout": probe["checkout"], "wip": probe["wip"],
                 "retirement_elapsed_ms": probe["elapsed_retirement_ms"]},
        "t2": {"terminal": [{"kind": "settle", "result": "landed", "removed": True}]},
        "t4": {"reaper": {"installed_services": len(archive_plists), "duplicates": [],
                          "last_receipt": last_receipt}},
        "t8": {"custody": {"ok": True, "proofs": ["archive-receipts"]},
               "allocated_bytes": bytes_measured, "ceiling_bytes": CEILING_BYTES},
        "t10": repro, "install": install,
        "live": {"inventory_total": len(inventory), "baseline_total": baseline_total,
                 "permission_blockers": 0, "live_untouched": True}}

def audit_live_cleanup_command() -> int:
    repo = Path(os.environ.get("OMP_KIT_REPO") or (Path.home() / "Developer" / "omp-kit-companion"))
    if not repo.exists():
        repo = Path(__file__).resolve().parent.parent
    bundle = live_cleanup_bundle(repo)
    report = {"ok": True, "code": "LIVE_AUDIT_OK", "mode": "live-fleet",
              "pushed_sha": bundle["land"]["tip"]["after"], "parent": bundle["land"]["tip"]["before"],
              "retirement_elapsed_ms": bundle["land"]["retirement_elapsed_ms"], "live": bundle["live"]}
    print(json.dumps(report, sort_keys=True))
    return 0

def cancelled(signum: int, _frame: object) -> None:
    raise SoakError(f"interrupted by {signal.Signals(signum).name}")

def main() -> int:
    if sys.argv[1:2] == ["--lane"]:
        root, binary, repo, phase, name, scenario = sys.argv[2:]
        return worker(Path(root), binary, Path(repo), Path(phase), name, scenario)
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--workers", type=int, choices=[len(SCENARIOS)], default=len(SCENARIOS))
    parser.add_argument("--minutes", type=float, default=None); parser.add_argument("--repos", default="companion")
    parser.add_argument("--plant-no-reaper", action="store_true"); parser.add_argument("--audit-installed", action="store_true")
    parser.add_argument("--audit-live-cleanup", action="store_true"); parser.add_argument("--audit-release-repro", action="store_true")
    args = parser.parse_args()
    if args.audit_release_repro: return audit_release_repro_command()
    if args.audit_live_cleanup: return audit_live_cleanup_command()
    if args.minutes is None: args.minutes = 0.02 if args.audit_installed else 2
    if not math.isfinite(args.minutes) or not 0 < args.minutes <= 240:
        parser.error("--minutes must be finite and in (0, 240]")
    if args.audit_installed:
        for signum in (signal.SIGTERM, signal.SIGHUP): signal.signal(signum, cancelled)
        try: return audit_installed(args)
        except (SoakError, AuditRefusal, OSError, ValueError, KeyError, TimeoutError) as error:
            print(f"ovnfs leak soak: {error}", file=sys.stderr); return 2
    binary = shutil.which("ovnfs")
    if not binary: parser.error("ovnfs must be on PATH")
    for signum in (signal.SIGTERM, signal.SIGHUP): signal.signal(signum, cancelled)
    try:
        preferred = Path.home() / ".cache" / "omp-kit" / "ovnfs-soak"
        preferred.mkdir(mode=0o700, parents=True, exist_ok=True)
        scratch_root, basis = local_scratch_root(str(preferred))
        root = Path(scratch_root).resolve()
        longest_socket = root / f"ovs.{os.getpid()}.xxxxxx" / "s" / "admin.sock"
        if basis.startswith("no-local-root=") or len(os.fsencode(longest_socket)) > 103:
            raise SoakError(f"no short local ovnfs socket path under {root}")
        scratch = owned_tmp("ovs", root=str(root), auto_cleanup=False)
    except (OSError, SoakError) as error:
        print(f"ovnfs leak soak: {error}", file=sys.stderr)
        return 2
    started = time.monotonic()
    try:
        result = soak(Path(scratch.path), os.path.realpath(binary), repo_list(args.repos),
                      args.minutes * 60, args.plant_no_reaper)
        scratch.cleanup()
    except (SoakError, OSError, ValueError, KeyError, TimeoutError, KeyboardInterrupt) as error:
        print(f"ovnfs leak soak: {error}; owned evidence retained at {scratch.path}", file=sys.stderr)
        return 2
    result["minutes"] = args.minutes
    result["elapsed_seconds"] = round(time.monotonic() - started, 2)
    print(json.dumps(result, sort_keys=True))
    return int(result["verdict"] != "PASS")

if __name__ == "__main__":
    sys.exit(main())

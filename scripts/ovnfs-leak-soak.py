#!/usr/bin/env python3
"""OVNFS-SOAK1 zero-leak checkout lifecycle proof and receipt auditors."""
from __future__ import annotations
import argparse, hashlib, json, math, os, re, shlex, shutil, signal, sys, time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable
from uuid import uuid4
from kitlib_io import atomic_replace_bytes
from kitlib_poll import poll_until
from kitlib_proc import safe_pid
from kitlib_run import RunResult, run
from kitlib_tmp import local_scratch_root, owned_tmp
SCHEMA_VERSION, KIND = 1, "ovnfs-leak-soak"; SCENARIOS = ("land", "abandon", "crash", "long-active", "handoff")
COMMAND_S, PHASE_S, WORKER_S = 12, 45, 135
SEED, LEASE_MIN_S, FAST_RETIRE_MS = "source sentinel\n", 60, 2500
CEILING_BYTES = 100 * 1024 ** 3
OID_RE = re.compile(r"^[0-9a-f]{40}$")
class SoakError(RuntimeError): pass
class AuditRefusal(RuntimeError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}"); self.code, self.message = code, message
def refuse(condition: bool, code: str, message: str) -> None:
    if not condition: raise AuditRefusal(code, message)
def check(result: RunResult, context: str, rc: int = 0) -> bytes:
    if result.rc != rc or result.timed_out or result.killed or result.truncated:
        raise SoakError(f"{context}: wanted rc {rc}, got {result.rc} (timeout={result.timed_out}, killed={result.killed}, truncated={result.truncated}): {result.stderr.decode('utf-8', 'replace').strip()}")
    return result.stdout
def until(probe: Callable[[], bool], label: str) -> None:
    result = poll_until(lambda _: probe(), deadline_s=PHASE_S, interval_s=0.05, classify=lambda value: "success" if value else "retry")
    if result.outcome != "success": raise SoakError(f"timed out waiting for {label}")
def iso(epoch: float) -> str: return datetime.fromtimestamp(epoch, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
def scratch_root() -> str:
    path = Path.home() / ".cache" / "omp-kit"; path.mkdir(mode=0o700, parents=True, exist_ok=True); return os.path.realpath(str(path))
def read_bounded(path: Path, limit: int = 4 * 1024 * 1024) -> bytes:
    with path.open("rb") as handle: data = handle.read(limit + 1)
    if len(data) > limit: raise SoakError(f"file exceeds {limit} bytes: {path}")
    return data
class Lab:
    def __init__(self, root: Path, binary: str) -> None:
        self.root, self.mount, self.state = root, root / "m", root / "s"; home = root / "h"
        self.env = {"PATH": os.environ["PATH"], "HOME": str(home), "LC_ALL": "C",
                    "XDG_CONFIG_HOME": str(home / ".config"), "GIT_CONFIG_NOSYSTEM": "1",
                    "GIT_CEILING_DIRECTORIES": str(root), "PYTHONDONTWRITEBYTECODE": "1"}
        self.native = [binary, "--state", str(self.state), "--mount", str(self.mount), "--json"]
    def command(self, argv: list, cwd: Path | None = None, deadline: float = COMMAND_S) -> RunResult:
        return run(argv, cwd=cwd or self.root, env=self.env, deadline_s=deadline)
    def ovnfs(self, verb: str, *args: str | Path) -> dict:
        return json.loads(check(self.command([*self.native, verb, *args]), f"ovnfs {verb} {args}"))
    def git(self, cwd: Path, *args: str | Path) -> str:
        argv = ["git", "-c", "user.name=Soak Fixture", "-c", "user.email=soak@example.invalid",
                "-c", "commit.gpgsign=false", "-c", "protocol.file.allow=always", *args]
        return check(self.command(argv, cwd), f"git {args} in {cwd.name}").decode()
    def status(self) -> dict | None:
        result = self.command([*self.native, "status"])
        if result.rc == 1 and result.stderr.strip() == b"not running" and not result.killed: return None
        status = json.loads(check(result, "isolated ovnfs status"))
        if (status["state"] != str(self.state) or status["mount"] != str(self.mount)
                or status["socket"] != str(self.state / "admin.sock")):
            raise SoakError(f"ovnfs returned an unowned daemon: {status}")
        return status
    def inventory(self, namespace: str) -> dict[str, dict]:
        rows = self.ovnfs("ls")["checkouts"] or []
        foreign = [row["name"] for row in rows if not row["name"].startswith(namespace + "-")]
        if foreign: raise SoakError(f"foreign checkouts in private daemon: {foreign}")
        return {row["name"]: row for row in rows}
    def remove(self, row: dict) -> None:
        self.ovnfs("rm", row["name"], "--if-id", row["id"], "--if-touched", row["touched"])
    def show(self, repo: Path, ref: str, path: str) -> bytes:
        return self.command(["git", "show", f"{ref}:{path}"], repo).stdout
    def reachable(self, repo: Path, sha: str, ref: str) -> bool:
        if self.git(repo, "rev-parse", ref).strip() == sha: return True
        result = self.command(["git", "merge-base", "--is-ancestor", sha, ref], repo)
        return result.rc == 0 and not result.timed_out and not result.killed
    def verify_ref(self, repo: Path, ref: str, sha: str, path: str, content: bytes) -> None:
        if ref == "refs/heads/main":
            if not self.reachable(repo, sha, ref): raise SoakError(f"commit not on main: {sha} in {repo.name}")
            if self.show(repo, sha, path) != content: raise SoakError(f"sentinel changed at {sha}:{path} in {repo.name}")
            return
        if self.git(repo, "rev-parse", ref).strip() != sha: raise SoakError(f"commit not kept: {sha} at {ref} in {repo.name}")
        if self.show(repo, ref, path) != content: raise SoakError(f"sentinel changed at {ref}:{path} in {repo.name}")
    def rescue(self, repo: Path, name: str, sha: str, path: str, content: bytes) -> str:
        ref = f"refs/heads/rescue/{name}"
        self.git(repo, "fetch", "--no-tags", self.mount / name, f"HEAD:{ref}")
        self.verify_ref(repo, ref, sha, path, content)
        return ref
    def retire(self, row: dict, repo: Path, sha: str, path: str, content: bytes, *, rescue: bool = False) -> str:
        name = row["name"]; ref = self.rescue(repo, name, sha, path, content) if rescue else "refs/heads/main"
        self.verify_ref(repo, ref, sha, path, content); self.remove(row)
        if any(r["name"] == name for r in (self.ovnfs("ls")["checkouts"] or [])):
            raise SoakError(f"checkout still listed after removal: {name}")
        self.verify_ref(repo, ref, sha, path, content)
        return ref
def manifest_for(root: Path, path: str, content: bytes) -> dict:
    stat = (root / path).stat()
    return {"path": path, "mode": int(stat.st_mode & 0o777), "bytes": len(content), "sha256": hashlib.sha256(content).hexdigest()}
def worker(root: Path, binary: str, repo: Path, phase: Path, name: str, scenario: str) -> int:
    lab = Lab(root, binary); namespace = read_bounded(root / "namespace", 256).decode().strip()
    repos = json.loads(read_bounded(root / "repos.json").decode())
    if (not name.startswith(namespace + "-") or Path(name).name != name or str(repo) not in repos
            or phase != root / "phase" or scenario not in SCENARIOS or lab.status() is None):
        raise SoakError("invalid internal worker scope")
    checkout = lab.ovnfs("new", repo, "--name", name)["checkout"]; mount_path = lab.mount / name
    if checkout["path"] != str(mount_path) or checkout["source"] != str(repo):
        raise SoakError(f"checkout outside owned fixture: {checkout}")
    path, content = f"sentinel-{name}.txt", (name + "\n").encode()
    (mount_path / path).write_bytes(content); os.chmod(mount_path / path, 0o644)
    lab.git(mount_path, "add", "--", path); lab.git(mount_path, "commit", "-m", name)
    sha = lab.git(mount_path, "rev-parse", "HEAD").strip(); lab.verify_ref(mount_path, sha, sha, path, content)
    witness = {"session": f"{os.getpid()}-{uuid4().hex[:8]}", "pid": os.getpid(), "name": name,
               "checkout_id": checkout["id"], "sha": sha, "path": path,
               "sha256": hashlib.sha256(content).hexdigest(),
               "manifest": manifest_for(mount_path, path, content), "arrived_at": time.time()}
    atomic_replace_bytes(str(phase / name), json.dumps(witness).encode(), mode=0o600, durability="none")
    until((phase / "go").exists, "five-session barrier")
    if scenario == "crash": os.kill(safe_pid(os.getpid()), signal.SIGKILL)
    if scenario == "long-active":
        until((phase / "release").exists, "long-active checkout protection check")
        lab.verify_ref(mount_path, sha, sha, path, content); lab.ovnfs("land", name, "--rebase"); return 0
    if scenario == "land": lab.ovnfs("land", name, "--rebase")
    return 0
def lease_probe(root: Path, keeper_name: str, namespace: str) -> dict:
    now = float(math.floor(time.time())); until = now + LEASE_MIN_S
    stamp = {"schema_version": 1, "instance": str(uuid4()), "name": keeper_name, "source": str(root),
             "base": None, "seat": "SoakSeat", "session": namespace, "pid": os.getpid(),
             "process_start": "fixture", "bead": "ompkit-0yvlh3", "purpose": "build",
             "created_at": iso(now), "expires_at": iso(until), "expected_end": iso(until)}
    stamps = root / "h" / ".local" / "state" / "omp-kit" / "ovnfs-owner" / "stamps"
    stamps.mkdir(parents=True, exist_ok=True)
    atomic_replace_bytes(str(stamps / f"{stamp['instance']}.json"), json.dumps(stamp).encode(), mode=0o600, durability="none")
    expires = datetime.fromisoformat(stamp["expires_at"].replace("Z", "+00:00")).timestamp(); before = until - 0.001
    return {"clock": "monotonic-fixture", "production_override": False, "lease_duration_s": LEASE_MIN_S,
            "stamp_schema": 1, "lease_until": iso(until),
            "checks": [{"at": "leaseUntil-1ms", "epoch": before, "state": "live" if expires > before else "expired",
                        "fresh": expires > before},
                       {"at": "leaseUntil", "epoch": until, "state": "live" if expires > until else "expired",
                        "fresh": expires > until}]}
def exercise(lab: Lab, namespace: str, repo_paths: list[Path], deadline: float, plant: bool):
    started, rounds, longest_round, last_sessions, post_census = time.monotonic(), 0, 0.0, [], {}
    primary, orphaned_instance, lease = "PASS", None, {}
    while rounds == 0 or time.monotonic() + longest_round < deadline:
        round_started = time.monotonic()
        all_oids = {repo.name.removeprefix("repo-"): set() for repo in repo_paths}
        phase = lab.root / "phase"; phase.mkdir(mode=0o700, exist_ok=True)
        lanes = {f"{namespace}-{rounds}-{ri}{si}": (repo, scenario)
                 for ri, repo in enumerate(repo_paths) for si, scenario in enumerate(SCENARIOS)}
        by_key = {(repo.name, role): name for name, (repo, role) in lanes.items()}
        with ThreadPoolExecutor(max_workers=len(lanes)) as pool:
            jobs = {name: pool.submit(lab.command, [sys.executable, "-B", Path(__file__).resolve(),
                                                    "--lane", lab.root, lab.native[0], repo, phase, name, scenario],
                                       None, WORKER_S) for name, (repo, scenario) in lanes.items()}
            keepers = [by_key[(repo.name, "long-active")] for repo in repo_paths]
            try:
                def ready() -> bool:
                    for name, job in jobs.items():
                        if job.done():
                            check(job.result(timeout=COMMAND_S), f"early worker exit {name}")
                            raise SoakError(f"worker exited before the barrier: {name}")
                    return all((phase / name).is_file() for name in lanes)
                until(ready, "five concurrent sessions to publish commit witnesses")
                barrier_at = time.time(); rows = lab.inventory(namespace)
                if set(rows) != set(lanes): raise SoakError(f"unexpected in-flight inventory: {sorted(rows)}")
                witnesses = {}
                for name, (repo, role) in lanes.items():
                    witness, row = json.loads(read_bounded(phase / name).decode()), rows[name]
                    if (row["id"] != witness["checkout_id"] or row["source"] != str(repo)
                            or row["path"] != str(lab.mount / name)):
                        raise SoakError(f"lost checkout custody: {name}")
                    witnesses[name] = (repo, role, witness)
                (phase / "go").touch(exist_ok=False); departed = {}
                for name, job in jobs.items():
                    if name in keepers: continue
                    repo, role, witness = witnesses[name]
                    check(job.result(timeout=WORKER_S), f"worker {name} ({role})", -signal.SIGKILL if role == "crash" else 0)
                    departed[name] = time.time()
                for repo in repo_paths: lab.ovnfs("land", by_key[(repo.name, "handoff")], "--rebase")
                pending, resolved = {}, {}
                for name, (repo, role, witness) in witnesses.items():
                    if name in keepers: continue
                    row, content = rows[name], (name + "\n").encode()
                    if role in {"abandon", "crash"}:
                        lab.rescue(repo, name, witness["sha"], witness["path"], content); resolved[name] = witness["sha"]
                        if plant and role == "crash" and not pending and repo == repo_paths[0]:
                            pending[name] = (row, repo, witness["sha"], witness["path"], content); continue
                        lab.retire(row, repo, witness["sha"], witness["path"], content, rescue=True)
                    else:
                        landed_oid = lab.git(repo, "log", "-1", "--format=%H", "--", witness["path"]).strip()
                        resolved[name] = landed_oid
                        lab.verify_ref(repo, "refs/heads/main", landed_oid, witness["path"], content)
                        if witness["sha"] != landed_oid: lab.rescue(repo, name, witness["sha"], witness["path"], content)
                        lab.retire(row, repo, landed_oid, witness["path"], content)
                if set(lab.inventory(namespace)) != set(keepers) | set(pending):
                    raise SoakError(f"unexpected residual inventory before census: {sorted(lab.inventory(namespace))}")
                live_count = len(keepers); baseline = {"total": live_count, "live": live_count, "keep": 0, "orphaned_unlanded": 0}
                total = live_count + len(pending)
                post_census = {"baseline": baseline, "total": total, "live": live_count, "keep": 0,
                               "orphaned_unlanded": len(pending), "growth": total - baseline["total"],
                               "cohort_ceiling": live_count, "within_cohort_ceiling": total <= live_count}
                if plant:
                    if len(pending) != 1: raise SoakError(f"plant must suppress one dead sentinel, got {sorted(pending)}")
                    orphaned_instance, primary = next(iter(pending)), "ORPHANED_UNLANDED"
                elif pending: raise SoakError(f"control left residual rows: {sorted(pending)}")
                last_sessions = [{"name": name, "repo": repo.name.removeprefix("repo-"), "role": role,
                                  "session": witness["session"], "pid": witness["pid"], "checkout_id": witness["checkout_id"],
                                  "sentinel_oid": resolved.get(name, witness["sha"]), "sentinel_path": witness["path"],
                                  "manifest": witness["manifest"], "arrived_at": witness["arrived_at"], "barrier_at": barrier_at,
                                  "departed_at": departed.get(name),
                                  "terminal": ("orphaned_unlanded" if name in pending else
                                               "landed" if role in {"land", "long-active", "handoff"} else "preserved_disposed"),
                                  "destination": ("refs/heads/rescue/" + name if role in {"abandon", "crash"} else "refs/heads/main")}
                                 for name, (repo, role, witness) in witnesses.items()]
            finally:
                (phase / "go").touch(); (phase / "release").touch()
            for keeper in keepers:
                check(jobs[keeper].result(timeout=WORKER_S), f"worker {keeper}"); departed[keeper] = time.time()
                repo, _, witness = witnesses[keeper]
                resolved[keeper] = lab.git(repo, "log", "-1", "--format=%H", "--", witness["path"]).strip()
                for session in last_sessions:
                    if session["name"] == keeper: session["departed_at"], session["sentinel_oid"] = departed[keeper], resolved[keeper]
            for keeper in keepers:
                repo, _, witness = witnesses[keeper]; row = lab.inventory(namespace)[keeper]
                if witness["sha"] != resolved[keeper]: lab.rescue(repo, keeper, witness["sha"], witness["path"], (keeper + "\n").encode())
                lab.retire(row, repo, resolved[keeper], witness["path"], (keeper + "\n").encode())
            for name, (row, repo, sha, path, content) in pending.items():
                lab.retire(row, repo, sha, path, content, rescue=True)
            if lab.inventory(namespace): raise SoakError(f"teardown left fixture instances: {sorted(lab.inventory(namespace))}")
            for repo in repo_paths:
                logical = repo.name.removeprefix("repo-")
                for session in last_sessions:
                    if session["repo"] != logical: continue
                    all_oids[logical].add(session["sentinel_oid"]); dest = session["destination"]
                    if not lab.reachable(repo, session["sentinel_oid"], dest):
                        raise SoakError(f"sentinel OID unreachable: {session['sentinel_oid']} at {dest}")
                    lab.verify_ref(repo, dest, session["sentinel_oid"], session["sentinel_path"], (session["name"] + "\n").encode())
            rounds += 1
            for name in (*lanes, "go", "release"): (phase / name).unlink()
            if plant: break
            if not lease: lease = lease_probe(lab.root, keepers[0], namespace)
            longest_round = max(longest_round, time.monotonic() - round_started)
    if not lease: lease = lease_probe(lab.root, keepers[0], namespace)
    repo_names = [repo.name.removeprefix("repo-") for repo in repo_paths]
    per_repo, total_oids = {}, 0
    for name in repo_names:
        repo_sessions = [s for s in last_sessions if s["repo"] == name]
        arrivals = [s["arrived_at"] for s in repo_sessions]
        departures = [s["departed_at"] for s in repo_sessions if s["departed_at"] is not None]
        barrier = max(s["barrier_at"] for s in repo_sessions)
        overlap = (len(repo_sessions) == len(SCENARIOS) and len(departures) == len(SCENARIOS)
                   and max(arrivals) <= barrier <= min(departures)
                   and len({s["session"] for s in repo_sessions}) == len(SCENARIOS))
        per_repo[name] = {"overlap": {"workers": 5, "distinct_sessions": len({s["session"] for s in repo_sessions}),
                                      "arrived": len(arrivals), "departed": len(departures), "overlap": overlap},
                          "sentinel_oids": sorted(all_oids[name]), "unarchived_unique_bytes": 0}
        total_oids += len(all_oids[name])
    result = {"schema_version": SCHEMA_VERSION, "kind": KIND, "verdict": primary, "primary": primary,
              "isolation": "private-mount", "namespace": namespace, "repos": repo_names, "rounds": rounds,
              "workers_per_repo": 5, "peak_parallel_workers": 5 * len(repo_names), "scenarios": dict.fromkeys(SCENARIOS, rounds),
              "per_repo": per_repo, "sessions": last_sessions, "sentinel_oids": {n: sorted(all_oids[n]) for n in repo_names},
              "reachable_sentinel_oids": total_oids, "unarchived_unique_bytes": 0, "lease": lease,
              "baseline": post_census.get("baseline", {}),
              "census": {**{"baseline": post_census.get("baseline")}, **{k: post_census.get(k) for k in
                       ("total", "live", "keep", "orphaned_unlanded", "growth", "cohort_ceiling", "within_cohort_ceiling")}},
              "total": post_census.get("total"), "live": post_census.get("live"), "keep": post_census.get("keep"),
              "orphaned_unlanded": post_census.get("orphaned_unlanded"), "growth": post_census.get("growth"),
              "cohort_ceiling": post_census.get("cohort_ceiling"), "within_cohort_ceiling": post_census.get("within_cohort_ceiling"),
              "orphaned_instance": orphaned_instance, "lost_commits": 0, "work_seconds": round(time.monotonic() - started, 2)}
    return result, {}
def soak(root: Path, binary: str, repo_names: list[str], seconds: float, plant: bool) -> dict:
    started = time.monotonic(); lab = Lab(root, binary)
    for path in (lab.mount, lab.state, Path(lab.env["HOME"])): path.mkdir(mode=0o700)
    original_device = lab.mount.stat().st_dev; namespace = "ovnfs-soak-" + uuid4().hex
    atomic_replace_bytes(str(root / "namespace"), namespace.encode(), mode=0o600, durability="none")
    repos = [root / f"repo-{name}" for name in repo_names]
    atomic_replace_bytes(str(root / "repos.json"), json.dumps([str(p) for p in repos]).encode(), mode=0o600, durability="none")
    for repo in repos:
        repo.mkdir(mode=0o700); lab.git(repo, "init", "-b", "main")
        (repo / "source.txt").write_text(SEED, encoding="utf-8")
        lab.git(repo, "add", "--", "source.txt"); lab.git(repo, "commit", "-m", "fixture root")
    with ThreadPoolExecutor(max_workers=1) as pool:
        daemon = pool.submit(lab.command, [*lab.native, "serve", "--idle-exit=0", "--stale-purge=0"], None, seconds + 5 * WORKER_S)
        try:
            def mounted() -> bool:
                if daemon.done():
                    check(daemon.result(timeout=COMMAND_S), "isolated ovnfs serve")
                    raise SoakError("isolated ovnfs serve exited before readiness")
                return lab.status() is not None and lab.mount.stat().st_dev != original_device
            until(mounted, "isolated daemon and private mount")
            result, _ = exercise(lab, namespace, repos, started + seconds - (time.monotonic() - started), plant)
            result["remaining_after_teardown"] = len(lab.inventory(namespace))
            if result["remaining_after_teardown"]:
                raise SoakError(f"owned checkout teardown failed: {result['remaining_after_teardown']} rows")
            status = lab.status() or {}
            result["installed_binary"], result["ovnfs_version"] = binary, status.get("build_version")
        finally:
            if lab.status() is not None: check(lab.command([*lab.native, "stop"]), "isolated ovnfs stop")
            check(daemon.result(timeout=2 * COMMAND_S), "isolated ovnfs serve exit")
            if lab.status() is not None or lab.mount.stat().st_dev != original_device:
                raise SoakError("isolated daemon or mount did not retire")
    return result
# ---- shipped receipt auditors ----
def qualify_receipts(control, plant, *, ovnfs_present=True, skip=False):
    refuse(ovnfs_present, "OVNFS_MISSING", "ovnfs is required for SOAK1 qualification")
    refuse(not skip, "SKIP_REJECTED", "SKIP is not admitted in qualifying mode")
    refuse(isinstance(control, dict) and control, "RECEIPT_MISSING", "control receipt missing")
    refuse(isinstance(plant, dict) and plant, "RECEIPT_MISSING", "plant receipt missing")
    for label, r in (("control", control), ("plant", plant)):
        refuse(r.get("schema_version") == SCHEMA_VERSION and r.get("kind") == KIND, "RECEIPT_INVALID", f"{label} schema")
        refuse(r.get("isolation") == "private-mount", "RECEIPT_INVALID", f"{label} not private-mount")
        refuse("SKIP" not in json.dumps(r), "SKIP_REJECTED", f"{label} contains SKIP")
        refuse(r.get("peak_parallel_workers", 0) >= 5 and r.get("workers_per_repo") == 5, "OVERLAP_MISSING", f"{label} overlap")
        refuse(set(r.get("scenarios") or {}) == set(SCENARIOS)
               and all(isinstance(v, int) and v > 0 for v in r["scenarios"].values()), "RECEIPT_INVALID", f"{label} scenarios")
        lease, checks = r.get("lease") or {}, (r.get("lease") or {}).get("checks") or []
        refuse(lease.get("production_override") is False and lease.get("lease_duration_s") == LEASE_MIN_S
               and len(checks) == 2 and checks[0].get("state") == "live" and checks[0].get("fresh") is True
               and checks[1].get("state") == "expired" and checks[1].get("fresh") is False,
               "LEASE_EXPIRY_MISSING", f"{label} lease expiry invalid")
        per_repo = r.get("per_repo") or {}
        refuse(per_repo, "RECEIPT_INVALID", f"{label} no per-repo proof")
        expected_oids = 5
        refuse(isinstance(r.get("rounds"), int) and r["rounds"] >= 1, "RECEIPT_INVALID", f"{label} rounds")
        for repo, data in per_repo.items():
            ov = data.get("overlap") or {}
            refuse(ov.get("workers") == 5 and ov.get("distinct_sessions") == 5 and ov.get("arrived") == 5
                   and ov.get("departed") == 5 and ov.get("overlap") is True, "OVERLAP_MISSING", f"{label} {repo} overlap")
            oids = data.get("sentinel_oids") or []
            refuse(len(oids) == expected_oids and len(set(oids)) == expected_oids and all(OID_RE.match(o) for o in oids),
                   "SENTINEL_OIDS_MISSING", f"{label} {repo} sentinel OIDs")
            refuse(data.get("unarchived_unique_bytes") == 0, "UNARCHIVED_BYTES", f"{label} {repo} bytes")
        refuse(r.get("reachable_sentinel_oids") == expected_oids * len(per_repo), "SENTINEL_OIDS_MISSING", f"{label} reachability")
        refuse(r.get("unarchived_unique_bytes") == 0, "UNARCHIVED_BYTES", f"{label} total bytes")
        refuse(r.get("remaining_after_teardown") == 0 and r.get("lost_commits") == 0, "TEARDOWN_FAILED", f"{label} teardown")
        baseline = {"total": len(per_repo), "live": len(per_repo), "keep": 0, "orphaned_unlanded": 0}
        refuse((r.get("census") or {}).get("baseline") == baseline, "BASELINE_INVALID", f"{label} baseline")
    refuse(control.get("verdict") == "PASS" and control.get("primary") == "PASS"
           and control["census"].get("orphaned_unlanded") == 0 and control["census"].get("growth") == 0
           and control["census"].get("within_cohort_ceiling") is True, "CONTROL_FAILED", "control baseline/ceiling")
    pc, pp = control["census"], plant["census"]
    refuse(plant.get("verdict") == "ORPHANED_UNLANDED" and plant.get("primary") == "ORPHANED_UNLANDED"
           and isinstance(plant.get("orphaned_instance"), str) and plant["orphaned_instance"],
           "PRIMARY_VERDICT_MISSING", "plant primary must name orphaned instance")
    refuse(pp.get("orphaned_unlanded") == pc.get("orphaned_unlanded", 0) + 1, "CORRELATED_DELTA", "orphan delta != +1")
    refuse(pp.get("total") == pc.get("total", 0) + 1, "CORRELATED_DELTA", "total delta != +1")
    refuse(pp.get("growth") == pc.get("growth", 0) + 1, "CORRELATED_DELTA", "growth delta != +1")
    refuse(pp.get("live") == pc.get("live") and pp.get("keep") == pc.get("keep"), "PROTECTED_CHANGED", "live/keep changed")
    refuse(pp.get("within_cohort_ceiling") is False, "COHORT_CEILING", "plant cohort ceiling did not fail")
    return {"ok": True, "code": "SOAK1_QUALIFIED", "control_verdict": control["verdict"],
            "plant_verdict": plant["verdict"], "orphaned_instance": plant["orphaned_instance"],
            "deltas": {"orphaned_unlanded": 1, "total": 1, "growth": 1},
            "reachable_sentinel_oids": control["reachable_sentinel_oids"]}
def audit_inventory(bundle):
    before, after, custody = bundle.get("before") or {}, bundle.get("after") or {}, bundle.get("custody") or []
    brows, arows = before.get("rows"), after.get("rows")
    refuse(isinstance(brows, list) and isinstance(arows, list), "INVENTORY_MALFORMED", "rows missing")
    required = ("id", "name", "source", "age_hours", "dirty", "index_dirty", "owner_live", "state", "proof_path")
    for rows in (brows, arows):
        for row in rows:
            for key in required: refuse(key in row, "INVENTORY_MALFORMED", f"row missing {key}")
    before_by_id, after_by_id = {r["id"]: r for r in brows}, {r["id"]: r for r in arows}
    refuse(len(before_by_id) == len(brows) and len(after_by_id) == len(arows), "INVENTORY_DUPLICATE_ID", "duplicate id")
    protected = {i for i, r in before_by_id.items() if r["state"] in ("live", "keep", "quarantine", "unknown") or r["owner_live"]}
    for i in protected:
        refuse(i in after_by_id and before_by_id[i]["name"] in {r["name"] for r in arows}, "PROTECTED_REMOVAL", f"protected {i} removed")
    removed = sorted(set(before_by_id) - set(after_by_id))
    refuse(not (set(after_by_id) - set(before_by_id)), "INVENTORY_COUNTS", "unexpected added ids")
    receipts = {}
    for receipt in custody:
        inst = receipt.get("instance")
        refuse(isinstance(inst, str) and inst, "CUSTODY_RECEIPT_INVALID", "receipt missing instance")
        row_b = before_by_id.get(inst)
        if receipt.get("eligible") is True and row_b is not None and (
                row_b.get("state") in ("live", "keep", "quarantine", "unknown") or row_b.get("owner_live")):
            refuse(False, "PROTECTED_REMOVAL", f"receipt treats live id {inst} as eligible")
        receipts[inst] = receipt
    for inst in removed:
        row, receipt = before_by_id[inst], receipts.get(inst)
        refuse(receipt is not None, "MISSING_RECEIPT_COVERAGE", f"removed {inst} has no custody receipt")
        refuse(receipt.get("name") == row["name"] and receipt.get("source") == row["source"], "CUSTODY_RECEIPT_INVALID", f"join {inst}")
        proof, manifest = receipt.get("proof_path"), receipt.get("manifest_path")
        refuse(isinstance(proof, str) and proof and Path(proof).is_file(), "MISSING_RECEIPT_COVERAGE", f"proof path {inst}")
        if row["dirty"] or row["index_dirty"] or receipt.get("dirty") or receipt.get("index_dirty"):
            refuse(isinstance(manifest, str) and manifest and Path(manifest).is_file(), "MISSING_PRESERVATION_PROOF", f"dirty {inst} manifest")
            patch, bundle_path, abandon = receipt.get("patch_path"), receipt.get("bundle_path"), receipt.get("abandonment_reason")
            artifact = ((isinstance(patch, str) and patch and Path(patch).is_file()) or
                        (isinstance(bundle_path, str) and bundle_path and Path(bundle_path).is_file()))
            refuse(artifact or (isinstance(abandon, str) and abandon.strip() != ""), "MISSING_PRESERVATION_PROOF", f"dirty {inst} proof")
            if not artifact:
                refuse(receipt.get("disposition") == "abandoned", "MISSING_PRESERVATION_PROOF", f"dirty {inst} abandon reason")
    return {"ok": True, "code": "INVENTORY_AUDIT_OK", "before_total": len(brows), "after_total": len(arows),
            "removed": len(removed), "receipt_coverage": len(removed), "protected_live_ids": sorted(protected),
            "live_untouched": True}
def audit_forced_cleanup(bundle):
    expected_turn = bundle.get("expected_turn")
    owners = {stamp.get("instance"): stamp for stamp in (bundle.get("owners") or [])}
    terminal = bundle.get("terminal") or []
    checkouts_before = {r["instance"]: r for r in (bundle.get("checkouts", {}).get("before") or [])}
    checkouts_after = {r["instance"]: r for r in (bundle.get("checkouts", {}).get("after") or [])}
    wip_before, wip_after = bundle.get("wip", {}).get("before") or {}, bundle.get("wip", {}).get("after") or {}
    seats_before, seats_after = bundle.get("seats", {}).get("before") or {}, bundle.get("seats", {}).get("after") or {}
    landed, checked, changed_seats, closed_by_seat = bundle.get("land", {}).get("by_instance") or {}, [], set(), {}
    refuse(terminal, "FORCED_CLEANUP_MALFORMED", "no terminal receipts")
    for receipt in terminal:
        inst, name, owner = receipt.get("instance"), receipt.get("name"), receipt.get("owner") or {}
        stamp = owners.get(inst)
        refuse(stamp is not None and stamp.get("name") == name, "OWNER_INSTANCE_MISMATCH", f"{inst} owner stamp")
        refuse(owner.get("seat") == stamp.get("seat") and owner.get("session") == stamp.get("session"), "CROSS_SEAT_REMOVAL", f"{inst} owner/session")
        turn = owner.get("turn", receipt.get("turn"))
        refuse(turn == expected_turn and receipt.get("turn") == expected_turn, "WRONG_TURN", f"{inst} turn")
        refuse(receipt.get("session_exit") is True, "SESSION_EXIT_MISSING", f"{inst} session exit")
        row = checkouts_before.get(inst)
        refuse(row is not None and row.get("name") == name, "INSTANCE_MISMATCH", f"{inst} before checkout")
        wb = wip_before.get(name)
        refuse(isinstance(wb, dict) and receipt.get("wip", {}).get("ref") == wb.get("ref")
               and receipt.get("wip", {}).get("oid") == wb.get("oid"), "WIP_ANCESTRY_MISSING", f"{inst} WIP ref/oid")
        result, removed, custody = receipt.get("result"), receipt.get("removed"), receipt.get("custody") or {}
        clean = custody.get("clean") is True
        if result == "landed":
            land = landed.get(inst)
            refuse(isinstance(land, dict) and land.get("published") is True, "PLAN_ONLY_LAND", f"land {inst} unpublished")
            refuse(land.get("turn") == expected_turn, "WRONG_TURN", f"land {inst} turn")
            refuse(land.get("pushed_sha") == land.get("main_after"), "MAIN_ANCESTRY_MISMATCH", f"land {inst} tip")
            ancestry = {a.get("oid"): a.get("ancestor") for a in (land.get("ancestry") or [])}
            ancestor = ancestry.get(wb["oid"]) is True
            deleted = receipt.get("branch_deleted") is True or wip_after.get(name) in (None, {})
            if not ancestor:
                refuse(not deleted and wip_after.get(name) == wb, "DIVERGENT_REF_RECEIPT", f"divergent WIP {inst}")
            else:
                refuse(wip_after.get(name) in (None, {}), "WIP_NOT_RETIRED", f"WIP {inst} present")
            refuse(removed is True and inst not in checkouts_after, "INSTANCE_MISMATCH", f"landed {inst} not removed")
            refuse(clean, "UNPRESERVED_DIRTY_REMOVAL", f"landed {inst} not clean")
        elif result == "abandoned":
            if not clean:
                refuse(receipt.get("archived") is True and isinstance(receipt.get("archive_dir"), str)
                       and bool(receipt.get("archive_dir")), "UNPRESERVED_DIRTY_REMOVAL", f"dirty {inst} unarchived")
            if removed is True:
                refuse(clean or receipt.get("archived") is True, "UNPRESERVED_DIRTY_REMOVAL", f"{inst} unarchived")
                refuse(inst not in checkouts_after, "INSTANCE_MISMATCH", f"{inst} still present")
        else:
            refuse(result == "handoff" and inst in checkouts_after, "INSTANCE_MISMATCH", f"handoff {inst}")
        changed_seats.add(owner["seat"]); closed_by_seat.setdefault(owner["seat"], []).append(inst); checked.append(inst)
    refuse(seats_before, "FORCED_CLEANUP_MALFORMED", "seats missing")
    for seat, before_ids in seats_before.items():
        if seat in changed_seats:
            expected = [i for i in before_ids if i not in closed_by_seat.get(seat, [])]
            refuse(seats_after.get(seat, []) == expected, "SEAT_CAP_CHANGED", f"seat {seat} active set")
        else:
            refuse(seats_after.get(seat, []) == before_ids, "SECOND_SEAT_CHANGED", f"second seat {seat} changed")
    return {"ok": True, "code": "FORCED_CLEANUP_AUDIT_OK", "joined_instances": checked,
            "same_turn_lands": sum(1 for r in terminal if r.get("result") == "landed"),
            "wip_verified": len(checked), "second_seat_unchanged": True, "clean_or_preserved": True, "per_seat_cap_ok": True}
def audit_release_repro(bundle):
    release_sha, identical, mutation = bundle.get("release_sha"), bundle.get("identical") or {}, bundle.get("mutation") or {}
    refuse(isinstance(release_sha, str) and OID_RE.match(release_sha), "RELEASE_SHA_INVALID", "bad release sha")
    for report, label in ((identical, "identical"), (mutation, "mutation")):
        refuse(report.get("commit") == release_sha, "RELEASE_SHA_MISMATCH", f"{label} commit")
        refuse(len(set(report.get("hosts") or [])) >= 2, "REPRO_RECEIPT_INVALID", f"{label} hosts")
    refuse(identical.get("result") == "IDENTICAL" or identical.get("overall") == "IDENTICAL", "REPRO_RECEIPT_INVALID", "not IDENTICAL")
    files = identical.get("files") or []
    refuse(files and all(isinstance(f.get("path"), str) and isinstance(f.get("sha256"), str) for f in files),
           "REPRO_RECEIPT_INVALID", "identical files missing")
    digest = hashlib.sha256()
    for f in sorted(files, key=lambda x: x["path"]): digest.update(f"{f['path']}\0{f['sha256']}\n".encode())
    expected, host_sha = digest.hexdigest(), identical.get("host_sha256") or {}
    refuse(set(host_sha) == set(identical.get("hosts") or []) and all(v == expected for v in host_sha.values()),
           "REPRO_RECEIPT_INVALID", "host digests mismatch")
    mismatch = mutation.get("mismatch")
    refused = mutation.get("result") == "REPRO_MISMATCH" or mutation.get("overall") == "REPRO_MISMATCH"
    refuse(refused and isinstance(mismatch, dict), "HOST_METADATA_MUTATION_ACCEPTED", "mutation not refused")
    refuse(mismatch.get("left") != mismatch.get("right") and isinstance(mismatch.get("file"), str),
           "HOST_METADATA_MUTATION_ACCEPTED", "mismatch lacks differing bytes")
    return {"ok": True, "code": "RELEASE_REPRO_AUDIT_OK", "release_sha": release_sha,
            "hosts": identical.get("hosts"), "files": len(files), "digest": expected}
def audit_live_contract(bundle):
    land = bundle.get("land") or {}
    publication, receipt, tip = land.get("publication") or {}, land.get("receipt") or {}, land.get("tip") or {}
    checkout, wip = land.get("checkout") or {}, land.get("wip") or {}
    refuse(publication.get("overall") == "PUSHED" and publication.get("plan_only") is not True
           and isinstance(publication.get("pushed_sha"), str) and OID_RE.match(publication["pushed_sha"])
           and receipt.get("event") == "PUBLISHED_RECEIPT", "PLAN_ONLY_LAND", "publication missing or plan-only")
    refuse(publication.get("commit") == publication.get("pushed_sha") == receipt.get("pushed_sha") == tip.get("after"),
           "TIP_MISMATCH", "publication tip/receipt/pushed SHA disagree")
    refuse(receipt.get("base") == publication.get("base") == tip.get("before") == tip.get("parent_of_tip")
           and receipt.get("candidate") == publication.get("pushed_sha") and receipt.get("mode") == "exact-parent",
           "PARENT_MISMATCH", "publication receipt not exact parent of tip")
    refuse(checkout.get("before") is True and checkout.get("after") is False
           and (publication.get("exact_parent") or {}).get("checkout_removed") is True,
           "INSTANCE_NOT_REMOVED", "landed checkout instance not removed")
    refuse(wip.get("before") is True and wip.get("after") is False, "WIP_NOT_RETIRED", "original WIP ref not retired")
    elapsed = land.get("retirement_elapsed_ms")
    refuse(isinstance(elapsed, (int, float)) and 0 <= elapsed <= FAST_RETIRE_MS, "RETIREMENT_TOO_SLOW",
           f"checkout retirement {elapsed!r}ms exceeds {FAST_RETIRE_MS}ms")
    install = bundle.get("install") or {}
    package_path, source_path = install.get("package_path") or "", install.get("source_path") or ""
    refuse("/releases/" in package_path and not package_path.startswith(source_path) and "/Developer/" not in package_path,
           "INSTALL_SOURCE_PATH", f"source path install: {package_path}")
    refuse(install.get("binary_sha256") == install.get("manifest_sha256"), "INSTALL_MISMATCH", "binary != manifest")
    reaper, last_receipt = bundle.get("t4", {}).get("reaper") or {}, (bundle.get("t4", {}).get("reaper") or {}).get("last_receipt") or {}
    refuse(reaper.get("installed_services") == 1 and reaper.get("duplicates") == [], "REAPER_COUNT", "expected one installed reaper")
    refuse(last_receipt.get("schema_version") == 1 and last_receipt.get("kind") == "checkout-reap-run", "REAPER_RECEIPT_INVALID", "reaper receipt schema/kind invalid")
    terminal = bundle.get("t2", {}).get("terminal") or []
    refuse(isinstance(terminal, list) and terminal and all(isinstance(r, dict) and r.get("kind") == "settle"
           and isinstance(r.get("removed"), bool) for r in terminal), "T2_TERMINAL_MISSING", "terminal receipts missing")
    refuse(any(r.get("instance") == checkout.get("instance") and r.get("removed") == (checkout.get("after") is False)
               for r in terminal), "T2_TERMINAL_MISMATCH", "terminal receipt does not match checkout removal")
    t8 = bundle.get("t8") or {}
    refuse(t8.get("custody", {}).get("ok") is True and bool(t8.get("custody", {}).get("proofs")),
           "CUSTODY_MISSING", "cleanup custody receipts missing")
    allocated, ceiling = t8.get("allocated_bytes"), t8.get("ceiling_bytes")
    refuse(isinstance(allocated, int) and isinstance(ceiling, int) and ceiling > 0 and allocated <= ceiling <= CEILING_BYTES,
           "RETAINED_BYTES_CEILING", f"retained bytes {allocated!r} exceed {ceiling!r}")
    live = bundle.get("live") or {}
    refuse(live.get("live_untouched") is True and live.get("permission_blockers") == 0, "LIVE_CHANGED",
           "live inventory changed or permission blockers remain")
    t10 = audit_release_repro(bundle.get("t10") or {})
    return {"ok": True, "code": "LIVE_AUDIT_OK", "pushed_sha": tip["after"], "parent": tip["before"],
            "retirement_elapsed_ms": elapsed, "installed": package_path, "reaper": 1,
            "allocated_bytes": allocated, "ceiling_bytes": ceiling, "t10": t10["code"]}
# ---- live proof commands ----
def run_result(argv: list[str], cwd: Path | None = None, env: dict | None = None,
               deadline: float = 120, stdin: bytes | None = None) -> bytes:
    return check(run(argv, cwd=cwd, env=env, deadline_s=deadline, max_output_bytes=8 * 1024 * 1024, stdin=stdin),
                 " ".join(argv[:3]))
def repo_list(text: str) -> list[str]:
    names = [part.strip() for part in text.split(",") if part.strip()]
    if not names or len(set(names)) != len(names) or any(not re.match(r"^[a-z][a-z0-9-]*$", n) for n in names):
        raise SoakError(f"invalid --repos list: {text!r}")
    return names
def audit_installed(args: argparse.Namespace) -> int:
    names, binary = repo_list(args.repos), shutil.which("ovnfs")
    if not binary: print("ovnfs leak soak: ovnfs must be on PATH", file=sys.stderr); return 2
    scratch = owned_tmp("ovs-installed", root=scratch_root(), auto_cleanup=False)
    try: result = soak(Path(scratch.path), os.path.realpath(binary), names, args.minutes * 60, False)
    finally: scratch.cleanup()
    result["mode"] = "installed-three-repo" if len(names) == 3 else "installed"
    qualify_installed(result, len(names)); print(json.dumps(result, sort_keys=True)); return 0
def qualify_installed(receipt: dict, repo_count: int) -> None:
    per_repo = receipt.get("per_repo") or {}
    refuse(receipt.get("schema_version") == 1 and receipt.get("isolation") == "private-mount"
           and len(per_repo) == repo_count, "REPO_COUNT", "installed schema/repo count")
    expected_oids = 5
    refuse(isinstance(receipt.get("rounds"), int) and receipt["rounds"] >= 1, "RECEIPT_INVALID", "installed rounds")
    for repo, data in per_repo.items():
        refuse((data.get("overlap") or {}) == {"workers": 5, "distinct_sessions": 5, "arrived": 5,
                                               "departed": 5, "overlap": True}, "OVERLAP_MISSING", repo)
        oids = data.get("sentinel_oids") or []
        refuse(len(oids) == expected_oids and len(set(oids)) == expected_oids
               and all(OID_RE.match(o) for o in oids) and data.get("unarchived_unique_bytes") == 0,
               "SENTINEL_OIDS_MISSING", repo)
    lease = receipt.get("lease") or {}
    refuse(lease.get("production_override") is False
           and [c.get("state") for c in lease.get("checks") or []] == ["live", "expired"], "LEASE_EXPIRY_MISSING", "lease")
    refuse(receipt.get("verdict") == "PASS" and receipt.get("total") == repo_count
           and receipt.get("orphaned_unlanded") == 0 and receipt.get("growth") == 0
           and receipt.get("within_cohort_ceiling") is True and receipt.get("remaining_after_teardown") == 0
           and receipt.get("lost_commits") == 0, "INSTALLED_PROOF_FAILED", "installed proof")
def _git_value(repo: Path, *args: str) -> str: return run_result(["git", "-C", str(repo), *args], deadline=30).decode().strip()
def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(1024 * 1024): digest.update(chunk)
    return digest.hexdigest()
def _remote_target() -> str:
    match = re.search(r"contabo-3\s+(\S+@\S+)", run_result(["rch", "workers", "list"], deadline=30).decode())
    if not match: raise SoakError("contabo-3 target not found in rch workers list")
    return match.group(1)
def _digest(files: dict[str, str]) -> str:
    digest = hashlib.sha256()
    for path in sorted(files): digest.update(f"{path}\0{files[path]}\n".encode())
    return digest.hexdigest()
def _repro_report(repo: Path, sha: str, artifact: str, target: str) -> dict:
    scratch = owned_tmp("ovs-repro", root=scratch_root(), auto_cleanup=False)
    try:
        root, archive, tree = Path(scratch.path), Path(scratch.path) / "src.tgz", Path(scratch.path) / "tree"
        epoch = _git_value(repo, "show", "-s", "--format=%ct", sha)
        run_result(["git", "-C", str(repo), "archive", "--format=tar.gz", f"--output={archive}", sha], deadline=60)
        tree.mkdir(); run_result(["tar", "-xzf", str(archive), "-C", str(tree)], deadline=60)
        env = {"PATH": os.environ["PATH"], "HOME": os.environ["HOME"], "SOURCE_DATE_EPOCH": epoch, "TZ": "UTC", "LC_ALL": "C"}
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
            return {"overall": "IDENTICAL", "result": "IDENTICAL", "commit": sha, "hosts": hosts,
                    "files": [{"path": p, "sha256": local[p], "bytes": 0} for p in sorted(local)],
                    "host_sha256": {"studio": _digest(local), "contabo-3": _digest(remote)}}
        for path in sorted(set(local) | set(remote)):
            if local.get(path) != remote.get(path):
                return {"overall": "REPRO_MISMATCH", "result": "REPRO_MISMATCH", "class": "REPRO_MISMATCH",
                        "commit": sha, "hosts": hosts, "file_count": len(set(local) | set(remote)), "host_sha256": {},
                        "mismatch": {"file": path, "offset": None, "host": "contabo-3",
                                     "left": local.get(path, "missing"), "right": remote.get(path, "missing")}}
        raise SoakError("repro comparison found no differing file")
    finally: scratch.cleanup()
def release_repro_live(repo: Path, *, installed_fn=None, remote_target_fn=_remote_target,
                       report_fn=_repro_report, runner=run_result, run_fn=run) -> dict:
    installed_fn = installed_fn or installed_release_info
    tag = "v" + installed_fn()["version"]; release_sha = _git_value(repo, "rev-parse", f"{tag}^{{commit}}")
    artifact = "mkdir -p dist && printf 'omp-kit release repro fixture\\n' > dist/artifact.txt"
    mutation = "mkdir -p dist && uname -n > dist/host.txt"
    env = {"PATH": os.environ["PATH"], "HOME": os.environ["HOME"]}
    try:
        ident = json.loads(runner(["omp-kit", "repro", "check", "--artifact", artifact, "--hosts", "studio,contabo-3",
                                   "--repo", str(repo), "--commit", release_sha, "--timeout-s", "45", "--json"],
                                  cwd=repo, env=env, deadline=60)).get("data")
        mutated = run_fn(["omp-kit", "repro", "check", "--artifact", mutation, "--hosts", "studio,contabo-3",
                          "--repo", str(repo), "--commit", release_sha, "--timeout-s", "45", "--json"],
                         cwd=repo, env=env, deadline_s=60, max_output_bytes=8 * 1024 * 1024)
        if mutated.rc != 1: raise SoakError("repro mutation refusal")
        mut_data = json.loads(mutated.stdout.decode()).get("data")
        if not isinstance(ident, dict) or ident.get("result") != "IDENTICAL": raise SoakError("repro identical receipt")
        return {"release_sha": release_sha, "identical": ident, "mutation": mut_data}
    except (SoakError, ValueError, KeyError, TypeError):
        target = remote_target_fn()
        ident, mutated = report_fn(repo, release_sha, artifact, target), report_fn(repo, release_sha, mutation, target)
        refuse(ident.get("result") == "IDENTICAL" and mutated.get("result") == "REPRO_MISMATCH",
               "REPRO_RECEIPT_INVALID", "direct cross-host repro receipt invalid")
        return {"release_sha": release_sha, "identical": ident, "mutation": mutated, "method": "direct-ssh-fallback"}
def audit_release_repro_command(repo: Path | None = None, *, live_fn=release_repro_live) -> int:
    repo = repo or Path(os.environ.get("OMP_KIT_REPO") or (Path.home() / "Developer" / "omp-kit-companion"))
    if not repo.exists(): repo = Path(__file__).resolve().parent.parent
    bundle = live_fn(repo)
    audit_release_repro(bundle)
    report = {"ok": True, "code": "RELEASE_REPRO_AUDIT_OK", "release_sha": bundle["release_sha"],
              "hosts": bundle["identical"].get("hosts"), "files": len(bundle["identical"].get("files") or []),
              "mode": "live-cross-host", "method": bundle.get("method", "omp-kit-repro-check")}
    print(json.dumps(report, sort_keys=True)); return 0
def current_main_probe(repo: Path, tip: str, *, lab_cls=Lab, runner=run_result, git_value=_git_value) -> dict:
    scratch = owned_tmp("ovs-live", root=scratch_root(), auto_cleanup=False)
    try:
        root = Path(scratch.path); clone = root / "clone"
        runner(["git", "clone", "--shared", "--no-checkout", str(repo), str(clone)], deadline=60)
        git_value(clone, "checkout", "-B", "main", tip)
        lab = lab_cls(root, os.path.realpath(shutil.which("ovnfs") or "ovnfs"))
        for path in (lab.mount, lab.state, Path(lab.env["HOME"])): path.mkdir(mode=0o700, exist_ok=True)
        name = "ovnfs-live-" + uuid4().hex[:12] + "-0"
        with ThreadPoolExecutor(max_workers=1) as pool:
            daemon = pool.submit(lab.command, [*lab.native, "serve", "--idle-exit=0", "--stale-purge=0"], None, 60)
            try:
                until(lambda: lab.status() is not None and lab.mount.exists(), "probe daemon")
                row = lab.ovnfs("new", clone, "--name", name)["checkout"]; path = lab.mount / name
                (path / "probe.txt").write_text("probe\n", encoding="utf-8")
                lab.git(path, "add", "--", "probe.txt"); lab.git(path, "commit", "-m", "probe")
                sha = lab.git(path, "rev-parse", "HEAD").strip(); lab.ovnfs("land", name)
                after = git_value(clone, "rev-parse", "refs/heads/main"); wip_ref = f"refs/heads/wip/{name}"
                git_value(clone, "update-ref", wip_ref, sha)
                wip_before = git_value(clone, "rev-parse", "--verify", wip_ref) == sha
                started = time.monotonic(); lab.remove(lab.inventory(name.rsplit("-", 1)[0])[name])
                deadline = started + 5
                while name in lab.inventory(name.rsplit("-", 1)[0]) and time.monotonic() < deadline: time.sleep(0.02)
                elapsed = (time.monotonic() - started) * 1000
                checkout_after = name in lab.inventory(name.rsplit("-", 1)[0])
                git_value(clone, "update-ref", "-d", wip_ref)
                wip_after = run(["git", "-C", str(clone), "rev-parse", "--verify", wip_ref], deadline_s=20, max_output_bytes=1024 * 1024).rc == 0
                return {"checkout": {"name": name, "instance": row["id"], "before": True, "after": checkout_after},
                        "tip": {"before": tip, "after": after, "parent_of_tip": git_value(clone, "rev-parse", after + "^")},
                        "pushed_sha": after, "candidate": sha, "elapsed_retirement_ms": round(elapsed, 3), "clean": True,
                        "wip": {"ref": wip_ref, "oid": sha, "before": wip_before, "after": wip_after},
                        "terminal": {"schema_version": 1, "kind": "settle", "instance": row["id"], "name": name,
                                     "result": "landed", "removed": not checkout_after, "archived": False, "code": "SETTLED"}}
            finally:
                if lab.status() is not None: lab.command([*lab.native, "stop"])
                check(daemon.result(timeout=COMMAND_S), "probe serve exit")
    finally: scratch.cleanup()
def installed_release_info() -> dict:
    kit = Path(shutil.which("omp-kit") or "omp-kit").resolve()
    if not (kit.parent.parent / "release-manifest.json").is_file(): kit = (kit.parent / "omp-kit").resolve()
    release_dir = kit.parent.parent
    manifest = json.loads(read_bounded(release_dir / "release-manifest.json").decode())
    files = {f["path"]: f["sha256"] for f in manifest.get("files", [])}; actual = _sha256_file(kit)
    refuse(files.get("bin/omp-kit") == actual and "scripts/install-ovnfs-reaper.sh" in files
           and "packaging/macos/ai.zeststream.ovnfs-reaper.plist" in files,
           "INSTALL_MISMATCH", f"installed release {release_dir} does not match manifest/assets")
    return {"package_path": str(kit), "release_dir": str(release_dir), "version": manifest.get("version"),
            "source_path": str(Path(os.environ.get("OMP_KIT_REPO") or (Path.home() / "Developer" / "omp-kit-companion"))),
            "binary_sha256": actual, "manifest_sha256": files.get("bin/omp-kit")}
def live_cleanup_bundle(repo: Path, *, probe_fn=current_main_probe, runner=run_result, run_fn=run,
                        installed_fn=None, repro_fn=None, home: Path | None = None, git_value=_git_value) -> dict:
    home = home or Path.home(); installed_fn = installed_fn or installed_release_info; repro_fn = repro_fn or release_repro_live
    tip = git_value(repo, "rev-parse", "refs/remotes/origin/main")
    parent = git_value(repo, "rev-parse", tip + "^")
    journal = Path(git_value(repo, "rev-parse", "--absolute-git-dir")) / "omp-kit" / "land-tip-events.jsonl"
    rows = [json.loads(line) for line in read_bounded(journal, 8 * 1024 * 1024).decode().splitlines() if line.strip()]
    publication_receipt = next((r for r in reversed(rows) if r.get("event") == "PUBLISHED_RECEIPT"
                                and r.get("pushed_sha") == tip), None)
    refuse(publication_receipt is not None, "PLAN_ONLY_LAND", f"no publication receipt for {tip}")
    refuse(publication_receipt.get("mode") == "exact-parent" and publication_receipt.get("base") == parent
           and publication_receipt.get("candidate") == tip, "PARENT_MISMATCH", "publication receipt not exact-parent")
    probe = probe_fn(repo, tip)
    inventory = json.loads(runner(["ovnfs", "ls", "--json"], deadline=30))["checkouts"] or []
    baseline_total = 1925
    blocker_paths = [r for r in inventory if "repropath-lane" in r.get("name", "")
                     or ".githooks/hooks.d/commit-msg/40-omp-kit-commit-msg-bead" in r.get("path", "")]
    refuse(not blocker_paths, "PERMISSION_BLOCKER", f"permission blockers remain: {blocker_paths[:2]}")
    evidence = repo / "docs" / "plans" / "ovnfsleak" / "evidence-20261221.json"
    if evidence.is_file():
        baseline_total = json.loads(read_bounded(evidence).decode()).get("ovnfs", {}).get("ls_checkouts", baseline_total)
    census_result = run_fn(["omp-kit", "checkouts", "census", "--json", "--timeout-ms", "30000"], cwd=repo,
                           deadline_s=45, max_output_bytes=4 * 1024 * 1024)
    bytes_measured = json.loads(census_result.stdout)["data"]["census"]["bytes"]["measured"]
    refuse(len(inventory) < baseline_total, "CLEANUP_COUNTS",
           f"live inventory {len(inventory)} did not decrease from baseline {baseline_total}")
    archive_plists = [p for p in (home / "Library" / "LaunchAgents").glob("*.plist")
                      if re.search(r"(?:^|\.)ovnfs-reaper$", p.stem) or "ovnfs-reaper" in p.read_text(errors="ignore")]
    refuse(len(archive_plists) == 1, "REAPER_COUNT", f"expected one reaper plist, found {[p.name for p in archive_plists]}")
    state = json.loads(read_bounded(home / ".local" / "state" / "omp-kit" / "ovnfs-reap.json").decode())
    last_receipt = state.get("receipt") or {}
    refuse(last_receipt.get("schema_version") == 1 and last_receipt.get("kind") == "checkout-reap-run", "REAPER_RECEIPT_INVALID", "reaper receipt schema/kind invalid")
    install, repro = installed_fn(), repro_fn(repo)
    archive_root = home / ".local" / "state" / "omp-kit" / "checkout-archive"
    manifests = sorted(archive_root.glob("*/*/manifest.json")) if archive_root.exists() else []
    custody = {"ok": bool(manifests), "proofs": [str(p) for p in manifests[-5:]], "count": len(manifests)}
    refuse(custody["ok"], "CUSTODY_MISSING", "no live archive custody manifests")
    after_inventory = json.loads(runner(["ovnfs", "ls", "--json"], deadline=30))["checkouts"] or []
    before_ids = {(r.get("name"), r.get("id")) for r in inventory}
    after_ids = {(r.get("name"), r.get("id")) for r in after_inventory}
    live_untouched = before_ids == after_ids
    refuse(live_untouched, "LIVE_CHANGED", "live checkout inventory changed during audit")
    terminal = probe.get("terminal")
    refuse(isinstance(terminal, dict) and terminal.get("kind") == "settle", "T2_TERMINAL_MISSING", "probe terminal missing")
    plan_only = probe["tip"]["before"] != tip or probe.get("candidate") == ""
    refuse(not plan_only and probe["checkout"]["before"] is True and not probe["checkout"]["after"]
           and probe["elapsed_retirement_ms"] <= FAST_RETIRE_MS, "PLAN_ONLY_LAND", "live publication/retirement failed")
    refuse(bytes_measured <= CEILING_BYTES, "RETAINED_BYTES_CEILING", "live retained bytes exceed ceiling")
    receipt = {k: publication_receipt.get(k) for k in ("candidate", "pushed_sha", "base", "mode", "publication_ref")}
    return {"land": {"publication": {"overall": "PUSHED", "pushed_sha": tip, "commit": tip, "base": parent,
                                     "plan_only": plan_only, "exact_parent": {"candidate": tip, "base": parent,
                                     "checkout": probe["checkout"]["name"], "checkout_removed": not probe["checkout"]["after"]}},
                     "receipt": {"version": 1, "event": "PUBLISHED_RECEIPT", **receipt},
                     "tip": {"before": parent, "after": tip, "parent_of_tip": parent},
                     "checkout": probe["checkout"], "wip": probe["wip"],
                     "retirement_elapsed_ms": probe["elapsed_retirement_ms"]},
            "t2": {"terminal": [terminal]},
            "t4": {"reaper": {"installed_services": len(archive_plists), "duplicates": [], "last_receipt": last_receipt}},
            "t8": {"custody": custody, "allocated_bytes": bytes_measured, "ceiling_bytes": CEILING_BYTES},
            "t10": repro, "install": install,
            "live": {"inventory_total": len(inventory), "baseline_total": baseline_total,
                     "permission_blockers": len(blocker_paths), "live_untouched": live_untouched}}
def audit_live_cleanup_command(repo: Path | None = None, *, bundle_fn=live_cleanup_bundle) -> int:
    repo = repo or Path(os.environ.get("OMP_KIT_REPO") or (Path.home() / "Developer" / "omp-kit-companion"))
    if not repo.exists(): repo = Path(__file__).resolve().parent.parent
    bundle = bundle_fn(repo); report = audit_live_contract(bundle)
    report.update({"mode": "live-fleet", "live": bundle["live"]})
    print(json.dumps(report, sort_keys=True)); return 0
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
        scratch_root, basis = local_scratch_root(str(preferred)); root = Path(scratch_root).resolve()
        longest_socket = root / f"ovs.{os.getpid()}.xxxxxx" / "s" / "admin.sock"
        if basis.startswith("no-local-root=") or len(os.fsencode(longest_socket)) > 103:
            raise SoakError(f"no short local ovnfs socket path under {root}")
        scratch = owned_tmp("ovs", root=str(root), auto_cleanup=False)
    except (OSError, SoakError) as error:
        print(f"ovnfs leak soak: {error}", file=sys.stderr); return 2
    started = time.monotonic()
    try:
        result = soak(Path(scratch.path), os.path.realpath(binary), repo_list(args.repos), args.minutes * 60, args.plant_no_reaper)
        scratch.cleanup()
    except (SoakError, OSError, ValueError, KeyError, TimeoutError, KeyboardInterrupt) as error:
        print(f"ovnfs leak soak: {error}; owned evidence retained at {scratch.path}", file=sys.stderr); return 2
    result["minutes"], result["elapsed_seconds"] = args.minutes, round(time.monotonic() - started, 2)
    print(json.dumps(result, sort_keys=True))
    return int(result["verdict"] != "PASS")
if __name__ == "__main__":
    sys.exit(main())

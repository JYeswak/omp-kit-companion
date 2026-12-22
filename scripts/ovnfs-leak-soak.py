#!/usr/bin/env python3
"""Exercise real ovnfs lifecycle operations against five disposable Git repos.

The scoped sweep is a reference consumer of native ovnfs, not a test of the
installed fleet reaper or the six-hour policy. A failed plant is measured before
emergency teardown; the plant never leaves intentional debris on the host.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import math
import os
from pathlib import Path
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

SCENARIOS = ("land", "abandon", "crash", "long-active", "handoff")
COMMAND_S = 12
PHASE_S = 45
WORKER_S = 3 * PHASE_S
SEED = "source sentinel\n"


class SoakError(RuntimeError):
    pass


def check(result: RunResult, context: str, rc: int = 0) -> bytes:
    if result.rc != rc or result.timed_out or result.killed or result.truncated:
        raise SoakError(f"{context}: wanted rc {rc}, got {result.rc} "
                        f"(timeout={result.timed_out}, killed={result.killed}, truncated={result.truncated}): "
                        f"{result.stderr.decode('utf-8', 'replace').strip()}")
    return result.stdout


def until(probe: Callable[[], bool], label: str) -> None:
    result = poll_until(lambda _: probe(), deadline_s=PHASE_S, interval_s=0.1,
                        classify=lambda value: "success" if value else "retry")
    if result.outcome != "success":
        raise SoakError(f"timed out waiting for {label}")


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

    def require_inventory(self, namespace: str, expected: dict[str, dict]) -> dict[str, dict]:
        rows = self.inventory(namespace)
        if {name: row["id"] for name, row in rows.items()} != {
            name: row["id"] for name, row in expected.items()
        }:
            raise SoakError(f"checkout set or identity changed: expected {sorted(expected)}, saw {sorted(rows)}")
        return rows

    def inventory(self, namespace: str) -> dict[str, dict]:
        rows = self.ovnfs("ls")["checkouts"] or []
        foreign = [row["name"] for row in rows if not row["name"].startswith(namespace + "-")]
        if foreign:
            raise SoakError(f"foreign checkouts in private daemon: {foreign}")
        return {row["name"]: row for row in rows}

    def remove(self, row: dict) -> None:
        self.ovnfs("rm", row["name"], "--if-id", row["id"], "--if-touched", row["touched"])

    def verify(self, path: Path, ref: str, name: str) -> None:
        if self.git(path, "show", f"{ref}:sentinel.txt") != name + "\n":
            raise SoakError(f"wrong sentinel at {name} {ref}")
        if self.git(path, "show", f"{ref}:source.txt") != SEED:
            raise SoakError(f"source sentinel changed at {name} {ref}")

    def retire(self, row: dict, source: Path, sha: str, *, rescue: bool = False) -> None:
        name = row["name"]
        ref = "HEAD"
        if rescue:
            # Give unlanded commits exact reachable refs in the owned source. Never force-rm.
            ref = f"refs/heads/rescue/{name}"
            self.git(source, "fetch", "--no-tags", self.mount / name, f"HEAD:{ref}")
        self.verify_kept(source, ref, sha, name)
        self.remove(row)
        self.verify_kept(source, ref, sha, name)

    def verify_kept(self, source: Path, ref: str, sha: str, name: str) -> None:
        if self.git(source, "rev-parse", ref).strip() != sha:
            raise SoakError(f"commit not kept: {name} {sha} at {ref}")
        self.verify(source, ref, name)


def worker(root: Path, binary: str, repo: Path, phase: Path, name: str, scenario: str) -> int:
    lab = Lab(root, binary)
    with (root / "namespace").open("rb") as handle:
        namespace = handle.read(64).decode()
    if (not name.startswith(namespace + "-") or Path(name).name != name
            or repo.parent != root or repo.name not in {f"companion-{i}" for i in range(len(SCENARIOS))}
            or phase != root / "phase" or scenario not in SCENARIOS or lab.status() is None):
        raise SoakError("invalid internal worker scope")
    checkout = lab.ovnfs("new", repo, "--name", name)["checkout"]
    path = lab.mount / name
    if checkout["path"] != str(path) or checkout["source"] != str(repo):
        raise SoakError(f"checkout outside owned fixture: {checkout}")
    (path / "sentinel.txt").write_text(name + "\n", encoding="utf-8")
    lab.git(path, "add", "--", "sentinel.txt")
    lab.git(path, "commit", "-m", name)
    sha = lab.git(path, "rev-parse", "HEAD").strip()
    lab.verify(path, sha, name)
    atomic_replace_bytes(str(phase / name), f"{checkout['id']} {sha}\n".encode(), mode=0o600, durability="none")
    until((phase / "go").exists, "five-worker barrier")
    if scenario == "crash":
        os.kill(safe_pid(os.getpid()), signal.SIGKILL)
    if scenario == "long-active":
        until((phase / "release").exists, "long-active checkout protection check")
        lab.verify(path, sha, name)
    if scenario in {"land", "long-active"}:
        lab.ovnfs("land", name)
    return 0


def exercise(lab: Lab, namespace: str, repos: list[Path], deadline: float,
             plant: bool) -> tuple[dict, dict[str, tuple[dict, Path, str]]]:
    started = time.monotonic()
    rounds = 0
    longest_round = 0.0
    pending = {}
    while rounds == 0 or time.monotonic() + longest_round < deadline:
        round_started = time.monotonic()
        phase = lab.root / "phase"
        phase.mkdir(mode=0o700, exist_ok=True)
        lanes = {f"{namespace}-{rounds}-{i}": (repo, SCENARIOS[(i + rounds) % len(SCENARIOS)])
                 for i, repo in enumerate(repos)}
        by_scenario = {scenario: name for name, (_, scenario) in lanes.items()}
        with ThreadPoolExecutor(max_workers=len(repos)) as pool:
            jobs = {name: pool.submit(lab.command, [sys.executable, "-B", Path(__file__).resolve(),
                                 "--lane", lab.root, lab.native[0], repo, phase, name, scenario], None, WORKER_S)
                    for name, (repo, scenario) in lanes.items()}
            keeper = by_scenario["long-active"]
            try:
                def ready() -> bool:
                    for name, job in jobs.items():
                        if job.done():
                            check(job.result(timeout=COMMAND_S), f"early worker exit {name}")
                            raise SoakError(f"worker exited before the barrier: {name}")
                    return all((phase / name).is_file() for name in lanes)

                until(ready, "five concurrent workers to publish commit witnesses")
                rows = lab.inventory(namespace)
                if set(rows) != set(lanes):
                    raise SoakError(f"unexpected in-flight inventory: {sorted(rows)}")
                witnesses = {}
                for name, (repo, _) in lanes.items():
                    with (phase / name).open("rb") as handle:
                        checkout_id, sha = handle.read(256).decode().split()
                    row = rows[name]
                    if row["id"] != checkout_id or row["source"] != str(repo) or row["path"] != str(lab.mount / name):
                        raise SoakError(f"lost checkout custody: {name}")
                    witnesses[name] = (repo, sha)
                (phase / "go").touch(exist_ok=False)
                for name, job in jobs.items():
                    if name != keeper:
                        rc = -signal.SIGKILL if lanes[name][1] == "crash" else 0
                        check(job.result(timeout=WORKER_S), f"worker {name} ({lanes[name][1]})", rc)
                # Handoff: the writer is gone; a separate process lands the exact witness.
                lab.ovnfs("land", by_scenario["handoff"])
                for name, row in lab.require_inventory(namespace, rows).items():
                    if name == keeper:
                        continue
                    repo, sha = witnesses[name]
                    rescue = lanes[name][1] in {"abandon", "crash"}
                    if rescue and plant:
                        lab.verify(lab.mount / name, sha, name)
                        pending[name] = (row, repo, sha)
                        continue
                    lab.retire(row, repo, sha, rescue=rescue)
                if jobs[keeper].done():
                    raise SoakError("long-active worker exited before release")
                lab.require_inventory(namespace, {keeper: rows[keeper], **{name: entry[0] for name, entry in pending.items()}})
            finally:
                (phase / "go").touch()
                (phase / "release").touch()
            check(jobs[keeper].result(timeout=WORKER_S), f"worker {keeper}")
        repo, sha = witnesses[keeper]
        retained = {keeper: rows[keeper], **{name: entry[0] for name, entry in pending.items()}}
        lab.retire(lab.require_inventory(namespace, retained)[keeper], repo, sha)
        rounds += 1
        for name in (*lanes, "go", "release"):
            (phase / name).unlink()
        if plant or lab.inventory(namespace):
            break
        longest_round = max(longest_round, time.monotonic() - round_started)

    rows = lab.inventory(namespace)
    orphaned = sum(row["name"] in pending for row in rows.values())
    return {"verdict": "LEAK" if rows else "PASS", "isolation": "private-mount",
            "namespace": namespace, "rounds": rounds, "peak_parallel_workers": len(repos),
            "scenarios": dict.fromkeys(SCENARIOS, rounds), "total": len(rows), "live": 0,
            "orphaned_unlanded": orphaned, "lost_commits": 0,
            "work_seconds": round(time.monotonic() - started, 2)}, pending


def soak(root: Path, binary: str, repos_name: str, seconds: float, plant: bool) -> dict:
    started = time.monotonic()
    lab = Lab(root, binary)
    for path in (lab.mount, lab.state, Path(lab.env["HOME"])):
        path.mkdir(mode=0o700)
    original_device = lab.mount.stat().st_dev
    namespace = "ovnfs-soak-" + uuid4().hex
    (root / "namespace").write_text(namespace, encoding="utf-8")
    repos = [root / f"{repos_name}-{lane}" for lane in range(len(SCENARIOS))]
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
            # Reserve as much time for shutdown as fixture setup and mount took,
            # and admit another round only if the longest observed one would fit.
            startup = time.monotonic() - started
            result, pending = exercise(lab, namespace, repos, started + seconds - startup, plant)
            # Measure the negative before cleaning it up; never leave injected orphans.
            for row, repo, sha in pending.values():
                lab.retire(row, repo, sha, rescue=True)
            result["remaining_after_teardown"] = len(lab.inventory(namespace))
            if result["remaining_after_teardown"]:
                raise SoakError(f"owned checkout teardown failed: {result}")
        finally:
            if lab.status() is not None:
                check(lab.command([*lab.native, "stop"]), "isolated ovnfs stop")
            check(daemon.result(timeout=2 * COMMAND_S), "isolated ovnfs serve exit")
            if lab.status() is not None or lab.mount.stat().st_dev != original_device:
                raise SoakError("isolated daemon or mount did not retire")
    return result


def cancelled(signum: int, _frame: object) -> None:
    raise SoakError(f"interrupted by {signal.Signals(signum).name}")


def main() -> int:
    if sys.argv[1:2] == ["--lane"]:
        root, binary, repo, phase, name, scenario = sys.argv[2:]
        return worker(Path(root), binary, Path(repo), Path(phase), name, scenario)
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--workers", type=int, choices=[len(SCENARIOS)], default=len(SCENARIOS))
    parser.add_argument("--minutes", type=float, default=2, help="run budget in minutes (default: 2; live: 240; at least one complete round)")
    parser.add_argument("--repos", choices=["companion"], default="companion",
                        help="fixture profile: synthetic Git repos, never the working repo")
    parser.add_argument("--plant-no-reaper", action="store_true", help="skip orphan sweep in one round; expect exit 1")
    args = parser.parse_args()
    if not math.isfinite(args.minutes) or not 0 < args.minutes <= 240:
        parser.error("--minutes must be finite and in (0, 240]")
    binary = shutil.which("ovnfs")
    if not binary:
        parser.error("ovnfs must be on PATH")
    for signum in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(signum, cancelled)
    # Export-runner TMPDIRs can exceed macOS's 103-byte Unix socket pathname limit.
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
        result = soak(Path(scratch.path), os.path.realpath(binary), args.repos, args.minutes * 60,
                      args.plant_no_reaper)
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

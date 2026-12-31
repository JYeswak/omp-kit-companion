#!/usr/bin/env python3
"""Shared named-worker RCH capacity controller callable from shell, Python and TS.

Reports bytes against the native disk floor; only below floor does it acquire the
fleet maintenance exclusion, drain one named configured worker, require fresh
drained and zero-slot/queue evidence, preview the runbook-scoped native ``rch gc``
for that exact worker, apply one bounded native ``rch gc --workers <id> --apply``
with no additional roots, re-enable only a drain it acquired, and re-probe the same
worker before admitting.  An admission is an observation, never a reservation or a
post-build verdict; tests inject the probe and reclaim seams.
"""
from __future__ import annotations

import argparse
import fcntl
import json
import math
import os
import sys
import time
from pathlib import Path
from typing import Any, Callable, Mapping, Sequence

_HERE = Path(__file__).resolve()
_SCRIPTS_DIR = _HERE.parent.parent
if str(_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS_DIR))
import kitlib_run  # noqa: E402  (bounded child runs; sibling in every release)

GIB = 1024 ** 3
DISK_FLOOR_BYTES = 30 * GIB
MEMORY_PRESSURE_REFUSE = 90
MAX_WORKERS = 64
MAX_REQUEST_BYTES = 256 * 1024
MAX_OUTPUT_BYTES = 4 * 1024 * 1024
PROBE_TIMEOUT_S = 30.0
DRAIN_TIMEOUT_S = 30.0
PREVIEW_TIMEOUT_S = 960.0
APPLY_TIMEOUT_S = 960.0
ENABLE_TIMEOUT_S = 30.0
NO_CLAIM = "Admission observes capacity only, not a reservation; native reservation and owner post-build policy still decide the build."
_WORKER_CHARS = set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-")


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_nonneg_int(value: Any) -> bool:
    return _is_int(value) and value >= 0


def _valid_worker_id(value: Any) -> bool:
    if not isinstance(value, str) or not 1 <= len(value) <= 64:
        return False
    if not (value[0].isalnum() or value[0] == "_"):
        return False
    return all(ch in _WORKER_CHARS for ch in value)


def _default_exclusion_path() -> Path:
    override = os.environ.get("OMP_KIT_RCH_MAINTENANCE_LOCK")
    if override:
        return Path(override)
    state = os.environ.get("XDG_STATE_HOME")
    root = Path(state) if state else Path.home() / ".local" / "state"
    return root / "omp-kit" / "rch-maintenance.lock"


class MaintenanceExclusion:
    """One-process fleet maintenance exclusion (non-blocking exclusive flock)."""

    def __init__(self, path: str | os.PathLike[str] | None = None) -> None:
        self.path = Path(path) if path is not None else _default_exclusion_path()
        self._fd: int | None = None

    def try_acquire(self) -> bool:
        if self._fd is not None:
            return True
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            fd = os.open(self.path, os.O_CREAT | os.O_RDWR, 0o600)
        except OSError:
            return False
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            os.close(fd)
            return False
        self._fd = fd
        try:
            os.ftruncate(fd, 0)
            os.write(fd, json.dumps({"pid": os.getpid(), "acquired_unix": int(time.time())}).encode("utf-8"))
        except OSError:
            pass
        return True

    def release(self) -> None:
        fd = self._fd
        self._fd = None
        if fd is None:
            return
        try:
            fcntl.flock(fd, fcntl.LOCK_UN)
        finally:
            os.close(fd)


def _result(
    outcome: str,
    worker: str | None,
    free_bytes: Any,
    needed_bytes: Any,
    reclaimed_bytes: Any,
    reason: str,
    *,
    reclaim_attempted: bool,
    reclaim_reason: str,
    **extra: Any,
) -> dict[str, Any]:
    out: dict[str, Any] = {
        "outcome": outcome,
        "reason": reason,
        "worker": worker,
        "free_bytes": free_bytes if _is_nonneg_int(free_bytes) else None,
        "needed_bytes": needed_bytes if _is_nonneg_int(needed_bytes) else None,
        "reclaimed_bytes": reclaimed_bytes if _is_nonneg_int(reclaimed_bytes) else 0,
        "reclaim_attempted": bool(reclaim_attempted),
        "reclaim_reason": reclaim_reason,
        "admission_is_observation": True,
        "reservation_required": True,
        "no_claim": NO_CLAIM,
    }
    for key, value in extra.items():
        if value is not None:
            out[key] = value
    return out


def _extract_observation(value: Any, transfer_bytes: int) -> dict[str, Any] | None:
    if not isinstance(value, Mapping):
        return None
    worker = value.get("worker")
    if not _valid_worker_id(worker):
        return None
    configured = value.get("configured")
    if not isinstance(configured, bool):
        return None
    status = value.get("status")
    fresh = value.get("pressure_telemetry_fresh")
    confidence = value.get("pressure_confidence")
    pressure = value.get("pressure_state")
    if not isinstance(status, str) or not isinstance(fresh, bool) or not isinstance(confidence, str) or not isinstance(pressure, str):
        return None
    ints: dict[str, int] = {}
    for key in ("used_slots", "total_slots", "active_builds", "queued_builds", "free_bytes", "floor_bytes"):
        raw = value.get(key)
        if not _is_nonneg_int(raw):
            return None
        ints[key] = raw
    if ints["used_slots"] > ints["total_slots"]:
        return None
    extras: dict[str, int] = {}
    for key in ("reserved_bytes", "workload_bytes", "native_required_bytes", "observation_transfer_bytes"):
        raw = value.get(key, 0)
        if raw is None:
            raw = 0
        if not _is_nonneg_int(raw):
            return None
        extras[key] = raw
    native_ok = value.get("native_admission_ok")
    admission_open = value.get("native_admission_open")
    if not isinstance(native_ok, bool) or not isinstance(admission_open, bool):
        return None
    owner = value.get("maintenance_owner")
    if owner is not None and not isinstance(owner, str):
        return None
    memory = value.get("memory_pressure")
    if memory is not None:
        if isinstance(memory, bool) or not isinstance(memory, (int, float)) or not math.isfinite(memory) or memory < 0:
            return None
    admission_reason = value.get("native_admission_reason")
    if admission_reason is not None and not isinstance(admission_reason, str):
        admission_reason = None
    transfer_total = transfer_bytes + extras["observation_transfer_bytes"]
    components = ints["floor_bytes"] + extras["reserved_bytes"] + extras["workload_bytes"] + transfer_total
    native_needed = extras["native_required_bytes"] + transfer_total if extras["native_required_bytes"] > 0 else 0
    needed = max(components, native_needed)
    return {
        "worker": worker,
        "configured": configured,
        "status": status,
        "fresh": fresh,
        "confidence": confidence,
        "pressure": pressure,
        "used_slots": ints["used_slots"],
        "total_slots": ints["total_slots"],
        "free_slots": ints["total_slots"] - ints["used_slots"],
        "active_builds": ints["active_builds"],
        "queued_builds": ints["queued_builds"],
        "free_bytes": ints["free_bytes"],
        "floor_bytes": ints["floor_bytes"],
        "needed_bytes": needed,
        "native_ok": native_ok,
        "native_admission_reason": admission_reason,
        "native_admission_open": admission_open,
        "maintenance_owner": owner,
        "memory_pressure": memory,
    }


def _trust_problem(obs: Mapping[str, Any], required_slots: int) -> str | None:
    if not obs["configured"]:
        return "worker_not_configured"
    if obs["floor_bytes"] < DISK_FLOOR_BYTES:
        return "floor_below_native"
    if obs["status"] != "healthy":
        return "worker_not_healthy"
    if not obs["fresh"]:
        return "telemetry_stale"
    if obs["confidence"] != "high":
        return "telemetry_unproven"
    if obs["pressure"] not in ("healthy", "warning"):
        return "pressure_untrusted"
    if not obs["native_admission_open"]:
        return "native_maintenance_closed"
    if obs["maintenance_owner"] is not None:
        return "native_maintenance_busy"
    if obs["memory_pressure"] is not None and obs["memory_pressure"] >= MEMORY_PRESSURE_REFUSE:
        return "memory_pressure_refused"
    if obs["free_slots"] < required_slots:
        return "slots_insufficient"
    return None


def _drain_evidence_problem(obs: Mapping[str, Any]) -> str | None:
    if not obs["configured"]:
        return "drain_unconfirmed"
    if obs["floor_bytes"] < DISK_FLOOR_BYTES:
        return "floor_below_native"
    if obs["status"] != "drained":
        return "drain_unconfirmed"
    if obs["used_slots"] != 0 or obs["active_builds"] != 0 or obs["queued_builds"] != 0:
        return "drain_unconfirmed"
    if not obs["fresh"] or obs["confidence"] != "high" or obs["pressure"] not in ("healthy", "warning"):
        return "drain_unconfirmed"
    if not obs["native_admission_open"]:
        return "native_maintenance_closed"
    if obs["maintenance_owner"] is not None:
        return "native_maintenance_busy"
    return None


def _call_probe(probe: Callable[[str, bool], Any], worker: str, fresh: bool) -> tuple[Any, str | None]:
    try:
        return probe(worker, fresh), None
    except Exception as error:  # a probe failure is a typed refusal, never an admission
        return None, f"probe_error:{type(error).__name__}"


def _call_reclaim(seam: Callable[[Sequence[str], float], Any], args: Sequence[str], deadline_s: float) -> dict[str, Any]:
    try:
        value = seam(list(args), deadline_s)
    except Exception as error:
        return {"exit": None, "stdout": "", "timedOut": False, "ok": False, "detail": f"reclaim_error:{type(error).__name__}"}
    if not isinstance(value, Mapping):
        return {"exit": None, "stdout": "", "timedOut": False, "ok": False, "detail": "reclaim_response_invalid"}
    raw_exit = value.get("exit")
    stdout = value.get("stdout", "")
    timed_out = value.get("timedOut", False)
    ok_flag = value.get("ok")
    return {
        "exit": raw_exit if _is_int(raw_exit) else None,
        "stdout": stdout if isinstance(stdout, str) else "",
        "timedOut": timed_out is True,
        "ok": ok_flag if isinstance(ok_flag, bool) else None,
        "detail": value.get("detail") if isinstance(value.get("detail"), str) else None,
    }


def _command_ok(resp: Mapping[str, Any]) -> bool:
    return resp.get("exit") == 0 and resp.get("timedOut") is False and resp.get("ok") is not False


def _json_success(resp: Mapping[str, Any]) -> dict[str, Any] | None:
    if not _command_ok(resp):
        return None
    try:
        parsed = json.loads(str(resp.get("stdout", "")))
    except (ValueError, TypeError):
        return None
    if not isinstance(parsed, dict) or parsed.get("success") is not True:
        return None
    return parsed


def _safe_runbook_entry(entry: Any) -> bool:
    if not isinstance(entry, Mapping):
        return False
    path = entry.get("path")
    if not isinstance(path, str) or not path.startswith("/") or "\0" in path or ".." in path.split("/"):
        return False
    base = path.rsplit("/", 1)[-1]
    if not (
        base == ".rch-target"
        or base.startswith(".rch-target-")
        or base.startswith("rch_target_")
        or base.startswith("rch-cargo-cache-")
    ):
        return False
    home = Path.home()
    owners = (str(home / "Developer"), str(home / "rch-build" / "rch-remote" / "offroot"))
    for root in owners:
        if path == root or path.startswith(root.rstrip("/") + "/"):
            return False
    parts = path.split("/")
    if "Developer" in parts or "offroot" in parts:
        return False
    if entry.get("reason") == "source-ownership":
        return False
    verdict = entry.get("verdict")
    if verdict is not None and str(verdict).lower() not in ("collect", "collectable"):
        return False
    klass = entry.get("class")
    if klass is not None and str(klass).upper() == "OWNER-ONLY":
        return False
    return True


def _parse_gc_row(resp: Mapping[str, Any], worker: str, apply: bool) -> tuple[dict[str, Any] | None, str | None]:
    payload = _json_success(resp)
    if payload is None:
        return None, "gc_response_invalid"
    data = payload.get("data")
    workers = data.get("workers") if isinstance(data, Mapping) else None
    if not isinstance(workers, list) or len(workers) != 1:
        return None, "gc_worker_scope_mismatch"
    row = workers[0]
    if not isinstance(row, Mapping) or row.get("id") != worker:
        return None, "gc_worker_scope_mismatch"
    if row.get("ok") is not True or row.get("phase") != "complete" or row.get("timed_out") is True or row.get("error"):
        return None, "gc_incomplete"
    if apply:
        freed_kb = row.get("freed_kb")
        if not _is_nonneg_int(freed_kb):
            return None, "gc_apply_bytes_unknown"
        return {"freed_kb": freed_kb}, None
    dirs = row.get("dirs")
    if not isinstance(dirs, list):
        return None, "gc_preview_dirs_missing"
    if any(not _safe_runbook_entry(entry) for entry in dirs):
        return None, "gc_preview_outside_runbook"
    would_free = row.get("would_free_kb")
    return {
        "dirs": dirs,
        "would_free_kb": would_free if _is_nonneg_int(would_free) else None,
    }, None


def _enable_worker(reclaim: Callable[[Sequence[str], float], Any], worker: str) -> bool:
    for _attempt in range(2):
        response = _call_reclaim(reclaim, ["workers", "enable", worker, "--json"], ENABLE_TIMEOUT_S)
        if _json_success(response) is not None:
            return True
    return False


def _required_gib(reason: Any) -> int | None:
    if not isinstance(reason, str):
        return None
    marker = "requires "
    index = reason.find(marker)
    if index < 0:
        return None
    parts = reason[index + len(marker):].split()
    if len(parts) < 2 or parts[1] != "GiB":
        return None
    try:
        value = float(parts[0])
    except ValueError:
        return None
    if not math.isfinite(value) or value < 0:
        return None
    return int(round(value * GIB))


class NativeRchSeams:
    """Default shell/Python/TS seams: bounded native rch argv only."""

    def __init__(self, executable: str = "rch") -> None:
        self.executable = executable

    def reclaim(self, args: Sequence[str], deadline_s: float) -> dict[str, Any]:
        argv = [self.executable, *args]
        try:
            result = kitlib_run.run(argv, deadline_s=deadline_s, max_output_bytes=MAX_OUTPUT_BYTES)
        except OSError as error:
            return {"exit": None, "stdout": "", "timedOut": False, "ok": False, "detail": f"spawn_failed:{type(error).__name__}"}
        timed_out = bool(result.timed_out or result.killed)
        return {
            "exit": result.rc,
            "stdout": result.stdout.decode("utf-8", "replace"),
            "timedOut": timed_out,
            "ok": result.rc == 0 and not timed_out,
        }

    def _json(self, args: Sequence[str], deadline_s: float) -> dict[str, Any] | None:
        response = self.reclaim(args, deadline_s)
        if not _command_ok(response):
            return None
        try:
            parsed = json.loads(response["stdout"])
        except ValueError:
            return None
        if not isinstance(parsed, dict) or parsed.get("success") is not True:
            return None
        return parsed

    def probe(self, worker: str, fresh: bool, *, required_slots: int, command: Sequence[str], transfer_bytes: int) -> dict[str, Any]:
        del required_slots, transfer_bytes  # native admit sizing is carried in native_required_bytes
        admission = self._json(["daemon", "admission", "status", "--json"], PROBE_TIMEOUT_S)
        admission_data = admission.get("data") if isinstance(admission, Mapping) else None
        admission_open = (
            isinstance(admission_data, Mapping)
            and admission_data.get("status") == "open"
            and admission_data.get("admission_closed") is False
            and admission_data.get("maintenance_owner") is None
        )
        owner = admission_data.get("maintenance_owner") if isinstance(admission_data, Mapping) else None
        force_stale = False
        if fresh:
            probe_reply = self._json(["workers", "probe", worker, "--json"], PROBE_TIMEOUT_S)
            results = None
            if probe_reply is not None:
                pdata = probe_reply.get("data")
                results = pdata.get("results") if isinstance(pdata, Mapping) else None
            probe_ok = isinstance(results, list) and any(
                isinstance(row, Mapping) and row.get("id") == worker and row.get("status") == "ok" for row in results
            )
            force_stale = not probe_ok
        status = self._json(["status", "--json"], PROBE_TIMEOUT_S)
        if status is None:
            return {"worker": worker, "configured": False, "status": "unknown", "pressure_telemetry_fresh": False,
                    "pressure_confidence": "unknown", "pressure_state": "unknown", "used_slots": 0, "total_slots": 0,
                    "active_builds": 0, "queued_builds": 0, "free_bytes": None, "floor_bytes": DISK_FLOOR_BYTES,
                    "native_admission_ok": False, "native_admission_open": False, "maintenance_owner": owner}
        data = status.get("data")
        daemon = data.get("daemon") if isinstance(data, Mapping) else None
        workers = daemon.get("workers") if isinstance(daemon, Mapping) else None
        rows = workers if isinstance(workers, list) else []
        row = next((item for item in rows if isinstance(item, Mapping) and item.get("id") == worker), None)
        if not isinstance(row, Mapping):
            return {"worker": worker, "configured": False, "status": "unknown", "pressure_telemetry_fresh": False,
                    "pressure_confidence": "unknown", "pressure_state": "unknown", "used_slots": 0, "total_slots": 0,
                    "active_builds": 0, "queued_builds": 0, "free_bytes": None, "floor_bytes": DISK_FLOOR_BYTES,
                    "native_admission_ok": False, "native_admission_open": admission_open, "maintenance_owner": owner}
        active = daemon.get("active_builds") if isinstance(daemon, Mapping) else None
        queued = daemon.get("queued_builds") if isinstance(daemon, Mapping) else None
        active_rows = active if isinstance(active, list) else []
        queued_rows = queued if isinstance(queued, list) else []

        def worker_of(item: Any) -> str | None:
            if not isinstance(item, Mapping):
                return None
            for key in ("worker_id", "worker", "workerId"):
                candidate = item.get(key)
                if isinstance(candidate, str):
                    return candidate
            return None

        free_bytes: int | None = None
        raw_bytes = row.get("pressure_build_disk_free_bytes")
        raw_gb = row.get("pressure_build_disk_free_gb")
        if isinstance(raw_bytes, (int, float)) and not isinstance(raw_bytes, bool) and math.isfinite(raw_bytes) and raw_bytes >= 0:
            free_bytes = int(raw_bytes)
        elif isinstance(raw_gb, (int, float)) and not isinstance(raw_gb, bool) and math.isfinite(raw_gb) and raw_gb >= 0:
            free_bytes = int(round(raw_gb * 1_000_000_000))
        admit_reply = self._json(["admit", "--job", "--worker", worker, "--json", "--", *command], PROBE_TIMEOUT_S)
        admission_ok = False
        admission_reason = None
        native_required = DISK_FLOOR_BYTES
        if admit_reply is not None:
            adata = admit_reply.get("data")
            selection = adata.get("selection") if isinstance(adata, Mapping) else None
            diagnostics = selection.get("diagnostics") if isinstance(selection, Mapping) else None
            diag_rows = diagnostics.get("workers") if isinstance(diagnostics, Mapping) else None
            diag = next(
                (item for item in diag_rows if isinstance(item, Mapping) and item.get("worker_id") == worker),
                None,
            ) if isinstance(diag_rows, list) else None
            if isinstance(diag, Mapping):
                admission_ok = diag.get("final_decision") == "admit"
                admission_reason = diag.get("final_reason") if isinstance(diag.get("final_reason"), str) else None
                parsed = _required_gib(admission_reason)
                if parsed is not None:
                    native_required = parsed
        memory = row.get("pressure_memory_pressure")
        if isinstance(memory, bool) or not isinstance(memory, (int, float)) or not math.isfinite(memory) or memory < 0:
            memory = None
        return {
            "worker": worker,
            "configured": True,
            "status": row.get("status") if isinstance(row.get("status"), str) else "unknown",
            "pressure_telemetry_fresh": row.get("pressure_telemetry_fresh") is True and not force_stale,
            "pressure_confidence": row.get("pressure_confidence") if isinstance(row.get("pressure_confidence"), str) else "unknown",
            "pressure_state": row.get("pressure_state") if isinstance(row.get("pressure_state"), str) else "unknown",
            "used_slots": row.get("used_slots") if _is_nonneg_int(row.get("used_slots")) else 0,
            "total_slots": row.get("total_slots") if _is_nonneg_int(row.get("total_slots")) else 0,
            "active_builds": sum(1 for item in active_rows if worker_of(item) == worker),
            "queued_builds": len(queued_rows),
            "free_bytes": free_bytes,
            "floor_bytes": DISK_FLOOR_BYTES,
            "reserved_bytes": 0,
            "workload_bytes": 0,
            "native_required_bytes": native_required,
            "native_admission_ok": admission_ok,
            "native_admission_reason": admission_reason,
            "native_admission_open": admission_open,
            "maintenance_owner": owner,
            "memory_pressure": memory,
        }


def admit_named_worker(
    worker: str,
    *,
    required_slots: int = 1,
    command: Sequence[str] = ("cargo", "test", "-j", "2"),
    transfer_bytes: int = 0,
    probe: Callable[[str, bool], Any] | None = None,
    reclaim: Callable[[Sequence[str], float], Any] | None = None,
    exclusion_path: str | os.PathLike[str] | None = None,
) -> dict[str, Any]:
    """Admit one named configured worker, reclaiming only when below the floor."""
    if not _valid_worker_id(worker):
        return _result("REFUSED", None, None, None, 0, "invalid_worker", reclaim_attempted=False, reclaim_reason="invalid_worker")
    if not _is_int(required_slots) or required_slots < 1:
        return _result("REFUSED", worker, None, None, 0, "invalid_slots", reclaim_attempted=False, reclaim_reason="invalid_slots")
    if not _is_nonneg_int(transfer_bytes):
        return _result("REFUSED", worker, None, None, 0, "invalid_transfer", reclaim_attempted=False, reclaim_reason="invalid_transfer")
    if isinstance(command, (str, bytes)) or not command or any(not isinstance(arg, str) or "\0" in arg for arg in command):
        return _result("REFUSED", worker, None, None, 0, "invalid_command", reclaim_attempted=False, reclaim_reason="invalid_command")
    native = NativeRchSeams()
    if probe is None:
        probe = lambda item, fresh: native.probe(  # noqa: E731
            item, fresh, required_slots=required_slots, command=command, transfer_bytes=transfer_bytes
        )
    if reclaim is None:
        reclaim = native.reclaim

    raw, probe_error = _call_probe(probe, worker, False)
    if probe_error is not None:
        return _result("REFUSED", worker, None, None, 0, probe_error, reclaim_attempted=False, reclaim_reason=probe_error)
    obs = _extract_observation(raw, transfer_bytes)
    if obs is None:
        return _result("REFUSED", worker, None, None, 0, "probe_invalid", reclaim_attempted=False, reclaim_reason="probe_invalid")
    if obs["worker"] != worker:
        return _result("REFUSED", worker, None, None, 0, "probe_worker_mismatch", reclaim_attempted=False, reclaim_reason="probe_worker_mismatch")
    free_before, needed_before = obs["free_bytes"], obs["needed_bytes"]
    problem = _trust_problem(obs, required_slots)
    if problem is not None:
        return _result("REFUSED", worker, free_before, needed_before, 0, problem, reclaim_attempted=False, reclaim_reason=problem)
    if free_before >= needed_before:
        if not obs["native_ok"]:
            return _result("REFUSED", worker, free_before, needed_before, 0, "native_admission_denied",
                           reclaim_attempted=False, reclaim_reason="native_admission_denied",
                           detail=obs["native_admission_reason"])
        return _result("ADMIT", worker, free_before, needed_before, 0, "above_floor_no_reclaim",
                       reclaim_attempted=False, reclaim_reason="above_floor")
    if obs["used_slots"] != 0 or obs["active_builds"] != 0 or obs["queued_builds"] != 0:
        return _result("REFUSED", worker, free_before, needed_before, 0, "worker_busy",
                       reclaim_attempted=False, reclaim_reason="worker_busy")

    exclusion = MaintenanceExclusion(exclusion_path)
    if not exclusion.try_acquire():
        return _result("REFUSED", worker, free_before, needed_before, 0, "maintenance_custody_busy",
                       reclaim_attempted=False, reclaim_reason="maintenance_custody_busy")
    drain_acquired = False
    enabled = False
    try:
        drain_response = _call_reclaim(reclaim, ["workers", "drain", worker, "--yes", "--json"], DRAIN_TIMEOUT_S)
        if _json_success(drain_response) is None:
            return _result("REFUSED", worker, free_before, needed_before, 0, "drain_failed",
                           reclaim_attempted=False, reclaim_reason="drain_failed", drain_acquired=False)
        drain_acquired = True

        drained_raw, drained_error = _call_probe(probe, worker, True)
        drained = _extract_observation(drained_raw, transfer_bytes) if drained_error is None else None
        drain_problem = "drain_unconfirmed" if drained is None else None
        if drained is not None and drained["worker"] != worker:
            drain_problem = "drain_worker_mismatch"
        elif drained is not None:
            drain_problem = _drain_evidence_problem(drained)
        if drain_problem is not None:
            enabled = _enable_worker(reclaim, worker)
            drain_acquired = False
            return _result("REFUSED", worker, free_before, needed_before, 0, drain_problem,
                           reclaim_attempted=False, reclaim_reason=drain_problem,
                           drain_acquired=True, enabled=enabled)

        preview_response = _call_reclaim(reclaim, ["gc", "--workers", worker, "--json"], PREVIEW_TIMEOUT_S)
        preview, preview_problem = _parse_gc_row(preview_response, worker, apply=False)
        if preview_problem is not None or preview is None:
            reason = preview_problem or "gc_preview_failed"
            enabled = _enable_worker(reclaim, worker)
            drain_acquired = False
            return _result("REFUSED", worker, free_before, needed_before, 0, reason,
                           reclaim_attempted=False, reclaim_reason=reason,
                           drain_acquired=True, enabled=enabled)
        if not preview["dirs"]:
            enabled = _enable_worker(reclaim, worker)
            drain_acquired = False
            return _result("REFUSED", worker, free_before, needed_before, 0, "no_reclaim_candidates",
                           reclaim_attempted=False, reclaim_reason="no_reclaim_candidates",
                           drain_acquired=True, enabled=enabled)

        apply_response = _call_reclaim(reclaim, ["gc", "--workers", worker, "--apply", "--json"], APPLY_TIMEOUT_S)
        applied, apply_problem = _parse_gc_row(apply_response, worker, apply=True)
        if apply_problem is not None or applied is None:
            reason = apply_problem or "gc_apply_failed"
            enabled = _enable_worker(reclaim, worker)
            drain_acquired = False
            return _result("REFUSED", worker, free_before, needed_before, 0, reason,
                           reclaim_attempted=True, reclaim_reason="apply_not_confirmed",
                           drain_acquired=True, enabled=enabled)
        reclaimed_bytes = applied["freed_kb"] * 1024

        enabled = _enable_worker(reclaim, worker)
        drain_acquired = False
        if not enabled:
            return _result("REFUSED", worker, free_before, needed_before, reclaimed_bytes, "enable_failed",
                           reclaim_attempted=True, reclaim_reason="enable_failed",
                           drain_acquired=True, enabled=False)

        fresh_raw, fresh_error = _call_probe(probe, worker, True)
        fresh = _extract_observation(fresh_raw, transfer_bytes) if fresh_error is None else None
        if fresh is None:
            return _result("REFUSED", worker, None, None, reclaimed_bytes, fresh_error or "reprobe_invalid",
                           reclaim_attempted=True, reclaim_reason="reprobe_invalid",
                           drain_acquired=True, enabled=True)
        if fresh["worker"] != worker:
            return _result("REFUSED", worker, None, None, reclaimed_bytes, "reprobe_worker_mismatch",
                           reclaim_attempted=True, reclaim_reason="reprobe_worker_mismatch",
                           drain_acquired=True, enabled=True)
        fresh_free, fresh_needed = fresh["free_bytes"], fresh["needed_bytes"]
        fresh_problem = _trust_problem(fresh, required_slots)
        if fresh_problem is not None:
            return _result("REFUSED", worker, fresh_free, fresh_needed, reclaimed_bytes, fresh_problem,
                           reclaim_attempted=True, reclaim_reason=fresh_problem,
                           drain_acquired=True, enabled=True)
        if not fresh["native_ok"]:
            return _result("REFUSED", worker, fresh_free, fresh_needed, reclaimed_bytes, "native_admission_denied",
                           reclaim_attempted=True, reclaim_reason="native_admission_denied",
                           drain_acquired=True, enabled=True, detail=fresh["native_admission_reason"])
        if fresh_free < fresh_needed:
            return _result("REFUSED", worker, fresh_free, fresh_needed, reclaimed_bytes, "insufficient_capacity",
                           reclaim_attempted=True, reclaim_reason="native_rch_gc_applied",
                           drain_acquired=True, enabled=True)
        return _result("ADMIT", worker, fresh_free, fresh_needed, reclaimed_bytes, "admitted_after_reclaim",
                       reclaim_attempted=True, reclaim_reason="native_rch_gc_applied",
                       drain_acquired=True, enabled=True)
    finally:
        if drain_acquired:
            _enable_worker(reclaim, worker)
        exclusion.release()


def validate_worker_targets(mapping: Any) -> dict[str, str]:
    """Validate the suite adapter's configured-worker ID-to-target mapping."""
    if not isinstance(mapping, Mapping) or len(mapping) == 0 or len(mapping) > MAX_WORKERS:
        raise ValueError("worker target mapping must be a non-empty bounded object")
    out: dict[str, str] = {}
    for worker, target in mapping.items():
        if not _valid_worker_id(worker):
            raise ValueError("invalid configured worker id")
        if not isinstance(target, str) or not target or "\0" in target or any(ch.isspace() for ch in target):
            raise ValueError("invalid worker target")
        out[worker] = target
    return out


def admit_configured_workers(
    targets: Mapping[str, str],
    *,
    required_slots: int = 1,
    command: Sequence[str] = ("cargo", "test", "-j", "2"),
    transfer_bytes: int = 0,
    probe: Callable[[str, bool], Any] | None = None,
    reclaim: Callable[[Sequence[str], float], Any] | None = None,
    exclusion_path: str | os.PathLike[str] | None = None,
) -> dict[str, Any]:
    """Bounded iteration over validated configured worker IDs using the single-worker core."""
    try:
        validated = validate_worker_targets(targets)
    except ValueError:
        return _result("REFUSED", None, None, None, 0, "invalid_worker_mapping",
                       reclaim_attempted=False, reclaim_reason="invalid_worker_mapping")
    attempts: list[dict[str, Any]] = []
    for worker in sorted(validated):
        result = admit_named_worker(
            worker, required_slots=required_slots, command=command, transfer_bytes=transfer_bytes,
            probe=probe, reclaim=reclaim, exclusion_path=exclusion_path,
        )
        attempts.append(result)
        if result["outcome"] == "ADMIT":
            admitted = dict(result)
            admitted["attempts"] = attempts
            admitted["selection_mode"] = "configured_worker_iteration"
            admitted["targets_validated"] = True
            return admitted
        if result["reason"] == "maintenance_custody_busy":
            break
    return _result("REFUSED", None, None, None, 0, "no_admitted_worker",
                   reclaim_attempted=any(item["reclaim_attempted"] for item in attempts),
                   reclaim_reason="no_admitted_worker", attempts=attempts,
                   selection_mode="configured_worker_iteration", targets_validated=True)


def _load_request(argv: Sequence[str]) -> tuple[dict[str, Any] | None, str | None]:
    parser = argparse.ArgumentParser(description="Named RCH worker capacity admission controller")
    parser.add_argument("--request-json")
    parser.add_argument("--request-file")
    parser.add_argument("--worker")
    parser.add_argument("--slots", type=int, default=1)
    parser.add_argument("--transfer-bytes", type=int, default=0)
    parser.add_argument("--exclusion-path")
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args(list(argv))
    request: dict[str, Any] = {}
    if args.request_json is not None:
        try:
            loaded = json.loads(args.request_json)
        except ValueError:
            return None, "request_invalid"
        if not isinstance(loaded, dict):
            return None, "request_invalid"
        request.update(loaded)
    if args.request_file is not None:
        try:
            with open(args.request_file, "rb") as handle:
                raw = handle.read(MAX_REQUEST_BYTES + 1)
        except OSError:
            return None, "request_file_unreadable"
        if len(raw) > MAX_REQUEST_BYTES:
            return None, "request_too_large"
        try:
            loaded = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return None, "request_invalid"
        if not isinstance(loaded, dict):
            return None, "request_invalid"
        request.update(loaded)
    if args.worker is not None:
        request["worker"] = args.worker
    if args.slots != 1 or "required_slots" not in request:
        request["required_slots"] = args.slots
    if args.transfer_bytes or "transfer_bytes" not in request:
        request["transfer_bytes"] = args.transfer_bytes
    if args.exclusion_path is not None:
        request["exclusion_path"] = args.exclusion_path
    command = list(args.command)
    if command and command[0] == "--":
        command = command[1:]
    if command:
        request["command"] = command
    return request, None


def main(argv: Sequence[str] | None = None) -> int:
    request, error = _load_request(sys.argv[1:] if argv is None else argv)
    if error is not None or request is None:
        print(json.dumps(_result("REFUSED", None, None, None, 0, error or "request_invalid",
                                 reclaim_attempted=False, reclaim_reason=error or "request_invalid")))
        return 2
    worker = request.get("worker")
    if isinstance(request.get("targets"), Mapping):
        result = admit_configured_workers(
            request["targets"],
            required_slots=request.get("required_slots", 1),
            command=request.get("command", ["cargo", "test", "-j", "2"]),
            transfer_bytes=request.get("transfer_bytes", 0),
            exclusion_path=request.get("exclusion_path"),
        )
    else:
        result = admit_named_worker(
            worker,
            required_slots=request.get("required_slots", 1),
            command=request.get("command", ["cargo", "test", "-j", "2"]),
            transfer_bytes=request.get("transfer_bytes", 0),
            exclusion_path=request.get("exclusion_path"),
        )
    print(json.dumps(result, sort_keys=True, indent=2))
    return 0 if result.get("outcome") == "ADMIT" else 77


if __name__ == "__main__":
    sys.exit(main())

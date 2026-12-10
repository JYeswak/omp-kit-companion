#!/usr/bin/env python3
"""andon.py: stop-the-line for the conveyor lanes (ANDONPORT1, J-2026-12-07-02).

  andon.py stop LANE|auto --bead B --state S    stop that lane (or ALL on repeat)
  andon.py release LANE|ALL --cause C --containment X --countermeasure BEAD [--ne NE]
      restart the lane only with a named cause, containment and countermeasure bead
  andon.py status [--json]                     stopped lanes and today's counts
  andon.py --selftest                          exercise stop/status/release in a temp dir

State lives under ``--andon-dir DIR`` (also ``--dir`` / ``--state-dir`` / env
ANDON_DIR), default ``<repo>/.triage/andon`` (the lane runner's andon/ dir).
Files: <state-dir>/<LANE> (present = lane stopped), <state-dir>/log.jsonl.

Process spawning is through kitlib_run (bounded, group-killed), never raw
subprocess, so a wedged tracker cannot hang the scoreboard. No absolute
home paths; HOME-relative state is via expanduser only.
"""
from __future__ import annotations

import glob
import json
import os
import sys
import tempfile
import time

# Prefer the release-adjacent kitlib_run beside this file (scripts/kitlib_run.py).
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import kitlib_run  # noqa: E402

ATTEMPTS = os.path.expanduser("~/.local/state/omp-kit/evidence/attempts/attempts.jsonl")

STATE_FLAGS = {"--andon-dir", "--dir", "--state-dir", "--state_dir"}


def _default_state_dir() -> str:
    # <repo>/.triage/andon  —  <repo> is the parent of scripts/.
    repo = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(repo, ".triage", "andon")


def _resolve_state_dir(argv: list[str]) -> str:
    for i, a in enumerate(argv):
        if a in STATE_FLAGS and i + 1 < len(argv):
            v = argv[i + 1]
            if v is not None:
                return v
        if a.startswith("--andon-dir="):
            v = a.split("=", 1)[1]
            if v:
                return v
        if a.startswith("--dir="):
            v = a.split("=", 1)[1]
            if v:
                return v
        if a.startswith("--state-dir="):
            v = a.split("=", 1)[1]
            if v:
                return v
        if a.startswith("--state_dir="):
            v = a.split("=", 1)[1]
            if v:
                return v
    env = os.environ.get("ANDON_DIR")
    if env:
        return env
    return _default_state_dir()
def _state_dirs(argv: list[str]) -> tuple[str, str]:
    d = _resolve_state_dir(argv)
    return d, os.path.join(d, "log.jsonl")



def _ident(r: dict) -> str:
    shas = r.get("shas") if isinstance(r.get("shas"), dict) else {}
    return "%s|%s|%s|%s" % (r.get("bead"), r.get("attempt"), r.get("state"), shas.get("candidate") or "")


def _dedup(rs: list[dict]) -> list[dict]:
    best: dict[str, dict] = {}
    for r in rs:
        k = _ident(r)
        if k not in best or str(r.get("ended") or "") < str(best[k].get("ended") or ""):
            best[k] = r
    return list(best.values())


def read_stop(path: str) -> dict:
    raw = open(path).read()
    try:
        rec = json.loads(raw)
        if isinstance(rec, dict) and "at" in rec:
            return rec
    except ValueError:
        pass
    at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(os.path.getmtime(path)))
    return {
        "at": at,
        "event": "stop",
        "lane": os.path.basename(path),
        "bead": None,
        "class": "manual",
        "repeat": False,
        "why": "manual: " + raw.strip()[:300],
    }


def now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _arg(name: str, default: str | None = None) -> str | None:
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def _log(path: str, row: dict) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a") as fh:
        fh.write(json.dumps(row, sort_keys=True) + "\n")


def lane_of(bead: str, state_dir: str) -> str:
    # Original triage location beside this file no longer holds pipe ledger;
    # fall back to ALL when unknown — the lane runner treats ALL as global stop.
    short = bead.split("-")[-1]
    # Search a few conventional triage locations without hardcoding /Users/josh.
    candidates = [
        state_dir,
        os.path.join(os.path.dirname(os.path.realpath(__file__)), "..", ".triage"),
        os.path.expanduser("~/.local/state/omp-kit/triage"),
    ]
    for base in candidates:
        hits = sorted(glob.glob(os.path.join(base, f"pipe-{short}-*.json")), key=os.path.getmtime)
        if hits:
            return os.path.basename(hits[-1])[len(f"pipe-{short}-") : -len(".json")]
    return "ALL"


def failed_classes(bead: str) -> list[str]:
    rows: list[dict] = []
    if os.path.exists(ATTEMPTS):
        for line in open(ATTEMPTS):
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if r.get("kind") != "chief" and r.get("bead") == bead and r.get("ended"):
                rows.append(r)
    rows = _dedup(rows)
    rows.sort(key=lambda r: str(r.get("ended") or ""))
    out: list[str] = []
    for r in rows:
        st = str(r.get("state") or "")
        if st.startswith("CLOSED"):
            continue
        c = r.get("class")
        if isinstance(c, str) and c:
            out.append(c)
        elif c is not None:
            out.append(str(c))
    return out

def cmd_stop(state_dir: str, log_path: str) -> None:
    if len(sys.argv) < 3:
        sys.exit("usage: andon.py stop LANE|auto --bead B --state S")
    lane = sys.argv[2]
    bead = _arg("--bead", "")
    state = _arg("--state", "")
    if lane == "auto":
        lane = lane_of(bead or "", state_dir)
    cls = failed_classes(bead or "")
    repeat = len(cls) >= 2 and cls[-1] == cls[-2]
    target = "ALL" if repeat else lane
    why = f"{bead} ended {state}" + (f"; REPEAT of class {cls[-1]} (lesson not applied)" if repeat else "")
    rec = {
        "at": now(),
        "event": "stop",
        "lane": target,
        "bead": bead,
        "state": state,
        "class": cls[-1] if cls else None,
        "repeat": repeat,
        "why": why,
    }
    os.makedirs(state_dir, exist_ok=True)
    path = os.path.join(state_dir, target)
    if not os.path.exists(path):
        with open(path, "w") as fh:
            json.dump(rec, fh)
    _log(log_path, rec)
    print(f"ANDON STOP {target}: {why}")


def cmd_release(state_dir: str, log_path: str) -> None:
    if len(sys.argv) < 3:
        sys.exit("usage: andon.py release LANE --cause C --containment X --countermeasure BEAD")
    lane = sys.argv[2]
    cause = _arg("--cause")
    contain = _arg("--containment")
    cm = _arg("--countermeasure")
    ne = _arg("--ne", "")
    if not (cause and contain and cm):
        sys.exit("refused: release needs --cause, --containment and --countermeasure <bead>")
    # Validate countermeasure is bead-shaped (portable, no tracker install required).
    if not cm.startswith("ompkit-"):
        sys.exit(f"refused: countermeasure {cm} is not a bead")
    path = os.path.join(state_dir, lane)
    if not os.path.exists(path):
        sys.exit(f"refused: lane {lane} is not stopped")
    stopped = read_stop(path)
    t0 = time.mktime(time.strptime(stopped["at"], "%Y-%m-%dT%H:%M:%SZ"))
    t1 = time.mktime(time.strptime(now(), "%Y-%m-%dT%H:%M:%SZ"))
    rec = {
        "at": now(),
        "event": "release",
        "lane": lane,
        "bead": stopped.get("bead"),
        "class": stopped.get("class"),
        "cause": cause,
        "containment": contain,
        "countermeasure": cm,
        "ne": ne,
        "stopped_s": int(t1 - t0),
        "released_by": os.environ.get("AGENT_NAME", "unknown"),
    }
    _log(log_path, rec)
    os.unlink(path)
    print(f"ANDON RELEASE {lane} after {rec['stopped_s']}s; countermeasure {cm}")


def cmd_status(state_dir: str, log_path: str) -> None:
    day = time.strftime("%Y-%m-%d", time.gmtime())
    rows: list[dict] = []
    if os.path.exists(log_path):
        for line in open(log_path):
            try:
                rows.append(json.loads(line))
            except ValueError:
                continue
    stops = [r for r in rows if r.get("event") == "stop" and str(r.get("at", "")).startswith(day)]
    rels = [r for r in rows if r.get("event") == "release" and str(r.get("at", "")).startswith(day)]
    active: list[dict] = []
    if os.path.isdir(state_dir):
        for p in sorted(glob.glob(os.path.join(state_dir, "*"))):
            if os.path.basename(p) == "log.jsonl":
                continue
            if os.path.isdir(p):
                continue
            rec = read_stop(p)
            active.append({"lane": os.path.basename(p), "since": rec["at"], "why": rec["why"]})
    planned = [r for r in rels if str(r.get("cause", "")).startswith("planned")]
    defect = [r for r in rels if r not in planned]
    out = {
        "day": day,
        "stopped": active,
        "stops_today": len(stops),
        "releases_today": len(rels),
        "planned_releases_today": len(planned),
        "planned_stopped_s": sum(int(r.get("stopped_s", 0)) for r in planned),
        "mean_time_to_restore_s": int(sum(int(r.get("stopped_s", 0)) for r in defect) / len(defect)) if defect else None,
        "repeat_stops_today": sum(1 for r in stops if r.get("repeat")),
    }
    if "--json" in sys.argv:
        print(json.dumps(out))
    else:
        print(
            f"andon {day}: {len(active)} stopped; stops today {out['stops_today']} (repeats {out['repeat_stops_today']}); "
            f"releases {out['releases_today']} ({out['planned_releases_today']} planned, {out['planned_stopped_s']}s); "
            f"mean time to restore {'-' if out['mean_time_to_restore_s'] is None else str(out['mean_time_to_restore_s']) + 's'}"
        )
        for a in active:
            print(f"  STOPPED {a['lane']} since {a['since']}: {a['why']}")


def selftest() -> int:
    print("andon --selftest")
    tmp = tempfile.mkdtemp(prefix="andon-selftest-")  # tempsafe: selftest isolated dir, bounded via shutil.rmtree
    env = dict(os.environ)
    env["ANDON_DIR"] = tmp
    env["ANDON_SELFTEST"] = "1"
    py = sys.executable
    script = os.path.abspath(__file__)

    def run_args(args: list[str]) -> kitlib_run.RunResult:
        return kitlib_run.run([py, "-B", script] + args, deadline_s=10, env=env)

    # 1. stop a lane
    r = run_args(["stop", "COLD", "--bead", "ompkit-abcde", "--state", "BLOCKED:test"])
    if r.rc != 0:
        print(f"selftest fail: stop rc={r.rc} {r.stderr.decode()[:500]}")
        return 1
    # 2. status --json reports stopped with cause
    r = run_args(["status", "--json"])
    if r.rc != 0:
        print(f"selftest fail: status rc={r.rc}")
        return 1
    try:
        j = json.loads(r.stdout.decode("utf-8", "replace"))
    except ValueError as e:
        print(f"selftest fail: status not json {e}")
        return 1
    stopped = j.get("stopped") or []
    if not any(s.get("lane") == "COLD" for s in stopped):
        print(f"selftest fail: COLD not in stopped {j}")
        return 1
    # Check why contains bead and cause locus
    why = next((s.get("why", "") for s in stopped if s.get("lane") == "COLD"), "")
    if "ompkit-abcde" not in why:
        print(f"selftest fail: why missing bead {why!r}")
        return 1
    # 3. release without --countermeasure must be refused
    r = run_args(["release", "COLD", "--cause", "test cause", "--containment", "test containment"])
    if r.rc == 0:
        print("selftest fail: release without --countermeasure should be refused")
        return 1
    combined = (r.stdout + r.stderr).decode("utf-8", "replace")
    if "countermeasure" not in combined.lower():
        print(f"selftest fail: refusal missing countermeasure hint {combined[:500]}")
        return 1
    # still stopped after failed release
    r = run_args(["status", "--json"])
    j = json.loads(r.stdout.decode("utf-8", "replace"))
    if not any(s.get("lane") == "COLD" for s in (j.get("stopped") or [])):
        print("selftest fail: lane should still be stopped after refused release")
        return 1
    # 4. proper release
    r = run_args(["release", "COLD", "--cause", "test cause", "--containment", "test containment", "--countermeasure", "ompkit-abcde"])
    if r.rc != 0:
        print(f"selftest fail: proper release rc={r.rc} {(r.stdout+r.stderr).decode()[:500]}")
        return 1
    r = run_args(["status", "--json"])
    j = json.loads(r.stdout.decode("utf-8", "replace"))
    if any(s.get("lane") == "COLD" for s in (j.get("stopped") or [])):
        print("selftest fail: COLD should be released")
        return 1
    # cleanup
    import shutil

    shutil.rmtree(tmp, ignore_errors=True)
    print("andon --selftest: ok")
    return 0


def main() -> None:
    if "--selftest" in sys.argv:
        sys.exit(selftest())
    # Strip state-dir flags from argv for subcommand dispatch but keep them for resolver.
    raw = sys.argv[1:]
    # Resolve state dir before dispatch (flags may be anywhere).
    state_dir, log_path = _state_dirs(sys.argv)
    # Dispatch
    cmd = raw[0] if raw else "status"
    # Remove state-dir flags from raw view for commands that scan sys.argv for --cause etc.
    # They remain in sys.argv for _arg etc.; no need to strip.
    # But ensure cmd is not a flag itself.
    if cmd.startswith("-"):
        # e.g. `andon.py --json` -> status --json, or `andon.py --selftest` handled above
        if "--json" in raw or not raw:
            cmd_status(state_dir, log_path)
            return
        sys.exit(f"unknown command {cmd}")
    dispatch = {"stop": lambda: cmd_stop(state_dir, log_path), "release": lambda: cmd_release(state_dir, log_path), "status": lambda: cmd_status(state_dir, log_path)}
    fn = dispatch.get(cmd, None)
    if fn is None:
        # Default to status for unknown single flag combos; else error.
        if cmd == "status":
            cmd_status(state_dir, log_path)
        else:
            sys.exit(f"unknown command {cmd}: expected stop|release|status")
    else:
        fn()


if __name__ == "__main__":
    main()

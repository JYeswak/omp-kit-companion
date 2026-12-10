#!/usr/bin/env python3
"""conveyor-metric.py [RD] [--day YYYY-MM-DD] [--json] [--triage-dir DIR]: the J-2026-12-06-17 scoreboard.

Counts conveyor ledgers by end state for one UTC day (ledger updatedAt), BLOCKED by class, the chief's hand
interventions that day (~/.local/state/omp-kit/chief/hand-interventions.jsonl), and the pass-bar streak: the
newest run of consecutive CLOSED ledgers (by updatedAt, all days) whose beads no hand-intervention row names.

LANESTALE1: when --triage-dir DIR is given, also checks liveness:
  LANE_STALE — any andon stop file under DIR/andon older than 30 min
  LINE_IDLE  — queued beads exist, nothing in flight, and no ledger updated in 30 min
Either finding is printed after the scoreboard and makes the metric exit 3 so the chief tick pages.
"""
import calendar, glob, json, os, re, subprocess, sys, time
from collections import Counter

# --- argument parsing (LANESTALE1: add --triage-dir without breaking RD positional) ---
_triage_dir = None
_rd_override = None
_day_arg = None
_args = sys.argv[1:]
_i = 0
while _i < len(_args):
    a = _args[_i]
    if a == "--day" and _i + 1 < len(_args):
        _day_arg = _args[_i + 1]
        _i += 2
        continue
    if a == "--triage-dir" and _i + 1 < len(_args):
        _triage_dir = _args[_i + 1]
        _i += 2
        continue
    if a == "--json":
        _i += 1
        continue
    if not a.startswith("--") and "/" in a and _rd_override is None:
        _rd_override = a
    _i += 1
RD = _rd_override if _rd_override is not None else os.path.expanduser("~/.local/state/omp-kit/pipeline/chief-171")
day = _day_arg if _day_arg is not None else time.strftime("%Y-%m-%d", time.gmtime())
HAND = os.path.expanduser("~/.local/state/omp-kit/chief/hand-interventions.jsonl")

ledgers = []
for p in glob.glob(os.path.join(RD, "*.json")):
    n = os.path.basename(p)
    if re.search(r"\.(builder|reviewer|verifier|spec[^.]*)\.", n) or ".attempt" in n:
        continue
    try:
        x = json.load(open(p))
    except (OSError, ValueError):
        continue
    if isinstance(x, dict) and "state" in x and "bead" in x:
        ledgers.append(x)

hand = []
if os.path.exists(HAND):
    for line in open(HAND):
        try:
            hand.append(json.loads(line))
        except ValueError:
            pass
touched = set()
for h in hand:
    touched.update(re.findall(r"(?:ompkit-)?([0-9a-z]{5}(?:\.\d+)*)", h.get("what", "")))

today = [x for x in ledgers if (x.get("updatedAt") or "").startswith(day)]
ends = Counter(x["state"].split(":")[0] for x in today)
blocked = Counter(x["state"] for x in today if x["state"].startswith("BLOCKED"))
streak = 0
for x in sorted(ledgers, key=lambda r: r.get("updatedAt") or "", reverse=True):
    if not x["state"].startswith(("CLOSED", "BLOCKED", "PARKED")):
        continue
    if x["state"] != "CLOSED" or x["bead"].removeprefix("ompkit-") in touched:
        break
    streak += 1
# J-2026-12-07-01: a retry that fails in the same class as the bead's previous failed attempt is a repeat, i.e. a lesson
# that was logged but not applied. Counted per day from the attempts log written by attempt-log.py.
def _ident(r):
    shas = r.get("shas") if isinstance(r.get("shas"), dict) else {}
    return "%s|%s|%s|%s" % (r.get("bead"), r.get("attempt"), r.get("state"), shas.get("candidate") or "")


def _dedup(rs):
    # 2026-12-07: archived <bead>.attemptN.json copies carry a rewritten updatedAt; keep each attempt end once, at its earliest time.
    best = {}
    for r in rs:
        k = _ident(r)
        if k not in best or str(r.get("ended") or "") < str(best[k].get("ended") or ""):
            best[k] = r
    return list(best.values())

ATT = os.path.expanduser("~/.local/state/omp-kit/evidence/attempts/attempts.jsonl")
by_bead = {}
if os.path.exists(ATT):
    for line in open(ATT):
        try:
            r = json.loads(line)
        except ValueError:
            continue
        if r.get("kind") != "chief" and r.get("ended"):
            by_bead.setdefault(r["bead"], []).append(r)
retries, repeats = 0, []
for bead in list(by_bead):
    by_bead[bead] = _dedup(by_bead[bead])
for bead, rs in by_bead.items():
    rs.sort(key=lambda r: r["ended"])
    for prev, cur in zip(rs, rs[1:]):
        if not cur["ended"].startswith(day) or str(prev.get("state", "")).startswith("CLOSED"):
            continue
        retries += 1
        if cur.get("class") == prev.get("class") and not str(cur.get("state", "")).startswith("CLOSED"):
            repeats.append(f"{bead} {cur.get('class')}")
# First-pass yield: of the beads whose first logged attempt ended this day, the share that CLOSED on that attempt with no
# rework round. Attempt yield: CLOSED ends / all terminal (non-DEFERRED) ends this day. Andon: lane stops and time to restore.
firsts = [rs[0] for rs in by_bead.values() if rs[0]["ended"].startswith(day)]
fpy_ok = sum(1 for r in firsts if str(r.get("state", "")) == "CLOSED" and not r.get("reworks"))
terminal = [r for rs in by_bead.values() for r in rs if r["ended"].startswith(day) and not str(r.get("state", "")).startswith("DEFERRED")]
closed_n = sum(1 for r in terminal if str(r.get("state", "")) == "CLOSED")
# Ramp gate (factory-floor playbook): newest consecutive attempt ends (all days, DEFERRED skipped) that are clean: CLOSED on
# the bead's first logged attempt, no rework round, bead not named in a hand-intervention row. Any other end breaks it.
first_of = {id(rs[0]) for rs in by_bead.values()}
clean = 0
for r in sorted((r for rs in by_bead.values() for r in rs if not str(r.get("state", "")).startswith("DEFERRED")),
                key=lambda r: r["ended"], reverse=True):
    if str(r.get("state", "")) != "CLOSED" or id(r) not in first_of or r.get("reworks")             or str(r.get("bead", "")).removeprefix("ompkit-") in touched:
        break
    clean += 1
cap_now = (open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "lane-cap")).read().strip()
           if os.path.exists(os.path.join(os.path.dirname(os.path.abspath(__file__)), "lane-cap")) else "unset")
# MEASUREADOPT1: spawn through the kit's one bounded-run primitive (KITLIB-RUN), not a raw subprocess: the child gets
# its own group, /dev/null stdin, a hard deadline and an output cap, so a wedged andon cannot hang the scoreboard.
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
try:
    import kitlib_run
except ImportError:
    kitlib_run = None
andon = None
andon_py = os.path.join(os.path.dirname(os.path.abspath(__file__)), "andon.py")
if kitlib_run is not None and os.path.exists(andon_py):
    try:
        _r = kitlib_run.run([sys.executable, andon_py, "status", "--json"], deadline_s=30)
        if _r.rc == 0:
            andon = json.loads(_r.stdout.decode("utf-8", "replace"))
    except (ValueError, OSError):
        andon = None
out = {"day": day, "ends": dict(ends), "blocked": dict(blocked.most_common()),
       "hand_interventions": sum(1 for h in hand if (h.get("at") or "").startswith(day)),
       "pass_bar_streak": streak, "pass_bar": 20, "retries": retries, "repeats": repeats,
       "first_pass_yield": [fpy_ok, len(firsts)], "attempt_yield": [closed_n, len(terminal)], "andon": andon,
       "clean_close_streak": clean, "lane_cap": cap_now}

# --- LANESTALE1 liveness checks ---
def _parse_at(s):
    if not isinstance(s, str) or not s:
        return None
    s = s.strip()
    # Trim fractional seconds if present
    if "." in s and s.endswith("Z"):
        s = s.split(".")[0] + "Z"
    for fmt in ("%Y-%m-%dT%H:%M:%SZ", "%Y-%m-%dT%H:%M:%S"):
        try:
            return calendar.timegm(time.strptime(s, fmt))
        except ValueError:
            continue
    try:
        # fallback: fromisoformat without Z
        import datetime
        ds = s.replace("Z", "+00:00")
        return datetime.datetime.fromisoformat(ds).timestamp()
    except Exception:
        return None

def _read_stop_at(path):
    try:
        raw = open(path).read()
    except OSError:
        return None
    try:
        rec = json.loads(raw)
        if isinstance(rec, dict) and "at" in rec:
            t = _parse_at(rec["at"])
            if t is not None:
                return t, rec
    except ValueError:
        pass
    # fallback to file mtime
    try:
        return os.path.getmtime(path), {"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(os.path.getmtime(path)))}
    except OSError:
        return None

_findings = []
if _triage_dir is not None:
    _now = time.time()
    _stale_s = 30 * 60
    # LANE_STALE: any andon stop older than 30 min
    _andon_dir = os.path.join(_triage_dir, "andon")
    if os.path.isdir(_andon_dir):
        for _name in os.listdir(_andon_dir):
            if _name == "log.jsonl":
                continue
            _p = os.path.join(_andon_dir, _name)
            if not os.path.isfile(_p):
                continue
            _res = _read_stop_at(_p)
            if _res is None:
                continue
            _at, _rec = _res
            _age = _now - _at
            if _age > _stale_s:
                _findings.append(f"LANE_STALE {_name} {_age:.0f}s since {_rec.get('at','')}")

    # LINE_IDLE: queued beads exist, nothing in flight, no ledger changed for 30 min
    _queued = 0
    for _qf in glob.glob(os.path.join(_triage_dir, "queue-*.txt")):
        try:
            _txt = open(_qf).read()
            _queued += sum(1 for _ln in _txt.splitlines() if _ln.strip())
        except OSError:
            pass
    if _queued > 0:
        _in_flight = sum(1 for _x in ledgers if _x.get("state","").split(":")[0] not in ("CLOSED", "BLOCKED", "DEFERRED", "PARKED"))
        if _in_flight == 0:
            _newest = None
            for _x in ledgers:
                _at = _parse_at(_x.get("updatedAt") or "")
                if _at is not None and (_newest is None or _at > _newest):
                    _newest = _at
            _age_ledger = (_now - _newest) if _newest is not None else float("inf")
            if _age_ledger > _stale_s:
                if _newest is None:
                    _findings.append(f"LINE_IDLE queued={_queued} in_flight=0 no ledgers for {_age_ledger:.0f}s")
                else:
                    # format newest as ISO for readability
                    _newest_s = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(_newest))
                    _findings.append(f"LINE_IDLE queued={_queued} in_flight=0 no ledger change since {_newest_s} ({_age_ledger:.0f}s ago)")

if _findings:
    out["findings"] = _findings

if "--json" in sys.argv:
    print(json.dumps(out))
    if _findings:
        sys.exit(3)
else:
    print(f"{day}: CLOSED {ends.get('CLOSED', 0)}, BLOCKED {ends.get('BLOCKED', 0)}, DEFERRED {ends.get('DEFERRED', 0)}, "
          f"in flight {sum(v for k, v in ends.items() if k not in ('CLOSED', 'BLOCKED', 'DEFERRED', 'PARKED'))}; "
          f"hand interventions {out['hand_interventions']}; pass-bar streak {streak}/20; "
          f"retries after a failure {retries}, same failure again {len(repeats)}")
    print(f"  first-pass yield {fpy_ok}/{len(firsts)}; attempt yield {closed_n}/{len(terminal)}; "
          f"clean-close streak {clean} (lane-cap {cap_now}: 3 at 5 clean, 5 at the 20 pass bar)"
          + (f"; andon stops {andon['stops_today']} (repeats {andon['repeat_stops_today']}), stopped now {len(andon['stopped'])}, "
             f"mean time to restore {str(andon['mean_time_to_restore_s']) + 's' if andon['mean_time_to_restore_s'] is not None else '-'}" if andon else "; andon status unavailable"))
    for r in repeats:
        print(f"  REPEAT {r}")
    for k, v in blocked.most_common():
        print(f"  {v:3d} {k}")
    for _f in _findings:
        print(f"  {_f}")
    if _findings:
        sys.exit(3)

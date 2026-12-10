#!/usr/bin/env python3
"""conveyor-metric.py [RD] [--day YYYY-MM-DD] [--json]: the J-2026-12-06-17 scoreboard.

Counts conveyor ledgers by end state for one UTC day (ledger updatedAt), BLOCKED by class, the chief's hand
interventions that day (~/.local/state/omp-kit/chief/hand-interventions.jsonl), and the pass-bar streak: the
newest run of consecutive CLOSED ledgers (by updatedAt, all days) whose beads no hand-intervention row names.
"""
import glob, json, os, re, subprocess, sys, time
from collections import Counter

RD = next((a for a in sys.argv[1:] if not a.startswith("--") and "/" in a), os.path.expanduser("~/.local/state/omp-kit/pipeline/chief-171"))
day = sys.argv[sys.argv.index("--day") + 1] if "--day" in sys.argv else time.strftime("%Y-%m-%d", time.gmtime())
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
    if str(r.get("state", "")) != "CLOSED" or id(r) not in first_of or r.get("reworks") \
            or str(r.get("bead", "")).removeprefix("ompkit-") in touched:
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
if "--json" in sys.argv:
    print(json.dumps(out))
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

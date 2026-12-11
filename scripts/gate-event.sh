#!/bin/sh
# gate-event.sh ACT TARGET GATE KIND [ATTEMPT [DETAIL]]: append one row to the gate-events ledger
# (GATEEVENTS1, ompkit-fp72.135.3.12; plan section 23.4). Same row shape as extensions/gate-events.ts:
# {ts, seat, act, target, gate, kind, repo, member, started_at, duration_s, detail}. Best effort: never fails the caller, never prints.
# Seat: BR_ACTOR, BR_AGENT_NAME or AGENT_NAME, else null. Writes go through kitlib_jsonl.py beside
# this script (the installed hooks dir ships it) so the lock and torn-tail contract match the TypeScript half.
# Runners supply OMP_KIT_GATE_EVENT_STARTED_EPOCH/STARTED_MONO/FINISHED_MONO; direct recorder calls have zero duration.
set -u
[ "$#" -ge 4 ] || exit 0
act=$1 target=$2 gate=$3 kind=$4 attempt=${5:-} detail=${6:-}
seat=${BR_ACTOR:-${BR_AGENT_NAME:-${AGENT_NAME:-}}}
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
[ -f "$here/kitlib_jsonl.py" ] || exit 0
command -v python3 >/dev/null 2>&1 || exit 0
# Hook arguments follow the six ledger fields; hand them straight to Python, never shell-evaluate.
if [ "$#" -ge 6 ]; then shift 6; else set --; fi
GATE_EVENT_SEAT=$seat GATE_EVENT_ACT=$act GATE_EVENT_TARGET=$target \
GATE_EVENT_GATE=$gate GATE_EVENT_KIND=$kind GATE_EVENT_ATTEMPT=$attempt GATE_EVENT_DETAIL=$detail \
python3 -B "$here/gate_event_replay.py" --record "$@" >/dev/null 2>&1 || exit 0
exit 0

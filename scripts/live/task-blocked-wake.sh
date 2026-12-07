#!/bin/sh
# task-blocked-wake.sh -- live probe (TASKWAKEPROBE1, ompkit-ry3cx): does a task.blocked on a task this
# seat owns wake the seat exactly once?
#
# Usage: sh scripts/live/task-blocked-wake.sh
#
# Run it from the seat whose wake is being proven (AGENT_NAME names it), with that seat's session open:
# the session's kit-inbox-wake extension is what writes the wake row. The probe
#   1. creates a task in TASK_WAKE_CHANNEL owned by the seat (`vb tasks create ... --as $AGENT_NAME`);
#   2. claims it as a second profile (`--as $TASK_WAKE_BLOCKER`; if that claim is refused it assigns the
#      task to that profile and claims again) and blocks it, so the block is another actor's act;
#   3. watches the wake log for TASK_WAKE_TIMEOUT_S seconds for rows appended after it started whose
#      message_id is the planted task id, whose recipient is the seat, whose subject names task.blocked
#      and whose status starts with WOKEN;
#   4. cancels the task as its owner;
#   5. prints the matching rows and exits 0 only when there is exactly one.
# It watches for the whole window, not until the first row: a duplicate wake (a redelivery) lands after
# the first one, so stopping early would pass a double wake. Two rows end the watch at once.
# A global count of task.blocked WOKEN lines proves nothing (the old ompkit-sh6aj [d] box): other tasks'
# wakes and mention subjects that quote those words count too, so only rows keyed by the planted id count.
#
# Environment:
#   AGENT_NAME           the running seat: the task's owner and the wake's recipient (required)
#   TASK_WAKE_CHANNEL    the seat's channel, where the task is created (default omp-kit)
#   TASK_WAKE_BLOCKER    the second profile, which claims and blocks (default wake-probe)
#   TASK_WAKE_TIMEOUT_S  seconds to watch the log (default 120; kit-inbox-wake holds a lone wake at most 60 s)
#   TASK_WAKE_VB         the vb binary (default vb)
#   TASK_WAKE_LOG        the wake log (default ~/.local/state/omp-kit/mail-wake.jsonl)
#
# Exit: 0 exactly one wake row; 1 none, or more than one; 2 usage or a missing tool; 3 the task could not
# be created, claimed or blocked; 4 the planted task could not be cancelled (vb's error is on stderr and
# the task is still on the Board), whatever the count was.
set -u

SEAT=${AGENT_NAME:-}
CHANNEL=${TASK_WAKE_CHANNEL:-omp-kit}
BLOCKER=${TASK_WAKE_BLOCKER:-wake-probe}
TIMEOUT_S=${TASK_WAKE_TIMEOUT_S:-120}
VB=${TASK_WAKE_VB:-vb}
LOG=${TASK_WAKE_LOG:-${HOME:-}/.local/state/omp-kit/mail-wake.jsonl}

say() { printf 'task-blocked-wake: %s\n' "$*" >&2; }

if [ -z "$SEAT" ]; then say "AGENT_NAME is not set; run this from the seat whose wake is being proven"; exit 2; fi
case $TIMEOUT_S in
	'' | *[!0123456789]* | 0) say "TASK_WAKE_TIMEOUT_S must be a positive whole number of seconds, got '$TIMEOUT_S'"; exit 2 ;;
esac
if [ "$(printf '%s' "$SEAT" | tr '[:upper:]' '[:lower:]')" = "$(printf '%s' "$BLOCKER" | tr '[:upper:]' '[:lower:]')" ]; then
	say "TASK_WAKE_BLOCKER is the seat itself ($SEAT); a seat's own block never wakes it, so name another profile"
	exit 2
fi
for tool in "$VB" python3; do
	command -v "$tool" >/dev/null 2>&1 || { say "$tool is not on PATH"; exit 2; }
done

# wake_rows TASK: the log rows, appended since the probe started, that record this seat's wake on TASK's block.
wake_rows() {
	python3 -c '
import json, re, sys
path, start, task, seat = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4]
blocked = re.compile(r"task\.blocked(?:[ :]|$)")  # a wake row has no event field: its subject starts with the event type
try:
    with open(path, "rb") as log:
        log.seek(start)
        lines = log.read().splitlines()
except FileNotFoundError:
    lines = []
for line in lines:
    try:
        row = json.loads(line)
    except ValueError:
        continue  # a row still being written; the next read sees it whole
    if not isinstance(row, dict):
        continue
    status, subject = row.get("status"), row.get("subject")
    if (row.get("message_id") == task and row.get("recipient") == seat
            and isinstance(status, str) and status.startswith("WOKEN")
            and isinstance(subject, str) and blocked.match(subject)):
        print(line.decode("utf-8", "replace"))
' "$LOG" "$log_start" "$1" "$SEAT"
}

# cancel_task: cancel the planted task once, as its owner. A cancel vb refuses leaves a blocked probe task
# on the Board: vb's own error goes to stderr and the caller exits 4.
task=
cancel_task() {
	[ -n "$task" ] || return 0
	planted=$task
	task=
	"$VB" tasks cancel "$planted" 'task.blocked wake probe finished' --as "$SEAT" >/dev/null && return 0
	say "REFUSED CANCEL_FAILED: task #$planted is still on the Board; cancel it: vb tasks cancel $planted 'wake probe' --as $SEAT"
	return 4
}
# An early exit (a failed plant, HUP, INT, TERM) still cancels the task; a failed cancel is the exit status.
trap 'cancel_task || exit 4' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

log_start=0
if [ -f "$LOG" ]; then log_start=$(($(wc -c <"$LOG"))); fi

# vb prints a new task's id alone on stdout.
task=$("$VB" tasks create "$CHANNEL" "Synthetic task.blocked wake probe for $SEAT; no action requested. It is cancelled within $TIMEOUT_S s." \
	--label kind=probe --no-sync --as "$SEAT") || { task=; say "REFUSED PLANT_FAILED: vb tasks create in $CHANNEL as $SEAT failed"; exit 3; }
case $task in
	'' | *[!0123456789]*)
		say "REFUSED PLANT_FAILED: vb tasks create printed no task id: '$task'"
		task=
		exit 3
		;;
esac
planted_id=$task

if ! refusal=$("$VB" tasks claim "$task" --as "$BLOCKER" 2>&1 >/dev/null); then
	if ! "$VB" tasks assign "$task" "$BLOCKER" --as "$SEAT" >/dev/null || ! "$VB" tasks claim "$task" --as "$BLOCKER" >/dev/null; then
		printf '%s\n' "$refusal" >&2
		say "REFUSED PLANT_FAILED: $BLOCKER could not claim task #$task, pooled or assigned"
		exit 3
	fi
fi
"$VB" tasks block "$task" 'synthetic wake probe; no action requested' --kind needs_input --as "$BLOCKER" >/dev/null ||
	{ say "REFUSED PLANT_FAILED: $BLOCKER could not block task #$task"; exit 3; }

waited=0
while :; do
	rows=$(wake_rows "$planted_id") || { say "cannot read $LOG"; exit 2; }
	count=$(printf '%s' "$rows" | grep -c . || :)
	[ "$count" -le 1 ] || break
	[ "$waited" -lt "$TIMEOUT_S" ] || break
	sleep 1
	waited=$((waited + 1))
done

cancel_rc=0
cancel_task || cancel_rc=$?

[ -z "$rows" ] || printf '%s\n' "$rows"
if [ "$count" -eq 1 ]; then
	say "task #$planted_id blocked by $BLOCKER woke $SEAT once"
	verdict=0
else
	say "task #$planted_id blocked by $BLOCKER: $count wake rows for $SEAT in $LOG after $waited s, want exactly 1"
	verdict=1
fi
[ "$cancel_rc" -eq 0 ] || exit "$cancel_rc"
exit "$verdict"

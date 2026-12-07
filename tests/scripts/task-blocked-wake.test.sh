#!/bin/sh
# task-blocked-wake.test.sh -- TASKWAKEPROBE1 (ompkit-ry3cx): scripts/live/task-blocked-wake.sh passes only
# when the task it planted woke its owner exactly once.
# Usage: sh tests/scripts/task-blocked-wake.test.sh
#   TASK_WAKE_PROBE=PATH judges another probe (repo-relative or absolute); the default is the live probe.
#   tests/scripts/fixtures/task-blocked-wake-globalcount.sh is that probe with the old global line count,
#   and this test must fail on it.
# The Board is a fake vb that prints the planted id as vb does (alone on stdout), keeps the one Board rule
# the probe depends on (a block by the task's creator wakes nobody) and appends the case's wake rows to the
# log when the task is blocked; rows.late lands a second after the block. Each case that must watch a whole
# window uses TASK_WAKE_TIMEOUT_S=2. Exits 1 when any case fails.
set -u

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
PROBE=${TASK_WAKE_PROBE:-scripts/live/task-blocked-wake.sh}
case $PROBE in /*) ;; *) PROBE=$ROOT/$PROBE ;; esac
[ -f "$PROBE" ] || { printf 'FAIL: no probe at %s\n' "$PROBE"; exit 1; }
# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
kitlib_tmp TMP task-blocked-wake-test || exit 1

SEAT=TestSeat
ID=4242
mkdir "$TMP/bin"
cat >"$TMP/bin/vb" <<'EOF'
#!/bin/sh
# Fake vb: `tasks create|claim|assign|block|cancel`, scripted by the files in $FAKE_DIR.
verb=${2:-}
third=${3:-}
as=
prev=
for arg in "$@"; do
	[ "$prev" != --as ] || as=$arg
	prev=$arg
done
printf '%s %s %s\n' "$verb" "$as" "$third" >>"$FAKE_DIR/calls"
[ "${1:-}" = tasks ] || { echo "fake vb: unexpected command: $*" >&2; exit 64; }
case $verb in
	create)
		[ ! -f "$FAKE_DIR/create.fail" ] || { echo "error: fake-board-refuses-create" >&2; exit 1; }
		printf '%s\n' "$as" >"$FAKE_DIR/owner"
		printf '%s\n' "$FAKE_ID"
		;;
	claim)
		if [ -f "$FAKE_DIR/claim.needs-assign" ] && ! grep -q "^assign [^ ]* $FAKE_ID\$" "$FAKE_DIR/calls"; then
			echo "error: Can't claim task #$third. fake-board-wants-an-assignee" >&2
			exit 1
		fi
		echo "#$third  yours for 15m"
		;;
	assign) echo "assigned $third to ${4:-}" ;;
	block)
		[ ! -f "$FAKE_DIR/block.fail" ] || { echo "error: fake-board-refuses-block" >&2; exit 1; }
		# The Board rule the probe rides on: the creator's own block wakes nobody.
		if [ "$as" != "$(cat "$FAKE_DIR/owner")" ]; then
			[ ! -f "$FAKE_DIR/rows.block" ] || cat "$FAKE_DIR/rows.block" >>"$TASK_WAKE_LOG"
			[ ! -f "$FAKE_DIR/rows.late" ] || (sleep 1; cat "$FAKE_DIR/rows.late" >>"$TASK_WAKE_LOG") >/dev/null 2>&1 &
		fi
		echo "blocked $third"
		;;
	cancel)
		[ ! -f "$FAKE_DIR/cancel.fail" ] || { echo "error: Can't cancel task #$third. fake-board-refuses-cancel" >&2; exit 1; }
		echo "canceled $third"
		;;
	*) echo "fake vb: unexpected tasks command: $*" >&2; exit 64 ;;
esac
EOF
chmod +x "$TMP/bin/vb"

pass=0
fail=0
ok() { # ok <got> <want> <what>
	if [ "$1" = "$2" ]; then
		pass=$((pass + 1))
	else
		fail=$((fail + 1))
		printf 'FAIL %s: %s: got %s, want %s\n' "$CASE" "$3" "$1" "$2"
		[ ! -s "$FAKE_DIR/err" ] || sed 's/^/  probe stderr: /' "$FAKE_DIR/err"
	fi
}

# row TASK RECIPIENT SUBJECT [STATUS]: one wake-log line in the shape extensions/kit-inbox-wake.ts appends.
row() {
	printf '{"ts":"2026-12-07T00:00:00.000Z","message_id":"%s","project_key":"/repo","sender":"josh/wake-probe","recipient":"%s","subject":"%s","status":"%s","detail":"kit-inbox-wake board followUp","cursor":"77","backend":"board"}\n' \
		"$1" "$2" "$3" "${4:-WOKEN_INPROCESS}"
}
wake() { row "$ID" "$SEAT" 'task.blocked [needs_input]: synthetic wake probe; no action requested'; }
unrelated() { row 9999 "$SEAT" 'task.blocked [needs_input]: another task of this seat'; }

new_case() { # new_case NAME: an empty scenario and log, watched for 2 s
	CASE=$1
	FAKE_DIR=$TMP/$CASE
	LOG=$FAKE_DIR/mail-wake.jsonl
	WINDOW=2
	mkdir "$FAKE_DIR"
	: >"$FAKE_DIR/calls"
}
# run_probe [path|noseat]: run the probe on the scenario; GOT is its exit status. `path` leaves TASK_WAKE_VB
# unset so the probe finds the stub as `vb` on PATH; `noseat` runs it with no AGENT_NAME.
run_probe() {
	GOT=0
	(
		export FAKE_DIR FAKE_ID="$ID" TASK_WAKE_LOG="$LOG" TASK_WAKE_TIMEOUT_S="$WINDOW" AGENT_NAME="$SEAT" PATH="$TMP/bin:$PATH"
		export TASK_WAKE_VB="$TMP/bin/vb"
		unset TASK_WAKE_CHANNEL TASK_WAKE_BLOCKER
		case ${1:-} in
			path) unset TASK_WAKE_VB ;;
			noseat) unset AGENT_NAME ;;
		esac
		sh "$PROBE" >"$FAKE_DIR/out" 2>"$FAKE_DIR/err"
	) || GOT=$?
}
calls() { grep -c "^$1 " "$FAKE_DIR/calls" || :; } # calls VERB: how often the probe ran `vb tasks VERB`

new_case one-wake
wake >"$FAKE_DIR/rows.block"
run_probe
ok "$GOT" 0 'exit status for one wake row keyed by the planted id'
ok "$(grep -c "\"message_id\":\"$ID\"" "$FAKE_DIR/out" || :)" 1 'wake rows printed on stdout'
ok "$(calls cancel)" 1 'cancels of the planted task'

new_case no-wake
run_probe
ok "$GOT" 1 'exit status when no row appears'
ok "$(calls cancel)" 1 'cancels of the planted task'

new_case two-wakes
{ wake; wake; } >"$FAKE_DIR/rows.block"
run_probe
ok "$GOT" 1 'exit status for two rows keyed by the planted id'
ok "$(calls cancel)" 1 'cancels of the planted task'

new_case one-wake-plus-unrelated
{ unrelated; wake; } >"$FAKE_DIR/rows.block"
run_probe
ok "$GOT" 0 "exit status for one planted-id row beside another task's task.blocked WOKEN row"

new_case unrelated-only
unrelated >"$FAKE_DIR/rows.block"
run_probe
ok "$GOT" 1 "exit status for another task's task.blocked WOKEN row and no planted-id row"

new_case same-id-other-event
row "$ID" "$SEAT" 'task.failed: the worker gave up' >"$FAKE_DIR/rows.block"
run_probe
ok "$GOT" 1 'exit status when the only planted-id row records task.failed'

new_case same-id-other-recipient
row "$ID" OtherSeat 'task.blocked [needs_input]: synthetic wake probe; no action requested' >"$FAKE_DIR/rows.block"
run_probe
ok "$GOT" 1 'exit status when the only planted-id row woke another seat'

new_case one-wake-among-same-id-rows
{
	row "$ID" "$SEAT" 'task.failed: the worker gave up'
	row "$ID" OtherSeat 'task.blocked [needs_input]: synthetic wake probe; no action requested'
	row "$ID" "$SEAT" 'task.blocked [needs_input]: synthetic wake probe; no action requested' FAILED_NO_SESSION
	row "$ID" "$SEAT" 'task.blockedness report: not the event'
	wake
} >"$FAKE_DIR/rows.block"
run_probe
ok "$GOT" 0 'exit status for one wake among same-id rows for another event, seat and status'
ok "$(grep -c . "$FAKE_DIR/out" || :)" 1 'rows printed on stdout'

new_case stale-row
wake >"$LOG"
run_probe
ok "$GOT" 1 'exit status when the only planted-id row predates the probe'

# The second row lands a second after the first: a probe that stops at the first row never sees it. The
# window is long so a loaded machine cannot outlast it; two rows end the watch as soon as they are read.
new_case late-duplicate
wake >"$FAKE_DIR/rows.block"
wake >"$FAKE_DIR/rows.late"
WINDOW=30
run_probe
ok "$GOT" 1 'exit status when a second wake row arrives after the first'

new_case cancel-refused-after-one-wake
wake >"$FAKE_DIR/rows.block"
: >"$FAKE_DIR/cancel.fail"
run_probe path
ok "$GOT" 4 'exit status when vb tasks cancel fails after one wake'
ok "$(grep -c 'fake-board-refuses-cancel' "$FAKE_DIR/err" || :)" 1 'vb cancel error lines on stderr'

new_case cancel-refused-after-no-wake
: >"$FAKE_DIR/cancel.fail"
run_probe
ok "$GOT" 4 'exit status when vb tasks cancel fails after no wake'

new_case claim-needs-assign
wake >"$FAKE_DIR/rows.block"
: >"$FAKE_DIR/claim.needs-assign"
run_probe
ok "$GOT" 0 'exit status when the second profile can claim only once assigned'

new_case block-refused
: >"$FAKE_DIR/block.fail"
run_probe
ok "$GOT" 3 'exit status when the block is refused'
ok "$(calls cancel)" 1 'cancels of the planted task'

new_case block-refused-and-cancel-refused
: >"$FAKE_DIR/block.fail"
: >"$FAKE_DIR/cancel.fail"
run_probe
ok "$GOT" 4 'exit status when the block and then the cancel are refused'

new_case create-refused
: >"$FAKE_DIR/create.fail"
run_probe
ok "$GOT" 3 'exit status when the task cannot be created'
ok "$(calls cancel)" 0 'cancels when no task was planted'

new_case no-seat
run_probe noseat
ok "$GOT" 2 'exit status without AGENT_NAME'
ok "$(grep -c . "$FAKE_DIR/calls" || :)" 0 'vb calls without AGENT_NAME'

printf 'task-blocked-wake.test: %s passed, %s failed (probe %s)\n' "$pass" "$fail" "$PROBE"
[ "$fail" -eq 0 ] || exit 1
exit 0

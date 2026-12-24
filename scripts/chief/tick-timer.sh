#!/bin/sh
# tick-timer.sh — TICKLOOPNATIVE1 (ompkit-ey4i2.9): scheduled chief tick via installed verbs.
#
# Single-flight cadence for the installed loop:
#   omp-kit tick run --state "$STATE"
#   omp-kit loop --check-prompts --prompt-dir "$PROMPT_DIR"
# A second tick exits quietly while one holds the lock.
# Reads only repo and state files. Configure with CEO_STATE_DIR (or CHIEF_STATE_DIR)
# and CHIEF_PROMPT_DIR; never points at a private skill checkout.
set -eu
STATE="${CEO_STATE_DIR:-${CHIEF_STATE_DIR:+$CHIEF_STATE_DIR/ceo}}"
STATE="${STATE:-$HOME/.local/state/omp-kit/chief/ceo}"
PROMPT_DIR="${CHIEF_PROMPT_DIR:-$HOME/.local/state/omp-kit/chief/prompts}"
LOCK="$STATE/tick-timer.lock"
OUT="$STATE/tick-timer.log"
mkdir -p "$STATE"
if ! mkdir "$LOCK" 2>/dev/null; then
	printf '%s\n' "tick-timer: another tick holds $LOCK; exiting quietly" >>"$OUT"
	exit 0
fi
trap 'rmdir "$LOCK"' EXIT INT TERM
{
	printf 'tick-timer: start %s state=%s\n' "$(date -u +%FT%TZ)" "$STATE"
	omp-kit checkouts census --write >/dev/null 2>&1 || true
	omp-kit tick run --state "$STATE"
	if [ -d "$PROMPT_DIR" ]; then
		omp-kit loop --check-prompts --prompt-dir "$PROMPT_DIR"
	fi
	printf 'tick-timer: done %s\n' "$(date -u +%FT%TZ)"
} >>"$OUT" 2>&1

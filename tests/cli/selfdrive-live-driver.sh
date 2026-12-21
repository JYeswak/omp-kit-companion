#!/bin/sh
# SELFDRIVE1 live driver: one bounded proof on an explicitly authorized disposable seat.
# Missing prerequisite (authorized seat env) is reported by the probe, never faked.
set -eu

KITREPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
BUN=$(command -v bun) || { printf 'FAIL SELFDRIVE1 live: bun is not on PATH\n' >&2; exit 1; }
exec "$BUN" "$KITREPO/tests/cli/selfdrive-live-probe.ts"

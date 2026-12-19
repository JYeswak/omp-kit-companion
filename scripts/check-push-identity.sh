#!/bin/sh
# check-push-identity.sh — PUSHIDENTITY1 (ompkit-fp72.135.3.75).
#
# Resolve the pushing seat's identity BEFORE the pre-push gate judges anything.
# The pre-push adapter runs this as its first stage: an unidentified push is
# refused here, with its remedy, instead of failing deep in the gate.
#
# AGENT_NAME is the one identity source this hook accepts: a Tern-restored
# seat gets it from extensions/kit-seat-identity.ts at session load (from its
# pane's legacy identity files), and every child of that session inherits it.
# A shell with no AGENT_NAME is refused. The Agent Mail server is retired
# (J-2026-11-24-09), so this hook reads no identity store of its own.
# Anything else refuses with exit 3 and a remedy on stderr. Success prints
# `seat=<name>` on stdout and exits 0.
#
# Reads no files; creates no temp files, spawns no services, waits on nothing.
set -u

# Seat names: 1-64 chars, start and end alphanumeric, hyphens interior only
# (SEATNAME1, ompkit-d5cd5; PUSHIDENTITY1 ompkit-a5wrc: fleet worker seats are
# Name-wN. This proves name shape only, not Board registration or authorization:
# separator-only (`---`) and edge separators (`-x`, `x-`) stay malformed).
valid_name() {
	case "$1" in
		'' | *[!A-Za-z0-9-]*) return 1 ;;
	esac
	case "$1" in
		-* | *-) return 1 ;;
	esac
	case "$1" in
		*--*) return 1 ;;
	esac
	[ "${#1}" -le 64 ]
}

trim() {
	trimmed=$1
	trimmed=${trimmed#"${trimmed%%[![:space:]]*}"}
	trimmed=${trimmed%"${trimmed##*[![:space:]]}"}
	printf '%s' "$trimmed"
}

REMEDY='push from an identified seat: export AGENT_NAME=<seat> (a Tern-restored seat resolves it from its pane identity files at session load)'

refuse() {
	printf 'RED push-identity: %s; refusing the push before the gate. Remedy: %s\n' "$1" "$REMEDY" >&2
	exit 3
}

# 1. AGENT_NAME wins, as in every other guard.
if [ -n "${AGENT_NAME-}" ]; then
	name=$(trim "$AGENT_NAME")
	if valid_name "$name"; then
		printf 'seat=%s\n' "$name"
		exit 0
	fi
	refuse 'AGENT_NAME is set but is not a seat name'
fi

# 2. No AGENT_NAME: refuse. The pane identity files are read once by the kit's
#    seat-identity extension at session load, which exports AGENT_NAME to every
#    child process including this hook; a shell without it has no proven seat.
refuse 'AGENT_NAME is unset; a push needs an identified seat'

#!/bin/sh
# ONECUTTER1 (ompkit-fl3o9): one machine-wide release cutter lease.
# A directory lock with an owner record. A second cutter refuses with the holder's
# pid/seat/version/source/start and exits 4; a dead holder's lock is reclaimed once.
# Sourced by scripts/release-local.sh; release-local's existing kitlib atexit calls
# release_cutter_lock_release. No dependencies beyond coreutils.

release_cutter_lock_acquire() { # DIR PID SEAT VERSION SOURCE
	_lock=$1 _pid=$2 _seat=$3 _version=$4 _source=$5
	/bin/mkdir -p "$(/usr/bin/dirname "$_lock")" 2>/dev/null || return 4
	if ! /bin/mkdir "$_lock" 2>/dev/null; then
		_holder_pid=$(/usr/bin/sed -n 's/^pid=//p' "$_lock/owner" 2>/dev/null | /usr/bin/head -1)
		if [ -n "$_holder_pid" ] && ! /bin/kill -0 "$_holder_pid" 2>/dev/null; then
			_stale="$_lock.stale.$$"
			if /bin/mv "$_lock" "$_stale" 2>/dev/null; then
				/bin/rm -f "$_stale/owner" 2>/dev/null || true
				/bin/rmdir "$_stale" 2>/dev/null || true
			fi
			/bin/mkdir "$_lock" 2>/dev/null || {
				echo "release-local: REFUSED: another release cutter holds $_lock" >&2
				return 4
			}
		else
			echo "release-local: REFUSED: another release cutter holds $_lock: $(/usr/bin/tr '\n' ' ' < "$_lock/owner" 2>/dev/null)" >&2
			return 4
		fi
	fi
	{
		printf 'pid=%s\n' "$_pid"
		printf 'seat=%s\n' "${_seat:-unknown}"
		printf 'version=%s\n' "${_version:-next}"
		printf 'source=%s\n' "${_source:-origin/main}"
		printf 'started=%s\n' "$(/bin/date -u +%Y-%m-%dT%H:%M:%SZ)"
	} >"$_lock/owner" 2>/dev/null || {
		/bin/rm -f "$_lock/owner" 2>/dev/null || true
		/bin/rmdir "$_lock" 2>/dev/null || true
		echo "release-local: REFUSED: cannot record the release cutter lease at $_lock" >&2
		return 4
	}
	export CUTTER_LOCK_DIR="$_lock"
	return 0
}

release_cutter_lock_release() { # DIR
	[ -n "${1:-}" ] || return 0
	/bin/rm -f "$1/owner" 2>/dev/null || true
	/bin/rmdir "$1" 2>/dev/null || echo "release-local: WARNING: could not remove the release cutter lease at $1; a later cutter reclaims it when this pid is dead" >&2
}

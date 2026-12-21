#!/usr/bin/env bash
# Sourced by release-local.sh after kitlib; operates on the current release's owned jobs.

# Bash's job table also covers a signal between launch and recording $!. Only
# this batch creates background jobs while PACKAGE_PENDING is set.
drain_package_children() {
	[ "$PACKAGE_PENDING" = 1 ] || return 0
	local jobs pid
	jobs=$(jobs -pr)
	for pid in $jobs; do kitlib_signal TERM "$pid" 2>/dev/null || true; done
	for pid in $jobs; do wait "$pid" 2>/dev/null || true; done
}
cleanup() {
	# Drain owned work, re-lock and release the cutter before writing to caller pipes.
	if [ -n "$CHILD" ]; then kitlib_signal TERM "$CHILD" 2>/dev/null || true; fi
	drain_package_children
	local relock_failed=0
	if [ "$UNLOCKED" = 1 ]; then security lock-keychain "$KEYCHAIN" </dev/null >/dev/null 2>&1 || relock_failed=1; fi
	if [ -n "$CHILD" ]; then wait "$CHILD" 2>/dev/null || true; fi
	if command -v release_cutter_lock_release >/dev/null 2>&1; then release_cutter_lock_release "${CUTTER_LOCK_DIR:-}"; fi
	if [ "$relock_failed" = 1 ]; then
		"$LIMIT_PROCESS_TREE" --release 1 /usr/bin/printf 'release-local: WARNING: could not re-lock %s\n' "$KEYCHAIN" </dev/null >&2 || :
	fi
	{
		substep ''
		stage ''
	} >"$WORK/cleanup-progress"
	if [ -s "$WORK/cleanup-progress" ]; then
		"$LIMIT_PROCESS_TREE" --release 1 /bin/cat "$WORK/cleanup-progress" </dev/null || :
	fi
}

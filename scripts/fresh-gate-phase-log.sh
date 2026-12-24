#!/bin/sh
# PUSHCHECK1 (ompkit-huwrf): fresh-gate phase failure retention. Sourced by fresh-gate.sh so
# a failed fast phase always prints a terminal FRESH-GATE line naming the phase and its log path,
# and the log outlives WORK cleanup.

retain_phase_log() {
	phase=$1
	log=$2
	[ -f "$log" ] || return 1
	repo=${FRESH_GATE_REPO:-${ROOT:-.}}
	git_dir=$(git -C "$repo" rev-parse --absolute-git-dir 2>/dev/null) || git_dir=
	if [ -n "${FRESH_GATE_LOG_DIR:-}" ]; then
		dir=$FRESH_GATE_LOG_DIR
	elif [ -n "$git_dir" ]; then
		dir="$git_dir/omp-kit/gate-logs"
	else
		dir="${WORK_PARENT:-$repo/var/agent-tmp}/omp-kit-gate-logs"
	fi
	( umask 077; mkdir -p "$dir" ) || return 1
	label=$(printf '%s' "${COMMIT:-unknown}" | cut -c1-12)
	dest="$dir/fresh-gate-${label}-${phase}-$$.log"
	cp "$log" "$dest" || return 1
	printf '%s\n' "$dest"
}

failed_phase_terminal() {
	phase=$1
	phase_rc=$2
	phase_log_file=$3
	phase_log=$(retain_phase_log "$phase" "$phase_log_file" 2>/dev/null) || phase_log=
	existing_kind=$(awk '/^FRESH-GATE: (GREEN|RED|REFUSED|UNQUALIFIED|UNJUDGED)/ { sub(/^FRESH-GATE: /, ""); print $1; exit }' "$phase_log_file" 2>/dev/null) || existing_kind=
	if [ -z "$existing_kind" ]; then
		if [ -n "$phase_log" ]; then
			printf 'FRESH-GATE: RED: phase=%s rc=%s log=%s\n' "$phase" "$phase_rc" "$phase_log" >&2
		else
			printf 'FRESH-GATE: RED: phase=%s rc=%s log=unavailable\n' "$phase" "$phase_rc" >&2
		fi
	else
		printf 'FRESH-GATE: phase=%s rc=%s log=%s terminal=%s\n' "$phase" "$phase_rc" "${phase_log:-unavailable}" "$existing_kind" >&2
	fi
}

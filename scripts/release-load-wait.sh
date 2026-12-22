#!/usr/bin/env bash
# scripts/release-load-wait.sh: the release lane's diagnostic capacity-admission probe.
# Sourced (never executed) by release-local.sh inside the capacity-admission probe; defines
# release_lane_probe and sets admit_rc/admit_out for the caller. Uses die/bounded from the caller.
# J-2026-12-19-70: load is diagnostic only and never blocks, delays or refuses a release. Only real
# capacity admission (disk, locks, slots, observer errors) refuses the cut. A legacy installed heavy
# that still defers on LOAD1 is reported, not gated: its numeric LOAD1 deferral is diagnostic output.
release_lane_probe() {
	local release_load_text release_load_only release_load_re release_text release_line
	admit_rc=0
	admit_out="$(OMP_KIT_DISK_OBSERVER=statfs bounded 60 omp-kit heavy --lane release --no-wait --label release-preflight -- true 2>&1)" || admit_rc=$?
	if [ "$admit_rc" -eq 75 ]; then
		release_load_text=
		release_load_only=1
		release_load_re='^LOAD1 [0-9]+(\.[0-9]+)? (exceeds [0-9]+(\.[0-9]+)? \([0-9]+ cores (x|×) [0-9]+(\.[0-9]+)?\)|reaches release ceiling [0-9]+(\.[0-9]+)?)$'
		while IFS= read -r release_line || [ -n "$release_line" ]; do
			[ -n "$release_line" ] || continue
			release_text=$release_line
			case "$release_text" in
				"RESOURCE_DEFERRED: "*) release_text=${release_text#RESOURCE_DEFERRED: } ;;
				"deferred: "*) release_text=${release_text#deferred: } ;;
				*) release_load_only=0; break ;;
			esac
			case "$release_text" in
				*" (--no-wait)") release_text=${release_text% (--no-wait)} ;;
				*" (queue timeout)") release_text=${release_text% (queue timeout)} ;;
			esac
			if [[ "$release_text" =~ $release_load_re ]]; then
				[ -n "$release_load_text" ] || release_load_text=$release_text
			else
				release_load_only=0
				break
			fi
		done <<< "$admit_out"
		if [ "$release_load_only" = 1 ] && [ -n "$release_load_text" ]; then
			printf 'release-local: load reported, not gated: %s\n' "$release_load_text" >&2
			admit_rc=0
		else
			die "heavy work cannot be admitted now; fix this first: $(printf '%s' "$admit_out" | tail -n 3)"
		fi
	fi
}

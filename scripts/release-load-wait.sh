#!/usr/bin/env bash
# scripts/release-load-wait.sh: the release lane's bounded admission wait.
# Sourced (never executed) by release-local.sh inside the capacity-admission probe; defines
# release_lane_probe and sets admit_rc/admit_out for the caller. Uses die/say/bounded from the caller.
release_lane_probe() {
	# RELEASELANE1 (ompkit-1i33x; J-2026-12-14-15): a due cut is a promotion, not ordinary heavy work. It
	# admits at load1 < 3.75 x cores (120 on 32 cores), so wait bounded for the release bound instead of dying
	# on a busy machine. Measured 2026-12-17: two 0.2.209 cuts died in the probe below at LOAD1 98.26 and 155.30
	# against the general 80 with a main-role PASS already on the tree.
	case "${RELEASE_LOAD_WAIT_S:-1800}" in ''|*[!0-9]*) die "RELEASE_LOAD_WAIT_S must be whole seconds, got '${RELEASE_LOAD_WAIT_S}'" ;; esac
	release_wait_s=${RELEASE_LOAD_WAIT_S:-1800}
	release_waited=0
	while ! python3 -c 'import os,sys; sys.exit(0 if os.getloadavg()[0] < (os.cpu_count() or 1) * 3.75 else 1)'; do
		release_remain=$((release_wait_s - release_waited))
		if [ "$release_remain" -le 0 ]; then
			release_load=$(python3 -c 'import os; print(f"{os.getloadavg()[0]:.2f}")')
			release_ceiling=$(python3 -c 'import os; print(f"{(os.cpu_count() or 1) * 3.75:.2f}")')
			die "release lane cannot admit: LOAD1 $release_load is at or above $release_ceiling (cores x 3.75) after ${release_waited}s of waiting"
		fi
		[ "$release_waited" -gt 0 ] || say "release lane: waiting up to ${release_wait_s}s for load1 < 3.75 x cores; a due cut is not killed by a busy machine"
		if [ "$release_remain" -lt 30 ]; then
			sleep "$release_remain"
			release_waited=$((release_waited + release_remain))
		else
			sleep 30
			release_waited=$((release_waited + 30))
		fi
	done
	admit_rc=0
	admit_out="$(OMP_KIT_DISK_OBSERVER=statfs bounded 60 omp-kit heavy --lane release --no-wait --label release-preflight -- true 2>&1)" || admit_rc=$?
	if [ "$admit_rc" -eq 75 ]; then
		case "$admit_out" in
			# An older installed binary still carries the general 2.5 x cores bound, so its LOAD1 deferral is the
			# lane exemption a due cut admits on, not a refusal of the cut. Admission is load-independent since
			# ompkit-x9msas.40, so a current binary never defers here on load.
			*LOAD1*) say "release lane: the installed heavy defers ordinary work on load; the cut is exempt, disk admission is checked below" ;;
			*) die "heavy work cannot be admitted now; fix this first: $(printf '%s' "$admit_out" | tail -n 3)" ;;
		esac
		admit_rc=0
	fi
}

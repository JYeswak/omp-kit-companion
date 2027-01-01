#!/bin/sh
# fresh-gate.sh -- run the pre-push fast gate against an exact git archive.
# omp-kit land-admission v1
#
# Usage:
#   scripts/fresh-gate.sh --selftest
#   scripts/fresh-gate.sh [--fast-only] --commit SHA [--base SHA] [--changed-file PATH ...]
#   scripts/fresh-gate.sh [--fast-only] --archive-dir DIR [--changed-file PATH ...]
#
# The archive has no .git directory. This prevents the gate from reading dirty checkout
# state, untracked fixtures, or stale var/agent-tmp test trees.
set -eu

# WORKROOTLEAK1: omp's embedded bare `sh` reports a virtual 10-digit $$ that ps cannot see, so it could never be
# written as a work-dir owner the reaper can re-prove. Re-exec through the kernel for a real pid: kernel pids fit
# the owner parser's 7 digits, and exec /bin/sh preserves this exact argv and the pid lifecycle rather than naming a
# long-lived ancestor. A library caller sets FRESH_GATE_LIB and sources this file in an existing shell, which must
# stay sourced, so the re-exec applies only to a direct run.
if [ -z "${FRESH_GATE_LIB:-}" ]; then
	case "$$" in ??????????*) exec /bin/sh "$0" "$@" ;; esac
fi

# HERMETIC1: reject caller-supplied repository/tracker authority before suite discovery or Git probes.
if [ "${GIT_DIR+x}" = x ]; then echo "FRESH-GATE: REFUSED caller GIT_DIR is set" >&2; exit 1; fi
if [ "${GIT_WORK_TREE+x}" = x ]; then echo "FRESH-GATE: REFUSED caller GIT_WORK_TREE is set" >&2; exit 1; fi
if [ "${BEADS_DB+x}" = x ]; then echo "FRESH-GATE: REFUSED caller BEADS_DB is set" >&2; exit 1; fi

SCRIPT_DIR=$(CDPATH='' cd -- "$(/usr/bin/dirname "$0")" && pwd -P)
# shellcheck source=scripts/fixed-env.sh
. "$SCRIPT_DIR/fixed-env.sh"

# Installed publishers through .177 supply FRESH_GATE_REPO and these four
# arguments but no origin marker. Pre-push supplies --archive-dir and a
# focused report target; it must still run its full configured gate.
# The legacy publisher needs GREEN but must not receive a reusable completion.
if [ -n "${FRESH_GATE_REPO:-}" ] && [ -z "${FRESH_GATE_PASSED_OUT:-}" ] &&
	[ "$#" -eq 4 ] && [ "$1" = --commit ] && [ "$3" = --base ]; then
	if (cd "$SCRIPT_DIR" && PYTHONPATH='' python3 -B -m pysafe run --timeout 30 -- /bin/sh "$SCRIPT_DIR/fresh-gate.sh" --admission "$@" </dev/null); then
		printf 'FRESH-GATE: GREEN commit=%s admission-only\n' "$2"
		exit 0
	else
		exit "$?"
	fi
fi

# QUIETRETRY1: a gate that ends UNQUALIFIED (exit 76: a changed file's CPU-equivalent time is over its ceiling on a run
# whose load put it outside the qualification envelope, so it is neither RED nor GREEN) is the one verdict a quieter
# machine decides. With FRESH_GATE_QUIET_WAIT_S=N (seconds, default off) the gate waits for 1-minute load below 2.5 times
# the core count (contract LOAD_PER_CORE_LIMIT = 2.5, src/heavy.ts) and reruns itself; a rerun still unqualified exits 76.
# FRESH_GATE_QUIET_POLL_S (default 30) is the load poll interval; FRESH_GATE_QUIET_MAX_LOAD overrides the ceiling (tests).
# Every other exit code passes through untouched.
case "${1:-}" in --selftest|--test-workers|--check-env|--admission) ;; *)
	if [ "${FRESH_GATE_QUIET_INNER:-}" != 1 ] && [ "${FRESH_GATE_QUIET_WAIT_S:-0}" -gt 0 ] 2>/dev/null; then
		quiet_started=$(date +%s)
		while :; do
			quiet_rc=0
			FRESH_GATE_QUIET_INNER=1 /bin/sh "$0" "$@" || quiet_rc=$?
			[ "$quiet_rc" -eq 76 ] || exit "$quiet_rc"
			while :; do
				if [ $(($(date +%s) - quiet_started)) -ge "$FRESH_GATE_QUIET_WAIT_S" ]; then
					echo "FRESH-GATE: UNQUALIFIED: still outside the qualification envelope after ${FRESH_GATE_QUIET_WAIT_S} s; no quiet window came" >&2
					exit 76
				fi
				# This optional wait follows an UNQUALIFIED measurement; it is not a heavy queue admission check.
				if python3 -c 'import os,sys; sys.exit(0 if os.getloadavg()[0] < float(os.environ.get("FRESH_GATE_QUIET_MAX_LOAD") or (os.cpu_count() or 1) * 2.5) else 1)'; then break; fi
				sleep "${FRESH_GATE_QUIET_POLL_S:-30}"
			done
			echo "FRESH-GATE: load is below 2.5x the cores; rerunning the UNQUALIFIED gate" >&2
		done
	fi ;;
esac

# The kit's pid-guard is a sibling a fixture may not install; without it the optional scratch
# diagnostic below stands down rather than the gate dying at source time.
if [ -f "$SCRIPT_DIR/kitlib-proc.sh" ]; then
	# shellcheck source=scripts/kitlib-proc.sh
	. "$SCRIPT_DIR/kitlib-proc.sh"
fi
if [ "${1:-}" = --check-env ]; then
	cd "$SCRIPT_DIR"
	exec python3 -B -m suite-metrics runtime-environment
fi
ROOT=$(CDPATH='' cd -- "$SCRIPT_DIR/.." && pwd -P)
# CAPSULEWIRE1 library mode keeps what the caller supplied; a library caller resolves nothing here.
if [ -z "${FRESH_GATE_LIB:-}" ]; then
	COMMIT=HEAD
	BASE=
	ARCHIVE_DIR=
	ARCHIVE_SUPPLIED=0
	CHANGED=
	WORK=
fi
# BASERED1 (ompkit-mcbyb): named by base_red_excuse, read by record_run below.
gate_base_red_named=
gate_base_red_turned=
gate_base_red_unknown=
OWN_WORK=0
ADMISSION=0; FAST_ONLY=${FRESH_GATE_FAST_ONLY:-0}; [ "${OMP_KIT_LAND_GATE_ORIGIN:-}" = land ] && FAST_ONLY=1

usage() {
	echo "usage: fresh-gate.sh --selftest | --test-workers | [--fast-only] [--admission] --commit SHA [--base SHA] [--changed-file PATH ...] | --archive-dir DIR [--changed-file PATH ...]" >&2; echo "runner tree: the gate runs its selected tests in the exact-commit archive (--archive-dir DIR, or a private work archive under the local gate-work root for --commit); the gate prints 'FRESH-GATE: runner tree=<path>' before focused tests so an inherited-red refusal is distinguishable from a change-caused one." >&2
}
fail() {
	echo "FRESH-GATE: RED: $*" >&2
	return 1
}

# CAPSULEWIRE1 (2026-12-09): a stage that refuses leaves a capsule, so the next diagnosis is one command rather
# than an hour of guessing which input differed. --log mode records the log run_step already captured, so no
# stage is ever run twice; the replay re-runs the whole gate at the same commit and changed set, which is the
# honest reproduction of a stage inside a run. Quote with parameter expansion only: this must work in the same
# allowlisted environment the capsule was written to survive.
capsule_quote() {
	qout=""
	for qword in "$@"; do
		qrest=$qword
		qbuilt=""
		while :; do
			case $qrest in
				*\'*) qbuilt="$qbuilt${qrest%%\'*}'\\''"; qrest=${qrest#*\'} ;;
				*) qbuilt="$qbuilt$qrest"; break ;;
			esac
		done
		qout="$qout'$qbuilt' "
	done
	printf '%s' "$qout"
}

capsule_stage() {
	label=$1
	log=$2
	[ -f "$log" ] || return 0
	[ -n "${SCRIPT_DIR:-}" ] && [ -f "$SCRIPT_DIR/gate-capsule.sh" ] || return 0
	capsule_replay="sh scripts/fresh-gate.sh --commit ${COMMIT:-HEAD}"
	[ -n "${BASE:-}" ] && capsule_replay="$capsule_replay --base $BASE"
	while IFS= read -r capsule_file; do
		[ -n "$capsule_file" ] || continue
		capsule_replay="$capsule_replay --changed-file $(capsule_quote "$capsule_file")"
	done <<CAPSULE_CHANGED
${CHANGED:-}
CAPSULE_CHANGED
	capsule_out=${FRESH_GATE_CAPSULE_OUT:-}
	if [ -z "$capsule_out" ]; then
		# The gate's own WORK is removed when it exits, so a capsule written under it is destroyed by the
		# cleanup that runs right after the refusal it documents. Keep it in the repository's git dir, which
		# outlives the run, and keep it out of the working tree so it can never make a later run dirty.
		capsule_git=$(git -C "${FRESH_GATE_REPO:-${ROOT:-.}}" rev-parse --absolute-git-dir 2>/dev/null) || capsule_git=
		[ -n "$capsule_git" ] && capsule_out="$capsule_git/omp-kit/capsules"
	fi
	if [ -n "$capsule_out" ]; then
		sh "$SCRIPT_DIR/gate-capsule.sh" --gate "$label" --log "$log" --out "$capsule_out" \
			--repo "${ARCHIVE_DIR:-.}" --tree "${COMMIT:-unknown}" --base "${BASE:-unknown}" \
			--argv "$capsule_replay" >&2 || printf 'FRESH-GATE: capsule not written for %s (diagnostic only; the verdict stands)\n' "$label" >&2
	else
		sh "$SCRIPT_DIR/gate-capsule.sh" --gate "$label" --log "$log" \
			--repo "${ARCHIVE_DIR:-.}" --tree "${COMMIT:-unknown}" --base "${BASE:-unknown}" \
			--argv "$capsule_replay" >&2 || printf 'FRESH-GATE: capsule not written for %s (diagnostic only; the verdict stands)\n' "$label" >&2
	fi
	return 0
}

require_gate_functions() {
	for name in gate_manifest gate_cli_compile gate_cli_boot gate_harness gate_notes gate_readme gate_staged gate_required_cases gate_focused select_affected_tests run_affected_tests expand_changed_with_importers; do
		command -v "$name" >/dev/null 2>&1 || fail "required gate function is missing: $name"
	done
}
run_step() {
	label=$1
	shift
	log="$WORK/$label.log"
	# Only the full gate calls record_run; admission's private phase journal had no reader.
	if [ "${ADMISSION:-0}" != 1 ]; then
		phase_started_ms=$(python3 -c 'import time; print(time.time_ns() // 1000000)')
	fi
	echo "== $label"
	if [ "${ADMISSION:-0}" != 1 ]; then
		phase_exec_ms=$(python3 -c 'import time; print(time.time_ns() // 1000000)')
	fi
	if "$@" >"$log" 2>&1; then step_rc=0; else step_rc=$?; fi
	if [ "${ADMISSION:-0}" != 1 ]; then
		phase_finished_ms=$(python3 -c 'import time; print(time.time_ns() // 1000000)')
	fi
	cat "$log"
	if [ "${ADMISSION:-0}" != 1 ]; then
		PHASE="$label" START="$phase_started_ms" EXEC="$phase_exec_ms" FINISH="$phase_finished_ms" RC="$step_rc" OUT="$WORK/gate-phases.jsonl" WORKDIR="$WORK" python3 - <<'PYEOF'
import json, os
from pathlib import Path
start = int(os.environ["START"])
exec_at = int(os.environ["EXEC"])
finish = int(os.environ["FINISH"])
wait_ms = 0
if os.environ["PHASE"] == "focused":
    intervals = []
    for path in Path(os.environ["WORKDIR"]).glob("*.admission.json"):
        phase = json.loads(path.read_text())
        queued, admitted = phase["queued_at_ms"], phase["admitted_at_ms"]
        if isinstance(queued, int) and isinstance(admitted, int) and admitted >= queued:
            intervals.append((queued, admitted))
    end = start
    for left, right in sorted(intervals):
        if right > end:
            wait_ms += right - max(left, end)
            end = right
setup_ms = exec_at - start
run_ms = finish - exec_at - wait_ms
row = {"stage": os.environ["PHASE"], "wall_ms": finish - start,
       "wait_ms": wait_ms, "setup_ms": setup_ms,
       "run_ms": run_ms if run_ms >= 0 else None,
       "phase_basis": "wall-partition", "rc": int(os.environ["RC"])}
with open(os.environ["OUT"], "a") as handle:
    handle.write(json.dumps(row) + "\n")
PYEOF
	fi
	if [ "$step_rc" -eq 0 ]; then echo "GREEN $label"; elif [ "$step_rc" -eq 76 ]; then echo "UNQUALIFIED $label producer_rc=$step_rc" >&2; capsule_stage "$label" "$log"; else echo "RED $label producer_rc=$step_rc" >&2; capsule_stage "$label" "$log"; fi
	return "$step_rc"
}

# Scratch measurement refs skip ONLY the budget judgment; the wording names
# the skip so the CI record stays the judge of record for main pushes.
print_budget_skip() {
	case "${FRESH_GATE_SKIP_REGEX:-}" in
		"scratch measurement ref;"*) printf 'regex-budget: NOT JUDGED (%s)\n' "$FRESH_GATE_SKIP_REGEX" ;;
		*) printf 'focused regex-budget: SKIPPED (%s)\n' "$FRESH_GATE_SKIP_REGEX" ;;
	esac
}

gate_manifest() {
	if [ -e "$ARCHIVE_DIR/.git" ] || [ -x "$ARCHIVE_DIR/bin/omp-kit" ]; then
		(
			cd "$ARCHIVE_DIR"
			sh scripts/build-manifest.sh --check
		)
		return $?
	fi
	(
		cd "$ARCHIVE_DIR"
		want="$WORK/manifest.want"
		pack="uncommitted-$(date -u +%Y-%m-%d)"
		printf 'name\tsha256\tclass\tpack\n' >"$want"
		classes="$WORK/manifest.classes"
		hashes="$WORK/manifest.hashes"
		set -- rules/*.md
		bun run --no-env-file --config=/dev/null scripts/rule-class.ts "$@" >"$classes"
		shasum -a 256 "$@" >"$hashes" || return $?
		# Match classes by name, hashes by the order of the same shell glob.
		# The argument list carries filenames without parsing shasum's filename column.
		awk -v pack="$pack" '
			BEGIN { for (i = 3; i < ARGC; i++) { names[i - 2] = ARGV[i]; delete ARGV[i] } }
			FILENAME == ARGV[1] {
				split($0, fields, "\t"); name = fields[1]
				class[name] = (name in class ? class[name] "\n" : "") fields[2]
				next
			}
			{
				name = names[FNR]; sub(/^rules\//, "", name); sub(/\.md$/, "", name)
				value = class[name]; sub(/\n+$/, "", value)
				if (value !~ /^(always|tripwire|reminder|canary|router)$/) {
					printf "manifest generation: FAIL: no valid class for %s (got '\''%s'\'')\n", name, value > "/dev/stderr"
					exit 1
				}
				hash = $0; sub(/ .*/, "", hash)
				printf "%s\t%s\t%s\t%s\n", name, hash, value, pack
			}
		' "$classes" "$hashes" "$@" >>"$want" || return $?
		if [ ! -f MANIFEST.tsv ]; then
			cp "$want" MANIFEST.tsv
			echo "manifest generation: OK ($(($(wc -l < "$want") - 1)) rules; generated MANIFEST.tsv)"
		fi
		have="$WORK/manifest.have"
		cut -f1-3 MANIFEST.tsv >"$have"
		want3="$WORK/manifest.want3"
		cut -f1-3 "$want" >"$want3"
		if [ "$(cat "$want3")" = "$(cat "$have")" ]; then
			echo "build-manifest --check: OK ($(($(wc -l < "$want") - 1)) rules, archive fallback)"
			return 0
		fi
		echo 'build-manifest --check: FAIL: MANIFEST.tsv does not match rules/' >&2
		diff "$have" "$want3" >&2 || true
		return 1
	)
}

# SAVEFIRST1 (ompkit-774u.16): saving work needs only physical room. The gate's heavy
# steps admit on the OS statfs reading (the 10 GiB floor still refuses a truly full
# disk); sbh's policy floor becomes the WARN line from disk_pressure_flag, not a veto.
# The step's heavy admission wait is queue time, not gate work: the child records when
# it actually started, and the wait before it goes to queued.secs, which the 180 s
# judgment subtracts like deferral.
heavy_step() {
	step=$1
	shift
	admitted="$WORK/$step.admitted"
	admission="$WORK/$step.admission.json"
	rm -f "$admitted" "$admission"
	queued_at_ms=$(python3 -c 'import time; print(time.time_ns() // 1000000)')
	rc=0
	# The child script expands $0/$@ itself, so the single quotes are intended. `bun run` prepends
	# every ancestor node_modules/.bin to its children's PATH, so a step would run whatever `omp`
	# sits above wherever the archive was extracted; `env PATH="$PATH"` gives the step the gate's own PATH.
	# shellcheck disable=SC2016
	bun run --no-env-file --config=/dev/null src/cli.ts heavy --label "fresh-gate-$step" --disk-observer statfs -- \
		env PATH="$PATH" sh -c 'python3 -c "import sys,time; open(sys.argv[1],\"w\").write(str(time.time_ns() // 1000000))" "$0"; exec "$@"' "$admitted" "$@" || rc=$?
	finished_at_ms=$(python3 -c 'import time; print(time.time_ns() // 1000000)')
	if [ -s "$admitted" ]; then admitted_at_ms=$(cat "$admitted"); else admitted_at_ms=$finished_at_ms; fi
	wait_ms=$((admitted_at_ms - queued_at_ms))
	wait_s=$((wait_ms / 1000))
	echo "$wait_s" >>"$WORK/queued.secs"
	STEP="$step-admission" QUEUED="$queued_at_ms" ADMITTED="$admitted_at_ms" FINISHED="$finished_at_ms" RC="$rc" OUT="$admission" python3 - <<'PYEOF'
import json, os
queued = int(os.environ["QUEUED"])
admitted_at = int(os.environ["ADMITTED"])
finished = int(os.environ["FINISHED"])
row = {"stage": os.environ["STEP"], "wall_ms": finished - queued,
       "wait_ms": admitted_at - queued, "setup_ms": 0,
       "run_ms": finished - admitted_at,
       "queued_at_ms": queued, "admitted_at_ms": admitted_at,
       "phase_basis": "wall-partition", "rc": int(os.environ["RC"])}
with open(os.environ["OUT"], "w") as handle:
    handle.write(json.dumps(row) + "\n")
PYEOF
	echo "heavy admission wait: ${wait_s}s ($step)"
	if [ ! -s "$admitted" ]; then
		echo "FRESH-GATE: RED: heavy refused admission for $step (exit $rc); the heavy line above names the reason" >&2
	fi
	return "$rc"
}

# sbh pressure is a flag routed to waste management, never a veto on saving work.
# The flag names the largest scratch owners (AC1) so the waste loop knows where to
# start. The scan is inline (not a helper) so gate-function extractors keep working;
# it is best effort (any measurement failure prints the flag without owners) and
# bounded to the first 200 scratch entries.
disk_pressure_flag() {
	command -v sbh >/dev/null 2>&1 || return 0
	sbh_rc=0
	sbh_out=$(sbh check --need 10G 2>/dev/null) || sbh_rc=$?
	[ "$sbh_rc" -eq 1 ] || return 0
	pct=$(printf '%s\n' "$sbh_out" | sed -n 's/^.*"free_pct":\([0-9][0-9.]*\).*$/\1/p' | head -n 1)
	if [ -n "$pct" ]; then
		pct=$(printf '%.1f%%' "$pct")
	else
		pct="an unparsed"
	fi
	owners=
	# The pre-push caller supplies its checkout; ROOT is the isolated archive.
	scratch_root=${OMP_KIT_CASE_CWD:-${ROOT:-}}
	# SCANBUDGET1 (measured 2026-12-10): this scan runs `du -sk` per entry, up to 200 of them, serially.
	# With leaked multi-GB preflight exports in the scratch tree it took **182.8 s** on every gate while
	# disk was below the floor - the single largest fixed cost in a land, and it exists only to name the
	# top three owners in a WARN. It is now bounded: past the budget the WARN is printed without
	# `top_scratch` and says so, rather than spending minutes on a diagnostic.
	if [ -n "$scratch_root" ] && [ -d "$scratch_root/var/agent-tmp" ]; then
		scan_budget=${FRESH_GATE_SCRATCH_SCAN_S:-5}
		# No temp file: the scan's own stdout is the carrier, and a killed scan emits the marker below.
		# Every `du` runs inside the background subshell and feeds a shell variable, so the outer pipe is
		# written once, at the end. A `du | sort | head` pipeline in the job would leave `du` holding the
		# pipe open and the "bound" would block for the whole walk (measured: 131 s at a 3 s budget). This
		# shape releases the capture when the IN-FLIGHT entry exits, so the real bound is the budget plus
		# one entry, not the budget: measured 8.21 s at a 0 s budget against an 8 s stand-in entry, and
		# ~5-6 s of overshoot against this host's real entries (0-506 ms each). The overshoot is bounded
		# and stated rather than claimed away.
		scan_raw=$(
			(
				tab=$(printf '\t')
				lines=
				scanned=0
				for entry in "$scratch_root/var/agent-tmp"/*; do
					[ -d "$entry" ] || continue
					scanned=$((scanned + 1))
					[ "$scanned" -le 200 ] || break
					size=$(du -sk "$entry" 2>/dev/null | awk '{ print $1 }') || continue
					# bash 3.2 (macOS /bin/sh) rejects `continue` as a case body; grep instead.
					printf '%s' "$size" | grep -q '^[0-9][0-9]*$' || continue
					label=
					if [ -f "$entry/.owner" ]; then
						label=$(sed -n 's/^label=//p' "$entry/.owner" 2>/dev/null | tr -d '\t' | head -n 1) || label=
					fi
					[ -n "$label" ] || label=$(basename "$entry") || continue
					lines="${lines}${size}${tab}${label}
"
				done
				printf '%s' "$lines" | sort -rn | head -n 3 | awk -F'\t' '{
					kb=$1; label=$2
					if (kb >= 1048576) human=sprintf("%s:%.1fGiB", label, kb/1048576)
					else if (kb >= 1024) human=sprintf("%s:%.1fMiB", label, kb/1024)
					else human=sprintf("%s:%dKiB", label, kb)
					printf "%s%s", (NR>1 ? "," : ""), human
				} END { if (NR>0) printf "\n" }'
			) &
			scan_pid=$!
			waited=0
			while [ "$waited" -lt "$scan_budget" ] && kill -0 "$scan_pid" 2>/dev/null; do
				sleep 1
				waited=$((waited + 1))
			done
			if kill -0 "$scan_pid" 2>/dev/null; then
				if command -v kitlib_signal >/dev/null 2>&1; then
					kitlib_signal TERM "$scan_pid" 2>/dev/null || :
				fi
				wait "$scan_pid" 2>/dev/null || :
				printf '%s\n' '__SCAN_BOUNDED__'
			fi
		) 2>/dev/null
		if printf '%s\n' "$scan_raw" | grep -qx '__SCAN_BOUNDED__'; then
			scan_bounded=1
			owners=$(printf '%s\n' "$scan_raw" | grep -vx '__SCAN_BOUNDED__' | head -n 1)
		else
			scan_bounded=
			owners=$(printf '%s\n' "$scan_raw" | head -n 1)
		fi
	fi
	if [ -n "$owners" ]; then
		echo "WARN disk-pressure: sbh reports $pct free (below its floor); saving continues on the 10 GiB physical floor; run waste management (ompkit-774u.15); top_scratch=$owners"
	elif [ -n "${scan_bounded:-}" ]; then
		echo "WARN disk-pressure: sbh reports $pct free (below its floor); saving continues on the 10 GiB physical floor; run waste management (ompkit-774u.15); top_scratch=unmeasured (scan exceeded ${scan_budget}s, FRESH_GATE_SCRATCH_SCAN_S raises it)"
	else
		echo "WARN disk-pressure: sbh reports $pct free (below its floor); saving continues on the 10 GiB physical floor; run waste management (ompkit-774u.15)"
	fi
}

gate_harness() {
	(
		cd "$ARCHIVE_DIR"
		heavy_step harness bun scripts/ttsr-harness.ts --gate
	)
}
gate_cli_compile() {
	(
		cd "$ARCHIVE_DIR"
		set -- bun build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --no-compile-autoload-tsconfig src/cli.ts --outfile="$WORK/omp-kit-cli"
		if [ "${ADMISSION:-0}" = 1 ]; then "$@"; else heavy_step cli-compile "$@"; fi
	)
}
gate_cli_boot() {
	(
		cd "$ARCHIVE_DIR"
		boot_started=$(date +%s)
		if ! version=$("$WORK/omp-kit-cli" --version 2>&1); then
			printf 'cli-boot: --version failed: %s\n' "$version" >&2
			return 1
		fi
		# Admission checks binary startup only; qualification still boots every registered verb.
		if [ "${ADMISSION:-0}" = 1 ]; then
			"$WORK/omp-kit-cli" --help >/dev/null
			exit $?
		fi
		paths=$(sed -n 's/^[[:space:]]*registerCommandHandler("\([^"]*\)".*/\1/p' "$ARCHIVE_DIR/src/cli.ts")
		[ -n "$paths" ] || {
			printf 'cli-boot: no registered handlers found in src/cli.ts\n' >&2
			return 1
		}
		# BOOTPAR1: every `<verb> --help` boot is an independent process with no shared state, so the
		# stage runs them in bounded batches instead of one at a time. The width is the gate's own
		# default worker budget (test_workers: a quarter of the online cores, 2..4). Each boot records
		# its own exit code and stderr under $WORK/cli-boot; the report below re-reads them in
		# registration order, so the failure line and the returned exit code are the first failing
		# verb exactly as the serial loop produced them, and the success line keeps its shape and
		# meaning (version, verb count, stage wall seconds).
		boot_width=$(test_workers)
		boot_dir=$WORK/cli-boot
		rm -rf "$boot_dir"
		mkdir -p "$boot_dir"
		printf '%s\n' "$paths" | awk 'NF' >"$boot_dir/verbs"
		boot_total=$(awk 'END { print NR }' "$boot_dir/verbs")
		boot_index=0
		boot_batch=0
		while IFS= read -r path; do
			if [ "$boot_batch" -ge "$boot_width" ]; then
				wait
				boot_batch=0
			fi
			boot_index=$((boot_index + 1))
			(
				# shellcheck disable=SC2086
				if "$WORK/omp-kit-cli" $path --help >/dev/null 2>"$boot_dir/stderr.$boot_index"; then
					printf '0\n' >"$boot_dir/rc.$boot_index"
				else
					printf '%s\n' "$?" >"$boot_dir/rc.$boot_index"
				fi
			) &
			boot_batch=$((boot_batch + 1))
		done <"$boot_dir/verbs"
		wait
		boot_index=0
		while IFS= read -r path; do
			boot_index=$((boot_index + 1))
			boot_rc=$(cat "$boot_dir/rc.$boot_index" 2>/dev/null) || boot_rc=1
			case "$boot_rc" in
				0) ;;
				*)
					printf 'cli-boot: registered verb %s --help failed (rc=%s): %s\n' \
						"$path" "$boot_rc" "$(cat "$boot_dir/stderr.$boot_index" 2>/dev/null)" >&2
					return "$boot_rc"
					;;
			esac
		done <"$boot_dir/verbs"
		printf 'cli-boot: version=%s verbs=%s elapsed=%ss\n' "$version" \
			"$boot_total" \
			"$(($(date +%s) - boot_started))"
	)
}

# judge_budget ELAPSED TESTS QUEUED: the 180 s machinery budget reports affected-test time and heavy-queue wait separately; LOADDEADLINE1 judges compute-equivalent seconds under load and records judged_basis plus both load samples.
judge_budget() {
	judged=$(($1 - $2 - $3)); elapsed_s=$1; tests_s=$2; queued_s=$3; ncpu=${FRESH_GATE_TEST_NCPU:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)}; case "$ncpu" in ''|*[!0-9]*|0) ncpu=4 ;; esac
	load_start_raw=${FRESH_GATE_LOAD_START:-${gate_load_start:-}}; load_end_raw=${FRESH_GATE_LOAD_END:-${gate_load_end:-$(python3 -c 'import os,json; print(json.dumps(os.getloadavg()))' 2>/dev/null)}}
	judge_calc=$(LS="$load_start_raw" LE="$load_end_raw" JUDGED="$judged" NCPU="$ncpu" python3 -c 'import json,os; f=lambda s: float((lambda v: v[0] if isinstance(v,list) else v)(json.loads(s))) if s.strip() else None; a=(f(os.environ["LS"])+f(os.environ["LE"]))/2; j=int(os.environ["JUDGED"]); n=int(os.environ["NCPU"]); print(*((("compute-equivalent", a, int(j*n/a)) if a>n and j>=180 else ("wall", a, j)) if a>=0 else ("wall", "unknown", j)))' 2>/dev/null || echo "wall unknown $judged"); judged_basis=${judge_calc%% *}; judge_rest=${judge_calc#* }; judged_avg_load=${judge_rest%% *}; judged_equivalent=${judge_rest#* }
	if [ "$judged_basis" = "compute-equivalent" ] && [ "$judged_equivalent" -ge 180 ]; then fail "elapsed=${elapsed_s}s (affected tests ${tests_s}s, heavy queue wait ${queued_s}s, judged ${judged}s equivalent ${judged_equivalent}s avg_load1 ${judged_avg_load} ncpu ${ncpu}) exceeds 180s judged_basis=${judged_basis} load_start=${load_start_raw:-unknown} load_end=${load_end_raw:-unknown}"; return 1; fi
	if [ "$judged_basis" = "wall" ] && [ "$judged" -ge 180 ]; then fail "elapsed=${elapsed_s}s (affected tests ${tests_s}s, heavy queue wait ${queued_s}s, judged ${judged}s avg_load1 ${judged_avg_load} ncpu ${ncpu}) exceeds 180s judged_basis=wall load_start=${load_start_raw:-unknown} load_end=${load_end_raw:-unknown}"; return 1; fi
	# EMBEDDEP1: a deferral while CI is paused (CIREEQUIP1) is never read as tested.
	# VERDICTCOMPLETE1: the GREEN line alone cannot say whether anything was deferred, so the gate now
	# prints an explicit completion token that a consumer may require. `complete` means every selected file
	# was judged here; anything else refuses a record that would otherwise be reused as a full PASS.
	green_deferred=
	green_completion=complete
	excluded_n=$(awk 'NF { n++ } END { print n+0 }' "$WORK/excluded" 2>/dev/null || echo 0)
	ci_state=$(cat "$WORK/ci-state" 2>/dev/null || echo UNKNOWN)
	if [ "$excluded_n" -gt 0 ]; then
		green_completion="deferred-to-ci n=$excluded_n"
		if [ "$ci_state" != active ]; then
			green_deferred=" DEFERRED_TO_PAUSED_CI: $excluded_n files (ci.yml state=$ci_state): $(paste -sd , - <"$WORK/excluded")"
			green_completion="deferred-to-paused-ci n=$excluded_n"
		fi
	fi; if [ "${FAST_ONLY:-0}" = 1 ]; then green_completion="fast-only"; fi
	echo "FRESH-GATE: COMPLETION $green_completion ci=$ci_state"
	echo "FRESH-GATE: GREEN commit=$COMMIT elapsed=${elapsed_s}s tests=${tests_s}s queued=${queued_s}s judged=${judged}s equivalent=${judged_equivalent}s avg_load1=${judged_avg_load} ncpu=${ncpu} judged_basis=${judged_basis} load_start=${load_start_raw:-unknown} load_end=${load_end_raw:-unknown}$green_deferred"
}

# FILEBUDGET1: compare immutable predecessor policy even when no test runs.
# The policy is a shrinking allowance, never learned from the timing cache.
gate_file_budget_policy() {
	budget_base=${BASE:-$COMMIT^}
	git -C "${FRESH_GATE_REPO:-$ROOT}" show "$budget_base:.github/test-budget.json" >"$WORK/base-test-budget.json" || {
		fail "cannot read predecessor test-budget policy at $budget_base"
		return 1
	}
	bun run --no-env-file --config=/dev/null "$SCRIPT_DIR/test-budget.ts" \
		--repo "$ARCHIVE_DIR" --check-file-policy --base-policy "$WORK/base-test-budget.json"
}

append_changed() {
	CHANGED="$CHANGED
$1"
}

# CIGATE1 (ompkit-v66l.27.1): the bun tests a push runs are the ones its diff affects: changed test
# files, plus tests whose static import graph reaches a changed path or that name a changed file
# (scripts/affected-tests.ts, from the gate's own tree). Prints one path per line; the plan status
# (FULL <triggers> or SELECTED) goes to $WORK/plan-status.
select_affected_tests() {
	set --
	for file in $CHANGED; do
		[ -n "$file" ] && set -- "$@" --changed-file "$file"
	done
	if [ "${FRESH_GATE_PLANNER_BOUNDED:-1}" = 1 ]; then
		(cd "$SCRIPT_DIR" && PYTHONPATH='' python3 -B pysafe.py run --timeout 30 -- \
			bun run --no-env-file --config=/dev/null "$SCRIPT_DIR/affected-tests.ts" --root "$ARCHIVE_DIR" --explain --order distance \
				--status-out "$WORK/plan-status" "$@")
		return
	fi
	bun run --no-env-file --config=/dev/null "$SCRIPT_DIR/affected-tests.ts" --root "$ARCHIVE_DIR" --explain --order distance \
		--status-out "$WORK/plan-status" "$@"
}

# K parallel bun workers for the affected tests: a quarter of the online cores, 2..4, unless
# FRESH_GATE_TEST_WORKERS names a positive count.
test_workers() {
	if [ "${1:-}" != "--default" ]; then
		case "${FRESH_GATE_TEST_WORKERS:-}" in
			''|*[!0-9]*|0) ;;
			*) echo "$FRESH_GATE_TEST_WORKERS"; return 0 ;;
		esac
	fi
	ncpu=$(getconf _NPROCESSORS_ONLN 2>/dev/null) || ncpu=4
	case "$ncpu" in ''|*[!0-9]*) ncpu=4 ;; esac
	k=$((ncpu / 4))
	[ "$k" -ge 2 ] || k=2
	# GATEWIDTH2 (measured 2026-12-10): the quarter-of-the-cores rule was clamped at 4, a cap tuned for
	# 8-core laptops. On the 32-core Studio that pinned every land's affected-test stage to 4 workers while
	# 42 files / 288 tests took 241 s at load 34; the cap is now 8, still a quarter of a 32-core host. The
	# wave's copy width is separate (suite-metrics `load --workers`, default cores/4 capped 6), so this does
	# not multiply the load wave.
	[ "$k" -le 8 ] || k=8
	echo "$k"
}

# FRESHREMOTE1 begin (ompkit-e5uf8): the selected affected tests run where the cores are idle.
# Files outside the candidate's worker-declared suite never ship (scripts/fresh-gate-remote-shard.sh
# filter intersects the selection with tier-selection): the intersection runs on the Linux workers
# (scripts/full-suite-remote.py) while this host runs the rest from the start; one verdict merges both.
# FRESH_GATE_REMOTE is auto (default), 1 or 0; FRESH_GATE_REMOTE_CMD names another transport (tests). No
# ready worker runs the files here and says "remote-unavailable"; a refusing shard (INCOMPLETE) reports
# its files and reason and never falls back. The gate never skips a file.
remote_run_cmd() {
	if [ -n "${FRESH_GATE_REMOTE_CMD:-}" ]; then
		# The override is a command word list, like the other FRESH_GATE_* command hooks.
		# shellcheck disable=SC2086
		$FRESH_GATE_REMOTE_CMD "$@"
	else
		PYTHONPATH="$SCRIPT_DIR" python3 -B -m full-suite-remote "$@"
	fi
}

# remote_select: plan the split and start the workers' share in the background. Returns 0 with local-files naming
# what this host still runs; 1 when every file runs here (remote-unavailable, or the leg skipped when all routed).
remote_select() {
	remote_dir=
	remote_pid=
	remote_mode=${FRESH_GATE_REMOTE:-auto}
	remote_total=$#
	case "$remote_mode" in
		0) return 1 ;;
		1 | auto) ;;
		*)
			echo "FRESH-GATE: remote-unavailable: FRESH_GATE_REMOTE=$remote_mode is not 0, 1 or auto; running $remote_total files locally"
			return 1
			;;
	esac
	if [ "${ARCHIVE_SUPPLIED:-1}" != 0 ]; then
		[ "$remote_mode" = auto ] || echo "FRESH-GATE: remote-unavailable: the caller supplied the archive, so no commit names the files to ship; running $remote_total files locally"
		return 1
	fi
	if [ "$remote_mode" = auto ] && [ -n "${OMP_KIT_TEST_WORK_ROOT:-}" ]; then
		return 1
	fi
	if [ -z "${FRESH_GATE_REMOTE_CMD:-}" ] && [ ! -f "$SCRIPT_DIR/full-suite-remote.py" ]; then
		[ "$remote_mode" = auto ] || echo "FRESH-GATE: remote-unavailable: this judge has no scripts/full-suite-remote.py; running $remote_total files locally"
		return 1
	fi
	remote_tried=1
	remote_started=$(date +%s)
	remote_dir="$WORK/remote"
	mkdir -p "$remote_dir"
	printf '%s\n' "$@" >"$remote_dir/files"
	"$SCRIPT_DIR/fresh-gate-remote-shard.sh" filter --suite-root "$ARCHIVE_DIR" --files "$remote_dir/files" --shippable "$remote_dir/shippable" --routed "$remote_dir/routed-local" >>"$remote_dir/err" 2>&1; cat "$remote_dir/shippable" >"$remote_dir/files"
	[ "$(awk 'NF { n++ } END { print n + 0 }' "$remote_dir/shippable")" -gt 0 ] || { printf '%s\n' "$@" >"$remote_dir/local-files"; echo "FRESH-GATE: remote leg skipped: every selected file routed locally (outside the candidate declared suite)"; remote_dir=; return 1; }
	remote_repo=${FRESH_GATE_REPO:-$ROOT}
	remote_reason=
	remote_tree=$(git -C "$remote_repo" rev-parse "$COMMIT^{tree}" 2>>"$remote_dir/err") || remote_tree=
	remote_checks=$(PYTHONPATH="$SCRIPT_DIR" python3 -B -m suite-metrics identity --root "$SCRIPT_DIR/.." --scope full 2>>"$remote_dir/err") || remote_checks=
	remote_cache=$(PYTHONPATH="$SCRIPT_DIR" python3 -B -m full-suite-verdict-store timings --repo "$remote_repo" 2>>"$remote_dir/err") || remote_cache=
	if [ -z "$remote_tree" ]; then
		remote_reason="the candidate tree is unreadable"
	elif [ -z "$remote_checks" ]; then
		remote_reason="the judge identity is unreadable"
	elif [ -z "$remote_cache" ]; then
		remote_reason="the shared timing store is unreadable"
	elif ! PYTHONPATH="$SCRIPT_DIR" python3 -B -m full-suite-verdict-store local-required --suite-root "$ARCHIVE_DIR" >"$remote_dir/local-required" 2>>"$remote_dir/err"; then
		remote_reason="the local-required file set is unreadable"
	else
		remote_plan_rc=0
		remote_run_cmd plan --repo "$remote_repo" --commit "$COMMIT" --tree "$remote_tree" --role main --checks "$remote_checks" \
			--files "$remote_dir/files" --local-required "$remote_dir/local-required" --cache-dir "${remote_cache%/*}" \
			--out "$remote_dir" --selection >"$remote_dir/plan.out" 2>&1 || remote_plan_rc=$?
		sed -e 's/^FINDING/FNDG /' -e 's/REFUSED/RFSD/g' -e 's/commit-notes/CMT-NOTES/g' "$remote_dir/plan.out"
		if [ "$remote_plan_rc" -ne 0 ]; then
			remote_reason="no worker is configured, ready and reachable (plan rc=$remote_plan_rc)"
		elif [ ! -s "$remote_dir/remote-files" ]; then
			remote_reason="every selected file is local-required or routed outside the candidate declared suite"
		fi
	fi
	# HEAVYSPLIT1 (ompkit-sdj2m): the remote leg's wall time is recorded separately as well as in the
	# shared seconds file, so the summary can print local_s and remote_s apart.
	remote_seconds=$(($(date +%s) - remote_started))
	echo "$remote_seconds" >>"$WORK/tests.secs"
	if [ -n "$remote_reason" ]; then
		echo "FRESH-GATE: remote-unavailable: $remote_reason; running $remote_total files locally"
		remote_dir=
		return 1
	fi
	printf '%s\n' "$@" >"$remote_dir/selected"
	"$SCRIPT_DIR/fresh-gate-remote-shard.sh" partition --remote-files "$remote_dir/remote-files" --selected "$remote_dir/selected" --local-files "$remote_dir/local-files"
	remote_run_cmd run --out "$remote_dir" --deadline "${FRESH_GATE_REMOTE_DEADLINE_S:-1500}" >"$remote_dir/run.out" 2>&1 &
	remote_pid=$!
	echo "FRESH-GATE: remote: $(awk 'NF { n++ } END { print n + 0 }' "$remote_dir/remote-files") files on Linux workers; this host runs $(awk 'NF { n++ } END { print n + 0 }' "$remote_dir/local-files") (routed locally: $(awk 'NF { n++ } END { print n + 0 }' "$remote_dir/routed-local" 2>/dev/null || echo 0))"
}

# remote_settle: wait for the workers and read their status rows. Sets remote_ok (1 when every shard finished with complete
# evidence), remote_ran, remote_failed and remote_rc (1 when a file failed on a worker).
remote_settle() {
	remote_ok=0
	remote_ran=0
	remote_failed=0
	remote_rc=0
	remote_run_rc=0
	remote_refused=0
	wait "$remote_pid" || remote_run_rc=$?
	remote_pid=
	sed -e 's/^FINDING/FNDG /' -e 's/REFUSED/RFSD/g' -e 's/commit-notes/CMT-NOTES/g' "$remote_dir/run.out"
	if [ "$remote_run_rc" -ne 0 ]; then
		if "$SCRIPT_DIR/fresh-gate-remote-shard.sh" refused --run-out "$remote_dir/run.out"; then
			remote_failed=$(awk 'NF { n++ } END { print n + 0 }' "$remote_dir/remote-files")
			remote_refused=1
			return 0
		fi
		echo "FRESH-GATE: remote-unavailable: the shards did not finish with complete evidence (coordinator rc=$remote_run_rc); running $(awk 'NF { n++ } END { print n + 0 }' "$remote_dir/remote-files") files locally"
		return 0
	fi
	remote_ok=1
	remote_ran=$(awk '$1 == "BUN_RAN" { n += $2 } ($1 == "GREEN" || $1 == "RED") && ($2 == "script-suite" || $2 == "python-suite") { n++ } END { print n + 0 }' "$remote_dir/status")
	remote_failed=$(awk '$1 == "BUN_FAIL" { n += $2 } $1 == "RED" && ($2 == "script-suite" || $2 == "python-suite") { n++ } $1 == "BUN" && $2 != "rc=0" { n++ } END { print n + 0 }' "$remote_dir/status")
	if [ "$remote_failed" -gt 0 ]; then
		remote_rc=1
		echo "FRESH-GATE: remote: $remote_failed failing on Linux workers; their output follows"
		sed -e 's/^FINDING/FNDG /' -e 's/REFUSED/RFSD/g' -e 's/commit-notes/CMT-NOTES/g' "$remote_dir/remote.log"
	fi
	echo "FRESH-GATE: remote: ran=$remote_ran fail=$remote_failed on Linux workers"
}

# remote_fallback: the workers' share did not finish, so this host runs it with the same stages as the local share. Sets
# remote_ran, remote_failed and remote_rc for the whole share; its files join the declared set the rows must cover.
remote_fallback() {
	fb_bun=
	fb_scripts=
	fb_bun_count=0
	fb_script_count=0
	while read -r fb_file; do
		case "$fb_file" in
			*.test.sh | *.py)
				fb_scripts="$fb_scripts $fb_file"
				fb_script_count=$((fb_script_count + 1))
				;;
			*)
				fb_bun="$fb_bun $fb_file"
				fb_bun_count=$((fb_bun_count + 1))
				;;
		esac
		printf '%s\n' "$fb_file" >>"$metric_declared"
	done <"$remote_dir/remote-files"
	remote_ran=0
	remote_failed=0
	remote_rc=0
	fb_k=$(test_workers)
	fb_pid=
	fb_script_rc=0
	# Stage records are named by runner and index, so the fallback's own records dir keeps them from replacing the local share's.
	fb_records="$WORK/file-metrics-fallback"
	mkdir -p "$fb_records"
	if [ "$fb_bun_count" -gt 0 ]; then
		mkdir -p "$ARCHIVE_DIR/var/agent-tmp"
		fb_bun_workers=$fb_k
		[ "$fb_bun_workers" -le "$fb_bun_count" ] || fb_bun_workers=$fb_bun_count
		# shellcheck disable=SC2086
		(
			cd "$ARCHIVE_DIR"
			heavy_step tests-remote-fallback env TMPDIR="$ARCHIVE_DIR/var/agent-tmp" BUN_CONFIG_FILE="$ARCHIVE_DIR/bunfig.toml" OMP_KIT_TEST_WORKERS="$fb_bun_workers" \
				python3 "$SCRIPT_DIR/suite-metrics.py" stage --runner bun --records "$fb_records" \
				--cwd "$ARCHIVE_DIR" --tree "$metric_tree" --summary "$WORK/bun-fallback.stage" \
				--bun-config "$ARCHIVE_DIR/bunfig.toml" --workers "$fb_bun_workers" --deadline 3600 $fb_bun
		) >"$WORK/fallback-bun.out" 2>&1 &
		fb_pid=$!
	fi
	if [ "$fb_script_count" -gt 0 ]; then
		mkdir -p "$ARCHIVE_DIR/var/agent-tmp"
		fb_script_workers=$fb_k
		[ "$fb_script_workers" -le "$fb_script_count" ] || fb_script_workers=$fb_script_count
		# shellcheck disable=SC2086
		(
			cd "$ARCHIVE_DIR"
			heavy_step script-tests-remote-fallback env TMPDIR="$ARCHIVE_DIR/var/agent-tmp" OMP_KIT_TEST_WORKERS=1 \
				python3 "$SCRIPT_DIR/suite-metrics.py" stage --runner scripts --records "$fb_records" \
				--cwd "$ARCHIVE_DIR" --tree "$metric_tree" --summary "$WORK/scripts-fallback.stage" \
				--workers "$fb_script_workers" --deadline 3600 $fb_scripts
		) >"$WORK/fallback-scripts.out" 2>&1 || fb_script_rc=$?
		sed -e 's/^FINDING/FNDG /' -e 's/REFUSED/RFSD/g' -e 's/commit-notes/CMT-NOTES/g' "$WORK/fallback-scripts.out"
	fi
	if [ -n "$fb_pid" ]; then
		wait "$fb_pid" || remote_rc=$?
		sed -e 's/^FINDING/FNDG /' -e 's/REFUSED/RFSD/g' -e 's/commit-notes/CMT-NOTES/g' "$WORK/fallback-bun.out"
	fi
	[ "$remote_rc" -ne 0 ] || remote_rc=$fb_script_rc
	for fb_record in "$fb_records"/*.json; do
		[ -f "$fb_record" ] || continue
		cp "$fb_record" "$metric_dir/fallback-${fb_record##*/}"
	done
	fb_bun_ran=0
	if [ -f "$WORK/bun-fallback.stage" ]; then
		fb_bun_ran=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["test_count"])' "$WORK/bun-fallback.stage")
		remote_failed=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["test_failures"])' "$WORK/bun-fallback.stage")
	fi
	fb_script_ran=0
	if [ -f "$WORK/scripts-fallback.stage" ]; then
		fb_script_ran=$(python3 -c 'import json,sys; print(len(json.load(open(sys.argv[1]))["files"]))' "$WORK/scripts-fallback.stage")
	fi
	remote_ran=$((fb_bun_ran + fb_script_ran))
	if [ "$fb_bun_count" -gt 0 ] && [ "$fb_bun_ran" -eq 0 ]; then
		# Do not replace a failed Bun stage's status or report a RED before its rows distinguish no tests from a crash.
		[ "$remote_rc" -ne 0 ] || remote_rc=1
	fi
}

# remote_merge: fold the workers' rows into this host's rows and declared list (full-suite-remote.py merge), then name
# where every file ran in each row's "executor" (local | remote:<worker>) for the ledger.
remote_merge() {
	if [ "$remote_ok" = 1 ]; then
		remote_run_cmd merge --out "$remote_dir" --rows "$metric_rows" --declared "$metric_declared" || {
			echo "FRESH-GATE: RED: the workers' rows could not be merged with this host's rows" >&2
			return 1
		}
	fi
	ROWS="$metric_rows" python3 - <<'PYEOF'
import json, os
path = os.environ["ROWS"]
try:
    with open(path) as handle:
        rows = json.load(handle)
except (OSError, ValueError):
    raise SystemExit(0)
for row in rows:
    row["executor"] = "remote:" + str(row.get("worker")) if row.get("origin") == "remote" else "local"
temporary = path + ".executor"
with open(temporary, "w") as handle:
    json.dump(rows, handle, sort_keys=True)
os.replace(temporary, path)
PYEOF
}
# FRESHREMOTE1 end

# BASERED1 (ompkit-mcbyb): refuse a push only for an affected test the CANDIDATE turned red. One suite
# already red on main (RELEASE_ROLE_DRIFT: tests/cli/release-verdict-reuse.test.sh fails 4 pass / 10 fail
# identically at the unmodified tip, because br is not on the qualification PATH) is selected as affected
# for every candidate whose graph reaches it, so the push died for a cause the candidate did not create.
# $1 is the newline list of failing paths; scripts/base-red.ts re-runs each on an exact base export.
# Sets gate_base_red_named/turned/unknown and returns 0 only when every failing test is red at base.
# TURNED_RED and BASE_UNKNOWN refuse: a base the gate could not read is never an excuse.
base_red_excuse() {
	gate_base_red_named=
	gate_base_red_turned=
	gate_base_red_unknown=
	if [ -z "${BASE:-}" ]; then
		echo "FRESH-GATE: base-red: no base commit names what the candidate started from" >&2
		return 1
	fi
	if [ -z "${FRESH_GATE_REPO:-}" ]; then
		echo "FRESH-GATE: base-red: no repository names the base objects, so the base cannot be evaluated" >&2
		return 1
	fi
	if [ ! -f "$SCRIPT_DIR/base-red.ts" ]; then
		echo "FRESH-GATE: base-red: scripts/base-red.ts is missing beside the runner; the base cannot be evaluated" >&2
		return 1
	fi
	mkdir -p "$WORK/base-red" || return 1
	printf '%s\n' "$1" >"$WORK/base-red/failing" || return 1
	base_red_out="$WORK/base-red/result.txt"
	# base-red.ts judges the export itself and prints one verdict per failing test; its exit status is 0
	# only for ALLOW, and the summary line restates the verdict for the branch in the caller.
	base_red_candidate_args=; [ ! -s "${metric_rows:-}" ] || base_red_candidate_args="--candidate-rows $metric_rows"
	# shellcheck disable=SC2086
	(cd "$WORK/base-red" && bun run --no-env-file --config=/dev/null "$SCRIPT_DIR/base-red.ts" \
		--repo "${FRESH_GATE_REPO:-$ROOT}" --base "$BASE" --work-dir "$WORK/base-red" \
		--failing-file "$WORK/base-red/failing" $base_red_candidate_args) >"$base_red_out" 2>&1 || :
	cat "$base_red_out"
	gate_base_red_named=$(awk '$1 == "BASE_RED" { print $2 }' "$base_red_out")
	gate_base_red_turned=$(awk '$1 == "TURNED_RED" { print $2 }' "$base_red_out")
	gate_base_red_unknown=$(awk '$1 == "BASE_UNKNOWN" { print $2 }' "$base_red_out")
	base_red_verdict=$(awk '$1 == "BASERED-SUMMARY" { for (i = 2; i <= NF; i++) if ($i ~ /^verdict=/) { sub(/^verdict=/, "", $i); print $i } }' "$base_red_out")
	[ "$base_red_verdict" = ALLOW ]
}

# TESTTIER1 (ompkit-88zln): an untouched tier2 file is named and queued for the release batch instead of running in
# this per-push gate, so the gate stops paying for the heaviest measured files; tier0, every changed file and any
# tier1 file stay in the selection (remote_select ships tier1 where a worker can take it). scripts/test-tiers.json is
# regenerated from a main-role verdict record by `bun scripts/test-tiers.ts regenerate`, never edited by hand.
# FRESH_GATE_TIERS=0 restores the untiered selection; a table that cannot be read says so and runs the full selection.
tier_gate() {
	[ "${FRESH_GATE_TIERS:-1}" = 1 ] || return 1
	[ -s "$SCRIPT_DIR/test-tiers.json" ] || return 1
	printf '%s\n' "$@" >"$WORK/tier-selected"
	# shellcheck disable=SC2086
	printf '%s\n' ${CHANGED:-} >"$WORK/tier-changed"
	# Only the heavy list is read back: the gate keeps tier0, every changed file and the tier1 files (remote_select
	# ships those), so its kept set is the original selection minus these names. Writing tier-local as well would
	# suggest the caller runs the module's local list, which drops tier1 and would shrink coverage silently.
	if ! bun run --no-env-file --config=/dev/null "$SCRIPT_DIR/test-tiers.ts" select \
		--files "$WORK/tier-selected" --changed "$WORK/tier-changed" --table "$SCRIPT_DIR/test-tiers.json" \
		--out-heavy "$WORK/tier-heavy" >"$WORK/tier-selection.json" 2>"$WORK/tier-lines"; then
		cat "$WORK/tier-lines" >&2
		echo "FRESH-GATE: TIER-GATE: selection unavailable; running the full selection" >&2
		return 1
	fi
	cat "$WORK/tier-lines" >&2
	[ -s "$WORK/tier-heavy" ] || return 1
	tier_heavy_names=" $(tr '\n' ' ' <"$WORK/tier-heavy") "
	: >"$WORK/tier-kept"
	for tier_name in "$@"; do
		case "$tier_heavy_names" in
			*" $tier_name "*) ;;
			*) printf '%s\n' "$tier_name" >>"$WORK/tier-kept" ;;
		esac
	done
	# shellcheck disable=SC2046
	set -- $(cat "$WORK/tier-kept")
}

# run_affected_tests TEST...: run every selected test to completion on the exact-commit export, or
# refuse. Nothing defers to CI: the old per-suite 25 s budget and --no-wait admission (heavy's
# default sbh observer) turned every push on this host into a GREEN gate that ran 0 tests
# (2026-10-19: "disk low: sbh check --need 10G reports pressure" with 108 GB free). Below the hard
# physical floor the gate refuses with a typed reason (scripts/gate-disk-floor.ts); above it heavy
# admits on statfs (SAVEFIRST1), waits for a slot instead of skipping, and runs the suite at nice 10.
run_affected_tests() {
	(cd "$ARCHIVE_DIR" && bun run --no-env-file --config=/dev/null "$SCRIPT_DIR/gate-disk-floor.ts" "$ARCHIVE_DIR") || return $?
	# TESTTIER1 (ompkit-88zln): the tier filter runs before the counts are captured, so files, focused_selection,
	# record_run and the VERDICT TESTED line describe exactly what this gate offered to run. An untouched tier2 file
	# is named and queued below; it is never counted as selected or ran, and never reaches FRESH_GATE_PASSED_OUT.
	if tier_gate "$@"; then
		# shellcheck disable=SC2046
		set -- $(cat "$WORK/tier-kept")
	fi
	files=$#
	# NODOUBLEPASS1 (ompkit-bp50d): the exact selection, kept for the focused-passed report below.
	focused_selection="$*"
	# FRESHREMOTE1: the files that are not local-required run on the Linux workers while this host runs the rest.
	remote_dir=
	remote_pid=
	remote_tried=0
	remote_ok=0
	remote_ran=0
	remote_failed=0
	remote_rc=0
	remote_refused=0
	# remote_fallback sets these when the workers' share ran here; the budget below counts that share too.
	fb_bun_count=0
	fb_script_count=0
	fb_bun_workers=0
	fb_script_workers=0
	# A selection that runs wholly on workers starts no local heavy step, which is what creates this file.
	: >>"$WORK/queued.secs"
	if [ "${ARCHIVE_SUPPLIED:-1}" = 0 ] && remote_select "$@"; then
		# shellcheck disable=SC2046
		set -- $(cat "$remote_dir/local-files")
	fi
	tests_out="$WORK/tests.out"
	scripts_out="$WORK/scripts.out"
	: >"$tests_out"
	: >"$scripts_out"
	metric_dir="$WORK/file-metrics"
	metric_rows="$WORK/file-metrics.json"
	metric_declared="$WORK/file-metrics.declared"
	mkdir -p "$metric_dir"
	# A gate may judge more than one focused selection in the same owned WORK.
	# Retain no outcome from an earlier selection as evidence for this one.
	rm -f "$metric_dir"/*.json "$metric_dir"/*.log "$metric_dir"/*.timings \
		"$WORK/bun-metrics.stage" "$WORK/scripts-metrics.stage" "$metric_rows" \
		"$WORK/bun-fallback.stage" "$WORK/scripts-fallback.stage" "$WORK/fallback-bun.out" "$WORK/fallback-scripts.out"
	for metric_path in "$@"; do printf '%s\n' "$metric_path"; done >"$metric_declared"
	# An archive's empty .git is not the repository supplying the candidate objects.
	metric_tree=$(git -C "${FRESH_GATE_REPO:-$ROOT}" rev-parse "$COMMIT^{tree}") || return 1
	metric_started_ms=$(python3 -c 'import time; print(time.time_ns() // 1000000)')
	metric_load_start=$(python3 -c 'import os,json; print(json.dumps(os.getloadavg()))')
	# bun reads a bare argument as a name filter; ./PATH names the file. Shell and python suites run
	# as CI runs them (`sh FILE`, `python3 FILE`).
	bun_files=0
	workers=0
	bun_workers=0
	script_workers=0
	script_count=0
	script_files=
	for test_file in "$@"; do
		case "$test_file" in
			*.test.sh|*.py) script_files="$script_files $test_file" ;;
			*) set -- "$@" "$test_file"; bun_files=$((bun_files + 1)) ;;
		esac
		shift
	done
	tests_started=$(date +%s)
	queued_before=0
	[ -f "$WORK/queued.secs" ] && queued_before=$(awk '{ s += $1 } END { printf "%d", s }' "$WORK/queued.secs")
	tests_rc=0
	# GATEUNJUDGED1 (ompkit-loosx): a non-zero exit that names no failing test is UNJUDGED, never RED on the change.
	# Three false reds on 2026-12-09 refused good candidates with "RED: affected tests did not pass (exit 1)" and no
	# failing test named, and the same commit reran GREEN. Every assignment below that can set tests_rc records the
	# sub-step it came from (tests_step) and leaves the producer evidence a killed or crashed file is named from.
	tests_step=
	rm -f "$WORK/tests-outcome"
	# GATESPEED1 (ompkit-774u.71): bun files and shell/python suites run at the same time, and the
	# scripts on the same K workers as bun instead of one at a time. Measured 2026-10-31: a scripts
	# push ran 12 shell suites serially after the bun stage; the full suite already runs 5 shell
	# suites at once (FULLSUITEPAR1) on this machine.
	bun_pid=""
	k_workers=$(test_workers)
	if [ "$bun_files" -gt 0 ]; then
		mkdir -p "$ARCHIVE_DIR/var/agent-tmp"
		workers=$k_workers
		[ "$workers" -le "$bun_files" ] || workers=$bun_files
		bun_workers=$workers
		echo "affected bun tests: files=$bun_files workers=$bun_workers"
		(
			cd "$ARCHIVE_DIR"
			heavy_step tests env TMPDIR="$ARCHIVE_DIR/var/agent-tmp" BUN_CONFIG_FILE="$ARCHIVE_DIR/bunfig.toml" OMP_KIT_TEST_WORKERS="$bun_workers" \
				python3 "$SCRIPT_DIR/suite-metrics.py" stage --runner bun --records "$metric_dir" \
				--cwd "$ARCHIVE_DIR" --tree "$metric_tree" --summary "$WORK/bun-metrics.stage" \
				--bun-config "$ARCHIVE_DIR/bunfig.toml" --workers "$bun_workers" --deadline 3600 "$@"
		) >"$tests_out" 2>&1 &
		bun_pid=$!
	fi
	if [ -n "$script_files" ]; then
		mkdir -p "$ARCHIVE_DIR/var/agent-tmp"
		script_rc=0
		# shellcheck disable=SC2086
		script_count=$(printf '%s\n' $script_files | grep -c .)
		script_workers=$k_workers
		[ "$script_workers" -le "$script_count" ] || script_workers=$script_count
		# shellcheck disable=SC2086
		(
			cd "$ARCHIVE_DIR"
			heavy_step script-tests env TMPDIR="$ARCHIVE_DIR/var/agent-tmp" OMP_KIT_TEST_WORKERS=1 \
				python3 "$SCRIPT_DIR/suite-metrics.py" stage --runner scripts --records "$metric_dir" \
				--cwd "$ARCHIVE_DIR" --tree "$metric_tree" --summary "$WORK/scripts-metrics.stage" \
				--workers "$script_workers" --deadline 3600 $script_files
		) >"$scripts_out" 2>&1 || script_rc=$?
	fi
	# GATEATTR1 (ompkit-t7y0r): a suite or worker prints into this stream, and a line beginning
	# `FINDING<TAB>` from a suite was parsed by the consumer as the candidate's own finding - a green
	# candidate was refused for a bead id that lives only in a test fixture (`Bead: fixture-314`,
	# measured 2026-12-09). Every echoed producer stream marks that token, so the producer stays
	# visible and can never be attributed to the gate.
	if [ -n "$bun_pid" ]; then
		wait "$bun_pid" || { tests_rc=$?; tests_step="tests"; }
		sed -e 's/^FINDING/FNDG /' -e 's/REFUSED/RFSD/g' -e 's/commit-notes/CMT-NOTES/g' "$tests_out"
	fi
	if [ -n "$script_files" ]; then
		sed -e 's/^FINDING/FNDG /' -e 's/REFUSED/RFSD/g' -e 's/commit-notes/CMT-NOTES/g' "$scripts_out"
		if [ "$tests_rc" -eq 0 ] && [ "$script_rc" -ne 0 ]; then tests_rc=$script_rc; tests_step="script-tests"; fi
	fi
	if [ -n "$remote_pid" ]; then
		remote_settle
		# GATEUNJUDGED1: which leg set the exit code decides the verdict word, so the step is recorded with it.
		if [ "${remote_refused:-0}" = 1 ]; then tests_rc=1; tests_step="remote-refused"
		elif [ "$remote_ok" != 1 ]; then remote_fallback; fi
		if [ "$tests_rc" -eq 0 ] && [ "$remote_rc" -ne 0 ]; then
			tests_rc=$remote_rc
			if [ "$remote_ok" = 1 ]; then tests_step="remote-shards"; else tests_step="remote-fallback"; fi
		fi
	fi
	queued_after=$(awk '{ s += $1 } END { printf "%d", s }' "$WORK/queued.secs")
	echo "$(($(date +%s) - tests_started - (queued_after - queued_before)))" >>"$WORK/tests.secs"
	# bun's summary: " N pass", " N fail", "Ran N test(s) across M file(s)." A bun selection that ran
	# no test is not a pass, whatever its exit status. Each shell or python suite counts as one run.
	bun_ran=0; failed=0; script_ran=0
	if [ -f "$WORK/bun-metrics.stage" ]; then
		bun_ran=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["test_count"])' "$WORK/bun-metrics.stage")
		failed=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["test_failures"])' "$WORK/bun-metrics.stage")
	fi
	if [ -f "$WORK/scripts-metrics.stage" ]; then
		script_ran=$(python3 -c 'import json,sys; print(len(json.load(open(sys.argv[1]))["files"]))' "$WORK/scripts-metrics.stage")
	fi
	ran=$((bun_ran + script_ran + remote_ran))
	failed=$((failed + remote_failed))
	timing_repo=${FRESH_GATE_REPO:-$ROOT}
	timing_tables=$(python3 "$SCRIPT_DIR/full-suite-verdict-store.py" timings --repo "$timing_repo") || {
		fail "cannot resolve the shared full-suite timing store"
		return 1
	}
	if [ ! -s "$metric_declared" ]; then
		# FRESHREMOTE1: every selected file ran on a worker; its rows join below.
		printf '[]\n' >"$metric_rows"
	else
	# The unchanged collect call stays at its own indentation (the pysafe ratchet fingerprints its text).
	if ! python3 "$SCRIPT_DIR/suite-metrics.py" collect --records "$metric_dir" \
		--declared "$metric_declared" --output "$metric_rows" --csv "$WORK/file-metrics.csv" \
		--cwd "$ARCHIVE_DIR" --tables-dir "$timing_tables"; then
		[ "$tests_rc" -ne 0 ] || { tests_rc=1; tests_step="file-metrics-collect"; }
	fi
	fi
	# FLAKEQUAR1 (ompkit-g8gu3): rc 1 is the ordinary test-failure status. Failing local rows that are all quarantined
	# (tests/flake-quarantine.json: owner bead + store evidence, validated by the store) do not fail the gate, and each is
	# named. A failing worker row, any row outside the list, a refused row or an incomplete row set stays RED.
	: >"$WORK/quarantined-files"
	if [ "$tests_rc" -eq 1 ] && [ -s "$metric_declared" ] && [ "${remote_refused:-0}" != 1 ] && { [ "${remote_ok:-0}" != 1 ] || [ "${remote_failed:-0}" -eq 0 ]; }; then
		quarantine_logs=
		for quarantine_log in "$tests_out" "$WORK/fallback-bun.out"; do
			[ ! -f "$quarantine_log" ] || quarantine_logs="$quarantine_logs --log $quarantine_log"
		done
		# shellcheck disable=SC2086
		if quarantined=$(cd "$SCRIPT_DIR" && python3 ./full-suite-verdict-store.py quarantine-excuse --repo "$timing_repo" \
			--rows "$metric_rows" --declared "$metric_declared" --judge-root "$SCRIPT_DIR/.." $quarantine_logs); then
			printf '%s\n' "$quarantined"
			printf '%s\n' "$quarantined" | awk '$1 == "QUARANTINED" { print $2 }' >"$WORK/quarantined-files"
			tests_rc=0
		fi
	fi
	# FRESHLOAD1: the budget and the load step both read this list; a run whose files all ran on workers skips the budget.
	printf '%s\n' "$CHANGED" >"$WORK/budget-changed-files"
	if [ "$tests_rc" -eq 0 ] && [ -s "$metric_declared" ]; then
		budget_workers=$((${bun_workers:-0} + ${script_workers:-0}))
		budget_bun_files=$bun_files
		budget_script_files=$script_count
		if [ "$remote_ok" != 1 ] && [ "$remote_tried" = 1 ]; then
			# FRESHREMOTE1: a share that fell back to this host is local work with its own widths; an empty local share must not leave 0 workers.
			budget_bun_files=$((bun_files + fb_bun_count))
			budget_script_files=$((script_count + fb_script_count))
			budget_workers=$(((bun_workers > fb_bun_workers ? bun_workers : fb_bun_workers) + (script_workers > fb_script_workers ? script_workers : fb_script_workers)))
		fi
		budget_default_k=$(test_workers --default)
		budget_default_bun=$budget_bun_files
		[ "$budget_default_bun" -le "$budget_default_k" ] || budget_default_bun=$budget_default_k
		budget_default_scripts=$budget_script_files
		[ "$budget_default_scripts" -le "$budget_default_k" ] || budget_default_scripts=$budget_default_k
		budget_default_workers=$((budget_default_bun + budget_default_scripts))
		budget_rc=0
		bun run --no-env-file --config=/dev/null "$SCRIPT_DIR/test-budget.ts" \
			--repo "$SCRIPT_DIR/.." --enforce "$metric_rows" --changed-files "$WORK/budget-changed-files" --workers "$budget_workers" --default-workers "$budget_default_workers" --annotate-records --json || budget_rc=$?
		if [ "$budget_rc" -eq 75 ]; then
			echo "FRESH-GATE: file budget NOT_CALIBRATED (busy machine or non-default widths); no budget PASS credit; other gates continue"
		else
			tests_rc=$budget_rc
			[ "$budget_rc" -eq 0 ] || tests_step="file-budget"
		fi
	fi
	if [ "$remote_tried" = 1 ]; then
		remote_merge || [ "$tests_rc" -ne 0 ] || { tests_rc=1; tests_step="remote-merge"; }
	fi
	load_selection=
	for load_file in $focused_selection; do
		if printf '%s\n' "$CHANGED" | grep -Fxq "$load_file"; then
			load_selection="$load_selection $load_file"
		fi
	done
	if [ "$tests_rc" -eq 0 ] && [ -n "$load_selection" ]; then
		load_started=$(date +%s)
		# A selection that ran wholly on workers made no scratch root here; the load copies need it.
		mkdir -p "$ARCHIVE_DIR/var/agent-tmp"
		load_queued_before=$(awk '{ s += $1 } END { printf "%d", s }' "$WORK/queued.secs")
		# LOADGATE1: only added/changed files get a second, concurrent K-copy wave.
		# Keep its records separate: load copies are not reusable focused-file timings.
		# shellcheck disable=SC2086
		heavy_step load-tests python3 "$SCRIPT_DIR/suite-metrics.py" load \
			--cwd "$ARCHIVE_DIR" --tree "$metric_tree" --records "$WORK/load-metrics-$(date +%s)-$$" \
			--policy-root "$SCRIPT_DIR/.." --changed-files "$WORK/budget-changed-files" $load_selection \
			>"$WORK/load-tests.out" 2>&1 || { tests_rc=$?; tests_step="load-tests"; cp "$WORK/load-tests.out" "$WORK/load-tests.failure.log" 2>/dev/null || :; }
		sed -e 's/^FINDING/FNDG /' -e 's/REFUSED/RFSD/g' -e 's/commit-notes/CMT-NOTES/g' "$WORK/load-tests.out"
		load_queued_after=$(awk '{ s += $1 } END { printf "%d", s }' "$WORK/queued.secs")
		echo "$(($(date +%s) - load_started - (load_queued_after - load_queued_before)))" >>"$WORK/tests.secs"
	fi
	# HEAVYSPLIT1 (ompkit-sdj2m): every gate says how much of its own cost was the declared heavy tier,
	# so a reader can see the split without opening a timing table. Reporting only: the selection change
	# is a separate step, because a wrong exclusion silently skips a suite and this line cannot lie about
	# a duration. The list is `.omp/heavy-suites.txt`: path<TAB>measured seconds<TAB>reason.
	elapsed_total=$(awk '{ s += $1 } END { printf "%d", s }' "$WORK/tests.secs")
	[ -n "${remote_seconds:-}" ] || remote_seconds=0
	local_s=$((elapsed_total - remote_seconds))
	[ "$local_s" -ge 0 ] || local_s=0
	heavy_n=0; heavy_share=NA
	heavy_list=${FRESH_GATE_HEAVY_LIST:-$ROOT/.omp/heavy-suites.txt}
	if [ -f "$heavy_list" ]; then
		# path<TAB>seconds<TAB>reason, comments allowed; a line without a second field is not a declaration.
		awk -F"	" '$1 !~ /^#/ && NF >= 2 { printf "%s\t%s\n", $1, $2 }' "$heavy_list" >"$WORK/heavy-paths"
		heavy_n=$(awk -F, 'NR == FNR { split($0, p, "\t"); h[p[1]] = 1; next } FNR > 1 { f = $2; sub(/\r$/, "", f); if (f in h) n++ } END { print n + 0 }' "$WORK/heavy-paths" "$WORK/file-metrics.csv" 2>/dev/null)
		# The share comes from THIS run's per-file rows, never from the list's measured seconds: the list's
		# numbers came from a different selection, and dividing one by the other gave 170% in a fixture.
		# A number that can never exceed 100 is the only kind worth printing.
		heavy_share=$(awk -F, 'NR == FNR { split($0, p, "\t"); h[p[1]] = 1; next } FNR > 1 { f = $2; sub(/\r$/, "", f); if (f in h) hs += $3 + 0; ts += $3 + 0 } END { if (ts > 0) printf "%d", 100 * hs / ts; else printf "NA" }' "$WORK/heavy-paths" "$WORK/file-metrics.csv" 2>/dev/null)
		[ -n "$heavy_share" ] || heavy_share=NA
	fi
	# HEAVYSPLIT1 (ompkit-sdj2m): the local cost is a line every run, not a number to look up. Fatal only
	# with FRESH_GATE_LOCAL_BUDGET_STRICT=1, because the heavy tier is local today for a real reason
	# (ompkit-ltawi: eight companion suites fail on Ubuntu 24.04) and a strict budget before that fix would
	# refuse every land. The warning names the top three contributors, so the cost is attributable from the
	# gate's own output rather than from a timing table someone has to open.
	local_budget=${FRESH_GATE_LOCAL_BUDGET_S:-120}
	if [ "$local_s" -gt "$local_budget" ]; then
		local_top=$(awk -F, 'FNR > 1 { f = $2; sub(/\r$/, "", f); print int($3 + 0) "\t" f }' "$WORK/file-metrics.csv" 2>/dev/null | sort -rn | head -3 | awk -F"	" '{ printf "%s(%ss) ", $2, $1 }')
		printf 'FRESH-GATE: local-budget local_s=%s budget=%ss strict=%s top=%s\n' "$local_s" "$local_budget" "${FRESH_GATE_LOCAL_BUDGET_STRICT:-0}" "${local_top:-none}" >&2
		if [ "${FRESH_GATE_LOCAL_BUDGET_STRICT:-0}" = 1 ]; then
			tests_rc=1
			tests_step=local-budget
		fi
	fi
	# A complete shell/Python row is one failure, even if Bun reported zero.
	# Validated remote script rows already contributed to remote_failed.
	producer_detail=
	if [ "$tests_rc" -ne 0 ] && [ -s "$metric_rows" ]; then
		producer_summary=$(python3 -c '
import json, sys
limit = 16 << 20
with open(sys.argv[1], "rb") as handle:
    payload = handle.read(limit + 1)
if len(payload) > limit:
    raise SystemExit("fresh gate: producer metrics exceeded 16 MiB")
rows = json.loads(payload)
bad = [row for row in rows if row.get("complete") is True and type(row.get("rc")) is int and row["rc"] != 0]
local_scripts = sum(row["runner"] in ("sh", "python3") and row.get("origin") != "remote" for row in bad)
paths = sorted({row["path"] for row in bad})
print(local_scripts, json.dumps(paths, separators=(",", ":")))
' "$metric_rows") && {
			failed=$((failed + ${producer_summary%% *}))
			producer_detail=" producers_failed=${producer_summary#* }"
		}
	fi
	# BASERED1: producer_summary carries the failing file paths (the complete rows with a non-zero status).
	# Each is re-run on an exact base export; the push is excused only when every one is already red there.
	if [ "$tests_rc" -ne 0 ] && [ -n "${producer_summary:-}" ]; then
		failing_paths=$(python3 -c 'import json, sys; print("\n".join(json.loads(sys.argv[1])))' "${producer_summary#* }") || failing_paths=
		if [ -n "$failing_paths" ] && base_red_excuse "$failing_paths"; then
			for base_red_file in $gate_base_red_named; do
				echo "FRESH-GATE: BASE_RED $base_red_file $(awk -v path="$base_red_file" '$1 == "BASE_RED" && $2 == path { print $3, $4 }' "$base_red_out"): already red at base ${BASE:-unknown}; it does not refuse this push"
			done
			tests_rc=0; tests_step=base_red
		else
			for base_red_file in ${gate_base_red_turned:-}; do
				echo "FRESH-GATE: REFUSED reason=TURNED_RED $base_red_file $(awk -v path="$base_red_file" '$1 == "TURNED_RED" && $2 == path { print $3, $4 }' "$base_red_out"): green at the base, red now" >&2
			done
			for base_red_file in ${gate_base_red_unknown:-}; do
				echo "FRESH-GATE: BASE_UNKNOWN $base_red_file: the base cannot be evaluated, so this push is refused" >&2
			done
		fi
	fi
	printf '%s\n' "affected tests: files=$files ran=$ran fail=${failed:-0} rc=$tests_rc elapsed_s=$elapsed_total local_s=$local_s remote_s=$remote_seconds heavy_n=$heavy_n heavy_share=$heavy_share$producer_detail"
	record_run "$ran" "$files" "$tests_rc"
	if [ "$tests_rc" -ne 0 ]; then
		# Keep full producer logs above and the original rc below. Only a runtime
		# diagnostic (not a numbered source excerpt mentioning the marker) adds context.
		python3 - "$tests_out" "$scripts_out" <<'PYEOF' || printf 'FRESH-GATE: RED: timeout-context reader failed; preserving producer_rc=%s\n' "$tests_rc" >&2
import json, math, re, sys
for path in sys.argv[1:]:
    with open(path) as handle:
        for line in handle:
            line = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", line).strip()
            payload = line.removeprefix("error: ")
            if not payload.startswith("TIMEOUT_UNDER_LOAD "):
                continue
            fields = dict(token.split("=", 1) for token in payload.partition(" stderr=")[0].split() if "=" in token)
            try:
                loadavg = float(fields["loadavg"])
                workers = json.loads(fields["workers"])
                if isinstance(workers, str):
                    workers = int(workers)
            except (KeyError, TypeError, ValueError):
                continue
            if math.isfinite(loadavg) and loadavg >= 0 and type(workers) is int and workers > 0:
                print("FRESH-GATE: RED: " + payload, file=sys.stderr)
PYEOF
		# GATEUNJUDGED1 (ompkit-loosx): an exit that names no failing test judged nothing, so it is UNJUDGED and never
		# RED on the change. The reader above keeps printing the runtime timeouts it can name; this one files the
		# verdict for the rest: NAMED when a producer names a failing file, else UNJUDGED with the step, the file that
		# did not complete and its signal, in $WORK/tests-outcome. A missing verdict file stays NAMED, so a reader
		# failure keeps today's RED rather than swallowing a real failure.
		verdict_logs=
		[ "$tests_step" != "load-tests" ] || verdict_logs="$WORK/load-tests.out"
		for verdict_log in "$WORK/fallback-bun.out" "$WORK/fallback-scripts.out" "$remote_dir/run.out"; do
			[ -f "$verdict_log" ] && verdict_logs="$verdict_logs $verdict_log"
		done
		# shellcheck disable=SC2086
		OUTCOME="$WORK/tests-outcome" STAGES="$WORK" ROWS="${metric_rows:-}" STEP="${tests_step:-focused}" \
			RC="$tests_rc" REMOTE_FAILED="${remote_failed:-0}" FALLBACK_BUN_COUNT="$fb_bun_count" \
			python3 - "$tests_out" "$scripts_out" $verdict_logs <<'PYEOF'
import json, math, os, re, sys
from pathlib import Path

stages = Path(os.environ["STAGES"])
# The summary each stage writes, and the sub-step whose exit code it explains.
SUMMARIES = (
    ("bun-metrics.stage", "tests"),
    ("bun-fallback.stage", "tests-remote-fallback"),
    ("scripts-metrics.stage", "script-tests"),
    ("scripts-fallback.stage", "script-tests-remote-fallback"),
)
named = False
load_failure = ""
crashed = []


def signal_of(rc, row):
    if row.get("killed"):
        return "killed"
    if row.get("timed_out"):
        return "timeout"
    if isinstance(rc, int) and rc < 0:
        return "signal:" + str(-rc)
    if isinstance(rc, int) and rc > 128:
        return "signal:" + str(rc - 128)
    if rc == 125:
        return "exit:125-incomplete"
    return "exit:" + str(rc)


def consider(row, step):
    """A file's own failure names it; anything else is a crash the UNJUDGED line must name itself."""
    global named
    if not isinstance(row, dict):
        return
    path = str(row.get("path") or "none")
    rc = row.get("rc")
    if int(row.get("test_failures") or 0) > 0:
        named = True
        return
    if type(rc) is not int:
        crashed.append((step, path, "no-exit-code"))
        return
    if rc == 0:
        return
    if row.get("killed") or row.get("timed_out") or row.get("complete") is False or rc == 125 or rc < 0 or rc > 128:
        crashed.append((step, path, signal_of(rc, row)))
        return
    if row.get("runner") == "bun" and int(row.get("test_count") or 0) == 0:
        # A bun file with no test summary never failed a test: it did not run, or it crashed before naming one.
        crashed.append((step, path, signal_of(rc, row)))
        return
    named = True


for path in sys.argv[1:]:
    try:
        handle = open(path)
    except OSError:
        continue
    with handle:
        for line in handle:
            line = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", line).strip()
            load_prefix = "FRESH-GATE: RED: LOADGATE1 file="
            if path == str(stages / "load-tests.out") and line.startswith(load_prefix):
                load_failure = line.removeprefix(load_prefix).partition(" ")[0]
                named = bool(load_failure) or named
            if "(fail)" in line:
                named = True
            if "heavy refused admission for" in line:
                # The gate names the step and heavy's own reason: a machine condition, not an unnamed test exit.
                named = True
            payload = line.removeprefix("error: ")
            if not payload.startswith("TIMEOUT_UNDER_LOAD "):
                continue
            fields = dict(token.split("=", 1) for token in payload.partition(" stderr=")[0].split() if "=" in token)
            try:
                loadavg = float(fields["loadavg"])
                workers = json.loads(fields["workers"])
                if isinstance(workers, str):
                    workers = int(workers)
            except (KeyError, TypeError, ValueError):
                continue
            if math.isfinite(loadavg) and loadavg >= 0 and type(workers) is int and workers > 0:
                # The runtime timeout the suite itself reported is a named cause, not an unnamed exit.
                named = True

for name, step in SUMMARIES:
    summary = stages / name
    if not summary.is_file():
        continue
    try:
        value = json.loads(summary.read_text())
    except (OSError, ValueError):
        continue
    if not isinstance(value, dict):
        continue
    if int(value.get("test_failures") or 0) > 0:
        named = True
    files = value.get("files") or []
    if name == "bun-fallback.stage" and not value.get("test_count"):
        # A completed selection with no tests is a RED, but zero tests after a killed or missing child isn't.
        expected = int(os.environ["FALLBACK_BUN_COUNT"])
        if expected > 0 and len(files) == expected and all(
            isinstance(row, dict) and row.get("rc") == 0 and not row.get("timed_out") and not row.get("killed")
            for row in files
        ):
            print(f"FRESH-GATE: RED: {expected} affected bun test files were selected but bun reported no test run",
                  file=sys.stderr)
            named = True
    for row in files:
        consider(row, step)

rows_path = os.environ.get("ROWS") or ""
if rows_path and Path(rows_path).is_file():
    try:
        rows = json.loads(Path(rows_path).read_text())
    except (OSError, ValueError):
        rows = None
    if isinstance(rows, list):
        for row in rows:
            consider(row, os.environ.get("STEP") or "focused")

try:
    if int(os.environ.get("REMOTE_FAILED") or 0) > 0:
        named = True
except ValueError:
    pass

# A budget verdict names the file it judged and the measured value it exceeded: that is a judgment on the change,
# not an exit that failed to name a test.
if (os.environ.get("STEP") or "") == "file-budget":
    named = True

step = os.environ.get("STEP") or "focused"
if named:
    outcome = ("NAMED", step, load_failure or "none", "none")
elif crashed:
    outcome = ("UNJUDGED",) + crashed[0]
else:
    outcome = ("UNJUDGED", step, "none", "exit:" + (os.environ.get("RC") or "unknown"))
Path(os.environ["OUTCOME"]).write_text(" ".join(outcome) + "\n")
PYEOF
		outcome=NAMED; verdict_step=focused; verdict_file=none; verdict_signal=none
		if [ -f "$WORK/tests-outcome" ]; then
			read -r outcome verdict_step verdict_file verdict_signal <"$WORK/tests-outcome" || :
		fi
		if [ "$tests_rc" -eq 76 ]; then
			echo "FRESH-GATE: UNQUALIFIED: a changed file's CPU-equivalent time is over its ceiling on a run outside the qualification envelope (load too high); neither RED nor GREEN, nothing lands on it; retry when load1 is below 2.5x the cores or on a remote worker (FRESH_GATE_QUIET_WAIT_S=N retries automatically)" >&2
		elif [ "$outcome" = UNJUDGED ]; then
			echo "FRESH-GATE: UNJUDGED: step=$verdict_step file=$verdict_file signal=$verdict_signal rc=$tests_rc; no failing test was named, so nothing lands on this run and no rework is charged; rerun the gate" >&2
			return 77
		elif [ "$verdict_step" = "load-tests" ] && [ "$verdict_file" != "none" ]; then
			echo "FRESH-GATE: RED: affected tests did not pass (exit $tests_rc); the push is refused; step=$verdict_step file=$verdict_file artifact=$WORK/load-tests.failure.log" >&2
		else
			echo "FRESH-GATE: RED: affected tests did not pass (exit $tests_rc); the push is refused" >&2
		fi
		return "$tests_rc"
	fi
	if command -v gate_required_cases >/dev/null 2>&1 && ! gate_required_cases; then return 1; fi
	# Same-tree reuse carries the actual measured records as well as the selected
	# paths. An absent/truncated row never becomes a reusable file outcome.
	# FRESHREMOTE1: the report names only files this host judged; a worker's pass is in the ledger rows, not here.
	passed_selection=$focused_selection
	if [ "$remote_ok" = 1 ]; then passed_selection=$(cat "$remote_dir/local-files"); fi
	# FLAKEQUAR1: a quarantined file that failed is not reported as a passed file.
	if [ -s "$WORK/quarantined-files" ]; then
		# shellcheck disable=SC2086
		passed_selection=$(printf '%s\n' $passed_selection | grep -Fxv -f "$WORK/quarantined-files" || :)
	fi
	if [ -n "${FRESH_GATE_PASSED_OUT:-}" ] && [ -n "$passed_selection" ] && { [ "$bun_files" -eq 0 ] || [ "${bun_ran:-0}" -gt 0 ]; }; then
		passed_tree=$(git -C "${FRESH_GATE_REPO:-$ROOT}" rev-parse "$COMMIT^{tree}" 2>/dev/null) || passed_tree=
		if [ -n "$passed_tree" ]; then
			# Header: tree, the judge (this script's bytes as executed) and the runtime; the verdict accepts
			# the report only when all three are its own (QuietBadger AM 69014: never tree+names alone).
			judge_sha=$(python3 "$SCRIPT_DIR/suite-metrics.py" identity --root "$SCRIPT_DIR/.." --scope focused) || return 1
			{
				echo "tree $passed_tree"
				echo "judge ${judge_sha:-unknown}"
				echo "runtime $(uname -s)/$(uname -m)/bun-$(bun --version 2>/dev/null)/$(python3 --version 2>&1)"
				# shellcheck disable=SC2086
				printf '%s\n' $passed_selection
			} >"$FRESH_GATE_PASSED_OUT" 2>/dev/null || :
			cp "$metric_rows" "$FRESH_GATE_PASSED_OUT.timings.json" || return 1
		fi
	fi
	if [ "$bun_files" -gt 0 ] && [ "${bun_ran:-0}" -eq 0 ]; then
		echo "FRESH-GATE: RED: $bun_files affected bun test files were selected but bun reported no test run" >&2
		return 1
	fi
	if [ -s "$WORK/excluded" ]; then
		echo "FRESH-GATE: VERDICT PARTIAL files=$files ran=$ran deferred=$(paste -sd , - <"$WORK/excluded"): CI runs the deferred files"
		if [ "$(cat "$WORK/ci-state" 2>/dev/null)" != active ]; then
			echo "FRESH-GATE: DEFERRED_TO_PAUSED_CI: $(awk 'NF { n++ } END { print n+0 }' "$WORK/excluded") files (ci.yml state=$(cat "$WORK/ci-state" 2>/dev/null || echo UNKNOWN)): CI is not running, so these were not tested; the release's full suite runs them"
		fi
	else
		echo "FRESH-GATE: VERDICT TESTED files=$files ran=$ran"
	fi
}

# Product code a change touches: source, shell or python outside tests/ that is still in the tree.
# A push that changes product code and selects no test is refused (CIGATE1): a gate that ran nothing
# never passes code. Test-tree material (helpers, e2e drivers) is judged by the suites that use it.
changed_code() {
	for file in $CHANGED; do
		case "$file" in
			tests/*) ;;
			*.ts|*.tsx|*.mts|*.cts|*.js|*.mjs|*.cjs|*.sh|*.py)
				[ -e "$ARCHIVE_DIR/$file" ] && printf '%s\n' "$file" ;;
		esac
	done
	# A deleted shell entry point with no tip importer fails closed: nothing at
	# the tip proves its removal, so it stays in the code set (NO_AFFECTED_TESTS).
	for file in ${UNCOVERED_DELETED_SH:-}; do
		[ -n "$file" ] && printf '%s\n' "$file"
	done
	return 0
}

# Product code the pushed range deleted: the changed_code set absent at the tip.
# A deleted file cannot have a covering test, so the gate never demands one for
# it; the expansion below adds tip files that import it back to the changed set.
deleted_code() {
	for file in $CHANGED; do
		case "$file" in
			tests/*) ;;
			*.ts|*.tsx|*.mts|*.cts|*.js|*.mjs|*.cjs|*.sh|*.py)
				[ -e "$ARCHIVE_DIR/$file" ] || printf '%s\n' "$file" ;;
		esac
	done
	return 0
}

# expand_changed_with_importers: a deleted module's tip importers join the changed
# set before selection, so their suites run even when the importers themselves are
# unchanged (or NO_AFFECTED_TESTS fires when no suite reaches them). Closed on
# selector failure: no silent pass on an unjudged tree.
expand_changed_with_importers() {
	gone=$(deleted_code)
	[ -n "$gone" ] || return 0
	set --
	for file in $gone; do
		[ -n "$file" ] && set -- "$@" --changed-file "$file"
	done
	if ! importers=$(bun run --no-env-file --config=/dev/null "$SCRIPT_DIR/affected-tests.ts" --root "$ARCHIVE_DIR" --importers "$@"); then
		echo "focused: importer expansion failed; the push is refused" >&2
		return 1
	fi
	[ -n "$importers" ] || true
	# Intentional word splitting turns newline-separated changed paths into argv entries.
	# shellcheck disable=SC2086
	CHANGED=$(printf '%s\n' $CHANGED $importers | awk 'NF && !seen[$0]++') || return $?
	# A deleted shell entry point with no tip importer fails closed: it stays in
	# the code set below, so with no covering suite the push is refused
	# (NO_AFFECTED_TESTS). A kept importer in CHANGED already carries it.
	UNCOVERED_DELETED_SH=
	for file in $gone; do
		case "$file" in
			*.sh)
				if ! one=$(bun run --no-env-file --config=/dev/null "$SCRIPT_DIR/affected-tests.ts" --root "$ARCHIVE_DIR" --importers --changed-file "$file"); then
					echo "focused: importer expansion failed; the push is refused" >&2
					return 1
				fi
				if [ -z "$one" ]; then
					UNCOVERED_DELETED_SH="$UNCOVERED_DELETED_SH
$file"
				fi ;;
		esac
	done
}

# CI-only manifest (scripts/gate-ci-only.tsv, read from the gate's own tree like every gate script):
# tests that cannot be hermetic on a dev Mac. Each row: path, kind, bead, expires, reason. kind is
# ci-only (expires -) or hermeticity (a test bug, expiring within 14 days, like the quarantine);
# an expired row no longer excludes. Every exclusion is printed and turns the verdict PARTIAL.
# apply_ci_only TEST...: kept tests on stdout, exclusions on stderr and in $WORK/excluded.
apply_ci_only() {
	manifest="$SCRIPT_DIR/gate-ci-only.tsv"
	: >"$WORK/excluded"
	if [ ! -f "$manifest" ]; then
		printf '%s\n' "$@"
		return 0
	fi
	today=$(date -u +%Y-%m-%d)
	horizon=$(date -u -v+14d +%Y-%m-%d 2>/dev/null || date -u -d '+14 days' +%Y-%m-%d)
	printf '%s\n' "$@" | awk -v manifest="$manifest" -v today="$today" -v horizon="$horizon" -v excluded="$WORK/excluded" '
		BEGIN {
			header = "path\tkind\tbead\texpires\treason"
			while ((getline line < manifest) > 0) {
				n++
				if (n == 1) { if (line != header) { bad = "line 1 is not the header path, kind, bead, expires, reason"; break } continue }
				if (line == "") continue
				if (split(line, f, "\t") != 5 || f[1] == "" || f[3] == "" || f[5] == "") { bad = "line " n " needs 5 non-empty tab-separated fields"; break }
				if (f[2] == "ci-only") {
					if (f[4] != "-") { bad = "line " n ": a ci-only row expires -, got " f[4]; break }
				} else if (f[2] == "hermeticity") {
					if (length(f[4]) != 10 || substr(f[4], 5, 1) != "-" || substr(f[4], 8, 1) != "-" || f[4] > horizon) { bad = "line " n ": a hermeticity row expires by " horizon " (14 days), got " f[4]; break }
					if (f[4] < today) { print "focused: ci-only manifest row for " f[1] " (" f[3] ") EXPIRED " f[4] "; it runs" > "/dev/stderr"; continue }
				} else { bad = "line " n ": kind is ci-only or hermeticity, got " f[2]; break }
				row[f[1]] = f[2] " " f[3] ": " f[5]
			}
			if (n == 0) bad = "the manifest is empty or unreadable"
			if (bad != "") { print "FRESH-GATE: REFUSED reason=CI_ONLY_MANIFEST_INVALID " manifest ": " bad > "/dev/stderr"; exit 3 }
		}
		$0 == "" { next }
		($0 in row) { print "focused: excluded " $0 " (" row[$0] "); CI runs it" > "/dev/stderr"; print $0 >> excluded; next }
		{ print }
	'
}

# One terminal JSON line per gate, including pre-selection failures. Focused-only
# fixture callers record their own measured interval; absent timing stays unknown.
record_run() {
	last_record_tests=$1; last_record_files=$2
	[ "${gate_defer_record:-0}" != 1 ] || return 0
	METRICS="${metric_rows:-}" DECLARED="${metric_declared:-}" START_MS="${gate_started_ms:-${metric_started_ms:-0}}" LOAD_START="${gate_load_start:-${metric_load_start:-null}}" \
	WORKER_COUNT="${workers:-0}" LEDGER="${FRESH_GATE_LEDGER:-}" RUN_COMMIT="$COMMIT" RUN_BASE="${BASE:-}" \
	RUN_CHANGED="$CHANGED" RUN_TESTS="$1" RUN_FILES="$2" RUN_RC="$3" SELECTION_SKIPPED="${selection_skipped:-0}" JUDGE="$SCRIPT_DIR/fresh-gate.sh" JUDGE_ID="${gate_judge_id:-}" GATE_PHASES="$WORK/gate-phases.jsonl" WORKDIR="$WORK" \
	BASE_RED_NAMES="${gate_base_red_named:-}" BASE_UNKNOWN_NAMES="${gate_base_red_unknown:-}" \
	FULL_SUITE_TREE_FILE="$WORK/full-suite-tree" python3 "$SCRIPT_DIR/fresh-gate-ledger.py"
}

gate_notes() {
	# The base focused phase can initialize the candidate archive's empty .git.
	# Resolve range objects in the pushing checkout, never that test repository.
	sh "$SCRIPT_DIR/check-pushed-notes.sh" --repo "${FRESH_GATE_REPO:-$ROOT}" --base "$BASE" --tip "$COMMIT" --archive-dir "$ARCHIVE_DIR"
}

# README currency: every registry command and doctor scope documented, no pinned
# release version, readme-update gate when installed (scripts/readme-check.ts).
gate_readme() {
	(
		cd "$ARCHIVE_DIR"
		# RELADVANCE1: tags live in the canonical repo; the focused phase initializes a .git in ARCHIVE_DIR, which
		# hides ancestor tags, so ROOT (the archive) would read a published tag as absent.
		bun run --no-env-file --config=/dev/null scripts/readme-check.ts --root "$ARCHIVE_DIR" --repo "${FRESH_GATE_REPO:-$ROOT}"
	)
}

# STAGEDGATE1: the pre-commit members (scripts/check-staged-*.sh: imports, fragments, regexploit, pysafe, tempsafe, kitlib,
# br-init, wallclock, readme, embed) judge the commit a hook is about to make. A handoff committed in an ovnfs checkout
# carries no hook, so a `sh -c <variable>` test reached main (6e6440a0eb) and failed both hosted ladder jobs. This
# phase makes the gate run the same members: a scratch repository holds BASE as HEAD and the candidate's tree as the
# staged index, so each member sees exactly the staged change a hook would. The scratch repository borrows the pushing
# checkout's objects (alternates) and release tags, as the README member reads tags. The members come from the
# candidate's own tree (they judge the candidate by its own rules, like the other phases).
# STAGEDPAR1: the members are independent read-only judges of one staged tree, and measured 4.9-5.1 s serially with six
# of eleven near a second each (imports 939 ms, pysafe 781 ms, kitlib 754 ms, br-init 674 ms, tempsafe 601 ms,
# wallclock 588 ms; 2026-12-09). They now run up to FRESH_GATE_STAGED_WORKERS (default 6) at a time, measured at
# 2.0 s for the same tree (2026-12-09). Two share-nothing
# rules keep that safe: each member gets its own copy of the probe index and its own object directory, because
# `git write-tree` (imports, fragments, regexploit, readme, wallclock) refreshes the index cache and concurrent writers
# of one index race on index.lock; and each member's output is buffered and replayed in member order, so any refusal
# still refuses and the first refusal named stays deterministic by member order.
gate_staged() {
	(
		repo=${FRESH_GATE_REPO:-$ROOT}
		base=$(git -C "$repo" rev-parse --verify "${BASE:-$COMMIT^}^{commit}") || { echo "staged-members: cannot resolve the base of $COMMIT" >&2; exit 1; }
		commit=$(git -C "$repo" rev-parse --verify "$COMMIT^{commit}") || { echo "staged-members: cannot resolve $COMMIT" >&2; exit 1; }
		probe="$WORK/staged-probe"
		mkdir "$probe" || exit 1
		git -C "$probe" init -q || exit 1
		git -C "$repo" rev-parse --path-format=absolute --git-path objects >"$probe/.git/objects/info/alternates" || exit 1
		git -C "$repo" for-each-ref --format='%(objectname) %(refname)' refs/tags >"$probe/.git/packed-refs" || exit 1
		git -C "$probe" checkout -q --detach "$base" || exit 1
		git -C "$probe" read-tree -u --reset "$commit" || exit 1
		out="$WORK/staged-members"
		mkdir "$out" || exit 1
		cap=${FRESH_GATE_STAGED_WORKERS:-6}
		case "$cap" in '' | *[!0-9]* | 0) cap=6 ;; esac
		order="$out/order"
		: >"$order" || exit 1
		slot=0
		pids=
		stamps=
		running=0
		# Reap the oldest child and remember its exit status; `wait` on a named pid is POSIX.
		reap_oldest() {
			set -f
			# shellcheck disable=SC2086
			set -- $pids
			oldest=$1
			shift
			pids=$*
			# shellcheck disable=SC2086
			set -- $stamps
			oldest_stamp=$1
			shift
			stamps=$*
			oldest_rc=1
			if wait "$oldest"; then oldest_rc=0; fi
			printf '%s\n' "$oldest_rc" >"$out/rc.$oldest_stamp" || exit 1
			running=$((running - 1))
		}
		member_scripts="$ARCHIVE_DIR/scripts"
		[ "${ADMISSION:-0}" = 0 ] || member_scripts="$SCRIPT_DIR"
		for member in "$member_scripts"/check-staged-*.sh; do
			[ -f "$member" ] || continue
			slot=$((slot + 1))
			stamp=$(printf '%04d' "$slot")
			name=$(basename "$member")
			printf '%s\n' "$stamp $name" >>"$order" || exit 1
			# Private index and object directory: a member that calls `git write-tree` may rewrite
			# the index cache, and two writers of one index file would race on its lock.
			cp "$probe/.git/index" "$out/index.$stamp" || exit 1
			mkdir "$out/objects.$stamp" || exit 1
			(
				cd "$probe" || exit 1
				GIT_INDEX_FILE="$out/index.$stamp"
				GIT_OBJECT_DIRECTORY="$out/objects.$stamp"
				GIT_ALTERNATE_OBJECT_DIRECTORIES="$probe/.git/objects${GIT_ALTERNATE_OBJECT_DIRECTORIES:+:$GIT_ALTERNATE_OBJECT_DIRECTORIES}"
				export GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
				sh "$member"
			) >"$out/out.$stamp" 2>&1 &
			if [ -n "$pids" ]; then pids="$pids $!"; stamps="$stamps $stamp"; else pids=$!; stamps=$stamp; fi
			running=$((running + 1))
			if [ "$running" -ge "$cap" ]; then reap_oldest || exit 1; fi
		done
		while [ -n "$pids" ]; do reap_oldest || exit 1; done
		failed=
		while read -r stamp name; do
			[ -n "$stamp" ] || continue
			member_rc=1
			if [ -f "$out/rc.$stamp" ]; then member_rc=$(cat "$out/rc.$stamp"); fi
			if [ "$member_rc" = 0 ]; then
				echo "staged-members: $name ok"
			else
				echo "staged-members: $name REFUSED"
				if [ -f "$out/out.$stamp" ]; then cat "$out/out.$stamp"; fi
				failed="$failed $name"
			fi
		done <"$order"
		[ -z "$failed" ] || { echo "staged-members: REFUSED:$failed" >&2; exit 1; }
	)
}

gate_focused() {
	[ -z "${ARCHIVE_DIR:-}" ] || [ "${FRESH_GATE_RUNNER_TREE_NAMED:-0}" = 1 ] || { echo "FRESH-GATE: runner tree=${ARCHIVE_DIR:-}"; FRESH_GATE_RUNNER_TREE_NAMED=1; }; expand_changed_with_importers || return $?
	focus_tests=
	needs_shell=0
	needs_actionlint=0
	needs_regex=0
	needs_live=0
	for file in $CHANGED; do
		[ -n "$file" ] || continue
		case "$file" in
			tests/cli/migrate.test.ts)
				focus_tests="$focus_tests tests/cli/migrate-history.test.ts" ;;
			src/migrate.ts)
				focus_tests="$focus_tests tests/cli/migrate-history.test.ts" ;;
			src/kit-update.ts)
				focus_tests="$focus_tests tests/cli/kit-update.test.ts" ;;
			*.test.ts)
				# A range that deletes a suite has nothing to run for it; a kept one is selected below.
				[ -e "$ARCHIVE_DIR/$file" ] || echo "focused: $file deleted in range; not run" ;;
			scripts/*.sh|checkers/*.sh|installer/*.sh|tests/cli/*.sh|tests/e2e/*.sh)
				needs_shell=1 ;;
			.github/workflows/*.yml|.github/workflows/*.yaml)
				needs_actionlint=1 ;;
			rules/*.md)
				needs_regex=1; needs_live=1 ;;
			rules-fleet/*.md)
				needs_live=1 ;;
			tests/live/*)
				needs_live=1 ;;
			tests/test-preload.ts)
				focus_tests="$focus_tests tests/cli/send-consumed.test.ts" ;;
			esac
	done
# CI installs apt shellcheck (currently v0.9.0) while developers run newer
# local builds (0.11.0 stays silent on SC2015-info and exits 0). Run the
# pinned CI version via docker so the push gate refuses what CI refuses
# (ompkit-f2e4 gap: release-train.sh SC2015 turned main red for 4 commits).
# A wedged container daemon must fail this gate in minutes, naming docker, instead
# of hanging the push (and the release suite behind it) forever: on 2026-11-11 a
# wedged OrbStack file share hung `docker run -v` without limit, so the local share
# of verdict 35b47a3e never finished savefirst-pre-push.test.sh and the whole suite
# ate its 1800 s budget. The pinned runs below never bind-mount a host path at all
# (DOCKERMOUNTWEDGE1: ARCHIVE_DIR may sit on an NFS-backed checkout whose guest
# mount hangs): the judge argv is baked at `create` time, the tree is copied in
# over the client API with `cp`, the container runs attached with `start -a`, and
# is removed by id. Every docker reach below runs under the sanctioned pysafe
# bound (exit 124 on timeout, naming the full docker argv on stderr). The bounds are
# fixed at 4x or more over healthy times (`docker image inspect` 0.2 s measured on
# this host; one-file scans take seconds and never trip commit-preflight's 15 s bound
# for the same invocation), so host load cannot trip them but a wedged daemon trips
# the first one within a minute.
docker_bounded() (
	timeout_s=$1; shift
	# Static script word: the staged-pysafe gate refuses a dynamic Python
	# argument before the execution mode is known, so resolve the directory
	# first and name pysafe.py literally (house shape, as in
	# check-staged-kitlib.sh).
	CDPATH='' cd -- "$SCRIPT_DIR" && exec python3 -B pysafe.py run --timeout "$timeout_s" -- docker "$@"
)
PINNED_SHELLCHECK_IMAGE="koalaman/shellcheck:v0.9.0"
if [ "$needs_shell" = 1 ]; then
	shellcheck_runner=""
	if command -v docker >/dev/null 2>&1; then
		if docker_bounded 60 image inspect "$PINNED_SHELLCHECK_IMAGE" >/dev/null; then
			shellcheck_runner="pinned"
		else
			if docker_bounded 300 pull "$PINNED_SHELLCHECK_IMAGE" >/dev/null; then
				shellcheck_runner="pinned"
			fi
		fi
	fi
	if [ -z "$shellcheck_runner" ]; then
		if command -v shellcheck >/dev/null 2>&1; then
			shellcheck_runner="local"
			local_version="$(shellcheck -V | awk '/^version:/ {print $2}')"
			echo "focused shellcheck: pinned $PINNED_SHELLCHECK_IMAGE unavailable (no docker image); local ${local_version:-unknown} may miss CI findings"
		fi
	fi
	if [ -n "$shellcheck_runner" ]; then
		shell_rc=0
		shell_files=""
		for file in $CHANGED; do
			case "$file" in
				scripts/*.sh|checkers/*.sh|installer/*.sh|tests/cli/*.sh|tests/e2e/*.sh)
					if [ -e "$ARCHIVE_DIR/$file" ]; then
						shell_files="$shell_files $file"
					else
						echo "focused: $file deleted in range; not shellchecked"
					fi ;;
			esac
		done
		# GATESPEED1 (ompkit-774u.71, J-2026-11-23): one container per push, not per file. Measured
		# 2026-11-23 on this host: create + full-tree cp + start + rm per file took 8 s for 5 files;
		# a single create, one cp and one start running shellcheck over all 5 files takes 1 s. Same
		# image, flags and files, so the same findings refuse the push.
		if [ -n "$shell_files" ]; then
			if [ "$shellcheck_runner" = "pinned" ]; then
				sc_cid=""
				set -- -x -P /archive
				# Intentional word splitting turns the space-separated shell list into argv entries.
				# shellcheck disable=SC2086
				for shell_file in $shell_files; do
					set -- "$@" "/archive/$shell_file"
				done
				if sc_cid="$(docker_bounded 60 create --pull=never --network none "$PINNED_SHELLCHECK_IMAGE" "$@")" \
					&& [ -n "$sc_cid" ] \
					&& docker_bounded 60 cp "$ARCHIVE_DIR/." "$sc_cid:/archive" \
					&& docker_bounded 60 start -a "$sc_cid"; then
					:
				else
					shell_rc=1
				fi
				if [ -n "$sc_cid" ]; then
					if docker_bounded 60 rm -f "$sc_cid" >/dev/null; then
						:
					else
						echo "focused shellcheck: could not remove container $sc_cid; it may leak server-side" >&2
						shell_rc=1
					fi
				fi
			else
				set --
				# Intentional word splitting turns the space-separated shell list into argv entries.
				# shellcheck disable=SC2086
				for shell_file in $shell_files; do
					set -- "$@" "$ARCHIVE_DIR/$shell_file"
				done
				if shellcheck -x -P "$ARCHIVE_DIR" "$@"; then
					:
				else
					shell_rc=1
				fi
			fi
		fi
		if [ "$shell_rc" -ne 0 ]; then
			echo "focused shellcheck: findings refuse the push" >&2
			return 1
		fi
	else
		echo "focused shellcheck: unavailable; no shell files were executed"
	fi
fi
	if [ "$needs_actionlint" = 1 ]; then
		if command -v actionlint >/dev/null 2>&1; then
			set --
			for workflow in "$ARCHIVE_DIR/.github/workflows"/*.yml "$ARCHIVE_DIR/.github/workflows"/*.yaml; do
				if [ -e "$workflow" ] || [ -L "$workflow" ]; then
					set -- "$@" "$workflow"
				fi
			done
			if [ "$#" -gt 0 ]; then
				if actionlint "$@"; then
					:
				else
					lint_rc=$?
					echo "focused actionlint: findings refuse the push" >&2
					return "$lint_rc"
				fi
			else
				echo "focused actionlint: no workflow files remain"
			fi
		else
			echo "focused actionlint: unavailable; no workflow files were executed"
		fi
	fi
	if [ -n "${FRESH_GATE_SKIP_REGEX:-}" ]; then
		print_budget_skip
	elif [ "$needs_regex" = 1 ]; then
		# Regex cost gate (RX1): self-bounding (internal 57 s deadline); red names
		# the rule, shape and encoding, and the push is refused. Exit 75 means
		# INCONCLUSIVE (machine too loud to judge): defer to CI, do not refuse.
		(cd "$ARCHIVE_DIR" && bun run --no-env-file --config=/dev/null scripts/regex-budget.ts)
		regex_rc=$?
		if [ "$regex_rc" -eq 75 ]; then
			printf 'focused regex-budget: INCONCLUSIVE (loud machine; deferred to CI)\n'
		elif [ "$regex_rc" -ne 0 ]; then
			return "$regex_rc"
		fi
	fi
	if [ "$needs_live" = 1 ]; then
		live_out="$WORK/live-coverage.log"
		if (cd "$ARCHIVE_DIR" && bun run --no-env-file --config=/dev/null tests/live/lib.mjs coverage rules/ rules-fleet/) >"$live_out" 2>&1; then
			echo "live coverage: OK"
		else
			cat "$live_out"
			live_bad=0
			for file in $CHANGED; do
				case "$file" in
					rules/*.md|rules-fleet/*.md)
						rule=$(basename "$file" .md)
						if grep -q "^  $rule:" "$live_out"; then
							echo "live coverage: $rule changed in range but has no scenario" >&2
							live_bad=1
						fi ;;
				esac
			done
			if [ "$live_bad" -ne 0 ]; then
				return 1
			fi
			echo "live coverage: only pre-existing gaps outside the pushed range"
		fi
	fi
	affected=$(select_affected_tests) || { echo "focused: affected-test selection failed" >&2; return 1; }
	# EMBEDDEP1 (ompkit-fp72.120.16.197): a shared runtime changed, so every suite is affected (a FULL
	# plan). The wall budget never budgets or defers a FULL plan: the GROUPREAP1 push (5aa8569fd9) ran 4
	# files and deferred the rest of its selection to a paused CI. The exact tree's main-role full-suite
	# PASS admits it; without one the gate refuses, naming the command that records it.
	plan_status=$(cat "$WORK/plan-status") || { echo "focused: the affected-test plan status is missing" >&2; return 1; }
	case "$plan_status" in
		"FULL "*)
			full_triggers=${plan_status#FULL }
			# shellcheck disable=SC2086
			full_files=$(printf '%s\n' $affected | awk 'NF { n++ } END { print n+0 }')
			echo "FRESH-GATE: PLAN FULL trigger=$full_triggers files=$full_files: a shared runtime changed, so every suite is affected; a FULL plan is not budgeted or deferred"
			# LANDJUDGE1 (ompkit-xewv5): JUDGEIDENT1 only records a main verdict judged by the
			# candidate's own closure, so when the candidate archive's closure identity differs
			# from this run's (parent) judge identity the record is keyed by the candidate, not
			# the parent. Read back under the candidate as judge root then; the reading code
			# still runs from this gate's scripts, only the looked-up identity changes. Equal
			# identities, or an identity that cannot be computed, keep the parent judge.
			read_judge_root="$SCRIPT_DIR/.."
			judge_differs=0
			parent_checks=$(PYTHONPATH="$SCRIPT_DIR" python3 -B -m suite-metrics identity --root "$SCRIPT_DIR/.." --scope full 2>/dev/null) || parent_checks=
			candidate_checks=$(PYTHONPATH="$SCRIPT_DIR" python3 -B -m suite-metrics identity --root "$ARCHIVE_DIR" --scope full 2>/dev/null) || candidate_checks=
			if [ -n "$parent_checks" ] && [ -n "$candidate_checks" ] && [ "$candidate_checks" != "$parent_checks" ]; then
				read_judge_root="$ARCHIVE_DIR"
				judge_differs=1
			fi
			full_repo=${FRESH_GATE_REPO:-$ROOT}
			full_verdict=MISS
			# FULLREUSE1: f4a62980f1 skipped pre-push's archive even when its candidate repo was supplied.
			# A caller-owned archive without that repo must not consult the operator's verdict store.
			if { [ "${ARCHIVE_SUPPLIED:-0}" = 0 ] || [ -n "${FRESH_GATE_REPO:-}" ]; } && full_tree=$(git -C "$full_repo" rev-parse --verify -q "$COMMIT^{tree}"); then
				if full_verdict=$(cd "$SCRIPT_DIR" && python3 full-suite-verdict-store.py require-pass --repo "$full_repo" --tree "$full_tree" \
					--role main --judge-root "$read_judge_root" --suite-root "$ARCHIVE_DIR" 2>&1); then
					# FULLHANDOFF1: the exact-tree PASS is this run's evidence; the ledger row
					# must say so, or a DONE handoff for a FULL-plan commit can never be admitted.
					printf '%s\n' "$full_tree" >"$WORK/full-suite-tree" || return 1
					record_run 0 0 0
					echo "FRESH-GATE: VERDICT FULL_SUITE_REUSED tree=$full_tree files=$full_files: the exact tree has a main-role full-suite PASS"
					return 0
				fi
			fi
			record_run 0 0 1
			# FULLJUDGE1 (ompkit-1ra0d.72): teach the exact recording command this run
			# accepts. When the candidate's closure differs from this run's judge the verdict
			# is keyed by the candidate, so the command recreates the candidate's own judge
			# from the commit; otherwise it recreates this run's (base) judge from the base.
			# LANDJUDGE1 uses the compared identities above, never the other way round.
			judge_root=$(CDPATH='' cd -- "$SCRIPT_DIR/.." && pwd -P) || judge_root="$SCRIPT_DIR/.."
			if [ -e "$judge_root/.git" ]; then
				full_remedy="sh $judge_root/scripts/full-suite-verdict.sh --repo $full_repo --commit $COMMIT --judge-role main"
			else
				# Ephemeral archive judge (a pre-push/commit-gate extract removed
				# after the run): recreate it from the commit it judges. The archive
				# always holds the candidate, so a differing candidate closure means the
				# candidate's own judge (recreate from the commit); anything else
				# is the base judge (recreate from the base).
				if [ "$judge_differs" = 1 ]; then
					judge_ref=$COMMIT
				else
					judge_ref=${BASE:-$COMMIT}
				fi
				# Refusal text only: the operator's shell runs it, allocating owned scratch.
				full_remedy="judge_tmp=\$(cd $full_repo && omp-kit scratch new --label full-judge --print-dir) && git -C $full_repo archive $judge_ref | tar -xf - -C \"\$judge_tmp\" && sh \"\$judge_tmp/scripts/full-suite-verdict.sh\" --repo $full_repo --commit $COMMIT --judge-role main"
			fi
		echo "FRESH-GATE: REFUSED reason=FULL_SUITE_REQUIRED trigger=$full_triggers files=$full_files verdict=$(printf '%s\n' "$full_verdict" | head -n 1): run $full_remedy, then retry" >&2
		return 1 ;;
	esac
	# Nearest first (changed tests, then direct importers); explicit mappings follow; each runs once.
	# shellcheck disable=SC2086
	focus_tests=$(printf '%s\n' $affected $focus_tests | awk 'NF && !seen[$0]++')
	# shellcheck disable=SC2086
	focus_tests=$(apply_ci_only $focus_tests) || return $?
	# GATESPEED1: a suite the pre-push contract stage already ran GREEN on this exact tree is not run
	# again here (pre-push-gate.test.sh alone is about 4 minutes).
	reused_green=
	if [ -n "$focus_tests" ] && [ -s "${FRESH_GATE_PASSED_IN:-}" ]; then
		reused_green=$focus_tests
		# shellcheck disable=SC2086
		focus_tests=$(printf '%s\n' $focus_tests | grep -Fvx -f "$FRESH_GATE_PASSED_IN" || :)
		echo "focused: already GREEN in the contract stage: $(paste -sd , - <"$FRESH_GATE_PASSED_IN")"
	fi
	# Wall budget (CIGATE1 rule 3): if the selection's predicted wall on K workers exceeds it, the
	# changed tests and the nearest importers run and the rest are deferred by name to the release's
	# full suite; the verdict is PARTIAL, never a bare pass. GATESPEED1 (ompkit-774u.71,
	# J-2026-10-31-09): the push takes under 4 minutes, so the default budget is 120 s, and the plan
	# reads this machine's measured bun and script timings after the committed CI table, which has
	# no shell suites.
	if [ -n "$focus_tests" ]; then
		set --
		for file in $CHANGED; do
			[ -n "$file" ] && set -- "$@" --changed-file "$file"
		done
		set -- "$@" --timings "$ARCHIVE_DIR/.github/core-test-timings.json"
		measured_tables=
		if [ "${FRESH_GATE_TIMINGS_BOUNDED:-1}" = 1 ]; then
			measured_tables=$(cd "$SCRIPT_DIR" && PYTHONPATH='' python3 -B pysafe.py run --timeout 10 -- \
				python3 "$SCRIPT_DIR/full-suite-verdict-store.py" timings --repo "${FRESH_GATE_REPO:-$ROOT}" 2>/dev/null) || measured_tables=
		fi
		if [ "${FRESH_GATE_TIMINGS_BOUNDED:-1}" = 0 ]; then
		if measured_tables=$(python3 "$SCRIPT_DIR/full-suite-verdict-store.py" timings --repo "${FRESH_GATE_REPO:-$ROOT}" 2>/dev/null); then
			set -- "$@" --timings "$measured_tables/core-test-timings.json" --timings "$measured_tables/script-test-timings.json"
		fi
		fi
		if [ "${FRESH_GATE_TIMINGS_BOUNDED:-1}" = 1 ] && [ -n "$measured_tables" ]; then
			set -- "$@" --timings "$measured_tables/core-test-timings.json" --timings "$measured_tables/script-test-timings.json"
		fi
		# shellcheck disable=SC2086
		focus_tests=$(bun run --no-env-file --config=/dev/null "$SCRIPT_DIR/affected-tests.ts" --plan \
			--root "$ARCHIVE_DIR" \
			--budget-secs "${FRESH_GATE_TEST_BUDGET_SECS:-120}" --workers "$(test_workers)" \
			--deferred-out "$WORK/excluded" "$@" -- $focus_tests) || return $?
	fi
	# EMBEDDEP1: name whether CI (ci.yml) will run what was deferred; a paused or unreadable state is
	# reported as DEFERRED_TO_PAUSED_CI on the verdict and GREEN lines.
	if [ -s "$WORK/excluded" ]; then
		# gh resolves {owner}/{repo} from its working directory, the pushing checkout. The payload's $1 is
		# that checkout, expanded by the inner sh.
		# shellcheck disable=SC2016
		ci_state=$(cd "$SCRIPT_DIR" && python3 -B pysafe.py run --timeout 10 -- \
			sh -c 'cd "$1" && exec gh api "repos/{owner}/{repo}/actions/workflows/ci.yml" --jq .state' sh "${FRESH_GATE_REPO:-$ROOT}" 2>/dev/null) || ci_state=
		case "$ci_state" in '' | *[!a-z_]*) ci_state=UNKNOWN ;; esac
		printf '%s\n' "$ci_state" >"$WORK/ci-state"
	fi
	if [ -n "$focus_tests" ] && [ ! -f "$ARCHIVE_DIR/MANIFEST.tsv" ]; then
		if ! (
			cd "$ARCHIVE_DIR"
			sh scripts/build-manifest.sh --stdout >MANIFEST.tsv
		); then
			echo "focused manifest generation: FAIL" >&2
			return 1
		fi
		echo "focused manifest generation: OK"
	fi
	if [ -n "$focus_tests" ]; then
		# CI tests a source checkout; contributor-only paths (the Bun fallback in
		# runtime-adapter.sh) require .git, so the focused suites get one too.
		[ -e "$ARCHIVE_DIR/.git" ] || git -C "$ARCHIVE_DIR" init -q
		# Intentional word splitting turns newline-separated test paths into argv entries.
		# shellcheck disable=SC2086
		run_affected_tests $focus_tests || return $?
	elif command -v gate_required_cases >/dev/null 2>&1 && ! gate_required_cases; then return 1
	else
		# REUSEDGREEN1 (ompkit-774u.71): every selected suite already passed on this exact tree (the contract
		# stage, or the base pass with the same judge), so nothing is left to run; that is a pass, not a
		# missing test. 8e2ed798ba emptied the list here and fell through to NO_AFFECTED_TESTS.
		if [ -n "$reused_green" ]; then
			record_run 0 0 0
			# shellcheck disable=SC2086
			echo "FRESH-GATE: VERDICT REUSED files=$(printf '%s\n' $reused_green | awk 'NF { n++ } END { print n+0 }'): every selected suite already GREEN on this exact tree"
			return 0
		fi
		echo "focused suites: none selected for changed paths"
		code=$(changed_code)
		if [ -n "$code" ]; then
			record_run 0 0 1
			if [ -s "$WORK/excluded" ]; then
				# shellcheck disable=SC2086
				echo "FRESH-GATE: REFUSED reason=NO_LOCAL_TESTS code=$(printf '%s\n' $code | paste -sd , -) ci_only=$(paste -sd , - <"$WORK/excluded"): every test reaching this code is CI-only; add a hermetic test that exercises it" >&2
			else
				# shellcheck disable=SC2086
				echo "FRESH-GATE: REFUSED reason=NO_AFFECTED_TESTS code=$(printf '%s\n' $code | paste -sd , -): the push changes product code and no test reaches it; add or name a test that exercises it" >&2
			fi
			return 1
		fi
		gone=$(deleted_code | awk 'NF { n++ } END { print n+0 }')
		if [ "$gone" -gt 0 ]; then
			echo "deleted-only: $gone paths"
		fi
		record_run 0 0 0
		if [ -s "$WORK/excluded" ]; then
			echo "FRESH-GATE: VERDICT PARTIAL files=0 ran=0 deferred=$(paste -sd , - <"$WORK/excluded"): only CI-only tests changed; CI runs them"
			if [ "$(cat "$WORK/ci-state" 2>/dev/null)" != active ]; then
				echo "FRESH-GATE: DEFERRED_TO_PAUSED_CI: $(awk 'NF { n++ } END { print n+0 }' "$WORK/excluded") files (ci.yml state=$(cat "$WORK/ci-state" 2>/dev/null || echo UNKNOWN)): CI is not running, so these were not tested; the release's full suite runs them"
			fi
		else
			echo "FRESH-GATE: VERDICT DOCS_ONLY: no product code changed; no suite to run"
		fi
	fi
}
gate_required_cases() { REQUIRED_CASES_REPO="${FRESH_GATE_REPO:-$ROOT}" REQUIRED_CASES_BASE="${BASE:-}" REQUIRED_CASES_COMMIT="${COMMIT:-}" REQUIRED_CASES_CHANGED="${CHANGED:-}" REQUIRED_CASES_ARCHIVE="${ARCHIVE_DIR:-}" REQUIRED_CASES_METRICS="${metric_rows:-}" REQUIRED_CASES_REUSED="${reused_green:-}" REQUIRED_CASES_EXCLUDED="${WORK:-}/excluded" REQUIRED_CASES_ALLOW="${FRESH_GATE_ALLOW_CASE_REMOVAL:-}" REQUIRED_CASES_FROM_GIT="${CHANGED_FROM_GIT:-0}" python3 -B "$SCRIPT_DIR/fresh-gate-ledger.py" --required-cases; }
cleanup() {
	if [ "$OWN_WORK" = 1 ] && [ -n "$WORK" ]; then rm -rf "$WORK" 2>/dev/null || true; fi
	if [ "${export_validation_ready:-0}" = 1 ] && [ -n "${ARCHIVE_DIR:-}" ] && [ -d "$ARCHIVE_DIR/var/agent-tmp" ]; then find "$ARCHIVE_DIR/var/agent-tmp" -mindepth 1 ! -name .export-stamp -exec rm -rf -- {} + 2>/dev/null || :; fi
}
# GATESCR1 (ompkit-fp72.40): HUP/INT/TERM stop every process this gate started (the descendants of
# this shell, snapshotted before any signal, plus any process group one of them leads), KILL what
# survives a 5 s grace, then remove WORK. Without it a signalled gate left its WORK dir behind, and a
# hung suite kept the trap from ever running. Same contract as stop_descendants in pre-push-gate.sh.
# shellcheck disable=SC2329,SC2317
stop_descendants() {
	tree=$(ps -A -o pid= -o ppid= -o pgid= 2>/dev/null | awk -v root="$$" '
		{ n++; pid[n] = $1; parent[$1] = $2; group[$1] = $3 }
		END {
			mine[root] = 1; grew = 1
			while (grew) { grew = 0; for (i = 1; i <= n; i++) { p = pid[i]; if (!(p in mine) && (parent[p] in mine)) { mine[p] = 1; grew = 1 } } }
			for (p in mine) if (p != root) print p, group[p]
		}')
	[ -n "$tree" ] || return 0
	own_group=$(ps -o pgid= -p "$$" 2>/dev/null | tr -d ' ')
	pids=""
	while read -r p g; do
		pids="$pids $p"
		kill -s TERM "$p" 2>/dev/null || :
		if [ "$g" = "$p" ] && [ "$g" != "$own_group" ]; then kill -s TERM -- "-$g" 2>/dev/null || :; fi
	done <<EOF
$tree
EOF
	grace=0
	while [ "$grace" -lt 50 ]; do
		running=$(ps -A -o pid= -o stat= 2>/dev/null | awk -v want="$pids" '
			BEGIN { n = split(want, w, " "); for (i = 1; i <= n; i++) set[w[i]] = 1 }
			($1 in set) && $2 !~ /Z/ { print $1 }')
		[ -z "$running" ] && return 0
		sleep 0.1
		grace=$((grace + 1))
	done
	for p in $running; do kill -s KILL "$p" 2>/dev/null || :; done
	return 0
}
# shellcheck disable=SC2329,SC2317
on_signal() {
	trap - EXIT
	trap '' HUP INT TERM
	stop_descendants
	cleanup
	exit "$1"
}
# The traps are set before WORK exists, and WORK's name carries this shell's pid (with .owner), so a
# SIGKILLed gate leaves a dir the next pre-push gate's start-up sweep can attribute and remove.
# MOUNTNOTLOCAL1 (ompkit-bngct): `br` installs a fresh tracker database through an atomic no-replace
# operation, and NFS4 refuses it with EOPNOTSUPP (os error 45). Measured 2026-12-09 at depth 1 and depth 5,
# same argv and same JSONL: NFS rc 7 "Filesystem does not support the atomic no-replace operation", local
# disk rc 0. Every kit checkout is an ovnfs NFS mount, so a fixture that installs a tracker died a
# phase-level death that read as a RED on the candidate (3 of the last 4 streak breaks).
#
# The probe performs that install in the candidate directory rather than guessing from a filesystem name:
# a plain `link()` succeeds on this mount, which is why the capability has to be tested by the operation
# itself. No jsonl to import means no install is attempted, so the probe reports capable and nothing
# changes for a checkout that has not initialised a tracker.
work_capable() {
	# The probe must allocate inside the filesystem it is testing; kitlib scratch is fixed-root by design and
	# would prove the capability of the wrong directory.
	probe=$(mktemp -d "$1/cap.XXXXXX" 2>/dev/null) || return 1 # tempsafe: the probe must allocate inside the filesystem under test, and kitlib scratch has a fixed root
	mkdir -p "$probe/.beads" 2>/dev/null
	source_jsonl="$ROOT/.beads/issues.jsonl"
	if [ -f "$source_jsonl" ]; then
		head -3 "$source_jsonl" >"$probe/.beads/issues.jsonl" 2>/dev/null
	else
		rmdir "$probe/.beads" 2>/dev/null
	fi
	output=$(br --db "$probe/.beads/beads.db" sync --import-only 2>&1)
	rc=$?
	rm -rf "$probe"
	[ "$rc" -eq 0 ] && return 0
	# MOUNTNOTLOCAL1: only the no-replace signature means "this filesystem cannot". Any other failure - no tracker
	# in a fixture sandbox, a missing br on PATH, a full disk - is unknown, and unknown keeps the old behaviour.
	# Converting an unknown into MOUNT_NOT_LOCAL refused ten real tests on 2026-12-09 (LANDJUDGE1, FULLREUSE1).
	case "$output" in
		*"does not support the atomic no-replace"*|*"os error 45"*|*EOPNOTSUPP*|*ENOTSUP*) return 1 ;;
	esac
	return 0
}
work_parent() {
	mkdir -p "$ROOT/var/agent-tmp" 2>/dev/null || true
	# OVNFSWORK1 (ompkit-z0ck6): an ovnfs checkout's var/agent-tmp sits on the ovnfs mount, where the
	# scratch admission probe refuses (no exclusive rename) even though br's atomic install passes. A
	# suite exported there fails every mount-sensitive test (extensions/fleet-guard.test.ts 11/38), so a
	# checkout's work root always relocates to the local fallback below. A checkout's .git is a file.
	if [ ! -f "$ROOT/.git" ] && work_capable "$ROOT/var/agent-tmp"; then printf '%s\n' "$ROOT/var/agent-tmp"; return 0; fi
	# WORKROOTLEAK1: the fallback lives under the caller's state root, so the reaper and the gate name one canonical dir.
	fallback=${OMP_KIT_GATE_WORK_ROOT:-${XDG_STATE_HOME:-$HOME/.local/state}/omp-kit/gate-work}
	# A new fallback is created private; an existing dir is never chmodded.
	if (umask 077; mkdir -p "$fallback") 2>/dev/null && work_capable "$fallback"; then
		printf 'FRESH-GATE: WORK relocated to %s: the checkout is on a filesystem without atomic no-replace (os error 45 would fail any fixture that installs a tracker) or is an ovnfs checkout whose mount has no exclusive rename (mount-sensitive fixtures would fail)\n' "$fallback" >&2
		printf '%s\n' "$fallback"
		return 0
	fi
	printf 'FRESH-GATE: MOUNT_NOT_LOCAL neither %s nor %s supports the atomic no-replace install a tracker database needs (os error 45); move the checkout to local disk or set OMP_KIT_GATE_WORK_ROOT\n' "$ROOT/var/agent-tmp" "$fallback" >&2
	return 1
}
make_work() {
	if [ "${ADMISSION:-0}" = 1 ]; then
		# No tracker test runs in admission, so it has no atomic database-install probe.
		WORK_PARENT="$ROOT/var/agent-tmp"
		mkdir -p "$WORK_PARENT" || return 1
	else
		WORK_PARENT=$(work_parent) || return 1
	fi
	trap cleanup EXIT
	trap 'on_signal 129' HUP
	trap 'on_signal 130' INT
	trap 'on_signal 143' TERM
	# WORKROOTLEAK1: the owner record needs a complete incarnation (start and command) before the dir exists, or the
	# reaper can never prove the owner dead. A failed mktemp or write leaves WORK unset, so cleanup keeps this shell.
	start=$(LC_ALL=C ps -p $$ -o lstart= 2>/dev/null) || start=
	start=$(printf '%s' "$start" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
	argv0=$(LC_ALL=C ps -p $$ -o comm= 2>/dev/null) || argv0=
	argv0=$(printf '%s' "$argv0" | tr -d '\r\n' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
	if [ -z "$start" ] || [ -z "$argv0" ]; then
		printf 'FRESH-GATE: RED: cannot attest this shell for a private work dir (ps cannot read its start time and command)\n' >&2
		return 1
	fi
	WORK=$(mktemp -d "$WORK_PARENT/fresh-gate.$$.XXXXXX") || { # tempsafe: own signal-drain handler removes this pid-named owned dir on EXIT/HUP/INT/TERM; kitlib cannot hold signals during the grace
		printf 'FRESH-GATE: RED: cannot create a private work dir under %s\n' "$WORK_PARENT" >&2; WORK=; return 1; }
	OWN_WORK=1
	# The record is mode 0600 like every private work dir's, so the reaper's structural check accepts it.
	( umask 077; printf 'pid=%s\nprocess_start=%s\nlabel=fresh-gate\nrepo=%s\ncreated_at=%s\nargv0=%s\n' \
		"$$" "$start" "${FRESH_GATE_REPO:-$ROOT}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$argv0" >"$WORK/.owner" ) ||
		{ printf 'FRESH-GATE: RED: cannot write the owner record in %s\n' "$WORK" >&2; rm -rf "$WORK"; WORK=; return 1; }
	return 0
}
selftest() (
	require_gate_functions
	make_work
	# This is a ledger-writer fixture, not evidence that any selected test ran.
	# Isolate it from a caller's operational ledger and read the actual appended row.
	selftest_ledger="$WORK/selftest-runs.jsonl"
	metric_started_ms=$(python3 -c 'import time; print(time.time_ns() // 1000000)')
	metric_load_start=$(python3 -c 'import os,json; print(json.dumps(os.getloadavg()))')
	workers=$(test_workers)
	FRESH_GATE_LEDGER="$selftest_ledger" record_run 0 0 0 || return "$?"
	python3 - "$selftest_ledger" "$workers" <<'PYEOF' || return "$?"
import json, math, sys
from pathlib import Path
lines = Path(sys.argv[1]).read_text().splitlines()
assert len(lines) == 1, "selftest must append exactly one ledger row"
row = json.loads(lines[0])
assert row["judge"]["scope"] == "standalone-fixture", "selftest is not operational gate evidence"
assert row["tests_ran"] == 0 and row["selected_files"] == 0 and row["rc"] == 0
timing = row["timing"]
assert type(timing["started_ms"]) is int and timing["started_ms"] > 0
assert type(timing["wall_ms"]) is int and timing["wall_ms"] >= 0
for name in ("load_start", "load_end"):
    load = timing[name]
    assert isinstance(load, list) and len(load) == 3, f"invalid {name}"
    assert all(type(value) in (int, float) and math.isfinite(value) and value >= 0 for value in load), f"invalid {name}"
workers = timing["workers"]["bun"]
assert type(workers) is int and workers == int(sys.argv[2]) and workers > 0, "invalid worker count"
assert type(timing["workers"]["scripts"]) is int and timing["workers"]["scripts"] == 0
print(f"GATEFLAKE1 ledger-row loadavg={timing['load_start'][0]} workers={workers}")
PYEOF
	echo "FRESH-GATE SELFTEST: GREEN"
)

# Read-only query for sibling runners; never mix it with a gate invocation.
if [ "$#" -eq 1 ] && [ "$1" = "--test-workers" ]; then
	test_workers
	exit 0
fi

while [ "$#" -gt 0 ]; do
	case "$1" in
		--selftest)
			selftest
			exit 0
			;;
		--admission)
			ADMISSION=1
			shift
			;; --fast-only) FAST_ONLY=1; shift;;
		--commit)
			[ "$#" -ge 2 ] || { usage; exit 2; }
			COMMIT=$2
			shift 2
			;;
		--base)
			[ "$#" -ge 2 ] || { usage; exit 2; }
			BASE=$2
			shift 2
			;;
		--archive-dir)
			[ "$#" -ge 2 ] || { usage; exit 2; }
			ARCHIVE_DIR=$2
			ARCHIVE_SUPPLIED=1
			shift 2
			;;
		--changed-file)
			[ "$#" -ge 2 ] || { usage; exit 2; }
			append_changed "$2"
			shift 2
			;;
		-h|--help)
			usage
			exit 0
			;;
		*)
			usage
			exit 2
			;;
	esac
done

# GATESCR1: no step reads stdin, and no suite may block on it: every check gets /dev/null.
exec </dev/null
# SHIMPATH2 (ompkit-fp72.120.16.226): a seat PATH led by the agent-bin br shim refuses every fixture
# actor, so drop it before any step or test child inherits PATH.
# shellcheck source=scripts/kitlib-shimpath.sh
. "$SCRIPT_DIR/kitlib-shimpath.sh"
kitlib_drop_agent_bin fresh-gate
require_gate_functions
if [ "$ADMISSION" = 1 ]; then
	# Derive the roster from the exact parent and candidate, never from caller-supplied file selection.
	if [ -z "$BASE" ] || [ -n "$CHANGED" ] ||
		! parents=$(git -C "${FRESH_GATE_REPO:-$ROOT}" show -s --format=%P "$COMMIT") || [ "$parents" != "$BASE" ]; then
		fail "bounded admission needs the exact candidate and its sole parent"
		exit 1
	fi
fi
# EXPORTVAR1 (ompkit-t6c6z): the export is the commit plus only the gate's own var/agent-tmp; checkout var/ never travels, and any other var/ path is refused.
if [ -z "${FRESH_GATE_LIB:-}" ] && [ -z "$ARCHIVE_DIR" ]; then
	make_work
	ARCHIVE_DIR="$WORK/archive" && mkdir -p "$ARCHIVE_DIR/var/agent-tmp" && : >"$ARCHIVE_DIR/var/agent-tmp/.export-stamp" && git -C "${FRESH_GATE_REPO:-$ROOT}" archive --format=tar "$COMMIT" -- . ':(exclude)var' | tar -xf - -C "$ARCHIVE_DIR" || exit 1
	export_predated=$(if [ -e "$ARCHIVE_DIR/var" ] || [ -L "$ARCHIVE_DIR/var" ]; then find "$ARCHIVE_DIR/var" -mindepth 1 ! -path "$ARCHIVE_DIR/var/agent-tmp" ! -path "$ARCHIVE_DIR/var/agent-tmp/.export-stamp" -print -quit 2>/dev/null; fi) || export_predated=INSPECT_FAILED; [ -z "$export_predated" ] || { fail "export carries var/ that the gate did not create: $export_predated"; exit 1; }; python3 -c 'import os,sys; p=os.path.realpath(sys.argv[1]); s=os.stat(p); f=os.open(sys.argv[2], os.O_WRONLY|os.O_CREAT|os.O_EXCL, 0o600); os.write(f, (p+"\n"+str(s.st_dev)+":"+str(s.st_ino)+"\n").encode()); os.close(f)' "$ARCHIVE_DIR" "$WORK/export-validated" || exit 1; export_validation_ready=1; export OMP_KIT_ARCHIVE_VALIDATED="$WORK/export-validated"
else
	make_work
	ARCHIVE_DIR=$(CDPATH='' cd -- "$ARCHIVE_DIR" && pwd -P) || exit 1
	[ -n "${FRESH_GATE_LIB:-}" ] || { export_var_carried=$(if [ -e "$ARCHIVE_DIR/var" ] || [ -L "$ARCHIVE_DIR/var" ]; then find "$ARCHIVE_DIR/var" -mindepth 1 ! -path "$ARCHIVE_DIR/var/agent-tmp" ! -path "$ARCHIVE_DIR/var/agent-tmp/.export-stamp" -print -quit 2>/dev/null; fi) || export_var_carried=INSPECT_FAILED; { [ -z "$export_var_carried" ] && { [ ! -e "$ARCHIVE_DIR/var" ] || { [ -d "$ARCHIVE_DIR/var" ] && [ ! -L "$ARCHIVE_DIR/var" ] && [ -d "$ARCHIVE_DIR/var/agent-tmp" ] && [ ! -L "$ARCHIVE_DIR/var/agent-tmp" ] && [ -f "$ARCHIVE_DIR/var/agent-tmp/.export-stamp" ] && [ ! -L "$ARCHIVE_DIR/var/agent-tmp/.export-stamp" ]; }; }; } || { fail "export carries var/ that the gate did not create: ${export_var_carried:-$ARCHIVE_DIR/var}"; exit 1; }; [ -e "$ARCHIVE_DIR/var/agent-tmp/.export-stamp" ] || { mkdir -p "$ARCHIVE_DIR/var/agent-tmp" && : >"$ARCHIVE_DIR/var/agent-tmp/.export-stamp"; } || exit 1; python3 -c 'import os,sys; p=os.path.realpath(sys.argv[1]); s=os.stat(p); f=os.open(sys.argv[2], os.O_WRONLY|os.O_CREAT|os.O_EXCL, 0o600); os.write(f, (p+"\n"+str(s.st_dev)+":"+str(s.st_ino)+"\n").encode()); os.close(f)' "$ARCHIVE_DIR" "$WORK/export-validated" || exit 1; export_validation_ready=1; export OMP_KIT_ARCHIVE_VALIDATED="$WORK/export-validated"; }
fi
if [ -z "${FRESH_GATE_LIB:-}" ] && { [ ! -f "$ARCHIVE_DIR/scripts/build-manifest.sh" ] || [ ! -f "$ARCHIVE_DIR/scripts/ttsr-harness.ts" ]; }; then
	fail "archive is missing the gate scripts"
	exit 1
fi
# The files the candidate changes: diff-tree for a single-parent commit, or the same set against an explicit base.
# --no-renames keeps a rename's source path (a deleted file whose importers and tests must still be selected), which
# `git diff`'s default rename detection would fold into the destination and drop.
commit_changed_files() {
	if [ -n "$2" ]; then
		git -C "$1" diff --no-renames --name-only "$2" "$3"
	else
		git -C "$1" diff-tree --root --no-commit-id --name-only -r "$3"
	fi
}
if [ -z "${FRESH_GATE_LIB:-}" ] && [ -z "$CHANGED" ]; then
	CHANGED=$(commit_changed_files "${FRESH_GATE_REPO:-$ROOT}" "$BASE" "$COMMIT"); CHANGED_FROM_GIT=1
fi
# ompkit-hecp: corpus-relative paths resolve against the harness hermetic root
# unless the caller overrides OMP_KIT_CASE_CWD (e.g. pre-push-gate), so no
# location-dependent default is forced here: the verdict must not depend on
# where this archive was extracted.
setup_case_env() {
	if [ -n "${OMP_KIT_CASE_CWD+set}" ]; then
		export OMP_KIT_CASE_CWD
	else
		unset OMP_KIT_CASE_CWD
	fi
}
setup_case_env
# CIGATE1 ledger: the pushing checkout's own git dir (never committed, never shared). An explicit
# FRESH_GATE_LEDGER (including empty, which turns it off) wins.
if [ -z "${FRESH_GATE_LIB:-}" ] && [ -z "${FRESH_GATE_LEDGER+set}" ]; then
	if [ "$ARCHIVE_SUPPLIED" = 0 ]; then
		ledger_git=$(git -C "${FRESH_GATE_REPO:-$ROOT}" rev-parse --absolute-git-dir 2>/dev/null) || ledger_git=
		FRESH_GATE_LEDGER=${ledger_git:+$ledger_git/omp-kit/fresh-gate-runs.jsonl}
	else
		# A caller-owned fixture/archive is not an operational push observation.
		FRESH_GATE_LEDGER=""
	fi
fi
# GATESCR1: the steps run in the background and this shell waits, because a POSIX shell defers a
# trap until its foreground job ends; with a hung suite in the foreground, HUP/INT/TERM never ran
# the handler. `wait` returns on the signal, so the handler stops the tree and removes WORK.
# COMMITONCE1: broad phases need only their input trees. Keep executable
# dependencies conservative: src/ includes heavy's transitive CLI imports;
# scripts/ includes dynamically loaded helpers. Notes judge immutable commit
# provenance, and focused discovers tests that directly read even a docs path,
# so neither can be skipped from a directory name alone. Unknown/new phases and
# an unscoped invocation run, rather than silently losing a check.
phase_needed() {
	case "$1" in
		manifest|file-budget-policy|cli-compile|cli-boot|harness-gate|readme) ;;
		*) return 0 ;;
	esac
	[ -n "$CHANGED" ] || return 0
	# Git quotes exceptional path names. Treat those conservatively in the short roster.
	if [ "${ADMISSION:-0}" = 1 ]; then
		case "$CHANGED" in *\"*) return 0 ;; esac
	fi
	for input_path in $CHANGED; do
		case "$input_path" in
			src/*|scripts/*|bin/*|bunfig.toml|tsconfig.json|package.json) return 0 ;;
		esac
		case "$1:$input_path" in
			manifest:rules/*|manifest:rules-fleet/*|manifest:MANIFEST*.tsv|\
			file-budget-policy:.github/test-budget.json|\
			harness-gate:rules/*|harness-gate:cases/*|harness-gate:MANIFEST*.tsv|\
			readme:README.md|readme:rules/*|readme:skills/*) return 0 ;;
		esac
	done
	return 1
}

run_admission() {
	# Deliberately no affected-test plan, harness fan-out, remote placement, or qualification cache.
	# Only parent-listed direct checks run synchronously. New test files never add work here.
	for phase in manifest:gate_manifest file-budget-policy:gate_file_budget_policy cli-compile:gate_cli_compile \
		cli-boot:gate_cli_boot notes:gate_notes readme:gate_readme staged:gate_staged; do
		if phase_needed "${phase%%:*}"; then
			if ! run_step "${phase%%:*}" "${phase#*:}"; then
				fail "required admission check ${phase%%:*} refused the candidate"
				return 1
			fi
		fi
	done
	printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\n' "$COMMIT" "$BASE"
}

run_gate() {
	[ -z "${ARCHIVE_DIR:-}" ] || [ "${FRESH_GATE_RUNNER_TREE_NAMED:-0}" = 1 ] || { echo "FRESH-GATE: runner tree=${ARCHIVE_DIR:-}"; FRESH_GATE_RUNNER_TREE_NAMED=1; }; gate_started_ms=$(python3 -c 'import time; print(time.time_ns() // 1000000)')
	gate_load_start=$(python3 -c 'import os,json; print(json.dumps(os.getloadavg()))')
	gate_judge_id=$(python3 "$SCRIPT_DIR/suite-metrics.py" identity --root "$SCRIPT_DIR/.." --scope focused) || return 1
	gate_defer_record=1
	last_record_tests=0; last_record_files=0; selection_skipped=0
	# SAVEFIRST1 (ompkit-774u.16): everything under the gate — including ladders nested
	# inside `test --full` — admits on physical bytes. sanitizedEnv carries this into the
	# isolated fixture; ladder.sh applies it to its heavy calls. Standalone runs leave it
	# unset, where the sbh policy floor still applies.
	export OMP_KIT_DISK_OBSERVER=statfs
	disk_pressure_flag
	started=$(date +%s)
	gate_rc=0
	for phase in manifest:gate_manifest file-budget-policy:gate_file_budget_policy cli-compile:gate_cli_compile cli-boot:gate_cli_boot \
		harness-gate:gate_harness notes:gate_notes readme:gate_readme staged:gate_staged focused:gate_focused; do
		case "${phase%%:*}:$FAST_ONLY" in harness-gate:1|focused:1) echo "SKIP ${phase%%:*}: fast-only mode leaves test tiers to CI"; if [ "${phase%%:*}" = focused ]; then selection_skipped=1; fi; continue;; esac; if ! phase_needed "${phase%%:*}"; then
			echo "SKIP ${phase%%:*}: no changed input paths"
			continue
		fi
		run_step "${phase%%:*}" "${phase#*:}" || { gate_rc=$?; break; }
	done
	elapsed=$(($(date +%s) - started))
	# The affected tests' own run time is reported, not judged against the 180 s machinery budget.
	tests=0
	if [ -f "$WORK/tests.secs" ]; then
		tests=$(awk '{ s += $1 } END { printf "%d", s }' "$WORK/tests.secs")
	fi
	# Heavy queue wait behind another agent's job is not this gate's work (2026-10-18: a
	# 748 s RED was ten minutes queued behind one stuck job).
	queued=0
	if [ -f "$WORK/queued.secs" ]; then
		queued=$(awk '{ s += $1 } END { printf "%d", s }' "$WORK/queued.secs")
	fi
	gate_load_end=$(python3 -c 'import os,json; print(json.dumps(os.getloadavg()))')
	if [ "$gate_rc" -eq 0 ]; then judge_budget "$elapsed" "$tests" "$queued" || gate_rc=$?; fi
	gate_defer_record=0
	record_run "$last_record_tests" "$last_record_files" "$gate_rc" || return 1
	return "$gate_rc"
}
# CAPSULEWIRE1 library guard: a test may source this file to exercise capsule_stage without running a gate.
# Executing it (no FRESH_GATE_LIB) behaves exactly as before.
if [ -z "${FRESH_GATE_LIB:-}" ]; then
if [ "$ADMISSION" = 1 ]; then run_admission & else run_gate & fi
wait "$!" || exit $?
fi

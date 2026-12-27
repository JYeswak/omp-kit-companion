#!/bin/sh
# ladder.sh — run every gate the pack must pass before install, in order, and stop at the first RED.
# G1-G3 harness gate, harness selftest (plants must go RED), checker selftests under /bin/sh,
# manifest check, G4 live suite, G4 plant (must go RED). Prints each complete producer log and rc.
# --postcheck runs the manifest check, bounded live G4 smoke and the negative control.
set -u

# WORKROOTLEAK1: omp's embedded bare `sh` reports a virtual 10-digit $$ that ps cannot see; re-exec through the
# kernel for a real pid (kernel pids fit the owner parser's 7 digits). exec /bin/sh preserves this exact argv and
# the pid lifecycle rather than naming a long-lived ancestor.
case "$$" in ??????????*) exec /bin/sh "$0" "$@" ;; esac

# WORKROOTLEAK1: `--selftest` delegates to the runtime adapter's native selftest (preflight runs any staged script
# that mentions --selftest); every other option is unchanged.
if [ "${1:-}" = --selftest ]; then
  selftest_dir=$(CDPATH='' cd -- "$(dirname "$0")" && pwd -P) || exit 2
  exec /bin/sh "$selftest_dir/runtime-adapter.sh" --selftest
fi

run_stage() { # run_stage <label> <log> <cmd...>
  stage_label=$1; stage_log=$2; shift 2
  printf 'OMP_KIT_STAGE_START name=%s\n' "$stage_label"
  # Exported/NFS-backed trees can refuse named-pipe creation or open. Tee the command's
  # stream to a regular log, with its status captured separately from tee's pipeline status.
  stage_status="$stage_log.rc"
  # shellcheck disable=SC2016
  command time -p /bin/sh -c '
    status=$1
    shift
    "$@" 2>&1
    stage_rc=$?
    printf "%s\n" "$stage_rc" > "$status" || exit 125
  ' sh "$stage_status" "$@" 2> "$stage_log.time" | tee "$stage_log"
  stage_tee_rc=$?
  if [ -f "$stage_status" ]; then
    IFS= read -r stage_rc < "$stage_status" || stage_rc=125
  else
    stage_rc=125
  fi
  rm -f "$stage_status"
  case "$stage_rc" in ''|*[!0-9]*) stage_rc=125 ;; esac
  if [ "$stage_rc" -eq 0 ] && [ "$stage_tee_rc" -ne 0 ]; then stage_rc=125; fi
  stage_duration_ms=$(LC_ALL=C awk '$1 == "real" { printf "%.0f", $2 * 1000; found=1; exit } END { if (!found) exit 1 }' "$stage_log.time") || {
    stage_duration_ms=0
    [ "$stage_rc" -ne 0 ] || stage_rc=125
  }
  if [ "$stage_rc" -eq 0 ]; then
    printf '\nGREEN %s producer_rc=%s duration_ms=%s\n' "$stage_label" "$stage_rc" "$stage_duration_ms"
  else
    printf '\nRED   %s producer_rc=%s duration_ms=%s\n' "$stage_label" "$stage_rc" "$stage_duration_ms"
  fi
  return "$stage_rc"
}
if [ "$#" -ge 2 ] && [ "$1" = "--selftest-timing" ]; then
  selftest_dir=$2
  shift 2
  if [ "$#" -eq 0 ]; then set -- /bin/sh -c 'sleep 0.12'; fi
  run_stage manifest "$selftest_dir/ladder-manifest.txt" "$@"
  exit $?
fi
if [ "$#" -ge 2 ] && [ "$1" = "--selftest-interruption" ]; then
  selftest_stage=$2
  printf 'OMP_KIT_STAGE_START name=%s started_at_ms=%s000\n' "$selftest_stage" "$(date +%s)" >&2
  sleep 300
  exit $?
fi
# src/full-test-runner.ts still passes --regex-budget-runs 5 for the Intel macOS row; the
# value is validated but has no effect, since regex-budget always takes five samples.
ladder_from="${OMP_KIT_LADDER_FROM:-}"
postcheck=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --postcheck)
      postcheck=1
      shift ;;
    --regex-budget-runs)
      if [ "$#" -lt 2 ]; then echo "ladder: usage: --regex-budget-runs 1|5" >&2; exit 2; fi
      case "$2" in
        1|5) ;;
        *) echo "ladder: regex-budget run count must be 1 or 5" >&2; exit 2 ;;
      esac
      shift 2 ;;
    --from)
      if [ "$#" -lt 2 ]; then echo "ladder: usage: --from <stage>" >&2; exit 2; fi
      ladder_from="$2"
      shift 2 ;;
    *)
      echo "ladder: usage: [--postcheck] [--regex-budget-runs 1|5] [--from <stage>]" >&2
      exit 2 ;;
  esac
done
# Validate isolation arguments before requiring a runtime or opening a work directory.
# An unbuilt source export can still explain why the invocation is invalid.
case " $ladder_from " in
	"  ") ;;
	" manifest "|" harness-gate "|" harness-selftest "|" flywheel-invariants "|" regex-budget "|" claim-selftest "|" cli-crosscheck "|" metamorphic-ratchet "|" readiness-selftest "|" shipped-config-selftest "|" e2e-live "|" e2e-plant ") ;;
	*) echo "ladder: unknown start stage $ladder_from" >&2; exit 2 ;;
esac
# POSTCHECKFAST1 (ompkit-e7xq3): the kit-update postcheck runs only the manifest
# check plus the live G4 proof. Never combined with --from isolation.
if [ "$postcheck" = 1 ] && [ "$ladder_from" != "" ]; then echo "ladder: --postcheck cannot be combined with --from $ladder_from" >&2; exit 2; fi

HERE=$(CDPATH='' cd -- "$(dirname "$0")/.." && pwd -P)
cd "$HERE" || exit 1
OMP_KIT_BUN="$HERE/scripts/runtime-adapter.sh"
[ -x "$OMP_KIT_BUN" ] || { echo "ladder: runtime adapter missing" >&2; exit 2; }
if [ -x "$HERE/bin/omp-kit" ]; then
  WORK=$("$OMP_KIT_BUN" --workdir "$$") || exit 2
  PRIVATE_WORK=1
elif [ -e "$HERE/.git" ]; then
  mkdir -p "$HERE/reports" || exit 1
  WORK="$HERE/reports"
  PRIVATE_WORK=0
else
  echo "ladder: embedded omp-kit executable missing; source fallback is contributor-checkout-only" >&2
  exit 2
fi
KEEP_WORK=0
cleanup() {
  if [ "$PRIVATE_WORK" = 1 ]; then
    if [ "$KEEP_WORK" = 1 ]; then echo "private ladder logs retained: $WORK" >&2; else rm -rf "$WORK"; fi
  fi
}
trap cleanup EXIT
export OMP_KIT_WORK_DIR="$WORK"
# Test isolation (RELFLAKE1) leaves skipped gates NOT_RUN. Release and update
# always run without --from; the fixture's isolated child passes it by argv.
step() { # step <label> <cmd...>
  step_label=$1; shift
  if [ "$ladder_from" != "" ] && [ "${ladder_started:-}" != "yes" ]; then
    if [ "$step_label" != "$ladder_from" ]; then ladder_skipped=1; return 0; fi
    ladder_started="yes"
  fi
  if [ -n "${OMP_KIT_TEST_CASE_REPORT_DIR:-}" ]; then
    case "$step_label" in
      harness-gate|harness-selftest|claim-selftest|cli-crosscheck|metamorphic-ratchet|readiness-selftest|e2e-live|e2e-plant)
        OMP_KIT_TEST_CASE_REPORT="$OMP_KIT_TEST_CASE_REPORT_DIR/$step_label.jsonl"
        OMP_KIT_TEST_CASE_SCOPE="$step_label"
        export OMP_KIT_TEST_CASE_REPORT OMP_KIT_TEST_CASE_SCOPE
        ;;
      *) unset OMP_KIT_TEST_CASE_REPORT OMP_KIT_TEST_CASE_SCOPE ;;
    esac
  fi
  log="$WORK/ladder-$step_label.txt"
  if [ "$step_label" != "manifest" ]; then
    set -- -- "$@"
    # Install smoke must report unavailable admission instead of holding the updater's queue slot.
    [ "$postcheck" = 0 ] || set -- --no-wait "$@"
    if [ -e "$HERE/.git" ]; then
      set -- bun run --no-env-file --config=/dev/null "$HERE/src/cli.ts" heavy --label "$step_label" "$@"
    else
      set -- "$HERE/bin/omp-kit" heavy --label "$step_label" "$@"
    fi
  fi
  run_stage "$step_label" "$log" "$@"
  step_rc=$?
  # decision: one named second try for the regex-budget timing-limit stage; reason: this 500 ms timing gate flaked once on 718adda6 (505.9 ms) and the ladder job needs the same RELFLAKE1 rule; who: 7583/AmberHeron; when: 2026-12-23
  if [ "$step_rc" -ne 0 ] && [ "$step_label" = regex-budget ]; then
    rerun_log="$WORK/ladder-$step_label.rerun.txt"
    run_stage "$step_label" "$rerun_log" "$@"
    rerun_rc=$?
    if [ "$rerun_rc" -eq 0 ]; then
      KEEP_WORK=1
      printf '\nFLAKE %s: first run failed (producer_rc=%s); single rerun passed. first_output=%s rerun_output=%s\n' "$step_label" "$step_rc" "$log" "$rerun_log"
      if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
        printf '\n### One second try per failed stage (RELFLAKE1)\n\n- FLAKE %s: first run failed (producer_rc=%s); single rerun passed. First output: %s; rerun output: %s\n' "$step_label" "$step_rc" "$log" "$rerun_log" >> "$GITHUB_STEP_SUMMARY"
      fi
      if [ -n "${OMP_KIT_LADDER_FLAKE_REPORT:-}" ]; then
        mkdir -p "$(dirname "$OMP_KIT_LADDER_FLAKE_REPORT")"
        printf '{"schema":"omp-kit.test.quarantine_report.v1","today":"%s","flakes":[{"file":"scripts/ladder.sh::regex-budget","first_fail_tests":1,"failed_tests":["scripts/ladder.sh::regex-budget"],"rerun":"pass","first_output":"%s","rerun_output":"%s"}]}\n' "$(date -u +%Y-%m-%d)" "$log" "$rerun_log" > "$OMP_KIT_LADDER_FLAKE_REPORT"
      fi
      step_rc=0
    else
      step_rc=$rerun_rc
      KEEP_WORK=1; exit 1
    fi
  fi
  if [ "$step_rc" -ne 0 ]; then KEEP_WORK=1; exit 1; fi
}
if [ -e "$HERE/.git" ]; then
  step manifest /bin/sh scripts/build-manifest.sh
else
  step manifest /bin/sh scripts/build-manifest.sh --check
fi

if [ "$postcheck" = 0 ]; then
step harness-gate "$OMP_KIT_BUN" "$HERE/scripts/ttsr-harness.ts" --gate
step harness-selftest "$OMP_KIT_BUN" "$HERE/scripts/ttsr-harness.ts" --selftest
# Agent Flywheel Guide invariants: every kernel invariant and anti-pattern maps to a shipped
# mechanism with fire and quiet proof (docs/flywheel-invariants.tsv). Prose is not a mechanism.
if [ -e "$HERE/.git" ]; then
  step flywheel-invariants "$OMP_KIT_BUN" "$HERE/scripts/check-flywheel-invariants.ts" --root "$HERE"
elif [ -f "$HERE/docs/flywheel-invariants.tsv" ] && [ -f "$HERE/scripts/check-flywheel-invariants.ts" ]; then
  step flywheel-invariants "$OMP_KIT_BUN" "$HERE/scripts/check-flywheel-invariants.ts" --root "$HERE" --packaged
else
  echo "NOT_RUN flywheel-invariants: map/gate not in this package (ships with ompkit-n2s6 package list); source CI runs it"
fi
# Regex cost gate: every rule condition timed in Bun on near-miss shapes and a
# realistic live stream (RX1). Red names the rule, shape and encoding. The script
# always takes five interleaved samples and scales the stream budget by a
# same-moment reference (REGEXREF1), so it takes no run-count or load arguments.
# decision: rule timing measured on omp before 19.1 is reported, not judged; reason: that model is a backtracking prefix sweep no current session runs (505 ms where 19.8.15 measures 155 ms), and it stopped releases 0.2.232 and 0.2.233; who: Joshua ("we dont need to test on old versions"), TernRestore; when: 2026-12-27; bead: ompkit-52zf7i
step regex-budget "$OMP_KIT_BUN" "$HERE/scripts/regex-budget-ladder.ts"
step claim-selftest /bin/sh checkers/check-claim-discipline.sh --selftest
# The harness imports omp's matcher; after an omp upgrade this proves it still agrees with the CLI.
step cli-crosscheck "$OMP_KIT_BUN" "$HERE/scripts/ttsr-harness.ts" --cli-crosscheck --jobs 8
# Metamorphic strict invariant: every relation break fails the ladder.
step metamorphic-ratchet "$OMP_KIT_BUN" "$HERE/scripts/ttsr-harness.ts" --metamorphic-json
step readiness-selftest /bin/sh checkers/check-readiness.sh --selftest
step shipped-config-selftest /bin/sh checkers/check-shipped-config.sh --selftest
fi
set --
[ "$postcheck" = 0 ] || set -- --postcheck
step e2e-live /bin/sh "$HERE/scripts/e2e-live.sh" "$@"
step e2e-plant /bin/sh "$HERE/scripts/e2e-live.sh" --plant
# Isolation (--from / OMP_KIT_LADDER_FROM) is test-only and can never PASS: a run that
# skipped stages, or never reached its named stage, is not GREEN.
if [ "$ladder_from" != "" ] && [ "${ladder_started:-}" != "yes" ]; then echo "ladder: start stage $ladder_from never ran; not GREEN" >&2; exit 2; fi
if [ "${ladder_skipped:-0}" = 1 ]; then echo "ladder: stages before $ladder_from were skipped; not GREEN" >&2; exit 2; fi
echo "LADDER: GREEN"

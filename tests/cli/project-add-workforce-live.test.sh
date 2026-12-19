#!/usr/bin/env bash
# LIVEREADBACK (ompkit-1ra0d.252.4): a bounded live driver for the installed kit.
#
# The driver makes its own disposable project on every run (J-2026-12-18-61):
# an owned `omp-kit scratch new --label planstart-live` directory, a fresh git
# repository with a passing plan, session `pslive-<UTC stamp>`, then
# `omp-kit project add --workers 1 --profile <profile> --apply --yes`.
# It proves real startup and the approved expected/observed seat set from the
# installed kit's project status, the live Tern pane/foreground process, and
# each seat's NEXT assistant journal row after goal/orientation adoption.
# Teardown uses only what the driver made: project add --undo <receipt>,
# closing recorded panes if any remain, and releasing the scratch capability.
#
# OMP_KIT_WORKFORCE_FIXTURE=planted-mismatch forces the driver's comparator to
# face a wrong model, a hidden seat, a missing seat, a prior switched seat, and
# a bad next-row model; every mismatch is refused by name, no live seat starts,
# and the driver exits 1 with no live-success line.
set -u

KITREPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P) || exit 1
HELPER="$KITREPO/tests/cli/project-add-workforce-live.helper.py"
PYTHON=${PYTHON:-$(command -v python3 || true)}
SUCCESS_PREFIX="LIVEREADBACK PASS"

say() { printf '%s\n' "$*"; }
fail() {
	printf 'FAIL LIVEREADBACK: %s\n' "$*" >&2
	exit 1
}

if [ ! -f "$HELPER" ]; then
	printf 'FAIL LIVEREADBACK: helper missing: %s\n' "$HELPER" >&2
	exit 1
fi
if [ -z "$PYTHON" ] || [ ! -x "$PYTHON" ]; then
	printf 'FAIL LIVEREADBACK: python3 is not on PATH\n' >&2
	exit 1
fi
# Every external call is bounded by the kit's sanctioned runner; the raw-spawn
# ratchet refuses a bare `timeout N` call site in a new file.
bounded() {
	local seconds=$1
	shift
	"$PYTHON" -B "$KITREPO/scripts/pysafe.py" run --timeout "$seconds" -- "$@"
}

if [ "${OMP_KIT_WORKFORCE_FIXTURE:-}" = "planted-mismatch" ]; then
	# Planted box [c]: the comparator must refuse the forced mismatch by name,
	# create no scratch/seat, emit no live-success line, and exit 1.
	planted_out=$("$PYTHON" "$HELPER" planted 2>&1)
	planted_rc=$?
	printf '%s\n' "$planted_out"
	if printf '%s\n' "$planted_out" | grep -q "$SUCCESS_PREFIX"; then
		printf 'FAIL LIVEREADBACK planted: emitted a live-success line\n' >&2
		exit 1
	fi
	if [ "$planted_rc" -ne 1 ] || ! printf '%s\n' "$planted_out" | grep -q '^REFUSED planted-mismatch:'; then
		printf 'FAIL LIVEREADBACK planted: helper did not refuse with rc 1 (rc=%s)\n' "$planted_rc" >&2
	fi
	exit 1
fi

# Live mode needs the installed kit and the live seat host. A host without them
# cannot prove live startup; report SKIP explicitly (no success line).
if ! command -v omp-kit >/dev/null 2>&1 || ! command -v tern >/dev/null 2>&1; then
	printf 'SKIP LIVEREADBACK: installed omp-kit or tern unavailable; live proof not run\n'
	exit 0
fi

# Drop the retired agent-bin br shim so this shell's readback is not judged by it.
if [ -f "$KITREPO/scripts/kitlib-shimpath.sh" ]; then
	# shellcheck disable=SC1091 # optional host shim; not present in every checkout.
	. "$KITREPO/scripts/kitlib-shimpath.sh"
	kitlib_drop_agent_bin project-add-workforce-live >/dev/null || true
fi

HOME_DIR=${HOME:?HOME is required}
# A fresh seat starts OMP with --profile <PROFILE>. The profile must be
# host-configured (setupVersion + modelRoles.default) or OMP opens its Setup
# wizard and no seat session exists; `cheaperinference` has no setupVersion on
# this fleet host, while `glm` is configured (cheaper-inference/glm-5.3-flash).
PROFILE=${OMP_KIT_WORKFORCE_PROFILE:-glm}
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
SESSION="pslive-$(printf '%s' "$STAMP" | tr '[:upper:]' '[:lower:]')"
GOAL="LIVEREADBACK goal $SESSION: acknowledge and wait."
ORIENTATION="LIVEREADBACK worker $SESSION: acknowledge and wait."
STATE_ROOT="${XDG_STATE_HOME:-$HOME_DIR/.local/state}/omp-kit"
FLEET_WATCH="${OMP_KIT_FLEET_WATCH_CONFIG:-$HOME_DIR/.config/omp-kit/fleet-watch.json}"

SCRATCH=""
CAP=""
REPO=""
RECEIPT=""
PANES=""
UNDONE_FLAG=0
RELEASED_FLAG=0
CLEANED=0
TEARDOWN_ERRORS=""

# Resolve the turn-on and roster paths exactly as project add does.
TURN_ON="${OMP_KIT_RESPAWN_SEAT:-}"
if [ -z "$TURN_ON" ] && [ -f "$FLEET_WATCH" ]; then
	TURN_ON=$("$PYTHON" -c 'import json,sys
try:
    value = json.load(open(sys.argv[1], encoding="utf-8")).get("respawnSeat")
    print(value if isinstance(value, str) else "")
except Exception:
    print("")' "$FLEET_WATCH")
fi
ROSTER="${OMP_KIT_FLEET_ROSTER:-}"
if [ -z "$ROSTER" ] && [ -n "$TURN_ON" ]; then
	ROSTER="$(dirname -- "$(dirname -- "$TURN_ON")")/fleet-roster.json"
fi

# shellcheck disable=SC2329,SC2317 # invoked from the EXIT trap and cleanup paths.
record_receipt_panes() {
	if [ -z "$PANES" ] && [ -n "$RECEIPT" ] && [ -f "$STATE_ROOT/project-add-$RECEIPT.json" ]; then
		PANES=$("$PYTHON" "$HELPER" receipt-panes "$STATE_ROOT/project-add-$RECEIPT.json" | "$PYTHON" -c 'import json,sys
try:
    print(" ".join(json.load(sys.stdin).get("panes") or []))
except Exception:
    print("")')
	fi
}

# shellcheck disable=SC2329,SC2317 # invoked from the EXIT trap and cleanup paths.
close_recorded_panes() {
	if [ -z "$PANES" ] || [ -z "$SCRATCH" ] || [ ! -d "$SCRATCH" ]; then
		return 0
	fi
	for pane in $PANES; do
		block=${pane#tern:}
		if bounded 30 tern inspect --json >"$SCRATCH/cleanup-inspect.json" 2>/dev/null; then
			if "$PYTHON" "$HELPER" any-live "$SCRATCH/cleanup-inspect.json" "$block" >/dev/null 2>&1; then
				bounded 30 tern close "$block" >/dev/null 2>&1 || true
			fi
		fi
	done
	# Bounded wait for the panes this driver started to leave Tern.
	tries=0
	while [ "$tries" -lt 20 ]; do
		bounded 30 tern inspect --json >"$SCRATCH/cleanup-inspect.json" 2>/dev/null || true
		live=0
		for pane in $PANES; do
			block=${pane#tern:}
			if "$PYTHON" "$HELPER" any-live "$SCRATCH/cleanup-inspect.json" "$block" >/dev/null 2>&1; then
				live=1
				break
			fi
		done
		[ "$live" -eq 0 ] && break
		sleep 0.5
		tries=$((tries + 1))
	done
}

# shellcheck disable=SC2329,SC2317 # invoked from the EXIT trap and cleanup paths.
release_scratch() {
	if [ "$RELEASED_FLAG" -eq 1 ]; then
		return 0
	fi
	[ -n "$SCRATCH" ] || return 0
	[ -n "$CAP" ] || return 1
	if [ ! -e "$SCRATCH" ]; then
		RELEASED_FLAG=1
		return 0
	fi
	tries=0
	while [ "$tries" -lt 12 ]; do
		release_out=$(cd "$KITREPO" && bounded 60 omp-kit scratch release "$SCRATCH" --capability "$CAP" --bin throwaway --now --json 2>&1)
		release_rc=$?
		if [ ! -e "$SCRATCH" ]; then
			RELEASED_FLAG=1
			return 0
		fi
		if [ -n "$release_out" ]; then :; fi
		tries=$((tries + 1))
		sleep 1
	done
	TEARDOWN_ERRORS="$TEARDOWN_ERRORS scratch-release(rc=$release_rc): $(printf '%s' "$release_out" | tr '\n' ' ' | cut -c1-300);"
	return 1
}

# shellcheck disable=SC2329,SC2317 # invoked from on_exit and the EXIT trap.
cleanup() {
	if [ "$CLEANED" -eq 1 ]; then
		return 0
	fi
	CLEANED=1
	TEARDOWN_ERRORS=""
	record_receipt_panes
	if [ -n "$RECEIPT" ] && [ "$UNDONE_FLAG" -eq 0 ]; then
		undo_out=$(cd "$KITREPO" && bounded 120 omp-kit project add "$REPO" --session "$SESSION" --undo "$RECEIPT" --yes --json 2>&1)
		undo_rc=$?
		if [ "$undo_rc" -eq 0 ]; then
			UNDONE_FLAG=1
		else
			TEARDOWN_ERRORS="$TEARDOWN_ERRORS undo(rc=$undo_rc): $(printf '%s' "$undo_out" | tr '\n' ' ' | cut -c1-300);"
		fi
	fi
	close_recorded_panes
	release_scratch || true
	if [ -n "$TEARDOWN_ERRORS" ]; then
		printf 'FAIL LIVEREADBACK teardown: %s\n' "$TEARDOWN_ERRORS" >&2
		return 1
	fi
	return 0
}

# shellcheck disable=SC2329,SC2317 # installed as the EXIT trap below; its exit is the script's exit.
on_exit() {
	exit_rc=$?
	if [ "$CLEANED" -eq 0 ]; then
		if ! cleanup; then
			[ "$exit_rc" -eq 0 ] && exit_rc=1
		fi
	fi
	exit "$exit_rc"
}
trap on_exit EXIT
trap 'printf "FAIL LIVEREADBACK: interrupted\n" >&2; exit 130' INT TERM HUP

# 1. Owned scratch and fresh git repository with a passing plan.
scratch_out=$(cd "$KITREPO" && bounded 60 omp-kit scratch new --label planstart-live --json 2>&1)
scratch_rc=$?
if [ "$scratch_rc" -ne 0 ]; then
	fail "scratch new rc=$scratch_rc: $scratch_out"
fi
SCRATCH=$(printf '%s' "$scratch_out" | "$PYTHON" -c 'import json,sys
try:
    print(json.load(sys.stdin)["data"]["dir"])
except Exception:
    print("")')
CAP=$(printf '%s' "$scratch_out" | "$PYTHON" -c 'import json,sys
try:
    print(json.load(sys.stdin)["data"]["capability"])
except Exception:
    print("")')
if [ -z "$SCRATCH" ] || [ -z "$CAP" ] || [ ! -d "$SCRATCH" ]; then
	fail "scratch new returned no dir/capability: $scratch_out"
fi
REPO="$SCRATCH/repo"
"$PYTHON" "$HELPER" prepare-repo "$REPO" || fail "could not prepare disposable repo"
if [ -n "$TURN_ON" ] && [ ! -x "$TURN_ON" ]; then
	RESPAWN_WRAPPER="$SCRATCH/respawn-seat.sh"
	{
		printf '#!/bin/sh\n'
		printf 'exec %s %s "$@"\n' "$PYTHON" "$TURN_ON"
	} >"$RESPAWN_WRAPPER" || fail "could not write respawn wrapper"
	chmod +x "$RESPAWN_WRAPPER" || fail "could not chmod respawn wrapper"
	export OMP_KIT_RESPAWN_SEAT="$RESPAWN_WRAPPER"
fi
# Keep project add and the turn-on script on the one real roster: with an env
# override for the script path, the roster would otherwise resolve beside the
# wrapper in scratch and the turn-on would refuse REFUSED_NO_ROSTER.
if [ -n "$ROSTER" ]; then
	export OMP_KIT_FLEET_ROSTER="$ROSTER"
fi

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_TERMINAL_PROMPT=0
git_repo() { git -C "$REPO" "$@"; }
github_commit() {
	commit_ts=$1
	commit_msg=$2
	shift 2
	GIT_AUTHOR_DATE="$commit_ts" GIT_COMMITTER_DATE="$commit_ts" git -C "$REPO" -c user.name="live-readback" -c user.email="live-readback@example.invalid" -c core.hooksPath=/dev/null "$@" || return 1
	GIT_AUTHOR_DATE="$commit_ts" GIT_COMMITTER_DATE="$commit_ts" git -C "$REPO" -c user.name="live-readback" -c user.email="live-readback@example.invalid" -c core.hooksPath=/dev/null commit -qm "$commit_msg" || return 1
}
commit_at() {
	commit_ts=$1
	commit_msg=$2
	shift 2
	github_commit "$commit_ts" "$commit_msg" add -A "$@" || return 1
}
iso_at() { date -u -r "$1" +%Y-%m-%dT%H:%M:%SZ; }

git_repo init -q || fail "git init failed"
git_repo symbolic-ref HEAD refs/heads/main || fail "git symbolic-ref main failed"
NOW=$(date +%s)
BASE=$((NOW - 864000))
commit_at "$(iso_at "$BASE")" "plan(plan): draft [test]" || fail "draft commit failed"
for round in 1 2 3 4 5; do
	"$PYTHON" "$HELPER" review-plan "$REPO" "$round" || fail "could not edit plan review round $round"
	commit_at "$(iso_at $((BASE + round * 600)))" "plan(plan): review round $round [test]" || fail "review round $round commit failed"
done
"$PYTHON" "$HELPER" write-code "$REPO" first || fail "could not write first code"
commit_at "$(iso_at $((BASE + 7200)))" "feat: first code [test]" || fail "first code commit failed"
"$PYTHON" "$HELPER" write-beads "$REPO" || fail "could not write beads"
commit_at "$(iso_at $((BASE + 3300)))" "beads(plan): convert [test]" || fail "convert commit failed"
GIT_AUTHOR_DATE="$(iso_at $((BASE + 3600)))" GIT_COMMITTER_DATE="$(iso_at $((BASE + 3600)))" \
	git -C "$REPO" -c user.name="live-readback" -c user.email="live-readback@example.invalid" -c core.hooksPath=/dev/null \
	commit --allow-empty -qm "beads(plan): coverage check 1 [test]" || fail "coverage commit failed"
for round in 1 2 3 4 5 6 7 8; do
	"$PYTHON" "$HELPER" write-beads "$REPO" "$round" || fail "could not polish beads round $round"
	commit_at "$(iso_at $((BASE + 4000 + round * 100)))" "beads(plan): polish round $round [test]" || fail "polish round $round commit failed"
done
"$PYTHON" "$HELPER" write-code "$REPO" recent || fail "could not write recent code"
commit_at "$(iso_at $((NOW - 3600)))" "feat: recent code [test]" || fail "recent code commit failed"
HEAD_SHA=$(git_repo rev-parse HEAD) || fail "cannot read HEAD"
"$PYTHON" "$HELPER" write-receipt "$REPO" "$HEAD_SHA" || fail "cannot write local CI receipt"

score_out=$(cd "$KITREPO" && bounded 60 omp-kit planning score --repo "$REPO" --json 2>"$SCRATCH/planning-score.err")
score_rc=$?
printf '%s\n' "$score_out" >"$SCRATCH/planning-score.json"
if [ "$score_rc" -ne 0 ]; then
	fail "planning score rc=$score_rc: $score_out $(cat "$SCRATCH/planning-score.err" 2>/dev/null || true)"
fi
if ! score_check=$("$PYTHON" "$HELPER" assert-score "$SCRATCH/planning-score.json"); then
	fail "assert-score failed: $score_check"
fi
if ! printf '%s\n' "$score_check" | grep -q '^PLANNING_SCORE PASS'; then
	fail "disposable plan is not passing: $score_check"
fi
say "$score_check"

# 2. Approved expected program/model from the installed profile configuration.
model_json=$("$PYTHON" "$HELPER" profile-model "$PROFILE") || fail "profile model read failed: $model_json"
if ! printf '%s' "$model_json" | "$PYTHON" -c 'import json,sys; d=json.load(sys.stdin); raise SystemExit(0 if d.get("ok") else 1)'; then
	fail "profile $PROFILE has no approved model: $model_json"
fi
EXPECTED_MODEL=$(printf '%s' "$model_json" | "$PYTHON" -c 'import json,sys; print(json.load(sys.stdin)["model"])')
say "EXPECTED profile=$PROFILE model=$EXPECTED_MODEL"

# 3. Real startup through the installed kit.
add_out=$(cd "$KITREPO" && bounded 300 omp-kit project add "$REPO" --session "$SESSION" --workers 1 --profile "$PROFILE" --goal "$GOAL" --orientation "$ORIENTATION" --apply --yes --json 2>"$SCRATCH/project-add.err")
add_rc=$?
printf '%s\n' "$add_out" >"$SCRATCH/project-add.json"
RECEIPT=$(printf '%s' "$add_out" | "$PYTHON" -c 'import json,sys
try:
    d=json.load(sys.stdin)
except Exception:
    print("")
    raise SystemExit(0)
data=d.get("data") if isinstance(d.get("data"), dict) else {}
receipt=data.get("receipt_id")
print(receipt if isinstance(receipt,str) else "")')
DELIVERY_STATE=""
if [ "$add_rc" -ne 0 ]; then
	# A liveness-observed PARTIAL is the strongest honest outcome the installed
	# kit can give us here: the panes were created and each seat journaled its
	# own first prompt, but the assistant-side adoption proof did not settle
	# inside the deadline. Accept it only with that named state and live panes
	# proven below; any other failure stays a hard failure.
	DELIVERY_STATE=$(printf '%s' "$add_out" | "$PYTHON" -c 'import json,sys
try:
    d=json.load(sys.stdin)
except Exception:
    print("")
    raise SystemExit(0)
data=d.get("data") if isinstance(d.get("data"), dict) else {}
print(data.get("state") or "")')
	if [ "$DELIVERY_STATE" != "PARTIAL" ]; then
		fail "project add rc=$add_rc: $add_out $(cat "$SCRATCH/project-add.err" 2>/dev/null || true)"
	fi
	if [ -z "$RECEIPT" ]; then
		fail "project add reported PARTIAL without a receipt id: $add_out"
	fi
fi
summary=$("$PYTHON" "$HELPER" project-add-summary "$SCRATCH/project-add.json") || fail "project add summary invalid: $summary"
if [ "$DELIVERY_STATE" = "PARTIAL" ]; then
	# The PARTIAL report names the receipt but not the minted seats; the receipt
	# is what project add actually started, so it supplies the agent set.
	RECEIPT=$(printf '%s' "$summary" | "$PYTHON" -c 'import json,sys; print(json.load(sys.stdin)["receipt_id"])')
	summary=$("$PYTHON" "$HELPER" partial-summary "$SCRATCH/project-add.json" "$SESSION" "$STATE_ROOT/project-add-$RECEIPT.json") || fail "partial summary invalid: $summary"
fi
printf '%s\n' "$summary" >"$SCRATCH/summary.json"
RECEIPT=$(printf '%s' "$summary" | "$PYTHON" -c 'import json,sys; print(json.load(sys.stdin)["receipt_id"])')
if [ "$DELIVERY_STATE" = "PARTIAL" ]; then
	say "PROJECT_ADD PARTIAL session=$SESSION receipt=$RECEIPT (panes created; adoption unproven, liveness proven below)"
else
	say "PROJECT_ADD APPLIED session=$SESSION receipt=$RECEIPT"
fi
printf '%s' "$summary" | "$PYTHON" -c 'import json,sys
for a in json.load(sys.stdin)["agents"]:
    print(a["role"], a["name"], a["pane"])' >"$SCRATCH/agents.txt" || fail "cannot list agents"
while read -r role name pane; do
	case "$role" in
		director) DIRECTOR_NAME=$name ;;
		worker) WORKER_NAME=$name ;;
		*) fail "unexpected project add role $role" ;;
	esac
done <"$SCRATCH/agents.txt"
if [ -z "${DIRECTOR_NAME:-}" ] || [ -z "${WORKER_NAME:-}" ]; then
	fail "project add agents missing director/worker"
fi

# 4. Installed-kit readback: project status must show both live seats and the
#    director goal, and Tern inspect must show exactly the created panes.
EXPECTED="$SCRATCH/expected.json"
PANES=$("$PYTHON" "$HELPER" expected-from-summary "$SCRATCH/summary.json" "$SESSION" "$PROFILE" "$EXPECTED_MODEL" "$GOAL" "$ORIENTATION" "$EXPECTED") || fail "expected set could not be derived"
say "EXPECTED_SEATS $(wc -w <<<"$PANES" | tr -d ' ') panes=$PANES"
bounded 30 tern inspect --json >"$SCRATCH/inspect-1.json" 2>"$SCRATCH/inspect-1.err" || fail "tern inspect failed: $(cat "$SCRATCH/inspect-1.err")"
# shellcheck disable=SC2086 # PANES is the space-joined pane list by design.
inspect_panes=$("$PYTHON" "$HELPER" inspect-panes "$SCRATCH/inspect-1.json" "$REPO" $PANES) || fail "tern inspect parse failed: $inspect_panes"
printf '%s\n' "$inspect_panes" >"$SCRATCH/inspect-panes-1.json"
for pane in $PANES; do
	live=$("$PYTHON" -c 'import json,sys
d=json.load(open(sys.argv[1])); e=(d.get("expected") or {}).get(sys.argv[2]) or {}
print("yes" if e.get("found") and e.get("live") else "no")' "$SCRATCH/inspect-panes-1.json" "$pane")
	[ "$live" = "yes" ] || fail "startup pane tern:$pane is not live"
done
# 5. Per-seat program and NEXT assistant-row working-model/goal evidence.
#    Roster labels and model_change rows are not evidence; only the first
#    assistant message after the delivered goal/orientation is.
for pane in $PANES; do
	bounded 30 tern process "$pane" --json >"$SCRATCH/process-$pane.json" 2>"$SCRATCH/process-$pane.err" || true
	"$PYTHON" "$HELPER" process-summary "$SCRATCH/process-$pane.json" "$PROFILE" >"$SCRATCH/process-summary-$pane.json"
done
deadline=120
waited=0
# Map role -> block from the approved expected set.
DIRECTOR_PANE=$(printf '%s' "$summary" | "$PYTHON" -c 'import json,sys
for a in json.load(sys.stdin)["agents"]:
    if a["role"] == "director":
        print(a["block"])')
WORKER_PANE=$(printf '%s' "$summary" | "$PYTHON" -c 'import json,sys
for a in json.load(sys.stdin)["agents"]:
    if a["role"] == "worker":
        print(a["block"])')
if [ -z "$DIRECTOR_PANE" ] || [ -z "$WORKER_PANE" ]; then
	fail "cannot map roles to panes"
fi

resolve_journal() {
	journal_pane=$1
	tries=0
	while [ "$tries" -lt 60 ]; do
		journal_path=$("$PYTHON" "$HELPER" pane-session-file "$SCRATCH/inspect-panes-1.json" "$journal_pane")
		if [ -n "$journal_path" ] && [ -e "$journal_path" ]; then
			printf '%s' "$journal_path"
			return 0
		fi
		sleep 1
		tries=$((tries + 1))
		bounded 30 tern inspect --json >"$SCRATCH/inspect-refresh.json" 2>/dev/null || true
		# shellcheck disable=SC2086 # PANES is the space-joined pane list by design.
		"$PYTHON" "$HELPER" inspect-panes "$SCRATCH/inspect-refresh.json" "$REPO" $PANES >"$SCRATCH/inspect-panes-1.json" 2>/dev/null || true
	done
	printf '%s' ""
}

DIR_JOURNAL_PATH=$(resolve_journal "$DIRECTOR_PANE")
WORKER_JOURNAL_PATH=$(resolve_journal "$WORKER_PANE")
[ -n "$DIR_JOURNAL_PATH" ] || fail "director seat has no observable session file after startup"
[ -n "$WORKER_JOURNAL_PATH" ] || fail "worker seat has no observable session file after startup"

while :; do
	dir_journal=$("$PYTHON" "$HELPER" journal-next "$DIR_JOURNAL_PATH" goal "$GOAL")
	worker_journal=$("$PYTHON" "$HELPER" journal-next "$WORKER_JOURNAL_PATH" orientation "$ORIENTATION")
	dir_status=$(printf '%s' "$dir_journal" | "$PYTHON" -c 'import json,sys; print(json.load(sys.stdin).get("status"))')
	worker_status=$(printf '%s' "$worker_journal" | "$PYTHON" -c 'import json,sys; print(json.load(sys.stdin).get("status"))')
	[ "$dir_status" = "KNOWN" ] && [ "$worker_status" = "KNOWN" ] && break
	if [ "$waited" -ge "$deadline" ]; then
		printf 'FAIL LIVEREADBACK: late/unproven next assistant row: director=%s worker=%s\n' "$dir_journal" "$worker_journal" >&2
		exit 1
	fi
	sleep 1
	waited=$((waited + 1))
done
printf '%s\n' "$dir_journal" >"$SCRATCH/journal-director.json"
printf '%s\n' "$worker_journal" >"$SCRATCH/journal-worker.json"
say "NEXT_ASSISTANT_ROW director=$(printf '%s' "$dir_journal" | "$PYTHON" -c 'import json,sys; d=json.load(sys.stdin); print(d.get("combined"))') worker=$(printf '%s' "$worker_journal" | "$PYTHON" -c 'import json,sys; d=json.load(sys.stdin); print(d.get("combined"))')"

# The status check runs only after both NEXT assistant rows are proven, so a
# PARTIAL run whose goal is adopted during this wait still shows activeGoal.
status_out=$(cd "$KITREPO" && bounded 90 omp-kit project status "$SESSION" --json 2>"$SCRATCH/status-1.err")
status_rc=$?
printf '%s\n' "$status_out" >"$SCRATCH/status-1.json"
if [ "$status_rc" -gt 1 ] || [ -z "$status_out" ]; then
	fail "project status rc=$status_rc: $status_out $(cat "$SCRATCH/status-1.err" 2>/dev/null || true)"
fi
status_check=$("$PYTHON" "$HELPER" status-check "$SCRATCH/status-1.json" "$EXPECTED") || fail "project status readback refused: $status_check"
say "$status_check"

OBSERVED="$SCRATCH/observed.json"
rm -f "$OBSERVED" 2>/dev/null || true
for spec in "director:$DIRECTOR_NAME:$DIRECTOR_PANE:goal:$GOAL" "worker:$WORKER_NAME:$WORKER_PANE:orientation:$ORIENTATION"; do
	role=${spec%%:*}
	rest=${spec#*:}
	name=${rest%%:*}
	rest=${rest#*:}
	pane=${rest%%:*}
	rest=${rest#*:}
	mode=${rest%%:*}
	goal_text=${rest#*:}
	seat_json=$("$PYTHON" "$HELPER" seat-observed "$role" "$name" "tern:$pane" "$PROFILE" "$SCRATCH/inspect-panes-1.json" "$SCRATCH/process-summary-$pane.json" "$SCRATCH/journal-$role.json" "$goal_text") || fail "could not assemble $role observed seat: $seat_json"
	printf '%s\n' "$seat_json" >"$SCRATCH/observed-$role.json"
	"$PYTHON" "$HELPER" add-observed "$OBSERVED" "$SCRATCH/observed-$role.json" || fail "could not add $role observed seat"
	[ "$mode" = "" ] || true
done
"$PYTHON" "$HELPER" add-extra-observed "$OBSERVED" "$EXPECTED" "$SCRATCH/inspect-panes-1.json" || fail "could not add hidden-seat evidence"
validation=$("$PYTHON" "$HELPER" validate "$EXPECTED" "$OBSERVED")
validation_rc=$?
printf '%s\n' "$validation"
[ "$validation_rc" -eq 0 ] || fail "expected/observed mismatch refused: $validation"
# Re-check live Tern set against the approved panes (no hidden seat, nobody missing).
# This reads a fresh snapshot, not the startup one: a pane that appeared after
# startup is hidden evidence, and a startup pane that already closed is stale.
bounded 30 tern inspect --json >"$SCRATCH/inspect-recheck.json" 2>"$SCRATCH/inspect-recheck.err" || fail "tern inspect recheck failed: $(cat "$SCRATCH/inspect-recheck.err")"
# shellcheck disable=SC2086 # PANES is the space-joined pane list by design.
inspect_recheck=$("$PYTHON" "$HELPER" inspect-panes "$SCRATCH/inspect-recheck.json" "$REPO" $PANES) || fail "tern inspect recheck parse failed"
printf '%s\n' "$inspect_recheck" >"$SCRATCH/inspect-panes-recheck.json"
extras=$("$PYTHON" -c 'import json,sys; d=json.load(open(sys.argv[1])); print(" ".join(d.get("extra_panes") or []))' "$SCRATCH/inspect-panes-recheck.json")
[ -z "$extras" ] || fail "hidden live seat(s) in disposable project: $extras"

# 6. Teardown: undo our receipt, close any recorded pane still present, verify
#    stores restored, release only our scratch.
undo_out=$(cd "$KITREPO" && bounded 120 omp-kit project add "$REPO" --session "$SESSION" --undo "$RECEIPT" --yes --json 2>&1)
undo_rc=$?
printf '%s\n' "$undo_out" >"$SCRATCH/undo.json"
if [ "$undo_rc" -ne 0 ]; then
	fail "project add --undo rc=$undo_rc: $undo_out"
fi
UNDONE_FLAG=1
undo_action=$(printf '%s' "$undo_out" | "$PYTHON" -c 'import json,sys
try: print(json.load(sys.stdin)["data"]["action"])
except Exception: print("")')
[ "$undo_action" = "UNDONE" ] || fail "undo did not report UNDONE: $undo_out"
say "UNDO UNDONE receipt=$RECEIPT"

status_after=$(cd "$KITREPO" && bounded 90 omp-kit project status "$SESSION" --json 2>"$SCRATCH/status-after.err")
status_after_rc=$?
printf '%s\n' "$status_after" >"$SCRATCH/status-after.json"
[ -n "$status_after" ] || fail "project status after undo produced no output (rc=$status_after_rc)"
status_absent=$("$PYTHON" "$HELPER" check-status-unknown "$SCRATCH/status-after.json") || fail "project status after undo still reads the session: $status_absent"
say "$status_absent"

bounded 30 tern inspect --json >"$SCRATCH/inspect-after.json" 2>/dev/null || fail "tern inspect after undo failed"
for pane in $PANES; do
	if "$PYTHON" "$HELPER" any-live "$SCRATCH/inspect-after.json" "$pane" >/dev/null 2>&1; then
		fail "pane tern:$pane still live after undo"
	fi
done

release_scratch || fail "$TEARDOWN_ERRORS"
# shellcheck disable=SC2086 # PANES is the space-joined pane list by design.
teardown_check=$("$PYTHON" "$HELPER" teardown-check "$FLEET_WATCH" "$ROSTER" "$SESSION" "$REPO" "$SCRATCH" $PANES)
teardown_rc=$?
[ "$teardown_rc" -eq 0 ] || fail "teardown state dirty: $teardown_check"
say "$teardown_check"
CLEANED=1
	printf '%s session=%s seats=2/2 expected_model=%s profile=%s receipt=%s delivery=%s teardown=clean\n' \
		"$SUCCESS_PREFIX" "$SESSION" "$EXPECTED_MODEL" "$PROFILE" "$RECEIPT" "${DELIVERY_STATE:-APPLIED}"
	exit 0

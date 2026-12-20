#!/bin/sh
# br-shim.sh — ID1 identity, TRACKLEASE1 reservation and CREATEBUDGET1 create guards.
# Installed as `br` ahead of the real binary on an agent pane's PATH. Fleet
# invocations carry --actor "$AGENT_NAME": appended when absent, enforced when
# present. Fleet mutations require the pane identity (AGENT_NAME); no Agent
# Mail registration is read (AMPROBE1). Foreign DB custody refuses writes;
# foreign export-only custody permits restricted DB-only writes.
# Physically owned native fixtures need no pane identity.
# Real binary resolution: $BR_REAL, else the first `br` on PATH with this
# shim's own directory removed. Runtime dependencies: POSIX sh, awk, git, python3, and omp-kit for
# Board reservations and the create guard.
set -u

fail() {
	printf 'br-shim: %s\n' "$1" >&2
	exit 4
}


found=""
prev=""
for arg in "$@"; do
	if [ "$prev" = "--actor" ]; then
		found="$arg"
		prev=""
		continue
	fi
	# BRSHIMSEP1 (ompkit-d4uv3): only words before the first `--`
	# end-of-options separator are options. Words after it are literal
	# ids, so a `--actor` there is data, never the fleet identity.
	case "$arg" in
		--) break ;;
		--actor) prev="--actor" ;;
		--actor=*) found="${arg#--actor=}" ;;
	esac
done

real="${BR_REAL:-}"
real_from_path=0
if [ -z "$real" ]; then
	real_from_path=1
	self_dir=$(dirname -- "$0") || fail "BR_SHIM_NO_REAL_BR cannot resolve shim directory"
	case "$self_dir" in
		/*) ;;
		*) self_dir="$PWD/$self_dir" ;;
	esac
	rest=$(printf '%s' "${PATH:-}" | awk -v RS=: -v self="$self_dir" '$0 != self' | paste -sd: -) || fail "BR_SHIM_NO_REAL_BR cannot filter PATH"
	real=$(PATH="$rest" command -v br) || fail "BR_SHIM_NO_REAL_BR no real br beyond the shim on PATH"
fi
self_path=$0
case "$self_path" in
	/*) ;;
	*) self_path="$PWD/$self_path" ;;
esac
while [ -L "$self_path" ]; do
	link=$(readlink "$self_path") || break
	case "$link" in
		/*) self_path="$link" ;;
		*) self_path="$(dirname -- "$self_path")/$link" ;;
	esac
done
if [ "$real" = "$self_path" ]; then
	fail "BR_SHIM_LOOP refusing to exec the shim itself (no real br beyond it on PATH)"
fi
# SHIMCHAIN1 (ompkit-fp72.120.16.247): a grade_wave grader dispatcher (<scratch>/bin/br) resets AGENT_NAME to its
# BAKED_AGENT and execs its BAKED_REAL. When that delegate is itself a pane shim, judging here as well would put two
# identities on one call: this shim appended --actor <AGENT_NAME>, and the inner shim refused it for the dispatcher's
# identity (BR_SHIM_ACTOR_MISMATCH), so every grader read through PATH br failed. Such a chain is judged once, by the
# inner shim under the dispatcher's identity: pass the arguments through untouched. The dispatcher is recognized by
# the header grade_wave writes (BAKED_AGENT and a single-quoted BAKED_REAL in its first lines) and only when
# BAKED_REAL resolves to a br-shim.sh; any other next hop keeps this shim's full policy. An explicit BR_REAL is the
# caller's chosen backend and is never inspected, so that path costs no extra process.
if [ "$real_from_path" = 1 ] && [ -f "$real" ] && [ "$(head -c 2 "$real" 2>/dev/null)" = '#!' ]; then
	chain_delegate=$(awk 'BEGIN { q = sprintf("%c", 39) } NR > 12 { exit } /^BAKED_AGENT = / { agent = 1 } /^BAKED_REAL = / { value = substr($0, 14) } END { if (agent && length(value) > 2 && substr(value, 1, 1) == q && substr(value, length(value), 1) == q) print substr(value, 2, length(value) - 2) }' "$real" 2>/dev/null) || chain_delegate=""
	case "$chain_delegate" in
		/*)
			while [ -L "$chain_delegate" ]; do
				link=$(readlink "$chain_delegate") || break
				case "$link" in
					/*) chain_delegate="$link" ;;
					*) chain_delegate="$(dirname -- "$chain_delegate")/$link" ;;
				esac
			done
			case "$chain_delegate" in
				*/br-shim.sh) exec "$real" "$@" ;;
			esac ;;
	esac
fi
# SHIMHELP1 (ompkit-kup44.9): help and version output cannot touch a tracker, so run the real br
# before any identity or reservation check. prompt_lint T1 probes `br update --help` in exports
# Agent Mail has never seen; gating it refused every orchestration commit. Only exact help shapes
# qualify: a list that also carries a subcommand's real arguments keeps the ordinary policy.
shim_help=0
case "$#:${1:-}:${2:-}" in
	1:--help:|1:-h:|1:--version:|1:-V:|1:help:) shim_help=1 ;;
	2:help:-*) ;;
	2:help:*) shim_help=1 ;;
	2:-*) ;;
	2:*:--help|2:*:-h) shim_help=1 ;;
esac
if [ "$shim_help" = 1 ]; then
	exec "$real" "$@"
fi
# SYNC1 box 4: run the close gate at review entry and every close route.
# Author handoff is not grading; closed status updates use the close stage
# so they retain ownership, publication and Lesson requirements.
 gate_sub=""; gate_id=""; gate_status=""; gate_db=""; gate_claim=0; gate_skip=0; gate_content=0; gate_reason=""; gate_want_reason=0; gate_tcomment=""; gate_want_tcomment=0
gate_comment_id=""; gate_pos_comment=""; gate_literal=0
gate_close_help=0; gate_changes_close_labels=0
gate_extra_ids=0; gate_model_ids=""
gate_index=0; gate_file=0; gate_want_file=0; gate_file_index=0; gate_file_form=""; gate_file_path=""
gate_no_auto_flush=0; gate_no_auto_import=0; gate_unsafe_export_mode=0
 for gate_arg in "$@"; do
	gate_index=$((gate_index + 1))
 	if [ "$gate_skip" = 1 ]; then
 		if [ "$gate_want_reason" = 1 ]; then gate_reason="$gate_arg"; gate_want_reason=0; fi
 		if [ "$gate_want_tcomment" = 1 ]; then gate_tcomment="$gate_arg"; gate_want_tcomment=0; fi
		if [ "$gate_want_file" = 1 ]; then
			gate_file=1; gate_file_index=$gate_index; gate_file_form=""; gate_file_path=$gate_arg; gate_want_file=0
		fi
 		gate_skip=0; continue; fi
	gate_kind=$gate_arg
	if [ "$gate_literal" = 1 ]; then gate_kind=""; fi
	case "$gate_kind" in
		--) case "$gate_sub:$gate_id" in comments:add|close:*|update:*) gate_literal=1 ;; esac ;;
		--help|-h) gate_close_help=1 ;;
		--add-label|--set-labels|--labels) gate_changes_close_labels=1; gate_content=1; gate_skip=1 ;;
		--add-label=*|--set-labels=*|--labels=*) gate_changes_close_labels=1; gate_content=1;;
		--bypass-reason) gate_skip=1 ;;
 		--status|--db)
 			case "$gate_arg" in
 				--status) gate_status="next" ;;
 				--db) gate_db="next" ;;
 			esac ;;
		-s) gate_status="next" ;;
		-s?*) gate_status=${gate_arg#-s}; gate_status=${gate_status#=} ;;
		-d|--description|--body|--description-file|--design|--acceptance-criteria|--acceptance|--acceptance-file|--prerequisites|--check-acceptance|--uncheck-acceptance|--add-acceptance|-p|--priority|-t|--type|--assignee|--owner|--if-unchanged|--due|--defer|--estimate|--remove-label|--parent|--external-ref|--source-repo|--source-repo-path|--agent-context|--session|--agent-name|--harness|--model)
			gate_skip=1
			case "$gate_arg" in
				-d|--description|--body|--description-file|--acceptance-criteria|--acceptance|--add-acceptance|--set-labels|--add-label|--remove-label|-t|--type)
					gate_content=1 ;;
			esac ;;
		--actor|--author|--lock-timeout|-m|--message|--content|--comment|--reason|-r|--transition-comment|--notes|--append-notes|--title|-f|--file)
			gate_skip=1
			case "$gate_arg" in --title) gate_content=1 ;; esac
 			case "$gate_arg" in
				-m|--message|--content|--comment|--reason|-r|--notes|--append-notes) gate_want_reason=1 ;;
				-f|--file) gate_want_file=1 ;;
 				--transition-comment) gate_want_tcomment=1 ;;
 			esac ;;
		--file=*|-f?*)
			gate_file=1; gate_file_index=$gate_index
			case "$gate_arg" in
				--file=*) gate_file_form="--file="; gate_file_path=${gate_arg#--file=} ;;
				*) gate_file_form="-f"; gate_file_path=${gate_arg#-f} ;;
			esac ;;
		--actor=*|--author=*|--lock-timeout=*|--db=*|--status=*|-m*|--message=*|--content=*|--comment=*|--reason=*|--notes=*|--append-notes=*|--transition-comment=*)
 			case "$gate_arg" in
 				--status=*) gate_status="${gate_arg#--status=}" ;;
 				--db=*) gate_db="${gate_arg#--db=}" ;;
 				--transition-comment=*) gate_tcomment="${gate_arg#--transition-comment=}" ;;
				-m*|--message=*|--content=*|--comment=*|--reason=*|--notes=*|--append-notes=*) gate_reason="${gate_arg#*=}"; gate_reason="${gate_reason#-m}" ;;
 			esac ;;
 		--title=*|--description=*|--body=*|--description-file=*|--acceptance-criteria=*|--acceptance=*|--add-acceptance=*|--remove-label=*|--type=*)
			gate_content=1 ;;
		--claim) gate_claim=1 ;;
		--no-auto-flush) gate_no_auto_flush=1 ;;
		--no-auto-import) gate_no_auto_import=1 ;;
		--no-db|--no-db=*|--no-auto-flush=*|--no-auto-import=*) gate_unsafe_export_mode=1 ;;
		-*) ;;
		*)
			if [ "$gate_status" = "next" ]; then gate_status="$gate_arg";
			elif [ "$gate_db" = "next" ]; then gate_db="$gate_arg";
			elif [ -z "$gate_sub" ]; then gate_sub="$gate_arg";
			elif [ -z "$gate_id" ]; then gate_id="$gate_arg"; gate_model_ids="$gate_arg";
			elif [ "$gate_sub" = comments ] && [ "$gate_id" = add ]; then
				if [ -z "$gate_comment_id" ]; then gate_comment_id=$gate_arg;
				else gate_pos_comment="${gate_pos_comment:+$gate_pos_comment }$gate_arg"; fi
			elif [ "$gate_sub" = update ] || [ "$gate_sub" = close ]; then
				[ "$gate_sub" != update ] || gate_extra_ids=1
				gate_model_ids="$gate_model_ids
$gate_arg"
			fi ;;
	esac
done
tracker_write=0
case "$gate_sub" in
	create|update|close|reopen|delete) tracker_write=1 ;;
	comments) [ "$gate_id" = "add" ] && tracker_write=1 ;;
	dep|label)
		case "$gate_id" in add|remove) tracker_write=1 ;; esac
		;;
esac
if [ "$gate_sub" = "sync" ]; then
	sync_reconcile=0; sync_requires_apply=0; sync_apply=0; sync_dry_run=0
	for sync_arg in "$@"; do
		case "$sync_arg" in
			--flush-only|--import-only|--merge) tracker_write=1 ;;
			--reconcile) sync_reconcile=1 ;;
			--reconcile-additive|--migrate-source-repo-path) sync_requires_apply=1 ;;
			--apply) sync_apply=1 ;;
			--dry-run) sync_dry_run=1 ;;
		esac
	done
	if [ "$sync_reconcile" = 1 ] && [ "$sync_dry_run" = 0 ]; then tracker_write=1; fi
	if [ "$sync_requires_apply" = 1 ] && [ "$sync_apply" = 1 ]; then tracker_write=1; fi
fi
# DBLITERAL1 (ompkit-nxlx1): an unexpanded `$NAME` in the tracker path made br create a whole new beads
# database named `$DB` at the omp-kit root three times (2026-10-21, 10-31, 11-01); each copy blocked every
# build wave as checkout dirt. Refuse before br runs, for every subcommand and both ways of naming the path.
for shim_db in "$gate_db" "${BEADS_DB:-}"; do
	case "$shim_db" in
		*'$'*) fail "BR_SHIM_DB_LITERAL refusing tracker path '$shim_db': it holds an unexpanded \$ variable, and br would create a new database there" ;;
	esac
done
# CLAIMMODEL1: only admitted native claim/close/release invocations enter this private
# callee. It adds evidence, never admission, and preserves native argv and standard IO.
native_exec() {
	model_kind=""
	case "$gate_sub:$gate_claim:$gate_status" in
		update:1:*) model_kind=claim ;;
		close:*:*|update:*:closed) model_kind=close ;;
		update:*:open|reopen:*:*) model_kind=release ;;
	esac
	if [ -n "$model_kind" ] && [ -n "$gate_model_ids" ]; then
		model_helper="$(dirname -- "$self_path")/model-mutation.py"
		if [ -f "$model_helper" ] && command -v python3 >/dev/null 2>&1; then
			model_tracker=${tracker_db_path:-${gate_db:-${BEADS_DB:-${fixture_project:-$PWD}/.beads/beads.db}}}
			model_actor=${found:-${AGENT_NAME:-UNKNOWN}}
			exec python3 -I -c 'import runpy, sys; helper = sys.argv.pop(1); runpy.run_path(helper, run_name="__main__")' "$model_helper" --kind "$model_kind" --tracker "$model_tracker" --actor "$model_actor" --beads "$gate_model_ids" -- "$real" "$@"
		fi
	fi
	exec "$real" "$@"
}
# SHIMHERMETIC1: an owned native fixture has no pane identity requirement. Resolve the
# actual selected destinations before considering this exception, never just cwd.
# AMPROBE1: never ask Agent Mail who the pane is. An explicit caller workspace
# (OMP_KIT_CASE_CWD) that owns the fixture is the hermetic opt-in: the write goes
# straight to br. An implicit match — the gate export's TMPDIR under var/agent-tmp,
# with no declared workspace — keeps fleet policy (actor, parent-block, reservations)
# and still does not ask who the pane is. That implicit path is what a fresh-gate
# export hits; skipping it there dropped PARENTBLOCK1 and actor checks.
fixture_project=""
fixture_scope="$(dirname -- "$self_path")/br-fixture-scope.py"
if [ -f "$fixture_scope" ]; then
	fixture_cwd=$PWD
	fixture_project=$(CDPATH='' cd -- "$(dirname -- "$self_path")" && python3 ./br-fixture-scope.py "$fixture_cwd" "$@") || fixture_project=""
fi
if [ -n "$fixture_project" ]; then
	if [ -n "${OMP_KIT_CASE_CWD:-}" ] || [ -z "${AGENT_NAME:-}" ] || [ "$tracker_write" != 1 ]; then
		native_exec "$@"
	fi
fi
# EVALIDENTITY1 (ompkit-1ra0d.221.2): an eval kernel carries PI_SESSION_FILE but neither AGENT_NAME
# nor TERN_PANE (omp's kernel env allowlist drops both). When AGENT_NAME is unset, resolve this
# seat the same way land does — one kit helper, src/seat-from-session.ts, which maps the session
# file to its single live Tern pane and that pane to its Agent Mail name. Anything but one clean
# name leaves AGENT_NAME unset and the refusal below stands, never a guess.
if [ -z "${AGENT_NAME:-}" ] && [ -n "${PI_SESSION_FILE:-}" ]; then
	shim_seat_kit=""
	shim_seat_dir=$(dirname -- "$self_path") || shim_seat_dir=""
	if [ -n "$shim_seat_dir" ]; then
		shim_seat_kit=$(CDPATH='' cd -- "$shim_seat_dir/.." && pwd) || shim_seat_kit=""
	fi
	shim_seat_name=""
	if [ -n "$shim_seat_kit" ] && [ -f "$shim_seat_kit/src/seat-from-session.ts" ] && command -v bun >/dev/null 2>&1; then
		shim_seat_name=$(bun run --no-env-file --config=/dev/null "$shim_seat_kit/src/seat-from-session.ts" 2>/dev/null) || shim_seat_name=""
	fi
	shim_seat_nl='
'
	case "$shim_seat_name" in
		""|*"$shim_seat_nl"*) ;;
		*) AGENT_NAME="$shim_seat_name"; export AGENT_NAME ;;
	esac
fi
if [ -z "${AGENT_NAME:-}" ]; then
	fail "BR_SHIM_IDENTITY_REQUIRED refusing to run br without AGENT_NAME (pane identity not resolved at spawn)"
fi
shim_nl='
'
case "$AGENT_NAME" in
	*"$shim_nl"*) fail "BR_SHIM_IDENTITY_REQUIRED AGENT_NAME must be one line" ;;
esac
if [ -n "$found" ] && [ "$found" != "$AGENT_NAME" ]; then
	fail "BR_SHIM_ACTOR_MISMATCH refusing --actor $found for pane identity $AGENT_NAME"
fi
tracker_db_only=0
if [ "$tracker_write" = 1 ]; then
	tracker_db=${gate_db:-${BEADS_DB:-}}
	if [ -n "$tracker_db" ]; then
		case "$tracker_db" in
			/*) tracker_db_path=$tracker_db ;;
			*) tracker_db_path="$PWD/$tracker_db" ;;
		esac
		tracker_db_dir=$(dirname -- "$tracker_db_path") || fail "BR_SHIM_RESERVATION_UNKNOWN cannot resolve tracker database directory"
		if [ "$(basename -- "$tracker_db_dir")" = ".beads" ]; then
			tracker_project=$(CDPATH='' cd -- "$tracker_db_dir/.." && pwd) || fail "BR_SHIM_RESERVATION_UNKNOWN cannot resolve tracker project root"
		else
			tracker_project=$(git -C "$tracker_db_dir" rev-parse --show-toplevel 2>/dev/null) || fail "BR_SHIM_RESERVATION_UNKNOWN cannot resolve project root from tracker database"
		fi
	else
		tracker_project=$(git rev-parse --show-toplevel 2>/dev/null) || fail "BR_SHIM_RESERVATION_UNKNOWN cannot resolve tracker project root"
	fi
	tracker_db_path=${tracker_db_path:-"$tracker_project/.beads/beads.db"}
	# AMPROBE1/NOAM2: reservations come from the Board through omp-kit; the pane identity is not looked up in
	# Agent Mail, which is retired and never probed.
	reservation_self_dir=$(dirname -- "$self_path") || fail "BR_SHIM_RESERVATION_UNKNOWN cannot resolve reservation authority"
	reservation_kit_root=$(CDPATH='' cd -- "$reservation_self_dir/.." && pwd) || fail "BR_SHIM_RESERVATION_UNKNOWN cannot resolve reservation authority"
	command -v python3 >/dev/null 2>&1 || fail "BR_SHIM_RESERVATION_UNKNOWN python3 is required to read Board reservations"
	# A fixture may copy the shim into its own bin without the kit beside it: use kitlib_run when it is
	# beside the shim or in the kit's scripts directory, and otherwise fall back to a bounded subprocess
	# with the same 60 s deadline, so the read never runs unbounded.
	reservation_kitlib=""
	for reservation_candidate in "$reservation_self_dir" "$reservation_kit_root/scripts"; do
		if [ -f "$reservation_candidate/kitlib_run.py" ]; then reservation_kitlib=$reservation_candidate; break; fi
	done
	reservation_read() {
		python3 -c '
import fnmatch, json, math, os, subprocess, sys
from datetime import datetime, timezone
kitlib = sys.argv[1]
project = sys.argv[2]
agent = sys.argv[3]
argv = sys.argv[4:]
env = dict(os.environ)
if kitlib:
    sys.path.insert(0, kitlib)
    from kitlib_run import run as bounded_run
    bounded = bounded_run(argv, deadline_s=60, cwd=project, env=env, max_output_bytes=4 * 1024 * 1024)
    out, err, rc = bounded.stdout, bounded.stderr, bounded.rc
    exceeded = bounded.timed_out or bounded.truncated or rc is None
else:
    try:
        finished = subprocess.run(argv, cwd=project, env=env, capture_output=True, timeout=60)
        out, err, rc = finished.stdout, finished.stderr, finished.returncode
        exceeded = False
    except subprocess.TimeoutExpired:
        out, err, rc = b"", b"", None
        exceeded = True
if exceeded:
    sys.stderr.write("Board reservation read exceeded its execution bounds\n")
    sys.exit(2)
if rc != 0:
    sys.stderr.write(err.decode("utf-8", "replace"))
    sys.stderr.write(out.decode("utf-8", "replace"))
    sys.stderr.write("Board reservation read failed (rc=%d)\n" % rc)
    sys.exit(2)
try:
    envelope = json.loads(out.decode("utf-8"))
except Exception as error:
    sys.stderr.write("unparseable Board reservation answer: %s\n" % error)
    sys.exit(2)
if not isinstance(envelope, dict) or envelope.get("ok") is not True:
    sys.stderr.write("Board reservation answer is not ok\n")
    sys.exit(2)
data = envelope.get("data")
if not isinstance(data, dict) or not isinstance(data.get("holds"), list):
    sys.stderr.write("Board reservation answer has no holds list\n")
    sys.exit(2)
now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
candidates = (".beads/issues.jsonl", ".beads/beads.db")
rows = []
for hold in data["holds"]:
    if not isinstance(hold, dict):
        sys.stderr.write("malformed Board hold\n")
        sys.exit(2)
    path, holder, hold_id, until = hold.get("path"), hold.get("holder"), hold.get("id"), hold.get("until")
    if not isinstance(path, str) or not isinstance(holder, str) or not isinstance(hold_id, str) or isinstance(until, bool) or not isinstance(until, (int, float)) or not math.isfinite(until):
        sys.stderr.write("malformed Board hold fields\n")
        sys.exit(2)
    if any(separator in value for value in (path, holder, hold_id) for separator in ("\t", "\n", "\r")):
        sys.stderr.write("malformed Board hold characters\n")
        sys.exit(2)
    if not hold.get("exclusive"):
        continue
    if holder.lower() == agent.lower():
        continue
    if until <= now_ms:
        continue
    for candidate in candidates:
        if fnmatch.fnmatchcase(candidate, path):
            expires = datetime.fromtimestamp(until / 1000, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            rows.append("%s\t%s\t%s\t%s" % (candidate, holder, hold_id, expires))
for row in rows:
    print(row)
' "$reservation_kitlib" "$tracker_project" "$AGENT_NAME" "$@"
	}
	# NOAM2: prefer the omp-kit on PATH, which the gate-plane probe points at a clean
	# reservations wrapper; fall back to the kit beside the shim when PATH has none.
	reservation_cli=""
	if command -v omp-kit >/dev/null 2>&1; then
		reservation_cli=$(command -v omp-kit)
	elif [ -x "$reservation_kit_root/bin/omp-kit" ]; then
		reservation_cli="$reservation_kit_root/bin/omp-kit"
	fi
	if [ -n "$reservation_cli" ]; then
		reservation_out=$(reservation_read "$reservation_cli" reservations --json --project "$tracker_project" 2>&1)
		reservation_rc=$?
	elif [ -f "$reservation_kit_root/src/cli.ts" ] && command -v bun >/dev/null 2>&1; then
		reservation_out=$(reservation_read bun run --no-env-file --config=/dev/null "$reservation_kit_root/src/cli.ts" reservations --json --project "$tracker_project" 2>&1)
		reservation_rc=$?
	else
		fail "BR_SHIM_RESERVATION_UNKNOWN Board reservation authority unavailable; install omp-kit or provide the source checkout's existing Bun runtime"
	fi
	[ "$reservation_rc" -eq 0 ] || fail "BR_SHIM_RESERVATION_UNKNOWN Board reservation read failed for $tracker_project (rc=$reservation_rc): $reservation_out"
	if [ -n "$reservation_out" ]; then
		tracker_tab=$(printf '\t')
		reservation_old_ifs=$IFS
		IFS=$shim_nl
		set -f
		for reservation_row in $reservation_out; do
			reservation_path=${reservation_row%%"$tracker_tab"*}
			reservation_rest=${reservation_row#*"$tracker_tab"}
			reservation_holder=${reservation_rest%%"$tracker_tab"*}
			reservation_rest=${reservation_rest#*"$tracker_tab"}
			reservation_id=${reservation_rest%%"$tracker_tab"*}
			reservation_expires=${reservation_rest#*"$tracker_tab"}
			case "$reservation_path" in
				.beads/issues.jsonl) tracker_db_only=1 ;;
				.beads/beads.db)
					IFS=$reservation_old_ifs
					set +f
					fail "BR_SHIM_TRACKER_RESERVED path=$reservation_path holder=$reservation_holder reservation=$reservation_id expires=$reservation_expires" ;;
				*)
					IFS=$reservation_old_ifs
					set +f
					fail "BR_SHIM_RESERVATION_UNKNOWN unexpected tracker hold path: $reservation_path" ;;
			esac
		done
		IFS=$reservation_old_ifs
		set +f
	fi
fi
# TRACKERLEASE1: JSONL custody is not database custody. Restrict execution before
# create admission/delegation as well as the final exec. Prefixing keeps native
# flags ahead of a literal `--`; preserve the recorded comment-file position.
if [ "$tracker_db_only" = 1 ]; then
	if [ "$gate_sub" = sync ] || [ "$gate_unsafe_export_mode" = 1 ]; then
		fail "BR_SHIM_TRACKER_RESERVED export lease forbids explicit sync or JSONL-only/ambiguous export modes"
	fi
	if [ "$gate_no_auto_flush" = 0 ]; then
		set -- --no-auto-flush "$@"
		if [ "$gate_file" = 1 ]; then gate_file_index=$((gate_file_index + 1)); fi
	fi
	if [ "$gate_no_auto_import" = 0 ]; then
		set -- --no-auto-import "$@"
		if [ "$gate_file" = 1 ]; then gate_file_index=$((gate_file_index + 1)); fi
	fi
fi
if [ "$gate_sub" = "create" ]; then
	create_guard="$(dirname -- "$self_path")/br-create-guard.py"
	[ -f "$create_guard" ] || fail "BR_CREATE_ADMISSION_UNKNOWN creation guard is missing: $create_guard"
	if [ -n "$found" ]; then
		BR_SHIM_REAL="$real" BR_SHIM_DB="$tracker_db_path" BR_SHIM_PROJECT="$tracker_project" \
			BR_SHIM_AGENT="$AGENT_NAME" BR_SHIM_ENTRY="$0" exec python3 "$create_guard" "$@"
	else
		BR_SHIM_REAL="$real" BR_SHIM_DB="$tracker_db_path" BR_SHIM_PROJECT="$tracker_project" \
			BR_SHIM_AGENT="$AGENT_NAME" BR_SHIM_ENTRY="$0" exec python3 "$create_guard" "$@" --actor "$AGENT_NAME"
	fi
fi

# Native preflight retains ownership, readiness and authorization checks.
if [ "$gate_sub" = "update" ] && [ -n "$gate_id" ] && [ "$gate_claim" = 1 ]; then
	[ "$gate_extra_ids" = 0 ] || fail "BR_SHIM_CLAIM_UNKNOWN multi-ID claims are unsupported; claim one bead per invocation"
	claim_self_dir=$(dirname -- "$self_path") || fail "BR_SHIM_CLAIM_UNKNOWN cannot resolve claim authority"
	claim_kit_root=$(CDPATH='' cd -- "$claim_self_dir/.." && pwd) || fail "BR_SHIM_CLAIM_UNKNOWN cannot resolve claim authority"
	command -v python3 >/dev/null 2>&1 || fail "BR_SHIM_CLAIM_UNKNOWN python3 is required to read native claim authority"
	claim_preflight() {
		python3 -c '
import os, sys
sys.path.insert(0, sys.argv[1])
from kitlib_run import run
result = run(sys.argv[3:], deadline_s=60, cwd=sys.argv[2], env=dict(os.environ), max_output_bytes=4 * 1024 * 1024)
sys.stderr.buffer.write(result.stderr)
if result.timed_out or result.truncated or result.rc is None:
    sys.stderr.write("BR_SHIM_CLAIM_UNKNOWN native claim authority exceeded its execution bounds\n")
    sys.exit(2)
sys.stdout.buffer.write(result.stdout)
sys.exit(result.rc if result.rc >= 0 else 2)
' "$claim_self_dir" "$tracker_project" "$@"
	}
	claim_cli=""
	if [ -x "$claim_kit_root/bin/omp-kit" ]; then
		claim_cli="$claim_kit_root/bin/omp-kit"
	elif command -v omp-kit >/dev/null 2>&1; then
		claim_cli=$(command -v omp-kit)
	fi
	if [ -n "$claim_cli" ]; then
		claim_probe=$(BEADS_DB="$tracker_db_path" BR_REAL="$real" claim_preflight "$claim_cli" preflight claim "$gate_id" --project "$tracker_project" --actor "$AGENT_NAME" --json)
		claim_rc=$?
	elif [ -f "$claim_kit_root/src/cli.ts" ] && command -v bun >/dev/null 2>&1; then
		claim_probe=$(BEADS_DB="$tracker_db_path" BR_REAL="$real" claim_preflight bun run --no-env-file --config=/dev/null "$claim_kit_root/src/cli.ts" preflight claim "$gate_id" --project "$tracker_project" --actor "$AGENT_NAME" --json)
		claim_rc=$?
	else
		fail "BR_SHIM_CLAIM_UNKNOWN native claim authority unavailable; install omp-kit or provide the source checkout's existing Bun runtime"
	fi
	claim_verdict=$(printf '%s' "$claim_probe" | python3 -c 'import runpy, sys; sys.path.insert(0, sys.argv[1]); sys.argv = sys.argv[2:]; runpy.run_path(sys.argv[0], run_name="__main__")' "$claim_self_dir" "$claim_self_dir/claim_verdict.py" "$gate_id" "$claim_rc") || fail "BR_SHIM_CLAIM_UNKNOWN native claim authority failed or returned an incomplete verdict (rc=$claim_rc)"
	[ "$claim_verdict" = "PASS" ] || fail "$claim_verdict"
fi

# REPLAYABLE1: claim, explicit activation, and review entry require replayable acceptance.
# Review entry runs full admission including AC phase and pregrade; claim and activation
# run the replayability predicate before native mutation.
# An unverified explicit activation must not reach the native tracker.
if [ "$gate_sub" = "update" ] && [ -n "$gate_id" ] && { [ "$gate_claim" = 1 ] || [ "$gate_status" = "in_review" ] || [ "$gate_status" = "in_progress" ] || [ "$gate_content" = 1 ]; }; then
	if [ "$gate_status" = "in_progress" ] && [ "$gate_extra_ids" != 0 ]; then
		fail "REFUSED_NOT_REPLAYABLE explicit in_progress checks one bead per invocation"
	fi
	replay_lint="$(dirname -- "$self_path")/br-update-lint.py"
	if [ -f "$replay_lint" ] && command -v python3 >/dev/null 2>&1; then
		if [ "$gate_status" = "in_review" ] || [ "$gate_content" = 1 ]; then
			BR_UPDATE_REAL="$real" BR_UPDATE_PROJECT="$tracker_project" BR_UPDATE_DB="$tracker_db_path" BR_UPDATE_REPLAYABLE_ONLY=0 \
				python3 "$replay_lint" update "$gate_id" "$@"
		else
			BR_UPDATE_REAL="$real" BR_UPDATE_PROJECT="$tracker_project" BR_UPDATE_DB="$tracker_db_path" BR_UPDATE_REPLAYABLE_ONLY=1 \
				python3 "$replay_lint" update "$gate_id" "$@"
		fi
		replay_rc=$?
		case "$replay_rc" in
			0) ;;
			4) exit 4 ;;
			*)
				if [ "$gate_status" = "in_progress" ]; then
					fail "REPLAYABLE_GATE_UNVERIFIED update lint rc=$replay_rc; explicit in_progress refused"
				fi
				echo "br-shim: REPLAYABLE_GATE_UNVERIFIED update lint rc=$replay_rc, passing through" >&2 ;;
		esac
	else
		if [ "$gate_status" = "in_progress" ]; then
			fail "REPLAYABLE_GATE_UNVERIFIED update lint or python3 absent; explicit in_progress refused"
		fi
		echo "br-shim: REPLAYABLE_GATE_UNVERIFIED update lint or python3 absent, passing through" >&2
	fi
fi

gate_fire=0
gate_guard_sub=$gate_sub
if [ "$gate_sub" = "close" ]; then gate_fire=1; fi
if [ "$gate_sub" = "update" ] && [ -n "$gate_id" ] && [ "$gate_status" = "in_review" ]; then gate_fire=1; fi
if [ "$gate_sub" = "update" ] && [ "$gate_status" = "closed" ]; then gate_fire=1; gate_guard_sub=close; fi
 if [ "$gate_fire" = 1 ]; then
 	gate_guard="$(dirname -- "$self_path")/close-guard.sh"
 	gate_comment="${gate_tcomment:-$gate_reason}"
	if [ "$gate_guard_sub" = close ]; then
		[ "${gate_close_help:-0}" = 0 ] || exec "$real" "$@"
		[ -n "$gate_id" ] || fail "DESIGNGATE1 close needs a literal bead id; last-touched is not checked"
		[ "${gate_changes_close_labels:-0}" = 0 ] || fail "DESIGNGATE1 apply label changes separately before closing"
	fi
 	if [ -f "$gate_guard" ]; then
		printf '%s\n' "$gate_model_ids" | while IFS= read -r gate_target; do
			[ -n "$gate_target" ] || exit 4
			BR_REAL="$real" sh "$gate_guard" "$gate_target" --sub "$gate_guard_sub" \
				${gate_db:+--db} ${gate_db:+"$gate_db"} ${gate_comment:+--reason} ${gate_comment:+"$gate_comment"} || exit "$?"
		done || exit "$?"
 	else
		[ "$gate_guard_sub" != close ] || fail "DESIGNGATE1 close guard unavailable"
		echo "br-shim: close-guard absent, skipping review gate" >&2
	fi
 fi
# LANESPLIT1b: the source checkout's own measured ledger, never the metadata tracker's.
handoff_review=0
if [ "$gate_sub" = update ] && [ "$gate_status" = in_review ]; then handoff_review=1; fi
handoff_probe=$handoff_review
if [ "$gate_sub" = comments ] && [ "$gate_id" = add ] && [ "$gate_file" = 1 ]; then handoff_probe=1; fi
case "$gate_tcomment$shim_nl$gate_reason$shim_nl$gate_pos_comment" in *DONE*) handoff_probe=1 ;; esac
if { [ "$gate_sub" = update ] || { [ "$gate_sub" = comments ] && [ "$gate_id" = add ]; }; } && [ "$handoff_probe" = 1 ]; then
	handoff_helper="$(dirname -- "$self_path")/br-update-lint.py"
	if [ ! -f "$handoff_helper" ] || ! command -v python3 >/dev/null 2>&1; then
		fail "HANDOFF_UNGATED admission helper unavailable; run in the source checkout: sh scripts/fresh-gate.sh --commit <sha>"
	fi
	BR_HANDOFF_REAL=$real
	BR_HANDOFF_TRACKER=$tracker_project
	BR_HANDOFF_DB=$tracker_db_path
	BR_HANDOFF_BEAD=$gate_id
	BR_HANDOFF_SUBCOMMAND=$gate_sub
	if [ "$gate_sub" = comments ]; then BR_HANDOFF_BEAD=$gate_comment_id
	elif [ "$gate_extra_ids" != 0 ]; then BR_HANDOFF_BEAD=""
	fi
	export BR_HANDOFF_REAL BR_HANDOFF_TRACKER BR_HANDOFF_DB BR_HANDOFF_BEAD BR_HANDOFF_SUBCOMMAND
	if [ "$gate_sub" = comments ] && [ "$gate_file" = 1 ]; then
		if [ -n "$found" ]; then
			BR_HANDOFF_PROJECT="$PWD" python3 "$handoff_helper" handoff-file "$gate_file_index" "$gate_file_form" "$gate_file_path" "$gate_tcomment" "$gate_reason$shim_nl$gate_pos_comment" "$real" "$@"
		else
			BR_HANDOFF_PROJECT="$PWD" python3 "$handoff_helper" handoff-file "$gate_file_index" "$gate_file_form" "$gate_file_path" "$gate_tcomment" "$gate_reason$shim_nl$gate_pos_comment" "$real" "$@" --actor "$AGENT_NAME"
		fi
		exit "$?"
	fi
	handoff_source_cwd=$PWD
	(cd -- "${handoff_helper%/*}" && BR_HANDOFF_PROJECT="$handoff_source_cwd" python3 ./br-update-lint.py handoff "$handoff_review" "$gate_tcomment" "$gate_reason$shim_nl$gate_pos_comment" "$@")
	handoff_rc=$?
	case "$handoff_rc" in
		0) ;;
		4) exit 4 ;;
		*) fail "HANDOFF_UNGATED source admission could not be verified; run in the source checkout: sh scripts/fresh-gate.sh --commit <sha>" ;;
	esac
fi
# REVIEWROUTE1 (ompkit-uikz9): after a bead successfully enters in_review,
# route a named non-author reviewer of the same project and wake it with the
# exact verify command. The transition runs first and routing only warns: a
# router trouble never blocks the handoff, so this adds no new refusal.
if [ "$gate_sub" = "update" ] && [ "$gate_claim" = 0 ] && [ "$gate_extra_ids" = 0 ] && [ -n "$gate_id" ] && [ "$gate_status" = "in_review" ]; then
	route_dir="$(dirname -- "$self_path")"
	if [ -f "$route_dir/review-route.py" ] && command -v python3 >/dev/null 2>&1; then
		if [ -n "$found" ]; then
			"$real" "$@"
		else
			"$real" "$@" --actor "$AGENT_NAME"
		fi
		route_rc=$?
		if [ "$route_rc" = 0 ]; then
			(cd -- "$route_dir" && python3 ./review-route.py route --bead "$gate_id" --db "$tracker_db_path" --project "$tracker_project" --actor "$AGENT_NAME" --real-br "$real" --tcomment "$gate_tcomment" --treason "$gate_reason") || echo "br-shim: review-route warn (handoff kept)" >&2
		fi
		exit "$route_rc"
	fi
fi
# PARENTBLOCK1 (rz5.134): a blocks edge from a bead onto its own parent-child descendant hides every child of it from
# br ready. The helper walks the target's parent chain with the real br and refuses only that edge. It runs by a
# literal script path from the shim's own directory, so the Python it executes is the judged file beside this shim;
# its tracker reads use the caller's directory (BR_UPDATE_PROJECT), so relative --db paths keep their meaning.
if [ "$gate_sub" = dep ] && [ "$gate_id" = add ]; then
	dep_dir=$(dirname -- "$self_path")
	dep_project=$PWD
	if [ -f "$dep_dir/br-update-lint.py" ] && command -v python3 >/dev/null 2>&1; then
		(cd -- "$dep_dir" && BR_UPDATE_PROJECT="$dep_project" python3 ./br-update-lint.py dep-parent "$real" "$@")
		dep_rc=$?
		case "$dep_rc" in
			0) ;;
			4) exit 4 ;;
			*) echo "br-shim: PARENT_BLOCK_UNVERIFIED dep lint rc=$dep_rc, passing through" >&2 ;;
		esac
	else
		echo "br-shim: PARENT_BLOCK_UNVERIFIED dep lint or python3 absent, passing through" >&2
	fi
fi
# BRSHIMSEP1 (ompkit-d4uv3): insert the verified actor before the first `--`
# end-of-options separator. Appending after it makes the real br read a
# literal '--actor' id (bv single-bead reads fail rc 3). The queue below
# rebuilds argv as head + --actor NAME + tail with one $@ rotation.
shim_native_exec_insert_actor() {
	shim_mark="__br_shim_mark_$$"
	set -- "$@" "$shim_mark"
	shim_inserted=0
	while [ "$1" != "$shim_mark" ]; do
		shim_cur="$1"; shift
		if [ "$shim_inserted" = 0 ] && [ "$shim_cur" = "--" ]; then
			shim_inserted=1
			set -- "$@" --actor "$AGENT_NAME" --
		else
			set -- "$@" "$shim_cur"
		fi
	done
	shift
	if [ "$shim_inserted" = 0 ]; then
		set -- "$@" --actor "$AGENT_NAME"
	fi
	native_exec "$@"
}
if [ -n "$found" ]; then
	native_exec "$@"
else
	shim_native_exec_insert_actor "$@"
fi

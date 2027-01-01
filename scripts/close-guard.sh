#!/bin/sh
# close-guard.sh — ID1 grader-must-differ-from-implementer guard
# (ompkit-rc-epic-land-fix-release-dogfood-rz5.108).
# Direct grading and close refuse when the caller (AGENT_NAME) is the bead's
# implementer: its claim assignee or Agent-trailer author. --sub update is
# author handoff to review, not grading; claim stability and publication still
# apply. A fresh-context provider never overrides same-pane close refusal.
# exit 0 to proceed, exit 2 on usage/context errors.
 # Usage: close-guard.sh BEAD_ID [--db PATH] [--sub close|update] [--reason TEXT]
set -u

fail() {
	printf 'close-guard: %s\n' "$1" >&2
	exit 2
}
refuse() {
	printf 'close-guard: REFUSED %s\n' "$1" >&2
	exit 4
}

 BEAD=${1:-}
 DB=""; SUB=""; REASON=""
 shift 2>/dev/null || true
 while [ $# -gt 0 ]; do
 	case "$1" in
 		--db) DB=${2:-}; shift 2 ;;
 		--sub) SUB=${2:-}; shift 2 ;;
 		--reason) REASON=${2:-}; shift 2 ;;
 		*) shift ;;
 	esac
 done
 # Legacy positional form: close-guard.sh BEAD_ID [--db PATH]
 if [ -z "$BEAD" ]; then
 	fail "usage: close-guard.sh BEAD_ID [--db PATH] [--sub SUB] [--reason TEXT]"
 fi
if [ -z "${AGENT_NAME:-}" ]; then
	fail "AGENT_NAME is required (pane identity)"
fi
read_bead() {
	if [ -n "$DB" ]; then
		"${BR_REAL:-br}" --db "$DB" show "$BEAD" --json 2>/dev/null
	else
		"${BR_REAL:-br}" show "$BEAD" --json 2>/dev/null
	fi
}
# field NAME: print one bead field ('' when absent) from $info
field() {
	printf '%s' "$info" | python3 -c "import json,sys; d=json.load(sys.stdin); d=d[0] if isinstance(d,list) else d; print(d.get(sys.argv[1]) or '')" "$1" 2>/dev/null
}
info=$(read_bead) || fail "cannot read bead $BEAD"
assignee=$(field assignee) || fail "cannot parse bead $BEAD"
updated_at=$(field updated_at) || fail "cannot parse bead $BEAD"
if [ "$SUB" != "update" ]; then
if [ -n "$assignee" ] && [ "$assignee" = "$AGENT_NAME" ]; then
	refuse "caller $AGENT_NAME holds the claim on $BEAD; a different worker must close or grade"
fi
# Every commit naming the bead id as an exact token (fixed-string candidates,
# then a token-boundary check) is judged; any Agent trailer equal to the caller
# (case-insensitive, trimmed) refuses, whichever implementer came first.
hit=$(git log --fixed-strings --grep="$BEAD" --format='@@sha %H%n%B' 2>/dev/null | awk -v id="$BEAD" -v me="$AGENT_NAME" '
function trim(s) { sub(/^[ \t\r]+/, "", s); sub(/[ \t\r]+$/, "", s); return s }
function flush() { if (sha != "" && named && mine && out == "") out = sha; sha = ""; named = 0; mine = 0 }
function names(line,   rest, p, before, after) {
	rest = line
	while ((p = index(rest, id)) > 0) {
		before = (p > 1) ? substr(rest, p - 1, 1) : ""
		after = substr(rest, p + length(id), 1)
		if (before !~ /[A-Za-z0-9._-]/ && after !~ /[A-Za-z0-9._-]/) return 1
		rest = substr(rest, p + 1)
	}
	return 0
}
function authored(line,   low, val, n, parts, i, tok) {
	low = tolower(line)
	if (low ~ /^[ \t]*authored-on:/) {
		val = trim(substr(line, index(line, ":") + 1))
		if (val ~ /^[0-9a-fA-F[:space:]]+$/ || val ~ /^[0-9][0-9][0-9][0-9]-/) return 0
	} else if (low !~ /^[ \t]*(agent|agent-seat|author|author-seat|authored-by|builder|builders|builder-seat):/) return 0
	val = substr(line, index(line, ":") + 1)
	sub(/\. .*$/, "", val); sub(/\(.*$/, "", val); sub(/;.*$/, "", val)
	n = split(val, parts, ",")
	for (i = 1; i <= n; i++) {
		tok = tolower(trim(parts[i]))
		sub(/[ \t].*$/, "", tok)
		if (tok != "" && tok == want) return 1
	}
	return 0
}
BEGIN { want = tolower(trim(me)) }
/^@@sha [0-9a-f]+$/ { flush(); sha = substr($0, 7); next }
{
	if (names($0)) named = 1
	if (authored($0)) mine = 1
}
END { flush(); print out }') || hit=""
if [ -n "$hit" ]; then
	refuse "caller $AGENT_NAME has an Agent trailer on $BEAD commit $hit; a different worker must close or grade"
fi
fi
# Native claim revision: the claim must not move while the guard decides.
info=$(read_bead) || fail "cannot re-read bead $BEAD"
assignee2=$(field assignee) || fail "cannot parse bead $BEAD"
updated_at2=$(field updated_at) || fail "cannot parse bead $BEAD"
if [ "$assignee2" != "$assignee" ] || [ "$updated_at2" != "$updated_at" ]; then
	refuse "claim on $BEAD changed during the check (assignee $assignee->$assignee2 / updated_at $updated_at->$updated_at2); re-run"
fi

# DESIGNGATE1: read the native label, then share the Kit's read-only evidence
# consumer. Never let a reason string or an alternate checker supply a PASS.
publication_base=""
if [ "$SUB" != "update" ]; then
	design_scope=$(printf '%s' "$info" | python3 -c '
import json, sys
sys.path.insert(0, sys.argv[1])
from pysafe import OK, read_stdin
status, raw, truncated = read_stdin(timeout=3, cap_bytes=4 * 1024 * 1024)
if status != OK or truncated:
    sys.exit(1)
row = json.loads(raw)
row = row[0] if isinstance(row, list) and len(row) == 1 else row
labels = row.get("labels", [])
if not isinstance(labels, list) or not all(isinstance(label, str) for label in labels):
    sys.exit(1)
print("ui" if any(label in ("ui", "frontend") for label in labels) else "other")
' "$(dirname "$0")") || refuse "DESIGNGATE1 cannot read the tracker labels for $BEAD"
	if [ "$design_scope" = ui ]; then
		design_root=$(CDPATH='' cd -- "$(dirname "$0")/.." && pwd) || refuse "DESIGNGATE1 cannot resolve the Kit release"
		if [ -f "$design_root/src/cli.ts" ] && command -v bun >/dev/null 2>&1; then
			set -- bun run --no-env-file --config=/dev/null "$design_root/src/cli.ts"
		elif [ -x "$design_root/bin/omp-kit" ]; then
			set -- "$design_root/bin/omp-kit"
		else
			refuse "DESIGNGATE1 cannot load the Kit's frontend evidence reader"
		fi
		BEADS_DB="${DB:-${BEADS_DB:-}}" python3 -c '
import os, sys
sys.path.insert(0, sys.argv[1])
from kitlib_run import run
result = run(sys.argv[2:], deadline_s=20, env=dict(os.environ), max_output_bytes=65536)
sys.stdout.buffer.write(result.stdout)
sys.stderr.buffer.write(result.stderr)
sys.exit(0 if result.rc == 0 and not (result.timed_out or result.killed or result.truncated) else 4)
' "$design_root/scripts" "$@" preflight close "$BEAD" --design-only --reason "$REASON" ||
			refuse "DESIGNGATE1 frontend or design verification evidence was refused for $BEAD"
		publication_base=${OMP_KIT_DESIGN_PROJECT:-}
	fi
fi
# PUBLISHGATE1 (ompkit-idun5): close cannot accept an unpublished commit.
# HANDOFFUNPUB1 (ompkit-1ra0d.157): --sub update is a builder-to-director
# handoff to in_review, not a publication claim. It admits a cited commit
# that exists in the cited repository; only close demands the commit be
# published (an ancestor of freshly fetched origin/main). Citations are the
# SHA in a DONE line, a repo@SHA token, or an explicit export/commit field.
# Missing or unresolvable citations fail closed on both paths.
if [ "$SUB" = "close" ] || [ "$SUB" = "update" ]; then
	publication_helper=$(dirname "$0")/br-update-lint.py
	cited=$("$publication_helper" publication-citations "$SUB" "${publication_base:-$(pwd -P)}" "$REASON") ||
		refuse "NOT_PUBLISHED UNKNOWN transition citation could not be parsed; publish with omp-kit pr open and omp-kit land"
	if [ -n "$cited" ]; then
		publication_tab=$(printf '\t')
		printf '%s\n' "$cited" | while IFS="$publication_tab" read -r citation_repo sha; do
			if [ -z "$citation_repo" ] || [ -z "$sha" ]; then
				refuse "NOT_PUBLISHED UNKNOWN cited repository or SHA is empty; publish with omp-kit pr open and omp-kit land"
			fi
			source_root=$(git -C "$citation_repo" rev-parse --show-toplevel 2>/dev/null) ||
				refuse "NOT_PUBLISHED UNKNOWN cited SHA $sha repository cannot be read; publish with omp-kit pr open and omp-kit land"
			resolved=$(git -C "$source_root" rev-parse --verify "$sha^{commit}" 2>/dev/null) ||
				refuse "NOT_PUBLISHED UNKNOWN cited SHA $sha does not resolve to a commit; publish with omp-kit pr open and omp-kit land"
			if [ "$SUB" = "update" ]; then
				continue
			fi
			if [ "$source_root" != "${fetched_root:-}" ]; then
				git -C "$source_root" fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main ||
					refuse "NOT_PUBLISHED UNKNOWN fresh origin/main fetch failed for cited SHA $sha; publish with omp-kit pr open and omp-kit land"
				remote_tip=$(git -C "$source_root" rev-parse --verify 'refs/remotes/origin/main^{commit}' 2>/dev/null) ||
					refuse "NOT_PUBLISHED UNKNOWN freshly fetched origin/main has no readable commit for cited SHA $sha; publish with omp-kit pr open and omp-kit land"
				fetched_root=$source_root
			fi
			git -C "$source_root" merge-base --is-ancestor "$resolved" "$remote_tip" >/dev/null 2>&1
			ancestor_rc=$?
			case "$ancestor_rc" in
				0) ;;
				1) refuse "NOT_PUBLISHED $sha is not an ancestor of freshly fetched origin/main; publish with omp-kit pr open and omp-kit land" ;;
				*) refuse "NOT_PUBLISHED UNKNOWN ancestry of cited SHA $sha could not be verified; publish with omp-kit pr open and omp-kit land" ;;
			esac
		done
		publication_rc=$?
		[ "$publication_rc" -eq 0 ] || exit "$publication_rc"
	fi
fi
# CLOSEGUARDRECEIPT1 (ompkit-8c3k6): close admits only a verify run's own pre-act permit. `omp-kit verify` writes
# <state>/close-permit/<bead>.json immediately before its close act (bead, tracker, exact export, open attempt id,
# verifier); this guard consumes it once. An export permit must match a begun, not yet finalized attempt in the verify
# ledger (same bead, export, tracker, verifier), so a hand-written file alone admits nothing. The proof cannot be a CLOSED
# outcome: verify records that after the close. A live-readback permit carries the attempt verify opened for the readback
# (export "installed", no export commit) and needs the same begun, unfinalized ledger match. Same-user boundary: the
# permit file and the ledger live under the same state dir, so this stops mistaken and partial writes, not a determined
# same-user forgery of both halves; the two coordinated writes are the bar, exactly as on the export path.
close_permit_check() {
	CLOSE_GUARD_BEAD="$BEAD" CLOSE_GUARD_DB="$DB" python3 - <<'PY'
import json, os, re, stat, sys, time

bead = os.environ["CLOSE_GUARD_BEAD"]
hint = "; close through `omp-kit verify %s --export <sha>`" % bead

def refuse(why):
    print("NO_VERIFY_RECEIPT " + why + hint)
    sys.exit(1)

def state_root():
    xdg = os.environ.get("XDG_STATE_HOME", "")
    if xdg:
        ok = os.path.isabs(xdg) and os.path.normpath(xdg) == xdg
        return os.path.join(xdg, "omp-kit") if ok else None
    home = os.environ.get("HOME", "")
    if not home or not os.path.isabs(home) or os.path.normpath(home) != home:
        return None
    return os.path.join(home, ".local", "state", "omp-kit")

root = state_root()
if root is None:
    refuse("no usable kit state dir to read the close permit from")
if not re.match(r"^[A-Za-z0-9][A-Za-z0-9._-]*$", bead):
    refuse("bead id is not a valid permit name")
tracker = os.path.realpath(os.environ.get("CLOSE_GUARD_DB") or os.environ.get("BEADS_DB") or os.path.join(".beads", "beads.db"))

path = os.path.join(root, "close-permit", bead + ".json")
used = "%s.%d.used" % (path, os.getpid())
try:
    os.rename(path, used)
except OSError:
    refuse("no verify close permit for %s (none issued, or already consumed)" % bead)
permit = None
try:
    info = os.lstat(used)
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_size > 65536:
        refuse("the close permit is not a private regular file of this user")
    with open(used, encoding="utf-8") as handle:
        permit = json.load(handle)
except (OSError, ValueError):
    refuse("the close permit is unreadable")
finally:
    try:
        os.unlink(used)
    except OSError:
        pass
if not isinstance(permit, dict) or permit.get("schema") != 1:
    refuse("the close permit is not a schema-1 permit")
if permit.get("bead") != bead:
    refuse("the close permit names %s, not %s" % (permit.get("bead"), bead))
if not isinstance(permit.get("tracker"), str) or os.path.realpath(permit["tracker"]) != tracker:
    refuse("the close permit names tracker %s, not %s" % (permit.get("tracker"), tracker))
issued, expires, now = permit.get("issued_at_ms"), permit.get("expires_at_ms"), int(time.time() * 1000)
if not all(isinstance(value, int) and not isinstance(value, bool) for value in (issued, expires)):
    refuse("the close permit has no valid validity window")
if issued > now + 60000 or now > expires:
    refuse("the close permit is outside its validity window (stale or reused)")
verifier = permit.get("verifier")
if not isinstance(verifier, str) or not verifier:
    refuse("the close permit names no verifier")
kind, export, attempt = permit.get("kind"), permit.get("export"), permit.get("attempt_id")
# CLOSEGUARDRECEIPT1 (ompkit-8c3k6): both permit kinds bind a begun, unfinalized verify-ledger attempt. A hand-written
# file alone admits nothing: the live-readback kind names export "installed" (there is no export commit on the
# installed kit) and still needs its attempt in the ledger. Same-user forgery would need a coordinated ledger write.
if kind == "live-readback":
    if not isinstance(attempt, str) or not attempt or export != "installed":
        refuse("a live-readback permit names export installed and the open verify attempt that issued it")
elif kind != "export" or not isinstance(attempt, str) or not attempt or not isinstance(export, str) or not re.match(r"^(?:[0-9a-f]{40}|[0-9a-f]{64})$", export):
    refuse("the close permit names no exact export commit and open verify attempt")
ledger = os.path.join(root, "verify-evidence")
begun, finalized = None, False
try:
    pages = sorted(name for name in os.listdir(ledger) if name.endswith(".jsonl"))[:64]
except OSError:
    pages = []
for name in pages:
    page = os.path.join(ledger, name)
    try:
        info = os.lstat(page)
        if not stat.S_ISREG(info.st_mode) or info.st_size > 4 * 1024 * 1024:
            continue
        with open(page, encoding="utf-8") as handle:
            for line in handle:
                if attempt not in line:
                    continue
                try:
                    event = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(event, dict) or event.get("id") != attempt:
                    continue
                if event.get("phase") == "begin":
                    begun = event
                elif event.get("phase") == "finalize":
                    finalized = True
    except OSError:
        continue
context = begun.get("context") if isinstance(begun, dict) else None
if not isinstance(context, dict):
    refuse("verify attempt %s is not in the verify ledger" % attempt)
if finalized:
    refuse("verify attempt %s is already finalized; its permit cannot be reused" % attempt)
actor = context.get("verifier", {}).get("actor") if isinstance(context.get("verifier"), dict) else None
if kind == "live-readback":
    if context.get("export_commit") is not None:
        refuse("verify attempt %s names an export commit, but a live-readback attempt names none" % attempt)
if context.get("bead") != bead or (kind != "live-readback" and context.get("export_commit") != export) or actor != verifier \
        or not isinstance(context.get("tracker"), str) or os.path.realpath(context["tracker"]) != tracker:
    refuse("verify attempt %s does not match this bead, export, tracker and verifier" % attempt)
print("%s\t%s" % (kind, export))
PY
}
permit_export=""
if [ "$SUB" = "close" ]; then
	permit_info=$(close_permit_check) || refuse "${permit_info:-NO_VERIFY_RECEIPT the close permit check could not run (python3 missing?)}"
	permit_tab=$(printf '\t')
	permit_kind=${permit_info%%"$permit_tab"*}
	if [ "$permit_kind" = "$permit_info" ]; then permit_export=""; else permit_export=${permit_info#*"$permit_tab"}; fi
fi
# REPLAYGATE1 (ompkit-14ice): a close refuses prose acceptance, a missing planted
# negative, or a close reason that cites no export sha. The checker is shipped
# beside this guard and the gate is fail-closed: a fixture copy without the
# checker, or a host without python3, cannot close.
if [ "$SUB" = "close" ]; then
	replay_gate="$(dirname -- "$0")/check-bead-replayable.py"
	if [ -z "$permit_export" ]; then
		refuse "REPLAYGATE1 the close permit named no export for the replay gate"
	fi
	if [ ! -f "$replay_gate" ]; then
		refuse "REPLAYGATE1 replay gate checker missing beside close-guard; the close gate cannot run"
	fi
	if ! command -v python3 >/dev/null 2>&1; then
		refuse "REPLAYGATE1 python3 is unavailable; the replay gate cannot run"
	fi
	# Packaged scripts/*.py are 0644, so invoke the checker through python3 rather than requiring +x.
	run_replay_gate() {
		python3 -B -c 'import runpy, sys; sys.argv = sys.argv[1:]; runpy.run_path(sys.argv[0], run_name="__main__")' "$replay_gate" "$@"
	}
	replay_rc=0
	if [ -n "$DB" ]; then
		replay_why=$(run_replay_gate --bead "$BEAD" --db "$DB" --close-reason "$REASON" --permit-export "$permit_export" 2>&1) || replay_rc=$?
	else
		replay_why=$(run_replay_gate --bead "$BEAD" --close-reason "$REASON" --permit-export "$permit_export" 2>&1) || replay_rc=$?
	fi
	if [ "$replay_rc" -ne 0 ]; then
		refuse "REPLAYGATE1 $replay_why"
	fi
fi
 # LESSONOPTIONAL1: routine Lesson formatting is advisory, never close admission.
 if [ "$SUB" = "close" ] && [ -n "$REASON" ]; then
 	if printf '%s\n' "$REASON" | grep -qiE '^[[:space:]]*lesson[[:space:]]*:'; then
 		:
 	elif printf '%s\n' "$REASON" | grep -qiE '^[[:space:]]*none\.?[[:space:]]*$'; then
 		:
 	else
 		printf 'close-guard: WARNING no Lesson: line supplied for %s; continuing without a lesson\n' "$BEAD" >&2
 	fi
 fi
if [ "$SUB" = "update" ]; then
	printf 'close-guard: OK (%s may hand off %s for review)\n' "$AGENT_NAME" "$BEAD"
else
	printf 'close-guard: OK (%s may close or grade %s)\n' "$AGENT_NAME" "$BEAD"
fi

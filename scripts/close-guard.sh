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
BEGIN { want = tolower(trim(me)) }
/^@@sha [0-9a-f]+$/ { flush(); sha = substr($0, 7); next }
{
	if (names($0)) named = 1
	l = $0
	if (tolower(l) ~ /^[ \t]*agent:/) { sub(/^[ \t]*[Aa][Gg][Ee][Nn][Tt]:/, "", l); if (tolower(trim(l)) == want) mine = 1 }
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
		refuse "NOT_PUBLISHED UNKNOWN transition citation could not be parsed; publish with git_converge.py --push"
	if [ -n "$cited" ]; then
		publication_tab=$(printf '\t')
		printf '%s\n' "$cited" | while IFS="$publication_tab" read -r citation_repo sha; do
			if [ -z "$citation_repo" ] || [ -z "$sha" ]; then
				refuse "NOT_PUBLISHED UNKNOWN cited repository or SHA is empty; publish with git_converge.py --push"
			fi
			source_root=$(git -C "$citation_repo" rev-parse --show-toplevel 2>/dev/null) ||
				refuse "NOT_PUBLISHED UNKNOWN cited SHA $sha repository cannot be read; publish with git_converge.py --push"
			resolved=$(git -C "$source_root" rev-parse --verify "$sha^{commit}" 2>/dev/null) ||
				refuse "NOT_PUBLISHED UNKNOWN cited SHA $sha does not resolve to a commit; publish with git_converge.py --push"
			if [ "$SUB" = "update" ]; then
				continue
			fi
			if [ "$source_root" != "${fetched_root:-}" ]; then
				git -C "$source_root" fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main ||
					refuse "NOT_PUBLISHED UNKNOWN fresh origin/main fetch failed for cited SHA $sha; publish with git_converge.py --push"
				remote_tip=$(git -C "$source_root" rev-parse --verify 'refs/remotes/origin/main^{commit}' 2>/dev/null) ||
					refuse "NOT_PUBLISHED UNKNOWN freshly fetched origin/main has no readable commit for cited SHA $sha; publish with git_converge.py --push"
				fetched_root=$source_root
			fi
			git -C "$source_root" merge-base --is-ancestor "$resolved" "$remote_tip" >/dev/null 2>&1
			ancestor_rc=$?
			case "$ancestor_rc" in
				0) ;;
				1) refuse "NOT_PUBLISHED $sha is not an ancestor of freshly fetched origin/main; publish with git_converge.py --push" ;;
				*) refuse "NOT_PUBLISHED UNKNOWN ancestry of cited SHA $sha could not be verified; publish with git_converge.py --push" ;;
			esac
		done
		publication_rc=$?
		[ "$publication_rc" -eq 0 ] || exit "$publication_rc"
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

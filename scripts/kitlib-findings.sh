#!/bin/sh
# kitlib-findings.sh: the FINDING line grammar hook members print (GATEDIAG1, ompkit-fp72.135.3.16; plan
# section 23.3). Source it (`. "$here/kitlib-findings.sh"`), then for each defect:
#   kitlib_finding GATE CODE DETAIL REMEDY [FIX...]      one line on stdout; FIX words are joined by a single space
#   kitlib_findings_count                                 how many this member printed so far
# A member prints every finding it can see, then exits 0. It exits non-zero ONLY when it could not judge (the
# runner records that as one UNJUDGED finding). Nothing else goes to stdout; stderr is free.
# Line: FINDING<TAB>gate<TAB>code<TAB>detail<TAB>remedy<TAB>fix   (tabs and newlines inside fields become spaces;
# fix is "-" when there is no ready argv). The chain runner collects the lines of every member into one envelope.
KITLIB_FINDINGS_N=0

kitlib_findings_clean() {
	printf '%s' "$1" | tr '\t\n\r' '   '
}

kitlib_finding() {
	[ "$#" -ge 4 ] || { printf 'kitlib_finding: GATE CODE DETAIL REMEDY [FIX...]\n' >&2; return 2; }
	_g=$(kitlib_findings_clean "$1"); _c=$(kitlib_findings_clean "$2")
	_d=$(kitlib_findings_clean "$3"); _r=$(kitlib_findings_clean "$4")
	shift 4
	if [ "$#" -gt 0 ]; then _f=$(kitlib_findings_clean "$*"); else _f='-'; fi
	# GATEATTR1 (ompkit-t7y0r): when the runner names a channel, the finding goes there and stdout stays
	# clean, so a helper that echoes a nested run cannot hand its fixture lines to the aggregator.
	if [ -n "${KITLIB_FINDINGS_FD:-}" ]; then
		printf 'FINDING\t%s\t%s\t%s\t%s\t%s\n' "$_g" "$_c" "$_d" "$_r" "$_f" >>"$KITLIB_FINDINGS_FD" || return 3
	else
		printf 'FINDING\t%s\t%s\t%s\t%s\t%s\n' "$_g" "$_c" "$_d" "$_r" "$_f"
	fi
	KITLIB_FINDINGS_N=$((KITLIB_FINDINGS_N + 1))
}

# kitlib_member_findings OUTFILE CHANNEL: the FINDING lines an aggregator takes from one member. A member
# that has a channel speaks only through it (GATEATTR1 review F2: harvesting stdout as well let a line the
# member echoed from a nested run be attributed to it). With no channel, stdout is the source, so a member
# that has not adopted the channel keeps working.
kitlib_member_findings() {
	_o=${1:-}; _ch=${2:-}
	# A named channel is the member's only source, even when it wrote nothing: falling back to stdout
	# would restore the attribution this rule exists to stop.
	if [ -n "$_ch" ] && [ -f "$_ch" ]; then
		cat "$_ch"
		return 0
	fi
	if [ -n "$_o" ] && [ -f "$_o" ]; then
		grep '^FINDING	' "$_o" || :
	fi
	return 0
}

kitlib_findings_count() {
	printf '%s\n' "$KITLIB_FINDINGS_N"
}

# kitlib_finding_detail CHANNEL ERRFILE: the refusal detail for an aggregator, derived in one place so no
# state carries between members (GATEATTR1 review F1: a stale `_last` made member B report member A's
# message). Order: the first finding written to this member's channel; else the first stderr line that
# names a refusal; else the first non-empty stderr line; else nothing.
kitlib_finding_detail() {
	_ch=${1:-}; _er=${2:-}
	if [ -n "$_ch" ] && [ -s "$_ch" ]; then
		head -n 1 "$_ch" | cut -f4 | tr '\t' ' '
		return 0
	fi
	if [ -n "$_er" ] && [ -f "$_er" ]; then
		_d=$(grep -m1 -E 'REFUSE|refusing|FAIL|error|DEPLOY_STEP_MISSING|verification-level|commit-notes' "$_er" 2>/dev/null | tr '\t' ' ')
		[ -n "$_d" ] || _d=$(grep -v '^$' "$_er" 2>/dev/null | head -n 1 | tr '\t' ' ')
		[ -z "$_d" ] || printf '%s\n' "$_d"
	fi
	return 0
}

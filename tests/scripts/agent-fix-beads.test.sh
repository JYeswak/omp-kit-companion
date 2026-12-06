#!/bin/sh
# agent-fix-beads.test.sh -- ISSUEROUTE1 (ompkit-7x3fr): the second pass of scripts/agent-fix-beads.sh routes the
# superseded `[P0] candidate failed after green-certified bump v...` bot issues.
# Usage: sh tests/scripts/agent-fix-beads.test.sh [control|planted]
#   control  against recorded `gh issue list` output (the four bot issues #107 #109 #112 #114, the labelled
#            agent-fix bot issue #111 with another title): the default run and --dry-run print one WOULD-CLOSE per
#            match and make no gh write call; --apply --approved J-... comments and closes exactly the four with
#            the approval id and "superseded by kit" in the comment. rc 0 when all hold.
#   planted  asserts internally (any failure exits 9) that a closed issue yields only a comment and that a
#            human-authored issue is never closed; then exits with the script's own rc for --apply without
#            --approved, which must be 1 with APPROVAL_REQUIRED on stderr and no gh call at all.
# The real script runs against stub gh and br executables; every fixture lives in one owned temp dir.
set -u

CASE=${1:-control}
ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
SCRIPT="$ROOT/scripts/agent-fix-beads.sh"
# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
kitlib_tmp TMP agent-fix-beads-test || exit 1

pass=0
fail=0
ok() { # ok <got> <want> <name>
	if [ "$1" = "$2" ]; then pass=$((pass + 1));
	else fail=$((fail + 1)); printf 'FAIL %s: got [%s] want [%s]\n' "$3" "$1" "$2" >&2; fi
}

# gh stub: `issue list` replays $FX/list.json (the agent-fix pass, which passes --label, gets []); `issue view`
# prints the state named in $FX/state.<n> (default OPEN); comment and close are logged; anything else exits 9.
# Every call is logged to $FX/calls.
n=0
new_box() { # new_box <list-json-file-content>: sets FX, BIN and the stubs
	n=$((n + 1))
	FX="$TMP/box$n"
	BIN="$FX/bin"
	mkdir -p "$BIN" "$FX/tracker" || exit 1
	: >"$FX/calls"
	printf '%s' "$1" >"$FX/list.json"
	cat >"$BIN/gh" <<EOF
#!/bin/sh
FX="$FX"
echo "gh \$*" >>"\$FX/calls"
case "\$1 \$2" in
	"issue list")
		for a in "\$@"; do [ "\$a" = --label ] && { echo '[]'; exit 0; }; done
		cat "\$FX/list.json" ;;
	"issue view") [ -f "\$FX/state.\$3" ] && cat "\$FX/state.\$3" || echo OPEN ;;
	"issue comment"|"issue close") ;;
	*) echo "gh stub: unexpected \$*" >&2; exit 9 ;;
esac
EOF
	cat >"$BIN/br" <<'EOF'
#!/bin/sh
case "$1" in list) echo '[]' ;; *) echo "br stub: unexpected $*" >&2; exit 9 ;; esac
EOF
	chmod +x "$BIN/gh" "$BIN/br"
}

run_script() { # run_script <args...>: sets RC, OUT, ERR
	RC=0
	PATH="$BIN:$PATH" HOME="$FX" sh "$SCRIPT" --repo JYeswak/omp-kit-companion --tracker "$FX/tracker" "$@" \
		>"$FX/out" 2>"$FX/err" || RC=$?
	OUT=$(cat "$FX/out")
	ERR=$(cat "$FX/err")
}
writes() { # writes: the number of gh calls that are not `issue list`
	grep -c -v '^gh issue list' "$FX/calls" || true
}

bot='{"id":"MDM6Qm90NTM0","is_bot":true,"login":"app/github-actions","name":""}'
human='{"id":"MDQ6VXNlcjE=","is_bot":false,"login":"someone","name":"Some One"}'
issue() { # issue <n> <title> <author-json>
	printf '{"number":%s,"title":"%s","url":"https://github.com/JYeswak/omp-kit-companion/issues/%s","author":%s}' "$1" "$2" "$1" "$3"
}
P0='[P0] candidate failed after green-certified bump'
FOUR=$(printf '[%s,%s,%s,%s,%s]' \
	"$(issue 107 "$P0 v0.2.42" "$bot")" "$(issue 109 "$P0 v0.2.43" "$bot")" \
	"$(issue 111 "agent-fix: OMP 18.9.2 memory semantics changed" "$bot")" \
	"$(issue 112 "$P0 v0.2.45" "$bot")" "$(issue 114 "$P0 v0.2.47" "$bot")")
WANT_WOULD=$(printf 'WOULD-CLOSE #107 %s v0.2.42\nWOULD-CLOSE #109 %s v0.2.43\nWOULD-CLOSE #112 %s v0.2.45\nWOULD-CLOSE #114 %s v0.2.47' "$P0" "$P0" "$P0" "$P0")

case_control() {
	for mode in "" --dry-run; do
		new_box "$FOUR"
		run_script $mode
		ok "$RC" 0 "default${mode:+ $mode}: rc"
		ok "$(printf '%s\n' "$OUT" | grep '^WOULD-CLOSE')" "$WANT_WOULD" "default${mode:+ $mode}: the four are proposed"
		ok "$(writes)" 0 "default${mode:+ $mode}: no gh write or view call"
		ok "$(printf '%s\n' "$OUT" | grep -c ' stale=4$')" 1 "default${mode:+ $mode}: summary stale count"
	done

	new_box "$FOUR"
	run_script --apply --approved J-2026-12-05-17
	ok "$RC" 0 "apply: rc"
	ok "$(grep -c '^gh issue close' "$FX/calls")" 4 "apply: four closes"
	ok "$(grep '^gh issue close' "$FX/calls" | sed 's/ --repo [^ ]*//' | tr '\n' ';')" \
		'gh issue close 107 --reason not planned;gh issue close 109 --reason not planned;gh issue close 112 --reason not planned;gh issue close 114 --reason not planned;' "apply: only the four, not planned"
	ok "$(grep -c '^gh issue comment' "$FX/calls")" 4 "apply: four comments"
	ok "$(grep '^gh issue comment' "$FX/calls" | grep -c 'Superseded by kit [0-9]')" 4 "apply: each comment names the kit version"
	ok "$(grep '^gh issue comment' "$FX/calls" | grep -c 'J-2026-12-05-17')" 4 "apply: each comment names the approval id"
	ok "$(grep -c ' 111' "$FX/calls")" 0 "apply: the agent-fix issue #111 is untouched"
}

case_planted() {
	# a closed issue yields only a comment
	new_box "$FOUR"
	printf 'CLOSED' >"$FX/state.109"
	run_script --apply --approved J-2026-12-05-17
	ok "$(grep -c '^gh issue comment 109' "$FX/calls")" 1 "closed issue: commented"
	ok "$(grep -c '^gh issue close 109' "$FX/calls")" 0 "closed issue: not closed again"
	ok "$(grep -c '^gh issue close' "$FX/calls")" 3 "closed issue: the other three still close"

	# a human-authored issue with the exact title is never touched
	new_box "$(printf '[%s,%s]' "$(issue 120 "$P0 v0.2.50" "$human")" "$(issue 107 "$P0 v0.2.42" "$bot")")"
	run_script --apply --approved J-2026-12-05-17
	ok "$(grep -c ' 120' "$FX/calls")" 0 "human author: no call mentions #120"
	ok "$(grep -c '^gh issue close 107' "$FX/calls")" 1 "human author: the bot issue still closes"
	run_script
	ok "$(printf '%s\n' "$OUT" | grep -c 'WOULD-CLOSE #120')" 0 "human author: not proposed either"

	[ "$fail" -eq 0 ] || { printf '%s passed, %s failed\n' "$pass" "$fail" >&2; exit 9; }

	# the deciding scenario: --apply without an approval id refuses before any gh call; exit with the script's rc
	new_box "$FOUR"
	run_script --apply
	APPROVAL_RC=$RC
	case $ERR in *APPROVAL_REQUIRED*) mark=1 ;; *) mark=0 ;; esac
	calls=$(wc -l <"$FX/calls" | tr -d ' ')
	if [ "$mark" != 1 ] || [ "$calls" != 0 ]; then printf 'planted: marker %s, gh calls %s\n' "$mark" "$calls" >&2; exit 9; fi
	run_script --apply --approved not-an-id
	if [ "$RC" != "$APPROVAL_RC" ] || [ "$(wc -l <"$FX/calls" | tr -d ' ')" != 0 ]; then echo "planted: malformed approval id accepted" >&2; exit 9; fi
	exit "$APPROVAL_RC"
}

case $CASE in
	control)
		case_control
		if [ "$fail" -ne 0 ]; then printf '%s passed, %s failed\n' "$pass" "$fail"; exit 1; fi
		printf '%s passed\n' "$pass"
		;;
	planted) case_planted ;;
	*) printf 'usage: sh %s [control|planted]\n' "$0" >&2; exit 2 ;;
esac

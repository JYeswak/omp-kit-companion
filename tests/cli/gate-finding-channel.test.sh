#!/bin/sh
# GATEATTR1 (ompkit-t7y0r): the findings channel. A member writes FINDING lines to
# $KITLIB_FINDINGS_FD when the runner names one, so a line it echoes from a nested run can never be
# read as its own finding. With the variable unset every existing behaviour is byte-identical.
# Covers the shell helper (scripts/kitlib-findings.sh) and the python helper (scripts/kitlib_findings.py).
set -u
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
root=$(CDPATH='' cd -- "$here/../.." && pwd -P)
. "$root/scripts/kitlib-tmp.sh"
. "$root/scripts/kitlib-findings.sh"
pass=0
fail=0
tmp=''
kitlib_tmp tmp gate-finding-channel || exit 1

ok() { pass=$((pass + 1)); printf 'ok - %s\n' "$1"; }
not_ok() { fail=$((fail + 1)); printf 'not_ok - %s\n' "$1"; }
line='FINDING	gate-a	code-a	detail-a	remedy-a	-'

# [a] control: with the channel unset the shell helper prints the exact line on stdout.
unset KITLIB_FINDINGS_FD
printf '#!/bin/sh\n. "%s/scripts/kitlib-findings.sh"\nkitlib_finding gate-a code-a detail-a remedy-a\n' "$root" >"$tmp/sh-control.sh"
sh "$tmp/sh-control.sh" >"$tmp/sh-control.out" 2>"$tmp/sh-control.err" || :
if [ "$(cat "$tmp/sh-control.out")" = "$line" ] && [ ! -s "$tmp/sh-control.err" ]; then
	ok "channel unset: the shell helper prints the identical FINDING line on stdout"
else
	not_ok "channel unset: stdout differs from the FINDING line"
fi

# [b] planted: with a channel named, stdout stays empty of findings and the line lands in the file.
# A nested run that echoes a well-formed FINDING line on stdout must not reach the channel.
printf '#!/bin/sh\n. "%s/scripts/kitlib-findings.sh"\necho "%s"\nkitlib_finding gate-b code-b detail-b remedy-b\n' "$root" "$line" >"$tmp/sh-channel.sh"
: >"$tmp/channel"
KITLIB_FINDINGS_FD="$tmp/channel" sh "$tmp/sh-channel.sh" >"$tmp/sh-channel.out" 2>"$tmp/sh-channel.err" || :
if [ -s "$tmp/sh-channel.out" ] && grep -qx 'FINDING	gate-b	code-b	detail-b	remedy-b	-' "$tmp/channel" \
	&& ! grep -q 'gate-a' "$tmp/channel"; then
	ok "channel set: the helper's finding is in the channel and the nested echo stayed on stdout"
else
	not_ok "channel set: the channel did not separate the helper's finding from the nested echo"
fi

# [c] the python helper behaves the same way in both modes. Python source comes from stdin so its
# path is static; KIT_ROOT names the checkout and the channel file is passed by environment.
: >"$tmp/py-channel"
unset KITLIB_FINDINGS_FD
export KIT_ROOT="$root"
export KIT_OUT="$tmp/py-control.out"
python3 - <<'PY'
import os, sys
sys.path.insert(0, os.path.join(os.environ["KIT_ROOT"], "scripts"))
sink = open(os.environ["KIT_OUT"], "w")
sys.stdout = sink
import kitlib_findings as k
k.print_findings([k.finding("gate-p", "code-p", "detail-p", "remedy-p")])
sink.close()
PY
KITLIB_FINDINGS_FD="$tmp/py-channel"
export KITLIB_FINDINGS_FD
export KIT_OUT="$tmp/py-channel.out"
python3 -B - <<'PY'
import os, sys
sys.path.insert(0, os.path.join(os.environ["KIT_ROOT"], "scripts"))
sink = open(os.environ["KIT_OUT"], "w")
sys.stdout = sink
import kitlib_findings as k
k.print_findings([k.finding("gate-p", "code-p", "detail-p", "remedy-p")])
sink.close()
PY
if grep -q '^FINDING	gate-p' "$tmp/py-control.out" && [ ! -s "$tmp/py-channel.out" ] \
	&& grep -q 'gate-p' "$tmp/py-channel"; then
	ok "python helper: stdout when unset, channel when named"
else
	not_ok "python helper: the two modes do not separate as required"
fi

# [d] two failing members in one run keep their own detail (GATEATTR1 review F1). The detail is derived
# per member by kitlib_finding_detail; a stale variable made member B report member A's message.
printf 'FINDING\tgate-a\tCODE-A\thelperA: REFUSED: detail-from-A\tremedy A\t-\n' >"$tmp/ch-a"
printf 'helperB: REFUSED: detail-from-B\n' >"$tmp/err-b"
ch_a_out=$(kitlib_finding_detail "$tmp/ch-a" /dev/null)
: >"$tmp/ch-b"
ch_b_out=$(kitlib_finding_detail "$tmp/ch-b" "$tmp/err-b")
if [ "$ch_a_out" = 'helperA: REFUSED: detail-from-A' ] && [ "$ch_b_out" = 'helperB: REFUSED: detail-from-B' ]; then
	ok "two members: each detail names its own member"
else
	not_ok "two members: details leaked across members (A='$ch_a_out' B='$ch_b_out')"
fi

# [e] the harvest rule (GATEATTR1 review F2): a member with a channel speaks only through it, even when
# the channel is empty, so a well-formed FINDING it echoed on stdout is not attributed to it.
printf '%s\n' 'FINDING	gate-z	CODE-Z	nested fixture line	remedy Z	-' >"$tmp/member-stdout"
: >"$tmp/member-empty-channel"
ch_only=$(kitlib_member_findings "$tmp/member-stdout" "$tmp/member-empty-channel")
no_ch=$(kitlib_member_findings "$tmp/member-stdout" '')
if [ -z "$ch_only" ] && printf '%s' "$no_ch" | grep -q 'CODE-Z'; then
	ok "harvest: a named channel is the only source; a member without one keeps its stdout findings"
else
	not_ok "harvest: exclusivity failed (channel-only='$ch_only' no-channel='$no_ch')"
fi

printf 'gate-finding-channel: pass=%s fail=%s\n' "$pass" "$fail"
[ "$fail" -eq 0 ]

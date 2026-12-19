#!/bin/sh
# WIPLIMIT1 live control (box [e]): bead-scoped reservations end to end through the repo CLI
# against the local Board on a scratch project. Self-cleaning: every hold it creates is released.
# usage: sh scripts/wiplimit-live.sh BEAD_A BEAD_B
set -u
ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P) || exit 2
BEAD_A=${1:?usage: sh scripts/wiplimit-live.sh BEAD_A BEAD_B}
BEAD_B=${2:?usage: sh scripts/wiplimit-live.sh BEAD_A BEAD_B}
export AGENT_NAME="${AGENT_NAME:-wiplimit-live}"
command -v bun >/dev/null 2>&1 || { echo "wiplimit-live: bun not on PATH"; exit 3; }
command -v python3 >/dev/null 2>&1 || { echo "wiplimit-live: python3 not on PATH"; exit 3; }

PROJ="$ROOT/var/agent-tmp/wiplimit-live.$$"
mkdir -p "$PROJ" || exit 3
# The scratch dir is not a checkout: keep Git (and the reservation channel resolver) from routing it
# into the enclosing checkout, so this control never touches the real project channel.
export GIT_CEILING_DIRECTORIES="$PROJ"
cleanup() { rm -rf -- "$PROJ"; }
trap cleanup EXIT HUP INT TERM

kit() { bun run --no-env-file --config=/dev/null "$ROOT/src/cli.ts" "$@" --project "$PROJ" --json; }
fail() { echo "wiplimit-live FAIL: $1"; exit 1; }

# JSON travels via argv, never stdin: nothing here may block on a terminal.

# 1. Lane 1 takes scripts/x.py for BEAD_A.
out=$(kit reserve scripts/x.py --reason "$BEAD_A") || fail "reserve $BEAD_A rc $?"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); g=d["data"]["granted"]; assert len(g)==1 and g[0]["bead"]==sys.argv[2], d' "$out" "$BEAD_A" \
	|| fail "grant for $BEAD_A missing or unbeaded: $out"

# 2. The same seat's lane 2 for BEAD_B is refused, naming BEAD_A.
out=$(kit reserve scripts/x.py --reason "$BEAD_B"); rc=$?
[ "$rc" -eq 1 ] || fail "overlap reserve rc $rc, want 1: $out"
echo "$out" | grep -q "$BEAD_A" || fail "conflict does not name $BEAD_A: $out"

# 3. Lane 1 takes scripts/y.py for BEAD_B.
out=$(kit reserve scripts/y.py --reason "$BEAD_B") || fail "reserve y.py $BEAD_B rc $?"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert len(d["data"]["granted"])==1, d' "$out" \
	|| fail "grant for y.py missing: $out"

# 4. A bead-scoped release completes only BEAD_A's hold, even with both paths named.
out=$(kit release scripts/x.py scripts/y.py --reason "$BEAD_A") || fail "bead-scoped release rc $?"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["data"]["released"]==1, d' "$out" \
	|| fail "release count wrong: $out"
[ "$(python3 -c 'import json,sys; d=json.loads(sys.argv[1]); hs=d["data"]["holds"]; print(len(hs)); print(" ".join(sorted(h["path"]+":"+h.get("bead","") for h in hs)))' "$(kit reservations)")" = "1
scripts/y.py:$BEAD_B" ] || fail "wrong holds remain after scoped release"

# 5. Release the rest; the scratch project is empty.
out=$(kit release scripts/x.py scripts/y.py --reason "$BEAD_B") || fail "final release rc $?"
python3 -c 'import json,sys; d=json.loads(sys.argv[1]); assert d["data"]["released"]==1, d' "$out" \
	|| fail "final release count wrong: $out"
[ "$(python3 -c 'import json,sys; d=json.loads(sys.argv[1]); print(len(json.loads(sys.argv[1])["data"]["holds"]))' "$(kit reservations)")" = "0" ] || fail "holds leak after final release"
echo "wiplimit-live PASS: overlap refused naming $BEAD_A; scoped release kept $BEAD_B"

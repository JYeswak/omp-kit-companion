#!/bin/sh
# gate-registry.test.sh — GATEREG1 (ompkit-zum7i.280.1): every gate event has an owner.
# A registered gate passes and an unregistered gate fails. GATE_REGISTRY overrides
# config/gate-registry.json so scripts/plant-parent.sh can plant the parent copy.
set -u

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P) || exit 1
# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
kitlib_tmp TMP gate-registry-test || exit 1

REGISTRY=${GATE_REGISTRY:-$ROOT/config/gate-registry.json}
UNREGISTERED=00-gaterreg-unregistered-gate
cd "$ROOT" || exit 1

fail() {
	printf 'FAIL gate-registry: %s\n' "$1" >&2
	exit 1
}

# The registry itself must be present, complete and valid.
if ! GATE_REGISTRY="$REGISTRY" python3 -B scripts/gate_event_replay.py --validate-registry >"$TMP/out" 2>"$TMP/err"; then
	cat "$TMP/err" >&2
	fail 'gate registry missing or incomplete'
fi

# Pick a real registered gate from the registry under test.
if ! GATE_REGISTRY="$REGISTRY" python3 -B scripts/gate_event_replay.py --list-gates >"$TMP/gates" 2>"$TMP/err"; then
	cat "$TMP/err" >&2
	fail 'gate registry list failed'
fi
GATE=$(head -n 1 "$TMP/gates")
[ -n "$GATE" ] || fail 'gate registry has no gates'

# A registered gate passes and names its owner.
if ! GATE_REGISTRY="$REGISTRY" python3 -B scripts/gate_event_replay.py --check-gate "$GATE" >"$TMP/out" 2>"$TMP/err"; then
	cat "$TMP/err" >&2
	fail "registered gate $GATE was refused"
fi
grep -q 'owner=.' "$TMP/out" || fail "registered gate $GATE reported no owner: $(cat "$TMP/out")"

# An unregistered gate fails.
rc=0
GATE_REGISTRY="$REGISTRY" python3 -B scripts/gate_event_replay.py --check-gate "$UNREGISTERED" >"$TMP/out" 2>"$TMP/err" || rc=$?
[ "$rc" -eq 1 ] || fail "unregistered gate rc=$rc want 1"
grep -q 'unregistered gate' "$TMP/err" || fail "unregistered gate error did not name the gate: $(cat "$TMP/err")"

# An incomplete registry (a gate with no owner) fails.
cat >"$TMP/incomplete.json" <<'JSON'
{"schema":"omp-kit.gate-registry.v1","gates":{"some-gate":""}}
JSON
rc=0
GATE_REGISTRY="$TMP/incomplete.json" python3 -B scripts/gate_event_replay.py --check-gate some-gate >"$TMP/out" 2>"$TMP/err" || rc=$?
[ "$rc" -eq 1 ] || fail "incomplete registry rc=$rc want 1"
grep -q 'has no owner' "$TMP/err" || fail "incomplete registry error was unclear: $(cat "$TMP/err")"

# Gate event rows must name a registered gate: good ledger passes, bad fails.
printf '{"gate":"%s","kind":"pass"}\n' "$GATE" >"$TMP/good.jsonl"
if ! GATE_REGISTRY="$REGISTRY" python3 -B scripts/gate_event_replay.py --verify-ledger "$TMP/good.jsonl" >"$TMP/out" 2>"$TMP/err"; then
	cat "$TMP/err" >&2
	fail 'ledger with registered gate was refused'
fi
printf '{"gate":"%s","kind":"refuse"}\n' "$UNREGISTERED" >"$TMP/bad.jsonl"
rc=0
GATE_REGISTRY="$REGISTRY" python3 -B scripts/gate_event_replay.py --verify-ledger "$TMP/bad.jsonl" >"$TMP/out" 2>"$TMP/err" || rc=$?
[ "$rc" -eq 1 ] || fail "ledger with unregistered gate rc=$rc want 1"
grep -q 'unregistered gate' "$TMP/err" || fail "ledger error did not name the gate: $(cat "$TMP/err")"

printf 'gate-registry contract passed\n'

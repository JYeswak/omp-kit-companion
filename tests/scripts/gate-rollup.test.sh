#!/bin/sh
# gate-rollup.test.sh — GATEREG2 (ompkit-zum7i.280.2): per-gate fire/cost rollup.
# A good ledger fixture rolls up deterministically; removing fire rows changes the
# rollup. GATE_REPLAY overrides the script so scripts/plant-parent.sh plants the
# parent copy of scripts/gate_event_replay.py.
set -u

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P) || exit 1
# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
kitlib_tmp TMP gate-rollup-test || exit 1

REPLAY=${GATE_REPLAY:-$ROOT/scripts/gate_event_replay.py}

python3 -B - "$ROOT" "$REPLAY" "$TMP" <<'PY'
import json
import os
from pathlib import Path
import sys

root, replay, scratch = sys.argv[1:]
sys.path.insert(0, os.path.join(root, 'scripts'))
import pysafe

tmp = Path(scratch)
good_rows = [
    {'gate': 'commit-preflight', 'kind': 'pass', 'duration_s': 0.25},
    {'gate': 'commit-preflight', 'kind': 'refuse', 'duration_s': 0.5},
    {'gate': 'push-gate', 'kind': 'pass', 'duration_s': 0.125},
    {'gate': 'push-gate', 'kind': 'pass', 'duration_s': 0.375},
]
good_ledger = tmp / 'good.jsonl'
good_ledger.write_text(''.join(json.dumps(row) + '\n' for row in good_rows), encoding='utf-8')
no_fire_ledger = tmp / 'no-fire.jsonl'
no_fire_ledger.write_text(''.join(json.dumps(row) + '\n'
                                  for row in good_rows if row['kind'] != 'pass'), encoding='utf-8')


def rollup(path):
    result = pysafe.run_bounded([sys.executable, '-B', replay, '--rollup-ledger', str(path)],
                                30, cap_bytes=1 << 20)
    assert result.outcome == pysafe.OK and result.returncode == 0, (result.outcome, result.returncode,
                                                                     result.text('stderr'))
    return result.stdout


good = rollup(good_ledger)
assert good == rollup(good_ledger), 'rollup output is not deterministic'
removed = rollup(no_fire_ledger)
assert good != removed, 'fire-removed ledger rolled up identically'
parsed = json.loads(good.decode('utf-8'))
want = {
    'schema': 'omp-kit.gate-rollup.v1',
    'gates': {
        'commit-preflight': {'fires': 2, 'refusals': 1, 'cost_s': 0.75},
        'push-gate': {'fires': 2, 'refusals': 0, 'cost_s': 0.5},
    },
    'total': {'fires': 4, 'refusals': 1, 'cost_s': 1.25},
}
assert parsed == want, (parsed, want)
parsed_removed = json.loads(removed.decode('utf-8'))
assert parsed_removed['gates'] == {
    'commit-preflight': {'fires': 1, 'refusals': 1, 'cost_s': 0.5},
}, parsed_removed
assert parsed_removed['total'] == {'fires': 1, 'refusals': 1, 'cost_s': 0.5}, parsed_removed
PY
rc=$?
[ "$rc" -eq 0 ] || exit 1

printf 'gate-rollup contract passed\n'

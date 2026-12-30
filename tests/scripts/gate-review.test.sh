#!/bin/sh
# gate-review.test.sh — GATEREG3 (ompkit-zum7i.280.3): monthly gate review.
# Proves keep/retire/tune decisions from a gate-events rollup fixture, that
# changed rollups change the decision, and that malformed input is refused.
# GATE_REVIEW overrides the script so scripts/plant-parent.sh plants the parent
# copy of scripts/gate_review.py.
set -u

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P) || exit 1
# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
kitlib_tmp TMP gate-review-test || exit 1

REVIEW=${GATE_REVIEW:-$ROOT/scripts/gate_review.py}

python3 -B - "$ROOT" "$REVIEW" "$TMP" <<'PY'
import json
import os
from pathlib import Path
import sys

root, review, scratch = sys.argv[1:]
sys.path.insert(0, os.path.join(root, 'scripts'))
import pysafe

tmp = Path(scratch)


def write_rollup(name, gates, schema='omp-kit.gate-rollup.v1'):
    path = tmp / name
    total = {'fires': sum(g['fires'] for g in gates.values()),
             'refusals': sum(g['refusals'] for g in gates.values()),
             'cost_s': round(sum(g['cost_s'] for g in gates.values()), 6)}
    path.write_text(json.dumps({'schema': schema, 'gates': gates, 'total': total}),
                    encoding='utf-8')
    return path


def run(path):
    return pysafe.run_bounded([sys.executable, '-B', review, '--rollup', str(path)],
                              30, cap_bytes=1 << 20)


def review_ok(path):
    result = run(path)
    assert result.outcome == pysafe.OK and result.returncode == 0, (
        result.outcome, result.returncode, result.text('stderr'))
    return result.stdout


good_gates = {
    'never-fired': {'fires': 0, 'refusals': 0, 'cost_s': 0.0},
    'noisy-gate': {'fires': 4, 'refusals': 2, 'cost_s': 0.4},
    'expensive-gate': {'fires': 2, 'refusals': 0, 'cost_s': 1.5},
    'steady-gate': {'fires': 4, 'refusals': 1, 'cost_s': 0.5},
}
good = write_rollup('good.json', good_gates)
out = review_ok(good)
assert out == review_ok(good), 'review output is not deterministic'
parsed = json.loads(out.decode('utf-8'))
want = {
    'schema': 'omp-kit.gate-review.v1',
    'decisions': {
        'expensive-gate': {'decision': 'tune', 'reason': 'cost_s >= 1.0',
                           'fires': 2, 'refusals': 0, 'cost_s': 1.5},
        'never-fired': {'decision': 'retire', 'reason': 'no fires',
                        'fires': 0, 'refusals': 0, 'cost_s': 0.0},
        'noisy-gate': {'decision': 'tune', 'reason': 'refusal rate >= 0.5',
                       'fires': 4, 'refusals': 2, 'cost_s': 0.4},
        'steady-gate': {'decision': 'keep', 'reason': 'within thresholds',
                        'fires': 4, 'refusals': 1, 'cost_s': 0.5},
    },
    'summary': {'keep': 1, 'retire': 1, 'tune': 2},
}
assert parsed == want, (parsed, want)

# A script that ignores the rollup (always keep, or prints fixed text) must fail:
# flipping each gate's stats flips its decision.
flipped_gates = {
    'never-fired': {'fires': 1, 'refusals': 0, 'cost_s': 0.1},
    'noisy-gate': {'fires': 4, 'refusals': 1, 'cost_s': 0.4},
    'expensive-gate': {'fires': 2, 'refusals': 0, 'cost_s': 0.2},
    'steady-gate': {'fires': 4, 'refusals': 3, 'cost_s': 0.5},
}
flipped_out = review_ok(write_rollup('flipped.json', flipped_gates))
assert flipped_out != out, 'different rollup produced identical review'
flipped = json.loads(flipped_out.decode('utf-8'))
assert {gate: row['decision'] for gate, row in flipped['decisions'].items()} == {
    'never-fired': 'keep',
    'noisy-gate': 'keep',
    'expensive-gate': 'keep',
    'steady-gate': 'tune',
}, flipped
assert flipped['summary'] == {'keep': 3, 'retire': 0, 'tune': 1}, flipped

# Malformed rollups are refused with a nonzero status, never silently kept.
bad = run(write_rollup('bad.json', {'x': {'fires': 1, 'refusals': 0, 'cost_s': 0.0}},
                       schema='omp-kit.gate-rollup.v0'))
assert bad.returncode != 0, (bad.outcome, bad.returncode, bad.stdout)
assert 'GATE_REVIEW_REFUSED' in bad.text('stderr'), bad.text('stderr')
PY
rc=$?
[ "$rc" -eq 0 ] || exit 1

printf 'gate-review contract passed\n'

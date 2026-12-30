#!/usr/bin/env python3
"""Monthly gate review: turn a gate-events rollup into keep/retire/tune decisions.

Consumes only the deterministic rollup emitted by
``scripts/gate_event_replay.py --rollup-ledger PATH`` (schema
``omp-kit.gate-rollup.v1``) and makes no observations of its own.

Per gate, the rules are evaluated in order and are deliberately simple:

1. retire — ``fires == 0``: the gate produced no events, so it earns no place.
2. tune   — ``refusals * 2 >= fires`` (refusal rate at least 50%) or
   ``cost_s >= 1.0``: the gate is too often wrong or too expensive as-is.
3. keep   — everything else.
"""
from __future__ import annotations

import json
import math
import sys

REVIEW_SCHEMA = 'omp-kit.gate-review.v1'
ROLLUP_SCHEMA = 'omp-kit.gate-rollup.v1'
TUNE_REFUSAL_RATIO = 0.5
TUNE_COST_S = 1.0
MAX_ROLLUP_BYTES = 16 * 1024 * 1024


def _nonneg_int(value, label):
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f'{label} must be a non-negative integer')
    return value


def _cost(value, label):
    if isinstance(value, bool) or not isinstance(value, (int, float)) \
            or not math.isfinite(value) or value < 0:
        raise ValueError(f'{label} must be a non-negative finite number')
    return round(float(value), 6)


def _decision(fires, refusals, cost_s):
    if fires == 0:
        return 'retire', 'no fires'
    reasons = []
    if refusals * 2 >= fires:
        reasons.append(f'refusal rate >= {TUNE_REFUSAL_RATIO}')
    if cost_s >= TUNE_COST_S:
        reasons.append(f'cost_s >= {TUNE_COST_S}')
    if reasons:
        return 'tune', '; '.join(reasons)
    return 'keep', 'within thresholds'


def review_rollup(rollup):
    """Return the deterministic keep/retire/tune review of a rollup object."""
    if not isinstance(rollup, dict):
        raise ValueError('rollup is not an object')
    if rollup.get('schema') != ROLLUP_SCHEMA:
        raise ValueError(f'rollup schema must be {ROLLUP_SCHEMA}')
    gates = rollup.get('gates')
    if not isinstance(gates, dict):
        raise ValueError('rollup gates must be an object')
    decisions = {}
    summary = {'keep': 0, 'retire': 0, 'tune': 0}
    for gate in sorted(gates):
        if not isinstance(gate, str) or not gate:
            raise ValueError('gate name must be a non-empty string')
        stats = gates[gate]
        if not isinstance(stats, dict):
            raise ValueError(f'gate {gate}: stats must be an object')
        fires = _nonneg_int(stats.get('fires'), f'gate {gate}: fires')
        refusals = _nonneg_int(stats.get('refusals'), f'gate {gate}: refusals')
        cost_s = _cost(stats.get('cost_s'), f'gate {gate}: cost_s')
        decision, reason = _decision(fires, refusals, cost_s)
        summary[decision] += 1
        decisions[gate] = {
            'decision': decision,
            'reason': reason,
            'fires': fires,
            'refusals': refusals,
            'cost_s': cost_s,
        }
    return {'schema': REVIEW_SCHEMA, 'decisions': decisions, 'summary': summary}


def read_rollup(path):
    try:
        with open(path, 'rb') as handle:
            data = handle.read(MAX_ROLLUP_BYTES + 1)
    except OSError as error:
        raise ValueError(f'rollup unreadable: {path}: {error}') from error
    if len(data) > MAX_ROLLUP_BYTES:
        raise ValueError(f'rollup too large: {path}')
    try:
        return json.loads(data.decode('utf-8'))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError(f'rollup invalid JSON: {error}') from error


def main(argv):
    if len(argv) != 2 or argv[0] != '--rollup':
        print('GATE_REVIEW_REFUSED: usage: --rollup PATH', file=sys.stderr)
        return 1
    try:
        review = review_rollup(read_rollup(argv[1]))
    except ValueError as error:
        print(f'GATE_REVIEW_REFUSED: {error}', file=sys.stderr)
        return 1
    print(json.dumps(review, sort_keys=True, separators=(',', ':')))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))

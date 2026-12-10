#!/usr/bin/env python3
"""Admission census for a bead tracker: what the conveyor can actually start.

Prints open-ish / with a `paths:` line / skipped for a missing one / runnable as written
(paths + a control box + a planted box). Read-only, one `br list` call unless --blockers is given.

Why it exists: a lane reads only the `paths:` line in a bead's description and prints
`PIPE SKIP ... no paths line; exit 0` when it is absent, so those beads are invisible rather than
blocked. Measured 2026-12-09: 539 of 915 open+rework beads had no such line, and 112 of those
carried acceptance path tokens that all exist at HEAD - i.e. admission quality, not concurrency,
was the binding constraint. See docs/beads-adoption.md.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from kitlib_run import run  # noqa: E402  (one spawn primitive: group cancel, deadline, caps)

BOX = re.compile(r'- \[.\]\s*(?:\[[a-z]\]\s*)?(?:\[[a-z]+\]\s*)?(control|planted)\s*:', re.I)
DEADLINE_S = 300.0


def br(args: list[str], db: str | None) -> tuple[int | None, str]:
    cmd = ['br'] if db is None else ['br', '--db', db]
    r = run([*cmd, *args], deadline_s=DEADLINE_S, max_output_bytes=256 * 1024 * 1024)
    return r.rc, r.stdout.decode('utf-8', 'replace')


def main() -> int:
    ap = argparse.ArgumentParser(description='Admission census for the bead tracker')
    ap.add_argument('--json', action='store_true', help='machine-readable output')
    ap.add_argument('--db', metavar='PATH', help='use this br tracker instead of the ambient tracker')
    ap.add_argument('--blockers', action='store_true',
                    help='also count runnable beads waiting on open blockers (one br call per bead)')
    args = ap.parse_args()

    rc, text = br(['list', '--json', '--limit', '0', '--status', 'all'], args.db)
    if rc != 0:
        print(f'bead-paths-census: br list rc={rc}', file=sys.stderr)
        return 3
    try:
        issues = json.loads(text)['issues']
    except (ValueError, KeyError):
        print('bead-paths-census: br list returned no JSON', file=sys.stderr)
        return 3

    openish = [i for i in issues if i.get('status') in ('open', 'rework')]
    with_paths = [i for i in openish
                  if any(line.strip().startswith('paths:') for line in (i.get('description') or '').splitlines())]
    ids_with = {i['id'] for i in with_paths}
    skipped = [i for i in openish if i['id'] not in ids_with]

    runnable = []
    for i in with_paths:
        ac = i.get('acceptance_criteria') or ''
        ac = ac if isinstance(ac, str) else json.dumps(ac)
        words = {m.group(1).lower() for m in BOX.finditer(ac)}
        if {'control', 'planted'} <= words:
            runnable.append(i)

    data = {
        'openish': len(openish),
        'with_paths': len(with_paths),
        'skipped_no_paths': len(skipped),
        'runnable_as_written': len(runnable),
    }
    if args.blockers:
        waiting = 0
        for i in runnable:
            rc, deps = br(['dep', 'list', i['id'], '--json'], args.db)
            if rc != 0:
                continue
            try:
                rows = json.loads(deps)
            except ValueError:
                continue
            if any(r.get('type') == 'blocks' and r.get('status') != 'closed' for r in rows):
                waiting += 1
        data['runnable_waiting_on_blockers'] = waiting

    if args.json:
        print(json.dumps(data, sort_keys=True))
        return 0
    print(f"open-ish={data['openish']}")
    print(f"with_paths={data['with_paths']}")
    print(f"skipped_no_paths={data['skipped_no_paths']}")
    print(f"runnable_as_written={data['runnable_as_written']}")
    if 'runnable_waiting_on_blockers' in data:
        print(f"  of which waiting on open blockers={data['runnable_waiting_on_blockers']}")
    else:
        print('  (waiting-on-blockers not counted; pass --blockers for the slow pass)')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())

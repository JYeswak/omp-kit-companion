#!/usr/bin/env python3
"""PLANRECORD1 (ompkit-q7e42): the plan pillar script maps the `planning score` verdict to its
exit code, driven by a stub `omp-kit` on PATH. A PASS reads 0, a FAIL reads 1, and anything
unreadable reads 3, so the pillar is never green on a plan nobody can score. stdlib only."""
from __future__ import annotations

import json
import os
import stat
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))
from kitlib_tmp import owned_tmp  # noqa: E402
from pysafe import run_bounded  # noqa: E402

SCRIPT = ROOT / 'scripts' / 'mission-pillar-plan.py'
# The stub prints the JSONL `planning score --json` prints: one mission row, then the overall row.
STUB = """#!/bin/sh
printf '%s\\n' "$*" > "$STUB_ARGS"
case "$STUB_MODE" in
  garbage) echo 'not json'; exit "${STUB_RC:-0}" ;;
  empty) exit "${STUB_RC:-0}" ;;
esac
printf '{"ok":true,"data":{"kind":"mission","mission":"plan","status":"%s"}}\\n' "${STUB_MISSION:-$STUB_STATUS}"
printf '{"ok":true,"data":{"kind":"overall","mission":"all","status":"%s"}}\\n' "$STUB_STATUS"
exit "${STUB_RC:-0}"
"""


def main() -> None:
    count = 0
    with owned_tmp('mission-pillar-plan-test') as work:
        work = Path(work)
        stubdir = work / 'bin'
        stubdir.mkdir()
        stub = stubdir / 'omp-kit'
        stub.write_text(STUB)
        stub.chmod(stub.stat().st_mode | stat.S_IXUSR)
        emptydir = work / 'empty'
        emptydir.mkdir()
        args_file = work / 'args.txt'

        def run(*args: str, path: str | None = None, **env: str):
            full = {**os.environ, 'PATH': path if path is not None else f'{stubdir}{os.pathsep}{os.environ["PATH"]}',
                    'STUB_ARGS': str(args_file), **env}
            result = run_bounded([sys.executable, '-B', str(SCRIPT), *args], timeout=60, env=full, cwd=ROOT)
            assert result.outcome == 'OK', result
            return result.returncode, result.text(), result.text('stderr')

        def verdict(**env: str) -> int:
            rc, out, err = run('--pillar', 'plan', '--json', **env)
            payload = json.loads(out)
            assert payload['pillar'] == 'plan' and payload['exit_code'] == rc, (out, err)
            return rc

        assert verdict(STUB_STATUS='PASS') == 0
        assert verdict(STUB_STATUS='FAIL', STUB_RC='1') == 1
        assert verdict(STUB_STATUS='UNKNOWN', STUB_RC='3') == 3
        count += 3

        # The overall row decides, never an earlier mission row.
        assert verdict(STUB_STATUS='FAIL', STUB_RC='1', STUB_MISSION='PASS') == 1
        assert verdict(STUB_STATUS='PASS', STUB_MISSION='FAIL') == 0
        count += 2

        # Unreadable is never green: a verdict that is not a pass or fail, a PASS that omp-kit did not
        # exit 0 with, output with no overall row, no output, and no omp-kit at all all read 3.
        assert verdict(STUB_STATUS='NOT_APPLICABLE') == 3
        assert verdict(STUB_STATUS='PASS', STUB_RC='1') == 3
        assert verdict(STUB_STATUS='PASS', STUB_MODE='garbage') == 3
        assert verdict(STUB_STATUS='PASS', STUB_MODE='empty') == 3
        rc, out, _ = run('--pillar', 'plan', '--json', path=str(emptydir), STUB_STATUS='PASS')
        assert rc == 3 and json.loads(out)['status'] == 'UNKNOWN' and 'could not start' in json.loads(out)['reason'], out
        count += 5

        # It scores this repository, with JSON, through the one documented command.
        run('--pillar', 'plan', '--json', STUB_STATUS='PASS')
        assert args_file.read_text().split() == ['planning', 'score', '--repo', str(ROOT), '--json'], args_file.read_text()
        run('--pillar', 'plan', '--repo', str(work), '--json', STUB_STATUS='PASS')
        assert args_file.read_text().split()[3] == str(work)
        count += 2

        # Plain output is one line; a pillar the script does not measure is a usage error, not a verdict.
        rc, out, _ = run('--pillar', 'plan', STUB_STATUS='FAIL', STUB_RC='1')
        assert rc == 1 and out.strip() == 'plan: FAIL', out
        rc, _, err = run('--pillar', 'learning', STUB_STATUS='PASS')
        assert rc == 2 and 'invalid choice' in err, err
        count += 2
    print(f'{count} passed, 0 failed')


if __name__ == '__main__':
    main()

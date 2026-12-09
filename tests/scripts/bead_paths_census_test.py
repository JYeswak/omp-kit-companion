"""The admission census must agree with itself, and must count a bead with no `paths:` line as skipped.

Two checks: the live tracker (internal consistency), and a planted tracker served by a fake `br`
on PATH (a bead without the line is skipped; one with it is not). The second is the negative that
fails if the census stops reading the line the lane actually reads.
"""
import json
import os
import stat
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / 'scripts'))
from kitlib_run import run  # noqa: E402
from kitlib_tmp import owned_tmp  # noqa: E402

CENSUS = str(REPO / 'scripts' / 'bead-paths-census.py')


def census(env=None) -> dict:
    r = run([sys.executable, CENSUS, '--json'], deadline_s=600.0, cwd=REPO,
            max_output_bytes=1024 * 1024, env=env)
    out = r.stdout.decode('utf-8', 'replace')
    assert r.rc == 0, f'census rc={r.rc}: {out[:400]}{r.stderr.decode("utf-8", "replace")[:400]}'
    return json.loads(out)


def planted() -> dict:
    """A fake `br` serving one bead with no paths line and one with it."""
    tmp = Path(owned_tmp('census-planted').path)
    issue = lambda i, d: {  # noqa: E731
        'id': i, 'status': 'open', 'description': d,
        'acceptance_criteria': '- [ ] [a] [build] control: does a thing: `true` -> rc 0\n- [ ] [b] [build] planted: fails before: `false` -> rc 1',
    }
    payload = {'issues': [issue('ompkit-aaaaa', 'WHAT: x'), issue('ompkit-bbbbb', 'paths: src/x.ts\nWHAT: y')]}
    br = tmp / 'br'
    br.write_text(f'#!/bin/sh\ncat <<\'JSON\'\n{json.dumps(payload)}\nJSON\n')
    br.chmod(br.stat().st_mode | stat.S_IEXEC)
    env = dict(os.environ, PATH=f'{tmp}:{os.environ["PATH"]}')
    return census(env=env)


def main() -> int:
    # The live half reads this repository's own tracker. A remote suite shard has no tracker for this repo,
    # so `br list` fails there for an environmental reason; that is a skip for the live half only. The planted
    # case below always runs, so a shard that cannot see the tracker still proves the paths: parsing.
    try:
        probe = run(['br', '--db', str(REPO / '.beads' / 'beads.db'), 'list', '--json', '--limit', '1'], deadline_s=120.0, cwd=REPO,
                    max_output_bytes=1024 * 1024)
        probe_rc = probe.rc
    except OSError as error:  # br absent on a shard is the same environmental skip as a refused list
        probe_rc, probe = 127, None
        probe_error = error.__class__.__name__
    if probe_rc != 0:
        print(f'SKIP live census: tracker unavailable here (br list rc={probe_rc}); planted case still runs' if probe_rc != 127 else f'SKIP live census: br unavailable here ({probe_error}); planted case still runs')
        live = None
    else:
        live = census()
    if live is not None:
        for key in ('openish', 'with_paths', 'skipped_no_paths', 'runnable_as_written'):
            assert key in live, f'missing {key}'
        assert live['with_paths'] + live['skipped_no_paths'] == live['openish'], live
        assert live['runnable_as_written'] <= live['with_paths'], live
        assert live['openish'] > 0, live

    p = planted()
    assert p == {'openish': 2, 'with_paths': 1, 'skipped_no_paths': 1, 'runnable_as_written': 1}, p
    print('census ok', live, '| planted', p)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())

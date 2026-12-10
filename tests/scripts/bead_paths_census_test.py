"""Check the live census and prove an explicit fixture beats an ambient tracker."""
from __future__ import annotations

import json
import os
import shutil
import stat
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / 'scripts'))
from kitlib_run import run  # noqa: E402
from kitlib_tmp import owned_tmp  # noqa: E402

CENSUS = str(REPO / 'scripts' / 'bead-paths-census.py')


def census(*args: str, env: dict[str, str] | None = None) -> dict[str, int]:
    r = run([sys.executable, CENSUS, '--json', *args], deadline_s=600.0, cwd=REPO,
            max_output_bytes=1024 * 1024, env=env)
    out = r.stdout.decode('utf-8', 'replace')
    assert r.rc == 0, f'census rc={r.rc}: {out[:400]}{r.stderr.decode("utf-8", "replace")[:400]}'
    return json.loads(out)


def planted() -> dict[str, int]:
    """Removing the explicit database binding must report the wrong counts."""
    def issue(bead_id: str, description: str) -> dict[str, str]:
        return {
            'id': bead_id, 'status': 'open', 'description': description,
            'acceptance_criteria': '- [ ] [a] [build] control: `true` -> rc 0\n'
                                   '- [ ] [b] [build] planted: `false` -> rc 1',
        }

    # The fixture br models the native selector's precedence without needing br on a CI shard.
    with owned_tmp('census-planted') as path:
        tmp = Path(path)
        fixture = tmp / 'fixture tracker'
        ambient = tmp / 'ambient'
        fixture.mkdir()
        ambient.mkdir()
        (fixture / 'beads.db').write_text(json.dumps({'issues': [
            issue('fx-pathless', 'WHAT: x'), issue('fx-runnable', 'paths: src/x.ts\nWHAT: y'),
        ]}), encoding='utf-8')
        (ambient / 'beads.db').write_text(json.dumps({'issues': [
            issue('ambient-runnable', 'paths: src/other.ts\nWHAT: z'),
        ]}), encoding='utf-8')
        (fixture / 'deps.json').write_text('[{"type":"blocks","status":"open"}]', encoding='utf-8')
        (ambient / 'deps.json').write_text('[]', encoding='utf-8')
        br = tmp / 'br'
        br.write_text('''#!/bin/sh
set -eu
db=$BEADS_DB
if [ "$1" = --db ]; then
    db=$2
    shift 2
fi
case "$1:$2" in
    list:--json) cat "$db" ;;
    dep:list) cat "${db%/*}/deps.json" ;;
    *) exit 2 ;;
esac
''', encoding='utf-8')
        br.chmod(br.stat().st_mode | stat.S_IEXEC)
        env = dict(os.environ, PATH=f'{tmp}:{os.environ["PATH"]}', BEADS_DB=str(ambient / 'beads.db'))

        ambient_counts = census('--blockers', env=env)
        assert ambient_counts == {
            'openish': 1, 'with_paths': 1, 'skipped_no_paths': 0, 'runnable_as_written': 1,
            'runnable_waiting_on_blockers': 0,
        }, ambient_counts
        return census('--db', str(fixture / 'beads.db'), '--blockers', env=env)


def main() -> int:
    p = planted()
    assert p == {
        'openish': 2, 'with_paths': 1, 'skipped_no_paths': 1, 'runnable_as_written': 1,
        'runnable_waiting_on_blockers': 1,
    }, p

    # A remote shard may not have a live tracker. The planted case always runs.
    db = REPO / '.beads' / 'beads.db'
    if not db.is_file() or shutil.which('br') is None:
        print('SKIP live census: tracker or br unavailable here; planted case still runs')
        live = None
    else:
        live = census('--db', str(db))
    if live is not None:
        for key in ('openish', 'with_paths', 'skipped_no_paths', 'runnable_as_written'):
            assert key in live, f'missing {key}'
        assert live['with_paths'] + live['skipped_no_paths'] == live['openish'], live
        assert live['runnable_as_written'] <= live['with_paths'], live
        assert live['openish'] > 0, live

    print('census ok', live, '| planted', p)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())

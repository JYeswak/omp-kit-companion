"""Seeded census: explicit --db always; never probes a workspace .beads.

The build test seeds its own native tracker per run (br init + mkbead rows +
sync --import-only, the tests/scripts/bead_lint_goal_path_test.py style) and
counts it with an explicit --db. No code path reads REPO/.beads, so an empty
incidental tracker in the workspace cannot flake the gate.
"""
from __future__ import annotations

import json
import os
import shutil
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / 'scripts'))
import bead_lint  # noqa: E402
from kitlib_run import run  # noqa: E402
from kitlib_tmp import owned_tmp  # noqa: E402

CENSUS = str(REPO / 'scripts' / 'bead-paths-census.py')
POST = '2026-10-31T00:00:00Z'
EXPECTED = {
    'openish': 2,
    'with_paths': 1,
    'skipped_no_paths': 1,
    'runnable_as_written': 1,
    'runnable_waiting_on_blockers': 1,
}
EMPTY = {
    'openish': 0,
    'with_paths': 0,
    'skipped_no_paths': 0,
    'runnable_as_written': 0,
    'runnable_waiting_on_blockers': 0,
}
CONTROL_ACC = (
    '- [ ] [a] [build] control: `true` -> rc 0\n'
    '- [ ] [b] [build] planted: `false` -> rc 1'
)


def census(*args: str, env: dict[str, str] | None = None) -> dict[str, int]:
    r = run([sys.executable, CENSUS, '--json', *args], deadline_s=600.0, cwd=str(REPO),
            max_output_bytes=1024 * 1024, env=env)
    out = r.stdout.decode('utf-8', 'replace')
    assert r.rc == 0, f'census rc={r.rc}: {out[:400]}{r.stderr.decode("utf-8", "replace")[:400]}'
    return json.loads(out)


def br_at(real_br: str, repo: Path, env: dict[str, str], *args: str) -> str:
    r = run([real_br, *args], deadline_s=60.0, cwd=str(repo),
            max_output_bytes=1024 * 1024, env=env)
    out = r.stdout.decode('utf-8', 'replace')
    assert r.rc == 0, f'br {" ".join(args)} rc={r.rc}: {out[:400]}{r.stderr.decode("utf-8", "replace")[:400]}'
    return out


def seed_env(tmp: Path) -> dict[str, str]:
    return {
        'PATH': os.environ.get('PATH', '/usr/bin:/bin'),
        'HOME': str(tmp),
        'XDG_STATE_HOME': str(tmp / 'state'),
        'OMP_KIT_FLEET_WATCH_CONFIG': str(tmp / 'no-fleet.json'),
    }


def seed_tracker(tmp: Path, name: str) -> tuple[str, dict[str, str]]:
    """Init a native tracker under tmp and seed the two-bead census fixture."""
    real_br = shutil.which('br')
    if not real_br:
        raise RuntimeError('native br is required on PATH')
    repo = tmp / name
    repo.mkdir(parents=True)
    env = seed_env(tmp)
    db = str(repo / '.beads' / 'beads.db')
    br_at(real_br, repo, env, '--db', db, 'init', '--prefix', 'fx')
    rows = [
        bead_lint.mkbead(
            'fx-pathless', desc='WHAT: seed pathless bead. WHY: proves skipped counts.',
            acc=CONTROL_ACC, created_at=POST,
        ),
        bead_lint.mkbead(
            'fx-runnable', desc='paths: src/seeded.ts\nWHAT: seed runnable bead. WHY: proves explicit --db counts.',
            acc=CONTROL_ACC, created_at=POST,
            deps=[bead_lint.dep_to('fx-runnable', 'fx-pathless')],
        ),
    ]
    for row in rows:
        row.update(title=row['id'], updated_at=POST, source_repo='.', created_by='census-seed')
        row.pop('source_repo_path', None)
    (repo / '.beads' / 'issues.jsonl').write_text(
        ''.join(json.dumps(row) + '\n' for row in rows), encoding='utf-8'
    )
    br_at(real_br, repo, env, '--db', db, 'sync', '--import-only')
    return db, env


def seed_empty(tmp: Path, name: str) -> tuple[str, dict[str, str]]:
    real_br = shutil.which('br')
    if not real_br:
        raise RuntimeError('native br is required on PATH')
    repo = tmp / name
    repo.mkdir(parents=True)
    env = seed_env(tmp)
    db = str(repo / '.beads' / 'beads.db')
    br_at(real_br, repo, env, '--db', db, 'init', '--prefix', 'fx')
    return db, env


def control() -> dict[str, int]:
    with owned_tmp('census-seeded') as path:
        tmp = Path(path)
        db, env = seed_tracker(tmp, 'tracker')
        counts = census('--db', db, '--blockers', env=env)
        assert counts == EXPECTED, counts
        return counts


def prove_incidental() -> int:
    """Old workspace probe fails on an empty incidental tracker; seeded run passes."""
    with owned_tmp('census-incidental') as path:
        tmp = Path(path)
        seeded_db, env = seed_tracker(tmp, 'seeded')
        empty_db, _ = seed_empty(tmp, 'workspace')
        empty_counts = census('--db', empty_db, '--blockers', env=env)
        assert empty_counts == EMPTY, empty_counts
        try:
            assert empty_counts['openish'] > 0, empty_counts
        except AssertionError:
            old_fails = True
        else:
            print('OLD PROBE DID NOT FAIL: empty incidental tracker still reports openish > 0')
            return 1
        assert old_fails
        # The ambient BEADS_DB points at the empty incidental tracker, yet the
        # explicit --db seeded run must still report the seeded counts.
        leak_env = dict(env, BEADS_DB=empty_db)
        seeded_counts = census('--db', seeded_db, '--blockers', env=leak_env)
        assert seeded_counts == EXPECTED, seeded_counts
        print(f'incidental proof ok: old probe fails on {empty_counts}, seeded run {seeded_counts} with BEADS_DB incidental')
        return 0


def main() -> int:
    if '--prove-incidental' in sys.argv[1:]:
        return prove_incidental()
    counts = control()
    print(f'census ok seeded {counts}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())

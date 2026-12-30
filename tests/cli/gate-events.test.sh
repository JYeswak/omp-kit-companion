#!/bin/sh
# Standalone recorder contract: Python/git only; no Bun/Node in installed hooks.
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
# shellcheck source=tests/cli/git-env-fixtures.sh
. "$root/tests/cli/git-env-fixtures.sh"
python3 -B - "$root" "$@" <<'PY'
from __future__ import annotations
import datetime, hashlib, json, os, pathlib, pty, runpy, shutil, sys
from unittest.mock import patch
root = pathlib.Path(sys.argv[1])
sys.path.insert(0, str(root / 'scripts'))
from kitlib_tmp import owned_tmp
from kitlib_run import RunResult, run

def execute(argv: list[str], *, cwd: pathlib.Path | None = None, env: dict[str, str] | None = None,
            check: bool = True, stdin: bytes | None = None) -> RunResult:
    result = run(argv, cwd=str(cwd) if cwd is not None else None, env=env, deadline_s=60, stdin=stdin)
    assert not result.timed_out and not result.truncated, (argv, result)
    if check:
        assert result.rc == 0, 'command %r rc=%s stdout=%s stderr=%s' % (argv, result.rc, result.stdout.decode('utf-8', errors='replace'), result.stderr.decode('utf-8', errors='replace'))
    return result


def stale_deadline_case(case, base):
    repo = base / 'repo'
    repo.mkdir()
    os.chdir(repo)
    os.environ.update(GIT_CEILING_DIRECTORIES=str(base), TMPDIR=str(base), HOME=str(base),
                      GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull, OMP_KIT_GATE_EVENTS_SKIP='1')

    def git(*args, env=None, check=True):
        return execute(['git', *args], env=env, check=check)

    git('init', '-q', '--template=')
    git('config', 'core.hooksPath', '.git/hooks')
    git('config', 'user.name', 'Fixture')
    git('config', 'user.email', 'fixture@example.invalid')
    message = base / 'message'

    if case == 'revert':
        path = repo / 'fixture.txt'
        path.write_text('base line\nlanded line\n')
        git('add', '--', path.name)
        git('commit', '-qm', 'land pre-image', '-m', 'Bead: fixture-earlier')
        path.write_text('base line\npeer wording\n')
        git('add', '--', path.name)
        git('commit', '-qm', 'land peer wording', '-m', 'Bead: fixture-peer')
        peer = git('rev-parse', 'HEAD').stdout.decode().strip()
        # Use the member itself, not a full installation: the regular test
        # below already exercises the installed driver and installer.
        path.write_text('base line\nlanded line\n')
        git('add', '--', path.name)
        member = ['sh', str(root / 'scripts' / 'check-stale-worktree.sh'), str(message)]
        message.write_text('restore pre-image\n\nBead: fixture-other\n')
        refused = execute(member, check=False)
        assert refused.rc == 1 and f'STALE_WORKTREE {path.name} reverts {peer}'.encode() in refused.stderr, refused
        message.write_text(f'restore pre-image\n\nBead: fixture-other\nRevert: {peer}\n')
        allowed = execute(member)
        print(f'STALEWT_DEADLINE_REVERT undeclared rc={refused.rc} declared rc={allowed.rc}')
        return

    module = os.environ.get('GATE_EVENT_REPLAY_MODULE')
    chain = runpy.run_path(module or str(root / 'scripts' / 'gate_event_replay.py'))['run_chain']
    stale = '49-omp-kit-stale-worktree'
    sibling = '50-omp-kit-stale-worktree'
    counts = [23] if case == 'small' else [23] * 9 + [20]
    paths = [repo / f'{i}\tfixture\n.txt' for i in range(len(counts))]
    contents = [''.join(f'line {j}\n' for j in range(count)) for count in counts]
    for path, content in zip(paths, contents):
        path.write_text(content)
    git('add', '--', *(path.name for path in paths))
    git('commit', '-qm', 'seed removal fixture')

    index_env = dict(os.environ, GIT_INDEX_FILE=str(base / 'effective-index'))
    git('read-tree', 'HEAD', env=index_env)
    for path in paths:
        path.write_bytes(b'')
    git('add', '--', *(path.name for path in paths), env=index_env)
    for path, content in zip(paths, contents):
        path.write_text(content)
    git('diff', '--quiet', 'HEAD')
    stats = git('diff', '--cached', '--numstat', '-z', env=index_env).stdout
    assert sum(int(row.split(b'\t', 2)[1]) for row in stats.split(b'\x00')[:-1]) == sum(counts)
    assert stats.count(b'\x00') == len(paths)

    hooks = base / 'hooks.d' / 'commit-msg'
    hooks.mkdir(parents=True)
    for name in (stale, sibling):
        member = hooks / name
        body = 'sleep 60 &\nprintf "%s\\n" "$!"\nwait\n' if case == 'hung' and name == stale else 'exit 0\n'
        member.write_text('#!/bin/sh\n' + body)
        member.chmod(0o700)

    result_by_member = {}
    deadline_scale = (runpy.run_path(str(root / 'scripts' / 'commit-preflight.py'))['scaled_deadline'](2)
                      if case == 'hung' else None)

    def boundary(argv, **kwargs):
        if argv[0] == 'git':
            return run(argv, **kwargs)
        name = pathlib.Path(argv[0]).name
        deadline = kwargs['deadline_s']
        if deadline_scale is not None:
            result = run(argv, **dict(kwargs, deadline_s=deadline / 60 * deadline_scale))
        else:
            # Simulate elapsed wall time, not the chain verdict. 45s lies between
            # the two production deadlines and must preserve the member's rc 7.
            elapsed = 45 if name == stale and case == 'large' else 0
            timed_out = elapsed > deadline
            result = RunResult(None if timed_out else 7 if name == stale else 0,
                               timed_out, timed_out, b'', b'', False, elapsed)
        result_by_member[name] = (deadline, result)
        return result

    if case == 'unclassified':
        # Await a real Git error: an existing, malformed effective index (a
        # missing index would instead look like a valid deletion of every file).
        (base / 'effective-index').write_bytes(b'bad index bytes')
        assert git('diff', '--cached', '--numstat', '-z', env=index_env, check=False).rc != 0

    message.write_text('deadline fixture\n')
    os.environ['GIT_INDEX_FILE'] = index_env['GIT_INDEX_FILE']
    with patch.dict(chain.__globals__, run=boundary):
        rc = chain(str(base), 'commit-msg', [str(message)])
    deadlines = {name: deadline for name, (deadline, _) in result_by_member.items()}
    want_large = case in ('large', 'hung')
    expected = {stale: 60 if want_large else 30, sibling: 30}
    label = 'STALEWT_DEADLINE_' + case.upper()
    result = result_by_member[stale][1]
    verdict = 'MEMBER_TIMEOUT' if result.timed_out else 'MEMBER_REFUSED'
    detail = f'{label} rc={rc} {verdict} deadlines={deadlines}'
    if case == 'hung':
        assert result.timed_out and result.killed, result
        pid = int(result.stdout.strip())
        assert pid > 1, pid  # The descendant was started; PID 0/1 cannot prove cleanup.
        process = execute(['ps', '-p', str(pid), '-o', 'stat='], check=False)
        assert (process.rc, process.stdout.strip()) == (1, b'') or (
            process.rc == 0 and process.stdout.strip().startswith(b'Z')
        ), process
        detail += ' descendant=not-running'
    assert rc == (124 if case == 'hung' else 7) and deadlines == expected, detail
    print(detail)


DEADLINE_CASES = ('large', 'small', 'unclassified', 'hung', 'revert')


def run_deadline_case(case):
    with owned_tmp('stale-worktree-deadline') as scratch, patch.dict(os.environ):
        try:
            stale_deadline_case(case, pathlib.Path(scratch).resolve())
        finally:
            os.chdir(root)


if sys.argv[2:3] == ['--stale-worktree-deadline']:
    assert len(sys.argv) == 4 and sys.argv[3] in DEADLINE_CASES, (
        'usage: gate-events.test.sh --stale-worktree-deadline large|small|unclassified|hung|revert'
    )
    run_deadline_case(sys.argv[3])
    sys.exit(0)

kit_root = root
if sys.argv[2:] == ['--installed']:
    identity = json.loads(execute(['omp-kit', 'doctor', '--scope', 'release', '--json']).stdout)['data']['kit']
    release = identity['release']
    assert release['identity'] == 'RELEASE_ROOT_RESOLVED' and release['source_tag']
    kit_root = pathlib.Path(release['root'])
    print('installed gate-event release:', identity['version'], release['source_tag'], flush=True)
else:
    assert not sys.argv[2:], 'usage: gate-events.test.sh [--installed]'
    for case in DEADLINE_CASES:
        run_deadline_case(case)

with owned_tmp('gate-event-replay') as scratch:
    base = pathlib.Path(scratch).resolve()
    os.environ['GIT_CEILING_DIRECTORIES'] = str(base)
    os.environ['TMPDIR'] = str(base)
    repo = base / 'repo'; repo.mkdir()
    def git(*args: str) -> bytes:
        return execute(['git', '-C', str(repo), *args]).stdout
    git('init', '--quiet', '--template=')
    git('config', 'core.hooksPath', '.git/hooks')
    (repo / 'ordinary.txt').write_text('ordinary staged content\n')
    git('add', '--', 'ordinary.txt')
    message = repo / 'message'; message.write_text('fix: ordinary commit\n\nBead: kit-replay\n')
    state = base / 'state'
    env = dict(os.environ, XDG_STATE_HOME=str(state), BR_ACTOR='ReplaySeat')
    sentinel = 'ghp_' + '7cX9' * 10
    env.update(OMP_KIT_GATE_EVENT_RC='7', OMP_KIT_GATE_EVENT_MESSAGE_FILE=str(message), OMP_KIT_GATE_EVENT_HOOK='commit-msg', OMP_KIT_GATE_EVENT_COMMAND='git commit -F ' + str(message), OMP_KIT_GATE_EVENT_ARGUMENTS=json.dumps([str(message), sentinel + 'x' * 70000]))
    script = root / 'scripts' / 'gate-event.sh'
    execute(['sh', str(script), 'commit', 'HEAD', 'fixture-hook', 'refuse', 'native-shell-17', 'rc=7'], cwd=repo, env=env)
    ledger = state / 'omp-kit' / 'gate-events.jsonl'
    row = json.loads(ledger.read_text().splitlines()[0])
    assert row['event_id'] == 'native-shell-17'
    assert row['rc'] == 7
    assert row['repo'] == str(repo) and row['member'] == 'fixture-hook'
    assert datetime.datetime.fromisoformat(row['started_at'].replace('Z', '+00:00')).tzinfo is not None
    assert row['duration_s'] == 0
    replay = row['replay']
    assert replay['cwd'] == str(repo)
    assert replay['staged_paths'] == ['ordinary.txt']
    assert replay['diff_sha256'] == hashlib.sha256(git('diff', '--cached', '--binary', '--no-ext-diff')).hexdigest()
    assert replay['message'] == message.read_text()
    assert replay['custody'] is not None
    assert replay['arguments']['command'] == env['OMP_KIT_GATE_EVENT_COMMAND']
    assert replay['redacted'] is True and replay['truncated'] is True
    assert len(json.dumps(replay, ensure_ascii=False, separators=(',', ':')).encode()) <= 32768
    assert sentinel not in ledger.read_text()
    # A source zero cannot become a refusal merely because a caller's label says so.
    env['OMP_KIT_GATE_EVENT_RC'] = '0'
    execute(['sh', str(script), 'commit', 'HEAD', 'fixture-hook', 'refuse', 'native-shell-zero', 'rc=0'], cwd=repo, env=env)
    zero = json.loads(ledger.read_text().splitlines()[-1])
    assert zero['kind'] != 'refuse' and zero['rc'] == 0
    # Installed recorder retains the same context without any source checkout imports.
    installed = base / 'installed'; installed.mkdir()
    for name in ('gate-event.sh', 'gate_event_replay.py', 'gate_registry.py', 'kitlib_jsonl.py', 'kitlib_lock.py', 'kitlib_run.py', 'pysafe.py'):
        shutil.copyfile(root / 'scripts' / name, installed / name)
    shutil.copyfile(root / 'src' / 'cc-credential-shapes.v1.json', installed / 'cc-credential-shapes.v1.json')
    shutil.copyfile(root / 'src' / 'secret-output-policy.v1.json', installed / 'secret-output-policy.v1.json')
    execute(['sh', str(installed / 'gate-event.sh'), 'commit', 'HEAD', 'installed-hook', 'refuse', 'installed-id', 'rc=7'], cwd=repo, env=dict(env, OMP_KIT_GATE_EVENT_RC='7'))
    installed_row = json.loads(ledger.read_text().splitlines()[-1])
    assert installed_row['replay']['message'] == message.read_text()
    assert installed_row['replay']['redacted'] is True
    # Missing policy produces no raw fallback row, while the recorder still cannot change exit.
    count = len(ledger.read_text().splitlines())
    (installed / 'secret-output-policy.v1.json').unlink()
    execute(['sh', str(installed / 'gate-event.sh'), 'commit', 'HEAD', 'missing-policy', 'refuse', 'missing-policy-id', 'rc=7'], cwd=repo, env=env)
    assert len(ledger.read_text().splitlines()) == count
    # Exercise the real installed chain runner, not a synthetic replacement.
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'fixture seed')
    (repo / 'ordinary.txt').write_text('changed staged content\n')
    git('add', '--', 'ordinary.txt')
    install_env = dict(env, OMP_KIT_GATE_EVENTS_SKIP='1')
    execute(['sh', str(kit_root / 'scripts' / 'install-commit-msg-bead.sh'), '--no-pushed-beads', str(repo)], env=install_env)
    members = repo / '.git' / 'hooks' / 'hooks.d' / 'commit-msg'
    for member in members.glob('[0-9][0-9]-*'):
        member.chmod(0o600)
    refusing = members / '00-replay-fixture'
    refusing.write_text('#!/bin/sh\nprintf \"fixture refused\\n\" >&2\nexit 7\n')
    refusing.chmod(0o700)
    runner_env = {key: value for key, value in env.items() if not key.startswith('OMP_KIT_GATE_EVENT_')}
    result = execute(['sh', str(repo / '.git' / 'hooks' / 'commit-msg'), str(message)], cwd=repo, env=runner_env, check=False)
    assert result.rc == 7
    hooked = json.loads(ledger.read_text().splitlines()[-1])
    assert hooked['gate'] == '00-replay-fixture' and hooked['rc'] == 7, (hooked, result.stdout, result.stderr)
    assert hooked['replay']['arguments']['argv'] == [str(message)]
    assert hooked['replay']['message'] == message.read_text()
    assert hooked['replay']['staged_paths'] == ['ordinary.txt']
    assert hooked['repo'] == str(repo) and hooked['member'] == '00-replay-fixture'
    assert hooked['duration_s'] > 0 and hooked['started_at'] <= hooked['ts']
    unborn = base / 'unborn'; unborn.mkdir()
    execute(['git', 'init', '--quiet', '--template='], cwd=unborn)
    result = execute(['sh', str(repo / '.git' / 'hooks' / 'commit-msg'), str(message)],
                     cwd=unborn, env=runner_env, check=False)
    assert result.rc == 7
    cold = json.loads(ledger.read_text().splitlines()[-1])
    assert cold['repo'] == str(unborn) and cold['target'] == 'HEAD', cold

    copy_bin = base / 'copy-failure'; copy_bin.mkdir()
    cp = copy_bin / 'cp'
    cp.write_text('#!/bin/sh\ncase "$1" in */gate_event_replay.py) exit 42;; esac\nexec "$REAL_CP" "$@"\n')
    cp.chmod(0o700)
    installed_failure = execute(['sh', str(kit_root / 'scripts' / 'install-commit-msg-bead.sh'),
                                 '--no-pushed-beads', str(unborn)], check=False,
                                env=dict(install_env, PATH=str(copy_bin) + os.pathsep + install_env['PATH'],
                                         REAL_CP=shutil.which('cp')))
    assert installed_failure.rc != 0 and b'cannot install the gate-event driver' in installed_failure.stderr
    assert not (unborn / '.git' / 'hooks' / 'commit-msg').exists()
    # A real pre-push chain records both the quiet control and planted refusal, with distinct attempts.
    push_members = repo / '.git' / 'hooks' / 'hooks.d' / 'pre-push'
    for member in push_members.glob('[0-9][0-9]-*'):
        member.chmod(0o600)
    # Repos with the top-level finding helper have a dedicated channel; the unpromoted fixture does not.
    shutil.copyfile(root / 'scripts' / 'kitlib-findings.sh', repo / '.git' / 'hooks' / 'kitlib-findings.sh')
    eager = base / 'wrapper-calls'
    shims = base / 'driver-path'; shims.mkdir()
    python = shims / 'python3'
    python.write_text('#!/bin/sh\ncase "$1" in -c|-B|*/gate_event_replay.py) printf "%s\\n" "$1" >> "$WRAPPER_CALLS";; esac\n'
                      'exec "$REAL_PYTHON" "$@"\n')
    python.chmod(0o700)
    driver_env = dict(runner_env, PATH=str(shims) + os.pathsep + runner_env['PATH'],
                      WRAPPER_CALLS=str(eager), REAL_PYTHON=sys.executable)
    for name, body in [
        ('00-quiet-fixture', 'cat\nprintf "FINDING\\tnested\\tECHO\\tfake\\tignore\\t-\\n"'),
        ('01-refusing-fixture', 'cat\nsleep 0.05\nexit 9'),
    ]:
        member = push_members / name
        member.write_text('#!/bin/sh\n' + body + '\n'); member.chmod(0o700)
    previous = len(ledger.read_text().splitlines())
    data = b'0123456789 remote-refs\n'
    push = execute(['sh', str(repo / '.git' / 'hooks' / 'pre-push'), 'origin', 'fixture-remote'], cwd=repo,
                   env=driver_env, check=False, stdin=data)
    assert push.stdout == data * 2, push.stdout
    assert b'nested' not in push.stderr, push.stderr
    calls = eager.read_text().splitlines()
    assert calls == ['-B'], calls  # The predecessor starts per-member clocks and recorder subprocesses.
    assert push.rc == 9, (push.rc, push.stdout, push.stderr)
    push_rows = [json.loads(line) for line in ledger.read_text().splitlines()[previous:]]
    assert [(row['member'], row['kind'], row['rc']) for row in push_rows] == [('00-quiet-fixture', 'pass', 0), ('01-refusing-fixture', 'refuse', 9)], (push_rows, push.stdout, push.stderr)
    assert all(row['repo'] == str(repo) and row['hook'] == 'pre-push' and row['duration_s'] > 0 and row['started_at'] <= row['ts'] for row in push_rows)
    assert len({row['attempt'] for row in push_rows}) == 1
    assert push_rows[1]['duration_s'] >= 0.05
    again = execute(['sh', str(repo / '.git' / 'hooks' / 'pre-push'), 'origin', 'fixture-remote'], cwd=repo, env=runner_env, check=False)
    assert again.rc == 9 and json.loads(ledger.read_text().splitlines()[-1])['attempt'] != push_rows[0]['attempt']
    # Shorten only the fixture's member deadline. The candidate's actual
    # installed driver must record the timer RED before the successor starts.
    for member in push_members.glob('[0-9][0-9]-*'):
        member.chmod(0o600)
    hung = push_members / '00-hung-fixture'
    hung.write_text('#!/bin/sh\nexec sleep 4\n'); hung.chmod(0o700)
    tail = push_members / '01-after-timeout'
    tail.write_text('#!/bin/sh\ngrep -Fq 00-hung-fixture \"$HUNG_LEDGER\" || exit 19\ncat\n')
    tail.chmod(0o700)
    pre = len(ledger.read_text().splitlines())
    driver = repo / '.git' / 'hooks'
    driver_env = dict(runner_env, PYTHONPATH=str(driver / 'hooks.d' / 'commit-msg'))
    plant = ('import sys; from gate_event_replay import run_chain; '
             'raise SystemExit(run_chain(sys.argv[1], \"pre-push\", [\"origin\", \"fixture-remote\"], member_deadline_s=1.5))')
    timed = execute(['python3', '-B', '-c', plant, str(driver)], cwd=repo, check=False, stdin=data,
                    env=dict(driver_env, HUNG_LEDGER=str(ledger)))
    assert timed.rc == 124 and b'MEMBER_TIMEOUT' in timed.stderr and timed.stdout == data, timed
    observed = [json.loads(line) for line in ledger.read_text().splitlines()[pre:]]
    assert [(row['member'], row['kind'], row['rc']) for row in observed] == [
        ('00-hung-fixture', 'timeout', 124), ('01-after-timeout', 'pass', 0)]
    assert 'MEMBER_TIMEOUT' in observed[0]['detail']
    hung.chmod(0o600); tail.chmod(0o600)
    terminal = push_members / '00-tty-fixture'
    terminal.write_text('#!/bin/sh\ncat\nprintf \"tty-hook-complete\\n\"\n')
    terminal.chmod(0o700)
    master, slave = pty.openpty()
    try:
        tty_plant = 'import os, sys; os.dup2(int(sys.argv.pop(1)), 0); ' + plant
        scaled_deadline = runpy.run_path(str(root / 'scripts' / 'commit-preflight.py'))['scaled_deadline']
        tty_run = run(['python3', '-B', '-c', tty_plant, str(slave), str(driver)], cwd=str(repo),
                      deadline_s=scaled_deadline(4), inherit_fds=[slave], env=driver_env)
    finally:
        os.close(slave); os.close(master)
    assert tty_run.rc == 0 and tty_run.stdout == b'tty-hook-complete\n' and not tty_run.timed_out, tty_run
    # Every metadata field is another secret surface, not just the replay object.
    metadata_env = dict(env, BR_ACTOR=sentinel, OMP_KIT_GATE_EVENT_RC='7')
    execute(['sh', str(script), sentinel, sentinel, sentinel, 'refuse', sentinel, sentinel + 'x' * 70000], cwd=repo, env=metadata_env)
    raw_metadata = ledger.read_text().splitlines()[-1]
    metadata = json.loads(raw_metadata)
    assert sentinel not in raw_metadata and metadata['metadata_redacted'] is True
    assert metadata['metadata_truncated'] is True
    # Replacement decoding is visibly lossy, never an exact replay claim.
    message.write_bytes(b'commit message with invalid UTF-8: \xff\n')
    execute(['sh', str(script), 'commit', 'HEAD', 'invalid-utf8', 'refuse', 'invalid-utf8-id', 'rc=7'], cwd=repo, env=dict(env, OMP_KIT_GATE_EVENT_RC='7'))
    lossy = json.loads(ledger.read_text().splitlines()[-1])['replay']
    assert lossy['truncated'] is True
    # LEDGERFIXTURE1 (ompkit-1ra0d.194): with no XDG_STATE_HOME the ledger is the live one under HOME; a hook whose
    # cwd is the system temp root (macOS reads /tmp as /private/tmp) is a fixture and records nothing there.
    home = base / 'home'; home.mkdir()
    live_env = {k: v for k, v in env.items() if k not in ('XDG_STATE_HOME', 'TMPDIR')}
    live_env.update(HOME=str(home), OMP_KIT_GATE_EVENT_RC='7')
    live_ledger = home / '.local' / 'state' / 'omp-kit' / 'gate-events.jsonl'
    execute(['sh', str(script), 'commit', 'HEAD', 'live-control', 'refuse', 'live-control-id', 'rc=7'], cwd=pathlib.Path('/'), env=live_env)
    assert [json.loads(line)['event_id'] for line in live_ledger.read_text().splitlines()] == ['live-control-id']
    execute(['sh', str(script), 'commit', 'HEAD', 'system-temp-fixture', 'refuse', 'system-temp-id', 'rc=7'], cwd=pathlib.Path('/tmp'), env=live_env)
    assert [json.loads(line)['event_id'] for line in live_ledger.read_text().splitlines()] == ['live-control-id'], live_ledger.read_text()
print('gate-event replay contract passed')
PY

#!/bin/sh
# Standalone recorder contract: Python/git only; no Bun/Node in installed hooks.
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
# shellcheck source=tests/cli/git-env-fixtures.sh
. "$root/tests/cli/git-env-fixtures.sh"
python3 -B - "$root" "$@" <<'PY'
from __future__ import annotations
import datetime, hashlib, json, os, pathlib, pty, runpy, shutil, sys, time
from unittest.mock import patch
root = pathlib.Path(sys.argv[1])
sys.path.insert(0, str(root / 'scripts'))
from kitlib_tmp import owned_tmp
from kitlib_run import RunResult, run

_SCALED_DEADLINE = None


def scaled_fixture_deadline(floor_s: float) -> float:
    global _SCALED_DEADLINE
    if _SCALED_DEADLINE is None:
        _SCALED_DEADLINE = runpy.run_path(str(root / 'scripts' / 'commit-preflight.py'))['scaled_deadline']
    return _SCALED_DEADLINE(floor_s)


def execute(argv: list[str], *, cwd: pathlib.Path | None = None, env: dict[str, str] | None = None,
            check: bool = True, stdin: bytes | None = None) -> RunResult:
    result = run(argv, cwd=str(cwd) if cwd is not None else None, env=env, deadline_s=scaled_fixture_deadline(60), stdin=stdin)
    assert not result.timed_out and not result.truncated, (argv, result)
    if check:
        assert result.rc == 0, 'command %r rc=%s stdout=%s stderr=%s' % (argv, result.rc, result.stdout.decode('utf-8', errors='replace'), result.stderr.decode('utf-8', errors='replace'))
    return result


# The predecessor shell runner (0146a9de^) starts per-member clocks and a
# recorder subprocess for every member. Plant it as the slow arm beside the
# current one-process driver on byte-identical fixture members.
OLD_RUNNER = r'''#!/bin/sh
# chain runner: run every executable NN-<name> member in hooks.d/<type> in
# sort order. Only numeric-prefixed entries run: helper libraries shipped
# beside members (no NN- prefix) are never executed arg-less. Stdin-fed hook
# types replay one buffered copy of the input to each member.
set -u
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
# GATEATTR1 (ompkit-t7y0r): kitlib_member_findings decides which lines an aggregator takes from a member.
if [ -f "$here/kitlib-findings.sh" ]; then
	# shellcheck source=scripts/kitlib-findings.sh
	. "$here/kitlib-findings.sh"
elif [ -f "$here/scripts/kitlib-findings.sh" ]; then
	# shellcheck source=scripts/kitlib-findings.sh
	. "$here/scripts/kitlib-findings.sh"
fi
kind=$(basename -- "$0")
input=""
case "$kind" in
	pre-push | reference-transaction | post-rewrite)
		input=$(mktemp "${TMPDIR:-/tmp}/hook-input.XXXXXX") || exit 1 # tempsafe: predecessor fixture runner preserved for comparison
		cat > "$input"
		;;
esac
rc=0
# GATEEVENTS1 runner v8: per-member wall start and monotonic elapsed accompany verdicts;
# each verdict is one gate-events row (act = commit/publish, gate = member name); FINDING lines (kitlib-findings.sh
# grammar) from every member are collected into ONE envelope printed once at the end, and the chain exits
# non-zero once iff any member found something. A legacy member that exits non-zero without FINDING lines
# contributes one finding carrying its last stderr line, so nothing is silenced during the conversion.
ledger="$here/hooks.d/commit-msg/gate-event.sh"
case "$kind" in pre-commit | commit-msg | prepare-commit-msg) act=commit ;; pre-push) act=publish ;; *) act=$kind ;; esac
target=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || printf '%s' '')
# A pre-push invocation is one latency sample, even if a long-lived parent shell reuses its pid.
attempt="git-$PPID"
if [ "$kind" = pre-push ]; then attempt="$attempt-$(python3 -c 'import time; print(time.time_ns())')"; fi
findings=$(mktemp "${TMPDIR:-/tmp}/hook-findings.XXXXXX") || exit 1 # tempsafe: predecessor fixture runner preserved for comparison
run_member() {
	first=''
	IFS= read -r first < "$hook" || :
	case "$first" in
		'#!'*) "$hook" "$@" ;;
		*) sh "$hook" "$@" ;;
	esac
}
for hook in "$here/hooks.d/$kind"/[0-9][0-9]-*; do
	[ -e "$hook" ] || continue
	[ -x "$hook" ] || continue
	# NFS ACCESS can ignore mode bits; disabled members still need to stay disabled.
	# Reuse the clock process for stat, before allocating per-member scratch.
	# Python <3.10 on macOS makes monotonic() process-relative; use the shared kernel clock.
	member_clock=$(python3 -c 'import os,stat,sys,time; print(time.time(), time.clock_gettime(time.CLOCK_MONOTONIC)) if os.stat(sys.argv[1]).st_mode & stat.S_IXUSR else None' "$hook") || exit "$?"
	[ -n "$member_clock" ] || continue
	member=$(basename -- "$hook")
	member_rc=0
	errf=$(mktemp "${TMPDIR:-/tmp}/hook-stderr.XXXXXX") || exit 1 # tempsafe: predecessor fixture runner preserved for comparison
	# GATEATTR1 (ompkit-t7y0r): the member writes its findings to its own channel, so a line it echoes
	# from a nested run cannot be read here as this member's finding.
	member_channel=$(mktemp "${TMPDIR:-/tmp}/hook-findings.XXXXXX") || exit 1 # tempsafe: predecessor fixture runner preserved for comparison
	: > "$member_channel"
	member_started_epoch=${member_clock% *}
	member_started_mono=${member_clock#* }
	if [ -n "$input" ]; then out=$(KITLIB_FINDINGS_FD="$member_channel" run_member "$@" < "$input" 2> "$errf") || member_rc=$?; else out=$(KITLIB_FINDINGS_FD="$member_channel" run_member "$@" 2> "$errf") || member_rc=$?; fi
	member_finished_mono=$(python3 -c 'import time; print(time.clock_gettime(time.CLOCK_MONOTONIC))')
	# GATEATTR1 review F2: the member's channel is its only source (kitlib_member_findings), so a line it
	# echoed from a nested run cannot be attributed to this member. A hook installed before this function
	# existed - or one whose companion copy is stale - must degrade to the old harvest rather than call an
	# absent function: measured as `.git/hooks/reference-transaction: line 67: kitlib_member_findings: command
	# not found` from an already-installed hook, three times in one suite run.
	if command -v kitlib_member_findings >/dev/null 2>&1; then
		printf '%s\n' "$out" >"$member_channel.out"
		harvested=$(kitlib_member_findings "$member_channel.out" "$member_channel")
		if [ -n "$harvested" ]; then
			n=$(printf '%s\n' "$harvested" | grep -c '^FINDING' || :)
			printf '%s\n' "$harvested" >> "$findings"
		else
			n=0
		fi
		rm -f "$member_channel.out"
	else
		n=$(printf '%s\n' "$out" | grep -c '^FINDING	' || :)
		printf '%s\n' "$out" | grep '^FINDING	' >> "$findings" || :
		if [ -s "$member_channel" ]; then
			n=$((n + $(grep -c '^FINDING' "$member_channel" || :)))
			cat "$member_channel" >> "$findings"
		fi
	fi
	rm -f "$member_channel"
	# Converted members speak only in FINDING lines; anything else on stdout is passed through unchanged.
	printf '%s\n' "$out" | grep -v '^FINDING	' | grep -v '^$' || :
	cat "$errf" >&2
	if [ "$member_rc" -ne 0 ] && [ "$n" -eq 0 ]; then
		last=$(grep -m 1 -E 'REFUSE|refused|FAIL|error' "$errf" | tr '\t' ' ')
		[ -n "$last" ] || last=$(grep -v '^$' "$errf" | head -n 1 | tr '\t' ' ')
		printf 'FINDING\t%s\tMEMBER_REFUSED\t%s\t%s\t-\n' "$member" "${last:-exit $member_rc with no message}" "read the member output above" >> "$findings"
		n=1
	fi
	rm -f "$errf"
	# Exit once, with the first refusing member's own code (installer probes and `--check` read it).
	if [ "$n" -ne 0 ] && [ "$rc" -eq 0 ]; then if [ "$member_rc" -ne 0 ]; then rc=$member_rc; else rc=1; fi; fi
	if [ -x "$ledger" ]; then
		if [ "$member_rc" -eq 0 ]; then row=pass; else row=refuse; fi
		message_file=''
		case "$kind" in commit-msg | prepare-commit-msg) message_file=${1:-} ;; esac
		OMP_KIT_GATE_EVENT_STARTED_EPOCH=$member_started_epoch OMP_KIT_GATE_EVENT_STARTED_MONO=$member_started_mono \
		OMP_KIT_GATE_EVENT_FINISHED_MONO=$member_finished_mono \
		OMP_KIT_GATE_EVENT_RC=$member_rc OMP_KIT_GATE_EVENT_HOOK=$kind OMP_KIT_GATE_EVENT_MESSAGE_FILE=$message_file \
			sh "$ledger" "$act" "$target" "$member" "$row" "$attempt" "findings=$n rc=$member_rc" "$@" || :
	fi
done
[ -z "$input" ] || rm -f "$input"
if [ "$rc" -ne 0 ]; then
	total=$(grep -c . "$findings" || :)
	printf '%s REFUSED: %s finding(s); fix every one, then retry once:\n' "$act" "$total" >&2
	while IFS='	' read -r _tag gate code detail remedy fix; do
		printf '  %s %s: %s\n    remedy: %s\n' "$gate" "$code" "$detail" "$remedy" >&2
		[ "$fix" = "-" ] || printf '    fix: %s\n' "$fix" >&2
	done < "$findings"
	[ -z "${OMP_KIT_FINDINGS_JSON:-}" ] || cat "$findings"
fi
rm -f "$findings"
exit $rc
'''


def install_old_runner(path: pathlib.Path) -> None:
    path.write_text(OLD_RUNNER)
    path.chmod(0o700)


def shape_env_for(state_dir: pathlib.Path, base: pathlib.Path) -> dict[str, str]:
    clean = {key: value for key, value in os.environ.items()
             if not key.startswith(('GIT_', 'OMP_KIT_GATE_EVENT_'))}
    clean.update(GIT_CEILING_DIRECTORIES=str(base), TMPDIR=str(base), HOME=str(base),
                 GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull,
                 XDG_STATE_HOME=str(state_dir))
    return clean


def write_member(hook_root: pathlib.Path, kind: str, name: str, body: str) -> None:
    member = hook_root / 'hooks.d' / kind / name
    member.parent.mkdir(parents=True, exist_ok=True)
    member.write_text('#!/bin/sh\n' + body + '\n')
    member.chmod(0o700)


def prepare_save_repo(repo: pathlib.Path, base: pathlib.Path) -> dict[str, str]:
    env = shape_env_for(repo.parent / 'seed-state', base)
    repo.mkdir(parents=True, exist_ok=True)
    (repo / 'docs').mkdir(exist_ok=True)
    (repo / 'src').mkdir(exist_ok=True)
    (repo / 'docs' / 'note.md').write_text('# Note\n\nseed doc\n')
    (repo / 'src' / 'helper.ts').write_text("export const helper = 'seed';\n")
    (repo / 'src' / 'app.ts').write_text("import { helper } from './helper';\nexport const app = helper;\n")

    def git(*args: str) -> None:
        execute(['git', '-C', str(repo), *args], env=env)

    git('init', '-q', '--template=')
    git('config', 'core.hooksPath', '.git/hooks')
    git('config', 'user.name', 'Fixture')
    git('config', 'user.email', 'fixture@example.invalid')
    git('add', '--', 'docs/note.md', 'src/helper.ts', 'src/app.ts')
    git('commit', '-qm', 'fixture: seed')
    return env


def apply_save_edit(repo: pathlib.Path, env: dict[str, str], shape: str) -> None:
    execute(['git', '-C', str(repo), 'reset', '--hard', 'HEAD'], env=env)
    if shape == 'doc':
        path = repo / 'docs' / 'note.md'
        path.write_text(path.read_text() + 'doc update\n')
        execute(['git', '-C', str(repo), 'add', '--', 'docs/note.md'], env=env)
    elif shape == 'mixed':
        (repo / 'docs' / 'note.md').write_text('# Note\n\nmixed update\n')
        (repo / 'src' / 'helper.ts').write_text("export const helper = 'mixed';\n")
        (repo / 'src' / 'app.ts').write_text("import { helper } from './helper';\nexport const app = helper;\n")
        execute(['git', '-C', str(repo), 'add', '--', 'docs/note.md', 'src/app.ts', 'src/helper.ts'], env=env)
    elif shape == 'planted':
        path = repo / 'docs' / 'note.md'
        path.write_text(path.read_text() + 'planted update\n')
        execute(['git', '-C', str(repo), 'add', '--', 'docs/note.md'], env=env)
    elif shape == 'refusing':
        (repo / 'docs' / 'note.md').write_text('# Note\n\nrefusing update\n')
        (repo / 'src' / 'helper.ts').write_text("export const helper = 'refusing';\n")
        (repo / 'src' / 'app.ts').write_text("import './live-missing-fixture';\n")
        execute(['git', '-C', str(repo), 'add', '--', 'docs/note.md', 'src/app.ts', 'src/helper.ts'], env=env)
    else:
        raise AssertionError(shape)


def read_ledger_rows(state_dir: pathlib.Path) -> list[dict]:
    ledger = state_dir / 'omp-kit' / 'gate-events.jsonl'
    assert ledger.is_file(), ledger
    return [json.loads(line) for line in ledger.read_text().splitlines()]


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
    deadline_scale = scaled_fixture_deadline(2) if case == 'hung' else None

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
installed_mode = False
if sys.argv[2:] == ['--installed']:
    installed_mode = True
    identity = json.loads(execute(['omp-kit', 'doctor', '--scope', 'release', '--json']).stdout)['data']['kit']
    release = identity['release']
    assert release['identity'] == 'RELEASE_ROOT_RESOLVED' and release['source_tag']
    kit_root = pathlib.Path(release['root'])
    manifest = kit_root / 'release-manifest.json'
    manifest_sha = hashlib.sha256(manifest.read_bytes()).hexdigest() if manifest.is_file() else 'no-manifest'
    print('installed gate-event release:', identity['version'], release['source_tag'], release['root'], manifest_sha, flush=True)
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
    install_env = dict(env, OMP_KIT_GATE_EVENTS_SKIP='1', OMP_KIT_GATE_MEMBER_DEADLINE_S=str(int(scaled_fixture_deadline(60))))
    execute(['sh', str(kit_root / 'scripts' / 'install-commit-msg-bead.sh'), '--no-pushed-beads', str(repo)], env=install_env)
    pristine_hooks = base / 'installed-hooks-snapshot'
    shutil.copytree(repo / '.git' / 'hooks', pristine_hooks)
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

    # [a] build: two isolated hook runner invocations under one parent emit distinct
    # invocation and member-event identities; sibling members join once. The planted
    # predecessor shell runner (git-$PPID alias) collides on the same parent.
    ident_new = base / 'identity-new-hooks'
    shutil.copytree(pristine_hooks, ident_new)
    for member in (ident_new / 'hooks.d' / 'commit-msg').glob('[0-9][0-9]-*'):
        member.unlink()
    ident_members = ident_new / 'hooks.d' / 'commit-msg'
    alpha = ident_members / '00-alpha'
    beta = ident_members / '01-beta'
    alpha.write_text('#!/bin/sh\nexit 0\n')
    beta.write_text('#!/bin/sh\nprintf "fixture refusal\\n" >&2\nexit 5\n')
    alpha.chmod(0o700)
    beta.chmod(0o700)
    ident_old = base / 'identity-old-hooks'
    shutil.copytree(ident_new, ident_old)
    install_old_runner(ident_old / 'commit-msg')
    same_parent = ['sh', '-c', 'sh "$1" "$2"; sh "$1" "$2"', 'sh']
    pre_identity = len(ledger.read_text().splitlines())
    new_run = execute([*same_parent, str(ident_new / 'commit-msg'), str(message)], cwd=repo, env=runner_env, check=False)
    assert new_run.rc == 5, new_run
    identity_rows = [json.loads(line) for line in ledger.read_text().splitlines()][pre_identity:]
    assert len(identity_rows) == 4, identity_rows
    assert all(row.get('invocation_id') and row.get('event_id') for row in identity_rows), identity_rows
    by_invocation = {}
    for row in identity_rows:
        by_invocation.setdefault(row['invocation_id'], []).append(row)
    assert len(by_invocation) == 2 and all(len(rows) == 2 for rows in by_invocation.values()), by_invocation
    assert len({row['event_id'] for row in identity_rows}) == 4, identity_rows
    assert len({row['attempt'] for row in identity_rows}) == 1, identity_rows
    assert all(row['invocation_id'] != row['attempt'] and row['event_id'] != row['attempt'] for row in identity_rows), identity_rows
    assert sorted((row['member'], row['kind'], row['rc']) for row in identity_rows) == sorted(
        [('00-alpha', 'pass', 0), ('01-beta', 'refuse', 5)] * 2), identity_rows
    assert all(row['repo'] == str(repo) and row['duration_s'] >= 0 and row['started_at'] <= row['ts'] for row in identity_rows), identity_rows
    pre_old = len(ledger.read_text().splitlines())
    old_run = execute([*same_parent, str(ident_old / 'commit-msg'), str(message)], cwd=repo, env=runner_env, check=False)
    assert old_run.rc == 5, old_run
    old_rows = [json.loads(line) for line in ledger.read_text().splitlines()][pre_old:]
    assert len(old_rows) == 4, old_rows
    assert all(not row.get('invocation_id') and row.get('event_id') == row.get('attempt') for row in old_rows), old_rows
    assert len({row['attempt'] for row in old_rows}) == 1 and len({row['event_id'] for row in old_rows}) == 1, old_rows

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
    python.write_text('#!/bin/sh\ncase "$1" in -c|-B|*/gate_event_replay.py) printf \"%s\\n\" "$1" >> "$WRAPPER_CALLS";; esac\n'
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

    # [b] build: the predecessor shell runner (planted slow arm) and the
    # current one-driver runner run the same eight fixture members on the same
    # three save shapes. Old pays setup per member; new pays it once.
    if not installed_mode:
        save = base / 'save-shapes'; save.mkdir()
        shape_base = shape_env_for(save / 'state', base)
        shape_repo = save / 'repo'
        prepare_save_repo(shape_repo, base)
        closure = pristine_hooks / 'hooks.d' / 'commit-msg'
        build_members = [(f'{index:02d}-fixture-{name}', name) for index, name in enumerate(
            ('doc', 'mixed', 'fragments', 'regexploit', 'pysafe', 'tempsafe', 'paths', 'refuse'), 1)]
        current_hooks = save / 'current-hooks'
        old_hooks = save / 'old-hooks'
        for hook_root in (current_hooks, old_hooks):
            shutil.copytree(closure, hook_root / 'hooks.d' / 'commit-msg')
            (hook_root / 'hooks.d' / 'pre-commit').mkdir(parents=True)
            shutil.copyfile(root / 'scripts' / 'kitlib-findings.sh', hook_root / 'kitlib-findings.sh')
            for name, _ in build_members:
                write_member(hook_root, 'pre-commit', name, 'sleep 0.02')
        shutil.copyfile(pristine_hooks / 'pre-commit', current_hooks / 'pre-commit')
        (current_hooks / 'pre-commit').chmod(0o700)
        install_old_runner(old_hooks / 'pre-commit')
        build_shim_dir = save / 'shims'; build_shim_dir.mkdir()
        build_shim = build_shim_dir / 'python3'
        build_shim.write_text('#!/bin/sh\ncase "$1" in -c|-B|*/gate_event_replay.py) printf \"%s\\n\" "$1" >> "$WRAPPER_CALLS";; esac\n'
                              'exec "$REAL_PYTHON" "$@"\n')
        build_shim.chmod(0o700)
        for shape in ('doc', 'mixed', 'planted'):
            results = {}
            for label, hook_root in (('old', old_hooks), ('current', current_hooks)):
                for name, _ in build_members:
                    body = ('printf "planted member refused\\n" >&2\nexit 7'
                            if shape == 'planted' and name.endswith('-refuse') else 'sleep 0.02')
                    write_member(hook_root, 'pre-commit', name, body)
                apply_save_edit(shape_repo, shape_base, shape)
                run_state = save / 'state' / f'{label}-{shape}'
                run_state.mkdir(parents=True)
                calls = save / f'calls-{label}-{shape}'
                if calls.exists():
                    calls.unlink()
                run_env = dict(shape_base, XDG_STATE_HOME=str(run_state),
                               PATH=str(build_shim_dir) + os.pathsep + shape_base.get('PATH', ''),
                               WRAPPER_CALLS=str(calls), REAL_PYTHON=sys.executable)
                started = time.monotonic()
                result = execute([str(hook_root / 'pre-commit')], cwd=shape_repo, env=run_env, check=False)
                elapsed = time.monotonic() - started
                rows = read_ledger_rows(run_state)
                verdicts = [(row['member'], row['kind'], row['rc']) for row in rows]
                calls_list = calls.read_text().splitlines() if calls.exists() else []
                results[label] = (result, verdicts, elapsed, calls_list)
                print(f'SAVE_SHAPE_BUILD shape={shape} runner={label} seconds={elapsed:.3f} python_calls={len(calls_list)} rc={result.rc}', flush=True)
            old_result, old_verdicts, old_elapsed, old_calls = results['old']
            new_result, new_verdicts, new_elapsed, new_calls = results['current']
            assert new_result.rc == old_result.rc, (shape, old_result, new_result)
            assert new_result.stdout == old_result.stdout, (shape, old_result.stdout, new_result.stdout)
            assert new_result.stderr == old_result.stderr, (shape, old_result.stderr, new_result.stderr)
            assert new_verdicts == old_verdicts, (shape, old_verdicts, new_verdicts)
            expected_members = [name for name, _ in build_members]
            assert [member for member, _, _ in new_verdicts] == expected_members, (shape, new_verdicts)
            if shape == 'planted':
                assert new_result.rc == 7 and new_verdicts[-1] == ('08-fixture-refuse', 'refuse', 7), new_verdicts
            else:
                assert new_result.rc == 0 and all(kind == 'pass' and rc == 0 for _, kind, rc in new_verdicts), new_verdicts
            assert new_calls == ['-B'], new_calls
            assert len(old_calls) >= len(build_members) * 3 and len(old_calls) > len(new_calls), old_calls
            assert new_elapsed < old_elapsed, (shape, old_elapsed, new_elapsed)

    # [b] live: the installed release's hook runner on the same three edits,
    # with the predecessor shell runner planted as the before arm in an
    # isolated copy. Real installed members keep their duties; a source-
    # consuming refusal remains named in the output and ledger.
    if installed_mode:
        live = base / 'live-save-shapes'; live.mkdir()
        live_base = shape_env_for(live / 'state', base)
        live_repo = live / 'repo'
        prepare_save_repo(live_repo, base)
        live_hooks = live_repo / '.git' / 'hooks'
        shutil.copytree(pristine_hooks, live_hooks, symlinks=True)
        shutil.copyfile(root / 'scripts' / 'kitlib-findings.sh', live_hooks / 'kitlib-findings.sh')
        live_old_hooks = live / 'old-hooks'
        shutil.copytree(live_hooks, live_old_hooks, symlinks=True)
        install_old_runner(live_old_hooks / 'pre-commit')
        installed_driver = live_hooks / 'hooks.d' / 'commit-msg' / 'gate_event_replay.py'
        source_driver = kit_root / 'scripts' / 'gate_event_replay.py'
        assert hashlib.sha256(installed_driver.read_bytes()).hexdigest() == hashlib.sha256(source_driver.read_bytes()).hexdigest()
        pre_members = sorted(
            path.name for path in (live_hooks / 'hooks.d' / 'pre-commit').glob('[0-9][0-9]-*')
            if path.is_file() and path.stat().st_mode & 0o111)
        assert pre_members, pre_members
        print('LIVE_INSTALLED_HOOKS members=' + ','.join(pre_members), flush=True)
        for shape in ('doc', 'mixed', 'refusing'):
            results = {}
            for label, hook_root in (('old', live_old_hooks), ('new', live_hooks)):
                apply_save_edit(live_repo, live_base, shape)
                run_state = live / 'state' / f'{label}-{shape}'
                run_state.mkdir(parents=True)
                run_env = dict(live_base, XDG_STATE_HOME=str(run_state), OMP_KIT_GATE_MEMBER_DEADLINE_S=str(int(scaled_fixture_deadline(60))))
                started = time.monotonic()
                result = execute([str(hook_root / 'pre-commit')], cwd=live_repo, env=run_env, check=False)
                elapsed = time.monotonic() - started
                rows = read_ledger_rows(run_state)
                verdicts = [(row['member'], row['kind'], row['rc']) for row in rows]
                results[label] = (result, verdicts, elapsed, rows)
                print(f'LIVE_SAVE_TIMING shape={shape} runner={label} seconds={elapsed:.3f} rc={result.rc} members={len(verdicts)}', flush=True)
            old_result, old_verdicts, old_elapsed, old_rows = results['old']
            new_result, new_verdicts, new_elapsed, new_rows = results['new']
            assert new_result.rc == old_result.rc, (shape, old_result, new_result)
            assert new_verdicts == old_verdicts, (shape, old_verdicts, new_verdicts)
            assert [member for member, _, _ in new_verdicts] == pre_members, (shape, new_verdicts, pre_members)
            gap = old_elapsed - new_elapsed
            print(f'LIVE_SAVE_GAP shape={shape} old_seconds={old_elapsed:.3f} new_seconds={new_elapsed:.3f} gap={gap:.3f} rows={len(new_rows)}', flush=True)
            assert gap > 0, (shape, old_elapsed, new_elapsed)
            for required in ('45-omp-kit-staged-imports', '47-omp-kit-staged-fragments', '54-omp-kit-staged-portable-paths', '57-omp-kit-staged-module-size'):
                assert required in [member for member, _, _ in new_verdicts], (shape, new_verdicts)
            if shape in ('doc', 'mixed'):
                assert new_result.rc == 0 and all(kind == 'pass' and rc == 0 for _, kind, rc in new_verdicts), new_verdicts
                if shape == 'mixed':
                    row45 = next(row for row in new_rows if row['member'] == '45-omp-kit-staged-imports')
                    assert row45['rc'] == 0 and row45['kind'] == 'pass', row45
            else:
                assert new_result.rc != 0, new_result
                refused = [(member, kind, rc) for member, kind, rc in new_verdicts if kind == 'refuse']
                assert any(member == '45-omp-kit-staged-imports' for member, _, _ in refused), (refused, new_verdicts)
                assert b'45-omp-kit-staged-imports' in new_result.stderr, new_result.stderr
                row45 = next(row for row in new_rows if row['member'] == '45-omp-kit-staged-imports')
                assert row45['kind'] == 'refuse' and row45['rc'] != 0, row45
                assert set(row45['replay']['staged_paths']) == {'docs/note.md', 'src/app.ts', 'src/helper.ts'}, row45
print('gate-event replay contract passed')
PY

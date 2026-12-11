#!/bin/sh
# OVNFSACCESS1: stat, not a lying NFS executable-access response, enables a member.
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
. "$root/tests/cli/git-env-fixtures.sh"
python3 -B - "$root" <<'PY'
from __future__ import annotations
import os, pathlib, sys

root = pathlib.Path(sys.argv[1])
sys.path.insert(0, str(root / 'scripts'))
from kitlib_tmp import owned_tmp
from kitlib_run import run


def execute(argv: list[str], *, cwd: pathlib.Path, env: dict[str, str]) -> None:
    result = run(argv, cwd=str(cwd), env=env, deadline_s=60)
    assert not result.timed_out and not result.truncated, (argv, result)
    assert result.rc == 0, (argv, result.rc, result.stdout.decode(), result.stderr.decode())


with owned_tmp('hook-runner-mode') as scratch:
    base = pathlib.Path(scratch).resolve()
    repo = base / 'repo'
    repo.mkdir()
    env = dict(os.environ, TMPDIR=str(base), GIT_CEILING_DIRECTORIES=str(base))
    for name in ('BASH_ENV', 'ENV'):
        env.pop(name, None)
    execute(['git', 'init', '--quiet', '--template='], cwd=repo, env=env)
    execute(['git', 'config', 'core.hooksPath', '.git/hooks'], cwd=repo, env=env)
    execute(['sh', str(root / 'scripts/install-commit-msg-bead.sh'), '--no-pushed-beads', str(repo)],
            cwd=repo, env=dict(env, OMP_KIT_GATE_EVENTS_SKIP='1'))
    hooks = repo / '.git/hooks'
    # Preserve the installed driver's closure; replace only the exercised members.
    members = hooks / 'hooks.d/pre-commit'
    members.rename(hooks / 'installed-pre-commit-members')
    members.mkdir()
    enabled = members / '01-enabled'
    disabled = members / '02-disabled'
    control = members / '03-control-755'
    # No shebang: an access-only runner invokes these through sh even on Linux,
    # where the kernel would reject direct execution of the mode-600 member.
    enabled.write_text('printf ran > "$MODE_ENABLED_RAN"\n')
    disabled.write_text('printf ran > "$MODE_DISABLED_RAN"\n')
    control.write_text('#!/bin/sh\nprintf ran > "$MODE_CONTROL_RAN"\n')
    enabled.chmod(0o700)
    disabled.chmod(0o600)
    control.chmod(0o755)
    assert disabled.stat().st_mode & 0o777 == 0o600
    assert control.stat().st_mode & 0o777 == 0o755
    enabled_ran = base / 'enabled-ran'
    disabled_ran = base / 'disabled-ran'
    control_ran = base / 'control-755-ran'
    access_lied = base / 'access-lied'
    probe = base / 'access-probe'
    probe.mkdir()
    (probe / 'sitecustomize.py').write_text('''import os
from pathlib import Path

real_access = os.access

def access(path, mode, *args, **kwargs):
    if mode == os.X_OK and os.fspath(path) == os.environ['MODE_DISABLED']:
        Path(os.environ['MODE_ACCESS_LIED']).write_text('yes')
        return True
    return real_access(path, mode, *args, **kwargs)

os.access = access
''')

    def skipped_disabled(runner: pathlib.Path) -> bool:
        enabled_ran.unlink(missing_ok=True)
        disabled_ran.unlink(missing_ok=True)
        control_ran.unlink(missing_ok=True)
        access_lied.unlink(missing_ok=True)
        case_env = dict(env, PYTHONPATH=str(probe), MODE_DISABLED=str(disabled),
                        MODE_ACCESS_LIED=str(access_lied), MODE_ENABLED_RAN=str(enabled_ran),
                        MODE_DISABLED_RAN=str(disabled_ran), MODE_CONTROL_RAN=str(control_ran))
        execute(['sh', str(runner)], cwd=repo, env=case_env)
        assert access_lied.read_text() == 'yes', 'the dispatcher did not exercise the false-positive access probe'
        assert enabled_ran.read_text() == 'ran', 'enabled member did not execute'
        assert control_ran.read_text() == 'ran', 'mode-755 control did not execute'
        return not disabled_ran.exists()

    runner = hooks / 'pre-commit'
    assert skipped_disabled(runner), 'mode-600 member executed when executable access lied'
    # Planted access-only mutant loses the SAME real-member oracle. Application
    # errors cannot count as a kill: skipped_disabled requires a clean runner
    # exit and the enabled member's real output before examining the disabled one.
    driver = hooks / 'hooks.d/commit-msg/gate_event_replay.py'
    source = driver.read_text()
    mode_check = ' or not hook.stat().st_mode & stat.S_IXUSR'
    assert source.count(mode_check) == 1, 'the access-only mutant must remove exactly the installed mode check'
    driver.write_text(source.replace(mode_check, '', 1))
    assert not skipped_disabled(runner), 'access-only mutant survived the disabled-member oracle'

print('hook runner mode contract passed')
PY

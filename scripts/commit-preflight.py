#!/usr/bin/env python3
"""Aggregate source staged checks and the installed pre-commit staged members.

--files PATH... overlays working bytes onto HEAD; no option judges the caller's
effective staged index, including GIT_INDEX_FILE. Both use a private index and
object directory, never writing the caller's index or object store. --message
FILE supplies planned trailers; absent it Deploy-Step uses an empty message.
--tests FILE... (EXPORTTEST1, EXPORTPARITY1) runs those test files in the
verdict's shape: native `git archive` of the judged index stamped with the HEAD
commit, a fresh `git init -q` (no history), the generated MANIFEST.tsv, and a
long TMPDIR under the export's var/agent-tmp, each file through `heavy`. A
failing file is REFUSED EXPORT_TEST_FAILED naming it. Absent --tests no test runs.
--tests affected (PREFLIGHTAFFECTED1) selects the files the push gate's affected-test stage
would run for the staged paths (scripts/affected-tests.ts) and runs those the same way.
"""
import argparse
import atexit
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import math
import os
from pathlib import Path
import queue
import re
import signal
import sys
import shutil
import stat
import threading
import time
from typing import Callable, Optional

from disk_admission import (admit_expected_bytes, admission_target, DiskAdmissionRefused, reclaim_export_decision,
                            tracked_tree_bytes)
from kitlib_proc import safe_pid
from kitlib_run import exec_current, run
import kitlib_tmp
from kitlib_tmp import owned_tmp

# PREFLIGHTLEAK1 (ompkit-h3pto.22): a signal or self-deadline ends this process mid-run, and the
# export (0.2-1.3 GB) must not survive it. kitlib_run leaves one reaper session per process that
# owns every running session: its pipe reaches EOF when this process dies however it dies, and
# the reaper SIGKILLs each session still being written into before the hook retires the dir. A
# SIGKILLed run traps nothing; its dir keeps the six-field .owner (pid and process_start), which
# is what the scratch reaper needs to prove the owner dead and reuse it.
_PROCESSING: set = set()
_PROCESSING_LOCK = threading.Lock()


def _report_stderr(text: str) -> None:
    try:
        sys.stderr.write(text)
        sys.stderr.flush()
    except (OSError, ValueError):
        pass


def _settle_owned(allocate: Callable[[], 'kitlib_tmp.OwnedTmp']) -> str:
    """Allocate one owned dir that every termination path can retire.

    The dir is allocated in a queue.SimpleQueue for the signal hook: a non-reentrant lock
    taken twice in the main thread raises there, and with it the cleanup. A dir whose own
    removal failed stays registered (kitlib_tmp keeps it until it is really gone), so the
    exit and signal hooks retry it; nothing here may sweep the live registry, which still
    holds this run's scratch — including the private object store git is using.
    """
    box: queue.SimpleQueue = queue.SimpleQueue()
    # Registered empty BEFORE allocation: the owner record write costs a ``ps`` read, and a
    # signal in that window must still retire a dir that may already exist.
    with _PROCESSING_LOCK:
        _PROCESSING.add(box)
    try:
        owned = allocate()
    except BaseException:
        with _PROCESSING_LOCK:
            _PROCESSING.discard(box)
        raise
    box.put(owned)
    return owned.path


def _retire_owned() -> None:
    """Stop this process's child sessions, then retire every owned dir; never raises."""
    try:
        import pysafe
        pysafe.kill_live_groups()
    except BaseException as error:  # the dir must still be retired when the sweep itself fails
        _report_stderr('commit-preflight: child session sweep failed: ' + str(error) + '\n')
    with _PROCESSING_LOCK:
        boxes = list(_PROCESSING)
    for box in boxes:
        try:
            owned = box.get_nowait()
        except queue.Empty:
            continue
        try:
            owned.cleanup()
        except OSError as error:
            _report_stderr('commit-preflight: owned dir left for the reaper at ' + owned.path + ': ' + str(error) + '\n')
        with _PROCESSING_LOCK:
            _PROCESSING.discard(box)
    kitlib_tmp.cleanup_all_owned_tmp()


def _on_terminating_signal(signum: int, frame) -> None:
    """SIGTERM/SIGINT/SIGHUP: retire every owned dir and re-raise with the default action.

    Registered after kitlib_tmp's own handler, so kitlib_tmp removes the dirs THIS hook is
    retiring; the hook is what stops the sessions still writing into the export first.
    """
    _retire_owned()
    previous = kitlib_tmp._previous.get(signum)
    if callable(previous) and previous is not _on_terminating_signal:
        previous(signum, frame)
        return
    signal.signal(signum, signal.SIG_DFL)
    os.kill(safe_pid(os.getpid()), signum)


def install_termination_hooks() -> None:
    """Hook atexit and the kit's three signals once, from the main thread."""
    atexit.register(_retire_owned)
    if threading.current_thread() is not threading.main_thread():
        return
    for signum in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM):
        if signal.getsignal(signum) == signal.SIG_IGN:
            continue
        signal.signal(signum, _on_terminating_signal)

HERE = Path(__file__).resolve().parent
OVNFS_CHECKOUT_NAME = re.compile(r'[a-z0-9][a-z0-9._-]{0,63}')

# Pinned engine shared with fresh-gate's focused stage. Same tag, default
# severity and checker options in both runners.
SHELLCHECK_IMAGE = 'koalaman/shellcheck:v0.9.0'

# PREFLIGHTPAR1: fixed width for independent checks. Six keeps the six
# ~0.6-1.0 s staged members off one serial path without oversubscribing a land
# host; measured 5.0 s serial -> 2.0 s here (2026-12-09).
STAGED_CHECK_WORKERS = 6

# LOADSCALED1 (ompkit-13jw7): scale the fixed per-command bound by the same
# clamped host-load factor the fixture lane uses (load1/ncpu*4 in [1,4]), so a
# wedged-or-slow daemon still fails UNJUDGED in seconds under load instead of
# flaking a fixed 15 s bound when verdict slots fill after the sample.
def load_factor(load1=None, ncpu=None) -> float:
    """Clamped host-load factor in [1,4]; 1 when the load cannot be read."""
    try:
        current = os.getloadavg()[0] if load1 is None else load1
        cores = (os.cpu_count() or 4) if ncpu is None else ncpu
    except OSError:
        return 1.0
    if not cores or cores <= 0:
        return 1.0
    try:
        factor = (float(current) / float(cores)) * 4.0
    except (TypeError, ValueError, OverflowError):
        return 1.0
    if not math.isfinite(factor):
        return 1.0
    return max(1.0, min(4.0, factor))


def scaled_deadline(base_s: float, load1=None, ncpu=None) -> float:
    """Scale a fixed per-command bound by load_factor(); never below base."""
    return base_s * load_factor(load1, ncpu)


def shellcheck_judge(path, staging, env):
    """Judge one staged shell file with the pinned engine, without a bind mount.

    DOCKERMOUNTWEDGE1: the staging tree may live on an NFS-backed checkout, and
    `docker run -v <nfs>:/archive` hangs OrbStack's file sharing. The engine
    image is scratch-based with no shell, so bake the judge argv at create
    time, `docker cp` the staging tree in (the client streams host bytes over
    the API; no guest mount), `docker start -a`, then remove the container by
    its id. Every docker call runs under command()'s bound, so a wedged daemon
    fails UNJUDGED in seconds instead of hanging the gate.
    """
    created = command(['docker', 'create', '--pull=never', '--network', 'none',
                       SHELLCHECK_IMAGE, '-x', '-P', '/archive', '/archive/' + path], env)
    if created.rc:
        raise RuntimeError('shellcheck create did not judge ' + path + ': '
                           + created.stderr.decode(errors='replace').strip())
    cid = created.stdout.decode(errors='replace').strip()
    if not cid:
        raise RuntimeError('shellcheck create returned no container id for ' + path)
    try:
        copied = command(['docker', 'cp', str(staging) + '/.', cid + ':/archive'], env)
        if copied.rc:
            raise RuntimeError('shellcheck stage copy did not judge ' + path + ': '
                               + copied.stderr.decode(errors='replace').strip())
        return command(['docker', 'start', '-a', cid], env)
    finally:
        removed = command(['docker', 'rm', '-f', cid], env)
        if removed.rc:
            raise RuntimeError('shellcheck container ' + cid + ' for ' + path
                               + ' was not removed and may leak (' +
                               removed.stderr.decode(errors='replace').strip() + ')')


def command(argv, env=None, cwd=None):
    result = run(argv, deadline_s=scaled_deadline(15), grace_s=0.2, max_output_bytes=8 * 1024 * 1024,
                 env=env, cwd=cwd)
    if result.timed_out or result.truncated:
        raise RuntimeError("command was not completely judged: " + str(argv))
    return result


def typecheck_report(root: Path, env: dict) -> str:
    """The advisory typecheck message, collected instead of printed so it can run beside the members.

    PRECHECKPAR1: it reads the working tree and writes nothing the members read, yet it was 12 s of a 15 s
    preflight while the members finished in two. Collecting the text keeps the output order unchanged.
    """
    lines = ['== typecheck (advisory, working tree)']
    try:
        if not (root / 'tsconfig.json').is_file():
            return ''
        # PRECHECKINC1: one build-info file per repository so the advisory pass is incremental on the second
        # run. The checker only uses the flag when this is set; a cold cache costs what it always did.
        cache = Path(os.environ.get('XDG_CACHE_HOME') or (Path.home() / '.cache')) / 'omp-kit' / 'typecheck'
        cache.mkdir(parents=True, exist_ok=True)
        import hashlib
        tag = hashlib.sha256(str(root).encode()).hexdigest()[:16]
        check_env = dict(env, OMP_KIT_TYPECHECK_BUILDINFO=str(cache / (tag + '.tsbuildinfo')))
        result = run(['bun', 'run', '--no-env-file', '--config=/dev/null',
                      str(root / 'scripts' / 'check-typecheck.ts')],
                     deadline_s=55, grace_s=0.2, env=check_env, cwd=str(root))
    except OSError as error:
        return 'typecheck: unavailable: ' + str(error) + chr(10)
    lines.append(result.stdout.decode(errors='replace'))
    lines.append(result.stderr.decode(errors='replace'))
    if result.timed_out or result.truncated or result.rc not in (0, 1, 2):
        lines.append('typecheck: unavailable: checker did not complete (exit ' + str(result.rc) + ')' + chr(10))
    return ''.join(lines)


def advisory_typecheck(root: Path, env: dict) -> None:
    text = typecheck_report(root, env)
    if text:
        sys.stdout.write(text)
        sys.stdout.flush()


def required(argv, env=None):
    result = command(argv, env)
    if result.rc:
        raise RuntimeError(result.stderr.decode(errors="replace") or str(argv))
    return result.stdout


def git_read_argv(verb: str, *args: str) -> list[str]:
    """Build Git status/diff argv without optional index refreshes."""
    return ["git", "--no-optional-locks", verb, *args]


def local_rule_schema(schema: bytes) -> bytes:
    """Admit only the staged Draft 2020-12 document, never a retrieval target."""
    document = json.loads(schema)
    if not isinstance(document, dict) or document.get('$schema') != 'https://json-schema.org/draft/2020-12/schema':
        raise RuntimeError('staged policy/rules.schema.json does not declare Draft 2020-12')
    pending = [document]
    # Check even definitions and annotations: a JSON Pointer can target them.
    # Only the root dialect identifier is allowed, and no $id can move the
    # base URI of a fragment reference outside this document.
    while pending:
        node = pending.pop()
        if isinstance(node, list):
            pending.extend(node)
        elif isinstance(node, dict):
            if '$schema' in node and node is not document:
                raise RuntimeError('nested $schema is not allowed in staged policy/rules.schema.json')
            if '$id' in node:
                raise RuntimeError('$id is not allowed in staged policy/rules.schema.json')
            for key, value in node.items():
                if key in ('$ref', '$dynamicRef', '$recursiveRef') and (
                    not isinstance(value, str) or not value.startswith('#/')
                ):
                    raise RuntimeError(f'{key} must use a same-document JSON Pointer in staged policy/rules.schema.json')
                pending.append(value)
    # Give the validator exactly the checked JSON values (no second reading of
    # duplicate keys or input encoding through a different parser).
    return json.dumps(document, allow_nan=False).encode('ascii')


def rule_schema_advisory(scratch: Path, env: dict) -> None:
    """Report only: judge added/modified JSONL rows from the effective index."""
    rules = 'policy/rules.jsonl'
    scope = 'schema:' + rules
    started = time.monotonic()
    try:
        patch = required(git_read_argv('diff', '--cached', '--text', '--no-color', '--no-ext-diff',
                                       '--no-textconv', '--unified=0', '--inter-hunk-context=0', '--', rules), env)
        # Git emits @@ -old[,count] +new[,count] @@ for each hunk. Added
        # content itself starts with '+'; a deletion has new count zero.
        ranges = []
        for header in patch.split(b'\n'):
            if header.startswith(b'@@ '):
                first, _, count = header.split(b' ', 4)[2][1:].partition(b',')
                ranges.append(range(int(first), int(first) + (int(count) if count else 1)))
        if not any(ranges):
            return
        staged = required(git_read_argv('show', ':' + rules), env).split(b'\n')
        lines = [line for rows in ranges for line in rows if staged[line - 1].strip()]
        if not lines:
            return
        tool = shutil.which('check-jsonschema', path=env.get('PATH'))
        if tool is None:
            raise RuntimeError('check-jsonschema not found on PATH')
        schema = local_rule_schema(required(git_read_argv('show', ':policy/rules.schema.json'), env))
        inputs = {}
        directory = scratch / 'rule-schema'
        directory.mkdir()
        (directory / 'rules.schema.json').write_bytes(schema)
        for line in lines:
            name = f'row-{line}.json'
            (directory / name).write_bytes(staged[line - 1])
            inputs[name] = line
        result = command([tool, '--schemafile', 'rules.schema.json', '--no-cache',
                          '--force-filetype', 'json', '--output-format', 'json', *inputs], env, cwd=directory)
        if result.rc not in (0, 1) or not result.stdout or result.stderr:
            raise RuntimeError(f'check-jsonschema exit {result.rc}: ' + result.stderr.decode(errors='replace').strip())
        verdict = json.loads(result.stdout)
        findings = verdict['errors'] + verdict.get('parse_errors', [])
        details = [f'{rules}:{inputs[entry["filename"]]} {entry.get("path", "$")}: {entry["message"]}'
                   for entry in findings]
        if result.rc == 0 and verdict['status'] == 'ok' and not details:
            label = 'PASS'
            summary = f'{len(inputs)} changed row(s)'
        elif result.rc == 1 and verdict['status'] == 'fail' and details:
            label = 'FINDINGS'
            summary = f'{len(details)} in {len(inputs)} changed row(s)'
        else:
            raise RuntimeError('check-jsonschema returned an inconsistent verdict')
        for detail in details:
            print(f'ADVISORY {detail}')
    except (OSError, RuntimeError, ValueError, TypeError, AttributeError, KeyError, IndexError) as error:
        label, summary = 'UNJUDGED', str(error)
    print(f'ADVISORY {label} {scope}: {summary} ({time.monotonic() - started:.3f}s)', flush=True)


def affected_tests(root: Path, env: dict) -> list:
    """PREFLIGHTAFFECTED1: `--tests affected` selects what the push gate will run, with the gate's own
    selector (scripts/affected-tests.ts) over every staged path, so a builder sees the gate's failures
    before the land does instead of after it."""
    changed = [os.fsdecode(raw) for raw in
               required(git_read_argv('diff', '--cached', '--name-only', '-z'), env).split(b'\0') if raw]
    if not changed:
        return []
    argv = ['bun', 'run', '--no-env-file', '--config=/dev/null', str(HERE / 'affected-tests.ts'), '--root', str(root)]
    for path in changed:
        argv += ['--changed-file', path]
    result = run(argv, deadline_s=120, grace_s=0.2, max_output_bytes=8 * 1024 * 1024, env=env, cwd=str(root))
    if result.timed_out or result.truncated or result.rc:
        raise RuntimeError('affected-test selection failed: ' + result.stderr.decode(errors='replace').strip())
    sys.stderr.write(result.stderr.decode(errors='replace'))
    return [line for line in result.stdout.decode().splitlines() if line.strip()]


def note_has_added_line(stdout, env):
    """Use the native judge's selected fragment; do not reimplement bead/waiver parsing."""
    try:
        verdict = json.loads(stdout)
    except (ValueError, UnicodeError) as error:
        raise RuntimeError('native notes judge returned unreadable JSON') from error
    if verdict.get('verdict') in ('waived', 'exempt'):
        return True
    fragment = verdict.get('fragment')
    if verdict.get('verdict') != 'covered' or not isinstance(fragment, str):
        raise RuntimeError('native notes judge returned no covered fragment')
    stat = required(git_read_argv('diff', '--cached', '--numstat', '-z', 'HEAD', '--', fragment), env)
    added = stat.split(b'\t', 1)[0]
    if not added.isdigit():
        raise RuntimeError('cannot read added-line count for native selected fragment ' + fragment)
    if int(added) > 0:
        return True
    print('commit-notes-delta: REFUSED: ' + fragment + ' has no added note line in this commit; add the note for this change')
    return False


def _ovnfs_source(root: Path, env: dict, checkout_name: Optional[str] = None) -> Optional[tuple[Path, str]]:
    """Prove the exact registered checkout and its canonical source directory."""
    which_path = env.get('PATH', os.defpath) if isinstance(env, dict) else os.defpath
    if shutil.which('ovnfs', path=which_path) is None:
        return None
    # Export callers already proved the local checkout name. Read that row
    # directly rather than depending on the size and latency of the fleet list.
    argv = ['ovnfs', 'ls', checkout_name, '--json'] if checkout_name else ['ovnfs', 'ls', '--json']
    try:
        listing = run(argv, deadline_s=3, grace_s=0.2,
                      max_output_bytes=1 << 20, env=env)
    except (OSError, ValueError, TypeError):
        return None
    if listing.timed_out or listing.truncated or listing.rc != 0:
        return None
    try:
        parsed = json.loads(listing.stdout.decode())
    except (ValueError, UnicodeError):
        return None
    if isinstance(parsed, dict):
        rows = parsed.get('checkouts')
    elif isinstance(parsed, list):
        rows = parsed
    else:
        return None
    if not isinstance(rows, list):
        return None
    try:
        want = os.path.realpath(str(root))
    except OSError:
        return None
    source = None
    for row in rows:
        if not isinstance(row, dict):
            continue
        row_path = row.get('path')
        if not isinstance(row_path, str) or not Path(row_path).is_absolute():
            continue
        try:
            if os.path.realpath(row_path) != want:
                continue
        except OSError:
            continue
        candidate = row.get('source')
        row_name = row.get('name')
        if (source is not None or not isinstance(candidate, str) or not Path(candidate).is_absolute()
                or not isinstance(row_name, str) or not row_name):
            return None
        try:
            canonical = Path(candidate).resolve(strict=True)
            if canonical == Path(want) or not canonical.is_dir():
                return None
        except (OSError, RuntimeError):
            return None
        source = canonical, row_name
    return source


def _ovnfs_source_hooks_dir(checkout: Optional[tuple[Path, str]], env: dict) -> Optional[tuple[Path, str]]:
    if checkout is None:
        return None
    source, name = checkout
    try:
        resolved = run(['git', '-C', str(source), 'rev-parse', '--git-path', 'hooks'],
                       deadline_s=5, grace_s=0.2, max_output_bytes=1 << 20, env=env)
    except (OSError, ValueError, TypeError):
        return None
    if resolved.timed_out or resolved.rc != 0:
        return None
    hooks = Path(os.fsdecode(resolved.stdout).strip())
    if not hooks.is_absolute():
        hooks = source / hooks
    chain = hooks / 'hooks.d' / 'pre-commit'
    if not sorted(chain.glob('[0-9][0-9]-omp-kit-staged-*')):
        return None
    return (hooks, name)


def installed_checks(root: Path, env: dict, source: Optional[tuple[Path, str]] = None,
                     *, checkout_known: bool = False) -> tuple[list, int]:
    """Resolve commit's hook location, not PATH or the source checkout's scripts."""
    hooks = Path(os.fsdecode(required(['git', 'rev-parse', '--git-path', 'hooks'], env)).strip())
    if not hooks.is_absolute():
        hooks = root / hooks
    chain = hooks / 'hooks.d' / 'pre-commit'
    candidates = sorted(chain.glob('[0-9][0-9]-omp-kit-staged-*'))
    if not candidates:
        fallback = _ovnfs_source_hooks_dir(source if checkout_known else _ovnfs_source(root, env), env)
        if fallback is not None:
            hooks, checkout_name = fallback
            print('installed-gate: using source hooks ' + str(hooks) +
                  ' for ovnfs checkout ' + checkout_name, flush=True)
            chain = hooks / 'hooks.d' / 'pre-commit'
            candidates = sorted(chain.glob('[0-9][0-9]-omp-kit-staged-*'))
        if not candidates:
            print('UNKNOWN installed-gate: no installed hook chain at ' + str(hooks), flush=True)
            return [], 0
    if not os.access(hooks / 'pre-commit', os.X_OK):
        print('UNKNOWN installed-gate: installed pre-commit runner is missing or not executable at ' + str(hooks), flush=True)
        return [], 1
    members = [path for path in candidates if path.is_file() and os.access(path, os.X_OK)]
    # These members are required even if an incomplete installation lost one.
    required_members = ('50-omp-kit-staged-tempsafe', '51-omp-kit-staged-kitlib',
                        '54-omp-kit-staged-portable-paths', '55-omp-kit-staged-wallclock')
    missing = set(required_members) - {path.name for path in members}
    for name in sorted(missing):
        print('UNKNOWN installed-gate:' + name + ': missing or not executable at ' + str(chain / name), flush=True)
    return [('installed-gate:' + path.name, [str(path)]) for path in members], len(missing)


# fresh-gate's export shape: a long owned dir holding archive/, TMPDIR at
# archive/var/agent-tmp, so path-length limits fire here and not in the verdict.
EXPORT_DIR = 'fresh-gate.export-test.' + '0' * 24 + '/archive'


def bead_labels(message: Path, env: dict, root: Path) -> list:
    """The owning bead's labels from the message's `Bead: <id>` trailer; empty when it cannot be read.

    ADMITDEADLOCK1: only a storage-labelled bead may take the reclaim route below the floor. A missing
    bead, unreadable tracker or bead without labels yields no storage claim, so the ordinary refusal stands.
    """
    try:
        text = message.read_text(errors='replace')
    except OSError:
        return []
    match = re.search(r'^Bead: (\S+)\s*$', text, re.MULTILINE)
    if match is None:
        return []
    try:
        result = run(['br', 'show', match.group(1), '--json', '--db', str(root / '.beads' / 'beads.db')],
                     deadline_s=10, max_output_bytes=1 << 20, env=env)
    except (OSError, ValueError):
        return []
    if result.rc != 0 or result.truncated:
        return []
    try:
        document = json.loads(result.stdout)
    except ValueError:
        return []
    row = document[0] if isinstance(document, list) and document else document
    labels = row.get('labels') if isinstance(row, dict) else None
    if isinstance(labels, str):
        return [part for part in labels.split(',') if part]
    return [str(label) for label in labels] if isinstance(labels, list) else []


def remote_export_tests(tests: list, env: dict, root: Path, workers: int = 1,
                        changed: Optional[list] = None, tree: Optional[str] = None) -> int:
    """Run the export test list on a worker through rch, with no local archive.

    The worker receives a clean HEAD baseline plus the judged changed paths as an
    overlay, then runs the same suite-metrics stage the local export would run.
    A missing rch, an inadmissible worker or a remote failure is a refusal, never
    a local fallback: the caller is already below the floor.
    """
    rch = shutil.which('rch', path=env.get('PATH'))
    if rch is None:
        print('REFUSED EXPORT_REMOTE_UNAVAILABLE: rch is not on PATH', flush=True)
        return 1
    groups = ([[path] for path in tests if path] if workers <= 1 else
              [[path for path in tests if path.endswith(('.test.sh', '.py'))],
               [path for path in tests if not path.endswith(('.test.sh', '.py'))]])
    for index, group in enumerate(groups):
        group = [path for path in group if path]
        if not group:
            continue
        runner = 'scripts' if group[0].endswith(('.test.sh', '.py')) else 'bun'
        records = f'.rch-export-records-{index}'
        summary = f'.rch-export-summary-{index}.json'
        stage = ['python3', 'scripts/suite-metrics.py', 'stage', '--runner', runner,
                 '--records', records, '--cwd', '.', '--tree', tree or 'HEAD',
                 '--summary', summary, '--workers', str(min(workers, len(group))), '--deadline', '3600']
        argv = [rch, 'exec', '--job', '--require-remote', '--clean-overlay', '--base', 'HEAD']
        for path in changed or []:
            argv += ['--overlay-path', path]
        argv += ['--', 'env', 'PATH=' + env.get('PATH', ''), *stage, *group]
        print('== export-test-remote:' + ' '.join(group), flush=True)
        result = run(argv, deadline_s=3700, grace_s=5, max_output_bytes=8 * 1024 * 1024,
                     env=env, cwd=str(root))
        sys.stdout.write(result.stdout.decode(errors='replace'))
        sys.stdout.write(result.stderr.decode(errors='replace'))
        if result.rc != 0 or result.timed_out or result.truncated:
            return result.rc or 1
    return 0


def export_tests(tests: list, env: dict, root: Path, export_source: Path, workers: int = 1,
                 admission_labels: Optional[list] = None, admission_changed: Optional[list] = None,
                 alternate_root: Optional[Path] = None) -> int:
    """Run each test file in an exact export of the judged index; return failures.

    workers > 1 (the `--tests affected` selection) runs each runner's files as one stage with that
    many workers, as fresh-gate's run_affected_tests does; workers == 1 keeps one stage per file.

    EXPORTPARITY1: use the same long repository var/agent-tmp layout, stamp
    the judged index with HEAD, and initialize a history-free Git root.
    PREFLIGHTNFS1: scratch lives under the registered source of an ovnfs
    checkout, so the owner record names that source; judged bytes still come
    from this checkout.
    """
    parent = export_source / 'var' / 'agent-tmp'
    if export_source != root and not parent.resolve().is_relative_to(export_source):
        raise RuntimeError('registered ovnfs source scratch escapes its repository')
    # DISKADMIT1 (ompkit-774u.9.8): the export's tracked tree is admitted through the kit's one rule
    # before the owned dir (1.4-3 GB) is made. A revision whose tree cannot be measured refuses, as the
    # remote-suite archive does; it is never exported unsized.
    tree = required(['git', 'write-tree'], env).decode('ascii').strip()
    expected = tracked_tree_bytes(root, tree, env=env)
    if expected is None:
        raise DiskAdmissionRefused('DISK_OBSERVER_UNAVAILABLE',
                                   'DISK_ADMISSION_REFUSED: the exact judged tree could not be measured; nothing was created')
    canonical_target = admission_target(export_source)
    try:
        admit_expected_bytes(canonical_target, expected, env)
    except DiskAdmissionRefused as error:
        # ADMITDEADLOCK1 (REWORK): only a real floor refusal may consider the reclaim route; an unavailable
        # observer is not a capacity fact. The reclaim route is a physically distinct, separately admitted
        # export volume, never a bypass of the canonical floor.
        if error.code != 'DISK_ADMISSION_REFUSED':
            raise
        decision = reclaim_export_decision(admission_labels or [], admission_changed or [], canonical_target,
                                           alternate_root, expected, env, error.code)
        print(decision['line'], flush=True)
        if not decision['admitted']:
            if alternate_root is not None:
                raise
            scope = decision.get('scope')
            if not (scope and scope['storage'] and scope['paths'] and not scope['outside']):
                raise
            print(error.line, flush=True)
            return remote_export_tests(tests, env, root, workers, admission_changed, tree)
        parent = Path(decision['root'])
    parent.mkdir(parents=True, exist_ok=True)
    return run_export_tests(tests, env, Path(_settle_owned(
        lambda: owned_tmp('commit-preflight-export', root=str(parent), owner_repo=str(export_source)))), root, workers, tree=tree)


def expand_tree_archive(archive: Path, git: list, env: dict, tree: str, head: str) -> None:
    """Apply the original commit's native pretty formatting to a judged tree archive."""
    # Git's boolean pathspec distinguishes export-subst from export-subst=set.
    # This bare archive store owns its index; the source index stays untouched.
    required([*git, 'read-tree', tree], env)
    paths = required([*git, 'ls-files', '--cached', '-z', '--', ':(attr:export-subst)'],
                     dict(env, GIT_ATTR_SOURCE=tree))
    marker = re.compile(rb'\$Format:([^$]*)\$')
    contextual = re.compile(rb'%%|%[ +\-]?\((describe|count(?=\))|total(?=\)))')
    describe_available = True
    formats: dict[bytes, bytes] = {}

    def context(match: re.Match) -> bytes:
        nonlocal describe_available
        kind = match[1]
        if kind in (b'count', b'total'):
            raise RuntimeError('revision walking is not supported in archive export-subst')
        if kind == b'describe':
            if not describe_available:
                return b'%' + match[0]
            # Native git archive allows one describe invocation across the archive.
            describe_available = False
        return match[0]

    def render(fmt: bytes) -> bytes:
        if fmt not in formats:
            formats[fmt] = required([*git, 'show', '-s', '--no-notes', '--no-decorate', '--no-color',
                                     '--format=format:' + os.fsdecode(fmt), head], env)
        return formats[fmt]

    for path in paths.split(b'\0'):
        if not path:
            break
        dest = archive / os.fsdecode(path)
        # Git has already applied export-ignore and never formats a symlink.
        try:
            info = dest.lstat()
        except FileNotFoundError:
            continue
        if not stat.S_ISREG(info.st_mode):
            continue
        original = dest.read_bytes()
        pos = 0
        expanded = bytearray()
        for match in marker.finditer(original):
            expanded.extend(original[pos:match.start()])
            fmt = contextual.sub(context, match[1].split(b'\0', 1)[0])
            if expanded.endswith(b'\n') and b'%-' in fmt:
                # Git's %- modifier can consume newlines from before the marker.
                # One vs. two seeded newlines identify a trim even when the
                # formatted output itself starts with a newline.
                one = render(b'%n' + fmt)
                two = render(b'%n%n' + fmt)
                if one == two:
                    while expanded.endswith(b'\n'):
                        expanded.pop()
                    expanded.extend(one)
                else:
                    expanded.extend(one[1:])
            else:
                expanded.extend(render(fmt))
            pos = match.end()
        if pos:
            expanded.extend(original[pos:])
            if expanded != original:
                dest.write_bytes(expanded)
                os.utime(dest, ns=(info.st_atime_ns, info.st_mtime_ns), follow_symlinks=False)


def run_export_tests(tests: list, env: dict, scratch: Path, root: Path, workers: int = 1, *, tree: str) -> int:
    head, head_tree, object_format = required(
        ['git', '--no-replace-objects', 'rev-parse', 'HEAD^{commit}', 'HEAD^{tree}', '--show-object-format=storage'],
        env).decode('ascii').splitlines()
    clean_env = {key: value for key, value in env.items() if not key.startswith('GIT_')}
    archive_git = ['git']
    archive_env = env
    archive_ref, archive_options = head, []
    if tree != head_tree:
        # Replace only the tree in an owned ref store. Git reads the judged
        # .gitattributes and bytes, but formats export-subst with the original
        # HEAD commit rather than a new synthetic commit or a raw tree name.
        store = scratch / 'archive.git'
        archive_git.append('--git-dir=' + str(store))
        archive_env = dict(clean_env, GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull)
        required([*archive_git, 'init', '--bare', '--quiet', '--template=',
                  '--object-format=' + object_format], archive_env)
        archive_env.update(GIT_OBJECT_DIRECTORY=env['GIT_OBJECT_DIRECTORY'],
                           GIT_ALTERNATE_OBJECT_DIRECTORIES=env['GIT_ALTERNATE_OBJECT_DIRECTORIES'])
        required([*archive_git, 'replace', head_tree, tree], archive_env)
        empty_tree = hashlib.new(object_format, b'tree 0\0').hexdigest()
        if head_tree == empty_tree and required([*archive_git, 'cat-file', '-s', head_tree],
                                                archive_env).strip() == b'0':
            # Git 2.56.1 probes the original oid in its in-memory ODB even
            # after resolving a replacement. Never replace the commit: native
            # formatting of %T would then prove the wrong tree.
            archive_ref = tree
            archive_git.append('--no-replace-objects')
            modified = required([*archive_git, 'show', '-s', '--format=format:%ct', head],
                                archive_env).decode('ascii')
            archive_options.append('--mtime=@' + modified)
    archive = scratch / EXPORT_DIR
    archive.mkdir(parents=True)
    required(['/bin/bash', '-o', 'pipefail', '-c', 'dest=$1; shift; "$@" | tar -xf - -C "$dest"',
              'commit-preflight export', str(archive), *archive_git, 'archive', '--format=tar',
              *archive_options, archive_ref], archive_env)
    if archive_ref != head:
        expand_tree_archive(archive, archive_git, archive_env, tree, head)
    changes = required(git_read_argv('diff', '--cached', '--name-status', '-z', '--no-renames', head), env).split(b'\0')
    overlay, deleted = [], []
    for status, raw in zip(changes[0::2], changes[1::2]):
        (deleted if status == b'D' else overlay).append(os.fsdecode(raw))
    clean_env['GIT_CEILING_DIRECTORIES'] = str(archive.parent)
    if command(['git', '-C', str(archive), 'init', '-q'], clean_env).rc:
        raise RuntimeError('export git init failed')
    stamp = {'source_revision': head, 'overlay': overlay, 'deleted': deleted}
    (archive / '.git' / 'omp-kit-export.json').write_text(json.dumps(stamp, indent=1) + '\n')
    print('export: HEAD ' + head + ' + ' + str(len(overlay)) + ' overlaid, ' + str(len(deleted)) + ' deleted (.git/omp-kit-export.json)', flush=True)
    # Match the full-suite export: derive the default pack from the judged bytes.
    manifest = archive / 'MANIFEST.tsv'
    generator = archive / 'scripts' / 'build-manifest.sh'
    if not manifest.is_file() and generator.is_file():
        # The runtime adapter needs an owned TMPDIR outside the source tree.
        result = command(['sh', str(generator), '--stdout'], {**clean_env, 'TMPDIR': str(scratch)}, cwd=str(archive))
        stderr = result.stderr.decode(errors='replace')
        if result.rc:
            raise RuntimeError('manifest generation failed (exit ' + str(result.rc) + '): ' + stderr.strip())
        sys.stderr.write(stderr)
        with manifest.open('xb') as output:
            output.write(result.stdout)
    if (root / 'node_modules').is_dir() and not (archive / 'node_modules').exists():
        (archive / 'node_modules').symlink_to(root / 'node_modules')
    # PREFLIGHTWS1 (ompkit-1ra0d.54): a workspace package's test resolves its own dependencies from the
    # node_modules beside it first, as in the checkout; link every such ancestor the checkout has.
    for path in tests:
        parent = Path(path).parent
        while parent != Path('.') and parent != Path(parent.anchor):
            source_modules = root / parent / 'node_modules'
            linked = archive / parent / 'node_modules'
            if ('node_modules' not in parent.parts and source_modules.is_dir()
                    and not linked.exists() and not linked.is_symlink()):
                linked.parent.mkdir(parents=True, exist_ok=True)
                linked.symlink_to(source_modules)
            parent = parent.parent
    tmp = archive / 'var' / 'agent-tmp'
    tmp.mkdir(parents=True, exist_ok=True)
    test_env = {key: value for key, value in env.items() if not key.startswith('GIT_')}
    test_env.update(TMPDIR=str(tmp), BUN_CONFIG_FILE=str(archive / 'bunfig.toml'))
    cli = HERE.parent / 'src' / 'cli.ts'
    bun_config = archive / 'bunfig.toml'
    failures = 0
    present = []
    for path in tests:
        if (archive / path).is_file():
            present.append(path)
        else:
            failures += 1
            print('REFUSED EXPORT_TEST_FAILED ' + path + ': not in the exported tree (add it to --files)')
    if workers > 1:
        groups = [[path for path in present if path.endswith(('.test.sh', '.py'))],
                  [path for path in present if not path.endswith(('.test.sh', '.py'))]]
    else:
        groups = [[path] for path in present]
    for index, group in enumerate(groups):
        if not group:
            continue
        runner = 'scripts' if group[0].endswith(('.test.sh', '.py')) else 'bun'
        print('== export-test:' + ' '.join(group) + ' (export ' + str(archive) + ')', flush=True)
        # The gate's own runner: fresh-gate's run_affected_tests stage, so bun gets
        # suite-metrics.py's flags (--timeout=120000, --config) and scripts its sh/python3 split.
        records = scratch / ('records-' + str(index))
        summary = Path(str(records) + '.summary.json')
        stage = ['python3', str(HERE / 'suite-metrics.py'), 'stage',
                 '--runner', runner,
                 '--records', str(records), '--cwd', str(archive), '--tree', tree,
                 '--summary', str(summary), '--workers', str(min(workers, len(group))), '--deadline', '3600']
        if bun_config.is_file():
            stage += ['--bun-config', str(bun_config)]
        # Heavy lane exactly as fresh-gate's heavy_step: the gate's own cli.
        argv = ['bun', 'run', '--no-env-file', '--config=/dev/null', str(cli), 'heavy',
                '--label', 'commit-preflight-export-test', '--disk-observer', 'statfs', '--',
                'env', 'PATH=' + test_env.get('PATH', ''), *stage, *group]
        result = run(argv, deadline_s=3700, grace_s=5, max_output_bytes=8 * 1024 * 1024,
                     env=test_env, cwd=str(archive))
        sys.stdout.write(result.stdout.decode(errors='replace'))
        sys.stdout.write(result.stderr.decode(errors='replace'))
        rows = []
        if len(group) > 1 and summary.is_file():
            try:
                rows = json.loads(summary.read_text()).get('files') or []
            except (OSError, ValueError):
                rows = []
        for position, path in enumerate(group):
            row = rows[position] if len(group) > 1 and len(rows) == len(group) else None
            if row is not None and row.get('path') == path and not result.timed_out and not result.truncated:
                # A row whose output never proved a run is not a pass even with rc 0; a row with no
                # completeness fact passes only when the whole stage did.
                ok = row.get('rc') == 0 and (row.get('complete') is True or (row.get('complete') is None and result.rc == 0))
                why = 'incomplete run' if row.get('complete') is False else 'exit ' + str(row.get('rc'))
            else:
                ok = not (result.rc or result.timed_out or result.truncated)
                why = 'timed out' if result.timed_out else 'output truncated' if result.truncated else 'exit ' + str(result.rc)
            if ok:
                print('PASS export-test:' + path)
            else:
                failures += 1
                print('REFUSED EXPORT_TEST_FAILED ' + path + ' (' + why + ')')
    return failures


def fresh_gate_arguments(argv: list[str]) -> list[str]:
    """Retain the wrapper's literal prepare grammar, independent of argparse abbreviations."""
    message, mode, files = None, None, []
    for arg in argv:
        if arg in ('--message', '--files', '--tests'):
            mode = arg
        elif mode == '--message':
            message, mode = arg, None
        elif mode == '--files':
            files.append(arg)
    if not message:
        return []
    if files:
        files.insert(0, '--files')
    return ['--prepare', message, *files]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--message', type=Path)
    parser.add_argument('--prepare-fresh-gate', type=Path, help=argparse.SUPPRESS)
    parser.add_argument('--files', nargs='+')
    parser.add_argument('--tests', nargs='+')
    args = parser.parse_args()
    if args.prepare_fresh_gate is not None:
        os.chdir(args.prepare_fresh_gate)
    prepare = fresh_gate_arguments(sys.argv[1:]) if args.prepare_fresh_gate and args.message else []
    caller_cwd = os.getcwd() if prepare else None
    started = time.monotonic()
    root = Path(required(['git', 'rev-parse', '--show-toplevel']).decode().strip())
    os.chdir(root)
    message = args.message.resolve() if args.message else None
    scratch_root = Path(os.environ.get('TMPDIR') or root / 'var' / 'agent-tmp')
    scratch_root.mkdir(parents=True, exist_ok=True)
    install_termination_hooks()
    scratch = Path(_settle_owned(lambda: owned_tmp('commit-preflight', root=str(scratch_root))))
    env = dict(os.environ, TMPDIR=str(scratch))
    if args.prepare_fresh_gate:
        env['PYTHONDONTWRITEBYTECODE'] = '1'
    try:
        # Even git write-tree (used by the installed wallclock member) updates
        # index cache entries. Copy default/explicit staged indexes before any
        # check; keep all new blobs, trees and probe commits in owned scratch.
        caller_index = Path(os.fsdecode(required(
            ['git', 'rev-parse', '--path-format=absolute', '--git-path', 'index'], env)).strip())
        objects = os.fsdecode(required(
            ['git', 'rev-parse', '--path-format=absolute', '--git-path', 'objects'], env)).strip()
        env['GIT_INDEX_FILE'] = str(scratch / 'index')
        private_objects = scratch / 'objects'
        private_objects.mkdir()
        env['GIT_OBJECT_DIRECTORY'] = str(private_objects)
        alternates = env.get('GIT_ALTERNATE_OBJECT_DIRECTORIES')
        env['GIT_ALTERNATE_OBJECT_DIRECTORIES'] = json.dumps(objects, ensure_ascii=False) + (os.pathsep + alternates if alternates else '')
        if args.files:
            # Literal pathspecs prevent wildcard expansion and option injection.
            required(['git', 'read-tree', 'HEAD'], env)
            required(['git', '--literal-pathspecs', 'add', '-A', '--', *args.files], env)
        elif caller_index.is_file():
            shutil.copyfile(caller_index, env['GIT_INDEX_FILE'])
            required(['git', 'update-index', '--no-split-index'], env)
        else:
            required(['git', 'read-tree', '--empty'], env)
        if message is None:
            message = scratch / 'message'
            message.write_text('preflight\n')
        elif not message.is_file():
            raise RuntimeError('unreadable --message file')
        checkout_name = None
        checkout_source = None
        if args.tests:
            hint = command(git_read_argv('config', '--local', '--null', '--get-all', 'ovnfs.checkout'), env)
            if hint.timed_out or hint.truncated or hint.rc not in (0, 1):
                raise RuntimeError('cannot read checkout identity for export tests')
            if hint.rc == 0:
                name, delimiter, rest = hint.stdout.partition(b'\0')
                checkout_name = os.fsdecode(name) if delimiter and not rest else ''
                if OVNFS_CHECKOUT_NAME.fullmatch(checkout_name):
                    found = _ovnfs_source(root, env, checkout_name)
                    if found is not None and found[1] == checkout_name:
                        checkout_source = found
        checks, failures = installed_checks(root, env, checkout_source, checkout_known=checkout_name is not None)
        checks.extend((name, ['sh', str(HERE / ('check-staged-' + name + '.sh'))]) for name in
                      ('imports', 'readme', 'fragments', 'regexploit', 'pysafe', 'tempsafe', 'kitlib', 'br-init', 'wallclock', 'embed'))
        checks.append(('portable-paths', ['python3', '-B', str(HERE / 'portable_paths_check.py'), '--staged', '--repo', str(root)]))
        checks.append(('deploy-step', ['bash', str(HERE / 'check-deploy-step.sh'), str(message)]))
        message_checks = [
            ('stale-worktree', ['sh', str(HERE / 'check-stale-worktree.sh'), str(message)]),
            ('kitlib-reversal', ['python3', '-B', str(HERE / 'kitlib_ratchet.py'), '--verify-reversal-message', str(message), '--repo', str(root)]),
            ('commit-notes', ['sh', str(HERE / 'check-commit-notes.sh'), str(message)]),
        ]
        if args.message:
            checks.extend(message_checks)
            if command(['git', 'cat-file', '-e', 'HEAD:changelog.d'], env).rc == 0:
                # The commit member judges since the release floor. A fragment
                # already published after that floor cannot cover this new
                # direct commit in the push delta. Reuse the SAME native judge
                # with HEAD as its floor; an untouched fragment earns no credit.
                checks.append(('commit-notes-delta', ['sh', str(HERE / 'release-notes.sh'),
                               'fragment-for', '--message', str(message), '--base', 'HEAD']))
        else:
            for name, _argv in message_checks:
                print('NOT_JUDGED ' + name + ': supply --message FILE with the planned Bead/Revert/Supersedes trailers', flush=True)
        # Resolve sourced helpers from the effective INDEX, including unchanged
        # and non-.sh helpers. Cwd/source paths must never fall back to worktree.
        paths = required(git_read_argv('diff', '--cached', '--name-only', '-z', '--diff-filter=ACMRT'), env).split(b'\0')
        # ADMITDEADLOCK1: the reclaim route judges the effective staged diff, never the caller's `--files`
        # subset: without --files the index is the judge, and a deletion or rename must still count.
        admission_changed = [os.fsdecode(raw) for raw in required(
            git_read_argv('diff', '--cached', '--name-only', '-z', '--no-renames'), env).split(b'\0') if raw]
        admission_labels = bead_labels(message, env, root) if message is not None else []
        alternate_root = Path(os.environ['OMP_KIT_EXPORT_ROOT']) if os.environ.get('OMP_KIT_EXPORT_ROOT') else None
        if b'policy/rules.jsonl' in paths:
            rule_schema_advisory(scratch, env)
        # LEGACYFIXTURE1 (ompkit-774u.9.8): the reverse-patch fixture is a diff against suite-metrics.py,
        # so a judging-list or tooling edit without a regenerated patch ships a stale legacy judge. Judge
        # it only when that file is staged, and judge the STAGED bytes (this private index), never the
        # dirty worktree; routine lands without the path pay nothing.
        if b'scripts/suite-metrics.py' in paths:
            checks.append(('legacy-fixture', ['sh', str(HERE / 'check-legacy-fixture.sh')]))
        shell_paths = [os.fsdecode(raw) for raw in paths if raw.endswith((b'.sh', b'.bash'))]
        shell_root = scratch / 'shell'
        if shell_paths:
            shell_root.mkdir()
            required(['git', 'checkout-index', '--all', '--prefix=' + str(shell_root) + os.sep], env)
            # A staged link must not send source resolution back to the host
            # worktree. Missing external helpers remain genuine SC1091 errors.
            for member in shell_root.rglob('*'):
                if member.is_symlink() and not member.resolve().is_relative_to(shell_root):
                    member.unlink()
        for path in shell_paths:
            dest = shell_root / path
            # Keep the changed script byte-exact even if checkout filters exist.
            if dest.is_file() and not dest.is_symlink():
                dest.write_bytes(required(['git', 'show', ':' + path], env))
            # Same engine, default severity and checker options as fresh-gate's
            # focused stage (see shellcheck_judge for the no-bind-mount runner).
            # Local 0.11 misses SC2015 that pinned CI 0.9 reports.
            # Never download during cheap feedback or silently substitute local.
            checks.append(('shellcheck:' + path, None))
        # PREFLIGHTPAR1: the checks are independent judges of one staged tree, and the staged members alone
        # measured ~5 s serially with six of them near a second each. They run concurrently up to a fixed cap;
        # output and the failure list are replayed in check order, so the verdict (any refusal refuses) and the
        # first refusal named stay deterministic by check order. The pinned-engine probe is shared and locked so
        # concurrent ShellCheck checks inspect the image once. Caller index bytes are copied before any check
        # (see the private index and object directory above), so no two checks write one index.
        check_probe = {'result': None}
        probe_lock = threading.Lock()

        def judge_check(item):
            slot, name, argv = item
            chunks = []
            refused = 0
            # PREFLIGHTPAR1-FIX: the private index is one file, and more than one member writes it
            # (`git write-tree`/`read-tree` create index.lock). Each check judges a private copy named by its
            # slot - collision-free by construction - and the objects directory stays shared and append-only.
            # A copy that cannot be made is UNJUDGED, never a silent fall back to the shared index: an absent
            # index would make `git write-tree` succeed with the empty tree and report a false PASS.
            check_env = dict(env)
            index_copy = scratch / ('index.' + str(slot))
            try:
                shutil.copyfile(env['GIT_INDEX_FILE'], index_copy)
                check_env['GIT_INDEX_FILE'] = str(index_copy)
            except OSError as error:
                raise RuntimeError('cannot isolate the private index: ' + str(error))
            try:
                if name.startswith('shellcheck:'):
                    with probe_lock:
                        if check_probe['result'] is None:
                            check_probe['result'] = command(['docker', 'image', 'inspect',
                                                             SHELLCHECK_IMAGE, '--format', '{{.Id}}'], env)
                        probe = check_probe['result']
                    if probe.rc:
                        raise RuntimeError('pinned ShellCheck unavailable: ' + probe.stderr.decode(errors='replace').strip())
                    result = shellcheck_judge(name[len('shellcheck:'):], shell_root, check_env)
                else:
                    result = command(argv, check_env)
                chunks.append(result.stdout.decode(errors='replace'))
                chunks.append(result.stderr.decode(errors='replace'))
                if name.startswith('shellcheck:') and result.rc not in (0, 1):
                    raise RuntimeError('pinned ShellCheck did not judge the file (exit ' + str(result.rc) + ')')
                if result.rc:
                    refused = 1
                    chunks.append('REFUSED ' + name + ' (exit ' + str(result.rc) + ')\n')
                elif name.startswith('installed-gate:'):
                    chunks.append('PASS ' + name + '\n')
                elif name == 'commit-notes-delta' and not note_has_added_line(result.stdout, env):
                    refused = 1
                    chunks.append('REFUSED commit-notes-delta (no added note line)\n')
            except (OSError, RuntimeError) as error:
                refused = 1
                remedy = '; require Docker and cached engine: docker pull koalaman/shellcheck:v0.9.0' if name.startswith('shellcheck:') else ''
                chunks.append('UNJUDGED ' + name + ': ' + str(error) + remedy + '\n')
            return name, chunks, refused

        if len(checks) > 1:
            with ThreadPoolExecutor(max_workers=STAGED_CHECK_WORKERS + 1) as pool:
                typecheck = pool.submit(typecheck_report, root, env)
                outcomes = list(pool.map(judge_check, ((slot, name, argv) for slot, (name, argv) in enumerate(checks))))
        else:
            typecheck = None
            outcomes = [judge_check((slot, name, argv)) for slot, (name, argv) in enumerate(checks)]
        for name, chunks, refused in outcomes:
            print('== ' + name, flush=True)
            for chunk in chunks:
                sys.stdout.write(chunk)
            sys.stdout.flush()
            failures += refused
        if typecheck is not None:
            try:
                text = typecheck.result(timeout=120)
            except Exception as error:  # advisory: never a verdict
                text = 'typecheck: unavailable: ' + str(error) + chr(10)
            if text:
                sys.stdout.write(text)
                sys.stdout.flush()
        else:
            advisory_typecheck(root, env)
        workers = 1
        if args.tests == ['affected']:
            # fresh-gate's test_workers: a quarter of the online cores, 2..4.
            workers = min(4, max(2, (os.cpu_count() or 4) // 4))
            try:
                args.tests = affected_tests(root, env)
                print('affected tests selected: ' + (' '.join(args.tests) or 'none'), flush=True)
            except (OSError, RuntimeError) as error:
                failures += 1
                args.tests = []
                print('UNJUDGED affected-tests: ' + str(error))
        if args.tests:
            run_count = 0
            try:
                if checkout_name is not None and checkout_source is None:
                    raise RuntimeError('cannot prove the registered ovnfs source for export test scratch')
                export_source = checkout_source[0] if checkout_source is not None else root
                failures += export_tests(args.tests, env, root, export_source, workers,
                                         admission_labels=admission_labels, admission_changed=admission_changed,
                                         alternate_root=alternate_root)
                run_count = len(args.tests)
            except DiskAdmissionRefused as error:
                failures += 1
                print(error.line)
                print('REFUSED export-tests: ' + error.code + '; no export was created')
            except (OSError, RuntimeError) as error:
                failures += 1
                print('UNJUDGED export-tests: ' + str(error))
            print(f'commit-preflight: {len(checks)} checks, {failures} refused/unjudged, {time.monotonic() - started:.2f}s; {run_count} export test file(s) run; no fresh gate run')
        elif workers > 1:
            # PREFLIGHTAFFECTED1: the gate selects nothing for these paths, so there is nothing to run.
            print(f'commit-preflight: {len(checks)} checks, {failures} refused/unjudged, {time.monotonic() - started:.2f}s; 0 export test file(s) run; affected selection empty')
        else:
            print(f'commit-preflight: {len(checks)} checks, {failures} refused/unjudged, {time.monotonic() - started:.2f}s; no fresh gate or tests run')
        if not args.message:
            print('commit-preflight: message-dependent checks NOT_JUDGED; this is staged-file feedback, not commit admission')
        status = int(failures != 0)
    finally:
        _retire_owned()
    if status == 0 and caller_cwd is not None:
        # Prepare only after producer cleanup, with the same cwd and standard streams as the caller.
        os.chdir(caller_cwd)
        exec_current(['sh', str(HERE / 'check-commit-gate.sh'), *prepare])
    return status


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, RuntimeError, KeyError, ValueError) as error:
        print('commit-preflight: UNJUDGED: ' + str(error), file=sys.stderr)
        sys.exit(2)

#!/usr/bin/env python3
"""Aggregate source staged checks and installed pre-commit members.

--files PATH... overlays working bytes onto HEAD; no option judges the caller's effective staged
index (GIT_INDEX_FILE respected). Both use a private index and object directory, never writing the
caller's index or object store. --message FILE supplies planned trailers; absent it Deploy-Step
uses an empty message. Without --tests, affected AFFECTED-SCAN suites run locally under
SOURCE_SCAN_TEST_BUDGET_S (60 s) and the run prints which files it ran; --tests none disables that
run. Explicit --tests FILE... (EXPORTTEST1, EXPORTPARITY1) is voluntary and remote-only: those
files run on a Contabo worker via `rch exec --job --require-remote` against the exact judged-tree
export archive (native `git archive` stamped with HEAD, fresh `git init -q`, MANIFEST.tsv, long
TMPDIR under the export's var/agent-tmp); a failure is REFUSED EXPORT_TEST_FAILED naming it.
Absent a remote worker the run refuses REFUSED EXPORT_REMOTE_UNAVAILABLE and never falls back to
the Studio; Mac-only tests refuse REFUSED EXPORT_MAC_ONLY_REMOTE (GitHub long-mac-service).
--tests affected (PREFLIGHTAFFECTED1) selects the push gate's affected-test files for the staged
paths and runs those the same remote way (80-file author threshold; above it use "GitHub on a
throwaway branch"); a missing worker is reported openly as "not run".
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
from preflight_remote import (PREFLIGHT_WALL_BUDGET_S, admit_rch_capacity, build_export_archive,
                              enforce_preflight_route, export_content_digest, judged_tree_digest,
                              local_required_files, preflight_selection_route,
                              remote_export_tests as _remote_export_tests, working_tree_matches_judged)
from kitlib_run import exec_current, run
import kitlib_tmp
from kitlib_tmp import owned_tmp
def remote_export_tests(tests, env, root, workers=1, changed=None, tree=None, qualify=False, deadline_s=3700):
    return _remote_export_tests(tests, env, root, workers, changed, tree, qualify, deadline_s,
                                lambda info: admit_rch_capacity(env, info))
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
# PREFLIGHTLOAD1: load-scaled command deadline reads OMP_KIT_LOAD_OVERRIDE like src/kitlib/load.ts.
def _num(text) -> float:
    text = str(text).strip()
    try: return 0.0 if not text else (float(int(text, 16)) if text[:2].lower() == '0x' else float(text))
    except (TypeError, ValueError, OverflowError): return math.nan
def host_load_reading():
    override = os.environ.get('OMP_KIT_LOAD_OVERRIDE')
    if override is not None:
        parts = override.split('/')
        return _num(parts[0] if parts else ''), _num(parts[1] if len(parts) > 1 else '')
    try: return os.getloadavg()[0], os.cpu_count()
    except (OSError, AttributeError): return math.nan, os.cpu_count()
def _host_load_factor(load1, ncpu) -> float:
    try: return 4.0 if not (load1 >= 0) or not (ncpu > 0) else max(1.0, min(4.0, (load1 / ncpu) * 4.0))
    except (TypeError, ValueError, OverflowError): return 4.0
def _fmt(value) -> str: return str(int(value)) if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value == int(value) else str(value)
def load_factor(load1=None, ncpu=None) -> float:
    if load1 is None and ncpu is None: return _host_load_factor(*host_load_reading())
    try:
        current = os.getloadavg()[0] if load1 is None else load1
        cores = (os.cpu_count() or 4) if ncpu is None else ncpu
        factor = (float(current) / float(cores)) * 4.0
        return max(1.0, min(4.0, factor)) if cores > 0 and math.isfinite(factor) else 1.0
    except (OSError, TypeError, ValueError, OverflowError, ZeroDivisionError): return 1.0
def scaled_deadline(base_s: float, load1=None, ncpu=None) -> float:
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

def command(argv, env=None, cwd=None, *, deadline_s: Optional[float] = None):
    load1, ncpu = host_load_reading(); deadline = scaled_deadline(15) if deadline_s is None else deadline_s
    factor = deadline / 15.0 if deadline_s is None else _host_load_factor(load1, ncpu)
    result = run(argv, deadline_s=deadline, grace_s=0.2, max_output_bytes=8 * 1024 * 1024, env=env, cwd=cwd)
    if result.timed_out or result.truncated: raise RuntimeError("command was not completely judged: " + str(argv) + " (deadline " + _fmt(deadline) + "s, load1 " + _fmt(load1) + ", ncpu " + _fmt(ncpu) + ", factor " + _fmt(factor) + ")")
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

# Without --tests, affected AFFECTED-SCAN suites run locally under this total wall budget;
# --tests none disables the default run, while explicit FILE|affected stays remote-only.
SOURCE_SCAN_TEST_BUDGET_S = 60.0

def affected_tests(root: Path, env: dict, scan_only: bool = False) -> list:
    """PREFLIGHTAFFECTED1: `--tests affected` (or the default AFFECTED-SCAN pin set when scan_only)
    selects what the push gate will run, with the gate's own selector (scripts/affected-tests.ts)
    over every staged path, so a builder sees the gate's failures before the land does."""
    changed = [os.fsdecode(raw) for raw in
               required(git_read_argv('diff', '--cached', '--name-only', '-z'), env).split(b'\0') if raw]
    if not changed:
        return []
    argv = ['bun', 'run', '--no-env-file', '--config=/dev/null', str(HERE / 'affected-tests.ts'), '--root', str(root)]
    if scan_only:
        argv.append('--scan-only')
    for path in changed:
        argv += ['--changed-file', path]
    result = run(argv, deadline_s=120, grace_s=0.2, max_output_bytes=8 * 1024 * 1024, env=env, cwd=str(root))
    if result.timed_out or result.truncated or result.rc:
        raise RuntimeError('affected-test selection failed: ' + result.stderr.decode(errors='replace').strip())
    sys.stderr.write(result.stderr.decode(errors='replace'))
    return [line for line in result.stdout.decode().splitlines() if line.strip()]

def run_source_scan_tests(root: Path, env: dict) -> int:
    """Run pinned AFFECTED-SCAN suites locally under SOURCE_SCAN_TEST_BUDGET_S; 0 pass, 1 refused, 2 none."""
    try:
        tests = affected_tests(root, env, scan_only=True)
    except (OSError, RuntimeError) as error:
        print('== source-scan-tests\nUNJUDGED source-scan-tests: ' + str(error), flush=True)
        return 1
    if not tests:
        return 2
    print('== source-scan-tests', flush=True)
    print('source-scan tests run: ' + ' '.join(tests) + ' (budget ' + str(int(SOURCE_SCAN_TEST_BUDGET_S)) + 's)', flush=True)
    started = time.monotonic()
    scan_env = {key: value for key, value in env.items() if not key.startswith('GIT_')}
    result = run(['bun', 'test', *tests], cwd=str(root), env=scan_env, deadline_s=SOURCE_SCAN_TEST_BUDGET_S, grace_s=0.2, max_output_bytes=8 << 20)
    print((result.stdout + result.stderr).decode(errors='replace'), end='', flush=True)
    elapsed = time.monotonic() - started
    if result.timed_out:
        print('REFUSED source-scan-tests: exceeded SOURCE_SCAN_TEST_BUDGET_S=' + str(int(SOURCE_SCAN_TEST_BUDGET_S)) + 's after ' + f'{elapsed:.2f}s', flush=True)
        return 1
    if result.rc:
        print('REFUSED source-scan-tests (exit ' + str(result.rc) + ')', flush=True)
        return 1
    print(f'PASS source-scan-tests: {len(tests)} file(s) in {elapsed:.2f}s', flush=True)
    return 0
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
def export_tests(tests: list, env: dict, root: Path, export_source: Path, workers: int = 1,
                 admission_labels: Optional[list] = None, admission_changed: Optional[list] = None,
                 alternate_root: Optional[Path] = None, author_selection: bool = False) -> int:
    """Run each test file remotely in an exact export of the judged index; return failures.
    --tests is voluntary and remote-only: every requested file runs on a Contabo worker via
    `rch exec --job --require-remote`, never on the Studio. workers > 1 (the `--tests affected`
    selection) runs each runner's files as one stage with that many workers, as fresh-gate's
    run_affected_tests does; workers == 1 keeps one stage per file.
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
            if not working_tree_matches_judged(root, env, tree):
                print('REFUSED EXPORT_REMOTE_UNAVAILABLE: the working tree differs from the judged index; '
                      'rch --job syncs the working tree', flush=True)
                return 1
            return remote_export_tests(tests, env, root, workers, admission_changed, tree)
        parent = Path(decision['root'])
    parent.mkdir(parents=True, exist_ok=True)
    # Decision 45484 (J-2026-12-21-27): Mac-only tests never run on the Studio. Refuse by name
    # and point at GitHub long-mac-service; never route them to any local runner.
    mac_only = [path for path in tests if path in local_required_files()]
    if mac_only:
        print('REFUSED EXPORT_MAC_ONLY_REMOTE: Mac-only tests run in GitHub long-mac-service '
              '(Decision 45484 / J-2026-12-21-27), never on the Studio: '
              + ' '.join(mac_only), flush=True)
        return 1
    if author_selection and len(tests) > 80:
        print(f'REFUSED EXPORT_AFFECTED_TOO_WIDE: affected selection {len(tests)} files > 80; use GitHub on a throwaway branch instead', flush=True)
        return 20
    if author_selection and enforce_preflight_route(tests, env, root, workers):
        return 1
    if shutil.which('rch', path=env.get('PATH')) is None:
        print('REFUSED EXPORT_REMOTE_UNAVAILABLE: rch is not on PATH; '
              'no remote worker is free/available, and the Studio never runs --tests', flush=True)
        return (21 if author_selection else 1)
    remote_scratch = Path(_settle_owned(lambda: owned_tmp(
        'commit-preflight-export', root=str(parent), owner_repo=str(export_source))))
    archive, _test_env = build_export_archive(remote_scratch, root, env, tree, tests)
    return remote_export_tests(tests, env, archive, workers, None, tree, author_selection,
                               PREFLIGHT_WALL_BUDGET_S if author_selection else 3700)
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
                      ('imports', 'readme', 'fragments', 'regexploit', 'pysafe', 'tempsafe', 'kitlib', 'br-init', 'wallclock', 'embed', 'acceptance'))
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
                # Also judge the HEAD delta: a previously added fragment cannot cover this commit.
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
        # PREFLIGHTPAR1: parallel judges report in check order and share one locked
        # ShellCheck image probe. Each gets a private index with shared append-only objects.
        check_probe = {'result': None}
        probe_lock = threading.Lock()
        def judge_check(item):
            slot, name, argv = item
            chunks = []
            refused = 0
            try:
                # Several members create index.lock; use slot-local copies. A failed
                # copy cannot fall back: write-tree on a missing index can falsely pass.
                check_env = dict(env)
                index_copy = scratch / ('index.' + str(slot))
                try:
                    shutil.copyfile(env['GIT_INDEX_FILE'], index_copy)
                    check_env['GIT_INDEX_FILE'] = str(index_copy)
                except OSError as error:
                    raise RuntimeError('cannot isolate the private index: ' + str(error))
                if name.startswith('shellcheck:'):
                    with probe_lock:
                        if check_probe['result'] is None:
                            check_probe['result'] = command(['docker', 'image', 'inspect',
                                                             SHELLCHECK_IMAGE, '--format', '{{.Id}}'], env)
                        probe = check_probe['result']
                    if probe.rc:
                        raise RuntimeError('pinned ShellCheck unavailable: ' + probe.stderr.decode(errors='replace').strip())
                    result = shellcheck_judge(name[len('shellcheck:'):], shell_root, check_env)
                elif name == 'stale-worktree':
                    from gate_event_replay import preflight_stale_worktree_deadline
                    # The shared classifier inherits Git context; isolate it with the member's own index.
                    probe = command([sys.executable, '-I', '-B', '-c',
                                     'import sys; sys.path.insert(0, sys.argv[1]); '
                                     'from gate_event_replay import large_staged_removal; sys.exit(not large_staged_removal())',
                                     str(HERE)], check_env, cwd=root)
                    if probe.rc not in (0, 1):
                        raise RuntimeError('stale-worktree deadline classifier failed (exit ' + str(probe.rc) + ')')
                    deadline = preflight_stale_worktree_deadline(probe.rc == 0)  # OMP_KIT_GATE_MEMBER_DEADLINE_S
                    result = command(argv, check_env, cwd=root, deadline_s=deadline)
                else:
                    result = command(argv, check_env)
                chunks.extend((result.stdout.decode(errors='replace'), result.stderr.decode(errors='replace')))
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
        default_scan = args.tests is None
        if args.tests == ['none']:
            args.tests = []
        scan_status = run_source_scan_tests(root, env) if default_scan else 2
        failures += int(scan_status == 1)
        author_selection = args.tests == ['affected']
        if author_selection:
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
            affected_not_run = False
            try:
                if checkout_name is not None and checkout_source is None:
                    raise RuntimeError('cannot prove the registered ovnfs source for export test scratch')
                export_source = checkout_source[0] if checkout_source is not None else root
                export_rc = export_tests(args.tests, env, root, export_source, workers,
                                         admission_labels=admission_labels, admission_changed=admission_changed,
                                         alternate_root=alternate_root, author_selection=author_selection)
                if author_selection and export_rc == 20:
                    print(f'commit-preflight: affected selection {len(args.tests)} files > 80; use GitHub on a throwaway branch; not run')
                    affected_not_run = True
                elif author_selection and export_rc == 21:
                    print(f'commit-preflight: affected selection {len(args.tests)} files; remote not run (no worker)')
                    affected_not_run = True
                else:
                    failures += export_rc
                    if export_rc == 0:
                        run_count = len(args.tests)
            except DiskAdmissionRefused as error:
                failures += 1
                print(error.line)
                print('REFUSED export-tests: ' + error.code + '; no export was created')
            except (OSError, RuntimeError) as error:
                failures += 1
                print('UNJUDGED export-tests: ' + str(error))
            if author_selection and affected_not_run:
                pass
            elif author_selection and failures:
                print(f'commit-preflight: {len(checks)} checks, {failures} refused/unjudged, {time.monotonic() - started:.2f}s; affected test file(s) run; red; no fresh gate run')
            elif author_selection and run_count:
                print(f'commit-preflight: {len(checks)} checks, {failures} refused/unjudged, {time.monotonic() - started:.2f}s; {run_count} affected test file(s) run; green; no fresh gate run')
            else:
                print(f'commit-preflight: {len(checks)} checks, {failures} refused/unjudged, {time.monotonic() - started:.2f}s; {run_count} export test file(s) run; no fresh gate run')
        elif default_scan and scan_status in (0, 1):
            verdict = 'green' if scan_status == 0 else 'red'
            print(f'commit-preflight: {len(checks)} checks, {failures} refused/unjudged, {time.monotonic() - started:.2f}s; source-scan test file(s) run; {verdict}; no fresh gate run')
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

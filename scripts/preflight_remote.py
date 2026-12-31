"""Remote export-tree binding and rch dispatch for commit-preflight.

The accepted rch 2.1.36 remote argv is `rch exec --job --require-remote -- <cmd>`:
`--job` conflicts with the overlay/base flags, and an `env PATH=...` prefix trips
E330 when PATH contains spaces. `--job` syncs the working tree, so the local
export archive is bound to the judged tree by a canonical content digest and
re-hashed on the worker before the suite-metrics stage runs.
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import time
from typing import Optional

from kitlib_run import run

EXCLUDED = ('.git', 'var', 'node_modules')
# The archive builder generates this ignored default-pack manifest from the judged rules;
# it is not part of the judged git tree, so the digest skips it at the archive root.
GENERATED_MANIFEST = 'MANIFEST.tsv'
EXPORT_DIR = 'fresh-gate.export-test.' + '0' * 24 + '/archive'


def _command(argv, env=None, cwd=None, *, deadline_s=600, stdin=None):
    result = run(argv, deadline_s=deadline_s, grace_s=0.2, max_output_bytes=8 * 1024 * 1024,
                 env=env, cwd=cwd, stdin=stdin)
    if result.timed_out or result.truncated:
        raise RuntimeError("command was not completely judged: " + str(argv))
    if result.rc:
        raise RuntimeError(result.stderr.decode(errors='replace') or str(argv))
    return result.stdout


def _digest_entries(entries) -> str:
    digest = hashlib.sha256()
    for path, mode, oid in sorted(entries, key=lambda item: item[0]):
        digest.update(mode.encode() + b' ' + oid.encode() + b'\t' + path + b'\0')
    return digest.hexdigest()


def _object_format(env):
    try:
        value = _command(['git', 'rev-parse', '--show-object-format=storage'], env).decode('ascii').strip()
    except RuntimeError:
        value = ''
    return 'sha256' if value == 'sha256' else 'sha1'


_SUBST_MARKER = re.compile(rb'\$Format:([^$]*)\$')
_SUBST_CONTEXTUAL = re.compile(rb'%%|%[ +\-]?\((describe|count(?=\))|total(?=\)))')


def _expand_subst_bytes(original: bytes, git: list, env: dict, head: str) -> bytes:
    """Apply Git's export-subst formatting to blob bytes using the HEAD commit."""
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
            describe_available = False
        return match[0]

    def render(fmt: bytes) -> bytes:
        if fmt not in formats:
            formats[fmt] = _command([*git, 'show', '-s', '--no-notes', '--no-decorate', '--no-color',
                                     '--format=format:' + os.fsdecode(fmt), head], env)
        return formats[fmt]

    pos = 0
    expanded = bytearray()
    for match in _SUBST_MARKER.finditer(original):
        expanded.extend(original[pos:match.start()])
        fmt = _SUBST_CONTEXTUAL.sub(context, match[1].split(b'\0', 1)[0])
        if expanded.endswith(b'\n') and b'%-' in fmt:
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
    expanded.extend(original[pos:])
    return bytes(expanded)


def _judged_tree_digest(tree, env):
    raw = _command(['git', '--no-replace-objects', 'ls-tree', '-r', '-z', tree], env)
    entries = []
    algorithm = None
    for record in raw.split(b'\0'):
        if not record:
            continue
        meta, separator, path = record.partition(b'\t')
        if not separator:
            raise RuntimeError('unreadable git ls-tree record for judged tree ' + str(tree))
        fields = meta.split()
        if len(fields) != 3 or fields[1] != b'blob':
            raise RuntimeError('REFUSED EXPORT_REMOTE_UNSYNCABLE: non-blob judged tree entry in ' + str(tree))
        mode, _kind, oid = fields
        parts = path.split(b'/')
        if any(part.decode('utf-8', 'surrogateescape') in EXCLUDED for part in parts):
            raise RuntimeError('REFUSED EXPORT_REMOTE_UNSYNCABLE: judged tree path is excluded by rch: '
                               + os.fsdecode(path))
        algorithm = 'sha256' if len(oid) == 64 else 'sha1'
        entries.append((path, mode.decode('ascii'), oid.decode('ascii')))
    substituted = set()
    try:
        attrs = _command(['git', 'check-attr', '--source=' + tree, '-z', '--stdin', 'export-subst'],
                         env, stdin=b'\0'.join(path for path, _mode, _oid in entries))
        fields = attrs.split(b'\0')
        for index in range(0, len(fields) - 2, 3):
            if fields[index + 2] == b'set':
                substituted.add(fields[index])
    except RuntimeError:
        substituted = set()
    if substituted:
        head = _command(['git', '--no-replace-objects', 'rev-parse', 'HEAD^{commit}'], env).decode('ascii').strip()
        git = ['git', '--no-replace-objects']
        rebuilt = []
        for path, mode, oid in entries:
            if path in substituted:
                blob = _command([*git, 'cat-file', 'blob', oid], env)
                expanded = _expand_subst_bytes(blob, git, env, head)
                oid = hashlib.new(algorithm, b'blob %d\0' % len(expanded) + expanded).hexdigest()
            rebuilt.append((path, mode, oid))
        entries = rebuilt
    return _digest_entries(entries), algorithm or _object_format(env)


def judged_tree_digest(tree, env) -> str:
    """Canonical content digest of a judged git tree (path/mode/blob oid)."""
    return _judged_tree_digest(tree, env)[0]


def export_content_digest(root, algorithm: str = 'sha1') -> str:
    """Canonical content digest of a filesystem tree, skipping rch-excluded roots."""
    base = Path(root)
    entries = []
    for directory, dirnames, filenames in os.walk(base):
        dirnames[:] = sorted(name for name in dirnames if name not in EXCLUDED)
        for name in sorted(filenames):
            full = Path(directory) / name
            relative = os.path.relpath(full, base)
            parts = relative.split(os.sep)
            if any(part in EXCLUDED for part in parts):
                continue
            if len(parts) == 1 and parts[0] == GENERATED_MANIFEST:
                continue
            try:
                info = os.lstat(full)
            except FileNotFoundError:
                continue
            if stat.S_ISLNK(info.st_mode):
                mode = '120000'
                data = os.fsencode(os.readlink(full))
            elif stat.S_ISREG(info.st_mode):
                mode = '100755' if info.st_mode & 0o100 else '100644'
                with full.open('rb') as handle:
                    data = handle.read()
            else:
                continue
            oid = hashlib.new(algorithm, b'blob %d\0' % len(data) + data).hexdigest()
            entries.append((os.fsencode('/'.join(parts)), mode, oid))
    return _digest_entries(entries)


_VERIFY_SOURCE = """import hashlib
import os
import stat
import sys

ALGORITHM = __ALGO__
EXPECTED = sys.argv[1].split(':', 1)[1]
EXCLUDED = ('.git', 'var', 'node_modules')
entries = []
root = os.getcwd()
for directory, dirnames, filenames in os.walk(root):
    dirnames[:] = sorted(name for name in dirnames if name not in EXCLUDED)
    for name in sorted(filenames):
        full = os.path.join(directory, name)
        relative = os.path.relpath(full, root)
        parts = relative.split(os.sep)
        if any(part in EXCLUDED for part in parts):
            continue
        if len(parts) == 1 and parts[0] == 'MANIFEST.tsv':
            continue
        info = os.lstat(full)
        if stat.S_ISLNK(info.st_mode):
            mode = '120000'
            data = os.fsencode(os.readlink(full))
        elif stat.S_ISREG(info.st_mode):
            mode = '100755' if info.st_mode & 0o100 else '100644'
            with open(full, 'rb') as handle:
                data = handle.read()
        else:
            continue
        oid = hashlib.new(ALGORITHM, b'blob %d\\0' % len(data) + data).hexdigest()
        entries.append((os.fsencode('/'.join(parts)), mode, oid))
entries.sort(key=lambda item: item[0])
digest = hashlib.sha256()
for path, mode, oid in entries:
    digest.update(mode.encode() + b' ' + oid.encode() + b'\\t' + path + b'\\0')
actual = digest.hexdigest()
if actual != EXPECTED:
    print('REFUSED EXPORT_REMOTE_TREE_MISMATCH expected=' + EXPECTED + ' got=' + actual, flush=True)
    sys.exit(1)
print('EXPORT-TREE-DIGEST ' + actual, flush=True)
os.execvp('python3', ['python3', *sys.argv[2:]])
"""


def _verifier_source(algorithm: str) -> str:
    return _VERIFY_SOURCE.replace('__ALGO__', repr(algorithm))

RCH_CAPACITY_HELPER = Path(__file__).resolve().parent / 'chief' / 'rch-capacity.py'
RCH_INVENTORY_DEADLINE_S = 30.0
_RCH_WORKER_CHARS = set('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-')


def _valid_rch_worker(value) -> bool:
    return (isinstance(value, str) and 1 <= len(value) <= 64
            and (value[0].isalnum() or value[0] == '_')
            and all(ch in _RCH_WORKER_CHARS for ch in value))


def _capacity_value(value) -> str:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return 'null'
    return str(value)


def _capacity_refusal_line(record, fallback_worker=None) -> str:
    worker = record.get('worker') if isinstance(record, dict) else None
    if not isinstance(worker, str) or not worker:
        worker = fallback_worker if isinstance(fallback_worker, str) and fallback_worker else 'none'
    current = record if isinstance(record, dict) else {}
    reclaim_attempted = current.get('reclaim_attempted') is True
    reclaim_reason = current.get('reclaim_reason')
    reason = current.get('reason')
    return ('REFUSED RCH_CAPACITY_REFUSED: worker=' + worker
            + ' free_bytes=' + _capacity_value(current.get('free_bytes'))
            + ' needed_bytes=' + _capacity_value(current.get('needed_bytes'))
            + ' reclaimed_bytes=' + _capacity_value(current.get('reclaimed_bytes'))
            + ' reclaim_attempted=' + ('true' if reclaim_attempted else 'false')
            + ' reclaim_reason=' + (reclaim_reason if isinstance(reclaim_reason, str) else 'none')
            + ' reason=' + (reason if isinstance(reason, str) else 'capacity_refused'))


def _print_capacity_refusal(record, fallback_worker=None) -> None:
    print(_capacity_refusal_line(record, fallback_worker), flush=True)


def _rch_inventory(rch, env, deadline_s):
    """Configured worker IDs and ssh targets from rch's own worker listing."""
    try:
        result = run([rch, 'workers', 'list', '--json'], deadline_s=max(0.001, deadline_s), grace_s=0.2,
                     max_output_bytes=1 * 1024 * 1024, env=env)
    except (OSError, ValueError, TypeError):
        return None, 'inventory_unavailable'
    if result.timed_out or result.truncated or result.rc != 0:
        return None, 'inventory_unavailable'
    try:
        parsed = json.loads(result.stdout.decode('utf-8'))
    except (ValueError, UnicodeError):
        return None, 'inventory_invalid'
    if not isinstance(parsed, dict) or parsed.get('success') is not True:
        return None, 'inventory_invalid'
    data = parsed.get('data')
    rows = data.get('workers') if isinstance(data, dict) else None
    if not isinstance(rows, list):
        return None, 'inventory_invalid'
    targets = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        worker = row.get('id')
        if not _valid_rch_worker(worker):
            continue
        host = row.get('host')
        user = row.get('user')
        if isinstance(host, str) and host:
            target = (user + '@' + host) if isinstance(user, str) and user else host
        else:
            target = worker
        if not target or '\0' in target or any(ch.isspace() for ch in target):
            continue
        targets[worker] = target
    return targets, None


def _stage_transfer_bytes(root: Path) -> int:
    """Byte size of the tree rch --job syncs (same excluded roots as the digest)."""
    total = 0
    for directory, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(name for name in dirnames if name not in EXCLUDED)
        for name in filenames:
            full = os.path.join(directory, name)
            try:
                info = os.lstat(full)
            except OSError:
                continue
            if stat.S_ISLNK(info.st_mode):
                try:
                    total += len(os.fsencode(os.readlink(full)))
                except OSError:
                    pass
            elif stat.S_ISREG(info.st_mode):
                total += info.st_size
    return total


def admit_rch_capacity(env: dict, info: dict):
    """Admit one configured RCH worker for the exact stage before its dispatch.

    Explicit RCH_WORKER is a strict scope: only that worker is considered and a missing
    one refuses without trying another. Otherwise configured candidates come from the
    native worker listing. The real stage command, slot count and synced tree bytes are
    passed to the shared capacity helper; an admission is only an observation and the
    pinned native rch exec still decides final admission.
    """
    started = time.monotonic()
    try:
        deadline_s = float(info.get('deadline_s') or 0)
        root = Path(info['root'])
        command = [str(part) for part in info['command']]
        required_slots = max(1, int(info.get('required_slots') or 1))
    except (KeyError, TypeError, ValueError):
        _print_capacity_refusal({'reason': 'request_invalid', 'reclaim_reason': 'request_invalid'})
        return None
    explicit_raw = env.get('RCH_WORKER') if isinstance(env, dict) else None
    explicit = explicit_raw.strip() if isinstance(explicit_raw, str) and explicit_raw.strip() else None
    rch = shutil.which('rch', path=env.get('PATH'))
    if rch is None:
        _print_capacity_refusal({'reason': 'rch_unavailable', 'reclaim_reason': 'rch_unavailable'}, explicit)
        return None
    remaining = deadline_s - (time.monotonic() - started)
    if remaining <= 0:
        _print_capacity_refusal({'reason': 'budget_exhausted', 'reclaim_reason': 'budget_exhausted'}, explicit)
        return None
    targets, inventory_error = _rch_inventory(rch, env, min(RCH_INVENTORY_DEADLINE_S, remaining))
    if inventory_error is not None:
        _print_capacity_refusal({'reason': inventory_error, 'reclaim_reason': inventory_error}, explicit)
        return None
    if explicit is not None:
        if explicit not in targets:
            _print_capacity_refusal({'reason': 'worker_not_configured',
                                     'reclaim_reason': 'worker_not_configured'}, explicit)
            return None
        selected = {explicit: targets[explicit]}
    elif not targets:
        _print_capacity_refusal({'reason': 'no_configured_workers',
                                 'reclaim_reason': 'no_configured_workers'}, None)
        return None
    else:
        selected = targets
    request = {
        'targets': selected,
        'required_slots': required_slots,
        'command': command,
        'transfer_bytes': _stage_transfer_bytes(root),
    }
    remaining = deadline_s - (time.monotonic() - started)
    if remaining <= 0:
        _print_capacity_refusal({'reason': 'budget_exhausted', 'reclaim_reason': 'budget_exhausted'}, explicit)
        return None
    if not RCH_CAPACITY_HELPER.is_file():
        _print_capacity_refusal({'reason': 'helper_unavailable', 'reclaim_reason': 'helper_unavailable'}, explicit)
        return None
    argv = [sys.executable, '-B', str(RCH_CAPACITY_HELPER), '--request-json',
            json.dumps(request, separators=(',', ':'))]
    try:
        result = run(argv, deadline_s=max(0.001, remaining), grace_s=0.2,
                     max_output_bytes=1 * 1024 * 1024, env=env)
    except (OSError, ValueError, TypeError):
        _print_capacity_refusal({'reason': 'helper_failed', 'reclaim_reason': 'helper_failed'}, explicit)
        return None
    if result.timed_out:
        _print_capacity_refusal({'reason': 'helper_timeout', 'reclaim_reason': 'helper_timeout'}, explicit)
        return None
    if result.truncated or result.rc not in (0, 77):
        _print_capacity_refusal({'reason': 'helper_failed', 'reclaim_reason': 'helper_failed'}, explicit)
        return None
    try:
        parsed = json.loads(result.stdout.decode('utf-8'))
    except (ValueError, UnicodeError):
        _print_capacity_refusal({'reason': 'helper_invalid', 'reclaim_reason': 'helper_invalid'}, explicit)
        return None
    if not isinstance(parsed, dict):
        _print_capacity_refusal({'reason': 'helper_invalid', 'reclaim_reason': 'helper_invalid'}, explicit)
        return None
    if parsed.get('outcome') == 'ADMIT':
        worker = parsed.get('worker')
        if not isinstance(worker, str) or worker not in selected:
            _print_capacity_refusal({'reason': 'admitted_worker_outside_scope',
                                     'reclaim_reason': 'admitted_worker_outside_scope'}, explicit)
            return None
        print('rch-capacity: ADMIT worker=' + worker
              + ' free_bytes=' + _capacity_value(parsed.get('free_bytes'))
              + ' needed_bytes=' + _capacity_value(parsed.get('needed_bytes'))
              + ' reclaimed_bytes=' + _capacity_value(parsed.get('reclaimed_bytes'))
              + ' reclaim_attempted=' + ('true' if parsed.get('reclaim_attempted') is True else 'false'), flush=True)
        return worker
    attempts = parsed.get('attempts')
    if isinstance(attempts, list) and attempts:
        for record in attempts:
            if isinstance(record, dict):
                _print_capacity_refusal(record, explicit)
    else:
        _print_capacity_refusal(parsed, explicit)
    return None


# PREFLIGHTBUDGET1 (ompkit-x9msas.27): the enclosing commit-hook wall clock and the
# conservative placement model for an affected selection. Local timings are doubled,
# unmeasured files cost a full Bun timeout each, and the remote bound includes the
# queue/upload allowance so an oversized set is routed before any local export runs.
PREFLIGHT_WALL_BUDGET_S = 300.0
PREFLIGHT_REMOTE_OVERHEAD_S = 60.0
PREFLIGHT_UNSEEN_FILE_S = 120.0
PREFLIGHT_LOCAL_SAFETY = 2.0
PREFLIGHT_STAGE_OVERHEAD_S = 5.0
PREFLIGHT_TIMING_TABLES = ('.github/core-test-timings.json', '.github/script-test-timings.json')


def staged_file_bytes(root: Path, env: dict, path: str, limit: int = 4 * 1024 * 1024) -> Optional[bytes]:
    """Bounded read of a staged file, used for the frozen judged-index timing tables."""
    result = run(['git', 'show', ':' + path], deadline_s=15, grace_s=0.2, max_output_bytes=limit,
                 env=env, cwd=str(root))
    if result.rc != 0:
        return None
    if result.timed_out or result.truncated:
        raise RuntimeError('staged ' + path + ' could not be read completely')
    return result.stdout


def preflight_timing_table(root: Path, env: dict) -> dict:
    """Retained per-file timings (milliseconds) from the staged tree; malformed tables add no hints."""
    timings = {}
    for path in PREFLIGHT_TIMING_TABLES:
        try:
            raw = staged_file_bytes(root, env, path)
        except (OSError, RuntimeError):
            continue
        if raw is None:
            continue
        try:
            document = json.loads(raw)
        except ValueError:
            continue
        files = document.get('files') if isinstance(document, dict) else None
        if not isinstance(document, dict) or document.get('version') != 1 or not isinstance(files, dict):
            continue
        for name, value in files.items():
            if (isinstance(name, str) and isinstance(value, (int, float)) and not isinstance(value, bool)
                    and math.isfinite(value) and value >= 0):
                timings[name] = max(float(value), timings.get(name, 0.0))
    return timings


def _export_test_groups(tests: list, workers: int) -> list:
    if workers <= 1:
        return [[path] for path in tests if path]
    return [[path for path in tests if path.endswith(('.test.sh', '.py'))],
            [path for path in tests if not path.endswith(('.test.sh', '.py'))]]


def preflight_selection_route(tests: list, env: dict, root: Path, workers: int = 1,
                              budget_s: float = PREFLIGHT_WALL_BUDGET_S) -> dict:
    """Classify an affected selection as narrow local or oversized remote placement."""
    timings = preflight_timing_table(root, env)
    local_cost = {}
    remote_cost = {}
    unseen = 0
    for path in tests:
        measured = timings.get(path)
        if measured is None:
            unseen += 1
            remote_cost[path] = PREFLIGHT_UNSEEN_FILE_S
            local_cost[path] = PREFLIGHT_UNSEEN_FILE_S
        else:
            remote_cost[path] = measured / 1000.0
            local_cost[path] = (measured / 1000.0) * PREFLIGHT_LOCAL_SAFETY
    groups = [group for group in _export_test_groups(tests, workers) if group]
    predicted_local_s = sum(local_cost.values()) + PREFLIGHT_STAGE_OVERHEAD_S * len(groups)
    remote_work_s = 0.0
    for group in groups:
        values = [remote_cost[path] for path in group]
        remote_work_s += max(sum(values) / max(1, workers), max(values)) + PREFLIGHT_STAGE_OVERHEAD_S
    remote_bound_s = PREFLIGHT_REMOTE_OVERHEAD_S + remote_work_s
    return {
        'route': 'remote' if predicted_local_s > budget_s else 'local',
        'selected': len(tests),
        'unseen': unseen,
        'predicted_local_s': predicted_local_s,
        'remote_bound_s': remote_bound_s,
        'budget_s': budget_s,
        'within_budget': remote_bound_s <= budget_s,
    }


def enforce_preflight_route(tests: list, env: dict, root: Path, workers: int) -> Optional[int]:
    """Print the placement decision and refuse an oversized selection that cannot fit remotely."""
    route = preflight_selection_route(tests, env, root, workers)
    print('preflight-route: ' + route['route'] + ' selected=' + str(route['selected'])
          + ' unseen=' + str(route['unseen'])
          + ' predicted_local_s=' + f"{route['predicted_local_s']:.1f}"
          + ' remote_bound_s=' + f"{route['remote_bound_s']:.1f}"
          + ' budget_s=' + f"{route['budget_s']:.0f}", flush=True)
    if route['route'] == 'remote' and not route['within_budget']:
        print('REFUSED EXPORT_REMOTE_BUDGET_EXCEEDED: oversized affected selection cannot qualify '
              'within the enclosing budget; use GitHub on a throwaway branch instead', flush=True)
        return 1
    return None


def export_tests_remote(tests: list, env: dict, archive: Path, workers: int, tree: str,
                        author_selection: bool) -> int:
    return remote_export_tests(tests, env, archive, workers, None, tree,
                               qualify=author_selection,
                               deadline_s=PREFLIGHT_WALL_BUDGET_S if author_selection else 3700)


def _qualified_remote_evidence(out: str, group: list, runner: str, digest: str, rc: int) -> list:
    """Problems with remote evidence that would otherwise be credited by exit code alone.

    An oversized affected selection is only qualified when the remote run names the exact
    judged-tree digest and a terminal row for every selected file (or a complete Bun verdict).
    """
    problems = []
    lines = out.splitlines()
    if ('EXPORT-TREE-DIGEST ' + digest) not in lines:
        problems.append('remote tree digest does not bind the judged tree')
    if runner == 'scripts':
        prefix = 'GREEN' if rc == 0 else 'RED'
        for path in group:
            kind = 'python-suite' if path.endswith('.py') else 'script-suite'
            if (prefix + ' ' + kind + ' ' + path) not in lines:
                problems.append('missing terminal row for ' + path)
    elif rc == 0:
        if not re.search(r'Ran [1-9][0-9]* tests? across', out):
            problems.append('missing terminal Bun result')
        if re.search(r'\(fail\)\s+', out) or re.search(r'(?m)^\s*[1-9][0-9]* fail\s*$', out):
            problems.append('green remote rc carried failing tests')
        if not re.search(r'(?m)^\s*0 fail\s*$', out):
            problems.append('missing zero-fail terminal line')
    elif not (re.search(r'\(fail\)\s+', out)
              or re.search(r'(?m)^\s*[1-9][0-9]* fail\s*$', out)
              or 'REFUSED EXPORT_TEST_FAILED' in out):
        problems.append('red remote rc carried no terminal failure row')
    return problems


def remote_export_tests(tests: list, env: dict, root: Path, workers: int = 1,
                        changed: Optional[list] = None, tree: Optional[str] = None,
                        qualify: bool = False, deadline_s: float = 3700, admit=None) -> int:
    """Run export tests on an rch worker from a tree bound by its content digest."""
    rch = shutil.which('rch', path=env.get('PATH'))
    if rch is None:
        print('REFUSED EXPORT_REMOTE_UNAVAILABLE: rch is not on PATH', flush=True)
        return 1
    root = Path(root)
    tree_ref = tree or 'HEAD'
    expected, algorithm = _judged_tree_digest(tree_ref, env)
    actual = export_content_digest(root, algorithm)
    if actual != expected:
        print('REFUSED EXPORT_REMOTE_TREE_MISMATCH expected=' + expected + ' got=' + actual, flush=True)
        return 1
    deadline_at = time.monotonic() + deadline_s
    groups = ([[path] for path in tests if path] if workers <= 1 else
              [[path for path in tests if path.endswith(('.test.sh', '.py'))],
               [path for path in tests if not path.endswith(('.test.sh', '.py'))]])
    for index, group in enumerate(groups):
        group = [path for path in group if path]
        if not group:
            continue
        runner = 'scripts' if group[0].endswith(('.test.sh', '.py')) else 'bun'
        records = f'var/agent-tmp/.rch-export-records-{index}'
        summary = f'var/agent-tmp/.rch-export-summary-{index}.json'
        stage = ['scripts/suite-metrics.py', 'stage', '--runner', runner,
                 '--records', records, '--cwd', '.', '--tree', tree_ref,
                 '--summary', summary, '--workers', str(min(workers, len(group))), '--deadline', '3600']
        if (root / 'bunfig.toml').is_file():
            stage += ['--bun-config', 'bunfig.toml']
        stage += group
        expected_arg = algorithm + ':' + expected
        remote_command = ['python3', '-c', _verifier_source(algorithm), expected_arg, *stage]
        worker = None
        if admit is not None:
            timeout_s = deadline_at - time.monotonic()
            if timeout_s <= 0:
                print('REFUSED EXPORT_REMOTE_BUDGET_EXCEEDED: remote evidence did not fit the enclosing budget; '
                      'the Studio never runs --tests', flush=True)
                return 1
            admitted = admit({'root': root, 'group': group, 'command': remote_command,
                              'required_slots': min(workers, len(group)), 'deadline_s': timeout_s})
            if not isinstance(admitted, str) or not admitted:
                return 1
            worker = admitted
        argv = [rch, 'exec', '--job', '--require-remote']
        if worker is not None:
            argv += ['--worker', worker]
        argv += ['--', *remote_command]
        print('== export-test-remote:' + ' '.join(group), flush=True)
        timeout_s = deadline_at - time.monotonic()
        if timeout_s <= 0:
            print('REFUSED EXPORT_REMOTE_BUDGET_EXCEEDED: remote evidence did not fit the enclosing budget; '
                  'the Studio never runs --tests', flush=True)
            return 1
        result = run(argv, deadline_s=timeout_s, grace_s=5, max_output_bytes=8 * 1024 * 1024,
                     env=env, cwd=str(root))
        out = result.stdout.decode(errors='replace')
        err = result.stderr.decode(errors='replace')
        sys.stdout.write(out)
        sys.stdout.write(err)
        if qualify and not result.timed_out and not result.truncated:
            problems = _qualified_remote_evidence(out, group, runner, expected, result.rc or 0)
            if problems:
                print('REFUSED EXPORT_REMOTE_EVIDENCE_INVALID: ' + '; '.join(problems), flush=True)
                return 1
        if result.rc != 0 or result.timed_out or result.truncated:
            # A nonzero remote run that carried no test verdict is an unavailable worker,
            # not a test failure: refuse by name and never fall back to the Studio.
            if qualify:
                if result.timed_out or result.truncated:
                    print('REFUSED EXPORT_REMOTE_UNAVAILABLE: remote run did not produce a terminal verdict; '
                          'the Studio never runs --tests', flush=True)
                return result.rc or 1
            if 'REFUSED EXPORT_TEST_FAILED' not in out and 'PASS export-test:' not in out:
                print('REFUSED EXPORT_REMOTE_UNAVAILABLE: no remote worker is free/available; '
                      'the Studio never runs --tests', flush=True)
            return result.rc or 1
    return 0


def working_tree_matches_judged(root: Path, env: dict, tree: str) -> bool:
    """True only when the working tree has no diff/untracked files and equals the judged digest."""
    root = Path(root)
    try:
        diff = run(['git', '--no-optional-locks', 'diff', '--quiet'], deadline_s=120, grace_s=0.2,
                   max_output_bytes=1024, env=env, cwd=str(root))
        if diff.rc != 0 or diff.timed_out or diff.truncated:
            return False
        others = _command(['git', '--no-optional-locks', 'ls-files', '--others', '--exclude-standard', '-z'],
                          env, cwd=str(root))
        if others:
            return False
        expected, algorithm = _judged_tree_digest(tree, env)
        return export_content_digest(root, algorithm) == expected
    except RuntimeError:
        return False


def expand_tree_archive(archive: Path, git: list, env: dict, tree: str, head: str) -> None:
    """Apply the original commit's native pretty formatting to a judged tree archive."""
    _command([*git, 'read-tree', tree], env)
    paths = _command([*git, 'ls-files', '--cached', '-z', '--', ':(attr:export-subst)'],
                     dict(env, GIT_ATTR_SOURCE=tree))
    for path in paths.split(b'\0'):
        if not path:
            break
        dest = archive / os.fsdecode(path)
        try:
            info = dest.lstat()
        except FileNotFoundError:
            continue
        if not stat.S_ISREG(info.st_mode):
            continue
        with dest.open('rb') as handle:
            original = handle.read()
        expanded = _expand_subst_bytes(original, git, env, head)
        if expanded != original:
            dest.write_bytes(expanded)
            os.utime(dest, ns=(info.st_atime_ns, info.st_mtime_ns), follow_symlinks=False)


def build_export_archive(scratch: Path, root: Path, env: dict, tree: str, tests: list):
    """Build the exact judged-tree export archive and return it with its test environment."""
    head, head_tree, object_format = _command(
        ['git', '--no-replace-objects', 'rev-parse', 'HEAD^{commit}', 'HEAD^{tree}',
         '--show-object-format=storage'], env).decode('ascii').splitlines()
    clean_env = {key: value for key, value in env.items() if not key.startswith('GIT_')}
    archive_git = ['git']
    archive_env = env
    archive_ref, archive_options = head, []
    if tree != head_tree:
        store = scratch / 'archive.git'
        archive_git.append('--git-dir=' + str(store))
        archive_env = dict(clean_env, GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull)
        _command([*archive_git, 'init', '--bare', '--quiet', '--template=',
                  '--object-format=' + object_format], archive_env)
        archive_env.update(GIT_OBJECT_DIRECTORY=env['GIT_OBJECT_DIRECTORY'],
                           GIT_ALTERNATE_OBJECT_DIRECTORIES=env['GIT_ALTERNATE_OBJECT_DIRECTORIES'])
        _command([*archive_git, 'replace', head_tree, tree], archive_env)
        empty_tree = hashlib.new(object_format, b'tree 0\0').hexdigest()
        if head_tree == empty_tree and _command([*archive_git, 'cat-file', '-s', head_tree],
                                                archive_env).strip() == b'0':
            archive_ref = tree
            archive_git.append('--no-replace-objects')
            modified = _command([*archive_git, 'show', '-s', '--format=format:%ct', head],
                                archive_env).decode('ascii')
            archive_options.append('--mtime=@' + modified)
    archive = scratch / EXPORT_DIR
    archive.mkdir(parents=True)
    _command(['/bin/bash', '-o', 'pipefail', '-c', 'dest=$1; shift; "$@" | tar -xf - -C "$dest"',
              'commit-preflight export', str(archive), *archive_git, 'archive', '--format=tar',
              *archive_options, archive_ref], archive_env)
    if archive_ref != head:
        expand_tree_archive(archive, archive_git, archive_env, tree, head)
    changes = _command(['git', '--no-optional-locks', 'diff', '--cached', '--name-status', '-z',
                        '--no-renames', head], env).split(b'\0')
    overlay, deleted = [], []
    for status, raw in zip(changes[0::2], changes[1::2]):
        (deleted if status == b'D' else overlay).append(os.fsdecode(raw))
    clean_env['GIT_CEILING_DIRECTORIES'] = str(archive.parent)
    if run(['git', '-C', str(archive), 'init', '-q'], deadline_s=600, grace_s=0.2,
           max_output_bytes=8 * 1024 * 1024, env=clean_env).rc:
        raise RuntimeError('export git init failed')
    stamp = {'source_revision': head, 'overlay': overlay, 'deleted': deleted}
    (archive / '.git' / 'omp-kit-export.json').write_text(json.dumps(stamp, indent=1) + '\n')
    print('export: HEAD ' + head + ' + ' + str(len(overlay)) + ' overlaid, ' + str(len(deleted))
          + ' deleted (.git/omp-kit-export.json)', flush=True)
    manifest = archive / 'MANIFEST.tsv'
    generator = archive / 'scripts' / 'build-manifest.sh'
    if not manifest.is_file() and generator.is_file():
        result = run(['sh', str(generator), '--stdout'], deadline_s=600, grace_s=0.2,
                     max_output_bytes=8 * 1024 * 1024,
                     env={**clean_env, 'TMPDIR': str(scratch)}, cwd=str(archive))
        stderr = result.stderr.decode(errors='replace')
        if result.rc:
            raise RuntimeError('manifest generation failed (exit ' + str(result.rc) + '): ' + stderr.strip())
        sys.stderr.write(stderr)
        with manifest.open('xb') as output:
            output.write(result.stdout)
    if (root / 'node_modules').is_dir() and not (archive / 'node_modules').exists():
        (archive / 'node_modules').symlink_to(root / 'node_modules')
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
    return archive, test_env


def local_required_files() -> set:
    """The verdict store's LOCAL_REQUIRED set, loaded by path because its filename has hyphens."""
    store = Path(__file__).resolve().parent / 'full-suite-verdict-store.py'
    spec = importlib.util.spec_from_file_location('commit_preflight_verdict_store', store)
    if spec is None or spec.loader is None:
        raise RuntimeError('cannot load full-suite-verdict-store.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return set(module.LOCAL_REQUIRED)

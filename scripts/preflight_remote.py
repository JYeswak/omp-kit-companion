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
import os
from pathlib import Path
import re
import shutil
import stat
import sys
from typing import AbstractSet, Optional

from kitlib_run import run

EXCLUDED = ('.git', 'var', 'node_modules')
# The archive builder generates this ignored default-pack manifest from the judged rules;
# it is not part of the judged git tree, so the digest skips it at the archive root.
GENERATED_MANIFEST = 'MANIFEST.tsv'
# The remote verifier receives the expected entries and ignored paths in this root file.
# It is excluded from both digests and removed when the remote run finishes.
EXPORT_MANIFEST = '.omp-kit-export-entries.json'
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


def _digest_map(entries) -> str:
    return _digest_entries([(path, mode, oid) for path, (mode, oid) in entries.items()])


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


def _judged_tree_entries(tree, env, expand_subst: bool = True):
    raw = _command(['git', '--no-replace-objects', 'ls-tree', '-r', '-z', tree], env)
    entries = {}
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
        entries[path] = (mode.decode('ascii'), oid.decode('ascii'))
    substituted = set()
    if expand_subst:
        try:
            attrs = _command(['git', 'check-attr', '--source=' + tree, '-z', '--stdin', 'export-subst'],
                             env, stdin=b'\0'.join(path for path in entries))
            fields = attrs.split(b'\0')
            for index in range(0, len(fields) - 2, 3):
                if fields[index + 2] == b'set':
                    substituted.add(fields[index])
        except RuntimeError:
            substituted = set()
    algorithm = algorithm or _object_format(env)
    if substituted:
        head = _command(['git', '--no-replace-objects', 'rev-parse', 'HEAD^{commit}'], env).decode('ascii').strip()
        git = ['git', '--no-replace-objects']
        for path, (mode, oid) in list(entries.items()):
            if path in substituted:
                blob = _command([*git, 'cat-file', 'blob', oid], env)
                expanded = _expand_subst_bytes(blob, git, env, head)
                entries[path] = (mode, hashlib.new(algorithm, b'blob %d\0' % len(expanded) + expanded).hexdigest())
    return entries, algorithm


def _judged_tree_digest(tree, env):
    entries, algorithm = _judged_tree_entries(tree, env)
    return _digest_map(entries), algorithm


def judged_tree_digest(tree, env) -> str:
    """Canonical content digest of a judged git tree (path/mode/blob oid)."""
    return _judged_tree_digest(tree, env)[0]


def _walk_worktree(root, skip_paths: AbstractSet = frozenset(), skip_root_names=()):
    base = Path(root)
    found = []
    for directory, dirnames, filenames in os.walk(base):
        kept = []
        for name in dirnames:
            if name in EXCLUDED:
                continue
            full = Path(directory) / name
            if full.is_symlink():
                filenames.append(name)
            else:
                kept.append(name)
        dirnames[:] = sorted(kept)
        for name in sorted(set(filenames)):
            full = Path(directory) / name
            relative = os.path.relpath(full, base)
            parts = relative.split(os.sep)
            if any(part in EXCLUDED for part in parts):
                continue
            if len(parts) == 1 and (parts[0] == GENERATED_MANIFEST or parts[0] in skip_root_names):
                continue
            rel = os.fsencode('/'.join(parts))
            if rel in skip_paths:
                continue
            try:
                info = os.lstat(full)
            except FileNotFoundError:
                continue
            found.append((rel, full, info))
    found.sort(key=lambda item: item[0])
    return found


def _worktree_entries(root, algorithm, skip_paths: AbstractSet = frozenset(), skip_root_names=()):
    entries = {}
    for rel, full, info in _walk_worktree(root, skip_paths=skip_paths, skip_root_names=skip_root_names):
        if stat.S_ISLNK(info.st_mode):
            mode = '120000'
            data = os.fsencode(os.readlink(full))
        elif stat.S_ISREG(info.st_mode):
            mode = '100755' if info.st_mode & 0o100 else '100644'
            with full.open('rb') as handle:
                data = handle.read()
        else:
            continue
        entries[rel] = (mode, hashlib.new(algorithm, b'blob %d\0' % len(data) + data).hexdigest())
    return entries


def _git_ignored_paths(root, env, paths):
    paths = sorted(set(paths))
    if not paths:
        return set()
    result = run(['git', '--no-optional-locks', 'check-ignore', '--stdin', '-z'],
                 deadline_s=120, grace_s=0.2, max_output_bytes=8 * 1024 * 1024,
                 env=env, cwd=str(root), stdin=b'\0'.join(paths) + b'\0')
    if result.timed_out or result.truncated:
        raise RuntimeError('git check-ignore was not completely judged')
    if result.rc not in (0, 1):
        raise RuntimeError(result.stderr.decode(errors='replace').strip() or 'git check-ignore failed')
    return set(part for part in result.stdout.split(b'\0') if part)


def _tree_differences(expected, actual, limit=10):
    lines = []
    total = 0
    for path in sorted(set(expected) | set(actual)):
        old = expected.get(path)
        new = actual.get(path)
        if old == new:
            continue
        total += 1
        if len(lines) >= limit:
            continue
        shown = os.fsdecode(path)
        if old is None:
            lines.append('MISMATCH-path:' + shown + ' kind=added mode=' + new[0] + ' oid=' + new[1])
        elif new is None:
            lines.append('MISMATCH-path:' + shown + ' kind=missing mode=' + old[0] + ' oid=' + old[1])
        else:
            mode_changed = 'yes' if old[0] != new[0] else 'no'
            oid_changed = 'yes' if old[1] != new[1] else 'no'
            lines.append('MISMATCH-path:' + shown + ' kind=changed mode_changed=' + mode_changed
                         + ' oid_changed=' + oid_changed + ' mode=' + old[0] + '->' + new[0]
                         + ' oid=' + old[1] + '->' + new[1])
    return lines, total


def _refuse_tree_mismatch(expected, actual, expected_digest, actual_digest, extra=''):
    lines, total = _tree_differences(expected, actual, 10)
    for line in lines:
        print(line, flush=True)
    suffix = (' ' + extra) if extra else ''
    print('REFUSED EXPORT_REMOTE_TREE_MISMATCH expected=' + expected_digest + ' got=' + actual_digest
          + ' differing=' + str(total) + ' shown=' + str(len(lines)) + suffix, flush=True)


def export_content_digest(root, algorithm: str = 'sha1', env=None, expected_paths=None) -> str:
    """Canonical content digest of a filesystem tree, skipping rch-excluded roots and git-ignored paths."""
    env = dict(os.environ if env is None else env)
    candidates = [rel for rel, _full, _info in _walk_worktree(root)]
    ignored = _git_ignored_paths(root, env, candidates)
    if expected_paths is not None:
        ignored -= set(expected_paths)
    return _digest_map(_worktree_entries(root, algorithm, skip_paths=ignored))


_VERIFY_SOURCE = """import hashlib
import json
import os
import stat
import sys

ALGORITHM = __ALGO__
EXPECTED = sys.argv[1].split(':', 1)[1]
MANIFEST_NAME = sys.argv[2]
EXCLUDED = ('.git', 'var', 'node_modules')
GENERATED_MANIFEST = 'MANIFEST.tsv'
root = os.getcwd()
try:
    with open(os.path.join(root, MANIFEST_NAME), encoding='utf-8') as handle:
        manifest = json.load(handle)
    expected = {os.fsencode(path): (mode, oid) for path, mode, oid in manifest['entries']}
    ignored = {os.fsencode(path) for path in manifest.get('ignored', [])}
except (OSError, ValueError, KeyError, TypeError):
    expected = None
    ignored = set()

entries = {}
for directory, dirnames, filenames in os.walk(root):
    kept = []
    for name in dirnames:
        if name in EXCLUDED:
            continue
        if os.path.islink(os.path.join(directory, name)):
            filenames.append(name)
        else:
            kept.append(name)
    dirnames[:] = sorted(kept)
    for name in sorted(set(filenames)):
        full = os.path.join(directory, name)
        relative = os.path.relpath(full, root)
        parts = relative.split(os.sep)
        if any(part in EXCLUDED for part in parts):
            continue
        if len(parts) == 1 and (parts[0] == GENERATED_MANIFEST or parts[0] == MANIFEST_NAME):
            continue
        rel = os.fsencode('/'.join(parts))
        if rel in ignored:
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
        entries[rel] = (mode, hashlib.new(ALGORITHM, b'blob %d\\0' % len(data) + data).hexdigest())

digest = hashlib.sha256()
for path, (mode, oid) in sorted(entries.items(), key=lambda item: item[0]):
    digest.update(mode.encode() + b' ' + oid.encode() + b'\\t' + path + b'\\0')
actual = digest.hexdigest()

def differences(expected_map, actual_map, limit=10):
    lines = []
    total = 0
    for path in sorted(set(expected_map) | set(actual_map)):
        old = expected_map.get(path)
        new = actual_map.get(path)
        if old == new:
            continue
        total += 1
        if len(lines) >= limit:
            continue
        shown = os.fsdecode(path)
        if old is None:
            lines.append('MISMATCH-path:' + shown + ' kind=added mode=' + new[0] + ' oid=' + new[1])
        elif new is None:
            lines.append('MISMATCH-path:' + shown + ' kind=missing mode=' + old[0] + ' oid=' + old[1])
        else:
            mode_changed = 'yes' if old[0] != new[0] else 'no'
            oid_changed = 'yes' if old[1] != new[1] else 'no'
            lines.append('MISMATCH-path:' + shown + ' kind=changed mode_changed=' + mode_changed
                         + ' oid_changed=' + oid_changed + ' mode=' + old[0] + '->' + new[0]
                         + ' oid=' + old[1] + '->' + new[1])
    return lines, total

if expected is None:
    print('REFUSED EXPORT_REMOTE_TREE_MISMATCH expected=' + EXPECTED + ' got=' + actual
          + ' manifest=missing:' + MANIFEST_NAME, flush=True)
    sys.exit(1)
if actual != EXPECTED:
    lines, total = differences(expected, entries, 10)
    for line in lines:
        print(line, flush=True)
    print('REFUSED EXPORT_REMOTE_TREE_MISMATCH expected=' + EXPECTED + ' got=' + actual
          + ' differing=' + str(total) + ' shown=' + str(len(lines)), flush=True)
    sys.exit(1)
print('EXPORT-TREE-DIGEST ' + actual, flush=True)
os.execvp('python3', ['python3', *sys.argv[3:]])
"""


def _verifier_source(algorithm: str) -> str:
    return _VERIFY_SOURCE.replace('__ALGO__', repr(algorithm))


def remote_export_tests(tests: list, env: dict, root: Path, workers: int = 1,
                        changed: Optional[list] = None, tree: Optional[str] = None) -> int:
    """Run export tests on an rch worker from a tree bound by its content digest."""
    rch = shutil.which('rch', path=env.get('PATH'))
    if rch is None:
        print('REFUSED EXPORT_REMOTE_UNAVAILABLE: rch is not on PATH', flush=True)
        return 1
    root = Path(root)
    tree_ref = tree or 'HEAD'
    # A built export archive carries expanded export-subst bytes (git archive); a raw
    # checkout carries the literal bytes. Compare against the definition the root actually ships.
    expanded = (root / '.git' / 'omp-kit-export.json').is_file()
    expected_entries, algorithm = _judged_tree_entries(tree_ref, env, expand_subst=expanded)
    expected = _digest_map(expected_entries)
    candidates = [rel for rel, _full, _info in _walk_worktree(root)]
    ignored = _git_ignored_paths(root, env, candidates) - set(expected_entries)
    actual_entries = _worktree_entries(root, algorithm, skip_paths=ignored)
    actual = _digest_map(actual_entries)
    if actual != expected:
        _refuse_tree_mismatch(expected_entries, actual_entries, expected, actual)
        return 1
    manifest_name = EXPORT_MANIFEST
    suffix = 0
    while (root / manifest_name).exists() or os.fsencode(manifest_name) in expected_entries:
        suffix += 1
        manifest_name = EXPORT_MANIFEST + '.' + str(os.getpid()) + '.' + str(suffix)
    manifest = {
        'algorithm': algorithm,
        'entries': [[os.fsdecode(path), mode, oid]
                    for path, (mode, oid) in sorted(expected_entries.items())],
        'ignored': sorted(os.fsdecode(path) for path in ignored),
    }
    groups = ([[path] for path in tests if path] if workers <= 1 else
              [[path for path in tests if path.endswith(('.test.sh', '.py'))],
               [path for path in tests if not path.endswith(('.test.sh', '.py'))]])
    expected_arg = algorithm + ':' + expected
    manifest_path = root / manifest_name
    try:
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=True), encoding='utf-8')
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
            argv = [rch, 'exec', '--job', '--require-remote', '--', 'python3', '-c',
                    _verifier_source(algorithm), expected_arg, manifest_name, *stage]
            print('== export-test-remote:' + ' '.join(group), flush=True)
            result = run(argv, deadline_s=3700, grace_s=5, max_output_bytes=8 * 1024 * 1024,
                         env=env, cwd=str(root))
            out = result.stdout.decode(errors='replace')
            err = result.stderr.decode(errors='replace')
            sys.stdout.write(out)
            sys.stdout.write(err)
            if result.rc != 0 or result.timed_out or result.truncated:
                # A nonzero remote run that carried no test verdict is an unavailable worker,
                # not a test failure: refuse by name and never fall back to the Studio.
                if 'REFUSED EXPORT_TEST_FAILED' not in out and 'PASS export-test:' not in out:
                    print('REFUSED EXPORT_REMOTE_UNAVAILABLE: no remote worker is free/available; '
                          'the Studio never runs --tests', flush=True)
                return result.rc or 1
    finally:
        try:
            manifest_path.unlink()
        except FileNotFoundError:
            pass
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
        expected_entries, algorithm = _judged_tree_entries(tree, env, expand_subst=False)
        candidates = [rel for rel, _full, _info in _walk_worktree(root)]
        ignored = _git_ignored_paths(root, env, candidates) - set(expected_entries)
        actual_entries = _worktree_entries(root, algorithm, skip_paths=ignored)
        return _digest_map(actual_entries) == _digest_map(expected_entries)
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

"""DISKADMIT1 (ompkit-774u.9.8): the Python side of the kit's one large-byte admission rule.

The rule lives in src/disk-admission.ts. Python creators use the same registered
`omp-kit disk-admit --bytes EXPECTED --json` command. A missing kit, unreadable
verdict, or probe error refuses; it never silently admits.

The seat is the installed `omp-kit` binary (OMP_KIT_BIN names a specific one) and, when this
module sits beside a source checkout, that checkout's src/cli.ts, which the release does not
ship. Both expose the one rule; with neither, the caller refuses.

Expected bytes are the tracked tree size: here, the blob bytes `git ls-tree -r -l` sums for a
revision through the revision's own object store.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import plistlib
import shutil
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from kitlib_run import run  # noqa: E402

SEAT_DEADLINE_S = 60
GIT_DEADLINE_S = 30
BACKING_POOL_DEADLINE_S = 15
GIT_LIST_BYTES = 128 << 20
EXIT_REFUSED = 10


class DiskAdmissionRefused(RuntimeError):
    """No bytes were created; the message names the type, free, needed and floor."""

    def __init__(self, code: str, line: str):
        super().__init__(line)
        self.code = code
        self.line = line


def admission_target(root: Path) -> Path:
    """The volume the creator will write into: its scratch root when it exists, else the repo."""
    scratch = Path(root) / 'var' / 'agent-tmp'
    return scratch if scratch.is_dir() else Path(root)


def tracked_tree_bytes(repo: Path, commit: str, *, env: dict | None = None) -> int | None:
    """Blob bytes of the commit's tracked tree; None when the listing cannot be read whole."""
    result = run(['git', '-C', str(repo), 'ls-tree', '-r', '-l', '-z', commit],
                 deadline_s=GIT_DEADLINE_S, max_output_bytes=GIT_LIST_BYTES, env=env)
    if result.rc != 0 or result.truncated:
        return None
    total = 0
    for record in result.stdout.split(b'\0'):
        if not record:
            continue
        meta = record.split(b'\t', 1)[0].split()
        if len(meta) < 4 or meta[1] != b'blob':
            continue
        if not meta[3].isdigit():
            return None
        total += int(meta[3])
    return total


# One literal prefix, then one literal word: no nested quantifier, so no backtracking risk.
VERDICT_CODE = 'DISK_ADMIT '
VERDICT_WORDS = ('ALLOWED', 'DISK_ADMISSION_REFUSED', 'DISK_OBSERVER_UNAVAILABLE')


def verdict_code(line: str) -> str | None:
    """The admission word of one verdict line (`DISK_ADMIT <WORD> ...`), else None."""
    if not line.startswith(VERDICT_CODE):
        return None
    word = line[len(VERDICT_CODE):].split(None, 1)[0] if line[len(VERDICT_CODE):] else ''
    return word if word in VERDICT_WORDS else None


def seat_verdict(result, needed_bytes: int) -> None:
    """Accept ALLOWED only from a parsed `ok` envelope with rc 0; every other answer refuses.

    DISKADMIT2 (ompkit-774u.9.8): the previous reading took an ALLOWED word from any text, and never
    looked at the seat's exit status, so a crashing or lying seat admitted the write. Text that is
    not the CLI's JSON envelope refuses: there is no line fallback.
    """
    if result.timed_out or result.truncated:
        reason = 'timed out' if result.timed_out else 'output truncated'
        raise DiskAdmissionRefused('DISK_OBSERVER_UNAVAILABLE',
                                   f'DISK_ADMISSION_REFUSED: the admission seat did not judge ({reason}); needed={needed_bytes}; nothing was created')
    try:
        document = json.loads(result.stdout.decode('utf-8', 'replace'))
    except ValueError:
        raise DiskAdmissionRefused('DISK_OBSERVER_UNAVAILABLE',
                                   f'DISK_ADMISSION_REFUSED: the admission seat printed no JSON envelope (exit {result.rc}); needed={needed_bytes}; nothing was created') from None
    data = document.get('data') if isinstance(document, dict) else None
    line = data.get('line') if isinstance(data, dict) else None
    code = verdict_code(line) if isinstance(line, str) else None
    if code is None:
        raise DiskAdmissionRefused('DISK_OBSERVER_UNAVAILABLE',
                                   f'DISK_ADMISSION_REFUSED: the admission seat printed no typed verdict line (exit {result.rc}); needed={needed_bytes}; nothing was created')
    if code != 'ALLOWED':
        raise DiskAdmissionRefused(code, line)
    if result.rc != 0 or document.get('ok') is not True:
        raise DiskAdmissionRefused('DISK_OBSERVER_UNAVAILABLE',
                                   f'DISK_ADMISSION_REFUSED: the seat printed ALLOWED but did not admit (exit {result.rc}); {line}; nothing was created')

def seat_command(needed_bytes: int, environment: dict) -> list[str]:
    """The one seat that judges: this tree's own src/cli.ts when it ships one, else the installed kit.

    SEATFALLBACK1 (ompkit-774u.9.8): the tree's cli.ts wins *only when the tree ships it* — a source-less
    fixture or a deployed release has no src/cli.ts, so the installed kit (OMP_KIT_BIN, then `omp-kit` on
    PATH) judges instead, which is how the product's own heavy admission runs there. A tree that ships
    src/cli.ts keeps it even when it does not load: the seat never falls back silently to the installed kit,
    because seat_verdict refuses an answer that is not the parsed envelope. With neither, the caller refuses.
    """
    source_cli = Path(__file__).resolve().parent.parent / 'src' / 'cli.ts'
    if source_cli.is_file():
        return ['bun', 'run', '--no-env-file', '--config=/dev/null', str(source_cli)]
    binary = environment.get('OMP_KIT_BIN') or shutil.which('omp-kit', path=environment.get('PATH'))
    if binary and Path(binary).is_file():
        return [binary]
    raise DiskAdmissionRefused('DISK_OBSERVER_UNAVAILABLE',
                               f'DISK_ADMISSION_REFUSED: no kit seat to judge with (no src/cli.ts in this tree, no OMP_KIT_BIN, no omp-kit on PATH); needed={needed_bytes}; nothing was created')


# ADMITDEADLOCK1 (ompkit-dtykh): the paths whose change can only reduce or bound stored bytes. A bead
# labelled storage that touches nothing outside this list is admitted for its own export bytes, because
# refusing it deadlocks the system it protects - the fix that frees space cannot land while the floor
# refuses every write. Gate, admission and suite machinery are deliberately absent: a storage label must
# not self-admit a change to the rule that judges it.
RECLAIM_PATHS = (
    'scripts/writewatch.py',
    'scripts/writewatch-producers.json',
    'src/scratch.ts',
    'src/cache-retain.ts',
    'src/session-retain.ts',
    'src/ledger-retain.ts',
    'src/am-retain.ts',
    'src/omp-watch.ts',
    'src/fleet-watch.ts',
)
STORAGE_LABELS = ('storage', 'reclaim', 'disk')


def _reclaim_scope(labels: list, changed: list) -> dict:
    """The storage-label and reclaim-path half of the decision, without any capacity claim."""
    storage = any(str(label).strip().lower() in STORAGE_LABELS for label in labels)
    paths = sorted({str(path) for path in changed if str(path)})
    outside = [path for path in paths if path not in RECLAIM_PATHS]
    return {'storage': storage, 'paths': paths, 'outside': outside}


def backing_pool_from_plists(info: object, listing: object) -> frozenset[str] | None:
    """The physical store set behind a volume, from `diskutil info/apfs list -plist` data.

    An APFS volume's device ID is not an allocation pool: Data, VM and Preboot can be separate
    devices inside one container on one physical store. The container's `PhysicalStores` is the
    measured backing set. A non-APFS volume falls back to its parent whole disk or device ID.
    """
    if not isinstance(info, dict):
        return None
    container = info.get('APFSContainerReference')
    if isinstance(container, str) and container:
        if not isinstance(listing, dict):
            return None
        containers = listing.get('Containers')
        if not isinstance(containers, list):
            return None
        for entry in containers:
            if not isinstance(entry, dict) or entry.get('ContainerReference') != container:
                continue
            stores = entry.get('PhysicalStores')
            if not isinstance(stores, list):
                return None
            ids = frozenset(
                store['DeviceIdentifier']
                for store in stores
                if isinstance(store, dict) and isinstance(store.get('DeviceIdentifier'), str)
                and store['DeviceIdentifier']
            )
            return ids or None
        return None
    parent = info.get('ParentWholeDisk')
    if isinstance(parent, str) and parent:
        return frozenset({parent})
    ident = info.get('DeviceIdentifier')
    if isinstance(ident, str) and ident:
        return frozenset({ident})
    return None


def _diskutil_plist(args: list[str]) -> dict | None:
    if sys.platform != 'darwin' or shutil.which('diskutil') is None:
        return None
    try:
        result = run(['diskutil', *args], deadline_s=BACKING_POOL_DEADLINE_S, max_output_bytes=1 << 20)
    except (OSError, ValueError):
        return None
    if result.rc != 0 or result.truncated:
        return None
    try:
        value = plistlib.loads(result.stdout)
    except (plistlib.InvalidFileException, ValueError, TypeError):
        return None
    return value if isinstance(value, dict) else None


def backing_pool(path: Path) -> frozenset[str] | None:
    """The measured physical store set behind `path`, or None when it cannot be resolved."""
    info = _diskutil_plist(['info', '-plist', str(path)])
    if info is None:
        return None
    listing = _diskutil_plist(['apfs', 'list', '-plist']) if info.get('APFSContainerReference') else None
    return backing_pool_from_plists(info, listing)


def reclaim_export_decision(labels: list, changed: list, canonical_target: Path,
                            alternate_root: Path | None, export_bytes: int,
                            env: dict | None = None,
                            refusal_code: str = 'DISK_ADMISSION_REFUSED') -> dict:
    """Whether a refused canonical export may materialize on a named, physically distinct, admitted volume.

    ADMITDEADLOCK1 (REWORK): the reclaim route is not a floor bypass. It is considered only after the
    canonical volume refused with DISK_ADMISSION_REFUSED, and it succeeds only when the bead carries a
    storage label, the effective changed-path list is non-empty and entirely in RECLAIM_PATHS, the export
    size is positive, the caller names an absolute alternate directory, and that directory's measured
    backing pool is disjoint from the canonical target's (an unequal st_dev alone is not pool
    separation: separate APFS volumes can share one container's physical store). The alternate volume
    must also pass the same admit_expected_bytes rule for the export bytes. A zero export, a missing
    alternate, an observer failure, a same-device or same-pool path, an unresolvable backing pool, or an
    under-capacity alternate keeps the refusal. Never call this after DISK_OBSERVER_UNAVAILABLE.
    """
    if refusal_code != 'DISK_ADMISSION_REFUSED':
        return {'admitted': False, 'route': None, 'refusal': refusal_code,
                'line': ('ADMITDEADLOCK1: only a DISK_ADMISSION_REFUSED capacity refusal may consider the '
                         f'alternate volume; {refusal_code} is not a capacity fact and the floor still refuses')}
    scope = _reclaim_scope(labels, changed)
    if not scope['storage']:
        return {'admitted': False, 'route': None,
                'line': ('DISK_ADMISSION_REFUSED: below the floor only a reclaim change may export, and only to '
                         'an explicitly named physically distinct admitted volume (OMP_KIT_EXPORT_ROOT). The '
                         'remote suite is NOT an escape: full-suite-remote.py packs a local archive through this '
                         'same rule before it uploads, so it refuses at the same free bytes')}
    if not scope['paths']:
        return {'admitted': False, 'route': None,
                'line': 'ADMITDEADLOCK1: storage label but no changed path was supplied; the floor still refuses'}
    if scope['outside']:
        return {'admitted': False, 'route': None, 'outside': scope['outside'],
                'line': ('ADMITDEADLOCK1: storage label but the change touches paths outside the reclaim list '
                         f'({", ".join(scope["outside"][:5])}); the floor still refuses')}
    if max(0, int(export_bytes)) == 0:
        return {'admitted': False, 'route': None, 'zero': {'bytes': export_bytes},
                'line': 'ADMITDEADLOCK1: no positive export size; the floor still refuses'}
    if alternate_root is None:
        return {'admitted': False, 'route': None, 'scope': scope,
                'line': ('ADMITDEADLOCK1: reclaim change but no alternate export root was named; set '
                         'OMP_KIT_EXPORT_ROOT to a physically distinct admitted volume')}
    alternate = Path(alternate_root)
    if not alternate.is_absolute() or not alternate.is_dir():
        return {'admitted': False, 'route': None,
                'line': 'ADMITDEADLOCK1: alternate export root is not an absolute existing directory'}
    try:
        canonical_dev = os.stat(canonical_target).st_dev
        alternate_dev = os.stat(alternate).st_dev
    except OSError as error:
        return {'admitted': False, 'route': None,
                'line': f'ADMITDEADLOCK1: export volume identity is unreadable ({error}); the floor still refuses'}
    if canonical_dev == alternate_dev:
        return {'admitted': False, 'route': None,
                'line': 'ADMITDEADLOCK1: alternate export root is on the canonical device; the floor still refuses'}
    canonical_pool = backing_pool(Path(canonical_target))
    alternate_pool = backing_pool(alternate)
    if canonical_pool is None or alternate_pool is None:
        return {'admitted': False, 'route': None,
                'line': ('ADMITDEADLOCK1: backing pool is unresolvable for the canonical or alternate volume; '
                         'the floor still refuses')}
    if canonical_pool & alternate_pool:
        return {'admitted': False, 'route': None,
                'pool': sorted(canonical_pool & alternate_pool),
                'line': (f'ADMITDEADLOCK1: alternate export root shares the canonical backing pool '
                         f'({", ".join(sorted(canonical_pool & alternate_pool))}); the floor still refuses')}
    try:
        admit_expected_bytes(alternate, max(0, int(export_bytes)), env)
    except DiskAdmissionRefused as error:
        return {'admitted': False, 'route': None,
                'line': f'ADMITDEADLOCK1: alternate export volume refused the export: {error.line}'}
    return {'admitted': True, 'route': 'alternate', 'root': str(alternate),
            'bytes': max(0, int(export_bytes)),
            'line': (f'ADMITDEADLOCK1: reclaim export admitted on physically distinct alternate volume '
                     f'{alternate} for {max(0, int(export_bytes))} bytes')}


def admit_expected_bytes(target: Path, needed_bytes: int, env: dict | None = None) -> None:
    """Raise DiskAdmissionRefused unless the shared rule admits `needed_bytes` on target's volume."""
    environment = dict(os.environ if env is None else env)
    command = seat_command(needed_bytes, environment)
    try:
        result = run([*command, 'disk-admit', '--bytes', str(needed_bytes), '--path', str(target), '--json'],
                     deadline_s=SEAT_DEADLINE_S, max_output_bytes=64 << 10,
                     cwd=str(target) if Path(target).is_dir() else None, env=environment)
    except (OSError, ValueError) as error:
        # kitlib_run raises OSError for a missing executable and ValueError/TypeError for a bad bound.
        raise DiskAdmissionRefused('DISK_OBSERVER_UNAVAILABLE',
                                   f'DISK_ADMISSION_REFUSED: the admission seat could not start ({error}); needed={needed_bytes}; nothing was created') from error
    seat_verdict(result, needed_bytes)
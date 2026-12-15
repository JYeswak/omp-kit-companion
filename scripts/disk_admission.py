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
import shutil
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from kitlib_run import run  # noqa: E402

SEAT_DEADLINE_S = 60
GIT_DEADLINE_S = 30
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


def tracked_tree_bytes(repo: Path, commit: str) -> int | None:
    """Blob bytes of the commit's tracked tree; None when the listing cannot be read whole."""
    result = run(['git', '-C', str(repo), 'ls-tree', '-r', '-l', '-z', commit],
                 deadline_s=GIT_DEADLINE_S, max_output_bytes=GIT_LIST_BYTES)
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


# ADMITDEADLOCK1 (ompkit-dtykh): the paths whose change can only reduce storage. A bead labelled `storage`
# that touches nothing outside this list is admitted for its own export bytes, because refusing it deadlocks
# the system it protects - the fix that frees space cannot land while the floor refuses every write.
RECLAIM_PATHS = (
    'scripts/writewatch.py',
    'scripts/writewatch-producers.json',
    'scripts/scratch.ts',
    'scripts/cc/ccretain.py',
    'scripts/cc/cc_retain_job_selftest.py',
    'scripts/cc/cclib.py',
    'scripts/suite-lease.sh',
    'src/scratch.ts',
    'src/disk-admission.ts',
    'src/heavy.ts',
    'scripts/full-suite-verdict-store.py',
    'scripts/disk_admission.py',
    'scripts/commit-preflight.py',
)
STORAGE_LABELS = ('storage', 'reclaim', 'disk')


def reclaim_decision(labels: list, changed: list, export_bytes: int) -> dict:
    """Whether a refused admission may proceed for a reclaim change, and what to say either way.

    ADMITDEADLOCK1: `admitted` is true only when the bead carries a storage label AND every changed path is
    in RECLAIM_PATHS AND the export needs no more than its own bytes. Everything else keeps the refusal and
    gets the two routes that would be accepted, named.
    """
    storage = any(str(label).strip().lower() in STORAGE_LABELS for label in labels)
    outside = sorted({str(path) for path in changed if str(path) not in RECLAIM_PATHS})
    if storage and not outside:
        return {'admitted': True, 'route': 'reclaim', 'bytes': max(0, int(export_bytes)),
                'line': (f'ADMITDEADLOCK1: reclaim admission - storage-labelled bead touching only reclaim paths; '
                         f'admitted for its own export bytes ({max(0, int(export_bytes))})')}
    if storage and outside:
        return {'admitted': False, 'route': None, 'outside': outside,
                'line': ('ADMITDEADLOCK1: storage label but the change touches paths outside the reclaim list '
                         f'({", ".join(outside[:5])}); the floor still refuses')}
    return {'admitted': False, 'route': None,
            'line': ('DISK_ADMISSION_REFUSED: below the floor only a reclaim change is admitted - label the bead '
                     'storage and keep the change inside the reclaim path list. The remote suite is NOT an escape: '
                     'full-suite-remote.py packs a local archive through this same rule before it uploads, so it '
                     'refuses at the same free bytes. An operator floor override (OMP_KIT_DISK_FLOOR_PCT) is the '
                     'only other route until that producer streams its archive instead of packing it')}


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
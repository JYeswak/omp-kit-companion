#!/usr/bin/env python3
"""kitlib tmp: the kit's one owned-temp-dir primitive for Python (ompkit-41l85, KITLIB-TMP v1).

J-2026-10-22-06: 77,299 leaked temp dirs (88 GB) came from kit tests and
scripts that made a temp dir and never removed it, or removed it only on a
normal exit. ``owned_tmp()`` is the Python third of a three-language contract;
``src/kitlib/tmp.ts`` and ``scripts/kitlib-tmp.sh`` are the other two, and all
three pass the one conformance corpus ``tests/fixtures/kitlib-tmp/corpus.json``
(``tests/scripts/kitlib_tmp_test.py``, ``tests/cli/kitlib-tmp.test.ts``).

The dir is ``<root>/<label>.<pid>.<6 random [a-z0-9]>``, mode 0700; ``root``
defaults to ``tempfile.gettempdir()`` (which honours TMPDIR) and must already
exist. Labels match ``^[a-z0-9][a-z0-9-]{0,47}$``. The dir holds a ``.owner``
(mode 0600) in the key=value owner-record form ``src/scratch.ts``
``parseOwnerFile`` accepts: ``pid``, ``label``, ``repo`` (the working
directory), ``created`` (ISO time) and, when given, ``bead`` -- the
identity-free field set, so no ``ps`` spawn per dir (see src/kitlib/tmp.ts).

``cleanup()`` removes the tree and is a no-op the second time. If removal
fails (a 0555 dir inside, as installs make ``releases/<v>``), every real dir
inside the owned dir is given owner rwx (symlinks are never followed) and
removal is retried once; ``cleanup()`` raises if that fails too, the registry
hooks never raise. Use it as a
context manager (``with owned_tmp("x") as d:``, ``d`` the path string) or call
``cleanup()``. A per-process registry removes every live dir at ``atexit`` and
on SIGHUP, SIGINT and SIGTERM; after a signal's cleanup the previous Python
handler runs if there was one (SIGINT's default raises KeyboardInterrupt),
otherwise the default action is restored and the signal re-sent, so the
process still dies with it. A signal whose handler was SIG_IGN is left
ignored. Handlers can only be installed from the main thread: a dir made from
another thread before the main thread makes one relies on ``atexit``. A forked
child never removes its parent's dirs. SIGKILL cannot be caught: the dir
survives with its ``.owner``, which is what the reaper reads. A temp FILE goes
inside an owned dir; there is no separate file API.

``auto_cleanup=False`` (ompkit-b3zgu) is for a dir that must outlive the
process: it makes the same dir and ``.owner`` but never enters the registry,
so no atexit or signal hook touches it (none is installed for it);
``cleanup()`` still removes it on demand, and after a crash the scratch
reaper reads its ``.owner`` (dead pid, no open fds) like any other.

Shipped beside ``pysafe.py``; consume it the way ``pysafe.py`` documents
(released artifact, never a companion checkout path).
"""
from __future__ import annotations

import atexit
import datetime
import os
import re
import secrets
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import threading
from typing import Dict, Optional

LABEL_PATTERN = re.compile(r"[a-z0-9][a-z0-9-]{0,47}")
# Same accept set as the owner parser's ``bead`` field (src/scratch.ts AGENT_PATTERN).
_BEAD_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
_SUFFIX_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789"
_CREATE_ATTEMPTS = 16
_HOOKED_SIGNALS = (signal.SIGHUP, signal.SIGINT, signal.SIGTERM)

# NFSSCRATCH1 (ompkit-9l7v4): a scratch dir on a network mount turns a fixture's directory
# copy into ENOTSUP before any assertion - Node labels that errno "operation not supported on
# socket", which reads like a socket bug and is not one. Measured 2026-12-09: every ovnfs
# checkout is an NFS client, and 12 land tests plus 125 aborts came from `cpSync` into a
# scratch dir under the mount. A caller that names such a root gets a local-disk root instead,
# and the basis is recorded on the object so a run can say which disk it used.
_NON_LOCAL_FS = frozenset({"nfs", "smbfs", "afpfs", "webdav", "fuse", "fuse.sshfs"})
_mount_type_cache: Dict[str, str] = {}


def mount_type(path: str) -> str:
    """Filesystem type at ``path``; "unknown" if it cannot be read.

    Read from the kernel, not from ``df``: a child ``df`` returns empty stdout under a captured
    pipe on this host (measured 2026-12-09, both CPython and bun), while the same command prints
    normally in an interactive shell - so the probe would have called an NFS mount "unknown" and
    left scratch on it. Darwin reads ``statfs.f_fstypename``; Linux reads the longest mount point
    in ``/proc/mounts`` that prefixes the path.
    """
    target = os.path.realpath(path)
    cached = _mount_type_cache.get(target)
    if cached is not None:
        return cached
    kind = "unknown"
    if sys.platform == "darwin":
        kind = _darwin_fs_type(target)
    elif os.path.exists("/proc/mounts"):
        kind = _linux_fs_type(target)
    _mount_type_cache[target] = kind
    return kind


def _darwin_fs_type(target: str) -> str:
    try:
        import ctypes
        import ctypes.util

        class _Statfs(ctypes.Structure):
            _fields_ = [
                ("f_bsize", ctypes.c_uint32),
                ("f_iosize", ctypes.c_int32),
                ("f_blocks", ctypes.c_uint64),
                ("f_bfree", ctypes.c_uint64),
                ("f_bavail", ctypes.c_uint64),
                ("f_files", ctypes.c_uint64),
                ("f_ffree", ctypes.c_uint64),
                ("f_fsid", ctypes.c_int32 * 2),
                ("f_owner", ctypes.c_uint32),
                ("f_type", ctypes.c_uint32),
                ("f_flags", ctypes.c_uint32),
                ("f_fssubtype", ctypes.c_uint32),
                ("f_fstypename", ctypes.c_char * 16),
                ("f_mntonname", ctypes.c_char * 1024),
                ("f_mntfromname", ctypes.c_char * 1024),
            ]

        libc = ctypes.CDLL(ctypes.util.find_library("c") or "/usr/lib/libSystem.B.dylib", use_errno=True)
        info = _Statfs()
        if libc.statfs(target.encode(), ctypes.byref(info)) != 0:
            return "unknown"
        return info.f_fstypename.decode("utf-8", "replace") or "unknown"
    except (OSError, AttributeError, ImportError):
        return "unknown"


def _linux_fs_type(target: str) -> str:
    best = ("", "unknown")
    try:
        with open("/proc/mounts", "r", encoding="utf-8", errors="replace") as handle:
            for line in handle:
                fields = line.split()
                if len(fields) < 3:
                    continue
                point = fields[1].replace("\\040", " ")
                if (target == point or target.startswith(point.rstrip("/") + "/")) and len(point) > len(best[0]):
                    best = (point, fields[2])
    except OSError:
        return "unknown"
    return best[1]


def local_scratch_root(preferred: str) -> "tuple[str, str]":
    """``(root, basis)``: ``preferred`` when it is on a local disk, else a local fallback."""
    kind = mount_type(preferred)
    if kind not in _NON_LOCAL_FS:
        return preferred, "preferred=" + kind
    for candidate in (tempfile.gettempdir(), "/tmp", "/var/tmp"):
        if not os.path.isdir(candidate):
            continue
        other = mount_type(candidate)
        if other not in _NON_LOCAL_FS:
            return candidate, f"moved-off-{kind}={other}:{candidate}"
    return preferred, f"no-local-root={kind}"

# Reentrant: the signal handler runs on the main thread and may interrupt a block that already holds it.
_lock = threading.RLock()
_live: Dict[str, int] = {}  # path -> creating pid
_atexit_installed = False
_signals_installed = False
_previous: Dict[int, object] = {}


def _make_dirs_writable(path: str) -> None:
    """Give the owner rwx on ``path`` and every real dir under it; symlinks are never followed or changed."""
    try:
        top = os.lstat(path)
    except FileNotFoundError:
        return
    if not stat.S_ISDIR(top.st_mode):
        return
    os.chmod(path, stat.S_IMODE(top.st_mode) | 0o700)
    for parent, dirnames, _files in os.walk(path, followlinks=False):
        for name in dirnames:
            child = os.path.join(parent, name)
            info = os.lstat(child)
            if stat.S_ISDIR(info.st_mode):
                os.chmod(child, stat.S_IMODE(info.st_mode) | 0o700)


def _remove_tree(path: str) -> None:
    """Remove the tree at ``path``. A tree holding a non-writable dir (an install's 0555 ``releases/<v>``)
    cannot be emptied, so on failure every dir inside is made owner-writable and removal is tried once more."""
    try:
        shutil.rmtree(path)
    except FileNotFoundError:
        return
    except OSError:
        _make_dirs_writable(path)
        try:
            shutil.rmtree(path)
        except FileNotFoundError:
            return


def cleanup_all_owned_tmp() -> None:
    """Remove every dir this process's ``owned_tmp()`` calls still own; best effort, one failure never stops the rest."""
    with _lock:
        mine = [path for path, pid in list(_live.items()) if pid == os.getpid()]
    for path in mine:
        try:
            _remove_tree(path)
        except OSError:
            continue  # left with its .owner for the reaper
        with _lock:
            _live.pop(path, None)


def _on_signal(signum: int, frame) -> None:
    cleanup_all_owned_tmp()
    previous = _previous.get(signum)
    if callable(previous):
        previous(signum, frame)
        return
    signal.signal(signum, signal.SIG_DFL)
    os.kill(os.getpid(), signum)


def _install_hooks() -> None:
    global _atexit_installed, _signals_installed
    if not _atexit_installed:
        atexit.register(cleanup_all_owned_tmp)
        _atexit_installed = True
    if _signals_installed or threading.current_thread() is not threading.main_thread():
        return
    for signum in _HOOKED_SIGNALS:
        previous = signal.getsignal(signum)
        if previous == signal.SIG_IGN:
            continue
        _previous[signum] = previous
        signal.signal(signum, _on_signal)
    _signals_installed = True



_OWNER_PS_ENV = {'LC_ALL': 'C', 'PATH': '/usr/bin:/bin'}
_OWNER_PS_TIMEOUT_S = 10.0


def _process_start(pid: int) -> Optional[str]:
    """Whitespace-collapsed ``ps -o lstart=`` for ``pid`` (the kitlib_proc incarnation key), or None.

    PREFLIGHTLEAK1: the six-field owner record needs a start time, because a bare pid cannot be told
    apart from a later process that reused it (``src/scratch.ts`` ``assessOwnerRemoval``). A pid with
    no readable start still writes the legacy four-field set, never a half-written one.
    """
    if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 1:
        return None
    try:
        proc = subprocess.Popen(['ps', '-o', 'lstart=', '-p', str(pid)],
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, env=_OWNER_PS_ENV, close_fds=True)
    except OSError:
        return None
    try:
        out, _ = proc.communicate(timeout=_OWNER_PS_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        proc.kill()
        try:
            proc.communicate(timeout=_OWNER_PS_TIMEOUT_S)
        except subprocess.TimeoutExpired:
            pass
        return None
    return ' '.join(out.decode('utf-8', 'replace').split()) or None


# The start of THIS process, probed once (one ``ps`` spawn per run, not per owned dir).
_OWN_START: Dict[int, Optional[str]] = {}


def _own_start(pid: int) -> Optional[str]:
    """This process's recorded start; a forked child reuses the parent's entry only for the parent's pid."""
    if pid not in _OWN_START:
        _OWN_START[pid] = _process_start(pid)
    return _OWN_START[pid]


def _owner_repo() -> str:
    try:
        cwd = os.getcwd()
    except OSError:
        return "/"
    return "/" if any(ch in cwd for ch in "\t\r\n") else cwd


def _is_empty(path: str) -> bool:
    """No entry but the owner record: the directory is still occupied until it is retired.

    PREFLIGHTLEAK1: a removal that could not delete the record (an NFS ``.nfs*`` silly-rename, a busy
    entry) is a leak like any other, so the dir stays registered and every later ``owned_tmp()`` retries
    it at exit and on HUP/INT/TERM instead of forgetting it.
    """
    try:
        return os.listdir(path) in ([], ['.owner'])
    except FileNotFoundError:
        return True


class OwnedTmp:
    """One owned dir: ``.path`` and an idempotent ``.cleanup()``; a context manager yielding the path."""

    def __init__(self, path: str) -> None:
        self.path = path

    def cleanup(self) -> None:
        """Remove the tree (a no-op once gone); raises ``OSError`` if it still cannot be removed."""
        _remove_tree(self.path)
        if _is_empty(self.path):
            with _lock:
                _live.pop(self.path, None)

    def __enter__(self) -> str:
        return self.path

    def __exit__(self, *exc) -> None:
        self.cleanup()


def owned_tmp(label: str, root: Optional[str] = None, bead: Optional[str] = None,
              auto_cleanup: bool = True, *, owner_repo: Optional[str] = None) -> OwnedTmp:
    """Allocate owned scratch, optionally naming a canonical existing repo instead of the creator cwd."""
    if not isinstance(label, str) or LABEL_PATTERN.fullmatch(label) is None:
        raise ValueError(f"kitlib tmp: label {label!r} is invalid; want ^[a-z0-9][a-z0-9-]{{0,47}}$")
    if bead is not None and (not isinstance(bead, str) or _BEAD_PATTERN.fullmatch(bead) is None):
        raise ValueError(f"kitlib tmp: bead {bead!r} is invalid; want 1-64 chars of A-Za-z0-9._-")
    if any(ch in label for ch in "\t\r\n"):
        raise ValueError(f"kitlib tmp: label {label!r} cannot name a record")
    if owner_repo is not None and (
        not os.path.isabs(owner_repo) or any(ch in owner_repo for ch in "\t\r\n")
        or owner_repo != os.path.realpath(owner_repo) or not os.path.isdir(owner_repo)
    ):
        raise ValueError("kitlib tmp: owner_repo must be an absolute, canonical existing directory")
    if root is None:
        base = tempfile.gettempdir()
        basis = "default=tempfile.gettempdir()"
    else:
        # An explicit root is a promise: the dir is created exactly there. Callers that own a
        # network-mount hazard (the LOADGATE1 wave, a fixture's own default) resolve the root
        # with local_scratch_root() before calling, so nothing is silently relocated.
        base = root
        basis = "explicit"
    if not os.path.isdir(base):
        raise NotADirectoryError(f"kitlib tmp: root {base!r} is not a directory")
    if auto_cleanup:
        _install_hooks()
    pid = os.getpid()
    created = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
    repo = _owner_repo() if owner_repo is None else owner_repo
    argv0 = sys.executable
    start = _own_start(pid)
    if start:
        # The complete six-field set src/scratch.ts parseOwnerFile accepts, so the reaper reads the
        # owner's exact incarnation instead of calling the record unparseable.
        lines = [f"pid={pid}", f"process_start={start}", f"label={label}", f"repo={repo}",
                 f"created_at={created}", f"argv0={argv0}"]
    else:
        lines = [f"pid={pid}", f"label={label}", f"repo={repo}", f"created={created}"]
    if bead is not None:
        lines.append(f"bead={bead}")
    path = ""
    for attempt in range(_CREATE_ATTEMPTS):
        suffix = "".join(secrets.choice(_SUFFIX_ALPHABET) for _ in range(6))
        candidate = os.path.join(base, f"{label}.{pid}.{suffix}")
        try:
            os.mkdir(candidate, 0o700)
        except FileExistsError:
            if attempt + 1 >= _CREATE_ATTEMPTS:
                raise
            continue
        # NFSSCRATCHOWN1 (ompkit-ok8mp): two concurrent mkdir calls can both succeed on NFS/ovnfs,
        # so the exclusive .owner write is the one ownership claim. A refused claim leaves the live
        # owner's directory and bytes untouched and retries a fresh suffix.
        owner = os.path.join(candidate, ".owner")
        try:
            fd = os.open(owner, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            if attempt + 1 >= _CREATE_ATTEMPTS:
                raise
            continue
        except BaseException:
            try:
                os.rmdir(candidate)
            except OSError:
                pass
            raise
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write("\n".join(lines) + "\n")
            os.chmod(candidate, 0o700)
            os.chmod(owner, 0o600)
        except BaseException:
            OwnedTmp(candidate).cleanup()
            raise
        path = candidate
        break
    if auto_cleanup:
        with _lock:
            _live[path] = pid
    owned = OwnedTmp(path)
    owned.root_basis = basis
    return owned

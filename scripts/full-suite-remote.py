#!/usr/bin/env python3
"""SUITEREMOTE1 (ompkit-qsktr): run the full suite's Linux share on rch's Linux workers.

scripts/full-suite-verdict.sh drives it; nothing here decides a verdict. The workers are the enabled
rch workers tagged linux (``rch workers list --json``; FULL_SUITE_REMOTE_WORKERS="user@host ..." names
them instead), reached as the unprivileged suite user that scripts/suite-worker-setup.sh created, and
admitted only when READY.json in their selected test role carries this tree's exact pins and they
have the disk and memory a shard needs. FULL_SUITE_REMOTE_SSH names an ssh-compatible transport
(default ssh). FULL_SUITE_REMOTE_JOBS sets each worker's pool width (default: its cores minus one, at most 4).

Subcommands:
  pins     print the CI pins a worker must carry, as key=value words (--marker: READY.json's form).
  workers  print the enabled rch Linux workers.
  plan     probe the workers and split every non-local-required file across the admitted ones,
           longest first (timing hints only); exit 3 when no worker is configured, ready or reachable.
  run      ship the exact `git archive` of the commit plus its depth-1 commit object to every planned
           worker, run each shard with the candidate's own full-suite-verdict.sh --shard-files, and
           fetch and validate every shard's complete rows; exit 1 unless every shard is complete.
  merge    fold the validated shard rows into the verdict's rows and declared list and write the
           record's evidence.remote block.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import gzip
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import shlex
import stat
from shutil import copyfileobj
import sys
import tarfile
import time
from threading import Lock
from typing import Callable, Iterator, Literal, TypedDict

sys.path.insert(0, str(Path(__file__).resolve().parent))
from kitlib_run import DEFAULT_GRACE_S, RunResult, run  # noqa: E402
from kitlib_tmp import owned_tmp  # noqa: E402
import pysafe  # noqa: E402
from disk_admission import admit_expected_bytes, admission_target, tracked_tree_bytes  # noqa: E402

SCRIPTS = Path(__file__).resolve().parent
MAX_JSON_BYTES = 4 << 20
MAX_FETCH_BYTES = 256 << 20
SUITE_USER = "omp-suite"
READY_PATH = ".local/share/omp-kit/test-role/active/READY.json"
STORAGE_ROLE = "/opt/omp-kit-suite/storage"
STORAGE_COMMAND = (
    f'exec /usr/bin/python3 -B {STORAGE_ROLE}/suite-worker-lease.py'
    f' --authority {STORAGE_ROLE}/authority.json "$@"'
)
ROLE_KEYS = {
    "node": "node", "npm": "npm", "bun": "bun", "omp": "omp", "typescript": "ts",
    "typescript-language-server": "tsls", "br": "br", "python311": "python311",
    "uv": "uv", "regexploit": "regexploit", "rch": "rch", "shellcheck": "shellcheck",
}
ROLE_REFUSED = 25
READY_REFUSED = 26
# A shard needs its archive, per-file scratch and logs: measured peaks stay far below these floors.
MIN_FREE_KIB = 3 << 20
MIN_AVAILABLE_KIB = 1536 << 10
NO_WORKER = 3
PROBE_DEADLINE_S = 40
TRANSFER_DEADLINE_S = 300
SHARD_RECOVERY_S = 30
SHARD_MIN_WORKER_S = 10
SHARD_EXIT_GRACE_S = 2
PRIORITY_SECONDS = 3
PRIORITY_BYTES = 32 << 20
SSH_OPTIONS = ("-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15",
               "-o", "ServerAliveCountMax=8")
# Worker-side commands are fixed programs; every variable part is a positional argument.
# This same runtime check runs in the planning probe, under the shard lock, and for
# diagnostic inventory. Only the shipped fixed-env policy supplies the suite PATH.
ROLE_RUNTIME = r'''
import json, os, re, shutil, signal, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

pins = json.loads(sys.argv[1])
ready = Path.home() / sys.argv[2]
mode = sys.argv[3]
check = mode == "check"
enforce = check or mode == "check-role"
if check:
    marker = ",".join(f"{key}={pins[key]}" for key in sorted(pins)) + ",worker_tools=3"
    if not ready.parent.is_symlink() or ready.parent.resolve().name != pins["role_digest"]:
        print("active selector does not name this tree's exact test role", file=sys.stderr)
        sys.exit(26)
    try:
        with ready.open("rb") as handle:
            record = json.loads(handle.read(65537))
        valid = isinstance(record, dict) and record.get("pins") == marker
    except (OSError, ValueError):
        valid = False
    if not valid:
        print("not set up for this tree's CI pins (run scripts/suite-worker-setup.sh)", file=sys.stderr)
        sys.exit(26)

deadline = time.monotonic() + 30

# ROLEPROBESTATUS1: one shared thirty-second budget, but every failure keeps its own cause. Before this,
# a missing tool, a hung child, an exhausted budget, a nonzero exit and unparseable output all read as
# "missing or unverified", which is a false permanent-drift claim for a deadline that merely expired.
OK = "OK"
TIMEOUT = "TIMEOUT"
BUDGET_EXHAUSTED = "BUDGET_EXHAUSTED"
MISSING = "MISSING"
MALFORMED = "MALFORMED_OUTPUT"
PROBE_FAILED = "PROBE_FAILED"
WRONG_VERSION = "WRONG_VERSION"
SAMPLE_CHARS = 200

def sample(text):
    flat = " ".join((text or "").split())
    return repr(flat[:SAMPLE_CHARS] + ("..." if len(flat) > SAMPLE_CHARS else ""))

class Probe:
    __slots__ = ("status", "value", "detail")
    def __init__(self, status, value=None, detail=""):
        self.status, self.value, self.detail = status, value, detail

def output(command):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        return Probe(BUDGET_EXHAUSTED, detail="the shared thirty-second budget was gone before it could start")
    try:
        with subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, start_new_session=True) as child:
            try:
                value = child.communicate(timeout=remaining)[0]
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                return Probe(TIMEOUT, detail="killed at the shared thirty-second deadline")
    except FileNotFoundError:
        return Probe(MISSING, detail="not on the qualification PATH")
    except OSError as error:
        return Probe(PROBE_FAILED, detail=f"could not start ({error.__class__.__name__})")
    if child.returncode != 0:
        return Probe(PROBE_FAILED, detail=f"exit {child.returncode}")
    try:
        return Probe(OK, value.decode("utf-8").strip())
    except UnicodeError:
        return Probe(MALFORMED, detail="output is not UTF-8")

def role_path(command):
    return not check or shutil.which(command) == str(ready.parent / "bin" / command)

def version(command, prefix="", suffix=""):
    if not role_path(command):
        return Probe(MISSING, detail=f"{command} does not resolve to the role's exact bin")
    got = output([command, "--version"])
    if got.status != OK:
        return got
    match = re.fullmatch(re.escape(prefix) + r"([0-9]+\.[0-9]+\.[0-9]+)" + suffix, got.value or "")
    if not match:
        return Probe(MALFORMED, detail=f"output {sample(got.value)} is not {prefix}<major.minor.patch>{suffix}")
    return Probe(OK, match[1])

def require_version(name, key, actual):
    if actual.status == OK and actual.value == pins[key]:
        return
    status = WRONG_VERSION if actual.status == OK else actual.status
    observed = actual.value if actual.status == OK else actual.detail
    print(f"{name}: expected {pins[key]}, observed {observed} ({status})", file=sys.stderr)
    sys.exit(25)

def omp_version():
    return version("omp", "omp/")

if mode == "check-omp":
    require_version("omp", "omp", omp_version())
    sys.exit(0)


def regexploit():
    scanner = shutil.which("regexploit")
    if not role_path("regexploit") or not role_path("regexploit-js"):
        return Probe(MISSING, detail="regexploit or regexploit-js does not resolve to the role's exact bin")
    if not scanner:
        return Probe(MISSING, detail="regexploit is not on the qualification PATH")
    for command in ([scanner, "--help"], ["regexploit-js", "--help"]):
        got = output(command)
        if got.status != OK:
            return got
    # The resolved console script's sibling Python loads the provisioned venv, not
    # the system environment of a possibly symlinked python3.11.
    python = Path(scanner).resolve().with_name("python")
    got = output([str(python), "-I", "-c", 'from importlib.metadata import version; print(version("regexploit"))'])
    if got.status != OK:
        return got
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", got.value or ""):
        return Probe(MALFORMED, detail=f"metadata output {sample(got.value)} is not a version")
    return got

def shellcheck():
    got = output(["docker", "image", "inspect", pins["shellcheck"]])
    if got.status == OK:
        return Probe(OK, pins["shellcheck"])
    return Probe(got.status if got.status != OK else PROBE_FAILED, detail=got.detail or "docker image inspect failed")

tools = (
    ("node", "node", lambda: version("node", "v")),
    ("npm", "npm", lambda: version("npm")),
    ("bun", "bun", lambda: version("bun")),
    ("omp", "omp", omp_version),
    ("typescript", "ts", lambda: version("tsc", "Version ")),
    ("typescript-language-server", "tsls", lambda: version("typescript-language-server")),
    ("br", "br", lambda: version("br", "br ")),
    ("python311", "python311", lambda: version("python3.11", "Python ")),
    ("uv", "uv", lambda: version("uv", "uv ", r"(?: [^\n]*)?")),
    ("regexploit", "regexploit", regexploit),
    ("rch", "rch", lambda: version("rch", "rch ", r"(?: [^\n]*)?")),
    ("shellcheck", "shellcheck", shellcheck),
)
def qualification_probes():
    # Keep the two worker lanes. On the coordinator, start the regex probe chain
    # before npm and TypeScript can spend its deadline. All lanes share one
    # deadline and the caller still reports failures in the original tool order.
    with ThreadPoolExecutor(max_workers=1 if check else 4) as executor:
        omp = executor.submit(omp_version)
        if check:
            results = {key: read() for _, key, read in tools if key != "omp"}
        else:
            regex = executor.submit(regexploit)
            slow = {"npm", "ts", "tsls"}
            image = executor.submit(shellcheck)
            languages = executor.submit(lambda: {key: read() for _, key, read in tools if key in slow})
            other_lanes = slow | {"omp", "shellcheck", "regexploit"}
            results = {key: read() for _, key, read in tools if key not in other_lanes}
            results.update(languages.result())
            results["shellcheck"] = image.result()
            results["regexploit"] = regex.result()
        results["omp"] = omp.result()
    return results

proofs = qualification_probes() if enforce else None
observed = {}
for name, key, read in tools:
    actual = proofs[key] if proofs is not None else read()
    if enforce:
        require_version(name, key, actual)
    elif actual.status != OK:
        # ROLEPROBESTATUS1: the inventory keeps its exact shape (tool -> version string or null); the
        # typed cause goes beside it so an observe run can tell a timeout from a missing tool.
        print(f"{name}: observed {actual.detail} ({actual.status})", file=sys.stderr)
    observed[name] = actual.value if actual.status == OK else None
if check:
    for command in ("tsserver", "git", "gh", "bwrap"):
        if shutil.which(command) is None:
            print(f"{command}: observed nothing on the qualification PATH ({MISSING})", file=sys.stderr)
            sys.exit(25)
elif not enforce:
    print(json.dumps(observed, sort_keys=True))
'''
ROLE_SHELL = 'set -eu; eval "$1"; exec python3 -I -B -c "$2" "$3" "$4" "$5"'
ROLE_CALL = 'env -i HOME="$HOME" /bin/sh -c ' + shlex.quote(ROLE_SHELL) + ' ROLE_RUNTIME '
PROBE = ('set -eu; ' + ROLE_CALL + '"$2" "$3" "$4" "$1" check; '
         'echo "@@disk $(df -Pk "$HOME/work" | awk \'NR == 2 { print $4 }\')"; '
         'echo "@@mem $(awk \'$1 == "MemAvailable:" { print $2 }\' /proc/meminfo)"; echo "@@cpu $(nproc)"')
UPLOAD = ('set -eu; d="$HOME/work/$1"; mkdir "$d"; '
          'printf "%s\\n" "$2" >"$d/identity.next"; mv "$d/identity.next" "$d/identity"; '
          'tar -xf - -C "$d"; : >"$d/uploaded"')
# STARTED and FENCED_PRESTART are one-way and share the existing worker flock.
# Persist the transition before returning a receipt or running any test.
TRANSITION = (
    'import os, sys, time\n'
    'd, state, *deadline = sys.argv[1:]\n'
    'if deadline and time.monotonic_ns() >= int(deadline[0]):\n'
    '    raise SystemExit(24)\n'
    'p = os.path.join(d, "state")\n'
    'with open(p + ".next", "x") as f:\n'
    '    f.write(state + "\\n")\n'
    '    f.flush()\n'
    '    os.fsync(f.fileno())\n'
    'os.replace(p + ".next", p)\n'
    'fd = os.open(d, os.O_RDONLY)\n'
    'try:\n'
    '    os.fsync(fd)\n'
    'finally:\n'
    '    os.close(fd)\n'
)
ATTEMPT_CHECK = ('d="$HOME/work/$1"; [ -f "$d/identity" ] && [ "$(cat "$d/identity")" = "$2" ] || exit 23; ')
# SHARDWIREGIT1: the candidate tree is no longer shipped — a depth-1 Git bundle of the exact commit
# reconstructs `git archive` of it byte-for-byte — so the worker holds only the bundle. Materializing it
# re-goes through Git under the same single START boundary: prove the commit, prove the commit's tree,
# prove the bundle's wire ref carries that same tree, then archive exactly that commit (honoring export
# attributes and modes), and check the bytes against the digest the coordinator computed from its own
# archive. The ref binding matters: the bundle could carry the requested object under another name while
# its wire ref points elsewhere, and a SHA-only check would never notice. Any failure exits before
# STARTED, so no judge step starts.
# Arguments are $0=materialize, $1=run id, $2=commit, $3=tree, $4=archive digest.
MATERIALIZE = (
               'd="$HOME/work/$1"; root="$d/git"; '
               'git -C "$root" cat-file -e "$2^{commit}" >/dev/null 2>&1 || exit 23; '
               '[ "$(git -C "$root" rev-parse "$2^{tree}")" = "$3" ] || exit 23; '
               '[ "$(git -C "$root" rev-parse "refs/heads/wire^{tree}")" = "$3" ] || exit 23; '
               'git -C "$root" archive --format=tar -o "$d/a.tar" "$2" || exit 23; '
               'python3 -I -B -c ' + shlex.quote(
                   'import hashlib, sys\n'
                   'h = hashlib.sha256()\n'
                   'with open(sys.argv[1], "rb") as source:\n'
                   '    for chunk in iter(lambda: source.read(1 << 20), b""):\n'
                   '        h.update(chunk)\n'
                   'raise SystemExit(0 if h.hexdigest() == sys.argv[2] else 23)\n') + ' "$d/a.tar" "$4" || exit 23; '
               'tar -xf "$d/a.tar" -C "$d/a" || exit 23; '
               'rm -f "$d/a.tar"')
MATERIALIZE_CALL = 'sh -c ' + shlex.quote(MATERIALIZE) + ' materialize'
UNSTARTED = '[ ! -e "$d/state" ] && [ ! -e "$d/state.next" ] || exit 23; '
WRITE_STATE = "python3 -c " + shlex.quote(TRANSITION) + ' "$d" '
WORKER_CLOCK = "python3 -c " + shlex.quote("import time; print(time.monotonic_ns())")
START = ('set -eu; ' + ATTEMPT_CHECK + UNSTARTED + '[ -f "$d/uploaded" ]; '
         'clock=$(' + WORKER_CLOCK + '); [ "$6" -gt "$clock" ] || exit 24; '
         # Extract the shipped .git member into a new, explicitly named Git directory without a second copy.
         'mkdir "$d/a" "$d/judge" "$d/git"; tar -xzf "$d/git.tar.gz" -C "$d/git" --strip-components=1 .git; '
         # START holds $1=run id, $3=commit, $9=tree, $10=archive digest; the materialize program is handed
         # exactly those four values as its own $1..$4.
         + MATERIALIZE_CALL + ' "$1" "$3" "$9" "${10}" || exit 23; '
         'tar -xzf "$d/judge.tar.gz" -C "$d/judge"; '
         'policy=$(cat "$d/judge/scripts/fixed-env.sh") || exit 25; '
         'if ! ' + ROLE_CALL + '"$policy" ' + shlex.quote(ROLE_RUNTIME) + ' "$7" "$8" check; then exit 25; fi; '
         'clock=$(' + WORKER_CLOCK + '); remaining=$(( ($6 - clock) / 1000000000 )); '
         '[ "$remaining" -gt 0 ] || exit 24; '
         + WRITE_STATE + 'STARTED "$6"; '
         # SHARDWIREGIT1: --repo is the object store that proves the commit (the shipped bundle); the
         # materialized archive is supplied separately, so the judge never stages its own.
         'exec env FULL_SUITE_JOBS="$5" FULL_SUITE_TIMEOUT_SECS="$remaining" FULL_SUITE_SHARD_RUN_ID="$1" '
         'sh "$d/judge/scripts/full-suite-verdict.sh" --repo "$d/git" --commit "$3" --judge-role "$4" '
         '--archive-dir "$d/a" --shard-files "$d/files.list" --shard-out "$d/out"')
SHARD = ('set -eu; wait=$6; clock=$(' + WORKER_CLOCK + '); deadline=$(( clock + wait * 1000000000 )); '
         # SHARDWIREZIP1: "$10" is "$1" followed by the literal 0 in every POSIX shell; the archive digest
         # arrives as the tenth parameter and must be braced, or the worker compares the run id to itself.
         'set -- sh -c ' + shlex.quote(START) + ' suite-attempt "$1" "$2" "$3" "$4" "$5" "$deadline" "$7" "$8" "$9" "${10}"; '
         'if [ "${LC_ALL+x}" = x ]; then set -- "LC_ALL=$LC_ALL" "$@"; else set -- -u LC_ALL "$@"; fi; '
         'LC_ALL=C exec flock --verbose -w "$wait" "$HOME/work/.suite.lock" env "$@"')
FENCE_LOCKED = ('set -eu; ' + ATTEMPT_CHECK + UNSTARTED + '[ -f "$d/uploaded" ]; '
                + WRITE_STATE + 'FENCED_PRESTART; '
                'rm -f "$d/git.tar.gz" "$d/judge.tar.gz" "$d/files.list"; '
                'printf "FENCED_PRESTART %s %s\\n" "$1" "$2"')
FENCE = ('exec flock -w 2 "$HOME/work/.suite.lock" sh -c '
         + shlex.quote(FENCE_LOCKED) + ' suite-attempt "$@"')
FETCH = ('set -eu; ' + ATTEMPT_CHECK
         + '[ -f "$d/state" ] && [ "$(cat "$d/state")" = STARTED ] || exit 23; tar -cf - -C "$d" out')
CLEAN = 'rm -rf "$HOME/work/$1"'
STORAGE_CLEAN = ('exec flock -w 2 "$HOME/work/.suite.lock" sh -c '
                 + shlex.quote('set -eu; ' + ATTEMPT_CHECK + 'rm -rf "$d"') + ' suite-clean "$1" "$2"')
OUTPUT_LOCK = Lock()


def say(message: str) -> None:
    # A text stream can split print's message and newline; serialize all shard log writers.
    with OUTPUT_LOCK:
        print(f"FULL-SUITE: REMOTE: {message}", flush=True)


Phase = Literal["archive_pack", "storage_offer", "payload_pack", "upload", "execute", "fetch", "validate"]
PhaseStatus = Literal["OK", "ERROR", "TIMEOUT", "START_UNKNOWN"]


class PhaseDetails(TypedDict, total=False):
    archive_bytes: int
    archive_sha256: str
    wire_bytes: int
    git_bytes: int
    judge_bytes: int
    payload_bytes: int
    stdout_bytes: int
    deadline_s: int
    worker_deadline_s: int
    storage_outcome: str
    requested_bytes: int
    rc: int | None
    timed_out: bool
    truncated: bool
    worker_lock_wait_us: int
    worker_wall_ms: int
    log_sha256: str


class PhaseReceipt(PhaseDetails):
    version: Literal[1]
    phase: Phase
    status: PhaseStatus
    worker: str | None
    started_ms: int
    finished_ms: int
    elapsed_ms: int


class PhaseLog:
    """Coordinator-local timings over the existing wire; they cannot resolve a worker lock or start."""

    def __init__(self, plan: dict, plan_sha256: str, run_id: str, started_ns: int):
        self.identity = {"run_id": run_id, "tree": plan["tree"], "commit": plan["commit"],
                         "role": plan["role"], "checks": plan["checks"], "plan_sha256": plan_sha256}
        self.started_ns = started_ns

    @contextmanager
    def measure(self, phase: Phase, worker: str | None = None) -> Iterator[PhaseReceipt]:
        started = time.monotonic_ns()
        row: PhaseReceipt = {"version": 1, "phase": phase, "worker": worker,
                             "status": "START_UNKNOWN" if phase == "execute" else "ERROR",
                             "started_ms": (started - self.started_ns) // 1_000_000,
                             "finished_ms": 0, "elapsed_ms": 0}
        try:
            yield row
        finally:
            row["finished_ms"] = (time.monotonic_ns() - self.started_ns) // 1_000_000
            row["elapsed_ms"] = row["finished_ms"] - row["started_ms"]
            say("SHARDPHASE1 " + json.dumps({**self.identity, **row}, sort_keys=True))


def record_rpc(row: PhaseReceipt, result: RunResult, *, reject_truncated: bool = False) -> None:
    row.update(rc=result.rc, timed_out=result.timed_out, truncated=result.truncated, stdout_bytes=len(result.stdout))
    if result.rc == 0 and not result.timed_out and not (reject_truncated and result.truncated):
        row["status"] = "OK"
    elif result.timed_out and row["phase"] != "execute":
        row["status"] = "TIMEOUT"


def read_text(path: Path, limit: int = MAX_JSON_BYTES) -> str:
    with path.open("rb") as handle:
        data = handle.read(limit + 1)
    if len(data) > limit:
        raise ValueError(f"{path} exceeds {limit} bytes")
    return data.decode("utf-8")


def load_module(name: str, filename: str):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / filename)
    if spec is None or spec.loader is None:
        raise ValueError(f"{filename} cannot be loaded")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def ci_pins(root: Path) -> dict[str, str]:
    """Read the test role once; OMP compatibility is a separate authority."""
    role_text = read_text(root / "scripts" / "test-role.json")

    def unique(pairs):
        obj = {}
        for key, value in pairs:
            if key in obj:
                raise ValueError(f"test-role.json repeats {key!r}")
            obj[key] = value
        return obj

    doc = json.loads(role_text, object_pairs_hook=unique)
    if not isinstance(doc, dict) or doc.keys() != {"test_role", "tools"}:
        raise ValueError("test-role.json must contain exactly test_role and tools")
    role, tools = doc["test_role"], doc["tools"]
    if (not isinstance(role, dict) or role.keys() != {"schema_version", "node_sha256"}
            or type(role["schema_version"]) is not int or role["schema_version"] != 1):
        raise ValueError("test-role.json has an unsupported test_role schema")
    hashes = role["node_sha256"]
    if (not isinstance(hashes, dict) or hashes.keys() != {"darwin-arm64", "linux-x64"}
            or not all(isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value)
                       for value in hashes.values())):
        raise ValueError("test-role.json needs SHA-256 for both supported Node archives")
    if not isinstance(tools, dict) or tools.keys() != ROLE_KEYS.keys():
        raise ValueError("test-role.json must name exactly the required tools")
    pins = {}
    for tool, key in ROLE_KEYS.items():
        entry = tools[tool]
        pattern = r"koalaman/shellcheck:v[0-9]+\.[0-9]+\.[0-9]+" if key == "shellcheck" else r"[0-9]+\.[0-9]+\.[0-9]+"
        if (not isinstance(entry, dict) or entry.keys() != {"version", "receipt"}
                or not isinstance(entry["version"], str) or not re.fullmatch(pattern, entry["version"])
                or not isinstance(entry["receipt"], str) or not entry["receipt"].strip()):
            raise ValueError(f"test-role.json has an invalid pin or receipt for {tool}")
        pins[key] = entry["version"]
    return {**pins, "node_sha256": hashes["linux-x64"],
            "role_digest": hashlib.sha256(role_text.encode("utf-8")).hexdigest()}


def pins_marker(pins: dict[str, str]) -> str:
    """The canonical CI pins record emitted by `pins --marker`."""
    return ",".join(f"{key}={pins[key]}" for key in sorted(pins))


def rch_workers(*, require_explicit_user: bool = False) -> list[dict[str, str]]:
    """Enabled rch workers tagged linux, from rch's own listing (the one inventory)."""
    result = run(["rch", "workers", "list", "--json"], deadline_s=30, max_output_bytes=MAX_JSON_BYTES)
    if result.rc != 0 or result.timed_out or result.truncated:
        raise ValueError("rch workers list --json failed")
    listing = json.loads(result.stdout.decode("utf-8"))
    workers = []
    for row in listing.get("data", {}).get("workers", []):
        tags = row.get("tags") or []
        if "linux" in tags and isinstance(row.get("host"), str) and isinstance(row.get("id"), str):
            user = row.get("user")
            if require_explicit_user and user != "root":
                continue
            workers.append({"id": row["id"], "host": row["host"], "user": str(user or "root")})
    return workers


def suite_targets() -> tuple[list[str], str]:
    """The suite user's ssh targets and where they came from; empty when nothing is configured."""
    named = os.environ.get("FULL_SUITE_REMOTE_WORKERS", "").split()
    if named:
        return named, "FULL_SUITE_REMOTE_WORKERS"
    try:
        workers = rch_workers()
    except FileNotFoundError:
        return [], "no rch on PATH and FULL_SUITE_REMOTE_WORKERS is unset"
    except (OSError, ValueError, UnicodeError) as error:
        return [], f"rch workers list failed ({error})"
    if not workers:
        return [], "rch lists no enabled Linux worker"
    return [f"{SUITE_USER}@{worker['host']}" for worker in workers], "rch workers list"


def remote(target: str, program: str, *args: str, deadline_s: float, stdin: bytes | None = None,
           max_output_bytes: int = 1 << 20, on_output: Callable[[str, bytes], object] | None = None):
    """Run one fixed worker program with positional arguments over the configured ssh transport."""
    transport = os.environ.get("FULL_SUITE_REMOTE_SSH") or "ssh"
    command = " ".join(shlex.quote(word) for word in ("sh", "-c", program, "full-suite-remote", *args))
    return run([transport, *SSH_OPTIONS, target, command], deadline_s=deadline_s, stdin=stdin,
               max_output_bytes=max_output_bytes, on_output=on_output)


def default_pool_width(cpus: int) -> int:
    """SUITELOAD1 (ompkit-1ra0d.122): one core stays free for the worker's own load, at most 4 slots."""
    return max(1, min(4, cpus - 1))


def probe(target: str, policy: str, pins_json: str) -> tuple[str, int, str, bool]:
    """Return worker, slots, refusal reason, and whether refusal permits ordinary local fallback."""
    try:
        result = remote(target, PROBE, READY_PATH, policy, ROLE_RUNTIME, pins_json, deadline_s=PROBE_DEADLINE_S)
    except OSError as error:
        return target, 0, f"transport failed ({error})", True
    if result.timed_out or result.truncated:
        return target, 0, "probe did not complete", False
    detail = result.stderr.decode("utf-8", "replace").strip()[-300:]
    if result.rc == READY_REFUSED:
        return target, 0, detail or "not set up for this tree's CI pins", False
    if result.rc == ROLE_REFUSED:
        return target, 0, f"test-role mismatch ({detail})", False
    if result.rc == 255:
        return target, 0, f"unreachable (rc={result.rc}: {detail})", True
    if result.rc != 0:
        return target, 0, f"probe failed (rc={result.rc}: {detail})", False
    text = result.stdout.decode("utf-8", "replace")
    facts = dict(line[2:].split(" ", 1) for line in text.splitlines() if line.startswith("@@") and " " in line)
    try:
        free_kib, available_kib, cpus = int(facts["disk"]), int(facts["mem"]), int(facts["cpu"])
    except (KeyError, ValueError):
        return target, 0, "probe output is incomplete", False
    if free_kib < MIN_FREE_KIB:
        return target, 0, f"only {free_kib >> 20} GiB free in the work root", True
    if available_kib < MIN_AVAILABLE_KIB:
        return target, 0, f"only {available_kib >> 10} MiB memory available (rch builds share these workers)", True
    jobs = os.environ.get("FULL_SUITE_REMOTE_JOBS", "")
    width = int(jobs) if jobs.isdigit() and int(jobs) > 0 else default_pool_width(cpus)
    return target, width, "", False


def timing_hints(cache_dir: Path, selected: list[str]) -> dict[str, float]:
    """Fill only missing selected hints: Linux timings first, then newest prior records."""
    missing = set(selected)
    if not missing:
        return {}
    hints: dict[str, float] = {}
    table = cache_dir / "timings" / "remote-linux.json"
    try:
        files = json.loads(read_text(table)).get("files", {})
        for path, ms in files.items():
            if isinstance(ms, (int, float)):
                seconds = ms / 1000
                if path in missing:
                    hints[path] = seconds
    except (OSError, ValueError, AttributeError):
        pass
    missing.difference_update(hints)
    if not missing:
        return hints
    for entry in sorted(cache_dir.glob("*.json"), key=lambda path: path.stat().st_mtime, reverse=True):
        try:
            data = json.loads(read_text(entry, 8 << 20))
            rows = data.get("evidence", {}).get("files", []) if isinstance(data, dict) else []
            for row in rows:
                # Only a row that came from a remote worker may hint Linux timings. A local row (or one with
                # no worker at all) measures this machine, and reading it as Linux work moved a 4000 ms
                # worker-null record in as 4 s of remote time and changed placement. The type check matters:
                # an untyped worker is not an identity either. The division stays exactly once.
                worker = row.get("worker")
                if not (isinstance(worker, str) and worker.strip()):
                    continue
                path, seconds = row["path"], row["elapsed_ms"] / 1000
                if path in missing:
                    hints[path] = seconds
                    missing.remove(path)
                    if not missing:
                        return hints
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            continue
    return hints


def assign(files: list[str], widths: dict[str, int], hints: dict[str, float]) -> dict[str, list[str]]:
    """Longest processing time first onto the worker with the least load per pool slot. Unknown files go
    first at the longest known estimate among the selected files."""
    longest = max((hints[path] for path in files if path in hints), default=60.0)
    ordered = sorted(files, key=lambda path: (path in hints, -hints.get(path, longest), path))
    load = {target: 0.0 for target in widths}
    shards: dict[str, list[str]] = {target: [] for target in widths}
    for path in ordered:
        target = min(load, key=lambda name: (load[name] / widths[name], name))
        shards[target].append(path)
        load[target] += hints.get(path, longest)
    return {target: names for target, names in shards.items() if names}


def promote_front(files: list[str], priority: list[str], width: int) -> list[str]:
    """Move one slot-width of likely failures, preserving LPT membership and tail order."""
    if not priority:
        return files
    available = set(files)
    front = [path for path in priority if path in available][:width]
    if not front:
        return files
    moved = set(front)
    return front + [path for path in files if path not in moved]


def priority_capture(argv: list[str | Path], deadline: float, limit: int, stdin: bytes | None = None) -> bytes:
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise ValueError("priority deadline exhausted")
    result = run(argv, deadline_s=remaining, grace_s=0.1, max_output_bytes=limit, stdin=stdin)
    if result.rc != 0 or result.timed_out or result.truncated:
        raise ValueError("priority input failed, timed out or exceeded its byte budget")
    return result.stdout


def release_priorities(args: argparse.Namespace) -> int:
    """Read sealed timing advice without spawning children inside the bounded reader."""
    outcome, raw_history, truncated = pysafe.read_stdin(timeout=PRIORITY_SECONDS, cap_bytes=16 << 10)
    if outcome != pysafe.OK or truncated:
        return 1
    ancestors = {}
    for row in raw_history.decode("ascii").splitlines()[1:]:
        tree, sha = row.split()
        if tree != args.tree:
            ancestors.setdefault(tree, sha)
    if not ancestors:
        print("{}")
        return 0
    records = []
    for entry in Path(args.cache_dir).glob("*.json"):
        if entry.name.split(".", 1)[0] not in ancestors or ".main." not in entry.name:
            continue
        try:
            info = entry.lstat()
            if stat.S_ISREG(info.st_mode):
                records.append((info.st_mtime_ns, info.st_size, entry))
        except OSError:
            continue
    if not records:
        print("{}")
        return 0
    store = load_module("full_suite_priority_store", "full-suite-verdict-store.py")
    recent: dict[str, None] = {}
    passed = set()
    remaining = PRIORITY_BYTES
    for _, size, entry in sorted(records, reverse=True)[:12]:
        tree = entry.name.split(".", 1)[0]
        try:
            log = entry.with_suffix(".log").lstat()
        except OSError:
            continue
        if not stat.S_ISREG(log.st_mode) or size + log.st_size > remaining:
            continue
        remaining -= size + log.st_size
        verdict, _ = store.validate_record(entry, judge_root=SCRIPTS.parent, tree=tree, role="main",
                                           exact_filename=True, historical=True, excuse=False)
        if verdict is None:
            continue
        if verdict["verdict"] == "PASS":
            passed.add(tree)
        else:
            for row in verdict["evidence"]["files"]:
                if row["rc"] != 0:
                    recent[row["path"]] = None
    base = next((sha for tree, sha in ancestors.items() if tree in passed), None)
    print(json.dumps({"base": base, "recent": list(recent)}))
    return 0


def bounded_priorities(args: argparse.Namespace, files: list[str]) -> list[str]:
    # Share one deadline across owned subprocesses, never a nested group that
    # can outlive the parent's cancellation.
    deadline = time.monotonic() + PRIORITY_SECONDS
    git = ["git", "-C", args.repo]
    try:
        history = priority_capture([*git, "log", "--first-parent", "-65", "--format=%T %H", args.commit], deadline, 16 << 10)
        if history.count(b"\n") <= 1:
            return []
        advice = json.loads(priority_capture([sys.executable, "-B", __file__, "priorities",
                                              "--tree", args.tree, "--cache-dir", args.cache_dir],
                                             deadline, 128 << 10, history))
        recent = dict.fromkeys(advice.get("recent", []))
        base = advice.get("base")
        if base is not None:
            changed = priority_capture([*git, "diff", "--name-only", "--no-renames", "-z", base, args.commit],
                                       deadline, 64 << 10)
            paths = changed.decode("utf-8").split("\0")[:-1]
            if paths:
                status = Path(args.out) / "priority.status"
                selected = priority_capture(["bun", "run", "--no-env-file", "--config=/dev/null", SCRIPTS / "affected-tests.ts",
                                             "--root", args.archive, "--order", "distance", "--status-out", status,
                                             *[item for path in paths for item in ("--changed-file", path)]],
                                            deadline, 128 << 10)
                if read_text(status, 1024) != "SELECTED\n":
                    raise ValueError("priority plan was not selected")
                recent.update(dict.fromkeys(selected.decode("utf-8").splitlines()))
        available = set(files)
        return [path for path in recent if path in available]
    except (OSError, ValueError):
        pass
    say("advisory priorities unavailable; using the original timing order")
    return []


def plan(args: argparse.Namespace) -> int:
    out = Path(args.out)
    files = read_text(Path(args.files)).split()
    required = read_text(Path(args.local_required)).split()
    # A focused selection (the fresh gate) is composed with its own local run, so it may hold no local-required file;
    # a whole-suite record judged wholly on workers is still refused.
    here = "the selected files" if args.selection else "the complete suite"
    if not required and not args.selection:
        say("off (this tree declares no local-required file, and a record judged wholly on workers is "
            "refused); running the complete suite on this host")
        return NO_WORKER
    targets, source = suite_targets()
    if not targets:
        say(f"off ({source}); running {here} on this host")
        return NO_WORKER
    pins_json = json.dumps(ci_pins(SCRIPTS.parent), separators=(",", ":"))
    policy = read_text(SCRIPTS / "fixed-env.sh")
    use_priority = args.archive is not None and args.role == "main" and not args.selection
    with ThreadPoolExecutor(max_workers=len(targets) + int(use_priority)) as pool:
        pending = pool.submit(bounded_priorities, args, files) if use_priority else None
        probes = list(pool.map(lambda target: probe(target, policy, pins_json), targets))
        try:
            priority = pending.result(timeout=PRIORITY_SECONDS + 1) if pending is not None else []
        except TimeoutError:
            say("advisory priorities unavailable; using the original timing order")
            priority = []
    widths = {target: width for target, width, _reason, _fallback in probes if width}
    for target, width, reason, _fallback in probes:
        say(f"worker {target}: " + (f"admitted, {width} slots" if width else f"not used: {reason}"))
    if args.require_role_fleet and len(widths) != len(targets):
        missing = [fallback for _, width, _, fallback in probes if not width]
        if missing and all(missing):
            # Tiered callers already turn NO_WORKER into a retryable refusal, never a local run.
            say(f"release fleet temporarily unavailable: only {len(widths)}/{len(targets)} workers ready; no tests started")
            return NO_WORKER
        say(f"RELEASE_ROLE_DRIFT: only {len(widths)}/{len(targets)} workers verified; no tests started")
        return ROLE_REFUSED
    if not widths:
        if any(not fallback for _, _, _, fallback in probes):
            say("NO_JUDGEMENT: no worker passed the pinned test role; no local fallback")
            return 1
        say(f"off (no {source} worker is ready and reachable); running {here} on this host")
        return NO_WORKER
    local = set(required)
    remote_files = [path for path in files if path not in local]
    shards = assign(remote_files, widths, timing_hints(Path(args.cache_dir), remote_files))
    if priority:
        for target, names in shards.items():
            shards[target] = promote_front(names, priority, widths[target])
        (out / "priority").write_text("\n".join(priority) + "\n")
        say(f"advisory priorities={len(priority)}; at most one slot-width per existing shard")
    document = {"repo": args.repo, "commit": args.commit, "tree": args.tree, "role": args.role,
                "checks": args.checks, "cache_dir": args.cache_dir, "local_required": required,
                "shards": [{"worker": target, "jobs": widths[target], "files": names}
                           for target, names in sorted(shards.items())],
                "admitted_workers": widths, "tool_pins": json.loads(pins_json)}
    if args.storage_pilot:
        document["storage_pilot"] = True
    (out / "plan.json").write_text(json.dumps(document, indent=2, sort_keys=True) + "\n")
    (out / "remote-files").write_text("".join(path + "\n" for names in shards.values() for path in names))
    for target, names in sorted(shards.items()):
        say(f"shard {target}: {len(names)} files")
    return 0


def remaining_seconds(deadline_at: float, cap: int = sys.maxsize, *,
                      grace_s: float = DEFAULT_GRACE_S) -> int:
    """A child must stop and reap before the cutoff, not just start cancellation by it."""
    return max(0, min(cap, int(deadline_at - time.monotonic() - grace_s)))


def upload_cutoff(work_ends_at: float, execute_grace_s: float) -> float:
    return work_ends_at - SHARD_MIN_WORKER_S - SHARD_EXIT_GRACE_S - execute_grace_s


def package(repo: str, commit: str, scratch: Path,
            judging_files: tuple[str, ...], deadline_at: float) -> tuple[str, int, bytes, bytes]:
    """Encode the depth-1 Git bundle and judging closure once for the whole plan, plus the digest of the
    candidate archive the worker must reproduce.

    SHARDWIREGIT1: the archive itself is not shipped. The worker materializes it from the verified commit
    with stock `git archive` and proves the bytes against this digest before anything starts.
    Each shard still reports the tree and judge identity and a mismatch is refused.
    """
    environment = {key: value for key, value in os.environ.items()
                   if key not in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY")}
    environment["GIT_CEILING_DIRECTORIES"] = str(scratch)
    # A fresh fetch of an explicit commit leaves no local branch, so name it on the fetch.
    local_ref = "refs/heads/wire"
    steps = [
        ["git", "-C", str(scratch / "shallow"), "-c", "init.defaultBranch=main", "init", "-q"],
        ["git", "-C", str(scratch / "shallow"), "fetch", "-q", "--depth", "1", repo,
         f"{commit}:{local_ref}"],
    ]

    def pack_step(argv: list[str]) -> RunResult:
        remaining = remaining_seconds(deadline_at, TRANSFER_DEADLINE_S)
        if not remaining:
            raise ValueError("QUALIFICATION_DEADLINE: archive packaging exhausted its upload window")
        return run(argv, deadline_s=remaining, env=environment)

    (scratch / "shallow").mkdir()
    for step in steps:
        result = pack_step(step)
        if result.rc != 0 or result.timed_out:
            raise ValueError(f"{' '.join(step[3:5])} failed: {result.stderr.decode('utf-8', 'replace')[-300:]}")
    # SHARDWIREGIT1: the digest is computed from the same depth-1 object database the worker receives,
    # not from the source repository, so it is the exact bytes a verified copy of the shipped bundle
    # produces. The commit and tree checks see only object contents, so git's discovery of a parent
    # repository (a ceiling here, a work-tree walk there) changes neither the closure nor the digest.
    archive = scratch / "cand.tar"
    archive_len = 0
    result = pack_step(["git", "--git-dir", str(scratch / "shallow" / ".git"), "archive", "--format=tar",
                        "-o", str(archive), local_ref])
    if result.rc != 0 or result.timed_out:
        raise ValueError(f"git archive failed: {result.stderr.decode('utf-8', 'replace')[-300:]}")
    gitdir = io.BytesIO()
    with tarfile.open(fileobj=gitdir, mode="w:gz", compresslevel=1) as bundle:
        bundle.add(str(scratch / "shallow" / ".git"), arcname=".git")
    judge = io.BytesIO()

    def no_cache(info: tarfile.TarInfo):
        return None if "__pycache__" in info.name.split("/") else info
    with tarfile.open(fileobj=judge, mode="w:gz", compresslevel=1) as bundle:
        bundle.add(str(SCRIPTS), arcname="scripts", filter=no_cache)
        for name in judging_files:
            if not name.startswith("scripts/"):
                bundle.add(str(SCRIPTS.parent / name), arcname=name)
    digest = hashlib.sha256()
    try:
        with archive.open("rb") as source:
            for chunk in iter(lambda: source.read(1 << 20), b""):
                digest.update(chunk)
    finally:
        archive_len = archive.stat().st_size
        archive.unlink()
    return digest.hexdigest(), archive_len, gitdir.getvalue(), judge.getvalue()


def upload_members(archive_sha256: str, gitdir: bytes, judge: bytes,
                   files: list[str]) -> tuple[tuple[tarfile.TarInfo, bytes], ...]:
    members = []
    for name, data in (("archive.sha256", (archive_sha256 + "\n").encode()), ("git.tar.gz", gitdir),
                       ("judge.tar.gz", judge), ("files.list", "".join(path + "\n" for path in files).encode())):
        info = tarfile.TarInfo(name)
        info.size = len(data)
        info.mode = 0o600
        members.append((info, data))
    return tuple(members)


def upload_size(members: tuple[tuple[tarfile.TarInfo, bytes], ...]) -> int:
    """Exact tar size before allocating a shard payload, including PAX and GNU record padding."""
    block = tarfile.BLOCKSIZE
    size = 2 * block + sum(len(info.tobuf(format=tarfile.DEFAULT_FORMAT)) + (info.size + block - 1) // block * block
                           for info, _data in members)
    return (size + tarfile.RECORDSIZE - 1) // tarfile.RECORDSIZE * tarfile.RECORDSIZE


def upload_bytes(members: tuple[tuple[tarfile.TarInfo, bytes], ...]) -> bytes:
    payload = io.BytesIO()
    with tarfile.open(fileobj=payload, mode="w") as bundle:
        for info, data in members:
            bundle.addfile(info, io.BytesIO(data))
    return payload.getvalue()


class StorageRefused(ValueError):
    """The worker explicitly rejected a grant and no upload has been fed."""


class StorageOffer(TypedDict):
    endpoint: str
    actor: str
    nonce: str
    size: int


def broker_endpoints() -> dict[str, str]:
    """The pilot cannot obtain root destinations from an arbitrary suite target override."""
    endpoints = {}
    for worker in rch_workers(require_explicit_user=True):
        host = worker["host"]
        if worker["user"] == "root" and host and all(ch.isascii() and (ch.isalnum() or ch in ".:-") for ch in host):
            endpoints[f"{SUITE_USER}@{host}"] = f"root@{host}"
    return endpoints


def offer_storage(endpoint: str, target: str, run_id: str, size: int, build: int,
                  deadline_at: float, phases: PhaseLog) -> StorageOffer:
    # Reservation and early refusal travel without stdin. A lost reply may
    # still have granted debt; it is not equivalent to typed HEADROOM_UNAVAILABLE.
    actor = f"suite:{run_id}"
    deadline = min(180, int(deadline_at - time.monotonic()))
    if deadline <= 0:
        raise ValueError("no time left for shard storage offer")
    with phases.measure("storage_offer", target) as row:
        row.update(requested_bytes=size, deadline_s=deadline)
        result = remote(endpoint, STORAGE_COMMAND, "--operation", "offer", "--actor", actor,
                        "--size", str(size), "--build-bytes", str(build), "--deadline-s", str(deadline),
                        deadline_s=min(PROBE_DEADLINE_S, deadline), max_output_bytes=1024)
        record_rpc(row, result, reject_truncated=True)
        if not result.timed_out and not result.truncated and not result.total_truncated:
            try:
                receipt = json.loads(result.stdout)
            except (ValueError, UnicodeError):
                receipt = None
            if (isinstance(receipt, dict) and receipt.get("actor") == actor
                    and type(receipt.get("size")) is int and receipt["size"] == size):
                outcome = receipt.get("outcome")
                if result.rc == 2 and outcome == "HEADROOM_UNAVAILABLE":
                    row["storage_outcome"] = outcome
                    raise StorageRefused("worker pre-write storage refusal; no payload offered")
                nonce = receipt.get("nonce")
                if (result.rc == 0 and outcome == "READY" and isinstance(nonce, str) and len(nonce) == 64
                        and all(ch in "0123456789abcdef" for ch in nonce)):
                    row["storage_outcome"] = outcome
                    return {"endpoint": endpoint, "actor": actor, "nonce": nonce, "size": size}
        row["status"] = "ERROR"
        raise ValueError("worker storage offer missing or ambiguous; no payload offered")


def validate_shard(result: dict, shard: dict, plan_doc: dict, metrics) -> dict:
    """The shard's own evidence for exactly its files, from one producer, for this tree, commit and judge."""
    files = shard["files"]
    if (result.get("version") != 1 or result.get("tree") != plan_doc["tree"] or result.get("commit") != plan_doc["commit"]
            or result.get("judge_role") != plan_doc["role"] or result.get("checks") != plan_doc["checks"]):
        raise ValueError("shard evidence is for another tree, commit, role or judge")
    runtime = result.get("runtime")
    environment = result.get("environment")
    if (not isinstance(runtime, str) or not isinstance(environment, dict)
            or not runtime.endswith("/env-" + metrics.environment_digest(environment))):
        raise ValueError("shard runtime is inconsistent with its environment")
    rows = result.get("files")
    declared = result.get("declared_files")
    if not isinstance(declared, list) or sorted(declared) != sorted(files):
        raise ValueError("shard declared another file set")
    if not isinstance(rows, list) or not rows or not isinstance(rows[0], dict):
        raise ValueError("shard has no rows")
    judge = rows[0].get("judge")
    if not isinstance(judge, dict) or judge.get("sha256") != metrics.JUDGE_SHA256:
        raise ValueError("shard ran another suite-metrics producer")
    if not metrics.complete_records(rows, files, expected_judge=judge):
        raise ValueError("shard rows are incomplete or mix producers")
    if any(row.get("closure", {}).get("tree") != plan_doc["tree"] for row in rows):
        raise ValueError("shard rows do not bind the candidate tree")
    status = result.get("status")
    if not isinstance(status, list) or not all(isinstance(line, str) for line in status):
        raise ValueError("shard status is malformed")
    reported = []
    for line in status:
        words = line.split(maxsplit=3)
        if words and words[0] in ("GREEN", "RED"):
            if len(words) < 3:
                raise ValueError("shard script status is malformed")
            reported.append(words[2])
    scripts = sorted(row["path"] for row in rows if row["runner"] in ("sh", "python3"))
    if sorted(reported) != scripts:
        raise ValueError("shard status does not account for every script suite")
    bun_rows = [row for row in rows if row["runner"] == "bun"]
    if bun_rows and sum(1 for line in status if line.startswith("BUN rc=")) != 1:
        raise ValueError("shard status lacks its one Bun summary")
    return {"worker": shard["worker"], "runtime": runtime, "environment": environment, "judge": judge,
            "files": files, "log_sha256": result.get("log_sha256"), "wall_ms": result.get("wall_ms"),
            "jobs": shard["jobs"], "verdict": result.get("verdict")}


def shard_failure_reader(shard: dict, plan_doc: dict, run_id: str, metrics, seen: set[str]):
    """Only the SSH stdout of the running judge carries file records. Its suite logs go to FETCH."""
    identity = {key: plan_doc[key] for key in ("commit", "tree", "role", "checks")}
    assigned = set(shard["files"])
    line = bytearray()
    oversized = False

    def receive(stream: str, chunk: bytes) -> None:
        nonlocal oversized
        if stream != "stdout":
            return
        pieces = chunk.split(b"\n")
        for index, piece in enumerate(pieces):
            if not oversized and len(line) + len(piece) <= 4096:
                line.extend(piece)
            else:
                oversized = True
            if index == len(pieces) - 1:
                break
            if not oversized and line.startswith(metrics.FILE_FAILURE_PREFIX):
                try:
                    row = json.loads(line[len(metrics.FILE_FAILURE_PREFIX):])
                except (ValueError, RecursionError):
                    row = None
                if isinstance(row, dict) and all(row.get(key) == value for key, value in identity.items()):
                    path, rc, name = (row.get(key) for key in ("path", "rc", "test"))
                    if (row.get("origin") == "shard" and row.get("run_id") == run_id
                            and isinstance(path, str) and path in assigned and path not in seen
                            and type(rc) is int and rc > 0 and metrics.nonnegative(row.get("elapsed_ms"))
                            and metrics.hex_digest(row.get("output_sha256"))
                            and (name is None or isinstance(name, str))):
                        seen.add(path)
                        # Keep the verified hash on the worker record, not the display packet; Darwin
                        # needs room for the name inside the 512-byte atomic pipe write.
                        metrics.emit_failure_notice(9, {**identity, "path": path, "rc": rc, "test": name,
                                                       "elapsed_ms": row["elapsed_ms"],
                                                       "origin": "remote", "worker": shard["worker"], "run_id": run_id})
            line.clear()
            oversized = False

    return receive


class FenceRequired(ValueError):
    """Transport lost an attempt whose start status the coordinator cannot infer."""


def attempt_identity(phases: PhaseLog, target: str, run_id: str, payload_sha256: str) -> str:
    return hashlib.sha256(json.dumps([phases.identity["plan_sha256"], phases.identity["run_id"],
                                      target, run_id, payload_sha256]).encode()).hexdigest()


def fence_attempt(target: str, run_id: str, identity: str, deadline_at: float) -> bool:
    remaining = remaining_seconds(deadline_at, 6)
    if remaining <= 0:
        return False
    reply = remote(target, FENCE, run_id, identity, deadline_s=remaining, max_output_bytes=256)
    expected = f"FENCED_PRESTART {run_id} {identity}\n".encode()
    return reply.rc == 0 and not reply.timed_out and not reply.truncated and reply.stdout == expected


def run_shard(shard: dict, plan_doc: dict, payload: bytes, run_id: str, identity: str, deadline_at: float,
              candidate_archive_sha256: str, metrics, phases: PhaseLog, red_log: Path, live_failures: bool,
              offer: Callable[[], None], grant: StorageOffer | None = None, payload_sha256: str = "") -> dict:
    target = shard["worker"]
    started = time.monotonic()
    work_ends_at = deadline_at - SHARD_RECOVERY_S
    # kitlib may also drain the live output sink for one grace interval.
    execute_grace_s = DEFAULT_GRACE_S * (2 if live_failures else 1)
    transfer_deadline = remaining_seconds(upload_cutoff(work_ends_at, execute_grace_s), TRANSFER_DEADLINE_S)
    if not transfer_deadline:
        raise ValueError("QUALIFICATION_DEADLINE: insufficient time before shard upload")
    with phases.measure("upload", target) as row:
        # Exact stdin bytes offered to SSH, not a claim that a failed upload delivered them.
        row.update(deadline_s=transfer_deadline, payload_bytes=len(payload))
        offer()
        if grant is None:
            upload = remote(target, UPLOAD, run_id, identity, deadline_s=transfer_deadline, stdin=payload)
        else:
            if grant["size"] != len(payload):
                raise ValueError("packed payload differs from its exact storage grant; no payload offered")
            deadline = min(180, transfer_deadline)
            upload = remote(grant["endpoint"], STORAGE_COMMAND, "--operation", "receive-suite",
                            "--actor", grant["actor"], "--nonce", grant["nonce"], "--size", str(len(payload)),
                            "--sha256", payload_sha256, "--run-id", run_id, "--identity", identity,
                            "--deadline-s", str(deadline), deadline_s=transfer_deadline, stdin=payload,
                            max_output_bytes=1024)
            expected = {"outcome": "UPLOADED", "run_id": run_id, "identity": identity, "sha256": payload_sha256}
            try:
                receipt = json.loads(upload.stdout)
            except (ValueError, UnicodeError):
                receipt = None
            if (upload.rc != 0 or upload.timed_out or upload.truncated or upload.total_truncated
                    or receipt != expected):
                record_rpc(row, upload, reject_truncated=True)
                row["status"] = "ERROR"
                # A wrapper failure is not permission to retry or clean this attempt.
                if (upload.rc == 3 and not upload.timed_out and not upload.killed and not upload.truncated
                        and not upload.total_truncated and upload.stdout.strip() == b'{"outcome": "HEADROOM_LOST"}'):
                    row["storage_outcome"] = "HEADROOM_LOST"
                    raise ValueError("worker disk headroom fell below its reservation after staging; no retry")
                raise ValueError("guarded worker upload did not return an exact completion receipt")
        record_rpc(row, upload)
        if upload.rc != 0 or upload.timed_out:
            error = FenceRequired if upload.rc == 255 or upload.timed_out else ValueError
            raise error(f"upload failed (rc={upload.rc}): {upload.stderr.decode('utf-8', 'replace')[-300:]}")
    remaining = remaining_seconds(work_ends_at, grace_s=execute_grace_s)
    worker_budget = remaining - SHARD_EXIT_GRACE_S
    if worker_budget < SHARD_MIN_WORKER_S:
        raise FenceRequired("QUALIFICATION_DEADLINE: insufficient time for execution after upload")
    seen: set[str] = set()
    on_output = shard_failure_reader(shard, plan_doc, run_id, metrics, seen) if live_failures else None
    with phases.measure("execute", target) as row:
        row.update(deadline_s=remaining, worker_deadline_s=worker_budget)
        result = remote(target, SHARD, run_id, identity, plan_doc["commit"], plan_doc["role"], str(shard["jobs"]),
                        str(worker_budget), json.dumps(plan_doc["tool_pins"], separators=(",", ":")), READY_PATH,
                        # SHARDWIREGIT1: the tree the worker proves and the digest of the archive it must
                        # reproduce from the shipped Git bundle, both under the one START boundary.
                        plan_doc["tree"], candidate_archive_sha256,
                        deadline_s=remaining, max_output_bytes=8 << 20, on_output=on_output)
        record_rpc(row, result)
        # The stock flock trailer is timing only; a failed transport does not prove a start.
        if row["status"] == "OK" and not result.truncated:
            timing = re.search(rb"(?:^|\n)flock: getting lock took ([0-9]{1,9})\.([0-9]{6}) seconds\n"
                               rb"flock: executing env\n\Z", result.stdout[-96:])
            if timing:
                row["worker_lock_wait_us"] = int(timing[1]) * 1_000_000 + int(timing[2])
    if result.rc == ROLE_REFUSED and not result.timed_out and not result.truncated:
        detail = result.stderr.decode("utf-8", "replace").strip()[-300:]
        raise ValueError(f"NO_JUDGEMENT: pinned worker tools failed before judge start ({detail})")
    # SSH can lose the reply after the judge atomically wrote its result. Fetch only the original
    # attempt, once. Missing/partial evidence neither authorizes a retry nor grants cleanup custody.
    recover = result.rc == 255 or result.timed_out
    fetch_deadline = remaining_seconds(deadline_at, TRANSFER_DEADLINE_S)
    transport_error = FenceRequired if recover and not seen else ValueError
    if fetch_deadline <= 0 or (result.rc != 0 and not recover):
        progress = result.stdout.decode("utf-8", "replace") + result.stderr.decode("utf-8", "replace")
        raise transport_error(f"shard ended without complete evidence (rc={result.rc}, timed_out={result.timed_out}): "
                              + progress[-1500:])
    with phases.measure("fetch", target) as row:
        row["deadline_s"] = fetch_deadline
        fetched = remote(target, FETCH, run_id, identity, deadline_s=fetch_deadline, max_output_bytes=MAX_FETCH_BYTES)
        record_rpc(row, fetched, reject_truncated=True)
        if fetched.rc != 0 or fetched.timed_out or fetched.truncated:
            context = " after ambiguous execute (rc=255)" if recover else ""
            raise transport_error(f"fetching shard evidence failed (rc={fetched.rc}){context}")
    with phases.measure("validate", target) as row:
        with tarfile.open(fileobj=io.BytesIO(fetched.stdout), mode="r") as bundle:
            def member(name: str) -> bytes:
                handle = bundle.extractfile(f"out/{name}")
                if handle is None:
                    raise ValueError(f"shard evidence lacks {name}")
                return handle.read()
            result_doc = json.loads(member("result.json"))
            if not isinstance(result_doc, dict):
                raise ValueError("shard result is not an object")
            log = member("shard.log")
        digest = hashlib.sha256(log).hexdigest()
        if digest != result_doc.get("log_sha256"):
            raise ValueError("shard log does not match its evidence")
        summary = validate_shard(result_doc, shard, plan_doc, metrics)
        rows = [{**item, "origin": "remote", "worker": target} for item in result_doc["files"]]
        row.update(status="OK", log_sha256=digest)
        # Keep this producer-reported wall span separate; it is neither a synchronized clock nor a lock span.
        wall_ms = summary["wall_ms"]
        if type(wall_ms) is int and wall_ms >= 0:
            row["worker_wall_ms"] = wall_ms
    # Save validated RED before deleting the remote copy or waiting for another shard.
    # No successful shard pays this I/O, and this file is never accepted by merge.
    failed = [row for row in rows if row["rc"] != 0]
    checkpointed = not failed
    if failed:
        try:
            red_log.parent.mkdir(mode=0o700, exist_ok=True)
            tmp = red_log.with_suffix(".tmp")
            with tmp.open("xb") as handle:
                receipt = {**phases.identity, "worker": target, "log_sha256": digest, "failed": failed}
                handle.write(("FULL-SUITE: REMOTE: VALIDATED_PARTIAL_RED " + json.dumps(receipt, sort_keys=True) + "\n").encode())
                handle.write(log)
                handle.write(b"\n")
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp, red_log)
            checkpointed = True
            say(f"shard {target}: validated partial RED saved at {red_log}")
        except OSError as error:
            say(f"shard {target}: partial RED checkpoint failed ({type(error).__name__}); original worker evidence retained")
    if time.monotonic() >= deadline_at:
        raise ValueError("shard validation exceeded the original deadline")
    if recover:
        say(f"shard {target}: recovered validated evidence from the original attempt after SSH rc={result.rc}")
    cleanup_deadline = remaining_seconds(deadline_at, PROBE_DEADLINE_S)
    if checkpointed and cleanup_deadline > 0:
        # Cleanup is not evidence. A spawn failure cannot replace a validated outcome.
        try:
            cleaned = (remote(target, STORAGE_CLEAN, run_id, identity, deadline_s=cleanup_deadline)
                       if grant is not None else remote(target, CLEAN, run_id, deadline_s=cleanup_deadline))
            if cleaned.rc != 0 or cleaned.timed_out:
                say(f"shard {target}: cleanup incomplete (rc={cleaned.rc}); validated evidence retained")
            elif grant is not None:
                finish_budget = remaining_seconds(deadline_at, PROBE_DEADLINE_S)
                if finish_budget > 0:
                    released = remote(grant["endpoint"], STORAGE_COMMAND, "--operation", "finish-suite",
                                      "--actor", grant["actor"], "--nonce", grant["nonce"], "--run-id", run_id,
                                      "--deadline-s", str(finish_budget), deadline_s=finish_budget, max_output_bytes=1024)
                    if (released.rc != 0 or released.timed_out or released.truncated
                            or released.stdout.strip() != b'{"outcome": "SETTLED"}'):
                        say(f"shard {target}: storage settlement unconfirmed; existing evidence retained")
        except OSError as error:
            say(f"shard {target}: cleanup could not start ({type(error).__name__}); validated evidence retained")
    say(f"shard {target}: {len(rows)} files complete in {int(time.monotonic() - started)}s, verdict {summary['verdict']}")
    return {"summary": summary, "rows": rows, "status": result_doc["status"], "log": log}



def failing_rows(log: bytes, limit: int = 80) -> list[str]:
    """The lines of a shard log that name a failing test or suite, capped; everything else stays in the worker's log."""
    rows = [line[:400] for line in log.decode("utf-8", "replace").splitlines()
            if line.startswith("(fail)") or " FAIL " in line or line.startswith(("FAIL ", "RED ", "not ok"))]
    return rows[:limit] + ([f"... {len(rows) - limit} more failing rows"] if len(rows) > limit else [])


def run_plan(args: argparse.Namespace) -> int:
    started_ns = time.monotonic_ns()
    deadline_at = started_ns / 1_000_000_000 + args.deadline
    work_ends_at = deadline_at - SHARD_RECOVERY_S
    upload_ends_at = upload_cutoff(work_ends_at, DEFAULT_GRACE_S * (2 if args.live_failures else 1))
    if not remaining_seconds(upload_ends_at):
        raise ValueError("QUALIFICATION_DEADLINE: insufficient time before shard upload")
    out = Path(args.out)
    red_dir = out.with_name(out.name + ".red")
    plan_text = read_text(out / "plan.json")
    plan_doc = json.loads(plan_text)
    metrics = load_module("omp_kit_suite_metrics", "suite-metrics.py")
    run_id = "run-" + hashlib.sha256(f"{plan_doc['tree']}:{os.getpid()}:{time.time_ns()}".encode()).hexdigest()[:16]
    phases = PhaseLog(plan_doc, hashlib.sha256(plan_text.encode("utf-8")).hexdigest(), run_id, started_ns)
    with phases.measure("archive_pack") as row:
        # DISKADMIT1 (ompkit-774u.9.8): admit the archive (a git archive of the judged commit) through the
        # kit's one rule before the owned dir is made. tracked_tree_bytes raises for a revision it cannot list.
        expected = tracked_tree_bytes(Path(plan_doc["repo"]), plan_doc["commit"])
        if expected is None:
            raise ValueError(f"cannot size the tracked tree of {plan_doc['commit']}; refusing to create the archive blind")
        admit_expected_bytes(admission_target(out), expected)
        with owned_tmp("full-suite-remote", root=str(out)) as scratch:
            candidate_digest, archive_len, gitdir, judge = package(
                plan_doc["repo"], plan_doc["commit"], Path(scratch), metrics.JUDGING_FILES, upload_ends_at)
        # The candidate archive is no longer encoded: the worker reproduces it from the Git bundle and
        # proves the bytes against this digest, so the shipped wire is the bundle plus the judge closure.
        # Honest byte report: the archive is not shipped, so record the size its digest covers, the digest
        # itself, and the two members the wire actually carries.
        # WIREBYTES1: the wire is the uploaded payload, not the two members alone; each shard's payload also
        # carries archive.sha256, files.list and tar framing. Measure it with the producer that sends it, and
        # keep the member sizes as their own fields. This must stay inside the measure block: the receipt is
        # printed when the block exits, so a later assignment would never reach the log.
        wire_bytes = 0
        for shard in plan_doc["shards"]:
            wire_bytes += len(upload_bytes(upload_members(candidate_digest, gitdir, judge, shard["files"])))
        row.update(status="OK", archive_bytes=archive_len, archive_sha256=candidate_digest,
                   git_bytes=len(gitdir), judge_bytes=len(judge), wire_bytes=wire_bytes)
    shards = plan_doc["shards"]
    admitted = plan_doc.get("admitted_workers", {shard["worker"]: shard["jobs"] for shard in shards})
    by_target = {shard["worker"]: len(shard["files"]) for shard in shards}
    say(f"shipping {wire_bytes} wire bytes for {plan_doc['commit']} to {len(shards)} workers ({run_id})")
    pilot = plan_doc.get("storage_pilot", False)
    if type(pilot) is not bool:
        raise ValueError("invalid storage pilot plan")
    endpoints = broker_endpoints() if pilot else {}

    def one(shard: dict) -> dict:
        # A fenced prestart retry calls run_shard again with the same payload, so the planned per-shard
        # figure misses the re-upload. Count every upload actually offered to SSH (the same gate run_shard
        # enforces) and report the totals after execution.
        uploaded_bytes = 0
        upload_attempts = 0
        try:
            members = upload_members(candidate_digest, gitdir, judge, shard["files"])
            target = shard["worker"]
            grant = None
            attempt_run_id = run_id
            if pilot:
                # A routed shard must not collide with that worker's own shard.
                attempt_run_id = "run-" + hashlib.sha256(f"{run_id}:{target}".encode()).hexdigest()[:16]
                endpoint = endpoints.get(target)
                if not endpoint:
                    raise ValueError("no trusted worker storage endpoint; no payload offered")
                size = upload_size(members)
                # Preserve the existing suite scratch allowance in addition
                # to extracting this exact candidate's logical source bytes.
                build = expected + (MIN_FREE_KIB << 10)
                try:
                    grant = offer_storage(endpoint, target, attempt_run_id, size, build, deadline_at, phases)
                except StorageRefused:
                    # Never add a rerouted shard to a worker that already owns one.
                    alternatives = [worker for worker in admitted
                                    if worker != target and worker in endpoints and worker not in by_target]
                    if not alternatives or not remaining_seconds(upload_ends_at):
                        raise
                    target = min(alternatives, key=lambda name: (by_target.get(name, 0) / admitted[name], name))
                    shard = {**shard, "worker": target, "jobs": min(shard["jobs"], admitted[target])}
                    say(f"shard {attempt_run_id}: certified no upload; offering once to {target}")
                    grant = offer_storage(endpoints[target], target, attempt_run_id, size, build, deadline_at, phases)
            with phases.measure("payload_pack", target) as row:
                payload = upload_bytes(members)
                row.update(status="OK", payload_bytes=len(payload))

            def offer() -> None:
                nonlocal uploaded_bytes, upload_attempts
                upload_attempts += 1
                uploaded_bytes += len(payload)

            payload_sha256 = hashlib.sha256(payload).hexdigest()
            identity = attempt_identity(phases, target, attempt_run_id, payload_sha256)
            red_key = f"{target}:{attempt_run_id}" if pilot else target
            red_log = red_dir / ("partial-red-" + hashlib.sha256(red_key.encode()).hexdigest() + ".log")
            try:
                outcome = run_shard(shard, plan_doc, payload, attempt_run_id, identity, deadline_at, candidate_digest,
                                    metrics, phases, red_log, args.live_failures, offer, grant, payload_sha256)
                outcome["uploaded_bytes"] = uploaded_bytes
                outcome["upload_attempts"] = upload_attempts
                return outcome
            except FenceRequired as error:
                if pilot:
                    raise ValueError(f"{error}; guarded attempt retained for reconciliation, not resent") from error
                alternatives = [worker for worker in admitted if worker != target]
                if not fence_attempt(target, run_id, identity, deadline_at):
                    raise ValueError(f"{error}; no verified prestart fence for a retry") from error
                if not alternatives or not remaining_seconds(upload_ends_at):
                    raise ValueError(f"{error}; prestart fenced but no admitted retry") from error
                worker = min(alternatives, key=lambda name: (by_target.get(name, 0) / admitted[name], name))
                replacement_id = f"{run_id}-retry-{hashlib.sha256(target.encode()).hexdigest()[:12]}"
                replacement = {**shard, "worker": worker, "jobs": min(shard["jobs"], admitted[worker])}
                replacement_identity = attempt_identity(phases, worker, replacement_id, payload_sha256)
                say(f"shard {target}: prestart fenced; retrying the same files once on {worker} ({replacement_id})")
                try:
                    outcome = run_shard(replacement, plan_doc, payload, replacement_id, replacement_identity,
                                        deadline_at, candidate_digest, metrics, phases, red_log, args.live_failures, offer)
                    outcome["uploaded_bytes"] = uploaded_bytes
                    outcome["upload_attempts"] = upload_attempts
                    return outcome
                except FenceRequired as retry_error:
                    fenced = fence_attempt(worker, replacement_id, replacement_identity, deadline_at)
                    disposition = "prestart fenced" if fenced else "start unresolved"
                    raise ValueError(f"retry exhausted on {worker}: {retry_error}; {disposition}") from retry_error
                except (OSError, ValueError, KeyError, TypeError, tarfile.TarError) as retry_error:
                    raise ValueError(f"retry exhausted on {worker}: {retry_error}") from retry_error
        except (OSError, ValueError, KeyError, TypeError, tarfile.TarError) as error:
            return {"error": f"shard {shard['worker']}: {error}",
                    "uploaded_bytes": uploaded_bytes, "upload_attempts": upload_attempts}

    with ThreadPoolExecutor(max_workers=len(shards)) as pool:
        outcomes = list(pool.map(one, shards))
    actual_attempts = sum(outcome.get("upload_attempts", 0) for outcome in outcomes)
    actual_wire = sum(outcome.get("uploaded_bytes", 0) for outcome in outcomes)
    say(f"uploaded {actual_wire} wire bytes in {actual_attempts} upload attempts (planned {wire_bytes})")
    (out / "wire.json").write_text(json.dumps({"planned_bytes": wire_bytes, "uploaded_bytes": actual_wire,
                                               "upload_attempts": actual_attempts}, sort_keys=True))
    errors = [outcome["error"] for outcome in outcomes if "error" in outcome]
    # SHARDEVIDENCE1: a shard that finished holds the only copy of its failing test names (the worker run directory is
    # cleaned as soon as its evidence is fetched). They reach the coordinator's output, which the verdict log keeps,
    # before an INCOMPLETE sibling can end the run: the 13100edb20 .46 FAIL was lost exactly that way. A complete run keeps
    # every shard log in remote.log, so only an INCOMPLETE run prints. The trigger is the shard log's own failing rows, not
    # the shard's reported verdict, which stays PASS while only per-file rows fail.
    for outcome in (outcomes if errors else ()):
        if "error" in outcome:
            continue
        named = failing_rows(outcome["log"])
        if named:
            say(f"shard {outcome['summary']['worker']}: failing rows follow ({len(named)})")
            for line in named:
                print(line, flush=True)
    # Scheduling hints only: a shard that finished measured its files whatever another shard did, and
    # dropping those times left the next split as uneven as the one that timed out.
    record_timings(plan_doc, [outcome for outcome in outcomes if "error" not in outcome])
    if errors:
        for error in errors:
            say("INCOMPLETE " + error)
        return 1
    (out / "shards.json").write_text(json.dumps([outcome["summary"] for outcome in outcomes], sort_keys=True))
    (out / "rows.json").write_text(json.dumps([row for outcome in outcomes for row in outcome["rows"]], sort_keys=True))
    (out / "status").write_text("".join(line + "\n" for outcome in outcomes for line in outcome["status"]))
    with (out / "remote.log").open("wb") as log:
        for outcome in outcomes:
            log.write(f"full-suite: remote shard {outcome['summary']['worker']} "
                      f"({outcome['summary']['runtime']}) output follows\n".encode())
            log.write(outcome["log"])
    say(f"all {len(outcomes)} shards complete")
    return 0


def record_timings(plan_doc: dict, outcomes: list) -> None:
    """Fold completed shards' per-file times into the Linux timing table the scheduler splits by."""
    if not outcomes:
        return
    table = Path(plan_doc["cache_dir"]) / "timings" / "remote-linux.json"
    try:
        previous = json.loads(read_text(table)) if table.exists() else {"version": 1, "files": {}}
        previous["files"].update({row["path"]: row["elapsed_ms"] for outcome in outcomes for row in outcome["rows"]})
        table.parent.mkdir(parents=True, exist_ok=True)
        temporary = table.with_name(table.name + f".tmp.{os.getpid()}")
        temporary.write_text(json.dumps(previous, sort_keys=True))
        os.replace(temporary, table)
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        say("timing hints were not updated (scheduling only; the evidence is unaffected)")


def merge(args: argparse.Namespace) -> int:
    """Append the shard rows to the verdict's rows and declared list; write evidence.json."""
    out = Path(args.out)
    store = load_module("omp_kit_full_suite_verdict_store", "full-suite-verdict-store.py")
    shards = json.loads(read_text(out / "shards.json"))
    wire = json.loads(read_text(out / "wire.json"))
    remote_rows = json.loads(read_text(out / "rows.json", 64 << 20))
    rows_path, declared_path = Path(args.rows), Path(args.declared)
    rows = json.loads(read_text(rows_path, 64 << 20))
    declared = read_text(declared_path).split()
    overlap = {row["path"] for row in rows} & {row["path"] for row in remote_rows}
    if overlap or set(declared) & {row["path"] for row in remote_rows}:
        raise ValueError("a file ran both here and on a worker: " + ", ".join(sorted(overlap)))
    rows = sorted(rows + remote_rows, key=lambda row: row["path"])
    declared += [path for shard in shards for path in shard["files"]]
    evidence = {"shards": shards, "local_required": store.local_required(declared)}
    for path, value in ((rows_path, json.dumps(rows, sort_keys=True)),
                        (declared_path, "".join(path + "\n" for path in declared)),
                        (out / "evidence.json", json.dumps(evidence, sort_keys=True))):
        temporary = path.with_name(path.name + f".tmp.{os.getpid()}")
        temporary.write_text(value)
        os.replace(temporary, path)
    print(f"uploaded {wire['uploaded_bytes']} wire bytes in {wire['upload_attempts']} upload attempts "
          f"(planned {wire['planned_bytes']})", flush=True)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    actions = parser.add_subparsers(dest="action", required=True)
    pins_cmd = actions.add_parser("pins")
    pins_cmd.add_argument("--root", default=str(SCRIPTS.parent))
    pins_cmd.add_argument("--marker", action="store_true")
    runtime_cmd = actions.add_parser("runtime", help="read the actual test-role tools on the fixed PATH")
    runtime_cmd.add_argument("--root", default=str(SCRIPTS.parent))
    runtime_mode = runtime_cmd.add_mutually_exclusive_group(required=True)
    runtime_mode.add_argument("--json", action="store_true", help="report observed tool versions")
    runtime_mode.add_argument("--check-omp", action="store_true", help="require the actual coordinator OMP version")
    runtime_mode.add_argument("--check-role", action="store_true", help="require all actual coordinator tool versions")
    workers_cmd = actions.add_parser("workers")
    workers_cmd.add_argument("--format", choices=("ssh", "json"), default="json")
    plan_cmd = actions.add_parser("plan")
    for name in ("--repo", "--commit", "--tree", "--role", "--checks", "--files", "--local-required",
                 "--cache-dir", "--out"):
        plan_cmd.add_argument(name, required=True)
    plan_cmd.add_argument("--archive", default=os.environ.get("FULL_SUITE_PRIORITY_ARCHIVE"))
    plan_cmd.add_argument("--selection", action="store_true")
    plan_cmd.add_argument("--storage-pilot", action="store_true",
                          help="require one root-owned reservation before any shard payload is packed or sent")
    plan_cmd.add_argument("--require-role-fleet", action="store_true", help=argparse.SUPPRESS)
    priorities_cmd = actions.add_parser("priorities", help=argparse.SUPPRESS)
    for name in ("--tree", "--cache-dir"):
        priorities_cmd.add_argument(name, required=True)
    run_cmd = actions.add_parser("run")
    run_cmd.add_argument("--out", required=True)
    run_cmd.add_argument("--deadline", type=int, required=True)
    run_cmd.add_argument("--live-failures", action="store_true", help=argparse.SUPPRESS)
    merge_cmd = actions.add_parser("merge")
    for name in ("--out", "--rows", "--declared"):
        merge_cmd.add_argument(name, required=True)
    args = parser.parse_args(argv)
    try:
        if args.action == "pins":
            pins = ci_pins(Path(args.root))
            print(pins_marker(pins) if args.marker else " ".join(f"{key}={value}" for key, value in pins.items()))
            return 0
        if args.action == "runtime":
            root = Path(args.root)
            policy = read_text(root / "scripts" / "fixed-env.sh")
            observed = run(["env", "-i", f"HOME={Path.home()}", "/bin/sh", "-c", ROLE_SHELL, "ROLE_RUNTIME",
                            policy, ROLE_RUNTIME, json.dumps(ci_pins(root)), READY_PATH,
                            "check-role" if args.check_role else "check-omp" if args.check_omp else "observe"],
                           deadline_s=PROBE_DEADLINE_S, max_output_bytes=16384)
            if (args.check_role or args.check_omp) and observed.rc == ROLE_REFUSED:
                sys.stderr.buffer.write(observed.stderr)
                return ROLE_REFUSED
            if observed.rc != 0 or observed.truncated or observed.timed_out:
                raise ValueError("fixed-environment runtime inventory did not complete")
            # ROLEPROBESTATUS1: the inventory on stdout keeps its exact shape; each probe's typed cause
            # (TIMEOUT, BUDGET_EXHAUSTED, MISSING, ...) rides beside it on stderr, so an observe run can
            # tell a starved budget from a permanently missing tool.
            sys.stderr.buffer.write(observed.stderr)
            sys.stdout.buffer.write(observed.stdout)
            return 0
        if args.action == "workers":
            workers = rch_workers()
            if args.format == "ssh":
                for worker in workers:
                    print(f"{worker['user']}@{worker['host']}")
            else:
                print(json.dumps(workers, sort_keys=True))
            return 0
        if args.action == "plan":
            return plan(args)
        if args.action == "priorities":
            return release_priorities(args)
        if args.action == "run":
            return run_plan(args)
        return merge(args)
    except (OSError, ValueError, KeyError, TypeError, UnicodeError) as error:
        print(f"FULL-SUITE: REMOTE: {args.action} failed: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

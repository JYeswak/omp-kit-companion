#!/bin/sh
# Execute one measured suite with isolated environment and filesystem/network authority.
# The suite-metrics producer supplies an owned scratch directory and its exact archive root.
exec python3 - "$0" "$@" <<'PY'
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import runpy
import socket
import subprocess
import sys
import sysconfig
import time

helper = Path(sys.argv.pop(1)).absolute()


def refuse(message: str) -> None:
    print("SUITE-HERMETIC: REFUSED " + message, file=sys.stderr)
    raise SystemExit(125)


for protected in ("GIT_DIR", "GIT_WORK_TREE", "BEADS_DB"):
    os.environ.pop(protected, None)

# Gate controls belong to the parent judge, never its test children. In particular,
# FRESH_GATE_REPO can make a fixture borrow the outer checkout's predecessor policy.
# Scrub before either environment mode and before explicit allow-env copies.
for name in tuple(os.environ):
    if name.startswith("FRESH_GATE_"):
        os.environ.pop(name, None)

# Test activity must never enter fleet telemetry, including the inherited-env branch.
os.environ["OMP_KIT_CC"] = "0"

# RELEASE4MIN (.98): two alternating skill-set rounds measured 96.88 -> 8.68 s
# system CPU at a budget of 4 per pool (76 -> 20 threads per inventory child).
# Set test defaults in both environment modes; product children only forward them.
thread_caps = {name: "4" for name in ("UV_THREADPOOL_SIZE", "TOKIO_WORKER_THREADS", "RAYON_NUM_THREADS")}
os.environ.update(thread_caps)

try:
    separator = sys.argv.index("--", 1)
except ValueError:
    refuse("missing command separator")

parser = argparse.ArgumentParser(add_help=False)
parser.add_argument("--archive", required=True)
parser.add_argument("--working-tree", action="store_true")
parser.add_argument("--scratch", required=True)
parser.add_argument("--suite", required=True)
parser.add_argument("--loopback-port", type=int)
parser.add_argument("--allow-env", action="append", default=[])
parser.add_argument("--exec-marker")
try:
    options = parser.parse_args(sys.argv[1:separator])
except SystemExit:
    refuse("invalid helper arguments")
command = sys.argv[separator + 1:]
if not command:
    refuse("missing suite command")

reserved = {
    "PATH", "TMPDIR", "TMP", "TEMP", "LANG", "HOME", "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_NOSYSTEM", "GIT_CEILING_DIRECTORIES", "GIT_TERMINAL_PROMPT",
    "BUN_INSTALL", "BUN_CONFIG_FILE", "KITLIB_TMP_ROOT", "KITROOT",
    "OMP_KIT_CASE_CWD", "OMP_KIT_TEST_WORK_ROOT", "OMP_KIT_OMP_SRC_FETCH",
    "OMP_KIT_DISK_OBSERVER", "KIT_TEST_LOOPBACK_PORT", "GIT_DIR", "GIT_WORK_TREE", "BEADS_DB",
    "OMP_KIT_CC", "PYTHONPYCACHEPREFIX",
}
reserved.update(thread_caps)
for name in options.allow_env:
    if (not name or not name.isascii() or not (name[0].isalpha() or name[0] == "_")
            or any(not (char.isalnum() or char == "_") for char in name)):
        refuse("invalid allowlist name")
    if name in reserved:
        refuse("allowlist cannot override wrapper variable " + name)

archive_input = Path(options.archive)
scratch_input = Path(options.scratch)
if not archive_input.is_absolute() or not scratch_input.is_absolute():
    refuse("archive and scratch paths must be absolute")
if archive_input.is_symlink() or scratch_input.is_symlink():
    refuse("archive or scratch path is a symlink")
try:
    archive = archive_input.resolve(strict=True)
    scratch = scratch_input.resolve(strict=True)
except OSError as error:
    refuse("archive or scratch path is unavailable: " + str(error))
if not archive.is_dir() or not scratch.is_dir() or archive == Path("/") or scratch == Path("/"):
    refuse("archive and scratch must be non-root directories")
if "\n" in options.suite or "\r" in options.suite:
    refuse("suite identifier must be one line")
working_tree = False
if options.working_tree:
    git_env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": os.environ.get("HOME", "/tmp"),
               "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
               "GIT_CEILING_DIRECTORIES": str(archive.parent), "GIT_TERMINAL_PROMPT": "0"}
    try:
        top = subprocess.run(["git", "-C", str(archive), "rev-parse", "--show-toplevel"], capture_output=True, text=True, timeout=10, stdin=subprocess.DEVNULL, env=git_env)  # pysafe(subprocess-orphan): git rev-parse --show-toplevel is a read-only command with no descendants; timeout=10 bounds it
    except (OSError, subprocess.SubprocessError):
        refuse("working-tree archive is not a git checkout")
    if top.returncode != 0:
        refuse("working-tree archive is not a git checkout")
    try:
        git_top = Path(top.stdout.strip()).resolve(strict=True)
    except OSError:
        refuse("working-tree archive is not a git checkout")
    if git_top != archive:
        refuse("working-tree archive is not the resolved git top level")
    working_tree = True

# PYCACHE1 (ompkit-fp72.120.16.249): fixtures give python3 fresh HOMEs, and Apple's python3 keeps bytecode under
# $HOME, so every fixture python3 recompiled and rewrote its imports (18.5 s of one 23.2 s create guard under
# load). Each suite owns its bytecode cache inside its owned scratch, keyed on source path and mtime.
# EXPORTVAR1 (ompkit-t6c6z): the trusted runner validates incoming archive bytes once before any
# worker starts and writes a private receipt binding issuer dir, archive canonical path and inode.
# Subsequent helpers accept shared scratch only with that receipt; without it, validate the producer
# shape: var/agent-tmp real dir + regular .export-stamp only, refusing copied pycache and any var/ path.
# Only a trusted caller passing --working-tree, verified as the resolved git top level, keeps its own var/.
runner_validated = False
receipt_name = os.environ.get("OMP_KIT_ARCHIVE_VALIDATED")
if receipt_name:
    try:
        receipt = Path(receipt_name)
        if not receipt.is_symlink() and receipt.is_file():
            receipt_stat = receipt.stat()
            parent_stat = receipt.parent.stat()
            if (receipt_stat.st_uid == os.geteuid() and not (receipt_stat.st_mode & 0o077)
                    and parent_stat.st_uid == os.geteuid() and not (parent_stat.st_mode & 0o077)
                    and not receipt.resolve(strict=True).is_relative_to(archive)):
                lines = receipt.read_text(encoding="utf-8").splitlines()
                archive_stat = archive.stat()
                if (len(lines) == 2
                        and Path(lines[0]).resolve(strict=True) == archive
                        and lines[1] == str(archive_stat.st_dev) + ":" + str(archive_stat.st_ino)):
                    runner_validated = True
    except (OSError, ValueError):
        runner_validated = False
if not runner_validated and not working_tree:
    var_dir = archive / "var"
    if var_dir.is_symlink() or (var_dir.exists() and not var_dir.is_dir()):
        refuse("archive var/ is not a real directory")
    if var_dir.exists():
        try:
            entries = sorted(var_dir.iterdir())
        except OSError as error:
            refuse("cannot inspect archive var directory: " + str(error))
        for entry in entries:
            if entry.name != "agent-tmp":
                refuse("archive var/ holds a path the gate did not create: " + entry.relative_to(archive).as_posix())
        agent_tmp = var_dir / "agent-tmp"
        if agent_tmp.is_symlink() or not agent_tmp.is_dir():
            refuse("archive var/agent-tmp is not the producer scratch directory")
        stamp = agent_tmp / ".export-stamp"
        if stamp.is_symlink() or not stamp.is_file():
            refuse("archive var/agent-tmp has no producer export stamp")
        try:
            extra = sorted(entry for entry in agent_tmp.iterdir() if entry.name != ".export-stamp")
        except OSError as error:
            refuse("cannot inspect archive var/agent-tmp: " + str(error))
        if extra:
            refuse("archive var/agent-tmp holds a path the gate did not create: " + extra[0].relative_to(archive).as_posix())
pycache = scratch / "pycache"
if pycache.is_symlink():
    refuse("suite bytecode cache is a symlink")
try:
    pycache.mkdir(parents=True, exist_ok=True)
except OSError as error:
    refuse("cannot create the suite bytecode cache: " + str(error))


def mark_exec() -> None:
    if options.exec_marker is None:
        return
    marker = Path(options.exec_marker)
    try:
        if marker.parent.resolve(strict=True) != scratch or marker.is_symlink() or marker.exists():
            refuse("exec marker must be a new file directly under scratch")
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
        if hasattr(os, "O_NOFOLLOW"):
            flags |= os.O_NOFOLLOW
        fd = os.open(marker, flags, 0o600)
        with os.fdopen(fd, "w") as handle:
            handle.write(str(time.time_ns()) + "\n")
    except OSError as error:
        refuse("cannot write exec marker: " + str(error))

# SDKOFFLINE1 (ompkit-upgradeloop-qum98.5): the two native SDK suites consume an
# exact-version TypeScript source that the isolated consumer (FETCH=0) cannot fetch
# itself. Prepare only these suite paths, in both environment modes, before the
# fence/exec boundary; every other suite keeps its existing environment byte-identical.
SDK_SUITE_KINDS = {
    "tests/cli/kit-sdk-lifecycle.test.ts": "lifecycle",
    "tests/cli/kit-sdk-pty.test.ts": "pty",
}


def prepare_sdk_source(env_dict: dict[str, str]) -> None:
    """Point env_dict at a verified exact SDK source for the two native suites.

    Reuses a forwarded verified cache read-only when it already holds the exact
    version; otherwise provisions that one version into the file's owned scratch
    via scripts/seed-sdk-source.ts (the existing ensureOmpSource verifier, with
    fetch enabled only in that setup child). Sets only OMP_KIT_OMP_SRC_CACHE and
    leaves the consumer FETCH=0 refusal intact. Runs as a normal inherited-group
    subprocess so setup shares the unchanged outer deadline and cleanup; any
    failure refuses before the consumer runs, with the setup stderr retained.
    """
    kind = SDK_SUITE_KINDS.get(options.suite)
    if kind is None:
        return
    bun = shutil.which("bun", path=env_dict["PATH"])
    if bun is None:
        refuse("bun is unavailable for SDK source preparation")
    seed_home = scratch / "sdk-seed-home"
    cache_root = scratch / "omp-sdk-src"
    try:
        seed_home.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.chmod(seed_home, 0o700)
    except OSError as error:
        refuse("cannot create SDK seed home: " + str(error))
    seed_env = {
        "PATH": env_dict["PATH"],
        "HOME": str(seed_home),
        "TMPDIR": str(scratch),
        "TMP": str(scratch),
        "TEMP": str(scratch),
        "OMP_KIT_OMP_SRC_CACHE": str(cache_root),
        "OMP_KIT_OMP_SRC_FETCH": "1",
    }
    if "KIT_SDK_LIFECYCLE_VERSION" in env_dict:
        seed_env["KIT_SDK_LIFECYCLE_VERSION"] = env_dict["KIT_SDK_LIFECYCLE_VERSION"]
    seed_argv = [bun, "--no-env-file", str(helper.with_name("seed-sdk-source.ts")),
                 "--kind", kind, "--cache-root", str(cache_root)]
    reuse = env_dict.get("OMP_KIT_OMP_SRC_CACHE")
    if reuse:
        seed_argv += ["--reuse-root", reuse]
    try:
        completed = subprocess.run(seed_argv, cwd=str(scratch), env=seed_env,  # pysafe(subprocess-no-timeout): per-file kitlib_run owns the deadline and this inherited group, including setup
                                   stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    except OSError as error:
        refuse("SDK source preparation failed to start: " + str(error))
    if completed.stderr:
        sys.stderr.write(completed.stderr)
        sys.stderr.flush()
    if completed.returncode != 0:
        refuse("SDK source preparation failed for " + options.suite + " (rc=" + str(completed.returncode) + ")")
    try:
        rooted = json.loads(completed.stdout)
    except ValueError:
        refuse("SDK source preparation returned invalid JSON for " + options.suite)
    if not isinstance(rooted, str) or rooted not in {str(cache_root), reuse or ""}:
        refuse("SDK source preparation returned an unexpected cache root for " + options.suite)
    env_dict["OMP_KIT_OMP_SRC_CACHE"] = rooted

# The scratch-HOME/write fence remains opt-in: it hides operator OMP installs
# and changes umask. Environment allowlisting does not depend on that opt-in.
# Candidate-authored overrides after this boundary remain real test failures.
if os.environ.get("OMP_KIT_SUITE_HERMETIC_ENABLE") != "1":
    metrics = runpy.run_path(str(helper.with_name("suite-metrics.py")))
    inherited = metrics["suite_environment"]()
    # Generated harness paths, not caller authority.
    inherited["KITLIB_TMP_ROOT"] = str(archive / "var" / "agent-tmp")
    inherited["OMP_KIT_CASE_CWD"] = str(archive)
    # HELPERWORKDIR1 ompkit-x0tjq: declare the scratch as the permitted work root in BOTH modes, not only the
    # fenced one, so `runtime-adapter --workdir` allocates inside it instead of refusing a TMPDIR below the
    # release tree and silently falling back to /tmp. The path must be canonical: validate_work_root refuses a
    # work root reached through a symlink, and /var/folders is one on macOS (/var -> private/var).
    inherited["OMP_KIT_TEST_WORK_ROOT"] = os.path.realpath(scratch)
    inherited["KITROOT"] = str(archive)  # as in the fenced mode: suites address the archive under test
    if (archive / "bunfig.toml").is_file():
        inherited["BUN_CONFIG_FILE"] = str(archive / "bunfig.toml")
    for name in ("TMPDIR", "TMP", "TEMP"):
        inherited[name] = str(scratch)
    inherited["PYTHONPYCACHEPREFIX"] = str(pycache)
    # A runner's explicit --allow-env is a declared input in both modes (validated above against wrapper names).
    for name in options.allow_env:
        if name in os.environ:
            inherited[name] = os.environ[name]
    prepare_sdk_source(inherited)
    print("SUITE-HERMETIC suite=" + options.suite + " env=allowlisted fence=off-optin", flush=True)
    mark_exec()
    os.execvpe(command[0], command, inherited)

os.umask(0o077)

home = scratch / "home"
xdg_config = home / ".config"
xdg_cache = home / ".cache"
xdg_data = home / ".local" / "share"
xdg_state = home / ".local" / "state"
bun_install = scratch / "bun-install"
git_config = home / ".gitconfig"
for directory in (home, xdg_config, xdg_cache, xdg_data, xdg_state, bun_install):
    if directory.is_symlink():
        refuse("suite home contains a symlink: " + str(directory))
    try:
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.chmod(directory, 0o700)
    except OSError as error:
        refuse("cannot create suite home: " + str(error))
try:
    git_config.write_text(
        "[user]\n\tname = omp-kit tests\n\temail = omp-kit-tests@example.invalid\n"
        "[init]\n\tdefaultBranch = main\n",
        encoding="utf-8",
    )
    os.chmod(git_config, 0o600)
except OSError as error:
    refuse("cannot seed suite git config: " + str(error))

loopback_port_option = options.loopback_port
if loopback_port_option is None and os.environ.get("KIT_TEST_LOOPBACK_PORT"):
    try:
        loopback_port_option = int(os.environ["KIT_TEST_LOOPBACK_PORT"])
    except ValueError:
        refuse("invalid inherited suite loopback port")
if loopback_port_option is not None:
    if not 1024 <= loopback_port_option <= 65535 or loopback_port_option == 8765:
        refuse("invalid suite loopback port " + str(loopback_port_option))
    loopback_port = loopback_port_option
else:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.bind(("127.0.0.1", 0))
            loopback_port = probe.getsockname()[1]
    except OSError as error:
        refuse("cannot allocate suite loopback port: " + str(error))

original_path = os.environ.get("PATH") or "/usr/bin:/bin:/usr/sbin:/sbin"
path_prefix = ""
if sys.platform == "darwin":
    bindir = sysconfig.get_config_var("BINDIR")
    version = sysconfig.get_config_var("VERSION")
    python_executable = Path(bindir or "") / ("python" + str(version or ""))
    if not python_executable.is_file() or not os.access(python_executable, os.X_OK):
        python_executable = Path(sys.executable).resolve()
    if not python_executable.is_file() or not os.access(python_executable, os.X_OK):
        refuse("cannot locate the active Python executable for the suite PATH")
    python_tools = scratch / "bin"
    if python_tools.is_symlink():
        refuse("suite scratch bin directory is a symlink")
    python_tools.mkdir(mode=0o700, exist_ok=True)
    python_link = python_tools / "python3"
    if python_link.is_symlink():
        if python_link.resolve() != python_executable.resolve():
            refuse("suite scratch python3 link points elsewhere")
    elif python_link.exists():
        refuse("suite scratch python3 path is not a symlink")
    else:
        python_link.symlink_to(python_executable.resolve())

    inherited_git = shutil.which("git", path=original_path)
    if inherited_git and Path(inherited_git).resolve() == Path("/usr/bin/git"):
        developer_dirs = []
        xcode_select = Path("/usr/bin/xcode-select")
        if xcode_select.is_file():
            try:
                selected = subprocess.run(
                    [str(xcode_select), "-p"], check=True, capture_output=True,
                    text=True, timeout=5, env={"PATH": "/usr/bin:/bin"},
                ).stdout.strip()
                if selected:
                    developer_dirs.append(Path(selected))
            except (OSError, subprocess.SubprocessError):
                pass
        developer_dirs.extend((
            Path("/Applications/Xcode.app/Contents/Developer"),
            Path("/Library/Developer/CommandLineTools"),
        ))
        developer_git = None
        for developer_dir in developer_dirs:
            candidate = developer_dir / "usr" / "bin" / "git"
            if candidate.is_file() and os.access(candidate, os.X_OK):
                developer_git = candidate.resolve()
                break
        if developer_git is None:
            refuse("system git is an xcrun shim and no developer Git executable was found")
        git_link = python_tools / "git"
        if git_link.is_symlink():
            if git_link.resolve() != developer_git:
                refuse("suite scratch git link points elsewhere")
        elif git_link.exists():
            refuse("suite scratch git path is not a symlink")
        else:
            git_link.symlink_to(developer_git)
    path_prefix = str(python_tools) + os.pathsep

path_value = path_prefix + original_path
lang_value = os.environ.get("LANG") or "C"
env = {
    "PATH": path_value,
    "TMPDIR": str(scratch),
    "TMP": str(scratch),
    "TEMP": str(scratch),
    "LANG": lang_value,
    "HOME": str(home),
    "XDG_CONFIG_HOME": str(xdg_config),
    "XDG_CACHE_HOME": str(xdg_cache),
    "XDG_DATA_HOME": str(xdg_data),
    "XDG_STATE_HOME": str(xdg_state),
    "OMP_KIT_CC": "0",
    "GIT_CONFIG_GLOBAL": str(git_config),
    "GIT_CONFIG_NOSYSTEM": "1",
    "GIT_CEILING_DIRECTORIES": str(archive.parent),
    "GIT_TERMINAL_PROMPT": "0",
    "BUN_INSTALL": str(bun_install),
    "KITLIB_TMP_ROOT": str(scratch),
    "KITROOT": str(archive),
    "OMP_KIT_CASE_CWD": str(archive),
    "OMP_KIT_TEST_WORK_ROOT": str(scratch),
    "OMP_KIT_OMP_SRC_FETCH": "0",
    "OMP_KIT_DISK_OBSERVER": "statfs",
    "KIT_TEST_LOOPBACK_PORT": str(loopback_port),
    "PYTHONPYCACHEPREFIX": str(pycache),
}
env.update(thread_caps)
bun_config = archive / "bunfig.toml"
if bun_config.is_file():
    env["BUN_CONFIG_FILE"] = str(bun_config)
for name in options.allow_env:
    if name in os.environ:
        env[name] = os.environ[name]
prepare_sdk_source(env)

allow_names = sorted(env)
policy = "\n".join((
    "(version 1)",
    "(allow default)",
    "(allow file-write* (subpath " + json.dumps(str(scratch)) + "))",
    "(allow file-write* (subpath " + json.dumps(str(archive)) + "))",
    '(allow file-write-data (literal "/dev/null"))',
    '(allow network-bind (local tcp "localhost:' + str(loopback_port) + '"))',
    '(allow network-inbound (local tcp "localhost:' + str(loopback_port) + '"))',
    '(allow network-outbound (remote tcp "localhost:' + str(loopback_port) + '"))',
    "(deny file-write*)",
    "(deny network*)",
))
policy_digest = hashlib.sha256(policy.encode("utf-8")).hexdigest()
# With the scrub enabled, the macOS write/network fence is a second opt-in (OMP_KIT_SUITE_FENCE_ENABLE=1).
# Measured 2026-10-30 in exact exports: a fenced suite cannot exec setuid /bin/ps, a nested sandbox-exec fails
# rc 71, and loopback/unix-socket binds, test-runner.test.ts and kitlib_ratchet_test.py break under it.
# full-suite-verdict-incomplete.test.sh enables both and keeps proving the fence's write and network denials.
if sys.platform == "darwin" and os.environ.get("OMP_KIT_SUITE_FENCE_ENABLE") == "1":
    sandbox = "/usr/bin/sandbox-exec"
    if not Path(sandbox).is_file():
        refuse("macOS sandbox-exec is unavailable")
    executable = [sandbox, "-p", policy, *command]
    fence = "darwin-write-network"
else:
    executable = command
    fence = "darwin-off-optin" if sys.platform == "darwin" else "platform-default"

print("SUITE-HERMETIC suite=" + options.suite
      + " allow=" + ",".join(allow_names)
      + " home=" + json.dumps(str(home))
      + " fence=" + fence
      + " policy_sha256=" + policy_digest
      + " loopback_port=" + str(loopback_port), flush=True)
mark_exec()
os.execvpe(executable[0], executable, env)
PY

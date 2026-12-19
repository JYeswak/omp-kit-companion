#!/bin/sh
# Project an identified native caller into the br shim at pane startup.
# This helper never registers, adopts aliases, rewrites identities or changes
# leases. The pane root process environment is the identity proof: its
# AGENT_NAME token (read from /bin/ps eww, never printed) must equal --agent.
#   projection=$(scripts/agent-spawn-env.sh --agent NAME) && eval "$projection"
# With FLEET_MAIL_BACKEND=board the projection also exports BOARD_URL (config
# key [board] url in the fleet overlay, default http://127.0.0.1:4178/api/board)
# and BOARD_PROFILE (the seat's Agent Mail name) for the Board CLI; unset or am
# leaves the projection unchanged. --board-env prints only those exports, with
# no pane proof: the seat's own name is still required.
# The actual tmux socket/pane/process ancestry, process start and project must
# agree before any shim is installed. Other carriers remain unsupported.
set -u

fail() {
	printf 'agent-spawn-env: %s\n' "$1" >&2
	exit 4
}

KIT_ROOT=""
AGENT=""
PROJECT=""
BOARD_ONLY=0
while [ $# -gt 0 ]; do
	case "$1" in
		--agent|--kit-root|--project)
			[ $# -ge 2 ] || fail "an option value is required"
			case "$1" in
				--agent) AGENT=$2 ;;
				--kit-root) KIT_ROOT=$2 ;;
				--project) PROJECT=$2 ;;
			esac
			shift 2 ;;
		--board-env) BOARD_ONLY=1; shift ;;
		--) shift; break ;;
		*) fail "usage: agent-spawn-env.sh --agent NAME [--project REPO] [--kit-root DIR] [--board-env]" ;;
	esac
done
if [ -z "$AGENT" ]; then
	fail "a pane identity is required (--agent NAME)"
fi
nl='
'
case "$AGENT" in
	*"$nl"*) fail "AGENT_NAME must be one line" ;;
esac
board_projection() {
	case "${FLEET_MAIL_BACKEND:-}" in
		""|am) return 0 ;;
		board) ;;
		*) fail "FLEET_MAIL_BACKEND must be am or board" ;;
	esac
	command -v python3 >/dev/null 2>&1 || fail "ACTOR_SOURCE_UNAVAILABLE python3 is required"
	python3 - "$AGENT" <<'PY'
from __future__ import annotations

import os
import re
import shlex
import sys

DEFAULT_URL = "http://127.0.0.1:4178/api/board"
agent = sys.argv[1]
# Board profile names: a letter, then up to 31 letters, digits or hyphens.
if not re.fullmatch(r"[A-Za-z][A-Za-z0-9-]{0,31}", agent):
    print("agent-spawn-env: BOARD_PROFILE_INVALID: the Agent Mail name is not a valid Board profile", file=sys.stderr)
    sys.exit(4)
url = DEFAULT_URL
home = os.environ.get("HOME", "")
override = os.environ.get("OMP_KIT_FLEET_CONFIG", "")
xdg = os.environ.get("XDG_CONFIG_HOME", "")
config = override or os.path.join(xdg if xdg.startswith("/") else os.path.join(home, ".config"), "omp-kit", "fleet.toml")
try:
    with open(config, encoding="utf-8") as handle:
        lines = handle.read().splitlines()
except FileNotFoundError:
    lines = []
except (OSError, UnicodeError):
    print("agent-spawn-env: BOARD_URL_CONFIG_UNREADABLE: fleet overlay is unreadable", file=sys.stderr)
    sys.exit(4)
# Only the one key is read: python3 here may predate tomllib.
in_board = False
for line in lines:
    text = line.strip()
    if text.startswith("["):
        in_board = text == "[board]"
    elif in_board:
        match = re.fullmatch(r'url\s*=\s*"([^"\\]*)"\s*(?:#.*)?', text)
        if match:
            url = match.group(1)
if not isinstance(url, str) or not re.fullmatch(r"https?://[^\s'\"]+", url):
    print("agent-spawn-env: BOARD_URL_INVALID: [board] url must be an http(s) URL", file=sys.stderr)
    sys.exit(4)
print(f"export BOARD_URL={shlex.quote(url)}")
print(f"export BOARD_PROFILE={shlex.quote(agent)}")
PY
}
if [ "$BOARD_ONLY" = 1 ]; then
	board_projection || exit 4
	exit 0
fi
BOARD_EXPORTS=$(board_projection) || exit 4
if [ -z "$KIT_ROOT" ]; then
	KIT_ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P) || fail "cannot resolve kit root"
fi
SHIM="$KIT_ROOT/scripts/br-shim.sh"
if [ ! -f "$SHIM" ]; then
	fail "br shim missing at $SHIM"
fi
BINDIR="${HOME:-}/.local/share/omp-kit/agent-bin"
if [ -z "${HOME:-}" ] || [ "$HOME" = "/" ]; then
	fail "HOME is unset or root; refusing to install the pane shim"
fi
command -v python3 >/dev/null 2>&1 || fail "ACTOR_SOURCE_UNAVAILABLE python3 is required"
projection=$(python3 - "$AGENT" "$PROJECT" "$BINDIR" <<'PY'
from __future__ import annotations

import json
import os
from pathlib import Path
import shlex
import stat
import subprocess
import sys


def refuse(code: str) -> None:
    print(f"agent-spawn-env: {code}; no actor projected", file=sys.stderr)
    sys.exit(4)


def native(args: list[str]) -> str:
    try:
        result = subprocess.run(
            args, capture_output=True, text=True, timeout=5, check=False,
        )
    except (OSError, subprocess.TimeoutExpired, UnicodeError):
        refuse("ACTOR_SOURCE_UNAVAILABLE")
    if result.returncode != 0:
        refuse("ACTOR_SOURCE_UNAVAILABLE")
    return result.stdout


agent, project_arg, bindir = sys.argv[1:]
if os.environ.get("TERN_PANE") or os.environ.get("HERDR_PANE_ID"):
    refuse("ACTOR_SOURCE_UNSUPPORTED")
pane = os.environ.get("TMUX_PANE", "")
tmux = os.environ.get("TMUX", "").rsplit(",", 2)
if not (pane.startswith("%") and pane[1:].isascii() and pane[1:].isdecimal()
        and len(tmux) == 3 and Path(tmux[0]).is_absolute()):
    refuse("ACTOR_SOURCE_UNAVAILABLE")
socket = str(Path(tmux[0]).resolve())
try:
    if not stat.S_ISSOCK(os.stat(socket).st_mode):
        refuse("ACTOR_SOURCE_UNAVAILABLE")
    project = Path(project_arg or native(
        ["git", "rev-parse", "--show-toplevel"]).strip()).resolve(strict=True)
    cwd = Path.cwd().resolve()
except (OSError, RuntimeError, ValueError):
    refuse("ACTOR_PROJECT_MISMATCH")
if not project.is_dir() or not cwd.is_relative_to(project):
    refuse("ACTOR_PROJECT_MISMATCH")


def frame() -> tuple[str, ...]:
    fields = native([
        "tmux", "-S", socket, "display-message", "-t", pane, "-p",
        "#{session_name}\t#{window_index}\t#{pane_index}\t#{pane_id}\t"
        "#{pane_pid}\t#{socket_path}\t#{pane_current_path}",
    ]).rstrip("\n").split("\t")
    if (len(fields) != 7 or fields[3] != pane or not fields[4].isdecimal()
            or str(Path(fields[5]).resolve()) != socket):
        refuse("ACTOR_CALLER_MISMATCH")
    if not Path(fields[6]).resolve().is_relative_to(project):
        refuse("ACTOR_PROJECT_MISMATCH")
    return tuple(fields)


def own_ancestor(root_pid: int) -> bool:
    pid = os.getpid()
    for _ in range(64):
        if pid == root_pid:
            return True
        if pid <= 1:
            return False
        parent = native(["ps", "-p", str(pid), "-o", "ppid="]).strip()
        if not parent.isdecimal():
            return False
        pid = int(parent)
    return False


before = frame()
root_pid = int(before[4])
if not own_ancestor(root_pid):
    refuse("ACTOR_CALLER_MISMATCH")
process = native(["ps", "-p", str(root_pid), "-o", "uid=,lstart="]).strip()
uid_start = process.split(maxsplit=1)
if len(uid_start) != 2 or uid_start[0] != str(os.geteuid()):
    refuse("ACTOR_CALLER_MISMATCH")


def parse_process_env(text: str, command: str) -> tuple[str, str | None] | None:
    line = text.strip()
    lstart: list[str] = []
    at = 0
    while len(lstart) < 5:
        while at < len(line) and line[at] == " ":
            at += 1
        if at >= len(line):
            return None
        end = line.find(" ", at)
        stop = len(line) if end < 0 else end
        lstart.append(line[at:stop])
        at = stop
    while at < len(line) and line[at] == " ":
        at += 1
    if not line.startswith(command, at):
        return None
    at += len(command)
    if at < len(line) and line[at] != " ":
        return None
    agent_name: str | None = None
    agent_name_seen = False
    for field in line[at:].split(" "):
        if not field.startswith("AGENT_NAME="):
            continue
        if agent_name_seen:
            return None
        agent_name_seen = True
        value = field[len("AGENT_NAME="):]
        agent_name = value if value else None
    return " ".join(lstart), agent_name


process_text = native([
    "/bin/ps", "eww", "-p", str(root_pid), "-o", "lstart=", "-o", "command=",
])
process_command = native(["/bin/ps", "-p", str(root_pid), "-o", "command="]).rstrip("\n")
if not process_command:
    refuse("ACTOR_SOURCE_UNAVAILABLE")
parsed = parse_process_env(process_text, process_command)
if parsed is None or parsed[1] is None:
    refuse("ACTOR_SOURCE_UNAVAILABLE")
if parsed[1] != agent:
    refuse("ACTOR_MISMATCH")
after = frame()
if (before != after or not own_ancestor(root_pid)
        or process != native(["ps", "-p", str(root_pid), "-o", "uid=,lstart="]).strip()):
    refuse("ACTOR_CALLER_REBOUND")
provenance = {
    "schema_version": "omp-kit.agent-spawn-env.v2",
    "source": "process-env", "binding": "caller-process-env",
    "project": str(project), "pane": pane, "socket": socket,
    "pane_pid": root_pid, "process_start": uid_start[1],
    "process_start_source": "ps-lstart-seconds",
}
# The seconds lstart marker is not a claim of microsecond PID-reuse protection.
print(f"export AGENT_NAME={shlex.quote(agent)}")
print(f'export PATH={shlex.quote(bindir)}:"$PATH"')
print("# native actor source: " + json.dumps(provenance, ensure_ascii=True, sort_keys=True))
PY
) || exit 4
mkdir -p "$BINDIR" || fail "cannot create $BINDIR"
ln -sf "$SHIM" "$BINDIR/br" || fail "cannot link the br shim"
if [ ! -x "$BINDIR/br" ]; then
	fail "pane shim is not executable at $BINDIR/br"
fi
if ! PATH="$BINDIR:$PATH" command -v br >/dev/null 2>&1; then
	fail "shim not first on PATH after install"
fi
if [ "$(PATH="$BINDIR:$PATH" command -v br)" != "$BINDIR/br" ]; then
	fail "another br shadows the pane shim"
fi
REAL_BIN=$(PATH=$(printf '%s' "$PATH" | awk -v RS=: -v self="$BINDIR" '$0 != self' | paste -sd: -) command -v br) || REAL_BIN=""
if [ -z "$REAL_BIN" ]; then
	fail "no real br beyond the pane shim on PATH"
fi
# OVNFSHIJACK1 (ompkit-o4x0w): the ovnfs shim rides in the same agent-bin so a pane's ovnfs command can never start a
# second daemon that takes the live checkout mount. ovnfs is optional: with none beyond agent-bin on PATH there is
# nothing to guard, and a stale link is removed so a pane never resolves a shim that has no real binary to exec.
OVNFS_SHIM="$KIT_ROOT/scripts/ovnfs-shim.sh"
REAL_OVNFS=$(PATH=$(printf '%s' "$PATH" | awk -v RS=: -v self="$BINDIR" '$0 != self' | paste -sd: -) command -v ovnfs) || REAL_OVNFS=""
if [ -f "$OVNFS_SHIM" ] && [ -n "$REAL_OVNFS" ]; then
	ln -sf "$OVNFS_SHIM" "$BINDIR/ovnfs" || fail "cannot link the ovnfs shim"
	if [ "$(PATH="$BINDIR:$PATH" command -v ovnfs)" != "$BINDIR/ovnfs" ]; then
		fail "another ovnfs shadows the pane shim"
	fi
else
	rm -f "$BINDIR/ovnfs"
fi
printf '%s\n' "$projection"
[ -z "$BOARD_EXPORTS" ] || printf '%s\n' "$BOARD_EXPORTS"

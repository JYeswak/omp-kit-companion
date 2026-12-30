#!/bin/sh
# runtime-adapter.sh [private-stage-options] <allowlisted-script> [args...]
# runtime-adapter.sh --workdir [RUN_PID]
# runtime-adapter.sh --validate-work-root
# Packaged scripts never discover or execute a host bun from PATH.
set -u

# WORKROOTLEAK1: omp's embedded bare `sh` reports a virtual 10-digit $$ that ps cannot see; re-exec through the
# kernel for a real pid (kernel pids fit the owner parser's 7 digits). exec /bin/sh preserves this exact argv and
# the pid lifecycle rather than naming a long-lived ancestor.
case "$$" in ??????????*) exec /bin/sh "$0" "$@" ;; esac

HERE=$(CDPATH='' cd -- "$(dirname "$0")" && pwd -P) || exit 2
ROOT=$(CDPATH='' cd -- "$HERE/.." && pwd -P) || exit 2

# WORKROOTLEAK1: ps lives in /bin on macOS and /usr/bin on Linux; resolve once rather than hardcode one.
PS_BIN=/bin/ps
[ -x "$PS_BIN" ] || PS_BIN=/usr/bin/ps

die() {
  echo "runtime-adapter: $*" >&2
  exit 2
}

system_tmp_root() {
  case "$(/usr/bin/uname -s)" in
    Darwin) base=$(/usr/bin/getconf DARWIN_USER_TEMP_DIR 2>/dev/null) || return 1 ;;
    Linux) base=/tmp ;;
    *) return 1 ;;
  esac
  [ -n "$base" ] && [ -d "$base" ] || return 1
  CDPATH='' cd -- "$base" && pwd -P
}

private_temp_contains() {
  candidate=$1
  if [ -n "${OMP_KIT_TEST_WORK_ROOT:-}" ]; then
    case "$candidate" in "$caller_work_root"/*) return 0 ;; esac
    return 1
  fi
  primary=$(system_tmp_root) || return 1
  case "$candidate" in "$primary"/*) return 0 ;; esac
  if [ "$(/usr/bin/uname -s)" = Darwin ] && [ -d /private/tmp ]; then
    shared_tmp=$(CDPATH='' cd -- /private/tmp && pwd -P) || return 1
    case "$candidate" in "$shared_tmp"/*) return 0 ;; esac
  fi
  return 1
}

private_owner_mode() {
  directory=$1
  if [ "$(/usr/bin/uname -s)" = Darwin ]; then
    owner=$(/usr/bin/stat -f '%u' "$directory" 2>/dev/null) || return 1
    mode=$(/usr/bin/stat -f '%Lp' "$directory" 2>/dev/null) || return 1
  else
    owner=$(/usr/bin/stat -c '%u' "$directory" 2>/dev/null) || return 1
    mode=$(/usr/bin/stat -c '%a' "$directory" 2>/dev/null) || return 1
  fi
  [ "$owner" = "$(/usr/bin/id -u)" ] && [ "$mode" = 700 ]
}

# proc_field PID FIELD: one ps field (ppid, lstart, comm) as LC_ALL=C ps prints it. A macOS suite
# fence cannot exec the setuid /bin/ps ("Operation not permitted"), so fall back to libproc for the
# same process facts. The fallback keeps the owner incarnation readable to the reaper: lstart is
# formatted exactly as ps prints it, comm is the same executable path, and ppid is the kernel parent.
proc_field() {
	pf_pid=$1
	pf_field=$2
	pf_value=$(LC_ALL=C "$PS_BIN" -p "$pf_pid" -o "$pf_field=" 2>/dev/null) || pf_value=
	if [ -n "$pf_value" ]; then
		printf '%s\n' "$pf_value"
		return 0
	fi
	[ "$(/usr/bin/uname -s)" = Darwin ] || return 1
	command -v python3 >/dev/null 2>&1 || return 1
	LC_ALL=C python3 - "$pf_pid" "$pf_field" <<'PY'
import ctypes
import sys
import time

pid = int(sys.argv[1])
field = sys.argv[2]
libproc = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)


class BsdInfo(ctypes.Structure):
    _fields_ = [
        ("pbi_flags", ctypes.c_uint32), ("pbi_status", ctypes.c_uint32),
        ("pbi_xstatus", ctypes.c_uint32), ("pbi_pid", ctypes.c_uint32),
        ("pbi_ppid", ctypes.c_uint32), ("pbi_uid", ctypes.c_uint32),
        ("pbi_gid", ctypes.c_uint32), ("pbi_ruid", ctypes.c_uint32),
        ("pbi_rgid", ctypes.c_uint32), ("pbi_svuid", ctypes.c_uint32),
        ("pbi_svgid", ctypes.c_uint32), ("rfu_1", ctypes.c_uint32),
        ("pbi_comm", ctypes.c_char * 16), ("pbi_name", ctypes.c_char * 32),
        ("pbi_nfiles", ctypes.c_uint32), ("pbi_pgid", ctypes.c_uint32),
        ("pbi_pjobc", ctypes.c_uint32), ("e_tdev", ctypes.c_uint32),
        ("e_tpgid", ctypes.c_uint32), ("pbi_nice", ctypes.c_int32),
        ("pbi_start_tvsec", ctypes.c_uint64), ("pbi_start_tvusec", ctypes.c_uint64),
    ]


info = BsdInfo()
if libproc.proc_pidinfo(pid, 3, 0, ctypes.byref(info), ctypes.sizeof(info)) != ctypes.sizeof(info):
    raise SystemExit(1)
if field == "ppid":
    print(info.pbi_ppid)
elif field == "lstart":
    print(time.strftime("%a %b %e %H:%M:%S %Y", time.localtime(info.pbi_start_tvsec)))
elif field == "comm":
    path = ctypes.create_string_buffer(4096)
    if libproc.proc_pidpath(pid, path, ctypes.sizeof(path)) > 0:
        print(path.value.decode("utf-8", "replace"))
    else:
        name = info.pbi_comm.decode("utf-8", "replace").strip()
        if not name:
            raise SystemExit(1)
        print(name)
else:
    raise SystemExit(1)
PY
	pf_rc=$?
	[ "$pf_rc" -eq 0 ] || return 1
}

same_uid() {
  if [ "$(/usr/bin/uname -s)" = Darwin ]; then
    file_uid=$(/usr/bin/stat -f '%u' "$1" 2>/dev/null) || return 1
  else
    file_uid=$(/usr/bin/stat -c '%u' "$1" 2>/dev/null) || return 1
  fi
  [ "$file_uid" = "$(/usr/bin/id -u)" ]
}

# owner_json_repo BODY: scan a flat one-level JSON object, as `omp-kit scratch new` writes it, key by key.
# Sets repo_count to the number of "repo" keys and marker_repo to the last one's string value; any shape
# outside that grammar (nesting, a backslash escape, a value where a key belongs, trailing text) returns 1
# so the caller refuses. Values are never mistaken for keys: `"label":"repo"` is a label.
owner_json_repo() {
  repo_count=0; marker_repo=
  json_rest=${1#\{}
  while :; do
    json_rest=${json_rest#"${json_rest%%[![:space:]]*}"}
    case "$json_rest" in '}'*) break ;; '"'*) json_rest=${json_rest#\"} ;; *) return 1 ;; esac
    case "$json_rest" in *'"'*) ;; *) return 1 ;; esac
    json_key=${json_rest%%\"*}; json_rest=${json_rest#*\"}
    json_rest=${json_rest#"${json_rest%%[![:space:]]*}"}
    case "$json_rest" in :*) json_rest=${json_rest#:} ;; *) return 1 ;; esac
    json_rest=${json_rest#"${json_rest%%[![:space:]]*}"}
    case "$json_rest" in
      '"'*)
        json_rest=${json_rest#\"}
        case "$json_rest" in *'"'*) ;; *) return 1 ;; esac
        json_value=${json_rest%%\"*}; json_rest=${json_rest#*\"}; json_string=1 ;;
      *)
        json_value=${json_rest%%[,\}]*}
        json_rest=${json_rest#"$json_value"}
        json_value=${json_value%"${json_value##*[![:space:]]}"}
        # A bare value is a scalar (number, true, false, null): a nested object or array is not this grammar.
        case "$json_value" in ''|*[!0-9A-Za-z.+-]*) return 1 ;; esac
        json_string=0 ;;
    esac
    if [ "$json_key" = repo ]; then
      repo_count=$((repo_count + 1))
      if [ "$json_string" = 1 ]; then marker_repo=$json_value; else marker_repo=; fi
    fi
    json_rest=${json_rest#"${json_rest%%[![:space:]]*}"}
    case "$json_rest" in ,*) json_rest=${json_rest#,} ;; '}'*) ;; *) return 1 ;; esac
  done
  json_rest=${json_rest#\}}
  json_rest=${json_rest#"${json_rest%%[![:space:]]*}"}
  [ -z "$json_rest" ]
}

validate_work_root() {
  case "${OMP_KIT_TEST_WORK_ROOT:-}" in /*) ;; *) die "OMP_KIT_TEST_WORK_ROOT must be absolute" ;; esac
  case "${OMP_KIT_CASE_CWD:-}" in /*) ;; *) die "OMP_KIT_CASE_CWD must be an absolute caller workspace" ;; esac
  caller_repo=$(CDPATH='' cd -- "$OMP_KIT_CASE_CWD" 2>/dev/null && pwd -P) || die "caller workspace is unavailable"
  checked_path=$OMP_KIT_TEST_WORK_ROOT
  while [ "$checked_path" != / ]; do
    [ ! -L "$checked_path" ] || die "OMP_KIT_TEST_WORK_ROOT must not contain symlinks"
    checked_path=$(dirname "$checked_path")
  done
  caller_work_root=$(CDPATH='' cd -- "$OMP_KIT_TEST_WORK_ROOT" 2>/dev/null && pwd -P) || die "OMP_KIT_TEST_WORK_ROOT is unavailable"
  case "$caller_work_root" in "$caller_repo/var/agent-tmp"/*) ;; *) die "OMP_KIT_TEST_WORK_ROOT must resolve under $caller_repo/var/agent-tmp" ;; esac
  same_uid "$caller_work_root" || die "OMP_KIT_TEST_WORK_ROOT must be owned by this user"
  marker="$caller_work_root/.owner"
  if [ ! -f "$marker" ] || [ -L "$marker" ]; then
    die "OMP_KIT_TEST_WORK_ROOT needs a regular nonsymlink .owner marker"
  fi
  same_uid "$marker" || die "OMP_KIT_TEST_WORK_ROOT .owner must be owned by this user"
  marker_repo=; repo_count=0
  marker_text=$(/bin/cat -- "$marker") || die "OMP_KIT_TEST_WORK_ROOT .owner must be readable"
  marker_body=${marker_text#"${marker_text%%[![:space:]]*}"}
  case "$marker_body" in
    '{'*)
      # JSON form, as `omp-kit scratch new` writes it: one flat object with exactly one "repo" key whose string
      # value is the caller. Escapes are never decoded, so any backslash is refused (fail closed).
      case "$marker_body" in
        *\\*) repo_count=0 ;;
        *) owner_json_repo "$marker_body" || repo_count=0 ;;
      esac
      ;;
    *)
      while IFS= read -r owner_line || [ -n "$owner_line" ]; do
        case "$owner_line" in repo=*) marker_repo=${owner_line#repo=}; repo_count=$((repo_count + 1)) ;; esac
      done < "$marker"
      ;;
  esac
  # HELPERWORKDIR1 ompkit-x0tjq: compare canonical paths, not textual ones. kitlib_tmp records repo= with the
  # shell's logical pwd, while caller_repo is resolved with `pwd -P`, so on macOS a scratch under /var/folders
  # wrote repo=/var/... and this comparison saw /private/var/... and refused a work root it had just written.
  marker_repo_resolved=$(CDPATH='' cd -- "$marker_repo" 2>/dev/null && pwd -P) || marker_repo_resolved=
  if [ "$repo_count" != 1 ] || [ -z "$marker_repo" ] || [ "$marker_repo_resolved" != "$caller_repo" ]; then
    die "OMP_KIT_TEST_WORK_ROOT .owner repo must match the caller workspace"
  fi
}

caller_work_root=; caller_repo=
if [ "${OMP_KIT_TEST_WORK_ROOT+x}" = x ]; then
  validate_work_root
fi
if [ "${1:-}" = --validate-work-root ]; then
  [ "$#" -eq 1 ] || die "--validate-work-root takes no arguments"
  [ -n "$caller_work_root" ] || die "OMP_KIT_TEST_WORK_ROOT is required"
  printf '%s\n' "$caller_work_root"
  exit 0
fi

new_workdir() {
	# WORKROOTLEAK1: the owner is the run process that asked, never an inherited override: its pid arrives
	# as the optional argument or is the actual parent shell. Its start time and command are read first and
	# the call fails closed, so the dir the reaper judges always names a process it can re-prove.
	owner_pid=$1
	case "$owner_pid" in
		''|*[!0123456789]*|0|1) die "--workdir owner pid must be a decimal pid greater than 1" ;;
	esac
	[ "${#owner_pid}" -le 7 ] || die "--workdir owner pid must be at most 7 digits"
	# The owner names a real caller: it must be this adapter's shell or one of its ancestors, so a stale
	# or unrelated pid cannot be handed in. At most eight hops, then refuse.
	# HELPERWORKDIR1 ompkit-x0tjq: the immediate parent IS the process that invoked this adapter, so it is an
	# owner by construction and needs no ps proof. The walk below exists for DEEPER callers, and it cannot run
	# under the macOS write fence, where a fenced suite cannot exec setuid /bin/ps - measured on a fenced
	# helper: `runtime-adapter: owner pid N is not this adapter's shell or an ancestor` for its own direct
	# parent. Accepting $PPID grants nothing a ps-proven ancestor walk would not, because the caller cannot
	# choose its own parent.
	ancestor=$$; hops=0; owner_found=0
	[ "$owner_pid" = "$PPID" ] && owner_found=1
	while [ "$hops" -lt 8 ] && [ "$owner_found" -eq 0 ]; do
		if [ "$ancestor" = "$owner_pid" ]; then owner_found=1; break; fi
		ancestor=$(proc_field "$ancestor" ppid) || break
		ancestor=$(printf '%s' "$ancestor" | tr -d '[:space:]')
		case "$ancestor" in ''|*[!0123456789]*) break ;; esac
		hops=$((hops + 1))
	done
	[ "$owner_found" = 1 ] || die "owner pid $owner_pid is not this adapter's shell or an ancestor"
	# Explicit caller scratch never falls back to system temp. Default off-fleet
	# behavior still honors TMPDIR outside the release tree.
	if [ -n "$caller_work_root" ]; then
		base=$caller_work_root
	else
		base="${TMPDIR:-/tmp}" # tempsafe: selects the parent-owned --workdir root; the parent removes the dir
		base_real=$(CDPATH='' cd -- "$base" 2>/dev/null && pwd -P) || base_real=""
		root_real=$(CDPATH='' cd -- "$ROOT" && pwd -P) || die "cannot resolve release root"
		case "$base_real" in
		"$root_real"|"$root_real"/*)
			echo "runtime-adapter: TMPDIR ($base) is inside the release tree; falling back to /tmp" >&2
			base=/tmp ;;
		esac
		if [ -z "$base" ] || [ ! -d "$base" ]; then
			die "no usable temporary root (TMPDIR=${TMPDIR:-<unset>})" # tempsafe: refusal message, creates nothing
		fi
	fi
	# The reaper re-proves this incarnation against ps, so both fields must be read here and be non-empty.
	process_start=$(proc_field "$owner_pid" lstart) || die "cannot read start time of owner pid $owner_pid"
	process_start=$(printf '%s' "$process_start" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
	[ -n "$process_start" ] || die "owner pid $owner_pid has no readable start time"
	argv0=$(proc_field "$owner_pid" comm) || die "cannot read command of owner pid $owner_pid"
	argv0=$(printf '%s' "$argv0" | tr -d '\r\n' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
	[ -n "$argv0" ] || die "owner pid $owner_pid has no readable command"
	umask 077
	work=$(/usr/bin/mktemp -d "$base/omp-kit-work.XXXXXXXX") || die "cannot create private work directory under $base" # tempsafe: --workdir hands this dir to the parent named in its .owner, which removes it; kitlib here would remove it at once
	/bin/chmod 700 "$work" || die "cannot restrict private work directory $work"
	work=$(CDPATH='' cd -- "$work" && pwd -P) || die "cannot resolve private work directory"
	printf 'pid=%s\nprocess_start=%s\nlabel=omp-kit-work\nrepo=%s\ncreated_at=%s\nargv0=%s\n' \
		"$owner_pid" "$process_start" "${caller_repo:-$ROOT}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$argv0" >"$work/.owner" ||
		die "cannot write owner record in $work"
	printf '%s\n' "$work"
}

# WORKROOTLEAK1: a native, mock-free selftest. It allocates a real work dir exactly as a caller would, verifies the
# .owner it wrote against this process's own ps incarnation and the private modes, then removes only that marker and
# rmdirs the otherwise empty dir. GREEN prints only after the dir is gone.
adapter_selftest() {
	selftest_work=$(new_workdir "$$") || die "--selftest could not allocate a work dir"
	# Best effort on any error: remove only this allocation's marker and its now-empty dir; tolerate an already-gone path.
	trap 'rm -f "$selftest_work/.owner" 2>/dev/null || :; rmdir "$selftest_work" 2>/dev/null || :' 0 HUP INT TERM
	selftest_marker="$selftest_work/.owner"
	if [ ! -f "$selftest_marker" ] || [ -L "$selftest_marker" ]; then
		die "--selftest .owner is not a regular file"
	fi
	selftest_pid=$(sed -n 's/^pid=//p' "$selftest_marker" | head -n 1)
	selftest_start=$(sed -n 's/^process_start=//p' "$selftest_marker" | head -n 1)
	selftest_label=$(sed -n 's/^label=//p' "$selftest_marker" | head -n 1)
	selftest_repo=$(sed -n 's/^repo=//p' "$selftest_marker" | head -n 1)
	selftest_argv0=$(sed -n 's/^argv0=//p' "$selftest_marker" | head -n 1)
	[ "$selftest_pid" = "$$" ] || die "--selftest .owner pid $selftest_pid is not $$"
	[ "$selftest_label" = "omp-kit-work" ] || die "--selftest .owner label is not omp-kit-work"
	case "$selftest_repo" in /*) ;; *) die "--selftest .owner repo is not absolute" ;; esac
	selftest_live_start=$(LC_ALL=C "$PS_BIN" -p "$$" -o lstart= 2>/dev/null) || die "--selftest cannot read its own start time"
	selftest_live_start=$(printf '%s' "$selftest_live_start" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
	if [ -z "$selftest_start" ] || [ "$selftest_start" != "$selftest_live_start" ]; then
		die "--selftest .owner start does not match ps"
	fi
	selftest_live_argv0=$(LC_ALL=C "$PS_BIN" -p "$$" -o comm= 2>/dev/null) || die "--selftest cannot read its own command"
	selftest_live_argv0=$(printf '%s' "$selftest_live_argv0" | tr -d '\r\n' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
	# The gate pins shellcheck v0.9.0, which flags the A && B || C shape as SC2015; this is the same test.
	if [ -z "$selftest_argv0" ] || [ "$selftest_argv0" != "$selftest_live_argv0" ]; then
		die "--selftest .owner argv0 does not match ps"
	fi
	private_owner_mode "$selftest_work" || die "--selftest work dir is not owned mode 0700"
	if [ "$(/usr/bin/uname -s)" = Darwin ]; then
		selftest_marker_mode=$(/usr/bin/stat -f '%Lp' "$selftest_marker" 2>/dev/null) || die "--selftest cannot stat .owner"
	else
		selftest_marker_mode=$(/usr/bin/stat -c '%a' "$selftest_marker" 2>/dev/null) || die "--selftest cannot stat .owner"
	fi
	[ "$selftest_marker_mode" = 600 ] || die "--selftest .owner mode is not 0600"
	rm -f "$selftest_marker" || die "--selftest cannot remove its .owner"
	rmdir "$selftest_work" || die "--selftest work dir is not empty after removing .owner"
	[ ! -e "$selftest_work" ] || die "--selftest work dir still exists after rmdir"
	trap - 0 HUP INT TERM
	printf 'runtime-adapter SELFTEST: GREEN\n'
}

if [ "${1:-}" = --selftest ]; then
	[ "$#" -eq 1 ] || die "--selftest takes no arguments"
	adapter_selftest
	exit $?
fi

if [ "${1:-}" = --workdir ]; then
	# WORKROOTLEAK1: zero or one optional run pid; with no pid the owner is the actual invoking shell.
	case "$#" in
		1) new_workdir "$PPID" ;;
		2) case "$2" in -*) die "--workdir takes at most one run pid" ;; esac; new_workdir "$2" ;;
		*) die "--workdir takes at most one run pid" ;;
	esac
	exit $?
fi

work_set=0; scenario_set=0; log_set=0; port_set=0
work_dir=; scenario=; log_file=; port_file=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --work-dir|--scenario|--log|--port-file)
      [ "$#" -ge 2 ] || die "$1 needs a value"
      option=$1; value=$2; shift 2
      case "$option" in
        --work-dir) work_dir=$value; work_set=1 ;;
        --scenario) scenario=$value; scenario_set=1 ;;
        --log) log_file=$value; log_set=1 ;;
        --port-file) port_file=$value; port_set=1 ;;
      esac
      ;;
    *) script=$1; shift; break ;;
  esac
done
[ "${script:-}" ] || die "expected an allowlisted script path"
case "$script" in
  "$ROOT/scripts/rule-class.ts"|\
  "$ROOT/scripts/ttsr-harness.ts"|\
  "$ROOT/scripts/regex-budget.ts"|"$ROOT/scripts/regex-budget-ladder.ts"|\
  "$ROOT/scripts/check-flywheel-invariants.ts"|\
  "$ROOT/tests/live/lib.mjs"|\
  "$ROOT/tests/live/mock-model.mjs") ;;
  *) die "refusing unlisted packaged script: $script" ;;
esac
if [ ! -f "$script" ] || [ -L "$script" ]; then
  die "packaged script is absent or symlinked: $script"
fi

if [ "$work_set" = 1 ] || [ "$scenario_set" = 1 ] || [ "$log_set" = 1 ] || [ "$port_set" = 1 ]; then
  [ "$script" = "$ROOT/tests/live/mock-model.mjs" ] || die "live scenario options are only valid for mock-model.mjs"
fi

if [ -x "$ROOT/bin/omp-kit" ]; then
  executable="$ROOT/bin/omp-kit"
  if [ -z "${OMP:-}" ] || [ "$OMP" != "${OMP_BIN:-}" ] || [ "$OMP" != "${OMP_PATH:-}" ] || [ ! -x "$OMP" ]; then
    die "OMP launcher identity is missing or inconsistent"
  fi
  case "${OMP_SRC:-}" in /*) [ -d "$OMP_SRC" ] || die "validated OMP source is unavailable" ;; *) die "validated OMP_SRC must be absolute" ;; esac
  case "${HOME:-}" in */home) sandbox=${HOME%/home} ;; *) die "isolated HOME is required" ;; esac
  if [ "${TMPDIR:-}" != "$sandbox/tmp" ]; then # tempsafe: equality check, creates nothing
    die "child HOME/XDG/TMPDIR/Bun prefix are not one isolated sandbox"
  fi
  if [ "$HOME" != "$sandbox/home" ] || \
    [ "${XDG_CONFIG_HOME:-}" != "$sandbox/xdg-config" ] || \
    [ "${XDG_CACHE_HOME:-}" != "$sandbox/xdg-cache" ] || \
    [ "${XDG_DATA_HOME:-}" != "$sandbox/xdg-data" ] || \
    [ "${XDG_STATE_HOME:-}" != "$sandbox/xdg-state" ] || \
    [ "${BUN_INSTALL:-}" != "$sandbox/bun-install" ]; then
    die "child HOME/XDG/TMPDIR/Bun prefix are not one isolated sandbox"
  fi
  if [ ! -d "$sandbox" ] || [ -L "$sandbox" ]; then
    die "isolated sandbox root is absent or symlinked"
  fi
  sandbox_real=$(CDPATH='' cd -- "$sandbox" && pwd -P) || die "cannot resolve isolated sandbox"
# The P01 runtime creates each sandbox as a kitlib owned dir, omp-kit-runtime.<pid>.<6 [a-z0-9]>, or (older
# runtimes) with the mkdtemp prefix omp-kit-runtime-; caller-shaped XDG trees refuse.
  sandbox_name=${sandbox_real##*/}
  case "$sandbox_name" in
    omp-kit-runtime-*) ;;
    omp-kit-runtime.*)
      sandbox_pid=${sandbox_name#omp-kit-runtime.}
      sandbox_rand=${sandbox_pid#*.}
      sandbox_pid=${sandbox_pid%%.*}
      # Sets spelled out: bracket ranges follow the locale's collation in some shells.
      case "$sandbox_pid" in ''|*[!0123456789]*) die "sandbox was not created by embedded runtime" ;; esac
      case "$sandbox_rand" in ??????) ;; *) die "sandbox was not created by embedded runtime" ;; esac
      case "$sandbox_rand" in *[!abcdefghijklmnopqrstuvwxyz0123456789]*) die "sandbox was not created by embedded runtime" ;; esac
      ;;
    *) die "sandbox was not created by embedded runtime" ;;
  esac
  private_temp_contains "$sandbox_real" || die "isolated sandbox is outside the permitted temporary root"
  case "$sandbox_real" in "$ROOT"|"$ROOT"/*|"$HOME"|"$HOME"/*) die "isolated sandbox overlaps the release or HOME" ;; esac
  private_owner_mode "$sandbox_real" || die "sandbox must be owned by this user and mode 700"
  for directory in home tmp xdg-config xdg-cache xdg-data xdg-state bun-install; do
    if [ ! -d "$sandbox/$directory" ] || [ -L "$sandbox/$directory" ]; then
      die "sandbox directory is missing or symlinked: $directory"
    fi
  done

  work_real=
  if [ "$work_set" = 1 ]; then
    case "$work_dir" in /*) ;; *) die "--work-dir must be absolute" ;; esac
    if [ ! -d "$work_dir" ] || [ -L "$work_dir" ]; then
      die "--work-dir is absent or symlinked"
    fi
    work_real=$(CDPATH='' cd -- "$work_dir" && pwd -P) || die "cannot resolve --work-dir"
    private_temp_contains "$work_real" || die "--work-dir is outside the permitted temporary root"
    case "$work_real" in "$ROOT"|"$ROOT"/*|"$HOME"|"$HOME"/*) die "--work-dir overlaps the release or HOME" ;; esac
    private_owner_mode "$work_real" || die "--work-dir must be owned by this user and mode 700"
  fi

  for data_path in "$scenario" "$log_file" "$port_file"; do
    [ -n "$data_path" ] || continue
    [ "$work_set" = 1 ] || die "live scenario data requires --work-dir"
    case "$data_path" in "$work_real"/*) ;; *) die "live scenario data escaped --work-dir" ;; esac
  done
  if [ -n "$caller_work_root" ]; then
    set -- "OMP_KIT_TEST_WORK_ROOT=$caller_work_root" BUN_BE_BUN=1 "$executable" "$script" "$@"
  else
    set -- BUN_BE_BUN=1 "$executable" "$script" "$@"
  fi
  if [ "$script" = "$ROOT/scripts/ttsr-harness.ts" ] && \
    { [ "${OMP_KIT_TEST_CASE_REPORT+x}" = x ] || [ "${OMP_KIT_TEST_CASE_SCOPE+x}" = x ]; }; then
    case "${OMP_KIT_TEST_CASE_SCOPE:-}" in
      harness-gate|harness-selftest|cli-crosscheck|metamorphic-ratchet) ;;
      *) die "invalid native harness case-report scope" ;;
    esac
    [ "${OMP_KIT_TEST_CASE_REPORT:-}" = "$sandbox_real/case-reports/$OMP_KIT_TEST_CASE_SCOPE.jsonl" ] || \
      die "native case report escaped its owned sandbox"
    set -- "OMP_KIT_TEST_CASE_REPORT=$OMP_KIT_TEST_CASE_REPORT" "OMP_KIT_TEST_CASE_SCOPE=$OMP_KIT_TEST_CASE_SCOPE" "$@"
  fi
  exec /usr/bin/env -i \
    PATH="${PATH:-/usr/bin:/bin:/usr/sbin:/sbin}" \
    HOME="$HOME" USER="${USER:-}" LOGNAME="${LOGNAME:-}" \
    LANG="${LANG:-}" LC_ALL="${LC_ALL:-}" CI="${CI:-}" GITHUB_ACTIONS="${GITHUB_ACTIONS:-}" NO_COLOR="${NO_COLOR:-}" SHELL="${SHELL:-}" \
    TMPDIR="$sandbox/tmp" TMP="$sandbox/tmp" TEMP="$sandbox/tmp" \
    XDG_CONFIG_HOME="$XDG_CONFIG_HOME" XDG_CACHE_HOME="$XDG_CACHE_HOME" \
    XDG_DATA_HOME="$XDG_DATA_HOME" XDG_STATE_HOME="$XDG_STATE_HOME" \
    BUN_INSTALL="$BUN_INSTALL" \
    OMP="$OMP" OMP_BIN="$OMP" OMP_PATH="$OMP" OMP_SRC="$OMP_SRC" \
    OMP_KIT_CASE_CWD="${OMP_KIT_CASE_CWD:-}" \
    OMP_KIT_WORK_DIR="$work_real" \
    SCEN="$scenario" LOG="$log_file" PORTFILE="$port_file" \
    "$@"
fi

# A checkout is the only place where a separately installed Bun is an allowed fallback.
[ -e "$ROOT/.git" ] || die "embedded omp-kit executable missing; Bun fallback is source-checkout-only"
command -v bun >/dev/null 2>&1 || die "bun not found in contributor source checkout"
unset OMP_PROFILE OMP_KIT_WORK_DIR SCEN LOG PORTFILE BUN_BE_BUN
[ "$work_set" = 0 ] || { OMP_KIT_WORK_DIR=$work_dir; export OMP_KIT_WORK_DIR; }
[ "$scenario_set" = 0 ] || { SCEN=$scenario; export SCEN; }
[ "$log_set" = 0 ] || { LOG=$log_file; export LOG; }
[ "$port_set" = 0 ] || { PORTFILE=$port_file; export PORTFILE; }
exec bun run --no-env-file --config=/dev/null "$script" "$@"

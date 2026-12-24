#!/bin/sh
# ovnfs-shim.sh — OVNFSHIJACK1 (ompkit-o4x0w): no second ovnfs daemon may take the live checkout mount.
# Installed as `ovnfs` ahead of the real binary on an agent pane's PATH (agent-spawn-env.sh links it into
# agent-bin next to the br shim; Tern's bin precedes ~/.local/bin, so only a projected agent-bin wins).
#
# The hazard: any ovnfs command autostarts a daemon on the state it resolves. XDG_STATE_HOME (or OVNFS_STATE or
# --state) moves only the STATE; the mount default stays $HOME/checkouts, so the second daemon attaches to the live
# mount, finds it not its own and force-unmounts every live checkout ("replacing NFS mount ... forcing unmount").
# The shim refuses (rc 2, plain message) a command whose state is not the live daemon's and whose mount is the live
# mount. A different explicit mount (--mount DIR, -mount DIR, OVNFS_MOUNT) passes through: that daemon is isolated.
# Help, version, completion, config and update never start a daemon and always pass through.
#
# Live state is $HOME/.local/state/ovnfs and live mount is $HOME/checkouts (ovnfs's own defaults).
# Real binary resolution: $OVNFS_REAL, else the first `ovnfs` on PATH with this shim's directory removed.
# Runtime dependencies: POSIX sh, awk, paste.
set -u

fail() {
	printf 'ovnfs-shim: %s\n' "$1" >&2
	exit 4
}

# canon PATH: absolute, trailing slashes dropped, physical (symlinks resolved) as far as the path exists.
canon() {
	cp_path=$1
	case "$cp_path" in
		/*) ;;
		*) cp_path="$PWD/$cp_path" ;;
	esac
	while [ "$cp_path" != "/" ] && [ "${cp_path%/}" != "$cp_path" ]; do
		cp_path=${cp_path%/}
	done
	if [ -d "$cp_path" ]; then
		(CDPATH='' cd -P -- "$cp_path" && pwd -P) && return 0
	fi
	cp_dir=$(dirname -- "$cp_path")
	cp_base=$(basename -- "$cp_path")
	if [ -d "$cp_dir" ]; then
		cp_dir=$(CDPATH='' cd -P -- "$cp_dir" && pwd -P) || cp_dir=$(dirname -- "$cp_path")
		case "$cp_dir" in
			/) printf '/%s\n' "$cp_base" ;;
			*) printf '%s/%s\n' "$cp_dir" "$cp_base" ;;
		esac
		return 0
	fi
	printf '%s\n' "$cp_path"
}

state_arg=""
mount_arg=""
name_arg=""
command_word=""
want=""
exempt=0
for arg in "$@"; do
	if [ -n "$want" ]; then
		case "$want" in
			state) state_arg=$arg ;;
			mount) mount_arg=$arg ;;
			name) name_arg=$arg ;;
		esac
		want=""
		continue
	fi
	case "$arg" in
		--) break ;;
		-h | --help | -help) exempt=1 ;;
		--state | -state) want=state ;;
		--state=* | -state=*) state_arg=${arg#*=} ;;
		--mount | -mount) want=mount ;;
		--mount=* | -mount=*) mount_arg=${arg#*=} ;;
		--name | -name) want=name ;;
		--name=* | -name=*) name_arg=${arg#*=} ;;
		-*) ;;
		*) [ -n "$command_word" ] || command_word=$arg ;;
	esac
done
case "$command_word" in
	"" | help | version | completion | config | update) exempt=1 ;;
esac

if [ "$exempt" = 0 ]; then
	if [ -z "${HOME:-}" ] || [ "$HOME" = "/" ]; then
		fail "HOME is unset or root; refusing to judge the ovnfs state"
	fi
	live_state=$(canon "$HOME/.local/state/ovnfs")
	live_mount=$(canon "$HOME/checkouts")
	if [ -n "$state_arg" ]; then
		want_state=$state_arg
	elif [ -n "${OVNFS_STATE:-}" ]; then
		want_state=$OVNFS_STATE
	elif [ -n "${XDG_STATE_HOME:-}" ]; then
		want_state="$XDG_STATE_HOME/ovnfs"
	else
		want_state="$HOME/.local/state/ovnfs"
	fi
	if [ -n "$mount_arg" ]; then
		want_mount=$mount_arg
	elif [ -n "${OVNFS_MOUNT:-}" ]; then
		want_mount=$OVNFS_MOUNT
	else
		want_mount="$HOME/checkouts"
	fi
	want_state=$(canon "$want_state")
	want_mount=$(canon "$want_mount")
	# OVNFS-OWNER1: early feedback only. Raw creation on the managed state would bypass the per-seat cap
	# and its schema-1 stamp; a raw bypass stays possible and is counted as unstamped.
	if [ "$command_word" = new ] && [ "$want_mount" = "$live_mount" ]; then
		managed_base=$(canon "${XDG_STATE_HOME:-$HOME/.local/state}")
		if [ -f "$managed_base/omp-kit/ovnfs-broker/seats.json" ]; then
			{
				printf 'ovnfs-shim: refused. Raw ovnfs new on the managed state creates an unstamped checkout outside the owner cap and is counted as unstamped.\n'
				printf 'Run omp-kit checkout new --bead ID --purpose build; slot 9 refuses CHECKOUT_CAP with the oldest instance and its cleanup command.\n'
				printf 'For an isolated private mount, pass --mount <a different private directory>; no checkout was created.\n'
			} >&2
			exit 2
		fi
	fi
	if [ "$want_state" != "$live_state" ] && [ "$want_mount" = "$live_mount" ]; then
		{
			printf 'ovnfs-shim: refused. This command would run an ovnfs daemon on state %s, not the live daemon state %s,\n' "$want_state" "$live_state"
			printf 'and that daemon would take the live checkout mount %s and force-unmount every live checkout.\n' "$live_mount"
			printf 'Pass --mount <a different private directory> with your state, or unset XDG_STATE_HOME / OVNFS_STATE / --state.\n'
		} >&2
		exit 2
	fi
fi

real="${OVNFS_REAL:-}"
if [ -z "$real" ]; then
	self_dir=$(dirname -- "$0") || fail "OVNFS_SHIM_NO_REAL_OVNFS cannot resolve shim directory"
	case "$self_dir" in
		/*) ;;
		*) self_dir="$PWD/$self_dir" ;;
	esac
	rest=$(printf '%s' "${PATH:-}" | awk -v RS=: -v self="$self_dir" '$0 != self' | paste -sd: -) || fail "OVNFS_SHIM_NO_REAL_OVNFS cannot filter PATH"
	real=$(PATH="$rest" command -v ovnfs) || fail "OVNFS_SHIM_NO_REAL_OVNFS no real ovnfs beyond the shim on PATH"
fi
self_path=$0
case "$self_path" in
	/*) ;;
	*) self_path="$PWD/$self_path" ;;
esac
while [ -L "$self_path" ]; do
	link=$(readlink "$self_path") || break
	case "$link" in
		/*) self_path="$link" ;;
		*) self_path="$(dirname -- "$self_path")/$link" ;;
	esac
done
real_path=$real
while [ -L "$real_path" ]; do
	link=$(readlink "$real_path") || break
	case "$link" in
		/*) real_path="$link" ;;
		*) real_path="$(dirname -- "$real_path")/$link" ;;
	esac
done
if [ "$real_path" = "$self_path" ]; then
	fail "OVNFS_SHIM_LOOP refusing to exec the shim itself (no real ovnfs beyond it on PATH)"
fi

# checkout-tap: helpers' plain `ovnfs new` on the live state and mount writes the existing
# schema-1 owner stamp after creation, checking the LIVE per-seat stamp cap (warning only)
# in the same call. It never writes a second record, never sweeps, and never removes or
# clears a checkout. Disabled via OMP_KIT_TAP=0, where the real ovnfs is exec'd directly.
if [ "$exempt" = 0 ] && [ "$command_word" = new ] && [ "$want_state" = "$live_state" ] && [ "$want_mount" = "$live_mount" ]; then
	if [ "${OMP_KIT_TAP:-auto}" = "0" ]; then
		tapbin=""
	else
		tapbin="${OMP_KIT_BIN:-}"
		if [ -z "$tapbin" ]; then
			tapbin=$(command -v omp-kit 2>/dev/null) || tapbin=""
		fi
		if [ -z "$tapbin" ]; then
			kit_guess=$(CDPATH='' cd -- "$(dirname -- "$self_path")/.." 2>/dev/null && pwd -P) || kit_guess=""
			if [ -n "$kit_guess" ] && [ -x "$kit_guess/bin/omp-kit" ]; then tapbin="$kit_guess/bin/omp-kit"; fi
		fi
	fi
	if [ -n "$tapbin" ] && [ -x "$tapbin" ]; then
		out=""
		rc=0
		out=$("$real" "$@") || rc=$?
		if [ -n "$out" ]; then printf '%s\n' "$out"; fi
		if [ "$rc" -ne 0 ]; then exit "$rc"; fi
		tap_owner_pid="${PI_TERMINAL_OWNER_PID:-${PPID:-}}"
		bind_err=""
		bind_rc=0
		if [ -n "$name_arg" ]; then
			bind_err=$(PI_TERMINAL_OWNER_PID="$tap_owner_pid" "$tapbin" checkout tap --action bind --cwd "$PWD" --output "$out" --name "$name_arg" 2>&1 >/dev/null)
			bind_rc=$?
		else
			bind_err=$(PI_TERMINAL_OWNER_PID="$tap_owner_pid" "$tapbin" checkout tap --action bind --cwd "$PWD" --output "$out" 2>&1 >/dev/null)
			bind_rc=$?
		fi
		# An older omp-kit without `checkout tap` returns rc 2: treat it as no tap.
		if [ "$bind_rc" -eq 2 ]; then
			exit 0
		fi
		if [ -n "$bind_err" ]; then
			printf '%s\n' "$bind_err" >&2
		fi
		if [ "$bind_rc" -ne 0 ]; then
			printf 'ovnfs-shim: warning: checkout %s retained; owner stamp failed (tap bind)\n' "$out" >&2
		fi
		exit 0
	fi
fi
exec "$real" "$@"

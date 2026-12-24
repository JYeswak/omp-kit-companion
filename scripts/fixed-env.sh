#!/bin/sh
# FIXEDENV1: one tool search order for release qualification and storegate.
# System Python precedes Homebrew (the latter may be a new, unprovisioned minor).
# Prefer Tern's native OMP launcher where installed; never the HOME-sensitive trust wrapper.
# Package-manager tools precede user shims; caller additions never enter this list.
PATH="${HOME}/Library/Application Support/Tern/omp/bin:/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin:/usr/sbin:/sbin:${HOME}/.bun/bin:${HOME}/.cargo/bin:${HOME}/.local/bin:${HOME}/bin"
# Studio and Linux use the same account-local active role. Provisioning owns this link.
fixed_env_role="$HOME/.local/share/omp-kit/test-role/active/bin"
# FIXEDENVROLE1 (ompkit-eeh5y4): the role is account provisioning under $HOME, so a gate started under another HOME
# finds no role and the Darwin role gate compares the host's tools with the tree's pins, refusing RELEASE_ROLE_DRIFT
# before any test. When $HOME has no role, take the role directory the kit named (OMP_KIT_TEST_ROLE) in the same
# place $HOME's would have gone; the caller's PATH is still never searched and the fixed order still wins.
if [ ! -d "$fixed_env_role" ] && [ -n "${OMP_KIT_TEST_ROLE:-}" ] && [ -d "$OMP_KIT_TEST_ROLE" ]; then
	fixed_env_role=$OMP_KIT_TEST_ROLE
	OMP_KIT_FIXED_ROLE=$OMP_KIT_TEST_ROLE
	export OMP_KIT_FIXED_ROLE
fi
if [ -d "$fixed_env_role" ]; then
	PATH="$fixed_env_role:$PATH"
fi
# FIXEDENVBUN1 (ompkit-eeh5y4): this list's only bun entry is HOME-derived, so a gate started under another HOME
# (a fixture, a service account, a container) found no bun and refused RED "bun is not on PATH" without running a
# suite, while the same tree passed under the operator's HOME. When the list resolves no bun, fall back to the
# interpreter the kit named for its own gates (OMP_KIT_BUN); the caller's PATH is still never searched, and the
# fixed order still decides wherever it already works. OMP_KIT_FIXED_BUN records which file was taken.
if [ -n "${OMP_KIT_BUN:-}" ] && [ -x "$OMP_KIT_BUN" ] && ! command -v bun >/dev/null 2>&1; then
	case "$OMP_KIT_BUN" in
		/*/*)
			PATH="${OMP_KIT_BUN%/*}:$PATH"
			OMP_KIT_FIXED_BUN=$OMP_KIT_BUN
			export OMP_KIT_FIXED_BUN ;;
	esac
fi
LANG=C
LC_ALL=C
export PATH LANG LC_ALL
# Execute a gate in the allowlist constructed by suite-metrics. The directory is
# explicit so sourced helpers and fixture-owned policies use their own judge.
fixed_env_exec() {
	fixed_env_dir=$1
	shift
	fixed_env_command=$(CDPATH='' cd -- "$fixed_env_dir" && python3 -I -B suite-metrics.py shell-environment) || exit 1
	# Only trusted, shlex-quoted constructor output is evaluated. Arguments stay
	# positional; exec preserves the gate PID and its existing lifecycle owner.
	eval "exec $fixed_env_command \"\$@\""
}
hash -r

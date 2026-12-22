#!/bin/sh
# ovnfs-shim.test.sh — OVNFSHIJACK1 (ompkit-o4x0w) shim contract.
# A fake `ovnfs` records its argv and the XDG_STATE_HOME it saw; the shim under test sits ahead of it on PATH.
# No real ovnfs, no real daemon and no real mount is ever touched. Every verdict comes from the recorded call
# file plus the shim's exit code. OVNFS_SHIM_SCRIPT points the same test at another copy of the shim; a path
# that does not exist fails every case (the planted "shim absent at the parent" run).
set -u

HERE=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P) || exit 1
SHIM=${OVNFS_SHIM_SCRIPT:-$HERE/scripts/ovnfs-shim.sh}
# shellcheck source=scripts/kitlib-tmp.sh
. "$HERE/scripts/kitlib-tmp.sh"
REPO_TMP="$HERE/var/agent-tmp"
printenv TMPDIR >/dev/null || KITLIB_TMP_ROOT=$REPO_TMP
kitlib_tmp TMP ovnfs-shim-test || exit 1

FAILS=0
CASES=0
check() { # check NAME CONDITION-EXIT-STATUS
	CASES=$((CASES + 1))
	if [ "$2" -eq 0 ]; then
		printf 'ok   %s\n' "$1"
	else
		printf 'FAIL %s\n' "$1"
		FAILS=$((FAILS + 1))
	fi
}

mkdir -p "$TMP/realbin" "$TMP/shimbin" "$TMP/home/.local/state/ovnfs" "$TMP/home/checkouts" "$TMP/xdg" "$TMP/private-mount"
cat >"$TMP/realbin/ovnfs" <<'EOF'
#!/bin/sh
# Fake ovnfs: record that it was reached, its argv and the state environment it was given.
{
	printf 'xdg=%s\n' "${XDG_STATE_HOME:-}"
	printf 'argv=%s\n' "$*"
} >"$FAKE_OVNFS_LOG"
exit 0
EOF
chmod +x "$TMP/realbin/ovnfs"
ln -s "$SHIM" "$TMP/shimbin/ovnfs"

export HOME="$TMP/home"
export FAKE_OVNFS_LOG="$TMP/call.log"
unset XDG_STATE_HOME OVNFS_STATE OVNFS_MOUNT OVNFS_REAL
BASE_PATH="$TMP/shimbin:$TMP/realbin:/usr/bin:/bin"
LIVE_MOUNT="$HOME/checkouts"

# run NAME ENV... -- ARGS...: run the shim with extra env words, capture rc, stdout+stderr in $OUT, call log in $CALL.
RC=0
OUT=""
CALL=""
run() {
	rm -f "$FAKE_OVNFS_LOG"
	run_env=""
	while [ "$1" != "--" ]; do
		run_env="$run_env $1"
		shift
	done
	shift
	# shellcheck disable=SC2086
	OUT=$(env PATH="$BASE_PATH" $run_env "$TMP/shimbin/ovnfs" "$@" 2>&1)
	RC=$?
	CALL=""
	[ -f "$FAKE_OVNFS_LOG" ] && CALL=$(cat "$FAKE_OVNFS_LOG")
}
reached() { [ -n "$CALL" ]; }
not_reached() { [ -z "$CALL" ]; }
said() { printf '%s' "$OUT" | grep -Fq -- "$1"; }

# 1. the incident: another state through XDG_STATE_HOME, no mount given -> refused before ovnfs runs
run XDG_STATE_HOME="$TMP/xdg" -- new --name fix
[ "$RC" -eq 2 ] && not_reached
check "alternate XDG_STATE_HOME, default mount: rc 2 and the real ovnfs never runs" $?
said "ovnfs-shim: refused" && said "$TMP/xdg/ovnfs" && said "--mount"
check "the refusal names the state it saw and the fix" $?

# 2. no state override: the live daemon's own state passes through untouched
run -- new --name fix
[ "$RC" -eq 0 ] && reached && printf '%s' "$CALL" | grep -Fqx 'argv=new --name fix'
check "no XDG_STATE_HOME: argv reaches the real ovnfs unchanged" $?

# 3. XDG_STATE_HOME that resolves to the live state (spelled differently) passes
run XDG_STATE_HOME="$HOME/.local/state/" -- status
[ "$RC" -eq 0 ] && reached
check "XDG_STATE_HOME equal to the live state passes" $?
ln -s "$HOME/.local/state" "$TMP/state-link"
run XDG_STATE_HOME="$TMP/state-link" -- status
[ "$RC" -eq 0 ] && reached
check "XDG_STATE_HOME that is a symlink to the live state passes" $?

# 4. an explicit mount elsewhere is an isolated daemon: honored in every spelling
run XDG_STATE_HOME="$TMP/xdg" -- --mount "$TMP/private-mount" status
[ "$RC" -eq 0 ] && reached
check "explicit --mount elsewhere passes" $?
run XDG_STATE_HOME="$TMP/xdg" -- serve -state "$TMP/xdg/ovnfs" -mount "$TMP/private-mount"
[ "$RC" -eq 0 ] && reached
check "serve with -state and a private -mount passes" $?
run XDG_STATE_HOME="$TMP/xdg" -- serve "--mount=$TMP/private-mount"
[ "$RC" -eq 0 ] && reached
check "--mount=DIR spelling passes" $?
run XDG_STATE_HOME="$TMP/xdg" OVNFS_MOUNT="$TMP/private-mount" -- status
[ "$RC" -eq 0 ] && reached
check "OVNFS_MOUNT elsewhere passes" $?

# 5. the 2026-12-06 recurrence: a private state with the explicit LIVE mount is the same hijack
run -- serve -state "$TMP/xdg/ovnfs" -mount "$LIVE_MOUNT"
[ "$RC" -eq 2 ] && not_reached
check "private -state with an explicit live -mount is refused" $?
run OVNFS_STATE="$TMP/xdg/ovnfs" -- status
[ "$RC" -eq 2 ] && not_reached
check "OVNFS_STATE elsewhere with the default mount is refused" $?
run -- --state "$TMP/xdg/ovnfs" new --name fix
[ "$RC" -eq 2 ] && not_reached
check "--state elsewhere with the default mount is refused" $?
run XDG_STATE_HOME="$TMP/xdg" -- run --rev HEAD -- sh -c 'echo --mount x'
[ "$RC" -eq 2 ] && not_reached
check "a --mount after -- belongs to the command, not to ovnfs" $?

# 6. commands that never start a daemon are never blocked
for words in "--help" "help" "version" "config list" "completion zsh" "serve --help"; do
	# shellcheck disable=SC2086
	run XDG_STATE_HOME="$TMP/xdg" -- $words
	[ "$RC" -eq 0 ] && reached
	check "alternate state with '$words' passes" $?
done

# 7. the shim never execs itself
run OVNFS_REAL="$TMP/shimbin/ovnfs" -- status
[ "$RC" -eq 4 ] && said "OVNFS_SHIM_LOOP"
check "a real binary that is the shim is refused as a loop" $?
run OVNFS_REAL="$TMP/realbin/ovnfs" XDG_STATE_HOME="$TMP/xdg" -- --mount "$TMP/private-mount" status
[ "$RC" -eq 0 ] && reached
check "OVNFS_REAL selects the backend" $?

# 8. OVNFS-OWNER1: raw creation on the managed state gets early feedback; an isolated mount passes.
mkdir -p "$HOME/.local/state/omp-kit/ovnfs-broker"
printf '{"schema_version":1,"seats":[]}\n' > "$HOME/.local/state/omp-kit/ovnfs-broker/seats.json"
run -- new --name raw
[ "$RC" -eq 2 ] && not_reached && said "omp-kit checkout new" && said "CHECKOUT_CAP"
check "managed state raw new: rc 2, real ovnfs never runs, message names the stamped command" $?
run -- --mount "$TMP/private-mount" new --name private
[ "$RC" -eq 0 ] && reached && printf '%s' "$CALL" | grep -Fqx "argv=--mount $TMP/private-mount new --name private"
check "managed state with an isolated private mount passes through" $?
run -- status
[ "$RC" -eq 0 ] && reached && printf '%s' "$CALL" | grep -Fqx 'argv=status'
check "managed state status still passes through" $?

printf '%s: %s cases, %s failed\n' "ovnfs-shim.test.sh" "$CASES" "$FAILS"
[ "$FAILS" -eq 0 ]

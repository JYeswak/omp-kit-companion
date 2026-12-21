#!/bin/sh
# install-rch-reclaim-schedule.sh — install the hourly scheduled RCH reclaim job through the
# kit's own service install route. Never writes or loads a plist directly.
set -u
usage() {
	printf 'usage: sh scripts/install-rch-reclaim-schedule.sh --apply --yes\n' >&2
}
apply=0
yes=0
for arg in "$@"; do
	case "$arg" in
		--apply) apply=1 ;;
		--yes) yes=1 ;;
		*) printf 'install-rch-reclaim-schedule: unknown argument: %s\n' "$arg" >&2; usage; exit 2 ;;
	esac
done
if [ "$apply" -ne 1 ] || [ "$yes" -ne 1 ]; then
	printf 'install-rch-reclaim-schedule: the deploy step needs --apply --yes; no plist was written\n' >&2
	usage
	exit 2
fi
BIN="${OMP_KIT_BIN:-$HOME/.local/bin/omp-kit}"
if [ ! -x "$BIN" ]; then
	printf 'install-rch-reclaim-schedule: stable launcher %s is missing or not executable\n' "$BIN" >&2
	printf 'install-rch-reclaim-schedule: install the kit at the stable path first; no plist was written\n' >&2
	exit 3
fi
exec "$BIN" service install rch-reclaim-schedule --apply --yes

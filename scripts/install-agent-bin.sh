#!/bin/sh
# install-agent-bin.sh — install the pane `br` shim from an installed release (SHIMREL1, ompkit-ch2dv.1).
#
# The link the fleet's panes resolve is <data home>/omp-kit/agent-bin/br. It must point at an
# installed release's scripts/br-shim.sh, never at a development checkout: a checkout carries
# whatever bytes are mid-merge, so the fleet's tracker rules would run unlanded code.
# `omp-kit`'s archive installer runs this after the release is in place; run it by hand after a
# release if the link is missing or stale.
#
# Usage: install-agent-bin.sh [--kit-root ABSOLUTE_RELEASE] [--home HOME] [--print-link]
# Without --kit-root the installed `omp-kit` on PATH names its own release. Exit 4 refuses.
set -u

fail() {
	printf 'install-agent-bin: %s\n' "$1" >&2
	exit 4
}

kit_root=""
home=${HOME:-}
print_link=0
while [ $# -gt 0 ]; do
	case "$1" in
		--kit-root)
			[ $# -ge 2 ] || fail "SHIM_INSTALL_ARGUMENT --kit-root needs a directory"
			kit_root=$2
			shift 2 ;;
		--home)
			[ $# -ge 2 ] || fail "SHIM_INSTALL_ARGUMENT --home needs a directory"
			home=$2
			shift 2 ;;
		--print-link)
			print_link=1
			shift ;;
		--help|-h)
			printf 'usage: install-agent-bin.sh [--kit-root ABSOLUTE_RELEASE] [--home HOME] [--print-link]\n'
			exit 0 ;;
		*)
			fail "SHIM_INSTALL_ARGUMENT unknown argument: $1" ;;
	esac
done

if [ -z "$kit_root" ]; then
	command -v omp-kit >/dev/null 2>&1 || fail "SHIM_INSTALL_NO_RELEASE no omp-kit launcher on PATH; pass --kit-root"
	command -v python3 >/dev/null 2>&1 || fail "SHIM_INSTALL_NO_RELEASE python3 is required to read omp-kit --info"
	# pysafe: omp-kit's own small --info JSON is passed as argv, so nothing reads stdin.
	kit_root=$(python3 -c '
import json, sys
try:
    data = json.loads(sys.argv[1]).get("data") or {}
except ValueError:
    sys.exit(1)
release = data.get("release") or {}
root = release.get("root")
print(root if isinstance(root, str) else "")
' "$(omp-kit --info --json 2>/dev/null)") || fail "SHIM_INSTALL_NO_RELEASE omp-kit --info did not name a release root; pass --kit-root"
fi
[ -n "$kit_root" ] || fail "SHIM_INSTALL_NO_RELEASE omp-kit --info did not name a release root; pass --kit-root"
case "$kit_root" in
	/*) ;;
	*) fail "SHIM_INSTALL_ARGUMENT --kit-root must be absolute: $kit_root" ;;
esac
kit_root=$(CDPATH='' cd -- "$kit_root" && pwd -P) || fail "SHIM_INSTALL_NO_RELEASE cannot resolve $kit_root"
# An installed release carries release-manifest.json; a development checkout does not, and the
# fleet must never run a checkout's shim bytes.
[ -f "$kit_root/release-manifest.json" ] || fail "SHIM_INSTALL_NOT_RELEASE $kit_root is not an installed release (no release-manifest.json); refusing to link a development checkout's shim"
shim="$kit_root/scripts/br-shim.sh"
if [ ! -f "$shim" ] || [ ! -x "$shim" ]; then
	fail "SHIM_INSTALL_NO_SHIM $kit_root carries no executable scripts/br-shim.sh"
fi

[ -n "$home" ] || fail "SHIM_INSTALL_NO_HOME HOME is unset; pass --home"
case "$home" in
	/*) ;;
	*) fail "SHIM_INSTALL_ARGUMENT --home must be absolute: $home" ;;
esac
data_home=${XDG_DATA_HOME:-"$home/.local/share"}
case "$data_home" in
	/*) ;;
	*) fail "SHIM_INSTALL_ARGUMENT XDG_DATA_HOME must be absolute: $data_home" ;;
esac
bindir="$data_home/omp-kit/agent-bin"
link="$bindir/br"
if [ "$print_link" = 1 ]; then
	printf '%s\n' "$link"
	exit 0
fi
if [ -L "$link" ]; then
	current=$(readlink "$link") || fail "SHIM_INSTALL_IO cannot read $link"
	if [ "$current" = "$shim" ]; then
		printf 'unchanged: %s -> %s\n' "$link" "$shim"
		exit 0
	fi
elif [ -e "$link" ]; then
	fail "SHIM_INSTALL_NOT_LINK $link exists and is not a symlink; refusing to replace it"
fi
mkdir -p "$bindir" || fail "SHIM_INSTALL_IO cannot create $bindir"
candidate="$bindir/.br-next.$$"
rm -f "$candidate" || fail "SHIM_INSTALL_IO cannot clear $candidate"
ln -s "$shim" "$candidate" || fail "SHIM_INSTALL_IO cannot link $candidate"
mv -f "$candidate" "$link" || { rm -f "$candidate"; fail "SHIM_INSTALL_IO cannot install $link"; }
printf 'installed: %s -> %s\n' "$link" "$shim"

#!/bin/sh
# install-plant-parent.sh — ship the planted-witness harness into a repo (ompkit-puhx2v, PLANTSHIP1).
# Usage: install-plant-parent.sh [REPO] (default: this kit checkout).
# Copies scripts/plant-parent.sh and its sourced helper scripts/kitlib-proc.sh into
# REPO/scripts. Re-running restores a missing or changed copy. Unknown arguments are
# refused before anything is written.
set -eu
usage() {
	echo "Usage: install-plant-parent.sh [REPO] (default: this kit checkout)." >&2
}
KITROOT=$(CDPATH='' cd -- "$(dirname "$0")/.." && pwd -P)
POS=""
while [ $# -gt 0 ]; do
	case "$1" in
		--*) printf 'install-plant-parent: unknown argument: %s\n' "$1" >&2; usage; exit 2 ;;
		*) if [ -n "$POS" ]; then printf 'install-plant-parent: unexpected argument: %s\n' "$1" >&2; usage; exit 2; fi; POS=$1; shift ;;
	esac
done
TARGET=${POS:-$KITROOT}
TARGET=$(CDPATH='' cd -- "$TARGET" && pwd -P) || { echo "install-plant-parent: cannot enter ${POS:-$KITROOT}" >&2; exit 2; }
TOP=$(git -C "$TARGET" rev-parse --show-toplevel 2>/dev/null) || { echo "install-plant-parent: $TARGET is not a git repo" >&2; exit 2; }
[ "$TOP" = "$TARGET" ] || { echo "install-plant-parent: expected repository root: $TOP" >&2; exit 2; }
if [ "$TARGET" = "$KITROOT" ]; then
	echo "install-plant-parent: the kit's own scripts/plant-parent.sh is the source; nothing to install" >&2
	exit 2
fi
for member in plant-parent.sh kitlib-proc.sh; do
	if [ ! -f "$KITROOT/scripts/$member" ] || [ -L "$KITROOT/scripts/$member" ]; then
		echo "install-plant-parent: REFUSED missing source member: scripts/$member" >&2
		exit 2
	fi
done
DEST="$TARGET/scripts/plant-parent.sh"
LIB="$TARGET/scripts/kitlib-proc.sh"
mkdir -p "$TARGET/scripts"
cp "$KITROOT/scripts/plant-parent.sh" "$DEST"
cp "$KITROOT/scripts/kitlib-proc.sh" "$LIB"
chmod +x "$DEST" "$LIB"
if ! sh -n "$DEST" || ! sh -n "$LIB"; then
	echo "install-plant-parent: installed copy has a syntax error" >&2
	exit 1
fi
if probe=$(sh "$DEST" 2>&1); then rc=0; else rc=$?; fi
case "$probe" in
	*"usage: sh scripts/plant-parent.sh"*) ;;
	*) echo "install-plant-parent: installed copy cannot run in $TARGET" >&2; exit 1 ;;
esac
[ "$rc" = 2 ] || { echo "install-plant-parent: installed copy probe exited $rc, expected 2" >&2; exit 1; }
echo "installed plant-parent harness: $DEST $LIB"
echo "undo: rm $DEST $LIB"

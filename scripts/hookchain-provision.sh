#!/bin/sh
# HOOKCHECKOUT1 (ompkit-6mv1e): an ovnfs checkout resolves Git hooks to its own private git dir, which holds
# no dispatcher, so a commit there runs none of the kit gates and exits 0. This points the checkout's local
# core.hooksPath at the source repo's installed hooks, once, and is a no-op afterwards.
#
#   canonical repo or plain clone: no objects/info/alternates, so Git's own hooks already apply; exit 0.
#   ovnfs checkout:                alternates names <source>/.git/objects; its hooks run from <source>/.git/hooks.
#   source hooks absent:           exit 2 with HOOKCHAIN_UNRESOLVED, never a silent 0.
#
# Usage: hookchain-provision.sh [DIR]   (DIR defaults to the current directory)
set -eu
target=${1:-.}
[ -d "$target" ] || { printf 'hookchain-provision: no such directory: %s\n' "$target" >&2; exit 2; }
gitdir=$(git -C "$target" rev-parse --absolute-git-dir 2>/dev/null) || exit 0
[ -n "$gitdir" ] || exit 0
alternates="$gitdir/objects/info/alternates"
# No alternates: this is the canonical repo or an ordinary clone, where Git already resolves the real hooks.
[ -f "$alternates" ] || exit 0
source_objects=$(sed -n '1p' "$alternates" 2>/dev/null || true)
case "$source_objects" in
	*/objects) ;;
	*) printf 'HOOKCHAIN_UNRESOLVED %s: alternates names no source objects directory (%s)\n' "$target" "${source_objects:-empty}" >&2; exit 2 ;;
esac
source_git=${source_objects%/objects}
hooks="$source_git/hooks"
if [ ! -x "$hooks/commit-msg" ]; then
	printf 'HOOKCHECKOUT_UNRESOLVED %s: the source repo installs no commit-msg hook at %s, so a commit here would run no gate; install the kit hooks in the source repo and retry\n' "$target" "$hooks" >&2
	exit 2
fi
current=$(git -C "$target" config --local --get core.hooksPath 2>/dev/null || true)
[ "$current" = "$hooks" ] && exit 0
git -C "$target" config --local core.hooksPath "$hooks" || {
	printf 'HOOKCHECKOUT_UNRESOLVED %s: core.hooksPath could not be set to %s\n' "$target" "$hooks" >&2
	exit 2
}
printf 'hookchain-provision: %s now runs the source hooks at %s\n' "$target" "$hooks" >&2
exit 0

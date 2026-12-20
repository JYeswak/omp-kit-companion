#!/bin/sh
# Install the archive-based fresh gate and the Board reservation member into the repo's hooks.d chains.
# Default install targets the kit checkout. Explicit foreign modes install or
# check only compatible kit members, leaving a foreign repo's own gate intact.
set -eu
usage() {
	echo "Usage: install-pre-push-gate.sh [--check [REPO] | --install REPO | --check-compatible REPO]" >&2
}
MODE=""
POS=""
while [ $# -gt 0 ]; do
	case "$1" in
		--check|--install|--check-compatible)
			[ -z "$MODE" ] || { printf 'install-pre-push-gate: conflicting modes: --%s and %s\n' "$MODE" "$1" >&2; usage; exit 2; }
			MODE=${1#--}; shift ;;
		--*) printf 'install-pre-push-gate: unknown argument: %s\n' "$1" >&2; usage; exit 2 ;;
		*) if [ -n "$POS" ]; then printf 'install-pre-push-gate: unexpected argument: %s\n' "$1" >&2; usage; exit 2; fi; POS=$1; shift ;;
	esac
done
ROOT=$(CDPATH='' cd -- "$(dirname "$0")/.." && pwd -P)
case "$MODE:$POS" in
	:?*) printf 'install-pre-push-gate: unexpected argument: %s\n' "$POS" >&2; usage; exit 2 ;;
	install:|check-compatible:) printf 'install-pre-push-gate: --%s requires REPO\n' "$MODE" >&2; usage; exit 2 ;;
esac
TARGET=${POS:-$ROOT}
TARGET=$(CDPATH='' cd -- "$TARGET" && pwd -P) || { printf 'install-pre-push-gate: cannot enter %s\n' "${POS:-$TARGET}" >&2; exit 2; }
TOP=$(git -C "$TARGET" rev-parse --show-toplevel) || { printf 'install-pre-push-gate: %s is not a git repo\n' "$TARGET" >&2; exit 2; }
[ "$TOP" = "$TARGET" ] || { printf 'install-pre-push-gate: expected repository root: %s\n' "$TOP" >&2; exit 2; }
HOOKS=$(git -C "$TARGET" rev-parse --git-path hooks) || exit 2
case "$HOOKS" in
	/*) ;;
	*) HOOKS="$TARGET/$HOOKS" ;;
esac
DEST="$HOOKS/hooks.d/pre-push/40-omp-kit-fresh-gate"
BOARD_MEMBER="$HOOKS/hooks.d/pre-commit/50-omp-kit-board-reservations"
missing=""
case "$MODE" in
	install|check-compatible)
		# The fresh gate runs these from the target's Git archive, not from
		# the installer or the target worktree. The Board member uses omp-kit.
		for dependency in scripts/fresh-gate.sh scripts/regexploit-gate.py scripts/suite-metrics.py; do
			if [ "$(git -C "$TARGET" cat-file -t "HEAD:$dependency" 2>/dev/null)" != blob ]; then
				missing="${missing}${missing:+, }$dependency"
			fi
		done
		if [ -n "$missing" ]; then
			if [ -e "$DEST" ] || [ -L "$DEST" ]; then
				printf 'install-pre-push-gate: REFUSED incompatible installed member %s: missing from target HEAD: %s; have the repo owner remove it\n' "$DEST" "$missing" >&2
				exit 3
			fi
			printf 'install-pre-push-gate: SKIP 40-omp-kit-fresh-gate: missing from target HEAD: %s\n' "$missing"
		fi
		;;
esac

check_member() {
	if [ ! -f "$1" ]; then
		printf 'install-pre-push-gate: MISSING installed member: %s\n' "$1" >&2
		return 1
	fi
	if ! cmp -s "$1" "$2"; then
		printf 'install-pre-push-gate: STALE installed member: %s differs from %s; rerun %s\n' "$1" "$2" "$0" >&2
		return 1
	fi
}
case "$MODE" in
	check|check-compatible)
		stale=0
		[ -n "$missing" ] || check_member "$DEST" "$ROOT/scripts/pre-push-gate.sh" || stale=1
		check_member "$BOARD_MEMBER" "$ROOT/scripts/check-staged-board-reservations.sh" || stale=1
		[ "$stale" = 0 ] || exit 3
		if [ "$MODE" = check-compatible ]; then
			for path in "$BOARD_MEMBER" "$DEST"; do
				[ "$path" != "$DEST" ] || [ -z "$missing" ] || continue
				if [ ! -x "$path" ]; then
					printf 'install-pre-push-gate: STALE installed member: %s is not executable; rerun %s --install\n' "$path" "$0" >&2
					exit 3
				fi
				printf 'install-pre-push-gate: compatible member fresh: %s\n' "$path"
			done
		fi
		printf 'install-pre-push-gate: hooks fresh in %s\n' "$TARGET"
		exit 0
		;;
esac
# Custody is enforced when work is edited/committed: the pre-commit member 50-omp-kit-board-reservations checks every
# staged path against other seats' exclusive reservations on the Board (ompkit-tnqyr.3). Agent Mail is removed from
# this path (J-2026-11-24-09): this installer never runs `am`, and moves any Agent Mail pre-commit/pre-push plugin and
# the storage-root bootstrap members that only served it into the repo's var/agent-tmp/hook-backups (never deleted).
# Publication judges the immutable shared-main snapshot, so no reservation member is installed on pre-push
# (SNAPSHOTPUB1 ompkit-v66l.14); history admission stays with 30-omp-kit-on-main.
# The chain runners themselves are plain hooks.d dispatchers an earlier install left behind; a repository without
# them is refused rather than guessed at.
for hook in pre-push pre-commit; do
	[ "$hook" != pre-push ] || [ -z "$missing" ] || continue
	path="$HOOKS/$hook"
	[ -x "$path" ] || { echo "install-pre-push-gate: expected executable chain runner: $path" >&2; exit 2; }
	if ! grep -q 'hooks.d' "$path" || { [ "$hook" = pre-push ] && ! grep -q 'pre-push' "$path"; }; then
		echo "install-pre-push-gate: refusing to replace an existing non-chain $hook hook" >&2
		exit 2
	fi
done
if [ "$MODE" = install ]; then
	set -- "$BOARD_MEMBER"
	[ -n "$missing" ] || set -- "$@" "$DEST"
	for path do
		case "$path" in
			"$TARGET/"*) tracked=$(git -C "$TARGET" ls-files -- "$path") || exit 2 ;;
			*) tracked="" ;;
		esac
		if [ -n "$tracked" ] || [ -L "$path" ]; then
			printf 'install-pre-push-gate: refusing to overwrite tracked or linked member: %s\n' "$path" >&2
			exit 2
		fi
	done
fi
install_member() {
	mkdir -p "$(dirname "$2")"
	cp "$ROOT/scripts/$1" "$2"
	chmod +x "$2"
}
if [ -z "$missing" ]; then
	install_member pre-push-gate.sh "$DEST"
	printf 'installed pre-push fresh gate: %s\n' "$DEST"
fi
install_member check-staged-board-reservations.sh "$BOARD_MEMBER"
printf 'installed board reservation member: %s\n' "$BOARD_MEMBER"
# An explicit foreign install never moves an existing hook.
[ "$MODE" != install ] || exit 0
BACKUP="$TARGET/var/agent-tmp/hook-backups"
for old in pre-commit/50-agent-mail.py pre-push/50-agent-mail.py pre-commit/10-omp-kit-storage-root pre-push/10-omp-kit-storage-root; do
	if [ -e "$HOOKS/hooks.d/$old" ]; then
		mkdir -p "$BACKUP"
		mv "$HOOKS/hooks.d/$old" "$BACKUP/$(printf '%s' "$old" | tr / -).$$"
		printf 'install-pre-push-gate: moved %s to %s\n' "$old" "$BACKUP"
	fi
done

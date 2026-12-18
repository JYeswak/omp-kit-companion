#!/bin/sh
# check-staged-module-size.sh — pre-commit member (MODULESIZE1, ompkit-g3ex2n).
# Staged source modules may not exceed 800 lines; a module already over the cap
# at HEAD may not grow past its parent line count. Judged extensions are .ts,
# .tsx, .js, .jsx, .mjs, .cjs, .sh, .bash and .py (docs are out of scope).
# The member reads the staged index (GIT_INDEX_FILE respected, worktree ignored),
# stages candidate and HEAD copies in an owned dir and runs module-size-check.ts
# beside it. Exit 0 pass (or no judged path staged), 1 refuse.
set -u
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
root=$(git rev-parse --show-toplevel) || { printf 'staged-module-size: not inside a work tree\n' >&2; exit 1; }
staged=$(git diff --cached --name-only --diff-filter=AM) || { printf 'staged-module-size: cannot list staged paths\n' >&2; exit 1; }
[ -n "$staged" ] || exit 0
judged=$(printf '%s\n' "$staged" | grep -E '\.(ts|tsx|js|jsx|mjs|cjs|sh|bash|py)$') || exit 0
[ -n "$judged" ] || exit 0
checker="$here/module-size-check.ts"
[ -f "$checker" ] || { printf 'staged-module-size: REFUSED: module-size-check.ts is missing beside %s; rerun scripts/install-commit-msg-bead.sh\n' "$(basename -- "$0")" >&2; exit 1; }
command -v bun >/dev/null 2>&1 || { printf 'staged-module-size: REFUSED: bun is unavailable so module-size-check cannot run on the staged tree\n' >&2; exit 1; }
[ -f "$here/kitlib-tmp.sh" ] || { printf 'staged-module-size: REFUSED: kitlib-tmp.sh is missing beside %s; rerun scripts/install-commit-msg-bead.sh\n' "$(basename -- "$0")" >&2; exit 1; }
# shellcheck source=scripts/kitlib-tmp.sh
. "$here/kitlib-tmp.sh"
tmp='' # assigned by kitlib_tmp via eval
kitlib_tmp tmp staged-module-size || { printf 'staged-module-size: cannot create the owned staging dir\n' >&2; exit 1; }
mkdir -p "$tmp/new" "$tmp/old" || exit 1
: > "$tmp/paths.txt"
base_has_head=0
git rev-parse -q --verify 'HEAD^{commit}' > /dev/null 2>&1 && base_has_head=1
while IFS= read -r path; do
	[ -n "$path" ] || continue
	case "$path" in
		/* | ../* | */../* | */..) printf 'staged-module-size: REFUSED: unsafe staged path: %s\n' "$path" >&2; exit 1 ;;
	esac
	mkdir -p "$tmp/new/$(dirname -- "$path")" || exit 1
	git cat-file blob ":$path" > "$tmp/new/$path" || { printf 'staged-module-size: cannot read staged %s\n' "$path" >&2; exit 1; }
	if [ "$base_has_head" = 1 ] && git cat-file -e "HEAD:$path" 2> /dev/null; then
		mkdir -p "$tmp/old/$(dirname -- "$path")" || exit 1
		git cat-file blob "HEAD:$path" > "$tmp/old/$path" || { printf 'staged-module-size: cannot read HEAD %s\n' "$path" >&2; exit 1; }
	fi
	printf '%s\n' "$path" >> "$tmp/paths.txt"
done <<EOF
$judged
EOF
if out=$(CDPATH='' cd -- "$root" && bun run --no-env-file --config=/dev/null "$checker" --candidate "$tmp/new" --base "$tmp/old" --paths "$tmp/paths.txt" 2>&1); then
	exit 0
fi
printf 'staged-module-size: REFUSED: staged source modules exceed the module-size gate\n%s\n' "$out" >&2
exit 1

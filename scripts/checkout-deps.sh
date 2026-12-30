#!/bin/sh
# checkout-deps.sh [CHECKOUT]
#
# Install this project's frozen dependencies into an isolated checkout (an ovnfs
# checkout has no copied node_modules) using the existing bun lockfile toolchain.
# The target must be an omp-kit-companion directory: package.json and bun.lock at
# its root, with the same package name as this repository. A missing prerequisite
# is one line on stderr with exit 2; a failed install keeps bun's exit status.
set -u

SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P) || {
	printf 'checkout-deps: cannot locate the script directory\n' >&2
	exit 2
}
ROOT=$(CDPATH='' cd -- "$SCRIPT_DIR/.." && pwd -P) || {
	printf 'checkout-deps: cannot locate the project root\n' >&2
	exit 2
}

fail() {
	printf 'checkout-deps: %s\n' "$1" >&2
	exit 2
}

[ "$#" -le 1 ] || fail "usage: checkout-deps.sh [CHECKOUT]"
target=${1:-.}
[ -d "$target" ] || fail "$target is not a directory"
dir=$(CDPATH='' cd -P -- "$target" && pwd -P) || fail "cannot resolve $target"
[ -f "$dir/package.json" ] || fail "$dir has no package.json; run from an omp-kit-companion checkout"
[ -f "$dir/bun.lock" ] || fail "$dir has no bun.lock; cannot run a frozen install"

package_name() {
	sed -n 's/.*"name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$1" | sed -n '1p'
}
want=$(package_name "$ROOT/package.json")
got=$(package_name "$dir/package.json")
[ -n "$want" ] || fail "cannot read the package name from $ROOT/package.json"
[ "$got" = "$want" ] || fail "$dir is not an omp-kit-companion checkout (package name ${got:-missing}, expected $want)"

bun=$(command -v bun) || fail "bun is not on PATH"
(cd "$dir" && "$bun" install --frozen-lockfile --ignore-scripts)
rc=$?
if [ "$rc" -ne 0 ]; then
	printf 'checkout-deps: bun install --frozen-lockfile --ignore-scripts failed in %s\n' "$dir" >&2
	exit "$rc"
fi
printf 'checkout-deps: installed frozen dependencies in %s\n' "$dir"

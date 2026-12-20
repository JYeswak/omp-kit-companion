#!/bin/sh
# plant-parent.sh — the one planted-negative box for every bead (ompkit-0imn7, PLANTHELPER1).
#
#   sh scripts/plant-parent.sh FILE ENVVAR -- CMD [ARG...]
#
# Runs CMD against the PARENT's copy of FILE, so a test that must fail "because
# this change does not exist yet" can be shown to fail there. FILE is a path
# relative to the working directory (the repo root in a replay); ENVVAR names the
# environment variable CMD reads to find the module under test, e.g. a test that
# does `await import(process.env.ENVVAR ?? "../../src/x.ts")`.
#
# The parent is ${PLANT_PARENT:-HEAD~1}. A pipeline driver replaying a box before
# the change is committed (shared mode, where HEAD is already the parent) exports
# PLANT_PARENT=<parent sha>.
#
# Four distinct outcomes, so a vacuous pass is impossible:
#   1. the parent ref does not resolve (shallow clone, no history) or its tree
#      cannot be read: exit 3 with PLANT_HISTORY_UNREADABLE on stderr. CMD never runs.
#   2. FILE exists at the parent: its content is written beside FILE as
#      dir/stem.plant-parent.ext (the extension is kept: Bun loads m.ts.plant-parent
#      as a file asset, not a module), CMD runs with ENVVAR=$PWD/dir/stem.plant-parent.ext
#      (absolute: a dynamic import() resolves a relative value against the importing
#      test file), the copy is removed, and CMD's exit status is returned.
#   3. FILE is absent at the parent (a new module): CMD runs with
#      ENVVAR=$PWD/dir/stem.plant-absent.ext, a path that does not exist, and CMD's
#      exit status is returned (the test fails because the module does not exist).
#   4. CMD names a test file (*.test.*) that does not mention ENVVAR: the test
#      ignores the variable (a relative import or a fallback to the live module),
#      so the planted copy would never load and the planted run would equal the
#      control. Exit 4 with PLANT_ENVVAR_UNUSED on stderr, naming the file. CMD
#      never runs. This is a text check of each named test file that exists: a
#      test that mentions ENVVAR but still falls back stays undetected.
# Exit 2 is a usage error. The copy is removed on exit, SIGINT, SIGTERM and SIGHUP;
# on a signal CMD is sent SIGTERM first and the status is 128+signal.

set -u

HERE=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P) || exit 2
# shellcheck source=scripts/kitlib-proc.sh
. "$HERE/kitlib-proc.sh"

usage() {
	printf 'usage: sh scripts/plant-parent.sh FILE ENVVAR -- CMD [ARG...]\n' >&2
	printf 'exit 4 PLANT_ENVVAR_UNUSED: CMD names a test file that never mentions ENVVAR\n' >&2
	exit 2
}

[ "$#" -ge 4 ] || usage
FILE=$1
ENVVAR=$2
[ "$3" = "--" ] || usage
shift 3

case $ENVVAR in
	'' | [0-9]* | *[!A-Za-z0-9_]*)
		printf 'plant-parent: ENVVAR %s is not a valid environment variable name\n' "$ENVVAR" >&2
		exit 2
		;;
esac
case $FILE in
	/* | '' | */)
		printf 'plant-parent: FILE must be a repo-relative file path, got %s\n' "$FILE" >&2
		exit 2
		;;
esac
while :; do
	case $FILE in
		./*) FILE=${FILE#./} ;;
		*) break ;;
	esac
done

# 4. Before planting, refuse a named test file that never mentions ENVVAR: the
# test would import the live module and the planted run would equal the control.
unused=
for arg in "$@"; do
	case $arg in
		*.test.ts | *.test.tsx | *.test.js | *.test.mjs | *.test.mts | *.test.cjs | *.test.sh) ;;
		*) continue ;;
	esac
	[ -f "$arg" ] || continue
	grep -F -q -- "$ENVVAR" "$arg" 2>/dev/null && continue
	unused=${unused}${unused:+, }$arg
done
if [ -n "$unused" ]; then
	printf 'PLANT_ENVVAR_UNUSED: %s does not mention %s, so the planted copy would never be loaded (a relative import or a fallback to the live module); the planted run would equal the control. Name %s in the test (for example process.env.%s).\n' "$unused" "$ENVVAR" "$ENVVAR" "$ENVVAR" >&2
	exit 4
fi

ref=${PLANT_PARENT:-HEAD~1}
unreadable() {
	printf 'PLANT_HISTORY_UNREADABLE: %s\n' "$1" >&2
	exit 3
}
psha=$(git rev-parse --verify --quiet "$ref^{commit}" 2>/dev/null) || psha=
[ -n "$psha" ] ||
	unreadable "parent ref '$ref' does not resolve to a commit in $PWD (shallow clone or no history); the box proves nothing here"

dir=$(dirname -- "$FILE")
base=$(basename -- "$FILE")
rest=${base#.}
case $rest in
	*.*)
		ext=.${rest##*.}
		stem=${base%"$ext"}
		;;
	*)
		ext=
		stem=$base
		;;
esac
if [ "$dir" = "." ]; then prefix="$PWD/"; else prefix="$PWD/$dir/"; fi
copy="${prefix}${stem}.plant-parent${ext}"
absent="${prefix}${stem}.plant-absent${ext}"

COPY=
CHILD=
# shellcheck disable=SC2317,SC2329 # reached through the EXIT/signal traps
cleanup() {
	if [ -n "$COPY" ]; then rm -f -- "$COPY"; fi
	COPY=
}
# shellcheck disable=SC2317,SC2329 # reached through the signal traps
on_signal() { # on_signal <signal-number>
	if [ -n "$CHILD" ]; then
		kitlib_signal TERM "$CHILD" 2>/dev/null
		wait "$CHILD" 2>/dev/null
	fi
	cleanup
	trap - EXIT
	exit $((128 + $1))
}
trap cleanup EXIT
trap 'on_signal 1' HUP
trap 'on_signal 2' INT
trap 'on_signal 15' TERM

if [ "$(git cat-file -t "$psha:./$FILE" 2>/dev/null)" = blob ]; then
	if [ -e "$copy" ] || [ -L "$copy" ]; then
		printf 'plant-parent: %s already exists; refusing to overwrite it\n' "$copy" >&2
		exit 2
	fi
	[ -d "${prefix}" ] || {
		printf 'plant-parent: directory %s does not exist in the working tree\n' "${prefix}" >&2
		exit 2
	}
	COPY=$copy
	git cat-file blob "$psha:./$FILE" >"$COPY" 2>/dev/null ||
		unreadable "blob of $FILE at $psha could not be read"
	target=$copy
else
	# not a blob at the parent: absent (a new module) or an unreadable tree?
	listing=$(git ls-tree --name-only "$psha" -- "$FILE" 2>/dev/null && printf x) || listing=
	[ -n "$listing" ] || unreadable "tree of $psha could not be read for $FILE"
	[ "$listing" = x ] || {
		printf 'plant-parent: %s is not a file at %s\n' "$FILE" "$psha" >&2
		exit 2
	}
	if [ -e "$absent" ] || [ -L "$absent" ]; then
		printf 'plant-parent: %s exists; the absent-module path must not\n' "$absent" >&2
		exit 2
	fi
	target=$absent
fi

# Background plus wait so a signal reaches the trap while CMD runs; stdin is kept.
env "$ENVVAR=$target" "$@" <&0 &
CHILD=$!
wait "$CHILD"
rc=$?
CHILD=
cleanup
exit "$rc"

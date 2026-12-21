#!/bin/sh
# Exercise the installed verification-level member with Git's two-argument hook argv.
set -eu
ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
# shellcheck source=tests/cli/git-env-fixtures.sh
. "$ROOT/tests/cli/git-env-fixtures.sh"
# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
KITLIB_TMP_ROOT=${TMPDIR:-$ROOT/var/agent-tmp} # tempsafe: selects the root; kitlib_tmp owns the directory
mkdir -p "$KITLIB_TMP_ROOT"
fixture='' # assigned by kitlib_tmp
kitlib_tmp fixture prepush-remote-test
export TMPDIR="$fixture" GIT_CEILING_DIRECTORIES="$fixture"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=Fixture GIT_AUTHOR_EMAIL=fixture@example.invalid
export GIT_COMMITTER_NAME=Fixture GIT_COMMITTER_EMAIL=fixture@example.invalid

repo="$fixture/repo"
url="$fixture/origin.git"
git init -q --template= --bare "$url"
git init -q --template= -b main "$repo"
git -C "$repo" commit -q --allow-empty -m 'legacy published commit'
git -C "$repo" remote add origin "$url"
git -C "$repo" push -q origin main
legacy=$(git -C "$repo" rev-parse refs/remotes/origin/main)
git -C "$repo" switch -qc topic
git -C "$repo" commit -q --allow-empty -m 'prepared topic [test]'
tip=$(git -C "$repo" rev-parse HEAD)

hooks="$repo/.git/hooks/hooks.d"
member="$hooks/pre-push/41-omp-kit-pushed-vlevel"
mkdir -p "$hooks/pre-push" "$hooks/commit-msg"
cp "${VLEVEL_HOOK_SOURCE:-$ROOT/scripts/pre-push-verification-level.sh}" "$member"
cp "$ROOT/scripts/commit-msg-verification-level.sh" "$hooks/commit-msg/41-omp-kit-commit-msg-vlevel"
chmod +x "$member" "$hooks/commit-msg/41-omp-kit-commit-msg-vlevel"

push_line() {
	printf 'refs/heads/topic %s refs/heads/topic 0000000000000000000000000000000000000000\n' "$1"
}

assert_result() {
	if [ "$got" -ne "$1" ]; then
		printf '%s: expected hook rc %s, got %s: %s\n' "$case_name" "$1" "$got" "$out" >&2
		exit 1
	fi
	case "$out" in
		*"$2"*) printf '%s: hook rc %s, %s\n' "$case_name" "$got" "${out:-no refusal}" ;;
		*) printf '%s: wrong hook output: %s\n' "$case_name" "$out" >&2; exit 1 ;;
	esac
}

level_hook() {
	got=0
	out=$(push_line "$1" | (cd "$repo" && sh "$member" "$2" "$url") 2>&1) || got=$?
}

named() {
	case_name=named
	level_hook "$tip" origin
	assert_result 0 ''
}

unpushed() {
	case_name=unpushed-vlevel
	git -C "$repo" commit -q --allow-empty -m 'unpushed commit without a level'
	unpushed_tip=$(git -C "$repo" rev-parse HEAD)
	level_hook "$unpushed_tip" origin
	assert_result 4 "REFUSED $unpushed_tip subject=unpushed commit without a level"

	# The bead gate scopes concrete remote old OIDs, not new refs.
	case_name=unpushed-bead
	git -C "$repo" switch -qc no-bead "$legacy"
	git -C "$repo" commit -q --allow-empty -m 'unpushed work [test]'
	unpushed_tip=$(git -C "$repo" rev-parse HEAD)
	mkdir -p "$repo/.beads"
	(cd "$repo" && br init --db "$repo/.beads/beads.db" --prefix prepush --quiet)
	got=0
	out=$(printf 'refs/heads/no-bead %s refs/heads/main %s\n' "$unpushed_tip" "$legacy" |
		(cd "$repo" && sh "$ROOT/scripts/check-pushed-beads.sh" --pre-push) 2>&1) || got=$?
	assert_result 4 "refusing $unpushed_tip: commit-msg-bead: refusing commit: none of the named tokens exists"
}

url_only() {
	case_name='url-only'
	level_hook "$tip" "$url"
	assert_result 4 'push to a configured remote name instead of a URL'
}

case "${1:-all}" in
	named) named ;;
	parent-refusal)
		case_name=parent-refusal
		level_hook "$tip" origin
		assert_result 4 "REFUSED $legacy subject=legacy published commit"
		exit 4
		;;
	unpushed) unpushed ;;
	url-only) url_only ;;
	all) named; unpushed; url_only ;;
	*) printf 'usage: %s [named|parent-refusal|unpushed|url-only]\n' "$0" >&2; exit 2 ;;
esac

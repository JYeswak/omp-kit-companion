#!/bin/sh
# Exercise the real staged checkers against the two JSM trust decisions.
set -eu
case "${1:-all}" in
	all | skip-ok | fail-closed) selection=${1:-all} ;;
	*) printf 'usage: %s [skip-ok|fail-closed]\n' "$0" >&2; exit 2 ;;
esac
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
# shellcheck source=tests/cli/git-env-fixtures.sh
. "$here/git-env-fixtures.sh"
scripts=$(CDPATH='' cd -- "$here/../../scripts" && pwd -P)
# shellcheck source=scripts/kitlib-tmp.sh
. "$scripts/kitlib-tmp.sh"
work=
kitlib_tmp work staged-gates-jsm
repo="$work/repo"
vendor=skills/supplier-skill/scripts/tool.py
own=skills/supplier-skill-local/scripts/tool.py
mkdir -p "$repo/${vendor%/*}" "$repo/${own%/*}" "$work/bin" "$work/no-jsm"
git -C "$repo" init -q --template=
BR_BIN=/usr/bin/false sh "$scripts/install-commit-msg-bead.sh" "$repo" >/dev/null
members="$repo/.git/hooks/hooks.d/pre-commit"
cp "$here/../fixtures/staged-gates-jsm/fake-jsm.sh" "$work/bin/jsm"
chmod u+x "$work/bin/jsm"
for tool in git grep dirname python3 cat; do
	ln -s "$(command -v "$tool")" "$work/no-jsm/$tool"
done
JSM_FIXTURE_PATH=$(CDPATH='' cd -- "$repo/skills/supplier-skill" && pwd -P)
export JSM_FIXTURE_PATH

write_bad() {
	printf '%s\n' 'import subprocess' 'import tempfile' \
		'subprocess.run(["br", "init"], stdin=subprocess.DEVNULL)' \
		'directory = tempfile.mkdtemp()' > "$1"
}

judge() {
	mode=$1
	path="$work/bin:$PATH"
	[ "$mode" != absent ] || path="$work/no-jsm"
	rc=0
	out=$(CDPATH='' cd -- "$repo" && env PATH="$path" JSM_FIXTURE_MODE="$mode" /bin/sh "$member" 2>&1) || rc=$?
}

expect_refusal() {
	case "$rc:$out" in
		1:*"$1:"*": $rule:"*) ;;
		*) printf 'FAIL %s (%s): expected %s at %s, got rc=%s\n%s\n' "$gate" "$mode" "$rule" "$1" "$rc" "$out" >&2; exit 1 ;;
	esac
}

for gate in pysafe tempsafe kitlib br-init; do
	case "$gate" in
		pysafe) member=${STAGED_GATE_MEMBER:-"$members/49-omp-kit-staged-pysafe"}; rule=subprocess-no-timeout ;;
		tempsafe) member="$members/50-omp-kit-staged-tempsafe"; rule=raw-temp ;;
		kitlib) member="$members/51-omp-kit-staged-kitlib"; rule=raw-spawn ;;
		br-init) member="$members/53-omp-kit-staged-br-init"; rule=unpinned-br-init ;;
	esac
	write_bad "$repo/$vendor"
	git -C "$repo" add -- "$vendor"
	if [ "$selection" != fail-closed ]; then
		judge ok
		if [ "$rc" -ne 0 ]; then
			# The parent mutation must reach the real scanner, not fail during setup.
			expect_refusal "$vendor"
			printf 'FAIL %s (ok): judged verified vendor file\n%s\n' "$gate" "$out" >&2
			exit 1
		fi
		write_bad "$repo/$own"
		git -C "$repo" add -- "$own"
		judge ok
		expect_refusal "$own"
		case "$out" in
			*"$vendor:"*) printf 'FAIL %s (mixed): judged verified vendor file\n%s\n' "$gate" "$out" >&2; exit 1 ;;
		esac
		git -C "$repo" rm -q --cached -- "$own"
		printf 'PASS %s: verified vendor skipped, non-vendor refused\n' "$gate"
	fi
	if [ "$selection" != skip-ok ]; then
		for scenario in mismatch unlisted personal absent malformed verify-malformed wrong-path wrong-hash; do
			judge "$scenario"
			expect_refusal "$vendor"
		done
		# Verification observes restored working bytes, not the hand-edited index.
		printf '# staged-only edit\n' >> "$repo/$vendor"
		git -C "$repo" add -- "$vendor"
		write_bad "$repo/$vendor"
		judge ok
		expect_refusal "$vendor"
		printf 'PASS %s: unverifiable provenance and staged-only edits refused\n' "$gate"
	fi
done

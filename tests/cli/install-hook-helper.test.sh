#!/bin/sh
# KITHOOKHELPER1 (ompkit-4k2ux, HOOKHELPER1): in a repo whose hooks dir is git-tracked (core.hooksPath=.githooks), a
# tracked legacy member that sources "<own dir>/kitlib-tmp.sh" or kitlib-findings.sh finds no helper there, because the
# installer puts kit helpers in the $GIT_DIR mirror. Every commit in that repo was refused (clutterfreespaces.ios,
# 2026-11-23 and 2026-11-29). The installer must place each named helper beside the member as an untracked,
# exclude-listed file (never writing a tracked path), and --check must name any member whose helper is absent.
#
#   sh tests/cli/install-hook-helper.test.sh               install, clean tree, helpers beside members, commit passes
#   sh tests/cli/install-hook-helper.test.sh check-refuses --check names a member whose helper was removed or edited
#
# HOOKHELPER_INSTALLER swaps in another installer; scripts/plant-parent.sh points it at the parent's copy.
# Production literals for affected-tests.ts: scripts/install-commit-msg-bead.sh
# shellcheck source=tests/cli/git-env-fixtures.sh
. "$(CDPATH='' cd -- "$(dirname "$0")" && pwd)/git-env-fixtures.sh"
set -u
KITREPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
INSTALLER=${HOOKHELPER_INSTALLER:-$KITREPO/scripts/install-commit-msg-bead.sh}
CASE=${1:-install}
case $CASE in install | check-refuses) ;; *)
	printf 'usage: sh tests/cli/install-hook-helper.test.sh [check-refuses]\n' >&2
	exit 2
	;;
esac
REPO_TMP="$KITREPO/var/agent-tmp"
mkdir -p "$REPO_TMP"
# shellcheck source=scripts/kitlib-tmp.sh
. "$KITREPO/scripts/kitlib-tmp.sh"
printenv TMPDIR >/dev/null || KITLIB_TMP_ROOT=$REPO_TMP
kitlib_tmp TMP install-hook-helper-test || exit 1
TMP=$(CDPATH='' cd -- "$TMP" && pwd -P) || exit 1
export TMPDIR="$TMP"
# No tracker resolves in a fixture: the bead-id member passes an id it cannot look up.
BEADS_DB="$TMP/absent.db"
export BEADS_DB
pass=0
fail=0
ok() { if [ "$1" = 0 ]; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'FAIL %s\n' "$2"; fi; }

# A repo-owned chain runner: every executable NN- member of hooks.d/<kind> runs in sort order; first refusal wins.
repo_runner() {
	cat <<'EOF'
#!/bin/sh
# repo-owned chain runner (fixture)
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
kind=$(basename -- "$0")
for member in "$here/hooks.d/$kind"/[0-9][0-9]-*; do
	[ -x "$member" ] || continue
	"$member" "$@" || exit $?
done
EOF
}

# legacy_member HELPER: a tracked kit-era member that sources its helper from beside itself, as the CFS ones did.
legacy_member() {
	cat <<EOF
#!/bin/sh
here=\$(CDPATH='' cd -- "\$(dirname -- "\$0")" && pwd -P)
[ -f "\$here/$1" ] || { printf 'legacy-member: $1 missing beside %s\n' "\$0" >&2; exit 1; }
. "\$here/$1"
exit 0
EOF
}

# tracked_repo NAME: core.hooksPath=.githooks, tracked runners and two tracked legacy members, one per helper.
tracked_repo() {
	dir="$TMP/$1"
	mkdir -p "$dir/.githooks/hooks.d/pre-commit" "$dir/.githooks/hooks.d/commit-msg" || return 1
	git -C "$dir" init -q -b main || return 1
	git -C "$dir" config user.email t@example.invalid
	git -C "$dir" config user.name t
	git -C "$dir" config core.hooksPath .githooks
	for kind in pre-commit commit-msg; do
		repo_runner > "$dir/.githooks/$kind"
		chmod +x "$dir/.githooks/$kind"
	done
	legacy_member kitlib-tmp.sh > "$dir/.githooks/hooks.d/pre-commit/10-legacy-imports"
	legacy_member kitlib-findings.sh > "$dir/.githooks/hooks.d/commit-msg/20-legacy-msg"
	chmod +x "$dir/.githooks/hooks.d/pre-commit/10-legacy-imports" "$dir/.githooks/hooks.d/commit-msg/20-legacy-msg"
	printf 'seed\n' > "$dir/README.txt"
	git -C "$dir" add -A
	# The seed predates the install: the legacy members would refuse it without their helpers.
	git -C "$dir" commit -q --no-verify -m "[test] seed fixture-1" -m "Bead: fixture-1" || return 1
	printf '%s' "$dir"
}
exclude_of() { printf '%s/.git/info/exclude' "$1"; }

R=$(tracked_repo r) || exit 1
sh "$INSTALLER" "$R" > "$TMP/install.out" 2>&1
ok $? "install rc: $(tail -3 "$TMP/install.out")"

if [ "$CASE" = install ]; then
	dirt=$(git -C "$R" status --porcelain --untracked-files=all)
	if [ -z "$dirt" ]; then ok 0 "clean"; else ok 1 "install left a git-visible path: $dirt"; fi
	for pair in pre-commit/kitlib-tmp.sh commit-msg/kitlib-findings.sh; do
		if [ -f "$R/.githooks/hooks.d/$pair" ]; then ok 0 x; else ok 1 "helper $pair beside its tracked member"; fi
		cmp -s "$R/.githooks/hooks.d/$pair" "$KITREPO/scripts/${pair#*/}"; ok $? "helper $pair is byte-identical to the kit source"
		if [ -x "$R/.githooks/hooks.d/$pair" ]; then ok 1 "helper $pair stays inert (not executable)"; else ok 0 x; fi
		grep -qx "/.githooks/hooks.d/$pair" "$(exclude_of "$R")"; ok $? "exclude block lists $pair"
	done
	if git -C "$R" ls-files --error-unmatch .githooks/hooks.d/pre-commit/kitlib-tmp.sh >/dev/null 2>&1; then ok 1 "helper must stay untracked"; else ok 0 "helper untracked"; fi
	# A tracked path is never written: the members are byte-identical to the seed commit.
	git -C "$R" diff --quiet HEAD -- .githooks; ok $? "tracked members unmodified"
	# A repeat install stays clean and keeps the helpers.
	sh "$INSTALLER" "$R" > "$TMP/install2.out" 2>&1
	ok $? "second install rc: $(tail -3 "$TMP/install2.out")"
	dirt=$(git -C "$R" status --porcelain --untracked-files=all)
	if [ -z "$dirt" ]; then ok 0 "clean twice"; else ok 1 "second install left a git-visible path: $dirt"; fi
	if [ -f "$R/.githooks/hooks.d/pre-commit/kitlib-tmp.sh" ]; then ok 0 x; else ok 1 "helper kept after the second install"; fi
	sh "$INSTALLER" --check "$R" > "$TMP/check.out" 2>&1
	ok $? "--check fresh after install: $(cat "$TMP/check.out")"
	# The point of the install: a commit passes the whole chain with no hand-copied helper.
	printf 'notes\n' > "$R/notes.txt"
	git -C "$R" add -A
	printf '[test] add notes fixture-1\n\nBead: fixture-1\n' > "$TMP/msg"
	(CDPATH='' cd -- "$R" && git commit -q -F "$TMP/msg") > "$TMP/commit.out" 2>&1
	ok $? "commit through the tracked legacy members passes: $(tail -5 "$TMP/commit.out")"
else
	sh "$INSTALLER" --check "$R" > "$TMP/check-ok.out" 2>&1
	ok $? "--check fresh before the helper is removed: $(cat "$TMP/check-ok.out")"
	rm -f "$R/.githooks/hooks.d/pre-commit/kitlib-tmp.sh"
	sh "$INSTALLER" --check "$R" > "$TMP/check-missing.out" 2>&1
	rc=$?
	if [ "$rc" != 0 ]; then ok 0 x; else ok 1 "--check refuses a tracked member without its helper (rc=$rc)"; fi
	grep -q '10-legacy-imports' "$TMP/check-missing.out"; ok $? "--check names the member 10-legacy-imports"
	if grep -q '20-legacy-msg' "$TMP/check-missing.out"; then ok 1 "--check must not name the member whose helper is present"; else ok 0 "--check names only the affected member"; fi
	sh "$INSTALLER" "$R" > "$TMP/reinstall.out" 2>&1
	ok $? "reinstall rc: $(tail -3 "$TMP/reinstall.out")"
	[ -f "$R/.githooks/hooks.d/pre-commit/kitlib-tmp.sh" ]; ok $? "reinstall restores the helper"
	printf '# edited\n' >> "$R/.githooks/hooks.d/commit-msg/kitlib-findings.sh"
	sh "$INSTALLER" --check "$R" > "$TMP/check-stale.out" 2>&1
	rc=$?
	[ "$rc" != 0 ] && grep -q '20-legacy-msg' "$TMP/check-stale.out"; ok $? "--check names a member whose helper differs from the kit source (rc=$rc)"
fi

printf 'install-hook-helper (%s): %s passed, %s failed\n' "$CASE" "$pass" "$fail"
[ "$fail" = 0 ]

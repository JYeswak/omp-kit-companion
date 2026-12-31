#!/bin/sh
# autocut-page-parent.sh failure|stall: run the acceptance test against the pinned parent
# scripts extracted from Git, proving the new test fails when the candidate behavior is absent (rc 1).
set -u
case ${1:-} in
	failure) test_file=tests/cli/autocut-page.test.ts; pattern='failed pages and recent wait' ;;
	stall) test_file=tests/cli/autocut-stall-page.test.ts; pattern='three timeouts page, then deduplicate' ;;
	*) printf 'usage: autocut-page-parent.sh failure|stall\n' >&2; exit 2 ;;
esac
REPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../../.." && pwd -P) || exit 2
mkdir -p "$REPO/var/agent-tmp" || exit 2
. "$REPO/scripts/kitlib-tmp.sh"
KITLIB_TMP_ROOT="$REPO/var/agent-tmp" kitlib_tmp PARENT autocut-page-parent || exit 2
base=${AUTOCUT_PARENT_BASE:-bcac3a1d3ddf32f1525f8efe88dc6cc61e690b15}
export GIT_CEILING_DIRECTORIES="${GIT_CEILING_DIRECTORIES:-$REPO}"
git -C "$REPO" archive "$base" scripts | tar -xf - -C "$PARENT" || exit 2
cd "$REPO" || exit 2
AUTOCUT_SCRIPT="$PARENT/scripts/autocut.sh" \
RELEASE_VERDICT_START="$PARENT/scripts/release-verdict-start.py" \
	bun test "$test_file" --test-name-pattern "$pattern"

#!/bin/sh
# autocut-page-parent.sh failure: run the autocut page acceptance test against the pinned parent
# scripts extracted from Git, proving the new test fails when page_release is absent (rc 1).
set -u
case ${1:-} in
	failure) ;;
	*) printf 'usage: autocut-page-parent.sh failure\n' >&2; exit 2 ;;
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
	bun test tests/cli/autocut-page.test.ts --test-name-pattern 'failed pages and recent wait'

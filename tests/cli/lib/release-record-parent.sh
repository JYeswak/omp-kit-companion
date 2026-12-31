#!/bin/sh
# release-record-parent.sh publish: run the publish-record acceptance test against the pinned
# parent release-local.sh scripts extracted from Git, proving the missing publication record
# reaches a Bun assertion failure and observes no Board post (rc 1).
set -u
case ${1:-} in
	publish) ;;
	*) printf 'usage: release-record-parent.sh publish\n' >&2; exit 2 ;;
esac
REPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../../.." && pwd -P) || exit 2
mkdir -p "$REPO/var/agent-tmp" || exit 2
. "$REPO/scripts/kitlib-tmp.sh"
KITLIB_TMP_ROOT="$REPO/var/agent-tmp" kitlib_tmp PARENT release-record-parent || exit 2
base=${RELEASE_RECORD_PARENT_BASE:-58406525e119f2e0984033248904f644f57c9ef3}
export GIT_CEILING_DIRECTORIES="${GIT_CEILING_DIRECTORIES:-$REPO}"
git -C "$REPO" archive "$base" scripts | tar -xf - -C "$PARENT" || exit 2
cd "$REPO" || exit 2
RELEASE_LOCAL_SCRIPT="$PARENT/scripts/release-local.sh" \
AUTOCUT_SCRIPT="$PARENT/scripts/autocut.sh" \
RELEASE_VERDICT_START="$PARENT/scripts/release-verdict-start.py" \
	bun test tests/cli/release-publish-record.test.ts --test-name-pattern 'acknowledged publish records'

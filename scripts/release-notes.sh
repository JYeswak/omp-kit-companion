#!/bin/sh
set -eu
SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname "$0")" && pwd -P)
command -v bun >/dev/null 2>&1 || { echo 'release-notes: Bun is required' >&2; exit 3; }
if [ "${1:-}" = product-beads ]; then
	for arg in "$@"; do
		[ "$arg" = --base-commit ] || continue
		# Local object reads only; an empty allowlist also fences Git before --no-lazy-fetch.
		export GIT_ALLOW_PROTOCOL='' GIT_NO_LAZY_FETCH=1 GIT_NO_REPLACE_OBJECTS=1 GIT_OPTIONAL_LOCKS=0
		break
	done
fi
exec bun run --no-env-file --config=/dev/null "$SCRIPT_DIR/release-notes.ts" "$@"

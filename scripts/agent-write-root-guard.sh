#!/bin/sh
# agent-write-root-guard.sh — agent write roots must resolve to the external working volume
# (ompkit-hya3nm.4). Thin wrapper over src/kitlib/write-root.ts.
#
#   sh scripts/agent-write-root-guard.sh [--override <reason>] <write-root>...
#
# Refuses a write root that resolves to the internal working volume with code
# WRITE_ROOT_INTERNAL_VOLUME, naming the path, its resolved volume and the expected working
# volume. Allow-listed internal-only state (tracker databases, launchd plists) and a recorded
# operator override (--override or OMP_KIT_WRITE_ROOT_OVERRIDE) are admitted.
# Exit 0 admitted, 1 refused, 2 usage error.
set -u
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
module="$here/../src/kitlib/write-root.ts"
[ -f "$module" ] || { printf 'agent-write-root-guard: REFUSED: write-root module missing at %s; rerun scripts/install-commit-msg-bead.sh\n' "$module" >&2; exit 1; }
command -v bun >/dev/null 2>&1 || { printf 'agent-write-root-guard: REFUSED: bun is unavailable so the write-root guard cannot run\n' >&2; exit 1; }
exec bun run --no-env-file --config=/dev/null "$module" "$@"

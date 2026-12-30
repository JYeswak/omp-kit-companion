#!/bin/sh
# Replay the admission assertion with the original reservation holder logic.
# Exit 1 only for the expected refusal; a broken fixture/plant is exit 2.
set -u
out=$(sh scripts/plant-parent.sh src/board-reservations-cli.ts SEATRESOLVE_PARENT_MODULE -- \
	bun test tests/cli/seat-resolve-member.test.ts --test-name-pattern 'bound seat admits own hold' 2>&1)
rc=$?
printf '%s\n' "$out"
case "$rc:$out" in
	1:*'"code":"AGENT_NAME_REQUIRED"'*'Expected: 0'*'Received: 1'*) exit 1 ;;
	*) printf '%s\n' 'seat-resolve-parent: missing the expected admission assertion refusal' >&2; exit 2 ;;
esac

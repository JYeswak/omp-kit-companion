#!/bin/sh
# checkout-hook-probe.sh — CHECKOUTHOOKS1 (ompkit-9vgbt)
# An ovnfs checkout gets its own git dir and, without wiring, no hooks directory at all: a `git push`
# from it runs no gate. This probe answers one question about one checkout - does a push there reach the
# installed pre-push gate? - and nothing else.
# Usage: checkout-hook-probe.sh [--expect-missing] [CHECKOUT]
#   default           the checkout is gated: hooks dir holds pre-push, exit 0; otherwise exit 1
#   --expect-missing  prove the probe reddens on a hookless checkout: exit 1 when the gate is missing,
#                     exit 0 when it is present (the defect is gone)
set -u
expect_missing=0
if [ "${1:-}" = "--expect-missing" ]; then expect_missing=1; shift; fi
target=${1:-.}
if ! root=$(git -C "$target" rev-parse --show-toplevel 2>/dev/null); then
	printf 'checkout-hook-probe: not a git checkout: %s\n' "$target" >&2
	exit 2
fi
hooks=$(git -C "$root" rev-parse --path-format=absolute --git-path hooks 2>/dev/null) || hooks=
if [ -z "$hooks" ]; then
	printf 'checkout-hook-probe: cannot resolve the hooks path for %s\n' "$root" >&2
	exit 2
fi
if [ -f "$hooks/pre-push" ]; then
	if [ "$expect_missing" = 1 ]; then
		printf 'checkout-hook-probe: GATED %s hooks=%s (expected a hookless checkout)\n' "$root" "$hooks"
		exit 0
	fi
	printf 'checkout-hook-probe: GATED %s hooks=%s\n' "$root" "$hooks"
	exit 0
fi
if [ "$expect_missing" = 1 ]; then
	printf 'checkout-hook-probe: UNGATED %s hooks=%s (no pre-push: a push here runs no gate)\n' "$root" "$hooks"
	exit 1
fi
printf 'checkout-hook-probe: UNGATED %s hooks=%s (no pre-push: a push here runs no gate)\n' "$root" "$hooks" >&2
exit 1

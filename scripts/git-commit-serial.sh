#!/bin/sh
# shellcheck shell=sh
# git-commit-serial.sh -- GITLOCK-SERIAL1 (ompkit-fp72.19.1.9.4): one commit at a time per checkout, for
# shell callers.
#
# WHY: agents share a checkout. Two `git commit` calls that overlap collide on .git/index.lock ("Unable to
# create '.../index.lock': File exists"), and one writer loses its commit to a retry. Every commit made
# through this entry therefore takes an exclusive flock on <gitdir>/omp-kit-commit.lock first, so concurrent
# commits queue for seconds and both land with no lock error. The lock is per checkout: `git rev-parse
# --absolute-git-dir` resolves it, so a linked worktree locks its own gitdir, never the main one.
#
# The flock, its timeout, the bounded retry for writers that bypass this entry, and the SIGTERM cleanup live
# in scripts/kit-commit.py -- the kit's one commit serializer. This file is the stable shell entry for
# callers that must not depend on Python syntax (hooks, land wrappers, operator scripts); it forwards every
# argument unchanged, so the two share exactly one lock implementation.
#
#   git-commit-serial.sh [--repo DIR] [--flock-timeout S] [--retries N] [--] [commit] <git commit args...>
#
#   --repo DIR          commit in DIR, whatever the caller's cwd
#   --flock-timeout S   wait at most S seconds for the checkout (default 120)
#   --retries N         retry git's own index.lock collision N times (default 5)
#
# Stdin is /dev/null, so an editor-opening `git commit` fails instead of hanging; pass -m. Exit status is
# git's, except 75 when the flock times out and 2 on usage errors.
set -u

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P) || exit 1
if ! command -v python3 >/dev/null 2>&1; then
	printf 'git-commit-serial: python3 not found on PATH; the checkout flock needs it\n' >&2
	exit 127
fi
# kit-commit.py is committed executable and carries the flock; exec keeps the caller's signals and exit status.
exec "$here/kit-commit.py" "$@"

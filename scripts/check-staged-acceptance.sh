#!/bin/sh
# TESTPATH1: lint changed bead acceptance rows with box-lint before a commit.
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
root=$(git rev-parse --show-toplevel) || { printf 'staged-acceptance: not inside a work tree\n' >&2; exit 1; }
cd "$here" || exit 1
exec python3 -B check-staged-acceptance.py --repo "$root"

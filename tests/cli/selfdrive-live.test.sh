#!/bin/sh
# SELFDRIVE1 live wrapper: bounded driver on an explicitly authorized disposable seat.
set -eu

KITREPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
exec sh "$KITREPO/tests/cli/selfdrive-live-driver.sh"

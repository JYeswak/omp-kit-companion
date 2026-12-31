#!/bin/sh
# Run source staged-file checks and INSTALLED staged pre-commit members.
# With --message, prepare the fresh gate outside Git's index lock after these
# checks pass. commit-msg then verifies the unchanged candidate; without a
# message this remains cheap author feedback, not commit admission.
# Staged checks by default, plus affected AFFECTED-SCAN source-scanning suites run
# locally under SOURCE_SCAN_TEST_BUDGET_S (60 s) and named in the output; no brief
# or guard may require a test verdict from the default run. --tests none disables
# that run explicitly. Explicit [--tests FILE...|affected] is remote-only: those files
# run on a Contabo worker via `rch exec --job --require-remote` in the verdict's
# export layout (judged index archive stamped with HEAD, fresh `git init -q`,
# long TMPDIR, the gate's suite-metrics runner under heavy); a failure is
# REFUSED EXPORT_TEST_FAILED FILE. Without a free remote worker the run refuses
# REFUSED EXPORT_REMOTE_UNAVAILABLE with no Studio fallback, and Mac-only tests
# refuse REFUSED EXPORT_MAC_ONLY_REMOTE (GitHub long-mac-service, never local).
# Without --message, Deploy-Step previews the obligation; stale-worktree,
# reversal authority and commit-notes are explicitly NOT_JUDGED.
# Exits 0 when executed checks pass (not commit admission), 1 findings or broken
# installed gates, 2 setup failure. No installed kit is UNKNOWN, not PASS, and
# leaves the exit code unchanged. Supply the real message for note coverage.
# Notes use both the native release floor and HEAD delta: an existing fragment
# is not coverage for a follow-on commit that contributes no new note.
# Reservation and bead/message policy remain the real commit/push guards.
# ShellCheck follows the full effective-index helper closure and staged config,
# using fresh-gate's koalaman/shellcheck:v0.9.0, default severity, -x -P /archive.
# Docker and its cached image are required; unavailable is UNJUDGED, never a
# local-version green fallback or an image download during cheap feedback.
# An omp-kit preflight verb should wrap this entrypoint, not fork it.
set -eu
caller=$(pwd -P)
CDPATH='' cd -- "$(dirname -- "$0")"
# HOOKCHECKOUT1 (ompkit-6mv1e): an ovnfs checkout runs no Git hook until its core.hooksPath names the source
# repo's hooks. Provision it here, before the cheap checks, so the commit that follows this preflight is
# judged by the same gate as a canonical commit; a checkout whose source hooks cannot be found refuses.
sh ./hookchain-provision.sh "$caller" || exit $?
# One process owns the export and catches a signal sent to the command the caller started.
exec python3 -B commit-preflight.py --prepare-fresh-gate "$caller" "$@"

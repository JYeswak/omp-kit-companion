#!/usr/bin/env bash
# scripts/release-local.sh: LOCAL-RELEASE-V1 (ompkit-v66l.27.11, J-2026-10-18-30), the dsr-style local release.
#
# Run on the signing Mac. It cuts one omp-kit release without the CI qualification pipeline:
#   1. preflight  use the version already on origin/main (or an explicit --source there).
#                 GitHub must have passed CI, CI long tier, and native candidate qualification for that exact commit.
#   2. build      after the hosted readback and signing-identity preflight, build every ship-set platform
#                 (darwin-arm64-none, linux-arm64-gnu, linux-x64-gnu) from an exact-commit `git archive`
#                 export with scripts/package-release.sh, exactly as ci.yml build-candidates does (bun
#                 cross-compiles the linux targets); the unsigned release-index.json as native-candidate.py
#                 writes it. darwin-x64-none is not in the ship set and is never built.
#   3. sign       Developer ID sign (hardened runtime, timestamp, source entitlements) every darwin Mach-O,
#                 notarize, and prove with scripts/devid_release.py verify --execute, as sign-darwin-release.sh
#                 does; the final index changes only the darwin digests.
#   4. checksum   SHA256SUMS over release-index.json and the archives.
#   4b. rule-gate the postcheck's ttsr coverage gate (every rule needs fire+quiet fixtures) on the exact-commit source.
#   4c. repro-gate cross-host repro check on the release artifact; REPRO_MISMATCH exits 4 before tag/draft (--dry-run skips it).
#   --dry-run never creates a commit, tags, or writes to GitHub.
#   5. tag        push the lightweight tag v<version> -> source (never forced, never re-tagged).
#   6. draft      create the draft release with the notes from release-notes.sh and require GitHub's recorded
#                 digest of every asset to equal the local bytes.
#   7. attest     dispatch release.yml (mode=local-attest) at --ref v<version>; it re-checks the draft against
#                 SHA256SUMS, attests SLSA provenance + SBOMs with GitHub OIDC (the consumers' pinned trust root),
#                 verifies with the consumer's verifier, attaches each archive's verified signature and publishes.
#   8. verify     download public bytes, check SHA256SUMS and the local bytes, verify the attached signatures
#                 (or fetch legacy attestations for older tags), then check Gatekeeper on the darwin binary.
#   9. install    default for real cuts: updater, narrow browser-state reconcile, all-profile relink,
#                 real align and CLI version readback. After public verification, the next-version advance
#                 is derived from a fresh clone of hosted main, reproduced independently at the published
#                 source, and landed with `omp-kit land --exact-parent` (NEXTVERAUTO1); it is reported separately.
#
# Usage: scripts/release-local.sh [--version X.Y.Z | --next] [--source SHA] [--dry-run] [--install | --no-install [--wake-installer]] [--hotfix-decision J-YYYY-MM-DD-NN] [--emergency-cut] [--caller-commit-next-version] [--prepare-only --handoff DIR] [--handoff DIR]
# RELEASEPREP1: --prepare-only stages the unsigned packages, release notes and both rule proofs into an owned private
# handoff directory while hosted qualification is still running, then exits BEFORE sign/tag/draft/install
# and never unlocks the keychain. A normal run given --handoff rechecks hosted qualification, then consumes those
# exact bytes only when every identity and digest still matches; anything changed or unreadable falls back to the cold build.
# --wake-installer requests an existing configured kit-update wake after verified publication. The updater still owns install and its timer is the fallback.
# Resume only the next-version advance of a published release: --advance-only --fresh-main --version X.Y.Z
# Resume a release stranded after its draft (tag and draft exist, attest failed):
#   --resume-from-draft --version X.Y.Z (adopts the tag and draft, re-dispatches attest, then verify/install/next-version)
# If interrupted after tagging but before draft creation, add --source <expected-full-sha>:
#   rebuild, qualify and sign that exact source, adopt only its matching tag, then create the missing draft.
# --caller-commit-next-version prepares the next-version paths/message without committing or pushing them.
# It exits 3 while that caller-owned commit is pending (requires the caller's own main checkout). --emergency-cut (EMERGENCYCUT1) lets one owner-signed permit (release-preflight.sh emergency) admit a count-only early cut; automatic cuts never pass it.
# Environment:
#   TMPDIR                             an owned scratch directory (required); the build tree is removed on exit
#   OMP_KIT_REPRO_CHECK_CMD            test-only override for the pre-publish `omp-kit repro check` command
#   OMP_KIT_REPO                       GitHub repository (default: JYeswak/omp-kit-companion)
#   OMP_KIT_DEVID_SHA1                 codesigning identity SHA-1 (default: the unique Developer ID identity)
#   OMP_KIT_NOTARY_PROFILE             notarytool profile in the signing keychain (default: omp-kit-notary)
#   OMP_KIT_SIGNING_KEYCHAIN           signing keychain (default: ~/Library/Keychains/uds-signing.keychain-db)
#   OMP_KIT_SIGNING_KEYCHAIN_PASSWORD  file holding its password (default: ~/.config/uds/signing-keychain.pw)
#   OMP_KIT_INSTALL_PREFIX             installed kit prefix (default: ~/.local/opt/omp-kit)
# Exit: 0 installed/released (or dry run complete), 2 usage, 3 caller-owned next-version commit pending, 4 refused,
#   5 the next-version advance was not reproduced or land refused it (never retried; the release stays published).
# bash only, never `sh`: macOS /bin/sh is bash in POSIX mode, which runs the early stages, then aborts on the process
# substitution at the sign stage with no failing command, so the EXIT trap re-exited 0 (2026-10-22 lead run of 0.2.73).
if [ -n "${OMP_KIT_RELEASE_LOCAL_COPIED:-}" ]; then
	ROOT="${OMP_KIT_RELEASE_LOCAL_ROOT:?copied release runner requires its source root}"
else
	ROOT="$(CDPATH='' cd -- "$(/usr/bin/dirname "$0")/.." && pwd -P)" || exit 4
fi
# shellcheck source=scripts/fixed-env.sh
. "$ROOT/scripts/fixed-env.sh" || exit 4
if [ -z "${BASH_VERSION:-}" ] || (set -o | grep -q '^posix[[:space:]]*on'); then
	echo "release-local: run it with bash (./scripts/release-local.sh), not sh" >&2
	exit 2
fi
set -euo pipefail
if [ -z "${OMP_KIT_RELEASE_ROUTE:-}" ]; then
	if [ -n "${OMP_KIT_RELEASE_LOCAL_COPIED:-}" ]; then OMP_KIT_RELEASE_ROUTE=copied; else OMP_KIT_RELEASE_ROUTE=direct; fi
fi
export OMP_KIT_RELEASE_ROUTE
# RELSCRIPTCOPY1 (ompkit-1ra0d.187): a landing that edits this file while a release runs used to kill
# the running release with a bash syntax error, because bash reads this file incrementally. Copy the
# runner and its supervisor into the caller's owned scratch, then use the supervisor's runner mode so
# cancellation is forwarded even while Bash waits on command substitution.
if [ -z "${OMP_KIT_RELEASE_LOCAL_COPIED:-}" ]; then
	if [ -n "${TMPDIR:-}" ] && [ -d "${TMPDIR:-}" ]; then # tempsafe: reads only the caller's owned scratch path; the copies below create no new temp root
		_rlc_dir="$TMPDIR/release-local-copy" # tempsafe: subdir of the caller's owned scratch, released with it
		/bin/mkdir -p "$_rlc_dir"
		_rlc_copy="$_rlc_dir/release-local.sh"
		_rlc_helper="$_rlc_dir/limit-process-tree.sh"
		/bin/cp -p "${BASH_SOURCE[0]}" "$_rlc_copy"
		/bin/cp -p "$ROOT/scripts/limit-process-tree.sh" "$_rlc_helper"
		OMP_KIT_RELEASE_LOCAL_COPIED=1 OMP_KIT_RELEASE_LOCAL_ROOT="$ROOT" \
			exec /bin/sh "$_rlc_helper" --release-runner -- /bin/bash "$_rlc_copy" ${1+"$@"}
	fi
fi
unset _rlc_dir _rlc_copy _rlc_helper || true
REPO="${OMP_KIT_REPO:-JYeswak/omp-kit-companion}"
# Read-only probe exercises the same bootstrap as an actual cut, before any mutation.
if [ "${1:-}" = --check-env ]; then
	cd "$ROOT/scripts"
	exec python3 -B -m suite-metrics runtime-environment
fi
SHIP=(darwin-arm64-none linux-arm64-gnu linux-x64-gnu)
AUTHORITY='Developer ID Application: Joshua Nowak (XGL9CXRCT5)'
NOTARY_PROFILE="${OMP_KIT_NOTARY_PROFILE:-omp-kit-notary}"
KEYCHAIN="${OMP_KIT_SIGNING_KEYCHAIN:-$HOME/Library/Keychains/uds-signing.keychain-db}"
KEYCHAIN_PASSWORD="${OMP_KIT_SIGNING_KEYCHAIN_PASSWORD:-$HOME/.config/uds/signing-keychain.pw}"
INSTALL_PREFIX="${OMP_KIT_INSTALL_PREFIX:-$HOME/.local/opt/omp-kit}"
# Only explicit caller-owned bookkeeping prepares files in the caller's checkout, even if install refuses.
ADVANCE_PENDING=0
advance_after_refusal() {
	ADVANCE_PENDING=0
	echo "release-local: v$VERSION is published; checking caller-owned next-version bookkeeping before exiting" >&2
	advance_next_version
	local advance_state="main states the next version"
	if [ "${NEXT_VERSION_COMMIT_PENDING:-0}" = 1 ]; then
		if [ -n "$NEXT_SHA" ]; then advance_state="next-version commit $NEXT_SHA awaits caller publication"
		else advance_state="next-version files are prepared but not committed"; fi
	fi
	print_install_remedy "$advance_state"
}
print_install_remedy() {
	echo "release-local: refused: v$VERSION is published${1:+ and $1}, but it is not installed (refusal above); install it with: ${INSTALL_REMEDY:-$INSTALL_PREFIX/bin/omp-kit update --apply --yes --version $VERSION --index <abs release-index.json> --archive <abs $DARWIN>}" >&2
}
die() {
	echo "release-local: refused: $*" >&2
	if [ "${ADVANCE_PENDING:-0}" = 1 ]; then advance_after_refusal
	elif [ -n "${RELEASED_AT:-}" ] && [ "${INSTALL:-0}" = 1 ] && [ "${INSTALLED:-0}" = 0 ]; then print_install_remedy ""; fi
	exit 4
}
say() { echo "== $*"; }
# ONECUTTER1 (ompkit-fl3o9): one machine-wide release-cutter lease. Inline so the copied runner and
# every sliced release fixture stay self-contained; a second cutter refuses naming the live holder and
# exits 4, a dead holder's lease is reclaimed once, and a child of the holder is the same cutter.
release_cutter_lock_acquire() { # DIR PID SEAT VERSION SOURCE
	_lock=$1 _pid=$2 _seat=$3 _version=$4 _source=$5
	if [ "${OMP_KIT_RELEASE_CUTTER_HELD:-}" = "$_lock" ]; then
		CUTTER_LOCK_DIR=''
		return 0
	fi
	/bin/mkdir -p "$(/usr/bin/dirname "$_lock")" 2>/dev/null || return 4
	if ! /bin/mkdir "$_lock" 2>/dev/null; then
		_holder_pid=$(/usr/bin/sed -n 's/^pid=//p' "$_lock/owner" 2>/dev/null | /usr/bin/head -1)
		if [ -n "$_holder_pid" ] && ! /bin/kill -0 "$_holder_pid" 2>/dev/null; then
			_stale="$_lock.stale.$$"
			if /bin/mv "$_lock" "$_stale" 2>/dev/null; then
				/bin/rm -f "$_stale/owner" 2>/dev/null || true
				/bin/rmdir "$_stale" 2>/dev/null || true
			fi
			/bin/mkdir "$_lock" 2>/dev/null || {
				echo "release-local: REFUSED: another release cutter holds $_lock" >&2
				return 4
			}
		else
			echo "release-local: REFUSED: another release cutter holds $_lock: $(/usr/bin/tr '\n' ' ' < "$_lock/owner" 2>/dev/null)" >&2
			return 4
		fi
	fi
	{
		printf 'pid=%s\n' "$_pid"
		printf 'seat=%s\n' "${_seat:-unknown}"
		printf 'version=%s\n' "${_version:-next}"
		printf 'source=%s\n' "${_source:-origin/main}"
		printf 'started=%s\n' "$(/bin/date -u +%Y-%m-%dT%H:%M:%SZ)"
	} >"$_lock/owner" 2>/dev/null || {
		/bin/rm -f "$_lock/owner" 2>/dev/null || true
		/bin/rmdir "$_lock" 2>/dev/null || true
		echo "release-local: REFUSED: cannot record the release cutter lease at $_lock" >&2
		return 4
	}
	export CUTTER_LOCK_DIR="$_lock"
	export OMP_KIT_RELEASE_CUTTER_HELD="$_lock"
	return 0
}
release_cutter_lock_release() { # DIR
	[ -n "${1:-}" ] || return 0
	/bin/rm -f "$1/owner" 2>/dev/null || true
	/bin/rmdir "$1" 2>/dev/null || echo "release-local: WARNING: could not remove the release cutter lease at $1; a later cutter reclaims it when this pid is dead" >&2
}
DRY_RUN=0
ADVANCE_ONLY=0
PREPARE_ONLY=0
HANDOFF_DIR=''
CI_STATE=green
USED_HANDOFF=0
FRESH_MAIN=0
RESUME_FROM_DRAFT=0
RESUME_FROM_TAG=0
CALLER_COMMIT_NEXT_VERSION=0
NEXT_VERSION_COMMIT_PENDING=0
VERSION=''
HOTFIX_DECISION=''
EMERGENCY=0
SOURCE=''
NEXT=0
TAG_PUSH_SECONDS=''
PUSH_STARTED=''
INSTALL=1
WAKE_INSTALLER=0
INSTALLED=0
RELEASED_AT=''
while [ "$#" -gt 0 ]; do
	case "$1" in
		--dry-run) DRY_RUN=1; shift ;;
		--advance-only) ADVANCE_ONLY=1; shift ;;
		--fresh-main) FRESH_MAIN=1; shift ;;
		--resume-from-draft) RESUME_FROM_DRAFT=1; shift ;;
		--caller-commit-next-version) CALLER_COMMIT_NEXT_VERSION=1; shift ;;
		--emergency-cut) EMERGENCY=1; shift ;;
		--prepare-only) PREPARE_ONLY=1; shift ;;
		--handoff) HANDOFF_DIR="${2:-}"; shift 2 ;;
		--version) VERSION="${2:-}"; shift 2 ;;
		--hotfix-decision)
			sh "${OMP_KIT_RELEASE_CONTROL_SCRIPTS:-$ROOT/scripts}/release-preflight.sh" hotfix_decision "${2:-}" || exit 2
			HOTFIX_DECISION=$2; shift 2 ;;
		--next) NEXT=1; shift ;;
		--source) SOURCE="${2:-}"; shift 2 ;;
		--install) INSTALL=1; shift ;;
		--no-install) INSTALL=0; shift ;;
		--wake-installer) WAKE_INSTALLER=1; shift ;;
		-h|--help) sed -n '2,44p' "${BASH_SOURCE[0]}"; exit 0 ;;
		*) echo "release-local: unknown argument: $1" >&2; exit 2 ;;
	esac
done
[ -z "$VERSION" ] || [[ "$VERSION" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || { echo "release-local: --version must be X.Y.Z" >&2; exit 2; }
[ -z "$SOURCE" ] || [[ "$SOURCE" =~ ^[0-9a-f]{40}$ ]] || { echo "release-local: --source must be a full commit SHA" >&2; exit 2; }
[ "$NEXT" = 0 ] || [ -z "$VERSION" ] || { echo "release-local: use --next or --version, not both" >&2; exit 2; }
[ "$NEXT" = 0 ] || [ -z "$SOURCE" ] || { echo "release-local: do not combine --next with --source" >&2; exit 2; }
if [ "$WAKE_INSTALLER" = 1 ] && { [ "$INSTALL" != 0 ] || [ "$DRY_RUN" = 1 ] || [ "$ADVANCE_ONLY" = 1 ] || [ "$CALLER_COMMIT_NEXT_VERSION" = 1 ] || [ "$PREPARE_ONLY" = 1 ]; }; then
	echo "release-local: --wake-installer requires --no-install on an actual publishing run" >&2
	exit 2
fi
if [ "$ADVANCE_ONLY" = 1 ]; then
	{ [ -n "$VERSION" ] && [ "$NEXT" = 0 ] && [ -z "$SOURCE" ] && [ "$DRY_RUN" = 0 ]; } ||
		{ echo "release-local: use release-local --advance-only --version X.Y.Z without --next, --source or --dry-run" >&2; exit 2; }
	[ -z "$HOTFIX_DECISION" ] || { echo "release-local: --hotfix-decision applies to publishing, not --advance-only" >&2; exit 2; }
	[ "$EMERGENCY" = 0 ] || { echo "release-local: --emergency-cut applies to publishing, not --advance-only" >&2; exit 2; }
fi
if [ "$PREPARE_ONLY" = 1 ]; then
	{ [ "$ADVANCE_ONLY" = 0 ] && [ "$RESUME_FROM_DRAFT" = 0 ] && [ "$CALLER_COMMIT_NEXT_VERSION" = 0 ] && [ "$DRY_RUN" = 0 ] && [ -n "$HANDOFF_DIR" ]; } ||
		{ echo "release-local: --prepare-only needs --handoff DIR and cannot combine with --advance-only, --resume-from-draft, --caller-commit-next-version or --dry-run" >&2; exit 2; }
	# Preparing an unsigned handoff must not reconcile an unrelated installed release.
	INSTALL=0
elif [ -n "$HANDOFF_DIR" ] && [ "$ADVANCE_ONLY" = 1 ]; then
	echo "release-local: --handoff applies to a publishing or --prepare-only run, not --advance-only" >&2; exit 2
fi
[ "$EMERGENCY" = 0 ] || { [ -n "$VERSION" ] && [ "$NEXT" = 0 ] && [ "$DRY_RUN" = 0 ]; } ||
	{ echo "release-local: --emergency-cut needs the exact --version its permit names, never --next or --dry-run" >&2; exit 2; }
if [ "$FRESH_MAIN" = 1 ] && { [ "$ADVANCE_ONLY" != 1 ] || [ "$CALLER_COMMIT_NEXT_VERSION" = 1 ]; }; then
	echo "release-local: --fresh-main is only for automatic --advance-only" >&2; exit 2
fi
if [ "$RESUME_FROM_DRAFT" = 1 ]; then
	{ [ -n "$VERSION" ] && [ "$NEXT" = 0 ] && [ "$DRY_RUN" = 0 ] && [ "$ADVANCE_ONLY" = 0 ]; } ||
		{ echo "release-local: use release-local --resume-from-draft --version X.Y.Z [--source SHA] without --advance-only, --next or --dry-run" >&2; exit 2; }
	# A missing draft has no signed bytes to adopt. An explicit expected source
	# selects the complete prepare/build/sign path, never a re-tag or a gate skip.
	if [ -n "$SOURCE" ]; then RESUME_FROM_TAG=1; RESUME_FROM_DRAFT=0; fi
fi
if [ -z "${TMPDIR:-}" ] || [ ! -d "$TMPDIR" ]; then die "export TMPDIR to an owned scratch directory first"; fi # tempsafe: requires the caller's owned scratch, creates nothing
# ONECUTTER1 (ompkit-fl3o9): the one machine-wide cutter lease lives in kitlib-tmp.sh (sourced below,
# before acquisition) so the copied release runner stays self-contained.
# Cancel safety: every external step runs bounded, with stdin from /dev/null, as a waited background child that
# the exit work kills; the keychain re-locks and the build tree is removed on every exit path. kitlib owns the
# EXIT/HUP/INT/TERM traps: the build tree is its owned dir and cleanup runs first, as kitlib atexit work.
# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
# shellcheck source=scripts/kitlib-proc.sh
. "$ROOT/scripts/kitlib-proc.sh"
# shellcheck source=scripts/release-local-process.sh
. "$ROOT/scripts/release-local-process.sh"
kitlib_tmp WORK release-local
CHILD=''
PACKAGE_PENDING=0
UNLOCKED=0
STARTED=$(date +%s)
CUT_STARTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
STAGE_LOG="$WORK/stages"
: >"$STAGE_LOG"
if [ -n "${OMP_KIT_RELEASE_LOCAL_COPIED:-}" ]; then
	LIMIT_PROCESS_TREE="${BASH_SOURCE[0]%/*}/limit-process-tree.sh"
else
	LIMIT_PROCESS_TREE="$ROOT/scripts/limit-process-tree.sh"
fi
kitlib_tmp_atexit cleanup
# ONECUTTER1 (ompkit-fl3o9): one machine-wide cutter lease; a second cutter refuses naming the holder.
CUTTER_LOCK="${OMP_KIT_RELEASE_CUTTER_LOCK:-$HOME/.local/state/omp-kit/release-cutter.lock}"
release_cutter_lock_acquire "$CUTTER_LOCK" "$$" "${AGENT_NAME:-unknown}" "${VERSION:-next}" "${SOURCE:-origin/main}" || exit 4
# bounded SECONDS CMD...: run CMD with a deadline and no terminal stdin, interruptible by the trap.
bounded() {
	local seconds=$1; shift
	"$LIMIT_PROCESS_TREE" --release "$seconds" "$@" </dev/null &
	CHILD=$!
	local rc=0
	wait "$CHILD" || rc=$?
	CHILD=''
	return "$rc"
}
# The previous installed release supplies the oracle, not the candidate.
# Read only config files from archives already verified against their index.
check_packaged_config() {
	local archive=$1
	bounded 120 python3 -I -B -c '
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
prefix, work, archive = map(Path, sys.argv[1:])
kit = (prefix / "bin" / "omp-kit").resolve(strict=True)
release = kit.parents[1]
if kit.parent.name != "bin" or release.parent != (prefix / "releases").resolve():
    sys.exit("installed omp-kit does not resolve to a release directory")
checker = release / "checkers" / "check-shipped-config.sh"
with tempfile.TemporaryDirectory(prefix="packaged-config-", dir=work) as directory:
    root = Path(directory)
    seen = set()
    with tarfile.open(archive, "r|gz") as members:
        for member in members:
            parts = member.name.split("/")
            if parts[0] != "config" or member.isdir():
                continue
            if not member.isreg() or len(parts) < 2 or any(
                not p or p in (".", "..") or any(c.isspace() for c in p) for p in parts
            ) or member.name in seen:
                sys.exit(f"unsafe packaged configuration member: {member.name!r}")
            seen.add(member.name)
            target = root.joinpath(*parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with members.extractfile(member) as src, target.open("xb") as dest:
                shutil.copyfileobj(src, dest)
    sys.exit(subprocess.run(["/bin/sh", checker], cwd=root).returncode)
' "$INSTALL_PREFIX" "$WORK" "$archive" ||
		die "packaged configuration refused for ${archive##*/}"
}
verify_draft_assets() {
	local dir=$1 platform
	(cd "$dir" && shasum -a 256 -c SHA256SUMS >/dev/null) || die "draft SHA256SUMS check failed: the draft is not the signed bytes; retry: $resume"
	[ "$(jq -er --arg v "$VERSION" 'select(.schema_version == 1 and .version == $v and .source_tag == ("v" + $v)) | .version' "$dir/release-index.json")" = "$VERSION" ] ||
		die "draft release-index.json does not state $VERSION; retry: $resume"
	for platform in "${SHIP[@]}"; do
		bounded 120 python3 "$SRC/installer/install.py" inspect "$dir/release-index.json" "$VERSION" "$platform" >/dev/null ||
			die "draft index refuses $platform; retry: $resume"
		bounded 120 python3 "$SRC/scripts/release_reuse.py" verify-archive --index "$dir/release-index.json" \
			--platform "$platform" --archive-dir "$dir" >/dev/null ||
			die "draft $platform archive differs from the draft index; retry: $resume"
		check_packaged_config "$dir/omp-kit-v$VERSION-$platform.tar.gz"
	done
}
# EMERGENCYCUT1: the shared current-floor gate. Prints the floor JSON, keeps it in FLOOR_OUT and the draft-body line
# that binds an emergency permit's digest in EMERGENCY_MARKER. A permit admits only a run started with --emergency-cut.
FLOOR_OUT=''; EMERGENCY_MARKER=''
floor_gate() {
	local rc=0 scripts="${OMP_KIT_RELEASE_CONTROL_SCRIPTS:-$ROOT/scripts}"
	FLOOR_OUT="$(bounded 120 sh "$scripts/release-preflight.sh" current_product_beads "$REPO" "$ROOT" "$SOURCE" "$BASE_TAG" "${HOTFIX_DECISION:-}")" || rc=$?
	[ -z "$FLOOR_OUT" ] || printf '%s\n' "$FLOOR_OUT"
	[ "$rc" = 0 ] || return "$rc"
	EMERGENCY_MARKER="$(sh "$scripts/release-preflight.sh" emergency_marker "$FLOOR_OUT")" || return 1
	[ -z "$EMERGENCY_MARKER" ] || [ "${EMERGENCY:-0}" = 1 ] ||
		{ echo "release-local: an emergency permit admitted this cut but --emergency-cut was not passed" >&2; return 1; }
}
STAGE=''; STAGE_T0=0
stage() {
	local now; now=$(date +%s)
	if [ -n "$STAGE" ]; then printf '%s %s\n' "$STAGE" "$((now - STAGE_T0))" >>"$STAGE_LOG"; say "stage $STAGE took $((now - STAGE_T0))s"; fi
	STAGE=$1; STAGE_T0=$now
	[ -z "$STAGE" ] || say "stage $STAGE"
}
sha_of() { shasum -a 256 "$1" | cut -d' ' -f1; }
# Keep local network/verification work separable from GitHub's runner timings.
SUBSTEP=''; SUBSTEP_T0=0; SUBSTEP_ELAPSED=0
substep() {
	local now; now=$(date +%s)
	if [ -n "$SUBSTEP" ]; then
		SUBSTEP_ELAPSED=$((now - SUBSTEP_T0))
		say "substep $SUBSTEP took ${SUBSTEP_ELAPSED}s start=$SUBSTEP_T0 end=$now"
	fi
	SUBSTEP=$1; SUBSTEP_T0=$now
	[ -z "$SUBSTEP" ] || say "substep $SUBSTEP start=$now"
}
# Attribute only version lines this release actually rewrote, not each file's
# latest commit (which may own unrelated work). The stale-worktree member
# consumes these SHAs; its normal checks still judge all other attribution.
release_version_supersedes() {
	bounded 60 python3 -c '
import re, subprocess, sys
from pathlib import Path
root, bead, *fragments = sys.argv[1:]
def git(*args):
    return subprocess.check_output(["git", "-C", root, *args], text=True)
head = git("rev-parse", "HEAD").strip()
rewrites = {}
for path, pattern in (
    ("package.json", r"\"version\"[ \t]*:[ \t]*\"[^\"\n]*\""),
    ("README.md", r"^Current release: v[0-9]+\.[0-9]+\.[0-9]+$"),
):
    before = git("show", f"{head}:{path}").splitlines()
    after = set((Path(root) / path).read_text().splitlines())
    lines = [n for n, old in enumerate(before, 1)
             if old not in after and re.search(pattern, old)]
    if not lines:
        continue
    ranges = [arg for n in lines for arg in ("-L", f"{n},{n}")]
    blame = git("blame", "--line-porcelain", *ranges, head, "--", path)
    for record in blame.splitlines():
        fields = record.split()
        if len(fields) >= 3 and re.fullmatch(r"[0-9a-f]{40}", fields[0]):
            paths = rewrites.setdefault(fields[0], [])
            if path not in paths:
                paths.append(path)
# Only fully deleted shipped fragments need whole-file supersession. Version
# attribution above remains restricted to the rewritten version lines.
for path in fragments:
    if (Path(root) / path).exists():
        continue
    for record in git("blame", "--line-porcelain", head, "--", path).splitlines():
        fields = record.split()
        if len(fields) >= 3 and re.fullmatch(r"[0-9a-f]{40}", fields[0]):
            paths = rewrites.setdefault(fields[0], [])
            if path not in paths:
                paths.append(path)
for sha, paths in rewrites.items():
    scope = ", ".join(paths)
    print(f"Supersedes: {sha} by {bead}: release metadata ({scope})")
' "$ROOT" "$@"
}
# Only the installed admission member needs an out-of-lock prepared record.
# Other commit members continue to judge inline in repositories without it.
release_commit_preflight() {
	local message=$1 hooks
	shift
	hooks="$(git -C "$ROOT" rev-parse --path-format=absolute --git-path hooks)" || return
	[ -x "$hooks/hooks.d/commit-msg/55-omp-kit-commit-gate" ] || return 0
	(cd "$ROOT" && bounded 900 sh scripts/commit-preflight.sh --message "$message" --files "$@")
}
# Reconcile only the updater's narrowly classified false PARTIALs: live-browser state, or the kit's own live writers.
# Genuine failed tests or foreign operator writes remain blocking failures.
#
# RELREMEDY1 (ompkit-fp72.120.16.246): 0.2.90, 0.2.91 and 0.2.92 ended PARTIAL only because the postcheck watches the
# kit state root while the kit's own services write it: extensions/gate-events.ts appends gate-events.jsonl (rotating
# to .1) and extensions/kit-inbox-wake.ts writes inbox-wake/<agent>.<id>.json. The root itself reads incomplete when
# it exceeds the snapshot budget (operator-snapshot.ts MAX_ENTRIES_PER_ROOT 20000 / MAX_BYTES_PER_ROOT 512 MiB; the
# 2026-11-05 root held 323k files, 28 GB). Only those writer paths and that root-budget overflow form the class; any
# other changed or unreadable operator file still refuses. Every refusal names the receipt id and runnable commands.
# RELDIAG1 (ompkit-1ra0d.210): 0.2.125 ended PARTIAL the same way, but through the kit's own diagnostics handler:
# cli.ts persistHandlerDiagnostic writes diagnostics/handler-<hex16>.json (randomBytes(16).toString("hex")) when a
# handler fails during the isolated test, so those paths join the class. Anything else still refuses.
# UPDPOST1 (ompkit-3isy): 0.2.138 and 0.2.139 ended PARTIAL on running seats' and chief ticks' own state under the kit state
# root: chief/** (tick, fleet-guard, watchdog), model-evidence/<name>.jsonl and native-tool-attempts.json. The installed
# updater's postcheck is the PREVIOUS version's, so the in-product exemption (operator-snapshot.ts) only helps the install
# after next; this class carries the cut until then. Chief path segments never start with a dot, so no `..` can match.
RELREMEDY_LIVE_WRITER='^(gate-events\.jsonl(\.1)?|inbox-wake/[A-Za-z0-9._-]+\.json|diagnostics/handler-[0-9a-f]{32}\.json|native-tool-attempts\.json|model-evidence/[A-Za-z0-9][A-Za-z0-9._-]*\.jsonl|chief/([A-Za-z0-9_-][A-Za-z0-9._-]*/)*[A-Za-z0-9_-][A-Za-z0-9._-]*|scratch-roots/[0-9a-f]{64})$'
# jq prelude: $root is the absolute kit state root, $home expands the updater's ~/ display form.
# shellcheck disable=SC2016 # jq variables, not shell expansions
RELREMEDY_JQ='
	def abs: if startswith("~/") then $home + .[1:] else . end;
	def writer: abs | startswith($root + "/") and (.[($root | length) + 1:] | test($rx));
	def failure_ok($changed):
		(capture("^Operator file changed during isolated test: (?<p>.+)$").p as $p | ($changed | index($p)) != null and ($p | writer))
		// (capture("^Operator file could not be read completely: (?<p>.+)$").p | abs == $root)
		// false;'
install_class_jq() {
	jq "$@" --arg v "$VERSION" --arg home "$HOME" --arg root "$kit_state_root" --arg rx "$RELREMEDY_LIVE_WRITER" \
		"$RELREMEDY_JQ $class_filter" "$WORK/install-update.json"
}
# Why the postcheck could not read the state root completely, or which kit writer raced it.
install_postcheck_cause() {
	# shellcheck disable=SC2016 # jq program
	class_filter='.data.postcheck_detail as $p |
		(($p.failures // [])[] | select(startswith("Operator file could not be read completely: ")) | .[44:] as $q |
			if ($q | abs) == $root then "\($q): exceeds the postcheck snapshot budget (20000 entries or 512 MiB per root): size, not a race"
			else "\($q): unreadable mid-read, a live-writer race" end),
		(($p.changed_operator_paths // [])[] | if writer then "\(.): written by a kit service during the isolated test (live-writer race)"
			else "\(.): changed outside the kit live-writer class (gate-events.jsonl, inbox-wake/*.json, diagnostics/handler-*.json, chief/**, model-evidence/*.jsonl, native-tool-attempts.json)" end)'
	install_class_jq -r 2>/dev/null | sed 's/^/release-local: postcheck: /' >&2 || true
}
# Keep the verified sources past $WORK cleanup, so the printed apply command stays runnable after exit.
install_remedy() {
	local keep id
	id="$(jq -r '.data.receipt_id // empty | select(type == "string" and test("^[a-f0-9-]{1,128}$"))' "$WORK/install-update.json" 2>/dev/null)" || id=''
	KITLIB_TMP_AUTO_CLEANUP=0 kitlib_tmp keep release-install-source
	keep="$(cd "$keep" && pwd -P)" && cp "$PUB/release-index.json" "$PUB/$DARWIN" "$keep/" || keep="$PUB"
	INSTALL_REMEDY="$kit update --apply --yes --version $VERSION --index $keep/release-index.json --archive $keep/$DARWIN"
	install_postcheck_cause
	[ -z "$id" ] || echo "release-local: receipt $id; when its postimages verify, reconcile it with: $kit update --reconcile $id --yes" >&2
	echo "release-local: otherwise re-apply with: $INSTALL_REMEDY" >&2
}
# The updater already validated the relink. Reuse it only while the durable
# receipt covers every current profile and each live link still targets the
# verified release. A proof miss takes the usual full apply.
install_plugins_current() {
	bounded 30 python3 -c '
import json, sys
from pathlib import Path
def require(condition):
    if not condition:
        raise ValueError("plugin proof is incomplete")
try:
    result, action, state, store, home, version = sys.argv[1:]
    envelope = json.loads(Path(result).read_text())
    data = envelope["data"]
    require(envelope["ok"] is True and data["action"] == action)
    require(data["active_version"] == version and data["plugin_relink"] == "APPLIED")
    if action == "RECONCILED":
        verified = data["verified"]
        require(verified["version"] == version and verified["binary"] == str(Path(store) / "bin/omp-kit"))
    else:
        require(action == "UPDATED" and data["matcher"] == data["live"] == data["postcheck"] == "PASS")
    receipt_id = data["plugin_receipt_id"]
    require(isinstance(receipt_id, str) and 0 < len(receipt_id) <= 128)
    require(all(c in "abcdef0123456789-" for c in receipt_id))
    receipt = json.loads((Path(state) / ("plugin-" + receipt_id + ".json")).read_text())
    require(receipt["schema_version"] == 1 and receipt["id"] == receipt_id and receipt["store"] == store)
    roots = {"default": Path(home) / ".omp"}
    profiles = Path(home) / ".omp/profiles"
    if profiles.exists():
        for profile in profiles.iterdir():
            require(profile.is_dir() and not profile.is_symlink() and profile.name != "default")
            roots[profile.name] = profile
    rows = receipt["rows"]
    require(len(rows) == len(roots) and {row["profile"] for row in rows} == set(roots))
    for row in rows:
        require(row["status"] in ("APPLIED", "UNCHANGED") and isinstance(row["before"], dict))
        after = row["after"]
        link = roots[row["profile"]] / "plugins/node_modules/omp-kit-companion"
        require(after["link_kind"] == "SYMLINK" and after["target"] == store and after["link_path"] == str(link))
        require(link.is_symlink() and str(link.resolve(strict=True)) == store)
except (OSError, ValueError, KeyError, TypeError, RuntimeError):
    sys.exit(1)
' "$1" "$2" "$kit_state_root" "$store" "$HOME" "$VERSION"
}
install_plugin_relink() {
	substep install.plugin-relink
	bounded 300 "$kit" apply plugin --apply --yes --store "$store" --profiles all --include-default --json \
		>"$WORK/install-plugin.json" || die "profile plugin relink failed"
	cat "$WORK/install-plugin.json"
	jq -e '.ok == true' "$WORK/install-plugin.json" >/dev/null || die "profile plugin relink was not successful"
}
install_align_readback() {
	substep install.align-readback
	bounded 60 python3 "$store/skills/fleet-restart/scripts/fleet_restart.py" align \
		--home "$HOME" --releases "$INSTALL_PREFIX/releases" --version "$VERSION" >"$WORK/install-align.json" ||
		die "installed profile alignment is stale"
	cat "$WORK/install-align.json"
	jq -e --arg v "$VERSION" '.ok == true and .version == $v and .stale == [] and
		(.links | length > 0) and all(.links[]; .ok == true)' "$WORK/install-align.json" >/dev/null ||
		die "align readback did not prove every profile link"
}
install_release() {
	stage install
	local kit="$INSTALL_PREFIX/bin/omp-kit" store="$INSTALL_PREFIX/releases/$VERSION"
	local update_rc=0 reconcile_id kit_state_root class_filter reconcile_class=live-browser reused_relink=0
	local pending_id='' manifest_findings='' relink_result='' relink_action=''
	kit_state_root="${XDG_STATE_HOME-$HOME/.local/state}/omp-kit"
	# RELINSTALLPATH1 (ompkit-fp72.120.16.155): `omp-kit update --apply` refuses a source that is not its own realpath
	# (UNSAFE_KIT_SOURCE, kit-update.ts assertRegular), and $WORK under macOS TMPDIR sits below the /var -> /private/var
	# symlink, so 0.2.75 published and then never installed. Hand the updater the physical path (same directory).
	PUB="$(cd "$PUB" && pwd -P)" || die "cannot resolve the public download directory $PUB"
	substep install.update
	bounded 3600 "$kit" update --apply --yes --version "$VERSION" \
		--index "$PUB/release-index.json" --archive "$PUB/$DARWIN" --json >"$WORK/install-update.json" || update_rc=$?
	cat "$WORK/install-update.json"
	# A completed update can return 1 for manifest findings alone. Do not
	# reconcile or reinstall it; still require the normal installed readbacks.
	if [ "$update_rc" -eq 1 ] && [ ! -e "$kit_state_root/kit-update.pending.json" ] &&
		manifest_findings="$(jq -er --arg v "$VERSION" '
			.data as $d |
			select(.ok == false and $d.action == "UPDATED" and $d.active_version == $v and
				$d.overall == "FINDINGS" and $d.manifest.status == "FINDINGS" and
				$d.matcher == "PASS" and $d.live == "PASS" and $d.postcheck == "PASS" and
				(.errors | type == "array" and length > 0 and all(.[]; .code == "MANIFEST_APPLY_FAILED"))) |
			[.errors[:6][].message | .[0:180] | gsub("[[:cntrl:]]"; " ")] | join("; ")
		' "$WORK/install-update.json")"; then
		say "update reported manifest findings; verifying installed links and version"
	elif [ "$update_rc" -ne 0 ]; then
		# RELPENDING1 (ompkit-1ra0d.210): a deferred-live PARTIAL keeps the new version active with its
		# live check pending (KITLIVEDEFER1): the updater returns before its own relink, and reconcile
		# alone never blesses the deferred path, so the install finishes the relink and readbacks now
		# and names the receipt for the later `update --reconcile`. Only an UNDONE (or a missing
		# version) stays a refusal: the filter requires the new version active and a matcher PASS.
		if jq -er --arg v "$VERSION" '
			.data as $d | $d.receipt_id as $id |
			select($d.action == "PARTIAL" and $d.active_version == $v and
				$d.matcher == "PASS" and
				($d.postcheck == "DEFERRED" or $d.reason == "KIT_POSTCHECK_DEFERRED") and
				($id | type == "string" and test("^[a-f0-9-]+$")) and
				(($d.postcheck_detail.failed_stages // []) == [])) | $id
		' "$WORK/install-update.json" >"$WORK/install-reconcile-id"; then
			IFS= read -r pending_id <"$WORK/install-reconcile-id"
			reconcile_class='deferred-live'
			say "installed $VERSION; live check pending (receipt $pending_id; the kit-update job finishes it with: $kit update --reconcile $pending_id --yes)"
		else
			if ! jq -er --arg v "$VERSION" '
				.data as $d | $d.receipt_id as $id |
				select($d.action == "PARTIAL" and $d.active_version == $v and
					$d.matcher == "PASS" and $d.live == "PASS" and $d.postcheck == "FAIL" and
					($id | type == "string" and test("^[a-f0-9-]+$")) and
					$d.postcheck_detail.changed_operator_paths == [] and
					$d.postcheck_detail.failures == [] and $d.postcheck_detail.cause == null and
					($d.postcheck_detail.live_state_paths | length > 0) and
					(.commands | index("omp-kit update --reconcile " + $id + " --yes") != null)) | $id
			' "$WORK/install-update.json" >"$WORK/install-reconcile-id"; then
				# RELREMEDY2 (ompkit-fp72.120.16.274): the receipt comes from .data.receipt_id; the real updater lists only
				# `omp-kit undo <id> --yes` in .commands, so a reconcile-command condition never matched production output.
				# shellcheck disable=SC2016 # jq program
				class_filter='.data as $d | $d.receipt_id as $id | ($d.postcheck_detail // {}) as $p |
					select($d.action == "PARTIAL" and $d.active_version == $v and
						$d.matcher == "PASS" and $d.live == "PASS" and $d.postcheck == "FAIL" and
						($id | type == "string" and test("^[a-f0-9-]+$")) and
						(($p.failed_stages // []) == []) and
						($p.cause == null or $p.cause.cause_message == "KIT_POSTCHECK_FAILED") and
						(($p.changed_operator_paths // []) | all(writer)) and
						(($p.failures // []) | length > 0 and all(failure_ok($p.changed_operator_paths // [])))) | $id'
				install_class_jq -er >"$WORK/install-reconcile-id" || {
					install_remedy
					die "install update failed (rc $update_rc); not the known live-browser, kit live-writer or deferred-live PARTIAL, refusing reconciliation"
				}
				install_postcheck_cause
				reconcile_class='kit-live-writer'
			fi
			IFS= read -r reconcile_id <"$WORK/install-reconcile-id"
			substep "install.reconcile-$reconcile_class-state"
			bounded 300 "$kit" update --reconcile "$reconcile_id" --yes --json >"$WORK/install-reconcile.json" ||
				{ install_remedy; die "$reconcile_class-state reconcile refused; installation remains unverified"; }
			cat "$WORK/install-reconcile.json"
			jq -e --arg v "$VERSION" '.ok == true and .data.action == "RECONCILED" and .data.active_version == $v' \
				"$WORK/install-reconcile.json" >/dev/null || die "reconcile did not confirm the installed version"
			relink_result="$WORK/install-reconcile.json"
			relink_action=RECONCILED
		fi
	else
		jq -e --arg v "$VERSION" '.ok == true and .data.active_version == $v and
			(.data.action == "UPDATED" or .data.action == "CURRENT")' "$WORK/install-update.json" >/dev/null ||
			die "updater did not confirm the target version"
		relink_result="$WORK/install-update.json"
		relink_action=UPDATED
	fi
	substep install.plugin-relink
	if [ -n "$relink_result" ] && install_plugins_current "$relink_result" "$relink_action"; then
		reused_relink=1
		say "reusing $relink_action plugin receipt; every current profile already targets $store"
	else
		install_plugin_relink
	fi
	stage readback
	install_align_readback
	if [ "$reused_relink" = 1 ] && ! install_plugins_current "$relink_result" "$relink_action"; then
		# A newly discovered profile can be absent from a link-only align report.
		# Repair once with the normal full-scope apply, then repeat real alignment.
		say "profile coverage changed during readback; applying the full profile relink"
		install_plugin_relink
		install_align_readback
	fi
	substep install.version-readback
	[ "$(bounded 30 "$kit" --version)" = "omp-kit $VERSION" ] || die "installed CLI version readback differs from $VERSION"
	substep ''
	INSTALLED=1
	say "installed $VERSION; every profile link aligned"
	if [ -n "$manifest_findings" ]; then say "INSTALLED_WITH_FINDINGS: $manifest_findings"; fi
}
# RELEASEPREP1: one owned private exact-stage handoff. Prepare writes unsigned packages, release notes and both rule
# proofs beside their identity digests. The cutter consumes those bytes only after hosted qualification is green
# and every identity and digest still matches.
HANDOFF_REFUSAL=''
handoff_sha() { shasum -a 256 "$1" | awk '{print $1}'; }
handoff_check() {
	local dir=$1 ident="$1/identity.json" name want got filename
	for name in release-notes.md rule-gate.json rule-selftest.stdout release-index.json; do
		want="$(jq -er --arg n "$name" '.files[$n]' "$ident" 2>/dev/null)" || { HANDOFF_REFUSAL="identity lacks a digest for $name"; return 1; }
		[ -f "$dir/$name" ] || { HANDOFF_REFUSAL="$name is absent"; return 1; }
		got="$(handoff_sha "$dir/$name")"
		[ "$got" = "$want" ] || { HANDOFF_REFUSAL="$name digest differs"; return 1; }
	done
	[ "$(jq -er '.schema_version' "$ident" 2>/dev/null)" = 1 ] || { HANDOFF_REFUSAL="unknown identity schema"; return 1; }
	[ "$(jq -er '.source_sha' "$ident")" = "$SOURCE" ] || { HANDOFF_REFUSAL="source sha changed"; return 1; }
	[ "$(jq -er '.source_tree' "$ident")" = "$source_tree" ] || { HANDOFF_REFUSAL="source tree changed"; return 1; }
	[ "$(jq -er '.version' "$ident")" = "$VERSION" ] || { HANDOFF_REFUSAL="version changed"; return 1; }
	[ "$(jq -er '.base_tag' "$ident")" = "$BASE_TAG" ] || { HANDOFF_REFUSAL="base tag changed"; return 1; }
	[ "$(jq -er '.rule_gate_status' "$ident")" = PASS ] || { HANDOFF_REFUSAL="rule gate is not PASS"; return 1; }
	[ "$(jq -er '.status' "$dir/rule-gate.json" 2>/dev/null)" = PASS ] || { HANDOFF_REFUSAL="staged rule gate is not PASS"; return 1; }
	for platform in "${SHIP[@]}"; do
		filename="$(jq -er --arg p "$platform" '.packages[$p].filename' "$ident" 2>/dev/null)" || { HANDOFF_REFUSAL="$platform package is not named"; return 1; }
		[ "$filename" = "omp-kit-v$VERSION-$platform.tar.gz" ] || { HANDOFF_REFUSAL="$platform package name differs"; return 1; }
		[ -f "$dir/$filename" ] || { HANDOFF_REFUSAL="$platform package is absent"; return 1; }
		want="$(jq -er --arg p "$platform" '.packages[$p].sha256' "$ident")"
		got="$(handoff_sha "$dir/$filename")"
		[ "$got" = "$want" ] || { HANDOFF_REFUSAL="$platform package digest differs"; return 1; }
	done
	return 0
}
handoff_materialize() {
	mkdir -p "$WORK/unsigned"
	cp "$HANDOFF_DIR/release-index.json" "$WORK/unsigned/release-index.json"
	cp "$HANDOFF_DIR/release-notes.md" "$WORK/release-notes.md"
	cp "$HANDOFF_DIR/rule-gate.json" "$WORK/rule-gate.json"
	cp "$HANDOFF_DIR/rule-selftest.stdout" "$WORK/rule-selftest.stdout"
	for platform in "${SHIP[@]}"; do
		mkdir -p "$WORK/build/$platform"
		filename="omp-kit-v$VERSION-$platform.tar.gz"
		cp "$HANDOFF_DIR/$filename" "$WORK/build/$platform/$filename"
	done
}
handoff_write() {
	mkdir -p "$HANDOFF_DIR" || die "cannot create the handoff directory $HANDOFF_DIR"
	cp "$WORK/release-notes.md" "$HANDOFF_DIR/release-notes.md" || die "cannot copy release-notes.md into the handoff"
	cp "$WORK/rule-gate.json" "$HANDOFF_DIR/rule-gate.json" || die "cannot copy rule-gate.json into the handoff"
	cp "$WORK/rule-selftest.stdout" "$HANDOFF_DIR/rule-selftest.stdout" || die "cannot copy rule-selftest.stdout into the handoff"
	cp "$WORK/unsigned/release-index.json" "$HANDOFF_DIR/release-index.json" || die "cannot copy release-index.json into the handoff"
	for platform in "${SHIP[@]}"; do
		cp "$WORK/build/$platform/omp-kit-v$VERSION-$platform.tar.gz" "$HANDOFF_DIR/" || die "cannot stage the $platform package"
	done
	python3 - "$HANDOFF_DIR" "$SOURCE" "$source_tree" "$VERSION" "$BASE_TAG" "$CI_STATE" "${SHIP[@]}" <<'PY'
import hashlib, json, os, sys
from pathlib import Path
handoff = Path(sys.argv[1])
source, tree, version, base, ci_state = sys.argv[2:7]
platforms = sys.argv[7:]
def digest(name):
    return hashlib.sha256((handoff / name).read_bytes()).hexdigest()
doc = {"schema_version": 1, "source_sha": source, "source_tree": tree, "version": version,
       "base_tag": base, "ci_state": ci_state,
       "rule_gate_status": json.loads((handoff / "rule-gate.json").read_text())["status"],
       "files": {n: digest(n) for n in ("release-notes.md", "rule-gate.json", "rule-selftest.stdout", "release-index.json")},
       "packages": {p: {"filename": "omp-kit-v%s-%s.tar.gz" % (version, p),
                        "sha256": digest("omp-kit-v%s-%s.tar.gz" % (version, p))} for p in platforms}}
(handoff / "identity.json").write_text(json.dumps(doc, sort_keys=True, indent=2) + "\n")
PY
}
# Shared with the normal post-push readback. Recovery checks before rebuilding
# and again immediately before creating a draft, so a moved tag never gets assets.
verify_release_tag() {
	bounded 60 gh api "repos/$REPO/git/ref/tags/v$VERSION" >"$WORK/tag.json" || die "tag readback failed"
	{ [ "$(jq -r .object.type "$WORK/tag.json")" = commit ] && [ "$(jq -r .object.sha "$WORK/tag.json")" = "$SOURCE" ]; } ||
		die "remote v$VERSION does not name $SOURCE"
}
# ------------------------------------------------------------------------------------ DRAFTRESUME1 (ompkit-00wac) helpers
# DRAFTRESUME1: the signed bytes a draft is built from must outlive the run that made them, so an interrupted
# upload is completed by uploading only the missing assets instead of rebuilding. v0.2.200 stranded as a
# two-asset draft (release-index.json + SHA256SUMS only) with no local bytes anywhere, precisely because the
# single create call carrying every asset either fully succeeded or left a partial draft nobody could finish.
# The checkpoint below is written BEFORE the draft exists, and the resume plan uploads per asset.
release_checkpoint_dir() {
	printf '%s/omp-kit-release-checkpoint/v%s-%s\n' "${XDG_STATE_HOME:-${HOME:-}/.local/state}/omp-kit" "$VERSION" "$SOURCE"
}
release_checkpoint_write() {
	local dir; dir="$(release_checkpoint_dir)" || return 1
	mkdir -p "$dir" || return 1
	cp "$DIST"/* "$dir/" || return 1
	printf '%s\n' "$SOURCE" >"$dir/.source" || return 1
	printf '%s\n' "$dir"
}
# DRAFTRESUME1 stale-source refusal: printed and refused when a resumed draft's source is no longer the tip of
# origin/main. The resume path runs before the candidate scan and skips the verdict, hosted-CI and
# product-bead-floor checks, so a draft whose source has moved would publish bytes that predate every commit
# landed since, with no re-qualification at all. Measured 2026-12-14 on v0.2.200: its tag named 4abfae9159
# while origin/main was ff5cfe2e, and `autocut.sh plan` returned "planned: resume draft v0.2.200, kept by an
# earlier run with its tag on origin/main". Only that draft being incomplete stopped the publish. Returns 0 when
# the source is still the tip; otherwise prints the refusal and returns 1.
draft_source_check() {
	[ "$1" = "$2" ] && return 0
	printf 'STALE_DRAFT_SOURCE: draft v%s was cut from %s, but origin/main is now %s; resuming it would publish bytes that predate every commit landed since, and the resume path skips the verdict, hosted-CI and product-bead-floor checks. Cut a new version instead of resuming this draft.\n' \
		"$VERSION" "$1" "$2"
	return 1
}
# PLAN <draft.json> <checkpoint-dir>: one line per expected asset naming the action, or a named refusal.
#   skip <name>    the draft already holds these exact bytes (digest matches the checkpoint)
#   upload <name>  the draft does not hold it and the checkpoint does
# Refuses when a draft asset disagrees with the checkpoint (stale bytes must never be completed over), when a
# name is ambiguous, and when an asset is in neither - that last one is the v0.2.200 shape: nothing to upload
# from, which is a rebuild and never a resume.
draft_resume_plan() {
	python3 - "$1" "$2" "$VERSION" <<'PY'
import hashlib, json, os, sys
doc = json.load(open(sys.argv[1], encoding="utf-8"))
checkpoint, version = sys.argv[2], sys.argv[3]
if doc.get("tagName") != "v" + version or doc.get("isDraft") is not True:
    raise SystemExit("draft tag or state differs")
names = ["SHA256SUMS", "release-index.json"] + [
    f"omp-kit-v{version}-{p}.tar.gz" for p in ("darwin-arm64-none", "linux-arm64-gnu", "linux-x64-gnu")]
by_name = {}
for asset in doc.get("assets", []):
    by_name.setdefault(asset.get("name"), []).append(asset.get("digest", ""))
for name in names:
    present = by_name.get(name, [])
    if len(present) > 1:
        raise SystemExit(f"AMBIGUOUS {name}: {len(present)} draft assets share this name")
    local = os.path.join(checkpoint, name)
    have_local = os.path.isfile(local)
    if not present:
        # Nothing in the draft and nothing to upload from: this is the v0.2.200 shape, and a rebuild is the only
        # honest answer. Never silently reported as a skip.
        if not have_local:
            raise SystemExit(f"CHECKPOINT_MISSING {name}: no local bytes to upload; this draft needs a rebuild, not a resume")
        print(f"upload {name}")
        continue
    # Present in the draft. When the checkpoint holds the bytes we compare, so stale bytes can never be completed
    # over; when it does not, the download-and-verify stage that follows still proves the draft self-consistent,
    # so a complete draft stays resumable without a checkpoint (the pre-DRAFTRESUME1 behaviour).
    if have_local:
        want = "sha256:" + hashlib.sha256(open(local, "rb").read()).hexdigest()
        if present[0] != want:
            raise SystemExit(f"DIGEST_MISMATCH {name}: draft has {present[0] or 'no digest'}, checkpoint has {want}")
    print(f"skip {name}")
PY
}
# ------------------------------------------------------------------------------------ end DRAFTRESUME1 helpers
# ---------------------------------------------------------------------------------------------- 1. preflight
# Advance-only bypasses all prepare/build/sign/publish/verify/install stages.
if [ "$ADVANCE_ONLY" = 0 ]; then
# RELRESUME1 (ompkit-1ra0d.191): a resume adopts the existing tag and draft below and rejoins at attest,
# so it skips this whole prepare-to-rule-gate run. receipt() stays outside the skip so the end-of-release
# receipt works on every path. The :- default keeps extracted stage slices working under their set -u.
if [ "${RESUME_FROM_DRAFT:-0}" = 0 ]; then
stage preflight
[ "$(uname -s)" = Darwin ] || die "the local release runs on macOS (it signs and notarizes the darwin archive)"
for tool in git gh jq python3 bun shasum codesign xcrun security spctl ditto plutil openssl curl tar; do
	command -v "$tool" >/dev/null || die "missing tool: $tool"
done
if [ "$DRY_RUN" = 0 ] && [ "$INSTALL" = 1 ]; then
	[ -x "$INSTALL_PREFIX/bin/omp-kit" ] || die "install requires the existing kit at $INSTALL_PREFIX/bin/omp-kit (or --no-install)"
	[ -f "$ROOT/skills/fleet-restart/scripts/fleet_restart.py" ] || die "fleet align readback helper is missing"
	# RELPENDINGLOOP1 (ompkit-1ra0d.183): every 0.2.11x release left a PENDING kit-update receipt after a
	# successful activation (rel119: post-activation extensions/hooks failure; rel120: refused revalidation
	# while the job installed the version; rel121: false KIT_LIVE_TEST_FAILED postcheck on seat-omp runtime
	# writes outside the two auto-reconciled classes), so the next preflight refused RELPENDING1 until a
	# manual `update --reconcile` re-proved the postimages. The seat cannot be quiesced mid-release and
	# allowlisting all seat state would gut the postcheck, so the preflight reuses the updater's own proof
	# instead: `update --reconcile` re-verifies the recorded postimage (symlink target plus binary bytes)
	# and only then clears the receipt. The release proceeds solely on its RECONCILED verdict; anything
	# else keeps the existing RELPENDING1 refusal, with no new refusal code. The path below mirrors the
	# updater's own: cli.ts receiptStateRoot (XDG_STATE_HOME, or HOME/.local/state when unset, both
	# absolute) + /omp-kit, and mutations.ts updatePendingPath.
	kit_state_home="${XDG_STATE_HOME-${HOME:-}/.local/state}"
	[[ "${HOME:-}" == /* && "$kit_state_home" == /* ]] ||
		die "install requires an absolute HOME and XDG_STATE_HOME (or XDG_STATE_HOME unset), as omp-kit update does"
	kit_pending="$kit_state_home/omp-kit/kit-update.pending.json"
	if [ -e "$kit_pending" ] || [ -L "$kit_pending" ]; then
		pending_id="$(jq -er '.id | select(type == "string" and test("^[a-f0-9-]{1,128}$"))' "$kit_pending" 2>/dev/null)" || pending_id=''
		pending_warning="reconcile only a false PARTIAL whose postimages verify; nothing was built and nothing was changed"
		[ -n "$pending_id" ] || die "RELPENDING1: pending kit update receipt $kit_pending is unreadable (no valid id), so the install stage would refuse PENDING_RECOVERY after publishing; inspect it, then run omp-kit update --reconcile <id> --yes ($pending_warning)"
		if bounded 300 "$INSTALL_PREFIX/bin/omp-kit" update --reconcile "$pending_id" --yes --json >"$WORK/pending-reconcile.json" &&
			jq -e --arg id "$pending_id" '.ok == true and .data.action == "RECONCILED" and .data.receipt_id == $id' "$WORK/pending-reconcile.json" >/dev/null; then
			cat "$WORK/pending-reconcile.json"
			say "reconciled pending kit update receipt $pending_id; its postimages verify"
		else
			die "RELPENDING1: a previous kit update left pending recovery receipt $pending_id ($kit_pending), so the install stage would refuse PENDING_RECOVERY after publishing; first run: omp-kit update --reconcile $pending_id --yes ($pending_warning)"
		fi
	fi
fi
# Probe the newly used curl features locally, before a tag or draft can exist.
curl_capability="$(bounded 10 curl -fsS --parallel -o /dev/null --write-out '%{exitcode}' file:///dev/null)" ||
	die "curl 7.75+ with parallel transfers and write-out exitcode is required"
[ "$curl_capability" = 0 ] || die "curl 7.75+ with write-out exitcode is required"
bounded 60 gh auth status --hostname github.com >/dev/null 2>&1 || die "gh is not authenticated to github.com"
# Preserve signing-host capacity admission without queueing qualification (J-2026-12-19-70: load is diagnostic only).
if command -v omp-kit >/dev/null; then
	. "$ROOT/scripts/release-load-wait.sh"; admit_rc=0; admit_out="$(OMP_KIT_DISK_OBSERVER=statfs bounded 60 omp-kit heavy --lane release --no-wait --label release-preflight -- true 2>&1)" || admit_rc=$?
	if [ "$admit_rc" -eq 75 ]; then
		load_text=$(printf '%s\n' "$admit_out" | awk '$0 == "" { next } $0 !~ /^(RESOURCE_DEFERRED: |deferred: )LOAD1 [0-9]+(\.[0-9]+)? (exceeds [0-9]+(\.[0-9]+)? \([0-9]+ cores (x|×) [0-9]+(\.[0-9]+)?\)|reaches release ceiling [0-9]+(\.[0-9]+)?) \((--no-wait|queue timeout)\)$/ { bad = 1; exit } { r = $0; sub(/^[^:]*: /, "", r); sub(/ \((--no-wait|queue timeout)\)$/, "", r); if (!seen) { print r; seen = 1 } } END { if (bad || !seen) exit 1 }') || die "heavy work cannot be admitted now; fix this first: $(printf '%s' "$admit_out" | tail -n 3)"
		printf 'release-local: load reported, not gated: %s\n' "$load_text" >&2; admit_rc=0
	elif [ "$admit_rc" -ne 0 ]; then die "heavy admission probe failed (rc $admit_rc): $(printf '%s' "$admit_out" | tail -n 3)"; fi
else
	echo "release-local: no omp-kit on PATH; heavy admission probe skipped" >&2
fi
bounded 300 git -C "$ROOT" fetch --quiet origin '+refs/heads/main:refs/remotes/origin/main' || die "git fetch origin main failed"
MAIN="$(git -C "$ROOT" rev-parse refs/remotes/origin/main)"
remote_tags="$(bounded 120 git -C "$ROOT" ls-remote --tags origin)" || die "git ls-remote --tags failed"
if [ -z "$SOURCE" ]; then
	SOURCE="$MAIN"
	main_version="$(git -C "$ROOT" show "$MAIN:package.json" | jq -er .version)" || die "cannot read origin/main package.json version"
	if [ -z "$VERSION" ]; then
		VERSION="$(bounded 30 sh "$ROOT/scripts/release-preflight.sh" next_version "$main_version" "$remote_tags")" ||
			die "cannot derive next patch version"
	fi
	if [ "$VERSION" != "$main_version" ]; then
		die "NOT_QUALIFIED: hosted main $MAIN states v$main_version, not v$VERSION; after verifying v$main_version is public, run: release-local --advance-only --fresh-main --version $main_version"
	fi
else
	git -C "$ROOT" cat-file -e "$SOURCE^{commit}" 2>/dev/null || die "source $SOURCE is not a known commit"
	git -C "$ROOT" merge-base --is-ancestor "$SOURCE" "$MAIN" || die "source $SOURCE is not on origin/main"
	if [ -z "$VERSION" ]; then
		VERSION="$(printf '%s\n' "$remote_tags" | (cd "$ROOT" && sh scripts/release-train.sh next-version --changelog-ref "$SOURCE"))" ||
			die "release-train.sh next-version failed"
	fi
fi
if [ "${RESUME_FROM_TAG:-0}" = 1 ]; then
	verify_release_tag
	# DRAFTRESUME1: adopting an existing tag means publishing that tag's source. If origin/main has moved past
	# it, this flow publishes artifacts that predate every commit landed since, while running the availability,
	# CI and product-bead checks against a tree that is no longer the tip - and it is the flow a
	# `--resume-from-draft --source <sha>` run actually takes (release-local.sh:176-181 converts it to
	# RESUME_FROM_TAG=1), so a check placed only in the resume block never runs here. Measured on v0.2.200: its
	# tag names 4abfae9159 while origin/main was ff5cfe2e. Refuse before any remote write.
	bounded 120 git -C "$ROOT" fetch --quiet origin main ||
		die "cannot fetch origin/main to check the adopted tag's source; retry: release-local --resume-from-tag --version $VERSION --source $SOURCE"
	main_tip="$(bounded 60 git -C "$ROOT" rev-parse origin/main)" ||
		die "cannot resolve origin/main to check the adopted tag's source; retry: release-local --resume-from-tag --version $VERSION --source $SOURCE"
	adopted_refusal="$(draft_source_check "$SOURCE" "$main_tip")" ||
		die "$adopted_refusal"
else
	if grep -q "refs/tags/v$VERSION\$" <<<"$remote_tags"; then die "tag v$VERSION already exists on origin; never re-tag a version"; fi
fi
bounded 120 gh api --paginate --slurp "repos/$REPO/releases?per_page=100" >"$WORK/releases.json" || die "listing releases failed"
cadence="$(bounded 30 sh "${OMP_KIT_RELEASE_CONTROL_SCRIPTS:-$ROOT/scripts}/release-preflight.sh" cadence "${HOTFIX_DECISION:-}" "$WORK/releases.json")" || die "$cadence"
[ -z "$cadence" ] || say "$cadence"
BASE_TAG="$(bounded 30 sh "$ROOT/scripts/release-preflight.sh" releases "$VERSION" "$WORK/releases.json" "$SOURCE" "${RESUME_FROM_TAG:-0}")" ||
	die "release availability preflight failed"
EMERGENCY_REPO=''
[ "${EMERGENCY:-0}" = 0 ] || EMERGENCY_REPO=$REPO
bounded 120 sh "$ROOT/scripts/release-preflight.sh" product_beads "$ROOT" "$BASE_TAG" "$SOURCE" "$EMERGENCY_REPO" ||
	die "not enough landed product beads for a new release"
SOURCE="$(git -C "$ROOT" rev-parse "$SOURCE^{commit}")" || die "cannot resolve release source"
ci_rc=0
ci_out="$(bounded 40 sh "$ROOT/scripts/release-preflight.sh" ci "$REPO" "$SOURCE" 2>&1)" || ci_rc=$?
case "$PREPARE_ONLY:$ci_rc" in
	*:0) printf '%s\n' "$ci_out" ;;
	1:75) CI_STATE=pending; say "prepare-only: hosted qualification on $SOURCE is pending ($ci_out)" ;;
	*) die "CI_NOT_GREEN: hosted qualification did not pass for $SOURCE ($ci_out)" ;;
esac
sh "$ROOT/scripts/release-preflight.sh" version "$ROOT" "$SOURCE" "$VERSION" "$ROOT" ||
	die "package.json version does not match v$VERSION at $SOURCE"
MODE="$(bounded 30 sh "$ROOT/scripts/release-preflight.sh" signing "$ROOT" "$SOURCE" "$VERSION" "$ROOT" "$DRY_RUN")" ||
	die "source has no valid local release signing mode"
bounded 30 sh "$ROOT/scripts/release-preflight.sh" attestation "$ROOT" "$SOURCE" "$VERSION" "$ROOT" ||
	die "source release.yml has no attest-local job (LOCAL-RELEASE-V1)"
say "source $SOURCE (origin/main $MAIN) version $VERSION base $BASE_TAG mode $MODE"
stage source
SRC="$WORK/src"
mkdir -p "$SRC" "$WORK/tmp" "$WORK/build"
substep source.archive
git -C "$ROOT" archive --format=tar "$SOURCE" | tar -xf - -C "$SRC"
substep ''
MERGE_HISTORY="$WORK/merge-history.json"; history_args=(); if [ -f "$ROOT/scripts/emit-merge-history.py" ] && grep -q -- '--history-file' "$SRC/scripts/release-notes.ts" 2>/dev/null; then bounded 120 python3 "$ROOT/scripts/emit-merge-history.py" "$ROOT" "$SOURCE" "$MERGE_HISTORY" || die "could not carry merge history into the export"; [ -s "$MERGE_HISTORY" ] || die "could not carry merge history into the export"; history_args=(--history-file "$MERGE_HISTORY"); fi
bounded 30 sh "$ROOT/scripts/release-preflight.sh" export "$SRC" "$SOURCE" || die "source export preflight failed"
source_tree="$(git -C "$ROOT" rev-parse "$SOURCE^{tree}")" || die "cannot resolve exact source tree"
substep source.spawn-smoke
bounded 180 bun "$SRC/scripts/spawn-smoke.ts" || die "fresh non-kit native build spawn smoke failed"
substep ''
# Each target holds a runtime image, staged package and compressed archive at once.
# Admit the combined expected footprint using the controller's CLI before unlocking.
substep source.package-admission
bounded 30 bun run --no-env-file --config=/dev/null "$ROOT/src/cli.ts" \
	disk-admit --bytes "$((1073741824 * ${#SHIP[@]}))" --path "$WORK" || die "disk admission refused for unsigned packages"
substep ''
substep verdict.signing-preflight
if [ "${PREPARE_ONLY:-0}" = 1 ]; then
	say "prepare-only: skipping the signing preflight and the keychain; a stage never unlocks the signing keychain"
else
[ -f "$KEYCHAIN" ] || die "signing keychain $KEYCHAIN not found"
# The password is read in-process by devid_release.py and never reaches argv, stdout or a log.
bounded 60 python3 "$ROOT/scripts/devid_release.py" keychain-unlock --keychain "$KEYCHAIN" --password-file "$KEYCHAIN_PASSWORD" >/dev/null ||
	die "could not unlock $KEYCHAIN"
UNLOCKED=1
identities="$(bounded 60 security find-identity -v -p codesigning "$KEYCHAIN")"
if [ -n "${OMP_KIT_DEVID_SHA1:-}" ]; then
	SHA1="$OMP_KIT_DEVID_SHA1"
	[[ "$SHA1" =~ ^[0-9A-F]{40}$ ]] || die "OMP_KIT_DEVID_SHA1 must be 40 upper-case hex digits"
	grep -Fq "$SHA1 \"$AUTHORITY\"" <<<"$identities" || die "identity $SHA1 is not a valid '$AUTHORITY'"
else
	matches="$(grep -F "\"$AUTHORITY\"" <<<"$identities" | awk '{print $2}' | sort -u)"
	[ -n "$matches" ] || die "no valid '$AUTHORITY' codesigning identity in $KEYCHAIN"
	[ "$(wc -l <<<"$matches" | tr -d ' ')" = 1 ] || die "several '$AUTHORITY' identities; select one with OMP_KIT_DEVID_SHA1"
	SHA1="$matches"
fi
bounded 60 security find-certificate -a -Z -p -c "$AUTHORITY" "$KEYCHAIN" | awk -v want="$SHA1" '
	/^SHA-1 hash:/ { keep = ($3 == want); next }
	keep && /-----BEGIN CERTIFICATE-----/ { pem = 1 }
	pem { print }
	pem && /-----END CERTIFICATE-----/ { exit }' >"$WORK/identity.pem"
[ -s "$WORK/identity.pem" ] || die "certificate $SHA1 not found"
openssl x509 -noout -checkend 0 -in "$WORK/identity.pem" >/dev/null || die "'$AUTHORITY' ($SHA1) has expired"
openssl x509 -noout -checkend $((30 * 24 * 60 * 60)) -in "$WORK/identity.pem" >/dev/null ||
	echo "release-local: WARNING: the signing certificate expires within 30 days" >&2
bounded 120 xcrun notarytool history --keychain-profile "$NOTARY_PROFILE" --keychain "$KEYCHAIN" --output-format json >"$WORK/notary-history.json" ||
	die "notarytool history failed for keychain profile '$NOTARY_PROFILE'"
say "identity $SHA1 ($AUTHORITY); notary profile $NOTARY_PROFILE proven"
substep ''
fi
# -------------------------------------------------------------------------------------------------- 2. build
stage build
if [ -n "${HANDOFF_DIR:-}" ] && [ "${PREPARE_ONLY:-0}" = 0 ]; then
	if handoff_check "$HANDOFF_DIR"; then
		handoff_materialize
		USED_HANDOFF=1
		say "handoff consumed: $HANDOFF_DIR (byte-identical packages, notes and rule proofs)"
	else
		say "handoff refused: $HANDOFF_REFUSAL; using the cold build"
	fi
fi
if [ "${USED_HANDOFF:-0}" != 1 ]; then
# shellcheck source=scripts/kitlib-proc.sh
. "$ROOT/scripts/kitlib-proc.sh"
for platform in "${SHIP[@]}"; do
	mkdir -p "$WORK/build/$platform" "$WORK/tmp/$platform"
done
PACKAGE_PENDING=1
for i in "${!SHIP[@]}"; do
	platform="${SHIP[$i]}"
	TMPDIR="$WORK/tmp/$platform" "$LIMIT_PROCESS_TREE" --release --kill-after=5s 900 \
		sh "$SRC/scripts/package-release.sh" --version "$VERSION" --platform "$platform" \
		--out "$WORK/build/$platform" </dev/null >"$WORK/build/$platform/asset.json" 2>"$WORK/build/$platform/asset.err" &
	PACKAGE_CHILDREN[i]=$!
done
for i in "${!SHIP[@]}"; do
	platform="${SHIP[$i]}"
	package_rc=0
	wait "${PACKAGE_CHILDREN[$i]}" || package_rc=$?
	cat "$WORK/build/$platform/asset.err" >&2
	[ "$package_rc" -eq 0 ] || die "package-release failed for $platform (rc=$package_rc)"
	say "built $platform $(jq -r '.filename + " sha256:" + .sha256' "$WORK/build/$platform/asset.json")"
done
PACKAGE_PENDING=0
mkdir -p "$WORK/unsigned"
python3 - "$WORK" "$VERSION" "${SHIP[@]}" <<'PY'
import json, sys
from pathlib import Path
work, version, platforms = Path(sys.argv[1]), sys.argv[2], sys.argv[3:]
assets = {p: json.loads((work / "build" / p / "asset.json").read_text()) for p in platforms}
# devid_release.py canonical_json (the published index's exact form): sorted keys, compact separators, one newline.
with open(work / "unsigned" / "release-index.json", "x", encoding="utf-8") as out:
    out.write(json.dumps({"schema_version": 1, "version": version, "source_tag": "v" + version, "assets": assets},
                         sort_keys=True, separators=(",", ":"), ensure_ascii=False) + "\n")
PY
fi
for platform in "${SHIP[@]}"; do
	python3 -I "$SRC/installer/install.py" inspect "$WORK/unsigned/release-index.json" "$VERSION" "$platform" >/dev/null ||
		die "installer parser refuses the unsigned $platform index entry"
	python3 "$SRC/scripts/release_reuse.py" verify-archive --index "$WORK/unsigned/release-index.json" \
		--platform "$platform" --archive-dir "$WORK/build/$platform" >/dev/null || die "$platform archive differs from its index entry"
	check_packaged_config "$WORK/build/$platform/omp-kit-v$VERSION-$platform.tar.gz"
done
if [ "$PREPARE_ONLY" = 1 ]; then
	stage prepare-handoff
	(cd "$ROOT" && bounded 300 sh "$SRC/scripts/release-notes.sh" source --base-tag "$BASE_TAG" --head "$SOURCE" --version "$VERSION" ${history_args[@]+"${history_args[@]}"} \
		--output "$WORK/release-notes.md") || die "release-notes.sh source failed"
	bounded 600 bun "$SRC/scripts/ttsr-harness.ts" --gate-json --rules "$SRC/rules" \
		--cases "$SRC/cases/cases.tsv" >"$WORK/rule-gate.json" 2>"$WORK/rule-gate.stderr" ||
		die "ttsr-harness --gate-json failed on the release source; refusing release (see $WORK/rule-gate.stderr)"
	[ "$(jq -er '.status' "$WORK/rule-gate.json")" = PASS ] ||
		die "ttsr coverage gate FAIL on the release source: $(jq -c '.failures' "$WORK/rule-gate.json")"
	bounded 600 bun "$SRC/scripts/ttsr-harness.ts" --selftest >"$WORK/rule-selftest.stdout" 2>"$WORK/rule-selftest.stderr" ||
		die "ttsr-harness --selftest failed on the release source; refusing release (see $WORK/rule-selftest.stderr)"
	handoff_write
	say "prepared unsigned handoff at $HANDOFF_DIR (hosted qualification $CI_STATE); stopping before sign, tag, draft and install"
	exit 0
fi
# --------------------------------------------------------------------------------------------------- 3. sign
stage sign
DARWIN="omp-kit-v$VERSION-darwin-arm64-none.tar.gz"
UNSIGNED_DARWIN="$WORK/build/darwin-arm64-none/$DARWIN"
ENTITLEMENTS="$SRC/packaging/macos/omp-kit.entitlements.plist"
plutil -lint "$ENTITLEMENTS" >/dev/null || die "the source's entitlements plist is invalid"
bounded 300 python3 "$SRC/scripts/devid_release.py" prepare --archive "$UNSIGNED_DARWIN" \
	--index "$WORK/unsigned/release-index.json" --version "$VERSION" --out "$WORK/signed" >"$WORK/prepare.json" || die "devid prepare failed"; jq -r '.members[] | "\(.path) \(.identifier)"' "$WORK/prepare.json" >"$WORK/members.txt" || die "devid prepare members are unreadable (jq failed on $WORK/prepare.json)"
while read -r path identifier; do
	bounded 300 codesign --force --keychain "$KEYCHAIN" --sign "$SHA1" --options runtime --timestamp --identifier "$identifier" \
		--entitlements "$ENTITLEMENTS" "$WORK/signed/$path" || die "codesign failed for $path"
	bounded 120 codesign --verify --strict "$WORK/signed/$path" || die "codesign --verify failed for $path"
	say "signed $path as $identifier"
done < "$WORK/members.txt"
mkdir "$WORK/out"
bounded 300 python3 "$SRC/scripts/devid_release.py" repack --archive "$UNSIGNED_DARWIN" --index "$WORK/unsigned/release-index.json" \
	--version "$VERSION" --signed-dir "$WORK/signed" --out-archive "$WORK/out/$DARWIN" --out-index "$WORK/out/release-index.json" >"$WORK/repack.json" ||
	die "devid repack failed"
bounded 300 python3 "$SRC/scripts/devid_release.py" verify --qualified-archive "$UNSIGNED_DARWIN" \
	--qualified-index "$WORK/unsigned/release-index.json" --signed-archive "$WORK/out/$DARWIN" --version "$VERSION" \
	--entitlements "$ENTITLEMENTS" --no-notarization >/dev/null || die "the signed archive does not verify"
ditto -c -k --keepParent "$WORK/signed" "$WORK/notarize.zip"
substep sign.notary-roundtrip
notary_rc=0
bounded 2100 xcrun notarytool submit "$WORK/notarize.zip" --keychain-profile "$NOTARY_PROFILE" --keychain "$KEYCHAIN" --wait --timeout 30m \
	--output-format json >"$WORK/notary.json" || notary_rc=$?
substep ''
NOTARY_ROUNDTRIP_SECONDS=$SUBSTEP_ELAPSED
NOTARY_ID="$(jq -r '.id // ""' "$WORK/notary.json" 2>/dev/null || true)"
NOTARY_STATUS="$(jq -r '.status // ""' "$WORK/notary.json" 2>/dev/null || true)"
say "notary-roundtrip $(jq -cn --arg submission "$NOTARY_ID" --arg status "$NOTARY_STATUS" \
	--argjson rc "$notary_rc" --argjson elapsed_s "$NOTARY_ROUNDTRIP_SECONDS" \
	'{submission: (if $submission == "" then null else $submission end), status: (if $status == "" then null else $status end), rc: $rc, elapsed_s: $elapsed_s}')"
if [ "$NOTARY_STATUS" != Accepted ]; then
	[ -z "$NOTARY_ID" ] || bounded 300 xcrun notarytool log "$NOTARY_ID" --keychain-profile "$NOTARY_PROFILE" --keychain "$KEYCHAIN" >&2 || true
	die "notarization ended '${NOTARY_STATUS:-no status}' (submission ${NOTARY_ID:-none})"
fi
say "notarized: submission $NOTARY_ID"
bounded 600 python3 "$SRC/scripts/devid_release.py" verify --qualified-archive "$UNSIGNED_DARWIN" \
	--qualified-index "$WORK/unsigned/release-index.json" --signed-archive "$WORK/out/$DARWIN" --version "$VERSION" \
	--entitlements "$ENTITLEMENTS" --execute --index-out "$WORK/out/release-index.verified.json" >"$WORK/verify.json" ||
	die "the notarized archive does not verify"
cmp -s "$WORK/out/release-index.json" "$WORK/out/release-index.verified.json" || die "repacked and verified indexes differ"
say "verified: $(jq -c '.signed' "$WORK/verify.json")"
security lock-keychain "$KEYCHAIN" </dev/null || echo "release-local: WARNING: could not re-lock $KEYCHAIN" >&2
UNLOCKED=0
# ----------------------------------------------------------------------------------------------- 4. checksum
stage checksum
DIST="$WORK/dist"
mkdir "$DIST"
cp "$WORK/out/release-index.json" "$DIST/release-index.json"
cp "$WORK/out/$DARWIN" "$DIST/$DARWIN"
for platform in linux-arm64-gnu linux-x64-gnu; do cp "$WORK/build/$platform/omp-kit-v$VERSION-$platform.tar.gz" "$DIST/"; done
for platform in "${SHIP[@]}"; do
	python3 -I "$SRC/installer/install.py" inspect "$DIST/release-index.json" "$VERSION" "$platform" >/dev/null || die "final index refuses $platform"
	python3 "$SRC/scripts/release_reuse.py" verify-archive --index "$DIST/release-index.json" --platform "$platform" --archive-dir "$DIST" >/dev/null ||
		die "final $platform archive differs from the final index"
done
(cd "$DIST" && shasum -a 256 release-index.json omp-kit-v"$VERSION"-*.tar.gz >SHA256SUMS && shasum -a 256 -c SHA256SUMS >/dev/null) || die "SHA256SUMS failed"
cat "$DIST/SHA256SUMS"
if [ "${USED_HANDOFF:-0}" != 1 ]; then
(cd "$ROOT" && bounded 300 sh "$SRC/scripts/release-notes.sh" source --base-tag "$BASE_TAG" --head "$SOURCE" --version "$VERSION" ${history_args[@]+"${history_args[@]}"} \
	--output "$WORK/release-notes.md") || die "release-notes.sh source failed"
fi
# ----------------------------------------------------------------- 4b. rule gate
# The kit-update postcheck runs this same ttsr coverage gate and bundled selftest
# against the installed pack. Refuse here, before the tag, in both dry-run and
# real runs, so a release cannot pass while its postcheck would fail.
stage rule-gate
if [ "${USED_HANDOFF:-0}" != 1 ]; then
bounded 600 bun "$SRC/scripts/ttsr-harness.ts" --gate-json --rules "$SRC/rules" \
	--cases "$SRC/cases/cases.tsv" >"$WORK/rule-gate.json" 2>"$WORK/rule-gate.stderr" ||
	die "ttsr-harness --gate-json failed on the release source; refusing release (see $WORK/rule-gate.stderr)"
fi
[ "$(jq -er '.status' "$WORK/rule-gate.json")" = PASS ] ||
	die "ttsr coverage gate FAIL on the release source: $(jq -c '.failures' "$WORK/rule-gate.json")"
say "rule gate PASS: $(jq -c '.counts' "$WORK/rule-gate.json")"
if [ "${USED_HANDOFF:-0}" != 1 ]; then
bounded 600 bun "$SRC/scripts/ttsr-harness.ts" --selftest >"$WORK/rule-selftest.stdout" 2>"$WORK/rule-selftest.stderr" ||
	die "ttsr-harness --selftest failed on the release source; refusing release (see $WORK/rule-selftest.stderr)"
fi
say "rule selftest PASS"
# End the resume skip: receipt() and the dry run below run on every path.
fi
receipt() {
	local phase=$1 url=${2:-} run_id=${3:-}
	stage ''
	KITLIB_TMP_AUTO_CLEANUP=0 kitlib_tmp RECEIPT_DIR release-receipt
	say "receipt $RECEIPT_DIR/release-local-v$VERSION-$phase.json"
	python3 - "$STAGE_LOG" "$DIST/SHA256SUMS" "$phase" "$VERSION" "$SOURCE" "$BASE_TAG" "$NOTARY_ID" "$url" "$run_id" \
		"$(( $(date +%s) - STARTED ))" "$RECEIPT_DIR/release-local-v$VERSION-$phase.json" "$TAG_PUSH_SECONDS" \
		"${PUSH_STARTED:+$(( ${RELEASED_AT:-$(date +%s)} - ${PUSH_STARTED:-0} ))}" \
		"$INSTALLED" "${PUSH_STARTED:+$(( $(date +%s) - ${PUSH_STARTED:-0} ))}" "${NOTARY_ROUNDTRIP_SECONDS:-}" <<'PY'
import json, sys
stages, sums, phase, version, source, base, notary, url, run_id, total, out, tag_push_seconds, push_to_released, installed, push_to_endpoint, notary_seconds = sys.argv[1:]
doc = {"schema_version": 1, "phase": phase, "version": version, "source_sha": source, "base_tag": base,
       "notarization_submission": notary, "release_url": url or None, "attest_run_id": run_id or None,
       "notarization_roundtrip_seconds": int(notary_seconds) if notary_seconds else None,
       "sha256": {name: digest for digest, name in (line.split("  ", 1) for line in open(sums).read().splitlines())},
       "stage_seconds": {name: int(secs) for name, secs in (line.split() for line in open(stages).read().splitlines())},
       "total_seconds": int(total),
       "tag_push_seconds": int(tag_push_seconds) if tag_push_seconds else None,
       "push_to_released_seconds": int(push_to_released) if push_to_released else None,
       "installed": installed == "1",
       "push_to_installed_seconds": int(push_to_endpoint) if installed == "1" and push_to_endpoint else None}
text = json.dumps(doc, indent=2, sort_keys=True) + "\n"
open(out, "w", encoding="utf-8").write(text)
print(text, end="")
PY
}
if [ "$DRY_RUN" = 1 ]; then
	# shellcheck disable=SC2012 # display-only listing of dist filenames
	say "dry run: would tag v$VERSION -> $SOURCE, draft with $(ls "$DIST" | tr '\n' ' '), dispatch release.yml mode=local-attest at v$VERSION"
	receipt dry-run
	exit 0
fi
# REPROXM1 (ompkit-hyrqf2.3): never tag or draft an artifact that differs between hosts.
repro_out="$WORK/repro-check.json"; repro_rc=0
read -r -a repro_cmd <<<"${OMP_KIT_REPRO_CHECK_CMD:-omp-kit repro check}"
repro_artifact="mkdir -p repro-out && for p in ${SHIP[*]}; do sh scripts/package-release.sh --version $VERSION --platform \"\$p\" --out \"\$(pwd)/repro-out\" || exit 1; done"
bounded 3600 "${repro_cmd[@]}" --artifact "$repro_artifact" --hosts studio,contabo-3 --json >"$repro_out" 2>"$WORK/repro-check.stderr" || repro_rc=$?
repro_result=''
if [ "$repro_rc" = 0 ]; then
	repro_result="$(jq -r '(.data // .) | .result // empty' "$repro_out" 2>/dev/null)" || repro_result=''
fi
if [ "$repro_rc" != 0 ] || [ "$repro_result" != IDENTICAL ]; then
	die "REPRO_MISMATCH: cross-host repro check did not report IDENTICAL (rc $repro_rc, result ${repro_result:-missing}); nothing was tagged, drafted or published"
fi
say "repro check IDENTICAL on studio,contabo-3"
fi # normal release preparation
# NEXTVERRACE1 (ompkit-9xe2j): the advance's commit gate outlasts the conveyor's landing interval, so hosted main is usually
# newer than the advance's parent by now. scripts/next-version-advance.sh re-parents the advance onto the new tip when
# every commit since its parent is disjoint from the advance's paths, and refuses MAIN_MOVED on any overlap. It is read
# from $ROOT (the hosted-main clone) only when main moved, so an advance of an unmoved main needs nothing from it.
next_version_reparent_if_moved() {
	local resume="release-local --advance-only --version $VERSION" helper="$ROOT/scripts/next-version-advance.sh"
	bounded 300 git -C "$ROOT" fetch --quiet origin '+refs/heads/main:refs/remotes/origin/main' ||
		die "v$VERSION is published; NEXT_VERSION_FETCH_FAILED: cannot fetch hosted main before landing $NEXT_SHA; retry: $resume"
	[ "$(git -C "$ROOT" rev-parse "$NEXT_SHA^")" != "$(git -C "$ROOT" rev-parse refs/remotes/origin/main)" ] || return 0
	[ -f "$helper" ] ||
		die "NEXT_VERSION_MAIN_MOVED: hosted main is no longer the parent of $NEXT_SHA and $helper is absent; retry from a fresh clone"
	# shellcheck source=scripts/next-version-advance.sh
	. "$helper" || die "cannot load $helper; retry: $resume"
	next_version_reparent
}
# NEXTVER1 (ompkit-2rlnr): the advance reads hosted main back before it reports success, and prints the one line the
# publish receipt parses: the commit that carries the advance marker, with both package fields at the next version.
report_next_version_on_main() {
	local resume="release-local --advance-only --version $VERSION" next sha
	next="$(python3 -c 'import sys; a, b, c = map(int, sys.argv[1].split(".")); print(f"{a}.{b}.{c + 1}")' "$VERSION")"
	bounded 300 git -C "$ROOT" fetch --quiet origin '+refs/heads/main:refs/remotes/origin/main' ||
		die "v$VERSION is published; NEXT_VERSION_READBACK_FAILED: cannot fetch hosted main; retry: $resume"
	sha="$(git -C "$ROOT" log -1 --format=%H --fixed-strings --grep="NEXTVERSION1: v$VERSION is published from $SOURCE;" "$SOURCE..refs/remotes/origin/main")" ||
		die "v$VERSION is published; NEXT_VERSION_READBACK_FAILED: cannot read hosted main history; retry: $resume"
	if [ -z "$sha" ] || ! git -C "$ROOT" show "$sha:package.json" | jq -e --arg v "$next" '.version == $v and .omp.version == $v' >/dev/null; then
		die "v$VERSION is published; NEXT_VERSION_READBACK_FAILED: hosted main has no advance commit stating $next in both package fields; retry: $resume"
	fi
	printf 'NEXT_VERSION_ON_MAIN: v%s next=%s sha=%s\n' "$VERSION" "$next" "$sha"
}
# NEXTVERAUTO1 (ompkit-e9b76): a hosted-main advance run is never published by a plain push. Its commit is produced a
# second time by an independent --advance-only --caller-commit-next-version run in a disposable clone of hosted main
# at the advance's own parent (ADVANCERACE1, ompkit-4ym6p), and the two diffs must hash equal (the reproduction is
# the review of this mechanical commit). ADVANCEPR1 (ompkit-advancepr1-oy70c): the commit is then fetched into the canonical repository
# (OMP_KIT_RELEASE_LAND_REPO, default: the checkout that started the release) and published as its own pull request
# by RELEASE_PR_CMD (default `omp-kit pr open`), run in a throwaway checkout whose HEAD is the advance commit, never
# the canonical repository's own work tree. The step ends pending with `NEXT_VERSION_PR_PENDING <url>`, so the
# reviewed, CI-green train lands the advance exactly as it lands any other change: main is never pushed here and
# land is never called for a commit no PR carries. A mismatch or a refused PR open exits 5 with the commit named; the
# script never retries it and the release stays published, and the retry text it prints is a manual next step for the
# operator, never an automatic second attempt.
# The compared diff is the advance commit's own (parent..advance) against the reproduction's tree change from the
# same parent: they are the same bytes because both runs prepare the same base with the same tools. A land that
# arrives mid-run moves hosted main after the compare, so the second re-parent below (disjoint paths) or a named
# NEXT_VERSION_MAIN_MOVED refusal (overlap) owns it; the compare itself never sees the tip move.
# ADVANCETOOLS1: the four scripts the advance executes from the checkout (release-notes.sh, release-notes.ts,
# stamp-release-line.sh, kitlib-tmp.sh) must be unchanged between the published source and the advance parent.
# A source-based reproduction would use the older tools and mismatch; the pinned reproduction cannot see that, so
# the drift is refused here instead, with the same code and the same no-push, no-land shape as a mismatch.
land_next_version_advance() {
	local land_repo="${OMP_KIT_RELEASE_LAND_REPO:-}" origin repro="$WORK/advance-repro" rc=0 produced reproduced advance_parent drifted
	local resume="release-local --advance-only --version $VERSION"
	if [ -z "$land_repo" ] || ! git -C "$land_repo" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
		die "NEXT_VERSION_LAND_REPO_MISSING: OMP_KIT_RELEASE_LAND_REPO is not a repository (${land_repo:-unset}); retry: $resume"
	fi
	next_version_reparent_if_moved
	advance_parent="$(git -C "$ROOT" rev-parse --verify "$NEXT_SHA^")" ||
		die "cannot resolve the advance parent of $NEXT_SHA; retry: $resume"
	if ! git -C "$ROOT" diff --quiet --no-renames "$SOURCE" "$advance_parent" -- scripts/release-notes.sh scripts/release-notes.ts scripts/stamp-release-line.sh scripts/kitlib-tmp.sh; then
		drifted="$(git -C "$ROOT" diff --no-renames --name-only "$SOURCE" "$advance_parent" -- scripts/release-notes.sh scripts/release-notes.ts scripts/stamp-release-line.sh scripts/kitlib-tmp.sh | sort -u | tr '\n' ' ')"
		echo "release-local: refused: v$VERSION is published; NEXT_VERSION_REPRODUCTION_MISMATCH: advance tools changed between $SOURCE and $advance_parent (${drifted}); a source-based reproduction would not match, so land was not called and is not retried; inspect $NEXT_SHA, then land it by hand or rerun release-local --advance-only --fresh-main --version $VERSION once the tools are stable" >&2
		exit 5
	fi
	origin="$(git -C "$ROOT" config --get remote.origin.url)" || die "cannot resolve origin for the next-version reproduction; retry: $resume"
	rm -rf "$repro"
	if ! bounded 300 git clone --quiet --no-hardlinks --branch main -- "$origin" "$repro" ||
		! git -C "$repro" switch -q -C main "$advance_parent"; then
		die "cannot prepare the next-version reproduction checkout at $advance_parent; retry: $resume"
	fi
	OMP_KIT_RELEASE_ADVANCE_CLONE=0 OMP_KIT_RELEASE_LOCAL_COPIED=1 OMP_KIT_RELEASE_LOCAL_ROOT="$repro" TMPDIR="$WORK" \
		bounded 1800 /bin/bash "${BASH_SOURCE[0]}" --advance-only --caller-commit-next-version --version "$VERSION" \
		>"$WORK/advance-repro.log" 2>&1 || rc=$?
	if [ "$rc" != 3 ]; then
		cat "$WORK/advance-repro.log" >&2
		die "next-version reproduction at $advance_parent ended rc $rc, not the prepared state (rc 3); retry: $resume"
	fi
	produced="$(git -C "$ROOT" diff --full-index --binary "$NEXT_SHA^" "$NEXT_SHA" | shasum -a 256 | cut -d' ' -f1)" ||
		die "cannot hash the next-version commit $NEXT_SHA; retry: $resume"
	reproduced="$(git -C "$repro" diff --full-index --binary "$advance_parent" | shasum -a 256 | cut -d' ' -f1)" ||
		die "cannot hash the next-version reproduction; retry: $resume"
	if [ "$produced" != "$reproduced" ]; then
		echo "release-local: refused: v$VERSION is published; NEXT_VERSION_REPRODUCTION_MISMATCH: advance $NEXT_SHA diff $produced differs from its independent reproduction at $advance_parent $reproduced; land was not called and is not retried; inspect $NEXT_SHA, then land it by hand or rerun release-local --advance-only --fresh-main --version $VERSION" >&2
		exit 5
	fi
	say "next-version reproduction matches $NEXT_SHA ($produced)"
	# The reproduction took minutes: land the advance on whatever hosted main is now, not on what it was at the commit.
	next_version_reparent_if_moved
	bounded 300 git -C "$land_repo" fetch --quiet "$ROOT" refs/heads/main ||
		die "cannot bring $NEXT_SHA into the canonical repository $land_repo; retry: $resume"
	[ "$(git -C "$land_repo" rev-parse --verify 'FETCH_HEAD^{commit}')" = "$NEXT_SHA" ] ||
		die "canonical repository $land_repo did not receive exactly $NEXT_SHA; retry: $resume"
	# ADVANCEPR1: publish the advance as its own pull request. `omp-kit pr open` pushes the exact HEAD, so it runs in
	# a throwaway checkout whose HEAD is the advance commit; the canonical repository's work tree is never moved, main
	# is never pushed and land is never called for a commit no PR carries.
	local -a pr_cmd
	local pr_rc=0 pr_url='' pr_clone="$WORK/advance-pr" next
	next="$(python3 -c 'import sys; a, b, c = map(int, sys.argv[1].split(".")); print(f"{a}.{b}.{c + 1}")' "$VERSION")" ||
		die "cannot compute the next patch after $VERSION; retry: $resume"
	read -r -a pr_cmd <<<"${RELEASE_PR_CMD:-omp-kit pr open}"
	[ "${#pr_cmd[@]}" -gt 0 ] || die "NEXT_VERSION_PR_CMD_EMPTY: RELEASE_PR_CMD names no command; retry: $resume"
	# A linked worktree of $land_repo carries the commit's objects and the shared remote config, so `omp-kit pr open`
	# can push from it without fetching a raw object the transport may refuse; the canonical work tree is not touched.
	rm -rf "$pr_clone"
	if ! bounded 300 git -C "$land_repo" worktree add --quiet --detach "$pr_clone" "$NEXT_SHA"; then
		die "cannot prepare the advance PR checkout at $NEXT_SHA; retry: $resume"
	fi
	( cd "$pr_clone" && bounded 900 "${pr_cmd[@]}" --bead ompkit-d8qic --slug "next-version-$next" --json ) >"$WORK/advance-pr.log" 2>&1 || pr_rc=$?
	bounded 120 git -C "$land_repo" worktree remove --force "$pr_clone" >/dev/null 2>&1 || true
	# WORKTREECLEAN1: a failed remove leaves a stale registration in the canonical repository, and the next run
	# only re-creates the directory, so the leak is invisible. Prune once, then refuse rather than leave it.
	if git -C "$land_repo" worktree list --porcelain | grep -Fxq "worktree $pr_clone"; then
		bounded 120 git -C "$land_repo" worktree prune >/dev/null 2>&1 || true
		if git -C "$land_repo" worktree list --porcelain | grep -Fxq "worktree $pr_clone"; then
			die "NEXT_VERSION_PR_WORKTREE_STALE: $land_repo still registers the advance worktree $pr_clone; run git -C $land_repo worktree prune before the next advance; the release stays published"
		fi
	fi
	cat "$WORK/advance-pr.log" >&2
	# A reported URL is the receipt; anything else keeps the refusal typed and names the exact command to retry.
	pr_url="$(python3 -c '
import json, sys
try:
    doc = json.load(open(sys.argv[1]))
except Exception:
    raise SystemExit(0)
print((((doc.get("data") or {}).get("pr") or {}).get("url") or ""))' "$WORK/advance-pr.log")"
	if [ "$pr_rc" != 0 ] || [ -z "$pr_url" ]; then
		echo "release-local: refused: v$VERSION is published; NEXT_VERSION_PR_REFUSED: advance $NEXT_SHA (pr open rc $pr_rc, output above); main was not pushed and land was not called and this run is not retried; manual retry: ${pr_cmd[*]} --bead ompkit-d8qic --slug next-version-$next in a checkout whose HEAD is $NEXT_SHA" >&2
		exit 5
	fi
	say "next-version advance PR: $pr_url"
	printf 'NEXT_VERSION_PR_PENDING %s\n' "$pr_url"
	exit 3
}
# NEXTVERSION1 (ompkit-d8qic; Maven release:prepare "prepare for next development iteration"): after vVERSION is
# public, shared main moves to the next patch in one commit that also promotes the vVERSION CHANGELOG section and
# stamps README's release line to vVERSION (the latest published release), so the next cut tags an already-green
# origin commit with no bump commit. Only fragments present at the tagged source are folded; later fragments stay
# in changelog.d/ for the next release. --advance-only admits an already-published tag without repeating
# either public verification or install. The normal route uses a fresh hosted-main clone and normal hooks.
# Caller-owned mode leaves the changes and message in the caller's own checkout.
# The new bytes are computed in an owned scratch export of HEAD,
# because release-notes.sh promote folds every fragment it finds and the checkout may hold peers' fragments. ADVANCEREF1
# (ompkit-fp72.120.16.235): the folded fragments are exported from SOURCE, so [VERSION] holds exactly the notes that
# shipped; a fragment HEAD changed after the cut keeps its heading and only the entries SOURCE's copy lacks (exact
# whole-entry match, release-notes.sh residual), and only a fragment HEAD holds unchanged is deleted. Every
# written path must be clean first (NEXT_VERSION_PATHS_DIRTY). Publication is a plain push when it fast-forwards
# origin, else the native converge command (OMP_KIT_GIT_CONVERGE overrides its CLI path).
advance_next_version() {
	stage next-version
	ADVANCE_PENDING=0
	NEXT_VERSION_COMMIT_PENDING=0
	# Every file whose bytes return to $ROOT (package.json, README.md, CHANGELOG.md, the fragments) is read as its raw
	# blob, never through `git archive`: .gitattributes marks package.json export-subst, so an archive expands
	# "source_revision": "$Format:%H$" to a literal sha, and 1a24cb94af committed b55c98c0dc there (main RED until
	# e1aec02f60). Only the scripts the advance runs come from an archive. Defined here so this function stays one block.
	next_version_blobs() {
		local ref=$1 dest=$2 blob
		shift 2
		for blob do
			mkdir -p "$(dirname "$dest/$blob")" || return 1
			git -C "$ROOT" cat-file blob "$ref:$blob" >"$dest/$blob" || return 1
		done
	}
	local next agent export="$WORK/next" date promote_rc path dirty supersedes prepared_base
	local detached_head="${1:-}" hosted_head
	local resume="release-local --advance-only --version $VERSION"
	local converge="${OMP_KIT_GIT_CONVERGE:-$ROOT/src/cli.ts}"
	local -a fragments=() paths=(package.json README.md CHANGELOG.md)
	next="$(python3 -c 'import sys; a, b, c = map(int, sys.argv[1].split(".")); print(f"{a}.{b}.{c + 1}")' "$VERSION")"
	date="$(date -u +%Y-%m-%d)"
	agent="${AGENT_NAME:-$(git -C "$ROOT" config user.name)}"
	local -a fetch_options=()
	if [ -n "$detached_head" ]; then
		fetch_options=(--no-tags --refmap=)
	else
		[ "$(git -C "$ROOT" symbolic-ref --short HEAD)" = main ] || die "v$VERSION is published; NEXT_VERSION_NOT_MAIN: $ROOT is not on main"
	fi
	bounded 300 git -C "$ROOT" fetch --quiet ${fetch_options[@]+"${fetch_options[@]}"} origin '+refs/heads/main:refs/remotes/origin/main' ||
		die "v$VERSION is published; next-version fetch failed"
	if [ -n "$detached_head" ]; then
		hosted_head="$(git -C "$ROOT" rev-parse --verify 'refs/remotes/origin/main^{commit}')" ||
			die "NEXT_VERSION_BASE_CHANGED: cannot read freshly fetched origin/main; nothing was written"
		if [ "$detached_head" != "$hosted_head" ] ||
			[ "$(git -C "$ROOT" rev-parse --verify 'HEAD^{commit}')" != "$detached_head" ]; then
			die "NEXT_VERSION_BASE_CHANGED: detached HEAD is not exact fetched origin/main; nothing was written"
		fi
		git -C "$ROOT" merge-base --is-ancestor "$SOURCE" "$hosted_head" ||
			die "ADVANCE_ONLY_NOT_PUBLISHED: tag $SOURCE is not on hosted main"
		git -C "$ROOT" show "$hosted_head:package.json" | jq -e --arg v "$VERSION" '.version == $v and .omp.version == $v' >/dev/null ||
			die "NEXT_VERSION_BASE_CHANGED: hosted main no longer states v$VERSION in both package fields"
	elif ! git -C "$ROOT" merge-base --is-ancestor "$SOURCE" HEAD; then
		[ "${OMP_KIT_RELEASE_ADVANCE_CLONE:-0}" = 0 ] || die "ADVANCE_ONLY_NOT_PUBLISHED: tag $SOURCE is not on hosted main"
		# The cut source is on origin but not yet in the shared main (a no-prepare cut of origin/main): integrate first.
		bounded 900 bun run --no-env-file --config=/dev/null "$converge" converge --repo "$ROOT" --apply --yes ||
			die "v$VERSION is published; NEXT_VERSION_CONVERGE_FAILED: shared main lacks $SOURCE (see above); retry: $resume"
	fi
	# The exact advance marker also covers a historical retry after newer releases.
	NEXT_SHA="$(git -C "$ROOT" log -1 --format=%H --fixed-strings \
		--grep="NEXTVERSION1: v$VERSION is published from $SOURCE;" "$SOURCE..HEAD")" ||
		die "cannot inspect the next-version history; retry: $resume"
	if [ -n "$NEXT_SHA" ] && git -C "$ROOT" merge-base --is-ancestor "$NEXT_SHA" refs/remotes/origin/main; then
		say "ADVANCE_ALREADY_DONE: v$VERSION advanced in $NEXT_SHA"
		report_next_version_on_main
		return 0
	fi
	if [ -n "$NEXT_SHA" ] && [ "${CALLER_COMMIT_NEXT_VERSION:-0}" = 1 ]; then
		NEXT_VERSION_COMMIT_PENDING=1
		say "NEXT_VERSION_PUBLICATION_PENDING: $NEXT_SHA is only on local main; publish it, then retry: $resume"
		return 0
	fi
	if [ -z "$NEXT_SHA" ]; then
	if [ "${OMP_KIT_RELEASE_ADVANCE_CLONE:-0}" = 1 ]; then
		git -C "$ROOT" show HEAD:package.json | jq -e --arg v "$VERSION" '.version == $v and .omp.version == $v' >/dev/null ||
			die "NEXT_VERSION_BASE_CHANGED: hosted main no longer states v$VERSION in both package fields"
	fi
	# Fold exactly the fragments the tagged source shipped that main still holds.
	git -C "$ROOT" ls-tree --name-only "$SOURCE" -- changelog.d/ > "$WORK/source-fragments.txt" || die "cannot list the tagged source's changelog fragments"; while IFS= read -r path; do
		git -C "$ROOT" cat-file -e "HEAD:$path" 2>/dev/null && fragments+=("$path")
	done < "$WORK/source-fragments.txt"
	paths+=(${fragments[@]+"${fragments[@]}"})
	dirty="$(git -C "$ROOT" status --porcelain --untracked-files=all -- "${paths[@]}")" || die "v$VERSION is published; cannot inspect the next-version paths"
	[ -z "$dirty" ] || die "v$VERSION is published; NEXT_VERSION_PATHS_DIRTY: ${dirty//$'\n'/; }; nothing was written. Once those paths are clean, retry: $resume"
	if [ "${CALLER_COMMIT_NEXT_VERSION:-0}" = 1 ]; then
		prepared_base="$(git -C "$ROOT" rev-parse HEAD)" || die "v$VERSION is published; cannot bind the caller-owned next-version changes"
	fi
	rm -rf "$export" "$WORK/next-head" "$WORK/next-residual"; mkdir -p "$export" "$WORK/next-head" "$WORK/next-residual"
	git -C "$ROOT" archive HEAD -- scripts/release-notes.sh scripts/release-notes.ts scripts/stamp-release-line.sh scripts/kitlib-tmp.sh | tar -xf - -C "$export" || die "v$VERSION is published; cannot export the next-version scripts"
	next_version_blobs HEAD "$export" package.json README.md CHANGELOG.md ||
		die "v$VERSION is published; cannot export the next-version inputs"
	# Shipped bytes, not HEAD's: every fragment here is present at $SOURCE.
	local -a changed=()
	if [ "${#fragments[@]}" -gt 0 ]; then
		next_version_blobs "$SOURCE" "$export" "${fragments[@]}" ||
			die "v$VERSION is published; cannot export the shipped fragments from $SOURCE"
		for path in "${fragments[@]}"; do
			[ "$(git -C "$ROOT" rev-parse "$SOURCE:$path")" = "$(git -C "$ROOT" rev-parse "HEAD:$path")" ] || changed+=("$path")
		done
	fi
	if [ "${#changed[@]}" -gt 0 ]; then
		next_version_blobs HEAD "$WORK/next-head" "${changed[@]}" ||
			die "v$VERSION is published; cannot export the fragments changed after $SOURCE"
	fi
	# release-notes.sh resolves its root through git; the export is a private scratch repository, never a worktree.
	git -C "$export" init -q || die "v$VERSION is published; cannot prepare the next-version export"
	# Before promote deletes the export's fragments: what each changed one gained after the cut.
	for path in ${changed[@]+"${changed[@]}"}; do
		mkdir -p "$(dirname "$WORK/next-residual/$path")"
		(cd "$export" && bounded 60 sh scripts/release-notes.sh residual --released "$export/$path" --current "$WORK/next-head/$path") \
			>"$WORK/next-residual/$path" || die "v$VERSION is published; release-notes.sh residual failed for $path"
	done
	promote_rc=0
	(cd "$export" && bounded 300 sh scripts/release-notes.sh promote --version "$VERSION" --date "$date" --write) || promote_rc=$?
	[ "$promote_rc" = 0 ] || [ "$promote_rc" = 4 ] || die "v$VERSION is published; CHANGELOG promote failed (rc $promote_rc)"
	python3 - "$export/package.json" "$next" <<'PY'
import json, re, sys
path, version = sys.argv[1], sys.argv[2]
text = open(path, encoding="utf-8").read()
updated, count = re.subn(r'(?m)^([ \t]*"version"\s*:\s*)"[^"\n]*"', lambda m: m[1] + json.dumps(version), text)
doc = json.loads(updated)
if count != 2 or doc["version"] != version or doc["omp"]["version"] != version:
    raise SystemExit("release-local: package.json must carry exactly .version and .omp.version")
open(path, "w", encoding="utf-8").write(updated)
PY
	# Current README links to the latest release; only historical numbered blocks are restamped.
	bounded 60 sh "$export/scripts/stamp-release-line.sh" --version "$VERSION" --readme "$export/README.md" >/dev/null ||
		die "v$VERSION is published; cannot stamp the README release line"
	for path in package.json README.md CHANGELOG.md; do
		cmp -s "$export/$path" "$ROOT/$path" || cp "$export/$path" "$ROOT/$path"
	done
	for path in ${fragments[@]+"${fragments[@]}"}; do
		if [ -s "$WORK/next-residual/$path" ]; then cp "$WORK/next-residual/$path" "$ROOT/$path"; else rm -f "$ROOT/$path"; fi
	done
	rm -rf "$export" "$WORK/next-head" "$WORK/next-residual"
	supersedes="$(release_version_supersedes ompkit-d8qic ${fragments[@]+"${fragments[@]}"})" || die "v$VERSION is published; cannot attribute next-version rewrites; retry: $resume"
	local message="$WORK/next-version-commit-message"
	printf '%s\n\n%s\n\n%s\n\n%s\n\n%s\n' \
		"chore(release): next version $next after v$VERSION ompkit-d8qic [pending]" \
		"NEXTVERSION1: v$VERSION is published from $SOURCE; main now states $next so the next cut tags a green origin commit with no bump commit. CHANGELOG [$VERSION] holds the notes folded from the fragments present at $SOURCE." \
		"[no-changelog] release next-version commit; its notes are the promoted CHANGELOG section" \
		"$supersedes" \
		"Gap-Bead: none (release metadata)
Bead: ompkit-d8qic
Agent: $agent" >"$message"
	if [ "${CALLER_COMMIT_NEXT_VERSION:-0}" = 1 ]; then
		NEXT_VERSION_COMMIT_PENDING=1
		say "NEXT_VERSION_PREPARED: base=$prepared_base source=$SOURCE next=$next"
		printf 'NEXT_VERSION_PATH: %s\n' "${paths[@]}"
		printf 'NEXT_VERSION_COMMIT_MESSAGE_BEGIN\n'
		cat "$message"
		printf 'NEXT_VERSION_COMMIT_MESSAGE_END\n'
		say "NEXT_VERSION_COMMIT_PENDING: commit only the listed paths with this message, then publish and retry: $resume"
		return 0
	fi
	if ! release_commit_preflight "$message" "${paths[@]}" ||
		! bounded 900 git -C "$ROOT" commit -q --only -F "$message" -- "${paths[@]}"; then
		# Only this step's own bytes are put back: every path was clean before it wrote them.
		git -C "$ROOT" checkout HEAD -- "${paths[@]}" || echo "release-local: WARNING: could not restore ${paths[*]} in $ROOT" >&2
		die "v$VERSION is published; NEXT_VERSION_COMMIT_REFUSED: the commit member's diagnostic is above; once fixed, retry: $resume"
	fi
	NEXT_SHA="$(git -C "$ROOT" rev-parse HEAD)"
	fi
	bounded 300 git -C "$ROOT" fetch --quiet origin '+refs/heads/main:refs/remotes/origin/main' || die "next-version commit $NEXT_SHA made; fetch before publishing failed"
	if [ "${OMP_KIT_RELEASE_ADVANCE_CLONE:-0}" = 1 ]; then
		land_next_version_advance
	elif git -C "$ROOT" merge-base --is-ancestor refs/remotes/origin/main HEAD; then
		bounded 900 git -C "$ROOT" -c push.followTags=false push --porcelain origin main ||
			die "next-version commit $NEXT_SHA is on local main; NEXT_VERSION_PUSH_FAILED; retry: $resume"
	else
		[ -f "$converge" ] || die "next-version commit $NEXT_SHA is on local main and origin moved; NEXT_VERSION_CONVERGE_MISSING: $converge; retry: $resume"
		[ "$(git -C "$ROOT" rev-parse refs/heads/main)" = "$NEXT_SHA" ] || die "next-version commit $NEXT_SHA is on local main and origin moved, but local main changed; retry: $resume"
		bounded 1800 bun run --no-env-file --config=/dev/null "$converge" converge --repo "$ROOT" --push --yes || die "next-version commit $NEXT_SHA is on local main and origin moved; NEXT_VERSION_CONVERGE_FAILED (see above); retry: $resume"
	fi
	bounded 300 git -C "$ROOT" fetch --quiet origin '+refs/heads/main:refs/remotes/origin/main' || die "next-version readback fetch failed"
	git -C "$ROOT" merge-base --is-ancestor "$NEXT_SHA" refs/remotes/origin/main || die "next-version commit $NEXT_SHA is not on origin/main"
	say "next version $next committed to main: $NEXT_SHA"
}
# Retry a non-fast-forward from current hosted main, not around its hooks.
advance_from_hosted_main() {
	local origin runner attempt clone rc
	origin="$(git -C "$ROOT" config --get remote.origin.url)" || die "cannot resolve origin for next-version advance"
	runner="${BASH_SOURCE[0]}"
	for attempt in 1 2 3; do
		clone="$WORK/advance.$attempt"
		say "advance v$VERSION from hosted main (attempt $attempt of 3)"
		rc=0
		# NEXTVERHOOK1: install-pre-push-gate.sh refuses a positional argument in install mode; its own checkout is the clone.
		if bounded 300 git clone --quiet --no-hardlinks --branch main --config core.hooksPath=.git/hooks -- "$origin" "$clone" &&
			bounded 120 sh "$clone/scripts/install-commit-msg-bead.sh" "$clone" &&
			bounded 120 sh "$clone/scripts/install-pre-push-gate.sh"; then
			OMP_KIT_RELEASE_LAND_REPO="${OMP_KIT_RELEASE_LAND_REPO:-$ROOT}" OMP_KIT_RELEASE_ADVANCE_CLONE=1 OMP_KIT_RELEASE_LOCAL_COPIED=1 OMP_KIT_RELEASE_LOCAL_ROOT="$clone" \
				TMPDIR="$WORK" bounded 3000 /bin/bash "$runner" --advance-only --version "$VERSION" || rc=$?
			[ "$rc" != 0 ] || return 0
			# 5 is a reproduction mismatch or a refused PR open: never retry it.
			[ "$rc" != 5 ] || exit 5
			# 3 is the prepared/pending state: a --caller-commit-next-version commit waiting for its caller, or the
			# advance's own PR waiting for the reviewed, CI-green train (ADVANCEPR1). Retrying it would open the
			# same PR again and mask the pending state as a failure.
			[ "$rc" != 3 ] || exit 3
		fi
	done
	die "could not advance v$VERSION after three fresh-main attempts"
}
# ADVANCEONLY1: publication admission is read-only until every required asset and
# archive attestation is present. The normal release's consumer verification is
# deliberately not repeated here; this entrypoint changes only next-version metadata.
if [ "${ADVANCE_ONLY:-0}" = 1 ]; then
	if [ "${FRESH_MAIN:-0}" = 1 ]; then
		advance_from_hosted_main
		exit 0
	fi
	stage advance-only
	resume="release-local --advance-only --version $VERSION"
	for tool in git gh jq python3 bun tar; do
		command -v "$tool" >/dev/null || die "missing tool: $tool; retry: $resume"
	done
	remote_tags="$(bounded 120 git -C "$ROOT" ls-remote --tags origin "refs/tags/v$VERSION" "refs/tags/v$VERSION^{}")" ||
		die "ADVANCE_ONLY_NOT_PUBLISHED: origin tag lookup failed; retry: $resume"
	tag_source=''; peeled_source=''
	while read -r sha ref; do
		case "$ref" in
			"refs/tags/v$VERSION") tag_source=$sha ;;
			"refs/tags/v$VERSION^{}") peeled_source=$sha ;;
		esac
	done <<<"$remote_tags"
	[ -n "$tag_source" ] || die "ADVANCE_ONLY_NOT_PUBLISHED: origin has no v$VERSION; retry: $resume"
	bounded 120 gh release view "v$VERSION" --repo "$REPO" --json tagName,isDraft,isPrerelease,assets >"$WORK/published.json" ||
		die "ADVANCE_ONLY_NOT_PUBLISHED: release v$VERSION is unavailable; retry: $resume"
	# GitHub's asset digests identify the archive attestations exactly as in the
	# public verifier. Checksums/index must exist; only archives carry attestations.
	bounded 30 python3 -c '
import json, re, sys
doc = json.load(open(sys.argv[1], encoding="utf-8"))
version = sys.argv[2]
required = ["SHA256SUMS", "release-index.json"] + [
    f"omp-kit-v{version}-{platform}.tar.gz"
    for platform in ("darwin-arm64-none", "linux-arm64-gnu", "linux-x64-gnu")]
if doc.get("tagName") != "v" + version or doc.get("isDraft") is not False or doc.get("isPrerelease") is not False:
    raise SystemExit("release is not public and stable")
assets = doc.get("assets", [])
for name in required:
    matches = [asset for asset in assets if asset.get("name") == name]
    if len(matches) != 1 or not re.fullmatch(r"sha256:[0-9a-f]{64}", matches[0].get("digest", "")):
        raise SystemExit(f"missing or ambiguous published asset digest: {name}")
    if name.endswith(".tar.gz"):
        print(matches[0]["digest"])
' "$WORK/published.json" "$VERSION" >"$WORK/published-digests" ||
		die "ADVANCE_ONLY_NOT_PUBLISHED: incomplete release assets; retry: $resume"
	while IFS= read -r digest; do
		bounded 120 gh api --hostname github.com "repos/$REPO/attestations/$digest" >"$WORK/published-attestation.json" ||
			die "ADVANCE_ONLY_NOT_PUBLISHED: no attestation for $digest; retry: $resume"
		jq -e '.attestations | type == "array" and length > 0 and any(.[]; (.bundle | type == "object" and length > 0))' \
			"$WORK/published-attestation.json" >/dev/null ||
			die "ADVANCE_ONLY_NOT_PUBLISHED: no attestation bundle for $digest; retry: $resume"
	done <"$WORK/published-digests"
	detached_advance_head=''
	if [ "${CALLER_COMMIT_NEXT_VERSION:-0}" = 1 ]; then
		branch_rc=0
		git -C "$ROOT" symbolic-ref --quiet HEAD >/dev/null || branch_rc=$?
		case "$branch_rc" in
			0) ;;
			1) detached_advance_head="$(git -C "$ROOT" rev-parse --verify 'HEAD^{commit}')" ||
				die "NEXT_VERSION_BASE_CHANGED: cannot read detached HEAD; nothing was written" ;;
			*) die "NEXT_VERSION_NOT_MAIN: cannot inspect HEAD in $ROOT" ;;
		esac
	fi
	# Detached prepare fetches the committed object for the same publication proof, without creating a tag.
	if [ -n "$detached_advance_head" ]; then
		bounded 300 git -C "$ROOT" fetch --quiet --no-tags --refmap= origin "refs/tags/v$VERSION" ||
			die "ADVANCE_ONLY_NOT_PUBLISHED: cannot fetch the published tag; retry: $resume"
		tag_ref=FETCH_HEAD
	else
		# Only now may the local tag ref change; never replace a conflicting local tag.
		bounded 300 git -C "$ROOT" fetch --quiet origin "refs/tags/v$VERSION:refs/tags/v$VERSION" ||
			die "ADVANCE_ONLY_NOT_PUBLISHED: cannot fetch the published tag; retry: $resume"
		tag_ref="v$VERSION"
	fi
	SOURCE="$(git -C "$ROOT" rev-parse --verify "$tag_ref^{commit}")" ||
		die "ADVANCE_ONLY_NOT_PUBLISHED: tag is not a commit; retry: $resume"
	[ "$SOURCE" = "${peeled_source:-$tag_source}" ] ||
		die "ADVANCE_ONLY_NOT_PUBLISHED: origin tag changed during admission; retry: $resume"
	[ -z "${OMP_KIT_RELEASE_EXPECTED_SOURCE:-}" ] || [ "$SOURCE" = "$OMP_KIT_RELEASE_EXPECTED_SOURCE" ] ||
		die "ADVANCE_ONLY_NOT_PUBLISHED: v$VERSION no longer names the verified $OMP_KIT_RELEASE_EXPECTED_SOURCE; retry: $resume"
	advance_next_version "$detached_advance_head"
	[ "$NEXT_VERSION_COMMIT_PENDING" = 0 ] || exit 3
	exit 0
fi
# RELRESUME1 (ompkit-1ra0d.191): the tag and draft already exist, so the tag and draft stages below are
# skipped and this adoption proves them instead: the remote tag must name a commit whose package.json
# states VERSION (the same version-match gate as a fresh tag), and every draft asset is downloaded and
# must equal the signed bytes (SHA256SUMS over the draft plus the checksum-stage index/archive checks).
# Attest is then re-dispatched by the unchanged stage below, followed by verify, install and next-version.
# ----------------------------------------------------------------- resume-from-draft adoption
# The :- default keeps this extracted stage slice working under the fixtures' set -u, where the flag is unset.
if [ "${RESUME_FROM_DRAFT:-0}" = 1 ]; then
stage resume
resume="release-local --resume-from-draft --version $VERSION"
[ "$(uname -s)" = Darwin ] || die "the local release runs on macOS (it verifies the darwin archive); retry: $resume"
for tool in git gh jq python3 bun curl shasum codesign spctl tar; do
	command -v "$tool" >/dev/null || die "missing tool: $tool; retry: $resume"
done
bounded 60 gh auth status --hostname github.com >/dev/null 2>&1 || die "gh is not authenticated to github.com; retry: $resume"
remote_tags="$(bounded 120 git -C "$ROOT" ls-remote --tags origin "refs/tags/v$VERSION")" || die "tag lookup failed; retry: $resume"
[ -n "$remote_tags" ] || die "origin has no tag v$VERSION, nothing to resume; retry: $resume"
bounded 300 git -C "$ROOT" fetch --quiet origin "refs/tags/v$VERSION:refs/tags/v$VERSION" ||
	die "cannot fetch the published tag v$VERSION; retry: $resume"
SOURCE="$(git -C "$ROOT" rev-parse "v$VERSION^{commit}")" || die "tag v$VERSION is not a commit; retry: $resume"
[ -z "${OMP_KIT_RELEASE_EXPECTED_SOURCE:-}" ] || [ "$SOURCE" = "$OMP_KIT_RELEASE_EXPECTED_SOURCE" ] ||
	die "draft tag v$VERSION no longer names the selected $OMP_KIT_RELEASE_EXPECTED_SOURCE"
bounded 300 git -C "$ROOT" fetch --quiet origin '+refs/heads/main:refs/remotes/origin/main' ||
	die "cannot refresh hosted main; retry: $resume"
git -C "$ROOT" merge-base --is-ancestor "$SOURCE" refs/remotes/origin/main ||
	die "NOT_QUALIFIED: source $SOURCE is not on hosted main"
sh "$ROOT/scripts/release-train.sh" version-match --version "$VERSION" --sha "$SOURCE" --repo "$ROOT" ||
	die "remote v$VERSION does not name a commit stating $VERSION; retry: $resume"
bounded 40 sh "$ROOT/scripts/release-preflight.sh" ci "$REPO" "$SOURCE" ||
	die "CI_NOT_GREEN: the draft stays unpublished; retry after CI is green on $SOURCE"
# Same read-only release listing the normal path uses for its base tag, minus the refusal: the draft for
# vVERSION exists by design, so only the latest published stable release feeds the receipt.
bounded 120 gh api --paginate --slurp "repos/$REPO/releases?per_page=100" >"$WORK/releases.json" || die "listing releases failed; retry: $resume"
cadence="$(bounded 30 sh "${OMP_KIT_RELEASE_CONTROL_SCRIPTS:-$ROOT/scripts}/release-preflight.sh" cadence "${HOTFIX_DECISION:-}" "$WORK/releases.json")" || die "$cadence"
[ -z "$cadence" ] || say "$cadence"
BASE_TAG="$(jq -er '[.[][] | select(.draft == false and .prerelease == false) | .tag_name | select(test("^v[0-9]+\\.[0-9]+\\.[0-9]+$"))] | sort_by(ltrimstr("v") | split(".") | map(tonumber)) | last' "$WORK/releases.json")" ||
	die "no published base release; retry: $resume"
SRC="$WORK/src"
mkdir -p "$SRC"
git -C "$ROOT" archive --format=tar "$SOURCE" >"$WORK/source.tar" || die "cannot archive the adopted source $SOURCE; retry: $resume"
tar -xf "$WORK/source.tar" -C "$SRC" || die "cannot export the adopted source $SOURCE; retry: $resume"
rm -f "$WORK/source.tar"
bounded 30 sh "$ROOT/scripts/release-preflight.sh" export "$SRC" "$SOURCE" ||
	die "source export preflight failed; retry: $resume"
bounded 120 gh release view "v$VERSION" --repo "$REPO" --json tagName,isDraft,assets,body >"$WORK/draft.json" ||
	die "draft readback failed; if no draft exists, rebuild with: $resume --source $SOURCE"
if [ -n "${HOTFIX_DECISION:-}" ]; then
	jq -e --arg marker "Hotfix decision: $HOTFIX_DECISION" '(.body // "") | split("\n") | index($marker) != null' "$WORK/draft.json" >/dev/null ||
		die "draft body does not record the Joshua hotfix decision $HOTFIX_DECISION; draft stays unpublished"
fi
# The gate below is a local python check through a heredoc, exactly like receipt(). The refusal stays off
# the heredoc's own command line: pysafe requires single-segment heredoc command ownership, and bounded
# would reattach the step's stdin to /dev/null and starve the heredoc into a vacuous pass.
# DRAFTRESUME1: a resume completes a partial draft instead of demanding it already be complete. The plan names
# each asset's action from the checkpointed signed bytes; a present asset that disagrees with the checkpoint
# refuses (stale bytes are never completed over), and an asset held by neither is the v0.2.200 shape and names
# a rebuild rather than pretending to resume.
# DRAFTRESUME1: refuse before any remote write when the draft's source has moved. This is the check the resume
# path skipped entirely: it runs before the candidate scan, so nothing here has compared the draft to main.
bounded 120 git -C "$ROOT" fetch --quiet origin main ||
	die "cannot fetch origin/main to check the draft source; retry: $resume"
main_tip="$(bounded 60 git -C "$ROOT" rev-parse origin/main)" ||
	die "cannot resolve origin/main to check the draft source; retry: $resume"
source_refusal="$(draft_source_check "$SOURCE" "$main_tip")" ||
	die "$source_refusal"
checkpoint="$(release_checkpoint_dir)"
# DRAFTRESUME1: a resume is the seat's own recovery, so the checkpoint's recorded source is the authority.
# OMP_KIT_RELEASE_EXPECTED_SOURCE is exported by autocut (scripts/autocut.sh:190, :235) for the cut it launched;
# letting it outrank the checkpoint would let another process change this seat's verdict, so a disagreement
# refuses naming both rather than silently preferring either.
if [ -n "${OMP_KIT_RELEASE_EXPECTED_SOURCE:-}" ]; then
	checkpoint_source="$(cat "$checkpoint/.source" 2>/dev/null || true)"
	[ "$checkpoint_source" = "$OMP_KIT_RELEASE_EXPECTED_SOURCE" ] ||
		die "OMP_KIT_RELEASE_EXPECTED_SOURCE names $OMP_KIT_RELEASE_EXPECTED_SOURCE but this checkpoint was written for ${checkpoint_source:-<no recorded source>}; a resume follows the checkpoint, never another process's variable; retry: $resume"
fi
plan="$(draft_resume_plan "$WORK/draft.json" "$checkpoint" 2>&1)" ||
	die "v$VERSION is not a resumable draft: $(printf '%s\n' "$plan" | tail -n 1); retry: $resume"
# DRAFTRESUME1 box [d] ORDERING: prove every asset the draft NAMES but this run cannot supply from its checkpoint
# is actually obtainable BEFORE the upload loop writes anything. Without this, a mixed plan - one asset uploadable
# from the checkpoint, another named by the draft but served nowhere - uploads first and refuses second, and the
# refusal's claim that nothing was written remotely would be false. Reading a served asset is not a write, so the
# refusal below is genuinely before the first remote write on this path.
pre="$WORK/preflight"
named_unheld=()
while read -r action name; do
	[ "$action" = skip ] || continue
	[ -f "$checkpoint/$name" ] && continue
	named_unheld+=("$name")
done <<<"$plan"
if [ "${#named_unheld[@]}" -gt 0 ]; then
	mkdir -p "$pre"
	for name in "${named_unheld[@]}"; do
		bounded 300 gh release download "v$VERSION" --repo "$REPO" --dir "$pre" --pattern "$name" >/dev/null 2>&1 || true
		[ -f "$pre/$name" ] || die "REBUILD_OR_ABORT $name: the draft names it but its bytes exist nowhere - not served by the draft and not held by the checkpoint at $checkpoint - so no resume can complete v$VERSION. Nothing was written remotely by this run and the tag is untouched, so the version is still re-cuttable: cut a new version instead of resuming. retry: $resume"
	done
fi
# Collect the upload list before any bounded call: bounded reattaches stdin to /dev/null, so a read loop must
# finish first or the second asset would be silently skipped.
uploads=()
while read -r action name; do
	[ "$action" = upload ] && uploads+=("$name")
done <<<"$plan"
if [ "${#uploads[@]}" -gt 0 ]; then
	# Before the first write, check the complete would-be draft. Reuse checkpoint and
	# preflight downloads as-is instead of copying multi-platform archives.
	planned="$WORK/planned-assets"
	mkdir "$planned"
	while read -r action name; do
		asset="$checkpoint/$name"
		[ -f "$asset" ] || asset="$pre/$name"
		ln -s "$asset" "$planned/$name" || die "cannot stage draft asset $name for verification"
	done <<<"$plan"
	verify_draft_assets "$planned"
fi
for name in ${uploads[@]+"${uploads[@]}"}; do
	bounded 1800 gh release upload "v$VERSION" "$checkpoint/$name" --repo "$REPO" ||
		die "draft asset upload failed for $name; the checkpoint at $checkpoint holds it; retry: $resume"
done
say "resume uploaded ${#uploads[@]} missing asset(s) from $checkpoint"
# Read the draft back after uploading: another process could publish or replace the row between the plan and
# the upload, and a resume must never continue from a row it did not just re-verify.
bounded 120 gh release view "v$VERSION" --repo "$REPO" --json tagName,isDraft,assets >"$WORK/draft.after.json" ||
	die "draft readback after upload failed; retry: $resume"
plan="$(draft_resume_plan "$WORK/draft.after.json" "$checkpoint" 2>&1)" ||
	die "v$VERSION is not a resumable draft after upload: $(printf '%s\n' "$plan" | tail -n 1); retry: $resume"
! printf '%s\n' "$plan" | grep -q -v '^skip ' ||
	die "draft still reports a non-skip action after upload; retry: $resume"
DIST="$WORK/dist"
mkdir -p "$DIST"
# DRAFTRESUME1 box [d]: a draft that NAMES an asset whose bytes exist nowhere - not served by the draft, not held
# by the checkpoint - is the v0.2.200 shape one step later: the row claims bytes nobody holds, so no resume can
# ever complete it. That is a REBUILD_OR_ABORT naming the exact asset, refused before the later upload stage and
# with the tag left exactly as it is, so the version stays re-cuttable. A read-back failure for an asset the
# checkpoint DOES hold is a transport error and says so separately, so a flaky download is never called a rebuild.
bounded 600 gh release download "v$VERSION" --repo "$REPO" --dir "$DIST" \
	--pattern SHA256SUMS --pattern release-index.json --pattern "omp-kit-v$VERSION-*.tar.gz" || true
for name in SHA256SUMS release-index.json "omp-kit-v$VERSION-darwin-arm64-none.tar.gz" "omp-kit-v$VERSION-linux-arm64-gnu.tar.gz" "omp-kit-v$VERSION-linux-x64-gnu.tar.gz"; do
	[ -f "$DIST/$name" ] && continue
	if [ -f "$checkpoint/$name" ]; then
		die "draft asset $name could not be read back from the draft although the checkpoint at $checkpoint holds it; that is a transport failure, not a rebuild; retry: $resume"
	fi
	die "REBUILD_OR_ABORT $name: the draft names it but its bytes exist nowhere - neither served by the draft nor held by the checkpoint at $checkpoint - so no resume can complete v$VERSION. Nothing was written remotely and the tag is untouched, so the version is still re-cuttable: cut a new version instead of resuming. retry: $resume"
done
verify_draft_assets "$DIST"
DARWIN="omp-kit-v$VERSION-darwin-arm64-none.tar.gz"
NOTARY_ID=''
say "resumed v$VERSION from its draft: tag -> $SOURCE, draft assets verify as the signed bytes"
fi
# VERSIONSRC1 (ompkit-fp72.135.1.14): the tagged source must state the
# release version in package.json; a mismatch refuses the tag, never a
# silent mislabel.
sh "$ROOT/scripts/release-train.sh" version-match --version "$VERSION" --sha "$SOURCE" --repo "$ROOT" || die "package.json version does not match v$VERSION at $SOURCE; refusing tag"
# A resume adopts the existing tag and draft above and rejoins at attest; never re-tag.
if [ "${RESUME_FROM_DRAFT:-0}" = 0 ]; then
# ----------------------------------------------------------------------------------------------------- 5. tag
stage tag
if [ "${RESUME_FROM_TAG:-0}" = 0 ]; then
	remote_tags="$(bounded 120 git -C "$ROOT" ls-remote --tags origin "refs/tags/v$VERSION")" || die "tag lookup failed"
	[ -z "$remote_tags" ] || die "tag v$VERSION appeared during the build; never re-tagged"
fi
bounded 40 sh "$ROOT/scripts/release-preflight.sh" ci "$REPO" "$SOURCE" ||
	die "CI_NOT_GREEN: CI changed while preparing $SOURCE; refusing tag"
floor_gate || die "release cadence, product bead floor or published base changed; refusing tag"
if [ "${RESUME_FROM_TAG:-0}" = 0 ]; then
# This transport includes every unchanged local pre-push hook, not just the network.
# Allow the installed hook chain to read hosted qualification and verify transport.
# The selected pre-push fixture alone
# took 119s, so the old 120s transport cap could not contain the mandatory work.
PUSH_STARTED=$(date +%s)
bounded 900 git -C "$ROOT" -c push.followTags=false push --porcelain origin "$SOURCE:refs/tags/v$VERSION" || die "tag push failed"
TAG_PUSH_SECONDS=$(( $(date +%s) - PUSH_STARTED ))
fi
verify_release_tag
bounded 300 git -C "$ROOT" fetch --quiet origin "tag" "v$VERSION" ||
	die "tag published but local launch-check tag fetch failed"
if [ "${RESUME_FROM_TAG:-0}" = 1 ]; then say "adopted v$VERSION -> $SOURCE (existing tag unchanged)"
else say "tagged v$VERSION -> $SOURCE"; fi
# --------------------------------------------------------------------------------------------------- 6. draft
stage draft
substep draft.create-and-upload
if [ -n "${HOTFIX_DECISION:-}" ]; then
	printf '\n\nHotfix decision: %s\n' "$HOTFIX_DECISION" >>"$WORK/release-notes.md"
fi
if [ -n "$EMERGENCY_MARKER" ]; then
	printf '\n\n%s\n' "$EMERGENCY_MARKER" >>"$WORK/release-notes.md"
fi
# DRAFTRESUME1: Release-Source binds the draft; a second draft is refused before the checkpoint copies DIST (rows from
# WORK/releases.json are authoritative, so a refusal never overwrites the existing draft's resumable bytes).
printf '\n\nRelease-Source: %s\n' "$SOURCE" >>"$WORK/release-notes.md"
draft_rows=0
if [ -s "$WORK/releases.json" ]; then
	draft_rows="$(jq -r --arg t "v$VERSION" '[.[][] | select(.tag_name == $t and .draft == true)] | length' "$WORK/releases.json" 2>/dev/null)" || draft_rows=0
fi
[ "${draft_rows:-0}" -gt 0 ] &&
	die "DRAFT_EXISTS: v$VERSION already has a draft; resume it with release-local --resume-from-draft --version $VERSION (no --source) instead of creating a second one"
checkpoint="$(release_checkpoint_write)" ||
	die "cannot checkpoint the signed bytes at $(release_checkpoint_dir); refusing to create a draft that could not be resumed"
say "checkpointed the signed bytes at $checkpoint"
bounded 600 gh release create "v$VERSION" --repo "$REPO" --verify-tag --draft --title "v$VERSION" \
	--notes-file "$WORK/release-notes.md" ||
	die "draft creation failed (tag v$VERSION exists); if no draft exists, retry: release-local --resume-from-draft --version $VERSION --source $SOURCE; otherwise resume without --source"
# DRAFTRESUME1: upload one asset per call. A single call carrying all five either lands them all or leaves a
# partial draft whose failure names no asset; per-asset upload names the exact asset that failed and leaves the
# rest in place, which the resume path then completes from the checkpoint.
for file in "$DIST"/*; do
	name="$(basename "$file")"
	bounded 1800 gh release upload "v$VERSION" "$file" --repo "$REPO" ||
		die "draft asset upload failed for $name; the checkpoint at $checkpoint holds the signed bytes; retry: release-local --resume-from-draft --version $VERSION --source $SOURCE"
done
substep draft.digest-readback
bounded 120 gh release view "v$VERSION" --repo "$REPO" --json isDraft,assets >"$WORK/draft.json" || die "draft readback failed"
[ "$(jq -r .isDraft "$WORK/draft.json")" = true ] || die "v$VERSION is not a draft"
for file in "$DIST"/*; do
	name="$(basename "$file")"
	[ "$(jq -r --arg n "$name" '.assets[] | select(.name == $n) | .digest' "$WORK/draft.json")" = "sha256:$(sha_of "$file")" ] ||
		die "draft asset $name is not the local bytes"
done
say "draft v$VERSION holds $(jq -r '[.assets[].name] | join(" ")' "$WORK/draft.json")"
substep ''
fi
# -------------------------------------------------------------------------------------------------- 7. attest
floor_gate || die "release cadence, product bead floor or published base changed; draft stays unpublished"
if [ -n "$EMERGENCY_MARKER" ]; then
	bounded 120 gh release view "v$VERSION" --repo "$REPO" --json body >"$WORK/draft-body.json" || die "draft body readback failed; draft stays unpublished"
	sh "${OMP_KIT_RELEASE_CONTROL_SCRIPTS:-$ROOT/scripts}/release-preflight.sh" emergency_draft "$FLOOR_OUT" "$WORK/draft-body.json" ||
		die "the draft no longer records its emergency permit; draft stays unpublished"
fi
stage attest
dispatched_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
substep attest.dispatch
bounded 120 gh workflow run release.yml --repo "$REPO" --ref "v$VERSION" \
	-f version="$VERSION" -f mode=local-attest -f base_tag="$BASE_TAG" ||
	die "dispatching release.yml (mode=local-attest) failed; is the workflow enabled?"
substep attest.run-discovery
RUN_ID=''
for _ in $(seq 1 30); do
	RUN_ID="$(bounded 60 gh run list --repo "$REPO" --workflow release.yml --event workflow_dispatch --limit 20 \
		--json databaseId,displayTitle,createdAt --jq "[.[] | select(.createdAt >= \"$dispatched_at\" and (.displayTitle | startswith(\"attest-local $VERSION \")))] | .[0].databaseId // \"\"")" || RUN_ID=''
	[ -z "$RUN_ID" ] || break
	sleep 5
done
[ -n "$RUN_ID" ] || die "the attest-local run did not appear"
say "attest-local run https://github.com/$REPO/actions/runs/$RUN_ID"
substep attest.run-completion
deadline=$(( $(date +%s) + 1800 ))
while :; do
	# Job outcome, not the whole workflow: post-publish long-test dispatch is advisory.
	# shellcheck disable=SC2016 # jq variables, not shell expansions
	state="$(bounded 60 gh run view "$RUN_ID" --repo "$REPO" --json headBranch,headSha,status,conclusion,jobs |
		jq -er --arg tag "v$VERSION" --arg source "$SOURCE" '
			[.jobs[] | select(.name == "attest-local")] as $jobs |
			if .headBranch != $tag or .headSha != $source then "completed wrong publication source"
			elif ($jobs | length) == 1 and $jobs[0].status == "completed" then
				if $jobs[0].conclusion == "success" and ($jobs[0].databaseId | type) == "number" then
					"published \($jobs[0].databaseId)"
				else "completed \($jobs[0].conclusion)" end
			elif .status == "completed" then "completed without an authoritative attest-local job"
			else .status end')" || state='unknown'
	case "$state" in
		"published "*) ATTEST_JOB_ID="${state#published }"; break ;;
		completed*) bounded 5 gh run view "$RUN_ID" --repo "$REPO" --log-failed >&2 || true
			die "attest-local run $RUN_ID ended: $state (draft v$VERSION kept; fix and redispatch, never re-tag)" ;;
	esac
	[ "$(date +%s)" -lt "$deadline" ] || die "attest-local run $RUN_ID still '$state' after 30 min"
	sleep 3
done
substep attest.log-download
# The existing bounded readback also captures the optional hosted publication timestamp; both misses are ignored.
# shellcheck disable=SC2016 # single-quoted script expands its own positional args
bounded 5 sh -c '
	gh run view "$1" --repo "$2" --job "$3" --log >"$4" 2>/dev/null || true
	gh release view "v$5" --repo "$2" --json tagName,isDraft,publishedAt >"$6" 2>/dev/null || true
' sh "$RUN_ID" "$REPO" "$ATTEST_JOB_ID" "$WORK/attest.log" "$VERSION" "$WORK/publication.json" || true
grep -E 'CONSUMER_VERIFY=|PUBLISHED ' "$WORK/attest.log" | sed 's/^.*\(CONSUMER_VERIFY=\|PUBLISHED \)/\1/' || true
substep ''
# RELEASERECORD1: the common post-attest publication seam. The durable row is appended before verification,
# activation, advance or wake can fail; the Board sender is detached and a record failure is reported separately.
record_rc=0
record_route="${OMP_KIT_RELEASE_ROUTE:-}"
case "$record_route" in
	autocut|direct|copied) ;;
	*) if [ -n "${OMP_KIT_RELEASE_LOCAL_COPIED:-}" ]; then record_route=copied; else record_route=direct; fi ;;
esac
record_actor="${OMP_KIT_RELEASE_ACTOR:-${AGENT_NAME:-unknown}}"; [[ "$record_actor" =~ ^[A-Za-z][A-Za-z0-9-]{0,31}$ ]] || record_actor=unknown
record_controller=''; if [ -f "${BASH_SOURCE[0]:-}" ]; then record_controller="$(shasum -a 256 "${BASH_SOURCE[0]}" 2>/dev/null | awk '{print $1}')" || record_controller=''; fi; [[ "$record_controller" =~ ^[0-9a-f]{64}$ ]] || record_controller=unknown
record_published_at=''
record_release_view=''
[ ! -f "$WORK/publication.json" ] || record_release_view=$(cat "$WORK/publication.json" 2>/dev/null || true)
if printf '%s' "$record_release_view" | jq -e --arg tag "v$VERSION" '.tagName == $tag and .isDraft == false and (.publishedAt | type) == "string" and (.publishedAt | fromdateiso8601) > 0' >/dev/null 2>&1; then record_published_at=$(printf '%s' "$record_release_view" | jq -r .publishedAt); fi
record_root="${ROOT:-}"; record_log=''
if [ -n "$record_root" ]; then record_log=$(git -C "$record_root" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true); if [ -n "$record_log" ]; then record_log="$record_log/omp-kit/autocut.log"; else record_log="$record_root/.git/omp-kit/autocut.log"; fi; fi
record_payload=$(jq -cn --arg repo "$REPO" --arg version "$VERSION" --arg source "$SOURCE" --arg actor "$record_actor" --arg route "$record_route" --arg controller "$record_controller" --arg cut_start "${CUT_STARTED_AT:-}" --arg published "$record_published_at" \
	'{repo:$repo, version:$version, source:$source, actor:$actor, route:$route, controller_sha256:$controller, cut_start:$cut_start, published_at:($published | if . == "" then null else . end)}') || record_payload=''
if [ -n "$record_root" ]; then
	if [ -n "$record_payload" ]; then OMP_KIT_RELEASE_RECORD_JSON="$record_payload" bounded 5 python3 -B "$record_root/scripts/release-verdict-start.py" --release-publish-record "$record_root" "$record_log" || record_rc=$?; else record_rc=2; fi
	[ "$record_rc" = 0 ] || printf 'release-local: PUBLISH_RECORD_FAILED: helper exited %s (publish outcome unchanged)\n' "$record_rc" >&2
fi
# -------------------------------------------------------------------------------------------------- 8. verify
stage verify
PUB="$WORK/public"
mkdir "$PUB"
URL="https://github.com/$REPO/releases/tag/v$VERSION"
# One bounded curl owns every transfer, so cancellation still kills the whole
# download set. --fail-early prevents a later success from masking an HTTP or
# transport failure; per-operation write-out identifies the failing asset.
substep verify.public-downloads
download_args=(--parallel --parallel-max 5 --fail-early)
public_names=(SHA256SUMS release-index.json "$DARWIN" "omp-kit-v$VERSION-linux-arm64-gnu.tar.gz" "omp-kit-v$VERSION-linux-x64-gnu.tar.gz")
# Old tagged workflows can still be resumed. A tag containing the new attach
# step must have all three siblings; missing public bytes cannot fall back.
if [ -n "${SRC:-}" ] && grep -qF -- '--attach-draft-siblings' "$SRC/.github/workflows/release.yml"; then
	for platform in "${SHIP[@]}"; do public_names+=("omp-kit-v$VERSION-$platform.tar.gz.sigstore.json"); done
fi
for name in "${public_names[@]}"; do
	[ "${#download_args[@]}" -eq 4 ] || download_args+=(--next)
	# --retry-all-errors: curl's plain --retry covers 28/429/5xx but not a truncated or reset transfer
	# (curl 56), and 0.2.215's autocut verify died on exactly that after the release was already published
	# and installed (19:31Z, 2026-12-17). A transient receive failure must not fail a release that is fine.
	download_args+=(-fsSL --retry 3 --retry-all-errors --retry-delay 1 -o "$PUB/$name" --write-out "$name"$'\t''%{time_total}'$'\t''%{exitcode}\n'
		"https://github.com/$REPO/releases/download/v$VERSION/$name")
done
download_rc=0
bounded 600 curl "${download_args[@]}" >"$WORK/public-downloads.tsv" || download_rc=$?
while IFS=$'\t' read -r name seconds result; do
	say "public download $name took ${seconds}s (curl $result)"
	[ "$result" = 0 ] || die "public download of $name failed (curl $result)"
done <"$WORK/public-downloads.tsv"
[ "$download_rc" -eq 0 ] || die "public downloads failed (curl $download_rc; see per-asset results above)"
substep verify.public-bytes-and-checksums
for file in "$DIST"/*; do
	name="$(basename "$file")"
	cmp -s "$PUB/$name" "$file" || die "public $name differs from the locally signed bytes"
done
(cd "$PUB" && shasum -a 256 -c SHA256SUMS) || die "public SHA256SUMS check failed"
substep verify.archive-chains
# The three fetch -> embedded consumer-verifier chains share no mutable files.
# The helper owns bounded process groups, joins every result, and fails closed
# on any chain failure. Checksums above and Gatekeeper below remain serial fences.
bundle_check=
if grep -qF -- '--attach-draft-siblings' "$SRC/.github/workflows/release.yml"; then bundle_check=required; fi
bounded 330 python3 "$ROOT/scripts/release-public-verify.py" --public "$PUB" --source "$SRC" \
	--version "$VERSION" --repo "$REPO" ${bundle_check:+--verify-siblings} "${SHIP[@]}" || die "public archive verification failed"
substep verify.gatekeeper
mkdir "$PUB/x"
tar -xf "$PUB/$DARWIN" -C "$PUB/x" bin/omp-kit
codesign --verify --strict "$PUB/x/bin/omp-kit" || die "public darwin binary signature does not verify"
# A bare Mach-O is not an app to `--type execute`; this is devid_release.py check_signature's assessment.
spctl --assess --type open --context context:primary-signature -vv "$PUB/x/bin/omp-kit" 2>&1 | tee "$WORK/spctl.txt"
grep -q 'source=Notarized Developer ID' "$WORK/spctl.txt" || die "Gatekeeper does not report Notarized Developer ID"
substep ''
RELEASED_AT=$(date +%s)
if [ "${CALLER_COMMIT_NEXT_VERSION:-0}" = 1 ]; then
	ADVANCE_PENDING=1
elif [ "${OMP_KIT_RELEASE_DEFER_ADVANCE:-0}" = 0 ]; then
	# NEXTVER1 (ompkit-2rlnr): the publish receipt for the advance, read back from hosted main by the advance run itself
	# (NEXT_VERSION_ON_MAIN). A zero exit without that line is reported unconfirmed, never as an advance on main.
	advance_receipt() {
		local rc=$1 path
		[ -n "${RECEIPT_DIR:-}" ] || KITLIB_TMP_AUTO_CLEANUP=0 kitlib_tmp RECEIPT_DIR release-receipt || return 0
		path="$RECEIPT_DIR/release-local-v$VERSION-advance.json"
		python3 - "$WORK/advance.log" "$path" "$VERSION" "$SOURCE" "$rc" "$INSTALLED" <<'PY'
import json, re, sys, time
log, out, version, source, rc, installed = sys.argv[1:]
lines = open(log, encoding="utf-8", errors="replace").read().splitlines()
landed = [m for m in (re.match(r"NEXT_VERSION_ON_MAIN: v(\S+) next=(\S+) sha=([0-9a-f]{40})$", l) for l in lines) if m]
codes = [m.group(1) for m in (re.search(r"refused: .*?\b((?:NEXT_VERSION|ADVANCE_ONLY)_[A-Z_]+)\b", l) for l in lines) if m]
failure = None if int(rc) == 0 and landed else (codes[-1] if codes else ("ADVANCE_UNCONFIRMED" if int(rc) == 0 else "ADVANCE_FAILED"))
doc = {"schema_version": 1, "phase": "advance", "version": version, "source_sha": source,
       "advanced": bool(landed) and int(rc) == 0, "advance_rc": int(rc),
       "next_version": landed[-1].group(2) if landed else None, "advance_sha": landed[-1].group(3) if landed else None,
       "failure_code": failure, "installed": installed == "1", "finished_at": int(time.time())}
open(out, "w", encoding="utf-8").write(json.dumps(doc, indent=2, sort_keys=True) + "\n")
PY
		printf 'release-local: ADVANCE_RECEIPT: %s\n' "$path" >&2
	}
	finish_advance() {
		local rc=0
		wait "$ADVANCE_PID" || rc=$?
		cat "$WORK/advance.log" >&2
		if [ "$rc" = 0 ]; then
			printf 'release-local: ADVANCE_OK: v%s next-version metadata is on hosted main; qualification follows normal post-land checks\n' "$VERSION" >&2
		else
			printf 'release-local: ADVANCE_FAILED: v%s (rc %s); retry: release-local --advance-only --fresh-main --version %s\n' "$VERSION" "$rc" "$VERSION" >&2
		fi
		advance_receipt "$rc"
	}
	OMP_KIT_RELEASE_EXPECTED_SOURCE="$SOURCE" TMPDIR="$WORK" \
		python3 -B "$ROOT/scripts/pysafe.py" run --timeout 3600 -- \
		/bin/bash "${BASH_SOURCE[0]}" --advance-only --fresh-main --version "$VERSION" >"$WORK/advance.log" 2>&1 &
	ADVANCE_PID=$!
	kitlib_tmp_atexit finish_advance
fi
if [ "$INSTALL" = 1 ]; then install_release; fi
if [ "${CALLER_COMMIT_NEXT_VERSION:-0}" = 1 ]; then
	advance_next_version
	if [ "$NEXT_VERSION_COMMIT_PENDING" = 1 ]; then
		if [ "$INSTALLED" = 1 ]; then receipt installed-pending-next-version-commit "$URL" "$RUN_ID"
		else receipt released-pending-next-version-commit "$URL" "$RUN_ID"; fi
		exit 3
	fi
fi
if [ "$INSTALLED" = 1 ]; then
	receipt installed "$URL" "$RUN_ID"
else
	receipt released "$URL" "$RUN_ID"
	if [ "$WAKE_INSTALLER" = 1 ]; then
		# The public readback above is the producer; launchd starts the existing consumer, never another installer.
		wake=$(bounded 5 bun -e '
			const [module, home, prefix, receiptPath, repo, version, source] = process.argv.slice(1);
			const { wakePublishedKitUpdate } = await import(module);
			console.log(wakePublishedKitUpdate({ home, prefix, receiptPath, repo, version, source }));
		' -- "$SRC/src/service.ts" "$HOME" "$INSTALL_PREFIX" "$RECEIPT_DIR/release-local-v$VERSION-released.json" \
			"$REPO" "$VERSION" "$SOURCE") || wake=WAKE_UNAVAILABLE
		printf 'release-local: INSTALLER_WAKE=%s (periodic fallback remains enabled where configured)\n' "$wake" >&2
	fi
fi

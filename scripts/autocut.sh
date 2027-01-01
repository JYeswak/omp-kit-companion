#!/bin/sh
# autocut.sh -- AUTOCUT1 (ompkit-2uubn; J-2026-11-01-05 "saving and releases should be BORING").
#
# A release is a scheduled read of verdicts already produced as work lands:
#   plan  pick the newest first-parent origin/main commit since the latest published release whose package.json
#         version is newer than that release and untagged, and whose exact commit passed hosted qualification.
#   run   plan; when a candidate exists and the floor has passed (--floor-hours since the latest release, default
#         12, J-2026-10-29-13) or --now is given, cut it with release-local.sh --version V --source SHA, then
#         install it (gh release download + omp-kit update --apply) and read the version back. After public
#         verification the next-version advance runs independently. --dry-run skips both.
#         A kept draft is finished first (AUTOCUTRESUME1, ompkit-sx22n): a draft GitHub release whose tag vX.Y.Z is
#         newer than the latest published release and points at an origin/main commit is resumed with
#         release-local.sh --resume-from-draft --version X.Y.Z, then installed and advanced like a fresh cut. One
#         resume per draft per hour, read from the decision log's last RESUMING row; --dry-run never resumes.
#         A published release newer than the installed kit with no newer candidate is installed next
#         (AUTOCUTPUBLISHED1, ompkit-2hvrj): a cut that published and then failed its post-publish verify
#         (the v0.2.215 curl 56) still gets installed on the next tick instead of staying Latest-uninstalled.
# The cut names an exact sha, so pushes landing during a cut never change what is released: nothing is frozen.
# Decisions are JSON lines in <git-dir>/omp-kit/autocut.log; the advance outcome is also printed on stderr.
#
# Usage: autocut.sh plan|run [--repo DIR] [--dry-run] [--now] [--floor-hours N] [--max-candidates N] [--hotfix-decision J-YYYY-MM-DD-NN]
# Test seams: AUTOCUT_RELEASES_JSON (file with `gh api .../releases` output), AUTOCUT_RELEASE_LOCAL (release
# command), AUTOCUT_INSTALL (install command, called as: INSTALL VERSION), AUTOCUT_NO_FETCH=1, AUTOCUT_ADVANCE
# (the advance worker command), AUTOCUT_QUALIFY (release-verdict starter command, called with SHA).
# Exit: 0 decided (CUT done, WAIT, or dry-run done), 2 usage, 4 refused or failed (named on stderr).
set -u

die() { printf 'autocut: %s\n' "$1" >&2; exit "${2:-4}"; }
mode=${1:-}
case "$mode" in plan|run) shift ;; *) die "usage: autocut.sh plan|run [--repo DIR] [--dry-run] [--now] [--floor-hours N] [--max-candidates N] [--hotfix-decision J-YYYY-MM-DD-NN]" 2 ;; esac
scripts=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
ROOT=$(dirname -- "$scripts")
# AUTOCUTENTRY1 (ompkit-upgradeloop-qum98.19.12): an installed release runs only from its verified
# closure. Development checkouts keep their fixture path; a copied script, tampered/unverified
# member or unsafe proof refuses here, before any git, log, verdict or dispatch effect.
verify_autocut_closure() {
	_phys=$(python3 -B -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$0" 2>/dev/null) || die "cannot resolve autocut entry"
	_root=$(dirname -- "$(dirname -- "$_phys")")
	if [ -f "$_root/release-manifest.json" ]; then
		[ -f "$_root/scripts/autocut-entry.sh" ] || die "installed closure lacks scripts/autocut-entry.sh (UNVERIFIED_MEMBER)" 4
		sh "$_root/scripts/autocut-entry.sh" verify-only "$_phys" || exit 4
	elif [ "${OMP_KIT_AUTOCUT_DEV:-0}" = 1 ] && [ -e "$_root/.git" ] && [ -f "$_root/scripts/package-release.ts" ] && [ -f "$_root/src/cli.ts" ]; then
		:
	else
		die "autocut refuses to run outside a verified installed release closure (COPIED_MEMBER)" 4
	fi
}
verify_autocut_closure
dry_run=0 now=0 floor_hours=12 max_candidates=20 hotfix=''
while [ $# -gt 0 ]; do
	case "$1" in
		--repo) ROOT=$(CDPATH='' cd -- "${2:?}" && pwd -P) || die "no repo ${2:-}" 2; shift 2 ;;
		--dry-run) dry_run=1; shift ;;
		--now) now=1; shift ;;
		--floor-hours) floor_hours=${2:?}; shift 2 ;;
		--max-candidates) max_candidates=${2:?}; shift 2 ;;
		--hotfix-decision)
			sh "$scripts/release-preflight.sh" hotfix_decision "${2:-}" || exit 2
			hotfix=$2; shift 2 ;;
		*) die "unknown argument $1" 2 ;;
	esac
done
case "$floor_hours$max_candidates" in *[!0-9]*) die "--floor-hours and --max-candidates take whole numbers" 2 ;; esac
REPO_SLUG=${OMP_KIT_REPO:-JYeswak/omp-kit-companion}
git_dir=$(git -C "$ROOT" rev-parse --absolute-git-dir) || die "$ROOT is not a git repository"
log="$git_dir/omp-kit/autocut.log"
mkdir -p "${log%/*}" || die "cannot create ${log%/*}"
# shellcheck source=scripts/kitlib-tmp.sh
. "$scripts/kitlib-tmp.sh"
kitlib_tmp WORK autocut || die "cannot create owned scratch"   # kitlib owns the EXIT/HUP/INT/TERM traps and removes it

run_bounded() (
	cd "$scripts" || exit 1
	exec python3 -B pysafe.py run "$@"
)

# AUTOCUTPAGE1: hand the exact appended row to the detached release Board pager. Only the
# fork+setsid acknowledgement is waited for; the bounded worker owns the 2 s Board call.
page_decision() { # ROW
	OMP_KIT_AUTOCUT_PAGE_ROW=$1
	export OMP_KIT_AUTOCUT_PAGE_ROW
	run_bounded --timeout 2 -- python3 -B "$scripts/release-verdict-start.py" \
		--autocut-page "$ROOT" "$log" >/dev/null 2>&1 || :
	unset OMP_KIT_AUTOCUT_PAGE_ROW
}

# AUTOCUTSTALL1: one per-run claim and one origin/main source/version fingerprint for both
# detectors; a disposable watchdog pages if a live run is still active after one cycle.
run_pid=$$
run_start=$(ps -p "$run_pid" -o lstart= 2>/dev/null | tr '\n' ' ' | tr -s ' ' | sed 's/^ //; s/ $//')
run_key=$(printf '%s|%s' "$run_pid" "$run_start" | shasum -a 256 | awk '{print $1}')
stall_root="$git_dir/omp-kit/autocut-stall"
stall_claims="$stall_root/claims"
mkdir -p "$stall_claims" 2>/dev/null || :
stage=startup last_candidate=''
main=$(git -C "$ROOT" rev-parse -q --verify 'refs/remotes/origin/main^{commit}' 2>/dev/null) || main=''
origin_version() { # SHA -> version or explicit unknown
	[ -n "${1:-}" ] || { printf 'unknown'; return 0; }
	v=$(git -C "$ROOT" show "$1:package.json" 2>/dev/null | jq -r '.version // empty' 2>/dev/null) || v=
	case "$v" in ''|null) v=unknown ;; esac
	printf '%s' "$v"
}
main_version=$(origin_version "$main")
run_state="$stall_root/run.$run_key.state"
state_update() {
	if printf '%s\t%s\t%s\t%s\t%s\n' "${stage:-startup}" "${last_candidate:-}" "${main:-}" "${main_version:-}" "${base_tag:-}" > "$run_state.tmp.$$" 2>/dev/null; then
		mv "$run_state.tmp.$$" "$run_state" 2>/dev/null || :
	fi
}
stall_observe() { # REASON
	[ "$mode" = run ] && [ "$dry_run" = 0 ] || return 0
	[ -n "${run_key:-}" ] || return 0
	mkdir -p "$stall_claims" 2>/dev/null || :
	mkdir "$stall_claims/$run_key.claim" 2>/dev/null || return 0
	decide STALLED "$1" "${main:-unknown}" "${main_version:-unknown}"
}
if [ "$mode" = run ] && [ "$dry_run" = 0 ]; then
	state_update
	if [ -n "$run_start" ]; then
		watch_cycle=${AUTOCUT_WATCH_CYCLE_S:-3600}
		run_bounded --timeout 2 -- python3 -B "$scripts/release-verdict-start.py" \
			--autocut-stall-watch "$ROOT" "$log" "$run_state" "$stall_claims" "$run_key" "$run_pid" "$run_start" "$watch_cycle" >/dev/null 2>&1 || :
	fi
fi

# LANDORWAIT1: a bot-created next-version advance PR used to wait for a human forever.
# Land a clean one; wait only when it conflicts, is off-main, or the repository is absent.
advance_land_pr() { # URL VERSION SOURCE -- 0 landed, 3 wait (reason on stderr)
	url=$1 version=$2 source=$3
	git -C "$ROOT" fetch -q origin '+refs/heads/main:refs/remotes/origin/main' || { printf 'advance PR %s: fetch main failed\n' "$url" >&2; return 3; }
	pr_number=$(printf '%s' "$url" | sed 's#.*/##')
	case "$pr_number" in ''|*[!0-9]*) printf 'advance PR %s: no pull request number\n' "$url" >&2; return 3 ;; esac
	git -C "$ROOT" fetch -q origin "refs/pull/$pr_number/head:refs/remotes/origin/advance-pr" 2>/dev/null || { printf 'advance PR %s: cannot fetch the pull request head\n' "$url" >&2; return 3; }
	candidate=$(git -C "$ROOT" rev-parse -q --verify 'refs/remotes/origin/advance-pr^{commit}') || { printf 'advance PR %s: no candidate commit\n' "$url" >&2; return 3; }
	main_tip=$(git -C "$ROOT" rev-parse -q --verify 'refs/remotes/origin/main^{commit}') || return 3
	if [ "$(git -C "$ROOT" rev-parse "$candidate^" 2>/dev/null)" != "$main_tip" ]; then
		printf 'advance PR %s: candidate parent is not the current main; waiting for review\n' "$url" >&2
		return 3
	fi
	changes=$(git -C "$ROOT" diff --name-only "$candidate^" "$candidate") || return 3
	for path in $changes; do
		case "$path" in
			package.json|packages/*/package.json|changelog.d/*|docs/releases/*|README.md) ;;
			*) printf 'advance PR %s: unexpected path %s; waiting for review\n' "$url" "$path" >&2; return 3 ;;
		esac
	done
	diffsha=$(git -C "$ROOT" diff "$candidate^" "$candidate" -- | shasum -a 256 | awk '{print $1}')
	kit=$(command -v omp-kit 2>/dev/null) || kit="$HOME/.local/bin/omp-kit"
	AGENT_NAME="${AGENT_NAME:-omp-kit-autocut}" "$kit" land --exact-parent "$candidate" --queue --approved-diff "$diffsha" --apply --yes >&2 || {
		printf 'advance PR %s: land refused; waiting for review\n' "$url" >&2
		return 3
	}
	printf 'landed advance PR %s as %s for v%s (%s)\n' "$url" "$candidate" "$version" "$source" >&2
	return 0
}

# AUTOCUTPUBLISHED1 (ompkit-2hvrj): one install implementation for a freshly cut release and for a
# published-but-uninstalled release (a cut that published and then failed its post-publish verify).
# Sets the globals version/source_sha/installed; a refusal decides FAILED and exits 4.
install_release() { # VERSION SOURCE
	version=$1
	source_sha=$2
	install_cmd=${AUTOCUT_INSTALL:-}
	if [ -z "$install_cmd" ]; then
		assets="$HOME/.local/opt/omp-kit/update-assets/$version"
		mkdir -p "$assets" || die "cannot create $assets"
		gh release download "v$version" --repo "$REPO_SLUG" --dir "$assets" --clobber \
			--pattern release-index.json --pattern SHA256SUMS --pattern "omp-kit-v$version-darwin-arm64-none.tar.gz" >&2 || die "downloading v$version assets failed"
		(cd "$assets" && shasum -a 256 -c SHA256SUMS --ignore-missing >&2) || die "v$version assets do not match SHA256SUMS"
		# AUTOCUTINSTALL1 (ompkit-2uubn): the envelope is captured, not sent to stderr. omp-kit update exits 1 with ok:false when its
		# manifest section has findings (a service that needs operator config, a RULE_COLLISION on an edited managed rule, hooks of
		# one repo) even though the release is installed and every judge passed: the 0.2.146 install did exactly that. That is an
		# installed release with findings, never a refused install, so the run does not die on the exit code alone.
		update_json="$WORK/update.json"
		update_rc=0
		omp-kit update --apply --yes --version "$version" --index "$assets/release-index.json" \
			--archive "$assets/omp-kit-v$version-darwin-arm64-none.tar.gz" --json >"$update_json" 2>"$WORK/update.err" || update_rc=$?
		cat "$WORK/update.err" >&2
		# AUTOCUTEVIDENCE1 (ompkit-2uubn): the 0.2.148 install ended exit 1 with an envelope neither accepted branch below recognized, the run died, and the
		# envelope went with its scratch, so the cause of the refusal could not be read afterwards. Keep both beside the decision log.
		cp "$update_json" "$git_dir/omp-kit/autocut-update-$version.json" || printf 'autocut: could not keep the update envelope\n' >&2
		cp "$WORK/update.err" "$git_dir/omp-kit/autocut-update-$version.err" || printf 'autocut: could not keep the update stderr\n' >&2
		installed=$(omp-kit --version | awk '{print $2}')
		if [ "$update_rc" != 0 ]; then
			if [ "$installed" = "$version" ] && jq -e --arg v "$version" \
				'.data.action == "UPDATED" and .data.active_version == $v and .data.matcher == "PASS" and .data.live == "PASS" and .data.postcheck == "PASS"' "$update_json" >/dev/null 2>&1; then
				findings=$(jq -r '[.errors[]? | (.code + " " + (.message | .[0:90]))] | .[0:6] | join("; ")' "$update_json" 2>/dev/null) || findings=
				decide INSTALLED_WITH_FINDINGS "omp-kit update exited $update_rc with v$version active and matcher, live and postcheck PASS; manifest findings: ${findings:-unreadable}" "$source_sha" "$version"
			elif [ "$installed" = "$version" ] && jq -e --arg v "$version" '
				.data.action == "PARTIAL" and .data.active_version == $v and .data.matcher == "PASS" and .data.live == "PASS"
				and ((.data.receipt_id // "") | test("^[0-9a-f-]{36}$"))
				and ((.data.postcheck_detail.failed_stages // []) | length) == 0
				and ((.data.postcheck_detail.failures // []) | length) > 0
				and all(.data.postcheck_detail.failures[]; (type == "string") and startswith("Operator file changed during isolated test: ~/.local/state/omp-kit/"))' "$update_json" >/dev/null 2>&1; then
				# AUTOCUTRECONCILE1 (ompkit-2uubn, ompkit-3isy): the 0.2.147 install ended PARTIAL with matcher and live PASS, no failed stage,
				# and three failures that were all fleet processes writing their own state under the kit state root during the 217 s
				# postcheck. The files installed are the release's; reconcile verifies the postimages, links the plugin and marks the
				# receipt RECONCILED. Any other failure (a failed stage, a path outside the state root, a missing receipt) still dies.
				receipt=$(jq -r '.data.receipt_id' "$update_json")
				decide RECONCILING "omp-kit update left receipt $receipt PARTIAL: every postcheck failure is a fleet write under the kit state root; reconciling it" "$source_sha" "$version" >/dev/null
				reconcile_rc=0
				omp-kit update --reconcile "$receipt" --yes --json >"$WORK/reconcile.json" 2>"$WORK/reconcile.err" || reconcile_rc=$?
				cat "$WORK/reconcile.err" >&2
				[ "$reconcile_rc" = 0 ] || die "omp-kit update --reconcile $receipt refused (exit $reconcile_rc)"
				installed=$(omp-kit --version | awk '{print $2}')
				decide INSTALLED_RECONCILED "v$version installed; receipt $receipt reconciled after fleet-write postcheck findings" "$source_sha" "$version"
			else
				refused=$(jq -r '"action=\(.data.action // "?") overall=\(.data.overall // "?") postcheck=\(.data.postcheck // "?") failures=\((.data.postcheck_detail.failures // []) | .[0:3] | join(" | ")) errors=\([.errors[]?.code] | join(","))"' "$update_json" 2>/dev/null) || refused="envelope unreadable"
				decide FAILED "omp-kit update --apply refused v$version (exit $update_rc; installed reads '$installed'; $refused); envelope kept in autocut-update-$version.json" "$source_sha" "$version" >/dev/null
				die "omp-kit update --apply refused v$version (exit $update_rc; installed reads '$installed'; $refused)"
			fi
		fi
	else
		# shellcheck disable=SC2086
		installed=$($install_cmd "$version") || die "install command failed for v$version"
	fi
	if [ "$installed" != "$version" ]; then
		decide FAILED "installed version reads '$installed', not $version" "$source_sha" "$version"
		exit 4
	fi
}

decide() { # ACTION REASON [SOURCE VERSION]: one JSON line to stdout and the log
	line=$(jq -cn --arg action "$1" --arg reason "$2" --arg source "${3:-}" --arg version "${4:-}" \
		--arg base "${base_tag:-}" --arg mode "$mode" --argjson dry "$dry_run" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
		'{at:$at, mode:$mode, action:$action, reason:$reason, source:$source, version:$version, base:$base, dry_run:($dry==1)} | with_entries(select(.value != ""))')
	printf '%s\n' "$line" | tee -a "$log"
	case "${mode}:${dry_run}:$1" in
		run:0:FAILED|run:0:REFUSED|run:0:WAIT|run:0:STALLED) page_decision "$line" ;;
	esac
}

[ "${AUTOCUT_NO_FETCH:-0}" = 1 ] || git -C "$ROOT" fetch -q origin '+refs/heads/main:refs/remotes/origin/main' || die "git fetch origin main failed"
main=$(git -C "$ROOT" rev-parse -q --verify 'refs/remotes/origin/main^{commit}') || die "no refs/remotes/origin/main"
main_version=$(origin_version "$main")
stage=selecting state_update

if [ -n "${AUTOCUT_RELEASES_JSON:-}" ]; then
	cp "$AUTOCUT_RELEASES_JSON" "$WORK/releases.json" || die "cannot read AUTOCUT_RELEASES_JSON"
else
	gh api --paginate --slurp "repos/$REPO_SLUG/releases?per_page=100" > "$WORK/releases.json" || die "listing releases failed"
fi
BASE_FILTER='[.[][] | select(.draft == false and .prerelease == false and (.tag_name | test("^v[0-9]+[.][0-9]+[.][0-9]+$")))] | sort_by(.tag_name | ltrimstr("v") | split(".") | map(tonumber)) | last // empty'
base=$(jq -c "$BASE_FILTER" "$WORK/releases.json") || die "unreadable releases list"
[ -n "$base" ] || { decide REFUSED "no published base release"; die "no published base release"; }
base_tag=$(printf '%s' "$base" | jq -r .tag_name)
base_at=$(printf '%s' "$base" | jq -r '.published_at // .created_at')
base_epoch=$(jq -rn --arg t "$base_at" '$t | fromdateiso8601') || die "unreadable release date $base_at"
base_sha=$(git -C "$ROOT" rev-parse -q --verify "refs/tags/$base_tag^{commit}" 2>/dev/null) || base_sha=
state_update
# AUTOCUTPREFLIGHTBOUND1 (ompkit-z6l1s6): the 20:16Z 2026-12-18 launchd run hung 50 minutes inside
# release-notes.ts product-beads, which ran as a raw command substitution with no timeout while
# verdict and ci already ran under run_bounded. Every external preflight call is time-bounded now:
# AUTOCUT_PREFLIGHT_TIMEOUT_S (default 1800) bounds cadence and product_beads the same way, and a
# timeout is a named log line plus a product-bead-floor skip, never an unbounded wait.
# release-notes.ts product-beads can legitimately take several minutes on a valid candidate
# (measured ~9 min for aa5b76eb on 2026-12-18), so the default bound is 1800s: it catches a
# pathological hang without skipping slow legitimate candidates; tests override
# AUTOCUT_PREFLIGHT_TIMEOUT_S to 2-3s.
preflight_timeout=${AUTOCUT_PREFLIGHT_TIMEOUT_S:-1800}
stage=cadence last_candidate='' state_update
cadence=$(run_bounded --timeout "$preflight_timeout" -- sh "$scripts/release-preflight.sh" cadence "$hotfix" "$WORK/releases.json" 2>&1) || {
	cadence_rc=$?
	if [ "$cadence_rc" = 124 ]; then
		cadence="autocut: cadence preflight timed out after ${preflight_timeout}s; waiting for the next tick"
	fi
	decide WAIT "$cadence"
	exit 0
}
[ -z "$cadence" ] || decide HOTFIX "$cadence" >&2

newer() { # A B: status 0 when version A > B
	[ "$(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1)" = "$1" ] && [ "$1" != "$2" ]
}

source_sha='' version='' skipped='' resume=0 miss_sha='' miss_version='' verdict_timeout_streak=0
stage=selecting state_update
# AUTOCUTRESUME1 (ompkit-sx22n): v0.2.174 was tagged as a draft, attest failed twice on a GitHub 502, and every later
# run skipped its commit as "tagged" while newer main commits still stated 0.2.174, so the release line stopped until a
# hand resume. A kept draft is therefore resumed here before any candidate is considered. release-local's resume stage
# re-checks the tag, hosted main, the stated version and hosted qualification itself.
RESUME_EVERY=3600
DRAFT_FILTER='[.[][] | select(.draft == true and (.tag_name | test("^v[0-9]+[.][0-9]+[.][0-9]+$"))) | .tag_name] | unique | sort_by(ltrimstr("v") | split(".") | map(tonumber)) | reverse | .[]'
if [ "$dry_run" = 0 ]; then
	for draft_tag in $(jq -r "$DRAFT_FILTER" "$WORK/releases.json"); do
		newer "${draft_tag#v}" "${base_tag#v}" || continue
		# The cut ran in a clone, so the tag may exist only on origin; fetching main usually follows it, this makes sure.
		git -C "$ROOT" rev-parse -q --verify "refs/tags/$draft_tag" >/dev/null 2>&1 || [ "${AUTOCUT_NO_FETCH:-0}" = 1 ] ||
			git -C "$ROOT" fetch -q origin "refs/tags/$draft_tag:refs/tags/$draft_tag" 2>/dev/null || :
		draft_sha=$(git -C "$ROOT" rev-parse -q --verify "refs/tags/$draft_tag^{commit}" 2>/dev/null) || continue
		# AUTOCUTDRAFT1 (ompkit-w3mzs): the two layers must ask the same question. release-local's resume refuses a
		# draft whose source is not the TIP of origin/main (STALE_DRAFT_SOURCE: resuming it would publish bytes that
		# predate every commit landed since, skipping the verdict, hosted-CI and product-bead-floor checks), while
		# this selection used to accept any draft whose tag was an ANCESTOR of main. An ancestor-but-stale draft was
		# therefore selected every hour and refused every hour, and the cut never fell through to a fresh version -
		# measured 2026-12-14 on v0.2.200, which wedged the hourly cut from 11:48Z and left 0.2.201 uncut while its
		# doctor said READY. A draft whose source is not main is abandoned HERE, so selection below plans the next
		# version instead of retrying a resume that cannot succeed.
		[ "$draft_sha" = "$main" ] || {
			# ompkit-w3mzs [c]: the branch taken is RECORDED, not merely printed, so a later reader can see which
			# draft was abandoned, from which source, and why - the same decision-log shape the resume path writes.
			# No version field: autocut.test.sh asserts that no decision row names a draft that is off main or older
			# than the release, and that assertion is what proves such a draft is never RESUMED. The tag, both shas
			# and the reason identify the abandoned draft without claiming a version was resumed or cut.
			decide ABANDON "kept draft $draft_tag names $draft_sha, not current origin/main $main; abandoning the draft and planning the next version" "$draft_sha"
			printf '%s\n' "autocut: draft $draft_tag names $draft_sha, not current origin/main $main; abandoning it and planning the next version" >&2
			continue
		}
		source_sha=$draft_sha version=${draft_tag#v} resume=1
		break
	done
fi
if [ "$resume" = 1 ]; then
	last_resume=$(jq -Rr --arg v "$version" 'fromjson? | select(.action == "RESUMING" and .version == $v) | .at // empty' "$log" 2>/dev/null | tail -n 1)
	resume_age=$(jq -rn --arg t "$last_resume" --argjson now "$(date +%s)" '$now - ($t | fromdateiso8601)' 2>/dev/null) || resume_age=''
	# No readable RESUMING row means no resume has been tried: go ahead (the attempt writes a row the next run can read).
	case "$resume_age" in ''|*[!0-9-]*) resume_age=$RESUME_EVERY ;; esac
	if [ "$resume_age" -lt "$RESUME_EVERY" ]; then
		decide WAIT "kept draft v$version was last resumed at $last_resume, ${resume_age}s ago (one resume per draft per ${RESUME_EVERY}s)" "$source_sha" "$version"
		exit 0
	fi
	if [ "$mode" = plan ]; then
		decide CUT "planned: resume draft v$version, kept by an earlier run with its tag on origin/main" "$source_sha" "$version"
		exit 0
	fi
fi
check_product_beads() { # SHA
	stage=product_beads last_candidate=$1 state_update
	floor=$(run_bounded --timeout "$preflight_timeout" -- sh "$scripts/release-preflight.sh" product_beads "$ROOT" "$base_tag" "$1" 2>&1) || {
		floor_rc=$?
		if [ "$floor_rc" = 124 ]; then
			printf 'autocut: product_beads preflight timed out after %ss; treating as product-bead-floor\n' "$preflight_timeout" >&2
		fi
		printf '%s\n' "$floor" >&2
		skipped="$skipped ${1%"${1#??????????}"}:product-bead-floor"
		return 1
	}
	return 0
}

candidates=''
[ "$resume" = 1 ] || candidates=$(git -C "$ROOT" rev-list --first-parent --max-count="$max_candidates" "$main")
eligible="$WORK/eligible.tsv"
: > "$eligible"
newest_unavailable_sha='' newest_unavailable_reason='' newest_fail_sha='' miss_tree=''
# AUTOCUTENTRY1 (ompkit-upgradeloop-qum98.19.12): hosted exact CI is checked before any verdict
# lookup; one snapshot prefilter then answers every candidate tree from a single store read.
for sha in $candidates; do
	[ -n "$base_sha" ] && [ "$sha" = "$base_sha" ] && break
	candidate_version=$(git -C "$ROOT" show "$sha:package.json" | jq -r .version) || { skipped="$skipped ${sha%"${sha#??????????}"}:no-package"; continue; }
	if ! newer "$candidate_version" "${base_tag#v}"; then skipped="$skipped ${sha%"${sha#??????????}"}:version-$candidate_version"; continue; fi
	if git -C "$ROOT" rev-parse -q --verify "refs/tags/v$candidate_version" >/dev/null; then skipped="$skipped ${sha%"${sha#??????????}"}:tagged"; continue; fi
	check_product_beads "$sha" || continue
	stage=ci last_candidate=$sha state_update
	ci=$(run_bounded --timeout 40 -- \
		sh "$scripts/release-preflight.sh" ci "$REPO_SLUG" "$sha") || {
		skipped="$skipped ${sha%"${sha#??????????}"}:${ci:-CI_NOT_GREEN lookup-failed}"
		continue
	}
	has_store=0 tree=''
	if git -C "$ROOT" cat-file -e "$sha:scripts/full-suite-verdict-store.py" 2>/dev/null; then
		has_store=1
		tree=$(git -C "$ROOT" rev-parse "$sha^{tree}") || { skipped="$skipped ${sha%"${sha#??????????}"}:no-tree"; continue; }
	fi
	printf '%s|%s|%s|%s\n' "$sha" "$candidate_version" "$tree" "$has_store" >> "$eligible"
	[ "$has_store" = 1 ] || break
done

store_trees=''
if [ -s "$eligible" ]; then
	store_trees=$(awk -F '|' '$4 == 1 { printf "%s ", $3 }' "$eligible")
fi
prefilter_file="$WORK/prefilter.tsv"
: > "$prefilter_file"
if [ -n "$store_trees" ]; then
	prefilter_rc=0
	# shellcheck disable=SC2086 # tree hashes are hex, space separated
	prefilter_out=$(run_bounded --timeout 30 -- python3 -B "$scripts/autocut-verdict-prefilter.py" \
		--repo "$ROOT" --role main --trees $store_trees 2>"$WORK/prefilter.err") || prefilter_rc=$?
	prefilter_detail=$(head -n 1 "$WORK/prefilter.err" 2>/dev/null | cut -c1-200)
	if [ "$prefilter_rc" -ne 0 ]; then
		for t in $store_trees; do
			printf '%s\tUNAVAILABLE\t%s\n' "$t" "${prefilter_detail:-verdict store prefilter exit $prefilter_rc}" >> "$prefilter_file"
		done
	else
		printf '%s\n' "$prefilter_out" | while IFS=' ' read -r t st; do
			[ -n "$t" ] || continue
			case "$st" in MISS|PRESENT|UNAVAILABLE) ;; *) st=UNAVAILABLE ;; esac
			printf '%s\t%s\t\n' "$t" "$st" >> "$prefilter_file"
		done
		for t in $store_trees; do
			awk -F '\t' -v t="$t" '$1 == t { found = 1 } END { exit found ? 0 : 1 }' "$prefilter_file" || \
				printf '%s\tUNAVAILABLE\tprefilter returned no row\n' "$t" >> "$prefilter_file"
		done
	fi
fi
prefilter_row() { # TREE -> "STATE<TAB>DETAIL"
	awk -F '\t' -v t="$1" '$1 == t { print $2 "\t" $3; exit }' "$prefilter_file"
}

verdict_gate=unknown
while IFS='|' read -r sha candidate_version tree has_store; do
	[ -n "$sha" ] || continue
	if [ "$has_store" = 0 ]; then
		source_sha=$sha version=$candidate_version ci="CI_GREEN sha=$sha"
		break
	fi
	row=$(prefilter_row "$tree")
	pre_state=${row%%	*} pre_detail=${row#*	}
	pre_detail=${pre_detail:-prefilter unavailable}
	case "$pre_state" in
		MISS)
			if [ "$verdict_gate" = unknown ]; then verdict_gate=MISS; fi
			if [ "$verdict_gate" = MISS ] && [ -z "$miss_sha" ]; then miss_sha=$sha miss_version=$candidate_version miss_tree=$tree; fi
			skipped="$skipped ${sha%"${sha#??????????}"}:NOT_QUALIFIED(MISS)"
			continue ;;
		UNAVAILABLE)
			if [ "$verdict_gate" = unknown ]; then verdict_gate=NONMISS; fi
			if [ "$verdict_gate" = NONMISS ] && [ -z "$newest_unavailable_sha" ]; then newest_unavailable_sha=$sha newest_unavailable_reason=$pre_detail; fi
			skipped="$skipped ${sha%"${sha#??????????}"}:NOT_QUALIFIED(UNAVAILABLE)"
			continue ;;
		PRESENT) ;;
		*)
			if [ "$verdict_gate" = unknown ]; then verdict_gate=NONMISS; fi
			if [ "$verdict_gate" = NONMISS ] && [ -z "$newest_unavailable_sha" ]; then newest_unavailable_sha=$sha newest_unavailable_reason="unknown prefilter state ${pre_state:-empty}"; fi
			skipped="$skipped ${sha%"${sha#??????????}"}:NOT_QUALIFIED(UNAVAILABLE)"
			continue ;;
	esac
	stage=export last_candidate=$sha state_update
	export_dir="$WORK/export.$sha"
	mkdir -p "$export_dir"
	if ! git -C "$ROOT" archive "$sha" | tar -xf - -C "$export_dir"; then
		if [ "$verdict_gate" = unknown ]; then verdict_gate=NONMISS; fi
		if [ "$verdict_gate" = NONMISS ] && [ -z "$newest_unavailable_sha" ]; then newest_unavailable_sha=$sha newest_unavailable_reason="candidate export failed"; fi
		skipped="$skipped ${sha%"${sha#??????????}"}:no-export"
		continue
	fi
	verdict_rc=0
	stage=verdict last_candidate=$sha state_update
	if grep -q 'qualification-state' "$export_dir/scripts/full-suite-verdict-store.py" 2>/dev/null; then
		# shellcheck disable=SC2016 # literal inner script: $1-$4 are expanded by the candidate-tree sh, not here
		verdict=$(run_bounded --timeout 30 -- sh -c '
			cd "$1/scripts" || exit 1
			[ ! -f ./fixed-env.sh ] || . ./fixed-env.sh
			exec python3 -B -m full-suite-verdict-store qualification-state --repo "$2" --tree "$3" --role main --judge-root "$1" --suite-root "$1"
		' sh "$export_dir" "$ROOT" "$tree" 2>"$WORK/verdict.err") || verdict_rc=$?
	else
		verdict=$(run_bounded --timeout 30 -- python3 -B "$scripts/autocut-qualification-lookup.py" \
			--candidate-root "$export_dir" --repo "$ROOT" --tree "$tree" --role main \
			--judge-root "$export_dir" --suite-root "$export_dir" 2>"$WORK/verdict.err") || verdict_rc=$?
	fi
	if [ "$verdict_rc" -eq 124 ]; then
		verdict_timeout_streak=$((verdict_timeout_streak + 1))
		if [ "$verdict_timeout_streak" -eq 3 ]; then
			stall_observe "3 consecutive verdict timeouts (rc 124); stage=verdict; last candidate=$sha"
		fi
	else
		verdict_timeout_streak=0
	fi
	verdict_token=$(printf '%s\n' "$verdict" | sed -n '1p' | tr -d '[:space:]')
	verdict_detail=$(head -n 1 "$WORK/verdict.err" 2>/dev/null | cut -c1-200)
	case "$verdict_token" in
		PASS) typed=PASS ;;
		FAIL) typed=FAIL ;;
		MISS) typed=MISS ;;
		UNAVAILABLE) typed=UNAVAILABLE ;;
		*) typed=UNAVAILABLE ;;
	esac
	[ "$verdict_rc" -ne 124 ] || { typed=UNAVAILABLE; verdict_detail="verdict lookup timed out after 30s"; }
	case "$typed" in
		PASS)
			source_sha=$sha version=$candidate_version ci="CI_GREEN sha=$sha"
			break ;;
		FAIL)
			if [ "$verdict_gate" = unknown ]; then verdict_gate=NONMISS; fi
			if [ "$verdict_gate" = NONMISS ] && [ -z "$newest_fail_sha" ]; then newest_fail_sha=$sha; fi
			skipped="$skipped ${sha%"${sha#??????????}"}:NOT_QUALIFIED(FAIL)"
			continue ;;
		MISS)
			if [ "$verdict_gate" = unknown ]; then verdict_gate=MISS; fi
			if [ "$verdict_gate" = MISS ] && [ -z "$miss_sha" ]; then miss_sha=$sha miss_version=$candidate_version miss_tree=$tree; fi
			skipped="$skipped ${sha%"${sha#??????????}"}:NOT_QUALIFIED(MISS)"
			continue ;;
		*)
			if [ "$verdict_gate" = unknown ]; then verdict_gate=NONMISS; fi
			if [ "$verdict_gate" = NONMISS ] && [ -z "$newest_unavailable_sha" ]; then newest_unavailable_sha=$sha newest_unavailable_reason=${verdict_detail:-verdict lookup unavailable}; fi
			skipped="$skipped ${sha%"${sha#??????????}"}:NOT_QUALIFIED(UNAVAILABLE)"
			continue ;;
		esac
done < "$eligible"

qualify_outcome='' qualify_reason='' qualify_source=$miss_sha qualify_version=$miss_version
if [ -n "$miss_sha" ] && [ "$mode" = run ] && [ "$dry_run" = 0 ]; then
	stage=qualifying last_candidate=$miss_sha state_update
	[ -n "$miss_tree" ] || miss_tree=$(git -C "$ROOT" rev-parse "$miss_sha^{tree}" 2>/dev/null) || miss_tree=''
	intent_kind='' intent_id='' intent_state='' intent_sha=$miss_sha intent_tree='' intent_rc=0
	if [ -n "$miss_tree" ]; then
		intent_out=$(run_bounded --timeout 30 -- python3 -B "$scripts/qualification-intent.py" \
			record "$ROOT" "$miss_tree" main "$miss_sha" 2>"$WORK/intent.err") || intent_rc=$?
		intent_kind=$(printf '%s\n' "$intent_out" | awk 'NF { print $1; exit }'); intent_id=$(printf '%s\n' "$intent_out" | awk 'NF { print $2; exit }')
		if [ "$intent_rc" -ne 0 ] && [ "$intent_kind" != UNAVAILABLE ]; then intent_kind=UNAVAILABLE; fi
		case "$intent_kind" in
			NEW) intent_state=OPEN ;;
			EXISTING)
				intent_sha=$(printf '%s\n' "$intent_out" | awk 'NF { print $3; exit }')
				intent_state=$(printf '%s\n' "$intent_out" | awk 'NF { print $4; exit }') ;;
			BLOCKED)
				intent_sha=$(printf '%s\n' "$intent_out" | awk 'NF { print $3; exit }'); intent_tree=$(printf '%s\n' "$intent_out" | awk 'NF { print $4; exit }'); intent_state=$(printf '%s\n' "$intent_out" | awk 'NF { print $5; exit }') ;;
		esac
	fi
	queue_ack() {
		_q=$(run_bounded --timeout 10 -- python3 -B "$scripts/qualification-intent.py" queue "$ROOT" "$1" 2>/dev/null) || { printf 'UNAVAILABLE\n'; return; }; case "$_q" in QUEUED|ABSENT|MISSING|UNAVAILABLE) printf '%s\n' "$_q" ;; *) printf 'UNAVAILABLE\n' ;; esac; }
	dispatch_intent() { qualify_rc=0
		if [ -n "${AUTOCUT_QUALIFY:-}" ]; then # shellcheck disable=SC2086
			run_bounded --timeout 30 -- $AUTOCUT_QUALIFY "$1" || qualify_rc=$?
		else
			OMP_KIT_RELEASE_VERDICT_EXACT=1 OMP_KIT_RELEASE_VERDICT_EXACT_TREE="$2" OMP_KIT_RELEASE_VERDICT_QUIET_S=0 run_bounded --timeout 30 -- python3 -B "$scripts/release-verdict-start.py" "$ROOT" "$1" "${base_sha:-$main}" "${AGENT_NAME:-omp-kit-autocut}" >/dev/null 2>&1 || qualify_rc=$?
		fi
		return "$qualify_rc"; }
	case "$intent_kind" in
		NEW|EXISTING)
			queue_state=$(queue_ack "$intent_sha")
			if [ "$intent_state" = DONE ]; then
				qualify_outcome=EXISTING qualify_reason="newest candidate $miss_sha v$miss_version reads NOT_QUALIFIED(MISS); qualification already completed"
			elif [ "$queue_state" = QUEUED ]; then
				if [ "$intent_kind" = EXISTING ] && [ "$intent_state" = DISPATCHED ]; then
					qualify_outcome=EXISTING qualify_reason="newest candidate $miss_sha v$miss_version reads NOT_QUALIFIED(MISS); qualification already requested"
				else
					run_bounded --timeout 10 -- python3 -B "$scripts/qualification-intent.py" \
						mark "$ROOT" "$intent_id" DISPATCHED >/dev/null 2>&1 || :
					if [ "$intent_kind" = EXISTING ]; then
						qualify_outcome=NEW qualify_reason="newest candidate $miss_sha v$miss_version reads NOT_QUALIFIED(MISS); release qualification requested (reconciled stranded intent)"
					else
						qualify_outcome=NEW qualify_reason="newest candidate $miss_sha v$miss_version reads NOT_QUALIFIED(MISS); release qualification requested"
					fi
				fi
			elif [ "$queue_state" = MISSING ] || [ "$queue_state" = ABSENT ]; then
				dispatch_intent "$intent_sha" "$miss_tree" || qualify_rc=$?
				queue_state=$(queue_ack "$intent_sha")
				if [ "$queue_state" = QUEUED ]; then
					run_bounded --timeout 10 -- python3 -B "$scripts/qualification-intent.py" \
						mark "$ROOT" "$intent_id" DISPATCHED >/dev/null 2>&1 || :
					if [ "$intent_kind" = EXISTING ]; then
						qualify_outcome=NEW qualify_reason="newest candidate $miss_sha v$miss_version reads NOT_QUALIFIED(MISS); release qualification requested (recovered idempotent intent)"
					else
						qualify_outcome=NEW qualify_reason="newest candidate $miss_sha v$miss_version reads NOT_QUALIFIED(MISS); release qualification requested"
					fi
				elif [ "$queue_state" = MISSING ] || [ "$queue_state" = ABSENT ]; then
					run_bounded --timeout 10 -- python3 -B "$scripts/qualification-intent.py" \
						mark "$ROOT" "$intent_id" FAILED >/dev/null 2>&1 || :
					skipped="$skipped ${intent_sha%"${intent_sha#??????????}"}:QUALIFY_FAILED"
					qualify_outcome=FAILED qualify_reason="qualification dispatch not acknowledged for $intent_sha (no durable queue request; exit $qualify_rc)"
				else
					qualify_outcome=BLOCKED qualify_reason="newest candidate $miss_sha v$miss_version reads NOT_QUALIFIED(MISS); post-dispatch queue state $queue_state unavailable for $intent_sha, intent preserved and no dispatch"
				fi
			else
				qualify_outcome=BLOCKED qualify_reason="newest candidate $miss_sha v$miss_version reads NOT_QUALIFIED(MISS); queue state $queue_state unavailable for intent $intent_sha, intent preserved and no dispatch"
			fi ;;
		BLOCKED)
			blocked_queue=$(queue_ack "$intent_sha")
			if [ "$blocked_queue" = QUEUED ]; then
				if [ "$intent_state" != DISPATCHED ]; then
					run_bounded --timeout 10 -- python3 -B "$scripts/qualification-intent.py" \
						mark "$ROOT" "$intent_id" DISPATCHED >/dev/null 2>&1 || :
				fi
				qualify_outcome=BLOCKED qualify_reason="newest candidate $miss_sha v$miss_version reads NOT_QUALIFIED(MISS); existing qualification $intent_sha is already queued, no second intent dispatched"
			elif [ "$blocked_queue" = UNAVAILABLE ]; then
				qualify_outcome=BLOCKED qualify_reason="newest candidate $miss_sha v$miss_version reads NOT_QUALIFIED(MISS); queue state for existing intent $intent_sha is unavailable, intent preserved and no second intent dispatched"
			else
				blocked_rc=0; dispatch_intent "$intent_sha" "$intent_tree" || blocked_rc=$?
				reconciled=$(queue_ack "$intent_sha")
				if [ "$reconciled" = QUEUED ]; then
					run_bounded --timeout 10 -- python3 -B "$scripts/qualification-intent.py" \
						mark "$ROOT" "$intent_id" DISPATCHED >/dev/null 2>&1 || :
					qualify_outcome=NEW qualify_source=$intent_sha qualify_version=''
					qualify_reason="older qualification intent $intent_sha is queued after reconciliation; newest candidate $miss_sha v$miss_version waits"
				else
					qualify_outcome=BLOCKED qualify_reason="newest candidate $miss_sha v$miss_version reads NOT_QUALIFIED(MISS); older qualification intent $intent_sha could not be reconciled (queue $reconciled, exit $blocked_rc), intent preserved and no second intent dispatched"
				fi
			fi ;;
		UNAVAILABLE) qualify_outcome=BLOCKED qualify_reason="newest candidate $miss_sha v$miss_version reads NOT_QUALIFIED(MISS); queue state for existing intent unavailable UNAVAILABLE (open-request read UNAVAILABLE), intent preserved and no dispatch" ;;
		BLOCKED_REQUEST)
			qualify_outcome=BLOCKED qualify_reason="newest candidate $miss_sha v$miss_version reads NOT_QUALIFIED(MISS); another qualification request is already open, no second intent dispatched" ;;
		*)
			skipped="$skipped ${miss_sha%"${miss_sha#??????????}"}:QUALIFY_FAILED"
			qualify_outcome=FAILED qualify_reason="qualification intent could not be recorded for $miss_sha" ;;
	esac
fi

if [ -z "$source_sha" ]; then
	if [ -n "$miss_sha" ] && [ "$mode" = run ] && [ "$dry_run" = 0 ]; then
		case "$qualify_outcome" in
			NEW|EXISTING)
				decide QUALIFYING "$qualify_reason" "$qualify_source" "$qualify_version"
				exit 0 ;;
			BLOCKED|FAILED)
				decide WAIT "$qualify_reason" "$miss_sha" "$miss_version"
				exit 0 ;;
		esac
	fi
	# AUTOCUTPUBLISHED1 (ompkit-2hvrj): a cut that publishes and then fails its post-publish verify
	# (v0.2.215: public download curl 56 after publish) leaves the release Latest but NOT installed;
	# the next tick sees that tag as its base and looks only for newer candidates. When the newest
	# published tag is newer than the installed kit and nothing newer is ready to cut, install the
	# published release here so the install lag is one tick instead of forever.
	if [ "$mode" = run ] && [ "$dry_run" = 0 ]; then
		# The installed version is read from the launcher symlink, not by running omp-kit: the no-candidate
		# path stays free of extra omp-kit invocations (autocut-advance-autoland counts them), and the
		# symlink is exactly what the updater moves when it installs a release.
		published_installed=$(readlink "$HOME/.local/opt/omp-kit/bin/omp-kit" 2>/dev/null | sed -n 's#.*/releases/\([0-9][0-9.]*\)/.*#\1#p')
		case "$published_installed" in ''|*[!0-9.]*|.*|*.) published_installed='' ;; esac
		if [ -n "$published_installed" ] && newer "${base_tag#v}" "$published_installed"; then
			stage=install last_candidate=${base_sha:-$main} state_update
			install_release "${base_tag#v}" "${base_sha:-$main}"
			decide INSTALLED_PUBLISHED "published $base_tag is newer than the installed $published_installed and no newer candidate exists; installed the published release" "${base_sha:-$main}" "${base_tag#v}"
			exit 0
		fi
	fi
	# ADVANCEHEAL1 (ompkit-67w0m): a release published outside autocut never ran its
	# post-publish advance, so main still states the published version and every tick
	# logs WAIT like a quiet hour. Heal it here: when main's package version equals
	# the newest published tag, run the same guarded --advance-only --fresh-main once
	# per tick instead of WAIT. An open advance PR logs ADVANCE_PENDING with its URL
	# and never opens a second PR. Plan and dry-run stay read-only and keep WAIT.
	if [ "$mode" = run ] && [ "$dry_run" = 0 ]; then
		heal_main_version=''
		heal_base_version=${base_tag#v}
		if git -C "$ROOT" show "$main:package.json" >"$WORK/heal-main-package.json" 2>"$WORK/heal-main-package.err"; then
			heal_main_version=$(jq -r .version "$WORK/heal-main-package.json" 2>"$WORK/heal-main-version.err") || heal_main_version=''
			case "$heal_main_version" in ''|null) heal_main_version='' ;; esac
		fi
		if [ -n "$heal_main_version" ] && [ "$heal_main_version" = "$heal_base_version" ]; then
			heal_next=$(python3 -c 'import sys; a, b, c = map(int, sys.argv[1].split(".")); print(f"{a}.{b}.{c + 1}")' "$heal_base_version" 2>"$WORK/heal-next.err") || heal_next=''
			if [ -n "$heal_next" ]; then
				heal_prs="$WORK/heal-prs.json"
				heal_prs_rc=0
				if [ -n "${AUTOCUT_PRS_JSON:-}" ]; then
					cp "$AUTOCUT_PRS_JSON" "$heal_prs" 2>"$WORK/heal-prs.err" || heal_prs_rc=$?
				else
					gh pr list --state open --base main --repo "$REPO_SLUG" --json url,title,headRefName --limit 50 >"$heal_prs" 2>"$WORK/heal-prs.err" || heal_prs_rc=$?
				fi
				heal_pending=''
				if [ "$heal_prs_rc" = 0 ]; then
					heal_pending=$(jq -r --arg next "$heal_next" '[.. | objects | select(has("url"))] | map(select((.url // "" | contains($next)) or (.title // "" | contains($next)) or (.headRefName // "" | contains($next)))) | .[0].url // empty' "$heal_prs" 2>"$WORK/heal-pending.err") || heal_pending=''
				fi
				heal_source=${base_sha:-$main}
				stage=advance last_candidate=$heal_source state_update
				if [ -n "$heal_pending" ]; then
					if advance_land_pr "$heal_pending" "$heal_base_version" "$heal_source"; then
						decide ADVANCE_OK "v$heal_base_version next-version advance PR $heal_pending landed; qualification follows normal post-land checks" "$heal_source" "$heal_base_version"
					else
						decide ADVANCE_PENDING "v$heal_base_version next-version advance PR pending $heal_pending; waiting for review, not a failure" "$heal_source" "$heal_base_version"
					fi
					exit 0
				fi
				heal_controller="$WORK/release-local.sh"
				cp "$scripts/release-local.sh" "$heal_controller" || die "cannot stage the release controller"
				if [ -n "${AUTOCUT_ADVANCE:-}" ]; then
					# shellcheck disable=SC2086 # fixture command may carry its interpreter
					set -- $AUTOCUT_ADVANCE
				else
					set -- /bin/bash "$heal_controller"
				fi
				heal_log="$WORK/advance.log"
				heal_rc=0
				AGENT_NAME="${AGENT_NAME:-omp-kit-autocut}" OMP_KIT_RELEASE_EXPECTED_SOURCE="$heal_source" OMP_KIT_RELEASE_LOCAL_COPIED=1 \
					OMP_KIT_RELEASE_LOCAL_ROOT="$ROOT" TMPDIR="$WORK" \
					run_bounded --timeout 3600 -- "$@" \
					--advance-only --fresh-main --version "$heal_base_version" >"$heal_log" 2>&1 || heal_rc=$?
				cat "$heal_log" >&2
				if [ "$heal_rc" = 0 ]; then
					decide ADVANCE_OK "v$heal_base_version next-version metadata is on hosted main; qualification follows normal post-land checks" "$heal_source" "$heal_base_version" >&2
				else
					heal_url=$(grep -m1 'NEXT_VERSION_PR_PENDING' "$heal_log" | awk '{print $2}') || heal_url=
					if [ "$heal_rc" = 3 ] && [ -n "$heal_url" ]; then
						decide ADVANCE_PENDING "v$heal_base_version next-version advance PR pending $heal_url; waiting for review, not a failure" "$heal_source" "$heal_base_version" >&2
					else
						decide ADVANCE_FAILED "v$heal_base_version next-version advance failed (rc $heal_rc); retry: release-local --advance-only --fresh-main --version $heal_base_version" "$heal_source" "$heal_base_version" >&2
					fi
				fi
				exit 0
			fi
		fi
	fi
	stage=waiting state_update
	typed_wait=''
	if [ -n "$newest_unavailable_sha" ]; then
		typed_wait="newest CI-green candidate $newest_unavailable_sha verdict UNAVAILABLE (${newest_unavailable_reason:-store unavailable}); no qualification intent dispatched"
	elif [ -n "$newest_fail_sha" ]; then
		typed_wait="newest CI-green candidate $newest_fail_sha verdict FAIL; no qualification intent dispatched"
	fi
	decide WAIT "no origin/main commit since $base_tag has a landed product bead, a newer untagged version and green hosted qualification${typed_wait:+; $typed_wait};${skipped:- no candidates}"
	exit 0
fi
age_h=$(( ($(date +%s) - base_epoch) / 3600 ))
if [ "$resume" = 0 ] && [ -z "$hotfix" ] && [ "$now" = 0 ] && [ "$age_h" -lt "$floor_hours" ]; then
	decide WAIT "candidate ready but $base_tag is ${age_h}h old (< ${floor_hours}h floor; --now cuts anyway)" "$source_sha" "$version"
	exit 0
fi
if [ "$mode" = run ] && [ "$dry_run" = 0 ] && [ -n "$miss_sha" ] && { [ "$qualify_outcome" = NEW ] || [ "$qualify_outcome" = EXISTING ]; }; then
	decide QUALIFYING "$qualify_reason" "$qualify_source" "$qualify_version"
fi
if [ "$mode" = plan ]; then
	decide CUT "planned: newest commit with green hosted qualification and an untagged newer version ($ci)" "$source_sha" "$version"
	exit 0
fi

stage=cut last_candidate=$source_sha state_update
if [ "$resume" = 1 ]; then
	decide RESUMING "kept draft v$version has its tag on origin/main; release-local.sh --resume-from-draft --version $version" "$source_sha" "$version" >/dev/null
else
	decide CUTTING "release-local.sh --version $version --source $source_sha" "$source_sha" "$version" >/dev/null
fi
# Use the current read-only qualification controller against the isolated source
# checkout, even for older qualified trees whose cutter could launch a suite.
controller="$WORK/release-local.sh"
cp "$scripts/release-local.sh" "$controller" || die "cannot stage the release controller"
cut_root="$ROOT"
if [ -z "${AUTOCUT_RELEASE_LOCAL:-}" ]; then
	cut_root="$WORK/cut"
	origin_url=$(git -C "$ROOT" config --get remote.origin.url) || die "no remote.origin.url in $ROOT"
	git clone -q --no-hardlinks -- "$origin_url" "$cut_root" || die "cannot clone origin for the cut"
	git -C "$cut_root" fetch -q --tags origin || die "cannot fetch tags into the cut clone"
	git -C "$cut_root" switch -q -C main "$source_sha" || die "cannot check out $source_sha in the cut clone"
fi
run_cut() (
	export TMPDIR="$WORK" OMP_KIT_RELEASE_DEFER_ADVANCE=1 OMP_KIT_RELEASE_EXPECTED_SOURCE="$source_sha" OMP_KIT_RELEASE_ROUTE=autocut OMP_KIT_RELEASE_ACTOR="${AGENT_NAME:-unknown}"
	[ -z "$hotfix" ] || set -- "$@" --hotfix-decision "$hotfix"
	if [ -n "${AUTOCUT_RELEASE_LOCAL:-}" ]; then
		# shellcheck disable=SC2086 # fixture command may carry its interpreter
		exec $AUTOCUT_RELEASE_LOCAL "$@"
	fi
	export OMP_KIT_RELEASE_LOCAL_COPIED=1 OMP_KIT_RELEASE_LOCAL_ROOT="$cut_root"
	export OMP_KIT_RELEASE_CONTROL_SCRIPTS="$scripts"
	exec /bin/bash "$controller" "$@"
)
if [ "$resume" = 1 ]; then
	set -- --resume-from-draft --version "$version" --no-install
else
	set -- --version "$version" --source "$source_sha"
	if [ "$dry_run" = 1 ]; then set -- "$@" --dry-run; else set -- "$@" --no-install; fi
fi
release_err="$WORK/release.err"
if run_cut "$@" >&2 2>"$release_err"; then cut_ok=1; else cut_ok=0; fi
cat "$release_err" >&2
last_error() { # the last non-empty line release-local wrote, capped: every failed attempt is logged with its reason
	awk 'NF { line = $0 } END { print substr(line, 1, 300) }' "$release_err"
}
if [ "$resume" = 0 ] && [ "$cut_ok" = 0 ] && [ "$dry_run" = 0 ] && grep -q "draft v$version kept" "$release_err"; then
	why=$(last_error)
	decide RESUMING "release-local kept draft v$version (${why:-no stderr}); resuming it once" "$source_sha" "$version" >/dev/null
	if run_cut --resume-from-draft --version "$version" --no-install >&2 2>"$release_err"; then cut_ok=1; fi
	cat "$release_err" >&2
fi
if [ "$cut_ok" = 0 ]; then
	why=$(last_error)
	decide FAILED "release-local refused or failed for $version at $source_sha: ${why:-no stderr}" "$source_sha" "$version"
	exit 4
fi
if [ "$dry_run" = 1 ]; then
	decide CUT "dry run complete; nothing tagged or installed" "$source_sha" "$version"
	exit 0
fi
# A successful cut is the publication boundary. Start the same guarded worker
# as a manual cut; its eventual result cannot gate verified-tag installation.
	stage=advance last_candidate=$source_sha state_update
	if [ -n "${AUTOCUT_ADVANCE:-}" ]; then
		# shellcheck disable=SC2086 # fixture command may carry its interpreter
		set -- $AUTOCUT_ADVANCE
	else
		set -- /bin/bash "$controller"
	fi
# ADVANCEIDENT1 (ompkit-zxrgx): the launchd job has neither AGENT_NAME nor a Tern pane.
AGENT_NAME="${AGENT_NAME:-omp-kit-autocut}" OMP_KIT_RELEASE_EXPECTED_SOURCE="$source_sha" OMP_KIT_RELEASE_LOCAL_COPIED=1 \
	OMP_KIT_RELEASE_LOCAL_ROOT="$ROOT" TMPDIR="$WORK" \
	run_bounded --timeout 3600 -- "$@" \
	--advance-only --fresh-main --version "$version" >"$WORK/advance.log" 2>&1 &
advance_pid=$!
finish_advance() {
	advance_rc=0
	wait "$advance_pid" || advance_rc=$?
	cat "$WORK/advance.log" >&2
	if [ "$advance_rc" = 0 ]; then
		decide ADVANCE_OK "v$version next-version metadata is on hosted main; qualification follows normal post-land checks" "$source_sha" "$version" >&2
	else
		pending_url=$(grep -m1 'NEXT_VERSION_PR_PENDING' "$WORK/advance.log" 2>/dev/null | awk '{print $2}') || pending_url=
		if [ "$advance_rc" = 3 ] && [ -n "$pending_url" ]; then
			decide ADVANCE_PENDING "v$version next-version advance PR pending $pending_url; waiting for review, not a failure" "$source_sha" "$version" >&2
		else
			decide ADVANCE_FAILED "v$version next-version advance failed (rc $advance_rc); retry: release-local --advance-only --fresh-main --version $version" "$source_sha" "$version" >&2
		fi
	fi
}
kitlib_tmp_atexit finish_advance

stage=install last_candidate=$source_sha state_update
if ! install_release "$version" "$source_sha"; then
	exit 4
fi
decide CUT "released and installed v$version from $source_sha" "$source_sha" "$version"

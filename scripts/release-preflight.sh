#!/bin/sh
# Read-only cut prerequisites, shared by release-local and release readiness.
# No signing, qualification, network writes or checkout mutations.
release_preflight_version() {
	sh "$4/scripts/release-train.sh" version-match --version "$3" --sha "$2" --repo "$1"
}
release_preflight_signing() {
	mode=$(git -C "$1" show "$2:scripts/release-signing.json" | jq -er 'select(.schema_version == 1) | .darwin_signing') || return 1
	if [ "$mode" != developer-id ]; then
		[ "${5:-0}" = 1 ] || { printf "source darwin_signing is '%s'; a local release requires developer-id\n" "$mode"; return 1; }
		printf "release-local: dry-run continues although source darwin_signing is '%s'\n" "$mode" >&2
	fi
	printf '%s\n' "$mode"
}
release_preflight_attestation() {
	git -C "$1" show "$2:.github/workflows/release.yml" | grep -q '^  attest-local:$' || {
		printf 'source release.yml has no attest-local job (LOCAL-RELEASE-V1)\n'; return 1;
	}
}
release_preflight_verdict() (
	# REPO TREE SOURCE_EXPORT; pin before selecting the Python interpreter.
	cd "$3/scripts" || exit 1
	# shellcheck source=scripts/fixed-env.sh
	. ./fixed-env.sh
	python3 -B -m full-suite-verdict-store require-pass --repo "$1" --tree "$2" --role main --judge-root "$3" --suite-root "$3"
)
release_preflight_published_base() {
	jq -er '[.[][] | select(.draft == false and .prerelease == false) | .tag_name | select(test("^v[0-9]+\\.[0-9]+\\.[0-9]+$"))] | sort_by(ltrimstr("v") | split(".") | map(tonumber)) | last'
}
release_preflight_hotfix_decision() {
	case "$1" in
		J-[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]-[0-9][0-9]) return 0 ;;
		*) printf 'Only a Joshua decision authorizes a hotfix; supply --hotfix-decision J-YYYY-MM-DD-NN\n' >&2; return 2 ;;
	esac
}
release_preflight_cadence() (
	# HOTFIX_DECISION [RELEASES_JSON]. A missing/unreadable hosted clock is not a waiver.
	decision=$1
	[ -z "$decision" ] || release_preflight_hotfix_decision "$decision" || exit $?
	today=$(date -u +%Y-%m-%d) || exit 1
	state=$(jq -er --arg today "$today" '
		[.[][] | select(.draft == false and .prerelease == false) | .published_at | fromdateiso8601]
		| max | todateiso8601 | split("T")[0]
		| if . > $today then error("published_at is in the future") elif . == $today then "TODAY" else "PRIOR_DAY" end
	' ${2:+"$2"}) || { printf 'RELEASE_CADENCE_UNKNOWN: cannot read newest stable hosted published_at\n'; exit 1; }
	if [ -n "$decision" ]; then
		printf 'RELEASE_CADENCE_HOTFIX: %s\n' "$decision"
	elif [ "$state" = TODAY ]; then
		printf 'RELEASE_CADENCE_WAIT: stable release already published on %s UTC; only a Joshua decision authorizes a hotfix (--hotfix-decision J-YYYY-MM-DD-NN)\n' "$today"
		exit 4
	fi
)
release_preflight_product_beads() (
	# REPO BASE_TAG SOURCE_COMMIT. Resolve both from Git, not a prior readiness report.
	notes=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)/release-notes.sh || exit 1
	cd "$1" || exit 1
	sh "$notes" product-beads --base-tag "$2" --head "$3"
)
release_preflight_current_product_beads() {
	# REPOSITORY REPO SOURCE_COMMIT [EXPECTED_BASE_TAG] [LOCAL_HOTFIX_DECISION].
	releases=$(gh api --paginate --slurp "repos/$1/releases?per_page=100") || return 1
	base=$(printf '%s\n' "$releases" | release_preflight_published_base) || return 1
	if [ -n "${4:-}" ] && [ "$base" != "$4" ]; then
		printf 'RELEASE_PRODUCT_BASE_MOVED: allocated %s; current published base is %s\n' "$4" "$base" >&2
		return 4
	fi
	# Local publishers pass a fifth argument (empty for a normal cut). The
	# separately qualified signing route continues to check just its floor/base.
	if [ "$#" -ge 5 ]; then
		cadence=$(printf '%s\n' "$releases" | release_preflight_cadence "$5") || { printf '%s\n' "$cadence" >&2; return 4; }
		[ -z "$cadence" ] || printf '%s\n' "$cadence"
	fi
	release_preflight_product_beads "$2" "$base" "$3"
}
release_preflight_releases() {
	# VERSION RELEASES_JSON (gh api --paginate --slurp output).
	[ "$(jq --arg t "v$1" '[.[][] | select(.tag_name == $t)] | length' "$2")" = 0 ] || {
		printf 'a release or draft for v%s already exists\n' "$1"; return 1;
	}
	base=$(release_preflight_published_base < "$2") || {
		printf 'no published base release\n'; return 1;
	}
	python3 -c 'import sys; a, b = (tuple(map(int, v.split("."))) for v in sys.argv[1:]); sys.exit(0 if a > b else 1)' "$1" "${base#v}" || {
		printf 'v%s is not newer than latest published %s\n' "$1" "$base"; return 1;
	}
	printf '%s\n' "$base"
}
release_preflight_export() {
	[ "$(jq -r .source_revision "$1/package.json")" = "$2" ] || {
		printf 'export did not stamp source_revision\n'; return 1;
	}
	actual=$(bun --version) || return 1
	pinned=$(tr -d '[:space:]' <"$1/.bun-version") || return 1
	[ "$actual" = "$pinned" ] || {
		printf 'bun %s differs from source pin %s\n' "$actual" "$pinned"; return 1;
	}
}
release_preflight_next_version() {
	if printf '%s\n' "$2" | cut -f2 | grep -Fxq "refs/tags/v$1"; then
		python3 -c 'import sys; a,b,c = map(int, sys.argv[1].split(".")); print(f"{a}.{b}.{c + 1}")' "$1"
	else
		printf '%s\n' "$1"
	fi
}

release_preflight_ci() {
	# A dispatched run can check out inputs.source_sha instead of its head SHA.
	repository=$1
	sha=$2
	case "$sha" in *[!0-9a-f]*|'') printf 'CI_NOT_GREEN sha=%s reason=invalid-source\n' "$sha"; return 1 ;; esac
	[ "${#sha}" = 40 ] || { printf 'CI_NOT_GREEN sha=%s reason=invalid-source\n' "$sha"; return 1; }
	if ! runs=$(gh run list --repo "$repository" --workflow ci.yml --commit "$sha" --branch main --limit 20 \
		--json databaseId,headSha,status,conclusion,event); then
		printf 'CI_NOT_GREEN sha=%s reason=lookup-failed\n' "$sha"
		return 1
	fi
	if ! row=$(printf '%s\n' "$runs" | jq -er --arg sha "$sha" '
		[.[] | select(.headSha == $sha and (.event == "push" or .event == "schedule"))]
		| sort_by(.databaseId) | last
		| select((.databaseId | type) == "number" and .databaseId > 0 and (.status | type) == "string")
		| if .status == "completed" and .conclusion == "success" then
			"CI_GREEN sha=\($sha) run=\(.databaseId) conclusion=success"
		  else
			"CI_NOT_GREEN sha=\($sha) run=\(.databaseId) status=\(.status) conclusion=\(.conclusion // "none")"
		  end'); then
		printf 'CI_NOT_GREEN sha=%s reason=no-readable-push-or-scheduled-run\n' "$sha"
		return 1
	fi
	printf '%s\n' "$row"
	case "$row" in 'CI_GREEN '*) return 0 ;; *) return 1 ;; esac
}

check=${1:-}
[ "$#" -eq 0 ] || shift
case "$check" in
	version|signing|attestation|verdict|releases|export|next_version|ci|product_beads|current_product_beads|cadence|hotfix_decision)
		"release_preflight_$check" "$@" ;;
	*) printf 'release-preflight: expected version|signing|attestation|verdict|releases|export|next_version|ci|product_beads|current_product_beads|cadence|hotfix_decision\n' >&2; exit 2 ;;
esac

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
	# HOTFIX_DECISION [RELEASES_JSON]. CADENCERETIRE1 (J-2026-12-14-03): the one-stable-release-per-UTC-day
	# cadence is retired, so a same-day publication is never throttled here. Every other gate still refuses an
	# unqualified cut (exact hosted qualification, signing, provenance, verify, install smoke). The hosted clock
	# is still read so an unreadable or future published_at is an error rather than a silent waiver, and a
	# caller that asks for a decision still gets it recorded.
	decision=$1
	[ -z "$decision" ] || release_preflight_hotfix_decision "$decision" || exit $?
	today=$(date -u +%Y-%m-%d) || exit 1
	jq -er --arg today "$today" '
		[.[][] | select(.draft == false and .prerelease == false) | .published_at | fromdateiso8601]
		| max | todateiso8601 | split("T")[0]
		| if . > $today then error("published_at is in the future") else "OK" end
	' ${2:+"$2"} >/dev/null || { printf 'RELEASE_CADENCE_UNKNOWN: cannot read newest stable hosted published_at\n'; exit 1; }
	[ -z "$decision" ] || printf 'RELEASE_CADENCE_HOTFIX: %s\n' "$decision"
)
release_preflight_product_beads() (
	# REPO BASE_TAG SOURCE_COMMIT [REPOSITORY]. Resolve both from Git, not a prior readiness report.
	# EMERGENCYCUT1: only a pure count refusal (RELEASE_PRODUCT_FLOOR, nothing else wrong) can be
	# admitted, and only for a caller that names the repository and holds a verified owner permit
	# (release_preflight_emergency). The count stays reported; version, base and source gates are untouched.
	notes=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)/release-notes.sh || exit 1
	cd "$1" || exit 1
	[ -n "${4:-}" ] || exec sh "$notes" product-beads --base-tag "$2" --head "$3"
	all=$(sh "$notes" product-beads --base-tag "$2" --head "$3" 2>&1); rc=$?
	json=$(printf '%s\n' "$all" | sed -n '/^{/p' | sed -n 1p)
	rest=$(printf '%s\n' "$all" | sed '/^{/d')
	refuse_original() { [ -z "$json" ] || printf '%s\n' "$json"; [ -z "$rest" ] || printf '%s\n' "$rest" >&2; exit "$rc"; }
	[ "$rc" -eq 4 ] || refuse_original
	[ -n "$json" ] || refuse_original
	[ -n "$rest" ] || refuse_original
	if printf '%s\n' "$rest" | grep -qv 'RELEASE_PRODUCT_FLOOR'; then refuse_original; fi
	resolved=$(git rev-parse --verify --quiet "$3^{commit}") || refuse_original
	count=$(printf '%s\n' "$json" | jq -er --arg source "$resolved" 'select(.source_sha == $source and (.count | type == "number") and (.minimum | type == "number") and .count < .minimum) | .count') || refuse_original
	permit=$(release_preflight_emergency "$4" "$1" "$2" "$3" "$count"); prc=$?
	[ "$prc" -ne 1 ] || refuse_original
	if [ "$prc" -ne 0 ]; then
		printf '%s\n' "$json"
		printf '%s\n' "$rest" >&2
		printf 'EMERGENCY_PERMIT_REFUSED: %s\n' "$permit" >&2
		exit 4
	fi
	printf '%s\n' "$json" | jq -c --argjson permit "$permit" '. + {emergency_permit: $permit}'
	printf 'release-preflight: EMERGENCY_ADMISSION: %s of %s product beads admitted by owner permit sha256:%s (expires %s); every other release gate stays\n' \
		"$count" "$(printf '%s\n' "$json" | jq -r .minimum)" "$(printf '%s\n' "$permit" | jq -r .sha256)" "$(printf '%s\n' "$permit" | jq -r .expires_at)" >&2
)
release_preflight_emergency_dir() {
	printf '%s\n' "${OMP_KIT_EMERGENCY_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/omp-kit/release-emergency}"
}
release_preflight_emergency_slug() {
	case "$1" in
		*[!A-Za-z0-9_./-]*|*/*/*|/*|*/|''|*..*) return 1 ;;
		*/*) printf '%s__%s\n' "${1%%/*}" "${1#*/}" ;;
		*) return 1 ;;
	esac
}
release_preflight_emergency_message() {
	# The signed message is the canonical (sorted, compact) permit, so transport whitespace never matters.
	jq -cS . "$1"
}
release_preflight_emergency() (
	# REPOSITORY REPO BASE_TAG SOURCE OBSERVED_COUNT. Owner-signed, single-release, count-only permit:
	# <dir>/signers (ssh allowed-signers, principal omp-kit-owner), <dir>/<owner>__<repo>/v<version>.json + .sig.
	# Sign with: jq -cS . permit.json | ssh-keygen -Y sign -f OWNER_KEY -n omp-kit-emergency-release > permit.json.sig
	# Prints the verified permit summary on stdout. rc 0 valid; 1 no permit present (ordinary refusal stands);
	# 4 permit present but refused, with the failed bindings named on stdout.
	repository=$1; repo=$2; base_tag=$3; source=$4; count=$5
	dir=$(release_preflight_emergency_dir) || exit 1
	slug=$(release_preflight_emergency_slug "$repository") || { printf 'repository %s is not owner/name\n' "$repository"; exit 4; }
	version=$(git -C "$repo" show "$source:package.json" 2>/dev/null | jq -er '.version | select(type == "string" and test("^[0-9]+\\.[0-9]+\\.[0-9]+$"))') || exit 1
	permit="$dir/$slug/v$version.json"; sig="$permit.sig"; signers="$dir/signers"
	[ -f "$permit" ] || exit 1
	if ! [ -f "$sig" ] || ! [ -f "$signers" ]; then printf 'permit lacks its signature or the owner signers file\n'; exit 4; fi
	message=$(release_preflight_emergency_message "$permit") || { printf 'permit is not JSON\n'; exit 4; }
	printf '%s\n' "$message" | ssh-keygen -Y verify -f "$signers" -I omp-kit-owner -n omp-kit-emergency-release -s "$sig" >/dev/null 2>&1 ||
		{ printf 'permit signature is not the owner signature\n'; exit 4; }
	base_sha=$(git -C "$repo" rev-parse --verify --quiet "refs/tags/$base_tag^{commit}") || base_sha=none
	source_sha=$(git -C "$repo" rev-parse --verify --quiet "$source^{commit}") || source_sha=none
	actor=${GITHUB_ACTOR:-$(id -un)}
	bad=$(printf '%s\n' "$message" | jq -r --arg repository "$repository" --arg version "$version" --arg base_tag "$base_tag" \
		--arg base_sha "$base_sha" --arg source_sha "$source_sha" --arg actor "$actor" --argjson count "$count" '
		def stamp: type == "string" and test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$");
		def epoch: try fromdateiso8601 catch null;
		(.issued_at | epoch) as $issued | (.expires_at | epoch) as $expires
		| [ (if (keys | sort) == ["actors","base_sha","base_tag","expires_at","issued_at","product_beads","reason","repository","schema","source_sha","version"] then empty else "fields" end),
		    (if .schema == 1 then empty else "schema" end),
		    (if .repository == $repository then empty else "repository" end),
		    (if .version == $version then empty else "version" end),
		    (if .base_tag == $base_tag then empty else "base_tag" end),
		    (if .base_sha == $base_sha then empty else "base_sha" end),
		    (if .source_sha == $source_sha then empty else "source_sha" end),
		    (if .product_beads == $count then empty else "product_beads" end),
		    (if (.reason | type == "string" and length >= 12 and length <= 500) then empty else "reason" end),
		    (if (.actors | type == "array" and length >= 1 and length <= 3 and all(type == "string" and length > 0) and index($actor) != null) then empty else "actor" end),
		    (if (.issued_at | stamp) and (.expires_at | stamp) and $issued != null and $expires != null
		        and $issued <= now and now < $expires and ($expires - $issued) <= 259200 then empty else "window" end)
		  ] | join(",")') || { printf 'permit is malformed\n'; exit 4; }
	[ -z "$bad" ] || { printf 'permit does not bind this release: %s\n' "$bad"; exit 4; }
	digest=$(printf '%s\n' "$message" | { sha256sum 2>/dev/null || shasum -a 256; } | cut -d' ' -f1)
	printf '%s\n' "$message" | jq -c --arg sha256 "$digest" '{sha256: $sha256, version, reason, expires_at, source_sha, base_tag, product_beads}'
)
release_preflight_emergency_marker() {
	# FLOOR_JSON. The draft-body line that binds a published draft to the exact permit that admitted it.
	# Only the floor's JSON line counts; any other output (a cadence note) is not a permit.
	digest=$(printf '%s\n' "$1" | sed -n '/^{/p' | jq -r '.emergency_permit.sha256? // empty' 2>/dev/null) || digest=''
	[ -z "$digest" ] || printf 'Emergency release permit: sha256:%s\n' "$digest"
}
release_preflight_emergency_draft() {
	# FLOOR_JSON DRAFT_JSON (a release object or the array holding it). A changed draft that lost the marker refuses.
	marker=$(release_preflight_emergency_marker "$1") || return 1
	[ -n "$marker" ] || return 0
	jq -e --arg marker "$marker" '(if type == "array" then .[0] else . end | .body // "") | split("\n") | index($marker) != null' "$2" >/dev/null || {
		printf 'EMERGENCY_DRAFT_CHANGED: draft body does not record "%s"; draft stays unpublished\n' "$marker" >&2
		return 4
	}
}
release_preflight_emergency_install() (
	# REPOSITORY. Hosted runners: write the owner's permit, signature and signers from admin-only repository
	# variables into OMP_KIT_EMERGENCY_DIR. Nothing configured means the ordinary floor applies unchanged.
	[ -n "${EMERGENCY_RELEASE_PERMIT:-}" ] || { printf 'no emergency permit configured\n'; exit 0; }
	if [ -z "${EMERGENCY_RELEASE_PERMIT_SIG:-}" ] || [ -z "${EMERGENCY_RELEASE_SIGNERS:-}" ]; then printf 'emergency permit lacks its signature or signers\n' >&2; exit 4; fi
	dir=$(release_preflight_emergency_dir) || exit 1
	slug=$(release_preflight_emergency_slug "$1") || { printf 'repository %s is not owner/name\n' "$1" >&2; exit 4; }
	version=$(printf '%s' "$EMERGENCY_RELEASE_PERMIT" | jq -er '.version | select(type == "string" and test("^[0-9]+\\.[0-9]+\\.[0-9]+$"))') || { printf 'emergency permit has no version\n' >&2; exit 4; }
	mkdir -p "$dir/$slug" || exit 1
	printf '%s' "$EMERGENCY_RELEASE_PERMIT" >"$dir/$slug/v$version.json"
	printf '%s\n' "$EMERGENCY_RELEASE_PERMIT_SIG" >"$dir/$slug/v$version.json.sig"
	printf '%s\n' "$EMERGENCY_RELEASE_SIGNERS" >"$dir/signers"
	printf 'emergency permit for v%s installed; the shared verifier still decides\n' "$version"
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
	release_preflight_product_beads "$2" "$base" "$3" "$1"
}
release_preflight_releases() {
	# VERSION RELEASES_JSON [SOURCE_COMMIT].
	# DRAFTRESUME1 (ompkit-00wac): the third argument admits THIS run's own draft for the same tag, so an
	# interrupted upload is finishable instead of stranded by the row the same run just created. It is not a
	# general amnesty: more than one row, a published release, a prerelease, or a draft built from a different
	# source is still refused, and the draft must carry the exact `Release-Source: <sha>` line the cut wrote.
	rows="$(jq --arg t "v$1" '[.[][] | select(.tag_name == $t)]' "$2")" || return 1
	if [ "$(printf '%s\n' "$rows" | jq 'length')" != 0 ]; then
		admit=0
		if [ "$(printf '%s\n' "$rows" | jq 'length')" = 1 ] &&
			printf '%s\n' "$rows" | jq -e '.[0].draft == true and (.[0].prerelease != true)' >/dev/null; then
			# A draft this run wrote carries the marker line.
			if [ -n "${3:-}" ] &&
				printf '%s\n' "$rows" | jq -e --arg s "$3" '(.[0].body // "") | split("\n") | index("Release-Source: " + $s) != null' >/dev/null; then
				admit=1
			fi
			# A draft that predates the marker binds by TAG instead: the fourth argument says the caller has
			# already proved origin's tag names exactly this source (verify_release_tag), so a single draft row
			# for that tag cannot belong to a different source's run. Without one of these two bindings the row
			# is refused, so this is not a general amnesty for any draft of the version.
			[ "${4:-0}" = 1 ] && admit=1
		fi
		[ "$admit" = 1 ] || { printf 'a release or draft for v%s already exists\n' "$1"; return 1; }
	fi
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

release_preflight_ci() (
	repository=$1
	sha=$2
	case "$sha" in *[!0-9a-f]*|'') printf 'CI_NOT_GREEN sha=%s reason=invalid-source\n' "$sha"; exit 1 ;; esac
	[ "${#sha}" = 40 ] || { printf 'CI_NOT_GREEN sha=%s reason=invalid-source\n' "$sha"; exit 1; }
	overall=0
	for workflow in ci.yml ci-long.yml; do
		# J-2026-12-11-17 / J-2026-12-24-21: only ci.yml gates the tag. The long tier is reported so its
		# state is visible, but a release never waits on it; a red ci.yml still refuses, and so does a
		# missing or unreadable one.
		required=1
		if [ "$workflow" = ci-long.yml ]; then required=0; fi
		if ! runs=$(gh run list --repo "$repository" --workflow "$workflow" --commit "$sha" --branch main --event push \
			--limit 20 --json databaseId,headSha,headBranch,status,conclusion,event); then
			printf 'CI_NOT_GREEN sha=%s workflow=%s: could not read GitHub\n' "$sha" "$workflow"
			if [ "$required" = 1 ]; then overall=1; fi
			continue
		fi
		# A dispatch may test inputs other than the run's commit. Only actual main pushes count.
		record=$(printf '%s\n' "$runs" | jq -er --arg sha "$sha" '
			[.[] | select(.headSha == $sha and .headBranch == "main" and .event == "push")]
			| max_by(.databaseId)
			| select((.databaseId | type) == "number" and .databaseId > 0 and (.status | type) == "string")
			| [.databaseId, .status, (if (.conclusion // "") == "" then "none" else .conclusion end)]
			| @tsv
		' 2>/dev/null) || {
			printf 'CI_NOT_GREEN sha=%s workflow=%s: no exact main run\n' "$sha" "$workflow"
			if [ "$required" = 1 ]; then overall=1; fi
			continue
		}
		IFS="$(printf '\t')" read -r id status conclusion <<EOF
$record
EOF
		if [ "$status:$conclusion" = completed:success ]; then
			printf 'CI_GREEN sha=%s workflow=%s run=%s conclusion=success\n' "$sha" "$workflow" "$id"
			continue
		fi
		if [ "$required" = 0 ]; then
			printf 'CI_LONG_ADVISORY sha=%s workflow=%s run=%s status=%s conclusion=%s\n' "$sha" "$workflow" "$id" "$status" "$conclusion"
			continue
		fi
		printf 'CI_NOT_GREEN sha=%s workflow=%s run=%s status=%s conclusion=%s\n' "$sha" "$workflow" "$id" "$status" "$conclusion"
		case "$status" in
			queued|in_progress|waiting|pending|requested) [ "$overall" -ne 0 ] || overall=75 ;;
			*) overall=1 ;;
		esac
	done
	exit "$overall"
)

check=${1:-}
[ "$#" -eq 0 ] || shift
case "$check" in
	version|signing|attestation|releases|export|next_version|ci|product_beads|current_product_beads|cadence|hotfix_decision|emergency|emergency_marker|emergency_draft|emergency_install)
		"release_preflight_$check" "$@" ;;
	*) printf 'release-preflight: expected version|signing|attestation|releases|export|next_version|ci|product_beads|current_product_beads|cadence|hotfix_decision|emergency|emergency_marker|emergency_draft|emergency_install\n' >&2; exit 2 ;;
esac

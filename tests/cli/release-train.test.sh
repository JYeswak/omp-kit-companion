#!/bin/sh
# release-train.test.sh — RELTRAIN1 (ompkit-v66l) train decision contract.
# Every verdict comes from the exit code plus the complete output. Planted
# negatives: red CI, running CI and superseded SHAs must never tag; a
# candidate bound to another SHA/version/ship set must never verify; a
# superseded version must never take Latest.
set -u
# shellcheck source=tests/cli/git-env-fixtures.sh
. "$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)/git-env-fixtures.sh"

TRAIN=$(CDPATH='' cd -- "$(dirname -- "$0")/../../scripts" && pwd)/release-train.sh
REPO_TMP=$(CDPATH='' cd -- "$(dirname -- "$0")/../../var/agent-tmp" && pwd)
# shellcheck source=scripts/kitlib-tmp.sh
. "$REPO_TMP/../../scripts/kitlib-tmp.sh"
printenv TMPDIR >/dev/null || KITLIB_TMP_ROOT=$REPO_TMP
kitlib_tmp TMP release-train-test || exit 1

# bump stamps the selected repo's README; the suite's own README must come through byte-identical.
KIT_README_SUM=$(cksum < "$REPO_TMP/../../README.md")

pass=0
fail=0

check() { # name expected_rc actual_rc output [pattern...]
	name=$1; want=$2; got=$3; out=$4; shift 4
	ok=1
	[ "$got" = "$want" ] || ok=0
	for pattern in "$@"; do
		printf '%s' "$out" | grep -q -- "$pattern" || ok=0
	done
	if [ "$ok" = "1" ]; then pass=$((pass + 1)); printf 'ok %s\n' "$name";
	else fail=$((fail + 1)); printf 'FAIL %s (rc=%s want=%s out=%s)\n' "$name" "$got" "$want" "$out"; fi
}

SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
HEAD=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb

# 1. the qualified frontier may enter final-artifact qualification
out=$(sh "$TRAIN" decide --conclusion success --run-status completed --sha "$HEAD" --qualified-sha "$HEAD" 2>&1); rc=$?
check "decide: qualified source proceeds" 0 "$rc" "$out" "DECIDE=qualify" "$HEAD"

# 2. planted: red CI is never tagged
out=$(sh "$TRAIN" decide --conclusion failure --run-status completed --sha "$HEAD" --qualified-sha "$HEAD" 2>&1); rc=$?
check "decide: red CI never tagged" 4 "$rc" "$out" "DECIDE=skip" "red-ci-never-tagged"

# 3. planted: cancelled CI is never tagged
out=$(sh "$TRAIN" decide --conclusion cancelled --run-status completed --sha "$HEAD" --qualified-sha "$HEAD" 2>&1); rc=$?
check "decide: cancelled CI never tagged" 4 "$rc" "$out" "DECIDE=skip" "red-ci-never-tagged"

# 4. planted: a still-running CI is never tagged
out=$(sh "$TRAIN" decide --conclusion success --run-status in_progress --sha "$HEAD" --qualified-sha "$HEAD" 2>&1); rc=$?
check "decide: running CI never tagged" 4 "$rc" "$out" "DECIDE=skip" "running-ci-never-tagged"

# 5. only a genuinely newer qualified source supersedes the earlier source
out=$(sh "$TRAIN" decide --conclusion success --run-status completed --sha "$SHA" --qualified-sha "$HEAD" 2>&1); rc=$?
check "decide: superseded SHA skipped" 4 "$rc" "$out" "DECIDE=skip" "superseded-by-newer-green"

# 6. next patch after the max tag
out=$(printf 'v0.2.18\nv0.2.20\nv0.2.19\n' | sh "$TRAIN" next-version --tags-only 2>&1); rc=$?
check "next-version: max plus one" 0 "$rc" "$out" "0.2.21"

# 7. legacy non-semver tags are ignored, not parsed
out=$(printf 'omp-kit v0.2.3\nv0.2.5\nv0.2.15\n' | sh "$TRAIN" next-version --tags-only 2>&1); rc=$?
check "next-version: legacy tags ignored" 0 "$rc" "$out" "0.2.16"

# 8. planted: ls-remote full ref lines are accepted
out=$(printf 'abc123\trefs/tags/v0.2.20\ndef456\trefs/tags/v0.2.20^{}\n' | sh "$TRAIN" next-version --tags-only 2>&1); rc=$?
check "next-version: ls-remote ref lines" 0 "$rc" "$out" "0.2.21"

# 9. planted: no parseable tag refuses instead of guessing
out=$(printf 'omp-kit v0.2.3\n' | sh "$TRAIN" next-version --tags-only 2>&1); rc=$?
check "next-version: no tag refuses" 4 "$rc" "$out" "no parseable"
# orphaned-version planted case: the changelog section is newer than the latest tag
BUMP_FIXTURE="$TMP/orphan-version"
mkdir -p "$BUMP_FIXTURE/changelog.d"
cat > "$BUMP_FIXTURE/CHANGELOG.md" <<'CHANGELOG'
# Changelog

## [Unreleased]

### Fixed

- A new release entry.

## [0.2.32] - 2026-10-12

### Fixed

- Existing untagged bump.

## [0.2.31] - 2026-10-11

### Fixed

- Previous tagged release.
CHANGELOG
cat > "$BUMP_FIXTURE/package.json" <<'JSON'
{
	"name": "omp-kit-companion",
	"version": "0.2.32",
	"omp": {
		"name": "omp-kit-companion",
		"version": "0.2.32"
	}
}
JSON
printf '# Fixture\n\n<!-- kit-release:start -->\nCurrent release: v0.2.32\n<!-- kit-release:end -->\n' > "$BUMP_FIXTURE/README.md"
printf '### Fixed\n- New train entry.\n' > "$BUMP_FIXTURE/changelog.d/ompkit-fp72.65.2.md"
git -C "$BUMP_FIXTURE" init -q
mkdir -p "$BUMP_FIXTURE/hooks"
git -C "$BUMP_FIXTURE" config core.hooksPath "$BUMP_FIXTURE/hooks"
git -C "$BUMP_FIXTURE" config user.name "Release Train Fixture"
git -C "$BUMP_FIXTURE" config user.email "release-train@example.invalid"
git -C "$BUMP_FIXTURE" add CHANGELOG.md README.md package.json changelog.d/ompkit-fp72.65.2.md
git -C "$BUMP_FIXTURE" commit -qm "fixture baseline [test]"
git -C "$BUMP_FIXTURE" tag v0.2.31
printf 'v0.2.31\n' > "$TMP/orphan-tags.txt"
(cd "$BUMP_FIXTURE" && sh "$TRAIN" next-version < "$TMP/orphan-tags.txt" > "$TMP/orphan-version.out" 2> "$TMP/orphan-version.err")
rc=$?
version=$(cat "$TMP/orphan-version.out")
out=$(cat "$TMP/orphan-version.err")
check "next-version: untagged changelog section advances" 0 "$rc" "$out" "VERSION-DECISION" "basis=changelog" "version=0.2.33"
if [ "$version" = "0.2.33" ]; then
	pass=$((pass + 1)); printf 'ok next-version: exact release version\n'
else
	fail=$((fail + 1)); printf 'FAIL next-version: exact release version (got=%s)\n' "$version"
fi
out=$(sh "$TRAIN" bump --version "$version" --date 2026-10-13 --repo "$BUMP_FIXTURE" 2>&1); rc=$?
check "bump: untagged changelog section promotes next version" 0 "$rc" "$out" "BUMP=committed" "version=0.2.33"
if grep -F -x -q '## [0.2.33] - 2026-10-13' "$BUMP_FIXTURE/CHANGELOG.md" \
	&& jq -e '.version == "0.2.33" and .omp.version == "0.2.33"' "$BUMP_FIXTURE/package.json" >/dev/null; then
	pass=$((pass + 1)); printf 'ok bump: release section and package versions\n'
else
	fail=$((fail + 1)); printf 'FAIL bump: release section or package versions differ\n'
fi
printf 'v0.2.34\n' > "$TMP/newer-tags.txt"
(cd "$BUMP_FIXTURE" && sh "$TRAIN" next-version < "$TMP/newer-tags.txt" > "$TMP/newer-version.out" 2> "$TMP/newer-version.err")
rc=$?
version=$(cat "$TMP/newer-version.out")
out=$(cat "$TMP/newer-version.err")
check "next-version: higher tag beats changelog section" 0 "$rc" "$out" "basis=tags" "max_tag=0.2.34" "max_changelog=0.2.33"
if [ "$version" = "0.2.35" ]; then
	pass=$((pass + 1)); printf 'ok next-version: exact higher-tag version\n'
else
	fail=$((fail + 1)); printf 'FAIL next-version: exact higher-tag version (got=%s)\n' "$version"
fi



# 10. candidate proof plus index verify for the exact version and SHA
cat > "$TMP/proof.json" <<'JSON'
{"source_sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "version": "0.2.21",
 "certified_platforms": ["linux-x64-gnu", "darwin-arm64-none", "linux-arm64-gnu"]}
JSON
cat > "$TMP/index.json" <<'JSON'
{"source_tag": "v0.2.21",
 "assets": {"darwin-arm64-none": {}, "linux-arm64-gnu": {}, "linux-x64-gnu": {}}}
JSON
out=$(sh "$TRAIN" verify-candidate --proof "$TMP/proof.json" --index "$TMP/index.json" --version 0.2.21 --sha "$SHA" 2>&1); rc=$?
check "verify-candidate: exact match verifies" 0 "$rc" "$out" "CANDIDATE=verified"

# 11. planted: proof bound to another SHA never verifies
out=$(sh "$TRAIN" verify-candidate --proof "$TMP/proof.json" --index "$TMP/index.json" --version 0.2.21 --sha "$HEAD" 2>&1); rc=$?
check "verify-candidate: wrong SHA refused" 4 "$rc" "$out" "different sha"

# 12. planted: intel-probe-only ship set never verifies
cat > "$TMP/proof-intel.json" <<'JSON'
{"source_sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "version": "0.2.21",
 "certified_platforms": ["darwin-arm64-none", "darwin-x64-none", "linux-x64-gnu"]}
JSON
out=$(sh "$TRAIN" verify-candidate --proof "$TMP/proof-intel.json" --index "$TMP/index.json" --version 0.2.21 --sha "$SHA" 2>&1); rc=$?
check "verify-candidate: wrong ship set refused" 4 "$rc" "$out" "ship set"

# 13. planted: asset map missing a platform never verifies
cat > "$TMP/index-short.json" <<'JSON'
{"source_tag": "v0.2.21", "assets": {"darwin-arm64-none": {}, "linux-x64-gnu": {}}}
JSON
out=$(sh "$TRAIN" verify-candidate --proof "$TMP/proof.json" --index "$TMP/index-short.json" --version 0.2.21 --sha "$SHA" 2>&1); rc=$?
check "verify-candidate: short asset map refused" 4 "$rc" "$out" "asset map"

# 14. planted: proof bound to another version never verifies
cat > "$TMP/proof-version.json" <<'JSON'
{"source_sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "version": "0.2.20",
 "certified_platforms": ["linux-x64-gnu", "darwin-arm64-none", "linux-arm64-gnu"]}
JSON
out=$(sh "$TRAIN" verify-candidate --proof "$TMP/proof-version.json" --index "$TMP/index.json" --version 0.2.21 --sha "$SHA" 2>&1); rc=$?
check "verify-candidate: wrong version refused" 4 "$rc" "$out" "different sha, version"

# 15. newest version takes Latest
out=$(sh "$TRAIN" latest-flag --version 0.2.21 --max-version 0.2.21 2>&1); rc=$?
check "latest-flag: newest takes Latest" 0 "$rc" "$out" "--latest"

# 16. planted: superseded version must not steal Latest
out=$(sh "$TRAIN" latest-flag --version 0.2.21 --max-version 0.2.22 2>&1); rc=$?
check "latest-flag: superseded keeps Latest" 0 "$rc" "$out" "--latest=false"

# 17. idle release lane proceeds
mkdir -p "$TMP/bin"
printf '#!/bin/sh\necho 0\n' > "$TMP/bin/gh"; chmod +x "$TMP/bin/gh"
out=$(GH_BIN="$TMP/bin/gh" sh "$TRAIN" wait-release-idle --repo R --poll 1 --timeout 5 2>&1); rc=$?
check "wait-release-idle: idle proceeds" 0 "$rc" "$out" "RELEASE=idle"

# 17. planted: busy release lane blocks the train
printf '#!/bin/sh\necho 2\n' > "$TMP/bin/gh"; chmod +x "$TMP/bin/gh"
out=$(GH_BIN="$TMP/bin/gh" sh "$TRAIN" wait-release-idle --repo R --poll 1 --timeout 2 2>&1); rc=$?
check "wait-release-idle: busy blocks" 4 "$rc" "$out" "timed out"

# 17b. argv-aware stub: busy via in_progress alone blocks, and the stub models
# gh last-wins (a combined --status pair answers the queued count, here 0).
cat > "$TMP/bin/gh" <<'STUB'
#!/bin/sh
echo "$@" >> "$0.argv"
case "$*" in
	*--status\ in_progress*\ --status\ queued*|*--status\ queued*\ --status\ in_progress*) echo 0 ;;
	*--status\ in_progress*) echo 1 ;;
	*) echo 0 ;;
esac
STUB
chmod +x "$TMP/bin/gh"
rm -f "$TMP/bin/gh.argv"
out=$(GH_BIN="$TMP/bin/gh" sh "$TRAIN" wait-release-idle --repo R --poll 1 --timeout 2 2>&1); rc=$?
check "wait-release-idle: in_progress-only busy blocks" 4 "$rc" "$out" "timed out"
grep -q -- '--status in_progress' "$TMP/bin/gh.argv" || { echo "FAIL: no single in_progress query" >&2; exit 1; }
grep -q -- '--status queued' "$TMP/bin/gh.argv" || { echo "FAIL: no single queued query" >&2; exit 1; }
if grep -q -- '--status in_progress --status queued' "$TMP/bin/gh.argv"; then echo "FAIL: combined statuses query" >&2; exit 1; fi

# 17c. planted: busy via queued alone blocks
cat > "$TMP/bin/gh" <<'STUB'
#!/bin/sh
echo "$@" >> "$0.argv"
case "$*" in
	*--status\ queued*) echo 1 ;;
	*) echo 0 ;;
esac
STUB
chmod +x "$TMP/bin/gh"
rm -f "$TMP/bin/gh.argv"
out=$(GH_BIN="$TMP/bin/gh" sh "$TRAIN" wait-release-idle --repo R --poll 1 --timeout 2 2>&1); rc=$?
check "wait-release-idle: queued-only busy blocks" 4 "$rc" "$out" "timed out"

# Release bump fixture: CHANGELOG [Unreleased] + one fragment + package.json at the old version.
R="$TMP/bump-repo"
mkdir -p "$R/changelog.d" "$R/src"
git -C "$R" init -q
git -C "$R" config user.email "train@example.invalid"
# The train commits on a CI runner; this machine's global commit-msg hooks do not apply to it.
git -C "$R" config core.hooksPath /dev/null
git -C "$R" config user.name "release-train-test"
printf '# Changelog\n\n## [Unreleased]\n\n## [0.2.20] - 2026-10-10\n\n### Fixed\n\n- Old fix.\n' > "$R/CHANGELOG.md"
printf '{\n\t"name": "omp-kit-companion",\n\t"version": "0.2.15",\n\t"omp": {\n\t\t"name": "omp-kit-companion",\n\t\t"version": "0.2.15"\n\t}\n}\n' > "$R/package.json"
printf '# Fixture\n\n<!-- kit-release:start -->\nCurrent release: v0.2.15\n<!-- kit-release:end -->\n' > "$R/README.md"
printf '### Added\n- A shipped feature.\n' > "$R/changelog.d/feat.md"
printf 'code\n' > "$R/src/a.ts"
git -C "$R" add -A && git -C "$R" commit -q -m "feat: a [test]"
green=$(git -C "$R" rev-parse HEAD)

# 18. bump folds, promotes, sets package.json and commits on the green SHA
out=$(sh "$TRAIN" bump --version 0.2.21 --date 2026-10-12 --repo "$R" 2>&1); rc=$?
check "bump: commits the release" 0 "$rc" "$out" "BUMP=committed version=0.2.21" "PROMOTED version=0.2.21"
check "bump: stamps the selected repo's README" 0 0 "$(cat "$R/README.md")" "^Current release: v0.2.21$"
check "bump: the suite's own README is untouched" 0 0 "$(cksum < "$REPO_TMP/../../README.md")" "^$KIT_README_SUM$"
bump=$(git -C "$R" rev-parse HEAD)
meta="$(git -C "$R" log -1 --format=%s "$bump") parent=$(git -C "$R" rev-parse "$bump^") $(jq -r '.version + "/" + .omp.version' "$R/package.json") $(grep -c '^## \[0.2.21\] - 2026-10-12$' "$R/CHANGELOG.md") $(find "$R/changelog.d" -type f | wc -l | tr -d ' ')"
check "bump: subject, parent, versions, section, drained inbox" 0 0 "$meta" "chore: bump version to 0.2.21" "parent=$green" "0.2.21/0.2.21" " 1 0"
check "bump: notes are the promoted section" 0 0 "$(cd "$R" && sh "$(dirname "$TRAIN")/release-notes.sh" notes --version 0.2.21 2>&1)" "### Added" "- A shipped feature."
out=$(cd "$R" && sh "$(dirname "$TRAIN")/release-notes.sh" notes --version 0.2.22 2>&1); rc=$?
check "notes: planted missing section refused" 4 "$rc" "$out" "REFUSED: CHANGELOG.md has no ## \[0.2.22\] section"
# The CI-created bump must pass the same bead-existence consumer as local commits.
git -C "$R" log -1 --format=%B "$bump" > "$TMP/bump-message"
: > "$TMP/hook-beads.db"
cat > "$TMP/hook-br" <<'BR'
#!/bin/sh
id=""
for arg in "$@"; do id=$arg; done
case "$id" in
	ompkit-v66l) exit 0 ;;
	*) exit 3 ;;
esac
BR
chmod +x "$TMP/hook-br"
out=$(BEADS_DB="$TMP/hook-beads.db" BR_BIN="$TMP/hook-br" \
	sh "$(dirname "$TRAIN")/commit-msg-bead.sh" "$TMP/bump-message" 2>&1); rc=$?
check "bump: generated commit passes bead-existence hook" 0 "$rc" "$out"
# 19. a pure bump commit inherits its parent's CI evidence
out=$(sh "$TRAIN" evidence-sha --sha "$bump" --repo "$R" 2>&1); rc=$?
check "evidence-sha: bump inherits parent" 0 "$rc" "$out" "EVIDENCE_SHA=$green REASON=release-bump-parent"
# 20. an ordinary commit uses its own evidence
out=$(sh "$TRAIN" evidence-sha --sha "$green" --repo "$R" 2>&1); rc=$?
check "evidence-sha: ordinary commit exact" 0 "$rc" "$out" "EVIDENCE_SHA=$green REASON=exact"
# 21. planted: a bump-shaped commit (CHANGELOG + both versions) that also changes source inherits nothing
jq --tab '.version = "0.2.22" | .omp.version = "0.2.22"' "$R/package.json" > "$TMP/pkg" && cp "$TMP/pkg" "$R/package.json"
printf '\n## [0.2.22] - 2026-10-13\n\n### Fixed\n\n- Sneak.\n' >> "$R/CHANGELOG.md"
printf 'sneaked\n' > "$R/src/a.ts"
git -C "$R" commit -q -am "chore: bump version to 0.2.22"
sneak=$(git -C "$R" rev-parse HEAD)
out=$(sh "$TRAIN" evidence-sha --sha "$sneak" --repo "$R" 2>&1); rc=$?
check "evidence-sha: planted source change refused inheritance" 0 "$rc" "$out" "EVIDENCE_SHA=$sneak REASON=bump-shape-mismatch"
# 21b. planted: a bump that changes package.json beyond the two version fields inherits nothing
jq --tab '.version = "0.2.23" | .omp.version = "0.2.23" | .description = "sneaked"' "$R/package.json" > "$TMP/pkg" && cp "$TMP/pkg" "$R/package.json"
git -C "$R" commit -q -am "chore: bump version to 0.2.23"
out=$(sh "$TRAIN" evidence-sha --sha "$(git -C "$R" rev-parse HEAD)" --repo "$R" 2>&1); rc=$?
check "evidence-sha: planted extra package.json field refused inheritance" 0 "$rc" "$out" "REASON=bump-shape-mismatch"
# 22. planted: nothing to release -> refused, no commit, no tag
before=$(git -C "$R" rev-parse HEAD)
out=$(sh "$TRAIN" bump --version 0.2.24 --date 2026-10-12 --repo "$R" 2>&1); rc=$?
check "bump: planted nothing-to-release refused" 4 "$rc" "$out" "BUMP=skip REASON=nothing-to-release" "REFUSED: nothing to release"
check "bump: refusal left HEAD and package.json alone" 0 0 "$(git -C "$R" rev-parse HEAD) $(jq -r .version "$R/package.json")" "$before 0.2.23"
# 26. publish-lag: certified tag with a release is published
LAG_FIXTURE="$TMP/lag-repo"
mkdir -p "$LAG_FIXTURE"
git -C "$LAG_FIXTURE" init -q
git -C "$LAG_FIXTURE" config user.name "Lag Fixture"
git -C "$LAG_FIXTURE" config user.email "lag@example.invalid"
printf 'lag\n' > "$LAG_FIXTURE/file.txt"
git -C "$LAG_FIXTURE" add file.txt
git -C "$LAG_FIXTURE" commit -qm "fixture [test]"
LAGSHA=$(git -C "$LAG_FIXTURE" rev-parse HEAD)
git -C "$LAG_FIXTURE" tag v9.9.99
mkdir -p "$TMP/lagbin-ok"
printf '#!/bin/sh\necho {"tagName":"v9.9.99"}\n' > "$TMP/lagbin-ok/gh"; chmod +x "$TMP/lagbin-ok/gh"
out=$(GH_BIN="$TMP/lagbin-ok/gh" sh "$TRAIN" publish-lag --version 9.9.99 --sha "$LAGSHA" --repo "$LAG_FIXTURE" 2>&1); rc=$?
check "publish-lag: certified tag with release is published" 0 "$rc" "$out" "PUBLISH_LAG=published"
# 27. planted: certified tag with no release exits 4
mkdir -p "$TMP/lagbin-missing"
printf '#!/bin/sh\necho "release not found" >&2\nexit 1\n' > "$TMP/lagbin-missing/gh"; chmod +x "$TMP/lagbin-missing/gh"
out=$(GH_BIN="$TMP/lagbin-missing/gh" sh "$TRAIN" publish-lag --version 9.9.99 --sha "$LAGSHA" --repo "$LAG_FIXTURE" 2>&1); rc=$?
check "publish-lag: certified tag without release exits 4" 4 "$rc" "$out" "PUBLISH_LAG=certified-tag-without-release"
# 28. planted: tag naming another SHA exits 4 without calling gh
out=$(GH_BIN=/nonexistent-gh-binary sh "$TRAIN" publish-lag --version 9.9.99 --sha aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --repo "$LAG_FIXTURE" 2>&1); rc=$?
check "publish-lag: tag mismatch exits 4" 4 "$rc" "$out" "PUBLISH_LAG=tag-mismatch"
# 29. untagged version exits 0
out=$(GH_BIN=/nonexistent-gh-binary sh "$TRAIN" publish-lag --version 9.9.98 --sha "$LAGSHA" --repo "$LAG_FIXTURE" 2>&1); rc=$?
check "publish-lag: no tag exits 0" 0 "$rc" "$out" "PUBLISH_LAG=no-tag"

# 30. RT1 signing slice 4/4: publish job downloads per-platform SBOMs and refuses a release with none
YMLDIR=$(CDPATH='' cd -- "$(dirname -- "$0")/../../.github/workflows" && pwd)
pubrange=$(sed -n '/^  publish:/,$p' "$YMLDIR/release-train.yml")
# shellcheck disable=SC2016 # literal $platform in the workflow text
printf '%s' "$pubrange" | grep -q 'sbom-\$platform'; rc1=$?
check "publish: downloads per-platform SBOM artifacts" 0 "$rc1" ""
# shellcheck disable=SC2016 # literal $sbom in the workflow text
printf '%s' "$pubrange" | grep -qF 'test -s "$sbom"'; rc2=$?
check "publish: zero-SBOM release refused" 0 "$rc2" ""
# 31. planted: an attest-index job signs release-index.json with the keyless identity
idxrange=$(sed -n '/^  attest-index:/,/^# Deliberately/p' "$YMLDIR/release.yml")
printf '%s' "$idxrange" | grep -q 'attest-build-provenance'; rc3=$?
printf '%s' "$idxrange" | grep -q 'subject-path: candidate-index/release-index.json'; rc4=$?
check "attest-index: release-index signed keyless" 0 "$((rc3 + rc4))" ""


# 31b. the tag-qualified authority step gates the tag on package.json stating the version
authrange=$(sed -n '/Revalidate exact qualified authority/,/Create only the exact qualified tag/p' "$YMLDIR/release-train.yml")
# shellcheck disable=SC2016 # intentional literal $: expanded later by the evaluated text, not here
printf '%s' "$authrange" | grep -qF 'release-train.sh version-match --version "$VERSION" --sha "$SHA"'; rc5=$?
check "tag-qualified: version-match gates tag creation" 0 "$rc5" ""
# 32. version-match: package.json at the SHA states the tag version
out=$(sh "$TRAIN" version-match --version 0.2.21 --sha "$bump" --repo "$R" 2>&1); rc=$?
check "version-match: equal versions pass" 0 "$rc" "$out" "VERSION_MATCH=exact version=0.2.21"
# 33. planted: stale package.json (0.2.21 tree, 0.2.63 tag) refuses the tag
out=$(sh "$TRAIN" version-match --version 0.2.63 --sha "$bump" --repo "$R" 2>&1); rc=$?
check "version-match: stale package.json refuses tag" 4 "$rc" "$out" "refusing tag" "0.2.21"
# 34. planted: top-level bumped but .omp.version stale refuses the tag
jq '.version = "9.9.9"' "$R/package.json" > "$TMP/pkg-split" && cp "$TMP/pkg-split" "$R/package.json"
git -C "$R" commit -q -am "chore: split versions [test]"
split=$(git -C "$R" rev-parse HEAD)
out=$(sh "$TRAIN" version-match --version 9.9.9 --sha "$split" --repo "$R" 2>&1); rc=$?
check "version-match: split .omp.version refuses tag" 4 "$rc" "$out" "refusing tag"
# 35. planted: missing package.json at the SHA fails closed, never a tag
git -C "$R" rm -q package.json && git -C "$R" commit -q -m "chore: drop manifest [test]"
nopkg=$(git -C "$R" rev-parse HEAD)
out=$(sh "$TRAIN" version-match --version 9.9.9 --sha "$nopkg" --repo "$R" 2>&1); rc=$?
check "version-match: missing package.json fails closed" 4 "$rc" "$out" "missing" "refusing tag"
# 36. bad usage fails loud
out=$(sh "$TRAIN" version-match --version 9.9.9 2>&1); rc=$?
check "version-match: missing sha exits 2" 2 "$rc" "$out" "required"

# RELEASEFLOOR1: the native producer reads committed history, not the worktree.
NOTES="$(dirname -- "$TRAIN")/release-notes.sh"
FLOOR="$TMP/product-floor"
(
	set -e
	mkdir -p "$FLOOR"
	cd "$FLOOR"
	git init -q --template=
	git config user.name 'Release Floor Fixture'
	git config user.email 'release-floor@example.invalid'
	printf '# Changelog\n\n## [Unreleased]\n\n## [0.2.31] - 2026-10-11\n\n- Base.\n' > CHANGELOG.md
	mkdir -p src
	printf 'deleted by a real product change\n' > src/remove-me.ts
	git add CHANGELOG.md src/remove-me.ts
	git commit -qm 'published stable base'
	git tag v0.2.31
	mkdir -p src changelog.d docs/evidence
	add_product() {
		printf 'export const fixture = %s;\n' "$2" > "src/product-$1.ts"
		printf '### Fixed\n- Shipped fixture %s.\n' "$1" > "changelog.d/ompkit-product$1.md"
		git add "src/product-$1.ts" "changelog.d/ompkit-product$1.md"
		# Match the normal authored-message format: prose and own-line Bead
		# in one paragraph, where Git's trailer formatter returns no value.
		message=$(printf 'Verified user-visible behavior in the native fixture.\nAuthored-On: fixture\nBead: ompkit-product%s\nAgent: Fixture' "$1")
		git commit -qm "deliver fixture $1" -m "$message"
	}
	for i in 1 2 3 4 5 6 7 8 9; do add_product "$i" "$i"; done
	printf 'export const fixture = "superseded";\n' > src/product-1.ts
	printf '### Fixed\n- Replaced before publication.\n' > changelog.d/ompkit-overwritten.md
	git add src/product-1.ts changelog.d/ompkit-overwritten.md
	git commit -qm 'later overwritten on the same product path' -m 'Bead: ompkit-overwritten'
	add_product 1 19
	printf '{"version":"0.2.32"}\n' > package.json
	printf '### Changed\n- Prepared next version.\n' > changelog.d/ompkit-release-meta.md
	git add package.json changelog.d/ompkit-release-meta.md
	git commit -qm 'prepare next version' -m 'Bead: ompkit-release-meta'
	printf '{}\n' > docs/evidence/report.json
	printf '### Changed\n- Stored evidence.\n' > changelog.d/ompkit-report.md
	git add docs/evidence/report.json changelog.d/ompkit-report.md
	git commit -qm 'record evidence' -m 'Bead: ompkit-report'
	add_product reverted 99
	git revert --no-edit HEAD >/dev/null
	git rev-parse HEAD > "$TMP/nine"
	printf 'export const second = 10;\n' >> src/product-1.ts
	printf '### Added\n- Two surviving beads share this file.\n' > changelog.d/ompkit-product10.md
	git add src/product-1.ts changelog.d/ompkit-product10.md
	git commit -qm 'deliver same-file product independently' -m 'Bead: ompkit-product10'
	git rev-parse HEAD > "$TMP/ten"
	rm src/remove-me.ts
	printf '### Removed\n- Removed obsolete product file.\n' > changelog.d/ompkit-delete.md
	git add -- src/remove-me.ts changelog.d/ompkit-delete.md
	git commit -qm 'remove obsolete product file' -m 'Bead: ompkit-delete'
	git rev-parse HEAD > "$TMP/eleven"
	git branch v0.2.30 v0.2.31
	git tag v0.2.33
	printf '{"version":"0.2.34"}\n' > package.json
	printf '### Changed\n- Prepared the following version.\n' > changelog.d/ompkit-release-meta2.md
	git add package.json changelog.d/ompkit-release-meta2.md
	git commit -qm 'prepare the following version' -m 'Bead: ompkit-release-meta2'
	printf '{"second":true}\n' > docs/evidence/report2.json
	printf '### Changed\n- Stored more evidence.\n' > changelog.d/ompkit-report2.md
	git add docs/evidence/report2.json changelog.d/ompkit-report2.md
	git commit -qm 'record more evidence' -m 'Bead: ompkit-report2'
	git rev-parse HEAD > "$TMP/zero"
) || exit 1
nine=$(cat "$TMP/nine")
ten=$(cat "$TMP/ten")
out=$(cd "$FLOOR" && sh "$NOTES" product-beads --base-tag v0.2.31 --head "$nine" 2>&1); rc=$?
check "RELEASEFLOOR1: duplicate, metadata, report, revert and overwritten hunk are not counted" 0 "$rc" "$out" '"count":9' '"remaining":0' "$nine"
out=$(cd "$FLOOR" && sh "$NOTES" product-beads --base-tag v0.2.31 --head "$ten" 2>&1); rc=$?
check "RELEASEFLOOR1: ten admit with two surviving beads on the same path" 0 "$rc" "$out" '"count":10' '"remaining":0' '"ompkit-product1","ompkit-product10"' "$ten"
zero=$(cat "$TMP/zero")
out=$(cd "$FLOOR" && sh "$NOTES" product-beads --base-tag v0.2.33 --head "$zero" 2>&1); rc=$?
check "RELEASEFLOOR1: only release metadata and evidence since the tag refuses" 4 "$rc" "$out" '"count":0' '"remaining":1' 'RELEASE_PRODUCT_FLOOR: 0/1 product beads' "$zero"
eleven=$(cat "$TMP/eleven")
BARE="$TMP/floor-bare"
git init -q --bare --template= "$BARE" &&
	git -C "$BARE" fetch -q "$FLOOR" "$eleven" 'refs/tags/v0.2.31:refs/tags/v0.2.31' || exit 1
out=$(cd "$BARE" && sh "$NOTES" product-beads --base-tag v0.2.31 --head "$eleven" 2>&1); rc=$?
check "RELEASEFLOOR1: bare signing mirror attributes an exact retained deletion" 0 "$rc" "$out" '"count":11' '"ompkit-delete"' "$eleven"
out=$(cd "$FLOOR" && sh "$NOTES" product-beads --base-tag v0.2.30 --head "$ten" 2>&1); rc=$?
check "RELEASEFLOOR1: missing base provides no false pass" 1 "$rc" "$out" 'rev-parse'
PREFLIGHT=${RELEASE_PREFLIGHT_MODULE:-"$(dirname -- "$TRAIN")/release-preflight.sh"}
mkdir -p "$TMP/floor-bin"
cat > "$TMP/floor-bin/gh" <<'SH'
#!/bin/sh
[ "$*" = 'api --paginate --slurp repos/example/repo/releases?per_page=100' ] || exit 97
printf '[[{"tag_name":"v0.2.31","draft":false,"prerelease":false},{"tag_name":"%s","draft":%s,"prerelease":false}]]\n' \
	"${FLOOR_NEW_TAG:-v0.2.32}" "${FLOOR_NEW_DRAFT:-true}"
SH
chmod +x "$TMP/floor-bin/gh"
out=$(PATH="$TMP/floor-bin:$PATH" sh "$PREFLIGHT" current_product_beads example/repo "$FLOOR" "$ten" v0.2.31 2>&1); rc=$?
check "RELEASEFLOOR1: publisher admits the same ten; draft does not move base" 0 "$rc" "$out" '"count":10' "$ten"
floorbase=$(git -C "$FLOOR" rev-parse 'v0.2.31^{commit}')
out=$(PATH="$TMP/floor-bin:$PATH" sh "$PREFLIGHT" current_product_beads example/repo "$FLOOR" "$floorbase" v0.2.31 2>&1); rc=$?
check "RELEASEFLOOR1: prior eligible output cannot authorize another SHA" 4 "$rc" "$out" "$floorbase" '"count":0'
out=$(FLOOR_NEW_DRAFT=false PATH="$TMP/floor-bin:$PATH" sh "$PREFLIGHT" current_product_beads example/repo "$FLOOR" "$ten" v0.2.31 2>&1); rc=$?
check "RELEASEFLOOR1: a newly published base invalidates an otherwise eligible allocation" 4 "$rc" "$out" 'RELEASE_PRODUCT_BASE_MOVED' 'v0.2.32'

# EMERGENCYCUT1: an owner-signed permit admits exactly one count-only early release; everything else stays refused.
# The fixture floor is 1 product bead, so the count-only case is the zero-bead head `zero` over base v0.2.33.
EM="$TMP/emergency"
mkdir -p "$EM/example__repo"
ssh-keygen -q -t ed25519 -N '' -f "$TMP/em-owner" && ssh-keygen -q -t ed25519 -N '' -f "$TMP/em-rogue" || exit 1
printf 'omp-kit-owner namespaces="omp-kit-emergency-release" %s\n' "$(cat "$TMP/em-owner.pub")" > "$EM/signers"
zero_sha=$(git -C "$FLOOR" rev-parse "$zero"); base33=$(git -C "$FLOOR" rev-parse 'v0.2.33^{commit}')
stamp() { python3 -c 'import sys, datetime; print((datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=int(sys.argv[1]))).strftime("%Y-%m-%dT%H:%M:%SZ"))' "$1"; }
PERMIT="$EM/example__repo/v0.2.34.json"
mkpermit() { # [jq-filter [signing-key]]: build the exact permit, apply the filter, then sign what results
	jq -n --arg issued "$(stamp -60)" --arg expires "$(stamp 3600)" --arg base "$base33" --arg src "$zero_sha" \
		'{schema:1,repository:"example/repo",version:"0.2.34",base_tag:"v0.2.33",base_sha:$base,source_sha:$src,product_beads:0,reason:"owner-approved early cut J-fixture-1",actors:["fixture-owner"],issued_at:$issued,expires_at:$expires}' |
		jq -c --arg b "$base33" --arg s "$zero_sha" --arg p1 "$(stamp -7200)" --arg p2 "$(stamp -3600)" --arg far "$(stamp 300000)" "${1:-.}" > "$PERMIT"
	jq -cS . "$PERMIT" | ssh-keygen -q -Y sign -f "${2:-$TMP/em-owner}" -n omp-kit-emergency-release > "$PERMIT.sig" 2>/dev/null
}
run_em() { env GITHUB_ACTOR=fixture-owner OMP_KIT_EMERGENCY_DIR="$EM" FLOOR_NEW_TAG=v0.2.33 FLOOR_NEW_DRAFT=false PATH="$TMP/floor-bin:$PATH" sh "$PREFLIGHT" "$@" 2>&1; }
refused() { # name filter-or-- [key]: the signed-then-filtered permit never admits
	mkpermit "$2" ${3:+"$3"}
	out=$(run_em current_product_beads example/repo "$FLOOR" "$zero" v0.2.33); rc=$?
	check "EMERGENCYCUT1: $1" 4 "$rc" "$out" 'RELEASE_PRODUCT_FLOOR: 0/1' 'EMERGENCY_PERMIT_REFUSED'
	printf '%s' "$out" | grep -q emergency_permit && { fail=$((fail + 1)); printf 'FAIL EMERGENCYCUT1: %s admitted\n' "$1"; }
}

rm -f "$PERMIT" "$PERMIT.sig"
out=$(run_em current_product_beads example/repo "$FLOOR" "$zero" v0.2.33); rc=$?
check "EMERGENCYCUT1: no permit leaves the ordinary count refusal" 4 "$rc" "$out" 'RELEASE_PRODUCT_FLOOR: 0/1' '"count":0'
mkpermit
out=$(run_em current_product_beads example/repo "$FLOOR" "$zero" v0.2.33); rc=$?
check "EMERGENCYCUT1: the exact signed permit admits the count-only case and reports the actual count" 0 "$rc" "$out" '"count":0' '"remaining":1' '"emergency_permit":{"sha256"' 'EMERGENCY_ADMISSION: 0 of 1'
floor_json=$(printf '%s\n' "$out" | grep '^{')
check "EMERGENCYCUT1: the admission is one JSON document the hosted jq can read" 1 "$(printf '%s\n' "$floor_json" | wc -l | tr -d ' ')" "$floor_json" '"base_tag":"v0.2.33"'
out=$(run_em product_beads "$FLOOR" v0.2.33 "$zero"); rc=$?
check "EMERGENCYCUT1: an automatic caller that names no repository never consumes the permit" 4 "$rc" "$out" 'RELEASE_PRODUCT_FLOOR: 0/1'
out=$(run_em product_beads "$FLOOR" v0.2.33 "$zero" example/repo); rc=$?
check "EMERGENCYCUT1: the local cutter's pre-tag check shares the verifier" 0 "$rc" "$out" '"emergency_permit"'
refused "wrong repository" '.repository = "other/repo"'
refused "wrong version" '.version = "0.2.35"'
refused "wrong source SHA" ".source_sha = \$b"
refused "wrong base tag" '.base_tag = "v0.2.31"'
refused "wrong base SHA" ".base_sha = \$s"
refused "wrong actor" '.actors = ["someone-else"]'
refused "expired permit" ".issued_at = \$p1 | .expires_at = \$p2"
refused "permit longer than 72 hours" ".expires_at = \$far"
refused "count not matching the observed one" '.product_beads = 3'
refused "extra authority field" '. + {admin: true}'
refused "no reason" '.reason = ""'
refused "signature by another key" . "$TMP/em-rogue"
mkpermit; printf 'garbage\n' > "$PERMIT.sig"
out=$(run_em current_product_beads example/repo "$FLOOR" "$zero" v0.2.33); rc=$?
check "EMERGENCYCUT1: a corrupted signature file" 4 "$rc" "$out" 'EMERGENCY_PERMIT_REFUSED'
mkpermit; rm -f "$PERMIT.sig"
out=$(run_em current_product_beads example/repo "$FLOOR" "$zero" v0.2.33); rc=$?
check "EMERGENCYCUT1: a permit without its signature" 4 "$rc" "$out" 'EMERGENCY_PERMIT_REFUSED' 'lacks its signature'
mkpermit; printf 'not json\n' > "$PERMIT"
out=$(run_em current_product_beads example/repo "$FLOOR" "$zero" v0.2.33); rc=$?
check "EMERGENCYCUT1: a malformed permit" 4 "$rc" "$out" 'EMERGENCY_PERMIT_REFUSED' 'not JSON'
mkpermit; jq -c '.reason = "edited after the owner signed it"' "$PERMIT" > "$PERMIT.edit" && mv "$PERMIT.edit" "$PERMIT"
out=$(run_em current_product_beads example/repo "$FLOOR" "$zero" v0.2.33); rc=$?
check "EMERGENCYCUT1: a permit edited after signing" 4 "$rc" "$out" 'not the owner signature'
# A valid permit never stands in for any other refusal: a moved base, or a head that is not on the base's line.
mkpermit
out=$(env GITHUB_ACTOR=fixture-owner OMP_KIT_EMERGENCY_DIR="$EM" PATH="$TMP/floor-bin:$PATH" sh "$PREFLIGHT" current_product_beads example/repo "$FLOOR" "$zero" v0.2.33 2>&1); rc=$?
check "EMERGENCYCUT1: a valid permit cannot admit a moved published base" 4 "$rc" "$out" 'RELEASE_PRODUCT_BASE_MOVED'
out=$(run_em product_beads "$FLOOR" v0.2.33 "$ten" example/repo); rc=$?
check "EMERGENCYCUT1: a valid permit cannot admit a head that is not on the base line" 1 "$rc" "$out" 'is not an ancestor'
# The draft is bound to the permit that admitted it.
marker=$(sh "$PREFLIGHT" emergency_marker "$floor_json"); rc=$?
check "EMERGENCYCUT1: the admitted cut states the permit digest for its draft" 0 "$rc" "$marker" '^Emergency release permit: sha256:[0-9a-f]\{64\}$'
printf '[{"body":"Notes.\\n\\n%s\\n"}]\n' "$marker" > "$TMP/draft-ok.json"
printf '[{"body":"Notes.\\n\\nEmergency release permit: sha256:%s\\n"}]\n' "$(printf '0%.0s' $(seq 64))" > "$TMP/draft-changed.json"
printf '[{"body":"Notes."}]\n' > "$TMP/draft-bare.json"
out=$(sh "$PREFLIGHT" emergency_draft "$floor_json" "$TMP/draft-ok.json" 2>&1); rc=$?
check "EMERGENCYCUT1: a draft recording the permit digest passes" 0 "$rc" "$out"
out=$(sh "$PREFLIGHT" emergency_draft "$floor_json" "$TMP/draft-changed.json" 2>&1); rc=$?
check "EMERGENCYCUT1: a draft naming another permit digest refuses" 4 "$rc" "$out" 'EMERGENCY_DRAFT_CHANGED'
out=$(sh "$PREFLIGHT" emergency_draft "$floor_json" "$TMP/draft-bare.json" 2>&1); rc=$?
check "EMERGENCYCUT1: a draft that lost the permit digest refuses" 4 "$rc" "$out" 'EMERGENCY_DRAFT_CHANGED'
out=$(sh "$PREFLIGHT" emergency_draft '{"count":10}' "$TMP/draft-bare.json" 2>&1); rc=$?
check "EMERGENCYCUT1: an ordinary cut needs no permit marker" 0 "$rc" "$out"
# Hosted runners write the permit from admin-only repository variables, then the same verifier decides.
HOSTED="$TMP/hosted-emergency"
out=$(env OMP_KIT_EMERGENCY_DIR="$HOSTED" sh "$PREFLIGHT" emergency_install example/repo 2>&1); rc=$?
check "EMERGENCYCUT1: no configured permit installs nothing" 0 "$rc" "$out" 'no emergency permit configured'
mkpermit
out=$(env OMP_KIT_EMERGENCY_DIR="$HOSTED" EMERGENCY_RELEASE_PERMIT="$(cat "$PERMIT")" EMERGENCY_RELEASE_PERMIT_SIG="$(cat "$PERMIT.sig")" \
	EMERGENCY_RELEASE_SIGNERS="$(cat "$EM/signers")" sh "$PREFLIGHT" emergency_install example/repo 2>&1); rc=$?
check "EMERGENCYCUT1: configured variables install the permit" 0 "$rc" "$out" 'v0.2.34 installed'
out=$(env GITHUB_ACTOR=fixture-owner OMP_KIT_EMERGENCY_DIR="$HOSTED" FLOOR_NEW_TAG=v0.2.33 FLOOR_NEW_DRAFT=false PATH="$TMP/floor-bin:$PATH" sh "$PREFLIGHT" current_product_beads example/repo "$FLOOR" "$zero" v0.2.33 2>&1); rc=$?
check "EMERGENCYCUT1: the hosted copy of the permit is admitted by the same verifier" 0 "$rc" "$out" '"emergency_permit"'
out=$(env GITHUB_ACTOR=another-actor OMP_KIT_EMERGENCY_DIR="$HOSTED" FLOOR_NEW_TAG=v0.2.33 FLOOR_NEW_DRAFT=false PATH="$TMP/floor-bin:$PATH" sh "$PREFLIGHT" current_product_beads example/repo "$FLOOR" "$zero" v0.2.33 2>&1); rc=$?
check "EMERGENCYCUT1: a hosted dispatch by an actor the permit does not name refuses" 4 "$rc" "$out" 'permit does not bind this release: actor'

printf '%s pass, %s fail\n' "$pass" "$fail"
[ "$fail" -eq 0 ]

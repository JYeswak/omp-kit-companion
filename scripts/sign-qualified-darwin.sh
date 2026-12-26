#!/usr/bin/env bash
# Used only by the main-only release-signing environment after native qualification.
set -euo pipefail
set +x
umask 077

die() { printf 'HOSTED_DEVELOPER_ID: %s\n' "$*" >&2; exit 4; }
step() { printf 'sign-qualified-darwin: %s\n' "$*" >&2; }
[ "${GITHUB_ACTIONS:-}" = true ] && [ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] &&
  [ "${GITHUB_REF:-}" = refs/heads/main ] && [ "${GITHUB_REPOSITORY:-}" = JYeswak/omp-kit-companion ] &&
  [ "$(uname -s)/$(uname -m)" = Darwin/arm64 ] || die 'requires the protected main workflow on hosted macOS ARM64'
[[ "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ && "${GITHUB_RUN_ATTEMPT:-}" =~ ^[0-9]+$ && -d "${RUNNER_TEMP:-}" ]] ||
  die 'exact workflow attempt and runner scratch are required'

# The always step must be able to recover this attempt's scratch without any
# credentials, even if cancellation interrupted the signer's own EXIT trap.
work="$RUNNER_TEMP/kit-developer-id-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
keychain="$work/signing.keychain-db"
previous_keychains="$work/previous-keychains"
cleanup() {
  if [ -f "$previous_keychains" ]; then
    old=()
    while IFS= read -r saved_path; do [ -z "$saved_path" ] || old+=("$saved_path"); done < "$previous_keychains"
    # A saved list cannot be empty: `security list-keychains -d user -s` with no entry resets to the default login keychain (probe run 51908316167).
    [ "${#old[@]}" -eq 0 ] || security list-keychains -d user -s "${old[@]}" >/dev/null 2>&1 || true
    rm -f -- "$previous_keychains"
  fi
  if [ -f "$keychain" ]; then
    security lock-keychain "$keychain" >/dev/null 2>&1 || true
    security delete-keychain "$keychain" >/dev/null 2>&1 || true
  fi
  rm -rf -- "$work"
}
if [ "$#" = 1 ] && [ "$1" = --cleanup ]; then cleanup; exit; fi
PREFLIGHT=0
if [ "$#" = 1 ] && [ "$1" = --preflight ]; then PREFLIGHT=1
elif [ "$#" != 0 ]; then die 'unexpected signer argument'; fi
case "${SIGNING_MODE:-}" in
  ci-pipeline) [ "${RELEASE_ON_GREEN:-}" = true ] || die 'hosted production signing is off' ;;
  signer-rehearsal)
    [[ "${APPROVED_SHA:-}" =~ ^[0-9a-f]{40}$ && "$APPROVED_SHA" == "${GITHUB_SHA:-}" ]] ||
      die 'rehearsal requires the exact approved main SHA' ;;
  *) die 'invalid signing mode' ;;
esac
[ -n "${VERSION:-}" ] || die 'release version is missing'
[ -n "${APPLE_DEVELOPER_ID_P12_B64:-}" ] && [ -n "${APPLE_DEVELOPER_ID_P12_PASSWORD:-}" ] &&
  [ -n "${APPLE_NOTARY_KEY:-}" ] && [ -n "${APPLE_NOTARY_KEY_ID:-}" ] && [ -n "${APPLE_NOTARY_ISSUER_ID:-}" ] ||
  die 'release-signing environment is missing its dedicated Apple credentials or identifiers'

mkdir -m 700 -- "$work"
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

printf '%s' "$APPLE_DEVELOPER_ID_P12_B64" | base64 -D > "$work/identity.p12"
printf '%s\n' "$APPLE_NOTARY_KEY" > "$work/AuthKey.p8"
unset APPLE_DEVELOPER_ID_P12_B64 APPLE_NOTARY_KEY
keychain_password=$(openssl rand -hex 32)
step 'create and unlock the temporary keychain'
security create-keychain -p "$keychain_password" "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
# The notary wait can run past the default lock interval; keep the keychain unlocked long enough.
security set-keychain-settings -t 3600 -l "$keychain"
# codesign finds the identity by hash, but it needs the keychain on the user search list for the private key.
security list-keychains -d user | sed -e 's/^[[:space:]]*"//' -e 's/"[[:space:]]*$//' > "$previous_keychains"
old=()
while IFS= read -r saved_path; do [ -z "$saved_path" ] || old+=("$saved_path"); done < "$previous_keychains"
step 'add the temporary keychain to the user search list'
if [ "${#old[@]}" -gt 0 ]; then
  security list-keychains -d user -s "$keychain" "${old[@]}"
else
  security list-keychains -d user -s "$keychain"
fi
step 'import the Developer ID identity'
security import "$work/identity.p12" -k "$keychain" -P "$APPLE_DEVELOPER_ID_P12_PASSWORD" \
  -T /usr/bin/codesign >/dev/null
unset APPLE_DEVELOPER_ID_P12_PASSWORD
security set-key-partition-list -S apple-tool:,apple: -s -k "$keychain_password" "$keychain" >/dev/null
unset keychain_password
step 'find the Developer ID identity'
identity=$(security find-identity -v -p codesigning "$keychain" | awk '
  /"Developer ID Application: Joshua Nowak \(XGL9CXRCT5\)"/ { identity=$2; count++ }
  END { if (count != 1) exit 1; print identity }
') || die 'expected exactly one valid Developer ID Application identity for team XGL9CXRCT5'

if [ "$PREFLIGHT" = 1 ]; then
  step 'preflight: sign a copied small binary and verify the signature'
  cp /usr/bin/true "$work/preflight-true"
  codesign --force --keychain "$keychain" --sign "$identity" --options runtime --timestamp "$work/preflight-true"
  codesign --verify --strict "$work/preflight-true"
  step 'preflight: read the notary history with the key (submits nothing)'
  xcrun notarytool history --key "$work/AuthKey.p8" --key-id "$APPLE_NOTARY_KEY_ID" --issuer "$APPLE_NOTARY_ISSUER_ID" >/dev/null
  printf 'HOSTED_DEVELOPER_ID=preflight ok version=%s\n' "$VERSION"
  exit 0
fi

file=$(jq -er --arg version "$VERSION" '.assets["darwin-arm64-none"].filename | select(. == ("omp-kit-v" + $version + "-darwin-arm64-none.tar.gz"))' qualified/release-index.json)
archive="qualified/$file"
index=qualified/release-index.json
entitlements=qualified/entitlements.plist
step 'prepare the members'
python3 scripts/devid_release.py prepare --archive "$archive" --index "$index" --version "$VERSION" \
  --out "$work/signed" > "$work/members.json"
jq -er '.members[] | [.path,.identifier] | @tsv' "$work/members.json" > "$work/members.tsv"
step 'sign the members'
while IFS=$'\t' read -r path identifier; do
  codesign --force --keychain "$keychain" --sign "$identity" --options runtime --timestamp \
    --identifier "$identifier" --entitlements "$entitlements" "$work/signed/$path"
  codesign --verify --strict "$work/signed/$path"
done < "$work/members.tsv"
step 'repack'
python3 scripts/devid_release.py repack --archive "$archive" --index "$index" --version "$VERSION" \
  --signed-dir "$work/signed" --out-archive "$work/$file" --out-index "$work/release-index.json"
step 'verify the signed archive before notarization'
python3 scripts/devid_release.py verify --qualified-archive "$archive" --qualified-index "$index" \
  --signed-archive "$work/$file" --version "$VERSION" --entitlements "$entitlements" --no-notarization
ditto -c -k --keepParent "$work/signed" "$work/notarize.zip"
step 'notarize'
xcrun notarytool submit "$work/notarize.zip" --key "$work/AuthKey.p8" --key-id "$APPLE_NOTARY_KEY_ID" \
  --issuer "$APPLE_NOTARY_ISSUER_ID" --wait --timeout 30m --output-format json > "$work/notary.json"
accepted=$(jq -ec 'select(.status == "Accepted" and (.id | type == "string" and length > 0)) | {id,status}' \
  "$work/notary.json") || die 'Apple did not accept notarization'
step 'finish'
mkdir notarized notarization-proof
printf '%s\n' "$accepted" > notarization-proof/apple-notary.json
mv "$work/$file" "notarized/$file"
printf 'HOSTED_DEVELOPER_ID=notarized version=%s\n' "$VERSION"

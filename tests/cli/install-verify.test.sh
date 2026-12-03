#!/bin/sh
# install-verify.test.sh — RT1 installer attestation contract (rz5.59.3).
# Builds one real archive via package-release.sh. The shared gh subprocess double
# tests installer authority-policy orchestration, not real cryptography.
# Public release signature controls are a separate real-gh smoke.
set -eu
: "${TMPDIR:?set a private test scratch directory}" # tempsafe: guard requires private scratch root, creates nothing
ROOT=$(CDPATH='' cd -- "$(dirname "$0")/../.." && pwd -P)
# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
kitlib_tmp WORK omp-kit-install-verify-test
INSTALL="$ROOT/installer/install.sh"

# Both cases use the actual installer and a local ARM-only index. A Rosetta
# shell must select the ARM asset, but it must not install that unsigned asset.
mkdir -m 700 "$WORK/arch-bin"
cat > "$WORK/arch-bin/uname" <<'SH'
#!/bin/sh
case "$1" in -s) echo Darwin ;; -m) echo x86_64 ;; *) exit 2 ;; esac
SH
cat > "$WORK/arch-bin/sysctl" <<'SH'
#!/bin/sh
[ "$#" -eq 2 ] && [ "$1" = -n ] && [ "$2" = hw.optional.arm64 ] || exit 2
printf '%s\n' "$FIXTURE_ARM64"
SH
chmod +x "$WORK/arch-bin/uname" "$WORK/arch-bin/sysctl"
cat > "$WORK/arm-index.json" <<'JSON'
{"schema_version":1,"version":"1.2.3","source_tag":"v1.2.3","assets":{"darwin-arm64-none":{"os":"darwin","arch":"arm64","libc":"none","filename":"arm64.tar","sha256":"0000000000000000000000000000000000000000000000000000000000000000","manifest_sha256":"0000000000000000000000000000000000000000000000000000000000000000"}}}
JSON
printf 'unsigned fixture\n' > "$WORK/arm64.tar"
platform_case() {
  rc=0
  PATH="$WORK/arch-bin:$ROOT/tests/fixtures/kit-release:$PATH" FIXTURE_ARM64="$1" \
    "$INSTALL" --offline "$WORK/arm64.tar" --index "$2" --version 1.2.3 \
    --prefix "$WORK/unused-prefix" --dry-run > "$WORK/out.log" 2> "$WORK/err.log" || rc=$?
  if [ "$rc" -ne 2 ] || [ -s "$WORK/out.log" ] || [ "$(cat "$WORK/err.log")" != "$3" ] || [ -e "$WORK/unused-prefix" ]; then
    printf 'hw.optional.arm64=%s: rc=%s; stderr=%s\n' "$1" "$rc" "$(cat "$WORK/err.log")" >&2
    return 1
  fi
}
platform_case 0 "$WORK/missing-index" 'omp-kit needs an Apple Silicon Mac or Linux; Intel Macs are not supported'
platform_case 1 "$WORK/arm-index.json" 'installer: refused: KIT_ATTESTATION_BUNDLE_MISSING'
printf 'install-platform: 2 pass 0 fail\n'

mkdir -m 700 "$WORK/assets" "$WORK/home"
PLATFORM="$(/usr/bin/uname -s | tr '[:upper:]' '[:lower:]')-$(/usr/bin/uname -m | sed 's/aarch64/arm64/;s/x86_64/x64/')-$(if [ "$(/usr/bin/uname -s)" = Darwin ]; then printf none; else printf gnu; fi)"
if [ "$(/usr/bin/uname -s)-$(/usr/bin/uname -m)" = Darwin-x86_64 ]; then
  [ "$(/usr/sbin/sysctl -n hw.optional.arm64)" = 1 ] || { echo 'installer archive fixture needs Apple Silicon' >&2; exit 2; }
  PLATFORM=darwin-arm64-none
fi
ASSET=$(TMPDIR="$WORK" "$ROOT/scripts/package-release.sh" --version 1.2.3 --platform "$PLATFORM" --out "$WORK/assets")
printf '%s\n' "$ASSET" > "$WORK/asset.json"
python3 - "$WORK/asset.json" "$WORK/assets/release-index.json" <<'PY'
import json,sys
asset=json.load(open(sys.argv[1]))
key='-'.join(asset[k] for k in ('os','arch','libc'))
with open(sys.argv[2],'w') as out: json.dump({'schema_version':1,'version':'1.2.3','source_tag':'v1.2.3','assets':{key:asset}},out)
PY
ARCHIVE=$(python3 - "$WORK/asset.json" "$WORK/assets" <<'PY'
import json,os,sys
print(os.path.join(sys.argv[2],json.load(open(sys.argv[1]))['filename']))
PY
)
pass=0
fail=0
expect_pass() {
	name=$1; shift
	if "$@" > "$WORK/out.log" 2> "$WORK/err.log"; then pass=$((pass + 1));
	else fail=$((fail + 1)); printf 'FAIL %s: rc!=0 err<<<%s>>>\n' "$name" "$(cat "$WORK/err.log")"; fi
}
expect_refuse() {
	name=$1; shift
	if "$@" > "$WORK/out.log" 2> "$WORK/err.log"; then fail=$((fail + 1)); printf 'FAIL %s: passed, want refusal\n' "$name";
	else pass=$((pass + 1)); fi
}
# Shared policy-enforcing test double: never claim this as live signature proof.
export PATH="$ROOT/tests/fixtures/kit-release:$PATH"
# The installer reads the tag and the bundle store from the public API anonymously; a loopback double answers for it.
. "$ROOT/tests/fixtures/kit-release/github-api.sh"
# shellcheck disable=SC2016 # Resolve the fixture PID when the exit hook runs.
kitlib_tmp_atexit 'github_api_stop; [ -z "${GITHUB_API_PID:-}" ] || wait "$GITHUB_API_PID" 2>/dev/null || :'
github_api_start "$WORK"
# 1. tampered archive (one byte, correct filename) is refused by the hash check (planted)
mkdir -p "$WORK/t2"
TAMPERED="$WORK/t2/$(basename "$ARCHIVE")"
cp "$ARCHIVE" "$TAMPERED"
python3 - "$TAMPERED" <<'PY'
import sys

with open(sys.argv[1], "r+b") as archive:
    archive.seek(100)
    original = archive.read(1)
    if len(original) != 1:
        raise SystemExit("archive is too short for the tamper fixture")
    archive.seek(100)
    archive.write(bytes([original[0] ^ 1]))
PY
printf '{"fixture":true}' > "$TAMPERED.sigstore.json"
expect_refuse tampered-refused env HOME="$WORK/home" "$INSTALL" --offline "$TAMPERED" --index "$WORK/assets/release-index.json" --version 1.2.3 --prefix "$WORK/pfx1" --dry-run
grep -Fq 'archive SHA-256 mismatch or size limit' "$WORK/err.log" || { cat "$WORK/err.log" >&2; exit 1; }
# 2. valid archive plus synthetic accepted bundle reaches the installer dry-run.
printf '{"fixture":true}' > "$ARCHIVE.sigstore.json"
expect_pass bundle-policy-control env HOME="$WORK/home" "$INSTALL" --offline "$ARCHIVE" --index "$WORK/assets/release-index.json" --version 1.2.3 --prefix "$WORK/pfx2" --dry-run
# 3. checksum-correct archive, nonverifying bundle: refuse.
printf '{"fixture":false}' > "$ARCHIVE.sigstore.json"
expect_refuse bundle-bad-refused env HOME="$WORK/home" "$INSTALL" --offline "$ARCHIVE" --index "$WORK/assets/release-index.json" --version 1.2.3 --prefix "$WORK/pfx3" --dry-run
grep -q 'KIT_ATTESTATION_UNVERIFIED' "$WORK/err.log" || { cat "$WORK/err.log" >&2; exit 1; }
rm -f "$ARCHIVE.sigstore.json"
# 4. missing bundle must refuse, even if historical weakening variables are set.
expect_refuse no-bundle-refused env OMP_KIT_ATTEST_OWNER=attacker GH_BIN=/usr/bin/true HOME="$WORK/home" "$INSTALL" --offline "$ARCHIVE" --index "$WORK/assets/release-index.json" --version 1.2.3 --prefix "$WORK/pfx4" --dry-run
grep -q 'KIT_ATTESTATION_BUNDLE_MISSING' "$WORK/err.log" || { cat "$WORK/err.log" >&2; exit 1; }
# 5. no verifier must refuse an otherwise accepted bundle.
printf '{"fixture":true}' > "$ARCHIVE.sigstore.json"
mkdir -m 700 "$WORK/no-verifier-bin"
for utility in python3 dirname uname getconf; do
  ln -s "$(command -v "$utility")" "$WORK/no-verifier-bin/$utility"
done
expect_refuse absent-verifier-refused env PATH="$WORK/no-verifier-bin" HOME="$WORK/home" "$INSTALL" --offline "$ARCHIVE" --index "$WORK/assets/release-index.json" --version 1.2.3 --prefix "$WORK/pfx5" --dry-run
grep -q 'KIT_ATTESTATION_VERIFIER_UNAVAILABLE' "$WORK/err.log" || { cat "$WORK/err.log" >&2; exit 1; }
# No platform utilities: verifier availability is still the first refusal and
# the installer must not try to inspect the index or create the prefix.
mkdir -m 700 "$WORK/python-only"
ln -s "$(command -v python3)" "$WORK/python-only/python3"
expect_refuse absent-verifier-before-platform env PATH="$WORK/python-only" HOME="$WORK/home" "$INSTALL" --offline "$ARCHIVE" --index "$WORK/assets/release-index.json" --version 1.2.3 --prefix "$WORK/pfx6" --dry-run
if [ "$(cat "$WORK/err.log")" != 'installer: KIT_ATTESTATION_VERIFIER_UNAVAILABLE: install GitHub CLI 2.69 or newer from https://cli.github.com; no login is needed' ] || [ -e "$WORK/pfx6" ]; then
  cat "$WORK/err.log" >&2
  exit 1
fi
printf 'install-verify: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" = "0" ]

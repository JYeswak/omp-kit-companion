#!/bin/sh
# Standalone installer: Python 3 stdlib verifies all bytes before executing the candidate.
set -eu
usage() {
  cat <<'USAGE'
Usage: install.sh --version X.Y.Z --index FILE_OR_URL [--offline ARCHIVE] [--prefix ABSOLUTE_DIR] [--dry-run] [--no-color] [--help]
The index supplies integrity hashes; GitHub CLI verifies required Sigstore/SLSA provenance before activation.
An online index must use HTTPS (or loopback HTTP for a local fixture); no network request occurs without --index.
Python 3 and GitHub CLI (gh) are required. Online installs need curl; releases with an attached .sigstore.json use Git for anonymous tag lookup.
Offline archives require a sibling .sigstore.json bundle and online tag authority.
USAGE
}
# Run the shipped verifier from its own directory; its input paths are absolute.
installer() (
  CDPATH='' cd -- "$SCRIPT_DIR" || exit 2
  python3 -I -B ./install.py "$@"
)
version='' index='' archive='' prefix='' dry_run=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --help) usage; exit 0 ;;
    --dry-run) dry_run=1; shift ;;
    --no-color) shift ;;
    --version|--index|--offline|--prefix)
      [ "$#" -ge 2 ] || { usage >&2; exit 2; }
      case "$1" in
        --version) version=$2 ;; --index) index=$2 ;; --offline) archive=$2 ;; --prefix) prefix=$2 ;;
      esac
      shift 2 ;;
    *) usage >&2; exit 2 ;;
  esac
done
if [ -z "$version" ] || [ -z "$index" ]; then
  usage >&2; exit 2
fi
if [ -z "$prefix" ]; then
  [ -n "${HOME:-}" ] || { echo 'installer: HOME is required without --prefix' >&2; exit 2; }
  prefix="$HOME/.local/opt/omp-kit"
fi
command -v python3 >/dev/null 2>&1 || { echo 'installer: Python 3 is required' >&2; exit 2; }
command -v gh >/dev/null 2>&1 || { echo 'installer: KIT_ATTESTATION_VERIFIER_UNAVAILABLE: install GitHub CLI 2.69 or newer from https://cli.github.com; no login is needed' >&2; exit 2; }
SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname "$0")" && pwd -P)
case "$(uname -s)/$(uname -m)" in
  Darwin/arm64) platform=darwin-arm64-none ;;
  Darwin/x86_64)
    # Rosetta reports the shell's architecture, not the hardware's.
    if [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" != 1 ]; then
      echo 'omp-kit needs an Apple Silicon Mac or Linux; Intel Macs are not supported' >&2
      exit 2
    fi
    platform=darwin-arm64-none ;;
  Linux/aarch64) platform=linux-arm64-gnu ;; Linux/x86_64) platform=linux-x64-gnu ;;
  *) echo 'installer: unsupported platform' >&2; exit 2 ;;
esac
case "$platform" in
  linux-*) if ! getconf GNU_LIBC_VERSION >/dev/null 2>&1; then echo 'installer: GNU libc not detected; refusing a GNU build' >&2; exit 2; fi ;;
esac
case "$prefix" in /*) ;; *) echo 'installer: --prefix must be absolute' >&2; exit 2 ;; esac
work=
cleanup() { [ -z "$work" ] || rm -rf -- "$work"; }
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
protocols='=https'
case "$index" in
  https://*|http://127.0.0.1:*/*|http://localhost:*/*|http://\[::1\]:*/*)
    case "$index" in http://*) protocols='=https,http' ;; esac
    command -v curl >/dev/null 2>&1 || { echo 'installer: curl is required for online install' >&2; exit 2; }
    temp_root=${TMPDIR:-/tmp} # tempsafe: standalone installer has no kitlib; only normalizes the root for the private mktemp below
    case "$temp_root" in /*) ;; *) temp_root="$PWD/$temp_root" ;; esac
    work=$(mktemp -d "$temp_root/omp-kit-installer.XXXXXXXX") # tempsafe: standalone installer ships without kitlib-tmp.sh; cleanup owns only this private directory
    chmod 700 "$work"
    curl -q --fail --location --silent --show-error --proto "$protocols" --proto-redir "$protocols" \
      --connect-timeout 10 --max-time 120 --max-filesize 1048576 --output "$work/index.json" "$index"
    source_url=$index; index="$work/index.json" ;;
  http://*) echo 'installer: non-loopback HTTP index refused' >&2; exit 2 ;;
  /*) source_url= ;;
  *) echo 'installer: --index must be an absolute path or HTTPS URL' >&2; exit 2 ;;
esac
case "$archive" in ''|/*) ;; *) archive="$PWD/$archive" ;; esac
mode=install
if [ -z "$archive" ]; then
  [ -n "$work" ] || { echo 'installer: --offline ARCHIVE is required with a local index' >&2; exit 2; }
  filename=$(installer inspect "$index" "$version" "$platform")
  url=${source_url%/*}/$filename
  work=${work:?}
  archive="$work/$filename"
  curl -q --fail --location --silent --show-error --proto "$protocols" --proto-redir "$protocols" \
    --connect-timeout 10 --max-time 600 --max-filesize 268435456 --output "$archive" "$url"
  if status=$(curl -q --location --silent --show-error --proto "$protocols" --proto-redir "$protocols" \
      --connect-timeout 10 --max-time 60 --max-filesize 16777216 --write-out '%{http_code}' \
      --output "$archive.sigstore.json" "$url.sigstore.json"); then
    case "$status" in
      200)
        mode=install-release-sibling ;;
      404)
        # A complete HTTP 404 is the only legacy transition; never retry
        # a malformed, oversized or unverifiable sibling through the API.
        rm -f -- "$archive.sigstore.json"
        installer bundle "$archive" "$version" "$platform"
        ;;
      *) echo "installer: KIT_ATTESTATION_BUNDLE_UNAVAILABLE: release signature download returned HTTP $status" >&2; exit 2 ;;
    esac
  else
    echo 'installer: KIT_ATTESTATION_BUNDLE_UNAVAILABLE: could not download the release signature in full' >&2
    exit 2
  fi
fi
installer "$mode" "$index" "$version" "$platform" "$archive" "$prefix" "$dry_run"

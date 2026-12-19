#!/bin/sh
# release-repro-gate.sh — REPROXM1 (ompkit-hyrqf2, J-2026-12-18-44/-45): the release package must build
# byte-identically on a second machine before any tag or draft exists. Invoked by scripts/release-local.sh
# as stage 4c with: VERSION SOURCE ROOT WORK SRC PLATFORM. The check builds the exact SOURCE commit once
# here and once through rch on every other named host, hashes every output file, and names the first
# differing file and byte offset. A mismatch is REPRO_MISMATCH and refuses the release; there is no override.
# OMP_KIT_REPRO_HOSTS names the machines (default <this host>,contabo-3).
set -eu
[ "$#" -eq 6 ] || { echo "release-repro-gate: usage: VERSION SOURCE ROOT WORK SRC PLATFORM" >&2; exit 2; }
version=$1 source=$2 root=$3 work=$4 src=$5 platform=$6
for value in "$version" "$source" "$root" "$work" "$src" "$platform"; do
	[ -n "$value" ] || { echo "release-repro-gate: REFUSED: a required release input is empty" >&2; exit 4; }
done
hosts="${OMP_KIT_REPRO_HOSTS:-$(hostname -s 2>/dev/null || uname -n),contabo-3}"
artifact="sh scripts/package-release.sh --version $version --platform $platform --out \"\$REPRO_OUT\""
mkdir -p "$root/var/repro"
py=$(command -v python3) || { echo "release-repro-gate: REFUSED: python3 is required for the bounded check" >&2; exit 4; }
if ! "$py" -B "$src/scripts/pysafe.py" run --timeout 2400 -- bun "$src/src/cli.ts" repro check --artifact "$artifact" --hosts "$hosts" \
	--commit "$source" --repo "$root" --receipt "$root/var/repro/live-receipt.json" --json \
	>"$work/repro.json" 2>"$work/repro.stderr"; then
	detail=$(jq -r '.errors[0].message // .mismatch.detail // empty' "$work/repro.json" 2>/dev/null || true)
	[ -n "$detail" ] || detail=$(tail -3 "$work/repro.stderr" 2>/dev/null | tr '\n' ' ')
	echo "REPRO_MISMATCH: v$version $platform does not build byte-identically across $hosts: ${detail:-no detail}; nothing was tagged or published (receipt $root/var/repro/live-receipt.json)" >&2
	exit 4
fi
jq -e '.overall == "MATCH"' "$work/repro.json" >/dev/null 2>&1 || {
	verdict=$(jq -r '.overall // "no verdict"' "$work/repro.json" 2>/dev/null || echo 'no verdict')
	echo "REPRO_MISMATCH: v$version repro check reported $verdict; nothing was tagged or published" >&2
	exit 4
}
echo "repro gate MATCH: $(jq -r '.files' "$work/repro.json") file(s) identical across $hosts"

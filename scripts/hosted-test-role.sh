#!/usr/bin/env bash
# HOSTEDPARITY1: provision ephemeral hosted suite runners from the same pins as the suite judge.
set -euo pipefail
umask 077

root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P)
manifest="$root/scripts/test-role.json"
die() { printf 'HOSTED_ROLE: %s\n' "$*" >&2; exit 25; }
expected='["br","bun","node","npm","python311","regexploit","rch","shellcheck","typescript","typescript-language-server","uv"]'
plan=$(jq -er --argjson expected "$expected" '
  select(.test_role.schema_version == 1 and (.tools | keys) == ($expected | sort))
  | .tools | to_entries[]
  | select(.value.version | strings | test("^[a-zA-Z0-9_./:-]+$"))
  | [.key, .value.version] | @tsv
' "$manifest") || die 'missing, unknown or invalid test-role pins'
declare -a names=() versions=()
while IFS=$'\t' read -r name version; do
  names+=("$name")
  versions+=("$version")
done <<< "$plan"
[ "${#names[@]}" = 11 ] || die 'every test-role tool must have a version'
pin() {
  local i
  for i in "${!names[@]}"; do
    if [ "${names[i]}" = "$1" ]; then printf '%s\n' "${versions[i]}"; return; fi
  done
  die "unknown tool: $1"
}
if [ "${1:-}" = --print-pins ] && [ "$#" = 1 ]; then printf '%s\n' "$plan"; exit 0; fi
[ "$#" = 0 ] || die 'unexpected argument'
if [ "${GITHUB_ACTIONS:-}" != true ] || [ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]; then die 'requires an ephemeral GitHub-hosted runner'; fi
: "${RUNNER_TEMP:?}" "${GITHUB_PATH:?}" "${GITHUB_ENV:?}" "${OMP_VERSION:?}"
case "$OMP_VERSION" in ''|*[!0-9.]*|.*|*.|*..*) die 'invalid OMP compatibility version';; esac
case "$(uname -s)/$(uname -m)" in
  Linux/x86_64) node_platform=linux-x64; bun_platform=linux-x64; br_platform=linux_amd64; native=x86_64-unknown-linux-gnu ;;
  Darwin/arm64) node_platform=darwin-arm64; bun_platform=darwin-aarch64; br_platform=darwin_arm64; native=aarch64-apple-darwin ;;
  *) die 'unsupported hosted test-role platform';;
esac

case "$node_platform" in
  linux-x64)
    if ! command -v docker >/dev/null || ! docker info >/dev/null 2>&1; then
      die "shellcheck: hosted Docker engine unavailable (requires $(pin shellcheck))"
    fi
    ;;
  darwin-arm64)
    # macOS-15 ARM64's published image recipe installs Rosetta. Fail before downloads if the runner drifts.
    /usr/bin/arch -x86_64 /usr/bin/true || die 'shellcheck: hosted runner cannot execute the upstream x86_64 macOS build'
    ;;
esac
role_root="$HOME/.local/share/omp-kit/test-role"
active="$role_root/active"
if [ -e "$active" ] || [ -L "$active" ]; then die 'active role already exists; will not modify it'; fi
mkdir -p "$role_root"
role=$(mktemp -d "$role_root/hosted.XXXXXXXX") # tempsafe: private hosted job state, discarded with the runner
bin="$role/bin"
mkdir "$bin" "$role/node" "$role/cache"
# The fixed-environment suite roles derive state from HOME. Keep hosted
# fixtures' temporary HOME overrides effective instead of sharing runner state.
mkdir -p "$HOME/.local/state" "$HOME/.cache"
chmod 700 "$HOME/.local/state" "$HOME/.cache"
export PATH="$bin:$PATH"
export UV_CACHE_DIR="$role/cache/uv" UV_PYTHON_INSTALL_DIR="$role/python"

fetch() { curl -fsSL --connect-timeout 10 --max-time 90 "$@"; }
checked_asset() {
  local file=$1 url=$2 want=${3:-}
  if [ -z "$want" ]; then want=$(fetch "$url.sha256" | awk 'NR==1 {print $1}'); fi
  fetch -o "$file" "$url"
  if [ "${#want}" != 64 ] || [ "$(shasum -a 256 "$file" | awk '{print $1}')" != "$want" ]; then die "sha256 mismatch: $url"; fi
}
node_version=$(pin node)
node_archive="node-v$node_version-$node_platform.tar.xz"
node_sha=$(jq -er --arg platform "$node_platform" '.test_role.node_sha256[$platform]' "$manifest")
checked_asset "$role/$node_archive" "https://nodejs.org/dist/v$node_version/$node_archive" "$node_sha"
tar -xJf "$role/$node_archive" -C "$role/node" --strip-components=1 --no-same-owner --no-same-permissions
ln -s ../node/bin/node "$bin/node"
node "$role/node/lib/node_modules/npm/bin/npm-cli.js" install --global --prefix "$role" --cache "$role/cache/npm" \
  --ignore-scripts --no-fund --no-audit --fetch-timeout=30000 --fetch-retries=0 \
  "npm@$(pin npm)" "@oh-my-pi/pi-coding-agent@$OMP_VERSION" "typescript@$(pin typescript)" \
  "typescript-language-server@$(pin typescript-language-server)"

bun_version=$(pin bun)
bun_asset="bun-$bun_platform.zip"
bun_url="https://github.com/oven-sh/bun/releases/download/bun-v$bun_version"
bun_sha=$(fetch "$bun_url/SHASUMS256.txt" | awk -v asset="$bun_asset" '$2==asset {print $1}')
[ -n "$bun_sha" ] || die "missing published checksum for $bun_asset"
checked_asset "$role/$bun_asset" "$bun_url/$bun_asset" "$bun_sha"
unzip -q "$role/$bun_asset" -d "$role"
ln -s "../bun-$bun_platform/bun" "$bin/bun"

stage_binary() {
  local tool=$1 url=$2 path
  mkdir "$role/$tool"
  checked_asset "$role/$tool.tar.gz" "$url"
  tar -xzf "$role/$tool.tar.gz" -C "$role/$tool" --no-same-owner --no-same-permissions
  path=$(find "$role/$tool" -type f -name "$tool" -print)
  [ -x "$path" ] || die "$tool: expected one executable in the pinned archive"
  ln -s "$path" "$bin/$tool"
}
br_version=$(pin br)
rch_version=$(pin rch)
stage_binary br "https://github.com/Dicklesworthstone/beads_rust/releases/download/v$br_version/br-$br_version-$br_platform.tar.gz"
stage_binary rch "https://github.com/Dicklesworthstone/remote_compilation_helper/releases/download/v$rch_version/rch-v$rch_version-$native.tar.gz"
stage_binary uv "https://github.com/astral-sh/uv/releases/download/$(pin uv)/uv-$native.tar.gz"

python_version=$(pin python311)
uv python install --no-progress "$python_version"
uv venv --python "$python_version" "$role/regex"
uv pip install --python "$role/regex/bin/python" "regexploit==$(pin regexploit)"
regex_js=$("$role/regex/bin/python" -c 'import pathlib, regexploit; print(pathlib.Path(regexploit.__file__).parent / "bin" / "javascript")')
(cd "$regex_js" && npm install --ignore-scripts --no-fund --no-audit --fetch-timeout=30000 --fetch-retries=0)
for tool in python3.11 regexploit regexploit-js; do ln -s "$role/regex/bin/$tool" "$bin/$tool"; done
image=$(pin shellcheck)
if [ "$node_platform" = darwin-arm64 ]; then
  version=${image##*:v}
  asset="shellcheck-v$version.darwin.x86_64.tar.xz"
  # v0.9.0 predates GitHub's asset digests. Pin the bytes of the official release's macOS archive.
  checked_asset "$role/$asset" "https://github.com/koalaman/shellcheck/releases/download/v$version/$asset" \
    7d3730694707605d6e60cec4efcb79a0632d61babc035aa16cda1b897536acf5
  mkdir "$role/shellcheck"
  tar -xJf "$role/$asset" -C "$role/shellcheck" --strip-components=1 --no-same-owner --no-same-permissions
  ln -s ../shellcheck/shellcheck "$bin/shellcheck"
else
  if ! docker image inspect "$image" >/dev/null 2>&1; then
    # decision: retry the pinned image pull once under a 60s bound; reason: a Docker Hub refusal canceled the role shard; who: FoggyTower; when: 2026-12-24
    for attempt in 1 2; do
      if python3 -B scripts/pysafe.py run --timeout 60 -- docker pull "$image"; then break; fi
      echo "docker pull attempt ${attempt}/2 failed" >&2
      sleep 5
    done
    docker image inspect "$image" >/dev/null 2>&1 || die "cannot install pinned shellcheck image $image"
  fi
fi

# GITHUB_PATH alone is not enough: the suite judge resets PATH to the active role and fixed system dirs.
ln -s "$role" "$active"
if ! PYTHONPATH="$root/scripts" python3 -B -m full-suite-remote runtime --root "$root" --check-role; then
  die 'fixed-environment role verification failed; no suites started'
fi
printf '%s\n' "$active/bin" >> "$GITHUB_PATH"
# Read this step's complete environment command file before reporting readiness.
if grep -Eq '^XDG_(STATE|CACHE)_HOME(=|<<)' "$GITHUB_ENV"; then
  die 'hosted test role must not override HOME-relative state or cache for subsequent steps'
fi
printf 'HOSTED_ROLE=verified platform=%s\n' "$node_platform"

#!/bin/sh
# install-block.test.sh — README install contract (INSTALLVER1 ompkit-fp72.135.1.11, OUTSIDERONE1 ompkit-fp72.135.1.17).
# Both README blocks must execute the one real bootstrap, not a drifting copy.
# Default checks retain no-login/manual setup and the installer API refusal.
# --hw11 runs one behavioral case against the literal commands in both blocks.
# shellcheck source=tests/cli/git-env-fixtures.sh
. "$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)/git-env-fixtures.sh"
set -u

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
README="$ROOT/README.md"
REPO_TMP="$ROOT/var/agent-tmp"
# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
KITLIB_TMP_ROOT=${TMPDIR:-$REPO_TMP} # tempsafe: selects the kitlib_tmp root, keeps repo-tmp fallback
kitlib_tmp TMP install-block-test || exit 1

pass=0
fail=0
ok() { pass=$((pass + 1)); }
bad() { fail=$((fail + 1)); printf 'FAIL %s\n' "$1"; }

IFS= read -r ONE <<'EOF'
sh -c 'command -v curl >/dev/null 2>&1 || { echo "install: curl is required" >&2; exit 127; }; tag=$(curl -fsSI -o /dev/null -w "%{redirect_url}" https://github.com/JYeswak/omp-kit-companion/releases/latest); bootstrap=$(curl -fsSL --proto "=https" --proto-redir "=https" --connect-timeout 10 --max-time 30 --max-filesize 1048576 https://raw.githubusercontent.com/JYeswak/omp-kit-companion/main/installer/get.sh) && test -n "$tag" && test -n "$bootstrap" && printf "%s\n" "$bootstrap" | sh -s -- "${tag##*/}"'
EOF

# 1. Extract the ```sh blocks that run get.sh: there are two, and each is exactly the one documented command.
awk '/^```sh$/ { buf=""; inblock=1; next }
     inblock { buf = buf $0 "\n"; if ($0 == "```") { if (buf ~ /installer\/get\.sh/) printf "%s", buf; inblock=0 } }' \
  "$README" > "$TMP/blocks.txt"
nblocks=$(grep -vc '^```$' "$TMP/blocks.txt" || true)
if [ "${nblocks:-0}" = "2" ]; then ok; else bad "expected 2 one-line install blocks, found ${nblocks:-0}"; fi
distinct=$(grep -v '^```$' "$TMP/blocks.txt" | sort -u)
others=$(grep -vxF -e "$ONE" -e '```' "$TMP/blocks.txt" | grep -vc '^$' || true)
if [ "$distinct" = "$ONE" ] && [ "${others:-1}" = "0" ]; then ok;
else bad "install blocks are not exactly the one documented command: <<$(cat "$TMP/blocks.txt")>>"; fi

if [ "$#" -ne 0 ]; then
  [ "$#" -eq 2 ] && [ "$1" = "--hw11" ] && [ "$fail" -eq 0 ] || exit 1
  mkdir "$TMP/home" "$TMP/bin"
  ln -s /bin/sh "$TMP/bin/sh"
  cat >"$TMP/curl-fixture" <<'EOF'
#!/bin/sh
if [ "$*" = '-fsSI -o /dev/null -w %{redirect_url} https://github.com/JYeswak/omp-kit-companion/releases/latest' ]; then
  printf '%s\n' 'https://github.com/JYeswak/omp-kit-companion/releases/tag/v9.9.9'
  exit 0
fi
[ "$*" = '-fsSL --proto =https --proto-redir =https --connect-timeout 10 --max-time 30 --max-filesize 1048576 https://raw.githubusercontent.com/JYeswak/omp-kit-companion/main/installer/get.sh' ] || exit 42
printf '%s\n' 'printf "%s\n" "fixture bootstrap executed" >>"$HOME/executions"' 'exit "$INSTALLER_RC"'
exit "$CURL_RC"
EOF
  run_block() {
    block=$1 expected_rc=$2 expected_cause=$3 expected_effect=$4
    status=0
    output=$(/usr/bin/env -i PATH="$TMP/bin" HOME="$TMP/home" CURL_RC="$5" INSTALLER_RC="$6" /bin/sh -c "$block" </dev/null 2>&1) || status=$?
    printf 'bootstrap rc=%s output=%s\n' "$status" "$output"
    [ "$status" -eq "$expected_rc" ] || return 1
    case "$output" in *"$expected_cause"*) ;; *) return 1 ;; esac
    if [ "$expected_effect" = once ]; then
      [ "$(cat "$TMP/home/executions")" = "fixture bootstrap executed" ] || return 1
      rm -f "$TMP/home/executions"
    else
      [ ! -e "$TMP/home/executions" ] || return 1
    fi
  }
  while IFS= read -r block; do
    [ "$block" != '```' ] || continue
    case "$2" in
      bootstrap-ok)
        cp "$TMP/curl-fixture" "$TMP/bin/curl"
        chmod +x "$TMP/bin/curl"
        run_block "$block" 0 '' once 0 0 || exit 1 ;;
      bootstrap-refuses)
        run_block "$block" 127 'install: curl is required' never 0 0 || exit 1
        cp "$TMP/curl-fixture" "$TMP/bin/curl"
        chmod +x "$TMP/bin/curl"
        run_block "$block" 18 '' never 18 0 || exit 1
        run_block "$block" 27 '' once 0 27 || exit 1
        rm -f "$TMP/bin/curl" ;;
      *) exit 2 ;;
    esac
  done <"$TMP/blocks.txt"
  case "$2" in
    bootstrap-ok) echo 'HC-P1 INSTALL_COMMAND_OK' ;;
    bootstrap-refuses) echo 'HC-N1 INSTALL_COMMAND_REFUSED' ;;
  esac
  exit 0
fi

# 2. The command points at a get.sh that exists, and the docs name no gh-login step or removed one-liner.
if [ -f "$ROOT/installer/get.sh" ] && [ -x "$ROOT/installer/get.sh" ]; then ok; else bad "installer/get.sh is missing or not executable"; fi
# shellcheck disable=SC2016 # intentional literal $: README text to look for, not an expansion
for stale in 'gh auth token' 'GH_TOKEN="$(' 'str.removeprefix' 'releases/latest | python3'; do
  if grep -qF -- "$stale" "$README"; then bad "README still documents the removed install step: $stale"; else ok; fi
done
if grep -q 'installed, not logged in\|installed but not logged in' "$README"; then ok; else bad "README does not say gh must be installed but not logged in"; fi
if grep -q '^## Manual install$' "$ROOT/docs/setup.md"; then ok; else bad "docs/setup.md lost the Manual install section the README links to"; fi

# 3. planted: the public API is unreachable while gh is logged out -> the installer never consults gh for the bundle and
# names the network remedy (no login is needed), not a bare code and not `gh auth login`.
mkdir -p "$TMP/ghstub/bin"
cat > "$TMP/ghstub/bin/gh" <<EOF
#!/bin/sh
echo called > "$TMP/gh.called"
echo "gh: To use GitHub CLI in automation, set the GH_TOKEN environment variable." >&2
exit 4
EOF
chmod +x "$TMP/ghstub/bin/gh"
printf 'dummy-archive-bytes' > "$TMP/archive.tar"
OMP_KIT_GITHUB_API=http://127.0.0.1:1
export OMP_KIT_GITHUB_API
if PATH="$TMP/ghstub/bin:$PATH" python3 "$ROOT/installer/install.py" bundle "$TMP/archive.tar" 0.2.62 darwin-arm64-none 2> "$TMP/gh.err"; then
  bad "API unreachable: bundle rc=0"
else
  if grep -q "KIT_ATTESTATION_BUNDLE_UNAVAILABLE" "$TMP/gh.err" \
      && grep -q "no \`gh auth login\` is needed" "$TMP/gh.err" \
      && grep -q "GH_TOKEN" "$TMP/gh.err" \
      && [ ! -e "$TMP/gh.called" ]; then ok;
  else bad "API unreachable: err<<$(cat "$TMP/gh.err")>> gh-called=$([ -e "$TMP/gh.called" ] && echo yes || echo no)"; fi
fi

printf 'install-block: pass=%s fail=%s\n' "$pass" "$fail"
[ "$fail" = "0" ]

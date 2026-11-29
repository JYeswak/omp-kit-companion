#!/bin/sh
set -eu
: "${TMPDIR:?set a private test scratch directory}" # tempsafe: guard requires private scratch root, creates nothing
ROOT=$(CDPATH='' cd -- "$(dirname "$0")/../.." && pwd -P)
# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
kitlib_tmp WORK omp-kit-installer-test
server=
# shellcheck disable=SC2016 # intentional literal $: expanded later by the evaluated text, not here
kitlib_tmp_atexit '[ -z "$server" ] || { kill "$server" 2>/dev/null || :; wait "$server" 2>/dev/null || :; }'
mkdir -m 700 "$WORK/assets" "$WORK/home"
/usr/bin/env -u HOME "$ROOT/installer/install.sh" --help > "$WORK/help.log"
python3 - "$WORK/help.log" <<'PY'
import sys
assert 'Usage: install.sh' in open(sys.argv[1]).read()
PY
# Semantic verifier fixtures, not signature or external source qualification.
python3 -B - "$ROOT/installer/install.py" <<'PY'
import hashlib
import importlib.util
import sys

spec = importlib.util.spec_from_file_location("installer_source_stamp", sys.argv[1])
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)
binary = b"source stamp fixture bytes\n"
members = {"bin/omp-kit": ("file", binary), "release-manifest.json": ("file", b"fixture")}
legacy = {"schema_version": 1, "version": "1.2.3", "source_tag": "v1.2.3",
          "files": [{"path": "bin/omp-kit", "sha256": hashlib.sha256(binary).hexdigest()}]}
installer.verify_manifest(members, legacy, "1.2.3")
for revision in (None, "a" * 40, "b" * 64, False, 123, "", "main", "abc1234",
                 "a" * 39, "b" * 65, "A" * 40, "a" * 40 + "\n",
                 "a" * 63 + "\n", "x" * 1_000_000):
    try:
        installer.verify_manifest(members, dict(legacy, source_revision=revision), "1.2.3")
    except ValueError as error:
        assert str(error) == "release manifest identity mismatch", error
    else:
        raise AssertionError("extra source revision manifest field accepted")
for manifest in (dict(legacy, extra=True), dict(legacy, source_revision="a" * 40, extra=True)):
    try:
        installer.verify_manifest(members, manifest, "1.2.3")
    except ValueError as error:
        assert str(error) == "release manifest identity mismatch", error
    else:
        raise AssertionError("unknown manifest field accepted")
try:
    installer.verify_manifest(dict(members, **{"bin/omp-kit": ("file", b"changed")}),
                              legacy, "1.2.3")
except ValueError as error:
    assert str(error) == "internal file SHA-256 mismatch: bin/omp-kit", error
else:
    raise AssertionError("manifest bypassed byte verification")
PY
ASSET=$(TMPDIR="$WORK" "$ROOT/scripts/package-release.sh" --version 1.2.3 --platform "$(/usr/bin/uname -s | tr '[:upper:]' '[:lower:]')-$(/usr/bin/uname -m | sed 's/aarch64/arm64/;s/x86_64/x64/')-$(if [ "$(/usr/bin/uname -s)" = Darwin ]; then printf none; else printf gnu; fi)" --out "$WORK/assets")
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
# Synthetic verifier policy double for installer mechanics; not live signature proof.
export PATH="$ROOT/tests/fixtures/kit-release:$PATH"
# Offline checks use the anonymous REST double. Online checks below use a real Git tag.
. "$ROOT/tests/fixtures/kit-release/github-api.sh"
github_api_start "$WORK"
printf '{"fixture":true}' > "$ARCHIVE.sigstore.json"
INSTALL="$ROOT/installer/install.sh"
HOME="$WORK/home" "$INSTALL" --offline "$ARCHIVE" --index "$WORK/assets/release-index.json" --version 1.2.3 --prefix "$WORK/prefix" --dry-run > "$WORK/dry.log"
[ ! -e "$WORK/prefix/bin/omp-kit" ]
[ ! -e "$WORK/prefix" ]
python3 -B - "$WORK/home" <<'PY'
from pathlib import Path
import sys
assert not list(Path(sys.argv[1]).iterdir()), "installer dry-run modified fresh HOME"
PY
if HOME="$WORK/home" "$INSTALL" --offline "$ARCHIVE" --index "$WORK/assets/release-index.json" --version 1.2.3-01 --prefix "$WORK/prefix" > "$WORK/invalid-version.log" 2>&1; then
  printf 'invalid numeric prerelease accepted\n' >&2; exit 1
fi
[ ! -e "$WORK/prefix/bin/omp-kit" ]
if HOME="$WORK/home" "$INSTALL" --offline "$ARCHIVE" --index "$WORK/assets/release-index.json" --version 1.2.3 --prefix "$WORK/prefix/../alias" > "$WORK/alias-prefix.log" 2>&1; then
  printf 'non-canonical prefix accepted\n' >&2; exit 1
fi
[ ! -e "$WORK/alias" ]
HOME="$WORK/home" "$INSTALL" --offline "$ARCHIVE" --index "$WORK/assets/release-index.json" --version 1.2.3 --prefix "$WORK/prefix" > "$WORK/installed.log"
(cd "$WORK" && "$WORK/prefix/bin/omp-kit" --info --json > "$WORK/info.json")
python3 - "$WORK/info.json" <<'PY'
import json,sys
info=json.load(open(sys.argv[1]))
assert info['data']['version']=='1.2.3',info
PY
if (cd "$WORK" && HOME="$WORK/home" PATH=/usr/bin:/bin OMP='' OMP_BIN='' OMP_PATH='' OMP_SRC='' "$WORK/prefix/bin/omp-kit" status --json > "$WORK/no-omp.json"); then
  printf 'missing OMP claimed a working status\n' >&2; exit 1
else
  missing_rc=$?
  [ "$missing_rc" -eq 3 ] || { printf 'missing OMP returned rc=%s instead of unavailable\\n' "$missing_rc" >&2; exit 1; }
fi
python3 - "$WORK/no-omp.json" <<'PY'
import json,sys
report=json.load(open(sys.argv[1]))
assert report['ok'] is False and any(error['code']=='OMP_UNAVAILABLE' for error in report['errors']),report
PY
HOME="$WORK/home" "$INSTALL" --offline "$ARCHIVE" --index "$WORK/assets/release-index.json" --version 1.2.3 --prefix "$WORK/prefix" > "$WORK/repeated.log"
[ "$(readlink "$WORK/prefix/bin/omp-kit")" = "../releases/1.2.3/bin/omp-kit" ]
mkdir -m 700 "$WORK/bad"
python3 - "$ARCHIVE" "$WORK/bad/$(basename "$ARCHIVE")" <<'PY'
import sys
buf=bytearray(open(sys.argv[1],'rb').read()); buf[0]^=1
with open(sys.argv[2],'wb') as out: out.write(buf)
PY
cp "$ARCHIVE.sigstore.json" "$WORK/bad/$(basename "$ARCHIVE").sigstore.json"
if HOME="$WORK/home" "$INSTALL" --offline "$WORK/bad/$(basename "$ARCHIVE")" --index "$WORK/assets/release-index.json" --version 1.2.3 --prefix "$WORK/prefix" > "$WORK/bad.log" 2>&1; then
  printf 'tampered archive accepted\n' >&2; exit 1
fi
python3 - "$WORK/bad.log" <<'PY'
import sys
assert 'archive SHA-256 mismatch' in open(sys.argv[1]).read()
PY
[ "$(readlink "$WORK/prefix/bin/omp-kit")" = "../releases/1.2.3/bin/omp-kit" ]
mkdir -m 700 "$WORK/badmanifest"
python3 - "$ARCHIVE" "$WORK/badmanifest/$(basename "$ARCHIVE")" "$WORK/assets/release-index.json" "$WORK/badmanifest/index.json" <<'PY'
import gzip,hashlib,json,sys
raw=open(sys.argv[1],'rb').read()
packed=raw[:2]==b'\x1f\x8b'  # VPV8A: release archives are gzip; mutate the tar inside, then recompress
content=bytearray(gzip.decompress(raw) if packed else raw)
cursor=0
found=False
while cursor + 512 <= len(content):
  header=content[cursor:cursor+512]
  if header == bytes(512): break
  name=header[:100].split(b'\0',1)[0].decode()
  prefix=header[345:500].split(b'\0',1)[0].decode()
  path=(prefix + '/' if prefix else '') + name
  size=int(header[124:136].split(b'\0',1)[0].strip(),8)
  start=cursor+512
  if path == 'MANIFEST.tsv':
    assert size > 0
    content[start] ^= 1
    found=True
    break
  cursor=start+((size+511)//512)*512
assert found, 'packaged MANIFEST.tsv missing'
content=gzip.compress(bytes(content),mtime=0) if packed else bytes(content)
with open(sys.argv[2],'wb') as out: out.write(content)
index=json.load(open(sys.argv[3])); asset=next(iter(index['assets'].values()))
asset['sha256']=hashlib.sha256(content).hexdigest()
with open(sys.argv[4],'w') as out: json.dump(index,out)
PY
cp "$ARCHIVE.sigstore.json" "$WORK/badmanifest/$(basename "$ARCHIVE").sigstore.json"
if HOME="$WORK/home" "$INSTALL" --offline "$WORK/badmanifest/$(basename "$ARCHIVE")" --index "$WORK/badmanifest/index.json" --version 1.2.3 --prefix "$WORK/badmanifest-prefix" > "$WORK/badmanifest.log" 2>&1; then
  printf 'archive with a rehashed but stale MANIFEST.tsv accepted\n' >&2; exit 1
fi
python3 - "$WORK/badmanifest.log" <<'PY'
import sys
assert 'internal file SHA-256 mismatch: MANIFEST.tsv' in open(sys.argv[1]).read()
PY
[ ! -e "$WORK/badmanifest-prefix/bin/omp-kit" ]
mkdir -m 700 "$WORK/badlink"
python3 - "$ARCHIVE" "$WORK/badlink/$(basename "$ARCHIVE")" "$WORK/assets/release-index.json" "$WORK/badlink/index.json" <<'PY'
import gzip,hashlib,json,sys
raw=open(sys.argv[1],'rb').read()
packed=raw[:2]==b'\x1f\x8b'
content=bytearray(gzip.decompress(raw) if packed else raw)
content[156]=ord('2')  # A verified outer digest cannot authorize a symlink archive member.
content[148:156]=b'        '
content[148:156]=f'{sum(content[:512]):06o}\0 '.encode()
content=gzip.compress(bytes(content),mtime=0) if packed else bytes(content)
with open(sys.argv[2],'wb') as out: out.write(content)
index=json.load(open(sys.argv[3])); asset=next(iter(index['assets'].values()))
asset['sha256']=hashlib.sha256(content).hexdigest()
with open(sys.argv[4],'w') as out: json.dump(index,out)
PY
cp "$ARCHIVE.sigstore.json" "$WORK/badlink/$(basename "$ARCHIVE").sigstore.json"
if HOME="$WORK/home" "$INSTALL" --offline "$WORK/badlink/$(basename "$ARCHIVE")" --index "$WORK/badlink/index.json" --version 1.2.3 --prefix "$WORK/prefix" > "$WORK/badlink.log" 2>&1; then
  printf 'rehashed symlink archive accepted\n' >&2; exit 1
fi
python3 - "$WORK/badlink.log" <<'PY'
import sys
assert 'unsafe archive member type' in open(sys.argv[1]).read()
PY
[ "$(readlink "$WORK/prefix/bin/omp-kit")" = "../releases/1.2.3/bin/omp-kit" ]
mkdir -m 700 "$WORK/unsafe-prefix"
mkdir -m 700 "$WORK/unsafe-prefix/bin"
ln -s '../releases/../../../other/bin/omp-kit' "$WORK/unsafe-prefix/bin/omp-kit"
if HOME="$WORK/home" "$INSTALL" --offline "$ARCHIVE" --index "$WORK/assets/release-index.json" --version 1.2.3 --prefix "$WORK/unsafe-prefix" > "$WORK/unsafe-link.log" 2>&1; then
  printf 'unsafe pre-existing stable symlink accepted\n' >&2; exit 1
fi
[ "$(readlink "$WORK/unsafe-prefix/bin/omp-kit")" = '../releases/../../../other/bin/omp-kit' ]
[ ! -e "$WORK/unsafe-prefix/releases/1.2.3" ]
ASSET2=$(TMPDIR="$WORK" "$ROOT/scripts/package-release.sh" --version 1.2.4 --platform "$(/usr/bin/uname -s | tr '[:upper:]' '[:lower:]')-$(/usr/bin/uname -m | sed 's/aarch64/arm64/;s/x86_64/x64/')-$(if [ "$(/usr/bin/uname -s)" = Darwin ]; then printf none; else printf gnu; fi)" --out "$WORK/assets")
printf '%s\n' "$ASSET2" > "$WORK/asset2.json"
python3 - "$WORK/asset2.json" "$WORK/assets/release-index2.json" <<'PY'
import json,sys
asset=json.load(open(sys.argv[1])); key='-'.join(asset[k] for k in ('os','arch','libc'))
with open(sys.argv[2],'w') as out: json.dump({'schema_version':1,'version':'1.2.4','source_tag':'v1.2.4','assets':{key:asset}},out)
PY
ARCHIVE2=$(python3 - "$WORK/asset2.json" "$WORK/assets" <<'PY'
import json,os,sys
print(os.path.join(sys.argv[2],json.load(open(sys.argv[1]))['filename']))
PY
)
printf '{"fixture":true}' > "$ARCHIVE2.sigstore.json"
HOME="$WORK/home" "$INSTALL" --offline "$ARCHIVE2" --index "$WORK/assets/release-index2.json" --version 1.2.4 --prefix "$WORK/prefix" > "$WORK/switched.log"
[ "$(readlink "$WORK/prefix/bin/omp-kit")" = "../releases/1.2.4/bin/omp-kit" ]
[ -x "$WORK/prefix/releases/1.2.3/bin/omp-kit" ]
(cd "$WORK" && "$WORK/prefix/bin/omp-kit" --info --json > "$WORK/switched-info.json")
python3 - "$WORK/switched-info.json" <<'PY'
import json,sys
assert json.load(open(sys.argv[1]))['data']['version']=='1.2.4'
PY
python3 - "$WORK/assets" "$WORK/port" > "$WORK/server.log" 2>&1 <<'PY' &
import functools,http.server,pathlib,sys
handler=functools.partial(http.server.SimpleHTTPRequestHandler,directory=sys.argv[1])
service=http.server.ThreadingHTTPServer(('127.0.0.1',0),handler)
pathlib.Path(sys.argv[2]).write_text(str(service.server_port))
service.serve_forever()
PY
server=$!
tries=0
until [ -s "$WORK/port" ]; do
  if ! kill -0 "$server" 2>/dev/null; then
    cat "$WORK/server.log" >&2
    printf 'fixture HTTP server exited before readiness\n' >&2; exit 1
  fi
  tries=$((tries + 1))
  [ "$tries" -lt 300 ] || { cat "$WORK/server.log" >&2; printf 'fixture HTTP server did not start within 30 seconds\n' >&2; exit 1; }
  sleep 0.1
done
port=$(cat "$WORK/port")
mkdir -m 700 "$WORK/online-home" "$WORK/assets/no-archive"
cp "$WORK/assets/release-index.json" "$WORK/assets/no-archive/release-index.json"
if HOME="$WORK/online-home" "$INSTALL" --index "http://127.0.0.1:$port/no-archive/release-index.json" --version 1.2.3 --prefix "$WORK/online-prefix" > "$WORK/failed-download.log" 2>&1; then
  printf 'missing archive download accepted\n' >&2; exit 1
fi
python3 -B - "$WORK/online-home" <<'PY'
from pathlib import Path
import sys
assert not list(Path(sys.argv[1]).iterdir()), "failed archive download modified fresh HOME"
PY
# Route only the canonical, anonymous ls-remote call to a real fixture repository.
# The production installer must not accept a caller override for that authority.
mkdir -m 700 "$WORK/online-bin" "$WORK/online-bin/real"
export GIT_CEILING_DIRECTORIES="$WORK"
git init --quiet --bare --template= --object-format=sha1 "$WORK/tag-authority"
tree=$(git --git-dir="$WORK/tag-authority" mktree </dev/null)
source=$(git --git-dir="$WORK/tag-authority" -c user.name=Fixture -c user.email=fixture@example.invalid \
  -c commit.gpgSign=false commit-tree "$tree" -m 'online installer fixture')
git --git-dir="$WORK/tag-authority" update-ref refs/tags/v1.2.30 "$source"
printf '%s\n' "$source" > "$WORK/online-bin/source"
# The macOS developer-tools shim resolves Git by its executable basename.
ln -s "$(command -v git)" "$WORK/online-bin/real/git"
ln -s "$ROOT/tests/fixtures/kit-release/gh" "$WORK/online-bin/gh-policy"
cat > "$WORK/online-bin/git" <<'SH'
#!/bin/sh
set -eu
here=$(CDPATH='' cd -- "$(dirname "$0")" && pwd -P)
[ "$#" -eq 10 ] && [ "$1" = -c ] && [ "$2" = credential.helper= ] &&
  [ "$3" = -c ] && [ "$4" = http.followRedirects=false ] &&
  [ "$5" = ls-remote ] && [ "$6" = --exit-code ] && [ "$7" = --tags ] &&
  [ "$8" = https://github.com/JYeswak/omp-kit-companion.git ] &&
  [ "$9" = refs/tags/v1.2.3 ] && [ "${10}" = 'refs/tags/v1.2.3^{}' ] || exit 64
exec "$here/real/git" "$1" "$2" "$3" "$4" "$5" "$6" "$7" "$here/../tag-authority" "$9" "${10}"
SH
cat > "$WORK/online-bin/gh" <<'SH'
#!/bin/sh
set -eu
here=$(CDPATH='' cd -- "$(dirname "$0")" && pwd -P)
IFS= read -r SYNTHETIC_GH_EXPECT_SOURCE_DIGEST < "$here/source"
export SYNTHETIC_GH_EXPECT_SOURCE_DIGEST
printf 'called\n' >> "$here/gh.calls"
exec "$here/gh-policy" "$@"
SH
chmod 700 "$WORK/online-bin/git" "$WORK/online-bin/gh"
online_install() {
  PATH="$WORK/online-bin:$PATH" "$INSTALL" --index "http://127.0.0.1:$port/release-index.json" \
    --version 1.2.3 --prefix "$WORK/online-prefix" "$@"
}
absent_rc=0
HOME="$WORK/online-home" online_install > "$WORK/absent-tag.log" 2>&1 || absent_rc=$?
[ "$absent_rc" -eq 2 ] || { cat "$WORK/absent-tag.log" >&2; printf 'missing exact tag returned rc=%s\n' "$absent_rc" >&2; exit 1; }
grep -F 'KIT_ATTESTATION_SOURCE_UNVERIFIED: Git could not read the exact public tag v1.2.3' "$WORK/absent-tag.log"
[ ! -e "$WORK/online-prefix" ]
[ ! -e "$WORK/online-bin/gh.calls" ]
printf 'online missing exact tag refused rc=%s before verifier/activation\n' "$absent_rc"
git --git-dir="$WORK/tag-authority" update-ref refs/tags/v1.2.3 "$source"
HOME="$WORK/online-home" online_install --dry-run > "$WORK/online-dry.log" 2>&1 ||
  { cat "$WORK/online-dry.log" >&2; exit 1; }
python3 -B - "$WORK/online-home" <<'PY'
from pathlib import Path
import sys
assert not list(Path(sys.argv[1]).iterdir()), "online dry-run modified fresh HOME"
PY
[ ! -e "$WORK/online-prefix" ]
HOME="$WORK/home" online_install --no-color > "$WORK/online.log"
grep -F " source_sha=$source" "$WORK/online.log"
(cd "$WORK" && "$WORK/online-prefix/bin/omp-kit" --info --json > "$WORK/online-info.json")
python3 - "$WORK/online-info.json" <<'PY'
import json,sys
assert json.load(open(sys.argv[1]))['data']['version']=='1.2.3'
PY
printf 'installer real archive dry-run/install/reinstall/digest-refusal/two-version-switch/online PASS\n'

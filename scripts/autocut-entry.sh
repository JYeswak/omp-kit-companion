#!/bin/sh
# autocut-entry.sh -- AUTOCUTENTRY1 (ompkit-upgradeloop-qum98.19.12).
#
# The only supported scheduled autocut entry. It refuses before executing autocut.sh unless
# it is running from a release root that matches the installed release proof and whose
# manifest members all still match their recorded SHA-256. A copied script, a tampered or
# unverified member, and a missing/unsafe verified-release proof each exit 4 with stderr
# naming the refusal and no candidate effect (no git, no decision log, no verdict or cut).
set -u

die() { printf 'autocut-entry: refused: %s\n' "$1" >&2; exit 4; }
scripts=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P) || die "cannot resolve autocut entry directory"
entry="$scripts/$(basename -- "$0")"
[ -f "$entry" ] || die "autocut entry is missing"
[ -f "$scripts/autocut.sh" ] || die "autocut entry lacks scripts/autocut.sh (COPIED_MEMBER)"

target=$entry
verify_only=0
if [ "${1:-}" = "verify-only" ]; then
	[ "$#" = 2 ] || die "usage: autocut-entry.sh verify-only PATH"
	target=$2
	verify_only=1
	shift 2
fi

python3 -B - "$entry" "$target" <<'PY'
import hashlib
import json
import os
import re
import stat
import sys

VERSION = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$")
SHA = re.compile(r"^[a-f0-9]{64}$")
MAX_MANIFEST = 4 << 20
REQUIRED = (
    "scripts/autocut-entry.sh",
    "scripts/autocut.sh",
    "scripts/release-local.sh",
    "scripts/release-preflight.sh",
    "scripts/release-verdict-start.py",
    "scripts/release-verdict.sh",
    "scripts/full-suite-verdict-store.py",
    "scripts/autocut-verdict-prefilter.py",
    "scripts/autocut-qualification-lookup.py",
    "scripts/qualification-intent.py",
    "scripts/kitlib-tmp.sh",
    "scripts/pysafe.py",
)


def refuse(code, detail):
    sys.stderr.write(f"autocut-entry: refused: {code}: {detail}\n")
    raise SystemExit(4)


def safe_path(name):
    return isinstance(name, str) and bool(name) and not name.startswith("/") and name not in (".", "..") \
        and all(part not in ("", ".", "..") for part in name.split("/"))


def read_regular(path, label, limit, *, private=False):
    try:
        st = os.lstat(path)
    except OSError as error:
        refuse("UNVERIFIED_MEMBER", f"{label} is missing: {error}")
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        refuse("UNSAFE_MEMBER", f"{label} is not a regular file")
    if st.st_size > limit:
        refuse("OVERSIZE_MEMBER", f"{label} exceeds {limit} bytes")
    if private and (st.st_uid != os.geteuid() or st.st_nlink != 1 or st.st_mode & 0o022):
        refuse("UNSAFE_PROOF", f"{label} is not a private regular file")
    fd = -1
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        with os.fdopen(fd, "rb") as handle:
            fd = -1
            data = handle.read(limit + 1)
    except OSError as error:
        refuse("UNREADABLE_MEMBER", f"{label} cannot be read: {error}")
    finally:
        if fd >= 0:
            os.close(fd)
    if len(data) > limit:
        refuse("OVERSIZE_MEMBER", f"{label} exceeds {limit} bytes")
    return data


def sha_file(path, label):
    try:
        st = os.lstat(path)
    except OSError as error:
        refuse("TAMPERED_MEMBER", f"{label} is missing: {error}")
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        refuse("UNSAFE_MEMBER", f"{label} is not a regular file")
    digest = hashlib.sha256()
    fd = -1
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        for chunk in iter(lambda: os.read(fd, 1 << 20), b""):
            digest.update(chunk)
    except OSError as error:
        refuse("UNREADABLE_MEMBER", f"{label} cannot be read: {error}")
    finally:
        if fd >= 0:
            os.close(fd)
    return digest.hexdigest()


entry = os.path.abspath(sys.argv[1])
target = os.path.abspath(sys.argv[2])
scripts_literal = os.path.dirname(entry)
release_literal = os.path.dirname(scripts_literal)
releases_literal = os.path.dirname(release_literal)
prefix_literal = os.path.dirname(releases_literal)
version = os.path.basename(release_literal)
if os.path.basename(scripts_literal) != "scripts" or os.path.basename(releases_literal) != "releases" \
        or not VERSION.fullmatch(version):
    refuse("COPIED_MEMBER", f"{entry} is not under <prefix>/releases/<version>/scripts")
if os.path.islink(entry):
    refuse("COPIED_MEMBER", f"{entry} is a symlink, not an installed member")
prefix = os.path.realpath(prefix_literal)
release = os.path.join(prefix, "releases", version)
scripts = os.path.join(release, "scripts")
if os.path.realpath(scripts_literal) != scripts or os.path.realpath(entry) != os.path.join(scripts, os.path.basename(entry)):
    refuse("COPIED_MEMBER", f"{entry} resolves outside {release}")
if os.path.dirname(os.path.realpath(target)) != scripts or os.path.realpath(target) != target:
    refuse("COPIED_MEMBER", f"{target} resolves outside the installed closure")

proof_dir = os.path.join(prefix, "verified-releases")
try:
    proof_dir_stat = os.lstat(proof_dir)
except OSError as error:
    refuse("UNVERIFIED_MEMBER", f"release proof directory is missing: {error}")
if stat.S_ISLNK(proof_dir_stat.st_mode) or not stat.S_ISDIR(proof_dir_stat.st_mode):
    refuse("UNSAFE_PROOF", proof_dir)
if proof_dir_stat.st_uid != os.geteuid() or proof_dir_stat.st_mode & 0o077:
    refuse("UNSAFE_PROOF", f"{proof_dir} is not an owner-only directory")
proof_path = os.path.join(proof_dir, version + ".json")
proof_bytes = read_regular(proof_path, "verified release proof", 8192, private=True)
try:
    proof = json.loads(proof_bytes.decode("utf-8"))
except (UnicodeError, ValueError) as error:
    refuse("UNVERIFIED_MEMBER", f"verified release proof is unreadable: {error}")
if not isinstance(proof, dict) or set(proof) != {"schema_version", "version", "archive_sha256", "manifest_sha256"} \
        or proof.get("schema_version") != 1 or proof.get("version") != version \
        or not isinstance(proof.get("archive_sha256"), str) or not SHA.fullmatch(proof["archive_sha256"]) \
        or not isinstance(proof.get("manifest_sha256"), str) or not SHA.fullmatch(proof["manifest_sha256"]):
    refuse("UNVERIFIED_MEMBER", "verified release proof has an invalid shape or version")

manifest_path = os.path.join(release, "release-manifest.json")
manifest_bytes = read_regular(manifest_path, "release manifest", MAX_MANIFEST)
if hashlib.sha256(manifest_bytes).hexdigest() != proof["manifest_sha256"]:
    refuse("UNVERIFIED_MEMBER", "release manifest does not match its verified release proof")
try:
    manifest = json.loads(manifest_bytes.decode("utf-8"))
except (UnicodeError, ValueError) as error:
    refuse("UNVERIFIED_MEMBER", f"release manifest is unreadable: {error}")
if not isinstance(manifest, dict) or set(manifest) != {"schema_version", "version", "source_tag", "files"} \
        or manifest.get("schema_version") != 1 or manifest.get("version") != version \
        or manifest.get("source_tag") != "v" + version or not isinstance(manifest.get("files"), list) \
        or not manifest["files"]:
    refuse("UNVERIFIED_MEMBER", "release manifest has an invalid identity")
files = {}
previous = ""
for row in manifest["files"]:
    if not isinstance(row, dict) or set(row) != {"path", "sha256"} or not safe_path(row.get("path")) \
            or not isinstance(row.get("sha256"), str) or not SHA.fullmatch(row["sha256"]) \
            or row["path"] == "release-manifest.json" or row["path"] <= previous or row["path"] in files:
        refuse("UNVERIFIED_MEMBER", "release manifest has an invalid file row")
    files[row["path"]] = row["sha256"]
    previous = row["path"]
if "bin/omp-kit" not in files:
    refuse("UNVERIFIED_MEMBER", "release manifest lacks bin/omp-kit")
for required in REQUIRED:
    if required not in files:
        refuse("UNVERIFIED_MEMBER", f"installed closure lacks {required}")
target_rel = os.path.relpath(target, release).replace(os.sep, "/")
if target_rel not in files:
    refuse("UNVERIFIED_MEMBER", f"{target_rel} is not a release manifest member")

expected = set(files)
expected.add("release-manifest.json")
actual = set()
for base, dirs, names in os.walk(release, followlinks=False):
    for name in list(dirs):
        path = os.path.join(base, name)
        if stat.S_ISLNK(os.lstat(path).st_mode):
            refuse("UNVERIFIED_MEMBER", f"{os.path.relpath(path, release)} is a symlink")
    for name in names:
        path = os.path.join(base, name)
        rel = os.path.relpath(path, release).replace(os.sep, "/")
        st = os.lstat(path)
        if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
            refuse("UNSAFE_MEMBER", f"{rel} is not a regular file")
        actual.add(rel)
extra = sorted(actual - expected)
if extra:
    refuse("UNVERIFIED_MEMBER", f"release carries an unlisted member: {extra[0]}")
missing = sorted(expected - actual)
if missing:
    refuse("TAMPERED_MEMBER", f"release is missing manifest member: {missing[0]}")
for rel in sorted(files):
    if sha_file(os.path.join(release, rel), rel) != files[rel]:
        refuse("TAMPERED_MEMBER", rel)
PY
PY_RC=$?
if [ "$PY_RC" -ne 0 ]; then exit 4; fi
[ "$verify_only" = 1 ] && exit 0
exec sh "$scripts/autocut.sh" "$@"

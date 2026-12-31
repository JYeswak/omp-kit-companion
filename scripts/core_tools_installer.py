"""CORETOOLS1 (ompkit-6wdr6.3): provision the pinned core toolkit from the verified kit archive.

This module is executed in install.py's namespace after the kit archive and manifest
have been verified. It reads scripts/core-tools.json from the same verified archive,
verifies every downloaded artifact against its pinned SHA-256, installs each tool into
the kit prefix, or records the manifest's documented absent-tool default.
"""
import io
import lzma
import os
import re
import shutil
import tarfile
import tempfile
import zipfile
from pathlib import Path

CORE_TOOL_NAMES = ("omp", "bun", "br", "bv", "ovnfs", "dcg")
CORE_TOOL_MAX = 512 * 1024 * 1024
CORE_TOOL_PLATFORMS = {
    "darwin-arm64-none": "darwin_arm64",
    "linux-x64-gnu": "linux_amd64",
    "linux-arm64-gnu": "linux_arm64",
}
CORE_TOOL_MANIFEST = "scripts/core-tools.json"


def _core_tool_url_ok(value):
    if not isinstance(value, str):
        return False
    if value.startswith("https://") and len(value) > len("https://"):
        return True
    return re.match(r"http://(?:127\.0\.0\.1|localhost|\[::1\]):[0-9]+/\S+\Z", value) is not None


def parse_core_tools_manifest(raw):
    """Validate the pinned core-tool manifest shipped inside the verified kit archive."""
    if len(raw) > 1024 * 1024:
        refuse("CORE_TOOLS_MANIFEST_TOO_LARGE")
    doc = parse_json(raw)
    if (not isinstance(doc, dict) or set(doc) != {"schema_version", "tools"}
            or doc["schema_version"] != 1 or not isinstance(doc["tools"], dict)
            or set(doc["tools"]) != set(CORE_TOOL_NAMES)):
        refuse("CORE_TOOLS_MANIFEST: expected schema_version 1 and exactly the tools " + ", ".join(CORE_TOOL_NAMES))
    validated = {}
    for name in CORE_TOOL_NAMES:
        entry = doc["tools"][name]
        if (not isinstance(entry, dict) or set(entry) != {"version", "absent_default", "platforms"}
                or not valid_version(entry["version"])
                or not isinstance(entry["absent_default"], str) or not entry["absent_default"].strip()
                or not isinstance(entry["platforms"], dict)):
            refuse("CORE_TOOLS_MANIFEST: invalid entry for " + name)
        pins = {}
        for platform, pin in entry["platforms"].items():
            if platform not in ("darwin_arm64", "darwin_amd64", "linux_amd64", "linux_arm64") or not isinstance(pin, dict):
                refuse("CORE_TOOLS_MANIFEST: invalid platform entry for " + name)
            fmt = pin.get("format")
            if fmt not in ("binary", "tar.gz", "tar.xz", "zip", "bundle.tar.gz"):
                refuse("CORE_TOOLS_MANIFEST: invalid format for " + name)
            keys = {"url", "sha256", "format"}
            if fmt in ("tar.gz", "tar.xz", "zip"):
                keys.add("member")
            if fmt == "bundle.tar.gz":
                keys.add("entrypoint")
            if (set(pin) != keys or not _core_tool_url_ok(pin.get("url"))
                    or not isinstance(pin.get("sha256"), str) or not SHA.fullmatch(pin["sha256"])):
                refuse("CORE_TOOLS_MANIFEST: invalid pin for " + name + " on " + platform)
            if "member" in pin and (not isinstance(pin["member"], str)
                                    or not re.fullmatch(r"[A-Za-z0-9_.-]+", pin["member"])):
                refuse("CORE_TOOLS_MANIFEST: invalid archive member for " + name)
            if "entrypoint" in pin and (not isinstance(pin["entrypoint"], str) or not safe_path(pin["entrypoint"])):
                refuse("CORE_TOOLS_MANIFEST: invalid bundle entrypoint for " + name)
            pins[platform] = pin
        validated[name] = {"version": entry["version"], "absent_default": entry["absent_default"], "platforms": pins}
    return validated


def _download_core_tool(url):
    request = urllib.request.Request(url, headers={"User-Agent": "omp-kit-installer"})
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            final = response.geturl()
            if not _core_tool_url_ok(final):
                refuse("CORE_TOOL_URL_REFUSED: redirected to an untrusted URL " + str(final)[:200])
            data = response.read(CORE_TOOL_MAX + 1)
    except (urllib.error.URLError, OSError, ValueError) as exc:
        refuse("CORE_TOOL_DOWNLOAD_FAILED: " + url + ": " + str(exc)[:200])
    if len(data) > CORE_TOOL_MAX:
        refuse("CORE_TOOL_TOO_LARGE: " + url)
    return data


def _tar_files(data, compression):
    files = {}
    total = 0
    mode = "r:" + compression
    try:
        with tarfile.open(fileobj=io.BytesIO(data), mode=mode) as archive:
            for member in archive:
                name = member.name
                if member.isdir() and name.endswith("/"):
                    name = name[:-1]
                if name.startswith("./"):
                    name = name[2:]
                if not safe_path(name):
                    refuse("CORE_TOOL_ARCHIVE_UNSAFE: " + name)
                if member.isdir():
                    continue
                if not member.isfile() or member.size < 0 or member.size > CORE_TOOL_MAX:
                    refuse("CORE_TOOL_ARCHIVE_UNSAFE: " + name)
                total += member.size
                if total > CORE_TOOL_MAX or name in files:
                    refuse("CORE_TOOL_ARCHIVE_TOO_LARGE: " + name)
                handle = archive.extractfile(member)
                if handle is None:
                    refuse("CORE_TOOL_ARCHIVE_INVALID: " + name)
                blob = handle.read(member.size + 1)
                if len(blob) != member.size:
                    refuse("CORE_TOOL_ARCHIVE_INVALID: " + name)
                files[name] = blob
    except (tarfile.TarError, lzma.LZMAError, EOFError, OSError, ValueError) as exc:
        refuse("CORE_TOOL_ARCHIVE_INVALID: " + str(exc)[:200])
    return files


def _zip_files(data):
    files = {}
    total = 0
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            for info in archive.infolist():
                name = info.filename
                if name.endswith("/"):
                    continue
                if name.startswith("./"):
                    name = name[2:]
                if not safe_path(name) or info.is_dir():
                    refuse("CORE_TOOL_ARCHIVE_UNSAFE: " + name)
                if info.file_size < 0 or info.file_size > CORE_TOOL_MAX:
                    refuse("CORE_TOOL_ARCHIVE_UNSAFE: " + name)
                total += info.file_size
                if total > CORE_TOOL_MAX or name in files:
                    refuse("CORE_TOOL_ARCHIVE_TOO_LARGE: " + name)
                with archive.open(info) as handle:
                    blob = handle.read(info.file_size + 1)
                if len(blob) != info.file_size:
                    refuse("CORE_TOOL_ARCHIVE_INVALID: " + name)
                files[name] = blob
    except (zipfile.BadZipFile, OSError, RuntimeError, ValueError) as exc:
        refuse("CORE_TOOL_ARCHIVE_INVALID: " + str(exc)[:200])
    return files


def _select_tool_member(files, member):
    matches = [(name, blob) for name, blob in files.items() if name.rsplit("/", 1)[-1] == member]
    if len(matches) != 1:
        refuse("CORE_TOOL_ARCHIVE_MEMBER: expected exactly one " + member + " regular file, found " + str(len(matches)))
    return matches[0]


def _write_core_file(dest, data, mode=0o755):
    safe_directory(dest.parent)
    fd, temporary = tempfile.mkstemp(prefix=".core-tool-", dir=dest.parent)  # tempsafe: atomic install inside the verified kit prefix
    try:
        with os.fdopen(fd, "wb") as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        os.chmod(temporary, mode)
        os.replace(temporary, dest)
    finally:
        Path(temporary).unlink(missing_ok=True)


def _install_core_bundle(name, files, entrypoint, prefix):
    root = prefix / "tools"
    root.mkdir(mode=0o700, exist_ok=True)
    safe_directory(root)
    target = root / name
    if target.is_symlink() or (target.exists() and not target.is_dir()):
        refuse("unsafe core tool bundle target: " + str(target))
    staging = Path(tempfile.mkdtemp(prefix=".core-tool-", dir=root))  # tempsafe: verified bundle staged before atomic directory swap
    try:
        for relative, blob in files.items():
            dest = staging / relative
            dest.parent.mkdir(parents=True, exist_ok=True)
            fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
            with os.fdopen(fd, "wb") as output:
                output.write(blob)
                output.flush()
                os.fsync(output.fileno())
            dest.chmod(0o755 if relative == entrypoint else 0o644)
        if not (staging / entrypoint).is_file():
            refuse("CORE_TOOL_ENTRYPOINT_MISSING: " + name)
        if target.exists():
            shutil.rmtree(target)
        os.rename(staging, target)
    except BaseException:
        if staging.exists():
            shutil.rmtree(staging)
        raise
    link = prefix / "bin" / name
    candidate = prefix / "bin" / (".core-tool-next-" + str(os.getpid()))
    if candidate.is_symlink() or candidate.exists():
        candidate.unlink()
    try:
        os.symlink("../tools/" + name + "/" + entrypoint, candidate)
        os.replace(candidate, link)
    finally:
        if candidate.is_symlink():
            candidate.unlink()
    return target / entrypoint


def _write_core_receipt(prefix, receipt):
    dest = prefix / "core-tools-receipt.json"
    _write_core_file(dest, (json.dumps(receipt, sort_keys=True) + "\n").encode("utf-8"), 0o600)


def provision_core_tools(members, platform, prefix):
    manifest_member = members.get(CORE_TOOL_MANIFEST)
    if manifest_member is None:
        print("core tools: absent defaults (release carries no pinned core-tools manifest; doctor reports each missing tool path and state)")
        return
    if manifest_member[0] != "file":
        refuse("CORE_TOOLS_MANIFEST: not a regular file")
    manifest = parse_core_tools_manifest(manifest_member[1])
    mapped = CORE_TOOL_PLATFORMS.get(platform)
    if mapped is None:
        refuse("CORE_TOOLS_PLATFORM: unsupported platform " + platform)
    bin_dir = prefix / "bin"
    bin_dir.mkdir(mode=0o700, exist_ok=True)
    safe_directory(bin_dir)
    receipt = {"schema_version": 1, "platform": mapped, "tools": []}
    for name in CORE_TOOL_NAMES:
        entry = manifest[name]
        pin = entry["platforms"].get(mapped)
        if pin is None:
            print("core tool " + name + ": absent default: " + entry["absent_default"])
            receipt["tools"].append({"name": name, "version": entry["version"], "status": "absent_default",
                                     "path": None, "pinned_sha256": None, "installed_sha256": None,
                                     "absent_default": entry["absent_default"]})
            continue
        data = _download_core_tool(pin["url"])
        actual = sha(data)
        if actual != pin["sha256"]:
            refuse("CORE_TOOL_CHECKSUM_MISMATCH: " + name + " expected " + pin["sha256"] + " actual " + actual)
        fmt = pin["format"]
        if fmt == "binary":
            installed_path = bin_dir / name
            _write_core_file(installed_path, data)
            installed_sha = actual
        elif fmt == "bundle.tar.gz":
            files = _tar_files(data, "gz")
            installed_path = _install_core_bundle(name, files, pin["entrypoint"], prefix)
            installed_sha = sha(files[pin["entrypoint"]])
        else:
            files = _zip_files(data) if fmt == "zip" else _tar_files(data, "xz" if fmt == "tar.xz" else "gz")
            _, blob = _select_tool_member(files, pin["member"])
            installed_path = bin_dir / name
            _write_core_file(installed_path, blob)
            installed_sha = sha(blob)
        print("core tool installed: " + name + " version=" + entry["version"] + " path=" + str(installed_path)
              + " sha256=" + installed_sha)
        receipt["tools"].append({"name": name, "version": entry["version"], "status": "installed",
                                 "path": str(installed_path), "pinned_sha256": pin["sha256"],
                                 "installed_sha256": installed_sha})
    _write_core_receipt(prefix, receipt)


if "members" in globals():
    provision_core_tools(members, platform, prefix)

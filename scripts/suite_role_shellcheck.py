"""ShellCheck qualification for the fixed-environment suite role.

The coordinator also sends this source with the rest of the role program to
workers that have not fetched the candidate yet; keep it stdlib-only.
"""

import shutil
import sys


def shellcheck_probe(ready, worker, pin, output, probe, ok, malformed):
    native = ready.parent / "bin" / "shellcheck"
    if sys.platform != "darwin" or worker or shutil.which("shellcheck") != str(native):
        result = output(["docker", "image", "inspect", pin])
        return probe(ok, pin) if result.status == ok else result

    # Never trust an ambient binary; this exact path is the checksummed hosted role asset.
    result = output([str(native), "--version"])
    if result.status != ok:
        return result
    versions = [line.removeprefix("version: ").strip() for line in result.value.splitlines()
                if line.startswith("version: ")]
    parts = versions[0].split(".") if len(versions) == 1 else []
    if len(parts) != 3 or not all(part.isascii() and part.isdecimal() for part in parts):
        return probe(malformed, detail="native shellcheck did not report one exact release version")
    return probe(ok, f"koalaman/shellcheck:v{versions[0]}")

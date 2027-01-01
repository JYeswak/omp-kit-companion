"""Read an exact source's signing mode and bind its hosted notarization receipt."""
from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Callable
from typing import Any

# DEVID-SIGN-V1 (docs/release-signing.md): local Developer ID dispatches its tag-ref run;
# hosted Developer ID notarizes before tagging. The publisher dispatches hosted and ad-hoc tag runs.
SIGNING_CONFIG = "scripts/release-signing.json"
DARWIN_SIGNING_MODES = ("adhoc", "developer-id", "hosted-developer-id")


def read_darwin_signing(source_sha: str, command: Callable[[list[str]], str]) -> str:
    if not command(["git", "ls-tree", source_sha, "--", SIGNING_CONFIG]):
        return "adhoc"
    config = json.loads(command(["git", "show", f"{source_sha}:{SIGNING_CONFIG}"]))
    mode = config.get("darwin_signing") if isinstance(config, dict) and config.get("schema_version") == 1 else None
    if mode not in DARWIN_SIGNING_MODES:
        raise ValueError(f"{SIGNING_CONFIG} at {source_sha} declares no valid darwin_signing mode")
    return mode


def is_sha256(value: Any) -> bool:
    return isinstance(value, str) and len(value) == 64 and all(
        char in "0123456789abcdef" for char in value
    )


# These ci.yml jobs build, certify, index, or exercise the release artifacts that are later signed and attested.
SIGNER_CI_JOBS = frozenset({
    "resolve-omp-versions",
    "build-candidates",
    "native-certification",
    "candidate-index",
    "real-home-journey",
})
_SIGNER_CI_JOB = re.compile(r"^  ([A-Za-z0-9_-]+):\s*(?:#.*)?$")


def signer_ci_bytes(text: str) -> bytes:
    """Keep workflow_call/top-level configuration and only the signer-relevant jobs."""
    out: list[str] = []
    in_jobs = False
    keep = False
    for line in text.splitlines():
        if not in_jobs:
            if re.match(r"^jobs:\s*$", line):
                in_jobs = True; out.append("jobs:"); continue
            if line.strip() and not line.lstrip().startswith("#"):
                out.append(line.rstrip())
            continue
        if line and not line[0].isspace() and not line.startswith("#"):
            in_jobs = False; keep = False
            if line.strip() and not line.lstrip().startswith("#"):
                out.append(line.rstrip())
            continue
        match = _SIGNER_CI_JOB.match(line)
        if match:
            keep = match.group(1) in SIGNER_CI_JOBS
            if keep: out.append(line.rstrip())
            continue
        if keep and line.strip() and not line.lstrip().startswith("#"):
            out.append(line.rstrip())
    return ("\n".join(out) + "\n").encode()


def signer_ci_digest(text: str) -> str:
    return hashlib.sha256(signer_ci_bytes(text)).hexdigest()


def signer_fingerprint(sha: str, paths: list[str], command: Callable[[list[str]], str], ci_workflow: str) -> str | None:
    """Exact signer inputs; ci.yml is normalized to the jobs signing and attestation depend on."""
    parts: list[str] = []
    for path in paths:
        tree = command(["git", "ls-tree", sha, "--", path])
        if not tree.strip():
            return None
        if path == ci_workflow:
            text = command(["git", "show", f"{sha}:{path}"])
            parts.append(f"{path}\n{signer_ci_digest(text)}")
        else:
            parts.append(tree)
    return "\x00".join(parts)


def hosted_notarized_digest(data: bytes, source_sha: str, version: str) -> str:
    receipt = json.loads(data)
    if (not isinstance(receipt, dict) or set(receipt) != {"source_sha", "version", "archive_sha256"}
            or receipt["source_sha"] != source_sha or receipt["version"] != version
            or not is_sha256(receipt["archive_sha256"])):
        raise ValueError("hosted notarization receipt does not bind the exact source/version/digest")
    return receipt["archive_sha256"]

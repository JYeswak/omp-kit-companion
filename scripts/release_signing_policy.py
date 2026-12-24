"""Read an exact source's signing mode and bind its hosted notarization receipt."""
from __future__ import annotations

import json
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


def hosted_notarized_digest(data: bytes, source_sha: str, version: str) -> str:
    receipt = json.loads(data)
    if (not isinstance(receipt, dict) or set(receipt) != {"source_sha", "version", "archive_sha256"}
            or receipt["source_sha"] != source_sha or receipt["version"] != version
            or not is_sha256(receipt["archive_sha256"])):
        raise ValueError("hosted notarization receipt does not bind the exact source/version/digest")
    return receipt["archive_sha256"]

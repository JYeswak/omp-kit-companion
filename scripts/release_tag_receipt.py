"""Native tag push acknowledgments and durable creation receipts."""
from __future__ import annotations

import argparse
import json
from pathlib import Path


def expected_tag_ack(destination: str, source: str, version: str) -> str:
    return f"To {destination}\n*\t{source}:refs/tags/v{version}\t[new tag]\nDone\n"


def read_creation_ack(args: argparse.Namespace) -> str:
    """Reject unchanged, conflicting, or unacknowledged push results."""
    expected = expected_tag_ack(args.destination, args.source_sha, args.version).splitlines()
    ack = Path(args.ack).read_text(encoding="utf-8")
    if args.push_status != 0 or ack.splitlines() != expected:
        raise ValueError("OUTCOME_UNKNOWN: no unique exact new-tag creation acknowledgment; signing not dispatched")
    return ack


def write_creation_receipt(args: argparse.Namespace, selection: dict, ack: str) -> int:
    """Save the producer acknowledgment only for the admitted allocation."""
    if (selection.get("source_sha") != args.source_sha or selection.get("version") != args.version
            or selection.get("repository") != args.repository):
        raise ValueError("tag creator receipt differs from the authorized allocation")
    receipt = {
        "schema_version": 1, "repository": args.repository,
        "publisher_id": args.publisher_id, "publisher_attempt": args.publisher_attempt,
        "selection": selection, "destination": args.destination,
        "ack": ack, "push_status": args.push_status,
    }
    target = Path(args.output)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(receipt, sort_keys=True) + "\n", encoding="utf-8")
    return 0

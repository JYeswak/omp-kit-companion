#!/usr/bin/env python3
"""Verify public release archives with three independent, bounded consumer chains."""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import sys
import threading
import time

from kitlib_run import run
import pysafe

SHIP = ("darwin-arm64-none", "linux-arm64-gnu", "linux-x64-gnu")
BUNDLE_LIMIT = 16 * 1024 * 1024
DRAFT_RECEIPT = ".verified-release-siblings.json"


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def release_assets(repo: str, version: str, *, draft: bool) -> dict[str, str]:
    result = run(["gh", "release", "view", "v" + version, "--repo", repo,
                  "--json", "tagName,isDraft,assets"], deadline_s=120, max_output_bytes=1024 * 1024)
    if result.rc != 0 or result.timed_out or result.truncated:
        raise ValueError("cannot read the exact release's assets")
    doc = json.loads(result.stdout)
    if doc["tagName"] != "v" + version or doc["isDraft"] is not draft:
        raise ValueError("release tag or draft state differs")
    assets = {}
    for asset in doc["assets"]:
        name, digest = asset["name"], asset["digest"]
        if (not isinstance(name, str) or name in assets or not isinstance(digest, str)
                or not digest.startswith("sha256:") or len(digest) != 71
                or any(c not in "0123456789abcdef" for c in digest[7:])):
            raise ValueError(f"missing or ambiguous release asset digest: {name!r}")
        assets[name] = digest
    return assets


def asset_digests(public: Path, version: str) -> tuple[dict[str, str], dict[str, str]]:
    archives = [f"omp-kit-v{version}-{platform}.tar.gz" for platform in SHIP]
    required = {name: "sha256:" + sha256_file(public / name) for name in ("SHA256SUMS", "release-index.json", *archives)}
    siblings = {name + ".sigstore.json": "sha256:" + sha256_file(public / (name + ".sigstore.json")) for name in archives}
    return required, siblings


def attach_verified(public: Path, version: str, repo: str) -> None:
    required, siblings = asset_digests(public, version)
    with (public / DRAFT_RECEIPT).open("rb") as source:
        verified = json.loads(source.read(4096))
    if verified != {"repo": repo, "version": version, "assets": {**required, **siblings}}:
        raise ValueError("draft bytes changed after archive signature verification")
    allowed_sboms = {f"sbom-{platform}.spdx.json" for platform in SHIP}
    before = release_assets(repo, version, draft=True)
    for name in before.keys() - required.keys() - siblings.keys() - allowed_sboms:
        raise ValueError("unexpected draft asset: " + name)
    for name, digest in required.items():
        if before.get(name) != digest:
            raise ValueError("draft archive/index/checksum asset differs: " + name)
    for name, digest in siblings.items():
        if name in before and before[name] != digest:
            raise ValueError("existing draft signature differs (not replaced): " + name)
    missing = [str(public / name) for name in siblings if name not in before]
    if missing:
        result = run(["gh", "release", "upload", "v" + version, "--repo", repo, *missing],
                     deadline_s=120, max_output_bytes=1024 * 1024)
        if result.rc != 0 or result.timed_out or result.truncated:
            raise ValueError("signature upload did not finish; draft stays unpublished")
    if release_assets(repo, version, draft=True) != {**before, **siblings}:
        raise ValueError("draft asset readback differs from the verified upload set")
    print("RELEASE_SIBLINGS_VERIFIED " + " ".join(siblings))


def verify_published(public: Path, version: str, repo: str) -> None:
    archives = [f"omp-kit-v{version}-{platform}.tar.gz" for platform in SHIP]
    names = ["SHA256SUMS", "release-index.json", *archives, *(name + ".sigstore.json" for name in archives)]
    remote = release_assets(repo, version, draft=False)
    allowed_sboms = {f"sbom-{platform}.spdx.json" for platform in SHIP}
    if remote.keys() - set(names) - allowed_sboms:
        raise ValueError("published release has unexpected assets")
    for name in names:
        if remote.get(name) != "sha256:" + sha256_file(public / name):
            raise ValueError("published asset readback differs: " + name)


def provenance_candidates(raw: bytes) -> bytes:
    # gh api cannot combine --slurp and --jq. Pass every candidate to
    # the policy verifier rather than choosing from unverified metadata.
    return "".join(
        json.dumps(attestation["bundle"], separators=(",", ":")) + "\n"
        for page in json.loads(raw) for attestation in page["attestations"]
    ).encode()


def first_verified_provenance(raw: bytes) -> bytes:
    selected = None
    selected_index = None
    for bundle in json.loads(raw):
        index = bundle["verificationMaterial"]["tlogEntries"][0]["logIndex"]
        if not isinstance(index, str) or not index.isascii() or not index.isdecimal():
            raise ValueError("invalid transparency log index")
        index = int(index)
        if selected_index is None or index < selected_index:
            selected, selected_index = bundle, index
        elif index == selected_index and selected != bundle:
            raise ValueError("different verified bundles have the same transparency log index")
    if selected is None:
        raise ValueError("no verified provenance bundle")
    return (json.dumps(selected, sort_keys=True, separators=(",", ":")) + "\n").encode()


def verify_archive(public: Path, platform: str, version: str, repo: str,
                   installer: str, cancelled: threading.Event, bundle_mode: str) -> tuple[bool, str, str]:
    archive = public / f"omp-kit-v{version}-{platform}.tar.gz"
    output: list[str] = []
    errors: list[str] = []

    def step(name: str, argv: list[str], deadline: int, cap: int):
        started = time.monotonic()
        result = run(argv, deadline_s=deadline, max_output_bytes=cap)
        output.append(f"== substep verify.{name}.{platform} took {time.monotonic() - started:.3f}s\n")
        errors.append(result.stderr.decode(errors="replace"))
        return result

    try:
        sha256 = sha256_file(archive)
        if cancelled.is_set():
            return False, "", "archive verification cancelled\n"
        bundle = Path(str(archive) + ".sigstore.json")
        if bundle_mode != "verify":
            endpoint = f"repos/{repo}/attestations/sha256:{sha256}"
            args = ["gh", "api", "--hostname", "github.com"]
            if bundle_mode == "prepare":
                endpoint += "?predicate_type=provenance&per_page=100"
                args += ["--paginate", "--slurp", endpoint]
            else:
                args += [endpoint, "--jq", ".attestations[].bundle | tojson"]
            fetched = step("attestation-fetch", args, 120, BUNDLE_LIMIT)
            if fetched.rc != 0 or fetched.timed_out or fetched.truncated or not fetched.stdout.strip():
                errors.append(f"no attestation bundle for {platform} ({sha256})\n")
                return False, "".join(output), "".join(errors)
            try:
                payload = provenance_candidates(fetched.stdout) if bundle_mode == "prepare" else fetched.stdout
            except (ValueError, TypeError, KeyError, IndexError):
                errors.append(f"invalid provenance response for {platform} ({sha256})\n")
                return False, "".join(output), "".join(errors)
            bundle.write_bytes(payload)
        if cancelled.is_set():
            return False, "".join(output), "archive verification cancelled\n"
        mode = {"prepare": "attestation-release-candidates", "verify": "attestation-release-sibling"}.get(
            bundle_mode, "attestation")
        verified = step("installer-verifier", [sys.executable, "-I", "-c", installer,
                        mode, str(archive), version, "unused"], 180,
                        BUNDLE_LIMIT if bundle_mode == "prepare" else 1024 * 1024)
        if verified.rc != 0 or verified.timed_out or verified.truncated:
            errors.append(f"the consumer verifier refuses {platform}\n")
            return False, "".join(output), "".join(errors)
        if bundle_mode == "prepare":
            try:
                bundle.write_bytes(first_verified_provenance(verified.stdout))
            except (ValueError, TypeError, KeyError, IndexError):
                errors.append(f"no unambiguous verified provenance bundle for {platform} ({sha256})\n")
                return False, "".join(output), "".join(errors)
        else:
            output.append(verified.stdout.decode(errors="replace"))
        output.append(f"CONSUMER_VERIFY=ok platform={platform} sha256={sha256}\n")
        return True, "".join(output), "".join(errors)
    except (OSError, ValueError) as exc:
        errors.append(f"public verification failed for {platform}: {exc}\n")
        return False, "".join(output), "".join(errors)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--public", type=Path, required=True)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--repo", required=True)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--prepare-draft-siblings", action="store_true")
    modes.add_argument("--attach-draft-siblings", action="store_true")
    modes.add_argument("--verify-siblings", action="store_true")
    parser.add_argument("platforms", nargs="+")
    args = parser.parse_args()
    mode = "prepare" if args.prepare_draft_siblings else "verify" if args.verify_siblings else "legacy"
    if (mode != "legacy" or args.attach_draft_siblings) and (len(args.platforms) != len(SHIP) or set(args.platforms) != set(SHIP)):
        parser.error("signature siblings require the exact three-platform ship set")
    if args.attach_draft_siblings:
        try:
            attach_verified(args.public, args.version, args.repo)
        except (OSError, ValueError, KeyError, TypeError) as exc:
            print("RELEASE_SIBLING_REFUSED: " + str(exc), file=sys.stderr)
            return 4
        return 0
    installer = (args.source / "installer/install.py").read_text()
    cancelled = threading.Event()
    # One chain per archive/bundle. Joining in ship order keeps logs deterministic;
    # every result is consumed and any nonzero exit, timeout or truncation refuses.
    with ThreadPoolExecutor(max_workers=3) as pool:
        with pysafe.cancel_on_signals():
            futures = [pool.submit(verify_archive, args.public, platform, args.version,
                                   args.repo, installer, cancelled, mode) for platform in args.platforms]
            try:
                results = [future.result(timeout=310) for future in futures]
            except BaseException:
                cancelled.set()
                for future in futures:
                    future.cancel()
                pysafe.kill_live_groups()
                raise
    for _, output, errors in results:
        sys.stdout.write(output)
        sys.stderr.write(errors)
    if not all(ok for ok, _, _ in results):
        return 4
    try:
        if args.prepare_draft_siblings:
            required, siblings = asset_digests(args.public, args.version)
            receipt = {"repo": args.repo, "version": args.version, "assets": {**required, **siblings}}
            (args.public / DRAFT_RECEIPT).write_text(json.dumps(receipt), encoding="utf-8")
        elif args.verify_siblings:
            verify_published(args.public, args.version, args.repo)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print("RELEASE_SIBLING_REFUSED: " + str(exc), file=sys.stderr)
        return 4
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except pysafe.Cancelled as exc:
        sys.exit(128 + exc.signum)

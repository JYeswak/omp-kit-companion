#!/usr/bin/env python3
"""Verify public release archives with three independent, bounded consumer chains."""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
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
SPDX_PREDICATE = "https://spdx.dev/Document/v2.3"


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def release_assets(repo: str, version: str, *, draft: bool, release_id: int | None = None) -> dict[str, str]:
    fields = "tagName,isDraft,assets"
    if release_id is not None:
        fields += ",databaseId,isImmutable"
    result = run(["gh", "release", "view", "v" + version, "--repo", repo,
                  "--json", fields], deadline_s=120, max_output_bytes=1024 * 1024)
    if result.rc != 0 or result.timed_out or result.truncated:
        raise ValueError("cannot read the exact release's assets")
    doc = json.loads(result.stdout)
    if doc["tagName"] != "v" + version or doc["isDraft"] is not draft:
        raise ValueError("release tag or draft state differs")
    if release_id is not None and (type(doc.get("databaseId")) is not int
                                   or doc["databaseId"] != release_id or doc.get("isImmutable") is not True):
        raise ValueError("public release ID or immutability differs")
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


def attach_verified(public: Path, version: str, repo: str, sboms: Path | None) -> None:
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
    uploads = {name: public / name for name in siblings}
    spdx_digests = {}
    if sboms is not None:
        for platform in SHIP:
            name = f"sbom-{platform}.spdx.json"
            path = sboms / name
            raw = read_spdx(path)
            inventory = spdx_inventory(raw)
            digest = "sha256:" + hashlib.sha256(raw).hexdigest()
            if name in before and before[name] != digest:
                # The generator runs on retry, but the original SPDX creation time
                # and signed bytes belong to the first attachment.
                existing = run(["gh", "release", "download", "v" + version, "--repo", repo,
                                "--pattern", name, "--output", "-"], deadline_s=30,
                               max_output_bytes=BUNDLE_LIMIT)
                if (existing.rc != 0 or existing.timed_out or existing.truncated or existing.total_truncated
                        or "sha256:" + hashlib.sha256(existing.stdout).hexdigest() != before[name]
                        or spdx_inventory(existing.stdout) != inventory):
                    raise ValueError("existing draft SPDX differs (not replaced): " + name)
                digest = before[name]
            uploads[name] = path
            spdx_digests[name] = digest
    wanted = {**siblings, **spdx_digests}
    missing = [str(path) for name, path in uploads.items() if name not in before]
    if missing:
        result = run(["gh", "release", "upload", "v" + version, "--repo", repo, *missing],
                     deadline_s=120, max_output_bytes=1024 * 1024)
        if result.rc != 0 or result.timed_out or result.truncated:
            raise ValueError("signature or SPDX upload did not finish; draft stays unpublished")
    if release_assets(repo, version, draft=True) != {**before, **wanted}:
        raise ValueError("draft asset readback differs from the verified upload set")
    print("RELEASE_SIBLINGS_VERIFIED " + " ".join(siblings))
    if spdx_digests:
        subjects = [{
            "platform": platform,
            "archive": f"omp-kit-v{version}-{platform}.tar.gz",
            "archive_digest": required[f"omp-kit-v{version}-{platform}.tar.gz"],
            "sbom_digest": spdx_digests[f"sbom-{platform}.spdx.json"],
        } for platform in SHIP]
        print("DRAFT_SPDX_RETAINED " + json.dumps(subjects, separators=(",", ":")))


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


def unique_members(pairs: list[tuple]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate SPDX JSON member")
        result[key] = value
    return result


def canonical_document(value: object) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def read_spdx(path: Path) -> bytes:
    with path.open("rb") as source:
        raw = source.read(BUNDLE_LIMIT + 1)
    if len(raw) > BUNDLE_LIMIT:
        raise ValueError("SPDX document exceeds the verification limit: " + path.name)
    return raw


def spdx_document(raw: bytes) -> dict:
    document = json.loads(raw, object_pairs_hook=unique_members)
    if (not isinstance(document, dict) or document.get("spdxVersion") != "SPDX-2.3"
            or document.get("SPDXID") != "SPDXRef-DOCUMENT"):
        raise ValueError("expected an SPDX 2.3 document")
    return document


def spdx_inventory(raw: bytes) -> str:
    document = spdx_document(raw)
    created = document["creationInfo"].pop("created")
    datetime.strptime(created, "%Y-%m-%dT%H:%M:%SZ")
    return canonical_document(document)


class SpdxUnavailable(ValueError):
    """No verified answer from the provider; not proof of absence."""


def verify_spdx(public: Path, sboms: Path, version: str, repo: str, source_digest: str,
                release_id: int | None) -> dict[str, str]:
    """Bind each signed predicate to the retained digest of the same release asset."""
    hosted = release_assets(repo, version, draft=release_id is None, release_id=release_id)

    def verify(platform: str) -> tuple[str, str]:
        archive = public / f"omp-kit-v{version}-{platform}.tar.gz"
        name = f"sbom-{platform}.spdx.json"
        raw = read_spdx(sboms / name)
        document = spdx_document(raw)
        sbom_digest = "sha256:" + hashlib.sha256(raw).hexdigest()
        if hosted.get(name) != sbom_digest:
            raise ValueError("hosted SPDX digest differs: " + name)
        archive_digest = sha256_file(archive)
        if hosted.get(archive.name) != "sha256:" + archive_digest:
            raise ValueError("hosted archive digest differs: " + archive.name)
        result = run(["gh", "attestation", "verify", str(archive), "--repo", repo, "--hostname", "github.com",
                      "--source-digest", source_digest, "--source-ref", "refs/tags/v" + version,
                      "--signer-workflow", repo + "/.github/workflows/release.yml",
                      "--cert-oidc-issuer", "https://token.actions.githubusercontent.com",
                      "--predicate-type", SPDX_PREDICATE, "--format", "json",
                      "--jq", "map(.verificationResult.statement)"],
                     deadline_s=30, max_output_bytes=BUNDLE_LIMIT)
        if result.rc != 0 or result.timed_out or result.truncated or result.total_truncated:
            raise SpdxUnavailable("no verified SPDX response: " + platform)
        expected = canonical_document(document)
        statements = json.loads(result.stdout, object_pairs_hook=unique_members)
        if not isinstance(statements, list):
            raise TypeError("invalid verified SPDX statement list: " + platform)
        for statement in statements:
            if (statement["predicateType"] == SPDX_PREDICATE
                    and any(subject.get("name") == archive.name and subject["digest"].get("sha256") == archive_digest
                            for subject in statement["subject"])
                    and canonical_document(statement["predicate"]) == expected):
                return name, sbom_digest
        raise ValueError("no exact signed SPDX predicate: " + platform)

    with pysafe.cancel_on_signals(), ThreadPoolExecutor(max_workers=len(SHIP)) as pool:
        return dict(pool.map(verify, SHIP))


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
    parser.add_argument("--source-digest", help="exact source commit for SPDX verification")
    parser.add_argument("--release-id", type=int, help="exact immutable release ID for --verify-public-spdx")
    parser.add_argument("--retain-spdx", metavar="SBOM_DIR", type=Path, help="retain exact SPDX bytes with --attach-draft-siblings")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--prepare-draft-siblings", action="store_true")
    modes.add_argument("--attach-draft-siblings", action="store_true")
    modes.add_argument("--verify-siblings", action="store_true")
    modes.add_argument("--verify-draft-spdx", metavar="SBOM_DIR", type=Path, help="check exact draft assets; never upload or publish")
    modes.add_argument("--verify-public-spdx", metavar="SBOM_DIR", type=Path, help="check exact immutable assets; never upload or publish")
    parser.add_argument("platforms", nargs="+")
    args = parser.parse_args()
    if args.retain_spdx is not None and not args.attach_draft_siblings:
        parser.error("--retain-spdx is only accepted with --attach-draft-siblings")
    spdx_dir = args.verify_draft_spdx or args.verify_public_spdx
    if args.source_digest is not None and spdx_dir is None:
        parser.error("--source-digest is only accepted with --verify-draft-spdx or --verify-public-spdx")
    if args.verify_public_spdx is not None:
        if args.release_id is None or args.release_id <= 0:
            parser.error("--verify-public-spdx requires a positive --release-id")
    elif args.release_id is not None:
        parser.error("--release-id is only accepted with --verify-public-spdx")
    mode = "prepare" if args.prepare_draft_siblings else "verify" if args.verify_siblings else "legacy"
    if (mode != "legacy" or args.attach_draft_siblings or spdx_dir is not None) and (
            len(args.platforms) != len(SHIP) or set(args.platforms) != set(SHIP)):
        parser.error("release verification requires the exact three-platform ship set")
    if spdx_dir is not None:
        source_digest = args.source_digest or ""
        if len(source_digest) not in (40, 64) or any(c not in "0123456789abcdef" for c in source_digest):
            parser.error("SPDX verification requires the exact --source-digest")
        prefix = "PUBLIC_SPDX" if args.release_id is not None else "DRAFT_SPDX"
        try:
            proved = verify_spdx(args.public, spdx_dir, args.version, args.repo, source_digest, args.release_id)
        except SpdxUnavailable as exc:
            print(prefix + "_UNKNOWN: " + str(exc), file=sys.stderr)
            return 3
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
            print(prefix + "_REFUSED: " + str(exc), file=sys.stderr)
            return 4
        print(prefix + "_VERIFIED " + json.dumps(proved, sort_keys=True))
        return 0
    if args.attach_draft_siblings:
        try:
            attach_verified(args.public, args.version, args.repo, args.retain_spdx)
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

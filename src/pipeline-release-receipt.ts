/**
 * Release-repro qualification (ompkit-lvx48z.18, conveyor C14): read the signed
 * release-cut receipt that scripts/release-local.sh writes as
 * `release-local-v<version>-released.json` and refuse qualification when the
 * receipt is missing, stale or records different bytes for this platform
 * artifact. The per-file SHA-256 comparison follows the REPROXM1 byte contract
 * in src/repro-check.ts; no release builder or new receipt producer is added.
 */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { parseReleaseIndexJson } from "./kit-release.ts";

const SHA256 = /^[a-f0-9]{64}$/;
const COMMIT_SHA = /^[a-f0-9]{40}$/;
const ATTEST_RUN_ID = /^[1-9]\d*$/;
const MAX_RECEIPT_BYTES = 65536;

export type ReleaseReproQualification =
	| { readonly ok: true; readonly version: string; readonly sourceSha: string; readonly platform: string;
		readonly artifact: { readonly filename: string; readonly sha256: string } }
	| { readonly ok: false; readonly code: string; readonly reason: string };

function sha256Hex(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function refusal(code: string, reason: string): ReleaseReproQualification {
	return { ok: false, code, reason };
}

/**
 * True when `indexPath` is this release's index for `assetKey` and `archivePath`
 * hashes to its digest: the check `planKitUpdate` applies before any activation.
 * A missing, partial or tampered file is false.
 */
export function pollTupleVerified(indexPath: string, archivePath: string, version: string, assetKey: string): boolean {
	try {
		for (const path of [indexPath, archivePath]) if (!lstatSync(path).isFile()) return false;
		const index = parseReleaseIndexJson(readFileSync(indexPath, "utf8"));
		const asset = index.assets[assetKey];
		return index.version === version && index.source_tag === `v${version}` && asset?.filename === basename(archivePath) &&
			sha256Hex(readFileSync(archivePath)) === asset.sha256;
	} catch { return false; }
}

/**
 * Qualify one published release against its signed release-cut receipt: schema
 * 1, released phase, exact version, signed conductor commit, release URL,
 * attestation run id, platform artifact name and the artifact SHA-256 bytes.
 */
export function qualifyReleaseRepro(input: {
	readonly receiptPath: string;
	readonly version: string;
	readonly repo: string;
	readonly platform: string;
	readonly archiveFilename: string;
	readonly archive: Uint8Array;
	readonly expectedSourceSha?: string;
}): ReleaseReproQualification {
	const { receiptPath, version, repo, platform, archiveFilename, archive, expectedSourceSha } = input;
	let text: string;
	try {
		const stat = lstatSync(receiptPath);
		if (!stat.isFile() || stat.size === 0 || stat.size > MAX_RECEIPT_BYTES)
			return refusal("RELEASE_RECEIPT_MISSING", `release-cut receipt ${basename(receiptPath)} is missing or not a regular file`);
		text = readFileSync(receiptPath, "utf8");
	} catch {
		return refusal("RELEASE_RECEIPT_MISSING", `release-cut receipt ${basename(receiptPath)} is missing or unreadable`);
	}
	let parsed: unknown;
	try { parsed = JSON.parse(text); } catch { return refusal("RELEASE_RECEIPT_INVALID", "release-cut receipt is not valid JSON"); }
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
		return refusal("RELEASE_RECEIPT_INVALID", "release-cut receipt is not a JSON object");
	const receipt = parsed as Record<string, unknown>;
	if (receipt.schema_version !== 1)
		return refusal("RELEASE_RECEIPT_INVALID", "release-cut receipt schema_version is not 1");
	if (receipt.phase !== "released" || receipt.installed !== false)
		return refusal("RELEASE_RECEIPT_UNSIGNED", "release-cut receipt is not a released, unsigned install receipt");
	if (receipt.version !== version)
		return refusal("RELEASE_RECEIPT_STALE", `receipt version ${String(receipt.version)} does not match published ${version}`);
	const sourceSha = receipt.source_sha;
	if (typeof sourceSha !== "string" || !COMMIT_SHA.test(sourceSha))
		return refusal("RELEASE_RECEIPT_INVALID", "release-cut receipt source_sha is not a 40-hex signed conductor commit");
	if (expectedSourceSha !== undefined && sourceSha !== expectedSourceSha)
		return refusal("RELEASE_RECEIPT_STALE", `receipt source_sha ${sourceSha.slice(0, 12)} differs from expected ${expectedSourceSha.slice(0, 12)}`);
	if (receipt.release_url !== `https://github.com/${repo}/releases/tag/v${version}`)
		return refusal("RELEASE_RECEIPT_STALE", "release-cut receipt release_url does not name this repository and version");
	if (typeof receipt.attest_run_id !== "string" || !ATTEST_RUN_ID.test(receipt.attest_run_id))
		return refusal("RELEASE_RECEIPT_UNSIGNED", "release-cut receipt has no positive attest_run_id");
	const stem = `omp-kit-v${version}-${platform}`;
	if (archiveFilename !== `${stem}.tar` && archiveFilename !== `${stem}.tar.gz`)
		return refusal("RELEASE_REPRO_PLATFORM", `artifact ${archiveFilename} does not name platform ${platform} and version ${version}`);
	const digests = receipt.sha256;
	if (digests === null || typeof digests !== "object" || Array.isArray(digests))
		return refusal("RELEASE_REPRO_MISSING", "release-cut receipt has no sha256 artifact map");
	const signed = (digests as Record<string, unknown>)[archiveFilename];
	if (typeof signed !== "string" || !SHA256.test(signed))
		return refusal("RELEASE_REPRO_MISSING", `release-cut receipt records no SHA-256 for ${archiveFilename}`);
	const actual = sha256Hex(archive);
	if (actual !== signed)
		return refusal("RELEASE_REPRO_MISMATCH", `artifact bytes ${actual} differ from receipt bytes ${signed} for ${archiveFilename}`);
	return { ok: true, version, sourceSha, platform, artifact: { filename: archiveFilename, sha256: signed } };
}

/**
 * Qualify a polled release when the caller supplies the signed release-cut
 * receipt path: a missing, stale, unsigned or byte-different receipt refuses
 * before the poll returns a tuple or the updater activates anything. A caller
 * with no receipt path keeps the existing index/archive poll behaviour.
 */
export function qualifyPublishedReceipt(input: {
	readonly receiptPath: string;
	readonly repo: string;
	readonly version: string;
	readonly platform: string;
	readonly archivePath: string;
}): ReleaseReproQualification {
	let archive: Buffer;
	try {
		if (!lstatSync(input.archivePath).isFile())
			return refusal("RELEASE_REPRO_MISSING", `artifact ${basename(input.archivePath)} is missing`);
		archive = readFileSync(input.archivePath);
	} catch {
		return refusal("RELEASE_REPRO_MISSING", `artifact ${basename(input.archivePath)} is unreadable`);
	}
	return qualifyReleaseRepro({
		receiptPath: input.receiptPath, version: input.version, repo: input.repo, platform: input.platform,
		archiveFilename: basename(input.archivePath), archive,
	});
}

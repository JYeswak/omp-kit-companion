import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parseReleaseIndexJson } from "./kit-release.ts";
import { acquireKitUpdateLock } from "./mutations.ts";
import { pollTupleVerified } from "./pipeline-release-receipt.ts";
import { DEFAULT_RELEASE_REPO } from "./plugin-release.ts";
import { KIT_UPDATE_REPO_PATTERN } from "./service-contract.ts";
import { ensureStateRootDir } from "./state-root.ts";
import { run } from "./kitlib/run.ts";
import type { KitUpdateInput } from "./kit-update.ts";

export type PublishedTuple = Pick<KitUpdateInput, "indexPath" | "archivePath" | "version" | "sourceTag">;
export type UpdateSourceResult =
	| { ok: true; tuple: PublishedTuple }
	| { ok: false; code: string; message: string; remediation: string };

const SEMVER = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const PLATFORMS: Record<string, string> = {
	"darwin/arm64/none": "darwin-arm64-none",
	"linux/arm64/gnu": "linux-arm64-gnu",
	"linux/x64/gnu": "linux-x64-gnu",
};
const GITHUB_TIMEOUT_S = 180; // product-deadline: one anonymous gh release lookup/download; a hung authority must fail closed

async function gh(argv: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }> {
	const result = await run(["gh", ...argv], { deadline_s: GITHUB_TIMEOUT_S, max_output_bytes: 256 * 1024 });
	return {
		code: result.rc ?? 1,
		stdout: Buffer.from(result.stdout).toString("utf8"),
		stderr: Buffer.from(result.stderr).toString("utf8"),
	};
}

function invalidAssetFilename(filename: string, stem: string): boolean {
	return filename.length > 255 || !filename.startsWith(stem) || !/^[A-Za-z0-9_.-]+\.tar(?:\.gz)?$/.test(filename);
}

/**
 * Resolve and verify the newest published kit release for this platform when the
 * operator supplied no local artifacts. The release tag is exact; the downloaded
 * index must name that version and platform asset, and the archive bytes must
 * match the index digest before a plan may observe them. Existing verified files
 * under the state root are reused; a tampered cache is re-downloaded and then
 * refused if it still does not verify. The attestation gate remains in apply.
 */
export async function resolvePublishedRelease(
	stateRoot: string,
	platform: KitUpdateInput["platform"],
): Promise<PublishedTuple> {
	const configured = process.env.OMP_KIT_UPDATE_REPO;
	const repo = configured === undefined || configured === "" ? DEFAULT_RELEASE_REPO : configured;
	if (!KIT_UPDATE_REPO_PATTERN.test(repo)) throw new Error("PUBLISHED_RELEASE_CONFIG");
	const target = PLATFORMS[`${platform.os}/${platform.arch}/${platform.libc}`];
	if (!target) throw new Error("PUBLISHED_RELEASE_PLATFORM_UNSUPPORTED");

	const viewed = await gh(["release", "view", "--repo", repo, "--json", "tagName", "--jq", ".tagName"]);
	if (viewed.code !== 0) throw new Error("PUBLISHED_RELEASE_UNAVAILABLE");
	const tag = viewed.stdout.trim();
	if (tag.length === 0 || tag.length > 64) throw new Error("PUBLISHED_RELEASE_UNVERIFIED");
	const version = tag.startsWith("v") ? tag.slice(1) : tag;
	if (!SEMVER.test(version)) throw new Error("PUBLISHED_RELEASE_UNVERIFIED");
	const sourceTag = `v${version}`;

	ensureStateRootDir(stateRoot);
	const lock = acquireKitUpdateLock(stateRoot);
	try {
		const dir = join(stateRoot, `published-${version}`);
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const indexPath = join(dir, "release-index.json");
		const stem = `omp-kit-v${version}-${target}`;
		const readAsset = (): string => {
			if (!lstatSync(indexPath).isFile()) throw new Error("index is not a regular file");
			const index = parseReleaseIndexJson(readFileSync(indexPath, "utf8"));
			if (index.version !== version || index.source_tag !== sourceTag) throw new Error("index identity mismatch");
			const asset = index.assets[target];
			if (!asset || invalidAssetFilename(asset.filename, stem)) throw new Error("invalid asset filename");
			return asset.filename;
		};
		let asset: string | undefined;
		try { asset = readAsset(); } catch { /* Replace incomplete or invalid cached indexes from the release. */ }
		if (!asset || !pollTupleVerified(indexPath, join(dir, asset), version, target)) {
			const indexDownload = await gh(["release", "download", sourceTag, "--repo", repo,
				"--pattern", "release-index.json", "--dir", dir, "--clobber"]);
			if (indexDownload.code !== 0) throw new Error("PUBLISHED_RELEASE_UNAVAILABLE");
			try { asset = readAsset(); } catch { throw new Error("PUBLISHED_RELEASE_UNVERIFIED"); }
			const archiveDownload = await gh(["release", "download", sourceTag, "--repo", repo,
				"--pattern", asset, "--dir", dir, "--clobber"]);
			if (archiveDownload.code !== 0) throw new Error("PUBLISHED_RELEASE_UNAVAILABLE");
		}
		const archivePath = join(dir, asset);
		if (resolve(indexPath) !== indexPath || dirname(indexPath) !== dirname(archivePath)) throw new Error("PUBLISHED_RELEASE_UNVERIFIED");
		if (!pollTupleVerified(indexPath, archivePath, version, target)) throw new Error("ARCHIVE_DIGEST_MISMATCH");
		return { indexPath, archivePath, version, sourceTag };
	} finally {
		lock.release();
	}
}

/** Resolve the update source from an explicit complete local tuple or the verified published release. */
export async function resolveUpdateSource(input: {
	version: unknown; indexPath: unknown; archivePath: unknown; stateRoot: string; platform: KitUpdateInput["platform"];
}): Promise<UpdateSourceResult> {
	const { version, indexPath, archivePath } = input;
	const supplied = version !== undefined || indexPath !== undefined || archivePath !== undefined;
	const complete = typeof version === "string" && typeof indexPath === "string" && typeof archivePath === "string" &&
		[indexPath, archivePath].every(path => isAbsolute(path) && resolve(path) === path);
	if (supplied && !complete) return { ok: false, code: "LOCAL_SOURCE_REQUIRED",
		message: "Kit update requires all three exact local paths or none to resolve the published release",
		remediation: "Pass --version X.Y.Z --index ABSOLUTE_INDEX --archive ABSOLUTE_ARCHIVE; or omit all three to resolve and verify the published release." };
	if ((process.platform !== "darwin" && process.platform !== "linux") || (process.arch !== "arm64" && process.arch !== "x64"))
		return { ok: false, code: "UNSUPPORTED_PLATFORM",
			message: "No native kit archive target is available for this operating system or architecture",
			remediation: "Use a supported macOS or GNU/Linux arm64/x64 target." };
	if (complete) return { ok: true, tuple: { version, sourceTag: `v${version}`, indexPath, archivePath } };
	try { return { ok: true, tuple: await resolvePublishedRelease(input.stateRoot, input.platform) }; }
	catch (error) {
		const message = error instanceof Error ? error.message : "";
		return { ok: false, code: /^[A-Z][A-Z_]+$/.test(message) ? message : "PUBLISHED_RELEASE_UNVERIFIED",
			message: "Cannot resolve and verify the published kit release",
			remediation: "Check public GitHub release access, then pass --version X.Y.Z --index ABSOLUTE_INDEX --archive ABSOLUTE_ARCHIVE to use local artifacts." };
	}
}

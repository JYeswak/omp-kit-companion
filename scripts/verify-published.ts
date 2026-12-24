#!/usr/bin/env bun
/** Verify the exact bytes users download after a release is published. */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/kitlib/run.ts";
import { ownedTmp } from "../src/kitlib/tmp.ts";
import { RELEASE_BINARY_NAME } from "../src/kit-release.ts";

export type Asset = { name: string; size: number; sha256: string };
export type ReleaseSnapshot = { tag: string; tagSha: string; releaseId: number; assets: Asset[] };
type RemoteAsset = Asset & { id: number };
const SMOKE_PLATFORM = "linux-x64-gnu";
const ARCHIVE_PLATFORM = /^(?:darwin|linux)-(?:arm64|x64)-(?:none|gnu)$/;
const DIGEST = /^[0-9a-f]{64}$/;
export type VerificationReason =
  | "ASSET_MISSING" | "ASSET_INVENTORY_MISMATCH" | "ASSET_SIZE_MISMATCH"
  | "ASSET_DIGEST_MISMATCH" | "SIGNATURE_INVALID" | "OFFLINE_SMOKE_FAILED"
  | "RELEASE_MUTATED" | "TAG_MOVED" | "TAG_SOURCE_MISMATCH" | "READBACK_FAILED";

export class PublishedReleaseError extends Error {
  constructor(public readonly reason: VerificationReason, detail = "") {
    super(`${reason}${detail ? `: ${detail}` : ""}`);
    this.name = "PublishedReleaseError";
  }
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const sorted = (assets: Asset[]) => [...assets].sort((a, b) => a.name.localeCompare(b.name));
const sameAssets = (a: Asset[], b: Asset[]) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/** Pure gate used by CI and planted-failure tests. No network or filesystem effects. */
export function verifyPublishedBytes(
  expected: ReleaseSnapshot,
  reread: ReleaseSnapshot,
  bytes: Map<string, Uint8Array>,
  signatureValid: boolean,
): void {
  if (expected.tagSha !== reread.tagSha) throw new PublishedReleaseError("TAG_MOVED");
  if (expected.tag !== reread.tag || expected.releaseId !== reread.releaseId || !sameAssets(expected.assets, reread.assets)) {
    throw new PublishedReleaseError("RELEASE_MUTATED");
  }
  if (!signatureValid) throw new PublishedReleaseError("SIGNATURE_INVALID");
  const expectedNames = sorted(expected.assets).map((asset) => asset.name);
  const actualNames = [...bytes.keys()].sort();
  if (JSON.stringify(actualNames) !== JSON.stringify(expectedNames)) {
    throw new PublishedReleaseError(actualNames.length < expectedNames.length ? "ASSET_MISSING" : "ASSET_INVENTORY_MISMATCH");
  }
  for (const asset of expected.assets) {
    const data = bytes.get(asset.name);
    if (!data) throw new PublishedReleaseError("ASSET_MISSING", asset.name);
    if (data.byteLength !== asset.size) throw new PublishedReleaseError("ASSET_SIZE_MISMATCH", asset.name);
    if (sha256(data) !== asset.sha256) throw new PublishedReleaseError("ASSET_DIGEST_MISMATCH", asset.name);
  }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new PublishedReleaseError("ASSET_INVENTORY_MISMATCH");
  return value as Record<string, unknown>;
}
const text = new TextDecoder();
async function ghJson(endpoint: string): Promise<unknown> {
  const result = await run(["gh", "api", endpoint], { deadline_s: 30, max_output_bytes: 512 * 1024 });
  if (result.rc !== 0 || result.truncated) throw new PublishedReleaseError("READBACK_FAILED", endpoint);
  return JSON.parse(text.decode(result.stdout));
}
function assetFromRemote(value: unknown): RemoteAsset {
  const { id, name, size, digest } = record(value);
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 || typeof name !== "string" ||
      typeof size !== "number" || !Number.isSafeInteger(size) || size < 0 ||
      typeof digest !== "string" || !digest.startsWith("sha256:") || !DIGEST.test(digest.slice(7))) {
    throw new PublishedReleaseError("ASSET_INVENTORY_MISMATCH");
  }
  return { id, name, size, sha256: digest.slice(7) };
}
async function snapshot(repo: string, tag: string): Promise<Omit<ReleaseSnapshot, "assets"> & { assets: RemoteAsset[] }> {
  const [releaseData, tagData] = await Promise.all([
    ghJson(`repos/${repo}/releases/tags/${tag}`),
    ghJson(`repos/${repo}/git/ref/tags/${tag}`),
  ]);
  const release = record(releaseData);
  const ref = record(record(tagData).object);
  if (release.tag_name !== tag || release.draft !== false || typeof release.id !== "number" ||
      !Number.isSafeInteger(release.id) || release.id < 1) {
    throw new PublishedReleaseError("RELEASE_MUTATED", tag);
  }
  if (ref.type !== "commit" || typeof ref.sha !== "string" || !/^[0-9a-f]{40}$/.test(ref.sha)) {
    throw new PublishedReleaseError("TAG_SOURCE_MISMATCH", tag);
  }
  if (!Array.isArray(release.assets)) throw new PublishedReleaseError("ASSET_INVENTORY_MISMATCH");
  const assets = release.assets.map(assetFromRemote);
  if (new Set(assets.map(asset => asset.name)).size !== assets.length) throw new PublishedReleaseError("ASSET_INVENTORY_MISMATCH");
  return { tag, tagSha: ref.sha, releaseId: release.id, assets };
}
function manifestAssets(value: unknown, tag: string): { name: string; sha256: string }[] {
  const root = record(value);
  if (root.version !== tag.slice(1)) throw new PublishedReleaseError("ASSET_INVENTORY_MISMATCH", "index version differs from tag");
  return Object.entries(record(root.assets)).map(([platform, entry]) => {
    const { filename, sha256: digest } = record(entry);
    const name = `omp-kit-${tag}-${platform}.tar.gz`;
    if (!ARCHIVE_PLATFORM.test(platform) || filename !== name || typeof digest !== "string" || !DIGEST.test(digest)) {
      throw new PublishedReleaseError("ASSET_INVENTORY_MISMATCH", platform);
    }
    return { name, sha256: digest };
  });
}
async function verifyAttested(path: string, repo: string, tag: string, sourceSha: string): Promise<void> {
  const result = await run(["gh", "attestation", "verify", path, "--repo", repo,
    "--predicate-type", "https://slsa.dev/provenance/v1", "--signer-workflow", `${repo}/.github/workflows/release.yml`,
    "--source-ref", `refs/tags/${tag}`, "--source-digest", sourceSha], { deadline_s: 60, max_output_bytes: 256 * 1024 });
  if (result.rc !== 0 || result.truncated) throw new PublishedReleaseError("SIGNATURE_INVALID", path);
}
async function download(repo: string, tag: string, name: string, dir: string): Promise<Uint8Array> {
  if (name.includes("/") || name === ".." || name.includes("\\")) throw new PublishedReleaseError("ASSET_INVENTORY_MISMATCH", name);
  const result = await run(["gh", "release", "download", tag, "--repo", repo, "--pattern", name, "--dir", dir],
    { deadline_s: 180, max_output_bytes: 16 * 1024 });
  if (result.rc !== 0 || result.truncated) throw new PublishedReleaseError("READBACK_FAILED", name);
  try { return readFileSync(join(dir, name)); } catch { throw new PublishedReleaseError("ASSET_MISSING", name); }
}
async function offlineSmoke(archive: string, root: string, version: string): Promise<boolean> {
  const extracted = join(root, "extracted");
  const home = join(root, "home");
  try {
    mkdirSync(extracted, { mode: 0o700 });
    mkdirSync(home, { mode: 0o700 });
    const unpacked = await run(["tar", "-xf", archive, "-C", extracted], { deadline_s: 60, max_output_bytes: 16 * 1024 });
    if (unpacked.rc !== 0 || unpacked.truncated) return false;
    const binary = join(extracted, RELEASE_BINARY_NAME);
    const env = { HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin", NO_COLOR: "1" };
    const command = { cwd: home, env, deadline_s: 15, max_output_bytes: 64 * 1024 };
    const observed = await run([binary, "--version"], command);
    if (observed.rc !== 0 || observed.truncated || text.decode(observed.stdout).trim() !== `omp-kit ${version}`) return false;
    const help = await run([binary, "--help"], command);
    return help.rc === 0 && !help.truncated;
  } catch { return false; }
}

export async function verifyFromGithub(repo: string, tag: string, manifestPath: string, expectedSourceSha: string): Promise<number> {
  const first = await snapshot(repo, tag);
  if (first.tagSha !== expectedSourceSha) throw new PublishedReleaseError("TAG_SOURCE_MISMATCH", tag);
  const index = readFileSync(manifestPath);
  const remoteIndex = first.assets.find(asset => asset.name === "release-index.json");
  if (!remoteIndex) throw new PublishedReleaseError("ASSET_MISSING", "release-index.json");
  if (remoteIndex.size !== index.byteLength || remoteIndex.sha256 !== sha256(index)) {
    throw new PublishedReleaseError("ASSET_DIGEST_MISMATCH", "release-index.json");
  }
  await verifyAttested(manifestPath, repo, tag, expectedSourceSha);
  const manifest = manifestAssets(JSON.parse(index.toString("utf8")), tag);
  const smokeName = `omp-kit-${tag}-${SMOKE_PLATFORM}.tar.gz`;
  if (!manifest.some(asset => asset.name === smokeName)) throw new PublishedReleaseError("ASSET_MISSING", smokeName);
  const work = ownedTmp("omp-kit-published"), root = work.path;
  try {
    const bytes = new Map<string, Uint8Array>();
    const expected: RemoteAsset[] = [];
    for (const match of manifest) {
      const actual = first.assets.find(asset => asset.name === match.name);
      if (!actual) throw new PublishedReleaseError("ASSET_MISSING", match.name);
      if (actual.sha256 !== match.sha256) throw new PublishedReleaseError("ASSET_DIGEST_MISMATCH", match.name);
      expected.push(actual);
      bytes.set(match.name, await download(repo, tag, match.name, root));
      await verifyAttested(join(root, match.name), repo, tag, expectedSourceSha);
    }
    const second = await snapshot(repo, tag);
    if (first.tagSha !== second.tagSha) throw new PublishedReleaseError("TAG_MOVED", tag);
    if (!sameAssets(first.assets, second.assets)) throw new PublishedReleaseError("RELEASE_MUTATED", "asset inventory");
    verifyPublishedBytes(
      { ...first, assets: expected },
      { ...second, assets: second.assets.filter(asset => bytes.has(asset.name)) },
      bytes, true,
    );
    if (!await offlineSmoke(join(root, smokeName), root, tag.slice(1))) {
      throw new PublishedReleaseError("OFFLINE_SMOKE_FAILED", smokeName);
    }
    return first.releaseId;
  } finally { work.cleanup(); }
}

if (import.meta.main) {
  const [repo, tag, sourceSha, manifest] = process.argv.slice(2);
  if (repo === "--self-test") {
    const bytes = new TextEncoder().encode("control");
    const snapshot: ReleaseSnapshot = { tag: "v1.0.0", tagSha: "a", releaseId: 1, assets: [{ name: "kit.tar", size: bytes.length, sha256: sha256(bytes) }] };
    verifyPublishedBytes(snapshot, snapshot, new Map([["kit.tar", bytes]]), true);
    for (const [reason, run] of [["ASSET_MISSING", () => verifyPublishedBytes(snapshot, snapshot, new Map(), true)], ["ASSET_DIGEST_MISMATCH", () => verifyPublishedBytes(snapshot, snapshot, new Map([["kit.tar", new TextEncoder().encode("tamper!")]]), true)], ["TAG_MOVED", () => verifyPublishedBytes(snapshot, { ...snapshot, tagSha: "b" }, new Map([["kit.tar", bytes]]), true)]] as const) {
      try { run(); throw new Error(`self-test did not fail: ${reason}`); } catch (error) { if (!(error instanceof PublishedReleaseError) || error.reason !== reason) throw error; }
    }
    console.log("published release verifier self-test: control and planted failures pass");
  } else if (!repo || !tag || !sourceSha || !manifest ||
      !/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag) || !/^[0-9a-f]{40}$/.test(sourceSha)) {
    console.error("usage: verify-published.ts OWNER/REPO vX.Y.Z SOURCE_SHA release-index.json"); process.exit(2);
  } else {
    try {
      const releaseId = await verifyFromGithub(repo, tag, manifest, sourceSha);
      console.log(`verified ${repo} ${tag}\nVERIFIED_RELEASE_ID=${releaseId}`);
    }
    catch (error) { console.error(error instanceof Error ? error.message : error); process.exit(1); }
  }
}

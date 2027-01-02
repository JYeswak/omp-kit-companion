import { createHash, createPublicKey, verify } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { ownedTmp } from "./kitlib/tmp.ts";
import { run } from "./kitlib/run.ts"; import { localInstallPostcheck } from "./install-postcheck.ts";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { assertFreshKitPlan, parseReleaseIndexJson, previewKitRelease, stageKitRelease, type BinaryReleaseInfo, type KitReleasePlan, type ReleaseManifest, type ReleasePlatform } from "./kit-release.ts";
import { replaceKitLink, switchScriptsLink, type KitScriptsLinkReport } from "./kit-scripts-link.ts";
export type { KitScriptsLinkReport };
import { redactFullTestCause, redactFullTestText, type FullTestCause, type FullTestReport, type RegexBudgetStageDiagnostics } from "./full-test-runner.ts";
import { bundledTestVerdict, releaseAcceptsTestVerdict } from "./test-verdict.ts";
import { isRecord } from "./type-guards.ts";
import { abortCompensatedKitUpdateReceipt, acquireKitUpdateLock, auditMutations, beginKitUpdateReceipt, inspectPendingKitUpdate, reconcileKitUpdateReceipt, writePrivate } from "./mutations.ts";
import { enclosingOmpPackageVersion, observeOmpLauncherVersion, resolveSeatOmp, resolveSeatOmpIdentity, type SeatOmpSource } from "./paths.ts";
import type { PresentationResult } from "./output.ts";
import { isSha256Hex } from "./regex-guards.ts";
import { compareSemver } from "./tool-update.ts";
import installerVerifierPath from "../installer/install.py";
const hashBuffer = Buffer.allocUnsafe(128 * 1024);
function shaFile(path: string): string {
 const digest = createHash("sha256");
 const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
 try {
  for (let count = readSync(fd, hashBuffer, 0, hashBuffer.length, null); count > 0;
   count = readSync(fd, hashBuffer, 0, hashBuffer.length, null)) digest.update(hashBuffer.subarray(0, count));
  return digest.digest("hex");
 } finally { closeSync(fd); }
}
const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;
const RECEIPT_ID = /^[a-f0-9-]+$/;

type KitInstallation = { version: string; sha256: string; target: string; binary: string };
export type KitUpdateInput = {
 prefix: string; stateRoot: string; home: string; project?: string; platform: ReleasePlatform;
 /** Explicit local index/archive tuple; activation additionally requires its authentic Sigstore bundle,
  * co-hosted as `<archive>.sigstore.json` or fetched from the attestation authority when absent. */
 indexPath: string; archivePath: string; version: string; sourceTag: string;
};
export type KitUpdatePlan = KitUpdateInput & {
 status: "CURRENT" | "UPDATE_AVAILABLE"; exitCode: 0; release: KitReleasePlan;
 current: KitInstallation; provenance: "INTEGRITY_ONLY";
};
export type KitUpdateRefusal = { status: "REFUSED" | "NETWORK_UNAVAILABLE"; exitCode: 2 | 4; reason: string; provenance: "UNVERIFIED" };
export type KitUpdatePreview = KitUpdatePlan | KitUpdateRefusal;
/** DEFERRED: heavy admission refused a ladder stage, so the release was never judged; it is not PASS and not a FAIL verdict. */
export type KitPostcheck = { status: "PASS" | "FAIL" | "DEFERRED" | "NOT_RUN"; matcher: "PASS" | "FAIL" | "NOT_RUN"; live: "PASS" | "FAIL" | "NOT_RUN"; report?: FullTestReport; reason?: string; cause?: FullTestCause };
/** RELMLDSA2: how the release's detached signature was judged before activation; absent on a CURRENT plan. */
export type KitReleaseSignature = "PQ_VERIFIED" | "UNSIGNED_PQ";
/** KITPREFIXSCRIPT1: the stable prefix/scripts link follows the active release when it ships scripts/. */
export type KitUpdateResult = { status: "UPDATED" | "CURRENT" | "PARTIAL"; exitCode: 0 | 1; receiptId: string | null; activeVersion: string | null; postcheck: KitPostcheck; provenance: "INTEGRITY_ONLY" | "SIGSTORE_VERIFIED"; signature?: KitReleaseSignature; omp?: UpdateOmpSelection | null; scriptsLink?: KitScriptsLinkReport };
export type KitUndoInput = {
 prefix: string; stateRoot: string; receiptId: string;
 /** Only the current tick's failed, kit-only postcheck may authorize unattended compensation. Omit for manual undo. */
 automatic?: KitPostcheck;
};
export type KitUndoResult = { status: "RESTORED"; receiptId: string; activeVersion: string; rejectedVersion: string; updatePending: boolean; scriptsLink?: KitScriptsLinkReport };
export function updateFailureCause(error: unknown, roots: readonly string[] = []): FullTestCause {
 const isError = error instanceof Error;
 const record = error !== null && typeof error === "object" ? error as { code?: unknown } : null;
 const message = isError && (error.message === "KIT_POSTCHECK_REPORT_INVALID" || error.message === "KIT_POSTCHECK_TIMEOUT") && typeof error.cause === "string"
  ? error.cause : isError ? error.message : String(error);
 return redactFullTestCause({
  cause_code: typeof record?.code === "string" ? record.code : isError ? error.name : "UNKNOWN_ERROR",
  cause_name: isError ? error.name : typeof error,
  cause_message: message,
  cause_stack_head: isError && error.stack ? error.stack : null,
 }, roots);
}

type ActivationReceipt = { schema_version: 1; id: string; before: KitInstallation; after: KitInstallation; state: "READY" | "UNDO_PENDING" | "RESTORED" };

function directory(path: string): void {
 if (!isAbsolute(path) || resolve(path) !== path) throw new Error("UNSAFE_KIT_PREFIX");
 const stat = lstatSync(path);
 if (!stat.isDirectory() || realpathSync(path) !== path || stat.uid !== process.getuid?.()) throw new Error("UNSAFE_KIT_PREFIX");
}
function assertRegular(path: string): void {
 if (!isAbsolute(path) || resolve(path) !== path) throw new Error("UNSAFE_KIT_SOURCE");
 const stat = lstatSync(path);
 if (!stat.isFile() || realpathSync(path) !== path) throw new Error("UNSAFE_KIT_SOURCE");
}
function regular(path: string): Buffer {
 assertRegular(path);
 return readFileSync(path);
}
function relativeTarget(version: string): string {
 if (!VERSION.test(version)) throw new Error("KIT_VERSION_UNVERIFIED");
 return `../releases/${version}/bin/omp-kit`;
}
function installedBinary(prefix: string, version: string): string {
 return join(prefix, "releases", version, "bin", "omp-kit");
}
function verifiedRelease(root: string, manifest: ReleaseManifest, manifestSha256: string): boolean {
 try {
  const file = join(root, "release-manifest.json");
  if (!lstatSync(file).isFile() || shaFile(file) !== manifestSha256) return false;
  return manifest.files.every(entry => {
   const target = join(root, entry.path);
   return lstatSync(target).isFile() && shaFile(target) === entry.sha256;
  });
 } catch { return false; }
}

function readInstallation(prefix: string): { target: string; binary: string; sha256: string } {
 directory(prefix);
 directory(join(prefix, "bin"));
 directory(join(prefix, "releases"));
 const link = join(prefix, "bin", "omp-kit");
 if (!lstatSync(link).isSymbolicLink()) throw new Error("KIT_LINK_UNVERIFIED");
 const target = readlinkSync(link);
 const match = /^\.\.\/releases\/([^/]+)\/bin\/omp-kit$/.exec(target);
 if (!match || target !== relativeTarget(match[1]!)) throw new Error("KIT_LINK_UNVERIFIED");
 const releaseRoot = join(prefix, "releases", match[1]!);
 directory(releaseRoot);
 directory(join(releaseRoot, "bin"));
 const binary = installedBinary(prefix, match[1]!);
 if (!lstatSync(binary).isFile() || realpathSync(binary) !== binary) throw new Error("KIT_BINARY_UNVERIFIED");
 return { target, binary, sha256: shaFile(binary) };
}

/** Probe the actual installed/staged executable without inheriting the operator's HOME or OMP environment. */
async function binaryInfo(path: string): Promise<BinaryReleaseInfo> {
 const child = Bun.spawn([path, "--info", "--json"], {
  env: { PATH: "/usr/bin:/bin", HOME: "/nonexistent", XDG_CONFIG_HOME: "/nonexistent", XDG_DATA_HOME: "/nonexistent", XDG_STATE_HOME: "/nonexistent" },
  stdout: "pipe", stderr: "pipe",
 });
 const [code, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()]);
 if (code !== 0) throw new Error("KIT_IDENTITY_UNVERIFIED");
 let value: unknown;
 try { value = JSON.parse(stdout); } catch { throw new Error("KIT_IDENTITY_UNVERIFIED"); }
 if (!value || typeof value !== "object") throw new Error("KIT_IDENTITY_UNVERIFIED");
 const envelope = value as Record<string, unknown>;
 const data: unknown = envelope.data && typeof envelope.data === "object" ? envelope.data : envelope;
 if (!data || typeof data !== "object" || !("version" in data) || typeof data.version !== "string" ||
  !("platform" in data) || !data.platform || typeof data.platform !== "object" ||
  !("os" in data.platform) || typeof data.platform.os !== "string" ||
  !("arch" in data.platform) || typeof data.platform.arch !== "string") throw new Error("KIT_IDENTITY_UNVERIFIED");
 const release: unknown = "release" in data && data.release && typeof data.release === "object" ? data.release : data;
 if (!release || typeof release !== "object" || !("source_tag" in release) || typeof release.source_tag !== "string")
  throw new Error("KIT_IDENTITY_UNVERIFIED");
 return { version: data.version, source_tag: release.source_tag, platform: { os: data.platform.os, arch: data.platform.arch } };
}
async function currentInstallation(prefix: string, platform: ReleasePlatform): Promise<KitInstallation> {
 const observed = readInstallation(prefix);
 const info = await binaryInfo(observed.binary);
 if (info.platform.os !== platform.os || info.platform.arch !== platform.arch || observed.target !== relativeTarget(info.version) || info.source_tag !== `v${info.version}`)
  throw new Error("KIT_IDENTITY_UNVERIFIED");
 return { ...observed, version: info.version };
}
function localIndex(input: KitUpdateInput): { raw: string; archivePath: string } {
 if (!VERSION.test(input.version) || input.sourceTag !== `v${input.version}` ||
  !isAbsolute(input.indexPath) || !isAbsolute(input.archivePath)) throw new Error("LOCAL_SOURCE_REQUIRED");
 // A missing file is an incomplete local source, not an unverified install: name the absent path.
 for (const path of [input.indexPath, input.archivePath]) {
  if (!lstatSync(path, { throwIfNoEntry: false })) throw new Error(`LOCAL_SOURCE_REQUIRED: missing kit source file ${path}`);
 }
 const raw = regular(input.indexPath).toString("utf8");
 const index = parseReleaseIndexJson(raw);
 const asset = index.assets[`${input.platform.os}-${input.platform.arch}-${input.platform.libc}`];
 if (index.version !== input.version || index.source_tag !== input.sourceTag || !asset ||
  basename(input.archivePath) !== asset.filename || dirname(input.archivePath) !== dirname(input.indexPath)) throw new Error("LOCAL_SOURCE_REQUIRED");
 // A plan must not print a digest it never observed: hash the archive bytes against the index before previewing.
 let observed: string;
 try { assertRegular(input.archivePath); observed = shaFile(input.archivePath); }
 catch (error) { throw new Error(error instanceof Error && error.message === "UNSAFE_KIT_SOURCE" ? "UNSAFE_KIT_SOURCE" : "LOCAL_SOURCE_REQUIRED"); }
 if (observed !== asset.sha256) throw new Error("ARCHIVE_DIGEST_MISMATCH");
 return { raw, archivePath: input.archivePath };
}

/** Read-only preview. Checksums co-hosted with an index prove integrity, not publisher authenticity. */
export async function planKitUpdate(input: KitUpdateInput): Promise<KitUpdatePreview> {
 try {
  if (!isAbsolute(input.home) || input.project && !isAbsolute(input.project)) throw new Error("UNSAFE_KIT_INPUT");
  const current = await currentInstallation(input.prefix, input.platform);
  const source = localIndex(input);
  const release = await previewKitRelease({ currentVersion: current.version, currentSha256: current.sha256, platform: input.platform,
   selectedVersion: input.version, sourceTag: input.sourceTag, fetchIndex: async () => source.raw });
  if (release.exitCode !== 0) return { status: release.status, exitCode: release.exitCode, reason: release.reason, provenance: "UNVERIFIED" };
  if (release.status === "UPDATE_AVAILABLE" &&
   lstatSync(join(input.prefix, "releases", release.version), { throwIfNoEntry: false }) &&
   !isUndoneCandidateReleaseDir(input.prefix, input.stateRoot, release.version))
   throw new Error("KIT_TARGET_EXISTS");
  return { ...input, current, release, status: release.status, exitCode: 0, provenance: "INTEGRITY_ONLY" };
 } catch (error) {
  const message = error instanceof Error ? error.message : "KIT_STATE_UNVERIFIED";
  // A bare code passes through; so does the one coded refusal that names its evidence (LOCAL_SOURCE_REQUIRED: <path>).
  // Anything else, including Node errors shaped "ENOENT: ...", stays KIT_STATE_UNVERIFIED.
  const reason = /^[A-Z][A-Z_]+$/.test(message) || message.startsWith("LOCAL_SOURCE_REQUIRED: ") ? message : "KIT_STATE_UNVERIFIED";
  return { status: "REFUSED", exitCode: 2, reason, provenance: "UNVERIFIED" };
 }
}

function syncDirectory(path: string): void {
 const fd = openSync(path, constants.O_RDONLY);
 try { fsyncSync(fd); } finally { closeSync(fd); }
}
function writeReceipt(stateRoot: string, receipt: ActivationReceipt): void {
 atomicReplaceBytes(join(stateRoot, `kit-activation-${receipt.id}.json`), Buffer.from(JSON.stringify(receipt)), { mode: 0o600, durability: "full" });
}
function recordVerifiedRelease(prefix: string, release: KitReleasePlan): void {
 const root = join(prefix, "verified-releases");
 try { mkdirSync(root, { mode: 0o700 }); }
 catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
 directory(root);
 if (lstatSync(root).mode & 0o077) throw new Error("KIT_RELEASE_PROOF_DIRECTORY_UNSAFE");
 const data = { schema_version: 1, version: release.version,
  archive_sha256: release.asset.sha256, manifest_sha256: release.asset.manifest_sha256 };
 atomicReplaceBytes(join(root, `${release.version}.json`), Buffer.from(JSON.stringify(data)), { mode: 0o600, durability: "full" });
 }

function readReceipt(stateRoot: string, id: string): ActivationReceipt {
 if (!RECEIPT_ID.test(id)) throw new Error("KIT_RECEIPT_INVALID");
 const path = join(stateRoot, `kit-activation-${id}.json`);
 const stat = lstatSync(path);
 if (!stat.isFile() || stat.mode & 0o077 || stat.uid !== process.getuid?.()) throw new Error("KIT_RECEIPT_INVALID");
 const value: unknown = JSON.parse(regular(path).toString("utf8"));
 if (!value || typeof value !== "object") throw new Error("KIT_RECEIPT_INVALID");
 const receipt = value as ActivationReceipt;
 if (receipt.schema_version !== 1 || receipt.id !== id || !["READY", "UNDO_PENDING", "RESTORED"].includes(receipt.state) ||
  ![receipt.before, receipt.after].every(image => image && typeof image.version === "string" && VERSION.test(image.version) &&
   typeof image.binary === "string" && typeof image.target === "string" && isSha256Hex(image.sha256))) throw new Error("KIT_RECEIPT_INVALID");
 return receipt;
}

function activationMatchesPrefix(prefix: string, receipt: ActivationReceipt): boolean {
 return [receipt.before, receipt.after].every(image =>
  image.binary === installedBinary(prefix, image.version) && image.target === relativeTarget(image.version));
}

/** Hold matching is by the install the prefix resolves to: a symlinked prefix must not bypass a hold. */
function canonicalPrefix(prefix: string): string {
 try { return realpathSync(prefix); } catch { return prefix; }
}

export class KitUpdateHoldError extends Error {
 constructor(readonly code: "KIT_UPDATE_ROLLBACK_HELD" | "KIT_UPDATE_HOLD_INVALID" | "KIT_RETRY_HELD_MISMATCH",
  readonly receiptId: string | null, readonly version: string | null = null) {
  super(code);
  this.name = "KitUpdateHoldError";
 }
}

/** HOLDDEGEN1: true only when the file positively records a postimage strictly older than the installed release. */
function receiptPostimageOlder(path: string, installed: string): boolean {
 try {
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const version = (raw as { after?: { version?: unknown } } | null)?.after?.version;
  return typeof version === "string" && VERSION.test(version) && compareSemver(version, installed) < 0;
 } catch { return false; }
}

/** A historical hold depends on native activation evidence, not retired release bytes or job history. */
export function* kitRollbackHolds(prefix: string, stateRoot: string): Iterable<{ receiptId: string; version: string }> {
 const resolvedPrefix = canonicalPrefix(prefix);
 // HOLDDEGEN1: the installed release bounds the horizon a RESTORED receipt can still hold. A receipt whose recorded
 // postimage version is strictly older than the installed release can never match a reachable target, so it is
 // skipped before any validation. When the installed version cannot be read, nothing is skipped (fail closed).
 let installed: string | null = null;
 try {
  const target = readInstallation(resolvedPrefix).target;
  const match = /^\.\.\/releases\/([^/]+)\/bin\/omp-kit$/.exec(target);
  if (match && VERSION.test(match[1]!)) installed = match[1]!;
 } catch { installed = null; }
 let names: string[];
 try { names = readdirSync(stateRoot); }
 catch (error) {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
  throw new KitUpdateHoldError("KIT_UPDATE_HOLD_INVALID", null);
 }
 for (const name of names) {
  const id = /^kit-activation-([a-f0-9-]+)\.json$/.exec(name)?.[1];
  if (!id) continue;
  if (installed !== null && receiptPostimageOlder(join(stateRoot, name), installed)) continue;
  let receipt: ActivationReceipt;
  try { receipt = readReceipt(stateRoot, id); }
  catch (error) {
   if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
   throw new KitUpdateHoldError("KIT_UPDATE_HOLD_INVALID", id);
  }
  if (receipt.state !== "RESTORED") continue;
  const suffix = `/releases/${receipt.after.version}/bin/omp-kit`;
  const binary = receipt.after.binary;
  const owner = typeof binary === "string" && binary.endsWith(suffix) ? binary.slice(0, -suffix.length) : "";
  if (!isAbsolute(owner) || resolve(owner) !== owner || !activationMatchesPrefix(owner, receipt))
   throw new KitUpdateHoldError("KIT_UPDATE_HOLD_INVALID", id, receipt.after.version);
  if (owner !== resolvedPrefix) continue;
  if (receipt.before.version === receipt.after.version || receipt.before.sha256 === receipt.after.sha256)
   throw new KitUpdateHoldError("KIT_UPDATE_HOLD_INVALID", id, receipt.after.version);
  yield { receiptId: id, version: receipt.after.version };
 }
}

/** Read the attempted version from the pending activation, never the mutation receipt's preimage. */
export function pendingKitTarget(prefix: string, stateRoot: string, id: string): string | null {
 try {
  const receipt = readReceipt(stateRoot, id);
  return activationMatchesPrefix(canonicalPrefix(prefix), receipt) ? receipt.after.version : null;
 } catch (error) {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
  throw new KitUpdateHoldError("KIT_UPDATE_HOLD_INVALID", id);
 }
}

export function assertKitUpdateTarget(prefix: string, stateRoot: string, version: string, retryHeld?: string): void {
 let held: string | null = null;
 for (const item of kitRollbackHolds(prefix, stateRoot)) if (item.version === version) held ??= item.receiptId;
 if (retryHeld !== undefined) {
  if (retryHeld !== version || held === null) throw new KitUpdateHoldError("KIT_RETRY_HELD_MISMATCH", held, version);
 } else if (held !== null) throw new KitUpdateHoldError("KIT_UPDATE_ROLLBACK_HELD", held, version);
}
/**
 * UNDONETARGET1: true only when the receipts prove the release dir for this exact version is an undone
 * candidate: an activation receipt in RESTORED state whose recorded postimage bytes still match the dir.
 * Never true for the dir the live link points into, or for a dir that is pinned, unknown, or tampered.
 * Exported as the test seam for that safety property.
 */
export function isUndoneCandidateReleaseDir(prefix: string, stateRoot: string, version: string): boolean {
 if (!VERSION.test(version)) return false;
 // An unreadable install cannot prove the dir is not the one being served, so nothing is cleared.
 try {
  if (readInstallation(prefix).target === relativeTarget(version)) return false;
 } catch { return false; }
 let names: string[];
 try { names = readdirSync(stateRoot); } catch { return false; }
 return names.filter(name => name.startsWith("kit-activation-") && name.endsWith(".json")).some(name => {
  try {
   const receipt = readReceipt(stateRoot, name.slice("kit-activation-".length, -".json".length));
   return receipt.state === "RESTORED" && activationMatchesPrefix(prefix, receipt) && receipt.after.version === version &&
    shaFile(installedBinary(prefix, version)) === receipt.after.sha256;
  } catch { return false; }
 });
}
/** Move both stable activation links to one release: bin/omp-kit always, prefix/scripts when the release has scripts/. */
export function switchKitLinks(prefix: string, version: string): { binary: string; scripts: KitScriptsLinkReport } {
 const bin = join(prefix, "bin");
 directory(bin);
 replaceKitLink(join(bin, "omp-kit"), relativeTarget(version), bin, "omp-kit-switch");
 return { binary: relativeTarget(version), scripts: switchScriptsLink(prefix, version) };
}
function switchLink(prefix: string, version: string): KitScriptsLinkReport {
 return switchKitLinks(prefix, version).scripts;
}
function matches(prefix: string, image: KitInstallation): boolean {
 try {
  const current = readInstallation(prefix);
  return current.target === image.target && current.binary === image.binary && current.sha256 === image.sha256;
 } catch { return false; }
}
/** Cheap repeat-suppression probe for the seat's OMP version. The postcheck binds full matcher identity separately. */
export interface UpdateOmpSelection { launcher: string; version: string; resolvedFrom: SeatOmpSource }
export function selectUpdateOmp(env: Record<string, string | undefined> = process.env): UpdateOmpSelection | null {
	try {
		const seat = resolveSeatOmp(env);
		if (!seat) return null;
		const packaged = enclosingOmpPackageVersion(seat.launcher);
		const live = observeOmpLauncherVersion(seat.launcher, env);
		// A packaged version the launcher itself disagrees with is unverified,
		// never stamped: the postcheck still binds the full identity and judges.
		if (packaged !== null && live !== null && packaged !== live) return null;
		const version = packaged ?? live;
		if (!version || !VERSION.test(version)) return null;
		return { launcher: seat.launcher, version, resolvedFrom: seat.resolvedFrom };
	} catch { return null; }
}
/** Put the managed HOME's seat OMP wrapper first so the child judges the launcher's identity the parent selected. */
export function updatePostcheckEnv(env: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
	const seat = resolveSeatOmp(env);
	if (!seat?.pathDir) return { ...env };
	const pathValue = env.PATH;
	return { ...env, PATH: pathValue ? `${seat.pathDir}:${pathValue}` : seat.pathDir };
}

/** The updater judges the isolated candidate before relink; a wholly absent rule installation is not drift. */
function isPreRelinkRuleGap(envelope: Record<string, unknown>, data: Record<string, unknown>, report: FullTestReport): boolean {
 const blockers = data.diagnostic_blockers, findings = report.fast?.diagnostics;
 if (!isRecord(envelope.meta) || envelope.meta.schema_version !== "1" || data.overall !== "UNVERIFIED" ||
  report.proof_scope !== "ISOLATED_FIXTURE_ONLY" || report.fast?.status !== "PASS" || !Array.isArray(blockers) ||
  blockers.length !== 1 || blockers[0] !== "installed_rules:DEGRADED" || !isRecord(findings) ||
  !Object.values(findings).every(finding => isRecord(finding) && typeof finding.reason === "string")) return false;
 const { kit, manifest, omp, installed_rules: installed } = findings, evidence = installed?.evidence;
 return kit?.status === "OK" && manifest?.status === "OK" && omp?.status === "OK" && installed?.status === "DEGRADED" &&
  installed.reason === "Kit rules have not all been applied" && isRecord(evidence) && evidence.ownership === "UNVERIFIED" &&
  Array.isArray(evidence.missing) && evidence.missing.length > 0 && evidence.missing.length === evidence.expected &&
  evidence.missing.every(rule => typeof rule === "string" && rule.length > 0) &&
  ["matching", "drifted", "unsafe", "owned", "ownershipDrift"].every(key => Array.isArray(evidence[key]) && evidence[key].length === 0) &&
  bundledTestVerdict(report).diagnostic_blockers.length === 1;
}

/** Run one postcheck in the authenticated target's runtime; the target owns its stages. */
export async function runKitPostcheck(input: { executablePath: string; home: string; stateRoot: string; project?: string }): Promise<FullTestReport> {
 const quick = await localInstallPostcheck({ ...input, ompVersion: selectedOmpSnapshot(input.home)?.version ?? null }); if (quick) return quick; const argv = [input.executablePath, "test", "--full", "--json"];
 if (input.project) argv.push("--project", input.project);
 const seatEnv = updatePostcheckEnv({ ...process.env, HOME: input.home });
 const env: Record<string, string> = {};
 for (const [key, value] of Object.entries(seatEnv)) if (value !== undefined) env[key] = value;
 env.HOME = input.home;
 env.OMP_KIT_POSTCHECK_STATE_ROOT = input.stateRoot;
 const result = await run(argv, { deadline_s: 1200, max_output_bytes: 16 * 1024 * 1024, env, cwd: input.home });
 const invalid = (cause: string) => new Error("KIT_POSTCHECK_REPORT_INVALID", { cause });
 if (result.timed_out) throw new Error("KIT_POSTCHECK_TIMEOUT", { cause: "transport.timeout" });
 if (result.truncated || result.killed || result.rc === null) throw invalid(result.truncated ? "transport.truncated" : result.killed ? "transport.killed" : "transport.no_exit");
 let parsed: unknown;
 try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(result.stdout)); }
 catch { throw invalid("envelope.utf8_or_json"); }
 if (!isRecord(parsed) || !isRecord(parsed.data)) throw invalid("envelope.data");
 const data = parsed.data, report = data.test as FullTestReport | undefined;
 if (!report || !["PASS", "FAIL", "BLOCKED", "DEFERRED"].includes(report.status)) throw invalid("report.status");
 if (![0, 1, 3].includes(report.exitCode) || report.exitCode !== result.rc || (report.status === "PASS") !== (result.rc === 0))
  throw invalid("report.exitCode");
 if (report.status === "PASS") {
  if (data.overall !== "PASS" && !isPreRelinkRuleGap(parsed, data, report)) throw invalid("verdict.overall");
  if (!releaseAcceptsTestVerdict({ overall: "PASS", unprovable: data.unprovable }).ok) throw invalid("verdict.unprovable");
 }
 if (!Array.isArray(report.failures) || !report.failures.every(failure => typeof failure === "string")) throw invalid("report.failures");
 const proofs = report.fast?.proofs;
 if (!proofs?.G1_registration || !proofs.G2_payload || !proofs.G3_quiet_prefix || !report.proofs?.G4_live) throw invalid("report.proofs");
 if (!isRecord(report.stages) || !Object.keys(report.stages).length || !Object.values(report.stages).every(stage =>
  isRecord(stage) && ["PASS", "FAIL", "NOT_RUN", "DEFERRED"].some(status => status === stage.status))) throw invalid("report.stages");
 if (!Array.isArray(report.snapshots?.home?.changed_paths) || !Array.isArray(report.snapshots?.project?.changed_paths)) throw invalid("report.snapshots");
 if (report.omp_version !== null && typeof report.omp_version !== "string") throw invalid("report.omp_version");
 return report;
}

const notRun = (): KitPostcheck => ({ status: "NOT_RUN", matcher: "NOT_RUN", live: "NOT_RUN" });

type OmpSnapshot = { launcher: string; packageRoot: string; source: string; nativeRoot: string;
 version: string; launcherSha256: string; manifestSha256: string; matcherSha256: string; resolvedFrom: SeatOmpSource };
function selectedOmpSnapshot(home?: string): OmpSnapshot | null {
 try {
  const env = home === undefined ? process.env : { ...process.env, HOME: home };
  const { identity, resolvedFrom } = resolveSeatOmpIdentity(env);
  const manifestPath = join(identity.packageRoot, "package.json");
  const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!parsed || typeof parsed !== "object" || !("version" in parsed) || typeof parsed.version !== "string" || !VERSION.test(parsed.version))
   return null;
  const matcher = createHash("sha256");
  for (const file of ["export/ttsr.ts", "capability/rule.ts", "discovery/helpers.ts"])
   matcher.update(shaFile(join(identity.source, file)));
  return { ...identity, version: parsed.version, launcherSha256: shaFile(identity.launcher),
   manifestSha256: shaFile(manifestPath), matcherSha256: matcher.digest("hex"), resolvedFrom };
 } catch { return null; }
}
function sameOmpSnapshot(before: OmpSnapshot | null, after: OmpSnapshot | null): boolean {
 return !!before && !!after && before.launcher === after.launcher && before.packageRoot === after.packageRoot &&
  before.source === after.source && before.nativeRoot === after.nativeRoot && before.version === after.version &&
  before.launcherSha256 === after.launcherSha256 && before.manifestSha256 === after.manifestSha256 &&
  before.matcherSha256 === after.matcherSha256;
}
const MAX_ATTESTATION_BYTES = 16 * 1024 * 1024;

/** RELMLDSA2: accepted post-quantum release-signing keys and the exact detached-signature length each produces. */
const RELEASE_SIGNATURE_BYTES: Readonly<Record<string, number>> = { "ml-dsa-44": 2420, "ml-dsa-65": 3309, "ml-dsa-87": 4627 };
/** RELMLDSA2: the trusted key ships in the installed release that the update is already running. */
const RELEASE_SIGNATURE_KEY = "keys/release-ml-dsa-65.pub";
/** RELMLDSA2 Phase 1: a release with no verifiable post-quantum signature activates with this warning. */
export const UNSIGNED_PQ_WARNING = "UNSIGNED_PQ: the release has no verified post-quantum signature; activation proceeded unverified for release authenticity";

/**
 * RELMLDSA2: judge the release's detached `<archive>.sig` against the ML-DSA public key shipped inside
 * the already-trusted installed kit, over the exact bytes later staged. A key the kit does not ship
 * cannot be trusted, so its absence warns (Phase 1); a signature that does not verify refuses
 * SIGNATURE_INVALID before any extraction or activation.
 */
export function verifyReleaseSignature(archive: Buffer, archivePath: string, prefix: string, installedVersion: string): KitReleaseSignature {
 if (!VERSION.test(installedVersion)) throw new Error("SIGNATURE_INVALID");
 const keyPath = join(prefix, "releases", installedVersion, RELEASE_SIGNATURE_KEY);
 let keyBytes: Buffer;
 try { assertRegular(keyPath); keyBytes = readFileSync(keyPath); }
 catch { return "UNSIGNED_PQ"; }
 let publicKey: KeyObject;
 try { publicKey = createPublicKey(keyBytes); }
 catch { throw new Error("SIGNATURE_INVALID"); }
 const expected = RELEASE_SIGNATURE_BYTES[publicKey.asymmetricKeyType ?? ""];
 if (expected === undefined) throw new Error("SIGNATURE_INVALID");
 const sigPath = `${archivePath}.sig`;
 if (lstatSync(sigPath, { throwIfNoEntry: false }) === undefined) return "UNSIGNED_PQ";
 let signature: Buffer;
 try { assertRegular(sigPath); signature = readFileSync(sigPath); }
 catch { throw new Error("SIGNATURE_INVALID"); }
 if (signature.length !== expected || !verify(null, archive, publicKey, signature)) throw new Error("SIGNATURE_INVALID");
 return "PQ_VERIFIED";
}


/** Child environment for the authority calls: caller GitHub authentication without unrelated process secrets. */
function attestationEnv(home: string, tmpdir: string): Record<string, string> {
 const env: Record<string, string> = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: home,
  TMPDIR: tmpdir,
  XDG_CACHE_HOME: join(tmpdir, "cache"),
 };
 for (const key of ["GH_CONFIG_DIR", "GH_TOKEN", "GITHUB_TOKEN", "OMP_KIT_GITHUB_API"] as const) {
  const value = process.env[key];
  if (value) env[key] = value;
 }
 return env;
}

/**
 * Run one mode of the embedded installer verifier (`bundle` fetches the archive's Sigstore bundle, `attestation`
 * verifies it) on a staged artifact. The installer owns both: one anonymous GitHub API client and one fail-closed
 * policy for the installer, the updater and its poll, so none of them needs `gh auth login`. A refusal keeps the
 * installer's own KIT_ATTESTATION_* code; an unnamed failure is KIT_ATTESTATION_UNVERIFIED (verify) or
 * KIT_ATTESTATION_BUNDLE_UNAVAILABLE (fetch): the fetch, never the archive, is what failed.
 */
async function runInstallerMode(mode: "bundle" | "attestation", artifact: string, version: string, home: string, tmpdir: string): Promise<void> {
 let result;
 try {
  // The embedded installer runs as a file in an owned directory beside the work, so the call names a static script;
  // its own API requests carry timeouts, and the deadline bounds the whole mode: a call that exceeds it fails closed.
  const scriptDir = join(tmpdir, ".verifier");
  mkdirSync(scriptDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(scriptDir, "install.py"), readFileSync(installerVerifierPath, "utf8"), { mode: 0o600 });
  result = await run(["python3", "-I", "install.py", mode, artifact, version, "unused"], {
   cwd: scriptDir, env: attestationEnv(home, tmpdir), deadline_s: 180, // product-deadline: one anonymous GitHub API fetch or one offline verification; a hung authority must fail closed
  });
 } catch { throw new Error("KIT_ATTESTATION_VERIFIER_UNAVAILABLE"); }
 if (result.rc !== 0) {
  const stderr = new TextDecoder().decode(result.stderr);
  const reason = ["KIT_ATTESTATION_BUNDLE_MISSING", "KIT_ATTESTATION_BUNDLE_INVALID", "KIT_ATTESTATION_BUNDLE_UNAVAILABLE", "KIT_ATTESTATION_SOURCE_UNVERIFIED", "KIT_ATTESTATION_API_UNTRUSTED", "KIT_ATTESTATION_VERIFIER_UNAVAILABLE"]
   .find(known => stderr.includes(known)) ?? (mode === "bundle" ? "KIT_ATTESTATION_BUNDLE_UNAVAILABLE" : "KIT_ATTESTATION_UNVERIFIED");
  throw new Error(`${reason}: ${stderr.trim().slice(-1200)}`);
 }
}

/**
 * The Sigstore bundle the authority filed for the archive at `archivePath`, fetched through the installer's anonymous
 * client into `tmpdir` (an owned scratch directory): the archive is linked there so the installer's `<archive>.sigstore.json`
 * lands beside the link, never beside the caller's file. The bytes are returned, capped at 16 MiB.
 */
export async function fetchAttestationBundleFor(archivePath: string, version: string, home: string, tmpdir: string): Promise<Buffer> {
 const link = join(tmpdir, basename(archivePath));
 symlinkSync(archivePath, link);
 await runInstallerMode("bundle", link, version, home, tmpdir);
 const bundlePath = `${link}.sigstore.json`;
 const stat = lstatSync(bundlePath);
 if (!stat.isFile() || stat.size === 0 || stat.size > MAX_ATTESTATION_BYTES) throw new Error("KIT_ATTESTATION_BUNDLE_UNAVAILABLE: the fetched bundle is empty or over 16 MiB");
 return regular(bundlePath);
}

/** Verify the exact in-memory archive subsequently staged, never a mutable source pathname. */
async function authenticateUpdateArchive(plan: KitUpdatePlan, archive: Buffer): Promise<void> {
 const snapshot = ownedTmp("kit-attestation", { root: plan.stateRoot }).path;
 try {
  const artifact = join(snapshot, basename(plan.archivePath));
  writeFileSync(artifact, archive, { mode: 0o600, flag: "wx" });
  // A co-hosted bundle still wins; only an absent sibling is fetched, never a present-but-unusable one.
  const bundlePath = `${plan.archivePath}.sigstore.json`;
  const bundleStat = lstatSync(bundlePath, { throwIfNoEntry: false });
  if (bundleStat === undefined) await runInstallerMode("bundle", artifact, plan.version, plan.home, snapshot);
  else {
   if (!bundleStat.isFile() || bundleStat.isSymbolicLink()) throw new Error("KIT_ATTESTATION_BUNDLE_MISSING");
   if (bundleStat.size > MAX_ATTESTATION_BYTES) throw new Error("KIT_ATTESTATION_BUNDLE_INVALID");
   writeFileSync(`${artifact}.sigstore.json`, regular(bundlePath), { mode: 0o600, flag: "wx" });
  }
  await runInstallerMode("attestation", artifact, plan.version, plan.home, snapshot);
 } finally { rmSync(snapshot, { recursive: true, force: true }); }
}

/**
 * The kit postcheck verdict from a full-test report and the selected OMP's identity. PASS needs an unchanged, known
 * OMP and every matcher, live and stage proof. A report DEFERRED by heavy admission becomes DEFERRED with reason
 * KIT_POSTCHECK_DEFERRED and live NOT_RUN: the release was not judged, which is neither its pass nor its failure.
 */
export function judgeKitPostcheck(report: FullTestReport, omp: { identityKnown: boolean; changed: boolean }): KitPostcheck {
 const matcher = report.fast.status === "PASS" && report.fast.proofs.G1_registration.status === "PASS" && report.fast.proofs.G2_payload.status === "PASS" && report.fast.proofs.G3_quiet_prefix.status === "PASS" ? "PASS" : "FAIL";
 // POSTCHECKLOAD1: a regex-budget stage DEFERRED because the host was too slow to judge
 // (REFERENCE_RATIO_ABOVE_CLAMP, carried in the stage reason by classifyLadder) is an unverified release,
 // exactly like a heavy-admission deferral — but only when it is the sole non-PASS stage.
 const slowHostTiming = report.stages["regex-budget"]?.status === "DEFERRED"
  && (report.stages["regex-budget"]?.reason ?? "").includes("REFERENCE_RATIO_ABOVE_CLAMP")
  && Object.entries(report.stages).every(([name, stage]) => name === "regex-budget" || stage.status === "PASS");
 const deferred = report.status === "DEFERRED" || slowHostTiming;
 const live = deferred ? "NOT_RUN" : report.proofs.G4_live.status === "PASS" && Object.values(report.stages).every(stage => stage.status === "PASS") ? "PASS" : "FAIL";
 const reason = !omp.identityKnown
  ? report.omp_version === null ? "OMP_VERSION_UNVERIFIED" : "OMP_VERSION_MISMATCH"
  : matcher !== "PASS" ? "KIT_FAST_TEST_FAILED"
  : deferred ? "KIT_POSTCHECK_DEFERRED"
  : live !== "PASS" ? "KIT_LIVE_TEST_FAILED"
  : report.status !== "PASS" || report.exitCode !== 0 ? "KIT_POSTCHECK_FAILED" : undefined;
 const judged = !omp.changed && omp.identityKnown && matcher === "PASS";
 const status = !judged ? "FAIL" : deferred ? "DEFERRED" : report.status === "PASS" && report.exitCode === 0 && live === "PASS" ? "PASS" : "FAIL";
 return { status, matcher, live, report, ...(reason ? { reason } : {}) };
}

/**
 * KITLIVEDEFER1: the validated shape of a postcheck whose only problem is live
 * scenarios that never ran. failed_stages is empty, deferred_stages names the
 * deferred stages, and live is NOT_RUN with zero observed scenarios.
 */
export type LiveDeferredOnlyDetail = {
 failed_stages: unknown[];
 deferred_stages: string[];
 live: { status: string; observed_scenarios?: unknown; plant?: unknown; expected_scenarios?: unknown };
};

/**
 * KITLIVEDEFER1: a postcheck whose only problem is live scenarios that never ran.
 * True when no stage failed, at least one stage deferred, live is NOT_RUN with
 * zero observed scenarios and no planted failure. Concurrent operator writes
 * beside the deferral are not an executed verdict, so they do not disqualify.
 * An executed failure (a FAIL stage, a FAIL/observed live, a planted FAIL, or a
 * FAIL scenario row) is false and still compensates exactly as today. The
 * matcher is NOT consulted here: callers gate the PENDING path on matcher PASS.
 */
export function isLiveDeferredOnly(detail: unknown): detail is LiveDeferredOnlyDetail {
 if (!detail || typeof detail !== "object") return false;
 if (!("failed_stages" in detail) || !("deferred_stages" in detail) || !("live" in detail)) return false;
 const failed: unknown = detail.failed_stages;
 const deferred: unknown = detail.deferred_stages;
 if (!Array.isArray(failed) || failed.length !== 0) return false;
 if (!Array.isArray(deferred) || deferred.length === 0 ||
  !deferred.every((entry): entry is string => typeof entry === "string")) return false;
 const live: unknown = detail.live;
 if (!live || typeof live !== "object") return false;
 if (!("status" in live) || live.status !== "NOT_RUN") return false;
 if ("observed_scenarios" in live && typeof live.observed_scenarios === "number" && live.observed_scenarios !== 0) return false;
 if ("plant" in live && live.plant === "FAIL") return false;
 const failures: unknown = "failures" in detail ? detail.failures : [];
 const rows = Array.isArray(failures) ? failures : [];
 for (const failure of rows) {
  if (typeof failure !== "string") continue;
  if (failure.startsWith("FAIL  ") || failure.startsWith("Live scenario rows") || failure.startsWith("Planted negative")) return false;
 }
 return true;
}

/** Retains the update lock across staged activation, the real matcher, and the isolated P09 ladder. */
export async function applyKitUpdate(plan: KitUpdatePlan, options: { retryHeld?: string } = {}): Promise<KitUpdateResult> {
 if (plan.exitCode !== 0 || plan.provenance !== "INTEGRITY_ONLY") throw new Error("STALE_KIT_PLAN");
 const heldLock = acquireKitUpdateLock(plan.stateRoot);
 let receiptId: string | null = null;
 try {
  const current = await currentInstallation(plan.prefix, plan.platform);
  let source: { raw: string; archivePath: string };
  try { source = localIndex(plan); } catch { throw new Error("STALE_KIT_PLAN"); }
  assertFreshKitPlan(plan.release, { currentVersion: current.version, currentSha256: current.sha256, index: parseReleaseIndexJson(source.raw), platform: plan.platform });
  if (current.target !== plan.current.target || current.binary !== plan.current.binary) throw new Error("STALE_KIT_PLAN");
  if (inspectPendingKitUpdate(plan.stateRoot)) throw new Error("PENDING_RECOVERY");
  if (options.retryHeld !== undefined && plan.status !== "UPDATE_AVAILABLE")
   throw new KitUpdateHoldError("KIT_RETRY_HELD_MISMATCH", null, plan.version);
  if (plan.status === "CURRENT") return { status: "CURRENT", exitCode: 0, receiptId: null, activeVersion: current.version, postcheck: notRun(), provenance: "INTEGRITY_ONLY" };
  if (plan.status !== "UPDATE_AVAILABLE" || plan.release.status !== "UPDATE_AVAILABLE") throw new Error("STALE_KIT_PLAN");
  assertKitUpdateTarget(plan.prefix, plan.stateRoot, plan.release.version, options.retryHeld);
  directory(join(plan.prefix, "releases"));
  const targetRoot = join(plan.prefix, "releases", plan.release.version);
  const replaceUndone = lstatSync(targetRoot, { throwIfNoEntry: false }) !== undefined;
  if (replaceUndone && !isUndoneCandidateReleaseDir(plan.prefix, plan.stateRoot, plan.release.version)) throw new Error("KIT_TARGET_EXISTS");
  const selectedOmp = selectedOmpSnapshot(plan.home);
  // Authenticate a private snapshot before any extraction, candidate execution, or activation.
  const archive = regular(source.archivePath);
  // RELMLDSA2: the signature is judged on the exact bytes staged next, against the key shipped in the
  // running (already-trusted) release, before any extraction, candidate execution or activation.
  const signature = verifyReleaseSignature(archive, source.archivePath, plan.prefix, current.version);
  await authenticateUpdateArchive(plan, archive);
  const staged = await stageKitRelease({ archive, plan: plan.release, stagingParent: join(plan.prefix, "releases"), probeBinaryInfo: binaryInfo });
  const next: KitInstallation = { version: staged.version, target: relativeTarget(staged.version), binary: installedBinary(plan.prefix, staged.version),
   sha256: staged.manifest.files.find(file => file.path === "bin/omp-kit")!.sha256 };
  let postcheck = notRun();
  try {
   if (options.retryHeld !== undefined && (next.version === current.version || next.sha256 === current.sha256))
    throw new KitUpdateHoldError("KIT_RETRY_HELD_MISMATCH", null, next.version);
   // Replace only verified rolled-back bytes, after the retry archive has authenticated and staged.
   if (replaceUndone) {
    rmSync(targetRoot, { recursive: true, force: true });
    syncDirectory(join(plan.prefix, "releases"));
   }
   receiptId = beginKitUpdateReceipt(plan.stateRoot, heldLock, {
    scope: "kit", identitySha256: current.sha256, kitVersion: current.version, ompVersion: null, channel: null,
   }).id;
   writeReceipt(plan.stateRoot, { schema_version: 1, id: receiptId, before: current, after: next, state: "READY" });
   if (!matches(plan.prefix, current)) throw new Error("STALE_KIT_PLAN");
   renameSync(staged.root, targetRoot);
   syncDirectory(join(plan.prefix, "releases"));
   if (!verifiedRelease(targetRoot, staged.manifest, plan.release.asset.manifest_sha256)) throw new Error("KIT_STAGE_CHANGED");
   recordVerifiedRelease(plan.prefix, plan.release);
   const scriptsLink = switchLink(plan.prefix, staged.version);
   if (!matches(plan.prefix, next)) throw new Error("KIT_POSTIMAGE_CHANGED");
   const report = await runKitPostcheck({ executablePath: next.binary, home: plan.home, stateRoot: plan.stateRoot, project: plan.project });
   const observedOmp = selectedOmpSnapshot(plan.home);
   const ompIdentityKnown = selectedOmp !== null && observedOmp !== null && report.omp_version !== null && report.omp_version === selectedOmp.version;
   const ompChanged = selectedOmp !== null && observedOmp !== null &&
    (!sameOmpSnapshot(selectedOmp, observedOmp) || (report.omp_version !== null && report.omp_version !== selectedOmp.version));
   postcheck = judgeKitPostcheck(report, { identityKnown: ompIdentityKnown, changed: ompChanged });
   if (ompChanged) throw new Error("OMP_CHANGED_DURING_KIT_UPDATE");
   if (postcheck.status !== "PASS" || !matches(plan.prefix, next) ||
    !verifiedRelease(targetRoot, staged.manifest, plan.release.asset.manifest_sha256)) throw new Error(postcheck.reason ?? "KIT_POSTCHECK_FAILED");
   reconcileKitUpdateReceipt(plan.stateRoot, heldLock, receiptId, () => matches(plan.prefix, next) &&
    verifiedRelease(targetRoot, staged.manifest, plan.release.asset.manifest_sha256) &&
    sameOmpSnapshot(selectedOmp, selectedOmpSnapshot(plan.home)) && postcheck.status === "PASS");
   const omp: UpdateOmpSelection | null = selectedOmp ? { launcher: selectedOmp.launcher, version: selectedOmp.version, resolvedFrom: selectedOmp.resolvedFrom } : null;
   return { status: "UPDATED", exitCode: 0, receiptId, activeVersion: next.version, postcheck, provenance: "SIGSTORE_VERIFIED", signature, omp, scriptsLink };
  } catch (error) {
   if (!receiptId) {
    rmSync(staged.root, { recursive: true, force: true });
    throw error;
   }
   const cause = updateFailureCause(error, [plan.home, plan.stateRoot, plan.prefix, plan.project ?? ""]);
   const message = selectedOmp && !sameOmpSnapshot(selectedOmp, selectedOmpSnapshot(plan.home))
    ? "OMP_CHANGED_DURING_KIT_UPDATE" : error instanceof Error ? error.message : "KIT_UPDATE_INTERRUPTED";
   const omp: UpdateOmpSelection | null = selectedOmp ? { launcher: selectedOmp.launcher, version: selectedOmp.version, resolvedFrom: selectedOmp.resolvedFrom } : null;
   return { status: "PARTIAL", exitCode: 1, receiptId, activeVersion: matches(plan.prefix, next) ? next.version : matches(plan.prefix, current) ? current.version : null,
    postcheck: { ...postcheck, reason: /^[A-Z][A-Z_]+$/.test(message) ? message : "KIT_UPDATE_INTERRUPTED", cause }, provenance: "SIGSTORE_VERIFIED", signature, omp };
  }
 } catch (error) {
  const message = error instanceof Error ? error.message : "KIT_UPDATE_REFUSED";
  if (error instanceof KitUpdateHoldError || error instanceof Error && message.startsWith("KIT_ATTESTATION_")) throw error;
  throw new Error(/^[A-Z][A-Z_]+$/.test(message) ? message : "KIT_UPDATE_REFUSED");
 } finally { heldLock.release(); }
}

/** A postcheck's named failed and heavy-deferred stages, changed operator paths, cause and first failures; null when nothing was reported. */
export type KitPostcheckDetail =
 | { status: FullTestReport["status"]; omp_version: string | null; live: FullTestReport["proofs"]["G4_live"]; failed_stages: string[];
  deferred_stages: string[]; current_stage: FullTestReport["current_stage"]; cause: FullTestCause | null; changed_operator_paths: string[]; live_state_paths: string[]; failures: string[];
  failed_stage_output?: Record<string, { stdout_chars: number; stdout_tail: string; stderr_tail: string; regex_budget?: RegexBudgetStageDiagnostics }> }
 | { current_stage: null; cause: FullTestCause; failures: string[] };
/** POSTCHECKLOAD2: the redacted end of each failed stage's own output, so a stage that returned rc 1 names the check that failed. */
const FAILED_STAGE_STDOUT_CHARS = 1500;
const FAILED_STAGE_STDERR_CHARS = 500;
function redactRegexBudgetDiagnostics(diagnostics: RegexBudgetStageDiagnostics | undefined, roots: readonly string[]): RegexBudgetStageDiagnostics | undefined {
 if (diagnostics === undefined) return undefined;
 const rows = diagnostics.rows.slice(0, 8).map(row => ({
  rule: redactFullTestText(row.rule, roots).slice(0, 64),
  condition_index: row.condition_index,
  code: redactFullTestText(row.code, roots).slice(0, 120),
 }));
 const total = Number.isSafeInteger(diagnostics.total) && diagnostics.total >= 0 ? diagnostics.total : rows.length;
 return diagnostics.reason === undefined
  ? { status: diagnostics.status, rows, total }
  : { status: diagnostics.status, rows, total, reason: redactFullTestText(diagnostics.reason, roots).slice(0, 80) };
}
function failedStageOutput(report: FullTestReport, roots: readonly string[]): { failed_stage_output?: Record<string, { stdout_chars: number; stdout_tail: string; stderr_tail: string; regex_budget?: RegexBudgetStageDiagnostics }> } {
 const kept: Record<string, { stdout_chars: number; stdout_tail: string; stderr_tail: string; regex_budget?: RegexBudgetStageDiagnostics }> = {};
 for (const [name, stage] of Object.entries(report.stages)) {
  if (stage.status !== "FAIL" || stage.output === undefined) continue;
  const entry: { stdout_chars: number; stdout_tail: string; stderr_tail: string; regex_budget?: RegexBudgetStageDiagnostics } = {
   stdout_chars: stage.output.stdout_chars,
   stdout_tail: redactFullTestText(stage.output.stdout_tail, roots).slice(-FAILED_STAGE_STDOUT_CHARS),
   stderr_tail: redactFullTestText(stage.output.stderr_tail, roots).slice(-FAILED_STAGE_STDERR_CHARS),
  };
  const regexBudget = redactRegexBudgetDiagnostics(stage.regex_budget, roots);
  if (regexBudget !== undefined) entry.regex_budget = regexBudget;
  kept[name] = entry;
 }
 return Object.keys(kept).length > 0 ? { failed_stage_output: kept } : {};
}
/**
 * The detail of `postcheck`, redacted under `roots`, capped at 20 failures.
 * Shared by the `update --apply` envelope and the kit-update job record, so a failed unattended cycle keeps its reason.
 */
export function kitPostcheckDetail(postcheck: KitPostcheck, roots: readonly string[]): KitPostcheckDetail | null {
 const report = postcheck.report;
 const originalCause = report?.cause ?? postcheck.cause;
 const cause = originalCause ? redactFullTestCause(originalCause, roots) : null;
 return report ? {
  status: report.status, omp_version: report.omp_version, live: report.proofs.G4_live,
  failed_stages: [
   ...Object.entries(report.stages).filter(([, stage]) => stage.status === "FAIL").map(([name]) => name),
   ...(report.fast.status !== "PASS" ? ["fast-test"] : []),
   ...(report.omp_version === null ? ["omp-version"] : []),
  ],
  deferred_stages: Object.entries(report.stages).filter(([, stage]) => stage.status === "DEFERRED").map(([name]) => name),
  current_stage: report.current_stage,
  cause,
  changed_operator_paths: [...report.snapshots.home.changed_paths, ...report.snapshots.project.changed_paths],
  live_state_paths: [...(report.snapshots.home.live_state_paths ?? []), ...(report.snapshots.project.live_state_paths ?? [])],
  failures: report.failures.slice(0, 20),
  ...failedStageOutput(report, roots),
 } : cause ? { current_stage: null, cause, failures: [] } : null;
}

/**
 * The `update --apply` CLI envelope. A failed postcheck names its stages and changed operator paths so the operator can act;
 * one heavy admission deferred is UNVERIFIED, not FAIL, and says so.
 */
export function kitUpdateEnvelope(plan: KitUpdatePlan, outcome: KitUpdateResult): PresentationResult {
 const postcheckDetail = kitPostcheckDetail(outcome.postcheck, [plan.home, plan.stateRoot, plan.prefix, plan.project ?? ""]);
 const activationUnverified = outcome.status === "PARTIAL" && outcome.activeVersion === null;
 const recover = outcome.status === "PARTIAL" && !activationUnverified && outcome.receiptId ? `omp-kit undo ${outcome.receiptId} --yes` : null;
 const deferred = !activationUnverified && outcome.postcheck.status === "DEFERRED";
 const report = outcome.postcheck.report;
 const onlyLiveState = report !== null && report !== undefined
  && [...(report.snapshots.home.live_state_paths ?? []), ...(report.snapshots.project.live_state_paths ?? [])].length > 0
  && report.snapshots.home.changed_paths.length === 0 && report.snapshots.project.changed_paths.length === 0
  && report.snapshots.home.complete && report.snapshots.project.complete
  && report.snapshots.release.unchanged === true && report.snapshots.release.complete
  && report.failures.length === 0 && report.cause === null
  && outcome.postcheck.matcher === "PASS" && outcome.postcheck.live === "PASS";
 const reconcile = onlyLiveState && outcome.receiptId ? `omp-kit update --reconcile ${outcome.receiptId} --yes` : null;
 return { code: outcome.exitCode, data: { overall: outcome.status === "PARTIAL" && !deferred ? "FAIL" : "UNVERIFIED",
  scope: "kit", action: outcome.status, receipt_id: outcome.receiptId, active_version: outcome.activeVersion,
  provenance: outcome.provenance, signature: outcome.signature ?? null, matcher: outcome.postcheck.matcher, live: outcome.postcheck.live,
  postcheck: outcome.postcheck.status, reason: activationUnverified ? "KIT_ACTIVATION_UNVERIFIED" : outcome.postcheck.reason ?? null, postcheck_detail: postcheckDetail },
  ...(outcome.signature === "UNSIGNED_PQ" ? { warnings: [UNSIGNED_PQ_WARNING] } : {}),
  ...(activationUnverified ? { errors: [{ code: "KIT_ACTIVATION_UNVERIFIED",
   message: `Kit update to ${plan.release.version} left activation unverified; see postcheck_detail`,
   remediation: "Use a known-good release binary to inspect the activation receipt and repair the stable link; keep the pending receipt until its postimage is verified." }] }
  : recover ? { commands: [reconcile ?? recover], errors: [{ code: outcome.postcheck.reason ?? "KIT_POSTCHECK_FAILED",
  message: deferred
   ? (postcheckDetail?.failures[0] ?? "").includes("REFERENCE_RATIO_ABOVE_CLAMP")
    ? `Kit update to ${plan.release.version} is active but unverified: this host was too slow to judge its postcheck timing; ${postcheckDetail?.failures[0] ?? "see postcheck_detail"}`
    : `Kit update to ${plan.release.version} is active but unverified: heavy admission deferred its postcheck; ${postcheckDetail?.failures[0] ?? "see postcheck_detail"}`
   : `Kit update to ${plan.release.version} did not pass its postcheck; ${postcheckDetail?.failures[0] ?? "see postcheck_detail"}`,
  remediation: deferred
   ? `Run omp-kit test --full --record when load allows heavy work. To return to ${plan.current.version} and clear the pending receipt: ${recover}`
   : `${reconcile ? `Only excluded live browser state was observed; reconcile the pending update: ${reconcile}. ` : ""}Inspect postcheck_detail (--json). To return to ${plan.current.version} and clear the pending receipt: ${recover}` }] } : {}),
  verification: "UNVERIFIED" };
}

/** Only the recorded, unchanged postimage may switch back; the new release remains intact. */
export function undoKitUpdate(input: KitUndoInput): KitUndoResult {
 const heldLock = acquireKitUpdateLock(input.stateRoot);
 try {
  const receipt = readReceipt(input.stateRoot, input.receiptId);
  if (receipt.state !== "READY" || !activationMatchesPrefix(input.prefix, receipt)) throw new Error("KIT_RECEIPT_INVALID");
  const known = auditMutations(input.stateRoot).find(row => row.id === receipt.id && row.kind === "update");
  if (!known || !["PENDING", "RECONCILED"].includes(known.status)) throw new Error("KIT_RECEIPT_INVALID");
  if (input.automatic) {
   const check = input.automatic;
   if (check.status !== "FAIL" || (check.reason !== "KIT_FAST_TEST_FAILED" &&
    check.reason !== "KIT_LIVE_TEST_FAILED" && check.reason !== "KIT_POSTCHECK_FAILED"))
    throw new Error("KIT_AUTO_UNDO_UNSAFE_POSTCHECK");
   if (known.scope !== "kit") throw new Error("KIT_AUTO_UNDO_SCOPE");
   const pending = inspectPendingKitUpdate(input.stateRoot);
   if (known.status !== "PENDING" || pending?.id !== receipt.id) throw new Error("KIT_RECEIPT_INVALID");
  }
  if (!matches(input.prefix, receipt.after)) throw new Error("POSTIMAGE_CHANGED");
  const priorBinary = installedBinary(input.prefix, receipt.before.version);
  if (!lstatSync(priorBinary).isFile() || realpathSync(priorBinary) !== priorBinary || shaFile(priorBinary) !== receipt.before.sha256)
   throw new Error("PRIOR_RELEASE_CHANGED");
  writeReceipt(input.stateRoot, { ...receipt, state: "UNDO_PENDING" });
  const scriptsLink = switchLink(input.prefix, receipt.before.version);
  if (!matches(input.prefix, receipt.before)) throw new Error("KIT_UNDO_PARTIAL");
  writeReceipt(input.stateRoot, { ...receipt, state: "RESTORED" });
  // A failed kit-only update is finished as compensated, never as a successful post-check.
  // An all-scope receipt may also cover an OMP change: keep it pending for separate recovery.
  const pending = inspectPendingKitUpdate(input.stateRoot);
  if (pending?.id === receipt.id && pending.scope === "kit") {
   try {
    abortCompensatedKitUpdateReceipt(input.stateRoot, heldLock, receipt.id, () => {
     const recorded = readReceipt(input.stateRoot, receipt.id);
     return recorded.state === "RESTORED" && matches(input.prefix, receipt.before) &&
      shaFile(installedBinary(input.prefix, receipt.after.version)) === receipt.after.sha256;
    });
   } catch { /* The symlink was restored; leave uncertain finalization visibly pending. */ }
  }
  const updatePending = inspectPendingKitUpdate(input.stateRoot)?.id === receipt.id;
  return { status: "RESTORED", receiptId: receipt.id, activeVersion: receipt.before.version,
   rejectedVersion: receipt.after.version, updatePending, scriptsLink };
 } catch (error) {
  const message = error instanceof Error ? error.message : "KIT_UNDO_REFUSED";
  throw new Error(/^[A-Z][A-Z_]+$/.test(message) ? message : "KIT_UNDO_REFUSED");
 } finally { heldLock.release(); }
}

export interface KitReconcileVerified { target: string; binary: string; sha256: string; version: string }
export interface KitReconcileResult {
 status: "RECONCILED"; receiptId: string; activeVersion: string; verified: KitReconcileVerified;
}

/**
 * ompkit-3isy.1 UPDREC1: resolve a PARTIAL update whose postimages are in fact
 * correct (false postcheck). Marks RECONCILED — the bead's COMPENSATED/ACCEPTED —
 * only when the live install still matches the receipt's recorded postimage:
 * symlink target, binary path and binary bytes. Anything else refuses with the
 * pending receipt intact, so a later update stays blocked until a real fix.
 * Writes a reconcile record naming exactly what was verified.
 */
export function reconcilePendingUpdate(input: { stateRoot: string; prefix?: string | null; id: string }): KitReconcileResult {
 const heldLock = acquireKitUpdateLock(input.stateRoot);
 try {
  const pending = inspectPendingKitUpdate(input.stateRoot);
  if (!pending || pending.id !== input.id) throw new Error("KIT_RECEIPT_INVALID");
  let receipt;
  try {
   receipt = readReceipt(input.stateRoot, input.id);
  } catch (error) {
   if (error instanceof Error && "code" in error && error.code === "ENOENT") throw new Error("KIT_RECEIPT_INVALID");
   throw error;
  }
  if (receipt.state !== "READY") throw new Error("KIT_RECEIPT_INVALID");
  // The running binary's release root names the WRONG install on a stuck
  // machine (it predates the reconcile command). The recorded postimage
  // names the right one: strip the release suffix the same shape undo
  // already validates. An explicit --prefix wins outright and is validated
  // the same way, by matching rather than by derivation.
  let effectivePrefix: string;
  if (input.prefix !== undefined && input.prefix !== null) {
   effectivePrefix = input.prefix;
  } else {
   if (receipt.after.target !== relativeTarget(receipt.after.version)) throw new Error("KIT_RECEIPT_INVALID");
   const suffix = `/releases/${receipt.after.version}/bin/omp-kit`;
   if (!receipt.after.binary.endsWith(suffix)) throw new Error("KIT_RECEIPT_INVALID");
   effectivePrefix = receipt.after.binary.slice(0, receipt.after.binary.length - suffix.length);
   if (!isAbsolute(effectivePrefix) || resolve(effectivePrefix) !== effectivePrefix) throw new Error("KIT_RECEIPT_INVALID");
   if (receipt.after.binary !== installedBinary(effectivePrefix, receipt.after.version)) throw new Error("KIT_RECEIPT_INVALID");
  }
  let verified: KitReconcileVerified = { target: receipt.after.target, binary: receipt.after.binary,
   sha256: receipt.after.sha256, version: receipt.after.version };
  const rescan = (): boolean => {
   try {
    const live = readInstallation(effectivePrefix);
    if (live.target !== receipt.after.target || live.sha256 !== receipt.after.sha256) return false;
    verified = { target: live.target, binary: live.binary, sha256: live.sha256, version: receipt.after.version };
    return true;
   } catch { return false; }
  };
  reconcileKitUpdateReceipt(input.stateRoot, heldLock, input.id, rescan);
  writePrivate(join(input.stateRoot, `kit-reconcile-${input.id}.json`),
   JSON.stringify({ schema_version: 1, id: input.id, state: "RECONCILED", scope: pending.scope, verified }));
  return { status: "RECONCILED", receiptId: input.id, activeVersion: receipt.after.version, verified };
 } catch (error) {
  const message = error instanceof Error ? error.message : "KIT_RECONCILE_REFUSED";
  throw new Error(/^[A-Z][A-Z_]+$/.test(message) ? message : "KIT_RECONCILE_REFUSED");
 } finally { heldLock.release(); }
}

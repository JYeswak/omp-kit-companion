import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { spawnSync } from "node:child_process";
import { dirname, join, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { parseReleaseIndexJson } from "./kit-release.ts";
import { pollTupleVerified, qualifyPublishedReceipt } from "./pipeline-release-receipt.ts";
import { applyKitUpdate, assertKitUpdateTarget, fetchAttestationBundleFor, isLiveDeferredOnly, judgeKitPostcheck, KitUpdateHoldError, kitPostcheckDetail, kitRollbackHolds, pendingKitTarget, planKitUpdate, reconcilePendingUpdate, runKitPostcheck, selectUpdateOmp, undoKitUpdate, UNSIGNED_PQ_WARNING, type KitPostcheck, type KitPostcheckDetail, type KitReconcileResult, type KitUndoResult, type KitUpdateInput, type KitUpdatePlan, type KitUpdatePreview, type KitUpdateRefusal, type KitUpdateResult, type LiveDeferredOnlyDetail, type UpdateOmpSelection } from "./kit-update.ts";
import type { FullTestReport } from "./full-test-runner.ts";
import { refreshFleetHooksLive, type HookRefreshReport } from "./hook-refresh.ts";
import { acquireKitUpdateLock, inspectPendingKitUpdate, type PendingKitUpdate, type UpdateLockToken } from "./mutations.ts";
import { readUpgradeHold } from "./upgrade-hold.ts";
import { runStartProbe, type StartProbeResult } from "./start-probe.ts";
import { makeDirsWritable } from "./kitlib/tmp.ts";
import { ensureStateRootDir } from "./state-root.ts";
import { observeServiceLauncher, type LauncherUptake } from "./service-launcher.ts";
import { autoUpdateAdmission, type AutoUpdateAdmission, type AutoUpdateFacts } from "./kit-auto-update-gate.ts";
import { KIT_UPDATE_REPO_PATTERN } from "./service-contract.ts";
import { releaseLinksProtected, retentionVersion, type PrefixReleaseLink } from "./kit-retention-links.ts";
export { KIT_UPDATE_REPO_PATTERN };
import { observeKitCanary, writeCanaryPass, type KitCanaryInput, type KitCanaryObservation } from "./kit-release-canary.ts";

/** The job installs the kit for the whole machine: it has no project, and its service cwd (HOME) is never watched as one. */
export type KitUpdateJobConfig = Omit<KitUpdateInput, "indexPath" | "archivePath" | "version" | "sourceTag" | "project"> & {
	enabled: boolean;
	/**
	 * Certified static fallback; null when the job is poll-only (no local
	 * tuple configured). A null fallback with nothing newer published is
	 * CURRENT, not a refusal.
	 */
	pollRelease: () => Promise<Pick<KitUpdateInput, "indexPath" | "archivePath" | "version" | "sourceTag"> | null>;
};
export type PluginRelinkResult =
	| { ok: true; detail: string; receiptId: string; undoCommand: string }
	| { ok: false; detail: string; receiptId?: string; undoCommand?: string };
export type KitUpdateJobDependencies = {
	plan?: (input: KitUpdateInput) => Promise<KitUpdatePreview>;
	apply?: (plan: KitUpdatePlan) => Promise<KitUpdateResult>;
	notify?: (message: string) => Promise<void> | void;
	/** Test seam for GitHub and plugin relink commands. Production uses spawnSync. */
	exec?: (argv: readonly string[]) => Promise<{ exit: number; stdout: string; stderr: string }>;
	/**
	 * Signed release-cut receipt path for a polled release; absent keeps the
	 * existing index/archive poll behaviour unchanged.
	 */
	releaseReceiptPath?: string;
	/** Test seam for the pure admission gate; production uses autoUpdateAdmission over the verified published tuple. */
	admission?: (facts: AutoUpdateFacts) => AutoUpdateAdmission;
	relink?: (binary: string, store: string) => Promise<PluginRelinkResult>;
	/** Test seam for the attestation-bundle fetch; production runs the installer's anonymous fetch (fetchAttestationBundleFor). */
	fetchBundle?: (archivePath: string, version: string, home: string, tmpdir: string) => Promise<Buffer>;
	/** Test seam for the new binary's unattended refresh of the kit-update job. Production uses spawnSync. */
	reconcile?: (binary: string) => Promise<{ ok: boolean; detail: string }>;
	/**
	 * HOOKREFRESH1 test seam for the post-install fleet hook refresh.
	 * Production re-runs scripts/install-commit-msg-bead.sh for every
	 * pull-enabled fleet-watch repo; hermetic when HOME names no fleet config.
	 */
	refreshHooks?: (store: string, home: string) => Promise<HookRefreshReport>;
	/** The omp the postcheck judges; production resolves the seat's omp. Tests inject a fixed selection. */
	omp?: () => UpdateOmpSelection | null;
	/** TCCPROMPT1 test seam for the omp start probe; production runs the model-free `omp -p ... --model omp-kit-start-probe/none` start probe (src/start-probe.ts) through kitlib. */
	startProbe?: () => Promise<StartProbeResult>;
	/**
	 * KITLIVEDEFER1 test seam for finishing a deferred-live PENDING receipt: re-runs
	 * the live ladder against the active install. Production runs the candidate
	 * binary's own `test --full --json`.
	 */
	recheckLive?: (input: { executablePath: string; home: string; stateRoot: string }) => Promise<FullTestReport>;
	/**
	 * CANARYPASS1 (ompkit-v66l.22.4) test seam for the per-host release canary. Production runs `observeKitCanary`,
	 * which starts one isolated live OMP against the release just activated; tests inject a synthetic observation so
	 * no OMP is spawned. A thrown error is recorded as a failed canary, never as an update failure.
	 */
	observeCanary?: (input: KitCanaryInput) => Promise<KitCanaryObservation>;
};
export type KitUpdateJobResult = {
	status: "DISABLED" | "CURRENT" | "UPDATED" | "UNDONE" | "REFUSED" | "PENDING" | "FAILED" | "SKIPPED"; receiptId: string | null; activeVersion: string | null; notification: boolean; reason?: string;
	/** Failed, safely restored updates are compensated, never relabeled as successful postchecks. */
	receipt?: "RECONCILED" | "ABORTED_AFTER_COMPENSATION" | "PENDING";
	/** Preserve the release's full-test verdict even when the tick safely restores its prior binary. */
	postcheck?: KitPostcheck["status"]; postcheckReason?: string; postcheckDetail?: KitPostcheckDetail | null;
	relink?: "APPLIED" | "FAILED" | "NOT_RUN"; pluginReceiptId?: string; pluginUndoCommand?: string; service?: "APPLIED" | "FAILED" | "NOT_RUN";
	/**
	 * HOOKREFRESH1: fleet hook refresh after a successful install.
	 * PENDING_COMMIT counts tracked-hooks repos whose refreshed members wait
	 * for the owning director to commit (owner route); only failed > 0 is FINDINGS.
	 */
	hooks?: { status: "APPLIED" | "PENDING_COMMIT" | "FAILED" | "NOT_RUN"; repos: number; refreshed: number; fresh: number; pending_commit: number; failed: number;
		/** Actual producer evidence; absent when no report was obtained. */
		results?: HookRefreshReport["results"] };
	retention?: { status: "APPLIED" | "FAILED"; kept: string[]; removed: string[]; pollsRemoved: string[]; reason?: string;
		/** KITPREFIXSCRIPT1: releases spared because a live prefix symlink resolves inside them. */ protectedLinks?: PrefixReleaseLink[] };
	/** The release version this tick attempted; a repeat for the same target suppresses on it. */
	targetVersion?: string;
	/** Which omp pool the postcheck judged (the seat's omp), and its exact version and launcher. */
	ompResolvedFrom?: "tern-bundle" | "path"; ompVersion?: string | null; ompLauncher?: string | null;
	/**
	 * CANARYPASS1 (ompkit-v66l.22.4): this host's own live-canary verdict for the release it just activated. PASS means a
	 * byte-bound pass was written beside the receipt; FAILED carries the reason; absent means no canary was attempted
	 * (no omp launcher, or no version). Never a reason to fail the update: activation already happened, and a missing
	 * pass must stay distinguishable from a measured failure so the notice can tell "not measured" from "measured wrong".
	 */
	canary?: { status: "PASS" | "FAILED"; reason?: string };
	/**
	 * SERVICEUPTAKE1 (ompkit-4kzgr): the scheduled launcher's own bytes and the active release's bytes, measured at the
	 * moment the receipt is written. Recorded on every path, including SKIPPED, because the launcher is refreshed only by
	 * `service install` and a skipped job otherwise leaves no trace of the build that the scheduled work really ran.
	 */
	launcher?: { path: string; sha256: string | null; source: string | null; activeSha256: string | null; uptake: LauncherUptake };
};

/** OK only for a clean cycle, including postchecks, relink, service reconcile, hook refresh and release retention. */
export function kitUpdateJobOverall(result: KitUpdateJobResult): "OK" | "FINDINGS" {
	// A launcher running other bytes than the active release is a findings, not a pass: the scheduled jobs act on the stale
	// build while every version string reports the active one. ABSENT is not a defect (nothing is scheduled to be stale).
	return result.status === "FAILED" || result.status === "PENDING" || (result.postcheck !== undefined && result.postcheck !== "PASS") ||
		result.relink === "FAILED" || result.service === "FAILED" || (result.hooks !== undefined && result.hooks.failed > 0) ||
		result.retention?.status === "FAILED" || (result.launcher !== undefined && (result.launcher.uptake === "STALE" || result.launcher.uptake === "UNKNOWN"))
		? "FINDINGS" : "OK";
}

/** owner/repo slug for OMP_KIT_UPDATE_REPO; shared by the service renderer and the CLI gate. */
const SEMVER = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const PLATFORMS: Record<string, string> = { "darwin/arm64/none": "darwin-arm64-none", "linux/arm64/gnu": "linux-arm64-gnu", "linux/x64/gnu": "linux-x64-gnu" };

function compareSemver(a: string, b: string): number {
	const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
	for (let i = 0; i < 3; i++) { if (pa[i] !== pb[i]) return pa[i]! < pb[i]! ? -1 : 1; }
	return 0;
}

function defaultExec(argv: readonly string[]): Promise<{ exit: number; stdout: string; stderr: string }> {
	const child = spawnSync(argv[0]!, argv.slice(1), { encoding: "utf8" });
	return Promise.resolve({ exit: child.status ?? 1, stdout: String(child.stdout ?? ""), stderr: String(child.stderr ?? "") });
}
type JsonObject = Record<string, unknown>;

function asJsonObject(value: unknown): JsonObject | null {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : null;
}

function pluginSnapshotTargetsStore(value: unknown, store: string, packageHash: string): boolean {
	const snapshot = asJsonObject(value);
	if (!snapshot) return false;
	if (snapshot.link_kind === "SYMLINK") return snapshot.target === store;
	return snapshot.link_kind === "DIRECTORY" && snapshot.package_hash === packageHash;
}

/** Apply the installed release to every discovered OMP profile and validate its durable receipt. */
export async function relinkKitPlugin(binary: string, store: string,
	exec: (argv: readonly string[]) => Promise<{ exit: number; stdout: string; stderr: string }> = defaultExec): Promise<PluginRelinkResult> {
	if (resolve(store) !== store) return { ok: false, detail: "plugin store path is not absolute and canonical" };
	let ran: { exit: number; stdout: string; stderr: string };
	try {
		ran = await exec([binary, "apply", "plugin", "--apply", "--yes", "--store", store, "--profiles", "all", "--include-default", "--json"]);
	} catch (error) {
		return { ok: false, detail: error instanceof Error ? error.message : String(error) };
	}
	const output = (ran.stdout + ran.stderr).replaceAll("\n", " ").replaceAll("\r", " ").trim().slice(-500);
	let envelope: JsonObject | null = null;
	try { envelope = asJsonObject(JSON.parse(ran.stdout)); } catch {}
	const data = asJsonObject(envelope?.data);
	const receiptId = typeof data?.receipt_id === "string" && data.receipt_id.length > 0 ? data.receipt_id : undefined;
	const undoCommand = receiptId ? `omp-kit undo ${receiptId} --yes` : undefined;
	const failure = (detail: string): PluginRelinkResult => ({ ok: false, detail: output ? `${detail}: ${output}` : detail, ...(receiptId && undoCommand ? { receiptId, undoCommand } : {}) });
	if (ran.exit !== 0 || ran.stderr.trim() !== "" || envelope?.ok !== true)
		return failure(`plugin apply exited ${ran.exit}`);
	if (!data || data.action !== "APPLIED" || data.store !== store || !receiptId || !undoCommand)
		return failure("plugin apply returned no complete applied receipt");
	const packageHash = typeof data.package_hash === "string" ? data.package_hash : null;
	const rows = Array.isArray(data.rows) ? data.rows.map(asJsonObject) : null;
	const steps = Array.isArray(data.steps) ? data.steps.map(asJsonObject) : null;
	const skipped = Array.isArray(data.skipped) ? data.skipped : null;
	if (!packageHash || !rows || rows.length === 0 || !steps || !skipped || skipped.length !== 0 ||
		rows.length !== steps.length || rows.some(row => !row) || steps.some(step => !step))
		return failure("plugin apply receipt does not cover every selected profile");
	const rowNames = rows.flatMap(row => typeof row?.profile === "string" ? [row.profile] : []);
	const stepNames = steps.flatMap(step => typeof step?.profile === "string" ? [step.profile] : []);
	const selected = new Set(stepNames);
	if (rowNames.length !== rows.length || stepNames.length !== steps.length ||
		new Set(rowNames).size !== rowNames.length || selected.size !== stepNames.length ||
		rowNames.length !== selected.size || rowNames.some(name => !selected.has(name)) || !rowNames.includes("default"))
		return failure("plugin apply receipt omits or duplicates a selected profile");
	for (const row of rows) {
		if (!row || (row.status !== "APPLIED" && row.status !== "UNCHANGED") ||
			!asJsonObject(row.before) || !pluginSnapshotTargetsStore(row.after, store, packageHash))
			return failure(`plugin apply postimage is not verified for ${String(row?.profile ?? "unknown")}`);
	}
	return { ok: true, detail: `plugin receipt ${receiptId}`, receiptId, undoCommand };
}

/** Live installed version from the stable kit symlink (prefix/bin/omp-kit -> ../releases/<v>/bin/omp-kit). */
function installedVersion(prefix: string): string | null {
	try {
		const link = join(prefix, "bin", "omp-kit");
		if (!lstatSync(link).isSymbolicLink()) return null;
		const match = /^\.\.\/releases\/([^/]+)\/bin\/omp-kit$/.exec(readlinkSync(link));
		return match && SEMVER.test(match[1]!) ? match[1]! : null;
	} catch { return null; }
}

/** Local status is not a latest query; a pending activation can be linked but not yet settled. */
export function kitUpdateStatus(prefix: string, stateRoot: string) {
	const active = installedVersion(prefix);
	const pending = inspectPendingKitUpdate(stateRoot);
	const from = pending?.kitVersion ?? active;
	const held = new Map<string, string>(), currentHolds = new Map<string, string>();
	for (const { version, receiptId } of kitRollbackHolds(prefix, stateRoot)) {
		if (!pending && version === active) currentHolds.set(version, receiptId);
		if (version === from || from !== null && SEMVER.test(version) && SEMVER.test(from) && compareSemver(version, from) <= 0) continue;
		held.set(version, receiptId);
	}
	return {
		status: pending ? "PENDING" : held.size > 0 ? "HELD" : active === null ? "UNKNOWN" : "READY",
		active_version: active,
		held: Array.from(held, ([version, receipt_id]) => ({
			version, receipt_id, reason: "KIT_UPDATE_ROLLBACK_HELD",
			retry: `omp-kit update --apply --version ${version} --retry-held ${version} --index ABSOLUTE_INDEX --archive ABSOLUTE_ARCHIVE`,
		})),
		current_holds: Array.from(currentHolds, ([version, receipt_id]) => ({ version, receipt_id, reason: "KIT_UPDATE_ROLLBACK_HELD", status: "CURRENT" })),
		pending: pending ? { receipt_id: pending.id, from_version: pending.kitVersion,
			target_version: pendingKitTarget(prefix, stateRoot, pending.id), scope: pending.scope,
			reconcile: `omp-kit update --reconcile ${pending.id} --yes` } : null,
	};
}

export type PublishedTuple = Pick<KitUpdateInput, "indexPath" | "archivePath" | "version" | "sourceTag">;
/**
 * Install-on-publish poll (RELTRAIN1): when OMP_KIT_UPDATE_POLL=github, fetch
 * the newest published release for OMP_KIT_UPDATE_REPO and, only when it is
 * newer than the live installed version, download release-index.json plus
 * the platform archive into one directory (the update path requires
 * same-directory index/archive). Returns null when nothing newer is
 * published, so the caller falls back to the configured static tuple.
 * A failed postcheck never reaches here; apply/undo semantics are unchanged.
 * Idempotent: an earlier cycle's poll directory (a reboot or kill mid-poll) is
 * reused only when its index and archive verify; otherwise they are replaced.
 */
export async function pollPublishedRelease(prefix: string, stateRoot: string, platform: KitUpdateInput["platform"], dependencies: KitUpdateJobDependencies = {}): Promise<PublishedTuple | null> {
	let lock: UpdateLockToken;
	// Current-version reads remain lock-free. Once a newer tag is observed, take
	// the same lock as apply and recheck under it before touching the poll cache.
	if (process.env.OMP_KIT_UPDATE_POLL !== "github") return null;
	const repo = process.env.OMP_KIT_UPDATE_REPO;
	if (!repo || !KIT_UPDATE_REPO_PATTERN.test(repo)) throw new Error("KIT_UPDATE_POLL_CONFIG: OMP_KIT_UPDATE_REPO must be owner/repo");
	const exec = dependencies.exec ?? defaultExec;
	const tagOut = await exec(["gh", "release", "view", "--repo", repo, "--json", "tagName", "--jq", ".tagName"]);
	if (tagOut.exit !== 0) throw new Error("KIT_UPDATE_POLL_FAILED: " + tagOut.stderr.trim().slice(0, 200));
	const tag = tagOut.stdout.trim();
	if (tag.length > 64) throw new Error("KIT_UPDATE_POLL_UNVERIFIED: latest tag over length cap");
	const version = tag.startsWith("v") ? tag.slice(1) : tag;
	if (!SEMVER.test(version)) throw new Error("KIT_UPDATE_POLL_UNVERIFIED: latest tag is not X.Y.Z: " + tag.slice(0, 40));
	const observed = installedVersion(prefix);
	if (observed !== null && compareSemver(version, observed) <= 0) return null;
	const target = PLATFORMS[`${platform.os}/${platform.arch}/${platform.libc}`];
	if (!target) throw new Error("KIT_UPDATE_POLL_UNVERIFIED: no published asset for this platform");
	try { lock = acquireKitUpdateLock(stateRoot); }
	catch (error) {
		if (error instanceof Error && error.message === "LOCK_BUSY") throw new Error("KIT_UPDATE_POLL_DEFERRED");
		throw error;
	}
	try {
		const current = installedVersion(prefix);
		if (current !== null && compareSemver(version, current) <= 0) return null;
		assertKitUpdateTarget(prefix, stateRoot, version);
		const dir = join(stateRoot, `poll-${version}`);
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const indexPath = join(dir, "release-index.json");
		const stem = `omp-kit-v${version}-${target}`;
		const readAsset = (): string => {
			if (!lstatSync(indexPath).isFile()) throw new Error("index is not a regular file");
			const index = parseReleaseIndexJson(readFileSync(indexPath, "utf8"));
			const asset = index.assets[target]!.filename;
			if (index.version !== version || index.source_tag !== `v${version}` ||
				asset.length > 255 || !asset.startsWith(stem) || !/^[A-Za-z0-9_.-]+\.tar(\.gz)?$/.test(asset))
				throw new Error("invalid asset filename");
			return asset;
		};
		let asset: string | undefined;
		try { asset = readAsset(); } catch { /* Replace incomplete indexes left by an interrupted poll. */ }
		if (!asset || !pollTupleVerified(indexPath, join(dir, asset), version, target)) {
			const indexDownload = await exec(["gh", "release", "download", `v${version}`, "--repo", repo,
				"--pattern", "release-index.json", "--dir", dir, "--clobber"]);
			if (indexDownload.exit !== 0) throw new Error("KIT_UPDATE_POLL_FAILED: " + indexDownload.stderr.trim().slice(0, 200));
			try { asset = readAsset(); }
			catch { throw new Error("KIT_UPDATE_POLL_UNVERIFIED: published index or asset filename is invalid"); }
			const dl = await exec(["gh", "release", "download", `v${version}`, "--repo", repo,
				"--pattern", asset, "--dir", dir, "--clobber"]);
			if (dl.exit !== 0) throw new Error("KIT_UPDATE_POLL_FAILED: " + dl.stderr.trim().slice(0, 200));
		}
		const archivePath = join(dir, asset);
		if (resolve(indexPath) !== indexPath || dirname(indexPath) !== dirname(archivePath)) throw new Error("KIT_UPDATE_POLL_UNVERIFIED: downloaded tuple failed the same-directory file check");
		if (!pollTupleVerified(indexPath, archivePath, version, target))
			throw new Error("KIT_UPDATE_POLL_UNVERIFIED: downloaded archive does not match published index");
		// Release-repro: the receipt must name this commit, platform and artifact bytes before the bundle fetch.
		if (dependencies.releaseReceiptPath !== undefined) {
			const receipt = qualifyPublishedReceipt({ receiptPath: dependencies.releaseReceiptPath, repo, version, platform: target, archivePath });
			if (!receipt.ok) throw new Error(`KIT_UPDATE_POLL_UNVERIFIED: ${receipt.code}: ${receipt.reason}`);
		}
		const work = join(dir, ".bundle-fetch");
		rmSync(work, { recursive: true, force: true });
		mkdirSync(work, { recursive: true, mode: 0o700 });
		let bundle: Buffer;
		try {
			bundle = await (dependencies.fetchBundle ?? fetchAttestationBundleFor)(archivePath, version, process.env.HOME ?? work, work);
		} finally { rmSync(work, { recursive: true, force: true }); }
		atomicReplaceBytes(`${archivePath}.sigstore.json`, bundle, { mode: 0o600, durability: "none" });
		return { indexPath, archivePath, version, sourceTag: `v${version}` };
	} finally { lock.release(); }
}

/** Admission facts measured from the verified published tuple before any planning or apply. */
function publishedAdmissionFacts(source: PublishedTuple, prefix: string, platform: KitUpdateInput["platform"]): AutoUpdateFacts {
	const target = PLATFORMS[`${platform.os}/${platform.arch}/${platform.libc}`];
	const installed = installedVersion(prefix);
	let attestationBundleRegular = false;
	try { attestationBundleRegular = lstatSync(`${source.archivePath}.sigstore.json`).isFile(); } catch { /* absent bundle refuses */ }
	return { tagMatchesVersion: source.sourceTag === `v${source.version}`,
		versionNewer: installed === null || compareSemver(source.version, installed) > 0,
		platformSupported: target !== undefined,
		tupleVerified: target !== undefined && pollTupleVerified(source.indexPath, source.archivePath, source.version, target),
		attestationBundleRegular, sameDirectory: dirname(source.indexPath) === dirname(source.archivePath) };
}
/** A poll directory's release version: the exact semver or the leading semver of a suffixed name (poll-0.2.50.stale-interrupted-…). Null when no leading version parses. */
function pollDirVersion(entry: string): string | null {
	if (!entry.startsWith("poll-")) return null;
	const match = /^(\d+\.\d+\.\d+)(?=[.-]|$)/.exec(entry.slice(5));
	return match !== null && retentionVersion(match[1]!) ? match[1]! : null;
}

/** Operator-pinned releases survive retention: `<prefix>/releases/.pinned`, one X.Y.Z per line, `#` comments, anything else ignored. */
export const PINNED_RELEASES_FILE = ".pinned";
function readPinnedReleases(prefix: string): string[] {
	let text: string;
	try {
		text = readFileSync(join(prefix, "releases", PINNED_RELEASES_FILE), "utf8");
	} catch (error) {
		let code = "";
		if (error !== null && typeof error === "object" && "code" in error) code = String(error.code ?? "");
		if (code === "ENOENT") return [];
		const detail = error instanceof Error ? error.message : String(error);
		throw new Error(`KIT_RETENTION_PINNED_UNREADABLE: ${detail}`);
	}
	const pinned: string[] = [];
	for (const line of text.split("\n")) {
		const version = line.trim();
		if (version === "" || version.startsWith("#")) continue;
		if (retentionVersion(version)) pinned.push(version);
	}
	return pinned;
}

/** Capture the executable's physical release before activation can move the stable link. */
export function runningReleaseVersion(prefix: string): string | null {
	const parts = relative(join(resolve(prefix), "releases"), realpathSync(process.execPath)).split(sep);
	return parts.length === 3 && parts[1] === "bin" && parts[2] === "omp-kit" && retentionVersion(parts[0]!)
		? parts[0]! : null;
}

/** Installed releases contain 0555 directories; never follow a symlink while changing their modes. */
function writableReleaseTree(path: string): void {
	const stat = lstatSync(path);
	if (!stat.isDirectory() || realpathSync(path) !== path) throw new Error("KIT_RETENTION_UNSAFE_DIRECTORY");
	makeDirsWritable(path);
}
// KIT_RETENTION_MODULE: plant-parent seam (scripts/plant-parent.sh) — tests/cli/release-retain.test.ts loads this module via process.env.KIT_RETENTION_MODULE.
/** STATERETAIN1 (ompkit-1ra0d.62): keep the active release, the last five before it, and any pinned or protected release; prune older release and poll dirs. Newer-than-active versions are never touched. The updater lock protects the active link and rollback selection for the whole destructive pass. KITPREFIXSCRIPT1: a release reached by a live prefix symlink (prefix/scripts, top-level or bin links) is also kept, and unreadable link inspection fails closed before anything is deleted. */
export function retainReleases(prefix: string, stateRoot: string, active: string, protectedVersions: readonly (string | null)[]): NonNullable<KitUpdateJobResult["retention"]> {
	const report: NonNullable<KitUpdateJobResult["retention"]> = { status: "APPLIED", kept: [], removed: [], pollsRemoved: [] };
	let lock: UpdateLockToken | undefined;
	try {
		lock = acquireKitUpdateLock(stateRoot);
		const releases = join(prefix, "releases");
		if (!retentionVersion(active) || installedVersion(prefix) !== active ||
			realpathSync(prefix) !== prefix || !lstatSync(releases).isDirectory() || realpathSync(releases) !== releases ||
			!lstatSync(join(releases, active)).isDirectory()) throw new Error("KIT_RETENTION_ACTIVE_UNVERIFIED");
		const versions = readdirSync(releases, { withFileTypes: true })
			.filter(entry => entry.isDirectory() && retentionVersion(entry.name)).map(entry => entry.name);
		const linkProtected = releaseLinksProtected(prefix, releases);
		const previous = versions.filter(version => compareSemver(version, active) < 0).sort(compareSemver).slice(-5);
		const keep = new Set([active, ...previous, ...readPinnedReleases(prefix), ...linkProtected.map(item => item.version)]);
		for (const version of protectedVersions) if (version !== null && retentionVersion(version)) keep.add(version);
		if (linkProtected.length > 0) {
			report.protectedLinks = linkProtected.sort((a, b) => a.link.localeCompare(b.link) || compareSemver(a.version, b.version));
			report.reason = `KIT_RETENTION_LINK_PROTECTED: ${linkProtected.map(item => `${item.link} -> ${item.target}`).join(", ")}`; }
		report.kept = versions.filter(version => keep.has(version) || compareSemver(version, active) > 0).sort(compareSemver);
		for (const version of versions) {
			if (keep.has(version) || compareSemver(version, active) >= 0) continue;
			const path = join(releases, version);
			writableReleaseTree(path);
			rmSync(path, { recursive: true });
			report.removed.push(version);
		}
		for (const entry of readdirSync(stateRoot, { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			const version = pollDirVersion(entry.name);
			if (version === null || keep.has(version) || compareSemver(version, active) >= 0) continue;
			const path = join(stateRoot, entry.name);
			writableReleaseTree(path);
			rmSync(path, { recursive: true });
			report.pollsRemoved.push(entry.name);
		}
	} catch (error) {
		report.status = "FAILED";
		report.reason = error instanceof Error ? error.message : String(error);
	} finally {
		try { lock?.release(); } catch (error) {
			report.status = "FAILED";
			report.reason = error instanceof Error ? error.message : String(error);
		}
	}
	return report;
}
/**
 * KITUPDATEOMP1: the newest UNDONE-or-SKIPPED run record for one target and
 * one judged omp version. A second scheduled tick for the same target and
 * cause skips instead of reinstalling; a changed kit version (new target), a
 * changed omp version, or an operator run (`omp-kit update --apply` bypasses
 * the job entirely) retries. The clock belongs to an executed compensation:
 * a startup hold or a decision not to try must not renew it.
 */
function newestRepeatForOmp(stateRoot: string, targetVersion: string, ompVersion: string): { mtime: number; postcheckReason?: string; postcheckDetail?: unknown } | null {
	let names: string[];
	try { names = readdirSync(stateRoot); } catch { return null; }
	let best: { mtime: number; postcheckReason?: string; postcheckDetail?: unknown } | null = null;
	for (const name of names) {
		if (!RUN_RECORD_NAME.test(name)) continue;
		try {
			const mtime = lstatSync(join(stateRoot, name)).mtimeMs;
			if (best && mtime <= best.mtime) continue;
			const parsed: unknown = JSON.parse(readFileSync(join(stateRoot, name), "utf8"));
			if (!parsed || typeof parsed !== "object") continue;
			const rec = parsed as Record<string, unknown>;
			if (rec.status !== "UNDONE" || rec.receipt !== "ABORTED_AFTER_COMPENSATION" ||
				rec.targetVersion !== targetVersion || rec.ompVersion !== ompVersion) continue;
			// KITLIVEDEFER1: a deferred-only live never suppresses its retry. It should have stayed
			// PENDING, not UNDONE, so an old UNDONE with the same deferred detail must not block the fix.
			if ("postcheckDetail" in rec && isLiveDeferredOnly(rec.postcheckDetail)) continue;
			best = { mtime,
				...(typeof rec.postcheckReason === "string" ? { postcheckReason: rec.postcheckReason } : {}),
				...("postcheckDetail" in rec ? { postcheckDetail: rec.postcheckDetail } : {}) };
		} catch { continue; }
	}
	return best;
}

/** A repeat suppresses without limit only for omp-attributed deterministic causes. */
const DETERMINISTIC_OMP_REASONS: readonly string[] = ["OMP_VERSION_MISMATCH", "OMP_VERSION_UNVERIFIED"];

/** One retry per window for every other cause: a transient live/stage flake may clear on its own. */
export const KIT_UPDATE_REPEAT_WINDOW_MS = 6 * 3600 * 1000;

function repeatCauseText(detail: unknown): string {
	if (!detail || typeof detail !== "object") return "";
	const rec = detail as Record<string, unknown>;
	const cause = rec.cause;
	const message = cause !== null && typeof cause === "object" && "cause_message" in cause && typeof (cause as Record<string, unknown>).cause_message === "string"
		? (cause as Record<string, unknown>).cause_message as string : "";
	const failures = Array.isArray(rec.failures) ? rec.failures.filter((failure): failure is string => typeof failure === "string").join("\n") : "";
	return `${message}\n${failures}`;
}

function repeatSuppressesForever(postcheckReason: string | undefined, postcheckDetail: unknown, ompVersion: string): boolean {
	if (postcheckReason !== undefined && (DETERMINISTIC_OMP_REASONS.includes(postcheckReason) || postcheckReason.includes(ompVersion))) return true;
	return repeatCauseText(postcheckDetail).includes(ompVersion);
}

/** A PENDING run record already exists for this receipt: later ticks stay silent. */
function pendingReceiptRecorded(stateRoot: string, receiptId: string): boolean {
	let names: string[];
	try { names = readdirSync(stateRoot); } catch { return false; }
	for (const name of names) {
		if (!RUN_RECORD_NAME.test(name)) continue;
		try {
			const parsed: unknown = JSON.parse(readFileSync(join(stateRoot, name), "utf8"));
			if (!parsed || typeof parsed !== "object") continue;
			if (!("receiptId" in parsed) || parsed.receiptId !== receiptId) continue;
			if (!("status" in parsed) || parsed.status !== "PENDING") continue;
			return true;
		} catch { continue; }
	}
	return false;
}

/** PENDINGSTUCK1: a pending receipt that could not be finished is retried at most this often (one live ladder per window). */
const KIT_RECOVERY_RETRY_MS = 30 * 60 * 1000;

/** A PENDING KIT_RECOVERY_UNVERIFIED run record for this receipt is younger than `windowMs`: the last recovery attempt is recent. */
function recoveryAttemptedWithin(stateRoot: string, receiptId: string, windowMs: number, now = Date.now()): boolean {
	let names: string[];
	try { names = readdirSync(stateRoot); } catch { return false; }
	for (const name of names) {
		if (!RUN_RECORD_NAME.test(name)) continue;
		try {
			if (now - lstatSync(join(stateRoot, name)).mtimeMs >= windowMs) continue;
			const parsed: unknown = JSON.parse(readFileSync(join(stateRoot, name), "utf8"));
			if (!parsed || typeof parsed !== "object") continue;
			if (!("receiptId" in parsed) || parsed.receiptId !== receiptId) continue;
			if (!("status" in parsed) || parsed.status !== "PENDING") continue;
			if ("reason" in parsed && parsed.reason === "KIT_RECOVERY_UNVERIFIED") return true;
		} catch { continue; }
	}
	return false;
}

/**
 * KITLIVEDEFER1: the newest PENDING run record for this receipt whose detail is
 * deferred-only live. Its deferred_stages ride on the PENDING record so a later
 * tick (or `update --reconcile`) can finish what heavy admission deferred.
 * A matcher FAIL is not deferred-only context: without a trustworthy matcher
 * the install still compensates, so only matcher-verified PENDING records qualify.
 */
function deferredPendingDetail(stateRoot: string, receiptId: string): LiveDeferredOnlyDetail | null {
	let names: string[];
	try { names = readdirSync(stateRoot); } catch { return null; }
	let best: { mtime: number; detail: LiveDeferredOnlyDetail } | null = null;
	for (const name of names) {
		if (!RUN_RECORD_NAME.test(name)) continue;
		try {
			const mtime = lstatSync(join(stateRoot, name)).mtimeMs;
			const parsed: unknown = JSON.parse(readFileSync(join(stateRoot, name), "utf8"));
			if (!parsed || typeof parsed !== "object") continue;
			if (!("receiptId" in parsed) || parsed.receiptId !== receiptId) continue;
			if (!("status" in parsed) || parsed.status !== "PENDING") continue;
			if (!("reason" in parsed) || parsed.reason !== "KIT_POSTCHECK_DEFERRED") continue;
			if (!("postcheckDetail" in parsed)) continue;
			const detail: unknown = parsed.postcheckDetail;
			if (!isLiveDeferredOnly(detail)) continue;
			if (best && mtime <= best.mtime) continue;
			best = { mtime, detail };
		} catch { continue; }
	}
	return best?.detail ?? null;
}

 /** One opt-in poll/apply cycle. No network or service installation occurs unless the caller enables it. */
export async function runKitUpdateJob(config: KitUpdateJobConfig, dependencies: KitUpdateJobDependencies = {}): Promise<KitUpdateJobResult> {
	if (!config.enabled) return { status: "DISABLED", receiptId: null, activeVersion: null, notification: false };
	const plan = dependencies.plan ?? planKitUpdate;
	const apply = dependencies.apply ?? applyKitUpdate;
	const relink = dependencies.relink ?? ((binary: string, store: string) =>
		relinkKitPlugin(binary, store, dependencies.exec ?? defaultExec));
	const reconcile = dependencies.reconcile ?? (async (binary: string) => {
		const ran = await defaultExec([binary, "service", "install", "kit-update", "--apply", "--yes", "--preserve-disabled"]);
		const out = (ran.stdout + ran.stderr).trim().slice(-500);
		return ran.exit === 0 ? { ok: true, detail: out } : { ok: false, detail: `exit ${ran.exit}: ${out}` };
	});
	let runId = randomUUID();
	type PostcheckPick = Pick<KitUpdateJobResult, "postcheck" | "postcheckReason" | "postcheckDetail">;
	// Unattended compensation for a failed kit-only postcheck: restore the prior
	// release under manual undo's locked postimage/prior-binary checks. Never
	// reconciles first: automatic compensation requires an audit PENDING.
	const compensateFailure = async (args: {
		receiptId: string | null; automatic: KitPostcheck; postcheck: PostcheckPick;
		activeVersion: string | null; omp: UpdateOmpSelection | null;
		runningVersion: string | null;
	}): Promise<KitUpdateJobResult> => {
		let restored: KitUndoResult | null = null, refusal = "KIT_RECEIPT_INVALID";
		try {
			if (args.receiptId) restored = undoKitUpdate({ stateRoot: config.stateRoot, prefix: config.prefix,
				receiptId: args.receiptId, automatic: args.automatic });
		} catch (error) { refusal = error instanceof Error ? error.message : String(error); }
		if (!restored) {
			await dependencies.notify?.(`omp-kit update PENDING: recovery refused (${refusal}); kit receipt ${args.receiptId}. Inspect OMP and \`omp-kit audit --json\` before choosing manual recovery.`);
			return record(config, runId, { status: "PENDING", receiptId: args.receiptId, activeVersion: args.activeVersion,
				notification: true, reason: refusal, receipt: "PENDING", ...args.postcheck, relink: "NOT_RUN", service: "NOT_RUN" });
		}
		if (restored.updatePending) {
			await dependencies.notify?.(`omp-kit update PENDING: prior release ${restored.activeVersion} restored but kit receipt ${args.receiptId} still needs recovery finalization; inspect \`omp-kit audit --json\`.`);
			return record(config, runId, { status: "PENDING", receiptId: args.receiptId, activeVersion: restored.activeVersion,
				notification: true, reason: "KIT_UNDO_FINALIZATION_PENDING", receipt: "PENDING", ...args.postcheck, relink: "NOT_RUN", service: "NOT_RUN" });
		}
		await dependencies.notify?.(`omp-kit update UNDONE: restored ${restored.activeVersion}; kit receipt ${args.receiptId} compensated after ${args.postcheck.postcheckReason}; postcheck failure retained in the job record.`);
		// STATERETAIN1: the compensated restore is itself a successful activation of
		// the prior release, so retain on it too; otherwise a failing postcheck loops
		// forever (apply, fail, undo) while the state root keeps growing. The undone
		// new release is newer than active, so it survives as a rollback target.
		const undoneRetention = restored.activeVersion !== null
			? retainReleases(config.prefix, config.stateRoot, restored.activeVersion, [args.runningVersion])
			: undefined;
		return record(config, runId, { status: "UNDONE", receiptId: args.receiptId, activeVersion: restored.activeVersion,
			notification: true, receipt: "ABORTED_AFTER_COMPENSATION", ...args.postcheck, relink: "NOT_RUN", service: "NOT_RUN",
			targetVersion: restored.rejectedVersion,
			...(args.omp ? { ompResolvedFrom: args.omp.resolvedFrom, ompVersion: args.omp.version, ompLauncher: args.omp.launcher } : {}),
			...(undoneRetention ? { retention: undoneRetention } : {}) });
	};
	// The kit symlink points at the new release; relink every covered OMP
	// profile to that exact store and retain the plugin receipt for recovery.
	const finishActivation = async (args: {
		receiptId: string | null; activeVersion: string | null; omp: UpdateOmpSelection | null;
		postcheck: PostcheckPick; targetVersion: string; runningVersion: string | null;
	}): Promise<KitUpdateJobResult> => {
		const binary = join(config.prefix, "bin", "omp-kit");
		const store = args.activeVersion && SEMVER.test(args.activeVersion)
			? join(config.prefix, "releases", args.activeVersion)
			: null;
		const link: PluginRelinkResult = store
			? await relink(binary, store)
			: { ok: false, detail: "updated release version is missing or invalid" };
		const pluginReceipt = link.receiptId
			? { pluginReceiptId: link.receiptId, ...(link.undoCommand ? { pluginUndoCommand: link.undoCommand } : {}) }
			: {};
		const activated = { status: "UPDATED" as const, receiptId: args.receiptId, activeVersion: args.activeVersion, notification: true, receipt: "RECONCILED" as const, ...args.postcheck,
			targetVersion: args.targetVersion,
			...(args.omp ? { ompResolvedFrom: args.omp.resolvedFrom, ompVersion: args.omp.version, ompLauncher: args.omp.launcher } : {}) };
		if (!link.ok) {
			const recovery = link.receiptId && link.undoCommand
				? `; plugin receipt ${link.receiptId}; undo with \`${link.undoCommand}\``
				: "";
			await dependencies.notify?.(`omp-kit update BLOCKED: plugin relink failed for ${args.activeVersion ?? "unknown version"} (kit receipt ${args.receiptId})${recovery}; run \`omp-kit apply plugin --plan --store <release-root> --profiles all --include-default\` before retrying: ${link.detail}`);
			return record(config, runId, { ...activated, reason: "PLUGIN_RELINK_FAILED", relink: "FAILED", ...pluginReceipt });
		}
		// The new release may carry a new tick interval: re-render the installed
		// plist with the new binary itself so StartInterval tracks the code.
		const reconciled = await reconcile(binary);
		if (!reconciled.ok) {
			await dependencies.notify?.(`omp-kit update BLOCKED: service reconcile failed for ${args.activeVersion} (kit receipt ${args.receiptId}); plugin receipt ${link.receiptId}; undo with \`${link.undoCommand}\`; kit is on ${args.activeVersion}, rerun \`omp-kit service install kit-update --apply --yes\`: ${reconciled.detail}`);
			return record(config, runId, { ...activated, reason: "SERVICE_RECONCILE_FAILED", relink: "APPLIED", service: "FAILED", ...pluginReceipt });
		}
		// HOOKREFRESH1: the kit symlink points at the new release, so re-run the
		// hook installer for every pull-enabled fleet repo. Tracked-hooks repos
		// stay PENDING_COMMIT for their director; a refresh failure never un-does
		// the update but marks the job FINDINGS. Hermetic in tests: a fixture
		// HOME names no fleet config, so zero repos refresh.
		const refresh = dependencies.refreshHooks ?? refreshFleetHooksLive;
		let hooks: KitUpdateJobResult["hooks"];
		try {
			const report = store ? await refresh(store, config.home) : null;
			hooks = report === null
				? { status: "NOT_RUN" as const, repos: 0, refreshed: 0, fresh: 0, pending_commit: 0, failed: 0 }
				: {
					status: report.failed > 0 ? "FAILED" as const : report.pending_commit > 0 ? "PENDING_COMMIT" as const : "APPLIED" as const,
					repos: report.repos, refreshed: report.refreshed, fresh: report.fresh, pending_commit: report.pending_commit, failed: report.failed,
					results: report.results,
				};
		} catch {
			hooks = { status: "FAILED" as const, repos: 0, refreshed: 0, fresh: 0, pending_commit: 0, failed: 1 };
		}
		// STATERETAIN1: retention runs after every successful activation, even when
		// the postcheck fails: the gate that caused the deadlock (retention only on
		// postcheck PASS) let the state root grow until the postcheck could never
		// pass. Rollback targets survive: active, the five before it, pinned and
		// running releases are kept, and newer-than-active versions are untouched.
		// Foreign hook refresh failures stay FINDINGS but never suppress retention.
		const retention = args.activeVersion !== null
			? retainReleases(config.prefix, config.stateRoot, args.activeVersion, [args.runningVersion])
			: undefined;
		const hookNote = hooks.repos === 0 ? "; no fleet repos to refresh hooks in"
			: `; hooks ${hooks.status}: ${hooks.refreshed} refreshed, ${hooks.fresh} fresh, ${hooks.pending_commit} pending director commit, ${hooks.failed} failed over ${hooks.repos} repo(s)`;
		const retentionNote = retention?.status === "FAILED" ? "; release retention FAILED (see job record)" : "";
		// CANARYPASS1 (ompkit-v66l.22.4): the notice asks a seat on ITS OWN host to restart, so the pass that matters is
		// this host's observation of the release it just activated. Recorded after every successful activation, the same
		// way retention is, and never allowed to fail the update: activation already happened, and the two outcomes the
		// notice must distinguish are "no pass measured here" and "a pass measured and not matching".
		// The launcher is the activation's own omp selection, falling back to the one the postcheck already resolved: a
		// production run whose activation carried no selection still measured a real omp, and that measurement is the
		// cheapest honest launcher for starting the canary.
		const canaryLauncher = args.omp?.launcher ?? dependencies.omp?.()?.launcher ?? null;
		const canary = await recordActivationCanary(config, args.activeVersion, canaryLauncher, dependencies);
		const canaryNote = canary === undefined ? "" : canary.status === "PASS" ? "; canary PASS"
			: `; canary FAILED (${canary.reason ?? "unknown"}) - the upgrade notice must treat this host as unmeasured, not as passing`;
		await dependencies.notify?.(`omp-kit updated to ${args.activeVersion} (kit receipt ${args.receiptId}); plugin receipt ${link.receiptId}; undo with \`${link.undoCommand}\`; plugin relink applied${hookNote}${retentionNote}${canaryNote}`);
		return record(config, runId, { ...activated, relink: "APPLIED", service: "APPLIED", ...pluginReceipt, hooks, ...(retention ? { retention } : {}), ...(canary ? { canary } : {}) });
	};
	/**
	 * KITLIVEDEFER1: finish a deferred-live PENDING receipt. When heavy admission
	 * allows, the tick re-runs the live ladder against the active install: PASS
	 * reconciles the receipt and completes the activation; an executed failure
	 * compensates exactly as a failed postcheck; another deferral stays PENDING.
	 */
	const finishDeferredLive = async (
		receipt: Pick<PendingKitUpdate, "id">,
		deferred: LiveDeferredOnlyDetail,
		recorded: boolean,
	): Promise<KitUpdateJobResult> => {
		const liveVersion = installedVersion(config.prefix);
		const runningVersion = runningReleaseVersion(config.prefix);
		const ompResolver = dependencies.omp ?? (() => selectUpdateOmp({ ...process.env, HOME: config.home }));
		const judgedOmp = ompResolver();
		const recheck = dependencies.recheckLive ?? runKitPostcheck;
		let report: FullTestReport | null = null;
		try {
			report = await recheck({ executablePath: join(config.prefix, "bin", "omp-kit"), home: config.home, stateRoot: config.stateRoot });
		} catch { report = null; }
		const stages = deferred.deferred_stages.join(",");
		if (report === null || judgedOmp === null) {
			if (!recorded) await dependencies.notify?.(`omp-kit update PENDING: live postcheck deferred (${stages}); kit ${receipt.id} stays on ${liveVersion}; run \`omp-kit update --reconcile ${receipt.id} --yes\` when load allows.`);
			return record(config, runId, { status: "PENDING", receiptId: receipt.id, activeVersion: liveVersion,
				notification: !recorded, reason: "KIT_POSTCHECK_DEFERRED", receipt: "PENDING",
				postcheck: "FAIL", postcheckReason: "KIT_LIVE_TEST_FAILED",
				postcheckDetail: {
					status: "FAIL", omp_version: judgedOmp?.version ?? null,
					live: { status: "NOT_RUN", expected_scenarios: typeof deferred.live.expected_scenarios === "number" ? deferred.live.expected_scenarios : 0, observed_scenarios: 0, plant: "NOT_RUN" },
					failed_stages: [], deferred_stages: [...deferred.deferred_stages], current_stage: null, cause: null,
					changed_operator_paths: [], live_state_paths: [],
					failures: [`Live recheck for kit ${receipt.id} did not run; still deferred: ${stages}`],
				}, relink: "NOT_RUN", service: "NOT_RUN" });
		}
		const afterOmp = ompResolver();
		const identityKnown = afterOmp !== null && report.omp_version !== null && report.omp_version === judgedOmp.version;
		const changed = afterOmp === null || afterOmp.version !== judgedOmp.version || afterOmp.launcher !== judgedOmp.launcher ||
			(report.omp_version !== null && report.omp_version !== judgedOmp.version);
		const judged = judgeKitPostcheck(report, { identityKnown, changed });
		const detail = kitPostcheckDetail(judged, [config.home, config.stateRoot, config.prefix]);
		const check: PostcheckPick = { postcheck: judged.status, postcheckReason: judged.reason ?? "KIT_POSTCHECK_FAILED", postcheckDetail: detail };
		if (judged.status === "PASS" && judged.matcher === "PASS") {
			try {
				const reconciled = reconcilePendingUpdate({ stateRoot: config.stateRoot, prefix: config.prefix, id: receipt.id });
				return await finishActivation({ receiptId: receipt.id, activeVersion: reconciled.activeVersion, omp: judgedOmp,
					postcheck: { postcheck: "PASS" }, targetVersion: reconciled.activeVersion, runningVersion });
			} catch (error) {
				const refusal = error instanceof Error ? error.message : String(error);
				return record(config, runId, { status: "PENDING", receiptId: receipt.id, activeVersion: liveVersion,
					notification: true, reason: refusal, receipt: "PENDING", ...check, relink: "NOT_RUN", service: "NOT_RUN" });
			}
		}
		if (judged.matcher === "PASS" && detail !== null && isLiveDeferredOnly(detail)) {
			if (!recorded) await dependencies.notify?.(`omp-kit update PENDING: live postcheck deferred (${detail.deferred_stages.join(",")}); kit ${receipt.id} stays on ${liveVersion}; run \`omp-kit update --reconcile ${receipt.id} --yes\` when load allows.`);
			return record(config, runId, { status: "PENDING", receiptId: receipt.id, activeVersion: liveVersion,
				notification: !recorded, reason: "KIT_POSTCHECK_DEFERRED", receipt: "PENDING", ...check, relink: "NOT_RUN", service: "NOT_RUN" });
		}
		return await compensateFailure({ receiptId: receipt.id, automatic: judged, postcheck: check,
			activeVersion: liveVersion, omp: judgedOmp, runningVersion });
	};
	/**
	 * PENDINGSTUCK1: finish a pending receipt that carries no deferred-live detail. The live ladder runs again; a PASS with the
	 * matcher PASS, or a ladder that heavy admission only deferred (matcher PASS, no failed stage, same OMP identity: the
	 * host was too loaded to judge, which is neither a pass nor a failure), reconciles: reconcilePendingUpdate refuses unless
	 * the symlink target and binary sha256 still match the receipt's postimage, which is all `update --reconcile --yes` checks
	 * by hand. Then the plugins are relinked and the services re-rendered. A load that never lets the ladder run must not hold
	 * every agent session on the previous release's plugins (the 0.2.173 install sat PENDING for hours at load above 100).
	 * An executed failure, a changed OMP or a throwing ladder returns null and the receipt stays PENDING exactly as before:
	 * a restart has no witness for why the first postcheck failed, so nothing is undone here.
	 */
	const finishRecovered = async (receipt: Pick<PendingKitUpdate, "id">): Promise<KitUpdateJobResult | null> => {
		const ompResolver = dependencies.omp ?? (() => selectUpdateOmp({ ...process.env, HOME: config.home }));
		const judgedOmp = ompResolver();
		if (judgedOmp === null) return null;
		let report: FullTestReport;
		try {
			report = await (dependencies.recheckLive ?? runKitPostcheck)({ executablePath: join(config.prefix, "bin", "omp-kit"), home: config.home, stateRoot: config.stateRoot });
		} catch { return null; }
		const afterOmp = ompResolver();
		const identityKnown = afterOmp !== null && report.omp_version !== null && report.omp_version === judgedOmp.version;
		const changed = afterOmp === null || afterOmp.version !== judgedOmp.version || afterOmp.launcher !== judgedOmp.launcher ||
			(report.omp_version !== null && report.omp_version !== judgedOmp.version);
		const judged = judgeKitPostcheck(report, { identityKnown, changed });
		let postcheck: PostcheckPick;
		if (judged.status === "PASS" && judged.matcher === "PASS") postcheck = { postcheck: "PASS" };
		else {
			const detail = identityKnown && !changed && judged.matcher === "PASS" ? kitPostcheckDetail(judged, [config.home, config.stateRoot, config.prefix]) : null;
			if (detail === null || !isLiveDeferredOnly(detail)) return null;
			postcheck = { postcheck: "DEFERRED", postcheckReason: "KIT_POSTCHECK_DEFERRED", postcheckDetail: detail };
		}
		let reconciled: KitReconcileResult;
		try { reconciled = reconcilePendingUpdate({ stateRoot: config.stateRoot, prefix: config.prefix, id: receipt.id }); } catch { return null; }
		return await finishActivation({ receiptId: receipt.id, activeVersion: reconciled.activeVersion, omp: judgedOmp,
			postcheck, targetVersion: reconciled.activeVersion, runningVersion: runningReleaseVersion(config.prefix) });
	};
	try {
		// A restart has no trustworthy postcheck/OMP identity witness. Never guess an undo reason or
		// hide the receipt behind CURRENT when polling finds no newer release.
		const pending = inspectPendingKitUpdate(config.stateRoot);
		if (pending) {
			const recorded = pendingReceiptRecorded(config.stateRoot, pending.id);
			const deferred = deferredPendingDetail(config.stateRoot, pending.id);
			if (deferred !== null) {
				// KITLIVEDEFER1: a deferred-live PENDING carries its stages on the
				// record; the tick re-runs the live ladder when admission allows
				// instead of waiting blindly. reconcilePendingUpdate alone only
				// checks the symlink and postimage, so it never blesses this path.
				return await finishDeferredLive(pending, deferred, recorded);
			}
			// PENDINGSTUCK1: a pending receipt with no deferred detail (the run that made it died, or its postcheck read a false PARTIAL)
			// whose postimage verifies and whose live recheck now passes is finished here, as `update --reconcile --yes` does by hand.
			// While it cannot finish it is retried at most once per KIT_RECOVERY_RETRY_MS, so a broken release costs one ladder per window.
			if (installedVersion(config.prefix) !== null && !recoveryAttemptedWithin(config.stateRoot, pending.id, KIT_RECOVERY_RETRY_MS)) {
				const finished = await finishRecovered(pending);
				if (finished !== null) return finished;
			}
			const activeVersion = installedVersion(config.prefix);
			const reason = activeVersion === null ? "KIT_ACTIVATION_UNVERIFIED" : "KIT_RECOVERY_UNVERIFIED";
			const guidance = activeVersion === null
				? "Use a known-good release binary to inspect the activation receipt and repair the stable link; keep the pending receipt until its postimage is verified."
				: `Inspect OMP and \`omp-kit audit --json\`; after verifying the recorded postimage, run \`omp-kit update --reconcile ${pending.id} --yes\`.`;
			if (!recorded) await dependencies.notify?.(`omp-kit update PENDING: ${reason}; kit receipt ${pending.id}. ${guidance}`);
			return record(config, runId, { status: "PENDING", receiptId: pending.id, activeVersion,
				notification: !recorded, reason, receipt: "PENDING", relink: "NOT_RUN", service: "NOT_RUN" });
		}
		// UPGRADEHOLD1: a fleet hold keeps the installed release; a half-finished update above is still reconciled. Nothing is
		// polled, downloaded or written (a held tick leaves no per-run record, like a CURRENT tick) until the hold ends.
		const hold = readUpgradeHold(config.stateRoot);
		if (hold.held) return { status: "SKIPPED", receiptId: null, activeVersion: installedVersion(config.prefix), notification: false, reason: "KIT_UPDATE_HELD", relink: "NOT_RUN", service: "NOT_RUN" };
		// Install-on-publish: a newer published release replaces the static tuple.
		// Anything else (disabled poll, nothing newer) keeps today's static path.
		// Release-local passes its release-cut receipt path through the job environment.
		const releaseReceiptPath = dependencies.releaseReceiptPath ?? process.env.OMP_KIT_RELEASE_RECEIPT;
		const published = await pollPublishedRelease(config.prefix, config.stateRoot, config.platform,
			releaseReceiptPath === undefined ? dependencies : { ...dependencies, releaseReceiptPath });
		const source = published ?? await config.pollRelease();
		if (published) {
			const admission = (dependencies.admission ?? autoUpdateAdmission)(publishedAdmissionFacts(published, config.prefix, config.platform));
			if (!admission.allowed) return record(config, runId, { status: "REFUSED", receiptId: null, activeVersion: installedVersion(config.prefix), notification: false, reason: admission.reason ?? "AUTO_UPDATE_ADMISSION_REFUSED", targetVersion: published.version, relink: "NOT_RUN", service: "NOT_RUN" });
		}
		// STATERETAIN1: a CURRENT tick changes and fails nothing, so it writes no
		// per-run record; records exist for runs that change or fail something.
		// Nothing reads kit-update-job-*.json except this post-mortem scan, so
		// skipping the write loses no consumer.
		if (!source) { pruneKitUpdateRunRecords(config.stateRoot); return { status: "CURRENT", receiptId: null, activeVersion: installedVersion(config.prefix), notification: false, relink: "NOT_RUN", service: "NOT_RUN" }; }
		if (source.version !== installedVersion(config.prefix)) assertKitUpdateTarget(config.prefix, config.stateRoot, source.version);
		const preview = await plan({ prefix: config.prefix, stateRoot: config.stateRoot, home: config.home, platform: config.platform, ...source });
		if (preview.status === "CURRENT") { pruneKitUpdateRunRecords(config.stateRoot); return { status: "CURRENT", receiptId: null, activeVersion: preview.current.version, notification: false, relink: "NOT_RUN" }; }
		// Never a project: launchd runs the job from HOME, and watching HOME's .omp/.agents/.claude as one made every live postcheck fail.
		if (preview.status !== "UPDATE_AVAILABLE") { const refusal = preview as KitUpdateRefusal; return record(config, runId, { status: "REFUSED", receiptId: null, activeVersion: null, notification: false, reason: refusal.reason, relink: "NOT_RUN" }); }
		// KITUPDATEOMP1: after one UNDONE for this target and this cause, a
		// scheduled tick skips without unpacking or postchecking. Deterministic
		// omp-attributed causes suppress without limit; any other cause allows
		// one retry per window (timed from the newest executed compensation).
		// A skip returns a result, but writes no run record: periodic no-ops must
		// neither advance the clock nor prune the original failure that owns it.
		const judgedOmp = (dependencies.omp ?? (() => selectUpdateOmp({ ...process.env, HOME: config.home })))();
		const repeat = judgedOmp ? newestRepeatForOmp(config.stateRoot, source.version, judgedOmp.version) : null;
		const repeatForever = repeat !== null && repeatSuppressesForever(repeat.postcheckReason, repeat.postcheckDetail, judgedOmp!.version);
		const repeatWithinWindow = repeat !== null && (Date.now() - repeat.mtime) < KIT_UPDATE_REPEAT_WINDOW_MS;
		if (judgedOmp && repeat && (repeatForever || repeatWithinWindow)) {
			return { status: "SKIPPED", receiptId: null, activeVersion: installedVersion(config.prefix),
				notification: false, reason: "KIT_UPDATE_REPEAT_SUPPRESSED", targetVersion: source.version, ...(repeat.postcheckReason !== undefined ? { postcheckReason: repeat.postcheckReason } : {}),
				ompResolvedFrom: judgedOmp.resolvedFrom, ompVersion: judgedOmp.version, ompLauncher: judgedOmp.launcher, relink: "NOT_RUN", service: "NOT_RUN" };
		}
		// TCCPROMPT1: the omp start probe runs before anything is installed. Only a probe
		// that does not finish inside the deadline holds the update: the plugin link and
		// the active release stay untouched and no update notice goes out. A start that
		// exits (zero or not) is healthy, and an unspawnable omp is unprobeable, so both
		// let the update proceed. No hold file is written (upgrade-hold.ts is a read-only
		// switch with no writer API); the UPGRADE_HELD reason is the hold signal.
		const gated = await (dependencies.startProbe ?? runStartProbe)();
		if (gated.timedOut) {
			await dependencies.notify?.(`omp-kit update HELD (UPGRADE_HELD): omp did not start inside the deadline; `
				+ `plugin link and active release untouched; probe tail: ${gated.tail}`);
			return record(config, runId, { status: "SKIPPED", receiptId: null, activeVersion: installedVersion(config.prefix),
				notification: true, reason: "UPGRADE_HELD", targetVersion: source.version,
				ompResolvedFrom: judgedOmp?.resolvedFrom, ompVersion: judgedOmp?.version ?? null, ompLauncher: judgedOmp?.launcher ?? null,
				relink: "NOT_RUN", service: "NOT_RUN" });
		}
		const runningVersion = runningReleaseVersion(config.prefix);
		const result = await apply(preview);
		// RELMLDSA2 Phase 1: an unattended update that could not verify a post-quantum signature
		// proceeds, but says so once in the same notification channel a failure would use.
		if (result.signature === "UNSIGNED_PQ") await dependencies.notify?.(`omp-kit update WARNING: ${UNSIGNED_PQ_WARNING} (v${source.version})`);
		if (result.status !== "UPDATED" && result.status !== "PARTIAL") return record(config, runId, { status: result.status, receiptId: result.receiptId, activeVersion: result.activeVersion, notification: false, relink: "NOT_RUN" });
		const postcheck: Pick<KitUpdateJobResult, "postcheck" | "postcheckReason" | "postcheckDetail"> = result.status === "UPDATED"
			? { postcheck: result.postcheck.status }
			: { postcheck: result.postcheck.status, postcheckReason: result.postcheck.reason ?? "KIT_POSTCHECK_FAILED",
				postcheckDetail: kitPostcheckDetail(result.postcheck, [config.home, config.stateRoot, config.prefix]) };
		const activeVersion = result.activeVersion;
		if (result.status === "PARTIAL") {
			// KITLIVEDEFER1: a matcher-verified postcheck with no failed stage and only
			// NOT_RUN/deferred live keeps the new version active as PENDING, naming the
			// deferred stage for the later tick that re-runs the ladder. A matcher FAIL
			// (installed bytes do not match the receipt) is not a deferral: it falls
			// through and compensates exactly as today, as does an executed failure.
			const detail = postcheck.postcheckDetail;
			if (result.postcheck.matcher === "PASS" && detail !== undefined && detail !== null && isLiveDeferredOnly(detail)) {
				const stages = detail.deferred_stages.join(",");
				await dependencies.notify?.(`omp-kit update PENDING: live postcheck deferred (${stages}); kit ${result.receiptId} stays on ${activeVersion}; run \`omp-kit update --reconcile ${result.receiptId} --yes\` when load allows.`);
				return record(config, runId, { status: "PENDING", receiptId: result.receiptId, activeVersion,
					notification: true, reason: "KIT_POSTCHECK_DEFERRED", receipt: "PENDING", ...postcheck, relink: "NOT_RUN", service: "NOT_RUN" });
			}
			// Neither a missing activation nor an OMP mutation is a kit-only, revert-safe failure.
			if (activeVersion === null || result.postcheck.reason === "OMP_CHANGED_DURING_KIT_UPDATE") {
				const reason = activeVersion === null ? "KIT_ACTIVATION_UNVERIFIED" : "OMP_CHANGED_DURING_KIT_UPDATE";
				const guidance = activeVersion === null
					? "Use a known-good release binary to inspect the activation receipt and repair the stable link before reconciling."
					: "Inspect OMP and both component postimages before choosing manual recovery.";
				await dependencies.notify?.(`omp-kit update PENDING: ${reason}; kit receipt ${result.receiptId}. ${guidance}`);
				return record(config, runId, { status: "PENDING", receiptId: result.receiptId, activeVersion,
					notification: true, reason, receipt: "PENDING", ...postcheck, relink: "NOT_RUN", service: "NOT_RUN" });
			}
			return await compensateFailure({ receiptId: result.receiptId, automatic: result.postcheck, postcheck,
				activeVersion, omp: result.omp ?? null, runningVersion });
		}
		return await finishActivation({ receiptId: result.receiptId, activeVersion, omp: result.omp ?? null,
			postcheck, targetVersion: activeVersion ?? source.version, runningVersion });
	} catch (error) {
		if (error instanceof KitUpdateHoldError) {
			const held = error.code === "KIT_UPDATE_ROLLBACK_HELD";
			return { status: held ? "SKIPPED" : "REFUSED", receiptId: error.receiptId, activeVersion: installedVersion(config.prefix),
				...(error.version ? { targetVersion: error.version } : {}), notification: false, reason: error.code, relink: "NOT_RUN", service: "NOT_RUN" };
		}
		const reason = error instanceof Error ? error.message : String(error);
		if (reason === "KIT_UPDATE_POLL_DEFERRED") return { status: "SKIPPED", receiptId: null,
			activeVersion: installedVersion(config.prefix), notification: false, reason, relink: "NOT_RUN", service: "NOT_RUN" };
		await dependencies.notify?.("omp-kit update job failed: " + reason);
		return record(config, runId, { status: "FAILED", receiptId: null, activeVersion: null, notification: true, reason });
	}
}

/** Newest terminal run records kept per state root; older ones are pruned on every recording run.
 * The single newest non-terminal PENDING record is the recovery trail and always survives. */
export const KIT_UPDATE_RUN_RECORD_LIMIT = 30;

/** Run-record filenames are the uuid shape the job writes; anything else (a hand-placed backup,
 * a partial download) is never parsed or deleted. */
const RUN_RECORD_NAME = /^kit-update-job-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/;

/** Best-effort prune of kit-update-job-<uuid>.json run records: keep the newest
 * KIT_UPDATE_RUN_RECORD_LIMIT terminal records plus the single newest non-terminal receipt. */
export function pruneKitUpdateRunRecords(stateRoot: string): void {
	try {
		let names: string[];
		try { names = readdirSync(stateRoot); } catch { return; }
		const kept: { name: string; mtime: number; pending: boolean }[] = [];
		for (const name of names) {
			if (!RUN_RECORD_NAME.test(name)) continue;
			let mtime = 0, pending = false;
			try {
				mtime = lstatSync(join(stateRoot, name)).mtimeMs;
				const record: unknown = JSON.parse(readFileSync(join(stateRoot, name), "utf8"));
				if (record !== null && typeof record === "object") {
					if ("status" in record && record.status === "PENDING") pending = true;
					if ("receipt" in record && record.receipt === "PENDING") pending = true;
				}
			} catch { continue; }
			kept.push({ name, mtime, pending });
		}
		const terminal = kept.filter(entry => !entry.pending).sort((a, b) => b.mtime - a.mtime);
		const pending = kept.filter(entry => entry.pending).sort((a, b) => b.mtime - a.mtime);
		const drop = new Set(terminal.slice(KIT_UPDATE_RUN_RECORD_LIMIT).map(entry => entry.name));
		for (const entry of pending.slice(1)) drop.add(entry.name);
		for (const name of drop) {
			try { rmSync(join(stateRoot, name), { force: true }); } catch { /* one stuck record never fails the run */ }
		}
	} catch { /* pruning never fails the run */ }
}
/**
 * CANARYPASS1 (ompkit-v66l.22.4): record this host's live-canary verdict for the release just activated.
 * Returns undefined when there is nothing to measure (no version, or no omp launcher to start one with), which is a
 * different fact from a measured failure and must stay that way in the receipt. A failure is caught and reported, never
 * propagated: the release is already active and an update that succeeded must not be relabelled by a canary.
 */
async function recordActivationCanary(config: { stateRoot: string; prefix: string }, version: string | null,
	launcher: string | null, dependencies: KitUpdateJobDependencies): Promise<{ status: "PASS" | "FAILED"; reason?: string } | undefined> {
	if (version === null || launcher === null || launcher === "") return undefined;
	try {
		const input: KitCanaryInput = { prefix: config.prefix, stateRoot: config.stateRoot, version, launcher };
		const observation = await (dependencies.observeCanary ?? observeKitCanary)(input);
		writeCanaryPass(config.stateRoot, version, observation);
		return { status: "PASS" };
	} catch (error) {
		return { status: "FAILED", reason: error instanceof Error ? error.message : String(error) };
	}
}

function record(config: { stateRoot: string; prefix: string }, runId: string, result: KitUpdateJobResult): KitUpdateJobResult {
	// Measured here so every receipt carries it, whatever the status: a caller may inject a value in tests, but a receipt
	// written by the job never claims currency it did not measure.
	const measured = result.launcher ?? observeServiceLauncher(config.prefix);
	ensureStateRootDir(config.stateRoot, { keepExisting: true }); // the update has happened: an older, wider root gets its receipt too
	writeFileSync(join(config.stateRoot, `kit-update-job-${runId}.json`), JSON.stringify({ schema_version: 1, run_id: runId, ...result, launcher: measured }) + "\n", { mode: 0o600 });
	pruneKitUpdateRunRecords(config.stateRoot);
	return { ...result, launcher: measured };
}

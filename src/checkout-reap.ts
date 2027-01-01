import { createHash } from "node:crypto";
import { constants, existsSync, lstatSync, mkdirSync, statfsSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MountpointGuardError, requireArchiveVolume, statArchiveFile } from "./kitlib/mountpoint.ts";
import { runSync } from "./kitlib/run.ts";
import { ownedTmp } from "./kitlib/tmp.ts";
import { checkoutFileInsideRoot, diffOvnfsCheckout, isValidCheckoutName, listOvnfsCheckouts } from "./ovnfs-checkouts.ts";
import type { OvnfsCheckoutRow } from "./ovnfs-checkouts.ts";
import { defaultLiveness, defaultRunner, LSOF_TIMEOUT_MS, snapshotClear, stateRoot, takeLsofSnapshot } from "./scratch.ts";
import { preserveCheckout } from "./checkout-preservation.ts";
import type { PreserveCheckoutResult } from "./checkout-preservation.ts";

/**
 * Checkout lifecycle (CHECKOUTREAP1, CHECKOUTREAP2): inventory ovnfs checkouts fleet-wide and reap them by rule.
 * A checkout is eligible only when it is idle past the bar and its bytes were archived first with a verified
 * round-trip. Idle time is the last real write (the newest mtime of a changed path), never `touched`, which an
 * ovnfs daemon restart rewrites for every checkout. Every removal requires both a clear creator session and no
 * process holding an open file or working directory inside the checkout, even for a clean sessionless row.
 * A live or unprovable owner is kept and named. `ovnfs rm` is the only deleter. Archive layout matches the
 * CheckoutJanitor two-file shape (`checkout.patch` + `manifest.json`) so tooling converts trivially.
 */

export const CHECKOUT_IDLE_DAYS_DEFAULT = 7;
export const CHECKOUT_MAX_PATCH_BYTES = 100_000_000;
const DU_DEADLINE_S = 30;
const DIFF_DEADLINE_S = 30;
/** What one reap is budgeted to need (diff, archive, verify, rm); a reap is not started when less than this remains before the run deadline. */
export const CHECKOUT_REAP_RESERVE_MS_DEFAULT = 180_000;

export interface CheckoutListRow {
	name: string;
	path: string;
	source: string;
	dirty: boolean;
	/** The native checkout instance id from `ovnfs ls --json`; null when ovnfs recorded none. */
	id?: string | null;
	created: string | null;
	touched: string | null;
	/** The creating omp session id; null or absent when ovnfs recorded none. */
	session?: string | null;
}

export interface CheckoutDiffInput {
	available: boolean;
	empty?: boolean;
	unhandled?: boolean;
	/** Repository-relative paths the diff lists; the production write clock stats them. */
	paths?: string[];
}

/** Whether anything still works in a checkout: none (no session, nobody inside), dead (session held by nothing), live, or unprovable. */
export type OwnerState = "none" | "dead" | "live" | "unknown";

/** What the judge needs beyond the row: the last real write and a lazy owner probe (called only for a candidate that could be removed). */
export interface CheckoutEvidence {
	lastWriteMs: number | null;
	owner: () => OwnerState;
}

export interface CheckoutJudgment {
	eligible: boolean;
	reason: string;
	idleHours: number | null;
}

/** Idle hours since TOUCHED, or null when TOUCHED is missing or unparseable (fail closed). */
export function checkoutIdleHours(touched: string | null, now: number): number | null {
	if (touched === null) return null;
	const ms = Date.parse(touched);
	if (!Number.isFinite(ms)) return null;
	return Math.max(0, (now - ms) / 3_600_000);
}

function toListRow(row: OvnfsCheckoutRow): CheckoutListRow {
	return { name: row.name, path: row.path, source: row.source, dirty: row.dirty, id: row.id ?? null, created: row.created, touched: row.touched, session: row.session };
}

function parseMs(text: string | null | undefined): number | null {
	if (text === null || text === undefined) return null;
	const ms = Date.parse(text);
	return Number.isFinite(ms) ? ms : null;
}

/**
 * The single safety judge for one checkout row. Eligible only when the checkout is idle past the bar, its
 * diff is readable, and (with evidence) its owner is provably not live; anything unprovable (unknown clock,
 * unreadable or unhandled diff, an owner that cannot be told, a dirty flag the empty diff does not explain)
 * is kept and named. Without evidence the clock is `touched` and a checkout with unlanded changes is refused.
 */
export function judgeCheckoutRow(row: CheckoutListRow, diff: CheckoutDiffInput, now: number, idleMs: number, evidence?: CheckoutEvidence): CheckoutJudgment {
	const clockMs = evidence === undefined ? parseMs(row.touched) : evidence.lastWriteMs;
	const idleHours = clockMs === null ? null : Math.max(0, (now - clockMs) / 3_600_000);
	if (!isValidCheckoutName(row.name)) return { eligible: false, reason: "invalid-name", idleHours };
	if (clockMs === null || !Number.isFinite(clockMs)) return { eligible: false, reason: evidence === undefined ? "touch-unknown" : "write-clock-unknown", idleHours };
	if (now - clockMs < idleMs) return { eligible: false, reason: evidence === undefined ? "active-touched-recently" : "active-write-recently", idleHours };
	if (!diff.available) return { eligible: false, reason: "diff-unavailable", idleHours };
	if (diff.unhandled === true) return { eligible: false, reason: "diff-unhandled", idleHours };
	const changed = diff.empty !== true;
	if (evidence === undefined) {
		if (changed) return { eligible: false, reason: "has-unlanded-changes", idleHours };
	} else {
		let owner: OwnerState;
		try {
			owner = evidence.owner();
		} catch {
			owner = "unknown";
		}
		if (owner === "live") return { eligible: false, reason: "owner-live", idleHours };
		if (owner === "unknown") return { eligible: false, reason: "owner-unknown", idleHours };
	}
	if (changed) return { eligible: true, reason: "idle-dirty-orphan-eligible", idleHours };
	if (row.dirty) return { eligible: false, reason: "dirty-unverified", idleHours };
	return { eligible: true, reason: "idle-empty-eligible", idleHours };
}

const WRITE_CLOCK_MAX_PATHS = 2000;

/**
 * Production write clock, a source an ovnfs daemon restart does not rewrite: the newest mtime among the
 * diff-listed paths (a deleted path counts at its nearest surviving parent directory, whose mtime moves on
 * unlink), floored by the creation time. A clean checkout has no changed path: its creation time. A young
 * checkout is answered by its creation time alone, so nothing young is diffed. Null when it cannot be told.
 */
export function defaultLastWriteMs(row: CheckoutListRow, getDiff: () => CheckoutDiffInput, now: number, idleMs: number): number | null {
	const createdMs = parseMs(row.created);
	if (!row.dirty) return createdMs ?? parseMs(row.touched);
	if (createdMs !== null && now - createdMs < idleMs) return createdMs;
	const diff = getDiff();
	if (!diff.available || diff.unhandled === true || diff.empty === true) return createdMs;
	const paths = diff.paths ?? [];
	if (paths.length === 0 || paths.length > WRITE_CLOCK_MAX_PATHS) return null;
	let newest = createdMs ?? Number.NEGATIVE_INFINITY;
	for (const rel of paths) {
		const full = checkoutFileInsideRoot(row.path, rel);
		if (full === null) return null;
		let at: string = full;
		for (;;) {
			try {
				newest = Math.max(newest, lstatSync(at).mtimeMs);
				break;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT" || at === row.path) return null;
				at = dirname(at);
			}
		}
	}
	return Number.isFinite(newest) ? newest : null;
}

/**
 * A held creator session or any open file or working directory makes the checkout live. A missing or
 * incomplete census is unknown. Inventory shares one census; removal creates a new probe just in time.
 */
export function makeDefaultOwnerState(): (row: CheckoutListRow) => OwnerState {
	let census: Set<string> | null | undefined;
	return (row) => {
		const session = row.session ?? "";
		let state: OwnerState = "none";
		if (session !== "") {
			let held: boolean | null;
			try {
				held = defaultLiveness().seatLive?.("", session) ?? null;
			} catch {
				held = null;
			}
			if (held === true) return "live";
			if (held === null) return "unknown";
			state = "dead";
		}
		if (census === undefined) census = takeLsofSnapshot(defaultRunner, LSOF_TIMEOUT_MS);
		const clear = snapshotClear(census, row.path);
		return clear === null ? "unknown" : clear ? state : "live";
	};
}

export interface CheckoutPlanDeps {
	now?: number;
	idleDays?: number;
	list?: () => { rows: CheckoutListRow[] } | { unavailable: string };
	diff?: (name: string) => CheckoutDiffInput;
	/** The last real write of one checkout (epoch ms), null when unknown. The diff is lazy: a young checkout never needs it. Default: `defaultLastWriteMs`. */
	lastWriteMs?: (row: CheckoutListRow, diff: () => CheckoutDiffInput) => number | null;
	/** Whether a checkout's owner is live. Default: `makeDefaultOwnerState()` (session lease plus open-file and working-directory census). */
	ownerState?: (row: CheckoutListRow) => OwnerState;
	sizeBytes?: (path: string) => number | null;
	/** Size at most this many eligible rows (the idlest first); the rest stay unmeasured. Default: all. */
	sizeLimit?: number;
}

export interface CheckoutPlanRow extends CheckoutJudgment {
	name: string;
	path: string;
	source: string;
	dirty: boolean;
	id?: string | null;
	created: string | null;
	touched: string | null;
	session: string | null;
	diffEmpty: boolean | null;
	bytes: number | null;
}

export interface CheckoutPlan {
	rows: CheckoutPlanRow[];
	eligible: CheckoutPlanRow[];
	/** Allocated bytes of the measured eligible rows; an unknown size contributes nothing. */
	eligibleBytes: number;
	/** Eligible rows whose allocated size is unknown. A count, never a byte total: an unmeasured row is not zero bytes. */
	unmeasuredBytes: number;
	idleDays: number;
}

/** Read-only inventory: every checkout judged, eligible first then idlest first. Never deletes. */
export function planCheckoutReap(deps: CheckoutPlanDeps = {}): CheckoutPlan {
	const now = deps.now ?? Date.now();
	const idleDays = deps.idleDays ?? CHECKOUT_IDLE_DAYS_DEFAULT;
	const idleMs = idleDays * 86_400_000;
	const listed = deps.list ? deps.list() : { unavailable: "no lister" };
	const rows: CheckoutPlanRow[] = [];
	if ("unavailable" in listed) return { rows, eligible: [], eligibleBytes: 0, unmeasuredBytes: 0, idleDays };
	const ownerState = deps.ownerState ?? makeDefaultOwnerState();
	for (const row of listed.rows) {
		let diffMemo: CheckoutDiffInput | null = null;
		const getDiff = (): CheckoutDiffInput => {
			diffMemo ??= row.dirty ? (deps.diff?.(row.name) ?? { available: false }) : { available: true, empty: true };
			return diffMemo;
		};
		let lastWriteMs: number | null;
		try {
			lastWriteMs = deps.lastWriteMs ? deps.lastWriteMs(row, getDiff) : defaultLastWriteMs(row, getDiff, now, idleMs);
		} catch {
			lastWriteMs = null;
		}
		// A checkout written within the bar is refused before its diff is read: the diff is the slow call.
		const recent = lastWriteMs !== null && now - lastWriteMs < idleMs;
		const diffInput = recent ? (diffMemo ?? { available: false }) : getDiff();
		const judged = judgeCheckoutRow(row, diffInput, now, idleMs, { lastWriteMs, owner: () => ownerState(row) });
		rows.push({ ...judged, name: row.name, path: row.path, source: row.source, dirty: row.dirty, id: row.id ?? null, created: row.created,
			touched: row.touched, session: row.session ?? null, diffEmpty: diffInput.available ? (diffInput.empty ?? null) : null, bytes: null });
	}
	rows.sort((a, b) => Number(b.eligible) - Number(a.eligible) || (b.idleHours ?? -1) - (a.idleHours ?? -1));
	const eligible = rows.filter((row) => row.eligible);
	// CHECKOUTBUDGET1: `du -sk` of an NFS-served checkout runs into its deadline (30 s) nearly every time, and the
	// reaper sized every eligible row (18 rows: 540 s) to reap at most ten, so the job spent its 30 minute cap
	// measuring. Only the rows that can be acted on are sized, in reap order.
	let sized = 0;
	const sizeLimit = Math.max(0, deps.sizeLimit ?? Number.POSITIVE_INFINITY);
	for (const row of eligible) {
		if (sized >= sizeLimit) break;
		row.bytes = deps.sizeBytes?.(row.path) ?? null;
		sized += 1;
	}
	return {
		rows,
		eligible,
		eligibleBytes: eligible.reduce((n, row) => n + (row.bytes ?? 0), 0),
		unmeasuredBytes: eligible.filter((row) => row.bytes === null).length,
		idleDays,
	};
}

/** Verbatim `ovnfs diff -p --binary`: git-format patch WITH binary payloads, which plain `-p` omits. Null when unreadable or over the cap. */
export function collectOvnfsPatch(name: string, cwd: string): string | null {
	if (!isValidCheckoutName(name)) return null;
	try {
		const run = runSync(["ovnfs", "diff", "-p", "--binary", name], { cwd, deadline_s: DIFF_DEADLINE_S, max_output_bytes: CHECKOUT_MAX_PATCH_BYTES + 1024 });
		if (run.rc !== 0 || run.truncated) return null;
		return new TextDecoder().decode(run.stdout);
	} catch {
		return null;
	}
}

export interface ArchiveInput {
	name: string;
	checkoutPath: string;
	sourceRepo: string;
	sourceHead: string;
	destDir: string;
	/** Test seam: bypasses `ovnfs diff -p --binary`. Production never passes one. */
	patchText?: string;
	now?: number;
	/** Owned scratch root for the verify-tree export; defaults to the OS temp dir. */
	tmpRoot?: string;
}

export interface ArchiveResult {
	verified: boolean;
	archiveDir: string;
	patchBytes: number;
	reason: string;
}

/**
 * Archive one checkout's unlanded work: `checkout.patch` (verbatim ovnfs --binary patch, so binary
 * changes ride along and `git apply` takes the whole thing) plus `manifest.json`. Verified by exporting
 * the recorded HEAD tree and running `git apply --check` against it — never against the live source,
 * which may have moved on. Anything unverifiable refuses the reap.
 */
export function archiveCheckout(input: ArchiveInput): ArchiveResult {
	const at = new Date(input.now ?? Date.now()).toISOString();
	const fail = (reason: string): ArchiveResult => ({ verified: false, archiveDir: input.destDir, patchBytes: 0, reason });
	const patch = input.patchText ?? collectOvnfsPatch(input.name, input.sourceRepo);
	if (patch === null) return fail("archive-diff-unavailable");
	if (Buffer.byteLength(patch, "utf8") > CHECKOUT_MAX_PATCH_BYTES) return fail("archive-too-large");
	if (patch.trim() === "") return fail("archive-empty-diff");
	try {
		requireArchiveVolume(input.destDir);
		mkdirSync(input.destDir, { recursive: true, mode: 0o700 });
	} catch (error) {
		return fail(error instanceof MountpointGuardError ? `ARCHIVE_MOUNT_REFUSED: ${error.message}` : "archive-mkdir-failed");
	}
	const patchPath = join(input.destDir, "checkout.patch");
	const manifestPath = join(input.destDir, "manifest.json");
	const flag = constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_WRONLY;
	try {
		if (statArchiveFile(patchPath) !== undefined || statArchiveFile(manifestPath) !== undefined)
			return fail(`archive-destination-exists: ${input.destDir}`);
		writeFileSync(patchPath, patch, { encoding: "utf8", mode: 0o600, flag });
	} catch (error) {
		return fail(`archive-write-failed: ${error instanceof Error ? error.message : String(error)}`);
	}
	const patchBytes = Buffer.byteLength(patch, "utf8");
	const patchSha256 = createHash("sha256").update(patch, "utf8").digest("hex");
	const manifest = {
		checkout: input.name,
		checkoutPath: input.checkoutPath,
		source: input.sourceRepo,
		sourceHead: input.sourceHead,
		archivedAt: at,
		patch: "checkout.patch",
		patchSha256,
		patchBytes,
		verifier: "git apply --check against the recorded HEAD tree",
	};
	try {
		writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag });
	} catch (error) {
		return fail(`archive-write-failed: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (!verifyArchivePatch(patchPath, input.sourceRepo, input.sourceHead, input.tmpRoot)) return { verified: false, archiveDir: input.destDir, patchBytes, reason: "archive-unverifiable" };
	return { verified: true, archiveDir: input.destDir, patchBytes, reason: "archive-verified" };
}

/** Export the recorded HEAD tree to owned scratch and `git apply --check` the patch against it. */
function verifyArchivePatch(patchPath: string, sourceRepo: string, sourceHead: string, tmpRoot?: string): boolean {
	if (!/^[0-9a-f]{40}$/.test(sourceHead)) return false;
	let tree: string;
	try {
		tree = ownedTmp("checkout-verify", tmpRoot === undefined ? {} : { root: tmpRoot }).path;
	} catch {
		return false;
	}
	try {
		const archived = runSync(["git", "-C", sourceRepo, "archive", sourceHead], { cwd: sourceRepo, deadline_s: DIFF_DEADLINE_S, max_output_bytes: CHECKOUT_MAX_PATCH_BYTES });
		if (archived.rc !== 0 || archived.truncated) return false;
		// The sync runner takes no stdin, so the tree transits through a temp file beside it, unlinked afterwards.
		const tarPath = join(tree, ".verify-tree.tar");
		try {
			writeFileSync(tarPath, archived.stdout);
		} catch {
			return false;
		}
		try {
			const extracted = runSync(["tar", "-x", "-f", tarPath, "-C", tree], { cwd: sourceRepo, deadline_s: DIFF_DEADLINE_S, max_output_bytes: 1 << 20 });
			if (extracted.rc !== 0) return false;
			// git apply skips patches outside a repository (rc 0, nothing applied): verify inside one.
			const initialized = runSync(["git", "init", "-q"], { cwd: tree, deadline_s: DIFF_DEADLINE_S, max_output_bytes: 1 << 20 });
			if (initialized.rc !== 0) return false;
			const checked = runSync(["git", "apply", "--check", patchPath], { cwd: tree, deadline_s: DIFF_DEADLINE_S, max_output_bytes: 1 << 20 });
			return checked.rc === 0;
		} finally {
			try {
				unlinkSync(tarPath);
			} catch { /* the verify tree is owned scratch; a leftover tar is inert */ }
		}
	} catch {
		return false;
	}
}

/** What removal must still match: the instance identity the plan read and its touched time. Both are daemon predicates. */
export interface RemoveFence {
	/** Owner-stamp instance id; `ovnfs rm --if-id` refuses a checkout whose instance changed since. */
	id?: string | null;
	touched: string | null;
}

/** Result of the one deleter: false/failed carries the first refused path and errno so row isolation is observable. */
export interface CheckoutRemoveResult {
	ok: boolean;
	path?: string;
	errno?: string;
}

export type NativePresence = "present" | "absent" | "unknown";

/**
 * Presence bound to one native instance: an exact id match is present; a same-name row with
 * missing/invalid id cannot prove absence and is unknown; no row or a known other id is absent.
 * An unavailable listing is unknown. Never collapses an unreadable identity into absence.
 */
export function managedNativePresence(
	listed: { rows: ReadonlyArray<{ name: string; id?: string | null }>; malformed?: readonly string[] } | { unavailable: string },
	name: string,
	instance?: string | null,
): NativePresence {
	if ("unavailable" in listed) return "unknown";
	if ((listed.malformed?.length ?? 0) > 0) return "unknown";
	const named = listed.rows.filter((row) => row.name === name);
	if (named.length === 0) return "absent";
	const want = typeof instance === "string" && instance.trim() !== "" ? instance : null;
	if (want !== null && named.some((row) => row.id === want)) return "present";
	if (want === null) return "unknown";
	if (named.some((row) => typeof row.id !== "string" || row.id.trim() === "")) return "unknown";
	return "absent";
}

export type CheckoutRemove = (name: string, fence?: RemoveFence) => boolean | CheckoutRemoveResult;
/** Post-rm identity readback; true/present means the same native instance is still there, unknown cannot prove absence. */
export type CheckoutReadback = (name: string, instance: string) => NativePresence | boolean;

export interface CheckoutApplyDeps extends CheckoutPlanDeps {
	archiveRoot: string;
	maxReaps?: number;
	/** The one deleter. `fence.id` and `fence.touched` are re-checked by `ovnfs rm --if-id --if-touched`. */
	rm?: CheckoutRemove;
	/** Fresh native readback after an acknowledged rm; defaults to managedNativePresence(listOvnfsCheckouts(row.source), name, instance). */
	readback?: CheckoutReadback;
	/** Test seam: the patch to archive for one row, bypassing `ovnfs diff -p --binary`. Production never passes one. */
	patchText?: (row: CheckoutPlanRow) => string | null;
	/** Owned scratch root for the archive verify tree; defaults to the OS temp dir. */
	tmpRoot?: string;
	log?: (event: Record<string, unknown>) => void;
	/** Physical free bytes beside the archive root; defaults to a statfs probe, null fails open. A test pins both ends. */
	freeBytes?: () => number | null;
	/** Epoch ms after which no further reap may start; a reap is also not started when less than `reserveMs` remains. Unset: unbounded. */
	deadlineMs?: number;
	reserveMs?: number;
	/** Called with the checkout name just before its reap starts (the reaper forwards it as the action a timeout interrupted). */
	onReap?: (name: string) => void;
	/** Verified-custody preservation seam; production defaults to `preserveCheckout` for an existing checkout path. */
	preserve?: (row: CheckoutPlanRow) => PreserveCheckoutResult;
	/** Authoritative tip (fresh origin/main) for exact commit reachability; defaults to origin/main then source main. */
	authoritativeTip?: string;
	/** Checkout base commit override; defaults to the checkout's ovnfs diff base captured by preservation. */
	baseCommit?: (row: CheckoutPlanRow) => string | undefined;
}

export interface CheckoutApplyResult {
	reaped: string[];
	kept: { name: string; reason: string; path?: string; errno?: string }[];
	archives: string[];
	/** Logical bytes no longer pinned by the reaped checkouts (du estimates, not physical reclamation). */
	freedBytes: number;
	eligible: number;
	/** Physical free bytes beside the archive root before and after, and their delta (null when unmeasurable). */
	freeBytesBefore: number | null;
	freeBytesAfter: number | null;
	freedBytesDf: number | null;
}

/**
 * Reap eligible checkouts: plan at apply time (a checkout written since is no longer idle), archive with
 * verification, re-prove the owner is not live (a fresh probe, immediately before the delete), then `ovnfs rm`.
 * A checkout with a live or unprovable owner is kept and named, never archived over. Every refusal names its
 * reason; every reap leaves a receipt with its archive and bytes.
 */
function probeFree(measure: () => number | null): number | null {
	try {
		return measure();
	} catch {
		return null;
	}
}

/** A stable code for a row-local error, so one broken row names itself in the receipt without ending the run. */
export function rowErrorCode(error: unknown): string {
	const code = (error as { code?: unknown } | null)?.code;
	return typeof code === "string" && /^[A-Za-z0-9_-]{1,32}$/.test(code) ? code : "error";
}

export function applyCheckoutReap(deps: CheckoutApplyDeps): CheckoutApplyResult {
	const now = deps.now ?? Date.now();
	const idleDays = deps.idleDays ?? CHECKOUT_IDLE_DAYS_DEFAULT;
	const measure = deps.freeBytes ?? (() => diskFreeBytes(deps.archiveRoot));
	const freeBytesBefore = probeFree(measure);
	const ownerProbe = deps.ownerState;
	const plan = planCheckoutReap({ ...deps, ownerState: ownerProbe ?? makeDefaultOwnerState(), sizeLimit: Math.min(deps.sizeLimit ?? Number.POSITIVE_INFINITY, deps.maxReaps ?? Number.POSITIVE_INFINITY) });
	const kept: { name: string; reason: string; path?: string; errno?: string }[] = plan.rows.filter((row) => row.reason === "owner-live" || row.reason === "owner-unknown").map((row) => ({ name: row.name, reason: row.reason }));
	const reaped: string[] = [];
	const archives: string[] = [];
	let freedBytes = 0;
	const maxReaps = deps.maxReaps ?? plan.eligible.length;
	for (const row of plan.eligible.slice(0, Math.max(0, maxReaps))) {
		if (deps.deadlineMs !== undefined && Date.now() + (deps.reserveMs ?? CHECKOUT_REAP_RESERVE_MS_DEFAULT) > deps.deadlineMs) {
			kept.push({ name: row.name, reason: "run-deadline" });
			continue;
		}
		try { deps.onReap?.(row.name); } catch { /* progress reports never fail a reap */ }
		const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
		const archiveDir = join(deps.archiveRoot, stamp.slice(0, 10), `${row.name}-${stamp.slice(11, 19)}`);
		let archived: { verified: boolean; archiveDir: string; patchBytes: number; reason: string };
		// I4 row isolation: a probe, preserve or archive error refuses one row and names it; the run goes on.
		try {
			if (existsSync(row.path)) {
				// I3: verified custody (base tree, private bytes, staged index, commit roots) before any removal.
				const preserved = deps.preserve
					? deps.preserve(row)
					: preserveCheckout({ name: row.name, checkoutPath: row.path, sourceRepo: row.source, archiveRoot: deps.archiveRoot, now,
						...(deps.tmpRoot === undefined ? {} : { tmpRoot: deps.tmpRoot }), ...(deps.authoritativeTip === undefined ? {} : { authoritativeTip: deps.authoritativeTip }),
						...(deps.baseCommit?.(row) === undefined ? {} : { baseCommit: deps.baseCommit(row) }),
						...(deps.freeBytes === undefined ? {} : { freeBytes: deps.freeBytes }) });
				if (!preserved.verified) {
					kept.push({ name: row.name, reason: preserved.reason });
					continue;
				}
				archived = { verified: preserved.verified, archiveDir: preserved.archiveDir, patchBytes: preserved.patchBytes, reason: preserved.reason };
			} else {
				const patchText = deps.patchText?.(row);
				archived = archiveCheckout({ name: row.name, checkoutPath: row.path, sourceRepo: row.source,
					sourceHead: sourceHeadOf(row.source), destDir: archiveDir, now, ...(patchText === undefined || patchText === null ? {} : { patchText }),
					...(deps.tmpRoot === undefined ? {} : { tmpRoot: deps.tmpRoot }) });
			}
		} catch (error) {
			kept.push({ name: row.name, reason: `preserve-error:${rowErrorCode(error)}` });
			continue;
		}
		if (!archived.verified) {
			kept.push({ name: row.name, reason: archived.reason });
			continue;
		}
		// Act-time owner look: a fresh census (a new default probe), not the plan's.
		let owner: OwnerState;
		try {
			owner = (ownerProbe ?? makeDefaultOwnerState())(row);
		} catch {
			owner = "unknown";
		}
		if (owner === "live" || owner === "unknown") {
			kept.push({ name: row.name, reason: owner === "live" ? "owner-live" : "owner-unknown" });
			continue;
		}
		const nativeInstance = typeof row.id === "string" && row.id.trim() !== "" ? row.id : null;
		if (nativeInstance === null) {
			kept.push({ name: row.name, reason: "native-instance-missing" });
			continue;
		}
		const nativeGeneration = typeof row.touched === "string" && row.touched.trim() !== "" ? row.touched : null;
		if (nativeGeneration === null) {
			kept.push({ name: row.name, reason: "native-generation-missing" });
			continue;
		}
		const remove = deps.rm ?? removeCheckoutOutcome;
		let outcome: CheckoutRemoveResult;
		try {
			const result = remove(row.name, { id: nativeInstance, touched: nativeGeneration });
			outcome = typeof result === "boolean" ? { ok: result } : result;
		} catch (error) {
			const code = rowErrorCode(error);
			outcome = { ok: false, errno: /^[A-Z][A-Z0-9_]{1,31}$/.test(code) ? code : "EIO" };
		}
		if (!outcome.ok) {
			kept.push({ name: row.name, reason: "rm-failed", path: outcome.path ?? row.path, errno: outcome.errno ?? "EIO" });
			continue;
		}
		const readback = deps.readback ?? ((name: string, instance: string) => managedNativePresence(listOvnfsCheckouts(row.source), name, instance));
		let presence: NativePresence;
		try {
			const value = readback(row.name, nativeInstance);
			presence = value === true || value === "present" ? "present" : value === false || value === "absent" ? "absent" : "unknown";
		} catch {
			presence = "unknown";
		}
		if (presence === "present") {
			kept.push({ name: row.name, reason: "removal-unverified", path: row.path });
			continue;
		}
		if (presence !== "absent") {
			kept.push({ name: row.name, reason: "removal-readback-unknown", path: row.path });
			continue;
		}
		reaped.push(row.name);
		archives.push(archived.archiveDir);
		freedBytes += row.bytes ?? 0;
		try {
			deps.log?.({ event: "checkout-reaped", dir: row.path, at: new Date(now).toISOString(), checkout: row.name,
				source: row.source, archive: archived.archiveDir, patchBytes: archived.patchBytes, sizeBytes: row.bytes ?? 0 });
		} catch { /* receipts never fail a reap */ }
	}
	const freeBytesAfter = probeFree(measure);
	const freedBytesDf = freeBytesBefore === null || freeBytesAfter === null ? null : freeBytesAfter - freeBytesBefore;
	return { reaped, kept, archives, freedBytes, eligible: plan.eligible.length, freeBytesBefore, freeBytesAfter, freedBytesDf };
}

/** Recorded HEAD of the source repo for the verify export; empty when unprovable (archive then refuses). */
function sourceHeadOf(source: string): string {
	try {
		const run = runSync(["git", "-C", source, "rev-parse", "HEAD"], { cwd: source, deadline_s: DIFF_DEADLINE_S, max_output_bytes: 1 << 20 });
		if (run.rc !== 0) return "";
		const head = new TextDecoder().decode(run.stdout).trim();
		return /^[0-9a-f]{40}$/.test(head) ? head : "";
	} catch {
		return "";
	}
}

/**
 * The one deleter. Both daemon predicates ride along: the instance id refuses a checkout that was replaced
 * under the same name (name reuse) and the touched time refuses one written since the plan read it.
 */
const REMOVE_ERRNO_TEXT: [RegExp, string][] = [
	[/permission denied/i, "EACCES"],
	[/operation not permitted/i, "EPERM"],
	[/no such file or directory/i, "ENOENT"],
	[/directory not empty/i, "ENOTEMPTY"],
	[/device or resource busy/i, "EBUSY"],
	[/read-only file system/i, "EROFS"],
];

/** First refused path and errno from `ovnfs rm` output (`unlinkat <path>: permission denied`). */
export function parseRemoveFailure(output: string): { path?: string; errno: string } {
	const unlink = /unlinkat ([^:\n]+): ([^\n]+)/.exec(output);
	const message = unlink?.[2] ?? output;
	const code = /\b(EACCES|EPERM|ENOTEMPTY|EBUSY|ENOENT|EROFS|EIO)\b/.exec(message)?.[1]
		?? REMOVE_ERRNO_TEXT.find(([pattern]) => pattern.test(message))?.[1]
		?? "EIO";
	const path = unlink?.[1]?.trim();
	return { ...(path === undefined || path === "" ? {} : { path }), errno: code };
}

export function removeCheckoutOutcome(name: string, fence?: RemoveFence): CheckoutRemoveResult {
	const id = typeof fence?.id === "string" && fence.id.trim() !== "" ? fence.id : null;
	const touched = typeof fence?.touched === "string" && fence.touched.trim() !== "" ? fence.touched : null;
	if (id === null || touched === null) return { ok: false, errno: "EINVAL" };
	try {
		const args = ["ovnfs", "rm", name, "--if-id", id, "--if-touched", touched];
		const run = runSync(args, { cwd: process.cwd(), deadline_s: 60, max_output_bytes: 1 << 20 });
		if (run.rc === 0) return { ok: true };
		const text = `${new TextDecoder().decode(run.stderr)}\n${new TextDecoder().decode(run.stdout)}`;
		return { ok: false, ...parseRemoveFailure(text) };
	} catch (error) {
		const code = rowErrorCode(error);
		return { ok: false, errno: /^[A-Z][A-Z0-9_]{1,31}$/.test(code) ? code : "EIO" };
	}
}

export function removeCheckout(name: string, fence?: RemoveFence): boolean {
	return removeCheckoutOutcome(name, fence).ok;
}

/** Production lister: every checkout. Idleness is judged from the write clock, not the server-side `--idle` filter, because
 * `touched` (what that filter reads) is rewritten by an ovnfs daemon restart. `--no-diff` is deliberately not passed: it makes
 * the daemon diff every checkout and times out on a fleet this size. Dirty rows get a bounded client-side diff, and only when
 * they are old enough to matter. */
export function listIdleEmptyCheckouts(cwd: string, _idleDays: number): { rows: CheckoutListRow[] } | { unavailable: string } {
	const listed = listOvnfsCheckouts(cwd);
	if ("unavailable" in listed) return { unavailable: listed.unavailable };
	return { rows: listed.rows.map(toListRow) };
}

/** Production client diff for dirty rows: the changed paths feed the write clock and the archive carries them with `--binary`. */
export function diffCheckoutEmpty(name: string, cwd: string): CheckoutDiffInput {
	if (!isValidCheckoutName(name)) return { available: false };
	const parsed = diffOvnfsCheckout(cwd, name);
	if ("unavailable" in parsed) return { available: false };
	if ("unhandled" in parsed) return { available: true, unhandled: true };
	return { available: true, empty: parsed.changes.length === 0, paths: parsed.changes.map((change) => change.path) };
}

/** Physical free bytes on the volume holding path; null when unprovable (fail open). */
export function diskFreeBytes(path: string): number | null {
	try {
		const stats = statfsSync(path);
		if (!Number.isFinite(stats.bavail) || !Number.isFinite(stats.bsize) || stats.bavail < 0 || stats.bsize <= 0) return null;
		return Math.round(stats.bavail * stats.bsize);
	} catch {
		return null;
	}
}
export type AllocatedSize = {
	/** Allocated bytes on the volume holding the checkout; null when the probe could not measure it. */
	bytes: number | null;
	/** False when bytes is null. An unmeasured row is unknown, never zero. */
	measured: boolean;
};

/**
 * REAPBLIND1: allocated size of one checkout tree (`du -sk` reports allocated 1 KiB blocks, which is what
 * removal frees). An unreadable or timed-out probe is an explicit unknown, never a zero-byte row.
 */
export function allocatedCheckoutBytes(path: string): AllocatedSize {
	const bytes = sizeCheckoutBytes(path);
	return bytes === null ? { bytes: null, measured: false } : { bytes, measured: true };
}

/** Production sizer: best-effort `du -sk`, null on timeout (unmeasured, never blocking). */
export function sizeCheckoutBytes(path: string): number | null {
	try {
		const run = runSync(["du", "-sk", path], { cwd: dirname(path), deadline_s: DU_DEADLINE_S, max_output_bytes: 1 << 20 });
		if (run.rc !== 0) return null;
		const kb = Number(new TextDecoder().decode(run.stdout).split("	", 1)[0]);
		if (!Number.isFinite(kb) || kb < 0) return null;
		return Math.round(kb * 1024);
	} catch {
		return null;
	}
}

/** Day-sharded archive root beside the scratch state: `<state>/omp-kit/checkout-archive`. */
export function checkoutArchiveRoot(home: string): string {
	return join(stateRoot(home), "omp-kit", "checkout-archive");
}


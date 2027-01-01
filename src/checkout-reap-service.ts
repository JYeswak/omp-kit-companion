/**
 * checkout-reap-service: OVNFS-REAPER1 (ompkit-4ssfue.3).
 *
 * The bounded, resumable checkout reaper and its packaged service assets. One executor runs
 * `checkouts reap --apply --yes --batch-size N` under a wall-clock budget and an optional byte
 * budget, isolates each row's probe/preserve/remove error, keeps a stable cursor at
 * `$XDG_STATE_HOME/omp-kit/ovnfs-reap.json` (fallback `$HOME/.local/state`), and emits one
 * schema-pinned receipt per run. A deadline or budget refusal exits 3, alarms, and retains the
 * partial progress (completed rows and the cursor) so the next run resumes without re-consuming
 * a row that already completed.
 *
 * The executor consumes the schema-1 owner stamps (checkout-owners.ts, OVNFS-OWNER1) and the
 * verified preservation manifests (checkout-preservation.ts, OVNFS-PRESERVE1). It never removes
 * a checkout whose lease is fresh, whose owner is live (including an ENXIO cwd probe of a pid
 * that is still alive), whose fingerprint moved since the stamp, or whose custody was not verified.
 */

import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { preserveCheckout } from "./checkout-preservation.ts";
import type { PreserveCheckoutResult } from "./checkout-preservation.ts";
import type { PreservedManifest } from "./checkout-reap-schema.ts";
import * as reaperModule from "./checkout-reap.ts";
import type { AllocatedSize, CheckoutApplyResult, CheckoutDiffInput, CheckoutListRow, CheckoutPlanDeps, CheckoutPlanRow, CheckoutReadback, CheckoutRemove, CheckoutRemoveResult, OwnerState, RemoveFence } from "./checkout-reap.ts";
import { REAP_BATCH_SIZE_DEFAULT, REAP_BATCH_SIZE_MAX } from "./release-assets.ts";
import { runSync } from "./kitlib/run.ts";
import { REAP_IDLE_DAYS_FLOOR, REAP_IDLE_DAYS_MAX, REAP_RECEIPT_KIND, REAP_RECEIPT_SCHEMA, validateReapReceipt } from "./checkout-reap-receipt.ts";
import type { ReapOwnWorkRow, ReapReceipt, ReapRefusal, ReapScanScope, ReapState } from "./checkout-reap-receipt.ts";

export { REAPER_INSTALLER, REAPER_LABEL, REAPER_PLIST, REAPER_SCOPE_ARGV, REAPER_SCRATCH_JOB_PATTERNS, reaperArgvRefusal, reaperLabelScan, reaperPlistRefusal, planReaperInstall, scanInstalledReaperLabels } from "./release-assets.ts";
export type { ReaperInstallPlan } from "./release-assets.ts";
export { REAP_RECEIPT_SCHEMA, REAP_RECEIPT_KIND, REAP_IDLE_DAYS_FLOOR, REAP_IDLE_DAYS_MAX, REAP_RECEIPT_JSON_SCHEMA, validateReapReceipt } from "./checkout-reap-receipt.ts";
export type { ReapOwnWorkRow, ReapReceipt, ReapRefusal, ReapScanScope, ReapState } from "./checkout-reap-receipt.ts";
export { REAP_BATCH_SIZE_DEFAULT, REAP_BATCH_SIZE_MAX };
export const REAP_IDLE_DAYS_DEFAULT = 7;
/** I4: a run is bounded at ten minutes; a reap that cannot start with its reserve left is not started. */
export const REAP_RUN_BUDGET_MS_DEFAULT = 600_000;
export const REAP_RUN_RESERVE_MS_DEFAULT = 180_000;
export const REAP_STATE_FILE = "ovnfs-reap.json";

const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const STAMP_INSTANCE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STAMP_SEAT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;

function isObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isName(value: unknown): value is string {
	return typeof value === "string" && NAME_PATTERN.test(value);
}

function isNameList(value: unknown): value is string[] {
	return Array.isArray(value) && value.every(isName) && new Set(value).size === value.length;
}

/**
 * The schema-1 owner stamp written by the checkout owner ledger. Read structurally so the reaper
 * needs no other module: a checkout with no stamp is old stock, and every stamp it does find is
 * still validated field by field before it can fence a removal.
 */
export type ReaperOwnerStamp = {
	schema_version: 1;
	instance: string;
	name: string;
	source: string;
	seat: string;
	pid: number;
	created_at: string;
	expires_at: string;
};

export type ReaperStampsRead = { stamps: ReaperOwnerStamp[]; invalid: number };

/** Where the owner ledger keeps schema-1 stamps: `<state>/omp-kit/ovnfs-owner/stamps`. */
export function reaperOwnerStampDir(home: string, xdgStateHome?: string): string {
	const root = xdgStateHome ?? process.env.XDG_STATE_HOME ?? join(home, ".local", "state");
	return join(root, "omp-kit", "ovnfs-owner", "stamps");
}

export function validateReaperOwnerStamp(value: unknown): string[] {
	const errors: string[] = [];
	if (!isObject(value)) return ["stamp must be an object"];
	if (value.schema_version !== 1) errors.push("schema_version must be 1");
	if (typeof value.instance !== "string" || !STAMP_INSTANCE_PATTERN.test(value.instance)) errors.push("instance must be a lowercase UUID");
	if (typeof value.name !== "string" || !NAME_PATTERN.test(value.name)) errors.push("name must be a valid checkout name");
	if (typeof value.source !== "string" || !value.source.startsWith("/")) errors.push("source must be an absolute path");
	if (typeof value.seat !== "string" || !STAMP_SEAT_PATTERN.test(value.seat)) errors.push("seat must be a stable enrolled seat identity");
	if (typeof value.pid !== "number" || !Number.isSafeInteger(value.pid) || value.pid < 2) errors.push("pid must be above 1");
	const created = typeof value.created_at === "string" ? Date.parse(value.created_at) : Number.NaN;
	const expires = typeof value.expires_at === "string" ? Date.parse(value.expires_at) : Number.NaN;
	if (!Number.isFinite(created)) errors.push("created_at must be an ISO timestamp");
	if (!Number.isFinite(expires)) errors.push("expires_at must be an ISO timestamp");
	if (Number.isFinite(created) && Number.isFinite(expires) && expires <= created) errors.push("expires_at must be after created_at");
	return errors;
}

/** Read every stamp in the ledger's stamp directory; an unreadable or invalid file is counted, never trusted. */
export function readReaperOwnerStamps(home: string, xdgStateHome?: string): ReaperStampsRead {
	const dir = reaperOwnerStampDir(home, xdgStateHome);
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return { stamps: [], invalid: 0 };
	}
	const stamps: ReaperOwnerStamp[] = [];
	let invalid = 0;
	for (const name of names) {
		if (!name.endsWith(".json")) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(readFileSync(join(dir, name), "utf8"));
		} catch {
			invalid += 1;
			continue;
		}
		if (validateReaperOwnerStamp(parsed).length > 0) {
			invalid += 1;
			continue;
		}
		const stamp = parsed as Record<string, unknown>;
		stamps.push({
			schema_version: 1, instance: stamp.instance as string, name: stamp.name as string, source: stamp.source as string,
			seat: stamp.seat as string, pid: stamp.pid as number, created_at: stamp.created_at as string, expires_at: stamp.expires_at as string,
		});
	}
	return { stamps, invalid };
}

export function reaperStampForName(stamps: readonly ReaperOwnerStamp[], name: string): ReaperOwnerStamp | null {
	return stamps.find((stamp) => stamp.name === name) ?? null;
}


/** `$XDG_STATE_HOME/omp-kit/ovnfs-reap.json`, falling back to `$HOME/.local/state`. */
export function reapStatePath(home: string, xdgStateHome?: string): string {
	const root = xdgStateHome ?? process.env.XDG_STATE_HOME ?? join(home, ".local", "state");
	return join(root, "omp-kit", REAP_STATE_FILE);
}

function readJsonObject(path: string): Record<string, unknown> | null {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		return null;
	}
	try {
		const parsed: unknown = JSON.parse(text);
		return isObject(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

export function readReapState(path: string): ReapState {
	const raw = readJsonObject(path);
	const empty: ReapState = { schema_version: 1, run_id: null, order: [], completed: [], last_completed: null, updated_at: "", receipt: null };
	if (raw === null || raw.schema_version !== 1) return empty;
	if (typeof raw.run_id !== "string" || !isNameList(raw.order) || !isNameList(raw.completed)) return empty;
	if (raw.last_completed !== null && !isName(raw.last_completed)) return empty;
	const receipt = raw.receipt === null || raw.receipt === undefined ? null : validateReapReceipt(raw.receipt).length === 0 ? raw.receipt as ReapReceipt : null;
	return {
		schema_version: 1, run_id: raw.run_id, order: raw.order, completed: raw.completed,
		last_completed: raw.last_completed, updated_at: typeof raw.updated_at === "string" ? raw.updated_at : "", receipt,
	};
}

/** Atomic replacement: write a same-directory temp file, fsync, rename, fsync the directory. */
function writeStateAtomic(path: string, state: ReapState): boolean {
	const dir = dirname(path);
	const tmp = join(dir, `.${REAP_STATE_FILE}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
	const bytes = Buffer.from(`${JSON.stringify(state, null, 2)}\n`, "utf8");
	try {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const fd = openSync(tmp, "wx", 0o600);
		try {
			let offset = 0;
			while (offset < bytes.length) offset += writeSync(fd, bytes, offset, bytes.length - offset);
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		renameSync(tmp, path);
		const dirFd = openSync(dir, "r");
		try {
			fsyncSync(dirFd);
		} finally {
			closeSync(dirFd);
		}
		return true;
	} catch {
		try { unlinkSync(tmp); } catch { /* temp is inert */ }
		return false;
	}
}

export function writeReapState(path: string, state: ReapState): boolean {
	return writeStateAtomic(path, state);
}

/** Test seams for the planted negatives. Production leaves every flag false. */
export const __testing: {
	skipLeaseFence: boolean;
	skipFingerprintFence: boolean;
	skipStampFence: boolean;
	ignoreBudget: boolean;
	abortRunOnRowError: boolean;
	coerceUnmeasuredToZero: boolean;
	skipCursor: boolean;
	skipFenceIdOnRemove: boolean;
	skipAlarm: boolean;
	skipOwnWorkGate: boolean;
} = {
	skipLeaseFence: false,
	skipFingerprintFence: false,
	skipStampFence: false,
	ignoreBudget: false,
	abortRunOnRowError: false,
	coerceUnmeasuredToZero: false,
	skipCursor: false,
	skipFenceIdOnRemove: false,
	skipAlarm: false,
	skipOwnWorkGate: false,
};

function pidAliveDefault(pid: number): boolean {
	if (!Number.isInteger(pid) || pid < 2) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		return code === "EPERM";
	}
}

function errorCodeOf(error: unknown): string {
	const code = (error as { code?: unknown } | null)?.code;
	return typeof code === "string" && /^[A-Za-z0-9_-]{1,32}$/.test(code) ? code : "error";
}

export type OwnerFenceDecision =
	| { decision: "proceed"; id: string | null; reason: "no-stamp" | "stamp-expired" }
	| { decision: "refuse"; id: string | null; reason: string };

/** Consume the .1 owner stamp: a fresh lease, a live owner pid, or a moved fingerprint refuses the row. */
export function ownerStampFence(stamp: ReaperOwnerStamp | null, row: CheckoutListRow, now: number, pidAlive: (pid: number) => boolean): OwnerFenceDecision {
	if (stamp === null) return { decision: "proceed", id: null, reason: "no-stamp" };
	if (validateReaperOwnerStamp(stamp).length > 0) return { decision: "refuse", id: null, reason: "stamp-invalid" };
	const expires = Date.parse(stamp.expires_at);
	if (!Number.isFinite(expires)) return { decision: "refuse", id: stamp.instance, reason: "stamp-invalid" };
	if (!__testing.skipLeaseFence && expires > now) return { decision: "refuse", id: stamp.instance, reason: "lease-live" };
	if (effectivePidAlive(stamp, pidAlive)) return { decision: "refuse", id: stamp.instance, reason: "owner-live" };
	if (!__testing.skipFingerprintFence) {
		if (stamp.source !== row.source) return { decision: "refuse", id: stamp.instance, reason: "owner-mismatch" };
		const created = row.created === null ? Number.NaN : Date.parse(row.created);
		if (Number.isFinite(created)) {
			const stamped = Date.parse(stamp.created_at);
			if (!Number.isFinite(stamped) || Math.abs(created - stamped) > 1000) return { decision: "refuse", id: stamp.instance, reason: "fingerprint-changed" };
		}
	}
	return { decision: "proceed", id: stamp.instance, reason: "stamp-expired" };
}

function effectivePidAlive(stamp: ReaperOwnerStamp, pidAlive: (pid: number) => boolean): boolean {
	if (__testing.skipStampFence) return false;
	return pidAlive(stamp.pid);
}

/**
 * A cwd probe can fail with ENXIO for a pid that just exited. Recheck the pid: gone is the same as
 * ESRCH (the row is not live); alive gets one retry, and a still-ENXIO live pid refuses only that row.
 */
export type ProbeOutcome = { state: OwnerState | "enxio-live" };

/** The pid a failing cwd probe names, so the recheck asks about the pid that was actually unreadable. */
function errorPid(error: unknown): number | null {
	const pid = (error as { pid?: unknown } | null)?.pid;
	return typeof pid === "number" && Number.isInteger(pid) && pid > 1 ? pid : null;
}

export function probeWithEnxio(fallbackPid: number | null, probe: () => OwnerState, pidAlive: (pid: number) => boolean): ProbeOutcome {
	let first: OwnerState;
	try {
		first = probe();
	} catch (error) {
		if (errorCodeOf(error) !== "ENXIO") throw error;
		const pid = errorPid(error) ?? fallbackPid;
		if (pid === null || pid < 2) return { state: "unknown" };
		if (!pidAlive(pid)) return { state: "dead" };
		try {
			return { state: probe() };
		} catch (again) {
			if (errorCodeOf(again) === "ENXIO") return { state: "enxio-live" };
			throw again;
		}
	}
	return { state: first };
}

export type ReaperModule = {
	planCheckoutReap: typeof reaperModule.planCheckoutReap;
	applyCheckoutReap: typeof reaperModule.applyCheckoutReap;
	allocatedCheckoutBytes?: typeof reaperModule.allocatedCheckoutBytes;
	removeCheckout?: typeof reaperModule.removeCheckout;
	removeCheckoutOutcome?: typeof reaperModule.removeCheckoutOutcome;
	makeDefaultOwnerState?: typeof reaperModule.makeDefaultOwnerState;
};

export interface ReapServiceInput {
	home: string;
	xdgStateHome?: string;
	statePath?: string;
	now?: number;
	nowFn?: () => number;
	idleDays?: number;
	batchSize?: number;
	budgetMs?: number;
	budgetBytes?: number | null;
	reserveMs?: number;
	deadlineMs?: number;
	releaseId?: string;
	instanceId?: string;
	runId?: string;
	scanScope?: { checkouts: number };
	installedServices?: number;
	module?: ReaperModule;
	list: () => { rows: CheckoutListRow[] } | { unavailable: string };
	diff?: CheckoutPlanDeps["diff"];
	archiveRoot?: string;
	tmpRoot?: string;
	freeBytes?: () => number | null;
	size?: (path: string) => AllocatedSize;
	preserve?: (row: CheckoutPlanRow) => PreserveCheckoutResult;
	remove?: CheckoutRemove;
	readback?: CheckoutReadback;
	lastWriteMs?: CheckoutPlanDeps["lastWriteMs"];
	ownerState?: (row: CheckoutListRow) => OwnerState;
	probe?: (row: CheckoutListRow) => OwnerState;
	pidAlive?: (pid: number) => boolean;
	stamps?: ReaperStampsRead;
	authoritativeTip?: string;
	baseCommit?: (row: CheckoutPlanRow) => string | undefined;
	keep?: (name: string) => string | null;
	log?: (event: Record<string, unknown>) => void;
	alarm?: (message: string) => void;
}

export interface ReapServiceResult {
	ok: boolean;
	code: string;
	message: string;
	exitCode: 0 | 1 | 2 | 3;
	receipt: ReapReceipt | null;
	state: ReapState | null;
}

function clampBatch(batchSize: number | undefined): number {
	const n = batchSize ?? REAP_BATCH_SIZE_DEFAULT;
	if (!Number.isInteger(n) || n < 1) return REAP_BATCH_SIZE_DEFAULT;
	return Math.min(n, REAP_BATCH_SIZE_MAX);
}

/** The automatic run posts a 72 h floor even when a caller passes idleDays directly. */
function clampIdleDays(idleDays: number | undefined): number {
	const n = idleDays ?? REAP_IDLE_DAYS_DEFAULT;
	if (!Number.isInteger(n)) return REAP_IDLE_DAYS_DEFAULT;
	return Math.min(REAP_IDLE_DAYS_MAX, Math.max(REAP_IDLE_DAYS_FLOOR, n));
}

const GIT_PROBE_DEADLINE_S = 10;
const GIT_MAX_OUTPUT_BYTES = 1 << 20;

function gitProbe(dir: string, args: string[]): { rc: number | null; out: string } {
	try {
		const run = runSync(["git", "-C", dir, ...args], { cwd: dir, deadline_s: GIT_PROBE_DEADLINE_S, max_output_bytes: GIT_MAX_OUTPUT_BYTES });
		if (run.timed_out || run.truncated) return { rc: null, out: "" };
		return { rc: run.rc, out: new TextDecoder().decode(run.stdout).trim() };
	} catch {
		return { rc: null, out: "" };
	}
}

function gitRead(dir: string, args: string[]): string | null {
	const probe = gitProbe(dir, args);
	return probe.rc === 0 && probe.out.length > 0 ? probe.out : null;
}

/** Fresh origin/main of the checkout, then of its source; refs/heads/main is the fallback when origin/main is absent. */
export function resolveMainTip(row: CheckoutListRow): string | null {
	for (const dir of [row.path, row.source]) {
		const tip = gitRead(dir, ["rev-parse", "--verify", "origin/main^{commit}"])
			?? gitRead(dir, ["rev-parse", "--verify", "refs/heads/main^{commit}"]);
		if (tip !== null && /^[0-9a-f]{40}$/.test(tip)) return tip;
	}
	return null;
}

/**
 * True only when the checkout's HEAD and every refs/heads/* commit are ancestors of the fresh main tip.
 * An unresolvable tip, HEAD or branch, or any ref that is not an ancestor, is own work (fail closed).
 */
export function commitsOnMain(row: CheckoutListRow): boolean {
	const tip = resolveMainTip(row);
	if (tip === null) return false;
	const head = gitRead(row.path, ["rev-parse", "--verify", "HEAD^{commit}"]);
	if (head === null || !/^[0-9a-f]{40}$/.test(head)) return false;
	const branches = gitProbe(row.path, ["for-each-ref", "--format=%(objectname)", "refs/heads/"]);
	if (branches.rc !== 0) return false;
	const oids = [head, ...branches.out.split("\n").map((line) => line.trim()).filter((line) => line.length > 0)];
	for (const oid of oids) {
		if (!/^[0-9a-f]{40}$/.test(oid)) return false;
		const check = gitProbe(row.path, ["merge-base", "--is-ancestor", oid, tip]);
		if (check.rc !== 0) return false;
	}
	return true;
}

/** Best-effort count of added + deleted lines between main and the checkout's worktree; null when unreadable. */
export function linesNotOnMain(row: CheckoutListRow): number | null {
	const tip = resolveMainTip(row);
	if (tip === null) return null;
	const probe = gitProbe(row.path, ["diff", "--numstat", tip]);
	if (probe.rc !== 0) return null;
	let total = 0;
	for (const line of probe.out.split("\n")) {
		if (line.trim().length === 0) continue;
		const [added, deleted] = line.split("\t");
		const add = Number(added);
		const del = Number(deleted);
		if (Number.isFinite(add)) total += add;
		if (Number.isFinite(del)) total += del;
	}
	return total;
}

function manifestArchiveBytes(manifest: PreservedManifest | null, fallback: number): number {
	if (manifest === null) return fallback;
	const payload = manifest.payload.reduce((sum, file) => sum + file.bytes, 0);
	return payload + (manifest.patch?.bytes ?? 0);
}

function preservedOidsOf(manifest: PreservedManifest | null): string[] {
	if (manifest === null) return [];
	const oids = new Set<string>();
	for (const root of manifest.roots.unlanded) oids.add(root);
	for (const root of manifest.bundle?.roots ?? []) oids.add(root);
	for (const oid of manifest.roots.captured) if (!oid.reachable) oids.add(oid.oid);
	return [...oids];
}

/**
 * Run one bounded reap pass. Returns the receipt and the exit code: 0 when every considered row is
 * finished or the batch closed cleanly, 3 on a deadline or budget refusal (partial progress kept),
 * 2 when the reaper module lacks the identity-fenced remover or allocated-size probe.
 */
export function runCheckoutReapService(input: ReapServiceInput): ReapServiceResult {
	const module: ReaperModule = input.module ?? reaperModule;
	if (typeof module.planCheckoutReap !== "function" || typeof module.applyCheckoutReap !== "function"
		|| typeof module.allocatedCheckoutBytes !== "function" || typeof module.removeCheckout !== "function") {
		return { ok: false, code: "REAPER_MODULE_MISSING", message: "the reaper module lacks allocatedCheckoutBytes/removeCheckout", exitCode: 2, receipt: null, state: null };
	}
	const nowFn = input.nowFn ?? (() => Date.now());
	const t0 = input.now ?? nowFn();
	const idleDays = clampIdleDays(input.idleDays);
	const batchSize = clampBatch(input.batchSize);
	const budgetMs = input.budgetMs ?? REAP_RUN_BUDGET_MS_DEFAULT;
	const deadlineMs = input.deadlineMs ?? t0 + budgetMs;
	const reserveMs = input.reserveMs ?? REAP_RUN_RESERVE_MS_DEFAULT;
	const budgetBytes = input.budgetBytes ?? null;
	const runId = input.runId ?? randomUUID();
	const releaseId = input.releaseId ?? "worktree";
	const instanceId = input.instanceId ?? randomUUID();
	const statePath = input.statePath ?? reapStatePath(input.home, input.xdgStateHome);
	const archiveRoot = input.archiveRoot ?? reaperModule.checkoutArchiveRoot(input.home);
	const pidAlive = input.pidAlive ?? pidAliveDefault;
	const sizeProbe = input.size ?? ((path: string) => module.allocatedCheckoutBytes!(path));
	const stamps = input.stamps ?? readReaperOwnerStamps(input.home, input.xdgStateHome);
	const ownerProbe = input.probe ?? input.ownerState ?? module.makeDefaultOwnerState?.() ?? (() => "unknown" as OwnerState);

	const previous = readReapState(statePath);
	const listed = input.list();
	const startedAt = new Date(t0).toISOString();
	const emptyReceipt = (stopped: ReapReceipt["stopped"], exitCode: 0 | 3): ReapReceipt => ({
		schema_version: 1, kind: REAP_RECEIPT_KIND, run_id: runId, release_id: releaseId, instance_id: instanceId,
		started_at: startedAt, finished_at: new Date(nowFn()).toISOString(), duration_ms: Math.max(0, nowFn() - t0),
		scan_scope: { scope: "checkouts", checkouts: 0, deferred: 0, idle_days: idleDays, batch_size: batchSize, cursor: null },
		candidates: [], removed: [], kept: [], own_work_list: [], refusals: [], preserved_oids: [], archives: [], archive_bytes: 0,
		measured_bytes: 0, unmeasured_rows: 0, cursor: null, completed: [], pending: [], stopped, exit_code: exitCode,
		installed_services: input.installedServices ?? 0, row_errors: [],
	});
	if ("unavailable" in listed) {
		return { ok: false, code: "REAP_LIST_UNAVAILABLE", message: `checkout list unavailable: ${listed.unavailable}`, exitCode: 2,
			receipt: emptyReceipt("none", 0), state: previous };
	}

	const diffCache = new Map<string, CheckoutDiffInput>();
	const cachedDiff = (name: string): CheckoutDiffInput => {
		const hit = diffCache.get(name);
		if (hit !== undefined) return hit;
		const value = input.diff ? input.diff(name) : { available: false };
		diffCache.set(name, value);
		return value;
	};
	const plan = module.planCheckoutReap({
		now: t0, idleDays,
		list: () => listed,
		diff: cachedDiff,
		...(input.lastWriteMs === undefined ? {} : { lastWriteMs: input.lastWriteMs }),
		...(input.ownerState === undefined ? {} : { ownerState: input.ownerState }),
	});
	// Chief 32305 automatic-run safety gate: remove ONLY an empty checkout or one whose commits are all
	// on fresh main; every checkout with own work is listed for a verdict and never archived or removed.
	const removableRows: CheckoutPlanRow[] = [];
	const ownWorkRows: ReapOwnWorkRow[] = [];
	for (const row of plan.eligible) {
		const removable = !__testing.skipOwnWorkGate && row.diffEmpty === true && commitsOnMain(row);
		if (removable) { removableRows.push(row); continue; }
		const stamp = reaperStampForName(stamps.stamps, row.name);
		const rowDiff = row.dirty ? diffCache.get(row.name) : { available: true, empty: true };
		ownWorkRows.push({
			name: row.name, path: row.path, source: row.source, age_hours: row.idleHours ?? 0,
			lines_not_on_main: linesNotOnMain(row), diff_paths: rowDiff?.paths?.length ?? null,
			ticket: null, last_author_seat: stamp?.seat ?? null,
			owner_instance: stamp?.instance ?? null, owner_pid: stamp?.pid ?? null,
			reason: "own-work-list",
		});
	}
	const order = [...removableRows].sort((a, b) => (a.created ?? "").localeCompare(b.created ?? "") || a.name.localeCompare(b.name)).map((row) => row.name);
	const rowByName = new Map<string, CheckoutPlanRow>(removableRows.map((row) => [row.name, row]));

	const resuming = previous.run_id !== null && previous.order.length === order.length && previous.order.every((name, i) => name === order[i]);
	const priorCompleted = resuming ? previous.completed.filter((name) => order.includes(name)) : [];
	const done = new Set(priorCompleted);
	const pendingOrder = __testing.skipCursor ? order : order.filter((name) => !done.has(name));

	const completed = [...priorCompleted];
	const removed: string[] = [];
	const kept: ReapRefusal[] = ownWorkRows.map((row) => ({ name: row.name, reason: "own-work-list" }));
	const refusals: ReapRefusal[] = [];
	const rowErrors: ReapRefusal[] = [];
	const preservedOids = new Set<string>();
	const archives: string[] = [];
	let archiveBytes = 0;
	let measuredBytes = 0;
	let unmeasuredRows = 0;
	let cursor: string | null = completed.length > 0 ? completed[completed.length - 1]! : null;
	let stopped: ReapReceipt["stopped"] = "none";
	let attempted = 0;
	let exitCode: 0 | 3 = 0;

	const persistCursor = () => {
		writeReapState(statePath, {
			schema_version: 1, run_id: runId, order, completed: [...completed], last_completed: cursor,
			updated_at: new Date(nowFn()).toISOString(), receipt: null,
		});
	};

	for (const name of pendingOrder) {
		if (attempted >= batchSize) { stopped = "batch"; break; }
		if (nowFn() + reserveMs > deadlineMs) { stopped = "deadline"; break; }
		const row = rowByName.get(name);
		if (row === undefined) continue;

		let sized: AllocatedSize;
		try {
			sized = sizeProbe(row.path);
		} catch {
			sized = { bytes: null, measured: false };
		}
		if (sized.measured && sized.bytes !== null) measuredBytes += sized.bytes;
		else if (!__testing.coerceUnmeasuredToZero) unmeasuredRows += 1;

		if (input.keep?.(name) != null) {
			kept.push({ name, reason: input.keep(name)! });
			continue;
		}
		if (!__testing.ignoreBudget && budgetBytes !== null && archiveBytes + (sized.measured && sized.bytes !== null ? sized.bytes : 0) > budgetBytes) {
			stopped = "budget";
			break;
		}

		const stamp = reaperStampForName(stamps.stamps, name);
		const fence = ownerStampFence(stamp, row, nowFn(), pidAlive);
		if (fence.decision === "refuse") {
			refusals.push({ name, reason: fence.reason });
			kept.push({ name, reason: fence.reason });
			continue;
		}
		const nativeInstance = typeof row.id === "string" && row.id.trim() !== "" ? row.id : null;
		if (!__testing.skipFenceIdOnRemove && nativeInstance === null) {
			refusals.push({ name, reason: "native-instance-missing" });
			kept.push({ name, reason: "native-instance-missing" });
			continue;
		}
		const nativeGeneration = typeof row.touched === "string" && row.touched.trim() !== "" ? row.touched : null;
		if (nativeGeneration === null) {
			refusals.push({ name, reason: "native-generation-missing" });
			kept.push({ name, reason: "native-generation-missing" });
			continue;
		}

		let preserveResult: PreserveCheckoutResult | null = null;
		const wrappedPreserve = (target: CheckoutPlanRow): PreserveCheckoutResult => {
			const result = input.preserve
				? input.preserve(target)
				: preserveCheckout({
					name: target.name, checkoutPath: target.path, sourceRepo: target.source, archiveRoot, now: nowFn(),
					...(input.tmpRoot === undefined ? {} : { tmpRoot: input.tmpRoot }),
					...(input.authoritativeTip === undefined ? {} : { authoritativeTip: input.authoritativeTip }),
					...(input.baseCommit?.(target) === undefined ? {} : { baseCommit: input.baseCommit(target) }),
					...(input.freeBytes === undefined ? {} : { freeBytes: input.freeBytes }),
				});
			preserveResult = result;
			return result;
		};

		let probeOutcome: ProbeOutcome;
		try {
			probeOutcome = probeWithEnxio(stamp?.pid ?? null, () => ownerProbe(row), pidAlive);
		} catch (error) {
			if (__testing.abortRunOnRowError) throw error;
			rowErrors.push({ name, reason: `probe-error:${errorCodeOf(error)}` });
			refusals.push({ name, reason: `probe-error:${errorCodeOf(error)}` });
			continue;
		}
		if (probeOutcome.state === "enxio-live") {
			kept.push({ name, reason: "cwd-enxio-live" });
			refusals.push({ name, reason: "cwd-enxio-live" });
			continue;
		}
		if (probeOutcome.state === "live" || probeOutcome.state === "unknown") {
			const reason = probeOutcome.state === "live" ? "owner-live" : "owner-unknown";
			kept.push({ name, reason });
			refusals.push({ name, reason });
			continue;
		}
		const probeState: OwnerState = probeOutcome.state;

		let one: CheckoutApplyResult;
		try {
			one = module.applyCheckoutReap({
				now: nowFn(), idleDays, archiveRoot,
				...(input.tmpRoot === undefined ? {} : { tmpRoot: input.tmpRoot }),
				...(input.freeBytes === undefined ? {} : { freeBytes: input.freeBytes }),
				list: () => ({ rows: [row] }),
				...(input.diff === undefined ? {} : { diff: input.diff }),
				...(input.lastWriteMs === undefined ? {} : { lastWriteMs: input.lastWriteMs }),
				ownerState: () => probeState,
				preserve: wrappedPreserve,
				...(input.readback === undefined ? {} : { readback: input.readback }),
				rm: (target: string, rmFence?: RemoveFence): boolean | CheckoutRemoveResult => {
					const fenced: RemoveFence = {
						id: __testing.skipFenceIdOnRemove ? null : nativeInstance,
						touched: rmFence?.touched ?? nativeGeneration,
					};
					if (input.remove) return input.remove(target, fenced);
					const removeOutcome: typeof reaperModule.removeCheckoutOutcome | undefined = module.removeCheckoutOutcome;
					return removeOutcome ? removeOutcome(target, fenced) : module.removeCheckout!(target, fenced);
				},
				maxReaps: 1, sizeLimit: 1,
				...(input.authoritativeTip === undefined ? {} : { authoritativeTip: input.authoritativeTip }),
				...(input.baseCommit === undefined ? {} : { baseCommit: input.baseCommit }),
				...(input.log === undefined ? {} : { log: input.log }),
			});
		} catch (error) {
			if (__testing.abortRunOnRowError) throw error;
			rowErrors.push({ name, reason: `row-error:${errorCodeOf(error)}` });
			refusals.push({ name, reason: `row-error:${errorCodeOf(error)}` });
			continue;
		}
		attempted += 1;

		if (one.reaped.length > 0) {
			removed.push(name);
			if (one.archives[0] !== undefined) archives.push(one.archives[0]);
			const manifest = (preserveResult as PreserveCheckoutResult | null)?.manifest ?? null;
			for (const oid of preservedOidsOf(manifest)) preservedOids.add(oid);
			archiveBytes += manifestArchiveBytes(manifest, manifest === null ? (preserveResult as PreserveCheckoutResult | null)?.patchBytes ?? 0 : 0);
			completed.push(name);
			cursor = name;
			persistCursor();
		} else {
			const rowKept = one.kept[0];
			const refusal: ReapRefusal = rowKept === undefined
				? { name, reason: "not-reaped" }
				: { name: rowKept.name, reason: rowKept.reason,
					...(rowKept.path === undefined ? {} : { path: rowKept.path }),
					...(rowKept.errno === undefined ? {} : { errno: rowKept.errno }) };
			kept.push(refusal);
			refusals.push({ ...refusal });
		}
	}

	const candidateNames = [...order, ...ownWorkRows.map((row) => row.name)];
	const pending = candidateNames.filter((name) => !completed.includes(name) && !kept.some((row) => row.name === name));
	if (stopped === "none" && pending.length > 0) stopped = "batch";
	if (stopped === "deadline" || stopped === "budget") exitCode = 3;

	const receipt: ReapReceipt = {
		schema_version: 1, kind: REAP_RECEIPT_KIND, run_id: runId, release_id: releaseId, instance_id: instanceId,
		started_at: startedAt, finished_at: new Date(nowFn()).toISOString(), duration_ms: Math.max(0, nowFn() - t0),
		scan_scope: { scope: "checkouts", checkouts: candidateNames.length, deferred: pending.length, idle_days: idleDays, batch_size: batchSize, cursor },
		candidates: candidateNames, removed, kept, own_work_list: ownWorkRows, refusals, preserved_oids: [...preservedOids].sort(), archives,
		archive_bytes: archiveBytes, measured_bytes: measuredBytes, unmeasured_rows: unmeasuredRows,
		cursor, completed, pending, stopped, exit_code: exitCode,
		installed_services: input.installedServices ?? 0, row_errors: rowErrors,
	};
	const errors = validateReapReceipt(receipt);
	if (errors.length > 0) {
		return { ok: false, code: "REAP_RECEIPT_INVALID", message: errors.join("; "), exitCode: 1, receipt, state: null };
	}
	const state: ReapState = {
		schema_version: 1, run_id: runId, order, completed: [...completed], last_completed: cursor,
		updated_at: new Date(nowFn()).toISOString(), receipt,
	};
	writeReapState(statePath, state);
	if (exitCode === 3 && !__testing.skipAlarm) {
		const message = `checkout reaper stopped: ${stopped} (batch_size=${batchSize}, budget_bytes=${budgetBytes ?? "unbounded"}, cursor=${cursor ?? "none"}, removed=${removed.length}, pending=${pending.length})`;
		if (input.alarm) input.alarm(message);
		else process.stderr.write(`${message}\n`);
	}
	return {
		ok: exitCode === 0,
		code: exitCode === 3 ? (stopped === "deadline" ? "REAP_STOPPED_DEADLINE" : "REAP_STOPPED_BUDGET") : "OK",
		message: exitCode === 3 ? `checkout reap stopped on ${stopped}; partial progress retained at cursor ${cursor ?? "none"}` : "checkout reap completed",
		exitCode, receipt, state,
	};
}



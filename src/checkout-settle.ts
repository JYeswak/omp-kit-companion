import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { incarnationSync, isDead, probeIncarnationSync } from "./kitlib/proc.ts";
import { isValidCheckoutName } from "./ovnfs-checkouts.ts";

/**
 * OVNFS-EXITCLEAN1 (ompkit-4ssfue.4): the one callable settlement contract consumed by land,
 * pipeline, seat-job cancellation and the `checkout settle` CLI.
 *
 * Contract with OVNFS-OWNER1 (ompkit-4ssfue.1): schema-1 owner stamps/receipts under
 * `<state>/omp-kit/ovnfs-owner`; removal runs in-process under owner stamps and locks;
 * requires BOTH name and instance. Chief rule 32305: a checkout with own changes, commits,
 * private, unlanded, untracked, ignored, staged-only or unknown custody is NEVER archived or
 * removed at exit; it stays in custody with one named `own_work_list` entry (same shared
 * format as .3). Only a proven-clean checkout may be removed, and only by a dead/reused/
 * expired owner. This module owns no shutdown registration and never weakens a verify verdict.
 */

export type SettleResult = "landed" | "abandoned" | "handoff";
export type OwnerVerdict = "live" | "dead" | "expired" | "unknown";
export const SETTLE_SCHEMA_VERSION = 1;

export type CheckoutOwnerStamp = {
	schema_version?: number;
	instance: string;
	name: string;
	/** Native ovnfs checkout instance id bound at creation; settlement refuses without it. */
	ovnfs_instance?: string;
	seat?: string;
	session?: string | null;
	purpose?: string;
	pid?: number;
	process_start?: string | null;
	expires_at?: string;
	[field: string]: unknown;
};

export type CustodyFiles = {
	untracked: string[];
	ignored: string[];
	staged: string[];
	/** Checkout-private ref tips that are not reachable from fresh main. */
	private_oids: string[];
};

export type SettleCustody = {
	known: boolean;
	clean: boolean;
	diff_paths: string[];
	untracked: string[];
	ignored: string[];
	staged: string[];
	unlanded: string[];
	head: string | null;
	base: string | null;
	reachable: boolean | null;
	unknown_reason: string | null;
};

/** One retained-checkout entry in the shared `own_work_list` format (chief rule 32305 / .3). */
export type OwnWorkEntry = {
	name: string;
	path: string;
	source: string;
	age_hours: number;
	lines_not_on_main: number | null;
	diff_paths: number | null;
	ticket: string | null;
	last_author_seat: string | null;
	owner_instance: string | null;
	owner_pid: number | null;
	reason: "own-work-list";
};

export type SettleReceipt = {
	schema_version: 1;
	kind: "settle";
	at: string;
	instance: string;
	name: string;
	result: SettleResult;
	removed: boolean;
	archived: boolean;
	archive_dir: string | null;
	custody: SettleCustody | null;
	code: string;
	own_work_list: OwnWorkEntry[];
};

export type SettleDeps = {
	now?: () => number;
	ownerRoot?: string;
	readStamp?: (name: string) => CheckoutOwnerStamp | null;
	writeStamp?: (stamp: CheckoutOwnerStamp) => boolean;
	list?: () => { rows: Array<{ name: string; touched?: string | null; path?: string; source?: string; created?: string | null; id?: string | null }> } | { unavailable: string };
	/** ovnfs-visible diff. Unavailable fails custody closed. */
	diff?: (name: string) => { available: boolean; changes?: Array<{ path: string; status: string }> };
	/** Filesystem/Git inventory: untracked, ignored, staged-only and private refs. Null is unknown. */
	fileState?: (name: string) => CustodyFiles | null;
	privateCommits?: (name: string) => { head: string | null; base: string | null; branch?: string | null; wip?: string | null } | null;
	captureCustody?: (name: string, stamp: CheckoutOwnerStamp) => SettleCustody;
	freshMain?: () => string | null;
	isAncestor?: (oid: string, tip: string) => boolean;
	/** Kept for compatibility; own-work checkouts are never archived or removed (chief rule 32305). */
	preserve?: (name: string, stamp: CheckoutOwnerStamp, custody: SettleCustody) => { ok: boolean; archive_dir?: string; reason?: string };
	remove?: (name: string, fence: { instance: string; touched: string | null }) => boolean;
	exists?: (name: string, instance?: string | null) => boolean | NativePresence;
	/** Used only when ownerVerdict is absent. */
	ownerLive?: (stamp: CheckoutOwnerStamp) => boolean;
	ownerVerdict?: (stamp: CheckoutOwnerStamp, nowMs: number) => OwnerVerdict;
	respawnIntent?: (stamp: CheckoutOwnerStamp) => boolean;
	appendReceipt?: (receipt: SettleReceipt) => void;
};

export type SettleInput = {
	name: string;
	instance?: string | null;
	result: SettleResult;
	session?: string | null;
	targetSeat?: string | null;
	targetSession?: string | null;
	deps: SettleDeps;
};

export type NativePresence = "present" | "absent" | "unknown";

export type SettleOutcome =
	| { ok: true; code: "SETTLED" | "SETTLED_ALREADY" | "HANDED_OFF"; result: SettleResult; name: string; instance: string; removed: boolean; archived: boolean; archive_dir: string | null; custody: SettleCustody | null; own_work_list: OwnWorkEntry[] }
	| { ok: false; code: string; message: string; name?: string; instance?: string | null; removed: false; archived: boolean; archive_dir: string | null; custody: SettleCustody | null; own_work_list: OwnWorkEntry[]; attempted?: boolean; readback?: NativePresence };

const SETTLE_VALUES: readonly SettleResult[] = ["landed", "abandoned", "handoff"];

function nativePresence(value: unknown): NativePresence {
	if (value === true || value === "present") return "present";
	if (value === false || value === "absent") return "absent";
	return "unknown";
}

function refusal(code: string, message: string, extra: Partial<{ name: string; instance: string | null; archived: boolean; archive_dir: string | null; custody: SettleCustody | null; own_work_list: OwnWorkEntry[]; attempted: boolean; readback: NativePresence }> = {}): SettleOutcome {
	return { ok: false, code, message, removed: false, archived: extra.archived ?? false, archive_dir: extra.archive_dir ?? null, custody: extra.custody ?? null, own_work_list: extra.own_work_list ?? [], ...(extra.name === undefined ? {} : { name: extra.name }), ...(extra.instance === undefined ? {} : { instance: extra.instance }), ...(extra.attempted === undefined ? {} : { attempted: extra.attempted }), ...(extra.readback === undefined ? {} : { readback: extra.readback }) };
}

function ownWorkEntry(input: {
	name: string;
	stamp: CheckoutOwnerStamp;
	custody: SettleCustody | null;
	row: { path?: string; source?: string; created?: string | null } | null;
	ticket: string | null;
	nowMs: number;
}): OwnWorkEntry {
	const created = typeof input.row?.created === "string" ? Date.parse(input.row.created) : Number.NaN;
	const ageMs = Number.isFinite(created) ? Math.max(0, input.nowMs - created) : 0;
	return {
		name: input.name,
		path: input.row?.path ?? "",
		source: input.row?.source ?? "",
		age_hours: Math.round((ageMs / 3_600_000) * 100) / 100,
		lines_not_on_main: null,
		diff_paths: input.custody === null ? null : input.custody.diff_paths.length,
		ticket: input.ticket,
		last_author_seat: typeof input.stamp.seat === "string" ? input.stamp.seat : null,
		owner_instance: input.stamp.instance,
		owner_pid: typeof input.stamp.pid === "number" ? input.stamp.pid : null,
		reason: "own-work-list",
	};
}

export function checkoutOwnerStateRoot(input: { home: string; xdgStateHome?: string | undefined }): string {
	return join(input.xdgStateHome ?? join(input.home, ".local", "state"), "omp-kit", "ovnfs-owner");
}

export function stampFilePath(ownerRoot: string, instance: string): string {
	return join(ownerRoot, "stamps", `${instance}.json`);
}

export function parseOwnerStamp(value: unknown): CheckoutOwnerStamp | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	if (typeof record.instance !== "string" || record.instance === "") return null;
	if (typeof record.name !== "string" || !isValidCheckoutName(record.name)) return null;
	if (record.schema_version !== undefined && record.schema_version !== 1) return null;
	return { ...record, instance: record.instance, name: record.name } as CheckoutOwnerStamp;
}

function readJson(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return null;
	}
}

export function readOwnerStamp(ownerRoot: string, name: string): CheckoutOwnerStamp | null {
	const dir = join(ownerRoot, "stamps");
	if (!existsSync(dir)) return null;
	let found: CheckoutOwnerStamp | null = null;
	let entries: string[];
	try {
		entries = readdirSync(dir).filter((entry) => entry.endsWith(".json"));
	} catch {
		return null;
	}
	for (const entry of entries) {
		const stamp = parseOwnerStamp(readJson(join(dir, entry)));
		if (stamp === null || stamp.name !== name) continue;
		if (found !== null) return null;
		found = stamp;
	}
	return found;
}

export function writeOwnerStampFile(ownerRoot: string, stamp: CheckoutOwnerStamp): boolean {
	try {
		const path = stampFilePath(ownerRoot, stamp.instance);
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		writeFileSync(path, `${JSON.stringify(stamp, null, 2)}\n`, { mode: 0o600 });
		return true;
	} catch {
		return false;
	}
}

/** Only proven dead, reused or expired may proceed to removal; live and unreadable are retained. */
export function ownerVerdictOf(stamp: CheckoutOwnerStamp, nowMs: number): OwnerVerdict {
	const expires = typeof stamp.expires_at === "string" ? Date.parse(stamp.expires_at) : Number.NaN;
	const expired = Number.isFinite(expires) && expires <= nowMs;
	const pid = typeof stamp.pid === "number" && Number.isSafeInteger(stamp.pid) && stamp.pid > 1 ? stamp.pid : null;
	const start = typeof stamp.process_start === "string" && stamp.process_start.trim() !== "" ? stamp.process_start : null;
	if (pid === null) return expired ? "expired" : "unknown";
	if (start === null) {
		try {
			const inc = incarnationSync(pid);
			if (inc === null) return expired ? "expired" : "unknown";
			return "live";
		} catch {
			return "unknown";
		}
	}
	try {
		const probe = probeIncarnationSync({ pid, start });
		if (probe.state === "live") return "live";
		if (isDead(probe)) return "dead";
		return "unknown";
	} catch {
		return "unknown";
	}
}

function unknownCustody(reason: string): SettleCustody {
	return { known: false, clean: false, diff_paths: [], untracked: [], ignored: [], staged: [], unlanded: [], head: null, base: null, reachable: null, unknown_reason: reason };
}

function custodyFromDeps(name: string, deps: SettleDeps, stamp: CheckoutOwnerStamp): { custody: SettleCustody; problem: string | null } {
	if (deps.captureCustody !== undefined) return { custody: deps.captureCustody(name, stamp), problem: null };
	const diff = deps.diff?.(name);
	if (diff === undefined) return { custody: unknownCustody("diff-unavailable"), problem: "CUSTODY_UNKNOWN_RETAINED" };
	if (!diff.available) return { custody: unknownCustody("diff-unavailable"), problem: "CUSTODY_UNKNOWN_RETAINED" };
	const files = deps.fileState?.(name);
	if (files === undefined || files === null) return { custody: unknownCustody("file-state-unavailable"), problem: "CUSTODY_UNKNOWN_RETAINED" };
	const commits = deps.privateCommits?.(name);
	if (commits === undefined || commits === null) return { custody: unknownCustody("commit-state-unavailable"), problem: "CUSTODY_UNKNOWN_RETAINED" };
	const tip = deps.freshMain?.() ?? null;
	const head = commits.head;
	let reachable: boolean | null = null;
	const unlanded = [...files.private_oids];
	if (head !== null) {
		if (tip === null || deps.isAncestor === undefined) return { custody: unknownCustody("main-tip-unavailable"), problem: "CUSTODY_UNKNOWN_RETAINED" };
		reachable = head === tip || deps.isAncestor(head, tip);
		if (!reachable) unlanded.push(head);
	}
	const diffPaths = (diff.changes ?? []).map((change) => change.path).sort();
	const clean = diffPaths.length === 0 && files.untracked.length === 0 && files.ignored.length === 0
		&& files.staged.length === 0 && unlanded.length === 0 && (head === null || reachable === true);
	return {
		custody: { known: true, clean, diff_paths: diffPaths, untracked: [...files.untracked], ignored: [...files.ignored], staged: [...files.staged], unlanded, head, base: commits.base, reachable, unknown_reason: null },
		problem: null,
	};
}

function appendReceipt(deps: SettleDeps, receipt: SettleReceipt, now: number): void {
	try {
		deps.appendReceipt?.(receipt);
		if (deps.ownerRoot === undefined) return;
		const dir = join(deps.ownerRoot, "receipts");
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		writeFileSync(join(dir, `${receipt.instance}-${now}.json`), `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600 });
	} catch {
		/* receipts never turn a performed settlement into a failed one */
	}
}

/**
 * Settle one managed checkout instance. Both name AND instance are required. Removal is
 * admitted in-process only with a proven dead/reused/expired owner, and
 * only when custody is either clean or has a verified preservation. Unknown custody, missing
 * preservation, live owners, respawn intent and a different session retain the checkout.
 */
export function settleCheckout(input: SettleInput): SettleOutcome {
	const deps = input.deps;
	const now = (deps.now ?? Date.now)();
	const at = new Date(now).toISOString();
	const name = typeof input.name === "string" ? input.name : "";
	const instance = typeof input.instance === "string" ? input.instance.trim() : "";
	if (!isValidCheckoutName(name)) return refusal("INVALID_CHECKOUT_NAME", "settle requires a valid checkout name", { name });
	if (instance === "") return refusal("CHECKOUT_INSTANCE_REQUIRED", "settle requires both name and instance; ID-only or name-only settlement is refused", { name });
	if (!SETTLE_VALUES.includes(input.result)) return refusal("INVALID_SETTLE_RESULT", "result must be landed, abandoned or handoff", { name, instance });
	const stampRead = deps.readStamp?.(name) ?? (deps.ownerRoot === undefined ? null : readOwnerStamp(deps.ownerRoot, name));
	const stamp = parseOwnerStamp(stampRead);
	if (stamp === null) return refusal("OWNER_STAMP_MISSING", `no schema-1 owner stamp resolves ${name}`, { name, instance });
	if (stamp.name !== name || stamp.instance !== instance) return refusal("OWNER_STAMP_MISMATCH", `stamp names ${stamp.name}/${stamp.instance}, request names ${name}/${instance}`, { name, instance });
	const boundInstance = typeof stamp.ovnfs_instance === "string" ? stamp.ovnfs_instance.trim() : "";
	if (boundInstance === "") return refusal("OWNER_STAMP_NATIVE_INSTANCE_MISSING", `checkout ${name}/${instance} owner stamp has no bound native checkout instance; retained`, { name, instance });

	const listed = deps.list?.();
	if (listed !== undefined && "unavailable" in listed) return refusal("CHECKOUT_STATE_UNREADABLE", listed.unavailable, { name, instance });
	const row = listed?.rows.find((candidate) => candidate.name === name) ?? null;
	const presenceBefore = deps.exists === undefined ? "unknown" : nativePresence(deps.exists(name, boundInstance));
	if (row === null && presenceBefore === "absent") {
		const receipt: SettleReceipt = { schema_version: 1, kind: "settle", at, instance, name, result: input.result, removed: false, archived: false, archive_dir: null, custody: null, code: "SETTLED_ALREADY", own_work_list: [] };
		appendReceipt(deps, receipt, now);
		return { ok: true, code: "SETTLED_ALREADY", result: input.result, name, instance, removed: false, archived: false, archive_dir: null, custody: null, own_work_list: [] };
	}
	if (row === null) return refusal("CHECKOUT_STATE_UNREADABLE", `checkout ${name}/${instance} has no readable native listing row or presence proof; retained`, { name, instance });
	const nativeId = typeof row.id === "string" ? row.id.trim() : "";
	if (nativeId === "" || nativeId !== boundInstance) return refusal("CHECKOUT_NATIVE_INSTANCE_MISMATCH", `checkout ${name}/${instance} native instance ${JSON.stringify(nativeId || null)} does not match bound instance ${boundInstance}; retained`, { name, instance });
	const writeGeneration = typeof row.touched === "string" ? row.touched.trim() : "";
	if (writeGeneration === "") return refusal("CHECKOUT_GENERATION_UNPROVEN", `checkout ${name}/${instance} native write generation is missing; retained`, { name, instance });

	if (input.session && stamp.session && input.session !== stamp.session) {
		return refusal("CHECKOUT_DIFFERENT_SESSION", `checkout ${name}/${instance} belongs to session ${stamp.session}, not ${input.session}; it remains in custody`, { name, instance });
	}
	if (input.result === "handoff") {
		if (!input.targetSeat && !input.targetSession) return refusal("HANDOFF_TARGET_REQUIRED", "--result handoff needs --to-seat or --to-session", { name, instance });
		const next: CheckoutOwnerStamp = { ...stamp, ...(input.targetSeat ? { seat: input.targetSeat } : {}), ...(input.targetSession ? { session: input.targetSession } : {}), handed_off_at: at };
		const written = deps.writeStamp?.(next) ?? (deps.ownerRoot === undefined ? false : writeOwnerStampFile(deps.ownerRoot, next));
		if (!written) return refusal("HANDOFF_WRITE_FAILED", `could not persist the owner handoff for ${name}/${instance}`, { name, instance });
		// Handoff keeps its ownership transfer; own work still goes on the retained list, never archived or removed.
		const handoffCustody = custodyFromDeps(name, deps, stamp).custody;
		const handoffList = handoffCustody.known && handoffCustody.clean ? [] : [ownWorkEntry({ name, stamp, custody: handoffCustody.known ? handoffCustody : null, row: row as { path?: string; source?: string; created?: string | null } | null, ticket: typeof stamp.bead === "string" ? stamp.bead : (typeof stamp.ticket === "string" ? stamp.ticket : null), nowMs: now })];
		const receipt: SettleReceipt = { schema_version: 1, kind: "settle", at, instance, name, result: "handoff", removed: false, archived: false, archive_dir: null, custody: handoffCustody, code: "HANDED_OFF", own_work_list: handoffList };
		appendReceipt(deps, receipt, now);
		return { ok: true, code: "HANDED_OFF", result: "handoff", name, instance, removed: false, archived: false, archive_dir: null, custody: handoffCustody, own_work_list: handoffList };
	}

	if (deps.respawnIntent?.(stamp) === true) return refusal("CHECKOUT_RESPAWN_PENDING", `checkout ${name}/${instance} has a respawn intent; it remains in custody`, { name, instance });
	const verdict = deps.ownerVerdict?.(stamp, now) ?? (deps.ownerLive === undefined ? ownerVerdictOf(stamp, now) : deps.ownerLive(stamp) ? "live" : "dead");
	if (verdict === "live") return refusal("CHECKOUT_OWNER_ACTIVE", `checkout ${name}/${instance} still has a live owner; it remains in custody`, { name, instance });
	if (verdict === "unknown") return refusal("OWNER_STATE_UNPROVEN", `checkout ${name}/${instance} has an unproven owner (unreadable ps or a fresh lease); it remains in custody`, { name, instance });

	// Chief rule 32305: a checkout with own changes, commits, private, unlanded, untracked,
	// ignored, staged-only or unknown custody is never archived or removed by exit settlement.
	// It stays in place with one own_work_list entry; only a proven-clean checkout may remove.
	const measured = custodyFromDeps(name, deps, stamp);
	const custody = measured.custody;
	if (measured.problem !== null || !custody.known || !custody.clean) {
		const ownList = [ownWorkEntry({
			name, stamp, custody: custody.known ? custody : null,
			row: row as { path?: string; source?: string; created?: string | null } | null,
			ticket: typeof stamp.bead === "string" ? stamp.bead : (typeof stamp.ticket === "string" ? stamp.ticket : null),
			nowMs: now,
		})];
		const code = "OWN_WORK_RETAINED";
		const message = measured.problem !== null
			? `cannot prove custody for ${name}/${instance}; retained without archive or removal (own-work-list)`
			: !custody.known
				? `checkout ${name}/${instance} has unknown custody; retained without archive or removal (own-work-list)`
				: `checkout ${name}/${instance} has own work not on main (${custody.diff_paths.length} diff path(s), ${custody.unlanded.length} unlanded commit(s), ${custody.untracked.length} untracked, ${custody.ignored.length} ignored, ${custody.staged.length} staged-only); retained without archive or removal (own-work-list)`;
		const receipt: SettleReceipt = { schema_version: 1, kind: "settle", at, instance, name, result: input.result, removed: false, archived: false, archive_dir: null, custody, code, own_work_list: ownList };
		appendReceipt(deps, receipt, now);
		return refusal(code, message, { name, instance, custody, own_work_list: ownList });
	}

	let archived = false;
	let archiveDir: string | null = null;

	// I2 re-probe immediately before destructive dispatch: owner + touched fence + both predicates.
	const reverdict = deps.ownerVerdict?.(stamp, now) ?? (deps.ownerLive === undefined ? ownerVerdictOf(stamp, now) : deps.ownerLive(stamp) ? "live" : "dead");
	if (reverdict === "live" || reverdict === "unknown") return refusal(reverdict === "live" ? "CHECKOUT_OWNER_ACTIVE" : "OWNER_STATE_UNPROVEN", `owner state changed before removal of ${name}/${instance}; retained`, { name, instance, archived, archive_dir: archiveDir, custody });
	if (deps.remove === undefined) return refusal("REMOVE_UNAVAILABLE", "no in-process removal route was supplied; checkout retained", { name, instance, archived, archive_dir: archiveDir, custody });
	const removed = deps.remove(name, { instance: boundInstance, touched: writeGeneration });
	if (!removed) return refusal("REMOVE_REFUSED", `removal refused for ${name}/${instance} (fence or identity changed)`, { name, instance, archived, archive_dir: archiveDir, custody });
	const readback = deps.exists === undefined ? "unknown" : nativePresence(deps.exists(name, boundInstance));
	if (readback === "present") return refusal("REMOVAL_UNVERIFIED", `readback still finds ${name}/${boundInstance} after removal`, { name, instance, archived, archive_dir: archiveDir, custody, attempted: true, readback });
	if (readback !== "absent") return refusal("REMOVAL_UNVERIFIED", `native removal for ${name}/${boundInstance} was acknowledged but custody readback is unknown; no success receipt was written`, { name, instance, archived, archive_dir: archiveDir, custody, attempted: true, readback });

	const receipt: SettleReceipt = { schema_version: 1, kind: "settle", at, instance, name, result: input.result, removed: true, archived, archive_dir: archiveDir, custody, code: "SETTLED", own_work_list: [] };
	appendReceipt(deps, receipt, now);
	return { ok: true, code: "SETTLED", result: input.result, name, instance, removed: true, archived, archive_dir: archiveDir, custody, own_work_list: [] };
}

/** Read back the retained own-work list from settlement receipts: one entry per name+instance, latest receipt wins. */
export function listOwnWorkCheckouts(ownerRoot: string): OwnWorkEntry[] {
	const dir = join(ownerRoot, "receipts");
	if (!existsSync(dir)) return [];
	let entries: string[];
	try {
		entries = readdirSync(dir).filter((entry) => entry.endsWith(".json")).sort();
	} catch {
		return [];
	}
	const byKey = new Map<string, OwnWorkEntry>();
	for (const entry of entries) {
		const parsed = readJson(join(dir, entry)) as { name?: unknown; instance?: unknown; own_work_list?: unknown; removed?: unknown } | null;
		if (parsed === null || typeof parsed !== "object") continue;
		if (parsed.removed === true) {
			if (typeof parsed.name === "string" && typeof parsed.instance === "string") byKey.delete(`${parsed.name}\0${parsed.instance}`);
			continue;
		}
		if (!Array.isArray(parsed.own_work_list)) continue;
		for (const item of parsed.own_work_list) {
			if (typeof item !== "object" || item === null) continue;
			const row = item as Record<string, unknown>;
			if (row.reason !== "own-work-list" || typeof row.name !== "string" || typeof row.owner_instance !== "string") continue;
			byKey.set(`${row.name}\0${row.owner_instance}`, row as OwnWorkEntry);
		}
	}
	return [...byKey.values()];
}

/** Resolve an instance from the owner stamp by name and settle it; null when this name has no stamp. */
export function settleStampedName(input: { name: string; result: SettleResult; deps: SettleDeps; session?: string | null }): SettleOutcome | null {
	const deps = input.deps;
	const stamp = deps.readStamp?.(input.name) ?? (deps.ownerRoot === undefined ? null : readOwnerStamp(deps.ownerRoot, input.name));
	if (stamp === null) return null;
	return settleCheckout({ name: input.name, instance: stamp.instance, result: input.result, session: input.session ?? null, deps });
}

export type WipAncestry = { delete: boolean; reason: "NO_WIP" | "ANCESTOR" | "DIVERGENT_WIP" | "UNKNOWN_IDENTITY" };

/** Delete a WIP branch only when its old OID is an exact ancestor of fresh main, never by patch equivalence. */
export function wipAncestryCheck(input: { wipOid: string | null; freshMainOid: string | null; isAncestor: (oid: string, tip: string) => boolean }): WipAncestry {
	const { wipOid, freshMainOid, isAncestor } = input;
	if (wipOid === null || wipOid === "") return { delete: false, reason: "NO_WIP" };
	if (freshMainOid === null || freshMainOid === "" || !/^[0-9a-f]{4,64}$/i.test(wipOid) || !/^[0-9a-f]{4,64}$/i.test(freshMainOid)) return { delete: false, reason: "UNKNOWN_IDENTITY" };
	if (wipOid === freshMainOid) return { delete: true, reason: "ANCESTOR" };
	try {
		return isAncestor(wipOid, freshMainOid) ? { delete: true, reason: "ANCESTOR" } : { delete: false, reason: "DIVERGENT_WIP" };
	} catch {
		return { delete: false, reason: "UNKNOWN_IDENTITY" };
	}
}

/** Same-turn land retirement: exact WIP ancestry decides branch deletion, then settle the instance. */
export function settleAfterLand(input: {
	name: string;
	instance: string;
	result: { overall: "PUSHED" | "REFUSED"; commit: string | null };
	freshMain: string | null;
	wipOid: string | null;
	isAncestor: (oid: string, tip: string) => boolean;
	deleteBranch: (wipOid: string) => boolean;
	deps: SettleDeps;
}): { settled: SettleOutcome | null; branchDeleted: boolean; ancestry: WipAncestry } {
	const ancestry = wipAncestryCheck({ wipOid: input.wipOid, freshMainOid: input.freshMain, isAncestor: input.isAncestor });
	let branchDeleted = false;
	if (ancestry.delete && input.wipOid !== null) branchDeleted = input.deleteBranch(input.wipOid);
	const used = input.result.overall !== "PUSHED" ? "abandoned" : "landed";
	const settled = settleCheckout({ name: input.name, instance: input.instance, result: used, deps: input.deps });
	return { settled, branchDeleted, ancestry };
}

/** Seat-job cancellation carries both predicates; an ID-only cancel request never reaches removal. */
export function cancelSeatCheckout(input: { name: string | null; instance: string | null; deps: SettleDeps; session?: string | null; reason?: string }): SettleOutcome {
	if (typeof input.name !== "string" || input.name === "") return refusal("CHECKOUT_NAME_REQUIRED", "seat-job cancellation requires the checkout name");
	if (typeof input.instance !== "string" || input.instance.trim() === "") return refusal("CHECKOUT_INSTANCE_REQUIRED", "seat-job cancellation requires the checkout instance; ID-only cancellation is refused", { name: input.name, instance: input.instance });
	return settleCheckout({ name: input.name, instance: input.instance.trim(), result: "abandoned", session: input.session ?? null, deps: input.deps });
}

// ---- T2 pipeline client (in-process, exact name+instance) ----

export type PipelineBrokerOps = {
	create: (input: { name: string; purpose: string; revision?: string }) => Promise<{ instance: string; name: string }>;
	read: (pair: { name: string; instance: string }) => Promise<{ content: string }>;
	seal: (pair: { name: string; instance: string }) => Promise<{ snapshot: string }>;
	reopen: (pair: { name: string; instance: string; snapshot?: string }) => Promise<{ name: string; instance: string }>;
	cancel: (pair: { name: string; instance: string }) => Promise<{ removed: boolean }>;
};

export type PipelineClientOutcome<T> = { ok: true; value: T } | { ok: false; code: "CHECKOUT_INSTANCE_REQUIRED" | "CLIENT_TIMEOUT" | "OP_FAILED"; message: string };

export type PipelineCheckoutClient = {
	create(input: { name: string; purpose: string; revision?: string }): Promise<PipelineClientOutcome<{ instance: string; name: string }>>;
	read(pair: { name: string; instance: string }): Promise<PipelineClientOutcome<{ content: string }>>;
	seal(pair: { name: string; instance: string }): Promise<PipelineClientOutcome<{ snapshot: string }>>;
	reopen(pair: { name: string; instance: string; snapshot?: string }): Promise<PipelineClientOutcome<{ name: string; instance: string }>>;
	cancel(pair: { name: string; instance: string }): Promise<PipelineClientOutcome<{ removed: boolean }>>;
};

export { productionSettleDeps } from "./checkout-settle-broker.ts";

function timedOp<T>(timeoutMs: number, call: () => Promise<T>): Promise<PipelineClientOutcome<T>> {
	const timeout = Promise.withResolvers<never>();
	const timer = setTimeout(() => timeout.reject(new Error("CLIENT_TIMEOUT")), timeoutMs);
	return Promise.race([call(), timeout.promise]).then(
		(value): PipelineClientOutcome<T> => ({ ok: true, value }),
		(error): PipelineClientOutcome<T> => {
			const message = error instanceof Error ? error.message : String(error);
			return message === "CLIENT_TIMEOUT"
				? { ok: false, code: "CLIENT_TIMEOUT", message: `pipeline checkout call exceeded ${timeoutMs} ms` }
				: { ok: false, code: "OP_FAILED", message };
		},
	).finally(() => { clearTimeout(timer); });
}

export function createPipelineCheckoutClient(deps: { ops: PipelineBrokerOps; timeoutMs?: number }): PipelineCheckoutClient {
	const timeoutMs = deps.timeoutMs ?? 15_000;
	function guarded<T>(pair: { name?: string; instance?: string }, call: () => Promise<T>): Promise<PipelineClientOutcome<T>> {
		if (typeof pair.instance !== "string" || pair.instance.trim() === "") return Promise.resolve({ ok: false, code: "CHECKOUT_INSTANCE_REQUIRED", message: "pipeline checkout calls require both name and instance" });
		return timedOp(timeoutMs, call);
	}
	return {
		async create(input: { name: string; purpose: string; revision?: string }): Promise<PipelineClientOutcome<{ instance: string; name: string }>> {
			if (typeof input.name !== "string" || input.name === "") return { ok: false, code: "CHECKOUT_INSTANCE_REQUIRED", message: "create requires a checkout name" };
			const result = await timedOp(timeoutMs, () => deps.ops.create(input));
			if (!result.ok) return result;
			if (typeof result.value?.instance !== "string" || result.value.instance === "") return { ok: false, code: "OP_FAILED", message: "pipeline create returned no instance" };
			return { ok: true, value: { instance: result.value.instance, name: result.value.name ?? input.name } };
		},
		read: (pair: { name: string; instance: string }) => guarded(pair, () => deps.ops.read({ name: pair.name, instance: pair.instance })),
		seal: (pair: { name: string; instance: string }) => guarded(pair, () => deps.ops.seal({ name: pair.name, instance: pair.instance })),
		reopen: (pair: { name: string; instance: string; snapshot?: string }) => guarded(pair, () => deps.ops.reopen({ name: pair.name, instance: pair.instance, snapshot: pair.snapshot })),
		cancel: (pair: { name: string; instance: string }) => guarded(pair, () => deps.ops.cancel({ name: pair.name, instance: pair.instance })),
	};
}

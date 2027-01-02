import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { OVNFS_NAME_PATTERN } from "./ovnfs-checkouts.ts";

/** OVNFS-OWNER1 (ompkit-4ssfue.1): stamped checkout creation, receipt identity ledger and the per-seat cap. */
export const CHECKOUT_OWNER_CAP = 8;
export const CHECKOUT_OWNER_SCHEMA_VERSION = 1;
export const OWNER_PURPOSES = ["build", "repro", "reanchor", "land", "review", "verify"] as const;
export const OWNER_BEAD_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const OWNER_REV_PATTERN = /^[0-9a-f]{4,64}$/i;
export const OWNER_SEAT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;
export const OWNER_SESSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;
const LEASE_PATTERN = /^([0-9]{1,5})([smhd])$/;
const RECEIPT_PATTERN = /^co_[0-9a-f]{32}$/;
const INSTANCE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LEASE_UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
export const OWNER_DEFAULT_LEASE_MS = 8 * 3_600_000;
export const OWNER_MIN_LEASE_MS = 60_000;
export const OWNER_MAX_LEASE_MS = 72 * 3_600_000;
const MAX_LEDGER_BYTES = 8 * 1024 * 1024;

export type CheckoutPurpose = (typeof OWNER_PURPOSES)[number];
export type CheckoutOwnerStampV1 = {
	schema_version: 1;
	instance: string;
	name: string;
	source: string;
	base: string | null;
	seat: string;
	session: string | null;
	pid: number;
	process_start: string;
	bead: string;
	purpose: CheckoutPurpose;
	created_at: string;
	expires_at: string;
	expected_end: string;
	/** Native ovnfs checkout instance id bound at creation; required to settle custody. */
	ovnfs_instance?: string;
};
export type CheckoutOwnerReceipt = {
	schema_version: 1;
	receipt: string;
	instance: string;
	name: string;
	seat: string;
	bead: string;
	purpose: CheckoutPurpose;
	action: "created" | "refused" | "reconciled";
	at: string;
	code: string | null;
};
export type StampEntry = { instance: string; name: string; created_at: string; expires_at: string; stamp: CheckoutOwnerStampV1 };
export type StampsRead = { stamps: CheckoutOwnerStampV1[]; invalid: string[] };

/** A lease is a whole number with a unit, bounded so a stamp cannot outlive the owner's retention review. */
export function parseLeaseMs(text: string | undefined): { ok: true; ms: number } | { ok: false; code: string; message: string } {
	if (text === undefined || text === "") return { ok: true, ms: OWNER_DEFAULT_LEASE_MS };
	const match = LEASE_PATTERN.exec(text);
	if (!match) return { ok: false, code: "INVALID_LEASE", message: "--lease must be a positive whole number with s, m, h or d (for example 8h)" };
	const ms = Number(match[1]) * (LEASE_UNIT_MS[match[2]!] ?? 0);
	if (!Number.isSafeInteger(ms) || ms < OWNER_MIN_LEASE_MS || ms > OWNER_MAX_LEASE_MS)
		return { ok: false, code: "LEASE_BUDGET", message: "--lease must be between 1 minute and 72 hours" };
	return { ok: true, ms };
}

export function isCheckoutPurpose(value: unknown): value is CheckoutPurpose {
	return typeof value === "string" && (OWNER_PURPOSES as readonly string[]).includes(value);
}

export function isValidOwnerStampName(name: string): boolean {
	return OVNFS_NAME_PATTERN.test(name);
}

export function validateOwnerStamp(value: unknown): string[] {
	const errors: string[] = [];
	if (value === null || typeof value !== "object" || Array.isArray(value)) return ["stamp must be an object"];
	const stamp = value as Record<string, unknown>;
	if (stamp.schema_version !== CHECKOUT_OWNER_SCHEMA_VERSION) errors.push("schema_version must be 1");
	if (typeof stamp.instance !== "string" || !INSTANCE_PATTERN.test(stamp.instance)) errors.push("instance must be a lowercase UUID");
	if (stamp.ovnfs_instance !== undefined && (typeof stamp.ovnfs_instance !== "string" || stamp.ovnfs_instance.length === 0)) errors.push("ovnfs_instance must be a nonempty native checkout instance id when present");
	if (typeof stamp.name !== "string" || !isValidOwnerStampName(stamp.name)) errors.push("name must be a valid ovnfs checkout name");
	if (typeof stamp.source !== "string" || !isAbsolute(stamp.source) || resolve(stamp.source) !== stamp.source) errors.push("source must be an absolute normalized path");
	if (stamp.base !== null && (typeof stamp.base !== "string" || !OWNER_REV_PATTERN.test(stamp.base))) errors.push("base must be null or a commit SHA");
	if (typeof stamp.seat !== "string" || !OWNER_SEAT_PATTERN.test(stamp.seat)) errors.push("seat must be a stable enrolled seat identity");
	if (stamp.session !== null && (typeof stamp.session !== "string" || !OWNER_SESSION_PATTERN.test(stamp.session))) errors.push("session must be null or a session id");
	if (typeof stamp.pid !== "number" || !Number.isSafeInteger(stamp.pid) || stamp.pid <= 1) errors.push("pid must be a positive process id above 1");
	if (typeof stamp.process_start !== "string" || stamp.process_start.trim() === "") errors.push("process_start must be a nonempty process birth time");
	if (typeof stamp.bead !== "string" || !OWNER_BEAD_PATTERN.test(stamp.bead)) errors.push("bead must be a valid bead id");
	if (!isCheckoutPurpose(stamp.purpose)) errors.push(`purpose must be one of ${OWNER_PURPOSES.join("|")}`);
	for (const field of ["created_at", "expires_at", "expected_end"] as const) {
		if (typeof stamp[field] !== "string" || !Number.isFinite(Date.parse(stamp[field] as string))) errors.push(`${field} must be an ISO timestamp`);
	}
	if (errors.length === 0) {
		const created = Date.parse(stamp.created_at as string), expires = Date.parse(stamp.expires_at as string), expected = Date.parse(stamp.expected_end as string);
		if (expires <= created) errors.push("expires_at must be after created_at");
		if (expected < created) errors.push("expected_end must not precede created_at");
	}
	return errors;
}

export function validateOwnerReceipt(value: unknown): string[] {
	const errors: string[] = [];
	if (value === null || typeof value !== "object" || Array.isArray(value)) return ["receipt must be an object"];
	const receipt = value as Record<string, unknown>;
	if (receipt.schema_version !== CHECKOUT_OWNER_SCHEMA_VERSION) errors.push("schema_version must be 1");
	if (typeof receipt.receipt !== "string" || !RECEIPT_PATTERN.test(receipt.receipt)) errors.push("receipt must be co_ plus 32 lowercase hex digits");
	if (typeof receipt.instance !== "string" || !INSTANCE_PATTERN.test(receipt.instance)) errors.push("instance must be a lowercase UUID");
	if (typeof receipt.name !== "string" || !isValidOwnerStampName(receipt.name)) errors.push("name must be a valid ovnfs checkout name");
	if (typeof receipt.seat !== "string" || !OWNER_SEAT_PATTERN.test(receipt.seat)) errors.push("seat must be a stable enrolled seat identity");
	if (typeof receipt.bead !== "string" || !OWNER_BEAD_PATTERN.test(receipt.bead)) errors.push("bead must be a valid bead id");
	if (!isCheckoutPurpose(receipt.purpose)) errors.push("purpose must be a known purpose");
	if (!["created", "refused", "reconciled"].includes(String(receipt.action))) errors.push("action must be created, refused or reconciled");
	if (typeof receipt.at !== "string" || !Number.isFinite(Date.parse(receipt.at))) errors.push("at must be an ISO timestamp");
	if (receipt.code !== null && (typeof receipt.code !== "string" || receipt.code.length === 0 || receipt.code.length > 64)) errors.push("code must be null or a short code");
	return errors;
}

function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical);
	if (value !== null && typeof value === "object") {
		return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, canonical(v)]));
	}
	return value;
}

/** Stable receipt identity: the same instance at the same creation instant has one ledger identity. */
export function checkoutReceiptId(instance: string, at: string): string {
	return `co_${createHash("sha256").update(`${instance}\0${at}`, "utf8").digest("hex").slice(0, 32)}`;
}

export function ownerStateDir(options: { home: string; xdgStateHome?: string }): string {
	const home = options.home;
	if (!isAbsolute(home) || resolve(home) !== home) throw new Error("owner state needs an absolute normalized HOME");
	const xdg = options.xdgStateHome;
	if (xdg === undefined || xdg === "") return join(home, ".local", "state");
	if (!isAbsolute(xdg) || resolve(xdg) !== xdg) throw new Error("XDG_STATE_HOME must be absolute and normalized when set");
	return xdg;
}

export function checkoutOwnerRoot(options: { home: string; xdgStateHome?: string }): string {
	return join(ownerStateDir(options), "omp-kit", "ovnfs-owner");
}

export function ownerStampsDir(root: string): string {
	return join(root, "stamps");
}

export function ownerLedgerPath(root: string): string {
	return join(root, "receipts.jsonl");
}

export function ownerStampPath(root: string, instance: string): string {
	return join(ownerStampsDir(root), `${instance}.json`);
}

export function ownerLockStateDir(root: string): string {
	// root = <state>/omp-kit/ovnfs-owner; locks live in the same omp-kit state namespace.
	return dirname(root);
}

function fsyncDirectory(path: string): void {
	let fd: number | null = null;
	try {
		fd = openSync(path, "r");
		fsyncSync(fd);
	} catch {
		// Directory fsync is not available on every filesystem; the rename still ordered the file.
	} finally {
		if (fd !== null) closeSync(fd);
	}
}

/** Atomic, fsynced schema-1 stamp: temp file in the same dir, rename, then the directory fsync. */
export function writeOwnerStamp(root: string, stamp: CheckoutOwnerStampV1): void {
	const errors = validateOwnerStamp(stamp);
	if (errors.length) throw new Error(`invalid owner stamp: ${errors.join("; ")}`);
	const dir = ownerStampsDir(root);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const target = ownerStampPath(root, stamp.instance);
	const temp = join(dir, `.${stamp.instance}.${randomUUID()}.tmp`);
	const bytes = `${JSON.stringify(canonical(stamp), null, 2)}\n`;
	const fd = openSync(temp, "w", 0o600);
	try {
		writeSync(fd, bytes);
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
	renameSync(temp, target);
	fsyncDirectory(dir);
}

export function readOwnerStamps(root: string): StampsRead {
	const dir = ownerStampsDir(root);
	let names: string[];
	try {
		names = readdirSync(dir).filter((name) => name.endsWith(".json") && !name.startsWith("."));
	} catch {
		return { stamps: [], invalid: [] };
	}
	const stamps: CheckoutOwnerStampV1[] = [];
	const invalid: string[] = [];
	for (const name of names.sort()) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(readFileSync(join(dir, name), "utf8"));
		} catch {
			invalid.push(name);
			continue;
		}
		const errors = validateOwnerStamp(parsed);
		if (errors.length || (parsed as CheckoutOwnerStampV1).instance !== name.slice(0, -5)) {
			invalid.push(name);
			continue;
		}
		stamps.push(parsed as CheckoutOwnerStampV1);
	}
	return { stamps, invalid };
}

export function sortOldestFirst(stamps: readonly CheckoutOwnerStampV1[]): CheckoutOwnerStampV1[] {
	return [...stamps].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.name.localeCompare(b.name) || a.instance.localeCompare(b.instance));
}

/** Active means the stamp's checkout is still present in the managed store (occupied). */
export function activeStampsForSeat(stamps: readonly CheckoutOwnerStampV1[], seat: string, occupied?: ReadonlySet<string>): CheckoutOwnerStampV1[] {
	return sortOldestFirst(stamps.filter((stamp) => stamp.seat === seat && (occupied === undefined || occupied.has(stamp.name))));
}

export function staleStampsForSeat(stamps: readonly CheckoutOwnerStampV1[], seat: string, occupied: ReadonlySet<string>): CheckoutOwnerStampV1[] {
	return sortOldestFirst(stamps.filter((stamp) => stamp.seat === seat && !occupied.has(stamp.name)));
}

/** Named remedy for a stale stamp whose checkout is gone: remove only that stamp file, never a live checkout. */
export function staleStampRemedyArgv(root: string, stamp: Pick<CheckoutOwnerStampV1, "instance">): string[] {
	return ["rm", "-f", ownerStampPath(root, stamp.instance)];
}

export function pruneStaleOwnerStamps(root: string, occupied: ReadonlySet<string>, seat?: string): CheckoutOwnerStampV1[] {
	const stale = sortOldestFirst(readOwnerStamps(root).stamps.filter((stamp) => (seat === undefined || stamp.seat === seat) && !occupied.has(stamp.name)));
	const removed: CheckoutOwnerStampV1[] = [];
	for (const stamp of stale) {
		try {
			unlinkSync(ownerStampPath(root, stamp.instance));
			removed.push(stamp);
		} catch { /* already gone or unreadable: the next read classifies it */ }
	}
	return removed;
}

/** The refusal names an existing cleanup command; the oldest instance is the first admitted, still active stamp. */
export function checkoutSettleArgv(name: string): string[] {
	return ["ovnfs", "rm", name];
}

export function ownerStampForName(stamps: readonly CheckoutOwnerStampV1[], name: string): CheckoutOwnerStampV1 | null {
	return stamps.find((stamp) => stamp.name === name) ?? null;
}

export function readOwnerReceipts(root: string): { receipts: CheckoutOwnerReceipt[]; invalid: string[] } {
	let text: string;
	try {
		text = readFileSync(ownerLedgerPath(root), "utf8");
	} catch {
		return { receipts: [], invalid: [] };
	}
	if (Buffer.byteLength(text) > MAX_LEDGER_BYTES) return { receipts: [], invalid: ["ledger-too-large"] };
	const receipts: CheckoutOwnerReceipt[] = [];
	const invalid: string[] = [];
	const seen = new Set<string>();
	for (const [index, line] of text.split("\n").entries()) {
		if (line.trim() === "") continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			invalid.push(`line-${index + 1}`);
			continue;
		}
		const errors = validateOwnerReceipt(parsed);
		if (errors.length) {
			invalid.push(`line-${index + 1}`);
			continue;
		}
		const receipt = parsed as CheckoutOwnerReceipt;
		if (seen.has(receipt.receipt)) {
			invalid.push(`duplicate-${receipt.receipt}`);
			continue;
		}
		seen.add(receipt.receipt);
		receipts.push(receipt);
	}
	return { receipts, invalid };
}

/** Append one receipt identity; a replayed identity refuses rather than recording a second outcome. */
export function appendOwnerReceipt(root: string, receipt: CheckoutOwnerReceipt): { ok: true } | { ok: false; code: string; message: string } {
	const errors = validateOwnerReceipt(receipt);
	if (errors.length) return { ok: false, code: "INVALID_RECEIPT", message: errors.join("; ") };
	const existing = readOwnerReceipts(root);
	if (existing.invalid.length) return { ok: false, code: "LEDGER_UNREADABLE", message: `receipt ledger has invalid rows: ${existing.invalid.slice(0, 4).join(", ")}` };
	if (existing.receipts.some((row) => row.receipt === receipt.receipt))
		return { ok: false, code: "DUPLICATE_RECEIPT", message: `receipt ${receipt.receipt} is already recorded` };
	mkdirSync(root, { recursive: true, mode: 0o700 });
	const path = ownerLedgerPath(root);
	try {
		appendFileSync(path, `${JSON.stringify(canonical(receipt))}\n`, { encoding: "utf8", mode: 0o600 });
		const fd = openSync(path, "r");
		try { fsyncSync(fd); } finally { closeSync(fd); }
		return { ok: true };
	} catch (error) {
		return { ok: false, code: "LEDGER_WRITE_FAILED", message: error instanceof Error ? error.message.slice(0, 200) : "could not append the receipt ledger" };
	}
}

export function ownerNameFor(bead: string, requested: string | null | undefined, suffix: string): string {
	if (requested !== undefined && requested !== null && requested !== "") return requested;
	const cleanSuffix = suffix.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || "0";
	const prefix = `co-${bead.toLowerCase().replace(/[^a-z0-9._-]/g, "-")}`.slice(0, 64 - cleanSuffix.length - 1).replace(/[-._]+$/, "");
	return `${prefix}-${cleanSuffix}`;
}

export function instanceId(): string {
	return randomUUID();
}

export function nameSuffix(): string {
	return randomUUID().slice(0, 8);
}

export function isoAt(ms: number): string {
	return new Date(ms).toISOString();
}

export function buildOwnerStamp(input: {
	instance: string; name: string; source: string; base: string | null; seat: string; session: string | null;
	pid: number; process_start: string; bead: string; purpose: CheckoutPurpose; nowMs: number; leaseMs: number;
}): CheckoutOwnerStampV1 {
	const created_at = isoAt(input.nowMs);
	const expires_at = isoAt(input.nowMs + input.leaseMs);
	return {
		schema_version: 1, instance: input.instance, name: input.name, source: input.source, base: input.base,
		seat: input.seat, session: input.session, pid: input.pid, process_start: input.process_start,
		bead: input.bead, purpose: input.purpose, created_at, expires_at, expected_end: expires_at,
	};
}

/** A named refusal carried by both the broker and the typed CLI without a second error shape. */
export type OwnerRefusal = {
	ok: false;
	code: "CHECKOUT_CAP" | "CHECKOUT_UNSTAMPED" | "CHECKOUT_CREATE_FAILED" | "CHECKOUT_STAMP_FAILED"
		| "CHECKOUT_RECONCILE_REQUIRED" | "CHECKOUT_LEDGER_FAILED" | "CHECKOUT_NOT_ENROLLED" | "CHECKOUT_STATE_UNREADABLE"
		| "CHECKOUT_OWNER_INVALID" | "CHECKOUT_LOCK_UNAVAILABLE";
	message: string;
	remediation: string;
	rc: 1 | 2 | 10;
	data?: Record<string, unknown>;
};
export type OwnerCreateOk = {
	ok: true;
	stamp: CheckoutOwnerStampV1;
	receipt: CheckoutOwnerReceipt;
	stamp_path: string;
	instance: string;
	name: string;
	settle_argv: string[];
};
export type OwnerCreateResult = OwnerCreateOk | OwnerRefusal;

export function ownerStampExists(root: string, instance: string): boolean {
	return existsSync(ownerStampPath(root, instance));
}

export function ensureOwnerDirectory(path: string): void {
	mkdirSync(path, { recursive: true, mode: 0o700 });
}

export function ownerRefusal(
	code: OwnerRefusal["code"], message: string, remediation: string, rc: 1 | 2 | 10, data?: Record<string, unknown>,
): OwnerRefusal {
	return { ok: false, code, message, remediation, rc, ...(data === undefined ? {} : { data }) };
}

export function writeFileMode(path: string, content: string, mode: number): void {
	writeFileSync(path, content, { encoding: "utf8", mode });
}

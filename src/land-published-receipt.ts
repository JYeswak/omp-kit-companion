import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { privateLock, PrivateLockError, tryPrivateLock, type PrivateLock } from "./kitlib/lock.ts";
import { runSync } from "./kitlib/run.ts";

function git(repo: string, args: string[]): { code: number | null; out: string } {
	const result = runSync(["git", "-C", repo, ...args], { deadline_s: 30, max_output_bytes: 1 << 20 });
	return { code: result.rc, out: new TextDecoder().decode(result.stdout) };
}

/** LOCKAFTERPUSH1 (ompkit-x9msas.117): same-lifecycle publication receipt + remote-proof/resume handling.
 * Reuses the existing `<git-dir>/omp-kit/land-tip-events.jsonl` journal (no alternate ledger).
 * Intent/receipt rows are producer-compatible with the existing telemetry consumer
 * (`scripts/lifecycle-check.ts` requires version 1, a string `event`, a finite numeric
 * `elapsed_ms`): they are version-1 rows with type-separated event names, so they are never
 * counted as PUBLISHED and never double-counted. */

export const LAND_TIP_EVENTS_FILE = "land-tip-events.jsonl";
export const TRANSPORT_INTENT_EVENT = "TRANSPORT_INTENT";
export const PUBLISHED_RECEIPT_EVENT = "PUBLISHED_RECEIPT";
/** The canonical publication ref the handler side of the resume matches on. The publisher
 * authority stays `LAND_PUBLICATION_REF` in `src/land.ts` (foreign bead, untouched here); the
 * values must agree, and the suite enforces it behaviorally — land writes receipts with its
 * ref while the handler resumes with this one, so any divergence breaks the crash-cut test. */
export const LAND_PUBLICATION_REF = "refs/heads/main";
export const MAX_JOURNAL_BYTES = 1 << 20;
export const MAX_JOURNAL_LINES = 20000;
/** One record stays far below the total: rows are a few hundred bytes, so 64 KiB refuses an
 * anomalous row without parsing it while never touching legitimate traffic. */
export const MAX_ROW_BYTES = 64 * 1024;
/** Telemetry rows are admitted only while room for a maximum-size safety row remains, so terminal
 * traffic can never fill the journal to the point where a live intent or receipt is starved. */
export const SAFETY_RESERVE_BYTES = MAX_ROW_BYTES + 1;
export const SAFETY_RESERVE_LINES = 64;
/** Rotation exists to compact a journal that crossed the reader cap, so its own read bound is
 * larger while every structural check (row cap, trailing newline, JSON, version) is identical. */
const JOURNAL_RECOVERY_MAX_BYTES = 16 * MAX_JOURNAL_BYTES;
const JOURNAL_RECOVERY_MAX_LINES = 200_000;
export const JOURNAL_LOCK_NAMESPACE = "land-journal";
const JOURNAL_LOCK_WAIT_MS = 500;
const JOURNAL_LOCK_RETRY_MS = 5;

export type LandTipEvent = {
	event: "PUBLISHED" | "NOT_TIP" | "TIP_MOVED_DURING_GATE";
	candidate: string;
	base: string;
	parent?: string;
	mode?: "exact-parent" | "patch";
	elapsed_ms: number;
	timing_ms?: unknown;
	transport_ms?: { push: number; hosted_verify: number };
};

export type LandPublishedReceipt = {
	version: 1;
	event: typeof PUBLISHED_RECEIPT_EVENT;
	at: string;
	candidate: string;
	pushed_sha: string;
	base: string;
	publication_ref: string;
	mode: "exact-parent" | "patch";
	elapsed_ms: number;
	beads: string[];
};

export type LandTransportIntent = {
	version: 1;
	event: typeof TRANSPORT_INTENT_EVENT;
	at: string;
	candidate: string;
	base: string;
	publication_ref: string;
	mode: "exact-parent" | "patch";
	elapsed_ms: number;
	/** The originating attempt this row binds (set only on the transport-boundary row the
	 * publisher writes from beforePush with the exact materialized bytes; absent on the
	 * pre-transport gate row, which names its own attempt as candidate). Lets a retry that
	 * names the original candidate resolve what the boundary actually attempted instead of
	 * inferring absence from the original identity. */
	attempt?: string;
};

export function tipEventsPath(repo: string): string | null {
	const dir = git(repo, ["rev-parse", "--absolute-git-dir"]);
	if (dir.code !== 0) return null;
	return join(resolve(repo, dir.out.trim()), "omp-kit", LAND_TIP_EVENTS_FILE);
}

type JournalLimits = { maxBytes: number; maxLines: number };
const READER_LIMITS: JournalLimits = { maxBytes: MAX_JOURNAL_BYTES, maxLines: MAX_JOURNAL_LINES };
const RECOVERY_LIMITS: JournalLimits = { maxBytes: JOURNAL_RECOVERY_MAX_BYTES, maxLines: JOURNAL_RECOVERY_MAX_LINES };
const TERMINAL_EVENTS = new Set(["NOT_TIP", "PUBLISHED", "TIP_MOVED_DURING_GATE"]);
const SAFETY_EVENTS = new Set([TRANSPORT_INTENT_EVENT, PUBLISHED_RECEIPT_EVENT]);

/** Kernel lock resource for one journal file: cross-process exclusion by flock, keyed by the
 * canonical journal path, with no takeover by age or pid. */
export function journalLockResource(path: string): { namespace: string; path: string } {
	return { namespace: JOURNAL_LOCK_NAMESPACE, path };
}

function acquireJournalLockSync(path: string): PrivateLock | null {
	const deadline = Date.now() + JOURNAL_LOCK_WAIT_MS;
	for (;;) {
		const lock = tryPrivateLock(journalLockResource(path));
		if (lock !== null) return lock;
		if (Date.now() >= deadline) return null;
		Bun.sleepSync(JOURNAL_LOCK_RETRY_MS);
	}
}

export type JournalInspectFailure = "missing" | "unreadable" | "truncated" | "oversized-journal" | "oversized-row" | "unknown-version" | "corrupt";

type JournalInspection =
	| { ok: true; raw: string; rawBytes: Buffer; lines: unknown[]; records: Array<{ line: string; row: unknown }>; byteLength: number; codeUnits: number; splitLength: number }
	| { ok: false; reason: JournalInspectFailure };

/** The shared fail-closed parser: a stat size pre-check keeps the bound a real memory bound, and
 * a per-row byte cap keeps any single record bounded no matter what the total holds. Truncation
 * (a missing trailing newline), corrupt JSON and unknown versions refuse typed; every remaining
 * line is a complete newline-terminated record, and blank lines stay ignorable. */
function inspectJournalFile(path: string, limits: JournalLimits): JournalInspection {
	try {
		if (!existsSync(path)) return { ok: false, reason: "missing" };
		try {
			if (statSync(path).size > limits.maxBytes) return { ok: false, reason: "oversized-journal" };
		} catch {
			return { ok: false, reason: "unreadable" };
		}
		const rawBytes = readFileSync(path);
		if (rawBytes.length > limits.maxBytes) return { ok: false, reason: "oversized-journal" };
		const raw = rawBytes.toString("utf8");
		if (raw.length > limits.maxBytes) return { ok: false, reason: "oversized-journal" };
		const split = raw.split("\n");
		if (split.length > limits.maxLines + 1) return { ok: false, reason: "oversized-journal" };
		if (raw !== "" && !raw.endsWith("\n")) return { ok: false, reason: "truncated" };
		const lines: unknown[] = [];
		const records: Array<{ line: string; row: unknown }> = [];
		for (const line of split) {
			const trimmed = line.trim();
			if (trimmed === "") continue;
			if (trimmed.length > MAX_ROW_BYTES) return { ok: false, reason: "oversized-row" };
			let row: unknown;
			try {
				row = JSON.parse(trimmed);
			} catch {
				return { ok: false, reason: "corrupt" };
			}
			if (row !== null && typeof row === "object") {
				const version = (row as Record<string, unknown>).version;
				if (version !== 1) return { ok: false, reason: "unknown-version" };
			}
			lines.push(row);
			records.push({ line, row });
		}
		return { ok: true, raw, rawBytes, lines, records, byteLength: rawBytes.length, codeUnits: raw.length, splitLength: split.length };
	} catch {
		return { ok: false, reason: "unreadable" };
	}
}

/** Serially exclusive append: one cross-process holder at a time via the kernel private lock,
 * with a bounded wait and no takeover. Admission matches the reader's byte/line/row bounds and
 * reserves room for live safety rows before writing; a row that would cross any bound refuses
 * typed false with zero write. After append+fsync the whole journal is re-read and the exact
 * appended row/bounds are verified. Never throws; false is fail-closed. */
export function appendJournalRow(repo: string, row: Record<string, unknown>): boolean {
	try {
		const path = tipEventsPath(repo);
		if (path === null) return false;
		const dir = dirname(path);
		mkdirSync(dir, { recursive: true });
		if (row === null || typeof row !== "object" || (row as Record<string, unknown>).version !== 1) return false;
		const rowText = JSON.stringify(row);
		if (typeof rowText !== "string" || rowText.length > MAX_ROW_BYTES) return false;
		const line = `${rowText}\n`;
		const lineBytes = Buffer.byteLength(line, "utf8");
		const safety = row.event === TRANSPORT_INTENT_EVENT || row.event === PUBLISHED_RECEIPT_EVENT;
		const lock = acquireJournalLockSync(path);
		if (lock === null) return false;
		try {
			const exists = existsSync(path);
			let current = { byteLength: 0, codeUnits: 0, splitLength: 1 };
			if (exists) {
				const before = inspectJournalFile(path, READER_LIMITS);
				if (!before.ok) return false;
				current = before;
			}
			const maxBytes = safety ? MAX_JOURNAL_BYTES : MAX_JOURNAL_BYTES - SAFETY_RESERVE_BYTES;
			const maxSplit = safety ? MAX_JOURNAL_LINES + 1 : MAX_JOURNAL_LINES + 1 - SAFETY_RESERVE_LINES;
			const nextBytes = current.byteLength + lineBytes;
			const nextCodeUnits = current.codeUnits + line.length;
			const nextSplit = current.splitLength + 1;
			if (nextBytes > maxBytes || nextCodeUnits > maxBytes || nextSplit > maxSplit) return false;
			const firstCreate = !exists;
			const fd = openSync(path, "a");
			try {
				appendFileSync(fd, line);
				fsyncSync(fd);
			} finally {
				closeSync(fd);
			}
			if (firstCreate) {
				const dfd = openSync(dir, "r");
				try {
					fsyncSync(dfd);
				} finally {
					closeSync(dfd);
				}
			}
			const after = inspectJournalFile(path, READER_LIMITS);
			if (!after.ok) return false;
			return after.byteLength === nextBytes
				&& after.codeUnits === nextCodeUnits
				&& after.splitLength === nextSplit
				&& after.raw.endsWith(line);
		} finally {
			lock.release();
		}
	} catch {
		return false;
	}
}

/** Write one complete archive file exclusively and durably; a partial write removes only its own file. */
function writeArchiveDurable(path: string, bytes: Uint8Array): void {
	const fd = openSync(path, "wx", 0o600);
	let complete = false;
	try {
		writeFileSync(fd, bytes);
		fsyncSync(fd);
		complete = true;
	} finally {
		closeSync(fd);
		if (!complete) {
			try { unlinkSync(path); } catch { /* best effort; only the file this call created */ }
		}
	}
	const dfd = openSync(dirname(path), "r");
	try {
		fsyncSync(dfd);
	} finally {
		closeSync(dfd);
	}
}

function archivePathFor(path: string): string {
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	return join(dirname(path), `${LAND_TIP_EVENTS_FILE}.archive-${stamp}-${randomUUID().slice(0, 8)}.jsonl`);
}

export type JournalRecovery =
	| { ok: true; archive_path: string; preserved_rows: number; archived_rows: number; archived_bytes: number; preserved_bytes: number }
	| { ok: false; reason: JournalInspectFailure | "unknown-event" | "compacted-oversized" | "lock-held" | "lock-unavailable" | "archive-failed" | "write-failed" };

/** Separately authorized recovery/rotation of the land journal: never pushes, fetches, verifies
 * or closes. Under the exclusive kernel journal lock it validates the existing file with the
 * reader's structural rules, archives the full current bytes to a sibling file, and atomically
 * replaces the journal with a fresh compacted one that preserves every TRANSPORT_INTENT and
 * PUBLISHED_RECEIPT row byte-for-byte in original order while archiving terminal telemetry
 * (NOT_TIP, PUBLISHED, TIP_MOVED_DURING_GATE). Corrupt, truncated, oversized-row, unknown
 * version/event and held-lock states fail closed with zero journal write. */
export async function recoverLandJournal(repo: string): Promise<JournalRecovery> {
	const path = tipEventsPath(repo);
	if (path === null) return { ok: false, reason: "unreadable" };
	let lock: PrivateLock;
	try {
		lock = await privateLock(journalLockResource(path), { deadline_s: JOURNAL_LOCK_WAIT_MS / 1000 });
	} catch (error) {
		if (error instanceof PrivateLockError && error.code === "DEADLINE") return { ok: false, reason: "lock-held" };
		return { ok: false, reason: "lock-unavailable" };
	}
	try {
		const inspected = inspectJournalFile(path, RECOVERY_LIMITS);
		if (!inspected.ok) return { ok: false, reason: inspected.reason };
		const preserved: string[] = [];
		let archivedRows = 0;
		for (const record of inspected.records) {
			const row = record.row;
			if (row === null || typeof row !== "object" || Array.isArray(row)) return { ok: false, reason: "unknown-event" };
			const event = (row as Record<string, unknown>).event;
			if (typeof event !== "string") return { ok: false, reason: "unknown-event" };
			if (SAFETY_EVENTS.has(event)) preserved.push(record.line);
			else if (TERMINAL_EVENTS.has(event)) archivedRows += 1;
			else return { ok: false, reason: "unknown-event" };
		}
		const compacted = preserved.length === 0 ? "" : `${preserved.join("\n")}\n`;
		const compactedBytes = Buffer.from(compacted, "utf8");
		const compactedSplit = compacted === "" ? 1 : compacted.split("\n").length;
		if (compactedBytes.length > MAX_JOURNAL_BYTES || compacted.length > MAX_JOURNAL_BYTES || compactedSplit > MAX_JOURNAL_LINES + 1) {
			return { ok: false, reason: "compacted-oversized" };
		}
		const archivePath = archivePathFor(path);
		try {
			writeArchiveDurable(archivePath, inspected.rawBytes);
		} catch {
			return { ok: false, reason: "archive-failed" };
		}
		const mode = statSync(path).mode & 0o777;
		const publishMode = (mode & ~0o755) === 0 ? mode : 0o600;
		try {
			atomicReplaceBytes(path, compactedBytes, { mode: publishMode, durability: "full" });
		} catch {
			return { ok: false, reason: "write-failed" };
		}
		const readback = inspectJournalFile(path, READER_LIMITS);
		if (!readback.ok || readback.raw !== compacted) return { ok: false, reason: "write-failed" };
		return {
			ok: true,
			archive_path: archivePath,
			preserved_rows: preserved.length,
			archived_rows: archivedRows,
			archived_bytes: inspected.byteLength,
			preserved_bytes: compactedBytes.length,
		};
	} finally {
		lock.release();
	}
}

export function recordLandTipEvent(repo: string, event: LandTipEvent): boolean {
	return appendJournalRow(repo, { version: 1, at: new Date().toISOString(), ...event });
}

export function recordTransportIntent(repo: string, intent: Omit<LandTransportIntent, "version" | "event" | "at" | "elapsed_ms">): boolean {
	return appendJournalRow(repo, { version: 1, event: TRANSPORT_INTENT_EVENT, at: new Date().toISOString(), elapsed_ms: 0, ...intent });
}

export function recordPublishedReceipt(repo: string, receipt: Omit<LandPublishedReceipt, "version" | "event" | "at" | "elapsed_ms">): boolean {
	return appendJournalRow(repo, { version: 1, event: PUBLISHED_RECEIPT_EVENT, at: new Date().toISOString(), elapsed_ms: 0, ...receipt });
}

export type JournalRead =
	| { ok: true; lines: unknown[] }
	| { ok: false; reason: "missing" | "unreadable" | "truncated" | "oversized-journal" | "oversized-row" | "unknown-version" | "corrupt" };

/** Bounded fail-closed read: a stat size pre-check keeps the bound a real memory bound, and a
 * per-row byte cap keeps any single record bounded no matter what the total holds. Size over
 * the total bound refuses typed oversized-journal; a row over the row bound refuses typed
 * oversized-row without being parsed. Truncation (a missing trailing newline) or unknown
 * version refuses. Every remaining line is a complete newline-terminated record, so a line
 * that is not blank and not valid JSON is a malformed complete record and fails typed corrupt
 * instead of being skipped: corrupt state is never read as no-prior-intent. Blank lines stay
 * ignorable. */
export function readJournal(repo: string): JournalRead {
	try {
		const path = tipEventsPath(repo);
		if (path === null) return { ok: false, reason: "unreadable" };
		const inspected = inspectJournalFile(path, READER_LIMITS);
		if (!inspected.ok) return inspected;
		return { ok: true, lines: inspected.lines };
	} catch {
		return { ok: false, reason: "unreadable" };
	}
}

function isReceipt(row: unknown): row is LandPublishedReceipt {
	if (row === null || typeof row !== "object") return false;
	const r = row as Record<string, unknown>;
	return r.version === 1 && r.event === PUBLISHED_RECEIPT_EVENT
		&& typeof r.candidate === "string" && typeof r.pushed_sha === "string"
		&& typeof r.base === "string" && typeof r.publication_ref === "string";
}

function isIntent(row: unknown): row is LandTransportIntent {
	if (row === null || typeof row !== "object") return false;
	const r = row as Record<string, unknown>;
	return r.version === 1 && r.event === TRANSPORT_INTENT_EVENT
		&& typeof r.candidate === "string" && typeof r.base === "string"
		&& typeof r.publication_ref === "string";
}

/** Exact published receipt for candidate/base/ref, or null. Old/wrong-subject rows never match. */
export function findPublishedReceipt(lines: unknown[], candidate: string, base: string, publicationRef: string): LandPublishedReceipt | null {
	let found: LandPublishedReceipt | null = null;
	for (const line of lines) {
		if (!isReceipt(line)) continue;
		if (line.candidate === candidate && line.base === base && line.publication_ref === publicationRef) found = line;
	}
	return found;
}

/** Latest exact published receipt for a candidate/ref regardless of base, or null. The registered
 * handler uses this before the base is established; the receipt's own base plus independently
 * proven remote ancestry authorizes the resume. Old/wrong-subject rows never match. */
export function findCandidateReceipt(lines: unknown[], candidate: string, publicationRef: string): LandPublishedReceipt | null {
	let found: LandPublishedReceipt | null = null;
	for (const line of lines) {
		if (!isReceipt(line)) continue;
		if (line.candidate === candidate && line.publication_ref === publicationRef) found = line;
	}
	return found;
}

/** Latest transport intent for a candidate/ref, or null when none was durably recorded. */
export function findTransportIntent(lines: unknown[], candidate: string, publicationRef: string): LandTransportIntent | null {
	let found: LandTransportIntent | null = null;
	for (const line of lines) {
		if (!isIntent(line)) continue;
		if (line.candidate === candidate && line.publication_ref === publicationRef) found = line;
	}
	return found;
}

/** Every transport-boundary row the publisher bound to an originating attempt, in journal order.
 * A retry naming the original candidate resolves these instead of inferring absence from the
 * original identity: patch-mode materialization means the transported bytes may differ from
 * the gated candidate, and only the bound rows name what the boundary actually attempted. */
export function findBoundAttempts(lines: unknown[], attempt: string, publicationRef: string): LandTransportIntent[] {
	const found: LandTransportIntent[] = [];
	for (const line of lines) {
		if (!isIntent(line)) continue;
		if (line.attempt === attempt && line.publication_ref === publicationRef) found.push(line);
	}
	return found;
}

/** Bind the exact bytes the transport boundary is about to attempt to the originating attempt,
 * confirmed by readback. Returns false (fail closed, no transport) unless the bound row is
 * durably readable. The gate wrote the originating row; this row proves the boundary saw these
 * exact bytes. */
export function recordBoundTransportIntent(repo: string, intent: { attempt: string; candidate: string; base: string; publication_ref: string; mode: "exact-parent" | "patch" }): boolean {
	if (!recordTransportIntent(repo, { ...intent })) return false;
	const reread = readJournal(repo);
	if (!reread.ok) return false;
	return findBoundAttempts(reread.lines, intent.attempt, intent.publication_ref)
		.some((row) => row.candidate === intent.candidate && row.base === intent.base);
}

/** Latest bound materialized identity for an originating attempt, or null when the boundary
 * never bound one (or the journal is unreadable). The publisher prefers this for the receipt
 * so the durable row names the transported bytes, not the gated approximation. */
export function readBoundIdentity(repo: string, attempt: string, publicationRef: string): { candidate: string; base: string } | null {
	const read = readJournal(repo);
	if (!read.ok) return null;
	const bound = findBoundAttempts(read.lines, attempt, publicationRef);
	if (bound.length === 0) return null;
	const latest = bound[bound.length - 1]!;
	return { candidate: latest.candidate, base: latest.base };
}
export type PreTransportGateInput = {
	candidate: string;
	base: string;
	publication_ref: string;
	mode: "exact-parent" | "patch";
};

/** The pre-transport gate the publisher runs immediately before any transport, under the
 * caller's fleet/repo-tip serialization. `clear` means a fresh intent is durably recorded
 * and transport may proceed. Every other outcome refuses with zero transport calls: a prior
 * exact receipt whose push the remote provably holds is `already-published`; a prior receipt
 * the remote does not prove, or a prior intent with no terminal proof while the remote holds
 * (or may hold) the bytes, is `unresolved`; an unreadable journal or a failed intent write is
 * `intent-failed`. A prior intent the remote demonstrably lacks is a proven non-transport
 * (e.g. a pre-push refusal retry), so the run records a fresh intent and clears. */
export type PreTransportGate =
	| { outcome: "clear" }
	| { outcome: "already-published"; pushedSha: string }
	| { outcome: "unresolved"; message: string; remediation: string }
	| { outcome: "intent-failed" };

export function runPreTransportGate(repo: string, intent: PreTransportGateInput, remote = "origin"): PreTransportGate {
	const journal = readJournal(repo);
	if (!journal.ok && journal.reason !== "missing") return { outcome: "intent-failed" };
	const lines = journal.ok ? journal.lines : null;
	if (lines !== null) {
		const receipt = findPublishedReceipt(lines, intent.candidate, intent.base, intent.publication_ref);
		if (receipt !== null) {
			if (remoteHoldsPush(repo, remote, intent.publication_ref, receipt.pushed_sha)) {
				return { outcome: "already-published", pushedSha: receipt.pushed_sha };
			}
			return { outcome: "unresolved", message: "A durable published receipt exists but remote proof failed, so the run pushes nothing.", remediation: "Prove the remote holds the receipt's push, then resume the registered close path; nothing was pushed." };
		}
		// Bound materialized attempts come before the originating identity: the boundary may have
		// transported bytes that differ from the gated candidate, so absence of the original on
		// the remote never proves no transport happened. Every bound row is judged by its own
		// exact receipt plus proven remote ancestry of the actual attempted bytes.
		const bound = findBoundAttempts(lines, intent.candidate, intent.publication_ref);
		if (bound.length > 0) {
			for (const attempt of bound) {
				const receipt = findPublishedReceipt(lines, attempt.candidate, attempt.base, attempt.publication_ref);
				if (receipt === null) continue;
				if (remoteHoldsPush(repo, remote, intent.publication_ref, receipt.pushed_sha)) {
					return { outcome: "already-published", pushedSha: receipt.pushed_sha };
				}
				return {
					outcome: "unresolved",
					message: "A durable published receipt for the bound materialized attempt exists but remote proof failed, so the run pushes nothing.",
					remediation: "Prove the remote holds the receipt's push, then resume the registered close path; nothing was pushed.",
				};
			}
			// Bound attempts exist but none reached a receipt: the remote holding (or possibly
			// holding) any bound bytes means the attempt may have transported, so the run refuses.
			// Only when the remote demonstrably lacks every bound byte may the run proceed.
			let lackedEveryBoundByte = true;
			for (const attempt of bound) {
				if (remoteTipHolds(repo, remote, intent.publication_ref, attempt.candidate) !== false) {
					lackedEveryBoundByte = false;
					break;
				}
			}
			if (!lackedEveryBoundByte) {
				return {
					outcome: "unresolved",
					message: "A prior bound transport attempt has no terminal proof and the remote holds (or may hold) the attempted bytes, so the run pushes nothing.",
					remediation: "Resolve the prior attempt from its exact receipt (or prove the remote lacks it) before another transport; nothing was pushed.",
				};
			}
		}
		if (findTransportIntent(lines, intent.candidate, intent.publication_ref) !== null) {
			const proof = remoteTipHolds(repo, remote, intent.publication_ref, intent.candidate);
			if (proof !== false) {
				return {
					outcome: "unresolved",
					message: proof === null
						? "A prior transport intent has no terminal proof and the remote proof is unreadable, so the run pushes nothing."
						: "A prior transport intent has no terminal proof and the remote holds the candidate, so the run pushes nothing.",
					remediation: "Resolve the prior attempt from its exact receipt (or prove the remote lacks it) before another transport; nothing was pushed.",
				};
			}
		}
	}
	const reread = recordTransportIntent(repo, intent) ? readJournal(repo) : null;
	if (reread === null || !reread.ok || findTransportIntent(reread.lines, intent.candidate, intent.publication_ref) === null) {
		return { outcome: "intent-failed" };
	}
	return { outcome: "clear" };
}

/** Telemetry counts legacy PUBLISHED event rows only; receipt/intent rows are type-separated. */
export function countTelemetryPublished(lines: unknown[]): number {
	let count = 0;
	for (const line of lines) {
		if (line === null || typeof line !== "object") continue;
		const r = line as Record<string, unknown>;
		if (r.version === 1 && r.event === "PUBLISHED") count += 1;
	}
	return count;
}

/** LOCKAFTERPUSH1: resume a land that crashed between durable receipt and close. Only an exact
 * published receipt plus independently proven remote ancestry authorizes the real close path;
 * anything else refuses typed unresolved-prior-publication without pushing or closing. */
export type LandPublishedResume =
	| { outcome: "already-published"; receipt: LandPublishedReceipt }
	| { outcome: "unknown"; reason: "no-record" | "unreadable-journal" | "truncated-journal" | "oversized-journal" | "oversized-row" | "unknown-version" | "corrupt-journal" | "no-exact-receipt" | "remote-proof-failed" };

export function resumePublishedLand(repo: string, candidate: string, base: string, publicationRef: string, remote = "origin"): LandPublishedResume {
	const read = readJournal(repo);
	if (!read.ok) {
		if (read.reason === "missing" || read.reason === "unreadable") return { outcome: "unknown", reason: "unreadable-journal" };
		if (read.reason === "truncated") return { outcome: "unknown", reason: "truncated-journal" };
		if (read.reason === "oversized-journal") return { outcome: "unknown", reason: "oversized-journal" };
		if (read.reason === "oversized-row") return { outcome: "unknown", reason: "oversized-row" };
		if (read.reason === "unknown-version") return { outcome: "unknown", reason: "unknown-version" };
		if (read.reason === "corrupt") return { outcome: "unknown", reason: "corrupt-journal" };
		return { outcome: "unknown", reason: "no-record" };
	}
	const receipt = findPublishedReceipt(read.lines, candidate, base, publicationRef);
	if (receipt === null) return { outcome: "unknown", reason: "no-exact-receipt" };
	if (!remoteHoldsPush(repo, remote, publicationRef, receipt.pushed_sha)) return { outcome: "unknown", reason: "remote-proof-failed" };
	return { outcome: "already-published", receipt };
}

/** Read-only proof the remote tip holds sha: ls-remote for the canonical ref plus a local
 * ancestry check. True only on proven ancestry, false when the remote demonstrably lacks the
 * bytes, null when the proof itself is unreadable. Never fetches, never moves local state. */
export function remoteTipHolds(repo: string, remote: string, ref: string, sha: string): boolean | null {
	const observed = git(repo, ["ls-remote", "--refs", remote, ref]);
	if (observed.code !== 0) return null;
	const lines = observed.out.trim().split("\n").filter((line) => line.length > 0);
	if (lines.length !== 1) return null;
	const fields = lines[0]?.split("\t") ?? [];
	if (fields.length !== 2 || fields[1] !== ref || !fields[0]) return null;
	const tip = fields[0];
	if (tip === sha) return true;
	const holds = git(repo, ["merge-base", "--is-ancestor", sha, tip]);
	if (holds.code === 0) return true;
	if (holds.code === 1) return false;
	return null;
}

/** Independently prove the remote holds pushedSha: fetch the canonical ref into an isolated
 * proof ref named for the exact subject (never local main, never a shared observation), then
 * a local ancestry check against that ref alone. The proof never reads the shared FETCH_HEAD,
 * so a concurrent fetch of another ref cannot swap the observation. True only on proven
 * ancestry. Proof-ref cleanup is best-effort; a crash leaves a same-value residue the next
 * identical fetch overwrites. */
export function remoteHoldsPush(repo: string, remote: string, ref: string, pushedSha: string): boolean {
	const proofRef = `refs/land-proof/${pushedSha}`;
	const fetched = git(repo, ["fetch", "--no-tags", "-q", remote, `+${ref}:${proofRef}`]);
	if (fetched.code !== 0) return false;
	try {
		const tip = git(repo, ["rev-parse", "--verify", proofRef]);
		if (tip.code !== 0) return false;
		if (tip.out.trim() === pushedSha) return true;
		return git(repo, ["merge-base", "--is-ancestor", pushedSha, tip.out.trim()]).code === 0;
	} finally {
		git(repo, ["update-ref", "-d", proofRef]);
	}
}

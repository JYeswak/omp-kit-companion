import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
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
const MAX_JOURNAL_BYTES = 1 << 20;
const MAX_JOURNAL_LINES = 20000;
/** One record stays far below the total: rows are a few hundred bytes, so 64 KiB refuses an
 * anomalous row without parsing it while never touching legitimate traffic. */
const MAX_ROW_BYTES = 64 * 1024;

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

const JOURNAL_LOCK_DIR = "land-tip-events.lock";
const JOURNAL_LOCK_OWNER = "owner";
/** Bounded contention wait: a live holder's synchronous append finishes well inside this, so
 * expiry means the lock is held by a crashed holder or a wedged process, and the caller fails
 * closed. There is no takeover: a stale, empty, or missing owner never authorizes removing the
 * directory, because directory mtime and owner age cannot prove the holder is dead — a delayed
 * holder stalled inside its append must never lose its lock to a successor. A leaked lock is
 * operator-visible residue (journalLockPath) and is removed by hand after verifying no live
 * writer, never resurrected by a racing process. */
const JOURNAL_LOCK_RETRIES = 40;
const JOURNAL_LOCK_RETRY_MS = 5;

/** Serially exclusive append: one cross-process holder at a time via an atomic lock directory with
 * an owner-checked token. Every writer in this module shares this path, so a post-lock timing row
 * cannot race a next holder's append. Never throws; false is fail-closed. */
export function appendJournalRow(repo: string, row: Record<string, unknown>): boolean {
	try {
		const path = tipEventsPath(repo);
		if (path === null) return false;
		const dir = dirname(path);
		mkdirSync(dir, { recursive: true });
		const token = takeJournalLock(dir);
		if (token === null) return false;
		try {
			const firstCreate = !existsSync(path);
			const fd = openSync(path, "a");
			try {
				appendFileSync(fd, `${JSON.stringify(row)}\n`);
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
			return true;
		} finally {
			releaseJournalLock(dir, token);
		}
	} catch {
		return false;
	}
}

/** The lock directory guarding the journal in dir (operator-visible for residue checks). */
export function journalLockPath(dir: string): string {
	return join(dir, JOURNAL_LOCK_DIR);
}

/** The owner file inside the lock directory carrying the holder's token. */
export function journalOwnerPath(dir: string): string {
	return join(journalLockPath(dir), JOURNAL_LOCK_OWNER);
}

function newLockToken(): string {
	return `${Date.now()}:${randomUUID()}`;
}

/** Acquire the journal lock, returning the owner token, or null when the lock is held. A held
 * lock is waited out for a bounded number of retries and then fails closed: a stale, empty,
 * or missing owner never authorizes taking the lock, because neither directory mtime nor owner
 * age can prove the holder is dead. Releasing is token-checked, so a delayed holder that
 * stalled inside its append can never delete a live lock: only the owner removes it. Never
 * throws. */
export function takeJournalLock(dir: string): string | null {
	const lock = journalLockPath(dir);
	for (let attempt = 0; attempt < JOURNAL_LOCK_RETRIES; attempt += 1) {
		try {
			mkdirSync(lock);
		} catch {
			// Held by someone else (or our own leaked directory): bounded wait, then fail closed.
			Bun.sleepSync(JOURNAL_LOCK_RETRY_MS);
			continue;
		}
		const token = newLockToken();
		try {
			writeFileSync(journalOwnerPath(dir), token);
			if (readFileSync(journalOwnerPath(dir), "utf8") === token) return token;
		} catch { /* lost the directory mid-write; retry */ }
	}
	return null;
}

/** Release the journal lock, but only when the owner file still carries our token. There is no
 * takeover, so a delayed holder's token either still owns the lock (release succeeds) or
 * another live holder owns it (release returns false and leaves that lock alone). Never throws. */
export function releaseJournalLock(dir: string, token: string): boolean {
	try {
		if (readFileSync(journalOwnerPath(dir), "utf8") !== token) return false;
	} catch {
		return false;
	}
	try {
		unlinkSync(journalOwnerPath(dir));
	} catch { /* already gone; the rmdir below decides */ }
	try {
		rmdirSync(journalLockPath(dir));
	} catch { /* a sibling holder recreated it; our ownership is still gone */ }
	return true;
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
		if (!existsSync(path)) return { ok: false, reason: "missing" };
		try {
			if (statSync(path).size > MAX_JOURNAL_BYTES) return { ok: false, reason: "oversized-journal" };
		} catch {
			return { ok: false, reason: "unreadable" };
		}
		const raw = readFileSync(path, "utf8");
		if (raw.length > MAX_JOURNAL_BYTES) return { ok: false, reason: "oversized-journal" };
		const split = raw.split("\n");
		if (split.length > MAX_JOURNAL_LINES + 1) return { ok: false, reason: "oversized-journal" };
		if (raw !== "" && !raw.endsWith("\n")) return { ok: false, reason: "truncated" };
		const lines: unknown[] = [];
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
		}
		return { ok: true, lines };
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

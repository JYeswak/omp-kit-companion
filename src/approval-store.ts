/**
 * Protected SQLite-backed approval store (APPROVALSTORE1, ompkit-wbeoi.2).
 *
 * One-way lifecycle:
 *   proposed -> challenged -> granted -> claimed -> done | execution_unknown
 *
 * Replay protection is the persisted grant state, not a signature counter: a
 * claimed or completed grant is never re-armed, including after the database is
 * reopened or the claim window elapses. Challenge requests expire 90 seconds
 * after they are issued; a granted approval can be claimed for 120 seconds.
 *
 * The schema enforces the transition graph with triggers in addition to the
 * compare-and-set updates in this module, so replaying a used grant through
 * direct SQL is refused by SQLite as well.
 */
import { Database } from "bun:sqlite";

export const CHALLENGE_TTL_MS = 90_000;
export const CLAIM_TTL_MS = 120_000;

export type ApprovalState =
	| "proposed"
	| "challenged"
	| "granted"
	| "claimed"
	| "done"
	| "execution_unknown";

export type ApprovalOutcome = "done" | "execution_unknown";

export interface ApprovalRecord {
	readonly id: string;
	readonly label: string;
	readonly state: ApprovalState;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly challengedAt: number | null;
	readonly challengeExpiresAt: number | null;
	readonly grantedAt: number | null;
	readonly claimExpiresAt: number | null;
	readonly claimedAt: number | null;
	readonly claimedBy: string | null;
	readonly completedAt: number | null;
	readonly outcome: ApprovalOutcome | null;
	readonly result: string | null;
}

export type ApprovalErrorCode =
	| "not_found"
	| "invalid_transition"
	| "expired"
	| "already_claimed"
	| "already_exists"
	| "invalid_id"
	| "invalid_outcome"
	| "invalid_clock";

export class ApprovalStoreError extends Error {
	constructor(readonly code: ApprovalErrorCode, message: string) {
		super(message);
		this.name = new.target.name;
	}
}

export class ApprovalNotFoundError extends ApprovalStoreError {
	constructor(id: string) {
		super("not_found", `approval '${id}' does not exist`);
	}
}

export class ApprovalTransitionError extends ApprovalStoreError {
	constructor(message: string) {
		super("invalid_transition", message);
	}
}

export class ApprovalExpiredError extends ApprovalStoreError {
	constructor(message: string) {
		super("expired", message);
	}
}

export class ApprovalUsedError extends ApprovalStoreError {
	constructor(message: string) {
		super("already_claimed", message);
	}
}

export interface ApprovalStoreOptions {
	/** Injectable wall clock in epoch milliseconds; defaults to Date.now. */
	clock?: () => number;
}

export interface ClaimOptions {
	claimant?: string;
}

export interface CompleteOptions {
	result?: string;
}

interface ApprovalRow {
	id: string;
	label: string;
	state: ApprovalState;
	created_at: number;
	updated_at: number;
	challenged_at: number | null;
	challenge_expires_at: number | null;
	granted_at: number | null;
	claim_expires_at: number | null;
	claimed_at: number | null;
	claimed_by: string | null;
	completed_at: number | null;
	outcome: ApprovalOutcome | null;
	result: string | null;
}

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const TERMINAL_STATES: ReadonlySet<ApprovalState> = new Set(["done", "execution_unknown"]);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS approvals (
	id TEXT PRIMARY KEY,
	label TEXT NOT NULL DEFAULT '',
	state TEXT NOT NULL CHECK (state IN ('proposed', 'challenged', 'granted', 'claimed', 'done', 'execution_unknown')),
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	challenged_at INTEGER,
	challenge_expires_at INTEGER,
	granted_at INTEGER,
	claim_expires_at INTEGER,
	claimed_at INTEGER,
	claimed_by TEXT,
	completed_at INTEGER,
	outcome TEXT CHECK (outcome IS NULL OR outcome IN ('done', 'execution_unknown')),
	result TEXT,
	CHECK ((state IN ('done', 'execution_unknown')) = (outcome IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS approval_events (
	seq INTEGER PRIMARY KEY AUTOINCREMENT,
	approval_id TEXT NOT NULL REFERENCES approvals(id) ON DELETE RESTRICT,
	state TEXT NOT NULL CHECK (state IN ('proposed', 'challenged', 'granted', 'claimed', 'done', 'execution_unknown')),
	at INTEGER NOT NULL,
	actor TEXT
);

CREATE INDEX IF NOT EXISTS approval_events_by_approval ON approval_events (approval_id, seq);

CREATE TRIGGER IF NOT EXISTS approvals_one_way
BEFORE UPDATE ON approvals
WHEN OLD.state IS NOT NEW.state AND NOT (
	(OLD.state = 'proposed' AND NEW.state = 'challenged') OR
	(OLD.state = 'challenged' AND NEW.state = 'granted') OR
	(OLD.state = 'granted' AND NEW.state = 'claimed') OR
	(OLD.state = 'claimed' AND NEW.state IN ('done', 'execution_unknown'))
)
BEGIN
	SELECT RAISE(ABORT, 'approval state transition is not allowed');
END;

CREATE TRIGGER IF NOT EXISTS approvals_terminal_immutable
BEFORE UPDATE ON approvals
WHEN OLD.state IN ('done', 'execution_unknown')
BEGIN
	SELECT RAISE(ABORT, 'terminal approval is immutable');
END;

CREATE TRIGGER IF NOT EXISTS approvals_no_delete
BEFORE DELETE ON approvals
BEGIN
	SELECT RAISE(ABORT, 'approvals are append-only');
END;

CREATE TRIGGER IF NOT EXISTS approval_events_no_update
BEFORE UPDATE ON approval_events
BEGIN
	SELECT RAISE(ABORT, 'approval events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS approval_events_no_delete
BEFORE DELETE ON approval_events
BEGIN
	SELECT RAISE(ABORT, 'approval events are append-only');
END;
`;

function rowToRecord(row: ApprovalRow): ApprovalRecord {
	return {
		id: row.id,
		label: row.label,
		state: row.state,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		challengedAt: row.challenged_at,
		challengeExpiresAt: row.challenge_expires_at,
		grantedAt: row.granted_at,
		claimExpiresAt: row.claim_expires_at,
		claimedAt: row.claimed_at,
		claimedBy: row.claimed_by,
		completedAt: row.completed_at,
		outcome: row.outcome,
		result: row.result,
	};
}

export class ApprovalStore {
	private readonly db: Database;
	private readonly clock: () => number;
	private closed = false;

	constructor(databasePath: string, options: ApprovalStoreOptions = {}) {
		this.clock = options.clock ?? (() => Date.now());
		this.db = new Database(databasePath, { create: true });
		try {
			this.db.exec("PRAGMA busy_timeout = 5000;");
			this.db.exec("PRAGMA journal_mode = WAL;");
			this.db.exec("PRAGMA synchronous = FULL;");
			this.db.exec("PRAGMA foreign_keys = ON;");
			this.db.exec(SCHEMA);
		} catch (error) {
			this.db.close();
			throw error;
		}
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.db.close();
	}

	private now(): number {
		const value = this.clock();
		if (!Number.isFinite(value) || value < 0) {
			throw new ApprovalStoreError("invalid_clock", `approval store clock returned ${String(value)}`);
		}
		return Math.trunc(value);
	}

	private transaction<T>(fn: () => T): T {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const result = fn();
			this.db.exec("COMMIT");
			return result;
		} catch (error) {
			try {
				this.db.exec("ROLLBACK");
			} catch {
				// The original failure is the useful one.
			}
			throw error;
		}
	}

	private row(id: string): ApprovalRow | null {
		return this.db.query<ApprovalRow, [string]>("SELECT * FROM approvals WHERE id = ?").get(id);
	}

	private requireRow(id: string): ApprovalRow {
		const row = this.row(id);
		if (!row) throw new ApprovalNotFoundError(id);
		return row;
	}

	private event(id: string, state: ApprovalState, at: number, actor?: string): void {
		this.db
			.query("INSERT INTO approval_events (approval_id, state, at, actor) VALUES (?, ?, ?, ?)")
			.run(id, state, at, actor ?? null);
	}

	private record(id: string): ApprovalRecord {
		return rowToRecord(this.requireRow(id));
	}

	createApproval(options: { id?: string; label?: string } = {}): ApprovalRecord {
		const id = options.id ?? crypto.randomUUID();
		if (!ID_PATTERN.test(id)) {
			throw new ApprovalStoreError("invalid_id", `approval id '${id}' is not a safe identifier`);
		}
		const now = this.now();
		return this.transaction(() => {
			if (this.row(id)) throw new ApprovalStoreError("already_exists", `approval '${id}' already exists`);
			this.db
				.query(
					"INSERT INTO approvals (id, label, state, created_at, updated_at) VALUES (?, ?, 'proposed', ?, ?)",
				)
				.run(id, options.label ?? "", now, now);
			this.event(id, "proposed", now);
			return this.record(id);
		});
	}

	getApproval(id: string): ApprovalRecord | null {
		const row = this.row(id);
		return row ? rowToRecord(row) : null;
	}

	challenge(id: string): ApprovalRecord {
		const now = this.now();
		return this.transaction(() => {
			const current = this.requireRow(id);
			if (current.state !== "proposed") {
				throw new ApprovalTransitionError(
					`approval '${id}' is ${current.state}; only proposed approvals can be challenged`,
				);
			}
			const changes = this.db
				.query(
					`UPDATE approvals
					 SET state = 'challenged', challenged_at = ?, challenge_expires_at = ?, updated_at = ?
					 WHERE id = ? AND state = 'proposed'`,
				)
				.run(now, now + CHALLENGE_TTL_MS, now, id).changes;
			if (changes !== 1) {
				throw new ApprovalTransitionError(`approval '${id}' could not be challenged`);
			}
			this.event(id, "challenged", now);
			return this.record(id);
		});
	}

	grant(id: string): ApprovalRecord {
		const now = this.now();
		return this.transaction(() => {
			const current = this.requireRow(id);
			if (current.state !== "challenged") {
				throw new ApprovalTransitionError(
					`approval '${id}' is ${current.state}; only challenged approvals can be granted`,
				);
			}
			if (current.challenge_expires_at === null || now >= current.challenge_expires_at) {
				throw new ApprovalExpiredError(`approval '${id}' challenge expired at ${current.challenge_expires_at}`);
			}
			const changes = this.db
				.query(
					`UPDATE approvals
					 SET state = 'granted', granted_at = ?, claim_expires_at = ?, updated_at = ?
					 WHERE id = ? AND state = 'challenged' AND challenge_expires_at > ?`,
				)
				.run(now, now + CLAIM_TTL_MS, now, id, now).changes;
			if (changes !== 1) {
				throw new ApprovalTransitionError(`approval '${id}' could not be granted`);
			}
			this.event(id, "granted", now);
			return this.record(id);
		});
	}

	/**
	 * Atomically consume a granted approval. Exactly one caller can move the
	 * grant from granted to claimed; every later caller (including a process
	 * opening a fresh handle on the same database) gets ApprovalUsedError.
	 */
	claim(id: string, options: ClaimOptions = {}): ApprovalRecord {
		const now = this.now();
		return this.transaction(() => {
			const current = this.requireRow(id);
			if (current.state === "claimed" || TERMINAL_STATES.has(current.state)) {
				throw new ApprovalUsedError(
					`approval '${id}' is ${current.state}; a used grant cannot be claimed again`,
				);
			}
			if (current.state !== "granted") {
				throw new ApprovalTransitionError(
					`approval '${id}' is ${current.state}; only granted approvals can be claimed`,
				);
			}
			if (current.claim_expires_at === null || now >= current.claim_expires_at) {
				throw new ApprovalExpiredError(`approval '${id}' claim window expired at ${current.claim_expires_at}`);
			}
			const changes = this.db
				.query(
					`UPDATE approvals
					 SET state = 'claimed', claimed_at = ?, claimed_by = ?, updated_at = ?
					 WHERE id = ? AND state = 'granted' AND claim_expires_at > ?`,
				)
				.run(now, options.claimant ?? null, now, id, now).changes;
			if (changes !== 1) {
				const latest = this.requireRow(id);
				if (latest.state === "claimed" || TERMINAL_STATES.has(latest.state)) {
					throw new ApprovalUsedError(
						`approval '${id}' is ${latest.state}; a used grant cannot be claimed again`,
					);
				}
				if (latest.state === "granted") {
					throw new ApprovalExpiredError(`approval '${id}' claim window expired at ${latest.claim_expires_at}`);
				}
				throw new ApprovalTransitionError(
					`approval '${id}' is ${latest.state}; only granted approvals can be claimed`,
				);
			}
			this.event(id, "claimed", now, options.claimant);
			return this.record(id);
		});
	}

	complete(id: string, outcome: ApprovalOutcome, options: CompleteOptions = {}): ApprovalRecord {
		if (outcome !== "done" && outcome !== "execution_unknown") {
			throw new ApprovalStoreError("invalid_outcome", `approval outcome '${String(outcome)}' is not terminal`);
		}
		const now = this.now();
		return this.transaction(() => {
			const current = this.requireRow(id);
			if (TERMINAL_STATES.has(current.state)) {
				throw new ApprovalTransitionError(
					`approval '${id}' is already ${current.state}; terminal approvals cannot change`,
				);
			}
			if (current.state !== "claimed") {
				throw new ApprovalTransitionError(
					`approval '${id}' is ${current.state}; only claimed approvals can complete`,
				);
			}
			const changes = this.db
				.query(
					`UPDATE approvals
					 SET state = ?, outcome = ?, result = ?, completed_at = ?, updated_at = ?
					 WHERE id = ? AND state = 'claimed'`,
				)
				.run(outcome, outcome, options.result ?? null, now, now, id).changes;
			if (changes !== 1) {
				throw new ApprovalTransitionError(`approval '${id}' could not complete`);
			}
			this.event(id, outcome, now);
			return this.record(id);
		});
	}

	markDone(id: string, result?: string): ApprovalRecord {
		return this.complete(id, "done", { result });
	}

	markExecutionUnknown(id: string, result?: string): ApprovalRecord {
		return this.complete(id, "execution_unknown", { result });
	}
}

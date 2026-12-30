import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { ArtifactError, readLocalArtifact, strictJsonl, type LocalArtifact } from "./kitlib/artifact.ts";
import { AtomicReplaceError, atomicReplaceBytes } from "./kitlib/io.ts";
import { PrivateLockError, tryPrivateLock } from "./kitlib/lock.ts";
import { isRecord } from "./type-guards.ts";

const MAX_BYTES = 1 << 20;
const MAX_ROWS = 1024;
const MAX_ROW_BYTES = 1024;
const digest = /^[0-9a-f]{64}$/;
const commitSha = /^[0-9a-fA-F]{7,64}$/;
const encoder = new TextEncoder();

type Unavailable = { kind: "absent" } | { kind: "corrupt" | "unknown"; reason: string };
export type IntentBinding = Readonly<{ operationKey: string; proofDigest: string }>;
export const NEXT_SAFE_ACTIONS = ["verify-checkpoint-then-recover"] as const;
export type NextSafeAction = (typeof NEXT_SAFE_ACTIONS)[number];
export type PendingIntent = IntentBinding & Readonly<{
	state: "pending"; resultDigest?: string; next_safe_action?: NextSafeAction;
}>;
export type AppliedIntent = Readonly<{
	state: "applied"; candidate: string; diff: string; resultDigest: string;
	calls: number | null; tokens: number | null; uncachedTokens: number | null;
}>;
export type Intent = PendingIntent | AppliedIntent | (IntentBinding & Readonly<{ state: "no-effect" }>);
export type PendingRecoveryReceipt = PendingIntent & Readonly<{ next_safe_action: NextSafeAction }>;
export type ReconcileDecision =
	| { kind: "start"; revision: string | null }
	| { kind: "recover"; receipt: AppliedIntent }
	| { kind: "recover"; receipt: PendingRecoveryReceipt; revision: string; next_safe_action: NextSafeAction }
	| { kind: "hold"; reason: string };
type ReadyJournal = { kind: "ready"; revision: string; current: ReadonlyMap<string, Intent> };
export type IntentJournal = Unavailable | ReadyJournal;

/** Only a missing directory entry is absence. In particular a dangling link is not absent. */
export function readCheckpointArtifact(path: string, maxBytes: number): Unavailable | { kind: "ready"; artifact: LocalArtifact } {
	const file = resolve(path);
	try {
		return { kind: "ready", artifact: readLocalArtifact(file, { allowedRoot: dirname(file), maxBytes }) };
	} catch (error) {
		if (!(error instanceof ArtifactError)) throw error;
		if (error.code === "MISSING") {
			try { lstatSync(file); } catch (probe) {
				if ((probe as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
				return { kind: "unknown", reason: "IO_ERROR" };
			}
			return { kind: "unknown", reason: "AMBIGUOUS_PATH" };
		}
		return { kind: error.code === "IO_ERROR" ? "unknown" : "corrupt", reason: error.code };
	}
}

function isNextSafeAction(value: unknown): value is NextSafeAction {
	return typeof value === "string" && (NEXT_SAFE_ACTIONS as readonly string[]).includes(value);
}

function validPending(value: Record<string, unknown>): boolean {
	const allowed = new Set(["schema", "operationKey", "proofDigest", "state", "resultDigest", "next_safe_action"]);
	if (!Object.keys(value).every(key => allowed.has(key))) return false;
	const hasDigest = Object.prototype.hasOwnProperty.call(value, "resultDigest");
	const hasAction = Object.prototype.hasOwnProperty.call(value, "next_safe_action");
	if (hasDigest && (typeof value.resultDigest !== "string" || !digest.test(value.resultDigest))) return false;
	if (hasAction && !isNextSafeAction(value.next_safe_action)) return false;
	return !hasDigest || hasAction;
}

function validRow(value: unknown): value is Intent & { schema: 1 } {
	if (!isRecord(value) || value.schema !== 1 || typeof value.operationKey !== "string" || !digest.test(value.operationKey)
		|| typeof value.proofDigest !== "string" || !digest.test(value.proofDigest)) return false;
	if (value.state === "pending") return validPending(value);
	if (value.state === "no-effect") return Object.keys(value).length === 4;
	return value.state === "applied" && Object.keys(value).length === 10
		&& [value.calls, value.tokens, value.uncachedTokens].every(count => count === null || typeof count === "number" && Number.isFinite(count))
		&& typeof value.candidate === "string" && commitSha.test(value.candidate)
		&& typeof value.diff === "string" && digest.test(value.diff)
		&& typeof value.resultDigest === "string" && digest.test(value.resultDigest);
}

function follows(row: Intent, prior: Intent | undefined): boolean {
	if (prior === undefined) return row.state === "pending";
	if (row.proofDigest !== prior.proofDigest) return false;
	if (prior.state === "pending") {
		if (row.state !== "pending") return true;
		// A pending row may be enriched once with the returned checkpoint digest and next safe action.
		return prior.resultDigest === undefined && row.resultDigest !== undefined
			&& (prior.next_safe_action === undefined || prior.next_safe_action === row.next_safe_action);
	}
	return prior.state === "no-effect" && row.state === "pending";
}

function loadIntentJournal(path: string): Unavailable | (ReadyJournal & { bytes: Uint8Array; rows: number }) {
	const found = readCheckpointArtifact(path, MAX_BYTES);
	if (found.kind !== "ready") return found;
	const { artifact } = found;
	const decoded = strictJsonl(artifact.bytes, { path, maxRows: MAX_ROWS, maxRowBytes: MAX_ROW_BYTES, maxDepth: 2 });
	const [firstError] = decoded.errors;
	if (firstError !== undefined) return { kind: "corrupt", reason: firstError.reason };
	const current = new Map<string, Intent>();
	for (const { value } of decoded.rows) {
		if (!validRow(value) || !follows(value, current.get(value.operationKey))) return { kind: "corrupt", reason: "ROW_OR_TRANSITION" };
		current.set(value.operationKey, value);
	}
	return { kind: "ready", revision: artifact.sha256, current, bytes: artifact.bytes, rows: decoded.rows.length };
}

export function readIntentJournal(path: string): IntentJournal {
	const journal = loadIntentJournal(path);
	return journal.kind === "ready" ? { kind: "ready", revision: journal.revision, current: journal.current } : journal;
}

/** Compare the caller's read revision under the same lock as the atomic append. No last-writer-wins. */
export function appendIntent(path: string, revision: string | null, intent: Intent):
	{ kind: "written"; revision: string } | { kind: "conflict" | "corrupt" | "unknown"; reason: string } {
	const file = resolve(path);
	let lease;
	try {
		lease = tryPrivateLock({ namespace: "conveyor-intent", path: file }, { state_dir: resolve(dirname(file), ".intent-locks") });
		if (lease === null) return { kind: "conflict", reason: "BUSY" };
		const prior = loadIntentJournal(file);
		if (prior.kind === "corrupt" || prior.kind === "unknown") return { kind: prior.kind, reason: prior.reason };
		const row = { ...intent, schema: 1 };
		const expected = prior.kind === "ready" ? prior.revision : null;
		if (revision !== expected || !validRow(row) || !follows(row, prior.kind === "ready" ? prior.current.get(row.operationKey) : undefined)) {
			return { kind: "conflict", reason: "CAS_MISMATCH" };
		}
		const next = encoder.encode(`${JSON.stringify(row)}\n`);
		const old = prior.kind === "ready" ? prior.bytes : undefined;
		const length = old?.length ?? 0;
		if (length + next.length > MAX_BYTES || (prior.kind === "ready" && prior.rows >= MAX_ROWS)) {
			return { kind: "unknown", reason: "CAPACITY" };
		}
		const combined = old === undefined ? next : new Uint8Array(length + next.length);
		if (old !== undefined) {
			combined.set(old);
			combined.set(next, length);
		}
		atomicReplaceBytes(file, combined, { mode: 0o600, durability: "full" });
		return { kind: "written", revision: createHash("sha256").update(combined).digest("hex") };
	} catch (error) {
		if (error instanceof AtomicReplaceError || error instanceof PrivateLockError) return { kind: "unknown", reason: error.code };
		throw error;
	} finally {
		lease?.release();
	}
}

function pendingRecovery(intent: PendingIntent, revision: string): ReconcileDecision {
	const nextSafeAction = intent.next_safe_action ?? "verify-checkpoint-then-recover";
	return { kind: "recover", receipt: { ...intent, next_safe_action: nextSafeAction }, revision, next_safe_action: nextSafeAction };
}

/** A missing operation or proved non-effect may start; a pending write recovers its checkpoint and never respawns. */
export function reconcileIntent(journal: IntentJournal, binding: IntentBinding): ReconcileDecision {
	if (journal.kind === "absent") return { kind: "start", revision: null };
	if (journal.kind !== "ready") return { kind: "hold", reason: `${journal.kind}:${journal.reason}` };
	const intent = journal.current.get(binding.operationKey);
	if (intent === undefined) return { kind: "start", revision: journal.revision };
	if (intent.proofDigest !== binding.proofDigest) return { kind: "hold", reason: "PROOF_MISMATCH" };
	if (intent.state === "pending") return pendingRecovery(intent, journal.revision);
	if (intent.state === "applied") return { kind: "recover", receipt: intent };
	return { kind: "start", revision: journal.revision };
}

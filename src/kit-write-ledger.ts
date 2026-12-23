/**
 * kit-write-ledger (ompkit-52p3 OWN1-LEDGER): every agent write is attributed.
 *
 * git cannot tell who wrote unstaged bytes, so shared-checkout dirt reads as
 * "unknown foreign". On a successful edit/write/ast_edit tool result the guard
 * appends {repo, relpath, agent (pane identity), session id, ts, blob after}
 * to a per-repo append-only JSONL ledger under the kit state dir, never in
 * the repo. bash writes that cannot be attributed stay unattributed and are
 * reported as such.
 *
 * The census and the save guard read the ledger: the owner of a dirty path is
 * its last writer while that writer is live, else the owner of record by rule.
 *
 * Ledger writes are synchronous, timed, and never throw: a ledger failure
 * never blocks the tool call (AC4).
 */
import { createHash } from "node:crypto";
import { appendFileSync, lstatSync, mkdirSync, openSync, closeSync, opendirSync, readFileSync, readSync, unlinkSync } from "node:fs";
import * as path from "node:path";
export const WRITE_LEDGER_VERSION = 1;
export const WRITE_LEDGER_DIR = "write-ledger";

/** One attributed write. `blob` is the sha256 of the resulting bytes (or `link:<target>`), null when absent. */
export interface WriteLedgerEntry {
	v: number;
	repo: string;
	relpath: string;
	agent: string;
	session: string;
	ts: string;
	blob: string | null;
}

/** Agent (pane) identity: explicit env first; null when unknown (never guessed). */
export function resolveLedgerAgent(env: Record<string, string | undefined>): string | null {
	for (const name of ["BR_ACTOR", "BR_AGENT_NAME", "AGENT_NAME"] as const) {
		const value = env[name]?.trim();
		if (value) return value;
	}
	return null;
}

/** Kit state root: `$XDG_STATE_HOME/omp-kit`, default `~/.local/state/omp-kit`. Null without a canonical absolute HOME. */
export function ledgerStateRoot(home: string | undefined, xdgStateHome: string | undefined): string | null {
	if (!home || !path.isAbsolute(home) || path.resolve(home) !== home) return null;
	const xdg = xdgStateHome && xdgStateHome.length > 0 ? xdgStateHome : path.join(home, ".local", "state");
	if (!path.isAbsolute(xdg) || path.resolve(xdg) !== xdg) return null;
	return path.join(xdg, "omp-kit");
}

/** Append-only per-repo ledger file. The repo root is hashed so no repo path leaks into the filename. */
export function ledgerFileFor(stateRoot: string, repoRoot: string): string {
	const digest = createHash("sha256").update(repoRoot).digest("hex");
	return path.join(stateRoot, WRITE_LEDGER_DIR, `${digest}.jsonl`);
}

export interface LedgerAppendResult {
	ok: boolean;
	durationMs: number;
}

/**
 * Append one entry. Never throws and never blocks the caller on failure:
 * failure reads as ok:false. AC4: p95 under 5 ms per tool call (measured in test).
 */
export function appendLedgerEntry(stateRoot: string, entry: WriteLedgerEntry): LedgerAppendResult {
	const started = Date.now();
	try {
		const file = ledgerFileFor(stateRoot, entry.repo);
		mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
		appendFileSync(file, `${JSON.stringify(entry)}\n`, { encoding: "utf8" });
		return { ok: true, durationMs: Date.now() - started };
	} catch {
		return { ok: false, durationMs: Date.now() - started };
	}
}

/** WLEDGERPRUNE1: a ledger file untouched this long may go once its repo is gone. */
export const LEDGER_PRUNE_GRACE_MS = 7 * 86_400_000;
const LEDGER_PRUNE_MAX_FILES = 2_000;
const LEDGER_PRUNE_MAX_REMOVALS = 250;
const LEDGER_PRUNE_HEAD_BYTES = 64 * 1024;

export interface LedgerPruneOptions {
	nowMs?: number;
	graceMs?: number;
	maxFiles?: number;
	maxRemovals?: number;
	/** Repository liveness; a test injects it, production asks the filesystem. */
	exists?: (repoRoot: string) => boolean;
}

export interface LedgerPruneResult {
	scanned: number; removed: number; kept: number; skipped: number; errors: string[];
}

function repoOfFirstRow(file: string): string | null {
	const fd = openSync(file, "r");
	try {
		const buffer = Buffer.alloc(LEDGER_PRUNE_HEAD_BYTES);
		const read = readSync(fd, buffer, 0, buffer.length, 0);
		const first = buffer.subarray(0, read).toString("utf8").split("\n")[0] ?? "";
		const parsed: unknown = JSON.parse(first);
		if (typeof parsed !== "object" || parsed === null) return null;
		const repo = (parsed as Record<string, unknown>).repo;
		return typeof repo === "string" && path.isAbsolute(repo) ? repo : null;
	} catch {
		return null;
	} finally {
		closeSync(fd);
	}
}

/**
 * Remove a ledger file only when the repo its first row names no longer exists and the file has not
 * changed for longer than the grace, so an unmounted volume keeps its attribution. Bounded per run and
 * never throws: the hourly retention body calls this and reports the counts.
 */
export function pruneDeadRepoLedgerFiles(stateRoot: string, options: LedgerPruneOptions = {}): LedgerPruneResult {
	const result: LedgerPruneResult = { scanned: 0, removed: 0, kept: 0, skipped: 0, errors: [] };
	const now = options.nowMs ?? Date.now();
	const grace = options.graceMs ?? LEDGER_PRUNE_GRACE_MS;
	const maxFiles = options.maxFiles ?? LEDGER_PRUNE_MAX_FILES;
	const maxRemovals = options.maxRemovals ?? LEDGER_PRUNE_MAX_REMOVALS;
	const exists = options.exists ?? ((repoRoot: string) => {
		try { return lstatSync(repoRoot).isDirectory(); } catch (error) {
			// Only a definite absence counts as gone: an unreadable or unstable path keeps its ledger.
			const code = error !== null && typeof error === "object" && "code" in error ? String(error.code) : "";
			return code !== "ENOENT" && code !== "ENOTDIR";
		}
	});
	const directory = path.join(stateRoot, WRITE_LEDGER_DIR);
	let handle;
	try { handle = opendirSync(directory); } catch { return result; }
	try {
		for (let entry = handle.readSync(); entry !== null && result.scanned < maxFiles; entry = handle.readSync()) {
			if (!entry.name.endsWith(".jsonl")) continue;
			result.scanned += 1;
			const file = path.join(directory, entry.name);
			try {
				const before = lstatSync(file, { bigint: true });
				if (!before.isFile() || before.isSymbolicLink()) { result.skipped += 1; continue; }
				if (Number(before.mtimeMs) > now - grace) { result.kept += 1; continue; }
				const repo = repoOfFirstRow(file);
				if (repo === null) { result.skipped += 1; continue; }
				if (exists(repo)) { result.kept += 1; continue; }
				if (result.removed >= maxRemovals) { result.kept += 1; continue; }
				const after = lstatSync(file, { bigint: true });
				if (after.dev !== before.dev || after.ino !== before.ino ||
					after.mtimeMs !== before.mtimeMs || after.size !== before.size) { result.kept += 1; continue; }
				unlinkSync(file);
				result.removed += 1;
			} catch (error) {
				result.skipped += 1;
				result.errors.push(error instanceof Error ? error.message : "LEDGER_PRUNE_IO_FAILED");
			}
		}
	} finally {
		handle.closeSync();
	}
	return result;
}

/** Every ledger row for one repo, oldest first. Malformed lines are skipped, never fatal. */
function readLedgerRows(stateRoot: string, repoRoot: string): WriteLedgerEntry[] {
	const out: WriteLedgerEntry[] = [];
	let raw: string;
	try {
		raw = readFileSync(ledgerFileFor(stateRoot, repoRoot), "utf8");
	} catch {
		return out;
	}
	for (const line of raw.split("\n")) {
		if (line.length === 0) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			continue;
		}
		if (typeof parsed !== "object" || parsed === null) continue;
		const row = parsed as Record<string, unknown>;
		if (row.v !== WRITE_LEDGER_VERSION || row.repo !== repoRoot ||
			typeof row.relpath !== "string" || typeof row.agent !== "string" ||
			typeof row.session !== "string" || typeof row.ts !== "string" ||
			!(typeof row.blob === "string" || row.blob === null)) continue;
		out.push(parsed as unknown as WriteLedgerEntry);
	}
	return out;
}

/** Last ledger entry per relpath for one repo. Malformed lines are skipped, never fatal. */
export function lastWriters(stateRoot: string, repoRoot: string): Map<string, WriteLedgerEntry> {
	const out = new Map<string, WriteLedgerEntry>();
	for (const entry of readLedgerRows(stateRoot, repoRoot)) out.set(entry.relpath, entry);
	return out;
}

/**
 * UNSAVEDAGE1 (ompkit-1ra0d.205): every ledger row for one relpath, oldest
 * first. The turn-end checkpoint needs the whole history since the path was
 * last clean, not just the last writer: any non-session row in that window
 * is doubt and skips the path.
 */
export function ledgerRowsFor(stateRoot: string, repoRoot: string, relpath: string): WriteLedgerEntry[] {
	return readLedgerRows(stateRoot, repoRoot).filter(entry => entry.relpath === relpath);
}

export type DirtyOwner =
	| { kind: "writer"; agent: string; session: string }
	| { kind: "rule" }
	| { kind: "unattributed" };

/**
 * Census ownership of one dirty path: its last ledger writer while that
 * writer is live, else the owner of record by rule. A path with no ledger
 * entry stays unattributed (bash writes are never guessed).
 */
export function resolveDirtyOwner(
	last: WriteLedgerEntry | undefined,
	isLive: (agent: string, session: string) => boolean,
): DirtyOwner {
	if (!last) return { kind: "unattributed" };
	if (isLive(last.agent, last.session)) return { kind: "writer", agent: last.agent, session: last.session };
	return { kind: "rule" };
}

/** Census a set of dirty paths against the ledger in one read. */
export function censusDirtyPaths(
	stateRoot: string,
	repoRoot: string,
	dirtyPaths: string[],
	isLive: (agent: string, session: string) => boolean,
): Map<string, DirtyOwner> {
	const writers = lastWriters(stateRoot, repoRoot);
	const out = new Map<string, DirtyOwner>();
	for (const relpath of dirtyPaths) out.set(relpath, resolveDirtyOwner(writers.get(relpath), isLive));
	return out;
}

/** True when the ledger's last writer of this path is the given session (AC3: save demand only then). */
export function isCurrentSessionWriter(last: { session: string } | undefined, sessionId: string): boolean {
	return last !== undefined && last.session === sessionId;
}

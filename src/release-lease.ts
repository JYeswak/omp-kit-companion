/**
 * release-lease.ts -- AUTORELEASE1 (ompkit-upgradeloop-qum98.19), slice 1.
 *
 * One exclusive release lease per repository and release prefix: a single small
 * file, created with `O_EXCL`, naming the owner, its pid and process start, when
 * the lease was taken, when it expires and a digest over every field. The file
 * IS the lease -- whoever holds it holds the release.
 *
 * A second issuer that finds a live lease refuses with a typed code. A lease
 * becomes claimable in exactly two ways, both provable from the record: its
 * expiry has passed, or its owner process is provably gone. A stale record is
 * claimed with one atomic rename, so two issuers can never both take it, and
 * enough concurrent claimers are handled by re-reading after a lost race.
 *
 * Nothing is unlinked or rewritten unless the on-disk digest still names this
 * holder: a live lease is never silently stolen or overwritten, in either
 * direction (a stale holder that lost its lease to a faster issuer reports
 * `RELEASE_LEASE_LOST` and changes nothing).
 */
import { createHash, randomBytes } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";
import type { Stats } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { incarnationSync, isDead, probeIncarnationSync } from "./kitlib/proc.ts";

/** `changelog.d`-style slugs, bounded: a plain release prefix such as `v` or `stable`. */
const PREFIX_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** One lease record is far smaller than this; anything larger is not a record this module wrote. */
const LEASE_MAX_BYTES = 8192;
/** Stale-claim and lost-race retries; a contended lease resolves well inside this. */
const ACQUIRE_ATTEMPTS = 4;
const RELEASE_LEASE_SCHEMA = 1;

export interface ReleaseLeaseRecord {
	schema_version: 1;
	prefix: string;
	issuer: string;
	pid: number;
	process_start: string | null;
	started_at: string;
	expires_at: string;
	digest: string;
}

/** Every field but the digest, in the one order the digest is computed over. */
type ReleaseLeaseBody = Omit<ReleaseLeaseRecord, "digest">;

export type ReleaseLeaseCode =
	| "RELEASE_LEASE_HELD"
	| "RELEASE_LEASE_LOST"
	| "RELEASE_LEASE_INVALID"
	| "RELEASE_LEASE_IO";

export class ReleaseLeaseError extends Error {
	readonly code: ReleaseLeaseCode;
	readonly evidence: { path: string } & Record<string, unknown>;
	constructor(code: ReleaseLeaseCode, path: string, detail: string, extra: Record<string, unknown> = {}) {
		super(`release-lease: ${code} ${detail}`);
		this.name = "ReleaseLeaseError";
		this.code = code;
		this.evidence = { path, ...extra };
	}
}

/** The lease lives beside the repository's own git state, so it is per checkout. */
export interface ReleaseLeaseTarget {
	/** Absolute path of the repository whose release is being issued. */
	repo: string;
	/** Release line the lease covers; two prefixes never share a lease. Default `v`. */
	prefix?: string;
	/** Absolute state directory replacing `<git dir>/omp-kit` (a worktree's shared git dir). */
	stateDir?: string;
}

export type ReleaseLeaseState =
	| { state: "absent"; path: string }
	| { state: "live"; path: string; record: ReleaseLeaseRecord }
	| { state: "stale"; path: string; record: ReleaseLeaseRecord; reason: string }
	| { state: "invalid"; path: string; detail: string };

export interface AcquireReleaseLeaseOptions extends ReleaseLeaseTarget {
	/** Non-empty one-line identity of the issuer (a seat name, a service label). */
	issuer: string;
	/** Positive lease lifetime in milliseconds. */
	ttlMs: number;
	/** Clock seam; production reads `Date.now`. */
	now?: () => number;
	/** Owner-liveness seam; production probes the recorded pid without ever signalling it. */
	ownerAlive?: (record: ReleaseLeaseRecord) => boolean;
}

export interface ReleaseLease {
	readonly path: string;
	readonly record: ReleaseLeaseRecord;
	inspect(): ReleaseLeaseState;
	/** Extend the lease; refuses `RELEASE_LEASE_LOST` once it is no longer ours. */
	refresh(ttlMs: number): ReleaseLeaseRecord;
	release(): "RELEASED" | "ALREADY_RELEASED" | "LOST";
}

function leasePrefix(prefix: string | undefined): string {
	if (prefix === undefined) return "v";
	if (!PREFIX_PATTERN.test(prefix)) throw new TypeError(`release lease prefix must match ${String(PREFIX_PATTERN)}, got ${JSON.stringify(prefix)}`);
	return prefix;
}

function leaseTtl(ttlMs: number): number {
	if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw new TypeError(`release lease ttlMs must be a positive integer, got ${String(ttlMs)}`);
	return ttlMs;
}

/** Fails closed rather than guess a path outside the checkout it was given. */
function gitStateDir(repo: string, stateDir: string | undefined): string {
	if (stateDir !== undefined) {
		if (!isAbsolute(stateDir)) throw new TypeError(`release lease stateDir must be absolute, got ${JSON.stringify(stateDir)}`);
		return stateDir;
	}
	if (!isAbsolute(repo)) throw new TypeError(`release lease repo must be absolute, got ${JSON.stringify(repo)}`);
	const dotGit = join(repo, ".git");
	let stats: Stats;
	try {
		stats = statSync(dotGit);
	} catch (error) {
		throw new ReleaseLeaseError("RELEASE_LEASE_INVALID", dotGit, `${repo} names no readable git directory`, { cause: String(error) });
	}
	// A linked worktree keeps a `gitdir:` pointer file; a plain checkout keeps a directory.
	if (stats.isDirectory()) return join(dotGit, "omp-kit");
	let pointer: string;
	try {
		pointer = readFileSync(dotGit, "utf8");
	} catch (error) {
		throw new ReleaseLeaseError("RELEASE_LEASE_INVALID", dotGit, `cannot read the worktree pointer`, { cause: String(error) });
	}
	const line = pointer.split("\n", 1)[0] ?? "";
	if (!line.startsWith("gitdir: ")) throw new ReleaseLeaseError("RELEASE_LEASE_INVALID", dotGit, "worktree pointer holds no gitdir line");
	const target = line.slice("gitdir: ".length).trim();
	if (target === "") throw new ReleaseLeaseError("RELEASE_LEASE_INVALID", dotGit, "worktree pointer names an empty git directory");
	return join(isAbsolute(target) ? target : join(repo, target), "omp-kit");
}

/** The one lease path for a target; pure, so an inspector never creates state. */
export function releaseLeasePath(target: ReleaseLeaseTarget): string {
	const prefix = leasePrefix(target.prefix);
	return join(gitStateDir(target.repo, target.stateDir), `release-lease-${prefix}.json`);
}

function leaseBody(record: ReleaseLeaseRecord): ReleaseLeaseBody {
	return {
		schema_version: 1,
		prefix: record.prefix,
		issuer: record.issuer,
		pid: record.pid,
		process_start: record.process_start,
		started_at: record.started_at,
		expires_at: record.expires_at,
	};
}

function leaseDigest(body: ReleaseLeaseBody): string {
	return createHash("sha256").update(JSON.stringify(body)).digest("hex");
}

function isoAt(ms: number): string {
	const iso = new Date(ms).toISOString();
	if (iso === "Invalid Date") throw new RangeError(`release lease cannot encode ${String(ms)} as a time`);
	return iso;
}

function buildRecord(body: ReleaseLeaseBody): ReleaseLeaseRecord {
	return { ...body, digest: leaseDigest(body) };
}

type LeaseRead =
	| { kind: "absent" }
	| { kind: "record"; record: ReleaseLeaseRecord; text: string }
	| { kind: "invalid"; detail: string };

/** Reads at most `LEASE_MAX_BYTES`; a corrupt or oversized record is never treated as free. */
function readLeaseFile(path: string): LeaseRead {
	let text: string;
	let size: number;
	try {
		size = statSync(path).size;
		if (size > LEASE_MAX_BYTES) return { kind: "invalid", detail: `record is ${size} bytes, over the ${LEASE_MAX_BYTES}-byte bound` };
		text = readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
		return { kind: "invalid", detail: `record is unreadable: ${(error as Error).message}` };
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return { kind: "invalid", detail: "record is not JSON" };
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { kind: "invalid", detail: "record is not a JSON object" };
	const keys = Object.keys(parsed).sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
	const expected = ["digest", "expires_at", "issuer", "pid", "prefix", "process_start", "schema_version", "started_at"];
	if (keys.join(",") !== expected.join(",")) return { kind: "invalid", detail: `record fields are ${keys.join(",")}` };
	const raw = parsed as Record<string, unknown>;
	if (raw.schema_version !== RELEASE_LEASE_SCHEMA) return { kind: "invalid", detail: `schema_version is ${JSON.stringify(raw.schema_version)}` };
	if (typeof raw.digest !== "string" || !/^[0-9a-f]{64}$/.test(raw.digest)) return { kind: "invalid", detail: "digest is not 64 lowercase hex digits" };
	if (typeof raw.prefix !== "string" || !PREFIX_PATTERN.test(raw.prefix)) return { kind: "invalid", detail: "prefix is not a release prefix" };
	if (typeof raw.issuer !== "string" || raw.issuer === "" || raw.issuer.length > 64 || /[\t\r\n]/.test(raw.issuer)) return { kind: "invalid", detail: "issuer is not one bounded line" };
	if (!Number.isSafeInteger(raw.pid) || (raw.pid as number) < 1) return { kind: "invalid", detail: "pid is not a positive integer" };
	if (raw.process_start !== null && (typeof raw.process_start !== "string" || raw.process_start === "")) return { kind: "invalid", detail: "process_start is neither null nor a non-empty string" };
	if (typeof raw.started_at !== "string" || !Number.isFinite(Date.parse(raw.started_at))) return { kind: "invalid", detail: "started_at is not a time" };
	if (typeof raw.expires_at !== "string" || !Number.isFinite(Date.parse(raw.expires_at))) return { kind: "invalid", detail: "expires_at is not a time" };
	const record: ReleaseLeaseRecord = {
		schema_version: 1,
		prefix: raw.prefix,
		issuer: raw.issuer,
		pid: raw.pid as number,
		process_start: raw.process_start as string | null,
		started_at: raw.started_at,
		expires_at: raw.expires_at,
		digest: raw.digest,
	};
	if (leaseDigest(leaseBody(record)) !== record.digest) return { kind: "invalid", detail: "digest does not cover the record" };
	return { kind: "record", record, text };
}

/**
 * Why this record no longer holds the release, or `null` while it still does.
 * Only a passed expiry or a provably gone owner (pid dead, reused or zombie)
 * frees a lease; an unreadable expiry or an unanswerable probe keeps it held,
 * so an undecidable record is never stolen.
 */
function staleReason(record: ReleaseLeaseRecord, nowMs: number, ownerAlive: (record: ReleaseLeaseRecord) => boolean): string | null {
	const expires = Date.parse(record.expires_at);
	if (Number.isFinite(expires) && nowMs >= expires) return `lease expired at ${record.expires_at}`;
	if (!ownerAlive(record)) return `owner pid ${record.pid} is not running`;
	return null;
}

/** The recorded owner's pid, probed without signalling; any failure reads as still alive. */
function defaultOwnerAlive(record: ReleaseLeaseRecord): boolean {
	if (record.pid <= 1) return true;
	try {
		if (record.process_start !== null) return !isDead(probeIncarnationSync({ pid: record.pid, start: record.process_start }));
		return incarnationSync(record.pid) !== null;
	} catch {
		return true;
	}
}

function ioFailure(path: string, step: string, error: unknown): ReleaseLeaseError {
	return new ReleaseLeaseError("RELEASE_LEASE_IO", path, `${step} failed: ${(error as Error).message}`, { cause: String(error) });
}

function uniqueSibling(path: string, kind: string): string {
	return `${path}.${kind}-${process.pid}-${randomBytes(4).toString("hex")}`;
}

/**
 * Writes the record at `path` only when nothing is there: `O_EXCL` decides the
 * winner of a race, and the body lands with one `write` and an `fsync`. A
 * reader that catches the file mid-write sees an invalid record and refuses,
 * so an unreadable window never reads as a free lease. False means the path
 * already existed.
 */
function createLeaseText(path: string, text: string): boolean {
	let fd: number;
	try {
		fd = openSync(path, "wx", 0o600);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
		throw ioFailure(path, "create", error);
	}
	try {
		try {
			writeSync(fd, text);
			fsyncSync(fd);
		} catch (error) {
			// Our own empty file is not a lease anyone can hold; remove it before failing closed.
			try { unlinkSync(path); } catch { /* the record never became readable */ }
			throw ioFailure(path, "write", error);
		}
	} finally {
		closeSync(fd);
	}
	return true;
}

/** Moves a stale record aside; one rename wins, so two issuers never both reclaim it. */
function claimStale(path: string): void {
	const claimed = uniqueSibling(path, "stale");
	try {
		renameSync(path, claimed);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
		throw ioFailure(path, "claim stale", error);
	}
	try { unlinkSync(claimed); } catch { /* the claim is unreachable; it is not a lease */ }
}

/** Replaces a record we still hold: staging file plus rename, never a partial write in place. */
function replaceLeaseText(path: string, text: string): void {
	const staging = uniqueSibling(path, "staging");
	let fd: number;
	try {
		fd = openSync(staging, "wx", 0o600);
	} catch (error) {
		throw ioFailure(path, "stage", error);
	}
	try {
		try {
			writeSync(fd, text);
			fsyncSync(fd);
		} catch (error) {
			throw ioFailure(path, "stage write", error);
		}
	} finally {
		closeSync(fd);
	}
	try {
		renameSync(staging, path);
	} catch (error) {
		try { unlinkSync(staging); } catch { /* staged name already gone */ }
		throw ioFailure(path, "replace", error);
	}
}

export function inspectReleaseLease(target: ReleaseLeaseTarget, nowMs = Date.now()): ReleaseLeaseState {
	const path = releaseLeasePath(target);
	const read = readLeaseFile(path);
	if (read.kind === "absent") return { state: "absent", path };
	if (read.kind === "invalid") return { state: "invalid", path, detail: read.detail };
	const reason = staleReason(read.record, nowMs, defaultOwnerAlive);
	return reason === null ? { state: "live", path, record: read.record } : { state: "stale", path, record: read.record, reason };
}

export function acquireReleaseLease(options: AcquireReleaseLeaseOptions): ReleaseLease {
	if (typeof options.issuer !== "string" || options.issuer === "" || options.issuer.length > 64 || /[\t\r\n]/.test(options.issuer))
		throw new TypeError("release lease issuer must be one non-empty line of at most 64 characters");
	const ttlMs = leaseTtl(options.ttlMs);
	const prefix = leasePrefix(options.prefix);
	const path = releaseLeasePath({ repo: options.repo, prefix, stateDir: options.stateDir });
	const now = options.now ?? Date.now;
	const alive = options.ownerAlive ?? defaultOwnerAlive;
	try {
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	} catch (error) {
		throw ioFailure(path, "mkdir", error);
	}
	const startedMs = now();
	const incarnation = incarnationSync(process.pid);
	const body: ReleaseLeaseBody = {
		schema_version: 1,
		prefix,
		issuer: options.issuer,
		pid: process.pid,
		process_start: incarnation?.start ?? null,
		started_at: isoAt(startedMs),
		expires_at: isoAt(startedMs + ttlMs),
	};
	for (let attempt = 0; attempt < ACQUIRE_ATTEMPTS; attempt++) {
		const read = readLeaseFile(path);
		if (read.kind === "invalid") throw new ReleaseLeaseError("RELEASE_LEASE_INVALID", path, `existing record is unusable: ${read.detail}`);
		if (read.kind === "record") {
			const reason = staleReason(read.record, now(), alive);
			if (reason === null) {
				throw new ReleaseLeaseError("RELEASE_LEASE_HELD", path,
					`${read.record.issuer} holds the release lease for ${read.record.prefix} from ${read.record.started_at} until ${read.record.expires_at}`,
					{ holder: read.record.issuer, pid: read.record.pid, expires_at: read.record.expires_at });
			}
			claimStale(path);
		}
		let record = buildRecord(body);
		if (!createLeaseText(path, `${JSON.stringify(record)}\n`)) continue; // another issuer won the race; re-read and judge theirs
		let live: ReleaseLeaseRecord = record;
		return {
			path,
			get record(): ReleaseLeaseRecord { return live; },
			inspect: () => inspectReleaseLease({ repo: options.repo, prefix, stateDir: options.stateDir }, now()),
			refresh: (nextTtlMs: number): ReleaseLeaseRecord => {
				const nextTtl = leaseTtl(nextTtlMs);
				const at = now();
				if (at >= Date.parse(live.expires_at))
					throw new ReleaseLeaseError("RELEASE_LEASE_LOST", path, `this lease expired at ${live.expires_at}; re-acquire before refreshing`, { expires_at: live.expires_at });
				const onDisk = readLeaseFile(path);
				if (onDisk.kind !== "record" || onDisk.record.digest !== live.digest)
					throw new ReleaseLeaseError("RELEASE_LEASE_LOST", path, `the record no longer names this issuer (${live.issuer}); nothing was rewritten`);
				record = buildRecord({ ...leaseBody(live), expires_at: isoAt(at + nextTtl) });
				// Only a live lease reaches here, and only its own holder can reach here, so the
				// replacement cannot clobber a lease another issuer legitimately holds.
				replaceLeaseText(path, `${JSON.stringify(record)}\n`);
				live = record;
				return record;
			},
			release: (): "RELEASED" | "ALREADY_RELEASED" | "LOST" => {
				const claimed = uniqueSibling(path, "release");
				try {
					renameSync(path, claimed);
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code === "ENOENT") return "ALREADY_RELEASED";
					throw ioFailure(path, "release", error);
				}
				// The claimed record is judged from its own bytes; a foreign live lease is put
				// back with an exclusive create, so releasing late can never delete one.
				const claimedRead = readLeaseFile(claimed);
				const ours = claimedRead.kind === "record" && claimedRead.record.digest === live.digest;
				if (ours) {
					try { unlinkSync(claimed); } catch { /* the claim is not at the lease path */ }
					return "RELEASED";
				}
				const text = claimedRead.kind === "record" ? claimedRead.text : "";
				if (text !== "") createLeaseText(path, text);
				try { unlinkSync(claimed); } catch { /* restored above, or superseded by a newer holder */ }
				return "LOST";
			},
		};
	}
	throw new ReleaseLeaseError("RELEASE_LEASE_HELD", path, `the lease was contended ${ACQUIRE_ATTEMPTS} times in a row`);
}

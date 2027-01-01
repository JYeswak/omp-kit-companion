import { dlopen, FFIType, read as ffiRead } from "bun:ffi";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, type BigIntStats, chmodSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, renameSync, rmdirSync, rmSync, statfsSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { getSystemErrorName } from "node:util";
import { incarnationSync, isDead, normalizeStart, probeIncarnationSync, type Incarnation, type Probe, type ProbeState } from "./kitlib/proc.ts";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { privateLock, tryPrivateLock } from "./kitlib/lock.ts";
import { loadFactor } from "./kitlib/load.ts";
import { runSync } from "./kitlib/run.ts"; import { readOnlyBrArgs } from "./kitlib/br-read.ts";
import { runSyncToFile } from "./kitlib/run-file-sink.ts";
import { rawTmpdir } from "./kitlib/tmp.ts"; import { directoryContainsGitMarker, isCheckoutKitExportRoot, pathHasGitEntry } from "./scratch-move.ts";
import { OMP_SOURCE_STAGE_LABEL, ompSourceCacheRoot, ompSourceStagingRoot } from "./omp-source-cache.ts";
import { isRealDirectoryNoFollow } from "./scratch-symlink-guards.ts";
import { ensureStateRootDir, stateRefusalPatch, stateRefusalSuffix } from "./state-root.ts";
import { coldStorageRefusal, coldStorageVolumes, coldTextHit, coldWalkHit, fleetWatchConfigPath, newColdWalkCache, onColdStorageVolume, parseProbeMounts } from "./scratch-cold-storage.ts";
export { parseProbeMounts };
import { PLAN_TREE_MS, previewStartupAllowanceMs, retryTimedPreview } from "./scratch-plan-budget.ts";
import { previewText } from "../extensions/secret-output-guard.ts";

/**
 * Scratch reaper (S2): plan/apply over operator scratch, ported from
 * zeststream-cast/scripts/lib/agent_tmp_reap.sh.
 *
 * A session directory is reapable ONLY when its six-field owner identity is gone
 * (or its PID was demonstrably reused) AND lsof reports no open descriptor.
 * Entries without that process identity (including the fleet guard's four-field
 * marker and the legacy three-field format) use idle quarantine: past 72 h they
 * move to quarantine, then the configured TTL (24 h by default) plus owner/lsof
 * rechecks must pass before deletion. Interpreter termination requires a fresh,
 * incarnation-bound proof of exclusive abandoned scratch ownership, never argv/age alone.
 */

export interface ScratchRunResult { code: number | null; stdout: string; stderr: string; timedOut?: true; truncated?: true }
export type ScratchRunner = (args: readonly string[], opts?: {
	timeoutMs?: number; env?: Record<string, string>; maxOutputBytes?: number; readStdoutFile?: (fd: number, bytes: number) => void;
	stdoutFileRoot?: string;
}) => ScratchRunResult;

export type ScratchBin = "throwaway" | "evidence" | "promote" | "hold";
export const SCRATCH_BINS: readonly ScratchBin[] = ["throwaway", "evidence", "promote", "hold"];

export interface ScratchOwner { pid: number; processStart: string | null; label: string; repo: string; createdAt: string; argv0: string | null;
	/** The durable owner: the agent and its omp session id. Both or neither; a pid alone is only an attribute of the current process. */
	agent: string | null; session: string | null;
	/**
	 * SCRATCHSIBLING1 (ompkit-fp72.120.16.214): the incarnation inside that seat that made the dir: the creating agent's
	 * own omp session id (equal to `session` when the seat's main session made it; a background `task` agent's own id,
	 * whose lease the seat's omp process holds while it runs). Only with agent and session. Absent on dirs made before
	 * it existed or by a caller whose environment named no session: those keep plain seat authority.
	 */
	creatorSession?: string;
	/** Where the dir goes when its work ends (ompkit-774u.15): absent means unbinned. A hold carries the bead that justifies it and an expiry within 14 days of creation. */
	bin: ScratchBin | null; purpose: string | null; bead: string | null; expires: string | null;
	/** Declared byte budget (ompkit-774u.15 P0): absent means unbounded. An over-budget live dir is flagged, never reaped for size alone. */
	budget: number | null;
	/**
	 * PIDIDENT1 (ompkit-a0vy1): sha256 (hex) of the capability token `scratch new` minted and returned once. Whoever
	 * presents the token may release the dir, whatever its seat or pid; the token itself is never stored. Null on dirs
	 * made before the capability, which keep today's seat-or-process rule.
	 */
	capabilitySha256: string | null }

const OWNER_FIELDS = ["pid", "process_start", "label", "repo", "created_at", "argv0"] as const;
const LEGACY_OWNER_FIELDS = ["pid", "label", "repo", "created"] as const;
const SEAT_FIELDS = ["agent", "session"] as const;
const BIN_FIELDS = ["bin", "purpose", "bead", "expires"] as const;
const BUDGET_FIELDS = ["budget"] as const;
const BUDGET_PATTERN = /^[1-9][0-9]{0,14}$/;
const CAPABILITY_FIELDS = ["capability_sha256"] as const;
const CAPABILITY_SHA256_PATTERN = /^[0-9a-f]{64}$/;
const INCARNATION_FIELDS = ["creator_session"] as const;
const ALLOWED_OWNER_FIELDS = [...OWNER_FIELDS, ...LEGACY_OWNER_FIELDS, ...SEAT_FIELDS, ...BIN_FIELDS, ...BUDGET_FIELDS, ...CAPABILITY_FIELDS, ...INCARNATION_FIELDS];
const AGENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SESSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z-]{7,63}$/;
const PURPOSE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const EXPIRES_PATTERN = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z)?$/;
const HOLD_MAX_MS = 14 * 86_400_000;
export const RELEASE_FILE = ".omp-kit-release";
const QUARANTINE_IDLE_MS = 72 * 3600 * 1000;
/** While the disk is at RECLAIM pressure (free <= 20%), an unowned dir idle this long with no open fds is
 * quarantined instead of waiting out the 72 h bound (J-2026-10-22-03: 26 GB of dead unowned exports and probe
 * homes, idle 17-50 h, held the release gate at 12% free). Quarantine stays reversible for its TTL. */
const RECLAIM_IDLE_MS = 12 * 3600 * 1000;

/** The idle bound for an unowned dir at `dir`: 12 h under RECLAIM pressure, else 72 h. Plan and apply share it. */
function unownedIdleMs(dir: string, deps: InspectDeps): number {
	return classifyScratchPressure(measureDiskFreePercent(dir, deps.statfs)) === "RECLAIM" ? RECLAIM_IDLE_MS : QUARANTINE_IDLE_MS;
}

const DEFAULT_QUARANTINE_TTL_HOURS = 24;
const MAX_QUARANTINE_TTL_HOURS = 168;
const ORPHAN_MIN_AGE_S = 3600;
export const HARNESS_SERVER_PATTERNS = ["mock-model.mjs", "external-live.mjs"];

export interface OwnerFailure { field: string | null; problem: string }

type OwnerParseResult = { owner: ScratchOwner } | { failure: OwnerFailure };

export function parseOwnerFile(text: string): ScratchOwner | null {
	const parsed = parseOwnerFileEx(text);
	return "owner" in parsed ? parsed.owner : null;
}

/** Same accept set as parseOwnerFile, but the refusal names the first failing field (ompkit-774u.15.1). */
export function parseOwnerFileEx(text: string): OwnerParseResult {
	const trimmed = text.trim();
	if (trimmed === "") return { failure: { field: null, problem: "owner file holds no fields" } };
	if (trimmed.startsWith("{")) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(trimmed);
		} catch {
			return { failure: { field: null, problem: "owner is not valid JSON" } };
		}
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
			return { failure: { field: null, problem: "owner JSON must be an object of string fields" } };
		const seen: Record<string, string> = {};
		for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
			if (!(ALLOWED_OWNER_FIELDS as readonly string[]).includes(key))
				return { failure: { field: key, problem: "is not an accepted owner field" } };
			if (typeof value !== "number" && typeof value !== "string")
				return { failure: { field: key, problem: "must be a string or number" } };
			seen[key] = String(value);
		}
		return validateOwnerFieldsEx(seen);
	}
	const seen: Record<string, string> = {};
	const contentLines = text.split("\n").filter(line => line !== "");
	const tokens = contentLines.length === 1 ? contentLines[0]!.trim().split(/[ \t]+/) : null;
	if (tokens !== null && tokens.length > 1) {
		for (const token of tokens) {
			const eq = token.indexOf("=");
			if (eq < 0) return { failure: { field: null, problem: `owner token '${token}' is not key=value` } };
			const key = token.slice(0, eq);
			const value = token.slice(eq + 1);
			if (!(ALLOWED_OWNER_FIELDS as readonly string[]).includes(key))
				return { failure: { field: key, problem: "is not an accepted owner field" } };
			if (value === "" || seen[key] !== undefined)
				return { failure: { field: key, problem: "must carry a non-empty value exactly once" } };
			seen[key] = value;
		}
		return validateOwnerFieldsEx(seen);
	}
	for (const line of text.split("\n")) {
		if (line === "") continue;
		let key: string, value: string;
		const eq = line.indexOf("=");
		if (eq >= 0) {
			key = line.slice(0, eq);
			value = line.slice(eq + 1);
			if (!(ALLOWED_OWNER_FIELDS as readonly string[]).includes(key))
				return { failure: { field: key, problem: "is not an accepted owner field" } };
			if (value === "" || /[\t\r\n]/.test(value))
				return { failure: { field: key, problem: "must carry a non-empty value with no tabs" } };
		} else {
			// Legacy text owners use `key: value` lines (e.g. `agent: X`, `bead: ompkit-yyy`).
			const colon = line.indexOf(": ");
			if (colon < 0) return { failure: { field: null, problem: `owner line '${line}' is neither key=value nor 'key: value'` } };
			key = line.slice(0, colon);
			value = line.slice(colon + 2);
			if (!(ALLOWED_OWNER_FIELDS as readonly string[]).includes(key))
				return { failure: { field: key, problem: "is not an accepted owner field" } };
			if (key === "" || value === "" || /[\t\r\n]/.test(value))
				return { failure: { field: key === "" ? null : key, problem: "must carry a non-empty value with no tabs" } };
		}
		if (seen[key] !== undefined)
			return { failure: { field: key, problem: "is repeated; each owner field appears once" } };
		seen[key] = value;
	}
	return validateOwnerFieldsEx(seen);
}

interface BinFields { bin: ScratchBin | null; purpose: string | null; bead: string | null; expires: string | null }
const NO_BIN: BinFields = { bin: null, purpose: null, bead: null, expires: null };

/** The optional bin group of an owner record, or the first failing field. A hold needs a bead and an expiry no later than 14 days after creation. */
function parseBinFields(seen: Record<string, string>, createdAt: string): BinFields | null {
	const parsed = parseBinFieldsEx(seen, createdAt);
	return "bins" in parsed ? parsed.bins : null;
}

function parseBinFieldsEx(seen: Record<string, string>, createdAt: string): { bins: BinFields } | { failure: OwnerFailure } {
	// Value checks come before the bin key itself so a bad value names its own
	// field even when the group key is missing (ompkit-774u.15.1 planted negative).
	if (seen.purpose !== undefined && !PURPOSE_PATTERN.test(seen.purpose))
		return { failure: { field: "purpose", problem: `is '${seen.purpose}', want 1-40 chars of A-Za-z0-9._- with no spaces` } };
	if (seen.bead !== undefined && !AGENT_PATTERN.test(seen.bead))
		return { failure: { field: "bead", problem: `is '${seen.bead}', want 1-64 chars of A-Za-z0-9._-` } };
	if (seen.expires !== undefined && (seen.bin !== "hold" || !EXPIRES_PATTERN.test(seen.expires) || !Number.isFinite(Date.parse(seen.expires))))
		return { failure: { field: "expires", problem: seen.bin !== "hold"
			? "needs bin 'hold'; only a hold carries an expiry"
			: `is '${seen.expires}', want YYYY-MM-DD[THH:MM[:SS[.mmm]]Z]` } };
	const bin = SCRATCH_BINS.find(candidate => candidate === seen.bin);
	if (bin === undefined)
		return { failure: { field: "bin", problem: seen.bin === undefined
			? "is missing; an owner that names bin fields needs a bin value"
			: `is '${seen.bin}', want one of ${[...SCRATCH_BINS].join("|")}` } };
	if (bin === "hold") {
		if (seen.bead === undefined) return { failure: { field: "bead", problem: "is required when bin is 'hold'" } };
		if (seen.expires === undefined) return { failure: { field: "expires", problem: "is required when bin is 'hold'" } };
		const lifetime = Date.parse(seen.expires) - Date.parse(createdAt);
		if (!Number.isFinite(lifetime) || lifetime <= 0 || lifetime > HOLD_MAX_MS)
			return { failure: { field: "expires", problem: "must be after creation and within 14 days of it" } };
	}
	return { bins: { bin, purpose: seen.purpose ?? null, bead: seen.bead ?? null, expires: seen.expires ?? null } };
}

function validateOwnerFields(seen: Record<string, string>): ScratchOwner | null {
	const parsed = validateOwnerFieldsEx(seen);
	return "owner" in parsed ? parsed.owner : null;
}

function validateOwnerFieldsEx(seen: Record<string, string>): OwnerParseResult {
	const seat = SEAT_FIELDS.filter(field => seen[field] !== undefined);
	if (seat.length === 1)
		return { failure: { field: seat[0]!, problem: "needs both 'agent' and 'session' to name the owning seat" } };
	const binned = BIN_FIELDS.filter(field => seen[field] !== undefined);
	const budgeted = BUDGET_FIELDS.filter(field => seen[field] !== undefined);
	const capable = CAPABILITY_FIELDS.filter(field => seen[field] !== undefined);
	const incarnated = INCARNATION_FIELDS.filter(field => seen[field] !== undefined);
	const base = (fields: readonly string[]): boolean => fields.every(field => seen[field] !== undefined) &&
		Object.keys(seen).length === fields.length + seat.length + binned.length + budgeted.length + capable.length + incarnated.length;
	const complete = base(OWNER_FIELDS);
	const legacy = base(LEGACY_OWNER_FIELDS);
	if (!complete && !legacy) {
		const want = (seen.process_start !== undefined || seen.created_at !== undefined || seen.argv0 !== undefined)
			? OWNER_FIELDS : LEGACY_OWNER_FIELDS;
		const missing = want.find(field => seen[field] === undefined) ?? "pid";
		return { failure: { field: missing, problem: "is missing from the owner record" } };
	}
	// Linux pid_max reaches 4194304 (7 digits); macOS stays below 100000.
	if (!/^[1-9][0-9]{0,6}$/.test(seen.pid!))
		return { failure: { field: "pid", problem: `is '${seen.pid}', want 1-7 digits with no leading zero` } };
	if (seat.length === 2 && (!AGENT_PATTERN.test(seen.agent!) || !SESSION_PATTERN.test(seen.session!))) {
		const bad = !AGENT_PATTERN.test(seen.agent!) ? "agent" : "session";
		return { failure: { field: bad, problem: `is '${seen[bad]}', want 1-64 chars of A-Za-z0-9._-` } };
	}
	const createdAt = seen.created_at ?? seen.created!;
	const loneBead = binned.length === 1 && seen.bin === undefined && seen.bead !== undefined;
	if (loneBead && !AGENT_PATTERN.test(seen.bead!))
		return { failure: { field: "bead", problem: `is '${seen.bead}', want 1-64 chars of A-Za-z0-9._-` } };
	let final: BinFields;
	if (binned.length === 0 || loneBead) {
		final = NO_BIN;
	} else {
		const checked = parseBinFieldsEx(seen, createdAt);
		if ("failure" in checked) return checked;
		final = checked.bins;
	}
	if (budgeted.length === 1 && !BUDGET_PATTERN.test(seen.budget!))
		return { failure: { field: "budget", problem: `is '${seen.budget}', want a positive integer byte count` } };
	if (capable.length === 1 && !CAPABILITY_SHA256_PATTERN.test(seen.capability_sha256!))
		return { failure: { field: "capability_sha256", problem: "want 64 lowercase hex digits (the sha256 of the capability token)" } };
	if (incarnated.length === 1) {
		if (seat.length !== 2) return { failure: { field: "creator_session", problem: "needs 'agent' and 'session': the creator is an incarnation inside a seat" } };
		if (!SESSION_PATTERN.test(seen.creator_session!))
			return { failure: { field: "creator_session", problem: `is '${seen.creator_session}', want an omp session id (8-64 chars of 0-9A-Za-z-)` } };
	}
	return { owner: { pid: Number(seen.pid), processStart: seen.process_start ?? null, label: seen.label!,
		repo: seen.repo!, createdAt, argv0: seen.argv0 ?? null,
		agent: seen.agent ?? null, session: seen.session ?? null,
		...(incarnated.length === 1 ? { creatorSession: seen.creator_session! } : {}), ...final,
		bead: final.bead ?? (loneBead ? seen.bead! : null),
		budget: budgeted.length === 1 ? Number(seen.budget) : null,
		capabilitySha256: capable.length === 1 ? seen.capability_sha256! : null } };
}

const OWNER_FIELD_SETS = "pid,process_start,label,repo,created_at,argv0 or pid,label,repo,created";

/** One-line refusal detail naming the first failing owner field plus the accepted field sets (ompkit-774u.15.1). Null when the owner parses. */
export function diagnoseOwnerFailure(ownerText: string | null): string | null {
	if (ownerText === null) return `owner file is missing or unreadable; accepted owner field sets: ${OWNER_FIELD_SETS}`;
	const parsed = parseOwnerFileEx(ownerText);
	if ("owner" in parsed) return null;
	const { field, problem } = parsed.failure;
	const head = field === null ? "owner file" : `owner field '${field}'`;
	const recovery = ownerText.trim() === ""
		? "; empty .owner may have been overwritten by archive extraction. For a finished directory, run `omp-kit scratch release DIR --legacy-owner --reason 'archive extraction clobbered .owner' --yes` without --now or --bin, then preview `omp-kit scratch plan` and confirm `omp-kit scratch apply --apply --yes`. Extract content into a child directory, never the owned root"
		: "";
	return `${head} ${problem}; accepted owner field sets: ${OWNER_FIELD_SETS}${recovery}`;
}
function hasProcessIdentity(owner: ScratchOwner): owner is ScratchOwner & { processStart: string; argv0: string } {
	return owner.processStart !== null && owner.argv0 !== null;
}

export type OwnerState = "live" | "reused" | "dead" | "live-unreachable" | "unknown";

export interface LivenessDeps {
	/** Pid-only liveness for owners that record no start (kill -0; EPERM counts alive). */
	signalAlive: (pid: number) => boolean;
	/** Pid-only liveness for owners that record no start: ps lists the pid. */
	psVisible: (pid: number) => boolean;
	/** Start string of a pid as `ps -o lstart=` prints it (trimmed, not whitespace-collapsed); null when unreadable. */
	processStart: (pid: number) => string | null;
	/**
	 * Liveness of a recorded incarnation (ompkit-5m6ej, KL09): kitlib proc's `probeIncarnationSync` unless a test plants
	 * one. Liveness evidence only, never ownership: dead, reused and zombie read dead; unknown is never dead.
	 */
	probe?: (owner: Incarnation) => Probe;
	/**
	 * True when the omp session of a named seat is held by a live process, false when nothing holds it,
	 * null when that cannot be told. The session id is the unique key; the agent name is the owner's claim.
	 */
	seatLive?: (agent: string, session: string, preview?: { snapshot: ReadonlySet<string> | null; timeoutMs: number }) => boolean | null;
}

/** Directory of the omp session-ownership leases (`<session id>.lock`, held by the live seat's process). */
export function sessionOwnersDir(env: NodeJS.ProcessEnv = process.env): string {
	return env.OMP_KIT_SESSION_OWNERS_DIR ?? join(homedir(), ".omp", "run", "session-owners");
}

function sessionOwnerLive(session: string, preview?: { snapshot: ReadonlySet<string> | null; timeoutMs: number }): boolean | null {
	if (!SESSION_PATTERN.test(session)) return null;
	const lock = join(sessionOwnersDir(), `${session}.lock`);
	try {
		const st = lstatSync(lock);
		if (!st.isFile() || st.isSymbolicLink()) return null;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? false : null;
	}
	// SCRATCHPLANBOUND1: a completed snapshot is one lsof census of every open descriptor on the machine, so
	// both presence and absence are evidence against it. Before this, every live-looking session without the
	// lock in the snapshot paid a private `lsof -t` (~1.4 s under load), which is how a 954-dir root cost
	// seconds per dir. An incomplete snapshot (null) still falls through to the per-session probe and, if that
	// is unavailable, to null.
	if (preview?.snapshot !== null && preview?.snapshot !== undefined) return preview.snapshot.has(lock);
	try {
		// lsof walks every process's descriptors. Measured 2026-11-04: 30 calls at load 18-21 on 32 cores,
		// median 2.55 s, p99 (the maximum of 30) 3.72 s, and 5 of the 30 were over the old 3 s deadline, which
		// read a live seat as UNKNOWN. 10 s (2.7x the p99) matches the ps probes below.
		const out = runSync(["lsof", "-t", "--", lock], { deadline_s: (preview?.timeoutMs ?? 10_000) / 1000, max_output_bytes: 65536 });
		if (out.timed_out || out.truncated) return null;
		if (out.rc === 0 && new TextDecoder().decode(out.stdout).trim() !== "") return true;
		return out.rc === 1 && new TextDecoder().decode(out.stderr).trim() === "" ? false : null;
	} catch {
		return null;
	}
}

export function defaultLiveness(): LivenessDeps {
	return {
		signalAlive: (pid: number): boolean => {
			try {
				process.kill(pid, 0);
				return true;
			} catch (error) {
				return (error as NodeJS.ErrnoException).code === "EPERM";
			}
		},
		psVisible: (pid: number): boolean => {
			try {
				const out = runSync(["ps", "-p", String(pid), "-o", "pid="], { deadline_s: 10, max_output_bytes: 4096 });
				return out.rc === 0 && new TextDecoder().decode(out.stdout).trim() !== "";
			} catch {
				return false;
			}
		},
		processStart: (pid: number): string | null => {
			try {
				const out = runSync(["ps", "-p", String(pid), "-o", "lstart="], { deadline_s: 10, max_output_bytes: 4096 });
				if (out.rc !== 0) return null;
				const start = new TextDecoder().decode(out.stdout).trim();
				return start === "" ? null : start;
			} catch {
				return null;
			}
		},
		probe: (owner: Incarnation): Probe => probeIncarnationSync(owner),
		seatLive: (_agent, session, preview) => sessionOwnerLive(session, preview),
	};
}

/** The pre-5m6ej pid probe, kept for pid-keyed ownership checks until it moves to kitlib proc; scratch owners use ownerIncarnationState. */
export function probeOwner(pid: number, expectedStart: string, deps: LivenessDeps): OwnerState {
	if (deps.signalAlive(pid)) {
		const current = deps.processStart(pid);
		if (current === null) return "unknown";
		return current === expectedStart ? "live" : "reused";
	}
	// kill -0 false is ambiguous: ESRCH means gone, EPERM already returned true above,
	// so recheck with ps; a visible PID is never treated as dead.
	if (deps.psVisible(pid)) return "live-unreachable";
	return "dead";
}

/**
 * The liveness state of a recorded owner incarnation through kitlib proc (`deps.probe`, else `probeIncarnationSync`).
 * Raw multi-space lstart records written before 5m6ej compare equal: the probe collapses whitespace on both sides.
 * A blank recorded start proves nothing, so it is unknown, never dead.
 */
export function ownerIncarnationState(pid: number, start: string, liveness: Pick<LivenessDeps, "probe">): ProbeState {
	if (normalizeStart(start) === "") return "unknown";
	return (liveness.probe ?? probeIncarnationSync)({ pid, start }).state;
}

/**
 * RELEASELIVE1 (ompkit-5fn07): the user registry of one scratch dir. A process that works in a dir (its TMPDIR, its
 * item storage) without always holding a file open registers its incarnation in `<dir>/.users`, so release --now and
 * the reaper see it between writes, where lsof cannot. Registration is liveness evidence only, never authority to
 * release: who may release stays the seat, the capability and the owning process.
 */
export const SCRATCH_USERS_FILE = ".users";
export interface ScratchUser { pid: number; start: string }
/** The user that keeps a dir: pid and start null when the `.users` file itself is unreadable or malformed. */
export interface ScratchUserBlock { pid: number | null; start: string | null; state: ProbeState; reason: string }

/** Users recorded in the dir; [] when there is no `.users` file; null when it is a symlink, unreadable or malformed. */
export function readScratchUsers(dir: string): ScratchUser[] | null {
	const path = join(dir, SCRATCH_USERS_FILE);
	try {
		if (!lstatSync(path).isFile()) return null;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : null;
	}
	try { return parseScratchUsers(readFileSync(path, "utf8")); } catch { return null; }
}

function parseScratchUsers(text: string): ScratchUser[] | null {
	let parsed: unknown;
	try { parsed = JSON.parse(text); } catch { return null; }
	if (parsed === null || typeof parsed !== "object" || !("version" in parsed) || parsed.version !== 1
		|| !("users" in parsed) || !Array.isArray(parsed.users)) return null;
	const out: ScratchUser[] = [];
	for (const user of parsed.users as unknown[]) {
		if (user === null || typeof user !== "object" || !("pid" in user) || !("start" in user)) return null;
		const { pid, start } = user;
		if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid < 1 || typeof start !== "string" || normalizeStart(start) === "") return null;
		out.push({ pid, start });
	}
	return out;
}

function probeUser(user: ScratchUser, liveness: Pick<LivenessDeps, "probe">): Probe | null {
	try {
		return (liveness.probe ?? probeIncarnationSync)(user);
	} catch {
		return null;
	}
}

/**
 * The first registered user that keeps the dir: one whose incarnation probes live, or unknown (unknown is never dead).
 * Dead, reused and zombie users are ignored here and pruned from the file by the next `scratch use`/`unuse`. A
 * malformed or unreadable `.users` file keeps the dir too (state unknown): evidence that cannot be read is not absence.
 */
export function blockingScratchUser(dir: string, liveness: Pick<LivenessDeps, "probe">): ScratchUserBlock | null {
	return blockingUsers(readScratchUsers(dir), liveness);
}

function blockingUsers(users: ScratchUser[] | null, liveness: Pick<LivenessDeps, "probe">): ScratchUserBlock | null {
	if (users === null) return { pid: null, start: null, state: "unknown", reason: `${SCRATCH_USERS_FILE} is unreadable or malformed` };
	for (const user of users) {
		const probe = probeUser(user, liveness);
		if (probe === null) return { pid: user.pid, start: user.start, state: "unknown", reason: "the probe refused the record" };
		if (!isDead(probe)) return { pid: user.pid, start: user.start, state: probe.state, reason: probe.evidence.reason };
	}
	return null;
}

function childCreatorSession(owner: ScratchOwner): string | undefined {
	return owner.creatorSession === owner.session ? undefined : owner.creatorSession;
}

function ownerSessionLive(owner: ScratchOwner, session: string, liveness: LivenessDeps,
	preview?: Parameters<NonNullable<LivenessDeps["seatLive"]>>[2]): boolean | null {
	if (owner.agent === null) return null;
	try { return liveness.seatLive?.(owner.agent, session, preview) ?? null; } catch { return null; }
}

/** A background task can share its seat's process, but its scratch follows its own lease. */
function childLeaseBlock(live: boolean | null): { action: "LIVE" | "SKIP"; reason: string } | null {
	return live === false ? null : live === true ? { action: "LIVE", reason: "owner-creator-session-alive" }
		: { action: "SKIP", reason: "owner-creator-session-liveness-unproven" };
}

export interface OwnerLivenessEvidence {
	state: "live" | "dead" | "unknown";
	evidence: Probe["evidence"] | { pid: number; recorded_start: null; observed_start: string | null; stat: null;
		signal0: "alive" | "esrch" | null; ps_visible: boolean | null; reason: string };
	seat?: { agent: string; session: string; state: "live" | "dead" | "unknown" };
}

/**
 * A release marker supplies authority, not proof of disuse. Child scratch follows its
 * creator lease; other scratch follows the recorded process and then the seat lease.
 * A pid that names nobody's process (0, 1) cannot be a live owner.
 */
function assessOwnerRemoval(dir: string, owner: ScratchOwner, deps: InspectDeps): {
	evidence: OwnerLivenessEvidence;
	blocked: { action: "LIVE" | "SKIP"; reason: string } | null;
} {
	const creator = childCreatorSession(owner);
	if (creator !== undefined && owner.agent !== null) {
		const live = ownerSessionLive(owner, creator, deps.liveness);
		const state = live === false ? "dead" : live === true ? "live" : "unknown";
		const evidence: OwnerLivenessEvidence = { state,
			evidence: { pid: owner.pid, recorded_start: null, observed_start: null, stat: null,
				signal0: null, ps_visible: null, reason: `creator session lease is ${state}` },
			seat: { agent: owner.agent, session: creator, state } };
		const blocked = childLeaseBlock(live);
		if (blocked !== null) return { evidence, blocked };
		const clear = lsofClearDir(deps, dir);
		return { evidence, blocked: clear === true ? null : clear === false ? { action: "LIVE", reason: "owner-released-but-open-fds-present" }
			: { action: "SKIP", reason: "lsof-evidence-unavailable" } };
	}
	if (owner.pid <= 1) {
		return { evidence: { state: "dead", evidence: { pid: owner.pid, recorded_start: null, observed_start: null,
			stat: null, signal0: null, ps_visible: false, reason: "pid names nobody's process" } }, blocked: null };
	}
	let state: OwnerLivenessEvidence["state"] = "unknown";
	let evidence: OwnerLivenessEvidence["evidence"];
	if (hasProcessIdentity(owner)) {
		const probe = probeUser({ pid: owner.pid, start: owner.processStart }, deps.liveness);
		if (probe === null) {
			evidence = { pid: owner.pid, recorded_start: owner.processStart, observed_start: null, stat: null,
				signal0: null, reason: "owner liveness probe failed" };
		} else {
			state = probe.state === "live" ? "live" : isDead(probe) ? "dead" : "unknown";
			evidence = probe.evidence;
		}
	} else {
		let signal: boolean | null = null;
		let visible: boolean | null = null;
		let start: string | null = null;
		try { signal = deps.liveness.signalAlive(owner.pid); } catch { /* unknown */ }
		try { visible = deps.liveness.psVisible(owner.pid); } catch { /* unknown */ }
		if (signal === true || visible === true) {
			try { start = deps.liveness.processStart(owner.pid); } catch { /* unknown */ }
		}
		let reused: boolean | null = null;
		if (start !== null) {
			const startMs = parsePsStart(start) ?? Date.parse(start);
			const createdMs = createdLatestMs(owner.createdAt);
			if (Number.isFinite(startMs) && createdMs !== null) reused = startMs > createdMs;
		}
		state = signal === false && visible === false ? "dead"
			: reused === true ? "dead"
				: reused === false ? "live" : "unknown";
		evidence = { pid: owner.pid, recorded_start: null, observed_start: start, stat: null,
			signal0: signal === true ? "alive" : signal === false ? "esrch" : null, ps_visible: visible,
			reason: state === "dead" ? reused === true ? "pid started after owner creation" : "pid absent from signal 0 and ps"
				: state === "live" ? "pid is present and was not proven reused" : "pid liveness or reuse is unproven" };
	}
	let proof: OwnerLivenessEvidence = { state, evidence };
	if (state !== "dead") return { evidence: proof, blocked: {
		action: state === "live" ? "LIVE" : "SKIP",
		reason: state === "live" ? "owner-alive" : "owner-liveness-unproven",
	} };
	if (owner.agent !== null && owner.session !== null) {
		let seat: boolean | null;
		try { seat = deps.liveness.seatLive?.(owner.agent, owner.session) ?? null; } catch { seat = null; }
		proof = { ...proof, seat: { agent: owner.agent, session: owner.session,
			state: seat === true ? "live" : seat === false ? "dead" : "unknown" } };
		if (seat !== false) return { evidence: proof, blocked: {
			action: seat === true ? "LIVE" : "SKIP",
			reason: seat === true ? "owner-seat-alive" : "owner-seat-liveness-unproven",
		} };
	}
	return { evidence: proof, blocked: null };
}

export function describeUserBlock(user: ScratchUserBlock): string {
	const who = user.pid === null ? SCRATCH_USERS_FILE : `pid ${user.pid} start '${normalizeStart(user.start ?? "")}'`;
	return `registered user ${who} is ${user.state} (${user.reason}); the user must finish, or run \`scratch unuse\``;
}

/**
 * RELEASELIVE1 (ompkit-5fn07): every deleter and mover holds the same `scratch-users` lock `scratch use` takes, across
 * its user check and its rename or delete, so a registration lands either before (the deleter sees the user and
 * refuses) or after (the dir is gone and `use` refuses). The deleters are synchronous, so this is a non-blocking try:
 * a busy or unavailable lock returns null and the caller refuses. The acquire is the synchronous
 * try-lock (FLAKEISOLATION1), so it cannot lose a microtask under load and a real failure keeps its code.
 */
function withScratchUsersLock<T>(dir: string, busy: (reason?: string) => T, body: () => T): T {
	// FLAKEISOLATION1 (ompkit-cjimi): this used to start the async privateLock and read its promise with
	// Bun.peek, assuming a zero-deadline acquire settles before the peek. Under a loaded runner that
	// assumption is a race: a pending promise (or any rejection — INHERIT_FAILED, an unsupported state
	// dir, a vanished lock path) silently became "users-lock-busy". The synchronous try-lock has no
	// microtask to lose: busy returns null, and a real failure throws with its own code.
	// One acquire, one answer: a typed refusal is not contention, and a busy lock is.
	const acquired = (() => {
		try {
			return { lock: tryPrivateLock({ namespace: "scratch-users", path: dir }), code: null as string | null };
		} catch (error) {
			return { lock: null, code: (error as { code?: string }).code ?? "LOCK_ERROR" };
		}
	})();
	if (acquired.code !== null) return busy(`users-lock-refused:${acquired.code}`);
	const lock = acquired.lock;
	if (lock === null) return busy("users-lock-busy");
	try {
		return body();
	} finally {
		lock.release();
	}
}

export interface ScratchUseResult { ok: boolean; dir: string; reason: string; user: ScratchUser | null; users: ScratchUser[]; pruned: ScratchUser[] }
export interface ScratchUseDeps {
	liveness: Pick<LivenessDeps, "probe">;
	/** Test seam for the registering incarnation read; defaults to kitlib `incarnationSync`. */
	incarnation?: (pid: number) => Incarnation | null;
	/** Home whose scratch roots bound the dir; defaults to `$HOME`. */
	home?: string;
}

/**
 * `scratch use DIR [--pid PID]` (register) and `scratch unuse DIR [--pid PID]` (remove every record of PID). The
 * rewrite runs under a kitlib privateLock keyed on the dir (the lock every deleter holds) and publishes with
 * atomicReplaceBytes; dead, reused and zombie records are pruned on every rewrite. Only a dir directly inside a scratch
 * root is accepted: a dir elsewhere (a quarantine entry, a repo dir) has no deleter that reads its users.
 */
export async function updateScratchUsers(path: string, pid: number, mode: "use" | "unuse", deps: ScratchUseDeps): Promise<ScratchUseResult> {
	let dir: string;
	try {
		dir = realpathSync(resolve(path));
	} catch {
		return { ok: false, dir: path, reason: "directory-unavailable", user: null, users: [], pruned: [] };
	}
	const refuse = (reason: string): ScratchUseResult => ({ ok: false, dir, reason, user: null, users: [], pruned: [] });
	if (!Number.isSafeInteger(pid) || pid < 1) return refuse("pid-invalid");
	const roots = resolveScratchRoots(deps.home ?? process.env.HOME ?? homedir(), "retirement").flatMap(root => {
		try { return [realpathSync(root)]; } catch { return []; }
	});
	if (!roots.includes(dirname(dir))) return refuse("outside-scratch-root");
	if (basename(dir).startsWith(RETIREMENT_STAGE_PREFIX)) return refuse("retirement-stage-held");
	try {
		if (!lstatSync(dir).isDirectory() || !lstatSync(join(dir, ".owner")).isFile()) return refuse("not-a-scratch-dir");
	} catch {
		return refuse("not-a-scratch-dir");
	}
	let user: ScratchUser | null = null;
	if (mode === "use") {
		let found: Incarnation | null;
		try {
			found = (deps.incarnation ?? incarnationSync)(pid);
		} catch {
			found = null;
		}
		if (found === null) return refuse("user-pid-not-running");
		user = { pid: found.pid, start: normalizeStart(found.start) };
	}
	let lock;
	try {
		lock = await privateLock({ namespace: "scratch-users", path: dir }, { deadline_s: 10 });
	} catch (error) {
		// Same contract as the deleters: a real lock failure names its code; only a timeout is contention.
		const code = (error as { code?: string }).code;
		return refuse(code === undefined || code === "DEADLINE" ? "users-lock-unavailable" : `users-lock-refused:${code}`);
	}
	try {
		// A deleter that held the lock while this call waited has removed or moved the dir: nothing to register in.
		try {
			if (!lstatSync(dir).isDirectory() || !lstatSync(join(dir, ".owner")).isFile()) return refuse("directory-unavailable");
		} catch {
			return refuse("directory-unavailable");
		}
		const current = readScratchUsers(dir);
		if (current === null) return refuse("users-file-invalid");
		const kept: ScratchUser[] = [];
		const pruned: ScratchUser[] = [];
		for (const entry of current) {
			if (entry.pid === pid && mode === "unuse") continue;
			if (user !== null && entry.pid === user.pid && normalizeStart(entry.start) === user.start) continue;
			const probe = probeUser(entry, deps.liveness);
			if (probe !== null && isDead(probe)) pruned.push(entry);
			else kept.push(entry);
		}
		if (user !== null) kept.push(user);
		try {
			atomicReplaceBytes(join(dir, SCRATCH_USERS_FILE), Buffer.from(`${JSON.stringify({ version: 1, users: kept })}\n`), { mode: 0o600, durability: "none" });
		} catch {
			return refuse("users-write-failed");
		}
		return { ok: true, dir, reason: mode === "use" ? "user-registered" : "user-removed", user, users: kept, pruned };
	} finally {
		lock.release();
	}
}

/** The calling process and its ancestors, nearest first; null when the process table cannot be read. */
export function ancestorPids(callerPid: number, run: ScratchRunner): number[] | null {
	const out = run(["ps", "-axo", "pid=,ppid="]);
	if (out.code !== 0) return null;
	const parents = new Map<number, number>();
	for (const line of out.stdout.split("\n")) {
		const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
		if (!match) continue;
		parents.set(Number(match[1]), Number(match[2]));
	}
	const chain = [callerPid];
	let current = callerPid;
	for (let depth = 0; depth < 256; depth++) {
		const parent = parents.get(current);
		if (parent === undefined || parent <= 0 || chain.includes(parent)) break;
		chain.push(parent);
		current = parent;
	}
	return chain;
}

function scratchShellProcess(pid: number, run: ScratchRunner): { parent: number; command: string; args: string } | null {
	if (pid <= 1) return null;
	const observed = run(["ps", "-ww", "-p", String(pid), "-o", "ppid=,comm=,args="]);
	if (observed.code !== 0) return null;
	const row = /^(\d+)[ \t]+(\S+)[ \t]([\s\S]*)$/.exec(observed.stdout.trim());
	return row ? { parent: Number(row[1]), command: row[2]!, args: row[3]! } : null;
}

/** Bash can leave a fork of the invoking shell waiting for the CLI. Skip
 * exactly that matching fork; never skip dissimilar shells or wrappers. */
function printDirOwnerPid(run: ScratchRunner): number {
	const pid = process.ppid;
	const caller = scratchShellProcess(pid, run);
	if (caller === null) return process.pid;
	const shell = basename(caller.command);
	if (!["bash", "sh", "dash", "zsh", "ksh", "fish"].includes(shell)) return process.pid;
	if (shell === "bash" || (process.platform === "darwin" && shell === "sh")) {
		const outer = scratchShellProcess(caller.parent, run);
		if (outer && outer.command === caller.command && outer.args === caller.args) return caller.parent;
	}
	return pid;
}

export interface SeatIdentity {
	agent: string | null;
	/** Every omp session lease held by the caller's ancestors (the main session, advisors, subagents). */
	sessions: string[];
	/** The one main session, or null when it cannot be told apart. */
	main: string | null;
	/**
	 * SCRATCHSIBLING1 (ompkit-fp72.120.16.214): the omp session the calling agent itself runs in, as omp hands it to
	 * its tools (PI_SESSION_ID, else the id in PI_SESSION_FILE's header). A background `task` agent runs inside the
	 * seat's omp process, so its ancestry and leases are the lead's; only this names which incarnation is calling.
	 * Absent when the environment names none: such a caller is no incarnation, so it keeps seat authority only over dirs
	 * that record no creator and dirs whose creator's lease is no longer held.
	 */
	own?: string;
}

function sessionIdOf(path: string, kind: "lock" | "transcript"): string | null {
	const parts = path.split("/");
	const name = parts[parts.length - 1] ?? "";
	let id: string | null = null;
	if (kind === "lock" && parts[parts.length - 2] === "session-owners" && name.endsWith(".lock")) id = name.slice(0, -".lock".length);
	// A main transcript is <sessions>/<project>/<timestamp>_<id>.jsonl; advisors nest one directory deeper.
	if (kind === "transcript" && parts[parts.length - 3] === "sessions" && name.endsWith(".jsonl") && name.includes("_"))
		id = name.slice(name.lastIndexOf("_") + 1, -".jsonl".length);
	return id !== null && SESSION_PATTERN.test(id) ? id : null;
}

/** Bytes of a transcript head that hold its `type: session` record (after the padded title record). */
const SESSION_FILE_HEAD_BYTES = 8192;

/**
 * The calling agent's own omp session (SCRATCHSIBLING1): PI_SESSION_ID, which omp's bash tool sets from its session
 * manager, else the `type: session` id in the head of PI_SESSION_FILE (eval kernels get only the file). Null when
 * neither names a well-formed id. Self-identification only: a lease decides whether that incarnation is live.
 */
function ownSessionClaim(env: NodeJS.ProcessEnv): string | null {
	const direct = env.PI_SESSION_ID?.trim();
	if (direct) return SESSION_PATTERN.test(direct) ? direct : null;
	const file = env.PI_SESSION_FILE?.trim();
	if (!file || !isAbsolute(file)) return null;
	let head: string;
	try {
		const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
		try {
			const bytes = Buffer.alloc(SESSION_FILE_HEAD_BYTES);
			head = bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, 0)).toString("utf8");
		} finally {
			closeSync(fd);
		}
	} catch {
		return null;
	}
	for (const line of head.split("\n")) {
		let record: unknown;
		try { record = JSON.parse(line); } catch { continue; }
		if (typeof record === "object" && record !== null && (record as Record<string, unknown>).type === "session") {
			const id = (record as Record<string, unknown>).id;
			return typeof id === "string" && SESSION_PATTERN.test(id) ? id : null;
		}
	}
	return null;
}

/**
 * Who is calling: the host agent name (AGENT_NAME, else BR_ACTOR, else BR_AGENT_NAME), the omp sessions whose
 * lease a process in the caller's ancestry holds open, and the session the calling agent itself runs in. Read-only:
 * ps, lsof and the head of the caller's own transcript.
 */
export function callerSeat(run: ScratchRunner, env: NodeJS.ProcessEnv = process.env, pid: number = process.pid): SeatIdentity {
	const agent = [env.AGENT_NAME, env.BR_ACTOR, env.BR_AGENT_NAME].map(value => value?.trim()).find(value => value !== undefined && AGENT_PATTERN.test(value)) ?? null;
	const claim = ownSessionClaim(env);
	const own = claim === null ? {} : { own: claim };
	const chain = ancestorPids(pid, run)?.filter(ancestor => ancestor > 1);
	if (chain === undefined) return { agent, sessions: [], main: null, ...own };
	const out = run(["lsof", "-a", "-p", chain.join(","), "-Fn"], { timeoutMs: LSOF_TIMEOUT_MS });
	if (out.code === null) return { agent, sessions: [], main: null, ...own };
	const locks = new Set<string>();
	const transcripts = new Set<string>();
	for (const line of out.stdout.split("\n")) {
		if (!line.startsWith("n")) continue;
		const lock = sessionIdOf(line.slice(1), "lock");
		if (lock !== null) locks.add(lock);
		const transcript = sessionIdOf(line.slice(1), "transcript");
		if (transcript !== null) transcripts.add(transcript);
	}
	const sessions = [...locks];
	const both = sessions.filter(id => transcripts.has(id));
	const main = both.length === 1 ? both[0]! : both.length === 0 && sessions.length === 1 ? sessions[0]! : null;
	return { agent, sessions, main, ...own };
}
/**
 * Omp sessions whose lease a process in the given pid's ancestry holds open
 * (SCRATCHOWN1 ompkit-1dnwk). Read-only: ps and lsof. Empty when no ancestor
 * holds a lease or the tables cannot be read. A pid's agent name is NOT
 * recoverable here — session leases are 0-byte locks — so attribution past
 * the session id comes from the owner's own record.
 */
export function seatSessionsOfPid(pid: number, run: ScratchRunner): string[] {
	const chain = ancestorPids(pid, run)?.filter(ancestor => ancestor > 1);
	if (chain === undefined) return [];
	const out = run(["lsof", "-a", "-p", chain.join(","), "-Fn"], { timeoutMs: LSOF_TIMEOUT_MS });
	if (out.code === null) return [];
	const locks = new Set<string>();
	for (const line of out.stdout.split("\n")) {
		if (!line.startsWith("n")) continue;
		const lock = sessionIdOf(line.slice(1), "lock");
		if (lock !== null) locks.add(lock);
	}
	return [...locks];
}

/** What an owner record attributes to: the seat and whether that seat is live. */
export interface AttributedOwnerSeat { agent: string | null; sessions: string[]; seatLive: boolean | null }

/**
 * Attribute any structured owner to its seat (SCRATCHOWN1 ompkit-1dnwk): a
 * seated record names its agent and session, resolved through seatLive; a
 * pid-only record resolves its holder's ancestry to the session leases it
 * holds, which is direct evidence of a live seat. `seatLive` is false when no
 * seat attributes — a live pid outside any session is live by the pid rule
 * but names no seat to nudge, and a dead holder names none to keep — and
 * null only when a named seat's liveness is unprovable. Reap decisions stay
 * with inspectSession; this never weakens them.
 */
export function attributeOwnerSeat(owner: ScratchOwner, deps: Pick<LivenessDeps, "seatLive"> & { run: ScratchRunner }): AttributedOwnerSeat {
	if (owner.agent !== null && owner.session !== null) {
		return { agent: owner.agent, sessions: [owner.session],
			seatLive: deps.seatLive?.(owner.agent, owner.session) ?? null };
	}
	const sessions = seatSessionsOfPid(owner.pid, deps.run);
	return { agent: null, sessions, seatLive: sessions.length > 0 };
}

const PS_MONTHS: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
	Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

/**
 * Parse `ps -o lstart=` ctime output ("Mon Oct  5 13:27:00 2026") to epoch ms; null when unparseable.
 * ps prints the start in the local time zone, so it is read as local time: reading it as UTC put a
 * live process's start hours late on any host east of UTC, after its owner file was created, and
 * the reaper then judged the live owner's pid reused (ompkit-ltawi, Europe/Berlin workers).
 */
export function parsePsStart(text: string): number | null {
	const match = /^[A-Z][a-z]{2} ([A-Z][a-z]{2})\s+(\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/.exec(text.trim());
	if (!match) return null;
	const month = PS_MONTHS[match[1]!];
	if (month === undefined) return null;
	const ms = new Date(Number(match[6]), month, Number(match[2]), Number(match[3]), Number(match[4]), Number(match[5])).getTime();
	return Number.isNaN(ms) ? null : ms;
}

function isSymlink(path: string): boolean {
	try {
		return lstatSync(path).isSymbolicLink();
	} catch {
		return false;
	}
}

/** true = no open descriptors; false = open descriptors present; null = lsof evidence unavailable. */
export function lsofClear(dir: string, run: ScratchRunner, timeoutMs = 0): boolean | null {
	let out: ScratchRunResult;
	try {
		out = timeoutMs > 0 ? run(["lsof", "+D", dir], { timeoutMs }) : run(["lsof", "+D", dir]);
	} catch {
		return null;
	}
	// LSOFCENSUS1 (ompkit-jp6m7): lsof answers `lsof: status error on <path>: No such file or directory`
	// (plus its version banner) when the directory is already gone, exit 1, and the blanket stderr rule below
	// read that as unavailable evidence. The scheduled reaper then failed the same two retired quarantine
	// entries on every run (`lsof-unavailable`, exit 1) and its SERVICE row stayed RED for days.
	// Narrow on purpose (review, 2026-12-17): the error must name THIS dir, the capture must be complete and
	// unclipped, and stdout must hold no descriptor rows. `lsof +D` walks the tree, so a child that vanishes
	// mid-scan prints the same status error while still listing open fds on stdout — that is not a proof.
	const absent = /^lsof: status error on (.+): No such file or directory$/m.exec(out.stderr);
	if (absent !== null && absent[1] === dir && out.stdout.trim() === "" && out.timedOut !== true && out.truncated !== true) return true;
	if ((out.code !== 0 && out.code !== 1) || out.stderr !== "") return null;
	const text = out.stdout;
	if (text.includes("command not found") || /lsof:.*(not found|No such file)/i.test(text)) return null;
	if (out.stdout.trim() === "") {
		if (/^lsof:/m.test(text)) return null;
		return out.code === 1 ? true : null;
	}
	if (/^lsof:/m.test(text)) return null;
	return false;
}

function lsofInodeWarning(stderr: string, dir: string): string {
	const prefix = "lsof: WARNING: can't opendir(";
	const suffix = "): Permission denied";
	for (const line of stderr.split("\n")) {
		if (!line.startsWith(prefix) || !line.endsWith(suffix)) continue;
		const path = line.slice(prefix.length, -suffix.length);
		if (!path.startsWith(dir + sep)) continue;
		const child = path.slice(dir.length + 1);
		if (child !== "" && resolve(dir, child) === path)
			return `final inode proof: permission denied at ${JSON.stringify(previewText(child, 350))}`;
	}
	return "final inode proof: lsof reported a warning or error";
}

type LsofInodeFailure = (detail: string, timedOut?: boolean) => void;
/** Inode-aware veto for descriptors opened through a different hard link. */
function lsofInodeFields(dir: string, run: ScratchRunner, timeoutMs: number, onFailure?: LsofInodeFailure): string | null {
	try {
		const out = run(["lsof", "-nP", "-O", "+w", "-x", "f", "-F0p", "+D", dir], { timeoutMs });
		if (out.timedOut || out.truncated || out.stderr !== "" || (out.code !== 0 && out.code !== 1)) {
			onFailure?.(out.timedOut ? `final inode proof timed out (${timeoutMs} ms)`
				: out.truncated ? "final inode proof output was truncated"
				: out.stderr !== "" ? lsofInodeWarning(out.stderr, dir)
				: `final inode proof: lsof exited ${String(out.code)}`, out.timedOut);
			return null;
		}
		if (out.stdout !== "" || out.code === 1) return out.stdout;
		onFailure?.("final inode proof: lsof exited 0 without descriptor evidence");
		return null;
	} catch {
		onFailure?.("final inode proof: lsof could not be run");
		return null;
	}
}

function lsofInodePids(dir: string, run: ScratchRunner, timeoutMs: number): readonly number[] | null {
	const fields = lsofInodeFields(dir, run, timeoutMs);
	if (fields === null) return null;
	const pids: number[] = [];
	let offset = 0;
	while (offset < fields.length) {
		const end = fields.indexOf("\0\n", offset);
		if (end < 0) return null;
		const field = fields.slice(offset, end);
		if (/^p[1-9][0-9]*$/.test(field)) {
			const pid = Number(field.slice(1));
			if (!Number.isSafeInteger(pid)) return null;
			pids.push(pid);
		} else if (pids.length === 0 || !/^f(?:[0-9]+|[a-zA-Z]+)$/.test(field)) return null;
		offset = end + 2;
	}
	return pids;
}

function lsofInodesClear(dir: string, run: ScratchRunner, timeoutMs: number, onFailure?: LsofInodeFailure): boolean | null {
	// Only zero bytes prove absence. Nonempty output can veto retirement but
	// cannot identify a holder for signaling without the strict PID parser.
	const fields = lsofInodeFields(dir, run, timeoutMs, onFailure);
	return fields === null ? null : fields === "";
}

type ScopedLsof = (dir: string, timeoutMs?: number, ...priorPaths: string[]) => readonly number[] | null;
const LSOF_FILE_CAP_BYTES = 64 * 1024 * 1024;

// TMPDIR may be the dir being retired, or a descendant that vanished at rename.
// Use the nearest existing ancestor outside every known target.
function lsofSpoolRoot(excluded: ReadonlySet<string>, otherTargets?: ReadonlySet<string>): string | undefined {
	for (let base = resolve(rawTmpdir());;) {
		try {
			const canonical = realpathSync(base);
			let inside = false;
			for (const path of base === canonical ? [base] : [base, canonical]) {
				for (let ancestor = path;; ancestor = dirname(ancestor)) {
					if (excluded.has(ancestor) || otherTargets?.has(ancestor) || basename(ancestor).startsWith(RETIREMENT_STAGE_PREFIX)) {
						inside = true;
						break;
					}
					if (dirname(ancestor) === ancestor) break;
				}
				if (inside) break;
			}
			if (!inside && statSync(canonical).isDirectory()) return canonical;
		} catch { /* A staged-away TMPDIR has an existing parent. */ }
		const parent = dirname(base);
		if (parent === base) return undefined;
		base = parent;
	}
}

/** Read the complete name stream, retaining no unrelated names or raw output in memory. */
function visitLsofNames(run: ScratchRunner, timeoutMs: number, excluded: ReadonlySet<string>,
	visit: (path: string, pid: number) => void, otherTargets?: ReadonlySet<string>): boolean {
	const deadline = performance.now() + timeoutMs;
	let bytes = -1;
	try {
		const stdoutFileRoot = lsofSpoolRoot(excluded, otherTargets);
		if (stdoutFileRoot === undefined) return false;
		// lsof -O disables forked kernel probes, so the bounded runner owns only one leaf.
		const out = run(["lsof", "-nP", "-O", "+w", "-Fn"], { timeoutMs, stdoutFileRoot, readStdoutFile: (fd, size) => {
			bytes = size;
			const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
			const buffer = Buffer.allocUnsafe(64 * 1024);
			let tail = "", pid: number | null = null;
			for (let position = 0; position < size;) {
				if (performance.now() >= deadline) throw new Error("lsof snapshot read timed out");
				const count = Math.min(buffer.length, size - position);
				if (readSync(fd, buffer, 0, count, position) !== count) throw new Error("short lsof snapshot read");
				position += count;
				const block = tail + decoder.decode(buffer.subarray(0, count), { stream: true });
				let start = 0, end: number;
				while ((end = block.indexOf("\n", start)) !== -1) {
					const line = block.slice(start, end);
					start = end + 1;
					switch (line[0]) {
						case "p":
							pid = Number(line.slice(1));
							if (!/^p[1-9][0-9]*$/.test(line) || !Number.isSafeInteger(pid)) throw new Error("invalid lsof PID");
							break;
						case "f":
							if (pid === null || line.length === 1) throw new Error("invalid lsof descriptor");
							break;
						case "n": {
							// Native lsof emits bare n for nameless descriptors (e.g. pipes).
							if (pid === null) throw new Error("lsof name without a process");
							if (line[1] === "/") visit(line.slice(1), pid);
							break;
						}
						default: throw new Error("unparseable lsof field");
					}
				}
				tail = block.slice(start);
				if (tail.length >= buffer.length) throw new Error("oversized lsof field");
			}
			if (tail !== "" || decoder.decode() !== "") throw new Error("incomplete lsof field");
		} });
		return !out.timedOut && !out.truncated && (out.code === 0 || out.code === 1) && out.stderr === "" &&
			bytes >= 0 && (bytes > 0 || out.code === 1) && performance.now() <= deadline;
	} catch {
		return false;
	}
}

function scopedLsofPids(dir: string, run: ScratchRunner, timeoutMs = LSOF_TIMEOUT_MS,
	priorPaths: readonly string[] = [], otherTargets?: ReadonlySet<string>): readonly number[] | null {
	const names = [dir, ...priorPaths].map(path => ({ path, prefix: `${path}/`, deleted: `${path} (deleted)` }));
	const pids = new Set<number>();
	const complete = visitLsofNames(run, timeoutMs, new Set([dir, ...priorPaths]), (path, pid) => {
		for (const name of names) {
			if (path === name.path || path === name.deleted || path.startsWith(name.prefix)) {
				pids.add(pid);
				break;
			}
		}
	}, otherTargets);
	return complete ? [...pids] : null;
}

// Share the fresh-name quota and elapsed budget across expiry, rename, and signal.
// Each inode walk is time-bounded by the same remaining window, but costs no name slot.
const SCOPED_LSOF_MAX_PROBES = 32;
const SCOPED_LSOF_TOTAL_MS = 90_000;
const SCOPED_LSOF_SCAN_PROBES = 8;
const SCOPED_LSOF_SCAN_MS = 35_000;

interface LsofProbeBudget {
	claim(timeoutMs: number): number;
	remaining(): number;
	canProbe(): boolean;
}

function makeLsofProbeBudget(deadlineMs = Infinity): LsofProbeBudget {
	let end: number | undefined;
	let used = 0;
	const remaining = () => {
		const now = performance.now();
		end ??= now + Math.min(SCOPED_LSOF_TOTAL_MS, deadlineMs - Date.now());
		return Math.floor(end - now);
	};
	return {
		remaining,
		canProbe: () => used < SCOPED_LSOF_MAX_PROBES && remaining() > 0,
		claim: timeout => {
			const limit = Math.min(timeout, remaining());
			if (limit <= 0 || used >= SCOPED_LSOF_MAX_PROBES) return 0;
			used++;
			return limit;
		},
	};
}

function bulkScopedLsof(run: ScratchRunner, deadlineMs = Infinity, candidates?: ReadonlySet<string>,
	budget = makeLsofProbeBudget(deadlineMs), spoolTargets = candidates, includesChild?: (path: string) => boolean,
	scanProbes = SCOPED_LSOF_SCAN_PROBES) {
	const includes = (path: string) => candidates?.has(path) === true || includesChild?.(path) === true;
	const scanEnd = performance.now() + SCOPED_LSOF_SCAN_MS;
	let scans = 0;
	const observed = new Map<string, readonly number[] | null>();
	// One file-backed listing serves discovery; mutation never reuses its projection.
	let projected: Map<string, Set<number>> | null | undefined;
	const canScan = () => scans < scanProbes && performance.now() < scanEnd && budget.canProbe();
	const probe: ScopedLsof = (dir, timeout = LSOF_TIMEOUT_MS, ...priorPaths) => {
		const limit = underBlockedMount(dir) ? 0 : budget.claim(timeout);
		return limit > 0 ? scopedLsofPids(dir, run, limit, priorPaths, spoolTargets) : null;
	};
	const scan: ScopedLsof = dir => {
		if (observed.has(dir)) return observed.get(dir) ?? null;
		const remaining = Math.floor(scanEnd - performance.now());
		if (remaining <= 0 || !canScan()) return null;
		scans++;
		if (projected === undefined && candidates !== undefined) {
			const limit = budget.claim(Math.min(LSOF_TIMEOUT_MS, remaining));
			if (limit <= 0) return null;
			const matches = new Map<string, Set<number>>();
			const complete = visitLsofNames(run, limit, candidates, (path, pid) => {
				if (path.endsWith(" (deleted)")) {
					const removed = path.slice(0, -" (deleted)".length);
					if (includes(removed)) {
						let pids = matches.get(removed);
						if (pids === undefined) matches.set(removed, pids = new Set());
						pids.add(pid);
					}
				}
				for (let end = path.length; end > 0; end = path.lastIndexOf("/", end - 1)) {
					const ancestor = path.slice(0, end);
					if (!includes(ancestor)) continue;
					let pids = matches.get(ancestor);
					if (pids === undefined) matches.set(ancestor, pids = new Set());
					pids.add(pid);
				}
			}, spoolTargets);
			projected = complete ? matches : null;
		}
		const pids = underBlockedMount(dir) ? null : projected === undefined ? probe(dir, Math.min(LSOF_TIMEOUT_MS, remaining))
			: projected === null || !includes(dir) ? null : [...(projected.get(dir) ?? [])];
		observed.set(dir, pids);
		return pids;
	};
	return { canScan, canProbe: budget.canProbe, probe, scan, observed };
}

export const LSOF_TIMEOUT_MS = 15000;

/**
 * System-wide open-file evidence instead of a recursive walk of every dir.
 * Under load, retry an expired default window once; a missing or incomplete
 * snapshot still returns null. `onFailure` carries the producer diagnostic.
 */
function takeLsofPipeSnapshot(run: ScratchRunner, timeoutMs?: number, onFailure?: (why: string) => void): Set<string> | null {
	const failed = (why: string): null => {
		onFailure?.(why);
		return null;
	};
	const deadlineMs = timeoutMs ?? Math.ceil(LSOF_TIMEOUT_MS * loadFactor());
	const argv = ["lsof", "-nP", "-Fn"];
	const options = { ...(deadlineMs > 0 ? { timeoutMs: deadlineMs } : {}), maxOutputBytes: LSOF_FILE_CAP_BYTES };
	let out: ScratchRunResult;
	try {
		out = run(argv, options);
		if (out.timedOut && timeoutMs === undefined && deadlineMs > LSOF_TIMEOUT_MS)
			out = run(argv, options);
	} catch (error) {
		return failed(`threw: ${(error instanceof Error ? error.message : String(error)).slice(0, 160)}`);
	}
	if (out.timedOut) return failed(`lsof-timeout deadline_ms=${deadlineMs}`);
	if (out.truncated) return failed(`lsof-output-truncated rc=${String(out.code)} stderr=${JSON.stringify(out.stderr.slice(0, 160))}`);
	if ((out.code !== 0 && out.code !== 1) || out.stderr !== "")
		return failed(`rc=${String(out.code)} stderr=${JSON.stringify(out.stderr.slice(0, 160))}`);
	const text = out.stdout;
	if (text.includes("command not found") || /lsof:.*(not found|No such file)/i.test(text) || /^lsof:/m.test(text))
		return failed(`rc=${String(out.code)} stdout=${JSON.stringify(text.slice(0, 160))}`);
	const paths = new Set<string>();
	let hasProcessOrPath = false;
	for (const line of text.split("\n")) {
		if (line === "") continue;
		if (line.startsWith("n/")) {
			paths.add(line.slice(1));
			hasProcessOrPath = true;
		} else if (/^p[1-9][0-9]*$/.test(line)) {
			hasProcessOrPath = true;
		} else if (line[0] !== "n" && (line[0] !== "f" || line.length < 2)) {
			return failed(`rc=${String(out.code)} unparseable stdout=${JSON.stringify(text.slice(0, 160))}`);
		}
	}
	if (text !== "" && !hasProcessOrPath)
		return failed(`rc=${String(out.code)} unparseable stdout=${JSON.stringify(text.slice(0, 160))}`);
	return paths;
}

/** Full-name consumers can recover from pipe overflow without weakening completeness. */
export function takeLsofSnapshot(run: ScratchRunner, timeoutMs?: number, onFailure?: (why: string) => void): Set<string> | null {
	let failure: string | undefined;
	const snapshot = takeLsofPipeSnapshot(run, timeoutMs, why => { failure = why; });
	if (snapshot !== null) return snapshot;
	if (failure?.startsWith("lsof-output-truncated") && (timeoutMs ?? LSOF_TIMEOUT_MS) > 0) {
		const paths = new Set<string>();
		if (visitLsofNames(run, timeoutMs ?? LSOF_TIMEOUT_MS, new Set(), path => { paths.add(path); }))
			return paths;
	}
	if (failure !== undefined) onFailure?.(failure);
	return null;
}

/** Same safety meaning as lsofClear against a snapshot: any open file at or under the dir means held. */
export function snapshotClear(snapshot: Set<string> | null, dir: string): boolean | null {
	if (snapshot === null) return null;
	const prefix = dir.endsWith("/") ? dir : `${dir}/`;
	const removed = `${dir} (deleted)`;
	for (const path of snapshot) {
		if (path === dir || path === removed || path.startsWith(prefix)) return false;
	}
	return true;
}

/** Snapshot when the invocation provides one, otherwise the legacy per-dir walk. */
function lsofClearDir(deps: InspectDeps, dir: string, ...priorPaths: string[]): boolean | null {
	if (deps.lsofSnapshot === null && deps.scopedLsof !== undefined) {
		const pids = deps.scopedLsof(dir, undefined, ...priorPaths);
		return pids === null ? null : pids.length === 0;
	}
	const snapshot = deps.lsofSnapshot;
	if (snapshot !== undefined) {
		const clear = snapshotClear(snapshot, dir);
		return clear === true ? priorPaths.every(path => snapshotClear(snapshot, path) === true) : clear;
	}
	return lsofClear(dir, deps.run, deps.lsofTimeoutMs ?? LSOF_TIMEOUT_MS);
}

/** Load-scaled per-proof deadline: the 15 s quiet-host window times the clamped host-load factor (1..4), so a loaded host grants headroom instead of failing every proof. An explicit deps.lsofTimeoutMs stays exact. */
function scaledLsofMs(deps: ApplyDeps): number {
	return deps.lsofTimeoutMs ?? Math.ceil(LSOF_TIMEOUT_MS * loadFactor());
}


/** Systemic open-file evidence exists when the run census succeeded. A per-row timeout then defers the row; only a missing census fails the run. */
function lsofSystemicOk(deps: ApplyDeps): boolean {
	return deps.lsofSnapshot instanceof Set;
}

/** Every mutation takes one fresh name census: a census taken before a rename can miss an unlinked FD, so mutation never reuses the run census. The proof is deadline-bounded but never quota-bounded: the shared probe budget caps judging, not mutation safety, so an exhausted budget must not turn every remaining row unknown. */
function scratchRetirementNamesClear(deps: ApplyDeps, dir: string, priorPaths: readonly string[]): boolean | null {
	const timeoutMs = Math.min(scaledLsofMs(deps), (deps.deadlineMs ?? Infinity) - Date.now());
	if (timeoutMs <= 0 || underBlockedMount(dir)) return null;
	if (deps.lsofSnapshot !== null) {
		const snapshot = takeLsofPipeSnapshot(deps.run, timeoutMs);
		if (snapshot !== null)
			return snapshotClear(snapshot, dir) === true && priorPaths.every(path => snapshotClear(snapshot, path) === true);
	}
	const remaining = Math.min(timeoutMs, (deps.deadlineMs ?? Infinity) - Date.now());
	if (remaining <= 0) return null;
	if (deps.scopedLsof === undefined && deps.lsofSnapshot === null) return null;
	const pids = deps.scopedLsof === undefined
		? scopedLsofPids(dir, deps.run, remaining, priorPaths) : deps.scopedLsof(dir, remaining, ...priorPaths);
	return pids === null ? null : pids.length === 0;
}

/** Neither the name observation nor the inode walk can replace the other. The inode walk is deadline-bounded, never quota-bounded: the shared probe budget caps judging, not mutation safety. */
function scratchRetirementClear(deps: ApplyDeps, dir: string, ...priorPaths: string[]): boolean | null {
	const namesClear = scratchRetirementNamesClear(deps, dir, priorPaths);
	if (namesClear === false) return false;
	const timeoutMs = Math.min(scaledLsofMs(deps), (deps.deadlineMs ?? Infinity) - Date.now());
	const inodesClear = timeoutMs > 0 ? lsofInodesClear(dir, deps.run, timeoutMs) : null;
	if (inodesClear === false) return false;
	return namesClear === true ? inodesClear : null;
}

export function defaultRunner(args: readonly string[], opts?: Parameters<ScratchRunner>[1]): ScratchRunResult {
	try {
		const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
		const options = { deadline_s: (opts?.timeoutMs ?? 30_000) / 1000, max_output_bytes: opts?.maxOutputBytes ?? 8 * 1024 * 1024,
			env: args[0] === "ps" ? { ...env, LC_ALL: "C" } : { ...env, ...(opts?.env ?? {}) } };
		const child = opts?.readStdoutFile === undefined ? runSync(args, options)
			: runSyncToFile(args, { ...options, max_stdout_bytes: LSOF_FILE_CAP_BYTES, stdout_file_root: opts.stdoutFileRoot }, opts.readStdoutFile);
		// Decide empty streams from their raw lengths, and preserve even a BOM-only stream.
		const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
		return { code: child.timed_out || child.truncated ? null : child.rc,
			stdout: child.stdout.byteLength === 0 ? "" : decoder.decode(child.stdout),
			stderr: child.stderr.byteLength === 0 ? "" : decoder.decode(child.stderr),
			...(child.timed_out ? { timedOut: true } : {}), ...(child.truncated ? { truncated: true } : {}) };
	} catch (error) {
		return { code: 127, stdout: "", stderr: error instanceof Error ? error.message : String(error) };
	}
}

export function readText(path: string): string | null {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return null;
	}
}

export type ScratchAction = "REAP" | "QUARANTINE" | "DELETE" | "LIVE" | "SKIP";

export interface ScratchVerdict { dir: string; action: ScratchAction; reason: string; owner: ScratchOwner | null; sizeBytes: number; cause?: "permission" | "immutable-flag" | "open-fd" | "lsof-unavailable" | "unknown" | "delete-leftover" | "state-root-refused";

	/** The OS error that failed this action (e.g. "EACCES: permission denied, mkdir '/...'"). Present only on failed mutations; a refusal never carries one. */
	error?: string;
	/** Final process and seat proof attached to reaper decisions about an owned directory. */
	ownerLiveness?: OwnerLivenessEvidence;
	/** Ownership diagnosis and recovery, without granting release authority. */
	detail?: string }

/** An OS error as a stable verdict string: the errno plus the platform message (which already names the syscall and path). */
export function osErrorText(error: unknown): string {
	const code = (error as NodeJS.ErrnoException)?.code;
	const message = error instanceof Error ? error.message : String(error);
	return typeof code === "string" && message.startsWith(`${code}:`) ? message
		: typeof code === "string" ? `${code}: ${message}` : message;
}

 const APPLY_FAILURE_REASONS: Record<string, true> = {
 "inode-proof-unavailable": true, "lsof-evidence-unavailable": true,
 "quarantine-create-failed": true, "atomic-quarantine-failed": true,
"quarantine-rollback-failed": true,
 "delete-quarantine-failed": true, "quarantine-ttl-config-invalid": true,
 "final-delete-recheck-failed": true, "delete-failed": true,
 "idle-proof-unavailable": true,
 };

/** REAPERREAD1 (ompkit-h3pto.36): a root the reaper cannot read is inspection UNKNOWN, never a failed run. Nothing was
 * created, moved or deleted, and no rerun can succeed while the volume denies the read, so the census stays honestly
 * incomplete (named per root) instead of turning the whole job red. A genuine mutation failure still fails. */
const EXPIRY_INODE_PROOF_TIMEOUT = "quarantine-inode-proof-timeout";
const INSPECT_UNKNOWN_REASONS: Record<string, true> = { "quarantine-read-failed": true, [EXPIRY_INODE_PROOF_TIMEOUT]: true };

export function isInspectionUnknown(verdict: ScratchVerdict): boolean {
	return verdict.action === "SKIP" && INSPECT_UNKNOWN_REASONS[verdict.reason] === true;
}

/** A recheck that finds the dir still in use or its owner changed (owner-released-but-open-fds-present, owner-changed-after-initial-check,
 * owner-release-changed-after-initial-check) is a safety refusal counted in refused_count, not a failed run (PeachLeopard AM92344, ompkit-1ra0d.255 [c]). */
export function isApplyFailure(verdict: ScratchVerdict): boolean {
	return verdict.action === "SKIP" && APPLY_FAILURE_REASONS[verdict.reason] === true;
}

export interface DiskCapacity { bavail: number; blocks: number }
export interface InspectDeps { liveness: LivenessDeps; run: ScratchRunner; now?: number; lsofTimeoutMs?: number; statfs?: (path: string) => DiskCapacity | null; onInspect?: (path: string) => void; onProgress?: (verdict: ScratchVerdict, progress?: { done: number; total: number }) => void; lsofSnapshot?: Set<string> | null; runtimeRepo?: string | null;
	/** WORKROOTLEAK1: the caller's home, so the canonical gate fallback root can be derived without ambient env. */
	home?: string;
	/** Fresh bounded name probe; discovery may instead receive the read-only projection. */
	scopedLsof?: ScopedLsof;
	/** Shared cap for fresh open-file evidence on both ordinary and degraded mutation paths. */
	lsofProbeBudget?: LsofProbeBudget;
	/** Set only for read-only plan: share one bounded tree measurement between size and idle checks. */
	previewTree?: (dir: string) => PreviewTree;
	/** Who is calling (host agent and held omp sessions); defaults to the real ps/lsof lookup for release, and is absent for create. */
	callerSeat?: () => SeatIdentity;
	/** Removes one path under a released dir for `release --now`; defaults to a forced recursive rm. A test plants a
	 * remover that does nothing (the old marker-only release) and the physical-absence check must report it held. */
	removeTree?: (path: string) => void;
	/** The system temp dirs scanned for runtime and kitlib work dirs; defaults to TMPDIR and /tmp. A test pins its own
	 * stand-in so plan and apply never read the machine's real temp. */
	systemTempBases?: readonly string[];
	/** Names the ovnfs checkout a scratch root lives in, or null outside one. Defaults to a `git -C <top> config
	 * --get ovnfs.checkout` probe; a test pins its own mapping. One probe per root, cached in checkoutNameCache. */
	checkoutProbe?: (top: string) => string | null;
	/** Per-run cache of scratchRootCheckoutName answers, keyed by root. Plan and apply runs carry one map. */
	checkoutNameCache?: Map<string, string | null>;
	/** Machine boot time in epoch ms for the release-identity recheck; defaults to a sysctl probe, null fails closed.
	 * A test pins a time after its fixture release to simulate the reboot that renumbers APFS device ids. */
	bootMs?: number | null }

interface PreviewTree {
	sizeBytes: number;
	newestMtimeMs: number | null;
	nested: string[];
	unknown?: "deadline" | "entry-limit" | "depth-limit" | "unreadable-or-changed";
}

interface ScratchPlanLimits { planMs?: number; treeMs?: number; treeEntries?: number; measureRun?: typeof runSync; /** SCRATCHPLANBOUND1: dirs this run may start inspecting; the cursor carries the rest to the next run. */ entryBudget?: number }

// Keep headroom under a 30 s caller deadline. The live prefix hit 4.33 s for a single tree;
// cap that tree rather than spending the census budget on it. Bound width independently of clock speed.
const PLAN_MS = 25_000;
const PLAN_TREE_ENTRIES = 20_000;
const PLAN_TREE_DEPTH = 48;

// Bun's fs.Dir.readSync builds an eager readdir array on the first read. Use the platform directory
// stream in a bounded leaf process instead: even a stuck read/stat cannot hold the planning process.
// Descriptor-relative no-follow opens keep the walk in the tree if a path changes under it.
const PREVIEW_TREE = `
import json, os, stat, sys

path, limit, max_depth = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
nested_prefixes = tuple(sys.argv[4:])
flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
entries, total, newest = 0, 0, 0
nested = []

class Limit(Exception):
    pass

def walk(name, parent=None, depth=1):
    global entries, total, newest
    fd = os.open(name, flags, dir_fd=parent)
    try:
        with os.scandir(fd) as children:
            for child in children:
                entries += 1
                if entries > limit:
                    raise Limit('entry-limit')
                s = child.stat(follow_symlinks=False)
                newest = max(newest, s.st_mtime_ns)
                if stat.S_ISDIR(s.st_mode):
                    if depth == 1 and child.name.startswith(nested_prefixes):
                        if len(nested) == 1000:
                            raise Limit('entry-limit')
                        nested.append(child.name)
                    if depth == max_depth:
                        raise Limit('depth-limit')
                    walk(child.name, fd, depth + 1)
                else:
                    total += s.st_size
    finally:
        os.close(fd)

try:
    s = os.lstat(path)
    newest = s.st_mtime_ns
    if stat.S_ISDIR(s.st_mode):
        walk(path)
    else:
        total = s.st_size
    print(json.dumps([total, newest / 1000000, None, nested]))
except Limit as error:
    print(json.dumps([0, None, str(error), nested]))
except OSError:
    print(json.dumps([0, None, 'unreadable-or-changed', nested]))
`;

function measurePreviewTree(path: string, timeoutMs: number, entryLimit: number, runner: typeof runSync): PreviewTree {
	const unknown = (reason: NonNullable<PreviewTree["unknown"]>): PreviewTree =>
		({ sizeBytes: 0, newestMtimeMs: null, nested: [], unknown: reason });
	if (timeoutMs < 1) return unknown("deadline");
	try {
		const result = runner(["python3", "-IB", "-c", PREVIEW_TREE, path, String(entryLimit), String(PLAN_TREE_DEPTH), ...NESTED_WORKDIR_PREFIXES],
			{ deadline_s: timeoutMs / 1000, max_output_bytes: 2 << 20 });
		if (result.timed_out) return unknown("deadline");
		if (result.rc !== 0 || result.truncated || result.stderr.length > 0) return unknown("unreadable-or-changed");
		const [sizeBytes, newestMtimeMs, issue, nested] = JSON.parse(new TextDecoder().decode(result.stdout));
		if (!Array.isArray(nested) || nested.some(name => typeof name !== "string" || basename(name) !== name || !isNestedWorkDir(name)))
			return unknown("unreadable-or-changed");
		if (issue === "entry-limit" || issue === "depth-limit" || issue === "unreadable-or-changed")
			return { sizeBytes: 0, newestMtimeMs: null, nested, unknown: issue };
		if (issue === null && Number.isSafeInteger(sizeBytes) && sizeBytes >= 0 && Number.isFinite(newestMtimeMs))
			return { sizeBytes, newestMtimeMs, nested };
	} catch { /* Missing interpreter and invalid output both leave the measurement unknown. */ }
	return unknown("unreadable-or-changed");
}

function inspectionSize(dir: string, deps: InspectDeps): number {
	return deps.previewTree === undefined ? dirSize(dir) : deps.previewTree(dir).sizeBytes;
}

function inspectionMtime(dir: string, now: number, deps: InspectDeps): number | null {
	return deps.previewTree === undefined ? idleSince(dir, now) : deps.previewTree(dir).newestMtimeMs;
}

function dirSize(dir: string, measure?: { entries: number; newestMtimeMs: number | null }): number {
	let total = 0;
	const stack: string[] = [dir];
	while (stack.length > 0) {
		const current = stack.pop()!;
		let entries: string[];
		try {
			entries = readdirSync(current);
		} catch {
			if (measure !== undefined) measure.newestMtimeMs = null;
			continue;
		}
		for (const entry of entries) {
			const path = join(current, entry);
			let stat;
			try {
				stat = lstatSync(path);
			} catch {
				if (measure !== undefined) measure.newestMtimeMs = null;
				continue;
			}
			if (measure !== undefined) {
				measure.entries++;
				if (measure.newestMtimeMs !== null) measure.newestMtimeMs = Math.max(measure.newestMtimeMs, stat.mtimeMs);
			}
		if (stat.isDirectory() && !stat.isSymbolicLink()) stack.push(path);
		else total += stat.size;
		}
	}
	return total;
}

function readOwner(dir: string): { owner: ScratchOwner | null; malformed: boolean } {
	const path = join(dir, ".owner");
	if (isSymlink(path)) return { owner: null, malformed: true };
	const text = readText(path);
	if (text === null) return { owner: null, malformed: false };
	const owner = parseOwnerFile(text);
	return owner ? { owner, malformed: false } : { owner: null, malformed: true };
}

/** The system temp dirs work dirs are scanned in: the injected list, else TMPDIR (or /tmp) and /tmp. */
function systemTempBases(deps: Pick<InspectDeps, "systemTempBases">): string[] {
	return [...new Set(deps.systemTempBases ?? [process.env.TMPDIR ?? "/tmp", "/tmp"])];
}

/** Whether a scanned root is one of the system temp dirs, by real path. */
function isSystemTempRoot(root: string, deps: InspectDeps): boolean {
	let scanned: string;
	try { scanned = realpathSync(root); } catch { return false; }
	return systemTempBases(deps).some(base => {
		try { return scanned === realpathSync(base); } catch { return false; }
	});
}

/** The private-dir shape both system-temp work kinds require: a real dir and a regular `.owner`, both owned by this uid, modes 0700 and 0600. Null when it holds, else the failing rule. */
function privateWorkDirProblem(dir: string): string | null {
	const uid = process.getuid?.();
	let session;
	try { session = lstatSync(dir); } catch { return "dir-missing"; }
	if (session.isSymbolicLink()) return "dir-is-symlink";
	if (!session.isDirectory()) return "not-directory";
	if (uid === undefined || session.uid !== uid) return "dir-not-owned";
	if ((session.mode & 0o777) !== 0o700) return "dir-mode-not-0700";
	let marker;
	try { marker = lstatSync(join(dir, ".owner")); } catch { return "owner-missing"; }
	if (marker.isSymbolicLink()) return "owner-is-symlink";
	if (!marker.isFile()) return "owner-not-file";
	if (marker.uid !== uid) return "owner-not-owned";
	if ((marker.mode & 0o777) !== 0o600) return "owner-mode-not-0600";
	return null;
}

/**
 * A kitlib owned-temp dir (`src/kitlib/tmp.ts`, `scripts/kitlib_tmp.py`, `scripts/kitlib-tmp.sh`): `<label>.<pid>.<6 [a-z0-9]>`.
 * Anchored and bounded; every segment's class excludes the `.` that ends it, so matching is linear.
 */
export const KITLIB_TMP_NAME = /^([a-z0-9][a-z0-9-]{0,47})\.([1-9][0-9]{0,9})\.[a-z0-9]{6}$/;
/** What applyReap's quarantine renames append (quarantineEntryFor, then `.delete-<pid>`); fixed-width fields, linear. */
const QUARANTINE_ENTRY_SUFFIX = /\.q-[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z(?:\.delete-[1-9][0-9]{0,9})?$/;

/**
 * Why a system-temp entry is not a reapable kitlib leftover, or null when it is (KITLIBREAP1): a kitlib name, the
 * private-dir shape, and a `.owner` whose label and pid are the name's. `owner` is the record the caller already
 * read; null reads and parses `.owner` here. `name` defaults to the dir's own name.
 */
export function kitlibTmpProblem(dir: string, owner: ScratchOwner | null = null, name: string = basename(dir), requireIncarnation = false): string | null {
	const match = KITLIB_TMP_NAME.exec(name);
	if (match === null) return "kitlib-name-mismatch";
	const shape = privateWorkDirProblem(dir);
	if (shape !== null) return `kitlib-${shape}`;
	let record = owner;
	if (record === null) {
		const text = readText(join(dir, ".owner"));
		const parsed = text === null ? null : parseOwnerFileEx(text);
		if (parsed === null || !("owner" in parsed)) return "kitlib-owner-unparseable";
		record = parsed.owner;
	}
	if (record.label !== match[1]) return "kitlib-owner-label-mismatch";
	if (String(record.pid) !== match[2]) return "kitlib-owner-pid-mismatch";
	if (requireIncarnation && !hasProcessIdentity(record)) return "kitlib-owner-identity-incomplete";
	return null;
}

/**
 * WORKROOTLEAK1: a stopped `fresh-gate.sh` leaves `fresh-gate.<pid>.<6 [A-Za-z0-9]>` under its private fallback.
 * The name pattern is anchored and bounded; applyReap's quarantine rename appends `.q-...`, stripped before matching.
 */
const GATE_WORK_DIRNAME = /^fresh-gate\.([1-9][0-9]{0,9})\.[A-Za-z0-9]{6}$/;

/**
 * The canonical private fallback root a gate may strand work in (`$XDG_STATE_HOME/omp-kit/gate-work`, else
 * `<home>/.local/state/omp-kit/gate-work`), or null. The gate writes it with umask 077; a root that is not an
 * absolute resolved path, is a symlink alias, is not owned by this uid, allows group/other write, or sits on a
 * blocked mount is refused, so an arbitrary `OMP_KIT_GATE_WORK_ROOT` override is never discovered.
 */
function canonicalGateWorkRoot(home: string | undefined): string | null {
	if (home === undefined) return null;
	const root = join(stateRoot(home) || join(home, ".local", "state"), "omp-kit", "gate-work");
	if (!isAbsolute(root) || underBlockedMount(root)) return null;
	try {
		if (realpathSync(root) !== root) return null;
	} catch {
		return null;
	}
	let stat;
	try { stat = statSync(root); } catch { return null; }
	if (!stat.isDirectory() || isSymlink(root)) return null;
	const uid = process.getuid?.();
	if (uid !== undefined && stat.uid !== uid) return null;
	if ((stat.mode & 0o022) !== 0) return null;
	return root;
}

/**
 * Why a dir under a canonical gate root is not a reapable gate leftover, or null when it is: the exact name (the
 * quarantine suffix tolerated), the private 0700/0600 shape, a `.owner` labelled fresh-gate whose pid is the name's
 * and which carries a full incarnation, and an absolute normalized repo (the gate's parent export may already be gone).
 */
function gateWorkDirProblem(dir: string): string | null {
	const match = GATE_WORK_DIRNAME.exec(basename(dir).replace(QUARANTINE_ENTRY_SUFFIX, ""));
	if (match === null) return "gate-name-mismatch";
	const shape = privateWorkDirProblem(dir);
	if (shape !== null) return `gate-${shape}`;
	const text = readText(join(dir, ".owner"));
	const parsed = text === null ? null : parseOwnerFileEx(text);
	if (parsed === null || !("owner" in parsed)) return "gate-owner-unparseable";
	const owner = parsed.owner;
	if (owner.label !== "fresh-gate") return "gate-owner-label-mismatch";
	if (String(owner.pid) !== match[1]) return "gate-owner-pid-mismatch";
	if (!hasProcessIdentity(owner)) return "gate-owner-identity-incomplete";
	if (!isAbsolute(owner.repo) || resolve(owner.repo) !== owner.repo) return "gate-owner-repo-not-normalized";
	return null;
}

/** Inspect one component at a time so a link cannot send realpath onto a blocked mount. */
function readableDirectoryPath(path: string, followAliases = true): string | null {
	if (!isAbsolute(path)) return null;
	let directory: string = sep;
	let links = 0;
	const pending = path.split(sep).reverse();
	while (pending.length > 0) {
		const part = pending.pop();
		if (!part || part === ".") continue;
		if (part === "..") { directory = dirname(directory); continue; }
		const next = join(directory, part);
		if (underBlockedMount(next)) return null;
		const info = lstatSync(next);
		if (info.isSymbolicLink()) {
			if (!followAliases || ++links > 40) return null;
			const target = readlinkSync(next);
			if (isAbsolute(target)) directory = sep;
			for (const component of target.split(sep).reverse()) pending.push(component);
		} else if (info.isDirectory()) {
			directory = next;
		} else return null;
	}
	return directory;
}

/** Narrow registration: only a cache's private staging area, never the cache itself or its historical siblings. */
function sourceStageRoots(home: string | undefined): string[] {
	const standard = ompSourceCacheRoot({ HOME: home });
	const configured = process.env.OMP_KIT_OMP_SRC_CACHE;
	const roots = new Set<string>();
	for (const cache of [standard, configured]) {
		if (!cache || underBlockedMount(cache)) continue;
		try {
			const physical = readableDirectoryPath(cache);
			if (physical === null || underBlockedMount(join(physical, ".staging"))) continue;
			const root = ompSourceStagingRoot(physical);
			if (root !== null) roots.add(root);
		} catch { /* no cache has been created yet */ }
	}
	return [...roots];
}

function isSourceStageRoot(root: string, home: string | undefined): boolean {
	return basename(root) === ".staging" && sourceStageRoots(home).includes(root);
}

function sourceStageMatches(dir: string, owner: ScratchOwner | null = null): boolean {
	const name = basename(dir).replace(QUARANTINE_ENTRY_SUFFIX, "");
	if (!name.startsWith(`${OMP_SOURCE_STAGE_LABEL}.`) || underBlockedMount(dir)) return false;
	return kitlibTmpProblem(dir, owner, name, true) === null;
}

/** Bind repository scratch, or private runtime work to the native caller's release identity. */
export function ownerMatchesScratchRoot(owner: ScratchOwner, root: string, dir: string, deps: InspectDeps): boolean {
	if (!isAbsolute(owner.repo)) return false;
	if (isSourceStageRoot(root, deps.home)) return sourceStageMatches(dir, owner);
	// WORKROOTLEAK1: a gate leftover binds to its canonical fallback root and its own structural record, before the
	// repo realpath: the gate's parent export may already be deleted, so owner.repo need not resolve.
	if (canonicalGateWorkRoot(deps.home) === root && gateWorkDirProblem(dir) === null) return true;
	// A kitlib leftover in system temp binds to its name, uid and modes, never to a repo: the creator's cwd may be gone.
	// Under quarantine (applyReap's rechecks) the name carries the quarantine suffix; the scanned root stays system temp.
	if (isSystemTempRoot(root, deps)) {
		const name = dirname(dir) === root ? basename(dir) : basename(dir).replace(QUARANTINE_ENTRY_SUFFIX, "");
		if (kitlibTmpProblem(dir, owner, name) === null) return true;
	}
	let repo: string;
	let scanned: string;
	try {
		repo = realpathSync(owner.repo);
		scanned = realpathSync(root);
	} catch {
		return false;
	}
	const expected = join(repo, "var", "agent-tmp");
	try {
		if (realpathSync(expected) === expected && (scanned === expected || scanned.startsWith(expected + sep))) return true;
	} catch { /* An installed runtime release need not contain repository scratch. */ }
	// This identity comes from the executing kit, never from an owner marker or a CLI flag.
	if (!deps.runtimeRepo || owner.label !== "omp-kit-work" || !basename(dir).startsWith("omp-kit-work.")) return false;
	try {
		if (repo !== realpathSync(deps.runtimeRepo)) return false;
	} catch {
		return false;
	}
	return privateWorkDirProblem(dir) === null && isSystemTempRoot(root, deps);
}

const BEAD_TOKEN_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-";
/** Free-prose owner fallback (`BuildW12 (LavenderBeacon), bead cfs-j2wma.12`): the bead id after a
 * `bead` keyword, the label from the `label.pid` dir name. Null when either is missing. Manual scan,
 * no pattern engine: values here reach the reaper's delete path. */
export function parseFreeOwner(text: string, dirName: string): TextOwner | null {
	const label = dirName.split(".")[0] ?? "";
	if (label === "" || label.includes("/") || label.startsWith(".")) return null;
	let bead: string | null = null;
	let at = 0;
	while (true) {
		const found = text.indexOf("bead", at);
		if (found < 0) break;
		const prev = found === 0 ? " " : (text[found - 1] ?? " ");
		let i = found + 4;
		let seps = 0;
		while (text[i] === " " || text[i] === ":") {
			i++;
			seps++;
		}
		let token = "";
		while (BEAD_TOKEN_CHARS.includes(text[i] ?? "")) {
			token += text[i];
			i++;
		}
		if (seps > 0 && !BEAD_TOKEN_CHARS.includes(prev) && token !== "") {
			bead = token;
			break;
		}
		at = found + 4;
	}
	if (bead === null) return null;
	return { agent: null, label, repo: null, bead, created: null };
}

/** Owning repo from a conventional `<repo>/var/agent-tmp` root, else null. */
export function repoOfRoot(root: string): string | null {
	if (!root.endsWith("/var/agent-tmp")) return null;
	const repo = dirname(dirname(root));
	if (repo === "" || repo === "/") return null;
	return repo;
}

/** A legacy text owner without a pid (`agent: X` / `label: Y` / `bead: Z` lines). Null when the text is not that shape. */
export interface TextOwner { agent: string | null; label: string; repo: string | null; bead: string | null; created: string | null }
export function parseTextOwner(text: string): TextOwner | null {
	// Single-line pipe format (`agent: X | label: Y | bead: Z`) is the same record with a different separator.
	const normalized = text.includes("\n") ? text : text.split("|").join("\n");
	const seen: Record<string, string> = {};
	let lines = 0;
	for (const line of normalized.split("\n")) {
		if (line.trim() === "") continue;
		lines++;
		const trimmed = line.trim();
		const colon = trimmed.indexOf(": ");
		if (colon < 0) return null;
		const key = trimmed.slice(0, colon), value = trimmed.slice(colon + 2);
		if (key === "" || value === "" || /[\t\r\n]/.test(value)) return null;
		if (!["agent", "label", "repo", "bead", "created"].includes(key)) return null;
		if (seen[key] !== undefined) return null;
		seen[key] = value;
	}
	if (lines === 0 || seen.label === undefined) return null;
	return { agent: seen.agent ?? null, label: seen.label, repo: seen.repo ?? null, bead: seen.bead ?? null, created: seen.created ?? null };
}

/** Bead status through the runner's `br show` in the owner repo, or null when unprovable (fail closed). */
function beadClosed(bead: string, repo: string | null, run: ScratchRunner): boolean | null {
	if (repo === null) return null;
	let resolved: string;
	try {
		resolved = resolve(repo);
	} catch {
		return null;
	}
	let stat;
	try {
		stat = statSync(resolved);
	} catch {
		return null;
	}
	if (!stat.isDirectory()) return null;
	let out: ScratchRunResult;
	try {
		out = run(readOnlyBrArgs(["br", "show", bead, "--json"]), { timeoutMs: 15_000 });
	} catch {
		return null;
	}
	if (out.code !== 0) return null;
	try {
		const parsed: unknown = JSON.parse(out.stdout);
		const first = Array.isArray(parsed) ? parsed[0] : parsed;
		const status = (first as Record<string, unknown>)?.status;
		if (status === "closed") return true;
		if (typeof status === "string" && status !== "") return false;
		return null;
	} catch {
		return null;
	}
}

function inspectByPid(dir: string, root: string, deps: InspectDeps, nameRequired: boolean, ownerRoot: string,
	checkOpenFiles: (deps: InspectDeps, dir: string) => boolean | null): ScratchVerdict {
	const sized = (action: ScratchAction, reason: string, owner: ScratchOwner | null = null): ScratchVerdict =>
		({ dir, action, reason, owner, sizeBytes: inspectionSize(dir, deps) });
	if (isSymlink(dir)) return { dir, action: "SKIP", reason: "session-is-symlink", owner: null, sizeBytes: 0 };
	let stat;
	try {
		stat = statSync(dir);
	} catch {
		return { dir, action: "SKIP", reason: "not-directory", owner: null, sizeBytes: 0 };
	}
	if (!stat.isDirectory()) return { dir, action: "SKIP", reason: "not-directory", owner: null, sizeBytes: 0 };
	if (resolve(dir) !== dir || !dir.startsWith(root)) return { dir, action: "SKIP", reason: "session-outside-root", owner: null, sizeBytes: 0 };
	const { owner, malformed } = readOwner(dir);
	if (!owner) {
		// Legacy pid-less text owners: no process to signal, so lsof-clear plus a
		// closed or missing bead means REAP. Anything unprovable stays out.
		const raw = readText(join(dir, ".owner"));
		const text = raw === null ? null : (parseTextOwner(raw) ?? parseFreeOwner(raw, dir.slice(root.length + 1)));
		if (text !== null) {
			const clear = checkOpenFiles(deps, dir);
			if (clear === null) return sized("SKIP", "text-owner-lsof-unavailable");
			if (!clear) return sized("LIVE", "text-owner-open-fds-present");
			if (text.bead === null) return sized("REAP", "text-owner-no-bead-no-fds");
			const repoName = text.repo ?? repoOfRoot(root);
			if (repoName === null) return sized("REAP", "text-owner-no-repo-no-fds");
			let repoDir: string | null = null;
			try {
				const resolved = resolve(repoName);
				repoDir = statSync(resolved).isDirectory() ? resolved : null;
			} catch { /* unresolvable owner repo: context is gone */ }
			if (repoDir === null) return sized("REAP", "text-owner-repo-gone-no-fds");
			const closed = beadClosed(text.bead, repoName, deps.run);
			if (closed === true) return sized("REAP", "text-owner-bead-closed-no-fds");
			if (closed === false) return sized("LIVE", "text-owner-bead-open");
			return sized("SKIP", "text-owner-bead-unproven");
		}
		const detail = raw !== null && raw.trim() === "" ? diagnoseOwnerFailure(raw) : null;
		return { ...sized("SKIP", malformed ? "malformed-owner-file" : "no-owner-file"),
			...(detail ? { detail } : {}) };
	}
	if (!ownerMatchesScratchRoot(owner, ownerRoot, dir, deps)) return sized("SKIP", "owner-repo-outside-scratch-root", owner);
	if (!/^[A-Za-z0-9._%-]+$/.test(owner.label) || owner.label === "" || owner.label.includes("/") || owner.label.startsWith(".")) {
		return sized("SKIP", "owner-label-invalid", owner);
	}
	const name = dir.slice(root.length + 1);
	// Owner pid must be one whole `.`-delimited segment after the label: `label.pid` or `label.pid.suffix`.
	if (nameRequired && !name.split(".").slice(1).includes(String(owner.pid))) return sized("SKIP", "session-name-owner-mismatch", owner);
	const creator = childCreatorSession(owner);
	if (creator !== undefined) {
		const blocked = childLeaseBlock(ownerSessionLive(owner, creator, deps.liveness));
		if (blocked !== null) return sized(blocked.action, blocked.reason, owner);
		if (blockingScratchUser(dir, deps.liveness) !== null) return sized("LIVE", "user-live", owner);
		const clear = checkOpenFiles(deps, dir);
		if (clear === null) return sized("SKIP", "lsof-evidence-unavailable", owner);
		if (!clear) return sized("LIVE", "owner-creator-session-ended-but-open-fds-present", owner);
		return sized("REAP", "owner-creator-session-ended-no-open-fds", owner);
	}
	if (!hasProcessIdentity(owner)) {
		if (!deps.liveness.signalAlive(owner.pid) && !deps.liveness.psVisible(owner.pid)) {
			// Dead pid with an identity-free (one-line or legacy JSON) owner file:
			// no pid reuse is possible, so lsof-clear means REAP. (Was: SKIP
			// owner-identity-incomplete, which stranded dead-owner dirs as unowned.)
			const clear = checkOpenFiles(deps, dir);
			if (clear === null) return sized("SKIP", "lsof-evidence-unavailable", owner);
			if (!clear) return sized("LIVE", "owner-dead-but-open-fds-present", owner);
			return sized("REAP", "owner-dead-no-open-fds", owner);
		}
		const reuse = reuseAfterCreated(owner, deps.liveness);
		if (reuse === true) {
			const clear = checkOpenFiles(deps, dir);
			if (clear === null) return sized("SKIP", "lsof-evidence-unavailable", owner);
			if (!clear) return sized("LIVE", "owner-dead-pid-reused-but-open-fds-present", owner);
			return sized("REAP", "owner-dead-pid-reused-no-open-fds", owner);
		}
		return sized("LIVE", "owner-alive-start-unverified", owner);
	}
	const state = ownerIncarnationState(owner.pid, owner.processStart, deps.liveness);
	if (state === "live") return sized("LIVE", "owner-alive", owner);
	if (state === "unknown") return sized("SKIP", "owner-liveness-unproven", owner);
	const clear = checkOpenFiles(deps, dir);
	if (clear === null) return sized("SKIP", "lsof-evidence-unavailable", owner);
	if (!clear) return sized("LIVE", `owner-${state}-but-open-fds-present`, owner);
	return sized("REAP", `owner-${state}-no-open-fds`, owner);
}

/**
 * A seated owner stays live while its session is held, even after the creating process exits.
 * For a background child, inspect its own lease and actual use instead of the parent's pid or lease.
 * A pid-only owner keeps the pid rule. An unprovable lease never authorizes removal.
 */
export function inspectSession(dir: string, root: string, deps: InspectDeps, nameRequired = true, ownerRoot = root): ScratchVerdict {
	return inspectSessionWithFileCheck(dir, root, deps, nameRequired, ownerRoot, lsofClearDir);
}

function inspectSessionWithFileCheck(dir: string, root: string, deps: InspectDeps, nameRequired: boolean, ownerRoot: string,
	checkOpenFiles: (deps: InspectDeps, dir: string) => boolean | null): ScratchVerdict {
	const verdict = inspectByPid(dir, root, deps, nameRequired, ownerRoot, checkOpenFiles);
	const owner = verdict.owner;
	// A hold (bead plus an expiry within 14 days of creation) outlives its owner until it expires; an expired hold is
	// flagged, never reaped: the owner process died, so only a renewal on the bead can extend it (ompkit-774u.15).
	if (verdict.action === "REAP" && owner !== null && owner.bin === "hold" && owner.expires !== null)
		return Date.parse(owner.expires) > (deps.now ?? Date.now())
			? { ...verdict, action: "LIVE", reason: "held-by-bead" } : { ...verdict, action: "SKIP", reason: "hold-expired-unbinned" };
	if (verdict.action !== "REAP" || owner === null || owner.agent === null || owner.session === null ||
		childCreatorSession(owner) !== undefined) return verdict;
	const seat = deps.liveness.seatLive?.(owner.agent, owner.session) ?? null;
	if (seat === true) return { ...verdict, action: "LIVE", reason: "owner-seat-alive" };
	if (seat === null) return { ...verdict, action: "SKIP", reason: "owner-seat-liveness-unproven" };
	return verdict;
}

/**
 * PID-reuse proof for owners without process identity (legacy key=value or JSON):
 * the pid is alive, but the live process started after the latest instant the owner
 * could have been created, so it cannot be the process that wrote the owner file.
 * Null when unprovable (fail closed: the caller keeps the LIVE verdict).
 */
export function reuseAfterCreated(owner: ScratchOwner, liveness: LivenessDeps): boolean | null {
	const start = liveness.processStart(owner.pid);
	if (start === null) return null;
	const startMs = parsePsStart(start) ?? Date.parse(start);
	const createdMs = createdLatestMs(owner.createdAt);
	if (Number.isNaN(startMs) || createdMs === null) return null;
	return startMs > createdMs;
}

const CREATED_DATE = /^\d{4}-\d{2}-\d{2}$/;
const CREATED_MINUTE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?:Z|[+-]\d{2}:?\d{2})?$/;
const CREATED_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:?\d{2})?$/;
const CREATED_FRACTION = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{1,9}(?:Z|[+-]\d{2}:?\d{2})?$/;
/**
 * The latest instant a `created` value can denote, from its own precision. A bare
 * date names a whole day in an unknown zone (Date.parse reads it as UTC midnight),
 * so it covers 24 h plus the widest UTC offset; a date-only owner written at 07:16Z
 * by a live process must not read as that process's PID reused. Other formats are
 * not trusted to carry their precision: null.
 */
export function createdLatestMs(created: string): number | null {
	const ms = Date.parse(created);
	if (Number.isNaN(ms)) return null;
	if (CREATED_DATE.test(created)) return ms + (24 + 14) * 3600 * 1000;
	if (CREATED_MINUTE.test(created)) return ms + 60 * 1000;
	if (CREATED_SECOND.test(created)) return ms + 1000;
	if (CREATED_FRACTION.test(created)) return ms + 1;
	return null;
}

/** Latest activity in a tree: dir mtime first (cheap), then a bounded walk for newer entries. */
export function idleSince(dir: string, now: number = Date.now()): number | null {
	let freshest = 0;
	try {
		freshest = lstatSync(dir).mtimeMs;
	} catch {
		return null;
	}
	if (freshest >= now - QUARANTINE_IDLE_MS) return freshest;
	const stack: string[] = [dir];
	while (stack.length > 0) {
		const current = stack.pop()!;
		let entries: string[];
		try {
			entries = readdirSync(current);
		} catch {
			return null;
		}
		for (const entry of entries) {
			const path = join(current, entry);
			let stat;
			try {
				stat = lstatSync(path);
			} catch {
				continue;
			}
			if (stat.mtimeMs > freshest) {
				freshest = stat.mtimeMs;
				if (freshest >= now - QUARANTINE_IDLE_MS) return freshest;
			}
			if (stat.isDirectory() && !stat.isSymbolicLink()) stack.push(path);
		}
	}
	return freshest;
}

export function stateRoot(home: string): string {
	return process.env.XDG_STATE_HOME ?? join(home, ".local", "state");
}

export function quarantineDir(home: string): string {
	return join(stateRoot(home), "omp-kit", "scratch-quarantine");
}

/** A quarantine that sits inside the scratch root it serves, for roots on another device than the state dir
 * (EXDEV: ovnfs checkouts live on the mount, ~/.local/state on the volume). Same-device renames only; the
 * reaper's expiry also drains these, and the plan never visits them as session dirs. */
export const QUARANTINE_LOCAL_DIR = ".quarantine-omp-kit";

/** Every quarantine directory that may hold entries for these roots: the global one plus each root's local one. */
export function quarantineDirsFor(home: string, roots: readonly string[]): string[] {
	const dirs = [quarantineDir(home)];
	for (const root of roots) {
		const local = join(root, QUARANTINE_LOCAL_DIR);
		try {
			if (isRealDirectoryNoFollow(local)) dirs.push(local);
		} catch { /* absent: nothing quarantined there */ }
	}
	return dirs;
}

export type QuarantineMove = { moved: string; fallback: boolean } | { failed: true; reason: string; error?: unknown };

/**
 * Move a dir into quarantine without crossing a device boundary. The global quarantine is tried first; on EXDEV
 * the move falls back to a quarantine inside the dir's own scratch root (same device by construction), with the
 * same rechecks the caller runs afterwards. Any other failure keeps the old SKIP reasons.
 */
export function moveToQuarantine(dir: string, entry: string, home: string, root: string, deps: ApplyDeps): QuarantineMove {
	return moveToQuarantineWithRename(dir, entry, home, root, deps.renameDir ?? renameSync);
}

function moveToQuarantineWithRename(dir: string, entry: string, home: string, root: string,
	rename: NonNullable<ApplyDeps["renameDir"]>): QuarantineMove {
	const primary = quarantineDir(home);
	try {
		ensureStateRootDir(primary, { keepExisting: true });
	} catch (error) {
		return { failed: true, reason: "quarantine-create-failed", error };
	}
	const moved = join(primary, entry);
	try {
		rename(dir, moved);
		return { moved, fallback: false };
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code !== "EXDEV") return { failed: true, reason: "atomic-quarantine-failed", error };
	}
	const local = join(root, QUARANTINE_LOCAL_DIR);
	try {
		ensureStateRootDir(local, { keepExisting: true });
	} catch (error) {
		return { failed: true, reason: "quarantine-create-failed", error };
	}
	const fallbackMoved = join(local, entry);
	try {
		rename(dir, fallbackMoved);
		return { moved: fallbackMoved, fallback: true };
	} catch (error) {
		return { failed: true, reason: "atomic-quarantine-failed", error };
	}
}

/** Anchored probe result: a checkout name from `git config --get ovnfs.checkout`, else null. */
const CHECKOUT_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/**
 * The ovnfs checkout a scratch root lives in, or null outside one. A root is `<checkout>/var/agent-tmp`;
 * the checkout top answers through git config (never guessed from the path). One probe per root per run.
 */
export function scratchRootCheckoutName(root: string, deps: Pick<InspectDeps, "run" | "checkoutProbe" | "checkoutNameCache">): string | null {
	if (basename(root) !== "agent-tmp") return null;
	const cached = deps.checkoutNameCache?.get(root);
	if (cached !== undefined) return cached;
	const top = dirname(dirname(root));
	let answer: string | null = null;
	try {
		if (deps.checkoutProbe !== undefined) {
			answer = deps.checkoutProbe(top);
		} else {
			const probed = deps.run(["git", "-C", top, "config", "--get", "ovnfs.checkout"], { timeoutMs: 5_000 });
			if (probed.code === 0) {
				const name = probed.stdout.trim();
				answer = CHECKOUT_NAME_PATTERN.test(name) ? name : null;
			}
		}
	} catch {
		answer = null;
	}
	const named = answer !== null && CHECKOUT_NAME_PATTERN.test(answer) ? answer : null;
	deps.checkoutNameCache?.set(root, named);
	return named;
}

/**
 * LANDCWD1 (ompkit-kevpv): where a command started in a directory must run. An ovnfs checkout serves its files over NFS,
 * where copyfile fails ENOTSUP, a scratch dir cannot be quarantined (SCRATCH_RELEASE_HELD now-held-quarantine-failed),
 * and whose tags and refs are a copy from when it opened. So land and `scratch new` run in the checkout's source
 * folder, the canonical repository, never in the checkout.
 *
 * A checkout is detected by ovnfs's own metadata, never a path-prefix guess: its git directory lives under the ovnfs
 * state root's `git/` directory (OVNFS_STATE, else ~/.local/state/ovnfs), or the repository's own local git config names
 * `ovnfs.checkout`. The source is `ovnfs.source` from that same local config; global, system, GIT_CONFIG_COUNT and `-c`
 * values, and an inherited GIT_DIR/GIT_WORK_TREE, never decide it. It must be the top of a primary (not linked) git work
 * tree that is not itself an ovnfs checkout; anything else is "unresolved" and the caller refuses.
 */
export type CheckoutRoot =
	| { kind: "none" }
	| { kind: "checkout"; name: string; top: string; source: string }
	| { kind: "unresolved"; name: string | null; top: string; reason: string };

/** The ambient environment minus the variables that redirect which repository git sees: the checkout is judged by the directory asked about, never by an inherited GIT_DIR/GIT_WORK_TREE. */
function checkoutGitEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	delete env.GIT_DIR;
	delete env.GIT_WORK_TREE;
	delete env.GIT_COMMON_DIR;
	return env;
}

function checkoutGitLines(cwd: string, args: string[]): string[] | null {
	const run = runSync(["git", ...args], { cwd, env: checkoutGitEnv(), deadline_s: 5, max_output_bytes: 64 * 1024 });
	if (run.rc !== 0 || run.timed_out || run.killed) return null;
	return new TextDecoder().decode(run.stdout).split("\n").map(line => line.trim()).filter(line => line !== "");
}

function realpathOrNull(path: string): string | null {
	try { return realpathSync(path); } catch { return null; }
}

function gitDirUnderOvnfsState(gitDir: string): boolean {
	const stateGit = realpathOrNull(join(process.env.OVNFS_STATE?.trim() || join(homedir(), ".local", "state", "ovnfs"), "git"));
	const real = realpathOrNull(gitDir);
	return stateGit !== null && real !== null && real.startsWith(`${stateGit}${sep}`);
}

export function resolveCheckoutRoot(cwd: string): CheckoutRoot {
	const where = checkoutGitLines(cwd, ["rev-parse", "--show-toplevel", "--absolute-git-dir"]);
	if (where === null || where.length !== 2) return { kind: "none" };
	const top = realpathOrNull(where[0]!) ?? where[0]!;
	const configured = checkoutGitLines(top, ["config", "--local", "--get", "ovnfs.checkout"])?.[0] ?? null;
	if (!gitDirUnderOvnfsState(where[1]!) && configured === null) return { kind: "none" };
	const name = configured !== null && CHECKOUT_NAME_PATTERN.test(configured) ? configured : null;
	const unresolved = (reason: string): CheckoutRoot => ({ kind: "unresolved", name, top, reason });
	if (name === null) return unresolved("its git config names no valid ovnfs.checkout");
	const declared = checkoutGitLines(top, ["config", "--local", "--get", "ovnfs.source"])?.[0] ?? null;
	if (declared === null || !isAbsolute(declared)) return unresolved("its git config names no absolute ovnfs.source");
	const source = realpathOrNull(declared);
	if (source === null) return unresolved(`its source folder ${declared} does not exist`);
	const sourceWhere = checkoutGitLines(source, ["rev-parse", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"]);
	if (sourceWhere === null || sourceWhere.length !== 3) return unresolved(`its source folder ${source} is not a git work tree`);
	if ((realpathOrNull(sourceWhere[0]!) ?? sourceWhere[0]!) !== source) return unresolved(`its source folder ${source} is not the top of a git work tree`);
	if (resolve(source, sourceWhere[2]!) !== resolve(sourceWhere[1]!)) return unresolved(`its source folder ${source} is a linked worktree, not the primary checkout`);
	if (gitDirUnderOvnfsState(sourceWhere[1]!) || source === top) return unresolved(`its source folder ${source} is itself an ovnfs checkout`);
	return { kind: "checkout", name, top, source };
}

/**
 * REBOOTDEVICE1: APFS renumbers st_dev across a reboot (16777232 -> 16777233 on 2026-11-20), so a persisted marker's
 * device only binds within a boot. Same file = same inode, and same device unless the machine rebooted since the
 * release. bootMs null fails closed to the old strict check.
 */
export function sameReleasedFile(stat: { dev: number; ino: number },
	marker: { device: string; inode: string }, releasedAt: string, bootMs: number | null): boolean {
	if (String(stat.ino) !== marker.inode) return false;
	if (String(stat.dev) === marker.device) return true;
	if (bootMs === null) return false;
	const releasedMs = Date.parse(releasedAt);
	return Number.isFinite(releasedMs) && bootMs > releasedMs;
}

/** Machine boot time in epoch ms for the release-identity recheck; null when unprovable (fail closed). */
export function systemBootMs(run: ScratchRunner): number | null {
	try {
		if (process.platform === "darwin") {
			const out = run(["sysctl", "-n", "kern.boottime"], { timeoutMs: 5_000 });
			if (out.code !== 0) return null;
			const match = /\bsec\s*=\s*(\d+)/.exec(out.stdout);
			if (!match) return null;
			return Number(match[1]) * 1000;
		}
		const raw = readFileSync("/proc/stat", "utf8");
		const match = /^btime (\d+)$/m.exec(raw);
		if (!match) return null;
		return Number(match[1]) * 1000;
	} catch {
		return null;
	}
}

export function reapLogPath(home: string): string {
	return join(stateRoot(home), "omp-kit", "scratch-reap-log.jsonl");
}

export function quarantineEntryFor(dirName: string, at: Date = new Date()): string {
	// Nested session-relative paths carry slashes; flatten so the entry is a single quarantine dir name.
	return `${dirName.split("/").join("__")}.q-${at.toISOString().replace(/[:.]/g, "-")}`;
}

export function quarantineTimeOf(entryName: string): number | null {
	if (entryName.length > 255) return null;
	const match = /\.q-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)(?:\.delete-\d+)?$/.exec(entryName);
	if (!match) return null;
	const stamp = match[1]!.replace(/^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3}Z)$/, "$1:$2:$3.$4");
	const time = Date.parse(stamp);
	return Number.isFinite(time) ? time : null;
}

export function quarantineTtlMs(): number {
	const configPath = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "omp-kit", "scratch-reaper.json");
	let raw: string;
	try {
		raw = readFileSync(configPath, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return DEFAULT_QUARANTINE_TTL_HOURS * 3600 * 1000;
		throw error;
	}
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		throw new Error(`invalid scratch-reaper config: ${configPath}`);
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error(`invalid scratch-reaper config: ${configPath}`);
	}
	const config = value as Record<string, unknown>;
	const hours = Object.hasOwn(config, "quarantine_ttl_hours") ? config.quarantine_ttl_hours : DEFAULT_QUARANTINE_TTL_HOURS;
	if (typeof hours !== "number" || !Number.isInteger(hours) || hours < 1 || hours > MAX_QUARANTINE_TTL_HOURS) {
		throw new Error(`invalid scratch-reaper config: quarantine_ttl_hours must be 1..${MAX_QUARANTINE_TTL_HOURS}`);
	}
	return hours * 3600 * 1000;
}

/**
 * Work dirs in system temp: runtime `omp-kit-work.*` dirs, and kitlib leftovers that pass kitlibTmpProblem
 * (KITLIBREAP1). Every other temp entry is never visited. An explicit scratch-root override scans none unless the
 * caller injected its own temp list.
 */
export function resolveSystemWorkDirs(deps: Pick<InspectDeps, "systemTempBases" | "home"> = {}): string[] {
	if (deps.systemTempBases === undefined && process.env.OMP_KIT_SCRATCH_ROOTS !== undefined && process.env.OMP_KIT_SCRATCH_ROOTS !== "") return [];
	const roots: string[] = [];
	for (const base of systemTempBases(deps)) {
		let entries: string[];
		try { entries = readdirSync(base); } catch { continue; }
		for (const entry of entries) {
			const dir = join(base, entry);
			if (!entry.startsWith("omp-kit-work.")) {
				if (KITLIB_TMP_NAME.test(entry) && kitlibTmpProblem(dir) === null) roots.push(dir);
				continue;
			}
			try {
				if (isRealDirectoryNoFollow(dir)) roots.push(dir);
			} catch { /* concurrent deletion */ }
		}
	}
	// WORKROOTLEAK1: only the canonical private gate fallback is scanned, and only direct `fresh-gate.<pid>.<6>`
	// children that still structurally match. An arbitrary OMP_KIT_GATE_WORK_ROOT is never discovered.
	const gateRoot = canonicalGateWorkRoot(deps.home);
	if (gateRoot !== null) {
		let entries: string[];
		try { entries = readdirSync(gateRoot); } catch { entries = []; }
		for (const entry of entries) {
			const dir = join(gateRoot, entry);
			if (gateWorkDirProblem(dir) === null) roots.push(dir);
		}
	}
	for (const root of sourceStageRoots(deps.home)) {
		let entries: string[];
		try { entries = readdirSync(root); } catch { continue; }
		for (const entry of entries) {
			const dir = join(root, entry);
			if (sourceStageMatches(dir)) roots.push(dir);
		}
	}
	return [...new Set(roots)];
}

/** One system-temp work dir through the plan verdict; a kitlib leftover's reason names its rule (`kitlib-owner-dead-...`). A quarantine keeps its reason: apply dispatches on it. */
function inspectSystemWorkDir(dir: string, deps: InspectDeps): ScratchVerdict | null {
	// WORKROOTLEAK1: a gate candidate that no longer structurally matches is ignored, never routed to the
	// text/unowned fallback that would misjudge a stopped gate's dir.
	const gateRoot = canonicalGateWorkRoot(deps.home);
	if (gateRoot !== null && dirname(dir) === gateRoot) {
		if (gateWorkDirProblem(dir) !== null) return null;
		return inspectOne(dir, gateRoot, deps, false);
	}
	const root = dirname(dir);
	if (isSourceStageRoot(root, deps.home)) {
		if (!sourceStageMatches(dir)) return null;
		return inspectOne(dir, root, deps, false);
	}
	const verdict = inspectOne(dir, root, deps, false);
	const name = basename(dir);
	if (verdict === null || verdict.action === "QUARANTINE" || name.startsWith("omp-kit-work.") || !KITLIB_TMP_NAME.test(name)) return verdict;
	return { ...verdict, reason: `kitlib-${verdict.reason}` };
}

/**
 * Fleet-wide suite TMPDIR base (localbench lesson 2026-10-05): suite temp inside a
 * repo tree breaks git-tree guards, and anything under ~ breaks the scratch rule,
 * so fleet test temp lives outside every git tree and outside ~.
 */
export function fleetTestTmpBase(): string {
	return process.platform === "darwin" ? "/Users/Shared/omp-kit-tmp" : join("/tmp", "omp-kit-tmp");
}

export interface ScratchRootEntry {
	root: string;
	/** Where this root came from: override, developer, fleet-watch:<session>, herdr:<session>, chief, registered, fleet-test-tmp or temp. */
	sources: string[];
}

/**
 * The fleet's repos named by fleet-watch.json (every `sessions[].repo`, `herdr[].repo` and `chief.repo` that is an
 * absolute path). Read leniently: a stock user without the file, or a file that does not parse, names none.
 */
export function fleetWatchRepos(home: string): { repo: string; source: string }[] {
	let config: unknown;
	try {
		config = JSON.parse(readFileSync(fleetWatchConfigPath(home), "utf8"));
	} catch {
		return [];
	}
	if (typeof config !== "object" || config === null) return [];
	const record = config as Record<string, unknown>;
	const found: { repo: string; source: string }[] = [];
	const take = (entry: unknown, source: string): void => {
		if (typeof entry !== "object" || entry === null) return;
		const repo = (entry as Record<string, unknown>).repo;
		if (typeof repo === "string" && isAbsolute(repo)) found.push({ repo, source });
	};
	for (const key of ["sessions", "herdr"] as const) {
		const rows = record[key];
		if (!Array.isArray(rows)) continue;
		for (const row of rows) {
			const name = typeof row === "object" && row !== null ? (row as Record<string, unknown>).session : undefined;
			take(row, `${key === "sessions" ? "fleet-watch" : "herdr"}:${typeof name === "string" ? name : "unnamed"}`);
		}
	}
	take(record.chief, "chief");
	return found;
}

/**
 * PRINTDIRCAP1 (ompkit-fp72.120.16.240): where `scratch new` records a git repo's own var/agent-tmp that the default
 * set does not name (~/.claude is outside ~/Developer and fleet-watch). One file per root, named by the root's
 * sha256 and holding its path, so concurrent registrations never lose each other.
 */
export function scratchRootRegistryDir(env: NodeJS.ProcessEnv = process.env): string {
	return join(env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "omp-kit", "scratch-roots");
}

/**
 * `<repo>/var/agent-tmp` when `repo` is a git work tree top holding that dir, under the developer rule's no-symlink
 * checks (repo, var and agent-tmp are each real); null otherwise.
 */
function repoScratchRoot(repo: string): string | null {
	const root = join(repo, "var", "agent-tmp");
	try {
		if (isSymlink(repo) || !existsSync(join(repo, ".git")) || isSymlink(join(repo, "var")) || isSymlink(root) || !statSync(root).isDirectory()) return null;
	} catch {
		return null;
	}
	return root;
}

/** Registered roots that still pass repoScratchRoot; a record whose name is not its path's sha256 (a stage file) is ignored. Records hold fully-resolved paths, so a lexical cold check (no link walk) suffices. */
function registeredScratchRoots(coldVolumes: readonly string[]): string[] {
	const registry = scratchRootRegistryDir();
	let names: string[];
	try {
		names = readdirSync(registry);
	} catch {
		return [];
	}
	const roots: string[] = [];
	for (const name of names) {
		if (name.length !== 64) continue;
		const root = readText(join(registry, name));
		if (root === null || !isAbsolute(root) || resolve(root) !== root || createHash("sha256").update(root, "utf8").digest("hex") !== name) continue;
		if (coldTextHit(root, coldVolumes) === null && basename(root) === "agent-tmp" && repoScratchRoot(dirname(dirname(root))) === root) roots.push(root); // COLDROOT1: skip cold records before any stat
	}
	return roots;
}

function registerScratchRoot(root: string): boolean {
	if (onColdStorageVolume(root)) return false; // COLDROOT1: a cold root is never recorded
	const registry = scratchRootRegistryDir();
	try {
		ensureStateRootDir(registry, { keepExisting: true });
		atomicReplaceBytes(join(registry, createHash("sha256").update(root, "utf8").digest("hex")), Buffer.from(root, "utf8"), { mode: 0o600, durability: "full" });
		return true;
	} catch {
		return false;
	}
}

/**
 * Scratch roots with their sources, de-duplicated by real path so a symlink alias and its target are one root:
 * the explicit override alone, else ~/Developer/*, every repo fleet-watch.json names (outside ~/Developer too),
 * every repo root `scratch new` registered from inside that repo (PRINTDIRCAP1), the fleet test base and the omp-*
 * temp dirs. A fleet alias supplies discovery provenance, never retirement scope.
 */
export function resolveScratchRootEntries(home: string, purpose: "discovery" | "retirement" = "discovery"): ScratchRootEntry[] {
	const coldVolumes = coldStorageVolumes(home), coldCache = newColdWalkCache(), override = process.env.OMP_KIT_SCRATCH_ROOTS;
	const coldHit = (p: string): string | null => coldVolumes.length === 0 ? null : (coldTextHit(p, coldVolumes) ?? coldWalkHit(p, coldVolumes, coldCache));
	if (override !== undefined && override !== "") {
		return override.split(delimiter).map(part => part.trim()).filter(part => part !== "" && !underBlockedMount(part) && coldHit(part) === null).map(root => ({ root, sources: ["override"] }));
	}
	const byReal = new Map<string, ScratchRootEntry>();
	const add = (root: string, source: string, physical = false): void => {
		if (underBlockedMount(root) || coldHit(root) !== null) return; // NFSPROBE1/COLDROOT1: never realpath a blocked or cold root
		let key = root;
		if (!physical) try { key = realpathSync(root); } catch { /* keep the spelling */ }
		const known = byReal.get(key);
		if (known === undefined) byReal.set(key, { root, sources: [source] });
		else if (!known.sources.includes(source)) known.sources.push(source);
	};
	const dev = join(home, "Developer");
	let projects: string[] = [];
	try {
		projects = readdirSync(dev);
	} catch {
		projects = [];
	}
	for (const project of projects) {
		const candidate = join(dev, project, "var", "agent-tmp");
		try {
			if (coldHit(candidate) === null && !isSymlink(join(dev, project)) && !isSymlink(join(dev, project, "var")) && !isSymlink(candidate) && statSync(candidate).isDirectory()) {
				add(candidate, "developer"); // COLDROOT1: a linked project may reach a cold volume; check before any stat
			}
		} catch {
			continue;
		}
	}
	for (const { repo, source } of fleetWatchRepos(home)) {
		try {
			const real = coldHit(repo) !== null ? null : readableDirectoryPath(repo, purpose === "discovery"); // COLDROOT1: the lstat walk below would touch the cold target
			if (real === null) continue;
			const parent = join(real, "var"), candidate = join(parent, "agent-tmp");
			if (!underBlockedMount(candidate) && isRealDirectoryNoFollow(parent) && isRealDirectoryNoFollow(candidate)) add(candidate, source, true);
		} catch { /* missing or inaccessible fleet repo */ }
	}
	for (const root of registeredScratchRoots(coldVolumes)) add(root, "registered");
	try {
		if (!isSymlink(fleetTestTmpBase()) && statSync(fleetTestTmpBase()).isDirectory()) add(fleetTestTmpBase(), "fleet-test-tmp");
	} catch {
		/* absent until a suite creates it */
	}
	const tmpdir = process.env.TMPDIR ?? "/tmp";
	for (const base of [tmpdir, "/tmp"]) {
		let entries: string[] = [];
		try {
			entries = readdirSync(base);
		} catch {
			continue;
		}
		for (const entry of entries) {
			if (!entry.startsWith("omp-")) continue;
			const candidate = join(base, entry);
			try {
				if (isRealDirectoryNoFollow(candidate)) add(candidate, "temp");
			} catch {
				continue;
			}
		}
	}
	return [...byReal.values()];
}

export function resolveScratchRoots(home: string, purpose?: "discovery" | "retirement"): string[] {
	return resolveScratchRootEntries(home, purpose).map(entry => entry.root);
}
export function scratchRootForDirectory(dir: string, home: string): string | null {
	const resolvedDir = resolve(dir);
	for (const root of resolveScratchRoots(home, "retirement")) {
		const candidate = resolve(root);
		if (dirname(resolvedDir) === candidate && !isSymlink(candidate)) return candidate;
	}
	return null;
}

export interface OrphanProcess { pid: number; ppid: number; ageSeconds: number; command: string }

export interface ScratchOrphanLink { kind: "cwd" | "fd"; fd: string; path: string }
/** A plan is evidence, not permission: killOrphan reconstructs it under the users lock before each signal. */
export interface ScratchOrphanProof extends OrphanProcess, Incarnation {
	uid: number;
	executable: string;
	script: string | null;
	invocation: "script" | "python-c";
	root: string;
	dir: string;
	linkage: ScratchOrphanLink[];
	/** Stable filesystem/process metadata binds revalidation to the originally observed objects. */
	identity: string;
}
export interface ScratchOrphanDecision {
	pid: number;
	command: string;
	start: string | null;
	path: string | null;
	linkage: ScratchOrphanLink[];
	status: "eligible" | "preserved" | "refused" | "terminated";
	reason: string;
	proof?: ScratchOrphanProof;
}
export interface ScratchOrphanResult extends ScratchOrphanDecision { ok: boolean }

export function parseEtime(text: string): number | null {
	const match = /^(?:(\d+)-)?(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(text.trim());
	if (!match) return null;
	const days = Number(match[1] ?? 0);
	const hours = Number(match[2] ?? 0);
	const minutes = Number(match[3]);
	const seconds = Number(match[4]);
	if (![days, hours, minutes, seconds].every(Number.isFinite)) return null;
	return ((days * 24 + hours) * 60 + minutes) * 60 + seconds;
}

export function isHarnessServer(command: string): boolean {
	return HARNESS_SERVER_PATTERNS.some(pattern => command.includes(pattern));
}

/** Historical harness inventory for the read-only ownership doctor. NEVER grants signal authority. */
export function selectHarnessOrphans(processes: OrphanProcess[]): OrphanProcess[] {
	return processes.filter(proc =>
		proc.ppid === 1 && proc.ageSeconds > ORPHAN_MIN_AGE_S && isHarnessServer(proc.command));
}

export function listProcesses(run: ScratchRunner): OrphanProcess[] {
	const out = run(["ps", "-ww", "-axo", "pid=,ppid=,etime=,command="]);
	if (out.code !== 0) return [];
	const rows: OrphanProcess[] = [];
	for (const line of out.stdout.split("\n")) {
		const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*\S)\s*$/.exec(line);
		if (!match) continue;
		const age = parseEtime(match[3]!);
		if (age === null) continue;
		rows.push({ pid: Number(match[1]), ppid: Number(match[2]), ageSeconds: age, command: match[4]! });
	}
	return rows;
}

const ORPHAN_METADATA_TIMEOUT_MS = 3000;
// LSOFLOAD1: Darwin +D took 2.30 s alone and 2.30–2.54 s with three concurrent
// probes; 3 s made complete ownership evidence unavailable under load.
// Allow roughly 3x the measured loaded maximum, without changing the 15 s proof
// ceiling or accepting timed-out, warning-bearing, truncated or malformed evidence.
const ORPHAN_DIRECTORY_TIMEOUT_MS = 8000;
const ORPHAN_METADATA_BYTES = 256 * 1024;

function orphanRead(run: ScratchRunner, args: readonly string[]): ScratchRunResult | null {
	try {
		const out = run(args, { timeoutMs: Math.ceil(ORPHAN_METADATA_TIMEOUT_MS * loadFactor()) });
		return out.code === 0 && out.stderr === "" && out.stdout.length < ORPHAN_METADATA_BYTES ? out : null;
	} catch {
		return null;
	}
}

function privateObjectIdentity(path: string, uid: number, directory: boolean): string | null {
	try {
		const st = lstatSync(path);
		if (st.isSymbolicLink() || (directory ? !st.isDirectory() : !st.isFile() || st.nlink !== 1) || st.uid !== uid || (st.mode & 0o022) !== 0
			|| realpathSync(path) !== path) return null;
		// Directory mtimes change as the interpreter writes; their inode, owner and mode must not.
		return [st.dev, st.ino, st.uid, st.mode, ...(directory ? [] : [st.size, st.mtimeMs, st.ctimeMs])].join(":");
	} catch {
		return null;
	}
}

/** Read bounded regular metadata through a no-follow descriptor; replacement/mutation refuses the proof. */
interface OrphanRecord { text: string; identity: string }
function orphanRecord(path: string, uid: number, optional = false): OrphanRecord | null {
	let fd: number | undefined;
	try {
		fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		const before = fstatSync(fd);
		if (!before.isFile() || before.nlink !== 1 || before.uid !== uid || (before.mode & 0o022) !== 0 || before.size > 65536) return null;
		const buffer = Buffer.alloc(before.size + 1);
		let count = 0;
		while (count < buffer.length) {
			const next = readSync(fd, buffer, count, buffer.length - count, null);
			if (next === 0) break;
			count += next;
		}
		if (count !== before.size) return null;
		const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, count));
		const after = fstatSync(fd);
		const current = lstatSync(path);
		if (current.isSymbolicLink() || before.dev !== current.dev || before.ino !== current.ino
			|| before.uid !== current.uid || before.mode !== current.mode || before.nlink !== current.nlink
			|| before.size !== current.size || before.ctimeMs !== current.ctimeMs || before.mtimeMs !== current.mtimeMs
			|| before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) return null;
		return { text, identity: `${before.dev}:${before.ino}:${before.mode}:${before.ctimeMs}:${createHash("sha256").update(text).digest("hex")}` };
	} catch (error) {
		return optional && (error as NodeJS.ErrnoException).code === "ENOENT" ? { text: "", identity: "absent" } : null;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

function interpreterName(name: string): boolean {
	return name.length <= 128 && /^(?:Python|python(?:[0-9]+(?:\.[0-9]+)*)?|node|nodejs|bun)$/.test(name);
}

/** A basename alone can be forged. Bind the kernel image to an interpreter actually resolved on this host. */
function knownInterpreterExecutable(executable: string, run: ScratchRunner): boolean {
	const name = basename(executable);
	if (!interpreterName(name)) return false;
	for (const candidate of [process.execPath, ...[name, "python3", "python", "node", "nodejs", "bun"].flatMap(command => {
		const found = Bun.which(command);
		return found === null ? [] : [found];
	})]) {
		try { if (realpathSync(candidate) === executable) return true; } catch { /* Unresolvable runtimes grant no authority. */ }
	}
	if (process.platform === "darwin" && name.toLowerCase().startsWith("python")) {
		// Apple's python3 launchers can exec Python.app: realpath(launcher) is not the running image.
		// Query libproc inside the selected interpreter, without spawning another process there.
		const launcher = Bun.which("python3");
		if (launcher === null) return false;
		const program = "import ctypes,os,sys; image=ctypes.create_string_buffer(4096); "
			+ "library=ctypes.CDLL('/usr/lib/libproc.dylib',use_errno=True); "
			+ "size=library.proc_pidpath(ctypes.c_int(os.getpid()),image,ctypes.c_uint32(len(image))); "
			+ "sys.exit(1) if size<=0 else print(os.fsdecode(image.value))";
		const observed = orphanRead(run, [launcher, "-I", "-c", program]);
		if (observed !== null) {
			try { return realpathSync(observed.stdout.trim()) === executable; } catch { return false; }
		}
	}
	return false;
}

interface OrphanMetadata {
	uid: number; ppid: number; start: string; executable: string; command: string;
	script: string | null; invocation: "script" | "python-c"; argvIdentity: string;
}
function orphanMetadata(pid: number, run: ScratchRunner): OrphanMetadata | null {
	const out = orphanRead(run, ["ps", "-ww", "-p", String(pid), "-o", "uid=", "-o", "ppid=", "-o", "lstart=", "-o", "comm="]);
	if (out === null) return null;
	const lines = out.stdout.trim().split("\n");
	if (lines.length !== 1) return null;
	const fields = lines[0]!.trim().split(/\s+/);
	if (fields.length < 8 || !/^[0-9]+$/.test(fields[0]!) || !/^[0-9]+$/.test(fields[1]!)) return null;
	const start = fields.slice(2, 7).join(" ");
	if (parsePsStart(start) === null) return null;
	let executable: string;
	let argv: string[];
	let command: string, argvIdentity: string;
	try {
		if (process.platform === "linux") {
			executable = realpathSync(`/proc/${pid}/exe`);
			const fd = openSync(`/proc/${pid}/cmdline`, constants.O_RDONLY);
			let raw: Buffer;
			try {
				const buffer = Buffer.alloc(ORPHAN_METADATA_BYTES);
				const count = readSync(fd, buffer, 0, buffer.length, null);
				if (count === 0 || count === buffer.length) return null;
				raw = buffer.subarray(0, count);
			} finally { closeSync(fd); }
			argv = raw.toString("utf8").split("\0");
			if (argv[argv.length - 1] === "") argv.pop();
			command = argv.join(" ");
			argvIdentity = JSON.stringify(argv);
		} else if (process.platform === "darwin") {
			executable = realpathSync(fields.slice(7).join(" "));
			const args = orphanRead(run, ["ps", "-ww", "-p", String(pid), "-o", "args="]);
			if (args === null) return null;
			command = args.stdout.trim();
			argvIdentity = command;
			// Only the fixed interpreter option is classified. The entire -c program stays opaque,
			// including quotes/whitespace; ps's flattened text is never parsed as Python or as shell.
			argv = command.split(/\s+/, 3);
		} else return null;
	} catch {
		return null;
	}
	if (!knownInterpreterExecutable(executable, run)) return null;
	const pythonInline = basename(executable).toLowerCase().startsWith("python") && argv[1] === "-c"
		&& argv[2] !== undefined && argv[2].trim() !== "";
	if (pythonInline) return { uid: Number(fields[0]), ppid: Number(fields[1]), start, executable, command,
		script: null, invocation: "python-c", argvIdentity };
	// Non-inline invocation still needs an unambiguous real script path, not an eval/module/wrapper guess.
	if (process.platform === "darwin" && (command.includes("\n") || command.includes("'") || command.includes('"') || command.includes("\\"))) return null;
	const script = argv[1];
	if (script === undefined || !isAbsolute(script) || script.includes("\n") || script.includes("\r")) return null;
	try {
		if (realpathSync(script) !== script) return null;
	} catch {
		return null;
	}
	return { uid: Number(fields[0]), ppid: Number(fields[1]), start, executable, command, script, invocation: "script", argvIdentity };
}

/** Per-pid lsof records retain both process and fd identity; the global pathSet is not ownership evidence. */
function orphanLinks(pid: number, uid: number, executable: string, image: { dev: number; ino: number }, run: ScratchRunner): ScratchOrphanLink[] | null {
	const out = orphanRead(run, ["lsof", "-nP", "-a", "-p", String(pid), "-F0puftDin"]);
	if (out === null) return null;
	let observedPid: number | null = null, observedUid: number | null = null, fd: string | null = null;
	let device: string | null = null, inode: string | null = null;
	let executableSeen = false;
	const links: ScratchOrphanLink[] = [];
	for (const field of out.stdout.split("\0")) {
		const token = field.startsWith("\n") ? field.slice(1) : field;
		if (token === "" || token === "\n") continue;
		const value = token.slice(1);
		if (token[0] === "p") {
			if (observedPid !== null || Number(value) !== pid) return null;
			observedPid = Number(value);
		} else if (token[0] === "u") observedUid = Number(value);
		else if (token[0] === "f") { fd = value; device = null; inode = null; }
		else if (token[0] === "D") device = value;
		else if (token[0] === "i") inode = value;
		else if (token[0] === "t" && ["IPv4", "IPv6", "unix", "sock", "PIPE", "FIFO"].includes(value)) return null; // A service/pipe client outside scratch is unknown ownership.
		else if (token[0] === "n") {
			if (observedPid !== pid || observedUid !== uid || fd === null || value.includes("\n") || value.includes("\r")) return null;
			if (fd === "txt") {
				try {
					if (realpathSync(value) === executable && device !== null && inode !== null
						&& BigInt(device) === BigInt(image.dev) && BigInt(inode) === BigInt(image.ino)) executableSeen = true;
				} catch { /* Missing/stale image metadata never identifies the real executable. */ }
			} else if (fd === "cwd" || /^[0-9]+[rwu]?$/.test(fd)) {
				if (isAbsolute(value)) links.push({ kind: fd === "cwd" ? "cwd" : "fd", fd, path: value });
			}
		}
	}
	return observedPid === pid && observedUid === uid && executableSeen ? links : null;
}

function orphanDirectory(path: string, roots: readonly string[]): { root: string; dir: string } | null {
	for (const root of roots) {
		if (!path.startsWith(root + sep)) continue;
		const first = path.slice(root.length + 1).split(sep)[0];
		if (first !== undefined && first !== "" && first !== "." && first !== "..") return { root, dir: join(root, first) };
	}
	return null;
}

/** Positive capability: a real interpreter runs a script inside one recognized, exclusively abandoned session. */
export function inspectScratchOrphan(proc: OrphanProcess, home: string, deps: InspectDeps): ScratchOrphanDecision {
	try {
		const decision = inspectScratchOrphanMetadata(proc, home, deps);
		// Inline programs can contain credentials. Publish the image and opaque identity, never argv.
		const command = decision.proof === undefined ? "interpreter (arguments omitted)"
			: decision.proof.executable + (decision.proof.invocation === "python-c" ? " -c (payload omitted)" : "");
		decision.command = command;
		if (decision.proof !== undefined) decision.proof.command = command;
		return decision;
	} catch {
		return { pid: proc.pid, command: "interpreter (arguments omitted)", start: null, path: null, linkage: [], status: "refused", reason: "metadata-read-failed" };
	}
}

function inspectScratchOrphanMetadata(proc: OrphanProcess, home: string, deps: InspectDeps): ScratchOrphanDecision {
	const factor = loadFactor();
	const deadline = performance.now() + Math.ceil(15_000 * factor);
	const proofLiveness: Pick<LivenessDeps, "probe"> = { probe: recorded => {
		if (performance.now() >= deadline) throw new Error("orphan proof deadline");
		return (deps.liveness.probe ?? probeIncarnationSync)(recorded);
	} };
	let start: string | null = null, path: string | null = null;
	let linkage: ScratchOrphanLink[] = [];
	const refuse = (reason: string, status: "preserved" | "refused" = "refused"): ScratchOrphanDecision =>
		({ pid: proc.pid, command: proc.command, start, path, linkage, status, reason });
	if (!Number.isSafeInteger(proc.pid) || proc.pid <= 1) return refuse("pid-invalid");
	const meta = orphanMetadata(proc.pid, deps.run);
	if (meta === null) return refuse("interpreter-metadata-unproven");
	start = meta.start;
	const uid = process.getuid?.();
	if (uid === undefined || meta.uid !== uid) return refuse("foreign-uid", "preserved");
	if (meta.ppid !== 1) return refuse("parent-live-or-unproven", "preserved");
	const roots = resolveScratchRoots(home, "retirement").map(root => resolve(root));
	const exeStat = statSync(meta.executable, { throwIfNoEntry: false });
	if (exeStat === undefined || !exeStat.isFile()) return refuse("executable-image-unproven");
	const links = orphanLinks(proc.pid, uid, meta.executable, exeStat, deps.run);
	if (links === null) return refuse("process-file-linkage-unproven");
	const linkedSessions = new Map<string, { root: string; dir: string }>();
	for (const link of links) {
		const linked = orphanDirectory(link.path, roots);
		if (linked !== null) linkedSessions.set(linked.dir, linked);
	}
	// An inline interpreter has no script path. One exclusive cwd/FD-associated session, plus the same
	// private/dead-owner/no-seat/no-users proof below, supplies its scope; "-c" alone supplies none.
	const session = meta.script === null
		? (linkedSessions.size === 1 ? linkedSessions.values().next().value ?? null : null)
		: orphanDirectory(meta.script, roots);
	if (session === null) return refuse(meta.script !== null ? "script-outside-recognized-scratch"
		: linkedSessions.size > 1 ? "shared-scratch-linkage" : "no-recognized-scratch-linkage", "preserved");
	path = session.dir;
	linkage = links.filter(link => orphanDirectory(link.path, roots)?.dir === session.dir);
	if (linkage.length === 0) return refuse("no-cwd-or-fd-linkage");
	const rootIdentity = privateObjectIdentity(session.root, uid, true);
	const dirIdentity = privateObjectIdentity(session.dir, uid, true);
	const scriptIdentity = meta.script === null ? null : privateObjectIdentity(meta.script, uid, false);
	if (rootIdentity === null || dirIdentity === null || (meta.script !== null && scriptIdentity === null))
		return refuse("root-or-file-identity-unproven");
	const ownerRecord = orphanRecord(join(session.dir, ".owner"), uid);
	const usersRecord = orphanRecord(join(session.dir, SCRATCH_USERS_FILE), uid, true);
	const owner = ownerRecord === null ? null : parseOwnerFile(ownerRecord.text);
	if (ownerRecord === null || usersRecord === null || owner === null || !hasProcessIdentity(owner))
		return refuse("owner-or-users-metadata-unproven");
	if (!ownerMatchesScratchRoot(owner, session.root, session.dir, deps)
		|| !basename(session.dir).split(".").slice(1).includes(String(owner.pid))) return refuse("owner-root-mismatch");
	if (owner.bin === "hold") return refuse("held-by-bead", "preserved");
	const users = usersRecord.identity === "absent" ? [] : parseScratchUsers(usersRecord.text);
	if (users !== null && users.length > 64) return refuse("too-many-registered-users", "preserved");
	const seatVeto = (): ScratchOrphanDecision | null => {
		try {
			return owner.agent !== null && owner.session !== null
				&& (deps.liveness.seatLive?.(owner.agent, owner.session) ?? null) !== false
				? refuse("owner-seat-live-or-unknown", "preserved") : null;
		} catch {
			return refuse("ownership-probe-unavailable");
		}
	};
	const ownershipVeto = (): ScratchOrphanDecision | null => {
		try {
			const state = ownerIncarnationState(owner.pid, owner.processStart, proofLiveness);
			if (!isDead(state)) return refuse(state === "live" ? "owner-live" : "owner-unknown", "preserved");
			const seat = seatVeto();
			if (seat !== null) return seat;
			if (performance.now() >= deadline) return refuse("process-proof-deadline");
			if (blockingUsers(users, proofLiveness) !== null) return refuse("registered-user-live-or-unknown", "preserved");
			return null;
		} catch {
			return refuse("ownership-probe-unavailable");
		}
	};
	const initialVeto = ownershipVeto();
	if (initialVeto !== null) return initialVeto;
	// A process shared by two sessions is not this abandoned session's exclusive interpreter.
	if (links.some(link => { const other = orphanDirectory(link.path, roots); return other !== null && other.dir !== session.dir; }))
		return refuse("shared-scratch-linkage", "preserved");
	// Pin metadata again after all potentially slow liveness/lsof reads.
	const identity = createHash("sha256").update(JSON.stringify({
		uid, start, executable: meta.executable, executableIdentity: `${exeStat.dev}:${exeStat.ino}:${exeStat.ctimeMs}`,
		script: meta.script, invocation: meta.invocation, argvIdentity: meta.argvIdentity,
		root: session.root, dir: session.dir, rootIdentity, dirIdentity, scriptIdentity,
		ownerRecord: ownerRecord.identity, usersRecord: usersRecord.identity, command: meta.command })).digest("hex");
	if (JSON.stringify(orphanMetadata(proc.pid, deps.run)) !== JSON.stringify(meta)
		|| (meta.script !== null && scriptIdentity !== privateObjectIdentity(meta.script, uid, false))) return refuse("process-metadata-changed");
	if (!resolveScratchRoots(home, "retirement").some(root => resolve(root) === session.root)) return refuse("root-recognition-changed");
	const currentImage = statSync(meta.executable);
	if (currentImage.dev !== exeStat.dev || currentImage.ino !== exeStat.ino || currentImage.ctimeMs !== exeStat.ctimeMs)
		return refuse("executable-image-changed");
	const finalVeto = ownershipVeto();
	if (finalVeto !== null) return finalVeto;
	const remaining = Math.floor(deadline - performance.now());
	if (remaining <= 0) return refuse("process-proof-deadline");
	const exclusive = orphanDirectoryExclusive(session.dir, proc.pid, deps,
		Math.min(remaining, Math.ceil(ORPHAN_DIRECTORY_TIMEOUT_MS * factor)));
	if (exclusive !== true) return refuse(exclusive === false ? "other-process-using-scratch" : "directory-users-unproven", "preserved");
	if (rootIdentity !== privateObjectIdentity(session.root, uid, true) || dirIdentity !== privateObjectIdentity(session.dir, uid, true)
		|| ownerRecord.identity !== orphanRecord(join(session.dir, ".owner"), uid)?.identity
		|| usersRecord.identity !== orphanRecord(join(session.dir, SCRATCH_USERS_FILE), uid, true)?.identity)
		return refuse("ownership-metadata-changed");
	if (performance.now() >= deadline) return refuse("process-proof-deadline");
	let probe: Probe;
	try { probe = probeIncarnationSync({ pid: proc.pid, start }); } catch { return refuse("incarnation-unproven"); }
	if (probe.state !== "live") return refuse(`incarnation-${probe.state}`);
	// Signal-time inspection reaches this after both slow lsof observations,
	// so a seat that reappeared while either was running still vetoes the kill.
	const freshSeat = seatVeto();
	if (freshSeat !== null) return freshSeat;
	if (performance.now() >= deadline) return refuse("process-proof-deadline");
	const proof: ScratchOrphanProof = { ...proc, ppid: 1, command: meta.command, start, uid, executable: meta.executable,
		script: meta.script, invocation: meta.invocation, ...session, linkage, identity };
	return { pid: proc.pid, command: meta.command, start, path, linkage, status: "eligible", reason: "abandoned-scratch-interpreter", proof };
}

/** No unregistered live/unknown process may be sharing the abandoned session either. */
function orphanDirectoryExclusive(dir: string, pid: number, deps: InspectDeps, timeoutMs: number): boolean | null {
	const deadline = performance.now() + timeoutMs;
	const pids = deps.scopedLsof === undefined
		? scopedLsofPids(dir, deps.run, timeoutMs) : deps.scopedLsof(dir, timeoutMs);
	if (pids === null || pids.includes(1)) return null;
	if (pids.some(current => current !== pid)) return false;
	if (pids.length === 0) return null;
	const remaining = Math.min(Math.floor(deadline - performance.now()), deps.lsofProbeBudget?.remaining() ?? Infinity);
	if (remaining <= 0) return null;
	const byInode = lsofInodePids(dir, deps.run, remaining);
	if (byInode === null || byInode.includes(1)) return null;
	return !byInode.some(current => current !== pid);
}

/** Pin starts before inspecting directories so scoped discovery cannot admit a new incarnation. */
function scopedOrphanStarts(run: ScratchRunner): Map<number, string> {
	const starts = new Map<number, string>();
	let out: ScratchRunResult;
	try { out = run(["ps", "-axo", "pid=,ppid=,lstart="], { timeoutMs: ORPHAN_METADATA_TIMEOUT_MS }); } catch { return starts; }
	if (out.code !== 0 || out.timedOut || out.truncated || out.stderr !== "") return starts;
	for (const line of out.stdout.split("\n")) {
		const match = /^\s*([1-9][0-9]*)\s+1\s+(.+)$/.exec(line);
		if (match === null) continue;
		const pid = Number(match[1]);
		const start = normalizeStart(match[2]!);
		if (pid > 1 && Number.isSafeInteger(pid) && parsePsStart(start) !== null) starts.set(pid, start);
	}
	return starts;
}

function scratchOrphanDecisions(home: string, deps: InspectDeps,
	scoped?: { observed: ReadonlyMap<string, readonly number[] | null>; starts: ReadonlyMap<number, string>; canProbe: () => boolean }): ScratchOrphanDecision[] {
	// An eligible interpreter must have a cwd/FD path in recognized scratch. Use the invocation's
	// existing complete snapshot only to rule out discovery; it never authorizes a signal.
	const snapshot = deps.lsofSnapshot;
	const uid = process.getuid?.();
	if (uid === undefined || snapshot === undefined) return [];
	const interpreter = (proc: OrphanProcess) =>
		proc.ppid === 1 && interpreterName(basename(proc.command.trim().split(/\s+/, 1)[0] ?? ""));
	if (snapshot === null) {
		if (scoped === undefined) return [];
		const byPid = new Map<number, Set<string>>();
		for (const [dir, pids] of scoped.observed) {
			for (const pid of pids ?? []) {
				if (!scoped.starts.has(pid)) continue;
				let dirs = byPid.get(pid);
				if (dirs === undefined) byPid.set(pid, dirs = new Set());
				dirs.add(dir);
			}
		}
		if (byPid.size === 0) return [];
		const decisions: ScratchOrphanDecision[] = [];
		let checked = 0;
		for (const proc of listProcesses(deps.run)) {
			const dirs = byPid.get(proc.pid);
			if (dirs === undefined || !interpreter(proc)) continue;
			if (!scoped.canProbe() || checked++ >= SCOPED_LSOF_MAX_PROBES) break;
			const decision = inspectScratchOrphan(proc, home, deps);
			if (decision.path !== null && dirs.has(decision.path) && decision.start === scoped.starts.get(proc.pid))
				decisions.push(decision);
		}
		return decisions;
	}
	const roots = resolveScratchRoots(home, "retirement").map(root => resolve(root));
	const seen = new Set<string>();
	let linked = false;
	for (const path of snapshot) {
		const session = orphanDirectory(path, roots);
		if (session === null || seen.has(session.dir)) continue;
		seen.add(session.dir);
		const record = orphanRecord(join(session.dir, ".owner"), uid);
		const owner = record === null ? null : parseOwnerFile(record.text);
		if (owner !== null && hasProcessIdentity(owner)) { linked = true; break; }
	}
	if (!linked) return [];
	// The table is discovery only. Every candidate gets fresh bounded metadata; age/argv never authorize signals.
	return listProcesses(deps.run).filter(interpreter).map(proc => inspectScratchOrphan(proc, home, deps));
}

function inodeOf(path: string): string | null {
	try {
		const stat = statSync(path);
		return `${stat.dev}:${stat.ino}`;
	} catch {
		return null;
	}
}

type ExclusiveRename = (from: Buffer, to: Buffer) => number;
let exclusiveRename: ExclusiveRename | undefined;

/** Unlike renameSync, these kernel calls never overwrite even an empty destination directory. */
function exclusiveRenameErrno(from: string, to: string): number | null {
	if (exclusiveRename === undefined) {
		const ptr = FFIType.ptr, int = FFIType.i32;
		if (process.platform === "darwin") {
			const { symbols } = dlopen("libSystem.B.dylib", {
				renamex_np: { args: [ptr, ptr, int], returns: int }, __error: { args: [], returns: ptr },
			});
			exclusiveRename = (source, dest) => symbols.renamex_np(source, dest, 0x4) === 0 ? 0 // RENAME_EXCL
				: ffiRead.i32(symbols.__error()!, 0);
		} else if (process.platform === "linux") {
			const { symbols } = dlopen("libc.so.6", {
				renameat2: { args: [int, ptr, int, ptr, int], returns: int }, __errno_location: { args: [], returns: ptr },
			});
			exclusiveRename = (source, dest) => symbols.renameat2(-100, source, -100, dest, 1) === 0 ? 0 // AT_FDCWD, RENAME_NOREPLACE
				: ffiRead.i32(symbols.__errno_location()!, 0);
		} else return null;
	}
	return exclusiveRename(Buffer.from(`${from}\0`), Buffer.from(`${to}\0`));
}

function renameRetirementExclusive(from: string, to: string): boolean {
	const errno = exclusiveRenameErrno(from, to);
	if (errno === 0) return true;
	// Errnos that mean the mount cannot do an atomic no-replace rename at all: the managed macOS ovnfs NFS mount answers
	// ENOTSUP (measured 45), so no RENAME_EXCL exists there.
	const unsupported = errno !== null && (process.platform === "darwin"
		? errno === 45 /* ENOTSUP */ || errno === 78 /* ENOSYS */ || errno === 22 /* EINVAL */
		: process.platform === "linux" && (errno === 95 /* EOPNOTSUPP */ || errno === 38 /* ENOSYS */ || errno === 22 /* EINVAL */));
	if (!unsupported) return false;
	// SCRATCHREAP2: the ovnfs NFS mount has no RENAME_EXCL (measured ENOTSUP), so an expired quarantine entry under a
	// checkout could never be retired and its delete returned delete-quarantine-failed every run. Fail closed when
	// anything already occupies the destination, then use the ordinary rename: the staging name is a 128-bit nonce
	// in the same directory, so a racing replacement is not a practical path.
	try {
		if (lstatSync(to, { throwIfNoEntry: false }) !== undefined) return false;
		renameSync(from, to);
		return true;
	} catch {
		return false;
	}
}

function renameQuarantineExclusive(from: string, to: string): void {
	const errno = exclusiveRenameErrno(from, to);
	if (errno === 0) return;
	const code = errno === null ? "ENOTSUP" : getSystemErrorName(-errno);
	throw Object.assign(new Error(`exclusive rename '${from}' -> '${to}' was refused`), { code });
}

/** Restore only the pinned stage, without overwriting a recreated destination. */
function rollbackQuarantine(staged: string, dir: string, identity: string): string | null {
	try {
		if (isSymlink(staged) || inodeOf(staged) !== identity)
			return "quarantine pathname no longer refers to the pinned directory";
		if (renameRetirementExclusive(staged, dir)) return null;
		if (lstatSync(dir, { throwIfNoEntry: false }) !== undefined)
			return "EEXIST: original pathname was recreated; retained the quarantined directory";
		return "exclusive quarantine rollback was refused";
	} catch (error) {
		return osErrorText(error);
	}
}

const RETIREMENT_STAGE_PREFIX = ".omp-kit-retiring-";

interface RetirementIntent { stage: string; identity: string; ownerHash: string; markerHash: string; raw: string }
type RetirementBinding = Pick<RetirementIntent, "identity" | "ownerHash" | "markerHash">;

const retirementHash = (text: string) => createHash("sha256").update(text).digest("hex");

function retirementJournal(dir: string, home: string): string {
	return join(dirname(reapLogPath(home)), "scratch-retirement", retirementHash(dir));
}

/** Read bounded regular files only. A FIFO or link in an interrupted tree is not release evidence. */
function retirementText(path: string, max: number): string | null {
	const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile() || stat.size > max || stat.uid !== process.geteuid?.()) return null;
		const bytes = Buffer.allocUnsafe(stat.size + 1);
		return readSync(fd, bytes, 0, bytes.length, 0) === stat.size ? bytes.toString("utf8", 0, stat.size) : null;
	} finally {
		closeSync(fd);
	}
}

function readRetirementIntent(dir: string, home: string): RetirementIntent | null | false {
	try {
		const path = retirementJournal(dir, home);
		const raw = retirementText(path, 320);
		if (raw === null) return false;
		const [key, nonce, identity, ownerHash, markerHash, extra] = raw.split(" ");
		if (key !== basename(path) || extra !== undefined || nonce === undefined || !/^[a-f0-9]{32}$/.test(nonce) ||
			identity === undefined || !/^\d+:\d+$/.test(identity) || ownerHash === undefined || !CAPABILITY_SHA256_PATTERN.test(ownerHash) ||
			markerHash === undefined || !CAPABILITY_SHA256_PATTERN.test(markerHash)) return false;
		return { stage: join(dirname(dir), `${RETIREMENT_STAGE_PREFIX}${nonce}`), identity, ownerHash, markerHash, raw };
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : false;
	}
}

function retirementBinding(identity: string, owner: string, marker: string): RetirementBinding {
	return { identity, ownerHash: retirementHash(owner), markerHash: retirementHash(marker) };
}

function intentMatchesTree(intent: RetirementIntent): boolean {
	try {
		const st = lstatSync(intent.stage);
		if (!st.isDirectory() || `${st.dev}:${st.ino}` !== intent.identity) return false;
		const owner = retirementText(join(intent.stage, ".owner"), 8192);
		const marker = retirementText(join(intent.stage, RELEASE_FILE), 8192);
		return owner !== null && marker !== null && retirementHash(owner) === intent.ownerHash && retirementHash(marker) === intent.markerHash;
	} catch {
		return false;
	}
}

function clearRetirementIntent(dir: string, home: string, staged: string): void {
	try {
		const intent = readRetirementIntent(dir, home);
		if (intent && intent.stage === staged) unlinkSync(retirementJournal(dir, home));
	} catch {
		// A stale record without its staged inode cannot authorize a later retirement.
	}
}

/** Move off the public name on the same filesystem before the last two FD observations. */
function stageScratchRetirement(path: string, home: string, at: string, binding?: RetirementBinding): string {
	const nonce = randomBytes(16).toString("hex");
	const staged = join(dirname(path), `${RETIREMENT_STAGE_PREFIX}${nonce}`);
	const journal = binding === undefined ? undefined : retirementJournal(path, home);
	if (journal !== undefined && binding !== undefined) {
		const prior = readRetirementIntent(path, home);
		if (prior === false || (prior && lstatSync(prior.stage, { throwIfNoEntry: false }) !== undefined))
			throw new Error("a previous retirement must be reconciled");
		ensureStateRootDir(dirname(journal), { keepExisting: true });
		atomicReplaceBytes(journal, Buffer.from(`${basename(journal)} ${nonce} ${binding.identity} ${binding.ownerHash} ${binding.markerHash}`),
			{ mode: 0o600, durability: "full" });
	}
	appendLog(home, { event: "retirement-stage", dir: staged, original_dir: path, at, ...(journal === undefined ? {} : { journal }) });
	if (!renameRetirementExclusive(path, staged)) {
		if (journal !== undefined) clearRetirementIntent(path, home, staged);
		throw new Error("exclusive staging rename failed");
	}
	return staged;
}

function restoreScratchRetirement(staged: string, original: string, identity: string): boolean {
	try {
		return !isSymlink(staged) && inodeOf(staged) === identity && renameRetirementExclusive(staged, original);
	} catch {
		return false;
	}
}

/** SCRATCHSTARVE1: one root's scan record: when any of its entries was last visited, and where the next visit resumes inside it. */
export interface RootScan { at: number; cursor: string | null }

export interface ReaperCursorStore {
	load(): string | null;
	save(cursor: string | null): void;
	/** Per-root scan records; absent on a store that keeps only the global cursor. */
	loadRoots?(): Record<string, RootScan>;
	saveRoots?(roots: Record<string, RootScan>): void;
}

/** REAPTIMEOUT1: where a budgeted run persists its scan position: beside jobs/scratch-reaper.json. */
export function reaperCursorPath(home: string): string {
	const root = process.env.XDG_STATE_HOME ?? join(home, ".local", "state");
	return join(root, "omp-kit", "jobs", "scratch-reaper.cursor.json");
}

function readCursorFile(path: string): { cursor: string | null; roots: Record<string, RootScan> } {
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
		if (typeof parsed !== "object" || parsed === null) return { cursor: null, roots: {} };
		const record = parsed as { cursor?: unknown; roots?: unknown };
		const roots: Record<string, RootScan> = {};
		if (typeof record.roots === "object" && record.roots !== null) {
			for (const [root, value] of Object.entries(record.roots)) {
				if (typeof value !== "object" || value === null) continue;
				const scan = value as { at?: unknown; cursor?: unknown };
				if (typeof scan.at === "number" && Number.isFinite(scan.at) && (scan.cursor === null || typeof scan.cursor === "string"))
					roots[root] = { at: scan.at, cursor: scan.cursor };
			}
		}
		return { cursor: typeof record.cursor === "string" ? record.cursor : null, roots };
	} catch {
		return { cursor: null, roots: {} };
	}
}

/** REAPTIMEOUT1: file-backed scan-position store; IO failures read as uncovered and never fail a run. */
export function fileReaperCursorStore(home: string): ReaperCursorStore {
	const path = reaperCursorPath(home);
	const write = (state: { cursor: string | null; roots: Record<string, RootScan> }): void => {
		try {
			ensureStateRootDir(dirname(path), { keepExisting: true });
			writeFileSync(path, `${JSON.stringify({ cursor: state.cursor, roots: state.roots, updated_at: new Date().toISOString() })}\n`, { mode: 0o600 });
		} catch {
			/* Best effort: the next run rescans from the stored or start position. */
		}
	};
	return {
		load: (): string | null => readCursorFile(path).cursor,
		save: (cursor: string | null): void => write({ cursor, roots: readCursorFile(path).roots }),
		loadRoots: (): Record<string, RootScan> => readCursorFile(path).roots,
		saveRoots: (roots: Record<string, RootScan>): void => write({ cursor: readCursorFile(path).cursor, roots }),
	};
}

/**
 * REAPTIMEOUT1: per-run bounds so the census fits under the service cap. A larger census than
 * one run's budget is covered across successive runs via the cursor; each run stays inside its
 * entry budget and stops starting new dirs past deadlineMs (the in-flight dir finishes).
 */
export const SCRATCH_REAPER_ENTRY_BUDGET = 1500;
/** REAPTIMEOUT1: one lsof snapshot serves fd rechecks this long before a bounded refresh. */
export const SCRATCH_REAPER_SNAPSHOT_REFRESH_MS = 60_000;
/** REAPTIMEOUT1: the reaper body keeps this much of its cap past applyScratch for browser, ledger and receipt work. */
export const SCRATCH_REAPER_HEADROOM_MS = 240_000;

/** SCRATCHSTARVE1: a root whose last visit is older than this is scanned before the sorted cursor continues. */
export const SCRATCH_REAPER_ROOT_STALE_MS = 24 * 60 * 60 * 1000;
/** SCRATCHSTARVE1: share of the deadline left at the start of judging that judging may spend; the rest acts on what was judged. */
const SCRATCH_REAPER_JUDGE_SHARE = 0.5;

export interface ApplyDeps extends InspectDeps {
	home: string;
	/** Signal seam used by safety regressions; reached only after the complete production proof. */
	kill?: (pid: number, signal: "SIGTERM" | "SIGKILL") => boolean;
	remove?: (path: string) => void;
	/** Hold discharge probe (ompkit-774u.15): true when the hold's bead is closed, false when open, null when
	unprovable. Defaults to a read-only `br show --json` through the runner; null fails open to a veto (keep). */
	beadClosed?: (bead: string) => boolean | null;
	/** REAPTIMEOUT1: max session dirs inspected and applied per run; undefined means the whole census. */
	entryBudget?: number;
	/** REAPTIMEOUT1: epoch ms after which no new dir starts; undefined means no deadline. */
	deadlineMs?: number;
	/**
	 * REAPTIMEOUT1: scan-position persistence across runs. Undefined resolves to the file store
	 * beside the job receipt; null disables persistence (every run rescans from the start).
	 */
	cursorStore?: ReaperCursorStore | null;
	/** SCRATCHSTARVE1: scoped lsof scans one run may spend judging entries (default 8); judging stops when they are spent and the cursor resumes there. */
	scanProbes?: number;
	/** REAPTIMEOUT1: snapshot refresh cadence in ms; defaults to SCRATCH_REAPER_SNAPSHOT_REFRESH_MS. */
	snapshotRefreshMs?: number;
	/** Rename seam for the quarantine move: the default renameSync throws EXDEV across devices, and the
	 * caller falls back to a same-root quarantine. A test plants an EXDEV thrower for the global dir. */
	renameDir?: (src: string, dst: string) => void;
	/** NFSPROBE1: before the census, probe every mount a launchd-launched process may be unable to open (network volumes and
	 * anything under /Volumes); roots under a mount whose probe times out are never discovered and are reported in
	 * `blockedMounts`. Off by default (the production reaper job turns it on): a probe is one extra child per mount. */
	probeNetworkMounts?: boolean;
	/** The probe command for one mount. Default `ls -A MOUNT`; the reaper job probes with its own binary, because a platform
	 * binary such as ls is denied a removable volume at once while the kit's binary blocks on the same open. */
	mountProbe?: (mount: string) => { args: readonly string[]; env?: Record<string, string> };
	/** Deadline of one mount probe; defaults to NETWORK_PROBE_TIMEOUT_MS. */
	networkProbeTimeoutMs?: number;
}

function isBeadClosed(bead: string, deps: ApplyDeps): boolean | null {
	if (deps.beadClosed !== undefined) {
		try {
			return deps.beadClosed(bead);
		} catch {
			return null;
		}
	}
	let result: ScratchRunResult;
	try {
		result = deps.run(["br", "show", bead, "--json", "--no-auto-import", "--no-auto-flush"], { timeoutMs: 15_000 });
	} catch {
		return null;
	}
	if (result.code !== 0) return null;
	try {
		const parsed: unknown = JSON.parse(result.stdout);
		const rows: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
		const row = rows.find(item => typeof item === "object" && item !== null
			&& (item as Record<string, unknown>).id === bead) ?? (rows.length === 1 ? rows[0] : undefined);
		if (typeof row !== "object" || row === null) return null;
		const status = (row as Record<string, unknown>).status;
		if (typeof status !== "string") return null;
		return status === "closed" || status === "tombstone";
	} catch {
		return null;
	}
}

export interface ReapEvent { event: string; dir: string; at: string; [key: string]: unknown }

const MAX_REAP_LOG_BYTES = 1_048_576;

export function appendLog(home: string, event: ReapEvent): void {
	try {
		const path = reapLogPath(home);
		ensureStateRootDir(dirname(path), { keepExisting: true });
		let record = `${JSON.stringify(event)}\n`;
		if (Buffer.byteLength(record) > MAX_REAP_LOG_BYTES) return;
		if (existsSync(path)) {
			const current = lstatSync(path);
			if (!current.isFile() || current.isSymbolicLink()) return;
			if (current.size + Buffer.byteLength(record) > MAX_REAP_LOG_BYTES) {
				const rotated = `${path}.1`;
				if (existsSync(rotated)) {
					const prior = lstatSync(rotated);
					if (!prior.isFile() || prior.isSymbolicLink()) return;
					rmSync(rotated);
				}
				if (current.size <= MAX_REAP_LOG_BYTES) renameSync(path, rotated);
				else rmSync(path);
			}
		}
		appendFileSync(path, record, { mode: 0o600 });
	} catch {
		/* logging never blocks the verdict */
	}
}

function immutableFlagPresent(path: string, deps: ApplyDeps): boolean {
	try {
		// The immutable bit may live on any descendant, not only the quarantine root. -P is
		// find's default: symlinks stay entries and their targets are never inspected.
		const result = deps.run(["/usr/bin/find", path, "(", "-flags", "+uchg", "-o", "-flags", "+schg", ")", "-print0", "-quit"],
			{ timeoutMs: LSOF_TIMEOUT_MS });
		if (result.code !== 0 || result.stdout.length > 8192) return false;
		const end = result.stdout.indexOf("\0");
		if (end <= 0 || end !== result.stdout.length - 1) return false;
		const flagged = result.stdout.slice(0, end);
		return flagged === path || flagged.startsWith(`${path}${sep}`);
	} catch {
		return false;
	}
}

function removeExpiredEntry(path: string, entry: string, owner: ScratchOwner | null, released: ReleaseRecord | null,
	home: string, deps: ApplyDeps, at: string): ScratchVerdict {
	const verdictOwner = released?.owner ?? owner;
	let original: { dev: number; ino: number; mtimeMs: number } | null = null;
	try {
		const stat = lstatSync(path);
		if (!stat.isSymbolicLink()) original = { dev: stat.dev, ino: stat.ino, mtimeMs: stat.mtimeMs };
	} catch {
		/* A missing path cannot be safely marked after the delete attempt. */
	}
	if (original === null)
		return { dir: path, action: "SKIP", reason: "inode-proof-unavailable", owner: verdictOwner, sizeBytes: 0 };
	const ownerBefore = readText(join(path, ".owner"));
	const releaseBefore = readText(join(path, ".omp-kit-release"));
	const observedOwner = ownerBefore === null ? null : parseOwnerFile(ownerBefore);
	if (JSON.stringify(observedOwner) !== JSON.stringify(owner) ||
		(released !== null && (released.ownerText !== ownerBefore || released.markerText !== releaseBefore || readReleaseRecord(path) === null)))
		return { dir: path, action: "SKIP", reason: "final-delete-recheck-failed", owner: verdictOwner, sizeBytes: 0 };
	const transfer = transferForRetirement(path, home, observedOwner, released, deps);
	if (transfer && "reason" in transfer)
		return { dir: path, action: "SKIP", ...transfer, owner: verdictOwner, sizeBytes: 0 };
	// QRELEASED1: our own unreadable dir inside an entry the policy already chose to delete (a 000 `job-leases`) made
	// `lsof +D` warn and the walk lose freshness, so the proofs failed closed forever. Grant owner rwx first, as REAPRO1
	// does before a retry: lstat only, symlinks never followed, nothing outside the entry touched.
	// Evidence already had to be readable. Changing its modes now would invalidate the content seal.
	if (transfer === null) grantOwnerWrite(path);
	const measure: { entries: number; newestMtimeMs: number | null; sizeBytes: number } = { entries: 0, newestMtimeMs: original.mtimeMs, sizeBytes: 0 };
	const bytesBefore = measure.sizeBytes = dirSize(path, measure);
	// Cap each inode walk at the batch deadline and at two minutes (base + 1 ms per entry), without using a name-probe slot.
	const walkLimit = Math.min(120_000, scaledLsofMs(deps) + measure.entries);
	let inodeTimedOut = false;
	const inodeClear = (target: string) => {
		const remaining = Math.min(walkLimit, (deps.deadlineMs ?? Infinity) - Date.now());
		inodeTimedOut = remaining <= 0;
		return inodeTimedOut ? null : lsofInodesClear(target, deps.run, remaining, (_, timedOut) => { inodeTimedOut = timedOut === true; });
	};
	const finalHeld: ScratchVerdict = { dir: path, action: "SKIP", reason: "final-delete-recheck-failed",
		owner: verdictOwner, sizeBytes: bytesBefore };
	// Expiry precedes the system census. A confirmed row timeout is incomplete
	// inspection even without that census, not proof of absence or a failed delete.
	const proofHeld = (clear: false | null): ScratchVerdict => ({ ...finalHeld,
		reason: clear === false ? "owner-released-but-open-fds-present" : inodeTimedOut ? EXPIRY_INODE_PROOF_TIMEOUT
			: lsofSystemicOk(deps) ? "lsof-deferred" : "lsof-evidence-unavailable",
		cause: clear === false ? "open-fd" : "lsof-unavailable" });
	const clear = inodeClear(path);
	if (clear !== true) return proofHeld(clear);
	try {
		const current = lstatSync(path);
		if (current.dev !== original.dev || current.ino !== original.ino || current.isSymbolicLink() ||
			readText(join(path, ".owner")) !== ownerBefore || readText(join(path, RELEASE_FILE)) !== releaseBefore)
			return finalHeld;
		if (measure.newestMtimeMs !== null) measure.newestMtimeMs = Math.max(measure.newestMtimeMs, current.mtimeMs);
	} catch {
		return finalHeld;
	}
	// Reuse traversal freshness here: never run another recursive walk after open-file proof.
	const eligibility = quarantineExpiryDecision(path, home, observedOwner,
		ownerBefore !== null && observedOwner === null, released !== null, deps, measure);
	if (eligibility.action !== "DELETE")
		return { dir: path, ...eligibility, owner: verdictOwner, sizeBytes: bytesBefore };
	const user = blockingScratchUser(path, deps.liveness);
	if (user !== null) {
		appendLog(home, { event: "skip", dir: path, at, action: "LIVE", reason: "user-live", detail: describeUserBlock(user) });
		return { dir: path, action: "LIVE", reason: "user-live", owner: verdictOwner, sizeBytes: bytesBefore };
	}
	const identity = `${original.dev}:${original.ino}`;
	let staged: string;
	try {
		if (isSymlink(path) || inodeOf(path) !== identity ||
			readText(join(path, ".owner")) !== ownerBefore || readText(join(path, RELEASE_FILE)) !== releaseBefore) return finalHeld;
		staged = stageScratchRetirement(path, home, at);
	} catch {
		return { ...finalHeld, reason: "delete-quarantine-failed" };
	}
	const restore = (result: ScratchVerdict): ScratchVerdict => restoreScratchRetirement(staged, path, identity) ? result
		: { ...finalHeld, dir: staged, reason: "quarantine-rollback-failed",
			detail: `Retirement held at ${staged}; could not restore original ${path}.` };
	const priorPaths = [path];
	const unmarked = path.replace(/\.delete-[0-9]+$/, "");
	if (unmarked !== path) priorPaths.push(unmarked);
	const finalNames = scratchRetirementNamesClear(deps, staged, priorPaths);
	const finalClear = finalNames === true ? inodeClear(staged) : finalNames;
	if (finalClear !== true) return restore(proofHeld(finalClear));
	try {
		const current = lstatSync(staged);
		if (current.dev !== original.dev || current.ino !== original.ino || current.isSymbolicLink() ||
			readText(join(staged, ".owner")) !== ownerBefore || readText(join(staged, RELEASE_FILE)) !== releaseBefore ||
			lstatSync(path, { throwIfNoEntry: false }) !== undefined) return restore(finalHeld);
	} catch {
		return restore(finalHeld);
	}
	if (transferChanged(transfer, staged)) return restore({ ...finalHeld, reason: "ref-transfer-unproven" });
	if (observedOwner !== null) {
		const creator = childCreatorSession(observedOwner);
		if (creator !== undefined && ownerSessionLive(observedOwner, creator, deps.liveness) !== false) return restore(finalHeld);
	}
	let errorCode: string | null = null;
	try {
		if (deps.remove) deps.remove(staged);
		else removeTreeRetrying(staged);
	} catch (error) {
		errorCode = (error as NodeJS.ErrnoException).code ?? null;
	}
	if (errorCode === "ENOENT" && !existsSync(staged)) errorCode = null;
	if (errorCode !== null || existsSync(staged)) {
		const present = existsSync(staged);
		const clear = present ? inodeClear(staged) : finalClear;
		if (present && !restoreScratchRetirement(staged, path, identity)) {
			const cause = clear === false ? "open-fd" : clear === null ? "lsof-unavailable"
				: errorCode === "EACCES" ? "permission" : "unknown";
			const detail = `Removal failed at ${staged}; could not restore original ${path}.`;
			appendLog(home, { event: "delete-failed", dir: staged, original_dir: path, at, cause, error_code: errorCode });
			return { ...finalHeld, reason: "delete-failed", cause, detail };
		}
		const immutable = present && errorCode === "EPERM" && immutableFlagPresent(path, deps);
		// SCRATCHREAP2 (ompkit-3gxfa): a user-immutable flag is a refusal, not a failure. The path
		// is protected (uchg/schg: set deliberately, e.g. archived patches), so the run stays COMPLETE
		// with refused_count; every other delete failure still fails the run. The entry is left in
		// place (no .delete- marker: it is held, not failed) and retried next run.
		if (immutable) {
			const refused: ScratchVerdict = { dir: path, action: "SKIP", reason: "user-immutable",
				owner: verdictOwner, sizeBytes: dirSize(path), cause: "immutable-flag" };
			appendLog(home, { event: "user-immutable", dir: path, at, entry: basename(path), source_entry: entry,
				cause: "immutable-flag", error_code: errorCode });
			return refused;
		}
		const cause = clear === false ? "open-fd"
			: clear === null ? "lsof-unavailable"
				: errorCode === "EACCES" ? "permission"
					: immutable ? "immutable-flag"
						: errorCode === "EPERM" ? "unknown"
							: existsSync(path) ? "delete-leftover" : "unknown";
		let failedPath = path;
		if (clear === true && !entry.includes(".delete-")) {
			try {
				const current = lstatSync(path);
				const marked = `${path}.delete-${process.pid}`;
				if (current.isDirectory() && current.dev === original.dev && current.ino === original.ino &&
					!existsSync(marked)) {
					renameSync(path, marked);
					failedPath = marked;
				}
			} catch {
				/* Keep the original path when a durable marker cannot be written safely. */
			}
		}
		const failed: ScratchVerdict = { dir: failedPath, action: "SKIP", reason: "delete-failed",
			owner: verdictOwner, sizeBytes: dirSize(failedPath), cause };
		appendLog(home, { event: "delete-failed", dir: failedPath, at, entry: basename(failedPath), source_entry: entry,
			cause, error_code: errorCode });
		return failed;
	}
	const deleted: ScratchVerdict = { dir: path, action: "DELETE", reason: eligibility.reason, owner: verdictOwner, sizeBytes: bytesBefore };
	appendLog(home, { event: "delete-quarantined", dir: path, at, entry, owner: verdictOwner?.pid ?? null, sizeBytes: bytesBefore });
	return deleted;
}

/** The same dynamic eligibility policy runs before expensive proof and again at the final delete gate. */
function quarantineExpiryDecision(path: string, home: string, owner: ScratchOwner | null, malformed: boolean,
	released: boolean, deps: ApplyDeps, measurement?: { sizeBytes: number; newestMtimeMs: number | null }): { action: "DELETE" | "LIVE" | "SKIP"; reason: string } {
	const now = deps.now ?? Date.now();
	if (owner === null) {
		const fresh = measurement === undefined ? idleSince(path, now) : measurement.newestMtimeMs;
		if (fresh === null) return { action: "SKIP", reason: "idle-proof-unavailable" };
		if (fresh >= now - QUARANTINE_IDLE_MS) return { action: "SKIP", reason: "quarantine-active-mtime" };
	}
	// A verified release discharges the parent lease, not a live child's use of the entry.
	const creator = owner === null ? undefined : childCreatorSession(owner);
	if (owner !== null && creator !== undefined) {
		const blocked = childLeaseBlock(ownerSessionLive(owner, creator, deps.liveness));
		if (blocked !== null) return blocked;
	} else if (!released && owner !== null && owner.bin !== "hold" && owner.agent !== null && owner.session !== null) {
		const seat = deps.liveness.seatLive?.(owner.agent, owner.session) ?? null;
		if (seat === true) return { action: "LIVE", reason: "owner-seat-alive" };
		// WRITERBUDGET1 (ompkit-9kunz): an unproven seat is not death proof. Only a seat proven dead falls through
		// to the incarnation evidence below; an unknown seat keeps the entry, and a scheduled run's own stop marker
		// (latest receipt interrupted at BROWSER_INSPECT) is never treated as proof that any seat is gone.
		if (seat === null) return { action: "SKIP", reason: "owner-seat-liveness-unproven" };
	}
	if (released) return { action: "DELETE", reason: "quarantine-expired-owner-released" };
	// A hold is owed until its bead is proven closed; expiry alone never discharges it.
	if (owner && !malformed && owner.bin === "hold") {
		const closed = owner.bead === null ? null : isBeadClosed(owner.bead, deps);
		if (closed !== true) {
			const ms = owner.expires === null ? NaN : Date.parse(owner.expires);
			const reason = !Number.isNaN(ms) && ms <= now ? "quarantine-hold-expired" : "quarantine-hold-active";
			appendLog(home, { event: reason, dir: path, at: new Date(now).toISOString(), bead: owner.bead,
				entry: basename(path), sizeBytes: measurement?.sizeBytes ?? dirSize(path) });
			return { action: "SKIP", reason };
		}
	}
	if (creator !== undefined) return { action: "DELETE", reason: "quarantine-expired-creator-session-ended" };
	if (!owner || malformed || !hasProcessIdentity(owner)) return { action: "DELETE", reason: "quarantine-expired" };
	const state = ownerIncarnationState(owner.pid, owner.processStart, deps.liveness);
	if (state === "live" || state === "unknown")
		return { action: "SKIP", reason: state === "unknown" ? "owner-liveness-unproven" : "quarantine-owner-active" };
	return { action: "DELETE", reason: `quarantine-expired-owner-${state}` };
}

interface ReleaseRecord { owner: ScratchOwner; ownerText: string; markerText: string; releasedAt: string; legacy: boolean; legacyName: string | null;
	/** The destination the owner named when releasing (ompkit-774u.15): evidence and promote carry the reference that proves it; absent is the unbinned legacy release. */
	bin: ScratchBin | null; ref: string | null }

const RELEASE_MARKER_REQUIRED = ["version", "owner_sha256", "device", "inode", "released_at"] as const;
const RELEASE_MARKER_OPTIONAL = ["legacy", "legacy_name", "release_reason", "release_actor", "legacy_owner_b64", "bin", "ref"] as const;
const REF_PATTERN = /^(?:file:[^\s]{1,400}|bead:[A-Za-z0-9][A-Za-z0-9._-]{0,63})$/;
const RELEASE_BINS: readonly ScratchBin[] = ["throwaway", "evidence", "promote"];

function parseReleaseMarker(text: string): Omit<ReleaseRecord, "owner" | "ownerText" | "legacy" | "legacyName"> & { ownerHash: string; device: string; inode: string; legacyName: string | null; releaseReason: string | null } | null {
	const seen: Record<string, string> = {};
	for (const line of text.split("\n")) {
		if (line === "") continue;
		const eq = line.indexOf("=");
		if (eq < 0) return null;
		const key = line.slice(0, eq);
		const value = line.slice(eq + 1);
		if (!(RELEASE_MARKER_REQUIRED as readonly string[]).includes(key) &&
			!(RELEASE_MARKER_OPTIONAL as readonly string[]).includes(key)) return null;
		// LEGACYEMPTY1 (ompkit-fp72.120.16.100): the base64 of an empty .owner is "", and the legacy release writes it;
		// every other key still refuses an empty value.
		if ((value === "" && key !== "legacy_owner_b64") || /[\t\r\n]/.test(value) || seen[key] !== undefined) return null;
		seen[key] = value;
	}
	for (const key of RELEASE_MARKER_REQUIRED) if (seen[key] === undefined) return null;
	if (seen.version !== "1" || !/^[0-9a-f]{64}$/.test(seen.owner_sha256!) || !/^\d+$/.test(seen.device!) ||
		!/^\d+$/.test(seen.inode!) || !Number.isFinite(Date.parse(seen.released_at!))) return null;
	const legacy = seen.legacy === "1";
	if (seen.legacy !== undefined && !legacy) return null;
	if (legacy && (seen.legacy_name === undefined || seen.release_reason === undefined)) return null;
	if (!legacy && (seen.legacy_name !== undefined || seen.release_reason !== undefined ||
		seen.release_actor !== undefined || seen.legacy_owner_b64 !== undefined)) return null;
	const bin = seen.bin === undefined ? null : RELEASE_BINS.find(candidate => candidate === seen.bin) ?? null;
	if (seen.bin !== undefined && bin === null) return null;
	if (legacy && (seen.bin !== undefined || seen.ref !== undefined)) return null;
	// Evidence and promote name where the content went; a throwaway has nothing to point at; a bin-less marker has no reference.
	if ((bin === "evidence" || bin === "promote") !== (seen.ref !== undefined)) return null;
	if (seen.ref !== undefined && !REF_PATTERN.test(seen.ref)) return null;
	return { markerText: text, releasedAt: seen.released_at!, ownerHash: seen.owner_sha256!, device: seen.device!, inode: seen.inode!,
		legacyName: seen.legacy_name ?? null, releaseReason: seen.release_reason ?? null, bin, ref: seen.ref ?? null };
}

function readReleaseRecord(dir: string, bootMs?: number | null): ReleaseRecord | null {
	if (isSymlink(dir)) return null;
	const ownerPath = join(dir, ".owner");
	const markerPath = join(dir, RELEASE_FILE);
	if (isSymlink(markerPath)) return null;
	const markerText = readText(markerPath);
	if (markerText === null || isSymlink(ownerPath)) return null;
	const ownerText = readText(ownerPath);
	if (ownerText === null) return null;
	const marker = parseReleaseMarker(markerText);
	if (!marker) return null;
	let stat;
	try {
		stat = lstatSync(dir);
	} catch {
		return null;
	}
	if (!stat.isDirectory() || stat.isSymbolicLink() ||
		createHash("sha256").update(ownerText).digest("hex") !== marker.ownerHash ||
		!sameReleasedFile(stat, marker, marker.releasedAt, bootMs ?? null)) return null;
	if (!marker.legacyName) {
		const owner = parseOwnerFile(ownerText);
		if (!owner) return null;
		return { owner, ownerText, markerText, releasedAt: marker.releasedAt, legacy: false, legacyName: null, bin: marker.bin, ref: marker.ref };
	}
	const parsed = parseOwnerFile(ownerText);
	const suffixPid = /\.(\d+)$/.exec(marker.legacyName);
	const owner: ScratchOwner = parsed ?? { pid: suffixPid ? Number(suffixPid[1]) : 0, processStart: null,
		label: marker.legacyName, repo: "", createdAt: "", argv0: null, agent: null, session: null, bin: null, purpose: null, bead: null, expires: null, budget: null, capabilitySha256: null };
	return { owner, ownerText, markerText, releasedAt: marker.releasedAt, legacy: true, legacyName: marker.legacyName, bin: null, ref: null };
}

/** SCRATCHMARK1 (ompkit-585m0): a release marker that parses is a completed release even when
 * the current .owner text drifted (rehome rewrite, ovnfs copy). Owner-hash and inode pins stay
 * inside readReleaseRecord for the retiring paths; this only answers whether a release happened. */
function validReleaseMarker(dir: string): { bin: ScratchBin | null } | null {
  if (isSymlink(dir)) return null;
  const markerPath = join(dir, RELEASE_FILE);
  if (isSymlink(markerPath)) return null;
  const markerText = readText(markerPath);
  if (markerText === null) return null;
  const parsed = parseReleaseMarker(markerText);
  return parsed === null ? null : { bin: parsed.bin };
}

function callerIsOwnedBy(ownerPid: number, callerPid: number, run: ScratchRunner): boolean {
	if (ownerPid === callerPid) return true;
	// pid 1 heads every ancestor chain, and dirs with `pid=1` (hand-made owners) are nobody's in particular.
	if (ownerPid <= 1) return false;
	const chain = ancestorPids(callerPid, run);
	return chain !== null && chain.slice(1).includes(ownerPid);
}

/** A successor seat: the same agent holding the omp session the owner record names, whatever its pid. The caller's seat when it holds it, else null. */
function heldSeat(owner: ScratchOwner, deps: InspectDeps): SeatIdentity | null {
	if (owner.agent === null || owner.session === null) return null;
	const seat = deps.callerSeat ? deps.callerSeat() : callerSeat(deps.run);
	return seat.agent === owner.agent && seat.sessions.includes(owner.session) ? seat : null;
}

/**
 * SCRATCHSIBLING1 (ompkit-fp72.120.16.214): why seat authority does not reach a dir another incarnation of the same seat
 * made and still runs in, or null when it does. Every background `task` agent shares the lead's agent name, session
 * leases and omp process, so the seat alone let each one dispose of the lead's and its siblings' live dirs. A dir that
 * records no creator (made before creator_session existed, or by a caller naming no session) keeps plain seat
 * authority, as does the creator itself. Otherwise a held lease means the creator is live; a lease outside the
 * caller's ancestry is probed once (seatLive), and only a definite "nothing holds it" leaves the dir to the seat.
 */
function liveSiblingCreator(owner: ScratchOwner, seat: SeatIdentity, deps: InspectDeps): string | null {
	const creator = owner.creatorSession;
	if (creator === undefined || creator === seat.own) return null;
	const live = seat.sessions.includes(creator) ? true : deps.liveness.seatLive?.(owner.agent!, creator) ?? null;
	if (live === false) return null;
	const who = creator === owner.session ? `the seat's main session ${creator}` : `incarnation ${creator} of seat ${owner.session}`;
	const caller = seat.own === undefined ? "this caller names no omp session" : `this caller is ${seat.own}`;
	return `${who} (${owner.agent}) made this dir and its lease is ${live ? "held" : "unprovable"}; ${caller}. `
		+ "Only the creator releases it while it lives; pass the capability `scratch new` returned (--capability TOKEN) to release it from elsewhere";
}

/**
 * CHILDSCRATCH1 (ompkit-1ra0d.86): the parent incarnation's route to a finished child's dir. A task child's dir
 * records its parent as `session` (the seat's main session) and itself as `creator_session`, but the parent's own
 * shell holds no omp session lease, so `heldSeat` never sees it and the release falls through to caller-not-owner
 * while the disposal guard (which runs inside the seat's omp process) keeps flagging the leftover. The parent link
 * is already recorded: `session` is the parent, no new owner field is needed. A caller that names the seat's agent
 * and the parent session as its own incarnation (`own === session`, not the creator) owns the dir once the child's
 * lease is definitively free (absent from the caller's ancestry and `seatLive === false`). A held or unprovable
 * creator lease refuses exactly like a live sibling; an unrelated seat (another agent, or another incarnation)
 * never matches. Liveness evidence only, never ownership by itself: the agent match and the parent claim decide who,
 * the lease decides when.
 */
function parentOfFinishedChild(owner: ScratchOwner, caller: SeatIdentity, deps: InspectDeps): { owned: true } | { live: string } | null {
	const creator = owner.creatorSession;
	if (owner.agent === null || owner.session === null || creator === undefined) return null;
	if (caller.agent !== owner.agent || caller.own !== owner.session || creator === caller.own) return null;
	if (caller.sessions.includes(creator)) {
		return { live: `incarnation ${creator} of seat ${owner.session} (${owner.agent}) made this dir and its lease is held; `
			+ `this caller is ${caller.own}. Only the creator releases it while it lives; pass the capability \`scratch new\` returned (--capability TOKEN) to release it from elsewhere` };
	}
	const live = deps.liveness.seatLive?.(owner.agent, creator) ?? null;
	if (live === false) return { owned: true as const };
	return { live: `incarnation ${creator} of seat ${owner.session} (${owner.agent}) made this dir and its lease is ${live ? "held" : "unprovable"}; `
		+ `this caller is ${caller.own}. Only the creator releases it while it lives; pass the capability \`scratch new\` returned (--capability TOKEN) to release it from elsewhere` };
}

/** PIDIDENT1 (ompkit-a0vy1): the token `scratch new` returns once; 256 random bits, hex. Only its sha256 reaches `.owner`. */
function mintScratchCapability(): { token: string; sha256: string } {
	const token = randomBytes(32).toString("hex");
	return { token, sha256: createHash("sha256").update(token, "utf8").digest("hex") };
}

/**
 * True when `token` is the capability whose sha256 the owner record names. Constant-time over the digests; a record
 * without a capability (made before PIDIDENT1) is never authorized this way.
 */
export function capabilityAuthorizes(owner: ScratchOwner, token: string | undefined): boolean {
	if (owner.capabilitySha256 === null || token === undefined || token === "") return false;
	const presented = createHash("sha256").update(token, "utf8").digest();
	const recorded = Buffer.from(owner.capabilitySha256, "hex");
	return recorded.length === presented.length && timingSafeEqual(presented, recorded);
}

/**
 * REAPRO1 (ompkit-nuvvw): give every real dir under `root` (root included) owner rwx so a read-only install tree
 * (`releases/<v>` 0555) can be emptied. lstat only: symlinks are never followed, nothing outside `root` is touched.
 */
function grantOwnerWrite(root: string): void {
	let stat;
	try { stat = lstatSync(root); } catch { return; }
	if (!stat.isDirectory()) return;
	try { chmodSync(root, (stat.mode & 0o7777) | 0o700); } catch { return; }
	let names: string[];
	try { names = readdirSync(root); } catch { return; }
	for (const name of names) grantOwnerWrite(join(root, name));
}

/** Remove a tree; on failure grant owner rwx on its real dirs and retry once. */
function removeTreeRetrying(path: string): void {
	try {
		rmSync(path, { recursive: true, force: true });
	} catch {
		grantOwnerWrite(path);
		rmSync(path, { recursive: true, force: true });
	}
}

export interface ScratchReleaseResult { ok: boolean; changed: boolean; dir: string; reason: string; ownerPid: number | null;
	/** Refusal detail naming the first failing owner field plus the accepted field sets (ompkit-774u.15.1). */
	detail?: string }

export interface ScratchReleaseOptions { legacyOwner?: boolean; reason?: string; bin?: ScratchBin; ref?: string; now?: boolean; owner?: boolean;
	/** PIDIDENT1: the capability token `scratch new` returned; authorizes release when its sha256 matches the record. */
	capability?: string }

type TransferEntry = { mode: string; seal: string; digest: string; oid: string; link?: string };
type TransferTree = Map<string, TransferEntry>;
type TransferRefusal = { reason: string; detail?: string };
type TransferProof = { current: (source: string) => boolean };
type TransferResult = TransferProof | TransferRefusal;

// ctime catches replacement or rewrites even when the writer restores the mtime.
function transferSeal(s: { dev: number; ino: number; mode: number; size: number; mtimeMs: number; ctimeMs: number }, renamedRoot = false): string {
	return `${s.dev}:${s.ino}:${s.mode}:${s.size}:${s.mtimeMs}${renamedRoot ? "" : `:${s.ctimeMs}`}`;
}

/** Read real bytes without materializing an archive or following symlink entries. */
function transferTree(root: string, scratch: boolean, format?: "sha1" | "sha256"): TransferTree | null {
	const tree: TransferTree = new Map();
	const pending = [""];
	const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
	let buffer: Buffer | undefined;
	try {
		for (let rel = pending.pop(); rel !== undefined; rel = pending.pop()) {
			const path = join(root, rel);
			const stat = lstatSync(path);
			const seal = transferSeal(stat, scratch && rel === "");
			if (stat.isDirectory()) {
				tree.set(rel, { mode: "040000", seal, digest: "", oid: "" });
				for (const bytes of readdirSync(path, { encoding: "buffer" })) {
					const name = decoder.decode(bytes);
					if (scratch && rel === "" && (name === ".owner" || name === RELEASE_FILE || name === SCRATCH_USERS_FILE)) continue;
					pending.push(join(rel, name));
				}
			} else if (stat.isFile() || (rel !== "" && stat.isSymbolicLink())) {
				const digest = createHash("sha256");
				const object = format === undefined ? undefined : createHash(format);
				let link: string | undefined;
				if (stat.isSymbolicLink()) {
					const bytes = readlinkSync(path, { encoding: "buffer" });
					link = decoder.decode(bytes);
					digest.update(bytes);
					object?.update(`blob ${bytes.length}\0`).update(bytes);
				} else {
					const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
					try {
						if (transferSeal(fstatSync(fd)) !== seal) return null;
						object?.update(`blob ${stat.size}\0`);
						buffer ??= Buffer.allocUnsafe(64 * 1024);
						let size = 0;
						for (let n = readSync(fd, buffer); n > 0; n = readSync(fd, buffer)) {
							size += n;
							if (size > stat.size) return null;
							const chunk = buffer.subarray(0, n);
							digest.update(chunk);
							object?.update(chunk);
						}
						if (size !== stat.size || transferSeal(fstatSync(fd)) !== seal) return null;
					} finally { closeSync(fd); }
				}
				const mode = stat.isSymbolicLink() ? "120000" : (stat.mode & 0o100) !== 0 ? "100755" : "100644";
				tree.set(rel, { mode, seal, digest: digest.digest("hex"), oid: object?.digest("hex") ?? "", link });
			} else return null;
			if (transferSeal(lstatSync(path), scratch && rel === "") !== seal) return null;
		}
		return tree;
	} catch { return null; }
}

/** Resolve a retained link only through the entries we actually compared, never through the host filesystem. */
function linkStaysInTransfer(name: string, link: string, tree: TransferTree): boolean {
	const parent = dirname(name);
	const parts = parent === "." ? [] : parent.split(sep);
	let todo = link.split(sep).reverse();
	if (link === "" || isAbsolute(link)) return false;
	const followed = new Set([name]);
	for (let part = todo.pop(); part !== undefined; part = todo.pop()) {
		if (part === "" || part === ".") continue;
		if (part === "..") {
			if (parts.length === 0) return false;
			parts.pop();
			continue;
		}
		const next = [...parts, part].join(sep);
		const entry = tree.get(next);
		if (!entry) return false;
		if (entry.link !== undefined) {
			if (entry.link === "" || isAbsolute(entry.link) || followed.has(next)) return false;
			followed.add(next);
			todo = todo.concat(entry.link.split(sep).reverse());
			continue;
		}
		if (todo.length > 0 && entry.mode !== "040000") return false;
		parts.push(part);
	}
	return true;
}

export function scratchContent(dir: string): { digest: string } | null {
	const tree = transferTree(dir, true);
	if (!tree) return null;
	const rows = Array.from(tree, ([path, entry]) => JSON.stringify([path, entry.mode, entry.digest])).sort();
	return { digest: createHash("sha256").update(rows.join("\n")).digest("hex") };
}

function isTransferBin(bin: ScratchBin | null | undefined): bin is "evidence" | "promote" {
	return bin === "evidence" || bin === "promote";
}

const transferRefusal = (detail: string): TransferRefusal => ({ reason: "ref-transfer-unproven", detail });

/** Git corroborates the retained copy's publication, never its physical presence. Only leaf Git reads run here. */
function verifyTransfer(dir: string, home: string, owner: ScratchOwner, ref: string | undefined, deps: InspectDeps): TransferResult {
	if (ref === undefined) return { reason: "ref-required" };
	if (!REF_PATTERN.test(ref) || ref.includes("\0")) return { reason: "ref-invalid" };
	if (!ref.startsWith("file:")) return transferRefusal("a bead citation cannot retain bytes; supply a committed and pushed file:PATH copy");
	const repo = resolve(owner.repo);
	const target = resolve(repo, ref.slice("file:".length));
	const rel = relative(repo, target);
	if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) || rel.split(sep).includes(".git"))
		return { reason: "ref-outside-repo" };
	let physical: string;
	try {
		physical = realpathSync(target);
		if (physical !== join(realpathSync(repo), rel)) return { reason: "ref-outside-repo" };
		const overlaps = (path: string) => physical === path || physical.startsWith(`${path}${sep}`) || path.startsWith(`${physical}${sep}`);
		if (overlaps(realpathSync(dir)) || overlaps(resolve(quarantineDir(home))) || resolveScratchRoots(home).some(overlaps))
			return { reason: "ref-outside-repo" };
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		return { reason: code === "ENOENT" || code === "ENOTDIR" ? "ref-missing" : "ref-content-unreadable" };
	}
	const noGitEnv = ["env", ...Object.keys(process.env).filter(key => key.startsWith("GIT_")).flatMap(key => ["-u", key]),
		"GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null", "GIT_NO_LAZY_FETCH=1", "GIT_NO_REPLACE_OBJECTS=1", "GIT_OPTIONAL_LOCKS=0"];
	const git = (...args: string[]) => deps.run([...noGitEnv, "git", "-C", repo, "--literal-pathspecs",
		"-c", "core.fsmonitor=false", ...args], { timeoutMs: 5_000 });
	const checkout = git("config", "--local", "--get", "ovnfs.checkout");
	if (checkout.code === 0) return { reason: "ref-outside-repo", detail: "retain the copy in the canonical repository, not an ovnfs checkout" };
	if (checkout.code !== 1) return { reason: "ref-git-unverified" };
	const tracked = git("ls-files", "--error-unmatch", "--", rel);
	if (tracked.code !== 0) return { reason: tracked.code === 1 ? "ref-not-tracked" : "ref-git-unverified" };
	const index = git("diff", "--cached", "--quiet", "--no-ext-diff", "--no-textconv", "HEAD", "--", rel);
	if (index.code !== 0) return { reason: index.code === 1 ? "ref-uncommitted" : "ref-git-unverified" };
	const head = git("rev-parse", "--verify", "--quiet", `HEAD:${rel}`);
	const oid = head.stdout.trim();
	if (head.code !== 0 || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid)) return { reason: "ref-git-unverified" };
	const upstream = git("rev-parse", "--verify", "--quiet", `@{upstream}:${rel}`);
	if (upstream.code !== 0 || upstream.stdout.trim() !== oid) return { reason: "ref-unpushed" };
	const format = oid.length === 40 ? "sha1" : "sha256";
	const from = transferTree(dir, true);
	if (!from) return { reason: "ref-content-unreadable" };
	const copy = transferTree(physical, false, format);
	if (!copy) return { reason: "ref-content-unreadable" };
	const root = copy.get("")!;
	const same = (entry: TransferEntry, other: TransferEntry | undefined) => other?.mode === entry.mode && other.digest === entry.digest;
	if (root.mode === "040000") {
		if (from.size !== copy.size || [...from].some(([name, entry]) => !same(entry, copy.get(name))))
			return transferRefusal("the retained tree is not a complete byte-identical copy");
		for (const [name, entry] of copy)
			if (entry.link !== undefined && !linkStaysInTransfer(name, entry.link, copy))
				return transferRefusal(`${JSON.stringify(name)} links outside the complete retained tree or to missing bytes`);
		const list = git("ls-tree", "-r", "-t", "-z", oid);
		if (list.code !== 0 || !list.stdout.endsWith("\0")) return { reason: "ref-git-unverified" };
		let entries = 1;
		for (const row of list.stdout.slice(0, -1).split("\0")) {
			const m = /^([0-7]{6}) (?:blob|tree) ([a-f0-9]+)\t([\s\S]+)$/.exec(row);
			const found = m && copy.get(m[3]!);
			if (!m || !found || found.mode !== m[1] || (found.mode !== "040000" && found.oid !== m[2]))
				return { reason: "ref-uncommitted" };
			entries++;
		}
		if (entries !== copy.size) return { reason: "ref-uncommitted" };
	} else {
		const only = from.size === 2 ? [...from.values()].find(entry => entry.mode !== "040000") : undefined;
		if (!only || !same(root, only)) return transferRefusal("a single retained file does not copy this scratch tree");
		const entry = git("ls-tree", "-z", "HEAD", "--", rel);
		if (entry.code !== 0 || entry.stdout !== `${root.mode} blob ${root.oid}\t${rel}\0`) return { reason: "ref-uncommitted" };
	}
	return { current: (source) => {
		try {
			if (realpathSync(target) !== physical) return false;
			for (const [base, snapshot, isSource] of [[source, from, true], [physical, copy, false]] as const)
				for (const [name, entry] of snapshot)
					if (transferSeal(lstatSync(join(base, name)), isSource && name === "") !== entry.seal) return false;
			return true;
		} catch { return false; }
	} };
}

function releaseBinRefusal(dir: string, home: string, owner: ScratchOwner, opts: ScratchReleaseOptions, deps: InspectDeps): TransferRefusal | null {
	if (owner.bin === "hold" || opts.bin === "hold") return { reason: "hold-is-declared-at-creation" }; if (opts.bin !== "evidence" && directoryContainsGitMarker(dir)) return transferRefusal("directory-contains-git-repo", "a directory containing .git is a repository/worktree; repositories stay with Joshua. Only --bin evidence with a committed and pushed reference may retire it");
	if (isTransferBin(owner.bin) && owner.bin !== opts.bin)
		return transferRefusal(`release with the owner-declared ${owner.bin} bin and a complete copy`);
	if (opts.bin === undefined) return opts.ref === undefined ? null : { reason: "ref-without-bin" };
	if (!RELEASE_BINS.includes(opts.bin)) return { reason: "bin-unknown" };
	if (opts.bin === "throwaway") return opts.ref === undefined ? null : { reason: "throwaway-takes-no-ref" };
	const proof = verifyTransfer(dir, home, owner, opts.ref, deps);
	if ("reason" in proof) return proof;
	return proof.current(dir) ? null : transferRefusal("source or retained copy changed during verification");
}

/** A drifted release marker can protect data, but cannot authorize its deletion. */
function transferForRetirement(dir: string, home: string, owner: ScratchOwner | null,
	released: ReleaseRecord | null, deps: InspectDeps): TransferResult | null {
	if (owner?.bin === "hold" && released !== null) return transferRefusal("release cannot discharge an owner-declared hold"); if (released?.bin !== "evidence" && owner?.bin !== "evidence" && directoryContainsGitMarker(dir)) return transferRefusal("directory-contains-git-repo", "a directory containing .git is a repository/worktree; repositories stay with Joshua. Only --bin evidence with a committed and pushed reference may retire it");
	if (!isTransferBin(released?.bin) && (released !== null ? !isTransferBin(owner?.bin) : !needsTransfer(dir, owner))) return null;
	if (!released || !isTransferBin(released.bin) || (isTransferBin(owner?.bin) && owner.bin !== released.bin))
		return transferRefusal("the retained evidence requires an inode-bound release with its declared bin");
	return verifyTransfer(dir, home, released.owner, released.ref ?? undefined, deps);
}

function transferChanged(proof: TransferResult | null, dir: string): boolean {
	return proof !== null && ("reason" in proof || !proof.current(dir));
}

function needsTransfer(dir: string, owner: ScratchOwner | null): boolean {
	if (isTransferBin(owner?.bin)) return true; if (owner?.bin !== "evidence" && pathHasGitEntry(dir)) return true;
	const path = join(dir, RELEASE_FILE);
	try {
		const stat = lstatSync(path, { throwIfNoEntry: false });
		if (stat === undefined) return false;
		if (!stat.isFile() || stat.size > 8192) return true;
		const text = readText(path);
		return text === null || /^bin=(?:evidence|promote)\r?$/m.test(text);
	} catch { return true; }
}

/**
 * Same-turn retirement of a just-released dir (ompkit-774u.15 delete-at-once; SCRATCHRETIRE1 ompkit-fp72.120.16.37
 * for evidence and promote, whose reference the caller verified first). Every recheck mirrors the final delete gate
 * in applyReap: pinned identity (device + inode), unchanged owner text, owner still inside the scratch root, no open
 * files. Any doubt keeps the dir with its release marker and is NOT success: the owner keeps the responsibility to
 * retire it (a later --now once clear), the reaper is only a backstop. Restores the original name on refusal
 * if it is still vacant. Never touches a hold, and never deletes on a refusal.
 */
function deleteReleasedNow(dir: string, root: string, home: string, deps: InspectDeps, owner: ScratchOwner,
ownerText: string, dev: number, ino: number, releasedAt: string, bin: ScratchBin, task?: TaskScratchIdentity): ScratchReleaseResult {
	// True contention keeps this caller's own wording; a real lock failure keeps the lock's code.
	// LOCKREASON1 (ompkit-4vn15): the wording has to follow the reason too. A typed refusal such as
	// users-lock-refused:PERMISSIVE_MODE means the lock could not be TAKEN - a state dir with a group
	// or other bit - not that somebody holds it. Reporting it as contention told the operator a
	// `scratch use` held the dir and named `--now`, the command that had just failed, as the remedy,
	// leaving no way out while the state root stayed permissive.
	return withScratchUsersLock(dir, (reason) => {
		const contended = reason === undefined || reason === "users-lock-busy";
		return { ok: false, changed: true, dir,
			reason: contended ? "now-held-users-lock-busy" : reason, ownerPid: owner.pid,
			detail: contended
				? "released (marker kept) but not retired: a `scratch use` holds the dir's users lock; retire it with --now once it finishes"
				: `released (marker kept) but not retired: the lock was refused with ${reason}, which is not contention, so retrying --now fails the same way. Fix that cause and retry; for a refused state directory, chmod 700 the state root named by the code` };
	},
	() => deleteReleasedNowLocked(dir, root, home, deps, owner, ownerText, dev, ino, releasedAt, bin, task));
}

function deleteReleasedNowLocked(dir: string, root: string, home: string, deps: InspectDeps, owner: ScratchOwner,
ownerText: string, dev: number, ino: number, releasedAt: string, bin: ScratchBin, task?: TaskScratchIdentity,
	intent?: RetirementIntent): ScratchReleaseResult {
	const active = intent?.stage ?? dir;
	const held = (reason: string): ScratchReleaseResult => ({ ok: false, changed: intent === undefined, dir, reason, ownerPid: owner.pid,
		detail: "released (marker kept) but not retired; it is still yours to retire with --now once the cause clears" });
	let stat;
	try {
		stat = lstatSync(active);
	} catch {
		return held("now-held-directory-unavailable");
	}
	if (!stat.isDirectory() || stat.isSymbolicLink()) return held("now-held-not-a-directory");
	if (stat.dev !== dev || stat.ino !== ino) return held("now-held-inode-changed");
	if (isSymlink(join(active, ".owner"))) return held("now-held-owner-unreadable");
	const current = readText(join(active, ".owner"));
	if (current === null || current !== ownerText) return held("now-held-owner-changed");
	if (!ownerMatchesScratchRoot(owner, root, active, deps)) return held("now-held-owner-outside-root");
	// The users lock prevents registrations from racing this check; do the slow
	// byte measurement before taking the final open-file observations.
	// The byte count also supplies the MACHINEMEASURES1 recovery receipt.
	if (blockingScratchUser(active, deps.liveness) !== null) return held("now-held-user-live");
	const sizeBytes = dirSize(active);
	const record = readReleaseRecord(active, deps.bootMs ?? null);
	if (!record || record.bin !== bin || record.ownerText !== ownerText) return held("now-held-marker-changed");
	const stagedRelease = record.markerText;
	const transfer = transferForRetirement(active, home, owner, record, deps);
	if (transfer && "reason" in transfer) return held(transfer.reason);
	if (deps.lsofSnapshot === null) return held("now-held-lsof-unavailable");
	if (deps.lsofSnapshot !== undefined && (snapshotClear(deps.lsofSnapshot, dir) === false ||
		(intent !== undefined && snapshotClear(deps.lsofSnapshot, active) === false))) return held("now-held-open-fds");
	let staged: string;
	try {
		staged = intent?.stage ?? stageScratchRetirement(dir, home, releasedAt,
			retirementBinding(`${dev}:${ino}`, ownerText, stagedRelease));
	} catch {
		return held("now-held-quarantine-failed");
	}
	const restore = (result: ScratchReleaseResult): ScratchReleaseResult => {
		if (intent !== undefined) return result;
		if (restoreScratchRetirement(staged, dir, `${dev}:${ino}`)) {
			clearRetirementIntent(dir, home, staged);
			return result;
		}
		appendLog(home, { event: "failure", dir: staged, original_dir: dir, reason: "now-held-quarantine-rollback-failed", at: releasedAt });
		return { ...held("now-held-quarantine-rollback-failed"), dir: staged,
			detail: `Released tree retained at ${staged}; could not restore original ${dir}. Neither tree was removed by rollback.` };
	};
	// Name evidence sees unlinked descriptors; the inode walk below sees alternative hard links.
	// Never use partial output from either observation to authorize deletion.
	let lsofFailure = "";
	const snapshot = takeLsofPipeSnapshot(deps.run, deps.lsofTimeoutMs, reason => { lsofFailure = reason; });
	const pids = snapshot === null ? scopedLsofPids(staged, deps.run, deps.lsofTimeoutMs ?? LSOF_TIMEOUT_MS, [dir]) : null;
	const clear = pids !== null ? pids.length === 0 : snapshot === null ? null
		: snapshotClear(snapshot, staged) === true && snapshotClear(snapshot, dir) === true;
	if (clear === null) {
		if (lsofFailure.startsWith("lsof-timeout "))
			return restore({ ...held("now-held-lsof-timeout"), detail: `${lsofFailure}; released (marker kept), not retired` });
		const result = held("now-held-lsof-unavailable");
		return restore(lsofFailure === "" ? result : { ...result, detail: `${result.detail}; system snapshot: ${lsofFailure}; scoped lsof unavailable` });
	}
	if (!clear) return restore(held("now-held-open-fds"));
	let inodeFailure: string | undefined;
	const inodeClear = lsofInodesClear(staged, deps.run, deps.lsofTimeoutMs ?? LSOF_TIMEOUT_MS, detail => { inodeFailure = detail; });
	if (inodeClear === null) {
		const result = held("now-held-lsof-unavailable");
		return restore({ ...result, detail: `${result.detail}; ${inodeFailure ?? "final inode proof unavailable"}` });
	}
	if (!inodeClear) return restore(held("now-held-open-fds"));
	if (task?.stillAbandoned && !task.stillAbandoned()) return restore(held("task-scratch-creator-active-or-unverified"));
	// Rebind the directory and owner after the potentially slow observation.
	try {
		const current = lstatSync(staged);
		if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== dev || current.ino !== ino)
			return restore(held("now-held-inode-changed"));
		if (lstatSync(dir, { throwIfNoEntry: false }) !== undefined) return restore(held("now-held-owner-changed"));
		if (intent !== undefined) {
			const confirmed = readRetirementIntent(dir, home);
			if (!confirmed || confirmed.raw !== intent.raw || !intentMatchesTree(intent)) return held("retirement-stage-unverified");
		} else if (isSymlink(join(staged, ".owner")) || readText(join(staged, ".owner")) !== ownerText ||
			readText(join(staged, RELEASE_FILE)) !== stagedRelease) return restore(held("now-held-owner-changed"));
	} catch {
		return restore(held("now-held-directory-unavailable"));
	}
	if (transferChanged(transfer, staged)) return restore(held("ref-transfer-unproven"));
	// SCRATCHRETIRE1 AC5: the owner record and the release marker go last. A delete that fails partway (a nested dir the
	// owner cannot write) used to take both with the first files and leave an unowned remnant nobody could re-release.
	const remove = deps.removeTree ?? removeTreeRetrying;
	try {
		for (const name of readdirSync(staged)) {
			if (name === ".owner" || name === RELEASE_FILE) continue;
			remove(join(staged, name));
		}
		remove(join(staged, RELEASE_FILE));
		remove(join(staged, ".owner"));
		remove(staged);
	} catch {
		return restore(held("now-held-delete-failed"));
	}
	if (existsSync(staged)) return restore(held("now-held-delete-failed"));
	clearRetirementIntent(dir, home, staged);
	appendLog(home, { event: "release-deleted", dir, at: releasedAt, owner: owner.pid, bin, sizeBytes });
	return { ok: true, changed: true, dir, reason: "owner-released-deleted", ownerPid: owner.pid };
}

export function releaseScratch(path: string, home: string, deps: InspectDeps, opts: ScratchReleaseOptions = {}): ScratchReleaseResult {
	return releaseScratchWithOwner(path, home, deps, opts);
}

interface TaskScratchIdentity { text: string; dev: number; ino: number; stillAbandoned?: () => boolean }

function releaseScratchWithOwner(path: string, home: string, deps: InspectDeps, opts: ScratchReleaseOptions,
	task?: TaskScratchIdentity): ScratchReleaseResult {
	let dir: string;
	try {
		dir = resolve(path);
	} catch {
		return { ok: false, changed: false, dir: path, reason: "path-invalid", ownerPid: null };
	}
	if (basename(dir).startsWith(RETIREMENT_STAGE_PREFIX)) {
		return { ok: false, changed: false, dir, reason: "retirement-stage-held", ownerPid: null,
			detail: "Staged retirement is not a new release target; its original path is in the retirement-stage reap log." };
	}
	const root = scratchRootForDirectory(dir, home);
	if (!root) return { ok: false, changed: false, dir, reason: "outside-scratch-root", ownerPid: null };
	if (opts.now === true && opts.bin !== undefined) {
		const pending = readRetirementIntent(dir, home);
		const held = (reason: string): ScratchReleaseResult => ({ ok: false, changed: false, dir, reason, ownerPid: null });
		if (pending === false) return held("retirement-stage-unverified");
		if (pending) {
			try {
				if (lstatSync(pending.stage, { throwIfNoEntry: false }) !== undefined) {
					const busy = (reason?: string) => held(reason ?? "users-lock-busy");
					return withScratchUsersLock(dir, busy, () => withScratchUsersLock(pending.stage, busy, () => {
						const confirmed = readRetirementIntent(dir, home);
						if (!confirmed || confirmed.raw !== pending.raw || !intentMatchesTree(pending))
							return held("retirement-stage-unverified");
						if (lstatSync(dir, { throwIfNoEntry: false }) !== undefined) return held("retirement-original-occupied");
						return releaseScratchEntry(pending.stage, root, home, deps, opts, task, { original: dir, intent: pending });
					}));
				}
			} catch {
				return held("retirement-stage-unverified");
			}
		}
	}
	return releaseScratchEntry(dir, root, home, deps, opts, task);
}

function releaseScratchEntry(dir: string, root: string, home: string, deps: InspectDeps, opts: ScratchReleaseOptions,
	task?: TaskScratchIdentity, resume?: { original: string; intent: RetirementIntent }): ScratchReleaseResult {
	let stat;
	try {
		stat = lstatSync(dir);
	} catch (error) {
		// RELNOW2 (ompkit-fp72.120.16.216): a second --now after the dir was retired names that it is gone.
		return (error as NodeJS.ErrnoException).code === "ENOENT"
			? { ok: false, changed: false, dir, reason: "directory-gone", ownerPid: null,
				detail: "nothing to release: the directory no longer exists (already retired, or the path is wrong)" }
			: { ok: false, changed: false, dir, reason: "directory-unavailable", ownerPid: null };
	}
	if (!stat.isDirectory() || stat.isSymbolicLink()) return { ok: false, changed: false, dir, reason: "not-a-directory", ownerPid: null };
	// REBOOTDEVICE1: the marker's device binds within a boot; resolve the boot once so every identity recheck below
	// tolerates the APFS renumbering after a reboot. Null fails closed to the strict device check.
	const bootMs = deps.bootMs ?? systemBootMs(deps.run);
	const ownerPath = join(dir, ".owner");
	if (isSymlink(ownerPath)) return { ok: false, changed: false, dir, reason: "owner-file-unreadable", ownerPid: null };
	const ownerText = readText(ownerPath);
	const owner = ownerText === null ? null : parseOwnerFile(ownerText);
	if (task && (ownerText !== task.text || stat.dev !== task.dev || stat.ino !== task.ino
		|| owner === null || !ownerMatchesScratchRoot(owner, root, dir, deps)))
		return { ok: false, changed: false, dir, reason: "task-scratch-changed", ownerPid: owner?.pid ?? null };
	if (!owner || ownerText === null) return releaseLegacy(dir, home, deps, stat.dev, stat.ino, ownerText, opts);
	// The directory name is not part of the release authority: a respawn rewrites .owner to the successor's pid and keeps
	// the name (respawn_seat rehome), so the name suffix is the creator's pid. The caller check below is what binds the
	// release to its owner, and the marker pins the owner text and inode.
	if (!/^[A-Za-z0-9._%-]+$/.test(owner.label) || owner.label === "" || owner.label.includes("/") || owner.label.startsWith("."))
		return { ok: false, changed: false, dir, reason: "directory-owner-mismatch", ownerPid: owner.pid };
	// Authority is the seat (agent + session lease), the parent incarnation of a finished child (CHILDSCRATCH1
	// ompkit-1ra0d.86: same agent, own === session, creator lease definitively free), or the creation-time capability
	// (PIDIDENT1 ompkit-a0vy1). The process rule below is kept only for records and callers that have neither.
	// SCRATCHSIBLING1: the seat reaches a dir another live incarnation of it made only through that dir's
	// capability, never through the shared process.
	const seat = heldSeat(owner, deps);
	const caller = seat ?? (deps.callerSeat ? deps.callerSeat() : callerSeat(deps.run));
	const sibling = seat === null ? null : liveSiblingCreator(owner, seat, deps);
	const seatOwned = seat !== null && sibling === null;
	const parentClaim = seatOwned ? null : parentOfFinishedChild(owner, caller, deps);
	const parentOwned = parentClaim !== null && "owned" in parentClaim; const parentLive = parentClaim !== null && "live" in parentClaim ? parentClaim.live : null;
	const ownerRecorded = opts.owner === true && owner.agent !== null && caller.agent === owner.agent; const capabilityOwned = !seatOwned && !parentOwned && capabilityAuthorizes(owner, opts.capability);
	if (sibling !== null && !capabilityOwned) return { ok: false, changed: false, dir, reason: "sibling-live", ownerPid: owner.pid, detail: sibling };
	if (parentLive !== null && !capabilityOwned) return { ok: false, changed: false, dir, reason: "sibling-live", ownerPid: owner.pid, detail: parentLive };
	if (!seatOwned && !parentOwned && !capabilityOwned && !ownerRecorded && !callerIsOwnedBy(owner.pid, process.pid, deps.run)) {
		const recorded = owner.agent === null ? undefined : `this directory is recorded to owner ${owner.agent}${owner.session === null ? "" : ` (session ${owner.session})`}; this caller is ${caller.agent ?? "unnamed"}`;
		const capability = owner.capabilitySha256 === null ? undefined : opts.capability === undefined || opts.capability === "" ? "no capability was presented; pass the one `scratch new` returned with --capability TOKEN (or OMP_KIT_SCRATCH_CAPABILITY)" : "the presented capability does not match this directory's";
		const detail = [recorded, capability].filter((part): part is string => part !== undefined).join("; ") || undefined;
		return { ok: false, changed: false, dir, reason: "caller-not-owner", ownerPid: owner.pid, ...(detail ? { detail } : {}) };
	}
	const binRefusal = releaseBinRefusal(dir, home, owner, opts, deps);
	if (binRefusal !== null) return { ok: false, changed: false, dir, reason: binRefusal.reason, ownerPid: owner.pid, ...(binRefusal.detail ? { detail: binRefusal.detail } : {}) };
	// Delete-at-once (ompkit-774u.15, Joshua J-102): a finished task retires its own scratch. Evidence and promote may
	// retire too, because releaseBinRefusal above proved their content arrived at the destination (TRANSFER1); a bin-less
	// release names no destination, and a hold is never released here.
	if (opts.now === true && opts.bin === undefined)
		return { ok: false, changed: false, dir, reason: "now-needs-bin", ownerPid: owner.pid };
	// RELEASELIVE1 (ompkit-5fn07): a registered user (`scratch use`) whose incarnation is live, or unprovable, keeps the
	// dir. Registration is liveness evidence only; who may release was decided above and is unchanged.
	if (opts.now === true) {
		const user = blockingScratchUser(dir, deps.liveness);
		if (user !== null) return { ok: false, changed: false, dir, reason: "user-live", ownerPid: owner.pid, detail: describeUserBlock(user) };
	}
	if (owner.processStart !== null && !seatOwned && !parentOwned && !capabilityOwned && !ownerRecorded) {
		const state = ownerIncarnationState(owner.pid, owner.processStart, deps.liveness);
		if (state !== "live") {
			return { ok: false, changed: false, dir,
				reason: state === "reused" ? "owner-process-reused" : "owner-process-identity-unverified", ownerPid: owner.pid };
		}
	}
	if (resume !== undefined && opts.bin !== undefined) {
		const prior = readReleaseRecord(dir, bootMs);
		if (!prior || prior.legacy || prior.bin !== opts.bin || (prior.ref ?? undefined) !== opts.ref)
			return { ok: false, changed: false, dir: resume.original, reason: "retirement-stage-unverified", ownerPid: owner.pid };
		const at = new Date(deps.now ?? Date.now()).toISOString();
		return deleteReleasedNowLocked(resume.original, root, home, deps, owner, ownerText, stat.dev, stat.ino, at, opts.bin, task, resume.intent);
	}
	const markerPath = join(dir, RELEASE_FILE);
	if (existsSync(markerPath)) {
		const prior = readReleaseRecord(dir, bootMs);
		if (prior && prior.ownerText === ownerText) {
			// SCRATCHRETIRE1 (ompkit-fp72.120.16.37): an owner can retire a marker-only release with --now
			// when the marker still pins this inode. A changed reference needs separate same-bin validation.
			if (opts.now === true && opts.bin !== undefined) {
				const pinned = parseReleaseMarker(prior.markerText);
				if (!pinned || !sameReleasedFile(stat, pinned, prior.releasedAt, bootMs))
					return { ok: false, changed: false, dir, reason: "release-marker-inode-mismatch", ownerPid: owner.pid };
				const at = new Date(deps.now ?? Date.now()).toISOString();
				// Released (the marker stands) but not retired: the CLI exits SCRATCH_RELEASE_HELD with the reason.
				const held = (reason: string, detail: string): ScratchReleaseResult => ({ ok: false, changed: true, dir, reason, ownerPid: owner.pid, detail });
				const rebind = isTransferBin(opts.bin) && prior.bin === opts.bin && prior.ref !== (opts.ref ?? null);
				if (prior.bin === null || rebind) {
					const refusal = withScratchUsersLock<ScratchReleaseResult | null>(dir,
						(reason) => held(reason === undefined || reason === "users-lock-busy"
							? "now-held-users-lock-busy"
							: reason, reason === undefined || reason === "users-lock-busy"
							? "the users lock is held; the release marker was not changed"
							: `the users lock could not be taken: ${reason}${stateRefusalSuffix(reason)}`), () => {
							const user = blockingScratchUser(dir, deps.liveness);
							if (user !== null) return held("now-held-user-live", describeUserBlock(user));
							if (rebind) {
								const old = verifyTransfer(dir, home, owner, prior.ref ?? undefined, deps);
								// A distinct reference can replace a proved stale one, not an unknown or still-valid one.
								if (!("reason" in old) || !["ref-missing", "ref-transfer-unproven", "ref-not-tracked", "ref-outside-repo"].includes(old.reason))
									return held("now-held-bin-mismatch", `the recorded reference ${prior.ref} is still valid or cannot be checked; nothing was retired`);
							}
							const base = rebind ? prior.markerText.replace(/^bin=.*\n|^ref=.*\n/gm, "") : prior.markerText;
							const upgraded = `${base.endsWith("\n") ? base : `${base}\n`}bin=${opts.bin}\n${opts.ref === undefined ? "" : `ref=${opts.ref}\n`}`;
							if (readText(markerPath) !== prior.markerText || readText(ownerPath) !== ownerText || inodeOf(dir) !== `${stat.dev}:${stat.ino}`)
								return held("now-held-marker-changed", "the release marker or owner changed before the reference could be recorded");
							try {
								atomicReplaceBytes(markerPath, Buffer.from(upgraded), { mode: 0o600, durability: "none" });
							} catch {
								return held("now-held-marker-upgrade-failed", "recording the verified reference failed; nothing was retired");
							}
							const rebound = readReleaseRecord(dir, bootMs);
							if (!rebound || rebound.markerText !== upgraded || rebound.ownerText !== ownerText || rebound.bin !== opts.bin)
								return held("now-held-marker-changed", "the release marker or owner changed while the bin was recorded; it was not retired");
							appendLog(home, { event: "release-bin", dir, at, owner: owner.pid, bin: opts.bin, from: prior.bin ?? "unbinned" });
							return null;
						});
					if (refusal !== null) return refusal;
				} else if (prior.bin !== opts.bin || (prior.ref ?? undefined) !== opts.ref) {
					return held("now-held-bin-mismatch", `released earlier as bin ${prior.bin}${prior.ref === null ? "" : ` with ref ${prior.ref}`}; `
						+ "rerun --now with that bin and ref to retire it");
				}
				return deleteReleasedNow(dir, root, home, deps, owner, ownerText, stat.dev, stat.ino, at, opts.bin, task);
			}
			return { ok: true, changed: false, dir, reason: "already-released", ownerPid: owner.pid };
		}
		if (validReleaseMarker(dir) !== null) {
			// SCRATCHMARK1: the marker parses, so the release already happened; the current .owner
			// text only drifted (rehome rewrite, ovnfs copy). Report the release, never refuse it.
			return { ok: true, changed: false, dir, reason: "already-released", ownerPid: owner.pid };
		}
		// Invalid marker: complete the release below with a fresh marker instead of refusing.
		try {
			unlinkSync(markerPath);
		} catch {
			return { ok: false, changed: false, dir, reason: "release-marker-write-failed", ownerPid: owner.pid };
		}
	}
	const releasedAt = new Date(deps.now ?? Date.now()).toISOString();
	const binLines = opts.bin === undefined ? "" : `bin=${opts.bin}\n${opts.ref === undefined ? "" : `ref=${opts.ref}\n`}`;
	const markerText = `version=1\nowner_sha256=${createHash("sha256").update(ownerText).digest("hex")}\ndevice=${stat.dev}\ninode=${stat.ino}\nreleased_at=${releasedAt}\n${binLines}`;
	try {
		writeFileSync(markerPath, markerText, { encoding: "utf8", flag: "wx", mode: 0o600 });
	} catch {
		const prior = readReleaseRecord(dir);
		// A concurrent release marked it first: with --now that is released but not yet retired, never success.
		if (prior && prior.ownerText === ownerText) return opts.now === true
			? { ok: false, changed: true, dir, reason: "now-held-release-raced", ownerPid: owner.pid, detail: "another release marked this dir at the same moment; rerun the same release with --now" }
			: { ok: true, changed: false, dir, reason: "already-released", ownerPid: owner.pid };
		return { ok: false, changed: false, dir, reason: "release-marker-write-failed", ownerPid: owner.pid };
	}
	const released = readReleaseRecord(dir);
	if (!released || released.markerText !== markerText || released.ownerText !== ownerText ||
		`${stat.dev}:${stat.ino}` !== inodeOf(dir))
		return { ok: false, changed: false, dir, reason: "directory-changed-during-release", ownerPid: owner.pid };
	appendLog(home, { event: "release", dir, at: releasedAt, owner: owner.pid, bin: opts.bin ?? "unbinned" });
	if (opts.now === true && opts.bin !== undefined) return deleteReleasedNow(dir, root, home, deps, owner, ownerText, stat.dev, stat.ino, releasedAt, opts.bin, task);
	return { ok: true, changed: true, dir, reason: "owner-released", ownerPid: owner.pid };
}

/**
 * Operator release for dirs whose .owner is free-form (bare label, JSON, partial):
 * records the original owner text, the reason and the actor in the marker and
 * receipt. Refused without a reason; never marks a dir with open fds.
 */
function releaseLegacy(dir: string, home: string, deps: InspectDeps, dev: number, ino: number,
	ownerText: string | null, opts: ScratchReleaseOptions): ScratchReleaseResult {
	const reason = opts.reason?.trim() ?? "";
	const detail = diagnoseOwnerFailure(ownerText) ?? undefined;
	if (opts.now === true) return { ok: false, changed: false, dir, reason: "now-needs-structured-owner", ownerPid: null, ...(detail ? { detail } : {}) };
	if (opts.bin !== undefined || opts.ref !== undefined) return { ok: false, changed: false, dir, reason: "bin-needs-structured-owner", ownerPid: null, ...(detail ? { detail } : {}) };
	if (opts.legacyOwner !== true || reason === "")
		return { ok: false, changed: false, dir, reason: "owner-file-invalid", ownerPid: null, ...(detail ? { detail } : {}) };
	if (/[\r\n\t]/.test(reason) || /[\r\n]/.test(basename(dir)))
		return { ok: false, changed: false, dir, reason: "release-reason-invalid", ownerPid: null };
	if (ownerText === null) return { ok: false, changed: false, dir, reason: "owner-file-unreadable", ownerPid: null };
	const clear = lsofClearDir(deps, dir);
	if (clear !== true) return { ok: false, changed: false, dir,
		reason: clear === null ? "lsof-evidence-unavailable" : "release-open-fds-present", ownerPid: null };
	// The open-file probe may outlive this directory or its owner record. Never mark a replacement task.
	const ownerPath = join(dir, ".owner");
	if (isSymlink(ownerPath) || readText(ownerPath) !== ownerText || `${dev}:${ino}` !== inodeOf(dir))
		return { ok: false, changed: false, dir, reason: "directory-changed-during-release", ownerPid: null };
	const markerPath = join(dir, RELEASE_FILE);
	if (existsSync(markerPath)) {
		const prior = readReleaseRecord(dir);
		if (prior && prior.legacy && prior.ownerText === ownerText) return { ok: true, changed: false, dir, reason: "already-released", ownerPid: prior.owner.pid };
		if (validReleaseMarker(dir) !== null) {
			// SCRATCHMARK1: the marker parses, so the release already happened; the current .owner
			// text only drifted. Report the release, never refuse it.
			return { ok: true, changed: false, dir, reason: "already-released", ownerPid: null };
		}
		// Invalid marker: complete the release below with a fresh marker instead of refusing.
		try {
			unlinkSync(markerPath);
		} catch {
			return { ok: false, changed: false, dir, reason: "release-marker-write-failed", ownerPid: null };
		}
	}
	const releasedAt = new Date(deps.now ?? Date.now()).toISOString();
	const markerText = `version=1\nlegacy=1\nlegacy_name=${basename(dir)}\nrelease_reason=${reason}\nrelease_actor=${process.pid}\nlegacy_owner_b64=${Buffer.from(ownerText, "utf8").toString("base64")}\nowner_sha256=${createHash("sha256").update(ownerText).digest("hex")}\ndevice=${dev}\ninode=${ino}\nreleased_at=${releasedAt}\n`;
	try {
		writeFileSync(markerPath, markerText, { encoding: "utf8", flag: "wx", mode: 0o600 });
	} catch {
		const prior = readReleaseRecord(dir);
		if (prior && prior.legacy && prior.ownerText === ownerText) return { ok: true, changed: false, dir, reason: "already-released", ownerPid: prior.owner.pid };
		return { ok: false, changed: false, dir, reason: "release-marker-write-failed", ownerPid: null };
	}
	const released = readReleaseRecord(dir);
	if (!released || !released.legacy || released.markerText !== markerText || released.ownerText !== ownerText ||
		`${dev}:${ino}` !== inodeOf(dir))
		return { ok: false, changed: false, dir, reason: "directory-changed-during-release", ownerPid: null };
	appendLog(home, { event: "release", dir, at: releasedAt, owner: released.owner.pid, legacy: true, reason });
	return { ok: true, changed: true, dir, reason: "owner-released-legacy", ownerPid: released.owner.pid };
}

/**
 * SCRATCHMOUNTADMIT1 (ompkit-774u.9.32): the mount a scratch root lives on, as proven by the platform, never guessed from the
 * path. `exclusiveRename` is whether the mount supports the no-replace rename (RENAME_EXCL) the quarantine move needs: a managed
 * macOS ovnfs COW mount answers ENOTSUP, so a dir made there can never be retired and its release marker stays behind.
 */
export interface ScratchMountIdentity { kind: "ovnfs" | "other"; mount: string; exclusiveRename: boolean }

export interface ScratchCreateDeps extends InspectDeps {
	/** Classifies the allocation root; defaults to the macOS mount table. An unknown root keeps existing behavior. */
	allocationMountProbe?: (path: string) => ScratchMountIdentity | null;
}

const OVNFS_SOCKET_SOURCE = /\/ovnfs\/[^\s>]*nfs\.sock>?:\//;

/** The nearest existing ancestor of `path`, resolved through symlinks; null when nothing resolves. */
function nearestRealAncestor(path: string): string | null {
	let current = path;
	for (;;) {
		const real = realpathOrNull(current);
		if (real !== null) return real;
		const parent = dirname(current);
		if (parent === current) return null;
		current = parent;
	}
}

/**
 * Default mount probe: macOS only. The longest `mount` entry covering the root's nearest existing ancestor is an ovnfs mount when
 * it is NFS served from ovnfs's own socket (`<~/.local/state/ovnfs/nfs.sock>:/`); that mount is the measured RENAME_EXCL ENOTSUP one
 * (Board #56619/#56663). Any other platform, a failed `mount` or an unreadable path answers null: unknown, never refused.
 */
export function defaultMountProbe(run: ScratchRunner): (path: string) => ScratchMountIdentity | null {
	return (path) => {
		if (process.platform !== "darwin") return null;
		const real = nearestRealAncestor(path);
		if (real === null) return null;
		const listed = run(["mount"], { timeoutMs: 10_000 });
		if (listed.code !== 0) return null;
		let best: { mount: string; source: string; isNfs: boolean } | null = null;
		for (const line of listed.stdout.split("\n")) {
			if (line.length > 4096) continue;
			const open = line.lastIndexOf(" (");
			const on = open < 0 ? -1 : line.lastIndexOf(" on ", open);
			if (on < 0) continue;
			const mount = line.slice(on + 4, open);
			if (!mount.startsWith("/")) continue;
			if (real !== mount && !real.startsWith(mount === "/" ? "/" : `${mount}/`)) continue;
			if (best === null || mount.length > best.mount.length) {
				const isNfs = line.startsWith(" (nfs,", open) || line.startsWith(" (nfs)", open);
				best = { mount, source: line.slice(0, on), isNfs };
			}
		}
		if (best === null) return null;
		return best.isNfs && OVNFS_SOCKET_SOURCE.test(best.source)
			? { kind: "ovnfs", mount: best.mount, exclusiveRename: false }
			: { kind: "other", mount: best.mount, exclusiveRename: true };
	};
}

/** The proven ovnfs mount lacking exclusive retirement that `root` sits on, or null (physical, unknown or probe failure). */
function unsupportedScratchMount(root: string, deps: ScratchCreateDeps): ScratchMountIdentity | null {
	try {
		const identity = (deps.allocationMountProbe ?? defaultMountProbe(deps.run))(root);
		return identity !== null && identity.kind === "ovnfs" && !identity.exclusiveRename ? identity : null;
	} catch {
		return null;
	}
}
export interface ScratchCreateResult { ok: boolean; dir: string; exportLine: string; reason: string; detail?: string;
	/**
	 * PIDIDENT1 (ompkit-a0vy1): the release capability, returned only here and only on success. `.owner` keeps its
	 * sha256; `scratch release DIR --capability TOKEN` from any process releases the dir.
	 */
	capability?: string;
	/** SCRATCHMOUNTADMIT1: set with reason scratch-root-unsupported-mount; `repo` is the physical canonical repository to run from when known. */
	remedy?: { kind: "physical-canonical-repo"; repo: string | null; mount: string } }

export interface ScratchCreateBin { bin?: ScratchBin; purpose?: string; bead?: string; expires?: string; budgetBytes?: number }

/**
 * Canonical scratch create: <repo>/var/agent-tmp/<label>.<pid>/ with a valid
 * .owner (pid, process start, label, repo, created). Agents call this instead
 * of hand-writing .owner files; hand-written bare-label owners are reported
 * as malformed-owner-file with per-root counts in the plan totals.
 */
/** Seat and dir byte budgets (SCRATCHQUOTA1 ompkit-774u.9.10): reservation accounting at creation.
 * Actual byte enforcement at write time belongs to the fleet guard, which reads this ledger;
 * creation refuses a seat already at cap so growth is bounded even when nothing else runs. */
export const DEFAULT_SEAT_BUDGET_BYTES = 50_000_000_000;
export const DEFAULT_DIR_BUDGET_BYTES = 1_000_000_000;
export interface BudgetDirEntry { budget: number; agent: string; bead: string | null; released: boolean }
export interface BudgetLedger { version: 1; dirs: Record<string, BudgetDirEntry> }
export function seatBudgetCap(env: NodeJS.ProcessEnv = process.env): number {
	const raw = env.OMP_KIT_SCRATCH_SEAT_CAP_BYTES;
	if (raw === undefined || raw === "") return DEFAULT_SEAT_BUDGET_BYTES;
	const parsed = Number(raw);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_SEAT_BUDGET_BYTES;
}
export function defaultBudgetLedgerPath(env: NodeJS.ProcessEnv = process.env): string {
	const state = env.XDG_STATE_HOME ?? join(homedir(), ".local", "state");
	return join(state, "omp-kit", "scratch-budgets.json");
}
export function readBudgetLedger(path: string): BudgetLedger | null {
	let fd: number;
	try {
		fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? { version: 1, dirs: {} } : null;
	}
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile() || stat.nlink !== 1) return null;
		const parsed: unknown = JSON.parse(readFileSync(fd, "utf8"));
		if (typeof parsed !== "object" || parsed === null || !("version" in parsed) || parsed.version !== 1 || !("dirs" in parsed)) return null;
		const { dirs } = parsed;
		if (typeof dirs !== "object" || dirs === null || Array.isArray(dirs)) return null;
		for (const [dir, entry] of Object.entries(dirs)) {
			if (!isAbsolute(dir) || !validBudgetEntry(entry)) return null;
		}
		// The validated object remains the ledger: readers and writers need no duplicate allocation.
		return { version: 1, dirs: dirs as BudgetLedger["dirs"] };
	} catch {
		return null;
	} finally {
		closeSync(fd);
	}
}

function validBudgetEntry(entry: unknown): entry is BudgetDirEntry {
	return typeof entry === "object" && entry !== null
		&& "budget" in entry && typeof entry.budget === "number" && Number.isSafeInteger(entry.budget) && entry.budget > 0
		&& "agent" in entry && typeof entry.agent === "string" && entry.agent.length > 0
		&& "bead" in entry && (entry.bead === null || typeof entry.bead === "string")
		&& "released" in entry && typeof entry.released === "boolean";
}

function writeBudgetLedger(path: string, ledger: BudgetLedger): boolean {
	try {
		atomicReplaceBytes(resolve(path), Buffer.from(JSON.stringify(ledger)), { mode: 0o600, durability: "none" });
		return true;
	} catch {
		return false;
	}
}

// Keep allocation synchronous. All cooperating processes take the same flock on
// the ledger's backing filesystem, including releases and the missing-dir sweep.
function withScratchBudgetLock<T>(path: string, refuse: (reason: string) => T, body: () => T): T {
	// The lock state is private, even when a stock caller's ledger parent is 0755.
	const state_dir = join(dirname(resolve(path)), ".scratch-budget-locks");
	try {
		mkdirSync(state_dir, { recursive: true, mode: 0o700 });
	} catch {
		return refuse("ledger-write-failed");
	}
	const deadline = performance.now() + 1_000;
	for (;;) {
		let lock;
		try {
			lock = tryPrivateLock({ namespace: "scratch-budgets", path }, { state_dir });
		} catch {
			return refuse("budget-lock-unavailable");
		}
		if (lock !== null) {
			try { return body(); } finally { lock.release(); }
		}
		const remaining = deadline - performance.now();
		if (remaining <= 0) return refuse("budget-lock-busy");
		Bun.sleepSync(Math.min(10, remaining));
	}
}
/** Actual bytes a path occupies, counted in 512-byte blocks as the disk allocates them (sparse files and
 * copy-on-write views do not over-count). UNKNOWN (null) when the path or any descendant cannot be read: an
 * unreadable tree is never summed as zero, so the check refuses on unknown rather than admitting blind. */
export function pathBytesConsumed(path: string): number | null {
	// A hard link has one inode on disk: count its blocks once, not once per name.
	const seenInodes = new Set<string>();
	const walk = (current: string, depth: number): number | null => {
		if (depth > 64) return null;
		let stat: BigIntStats;
		try {
			stat = lstatSync(current, { bigint: true });
		} catch {
			return null;
		}
		const own = Number(stat.blocks) * 512;
		if (!Number.isFinite(own)) return null;
		if (!stat.isDirectory()) {
			if (stat.nlink > 1n) {
				const key = `${stat.dev}:${stat.ino}`;
				if (seenInodes.has(key)) return 0;
				seenInodes.add(key);
			}
			return own;
		}
		let names: string[];
		try {
			names = readdirSync(current);
		} catch {
			return null;
		}
		let total = own;
		for (const name of names) {
			const bytes = walk(join(current, name), depth + 1);
			if (bytes === null) return null;
			total += bytes;
		}
		return total;
	};
	return walk(path, 0);
}

/** One budgeted reservation and what it has actually consumed. `ratio` is null when the tree is unreadable or
 * the budget is zero; a null ratio is an UNKNOWN the caller must not treat as under budget. */
export interface BudgetConsumption { dir: string; agent: string; bead: string | null; budget: number;
	consumed: number | null; ratio: number | null; over: boolean; reason: string | null }
/** WRITERBUDGET1: the write-side view the creation cap never had. Every unreleased reservation is measured
 * against its own budget; `over` names the entries a write must be refused for, and a reservation whose tree
 * cannot be read is `consumed-unknown` with a null ratio - never zero, never under budget. Read-only: it never
 * releases, quarantines or writes. The ledger reader rejects a non-positive budget and a non-absolute dir, so a
 * missing OR invalid ledger yields no rows: a caller must treat that as no reservation and refuse the write, not
 * as an empty allowance. */
export function auditScratchBudgets(ledgerPath: string, filter?: { agent?: string; dir?: string } | null): BudgetConsumption[] {
	const ledger = readBudgetLedger(ledgerPath);
	if (ledger === null) return [];
	const rows: BudgetConsumption[] = [];
	for (const [dir, entry] of Object.entries(ledger.dirs)) {
		if (entry.released) continue;
		if (filter?.agent !== undefined && entry.agent !== filter.agent) continue;
		if (filter?.dir !== undefined && dir !== filter.dir) continue;
		const consumed = pathBytesConsumed(dir);
		rows.push({ dir, agent: entry.agent, bead: entry.bead ?? null, budget: entry.budget,
			consumed, ratio: consumed === null ? null : consumed / entry.budget,
			over: consumed !== null && consumed > entry.budget,
			reason: consumed === null ? "consumed-unknown" : null });
	}
	rows.sort((a, b) => (b.ratio ?? Number.POSITIVE_INFINITY) - (a.ratio ?? Number.POSITIVE_INFINITY));
	return rows;
}

/** WRITERBUDGET1: a grant is a short-lived admission note, not a reservation of free space. It only keeps two
 * writers who admitted concurrently from both spending the same headroom above the floor; after the TTL the
 * filesystem itself is the truth again. */
export const SCRATCH_WRITE_GRANT_TTL_MS = 120_000;
export interface SharedPool { key: string; source: "apfs-container-uuid" | "filesystem-device" | "test-seam" }
export interface PoolQuote extends SharedPool { freeBytes: number; floorBytes: number }
export interface ScratchWriteAdmission {
	admitted: boolean;
	code: string | null;
	dir: string;
	writer: string;
	bead: string | null;
	budgetBytes: number;
	consumedBytes: number | null;
	requestedBytes: number;
	pool: (SharedPool & { grantedBytes: number; remainingBytes: number }) | null;
	detail: string;
}
export interface ScratchWriteDeps {
	budgetLedgerPath?: string;
	grantLedgerPath?: string;
	consumedBytes?: (dir: string) => number | null;
	pool?: (dir: string) => PoolQuote | null;
	run?: typeof runSync;
	now?: () => number;
}
interface WriteGrant { at: number; bytes: number; dir: string; agent: string }
interface WriteGrantLedger { version: 1; pools: Record<string, WriteGrant[]> }

export function defaultWriteGrantLedgerPath(env: NodeJS.ProcessEnv = process.env): string {
	const state = env.XDG_STATE_HOME ?? join(homedir(), ".local", "state");
	return join(state, "omp-kit", "scratch-write-grants.json");
}

function readWriteGrantLedger(path: string): WriteGrantLedger | null {
	let fd: number;
	try {
		fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? { version: 1, pools: {} } : null;
	}
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile() || stat.nlink !== 1) return null;
		const parsed: unknown = JSON.parse(readFileSync(fd, "utf8"));
		if (typeof parsed !== "object" || parsed === null || !("version" in parsed) || parsed.version !== 1 || !("pools" in parsed)) return null;
		const { pools } = parsed;
		if (typeof pools !== "object" || pools === null || Array.isArray(pools)) return null;
		for (const grants of Object.values(pools)) {
			if (!Array.isArray(grants)) return null;
			for (const grant of grants) {
				if (typeof grant !== "object" || grant === null || !("at" in grant) || typeof grant.at !== "number"
					|| !("bytes" in grant) || typeof grant.bytes !== "number" || !Number.isSafeInteger(grant.bytes) || grant.bytes <= 0
					|| !("dir" in grant) || typeof grant.dir !== "string"
					|| !("agent" in grant) || typeof grant.agent !== "string") return null;
			}
		}
		return { version: 1, pools: pools as Record<string, WriteGrant[]> };
	} catch {
		return null;
	} finally {
		closeSync(fd);
	}
}

function writeWriteGrantLedger(path: string, ledger: WriteGrantLedger): boolean {
	try {
		atomicReplaceBytes(resolve(path), Buffer.from(JSON.stringify(ledger)), { mode: 0o600, durability: "none" });
		return true;
	} catch {
		return false;
	}
}

/** Minimal XML property-list reader: the APFS container view is the only plist this file reads, and a plist
 * dependency would be the tail wagging the dog. Returns dicts, arrays, strings, numbers and booleans. */
export function parsePlistXml(text: string): unknown {
	let i = 0;
	const skipWs = (): void => { while (i < text.length && /\s/.test(text[i])) i++; };
	type Tag = { name: string; closing: boolean; self: boolean };
	const readTag = (): Tag => {
		for (;;) {
			skipWs();
			if (i >= text.length || text[i] !== "<") throw new Error("plist:tag-expected");
			if (text.startsWith("<!--", i)) {
				const end = text.indexOf("-->", i);
				i = end < 0 ? text.length : end + 3;
				continue;
			}
			if (text.startsWith("<?", i) || text.startsWith("<!", i)) {
				const end = text.indexOf(">", i);
				i = end < 0 ? text.length : end + 1;
				continue;
			}
			const end = text.indexOf(">", i);
			if (end < 0) throw new Error("plist:unterminated-tag");
			const raw = text.slice(i + 1, end).trim();
			i = end + 1;
			const closing = raw.startsWith("/");
			const self = raw.endsWith("/");
			const name = raw.replace(/^\//, "").replace(/\/$/, "").split(/\s/)[0] ?? "";
			if (name === "") throw new Error("plist:empty-tag");
			return { name, closing, self };
		}
	};
	const readTextUntilClose = (name: string): string => {
		const close = `</${name}>`;
		const end = text.indexOf(close, i);
		if (end < 0) throw new Error(`plist:unterminated-${name}`);
		const value = text.slice(i, end);
		i = end + close.length;
		return value;
	};
	const decode = (raw: string): string => raw.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
	const readValue = (tag: Tag): unknown => {
		if (tag.closing) throw new Error("plist:close-where-value"); if (tag.self) return tag.name === "dict" ? {} : tag.name === "array" ? [] : tag.name === "string" || tag.name === "key" ? "" : tag.name === "true" ? true : tag.name === "false" ? false : /^(?:date|data)$/.test(tag.name) ? null : (() => { throw new Error(`plist:empty-${tag.name}`); })();
		switch (tag.name) {
			case "dict": {
				const obj: Record<string, unknown> = {};
				for (;;) {
					const keyTag = readTag();
					if (keyTag.closing && keyTag.name === "dict") return obj;
					if (keyTag.name !== "key") throw new Error("plist:key-expected");
					const key = keyTag.self ? "" : decode(readTextUntilClose("key"));
					obj[key] = readValue(readTag());
				}
			}
			case "array": {
				const items: unknown[] = [];
				for (;;) {
					const item = readTag();
					if (item.closing && item.name === "array") return items;
					items.push(readValue(item));
				}
			}
			case "string": return decode(readTextUntilClose("string"));
			case "integer":
			case "real": {
				const value = Number(readTextUntilClose(tag.name));
				if (!Number.isFinite(value)) throw new Error("plist:bad-number");
				return value;
			}
			case "true": return true;
			case "false": return false;
			case "date":
			case "data": readTextUntilClose(tag.name); return null;
			default: throw new Error(`plist:unsupported-${tag.name}`);
		}
	};
	const head = readTag();
	if (head.name === "plist" && !head.closing) return readValue(readTag());
	return readValue(head);
}

/** The APFS container UUID owning a device identifier. A volume identifier matches exactly, or as the parent
 * of an APFS snapshot name (disk3s5 owns disk3s5s1); the boundary keeps disk1s1 from matching disk1s10. */
export function apfsContainerUuidForDevice(listXml: string, device: string): string | null {
	let parsed: unknown;
	try {
		parsed = parsePlistXml(listXml);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null || !("Containers" in parsed) || !Array.isArray(parsed.Containers)) return null;
	for (const container of parsed.Containers) {
		if (typeof container !== "object" || container === null || !("APFSContainerUUID" in container)) continue;
		const uuid = container.APFSContainerUUID;
		if (typeof uuid !== "string" || !("Volumes" in container) || !Array.isArray(container.Volumes)) continue;
		for (const volume of container.Volumes) {
			if (typeof volume !== "object" || volume === null || !("DeviceIdentifier" in volume)) continue;
			const id = volume.DeviceIdentifier;
			if (typeof id !== "string") continue;
			if (device === id || (device.startsWith(id) && /^s\d+$/.test(device.slice(id.length)))) return uuid;
		}
	}
	return null;
}

function runText(run: typeof runSync, argv: string[], deadline_s: number): string | null {
	try {
		const result = run(argv, { deadline_s, max_output_bytes: 4 << 20 });
		if (result.rc !== 0) return null;
		return new TextDecoder().decode(result.stdout);
	} catch {
		return null;
	}
}

/** The shared physical pool a write into dir consumes: the APFS container on macOS (volumes in one container
 * share capacity, so disk3s5 and disk3s6 must contend), else the filesystem device. Never the path itself. */
export function sharedPoolFor(dir: string, run: typeof runSync = runSync): SharedPool | null {
	const df = runText(run, ["df", "-P", dir], 10);
	if (df === null) return null;
	const line = df.trim().split("\n").at(-1) ?? "";
	const device = (line.split(/\s+/)[0] ?? "").replace(/^\/dev\//, "");
	if (device === "" || device === "Filesystem") return null;
	if (process.platform === "darwin" && /^disk\d+s\d+/.test(device)) {
		const list = runText(run, ["diskutil", "apfs", "list", "-plist"], 20);
		if (list === null) return null;
		const uuid = apfsContainerUuidForDevice(list, device);
		// An APFS device we cannot join to its container is unknown, never a per-volume key: two siblings would
		// double-count one pool (the planted negative this rule exists for).
		return uuid === null ? null : { key: uuid, source: "apfs-container-uuid" };
	}
	return { key: `dev:${device}`, source: "filesystem-device" };
}

function diskFloorPct(): number {
	const raw = process.env.OMP_KIT_DISK_FLOOR_PCT;
	const pct = raw === undefined || raw === "" ? 14 : Number(raw);
	return Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct : 14;
}

/** The headroom a pool has above the admission floor, from the filesystem's own numbers. freeBytes is what the
 * volume can still allocate (container-shared on APFS); floorBytes is the percentage the fleet never spends. */
export function quoteSharedPool(dir: string, deps: { run?: typeof runSync; statfs?: (path: string) => { blocks: number; bavail: number; bsize: number }; floorPct?: number } = {}): PoolQuote | null {
	const pinned = process.env.OMP_KIT_SCRATCH_POOL_QUOTE;
	if (pinned !== undefined && pinned !== "") {
		try {
			const p = JSON.parse(pinned) as { key?: unknown; freeBytes?: unknown; floorBytes?: unknown };
			if (typeof p.key === "string" && p.key !== ""
				&& typeof p.freeBytes === "number" && Number.isSafeInteger(p.freeBytes) && p.freeBytes >= 0
				&& typeof p.floorBytes === "number" && Number.isSafeInteger(p.floorBytes) && p.floorBytes >= 0)
				return { key: p.key, source: "test-seam", freeBytes: p.freeBytes, floorBytes: p.floorBytes };
		} catch {
			return null;
		}
		return null;
	}
	const pool = sharedPoolFor(dir, deps.run ?? runSync);
	if (pool === null) return null;
	let stats: { blocks: number; bavail: number; bsize: number };
	try {
		stats = (deps.statfs ?? statfsSync)(dir);
	} catch {
		return null;
	}
	const total = stats.blocks * stats.bsize, free = stats.bavail * stats.bsize;
	if (!Number.isFinite(total) || !Number.isFinite(free) || total <= 0 || free < 0) return null;
	const pct = deps.floorPct ?? diskFloorPct();
	return { ...pool, freeBytes: free, floorBytes: Math.floor((total * pct) / 100) };
}

/** Admit or refuse one write of requestedBytes into dir. Refusals name the writer and its budget; the pool check
 * runs under the same private lock as the grant ledger, so two concurrent writers cannot both spend the same
 * headroom. Anything unmeasurable is refused: a writer is never admitted blind. */
export function admitScratchWrite(dir: string, requestedBytes: number, deps: ScratchWriteDeps = {}): ScratchWriteAdmission {
	const now = deps.now?.() ?? Date.now();
	const verdict = (admitted: boolean, code: string | null, detail: string, writer = "", bead: string | null = null,
		budget = 0, consumed: number | null = null, pool: ScratchWriteAdmission["pool"] = null): ScratchWriteAdmission =>
		({ admitted, code, dir, writer, bead, budgetBytes: budget, consumedBytes: consumed, requestedBytes, pool, detail });
	if (!Number.isSafeInteger(requestedBytes) || requestedBytes < 0)
		return verdict(false, "SCRATCH_WRITE_BYTES_INVALID", `requested bytes must be a non-negative integer, got ${requestedBytes}`);
	const ledgerPath = deps.budgetLedgerPath ?? defaultBudgetLedgerPath();
	const ledger = readBudgetLedger(ledgerPath);
	const entry = ledger?.dirs[dir];
	if (ledger === null || entry === undefined || entry.released)
		return verdict(false, "SCRATCH_BUDGET_UNKNOWN_RESERVATION",
			`no live reservation names ${dir}; the ledger is missing, unreadable, or has no entry for this dir`);
	const consumed = (deps.consumedBytes ?? pathBytesConsumed)(dir);
	if (consumed === null)
		return verdict(false, "SCRATCH_WRITE_BUDGET_UNKNOWN", `${dir} cannot be measured; refusing rather than admitting blind`, entry.agent, entry.bead, entry.budget);
	if (!Number.isSafeInteger(consumed + requestedBytes) || consumed + requestedBytes > entry.budget)
		return verdict(false, "SCRATCH_WRITE_BUDGET_EXCEEDED",
			`writer ${entry.agent} would exceed its ${entry.budget}-byte budget for ${dir}: ${consumed} used + ${requestedBytes} requested`,
			entry.agent, entry.bead, entry.budget, consumed);
	const quote = deps.pool ? deps.pool(dir) : quoteSharedPool(dir, { run: deps.run });
	if (quote === null)
		return verdict(false, "SCRATCH_POOL_BUDGET_UNKNOWN", `the shared pool holding ${dir} cannot be identified or measured`, entry.agent, entry.bead, entry.budget, consumed);
	const grantsPath = deps.grantLedgerPath ?? defaultWriteGrantLedgerPath();
	return withScratchBudgetLock(grantsPath, reason =>
		verdict(false, "SCRATCH_POOL_GRANT_LOCK_UNAVAILABLE", `the shared-pool grant lock was unavailable (${reason}); nothing was admitted`, entry.agent, entry.bead, entry.budget, consumed), () => {
		const grants = readWriteGrantLedger(grantsPath);
		if (grants === null)
			return verdict(false, "SCRATCH_POOL_GRANT_UNREADABLE", `${grantsPath} is unreadable or malformed; refusing until it is repaired`, entry.agent, entry.bead, entry.budget, consumed);
		const active = (grants.pools[quote.key] ?? []).filter(grant => now - grant.at < SCRATCH_WRITE_GRANT_TTL_MS);
		const granted = active.reduce((sum, grant) => sum + grant.bytes, 0);
		const remaining = quote.freeBytes - quote.floorBytes - granted;
		const pool = { key: quote.key, source: quote.source, grantedBytes: granted, remainingBytes: remaining };
		if (remaining < requestedBytes)
			return verdict(false, "SCRATCH_POOL_BUDGET_EXCEEDED",
				`writer ${entry.agent} needs ${requestedBytes} bytes on pool ${quote.key} (${quote.source}) but only ${remaining} remain above the ${quote.floorBytes}-byte floor`,
				entry.agent, entry.bead, entry.budget, consumed, pool);
		active.push({ at: now, bytes: requestedBytes, dir, agent: entry.agent });
		grants.pools[quote.key] = active;
		if (!writeWriteGrantLedger(grantsPath, grants))
			return verdict(false, "SCRATCH_POOL_GRANT_WRITE_FAILED", `the grant ledger could not be written; the write was refused`, entry.agent, entry.bead, entry.budget, consumed, pool);
		return verdict(true, null, `admitted ${requestedBytes} bytes for ${entry.agent} on pool ${quote.key} (${quote.source})`,
			entry.agent, entry.bead, entry.budget, consumed, { ...pool, remainingBytes: remaining - requestedBytes, grantedBytes: granted + requestedBytes });
	});
}

export function seatReservedBytes(ledger: BudgetLedger, agent: string): number {
	let total = 0;
	for (const entry of Object.values(ledger.dirs)) {
		if (!entry.released && entry.agent === agent) total += entry.budget;
	}
	return total;
}
/** Mark a released dir so its reservation stops counting against the seat. True when the ledger changed. */
export function releaseBudgetEntry(ledgerPath: string, dir: string): boolean {
	return withScratchBudgetLock(ledgerPath, reason => {
		// The directory release is already settled. Keep its charge until the next
		// locked missing-dir sweep instead of rewriting the ledger without a lock.
		process.stderr.write(`scratch budget release deferred: ${reason}\n`);
		return false;
	}, () => {
		const ledger = readBudgetLedger(ledgerPath);
		const entry = ledger?.dirs[dir];
		if (ledger === null || !entry || entry.released) return false;
		entry.released = true;
		return writeBudgetLedger(ledgerPath, ledger);
	});
}

/** At cap, discount only finished children with current non-use proof. Keep the ledger entry
 * until the path is retired: a resumed child must count again on the next admission. */
function reservedAfterFinishedChildren(ledger: BudgetLedger, agent: string, reserved: number,
	target: number, deps: InspectDeps): number {
	const deadline = Date.now() + (deps.lsofTimeoutMs ?? LSOF_TIMEOUT_MS);
	let snapshot = deps.lsofSnapshot;
	for (const path in ledger.dirs) {
		if (Date.now() >= deadline) break;
		const entry = ledger.dirs[path];
		if (!entry || entry.released || entry.agent !== agent || isSymlink(path)) continue;
		const { owner } = readOwner(path);
		if (owner === null || owner.agent !== agent || owner.bin === "hold") continue;
		const creator = childCreatorSession(owner);
		if (creator === undefined || !ownerMatchesScratchRoot(owner, dirname(path), path, deps) || needsTransfer(path, owner) ||
			blockingScratchUser(path, deps.liveness) !== null) continue;
		try { if (realpathSync(path) !== path) continue; } catch { continue; }
		if (snapshot === undefined) snapshot = takeLsofSnapshot(deps.run, Math.max(1, deadline - Date.now()));
		if (snapshot === null) break;
		const remaining = deadline - Date.now();
		if (remaining <= 0) break;
		if (ownerSessionLive(owner, creator, deps.liveness, { snapshot, timeoutMs: Math.min(remaining, 10_000) }) !== false ||
			snapshotClear(snapshot, path) !== true) continue;
		const inodeMs = deadline - Date.now();
		if (inodeMs <= 0 || lsofInodesClear(path, deps.run, inodeMs) !== true) continue;
		reserved -= entry.budget;
		if (reserved <= target) break;
	}
	return reserved;
}

export function createScratch(label: string, repoDir: string, deps: ScratchCreateDeps, bins: ScratchCreateBin = {}, jsonOwner = false,
	ledgerPath?: string, printDir = false): ScratchCreateResult {
	if (!/^[A-Za-z0-9][A-Za-z0-9._%-]*$/.test(label)) return { ok: false, dir: "", exportLine: "", reason: "label-invalid" };
	let repo: string;
	try {
		repo = resolve(repoDir);
	} catch {
		return { ok: false, dir: "", exportLine: "", reason: "repo-invalid" };
	}
	const coldDetail = coldStorageRefusal(join(repo, "var", "agent-tmp"), "Root") ?? coldStorageRefusal(repo, "Repository"); // COLDROOT1: before the .git probe below stats a cold volume
	if (coldDetail !== null) return { ok: false, dir: "", exportLine: "", reason: "scratch-root-cold-storage", detail: coldDetail };
	// The CLI passes its working directory here.  Refuse that directory unless it
	// is actually a repository, rather than creating a root that the reaper cannot
	// discover from any repository.  Programmatic callers may still provide a
	// fixture/alternate owner path explicitly.
	let insideRepo: boolean;
	try {
		insideRepo = repo === resolve(process.cwd());
		if (insideRepo && !existsSync(join(repo, ".git"))) {
			return { ok: false, dir: "", exportLine: "", reason: "cwd-not-repository" };
		}
	} catch {
		return { ok: false, dir: "", exportLine: "", reason: "cwd-unavailable" };
	}
	const located = resolveCheckoutRoot(repo);
	if (located.kind === "unresolved")
		return { ok: false, dir: "", exportLine: "", reason: "checkout-source-unresolved",
			detail: `the working directory is inside the ovnfs checkout ${located.name ?? located.top} and ${located.reason}; run omp-kit scratch new from the canonical repository (its source folder), where release can quarantine the dir` };
	if (located.kind === "checkout") {
		repo = located.source;
		insideRepo = true;
	}
	// SCRATCHMOUNTADMIT1: the root itself, after any checkout redirect, sits on a proven macOS ovnfs mount whose rename has no
	// exclusive mode, so the dir could never be retired. Refuse before any byte, ledger row or capability exists.
	const unsupportedMount = unsupportedScratchMount(join(repo, "var", "agent-tmp"), deps);
	if (unsupportedMount !== null) {
		let source: string | null = null;
		try {
			const probed = deps.run(["git", "-C", repo, "config", "--local", "--get", "ovnfs.source"], { timeoutMs: 5_000 });
			const declared = probed.code === 0 ? probed.stdout.trim() : "";
			if (isAbsolute(declared)) source = declared;
		} catch { /* the remedy then names no repository */ }
		return { ok: false, dir: "", exportLine: "", reason: "scratch-root-unsupported-mount",
			detail: `${join(repo, "var", "agent-tmp")} is on the ovnfs mount ${unsupportedMount.mount}, which cannot rename without replacing (RENAME_EXCL ENOTSUP), so a dir made there could not be retired; run omp-kit scratch new from the physical canonical repository${source === null ? "" : ` ${source}`}, not from an ovnfs checkout; nothing was created`,
			remedy: { kind: "physical-canonical-repo", repo: source, mount: unsupportedMount.mount } };
	}
	const seat = deps.callerSeat ? deps.callerSeat() : callerSeat(deps.run);
	const pid = printDir && seat.agent === null ? printDirOwnerPid(deps.run) : process.pid;
	const start = deps.liveness.processStart(pid);
	if (start === null) return { ok: false, dir: "", exportLine: "", reason: "process-identity-unavailable" };
	const root = join(repo, "var", "agent-tmp");
	let dir = join(root, `${label}.${pid}`);
	const createdAt = new Date(deps.now ?? Date.now()).toISOString();
	const argv = process.argv[1] ?? process.argv[0] ?? "unknown";
	// No injected seat on the programmatic path: fall back to the live lookup
	// (as release and owned-scratch do) so every dir a seated caller makes
	// names its seat (SCRATCHOWN1 ompkit-1dnwk). Every dir also gets a release capability.
	// --print-dir cannot hand out that capability, so its unseated shell owns
	// the directory for its actual lifetime, using the existing pid/start rule.
	const fields: Record<string, string | number> = { pid, process_start: normalizeStart(start), label, repo, created_at: createdAt, argv0: argv };
	if (seat?.agent && seat.main) {
		if (!AGENT_PATTERN.test(seat.agent) || !SESSION_PATTERN.test(seat.main)) return { ok: false, dir: "", exportLine: "", reason: "seat-identity-invalid" };
		fields.agent = seat.agent;
		fields.session = seat.main;
		// SCRATCHSIBLING1: which incarnation of the seat made it (the lead's main session or one background agent), so
		// mine, gate and release reach it only from that incarnation while it lives.
		if (seat.own !== undefined) fields.creator_session = seat.own;
	}
	for (const [key, value] of [["bin", bins.bin], ["purpose", bins.purpose], ["bead", bins.bead], ["expires", bins.expires]] as const) {
		if (value === undefined) continue;
		fields[key] = value;
	}
	if (bins.budgetBytes !== undefined) {
		if (!Number.isInteger(bins.budgetBytes) || !BUDGET_PATTERN.test(String(bins.budgetBytes))) return { ok: false, dir: "", exportLine: "", reason: "budget-invalid" };
		fields.budget = bins.budgetBytes;
	}
	const capability = mintScratchCapability();
	fields.capability_sha256 = capability.sha256;
	const ownerText = jsonOwner ? JSON.stringify(fields) : Object.entries(fields).map(([key, value]) => `${key}=${value}\n`).join("");
	if (parseOwnerFile(ownerText) === null) return { ok: false, dir: "", exportLine: "", reason: "bin-invalid" };
	const seatKey = seat?.agent && seat.main ? seat.agent : `pid:${pid}`;
	const reservation = bins.budgetBytes ?? DEFAULT_DIR_BUDGET_BYTES;
	const ledgerFile = ledgerPath ?? defaultBudgetLedgerPath();
	return withScratchBudgetLock<ScratchCreateResult>(ledgerFile, reason => ({ ok: false, dir: "", exportLine: "", reason }), () => {
		const ledger = readBudgetLedger(ledgerFile);
		if (ledger === null) return { ok: false, dir: "", exportLine: "", reason: "ledger-unavailable",
			detail: `budget ledger ${ledgerFile} is unreadable; refusing rather than exceeding the seat cap blind` };
		// Interrupted cleanup can remove the directory without reaching releaseBudgetEntry.
		for (const path in ledger.dirs) {
			const entry = ledger.dirs[path];
			if (!entry || entry.released) continue;
			try {
				lstatSync(path);
			} catch (error) {
				const code = (error as NodeJS.ErrnoException).code;
				if (code === "ENOENT" || code === "ENOTDIR") entry.released = true;
			}
		}
		const cap = seatBudgetCap();
		let reserved = seatReservedBytes(ledger, seatKey);
		if (reserved + reservation > cap && reservation <= cap && seat.agent !== null && seat.main !== null)
			reserved = reservedAfterFinishedChildren(ledger, seatKey, reserved, cap - reservation, deps);
		if (reserved + reservation > cap)
			return { ok: false, dir: "", exportLine: "", reason: "seat-budget-exceeded",
				detail: `seat ${seatKey} holds ${reserved} bytes of ${cap} budgeted; dir ${label} refusing (needs ${reservation}); release a dir first` };
		// PRINTDIRCAP1: a repo opts in by already holding var/agent-tmp. A refused create leaves no opt-in behind.
		const optedIn = repoScratchRoot(repo) === root;
		const created = [root, join(repo, "var")].filter(path => !existsSync(path));
		try {
			mkdirSync(root, { recursive: true, mode: 0o700 });
		} catch {
			return { ok: false, dir: "", exportLine: "", reason: "root-create-failed" };
		}
		const home = process.env.HOME ?? homedir();
		if (!scratchRootForDirectory(dir, home)) {
			const override = process.env.OMP_KIT_SCRATCH_ROOTS;
			const overridden = override !== undefined && override !== "";
			const unrecognized = (): ScratchCreateResult => {
				for (const path of created) {
					try { rmdirSync(path); } catch { /* not empty or already gone: keep it */ }
				}
				return { ok: false, dir: "", exportLine: "", reason: "scratch-root-unrecognized",
					detail: `Root ${root} is not in the release root set. Configure OMP_KIT_SCRATCH_ROOTS with this and the other roots you need for both create and release, or use a registered scratch root${insideRepo && !overridden ? `, or create ${root} in this repository and rerun here to register it` : ""}; no scratch directory was created.` };
			};
			// Only register the caller's repo; an explicit override replaces the configured roots.
			if (!insideRepo || overridden || !optedIn) return unrecognized();
			if (!registerScratchRoot(root)) return { ok: false, dir: "", exportLine: "", reason: "scratch-root-register-failed",
				detail: `Root ${root} could not be recorded in ${scratchRootRegistryDir()}, so release and the reaper could not find it; no scratch directory was created.` };
			if (!scratchRootForDirectory(dir, home)) return unrecognized();
		}
		try {
			mkdirSync(dir, { mode: 0o700 });
		} catch (error) {
			// Distinguish repeated invocations by the same owning shell and label.
			if (pid === process.pid || (error as NodeJS.ErrnoException).code !== "EEXIST")
				return { ok: false, dir: "", exportLine: "", reason: "directory-create-failed" };
			dir = `${dir}.${process.pid}`;
			try {
				mkdirSync(dir, { mode: 0o700 });
			} catch {
				return { ok: false, dir: "", exportLine: "", reason: "directory-create-failed" };
			}
		}
		try {
			writeFileSync(join(dir, ".owner"), ownerText, { encoding: "utf8", flag: "wx", mode: 0o600 });
		} catch {
			return { ok: false, dir: "", exportLine: "", reason: "owner-write-failed" };
		}
		const parsed = parseOwnerFile(ownerText);
		if (!parsed || parsed.pid !== pid) return { ok: false, dir, exportLine: "", reason: "owner-unreadable-after-create" };
		ledger.dirs[dir] = { budget: reservation, agent: seatKey, bead: bins.bead ?? null, released: false };
		if (!writeBudgetLedger(ledgerFile, ledger)) {
			try {
				rmSync(join(dir, ".owner"), { force: true });
				rmSync(dir);
			} catch { /* best effort */ }
			return { ok: false, dir: "", exportLine: "", reason: "ledger-write-failed" };
		}
		return { ok: true, dir, exportLine: `export TMPDIR=${dir}`, reason: "created", capability: capability.token };
	});
}

export const SCRATCH_EXPORT_DIRECTORY = "src";

/**
 * Exact-commit export into the owned root's `src/` child, with its own empty git
 * repository so commands cannot discover and mutate the enclosing checkout.
 * Administrative files such as `.owner` stay outside the archive's namespace.
 * `git archive` runs from the work-tree root so subdirectory calls export the
 * whole commit. Existing content is never overwritten; failed partial exports remain releasable.
 * Null on success, else the reason.
 */
export function exportCommitToScratch(repo: string, commit: string, dir: string, run: ScratchRunner): string | null {
	const typed = run(["git", "-C", repo, "cat-file", "-t", commit], { timeoutMs: 15_000 });
	if (typed.code !== 0 || typed.stdout.trim() !== "commit") return "export-commit-unknown";
	const top = run(["git", "-C", repo, "rev-parse", "--show-toplevel"], { timeoutMs: 15_000 });
	if (top.code !== 0 || top.stdout.trim() === "") return "export-archive-failed";
	const exportDir = join(dir, SCRATCH_EXPORT_DIRECTORY);
	try {
		mkdirSync(exportDir, { mode: 0o700 });
	} catch {
		return "export-destination-unavailable";
	}
	const tarball = join(dir, ".export.tar");
	try {
		const archived = run(["git", "-C", top.stdout.trim(), "archive", "--format=tar", `--output=${tarball}`, commit], { timeoutMs: 120_000 });
		if (archived.code !== 0) return "export-archive-failed";
		const extracted = run(["tar", "-xkf", tarball, "-C", exportDir], { timeoutMs: 120_000 });
		if (extracted.code !== 0) return "export-extract-failed";
	} finally {
		try {
			rmSync(tarball, { force: true });
		} catch { /* best effort */ }
	}
	// Clear ambient repository/index overrides: even `git init` obeys GIT_DIR.
	// An empty template preserves the exported file tree outside .git.
	const isolated = run(["env", ...Object.keys(process.env).filter(key => key.startsWith("GIT_")).flatMap(key => ["-u", key]),
		`GIT_CEILING_DIRECTORIES=${dir}`, "git", "-C", exportDir, "init", "--quiet", "--template="]);
	if (isolated.code !== 0 || !existsSync(join(exportDir, ".git"))) return "export-git-isolation-failed";
	return null;
}

/** Move an owner-released session to quarantine without requiring its process to exit (under the dir's users lock). */
function applyReleased(dir: string, root: string, verdict: ScratchVerdict, deps: ApplyDeps): ScratchVerdict {
	return withScratchUsersLock(dir, (reason) => ({ ...verdict, action: "SKIP" as const, reason: reason ?? "users-lock-busy", ...stateRefusalPatch(reason) }),
		() => applyReleasedLocked(dir, root, verdict, deps));
}

function applyReleasedLocked(dir: string, root: string, verdict: ScratchVerdict, deps: ApplyDeps): ScratchVerdict {
	const at = new Date(deps.now ?? Date.now()).toISOString();
	const fail = (reason: string, error?: unknown, dirOverride?: string): ScratchVerdict => {
		const failed = { ...verdict, action: "SKIP" as const, reason,
			...(dirOverride === undefined ? {} : { dir: dirOverride }),
			...(error === undefined ? {} : { error: osErrorText(error) }) };
		appendLog(deps.home, { event: reason === "final-recheck-refused" ? "skip" : "failure", dir: failed.dir, at,
			action: failed.action, reason, error: failed.error ?? reason });
		return failed;
	};
	const released = readReleaseRecord(dir);
	if (!released || dirname(dir) !== root || (released.legacy && basename(dir) !== released.legacyName))
		return fail("owner-release-changed-after-initial-check");
	if (!released.legacy && !ownerMatchesScratchRoot(released.owner, root, dir, deps)) return fail("owner-repo-outside-scratch-root");
	const transfer = transferForRetirement(dir, deps.home, released.owner, released, deps);
	if (transfer && "reason" in transfer) return fail(transfer.reason);
	const identity = inodeOf(dir);
	if (identity === null) return fail("inode-proof-unavailable");
	if (blockingScratchUser(dir, deps.liveness) !== null) return fail("user-live");
	const pinned = readReleaseRecord(dir);
	const creator = released.legacy ? undefined : childCreatorSession(released.owner);
	if (inodeOf(dir) !== identity || pinned?.markerText !== released.markerText || pinned?.ownerText !== released.ownerText)
		return fail("owner-release-changed-after-initial-check");
	const entry = quarantineEntryFor(basename(dir), new Date(deps.now ?? Date.now()));
	const movedInto = moveToQuarantineWithRename(dir, entry, deps.home, root, deps.renameDir ?? renameQuarantineExclusive);
	if ("failed" in movedInto) return fail(movedInto.reason, movedInto.error);
	const moved = movedInto.moved;
	const afterMove = readReleaseRecord(moved);
	const pinnedAfter = inodeOf(moved) === identity && afterMove?.markerText === released.markerText &&
		afterMove.ownerText === released.ownerText && (afterMove.legacy || ownerMatchesScratchRoot(afterMove.owner, root, moved, deps));
	// The move only stages the intact tree. Reprove both names and inodes at
	// that name, and undo the move on any veto or incomplete observation.
	const clearAfter = pinnedAfter ? scratchRetirementClear(deps, moved, dir) : null;
	if (pinnedAfter && clearAfter === null && lsofSystemicOk(deps)) {
		const deferError = rollbackQuarantine(moved, dir, identity);
		if (deferError !== null) return fail("quarantine-rollback-failed", deferError, moved);
		return { ...verdict, action: "SKIP" as const, reason: "lsof-deferred",
			cause: "lsof-unavailable" as const, detail: `staged proof timed out (lsof ${scaledLsofMs(deps)} ms)` };
	}
	const finalRecord = clearAfter === true ? readReleaseRecord(moved) : null;
	if (clearAfter !== true || inodeOf(moved) !== identity || finalRecord?.markerText !== released.markerText ||
		finalRecord.ownerText !== released.ownerText || transferChanged(transfer, moved) ||
		(creator !== undefined && ownerSessionLive(released.owner, creator, deps.liveness) !== false) ||
		lstatSync(dir, { throwIfNoEntry: false }) !== undefined) {
		const error = rollbackQuarantine(moved, dir, identity);
		return error === null ? fail("final-recheck-refused") : fail("quarantine-rollback-failed", error, moved);
	}
	appendLog(deps.home, { event: "quarantine", dir, at, entry, owner: released.owner.pid, reason: "owner-released", sizeBytes: verdict.sizeBytes, ...(movedInto.fallback ? { fallback: "same-root" } : {}) });
	return { ...verdict, dir: moved, action: "QUARANTINE", reason: "owner-released-quarantined" };
}


function ownerSnapshot(owner: ScratchOwner): string {
	return [owner.pid, owner.processStart ?? "", owner.label, owner.repo, owner.createdAt, owner.argv0 ?? "",
		owner.agent ?? "", owner.session ?? "", owner.creatorSession ?? ""].join("\n");
}

/** Atomic quarantine + full recheck, then delete, under the dir's users lock. Returns the terminal action. */
export function applyReap(dir: string, root: string, verdict: ScratchVerdict, deps: ApplyDeps): ScratchVerdict {
	return withScratchUsersLock(dir, (reason) => ({ ...verdict, action: "SKIP" as const, reason: reason ?? "users-lock-busy", ...stateRefusalPatch(reason) }),
		() => applyReapLocked(dir, root, verdict, deps));
}

function applyReapLocked(dir: string, root: string, verdict: ScratchVerdict, deps: ApplyDeps): ScratchVerdict {
	const now = deps.now ?? Date.now();
	const at = new Date(now).toISOString();
	const fail = (reason: string, error?: unknown, dirOverride?: string): ScratchVerdict => {
		const failed = { ...verdict, action: "SKIP" as const, reason,
			...(dirOverride === undefined ? {} : { dir: dirOverride }),
			...(error === undefined ? {} : { error: osErrorText(error) }) };
		appendLog(deps.home, { event: reason === "final-recheck-refused" ? "skip" : "failure", dir: failed.dir, at,
			action: failed.action, reason, error: failed.error ?? reason });
		return failed;
	};
	const textVerdict = verdict.owner === null && verdict.reason.startsWith("text-owner-");
	if (!verdict.owner && !textVerdict) return fail("owner-changed-after-initial-check");
	if (needsTransfer(dir, readOwner(dir).owner)) return fail("ref-transfer-unproven");
	let expected: string | null = null;
	if (verdict.owner) {
		if (!ownerMatchesScratchRoot(verdict.owner, root, dir, deps)) return fail("owner-repo-outside-scratch-root");
		expected = ownerSnapshot(verdict.owner);
	} else {
		const raw = readText(join(dir, ".owner"));
		if (raw === null || parseTextOwner(raw) === null) return fail("owner-changed-after-initial-check");
		expected = raw;
	}
	const identity = inodeOf(dir);
	if (identity === null) return fail("inode-proof-unavailable");
	if (blockingScratchUser(dir, deps.liveness) !== null) return fail("user-live");
	const originalOwner = readText(join(dir, ".owner"));
	const clearBefore = scratchRetirementClear(deps, dir);
	if (clearBefore !== true) {
		if (clearBefore === null && lsofSystemicOk(deps))
			return { ...verdict, action: "SKIP" as const, reason: "lsof-deferred", cause: "lsof-unavailable" as const,
				detail: `pre-move proof timed out (lsof ${scaledLsofMs(deps)} ms)` };
		return fail(clearBefore === null ? "lsof-evidence-unavailable" : "owner-released-but-open-fds-present");
	}
	if (inodeOf(dir) !== identity || readText(join(dir, ".owner")) !== originalOwner)
		return fail("owner-changed-after-initial-check");
	const entry = quarantineEntryFor(dir.slice(root.length + 1));
	const movedInto = moveToQuarantine(dir, entry, deps.home, root, deps);
	if ("failed" in movedInto) return fail(movedInto.reason, movedInto.error);
	const moved = movedInto.moved;
	const qtHere = dirname(moved);
	if (isSymlink(moved)) return { ...verdict, dir: moved, action: "SKIP", reason: "path-replaced-with-non-directory" };
	if (inodeOf(moved) !== identity) return { ...verdict, dir: moved, action: "SKIP", reason: "inode-changed-before-delete" };
	// The first proof narrows eligibility only. Measure and resolve bead/seat
	// state before acquiring the fresh proof immediately before the rename.
	const recheck = inspectSessionWithFileCheck(moved, qtHere, deps, false, root, () => clearBefore);
	const clearMoved = recheck.action === "REAP" ? scratchRetirementClear(deps, moved, dir) : null;
	if (recheck.action === "REAP" && clearMoved === null && lsofSystemicOk(deps)) {
		const deferError = rollbackQuarantine(moved, dir, identity);
		if (deferError !== null) return fail("quarantine-rollback-failed", deferError, moved);
		return { ...verdict, action: "SKIP" as const, reason: "lsof-deferred",
			cause: "lsof-unavailable" as const, detail: `staged proof timed out (lsof ${scaledLsofMs(deps)} ms)` };
	}
	const recheckText = readText(join(moved, ".owner"));
	if (clearMoved !== true || inodeOf(moved) !== identity || recheckText !== originalOwner || recheck.action !== "REAP" ||
		(!textVerdict && (!recheck.owner || ownerSnapshot(recheck.owner) !== expected)) ||
		lstatSync(dir, { throwIfNoEntry: false }) !== undefined) {
		const error = rollbackQuarantine(moved, dir, identity);
		return error === null ? fail("final-recheck-refused") : fail("quarantine-rollback-failed", error, moved);
	}
	const deleting = join(qtHere, `${entry}.delete-${process.pid}`);
	try {
		renameSync(moved, deleting);
	} catch {
		return { ...verdict, dir: moved, action: "SKIP", reason: "delete-quarantine-failed" };
	}
	const refuseFinal = () => {
		const error = rollbackQuarantine(deleting, dir, identity);
		return error === null ? fail("final-delete-recheck-failed") : fail("quarantine-rollback-failed", error, deleting);
	};
	const finalText = readText(join(deleting, ".owner"));
	const finalOwner = finalText === null ? null : parseOwnerFile(finalText);
	if (textVerdict) {
		const finalParsed = finalText === null ? null : parseTextOwner(finalText);
		if (isSymlink(deleting) || inodeOf(deleting) !== identity || finalParsed === null ||
			JSON.stringify(finalParsed) !== JSON.stringify(parseTextOwner(expected ?? ""))) {
			return refuseFinal();
		}
		// Bead-gated prompt delete (Joshua 2026-10-20): a bead that opened or became
		// unprovable since plan time keeps the dir; closed or missing beads delete now.
		if (finalParsed.bead !== null) {
			const closed = beadClosed(finalParsed.bead, finalParsed.repo, deps.run);
			if (closed !== true) {
				const error = rollbackQuarantine(deleting, dir, identity);
				if (error !== null) return fail("quarantine-rollback-failed", error, deleting);
				return { ...verdict, action: "SKIP", reason: closed === false ? "text-owner-bead-open-at-apply" : "text-owner-bead-unproven-at-apply" };
			}
		}
	} else if (isSymlink(deleting) || inodeOf(deleting) !== identity || !finalOwner || ownerSnapshot(finalOwner) !== expected ||
		!ownerMatchesScratchRoot(finalOwner, root, deleting, deps)) {
		return refuseFinal();
	}
	if (needsTransfer(deleting, finalOwner)) {
		const error = rollbackQuarantine(deleting, dir, identity);
		return error === null ? fail("ref-transfer-unproven") : fail("quarantine-rollback-failed", error, deleting);
	}
	// The delete name did not exist at any earlier census: prove it fresh.
	// A missing fresh proof with a healthy run census defers the row; only a
	// held file refuses deletion.
	const finalClear = scratchRetirementClear(deps, deleting, dir, moved);
	if (finalClear === null && lsofSystemicOk(deps)) {
		const error = rollbackQuarantine(deleting, dir, identity);
		if (error !== null) return fail("quarantine-rollback-failed", error, deleting);
		return { ...verdict, action: "SKIP" as const, reason: "lsof-deferred", cause: "lsof-unavailable" as const,
			detail: `final proof timed out (lsof ${scaledLsofMs(deps)} ms)` };
	}
	if (finalClear !== true) return refuseFinal();
	if (finalOwner !== null) {
		const creator = childCreatorSession(finalOwner);
		if (creator !== undefined && ownerSessionLive(finalOwner, creator, deps.liveness) !== false) return refuseFinal();
	}
	if (inodeOf(deleting) !== identity || readText(join(deleting, ".owner")) !== finalText ||
		lstatSync(dir, { throwIfNoEntry: false }) !== undefined) return refuseFinal();
	try {
		removeTreeRetrying(deleting);
	} catch {
		return { ...verdict, dir: deleting, action: "SKIP", reason: "delete-failed" };
	}
	if (existsSync(deleting)) return { ...verdict, dir: deleting, action: "SKIP", reason: "delete-failed" };
	appendLog(deps.home, { event: "reap", dir, at, owner: (expected ?? "").split("\n")[0], sizeBytes: verdict.sizeBytes });
	return { ...verdict, action: "REAP", reason: `${verdict.reason}-applied` };
}

/**
 * The recorded quarantine reason keeps the plan's class: a would-quarantine preview becomes its
 * quarantined twin, and an unparseable owner file that rode the unowned path is named malformed.
 */
function quarantineTerminalReason(plannedReason: string | undefined, ownerBefore: string | null, currentOwner: ScratchOwner | null): string {
	if (ownerBefore !== null && currentOwner === null) return "malformed-owner-idle-72h-quarantined";
	if (plannedReason !== undefined && plannedReason.endsWith("-would-quarantine"))
		return `${plannedReason.slice(0, -"-would-quarantine".length)}-quarantined`;
	return "unowned-idle-72h-quarantined";
}
/** Unowned entry lifecycle: idle past unownedIdleMs (72h, or 12h at RECLAIM pressure) -> quarantine, configured TTL -> delete (with rechecks). */
export function applyUnowned(dir: string, root: string, deps: ApplyDeps, planned?: ScratchVerdict): ScratchVerdict {
	return withScratchUsersLock(dir,
		(reason) => ({ dir, action: "SKIP" as const, reason: reason ?? "users-lock-busy", owner: planned?.owner ?? null, sizeBytes: 0, ...stateRefusalPatch(reason) }),
		() => applyUnownedLocked(dir, root, deps, planned));
}

function applyUnownedLocked(dir: string, root: string, deps: ApplyDeps, planned?: ScratchVerdict): ScratchVerdict {
	const now = deps.now ?? Date.now();
	const at = new Date(now).toISOString();
	const base: ScratchVerdict = { dir, action: "SKIP", reason: "unknown", owner: planned?.owner ?? null, sizeBytes: 0 };
	// A refusal is an expected safety SKIP; a mutation failure carries its OS error. The run-level
	// receipt (applyScratch) logs every terminal SKIP, so every failure lands in the JSONL with its error.
	const stop = (reason: string, error?: unknown, dirOverride?: string, extra?: Partial<ScratchVerdict>): ScratchVerdict =>
		({ ...base, reason, ...(dirOverride === undefined ? {} : { dir: dirOverride }),
			...(error === undefined ? {} : { error: osErrorText(error) }), ...extra });
	if (isSymlink(dir)) return stop("session-is-symlink");
	const freshest = idleSince(dir, now);
	if (freshest === null) return stop("idle-proof-unavailable");
	if (freshest >= now - unownedIdleMs(dir, deps)) return stop("unowned-but-active", undefined, undefined, { action: "LIVE" });
	const ownerBefore = readText(join(dir, ".owner"));
	const currentOwner = ownerBefore === null ? null : parseOwnerFile(ownerBefore);
	if (needsTransfer(dir, currentOwner)) return stop("ref-transfer-unproven", undefined, undefined, { owner: currentOwner });
	if (planned && (planned.owner === null ? currentOwner !== null :
		currentOwner === null || ownerSnapshot(planned.owner) !== ownerSnapshot(currentOwner))) {
		return stop("final-recheck-refused", undefined, undefined, { owner: currentOwner });
	}
	if (currentOwner) {
		if (!ownerMatchesScratchRoot(currentOwner, root, dir, deps)) {
			return stop("owner-repo-outside-scratch-root", undefined, undefined, { owner: currentOwner });
		}
		const recheck = inspectOne(dir, root, deps);
		if (recheck?.action !== "QUARANTINE") {
			const reason = recheck?.reason;
			return stop(reason === "owner-seat-alive" || reason === "owner-seat-liveness-unproven" ? reason : "final-recheck-refused",
				undefined, undefined, { owner: currentOwner });
		}
	}
	const entry = quarantineEntryFor(dir.slice(root.length + 1));
	const identity = inodeOf(dir);
	if (identity === null) return stop("inode-proof-unavailable");
	if (blockingScratchUser(dir, deps.liveness) !== null) return stop("user-live", undefined, undefined, { action: "LIVE" });
	const clearBefore = scratchRetirementClear(deps, dir);
	if (clearBefore !== true) return stop(
		clearBefore === null ? (lsofSystemicOk(deps) ? "lsof-deferred" : "lsof-evidence-unavailable") : "owner-released-but-open-fds-present",
		undefined, undefined,
		{ ...(clearBefore === false ? { cause: "open-fd" as const } : { cause: "lsof-unavailable" as const }) });
	if (inodeOf(dir) !== identity || readText(join(dir, ".owner")) !== ownerBefore) return stop("final-recheck-refused");
	const movedInto = moveToQuarantine(dir, entry, deps.home, root, deps);
	if ("failed" in movedInto) return stop(movedInto.reason, movedInto.error);
	const moved = movedInto.moved;
	// The staged name did not exist at the run census: prove it fresh.
	const clearAfter = scratchRetirementClear(deps, moved, dir);
	if (clearAfter === null && lsofSystemicOk(deps)) {
		const deferError = rollbackQuarantine(moved, dir, identity);
		if (deferError !== null) return stop("quarantine-rollback-failed", deferError, moved);
		return stop("lsof-deferred", undefined, undefined, { cause: "lsof-unavailable" as const });
	}
	const ownerAfter = readText(join(moved, ".owner"));
	if (inodeOf(moved) !== identity || ownerAfter !== ownerBefore ||
		(currentOwner !== null && !ownerMatchesScratchRoot(currentOwner, root, moved, deps)) ||
		clearAfter !== true || lstatSync(dir, { throwIfNoEntry: false }) !== undefined) {
		const error = rollbackQuarantine(moved, dir, identity);
		return error === null ? stop("final-recheck-refused") : stop("quarantine-rollback-failed", error, moved);
	}
	appendLog(deps.home, { event: "quarantine", dir, at, entry, sizeBytes: dirSize(moved),
		reason: quarantineTerminalReason(planned?.reason, ownerBefore, currentOwner), ...(movedInto.fallback ? { fallback: "same-root" } : {}) });
	return { ...base, dir: moved, action: "QUARANTINE",
		reason: quarantineTerminalReason(planned?.reason, ownerBefore, currentOwner), sizeBytes: dirSize(moved) };
}

/**
 * RELEASELIVE1: the expiry delete rechecks registered users as every other deleter does, under the dir's users lock
 * held across the check and the delete. A live or unknown user (or an unreadable `.users`) keeps the entry, logged
 * with who and why; dead, reused and zombie users do not block.
 */
function expireEntryUnlessUsed(path: string, entry: string, owner: ScratchOwner | null, released: ReleaseRecord | null,
	home: string, deps: ApplyDeps, at: string): ScratchVerdict {
	const verdictOwner = released?.owner ?? owner;
	return withScratchUsersLock<ScratchVerdict>(path, (reason) => ({ dir: path, action: "SKIP", reason: reason ?? "users-lock-busy", owner: verdictOwner, sizeBytes: dirSize(path), ...stateRefusalPatch(reason) }), () => {
		const user = blockingScratchUser(path, deps.liveness);
		if (user === null) return removeExpiredEntry(path, entry, owner, released, home, deps, at);
		appendLog(home, { event: "skip", dir: path, at, action: "LIVE", reason: "user-live", detail: describeUserBlock(user) });
		return { dir: path, action: "LIVE", reason: "user-live", owner: verdictOwner, sizeBytes: dirSize(path) };
	});
}

/** Reasons whose own event already reached the reap log; any other kept or skipped expired entry logs `quarantine-keep`. */
const QUARANTINE_KEEP_LOGGED: Record<string, true> = {
	"user-live": true, "delete-failed": true, "user-immutable": true, "quarantine-hold-expired": true, "quarantine-hold-active": true,
};

/** Expired quarantine entries are deleted after owner-release or lsof rechecks. */
export function applyQuarantineExpiry(home: string, deps: ApplyDeps): ScratchVerdict[] {
	const done: ScratchVerdict[] = [];
	const now = deps.now ?? Date.now();
	const at = new Date(now).toISOString();
	const qt = quarantineDir(home);
	let ttlMs: number;
	try {
		ttlMs = quarantineTtlMs();
	} catch (error) {
		const failed: ScratchVerdict = { dir: qt, action: "SKIP", reason: "quarantine-ttl-config-invalid",
			owner: null, sizeBytes: 0 };
		done.push(failed);
		appendLog(home, { event: "quarantine-ttl-config-invalid", dir: qt, at, error: error instanceof Error ? error.message : String(error) });
		return done;
	}
	// QRELEASED1: every expired entry kept or skipped leaves one reap-log line with its reason, so no hold is silent.
	const record = (verdict: ScratchVerdict): void => {
		done.push(verdict);
		if (verdict.action !== "DELETE" && QUARANTINE_KEEP_LOGGED[verdict.reason] !== true)
			appendLog(home, { event: "quarantine-keep", dir: verdict.dir, at, entry: basename(verdict.dir), action: verdict.action,
				reason: verdict.reason, cause: verdict.cause ?? null, sizeBytes: verdict.sizeBytes });
	};
	// A cross-device fallback quarantine inside a scratch root drains through the same expiry as the global one.
	const todo: { qt: string; entry: string }[] = [];
	for (const qt of quarantineDirsFor(home, resolveScratchRoots(home, "retirement"))) {
		try {
			for (const entry of readdirSync(qt)) todo.push({ qt, entry });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			const failed: ScratchVerdict = { dir: qt, action: "SKIP", reason: "quarantine-read-failed", owner: null, sizeBytes: 0 };
			done.push(failed);
			appendLog(home, { event: "quarantine-read-failed", dir: qt, at, error: error instanceof Error ? error.message : String(error) });
		}
	}
	const expiryBudget = deps.lsofProbeBudget ?? makeLsofProbeBudget(deps.deadlineMs);
	const expiryTargets = new Set(todo.map(({ qt, entry }) => join(qt, entry)));
	const expiryScope = bulkScopedLsof(deps.run, deps.deadlineMs, undefined, expiryBudget, expiryTargets);
	const expiryDeps: ApplyDeps = { ...deps, scopedLsof: deps.scopedLsof ?? expiryScope.probe, lsofProbeBudget: expiryBudget };
	for (const { qt, entry } of todo) {
		if (entry.startsWith(".")) continue;
		const quarantinedAt = quarantineTimeOf(entry);
		if (quarantinedAt === null || now - quarantinedAt < ttlMs) continue;
		const path = join(qt, entry);
		const { owner, malformed } = readOwner(path);
		if (isSymlink(path)) {
			record({ dir: path, action: "SKIP", reason: "quarantine-symlink", owner: null, sizeBytes: 0 });
			continue;
		}
		// STATERETAIN1 (ompkit-1ra0d.62): the entry is past its TTL and owned by
		// this quarantine directory, but an unreadable test-fixture tree (000
		// modes) under it makes every idle walk fail closed with
		// idle-proof-unavailable, so the entry can never drain (one entry held
		// since 2026-10-14). Restore owner rwx first — lstat only, symlinks
		// never followed, nothing outside the entry touched — so the idle proof
		// and any delete see the entry's real mtimes and modes. Held entries
		// keep their bead/seat proofs; this only makes the walks truthful.
		if (owner === null || malformed) grantOwnerWrite(path);
		const released = readReleaseRecord(path);
		if (released === null && needsTransfer(path, owner)) {
			record({ dir: path, action: "SKIP", reason: "ref-transfer-unproven", owner, sizeBytes: 0 });
			continue;
		}
		const eligibility = quarantineExpiryDecision(path, home, owner, malformed, released !== null, deps);
		if (eligibility.action !== "DELETE") {
			record({ dir: path, ...eligibility, owner, sizeBytes: dirSize(path) });
			continue;
		}
		if (released) {
			const identity = inodeOf(path);
			if (identity === null) {
				record({ dir: path, action: "SKIP", reason: "inode-proof-unavailable", owner: released.owner, sizeBytes: dirSize(path) });
				continue;
			}
			const rechecked = readReleaseRecord(path);
			if (!rechecked || rechecked.markerText !== released.markerText || rechecked.ownerText !== released.ownerText ||
				inodeOf(path) !== identity) {
				record({ dir: path, action: "SKIP", reason: "final-recheck-refused", owner: released.owner, sizeBytes: dirSize(path) });
				continue;
			}
		}
		if (deps.deadlineMs !== undefined && Date.now() >= deps.deadlineMs) break;
		record(expireEntryUnlessUsed(path, entry, owner, released, home, expiryDeps, at));
	}
	return done;
}

function orphanSignalResult(proof: ScratchOrphanProof, status: ScratchOrphanResult["status"], reason: string, ok = false): ScratchOrphanResult {
	return { pid: proof.pid, command: proof.command, start: proof.start, path: proof.dir, linkage: proof.linkage, status, reason, ok };
}

function signalScratchOrphan(proof: ScratchOrphanProof, deps: ApplyDeps, signal: "SIGTERM" | "SIGKILL"): ScratchOrphanResult | null {
	const fresh = inspectScratchOrphan(proof, deps.home, deps);
	if (fresh.proof === undefined) return { ...fresh, ok: false };
	if (fresh.proof.identity !== proof.identity) return orphanSignalResult(proof, "refused", "proof-changed");
	// Fresh inspection just rechecked the owner seat after lsof. Read the
	// incarnation once more immediately before signaling, never a plan-time PID.
	const current = probeIncarnationSync(proof);
	if (current.state !== "live") return orphanSignalResult(proof, "refused", `incarnation-${current.state}`);
	try {
		if (deps.kill !== undefined) {
			if (!deps.kill(proof.pid, signal)) return orphanSignalResult(proof, "refused", "signal-failed");
		} else process.kill(proof.pid, signal);
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ESRCH"
			? orphanSignalResult(proof, "terminated", "exited-before-signal", true) : orphanSignalResult(proof, "refused", "signal-failed");
	}
	return null;
}

function awaitScratchOrphan(proof: ScratchOrphanProof, budgetMs: number): ScratchOrphanResult | null {
	const deadline = performance.now() + budgetMs;
	do {
		const current = probeIncarnationSync(proof);
		if (isDead(current)) return orphanSignalResult(proof, "terminated", `incarnation-${current.state}`, true);
		if (current.state !== "live") return orphanSignalResult(proof, "refused", "incarnation-unknown-after-signal");
		Bun.sleepSync(100);
	} while (performance.now() < deadline);
	return null;
}

/**
 * TERM, bounded wait, then KILL. No numeric-PID overload: both signals require the original proof,
 * a fresh incarnation, identical root/owner/user metadata, and current absence of a live/unknown owner.
 */
export function killOrphan(proof: ScratchOrphanProof, deps: ApplyDeps): ScratchOrphanResult {
	if (typeof proof !== "object" || proof === null || typeof proof.identity !== "string")
		throw new TypeError("killOrphan requires an incarnation-bound scratch proof");
	return withScratchUsersLock(proof.dir, (reason) => orphanSignalResult(proof, "refused", reason ?? "users-lock-busy"), () => {
		const term = signalScratchOrphan(proof, deps, "SIGTERM");
		if (term !== null) return term;
		const exited = awaitScratchOrphan(proof, 5000);
		if (exited !== null) return exited;
		const kill = signalScratchOrphan(proof, deps, "SIGKILL");
		if (kill !== null) return kill;
		return awaitScratchOrphan(proof, 1000) ?? orphanSignalResult(proof, "refused", "still-live-after-kill");
	});
}

export interface ScratchTotals { sizeByVerdict: Record<string, number>; countByVerdict: Record<string, number>; sizeByRoot: Record<string, number>; malformedByRoot: Record<string, number> }

/** What makes an unowned dir "active": newest mtime in the tree within unownedIdleMs. Stated here so plan output and help text share it. */
export const UNOWNED_ACTIVE_RULE = "unowned dir with newest mtime in tree within 72h (12h while its disk is at RECLAIM pressure, free <= 20%) is LIVE unowned-but-active; idle past that with no open fds goes to quarantine";

/** A verdict carrying the preview's size observation: the lock-repair record() sets these and the
 * totals must honour them. The fan-out's separate SizedVerdict alias is gone. */
type SizeObservedVerdict = ScratchVerdict & { sizeStatus?: "UNKNOWN"; sizeReason?: string };

export function summarizeScratch(sessions: SizeObservedVerdict[], roots: string[]): ScratchTotals {
	const totals: ScratchTotals = { sizeByVerdict: {}, countByVerdict: {}, sizeByRoot: {}, malformedByRoot: {} };
	for (const verdict of sessions) {
		const key = `${verdict.action}:${verdict.reason}`;
		// A tree whose size was UNKNOWN contributes no bytes anywhere: an unknown estimate must not be
		// summed as if it were zero, or as if it were the unreadable-or-changed row's stale number.
		const bytes = verdict.sizeStatus === "UNKNOWN" ? 0 : verdict.sizeBytes;
		totals.sizeByVerdict[key] = (totals.sizeByVerdict[key] ?? 0) + bytes;
		totals.countByVerdict[key] = (totals.countByVerdict[key] ?? 0) + 1;
		// A checkout view is a copy-on-write window onto the source's bytes, not owned bytes: counting it per
		// root double-counts logical bytes as reclaimable (35 GB per checkout root in the 2026-11-20 census).
		// The pin stays visible as countByVerdict (its bytes are not measured since REAPTIMEOUT1); sizeByRoot counts only reaper-owned bytes.
		if (verdict.reason === "checkout-owned-scratch") continue;
		const root = roots.find(candidate => verdict.dir.startsWith(candidate + "/")) ?? dirname(verdict.dir);
		totals.sizeByRoot[root] = (totals.sizeByRoot[root] ?? 0) + bytes;
		if (verdict.reason === "malformed-owner-file" || verdict.reason === "malformed-owner-file-but-active")
			totals.malformedByRoot[root] = (totals.malformedByRoot[root] ?? 0) + 1;
	}
	return totals;
}

export type ScratchPressure = "NORMAL" | "WARN" | "RECLAIM" | "UNKNOWN";
/** `sources` records where the root came from (override, developer, fleet-watch:<session>, herdr:<session>, chief, registered, fleet-test-tmp, temp, system-work). */
export interface ScratchRootMetric { root: string; free_pct: number | null; scratch_gb: number | null; sources: string[];
	/** UNKNOWN when this run never reached the root, so scratch_gb is null rather than a guessed 0. */
	size_status?: "UNKNOWN" }
export interface QuarantineBucket { entries: number; bytes: number }
/** Quarantine byte totals exclude entries whose read-only measurement could not finish. */
export interface QuarantineBucketReport {
	young: QuarantineBucket;
	expiredHeld: QuarantineBucket;
	failed: QuarantineBucket;
	oldestAgeMs: number | null;
	readable: boolean;
	ttlValid: boolean;
	unknownSizeEntries?: number;
}

/** Free bytes on the volume holding `path`, or null when statfs is unavailable (unknown, never 0). */
export function measureDiskFreeBytes(path: string, readStats?: (path: string) => DiskCapacity | null): number | null {
	let stats: DiskCapacity | null;
	try {
		stats = readStats ? readStats(path) : statfsSync(path);
	} catch {
		return null;
	}
	if (stats === null || !Number.isFinite(stats.bavail) || !Number.isFinite(stats.blocks)) return null;
	const free = stats.bavail * 4096;
	return Number.isSafeInteger(free) && free >= 0 ? free : null;
}

export function measureDiskFreePercent(path: string, readStats?: (path: string) => DiskCapacity | null): number | null {
	let stats: DiskCapacity | null;
	try {
		stats = readStats ? readStats(path) : statfsSync(path);
	} catch {
		return null;
	}
	if (stats === null || !Number.isFinite(stats.bavail) || !Number.isFinite(stats.blocks) ||
		stats.blocks <= 0 || stats.bavail < 0) return null;
	return Math.min(100, stats.bavail / stats.blocks * 100);
}

export function classifyScratchPressure(freePct: number | null): ScratchPressure {
	if (freePct === null || !Number.isFinite(freePct) || freePct < 0) return "UNKNOWN";
	if (freePct <= 20) return "RECLAIM";
	if (freePct <= 25) return "WARN";
	return "NORMAL";
}

export function scratchRootMetrics(roots: string[], sizeByRoot: Record<string, number>,
	readStats?: (path: string) => DiskCapacity | null, sources: ReadonlyMap<string, string[]> = new Map(),
	unscanned: ReadonlySet<string> = new Set()): ScratchRootMetric[] {
	const metrics: ScratchRootMetric[] = [];
	for (const root of roots) {
		metrics.push({
			root,
			free_pct: measureDiskFreePercent(root, readStats),
			...(unscanned.has(root) ? { scratch_gb: null, size_status: "UNKNOWN" as const } : { scratch_gb: (sizeByRoot[root] ?? 0) / 1_000_000_000 }),
			sources: sources.get(root) ?? [],
		});
	}
	return metrics;
}

/** Sources per root for the plan: the resolved roots keep theirs, system work parents are recorded as system-work. */
function rootSourceMap(entries: readonly ScratchRootEntry[], systemWorkDirs: readonly string[]): Map<string, string[]> {
	const sources = new Map<string, string[]>(entries.map(entry => [entry.root, entry.sources]));
	for (const parent of systemWorkDirs.map(dirname)) {
		const known = sources.get(parent);
		if (known === undefined) sources.set(parent, ["system-work"]);
		else if (!known.includes("system-work")) known.push("system-work");
	}
	return sources;
}

export function quarantineBuckets(home: string, now = Date.now(), ttlMs?: number,
	failedPaths: ReadonlySet<string> = new Set(), preview?: { roots: readonly string[]; measure: (dir: string) => PreviewTree; stopped: () => boolean }): QuarantineBucketReport {
	const report: QuarantineBucketReport = {
		young: { entries: 0, bytes: 0 },
		expiredHeld: { entries: 0, bytes: 0 },
		failed: { entries: 0, bytes: 0 },
		oldestAgeMs: null,
		readable: true,
		ttlValid: true,
	};
	let ttl = ttlMs;
	if (ttl === undefined) {
		try {
			ttl = quarantineTtlMs();
		} catch {
			ttl = DEFAULT_QUARANTINE_TTL_HOURS * 3600 * 1000;
			report.ttlValid = false;
		}
	}
	for (const path of quarantineDirsFor(home, preview?.roots ?? resolveScratchRoots(home))) {
		if (preview?.stopped()) break;
		let entries: string[];
		try {
			entries = readdirSync(path);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") report.readable = false;
			continue;
		}
		for (const entry of entries) {
			if (preview?.stopped()) break;
			const quarantinedAt = quarantineTimeOf(entry);
			if (quarantinedAt === null) continue;
			const age = Math.max(0, now - quarantinedAt);
			report.oldestAgeMs = report.oldestAgeMs === null ? age : Math.max(report.oldestAgeMs, age);
			const itemPath = join(path, entry);
			const bucket = age < ttl ? report.young
				: entry.includes(".delete-") || failedPaths.has(itemPath) ? report.failed
					: report.expiredHeld;
			if (preview !== undefined) {
				const measurement = preview.measure(itemPath);
				bucket.entries++;
				bucket.bytes += measurement.sizeBytes;
				if (measurement.unknown !== undefined) report.unknownSizeEntries = (report.unknownSizeEntries ?? 0) + 1;
				continue;
			}
			let bytes: number;
			try {
				bytes = isSymlink(itemPath) ? lstatSync(itemPath).size : dirSize(itemPath);
			} catch {
				report.readable = false;
				continue;
			}
			bucket.entries++;
			bucket.bytes += bytes;
		}
	}
	return report;
}

function pressureForRoots(metrics: ScratchRootMetric[]): ScratchPressure {
	let minimum: number | null = null;
	for (const metric of metrics) {
		if (metric.free_pct === null) continue;
		minimum = minimum === null ? metric.free_pct : Math.min(minimum, metric.free_pct);
	}
	return classifyScratchPressure(minimum);
}

/** One directory through the full plan verdict (owner release, live/dead identity and unowned age). */
export function inspectOne(dir: string, root: string, deps: InspectDeps, nameRequired = true): ScratchVerdict | null {
	deps.onInspect?.(dir);
	try {
		if (!statSync(dir).isDirectory() || isSymlink(dir)) return null;
	} catch {
		return null;
	}
	// A concurrent or interrupted retirement owns this private name, with an
	// additional historical path that a new census would not know to check.
	if (basename(dir).startsWith(RETIREMENT_STAGE_PREFIX))
		return { dir, action: "SKIP", reason: "retirement-stage-held", owner: null, sizeBytes: 0 };
	// CHECKOUTOWN1: scratch under an ovnfs checkout's var/agent-tmp belongs to the checkout lifecycle, never to the
	// reaper. Deleting through a checkout view only writes a whiteout over the source's bytes (or double-counts an
	// inherited view), so a checkout-rooted dir is never a cleanup candidate here: the checkout's opener owns it,
	// and `ovnfs rm` removes everything inside it, ignored files included. The SKIP names the owning checkout.
	const checkoutName = scratchRootCheckoutName(root, deps);
	if (checkoutName !== null && !(readOwner(dir).owner !== null && isCheckoutKitExportRoot(dir, readOwner(dir).owner!))) {
		// REAPTIMEOUT1: the verdict needs no size. A checkout view is not reaper-owned bytes (summarizeScratch never counts it
		// per root) and no decision reads this row's bytes, yet walking it was the whole cost of a run: 11,458 such dirs
		// (351 GB of logical bytes across 20+ NFS-served checkouts) took 690 s to plan and held the scheduled run past its
		// 30 min cap before any real reap. `omp-kit checkouts plan` reports a checkout's bytes, best effort, on demand.
		return { dir, action: "SKIP", reason: "checkout-owned-scratch", owner: readOwner(dir).owner,
			sizeBytes: 0, detail: `checkout ${checkoutName} owns this root; its opener releases it with ovnfs rm (bytes not measured)` };
	}
	// RELEASELIVE1: a dir a registered user still runs in is never quarantined or reaped, released or not.
	const user = blockingScratchUser(dir, deps.liveness);
	if (user !== null) return { dir, action: "LIVE", reason: "user-live", owner: readReleaseRecord(dir, deps.bootMs ?? null)?.owner ?? null, sizeBytes: inspectionSize(dir, deps) };
	const released = readReleaseRecord(dir, deps.bootMs ?? null);
	// A verified owner release (marker bound to the owner text, device and inode) stands whatever the directory's name,
	// since a respawn rehomes .owner to the successor and keeps the creator's pid in the name.
	const releasedNameOk = released !== null && (!released.legacy || basename(dir) === released.legacyName);
	if (released && !released.legacy && !ownerMatchesScratchRoot(released.owner, root, dir, deps)) {
		return { dir, action: "SKIP", reason: "owner-repo-outside-scratch-root", owner: released.owner, sizeBytes: inspectionSize(dir, deps) };
	}
	if (released && dirname(dir) === root && resolve(dir) === dir && releasedNameOk) {
		if (released.legacy) return { dir, action: "QUARANTINE", reason: "owner-released-would-quarantine", owner: released.owner, sizeBytes: inspectionSize(dir, deps) };
		// SCRATCHREAP2: a structured release is authority to collect, not proof the owner is gone.
		// Quarantine waits for proven death/reuse; a live or unproven owner stays with evidence.
		const assessment = assessOwnerRemoval(dir, released.owner, deps);
		if (assessment.blocked) return { dir, action: assessment.blocked.action, reason: assessment.blocked.reason,
			owner: released.owner, sizeBytes: inspectionSize(dir, deps), ownerLiveness: assessment.evidence };
		return { dir, action: "QUARANTINE", reason: "owner-released-would-quarantine",
			owner: released.owner, sizeBytes: inspectionSize(dir, deps), ownerLiveness: assessment.evidence };
	}
	const declaration = readOwner(dir).owner;
	if (needsTransfer(dir, declaration)) return { dir, action: "SKIP", reason: "ref-transfer-unproven", owner: declaration, sizeBytes: inspectionSize(dir, deps) };
	const verdict = inspectSession(dir, root, deps, nameRequired);
	const mismatch = verdict.action === "SKIP" && verdict.reason === "session-name-owner-mismatch";
	let quarantineCandidate = verdict;
	if (mismatch) {
		const proof = inspectSession(dir, root, deps, false);
		// A live or unproven owner stays SKIP. Only a dead, fd-clear owner can age into quarantine.
		if (proof.action !== "REAP") return verdict;
		quarantineCandidate = proof;
	}
	if (verdict.action === "SKIP" && verdict.reason === "owner-label-invalid" && verdict.owner !== null) {
		// The label rule only guards the directory name; liveness decides the terminal path.
		// A live or unproven owner stays SKIP. Only a dead, fd-clear, 72 h-idle owner ages into quarantine.
		const labeled = verdict.owner;
		let dead: boolean;
		if (!hasProcessIdentity(labeled)) {
			if (deps.liveness.signalAlive(labeled.pid) || deps.liveness.psVisible(labeled.pid)) {
				dead = reuseAfterCreated(labeled, deps.liveness) === true;
			} else dead = true;
		} else {
			const state = ownerIncarnationState(labeled.pid, labeled.processStart, deps.liveness);
			if (state === "live" || state === "unknown") return verdict;
			dead = true;
		}
		if (dead && lsofClearDir(deps, dir) === true) {
			const nowMs = deps.now ?? Date.now();
			const freshest = inspectionMtime(dir, nowMs, deps);
			if (freshest !== null && freshest < nowMs - QUARANTINE_IDLE_MS) {
				// An invalid name does not discard the owner's recorded leases. Apply calls this branch again under the users lock.
				if (labeled.agent !== null && labeled.session !== null) {
					let held: boolean | null = null;
					try {
						held = deps.liveness.seatLive?.(labeled.agent, labeled.session) ?? null;
						if (held === false && labeled.creatorSession !== undefined && labeled.creatorSession !== labeled.session)
							held = deps.liveness.seatLive?.(labeled.agent, labeled.creatorSession) ?? null;
					} catch { held = null; }
					if (held !== false) return { ...verdict, reason: held ? "owner-seat-alive" : "owner-seat-liveness-unproven" };
				}
				return { dir, action: "QUARANTINE", reason: "owner-label-invalid-idle-72h-would-quarantine",
					owner: labeled, sizeBytes: inspectionSize(dir, deps) };
			}
		}
		return verdict;
	}
	if (mismatch || (verdict.action === "SKIP" && (verdict.reason === "no-owner-file" ||
		verdict.reason === "malformed-owner-file" || verdict.reason === "owner-identity-incomplete"))) {
		const freshest = inspectionMtime(dir, deps.now ?? Date.now(), deps);
		const idleMs = unownedIdleMs(dir, deps);
		if (freshest === null && deps.previewTree !== undefined) return { ...verdict, reason: "idle-proof-unavailable" };
		if (freshest !== null && freshest < (deps.now ?? Date.now()) - idleMs) {
			return { ...quarantineCandidate, action: "QUARANTINE",
				reason: `${mismatch ? "mismatched-owner" : "unowned"}-${freshest < (deps.now ?? Date.now()) - QUARANTINE_IDLE_MS ? "idle-72h" : "idle-12h-reclaim"}-would-quarantine`,
				sizeBytes: inspectionSize(dir, deps) };
		}
		if (!mismatch) return verdict.reason === "malformed-owner-file"
			? { ...verdict, action: "LIVE", reason: "malformed-owner-file-but-active" }
			: { ...verdict, action: "LIVE", reason: "unowned-but-active" };
	}
	return verdict;
}

/** Test-run work dirs nested inside a session dir (omp-kit-integrations-*, kitlib omp-kit-integrations.<pid>.<6> and omp-kit-work.*): visited without the name-pid suffix rule so the dead-pid rule applies wherever TMPDIR put them. Pid-less names fall through to the unowned lifecycle. */
const NESTED_WORKDIR_PREFIXES = ["omp-kit-integrations-", "omp-kit-integrations.", "omp-kit-work."] as const;
function isNestedWorkDir(path: string, start = 0): boolean {
	for (const prefix of NESTED_WORKDIR_PREFIXES) if (path.startsWith(prefix, start)) return true;
	return false;
}

export function eachSessionDir(root: string, visit: (dir: string) => void, visitNested: (dir: string) => void = visit,
	onUnreadable?: (error: NodeJS.ErrnoException) => void): void {
	let entries: string[];
	try {
		entries = readdirSync(root);
	} catch (error) {
		// SCRATCHPARTIAL1: a swallowed readdir made a partial sweep indistinguishable from an empty one.
		onUnreadable?.(error as NodeJS.ErrnoException);
		return;
	}
	for (const entry of entries) {
		if (entry === "." || entry === "..") continue;
		visit(join(root, entry));
	}
	for (const entry of entries) {
		if (entry === "." || entry === "..") continue;
		if (!isRealDirectoryNoFollow(join(root, entry))) continue;
		let children: string[];
		try {
			children = readdirSync(join(root, entry));
		} catch {
			continue;
		}
		for (const child of children) {
			if (isNestedWorkDir(child)) visitNested(join(root, entry, child));
		}
	}
}

export interface BunBuildVerdict { path: string; action: "REAP" | "KEEP" | "SKIP"; reason: string; sizeBytes: number }

const BUN_BUILD_NAME = /^\.[A-Za-z0-9_-]+-00000000\.bun-build$/;
const BUN_BUILD_MIN_AGE_MS = 60 * 60 * 1000;

function bunBuildRepoRoots(entries: readonly ScratchRootEntry[]): string[] {
	const roots: string[] = [];
	for (const entry of entries) {
		if (!entry.root.endsWith(`${sep}var${sep}agent-tmp`)) continue;
		const repo = dirname(dirname(entry.root));
		try {
			const repoStat = lstatSync(repo);
			const rootStat = lstatSync(entry.root);
			if (repoStat.isDirectory() && !repoStat.isSymbolicLink() && rootStat.isDirectory() && !rootStat.isSymbolicLink())
				roots.push(repo);
		} catch { /* a concurrently removed fleet repo is not a candidate */ }
	}
	return [...new Set(roots)];
}

/** Find stale Bun compile leftovers only at the root of known fleet repositories. */
export function inspectBunBuildFiles(entries: readonly ScratchRootEntry[], deps: InspectDeps): BunBuildVerdict[] {
	const now = deps.now ?? Date.now();
	const snapshot = deps.lsofSnapshot !== undefined ? deps.lsofSnapshot
		: takeLsofSnapshot(deps.run, deps.lsofTimeoutMs);
	const rows: BunBuildVerdict[] = [];
	for (const repo of bunBuildRepoRoots(entries)) {
		let names: string[];
		try { names = readdirSync(repo); } catch { continue; }
		for (const name of names) {
			if (!BUN_BUILD_NAME.test(name)) continue;
			const path = join(repo, name);
			let stat;
			try { stat = lstatSync(path); } catch { continue; }
			if (!stat.isFile() || stat.isSymbolicLink()) continue;
			if (stat.mtimeMs >= now - BUN_BUILD_MIN_AGE_MS)
				rows.push({ path, action: "KEEP", reason: "bun-build-young", sizeBytes: stat.size });
			else if (snapshot === null)
				rows.push({ path, action: "KEEP", reason: "bun-build-lsof-unavailable", sizeBytes: stat.size });
			else if (!snapshotClear(snapshot, path))
				rows.push({ path, action: "KEEP", reason: "bun-build-open-fd", sizeBytes: stat.size });
			else rows.push({ path, action: "REAP", reason: "bun-build-stale-no-open-fd", sizeBytes: stat.size });
		}
	}
	return rows;
}

function applyBunBuildFile(row: BunBuildVerdict, entries: readonly ScratchRootEntry[], deps: ApplyDeps): BunBuildVerdict {
	if (row.action !== "REAP") return row;
	const checked = inspectBunBuildFiles(entries, {
		...deps, now: deps.now, lsofSnapshot: takeLsofSnapshot(deps.run, deps.lsofTimeoutMs),
	}).find(candidate => candidate.path === row.path);
	if (checked === undefined || checked.action !== "REAP") return checked ?? { ...row, action: "KEEP", reason: "bun-build-disappeared" };
	try {
		(deps.remove ?? unlinkSync)(row.path);
		return { ...row, action: "REAP", reason: "bun-build-reaped" };
	} catch {
		return { ...row, action: "KEEP", reason: "bun-build-delete-failed" };
	}
}

export interface ScratchPlanVerdict extends ScratchVerdict {
	/** Present when sizeBytes is not measured; public JSON emits null, not a guessed count. */
	sizeStatus?: "UNKNOWN";
	sizeReason?: NonNullable<PreviewTree["unknown"]>;
}

export interface ScratchPlan {
	roots: string[];
	sessions: ScratchPlanVerdict[];
	/** PARTIAL means numeric totals are known-byte subtotals, not whole-tree sizes. */
	overall: "OK" | "PARTIAL";
	scanComplete: boolean;
	bunBuilds: BunBuildVerdict[];
	orphans: OrphanProcess[];
	orphanDecisions: ScratchOrphanDecision[];
	reapableBytes: number;
	/** Free-space delta across the run: the measured reclamation, null when statfs was unavailable. */
	measuredReclaimedBytes?: number | null;
	quarantinableBytes: number;
	totals: ScratchTotals;
	rootMetrics: ScratchRootMetric[];
	pressure: ScratchPressure;
	quarantineBuckets: QuarantineBucketReport;
	unownedActiveRule: string;
}


/**
 * REAP2 (ompkit-azpk): strip nested rows' bytes from ancestors so each byte
 * counts once. A parent session dir's dirSize sums its whole tree, but nested
 * session dirs (omp-kit-integrations-*) are plan rows themselves.
 */
export function dedupeNestedSizes(sessions: SizeObservedVerdict[]): ScratchVerdict[] {
	const sizes = new Map(sessions.map(verdict => [verdict.dir, verdict.sizeBytes] as const));
	return sessions.map(verdict => {
		let own = verdict.sizeBytes;
		let unknownBelow = false;
		for (const [dir, size] of sizes) {
			if (dir === verdict.dir || !dir.startsWith(verdict.dir + "/")) continue;
			own -= size;
			// A nested tree with an UNKNOWN size is still inside this one, so the parent's byte count is
			// a lower bound, not a measurement. Keep it out of the summed totals (SCRATCHBIGREAP1).
			if (sessions.some(row => row.dir === dir && row.sizeStatus === "UNKNOWN")) unknownBelow = true;
		}
		if (unknownBelow) return { ...verdict, sizeStatus: "UNKNOWN" as const, sizeReason: verdict.sizeReason ?? "nested-unknown" };
		return own === verdict.sizeBytes ? verdict : { ...verdict, sizeBytes: Math.max(0, own) };
	});
}

/** A degraded plan must not promise quarantine without complete scoped evidence. */
function checkScopedQuarantine(verdict: ScratchVerdict | null, deps: InspectDeps): ScratchVerdict | null {
	if (verdict?.action !== "QUARANTINE" || deps.lsofSnapshot !== null || deps.scopedLsof === undefined) return verdict;
	const clear = lsofClearDir(deps, verdict.dir);
	return clear === true ? verdict : clear === false
		? { ...verdict, action: "SKIP", reason: "owner-released-but-open-fds-present", cause: "open-fd" }
		: { ...verdict, action: "SKIP", reason: "lsof-evidence-unavailable" };
}

/** SCRATCHPLANBOUND1: turn one process-table census into the per-owner probe the plan uses.
 * When the table could not be read the caller's own probe decides; with no caller probe the answer is the
 * kitlib "unknown" (rc null), never "dead". Results are memoised on pid AND start, so a reused pid with a
 * different start re-probes. Exported so the three rules are testable without a plan fixture. */
export function censusProbe(
	tableReadable: boolean,
	caller: ((owner: Incarnation) => Probe) | undefined,
	ps: (pid: number) => { rc: number | null; timed_out: boolean; stdout: string },
): (owner: Incarnation) => Probe {
	const memo = new Map<string, Probe>();
	return owner => {
		const key = `${owner.pid}|${owner.start}`;
		const hit = memo.get(key);
		if (hit !== undefined) return hit;
		const value = !tableReadable && caller !== undefined ? caller(owner) : probeIncarnationSync(owner, { ps });
		memo.set(key, value);
		return value;
	};
}

export function planScratch(home: string, deps: InspectDeps, limits: ScratchPlanLimits = {}): ScratchPlan {
	const deadline = performance.now() + (limits.planMs ?? PLAN_MS);
	const stopped = () => performance.now() >= deadline;
	const run: ScratchRunner = (argv, opts) => {
		const remaining = deadline - performance.now();
		if (remaining < 1) return { code: null, stdout: "", stderr: "scratch plan deadline" };
		return deps.run(argv, { ...opts, timeoutMs: Math.min(remaining, opts?.timeoutMs ?? 30_000) });
	};
	const entries = resolveScratchRootEntries(home);
	const roots = entries.map(entry => entry.root);
	// SCRATCHSTARVE1: a root last visited 24 h ago, or recorded never, goes first so a wide early root cannot starve it.
	const planNow = deps.now ?? Date.now();
	const lastScans = fileReaperCursorStore(home).loadRoots?.() ?? {};
	const staleKey = (root: string): number => {
		const seen = lastScans[root];
		return seen === undefined ? Number.NEGATIVE_INFINITY : planNow - seen.at >= SCRATCH_REAPER_ROOT_STALE_MS ? seen.at : Number.POSITIVE_INFINITY;
	};
	const visitRoots = [...roots].sort((a, b) => staleKey(a) < staleKey(b) ? -1 : staleKey(a) > staleKey(b) ? 1 : 0);
	// SCRATCHPLANBOUND1: a stored cursor names the root the walk stopped in, so that root goes first and the
	// next run resumes after it. Without this the staleness reordering moves the cursor's root to the back
	// every run, the walk restarts, and the wide root is never reached.
	const store = fileReaperCursorStore(home);
	let cursor = store.load?.() ?? null;
	if (cursor !== null) {
		const cursorRoot = dirname(cursor);
		const at = visitRoots.indexOf(cursorRoot);
		if (at > 0) visitRoots.unshift(...visitRoots.splice(at, 1));
	}
	const scannedRoots = new Set<string>();
	const unreadableRoots = new Set<string>();
	const systemWorkDirs = resolveSystemWorkDirs({ ...deps, home });
	const sessions: ScratchPlanVerdict[] = [];
	const measure = (dir: string) => retryTimedPreview(budget => measurePreviewTree(dir, budget, limits.treeEntries ?? PLAN_TREE_ENTRIES, limits.measureRun ?? runSync),
		treeBudget, () => deadline - performance.now());
	let measuredPath: string | undefined;
	let measurement: PreviewTree | undefined;
	// SCRATCHPLANBOUND1: the per-dir tree walk is a python subprocess (~40-120 ms). Once the run is inside
	// its last tree budget, judging the dir matters more than its exact bytes: return an UNKNOWN preview
	// without spawning, which keeps the size ineligible for removal (the apply recheck reads it fresh).
	const treeBudget = { ms: (limits.treeMs ?? PLAN_TREE_MS) + previewStartupAllowanceMs(limits.measureRun ?? runSync) };
	const previewTree = (dir: string): PreviewTree => {
		if (measuredPath !== dir) {
			const measured: PreviewTree = deadline - performance.now() < treeBudget.ms
				? { sizeBytes: 0, newestMtimeMs: null, nested: [], unknown: "deadline" }
				: measure(dir);
			measurement = measured;
			measuredPath = dir;
			return measured;
		}
		return measurement!;
	};
	let lsofFailure: string | undefined;
	const snapshot = takeLsofPipeSnapshot(run, deps.lsofTimeoutMs, reason => { lsofFailure = reason; });
	let rootUnreadable = false;
	const readRoot = (root: string): string[] => {
		try { return readdirSync(root); } catch (error) {
			rootUnreadable = true;
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") unreadableRoots.add(root);
			return [];
		}
	};
	// Match immediate nested work candidates in the name stream, before any preview
	// lookup. The bounded tree walk still decides which nested directories to visit.
	const rootNames = new Map<string, string[]>();
	const scope = snapshot === null ? new Set(systemWorkDirs) : undefined;
	if (scope !== undefined) for (const root of visitRoots) {
		if (stopped()) break;
		const names = readRoot(root);
		rootNames.set(root, names);
		for (const name of names) {
			if (stopped()) break;
			scope.add(join(root, name));
		}
	}
	const scoped = scope === undefined ? undefined : bulkScopedLsof(run,
		Date.now() + (deadline - performance.now()), scope, undefined, scope, path => {
			if (!isNestedWorkDir(path, path.lastIndexOf("/") + 1)) return false;
			const parent = dirname(path);
			return scope.has(parent) && basename(parent) !== QUARANTINE_LOCAL_DIR && rootNames.has(dirname(parent));
		});
	const starts = scoped === undefined || stopped() ? undefined : scopedOrphanStarts(run);
	const leases = new Map<string, boolean | null>();
	const deferred: number[] = [];
	const leaseVeto = (owner: ScratchOwner | null): string | null => {
		const session = owner?.creatorSession ?? owner?.session;
		const live = session == null ? undefined : leases.get(session);
		return live === false ? null : live === true ? "owner-seat-alive" : "owner-seat-liveness-unproven";
	};
	// SCRATCHPLANBOUND1: one process-table census per run, not one `ps` per dir. A wide root carries hundreds
	// of owner incidences; probing each with its own process listing was the remaining per-dir cost. Read the
	// whole table once, then answer each probe from it (a pid the table does not list is dead, per the kitlib
	// rule; an unreadable table keeps the caller's own probe and, absent that, reports unknown).
	const psTable = (() => {
		try {
			const out = run(["ps", "-axo", "pid=,stat=,lstart="], { timeoutMs: 10_000 });
			const map = new Map<number, { stat: string; start: string }>();
			if (out.code !== 0 || out.timedOut || out.truncated) return { ok: false as const, map };
			for (const line of out.stdout.split("\n")) {
				const fields = line.trim().split(/\s+/);
				if (fields.length < 7) continue;
				const pid = Number(fields[0]);
				if (!Number.isSafeInteger(pid) || pid <= 0) continue;
				map.set(pid, { stat: fields[1]!, start: fields.slice(2).join(" ") });
			}
			return { ok: true as const, map };
		} catch {
			return { ok: false as const, map: new Map<number, { stat: string; start: string }>() };
		}
	})();
	const psRead = (pid: number): { rc: number | null; timed_out: boolean; stdout: string } => {
		if (!psTable.ok) return { rc: null, timed_out: false, stdout: "" };
		const row = psTable.map.get(pid);
		return row === undefined ? { rc: 1, timed_out: false, stdout: "" }
			: { rc: 0, timed_out: false, stdout: `${row.stat} ${row.start}\n` };
	};
	const probeOnce = censusProbe(psTable.ok, deps.liveness.probe, psRead);
	const snapDeps: InspectDeps = { ...deps, home, run, previewTree, lsofSnapshot: snapshot,
		...(scoped === undefined ? {} : { scopedLsof: scoped.scan }),
		bootMs: deps.bootMs ?? systemBootMs(run), checkoutNameCache: deps.checkoutNameCache ?? new Map(),
		liveness: { ...deps.liveness, probe: probeOnce, seatLive: (agent, session) => {
			const cached = leases.get(session);
			if (cached !== undefined) return cached;
			const remaining = deadline - performance.now();
			const state = remaining < 1 ? null
				: deps.liveness.seatLive?.(agent, session, { snapshot, timeoutMs: Math.min(remaining, 10_000) }) ?? null;
			leases.set(session, state);
			return state;
		} } };
	const record = (candidate: ScratchVerdict | null) => {
		let verdict: ScratchPlanVerdict | null = checkScopedQuarantine(candidate, snapDeps);
		if (verdict === null) return;
		if (lsofFailure !== undefined && verdict.reason.endsWith("lsof-evidence-unavailable"))
			verdict = { ...verdict, detail: lsofFailure };
		const removal = verdict.action === "REAP" || verdict.action === "QUARANTINE" || verdict.action === "DELETE";
		const sizeIssue = measuredPath === verdict.dir ? measurement?.unknown : removal ? "unreadable-or-changed" : undefined;
		if (sizeIssue !== undefined) {
			// SCRATCHBIGREAP1: size is an observation, never the licence to remove. A proven dead owner
			// with a clear open-file recheck keeps its removal verdict when the preview budget ran out;
			// only the byte estimate becomes UNKNOWN and drops out of the summed totals. The installed
			// apply path re-inspects owner liveness and open files immediately before it deletes, so an
			// unmeasured tree is not an unverified one. Actions whose eligibility depended on a size
			// (quarantine TTL and delete expiry) still need it measured.
			const sizeGated = verdict.action !== "REAP";
			verdict = { ...verdict, sizeStatus: "UNKNOWN", sizeReason: sizeIssue,
				...(sizeGated ? { action: "SKIP" as const, reason: "scratch-plan-size-unknown" } : {}) };
		}
		const index = sessions.push(verdict) - 1;
		// Do not stream provisional removals whose eligibility depends on whether the finished plan is partial.
		// A deferred removal is provisional by definition: an UNKNOWN size will not make it removable, but its
		// lease verdict is only final once the whole plan is known (SCRATCHBIGREAP1).
		if ((removal || verdict.action === "REAP") && leaseVeto(verdict.owner) !== null) deferred.push(index);
		else deps.onProgress?.(verdict);
	};
	const visit = (dir: string, root: string, nameRequired = true) => {
		const verdict = inspectOne(dir, root, snapDeps, nameRequired);
		if (scoped !== undefined && starts?.size && verdict?.action === "LIVE" && verdict.owner &&
			hasProcessIdentity(verdict.owner) && dirname(dir) === root) scoped.scan(dir);
		record(verdict);
	};
	// SCRATCHPLANBOUND1: every discovered directory gets a row, and the position inside the root walk is
	// carried across runs. A run that exhausts its entry budget or deadline marks the rest UNVISITED (a SKIP
	// that can never be applied) instead of dropping them; the next run resumes after the stored cursor and
	// clears it only when the walk finishes. So judged reaches the on-disk count over runs, and
	// scanComplete is true only on the pass that actually consumed every root.
	const budget = limits.entryBudget ?? SCRATCH_REAPER_ENTRY_BUDGET;
	let started = 0;
	let unvisited = 0;
	const rootCursor = new Map<string, string>();
	const noteUnvisited = (dir: string, root: string): void => {
		unvisited++;
		const row: ScratchPlanVerdict = { dir, action: "SKIP", reason: "scratch-plan-unvisited", owner: null, sizeBytes: 0,
			sizeStatus: "UNKNOWN", sizeReason: "entry-limit" };
		sessions.push(row);
	};
	const cursorRoot = cursor === null ? null : dirname(cursor);
	for (const root of visitRoots) {
		const names = (rootNames.get(root) ?? readRoot(root)).filter(name => name !== QUARANTINE_LOCAL_DIR).sort();
		if (!unreadableRoots.has(root) && names.length === 0) scannedRoots.add(root);
		// Resume by ORDER, not by finding the stored path: the previous run's apply step can delete the
		// cursor dir (dead owner), and a missing name used to mean "start over", re-judging the head of a
		// wide root on every run forever. Sorted names make "after the cursor's name" well-defined even when
		// that name is gone; -1 means every remaining name sorts before it, i.e. nothing is left.
		// The stored position can be an immediate name or a nested child (a child path is deeper than the
		// root). Resume by ORDER in both cases: a deleted position must not restart the walk, and a parent
		// cut off mid-children resumes inside that parent's child sequence instead of re-judging the same
		// first children forever (Amber's budget=3 reproduction, Board 113518).
		// A stored position can be a child path, so its dirname is not the root: match by prefix.
		// Per-root cursors: each root keeps its own resume point, so a root walked second on one run is not
		// pushed back to the head when the staleness order rotates (SCRATCHPLANROOTS1). The single global
		// cursor still belongs to whichever root it names; take the later of the two so an apply-path save
		// is never regressed by a stale per-root entry.
		const globalForRoot = cursor !== null && cursor.startsWith(root + "/") ? cursor : null;
		const storedForRoot = lastScans[root]?.cursor ?? null;
		const stored = globalForRoot === null ? storedForRoot
			: storedForRoot === null ? globalForRoot : (globalForRoot > storedForRoot ? globalForRoot : storedForRoot);
		const position = stored === null ? null : stored.slice(root.length + 1);
		const parts = position === null ? [] : position.split("/");
		const positionParent = parts[0];
		// Only a position with a separator is inside a child list. A bare name means "resume after it"; a
		// trailing slash (`<parent>/`) names the child list from the start, because the parent was judged but
		// the budget ran out before its first child.
		const positionChild = parts.length > 1 ? parts.slice(1).join("/") : null;
		const afterName = (list: readonly string[], name: string | null): number => {
			if (name === null) return 0;
			const after = list.findIndex(entry => entry > name);
			if (after >= 0) return after;
			return list[list.length - 1] !== undefined && list[list.length - 1]! <= name ? list.length : 0;
		};
		// Inside a parent, resume AT that parent so its children can be re-measured and skipped by name; the
		// parent itself is judged again, which is the price of reading its child list. A parent that no
		// longer exists falls back to name order.
		const insideParent = positionChild !== null && positionParent !== undefined && names.includes(positionParent)
			? names.indexOf(positionParent) : -1;
		const from = insideParent >= 0 ? insideParent : afterName(names, positionParent ?? null);
		for (const name of names.slice(from)) {
			const dir = join(root, name);
			// Re-reading a parent whose children are pending is a peek, not new work: it consumes no budget
			// and is allowed after the budget is spent, or a budget of 1 could never get past the parent.
			const peek = name === positionParent && positionChild !== null && started >= budget;
			if (unvisited > 0 || stopped() || (!peek && started >= budget)) { noteUnvisited(dir, root); continue; }
			if (!peek) started++;
			// The parent we are resuming inside is judged (and measured) again; its children start after the
			// stored child name, so the sequence advances even when the budget is smaller than the children.
			const resumeChild = name === positionParent ? positionChild : null;
			cursor = dir;
			rootCursor.set(root, dir);
			visit(dir, root);
			scannedRoots.add(root);
			// The same stream finds immediate nested work dirs; no second scan of wide session dirs.
			if (measuredPath === dir) {
				const children = [...(measurement?.nested ?? [])].sort();
				// A dir with nested work dirs is a container: the budget belongs to the children, not the
				// container. Without this refund a budget of 1 spends itself on the parent and its children
				// can never be judged (the reviewer's budget-1 reproduction).
				if (children.length > 0) started--;
				const childFrom = resumeChild === null ? 0 : afterName(children, resumeChild);
				let cutOff = false;
				for (const child of children.slice(childFrom)) {
					const childDir = join(dir, child);
					if (unvisited > 0 || stopped() || started >= budget) { cutOff = true; noteUnvisited(childDir, root); continue; }
					started++;
					cursor = childDir;
					rootCursor.set(root, childDir);
					visit(childDir, root, false);
				}
				// Cut off before any child was judged: store the parent with a trailing slash, so the next
				// pass peeks it and starts the child list. Cut off after some children: the cursor is the
				// last judged child and the next pass resumes after it. Both positions must be stored for
				// the root too, or the per-root cursor resumes after the parent and skips its children.
				if (cutOff && cursor === dir) {
					cursor = `${dir}/`;
					rootCursor.set(root, cursor);
				}
			}
		}
	}
	for (const dir of systemWorkDirs) {
		if (stopped()) break;
		record(inspectSystemWorkDir(dir, snapDeps));
		scannedRoots.add(dirname(dir));
	}
	const allRoots = [...new Set([...roots, ...systemWorkDirs.map(dirname)])];
	const orphanCandidates = stopped() ? [] : scoped === undefined || starts === undefined
		? scratchOrphanDecisions(home, snapDeps)
		: scratchOrphanDecisions(home, { ...snapDeps, scopedLsof: scoped.probe }, { ...scoped, starts });
	const bunBuildCandidates = stopped() ? [] : inspectBunBuildFiles(entries, snapDeps);
	const buckets = quarantineBuckets(home, deps.now ?? Date.now(), undefined, new Set(), { roots, measure, stopped });
	// A run that ran out of time before the post-walk phases (orphans, bun builds, quarantine buckets) cannot
	// call the census complete, even when every root name was consumed.
	const scanComplete = unvisited === 0 && !rootUnreadable && !stopped();
	// Persist the resume point: the next run starts after the last dir this one inspected, and a finished
	// walk clears it. The roots map keeps the per-root staleness ordering the starve fix already uses.
	try {
		store.save?.(scanComplete ? null : cursor);
		const seen = { ...(store.loadRoots?.() ?? {}) };
		// A completed census clears every position: the next run is a fresh census with a full row set, not
		// a walk that resumes after the last name and reports nothing.
		if (scanComplete) for (const root of Object.keys(seen)) seen[root] = { at: planNow, cursor: null };
		for (const root of scanComplete ? [] : scannedRoots) {
			// Only a root this pass actually advanced changes its position: a root the budget never reached
			// keeps its stored point, and a finished root keeps its last name so the next pass resumes after
			// it instead of re-judging the head.
			if (rootCursor.has(root)) seen[root] = { at: planNow, cursor: rootCursor.get(root)! };
			else if (seen[root] === undefined) seen[root] = { at: planNow, cursor: null };
		}
		store.saveRoots?.(seen);
	} catch {
		/* Best effort: a cursor that cannot be written only costs a re-scan. */
	}
	const partial = !scanComplete || !buckets.readable || (buckets.unknownSizeEntries ?? 0) > 0
		|| sessions.some(row => row.sizeStatus === "UNKNOWN")
		|| deferred.some(index => {
			const owner = sessions[index]!.owner;
			const session = owner?.creatorSession ?? owner?.session;
			return session != null && leases.get(session) !== false;
		});
	for (const index of deferred) {
		const row = sessions[index]!;
		const reason = partial ? leaseVeto(row.owner) : null;
		if (reason !== null) sessions[index] = { ...row, action: "SKIP", reason };
		deps.onProgress?.(sessions[index]!);
	}
	const sized = dedupeNestedSizes(sessions);
	const totals = summarizeScratch(sized, allRoots);
	const rootMetrics = scratchRootMetrics(allRoots, totals.sizeByRoot, deps.statfs, rootSourceMap(entries, systemWorkDirs),
		new Set(allRoots.filter(root => !scannedRoots.has(root))));
	// These discoveries have no directory size and lease pair that can authorize an action in a partial preview.
	const bunBuilds = partial ? bunBuildCandidates.map(row => row.action === "REAP"
		? { ...row, action: "SKIP" as const, reason: "owner-seat-liveness-unproven" } : row) : bunBuildCandidates;
	const orphanDecisions: ScratchOrphanDecision[] = partial ? orphanCandidates.map(({ proof, ...row }) => proof === undefined
		? row : { ...row, status: "preserved" as const, reason: "scratch-plan-partial" }) : orphanCandidates;
	const orphans = orphanDecisions.flatMap(row => row.proof === undefined ? [] : [row.proof]);
	return { roots: allRoots, sessions: sized, bunBuilds, orphans, orphanDecisions, totals, rootMetrics,
		overall: partial ? "PARTIAL" : "OK", scanComplete,
		pressure: pressureForRoots(rootMetrics), quarantineBuckets: buckets,
		unownedActiveRule: UNOWNED_ACTIVE_RULE,
		reapableBytes: sized.filter(v => v.action === "REAP").reduce((n, v) => n + v.sizeBytes, 0)
			+ bunBuilds.filter(v => v.action === "REAP").reduce((n, v) => n + v.sizeBytes, 0),
		quarantinableBytes: sized.filter(v => v.action === "QUARANTINE").reduce((n, v) => n + v.sizeBytes, 0) };
}

export interface ScratchRunReceipt {
	started_at: string;
	finished_at: string;
	free_pct_before: number | null;
	free_pct_after: number | null;
	/** Volume free bytes before and after the run; the delta is the measured reclamation. */
	free_bytes_before?: number | null;
	free_bytes_after?: number | null;
	measured_reclaimed_bytes?: number | null;
	reaped_gb: number;
	quarantined_gb: number;
	deleted_gb: number;
	failed_count: number;
	failed_gb: number;
	refused_count: number;
	refused_gb: number;
	/** Per-incarnation terminal/preserved evidence, alongside the existing byte/count totals. */
	orphan_processes: ScratchOrphanResult[];
	/** Every failed entry with its reason (capped at 1000, see failuresTruncated); the counts above stay authoritative. */
	failures: { dir: string; reason: string; action: string; sizeBytes: number; error?: string }[];
	failuresTruncated: boolean;
	/** Why the system-wide lsof snapshot returned null this run (first occurrence: rc and the first 160 bytes of lsof's output), else null. */
	lsof_snapshot_failure: string | null;
	/** SCRATCHPARTIAL1: scratch roots whose readdir failed this run, so a partial sweep names what it could not judge. */
	unreadable_roots: string[];
	/** REAPEREPERM1: the subset of unreadable_roots the OS denied outright (EACCES/EPERM): inspection UNKNOWN, not a failed run. */
	os_denied_roots?: string[];
}

export type ScratchGapClass = "never-released" | "pid-keyed-owner-never-released" | "released-unbinned" | "unowned" | "mismatched-owner";

/** One reclaimed dir that its owner failed to bin, with the seat that left it and the guard that should have stopped it (ompkit-774u.15 D). */
export interface ScratchGap { dir: string; label: string; agent: string | null; session: string | null; role: string; bin: ScratchBin | "unbinned";
	class: ScratchGapClass; reason: string; action: "REAP" | "QUARANTINE"; bytes: number; age_s: number | null; guard: string;
	/** Whether the dir exceeded its declared budget at reclaim time (null budget means unbounded, never over). */
	overBudget: boolean }

export interface ScratchGapReport { rows: ScratchGap[]; by_agent: Record<string, number>; by_class: Record<string, { count: number; bytes: number; guard: string }> }

export interface ScratchApplyResult extends Omit<ScratchPlan, "overall"> {
	/** SCRATCHPARTIAL1: PARTIAL when a scratch root could not be read, so a partial sweep never reports OK. */
	overall: "OK" | "PARTIAL";
	/** TICKSCANREC1: this run judged every row of its planned slice and acted on every judged row inside its
	 * deadline, with no root unreadable for a reason other than an OS denial (REAPEREPERM1 keeps that UNKNOWN). */
	scanComplete: boolean;
	applied: ScratchVerdict[];
	killed: ScratchOrphanResult[];
	expired: ScratchVerdict[];
	receipt: ScratchRunReceipt;
	gapReport: ScratchGapReport;
	/** NFSPROBE1: network mounts whose probe timed out; their roots were not scanned this run. Absent when probing was off. */
	blockedMounts?: BlockedMount[];
}

const NO_GUARD = "NO GUARD: file one";
/** The bead whose guard stops each class; null when no guard exists yet, which the report says in words. */
const GAP_GUARDS: Record<ScratchGapClass, string | null> = {
	"never-released": "ompkit-774u.15",
	"pid-keyed-owner-never-released": "ompkit-774u.9.3",
	"released-unbinned": "ompkit-774u.15",
	unowned: null,
	"mismatched-owner": null,
};

/** The chief seat's agent name from the fleet-watch seat map; null when the map is absent or names none. */
function chiefAgent(home: string): string | null {
	try {
		const config: unknown = JSON.parse(readFileSync(fleetWatchConfigPath(home), "utf8"));
		if (typeof config !== "object" || config === null || !("chief" in config)) return null;
		const chief = config.chief;
		if (typeof chief !== "object" || chief === null || !("agent" in chief)) return null;
		return typeof chief.agent === "string" && AGENT_PATTERN.test(chief.agent) ? chief.agent : null;
	} catch {
		return null;
	}
}

/**
 * What each reclaimed dir says about the systems that let it die unbinned. A dir the owner released into a bin is not a
 * gap. Role comes from the seat map (the chief seat) and is UNKNOWN otherwise; it is never guessed.
 */
export function scratchGapReport(applied: readonly ScratchVerdict[], now: number, home: string): ScratchGapReport {
	const chief = chiefAgent(home);
	const rows: ScratchGap[] = [];
	for (const verdict of applied) {
		if (verdict.action !== "REAP" && verdict.action !== "QUARANTINE") continue;
		const owner = verdict.owner;
		let cls: ScratchGapClass;
		let bin: ScratchBin | "unbinned" = owner?.bin ?? "unbinned";
		if (verdict.reason.startsWith("owner-released")) {
			if (readReleaseRecord(verdict.dir)?.bin) continue;
			bin = "unbinned";
			cls = "released-unbinned";
		} else if (verdict.action === "REAP") {
			cls = owner === null ? "unowned" : owner.agent === null ? "pid-keyed-owner-never-released" : "never-released";
		} else {
			cls = verdict.reason.includes("mismatched-owner") ? "mismatched-owner" : "unowned";
		}
		const created = owner === null ? Number.NaN : Date.parse(owner.createdAt);
		const entry = basename(verdict.dir);
		const original = quarantineTimeOf(entry) === null ? entry : entry.slice(0, entry.lastIndexOf(".q-"));
		rows.push({ dir: verdict.dir, label: owner?.label ?? original, agent: owner?.agent ?? null, session: owner?.session ?? null,
			role: owner?.agent != null && owner.agent === chief ? "chief" : "UNKNOWN", bin, class: cls, reason: verdict.reason,
			action: verdict.action, bytes: verdict.sizeBytes, age_s: Number.isFinite(created) ? Math.max(0, Math.round((now - created) / 1000)) : null,
			guard: GAP_GUARDS[cls] ?? NO_GUARD, overBudget: owner?.budget != null && verdict.sizeBytes > owner.budget });
	}
	const by_agent: Record<string, number> = {};
	const by_class: ScratchGapReport["by_class"] = {};
	for (const row of rows) {
		by_agent[row.agent ?? "UNKNOWN"] = (by_agent[row.agent ?? "UNKNOWN"] ?? 0) + 1;
		const entry = by_class[row.class] ?? { count: 0, bytes: 0, guard: row.guard };
		entry.count++;
		entry.bytes += row.bytes;
		by_class[row.class] = entry;
	}
	return { rows, by_agent, by_class };
}

const MAX_GAP_FILE_DIRS = 15;
const MAX_REAP_LOG_READ_BYTES = 200 * 1024;

/** Dirs already filed to a guard bead by earlier runs (ompkit-774u.15 AC3): only new dirs are filed again. */
export function filedGapDirs(home: string, bead: string): string[] {
	let text: string;
	try {
		const stat = lstatSync(reapLogPath(home));
		if (!stat.isFile() || stat.size > 8 * MAX_REAP_LOG_READ_BYTES) return [];
		text = readFileSync(reapLogPath(home), "utf8").slice(-MAX_REAP_LOG_READ_BYTES);
	} catch {
		return [];
	}
	const filed: string[] = [];
	for (const line of text.split("\n")) {
		if (!line.includes('"event":"gap_filed"')) continue;
		try {
			const row = JSON.parse(line) as { bead?: unknown; dirs?: unknown };
			if (row.bead !== bead || !Array.isArray(row.dirs)) continue;
			for (const dir of row.dirs) if (typeof dir === "string") filed.push(dir);
		} catch { /* a partial last line is skipped */ }
	}
	return filed;
}

export interface GapFileRow { bead: string; class: ScratchGapClass; status: "filed" | "up-to-date" | "failed"; dirs: string[]; reason?: string }

export interface FileGapsOpts { actor: string; db?: string; run: ScratchRunner; now?: number }

function gapComment(bead: string, cls: ScratchGapClass, rows: ScratchGapRow[], at: string): string {
	const listed = rows.slice(0, MAX_GAP_FILE_DIRS).map(row =>
		`- ${row.dir} (${row.label}, agent ${row.agent ?? "UNKNOWN"}, role ${row.role}, ${row.action}, ${row.bytes} B)`);
	const more = rows.length > listed.length ? `\n- ... and ${rows.length - listed.length} more` : "";
	return `SCRATCH GAP (omp-kit scratch apply, ${at}): ${rows.length} reclaimed dir(s) in class ${cls} whose guard is ${bead}.\n`
		+ `${listed.join("\n")}${more}\n`
		+ `Each dir's owner ended without binning it. Release scratch when its work ends: \`omp-kit scratch release DIR --bin throwaway|evidence|promote [--ref ...]\`. Filed automatically; only dirs not filed before are listed.`;
}

type ScratchGapRow = Pick<ScratchGap, "dir" | "label" | "agent" | "role" | "action" | "bytes">;

/**
 * File each guarded gap class to its owning bead (ompkit-774u.15 AC3): one `br comments add` per bead with the dirs
 * no earlier run filed, then a `gap_filed` row in the reap log so the next run files only the delta. Classes with
 * no guard are never auto-filed; they come back as unfiled for the operator. A br failure is reported, never fatal.
 */
export function fileGapReports(home: string, report: ScratchGapReport, opts: FileGapsOpts):
	{ filed: GapFileRow[]; unfiled: { class: ScratchGapClass; count: number; example: string }[] } {
	const at = new Date(opts.now ?? Date.now()).toISOString();
	const filed: GapFileRow[] = [];
	const unfiled: { class: ScratchGapClass; count: number; example: string }[] = [];
	const byGuard: Record<string, ScratchGap[]> = {};
	for (const row of report.rows) {
		if (row.guard === NO_GUARD) {
			const entry = unfiled.find(item => item.class === row.class) ?? { class: row.class, count: 0, example: row.dir };
			entry.count++;
			if (!unfiled.includes(entry)) unfiled.push(entry);
			continue;
		}
		(byGuard[row.guard] ??= []).push(row);
	}
	for (const [bead, rows] of Object.entries(byGuard)) {
		const cls = rows[0]!.class;
		const already = new Set(filedGapDirs(home, bead));
		const fresh = rows.filter(row => !already.has(row.dir));
		if (fresh.length === 0) {
			filed.push({ bead, class: cls, status: "up-to-date", dirs: [] });
			continue;
		}
		const args = ["comments", "add", bead, "-m", gapComment(bead, cls, fresh, at), "--actor", opts.actor, ...(opts.db ? ["--db", opts.db] : [])];
		let result: ScratchRunResult;
		try {
			result = opts.run(["br", ...args], { timeoutMs: 30_000 });
		} catch (error) {
			filed.push({ bead, class: cls, status: "failed", dirs: fresh.map(row => row.dir), reason: error instanceof Error ? error.message : String(error) });
			continue;
		}
		if (result.code !== 0) {
			filed.push({ bead, class: cls, status: "failed", dirs: fresh.map(row => row.dir), reason: `br exited ${result.code}: ${result.stderr.slice(0, 200)}` });
			continue;
		}
		appendLog(home, { event: "gap_filed", dir: bead, at, bead, dirs: fresh.map(row => row.dir) });
		filed.push({ bead, class: cls, status: "filed", dirs: fresh.map(row => row.dir) });
	}
	return { filed, unfiled };
}

/** NFSPROBE1 (ompkit-bdu5b, ompkit-1ra0d.255): deadline of one network-mount probe. */
export const NETWORK_PROBE_TIMEOUT_MS = 8000;

export interface BlockedMount { mount: string; probe: string; ms: number; reason: string }

let blockedMountPrefixes: readonly string[] = [];
/** NFSPROBE1: true for a path on a mount this run found blocked; root discovery must not realpath, open or list it. */
function underBlockedMount(path: string): boolean {
	return blockedMountPrefixes.some(mount => path === mount || path.startsWith(`${mount}/`));
}

/**
 * A process launched by launchd cannot open() anything on the user's ovnfs NFS mount (`/Users/josh/checkouts`, hard,intr): stat answers
 * from cache, every open or readdir blocks until a signal (measured 2026-11-21 with `ls -A`, `head`, `cat`, python and bun in a LaunchAgent,
 * whatever the job's ProcessType, Nice, LowPriorityIO or SessionCreate; the same calls answer in 50 ms from an interactive shell). The
 * scheduled reaper's worker therefore sat in realpath/openat on the first checkout root until its 30 minute cap on every run, with no
 * progress message, which is why the receipt said `interruptedAction: null` and the census size never mattered. One bounded `ls -A` of each
 * network mount point tells a blocked mount from a readable one, before any root is touched; roots under a blocked one are not discovered.
 * An answer of any kind, even an error, means the mount is readable enough to scan: the per-root checks already handle EACCES and ENOENT.
 */
export function findBlockedNetworkMounts(run: ScratchRunner, timeoutMs: number = NETWORK_PROBE_TIMEOUT_MS, probe: (mount: string) => { args: readonly string[]; env?: Record<string, string> } = mount => ({ args: ["ls", "-A", mount] })): BlockedMount[] {
	let mounts: string[];
	try {
		const listed = run(["mount"], { timeoutMs: 10_000 });
		if (listed.code !== 0) return [];
		mounts = parseProbeMounts(listed.stdout);
	} catch {
		return [];
	}
	const blocked: BlockedMount[] = [];
	for (const mount of [...new Set(mounts)]) {
		const started = Date.now();
		let answered = false;
		const command = probe(mount);
		try {
			answered = run(command.args, { timeoutMs, ...(command.env === undefined ? {} : { env: command.env }) }).code !== null;
		} catch {
			answered = false;
		}
		if (!answered) blocked.push({ mount, probe: command.args.join(" "), ms: Date.now() - started, reason: `the probe returned nothing within ${timeoutMs} ms: an open on this mount blocks for this process` });
	}
	return blocked;
}

/**
 * TCCPROMPT1: the probe command shared by the reaper and `doctor --scope access`: this same binary opens one path and exits (a platform
 * binary such as ls is denied a removable volume at once while the kit's binary blocks, and a macOS consent prompt names the binary that
 * asked, so only the kit's own identity proves what the kit can open). It takes no lock and writes no state; the
 * `service run scratch-reaper` entry reads OMP_KIT_SCRATCH_PROBE before anything else.
 */
export function selfOpenProbe(path: string): { args: string[]; env: Record<string, string> } {
	const cli = join(import.meta.dir, "cli.ts");
	return { args: [process.execPath, ...(import.meta.path.startsWith("/$bunfs/") ? [] : [cli]), "service", "run", "scratch-reaper", "--json"], env: { OMP_KIT_SCRATCH_PROBE: path } };
}

export function applyScratch(home: string, deps: ApplyDeps): ScratchApplyResult {
	const blockedMounts = deps.probeNetworkMounts === true ? findBlockedNetworkMounts(deps.run, deps.networkProbeTimeoutMs, deps.mountProbe) : [];
	blockedMountPrefixes = blockedMounts.map(blocked => blocked.mount);
	try {
		const result = applyScratchInner(home, deps);
		return deps.probeNetworkMounts === true ? { ...result, blockedMounts } : result;
	} finally {
		blockedMountPrefixes = [];
	}
}

function applyScratchInner(home: string, deps: ApplyDeps): ScratchApplyResult {
	const now = deps.now ?? Date.now();
	const startedAt = new Date(now).toISOString();
	// One capture, two views: the percent and the byte count must describe the same instant, or the
	// delta the receipt reports is measured between two different states.
	const statsAtStart = (() => {
		try { return deps.statfs ? deps.statfs(home) : statfsSync(home); } catch { return null; }
	})();
	const freePctBefore = statsAtStart === null || !Number.isFinite(statsAtStart.blocks) ||
		statsAtStart.blocks <= 0 || statsAtStart.bavail < 0 ? null
		: Math.min(100, statsAtStart.bavail / statsAtStart.blocks * 100);
	const freeBytesBefore = statsAtStart === null || !Number.isFinite(statsAtStart.bavail) ? null
		: Math.max(0, statsAtStart.bavail * 4096);
	// QEXPIREFIRST1: expired quarantine is deleted before the plan scans every root. The reaper's worker hit its
	// deadline mid-scan on every run since 2026-11-04, so expiry (last in the sequence) never ran and the
	// quarantine grew to 21 GB. Entries quarantined by this run are not yet expired, so the order is otherwise free.
	const lsofProbeBudget = makeLsofProbeBudget(deps.deadlineMs);
	const expired = applyQuarantineExpiry(home, { ...deps, lsofProbeBudget });
	const entries = resolveScratchRootEntries(home, "retirement");
	const roots = entries.map(entry => entry.root);
	const systemWorkDirs = resolveSystemWorkDirs({ ...deps, home });
	const allRoots = [...new Set([...roots, ...systemWorkDirs.map(dirname)])];
	// REAPTIMEOUT1: enumerate cheaply (readdir only), then scan a sorted slice. The slice bounds both
	// the inspect walks and the apply rechecks, so a run fits inside its cap; the cursor carries the
	// scan position to the next run. Safety verdicts are unchanged: only the covered subset differs.
	// SCRATCHPARTIAL1: a root whose readdir fails is named rather than skipped silently, so a partial sweep
	// cannot report OK with zero rows while a dead directory on a readable root is left unreaped.
	const unreadableRoots = new Set<string>();
	// REAPEREPERM1 (ompkit-a5whw): a root the OS denies (EACCES/EPERM, e.g. a removable volume launchd cannot read)
	// is inspection UNKNOWN: nothing there was created, moved or deleted, and no rerun succeeds while the OS denies
	// it. It stays named in unreadable_roots and counted in unknown; the census does not fail the run for it.
	const osDeniedRoots = new Set<string>();
	const candidates: { dir: string; root: string; nameRequired: boolean }[] = [];
	for (const root of roots) {
		eachSessionDir(root,
			dir => { if (!(basename(dir) === QUARANTINE_LOCAL_DIR && dirname(dir) === root)) candidates.push({ dir, root, nameRequired: true }); },
			dir => { if (!(basename(dir) === QUARANTINE_LOCAL_DIR && dirname(dir) === root)) candidates.push({ dir, root, nameRequired: false }); },
			error => {
				if (error.code === "ENOENT") return;
				unreadableRoots.add(root);
				if (error.code === "EACCES" || error.code === "EPERM") osDeniedRoots.add(root);
			});
	}
	for (const dir of systemWorkDirs) candidates.push({ dir, root: dirname(dir), nameRequired: false });
	candidates.sort((a, b) => (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0));
	const store = deps.cursorStore === null ? null : (deps.cursorStore ?? fileReaperCursorStore(home));
	const cursor = store?.load() ?? null;
	const rootScans = store?.loadRoots?.() ?? {};
	const budget = deps.entryBudget ?? candidates.length;
	// SCRATCHSTARVE1: a root last visited 24 h ago goes first, resuming at its own cursor, so a root the sorted
	// cursor keeps failing to reach is still visited. Roots with no record wait for the cursor to arrive.
	let priorityRoot: string | undefined;
	for (const root of new Set(candidates.map(row => row.root))) {
		const seen = rootScans[root];
		if (seen === undefined || now - seen.at < SCRATCH_REAPER_ROOT_STALE_MS) continue;
		if (priorityRoot === undefined || seen.at < rootScans[priorityRoot]!.at) priorityRoot = root;
	}
	const pool = priorityRoot === undefined ? candidates : candidates.filter(row => row.root === priorityRoot);
	const poolCursor = priorityRoot === undefined ? cursor : rootScans[priorityRoot]!.cursor;
	// SCRATCHPARTIAL1: the cursor is honoured even when a root is unreadable. Forcing the walk back to 0 pinned a
	// persistently unreadable root to the first entryBudget rows forever, starving the rest of the pool - a worse
	// version of the bug. The partial status is reported instead; the cursor contract is untouched.
	const start = poolCursor === null ? 0 : pool.findIndex(row => row.dir > poolCursor);
	const slice = (start < 0 ? [] : pool.slice(start, start + Math.max(0, budget)));
	const pastDeadline = (): boolean => deps.deadlineMs !== undefined && Date.now() >= deps.deadlineMs;
	// SCRATCHSTARVE1: judging spends at most half of what is left; acting on what it judged has its own lsof budget.
	// One clock for both let a slow judging pass leave nothing to act with: the run judged entries and moved none.
	const judgeEnd = deps.deadlineMs === undefined ? undefined
		: Date.now() + Math.max(0, deps.deadlineMs - Date.now()) * SCRATCH_REAPER_JUDGE_SHARE;
	const judgeBudget = makeLsofProbeBudget(judgeEnd);
	let actBudgetOnce: LsofProbeBudget | undefined;
	const actBudget = (): LsofProbeBudget => actBudgetOnce ??= makeLsofProbeBudget(deps.deadlineMs);
	const refreshMs = deps.snapshotRefreshMs ?? SCRATCH_REAPER_SNAPSHOT_REFRESH_MS;
	let snapAt = Date.now();
	// LSOFWHY1: the first reason a snapshot returned null this run (rc plus the first 160 bytes of lsof's own words),
	// so a receipt that failed closed on lsof-evidence-unavailable says what lsof said, not only that it failed.
	let lsofSnapshotFailure: string | null = null;
	const noteLsofFailure = (why: string): void => { lsofSnapshotFailure ??= why; };
	let snap = takeLsofPipeSnapshot(deps.run, deps.lsofTimeoutMs, noteLsofFailure);
	const spoolTargets = new Set(candidates.map(row => row.dir));
	const scoped = snap === null ? bulkScopedLsof(deps.run, judgeEnd, new Set(slice.map(row => row.dir)), judgeBudget, spoolTargets,
		undefined, deps.scanProbes) : undefined;
	const starts = scoped === undefined ? undefined : scopedOrphanStarts(deps.run);
	let actProbe: ScopedLsof | undefined;
	const mutationProbe: ScopedLsof = (...args) =>
		(actProbe ??= bulkScopedLsof(deps.run, deps.deadlineMs, undefined, actBudget(), spoolTargets).probe)(...args);
	const snapDeps: ApplyDeps = { ...deps, lsofSnapshot: snap, ...(scoped === undefined ? {} : { scopedLsof: scoped.scan }),
		bootMs: deps.bootMs ?? systemBootMs(deps.run), checkoutNameCache: deps.checkoutNameCache ?? new Map() };
	const refreshSnap = (): ApplyDeps => {
		// A failed refresh cannot keep authorizing with stale evidence. Once degraded,
		// use this run's remaining scoped budget rather than another global retry.
		if (snap !== null && Date.now() - snapAt >= refreshMs) {
			snap = takeLsofPipeSnapshot(deps.run, deps.lsofTimeoutMs, noteLsofFailure);
			snapAt = Date.now();
		}
		return { ...snapDeps, lsofSnapshot: snap, scopedLsof: mutationProbe, lsofProbeBudget: actBudget() };
	};
	const systemSet = new Set(systemWorkDirs);
	const planned: { verdict: ScratchVerdict; root: string; sliceIdx: number }[] = [];
	let consumed = 0;
	for (const row of slice) {
		if (pastDeadline() || (judgeEnd !== undefined && Date.now() >= judgeEnd) || (scoped !== undefined && !scoped.canScan())) break;
		const sliceIdx = consumed;
		consumed++;
		const verdict = checkScopedQuarantine(systemSet.has(row.dir)
			? inspectSystemWorkDir(row.dir, snapDeps)
			: inspectOne(row.dir, row.root, snapDeps, row.nameRequired), snapDeps);
		if (scoped !== undefined && starts?.size && verdict?.action === "LIVE" && verdict.owner &&
			hasProcessIdentity(verdict.owner) && dirname(row.dir) === row.root) scoped.scan(row.dir);
		if (verdict !== null) planned.push({ verdict, root: row.root, sliceIdx });
	}
	const bunBuildPlan = inspectBunBuildFiles(entries, snapDeps);
	const sessions: ScratchVerdict[] = [];
	const applied: ScratchVerdict[] = [];
	for (let index = 0; index < planned.length; index++) {
		if (pastDeadline()) break;
		const row = planned[index]!;
		const verdict = row.verdict;
		sessions.push(verdict);
		let terminal = verdict;
		const fresh = refreshSnap();
		let actionRoot = dirname(verdict.dir);
		for (const candidate of allRoots) {
			if (verdict.dir.startsWith(candidate + "/")) {
				actionRoot = candidate;
				break;
			}
		}
		if (verdict.action === "REAP") terminal = applyReap(verdict.dir, actionRoot, verdict, fresh);
		else if (verdict.action === "QUARANTINE") {
			terminal = verdict.reason === "owner-released-would-quarantine"
				? applyReleased(verdict.dir, row.root, verdict, fresh)
				: applyUnowned(verdict.dir, actionRoot, fresh, verdict);
		}
		applied.push(terminal);
		if (terminal.action === "SKIP") appendLog(home, { event: isApplyFailure(terminal) ? "failure" : "skip",
			dir: terminal.dir, at: new Date(now).toISOString(), action: terminal.action, reason: terminal.reason,
			error: terminal.error ?? terminal.reason });
		deps.onProgress?.(terminal, { done: index + 1, total: planned.length });
	}
	// Retain any completed prefix so the next run retries its first unfinished entry.
	// With zero completions, defer at most the leading root's part of the slice so
	// another root gets a turn even if the slice reaches the end of the census.
	// Moving the cursor records no verdict; deferred entries are retried after wrap.
	if (store !== null) {
		let advanced = applied.length >= planned.length ? consumed : planned[applied.length]!.sliceIdx;
		if (advanced === 0 && slice.length > 0 && priorityRoot === undefined) {
			const nextRoot = slice.findIndex(row => row.root !== slice[0]!.root);
			advanced = nextRoot < 0 ? slice.length : nextRoot;
		}
		const wrap = start < 0 || start + advanced >= pool.length;
		if (priorityRoot === undefined) store.save(wrap ? null : (advanced > 0 ? slice[advanced - 1]!.dir : cursor));
		if (store.saveRoots !== undefined) {
			const lastOfRoot = new Map<string, string>();
			for (const row of candidates) lastOfRoot.set(row.root, row.dir);
			const next: Record<string, RootScan> = {};
			for (const [root, seen] of Object.entries(rootScans)) if (allRoots.includes(root)) next[root] = seen;
			const lastDone = new Map<string, string>();
			for (const row of slice.slice(0, advanced)) lastDone.set(row.root, row.dir);
			for (const [root, dir] of lastDone) next[root] = { at: now, cursor: dir === lastOfRoot.get(root) ? null : dir };
			// A visit that completed nothing still counts, or one hopeless root would be first on every run.
			if (priorityRoot !== undefined && !lastDone.has(priorityRoot))
				next[priorityRoot] = { at: now, cursor: start < 0 ? null : rootScans[priorityRoot]!.cursor };
			store.saveRoots(next);
		}
	}
	// SCRATCHREAP2 (ompkit-3gxfa): a batch that already spent its deadline stops after the receipt.
	// Orphan and bun-build work ride the next batch instead of blowing this one's bound.
	const batchOpen = !pastDeadline();
	const bunBuilds = batchOpen ? bunBuildPlan.map(row => {
		const terminal = applyBunBuildFile(row, entries, deps);
		appendLog(home, { event: "bun-build", dir: terminal.path, at: new Date(now).toISOString(),
			action: terminal.action, reason: terminal.reason, bytes: terminal.sizeBytes });
		return terminal;
	}) : [];
	const orphanDeps: ApplyDeps = { ...snapDeps, lsofSnapshot: snap, scopedLsof: mutationProbe, lsofProbeBudget: actBudget() };
	const orphanDecisions = !batchOpen || (snap === null && starts === undefined) ? [] : scratchOrphanDecisions(home, orphanDeps,
		scoped === undefined || starts === undefined ? undefined : { ...scoped, starts });
	const orphans = orphanDecisions.flatMap(row => row.proof === undefined ? [] : [row.proof]);
	const killed = batchOpen ? orphans.map(proc => {
		const outcome = killOrphan(proc, orphanDeps);
		appendLog(home, { event: "orphan-kill", dir: proc.dir, at: new Date(now).toISOString(), ...outcome });
		return outcome;
	}) : [];
	for (const decision of orphanDecisions) if (decision.proof === undefined)
		appendLog(home, { event: "orphan-preserved", dir: decision.path ?? "", at: new Date(now).toISOString(), ...decision });
	const planEcho = dedupeNestedSizes(sessions);
	const totals = summarizeScratch(planEcho, allRoots);
	// A root with entries this run never reached has no measured size: UNKNOWN, never 0 (SCRATCHSTARVE1).
	const reachedRoots = new Set(slice.slice(0, consumed).map(row => row.root));
	const rootMetrics = scratchRootMetrics(allRoots, totals.sizeByRoot, deps.statfs, rootSourceMap(entries, systemWorkDirs),
		new Set(candidates.map(row => row.root).filter(root => !reachedRoots.has(root))));
	const pressure = pressureForRoots(rootMetrics);
	const failedPaths = new Set<string>();
	for (const verdict of expired) if (verdict.reason === "delete-failed") failedPaths.add(verdict.dir);
	const buckets = quarantineBuckets(home, now, undefined, failedPaths);
	const freePctAfter = measureDiskFreePercent(home, deps.statfs);
	const freeBytesAfter = measureDiskFreeBytes(home, deps.statfs);
	// SCRATCHBIGREAP1: a tree whose preview size was UNKNOWN is still reclaimed, and its bytes are
	// measured rather than guessed. The volume's free-space delta is the one measurement that covers
	// every removal (including UNKNOWN-sized ones); preview sizes are kept as the plan estimate.
	const freeDeltaBytes = freeBytesBefore !== null && freeBytesAfter !== null
		? Math.max(0, freeBytesAfter - freeBytesBefore) : null;
	let reapedBytes = 0;
	let quarantinedBytes = 0;
	let deletedBytes = 0;
	let failedBytes = 0;
	let refusedBytes = 0;
	let failedCount = 0;
	let refusedCount = 0;
	for (const verdict of applied) {
		if (verdict.action === "REAP") reapedBytes += verdict.sizeBytes;
		if (verdict.action === "QUARANTINE") quarantinedBytes += verdict.sizeBytes;
		if (verdict.action !== "SKIP") continue;
		if (isApplyFailure(verdict)) {
			failedCount++;
			failedBytes += verdict.sizeBytes;
		} else {
			refusedCount++;
			refusedBytes += verdict.sizeBytes;
		}
	}
	for (const verdict of bunBuilds) if (verdict.action === "REAP") reapedBytes += verdict.sizeBytes;
	for (const verdict of expired) {
		if (verdict.action === "DELETE") deletedBytes += verdict.sizeBytes;
		if (verdict.action !== "SKIP") continue;
		if (isApplyFailure(verdict)) {
			failedCount++;
			failedBytes += verdict.sizeBytes;
		} else {
			refusedCount++;
			refusedBytes += verdict.sizeBytes;
		}
	}
	for (const kill of killed) if (!kill.ok) failedCount++;
	// RECEIPTFAIL1: every failed entry is enumerable with its reason in the receipt itself, capped with a flag.
	const failures: { dir: string; reason: string; action: string; sizeBytes: number; error?: string }[] = [];
	for (const verdict of applied) {
		if (verdict.action !== "SKIP" || !isApplyFailure(verdict)) continue;
		failures.push({ dir: verdict.dir, reason: verdict.reason, action: verdict.action, sizeBytes: verdict.sizeBytes,
			...(verdict.error === undefined ? {} : { error: verdict.error }) });
	}
	for (const verdict of expired) {
		if (verdict.action !== "SKIP" || !isApplyFailure(verdict)) continue;
		failures.push({ dir: verdict.dir, reason: verdict.reason, action: verdict.action, sizeBytes: verdict.sizeBytes,
			...(verdict.error === undefined ? {} : { error: verdict.error }) });
	}
	for (const kill of killed) {
		if (kill.ok) continue;
		failures.push({ dir: `pid ${kill.pid} ${kill.command}`, reason: kill.reason, action: "KILL", sizeBytes: 0 });
	}
	const MAX_RECEIPT_FAILURES = 1000;
	const failuresTruncated = failures.length > MAX_RECEIPT_FAILURES;
	const finishedAt = new Date(now).toISOString();
	const receipt: ScratchRunReceipt = {
		started_at: startedAt,
		finished_at: finishedAt,
		free_pct_before: freePctBefore,
		free_pct_after: freePctAfter,
		free_bytes_before: freeBytesBefore,
		free_bytes_after: freeBytesAfter,
		measured_reclaimed_bytes: freeDeltaBytes,
		reaped_gb: reapedBytes / 1_000_000_000,
		quarantined_gb: quarantinedBytes / 1_000_000_000,
		deleted_gb: deletedBytes / 1_000_000_000,
		failed_count: failedCount,
		failed_gb: failedBytes / 1_000_000_000,
		refused_count: refusedCount,
		refused_gb: refusedBytes / 1_000_000_000,
		failures: failuresTruncated ? failures.slice(0, MAX_RECEIPT_FAILURES) : failures,
		failuresTruncated,
		lsof_snapshot_failure: lsofSnapshotFailure,
		unreadable_roots: [...unreadableRoots].sort(),
		os_denied_roots: [...osDeniedRoots].sort(),
		orphan_processes: [...killed, ...orphanDecisions.filter(row => row.proof === undefined).map(row => ({ ...row, ok: false }))],
	};
	appendLog(home, { event: "run-receipt", dir: "", at: finishedAt, ...receipt });
	const gapReport = scratchGapReport(applied, now, home);
	for (const row of gapReport.rows) appendLog(home, { event: "gap", dir: row.dir, at: finishedAt, ...row });
	// TICKSCANREC1 (ompkit-0xi4o): every planned row judged and acted on inside
	// the deadline, no expiry proof timed out, and no unexpected unreadable roots.
	// REAPEREPERM1 keeps an OS-denied root inspection-UNKNOWN, not a failed scan.
	const scanComplete = [...unreadableRoots].every(root => osDeniedRoots.has(root))
		&& !expired.some(row => row.reason === EXPIRY_INODE_PROOF_TIMEOUT)
		&& consumed === slice.length && applied.length === planned.length && batchOpen;
	return {
		overall: unreadableRoots.size > 0 ? "PARTIAL" : "OK",
		scanComplete,
		roots: allRoots,
		sessions: planEcho,
		bunBuilds,
		orphans,
		orphanDecisions,
		applied,
		killed,
		expired,
		totals,
		rootMetrics,
		pressure,
		quarantineBuckets: buckets,
		unownedActiveRule: UNOWNED_ACTIVE_RULE,
		reapableBytes: reapedBytes,
		measuredReclaimedBytes: freeDeltaBytes,
		quarantinableBytes: quarantinedBytes,
		receipt,
		gapReport,
	};
}

export function applyScratchForPressure(home: string, deps: ApplyDeps):
	{ free_pct: number | null; pressure: ScratchPressure; result: ScratchApplyResult | null } {
	const freePct = measureDiskFreePercent(home, deps.statfs);
	const pressure = classifyScratchPressure(freePct);
	const result = pressure === "RECLAIM" ? applyScratch(home, deps) : null;
	return { free_pct: freePct, pressure, result };
}

export type OwnedScratchState = "unreleased" | "released" | "held" | "hold-expired";

/** One dir the caller owns and where it stands: the list a disposal-point guard shows an owner that has not binned its work. */
export interface OwnedScratchRow { dir: string; label: string; state: OwnedScratchState; bin: ScratchBin | "unbinned";
	/** Live bytes on disk, the declared budget (null when unbounded), and whether the dir exceeds it. */
	bytes: number; budget: number | null; overBudget: boolean }

type OwnedScratchMetadata = Pick<OwnedScratchRow, "dir" | "label" | "state" | "bin">;

/**
 * The caller's own scratch dirs across the scratch roots (ompkit-774u.15 C): those whose owner record names the caller's
 * agent and a session it holds, or, for a caller not naming a session, the caller's exact pid. Read-only; a dir
 * the owner already released is listed as released, a hold as held until its
 * expiry. Dirs of other owners and ancestor/sibling seats never appear.
 * SCRATCHSIBLING1: a dir that records its creator is the creator's alone. The seat's main session also inherits the
 * dirs of an incarnation whose lease the seat's process no longer holds (a finished background agent), so leftovers
 * stay owed; release then rechecks that lease. A dir with no recorded creator stays attributed to the whole seat.
*/
function disposalOwnerMatches(owner: ScratchOwner, deps: InspectDeps): boolean {
	// Disposal accounting is exact-seat ownership, not process ancestry. A child
	// seat must never be charged for a parent or sibling's scratch.
	// A spawned census PID can collide with an old PID-only marker. It does
	// not attest ownership by the OMP session named in the query.
	if (owner.pid === process.pid) {
		const caller = deps.callerSeat ? deps.callerSeat() : callerSeat(deps.run);
		if (caller.own === undefined) return true;
	}
	const seat = heldSeat(owner, deps);
	if (seat === null) return false;
	const creator = owner.creatorSession;
	if (creator === undefined || creator === seat.own) return true;
	return seat.own === owner.session && !seat.sessions.includes(creator);
}

function ownerIsLive(owner: ScratchOwner, deps: InspectDeps): boolean {
	return owner.processStart !== null && ownerIncarnationState(owner.pid, owner.processStart, deps.liveness) === "live";
}

function collectOwnedScratch<Row extends OwnedScratchMetadata>(
	roots: readonly string[], deps: InspectDeps,
	makeRow: (dir: string, owner: ScratchOwner, state: OwnedScratchState, bin: OwnedScratchRow["bin"]) => Row,
): Row[] {
	const now = deps.now ?? Date.now();
	// One listing reads the process table and the caller's session leases once, not once per dir: a fleet repo holds
	// thousands of owner files, and a per-dir ps and lsof made this take minutes.
	const answers = new Map<string, ScratchRunResult>();
	const run: ScratchRunner = (args, opts) => {
		const key = args.join("\0");
		let answer = answers.get(key);
		if (answer === undefined) {
			answer = deps.run(args, opts);
			answers.set(key, answer);
		}
		return answer;
	};
	let seat: SeatIdentity | undefined;
	const once: InspectDeps = { ...deps, run, callerSeat: () => (seat ??= deps.callerSeat ? deps.callerSeat() : callerSeat(run)) };
	const rows: Row[] = [];
	for (const root of roots) {
		let names: string[];
		try {
			names = readdirSync(root);
		} catch {
			continue;
		}
		for (const name of names) {
			const dir = join(root, name);
			if (isSymlink(dir) || isSymlink(join(dir, ".owner"))) continue;
			const text = readText(join(dir, ".owner"));
			const owner = text === null ? null : parseOwnerFile(text);
			if (owner === null || !disposalOwnerMatches(owner, once) || ownerIsLive(owner, once)) continue;
			// SCRATCHMARK1: a marker that parses is a completed release even when the current .owner
			// text drifted (rehome rewrite, ovnfs copy). Omitted from the owed set like any released dir.
			const released = readReleaseRecord(dir) ?? validReleaseMarker(dir);
			if (released !== null) {
				rows.push(makeRow(dir, owner, "released", released.bin ?? "unbinned"));
			} else if (owner.bin === "hold" && owner.expires !== null) {
				rows.push(makeRow(dir, owner, Date.parse(owner.expires) > now ? "held" : "hold-expired", "hold"));
			} else {
				rows.push(makeRow(dir, owner, "unreleased", owner.bin ?? "unbinned"));
			}
		}
	}
	return rows.sort((left, right) => left.dir.localeCompare(right.dir));
}

export function ownedScratch(home: string, deps: InspectDeps): OwnedScratchRow[] {
	return collectOwnedScratch(resolveScratchRoots(home), deps, (dir, owner, state, bin) => {
		const bytes = dirSize(dir);
		const budget = owner.budget;
		return { dir, label: owner.label, state, bin, bytes, budget, overBudget: budget !== null && bytes > budget };
	});
}

/** Land's advisory census reads only the landing repo's scratch metadata, never its payloads. */
export function pushScratchOwed(home: string, repo: string, deps: InspectDeps): OwnedScratchMetadata[] {
	const root = join(resolve(repo), "var", "agent-tmp");
	const override = process.env.OMP_KIT_SCRATCH_ROOTS;
	// Preserve explicit root selection without probing any unrelated override entry.
	if (override && !override.split(delimiter).some(part => part.trim() !== "" && resolve(part.trim()) === root)) return [];
	if (underBlockedMount(root) || isSymlink(repo) || isSymlink(dirname(root)) || isSymlink(root)) return [];
	const owed = collectOwnedScratch([root], deps, (dir, owner, state, bin) => ({ dir, label: owner.label, state, bin }))
		.filter(owesRelease);
	logOwedFlag(home, "push", owed);
	return owed;
}

export type OwedFlagPoint = "review" | "close" | "wave" | "push" | "session-end";
export const OWED_FLAG_POINTS: readonly OwedFlagPoint[] = ["review", "close", "wave", "push", "session-end"];

/**
 * What a disposal point flags: an unreleased dir or an expired hold. The session's own dir (label omp, bin throwaway)
 * is not owed before the session ends: its owner releases it at session end, so flagging it at every close would be
 * noise, not a gap.
 */
export function owesRelease(row: OwnedScratchMetadata): boolean {
	if (row.label === "omp" && row.bin === "throwaway") return false;
	return row.state === "unreleased" || row.state === "hold-expired";
}

/**
 * One audit row per flag shown at a disposal point (ompkit-774u.15 C): which of the caller's own dirs were owed,
 * and where. The flag is a warning for 7 days and a refusal only if this log shows no flag that named a dir the caller
 * did not own; every row here comes from `ownedScratch`, so that is checkable against the dirs' owner files.
 */
export function logOwedFlag(home: string, point: OwedFlagPoint, rows: readonly OwnedScratchMetadata[], now: number = Date.now()): void {
	const owed = rows.filter(owesRelease);
	if (owed.length === 0) return;
	appendLog(home, { event: "flag", dir: owed[0]!.dir, at: new Date(now).toISOString(), point, dirs: owed.map(row => ({ dir: row.dir, state: row.state, bin: row.bin })) });
}

interface TaskScratchCleanup {
	released: string[];
	held: { dir: string; reason: string; detail?: string }[];
}

/** Retire only explicitly disposable scratch from this ending subagent or a child whose lease has ended. */
function cleanupTaskScratch(home: string, deps: InspectDeps): TaskScratchCleanup {
	const result: TaskScratchCleanup = { released: [], held: [] };
	const seat = deps.callerSeat ? deps.callerSeat() : callerSeat(deps.run);
	const { agent, own, sessions } = seat;
	if (agent === null || own === undefined || !sessions.includes(own)) return result;
	const ledgerPath = defaultBudgetLedgerPath();
	const releaseDeps = { ...deps, callerSeat: () => seat };
	for (const root of resolveScratchRoots(home, "retirement")) {
		let names: string[];
		try { names = readdirSync(root).sort(); } catch { continue; }
		for (const name of names) {
			const dir = join(root, name);
			const ownerPath = join(dir, ".owner");
			let stat;
			try { stat = lstatSync(dir, { throwIfNoEntry: false }); } catch { continue; }
			if (!stat?.isDirectory() || isSymlink(ownerPath)) continue;
			const text = readText(ownerPath);
			if (text === null) continue;
			const owner = parseOwnerFile(text);
			const creator = owner?.creatorSession;
			if (!owner || owner.agent !== agent || owner.session === null || creator === undefined || creator === owner.session) continue;
			if (creator === own ? !sessions.includes(owner.session) : owner.session !== own || sessions.includes(creator)) continue;
			if (creator !== own) {
				const parent = parentOfFinishedChild(owner, seat, deps);
				if (parent === null) continue;
				if ("live" in parent) {
					result.held.push({ dir, reason: "sibling-live", detail: parent.live });
					continue;
				}
			}
			if (owner.bin !== "throwaway") {
				result.held.push({ dir, reason: "task-scratch-not-throwaway", detail: `declared bin: ${owner.bin ?? "unbinned"}` });
				continue;
			}
			if (owner.processStart === null || !isDead(ownerIncarnationState(owner.pid, owner.processStart, deps.liveness))) {
				result.held.push({ dir, reason: "task-scratch-owner-active-or-unverified" });
				continue;
			}
			const released = releaseScratchWithOwner(dir, home, releaseDeps, { bin: "throwaway", now: true },
				{ text, dev: stat.dev, ino: stat.ino, ...(creator === own ? {} : {
					stillAbandoned: () => deps.liveness.seatLive?.(agent, creator) === false,
				}) });
			if (released.reason === "owner-released-deleted") {
				releaseBudgetEntry(ledgerPath, dir);
				result.released.push(dir);
			} else {
				result.held.push({ dir: released.dir, reason: released.reason, ...(released.detail ? { detail: released.detail } : {}) });
			}
		}
	}
	return result;
}

/**
 * Enforcement at a disposal point (ompkit-774u.15, Joshua scope 2026-10-20): bead close or hand-off to review,
 * wave close, push, and session end each refuse while the session holds an undisposed dir. Refuse on positive
 * evidence only; an unlistable ownership census is fail-open (`unproven`), never a block, so a broken measuring
 * tool cannot deadlock a seat. Every owed row carries a structured owner, so `release --bin throwaway` always
 * offers a way out; the audit row from logOwedFlag names exactly what was refused.
 */
export interface DisposalGateResult { decision: "ok" | "refuse"; owed: OwnedScratchRow[]; unproven: boolean; cleanup?: TaskScratchCleanup }
export function disposalGate(home: string, point: OwedFlagPoint, deps: InspectDeps, now: number = Date.now(),
	cleanupTask = false): DisposalGateResult {
	const cleanup = point === "session-end" && cleanupTask ? cleanupTaskScratch(home, deps) : undefined;
	let rows: OwnedScratchRow[];
	try {
		rows = ownedScratch(home, deps);
	} catch {
		return { decision: cleanup?.held.length ? "refuse" : "ok", owed: [], unproven: true, ...(cleanup ? { cleanup } : {}) };
	}
	const owed = rows.filter(owesRelease);
	logOwedFlag(home, point, rows, now);
	return { decision: owed.length > 0 || cleanup?.held.length ? "refuse" : "ok", owed, unproven: false,
		...(cleanup ? { cleanup } : {}) };
}

export function touchForAge(path: string, ageMs: number, now: number = Date.now()): void {
	utimesSync(path, new Date(now - ageMs), new Date(now - ageMs));
}

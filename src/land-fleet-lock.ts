/**
 * LANDSERIAL1 (ompkit-auqbu): repository-scoped land serialization.
 *
 * `omp-kit land` publishes a candidate against the tip it saw, and every
 * publishing route must serialize against other lands for the same
 * repository. Without this lock, two seats landing in one repository race:
 * one wins and the other is refused LAND_EXACT_PARENT_NOT_TIP after a full
 * gate. The pre-existing tip lock only covers exact-parent publication, and
 * only after admission; this lock wraps the whole dispatch for one
 * repository-and-branch slot. Different push targets have disjoint slots and
 * land together.
 *
 * The slot is keyed by the normalized push address land publishes with plus
 * the target branch, so an ovnfs checkout and the main copy (same push
 * target, different local `.git` metadata) share one slot. Before taking the
 * per-slot lock, the land probes the old machine-wide lock without keeping
 * it, so a new land never publishes under an old (0.2.226) land.
 *
 * Holder record: a small JSON sidecar next to the lock file, carrying the
 * seat (`owner`), the process id, and an acquisition timestamp. The flock
 * is the exclusion primitive; the record is diagnostic only. It is written
 * before any waiter can be told who holds the lock and is removed by the
 * holder only while its token still matches.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { privateLock, PrivateLockError, resolveLock } from "./kitlib/lock.ts";
import { probePrivateSharedLock } from "./kitlib/lock.ts";
import { safePid } from "./kitlib/proc.ts";
import { runSync } from "./kitlib/run.ts";
import { previewText } from "../extensions/secret-output-guard.ts";

export type FleetLandLock = { release: () => void };
export type FleetLandLockRefusal = { refusal: { code: string; message: string; remediation: string } };
export type FleetLandLockOutcome = FleetLandLock | FleetLandLockRefusal;

export const LAND_FLEET_LOCK_NAMESPACE = "land-fleet";
export const LAND_FLEET_LOCK_NAME = "land";
export const LAND_FLEET_LOCK_SCOPE_DEFAULT = "fleet";
export const LAND_FLEET_LOCK_WAIT_MS = 300_000;
/** Bounds a land's wait for the fleet lock; tests and operators share this one knob. */
export const LAND_FLEET_LOCK_WAIT_ENV = "OMP_KIT_LAND_LOCK_WAIT_MS";

/** The configured wait in milliseconds: a finite non-negative integer, else the default. */
export function landFleetLockWaitMs(env: NodeJS.ProcessEnv = process.env): number {
	const raw = env[LAND_FLEET_LOCK_WAIT_ENV];
	if (raw === undefined || !/^\d+$/.test(raw.trim())) return LAND_FLEET_LOCK_WAIT_MS;
	const value = Number(raw.trim());
	return Number.isSafeInteger(value) ? value : LAND_FLEET_LOCK_WAIT_MS;
}

/** How long a stacked candidate waits for its parent when no land holds the fleet lock (the parent's land may
 * still be in its gate); while a holder is publishing, the wait extends up to the fleet lock wait. */
export const STACK_PARENT_GRACE_MS = 15_000;

/** Thrown when the repository land slot cannot be resolved; the land must refuse, never publish. */
export const LAND_LOCK_SCOPE_UNRESOLVED = "LAND_LOCK_SCOPE_UNRESOLVED";
export class LandLockScopeError extends Error {
	readonly code = LAND_LOCK_SCOPE_UNRESOLVED;
	readonly remediation: string;
	constructor(message: string, remediation: string) {
		super(message);
		this.name = "LandLockScopeError";
		this.remediation = remediation;
	}
}

function unresolvedScope(message: string): never {
	throw new LandLockScopeError(
		message,
		"Check that the repository's git config has a readable `[remote \"origin\"]` push address (url or pushurl) for the land push target; nothing was published.",
	);
}

/** The publication ref every land publishes to; the slot is scoped to this branch. */
export const LAND_PUBLISH_REF = "refs/heads/main";

/** Strip a trailing `#`/`;` comment that starts outside quotes, then unquote one layer. */
function gitConfigValue(raw: string): string {
	let value = raw.trim();
	let inSingle = false;
	let inDouble = false;
	for (let index = 0; index < value.length; index++) {
		const char = value[index];
		if (char === "'" && !inDouble) inSingle = !inSingle;
		else if (char === '"' && !inSingle) inDouble = !inDouble;
		else if (!inSingle && !inDouble && (char === ";" || char === "#") && (index === 0 || /\s/.test(value[index - 1] ?? ""))) {
			value = value.slice(0, index).trimEnd();
			break;
		}
	}
	if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))))
		value = value.slice(1, -1);
	return value.replace(/\\(["'\\])/g, "$1").trim();
}

/** First pushurl, else first url, of `[remote "origin"]` in a git config file; null when absent. */
function originPushAddress(configText: string): string | null {
	let remote: string | null = null;
	let firstUrl: string | null = null;
	let firstPushUrl: string | null = null;
	for (const line of configText.split("\n")) {
		const trimmed = line.trim();
		if (trimmed === "" || trimmed.startsWith("#") || trimmed.startsWith(";")) continue;
		const section = trimmed.match(/^\[(.+)\]\s*$/);
		if (section?.[1] !== undefined) {
			const name = section[1].match(/^\s*remote\s+"((?:[^"\\]|\\.)+)"\s*$/);
			remote = name?.[1] === undefined ? null : name[1].replace(/\\(["'\\])/g, "$1");
			continue;
		}
		if (remote !== "origin") continue;
		const kv = trimmed.match(/^([A-Za-z0-9-]+)\s*=\s*(.*)$/);
		if (kv?.[1] === undefined || kv[2] === undefined) continue;
		const key = kv[1].toLowerCase();
		const value = gitConfigValue(kv[2]);
		if (value === "") continue;
		if (key === "pushurl" && firstPushUrl === null) firstPushUrl = value;
		else if (key === "url" && firstUrl === null) firstUrl = value;
	}
	return firstPushUrl ?? firstUrl;
}

function stripGitSuffix(path: string): string {
	return path.endsWith(".git") && path.length > 4 ? path.slice(0, -4) : path;
}

/** Canonical push-address identity: address forms of the same GitHub repo are one value. */
function normalizePushAddress(address: string, repo: string): string {
	const trimmed = address.trim();
	const filePrefix = trimmed.match(/^file:\/\/(.*)$/i);
	if (filePrefix?.[1] !== undefined) {
		const decoded = decodeURIComponent(filePrefix[1]);
		return `file:${stripGitSuffix(resolve(repo, decoded)).replace(/\/+$/, "")}`;
	}
	if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
		const parsed = new URL(trimmed);
		const host = parsed.hostname.toLowerCase();
		const isDefaultPort =
			(parsed.protocol === "http:" && (parsed.port === "" || parsed.port === "80")) ||
			(parsed.protocol === "https:" && (parsed.port === "" || parsed.port === "443")) ||
			(parsed.protocol === "ssh:" && (parsed.port === "" || parsed.port === "22"));
		const port = isDefaultPort || parsed.port === "" ? "" : `:${parsed.port}`;
		let path = stripGitSuffix(parsed.pathname.replace(/^\/+/, "").replace(/\/+$/, ""));
		if (host === "github.com") path = path.toLowerCase();
		return path === "" ? `${host}${port}` : `${host}${port}/${path}`;
	}
	const scp = trimmed.match(/^(?:([^@:/\s]+)@)?([^:/\s]+):(.+)$/);
	if (scp?.[2] !== undefined && scp[3] !== undefined) {
		const host = scp[2].toLowerCase();
		let path = stripGitSuffix(scp[3].replace(/^\/+/, "").replace(/\/+$/, ""));
		if (host === "github.com") path = path.toLowerCase();
		return path === "" ? host : `${host}/${path}`;
	}
	return `file:${stripGitSuffix(resolve(repo, trimmed)).replace(/\/+$/, "")}`;
}

/** Stable land-slot identity: the normalized push address land publishes with plus the target branch.
 * The ovnfs checkout, the main copy, and every linked worktree share one slot when their configs name the
 * same push target; different remotes are different slots. Resolved directly from the filesystem, never via
 * a git subprocess, and never falling back to a plain path: anything unreadable or missing is a typed
 * `LAND_LOCK_SCOPE_UNRESOLVED` refusal. */
export function fleetLandLockScope(repo: string): string {
	const absolute = resolve(repo);
	const gitPath = join(absolute, ".git");
	let gitStat;
	try {
		gitStat = statSync(gitPath);
	} catch {
		return unresolvedScope(`Cannot resolve the land slot push target (origin -> ${LAND_PUBLISH_REF}) for '${absolute}': unreadable .git metadata.`);
	}
	let gitDir: string;
	if (gitStat.isDirectory()) {
		gitDir = gitPath;
	} else if (gitStat.isFile()) {
		let link: string;
		try {
			link = readFileSync(gitPath, "utf8");
		} catch {
			return unresolvedScope(`Cannot resolve the land slot push target (origin -> ${LAND_PUBLISH_REF}) for '${absolute}': unreadable .git metadata.`);
		}
		const match = link.match(/^gitdir:\s*(.+?)\s*$/m);
		if (match === null || match[1] === undefined || match[1] === "") {
			return unresolvedScope(`Cannot resolve the land slot push target (origin -> ${LAND_PUBLISH_REF}) for '${absolute}': unreadable .git metadata.`);
		}
		gitDir = resolve(absolute, match[1]);
	} else {
		return unresolvedScope(`Cannot resolve the land slot push target (origin -> ${LAND_PUBLISH_REF}) for '${absolute}': unreadable .git metadata.`);
	}
	let configDir = gitDir;
	try {
		const commondir = readFileSync(join(gitDir, "commondir"), "utf8").trim();
		if (commondir !== "") configDir = resolve(gitDir, commondir);
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
			return unresolvedScope(`Cannot resolve the land slot push target (origin -> ${LAND_PUBLISH_REF}) for '${absolute}': unreadable .git metadata.`);
		}
	}
	let configText: string;
	try {
		const canonicalDir = realpathSync(configDir);
		configText = readFileSync(join(canonicalDir, "config"), "utf8");
	} catch {
		return unresolvedScope(`Cannot resolve the land slot push target (origin -> ${LAND_PUBLISH_REF}) for '${absolute}': unreadable or missing git config.`);
	}
	const pushAddress = originPushAddress(configText);
	if (pushAddress === null) {
		return unresolvedScope(`Cannot resolve the land slot push target (origin -> ${LAND_PUBLISH_REF}) for '${absolute}': no [remote "origin"] push address in git config.`);
	}
	let normalized: string;
	try {
		normalized = normalizePushAddress(pushAddress, absolute);
	} catch {
		return unresolvedScope(`Cannot resolve the land slot push target (origin -> ${LAND_PUBLISH_REF}) for '${absolute}': unparseable push address.`);
	}
	return createHash("sha256").update(`${normalized}\n${LAND_PUBLISH_REF}`).digest("hex").slice(0, 16);
}

/** LANDSERIAL2: a stacked candidate whose parent is not yet on origin/main waits outside every lock for an
 * in-flight land to publish that parent, so trusted admission never runs under the fleet lock. True only when
 * the parent was absent and then appeared; the caller then prepares against the new tip. A parent nobody is
 * landing is refused as before after the grace. */
export async function waitForStackParent(repo: string, candidate: string, waitMs = landFleetLockWaitMs(), pollMs = 3_000): Promise<boolean> {
	const git = (...args: string[]) => runSync(["git", "-C", repo, ...args], { deadline_s: 30 });
	const read = git("rev-parse", "--verify", "--quiet", `${candidate}^{commit}^`);
	const parent = read.rc === 0 ? new TextDecoder().decode(read.stdout).trim() : "";
	if (parent === "") return false;
	const landed = () => {
		const tip = git("ls-remote", "--", "origin", "refs/heads/main");
		const sha = tip.rc === 0 ? new TextDecoder().decode(tip.stdout).split(/\s/)[0] ?? "" : "";
		return sha !== "" && (sha === parent || git("merge-base", "--is-ancestor", parent, sha).rc === 0);
	};
	if (landed()) return false;
	let scope: string | null = null;
	try {
		scope = fleetLandLockScope(repo);
	} catch {
		scope = null;
	}
	const limit = Date.now() + waitMs;
	let deadline = Math.min(limit, Date.now() + STACK_PARENT_GRACE_MS);
	while (Date.now() < deadline) {
		await Bun.sleep(Math.min(pollMs, Math.max(0, deadline - Date.now())));
		if (landed()) return true;
		if (scope !== null && readFleetLandHolder(undefined, scope) !== null) deadline = Math.min(limit, Math.max(deadline, Date.now() + 2 * pollMs));
	}
	return false;
}

export type FleetLandHolder = { pid?: number; owner?: string; since?: string; token?: string };

function lockNameForScope(scope: string): string {
	return scope === "" || scope === LAND_FLEET_LOCK_SCOPE_DEFAULT ? LAND_FLEET_LOCK_NAME : `${LAND_FLEET_LOCK_NAME}-${scope}`;
}

function holderPath(stateDir: string | undefined, scope: string = LAND_FLEET_LOCK_SCOPE_DEFAULT): { dir: string; path: string } {
	const resolved = resolveLock({ namespace: LAND_FLEET_LOCK_NAMESPACE, name: lockNameForScope(scope) }, stateDir === undefined ? {} : { state_dir: stateDir });
	const holder = join(dirname(resolved.path), `${resolved.key}.holder.json`);
	return { dir: resolved.dir, path: holder };
}

function readHolder(path: string): FleetLandHolder {
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as FleetLandHolder | null;
		return parsed !== null && typeof parsed === "object" ? parsed : {};
	} catch { return {}; }
}

function holderSeat(holder: FleetLandHolder): string {
	return holder.owner ?? "unknown owner";
}

export function fleetLandLockMessage(holder: FleetLandHolder, waitedS: number): string {
	const since = holder.since ?? "unknown";
	return `land: queued behind ${holderSeat(holder)} ${String(holder.pid ?? "unknown")}; waited ${String(waitedS)} s since ${since}`;
}

/** Readable holder record for a repository slot, or null when no record is present. */
export function readFleetLandHolder(stateDir?: string, scope: string = LAND_FLEET_LOCK_SCOPE_DEFAULT): FleetLandHolder | null {
	const { path } = holderPath(stateDir, scope);
	if (!existsSync(path)) return null;
	return readHolder(path);
}

/** A second seat's timeout while the holder is alive: LAND_BUSY, not a race. */
export function landBusyRefusal(holder: FleetLandHolder, waitedS: number): FleetLandLockRefusal {
	return {
		refusal: {
			code: "LAND_BUSY",
			message: fleetLandLockMessage(holder, waitedS),
			remediation: `Another land holds this repository's land lock (pid ${String(holder.pid ?? "unknown")}, ${holderSeat(holder)} since ${holder.since ?? "unknown"}); wait ${String(waitedS)} s elapsed and retry; nothing was published.`,
		},
	};
}

export async function acquireFleetLandLock(
	owner: string,
	waitMs: number = landFleetLockWaitMs(),
	stateDir?: string,
	scope: string = LAND_FLEET_LOCK_SCOPE_DEFAULT,
): Promise<FleetLandLockOutcome> {
	const { dir, path } = holderPath(stateDir, scope);
	const options = stateDir === undefined ? {} : { state_dir: stateDir };
	try {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
	} catch { /* privateLock re-verifies the directory below */ }
	let lock;
	try {
		lock = await privateLock({ namespace: LAND_FLEET_LOCK_NAMESPACE, name: lockNameForScope(scope) }, { ...options, deadline_s: waitMs / 1000 });
	} catch (error) {
		if (error instanceof PrivateLockError && error.code === "DEADLINE")
			return landBusyRefusal(readHolder(path), Math.round(Number(error.evidence.waited_s) ?? 0));
		throw error;
	}
	const token = randomUUID();
	try {
		const tmp = join(dir, `${token}.tmp`);
		const bytes = Buffer.from(JSON.stringify({ pid: process.pid, token, owner, since: new Date().toISOString() }), "utf8");
		writeFileSync(tmp, bytes, { flag: "wx", mode: 0o600 });
		renameSync(tmp, path);
	} catch (error) {
		try { lock.release(); } catch { /* release must not mask the holder-write failure */ }
		throw error;
	}
	let released = false;
	return {
		release: () => {
			if (released) return;
			released = true;
			try {
				const holder = readHolder(path);
				if (holder.token === token || holder.pid === undefined || safePid(holder.pid) === process.pid) {
					try { rmSync(path, { force: true }); } catch { /* diagnostic cleanup must not override the release */ }
				}
			} catch { /* a torn holder record must not mask the release */ }
			lock.release();
		},
	};
}

export async function underFleetLandLock<T>(
	owner: string,
	waitMs: number,
	refuse: (code: string, message: string, remediation: string) => T,
	body: (release: () => void) => Promise<T>,
	scope: string | (() => string) = LAND_FLEET_LOCK_SCOPE_DEFAULT,
): Promise<T> {
	let resolvedScope: string;
	try {
		resolvedScope = typeof scope === "function" ? scope() : scope;
	} catch (error) {
		if (error instanceof LandLockScopeError) return refuse(error.code, error.message, error.remediation);
		const message = error instanceof Error ? error.message : String(error);
		return refuse(LAND_LOCK_SCOPE_UNRESOLVED, `Cannot resolve the land slot: ${previewText(message, 300)}`, "Check that the repository's git config has a readable `[remote \"origin\"]` push address (url or pushurl) for the land push target; nothing was published.");
	}
	// Old (0.2.226) lands serialize on the machine-wide lock, not the per-slot lock: probe it with a
	// shared nonblocking flock (never writing a holder), so a new land never publishes under an old
	// land while concurrent new lands probing the same legacy lock coexist instead of refusing each
	// other. A push still requires the direct successor of the tip, so the probe cannot let two lands
	// publish twice.
	let legacyProbeFree: boolean;
	try {
		legacyProbeFree = probePrivateSharedLock({ namespace: LAND_FLEET_LOCK_NAMESPACE, name: LAND_FLEET_LOCK_NAME });
	} catch (error) {
		const remediation = error instanceof PrivateLockError && error.code === "PERMISSIVE_MODE"
			? `Confirm you own the reported path and it is not a symlink, then run chmod go-rwx -- '${error.evidence.path.replaceAll("'", "'\\''")}' and retry land; nothing was published.`
			: "Retry land; nothing was published.";
		return refuse("LAND_FLEET_LOCK_UNAVAILABLE", `Could not take the repository land lock: ${previewText(error instanceof Error ? error.message : String(error), 300)}`, remediation);
	}
	if (!legacyProbeFree) {
		const holder = readFleetLandHolder(undefined) ?? {};
		const base = landBusyRefusal(holder, 0);
		return refuse(base.refusal.code, `land: another land holds the old machine-wide lock: ${base.refusal.message}`, base.refusal.remediation);
	}
	const preHolder = readFleetLandHolder(undefined, resolvedScope);
	let lock: FleetLandLockOutcome;
	try {
		lock = await acquireFleetLandLock(owner, waitMs, undefined, resolvedScope);
	} catch (error) {
		const remediation = error instanceof PrivateLockError && error.code === "PERMISSIVE_MODE"
			? `Confirm you own the reported path and it is not a symlink, then run chmod go-rwx -- '${error.evidence.path.replaceAll("'", "'\\''")}' and retry land; nothing was published.`
			: "Retry land; nothing was published.";
		return refuse("LAND_FLEET_LOCK_UNAVAILABLE", `Could not take the repository land lock: ${previewText(error instanceof Error ? error.message : String(error), 300)}`, remediation);
	}
	if ("refusal" in lock) return refuse(lock.refusal.code, lock.refusal.message, lock.refusal.remediation);
	if (preHolder !== null && preHolder.pid !== process.pid)
		process.stderr.write(`land: queued behind ${holderSeat(preHolder)} ${String(preHolder.pid ?? "unknown")}\n`);
	let released = false;
	const release = () => {
		if (released) return;
		released = true;
		lock.release();
	};
	try { return await body(release); } finally { release(); }
}

/** Skip the lock only when the caller already serialized this publication. */
export async function underFleetLandLockUnless<T>(
	skip: boolean,
	owner: string,
	waitMs: number,
	refuse: (code: string, message: string, remediation: string) => T,
	body: (release: () => void) => Promise<T>,
	scope: string | (() => string) = LAND_FLEET_LOCK_SCOPE_DEFAULT,
): Promise<T> {
	return skip ? body(() => undefined) : underFleetLandLock(owner, waitMs, refuse, body, scope);
}

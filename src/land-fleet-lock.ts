/**
 * LANDSERIAL1 (ompkit-auqbu): fleet-wide land serialization.
 *
 * `omp-kit land` publishes to one fleet-shared origin/main, and every
 * publishing route mints (or adopts) its candidate against the tip it saw.
 * Without a fleet lock, two seats landing at once race: one wins and the
 * other is refused LAND_EXACT_PARENT_NOT_TIP after a full gate. The
 * pre-existing tip lock only covers exact-parent publication, and only
 * after admission; this lock wraps the whole dispatch so every route
 * serializes on the same flock.
 *
 * Holder record: a small JSON sidecar next to the lock file, carrying the
 * seat (`owner`), the process id, and an acquisition timestamp. The flock
 * is the exclusion primitive; the record is diagnostic only. It is written
 * before any waiter can be told who holds the lock and is removed by the
 * holder only while its token still matches.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { privateLock, PrivateLockError, resolveLock } from "./kitlib/lock.ts";
import { safePid } from "./kitlib/proc.ts";
import { runSync } from "./kitlib/run.ts";
import { previewText } from "../extensions/secret-output-guard.ts";

export type FleetLandLock = { release: () => void };
export type FleetLandLockRefusal = { refusal: { code: string; message: string; remediation: string } };
export type FleetLandLockOutcome = FleetLandLock | FleetLandLockRefusal;

export const LAND_FLEET_LOCK_NAMESPACE = "land-fleet";
export const LAND_FLEET_LOCK_NAME = "land";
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
	const limit = Date.now() + waitMs;
	let deadline = Math.min(limit, Date.now() + STACK_PARENT_GRACE_MS);
	while (Date.now() < deadline) {
		await Bun.sleep(Math.min(pollMs, Math.max(0, deadline - Date.now())));
		if (landed()) return true;
		if (readFleetLandHolder() !== null) deadline = Math.min(limit, Math.max(deadline, Date.now() + 2 * pollMs));
	}
	return false;
}

export type FleetLandHolder = { pid?: number; owner?: string; since?: string; token?: string };

function holderPath(stateDir: string | undefined): { dir: string; path: string } {
	const resolved = resolveLock({ namespace: LAND_FLEET_LOCK_NAMESPACE, name: LAND_FLEET_LOCK_NAME }, stateDir === undefined ? {} : { state_dir: stateDir });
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

/** Readable holder record, or null when no record is present. */
export function readFleetLandHolder(stateDir?: string): FleetLandHolder | null {
	const { path } = holderPath(stateDir);
	if (!existsSync(path)) return null;
	return readHolder(path);
}

/** A second seat's timeout while the holder is alive: LAND_BUSY, not a race. */
export function landBusyRefusal(holder: FleetLandHolder, waitedS: number): FleetLandLockRefusal {
	return {
		refusal: {
			code: "LAND_BUSY",
			message: fleetLandLockMessage(holder, waitedS),
			remediation: `Another land holds the fleet lock (pid ${String(holder.pid ?? "unknown")}, ${holderSeat(holder)} since ${holder.since ?? "unknown"}); wait ${String(waitedS)} s elapsed and retry; nothing was published.`,
		},
	};
}

export async function acquireFleetLandLock(
	owner: string,
	waitMs: number = landFleetLockWaitMs(),
	stateDir?: string,
): Promise<FleetLandLockOutcome> {
	const { dir, path } = holderPath(stateDir);
	const options = stateDir === undefined ? {} : { state_dir: stateDir };
	try {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
	} catch { /* privateLock re-verifies the directory below */ }
	let lock;
	try {
		lock = await privateLock({ namespace: LAND_FLEET_LOCK_NAMESPACE, name: LAND_FLEET_LOCK_NAME }, { ...options, deadline_s: waitMs / 1000 });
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
): Promise<T> {
	const preHolder = readFleetLandHolder();
	let lock: FleetLandLockOutcome;
	try {
		lock = await acquireFleetLandLock(owner, waitMs);
	} catch (error) {
		const remediation = error instanceof PrivateLockError && error.code === "PERMISSIVE_MODE"
			? `Confirm you own the reported path and it is not a symlink, then run chmod go-rwx -- '${error.evidence.path.replaceAll("'", "'\\''")}' and retry land; nothing was published.`
			: "Retry land; nothing was published.";
		return refuse("LAND_FLEET_LOCK_UNAVAILABLE", `Could not take the fleet land lock: ${previewText(error instanceof Error ? error.message : String(error), 300)}`, remediation);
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
): Promise<T> {
	return skip ? body(() => undefined) : underFleetLandLock(owner, waitMs, refuse, body);
}

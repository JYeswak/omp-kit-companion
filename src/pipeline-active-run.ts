/**
 * DUPRUN1: one live conveyor driver per bead and result dir.
 *
 * The check and the start are one atomic step: the kitlib private lock
 * (`conveyor-driver`, keyed by the bead's ledger path inside the result dir)
 * is acquired before any slot counts the bead or any role spawns. An owner
 * record beside the lock names the live pid in ROLE_IN_FLIGHT refusals.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { privateLock, PrivateLockError, type PrivateLock } from "./kitlib/lock.ts";
import { incarnation } from "./kitlib/proc.ts";

export type DriverLease = { readonly lease: PrivateLock; readonly ownerPath: string };
export type DriverHolder = { pid: number; start: string; bead: string; resultDir: string; startedAt: string };
export type DriverAcquire =
	| { ok: true; driver: DriverLease }
	| { ok: false; code: "ROLE_IN_FLIGHT"; message: string; holder: DriverHolder | null };

function ownerPathFor(lockPath: string): string {
	return `${lockPath}.owner`;
}

function writeOwner(path: string, holder: DriverHolder): void {
	const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(holder)}\n`, { encoding: "utf8", mode: 0o600 });
	renameSync(tmp, path);
}

function readOwner(path: string): DriverHolder | null {
	try {
		const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<DriverHolder>;
		if (raw === null || typeof raw !== "object" || typeof raw.pid !== "number" || typeof raw.start !== "string" || typeof raw.bead !== "string") return null;
		return {
			pid: raw.pid,
			start: raw.start,
			bead: raw.bead,
			resultDir: typeof raw.resultDir === "string" ? raw.resultDir : "",
			startedAt: typeof raw.startedAt === "string" ? raw.startedAt : "",
		};
	} catch {
		return null;
	}
}

async function inFlightMessage(bead: string, holder: DriverHolder | null, lockPath: string): Promise<string> {
	if (holder !== null) {
		const live = await incarnation(holder.pid);
		if (live !== null && (holder.start === "" || live.start === holder.start)) {
			return `bead ${bead} already has a live driver pid ${holder.pid} for its conveyor-driver lock (one live run per bead and result dir)`;
		}
		return `bead ${bead} still has an owned driver or role in flight: driver pid ${holder.pid} is gone, an inherited role still holds the lock (${lockPath})`;
	}
	return `bead ${bead} still has an owned driver or role in flight (${lockPath})`;
}

/** Acquire the per-bead driver lease without waiting; a busy lock is a ROLE_IN_FLIGHT refusal naming the live pid. */
export async function acquireDriverLease(args: { resultDir: string; ledgerPath: string; bead: string }): Promise<DriverAcquire> {
	const stateDir = resolve(args.resultDir, ".role-locks");
	const me = await incarnation(process.pid);
	let lease: PrivateLock;
	try {
		lease = await privateLock({ namespace: "conveyor-driver", path: args.ledgerPath }, { deadline_s: 0, inherit: true, state_dir: stateDir });
	} catch (error) {
		if (error instanceof PrivateLockError && error.code === "DEADLINE") {
			const holder = readOwner(ownerPathFor(error.evidence.path));
			return { ok: false, code: "ROLE_IN_FLIGHT", message: await inFlightMessage(args.bead, holder, error.evidence.path), holder };
		}
		throw error;
	}
	const ownerPath = ownerPathFor(lease.path);
	try {
		// No await between the lock and its owner record: a competing start reads the live pid, never a generic refusal.
		writeOwner(ownerPath, { pid: process.pid, start: me?.start ?? "", bead: args.bead, resultDir: args.resultDir, startedAt: new Date().toISOString() });
	} catch (error) {
		lease.release();
		throw error;
	}
	return { ok: true, driver: { lease, ownerPath } };
}

/** Drop the owner record while the lock is still held, then release the lock. */
export function releaseDriverLease(driver: DriverLease | undefined): void {
	if (driver === undefined) return;
	try {
		unlinkSync(driver.ownerPath);
	} catch {
		/* a crash may already have removed it; the lock is the fence */
	}
	driver.lease.release();
}

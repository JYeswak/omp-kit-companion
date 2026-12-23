// Journaled creates and lost-confirmation recovery for Board file reservations
// (RESERVEJOURNAL1 bead ompkit-9gvkn, RESERVEREADBACK1 bead ompkit-ipe0q1).
// Pure over injected IO: the Board client builds the store and board callbacks per call, so this
// module never touches the network, the clock, or the disk directly. It imports the client module
// for the Token type only, which is erased at runtime: there is no runtime import cycle.
import { randomBytes } from "node:crypto";
import type { Token } from "./board-reservations.ts";

export interface JournaledEntry { key: string; token: string; text: string; lease: number; at: number }

export interface JournalStore {
	read(): Record<string, JournaledEntry>;
	write(all: Record<string, JournaledEntry>): void;
}

export interface ClaimRow { id: string; path: string; holder: string; exclusive: boolean }

export interface RecoveryBoard {
	scan(): Promise<{ rows: ClaimRow[]; epochs: Map<string, unknown> }>;
	renew(id: string, epoch: number, token: string, lease: number): Promise<{ until: number } | null | undefined>;
}

export interface Adopted { id: string; tok: Token; until: number }

function isEntry(value: unknown): value is JournaledEntry {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	if (!("key" in value) || !("token" in value) || !("text" in value) || !("lease" in value) || !("at" in value)) return false;
	const { key, token, text, lease, at } = value;
	return typeof key === "string" && typeof token === "string" && typeof text === "string" && typeof lease === "number" && typeof at === "number";
}

/**
 * The journaled create for this holder's path, or a fresh one when none is live. The Board key
 * (`id`) and the claim `token` are replayed by a retry after a lost response, so the same hold
 * comes back instead of a second one. Expired or malformed entries are pruned, never returned.
 */
export function journalCreate(store: JournalStore, now: number, maxAgeMs: number, channel: string, labelPath: string, text: string, lease: number): JournaledEntry {
	const key = channel + "\n" + labelPath;
	const kept: Record<string, JournaledEntry> = {};
	for (const [k, v] of Object.entries(store.read())) if (isEntry(v) && now - v.at < maxAgeMs) kept[k] = v;
	const found = kept[key];
	if (found) return found;
	const fresh: JournaledEntry = { key: "resv-" + randomBytes(16).toString("hex"), token: randomBytes(32).toString("base64url"), text, lease, at: now };
	kept[key] = fresh;
	store.write(kept);
	return fresh;
}

/** The journal as a reservation must see it: every expired or malformed entry removed. Read-only. */
export function journalView(store: JournalStore, now: number, maxAgeMs: number): Record<string, JournaledEntry> {
	const kept: Record<string, JournaledEntry> = {};
	for (const [k, v] of Object.entries(store.read())) if (isEntry(v) && now - v.at < maxAgeMs) kept[k] = v;
	return kept;
}

export function journalDrop(store: JournalStore, channel: string, labelPath: string): void {
	const all = store.read();
	const key = channel + "\n" + labelPath;
	if (!(key in all)) return;
	delete all[key];
	// A stale entry that cannot be cleared is harmless: a replay of a dead key is detected and replaced.
	try { store.write(all); } catch { /* see above */ }
}

/**
 * Adopt the hold a journaled create made. The hold is ours when the journaled token renews it at
 * its current epoch. Null when a completed scan proves nothing of ours landed; undefined when the
 * scan or the renew never got an answer, so the caller fails closed and the key stays journaled.
 * With an id this is the task a replay answered; without one the hold is found by (holder, path).
 */
export async function adoptJournaledClaim(board: RecoveryBoard, labels: { path: string; holder: string }, id: string | undefined, pend: JournaledEntry): Promise<Adopted | null | undefined> {
	let rows: ClaimRow[];
	let epochs: Map<string, unknown>;
	try {
		({ rows, epochs } = await board.scan());
	} catch {
		return undefined;
	}
	const row = rows.find((h) => h.exclusive && h.holder === labels.holder && h.path === labels.path && (id === undefined || h.id === id));
	const epoch = row ? epochs.get(row.id) : undefined;
	if (!row || typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch <= 0) return null;
	const renewed = await board.renew(row.id, epoch, pend.token, pend.lease);
	if (renewed === undefined || renewed === null) return renewed;
	return { id: row.id, tok: { epoch, token: pend.token }, until: renewed.until };
}

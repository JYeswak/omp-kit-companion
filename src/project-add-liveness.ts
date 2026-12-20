/**
 * PROJECTGOAL2 (ompkit-1ra0d.252.4): first-delivery liveness for
 * `omp-kit project add`.
 *
 * A brand-new seat's first goal (or worker orientation) can be dispatched and
 * even journaled as its own USER entry while the assistant-side adoption proof
 * (via deliverFirstSeatGoal) has not settled inside the deadline. In that case
 * the seats are demonstrably live but adoption is unproven; the run reports a
 * named PARTIAL instead of a generic UNPROVEN, never settling adoption without
 * proof. Kept beside project-add.ts so that module stays within the
 * module-size gate.
 */
import { readFileSync } from "node:fs";
import { defaultTernIo, readSessionView, type TernObserverIo, type TernSeatBinding } from "./plane-tern.ts";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { deliverFirstSeatGoal } from "./tern-native.ts";

/** A dispatched first delivery whose journal may or may not hold its USER entry. */
export interface UnprovenDelivery {
	label: string;
	code: string;
	seat: { session: string; pane: string; cwd: string };
	data: string;
	detail: string;
}

/**
 * A first-delivery send whose journal holds the payload's own USER entry (the
 * seat wrote the message it was sent) is confirmed liveness even when the
 * assistant-side consumption proof has not settled. It never proves adoption.
 */
export function userEntryObserved(input: { path: string | null; data: string; io: TernObserverIo }): boolean {
	if (input.path === null) return false;
	const view = readSessionView(input.io, input.path);
	if (view === null) return false;
	const wanted = input.data.trim();
	for (const line of view.head.toString("utf8").split("\n")) {
		const trimmed = line.trim();
		if (trimmed === "") continue;
		let record: unknown;
		try {
			record = JSON.parse(trimmed);
		} catch {
			continue;
		}
		if (typeof record !== "object" || record === null || !("message" in record)) continue;
		const message = record.message;
		if (typeof message !== "object" || message === null || !("role" in message) || !("content" in message)) continue;
		if (message.role !== "user" || !Array.isArray(message.content)) continue;
		for (const part of message.content) {
			if (typeof part !== "object" || part === null || !("type" in part) || !("text" in part)) continue;
			if (part.type === "text" && typeof part.text === "string" && part.text.includes(wanted)) return true;
		}
	}
	return false;
}

/**
 * Return the first unproven seat whose journal already holds its own USER entry
 * (confirmed liveness), or null when none does. A seat showing neither
 * consumption nor its own entry keeps the explicit UNPROVEN refusal.
 */
export async function confirmSeatLiveness(input: {
	seats: { label: string; seat: { session: string; pane: string; cwd: string }; data: string }[];
	io: TernObserverIo | undefined;
	observe: (seat: TernSeatBinding, io: TernObserverIo) => Promise<{ sessionFile: string | null }>;
}): Promise<string | null> {
	const io = input.io ?? defaultTernIo();
	for (const { label, seat, data } of input.seats) {
		let path: string | null = null;
		try {
			path = (await input.observe({ ...seat, windowKey: "" }, io)).sessionFile;
		} catch {
			path = null;
		}
		if (userEntryObserved({ path, data, io })) return label;
	}
	return null;
}

/**
 * Classify a set of dispatched-but-unproven first deliveries. Returns the
 * confirmed-liveness seat label and its row when a journal holds the USER
 * entry, else null so the caller keeps the explicit UNPROVEN refusal.
 */
async function classifyUnproven(input: {
	unproven: UnprovenDelivery[];
	io: TernObserverIo | undefined;
	observe: (seat: TernSeatBinding, io: TernObserverIo) => Promise<{ sessionFile: string | null }>;
}): Promise<{ live: string; entry: UnprovenDelivery } | null> {
	if (input.unproven.length === 0) return null;
	const live = await confirmSeatLiveness({
		seats: input.unproven.map((entry) => ({ label: entry.label, seat: entry.seat, data: entry.data })),
		io: input.io,
		observe: input.observe,
	});
	if (live === null) return null;
	const entry = input.unproven.find((row) => row.label === live);
	return entry === undefined ? null : { live, entry };
}

/** Minimal receipt surface this module updates on a PARTIAL outcome. */
export interface PartialReceipt {
	state?: string;
	delivery?: { confirmed: string; unproven: string };
	/** ProjectAddReceipt files: postimages are refreshed before the PARTIAL write. */
	files?: { path: string; before: string | null; after: string | null }[];
}

/** A worker/director seat whose orientation the caller has already gate-checked. */
export interface FirstSeatDelivery {
	label: string;
	code: string;
	agent: string;
	pane: string;
	text: string;
}

/**
 * Deliver the director goal and each worker orientation, then resolve any that
 * stayed unproven. The caller passes the checked seats; a worker seat is
 * gate-checked (fleet wake) right before its own delivery. Returns the PARTIAL
 * report when a seat's own USER entry proves liveness, or the first UNPROVEN
 * code otherwise. Adoption is never settled without proof.
 */
export async function deliverFirstSeats(input: {
	seats: FirstSeatDelivery[];
	session: string;
	repo: string;
	io: TernObserverIo | undefined;
	observe: (seat: TernSeatBinding, io: TernObserverIo) => Promise<{ sessionFile: string | null }>;
	pollMs: number;
	deadlineMs: number;
	wait?: (ms: number) => Promise<void>;
	gate: (seat: FirstSeatDelivery) => { code: string; detail: string } | null;
	receipt: PartialReceipt;
	receiptPath: string;
}): Promise<{ kind: "ok" } | { kind: "blocked"; code: string; detail: string } | { kind: "partial"; code: string; detail: string; remediation: string } | { kind: "unproven"; code: string; detail: string }> {
	const unproven: UnprovenDelivery[] = [];
	for (const seat of input.seats) {
		const held = input.gate(seat);
		if (held !== null) return { kind: "blocked", code: held.code, detail: held.detail };
		const delivered = await deliverFirstSeatGoal({
			seat: { session: input.session, pane: seat.pane, cwd: input.repo }, text: seat.text, ...(input.io === undefined ? {} : { io: input.io }),
			observe: input.observe, pollMs: input.pollMs, deadlineMs: input.deadlineMs, ...(input.wait === undefined ? {} : { wait: input.wait }),
		});
		if (delivered.status === "OK") continue;
		// A zero-send refusal is never a liveness candidate and is never masked:
		// the seat was not delivered to, so report the refusal's own code.
		if (delivered.status === "REFUSED") {
			return { kind: "unproven", code: seat.code, detail: `${seat.label} has no consumption proof: ${delivered.detail}` };
		}
		// Dispatched but unproven: no later seat is delivered to (the run stops at
		// the first unproven delivery, exactly as it did before this path existed).
		unproven.push({ label: seat.label, code: seat.code, seat: { session: input.session, pane: seat.pane, cwd: input.repo }, data: seat.text, detail: delivered.detail });
		break;
	}
	if (unproven.length === 0) return { kind: "ok" };
	return reportUnproven({ unproven, io: input.io, observe: input.observe, receipt: input.receipt, receiptPath: input.receiptPath });
}

/**
 * Resolve the unproven first deliveries into either a PARTIAL report (a seat's
 * own USER entry proves liveness; the receipt is stamped and adoption stays
 * unproven) or a plain UNPROVEN failure code. Returns a discriminated result
 * the caller maps to its own failure shape.
 */
export async function reportUnproven(input: {
	unproven: UnprovenDelivery[];
	io: TernObserverIo | undefined;
	observe: (seat: TernSeatBinding, io: TernObserverIo) => Promise<{ sessionFile: string | null }>;
	receipt: PartialReceipt;
	receiptPath: string;
}): Promise<{ kind: "partial"; code: string; detail: string; remediation: string } | { kind: "unproven"; code: string; detail: string }> {
	const classified = await classifyUnproven({ unproven: input.unproven, io: input.io, observe: input.observe });
	if (classified === null) {
		const first = input.unproven[0]!;
		return { kind: "unproven", code: first.code, detail: `${first.label} has no consumption proof: ${first.detail}` };
	}
	input.receipt.state = "PARTIAL";
	input.receipt.delivery = { confirmed: classified.live, unproven: input.unproven.map((row) => row.label).join(", ") };
	// The fleet-watch placeholder patch happens after the receipt's first file
	// snapshot, so refresh every postimage now; undo compares these bytes.
	for (const file of input.receipt.files ?? []) {
		try {
			file.after = readFileSync(file.path).toString("base64");
		} catch {
			file.after = null;
		}
	}
	try {
		atomicReplaceBytes(input.receiptPath, Buffer.from(JSON.stringify(input.receipt, null, 2) + "\n"), { mode: 0o600, durability: "full" });
	} catch { /* receipt keeps its written bytes; the caller still reports the state */ }
	return {
		kind: "partial", code: classified.entry.code,
		detail: `${classified.entry.label} delivered (USER entry present in the new session file) but adoption is unproven: ${classified.entry.detail}`,
		remediation: `The seats are live; inspect each seat, then project add --undo or deliver the goal by hand; the session entry carries the created panes.`,
	};
}

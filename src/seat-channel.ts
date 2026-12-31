// seat-channel.ts — NATIVESEND1a (ompkit-5197gm.8).
//
// The sender half of the kit-seat request channel: a repo send writes exactly
// one request file into the addressed seat's inbox (extensions/kit-seat.ts
// drains it through pi.sendMessage) and reads the typed receipt that names
// schema, request id, nonce, pane id and the sha256 of the exact request
// bytes. No pane typing, no composer marker, no retries: a missing receipt
// is NOT_DELIVERED with a recovery copy, never a resend.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
	SEAT_AGENT_IDENTITY_SCHEMA, SEAT_MAX_RECEIPT_BYTES, SEAT_MAX_REQUEST_BYTES, SEAT_OK,
	seatAgentBinding, seatAgentIdentityPath, seatAgentName, seatInboxDir, seatReceiptPath, seatRequestPath,
	seatStateDir, sha256Hex, type SeatReceipt, type SeatRecord, type SeatRequest,
} from "../extensions/kit-seat.ts";
import { gateFleetWake, livesetProject, type FleetLiveset } from "./fleet-liveset.ts";
import { readLocalArtifact, strictJson } from "./kitlib/artifact.ts";
import { readSeatState } from "./plane-tern.ts";
import { isRecord } from "./type-guards.ts";

/** Named no-seat refusal code: the pane is a bare shell or has no fresh seat record. */
export const NO_SEAT = "NO_SEAT";
/** The request was written, no receipt arrived before the deadline. */
export const SEAT_RECEIPT_TIMEOUT = "SEAT_RECEIPT_TIMEOUT";
/** The seat accepted the request but no delivery event was observed by the deadline. */
export const SEAT_ACCEPTED_UNOBSERVED = "SEAT_ACCEPTED_UNOBSERVED";
/** The content does not fit the request envelope bound. */
export const SEAT_REQUEST_TOO_LARGE = "SEAT_REQUEST_TOO_LARGE";
/** The seat record cannot name the bound session the request must carry. */
export const SEAT_RECORD_INVALID = "SEAT_RECORD_INVALID";
export const SEAT_REQUEST_WRITE_FAILED = "SEAT_REQUEST_WRITE_FAILED";

const SEAT_SCAN_FILE_BYTES = 1024 * 1024;
/** Request envelope overhead reserved before the content bound check. */
const REQUEST_ENVELOPE_BYTES = 4096;

export type SeatRecordLookup =
	| { status: "FRESH"; record: SeatRecord; recordPath: string }
	| { status: "MISSING"; reason: string };

export function seatChannelStateDir(env: Readonly<Record<string, string | undefined>>, home: string = homedir()): string {
	return seatStateDir(home, env);
}

/** Pane aliases accepted for a seat record: `%N`, `N`, `tern:N`. */
function paneAliases(pane: string): string[] {
	const aliases: string[] = [];
	const add = (value: string): void => {
		const trimmed = value.trim();
		if (trimmed !== "" && !aliases.includes(trimmed)) aliases.push(trimmed);
	};
	add(pane);
	const withoutTern = pane.startsWith("tern:") ? pane.slice("tern:".length) : pane;
	add(withoutTern);
	add(withoutTern.startsWith("%") ? withoutTern.slice(1) : withoutTern);
	return aliases;
}

/**
 * Find a fresh seat record for the addressed pane. Each candidate record is
 * validated through readSeatState (schema, identity, freshness), never through
 * an ad-hoc age constant; only an OK reader result is FRESH.
 */
export function findSeatRecordForPane(
	stateDir: string,
	pane: string,
	opts: { now?: () => number; cwd?: string; maxAgeMs?: number } = {},
): SeatRecordLookup {
	const aliases = paneAliases(pane);
	let names: string[];
	try {
		names = readdirSync(join(stateDir, "records")).sort();
	} catch {
		return { status: "MISSING", reason: "SEAT_RECORD_UNAVAILABLE" };
	}
	let reason = "SEAT_RECORD_UNAVAILABLE";
	for (const name of names) {
		if (!name.endsWith(".json")) continue;
		let raw: string;
		try {
			const path = join(stateDir, "records", name);
			const stat = statSync(path);
			if (!stat.isFile() || stat.size > SEAT_SCAN_FILE_BYTES) continue;
			raw = readFileSync(path, "utf8");
		} catch {
			reason = "SEAT_RECORD_INVALID";
			continue;
		}
		let candidate: Record<string, unknown> | null = null;
		try {
			const parsed: unknown = JSON.parse(raw);
			candidate = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
				? parsed as Record<string, unknown> : null;
		} catch {
			candidate = null;
		}
		if (candidate === null) {
			reason = "SEAT_RECORD_INVALID";
			continue;
		}
		const paneId = typeof candidate.pane_id === "string" ? candidate.pane_id : null;
		if (paneId === null || !aliases.includes(paneId)) continue;
		const sessionFile = typeof candidate.session_file === "string" ? candidate.session_file : null;
		const state = readSeatState(
			{ sessionFile, paneId, ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }) },
			{
				stateDir,
				...(opts.now === undefined ? {} : { now: opts.now }),
				...(opts.maxAgeMs === undefined ? {} : { maxAgeMs: opts.maxAgeMs }),
			},
		);
		if (state.status === "OK") {
			return { status: "FRESH", record: state.record, recordPath: state.recordPath };
		}
		if (reason === "SEAT_RECORD_UNAVAILABLE" || state.reason !== "SEAT_RECORD_UNAVAILABLE") reason = state.reason;
	}
	return { status: "MISSING", reason };
}

type FreshSeat = Extract<SeatRecordLookup, { status: "FRESH" }>;

/** Trust only an identity published for this exact fresh native seat record. */
function readBoundSeatAgent(seat: FreshSeat): string | null {
	const binding = seatAgentBinding(seat.record);
	if (binding === null) return null;
	const path = seatAgentIdentityPath(seat.recordPath);
	try {
		const artifact = readLocalArtifact(path, { allowedRoot: dirname(seat.recordPath), maxBytes: 16 * 1024 });
		const identity = strictJson(artifact.bytes, { path, maxDepth: 2 });
		if (!isRecord(identity) || identity.schema !== SEAT_AGENT_IDENTITY_SCHEMA
			|| Object.entries(binding).some(([key, value]) => identity[key] !== value)) return null;
		return seatAgentName(identity.agent);
	} catch {
		return null;
	}
}

/** A pane rule cannot authorize while a same-project agent rule is unresolved. */
export function gateSeatChannelSend(policy: FleetLiveset, seat: FreshSeat, address: string, opts: { log?: (line: string) => void } = {}) {
	const project = livesetProject(seat.record.repo);
	for (const row of policy.rows.values()) {
		if (row.project !== project || row.agent === undefined) continue;
		const agent = readBoundSeatAgent(seat);
		return gateFleetWake(policy, { project, seat: address, agent }, { action: "send", incomplete: agent === null, ...opts });
	}
	return gateFleetWake(policy, { project, seat: address }, { action: "send", ...opts });
}

export type WriteSeatRequestResult =
	| { ok: true; requestId: string; nonce: string; requestPath: string; receiptPath: string; rawBytes: Buffer; sha256: string }
	| { ok: false; code: string; detail: string };

/** Build and atomically publish one kit-seat message request (schema 1). */
export function writeSeatMessageRequest(input: {
	stateDir: string;
	record: SeatRecord;
	content: string;
	deliverAs?: "followUp" | "steer" | "nextTurn" | "aside";
	triggerTurn?: boolean;
	display?: boolean;
	now?: () => number;
}): WriteSeatRequestResult {
	const { record } = input;
	if (typeof record.pane_id !== "string" || record.pane_id === ""
		|| typeof record.session_id !== "string"
		|| typeof record.session_file !== "string" || record.session_file === ""
		|| typeof record.repo !== "string" || record.repo === "") {
		return { ok: false, code: SEAT_RECORD_INVALID, detail: "seat record lacks a bound pane, repo, session id or session file; no request written" };
	}
	if (Buffer.byteLength(input.content, "utf8") > SEAT_MAX_REQUEST_BYTES - REQUEST_ENVELOPE_BYTES) {
		return { ok: false, code: SEAT_REQUEST_TOO_LARGE, detail: `content exceeds the ${SEAT_MAX_REQUEST_BYTES}-byte request bound; no request written` };
	}
	const now = input.now ?? Date.now;
	const created = now();
	const requestId = `send-${Math.max(0, Math.floor(created)).toString(36)}-${randomBytes(6).toString("hex")}`;
	const nonce = randomBytes(16).toString("hex");
	const request: SeatRequest = {
		schema: 1,
		request_id: requestId,
		nonce,
		repo: record.repo,
		session_id: record.session_id,
		session_file: record.session_file,
		pane_id: record.pane_id,
		kind: "message",
		payload: {
			content: input.content,
			deliverAs: input.deliverAs ?? "followUp",
			triggerTurn: input.triggerTurn ?? true,
			display: input.display ?? true,
		},
		created_at: created,
	};
	const rawBytes = Buffer.from(JSON.stringify(request), "utf8");
	if (rawBytes.byteLength > SEAT_MAX_REQUEST_BYTES) {
		return { ok: false, code: SEAT_REQUEST_TOO_LARGE, detail: `request exceeds the ${SEAT_MAX_REQUEST_BYTES}-byte inbox bound; no request written` };
	}
	const requestPath = seatRequestPath(input.stateDir, record.pane_id, requestId);
	const receiptPath = seatReceiptPath(input.stateDir, record.pane_id, requestId);
	const tmpPath = join(seatInboxDir(input.stateDir, record.pane_id), `.${requestId}.${randomBytes(4).toString("hex")}.tmp`);
	try {
		mkdirSync(seatInboxDir(input.stateDir, record.pane_id), { recursive: true, mode: 0o700 });
		writeFileSync(tmpPath, rawBytes, { mode: 0o600 });
		renameSync(tmpPath, requestPath);
	} catch {
		try { rmSync(tmpPath, { force: true }); } catch {}
		return { ok: false, code: SEAT_REQUEST_WRITE_FAILED, detail: "request file could not be written to the seat inbox; no request written" };
	}
	return { ok: true, requestId, nonce, requestPath, receiptPath, rawBytes, sha256: sha256Hex(rawBytes) };
}

export interface SeatReceiptExpectation {
	requestId: string;
	nonce: string;
	paneId: string;
	payloadSha256: string;
}

/** Read a receipt only when every identity field matches the exact request bytes. */
export function readSeatReceipt(path: string, expected: SeatReceiptExpectation): SeatReceipt | null {
	try {
		const stat = statSync(path);
		if (!stat.isFile() || stat.size > SEAT_MAX_RECEIPT_BYTES) return null;
		const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
		const receipt = parsed as Record<string, unknown>;
		if (receipt.schema !== 1) return null;
		if (receipt.request_id !== expected.requestId) return null;
		if (receipt.nonce !== expected.nonce) return null;
		if (receipt.pane_id !== expected.paneId) return null;
		if (receipt.payload_sha256 !== expected.payloadSha256) return null;
		return parsed as SeatReceipt;
	} catch {
		return null;
	}
}

export type SeatChannelOutcome =
	| { status: "DELIVERED"; code: string; sends: 1; detail: string; requestId: string; receiptPath: string; receipt: SeatReceipt }
	| { status: "REFUSED"; code: string; sends: 0; detail: string; requestId: string | null; receiptPath: string | null; receipt: SeatReceipt | null }
	| { status: "PENDING"; code: typeof SEAT_ACCEPTED_UNOBSERVED; sends: 1; detail: string; requestId: string; requestPath: string; receiptPath: string; receipt: SeatReceipt }
	| { status: "NOT_DELIVERED"; code: typeof SEAT_RECEIPT_TIMEOUT; sends: 1; detail: string; requestId: string; requestPath: string; receiptPath: string; receipt: null };

/**
 * Write one request and wait for its typed receipt until the deadline.
 * DELIVERED requires an observed delivery; a refusal/reconcile or any
 * non-ok receipt is REFUSED with zero sends; accepted-but-unobserved is
 * PENDING; no receipt is NOT_DELIVERED with the request file kept.
 */
export async function sendSeatChannelMessage(input: {
	stateDir: string;
	record: SeatRecord;
	content: string;
	pollMs: number;
	deadlineMs: number;
	wait: (ms: number) => Promise<void>;
	now: () => number;
}): Promise<SeatChannelOutcome> {
	const written = writeSeatMessageRequest({
		stateDir: input.stateDir, record: input.record, content: input.content,
		deliverAs: "followUp", triggerTurn: true, display: true, now: input.now,
	});
	if (!written.ok) {
		return { status: "REFUSED", code: written.code, sends: 0, detail: written.detail,
			requestId: null, receiptPath: null, receipt: null };
	}
	const paneId = input.record.pane_id as string;
	const expected: SeatReceiptExpectation = {
		requestId: written.requestId, nonce: written.nonce, paneId, payloadSha256: written.sha256,
	};
	const deadline = input.now() + input.deadlineMs;
	const maxPolls = Math.max(1, Math.ceil(input.deadlineMs / Math.max(1, input.pollMs))) + 1;
	let polls = 0;
	let last: SeatReceipt | null = null;
	for (;;) {
		polls++;
		const receipt = readSeatReceipt(written.receiptPath, expected);
		if (receipt !== null) {
			last = receipt;
			if (receipt.status === "delivered" && receipt.ok === true && receipt.code === SEAT_OK) {
				const observed = typeof receipt.observed === "string" && receipt.observed !== "" ? receipt.observed : "delivered";
				return { status: "DELIVERED", code: "DELIVERED", sends: 1, requestId: written.requestId, receiptPath: written.receiptPath, receipt,
					detail: `kit-seat request ${written.requestId} delivered to seat ${paneId} (${observed} receipt)` };
			}
			if (receipt.status !== "retrying" && receipt.status !== "accepted"
				&& (receipt.status === "refused" || receipt.status === "reconciled" || receipt.ok !== true)) {
				const code = typeof receipt.code === "string" && receipt.code !== "" ? receipt.code : "SEAT_REFUSED";
				return { status: "REFUSED", code, sends: 0, requestId: written.requestId, receiptPath: written.receiptPath, receipt,
					detail: `kit-seat refused request ${written.requestId} for seat ${paneId} (${code})` };
			}
		}
		if (polls >= maxPolls || input.now() >= deadline) break;
		await input.wait(input.pollMs);
	}
	if (last !== null && last.status === "accepted" && last.ok === true) {
		return { status: "PENDING", code: SEAT_ACCEPTED_UNOBSERVED, sends: 1, requestId: written.requestId,
			requestPath: written.requestPath, receiptPath: written.receiptPath, receipt: last,
			detail: `kit-seat accepted request ${written.requestId} for seat ${paneId} but observed no delivery before the deadline (${SEAT_ACCEPTED_UNOBSERVED}); receipt at ${written.receiptPath}` };
	}
	return { status: "NOT_DELIVERED", code: SEAT_RECEIPT_TIMEOUT, sends: 1, requestId: written.requestId,
		requestPath: written.requestPath, receiptPath: written.receiptPath, receipt: null,
		detail: `no kit-seat receipt for request ${written.requestId} before the deadline (${SEAT_RECEIPT_TIMEOUT}); request path ${written.requestPath}; never resent` };
}

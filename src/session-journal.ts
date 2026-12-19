import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync } from "node:fs";
import { isAbsolute } from "node:path";
import { readInto } from "./kitlib/positioned-read.ts";

/** Whole-file parse cap; larger session files use progressively widened tail reads. */
export const MAX_SESSION_BYTES = 64 * 1024 * 1024;
/** Initial window for an over-cap session file; widen only when branch proof needs older records. */
export const SESSION_TAIL_WINDOW_BYTES = 8 * 1024 * 1024;
/** Head read for the session header (one record cap; live headers end within 653 bytes). */
export const SESSION_HEAD_BYTES = 64 * 1024;
const MAX_SESSION_RECORDS = 200_000;
const TERMINAL_STOP_REASONS: Record<string, true> = {
	stop: true,
	length: true,
	error: true,
	aborted: true,
};

export type SessionJournalResult =
	| {
		status: "KNOWN";
		sessionId: string;
		cwd: string;
		leafId: string;
		/** File size the decision read up to. */
		cursorBytes: number;
		/** Whole-file parse: sha256 of the file. Tail decision: the view fingerprint (inode, size, head, window). */
		sessionSha256: string;
		terminalAssistantStop: boolean;
		lastMessageRole: string;
		unresolvedAsyncTool: boolean;
		oracleBusy: boolean | null;
		/** Null for a whole-file parse; how a bounded tail decided otherwise. */
		window: SessionWindowInfo | null;
	}
	| { status: "UNKNOWN"; reason: string };

interface SessionReadStep {
	startBytes: number;
	bytesRead: number;
}

/** How a tail decision was read. Unless the state is anchored and the leaf proven, the result only ever reports
 * a not-idle verdict (oracleBusy null): tool calls and async jobs before the cut are unseen, so
 * `unresolvedAsyncTool` and `terminalAssistantStop` are then lower bounds read from the window alone. */
export interface SessionWindowInfo {
	/** File offset of the first complete record parsed after the cut. */
	startBytes: number;
	/** Bytes the view holds: head plus tail window. */
	bytesRead: number;
	/** The active branch reached its root or an omp process-exit checkpoint inside the window. */
	anchored: boolean;
	/** The window holds the whole body or the last `model_usage.activeLeafId` pin. */
	leafProven: boolean;
	/** Actual positioned-read bytes for each progressively widened window. */
	readSteps?: readonly SessionReadStep[];
}

/** A session file as read: whole (tailStart 0, from text) or a bounded tail of one inode. */
export interface SessionJournalView {
	/** Bytes [0, head.length), at most SESSION_HEAD_BYTES: the leading title and session header. */
	head: Buffer;
	/** Bytes [tailStart, fileSize). */
	tail: Buffer;
	tailStart: number;
	fileSize: number;
	/** `dev:ino` of the file read; null for a text read that does not report it. */
	identity: string | null;
	/** Change fingerprint: sha256 of the text for a whole read, else of identity, size, head and tail. */
	sha256: string;
	/** Tail read only: the byte just before `tailStart` is a newline, so a record starts exactly at the cut. */
	cutAtRecord?: boolean;
	/** Tail read only, on request: bytes [start, start + bytes.length) of the same snapshot, for a proof key whose
	 * pinned prefix lies before the tail (see readSessionTail's `proof`). */
	proofRange?: { start: number; bytes: Buffer };
	/** Each positioned read attempted before this snapshot's branch could be decided. */
	readSteps?: readonly SessionReadStep[];
}

/** A proof key's pinned range: bytes [start, cursor) plus the entries just after the cursor. */
export interface SessionProofRange {
	start: number;
	cursor: number;
}

export type SessionDecision = "IDLE" | "BUSY" | "UNKNOWN";

/** Real OMP v3 metadata records: chain topology only, never verdicts. Unknown types still refuse. */
const METADATA_TYPES: Record<string, true> = {
	model_change: true, custom: true, thinking_level_change: true, credential_pin: true, title_change: true,
	ttsr_injection: true, label: true, service_tier_change: true, session_init: true,
};
/** OMP v3 records that change model context without a role message (an extension message can start a turn,
 * a compaction can precede an auto-retry); one ending the branch leaves the oracle with no verdict. */
const CONTEXT_TYPES: Record<string, true> = {
	custom_message: true, compaction: true, branch_summary: true, reset_boundary: true,
};
/** OMP async job outcomes; a running tool result is settled only by an `async-result` delivery naming its job. */
const TERMINAL_JOB_STATES: Record<string, true> = { completed: true, failed: true, cancelled: true };
interface DeliveredJob { jobId: string; status: string }
interface JournalEntry {
	id: string;
	parentId: string | null;
	type: "message" | "tool_result" | "mode_change" | "model_usage" | "metadata" | "context";
	role: string | null;
	stopReason: string | null;
	toolCallIds: string[];
	toolCallId: string | null;
	asyncState: string | null;
	activeLeafId: string | null;
	offset: number;
	/** Job id a running async tool result waits on. */
	asyncJobId?: string | undefined;
	/** Jobs an `async-result` custom_message delivers; "malformed" when its details do not name them. */
	deliveredJobs?: readonly DeliveredJob[] | "malformed" | undefined;
	/** A process-exit checkpoint: the tool calls omp recorded pending when it disposed the session. */
	checkpoint?: ExitCheckpoint | undefined;
}
interface ExitCheckpoint { pending: readonly string[]; idless: boolean }

function objectValue(value: unknown): Record<string, unknown> | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
	return value as Record<string, unknown>;
}

/** Resolve the two tool-call id spellings; conflicting aliases refuse the record. */
function toolResultId(primary: unknown, alias: unknown): { id: string | null } | { conflict: true } {
	const first = typeof primary === "string" && primary ? primary : null;
	const second = typeof alias === "string" && alias ? alias : null;
	if (first !== null && second !== null && first !== second) return { conflict: true };
	return { id: first ?? second };
}

function parseJournalEntry(raw: Record<string, unknown>, offset: number): JournalEntry | null {
	const type = raw.type;
	if (type === "title") return null;
	if (typeof raw.id !== "string" || !raw.id) return null;
	const parentId = raw.parentId === null || raw.parentId === undefined ? null
		: typeof raw.parentId === "string" ? raw.parentId : undefined;
	if (parentId === undefined) return null;
	if (type === "model_usage") {
		return { id: raw.id, parentId, type, role: null, stopReason: null, toolCallIds: [], toolCallId: null,
			asyncState: null, activeLeafId: typeof raw.activeLeafId === "string" ? raw.activeLeafId : null, offset };
	}
	if (type === "message") {
		const message = objectValue(raw.message);
		if (!message || typeof message.role !== "string") return null;
		const toolCallIds: string[] = [];
		if (Array.isArray(message.toolCallIds)) {
			for (const value of message.toolCallIds) {
				if (typeof value !== "string" || !value) return null;
				toolCallIds.push(value);
			}
		}
		if (Array.isArray(message.content)) {
			for (const rawBlock of message.content) {
				const block = objectValue(rawBlock);
				if (!block || (block.type !== "toolCall" && block.type !== "tool_call")) continue;
				const id = typeof block.id === "string" ? block.id : block.toolCallId;
				if (typeof id !== "string" || !id) return null;
				if (!toolCallIds.includes(id)) toolCallIds.push(id);
			}
		}
		if (message.role === "toolResult") {
			const resolved = toolResultId(message.toolCallId, message.callId);
			if ("conflict" in resolved) return null;
			const toolCallId = resolved.id;
			const details = objectValue(message.details);
			const async = details ? objectValue(details.async) : null;
			return { id: raw.id, parentId, type: "tool_result", role: "toolResult", stopReason: null,
				toolCallIds: [], toolCallId, asyncState: async && typeof async.state === "string" ? async.state : null,
				activeLeafId: null, offset, asyncJobId: async && typeof async.jobId === "string" && async.jobId ? async.jobId : undefined };
		}
		return { id: raw.id, parentId, type, role: message.role,
			stopReason: typeof message.stopReason === "string" ? message.stopReason : null,
			toolCallIds, toolCallId: null, asyncState: null, activeLeafId: null, offset };
	}
	if (type === "tool_result" || type === "toolResult") {
		const resolved = toolResultId(raw.toolCallId, raw.callId);
		if ("conflict" in resolved) return null;
		const toolCallId = resolved.id;
		const details = objectValue(raw.details);
		const async = details ? objectValue(details.async) : null;
		return { id: raw.id, parentId, type: "tool_result", role: "toolResult", stopReason: null,
			toolCallIds: [], toolCallId, asyncState: async && typeof async.state === "string" ? async.state : null,
			activeLeafId: null, offset, asyncJobId: async && typeof async.jobId === "string" && async.jobId ? async.jobId : undefined };
	}
	if (type === "mode_change") {
		return { id: raw.id, parentId, type, role: null, stopReason: null, toolCallIds: [], toolCallId: null,
			asyncState: null, activeLeafId: null, offset };
	}
	if (typeof type === "string" && METADATA_TYPES[type] === true) {
		return { id: raw.id, parentId, type: "metadata", role: null, stopReason: null, toolCallIds: [],
			toolCallId: null, asyncState: null, activeLeafId: null, offset,
			checkpoint: type === "custom" && raw.customType === "session_exit" ? exitCheckpoint(raw.data) : undefined };
	}
	if (typeof type === "string" && CONTEXT_TYPES[type] === true) {
		return { id: raw.id, parentId, type: "context", role: type, stopReason: null, toolCallIds: [],
			toolCallId: null, asyncState: null, activeLeafId: null, offset,
			deliveredJobs: type === "custom_message" && raw.customType === "async-result" ? deliveredJobs(raw.details) : undefined };
	}
	return null;
}

function deliveredJobs(rawDetails: unknown): readonly DeliveredJob[] | "malformed" {
	const jobs = objectValue(rawDetails)?.jobs;
	if (!Array.isArray(jobs)) return "malformed";
	const delivered: DeliveredJob[] = [];
	for (const rawJob of jobs) {
		const job = objectValue(rawJob);
		if (!job || typeof job.jobId !== "string" || !job.jobId || typeof job.status !== "string") return "malformed";
		delivered.push({ jobId: job.jobId, status: job.status });
	}
	return delivered;
}

/** A process-exit checkpoint, or undefined when the record is not one. omp writes `session_exit` with reason
 * "dispose" (kind "normal") only from AgentSession#doDispose, which then cancels every async job the process owns
 * (pi-coding-agent session/agent-session.ts #disposeOwnedAsyncJobs), and its `pendingToolCalls` is omp's own
 * pending set for the branch at that moment. Signal exits ("sigint", "sigterm") come from a postmortem hook that
 * need not end the process (live: a job started before a sigint exit was delivered after it), so they never settle
 * a job; neither does a dispose record whose pending list is malformed. */
function exitCheckpoint(rawData: unknown): ExitCheckpoint | undefined {
	const data = objectValue(rawData);
	if (!data || data.reason !== "dispose" || data.kind !== "normal") return undefined;
	if (data.pendingToolCalls === undefined) return { pending: [], idless: false };
	if (!Array.isArray(data.pendingToolCalls)) return undefined;
	const pending: string[] = [];
	let idless = false;
	for (const rawCall of data.pendingToolCalls) {
		const call = objectValue(rawCall);
		if (!call || typeof call.toolName !== "string") return undefined;
		if (call.toolCallId === undefined) idless = true;
		else if (typeof call.toolCallId === "string" && call.toolCallId) pending.push(call.toolCallId);
		else return undefined;
	}
	return { pending, idless };
}

/**
 * The active leaf. OMP's latest `model_usage.activeLeafId` hint names the leaf when it was written, but the branch
 * keeps growing below it (SENDFAST1, ompkit-fp72.135.3.84: a hint written beside a forked usage entry stayed the
 * "leaf" for the rest of the session). From the hint the walk follows the unique child chain to its tip and stops
 * at the first fork: a fork never resolves to either branch. Hint-carrying usage entries are metadata about the
 * leaf, never part of the chain.
 */
function activeLeaf(entries: readonly JournalEntry[], byId: ReadonlyMap<string, JournalEntry>): string | null {
	let selected: string | null = null;
	for (const entry of entries) if (entry.type === "model_usage" && entry.activeLeafId !== null) selected = entry.activeLeafId;
	if (selected !== null) {
		if (!byId.has(selected)) return null;
		const children = new Map<string, string[]>();
		for (const entry of entries) {
			if (entry.parentId === null || (entry.type === "model_usage" && entry.activeLeafId !== null)) continue;
			const siblings = children.get(entry.parentId);
			if (siblings) siblings.push(entry.id);
			else children.set(entry.parentId, [entry.id]);
		}
		const seen = new Set<string>([selected]);
		for (let next = children.get(selected); next !== undefined && next.length === 1 && !seen.has(next[0]!); next = children.get(selected)) {
			selected = next[0]!;
			seen.add(selected);
		}
		return selected;
	}
	const parents = new Set(entries.map((entry) => entry.parentId).filter((id): id is string => id !== null));
	const leaves = entries.filter((entry) => !parents.has(entry.id)).map((entry) => entry.id);
	return leaves.length === 1 ? leaves[0]! : null;
}

function activeBranch(leafId: string, byId: ReadonlyMap<string, JournalEntry>): JournalEntry[] | null {
	const branch: JournalEntry[] = [];
	const seen = new Set<string>();
	let current: string | null = leafId;
	while (current !== null) {
		if (seen.has(current)) return null;
		seen.add(current);
		const entry = byId.get(current);
		if (!entry) return null;
		branch.push(entry);
		current = entry.parentId;
	}
	branch.reverse();
	return branch;
}

interface JournalScan { sessionId: string | null; cwd: string | null; entries: JournalEntry[]; byId: Map<string, JournalEntry> }

/** Optional projection shares the validated bounded scan; ordinary state observers allocate nothing extra. */
export interface SessionJournalProjection {
	record(row: Readonly<Record<string, unknown>>, startBytes: number, bytes: number): void;
	branch(ids: ReadonlySet<string>): void;
}

/** The identity of a valid OMP v3 session header record, else null. */
function sessionHeader(raw: Record<string, unknown>): { id: string; cwd: string } | null {
	if (typeof raw.id !== "string" || !raw.id || typeof raw.cwd !== "string" || !isAbsolute(raw.cwd)
		|| (raw.version !== undefined && raw.version !== 3)) return null;
	return { id: raw.id, cwd: raw.cwd };
}

/** Decode the newline-terminated records of `text` (starting at file offset `base`) into `scan`; null on
 * success, else the refusal reason. */
function scanRecords(text: string, base: number, scan: JournalScan, projection?: SessionJournalProjection): string | null {
	let offset = base;
	const lines = text.split("\n");
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index]!;
		const start = offset;
		offset += Buffer.byteLength(line, "utf8") + (index < lines.length - 1 ? 1 : 0);
		if (!line) continue;
		let decoded: unknown;
		try { decoded = JSON.parse(line) as unknown; }
		catch { return "MALFORMED_RECORD"; }
		const raw = objectValue(decoded);
		if (!raw || typeof raw.type !== "string") return "INVALID_RECORD";
		if (raw.type === "title") continue;
		if (raw.type === "session") {
			const header = scan.sessionId === null && scan.entries.length === 0 ? sessionHeader(raw) : null;
			if (header === null) return "INVALID_SESSION_HEADER";
			scan.sessionId = header.id;
			scan.cwd = header.cwd;
			continue;
		}
		if (scan.sessionId === null) return "SESSION_HEADER_MISSING";
		const entry = parseJournalEntry(raw, start);
		if (!entry || scan.byId.has(entry.id)) return "INVALID_OR_DUPLICATE_ENTRY";
		scan.entries.push(entry);
		scan.byId.set(entry.id, entry);
		if (scan.entries.length > MAX_SESSION_RECORDS) return "SESSION_RECORD_LIMIT";
		projection?.record(raw, start, offset - start - 1);
	}
	return null;
}

interface BranchState {
	lastMessageRole: string | null;
	latestAssistant: JournalEntry | undefined;
	pendingTools: Set<string>;
	unresolvedAsyncWithoutId: boolean;
	unsupportedAsyncState: boolean;
	/** A root or a process-exit checkpoint fixed every earlier tool call and async job. */
	anchored: boolean;
}

/** Replay a branch, or the in-window suffix of one, in order. */
function evaluateBranch(branch: readonly JournalEntry[], rooted: boolean): BranchState {
	const state: BranchState = { lastMessageRole: null, latestAssistant: undefined, pendingTools: new Set(),
		unresolvedAsyncWithoutId: false, unsupportedAsyncState: false, anchored: rooted };
	const runningJobs = new Map<string, string>();
	for (const entry of branch) {
		if (entry.checkpoint !== undefined) {
			// Dead-by-restart: the exiting process cancelled every async job it owned, and a job id reused after
			// it names a new job. omp's own pending list at exit replaces the replayed one.
			state.pendingTools = new Set(entry.checkpoint.pending);
			runningJobs.clear();
			state.unresolvedAsyncWithoutId = entry.checkpoint.idless;
			state.unsupportedAsyncState = false;
			state.anchored = true;
		}
		if (entry.type === "message" || entry.type === "context") {
			state.lastMessageRole = entry.role;
			if (entry.role === "assistant") state.latestAssistant = entry;
		}
		if (entry.type === "message" && entry.role === "assistant") {
			for (const id of entry.toolCallIds) state.pendingTools.add(id);
		}
		if (entry.type === "tool_result") {
			if (entry.asyncState === "running" || entry.asyncState === "pending") {
				if (entry.toolCallId !== null) {
					state.pendingTools.add(entry.toolCallId);
					if (entry.asyncJobId !== undefined) runningJobs.set(entry.asyncJobId, entry.toolCallId);
				} else state.unresolvedAsyncWithoutId = true;
			} else if (entry.asyncState === null || entry.asyncState === "completed" || entry.asyncState === "cancelled") {
				if (entry.toolCallId !== null) state.pendingTools.delete(entry.toolCallId);
			} else state.unsupportedAsyncState = true;
		}
		if (entry.deliveredJobs === "malformed") state.unsupportedAsyncState = true;
		else if (entry.deliveredJobs !== undefined) {
			for (const job of entry.deliveredJobs) {
				if (TERMINAL_JOB_STATES[job.status] !== true) { state.unsupportedAsyncState = true; continue; }
				const toolCallId = runningJobs.get(job.jobId);
				if (toolCallId === undefined) continue;
				state.pendingTools.delete(toolCallId);
				runningJobs.delete(job.jobId);
			}
		}
	}
	return state;
}

interface JournalIdentity {
	sessionId: string;
	cwd: string;
	leafId: string;
	cursorBytes: number;
	sessionSha256: string;
	window: SessionWindowInfo | null;
}

function journalVerdict(state: BranchState, identity: JournalIdentity): SessionJournalResult {
	if (state.unsupportedAsyncState) return { status: "UNKNOWN", reason: "UNSUPPORTED_ASYNC_STATE" };
	const lastMessageRole = state.lastMessageRole;
	if (!lastMessageRole) return { status: "UNKNOWN", reason: "ACTIVE_BRANCH_HAS_NO_MESSAGE" };
	const terminalAssistantStop = state.latestAssistant !== undefined
		&& TERMINAL_STOP_REASONS[state.latestAssistant.stopReason ?? ""] === true;
	const unresolvedAsyncTool = state.unresolvedAsyncWithoutId || state.pendingTools.size > 0;
	const oracleBusy = unresolvedAsyncTool ? null
		: lastMessageRole === "assistant" && terminalAssistantStop ? false
		: lastMessageRole === "user" ? true : null;
	return { status: "KNOWN", sessionId: identity.sessionId, cwd: identity.cwd, leafId: identity.leafId,
		cursorBytes: identity.cursorBytes, sessionSha256: identity.sessionSha256, terminalAssistantStop, lastMessageRole,
		unresolvedAsyncTool, oracleBusy, window: identity.window };
}

/** Parse OMP journal metadata only; message bodies and tool arguments never leave this parser. */
export function parseSessionJournal(text: string): SessionJournalResult {
	return parseWholeJournal(text, Buffer.byteLength(text, "utf8"), createHash("sha256").update(text, "utf8").digest("hex"));
}

function parseWholeJournal(text: string, cursorBytes: number, sessionSha256: string): SessionJournalResult {
	if (!text.endsWith("\n")) return { status: "UNKNOWN", reason: "PARTIAL_RECORD" };
	if (cursorBytes > MAX_SESSION_BYTES) return { status: "UNKNOWN", reason: "SESSION_FILE_TOO_LARGE" };
	const scan: JournalScan = { sessionId: null, cwd: null, entries: [], byId: new Map() };
	const refused = scanRecords(text, 0, scan);
	if (refused !== null) return { status: "UNKNOWN", reason: refused };
	if (scan.sessionId === null || scan.cwd === null) return { status: "UNKNOWN", reason: "SESSION_IDENTITY_MISSING" };
	const leafId = activeLeaf(scan.entries, scan.byId);
	if (leafId === null) return { status: "UNKNOWN", reason: "ACTIVE_BRANCH_UNAVAILABLE" };
	const branch = activeBranch(leafId, scan.byId);
	if (branch === null) return { status: "UNKNOWN", reason: "ACTIVE_BRANCH_INCOMPLETE" };
	return journalVerdict(evaluateBranch(branch, true),
		{ sessionId: scan.sessionId, cwd: scan.cwd, leafId, cursorBytes, sessionSha256, window: null });
}

/** The session header from a view's head: leading titles, then the session record, each newline-terminated. */
function headSessionHeader(head: Buffer): { id: string; cwd: string; bodyStart: number } | { reason: string } {
	let position = 0;
	for (;;) {
		const newline = head.indexOf(0x0a, position);
		if (newline < 0) return { reason: "SESSION_HEADER_BEYOND_HEAD" };
		const line = head.toString("utf8", position, newline);
		position = newline + 1;
		if (!line) continue;
		let raw: Record<string, unknown> | null;
		try { raw = objectValue(JSON.parse(line) as unknown); }
		catch { return { reason: "MALFORMED_RECORD" }; }
		if (!raw || typeof raw.type !== "string") return { reason: "INVALID_RECORD" };
		if (raw.type === "title") continue;
		if (raw.type !== "session") return { reason: "SESSION_HEADER_MISSING" };
		const header = sessionHeader(raw);
		return header === null ? { reason: "INVALID_SESSION_HEADER" } : { ...header, bodyStart: position };
	}
}

/**
 * Decide from a bounded tail (ompkit-774u.1.3): the header comes from the head; records start at the first
 * complete one after the cut (the record after the window's first newline). The answer equals the whole-file
 * parse only when the window proves both halves of it:
 * - the state: the active branch reaches its root, or a process-exit checkpoint that fixes every earlier tool
 *   call and async job, with the branch's last message after the cut;
 * - the leaf: the window holds the whole body, or the last `model_usage.activeLeafId` pin. Without a pin the
 *   window's only leaf is the file's last entry, but a dead-end branch before the cut (omp leaves them: retried
 *   or aborted assistant turns, side `model_usage` and `session_exit` records) makes the whole parse refuse as
 *   ACTIVE_BRANCH_UNAVAILABLE, and the cut hides it.
 * Otherwise the result is never IDLE: a verdict the prefix cannot turn idle (mid-turn, visible pending work) is
 * KNOWN with oracleBusy null, and a settled-looking tail is UNKNOWN (TAIL_STATE_BEYOND_WINDOW, or
 * TAIL_ACTIVE_LEAF_UNPROVEN when only the leaf is missing).
 */
export function parseSessionJournalTail(view: SessionJournalView, projection?: SessionJournalProjection): SessionJournalResult {
	const { head, tail, tailStart, fileSize } = view;
	if (tailStart < 0 || tailStart + tail.length !== fileSize || head.length > fileSize) {
		return { status: "UNKNOWN", reason: "TAIL_READ_INCONSISTENT" };
	}
	if (tail.length === 0 || tail[tail.length - 1] !== 0x0a) return { status: "UNKNOWN", reason: "PARTIAL_RECORD" };
	const header = headSessionHeader(head);
	if ("reason" in header) return { status: "UNKNOWN", reason: header.reason };
	// A record starting exactly at the cut (the byte before it a newline) is complete and in the window.
	const firstRecord = tailStart === 0 || view.cutAtRecord === true ? tailStart : tailStart + tail.indexOf(0x0a) + 1;
	const coversBody = firstRecord <= header.bodyStart;
	const from = Math.max(firstRecord, header.bodyStart);
	const scan: JournalScan = { sessionId: header.id, cwd: header.cwd, entries: [], byId: new Map() };
	const refused = scanRecords(tail.toString("utf8", from - tailStart), from, scan, projection);
	if (refused !== null) return { status: "UNKNOWN", reason: refused };
	if (scan.entries.length === 0) {
		return { status: "UNKNOWN", reason: coversBody ? "ACTIVE_BRANCH_UNAVAILABLE" : "TAIL_WINDOW_HAS_NO_ENTRY" };
	}
	let pinned: string | null = null;
	for (const entry of scan.entries) if (entry.type === "model_usage" && entry.activeLeafId !== null) pinned = entry.activeLeafId;
	if (pinned !== null && !scan.byId.has(pinned) && !coversBody) {
		return { status: "UNKNOWN", reason: "TAIL_ACTIVE_LEAF_BEYOND_WINDOW" };
	}
	const leafId = activeLeaf(scan.entries, scan.byId);
	if (leafId === null) return { status: "UNKNOWN", reason: "ACTIVE_BRANCH_UNAVAILABLE" };
	const suffix: JournalEntry[] = [];
	const seen = new Set<string>();
	let rooted = false;
	for (let current: string | null = leafId; current !== null;) {
		if (seen.has(current)) return { status: "UNKNOWN", reason: "ACTIVE_BRANCH_INCOMPLETE" };
		seen.add(current);
		const entry = scan.byId.get(current);
		if (!entry) {
			if (coversBody) return { status: "UNKNOWN", reason: "ACTIVE_BRANCH_INCOMPLETE" };
			break;
		}
		suffix.push(entry);
		current = entry.parentId;
		rooted = current === null;
	}
	projection?.branch(seen);
	suffix.reverse();
	const state = evaluateBranch(suffix, rooted);
	const identity: JournalIdentity = { sessionId: header.id, cwd: header.cwd, leafId, cursorBytes: fileSize,
		sessionSha256: view.sha256, window: { startBytes: from, bytesRead: head.length + tail.length, anchored: state.anchored,
			leafProven: coversBody || pinned !== null, ...(view.readSteps ? { readSteps: view.readSteps } : {}) } };
	// A checkpoint fixes tools and jobs, but the branch's last message must still be in the window.
	const stateExact = state.anchored && (rooted || state.lastMessageRole !== null);
	if (stateExact && (coversBody || pinned !== null)) return journalVerdict(state, identity);
	if (state.unsupportedAsyncState) return { status: "UNKNOWN", reason: "UNSUPPORTED_ASYNC_STATE" };
	const verdict = journalVerdict(state, identity);
	if (verdict.status !== "KNOWN" || verdict.oracleBusy === false) {
		return { status: "UNKNOWN", reason: stateExact ? "TAIL_ACTIVE_LEAF_UNPROVEN" : "TAIL_STATE_BEYOND_WINDOW" };
	}
	return { ...verdict, oracleBusy: null };
}

/** The journal's own verdict. IDLE: a terminal assistant stop with nothing pending. BUSY: the branch ends
 * mid-turn (a user message, or an assistant message without a terminal stop, e.g. awaiting its tools).
 * Everything else, including a finished turn with an unsettled async job, is UNKNOWN. */
export function sessionJournalDecision(journal: SessionJournalResult): SessionDecision {
	if (journal.status !== "KNOWN") return "UNKNOWN";
	if (journal.oracleBusy === false) return "IDLE";
	if (journal.lastMessageRole === "user" || (journal.lastMessageRole === "assistant" && !journal.terminalAssistantStop)) {
		return "BUSY";
	}
	return "UNKNOWN";
}

/** A whole-file view of session text (a readSessionFile result). */
export function sessionViewOfText(text: string): SessionJournalView {
	const tail = Buffer.from(text, "utf8");
	return { head: tail.subarray(0, Math.min(SESSION_HEAD_BYTES, tail.length)), tail, tailStart: 0,
		fileSize: tail.length, identity: null, sha256: createHash("sha256").update(tail).digest("hex") };
}

/** Whole text keeps its parse cap; a positioned file view can widen through the complete body. */
export function parseSessionView(view: SessionJournalView): SessionJournalResult {
	if (view.tailStart !== 0 || (view.identity !== null && view.fileSize > MAX_SESSION_BYTES)) return parseSessionJournalTail(view);
	return parseWholeJournal(view.tail.toString("utf8"), view.fileSize, view.sha256);
}

function readExactly(fd: number, position: number, length: number): Buffer | null {
	const buffer = Buffer.allocUnsafe(length);
	return readInto(fd, buffer, 0, length, position) === length ? buffer : null;
}

/**
 * Bounded positioned read of a session file: its head (SESSION_HEAD_BYTES) and its last `windowBytes`, both
 * from one open inode that must not change size, mtime or ctime while read; null on any failure. Not kitlib
 * readLocalArtifact: that reads from offset 0 and refuses any file larger than its bound, which is exactly the
 * file this exists for.
 *
 * The window is only what follows the cut: a malformed or duplicate record, or a record-count overflow, before
 * the cut is invisible here although it makes the whole-file parse refuse. IDLE still needs everything it rests
 * on inside the window (the root or a dispose checkpoint on the branch, the branch's last message, and the leaf
 * proven by a pin or full body coverage), and omp appends records, so damage before the cut cannot make any of
 * that evidence false; it only means the two parses can disagree on a file the whole parse would refuse.
 *
 * `proof`, when its pinned prefix starts before the tail, adds one more positioned read on the same fd and under
 * the same before/after fstat: bytes [proof.start, min(fileSize, proof.cursor + windowBytes)), i.e. the key's
 * range plus at most a window of entries after the cursor. So a proof never depends on the cursor staying in the
 * last `windowBytes`.
 */
export function readSessionTail(path: string, windowBytes: number = SESSION_TAIL_WINDOW_BYTES,
	proof?: SessionProofRange): SessionJournalView | null {
	let fd: number | null = null;
	try {
		fd = openSync(path, "r");
		const before = fstatSync(fd);
		if (!before.isFile()) return null;
		const fileSize = before.size;
		const tailStart = Math.max(0, fileSize - windowBytes);
		const head = readExactly(fd, 0, Math.min(SESSION_HEAD_BYTES, fileSize));
		const tail = readExactly(fd, tailStart, fileSize - tailStart);
		const cut = tailStart === 0 ? null : readExactly(fd, tailStart - 1, 1);
		const wantRange = proof !== undefined && Number.isSafeInteger(proof.start) && Number.isSafeInteger(proof.cursor)
			&& proof.start >= 0 && proof.start < tailStart && proof.start <= proof.cursor && proof.cursor <= fileSize;
		const range = wantRange ? readExactly(fd, proof.start, Math.min(fileSize, proof.cursor + windowBytes) - proof.start) : null;
		const after = fstatSync(fd);
		if (head === null || tail === null || (tailStart !== 0 && cut === null) || (wantRange && range === null)
			|| after.size !== before.size || after.mtimeMs !== before.mtimeMs
			|| after.ctimeMs !== before.ctimeMs || after.ino !== before.ino || after.dev !== before.dev) return null;
		const identity = `${before.dev}:${before.ino}`;
		const sha256 = createHash("sha256").update(`${identity}:${fileSize}:${head.length}\n`).update(head).update(tail).digest("hex");
		return { head, tail, tailStart, fileSize, identity, sha256, cutAtRecord: tailStart === 0 || cut?.[0] === 0x0a,
			...(range !== null ? { proofRange: { start: proof!.start, bytes: range } } : {}) };
	} catch {
		return null;
	} finally {
		if (fd !== null) try { closeSync(fd); } catch { /* already closed */ }
	}
}

/** Recover older branch anchors for settled or unknown state; a proven active turn needs no idle proof. */
export function readAnchoredSessionTail(path: string, proof?: SessionProofRange): SessionJournalView | null {
	let view = readSessionTail(path, SESSION_TAIL_WINDOW_BYTES, proof);
	if (view === null || view.fileSize <= MAX_SESSION_BYTES) return null;
	const identity = view.identity;
	const fileSize = view.fileSize;
	const readSteps: SessionReadStep[] = [];
	for (;;) {
		readSteps.push({ startBytes: view.tailStart,
			bytesRead: view.head.length + view.tail.length + (view.tailStart === 0 ? 0 : 1)
				+ (view.proofRange?.bytes.length ?? 0) });
		const journal = parseSessionJournalTail(view);
		// The bounded parser already proves this turn BUSY; older state cannot settle its visible pending work.
		if (sessionJournalDecision(journal) === "BUSY") return { ...view, readSteps };
		const needsOlderRecords = journal.status === "KNOWN"
			? !journal.window?.anchored || !journal.window.leafProven
			: journal.reason === "TAIL_STATE_BEYOND_WINDOW" || journal.reason === "TAIL_ACTIVE_LEAF_UNPROVEN"
				|| journal.reason === "TAIL_ACTIVE_LEAF_BEYOND_WINDOW" || journal.reason === "TAIL_WINDOW_HAS_NO_ENTRY";
		if (!needsOlderRecords || view.tailStart === 0) return { ...view, readSteps };
		const next = readSessionTail(path, Math.min(fileSize, view.tail.length * 2), proof);
		if (next === null || next.identity !== identity || next.fileSize !== fileSize) return null;
		view = next;
	}
}

/** The subset of the observer IO a session view read needs. */
export interface SessionReaderIo {
	readSessionFile(path: string): string | null;
	readSessionTail?(path: string, proof?: SessionProofRange, policy?: "bounded"): SessionJournalView | null;
}

/** The seat's session file: whole within the parse cap, else the io's bounded tail; null when unreadable.
 * `proof` asks a bounded read to also carry a proof key's pinned range (readSessionTail).
 * The optional "bounded" policy keeps a fixed window when idle-ancestry recovery is not needed. */
export function readSessionView(io: SessionReaderIo, path: string, proof?: SessionProofRange, policy?: "bounded"): SessionJournalView | null {
	try {
		const text = io.readSessionFile(path);
		if (text !== null) return sessionViewOfText(text);
		return io.readSessionTail ? io.readSessionTail(path, proof, policy) : null;
	} catch {
		return null;
	}
}

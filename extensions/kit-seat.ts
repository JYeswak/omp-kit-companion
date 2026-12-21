/**
 * kit-seat (SEATSTATE1a, ompkit-5197gm.5): one extension loaded in every seat that watches a
 * $TERN_PANE-keyed request-file inbox and publishes the seat record.
 *
 * The channel is the dumb fallback that works offline and across Tern restarts: an outside sender
 * writes `<stateDir>/requests/<pane_id>/<request_id>.json`; this seat's own extension claims it,
 * calls the native omp surface on its own session, and writes a typed receipt beside it. Delivery is
 * two-phase: `accepted` records the native call result; `delivered` is written only after an observed
 * `turn_start`/`agent_start` (messages) or `mode_changed` (modes). `busy` refusals are retried until
 * the session settles and never reported as delivered; a claim left behind by a crash is reconciled
 * by `request_id` without replay (`UNKNOWN_NOT_REPLAYED`).
 *
 * Native surfaces (omp 19.5.1): `ctx.sessionModes.getState/set` (TUI-only; absent in print, json,
 * rpc, acp and subagents), `pi.sendMessage` with `deliverAs`/`triggerTurn`, `ctx.isIdle`,
 * `ctx.hasPendingMessages`, `ctx.getAsyncJobSnapshot`, `ctx.ui.getEditorText` (TUI only),
 * `ctx.sessionManager.getSessionId/getSessionFile`, `ctx.setInterval`/`clearTimer`, and the
 * `session_start`/`session_switch`/`session_shutdown`/`mode_changed`/`goal_updated`/`turn_start`/
 * `agent_start`/`agent_end` events.
 *
 * No SDK dependency or journal parsing. Conveyor jobs delegate role processes and ledger custody
 * to the pipeline. Inbox requests are bound to
 * `(repo, session_id, session_file, pane_id)` so a stale-session or reused-pane file is rejected by
 * name. A child session (`ctx.agent.kind !== "main"`) never consumes the parent inbox. A goal
 * resumed or entered while the Joshua pause marker (J-2026-12-18-20) is present is refused by name.
 */
import { createHash, randomBytes } from "node:crypto";
import {
	closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync,
	renameSync, statSync, unlinkSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isRecord } from "../src/type-guards.ts";
import { safeAsyncJobs, startConveyorJob, type RegisterSeatCommand, type SeatJobContext } from "../src/seat-job.ts";

export const SEAT_POLL_MS = 1_000;
export const SEAT_REQUEST_SCHEMA = 1;
/** Peer-writable inbox bounds: oversized files are refused and unlinked, never allocated. */
export const SEAT_MAX_REQUEST_BYTES = 256 * 1024;
export const SEAT_MAX_RECEIPT_BYTES = 1024 * 1024;
export const SEAT_MAX_DRAIN_ENTRIES = 512;

/** Named receipt codes. */
export const SEAT_OK = "OK";
export const SEAT_NOT_TUI = "SEAT_NOT_TUI";
export const SEAT_UNKNOWN_NOT_REPLAYED = "UNKNOWN_NOT_REPLAYED";
export const SEAT_STALE_SESSION = "STALE_SESSION";
export const SEAT_PANE_REUSED = "PANE_REUSED";
export const SEAT_JOSHUA_PAUSED = "JOSHUA_PAUSED_GOAL";
export const SEAT_INVALID_REQUEST = "INVALID_REQUEST";
export const SEAT_UNKNOWN_KIND = "UNKNOWN_KIND";
export const SEAT_SEND_FAILED = "SEND_FAILED";
export const SEAT_UNSUPPORTED_HOST = "UNSUPPORTED_HOST";

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SAFE_PANE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export type SeatReceiptStatus = "accepted" | "delivered" | "refused" | "retrying" | "reconciled";
export type SeatRequestKind = "mode" | "message" | "status";

export interface SeatRequest {
	schema: number;
	request_id: string;
	nonce: string;
	repo: string;
	session_id: string;
	session_file: string;
	pane_id: string;
	kind: SeatRequestKind | string;
	payload: Record<string, unknown>;
	created_at?: number;
}

export interface SeatReceipt {
	schema: 1;
	request_id: string;
	payload_sha256: string;
	repo: string;
	session_id: string;
	session_file: string;
	pane_id: string;
	nonce: string;
	status: SeatReceiptStatus;
	ok: boolean;
	code: string;
	state: unknown;
	written_at: number;
	changed?: boolean;
	deliver_as?: string;
	trigger_turn?: boolean;
	delivered_at?: number;
	observed?: string;
}

export interface SeatRecord {
	schema: 1;
	pane_id: string | null;
	repo: string;
	session_id: string | null;
	session_file: string | null;
	pid: number | null;
	mode: string;
	tui: boolean;
	session_modes: unknown | null;
	goal: unknown | null;
	idle: boolean;
	has_pending_messages: boolean;
	editor_text: string | null;
	editor_sha256: string | null;
	async_jobs: unknown | null;
	updated_at: number;
}

export interface KitSeatContext extends SeatJobContext {
	mode: string;
	hasUI?: boolean;
	agent?: { kind?: string; id?: string; name?: string };
	sessionManager?: {
		getSessionId?: () => string | undefined;
		getSessionFile?: () => string | undefined;
	};
	sessionModes?: {
		getState?: () => unknown;
		set?: (request: Record<string, unknown>) => unknown;
	};
	isIdle?: () => boolean;
	hasPendingMessages?: () => boolean;
	ui?: NonNullable<SeatJobContext["ui"]> & { getEditorText?: () => string };
	setInterval?: (callback: () => unknown, ms: number) => unknown;
	clearTimer?: (timer: unknown) => void;
}

export interface KitSeatApi {
	on(event: string, handler: (event: never, ctx: KitSeatContext) => unknown): void;
	registerCommand?: RegisterSeatCommand<KitSeatContext>;
	sendMessage?: (
		message: { customType: string; content: string; display?: boolean },
		options?: { deliverAs?: string; triggerTurn?: boolean },
	) => unknown;
}

export interface KitSeatDeps {
	home?: string;
	env?: Readonly<Record<string, string | undefined>>;
	now?: () => number;
	pid?: number;
	stateDir?: string;
}

export function sha256Hex(value: string | Uint8Array): string {
	return createHash("sha256").update(value).digest("hex");
}

export function seatStateDir(home: string, env: Readonly<Record<string, string | undefined>> = {}): string {
	const override = env.KIT_SEAT_STATE_DIR?.trim();
	if (override) return resolve(override);
	return join(home, ".local", "state", "omp-kit", "seat");
}

export function validPaneId(pane: unknown): pane is string {
	return typeof pane === "string" && SAFE_PANE.test(pane);
}

export function seatInboxDir(stateDir: string, paneId: string): string {
	return join(stateDir, "requests", paneId);
}

export function seatRequestPath(stateDir: string, paneId: string, requestId: string): string {
	return join(seatInboxDir(stateDir, paneId), `${requestId}.json`);
}

export function seatReceiptPath(stateDir: string, paneId: string, requestId: string): string {
	return join(seatInboxDir(stateDir, paneId), `${requestId}.receipt.json`);
}

export function seatClaimPath(stateDir: string, paneId: string, requestId: string): string {
	return join(seatInboxDir(stateDir, paneId), `${requestId}.claim`);
}

/** Record keyed by the realpath of the session file (survives pane reuse), pane only as fallback. */
export function seatRecordPath(stateDir: string, sessionFile: string | null, paneId: string | null): string {
	const key = sessionFile !== null && sessionFile !== ""
		? sha256Hex(sessionFile).slice(0, 16)
		: `pane-${paneId ?? "none"}`;
	return join(stateDir, "records", `${key}.json`);
}


function normalizePath(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
}

function writeAtomic(path: string, value: unknown, pid: number | null): void {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	const tmp = `${path}.${pid ?? "x"}.${randomBytes(4).toString("hex")}.tmp`;
	writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
	renameSync(tmp, path);
}

function removeFile(path: string): void {
	try {
		unlinkSync(path);
	} catch {
		// already gone
	}
}

interface Meta {
	request: SeatRequest;
	payloadSha256: string;
	stateDir: string;
	paneId: string;
	inboxDir: string;
	requestPath: string;
	receiptPath: string;
	claimPath: string;
}


function parseRequest(raw: unknown, fileId: string): SeatRequest | null {
	if (!isRecord(raw)) return null;
	if (raw.request_id !== fileId) return null;
	const { nonce, repo, session_id, session_file, pane_id, kind, payload } = raw;
	if (typeof nonce !== "string" || nonce === "") return null;
	if (typeof repo !== "string" || repo === "") return null;
	if (typeof session_id !== "string") return null;
	if (typeof session_file !== "string" || session_file === "") return null;
	if (typeof pane_id !== "string" || !SAFE_PANE.test(pane_id)) return null;
	if (typeof kind !== "string" || kind === "") return null;
	if (!isRecord(payload)) return null;
	return {
		schema: typeof raw.schema === "number" ? raw.schema : SEAT_REQUEST_SCHEMA,
		request_id: fileId,
		nonce, repo, session_id, session_file, pane_id, kind, payload,
		...(typeof raw.created_at === "number" ? { created_at: raw.created_at } : {}),
	};
}

/** The goal state the extension itself observed: `goal_updated` (goal.status/state.enabled) or `mode_changed`. */
function goalEventPaused(event: unknown): boolean | null {
	if (!isRecord(event) || !("goal" in event)) return null;
	const goal = event.goal;
	if (!isRecord(goal)) return goal === null || goal === undefined ? false : null;
	if (goal.status === "paused") return true;
	if (goal.status === "active" && (!isRecord(event.state) || event.state.enabled !== false)) return false;
	if (isRecord(event.state) && event.state.enabled === false) return true;
	return goal.status === undefined ? null : false;
}

function modeStateGoalPaused(state: unknown): boolean | null {
	if (!isRecord(state) || !isRecord(state.goal)) return null;
	const status = state.goal.status;
	if (status === "paused") return true;
	if (status === "active") return false;
	return null;
}

export default async function kitSeat(pi: KitSeatApi, deps: KitSeatDeps = {}): Promise<void> {
	const home = deps.home ?? homedir();
	const env = deps.env ?? process.env;
	const now = deps.now ?? Date.now;
	const pid = deps.pid ?? null;
	const stateDir = deps.stateDir ?? seatStateDir(home, env);

	let timer: unknown = null;
	let latestCtx: KitSeatContext | null = null;
	let recordPathWritten: string | null = null;
	let lastGoal: unknown = null;
	let observedPaused = false;
	const claimedHere = new Set<string>();
	const inFlight = new Set<string>();
	const pendingMessages = new Map<string, Meta>();
	const pendingModes = new Map<string, Meta>();

	function currentPane(): string | null {
		const pane = env.TERN_PANE;
		return validPaneId(pane) ? pane : null;
	}

	function isMain(ctx: KitSeatContext | null): boolean {
		if (ctx === null) return false;
		const kind = ctx.agent?.kind;
		return kind === undefined || kind === "main";
	}

	function receiptBase(meta: Meta): Omit<SeatReceipt, "status" | "ok" | "code" | "state" | "written_at"> {
		const req = meta.request;
		return {
			schema: 1,
			request_id: req.request_id,
			payload_sha256: meta.payloadSha256,
			repo: req.repo,
			session_id: req.session_id,
			session_file: req.session_file,
			pane_id: req.pane_id,
			nonce: req.nonce,
		};
	}

	function writeReceipt(meta: Meta, fields: Pick<SeatReceipt, "status" | "ok" | "code" | "state"> & Partial<SeatReceipt>): void {
		const receipt: SeatReceipt = {
			...receiptBase(meta),
			status: fields.status,
			ok: fields.ok,
			code: fields.code,
			state: fields.state,
			written_at: now(),
			...(fields.changed !== undefined ? { changed: fields.changed } : {}),
			...(fields.deliver_as !== undefined ? { deliver_as: fields.deliver_as } : {}),
			...(fields.trigger_turn !== undefined ? { trigger_turn: fields.trigger_turn } : {}),
			...(fields.delivered_at !== undefined ? { delivered_at: fields.delivered_at } : {}),
			...(fields.observed !== undefined ? { observed: fields.observed } : {}),
		};
		try {
			writeAtomic(meta.receiptPath, receipt, pid);
		} catch {
			// A missed receipt leaves the sender polling; never throw from a request handler.
		}
	}

	function readReceipt(meta: Meta): SeatReceipt | null {
		try {
			const stat = statSync(meta.receiptPath);
			if (!stat.isFile() || stat.size > SEAT_MAX_RECEIPT_BYTES) return null;
			const raw: unknown = JSON.parse(readFileSync(meta.receiptPath, "utf8"));
			return isRecord(raw) ? raw as unknown as SeatReceipt : null;
		} catch {
			return null;
		}
	}

	function observedGoalPaused(ctx: KitSeatContext): boolean {
		return observedPaused || modeStateGoalPaused(safeModeState(ctx)) === true;
	}

	function metaForRequest(request: SeatRequest, raw: Buffer, paneId: string): Meta {
		const inboxDir = seatInboxDir(stateDir, paneId);
		return {
			request,
			payloadSha256: sha256Hex(raw),
			stateDir,
			paneId,
			inboxDir,
			requestPath: join(inboxDir, `${request.request_id}.json`),
			receiptPath: join(inboxDir, `${request.request_id}.receipt.json`),
			claimPath: join(inboxDir, `${request.request_id}.claim`),
		};
	}

	function finish(meta: Meta): void {
		claimedHere.delete(meta.request.request_id);
		removeFile(meta.requestPath);
		removeFile(meta.claimPath);
	}

	function acquireClaim(meta: Meta): "claimed" | "skip" | "reconcile" {
		const id = meta.request.request_id;
		if (claimedHere.has(id)) return "claimed";
		if (existsSync(meta.claimPath)) {
			const existing = readReceipt(meta);
			if (existing !== null && (
				existing.status === "accepted" || existing.status === "delivered" ||
				existing.status === "refused" || existing.status === "reconciled"
			)) {
				finish(meta);
				return "skip";
			}
			return "reconcile";
		}
		try {
			const fd = openSync(meta.claimPath, "wx", 0o600);
			try {
				writeFileSync(fd, JSON.stringify({ request_id: id, pid, claimed_at: now() }));
			} finally {
				closeSync(fd);
			}
			claimedHere.add(id);
			return "claimed";
		} catch {
			return "skip";
		}
	}

	function safeModeState(ctx: KitSeatContext): unknown {
		try {
			return typeof ctx.sessionModes?.getState === "function" ? ctx.sessionModes.getState() : null;
		} catch {
			return null;
		}
	}

	function safeEditorText(ctx: KitSeatContext): string | null {
		if (ctx.mode !== "tui") return null;
		try {
			const text = ctx.ui?.getEditorText?.();
			return typeof text === "string" ? text : null;
		} catch {
			return null;
		}
	}

	function publish(ctx: KitSeatContext | null): void {
		if (ctx === null || !isMain(ctx)) return;
		try {
			const record = buildRecord(ctx);
			const path = seatRecordPath(stateDir, record.session_file, record.pane_id);
			writeAtomic(path, record, pid);
			if (recordPathWritten !== null && recordPathWritten !== path) removeFile(recordPathWritten);
			recordPathWritten = path;
		} catch {
			// A missed publish only means the reader falls back to its old (fail-closed) check.
		}
	}

	function refuse(meta: Meta, code: string, state: unknown = null): void {
		writeReceipt(meta, { status: "refused", ok: false, code, state });
		finish(meta);
	}

	async function handleMode(meta: Meta, ctx: KitSeatContext): Promise<void> {
		const payload = meta.request.payload;
		const mode = typeof payload.mode === "string" ? payload.mode : "";
		const action = typeof payload.action === "string" ? payload.action : "";
		if (mode === "" || action === "") {
			refuse(meta, SEAT_INVALID_REQUEST, null);
			return;
		}
		// J-2026-12-18-20: a request file can never resume or re-enter a Joshua-paused goal.
		if (mode === "goal" && (action === "enter" || action === "resume") && observedGoalPaused(ctx)) {
			refuse(meta, SEAT_JOSHUA_PAUSED, safeModeState(ctx));
			return;
		}
		if (ctx.mode !== "tui" || ctx.sessionModes === undefined || typeof ctx.sessionModes.set !== "function") {
			refuse(meta, SEAT_NOT_TUI, null);
			return;
		}
		let outcome: unknown;
		try {
			outcome = await ctx.sessionModes.set(payload);
		} catch (error) {
			const code = isRecord(error) && typeof error.code === "string" ? error.code : "";
			outcome = { ok: false, code: code !== "" ? code : "refused", state: safeModeState(ctx) };
		}
		const stateAfter = safeModeState(ctx);
		if (isRecord(outcome) && outcome.ok === true) {
			const state = outcome.state !== undefined ? outcome.state : stateAfter;
			writeReceipt(meta, {
				status: "accepted", ok: true, code: SEAT_OK, state,
				changed: outcome.changed === true,
			});
			pendingModes.set(meta.request.request_id, meta);
			claimedHere.delete(meta.request.request_id);
			removeFile(meta.requestPath);
			removeFile(meta.claimPath);
			return;
		}
		const code = isRecord(outcome) && typeof outcome.code === "string" ? outcome.code : "refused";
		const state = isRecord(outcome) && outcome.state !== undefined ? outcome.state : stateAfter;
		if (code === "busy") {
			// Compaction/restore/turn in flight: the request stays on disk and is retried by the next drain, never delivered.
			writeReceipt(meta, { status: "retrying", ok: false, code: "busy", state });
			return;
		}
		writeReceipt(meta, { status: "refused", ok: false, code, state });
		finish(meta);
	}

	async function handleMessage(meta: Meta): Promise<void> {
		const payload = meta.request.payload;
		const content = typeof payload.content === "string"
			? payload.content
			: typeof payload.text === "string" ? payload.text : "";
		if (content === "") {
			refuse(meta, SEAT_INVALID_REQUEST, null);
			return;
		}
		const deliverAsRaw = payload.deliverAs;
		const deliverAs = deliverAsRaw === "steer" || deliverAsRaw === "followUp" ||
			deliverAsRaw === "nextTurn" || deliverAsRaw === "aside" ? deliverAsRaw : "nextTurn";
		const triggerTurn = payload.triggerTurn === true;
		if (typeof pi.sendMessage !== "function") {
			refuse(meta, SEAT_UNSUPPORTED_HOST, null);
			return;
		}
		try {
			const result = pi.sendMessage(
				{ customType: "kit-seat", content, ...(payload.display === true ? { display: true } : {}) },
				{ deliverAs, triggerTurn },
			);
			if (result !== null && typeof result === "object" && "then" in result && typeof result.then === "function") {
				await result.then();
			}
		} catch {
			refuse(meta, SEAT_SEND_FAILED, null);
			return;
		}
		writeReceipt(meta, {
			status: "accepted", ok: true, code: SEAT_OK, state: null,
			deliver_as: deliverAs, trigger_turn: triggerTurn,
		});
		pendingMessages.set(meta.request.request_id, meta);
		claimedHere.delete(meta.request.request_id);
		removeFile(meta.requestPath);
		removeFile(meta.claimPath);
	}

	async function processRequest(ctx: KitSeatContext, pane: string, inboxDir: string, requestId: string): Promise<void> {
		if (inFlight.has(requestId)) return;
		inFlight.add(requestId);
		try {
			await processRequestOnce(ctx, pane, inboxDir, requestId);
		} finally {
			inFlight.delete(requestId);
		}
	}

	async function processRequestOnce(ctx: KitSeatContext, pane: string, inboxDir: string, requestId: string): Promise<void> {
		const requestPath = join(inboxDir, `${requestId}.json`);
		let size: number;
		try {
			const stat = statSync(requestPath);
			if (!stat.isFile()) return;
			size = stat.size;
		} catch {
			return;
		}
		const refuseInvalid = (raw: Buffer): void => {
			const fallback: SeatRequest = {
				schema: SEAT_REQUEST_SCHEMA, request_id: requestId, nonce: "", repo: "",
				session_id: "", session_file: "", pane_id: pane, kind: "invalid", payload: {},
			};
			const meta = metaForRequest(fallback, raw, pane);
			writeReceipt(meta, { status: "refused", ok: false, code: SEAT_INVALID_REQUEST, state: null });
			claimedHere.delete(requestId);
			removeFile(requestPath);
			removeFile(meta.claimPath);
		};
		if (size > SEAT_MAX_REQUEST_BYTES) {
			refuseInvalid(Buffer.alloc(0));
			return;
		}
		let raw: Buffer;
		try {
			raw = readFileSync(requestPath);
		} catch {
			return;
		}
		if (raw.byteLength > SEAT_MAX_REQUEST_BYTES) {
			refuseInvalid(raw);
			return;
		}
		let parsedBody: unknown;
		try {
			parsedBody = JSON.parse(raw.toString("utf8"));
		} catch {
			parsedBody = null;
		}
		const request = parseRequest(parsedBody, requestId);
		if (request === null) {
			refuseInvalid(raw);
			return;
		}
		const meta = metaForRequest(request, raw, pane);
		const claim = acquireClaim(meta);
		if (claim === "skip") return;
		if (claim === "reconcile") {
			writeReceipt(meta, { status: "reconciled", ok: false, code: SEAT_UNKNOWN_NOT_REPLAYED, state: null });
			finish(meta);
			return;
		}
		// Binding: a request is addressed to one live seat session, never a stale session or reused pane.
		if (request.pane_id !== pane) {
			refuse(meta, SEAT_PANE_REUSED, null);
			return;
		}
		const seatRepo = normalizePath(ctx.cwd);
		const rawSession = ctx.sessionManager?.getSessionFile?.();
		const seatSessionFile = typeof rawSession === "string" && rawSession !== "" ? normalizePath(rawSession) : "";
		const seatSessionId = ctx.sessionManager?.getSessionId?.() ?? "";
		if (normalizePath(request.repo) !== seatRepo ||
			normalizePath(request.session_file) !== seatSessionFile ||
			request.session_id !== seatSessionId) {
			refuse(meta, SEAT_STALE_SESSION, null);
			return;
		}
		switch (request.kind) {
			case "mode":
				await handleMode(meta, ctx);
				return;
			case "message":
				await handleMessage(meta);
				return;
			case "status":
				writeReceipt(meta, { status: "accepted", ok: true, code: SEAT_OK, state: buildRecord(ctx) });
				finish(meta);
				return;
			default:
				refuse(meta, SEAT_UNKNOWN_KIND, null);
				return;
		}
	}

	function buildRecord(ctx: KitSeatContext): SeatRecord {
		const raw = ctx.sessionManager?.getSessionFile?.();
		const sessionFile = typeof raw === "string" && raw !== "" ? normalizePath(raw) : null;
		const tui = ctx.mode === "tui";
		const editorText = safeEditorText(ctx);
		return {
			schema: 1,
			pane_id: currentPane(),
			repo: normalizePath(ctx.cwd),
			session_id: ctx.sessionManager?.getSessionId?.() ?? null,
			session_file: sessionFile,
			pid,
			mode: ctx.mode,
			tui,
			session_modes: tui && ctx.sessionModes !== undefined ? safeModeState(ctx) : null,
			goal: lastGoal,
			idle: typeof ctx.isIdle === "function" ? ctx.isIdle() : true,
			has_pending_messages: typeof ctx.hasPendingMessages === "function" ? ctx.hasPendingMessages() : false,
			editor_text: editorText,
			editor_sha256: editorText === null ? null : sha256Hex(editorText),
			async_jobs: safeAsyncJobs(ctx),
			updated_at: now(),
		};
	}

	async function drain(ctx: KitSeatContext): Promise<void> {
		if (!isMain(ctx)) return;
		const pane = currentPane();
		if (pane === null) return;
		const inboxDir = seatInboxDir(stateDir, pane);
		let names: string[];
		try {
			names = readdirSync(inboxDir).sort();
		} catch {
			names = [];
		}
		for (const name of names.slice(0, SEAT_MAX_DRAIN_ENTRIES)) {
			if (!name.endsWith(".json") || name.endsWith(".receipt.json")) continue;
			const requestId = name.slice(0, -".json".length);
			if (!SAFE_ID.test(requestId)) continue;
			try {
				await processRequest(ctx, pane, inboxDir, requestId);
			} catch {
				// A malformed or failing request never throws out of the extension.
			}
		}
	}

	function markMessageDelivered(eventName: string): void {
		for (const [id, meta] of [...pendingMessages]) {
			const prior = readReceipt(meta);
			writeReceipt(meta, {
				status: "delivered", ok: true, code: SEAT_OK,
				state: prior?.state ?? null,
				deliver_as: prior?.deliver_as,
				trigger_turn: prior?.trigger_turn,
				delivered_at: now(),
				observed: eventName,
			});
			pendingMessages.delete(id);
		}
	}

	function markModeDelivered(eventState: unknown): void {
		for (const [id, meta] of [...pendingModes]) {
			const prior = readReceipt(meta);
			writeReceipt(meta, {
				status: "delivered", ok: true, code: SEAT_OK,
				state: eventState !== undefined ? eventState : prior?.state ?? null,
				changed: prior?.changed,
				delivered_at: now(),
				observed: "mode_changed",
			});
			pendingModes.delete(id);
		}
	}

	function armTimer(ctx: KitSeatContext): void {
		if (timer !== null || typeof ctx.setInterval !== "function") return;
		timer = ctx.setInterval(() => {
			const current = latestCtx;
			if (current === null) return undefined;
			return tick(current).catch(() => {});
		}, SEAT_POLL_MS);
	}

	function clearTimer(ctx: KitSeatContext): void {
		if (timer === null) return;
		try {
			ctx.clearTimer?.(timer);
		} catch {
			// already cleared
		}
		timer = null;
	}

	async function tick(ctx: KitSeatContext): Promise<void> {
		publish(ctx);
		await drain(ctx);
		publish(ctx);
	}

	function observeInitialGoal(ctx: KitSeatContext): void {
		const current = modeStateGoalPaused(safeModeState(ctx));
		if (current !== null) observedPaused = current;
	}

	pi.registerCommand?.("conveyor", {
		description: "Run a bead as a cancellable seat job: /conveyor <bead-id>",
		async handler(args, ctx) {
			if (!isMain(ctx)) {
				ctx.ui?.notify?.("SEAT_JOB_UNAVAILABLE: only the main seat can start conveyor jobs", "error");
				return;
			}
			// Load the driver only inside a running job; seat readers do not need its dependencies.
			if (startConveyorJob(ctx, args, env, async options => {
				const { runBeadPipeline } = await import("../src/bead-pipeline.ts");
				return runBeadPipeline(options);
			})) publish(ctx);
		},
	});

	pi.on("session_start", async (_event, ctx) => {
		latestCtx = ctx;
		observeInitialGoal(ctx);
		armTimer(ctx);
		publish(ctx);
		await drain(ctx);
		publish(ctx);
	});
	pi.on("session_switch", async (_event, ctx) => {
		latestCtx = ctx;
		observeInitialGoal(ctx);
		clearTimer(ctx);
		armTimer(ctx);
		publish(ctx);
		await drain(ctx);
		publish(ctx);
	});
	pi.on("goal_updated", (event, ctx) => {
		const target = ctx ?? latestCtx;
		if (target !== null) latestCtx = target;
		const paused = goalEventPaused(event);
		if (paused !== null) observedPaused = paused;
		if (isRecord(event)) {
			lastGoal = { goal: event.goal !== undefined ? event.goal : null, state: event.state !== undefined ? event.state : null };
		} else {
			lastGoal = event;
		}
		publish(target);
	});
	pi.on("mode_changed", (event, ctx) => {
		const target = ctx ?? latestCtx;
		if (target !== null) latestCtx = target;
		const state = isRecord(event) && event.state !== undefined ? event.state : undefined;
		const paused = modeStateGoalPaused(state);
		if (paused !== null) observedPaused = paused;
		markModeDelivered(state);
		publish(target);
	});
	for (const eventName of ["turn_start", "agent_start"]) {
		pi.on(eventName, (event, ctx) => {
			const target = ctx ?? latestCtx;
			if (target !== null) latestCtx = target;
			markMessageDelivered(eventName);
			publish(target);
			void event;
		});
	}
	for (const eventName of ["turn_end", "agent_end"]) {
		pi.on(eventName, async (_event, ctx) => {
			const target = ctx ?? latestCtx;
			if (target !== null) latestCtx = target;
			if (target !== null) {
				await drain(target);
				publish(target);
			}
		});
	}
	pi.on("session_shutdown", (_event, ctx) => {
		clearTimer(ctx ?? latestCtx ?? ({} as KitSeatContext));
		if (recordPathWritten !== null) {
			removeFile(recordPathWritten);
			recordPathWritten = null;
		}
		pendingMessages.clear();
		pendingModes.clear();
		claimedHere.clear();
		inFlight.clear();
		latestCtx = null;
	});
}

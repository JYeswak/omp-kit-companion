import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import kitSeat, {
	seatClaimPath, seatInboxDir, seatReceiptPath, seatRequestPath,
	type KitSeatApi, type KitSeatContext, type SeatReceipt, type SeatRequest,
} from "../../extensions/kit-seat";

export interface SentMessage {
	customType: string;
	content: string;
	deliverAs?: string;
	triggerTurn?: boolean;
}

export interface SeatModeState {
	plan: { status: string };
	vibe: { status: string };
	precise: { status: string };
	goal: { status: string; objective?: string };
	loop: { status: string };
}

export function baseModeState(): SeatModeState {
	return {
		plan: { status: "inactive" },
		vibe: { status: "inactive" },
		precise: { status: "inactive" },
		goal: { status: "inactive" },
		loop: { status: "inactive" },
	};
}

export interface HarnessOptions {
	pane?: string;
	mode?: string;
	agentKind?: "main" | "sub";
	stateDir?: string;
	root?: string;
	idle?: boolean;
	pendingMessages?: boolean;
	editorText?: string;
	sessionId?: string;
	sessionModes?: boolean;
	setMode?: (request: Record<string, unknown>, state: SeatModeState) => unknown;
}

export interface Harness {
	owned: OwnedTmp | null;
	root: string;
	env: Record<string, string | undefined>;
	stateDir: string;
	pane: string;
	repo: string;
	sessionFile: string;
	sessionId: string;
	ctx: KitSeatContext;
	modeState: SeatModeState;
	idle: { value: boolean; pending: boolean };
	editor: { text: string };
	setCalls: Array<Record<string, unknown>>;
	sent: SentMessage[];
	timers: { intervals: Array<() => unknown>; cleared: number; armed: number };
	fire: (event: string, payload?: unknown) => Promise<void>;
	tick: () => Promise<void>;
	writeRequest: (over: Partial<SeatRequest> & { requestId?: string; payload: Record<string, unknown>; kind: string }, fileId?: string) => {
		requestId: string; requestPath: string; receiptPath: string; claimPath: string; nonce: string; sha256: string; request: SeatRequest;
	};
	receiptOf: (requestId: string) => SeatReceipt | null;
	rawReceipt: (requestId: string) => string | null;
	requestExists: (requestId: string) => boolean;
	inboxFiles: () => string[];
	restart: (over?: HarnessOptions) => Promise<Harness>;
}

export async function makeHarness(opts: HarnessOptions = {}): Promise<Harness> {
	const owned = opts.root === undefined ? ownedTmp("kit-seat") : null;
	const root = opts.root ?? realpathSync(owned!.path);
	mkdirSync(root, { recursive: true });
	const repo = join(root, "repo");
	mkdirSync(repo, { recursive: true });
	const sessionId = opts.sessionId ?? "11111111-1111-4111-8111-111111111111";
	const sessionFile = join(root, "session.jsonl");
	if (!existsSync(sessionFile)) writeFileSync(sessionFile, JSON.stringify({ type: "session", id: sessionId }) + "\n");
	const stateDir = opts.stateDir ?? join(root, "state");
	const pane = opts.pane ?? "424242";
	const env: Record<string, string | undefined> = { TERN_PANE: pane };
	const modeState = baseModeState();
	const setCalls: Array<Record<string, unknown>> = [];
	const sent: SentMessage[] = [];
	const timers = { intervals: [] as Array<() => unknown>, cleared: 0, armed: 0 };
	const idle = { value: opts.idle ?? true, pending: opts.pendingMessages ?? false };
	const editor = { text: opts.editorText ?? "" };
	const handlers = new Map<string, Array<(event: never, ctx: KitSeatContext) => unknown>>();
	const isTui = (opts.mode ?? "tui") === "tui";
	const sessionModes = isTui && opts.sessionModes !== false ? {
		getState: () => modeState,
		set: (request: Record<string, unknown>) => {
			setCalls.push(request);
			if (opts.setMode !== undefined) return opts.setMode(request, modeState);
			return { ok: true, changed: true, state: modeState };
		},
	} : undefined;
	const ctx: KitSeatContext = {
		cwd: repo,
		mode: opts.mode ?? "tui",
		hasUI: isTui,
		agent: { kind: opts.agentKind ?? "main", id: opts.agentKind === "sub" ? "sub-1" : "Main", name: opts.agentKind === "sub" ? "task" : "main" },
		sessionManager: { getSessionId: () => sessionId, getSessionFile: () => sessionFile },
		...(sessionModes !== undefined ? { sessionModes } : {}),
		isIdle: () => idle.value,
		hasPendingMessages: () => idle.pending,
		ui: { getEditorText: () => editor.text },
		getAsyncJobSnapshot: () => ({ running: [], recent: [] }),
		setInterval: (callback: () => unknown) => {
			timers.intervals.push(callback);
			timers.armed += 1;
			return timers.armed;
		},
		clearTimer: () => {
			timers.cleared += 1;
		},
	};
	const pi: KitSeatApi = {
		on: (event, handler) => {
			handlers.set(event, [...(handlers.get(event) ?? []), handler as (event: never, ctx: KitSeatContext) => unknown]);
		},
		sendMessage: (message, options) => {
			sent.push({
				customType: message.customType,
				content: message.content,
				...(options?.deliverAs !== undefined ? { deliverAs: options.deliverAs } : {}),
				...(options?.triggerTurn !== undefined ? { triggerTurn: options.triggerTurn } : {}),
			});
		},
	};
	await kitSeat(pi, { home: root, env, stateDir, now: () => 1_000, pid: 4242 });
	const fire = async (event: string, payload?: unknown): Promise<void> => {
		for (const handler of handlers.get(event) ?? []) await handler(payload as never, ctx);
	};
	const tick = async (): Promise<void> => {
		for (const callback of timers.intervals) await callback();
	};
	const writeRequest: Harness["writeRequest"] = (over, fileId) => {
		const requestId = over.requestId ?? fileId ?? `req-${Math.random().toString(16).slice(2, 10)}`;
		const nonce = over.nonce ?? `nonce-${requestId}`;
		const request: SeatRequest = {
			schema: 1,
			request_id: requestId,
			nonce,
			repo: over.repo ?? realpathSync(repo),
			session_id: over.session_id ?? sessionId,
			session_file: over.session_file ?? realpathSync(sessionFile),
			pane_id: over.pane_id ?? pane,
			kind: over.kind,
			payload: over.payload,
			created_at: 1_000,
		};
		const requestPath = seatRequestPath(stateDir, pane, requestId);
		mkdirSync(dirname(requestPath), { recursive: true });
		const bytes = JSON.stringify(request);
		writeFileSync(requestPath, bytes);
		return {
			requestId,
			requestPath,
			receiptPath: seatReceiptPath(stateDir, pane, requestId),
			claimPath: seatClaimPath(stateDir, pane, requestId),
			nonce,
			sha256: createHash("sha256").update(bytes).digest("hex"),
			request: { ...request, repo: request.repo, session_file: request.session_file, pane_id: request.pane_id, request_id: requestId },
		};
	};
	const receiptOf = (requestId: string): SeatReceipt | null => {
		const path = seatReceiptPath(stateDir, pane, requestId);
		if (!existsSync(path)) return null;
		return JSON.parse(readFileSync(path, "utf8")) as SeatReceipt;
	};
	const rawReceipt = (requestId: string): string | null => {
		const path = seatReceiptPath(stateDir, pane, requestId);
		return existsSync(path) ? readFileSync(path, "utf8") : null;
	};
	const requestExists = (requestId: string): boolean => existsSync(seatRequestPath(stateDir, pane, requestId));
	const inboxFiles = (): string[] => {
		const dir = seatInboxDir(stateDir, pane);
		return existsSync(dir) ? readdirSync(dir).sort() : [];
	};
	const restart = (over: HarnessOptions = {}): Promise<Harness> =>
		makeHarness({
			...opts, ...over, root, stateDir,
			pane: over.pane ?? pane,
			sessionId: over.sessionId ?? sessionId,
		});
	return {
		owned, root, env, stateDir, pane, repo, sessionFile, sessionId, ctx, modeState, idle, editor,
		setCalls, sent, timers, fire, tick, writeRequest, receiptOf, rawReceipt, requestExists, inboxFiles, restart,
	};
}

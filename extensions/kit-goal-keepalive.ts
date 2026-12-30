/** NATIVESESSION1: Tern owns process persistence; OMP owns goal continuation and pause.
 * IDLEWAKE1 (J-2026-11-09-03, restoring GOALBREATHE1's heartbeat from before f21234edc8): an active-goal fleet seat
 * that ends a turn and stays idle gets one wake per IDLE_HEARTBEAT_MS, so a lost event (mail, job result, verdict)
 * cannot strand it. The wake never resumes a paused goal or creates one: it arms only while the goal is active.
 * A new turn, user input, goal change or session change cancels it. No constraint text, escalation or sentinel. */
import type { Adapters, NextOptions, NextResult } from "../src/next.ts";

export const IDLE_HEARTBEAT_MS = 1_800_000;
export const IDLE_HEARTBEAT = "kit-goal-keepalive";
export interface GoalKeepaliveContext {
	cwd?: string;
	isIdle?: () => boolean;
	setTimeout?: (fn: () => void, ms: number) => unknown;
	clearTimer?: (timer: unknown) => void;
}
export interface GoalKeepaliveApi {
	on(event: string, handler: (event: never, ctx: GoalKeepaliveContext) => unknown): void;
	sendMessage?: (message: { customType: string; content: string; display: boolean }, options?: { deliverAs?: "nextTurn" | "aside" }) => void;
}
export function seatIdentity(env: Record<string, string | undefined>): string | null {
	for (const key of ["BR_ACTOR", "BR_AGENT_NAME", "AGENT_NAME"]) {
		const value = env[key]?.trim();
		if (value) return value;
	}
	return null;
}
export function heartbeatMessage(seat: string): string {
	const minutes = IDLE_HEARTBEAT_MS / 60_000;
	return `[kit-goal-keepalive] ${seat}: goal active, idle ${minutes}m (idle-wake heartbeat, at most one per ${minutes}m). `
		+ `Check mail, job results and what you wait on; act on anything that arrived, otherwise take your next work item or end the turn.`;
}

/** GOALPARK1: an active-goal seat whose turn ended with zero tool calls gets exactly one continuation at
 * agent_end, requested as a single sendMessage with deliverAs "nextTurn" (the house seam kit-upgrade-notice
 * and kit-flywheel-guard use to append-to-context-now when idle: one queued message turns into one more
 * turn, so one send is exactly one continuation). Paused goals and turns with pending user input get none.
 * Zero-tool and pending-input are read off the agent_end messages seam (the AgentEndEvent.messages shape
 * kit-callback already relies on): without a non-empty transcript the idle turn is unproven and the
 * extension fails closed. Exactly-once across consecutive idle turns comes from the `continued` latch,
 * which survives turn boundaries and re-arms only on an observed tracker/git/Board-task effect, a fresh
 * goal id, user input consumed by a started turn, or a session reset. A turn whose tool calls changed no
 * tracker, git or Board-task state (reads, varying cursors/logs, successful reads, arbitrary output,
 * pending-only todos) stays quiet and leaves the latch untouched. No new host API is required. */
export const GOAL_CONTINUE = "kit-goal-continue";
export function continueMessage(seat: string): string {
	return `[kit-goal-continue] ${seat}: goal still active but the turn ended with no tool call (single continuation). `
		+ `Check mail, job results and what you wait on; act on anything that arrived, otherwise take your next work item or end the turn.`;
}
interface EndMessage {
	role?: unknown;
	content?: unknown;
	tool_calls?: unknown;
}
export interface GoalContinueEvent {
	willContinue?: boolean;
	messages?: readonly EndMessage[];
}
function hasToolCall(messages: readonly EndMessage[]): boolean {
	for (const message of messages) {
		if (!message || typeof message !== "object") continue;
		if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) return true;
		if (!Array.isArray(message.content)) continue;
		for (const block of message.content) {
			if (block && typeof block === "object" && "type" in block && (block.type === "toolCall" || block.type === "tool_call")) return true;
		}
	}
	return false;
}
/** Tools whose successful result alone proves a tracker/git-visible mutation. Reads, todos and
 * unknown tools never count: a command name, a changing cursor/log, a successful read or arbitrary
 * output is no progress. Bash mutations (br close/update/create, git commit/push/merge) are judged
 * from the matched tool call's command text plus its successful result, never the name alone. */
const MUTATING_TOOL_NAMES: Record<string, true> = { write: true, edit: true, apply_patch: true, commit: true };
const TRACKER_MUTATING_VERBS: Record<string, true> = { close: true, update: true, create: true };
const GIT_MUTATING_VERBS: Record<string, true> = { commit: true, push: true, merge: true };
function toolCallCommand(call: Record<string, unknown>): string | null {
	const args = call["arguments"];
	const input = call["input"];
	const raw = (args && typeof args === "object" && typeof (args as Record<string, unknown>)["command"] === "string")
		? (args as Record<string, unknown>)["command"] as string
		: (input && typeof input === "object" && typeof (input as Record<string, unknown>)["command"] === "string")
			? (input as Record<string, unknown>)["command"] as string
			: typeof args === "string" ? args : null;
	if (typeof raw !== "string" || raw.trim() === "") {
		const fnArgs = (call["function"] && typeof call["function"] === "object")
			? (call["function"] as Record<string, unknown>)["arguments"]
			: undefined;
		if (typeof fnArgs === "string") {
			try {
				const parsed = JSON.parse(fnArgs) as Record<string, unknown>;
				if (typeof parsed["command"] === "string" && (parsed["command"] as string).trim() !== "") return parsed["command"] as string;
			} catch { /* not JSON: not a bash command */ }
		}
		return null;
	}
	return raw;
}
function bashSegmentIsMutating(segment: string): boolean {
	let s = segment.trim().replace(/^\(+/, "").trim();
	for (let guard = 0; guard < 8 && /^sudo\s+/i.test(s); guard += 1) s = s.replace(/^sudo\s+/i, "").trim();
	for (let guard = 0; guard < 8 && /^[A-Za-z_][A-Za-z0-9_]*=[^\s]*\s+/.test(s); guard += 1) s = s.replace(/^[A-Za-z_][A-Za-z0-9_]*=[^\s]*\s+/, "").trim();
	if (/^br\b/i.test(s)) {
		const tokens = s.split(/\s+/).slice(1);
		for (const token of tokens) {
			if (token === "" || token.startsWith("-")) continue;
			if (token.startsWith("-")) continue;
			return TRACKER_MUTATING_VERBS[token.toLowerCase()] === true;
		}
		return false;
	}
	if (/^git\b/i.test(s)) {
		const tokens = s.split(/\s+/).slice(1);
		let at = 0;
		while (at < tokens.length) {
			const token = tokens[at]!;
			if (token === "-C" || token === "-c" || token === "--git-dir" || token === "--work-tree" || token === "--namespace") { at += 2; continue; }
			if (token.startsWith("-")) { at += 1; continue; }
			return GIT_MUTATING_VERBS[token.toLowerCase()] === true;
		}
		return false;
	}
	return false;
}
function bashCommandIsMutating(command: string): boolean {
	for (const segment of command.split(/&&|\|\||;|\n|\|/)) {
		if (segment.trim() !== "" && bashSegmentIsMutating(segment)) return true;
	}
	return false;
}
function resultIsSuccess(result: Record<string, unknown>): boolean {
	if (result["isError"] === true) return false;
	const details = result["details"];
	if (details && typeof details === "object") {
		const exitCode = (details as Record<string, unknown>)["exitCode"];
		if (typeof exitCode === "number" && exitCode !== 0) return false;
	}
	const content = result["content"];
	if (typeof content === "string" && /refus|denied|\bfailed\b|\berror\b/i.test(content)) return false;
	return true;
}
/** KEEPALIVEREAD1: true only on a successful tracker/git/Board-task effect. A bare tool call, a
 * successful read, a changing cursor/log, arbitrary output or pending-only todos all return false. */
function hasWorkEvidence(messages: readonly EndMessage[]): boolean {
	const callsById = new Map<string, Record<string, unknown>>();
	const callsWithoutId: Record<string, unknown>[] = [];
	const rememberCall = (call: Record<string, unknown>) => {
		const id = call["id"] ?? call["toolCallId"] ?? call["tool_call_id"];
		if (typeof id === "string" && id !== "") callsById.set(id, call);
		else callsWithoutId.push(call);
	};
	for (const message of messages) {
		if (!message || typeof message !== "object") continue;
		const record = message as Record<string, unknown>;
		if (Array.isArray(record["tool_calls"])) {
			for (const entry of record["tool_calls"] as unknown[]) {
				if (!entry || typeof entry !== "object") continue;
				const call = entry as Record<string, unknown>;
				const fn = call["function"];
				if (fn && typeof fn === "object") {
					const fnRecord = fn as Record<string, unknown>;
					rememberCall({ id: call["id"], name: fnRecord["name"], arguments: fnRecord["arguments"] });
				} else rememberCall(call);
			}
		}
		if (Array.isArray(record["content"])) {
			for (const block of record["content"] as unknown[]) {
				if (!block || typeof block !== "object") continue;
				const typed = block as Record<string, unknown>;
				if (typed["type"] === "toolCall" || typed["type"] === "tool_call") rememberCall(typed);
			}
		}
	}
	const resultRecords: Record<string, unknown>[] = [];
	for (const message of messages) {
		if (!message || typeof message !== "object") continue;
		const record = message as Record<string, unknown>;
		if (record["role"] === "toolResult" || record["role"] === "tool") resultRecords.push(record);
		if (Array.isArray(record["content"])) {
			for (const block of record["content"] as unknown[]) {
				if (!block || typeof block !== "object") continue;
				const typed = block as Record<string, unknown>;
				if (typed["type"] === "toolResult" || typed["type"] === "tool_result") resultRecords.push(typed);
			}
		}
	}
	for (const result of resultRecords) {
		if (!resultIsSuccess(result)) continue;
		const resultId = result["toolCallId"] ?? result["tool_call_id"] ?? result["id"];
		const directName = result["toolName"] ?? result["name"];
		const matched = typeof resultId === "string" && resultId !== "" ? callsById.get(resultId) : undefined;
		const name = (typeof directName === "string" && directName !== "" ? directName : undefined)
			?? (matched !== undefined ? (matched["name"] ?? matched["toolName"]) : undefined);
		const toolName = typeof name === "string" ? name : "";
		if (MUTATING_TOOL_NAMES[toolName] === true) return true;
		if (toolName === "bash" || toolName === "") {
			const call = matched ?? (callsWithoutId.length === 1 ? callsWithoutId[0] : undefined);
			const command = call !== undefined ? toolCallCommand(call) : null;
			if (command !== null && bashCommandIsMutating(command)) return true;
			if (toolName === "" && typeof directName !== "string") continue;
			if (toolName === "bash" && command === null) continue;
		}
	}
	return false;
}
/** "send": request the one continuation; "rearm": the turn did work, clear the latch; "none": stay quiet. */
function continuationVerdict(event: GoalContinueEvent | undefined, inputPending: boolean, alreadyContinued: boolean): "send" | "rearm" | "none" {
	const messages = event?.messages;
	if (!Array.isArray(messages) || messages.length === 0) return "none";
	if (hasWorkEvidence(messages)) return "rearm";
	if (hasToolCall(messages)) return "none";
	if (inputPending || messages[messages.length - 1]?.role === "user") return "none";
	if (alreadyContinued) return "none";
	return "send";
}
export interface GoalKeepaliveDeps {
	env?: Record<string, string | undefined>;
	next?: (options: NextOptions) => Promise<NextResult>;
	adapters?: Adapters;
	repo?: string;
	/** Read-only wake-packet text for this seat; defaults to the native collector when a repo is known. */
	wakePacket?: (input: { seat: string; repo?: string; env?: Record<string, string | undefined> }) => Promise<string | null> | string | null;
}
export default async function kitGoalKeepalive(
	pi: GoalKeepaliveApi,
	deps: GoalKeepaliveDeps = {},
): Promise<void> {
	const env = deps.env ?? process.env;
	const owner = seatIdentity(env);
	let enabled = false;
	let continued = false;
	let inputPending = false;
	let goalId: string | null = null;
	let timer: unknown = null;
	let timerCtx: GoalKeepaliveContext | null = null;
	const cancel = () => {
		if (timer !== null) {
			try { timerCtx?.clearTimer?.(timer); } catch { /* the fire re-checks eligibility */ }
		}
		timer = null;
		timerCtx = null;
	};
	const packetText = async (seatName: string, repo: string | undefined): Promise<string> => {
		try {
			if (deps.wakePacket) return (await deps.wakePacket({ seat: seatName, ...(repo ? { repo } : {}), env })) ?? "";
			if (!repo) return "";
			const native = await import("../src/next-action.ts");
			return (await native.collectWakePacketText({ repo, seat: seatName, env })) ?? "";
		} catch { return ""; }
	};
	const fire = () => {
		const ctx = timerCtx;
		timer = null;
		timerCtx = null;
		if (ctx === null || !enabled || owner === null || ctx.isIdle?.() === false) return;
		const send = (content: string) => { try { pi.sendMessage?.({ customType: IDLE_HEARTBEAT, content, display: true }, { deliverAs: "aside" }); } catch { /* never throw out of a timer */ } };
		const base = heartbeatMessage(owner);
		if (!ctx.cwd) { send(base); return; }
		const at = lifecycle;
		void packetText(owner, ctx.cwd).then(packet => {
			if (lifecycle !== at || !enabled || inputPending) return;
			send(packet ? `${base}\n${packet}` : base);
		});
	};
	let lifecycle = 0;
	pi.on("goal_updated", ((event: { goal?: { id?: string; status?: string }; state?: { enabled?: boolean } }) => {
		lifecycle++;
		const id = typeof event.goal?.id === "string" ? event.goal.id : null;
		if (id !== goalId) { goalId = id; continued = false; }
		enabled = event.state?.enabled === true && event.goal?.status === "active";
		if (!enabled) { cancel(); continued = false; inputPending = false; }
	}) as (event: never, ctx: GoalKeepaliveContext) => unknown);
	pi.on("agent_end", (async (event: GoalContinueEvent | undefined, ctx: GoalKeepaliveContext) => {
		cancel();
		const token = ++lifecycle;
		const pending = inputPending;
		inputPending = false;
		if (!enabled || owner === null) return;
		if (event?.willContinue === true) return; // omp already scheduled the next turn
		timerCtx = ctx;
		try { timer = ctx.setTimeout?.(fire, IDLE_HEARTBEAT_MS) ?? null; } catch { timer = null; }
		if (timer === null) timerCtx = null;
		const verdict = continuationVerdict(event, pending, continued);
		const messages = event?.messages;
		const lastUser = Array.isArray(messages) && messages.length > 0 && messages[messages.length - 1]?.role === "user";
		// Queued input owns the next turn: do not invoke or consume settlement for it.
		if (pending || lastUser) return;
		const seat = owner;
		const goalAt = goalId;
		const repo = deps.repo ?? ctx.cwd;
		let nextCommand: string | null = null;
		try {
			const settle = deps.next ?? (async (options: NextOptions) => {
				const native = await import("../src/next.ts");
				return native.next(options, deps.adapters ?? native.realNextAdapters());
			});
			const settled = await settle({ role: "worker", agent: seat, ...(repo ? { repo } : {}) });
			const action = settled.code === 0 ? settled.data.next_action : null;
			const station = typeof action?.station === "string" ? action.station : "";
			const planningAdvice = station.startsWith("plan-") && station !== "plan-build";
			if (action?.commands[0] && !planningAdvice) nextCommand = action.commands[0];
		} catch { /* settlement failure leaves the normal continuation/heartbeat path intact */ }
		const wake = await packetText(seat, repo);
		const withPacket = (content: string): string => wake ? `${content}\n${wake}` : content;
		const sendCurrent = (content: string): boolean => {
			if (lifecycle !== token || !enabled || inputPending || goalId !== goalAt || continued) return false;
			try {
				pi.sendMessage?.({ customType: GOAL_CONTINUE, content, display: true }, { deliverAs: "nextTurn" });
				return true;
			} catch { /* a failed request must never break turn teardown */ return false; }
		};
		if (nextCommand !== null) {
			if (sendCurrent(withPacket(`[kit-goal-continue] ${seat}: goal still active; next action: ${nextCommand}`))) continued = true;
			return;
		}
		if (verdict === "send") {
			if (sendCurrent(withPacket(continueMessage(seat)))) continued = true;
		} else if (verdict === "rearm") continued = false;
	}) as (event: never, ctx: GoalKeepaliveContext) => unknown);
	// An input event after the last turn_start means user input is still queued at agent_end: the queued
	// input drives the next turn itself, so the continuation stays quiet and the latch re-arms. A started
	// turn consumes the queue; a fresh agent or session resets it.
	pi.on("input", () => { lifecycle++; inputPending = true; continued = false; });
	pi.on("turn_start", () => { lifecycle++; inputPending = false; });
	pi.on("agent_start", () => { lifecycle++; inputPending = false; continued = false; });
	for (const event of ["agent_start", "turn_start", "input"]) pi.on(event, () => { cancel(); });
	for (const event of ["session_start", "session_switch", "session_stop", "session_shutdown"]) {
		pi.on(event, () => { lifecycle++; enabled = false; continued = false; inputPending = false; cancel(); });
	}
}

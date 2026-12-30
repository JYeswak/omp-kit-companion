import { expect, test } from "bun:test";
import kitGoalKeepalive, { GOAL_CONTINUE, type GoalKeepaliveContext } from "../../extensions/kit-goal-keepalive.ts";

// GOALPARK1: an active-goal seat whose turn ended with zero tool calls gets exactly one
// continuation at agent_end; a paused goal and a turn with pending user input get none.
type Sent = { message: { customType: string; content: string; display: boolean }; options?: { deliverAs?: string } };
const NO_ACTION = async () => ({ code: 0, data: { next_action: null }, commands: [], verification: "UNVERIFIED", warnings: [] });
/** Drives one seat through events in order. Timers are captured, never fired: only the
 * synchronous agent_end continuation is under test here, not the 30-minute heartbeat. */
async function drive(events: [string, unknown][], opts: { env?: Record<string, string>; next?: unknown } = {}) {
	const handlers = new Map<string, ((event: never, ctx: GoalKeepaliveContext) => unknown)[]>();
	const sent: Sent[] = [];
	const ctx: GoalKeepaliveContext = {
		isIdle: () => true,
		setTimeout(fn, ms) { return { fn, ms }; },
		clearTimer() {},
		sessionManager: { getBranch: () => [] },
	};
	await kitGoalKeepalive(
		{ on(name, handler) { handlers.set(name, [...(handlers.get(name) ?? []), handler]); },
			sendMessage(message, options) { sent.push({ message, options }); } },
		{ env: opts.env ?? { AGENT_NAME: "ParkSeat" }, next: (opts.next ?? NO_ACTION) as never },
	);
	for (const [name, event] of events) for (const handler of handlers.get(name) ?? []) await handler(event as never, ctx);
	return sent.filter((s) => s.message.customType === GOAL_CONTINUE);
}

const ACTIVE: [string, unknown] = ["goal_updated", { goal: { id: "goal-1", status: "active" }, state: { enabled: true } }];
const PAUSED: [string, unknown] = ["goal_updated", { goal: { id: "goal-1", status: "active" }, state: { enabled: false } }];
const idleMessages = [{ role: "assistant", content: [{ type: "text", text: "nothing arrived; ending turn" }] }];
const IDLE_END: [string, unknown] = ["agent_end", { messages: idleMessages }];
// KEEPALIVEREAD1 (ompkit-t859v.1): the work fixture carries a successful edit result, so it is
// genuine tracker/git-visible work under the fixed rearm rule, not a bare tool call.
const TOOL_END: [string, unknown] = ["agent_end", { messages: [
	{ role: "assistant", content: [{ type: "toolCall", id: "call-1", name: "edit", arguments: { path: "src/a.ts" } }] },
	{ role: "toolResult", toolCallId: "call-1", toolName: "edit", isError: false, content: [{ type: "text", text: "edited" }] },
] }];
const USER_END: [string, unknown] = ["agent_end", { messages: [...idleMessages, { role: "user", content: "hold on, do this first" }] }];

test("GOALPARK1: active goal plus a turn with zero tool calls requests exactly one continuation", async () => {
	const continuations = await drive([ACTIVE, IDLE_END]);
	expect(continuations).toHaveLength(1);
	expect(continuations[0]!.options?.deliverAs).toBe("nextTurn");
	expect(continuations[0]!.message.display).toBe(true);
	expect(continuations[0]!.message.content).toContain("ParkSeat");
});

test("GOALPARK1 planted: a paused goal gets no continuation", async () => {
	expect(await drive([PAUSED, IDLE_END])).toEqual([]);
});

test("GOALPARK1 planted: a turn with pending user input gets none", async () => {
	expect(await drive([ACTIVE, ["input", {}], IDLE_END])).toEqual([]);
	expect(await drive([ACTIVE, USER_END])).toEqual([]);
});

test("GOALPARK1 exactly-once: a second consecutive no-tool turn gets none", async () => {
	expect(await drive([ACTIVE, IDLE_END, IDLE_END])).toHaveLength(1);
});

test("GOALPARK1 controls: a scheduled turn and a tool-call turn suppress, work re-arms", async () => {
	expect(await drive([ACTIVE, ["agent_end", { willContinue: true, messages: idleMessages }]])).toEqual([]);
	expect(await drive([ACTIVE, TOOL_END])).toEqual([]);
	// A turn that did work clears the latch: the next idle turn may continue once.
	expect(await drive([ACTIVE, TOOL_END, IDLE_END])).toHaveLength(1);
});
test("H03NORMALFINISH normal finish calls next for pre-existing B and continues without a new prompt", async () => {
	const calls: unknown[] = [];
	const next = async (options: unknown) => {
		calls.push(options);
		return { code: 0, data: { next_action: { station: "claim", commands: ["br update bead-b --claim --actor ParkSeat --if-unchanged rev1"],
			why: "pre-existing B", completion: "claimed", required_facts: [] } }, commands: ["br update bead-b --claim --actor ParkSeat --if-unchanged rev1"],
		verification: "UNVERIFIED", warnings: [] };
	};
	const continuations = await drive([ACTIVE, TOOL_END], { next });
	expect(calls).toHaveLength(1);
	expect(continuations).toHaveLength(1);
	expect(continuations[0]!.options?.deliverAs).toBe("nextTurn");
	expect(continuations[0]!.message.content).toContain("br update bead-b --claim");
});

test("H03NORMALFINISH empty then independently eligible scoped B continues on normal finish without new prompt", async () => {
	let call = 0;
	const next = async () => {
		call++;
		if (call === 1) return { code: 0, data: { next_action: null }, commands: [], verification: "UNVERIFIED", warnings: [] };
		return { code: 0, data: { next_action: { station: "claim", commands: ["br update pool-b --claim --actor ParkSeat --if-unchanged rev2"],
			why: "independently eligible scoped pool B", completion: "claimed", required_facts: [] } },
		commands: ["br update pool-b --claim --actor ParkSeat --if-unchanged rev2"], verification: "UNVERIFIED", warnings: [] };
	};
	const continuations = await drive([ACTIVE, TOOL_END, TOOL_END], { next });
	expect(call).toBe(2);
	expect(continuations).toHaveLength(1);
	expect(continuations[0]!.message.content).toContain("pool-b");
});

type Harness = { emit: (name: string, event: unknown) => Promise<void>; sent: Sent[] };
async function harness(next: (options: unknown) => Promise<unknown>): Promise<Harness> {
	const handlers = new Map<string, ((event: never, ctx: GoalKeepaliveContext) => unknown)[]>();
	const sent: Sent[] = [];
	const ctx: GoalKeepaliveContext = {
		isIdle: () => true,
		setTimeout(fn, ms) { return { fn, ms }; },
		clearTimer() {},
		sessionManager: { getBranch: () => [] },
	};
	await kitGoalKeepalive(
		{ on(name, handler) { handlers.set(name, [...(handlers.get(name) ?? []), handler]); },
			sendMessage(message, options) { sent.push({ message, options }); } },
		{ env: { AGENT_NAME: "ParkSeat" }, next: next as never },
	);
	return {
		emit: async (name, event) => { for (const handler of handlers.get(name) ?? []) await handler(event as never, ctx); },
		sent,
	};
}
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>(r => { resolve = r; });
	return { promise, resolve };
}
const ACTION_RESULT = { code: 0, data: { next_action: { station: "claim", commands: ["br update deferred-b --claim --actor ParkSeat"],
	why: "deferred B", completion: "claimed", required_facts: [] } }, commands: ["br update deferred-b --claim --actor ParkSeat"],
verification: "UNVERIFIED", warnings: [] };
const NO_ACTION_RESULT = { code: 0, data: { next_action: null }, commands: [], verification: "UNVERIFIED", warnings: [] };

test("H03NORMALFINISH queued input before agent_end does not invoke next or send", async () => {
	let calls = 0;
	const seat = await harness(async () => { calls++; return ACTION_RESULT; });
	await seat.emit("goal_updated", ACTIVE[1]);
	await seat.emit("input", {});
	await seat.emit("agent_end", TOOL_END[1]);
	expect(calls).toBe(0);
	expect(seat.sent.filter(s => s.message.customType === GOAL_CONTINUE)).toEqual([]);
});

test("H03NORMALFINISH deferred next sends nothing after input, pause, or session switch", async () => {
	const mutations: [string, unknown][] = [
		["input", {}],
		["goal_updated", { goal: { id: "goal-1", status: "active" }, state: { enabled: false } }],
		["session_switch", {}],
	];
	for (const [name, event] of mutations) {
		const pending = deferred<unknown>();
		let calls = 0;
		const seat = await harness(async () => { calls++; return pending.promise; });
		await seat.emit("goal_updated", ACTIVE[1]);
		const ended = seat.emit("agent_end", TOOL_END[1]);
		expect(calls).toBe(1);
		await seat.emit(name, event);
		pending.resolve(ACTION_RESULT);
		await ended;
		expect(seat.sent.filter(s => s.message.customType === GOAL_CONTINUE)).toEqual([]);
	}
});

test("H03NORMALFINISH deferred actionable next sends once when the turn stays current", async () => {
	const pending = deferred<unknown>();
	const seat = await harness(async () => pending.promise);
	await seat.emit("goal_updated", ACTIVE[1]);
	const ended = seat.emit("agent_end", TOOL_END[1]);
	pending.resolve(ACTION_RESULT);
	await ended;
	const continuations = seat.sent.filter(s => s.message.customType === GOAL_CONTINUE);
	expect(continuations).toHaveLength(1);
	expect(continuations[0]!.message.content).toContain("deferred-b");
	expect(continuations[0]!.options?.deliverAs).toBe("nextTurn");
});

test("H03NORMALFINISH deferred normal continuation is suppressed by input during next", async () => {
	const pending = deferred<unknown>();
	const seat = await harness(async () => pending.promise);
	await seat.emit("goal_updated", ACTIVE[1]);
	const ended = seat.emit("agent_end", IDLE_END[1]);
	await seat.emit("input", {});
	pending.resolve(NO_ACTION_RESULT);
	await ended;
	expect(seat.sent.filter(s => s.message.customType === GOAL_CONTINUE)).toEqual([]);
});

test("H03NORMALFINISH sent latch blocks a second deferred actionable send", async () => {
	const seat = await harness(async () => ACTION_RESULT);
	await seat.emit("goal_updated", ACTIVE[1]);
	await seat.emit("agent_end", TOOL_END[1]);
	await seat.emit("agent_end", TOOL_END[1]);
	expect(seat.sent.filter(s => s.message.customType === GOAL_CONTINUE)).toHaveLength(1);
});

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import kitInboxWake, { BOARD_COALESCE_MS, BOARD_MAX_HOLD_MS, boardCursorPath, type InboxWakeDeps } from "../../extensions/kit-inbox-wake.ts";
import type * as WakeModule from "../../extensions/kit-inbox-wake.ts";
import { isChiefSeat, isDecisionsChannel, isJoshuaPost } from "../../src/board-events.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

/** TOKENS90 W2 (K2): every seat-waking event arrives by code, so polling can go.
 *  Classes: (1) direct mention, (2) Joshua in decisions for the chief, (3) owned
 *  task.blocked/task.failed, (4) mentioning digest, (5) assigned work entering ready
 *  (message.task.state ready on create/assign, or task.ready/reopened/unblocked),
 *  (6) the seat's own needs_input block answered by someone else, (7) a task the
 *  seat created completing. Lone wakes wait out a quiet ~20 s so bursts share one
 *  follow-up; unassigned readies, unrelated completions and the seat's own
 *  transitions (including the authorless ready paired with its own unblock) stay quiet. */

const CHIEF = "PeachLeopard";
const ACTOR_CHIEF = "local:user:josh+peachleopard";
const ROSE = "RoseSquirrel";
const ACTOR_ROSE = "local:user:josh+rosesquirrel";
const JOSHUA = "local:user:josh";
const OTHER = "local:user:josh+tealpuma";
const TOKEN = "fixture-token";

interface K2Event {
	cursor: number; id: string; type: string; by: string;
	text?: string; channel?: string; re?: string | null;
	task?: { for?: string | null; kind?: string | null; reason?: string | null; state?: string | null };
}

/** Board 0.55.0 wire shape (eventView): task.created/assigned payloads are {id, thread, for, by};
 *  task.ready is {id, thread} only, with no actor when the transition was the seat's own unblock;
 *  the ready state rides on message.task.state, never on the payload. */
function taskPayload(e: K2Event): Record<string, unknown> {
	const thread = e.re ?? null;
	const by = e.by !== "" ? { actor: e.by } : undefined;
	const withBy = by !== undefined ? { by } : {};
	switch (e.type) {
		case "task.created":
		case "task.assigned":
		case "task.reopened":
			return { id: e.id, thread, for: e.task?.for ?? null, ...withBy };
		case "task.ready":
			return { id: e.id, thread };
		case "task.unblocked":
			return { id: e.id, thread, ...withBy };
		default:
			return {
				id: e.id, thread, for: e.task?.for ?? null, kind: e.task?.kind ?? null,
				reason: e.task?.reason ?? null, ...withBy,
			};
	}
}

function fakeBoard(events: K2Event[]) {
	const requests: string[] = [];
	const tasks = new Map<string, { owner: string; for: string | null }>();
	let changed = Promise.withResolvers<void>();
	function push(...rows: K2Event[]) {
		for (const row of rows) {
			events.push(row);
			if (row.type === "task.created") tasks.set(row.id, { owner: row.by, for: row.task?.for ?? null });
			else if (row.type === "task.assigned") tasks.set(row.id, { owner: tasks.get(row.id)?.owner ?? row.by, for: row.task?.for ?? null });
			else if (row.type === "task.reopened") {
				const prev = tasks.get(row.id);
				tasks.set(row.id, { owner: prev?.owner ?? row.by, for: row.task?.for ?? prev?.for ?? null });
			}
		}
		changed.resolve();
		changed = Promise.withResolvers<void>();
	}
	const replayRows: K2Event[] = [];
	function replay(...rows: K2Event[]) { replayRows.push(...rows); changed.resolve(); changed = Promise.withResolvers<void>(); }
	const server = Bun.serve({
		port: 0, hostname: "127.0.0.1",
		async fetch(req) {
			const url = new URL(req.url);
			requests.push(`${url.pathname}${url.search}`);
			if (req.headers.get("authorization") !== `Bearer ${TOKEN}`) return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
			if (url.pathname === "/api/board/me") {
				const profile = req.headers.get("x-board-profile") ?? "";
				return Response.json({ actor: `local:user:josh+${profile.toLowerCase()}` });
			}
			if (url.pathname === "/api/board/tasks") {
				const owner = url.searchParams.get("owner");
				const forActor = url.searchParams.get("for");
				const limit = Math.max(0, Number(url.searchParams.get("limit")) || 100);
				// Real Board: task.owner is the principal (local:user:josh), never the profile actor,
				// so owner=<profile> matches nothing; for=<actor> still matches assignees.
				const matching = [...tasks].filter(([_id, t]) =>
					(!owner || t.owner.split("+")[0] === owner) && (!forActor || t.for === forActor));
				return Response.json({
					tasks: matching.slice(0, limit).map(([id, t]) => ({ message: { id, task: { by: t.owner.split("+")[0], for: t.for } } })),
					cursor: String(events.reduce((m, e) => Math.max(m, e.cursor), 0)),
				});
			}
			if (url.pathname !== "/api/board/events") return Response.json({ error: { code: "not_found" } }, { status: 404 });
			const head = () => String(events.reduce((m, e) => Math.max(m, e.cursor), 0));
			if (url.searchParams.get("last")) return Response.json({ events: [], cursor: head() });
			const mentions = url.searchParams.get("mentions");
			const after = Number(url.searchParams.get("after"));
			const matching = [...events.filter(e => e.cursor > after
				&& (!mentions || (e.text ?? "").includes(`@[${mentions}]`))), ...replayRows.splice(0)];
			if (Number(url.searchParams.get("wait")) > 0 && matching.length === 0) await changed.promise;
		return Response.json({
			cursor: head(),
			events: matching.map(e => {
				const isTask = e.type.startsWith("task.");
				return {
					cursor: String(e.cursor), type: e.type,
					payload: {
						channel: e.channel ?? "omp-kit", text: e.text ?? "", re: e.re ?? null,
						...(isTask ? taskPayload(e) : {}),
					},
					message: { id: e.id, channel: e.channel ?? "omp-kit", text: e.text ?? "", re: e.re ?? null, ...(isTask ? { task: { by: tasks.get(e.id)?.owner ?? e.by, for: e.task?.for ?? null, state: e.task?.state ?? null } } : {}) },
					...(e.by !== "" ? { actor: { id: e.by, handle: e.by.split("+")[1] ?? e.by } } : {}),
				};
			}),
		});
		},
	});
	return { events, push, replay, requests, url: `http://127.0.0.1:${server.port}/api/board`, stop: () => { changed.resolve(); server.stop(true); } };
}

type Sent = { content: string; deliverAs?: string; triggerTurn?: boolean };

interface WakeSeat { sent: Sent[]; advance: (ms: number) => void; tick: () => Promise<void>; stop: () => unknown; start: () => Promise<void> }

function seat(home: string, board: { url: string }, agent: string, clock: { ms: number }, extra: Partial<InboxWakeDeps> = {}): WakeSeat {
	const handlers = new Map<string, (event: never, ctx: never) => unknown>();
	const sent: Sent[] = [];
	const intervals: Array<() => unknown> = [];
	const pi = {
		on: (event: string, handler: (event: never, ctx: never) => unknown) => handlers.set(event, handler),
		sendMessage: (m: { content: string }, o?: { deliverAs?: string; triggerTurn?: boolean }) => {
			sent.push({ content: m.content, deliverAs: o?.deliverAs, triggerTurn: o?.triggerTurn });
		},
	};
	const ctx = {
		cwd: "/repo", mode: "rpc",
		setInterval: (cb: () => unknown) => { intervals.push(cb); return intervals.length; },
		clearTimer: () => {},
	};
	const deps: InboxWakeDeps = {
		home,
		env: { AGENT_NAME: agent, AGENT_MAIL_PROJECT: "/repo", FLEET_MAIL_BACKEND: "board" },
		policyOn: async () => true,
		read: async () => { throw new Error("am read on the board backend"); },
		now: () => new Date(clock.ms),
		boardClient: { url: board.url, token: TOKEN },
		boardLoop: false,
		...extra,
	};
	return {
		sent,
		advance: (ms: number) => { clock.ms += ms; },
		stop: () => handlers.get("session_shutdown")?.({} as never, ctx as never),
		start: async () => { await kitInboxWake(pi, deps); await (handlers.get("session_start") as (e: never, c: never) => Promise<void>)({} as never, ctx as never); },
		tick: async () => { await intervals[0]!(); },
	};
}

const cleanups: Array<() => void> = [];
afterEach(() => { for (const c of cleanups.splice(0)) c(); });

function setup(agent: string, events: K2Event[] = []) {
	const tmp = ownedTmp("board-wake-k2");
	const board = fakeBoard(events);
	cleanups.push(() => board.stop(), () => tmp.cleanup());
	const clock = { ms: 1_795_000_000_000 };
	return { home: tmp.path, board, clock, seat: seat(tmp.path, board, agent, clock) };
}

function cursorOf(home: string, agent: string) {
	return JSON.parse(readFileSync(boardCursorPath(home, agent), "utf8"));
}

function ledgerRows(home: string) {
	return readFileSync(join(home, ".local/state/omp-kit/mail-wake.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
}

/** A fresh mention is held, then one quiet interval past the hold delivers it exactly once. */
async function wakeAfterQuiet(s: WakeSeat) {
	expect(s.sent).toHaveLength(0);
	s.advance(BOARD_COALESCE_MS + 1_000);
	await s.tick();
	expect(s.sent).toHaveLength(1);
}

describe("wake-k2 identity helpers", () => {
	test("chief, Joshua, and decisions recognition", () => {
		expect(isChiefSeat(CHIEF, "local:user:josh+whatever")).toBe(true);
		expect(isChiefSeat("Someone", ACTOR_CHIEF)).toBe(true);
		expect(isChiefSeat(ROSE, ACTOR_ROSE)).toBe(false);
		expect(isJoshuaPost(JOSHUA)).toBe(true);
		expect(isJoshuaPost(ACTOR_ROSE)).toBe(false);
		expect(isJoshuaPost(OTHER)).toBe(false);
		expect(isDecisionsChannel("decisions")).toBe(true);
		expect(isDecisionsChannel("decisions/cut")).toBe(true);
		expect(isDecisionsChannel("work")).toBe(false);
	});
});

describe("wake-k2 class 1: direct mention", () => {
	test("a mention wakes once, names the id, advances the cursor, and lands one ledger row", async () => {
		const { home, board, seat: s } = setup(ROSE, []);
		await s.start();
		board.push({ cursor: 1, id: "11", type: "message.posted", by: OTHER, channel: "work", text: `@[${ACTOR_ROSE}] please review` });
		await s.tick();
		await wakeAfterQuiet(s);
		expect(s.sent[0]).toMatchObject({ deliverAs: "followUp", triggerTurn: true });
		expect(s.sent[0]!.content).toContain("#11 in work from ");
		expect(s.sent[0]!.content).toContain("please review");
		expect(cursorOf(home, ROSE)).toMatchObject({ cursor: "1", delivered: ["11"] });
		expect(ledgerRows(home)).toMatchObject([{ message_id: "11", status: "WOKEN_INPROCESS", recipient: ROSE }]);
		await s.tick();
		expect(s.sent).toHaveLength(1);
		s.stop();
	});

	test("three mentions in one batch produce one wake naming all three ids", async () => {
		const { board, seat: s } = setup(ROSE, []);
		await s.start();
		board.push(
			{ cursor: 1, id: "21", type: "message.posted", by: OTHER, text: `@[${ACTOR_ROSE}] first` },
			{ cursor: 2, id: "22", type: "message.posted", by: OTHER, text: `@[${ACTOR_ROSE}] second` },
			{ cursor: 3, id: "23", type: "message.posted", by: OTHER, text: `@[${ACTOR_ROSE}] third` },
		);
		await s.tick();
		expect(s.sent).toHaveLength(1);
		expect(s.sent[0]!.content).toContain("#21 ");
		expect(s.sent[0]!.content).toContain("#22 ");
		expect(s.sent[0]!.content).toContain("#23 ");
		await s.tick();
		expect(s.sent).toHaveLength(1);
		s.stop();
	});
});

describe("wake-k2 class 2: Joshua in decisions wakes the chief", () => {
	test("a mention-free Joshua post in decisions wakes the chief but not another seat", async () => {
		const chiefHome = ownedTmp("board-wake-k2-chief");
		const roseHome = ownedTmp("board-wake-k2-rose");
		const board = fakeBoard([]);
		cleanups.push(() => board.stop(), () => chiefHome.cleanup(), () => roseHome.cleanup());
		const clock = { ms: 1_795_000_000_000 };
		const chief = seat(chiefHome.path, board, CHIEF, clock);
		const rose = seat(roseHome.path, board, ROSE, clock);
		await chief.start();
		await rose.start();
		expect(chief.sent).toHaveLength(0);
		board.push({ cursor: 1, id: "31", type: "message.posted", by: JOSHUA, channel: "decisions", text: "holding the cut until the red suite clears" });
		await chief.tick();
		await rose.tick();
		expect(chief.sent).toHaveLength(0); // held for the quiet interval
		expect(rose.sent).toHaveLength(0);
		chief.advance(BOARD_COALESCE_MS + 1_000);
		await chief.tick();
		expect(chief.sent).toHaveLength(1);
		expect(chief.sent[0]!.content).toContain("#31 ");
		expect(rose.sent).toHaveLength(0);
		expect(cursorOf(roseHome.path, ROSE)).toMatchObject({ cursor: "1", delivered: [] });
		chief.stop();
		rose.stop();
	});

	test("a Joshua reply in a decisions thread wakes the chief; Joshua elsewhere and strangers in decisions do not", async () => {
		const { board, seat: s } = setup(CHIEF, []);
		await s.start();
		board.push({ cursor: 1, id: "40", type: "message.posted", by: OTHER, channel: "decisions", text: "proposing the Friday cut" });
		await s.tick();
		board.push({ cursor: 2, id: "41", type: "message.posted", by: JOSHUA, channel: "decisions", re: "40", text: "approved, cut it" });
		await s.tick();
		await wakeAfterQuiet(s);
		expect(s.sent[0]!.content).toContain("#41 ");
		s.stop();

		const j2 = setup(CHIEF, []);
		await j2.seat.start();
		j2.board.push({ cursor: 1, id: "50", type: "message.posted", by: JOSHUA, channel: "work", text: "shipping the demo" });
		await j2.seat.tick();
		j2.seat.advance(BOARD_COALESCE_MS + 1_000);
		await j2.seat.tick();
		expect(j2.seat.sent).toHaveLength(0);
		expect(cursorOf(j2.home, CHIEF)).toMatchObject({ cursor: "1" });
		j2.seat.stop();

		const j3 = setup(CHIEF, []);
		await j3.seat.start();
		j3.board.push({ cursor: 1, id: "60", type: "message.posted", by: OTHER, channel: "decisions", text: "idle chatter without Joshua" });
		await j3.seat.tick();
		j3.seat.advance(BOARD_COALESCE_MS + 1_000);
		await j3.seat.tick();
		expect(j3.seat.sent).toHaveLength(0);
		j3.seat.stop();
	});
});

describe("wake-k2 class 3: owned task.blocked/task.failed", () => {
	test("a block on an assigned task wakes its owner and names the task id", async () => {
		const { home, board, seat: s } = setup(ROSE, []);
		await s.start();
		board.push({ cursor: 1, id: "70", type: "task.created", by: OTHER, channel: "work", task: { for: ACTOR_ROSE } });
		await s.tick();
		expect(s.sent).toHaveLength(0);
		expect(cursorOf(home, ROSE).owned).toContain("70");
		board.push({ cursor: 2, id: "70", type: "task.blocked", by: OTHER, channel: "work", task: { kind: "needs_input", reason: "approve the deploy?" } });
		await s.tick();
		await wakeAfterQuiet(s);
		expect(s.sent[0]!.content).toContain("#70 task.blocked [needs_input]");
		expect(s.sent[0]!.content).toContain("approve the deploy?");
		s.stop();
	});

	test("planted: a fail on a task the seat made wakes it; unknown, completed, ready, and self-made transitions stay quiet", async () => {
		const { board, seat: s } = setup(ROSE, []);
		await s.start();
		board.push({ cursor: 1, id: "80", type: "task.created", by: ACTOR_ROSE, channel: "work", task: {} });
		await s.tick();
		expect(s.sent).toHaveLength(0);
		board.push({ cursor: 2, id: "80", type: "task.failed", by: OTHER, channel: "work", task: { reason: "tests red" } });
		await s.tick();
		await wakeAfterQuiet(s);
		expect(s.sent[0]!.content).toContain("#80 task.failed");
		s.stop();

		const q = setup(ROSE, []);
		await q.seat.start();
		q.board.push({ cursor: 1, id: "90", type: "task.created", by: OTHER, channel: "work", task: { for: ACTOR_ROSE } });
		await q.seat.tick();
		q.board.push(
			{ cursor: 2, id: "99", type: "task.blocked", by: OTHER, channel: "work", task: { kind: "needs_input", reason: "not mine" } },
			{ cursor: 3, id: "90", type: "task.completed", by: OTHER, channel: "work" },
			{ cursor: 4, id: "90", type: "task.ready", by: "", channel: "work" },
			{ cursor: 5, id: "90", type: "task.blocked", by: ACTOR_ROSE, channel: "work", task: { kind: "needs_input", reason: "i held it myself" } },
		);
		await q.seat.tick();
		q.seat.advance(BOARD_COALESCE_MS + 1_000);
		await q.seat.tick();
		expect(q.seat.sent).toHaveLength(0);
		expect(cursorOf(q.home, ROSE)).toMatchObject({ cursor: "5" });
		expect(existsSync(join(q.home, ".local/state/omp-kit/mail-wake.jsonl"))).toBe(false);
		q.seat.stop();
	});
});

describe("wake-k2 class 5: assigned work entering ready", () => {
	test("an assigned task entering ready wakes its seat once and names it task ready for you", async () => {
		const { board, seat: s } = setup(ROSE, []);
		await s.start();
		board.push({ cursor: 1, id: "300", type: "task.created", by: OTHER, channel: "work", task: { for: ACTOR_ROSE } });
		await s.tick();
		expect(s.sent).toHaveLength(0);
		board.push({ cursor: 2, id: "300", type: "task.ready", by: "", channel: "work", task: { for: ACTOR_ROSE, state: "ready" } });
		await s.tick();
		await wakeAfterQuiet(s);
		expect(s.sent[0]!.content).toContain("#300 task ready for you");
		await s.tick();
		expect(s.sent).toHaveLength(1);
		s.stop();
	}, fixtureDeadlineS(30) * 1_000);

	test("a task created already in ready state for the seat wakes it once", async () => {
		const { home, board, seat: s } = setup(ROSE, []);
		await s.start();
		board.push({ cursor: 1, id: "310", type: "task.created", by: OTHER, channel: "work", task: { for: ACTOR_ROSE, state: "ready" } });
		await s.tick();
		await wakeAfterQuiet(s);
		expect(s.sent[0]!.content).toContain("#310 task ready for you");
		expect(cursorOf(home, ROSE).owned).toContain("310");
		s.stop();
	}, fixtureDeadlineS(30) * 1_000);

	test("an assign of an already-ready task wakes its seat once", async () => {
		const { home, board, seat: s } = setup(ROSE, []);
		await s.start();
		board.push({ cursor: 1, id: "311", type: "task.assigned", by: OTHER, channel: "work", task: { for: ACTOR_ROSE, state: "ready" } });
		await s.tick();
		await wakeAfterQuiet(s);
		expect(s.sent[0]!.content).toContain("#311 task ready for you");
		expect(cursorOf(home, ROSE).owned).toContain("311");
		s.stop();
	}, fixtureDeadlineS(30) * 1_000);

	test("a reopened task ready for the seat wakes it once", async () => {
		const { board, seat: s } = setup(ROSE, []);
		await s.start();
		board.push({ cursor: 1, id: "312", type: "task.created", by: OTHER, channel: "work", task: { for: ACTOR_ROSE } });
		await s.tick();
		expect(s.sent).toHaveLength(0);
		board.push({ cursor: 2, id: "312", type: "task.reopened", by: OTHER, channel: "work", task: { for: ACTOR_ROSE, state: "ready" } });
		await s.tick();
		await wakeAfterQuiet(s);
		expect(s.sent[0]!.content).toContain("#312 task ready for you");
		await s.tick();
		expect(s.sent).toHaveLength(1);
		s.stop();
	}, fixtureDeadlineS(30) * 1_000);

	test("planted: an unassigned task.ready and an unassigned ready-at-birth stay quiet", async () => {
		const { home, board, seat: s } = setup(ROSE, []);
		await s.start();
		board.push(
			{ cursor: 1, id: "320", type: "task.ready", by: OTHER, channel: "work" },
			{ cursor: 2, id: "321", type: "task.ready", by: OTHER, channel: "work", task: { for: OTHER } },
			{ cursor: 3, id: "322", type: "task.created", by: OTHER, channel: "work", task: { state: "ready" } },
		);
		await s.tick();
		s.advance(BOARD_COALESCE_MS + 1_000);
		await s.tick();
		expect(s.sent).toHaveLength(0);
		expect(cursorOf(home, ROSE)).toMatchObject({ cursor: "3" });
		expect(existsSync(join(home, ".local/state/omp-kit/mail-wake.jsonl"))).toBe(false);
		s.stop();
	}, fixtureDeadlineS(30) * 1_000);
});

describe("wake-k2 class 6: awaited needs_input answers", () => {
	test("the seat's own needs_input block answered by ready wakes it once as your blocked task was answered", async () => {
		const { board, seat: s } = setup(ROSE, []);
		await s.start();
		board.push({ cursor: 1, id: "330", type: "task.created", by: ACTOR_ROSE, channel: "work", task: {} });
		await s.tick();
		expect(s.sent).toHaveLength(0);
		board.push({ cursor: 2, id: "330", type: "task.blocked", by: ACTOR_ROSE, channel: "work", task: { kind: "needs_input", reason: "need your call" } });
		await s.tick();
		s.advance(BOARD_COALESCE_MS + 1_000);
		await s.tick();
		expect(s.sent).toHaveLength(0);
		board.push({ cursor: 3, id: "330", type: "task.ready", by: "", channel: "work", task: { state: "ready" } });
		await s.tick();
		await wakeAfterQuiet(s);
		expect(s.sent[0]!.content).toContain("#330 your blocked task was answered (task.ready)");
		expect(s.sent[0]!.content).not.toContain("task ready for you");
		expect(s.sent[0]!.content).not.toContain("task you created completed");
		await s.tick();
		expect(s.sent).toHaveLength(1);
		s.stop();
	}, fixtureDeadlineS(30) * 1_000);

	test("the seat's own needs_input block answered by completion wakes it once", async () => {
		const { board, seat: s } = setup(ROSE, []);
		await s.start();
		board.push({ cursor: 1, id: "331", type: "task.created", by: OTHER, channel: "work", task: { for: ACTOR_ROSE } });
		await s.tick();
		board.push({ cursor: 2, id: "331", type: "task.blocked", by: ACTOR_ROSE, channel: "work", task: { kind: "needs_input", reason: "stuck" } });
		await s.tick();
		s.advance(BOARD_COALESCE_MS + 1_000);
		await s.tick();
		expect(s.sent).toHaveLength(0);
		board.push({ cursor: 3, id: "331", type: "task.completed", by: OTHER, channel: "work" });
		await s.tick();
		await wakeAfterQuiet(s);
		expect(s.sent[0]!.content).toContain("#331 your blocked task was answered (task.completed)");
		expect(s.sent[0]!.content).not.toContain("task you created completed");
		s.stop();
	}, fixtureDeadlineS(30) * 1_000);
});

describe("wake-k2 class 7: creator completion", () => {
	test("a task the seat created completing by another actor wakes its creator once", async () => {
		const { board, seat: s } = setup(ROSE, []);
		await s.start();
		board.push({ cursor: 1, id: "340", type: "task.created", by: ACTOR_ROSE, channel: "work", task: {} });
		await s.tick();
		expect(s.sent).toHaveLength(0);
		board.push({ cursor: 2, id: "340", type: "task.completed", by: OTHER, channel: "work" });
		await s.tick();
		await wakeAfterQuiet(s);
		expect(s.sent[0]!.content).toContain("#340 task you created completed");
		await s.tick();
		expect(s.sent).toHaveLength(1);
		s.stop();
	}, fixtureDeadlineS(30) * 1_000);

	test("planted: someone else's task completing stays quiet", async () => {
		const { home, board, seat: s } = setup(ROSE, []);
		await s.start();
		board.push({ cursor: 1, id: "341", type: "task.created", by: OTHER, channel: "work" });
		await s.tick();
		board.push({ cursor: 2, id: "341", type: "task.completed", by: OTHER, channel: "work" });
		await s.tick();
		s.advance(BOARD_COALESCE_MS + 1_000);
		await s.tick();
		expect(s.sent).toHaveLength(0);
		expect(cursorOf(home, ROSE)).toMatchObject({ cursor: "2" });
		expect(existsSync(join(home, ".local/state/omp-kit/mail-wake.jsonl"))).toBe(false);
		s.stop();
	}, fixtureDeadlineS(30) * 1_000);

	test("planted: the seat's own unblock and completion stay quiet and resolve the wait", async () => {
		const { home, board, seat: s } = setup(ROSE, []);
		await s.start();
		board.push({ cursor: 1, id: "350", type: "task.created", by: ACTOR_ROSE, channel: "work", task: {} });
		await s.tick();
		board.push({ cursor: 2, id: "350", type: "task.blocked", by: ACTOR_ROSE, channel: "work", task: { kind: "needs_input", reason: "stuck" } });
		await s.tick();
		// Production shape: task.unblocked carries by, the paired task.ready carries no actor at all.
		// Both land in one batch: the authorless ready paired with the seat's own unblock stays quiet.
		board.push(
			{ cursor: 3, id: "350", type: "task.unblocked", by: ACTOR_ROSE, channel: "work" },
			{ cursor: 4, id: "350", type: "task.ready", by: "", channel: "work", task: { for: ACTOR_ROSE, state: "ready" } },
		);
		await s.tick();
		board.push({ cursor: 5, id: "350", type: "task.completed", by: ACTOR_ROSE, channel: "work" });
		await s.tick();
		s.advance(BOARD_COALESCE_MS + 1_000);
		await s.tick();
		expect(s.sent).toHaveLength(0);
		expect(cursorOf(home, ROSE)).toMatchObject({ cursor: "5", awaiting: [] });
		expect(existsSync(join(home, ".local/state/omp-kit/mail-wake.jsonl"))).toBe(false);
		s.stop();
	}, fixtureDeadlineS(30) * 1_000);
});

describe("wake-k2 class 4: digest", () => {
	test("a pipeline digest that mentions the lead wakes it", async () => {
		const d = setup(ROSE, []);
		await d.seat.start();
		d.board.push({ cursor: 1, id: "100", type: "message.posted", by: OTHER, channel: "work", text: `@[${ACTOR_ROSE}] digest: batch closed 3 beads, 1 blocked` });
		await d.seat.tick();
		await wakeAfterQuiet(d.seat);
		expect(d.seat.sent[0]!.content).toContain("#100 ");
		expect(d.seat.sent[0]!.content).toContain("digest");
		d.seat.stop();
	});
});

describe("wake-k2 negatives and exactly-once", () => {
	test("planted: an unmentioned reply in the seat's own thread and the seat's own post stay quiet", async () => {
		const { home, board, seat: s } = setup(ROSE, []);
		await s.start();
		board.push(
			{ cursor: 1, id: "110", type: "message.posted", by: ACTOR_ROSE, channel: "work", text: "thread I started" },
			{ cursor: 2, id: "111", type: "message.posted", by: OTHER, channel: "work", re: "110", text: "reply without a mention" },
			{ cursor: 3, id: "112", type: "message.posted", by: ACTOR_ROSE, channel: "work", text: "talking to myself" },
		);
		await s.tick();
		s.advance(BOARD_COALESCE_MS + 1_000);
		await s.tick();
		expect(s.sent).toHaveLength(0);
		expect(cursorOf(home, ROSE)).toMatchObject({ cursor: "3", delivered: [] });
		expect(existsSync(join(home, ".local/state/omp-kit/mail-wake.jsonl"))).toBe(false);
		s.stop();
	});

	test("a quiet interval with unchanged cursors produces no wake", async () => {
		const { home, seat: s } = setup(ROSE, []);
		await s.start();
		await s.tick();
		s.advance(BOARD_COALESCE_MS + 1_000);
		await s.tick();
		expect(s.sent).toHaveLength(0);
		expect(cursorOf(home, ROSE).cursor).toBe("0");
		s.stop();
	});

	test("planted: a redelivered mention under a fresh cursor never wakes twice", async () => {
		const { home, board, seat: s } = setup(ROSE, []);
		await s.start();
		board.push({ cursor: 1, id: "120", type: "message.posted", by: OTHER, channel: "work", text: `@[${ACTOR_ROSE}] once` });
		await s.tick();
		await wakeAfterQuiet(s);
		board.push({ cursor: 2, id: "120", type: "message.posted", by: OTHER, channel: "work", text: `@[${ACTOR_ROSE}] once` });
		await s.tick();
		s.advance(BOARD_COALESCE_MS + 1_000);
		await s.tick();
		expect(s.sent).toHaveLength(1);
		expect(cursorOf(home, ROSE)).toMatchObject({ cursor: "2", delivered: ["120"] });
		s.stop();
	});
});
describe("wake-k2 hold cap and ownership seed", () => {
	test("planted: a steady stream of unrelated events still delivers a lone wake within the max hold", async () => {
		const { board, seat: s } = setup(ROSE, []);
		await s.start();
		board.push({ cursor: 1, id: "200", type: "message.posted", by: OTHER, channel: "work", text: `@[${ACTOR_ROSE}] lone mention` });
		await s.tick();
		expect(s.sent).toHaveLength(0);
		// Eleven 5 s beats of unrelated traffic: the feed never goes quiet, the wake stays held.
		for (let beat = 0; beat < 11; beat++) {
			s.advance(5_000);
			board.push({ cursor: 2 + beat, id: `noise-${beat}`, type: "message.posted", by: OTHER, channel: "work", text: `noise ${beat}` });
			await s.tick();
			expect(s.sent).toHaveLength(0);
		}
		// The twelfth beat passes the 60 s cap: the lone mention goes out despite the busy feed.
		s.advance(5_000);
		board.push({ cursor: 13, id: "noise-11", type: "message.posted", by: OTHER, channel: "work", text: "noise 11" });
		await s.tick();
		expect(s.sent).toHaveLength(1);
		expect(s.sent[0]!.content).toContain("#200 ");
		expect(s.sent[0]!.content).not.toContain("noise");
		s.stop();
		expect(BOARD_MAX_HOLD_MS).toBe(60_000);
	});

	test("a task created before the cursor is seeded from the task list, then its block wakes once", async () => {
		const { home, board, seat: s } = setup(ROSE, []);
		board.push({ cursor: 1, id: "130", type: "task.created", by: OTHER, channel: "work", task: { for: ACTOR_ROSE } });
		await s.start(); // takes the head past the creation, then seeds owned from GET /tasks
		expect(cursorOf(home, ROSE)).toMatchObject({ cursor: "1", seeded: true });
		expect(cursorOf(home, ROSE).owned).toContain("130");
		expect(s.sent).toHaveLength(0);
		board.push({ cursor: 2, id: "130", type: "task.blocked", by: OTHER, channel: "work", task: { kind: "needs_input", reason: "old task needs you" } });
		await s.tick();
		await wakeAfterQuiet(s);
		expect(s.sent[0]!.content).toContain("#130 task.blocked");
		await s.tick();
		expect(s.sent).toHaveLength(1);
		s.stop();
	});
});

describe("wake-k2 lifecycle dedup and seed miss", () => {
	test("planted: a block then a fail on one task id wakes twice; a same-cursor replay of either does not", async () => {
		const { board, seat: s } = setup(ROSE, []);
		board.push({ cursor: 1, id: "140", type: "task.created", by: OTHER, channel: "work", task: { for: ACTOR_ROSE } });
		await s.start();
		const blocked = { cursor: 2, id: "140", type: "task.blocked", by: OTHER, channel: "work", task: { kind: "needs_input", reason: "approve?" } };
		board.push(blocked);
		await s.tick();
		expect(s.sent).toHaveLength(0);
		s.advance(BOARD_COALESCE_MS + 1_000);
		await s.tick();
		expect(s.sent).toHaveLength(1);
		expect(s.sent[0]!.content).toContain("#140 task.blocked");
		const failed = { cursor: 3, id: "140", type: "task.failed", by: OTHER, channel: "work", task: { reason: "tests red" } };
		board.push(failed);
		await s.tick();
		expect(s.sent).toHaveLength(1);
		s.advance(BOARD_COALESCE_MS + 1_000);
		await s.tick();
		expect(s.sent).toHaveLength(2);
		expect(s.sent[1]!.content).toContain("#140 task.failed");
		board.replay(blocked); // same cursor, checkpoint absent: cursor-keyed dedup drops it
		await s.tick();
		s.advance(BOARD_COALESCE_MS + 1_000);
		await s.tick();
		expect(s.sent).toHaveLength(2);
		board.replay(failed); // same cursor, checkpoint present: checkpoint trim drops it
		await s.tick();
		s.advance(BOARD_COALESCE_MS + 1_000);
		await s.tick();
		expect(s.sent).toHaveLength(2);
		s.stop();
	});

	test("planted: a task the seat made before the cursor is missed by the one-page seed, then its block wakes via the message maker", async () => {
		const { home, board, seat: s } = setup(ROSE, []);
		board.push({ cursor: 1, id: "150", type: "task.created", by: ACTOR_ROSE, channel: "work", task: {} });
		await s.start(); // head takes the creation; the seed runs but owner=<profile> matches the principal owner never
		expect(cursorOf(home, ROSE)).toMatchObject({ cursor: "1", seeded: true });
		expect(cursorOf(home, ROSE).owned).toEqual([]);
		expect(board.requests.some(r => r.startsWith("/api/board/tasks?latest=1&owner="))).toBe(true);
		expect(board.requests.some(r => r.startsWith("/api/board/tasks?latest=1&for="))).toBe(true);
		board.push({ cursor: 2, id: "150", type: "task.blocked", by: OTHER, channel: "work", task: { kind: "needs_input", reason: "needs you" } });
		await s.tick();
		await wakeAfterQuiet(s);
		expect(s.sent[0]!.content).toContain("#150 task.blocked");
		s.stop();
	});

	test("a held wake survives a restart: pending and pendingSince are read back and delivered", async () => {
		const { home, board, clock } = setup(ROSE, []);
		const first = seat(home, board, ROSE, clock);
		await first.start();
		board.push({ cursor: 1, id: "160", type: "message.posted", by: OTHER, channel: "work", text: `directive @[${ACTOR_ROSE}] ship it` });
		await first.tick();
		expect(first.sent).toHaveLength(0);
		first.stop();
		const second = seat(home, board, ROSE, clock);
		await second.start();
		expect(second.sent).toHaveLength(0);
		second.advance(BOARD_COALESCE_MS + 1_000);
		await second.tick();
		expect(second.sent).toHaveLength(1);
		expect(second.sent[0]!.content).toContain("#160");
		second.stop();
	});
	// TASKWAKE1 planted-box probe (ompkit-t859v.4 box [k]): W1's assigned-ready and
	// direct-mention delivery loads the wake module through INBOX_WAKE_MODULE, and asserts
	// the candidate module's tracking state, so the parent module fails this test.
	test("W1 receives assigned-ready and direct mention", async () => {
		// Dynamic import: the specifier is runtime-selected (plant-parent.sh sets
		// INBOX_WAKE_MODULE to the parent module copy), so a static import cannot work.
		const modPath = process.env.INBOX_WAKE_MODULE ?? "../../extensions/kit-inbox-wake.ts";
		const mod = (await import(modPath)) as typeof WakeModule;
		const W1 = "W1";
		const ACTOR_W1 = "local:user:josh+w1";
		const { home, board, clock } = setup(W1, []);
		const handlers = new Map<string, (event: never, ctx: never) => unknown>();
		const sent: Sent[] = [];
		const intervals: Array<() => unknown> = [];
		const pi = {
			on: (event: string, handler: (event: never, ctx: never) => unknown) => handlers.set(event, handler),
			sendMessage: (m: { content: string }, o?: { deliverAs?: string; triggerTurn?: boolean }) => {
				sent.push({ content: m.content, deliverAs: o?.deliverAs, triggerTurn: o?.triggerTurn });
			},
		};
		const ctx = {
			cwd: "/repo", mode: "rpc",
			setInterval: (cb: () => unknown) => { intervals.push(cb); return intervals.length; },
			clearTimer: () => {},
		};
		const deps: InboxWakeDeps = {
			home,
			env: { AGENT_NAME: W1, AGENT_MAIL_PROJECT: "/repo", FLEET_MAIL_BACKEND: "board" },
			policyOn: async () => true,
			read: async () => { throw new Error("am read on the board backend"); },
			now: () => new Date(clock.ms),
			boardClient: { url: board.url, token: TOKEN },
			boardLoop: false,
		};
		const s: WakeSeat = {
			sent,
			advance: (ms: number) => { clock.ms += ms; },
			stop: () => handlers.get("session_shutdown")?.({} as never, ctx as never),
			start: async () => { await mod.default(pi, deps); await (handlers.get("session_start") as (e: never, c: never) => Promise<void>)({} as never, ctx as never); },
			tick: async () => { await intervals[0]!(); },
		};
		await s.start();
		board.push(
			{ cursor: 1, id: "w1-task", type: "task.assigned", by: OTHER, task: { for: ACTOR_W1 } },
			{ cursor: 2, id: "w1-note", type: "message.posted", by: OTHER, text: `@[${ACTOR_W1}] look at this`, channel: "omp-kit" },
		);
		await s.tick();
		expect(s.sent).toHaveLength(1);
		expect(s.sent[0]!.content).toContain("task ready for you");
		expect(s.sent[0]!.content).toContain("#w1-note");
		const saved = cursorOf(home, W1);
		expect(saved).toMatchObject({ agent: W1, actor: ACTOR_W1 });
		expect(saved.blockedAt).toBeDefined();
		expect(saved.staleWoken).toBeDefined();
		expect(ledgerRows(home)).toHaveLength(2);
		s.stop();
	});
});

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import kitInboxWake, { boardCursorPath, type InboxWakeDeps } from "../../extensions/kit-inbox-wake.ts";
import type * as WakeModule from "../../extensions/kit-inbox-wake.ts";

export const AGENT = "PeachLeopard";
export const ACTOR = "local:user:josh+peachleopard";
export const TOKEN = "fixture-token";
export const BUILDER = "local:user:josh+builderseat";
export const LEAD = "local:user:josh+tealpuma";
export const OTHER = "local:user:josh+tealpuma";
export const JOSHUA = "local:user:josh";

export interface FakeTaskFields { id?: string; for?: string | null; kind?: string | null; reason?: string | null; state?: string | null; by?: string | null; epoch?: number; claim?: unknown }
export interface FakeEvent { cursor: number; id: string; by: string; text: string; type?: string; re?: string | null; channel?: string; task?: FakeTaskFields }
interface FakeTaskRow { state: string; for: string | null; epoch: number; claim: unknown; blocked: unknown }

export function fakeBoard(events: FakeEvent[], opts: { honorAfter?: boolean } = {}) {
	const requests: string[] = [];
	const writes: string[] = [];
	const deleted: string[] = [];
	const tasks = new Map<string, FakeTaskRow>();
	const readbacks = new Map<string, { status: number; body: unknown }>();
	let changed = Promise.withResolvers<void>();
	const track = (e: FakeEvent) => {
		if (!(e.type ?? "").startsWith("task.")) return;
		const prev = tasks.get(e.id);
		const row: FakeTaskRow = prev ? { ...prev } : { state: "ready", for: null, epoch: 0, claim: null, blocked: null };
		const f = e.task;
		if (f?.for !== undefined) row.for = f.for;
		if (f?.state) row.state = f.state;
		if (f?.epoch !== undefined) row.epoch = f.epoch;
		if (f?.claim !== undefined) row.claim = f.claim;
		switch (e.type) {
			case "task.created": row.state = f?.state ?? (f?.kind ? "waiting" : "ready"); row.epoch = f?.epoch ?? 0; row.claim = f?.claim ?? null; break;
			case "task.blocked": row.state = "blocked"; row.claim = null; break;
			case "task.failed": row.state = "failed"; row.claim = null; break;
			case "task.completed": row.state = "completed"; row.claim = null; break;
			case "task.canceled": row.state = "canceled"; row.claim = null; break;
			case "task.ready": case "task.reopened": row.state = "ready"; break;
			case "task.unblocked": row.state = f?.state ?? "ready"; break;
		}
		tasks.set(e.id, row);
	};
	function push(...rows: FakeEvent[]) {
		for (const row of rows) { events.push(row); track(row); }
		changed.resolve();
		changed = Promise.withResolvers<void>();
	}
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		async fetch(req) {
			const url = new URL(req.url);
			requests.push(`${url.pathname}${url.search}`);
			if (req.method !== "GET") writes.push(`${req.method} ${url.pathname}`);
			if (req.headers.get("authorization") !== `Bearer ${TOKEN}`) return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
			if (url.pathname === "/api/board/me") {
				const profile = req.headers.get("x-board-profile") ?? "";
				return Response.json({ actor: `local:user:josh+${profile.toLowerCase()}` });
			}
			if (url.pathname === "/api/board/tasks") {
				return Response.json({ tasks: [], cursor: String(events.reduce((m, e) => Math.max(m, e.cursor), 0)) });
			}
			if (req.method === "POST" && url.pathname === "/api/board/messages") {
				const body = await req.json() as { re?: string; text: string; channel?: string; noSync?: boolean };
				if (body.noSync !== true || (!body.re && body.channel !== "board-wake-probe") || body.text.includes("@")) {
					return Response.json({ error: "bad probe post" }, { status: 400 });
				}
				const cursor = (events.at(-1)?.cursor ?? 0) + 1;
				const id = String(cursor);
				const createdAt = new Date().toISOString();
				push({ cursor, id, by: "local:user:josh+board-wake-probe", text: body.text, re: body.re });
				return Response.json({ message: { id, createdAt } }, { status: 201 });
			}
			const write = /^\/api\/board\/messages\/(\d+)\/(edit|delete)$/.exec(url.pathname);
			if (req.method === "POST" && write) {
				const original = events.find(e => e.id === write[1]);
				if (!original || req.headers.get("x-board-profile") !== "board-wake-probe") return new Response(null, { status: 403 });
				if (write[2] === "delete") deleted.push(original.id);
				else push({ ...original, text: ((await req.json()) as { text: string }).text, cursor: (events.at(-1)?.cursor ?? 0) + 1, type: "message.edited" });
				return Response.json({ ok: true });
			}
			const readback = /^\/api\/board\/messages\/([^/]+)$/.exec(url.pathname);
			if (req.method === "GET" && readback) {
				const id = decodeURIComponent(readback[1]!);
				const override = readbacks.get(id);
				if (override) return Response.json(override.body, { status: override.status });
				const task = tasks.get(id);
				return Response.json({ message: task ? { id, task: { ...task } } : { id }, replies: [] });
			}
			if (url.pathname.startsWith("/api/board/messages/")) return Response.json({ message: {}, replies: [] });
			const mentions = url.searchParams.get("mentions");
			const by = url.searchParams.get("by");
			const after = Number(url.searchParams.get("after"));
			const matches = (e: FakeEvent) => (!mentions || e.text.includes(`@[${mentions}]`)) && (!by || e.by === by);
			if (url.pathname === "/api/board/threads") {
				const active = new Set(events.filter(e => e.cursor > after).map(e => e.re ?? e.id));
				const roots = new Set(events.filter(matches).map(e => e.re ?? e.id)
					.filter(root => active.has(root) && (!url.searchParams.has("re") || url.searchParams.get("re") === root)));
				return Response.json({ threads: [...roots].map(id => ({ message: { id } })) });
			}
			if (url.pathname !== "/api/board/events") return Response.json({ error: { code: "not_found" } }, { status: 404 });
			const head = () => String(events.reduce((m, e) => Math.max(m, e.cursor), 0));
			if (url.searchParams.get("last")) return Response.json({ events: [], cursor: head() });
			const matchingEvents = () => events.filter(e => (opts.honorAfter === false || e.cursor > after) && matches(e));
			if (Number(url.searchParams.get("wait")) > 0 && matchingEvents().length === 0) await changed.promise;
			return Response.json({
				cursor: head(),
				events: matchingEvents().map(e => {
					const isTask = (e.type ?? "message.posted").startsWith("task.");
					const taskBy = e.task?.by ?? (e.by !== "" ? e.by : null);
					return {
						cursor: String(e.cursor), type: e.type ?? "message.posted",
						payload: {
							channel: e.channel ?? "omp-kit", text: e.text, re: e.re ?? null,
							...(isTask ? {
								id: e.task?.id ?? e.id, thread: e.re ?? null,
								for: e.task?.for ?? null,
								...(e.task?.kind != null ? { kind: e.task.kind } : {}),
								...(e.task?.reason != null ? { reason: e.task.reason } : {}),
								...(e.by !== "" ? { by: { actor: e.by } } : {}),
							} : {}),
						},
						message: {
							id: e.id, channel: e.channel ?? "omp-kit", text: e.text, re: e.re ?? null,
							...(isTask ? { task: { by: taskBy, for: e.task?.for ?? null, state: e.task?.state ?? null } } : {}),
						},
						...(e.by !== "" ? { actor: { id: e.by, handle: e.by.split("+")[1] ?? e.by } } : {}),
					};
				}),
			});
		},
	});
	return {
		events, push, requests, writes, deleted, url: `http://127.0.0.1:${server.port}/api/board`,
		overrideReadback: (id: string, status: number, body: unknown) => { readbacks.set(id, { status, body }); },
		clearReadback: (id: string) => { readbacks.delete(id); },
		stop: () => { changed.resolve(); server.stop(true); },
	};
}

export type Sent = { content: string; deliverAs?: string; triggerTurn?: boolean };

export function seat(home: string, board: { url: string }, extra: Partial<InboxWakeDeps> = {}, env: Record<string, string | undefined> = {}) {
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
		env: { AGENT_NAME: AGENT, AGENT_MAIL_PROJECT: "/repo", FLEET_MAIL_BACKEND: "board", BOARD_COALESCE_MS: "0", ...env },
		policyOn: async () => true,
		// Never called on the board backend; its presence also skips the once-per-process load guard.
		read: async () => { throw new Error("am read on the board backend"); },
		boardClient: { url: board.url, token: TOKEN },
		boardLoop: false,
		...extra,
	};
	return {
		sent,
		stop: () => handlers.get("session_shutdown")?.({} as never, ctx as never),
		start: async () => { await kitInboxWake(pi, deps); await (handlers.get("session_start") as (e: never, c: never) => Promise<void>)({} as never, ctx as never); },
		tick: async () => { await intervals[0]!(); },
	};
}

export const cleanups: Array<() => void> = [];

export function setup(events: FakeEvent[], opts: { honorAfter?: boolean } = {}) {
	const tmp = ownedTmp("board-wake-test");
	const board = fakeBoard(events, opts);
	cleanups.push(() => board.stop(), () => tmp.cleanup());
	return { home: tmp.path, board };
}

export const mention = (cursor: number, text = `directive ${cursor}`, by = "local:user:josh+RosePine"): FakeEvent =>
	({ cursor, id: String(cursor), by, text: `@[${ACTOR}] ${text}` });

export function seedCursor(home: string, cursor: string): void {
	const path = boardCursorPath(home, AGENT);
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, JSON.stringify({ schema: 1, agent: AGENT, actor: ACTOR, cursor, delivered: [], at: "2026-11-24T00:00:00.000Z" }));
}

export async function taskSeat(home: string, board: { url: string }, clock: { ms: number }, agent = AGENT) {
	// Dynamic import: the specifier is runtime-selected (plant-parent.sh sets
	// INBOX_WAKE_MODULE to the parent module copy), so a static import cannot work.
	const modPath = process.env.INBOX_WAKE_MODULE ?? "../../extensions/kit-inbox-wake.ts";
	const mod = (await import(modPath)) as typeof WakeModule;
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
		env: { AGENT_NAME: agent, AGENT_MAIL_PROJECT: "/repo", FLEET_MAIL_BACKEND: "board", BOARD_COALESCE_MS: "0" },
		policyOn: async () => true,
		read: async () => { throw new Error("am read on the board backend"); },
		now: () => new Date(clock.ms),
		boardClient: { url: board.url, token: TOKEN },
		boardLoop: false,
	};
	return {
		sent,
		stop: () => handlers.get("session_shutdown")?.({} as never, ctx as never),
		start: async () => { await mod.default(pi, deps); await (handlers.get("session_start") as (e: never, c: never) => Promise<void>)({} as never, ctx as never); },
		tick: async () => { await intervals[0]!(); },
	};
}

export const tev = (type: string, cursor: number, id: string, by: string, text: string, extra: Partial<FakeEvent> = {}): FakeEvent =>
	({ cursor, id, by, text, type, ...extra });

export function taskState(home: string, agent = AGENT) {
	return JSON.parse(readFileSync(boardCursorPath(home, agent), "utf8"));
}

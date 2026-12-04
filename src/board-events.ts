import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Board event source for kit-inbox-wake. GET /events with `wait` and `after` is the HTTP transport for
 * `vb wait --after` (93 ms raw versus 1.43 s p50 via the CLI, BoardParity P4). Cursors stay opaque.
 */

export interface BoardClient {
	/** The board's mount, e.g. http://127.0.0.1:4178/api/board (no trailing slash). */
	url: string;
	token: string;
}

export interface BoardEvent {
	cursor: string;
	type: string;
	channel: string;
	/** The message the event concerns (string id). */
	messageId: string;
	/** Who did it: actor id and handle. */
	by: string;
	byHandle: string;
	text: string;
	/** Task thread id for task.* events (the payload id); empty otherwise. */
	taskId: string;
	/** Assignee actor for task.created/task.assigned; empty when unassigned or not a task event. */
	taskFor: string;
	/** Actor that performed the task transition (payload by.actor); empty when absent. */
	taskBy: string;
	/** Maker actor attached to the task message (message.task.by); empty when absent. */
	taskMsgBy: string;
	/** Assignee actor attached to the task message (message.task.for); empty when absent. */
	taskMsgFor: string;
	/** task.blocked kind (e.g. needs_input); empty otherwise. */
	taskKind: string;
	/** task.blocked/task.failed reason; empty otherwise. */
	taskReason: string;
}

export interface BoardRead {
	events: BoardEvent[];
	cursor: string;
}

/** Joshua's own actor on a local board: posting as himself carries no profile suffix. Seats share his principal with one. */
export const JOSHUA_ACTOR = "local:user:josh";

/** A post by Joshua himself, not by one of the seats under his principal. */
export function isJoshuaPost(by: string): boolean {
	return by === JOSHUA_ACTOR;
}

/** The channel (threads share their root's channel) whose Joshua posts wake the chief. */
export function isDecisionsChannel(channel: string): boolean {
	return channel === "decisions" || channel.startsWith("decisions/");
}

/** The chief seat: the PeachLeopard agent, however its actor spells the profile. */
export function isChiefSeat(agent: string, actor: string): boolean {
	if (agent.toLowerCase() === "peachleopard") return true;
	const plus = actor.toLowerCase().lastIndexOf("+");
	return plus >= 0 && actor.slice(plus + 1).toLowerCase() === "peachleopard";
}

/** A task payload assignee naming this seat: the full actor id or its profile name. */
export function taskAddressesSeat(forValue: string, agent: string, actor: string): boolean {
	if (forValue === "") return false;
	if (forValue === actor) return true;
	const low = forValue.toLowerCase();
	if (low === agent.toLowerCase()) return true;
	return actor.toLowerCase().endsWith(`+${low}`);
}

/** Margin over the server-side hold for the TCP and JSON round trip. */
const REQUEST_MARGIN_S = 10;

export const DEFAULT_MAIL_BACKEND = "board";

/** Credential directory for the kit's local Board. */
export function kitBoardLocalDir(home: string): string {
	return join(home, ".local", "share", "omp-kit", "board-trial", "xdg", "board", "local");
}

/** Check the literal authority before URL parsing can normalize aliases or strip empty userinfo. */
export function isLoopbackBoardUrl(url: string): boolean {
	return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?(?:[/?#]|$)/i.test(url) && URL.canParse(url);
}

/** Explicit credentials win; otherwise try the XDG override, kit Board, then standard home config. */
export function boardClientFromEnv(home: string, env: Readonly<Record<string, string | undefined>>): BoardClient | null {
	const strip = (u: string) => { let end = u.length; while (end > 0 && u[end - 1] === "/") end--; return u.slice(0, end); };
	if (env.BOARD_URL && env.BOARD_TOKEN)
		return isLoopbackBoardUrl(env.BOARD_URL) ? { url: strip(env.BOARD_URL), token: env.BOARD_TOKEN } : null;
	const dirs = [
		...(env.XDG_CONFIG_HOME ? [join(env.XDG_CONFIG_HOME, "board", "local")] : []),
		kitBoardLocalDir(home),
		join(home, ".config", "board", "local"),
	];
	for (const dir of dirs) {
		try {
			for (const name of readdirSync(dir).filter(n => n.endsWith(".json")).sort()) {
				const doc = JSON.parse(readFileSync(join(dir, name), "utf8"));
				if (typeof doc?.url === "string" && typeof doc?.token === "string") {
					return isLoopbackBoardUrl(doc.url) ? { url: strip(doc.url), token: doc.token } : null;
				}
			}
		} catch { /* This directory is unavailable; continue to the next source. */ }
	}
	return null;
}

async function getJson(client: BoardClient, path: string, profile: string, timeoutS: number, signal?: AbortSignal): Promise<unknown | null> {
	const url = `${client.url}${path}`;
	if (!isLoopbackBoardUrl(url)) return null;
	try {
		const signals = [AbortSignal.timeout(timeoutS * 1000), ...(signal ? [signal] : [])];
		const res = await fetch(url, {
			headers: { authorization: `Bearer ${client.token}`, "x-board-profile": profile, accept: "application/json" },
			redirect: "error",
			signal: AbortSignal.any(signals),
		});
		if (!res.ok) return null;
		return await res.json();
	} catch {
		return null;
	}
}

/** The actor id the board gives this seat's profile (`GET /me`), the form `mentions=` takes. */
export async function boardActor(client: BoardClient, agent: string, signal?: AbortSignal): Promise<string | null> {
	const me = await getJson(client, "/me", agent, 10, signal) as { actor?: unknown } | null;
	return typeof me?.actor === "string" && me.actor !== "" ? me.actor : null;
}

function str(v: unknown): string {
	return typeof v === "string" ? v : "";
}

function parseEvents(doc: unknown): BoardRead | null {
	const d = doc as { events?: unknown; cursor?: unknown } | null;
	if (!d || !Array.isArray(d.events) || typeof d.cursor !== "string" || d.cursor === "") return null;
	const events: BoardEvent[] = [];
	for (const raw of d.events as Array<Record<string, any>>) {
		if (typeof raw?.cursor !== "string") continue;
		const payload = (raw.payload ?? {}) as Record<string, any>;
		const payloadBy = payload.by && typeof payload.by === "object" ? payload.by as Record<string, any> : null;
		events.push({
			cursor: raw.cursor,
			type: str(raw.type),
			channel: str(raw.message?.channel ?? payload.channel),
			messageId: str(raw.message?.id ?? payload.id),
			by: str(raw.actor?.id),
			byHandle: str(raw.actor?.handle) || str(raw.actor?.name),
			text: str(raw.message?.text ?? payload.text),
			taskId: str(payload.id),
			taskFor: typeof payload.for === "string" ? payload.for : "",
			taskBy: payloadBy !== null ? str(payloadBy.actor) : "",
			taskMsgBy: str(raw.message?.task?.by),
			taskMsgFor: str(raw.message?.task?.for),
			taskKind: str(payload.kind),
			taskReason: str(payload.reason),
		});
	}
	return { events, cursor: d.cursor };
}

/** The feed's current end for this actor, without any backlog (`last=1` answers at once with the feed's end as cursor). */
export async function boardHead(client: BoardClient, agent: string, actor: string, signal?: AbortSignal): Promise<string | null> {
	const doc = await getJson(client, `/events?mentions=${encodeURIComponent(actor)}&last=1`, agent, 20, signal);
	return parseEvents(doc)?.cursor ?? null;
}

/** Direct mentions, chief/Joshua decisions posts, and owned task block/fail events, with a checkpoint that also consumes skipped Board activity. */
export async function boardEventsAfter(
	client: BoardClient, agent: string, actor: string, after: string, waitS: number, signal?: AbortSignal,
	opts: { owned?: readonly string[]; chief?: boolean } = {},
): Promise<(BoardRead & { learned: string[]; sawEvents: boolean }) | null> {
	const position = `after=${encodeURIComponent(after)}`;
	const q = `${position}&wait=${Math.max(0, Math.min(300, Math.floor(waitS)))}`;
	const read = parseEvents(await getJson(client, `/events?${q}`, agent, waitS + REQUEST_MARGIN_S, signal));
	if (read === null) return null;
	// A reconnecting feed can re-emit the checkpoint with its prefix. Drop that prefix without ordering opaque cursors.
	const checkpoint = read.events.findLastIndex(e => e.cursor === after);
	const fresh = read.events.filter((_e, index) => index > checkpoint);
	if (fresh.length === 0) return { events: [], cursor: read.cursor, learned: [], sawEvents: false };

	// Keep Board's exact direct-mention matcher; only take results in this batch, never advance on a side read.
	const who = encodeURIComponent(actor);
	const direct = parseEvents(await getJson(client, `/events?mentions=${who}&${position}&wait=0`, agent, 10, signal));
	if (direct === null) return null;
	const addressed = new Set(direct.events.map(e => e.cursor));

	const owned = new Set(opts.owned ?? []);
	const learned: string[] = [];
	const wake: BoardEvent[] = [];
	const chief = opts.chief ?? false;
	for (const e of fresh) {
		if (e.type === "message.posted") {
			if (e.by === actor || e.messageId === "") continue;
			if (addressed.has(e.cursor)) wake.push(e); // class 1: a direct mention of this seat
			else if (chief && isJoshuaPost(e.by) && isDecisionsChannel(e.channel)) wake.push(e); // class 2: Joshua in decisions wakes the chief
		} else if (e.type === "task.created" || e.type === "task.assigned") {
			const key = e.taskId !== "" ? e.taskId : e.messageId;
			if (key !== "" && (taskAddressesSeat(e.taskFor, agent, actor) || (e.type === "task.created" && (e.by === actor || e.taskBy === actor)))) {
				if (!owned.has(key)) { owned.add(key); learned.push(key); }
			}
		} else if (e.type === "task.blocked" || e.type === "task.failed") {
			const key = e.taskId !== "" ? e.taskId : e.messageId;
			if (key === "" || e.by === actor || e.taskBy === actor) continue; // the seat's own transition never wakes it
			if (owned.has(key) || taskAddressesSeat(e.taskFor, agent, actor)
				|| e.taskMsgBy === actor || taskAddressesSeat(e.taskMsgFor, agent, actor)) wake.push(e); // class 3: owned task blocked/failed
		}
		// Everything else (task.completed/task.ready, edits, deletes, reactions, ...) is consumed silently.
	}
	return { events: wake, cursor: read.cursor, learned, sawEvents: true };
}

/** One bounded page of task ids from the Board's task list; null when unreadable. No pagination: a seed, not a sync. */
const SEED_PAGE = 100;

async function boardTaskIds(client: BoardClient, agent: string, query: string, signal?: AbortSignal): Promise<string[] | null> {
	const doc = await getJson(client, `/tasks?${query}&limit=${SEED_PAGE}`, agent, 10, signal) as
		{ tasks?: Array<{ message?: { id?: unknown }; id?: unknown }> } | null;
	if (!doc || !Array.isArray(doc.tasks)) return null;
	const ids: string[] = [];
	for (const t of doc.tasks) {
		const id = typeof t?.message?.id === "string" ? t.message.id
			: (typeof t?.id === "string" ? t.id : "");
		if (id !== "" && !ids.includes(id)) ids.push(id);
	}
	return ids;
}

/** Tasks this seat made (`owner`) or is assigned (`for`): one page each, once per seat, never per poll. */
export async function boardSeedOwned(client: BoardClient, agent: string, actor: string, signal?: AbortSignal): Promise<string[] | null> {
	const [made, assigned] = await Promise.all([
		boardTaskIds(client, agent, `latest=1&owner=${encodeURIComponent(actor)}`, signal),
		boardTaskIds(client, agent, `latest=1&for=${encodeURIComponent(actor)}`, signal),
	]);
	if (made === null || assigned === null) return null;
	return [...new Set([...made, ...assigned])];
}

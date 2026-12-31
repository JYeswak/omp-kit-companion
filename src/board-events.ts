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
	/** Board's `re`: the thread root for a reply; empty for a root or non-message event. */
	threadRoot?: string;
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
	/** Attached task state (message.task.state, e.g. ready); empty when absent or not a task event. */
	taskMsgState: string;
	/** Wake classes this event was classified under (`assigned-ready`, `awaited-answer`,
	 *  `creator-completed`, `+`-joined); set by boardEventsAfter, absent otherwise. */
	wakeTag?: string;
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

/**
 * A re-emitted message.posted event is stale when its numeric message id is at or below the
 * stored feed cursor. Task transitions and edits keep their own freshness rules.
 */
export function staleBoardMessage(event: BoardEvent, cursor: string): boolean {
	if (event.type !== "message.posted") return false;
	if (!/^[0-9]+$/.test(event.messageId) || !/^[0-9]+$/.test(cursor)) return false;
	return BigInt(event.messageId) <= BigInt(cursor);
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
			threadRoot: str(payload.re ?? raw.message?.re),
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
			taskMsgState: str(raw.message?.task?.state),
		});
	}
	return { events, cursor: d.cursor };
}

/** The feed's current end for this actor, without any backlog (`last=1` answers at once with the feed's end as cursor). */
export async function boardHead(client: BoardClient, agent: string, actor: string, signal?: AbortSignal): Promise<string | null> {
	const doc = await getJson(client, `/events?mentions=${encodeURIComponent(actor)}&last=1`, agent, 20, signal);
	return parseEvents(doc)?.cursor ?? null;
}

/** Wake classes the new transitions classify under (boardWakeText names each one). */
export const WAKE_ASSIGNED_READY = "assigned-ready";
export const WAKE_AWAITED_ANSWER = "awaited-answer";
export const WAKE_CREATOR_COMPLETED = "creator-completed";
/** A task.blocked that stayed blocked past the stale horizon, waking the chief once. */
export const WAKE_STALE_BLOCKED = "stale-blocked";
/** Wall clock a blocked task may wait before the chief is woken once (J-2026-12-02-50). */
export const STALE_BLOCKED_MS = 15 * 60 * 1000;

/** The current root task row read by exact ID from the Board's point message readback. */
interface ExactTaskRow { state: string; forValue: string | null; claim: unknown; epoch: number }
type ExactTaskRead = { unreadable: true } | { unreadable: false; task: ExactTaskRow | null };

async function readExactTask(client: BoardClient, agent: string, id: string, signal?: AbortSignal): Promise<ExactTaskRead> {
	const doc = await getJson(client, `/messages/${encodeURIComponent(id)}`, agent, 10, signal);
	if (doc === null) return { unreadable: true };
	if (typeof doc !== "object" || doc === null) return { unreadable: false, task: null };
	const root = (doc as { message?: unknown }).message;
	if (typeof root !== "object" || root === null) return { unreadable: false, task: null };
	const row = root as Record<string, unknown>;
	if (str(row.id) !== id) return { unreadable: false, task: null };
	const task = row.task;
	if (typeof task !== "object" || task === null) return { unreadable: false, task: null };
	const t = task as Record<string, unknown>;
	if (typeof t.state !== "string" || t.state === "") return { unreadable: false, task: null };
	if (t.for !== null && typeof t.for !== "string") return { unreadable: false, task: null };
	if (!Number.isInteger(t.epoch) || (t.epoch as number) < 0) return { unreadable: false, task: null };
	if (t.claim !== null && (typeof t.claim !== "object" || Array.isArray(t.claim))) return { unreadable: false, task: null };
	return { unreadable: false, task: { state: t.state, forValue: t.for as string | null, claim: t.claim, epoch: t.epoch as number } };
}

/** Direct mentions, chief/Joshua decisions posts, owned task block/fail, assigned ready work,
 *  awaited needs_input answers and creator completions, with a checkpoint that also consumes
 *  skipped Board activity. Also reports every other observed block (for the chief's stale
 *  horizon) and every observed resolution key (unblock/ready/completion/failure). */
export async function boardEventsAfter(
	client: BoardClient, agent: string, actor: string, after: string, waitS: number, signal?: AbortSignal,
	opts: { owned?: readonly string[]; created?: readonly string[]; awaiting?: readonly string[]; threads?: readonly string[]; chief?: boolean } = {},
): Promise<(BoardRead & { learned: string[]; learnedCreated: string[]; awaiting: string[]; threads: string[]; sawEvents: boolean; blocked: BoardEvent[]; resolved: string[] }) | null> {
	const position = `after=${encodeURIComponent(after)}`;
	const q = `${position}&wait=${Math.max(0, Math.min(300, Math.floor(waitS)))}`;
	const read = parseEvents(await getJson(client, `/events?${q}`, agent, waitS + REQUEST_MARGIN_S, signal));
	if (read === null) return null;
	// A reconnecting feed can re-emit the checkpoint with its prefix. Drop that prefix without ordering opaque cursors.
	const checkpoint = read.events.findLastIndex(e => e.cursor === after);
	const fresh = read.events.filter((_e, index) => index > checkpoint);
	if (fresh.length === 0) return { events: [], cursor: read.cursor, learned: [], learnedCreated: [], awaiting: [...(opts.awaiting ?? [])], threads: [...(opts.threads ?? [])], sawEvents: false, blocked: [], resolved: [] };

	// Keep Board's exact direct-mention matcher; only take results in this batch, never advance on a side read.
	const who = encodeURIComponent(actor);
	const direct = parseEvents(await getJson(client, `/events?mentions=${who}&${position}&wait=0`, agent, 10, signal));
	if (direct === null) return null;
	const addressed = new Set(direct.events.map(e => e.cursor));
	// Threads this seat is addressed in: a direct mention (including an edit that adds one)
	// addresses its thread root, so later replies without a repeated mention wake the seat once.
	const threads = new Set(opts.threads ?? []);
	for (const e of direct.events) {
		const root = e.threadRoot || e.messageId;
		if (root !== "") threads.add(root);
	}

		const owned = new Set(opts.owned ?? []);
		// Keys that already produced an assigned-ready wake in this batch: a task that
		// arrives created-ready (or reopened) and is then assigned in the same batch
		// wakes once for the arrival, not again for the assignment.
		const readyWoken = new Set<string>();
	const created = new Set(opts.created ?? []);
	const awaiting = new Set(opts.awaiting ?? []);
	// Keys the seat unblocked itself in this batch: the paired authorless task.ready is its own act.
	const ownUnblocked = new Set<string>();
	const unblockedSeen = new Set<string>();
	const learned: string[] = [];
	const learnedCreated: string[] = [];
	const wake: BoardEvent[] = [];
	const chief = opts.chief ?? false;
	const remember = (set: Set<string>, list: string[], key: string) => { if (!set.has(key)) { set.add(key); list.push(key); } };
	// Non-own blocks the chief may need to stale-wake, and every resolution key seen.
	const blocked: BoardEvent[] = [];
	// Keys with a resolving transition this batch (ready/unblocked/completed/failed), never a
	// block: the stale horizon tracks a block only while nothing has resolved it in the same batch.
	const resolved: string[] = [];
	const rememberKey = (key: string) => { if (key !== "" && !resolved.includes(key)) resolved.push(key); };
	for (const e of fresh) {
		if (e.type === "message.posted") {
			if (e.by === actor || e.messageId === "") continue;
			if (addressed.has(e.cursor)) wake.push(e); // class 1: a direct mention of this seat
			else if (e.threadRoot && threads.has(e.threadRoot)) wake.push(e); // class 1b: a reply in a thread addressed to this seat
			else if (chief && isJoshuaPost(e.by) && isDecisionsChannel(e.channel)) wake.push(e); // class 2: Joshua in decisions wakes the chief
		} else if (e.type === "task.created" || e.type === "task.assigned" || e.type === "task.reopened") {
			const key = e.taskId !== "" ? e.taskId : e.messageId;
			const msgForSeat = taskAddressesSeat(e.taskFor, agent, actor) || taskAddressesSeat(e.taskMsgFor, agent, actor);
			if (key !== "" && (msgForSeat || (e.type === "task.created" && (e.by === actor || e.taskBy === actor)))) {
				remember(owned, learned, key);
			}
			if (key !== "" && e.type === "task.created" && (e.by === actor || e.taskBy === actor || e.taskMsgBy === actor)) {
				remember(created, learnedCreated, key);
			}
			// class 5: already in ready state for this seat (another actor's act). Board 0.55.0 sends no
			// payload status: the state rides on message.task, and task.reopened enters ready by itself.
			const msgReady = e.taskMsgState.toLowerCase() === "ready";
			if (key !== "" && msgForSeat && (msgReady || e.type === "task.reopened") && e.by !== actor && e.taskBy !== actor) {
				e.wakeTag = WAKE_ASSIGNED_READY;
				wake.push(e);
				readyWoken.add(key);
			}
			// class 5b: a bare assignment names its seat with no @mention, so the assignee
			// wakes once per event cursor. A same-batch arrival already woke above.
			if (key !== "" && e.type === "task.assigned" && msgForSeat && e.by !== actor && e.taskBy !== actor
				&& !readyWoken.has(key)) {
				e.wakeTag = WAKE_ASSIGNED_READY;
				wake.push(e);
				readyWoken.add(key);
			}
		} else if (e.type === "task.blocked" || e.type === "task.failed") {
			const key = e.taskId !== "" ? e.taskId : e.messageId;
			if (key === "") continue;
			// A failure is terminal and ends a block the same way ready/unblocked/completed do, so a
			// task tracked while blocked is untracked when it fails. A block itself is never a resolution.
			if (e.type === "task.failed") rememberKey(key);
			if (e.by === actor || e.taskBy === actor) {
				// The seat's own transition never wakes it; its own needs_input block on a task it
				// created or holds arms class 6, any other own transition silently resolves the wait.
				if (e.type === "task.blocked" && e.taskKind.toLowerCase() === "needs_input"
					&& (owned.has(key) || created.has(key) || e.taskMsgBy === actor
						|| taskAddressesSeat(e.taskFor, agent, actor) || taskAddressesSeat(e.taskMsgFor, agent, actor))) {
					remember(awaiting, [], key);
				} else awaiting.delete(key);
				continue;
			}
			if (owned.has(key) || taskAddressesSeat(e.taskFor, agent, actor)
				|| e.taskMsgBy === actor || taskAddressesSeat(e.taskMsgFor, agent, actor)) {
				wake.push(e); // class 3: owned task blocked/failed
				awaiting.delete(key); // a terminal answer resolves the seat's own wait
			} else if (chief && (e.channel === "chief" || isDecisionsChannel(e.channel))) {
				wake.push(e); // class 3b: any block/fail in chief or decisions wakes the chief
			} else if (e.type === "task.blocked") {
				// Last write in the batch wins: a block cancels an earlier same-batch resolution of the
				// same key, its mirror of the tracking order, so a live block is never hidden.
				const seen = resolved.indexOf(key);
				if (seen >= 0) resolved.splice(seen, 1);
				blocked.push(e); // observed elsewhere: the chief's stale horizon may claim it
			}
		} else if (e.type === "task.ready" || e.type === "task.unblocked") {
			const key = e.taskId !== "" ? e.taskId : e.messageId;
			if (key === "") continue;
			rememberKey(key);
			if (e.type === "task.unblocked") {
				if (e.by === actor || e.taskBy === actor) {
					ownUnblocked.add(key); // the paired authorless task.ready below is the seat's own act
					awaiting.delete(key);
					continue;
				}
				// Production task.ready carries no by after the seat's own unblock; that paired ready is quiet.
				if (e.by === "" && e.taskBy === "" && ownUnblocked.has(key)) continue;
				unblockedSeen.add(key);
				// The event payload has no recipient: read the exact task now, so a stale assignee or a
				// re-blocked/reassigned task cannot wake the former worker. An unreadable readback keeps
				// the cursor for the next poll.
				const exact = await readExactTask(client, agent, key, signal);
				if (exact.unreadable) return null;
				const task = exact.task;
				if (task === null || task.state !== "ready" || task.claim !== null) continue;
				const assigned = task.forValue !== null && taskAddressesSeat(task.forValue, agent, actor);
				const awaited = awaiting.has(key);
				if (!assigned && !awaited) continue;
				const tags = [...(assigned ? [WAKE_ASSIGNED_READY] : []), ...(awaited ? [WAKE_AWAITED_ANSWER] : [])];
				e.wakeTag = tags.join("+");
				wake.push(e); // class 5: assigned work ready; class 6: the seat's blocked task was answered
				readyWoken.add(key);
				awaiting.delete(key);
				continue;
			}
			if (e.by === actor || e.taskBy === actor) {
				// Own acts never wake the seat, except an accepted dependency-ready task
				// promoted by its own turn/completion: that is next work for this seat.
				const ownAcceptedReady = e.type === "task.ready" && !ownUnblocked.has(key) && !readyWoken.has(key)
					&& (taskAddressesSeat(e.taskFor, agent, actor) || taskAddressesSeat(e.taskMsgFor, agent, actor));
				if (ownAcceptedReady) {
					e.wakeTag = WAKE_ASSIGNED_READY;
					wake.push(e);
					readyWoken.add(key);
				}
				awaiting.delete(key);
				continue;
			}
			// Production task.ready carries no by after the seat's own unblock; that paired ready is quiet.
			// A dependency-driven authorless ready (no own unblock of the key in this batch) still wakes.
			if (e.by === "" && e.taskBy === "" && ownUnblocked.has(key)) continue;
			if (unblockedSeen.has(key) || readyWoken.has(key)) continue; // a same-batch unblocked decision already covers this transition
			const assigned = taskAddressesSeat(e.taskFor, agent, actor) || taskAddressesSeat(e.taskMsgFor, agent, actor);
			const awaited = awaiting.has(key);
			if (!assigned && !awaited) continue; // unassigned, unawaited readies stay quiet
			// A task.ready/task.unblocked event is the ready state; message.task.state only matters on create/assign.
			const tags = [...(assigned ? [WAKE_ASSIGNED_READY] : []), ...(awaited ? [WAKE_AWAITED_ANSWER] : [])];
			e.wakeTag = tags.join("+");
			wake.push(e); // class 5: assigned work ready; class 6: the seat's blocked task was answered
			readyWoken.add(key);
			awaiting.delete(key);
		} else if (e.type === "task.completed") {
			const key = e.taskId !== "" ? e.taskId : e.messageId;
			if (key === "") continue;
			rememberKey(key);
			if (e.by === actor || e.taskBy === actor) { awaiting.delete(key); continue; } // own acts never wake; they resolve the wait
			const creator = created.has(key) || e.taskMsgBy === actor;
			const awaited = awaiting.has(key);
			if (!creator && !awaited) continue; // someone else's task completing stays quiet
			const tags = [...(awaited ? [WAKE_AWAITED_ANSWER] : []), ...(creator ? [WAKE_CREATOR_COMPLETED] : [])];
			e.wakeTag = tags.join("+");
			wake.push(e); // class 6: awaited answer by completion; class 7: a task the seat created completed
			awaiting.delete(key);
		}
		// Everything else (edits, deletes, reactions, ...) is consumed silently.
	}
	return { events: wake, cursor: read.cursor, learned, learnedCreated, awaiting: [...awaiting], threads: [...threads], sawEvents: true, blocked, resolved };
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

/** A task as the Board shows it right now (`GET /messages/<id>`: `message.task`); null when it cannot be read as a task. */
export interface BoardTaskNow { state: string; forValue: string; text: string }

export async function boardTaskNow(client: BoardClient, agent: string, id: string, signal?: AbortSignal): Promise<BoardTaskNow | null> {
	if (id === "") return null;
	const doc = await getJson(client, `/messages/${encodeURIComponent(id)}`, agent, 10, signal) as
		{ message?: { text?: unknown; task?: { state?: unknown; for?: unknown } } } | null;
	const task = doc?.message?.task;
	if (typeof task !== "object" || task === null) return null;
	return { state: str(task.state), forValue: str(task.for), text: str(doc?.message?.text) };
}

/** A card that says it is a brief, not work to claim: `[no-claim]`, `NO-CLAIM:` or `no claim` opening its text. */
const NO_CLAIM_BRIEF = /^\s*[[(]?no[- ]claim\b/i;

/**
 * An assigned-ready wake is stale when the task, read now, is no longer ready, no longer addressed to this seat,
 * or is a no-claim brief. An unreadable or state-less task is never stale: the wake stays.
 */
export function staleAssignedReady(task: BoardTaskNow | null, agent: string, actor: string): boolean {
	if (task === null) return false;
	const state = task.state.toLowerCase();
	if (state !== "" && state !== "ready") return true;
	if (task.forValue !== "" && !taskAddressesSeat(task.forValue, agent, actor)) return true;
	return NO_CLAIM_BRIEF.test(task.text);
}

/**
 * The exact message ids a seat consumed by one successful full-thread read: its command is exactly
 * `vb|board read <id> --json` (no filter, pipe or redirect) and its whole output is one thread document whose
 * `message.id` is that id and whose every reply has a numeric id. Anything else, including a list read, a
 * filtered read, a truncated output or a failed command, is no receipt (null). The read's `cursor` is ignored.
 */
export function threadReadReceipt(command: string, output: string): string[] | null {
	if (/[|;&<>$`()\\\n\r]/.test(command)) return null;
	const tokens = command.trim().split(/\s+/);
	if (tokens.length !== 4 || (tokens[0] !== "vb" && tokens[0] !== "board") || tokens[1] !== "read") return null;
	const args = tokens.slice(2);
	const positional = args.filter(t => t !== "--json");
	if (positional.length !== 1 || args.length !== 2 || !args.includes("--json") || !/^[1-9][0-9]*$/.test(positional[0])) return null;
	let doc: { message?: { id?: unknown }; replies?: unknown };
	try { doc = JSON.parse(output.trim()); } catch { return null; }
	const id = (v: unknown): string | null => {
		const s = typeof v === "number" && Number.isSafeInteger(v) ? String(v) : typeof v === "string" ? v : "";
		return /^[1-9][0-9]*$/.test(s) ? s : null;
	};
	if (id(doc?.message?.id) !== positional[0] || !Array.isArray(doc.replies)) return null;
	const ids = [positional[0]];
	for (const reply of doc.replies as Array<{ id?: unknown }>) {
		const rid = id(reply?.id);
		if (rid === null) return null;
		ids.push(rid);
	}
	return ids;
}

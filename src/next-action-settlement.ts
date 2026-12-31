import { homedir } from "node:os";
import { join } from "node:path";
import { boardActor, boardClientFromEnv } from "./board-events.ts";
import { parseAcceptanceBoxes, parseLiveBoxes } from "./bead-pipeline.ts";
import type { Row } from "./next-stage.ts";
import { isRecord } from "./type-guards.ts";

/**
 * NEXTACTION1 / H03 native settlement classifier.
 *
 * This is the TypeScript twin of proofs/nextaction-h03/Rule.lean. A complete
 * scoped Board+tracker snapshot classifies into one typed decision: claim the
 * highest eligible task, wait on scoped held claims, listen on an owner/event
 * wait key, exhaust only a genuinely empty complete scope, or refuse a
 * partial/stale read as UNKNOWN. A wait is never idle work.
 */

export type Scope = { repo: string; tracker: string; seat: string; mission: string };
export type Cursor = { board: string; token: string };
export type ObservationOrder = { board: string; tokens: readonly string[] };
export type Lease = { task: string; actor: string; revision: number };
export type WaitKey = { task: string; owner: string; event: string; revision: number; cursor: Cursor };
export type WorkItem = { id: string; scope: Scope; eligible: boolean; held: boolean; priority: number; wait?: WaitKey | null;
	origin?: "board" | "tracker"; revision?: number };
export type Evidence = { complete: boolean; scope: Scope; cursor: Cursor; tasks: WorkItem[] };
export type PendingEvent = { cursor: Cursor; task: string; ready: boolean };
export type ScoreState = { scope: Scope; cursor: Cursor; leases: Lease[]; events: PendingEvent[] };
export type Decision =
	| { kind: "claim"; lease: Lease }
	| { kind: "waitHeld"; pruned: string[] }
	| { kind: "listen"; key: WaitKey; reason: string }
	| { kind: "unknown"; reason: string }
	| { kind: "exhausted" }
	| { kind: "ownerStop" };

const sameScope = (a: Scope, b: Scope) => a.repo === b.repo && a.tracker === b.tracker && a.seat === b.seat && a.mission === b.mission;
const sameWait = (a: WaitKey | null | undefined, b: WaitKey | null | undefined) => {
	if (!a || !b) return !a && !b;
	// Wait cursor is a transport observation; task/owner/event/revision identify the wait.
	return a.task === b.task && a.owner === b.owner && a.event === b.event && a.revision === b.revision;
};
const sameWaitCursor = (a: Cursor, b: Cursor) => a.board === b.board && a.token === b.token;
const conservativeWaitCursor = (a: Cursor, b: Cursor): Cursor => {
	if (a.board !== b.board) return a;
	if (/^[0-9]+$/.test(a.token) && /^[0-9]+$/.test(b.token))
		return BigInt(a.token) <= BigInt(b.token) ? a : b;
	// Opaque tokens: retain the first observed replay cursor and claim no ordering.
	return a;
};
const sameBoardWorkItem = (a: WorkItem, b: WorkItem) => a.id === b.id && sameScope(a.scope, b.scope)
	&& a.eligible === b.eligible && a.held === b.held && a.priority === b.priority
	&& a.origin === b.origin && a.revision === b.revision && sameWait(a.wait, b.wait);
const better = (a: WorkItem, b: WorkItem) => a.priority < b.priority || (a.priority === b.priority && a.id < b.id);

export function pickBest(items: readonly WorkItem[]): WorkItem | null {
	let best: WorkItem | null = null;
	for (const item of items) if (best === null || better(item, best)) best = item;
	return best;
}

export function eligibleIn(scope: Scope, tasks: readonly WorkItem[]): WorkItem[] {
	return tasks.filter(task => sameScope(task.scope, scope) && task.eligible && !task.held);
}
export function heldIn(scope: Scope, tasks: readonly WorkItem[]): WorkItem[] {
	return tasks.filter(task => sameScope(task.scope, scope) && task.held);
}
export function firstWaitIn(scope: Scope, tasks: readonly WorkItem[]): { item: WorkItem; key: WaitKey } | null {
	for (const task of tasks) {
		if (!sameScope(task.scope, scope) || !task.wait) continue;
		return { item: task, key: task.wait };
	}
	return null;
}
export const bestEligible = (ev: Evidence): WorkItem | null => pickBest(eligibleIn(ev.scope, ev.tasks));
export const bestWait = (ev: Evidence): { item: WorkItem; key: WaitKey } | null => firstWaitIn(ev.scope, ev.tasks);
export const hasHeld = (ev: Evidence): boolean => heldIn(ev.scope, ev.tasks).length > 0;
export const prunedHeld = (ev: Evidence): string[] => heldIn(ev.scope, ev.tasks).map(task => task.id);
export const listenReason = (item: WorkItem, key: WaitKey): string =>
	`${item.id}:${key.owner}:${key.event}:${key.revision}@${key.cursor.board}:${key.cursor.token}`;

export function classifyNoEligible(ev: Evidence): Decision {
	if (hasHeld(ev)) return { kind: "waitHeld", pruned: prunedHeld(ev) };
	const wait = bestWait(ev);
	if (wait) return { kind: "listen", key: wait.key, reason: listenReason(wait.item, wait.key) };
	return { kind: "exhausted" };
}

export function classifyComplete(ev: Evidence): Decision {
	const best = bestEligible(ev);
	if (best) return { kind: "claim", lease: { task: best.id, actor: ev.scope.seat, revision: 0 } };
	return classifyNoEligible(ev);
}

export function classify(ev: Evidence, ownerStop: boolean): Decision {
	if (ownerStop) return { kind: "ownerStop" };
	if (!ev.complete) return { kind: "unknown", reason: "incomplete-read" };
	return classifyComplete(ev);
}

export function leaseFor(lease: Lease, leases: readonly Lease[]): boolean {
	return leases.some(item => item.task === lease.task);
}

export function claimLease(state: ScoreState, lease: Lease): ScoreState | null {
	if (leaseFor(lease, state.leases)) return null;
	return { ...state, leases: [lease, ...state.leases] };
}

const beforeToken = (a: string, b: string, tokens: readonly string[]): boolean => {
	const at = tokens.indexOf(a), before = tokens.indexOf(b);
	return at >= 0 && before >= 0 && at < before;
};
export const observedAtOrBefore = (order: ObservationOrder, a: Cursor, b: Cursor): boolean =>
	a.board === order.board && b.board === order.board && (a.token === b.token || beforeToken(a.token, b.token, order.tokens));
export const observedBefore = (order: ObservationOrder, a: Cursor, b: Cursor): boolean =>
	a.board === order.board && b.board === order.board && beforeToken(a.token, b.token, order.tokens);
const scanEventKey = (event: PendingEvent): string => `${event.cursor.board}\u0000${event.cursor.token}\u0000${event.task}`;
export function applyScan(order: ObservationOrder, state: ScoreState, complete: boolean, next: Cursor, events: readonly PendingEvent[]): ScoreState {
	if (!(complete && observedAtOrBefore(order, state.cursor, next))) return state;
	const prior = state.events.filter(event => event.ready);
	const seen = new Set(prior.map(scanEventKey));
	const added: PendingEvent[] = [];
	for (const event of events) {
		if (!event.ready) continue;
		if (!(observedBefore(order, state.cursor, event.cursor) || observedBefore(order, next, event.cursor))) continue;
		const key = scanEventKey(event);
		if (seen.has(key)) continue;
		seen.add(key);
		added.push(event);
	}
	return { ...state, cursor: next, events: [...prior, ...added] };
}

export type BoardObservation = { status: "KNOWN"; value: unknown; source: string }
	| { status: "UNKNOWN"; value: null; source: string; reason: string };
export type NativeBoardAdapter = (context: { repo: string; agent: string | null }) => Promise<BoardObservation>;
type BoardSettlementObservation = {
	configured?: boolean;
	complete?: boolean;
	cursor?: unknown;
	tasks?: unknown;
	ownerStop?: unknown;
	priorCursor?: unknown;
	order?: unknown;
	events?: unknown;
	leases?: unknown;
};
const isCursor = (value: unknown): value is Cursor => isRecord(value)
	&& typeof value.board === "string" && value.board !== "" && typeof value.token === "string" && value.token !== "";
const isOrder = (value: unknown): value is ObservationOrder => isRecord(value)
	&& typeof value.board === "string" && value.board !== "" && Array.isArray(value.tokens)
	&& value.tokens.every(token => typeof token === "string" && token !== "");
export type NormalizedBoard = { configured: true; complete: boolean; cursor: Cursor; tasks: WorkItem[]; ownerStop: boolean;
	order: ObservationOrder; priorCursor?: Cursor; events: PendingEvent[]; leases: Lease[] };
export function normalizeBoardSettlement(value: unknown, scope: Scope): { configured: false } | NormalizedBoard | null {
	if (!isRecord(value)) return null;
	if (value.configured === false) return { configured: false };
	const raw = value as BoardSettlementObservation;
	if (typeof raw.complete !== "boolean" || !isCursor(raw.cursor) || !Array.isArray(raw.tasks)
		|| (raw.ownerStop !== undefined && typeof raw.ownerStop !== "boolean")
		|| (raw.priorCursor !== undefined && !isCursor(raw.priorCursor))
		|| (raw.order !== undefined && !isOrder(raw.order))) return null;
	const cursor: Cursor = { board: raw.cursor.board, token: raw.cursor.token };
	const priorCursor = raw.priorCursor === undefined ? undefined : { board: raw.priorCursor.board, token: raw.priorCursor.token };
	const order: ObservationOrder = raw.order === undefined ? { board: cursor.board, tokens: [cursor.token] }
		: { board: raw.order.board, tokens: [...raw.order.tokens] };
	const events: PendingEvent[] = [];
	if (raw.events !== undefined) {
		if (!Array.isArray(raw.events)) return null;
		for (const event of raw.events) {
			if (!isRecord(event) || !isCursor(event.cursor) || typeof event.task !== "string" || event.task === ""
				|| typeof event.ready !== "boolean") return null;
			events.push({ cursor: { board: event.cursor.board, token: event.cursor.token }, task: event.task, ready: event.ready });
		}
	}
	const leases: Lease[] = [];
	if (raw.leases !== undefined) {
		if (!Array.isArray(raw.leases)) return null;
		for (const lease of raw.leases) {
			if (!isRecord(lease) || typeof lease.task !== "string" || lease.task === "" || typeof lease.actor !== "string"
				|| lease.actor === "" || !Number.isSafeInteger(lease.revision) || (lease.revision as number) < 0) return null;
			leases.push({ task: lease.task, actor: lease.actor, revision: lease.revision as number });
		}
	}
	const tasks: WorkItem[] = [];
	for (const entry of raw.tasks) {
		if (!isRecord(entry) || typeof entry.id !== "string" || entry.id === "" || typeof entry.eligible !== "boolean"
			|| typeof entry.held !== "boolean" || typeof entry.priority !== "number" || !Number.isFinite(entry.priority)
			|| (entry.origin !== undefined && entry.origin !== "board" && entry.origin !== "tracker")
			|| (entry.revision !== undefined && (!Number.isSafeInteger(entry.revision) || (entry.revision as number) < 0))) return null;
		let itemScope = scope;
		if (entry.scope !== undefined) {
			if (!isRecord(entry.scope) || typeof entry.scope.repo !== "string" || typeof entry.scope.tracker !== "string"
				|| typeof entry.scope.seat !== "string" || typeof entry.scope.mission !== "string") return null;
			itemScope = { repo: entry.scope.repo, tracker: entry.scope.tracker, seat: entry.scope.seat, mission: entry.scope.mission };
		}
		let wait: WaitKey | null = null;
	if (entry.wait !== undefined && entry.wait !== null) {
		if (!isRecord(entry.wait) || typeof entry.wait.task !== "string" || typeof entry.wait.owner !== "string"
			|| typeof entry.wait.event !== "string" || entry.wait.event === "" || !Number.isSafeInteger(entry.wait.revision)
			|| !isCursor(entry.wait.cursor)) return null;
		wait = { task: entry.wait.task, owner: entry.wait.owner, event: entry.wait.event,
			revision: entry.wait.revision as number, cursor: { board: entry.wait.cursor.board, token: entry.wait.cursor.token } };
	}
		tasks.push({ id: entry.id, scope: itemScope, eligible: entry.eligible, held: entry.held, priority: entry.priority, wait,
			...(entry.origin === undefined ? {} : { origin: entry.origin }), ...(entry.revision === undefined ? {} : { revision: entry.revision as number }) });
	}
	return { configured: true, complete: raw.complete, cursor, tasks, ownerStop: raw.ownerStop === true,
		order, ...(priorCursor === undefined ? {} : { priorCursor }), events, leases };
}
const REAL_BOARD_ADAPTER = Symbol("real-board-adapter");
export function isRealBoardAdapter(adapter: unknown): boolean {
	return typeof adapter === "function" && (adapter as { [REAL_BOARD_ADAPTER]?: boolean })[REAL_BOARD_ADAPTER] === true;
}
export function realBoardAdapter(): NativeBoardAdapter {
	const adapter: NativeBoardAdapter = async context => {
		const client = boardClientFromEnv(homedir(), process.env);
		if (client === null) return { status: "KNOWN", source: "Board settlement", value: { configured: false } };
		const actor = await boardActor(client, context.agent ?? "");
		if (actor === null) return { status: "UNKNOWN", value: null, source: "Board /me", reason: "Board actor unavailable" };
		const tasks: WorkItem[] = [];
		let terminalCursor: string | null = null;
		let complete = true;
		const seen = new Map<string, WorkItem>();
		for (const query of [`for=${encodeURIComponent(actor)}`, `owner=${encodeURIComponent(actor)}`]) {
			let after: string | undefined;
			const seenCursors = new Set<string>();
			let terminal = false;
			for (let page = 0; page < 4; page++) {
				const url = new URL(`${client.url}/tasks`);
				url.searchParams.set("limit", "100");
				for (const [key, value] of new URLSearchParams(query)) url.searchParams.set(key, value);
				if (after !== undefined) url.searchParams.set("after", after);
				try {
					const response = await fetch(url, { headers: { authorization: `Bearer ${client.token}`, "x-board-profile": context.agent ?? "", accept: "application/json" },
						redirect: "error", signal: AbortSignal.timeout(10_000) });
					if (!response.ok) { complete = false; break; }
					const doc: unknown = await response.json();
					if (!isRecord(doc) || !Array.isArray(doc.tasks) || (doc.has_more !== undefined && typeof doc.has_more !== "boolean")) { complete = false; break; }
					const pageCursor = typeof doc.cursor === "string" && doc.cursor !== "" ? doc.cursor : undefined;
					if (pageCursor === undefined) { complete = false; break; }
					let malformed = false;
					for (const value of doc.tasks) {
						if (!isRecord(value)) { malformed = true; break; }
						const message = isRecord(value.message) ? value.message : value;
						const task = isRecord(message.task) ? message.task : null;
						const labels = isRecord(message.labels) ? message.labels : isRecord(value.labels) ? value.labels : {};
						const id = typeof message.id === "string" ? message.id : typeof value.id === "string" ? value.id : "";
						if (!task || id === "" || typeof task.state !== "string") { malformed = true; break; }
						const forValue = typeof task.for === "string" ? task.for : "";
						const claim = isRecord(task.claim) ? task.claim : null;
						const state = task.state;
						const priority = typeof task.priority === "number" && Number.isFinite(task.priority) ? task.priority
							: typeof labels.priority === "number" && Number.isFinite(labels.priority) ? labels.priority : 4;
						const epoch = Number.isSafeInteger(task.epoch) ? Number(task.epoch) : 0;
						const repoLabel = typeof labels.repo === "string" && labels.repo !== "" ? labels.repo : context.repo;
						const missionLabel = typeof labels.mission === "string" ? labels.mission : "";
						const wait = state === "blocked" || state === "needs_input"
							? { task: id, owner: forValue || (typeof task.by === "string" ? task.by : "owner"),
								event: "board.task.ready", revision: epoch, cursor: { board: client.url, token: pageCursor } }
							: null;
						const item: WorkItem = { id, scope: { repo: repoLabel, tracker: join(repoLabel, ".beads", "beads.db"),
							seat: context.agent ?? "", mission: missionLabel }, eligible: state === "ready" && (forValue === "" || forValue === actor),
							held: (state === "claimed" || state === "in_progress") && claim !== null, priority, wait,
							origin: "board", revision: epoch };
						const prior = seen.get(id);
						if (prior) {
							// Healthy identical duplicates collapse; differing observations withhold completeness in either order.
							if (!sameBoardWorkItem(prior, item)) { complete = false; continue; }
							if (prior.wait && item.wait && !sameWaitCursor(prior.wait.cursor, item.wait.cursor)) {
								const cursor = conservativeWaitCursor(prior.wait.cursor, item.wait.cursor);
								if (!sameWaitCursor(prior.wait.cursor, cursor)) {
									const merged: WorkItem = { ...prior, wait: { ...prior.wait, cursor } };
									seen.set(id, merged);
									const at = tasks.findIndex(task => task.id === id);
									if (at >= 0) tasks[at] = merged;
								}
							}
							continue;
						}
						seen.set(id, item);
						tasks.push(item);
					}
					if (malformed) { complete = false; break; }
					if (doc.has_more !== true) { terminal = true; terminalCursor = pageCursor; break; }
					if (page === 3) { complete = false; break; }
					if (pageCursor === after || seenCursors.has(pageCursor)) { complete = false; break; }
					seenCursors.add(pageCursor);
					after = pageCursor;
				} catch { complete = false; break; }
			}
			if (!terminal) complete = false;
		}
		return { status: "KNOWN", source: "Board settlement /tasks",
			value: { configured: true, complete, cursor: { board: client.url, token: terminalCursor ?? "incomplete" }, tasks, ownerStop: false } };
	};
	(adapter as NativeBoardAdapter & { [REAL_BOARD_ADAPTER]?: true })[REAL_BOARD_ADAPTER] = true;
	return adapter;
}

export const hasLabel = (row: Row, label: string): boolean => Array.isArray(row.labels) && row.labels.includes(label);
export const acceptance = (row: Row): string => typeof row.acceptance_criteria === "string" ? row.acceptance_criteria : "";
export function replayable(row: Row): boolean {
	const text = acceptance(row);
	const build = parseAcceptanceBoxes(text);
	return build.unreplayable.length === 0 && parseLiveBoxes(text).unrunnable.length === 0 && build.boxes.length > 0;
}
export function trackerSettlementTasks(rows: readonly Row[], scope: Scope, cursor: Cursor): WorkItem[] {
	return rows.map(row => {
		const status = typeof row.status === "string" ? row.status : "";
		const assignee = typeof row.assignee === "string" ? row.assignee : null;
		const priority = Number.isFinite(Number(row.priority)) ? Number(row.priority) : 4;
		const claimable = ["open", "ready"].includes(status) && !assignee && replayable(row)
			&& !["human-gate", "owner-decision", "kind:process"].some(label => hasLabel(row, label));
		const held = !claimable && (status === "in_progress" || status === "rework" || row.status === "blocked")
			&& Boolean(assignee || hasLabel(row, "rework"));
		const wait = status === "blocked"
			? { task: row.id, owner: assignee ?? (typeof row.created_by === "string" ? row.created_by : "owner"),
				event: "bead.ready", revision: Number.isSafeInteger(Number(row.revision)) ? Number(row.revision) : 0, cursor }
			: null;
		return { id: row.id, scope, eligible: claimable, held, priority, wait, origin: "tracker" as const };
	});
}
export function settleBoardSnapshot(normalized: NormalizedBoard, scope: Scope, tasks: WorkItem[], complete: boolean, ownerStop: boolean):
	{ decision: Decision; state: ScoreState } {
	const held: PendingEvent[] = [];
	const heldKeys = new Set<string>();
	for (const event of normalized.events) {
		if (!event.ready) continue;
		const key = scanEventKey(event);
		if (heldKeys.has(key)) continue;
		heldKeys.add(key);
		held.push(event);
	}
	const state: ScoreState = { scope, cursor: normalized.priorCursor ?? normalized.cursor, leases: normalized.leases, events: held };
	const cursorInOrder = normalized.cursor.board === normalized.order.board
		&& normalized.order.tokens.includes(normalized.cursor.token);
	const priorValid = normalized.priorCursor === undefined
		? cursorInOrder
		: observedAtOrBefore(normalized.order, normalized.priorCursor, normalized.cursor);
	if (!complete) return { decision: classify({ complete, scope, cursor: normalized.cursor, tasks }, ownerStop), state };
	if (!(cursorInOrder && priorValid))
		return { decision: { kind: "unknown", reason: "scan cursor rejected: regressed or foreign board" }, state };
	const scanned = applyScan(normalized.order, { ...state, events: [] }, true, normalized.cursor, normalized.events);
	return { decision: classify({ complete, scope, cursor: normalized.cursor, tasks }, ownerStop), state: scanned };
}

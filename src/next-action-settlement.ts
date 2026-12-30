import { homedir } from "node:os";
import { join } from "node:path";
import { boardActor, boardClientFromEnv } from "./board-events.ts";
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
export type Cursor = { board: string; position: number };
export type Lease = { task: string; actor: string; revision: number };
export type WaitKey = { task: string; owner: string; event: string; revision: number; cursor: Cursor };
export type WorkItem = { id: string; scope: Scope; eligible: boolean; held: boolean; priority: number; wait?: WaitKey | null };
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
	`${item.id}:${key.owner}:${key.event}:${key.revision}@${key.cursor.board}:${key.cursor.position}`;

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

export function applyScan(state: ScoreState, complete: boolean, next: Cursor, events: readonly PendingEvent[]): ScoreState {
	if (!(complete && next.board === state.cursor.board && state.cursor.position <= next.position)) return state;
	const prior = state.events.filter(event => event.ready);
	const added = events.filter(event => next.position < event.cursor.position && event.ready);
	return { ...state, cursor: next, events: [...prior, ...added] };
}

export type BoardObservation = { status: "KNOWN"; value: unknown; source: string }
	| { status: "UNKNOWN"; value: null; source: string; reason: string };
export type NativeBoardAdapter = (context: { repo: string; agent: string | null }) => Promise<BoardObservation>;
type BoardSettlementObservation = {
	configured?: boolean;
	complete?: boolean;
	cursor?: { board?: unknown; position?: unknown };
	tasks?: unknown;
	ownerStop?: unknown;
};
export function normalizeBoardSettlement(value: unknown, scope: Scope): { configured: false } | { configured: true; complete: boolean; cursor: Cursor; tasks: WorkItem[]; ownerStop: boolean } | null {
	if (!isRecord(value)) return null;
	if (value.configured === false) return { configured: false };
	const raw = value as BoardSettlementObservation;
	if (typeof raw.complete !== "boolean" || !isRecord(raw.cursor) || typeof raw.cursor.board !== "string" || raw.cursor.board === ""
		|| !Number.isSafeInteger(raw.cursor.position) || (raw.cursor.position as number) < 0 || !Array.isArray(raw.tasks)
		|| (raw.ownerStop !== undefined && typeof raw.ownerStop !== "boolean")) return null;
	const cursor: Cursor = { board: raw.cursor.board, position: raw.cursor.position as number };
	const tasks: WorkItem[] = [];
	for (const entry of raw.tasks) {
		if (!isRecord(entry) || typeof entry.id !== "string" || entry.id === "" || typeof entry.eligible !== "boolean"
			|| typeof entry.held !== "boolean" || typeof entry.priority !== "number" || !Number.isFinite(entry.priority)) return null;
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
				|| !isRecord(entry.wait.cursor) || typeof entry.wait.cursor.board !== "string" || entry.wait.cursor.board === ""
				|| !Number.isSafeInteger(entry.wait.cursor.position)) return null;
			wait = { task: entry.wait.task, owner: entry.wait.owner, event: entry.wait.event,
				revision: entry.wait.revision as number, cursor: { board: entry.wait.cursor.board, position: entry.wait.cursor.position as number } };
		}
		tasks.push({ id: entry.id, scope: itemScope, eligible: entry.eligible, held: entry.held, priority: entry.priority, wait });
	}
	return { configured: true, complete: raw.complete, cursor, tasks, ownerStop: raw.ownerStop === true };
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
		let cursorPosition = 0;
		let complete = true;
		const seen = new Set<string>();
		for (const query of [`for=${encodeURIComponent(actor)}`, `owner=${encodeURIComponent(actor)}`]) {
			let after: string | undefined;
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
					if (!isRecord(doc) || !Array.isArray(doc.tasks)) { complete = false; break; }
					for (const value of doc.tasks) {
						if (!isRecord(value)) { complete = false; break; }
						const message = isRecord(value.message) ? value.message : value;
						const task = isRecord(message.task) ? message.task : null;
						const labels = isRecord(message.labels) ? message.labels : isRecord(value.labels) ? value.labels : {};
						const id = typeof message.id === "string" ? message.id : typeof value.id === "string" ? value.id : "";
						if (!task || id === "" || typeof task.state !== "string") { complete = false; break; }
						if (seen.has(id)) continue;
						seen.add(id);
						const forValue = typeof task.for === "string" ? task.for : "";
						const claim = isRecord(task.claim) ? task.claim : null;
						const state = task.state;
						const priority = typeof task.priority === "number" && Number.isFinite(task.priority) ? task.priority
							: typeof labels.priority === "number" && Number.isFinite(labels.priority) ? labels.priority : 4;
						const epoch = Number.isSafeInteger(task.epoch) ? Number(task.epoch) : 0;
						const wait = state === "blocked" || state === "needs_input"
							? { task: id, owner: forValue || (typeof task.by === "string" ? task.by : "owner"),
								event: "board.task.ready", revision: epoch, cursor: { board: client.url, position: cursorPosition } }
							: null;
						tasks.push({ id, scope: { repo: context.repo, tracker: join(context.repo, ".beads", "beads.db"),
							seat: context.agent ?? "", mission: "" }, eligible: state === "ready" && (forValue === "" || forValue === actor),
							held: (state === "claimed" || state === "in_progress") && claim !== null, priority, wait });
					}
					cursorPosition += Array.isArray(doc.tasks) ? doc.tasks.length : 0;
					const nextCursor = typeof doc.cursor === "string" && doc.cursor !== "" ? doc.cursor : undefined;
					if (nextCursor === undefined || nextCursor === after || (Array.isArray(doc.tasks) && doc.tasks.length < 100)) { after = nextCursor; break; }
					after = nextCursor;
				} catch { complete = false; break; }
			}
		}
		return { status: "KNOWN", source: "Board settlement /tasks",
			value: { configured: true, complete, cursor: { board: client.url, position: cursorPosition }, tasks, ownerStop: false } };
	};
	(adapter as NativeBoardAdapter & { [REAL_BOARD_ADAPTER]?: true })[REAL_BOARD_ADAPTER] = true;
	return adapter;
}

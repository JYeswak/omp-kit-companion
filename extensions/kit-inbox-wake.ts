import { createHash } from "node:crypto";
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fleetPolicyState } from "./fleet-policy";
import type { Incarnation } from "../src/kitlib/proc.ts";
import { run } from "../src/kitlib/run.ts";
import { restartHoldActive } from "../src/restart-hold.ts";
export { RESTART_HOLD_MAX_AGE_MS, inflightMarkerPath, resolveHoldSession, restartHoldActive, restartSentinelDir } from "../src/restart-hold.ts";
import { STALE_BLOCKED_MS, WAKE_ASSIGNED_READY, WAKE_AWAITED_ANSWER, WAKE_CREATOR_COMPLETED, WAKE_STALE_BLOCKED, type BoardClient, type BoardEvent, DEFAULT_MAIL_BACKEND, boardActor, boardClientFromEnv, boardEventsAfter, boardHead, boardSeedOwned, boardTaskNow, isChiefSeat, staleAssignedReady, staleBoardMessage, threadReadReceipt } from "../src/board-events.ts";
import { gateFleetWake, livesetProject, loadFleetLiveset } from "../src/fleet-liveset.ts";
import { ternPaneId } from "../src/plane-tern.ts";

const BOARD_WAIT_S = 25;
const BOARD_RETRY_MS = 10_000;
const BOARD_MIN_CYCLE_MS = 1_000;

/** A lone wake waits this long for company before it goes out alone: bursts share one follow-up, quiet singles still wake. */

export const BOARD_COALESCE_MS = 20_000;
/** A lone wake is never held past this even on a busy feed: starvation cap for the quiet-wait. */
export const BOARD_MAX_HOLD_MS = 60_000;
/** Owned task ids remembered per seat; bounds the owner-routing memory. */
export const MAX_OWNED_TASKS = 500;
/** Thread roots this seat was addressed in; bounds the addressed-thread follow memory. */
const MAX_ADDRESSED_THREADS = 500;
/** Held-back wakes remembered per seat; delivery fires long before this fills. */
const MAX_PENDING_WAKES = 200;
/** Exact message ids the seat has read in full threads, remembered per seat so a wake never re-delivers them. */
export const MAX_READ_RECEIPTS = 1000;

/**
 * kit-inbox-wake: a fleet seat wakes itself on Board mail unless it opts out with FLEET_MAIL_BACKEND=am.
 *
 * Sender-side wakes never worked: ~/.local/state/omp-kit/mail-wake.jsonl held 0 successful wakes in 879 rows on
 * 2026-10-26 (chief seats unbound to panes; a goal-mode seat is never idle, so a busy-gated paste never ran; a pane
 * paste into a busy seat strands a draft a person must submit, J-2026-10-26-14). So the recipient wakes itself in
 * process: it long-polls the Board or reads legacy Agent Mail on an interval. New mail addressed to it becomes
 * one `deliverAs: "followUp"` message with `triggerTurn`. While the seat works,
 * omp queues a follow-up until the run has no more tool calls or steering, so the wake never lands mid-turn; on an
 * idle seat `triggerTurn` starts a turn at once. (Until 2026-10-26 this was an aside, which omp injects at the next
 * step boundary inside a running turn: Joshua, J-2026-10-26-19, "the mail wake seems to interrupt your work instead
 * of just queuing it".) An Esc interrupt drops queued non-user messages, so a wake queued at that moment is lost;
 * the mail itself stays unread in the inbox.
 *
 * Cursors under ~/.local/state/omp-kit/inbox-wake/ let a restarted seat resume; a first start takes the
 * current tail rather than waking on the backlog.
 * Each delivery appends one WOKEN_INPROCESS row to mail-wake.jsonl, the ledger the sender side already writes.
 * Inert without AGENT_NAME, outside a fleet-opted-in project or outside an interactive TUI / RPC session
 * (CHILDWAKE1: a finite print-mode child never polls or wakes).
 */

/** `am inbox-events` costs about 2.25 s per call (5 runs, 2026-10-26); 30 s keeps the read under 8% of a seat's time. */
export const INBOX_POLL_MS = 30_000;
export const READ_DEADLINE_S = 20;
const MAX_EVENTS = 50;

export interface InboxEvent {
	cursor: number;
	message_id: number;
	kind: string;
	subject: string;
	from: string;
	importance?: string;
	ack_required?: boolean;
	/** Durable acknowledgement timestamp; missing or malformed is not evidence of an ack. */
	ack_ts?: number | string | null;
}

export interface InboxRead {
	events: InboxEvent[];
	next_cursor: number;
	tail_cursor: number;
}

export interface InboxWakeContext {
	cwd: string;
	/** Session mode and UI presence, same fields kit-composer-state gates on. */
	mode?: string;
	hasUI?: boolean;
	ui?: { getEditorText?: () => string };
	setInterval?: (callback: () => unknown, ms: number) => unknown;
	clearTimer?: (timer: unknown) => void;
}

export interface InboxWakeApi {
	on(event: string, handler: (event: never, ctx: InboxWakeContext) => unknown): void;
	sendMessage(
		message: { customType: string; content: string; display: boolean },
		options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" | "aside" },
	): void;
}

export interface InboxWakeDeps {
	home?: string;
	env?: Readonly<Record<string, string | undefined>>;
	now?: () => Date;
	/** Reads delivery events after `after` (or the tail position when `after` is null); null when unreadable. */
	read?: (agent: string, project: string, after: number | null) => Promise<InboxRead | null>;
	policyOn?: (project: string) => Promise<boolean>;
	fleetWatchPath?: string;
	/** FLEET_MAIL_BACKEND override: Board by default; "am" opts out. */
	backend?: string;
	/** Sentinel dir holding respawn-inflight markers; default mirrors respawn_seat.sentinel_state_dir. */
	sentinelDir?: string;
	/** Proves a hold marker's pid incarnation dead (dead/reused/zombie); default isDead(probeIncarnationSync). */
	restartDead?: (recorded: Incarnation) => boolean;
	/** Board credentials; defaults to BOARD_URL/BOARD_TOKEN or the local board's credentials file. */
	boardClient?: BoardClient;
	/** Hold the long-poll open for the session (default true); false polls on the 30 s interval instead. */
	boardLoop?: boolean;
	boardWaitS?: number;
	/** Read-only wake-packet text for this seat; defaults to the native collector when the repo has a tracker. */
	wakePacket?: (agent: string, repo: string) => Promise<string | null> | string | null;
}

/** The repo a registered Tern seat belongs to (the CC seat registry), else null. */
export function registeredRepo(home: string, env: Readonly<Record<string, string | undefined>>): string | null {
	const pane = env.TERN_PANE;
	// WAKEPENDING1: block ids exceed 2^53, so no JS number can carry them (9374096836001793 rounds to
	// ...792; 9374092541034498 is no safe integer). They stay exact decimal strings end to end.
	if (!pane || !/^[1-9][0-9]*$/.test(pane)) return null;
	try {
		const registry = JSON.parse(readFileSync(env.CC_SEATS || join(home, ".local", "state", "omp-kit", "cc", "seats.v1.json"), "utf8"));
		if (registry?.schema_version !== "omp-kit.cc.seats.v1" || !Array.isArray(registry.sessions)) return null;
		let repo: string | null = null;
		for (const session of registry.sessions) {
			if (typeof session?.repo !== "string" || !isAbsolute(session.repo) || !Array.isArray(session.seats)) return null;
			for (const seat of session.seats) {
				if (seat?.pane !== `tern:${pane}`) continue;
				if (repo !== null && repo !== session.repo) return null;
				repo = session.repo;
			}
		}
		return repo;
	} catch {
		return null;
	}
}

export function cursorPath(home: string, agent: string, project: string): string {
	const key = createHash("sha1").update(project).digest("hex").slice(0, 12);
	return join(home, ".local", "state", "omp-kit", "inbox-wake", `${agent}.${key}.json`);
}

/** Real paths of the repos the fleet-watch config lists under `sessions` and `herdr`; empty when it is absent. */
export function fleetWatchRepos(fleetWatchPath: string): string[] {
	let watch: unknown;
	try { watch = JSON.parse(readFileSync(fleetWatchPath, "utf8")); } catch { return []; }
	const record = typeof watch === "object" && watch !== null ? watch as Record<string, unknown> : {};
	const repos: string[] = [];
	for (const rows of [record.sessions, record.herdr]) {
		if (!Array.isArray(rows)) continue;
		for (const row of rows) {
			const repo = typeof row === "object" && row !== null ? (row as Record<string, unknown>).repo : undefined;
			if (typeof repo !== "string" || !isAbsolute(repo)) continue;
			try { repos.push(realpathSync(repo)); } catch { /* a repo that is gone is no fleet repo */ }
		}
	}
	return repos;
}

function readCursor(path: string): number | null {
	try {
		const record = JSON.parse(readFileSync(path, "utf8"));
		return record?.schema === 1 && Number.isSafeInteger(record.cursor) ? record.cursor : null;
	} catch {
		return null;
	}
}

/** Message ids already woken, so a server re-emission never wakes twice. Bounded; oldest evicted first. */
const MAX_DELIVERED = 200;
/** Bounded tail of the durable ledger read as message-bound local proof of a prior wake. */
const DURABLE_WAKES_TAIL_BYTES = 1_048_576;

/** A positive timestamp is durable ack evidence; 0, null, missing or malformed values are not. */
function durablyAcked(value: unknown): boolean {
	if (typeof value === "number") return Number.isFinite(value) && value > 0;
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (trimmed === "" || trimmed === "0") return false;
		const numeric = Number(trimmed);
		return Number.isFinite(numeric) ? numeric > 0 : Number.isFinite(Date.parse(trimmed));
	}
	return false;
}

/** Message ids this recipient already woke for this project, from the bounded tail of mail-wake.jsonl. */
function durableWokenIds(home: string, agent: string, project: string): Set<number> {
	const out = new Set<number>();
	const ledger = join(home, ".local", "state", "omp-kit", "mail-wake.jsonl");
	let fd: number | null = null;
	try {
		fd = openSync(ledger, "r");
		const size = fstatSync(fd).size;
		const start = Math.max(0, size - DURABLE_WAKES_TAIL_BYTES);
		const buf = Buffer.alloc(size - start);
		const n = readSync(fd, buf, 0, buf.length, start);
		let text = buf.subarray(0, n).toString("utf8");
		if (start > 0) text = text.slice(text.indexOf("\n") + 1);
		for (const line of text.split("\n")) {
			if (line === "") continue;
			try {
				const row = JSON.parse(line);
				if (row?.recipient !== agent || row?.project_key !== project) continue;
				if (!Number.isSafeInteger(row?.message_id)) continue;
				if (row?.status !== "WOKEN_INPROCESS" && row?.status !== "WAKE_DELIVERED") continue;
				out.add(row.message_id);
			} catch { /* an unreadable row is not evidence of a prior wake */ }
		}
	} catch {
		return out;
	} finally {
		if (fd !== null) try { closeSync(fd); } catch { /* already closed */ }
	}
	return out;
}

function readDelivered(path: string): number[] {
	try {
		const record = JSON.parse(readFileSync(path, "utf8"));
		if (record?.schema !== 1 || !Array.isArray(record.delivered)) return [];
		return record.delivered.filter((id: unknown): id is number => Number.isSafeInteger(id)).slice(-MAX_DELIVERED);
	} catch {
		return [];
	}
}

function writeCursor(path: string, agent: string, project: string, cursor: number, delivered: readonly number[], at: Date): void {
	mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
	const tmp = `${path}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify({ schema: 1, agent, project, cursor, delivered: [...delivered].slice(-MAX_DELIVERED), at: at.toISOString() }));
	renameSync(tmp, path);
}

/** The one follow-up line a batch of new messages becomes. */
export function wakeText(agent: string, events: InboxEvent[]): string {
	const lines = events.map(e => `#${e.message_id} from ${e.from}${e.ack_required ? " [ack required]" : ""}: ${e.subject}`);
	return `MAIL WAKE for ${agent}: ${events.length} new Agent Mail message(s).\n${lines.join("\n")}\n` +
		"Read them with fetch_inbox (include_bodies true) and act; acknowledge each one after acting on it.";
}

export function boardCursorPath(home: string, agent: string): string {
	return join(home, ".local", "state", "omp-kit", "inbox-wake", `${agent}.board.json`);
}

/** Blocked-task snapshots awaiting the stale horizon, keyed like BoardState.blockedAt. */
const MAX_BLOCKED_TRACKED = 500;
interface BoardState { agent: string; actor: string; cursor: string; delivered: string[]; owned: string[]; created: string[]; awaiting: string[]; threads: string[]; read: string[]; readAt: Record<string, number>; seeded: boolean; pending: BoardEvent[]; pendingSince: number | null; blockedAt: Record<string, number>; blockedSnap: Record<string, BoardEvent>; staleWoken: string[] }

function readBoardStrings(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((id: unknown): id is string => typeof id === "string") : [];
}

function isBoardEvent(value: unknown): value is BoardEvent {
	return typeof value === "object" && value !== null
		&& typeof (value as BoardEvent).cursor === "string" && typeof (value as BoardEvent).messageId === "string";
}

function readBlockedAt(value: unknown): Record<string, number> {
	if (typeof value !== "object" || value === null) return {};
	const out: Record<string, number> = {};
	for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
		if (k !== "" && k !== "__proto__" && Number.isSafeInteger(v) && (v as number) >= 0) out[k] = v as number;
		if (Object.keys(out).length >= MAX_BLOCKED_TRACKED) break;
	}
	return out;
}

function readReadAt(value: unknown): Record<string, number> {
	if (typeof value !== "object" || value === null) return {};
	const out: Record<string, number> = {};
	for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
		if (k !== "" && k !== "__proto__" && Number.isSafeInteger(v) && (v as number) >= 0) out[k] = v as number;
		if (Object.keys(out).length >= MAX_READ_RECEIPTS) break;
	}
	return out;
}

function readBlockedSnap(value: unknown): Record<string, BoardEvent> {
	if (typeof value !== "object" || value === null) return {};
	const out: Record<string, BoardEvent> = {};
	for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
		if (k !== "" && k !== "__proto__" && isBoardEvent(v)) out[k] = v;
		if (Object.keys(out).length >= MAX_BLOCKED_TRACKED) break;
	}
	return out;
}

function readBoardState(path: string): BoardState | null {
	try {
		const r = JSON.parse(readFileSync(path, "utf8"));
		if (r?.schema !== 1 || typeof r.cursor !== "string" || r.cursor === "" || typeof r.actor !== "string") return null;
		const pending = Array.isArray(r.pending) ? (r.pending as unknown[]).filter(isBoardEvent) : [];
		return {
			agent: String(r.agent), actor: r.actor, cursor: r.cursor,
			delivered: readBoardStrings(r.delivered).slice(-MAX_DELIVERED),
			owned: readBoardStrings(r.owned).slice(-MAX_OWNED_TASKS),
			created: readBoardStrings(r.created).slice(-MAX_OWNED_TASKS),
			awaiting: readBoardStrings(r.awaiting).slice(-MAX_OWNED_TASKS),
			threads: readBoardStrings(r.threads).slice(-MAX_ADDRESSED_THREADS),
			read: readBoardStrings(r.read).slice(-MAX_READ_RECEIPTS),
			readAt: readReadAt(r.readAt),
			seeded: r.seeded === true,
			pending: pending.slice(-MAX_PENDING_WAKES),
			pendingSince: Number.isSafeInteger(r.pendingSince) && (r.pendingSince as number) >= 0
				? r.pendingSince as number : (pending.length > 0 ? 0 : null),
			blockedAt: readBlockedAt(r.blockedAt),
			blockedSnap: readBlockedSnap(r.blockedSnap),
			staleWoken: readBoardStrings(r.staleWoken).slice(-MAX_BLOCKED_TRACKED),
		};
	} catch {
		return null;
	}
}

function writeBoardState(path: string, state: BoardState, at: Date): void {
	mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
	const tmp = `${path}.${process.pid}.tmp`;
	const read = state.read.slice(-MAX_READ_RECEIPTS);
	const readAt: Record<string, number> = {};
	for (const id of read) {
		const t = state.readAt[id];
		if (Number.isSafeInteger(t) && t >= 0) readAt[id] = t;
	}
	writeFileSync(tmp, JSON.stringify({ schema: 1, ...state, delivered: state.delivered.slice(-MAX_DELIVERED), owned: state.owned.slice(-MAX_OWNED_TASKS), created: state.created.slice(-MAX_OWNED_TASKS), awaiting: state.awaiting.slice(-MAX_OWNED_TASKS), threads: state.threads.slice(-MAX_ADDRESSED_THREADS), read, readAt, pending: state.pending.slice(-MAX_PENDING_WAKES), blockedAt: state.blockedAt, blockedSnap: state.blockedSnap, staleWoken: state.staleWoken.slice(-MAX_BLOCKED_TRACKED), at: at.toISOString() }));
	renameSync(tmp, path);
}


export function boardWakeText(agent: string, events: BoardEvent[]): string {
	const lines = events.map(e => {
		if (e.type === "task.blocked" || e.type === "task.failed") {
			const what = `${e.type}${e.taskKind !== "" ? ` [${e.taskKind}]` : ""}${e.taskReason !== "" ? `: ${e.taskReason}` : ""}`;
			const stale = e.wakeTag === WAKE_STALE_BLOCKED ? " (still blocked after 15 min)" : "";
			return `#${e.messageId} ${what}${stale} in ${e.channel} from ${e.byHandle || e.by}`;
		}
		const tags = (e.wakeTag ?? "").split("+").filter(t => t !== "");
		if (tags.length === 0 && (e.type === "task.ready" || e.type === "task.unblocked")) tags.push(WAKE_ASSIGNED_READY);
		if (tags.length === 0 && e.type === "task.completed") tags.push(WAKE_CREATOR_COMPLETED);
		if (tags.length > 0) {
			const names = tags.map(t => t === WAKE_ASSIGNED_READY ? "task ready for you"
				: t === WAKE_AWAITED_ANSWER ? `your blocked task was answered (${e.type})`
				: t === WAKE_CREATOR_COMPLETED ? "task you created completed"
				: t === WAKE_STALE_BLOCKED ? "still blocked after 15 min" : t);
			const reason = e.taskReason !== "" ? `: ${e.taskReason}` : "";
			return `#${e.messageId} ${names.join("; ")} in ${e.channel} from ${e.byHandle || e.by}${reason}`;
		}
		return `#${e.messageId} in ${e.channel} from ${e.byHandle || e.by}: ${e.text.split("\n", 1)[0].slice(0, 120)}`;
	});
	return `BOARD WAKE for ${agent}: ${events.length} new Board message(s).\n${lines.join("\n")}\n` +
		"Read the thread on the Board and take the next authorized reversible action under your standing goal and AGENTS.md rule 1; a wake is a trigger, not a new grant. If the thread names no authorized action, select the next eligible authoritative ready/in_review item; never wait for instructions.";
}

async function amRead(agent: string, project: string, after: number | null): Promise<InboxRead | null> {
	const argv = ["am", "inbox-events", "--agent", agent, "--project", project, "--json", "--limit", String(MAX_EVENTS)];
	argv.push(...(after === null ? ["--position-now"] : ["--after", String(after)]));
	try {
		const result = await run(argv, { deadline_s: READ_DEADLINE_S });
		if (result.rc !== 0 || result.timed_out) return null;
		const doc = JSON.parse(Buffer.from(result.stdout).toString("utf8"));
		if (!Array.isArray(doc?.events) || !Number.isSafeInteger(doc.next_cursor)) return null;
		return { events: doc.events, next_cursor: doc.next_cursor, tail_cursor: doc.tail_cursor ?? doc.next_cursor };
	} catch {
		return null;
	}
}

export default async function kitInboxWake(pi: InboxWakeApi, deps: InboxWakeDeps = {}): Promise<void> {
	const home = deps.home ?? homedir();
	const env = deps.env ?? process.env;
	const now = deps.now ?? (() => new Date());
	const read = deps.read ?? amRead;
	const fleetWatchPath = deps.fleetWatchPath ?? env.OMP_KIT_FLEET_WATCH_CONFIG ?? join(home, ".config", "omp-kit", "fleet-watch.json");
	// J-2026-11-09-02: mail wake is on by default for every fleet agent. A repo opts in with .omp/fleet.json, or by
	// being a fleet-watch repo (that file exists only on fleet machines); an explicit `"enabled": false` stays off.
	const policyOn = deps.policyOn ?? (async (project: string) => {
		const state = await fleetPolicyState(project);
		if (state.kind !== "off") return state.kind === "on";
		if (existsSync(join(state.root, ".omp", "fleet.json"))) return false;
		return fleetWatchRepos(fleetWatchPath).includes(state.root);
	});
	const agent = env.AGENT_NAME;
	const backend = deps.backend ?? env.FLEET_MAIL_BACKEND ?? DEFAULT_MAIL_BACKEND;
	if (backend !== "board" && backend !== "am") return;
	if (!agent || agent.length > 64 || [...agent].some(c => !((c >= "A" && c <= "Z") || (c >= "a" && c <= "z") || (c >= "0" && c <= "9")))) return;
	// One wake per process: the extension may load twice (a profile line during rollout plus the plugin manifest).
	if (!deps.read) {
		const loaded = Symbol.for("omp-kit.kit-inbox-wake.loaded");
		const globals = globalThis as Record<symbol, unknown>;
		if (globals[loaded]) return;
		globals[loaded] = true;
	}
	let timer: unknown = null;
	const boardLoop = deps.boardLoop ?? true;
	const boardWaitS = deps.boardWaitS ?? BOARD_WAIT_S;
	const boardPath = boardCursorPath(home, agent);
	const abort = new AbortController();
	let stopped = false;
	let looping = false;
	let busy = false;
	let project = "";
	let path = "";
	let cwd = "";
	let started = false;
	/** Exact ids from this seat's own successful `vb read <id> --json` thread reads (threadReadReceipt). */
	let receipts: string[] = [];
	const receiptAt = new Map<string, number>();
	function ledgerRows(events: readonly BoardEvent[], status: string, detail: string): void {
		const ledger = join(home, ".local", "state", "omp-kit", "mail-wake.jsonl");
		mkdirSync(join(ledger, ".."), { recursive: true });
		const ts = now().toISOString();
		for (const e of events) {
			appendFileSync(ledger, JSON.stringify({
				ts, message_id: e.messageId, project_key: project, sender: e.byHandle, recipient: agent,
				subject: (e.type.startsWith("task.")
					? `${e.type}${e.taskKind !== "" ? ` [${e.taskKind}]` : ""}${e.taskReason !== "" ? `: ${e.taskReason}` : ""}`
					: e.text.split("\n", 1)[0].slice(0, 120)), status,
				detail, cursor: e.cursor, backend: "board",
			}) + "\n");
		}
	}
	const packetText = async (seatName: string, repo: string): Promise<string> => {
		try {
			if (deps.wakePacket) return (await deps.wakePacket(seatName, repo)) ?? "";
			if (!existsSync(join(repo, ".beads", "beads.db"))) return "";
			const native = await import("../src/next-action.ts");
			return (await native.collectWakePacketText({ repo, seat: seatName, env })) ?? "";
		} catch { return ""; }
	};

	function wakeAllowed(): boolean {
		const pane = env.TERN_PANE ? ternPaneId(env.TERN_PANE) : null;
		const policy = loadFleetLiveset(env, home);
		const target = { agent, project: livesetProject(project), seat: pane ? `tern:${pane}` : null };
		const log = (line: string, status = "WOULD_REFUSE") => {
			try {
				const ledger = join(home, ".local", "state", "omp-kit", "fleet-liveset-wake.jsonl");
				mkdirSync(join(ledger, ".."), { recursive: true });
				appendFileSync(ledger, JSON.stringify({ ts: now().toISOString(), recipient: agent, project_key: project, status, detail: line, backend }) + "\n");
			} catch { /* Advisory logging cannot suppress a wake. */ }
		};
		const held = gateFleetWake(policy, target, { action: "inbox-wake", log });
		if (held) log(`${held.code}: ${held.detail}`, "REFUSED");
		return held === null;
	}

	/** RESTARTRACE1 (J-2026-10-26-20): the registry naming this seat's project lists a Tern block only while omp runs
	 *  in it, so a restarted seat can start before it is re-listed (lead 2026-10-26: omp up 17:26:51Z, block re-listed
	 *  17:27:06Z). The project and its fleet policy are resolved on every tick until on, then kept for this process. */
	async function tick(): Promise<void> {
		if (path === "") {
			const candidate = env.AGENT_MAIL_PROJECT || registeredRepo(home, env) || cwd;
			if (!(await policyOn(candidate).catch(() => false))) return;
			project = candidate;
			path = cursorPath(home, agent!, project);
		}
		await poll();
	}
	/**
	 * One Board cursor covers direct mentions, chief/Joshua decisions posts, owned and chief-channel
	 * task blocks/fails, assigned ready work (including bare assignments), awaited needs_input answers,
	 * creator completions, the chief's stale-blocked horizon, and skipped activity.
	 * First start takes the current head and seeds owned tasks from the Board's task list once (retried
	 * until it answers); failed reads leave the cursor unchanged. A lone wake
	 * waits BOARD_COALESCE_MS for company so a burst goes out as one follow-up, but never longer than
	 * BOARD_MAX_HOLD_MS, so a busy feed cannot starve it. The cursor still advances past held messages
	 * and held wakes persist across restarts. Persist after delivery so a crash can retry the batch.
	 * BOARD_COALESCE_MS=0 (tests only) restores immediate delivery.
	 */
	async function pollBoard(waitS: number): Promise<boolean> {
		if (busy) return true;
		busy = true;
		try {
			const client = deps.boardClient ?? boardClientFromEnv(home, env);
			if (client === null) return false;
			const saved = readBoardState(boardPath);
			const actor = saved?.actor ?? await boardActor(client, agent!, abort.signal);
			if (actor === null) return false;
			const override = Number(env.BOARD_COALESCE_MS);
			const holdMs = env.BOARD_COALESCE_MS === undefined ? BOARD_COALESCE_MS
				: (Number.isSafeInteger(override) && override >= 0 ? override : BOARD_COALESCE_MS);
			if (saved === null) {
				const head = await boardHead(client, agent!, actor, abort.signal);
				if (head === null) return false;
				const seeded = await boardSeedOwned(client, agent!, actor, abort.signal);
				writeBoardState(boardPath, { agent: agent!, actor, cursor: head, delivered: [],
				owned: (seeded ?? []).slice(-MAX_OWNED_TASKS), created: [], awaiting: [], threads: [], read: [], readAt: {}, seeded: seeded !== null,
				pending: [], pendingSince: null, blockedAt: {}, blockedSnap: {}, staleWoken: [] }, now());
				return true;
			}
			let owned = saved.owned;
			let seeded = saved.seeded;
			if (!seeded) {
				const retry = await boardSeedOwned(client, agent!, actor, abort.signal);
				if (retry !== null) {
					owned = [...owned, ...retry.filter(id => !owned.includes(id))].slice(-MAX_OWNED_TASKS);
					seeded = true;
				}
			}
			const got = await boardEventsAfter(client, agent!, actor, saved.cursor, waitS, abort.signal,
				{ owned, created: saved.created, awaiting: saved.awaiting, threads: saved.threads, chief: isChiefSeat(agent!, actor) });
			if (got === null) return false;
			if (stopped) return false;
			owned = [...owned, ...got.learned.filter(id => !owned.includes(id))].slice(-MAX_OWNED_TASKS);
			const created = [...saved.created, ...got.learnedCreated.filter(id => !saved.created.includes(id))].slice(-MAX_OWNED_TASKS);
			const awaiting = got.awaiting.slice(-MAX_OWNED_TASKS);
			const threads = got.threads.slice(-MAX_ADDRESSED_THREADS);
			// TASKWAKE1 stale-blocked chief wake (J-2026-12-02-50): the chief tracks tasks
			// blocked anywhere that did not wake it at block time. Own transitions are never
			// tracked: the seat is already engaged with its own acts.
			const chief = isChiefSeat(agent!, actor);
			let blockedAt = { ...saved.blockedAt };
			let blockedSnap = { ...saved.blockedSnap };
			let staleWoken = [...saved.staleWoken];
			let staleFired = false;
			// A key blocked and resolved inside one poll batch is resolved, not blocked: the
			// deletions below run before the additions, so an addition for a same-batch-resolved
			// key would re-track a finished task and fire a spurious stale wake 15 min later.
			const resolvedNow = new Set(got.resolved);
			if (chief) {
				for (const key of got.resolved) { delete blockedAt[key]; delete blockedSnap[key]; }
			}
			// Mentions dedupe by message id (redelivery stays quiet); task wakes by event
			// cursor, so a later transition on the same task root still wakes.
			const boardKey = (e: BoardEvent): string => e.type === "message.posted" ? e.messageId : e.cursor;
			const delivered = new Set(saved.delivered);
			const pending = [...saved.pending];
			let pendingSince = saved.pendingSince;
			const queued = new Set(pending.map(boardKey));
			const fresh = got.events.filter(e => {
				const key = boardKey(e);
				if (key === "" || delivered.has(key) || queued.has(key)) return false;
				if (staleBoardMessage(e, saved.cursor)) return false;
				queued.add(key); // also reject duplicates inside this batch
				return true;
			});
			const nowMs = now().getTime();
			for (const e of fresh) pending.push(e);
			if (chief) {
				const wokenCursors = new Set(got.events.map(boardKey));
				for (const e of got.blocked) {
					const key = e.taskId !== "" ? e.taskId : e.messageId;
					if (key === "" || key === "__proto__" || resolvedNow.has(key) || key in blockedAt || staleWoken.includes(key) || wokenCursors.has(e.cursor)) continue;
					blockedAt[key] = nowMs;
					blockedSnap[key] = e;
				}
				const tracked = Object.keys(blockedAt);
				if (tracked.length > MAX_BLOCKED_TRACKED) {
					for (const k of tracked.slice(0, tracked.length - MAX_BLOCKED_TRACKED)) { delete blockedAt[k]; delete blockedSnap[k]; }
				}
				// A block still unresolved past the horizon wakes the chief once, through the
				// normal pending path so coalescing and cursor-identity dedupe still apply.
				for (const [key, at] of Object.entries(blockedAt)) {
					if (staleWoken.includes(key) || nowMs - at < STALE_BLOCKED_MS) continue;
					const orig = blockedSnap[key];
					if (orig === undefined || !isBoardEvent(orig)) { delete blockedAt[key]; delete blockedSnap[key]; continue; }
					const stale: BoardEvent = { ...orig, wakeTag: WAKE_STALE_BLOCKED };
					const sKey = boardKey(stale);
					if (sKey === "" || delivered.has(sKey) || queued.has(sKey)) continue;
					queued.add(sKey);
					pending.push(stale);
					staleWoken = [...staleWoken, key].slice(-MAX_BLOCKED_TRACKED);
					delete blockedAt[key];
					delete blockedSnap[key];
					staleFired = true;
				}
			}
			if (pending.length > MAX_PENDING_WAKES) pending.splice(0, pending.length - MAX_PENDING_WAKES);
			// READ RECEIPTS (BOARDWAKE2READ): a message the seat already read in a full thread is consumed. Taken
			// after the long-poll returns, so a read made while it waited counts. Only message.posted events
			// carry a message id of their own; task transitions keep their per-cursor identity.
			const read = [...new Set([...saved.read, ...receipts])].slice(-MAX_READ_RECEIPTS);
			const readAt: Record<string, number> = { ...saved.readAt };
			for (const id of read) {
				if (readAt[id] === undefined) readAt[id] = receiptAt.get(id) ?? nowMs;
			}
			const readSet = new Set(read);
			const consumed = pending.filter(e => e.type === "message.posted" && readSet.has(e.messageId));
			if (consumed.length > 0) {
				for (const e of consumed) pending.splice(pending.indexOf(e), 1);
				ledgerRows(consumed, "SUPPRESSED_READ", "kit-inbox-wake board read receipt before wake");
			}
			if (pending.length === 0) pendingSince = null;
			else if (pendingSince === null) pendingSince = nowMs;
			// Coalesce: a batch (or a trickle's second arrival) goes out at once; a lone wake waits for a
			// quiet feed, but a busy feed never starves it past the max hold; lone singles still wake.
			const quiet = !got.sawEvents;
			const elapsed = pendingSince !== null ? nowMs - pendingSince : 0;
			const due = holdMs <= 0 ? pending.length > 0
				: pending.length > 1 || (pending.length > 0 && pendingSince !== null && (elapsed >= BOARD_MAX_HOLD_MS || (quiet && elapsed >= holdMs)));
			// RESTARTIDLE1: a live self-restart hold for this seat queues the batch durably instead
			// of starting a turn, so the pane can idle for the watcher. The cursor still advances
			// and the batch stays queued — never marked delivered-then-dropped — so the next flush
			// after the hold clears sends it exactly once.
			const admittable = due && wakeAllowed();
			const held = admittable
				&& restartHoldActive(home, env, { fleetWatchPath, sentinelDir: deps.sentinelDir, isDead: deps.restartDead, nowMs: now().getTime() });
			let stale = 0;
			if (admittable && !held) {
				const batch = pending.splice(0);
				pendingSince = null;
				for (const e of batch) delivered.add(boardKey(e));
				// BOARDWAKE2STALE: ready work is checked against the task as it is now at delivery; a card that was
				// claimed, finished, cancelled, reassigned or is a no-claim brief never starts a turn. An unreadable
				// task keeps its wake.
				const keep: BoardEvent[] = [];
				const dropped: BoardEvent[] = [];
				for (const e of batch) {
					if ((e.wakeTag ?? "").split("+").includes(WAKE_ASSIGNED_READY)) {
						const taskNow = await boardTaskNow(client, agent!, e.taskId !== "" ? e.taskId : e.messageId, abort.signal);
						if (staleAssignedReady(taskNow, agent!, actor)) { dropped.push(e); continue; }
					}
					keep.push(e);
				}
				stale = dropped.length;
				if (dropped.length > 0) ledgerRows(dropped, "SUPPRESSED_STALE", "kit-inbox-wake board task no longer ready for this seat");
				if (keep.length > 0) {
					const boardWake = boardWakeText(agent!, keep);
					const boardPacket = await packetText(agent!, project);
					pi.sendMessage({ customType: "kit-inbox-wake", content: boardPacket ? `${boardWake}\n${boardPacket}` : boardWake, display: true },
						{ deliverAs: "followUp", triggerTurn: true });
					ledgerRows(keep, "WOKEN_INPROCESS", "kit-inbox-wake board followUp");
				}
			}
			const awaitingChanged = awaiting.length !== saved.awaiting.length || awaiting.some((id, i) => id !== saved.awaiting[i]);
			const threadsChanged = threads.length !== saved.threads.length || threads.some((id, i) => id !== saved.threads[i]);
			const blockedChanged = Object.keys(blockedAt).length !== Object.keys(saved.blockedAt).length
				|| Object.keys(blockedAt).some(k => saved.blockedAt[k] !== blockedAt[k])
				|| staleWoken.length !== saved.staleWoken.length;
			const readChanged = read.length !== saved.read.length || read.some((id, i) => id !== saved.read[i]);
			if (got.cursor !== saved.cursor || fresh.length > 0 || got.learned.length > 0 || got.learnedCreated.length > 0 || awaitingChanged || threadsChanged || blockedChanged || staleFired || due || stale > 0 || readChanged || consumed.length > 0 || seeded !== saved.seeded) {
				writeBoardState(boardPath, { agent: agent!, actor, cursor: got.cursor, delivered: [...delivered], owned, created, awaiting, threads, read, readAt, seeded, pending, pendingSince, blockedAt, blockedSnap, staleWoken }, now());
			}
			return true;
		} catch {
			return false; // a failed poll keeps the cursor, so the same messages are delivered on the next one
		} finally {
			busy = false;
		}
	}

	/** Holds the long-poll open for the life of the session; backs off when the board is unreadable. */
	async function runBoardLoop(): Promise<void> {
		while (!stopped) {
			const started = Date.now();
			if (path === "") await tick();
			const ok = path !== "" && (await pollBoard(boardWaitS));
			if (stopped) return;
			// An unreadable board or a hold that returned at once must not spin: wait out the rest of a second, or 10 s.
			const pause = ok ? Math.max(0, BOARD_MIN_CYCLE_MS - (Date.now() - started)) : BOARD_RETRY_MS;
			if (pause > 0) await sleep(pause, undefined, { signal: abort.signal }).catch(() => {});
		}
	}

	async function poll(): Promise<void> {
		if (backend === "board") { await pollBoard(0); return; }
		if (busy) return;
		busy = true;
		try {
			const after = readCursor(path);
			const got = await read(agent!, project, after);
			if (got === null) return;
			if (after === null) {
				writeCursor(path, agent!, project, got.next_cursor, [], now());
				return;
			}
			// WAKEPENDING1 cursor/dedup: the feed carries no read state, so a server re-emission at or
			// below the cursor would re-wake. Judge freshness by position AND prior delivery, never by
			// position alone. A crash between sendMessage and the write below still replays once
			// (at-least-once delivery is kept); the steady-state replay class is closed.
			// MAILWAKEACK1: after a rebuild a regenerated cursor can replay old events, so also skip
			// durable feed acknowledgements and message-bound prior wakes from the local ledger tail.
			const delivered = new Set(readDelivered(path));
			const durableWoken = durableWokenIds(home, agent!, project);
			const fresh = got.events.filter(e => e.from !== agent && (e.kind === "to" || e.kind === "cc")
				&& e.cursor > after && !delivered.has(e.message_id) && !durableWoken.has(e.message_id)
				&& !durablyAcked(e.ack_ts));
			if (fresh.length > 0) {
				if (!wakeAllowed()) return; // Keep the cursor so a newly authorized seat can consume the event.
				// RESTARTIDLE1: while this seat's self-restart hold is live, keep the cursor (and the
				// undelivered ids) so the pane can idle for the watcher; the next flush after the hold
				// clears delivers the batch once.
				if (restartHoldActive(home, env, { fleetWatchPath, sentinelDir: deps.sentinelDir, isDead: deps.restartDead, nowMs: now().getTime() })) return;
				const mailWake = wakeText(agent!, fresh);
				const mailPacket = await packetText(agent!, project);
				pi.sendMessage({ customType: "kit-inbox-wake", content: mailPacket ? `${mailWake}\n${mailPacket}` : mailWake, display: true },
					{ deliverAs: "followUp", triggerTurn: true });
				const ledger = join(home, ".local", "state", "omp-kit", "mail-wake.jsonl");
				mkdirSync(join(ledger, ".."), { recursive: true });
				const ts = now().toISOString();
				for (const e of fresh) {
					appendFileSync(ledger, JSON.stringify({
						ts, message_id: e.message_id, project_key: project, sender: e.from, recipient: agent,
						subject: e.subject, status: "WOKEN_INPROCESS", detail: "kit-inbox-wake followUp", cursor: e.cursor,
					}) + "\n");
					delivered.add(e.message_id);
				}
			}
			const nextCursor = Math.max(after, got.next_cursor);
			if (nextCursor !== after || fresh.length > 0) {
				writeCursor(path, agent!, project, nextCursor, [...delivered], now());
			}
		} catch {
			// A failed poll keeps the cursor, so the same messages are delivered on the next one.
		} finally {
			busy = false;
		}
	}

	if (backend === "board") {
		// The seat's own `vb read <id> --json` of a thread is its read receipt; any other command, a failed
		// command or a partial/unparseable output records nothing, and a list read's cursor is never used.
		pi.on("tool_result", (event: unknown) => {
			try {
				if (!started) return;
				const e = event as { toolName?: unknown; isError?: unknown; input?: { command?: unknown }; details?: { exitCode?: unknown }; content?: unknown };
				if (e?.toolName !== "bash" || e.isError === true) return;
				const code = e.details?.exitCode;
				if (code !== undefined && code !== 0 && code !== "0") return;
				if (typeof e.input?.command !== "string" || !Array.isArray(e.content)) return;
				const text = e.content.map((part: { type?: unknown; text?: unknown }) => part?.type === "text" && typeof part.text === "string" ? part.text : "").join("");
				const ids = threadReadReceipt(e.input.command, text);
				if (ids !== null) {
					for (const id of ids) if (!receiptAt.has(id)) receiptAt.set(id, now().getTime());
					receipts = [...new Set([...receipts, ...ids])].slice(-MAX_READ_RECEIPTS);
				}
			} catch { /* observing a tool result never changes it */ }
		});
	}
	pi.on("session_start", async (_event, ctx) => {
		// CHILDWAKE1 (ompkit-1ra0d.225): a finite `omp -p` child inherits the parent's AGENT_NAME and
		// TERN_PANE, so an ungated wake polls the parent's inbox and injects the parent's mail into the
		// child, which abandons its task and consumes the parent's unread cursor. The wake runs only in
		// an interactive TUI session (same predicate as kit-composer-state) or an RPC seat, which wakes
		// today and keeps doing so; a print-mode / no-UI child neither polls, reads the cursor, writes
		// it, nor receives wakes.
		if (ctx.mode !== "tui" && ctx.mode !== "rpc") return;
		if (ctx.mode === "tui" && (ctx.hasUI !== true || typeof ctx.ui?.getEditorText !== "function")) return;
		cwd = ctx.cwd;
		started = true;
		await tick();
		if (backend === "board" && boardLoop && !looping) { looping = true; void runBoardLoop(); return; }
		if (timer === null && typeof ctx.setInterval === "function") timer = ctx.setInterval(() => tick(), INBOX_POLL_MS);
	});
	pi.on("session_shutdown", (_event, ctx) => {
		stopped = true;
		abort.abort();
		if (timer !== null) {
			try { ctx.clearTimer?.(timer); } catch { /* cleared on shutdown anyway */ }
			timer = null;
		}
	});
}

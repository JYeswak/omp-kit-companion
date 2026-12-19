// File reservations on Board tasks (bead ompkit-tnqyr.3): the only reservation backend.
// One task per path glob in channel res/<project>, labelled {path, holder, exclusive},
// claimed with a lease. Reserve cancels exact-path lapses before creating a fresh hold.
// A repeated reserve renews the holder's own hold in place, and every create carries a journaled
// Board idempotency key plus a client-chosen claim token, so a lost create response is replayed
// and recovered instead of leaving a second, tokenless hold (RESIDEM1, bead ompkit-a7ejd).
// conflicts = open claimed tasks whose glob overlaps (matched here, not on the Board).
import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, sep } from "node:path";
import { isLoopbackBoardUrl, kitBoardLocalDir } from "../board-events.ts";
import { runSync } from "../kitlib/run.ts";
import { listExistingOvnfsCheckouts } from "../ovnfs-checkouts.ts";
import { reservationPatternCovers } from "./reservations.ts";

const LEASE_MIN_S = 30;
const LEASE_MAX_S = 3600;
const LABEL_MAX = 200;
const TASK_PAGE_SIZE = 500;
const BOARD_REQUEST_MS = 10_000;
const INVENTORY_BUDGET_MS = 30_000;
const COMPLETE_SNAPSHOT_SCHEMA = 2;
/** A journaled create older than two maximum leases can no longer name a live hold; it is dropped. */
const PENDING_MAX_AGE_MS = 2 * LEASE_MAX_S * 1000;
/** Transient transport failures of release's pre-write reads are retried this many times. */
const RELEASE_READ_RETRIES = 2;
const RELEASE_READ_RETRY_MS = 300;

/** Two globs overlap when either covers the other (same function the Agent Mail guard uses). */
export function globsOverlap(a: string, b: string): boolean {
	return reservationPatternCovers(a, b) || reservationPatternCovers(b, a);
}

export function boardProfile(name: string): string {
	let s = String(name || "unknown").replace(/[^A-Za-z0-9-]/g, "-").replace(/^[^A-Za-z]+/, "");
	if (!s) s = "agent";
	return s.slice(0, 32);
}

/** Channel spelling for a source project path or a logical project name. */
export function boardChannel(project: string): string {
	let s = String(project).toLowerCase();
	if (s.startsWith("/")) {
		const workspace = join(realProjectPath(homedir()), "Developer").toLowerCase() + sep;
		if (s.startsWith(workspace)) s = s.slice(workspace.length);
		s = s.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
	}
	if (s.startsWith("users-josh-developer-") && s.length > 21) s = s.slice(21);
	return "res/" + (s.replace(/[^a-z0-9-]/g, "-").replace(/^-+/, "") || "project");
}

/** Local file key only: Board requests still use the full channel. */
export function boardChannelFileKey(channel: string): string {
	return "res-" + createHash("sha256").update(channel).digest("hex");
}

/** A project's Board channel and, on the shared scratch channel, the key that qualifies its reservation paths. */
export interface BoardScope { readonly channel: string; readonly key?: string }
type ReservationProject = string | BoardScope;

const SCRATCH_CHANNEL = "res/scratch";

/** A project opts into the shared scratch channel by holding .omp/board-scope with the content `scratch`. */
function scratchMarked(root: string): boolean {
	try { return readFileSync(join(root, ".omp", "board-scope"), "utf8").trim() === "scratch"; } catch { return false; }
}

/** A project key longer than this is shortened; it leaves LABEL_MAX - 81 = 119 characters of a path's own text in the label. */
const SCOPE_KEY_MAX = 80;

/**
 * The key that qualifies a project's reservation paths on the shared channel: the project's channel name
 * when it fits, else a prefix of it plus a hash of the whole name. A deep project path (a walk inside a
 * gate's own scratch) would otherwise overflow the LABEL_MAX label, truncating the qualified path so two
 * projects collapsed into one hold and a rival seat's hold was filtered out of the project's listing.
 */
export function boardScopeKey(channel: string): string {
	const name = channel.slice("res/".length);
	if (name.length <= SCOPE_KEY_MAX) return name;
	return `${name.slice(0, SCOPE_KEY_MAX - 17)}-${createHash("sha256").update(name).digest("hex").slice(0, 16)}`;
}

function qualify(scope: BoardScope, path: string): string {
	return scope.key ? `${scope.key}/${path}` : path;
}

/** Path globs a verb acts on: the given paths, or (none given) every path of a keyed project. */
function scopedGlobs(scope: BoardScope, paths: readonly string[]): string[] {
	if (paths.length) return paths.map((p) => qualify(scope, p));
	return scope.key ? [`${scope.key}/**`] : [];
}

function projectGit(cwd: string, args: readonly string[]): string | undefined {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && key !== "GIT_DIR" && key !== "GIT_WORK_TREE" && key !== "GIT_COMMON_DIR") env[key] = value;
	}
	try {
		const result = runSync(["git", ...args], { cwd, env, deadline_s: 3, max_output_bytes: 1 << 20 });
		if (result.rc === 0 && !result.timed_out && !result.killed && !result.truncated)
			return new TextDecoder().decode(result.stdout);
	} catch { /* Non-repository paths keep their original channel. */ }
	return undefined;
}

function realProjectPath(path: string): string {
	try { return realpathSync(path); } catch { return path; }
}

/** Resolve checkout ancestry to the source project root; the root decides the channel. */
async function resolveBoardRoot(project: string): Promise<string> {
	let candidate = project;
	const seen = new Set<string>();
	for (;;) {
		const root = realProjectPath(candidate);
		if (seen.has(root)) throw new Error(`Checkout source cycle at ${root}`);
		seen.add(root);
		const pathInfo = lstatSync(root, { throwIfNoEntry: false });
		if (!pathInfo) return root;
		const cwd = pathInfo.isDirectory() ? root : dirname(root);
		const marker = lstatSync(join(cwd, ".git"), { throwIfNoEntry: false });
		if (marker?.isDirectory()) return root;
		// Git itself ignores a ceiling entry equal to cwd; don't route an isolated
		// fixture directory without its own repository into the enclosing checkout.
		if (!marker && process.env.GIT_CEILING_DIRECTORIES?.split(delimiter).some((path) => isAbsolute(path) && realProjectPath(path) === cwd))
			return root;
		const [gitDir, commonDir, top] = projectGit(cwd, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-toplevel"])?.trimEnd().split("\n") ?? [];
		if (!gitDir || !commonDir || !top || !isAbsolute(top)) {
			if (marker) throw new Error(`Cannot resolve the Git checkout at ${cwd}`);
			return root;
		}
		if (gitDir !== commonDir) {
			const primary = projectGit(top, ["worktree", "list", "--porcelain", "-z"])?.split("\0\0", 1)[0]?.split("\0");
			const worktree = primary?.[0]?.startsWith("worktree ") ? primary[0].slice("worktree ".length) : "";
			if (!isAbsolute(worktree)) throw new Error(`Cannot resolve the primary Git checkout for ${top}`);
			candidate = worktree;
			continue;
		}
		const checkout = projectGit(top, ["config", "--local", "--get", "ovnfs.checkout"])?.trimEnd();
		if (!checkout) return root;
		// GATERESOLVE1 (ompkit-ax4l8): the checkout records its source project when ovnfs creates it, so
		// read that first. The inventory below needs the ovnfs admin socket, and on a loaded machine that
		// read times out and this resolver refused a legal commit with BOARD_UNAVAILABLE. A recorded
		// source that still exists is authoritative; the inventory stays the fallback for a checkout
		// created before the key was written.
		const recordedSource = projectGit(top, ["config", "--local", "--get", "ovnfs.source"])?.trimEnd();
		if (recordedSource && isAbsolute(recordedSource) && existsSync(recordedSource)) {
			candidate = recordedSource;
			continue;
		}
		// `ovnfs ls` can start a daemon and replace a mount; only read its existing admin socket.
		const inventory = await listExistingOvnfsCheckouts(top);
		const entry = "rows" in inventory && inventory.rows.find((row) => row.name === checkout && realProjectPath(row.path) === realProjectPath(top));
		if (!entry || !isAbsolute(entry.source)) throw new Error(`Cannot resolve the ovnfs source project for ${top}`);
		candidate = entry.source;
	}
}

/**
 * Resolve a project to its Board scope before any reservation operation. Every project keeps its
 * path-derived channel except one that opted in with .omp/board-scope = `scratch`: it shares
 * res/scratch and its reservation paths carry the project key, so throwaway projects leave no
 * channel of their own and never collide with each other.
 */
export async function resolveBoardScope(project: ReservationProject): Promise<BoardScope> {
	if (typeof project !== "string") return project;
	if (!isAbsolute(project)) return { channel: boardChannel(project) };
	const root = await resolveBoardRoot(project);
	const channel = boardChannel(root);
	return scratchMarked(root) ? { channel: SCRATCH_CHANNEL, key: boardScopeKey(channel) } : { channel };
}

export async function resolveBoardChannel(project: ReservationProject): Promise<string> {
	return (await resolveBoardScope(project)).channel;
}

export interface BoardResConfig {
	url?: string;
	token?: string;
	/** Directory holding claim tokens and the last-good snapshot. */
	stateDir?: string;
	fetch?: typeof fetch;
	now?: () => number;
	/** Overlap predicate; production uses globsOverlap. A test seam for the planted negative. */
	overlaps?: (a: string, b: string) => boolean;
}

/** `renewed` is set on a granted hold that reserve found already held by the same holder and extended in place. */
export interface Hold { id: string; path: string; holder: string; exclusive: boolean; until: number; renewed?: true; bead: string }
/** A bead id is one token: letters, digits and `_-.:` — anything else (a sentence like
 * `auto: first write`, a land reason with spaces) is an unlabeled reason, never a bead. */
export function beadOfReason(reason: string): string {
	const trimmed = reason.trim();
	return /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(trimmed) ? trimmed : "";
}
/** The bead a hold belongs to; snapshots written before bead labels read as unlabeled. */
export function holdBead(hold: { bead?: string }): string {
	return typeof hold.bead === "string" ? hold.bead : "";
}
export interface Grant { granted: Hold[]; conflicts: Hold[] }
export interface LandGrant extends Grant {
	/** Single settlement (safe to await again): ends only this call's epoch/token claims. TTL bounds abandoned ones. */
	release(): Promise<void>;
}
interface Token { epoch: number; token: string }
/** A create whose outcome is not yet known: the Board idempotency key and claim token it was sent with. */
interface Pending { key: string; token: string; text: string; lease: number; at: number }
type TaskState = "claimed" | "ready";
type TaskRow = Omit<Hold, "until">;
interface CompleteSnapshot { schema: typeof COMPLETE_SNAPSHOT_SCHEMA; at: number; holds: Hold[] }
interface InventoryBudget { signal: AbortSignal; deadline: number }

class InventoryIncomplete extends Error {
	/** True when the read failed in transport (no HTTP answer): a retry of a pre-write read is safe and likely to succeed. */
	constructor(detail: string, readonly transient = false) { super(`BOARD_INVENTORY_INCOMPLETE: ${detail}`); }
}

class ReservationUnresolved extends Error {
	constructor(channel: string, id: string, epoch?: number) {
		super(`BOARD_RESERVATION_UNRESOLVED: ${channel} task ${id}${epoch === undefined ? "" : ` epoch ${epoch}`}; native outcome not confirmed`);
	}
}

export class ReservationReleaseUnverified extends Error {
	constructor(readonly confirmedReleased: number, detail: string) {
		super(`BOARD_RESERVATION_UNRESOLVED: ${detail}`);
	}
}

function object(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function taskId(value: unknown): value is string {
	return typeof value === "string" && /^[1-9][0-9]*$/.test(value);
}

function compareIds(a: string, b: string): number {
	return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

function inventoryBudget(): InventoryBudget {
	return { signal: AbortSignal.timeout(INVENTORY_BUDGET_MS), deadline: performance.now() + INVENTORY_BUDGET_MS };
}

function budgetExpired(budget: InventoryBudget): boolean {
	return budget.signal.aborted || performance.now() >= budget.deadline;
}

function decodeTask(value: unknown, state: TaskState, now: number): { row: TaskRow; task: Record<string, unknown> } | undefined {
	const outer = object(value);
	const message = object(outer?.message ?? outer);
	const task = object(message?.task ?? outer?.task);
	const labels = object(message?.labels);
	const id = message?.id;
	if (!taskId(id) || !task || !labels) return undefined;
	// The Board lists a lapsed lease under the ready filter while the row still says claimed (RESIDEM1).
	// That row is a lapse to cancel or skip, not a corrupt inventory; a claimed row with a live lease is not ready.
	const lapsed = state === "ready" && task.state === "claimed" && claimExpiry(object(task.claim)?.until) <= now;
	if (task.state !== state && !lapsed) return undefined;
	const { path, holder, exclusive, bead } = labels;
	if (typeof path !== "string" || !path || typeof holder !== "string" || !holder || (exclusive !== "0" && exclusive !== "1")) return undefined;
	if (bead !== undefined && typeof bead !== "string") return undefined;
	return { row: { id, path, holder, exclusive: exclusive === "1", bead: typeof bead === "string" ? bead : "" }, task };
}

function claimExpiry(value: unknown): number {
	if (typeof value !== "string") return NaN;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : NaN;
}

function responseTaskId(body: unknown): unknown {
	const task = object(object(body)?.task);
	return task?.id ?? object(task?.message)?.id;
}

function readToken(): string {
	const xdg = process.env.XDG_CONFIG_HOME;
	const dir = xdg === undefined ? kitBoardLocalDir(homedir()) : join(xdg, "board", "local");
	const file = readdirSync(dir).filter((n) => n.endsWith(".json")).sort()[0];
	if (!file) throw new Error("no Board credential under " + dir);
	const credential = JSON.parse(readFileSync(join(dir, file), "utf8"));
	// Older local credential files are token-only; validate any URL the file actually supplies.
	if (credential.url !== undefined && (typeof credential.url !== "string" || !isLoopbackBoardUrl(credential.url)))
		throw new Error("Board credential does not name a loopback HTTP(S) URL");
	return credential.token;
}

export class BoardReservations {
	private readonly url: string;
	private readonly stateDir: string;
	private readonly doFetch: typeof fetch;
	private readonly now: () => number;
	private readonly overlaps: (a: string, b: string) => boolean;
	private readonly tokenOverride: string | undefined;

	constructor(cfg: BoardResConfig = {}) {
		this.url = (cfg.url ?? process.env.BOARD_URL ?? "http://127.0.0.1:4178/api/board").replace(/\/$/, "");
		this.stateDir = cfg.stateDir ?? process.env.FLEET_BOARD_RES_STATE ?? join(homedir(), ".local/share/omp-kit/board-res");
		this.doFetch = cfg.fetch ?? fetch;
		this.now = cfg.now ?? Date.now;
		this.overlaps = cfg.overlaps ?? globsOverlap;
		this.tokenOverride = cfg.token;
	}

	private async api(method: string, path: string, profile: string, body?: unknown, query?: Record<string, string>, budget?: InventoryBudget): Promise<{ status: number; body: unknown }> {
		const target = this.url + path;
		if (!isLoopbackBoardUrl(target)) throw new Error("Board reservations require a loopback HTTP(S) URL");
		const url = new URL(target);
		for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
		const headers: Record<string, string> = { authorization: "Bearer " + (this.tokenOverride ?? readToken()), "x-board-profile": profile };
		if (body !== undefined) headers["content-type"] = "application/json";
		const requestTimeout = AbortSignal.timeout(BOARD_REQUEST_MS);
		const signal = budget ? AbortSignal.any([budget.signal, requestTimeout]) : requestTimeout;
		const r = await this.doFetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "error", signal });
		const text = await r.text();
		let json: unknown;
		try { json = JSON.parse(text); } catch { json = text; }
		return { status: r.status, body: json };
	}

	private tokensPath(profile: string): string { return join(this.stateDir, profile + ".tokens.json"); }
	private snapshotPath(channel: string): string { return join(this.stateDir, boardChannelFileKey(channel) + ".lastgood.json"); }
	private readJson<T>(path: string, dflt: T): T {
		try { return JSON.parse(readFileSync(path, "utf8")) as T; } catch { return dflt; }
	}
	private writeJson(path: string, value: unknown): void {
		mkdirSync(dirname(path), { recursive: true });
		const tmp = path + "." + process.pid + ".tmp";
		writeFileSync(tmp, JSON.stringify(value));
		renameSync(tmp, path);
	}
	private saveToken(profile: string, id: string, t: Token | undefined): void {
		const all = this.readJson<Record<string, Token>>(this.tokensPath(profile), {});
		if (t) all[id] = t;
		else delete all[id];
		this.writeJson(this.tokensPath(profile), all);
	}

	/** Open claimed holds in the project channel (lease unexpired). Throws on incomplete inventory. */
	async listOpen(project: ReservationProject): Promise<Hold[]> {
		const scope = await resolveBoardScope(project);
		const snapshot = await this.scanClaimed(scope.channel, inventoryBudget());
		this.publishSnapshot(scope.channel, snapshot);
		return scope.key ? snapshot.holds.filter((h) => h.path.startsWith(scope.key + "/")) : snapshot.holds;
	}

	private async taskPage(channel: string, profile: string, state: TaskState, limit: number, budget: InventoryBudget, after?: string, label?: string) {
		const incomplete = (detail: string) => new InventoryIncomplete(`${state} tasks after ${after ?? "start"}: ${detail}`);
		if (budgetExpired(budget)) throw incomplete("inventory deadline exceeded");
		let response;
		try {
			response = await this.api("GET", "/tasks", profile, undefined, {
				channel, state, limit: String(limit), ...(after === undefined ? {} : { after }), ...(label === undefined ? {} : { label }),
			}, budget);
		} catch {
			if (budgetExpired(budget)) throw incomplete("inventory deadline exceeded");
			throw new InventoryIncomplete(`${state} tasks after ${after ?? "start"}: request failed`, true);
		}
		if (budgetExpired(budget)) throw incomplete("inventory deadline exceeded");
		if (response.status !== 200) throw incomplete(`HTTP ${response.status}`);
		const page = object(response.body);
		if (!Array.isArray(page?.tasks) || page.tasks.length > limit) throw incomplete("invalid response envelope");
		const tasks: unknown[] = page.tasks;
		const cursor = page.cursor;
		// Even an empty page can authorize a write by proving absence. Native
		// exhaustion may echo `after`; zero is only valid on an initial empty page.
		if ((!taskId(cursor) && !(tasks.length === 0 && after === undefined && cursor === "0")) ||
			(after !== undefined && compareIds(cursor, after) < 0))
			throw incomplete("missing, malformed, or non-advancing cursor");
		if (tasks.length) {
			const outer = object(tasks.at(-1));
			const last = object(outer?.message ?? outer)?.id;
			if (!taskId(last) || compareIds(cursor, last) < 0)
				throw incomplete("invalid last task ID or cursor behind last task");
		}
		return { tasks, cursor, incomplete };
	}

	private async inventory<T extends TaskRow>(
		channel: string, profile: string, state: TaskState, budget: InventoryBudget,
		decode: (row: TaskRow, task: Record<string, unknown>) => T | undefined, label?: string,
	): Promise<T[]> {
		const rows: T[] = [];
		let after: string | undefined;
		for (;;) {
			const { tasks, cursor, incomplete } = await this.taskPage(channel, profile, state, TASK_PAGE_SIZE, budget, after, label);
			let last = after;
			for (const value of tasks) {
				const parsed = decodeTask(value, state, this.now());
				if (!parsed || (last !== undefined && compareIds(parsed.row.id, last) <= 0)) throw incomplete("invalid or repeated task row");
				last = parsed.row.id;
				const row = decode(parsed.row, parsed.task);
				if (!row) throw incomplete("invalid claim expiry");
				rows.push(row);
			}
			if (budgetExpired(budget)) throw incomplete("inventory deadline exceeded");
			if (tasks.length < TASK_PAGE_SIZE) return rows;
			after = cursor;
		}
	}

	private async scanClaimed(channel: string, budget: InventoryBudget, epochs?: Map<string, unknown>): Promise<CompleteSnapshot> {
		const holds = await this.inventory(channel, "reservations", "claimed", budget, (row, task) => {
			const until = claimExpiry(object(task.claim)?.until);
			epochs?.set(row.id, task.epoch);
			return Number.isFinite(until) ? { ...row, until } : undefined;
		});
		const at = this.now();
		return { schema: COMPLETE_SNAPSHOT_SCHEMA, at, holds: holds.filter((h) => h.until > at) };
	}

	private readyTasks(channel: string, profile: string, label: string | undefined, budget: InventoryBudget): Promise<TaskRow[]> {
		return this.inventory(channel, profile, "ready", budget, (row) => row, label);
	}

	private publishSnapshot(channel: string, snapshot: CompleteSnapshot): void {
		try { this.writeJson(this.snapshotPath(channel), snapshot); }
		catch { throw new InventoryIncomplete("cannot publish complete snapshot"); }
	}

	private readCompleteSnapshot(channel: string): CompleteSnapshot | undefined {
		const snap = object(this.readJson<unknown>(this.snapshotPath(channel), undefined));
		if (snap?.schema !== COMPLETE_SNAPSHOT_SCHEMA || typeof snap.at !== "number" ||
			!Number.isFinite(snap.at) || !Array.isArray(snap.holds)) return undefined;
		const holds: unknown[] = snap.holds;
		let last: string | undefined;
		for (const value of holds) {
			const h = object(value);
			if (!h || !taskId(h.id) || (last !== undefined && compareIds(h.id, last) <= 0) ||
				typeof h.path !== "string" || !h.path || typeof h.holder !== "string" || !h.holder ||
				typeof h.exclusive !== "boolean" || typeof h.until !== "number" || !Number.isFinite(h.until)) return undefined;
			last = h.id;
		}
		return { schema: COMPLETE_SNAPSHOT_SCHEMA, at: snap.at, holds: holds as Hold[] };
	}

	private async cancelReady(channel: string, profile: string, label: string, task: TaskRow, reason: string): Promise<boolean> {
		// Native cancel is not conditional on readiness. Recheck the exact ID
		// immediately before cancel (not atomic with an outside native writer).
		const previous = (BigInt(task.id) - 1n).toString();
		const page = await this.taskPage(channel, profile, "ready", 1, inventoryBudget(), previous === "0" ? undefined : previous, label);
		if (!page.tasks.length) return false;
		const current = decodeTask(page.tasks[0], "ready", this.now())?.row;
		if (!current || compareIds(current.id, previous) <= 0) throw page.incomplete("invalid ready recheck row");
		if (current.id !== task.id || current.holder !== task.holder || current.path !== task.path || current.exclusive !== task.exclusive) return false;
		const result = await this.api("POST", "/tasks/" + task.id + "/cancel", profile, { reason });
		if (result.status === 409 && object(object(result.body)?.error)?.code === "task_finished") return false;
		if (result.status !== 200) throw new Error("Board cancel lapsed reservation HTTP " + result.status);
		return true;
	}

	private async disposeOwnClaim(channel: string, profile: string, id: string, token: Token, reason: string): Promise<void> {
		try {
			const result = await this.api("POST", "/tasks/" + id + "/complete", profile, { ...token, result: reason });
			if (result.status === 200 && responseTaskId(result.body) === id) {
				this.saveToken(profile, id, undefined);
				return;
			}
		} catch { /* preserve the exact retry token and report uncertainty */ }
		throw new ReservationUnresolved(channel, id, token.epoch);
	}

	/**
	 * WIPLIMIT1 (ompkit-5kon1): a same-seat overlap naming a different bead is a conflict everywhere
	 * except the atomic land path, which keeps the legacy same-holder borrow. Either side unlabeled
	 * keeps the legacy skip, so holds written before bead labels never newly conflict.
	 */
	private conflictsFor(holds: readonly Hold[], holder: string, path: string, bead = "", atomic = false): Hold[] {
		return holds.filter((h) => h.exclusive && this.overlaps(h.path, path) &&
			(h.holder !== holder || (!atomic && bead !== "" && holdBead(h) !== "" && holdBead(h) !== bead)));
	}

	private pendingPath(profile: string): string { return join(this.stateDir, profile + ".pending.json"); }

	/**
	 * The journaled create for this holder's path, or a fresh one written to the state dir before any POST
	 * names it. The Board key (`id`) and the claim `token` are replayed by a retry after a lost response, so
	 * the same hold comes back instead of a second one. Read-modify-write is synchronous: no await between.
	 */
	private journalCreate(profile: string, channel: string, labelPath: string, text: string, lease: number): Pending {
		const file = this.pendingPath(profile);
		const key = channel + "\n" + labelPath;
		const now = this.now();
		const kept: Record<string, Pending> = {};
		for (const [k, v] of Object.entries(this.readJson<Record<string, Pending>>(file, {}))) {
			if (object(v) && typeof v.key === "string" && typeof v.token === "string" && typeof v.text === "string" &&
				typeof v.lease === "number" && typeof v.at === "number" && now - v.at < PENDING_MAX_AGE_MS) kept[k] = v;
		}
		const found = kept[key];
		if (found) return found;
		const fresh: Pending = { key: "resv-" + randomBytes(16).toString("hex"), token: randomBytes(32).toString("base64url"), text, lease, at: now };
		kept[key] = fresh;
		try { this.writeJson(file, kept); } catch { throw new InventoryIncomplete("cannot journal the reservation key"); }
		return fresh;
	}

	/**
	 * The journal as `reserveClaims` must see it: every expired or malformed entry removed. Read-only on
	 * purpose - `journalCreate` owns every write to this file, and a second writer on the read path could drop
	 * a key another process of the same seat added between this read and its rename. A pruned view is all this
	 * caller needs, and the next create writes the pruned file anyway.
	 */
	private pendingView(profile: string): Record<string, Pending> {
		const raw = this.readJson<Record<string, Pending>>(this.pendingPath(profile), {});
		const now = this.now();
		const kept: Record<string, Pending> = {};
		for (const [k, v] of Object.entries(raw)) {
			if (object(v) && typeof v.key === "string" && typeof v.token === "string" && typeof v.text === "string" &&
				typeof v.lease === "number" && typeof v.at === "number" && now - v.at < PENDING_MAX_AGE_MS) kept[k] = v;
		}
		return kept;
	}

	private journalDrop(profile: string, channel: string, labelPath: string): void {
		const file = this.pendingPath(profile);
		const all = this.readJson<Record<string, Pending>>(file, {});
		const key = channel + "\n" + labelPath;
		if (!(key in all)) return;
		delete all[key];
		// A stale entry that cannot be cleared is harmless: a replay of a dead key is detected and replaced.
		try { this.writeJson(file, all); } catch { /* see above */ }
	}

	/**
	 * A create replay answered the task but not its claim. If that task is this holder's claimed hold and the
	 * journaled token renews it at its current epoch, the hold is ours: it is the lost create, recovered.
	 * Anything else (lapsed, completed, canceled, claimed under a different token) is a dead key: undefined.
	 */
	private async proveJournaled(channel: string, profile: string, labels: { path: string; holder: string }, id: string, pend: Pending): Promise<{ id: string; tok: Token; until: number } | undefined> {
		const epochs = new Map<string, unknown>();
		const snapshot = await this.scanClaimed(channel, inventoryBudget(), epochs);
		const row = snapshot.holds.find((h) => h.id === id && h.holder === labels.holder && h.path === labels.path && h.exclusive);
		const epoch = epochs.get(id);
		if (!row || typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch <= 0) return undefined;
		let response;
		try { response = await this.api("POST", "/tasks/" + id + "/renew", profile, { epoch, token: pend.token, lease: pend.lease }); }
		catch { throw new ReservationUnresolved(channel, id, epoch); }
		if (response.status !== 200) return undefined;
		const until = claimExpiry(object(response.body)?.until);
		return { id, tok: { epoch, token: pend.token }, until: Number.isFinite(until) ? until : this.now() + pend.lease * 1000 };
	}

	/**
	 * Reserve exclusive paths. One call reads the channel's claimed holds once before its creates and once
	 * after them, and lists lapsed tasks once; it never scans per path (RESSCAN1, bead ompkit-nmk0g).
	 * Per path: refuse on another holder's overlap, reuse the holder's own hold if it has one, else cancel
	 * exact-path lapses and claim a new task under a journaled idempotency key. After the single rescan a
	 * created hold that an overlapping lower task id beat backs off. A call that fails part-way still
	 * arbitrates the claims it created; if the rescan itself fails, every claim created in the call is ended.
	 */
	async reserve(project: ReservationProject, holder: string, paths: readonly string[], ttlS = 3600, reason = ""): Promise<Grant> {
		const { granted, conflicts } = await this.reserveClaims(project, holder, paths, ttlS, reason, false);
		return { granted, conflicts };
	}

	/** A land borrows existing coverage without renewing it and retains no new claims on refusal. */
	async reserveForLand(project: ReservationProject, holder: string, paths: readonly string[], reason: string): Promise<LandGrant> {
		return this.reserveClaims(project, holder, paths, LEASE_MAX_S, reason, true);
	}

	private async reserveClaims(project: ReservationProject, holder: string, paths: readonly string[], ttlS: number, reason: string, atomic: boolean): Promise<LandGrant> {
		const scope = await resolveBoardScope(project);
		const channel = scope.channel;
		const profile = boardProfile(holder);
		const lease = Math.min(LEASE_MAX_S, Math.max(LEASE_MIN_S, Math.ceil(ttlS)));
		const empty = (conflicts: Hold[] = []): LandGrant => ({ granted: [], conflicts, async release() {} });
		if (!paths.length) return empty();
		const holderLabel = holder.slice(0, LABEL_MAX);
		const bead = beadOfReason(reason);
		interface Slot { path: string; qpath: string; labelPath: string; own?: Hold; granted?: Hold; refused: Hold[] }
		interface Created { slot: Slot; id: string; tok: Token; until: number }

		const budget = inventoryBudget();
		const epochs = new Map<string, unknown>();
		const initial = await this.scanClaimed(channel, budget, epochs);
		const tokens = this.readJson<Record<string, Token>>(this.tokensPath(profile), {});
		// A path named twice is one hold: the later mention reports the first one's outcome.
		const firstOf = new Map<string, Slot>();
		const slots = paths.map((path): Slot => {
			const qpath = qualify(scope, path);
			if (atomic && qpath.length > LABEL_MAX) throw new InventoryIncomplete("land reservation path exceeds the Board label limit");
			return { path, qpath, labelPath: qpath.slice(0, LABEL_MAX), refused: [] };
		});
		const work: Slot[] = [];
		for (const slot of slots) {
			if (firstOf.has(slot.labelPath)) continue;
			firstOf.set(slot.labelPath, slot);
			slot.refused = this.conflictsFor(initial.holds, holder, slot.qpath, bead, atomic);
			if (slot.refused.length) continue;
			if (atomic) {
				const own = initial.holds.find((h) => h.holder === holderLabel && h.exclusive && reservationPatternCovers(h.path, slot.qpath));
				if (own) slot.granted = { ...own, path: slot.qpath, holder };
				else work.push(slot);
				continue;
			}
			// A1: the holder's own unexpired hold with a saved token is the hold: extend it in place, never create a second.
			// A same-seat hold for a different bead never reuses here (it refused above); an unlabeled hold
			// still renews in place, so pre-label reservations keep working.
			slot.own = initial.holds.find((h) => {
				if (h.holder !== holderLabel || h.path !== slot.labelPath || !h.exclusive) return false;
				if (bead !== "" && holdBead(h) !== "" && holdBead(h) !== bead) return false;
				const saved = tokens[h.id];
				return typeof epochs.get(h.id) === "number" && saved?.epoch === epochs.get(h.id) && typeof saved.token === "string" && saved.token.length > 0;
			});
			work.push(slot);
		}
		if (atomic && work.length !== firstOf.size) {
			const conflicts = [...firstOf.values()].flatMap((slot) => slot.refused);
			if (conflicts.length) return empty(conflicts);
		}
		if (atomic && work.length) {
			// RESERVEJOURNAL1 (ompkit-9gvkn): the journal's own expiry has to be applied HERE. `journalCreate` is
			// the only other place that prunes, and it runs after this refusal, so a key whose create demonstrably
			// never landed outlived PENDING_MAX_AGE_MS and blocked its exact path forever - measured on
			// 2026-12-12: key journalled 22:14:47Z still refused a land at 22:40:09Z when it was 7245 s old,
			// against a 7200 s window. An expired key is ignored here, so a live unresolved create for the same
			// path still refuses exactly as LANDHOLDS1 asserts.
			const pending = this.pendingView(profile);
			if (work.some((slot) => pending[channel + "\n" + slot.labelPath]))
				throw new ReservationUnresolved(channel, "a prior create is still unresolved");
		}
		// One lapse listing, read before any write. It must see every holder's lapse on the paths about to be
		// created, so it is filtered by path when one path needs a create and unfiltered when several do.
		const creating = work.filter((slot) => !slot.own);
		let lapses: { path?: string; rows: TaskRow[] } | undefined;
		if (!atomic && creating.length) {
			const only = creating.length === 1 ? creating[0]!.labelPath : undefined;
			lapses = { path: only, rows: await this.readyTasks(channel, profile, only === undefined ? undefined : `path=${only}`, budget) };
		}

		const created: Created[] = [];
		const renewedUntil = new Map<string, number>();
		let failure: { error: unknown } | undefined;
		try {
			for (const slot of work) {
				const labels = { path: slot.labelPath, holder: holderLabel, exclusive: "1", ...(bead ? { bead } : {}) };
				const own = slot.own;
				if (own) {
					const saved = tokens[own.id]!;
					let until = own.until;
					let usable = true;
					if (this.now() + lease * 1000 > until) {
						let renewal;
						try { renewal = await this.api("POST", "/tasks/" + own.id + "/renew", profile, { epoch: saved.epoch, token: saved.token, lease }); }
						catch { throw new ReservationUnresolved(channel, own.id, saved.epoch); }
						if (renewal.status === 200) {
							const next = claimExpiry(object(renewal.body)?.until);
							until = Number.isFinite(next) ? next : this.now() + lease * 1000;
						} else usable = false; // the claim is no longer ours (lost or lapsed): fall through to a fresh hold
					}
					if (usable) {
						this.journalDrop(profile, channel, labels.path);
						renewedUntil.set(own.id, until);
						slot.granted = { ...own, until, path: slot.qpath, holder, renewed: true };
						continue;
					}
				}
				// Reclaiming an old id could beat a newer hold whose post-claim check already passed.
				const label = `path=${labels.path}`;
				// Only a hold whose renewal was just refused reaches a create the one listing did not cover.
				const listed = atomic ? [] : lapses && (lapses.path === undefined || lapses.path === labels.path)
					? lapses.rows : await this.readyTasks(channel, profile, label, inventoryBudget());
				for (const t of listed) {
					if (!t.exclusive || t.path !== labels.path) continue;
					if (await this.cancelReady(channel, profile, label, t, "superseded after lapse") && t.holder === labels.holder)
						this.saveToken(profile, t.id, undefined);
				}
				const text = ("reserve " + slot.path + (reason ? "\n\n" + reason : "")).slice(0, 10000);
				let won: { id: string; tok: Token; until: number } | undefined;
				for (let attempt = 0; !won; attempt++) {
					const pend = this.journalCreate(profile, channel, labels.path, text, lease);
					let response;
					try {
						response = await this.api("POST", "/tasks", profile, {
							channel, text: pend.text, labels, claim: true, lease: pend.lease, id: pend.key, token: pend.token,
						});
					} catch {
						// The create may have landed: the journal keeps its key and token for the retry to replay.
						throw new ReservationUnresolved(channel, "unknown");
					}
					if (response.status === 409 && attempt === 0 && object(object(response.body)?.error)?.code === "duplicate_id") {
						this.journalDrop(profile, channel, labels.path);
						continue;
					}
					if (response.status !== 201) {
						if (response.status < 500) this.journalDrop(profile, channel, labels.path);
						throw new Error("Board reserve HTTP " + response.status);
					}
					const id = responseTaskId(response.body);
					const claim = object(object(response.body)?.claim);
					if (claim === undefined && taskId(id)) {
						// A replayed key answers the task, never its claim: prove it is the hold this holder's lost create made.
						const proved = await this.proveJournaled(channel, profile, labels, id, pend);
						if (proved) { won = proved; break; }
						this.journalDrop(profile, channel, labels.path); // a dead key (lapsed, finished, foreign): one fresh create
						if (attempt > 0) throw new ReservationUnresolved(channel, id);
						continue;
					}
					if (!taskId(id) || typeof claim?.epoch !== "number" || !Number.isSafeInteger(claim.epoch) || claim.epoch <= 0 ||
						typeof claim.token !== "string" || !claim.token) throw new ReservationUnresolved(channel, taskId(id) ? id : "unknown");
					won = { id, tok: { epoch: claim.epoch, token: claim.token }, until: claimExpiry(claim.until) };
				}
				try { this.saveToken(profile, won.id, won.tok); }
				catch {
					await this.disposeOwnClaim(channel, profile, won.id, won.tok, "could not persist reservation token");
					throw new InventoryIncomplete("could not persist reservation token");
				}
				created.push({ slot, ...won });
				this.journalDrop(profile, channel, labels.path);
			}
		} catch (error) {
			// Claims already created are not left unarbitrated: they go through the rescan below, then this is rethrown.
			failure = { error };
		}

		const unconfirmed: Created[] = [];
		const end = async (claim: Created, why: string): Promise<boolean> => {
			try { await this.disposeOwnClaim(channel, profile, claim.id, claim.tok, why); return true; }
			catch { unconfirmed.push(claim); return false; }
		};
		// A cleanup the Board did not confirm leaves a claimed task behind: it outranks the error that caused it.
		const outcome = (error?: unknown): unknown => {
			if (unconfirmed.length === 1) return new ReservationUnresolved(channel, unconfirmed[0]!.id, unconfirmed[0]!.tok.epoch);
			if (unconfirmed.length) return new ReservationUnresolved(channel, unconfirmed.map((claim) => claim.id).join(", "));
			return failure ? failure.error : error;
		};
		if (created.length) {
			let current: CompleteSnapshot;
			const currentEpochs = atomic ? new Map<string, unknown>() : undefined;
			try {
				current = await this.scanClaimed(channel, inventoryBudget(), currentEpochs);
			} catch (error) {
				for (const claim of created) await end(claim, "reservation rescan incomplete");
				throw outcome(error);
			}
			if (atomic) {
				const conflicts = [...firstOf.values()].flatMap((slot) => this.conflictsFor(current.holds, holder, slot.qpath, bead, atomic));
				if (conflicts.length || failure) {
					for (const claim of created) await end(claim, "land reservation did not acquire every path");
					if (failure || unconfirmed.length) throw outcome();
					return empty(conflicts);
				}
			}
			const ended = new Set<string>();
			for (const claim of created) {
				const { slot, id } = claim;
				const beaten = this.conflictsFor(current.holds, holder, slot.qpath, bead, atomic).filter((h) => compareIds(h.id, id) < 0);
				if (beaten.length) {
					if (await end(claim, "lost race")) ended.add(id);
					slot.refused = beaten;
					continue;
				}
				const mine = current.holds.find((h) => h.id === id && h.holder === holderLabel && h.path === slot.labelPath && h.exclusive);
				if (!mine || !Number.isFinite(claim.until) || (currentEpochs && currentEpochs.get(id) !== claim.tok.epoch)) {
					if (await end(claim, "created reservation not attested")) ended.add(id);
					failure ??= { error: new InventoryIncomplete("created reservation missing or invalid on rescan") };
					continue;
				}
				slot.granted = { ...mine, path: slot.qpath, holder };
			}
			if (atomic && (failure || [...firstOf.values()].some((slot) => !current.holds.some((h) =>
				h.id === slot.granted?.id && h.holder === holderLabel && h.exclusive && reservationPatternCovers(h.path, slot.qpath))))) {
				for (const claim of created) if (!ended.has(claim.id) && !unconfirmed.includes(claim)) await end(claim, "land reservation coverage was incomplete");
				throw outcome(new InventoryIncomplete("could not attest coverage for every land path"));
			}
			try { this.publishSnapshot(channel, ended.size ? { ...current, holds: current.holds.filter((h) => !ended.has(h.id)) } : current); }
			catch (error) {
				for (const claim of created) if (claim.slot.granted) await end(claim, "reservation snapshot unavailable");
				throw outcome(error);
			}
		} else if (!failure) {
			this.publishSnapshot(channel, renewedUntil.size
				? { ...initial, holds: initial.holds.map((h) => renewedUntil.has(h.id) ? { ...h, until: renewedUntil.get(h.id)! } : h) }
				: initial);
		}
		if (failure || unconfirmed.length) throw outcome();

		const granted: Hold[] = [];
		const refused: Hold[] = [];
		for (const slot of slots) {
			const first = firstOf.get(slot.labelPath)!;
			if (first.granted) granted.push(first === slot ? first.granted : { ...first.granted, path: slot.qpath, renewed: true });
			refused.push(...first.refused);
		}
		let settlement: Promise<void> | undefined;
		return { granted, conflicts: refused, release: () => settlement ??= (async () => {
			if (!atomic) return;
			for (const claim of created) await end(claim, "land finished");
			if (unconfirmed.length) throw outcome();
		})() };
	}

	/** Extend leases of the holder's open holds (all, or those whose glob overlaps `paths`). */
	async renew(project: ReservationProject, holder: string, paths: readonly string[] = [], extendS = 1800): Promise<Hold[]> {
		const scope = await resolveBoardScope(project);
		const globs = scopedGlobs(scope, paths);
		const profile = boardProfile(holder);
		const tokens = this.readJson<Record<string, Token>>(this.tokensPath(profile), {});
		const lease = Math.min(LEASE_MAX_S, Math.max(LEASE_MIN_S, Math.ceil(extendS)));
		const renewed: Hold[] = [];
		for (const h of await this.listOpen(scope)) {
			if (h.holder !== holder) continue;
			if (globs.length && !globs.some((p) => this.overlaps(h.path, p))) continue;
			const tok = tokens[h.id];
			if (!tok) continue;
			const r = await this.api("POST", "/tasks/" + h.id + "/renew", profile, { ...tok, lease });
			if (r.status === 200) {
				const until = claimExpiry(object(r.body)?.until);
				renewed.push({ ...h, until: Number.isFinite(until) ? until : this.now() + lease * 1000 });
			}
		}
		return renewed;
	}

	/**
	 * Complete active holds and cancel lapsed tasks for this holder and path scope. A hold with no saved
	 * proof (a tokenless duplicate) never stops the rest: every hold that can be proved is completed first,
	 * then the tokenless ones are reported by id. A transport failure of the pre-write reads is retried.
	 * WIPLIMIT1 (ompkit-5kon1): a non-empty `bead` scopes the release to holds carrying that bead label,
	 * so one lane's release leaves its sibling lanes' holds alone. Unlabeled holds are never touched by a
	 * bead-scoped release.
	 */
	async release(project: ReservationProject, holder: string, paths: readonly string[] = [], bead = ""): Promise<number> {
		const scope = await resolveBoardScope(project);
		const channel = scope.channel;
		const globs = scopedGlobs(scope, paths);
		const profile = boardProfile(holder);
		const tokens = object(this.readJson<unknown>(this.tokensPath(profile), null));
		const holderLabel = holder.slice(0, LABEL_MAX);
		const label = `holder=${holderLabel}`;
		let epochs: Map<string, unknown>;
		let snapshot: CompleteSnapshot;
		let ready: TaskRow[];
		for (let attempt = 0; ; attempt++) {
			try {
				const budget = inventoryBudget();
				epochs = new Map<string, unknown>();
				snapshot = await this.scanClaimed(channel, budget, epochs);
				ready = await this.readyTasks(channel, profile, label, budget);
				break;
			} catch (error) {
				if (!(error instanceof InventoryIncomplete) || !error.transient || attempt >= RELEASE_READ_RETRIES) throw error;
				await new Promise((resolve) => setTimeout(resolve, RELEASE_READ_RETRY_MS * (attempt + 1)));
			}
		}
		const readyIds = new Set(ready.map((t) => t.id));
		if (snapshot.holds.some((h) => readyIds.has(h.id))) throw new InventoryIncomplete("same task observed claimed and ready");
		const selected: Array<{ id: string; proof: Token }> = [];
		const unproven: string[] = [];
		for (const h of snapshot.holds) {
			if (h.holder !== holder || (globs.length && !globs.some((p) => this.overlaps(h.path, p)))) continue;
			if (bead !== "" && holdBead(h) !== bead) continue;
			const token = object(tokens?.[h.id]);
			const epoch = epochs.get(h.id);
			if (typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch <= 0 ||
				token?.epoch !== epoch || typeof token.token !== "string" || token.token.length === 0) {
				unproven.push(h.id);
				continue;
			}
			selected.push({ id: h.id, proof: { epoch, token: token.token } });
		}
		this.publishSnapshot(channel, snapshot);
		let n = 0;
		for (const { id, proof } of selected) {
			const what = `${channel} task ${id} epoch ${proof.epoch}`;
			let response;
			try {
				response = await this.api("POST", "/tasks/" + id + "/complete", profile, { ...proof, result: "released" });
			} catch {
				throw new ReservationReleaseUnverified(n, `${what}: completion response unavailable`);
			}
			const message = object(object(response.body)?.task);
			const terminal = object(message?.task);
			if (response.status !== 200 || message?.id !== id || terminal?.state !== "completed" ||
				terminal.epoch !== proof.epoch || terminal.claim !== null)
				throw new ReservationReleaseUnverified(n, `${what}: exact terminal completion not confirmed (HTTP ${response.status})`);
			n++;
			try { this.saveToken(profile, id, undefined); }
			catch { throw new ReservationReleaseUnverified(n, `${what}: completed but could not clear the saved token`); }
		}
		try {
			for (const t of ready) {
				if (t.holder !== holderLabel) continue;
				if (globs.length && !globs.some((p) => this.overlaps(t.path, p))) continue;
				if (bead !== "" && holdBead(t) !== bead) continue;
				if (await this.cancelReady(channel, profile, label, t, "released after lapse")) {
					n++;
					this.saveToken(profile, t.id, undefined);
				}
			}
		} catch (error) {
			if (n !== 0) throw new ReservationReleaseUnverified(n, String(error));
			throw error;
		}
		if (unproven.length)
			throw new ReservationReleaseUnverified(n, `${channel} task ${unproven.join(", ")}: no local proof for the listed claim epoch; held until its lease lapses`);
		return n;
	}

	/** Seconds since the last-good snapshot of the project channel was written; null when none exists. */
	snapshotAgeS(channel: string): number | null {
		const snap = this.readCompleteSnapshot(channel);
		return snap ? Math.max(0, Math.round((this.now() - snap.at) / 1000)) : null;
	}

	/**
	 * Attested read: the Board answered GET /me 200 and the res/<project> listing succeeded.
	 * Throws otherwise; callers fail closed and may cite snapshotAgeS (the snapshot never admits).
	 */
	async attestedOpen(project: ReservationProject): Promise<Hold[]> {
		const me = await this.api("GET", "/me", "reservations");
		if (me.status !== 200) throw new Error("Board /me HTTP " + me.status);
		return this.listOpen(project);
	}

	private verdict(holds: readonly Hold[], holder: string, path: string, bead = "") {
		const conflicts = this.conflictsFor(holds, holder, path, bead);
		const covered = conflicts.length === 0 && holds.some((h) => h.holder === holder && h.exclusive && reservationPatternCovers(h.path, path));
		return { covered, conflicts };
	}

	/** Only hook checks may use complete, unexpired last-good evidence. */
	async check(project: ReservationProject, holder: string, path: string): Promise<{ covered: boolean; conflicts: Hold[] }> {
		return (await this.checkMany(project, holder, [path]))[0]!;
	}

	/** Judge all paths in one staged transaction against the same complete inventory. */
	async checkMany(project: ReservationProject, holder: string, paths: readonly string[]): Promise<{ covered: boolean; conflicts: Hold[] }[]> {
		if (paths.length === 0) return [];
		let scope: BoardScope;
		try { scope = await resolveBoardScope(project); }
		catch { throw new InventoryIncomplete("cannot resolve source channel"); }
		const { channel } = scope;
		const verdicts = (holds: readonly Hold[]) => paths.map((path) => this.verdict(holds, holder, qualify(scope, path)));
		let snapshot: CompleteSnapshot;
		try {
			snapshot = await this.scanClaimed(channel, inventoryBudget());
		} catch (error) {
			if (!(error instanceof InventoryIncomplete)) throw error;
			const cached = this.readCompleteSnapshot(channel);
			const now = this.now();
			if (cached && cached.at <= now) {
				const checked = verdicts(cached.holds.filter((h) => h.until > now));
				if (checked.every((verdict) => verdict.covered || verdict.conflicts.length > 0)) return checked;
			}
			throw error;
		}
		this.publishSnapshot(channel, snapshot);
		return verdicts(snapshot.holds);
	}
}

let shared: BoardReservations | undefined;
export async function boardLookup(input: { projectKey: string; agentName: string; path: string }): Promise<{ covered: boolean; conflicts: readonly unknown[] }> {
	shared ??= new BoardReservations();
	try { return await shared.check(input.projectKey, input.agentName, input.path); }
	catch (error) {
		if (!(error instanceof InventoryIncomplete)) throw error;
		// The staged caller sees typed unknown; the edit guard requires explicit noncoverage.
		return { covered: false, conflicts: [] };
	}
}

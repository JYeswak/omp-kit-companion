// File reservations on Board tasks (bead ompkit-tnqyr.3): the only reservation backend.
// One task per path glob in channel res/<project>, labelled {path, holder, exclusive},
// claimed with a lease. Reserve cancels exact-path lapses before creating a fresh hold.
// conflicts = open claimed tasks whose glob overlaps (matched here, not on the Board).
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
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

export interface Hold { id: string; path: string; holder: string; exclusive: boolean; until: number }
export interface Grant { granted: Hold[]; conflicts: Hold[] }
interface Token { epoch: number; token: string }
type TaskState = "claimed" | "ready";
type TaskRow = Omit<Hold, "until">;
interface CompleteSnapshot { schema: typeof COMPLETE_SNAPSHOT_SCHEMA; at: number; holds: Hold[] }
interface InventoryBudget { signal: AbortSignal; deadline: number }

class InventoryIncomplete extends Error {
	constructor(detail: string) { super(`BOARD_INVENTORY_INCOMPLETE: ${detail}`); }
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

function decodeTask(value: unknown, state: TaskState): { row: TaskRow; task: Record<string, unknown> } | undefined {
	const outer = object(value);
	const message = object(outer?.message ?? outer);
	const task = object(message?.task ?? outer?.task);
	const labels = object(message?.labels);
	const id = message?.id;
	if (!taskId(id) || !task || task.state !== state || !labels) return undefined;
	const { path, holder, exclusive } = labels;
	if (typeof path !== "string" || !path || typeof holder !== "string" || !holder || (exclusive !== "0" && exclusive !== "1")) return undefined;
	return { row: { id, path, holder, exclusive: exclusive === "1" }, task };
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
			throw incomplete(budgetExpired(budget) ? "inventory deadline exceeded" : "request failed");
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
				const parsed = decodeTask(value, state);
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

	private readyTasks(channel: string, profile: string, label: string, budget: InventoryBudget): Promise<TaskRow[]> {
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
		const current = decodeTask(page.tasks[0], "ready")?.row;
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

	private conflictsFor(holds: readonly Hold[], holder: string, path: string): Hold[] {
		return holds.filter((h) => h.holder !== holder && h.exclusive && this.overlaps(h.path, path));
	}

	/**
	 * Reserve exclusive paths: check, cancel exact-path lapses, claim a new task, then re-list.
	 * If overlapping exclusive holds raced, the higher task id backs off.
	 */
	async reserve(project: ReservationProject, holder: string, paths: readonly string[], ttlS = 3600, reason = ""): Promise<Grant> {
		const scope = await resolveBoardScope(project);
		const channel = scope.channel;
		const profile = boardProfile(holder);
		const lease = Math.min(LEASE_MAX_S, Math.max(LEASE_MIN_S, Math.ceil(ttlS)));
		const granted: Hold[] = [];
		const refused: Hold[] = [];
		for (const path of paths) {
			const qpath = qualify(scope, path);
			const labels = { path: qpath.slice(0, LABEL_MAX), holder: holder.slice(0, LABEL_MAX), exclusive: "1" };
			const budget = inventoryBudget();
			const initial = await this.scanClaimed(channel, budget);
			const early = this.conflictsFor(initial.holds, holder, qpath);
			if (early.length) { this.publishSnapshot(channel, initial); refused.push(...early); continue; }
			// Reclaiming an old id could beat a newer hold whose post-claim check already passed.
			const label = `path=${labels.path}`;
			for (const t of await this.readyTasks(channel, profile, label, budget)) {
				if (!t.exclusive || t.path !== labels.path) continue;
				if (await this.cancelReady(channel, profile, label, t, "superseded after lapse") && t.holder === labels.holder)
					this.saveToken(profile, t.id, undefined);
			}
			let created;
			try {
				created = await this.api("POST", "/tasks", profile, {
					channel, text: ("reserve " + path + (reason ? "\n\n" + reason : "")).slice(0, 10000), labels, claim: true, lease,
				});
			} catch {
				throw new ReservationUnresolved(channel, "unknown");
			}
			if (created.status !== 201) throw new Error("Board reserve HTTP " + created.status);
			const id = responseTaskId(created.body);
			const claim = object(object(created.body)?.claim);
			if (!taskId(id) || typeof claim?.epoch !== "number" || !Number.isSafeInteger(claim.epoch) || claim.epoch <= 0 ||
				typeof claim.token !== "string" || !claim.token) throw new ReservationUnresolved(channel, taskId(id) ? id : "unknown");
			const tok: Token = { epoch: claim.epoch, token: claim.token };
			try { this.saveToken(profile, id, tok); }
			catch {
				await this.disposeOwnClaim(channel, profile, id, tok, "could not persist reservation token");
				throw new InventoryIncomplete("could not persist reservation token");
			}
			let current: CompleteSnapshot;
			try {
				current = await this.scanClaimed(channel, inventoryBudget());
			} catch (error) {
				await this.disposeOwnClaim(channel, profile, id, tok, "reservation rescan incomplete");
				throw error;
			}
			const beaten = this.conflictsFor(current.holds, holder, qpath).filter((h) => compareIds(h.id, id) < 0);
			if (beaten.length) {
				await this.disposeOwnClaim(channel, profile, id, tok, "lost race");
				this.publishSnapshot(channel, { ...current, holds: current.holds.filter((h) => h.id !== id) });
				refused.push(...beaten);
				continue;
			}
			const mine = current.holds.find((h) => h.id === id && h.holder === labels.holder && h.path === labels.path && h.exclusive);
			if (!mine || !Number.isFinite(claimExpiry(claim.until))) {
				await this.disposeOwnClaim(channel, profile, id, tok, "created reservation not attested");
				throw new InventoryIncomplete("created reservation missing or invalid on rescan");
			}
			try { this.publishSnapshot(channel, current); }
			catch (error) {
				await this.disposeOwnClaim(channel, profile, id, tok, "reservation snapshot unavailable");
				throw error;
			}
			granted.push({ ...mine, path: qpath, holder });
		}
		return { granted, conflicts: refused };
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

	/** Complete active holds and cancel lapsed tasks for this holder and path scope. */
	async release(project: ReservationProject, holder: string, paths: readonly string[] = []): Promise<number> {
		const scope = await resolveBoardScope(project);
		const channel = scope.channel;
		const globs = scopedGlobs(scope, paths);
		const profile = boardProfile(holder);
		const tokens = object(this.readJson<unknown>(this.tokensPath(profile), null));
		const budget = inventoryBudget();
		const epochs = new Map<string, unknown>();
		const snapshot = await this.scanClaimed(channel, budget, epochs);
		const holderLabel = holder.slice(0, LABEL_MAX);
		const label = `holder=${holderLabel}`;
		const ready = await this.readyTasks(channel, profile, label, budget);
		const readyIds = new Set(ready.map((t) => t.id));
		if (snapshot.holds.some((h) => readyIds.has(h.id))) throw new InventoryIncomplete("same task observed claimed and ready");
		const selected: Array<{ id: string; proof: Token }> = [];
		for (const h of snapshot.holds) {
			if (h.holder !== holder || (globs.length && !globs.some((p) => this.overlaps(h.path, p)))) continue;
			const token = object(tokens?.[h.id]);
			const epoch = epochs.get(h.id);
			if (typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch <= 0 ||
				token?.epoch !== epoch || typeof token.token !== "string" || token.token.length === 0)
				throw new ReservationReleaseUnverified(0, `${channel} task ${h.id}: no local proof for the listed claim epoch`);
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
				if (await this.cancelReady(channel, profile, label, t, "released after lapse")) {
					n++;
					this.saveToken(profile, t.id, undefined);
				}
			}
		} catch (error) {
			if (n !== 0) throw new ReservationReleaseUnverified(n, String(error));
			throw error;
		}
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

	private verdict(holds: readonly Hold[], holder: string, path: string) {
		const conflicts = this.conflictsFor(holds, holder, path);
		const covered = conflicts.length === 0 && holds.some((h) => h.holder === holder && h.exclusive && reservationPatternCovers(h.path, path));
		return { covered, conflicts };
	}

	/** Only hook checks may use complete, unexpired last-good evidence. */
	async check(project: ReservationProject, holder: string, path: string): Promise<{ covered: boolean; conflicts: Hold[] }> {
		let channel: string;
		let qpath: string;
		try {
			const scope = await resolveBoardScope(project);
			channel = scope.channel;
			qpath = qualify(scope, path);
		}
		catch { throw new InventoryIncomplete("cannot resolve source channel"); }
		let snapshot: CompleteSnapshot;
		try {
			snapshot = await this.scanClaimed(channel, inventoryBudget());
		} catch (error) {
			if (!(error instanceof InventoryIncomplete)) throw error;
			const cached = this.readCompleteSnapshot(channel);
			const now = this.now();
			if (cached && cached.at <= now) {
				const verdict = this.verdict(cached.holds.filter((h) => h.until > now), holder, qpath);
				if (verdict.covered || verdict.conflicts.length) return verdict;
			}
			throw error;
		}
		this.publishSnapshot(channel, snapshot);
		return this.verdict(snapshot.holds, holder, qpath);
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

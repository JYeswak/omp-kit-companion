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

type ReservationProject = string | { readonly channel: string };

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

/** Resolve checkout ancestry before any reservation operation selects its Board channel. */
export async function resolveBoardChannel(project: ReservationProject): Promise<string> {
	if (typeof project !== "string") return project.channel;
	if (!isAbsolute(project)) return boardChannel(project);
	let candidate = project;
	const seen = new Set<string>();
	for (;;) {
		const root = realProjectPath(candidate);
		if (seen.has(root)) throw new Error(`Checkout source cycle at ${root}`);
		seen.add(root);
		const pathInfo = lstatSync(root, { throwIfNoEntry: false });
		if (!pathInfo) return boardChannel(root);
		const cwd = pathInfo.isDirectory() ? root : dirname(root);
		const marker = lstatSync(join(cwd, ".git"), { throwIfNoEntry: false });
		if (marker?.isDirectory()) return boardChannel(root);
		// Git itself ignores a ceiling entry equal to cwd; don't route an isolated
		// fixture directory without its own repository into the enclosing checkout.
		if (!marker && process.env.GIT_CEILING_DIRECTORIES?.split(delimiter).some((path) => isAbsolute(path) && realProjectPath(path) === cwd))
			return boardChannel(root);
		const [gitDir, commonDir, top] = projectGit(cwd, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-toplevel"])?.trimEnd().split("\n") ?? [];
		if (!gitDir || !commonDir || !top || !isAbsolute(top)) {
			if (marker) throw new Error(`Cannot resolve the Git checkout at ${cwd}`);
			return boardChannel(root);
		}
		if (gitDir !== commonDir) {
			const primary = projectGit(top, ["worktree", "list", "--porcelain", "-z"])?.split("\0\0", 1)[0]?.split("\0");
			const worktree = primary?.[0]?.startsWith("worktree ") ? primary[0].slice("worktree ".length) : "";
			if (!isAbsolute(worktree)) throw new Error(`Cannot resolve the primary Git checkout for ${top}`);
			candidate = worktree;
			continue;
		}
		const checkout = projectGit(top, ["config", "--local", "--get", "ovnfs.checkout"])?.trimEnd();
		if (!checkout) return boardChannel(root);
		// `ovnfs ls` can start a daemon and replace a mount; only read its existing admin socket.
		const inventory = await listExistingOvnfsCheckouts(top);
		const entry = "rows" in inventory && inventory.rows.find((row) => row.name === checkout && realProjectPath(row.path) === realProjectPath(top));
		if (!entry || !isAbsolute(entry.source)) throw new Error(`Cannot resolve the ovnfs source project for ${top}`);
		candidate = entry.source;
	}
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

	private async api(method: string, path: string, profile: string, body?: unknown, query?: Record<string, string>): Promise<{ status: number; body: any }> {
		const target = this.url + path;
		if (!isLoopbackBoardUrl(target)) throw new Error("Board reservations require a loopback HTTP(S) URL");
		const url = new URL(target);
		for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
		const headers: Record<string, string> = { authorization: "Bearer " + (this.tokenOverride ?? readToken()), "x-board-profile": profile };
		if (body !== undefined) headers["content-type"] = "application/json";
		const r = await this.doFetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(10_000) });
		const text = await r.text();
		let json: any;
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

	/** Open claimed holds in the project channel (lease unexpired). Throws when the Board is unreachable. */
	async listOpen(project: ReservationProject): Promise<Hold[]> {
		return this.listOpenChannel(await resolveBoardChannel(project));
	}

	private async listOpenChannel(channel: string): Promise<Hold[]> {
		const r = await this.api("GET", "/tasks", "reservations", undefined, { channel, state: "claimed", limit: "500" });
		if (r.status !== 200 || !Array.isArray(r.body?.tasks)) throw new Error("Board tasks HTTP " + r.status);
		const nowMs = this.now();
		const holds: Hold[] = [];
		for (const t of r.body.tasks) {
			const m = t.message ?? t;
			const labels = m.labels ?? {};
			const until = Date.parse(m.task?.claim?.until ?? t.task?.claim?.until ?? "");
			if (typeof labels.path !== "string" || !(until > nowMs)) continue;
			holds.push({ id: String(m.id), path: labels.path, holder: String(labels.holder ?? ""), exclusive: labels.exclusive !== "0", until });
		}
		this.writeJson(this.snapshotPath(channel), { at: nowMs, holds });
		return holds;
	}

	/** Ready reservation tasks are no longer holds; enumerate them for cancellation. */
	private async *readyTasks(channel: string, profile: string, label: string): AsyncGenerator<{ id: string; path: string; holder: string; exclusive: boolean }> {
		let after: string | undefined;
		for (;;) {
			const r = await this.api("GET", "/tasks", profile, undefined, {
				channel, state: "ready", label, limit: String(TASK_PAGE_SIZE), ...(after === undefined ? {} : { after }),
			});
			if (r.status !== 200 || !Array.isArray(r.body?.tasks)) throw new Error("Board ready tasks HTTP " + r.status);
			for (const t of r.body.tasks) {
				const m = t.message ?? t;
				if (typeof m.labels?.holder !== "string" || typeof m.labels.path !== "string" || m.id == null) continue;
				yield { id: String(m.id), path: m.labels.path, holder: m.labels.holder, exclusive: m.labels.exclusive !== "0" };
			}
			if (r.body.tasks.length < TASK_PAGE_SIZE) return;
			const cursor = r.body.cursor;
			if (typeof cursor !== "string" || !cursor || cursor === after) throw new Error("Board ready tasks cursor did not advance");
			after = cursor;
		}
	}

	private conflictsFor(holds: readonly Hold[], holder: string, path: string): Hold[] {
		return holds.filter((h) => h.holder !== holder && h.exclusive && this.overlaps(h.path, path));
	}

	/**
	 * Reserve exclusive paths: check, cancel exact-path lapses, claim a new task, then re-list.
	 * If overlapping exclusive holds raced, the higher task id backs off.
	 */
	async reserve(project: ReservationProject, holder: string, paths: readonly string[], ttlS = 3600, reason = ""): Promise<Grant> {
		const channel = await resolveBoardChannel(project);
		const profile = boardProfile(holder);
		const lease = Math.min(LEASE_MAX_S, Math.max(LEASE_MIN_S, Math.ceil(ttlS)));
		const granted: Hold[] = [];
		const refused: Hold[] = [];
		for (const path of paths) {
			const labels = { path: path.slice(0, LABEL_MAX), holder: holder.slice(0, LABEL_MAX), exclusive: "1" };
			const early = this.conflictsFor(await this.listOpenChannel(channel), holder, path);
			if (early.length) { refused.push(...early); continue; }
			// Reclaiming an old id could beat a newer hold whose post-claim check already passed.
			for await (const t of this.readyTasks(channel, profile, `path=${labels.path}`)) {
				if (!t.exclusive || t.path !== labels.path) continue;
				const canceled = await this.api("POST", "/tasks/" + t.id + "/cancel", profile, { reason: "superseded after lapse" });
				if (canceled.status === 409 && canceled.body?.error?.code === "task_finished") continue;
				if (canceled.status !== 200) throw new Error("Board cancel lapsed reservation HTTP " + canceled.status);
				if (t.holder === labels.holder) this.saveToken(profile, t.id, undefined);
			}
			const r = await this.api("POST", "/tasks", profile, {
				channel, text: ("reserve " + path + (reason ? "\n\n" + reason : "")).slice(0, 10000), labels, claim: true, lease,
			});
			if (r.status !== 201 || !r.body?.claim) throw new Error("Board reserve HTTP " + r.status);
			const id = String(r.body.task.id ?? r.body.task.message?.id);
			const tok: Token = { epoch: r.body.claim.epoch, token: r.body.claim.token };
			this.saveToken(profile, id, tok);
			const mine: Hold = { id, path, holder, exclusive: true, until: Date.parse(r.body.claim.until) };
			const after = this.conflictsFor(await this.listOpenChannel(channel), holder, path);
			const beaten = after.filter((h) => BigInt(h.id) < BigInt(id));
			if (beaten.length) {
				await this.api("POST", "/tasks/" + id + "/complete", profile, { ...tok, result: "lost race" });
				this.saveToken(profile, id, undefined);
				refused.push(...beaten);
				continue;
			}
			granted.push(mine);
		}
		return { granted, conflicts: refused };
	}

	/** Extend leases of the holder's open holds (all, or those whose glob overlaps `paths`). */
	async renew(project: string, holder: string, paths: readonly string[] = [], extendS = 1800): Promise<Hold[]> {
		const profile = boardProfile(holder);
		const tokens = this.readJson<Record<string, Token>>(this.tokensPath(profile), {});
		const lease = Math.min(LEASE_MAX_S, Math.max(LEASE_MIN_S, Math.ceil(extendS)));
		const renewed: Hold[] = [];
		for (const h of await this.listOpen(project)) {
			if (h.holder !== holder) continue;
			if (paths.length && !paths.some((p) => this.overlaps(h.path, p))) continue;
			const tok = tokens[h.id];
			if (!tok) continue;
			const r = await this.api("POST", "/tasks/" + h.id + "/renew", profile, { ...tok, lease });
			if (r.status === 200) renewed.push({ ...h, until: r.body?.until ? Date.parse(r.body.until) : this.now() + lease * 1000 });
		}
		return renewed;
	}

	/** Complete active holds and cancel lapsed tasks for this holder and path scope. */
	async release(project: ReservationProject, holder: string, paths: readonly string[] = []): Promise<number> {
		const channel = await resolveBoardChannel(project);
		const profile = boardProfile(holder);
		const tokens = this.readJson<Record<string, Token>>(this.tokensPath(profile), {});
		let n = 0;
		for (const h of await this.listOpenChannel(channel)) {
			if (h.holder !== holder) continue;
			if (paths.length && !paths.some((p) => this.overlaps(h.path, p))) continue;
			const tok = tokens[h.id];
			if (!tok) continue;
			const r = await this.api("POST", "/tasks/" + h.id + "/complete", profile, { ...tok, result: "released" });
			if (r.status === 200) { this.saveToken(profile, h.id, undefined); n++; }
		}
		const holderLabel = holder.slice(0, LABEL_MAX);
		for await (const t of this.readyTasks(channel, profile, `holder=${holderLabel}`)) {
			if (t.holder !== holderLabel) continue;
			if (paths.length && !paths.some((p) => this.overlaps(t.path, p))) continue;
			const r = await this.api("POST", "/tasks/" + t.id + "/cancel", profile, { reason: "released after lapse" });
			if (r.status === 409 && r.body?.error?.code === "task_finished") continue;
			if (r.status !== 200) throw new Error("Board cancel lapsed reservation HTTP " + r.status);
			this.saveToken(profile, t.id, undefined);
			n++;
		}
		return n;
	}

	/** Seconds since the last-good snapshot of the project channel was written; null when none exists. */
	snapshotAgeS(channel: string): number | null {
		const snap = this.readJson<{ at?: number }>(this.snapshotPath(channel), {});
		return typeof snap.at === "number" ? Math.max(0, Math.round((this.now() - snap.at) / 1000)) : null;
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

	/**
	 * Hook lookup. Board down -> judge from the last-good snapshot (unexpired leases only);
	 * no snapshot -> not covered, so the edit is refused (fail closed).
	 */
	async check(project: ReservationProject, holder: string, path: string): Promise<{ covered: boolean; conflicts: Hold[] }> {
		const channel = await resolveBoardChannel(project);
		let holds: Hold[];
		try {
			holds = await this.listOpenChannel(channel);
		} catch {
			const snap = this.readJson<{ holds?: Hold[] }>(this.snapshotPath(channel), {});
			const nowMs = this.now();
			holds = (snap.holds ?? []).filter((h) => h.until > nowMs);
		}
		const covered = holds.some((h) => h.holder === holder && h.exclusive && reservationPatternCovers(h.path, path));
		return { covered, conflicts: this.conflictsFor(holds, holder, path) };
	}
}

let shared: BoardReservations | undefined;
export function boardLookup(input: { projectKey: string; agentName: string; path: string }): Promise<{ covered: boolean; conflicts: readonly unknown[] }> {
	shared ??= new BoardReservations();
	return shared.check(input.projectKey, input.agentName, input.path);
}

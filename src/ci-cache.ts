import { readFileSync } from "node:fs";
import { watch, type FSWatcher } from "node:fs";
import { ensureStateRootDir } from "./state-root.ts";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { basename, dirname } from "node:path";
import { run, runSync } from "./kitlib/run.ts";
/**
 * ci-cache.ts — one shared CI poller and its cache (GH2).
 *
 * The fleet burned 5000 core API requests/hour with every agent running its
 * own `gh run watch`. One launchd job (`ci-poller`, 60s) polls tracked repos
 * with ETag/If-None-Match (a 304 costs no core quota), honours Retry-After
 * and x-ratelimit-reset (sleep until reset, no further requests), and writes
 * a cache file with content fetched_at and freshness last_checked_at per repo. `omp-kit ci status`
 * reads only the cache, never GitHub; rows older than STALE_AFTER_MS are UNAVAILABLE.
 */

export interface CiRunRow {
	id: number;
	name: string;
	branch: string;
	sha: string;
	status: string;
	conclusion: string | null;
	created_at: string;
	updated_at: string;
	/** Last time this row was really fetched (304 keeps the old value). */
	fetched_at: string;
	/** "poll" for a 200 row, "cache" for a 304-kept row, "seed" for fixtures. */
	source: string;
	stale?: boolean;
}

export interface CiRepoTarget {
	name: string;
	path: string | null;
	tracking_status: "TRACKED" | "UNTRACKED";
	tracking_reason?: string;
	/** The origin probe itself failed: this is a failed observation, not a fact about the repo. */
	probe_failed?: boolean;
}

export interface CiRepoCache {
	etag: string | null;
	fetched_at: string;
	/** Last successful cache validation; 304 updates this without refetching run content. */
	last_checked_at?: string | null;
	/** The checkout this row came from. A tracked row is keyed owner/name, but a target whose
	 * origin probe failed is named by its path, so the path is the only link back to it. */
	path?: string;
	/** Every checkout seen for this repo: two checkouts must both stay findable by path. */
	paths?: string[];
	/** This row is a failed origin observation, never an UNTRACKED verdict. */
	probe_failed?: boolean;
	source: string;
	backoff_until_ms: number | null;
	backoff_reason?: string | null;
	tracking_status?: "TRACKED" | "UNTRACKED";
	tracking_reason?: string;
	runs: CiRunRow[];
}

export interface CiCacheFile {
	version: 1;
	repos: Record<string, CiRepoCache>;
}

export const CI_POLLER_INTERVAL_S = 60;
export const STALE_AFTER_MS = 180_000;
export const CACHE_NAME = "ci-runs.json";

function githubRepo(remote: string): string | null {
	const trimmed = remote.trim();
	const value = trimmed.endsWith(".git") ? trimmed.slice(0, -4) : trimmed;
	const marker = "github.com";
	const at = value.toLowerCase().indexOf(marker);
	if (at < 0) return null;
	const before = value.slice(0, at);
	const preceding = before[before.length - 1];
	if (preceding !== "/" && preceding !== "@" && preceding !== ":") return null;
	let suffix = value.slice(at + marker.length);
	while (suffix.startsWith("/") || suffix.startsWith(":") || suffix.startsWith(" ")) suffix = suffix.slice(1);
	const parts = suffix.split("/").filter(Boolean);
	return parts.length === 2 && parts.every(part => part !== "." && part !== ".." && !part.includes(" ")) ? `${parts[0]}/${parts[1]}` : null;
}

function fleetConfigPath(env: NodeJS.ProcessEnv): string {
	const home = env.HOME ?? homedir();
	return env.OMP_KIT_FLEET_WATCH_CONFIG ?? join(home, ".config", "omp-kit", "fleet-watch.json");
}

export type GitProbe = (args: string[], options: { encoding: "utf8"; timeout: number }) => { status: number | null; stdout: string };

const defaultGitProbe: GitProbe = (args, options) => {
	// Kitlib owns every spawn (KITLIB1): runSync gives the git probe its deadline and capture bound.
	const result = runSync(["git", ...args], { deadline_s: Math.max(1, Math.ceil(options.timeout / 1000)) });
	return { status: result.rc, stdout: new TextDecoder().decode(result.stdout) };
};

export interface OriginProbe {
	url: string;
	/** True when no attempt produced an answer, so `url` is not evidence of absence. */
	failed: boolean;
	status: number | null;
}

/**
 * Read origin's URL without conflating "this repository has no origin remote" with "the probe
 * did not answer". `git config --get` exits 1 for a missing key - a clean negative - and 0 when it
 * finds one. Any other status, or a null status from a timeout or a signal, means the observation
 * failed; treating that as an absent remote silently drops a tracked repository out of CI.
 */
export function probeOriginRemote(path: string, probe: GitProbe = defaultGitProbe, attempts = 3): OriginProbe {
	let status: number | null = null;
	let stdout = "";
	for (let attempt = 0; attempt < Math.max(1, attempts); attempt += 1) {
		const run = probe(["-C", path, "config", "--get", "remote.origin.url"], { encoding: "utf8", timeout: 5000 });
		status = run.status;
		stdout = run.stdout;
		if (status === 0 || status === 1) return { url: status === 0 ? stdout.trim() : "", failed: false, status };
	}
	return { url: "", failed: true, status };
}

/** Discover fleet repos without invoking gh; the GitHub API is polled only by the shared poller. */
export function defaultTrackedRepos(env: NodeJS.ProcessEnv = process.env): (string | CiRepoTarget)[] {
	const override = env.OMP_KIT_CI_REPOS;
	if (override !== undefined && override !== "") {
		return override.split(",").map(name => name.trim()).filter(Boolean);
	}
	let config: unknown;
	try { config = JSON.parse(readFileSync(fleetConfigPath(env), "utf8")); } catch { return []; }
	if (config === null || typeof config !== "object") return [];
	const record = config as Record<string, unknown>;
	const targets: CiRepoTarget[] = [];
	const seen = new Set<string>();
	for (const key of ["sessions", "herdr"] as const) {
		const rows = record[key];
		if (!Array.isArray(rows)) continue;
		for (const row of rows) {
			if (row === null || typeof row !== "object") continue;
			const path = (row as Record<string, unknown>).repo;
			if (typeof path !== "string" || !isAbsolute(path) || seen.has(path)) continue;
			seen.add(path);
			const remote = probeOriginRemote(path);
			const name = githubRepo(remote.url);
			if (name !== null) targets.push({ name, path, tracking_status: "TRACKED" });
			else if (remote.failed) targets.push({ name: path, path, tracking_status: "UNTRACKED", probe_failed: true,
				tracking_reason: `origin remote probe failed (git exit ${remote.status === null ? "signal or timeout" : remote.status})` });
			else targets.push({ name: path, path, tracking_status: "UNTRACKED",
				tracking_reason: remote.url === "" ? "origin remote unavailable" : "origin is not a GitHub repository" });
		}
	}
	return targets;
}

export function ciApiBase(): string {
	const override = process.env.OMP_KIT_GITHUB_API;
	if (override !== undefined && override !== "") return override.replace(/\/$/, "");
	return "https://api.github.com";
}

export async function ciToken(): Promise<string | null> {
	for (const key of ["GITHUB_TOKEN", "GH_TOKEN"]) {
		const value = process.env[key];
		if (value !== undefined && value !== "") return value;
	}
	try {
		const gh = Bun.which("gh", { PATH: process.env.PATH ?? "" });
		if (gh === null) return null;
		const credential = await run([gh, "auth", "token"], {
			deadline_s: 5, max_output_bytes: 4096, env: Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
		});
		if (credential.rc === 0 && !credential.truncated && !credential.timed_out) {
			const token = new TextDecoder().decode(credential.stdout).trim();
			if (token !== "") return token;
		}
	} catch { /* Missing gh or unavailable credentials: never expose command output. */ }
	return null;
}

export interface CiFetchResponse {
	status: number;
	headers: Record<string, string>;
	json: () => Promise<unknown>;
}

export interface CiPollDeps {
	fetch: (url: string, headers: Record<string, string>) => Promise<CiFetchResponse>;
	nowMs?: number;
}

export interface CiPollResult {
	requestsMade: number;
	backoffUntilMs: number | null;
	repos: Record<string, { status: string; runs: number }>;
}

interface ApiRun {
	id: number;
	name: string;
	head_branch: string;
	head_sha: string;
	status: string;
	conclusion: string | null;
	created_at: string;
	updated_at: string;
}

function header(headers: Record<string, string>, name: string): string | null {
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === name) return value;
	}
	return null;
}

function preservedLastCheckedAt(previous: CiRepoCache | undefined): string | null {
	if (previous === undefined) return null;
	return previous.last_checked_at === undefined ? previous.fetched_at : previous.last_checked_at;
}

export function readCacheFile(path: string): CiCacheFile | null {
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as CiCacheFile;
		if (parsed === null || typeof parsed !== "object" || parsed.version !== 1 || parsed.repos === null || typeof parsed.repos !== "object") return null;
		return parsed;
	} catch {
		return null;
	}
}

export async function pollRepos(deps: CiPollDeps, cache: CiCacheFile, repos: readonly (string | CiRepoTarget)[]): Promise<CiPollResult> {
	const nowMs = deps.nowMs ?? Date.now();
	const nowIso = new Date(nowMs).toISOString();
	const token = await ciToken();
	const base = ciApiBase();
	const result: CiPollResult = { requestsMade: 0, backoffUntilMs: null, repos: {} };
	// Every row written for a target that has a checkout gets that path before this returns, so a
	// later pass whose probe fails can find the row by path: a failed-probe target is named by its
	// path while a tracked row is keyed owner/name. Each branch below builds its own row object, so
	// stamping here rather than in the loop is what makes it impossible for a branch to forget.
	const finishPass = (): CiPollResult => {
		for (const input of repos) {
			if (typeof input === "string" || input.path === null) continue;
			const row = cache.repos[input.name];
			if (row !== undefined) {
				// Record every checkout of the repo without flipping the stored path: two checkouts
				// must both stay findable by path when a later probe fails (FoggyValley verifier).
				const paths = Array.from(new Set([...(row.paths ?? []), ...(row.path === undefined ? [] : [row.path]), input.path]));
				row.paths = paths;
				if (row.path === undefined) row.path = paths[0];
			}
			// A repo that resolves is not untracked. Drop the path-keyed verdict an earlier failed
			// probe wrote, or ci status keeps showing the path as UNTRACKED next to the tracked row -
			// which is the reported symptom (8 of 16 repos shown as untracked while they resolve).
			if (input.tracking_status === "TRACKED" && cache.repos[input.path] !== undefined
				&& (cache.repos[input.path].tracking_status === "UNTRACKED" || cache.repos[input.path].probe_failed === true)) {
				delete cache.repos[input.path];
			}
		}
		return result;
	};
	for (const input of repos) {
		const target: CiRepoTarget = typeof input === "string" ? { name: input, path: null, tracking_status: "TRACKED" } : input;
		const repo = target.name;
		if (target.tracking_status === "UNTRACKED") {
			// A probe that failed is a failed observation, not a fact about the repository. Keep the
			// last known rows under the key they already have and report UNAVAILABLE for this cycle,
			// rather than writing an untracked verdict that readStatus would serve as current truth.
			// A probe that failed is named by its path, but a tracked row is keyed owner/name, so the
			// previous row is found by path - without that this guard never fires on the real path,
			// which a non-author verifier measured on 2fbea3a0a1.
			const priorKey = target.probe_failed === true && target.path !== null
				? Object.entries(cache.repos).find(([, row]) => (row.path === target.path
					|| (row.paths ?? []).includes(target.path as string)) && row.tracking_status !== "UNTRACKED")?.[0]
				: undefined;
			const tracked = priorKey === undefined ? undefined : cache.repos[priorKey];
			if (tracked !== undefined) {
				// Keep the row's recorded path stable: a failed probe for a second checkout must not
				// flip the tracked row's path (non-author review of 7bbe69a5ad measured that flip).
				cache.repos[priorKey as string] = { ...tracked,
					...(tracked.path === undefined && target.path !== null ? { path: target.path } : {}),
					last_checked_at: preservedLastCheckedAt(tracked),
					source: `error:${target.tracking_reason ?? "origin remote probe failed"}` };
				result.repos[priorKey as string] = { status: "UNAVAILABLE", runs: tracked.runs.length };
				continue;
			}
			if (target.probe_failed === true) {
				// A failed probe with no tracked row to hold (cold cache, or a legacy row that has no
				// path) is an UNKNOWN observation: never write an UNTRACKED verdict for it. A
				// probe_failed row reads as UNAVAILABLE in readStatus.
				cache.repos[repo] = { etag: null, fetched_at: nowIso, last_checked_at: nowIso,
					source: `error:${target.tracking_reason ?? "origin remote probe failed"}`,
					backoff_until_ms: null, backoff_reason: null, runs: [], probe_failed: true,
					tracking_reason: target.tracking_reason,
					...(target.path === null ? {} : { path: target.path }) };
				result.repos[repo] = { status: "UNAVAILABLE", runs: 0 };
				continue;
			}
			cache.repos[repo] = { etag: null, fetched_at: nowIso, last_checked_at: nowIso,
				source: "untracked", backoff_until_ms: null, backoff_reason: null,
				tracking_status: "UNTRACKED", tracking_reason: target.tracking_reason, runs: [],
				...(target.path === null ? {} : { path: target.path }) };
			result.repos[repo] = { status: "UNTRACKED", runs: 0 };
			continue;
		}
		const previous = cache.repos[repo];
		if (token === null) {
			cache.repos[repo] = { etag: previous?.etag ?? null, fetched_at: previous?.fetched_at ?? nowIso,
				last_checked_at: preservedLastCheckedAt(previous),
				source: "error:missing GitHub credential; run gh auth login or set GH_TOKEN",
				backoff_until_ms: null, backoff_reason: null, runs: previous?.runs ?? [] };
			result.repos[repo] = { status: "UNAVAILABLE", runs: cache.repos[repo].runs.length };
			continue;
		}
		if (previous?.backoff_until_ms !== null && previous?.backoff_until_ms !== undefined && previous.backoff_until_ms > nowMs) {
			result.repos[repo] = { status: "BACKOFF", runs: previous.runs.length };
			result.backoffUntilMs = Math.max(result.backoffUntilMs ?? 0, previous.backoff_until_ms);
			continue;
		}
		const headers: Record<string, string> = { Accept: "application/vnd.github+json" };
		if (token !== null) headers.Authorization = `Bearer ${token}`;
		if (previous?.etag) headers["If-None-Match"] = previous.etag;
		let response: CiFetchResponse;
		try {
			response = await deps.fetch(`${base}/repos/${repo}/actions/runs?per_page=10&branch=main`, headers);
		} catch (error) {
			cache.repos[repo] = { etag: previous?.etag ?? null, fetched_at: previous?.fetched_at ?? nowIso,
				last_checked_at: preservedLastCheckedAt(previous),
				source: `error:${(error instanceof Error ? error.message : String(error)).replaceAll(token, "[REDACTED]")}`, backoff_until_ms: null, backoff_reason: null, runs: previous?.runs ?? [] };
			result.repos[repo] = { status: "ERROR", runs: cache.repos[repo].runs.length };
			continue;
		}
		result.requestsMade += 1;
		if (response.status === 304) {
			cache.repos[repo] = { etag: previous?.etag ?? null, fetched_at: previous?.fetched_at ?? nowIso,
				last_checked_at: nowIso, source: "poll:304", backoff_until_ms: null, backoff_reason: null,
				runs: (previous?.runs ?? []).map(row => ({ ...row, source: "cache" })) };
			result.repos[repo] = { status: "NOT_MODIFIED", runs: cache.repos[repo].runs.length };
			continue;
		}
		if (response.status === 403 || response.status === 429) {
			const retryAfter = header(response.headers, "retry-after");
			const reset = header(response.headers, "x-ratelimit-reset");
			const rateLimitRemaining = header(response.headers, "x-ratelimit-remaining");
			let until = nowMs + 60_000;
			if (retryAfter !== null && /^\d+$/.test(retryAfter.trim())) until = nowMs + Number(retryAfter.trim()) * 1000;
			else if (reset !== null && /^\d+$/.test(reset.trim())) until = Number(reset.trim()) * 1000;
			const backoffReason = response.status === 429 || rateLimitRemaining?.trim() === "0" ? "RATE_LIMIT" : "HTTP_403";
			cache.repos[repo] = { etag: previous?.etag ?? null, fetched_at: previous?.fetched_at ?? nowIso,
				last_checked_at: preservedLastCheckedAt(previous),
				source: `backoff:${response.status}`, backoff_until_ms: until, backoff_reason: backoffReason, runs: previous?.runs ?? [] };
			result.repos[repo] = { status: "BACKOFF", runs: cache.repos[repo].runs.length };
			result.backoffUntilMs = Math.max(result.backoffUntilMs ?? 0, until);
			return finishPass();
		}
		if (response.status !== 200) {
			cache.repos[repo] = { etag: previous?.etag ?? null, fetched_at: previous?.fetched_at ?? nowIso,
				last_checked_at: preservedLastCheckedAt(previous),
				source: `error:http-${response.status}`, backoff_until_ms: null, backoff_reason: null, runs: previous?.runs ?? [],
				...(target.path === null ? {} : { path: target.path }) };
			result.repos[repo] = { status: "ERROR", runs: cache.repos[repo].runs.length };
			continue;
		}
		const body = await response.json() as { workflow_runs?: ApiRun[] };
		const etag = header(response.headers, "etag");
		cache.repos[repo] = { etag, fetched_at: nowIso, last_checked_at: nowIso, source: "poll:200",
			backoff_until_ms: null, backoff_reason: null,
			runs: (body.workflow_runs ?? []).map(run => ({ id: run.id, name: run.name, branch: run.head_branch,
				sha: run.head_sha, status: run.status, conclusion: run.conclusion, created_at: run.created_at,
				updated_at: run.updated_at, fetched_at: nowIso, source: "poll" })) };
		result.repos[repo] = { status: "OK", runs: cache.repos[repo].runs.length };
	}
	return finishPass();
}
export interface CiStatusData {
	overall: string;
	stale_after_ms: number;
	repos: Record<string, {
		fetched_at: string;
		last_checked_at: string | null;
		source: string;
		status: "OK" | "UNAVAILABLE" | "UNTRACKED";
		stale: boolean;
		age_ms: number | null;
		poller_state: "UNKNOWN" | "BACKOFF" | "ERROR";
		backoff_reason: string | null;
		backoff_until_ms: number | null;
		tracking_reason?: string;
		runs: CiRunRow[];
	}>;
}

export function readStatus(cache: CiCacheFile | null, nowMs: number): CiStatusData {
	if (cache === null) return { overall: "NO_CACHE", stale_after_ms: STALE_AFTER_MS, repos: {} };
	const repos: CiStatusData["repos"] = {};
	for (const [name, entry] of Object.entries(cache.repos)) {
		const lastCheckedAt = entry.last_checked_at === undefined ? entry.fetched_at : entry.last_checked_at;
		const checkedAtMs = lastCheckedAt === null ? Number.NaN : Date.parse(lastCheckedAt);
		const ageMs = Number.isFinite(checkedAtMs) ? nowMs - checkedAtMs : null;
		const stale = ageMs === null || ageMs < 0 || ageMs > STALE_AFTER_MS;
		const activeBackoff = entry.backoff_until_ms !== null && entry.backoff_until_ms > nowMs;
		const pollerState = activeBackoff ? "BACKOFF" : entry.source.startsWith("error:") ? "ERROR" : "UNKNOWN";
		const unavailable = stale || entry.source.startsWith("error:") || entry.source.startsWith("backoff:");
		const untracked = entry.tracking_status === "UNTRACKED" && entry.probe_failed !== true;
		repos[name] = {
			fetched_at: entry.fetched_at, last_checked_at: lastCheckedAt, source: entry.source,
			status: untracked ? "UNTRACKED" : unavailable ? "UNAVAILABLE" : "OK", stale, age_ms: ageMs, poller_state: pollerState,
			...(entry.tracking_reason === undefined ? {} : { tracking_reason: entry.tracking_reason }),
			backoff_reason: entry.backoff_reason ?? (activeBackoff ? "UNKNOWN" : null),
			backoff_until_ms: entry.backoff_until_ms,
			runs: entry.runs.map(row => ({ ...row, stale })),
		};
	}
	const overall = Object.values(repos).some(repo => repo.status === "UNAVAILABLE") ? "UNAVAILABLE" : "OK";
	return { overall, stale_after_ms: STALE_AFTER_MS, repos };
}

export interface CiWaitOptions {
	repo: string;
	sha: string;
	workflow: string;
	sinceMs: number;
	timeoutMs: number;
}

export interface CiWaitData {
	overall: "PASS" | "FAIL" | "UNAVAILABLE";
	repo: string;
	sha: string;
	workflow: string;
	cache_age_ms: number | null;
	last_row: CiRunRow | null;
}

/** Directory watching survives atomic rename; timers only cover startup settling and the deadline. */
export function waitForCi(path: string, options: CiWaitOptions): Promise<CiWaitData> {
	const { promise, resolve } = Promise.withResolvers<CiWaitData>();
		let lastRow: CiRunRow | null = null;
		let checkedAt: string | null = null;
		let settled = false;
		let watcher: FSWatcher | undefined;
		let deadline: NodeJS.Timeout | undefined;
		let startupSettle: NodeJS.Timeout | undefined;
		const finish = (overall: CiWaitData["overall"]) => {
			if (settled) return;
			settled = true;
			watcher?.close();
			clearTimeout(deadline);
			clearTimeout(startupSettle);
			const stamp = checkedAt === null ? Number.NaN : Date.parse(checkedAt);
			resolve({ overall, repo: options.repo, sha: options.sha, workflow: options.workflow,
				cache_age_ms: Number.isFinite(stamp) ? Date.now() - stamp : null, last_row: lastRow });
		};
		const read = () => {
			const entry = readCacheFile(path)?.repos[options.repo];
			if (entry === undefined) return;
			checkedAt = entry.last_checked_at === undefined ? entry.fetched_at : entry.last_checked_at;
			const rows = entry.runs.filter(row => row.sha.toLowerCase().startsWith(options.sha.toLowerCase()) && row.name === options.workflow);
			const row = rows.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))[0];
			if (row === undefined) return;
			lastRow = row;
			if (row.status === "completed" && Date.parse(row.updated_at) >= options.sinceMs)
				finish(row.conclusion === "success" ? "PASS" : "FAIL");
		};
		try {
			// STATEUMASK1: a cache; missing dirs are born 0700, an existing one is used as it is.
			ensureStateRootDir(dirname(path), { keepExisting: true });
			watcher = watch(dirname(path), (_event, filename) => {
				if (filename === null || filename.toString() === basename(path)) read();
			});
			watcher.on("error", () => { watcher?.close(); });
			// macOS fs.watch may return before its stream is live and lose the first rename.
			// One startup reconciliation closes that race; never rearm it as polling.
			startupSettle = setTimeout(read, 1000); // product-deadline: one-second watcher startup reconciliation, not a polling interval
		} catch {
			// A missing/unwatchable state root is reported at the same deadline.
		}
		deadline = setTimeout(() => finish("UNAVAILABLE"), options.timeoutMs);
		read();
	return promise;
}

/**
 * QUALRECONCILE1 (ompkit-fzt5w): the ci-poller notices a tracked main commit with
 * green hosted CI and no stored verdict, wakes the existing release-verdict
 * reconciler once, and reports the durable request and stored verdict it sees.
 * The reconciler owns the request queue, worker lock, suite lease and verdict
 * store; this module adds no second controller or store.
 */
import { Database } from "bun:sqlite";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { CACHE_NAME, defaultTrackedRepos, readCacheFile, type CiRepoTarget } from "./ci-cache.ts";
import { runSync } from "./kitlib/run.ts";
import type { ReleaseQualificationStart } from "./land.ts";
import { DEFAULT_RELEASE_REPO } from "./plugin-release.ts";

export type ReleaseReconcileStatus =
	| "NOT_ENROLLED"
	| "AMBIGUOUS"
	| "OPTED_OUT"
	| "WAITING_FOR_CI"
	| "REQUESTED"
	| "SETTLED"
	| "REFUSED"
	| "UNAVAILABLE";

export interface ReleaseReconcileRequest {
	sha: string;
	done: boolean;
	overdue: boolean;
	reason: string | null;
}

export interface ReleaseReconcileResult {
	status: ReleaseReconcileStatus;
	repo?: string;
	sha?: string;
	start?: ReleaseQualificationStart;
	request?: ReleaseReconcileRequest;
	verdict?: unknown;
	error?: string;
}

export type ReleaseReconcileRun = (
	argv: string[],
	options: { deadline_s: number; max_output_bytes: number },
) => Promise<{ rc: number; stdout: Uint8Array; stderr: Uint8Array }>;

export interface ReleaseReconcileDeps {
	home: string;
	env?: NodeJS.ProcessEnv;
	run: ReleaseReconcileRun;
}

function enrolledRepo(targets: readonly (string | CiRepoTarget)[]): { repo: string; name: string } | "NOT_ENROLLED" | "AMBIGUOUS" {
	const repos = new Map<string, string>();
	for (const target of targets) {
		if (typeof target === "string" || target.tracking_status !== "TRACKED" || !target.path) continue;
		if (target.name.toLowerCase() !== DEFAULT_RELEASE_REPO.toLowerCase()) continue;
		try {
			const repo = realpathSync(target.path);
			if (existsSync(repo)) repos.set(repo, target.name);
		} catch { /* an unreadable checkout is not an enrolled target */ }
	}
	if (repos.size === 0) return "NOT_ENROLLED";
	if (repos.size > 1) return "AMBIGUOUS";
	const [[repo, name]] = [...repos.entries()];
	return { repo: repo!, name: name! };
}

function newestGreenMain(entry: { runs?: readonly { branch: string; sha: string; status: string; conclusion: string | null; updated_at: string }[] } | undefined): string | null {
	const runs = (entry?.runs ?? [])
		.filter((row) => row.branch === "main")
		.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
	const newest = runs[0];
	if (newest === undefined || newest.status !== "completed" || newest.conclusion !== "success") return null;
	return newest.sha;
}

function requestState(repo: string, sha: string): ReleaseReconcileRequest | null {
	const gitDir = runSync(["git", "-C", repo, "rev-parse", "--path-format=absolute", "--git-common-dir"],
		{ deadline_s: 5, max_output_bytes: 4096 });
	if (gitDir.rc !== 0) return null;
	const dbPath = join(new TextDecoder().decode(gitDir.stdout).trim(), "omp-kit", "release-qualification", "requests-v1.sqlite3");
	if (!existsSync(dbPath)) return null;
	try {
		const db = new Database(dbPath, { readonly: true });
		try {
			const row = db.query("SELECT sha, done, overdue, reason FROM requests WHERE sha=? ORDER BY id DESC LIMIT 1")
				.get(sha) as { sha: string; done: number; overdue: number; reason: string | null } | null;
			if (row === null) return null;
			return { sha: row.sha, done: row.done === 1, overdue: row.overdue === 1,
				reason: typeof row.reason === "string" ? row.reason : null };
		} finally {
			db.close();
		}
	} catch {
		return null;
	}
}

async function storedVerdict(repo: string, sha: string, run: ReleaseReconcileRun): Promise<unknown | null> {
	const producer = join(repo, "scripts", "release-verdict.sh");
	if (!existsSync(producer)) return null;
	const result = await run(["sh", producer, "--commit", sha, "--no-fetch", "--readback"],
		{ deadline_s: 30, max_output_bytes: 65536 });
	if (result.rc !== 0) return null;
	const lines = new TextDecoder().decode(result.stdout).trim().split("\n");
	const last = lines[lines.length - 1];
	if (!last) return null;
	try {
		const parsed = JSON.parse(last) as unknown;
		if (parsed === null || typeof parsed !== "object" || !("result" in parsed)) return null;
		return parsed;
	} catch {
		return null;
	}
}

export async function reconcileReleaseQualification(deps: ReleaseReconcileDeps): Promise<ReleaseReconcileResult> {
	const env = deps.env ?? process.env;
	let targets: (string | CiRepoTarget)[];
	try {
		targets = defaultTrackedRepos(env);
	} catch (error) {
		return { status: "UNAVAILABLE", error: error instanceof Error ? error.message : String(error) };
	}
	const enrollment = enrolledRepo(targets);
	if (enrollment === "NOT_ENROLLED" || enrollment === "AMBIGUOUS") return { status: enrollment };
	const { repo, name } = enrollment;
	if (env.OMP_KIT_RELEASE_VERDICT === "0") return { status: "OPTED_OUT", repo };
	const stateDir = env.XDG_STATE_HOME ?? join(deps.home, ".local", "state");
	const cache = readCacheFile(join(stateDir, "omp-kit", CACHE_NAME));
	const sha = newestGreenMain(cache?.repos[name]);
	if (sha === null) return { status: "WAITING_FOR_CI", repo: repo };
	try {
		const current = requestState(repo, sha);
		if (current?.done && current.reason === null) {
			const verdict = await storedVerdict(repo, sha, deps.run);
			if (verdict !== null) return { status: "SETTLED", repo, sha, request: current, verdict };
		}
		const { scheduleReleaseQualification } = await import("./land.ts");
		const start = scheduleReleaseQualification(repo, "--reconcile", env);
		const request = requestState(repo, sha);
		if (request?.reason) return { status: "REFUSED", repo, sha, start, request };
		if (start !== "SCHEDULED") {
			return { status: start === "OPTED_OUT" ? "OPTED_OUT" : "UNAVAILABLE", repo, sha, start,
				...(request ? { request } : {}) };
		}
		if (request?.done && request.reason === null) {
			const verdict = await storedVerdict(repo, sha, deps.run);
			if (verdict !== null) return { status: "SETTLED", repo, sha, start, request, verdict };
		}
		return { status: "REQUESTED", repo, sha, start, ...(request ? { request } : {}) };
	} catch (error) {
		return { status: "UNAVAILABLE", repo, sha, error: error instanceof Error ? error.message : String(error) };
	}
}

/** CIBILL1 (b) (ompkit-mwkmh, J-2026-12-12-07): `omp-kit ci cost` — read-only billed-minutes probe.
 *
 * It answers one question before a bill arrives: how much of the included GitHub Actions compute has this
 * month's private-repository CI already spent, and where. Minutes are counted the way GitHub bills them —
 * each job rounded UP to a whole minute — from `repos/{r}/actions/runs` for the month and each run's
 * `jobs`, and priced from the one rate table the runner gate also reads (`RUNNER_RATE_USD_PER_MIN`), so the
 * gate and the alarm cannot disagree.
 *
 * READ-ONLY BY CONSTRUCTION. Every request is a GET. Nothing here can change billing, budgets or a spending
 * limit: the money hard stop stays an operator decision in the GitHub account.
 *
 * HONEST BUCKETS. A label outside the standard table (a larger runner, a self-hosted one) is not priced from
 * a guess: its minutes are counted and named in `unpriced`, and the verdict says so. A repository whose
 * visibility cannot be read is `unavailable`, never "free". A public repository's standard-runner minutes are
 * zero-cost, which is the fact that makes an omp-kit PR free. */
import { runSync as kitlibRunSync } from "./kitlib/run.ts";
import { RUNNER_RATE_USD_PER_MIN, classifyRunnerLabel, repoVisibility, type Visibility } from "./runner-policy.ts";

export interface GhCall { rc: number | null; stdout: string }

/** The `gh` seam: `OMP_KIT_GH` names the binary, exactly as `src/pr.ts` scopes it, so a test never reaches GitHub. */
export function ghApi(args: readonly string[], deadlineS = 30): GhCall {
	try {
		const run = kitlibRunSync([process.env.OMP_KIT_GH ?? "gh", "api", ...args], { deadline_s: deadlineS, max_output_bytes: 8 * 1024 * 1024, env: inheritedEnv() });
		return { rc: run.rc, stdout: new TextDecoder().decode(run.stdout) };
	} catch {
		return { rc: null, stdout: "" };
	}
}

function inheritedEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (typeof value === "string") env[key] = value;
	return env;
}

export interface JobRow { labels: string[]; minutes: number; conclusion: string | null }

export interface RepoCost {
	repo: string;
	visibility: Visibility;
	minutes: Record<"linux" | "macos" | "windows", number>;
	usd: number;
	jobs: number;
	runs: number;
	/** Labels the standard table does not price; their minutes are counted but not summed into `usd`. */
	unpriced: string[];
	detail: string;
}

export interface CiCostData {
	overall: "OK" | "WARN" | "UNAVAILABLE";
	month: string;
	included_usd: number;
	threshold_pct: number;
	spent_usd: number;
	pct_of_included: number | null;
	repos: RepoCost[];
}

export const DEFAULT_INCLUDED_USD = 12;
export const WARN_PCT = 80;

/** The first instant of the month containing `nowMs`, in UTC, as GitHub's `created` filter wants it. */
export function monthStart(nowMs: number): string {
	const at = new Date(nowMs);
	return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)).toISOString().slice(0, 10);
}

/** Billed minutes for one job: GitHub rounds each job up to a whole minute. A job still running has no
 * final duration and is left out of the sum rather than guessed. */
export function billedMinutes(startedAt: unknown, completedAt: unknown): number | null {
	if (typeof startedAt !== "string" || typeof completedAt !== "string") return null;
	const start = Date.parse(startedAt);
	const end = Date.parse(completedAt);
	if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
	return Math.ceil((end - start) / 60_000);
}

function strings(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** One job's labels as GitHub reports them: `labels[]` when present, else the run's single `label`. */
function jobLabels(row: Record<string, unknown>): string[] {
	const labels = strings(row.labels);
	if (labels.length > 0) return labels;
	const single = row.label;
	return typeof single === "string" && single !== "" ? [single] : [];
}

/** Read one page of a paginated `gh api` list; `null` when the call or the JSON failed. */
function page(gh: (args: readonly string[]) => GhCall, path: string): unknown[] | null {
	const call = gh([path]);
	if (call.rc !== 0) return null;
	try {
		const parsed: unknown = JSON.parse(call.stdout);
		return Array.isArray(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

/** Price one repository's month. `pending` carries the human reason a reading could not complete. */
export function priceRepo(
	gh: (args: readonly string[]) => GhCall,
	repo: string,
	start: string,
	readVisibility: (repo: string) => { visibility: Visibility; why: string },
): RepoCost {
	const read = readVisibility(repo);
	const minutes = { linux: 0, macos: 0, windows: 0 };
	const unpriced: string[] = [];
	let jobs = 0;
	let runs = 0;
	let pending = "";
	for (let p = 1; p <= 20 && pending === ""; p++) {
		const listed = page(gh, `repos/${repo}/actions/runs?created=%3E%3D${start}&per_page=100&page=${String(p)}`);
		if (listed === null) { pending = `the runs list for ${repo} could not be read`; break; }
		const batch = listed.map((row) => (typeof row === "object" && row !== null ? row as Record<string, unknown> : {})).filter((row) => typeof row.id === "number");
		for (const run of batch) {
			runs++;
			const runJobs = page(gh, `repos/${repo}/actions/runs/${String(run.id)}/jobs?per_page=100`);
			if (runJobs === null) { pending = `the jobs of run ${String(run.id)} in ${repo} could not be read`; break; }
			for (const raw of runJobs) {
				const row = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : {};
				const count = billedMinutes(row.started_at, row.completed_at);
				if (count === null) continue;
				jobs++;
				const labels = jobLabels(row);
				// A job may name several labels (an `os` plus a version); the runner kind is the first that the
				// standard table knows, and a job with no known label is unpriced rather than silently free.
				const kind = labels.map((label) => classifyRunnerLabel(label)).find((entry) => entry.standard);
				if (kind === undefined || !kind.standard) {
					for (const label of labels.length > 0 ? labels : ["(no label reported)"]) if (!unpriced.includes(label)) unpriced.push(label);
					continue;
				}
				minutes[kind.kind] += count;
			}
		}
		if (batch.length < 100) break;
	}
	const billable = read.visibility === "private";
	const usd = billable
		? minutes.linux * RUNNER_RATE_USD_PER_MIN.linux + minutes.macos * RUNNER_RATE_USD_PER_MIN.macos + minutes.windows * RUNNER_RATE_USD_PER_MIN.windows
		: 0;
	const detail = pending !== "" ? pending
		: billable ? `${String(jobs)} job(s) in ${String(runs)} run(s) priced at the private-repository rates`
			: read.visibility === "public" ? `${String(jobs)} job(s) in ${String(runs)} run(s) on a public repository: standard-runner minutes are free` : read.why;
	return { repo, visibility: read.visibility, minutes, usd: Math.round(usd * 100) / 100, jobs, runs, unpriced, detail };
}

/** The month-to-date verdict over the given repositories. `WARN` at or above the included percentage. */
export function ciCost(
	repos: readonly string[],
	options: { nowMs: number; includedUsd: number; gh: (args: readonly string[]) => GhCall },
): CiCostData {
	const start = monthStart(options.nowMs);
	const month = start.slice(0, 7);
	const readVisibility = (repo: string) => repoVisibility(repo, { gh: (args) => options.gh([...args]) });
	const priced = repos.map((repo) => priceRepo(options.gh, repo, start, readVisibility));
	const spent = Math.round(priced.reduce((sum, entry) => sum + entry.usd, 0) * 100) / 100;
	const unknown = priced.some((entry) => entry.visibility === "unknown");
	const incomplete = priced.some((entry) => entry.detail.includes("could not be read"));
	const pct = options.includedUsd > 0 ? Math.round((spent / options.includedUsd) * 1000) / 10 : null;
	const overall = unknown || incomplete ? "UNAVAILABLE" : pct !== null && pct >= WARN_PCT ? "WARN" : "OK";
	return { overall, month, included_usd: options.includedUsd, threshold_pct: WARN_PCT, spent_usd: spent, pct_of_included: pct, repos: priced };
}
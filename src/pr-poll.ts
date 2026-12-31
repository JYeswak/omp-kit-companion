/** PRPOLL1 (ompkit-pr-poll-xfoo96): one GitHub GraphQL poll per minute covers all open PRs and runs, then wakes author, reviewer and lander once per event. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { runSync } from "./kitlib/run.ts";
import { checksReadyOrNearly, parseReviewMetadata, recordWaitingReview, type WakeCheck } from "./review-wake.ts";

export interface PollRun { id: string; name?: string; headSha: string; status: string; conclusion: string | null; displayTitle?: string }
export interface PollPr {
	number: number; head: string; title?: string; body?: string; url?: string | null;
	author?: string | null; checks?: WakeCheck[];
}
export interface PollSnapshot { prs: PollPr[]; runs: PollRun[] }
export interface PollWake { seat: string; event: string; key: string; text: string; bead: string | null; pr: number; head: string }
export interface PollState { version: 1; wakes: Record<string, { seat: string; event: string; taskId: string | null }> }
export interface PollDeps {
	query: () => Promise<string>;
	createWake: (wake: PollWake) => { ok: boolean; taskId: string | null; error?: string };
	approvals: (bead: string) => { export: string } | null;
	readState: () => PollState;
	writeState: (state: PollState) => void;
	recordReview?: (entry: { pr: PollPr; bead: string; reviewer: string; taskId: string | null }) => void;
	liveSeats?: () => string[];
}
export interface PollResult { requests: number; prs: number; runs: number; wakes: PollWake[]; errors: string[] }
export const PR_POLL_QUERY = `query($owner:String!,$name:String!){
  repository(owner:$owner,name:$name){
    pullRequests(first:100,states:OPEN,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{
      number title url headRefOid body author{login}
      commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{
        __typename ... on CheckRun{name status conclusion} ... on StatusContext{context state}
      }}}}}}
    }}
    workflowRuns(first:100,orderBy:{field:CREATED_AT,direction:DESC}){nodes{
      databaseId name headSha status conclusion displayTitle
    }}
  }
}`;

export function parsePrPollResponse(raw: unknown): PollSnapshot | null {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
	const data = (raw as Record<string, unknown>).data;
	const repository = typeof data === "object" && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>).repository : null;
	if (typeof repository !== "object" || repository === null || Array.isArray(repository)) return null;
	const repo = repository as Record<string, unknown>;
	const prNodes = connectionNodes(repo.pullRequests);
	const runNodes = connectionNodes(repo.workflowRuns);
	if (prNodes === null || runNodes === null) return null;
	const prs: PollPr[] = [];
	for (const node of prNodes) {
		if (typeof node !== "object" || node === null) continue;
		const row = node as Record<string, unknown>;
		if (typeof row.number !== "number" || typeof row.headRefOid !== "string") continue;
		const author = objectOf(row.author);
		const checks: WakeCheck[] = [];
		const commitNodes = connectionNodes(row.commits) ?? [];
		for (const commitNode of commitNodes) {
			const commit = objectOf(objectOf(commitNode)?.commit);
			const rollup = objectOf(commit?.statusCheckRollup);
			const contexts = connectionNodes(rollup?.contexts) ?? [];
			for (const context of contexts) {
				const item = objectOf(context); if (item === null) continue;
				if (item.__typename === "StatusContext") checks.push({ name: typeof item.context === "string" ? item.context : undefined, state: typeof item.state === "string" ? item.state : undefined });
				else checks.push({ name: typeof item.name === "string" ? item.name : undefined, status: typeof item.status === "string" ? item.status : undefined, conclusion: typeof item.conclusion === "string" ? item.conclusion : null });
			}
		}
		prs.push({ number: row.number, head: row.headRefOid, title: typeof row.title === "string" ? row.title : undefined, body: typeof row.body === "string" ? row.body : undefined,
			url: typeof row.url === "string" ? row.url : null, author: typeof author?.login === "string" ? author.login : null, checks });
	}
	const runs: PollRun[] = [];
	for (const node of runNodes) {
		if (typeof node !== "object" || node === null) continue;
		const row = node as Record<string, unknown>;
		if (row.databaseId === undefined || typeof row.headSha !== "string" || typeof row.status !== "string") continue;
		runs.push({ id: String(row.databaseId), name: typeof row.name === "string" ? row.name : undefined, headSha: row.headSha, status: row.status,
			conclusion: typeof row.conclusion === "string" ? row.conclusion : null, displayTitle: typeof row.displayTitle === "string" ? row.displayTitle : undefined });
	}
	return { prs, runs };
}

function objectOf(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function connectionNodes(value: unknown): unknown[] | null {
	const connection = objectOf(value);
	const nodes = connection?.nodes;
	return Array.isArray(nodes) ? nodes : null;
}

function bodyField(body: string | undefined, name: string): string | null {
	const re = new RegExp(`^${name}:\\s*(.+?)\\s*$`, "i");
	for (const line of (body ?? "").split("\n")) {
		const match = re.exec(line.trim());
		if (match?.[1] && match[1].trim() !== "" && match[1].trim().toLowerCase() !== "none recorded") return match[1].trim();
	}
	return null;
}

function landerOf(body: string | undefined): string | null {
	const explicit = bodyField(body, "Lander");
	if (explicit !== null) return explicit;
	const reviewer = bodyField(body, "Reviewer");
	const forMerge = reviewer === null ? null : /([A-Za-z0-9][A-Za-z0-9-]*)\s+for\s+merge/i.exec(reviewer)?.[1];
	if (forMerge) return forMerge;
	return bodyField(body, "Agent");
}

function checksFor(pr: PollPr, runs: readonly PollRun[]): WakeCheck[] {
	if (pr.checks && pr.checks.length > 0) return pr.checks;
	return runs.filter(run => run.headSha === pr.head).map(run => {
		const completed = run.status.toLowerCase() === "completed";
		return { name: run.name, status: completed ? "completed" : "in_progress", conclusion: completed ? run.conclusion : null };
	});
}

function ciEnded(checks: readonly WakeCheck[]): { ok: boolean; state: "success" | "failure" } {
	let failed = false;
	for (const check of checks) {
		const conclusion = String(check.conclusion ?? check.state ?? "").toUpperCase();
		if (conclusion === "" || conclusion === "IN_PROGRESS" || conclusion === "QUEUED" || conclusion === "PENDING" || conclusion === "EXPECTED") return { ok: false, state: "success" };
		if (["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE", "ERROR"].includes(conclusion)) failed = true;
	}
	return { ok: true, state: failed ? "failure" : "success" };
}

function wakeText(event: string, pr: PollPr, bead: string | null, seat: string, extra: string): string {
	return [extra, `Event: ${event}`, `PR: ${pr.number}${pr.url ? ` ${pr.url}` : ""}`, `Bead: ${bead ?? "unknown"}`, `Seat: ${seat}`, `Head: ${pr.head}`].join("\n");
}

export function emptyPollState(): PollState {
	return { version: 1, wakes: {} };
}

export async function pollPrsOnce(deps: PollDeps): Promise<PollResult> {
	const result: PollResult = { requests: 0, prs: 0, runs: 0, wakes: [], errors: [] };
	let body: string;
	try { result.requests += 1; body = await deps.query(); } catch (error) { result.errors.push(`GraphQL poll failed: ${String(error)}`); return result; }
	let parsed: unknown;
	try { parsed = JSON.parse(body); } catch { result.errors.push("GraphQL response is not JSON"); return result; }
	const snapshot = parsePrPollResponse(parsed);
	if (snapshot === null) { result.errors.push("GraphQL response has no repository PR/runs connection"); return result; }
	result.prs = snapshot.prs.length; result.runs = snapshot.runs.length;
	const state = deps.readState();
	let dirty = false;
	const emit = (key: string, wake: PollWake): { ok: boolean; taskId: string | null } => {
		if (state.wakes[key]) return { ok: true, taskId: state.wakes[key]?.taskId ?? null };
		const created = deps.createWake(wake);
		if (!created.ok) { result.errors.push(`${key}: ${created.error ?? "wake refused"}`); return { ok: false, taskId: null }; }
		state.wakes[key] = { seat: wake.seat, event: wake.event, taskId: created.taskId };
		result.wakes.push(wake);
		dirty = true;
		return { ok: true, taskId: created.taskId };
	};
	for (const pr of snapshot.prs) {
		const meta = parseReviewMetadata(pr.body);
		const checks = checksFor(pr, snapshot.runs);
		if (checks.length === 0) continue;
		const ended = ciEnded(checks);
		const author = bodyField(pr.body, "Agent") ?? pr.author ?? null;
		if (ended.ok && author !== null) {
			const event = ended.state === "success" ? "author-ci-success" : "author-ci-failure";
			const key = `author-ci:${pr.number}:${pr.head}:${ended.state}`;
			emit(key, { seat: author, event, key, bead: meta.bead, pr: pr.number, head: pr.head,
				text: wakeText(event, pr, meta.bead, author, `CI ended (${ended.state}) for PR #${pr.number}; inspect and continue the landing path.`) });
		}
		if (meta.bead !== null && meta.reviewer !== null && checksReadyOrNearly(checks)) {
			const lower = meta.reviewer.toLowerCase();
			const key = `review-wake-${pr.number}-${pr.head.slice(0, 12)}-${lower}`;
			const created = emit(key, { seat: meta.reviewer, event: "reviewer-ready", key, bead: meta.bead, pr: pr.number, head: pr.head,
				text: wakeText("reviewer-ready", pr, meta.bead, meta.reviewer, `Review PR #${pr.number} for ${meta.bead} at head ${pr.head}.`) });
			if (created.ok) deps.recordReview?.({ pr, bead: meta.bead, reviewer: meta.reviewer, taskId: created.taskId });
		}
		if (meta.bead !== null && checksReadyOrNearly(checks)) {
			const approval = deps.approvals(meta.bead);
			const lander = landerOf(pr.body);
			if (approval !== null && approval.export === pr.head && lander !== null) {
				const key = `lander-ready:${pr.number}:${pr.head}`;
				emit(key, { seat: lander, event: "lander-ready", key, bead: meta.bead, pr: pr.number, head: pr.head,
					text: wakeText("lander-ready", pr, meta.bead, lander, `Approval and CI are both present for PR #${pr.number}; land ${pr.head} in queue order.`) });
			}
		}
	}
	if (dirty) deps.writeState(state);
	return result;
}

export function prPollStatePath(repo: string, env: Record<string, string | undefined> = process.env): string {
	return env.OMP_KIT_PR_POLL_STATE?.trim() || join(repo, ".git", "omp-kit", "pr-poll.json");
}

export function readPrPollState(repo: string, env: Record<string, string | undefined> = process.env): PollState {
	try {
		const parsed = JSON.parse(readFileSync(prPollStatePath(repo, env), "utf8")) as Partial<PollState>;
		if (parsed.version === 1 && typeof parsed.wakes === "object" && parsed.wakes !== null && !Array.isArray(parsed.wakes)) return parsed as PollState;
	} catch { /* absent state means nothing woken yet */ }
	return emptyPollState();
}

export function writePrPollState(repo: string, state: PollState, env: Record<string, string | undefined> = process.env): void {
	const path = prPollStatePath(repo, env);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`);
}

function gitOrigin(repo: string): { owner: string; name: string } | null {
	const fetched = runSync(["git", "-C", repo, "remote", "get-url", "origin"], { deadline_s: 30, max_output_bytes: 1 << 16 });
	const url = fetched.rc === 0 ? new TextDecoder().decode(fetched.stdout).trim() : "";
	const match = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?$/.exec(url);
	return match?.[1] && match[2] ? { owner: match[1], name: match[2] } : null;
}

function githubToken(env: Record<string, string | undefined>): string | null {
	if (env.GITHUB_TOKEN?.trim()) return env.GITHUB_TOKEN.trim();
	if (env.GH_TOKEN?.trim()) return env.GH_TOKEN.trim();
	const gh = runSync(["gh", "auth", "token"], { deadline_s: 30, max_output_bytes: 1 << 16 });
	return gh.rc === 0 ? new TextDecoder().decode(gh.stdout).trim() || null : null;
}

export function realPrPollDeps(repo: string, env: Record<string, string | undefined> = process.env): PollDeps {
	const origin = gitOrigin(repo);
	const boardBin = env.OMP_KIT_BOARD_CLI?.trim() || "vb";
	const channel = env.OMP_KIT_PR_POLL_CHANNEL?.trim() || env.OMP_KIT_REVIEW_WAKE_CHANNEL?.trim() || "work";
	const run = (argv: string[]) => runSync(argv, { cwd: repo, deadline_s: 60, max_output_bytes: 8 * 1024 * 1024,
		env: { ...process.env, ...Object.fromEntries(Object.entries(env).filter(([, v]) => typeof v === "string")) as Record<string, string> } });
	return {
		query: async () => {
			const token = githubToken(env);
			if (token === null) throw new Error("no GitHub token for PR poll");
			if (origin === null) throw new Error("origin is not a GitHub repository");
			const endpoint = env.OMP_KIT_PR_POLL_URL?.trim() || "https://api.github.com/graphql";
			const response = await fetch(endpoint, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
				body: JSON.stringify({ query: PR_POLL_QUERY, variables: { owner: origin.owner, name: origin.name } }) });
			if (!response.ok) throw new Error(`GitHub GraphQL HTTP ${response.status}`);
			return await response.text();
		},
		createWake: (wake) => {
			const created = run([boardBin, "tasks", "create", channel, wake.text, "--for", wake.seat, "--label", "kind=pr-poll", "--label", `event=${wake.event}`, "--label", `pr=${wake.pr}`, "--label", `head=${wake.head}`, "--idempotency-key", wake.key, "--json"]);
			if (created.rc !== 0) return { ok: false, taskId: null, error: new TextDecoder().decode(created.stderr).trim().slice(0, 200) || `exit ${String(created.rc)}` };
			return { ok: true, taskId: null };
		},
		approvals: (bead) => {
			const home = env.HOME?.trim() || homedir();
			try {
				const parsed = JSON.parse(readFileSync(join(home, ".local", "state", "omp-kit", "approval", `${bead}.json`), "utf8")) as { export?: unknown };
				return typeof parsed.export === "string" ? { export: parsed.export } : null;
			} catch { return null; }
		},
		readState: () => readPrPollState(repo, env),
		writeState: (state) => writePrPollState(repo, state, env),
		recordReview: (entry) => recordWaitingReview(repo, { pr: entry.pr, bead: entry.bead, reviewer: entry.reviewer, taskId: entry.taskId }, env),
	};
}

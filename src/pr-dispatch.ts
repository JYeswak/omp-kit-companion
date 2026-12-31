/**
 * PRDISPATCH1: the gate for a workflow that is deliberately not pull-request triggered.
 *
 * A private repository bounds billed minutes by running its CI only on schedule and workflow_dispatch
 * (J-2026-11-13-17). Its dispatched runs are not linked to the pull-request rollup, so `gh pr checks` reports
 * nothing and a land gated on that rollup would wait forever. The proof exists; it is attached to the run.
 *
 * Rules, each with a plant in tests/cli/pr.test.ts:
 *  - every declared gate workflow is classified by its own origin/main file: pull_request-triggered, or
 *    dispatch-only. A declaration mixing the two must satisfy EACH workflow by its own route;
 *  - every file the gate reaches locally - the workflow, its composite actions, and any local reusable
 *    workflow, transitively and depth-bounded - must have the same git blob at origin/main and at the
 *    candidate, so a candidate cannot edit the judge. A remote reusable workflow on a mutable ref refuses;
 *  - for a dispatch-only workflow, the newest run for that workflow path and this sha decides, by
 *    run_number then created_at; the verdict comes from that run's own conclusion AND from every
 *    check-run bound to it - a cancelled, failed or skipped job is not green;
 *  - a run whose head branch is absent, or differs from the pull request's head, is pending, never skipped;
 *  - silence is never green.
 */
import { runSync as kitlibRunSync } from "./kitlib/run.ts";
import type { PrCiVerdict } from "./pr.ts";

const decoder = new TextDecoder();
const MAX_LOCAL_DEPTH = 5;

/** kitlib hands `env: undefined` to Bun as an empty environment, so git and gh must be given one. */
function inheritedEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (typeof value === "string") env[key] = value;
	return env;
}

function gitOut(repo: string, args: readonly string[]): { rc: number | null; out: string } {
	try {
		const run = kitlibRunSync(["git", ...args], { cwd: repo, deadline_s: 60, max_output_bytes: 4 * 1024 * 1024, env: inheritedEnv() });
		return { rc: run.rc ?? null, out: decoder.decode(run.stdout) };
	} catch {
		return { rc: null, out: "" };
	}
}

function ghApi(repo: string, path: string, args: readonly string[] = []): { rc: number | null; out: string } | null {
	try {
		const run = kitlibRunSync([process.env.OMP_KIT_GH ?? "gh", "api", path, ...args],
			{ cwd: repo, deadline_s: 60, max_output_bytes: 4 * 1024 * 1024, env: inheritedEnv() });
		return { rc: run.rc ?? null, out: decoder.decode(run.stdout) };
	} catch {
		return null;
	}
}

/** The triggers a workflow declares under `on:`, in mapping or list form. */
export function workflowTriggers(text: string): Set<string> {
	const triggers = new Set<string>();
	const lines = text.split("\n");
	for (let index = 0; index < lines.length; index++) {
		const head = /^on:\s*(.*)$/.exec(lines[index] ?? "");
		if (head === null) continue;
		const inline = (head[1] ?? "").trim();
		if (inline.startsWith("[")) {
			for (const name of inline.replace(/^\[|\]$/g, "").split(","))
				triggers.add(name.trim().replace(/['"]/g, "").toLowerCase());
			continue;
		}
		if (inline !== "") {
			triggers.add(inline.replace(/['"]/g, "").toLowerCase());
			continue;
		}
		for (let next = index + 1; next < lines.length; next++) {
			const row = lines[next] ?? "";
			if (row.trim() === "") continue;
			if (!/^\s+/.test(row)) break;
			const key = /^\s+([A-Za-z_]+):/.exec(row);
			if (key?.[1]) triggers.add(key[1].toLowerCase());
		}
	}
	return triggers;
}

/** A local `uses:` target, or a remote reusable workflow with its ref. */
export type Use = { kind: "local"; path: string } | { kind: "remote"; ref: string; target: string };

export function usesOf(text: string): Use[] {
	const out: Use[] = [];
	for (const line of text.split("\n")) {
		const local = /uses:\s*['"]?\.\/([^'"\s#]+)['"]?/.exec(line);
		if (local?.[1]) {
			out.push({ kind: "local", path: local[1].replace(/\/+$/, "") });
			continue;
		}
		// A repository-level action is `owner/repo@ref` with no third segment; requiring one ignored every
		// root-level reusable workflow, so a mutable `owner/repo@main` read as no remote use at all.
		const remote = /uses:\s*['"]?([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[^@'"\s]+)?)@([^'"\s#]+)['"]?/.exec(line);
		if (remote?.[1] && remote[2]) out.push({ kind: "remote", target: remote[1], ref: remote[2] });
	}
	return out;
}

/** The mode `git ls-tree` reports for one path on `origin/main`, or null when it names nothing. */
function treeMode(repo: string, path: string, revision = "origin/main"): string | null {
	const listed = gitOut(repo, ["ls-tree", revision, "--", path]);
	if (listed.rc !== 0) return null;
	const first = listed.out.split("\n")[0] ?? "";
	const mode = /^(\d{6})\s/.exec(first)?.[1];
	return mode ?? null;
}

/** The repository-relative path a symlink's body names, or a reason it cannot be followed. */
function linkPath(from: string, body: string): { path: string } | { why: string } {
	const body_ = body.trim();
	if (body_ === "") return { why: `${from} is a symlink with an empty target` };
	if (body_.startsWith("/")) return { why: `${from} is an absolute symlink to ${body_}, so it leaves the repository` };
	const parts = `${from.slice(0, Math.max(0, from.lastIndexOf("/")))}/${body_}`.split("/");
	const resolved: string[] = [];
	for (const part of parts) {
		if (part === "" || part === ".") continue;
		if (part === "..") { if (resolved.length === 0) return { why: `${from} points at ${body_}, which escapes the repository` }; resolved.pop(); continue; }
		resolved.push(part);
	}
	return { path: resolved.join("/") };
}

/** Every local file a workflow reaches, transitively, depth-bounded, following Git symlinks. */
function localClosure(repo: string, root: string, revision = "origin/main", label = revision === "origin/main" ? "origin/main" : revision): { paths: string[] } | { why: string } {
	const seen = new Set<string>();
	const queue: Array<{ path: string; depth: number }> = [{ path: root, depth: 0 }];
	/** Follow every Git symlink at `path`, returning the file it finally names. */
	const follow = (path: string): { path: string; file: { rc: number | null; out: string }; links: string[] } | { why: string } => {
		let resolved = path;
		// Every link the walk steps THROUGH, not just where it lands: an intermediate link's own body decides
		// which file the runner executes, so a candidate that retargets it runs different bytes while the
		// final target is untouched. Returning only the destination let exactly that pass (round 4 finding).
		const links: string[] = [];
		// Cycle detection is per walk, not per closure: two different steps legitimately resolving to the same
		// file is a diamond, not a cycle, and a shared target must not refuse either of them.
		const onPath = new Set<string>();
		for (;;) {
			if (treeMode(repo, resolved, revision) !== "120000") break;
			const body = gitOut(repo, ["show", `${revision}:${resolved}`]);
			if (body.rc !== 0) return { why: `${label} has no readable ${resolved}` };
			const linked = linkPath(resolved, body.out);
			if ("why" in linked) return { why: linked.why };
			if (onPath.has(linked.path)) return { why: `${resolved} links to ${linked.path}, a symlink cycle, so the gate cannot be proven` };
			onPath.add(linked.path);
			links.push(resolved);
			resolved = linked.path;
		}
		const file = gitOut(repo, ["show", `${revision}:${resolved}`]);
		if (file.rc !== 0) return { why: `${label} has no readable ${resolved}` };
		return { path: resolved, file, links };
	};
	while (queue.length > 0) {
		const item = queue.shift() as { path: string; depth: number };
		if (seen.has(item.path)) continue;
		seen.add(item.path);
		if (item.depth >= MAX_LOCAL_DEPTH) return { why: `${item.path} nests local uses deeper than ${String(MAX_LOCAL_DEPTH)}, so the gate cannot be proven unmodified` };
		// A Git symlink is a blob holding its target path, so `git show` prints the link body, never the file's
		// content. Following it is what makes the closure the bytes the runner would read; a link that points
		// outside the repository is refused rather than silently truncated.
		const followed = follow(item.path);
		if ("why" in followed) return { why: followed.why };
		let resolved = followed.path;
		let file = followed.file;
		for (const link of followed.links) seen.add(link);
		seen.add(resolved);
		// `uses: ./dir` names a directory, and `git show` then prints a tree listing. The action itself is
		// `dir/action.yml` or `dir/action.yaml`; without this the closure would read a listing, see no uses,
		// and quietly skip a composite action's own steps.
		if (file.out.trimEnd().split("\n")[0]?.startsWith("tree ") === true) {
			file = { rc: 1, out: "" };
			for (const candidate of [`${resolved}/action.yml`, `${resolved}/action.yaml`]) {
				const action = follow(candidate);
				if (!("why" in action)) {
					file = action.file; resolved = action.path;
					for (const link of action.links) seen.add(link);
					seen.add(resolved);
					break;
				}
			}
			if (file.rc !== 0) return { why: `${item.path} is a directory with no action.yml or action.yaml on ${label}, so the gate cannot be proven unmodified` };
		}
		for (const use of usesOf(file.out)) {
			if (use.kind === "remote") {
				if (!/^[0-9a-f]{40}$/.test(use.ref))
					return { why: `${item.path} uses ${use.target}@${use.ref}, a mutable ref, so the gate it pulls in cannot be proven` };
				continue;
			}
			// A workflow's step names a repository-root path; a step inside a nested action is relative to that
			// action's own directory. Reading a nested step as a root path compares the wrong bytes, and
			// prefixing a workflow's root path invents a file that is not in the tree.
			const from = resolved.startsWith(".github/workflows/") || !resolved.includes("/")
				? "" : resolved.slice(0, resolved.lastIndexOf("/"));
			const relative = linkPath(`${from}/_`, `./${use.path}`);
			if ("why" in relative) return { why: `${item.path} reaches ${use.path}, which escapes the repository` };
			queue.push({ path: relative.path, depth: item.depth + 1 });
		}
	}
	return { paths: [...seen] };
}

export type GateRoute = { workflow: string; path: string; kind: "pr" } | { workflow: string; path: string; kind: "dispatch" };
export type DispatchGate = { kind: "routes"; routes: GateRoute[] } | { kind: "none" } | { kind: "unavailable"; why: string };

/** Whether `workflow` (a `gh pr checks` workflow name) is one of the declared gate workflows. Each
 * declaration matches its own name with or without the `.yml`/`.yaml` extension and any directory prefix. */
export function isCiWorkflow(workflow: string, declared: readonly string[]): boolean {
	const name = workflow.trim().toLowerCase();
	for (const wanted of declared) {
		if (name === wanted) return true;
		if (name === `${wanted}.yml` || name === `${wanted}.yaml`) return true;
		if (name.endsWith(`/${wanted}.yml`) || name.endsWith(`/${wanted}.yaml`)) return true;
	}
	return false;
}

/** The `.github/workflows/` path on origin/main whose stem or filename is the declared name. */
export function workflowPath(repo: string, name: string): string | null {
	const listed = gitOut(repo, ["ls-tree", "--name-only", "origin/main", ".github/workflows/"]);
	if (listed.rc !== 0) return null;
	for (const line of listed.out.split("\n")) {
		const path = line.trim();
		if (path === "") continue;
		const base = (path.split("/").pop() ?? "").toLowerCase();
		if (base.replace(/\.ya?ml$/, "") === name || base === name) return path;
	}
	return null;
}

/** Classify every declared gate workflow by its own origin/main file. */
export function dispatchGate(repo: string, names: readonly string[]): DispatchGate {
	const routes: GateRoute[] = [];
	for (const name of names) {
		const path = workflowPath(repo, name);
		if (path === null) return { kind: "none" };
		const blob = gitOut(repo, ["show", `origin/main:${path}`]);
		if (blob.rc !== 0) return { kind: "unavailable", why: `origin/main has no readable ${path} for the declared workflow ${name}` };
		const triggers = workflowTriggers(blob.out);
		routes.push({ workflow: name, path, kind: triggers.has("pull_request") ? "pr" : "dispatch" });
	}
	return routes.length === 0 ? { kind: "none" } : { kind: "routes", routes };
}

function slugOf(repo: string): string | null {
	const url = gitOut(repo, ["remote", "get-url", "origin"]).out.trim();
	const match = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?$/.exec(url);
	return match === null ? null : `${match[1]}/${match[2]}`;
}

/** The run id a check-run's details_url names, matched as a whole path segment: 900 must not match 9001. */
export function runIdOf(detailsUrl: string): number | null {
	const match = /\/actions\/runs\/(\d+)(?:\/|$)/.exec(detailsUrl);
	return match?.[1] === undefined ? null : Number(match[1]);
}

function fieldOf(value: unknown, key: string): unknown {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : null;
}

function stringField(value: unknown, key: string): string | null {
	const field = fieldOf(value, key);
	return typeof field === "string" ? field : null;
}

function numberField(value: unknown, key: string): number | null {
	const field = fieldOf(value, key);
	return typeof field === "number" ? field : null;
}

function objectField(value: unknown, key: string): Record<string, unknown> | null {
	const field = fieldOf(value, key);
	return typeof field === "object" && field !== null && !Array.isArray(field)
		? field as Record<string, unknown> : null;
}

function listField(value: unknown, key: string): unknown[] | null {
	const field = fieldOf(value, key);
	return Array.isArray(field) ? field : null;
}

interface RunRow { id: number; path: string; head_sha: string; conclusion: string | null; status: string; head_branch: string | null; run_number: number; created_at: string }

type ClosureDetail = { differsFromMain?: boolean };
type TreeEntry = { present: false } | { present: true; mode: string; oid: string } | { why: string };

function treeEntry(repo: string, revision: string, path: string): TreeEntry {
	const listed = gitOut(repo, ["ls-tree", revision, "--", path]);
	if (listed.rc !== 0) return { why: `cannot read ${path} at ${revision}` };
	const line = listed.out.split("\n").find((row) => row.trim() !== "") ?? "";
	if (line === "") return { present: false };
	const match = /^(\d{6})\s+\S+\s+([0-9a-f]{40,64})\t/.exec(line);
	if (match?.[1] === undefined || match[2] === undefined) return { why: `cannot parse the tree entry for ${path} at ${revision}` };
	return { present: true, mode: match[1], oid: match[2] };
}

function sameEntry(left: TreeEntry, right: TreeEntry): boolean {
	if ("why" in left || "why" in right) return false;
	if (!left.present || !right.present) return !left.present && !right.present;
	return left.mode === right.mode && left.oid === right.oid;
}

/**
 * Why a workflow path cannot be trusted for `sha`, or null when it can.
 *
 * `dispatchForPath` has always done this for a dispatched route. A pull_request route reaches
 * `rollupVerdict`, which reads `gh pr checks` and nothing else - so a candidate that empties the very workflow
 * it is judged by still gets that workflow's checks counted, and the module's contract ("the candidate cannot
 * edit its gate") held only on the rarer route. Both routes use this now.
 *
 * A pull_request run executes the workflow from the merge of the head into the trusted base, so a branch cut
 * before main changed its workflow legitimately carries the old bytes and must not be refused over main's own
 * later edit. Compare the candidate's protected closure against the one merge base, the only range that can say
 * what this candidate changed, and accept a head identical to that merge base or to current main. Dispatch
 * routes keep the strict head-to-main comparison.
 */
export function closureMismatch(repo: string, route: GateRoute, sha: string, allowMissing = false, detail?: ClosureDetail): string | null {
	const closure = localClosure(repo, route.path);
	if ("why" in closure) return closure.why;
	if (route.kind === "pr") {
		const merged = gitOut(repo, ["merge-base", "--all", "origin/main", sha]);
		const bases = merged.out.split("\n").map((line) => line.trim()).filter((line) => line !== "");
		if (merged.rc !== 0 || bases.length !== 1) return `cannot authenticate one readable merge base of origin/main and ${sha.slice(0, 12)}`;
		const base = bases[0] as string;
		const verified = gitOut(repo, ["rev-parse", "--verify", `${base}^{commit}`]);
		if (!SHA.test(base) || verified.rc !== 0 || verified.out.trim() !== base)
			return `the merge base ${base.slice(0, 12)} of origin/main and ${sha.slice(0, 12)} is not a readable commit`;
		const paths = new Set(closure.paths);
		const baseWorkflow = treeEntry(repo, base, route.path);
		if ("why" in baseWorkflow) return baseWorkflow.why;
		if (baseWorkflow.present) {
			const baseClosure = localClosure(repo, route.path, base, `the merge base ${base.slice(0, 12)}`);
			if ("why" in baseClosure) return baseClosure.why;
			for (const path of baseClosure.paths) paths.add(path);
		}
		const entries: Array<{ path: string; main: TreeEntry; base: TreeEntry; head: TreeEntry }> = [];
		for (const path of paths) {
			const main = treeEntry(repo, "origin/main", path);
			if ("why" in main) return main.why;
			const baseEntry = treeEntry(repo, base, path);
			if ("why" in baseEntry) return baseEntry.why;
			const head = treeEntry(repo, sha, path);
			if ("why" in head) return head.why;
			entries.push({ path, main, base: baseEntry, head });
		}
		const headEqualsBase = entries.every((entry) => sameEntry(entry.head, entry.base));
		const headEqualsMain = entries.every((entry) => sameEntry(entry.head, entry.main));
		if (!headEqualsBase && !headEqualsMain) {
			const changed = entries.find((entry) => !sameEntry(entry.head, entry.base) && !sameEntry(entry.head, entry.main)) ?? entries[0];
			return `${changed?.path ?? route.path} differs between the merge base ${base.slice(0, 12)} and ${sha.slice(0, 12)} and from origin/main, so the run would be judged by the candidate's own copy`;
		}
		if (detail !== undefined) detail.differsFromMain = !headEqualsMain;
		return null;
	}
	for (const path of closure.paths) {
		const trusted = gitOut(repo, ["rev-parse", `origin/main:${path}`]).out.trim();
		const candidate = gitOut(repo, ["rev-parse", `${sha}:${path}`]);
		if (trusted === "") return `origin/main has no ${path}, which ${route.path} reaches`;
		// A pull_request run executes the workflow from the merge of the head into the base, so a file the
		// candidate does not carry is the TRUNK'S file that runs - legitimate, and a branch cut before the
		// trunk gained a workflow must not be refused over it. What is never legitimate is the candidate
		// carrying a different version of it: that is the candidate editing its own gate.
		if (candidate.rc !== 0) {
			if (allowMissing) continue;
			return `the candidate ${sha.slice(0, 12)} does not carry ${path}`;
		}
		if (candidate.out.trim() !== trusted) return `${path} differs between origin/main and ${sha.slice(0, 12)}, so the run would be judged by the candidate's own copy`;
	}
	return null;
}

const POLICY_WRAPPER = ".github/workflows/gate-transition.yml";
const POLICY_CI = ".github/workflows/ci.yml";
const POLICY_JOIN = "cli-contracts (ubuntu-24.04)";
const SHA = /^[0-9a-f]{40}$/;
const HISTORICAL_TITLE = "prior-policy PR ${{ github.event.pull_request.number }} ${{ github.event.pull_request.head.sha }}";
const REPLAY_TITLE = "${{ github.event_name == 'workflow_dispatch' && "
	+ "format('prior-policy replay PR {0} {1} base {2} successor {3}', inputs.pr, inputs.reviewed_sha, github.sha, inputs.successor) || "
	+ "format('prior-policy PR {0} {1}', github.event.pull_request.number, github.event.pull_request.head.sha) }}";

type PriorPolicyScope = { base: string; successor: string; runId?: number };
type PriorPolicyVerdict = PrCiVerdict & {
	replay?: { base: string; successor: string; reviewed: string; pr: number; runId: number; attempt: number; proposedRunId: number; proposedAttempt: number };
};
type RepoApi = (path: string, args?: readonly string[]) => unknown;
type PolicyResult = (state: PrCiVerdict["state"], detail: string, failed?: string[]) => PriorPolicyVerdict;

function positiveId(value: number | null): value is number {
	return value !== null && Number.isSafeInteger(value) && value > 0;
}

function completeRows(value: unknown, key: string): unknown[] | null {
	const rows = listField(value, key);
	return rows !== null && numberField(value, "total_count") === rows.length ? rows : null;
}

function attemptJobs(api: RepoApi, id: number, attempt: number, head: string): unknown[] | null {
	const jobs = completeRows(api(`actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`), "jobs");
	return jobs !== null && jobs.every(job => stringField(job, "name") !== null && numberField(job, "run_id") === id
		&& numberField(job, "run_attempt") === attempt && stringField(job, "head_sha") === head
		&& stringField(job, "status") === "completed") ? jobs : null;
}

function matchesRepo(row: unknown, slug: string, id: number): boolean {
	return numberField(row, "id") === id && stringField(row, "full_name") === slug && fieldOf(row, "private") === false;
}

function matchesPull(row: unknown, pr: number, sha: string, repositoryId: number): boolean {
	const head = objectField(row, "head");
	const base = objectField(row, "base");
	return numberField(row, "number") === pr && stringField(head, "sha") === sha && stringField(base, "ref") === "main"
		&& numberField(objectField(head, "repo"), "id") === repositoryId && numberField(objectField(base, "repo"), "id") === repositoryId;
}

function trustedReplayWrapper(workflow: unknown): boolean {
	const dispatcher = objectField(objectField(objectField(workflow, "on"), "workflow_dispatch"), "inputs");
	const jobs = objectField(workflow, "jobs");
	const replay = objectField(jobs, "replay-policy");
	const inputs = objectField(replay, "with");
	return stringField(workflow, "run-name") === REPLAY_TITLE && jobs !== null && Object.keys(jobs).length === 3
		&& objectField(jobs, "replay-scope") !== null
		&& ["base", "successor", "reviewed_sha", "pr"].every(key =>
			stringField(objectField(dispatcher, key), "type") === "string" && fieldOf(objectField(dispatcher, key), "required") === true)
		&& stringField(replay, "needs") === "replay-scope" && stringField(replay, "uses") === `./${POLICY_CI}`
		&& replay !== null && !Object.hasOwn(replay, "secrets")
		&& inputs !== null && Object.keys(inputs).length === 2 && stringField(inputs, "source_sha") === "${{ inputs.successor }}"
		&& fieldOf(inputs, "defer_signed_consumers") === true;
}

/** The original PR remains separate evidence: the proposed CI must run its own join on the reviewed head. */
function proposedPolicy(api: RepoApi, slug: string, repositoryId: number, pull: unknown, pr: number, sha: string, verdict: PolicyResult):
	{ id: number; attempt: number } | PrCiVerdict {
	const workflow = api("actions/workflows/ci.yml");
	const workflowId = numberField(workflow, "id");
	const runs = completeRows(api(`actions/workflows/ci.yml/runs?head_sha=${sha}&event=pull_request&per_page=100`), "workflow_runs");
	if (!positiveId(workflowId) || stringField(workflow, "path") !== POLICY_CI || stringField(workflow, "state") !== "active" || runs === null)
		return verdict("unavailable", "cannot authenticate the proposed CI workflow and its complete run list");
	let newest: { id: number; row: unknown } | undefined;
	for (const row of runs) {
		const id = numberField(row, "id");
		if (!positiveId(id)) return verdict("unavailable", "proposed CI run has no provider ID");
		if (newest === undefined || id > newest.id) newest = { id, row };
	}
	if (newest === undefined) return verdict("pending", "proposed CI has not reported on the reviewed head");
	const { id, row } = newest;
	const attempt = numberField(row, "run_attempt");
	const related = listField(row, "pull_requests");
	const branch = stringField(objectField(pull, "head"), "ref");
	if (!positiveId(attempt) || numberField(row, "workflow_id") !== workflowId || stringField(row, "path") !== POLICY_CI
		|| stringField(row, "event") !== "pull_request" || stringField(row, "head_sha") !== sha
		|| branch === null || stringField(row, "head_branch") !== branch
		|| !matchesRepo(objectField(row, "repository"), slug, repositoryId) || !matchesRepo(objectField(row, "head_repository"), slug, repositoryId)
		|| related === null || (related.length > 0 && !related.some(item => matchesPull(item, pr, sha, repositoryId))))
		return verdict("unavailable", "proposed CI run does not bind the original PR and reviewed head");
	if (stringField(row, "status") !== "completed") return verdict("pending", `proposed CI run ${id} has not completed`);
	if (stringField(row, "conclusion") !== "success") return verdict("red", `proposed CI run ${id} did not pass`, [POLICY_CI]);
	const jobs = attemptJobs(api, id, attempt, sha);
	if (jobs === null) return verdict("unavailable", "could not authenticate the proposed CI run attempt's jobs");
	const joins = jobs.filter(job => stringField(job, "name") === POLICY_JOIN);
	if (joins.length !== 1 || stringField(joins[0], "conclusion") !== "success")
		return verdict("unavailable", "proposed CI has no passing cli-contracts join");
	if (jobs.some(job => !["success", "skipped"].includes(stringField(job, "conclusion") ?? "")))
		return verdict("red", `proposed CI run ${id} has failed jobs`, [POLICY_CI]);
	return { id, attempt };
}

/** Dispatch only on protected main. A resumed read names the returned run ID; it never searches old PR evidence. */
function replayPolicy(api: RepoApi, slug: string, sha: string, pr: number, scope: PriorPolicyScope, verdict: PolicyResult,
	mainIsCurrent: () => boolean, shards: readonly number[]): PriorPolicyVerdict {
	const { base, successor } = scope;
	const pull = api(`pulls/${pr}`);
	const repositoryId = numberField(objectField(objectField(pull, "base"), "repo"), "id");
	if (!positiveId(repositoryId) || stringField(pull, "state") !== "open" || !matchesPull(pull, pr, sha, repositoryId))
		return verdict("unavailable", "live pull request does not bind the original same-repository PR and reviewed head");
	const commit = api(`git/commits/${successor}`);
	const parents = listField(commit, "parents");
	if (stringField(commit, "sha") !== successor || parents?.length !== 1 || stringField(parents[0], "sha") !== base)
		return verdict("unavailable", "provider does not carry the exact successor with protected main as sole parent");
	const wrapper = api("actions/workflows/gate-transition.yml");
	const workflowId = numberField(wrapper, "id");
	if (!positiveId(workflowId) || stringField(wrapper, "path") !== POLICY_WRAPPER || stringField(wrapper, "state") !== "active")
		return verdict("unavailable", "protected replay workflow is not active on the provider");
	const proposed = proposedPolicy(api, slug, repositoryId, pull, pr, sha, verdict);
	if ("state" in proposed) return proposed;
	if (!mainIsCurrent()) return verdict("unavailable", "protected main changed before replay qualification");

	const id = scope.runId ?? numberField(api("actions/workflows/gate-transition.yml/dispatches", [
		"-X", "POST", "-H", "X-GitHub-Api-Version: 2026-03-10", "-f", "ref=main",
		"-f", `inputs[base]=${base}`, "-f", `inputs[successor]=${successor}`, "-f", `inputs[reviewed_sha]=${sha}`, "-f", `inputs[pr]=${pr}`,
	]), "workflow_run_id");
	if (!positiveId(id)) return verdict("unavailable", "provider did not return an exact protected dispatch run ID");
	const attempt = 1; // A rerun is not a new dispatch. Obtain a new run ID instead.
	const finish: PolicyResult = (state, detail, failed) => ({
		...verdict(state, detail, failed),
		replay: { base, successor, reviewed: sha, pr, runId: id, attempt, proposedRunId: proposed.id, proposedAttempt: proposed.attempt },
	});

	const run = api(`actions/runs/${id}`);
	if (numberField(run, "id") !== id || numberField(run, "run_attempt") !== attempt || numberField(run, "workflow_id") !== workflowId
		|| stringField(run, "path") !== POLICY_WRAPPER || stringField(run, "event") !== "workflow_dispatch"
		|| stringField(run, "head_sha") !== base || stringField(run, "head_branch") !== "main"
		|| stringField(run, "display_title") !== `prior-policy replay PR ${pr} ${sha} base ${base} successor ${successor}`
		|| !matchesRepo(objectField(run, "repository"), slug, repositoryId)
		|| !matchesRepo(objectField(run, "head_repository"), slug, repositoryId))
		return finish("unavailable", "run identity does not bind the protected wrapper, original PR and exact replay tuple");
	if (stringField(run, "status") !== "completed") return finish("pending", `protected replay run ${id} has not completed`);
	const references = listField(run, "referenced_workflows");
	if (references?.length !== 1 || stringField(references[0], "path") !== `${slug}/${POLICY_CI}@${base}`
		|| stringField(references[0], "ref") !== "refs/heads/main" || stringField(references[0], "sha") !== base)
		return finish("unavailable", "provider did not bind the replay to the reusable CI at the exact protected base");
	if (stringField(run, "conclusion") !== "success") return finish("red", `protected replay run ${id} did not pass`, [POLICY_WRAPPER]);
	const jobs = attemptJobs(api, id, attempt, base);
	if (jobs === null) return finish("unavailable", "could not authenticate the protected replay attempt's jobs");
	const required = new Set(["replay-scope", "replay-policy / resolve-omp-versions", `replay-policy / ${POLICY_JOIN}`,
		...shards.map(shard => `replay-policy / fast-tests (${shard})`)]);
	const seen = new Set<string>();
	for (const job of jobs) {
		const name = stringField(job, "name") ?? "";
		const conclusion = stringField(job, "conclusion");
		if (required.has(name) && seen.has(name)) return finish("unavailable", `required job ${name} is ambiguous`);
		if (conclusion === "success") seen.add(name);
		else if (conclusion !== "skipped" || required.has(name)) return finish("red", `job ${name} did not pass`, [name]);
	}
	if ([...required].some(name => !seen.has(name))) return finish("unavailable", "required protected replay jobs did not run");
	const current = api(`actions/runs/${id}`);
	const currentPull = api(`pulls/${pr}`);
	const currentProposed = api(`actions/runs/${proposed.id}`);
	if (numberField(current, "id") !== id || numberField(current, "run_attempt") !== attempt
		|| stringField(current, "status") !== "completed" || stringField(current, "conclusion") !== "success"
		|| numberField(currentProposed, "id") !== proposed.id || numberField(currentProposed, "run_attempt") !== proposed.attempt
		|| stringField(currentProposed, "status") !== "completed" || stringField(currentProposed, "conclusion") !== "success"
		|| stringField(currentPull, "state") !== "open" || !matchesPull(currentPull, pr, sha, repositoryId) || !mainIsCurrent())
		return finish("unavailable", "protected main, original PR or CI attempt changed during qualification");
	return finish("green", `protected run ${id} attempt ${attempt} passed base ${base} on exact successor ${successor}`);
}

/** Use the historical PR proof on unchanged main, or dispatch/read an explicitly scoped protected replay. */
export function priorPolicyVerdict(repo: string, route: GateRoute, sha: string, pr: number, url: string | null,
	scope?: PriorPolicyScope): PriorPolicyVerdict {
	const verdict: PolicyResult = (state, detail, failed = []) =>
		({ state, sha, pr, url, detail: `prior-policy ${detail}`, failed });
	const slug = slugOf(repo);
	const wrapper = POLICY_WRAPPER;
	if (slug?.toLowerCase() !== "jyeswak/omp-kit-companion" || route.kind !== "pr" || route.path !== POLICY_CI)
		return verdict("unavailable", "transition is not installed for this gate");
	const base = gitOut(repo, ["rev-parse", "origin/main"]).out.trim();
	if (scope !== undefined && (!SHA.test(sha) || !SHA.test(scope.successor) || !SHA.test(base) || base !== scope.base || !positiveId(pr)
		|| (scope.runId !== undefined && !positiveId(scope.runId))))
		return verdict("unavailable", "replay needs exact commits, the observed main base and a valid PR and run ID");
	const prior = localClosure(repo, route.path, base);
	if ("why" in prior || prior.paths.length !== 1 || prior.paths[0] !== route.path)
		return verdict("unavailable", "cannot authenticate the complete main CI workflow closure");
	// The candidate will become the next prior policy. Do not land a workflow
	// that would strand the installed wrapper's exact-source call.
	let shards: number[] = [];
	for (const revision of [base, sha]) {
		const source = gitOut(repo, ["show", `${revision}:${route.path}`]);
		let definition: unknown;
		try { definition = Bun.YAML.parse(source.out); } catch { return verdict("unavailable", "CI definition is not readable YAML"); }
		const callable = objectField(objectField(definition, "on"), "workflow_call");
		const input = objectField(objectField(callable, "inputs"), "source_sha");
		const role = revision === base ? "main" : "candidate";
		if (source.rc !== 0 || stringField(input, "type") !== "string")
			return verdict("unavailable", `${role} CI cannot receive the exact wrapper source_sha`);
		const fast = objectField(objectField(definition, "jobs"), "fast-tests");
		const checkouts = listField(fast, "steps")?.filter(step =>
			stringField(step, "uses")?.startsWith("actions/checkout@"));
		if (checkouts?.length !== 1 || stringField(objectField(checkouts[0], "with"), "ref") !== "${{ inputs.source_sha }}")
			return verdict("unavailable", `${role} CI fast-tests does not check out the exact wrapper source_sha`);
		if (scope !== undefined) {
			if (stringField(objectField(objectField(callable, "inputs"), "defer_signed_consumers"), "type") !== "boolean")
				return verdict("unavailable", `${role} CI cannot defer signed release consumers during replay`);
			if (revision === base) {
				const matrix = objectField(objectField(fast, "strategy"), "matrix");
				const declared = listField(matrix, "shard");
				if (declared === null || declared.length === 0 || !declared.every((n): n is number => typeof n === "number" && positiveId(n))
					|| new Set(declared).size !== declared.length)
					return verdict("unavailable", "cannot derive required replay shards from the trusted base CI matrix");
				shards = declared;
			}
		}
	}
	const trustedWrapper = gitOut(repo, ["rev-parse", `${base}:${wrapper}`]);
	const candidateWrapper = gitOut(repo, ["rev-parse", `${sha}:${wrapper}`]);
	if (trustedWrapper.rc !== 0 || candidateWrapper.rc !== 0 || trustedWrapper.out !== candidateWrapper.out || treeMode(repo, wrapper, base) !== "100644")
		return verdict("unavailable", "wrapper is missing or differs from the trusted main copy");
	const wrapperSource = gitOut(repo, ["show", `${base}:${wrapper}`]);
	const expected = `${slug}/${route.path}`;
	let workflow: unknown;
	try { workflow = Bun.YAML.parse(wrapperSource.out); } catch { return verdict("unavailable", "wrapper is not readable YAML"); }
	const declaredJobs = objectField(workflow, "jobs");
	const caller = objectField(declaredJobs, "prior-policy");
	const hasReplay = trustedReplayWrapper(workflow);
	const historical = declaredJobs !== null && Object.keys(declaredJobs).length === 1
		&& stringField(workflow, "run-name") === HISTORICAL_TITLE;
	if (wrapperSource.rc !== 0 || (!historical && !hasReplay) || stringField(caller, "uses") !== `${expected}@main`
		|| stringField(objectField(caller, "with"), "source_sha") !== "${{ github.event.pull_request.head.sha }}")
		return verdict("unavailable", "wrapper does not bind the trusted main CI call to the exact PR source");
	function readApi(path: string, args?: readonly string[]): unknown {
		const response = ghApi(repo, `repos/${slug}/${path}`, args);
		if (response?.rc !== 0) return null;
		try { return JSON.parse(response.out) as unknown; } catch { return null; }
	}
	function mainIsCurrent(): boolean {
		const live = readApi("git/ref/heads/main");
		const object = objectField(live, "object");
		return stringField(live, "ref") === "refs/heads/main" && stringField(object, "type") === "commit" && stringField(object, "sha") === base;
	}
	if (!mainIsCurrent()) return verdict("unavailable", "local main tracking ref does not match the provider; fetch and requalify");
	if (scope !== undefined) {
		if (!hasReplay) return verdict("unavailable", "protected exact replay is not installed on the observed main base");
		const proposedCI = gitOut(repo, ["rev-parse", `${sha}:${route.path}`]);
		const successorCI = gitOut(repo, ["rev-parse", `${scope.successor}:${route.path}`]);
		const successorWrapper = gitOut(repo, ["rev-parse", `${scope.successor}:${wrapper}`]);
		if (proposedCI.rc !== 0 || successorCI.rc !== 0 || successorCI.out !== proposedCI.out
			|| successorWrapper.rc !== 0 || successorWrapper.out !== trustedWrapper.out)
			return verdict("unavailable", "successor does not carry the reviewed CI and trusted wrapper");
		return replayPolicy(readApi, slug, sha, pr, scope, verdict, mainIsCurrent, shards);
	}
	const result = readApi(`actions/workflows/gate-transition.yml/runs?head_sha=${sha}&event=pull_request&per_page=100`);
	const runs = listField(result, "workflow_runs");
	if (runs === null || numberField(result, "total_count") !== runs.length)
		return verdict("unavailable", "could not read the complete wrapper run list");
	const sameHead = runs.filter(row =>
		stringField(row, "path") === wrapper && stringField(row, "event") === "pull_request"
		&& stringField(row, "head_sha") === sha && stringField(row, "display_title") === `prior-policy PR ${pr} ${sha}`);
	const run = sameHead.sort((left, right) => (numberField(right, "id") ?? 0) - (numberField(left, "id") ?? 0))[0];
	if (run === undefined) return verdict("pending", "wrapper has not reported for this exact PR head");
	const id = numberField(run, "id");
	const attempt = numberField(run, "run_attempt");
	const origin = objectField(run, "repository");
	const head = objectField(run, "head_repository");
	const related = listField(run, "pull_requests");
	const repositoryId = numberField(origin, "id");
	if (!Number.isSafeInteger(id) || !Number.isSafeInteger(attempt) || id === null || id < 1 || attempt === null || attempt < 1
		|| stringField(origin, "full_name") !== slug || origin?.private !== false
		|| repositoryId === null || repositoryId !== numberField(head, "id")
		|| related === null || (related.length > 0 && !related.some(item =>
			numberField(item, "number") === pr && stringField(objectField(item, "head"), "sha") === sha
			&& stringField(objectField(item, "base"), "ref") === "main"
			&& stringField(objectField(item, "base"), "sha") === base)))
		return verdict("unavailable", "run identity does not match the same-repository PR");
	if (stringField(run, "status") !== "completed") return verdict("pending", `run ${id} attempt ${attempt} has not completed`);
	if (stringField(run, "conclusion") !== "success") return verdict("red", `run ${id} did not pass`, [wrapper]);
	const references = listField(run, "referenced_workflows");
	if (references === null) return verdict("unavailable", "provider did not bind the expected reusable workflow reference");
	let mainReference = false;
	for (const reference of references) {
		const path = stringField(reference, "path");
		const ref = stringField(reference, "ref");
		const revision = stringField(reference, "sha");
		if (path === `${expected}@main` && ref === "refs/heads/main") {
			if (mainReference) return verdict("unavailable", "provider reported duplicate main reusable workflow references");
			if (revision !== base) return verdict("unavailable", "workflow revision differs from fresh main");
			mainReference = true;
		} else if (!hasReplay || ref !== `refs/pull/${pr}/merge` || revision === null || !SHA.test(revision) || path !== `${expected}@${revision}`) {
			return verdict("unavailable", "provider reported an unexpected reusable workflow reference");
		}
	}
	if (!mainReference) return verdict("unavailable", "provider did not bind the expected reusable workflow reference");
	// GitHub can return an empty run association. The checked wrapper derives
	// its title from the actual event, not a PR title or a workflow input.
	// Require a separate live PR readback even if the run included a snapshot.
	const pull = readApi(`pulls/${pr}`);
	const pullHead = objectField(pull, "head");
	const pullBase = objectField(pull, "base");
	if (numberField(pull, "number") !== pr || stringField(pull, "state") !== "open"
		|| stringField(pullHead, "sha") !== sha || stringField(pullBase, "sha") !== base
		|| stringField(pullBase, "ref") !== "main" || numberField(objectField(pullHead, "repo"), "id") !== repositoryId
		|| numberField(objectField(pullBase, "repo"), "id") !== repositoryId)
		return verdict("unavailable", "live pull request does not bind the same repository, exact head and fresh main");
	const observed = readApi(`actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`);
	const jobs = listField(observed, "jobs");
	if (jobs === null || numberField(observed, "total_count") !== jobs.length)
		return verdict("unavailable", "could not read the complete jobs for the selected run attempt");
	const resolver = "prior-policy / resolve-omp-versions";
	const join = "prior-policy / cli-contracts (ubuntu-24.04)";
	let resolved = false;
	let joined = false;
	let fast = false;
	for (const job of jobs) {
		const name = stringField(job, "name");
		const result = stringField(job, "conclusion");
		if (name === null || numberField(job, "run_id") !== id || numberField(job, "run_attempt") !== attempt
			|| stringField(job, "head_sha") !== sha || stringField(job, "status") !== "completed")
			return verdict("unavailable", "job row does not belong to the selected run, attempt and head");
		// GitHub enumerates the local replay call even when its jobs are skipped (run 50752162644).
		if ((name === "replay-scope" || name === "replay-policy" || name.startsWith("replay-policy / ")) && result !== "skipped")
			return verdict("unavailable", "PR run executed a replay job; only the trusted main call may run");
		const fastShard = name.startsWith("prior-policy / fast-tests (");
		if (result === "success") {
			resolved ||= name === resolver;
			joined ||= name === join;
			fast ||= fastShard;
		} else if (result !== "skipped" || name === resolver || name === join || fastShard) {
			return verdict("red", `job ${name} concluded ${result ?? "without a result"}`, [name]);
		}
	}
	if (!resolved || !joined || !fast) return verdict("unavailable", "required previous-policy join or fast tests did not run");
	return verdict("green", `run ${id} attempt ${attempt} passed current main ${base} on the exact PR head`);
}

/** The dispatched run that proves this sha for one workflow path, bound to all of its own check-runs. */
function dispatchForPath(repo: string, slug: string, sha: string, route: GateRoute, headBranch: string | null): PrCiVerdict {
	const untrusted = closureMismatch(repo, route, sha);
	if (untrusted !== null) return { state: "unavailable", sha, pr: null, url: null, detail: untrusted, failed: [] };
	const runs = ghApi(repo, `repos/${slug}/actions/runs?head_sha=${sha}&event=workflow_dispatch&per_page=30`);
	if (runs === null || runs.rc !== 0) return { state: "unavailable", sha, pr: null, url: null, detail: "gh api could not list dispatched runs for this commit", failed: [] };
	let parsed: unknown;
	try { parsed = JSON.parse(runs.out); } catch { return { state: "unavailable", sha, pr: null, url: null, detail: "gh api returned a run list that is not JSON", failed: [] }; }
	const rows = listField(parsed, "workflow_runs");
	if (rows === null) return { state: "unavailable", sha, pr: null, url: null, detail: "gh api returned no workflow_runs array", failed: [] };
	const matching: RunRow[] = [];
	for (const raw of rows) {
		const path = stringField(raw, "path");
		const id = numberField(raw, "id");
		if (path !== route.path || id === null) continue;
		if (stringField(raw, "head_sha") !== sha) continue;
		if (stringField(raw, "event") !== "workflow_dispatch") continue;
		// A run whose branch is unknown cannot be tied to this pull request: pending, never skipped.
		const branch = stringField(raw, "head_branch");
		if (headBranch === null || branch === null)
			return { state: "pending", sha, pr: null, url: null, detail: `a dispatched run of ${route.path} does not report its head branch, so it cannot be tied to this pull request`, failed: [] };
		if (branch !== headBranch) continue;
		matching.push({ id, path, head_sha: sha, conclusion: stringField(raw, "conclusion"), status: stringField(raw, "status") ?? "", head_branch: branch, run_number: numberField(raw, "run_number") ?? 0, created_at: stringField(raw, "created_at") ?? "" });
	}
	if (matching.length === 0) return { state: "pending", sha, pr: null, url: null, detail: `no workflow_dispatch run of ${route.path} exists for ${sha.slice(0, 12)} on this pull request`, failed: [] };
	matching.sort((left, right) => right.run_number - left.run_number || right.created_at.localeCompare(left.created_at));
	const newest = matching[0] as RunRow;
	if (newest.status !== "completed") return { state: "pending", sha, pr: null, url: null, detail: `dispatched run ${String(newest.id)} of ${route.path} is still ${newest.status || "running"}, which outranks an older success`, failed: [] };
	if (newest.conclusion !== "success") return { state: "red", sha, pr: null, url: null, detail: `dispatched run ${String(newest.id)} of ${route.path} concluded ${newest.conclusion ?? "without a conclusion"}`, failed: [route.path] };
	// Every check-run for the commit, paged: a partial list would let a cancelled job hide beyond the first page.
	const bound: Array<{ name: string; conclusion: string | null; status: string | null }> = [];
	let scanned = 0;
	let page = 1;
	for (;;) {
		const checkRuns = ghApi(repo, `repos/${slug}/commits/${sha}/check-runs?per_page=100&page=${String(page)}`);
		if (checkRuns === null || checkRuns.rc !== 0) return { state: "unavailable", sha, pr: null, url: null, detail: "gh api could not read check-runs for this commit", failed: [] };
		let listed: unknown;
		try {
			listed = JSON.parse(checkRuns.out);
		} catch {
			return { state: "unavailable", sha, pr: null, url: null, detail: "gh api returned check-runs that are not JSON", failed: [] };
		}
		const rows = listField(listed, "check_runs");
		const total = numberField(listed, "total_count");
		if (rows === null || total === null) return { state: "unavailable", sha, pr: null, url: null, detail: "gh api check-runs omitted check_runs or total_count, so the reading cannot be complete", failed: [] };
		scanned += rows.length;
		for (const raw of rows) {
			const details = stringField(raw, "details_url") ?? "";
			if (runIdOf(details) !== newest.id) continue;
			bound.push({ name: stringField(raw, "name") ?? "check", conclusion: stringField(raw, "conclusion"), status: stringField(raw, "status") });
		}
		if (rows.length === 0) break;
		page++;
		if (page > 100) return { state: "unavailable", sha, pr: null, url: null, detail: "check-runs did not fit in 100 pages, so the reading cannot be complete", failed: [] };
	}
	// The complete list is proved by the count, not by the loop ending: a short page with more total is refused.
	{
		const first = ghApi(repo, `repos/${slug}/commits/${sha}/check-runs?per_page=100&page=1`);
		if (first === null || first.rc !== 0) return { state: "unavailable", sha, pr: null, url: null, detail: "gh api could not re-read check-runs to prove completeness", failed: [] };
		let total: number | null = null;
		try { total = numberField(JSON.parse(first.out), "total_count"); } catch { total = null; }
		if (total === null) return { state: "unavailable", sha, pr: null, url: null, detail: "gh api check-runs omitted total_count", failed: [] };
		if (scanned !== total) return { state: "unavailable", sha, pr: null, url: null, detail: `read ${String(scanned)} of ${String(total)} check-runs, so the verdict would rest on a partial list`, failed: [] };
	}
	if (bound.length === 0) return { state: "pending", sha, pr: null, url: null, detail: `dispatched run ${String(newest.id)} has no check-run linking it to ${sha.slice(0, 12)}`, failed: [] };
	// Every job bound to the run decides: one cancelled, failed or skipped job is not a green run.
	const unsettled = bound.filter((row) => row.status !== "completed");
	if (unsettled.length > 0) return { state: "pending", sha, pr: null, url: null, detail: `${String(unsettled.length)} job(s) of dispatched run ${String(newest.id)} have not concluded`, failed: [] };
	const bad = bound.filter((row) => row.conclusion !== "success");
	if (bad.length > 0) return { state: "red", sha, pr: null, url: null, detail: `${String(bad.length)} job(s) of dispatched run ${String(newest.id)} did not succeed`, failed: bad.map((row) => `${row.name} (${row.conclusion ?? "no conclusion"})`) };
	return { state: "green", sha, pr: null, url: null, detail: `dispatched run ${String(newest.id)} of ${route.path} succeeded with all ${String(bound.length)} job(s) green`, failed: [] };
}

/** AND the per-workflow verdicts: every declared workflow must be satisfied by its own route. */
export function combineVerdicts(verdicts: PrCiVerdict[]): PrCiVerdict {
	const order = ["unavailable", "red", "pending", "absent", "not-applicable", "green"];
	for (const state of order) {
		const hit = verdicts.find((verdict) => verdict.state === state);
		if (hit !== undefined) return hit;
	}
	const first = verdicts[0] as PrCiVerdict;
	return { ...first, detail: verdicts.map((verdict) => verdict.detail).join("; "), failed: verdicts.flatMap((verdict) => [...verdict.failed]) };
}

/** The dispatch route for one workflow, or a typed refusal. */
export function dispatchVerdict(repo: string, sha: string, route: GateRoute, pr: number | null, url: string | null, headBranch: string | null): PrCiVerdict {
	const slug = slugOf(repo);
	if (slug === null) return { state: "unavailable", sha, pr, url, detail: "the origin is not a GitHub remote, so a dispatched run cannot be read", failed: [] };
	const verdict = dispatchForPath(repo, slug, sha, route, headBranch);
	return { ...verdict, pr, url };
}

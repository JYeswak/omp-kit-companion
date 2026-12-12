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

function ghApi(repo: string, path: string): { rc: number | null; out: string } | null {
	const seam = process.env.OMP_KIT_GH;
	try {
		const run = kitlibRunSync(seam === undefined ? ["gh", "api", path] : [seam, "api", path],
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
function treeMode(repo: string, path: string): string | null {
	const listed = gitOut(repo, ["ls-tree", "origin/main", "--", path]);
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
function localClosure(repo: string, root: string): { paths: string[] } | { why: string } {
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
			if (treeMode(repo, resolved) !== "120000") break;
			const body = gitOut(repo, ["show", `origin/main:${resolved}`]);
			if (body.rc !== 0) return { why: `origin/main has no readable ${resolved}` };
			const linked = linkPath(resolved, body.out);
			if ("why" in linked) return { why: linked.why };
			if (onPath.has(linked.path)) return { why: `${resolved} links to ${linked.path}, a symlink cycle, so the gate cannot be proven` };
			onPath.add(linked.path);
			links.push(resolved);
			resolved = linked.path;
		}
		const file = gitOut(repo, ["show", `origin/main:${resolved}`]);
		if (file.rc !== 0) return { why: `origin/main has no readable ${resolved}` };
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
			if (file.rc !== 0) return { why: `${item.path} is a directory with no action.yml or action.yaml on origin/main, so the gate cannot be proven unmodified` };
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

function stringField(value: unknown, key: string): string | null {
	if (typeof value !== "object" || value === null) return null;
	const record: Record<string, unknown> = Object.fromEntries(Object.entries(value));
	const field = record[key];
	return typeof field === "string" ? field : null;
}

function numberField(value: unknown, key: string): number | null {
	if (typeof value !== "object" || value === null) return null;
	const record: Record<string, unknown> = Object.fromEntries(Object.entries(value));
	const field = record[key];
	return typeof field === "number" ? field : null;
}

function objectField(value: unknown, key: string): Record<string, unknown> | null {
	if (typeof value !== "object" || value === null) return null;
	const field = (value as Record<string, unknown>)[key];
	return typeof field === "object" && field !== null && !Array.isArray(field)
		? field as Record<string, unknown> : null;
}

function listField(value: unknown, key: string): unknown[] | null {
	if (typeof value !== "object" || value === null) return null;
	const record: Record<string, unknown> = Object.fromEntries(Object.entries(value));
	const field = record[key];
	return Array.isArray(field) ? field : null;
}

interface RunRow { id: number; path: string; head_sha: string; conclusion: string | null; status: string; head_branch: string | null; run_number: number; created_at: string }

/**
 * Why a workflow path cannot be trusted for `sha`, or null when it can.
 *
 * `dispatchForPath` has always done this for a dispatched route. A pull_request route reaches
 * `rollupVerdict`, which reads `gh pr checks` and nothing else - so a candidate that empties the very workflow
 * it is judged by still gets that workflow's checks counted, and the module's contract ("the candidate cannot
 * edit its gate") held only on the rarer route. Both routes use this now.
 */
export function closureMismatch(repo: string, route: GateRoute, sha: string, allowMissing = false): string | null {
	const closure = localClosure(repo, route.path);
	if ("why" in closure) return closure.why;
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

/**
 * A gate transition needs both the candidate's ordinary CI and the prior policy
 * run in a separate PR context. This reader does not replace non-author review.
 * It never permits a mutable remote workflow in the ordinary closure checker.
 */
export function priorPolicyVerdict(repo: string, route: GateRoute, sha: string, pr: number, url: string | null): PrCiVerdict {
	const verdict = (state: PrCiVerdict["state"], detail: string, failed: string[] = []): PrCiVerdict =>
		({ state, sha, pr, url, detail: `prior-policy ${detail}`, failed });
	const slug = slugOf(repo);
	const wrapper = ".github/workflows/gate-transition.yml";
	if (slug?.toLowerCase() !== "jyeswak/omp-kit-companion" || route.kind !== "pr" || route.path !== ".github/workflows/ci.yml")
		return verdict("unavailable", "transition is not installed for this gate");
	const base = gitOut(repo, ["rev-parse", "origin/main"]).out.trim();
	const prior = localClosure(repo, route.path);
	if ("why" in prior || prior.paths.length !== 1 || prior.paths[0] !== route.path)
		return verdict("unavailable", "cannot authenticate the complete main CI workflow closure");
	// The candidate will become the next prior policy. Do not land a workflow
	// that would strand the installed wrapper's exact-source call.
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
	}
	const trustedWrapper = gitOut(repo, ["rev-parse", `${base}:${wrapper}`]);
	const candidateWrapper = gitOut(repo, ["rev-parse", `${sha}:${wrapper}`]);
	if (trustedWrapper.rc !== 0 || candidateWrapper.rc !== 0 || trustedWrapper.out !== candidateWrapper.out || treeMode(repo, wrapper) !== "100644")
		return verdict("unavailable", "wrapper is missing or differs from the trusted main copy");
	const wrapperSource = gitOut(repo, ["show", `${base}:${wrapper}`]);
	const expected = `${slug}/${route.path}`;
	let workflow: unknown;
	try { workflow = Bun.YAML.parse(wrapperSource.out); } catch { return verdict("unavailable", "wrapper is not readable YAML"); }
	const declaredJobs = objectField(workflow, "jobs");
	const caller = objectField(declaredJobs, "prior-policy");
	if (wrapperSource.rc !== 0 || declaredJobs === null || Object.keys(declaredJobs).length !== 1
		|| stringField(caller, "uses") !== `${expected}@main`
		|| stringField(objectField(caller, "with"), "source_sha") !== "${{ github.event.pull_request.head.sha }}"
		|| stringField(workflow, "run-name") !== "prior-policy PR ${{ github.event.pull_request.number }} ${{ github.event.pull_request.head.sha }}")
		return verdict("unavailable", "wrapper does not bind the sole main CI call to the exact PR source");
	function readApi(path: string): unknown {
		const response = ghApi(repo, `repos/${slug}/${path}`);
		if (response?.rc !== 0) return null;
		try { return JSON.parse(response.out) as unknown; } catch { return null; }
	}
	const live = readApi("git/ref/heads/main");
	const object = objectField(live, "object");
	if (stringField(live, "ref") !== "refs/heads/main" || stringField(object, "type") !== "commit" || stringField(object, "sha") !== base)
		return verdict("unavailable", "local main tracking ref does not match the provider; fetch and requalify");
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
	if (references?.length !== 1 || stringField(references[0], "path") !== `${expected}@main`
		|| stringField(references[0], "ref") !== "refs/heads/main")
		return verdict("unavailable", "provider did not bind the expected reusable workflow reference");
	if (stringField(references[0], "sha") !== base) return verdict("unavailable", "workflow revision differs from fresh main");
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

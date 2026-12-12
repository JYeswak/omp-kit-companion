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
		const remote = /uses:\s*['"]?([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/[^@'"\s]+)@([^'"\s#]+)['"]?/.exec(line);
		if (remote?.[1] && remote[2]) out.push({ kind: "remote", target: remote[1], ref: remote[2] });
	}
	return out;
}

/** Every local file a workflow reaches, transitively, depth-bounded. */
function localClosure(repo: string, root: string): { paths: string[] } | { why: string } {
	const seen = new Set<string>();
	const queue: Array<{ path: string; depth: number }> = [{ path: root, depth: 0 }];
	while (queue.length > 0) {
		const item = queue.shift() as { path: string; depth: number };
		if (seen.has(item.path)) continue;
		seen.add(item.path);
		if (item.depth >= MAX_LOCAL_DEPTH) return { why: `${item.path} nests local uses deeper than ${String(MAX_LOCAL_DEPTH)}, so the gate cannot be proven unmodified` };
		let file = gitOut(repo, ["show", `origin/main:${item.path}`]);
		if (file.rc !== 0) return { why: `origin/main has no readable ${item.path}` };
		// `uses: ./dir` names a directory, and `git show` then prints a tree listing. The action itself is
		// `dir/action.yml` or `dir/action.yaml`; without this the closure would read a listing, see no uses,
		// and quietly skip a composite action's own steps.
		if (file.out.trimEnd().split("\n")[0]?.startsWith("tree ") === true) {
			const candidates = [`${item.path}/action.yml`, `${item.path}/action.yaml`];
			file = { rc: 1, out: "" };
			for (const candidate of candidates) {
				const probe = gitOut(repo, ["show", `origin/main:${candidate}`]);
				if (probe.rc === 0) { file = probe; seen.add(candidate); break; }
			}
			if (file.rc !== 0) return { why: `${item.path} is a directory with no action.yml or action.yaml on origin/main, so the gate cannot be proven unmodified` };
		}
		for (const use of usesOf(file.out)) {
			if (use.kind === "remote") {
				if (!/^[0-9a-f]{40}$/.test(use.ref))
					return { why: `${item.path} uses ${use.target}@${use.ref}, a mutable ref, so the gate it pulls in cannot be proven` };
				continue;
			}
			queue.push({ path: use.path, depth: item.depth + 1 });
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

function listField(value: unknown, key: string): unknown[] | null {
	if (typeof value !== "object" || value === null) return null;
	const record: Record<string, unknown> = Object.fromEntries(Object.entries(value));
	const field = record[key];
	return Array.isArray(field) ? field : null;
}

interface RunRow { id: number; path: string; head_sha: string; conclusion: string | null; status: string; head_branch: string | null; run_number: number; created_at: string }

/** The dispatched run that proves this sha for one workflow path, bound to all of its own check-runs. */
function dispatchForPath(repo: string, slug: string, sha: string, route: GateRoute, headBranch: string | null): PrCiVerdict {
	const closure = localClosure(repo, route.path);
	if ("why" in closure) return { state: "unavailable", sha, pr: null, url: null, detail: closure.why, failed: [] };
	for (const path of closure.paths) {
		const trusted = gitOut(repo, ["rev-parse", `origin/main:${path}`]).out.trim();
		const candidate = gitOut(repo, ["rev-parse", `${sha}:${path}`]);
		if (trusted === "") return { state: "unavailable", sha, pr: null, url: null, detail: `origin/main has no ${path}, which ${route.path} reaches`, failed: [] };
		if (candidate.rc !== 0) return { state: "unavailable", sha, pr: null, url: null, detail: `the candidate ${sha.slice(0, 12)} does not carry ${path}`, failed: [] };
		if (candidate.out.trim() !== trusted) return { state: "unavailable", sha, pr: null, url: null, detail: `${path} differs between origin/main and ${sha.slice(0, 12)}, so the run would be judged by the candidate's own copy`, failed: [] };
	}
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

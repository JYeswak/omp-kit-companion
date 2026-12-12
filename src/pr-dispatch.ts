/**
 * PRDISPATCH1: the gate for a workflow that is deliberately not pull-request triggered.
 *
 * A private repository bounds billed minutes by running its CI only on schedule and workflow_dispatch
 * (J-2026-11-13-17). Its dispatched runs are not linked to the pull-request rollup, so `gh pr checks` reports
 * nothing and a land gated on that rollup would wait forever. The proof exists; it is attached to the run.
 *
 * Rules, in order:
 *  - every declared gate workflow must exist on origin/main and declare no `pull_request` trigger;
 *  - every file that workflow uses locally (`uses: ./...`) must have the same git blob at origin/main and at
 *    the candidate sha, so a candidate cannot edit the judge through a composite action; an unresolvable
 *    local use refuses the path;
 *  - a dispatched run of that workflow for exactly this sha, newest by run_number then created_at, decides;
 *    a newer in-progress run is pending rather than letting an older success win;
 *  - the verdict comes from a check-run whose details_url names that exact run id, never a name match;
 *  - a non-success conclusion is red, a missing or unlinked run is pending, silence is never green.
 */
import { runSync as kitlibRunSync } from "./kitlib/run.ts";
import type { PrCiVerdict } from "./pr.ts";

const decoder = new TextDecoder();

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

/** Every repository-local `uses: ./path` a workflow file names, resolved relative to the repository root. */
export function localUses(text: string): string[] {
	const paths: string[] = [];
	for (const line of text.split("\n")) {
		const match = /uses:\s*['"]?\.\/([^'"\s#]+)['"]?/.exec(line);
		if (match?.[1]) paths.push(match[1].replace(/\/+$/, ""));
	}
	return [...new Set(paths)];
}

export type DispatchGate =
	| { kind: "dispatch"; paths: string[]; names: string[]; local: string[] }
	| { kind: "none" }
	| { kind: "unavailable"; why: string };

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

/** Whether every declared gate workflow is dispatch-only, which is the only case this path covers. */
export function dispatchGate(repo: string, names: readonly string[]): DispatchGate {
	const paths: string[] = [];
	const local: string[] = [];
	for (const name of names) {
		const path = workflowPath(repo, name);
		if (path === null) return { kind: "none" };
		const blob = gitOut(repo, ["show", `origin/main:${path}`]);
		if (blob.rc !== 0) return { kind: "unavailable", why: `origin/main has no readable ${path} for the declared workflow ${name}` };
		if (workflowTriggers(blob.out).has("pull_request")) return { kind: "none" };
		paths.push(path);
		local.push(...localUses(blob.out));
	}
	if (paths.length === 0) return { kind: "none" };
	return { kind: "dispatch", paths, names: [...names], local: [...new Set(local)] };
}

function slugOf(repo: string): string | null {
	const url = gitOut(repo, ["remote", "get-url", "origin"]).out.trim();
	const match = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?$/.exec(url);
	return match === null ? null : `${match[1]}/${match[2]}`;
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

interface RunRow { id: number; path: string; head_sha: string; event: string; conclusion: string | null; status: string; head_branch: string | null; run_number: number; created_at: string }

/** The dispatched run that proves this sha, bound to its own check-run, or a typed refusal. */
export function dispatchVerdict(repo: string, sha: string, gate: { paths: string[]; names: string[]; local: string[] }, pr: number | null, url: string | null, headBranch: string | null = null): PrCiVerdict {
	const slug = slugOf(repo);
	if (slug === null) return { state: "unavailable", sha, pr, url, detail: "the origin is not a GitHub remote, so a dispatched run cannot be read", failed: [] };
	// The candidate must not be able to edit the workflow that judges it, nor any local action it uses.
	for (const path of [...gate.paths, ...gate.local]) {
		const trusted = gitOut(repo, ["rev-parse", `origin/main:${path}`]).out.trim();
		const candidate = gitOut(repo, ["rev-parse", `${sha}:${path}`]);
		if (candidate.rc !== 0)
			return { state: "unavailable", sha, pr, url, detail: `the candidate ${sha.slice(0, 12)} does not carry ${path}, so it cannot be compared with origin/main`, failed: [] };
		if (trusted === "")
			return { state: "unavailable", sha, pr, url, detail: `origin/main has no ${path}, which ${gate.names.join(", ")} uses, so the dispatch path cannot be proven`, failed: [] };
		if (candidate.out.trim() !== trusted)
			return { state: "unavailable", sha, pr, url, detail: `${path} differs between origin/main and ${sha.slice(0, 12)}, so the run would be judged by the candidate's own copy`, failed: [] };
	}
	const runs = ghApi(repo, `repos/${slug}/actions/runs?head_sha=${sha}&event=workflow_dispatch&per_page=30`);
	if (runs === null || runs.rc !== 0) return { state: "unavailable", sha, pr, url, detail: "gh api could not list dispatched runs for this commit", failed: [] };
	let parsed: unknown;
	try {
		parsed = JSON.parse(runs.out);
	} catch {
		return { state: "unavailable", sha, pr, url, detail: "gh api returned a run list that is not JSON", failed: [] };
	}
	const rows = typeof parsed === "object" && parsed !== null && "workflow_runs" in parsed ? parsed.workflow_runs : undefined;
	if (!Array.isArray(rows)) return { state: "unavailable", sha, pr, url, detail: "gh api returned no workflow_runs array", failed: [] };
	const matching: RunRow[] = [];
	for (const raw of rows) {
		const path = stringField(raw, "path");
		const id = numberField(raw, "id");
		if (path === null || id === null || !gate.paths.includes(path)) continue;
		if (stringField(raw, "head_sha") !== sha) continue;
		if (stringField(raw, "event") !== "workflow_dispatch") continue;
		// A run for the same sha on another branch proves nothing about this pull request: when GitHub
		// reports the branch, it must be the pull request's own head.
		const branch = stringField(raw, "head_branch");
		if (headBranch !== null && branch !== null && branch !== headBranch) continue;
		matching.push({
			id, path, head_sha: sha, event: "workflow_dispatch",
			conclusion: stringField(raw, "conclusion"),
			status: stringField(raw, "status") ?? "",
			head_branch: stringField(raw, "head_branch"),
			run_number: numberField(raw, "run_number") ?? 0,
			created_at: stringField(raw, "created_at") ?? "",
		});
	}
	if (matching.length === 0)
		return { state: "pending", sha, pr, url, detail: `no workflow_dispatch run of ${gate.names.join(", ")} exists for ${sha.slice(0, 12)} yet`, failed: [] };
	// Newest by run_number, then created_at: a later attempt always outranks an earlier one.
	matching.sort((left, right) => right.run_number - left.run_number || right.created_at.localeCompare(left.created_at));
	const newest = matching[0] as RunRow;
	if (newest.status !== "completed")
		return { state: "pending", sha, pr, url, detail: `dispatched run ${String(newest.id)} of ${newest.path} is still ${newest.status || "running"}, which outranks an older success`, failed: [] };
	const checkRuns = ghApi(repo, `repos/${slug}/commits/${sha}/check-runs`);
	if (checkRuns === null || checkRuns.rc !== 0) return { state: "unavailable", sha, pr, url, detail: "gh api could not read check-runs for this commit", failed: [] };
	let boundConclusion: string | null = null;
	let boundName = "check";
	let bound = false;
	try {
		const listed: unknown = JSON.parse(checkRuns.out);
		const items = typeof listed === "object" && listed !== null && "check_runs" in listed ? listed.check_runs : undefined;
		for (const raw of Array.isArray(items) ? items : []) {
			const details = stringField(raw, "details_url") ?? "";
			if (!details.includes(`/actions/runs/${String(newest.id)}`)) continue;
			boundConclusion = stringField(raw, "conclusion");
			boundName = stringField(raw, "name") ?? "check";
			bound = true;
			break;
		}
	} catch {
		return { state: "unavailable", sha, pr, url, detail: "gh api returned check-runs that are not JSON", failed: [] };
	}
	if (!bound)
		return { state: "pending", sha, pr, url, detail: `dispatched run ${String(newest.id)} has no check-run linking it to ${sha.slice(0, 12)}`, failed: [] };
	if (boundConclusion === "success")
		return { state: "green", sha, pr, url, detail: `dispatched run ${String(newest.id)} of ${newest.path} succeeded, bound to its check-run`, failed: [] };
	return { state: "red", sha, pr, url, detail: `dispatched run ${String(newest.id)} of ${newest.path} concluded ${boundConclusion ?? "without a conclusion"}`, failed: [boundName] };
}

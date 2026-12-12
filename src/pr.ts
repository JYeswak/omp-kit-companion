/** PRBRANCH1 (ompkit-y6j5k.2, J-2026-12-11-34): every change is a pushed branch with a pull request,
 * and hosted fast CI runs on that pull request's exact commit before land. This module is the one
 * implementation of both halves: `omp-kit pr open` publishes the candidate to the seat's own
 * `wip/<agent>/<bead-slug>` branch and opens or updates the pull request, and `land --exact-parent`
 * reads that pull request's CI conclusion for the exact commit through `prCiForCommit`.
 *
 * Nothing here talks to GitHub except through `gh`, and nothing here writes to the repository except
 * the local evidence ledger under `<git-dir>/omp-kit/pr-ci.jsonl`.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { run as kitlibRun, runSync as kitlibRunSync } from "./kitlib/run.ts";
import { wipBranchFor } from "./wip-branch.ts";
import { githubRepo } from "./ci-cache.ts";
import { changedWorkflowPaths, judgeCandidateWorkflows, type RunnerPolicyVerdict } from "./runner-policy.ts";
import { scanWorkflow, workflowPaths, type WorkflowScan } from "./workflow-scan.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";

const decoder = new TextDecoder();

export type PrCiState = "green" | "pending" | "red" | "absent" | "unavailable" | "not-applicable";

export interface PrCiVerdict {
	state: PrCiState;
	sha: string;
	pr: number | null;
	url: string | null;
	detail: string;
	failed: readonly string[];
}

interface GhRun { rc: number | null; stdout: Uint8Array; stderr: Uint8Array }

// Static lookup tables: a membership test over a fixed vocabulary.
const FAILED_CONCLUSIONS: Record<string, true> = {
	FAILURE: true, CANCELLED: true, TIMED_OUT: true, ACTION_REQUIRED: true, STARTUP_FAILURE: true, STALE: true,
};

function gitOut(repo: string, args: readonly string[], deadlineS = 60): { rc: number | null; out: string } {
	try {
		const run = kitlibRunSync(["git", ...args], { cwd: repo, deadline_s: deadlineS, max_output_bytes: 8 * 1024 * 1024 });
		return { rc: run.rc, out: decoder.decode(run.stdout) };
	} catch {
		return { rc: 127, out: "" };
	}
}

export function repositoryAt(start: string): string | null {
	const run = gitOut(start, ["rev-parse", "--show-toplevel"]);
	const root = run.out.trim();
	return run.rc === 0 && root.startsWith("/") ? root : null;
}

function refusal(code: CliResult["code"], error: { code: string; message: string; remediation: string }, data: Record<string, unknown> = {}): CliResult {
	return { code, data: { overall: "REFUSED", ...data }, errors: [error], verification: "UNVERIFIED" };
}

/** sha256 over the candidate's complete binary diff against its merge base, so the pull-request body
 * names the same bytes a reviewer signs. */
export function candidateDigest(repo: string, sha: string, base = "main"): string | null {
	const merge = gitOut(repo, ["merge-base", `origin/${base}`, sha]);
	const mergeBase = merge.out.trim();
	if (merge.rc !== 0 || mergeBase === "") return null;
	try {
		const run = kitlibRunSync(["git", "diff", "--binary", "--full-index", mergeBase, sha], { cwd: repo, deadline_s: 120, max_output_bytes: 64 * 1024 * 1024 });
		if (run.rc !== 0 || run.timed_out || run.killed) return null;
		return createHash("sha256").update(run.stdout).digest("hex");
	} catch {
		return null;
	}
}

function inheritedEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (typeof value === "string") env[key] = value;
	return env;
}

/** PRBRANCH1 fix (Amber, 2026-12-12): land runs this read on its critical path inside a 60 s bound, so
 * every gh call gets 20 s and the worst case (view + checks) stays under it. */
const GH_CALL_DEADLINE_S = 20;

function gh(repo: string, args: readonly string[], deadlineS = GH_CALL_DEADLINE_S): GhRun | null {
	// OMP_KIT_GH names the GitHub CLI binary; tests point it at a stub so no run reaches GitHub.
	// The env is passed explicitly: kitlib hands `env: undefined` to Bun, which starts the child with
	// an empty environment, and gh needs its token and config paths from the caller.
	try {
		const run = kitlibRunSync([process.env.OMP_KIT_GH ?? "gh", ...args], { cwd: repo, deadline_s: deadlineS, max_output_bytes: 8 * 1024 * 1024, env: inheritedEnv() });
		return { rc: run.rc, stdout: run.stdout, stderr: run.stderr };
	} catch {
		return null;
	}
}

function parseJson(bytes: Uint8Array): unknown {
	try {
		return JSON.parse(decoder.decode(bytes));
	} catch {
		return undefined;
	}
}

/** The fleet's CI workflow is `.github/workflows/ci.yml`; `gh pr checks` reports its `name:` value. */
function isCiWorkflow(workflow: string): boolean {
	const name = workflow.trim().toLowerCase();
	return name === "ci" || name === "ci.yml" || name.endsWith("/ci.yml") || name.endsWith("/ci.yaml") || name === "ci.yaml";
}

function rowObject(row: unknown): Record<string, unknown> | null {
	return typeof row === "object" && row !== null && !Array.isArray(row) ? Object.fromEntries(Object.entries(row)) : null;
}

/** The pull request whose head is exactly this commit, read from GitHub. `absent` when no pull request
 * carries the commit; `unavailable` when `gh` cannot answer (missing, unauthenticated, offline). */
export function prForCommit(repo: string, sha: string): { pr: number; url: string | null } | { kind: "absent"; moved?: boolean } | { kind: "unavailable"; why: string } {
	const listed = gh(repo, ["pr", "list", "--state", "all", "--search", sha, "--limit", "20", "--json", "number,url,headRefOid"]);
	if (listed === null) return { kind: "unavailable", why: "the gh binary could not be started" };
	if (listed.rc !== 0) return { kind: "unavailable", why: `gh pr list exited ${String(listed.rc)}: ${decoder.decode(listed.stderr).trim().slice(0, 200) || "no stderr"}` };
	const parsed = parseJson(listed.stdout);
	if (!Array.isArray(parsed)) return { kind: "unavailable", why: "gh pr list did not return a JSON array" };
	let sawOtherHead = false;
	for (const row of parsed) {
		const record = rowObject(row);
		if (record === null) continue;
		if (record.headRefOid !== sha) { sawOtherHead = true; continue; }
		const number = record.number;
		return { pr: typeof number === "number" ? number : -1, url: typeof record.url === "string" ? record.url : null };
	}
	// A pull request that used to carry this commit and now heads another is not "no pull request": the
	// bootstrap exception is for a commit no pull request carries yet, so the difference matters.
	return sawOtherHead ? { kind: "absent", moved: true } : { kind: "absent" };
}

/** The pull request's CI conclusion for the exact commit. The verdict is green only when the pull
 * request heads exactly this commit on main and the CI workflow's own checks have all passed: a missing
 * head or base is unavailable, a check from another workflow neither fails nor finishes it, and silence
 * is pending, never green. */
export function prCiForCommit(repo: string, sha: string): PrCiVerdict {
	// Only a GitHub origin can carry pull-request CI, and the lookup costs a network round trip. A fixture
	// repository with a local origin answers immediately instead of spawning gh; an explicit OMP_KIT_GH is
	// the seam tests use to exercise the real classifications.
	const origin = gitOut(repo, ["remote", "get-url", "origin"]).out.trim();
	const onGitHub = /(?:^|[/:@])github\.com[/:]/.test(origin);
	// J-2026-12-11-34 governs GitHub pull-request CI, and a non-GitHub origin cannot carry one. A fixture
	// declares that scope explicitly (OMP_KIT_PR_CI_SCOPE=not-applicable, set by the test helpers for an
	// isolated local bare remote); anything else still reads as unavailable and land refuses. The seam is
	// ignored on a GitHub origin, so it can never waive a real repository.
	if (!onGitHub && process.env.OMP_KIT_GH === undefined) {
		if (process.env.OMP_KIT_PR_CI_SCOPE === "not-applicable")
			return { state: "not-applicable", sha, pr: null, url: null, detail: `the origin ${origin === "" ? "(none)" : origin} is not a GitHub remote and declares no pull-request CI`, failed: [] };
		return { state: "unavailable", sha, pr: null, url: null, detail: `the origin ${origin === "" ? "(none)" : origin} is not a GitHub remote, so no pull-request CI can be read`, failed: [] };
	}
	const found = prForCommit(repo, sha);
	if ("kind" in found) {
		const moved = found.kind === "absent" && found.moved === true;
		return {
			state: found.kind === "absent" ? "absent" : "unavailable",
			// -1 marks a pull request that exists but no longer heads this commit, so callers can tell it from
			// a commit no pull request carries yet (the only bootstrap case).
			sha, pr: moved ? -1 : null, url: null,
			detail: found.kind === "absent" ? (moved ? `a pull request carries ${sha.slice(0, 12)}'s branch but now heads another commit` : `no pull request carries ${sha.slice(0, 12)}`) : found.why,
			failed: [],
		};
	}
	const view = gh(repo, ["pr", "view", String(found.pr), "--json", "headRefOid,baseRefName,url"]);
	if (view === null) return { state: "unavailable", sha, pr: found.pr, url: found.url, detail: "the gh binary could not be started", failed: [] };
	if (view.rc !== 0) return { state: "unavailable", sha, pr: found.pr, url: found.url, detail: `gh pr view exited ${String(view.rc)}`, failed: [] };
	const parsed = rowObject(parseJson(view.stdout));
	if (parsed === null) return { state: "unavailable", sha, pr: found.pr, url: found.url, detail: "gh pr view did not return a JSON object", failed: [] };
	// The reading must name the exact commit and the trunk it would land on. A missing head is not "any
	// head": without it the verdict cannot be tied to this candidate, so it is unavailable, not green.
	const head = parsed.headRefOid;
	if (typeof head !== "string" || head === "")
		return { state: "unavailable", sha, pr: found.pr, url: found.url, detail: "gh pr view did not report the pull request head, so the CI reading cannot be tied to this commit", failed: [] };
	if (head !== sha)
		return { state: "absent", sha, pr: found.pr, url: found.url, detail: `pull request ${String(found.pr)} now heads ${head.slice(0, 12)}, not ${sha.slice(0, 12)}`, failed: [] };
	if (parsed.baseRefName !== "main")
		return { state: "unavailable", sha, pr: found.pr, url: found.url, detail: `pull request ${String(found.pr)} targets ${typeof parsed.baseRefName === "string" ? parsed.baseRefName : "(no base)"}, not main`, failed: [] };
	// Scope the verdict to the CI workflow's own checks. The rollup mixes every workflow, so unrelated
	// settled jobs used to read as green; `gh pr checks` names the workflow, and only that workflow's
	// checks decide this verdict.
	const checks = gh(repo, ["pr", "checks", String(found.pr), "--json", "name,state,bucket,workflow"]);
	if (checks === null) return { state: "unavailable", sha, pr: found.pr, url: found.url, detail: "the gh binary could not be started for pr checks", failed: [] };
	if (checks.rc !== 0) return { state: "unavailable", sha, pr: found.pr, url: found.url, detail: `gh pr checks exited ${String(checks.rc)}`, failed: [] };
	const rows = parseJson(checks.stdout);
	if (!Array.isArray(rows)) return { state: "unavailable", sha, pr: found.pr, url: found.url, detail: "gh pr checks did not return a JSON array", failed: [] };
	const failed: string[] = [];
	let unsettled = 0;
	let ciRows = 0;
	let passed = 0;
	for (const raw of rows) {
		const row = rowObject(raw);
		// A malformed row is not a pass: it makes the reading unavailable rather than silently dropped.
		if (row === null) return { state: "unavailable", sha, pr: found.pr, url: found.url, detail: "gh pr checks returned a row that is not an object", failed: [] };
		if (!isCiWorkflow(typeof row.workflow === "string" ? row.workflow : "")) continue;
		ciRows++;
		const name = typeof row.name === "string" ? row.name : "unnamed check";
		const bucket = typeof row.bucket === "string" ? row.bucket : "";
		if (bucket === "cancel") failed.push(`${name} (cancelled; re-run required)`);
		else if (bucket === "fail" || FAILED_CONCLUSIONS[bucket] === true) failed.push(name);
		// A skipped job is settled and cannot fail: a path-filtered or conditional job would otherwise hold a
		// pull request pending forever, and the bootstrap exception cannot rescue a head that has a pull request.
		else if (bucket === "pass" || bucket === "skipping") { if (bucket === "pass") passed++; }
		else unsettled++;
	}
	if (failed.length > 0) return { state: "red", sha, pr: found.pr, url: found.url, detail: `${String(failed.length)} CI check(s) failed`, failed };
	if (ciRows === 0) return { state: "pending", sha, pr: found.pr, url: found.url, detail: "the CI workflow has not reported a check on this pull request yet", failed };
	if (unsettled > 0) return { state: "pending", sha, pr: found.pr, url: found.url, detail: `${String(unsettled)} CI check(s) still running`, failed };
	// Every CI job skipped is not a pass: some job in the workflow must actually have run.
	if (passed === 0) return { state: "pending", sha, pr: found.pr, url: found.url, detail: "every CI check is skipped, so nothing has verified this commit", failed };
	return { state: "green", sha, pr: found.pr, url: found.url, detail: `all ${String(ciRows)} CI check(s) settled (${String(passed)} passed)`, failed };
}

/** Append the verdict to the local evidence ledger so a landed commit carries the reading it was
 * gated on, and a later incident can say what land saw. */
export function recordPrCi(repo: string, verdict: PrCiVerdict, outcome: string, bootstrap?: { decision: string }): string | null {
	const dirRun = gitOut(repo, ["rev-parse", "--git-common-dir"]);
	const gitDir = dirRun.out.trim();
	if (dirRun.rc !== 0 || gitDir === "") return null;
	const dir = join(resolve(repo, gitDir), "omp-kit");
	try {
		mkdirSync(dir, { recursive: true });
		const path = join(dir, "pr-ci.jsonl");
		appendFileSync(path, `${JSON.stringify({ at: new Date().toISOString(), outcome, ...verdict, ...(bootstrap === undefined ? {} : { bootstrap: bootstrap.decision }) })}\n`);
		return path;
	} catch {
		return null;
	}
}

/** The `OWNER/REPO` of the repository's `origin` AS A PUSH REACHES IT, for the GitHub API. `null` when a
 * destination is not a GitHub remote, when the destinations disagree, or when there is none: the policy then
 * reads unknown visibility, which refuses a paid-OS candidate rather than guessing.
 *
 * The destinations are git's OWN resolution, `git remote get-url --push --all origin`, not the raw config:
 * that command applies `url.<base>.pushInsteadOf` and `insteadOf` rewrites (and `remote.pushDefault` is not
 * involved because the push names `origin`), so a repository whose push is redirected to a mirror is judged by
 * the mirror. A rewritten destination is usually a local path, which `githubRepo` refuses, so the answer is
 * unknown rather than the free-looking url it was rewritten from. */
export function originSlug(repo: string, resolve: (repo: string) => string[] = pushDestinations): string | null {
	// Every destination must name the SAME GitHub repository: judging one slug while the push reaches another
	// is exactly the admission this rule exists to stop.
	let slug: string | null = null;
	for (const destination of resolve(repo)) {
		const parsed = githubRepo(destination);
		if (parsed === null) return null;
		if (slug === null) slug = parsed;
		else if (slug.toLowerCase() !== parsed.toLowerCase()) return null;
	}
	return slug;
}

/** Git's own push destinations for `origin`, in order, already rewritten through `insteadOf`/`pushInsteadOf`.
 * An unresolvable remote is an empty list, which `originSlug` reads as unknown. */
export function pushDestinations(repo: string): string[] {
	const read = gitOut(repo, ["remote", "get-url", "--push", "--all", "origin"]);
	return read.rc === 0 ? read.out.split("\n").map((line) => line.trim()).filter((line) => line !== "") : [];
}
/** How many reusable-workflow hops a candidate's runner policy follows before it refuses the chain. */
const MAX_REUSABLE_DEPTH = 4;

/** The push-destination resolver `pr open` uses. Production reads git's own resolution; a test may replace it
 * when the fixture redirects the push itself (a local bare repository), which the real resolver correctly
 * refuses, so the test can exercise the rest of the verb. Scoped to this process: nothing persists it. */
let originResolver: (repo: string) => string[] = pushDestinations;

/** Replace the push-destination resolver for this process (tests only); `null` restores the production one, so
 * the parameter is a resolver or null, never a resolver that could hand `originSlug` a null destination list. */
export function setOriginResolverForTests(resolve: ((repo: string) => string[]) | null): void {
	originResolver = resolve ?? pushDestinations;
}

/** CIBILL1: the runner policy of the workflow files this candidate changes against `origin/<base>`.
 *
 * The files are read from the candidate commit (`git show <sha>:<path>`), so the labels judged are the ones
 * the pushed commit would actually run. A repository with no merge base still gets judged, on every workflow
 * file the commit carries: an unreadable comparison is not an admitted candidate. */
export function candidateRunnerPolicy(repo: string, sha: string, base = "main", resolve: (repo: string) => string[] = originResolver): RunnerPolicyVerdict {
	const merge = gitOut(repo, ["merge-base", `origin/${base}`, sha]);
	const mergeBase = merge.out.trim();
	const changed = merge.rc === 0 && mergeBase !== ""
		? gitOut(repo, ["diff", "--name-status", "-z", mergeBase, sha, "--", ".github/workflows"])
		: null;
	let paths: string[];
	if (changed !== null && changed.rc === 0) paths = changedWorkflowPaths(changed.out.split("\0"));
	else {
		// No merge base (or an unreadable diff): judge every workflow the commit carries rather than none.
		const tree = gitOut(repo, ["ls-tree", "-r", "--name-only", sha, "--", ".github/workflows"]);
		paths = tree.rc === 0 ? workflowPaths(tree.out) : [];
	}
	// A reusable-workflow call (`uses: ./.github/workflows/x.yml`) runs the called workflow's runners, so that
	// workflow is judged too, at the SAME candidate commit. A call this reader cannot follow locally (another
	// repository, or a GitHub path) is named as unjudged and refused by the policy. The depth bound and the
	// visited set stop a mutual call from looping.
	const workflows: { path: string; scan: WorkflowScan }[] = [];
	const unjudged: { path: string; why: string }[] = [];
	const visited = new Set<string>();
	const queue = [...paths];
	let depth = 0;
	while (queue.length > 0 && depth < MAX_REUSABLE_DEPTH) {
		const next: string[] = [];
		for (const path of queue) {
			if (visited.has(path)) continue;
			visited.add(path);
			const shown = gitOut(repo, ["show", `${sha}:${path}`]);
			// A deletion leaves no text and no runner to judge; a failed read of an extant path is named by the scan.
			if (shown.rc !== 0) continue;
			const scan = scanWorkflow(shown.out);
			workflows.push({ path, scan });
			for (const call of scan.calls) {
				if (call.path === null) unjudged.push({ path, why: `job ${call.job} calls the reusable workflow ${call.uses}, which is not a same-repository ./.github/workflows file this verb can judge at the candidate commit` });
				else if (!visited.has(call.path)) next.push(call.path);
			}
		}
		queue.length = 0;
		queue.push(...next);
		depth++;
	}
	for (const leftover of queue) unjudged.push({ path: leftover, why: `the reusable-workflow chain from ${leftover} is deeper than ${String(MAX_REUSABLE_DEPTH)} workflows` });
	for (const entry of unjudged) workflows.push({ path: entry.path, scan: { statements: [], calls: [], unsupported: [entry.why], syntax: null } });
	// The visibility read is the same `gh` seam the pull-request reading uses, so a test stub covers it and a
	// fixture repository with nothing to judge never spawns gh at all.
	const ghFor = (args: readonly string[]): { rc: number | null; stdout: string } | null => {
		const run = gh(repo, args);
		return run === null ? null : { rc: run.rc, stdout: decoder.decode(run.stdout) };
	};
	// The API takes an OWNER/REPO slug, never the checkout path: `gh api repos/<path>` answers 404 and would
	// read as unknown visibility, refusing every macOS candidate.
	return judgeCandidateWorkflows(workflows, { gh: ghFor, repo: originSlug(repo, resolve) ?? "" });
}

/** `omp-kit pr open --bead <id> [--reviewer NAME] [--agent NAME] [--base main] [--repo PATH]`.
 * Pushes the exact HEAD commit to `refs/heads/wip/<agent>/<bead-slug>` and opens or updates the pull
 * request that carries it, with the bead, reviewer and digest in the body. */
export async function prOpenCommand(request: ParsedCommand): Promise<CliResult> {
	const flag = (name: string): string | undefined => {
		const value = request.flags.get(name);
		return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
	};
	const repo = repositoryAt(flag("--repo") ?? process.cwd());
	if (repo === null) return refusal(2, { code: "PR_REPOSITORY_REQUIRED", message: "The target directory is not inside a Git repository", remediation: "Run `omp-kit pr open` inside a checkout or pass --repo PATH." });
	const bead = flag("--bead");
	if (bead === undefined) return refusal(2, { code: "PR_BEAD_REQUIRED", message: "`pr open` needs the bead its pull request records", remediation: "Pass --bead <id>." });
	// PRBRANCH1 rework: the publishing identity is the caller's own AGENT_NAME, never a flag. Its internal
	// push is spawned by omp-kit, so the tool-call guard cannot see it; a flag that renamed the prefix would
	// let one seat publish under another seat's branch.
	const agent = process.env.AGENT_NAME?.trim();
	const base = flag("--base") ?? "main";
	// The branch suffix defaults to the bead. --slug exists so a rework can be pushed without force (a
	// rewritten candidate cannot fast-forward the reviewed branch) while the prefix stays the caller's own.
	const slug = flag("--slug") ?? bead;
	const branch = wipBranchFor(agent, slug);
	if (branch === undefined) return refusal(2, { code: "PR_BRANCH_UNNAMEABLE", message: `The bead ${bead} or the seat identity ${agent ?? "(unset)"} cannot form a wip/<agent>/<bead-slug> branch`, remediation: "Set AGENT_NAME and pass a bead id (or --slug) that reduces to [a-z0-9._-]." });
	const status = gitOut(repo, ["status", "--porcelain", "--untracked-files=no"]);
	if (status.rc !== 0) return refusal(2, { code: "PR_REPOSITORY_UNREADABLE", message: "The working tree could not be read", remediation: "Repair the repository and retry; nothing was pushed." });
	if (status.out.trim() !== "") return refusal(2, { code: "PR_DIRTY_TREE", message: "The working tree has uncommitted tracked changes, so the pushed branch would not be the commit it names", remediation: "Commit or stash your changes, then run `omp-kit pr open` again; nothing was pushed." });
	const head = gitOut(repo, ["rev-parse", "HEAD"]);
	const sha = head.out.trim();
	if (head.rc !== 0 || !/^[0-9a-f]{40,64}$/.test(sha)) return refusal(2, { code: "PR_CANDIDATE_UNREADABLE", message: "HEAD is not a readable commit", remediation: "Commit your change first; nothing was pushed." });
	// CIBILL1 (J-2026-12-12-07): the pull request this verb pushes is what makes hosted CI run, so the
	// candidate's workflow labels are judged here, before the push: a larger or paid-OS runner in a
	// repository that is not public is refused by name instead of becoming a bill.
	const policy = candidateRunnerPolicy(repo, sha, base);
	// An admitted candidate may still carry a named warning (an unresolvable label on a public user-owned
	// repository, where only free standard runners can run): it is printed with the push, not swallowed.
	for (const warning of policy.warnings) console.error(`omp-kit pr open: WARNING ${warning}`);
	if (policy.state !== "admitted")
		return refusal(2, {
			code: policy.code ?? "RUNNER_POLICY_REFUSED",
			message: `The candidate would run hosted CI outside the standard-runner allowlist: ${policy.detail}`,
			remediation: policy.state === "unavailable"
				? "Read the repository visibility (`gh auth status`, then retry): a macOS or Windows label is admitted only on a known public repository. Nothing was pushed."
				: "Use a standard Linux GitHub-hosted runner for the pull request's CI, or make the repository public; larger runners are billed even on public repositories. Nothing was pushed.",
		}, { runner_policy: { state: policy.state, visibility: policy.visibility, owner: policy.owner, warnings: policy.warnings, findings: policy.findings } });
	const pushed = await kitlibRun(["git", "push", "origin", `HEAD:${branch}`], { cwd: repo, deadline_s: 300, max_output_bytes: 1 << 20 });
	if (pushed.rc !== 0) return refusal(2, { code: "PR_PUSH_REFUSED", message: `The candidate was not pushed to ${branch}: ${decoder.decode(pushed.stderr).trim().slice(0, 400) || `git exited ${String(pushed.rc)}`}`, remediation: "Resolve the push refusal (the branch is fast-forward-only; no force is performed here) and retry." }, { branch, sha });
	const digest = candidateDigest(repo, sha, base);
	const reviewer = flag("--reviewer") ?? "none recorded";
	const subject = gitOut(repo, ["show", "-s", "--format=%s", sha]).out.trim() || bead;
	const body = [
		`Bead: ${bead}`,
		`Reviewer: ${reviewer}`,
		`Candidate: ${sha}`,
		`Digest: ${digest === null ? `unavailable (no merge base with origin/${base})` : digest}`,
		`Agent: ${agent ?? "unset"}`,
		"",
		"Hosted CI on this pull request's exact commit is the pre-land gate (J-2026-12-11-34);",
		"landing still goes through `omp-kit land --exact-parent`.",
	].join("\n");
	const title = `[${bead}] ${subject}`.slice(0, 240);
	const existing = gh(repo, ["pr", "list", "--head", branch, "--state", "open", "--json", "number,url"]);
	if (existing === null || existing.rc !== 0) return refusal(2, { code: "PR_GH_UNAVAILABLE", message: `The branch was pushed, but gh could not list pull requests: ${existing === null ? "the gh binary could not be started" : decoder.decode(existing.stderr).trim().slice(0, 300) || `gh exited ${String(existing.rc)}`}`, remediation: "Restore `gh auth` and retry; the pushed branch is untouched and the verb will update the same pull request." }, { branch, sha });
	const open = parseJson(existing.stdout);
	if (!Array.isArray(open)) return refusal(2, { code: "PR_GH_UNAVAILABLE", message: "gh pr list did not return a JSON array", remediation: "Restore the GitHub CLI and retry; the pushed branch is untouched." }, { branch, sha });
	let reuse: { number: number; url: string | null } | undefined;
	for (const raw of open) {
		const record = rowObject(raw);
		if (record !== null && typeof record.number === "number") { reuse = { number: record.number, url: typeof record.url === "string" ? record.url : null }; break; }
	}
	const written = reuse === undefined
		? gh(repo, ["pr", "create", "--base", base, "--head", branch, "--title", title, "--body", body])
		: gh(repo, ["pr", "edit", String(reuse.number), "--title", title, "--body", body]);
	if (written === null || written.rc !== 0) return refusal(2, { code: "PR_WRITE_REFUSED", message: `The branch ${branch} was pushed, but the pull request was not ${reuse === undefined ? "created" : "updated"}: ${written === null ? "the gh binary could not be started" : decoder.decode(written.stderr).trim().slice(0, 400) || `gh exited ${String(written.rc)}`}`, remediation: "Restore `gh auth` and run the verb again; it reuses the same branch and pull request." }, { branch, sha });
	const printed = decoder.decode(written.stdout).trim().split("\n").filter(Boolean).pop();
	// `gh pr create` prints the new pull request's URL, so its number is read back from that URL when the
	// verb created one; an update keeps the number it already had.
	const created = /\/(?:pull|pulls)\/(\d+)\b/.exec(printed ?? "");
	return {
		code: 0,
		data: {
			overall: "PUSHED", branch, sha, digest, base,
			...(policy.warnings.length === 0 ? {} : { warnings: policy.warnings }),
			pr: { number: reuse?.number ?? (created === null ? null : Number(created[1])), url: printed ?? reuse?.url ?? null },
		},
		verification: "UNVERIFIED",
	};
}

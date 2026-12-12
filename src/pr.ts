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

/** The head branch as `gh pr list --head` wants it: short, never the ref form the push names. */
function shortBranch(branch: string): string {
	return branch.startsWith("refs/heads/") ? branch.slice("refs/heads/".length) : branch;
}

export type PrLookup =
	| { reuse: { number: number; url: string | null } | undefined }
	| { refusal: CliResult };

/**
 * PRREOPEN1: find the one open pull request this push should update, or refuse.
 *
 * A missing match is not "no pull request" on its own: the branch query and the head-commit query must both
 * be readable, and the set they agree on must hold at most one record targeting the requested base. Anything
 * else is a refusal, never a create and never an edit of somebody else's pull request.
 *
 * `gh pr list --search <sha>` matches any pull request that CONTAINS the commit, so a hit is only this
 * push's pull request when its own head is this commit; a stacked pull request (one built on top of this
 * branch) otherwise looks like a second match and refuses a legitimate refresh, and a commit that merely
 * appears inside somebody else's branch would hand back their pull request to edit.
 */
export function prLookup(repo: string, branch: string, sha: string, base: string): PrLookup {
	const short = shortBranch(branch);
	const fields = "number,url,baseRefName,headRefOid,headRefName";
	const byBranch = gh(repo, ["pr", "list", "--head", short, "--state", "open", "--json", fields]);
	if (byBranch === null || byBranch.rc !== 0)
		return { refusal: refusal(2, { code: "PR_GH_UNAVAILABLE", message: `The branch was pushed, but gh could not list pull requests: ${byBranch === null ? "the gh binary could not be started" : decoder.decode(byBranch.stderr).trim().slice(0, 300) || `gh exited ${String(byBranch.rc)}`}`, remediation: "Restore `gh auth` and retry; the pushed branch is untouched and the verb will update the same pull request." }, { branch, sha }) };
	const branchRows = parseJson(byBranch.stdout);
	if (!Array.isArray(branchRows))
		return { refusal: refusal(2, { code: "PR_GH_UNAVAILABLE", message: "gh pr list did not return a JSON array", remediation: "Restore the GitHub CLI and retry; the pushed branch is untouched." }, { branch, sha }) };
	// The commit query is the belt to the branch query's braces: a pull request whose head GitHub reports
	// under another ref still names this commit, but only because that commit is IN it.
	const byCommit = gh(repo, ["pr", "list", "--state", "open", "--search", sha, "--limit", "20", "--json", fields]);
	if (byCommit === null || byCommit.rc !== 0)
		return { refusal: refusal(2, { code: "PR_GH_UNAVAILABLE", message: "gh could not search open pull requests for the commit, so the update could not be made unambiguous", remediation: "Restore `gh auth` and retry; nothing was created or edited." }, { branch, sha }) };
	const commitRows = parseJson(byCommit.stdout);
	if (!Array.isArray(commitRows))
		return { refusal: refusal(2, { code: "PR_GH_UNAVAILABLE", message: "gh pr list --search did not return a JSON array", remediation: "Restore the GitHub CLI and retry; nothing was created or edited." }, { branch, sha }) };

	// Malformed is a refusal, not a skip: "both answers must be readable" cannot be satisfied by ignoring the
	// rows that do not parse, and a skipped row is how a real match disappears.
	type Row = { number: number; url: string | null; base: string | null };
	const rowsOf = (raw: unknown[], what: string): Row[] | CliResult => {
		const out: Row[] = [];
		for (const item of raw) {
			const record = rowObject(item);
			if (record === null || typeof record.number !== "number")
				return refusal(2, { code: "PR_GH_UNAVAILABLE", message: `gh pr list (${what}) returned a row without a numeric pull request number, so the update could not be made unambiguous`, remediation: "Restore the GitHub CLI and retry; nothing was created or edited." }, { branch, sha });
			out.push({
				number: record.number,
				url: typeof record.url === "string" ? record.url : null,
				base: typeof record.baseRefName === "string" ? record.baseRefName : null,
			});
		}
		return out;
	};
	const branchFound = rowsOf(branchRows, short);
	if (!Array.isArray(branchFound)) return { refusal: branchFound };
	const commitFound = rowsOf(commitRows, "commit search");
	if (!Array.isArray(commitFound)) return { refusal: commitFound };

	const seen = new Map<number, Row>();
	const conflicts: string[] = [];
	for (const [rows, what] of [[branchFound, "branch"], [commitFound, "commit"]] as const) {
		for (const row of rows) {
			const prior = seen.get(row.number);
			if (prior !== undefined) {
				// The same pull request reported with two different bases is evidence the two answers do not
				// describe one record, so neither is trusted.
				if (prior.base !== row.base) conflicts.push(`#${String(row.number)} is ${prior.base ?? "(no base)"} by ${what === "commit" ? "branch" : "commit"} and ${row.base ?? "(no base)"} by ${what}`);
				continue;
			}
			seen.set(row.number, row);
		}
	}
	if (conflicts.length > 0)
		return { refusal: refusal(2, { code: "PR_AMBIGUOUS", message: `The branch and commit queries disagree about the same pull request: ${conflicts.join("; ")}`, remediation: "Retry once the pull request is consistent; nothing was created or edited." }, { branch, sha }) };
	// The branch query is authoritative: it asks GitHub for the pull requests whose head branch is this one.
	// A hit the commit search added is only corroboration, and it must describe the same branch and the same
	// head, or it is somebody else's pull request - a stacked branch, another seat publishing the identical
	// commit, or a row GitHub did not report a head for. Any of those is a refusal: dropping the hit could
	// create a duplicate, and keeping it would edit another seat's title and body.
	const branchNumbers = new Set(branchFound.map((row) => row.number));
	for (const number of [...seen.keys()]) {
		if (branchNumbers.has(number)) continue;
		const head = commitHead(commitRows, number);
		const headBranch = commitHeadBranch(commitRows, number);
		if (head === sha && headBranch === short) continue;
		// Three outcomes, and the difference between them is the whole point of asking twice:
		//  - the branch query named our pull request: the stray hit is somebody else's (a stacked branch);
		//    drop it and refresh ours.
		//  - the hit's head is ANOTHER commit on another branch: it merely contains our commit. Nobody has a
		//    pull request for our branch, so the verb should create one. Refusing here would strand the first
		//    PR for any commit that already sits inside somebody else's open PR, and the remediation could
		//    not fix it: `--slug` renames the branch, and the commit search finds the same PR again.
		//  - the hit's head IS our commit on another branch (they published the identical commit), or GitHub
		//    reported no head at all: there is no safe answer. Adopting edits their pull request and creating
		//    could duplicate one GitHub already holds, so refuse and name what the operator must do.
		if (branchNumbers.size === 1) { seen.delete(number); continue; }
		if (head !== null && head !== sha && headBranch !== null) { seen.delete(number); continue; }
		return {
			refusal: refusal(2, {
				code: "PR_AMBIGUOUS",
				message: `Pull request ${String(number)} carries ${sha.slice(0, 12)} but its head is ${headBranch ?? "(no branch reported)"}${head === null ? " with no head commit" : ""}, not ${short}; refusing to reuse or edit it`,
				remediation: `Close or reuse pull request ${String(number)}: it already carries ${sha.slice(0, 12)} on ${headBranch ?? "another branch"}, and no new pull request can be opened for that commit. Nothing was created or edited.`,
			}, { branch, sha }),
		};
	}
	if (seen.size === 0) return { reuse: undefined };
	if (seen.size > 1)
		return { refusal: refusal(2, { code: "PR_AMBIGUOUS", message: `${String(seen.size)} open pull requests match ${short} or ${sha.slice(0, 12)}; refusing to pick one`, remediation: "Close the duplicate, or rerun with `--slug` naming a free branch; nothing was created or edited." }, { branch, sha }) };
	const only = [...seen.values()][0] as Row;
	if (only.base !== base)
		return { refusal: refusal(2, { code: "PR_BASE_MISMATCH", message: `Pull request ${String(only.number)} targets ${only.base ?? "(no base)"}, not ${base}`, remediation: "Retarget the pull request, or rerun with `--base` naming its actual base; nothing was created or edited." }, { branch, sha }) };
	return { reuse: { number: only.number, url: only.url } };
}

/** The head branch `gh pr list --search` reported for one number, or null when it did not report one. */
function commitHeadBranch(rows: unknown[], number: number): string | null {
	for (const item of rows) {
		const record = rowObject(item);
		if (record?.number === number && typeof record.headRefName === "string") return record.headRefName;
	}
	return null;
}

/** The head commit `gh pr list --search` reported for one number, or null when it did not report one. */
function commitHead(rows: unknown[], number: number): string | null {
	for (const item of rows) {
		const record = rowObject(item);
		if (record?.number === number && typeof record.headRefOid === "string") return record.headRefOid;
	}
	return null;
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
	// PRREOPEN1 (ompkit-pr-reopen-edvhm): a create that collides with an existing pull request is a live
	// defect - `gh pr list --head refs/heads/wip/...` answers [] while the short branch names the pull
	// request, so the lookup misses, `pr create` runs and GitHub refuses it as a duplicate. Ask by the short
	// branch AND by the head commit, require the two answers to agree, and refuse an ambiguous or
	// wrong-base match rather than editing another pull request.
	const lookup = prLookup(repo, branch, sha, base);
	if ("refusal" in lookup) return lookup.refusal;
	const reuse = lookup.reuse;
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
			pr: { number: reuse?.number ?? (created === null ? null : Number(created[1])), url: printed ?? reuse?.url ?? null },
		},
		verification: "UNVERIFIED",
	};
}

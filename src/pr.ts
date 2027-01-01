/** PRBRANCH1 (ompkit-y6j5k.2, J-2026-12-11-34): every change is a pushed branch with a pull request,
 * and hosted fast CI runs on that pull request's exact commit before land. This module is the one
 * implementation of both halves: `omp-kit pr open` publishes the candidate to the seat's own
 * `wip/<agent>/<bead-slug>` branch and opens or updates the pull request, and `land --exact-parent`
 * reads that pull request's CI conclusion for the exact commit through `prCiForCommit`.
 *
 * Nothing here talks to GitHub except through `gh`, and nothing here writes to the repository except
 * the local evidence ledger under `<git-dir>/omp-kit/pr-ci.jsonl`.
 */
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { run as kitlibRun, runSync as kitlibRunSync } from "./kitlib/run.ts";
import { recordCandidateReview } from "./pr-review-state.ts";
import { wipBranchFor } from "./wip-branch.ts";
import { hooksDirHasTrustedKitMembers, installedHookRepos } from "./hook-refresh.ts";
import { closureMismatch, combineVerdicts, dispatchGate, dispatchVerdict, isCiWorkflow, priorPolicyVerdict, workflowPath } from "./pr-dispatch.ts";
import { declaredExpectedJobs, expectedJobsVerdict, FAILED_CONCLUSIONS, parsePrCiDeclaration, requiredChecksVerdict, type PrCiWorkflows, type ScopedRow } from "./pr-ci-declared.ts";
export { workflowExpectedJobs } from "./pr-ci-declared.ts";
export type { PrCiSourceKind, PrCiWorkflows } from "./pr-ci-declared.ts";
import { resolveLiveSeat } from "./live-seat.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";

export const decoder = new TextDecoder();
export const encoder = new TextEncoder();

export type PrCiState = "green" | "pending" | "red" | "absent" | "unavailable" | "not-applicable";

export interface PrCiVerdict {
	state: PrCiState;
	sha: string;
	pr: number | null;
	url: string | null;
	detail: string;
	failed: readonly string[]; baseRefOid?: string | null; joined?: boolean;
}

interface GhRun { rc: number | null; stdout: Uint8Array; stderr: Uint8Array }

/**
 * PRHOOKGATE1 (ompkit-y6j5k.2.2): the push must be judged by the same member bytes the canonical chain
 * runs. A fresh ovnfs checkout carries none of the installed hooks, so a plain `git push` from it publishes
 * the branch with no pre-push gate at all. This resolves the hooks dir git would use for the repo, or null.
 */
function hooksDirFor(repo: string): string | null {
	const out = gitOut(repo, ["rev-parse", "--git-path", "hooks"]);
	const path = out.out.trim();
	if (out.rc !== 0 || path === "") return null;
	return isAbsolute(path) ? path : resolve(repo, path);
}

function originUrl(repo: string): string | null {
	const out = gitOut(repo, ["remote", "get-url", "origin"]);
	const url = out.out.trim();
	return out.rc === 0 && url !== "" ? url : null;
}

/**
 * PRHOOKGATE1: canonical checkouts of the same project whose hooks carry kit members. Only a repo with the
 * same origin can judge this project's refspec, and only a hooks dir that actually holds 40-/41-omp-kit-*
 * members counts as trusted; a same-origin repo without them is not a substitute.
 */
function canonicalHookDirs(repo: string): { dir: string; repo: string }[] {
	const want = originUrl(repo);
	if (want === null) return [];
	const found: { dir: string; repo: string }[] = [];
	for (const entry of installedHookRepos(homedir())) {
		if (resolve(entry.repo) === resolve(repo)) continue;
		if (originUrl(entry.repo) !== want) continue;
		const dir = hooksDirFor(entry.repo);
		if (dir === null || !hooksDirHasTrustedKitMembers(dir, repo)) continue;
		if (found.some((row) => row.dir === dir)) continue;
		found.push({ dir, repo: entry.repo });
	}
	return found;
}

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

/** The base branch's tip on the hosted remote. A checkout's origin/<base> tracking ref can be stale
 * (an ovnfs checkout is not fetched), and a merge base against that stale ref names different bytes
 * than the pull request carries (PRBRANCH1 counterexamples #628, #633). Fetch the base branch and
 * return the fetched tip, or null when the authoritative tip cannot be read. */
export function hostedBaseCommit(repo: string, base: string): string | null {
	try {
		const fetched = kitlibRunSync(["git", "fetch", "--no-tags", "origin", `refs/heads/${base}`], { cwd: repo, deadline_s: 120, max_output_bytes: 1 << 20 });
		if (fetched.rc !== 0 || fetched.timed_out || fetched.killed) return null;
	} catch {
		return null;
	}
	const tip = gitOut(repo, ["rev-parse", "--verify", "--quiet", "FETCH_HEAD^{commit}"]);
	const oid = tip.out.trim();
	return tip.rc === 0 && /^[0-9a-f]{40,64}$/.test(oid) ? oid : null;
}
export function commitParent(repo: string, sha: string): string | null { const out = gitOut(repo, ["rev-parse", "--verify", "--quiet", `${sha}^`]); return out.rc === 0 && /^[0-9a-f]{40,64}$/.test(out.out.trim()) ? out.out.trim() : null; }
/** sha256 over the candidate's complete binary diff against its merge base, so the pull-request body
 * names the same bytes a reviewer signs. When baseCommit is given the merge base is computed against
 * that commit (the hosted base tip), never the checkout's local tracking ref. */
export function candidateDigest(repo: string, sha: string, base = "main", baseCommit?: string): string | null {
	const merge = gitOut(repo, ["merge-base", baseCommit ?? `origin/${base}`, sha]);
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

export function inheritedEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (typeof value === "string") env[key] = value;
	return env;
}

/** PRBRANCH1 fix (Amber, 2026-12-12): land runs this read on its critical path inside a 60 s bound, so
 * every gh call gets 20 s and the worst case (view + checks) stays under it. */
const GH_CALL_DEADLINE_S = 20;

/**
 * PUSHGATESWEEP1 (ompkit-jf3gt): the publication push runs the same pre-push hook chain (fresh gate,
 * affected tests) that LANDPUSH1 measured for land's push, so it cannot share the short bound of the gh
 * reads. Measured 2026-12-14: three candidates died at a bare 300 s bound - ompkit-fs8vo twice (300.23 s
 * and 300.27 s) and ompkit-h3pto.39 once (300.43 s) - while a docs-only candidate pushed in 7.35 s.
 * src/land.ts already solved this for its own push and recorded the distribution in the companion's
 * .git/omp-kit/fresh-gate-runs.jsonl (n=510, p50 38.2 s, p95 257.3 s, max 1543.6 s, 289/510 over 30 s),
 * choosing 2400 s = observed max + ~55% margin. A bare 300 s sat only ~15% above p95 and far below the
 * observed max, so the heavy half of all pushes could never be published.
 * The publication push deadline in seconds: OMP_KIT_LAND_PUSH_DEADLINE_S (integer, clamped 1..7200) or
 * 2400. The same env and default as land: both are the one publication push, and a seat that raises it
 * for a slow hook chain should not have to raise it twice.
 */
export const PR_PUSH_DEADLINE_ENV = "OMP_KIT_LAND_PUSH_DEADLINE_S";

export function prPushDeadlineSeconds(): number {
	const raw = process.env[PR_PUSH_DEADLINE_ENV];
	const value = raw === undefined || raw.trim() === "" ? Number.NaN : Number(raw);
	return Number.isSafeInteger(value) ? Math.min(7200, Math.max(1, value)) : 2400;
}
export type CandidatePrepushVerdict = { kind: "pass" | "missing-module" } | { kind: "red" | "unjudged" | "unqualified" | "malformed" | "unavailable"; detail: string };

/** A candidate gate is admissible only when one terminal names the exact HEAD and exits cleanly. */
export function candidatePrepushVerdict(output: string, candidate: string, rc: number | null, complete: boolean): CandidatePrepushVerdict {
	const terminals = output.split("\n").filter((line) => /^FRESH-GATE: (?:GREEN|RED|REFUSED|UNQUALIFIED|UNJUDGED)\b/.test(line));
	if (!complete) return { kind: "unavailable", detail: "gate output was incomplete" };
	if (output.includes("archive is missing the gate scripts")) return { kind: "missing-module" };
	if (terminals.length > 1) return terminals.every((line) => /^FRESH-GATE: RED\b/.test(line)) ? { kind: "red", detail: terminals.join(" | ") } : { kind: "malformed", detail: "gate produced multiple verdicts" };
	if (terminals.length === 0) {
		return rc === 0 ? { kind: "unjudged", detail: "gate exited successfully without a verdict" } : { kind: "unavailable", detail: "gate did not produce a verdict" };
	}
	const terminal = terminals[0]!;
	if (/^FRESH-GATE: GREEN\b/.test(terminal)) {
		if (!terminal.includes(`commit=${candidate}`)) return { kind: "malformed", detail: "verdict names a different candidate" };
		return rc === 0 ? { kind: "pass" } : { kind: "malformed", detail: "GREEN verdict had a non-zero exit" };
	}
	if (terminal.startsWith("FRESH-GATE: UNJUDGED")) return { kind: "unjudged", detail: terminal };
	if (terminal.startsWith("FRESH-GATE: UNQUALIFIED")) return { kind: "unqualified", detail: terminal };
	return { kind: "red", detail: terminal };
}

async function exactCandidatePrepushGate(repo: string, candidate: string, base: string): Promise<CliResult | null> {
	for (const path of ["scripts/fresh-gate.sh", "scripts/build-manifest.sh", "scripts/ttsr-harness.ts", "scripts/affected-tests.ts", "src/affected-tests.ts", "scripts/check-staged-module-size.sh", "scripts/module-size-check.ts"]) {
		if (gitOut(repo, ["cat-file", "-e", `${candidate}:${path}`]).rc !== 0) return null; // Keep the manual-hook route when the module is incomplete.
	}
	const headBefore = gitOut(repo, ["rev-parse", "HEAD"]);
	if (headBefore.rc !== 0 || headBefore.out.trim() !== candidate) return refusal(2, { code: "PR_CANDIDATE_GATE_MALFORMED", message: "The candidate HEAD changed before its pre-push proof", remediation: "Restore the exact candidate HEAD and retry; nothing was pushed." }, { sha: candidate });
	const baseCommit = hostedBaseCommit(repo, base);
	if (baseCommit === null) return refusal(2, { code: "PR_CANDIDATE_GATE_UNAVAILABLE", message: `The hosted ${base} tip could not be read for the candidate pre-push proof`, remediation: "Restore access to the hosted base and retry; nothing was pushed." }, { sha: candidate });
	let result: GhRun;
	try {
		const run = await kitlibRun(["sh", "scripts/fresh-gate.sh", "--commit", candidate, "--base", baseCommit], { cwd: repo, env: { ...inheritedEnv(), FRESH_GATE_FAST_ONLY: "1" }, deadline_s: prPushDeadlineSeconds(), max_output_bytes: 8 * 1024 * 1024 });
		result = { rc: run.rc, stdout: run.stdout, stderr: run.stderr };
		if (run.timed_out || run.killed || run.truncated || run.total_truncated) return refusal(2, { code: "PR_CANDIDATE_GATE_UNAVAILABLE", message: `The exact candidate pre-push proof did not complete for ${candidate}`, remediation: "Restore gate capacity and retry the same candidate; nothing was pushed." }, { sha: candidate });
	} catch (error) {
		return refusal(2, { code: "PR_CANDIDATE_GATE_UNAVAILABLE", message: `The exact candidate pre-push proof could not run: ${error instanceof Error ? error.message : String(error)}`, remediation: "Restore scripts/fresh-gate.sh and its runtime, then retry; nothing was pushed." }, { sha: candidate });
	}
	const headAfter = gitOut(repo, ["rev-parse", "HEAD"]);
	if (headAfter.rc !== 0 || headAfter.out.trim() !== candidate) return refusal(2, { code: "PR_CANDIDATE_GATE_MALFORMED", message: "The candidate HEAD changed while its pre-push proof ran", remediation: "Restore the exact candidate HEAD and retry; nothing was pushed." }, { sha: candidate });
	const verdict = candidatePrepushVerdict(`${decoder.decode(result.stdout)}\n${decoder.decode(result.stderr)}`, candidate, result.rc, result.rc !== null);
	if (verdict.kind === "pass" || verdict.kind === "missing-module") return null;
	const CODE = { red: "PR_CANDIDATE_GATE_RED", unjudged: "PR_CANDIDATE_GATE_UNJUDGED", unqualified: "PR_CANDIDATE_GATE_UNQUALIFIED", malformed: "PR_CANDIDATE_GATE_MALFORMED", unavailable: "PR_CANDIDATE_GATE_UNAVAILABLE" } as const;
	return refusal(2, { code: CODE[verdict.kind], message: `The exact candidate ${candidate} did not pass its pre-push proof: ${verdict.detail}`, remediation: "Repair the candidate gate result and retry the same HEAD; nothing was pushed or reviewed." }, { sha: candidate, prepush: verdict.kind });
}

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

export function parseJson(bytes: Uint8Array): unknown {
	try {
		return JSON.parse(decoder.decode(bytes));
	} catch {
		return undefined;
	}
}

/** Where a repository declares the workflows whose checks gate a land. Read from origin/main only. */
const PR_CI_DECLARATION = ".omp/pr-ci.json";
/** No declaration means the fleet default: the workflow named `ci`, as `.github/workflows/ci.yml`. */
const DEFAULT_PR_CI_WORKFLOWS: readonly string[] = ["ci"];
/**
 * PRWORKFLOWID1 bootstrap: the kit's own per-project defaults, shipped in the release and read from the
 * installed kit rather than from the repository under land. A project that cannot land its first
 * declaration without a gate (clutterfreespaces.ios has no `ci` workflow) is listed here by a reviewed kit
 * change; a candidate cannot edit the copy the kit runs from, so it cannot choose its own gate.
 */
// Residual, filed as a follow-up bead: when the kit runs from a candidate checkout (a self-land of the kit
// itself), this file is the candidate's own copy, so a candidate could add its repository. The missing-workflow
// guard limits that to narrowing onto a workflow the trunk already carries, and omp-kit's own gate stays `ci`
// because it has no entry here - but a self-landing candidate in another project could still choose among that
// project's existing trunk workflows. Refuse kit-default use when import.meta.dir is not an installed release.
const PR_CI_KIT_DEFAULTS = join(import.meta.dir, "..", "config", "pr-ci-defaults.json");

/**
 * The `owner/repo` and the bare repository name a repository is known by in the kit defaults, lowercased.
 * PRWORKFLOWID1 (ompkit-hiy4r): the identity comes from the ORIGIN URL, never from the checkout folder.
 * `clutterfreespaces.ios` clones into a folder of that name while its origin is
 * `JYeswak/clutterfreespaces-ios`, so a folder-name key matched nothing and every CFS land fell back to the
 * fleet default `ci`, which that repository does not carry - pending forever.
 */
function repoIdentity(repo: string): string[] {
	const url = gitOut(repo, ["remote", "get-url", "origin"]).out.trim();
	const slug = url.replace(/\.git$/, "").split(/[/:]/).filter((part) => part !== "").slice(-2).join("/");
	const parts = slug.split("/");
	const name = parts.length === 2 ? parts[1] : "";
	return [slug, name].filter((entry) => entry !== "").map((entry) => entry.toLowerCase());
}

/** A kit default's workflows, or the reason the default cannot be read unambiguously. */
export type KitDefaults = { names: string[] } | { why: string };

/**
 * The defaults decision for one repository, over an already-parsed `repos` record. Exported so the
 * case-collision refusal is testable without a filesystem seam: the file it reads ships with the kit and a
 * test cannot edit it.
 */
export function kitDefaultsFor(repos: Record<string, unknown> | null | undefined, identities: string[]): KitDefaults {
	if (repos === null || repos === undefined) return { names: [] };
	// Matching is case-insensitive because an origin URL is written by a person, but two keys that differ only
	// in case would make the gate depend on which one won: that is a visible refusal, never a silent pick.
	const canonical = new Map<string, string>();
	for (const key of Object.keys(repos)) {
		const lower = key.toLowerCase();
		const clash = canonical.get(lower);
		if (clash !== undefined)
			return { why: `config/pr-ci-defaults.json declares two keys that differ only in case (${JSON.stringify(clash)} and ${JSON.stringify(key)}), so the required PR CI workflow for this repository is ambiguous` };
		canonical.set(lower, key);
	}
	for (const identity of identities) {
		const key = canonical.get(identity);
		if (key === undefined) continue;
		const entry = rowObject(repos[key]);
		const list = entry === null ? undefined : entry.workflows;
		if (!Array.isArray(list)) continue;
		const names = list.filter((name): name is string => typeof name === "string" && /^[A-Za-z0-9._/-]+$/.test(name.trim()))
			.map((name) => name.trim().toLowerCase());
		if (names.length > 0) return { names };
	}
	return { names: [] };
}

function kitDefaultWorkflows(repo: string): KitDefaults {
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(PR_CI_KIT_DEFAULTS, "utf8"));
	} catch {
		return { names: [] };
	}
	const record = rowObject(parsed);
	const repos = record === null ? undefined : rowObject(record.repos);
	return kitDefaultsFor(repos, repoIdentity(repo));
}

// PR_CI_MODULE is the plant-parent seam marker for tests that load this module's parent copy.

/**
 * PRWORKFLOWID1 (ompkit-hiy4r): a repository's required PR CI workflow is declared in a tracked file, and
 * the declaration is read from origin/main, never from the candidate - a candidate that edits the file must
 * not be able to widen or narrow the gate that judges it. clutterfreespaces.ios runs `cfs-worker-deploy-checks`
 * and has no `ci`-named workflow, so on 0.2.188 every CFS land read "the CI workflow has not reported a check"
 * and stayed pending forever.
 *
 * Missing file: the fleet default (`ci`), so every existing repository keeps its behavior. Present but
 * malformed: unavailable, because a broken declaration must not silently fall back to a different gate.
 */
export function prCiWorkflows(repo: string): PrCiWorkflows {
	const main = gitOut(repo, ["rev-parse", "--verify", "--quiet", "origin/main"]);
	if (main.rc !== 0 || main.out.trim() === "")
		return { kind: "unavailable", why: "the repository has no origin/main, so the required PR CI workflows cannot be read from the trusted base" };
	// The base tree's workflow files, so a declaration cannot name a workflow the trunk does not have: a typo
	// would otherwise read as "no check reported" forever without anyone seeing which name was wrong.
	const listed = gitOut(repo, ["ls-tree", "--name-only", "origin/main", ".github/workflows/"]);
	const baseWorkflows = new Set<string>();
	if (listed.rc === 0) {
		for (const line of listed.out.split("\n")) {
			const file = line.trim().split("/").pop() ?? "";
			if (file === "") continue;
			baseWorkflows.add(file.toLowerCase());
			baseWorkflows.add(file.toLowerCase().replace(/\.ya?ml$/, ""));
		}
	}
	const missing = (names: string[]): string[] => names.filter((name) => !baseWorkflows.has(name) && !baseWorkflows.has(`${name}.yml`) && !baseWorkflows.has(`${name}.yaml`));
	const shown = gitOut(repo, ["show", `origin/main:${PR_CI_DECLARATION}`]);
	if (shown.rc !== 0) {
		// No declaration on the trusted base. A kit-owned default may name this repository's gate (bootstrap);
		// it is read from the installed kit, so the candidate cannot choose it, and it only counts when the
		// trunk really carries that workflow. Otherwise the historical fleet default applies unchanged.
		const kit = kitDefaultWorkflows(repo);
		if ("why" in kit) return { kind: "unavailable", why: kit.why };
		const names = kit.names.length > 0 ? kit.names : [...DEFAULT_PR_CI_WORKFLOWS];
		return { kind: "declared", names, source: kit.names.length > 0 ? "kit-default" : "default",
			sourceKind: kit.names.length > 0 ? "kit-default" : "default", requiredChecks: null,
			missing: kit.names.length > 0 ? missing(names) : [] };
	}
	const parsed = parseJson(encoder.encode(shown.out));
	const declaration = parsePrCiDeclaration(parsed, PR_CI_DECLARATION);
	if ("why" in declaration) return { kind: "unavailable", why: declaration.why };
	return { kind: "declared", names: declaration.names, source: `origin/main:${PR_CI_DECLARATION}`, sourceKind: "file", requiredChecks: declaration.requiredChecks, missing: missing(declaration.names) };
}

export function rowObject(row: unknown): Record<string, unknown> | null {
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
				remediation: `Close or reuse pull request ${String(number)}: it already carries ${sha.slice(0, 12)} on ${headBranch ?? "another branch"}. Nothing was created or edited.`,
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
	const declared = prCiWorkflows(repo);
	if (declared.kind === "unavailable")
		return { state: "unavailable", sha, pr: null, url: null, detail: declared.why, failed: [] };
	const gate = declared.names;
	const gateLabel = gate.join(", ");
	// A declared workflow with no file on the trunk cannot be satisfied by any check: that is pending, named,
	// never green. It is checked before the rows so a name typo reads as the typo it is.
	if (declared.missing.length > 0)
		return { state: "pending", sha, pr: null, url: null, detail: `declared PR CI workflow(s) ${declared.missing.join(", ")} have no workflow file on origin/main (declared in ${declared.source})`, failed: [] };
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
	const view = gh(repo, ["pr", "view", String(found.pr), "--json", "headRefOid,baseRefName,baseRefOid,url,headRefName"]);
	if (view === null) return { state: "unavailable", sha, pr: found.pr, url: found.url, detail: "the gh binary could not be started", failed: [] };
	if (view.rc !== 0) return { state: "unavailable", sha, pr: found.pr, url: found.url, detail: `gh pr view exited ${String(view.rc)}`, failed: [] };
	const parsed = rowObject(parseJson(view.stdout));
	if (parsed === null) return { state: "unavailable", sha, pr: found.pr, url: found.url, detail: "gh pr view did not return a JSON object", failed: [] }; const baseRefOid = typeof parsed.baseRefOid === "string" && parsed.baseRefOid !== "" ? parsed.baseRefOid : null; const withBase = (verdict: PrCiVerdict): PrCiVerdict => ({ ...verdict, baseRefOid });
	// The reading must name the exact commit and the trunk it would land on. A missing head is not "any
	// head": without it the verdict cannot be tied to this candidate, so it is unavailable, not green.
	const head = parsed.headRefOid;
	if (typeof head !== "string" || head === "")
		return withBase({ state: "unavailable", sha, pr: found.pr, url: found.url, detail: "gh pr view did not report the pull request head, so the CI reading cannot be tied to this commit", failed: [] });
	if (head !== sha)
		return withBase({ state: "absent", sha, pr: found.pr, url: found.url, detail: `pull request ${String(found.pr)} now heads ${head.slice(0, 12)}, not ${sha.slice(0, 12)}`, failed: [] });
	if (parsed.baseRefName !== "main")
		return withBase({ state: "unavailable", sha, pr: found.pr, url: found.url, detail: `pull request ${String(found.pr)} targets ${typeof parsed.baseRefName === "string" ? parsed.baseRefName : "(no base)"}, not main`, failed: [] });
	// PRDISPATCH1: a gate workflow with no `pull_request` trigger never appears in this rollup - a private
	// repository runs it on workflow_dispatch only to bound billed minutes (J-2026-11-13-17) - so its proof
	// is read from the dispatched run itself. A declaration that mixes the two kinds must satisfy EVERY
	// workflow by its own route: one PR check passing says nothing about a dispatch-only sibling.
	const routes = dispatchGate(repo, gate);
	if (routes.kind === "unavailable")
		return withBase({ state: "unavailable", sha, pr: found.pr, url: found.url, detail: routes.why, failed: [] });
	const headBranch = typeof parsed.headRefName === "string" ? parsed.headRefName : null;
	// EVERY declared workflow is judged by its own route, whether the declaration is all-PR, all-dispatch or
	// mixed: reading only the first name let a second declared workflow go unread.
	if (routes.kind === "routes") {
		const perRoute = routes.routes.map((route) => {
			// Both kinds authenticate first: the declaration is read from origin/main, and the workflow file the
			// run actually executes must be that same file. Without this a candidate that empties its own gate
			// workflow gets the empty workflow's green checks counted (independent review, PRROUTE-CLOSURE).
			const detail: { differsFromMain?: boolean } = {};
			const untrusted = closureMismatch(repo, route, sha, route.kind === "pr", detail);
			if (untrusted !== null) {
				if (routes.routes.length !== 1 || declared.names.length !== 1 || route.kind !== "pr")
					return { state: "unavailable" as const, sha, pr: found.pr, url: found.url, detail: untrusted, failed: [] };
				const previous = priorPolicyVerdict(repo, route, sha, found.pr, found.url);
				if (previous.state !== "green") return { ...previous, detail: `${untrusted}; ${previous.detail}` };
				const proposed = rollupVerdict(repo, sha, found.pr, found.url, route.workflow, true, false, declared);
				return proposed.state === "green" ? { ...proposed, detail: `${previous.detail}; ${proposed.detail}` } : proposed;
			}
			return route.kind === "dispatch"
				? dispatchVerdict(repo, sha, route, found.pr, found.url, headBranch)
				: rollupVerdict(repo, sha, found.pr, found.url, route.workflow, false, detail.differsFromMain === true, declared);
		});
		return withBase(combineVerdicts(perRoute));
	}
	return withBase(rollupVerdict(repo, sha, found.pr, found.url, gate[0] ?? "", false, false, declared));
}

/** One declared workflow's rollup reading: the pull-request path, scoped to that workflow alone. */
function rollupVerdict(repo: string, sha: string, pr: number, url: string | null, workflow: string, requireJoin = false, pullRequestOnly = false, declared?: Extract<PrCiWorkflows, { kind: "declared" }>): PrCiVerdict {
	const checks = gh(repo, ["pr", "checks", String(pr), "--json", "name,state,bucket,workflow,event"]);
	if (checks === null) return { state: "unavailable", sha, pr: pr, url: url, detail: "the gh binary could not be started for pr checks", failed: [] };
	if (checks.rc !== 0 && checks.rc !== 1 && checks.rc !== 8) return { state: "unavailable", sha, pr: pr, url: url, detail: `gh pr checks exited ${String(checks.rc)}`, failed: [] };
	const rows = parseJson(checks.stdout);
	if (!Array.isArray(rows)) return { state: "unavailable", sha, pr: pr, url: url, detail: "gh pr checks did not return a JSON array", failed: [] };
	const fileDeclared = declared !== undefined && declared.sourceKind === "file";
	const scopeNames = fileDeclared && declared.requiredChecks !== null ? declared.names : [workflow];
	const scoped: ScopedRow[] = [];
	for (const raw of rows) {
		const row = rowObject(raw);
		// A malformed row is not a pass: it makes the reading unavailable rather than silently dropped.
		if (row === null) return { state: "unavailable", sha, pr: pr, url: url, detail: "gh pr checks returned a row that is not an object", failed: [] };
		// A stale head whose protected closure predates current main is admitted on the ordinary route only by
		// the pull_request checks that ran for this PR; an explicit push or dispatch check on the same commit
		// proves a different workflow ran. A row with no event field keeps the existing rollup contract.
		if (pullRequestOnly && typeof row.event === "string" && row.event !== "pull_request") continue;
		if (!isCiWorkflow(typeof row.workflow === "string" ? row.workflow : "", scopeNames)) continue;
		scoped.push({ name: typeof row.name === "string" ? row.name : "unnamed check", bucket: typeof row.bucket === "string" ? row.bucket : "" });
	}
	if (fileDeclared) {
		if (declared.requiredChecks !== null)
			return requiredChecksVerdict(sha, pr, url, scoped, declared.requiredChecks, declared.names.join(", "));
		return expectedJobsVerdict(sha, pr, url, workflow, scoped, declaredExpectedJobs(workflow, workflowPath(repo, workflow), (path) => gitOut(repo, ["show", `origin/main:${path}`])));
	}
	// Legacy/default and kit-default paths keep the cli-contracts join and skipped tolerance exactly.
	const failed: string[] = [];
	let unsettled = 0;
	let ciRows = 0;
	let passed = 0;
	let joined = false;
	for (const row of scoped) {
		ciRows++;
		const name = row.name;
		const bucket = row.bucket;
		if (bucket === "cancel") failed.push(`${name} (cancelled; re-run required)`);
		else if (bucket === "fail" || FAILED_CONCLUSIONS[bucket] === true) failed.push(name);
		// A skipped job is settled and cannot fail: a path-filtered or conditional job would otherwise hold a
		// pull request pending forever, and the bootstrap exception cannot rescue a head that has a pull request.
		else if (bucket === "pass" || bucket === "skipping") {
			if (bucket === "pass") {
				passed++;
				joined ||= name === "cli-contracts (ubuntu-24.04)";
			}
		}
		else unsettled++;
	}
	if (failed.length > 0) return { state: "red", sha, pr: pr, url: url, detail: `${String(failed.length)} CI check(s) failed`, failed };
	if (ciRows === 0) return { state: "pending", sha, pr: pr, url: url, detail: `the declared PR CI workflow(s) ${workflow} have not reported a check on this pull request yet `, failed };
	if (unsettled > 0) return { state: "pending", sha, pr: pr, url: url, detail: `${String(unsettled)} ${workflow} check(s) still running`, failed };
	// Every CI job skipped is not a pass: some job in the workflow must actually have run.
	if (passed === 0) return { state: "pending", sha, pr: pr, url: url, detail: "every CI check is skipped, so nothing has verified this commit", failed };
	if (requireJoin && !joined)
		return { state: "unavailable", sha, pr, url, detail: "candidate CI transition has no passing cli-contracts join", failed };
	return { state: "green", sha, pr: pr, url: url, detail: `all ${String(ciRows)} ${workflow} check(s) settled (${String(passed)} passed)`, failed, joined };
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

export type PrOpenAckInput = { candidate: string; number: number | null; head: string | null; hooks: "green" | "red" | "unavailable"; ancestor?: "fresh" | "stale"; remote?: "accepted" | "denied" | "http-500" | "unavailable"; binding?: "bound" | "missing"; reparent?: boolean; reviewHead?: string | null; hosted?: "available" | "exhausted" };
export type PrOpenAck = { action: "accept"; number: number } | { action: "retest"; base: "stale" } | { action: "retry"; reason: "transport-500"; readHeadBeforeRetry: true } | { action: "hold"; reason: "hosted-budget-exhausted"; create: false; routePromotion: false } | { action: "refuse"; reason: "red-affected-hooks" | "hook-unavailable" | "stale-review" | "reparent" | "remote-denial" | "missing-identity" | "missing-binding" | "wrong-head" | "transport-unavailable" };
/** C07 pr-open acknowledgement (P-F04, P-U09, P-U21, P-H40): red hooks stop before the PR, a stale base admits only a bound retest, a swapped head or stale review is refused, and an exhausted hosted budget holds without fanout or policy downgrade. */
export function prOpenAck(o: PrOpenAckInput): PrOpenAck {
	const refuse = (reason: Extract<PrOpenAck, { action: "refuse" }>["reason"]): PrOpenAck => ({ action: "refuse", reason });
	if (o.hooks !== "green") return refuse(o.hooks === "red" ? "red-affected-hooks" : "hook-unavailable");
	if (o.hosted === "exhausted") return { action: "hold", reason: "hosted-budget-exhausted", create: false, routePromotion: false };
	if (o.reparent === true || (o.reviewHead != null && o.reviewHead !== o.candidate)) return refuse(o.reviewHead != null && o.reviewHead !== o.candidate ? "stale-review" : "reparent");
	if (o.remote === "denied" || o.remote === "unavailable") return refuse(o.remote === "denied" ? "remote-denial" : "transport-unavailable");
	if (o.ancestor === "stale") return (o.binding ?? "bound") === "bound" ? { action: "retest", base: "stale" } : refuse("missing-binding");
	if (o.remote === "http-500") return { action: "retry", reason: "transport-500", readHeadBeforeRetry: true };
	if (o.number === null || !Number.isSafeInteger(o.number) || o.number < 1) return refuse("missing-identity");
	if ((o.binding ?? "bound") === "missing") return refuse("missing-binding");
	if (o.head !== o.candidate) return refuse("wrong-head");
	return { action: "accept", number: o.number };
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
	const requestedReviewer = flag("--reviewer");
	if (requestedReviewer !== undefined && requestedReviewer !== "none recorded" && resolveLiveSeat(requestedReviewer) === null) {
		return refusal(2, { code: "PR_REVIEWER_NOT_LIVE", message: `Reviewer ${requestedReviewer} has no live Tern pane named by seat-names`, remediation: "Pass a live seat name resolved from seat-names plus tern inspect; nothing was pushed." });
	}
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
	// PRHOOKGATE1 (ompkit-y6j5k.2.2): a push is only published under the trusted pre-push chain. When this
	// checkout carries the kit members, its own hooks judge the push as before. When it does not (a fresh
	// ovnfs checkout), a canonical checkout of the same origin supplies core.hooksPath for this one push, so
	// the same member bytes the canonical chain runs judge the refspec. With no trusted chain anywhere, the
	// verb refuses instead of publishing unjudged.
	const ownDir = hooksDirFor(repo);
	const trustedOwn = ownDir !== null && hooksDirHasTrustedKitMembers(ownDir, repo) ? ownDir : null;
	const canonical = trustedOwn === null ? canonicalHookDirs(repo) : [];
	if (trustedOwn === null && canonical.length === 0) {
		return refusal(2, {
			code: "PR_HOOKS_UNAVAILABLE",
			message: `${repo} carries no installed kit pre-push members and no canonical checkout of ${originUrl(repo) ?? "this origin"} supplies them, so this push would be published without the trusted pre-push gate`,
			remediation: "Install the gate here with `sh scripts/install-pre-push-gate.sh` from the active release, or run `omp-kit pr open` from the project's canonical checkout; nothing was pushed.",
		}, { branch, sha });
	}
	const hooks = trustedOwn !== null
		? { dir: trustedOwn, repo, source: "own" as const }
		: { dir: canonical[0]!.dir, repo: canonical[0]!.repo, source: "canonical" as const };
	// The argv stays inline at the call site: PUSHGATESWEEP1's source guard reads the line that names the
	// push verb and the head ref, and requires the shared deadline helper on it, so a later edit cannot
	// quietly restore a literal bound.
	const candidateGate = await exactCandidatePrepushGate(repo, sha, base);
	if (candidateGate !== null) return candidateGate;
	const hooksPrefix = hooks.source === "own" ? [] : ["-c", `core.hooksPath=${hooks.dir}`];
	const pushed = await kitlibRun(["git", ...hooksPrefix, "push", "origin", `HEAD:${branch}`], { cwd: repo, env: inheritedEnv(), deadline_s: prPushDeadlineSeconds(), max_output_bytes: 1 << 20 });
	if (pushed.rc !== 0) return refusal(2, { code: "PR_PUSH_REFUSED", message: `The candidate was not pushed to ${branch}: ${decoder.decode(pushed.stderr).trim().slice(0, 400) || `git exited ${String(pushed.rc)}`}`, remediation: "Resolve the push refusal (the branch is fast-forward-only; no force is performed here) and retry." }, { branch, sha });
	// PRBRANCH1: bind the digest to the hosted base tip, not the checkout's possibly stale origin/<base>.
	const baseCommit = hostedBaseCommit(repo, base);
	const digest = baseCommit === null ? null : candidateDigest(repo, sha, base, baseCommit);
	const reviewer = requestedReviewer ?? "none recorded";
	const subject = gitOut(repo, ["show", "-s", "--format=%s", sha]).out.trim() || bead;
	const body = [
		`Bead: ${bead}`,
		`Reviewer: ${reviewer}`,
		`Candidate: ${sha}`,
		`Digest: ${digest === null ? `unavailable (hosted ${base} tip unreadable, or no merge base with it)` : digest}`,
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
	if (written === null || written.rc !== 0) {
		const err = written === null ? "" : decoder.decode(written.stderr);
		const failed = prOpenAck({ candidate: sha, number: reuse?.number ?? null, head: reuse === undefined ? null : sha, hooks: "green", hosted: /minutes|spending limit|quota|payment|billing/i.test(err) ? "exhausted" : "available", remote: /\b5\d\d\b|server error|timed out/i.test(err) ? "http-500" : /denied|forbidden|403|422|not permitted/i.test(err) ? "denied" : "unavailable" });
		return refusal(2, { code: failed.action === "hold" ? "PR_HOSTED_BUDGET_EXHAUSTED" : failed.action === "retry" ? "PR_TRANSPORT_RETRY" : "PR_WRITE_REFUSED", message: `The branch ${branch} was pushed, but the pull request was not ${reuse === undefined ? "created" : "updated"}${failed.action === "hold" ? " because the hosted minute budget is exhausted" : ""}: ${written === null ? "the gh binary could not be started" : err.trim().slice(0, 400) || `gh exited ${String(written.rc)}`}`, remediation: failed.action === "hold" ? "Wait for the hosted minutes reset and rerun; no retry, alternate route or duplicate pull request was created." : "Restore `gh auth` and run the verb again; it reuses the same branch and pull request." }, { branch, sha, ack: failed.action });
	}
	const printed = decoder.decode(written.stdout).trim().split("\n").filter(Boolean).pop();
	// `gh pr create` prints the new pull request's URL, so its number is read back from that URL when the
	// verb created one; an update keeps the number it already had.
	const created = /\/(?:pull|pulls)\/(\d+)\b/.exec(printed ?? "");
	let number = reuse?.number ?? (created === null ? null : Number(created[1]));
	if (number === null) { const found = prForCommit(repo, sha); if ("pr" in found) number = found.pr; } // Lost acknowledgement: read the exact head before any retry, never create again.
	const acked = prOpenAck({ candidate: sha, number, head: sha, hooks: "green" });
	if (acked.action === "refuse" && acked.reason !== "missing-identity") return refusal(2, { code: `PR_OPEN_${acked.reason.replaceAll("-", "_").toUpperCase()}`, message: `The pull request was written but not acknowledged for ${sha.slice(0, 12)}: ${acked.reason}; no duplicate pull request was created`, remediation: "Read the exact head before retrying; no second pull request is created." }, { branch, sha, ack: acked.reason });
	// REVIEWSTATE1: the bead moves to in_review only after the pull request exists; a refused move is reported, never fatal.
	const tracker = await recordCandidateReview(repo, bead, agent ?? null, number, printed ?? reuse?.url ?? null, sha);
	return {
		code: 0,
		data: {
			overall: "PUSHED", branch, sha, digest, base,
			pr: { number, url: printed ?? reuse?.url ?? null },
			hooks: { dir: hooks.dir, repo: hooks.repo, source: hooks.source },
			tracker,
		},
		verification: "UNVERIFIED",
	};
}

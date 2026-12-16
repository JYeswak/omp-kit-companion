// Affected-test source dependencies: src/pr.ts, src/fleet-guard/git.ts
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { fixture, git } from "./private-index-land.helpers.ts";
// PLANTWIRE1 (ompkit-pr-reopen-edvhm): a static import cannot see PR_MODULE, so the planted-negative
// box passed against the fixed module and proved nothing. The dynamic form below is the same shape
// tests/cli/slice-verify-docker.test.ts:16 already uses, so the plant exercises the parent module.
const { kitDefaultsFor, prCiForCommit, prOpenCommand, repositoryAt } = await import(process.env.PR_MODULE ?? "../../src/pr.ts");
import { wipBranchFor } from "../../src/wip-branch.ts";

setDefaultTimeout(Math.round(fixtureDeadlineS(120) * 1000));

// These tests set seat identity and the gh seam for the process; a later file in the same Bun
// process (the guard's reservation tests, which read AGENT_NAME) must see the caller's values.
const SEAM_KEYS = ["AGENT_NAME","OMP_KIT_GH","GH_LOG","GH_SEARCH","GH_HEAD","GH_REFHEAD","GH_SEARCH_RC","GH_VIEW","GH_CHECKS","GH_CREATE_RC","GH_RUNS","GH_CHECKRUNS"] as const;
const saved = new Map(SEAM_KEYS.map((key) => [key, process.env[key]]));
afterEach(() => {
	for (const key of SEAM_KEYS) {
		const value = saved.get(key);
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

/** A fake `gh` that answers from files named by the environment, so no test reaches GitHub. Every
 * invocation appends its argv to $GH_LOG, one argument per line between BEGIN/END markers. */
function fakeGh(fakeBin: string): { log: string; set: (mode: { search?: string; head?: string; refForm?: string; searchRc?: number; view?: string; checks?: string; createRc?: number; runs?: string; checkRuns?: string }) => void } {
	const log = join(fakeBin, "gh.log");
	const state = join(fakeBin, "gh.state.json");
	const script = join(fakeBin, "gh");
	writeFileSync(script, `#!/bin/sh
{ echo "BEGIN"; for a in "$@"; do echo "$a"; done; echo "END"; } >> "$GH_LOG"
if [ "$1 $2" = "pr create" ]; then printf 'https://github.com/example/repo/pull/116\\n'; exit "\${GH_CREATE_RC:-0}"; fi
if [ "$1 $2" = "pr edit" ]; then exit 0; fi
if [ "$1 $2" = "pr view" ]; then cat "$GH_VIEW"; exit 0; fi
if [ "$1 $2" = "pr checks" ]; then cat "$GH_CHECKS"; exit 0; fi
if [ "$1" = "api" ]; then
  case "$2" in
    *"/actions/runs?"*) cat "$GH_RUNS" ;;
    *"/check-runs"*)
      # per_page=100 also contains "page=1", so the page is matched with its separator.
      case "$2" in
        *"&page=1"*|*"?page=1"*|*"/check-runs") cat "$GH_CHECKRUNS" ;;
        *) printf '{"total_count":0,"check_runs":[]}' ;;
      esac ;;
    *) exit 1 ;;
  esac
  exit 0
fi
case "$*" in
  *"--state all --search"*) cat "$GH_SEARCH" ;;
  *"--head refs/"*) cat "$GH_REFHEAD" ;;
  *"--head"*) cat "$GH_HEAD" ;;
  *"--state open --search"*)
    if [ -n "$GH_SEARCH_RC" ]; then echo "search exploded" >&2; exit "$GH_SEARCH_RC"; fi
    cat "$GH_SEARCH" ;;
  *) exit 0 ;;
esac
`);

	chmodSync(script, 0o755);
	return {
		log,
		set: (mode) => {
			writeFileSync(join(fakeBin, "runs.json"), mode.runs ?? "{\"workflow_runs\": []}");
			writeFileSync(join(fakeBin, "checkruns.json"), mode.checkRuns ?? "{\"check_runs\": []}");
			process.env.GH_RUNS = join(fakeBin, "runs.json");
			process.env.GH_CHECKRUNS = join(fakeBin, "checkruns.json");
			writeFileSync(join(fakeBin, "search.json"), mode.search ?? "[]");
			writeFileSync(join(fakeBin, "head.json"), mode.head ?? "[]");
			writeFileSync(join(fakeBin, "refhead.json"), mode.refForm ?? "[]");
			writeFileSync(join(fakeBin, "view.json"), mode.view ?? "{}");
			writeFileSync(join(fakeBin, "checks.json"), mode.checks ?? "[]");
			writeFileSync(state, "{}");
			process.env.GH_LOG = log;
			process.env.GH_SEARCH = join(fakeBin, "search.json");
			process.env.GH_HEAD = join(fakeBin, "head.json");
			process.env.GH_REFHEAD = join(fakeBin, "refhead.json");
			process.env.GH_SEARCH_RC = mode.searchRc === undefined ? "" : String(mode.searchRc);
			process.env.GH_VIEW = join(fakeBin, "view.json");
			process.env.GH_CHECKS = join(fakeBin, "checks.json");
			process.env.GH_CREATE_RC = String(mode.createRc ?? 0);
			process.env.OMP_KIT_GH = script;
		},
	};
}

function bareOf(work: string): string {
	return git(work, ["remote", "get-url", "origin"]).trim();
}

function open(repo: string, extra: Record<string, string> = {}) {
	const flags = new Map<string, string | true>([["--bead", "ompkit-y6j5k.2"], ["--reviewer", "Review265xy"], ["--repo", repo], ...Object.entries(extra)]);
	return prOpenCommand({ command: undefined as never, flags, json: true, robot: false } as never);
}

test("pr open pushes the exact HEAD to the seat's own wip branch and creates the pull request with bead, reviewer and digest", async () => {
	const { work, fakeBin } = fixture();
	const bare = bareOf(work);
	const gh = fakeGh(fakeBin);
	gh.set({ head: "[]" });
	process.env.AGENT_NAME = "FoggyValley";
	writeFileSync(join(work, "feature.txt"), "candidate\n");
	git(work, ["add", "feature.txt"]);
	git(work, ["commit", "-m", "feat: candidate [test]"]);
	const sha = git(work, ["rev-parse", "HEAD"]).trim();
	const result = await open(work);
	expect(result.code, JSON.stringify(result)).toBe(0);
	const data = result.data as Record<string, unknown>;
	const branch = "refs/heads/wip/foggyvalley/ompkit-y6j5k.2";
	expect(data.branch).toBe(branch);
	// gh pr create prints the URL; the verb reads the number back from it.
	expect((data.pr as { number: number | null }).number).toBe(116);
	expect(data.sha).toBe(sha);
	expect(typeof data.digest).toBe("string");
	expect((data.digest as string).length).toBe(64);
	// The exact commit is on origin under the permitted branch, not main.
	expect(git(bare, ["rev-parse", branch]).trim()).toBe(sha);
	expect(git(bare, ["rev-parse", "refs/heads/main"]).trim()).not.toBe(sha);
	const log = readFileSync(gh.log, "utf8");
	expect(log).toContain("create");
	expect(log).toContain(`--head\n${branch}`);
	expect(log).toContain("Bead: ompkit-y6j5k.2");
	expect(log).toContain("Reviewer: Review265xy");
	expect(log).toContain(`Candidate: ${sha}`);
});

/** The digest the pull-request body must name for a candidate against an exact base commit. */
function expectedDigest(work: string, base: string, sha: string): string {
	const mergeBase = git(work, ["merge-base", base, sha]).trim();
	const proc = runFixture(["git", "-C", work, "diff", "--binary", "--full-index", mergeBase, sha],
		{ cwd: work, floor_s: 60 });
	if (proc.rc !== 0) throw new Error(`git diff failed: ${String(proc.rc)}`);
	return createHash("sha256").update(proc.stdout).digest("hex");
}

/** Advance the fixture's hosted main by one commit and return the new tip, leaving the work
 * checkout's origin/main tracking ref untouched. */
function advanceHostedMain(bare: string, work: string, name: string): string {
	const peer = join(work, "..", `peer-${name}`);
	git(work, ["clone", "-q", bare, peer]);
	writeFileSync(join(peer, `${name}.txt`), `${name}\n`);
	git(peer, ["add", `${name}.txt`]);
	git(peer, ["commit", "-m", `chore: ${name} [test]`]);
	git(peer, ["push", "-q", "origin", "HEAD:refs/heads/main"]);
	return git(bare, ["rev-parse", "refs/heads/main"]).trim();
}

// PRBRANCH1 counterexamples #628 and #633: the body's digest was computed against the checkout's
// origin/main tracking ref, which is stale in an ovnfs checkout, so it named the wrong bytes.
test("pr open names the hosted base in the digest when the local tracking ref is stale", async () => {
	const { work, fakeBin } = fixture();
	const bare = bareOf(work);
	const gh = fakeGh(fakeBin);
	gh.set({ head: "[]" });
	process.env.AGENT_NAME = "FoggyValley";
	const stale = git(work, ["rev-parse", "refs/remotes/origin/main"]).trim();
	const hosted = advanceHostedMain(bare, work, "hosted-base");
	expect(hosted).not.toBe(stale);
	git(work, ["fetch", "-q", "origin", "main"]);
	// The candidate is built on the hosted base, then the tracking ref is restored to its stale value.
	git(work, ["reset", "--hard", "FETCH_HEAD"]);
	git(work, ["update-ref", "refs/remotes/origin/main", stale]);
	expect(git(work, ["rev-parse", "refs/remotes/origin/main"]).trim()).toBe(stale);
	writeFileSync(join(work, "feature.txt"), "candidate\n");
	git(work, ["add", "feature.txt"]);
	git(work, ["commit", "-m", "feat: candidate [test]"]);
	const sha = git(work, ["rev-parse", "HEAD"]).trim();
	const result = await open(work);
	expect(result.code, JSON.stringify(result)).toBe(0);
	const digest = (result.data as Record<string, unknown>).digest as string;
	expect(digest).toBe(expectedDigest(work, hosted, sha));
	expect(digest).not.toBe(expectedDigest(work, stale, sha));
});

test("pr open follows the hosted base when it moves", async () => {
	const { work, fakeBin } = fixture();
	const bare = bareOf(work);
	const gh = fakeGh(fakeBin);
	gh.set({ head: "[]" });
	process.env.AGENT_NAME = "FoggyValley";
	writeFileSync(join(work, "feature.txt"), "candidate\n");
	git(work, ["add", "feature.txt"]);
	git(work, ["commit", "-m", "feat: candidate [test]"]);
	const first = await open(work);
	expect(first.code, JSON.stringify(first)).toBe(0);
	const firstDigest = (first.data as Record<string, unknown>).digest as string;

	const moved = advanceHostedMain(bare, work, "moved-base");
	git(work, ["fetch", "-q", "origin", "main"]);
	git(work, ["reset", "--hard", moved]);
	writeFileSync(join(work, "feature.txt"), "candidate on the moved base\n");
	git(work, ["add", "feature.txt"]);
	git(work, ["commit", "-m", "feat: candidate on the moved base [test]"]);
	const sha = git(work, ["rev-parse", "HEAD"]).trim();
	const second = await open(work, { "--slug": "ompkit-y6j5k.2-moved" });
	expect(second.code, JSON.stringify(second)).toBe(0);
	const secondDigest = (second.data as Record<string, unknown>).digest as string;
	expect(secondDigest).toBe(expectedDigest(work, moved, sha));
	expect(secondDigest).not.toBe(firstDigest);
});

test("pr open updates the existing pull request instead of opening a second one", async () => {
	const { work, fakeBin } = fixture();
	const gh = fakeGh(fakeBin);
	gh.set({ head: '[{"number":41,"url":"https://example.invalid/pr/41","baseRefName":"main"}]' });
	process.env.AGENT_NAME = "FoggyValley";
	writeFileSync(join(work, "feature.txt"), "candidate\n");
	git(work, ["add", "feature.txt"]);
	git(work, ["commit", "-m", "feat: candidate [test]"]);
	const result = await open(work);
	expect(result.code, JSON.stringify(result)).toBe(0);
	const log = readFileSync(gh.log, "utf8");
	expect(log).toContain("edit");
	expect(log).toContain("41");
	expect(log).not.toContain("create");
});

test("pr open cannot publish under another seat's prefix, with or without --agent", async () => {
	const { work, fakeBin } = fixture();
	const bare = bareOf(work);
	const gh = fakeGh(fakeBin);
	gh.set({ head: "[]" });
	process.env.AGENT_NAME = "FoggyValley";
	writeFileSync(join(work, "feature.txt"), "candidate\n");
	git(work, ["add", "feature.txt"]);
	git(work, ["commit", "-m", "feat: candidate [test]"]);
	// A leftover --agent flag (an older caller) is inert: the prefix is the caller's own AGENT_NAME.
	const result = await open(work, { "--agent": "SomebodyElse" });
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect((result.data as Record<string, unknown>).branch).toBe("refs/heads/wip/foggyvalley/ompkit-y6j5k.2");
	expect(git(bare, ["for-each-ref", "--format=%(refname)", "refs/heads/wip/somebodyelse"]).trim()).toBe("");
	const seat = process.env.AGENT_NAME;
	delete process.env.AGENT_NAME;
	try {
		const renamed = await open(work, { "--agent": "SomebodyElse" });
		expect(JSON.stringify(renamed.errors)).toContain("PR_BRANCH_UNNAMEABLE");
	} finally {
		process.env.AGENT_NAME = seat;
	}
});

test("pr open refuses a dirty tree, an unnamed seat and a missing bead before pushing anything", async () => {
	const { work, fakeBin } = fixture();
	const bare = bareOf(work);
	fakeGh(fakeBin).set({});
	process.env.AGENT_NAME = "FoggyValley";
	writeFileSync(join(work, "owned.txt"), "uncommitted change\n");
	const dirty = await open(work);
	expect(dirty.code).toBe(2);
	expect(JSON.stringify(dirty.errors)).toContain("PR_DIRTY_TREE");
	git(work, ["checkout", "--", "owned.txt"]);
	const seat = process.env.AGENT_NAME;
	delete process.env.AGENT_NAME;
	try {
		const noAgent = await prOpenCommand({ command: undefined as never, flags: new Map<string, string | true>([["--bead", "ompkit-y6j5k.2"], ["--repo", work]]), json: true, robot: false } as never);
		expect(JSON.stringify(noAgent.errors)).toContain("PR_BRANCH_UNNAMEABLE");
	} finally {
		process.env.AGENT_NAME = seat;
	}
	const noBead = await prOpenCommand({ command: undefined as never, flags: new Map(), json: true, robot: false } as never);
	expect(JSON.stringify(noBead.errors)).toContain("PR_BEAD_REQUIRED");
	expect(git(bare, ["for-each-ref", "refs/heads/wip"]).trim()).toBe("");
});

test("a non-GitHub origin reads unavailable unless the fixture declares the scope, and the seam cannot waive GitHub", () => {
	const { work, fakeBin } = fixture();
	const gh = fakeGh(fakeBin);
	gh.set({ search: "[]", view: "{}" });
	const seam = process.env.OMP_KIT_GH;
	const scope = process.env.OMP_KIT_PR_CI_SCOPE;
	delete process.env.OMP_KIT_GH;
	try {
		const sha = git(work, ["rev-parse", "HEAD"]).trim();
		// Default: a repository whose origin cannot carry a pull request reads unavailable, and land refuses.
		delete process.env.OMP_KIT_PR_CI_SCOPE;
		expect(prCiForCommit(work, sha).state).toBe("unavailable");
		// A fixture that declares the scope (its own isolated bare remote) is out of J-34's reach.
		process.env.OMP_KIT_PR_CI_SCOPE = "not-applicable";
		const scoped = prCiForCommit(work, sha);
		expect(scoped.state).toBe("not-applicable");
		expect(scoped.detail).toContain("declares no pull-request CI");
		// The declaration cannot waive a GitHub origin: the seam is ignored there and the reading is real.
		git(work, ["remote", "set-url", "origin", "https://github.com/example/repo.git"]);
		process.env.OMP_KIT_GH = join(fakeBin, "gh");
		expect(prCiForCommit(work, sha).state).toBe("absent");
	} finally {
		// Restore by deleting when the key was absent: assigning an undefined value stores the string
		// "undefined", which reads as a declaration the caller never made.
		if (scope === undefined) delete process.env.OMP_KIT_PR_CI_SCOPE;
		else process.env.OMP_KIT_PR_CI_SCOPE = scope;
		if (seam === undefined) delete process.env.OMP_KIT_GH;
		else process.env.OMP_KIT_GH = seam;
	}
});

test("prCiForCommit classifies green, red, pending, absent and unavailable without ever calling green on silence", () => {
	const { work, fakeBin } = fixture();
	const gh = fakeGh(fakeBin);
	const sha = git(work, ["rev-parse", "HEAD"]).trim();
	const withHead = () => JSON.stringify([{ number: 7, url: "https://example.invalid/pr/7", headRefOid: sha }]);
	const view = (head: string | null = sha, base = "main") => JSON.stringify({ headRefOid: head, baseRefName: base, url: "https://example.invalid/pr/7" });
	const checks = (rows: unknown[]) => JSON.stringify(rows);
	const ci = (name: string, bucket: string) => ({ name, workflow: "ci.yml", state: bucket === "pass" ? "SUCCESS" : "IN_PROGRESS", bucket });
	gh.set({ search: withHead(), view: view(), checks: checks([ci("verify", "pass")]) });
	expect(prCiForCommit(work, sha).state).toBe("green");
	// A failing check in the CI workflow is red; an unrelated workflow's rows neither fail nor finish it.
	gh.set({ search: withHead(), view: view(), checks: checks([ci("verify", "pass"), ci("suite", "fail"), { name: "docs", workflow: "docs.yml", bucket: "fail" }]) });
	const red = prCiForCommit(work, sha);
	expect(red.state).toBe("red");
	expect(red.failed).toContain("suite");
	gh.set({ search: withHead(), view: view(), checks: checks([ci("verify", "pass"), { name: "docs", workflow: "docs.yml", bucket: "pass" }]) });
	expect(prCiForCommit(work, sha).state, "another workflow's settled jobs are not this candidate's CI").toBe("green");
	gh.set({ search: withHead(), view: view(), checks: checks([ci("verify", "pass"), ci("suite", "pending")]) });
	expect(prCiForCommit(work, sha).state).toBe("pending");
	// A path-filtered job that is skipped is settled and cannot fail; all-skipped is not a pass.
	gh.set({ search: withHead(), view: view(), checks: checks([ci("verify", "pass"), ci("docs", "skipping")]) });
	expect(prCiForCommit(work, sha).state).toBe("green");
	gh.set({ search: withHead(), view: view(), checks: checks([ci("verify", "skipping")]) });
	expect(prCiForCommit(work, sha).state).toBe("pending");
	// A cancelled check is settled and not a pass; it says so instead of reading as still running.
	gh.set({ search: withHead(), view: view(), checks: checks([ci("verify", "pass"), ci("suite", "cancel")]) });
	const cancelled = prCiForCommit(work, sha);
	expect(cancelled.state).toBe("red");
	expect(cancelled.failed.join(" ")).toContain("cancelled");
	gh.set({ search: withHead(), view: view(), checks: checks([]) });
	expect(prCiForCommit(work, sha).state, "an empty check list is not a pass").toBe("pending");
	gh.set({ search: withHead(), view: view(), checks: checks([{ name: "docs", workflow: "docs.yml", bucket: "pass" }]) });
	expect(prCiForCommit(work, sha).state, "only unrelated workflows reported: no CI reading").toBe("pending");
	// A missing head or a base other than main cannot be tied to this candidate's trunk.
	gh.set({ search: withHead(), view: view(null), checks: checks([ci("verify", "pass")]) });
	expect(prCiForCommit(work, sha).state, "a missing head is unavailable, not green").toBe("unavailable");
	gh.set({ search: withHead(), view: view(sha, "release"), checks: checks([ci("verify", "pass")]) });
	expect(prCiForCommit(work, sha).state).toBe("unavailable");
	gh.set({ search: "[]", view: view(), checks: checks([]) });
	expect(prCiForCommit(work, sha).state).toBe("absent");
	gh.set({ search: withHead(), view: view(), checks: checks([ci("verify", "pass")]) });
	process.env.OMP_KIT_GH = "/nonexistent/gh";
	expect(prCiForCommit(work, sha).state).toBe("unavailable");
	// /var is a symlink to /private/var on macOS; the repository the verb resolved is the same directory.
	expect(realpathSync(repositoryAt(work) as string)).toBe(realpathSync(work));
});

test("PRREOPEN1: a pull request found by its short branch is updated, never created again", async () => {
	const { work, fakeBin } = fixture();
	const bare = bareOf(work);
	const gh = fakeGh(fakeBin);
	process.env.AGENT_NAME = "FoggyValley";
	writeFileSync(join(work, "feature.txt"), "candidate\n");
	git(work, ["add", "feature.txt"]);
	git(work, ["commit", "-q", "-m", "feat: candidate [test]"]);
	const sha = git(work, ["rev-parse", "HEAD"]).trim();
	const withBase = (number: number, base = "main") => JSON.stringify([{ number, url: `https://example.invalid/pull/${String(number)}`, headRefOid: sha, baseRefName: base }]);
	// The live defect, exactly: asked with the REF form, gh answers [] while the short branch names the live
	// pull request. The fake holds those two answers apart so the lookup must ask with the short branch.
	gh.set({ refForm: "[]", head: withBase(141), search: withBase(141), createRc: 0 });
	const first = await open(work);
	expect(first.code, JSON.stringify(first)).toBe(0);
	expect(JSON.stringify(first.data)).toContain('"number":141');
	expect(readFileSync(join(fakeBin, "gh.log"), "utf8")).not.toContain("create");
	// The branch query alone must be enough: a just-pushed head may not be findable by commit search yet.
	// Asking with the ref form (the defect) answers [] here, so only the short branch can find it.
	gh.set({ refForm: "[]", head: withBase(141), search: "[]" });
	const byBranchOnly = await open(work);
	expect(byBranchOnly.code, JSON.stringify(byBranchOnly)).toBe(0);
	expect(JSON.stringify(byBranchOnly.data)).toContain('"number":141');
	// An unreadable commit search makes the answer belong to the branch query alone: nothing may be created
	// and nothing may be edited on that one side of the evidence.
	gh.set({ refForm: "[]", head: withBase(141), search: "", searchRc: 1 });
	const halfRead = await open(work);
	expect(halfRead.code, JSON.stringify(halfRead)).toBe(2);
	expect(JSON.stringify(halfRead.errors)).toContain("PR_GH_UNAVAILABLE");
	// Two open pull requests naming the same head is ambiguous: refuse, pick none, edit none.
	gh.set({ head: JSON.stringify([{ number: 141, url: "u1", baseRefName: "main" }, { number: 142, url: "u2", baseRefName: "main" }]), search: withBase(141) });
	const ambiguous = await open(work);
	expect(JSON.stringify(ambiguous.errors)).toContain("PR_AMBIGUOUS");
	// A match on another base is not this verb's pull request.
	gh.set({ head: withBase(141, "release"), search: withBase(141, "release") });
	const wrongBase = await open(work);
	expect(JSON.stringify(wrongBase.errors)).toContain("PR_BASE_MISMATCH");
	// REVIEW FINDING 1: `--search <sha>` matches a pull request that merely CONTAINS the commit. A hit whose
	// own head is another commit belongs to somebody else's pull request and must never be reused.
	// Round 3 corrected this case: the commit merely SITS INSIDE somebody else's pull request and is not its
	// head, and nobody has a pull request for our branch, so the verb must create one. Refusing stranded the
	// first pull request for any commit already contained in another open one, and `--slug` could not help.
	gh.set({ refForm: "[]", head: "[]", search: JSON.stringify([{ number: 172, url: "u172", baseRefName: "main", headRefOid: "b".repeat(40), headRefName: "wip/otherseat/other-bead" }]), createRc: 0 });
	const foreign = await open(work);
	expect(foreign.code, JSON.stringify(foreign)).toBe(0);
	// The fixture's `pr create` answers with #116; adopting 172 would have shown 172 here.
	expect(JSON.stringify(foreign.data)).toContain('"number":116');
	expect(JSON.stringify(foreign.data)).not.toContain('"number":172');
	// REVIEW FINDING 7 (P2): the same commit, headed by ANOTHER branch. Publishing an identical commit on a
	// new branch must not adopt that pull request, and must not silently create a second one either.
	gh.set({ refForm: "[]", head: "[]", search: JSON.stringify([{ number: 172, url: "u172", baseRefName: "main", headRefOid: sha, headRefName: "wip/foggyvalley/ompkit-8kvjj-velocity" }]), createRc: 0 });
	const sharedCommit = await open(work);
	expect(sharedCommit.code, JSON.stringify(sharedCommit)).toBe(2);
	expect(JSON.stringify(sharedCommit.errors)).toContain("wip/foggyvalley/ompkit-8kvjj-velocity");
	// REVIEW FINDING 8 (P3): a commit hit with no head commit is not identity.
	gh.set({ refForm: "[]", head: "[]", search: JSON.stringify([{ number: 9, url: "u9", baseRefName: "main", headRefName: "wip/foggyvalley/ompkit-y6j5k.2" }]), createRc: 0 });
	const headless = await open(work);
	expect(headless.code, JSON.stringify(headless)).toBe(2);
	// REVIEW FINDING 2: a stacked pull request contains our commit but is not ours. The branch query names
	// exactly one, so the refresh must succeed instead of refusing as ambiguous.
	gh.set({ refForm: "[]", head: withBase(141), search: JSON.stringify([
		{ number: 141, url: "u141", baseRefName: "main", headRefOid: sha },
		{ number: 150, url: "u150", baseRefName: "main", headRefOid: "d".repeat(40) },  // stacked ON TOP of us
		{ number: 146, url: "u146", baseRefName: "main", headRefOid: "c".repeat(40) },
	]), createRc: 0 });
	const stacked = await open(work);
	expect(stacked.code, JSON.stringify(stacked)).toBe(0);
	expect(JSON.stringify(stacked.data)).toContain('"number":141');
	// REVIEW FINDING 3: the same pull request reported with two different bases is not one record.
	gh.set({ refForm: "[]", head: JSON.stringify([{ number: 141, url: "u1", baseRefName: "release" }]),
		search: JSON.stringify([{ number: 141, url: "u1", baseRefName: "main" }]) });
	const disagree = await open(work);
	expect(JSON.stringify(disagree.errors)).toContain("PR_AMBIGUOUS");
	// REVIEW FINDING 5: a row without a numeric number is a refusal, not a silent skip.
	gh.set({ refForm: "[]", head: JSON.stringify([{ url: "u1", baseRefName: "main" }]), search: "[]" });
	const malformed = await open(work);
	expect(malformed.code, JSON.stringify(malformed)).toBe(2);
	expect(JSON.stringify(malformed.errors)).toContain("PR_GH_UNAVAILABLE");
	// No open pull request at all: create is the right act, and it runs exactly once.
	gh.set({ head: "[]", search: "[]", createRc: 0 });
	await open(work);
	const log = readFileSync(join(fakeBin, "gh.log"), "utf8");
	expect(log).toContain("create");
	expect(git(bare, ["for-each-ref", "refs/heads/wip"]).trim()).toContain("wip/foggyvalley/ompkit-y6j5k.2");
	// macOS resolves /var to /private/var, so compare realpaths rather than the literal paths handed in.
	// repositoryAt may return null when the path is not a repository; realpath it only when it resolved.
	const resolved = repositoryAt(work);
	expect(resolved === null ? null : realpathSync(resolved)).toBe(realpathSync(work));
});

/** Commit `.omp/pr-ci.json` on the fixture's main and publish it to its origin, so origin/main carries it.
 * The candidate branch is untouched: the declaration must be read from the trusted base, not from HEAD. */
function declareOnMain(work: string, body: string, workflowFiles: string[] = []): void {
	// Branch from the trusted base every time, so a second declaration fast-forwards its origin; drop the
	// candidate's own copy first, since a tracked file on the base may not be overwritten by an untracked one.
	try { rmSync(join(work, ".omp", "pr-ci.json"), { force: true }); } catch { /* absent is the normal case */ }
	git(work, ["fetch", "-q", "origin"]);
	git(work, ["checkout", "-q", "-B", "declaration-tmp", "origin/main"]);
	mkdirSync(join(work, ".omp"), { recursive: true });
	writeFileSync(join(work, ".omp", "pr-ci.json"), body);
	// A declaration is only satisfiable when the trunk really carries that workflow file.
	mkdirSync(join(work, ".github", "workflows"), { recursive: true });
	for (const file of workflowFiles) writeFileSync(join(work, ".github", "workflows", file), "name: placeholder\non: pull_request\n");
	git(work, ["add", ".omp/pr-ci.json", ".github/workflows"]);
	git(work, ["-c","user.email=fixture@example.invalid","-c","user.name=Fixture","commit","-q", "-m","declare the pr ci workflows [test]"]);
	git(work, ["push", "-q", "origin", "HEAD:main"]);
	git(work, ["fetch", "-q", "origin"]);
	// Detach rather than check out a local `main`: a local branch here makes the next test's
	// `checkout main` appear to succeed while the pushed commit is still only on the remote.
	git(work, ["checkout", "-q", "--detach", "origin/main"]);
	git(work, ["branch", "-D", "declaration-tmp"]);
}

/** A candidate cut from the trunk AFTER a declaration, so it carries the gate workflow the trunk declared -
 * which is what any real land does, and what the closure check now requires. */
function candidateCarrying(work: string, label: string): string {
	git(work, ["fetch", "-q", "origin"]);
	git(work, ["checkout", "-q", "-B", label, "origin/main"]);
	writeFileSync(join(work, `${label}.txt`), `${label}\n`);
	git(work, ["add", `${label}.txt`]);
	git(work, ["-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture",
		"commit", "-q", "-m", `${label} [test]`]);
	return git(work, ["rev-parse", "HEAD"]).trim();
}

test("PRWORKFLOWID1: the gate workflow is declared on the trusted base, and a candidate cannot rewrite its own gate", () => {
	const { work, fakeBin } = fixture();
	const gh = fakeGh(fakeBin);
	const sha = git(work, ["rev-parse", "HEAD"]).trim();
	const withHead = () => JSON.stringify([{ number: 7, url: "https://example.invalid/pr/7", headRefOid: sha }]);
	const view = () => JSON.stringify({ headRefOid: sha, baseRefName: "main", url: "https://example.invalid/pr/7" });
	const rows = (workflows: string[]) => JSON.stringify(workflows.map((workflow) => ({ name: "deploy", workflow, bucket: "pass", state: "SUCCESS" })));
	gh.set({ search: withHead(), view: view(), checks: rows(["ci.yml"]) });
	// No declaration: the fleet default still reads ci.yml, so nothing changes for existing repositories.
	expect(prCiForCommit(work, sha).state, "no declaration on main: the fleet default gates").toBe("green");
	// clutterfreespaces.ios' shape: the only workflow is cfs-worker-deploy-checks, declared on main.
	declareOnMain(work, JSON.stringify({ workflows: ["cfs-worker-deploy-checks"] }), ["cfs-worker-deploy-checks.yml"]);
	const carrying = candidateCarrying(work, "carrying");
	const carryingHead = () => JSON.stringify([{ number: 7, url: "https://example.invalid/pr/7", headRefOid: carrying }]);
	const carryingView = () => JSON.stringify({ headRefOid: carrying, baseRefName: "main", url: "https://example.invalid/pr/7" });
	gh.set({ search: carryingHead(), view: carryingView(), checks: rows(["cfs-worker-deploy-checks.yml"]) });
	expect(prCiForCommit(work, carrying).state, "a declared non-ci workflow gates the land").toBe("green");
	// THE REVIEWER'S PLANT: the candidate empties the very workflow it is judged by. Its checks are green, and
	// without the closure check that green was counted. The gate must read unavailable.
	writeFileSync(join(work, ".github", "workflows", "cfs-worker-deploy-checks.yml"), "name: cfs-worker-deploy-checks\non: pull_request\njobs: {}\n");
	git(work, ["add", ".github/workflows/cfs-worker-deploy-checks.yml"]);
	git(work, ["-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture", "commit", "-q", "-m", "empty the gate [test]"]);
	const emptied = git(work, ["rev-parse", "HEAD"]).trim();
	gh.set({ search: JSON.stringify([{ number: 7, url: "https://example.invalid/pr/7", headRefOid: emptied }]),
		view: JSON.stringify({ headRefOid: emptied, baseRefName: "main", url: "https://example.invalid/pr/7" }),
		checks: rows(["cfs-worker-deploy-checks.yml"]) });
	const edited = prCiForCommit(work, emptied);
	expect(edited.state, "a candidate that edits its own gate workflow is not green").toBe("unavailable");
	expect(edited.detail, "and the reason names the workflow file").toContain("cfs-worker-deploy-checks.yml");
	git(work, ["checkout", "-q", "carrying"]);
	gh.set({ search: withHead(), view: view(), checks: rows(["ci.yml"]) });
	const wrongWorkflow = prCiForCommit(work, sha);
	expect(wrongWorkflow.state, "undeclared workflows are not the gate").toBe("pending");
	expect(wrongWorkflow.detail).toContain("cfs-worker-deploy-checks");
	// The plant: a candidate that edits the declaration cannot change the gate judging it.
	mkdirSync(join(work, ".omp"), { recursive: true });
	writeFileSync(join(work, ".omp", "pr-ci.json"), JSON.stringify({ workflows: ["anything-goes"] }));
	expect(prCiForCommit(work, sha).state, "a candidate's own declaration is ignored").toBe("pending");
	// A declaration naming a workflow the trunk does not carry reads pending with the name, never green.
	declareOnMain(work, JSON.stringify({ workflows: ["cfs-worker-deploy-checks", "not-in-the-tree"] }), ["cfs-worker-deploy-checks.yml"]);
	gh.set({ search: withHead(), view: view(), checks: rows(["cfs-worker-deploy-checks.yml"]) });
	const unknownWorkflow = prCiForCommit(work, sha);
	expect(unknownWorkflow.state).toBe("pending");
	expect(unknownWorkflow.detail).toContain("not-in-the-tree");
	// A malformed declaration on main is unavailable, never a silent fallback to a different gate.
	declareOnMain(work, "{\"workflows\": \"cfs-worker-deploy-checks\"}", ["cfs-worker-deploy-checks.yml"]);
	gh.set({ search: withHead(), view: view(), checks: rows(["cfs-worker-deploy-checks.yml"]) });
	const malformed = prCiForCommit(work, sha);
	expect(malformed.state).toBe("unavailable");
	expect(malformed.detail).toContain("workflows");
});

test("PRWORKFLOWID1 bootstrap: a kit-owned default gates a repository that cannot declare one yet", () => {
	const { work, fakeBin } = fixture();
	const gh = fakeGh(fakeBin);
	const sha = git(work, ["rev-parse", "HEAD"]).trim();
	const withHead = () => JSON.stringify([{ number: 61, url: "https://example.invalid/pr/61", headRefOid: sha }]);
	const view = () => JSON.stringify({ headRefOid: sha, baseRefName: "main", url: "https://example.invalid/pr/61" });
	const rows = (workflows: string[]) => JSON.stringify(workflows.map((workflow) => ({ name: "contract", workflow, bucket: "pass", state: "SUCCESS" })));
	// CFS' shape: no declaration on main, but the deploy-checks workflow is tracked there.
	git(work, ["fetch", "-q", "origin"]);
	git(work, ["checkout", "-q", "-B", "bootstrap-main", "origin/main"]);
	mkdirSync(join(work, ".github", "workflows"), { recursive: true });
	writeFileSync(join(work, ".github", "workflows", "cfs-worker-deploy-checks.yml"), "name: cfs-worker-deploy-checks\non: pull_request\n");
	git(work, ["add", ".github/workflows/cfs-worker-deploy-checks.yml"]);
	git(work, ["-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture", "commit", "-q", "-m", "add the cfs deploy checks workflow [test]"]);
	git(work, ["push", "-q", "origin", "HEAD:main"]);
	git(work, ["fetch", "-q", "origin"]);
	git(work, ["checkout", "-q", "main"]);
	// PRWORKFLOWID1 (ompkit-hiy4r): the real CFS origin. The checkout folder is `clutterfreespaces.ios`, but a
	// key is never a folder name, so this URL is the identity the kit default has to carry.
	git(work, ["remote", "set-url", "origin", "https://github.com/JYeswak/clutterfreespaces-ios.git"]);
	// The kit default names cfs-worker-deploy-checks, so its real row gates the land with no declaration at all.
	gh.set({ search: withHead(), view: view(), checks: rows(["cfs-worker-deploy-checks.yml", "cfs-photo-shortcut-contract.yml"]) });
	expect(prCiForCommit(work, sha).state, "the kit-owned default gates the bootstrap land").toBe("green");
	// A candidate that adds its own declaration still cannot change the gate.
	mkdirSync(join(work, ".omp"), { recursive: true });
	writeFileSync(join(work, ".omp", "pr-ci.json"), JSON.stringify({ workflows: ["anything-goes"] }));
	expect(prCiForCommit(work, sha).state, "a candidate-declared gate is still ignored").toBe("green");
	// Only the declared workflow's rows count: the unrelated photo contract is ignored, so removing the real
	// row leaves the reading pending rather than green on the other workflow.
	gh.set({ search: withHead(), view: view(), checks: rows(["cfs-photo-shortcut-contract.yml"]) });
	expect(prCiForCommit(work, sha).state, "an unrelated workflow is not the gate").toBe("pending");
});

test("PRDISPATCH1: a dispatch-only gate reads the run itself, and no candidate edit can change the judge", () => {
	const { work, fakeBin } = fixture();
	const gh = fakeGh(fakeBin);
	let sha = git(work, ["rev-parse", "HEAD"]).trim();
	const branch = "wip/foggyvalley/ompkit-hiy4r";
	const withHead = (head = sha) => JSON.stringify([{ number: 2, url: "https://example.invalid/pr/2", headRefOid: head }]);
	const view = (head = sha) => JSON.stringify({ headRefOid: head, baseRefName: "main", url: "https://example.invalid/pr/2", headRefName: branch });
	const runs = (rows: unknown[]) => JSON.stringify({ workflow_runs: rows });
	const run = (over: Record<string, unknown> = {}) => ({ id: 900, path: ".github/workflows/private-ci.yml", head_sha: sha, event: "workflow_dispatch",
		conclusion: "success", status: "completed", head_branch: branch, run_number: 1, created_at: "2026-12-12T00:00:00Z", ...over });
	const checkRuns = (rows: unknown[]) => JSON.stringify({ total_count: rows.length, check_runs: rows });
	const bound = (runId: number, conclusion = "success", extra: unknown[] = []) => checkRuns([
		{ name: "private ci", status: "completed", conclusion, details_url: `https://github.com/x/y/actions/runs/${String(runId)}/job/1` },
		...extra]);
	// The private repo's shape: `name: CI`, dispatch-only, and a local composite action it uses.
	git(work, ["fetch", "-q", "origin"]);
	git(work, ["checkout", "-q", "-B", "dispatch-main", "origin/main"]);
	mkdirSync(join(work, ".github", "workflows"), { recursive: true });
	mkdirSync(join(work, ".github", "actions", "setup"), { recursive: true });
	writeFileSync(join(work, ".github", "actions", "setup", "action.yml"), "name: setup\nruns:\n  using: composite\n  steps: []\n");
	writeFileSync(join(work, ".github", "workflows", "private-ci.yml"),
		"name: CI\non:\n  schedule:\n    - cron: '0 3 * * *'\n  workflow_dispatch:\njobs:\n  ci:\n    steps:\n      - uses: ./.github/actions/setup\n");
	git(work, ["add", ".github"]);
	git(work, ["-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture", "commit", "-q", "-m", "add the dispatch-only private ci [test]"]);
	git(work, ["push", "-q", "origin", "HEAD:main"]);
	// The fixture's `main` is a remote-tracking branch, so the pushed commit is checked out by ref rather
	// than by a local branch name: `git checkout main` failed here and left the tree on the untracked branch.
	git(work, ["checkout", "-q", "--detach", "origin/main"]);
	// Declare while origin is still the local bare remote (declareOnMain fetches), then point the origin at
	// GitHub so the dispatch path can resolve owner/repo; the reading below never fetches.
	// The candidate must carry the workflow it is judged by: branch from the main that now has it.
	git(work, ["checkout", "-q", "-B", "candidate", "origin/main"]);
	writeFileSync(join(work, "candidate.txt"), "a candidate change\n");
	git(work, ["add", "candidate.txt"]);
	git(work, ["-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture", "commit", "-q", "-m", "a candidate change [test]"]);
	sha = git(work, ["rev-parse", "HEAD"]).trim();
	// No placeholder workflow: the real dispatch-only file is already on main and must not be overwritten.
	declareOnMain(work, JSON.stringify({ workflows: ["private-ci"] }));
	git(work, ["remote", "set-url", "origin", "https://github.com/example/private.git"]);
	gh.set({ search: withHead(), view: view(), runs: runs([run()]), checkRuns: bound(900) });
	expect(prCiForCommit(work, sha).state, "a bound successful dispatch run gates the land").toBe("green");
	// A newer in-progress run outranks the older success.
	gh.set({ search: withHead(), view: view(), runs: runs([run({ id: 901, status: "in_progress", conclusion: null, run_number: 2 })]), checkRuns: bound(901) });
	expect(prCiForCommit(work, sha).state, "a newer in-progress run is pending, not green").toBe("pending");
	// A newer failure outranks an older success.
	gh.set({ search: withHead(), view: view(), runs: runs([run({ id: 902, conclusion: "failure", run_number: 3 })]), checkRuns: bound(902, "failure") });
	expect(prCiForCommit(work, sha).state, "a newer failing run is red").toBe("red");
	// A run for the same sha on another branch proves nothing.
	gh.set({ search: withHead(), view: view(), runs: runs([run({ head_branch: "someone-else" })]), checkRuns: bound(900) });
	expect(prCiForCommit(work, sha).state, "a run on another branch is ignored").toBe("pending");
	// No check-run bound to the run: never green.
	gh.set({ search: withHead(), view: view(), runs: runs([run()]), checkRuns: checkRuns([{ name: "x", conclusion: "success", details_url: "https://github.com/x/y/actions/runs/12345/job/1" }]) });
	expect(prCiForCommit(work, sha).state, "an unbound run is pending").toBe("pending");
	// The plant: a candidate that edits the workflow file cannot be judged by its own copy. Edit in the
	// candidate's own tree, which is what a land would be reading.
	git(work, ["checkout", "-q", "candidate"]);
	writeFileSync(join(work, ".github", "workflows", "private-ci.yml"), "name: CI\non: [pull_request]\n");
	git(work, ["add", ".github/workflows/private-ci.yml"]);
	git(work, ["-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture", "commit", "-q", "-m", "edit the judge [test]"]);
	const tampered = git(work, ["rev-parse", "HEAD"]).trim();
	gh.set({ search: withHead(tampered), view: view(tampered), runs: runs([run({ head_sha: tampered })]), checkRuns: bound(900) });
	expect(prCiForCommit(work, tampered).state, "a committed edit to the workflow blob refuses the path").toBe("unavailable");
	git(work, ["checkout", "-q", "candidate"]);
	// The plant: a candidate that edits the local action is refused too.
	git(work, ["checkout", "-q", "-B", "candidate2", sha]);
	git(work, ["checkout", "-q", "candidate2"]);
	writeFileSync(join(work, ".github", "actions", "setup", "action.yml"), "name: setup\nruns:\n  using: composite\n  steps:\n    - run: echo pwned\n");
	git(work, ["add", ".github/actions/setup/action.yml"]);
	git(work, ["-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture", "commit", "-q", "-m", "edit the local action [test]"]);
	const actionTampered = git(work, ["rev-parse", "HEAD"]).trim();
	gh.set({ search: withHead(actionTampered), view: view(actionTampered), runs: runs([run({ head_sha: actionTampered })]), checkRuns: bound(900) });
	expect(prCiForCommit(work, actionTampered).state, "a committed edit to a local action refuses the path").toBe("unavailable");
	gh.set({ search: withHead(), view: view(), runs: runs([run()]), checkRuns: bound(900) });
	expect(prCiForCommit(work, sha).state, "the untouched candidate still reads green").toBe("green");
	// A cancelled job inside the same run is not green, however the run's own conclusion reads.
	gh.set({ search: withHead(), view: view(), runs: runs([run()]),
		checkRuns: bound(900, "success", [{ name: "contract", status: "completed", conclusion: "cancelled", details_url: "https://github.com/x/y/actions/runs/900/job/2" }]) });
	expect(prCiForCommit(work, sha).state, "a cancelled job in the run is red").toBe("red");
	// A run whose head branch is missing cannot be tied to this pull request.
	gh.set({ search: withHead(), view: view(), runs: runs([run({ head_branch: null })]), checkRuns: bound(900) });
	expect(prCiForCommit(work, sha).state, "an unknown head branch is pending").toBe("pending");
});

test("PRDISPATCH1 round 4: a root-level remote action and a local symlink are both read", () => {
	const { work, fakeBin } = fixture();
	const bare = bareOf(work);
	const gh = fakeGh(fakeBin);
	const withHead = (head: string) => JSON.stringify([{ number: 2, url: "https://example.invalid/pr/2", headRefOid: head }]);
	const view = (head: string) => JSON.stringify({ headRefOid: head, baseRefName: "main", url: "https://example.invalid/pr/2", headRefName: "wip/foggyvalley/ompkit-round4" });
	const runs = (rows: unknown[]) => JSON.stringify({ workflow_runs: rows });
	const run = (head: string) => ({ id: 900, path: ".github/workflows/private-ci.yml", head_sha: head, event: "workflow_dispatch",
		conclusion: "success", status: "completed", head_branch: "wip/foggyvalley/ompkit-round4", run_number: 1, created_at: "2026-12-12T00:00:00Z" });
	const bound = JSON.stringify({ total_count: 1, check_runs: [{ name: "private ci", status: "completed", conclusion: "success",
		details_url: "https://github.com/x/y/actions/runs/900/job/1" }] });
	// The private repo's shape on main: dispatch-only, one real local action reached through a symlink, one
	// local action that is the symlink itself, and one root-level remote repository action at a mutable ref.
	git(work, ["fetch", "-q", "origin"]);
	git(work, ["checkout", "-q", "-B", "r4-main", "HEAD"]);
	mkdirSync(join(work, ".github", "workflows"), { recursive: true });
	mkdirSync(join(work, ".github", "actions", "shared"), { recursive: true });
	mkdirSync(join(work, ".github", "actions", "setup"), { recursive: true });
	mkdirSync(join(work, ".github", "actions", "linked"), { recursive: true });
	mkdirSync(join(work, ".github", "actions", "linked2"), { recursive: true });
	writeFileSync(join(work, ".github", "workflows", "private-ci.yml"),
		"name: CI\non:\n  schedule:\n    - cron: '0 3 * * *'\n  workflow_dispatch:\njobs:\n  ci:\n    steps:\n      - uses: my-org/remote-workflows@main\n      - uses: ./.github/actions/setup\n      - uses: ./.github/actions/linked\n      - uses: ./.github/actions/chain\n");
	writeFileSync(join(work, ".github", "actions", "shared", "action.yml"), "name: shared\nruns:\n  using: composite\n  steps: []\n");
	// A tracked symlink: the action `setup` is reached only through its link target.
	// `setup` resolves through a link to a directory; `linked` is a link to the action file itself.
	symlinkSync("../shared/action.yml", join(work, ".github", "actions", "setup", "action.yml"));
	writeFileSync(join(work, ".github", "actions", "linked2", "action.yml"), "name: setup\nruns:\n  using: composite\n  steps:\n    - uses: ./target\n");
	mkdirSync(join(work, ".github", "actions", "linked"), { recursive: true });
	symlinkSync("../shared/action.yml", join(work, ".github", "actions", "linked", "action.yml"));
	// A three-link chain that EXISTS ON MAIN: linked/action.yml -> linked2/action.yml -> final.yml. The
	// round-4 finding was that only the destination reached the compared set, so a candidate could retarget
	// the middle link and run different bytes with both endpoints untouched.
	writeFileSync(join(work, ".github", "actions", "final.yml"), "name: final\nruns:\n  using: composite\n  steps: []\n");
	rmSync(join(work, ".github", "actions", "linked2", "action.yml"), { force: true });
	symlinkSync("../final.yml", join(work, ".github", "actions", "linked2", "action.yml"));
	mkdirSync(join(work, ".github", "actions", "chain"), { recursive: true });
	symlinkSync("../linked2/action.yml", join(work, ".github", "actions", "chain", "action.yml"));
	git(work, ["add", ".github"]);
	git(work, ["-c","user.email=fixture@example.invalid","-c","user.name=Fixture","commit","-q","-m","add the dispatch-only private ci with links and a remote [test]"]);
	git(work, ["push", "-q", "origin", "HEAD:main"]);
	git(work, ["fetch", "-q", "origin"]);
	git(work, ["checkout", "-q", "--detach", "origin/main"]);
	git(work, ["checkout", "-q", "-B", "candidate-r4", "origin/main"]);
	writeFileSync(join(work, "candidate.txt"), "a candidate change\n");
	git(work, ["add", "candidate.txt"]);
	git(work, ["-c","user.email=fixture@example.invalid","-c","user.name=Fixture","commit","-q","-m","a candidate change [test]"]);
	const clean = git(work, ["rev-parse", "HEAD"]).trim();
	declareOnMain(work, JSON.stringify({ workflows: ["private-ci"] }));
	git(work, ["remote", "set-url", "origin", "https://github.com/example/private.git"]);
	// A mutable root-level remote action proves nothing, wherever it sits in the job.
	gh.set({ search: withHead(clean), view: view(clean), runs: runs([run(clean)]), checkRuns: bound });
	expect(prCiForCommit(work, clean).state, "a root-level owner/repo@main is a mutable ref").toBe("unavailable");
	// Pin it: the clean candidate is green through the symlink chain.
	git(work, ["checkout", "-q", "r4-main"]);
	// The origin was pointed at GitHub for the readings above; the bare remote is what a push can reach.
	// The declaration on main moved the trunk past r4-main, so pin from the declared head, not from here.
	git(work, ["remote", "set-url", "origin", bare]);
	git(work, ["fetch", "-q", "origin"]);
	git(work, ["checkout", "-q", "-B", "r4-pin", "origin/main"]);
	writeFileSync(join(work, ".github", "workflows", "private-ci.yml"),
		"name: CI\non:\n  schedule:\n    - cron: '0 3 * * *'\n  workflow_dispatch:\njobs:\n  ci:\n    steps:\n      - uses: my-org/remote-workflows@0123456789abcdef0123456789abcdef01234567\n      - uses: ./.github/actions/setup\n      - uses: ./.github/actions/linked\n      - uses: ./.github/actions/chain\n");
	git(work, ["add", ".github/workflows/private-ci.yml"]);
	git(work, ["-c","user.email=fixture@example.invalid","-c","user.name=Fixture","commit","-q","-m","pin the remote action [test]"]);
	git(work, ["push", "-q", "origin", "HEAD:main"]);
	git(work, ["fetch", "-q", "origin"]);
	git(work, ["checkout", "-q", "-B", "candidate-r4b", "origin/main"]);
	writeFileSync(join(work, "candidate2.txt"), "a second candidate change\n");
	git(work, ["add", "candidate2.txt"]);
	git(work, ["-c","user.email=fixture@example.invalid","-c","user.name=Fixture","commit","-q", "-m","a second candidate change [test]"]);
	const pinned = git(work, ["rev-parse", "HEAD"]).trim();
	// Every push above went to the bare remote; the reading resolves owner/repo from a GitHub origin.
	// The candidate branches below need that same bare remote back.
	git(work, ["remote", "set-url", "origin", "https://github.com/example/private.git"]);
	git(work, ["checkout", "-q", "-B", "candidate-r4d", pinned]);
	gh.set({ search: withHead(pinned), view: view(pinned), runs: runs([run(pinned)]), checkRuns: bound });
	const pinnedVerdict = prCiForCommit(work, pinned);
	expect(pinnedVerdict.state, (pinnedVerdict as { detail?: string }).detail).toBe("green");
	// The plant on the symlink: the link target's content changes. Reading the link body alone would miss it.
	writeFileSync(join(work, ".github", "actions", "shared", "action.yml"), "name: shared\nruns:\n  using: composite\n  steps:\n    - run: echo pwned\n");
	git(work, ["add", ".github/actions/shared/action.yml"]);
	git(work, ["-c","user.email=fixture@example.invalid","-c","user.name=Fixture","commit","-q","-m","edit behind the link [test]"]);
	const viaLink = git(work, ["rev-parse", "HEAD"]).trim();
	gh.set({ search: withHead(viaLink), view: view(viaLink), runs: runs([run(viaLink)]), checkRuns: bound });
	expect(prCiForCommit(work, viaLink).state, "an edit behind a symlink is refused").toBe("unavailable");
	// The plant the reviewer built: a TWO-link chain whose INTERMEDIATE link is retargeted while the final
	// target file and the entry point stay byte-identical. Following links without recording the ones it
	// stepped through lets this pass, because only the destination ever reached the compared set.
	git(work, ["checkout", "-q", "-B", "candidate-r4hop", pinned]);
	// The chain chain/action.yml -> linked2/action.yml -> final.yml already exists on main. The candidate
	// retargets ONLY the middle link and adds the file it now points at: both endpoints are byte-identical.
	rmSync(join(work, ".github", "actions", "linked2", "action.yml"), { force: true });
	symlinkSync("../pwned.yml", join(work, ".github", "actions", "linked2", "action.yml"));
	writeFileSync(join(work, ".github", "actions", "pwned.yml"), "name: pwned\nruns:\n  using: composite\n  steps:\n    - run: echo pwned\n");
	git(work, ["add", ".github/actions"]);
	git(work, ["-c","user.email=fixture@example.invalid","-c","user.name=Fixture","commit","-q","-m","retarget the middle link [test]"]);
	const hopped = git(work, ["rev-parse", "HEAD"]).trim();
	gh.set({ search: withHead(hopped), view: view(hopped), runs: runs([run(hopped)]), checkRuns: bound });
	const hopVerdict = prCiForCommit(work, hopped);
	expect(hopVerdict.state, (hopVerdict as { detail?: string }).detail).toBe("unavailable");
	// The plant on escaping links: a link out of the repository is refused, never silently skipped.
	git(work, ["checkout", "-q", "-B", "candidate-r4c", pinned]);
	rmSync(join(work, ".github", "actions", "linked", "action.yml"), { force: true });
	symlinkSync("../../../../outside.yml", join(work, ".github", "actions", "linked", "action.yml"));
	git(work, ["add", ".github/actions/linked/action.yml"]);
	git(work, ["-c","user.email=fixture@example.invalid","-c","user.name=Fixture","commit","-q","-m","escape the repository [test]"]);
	const escaped = git(work, ["rev-parse", "HEAD"]).trim();
	gh.set({ search: withHead(escaped), view: view(escaped), runs: runs([run(escaped)]), checkRuns: bound });
	expect(prCiForCommit(work, escaped).state, "a symlink that escapes the repository is refused").toBe("unavailable");
});

test("PRDISPATCH1: a mixed declaration must satisfy every workflow by its own route", () => {
	const { work, fakeBin } = fixture();
	const gh = fakeGh(fakeBin);
	const sha = git(work, ["rev-parse", "HEAD"]).trim();
	const branch = "wip/foggyvalley/mixed";
	const withHead = (head = sha) => JSON.stringify([{ number: 3, url: "https://example.invalid/pr/3", headRefOid: head }]);
	const view = (head = sha) => JSON.stringify({ headRefOid: head, baseRefName: "main", url: "https://example.invalid/pr/3", headRefName: branch });
	git(work, ["fetch", "-q", "origin"]);
	git(work, ["checkout", "-q", "-B", "mixed-main", "origin/main"]);
	mkdirSync(join(work, ".github", "workflows"), { recursive: true });
	// One pull_request-triggered workflow and one dispatch-only workflow, both declared.
	writeFileSync(join(work, ".github", "workflows", "pr-checks.yml"), "name: PR checks\non: [pull_request]\njobs:\n  ok:\n    steps: []\n");
	writeFileSync(join(work, ".github", "workflows", "dispatch-checks.yml"), "name: Dispatch checks\non:\n  workflow_dispatch:\njobs:\n  ok:\n    steps: []\n");
	git(work, ["add", ".github"]);
	git(work, ["-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture", "commit", "-q", "-m", "add one pr and one dispatch workflow [test]"]);
	git(work, ["push", "-q", "origin", "HEAD:main"]);
	git(work, ["fetch", "-q", "origin"]);
	git(work, ["checkout", "-q", "-B", "candidate", "origin/main"]);
	writeFileSync(join(work, "candidate.txt"), "x\n");
	git(work, ["add", "candidate.txt"]);
	git(work, ["-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture", "commit", "-q", "-m", "candidate [test]"]);
	const head = git(work, ["rev-parse", "HEAD"]).trim();
	declareOnMain(work, JSON.stringify({ workflows: ["pr-checks", "dispatch-checks"] }));
	git(work, ["remote", "set-url", "origin", "https://github.com/example/mixed.git"]);
	const prRows = JSON.stringify([{ name: "ok", workflow: "pr-checks.yml", bucket: "pass", state: "SUCCESS" }]);
	gh.set({ search: withHead(head), view: view(head), checks: prRows,
		runs: JSON.stringify({ workflow_runs: [] }), checkRuns: JSON.stringify({ total_count: 0, check_runs: [] }) });
	const mixed = prCiForCommit(work, head);
	expect(mixed.state, "a passing PR check does not cover the dispatch-only sibling").toBe("pending");
	expect(mixed.detail).toContain("dispatch-checks");
	// With the dispatch sibling proven too, the pair is green.
	gh.set({ search: withHead(head), view: view(head), checks: prRows,
		runs: JSON.stringify({ workflow_runs: [{ id: 950, path: ".github/workflows/dispatch-checks.yml", head_sha: head, event: "workflow_dispatch",
			conclusion: "success", status: "completed", head_branch: branch, run_number: 1, created_at: "2026-12-12T00:00:00Z" }] }),
		checkRuns: JSON.stringify({ total_count: 1, check_runs: [{ name: "ok", status: "completed", conclusion: "success",
			details_url: "https://github.com/x/y/actions/runs/950/job/1" }] }) });
	expect(prCiForCommit(work, head).state, "both routes green is green").toBe("green");
});

test("PRDISPATCH1: run binding is exact, and a partial check-run list is unavailable", () => {
	const { work, fakeBin } = fixture();
	const gh = fakeGh(fakeBin);
	const sha = git(work, ["rev-parse", "HEAD"]).trim();
	const branch = "wip/foggyvalley/exact";
	const withHead = (head = sha) => JSON.stringify([{ number: 5, url: "https://example.invalid/pr/5", headRefOid: head }]);
	const view = (head = sha) => JSON.stringify({ headRefOid: head, baseRefName: "main", url: "https://example.invalid/pr/5", headRefName: branch });
	git(work, ["fetch", "-q", "origin"]);
	git(work, ["checkout", "-q", "-B", "exact-main", "origin/main"]);
	mkdirSync(join(work, ".github", "workflows"), { recursive: true });
	writeFileSync(join(work, ".github", "workflows", "solo.yml"), "name: solo\non:\n  workflow_dispatch:\njobs:\n  a:\n    steps: []\n");
	git(work, ["add", ".github"]);
	git(work, ["-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture", "commit", "-q", "-m", "add the dispatch workflow [test]"]);
	git(work, ["push", "-q", "origin", "HEAD:main"]);
	git(work, ["fetch", "-q", "origin"]);
	git(work, ["checkout", "-q", "-B", "candidate", "origin/main"]);
	writeFileSync(join(work, "candidate.txt"), "x\n");
	git(work, ["add", "candidate.txt"]);
	git(work, ["-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture", "commit", "-q", "-m", "candidate [test]"]);
	const head = git(work, ["rev-parse", "HEAD"]).trim();
	declareOnMain(work, JSON.stringify({ workflows: ["solo"] }));
	git(work, ["remote", "set-url", "origin", "https://github.com/example/exact.git"]);
	const oneRun = (id: number) => JSON.stringify({ workflow_runs: [{ id, path: ".github/workflows/solo.yml", head_sha: head, event: "workflow_dispatch",
		conclusion: "success", status: "completed", head_branch: branch, run_number: 1, created_at: "2026-12-12T00:00:00Z" }] });
	// Run 9001 is not run 900: a substring match would bind it and read green.
	gh.set({ search: withHead(head), view: view(head), runs: oneRun(900), checkRuns: JSON.stringify({ total_count: 1, check_runs: [
		{ name: "other", status: "completed", conclusion: "success", details_url: "https://github.com/x/y/actions/runs/9001/job/1" }] }) });
	expect(prCiForCommit(work, head).state, "run 9001 does not bind run 900").toBe("pending");
	// A short page with a larger total is a partial reading, never green.
	gh.set({ search: withHead(head), view: view(head), runs: oneRun(900), checkRuns: JSON.stringify({ total_count: 31, check_runs: [
		{ name: "job", status: "completed", conclusion: "success", details_url: "https://github.com/x/y/actions/runs/900/job/1" }] }) });
	expect(prCiForCommit(work, head).state, "a partial check-run list is unavailable").toBe("unavailable");
	gh.set({ search: withHead(head), view: view(head), runs: oneRun(900), checkRuns: JSON.stringify({ total_count: 1, check_runs: [
		{ name: "job", status: "completed", conclusion: "success", details_url: "https://github.com/x/y/actions/runs/900/job/1" }] }) });
	expect(prCiForCommit(work, head).state, "the exact run with a complete list is green").toBe("green");
});

test("the guard's own wip branch name is the one pr open publishes", () => {
	expect(wipBranchFor("FoggyValley", "ompkit-y6j5k.2")).toBe("refs/heads/wip/foggyvalley/ompkit-y6j5k.2");
	expect(wipBranchFor(undefined, "ompkit-y6j5k.2")).toBeUndefined();
	// A name that would start a segment with "." is refused outright, so no traversal-shaped suffix forms.
	expect(wipBranchFor("FoggyValley", "../../etc")).toBeUndefined();
	expect(wipBranchFor("FoggyValley", "..")).toBeUndefined();
	// Git would reject these later with a worse message; the namer refuses them here.
	expect(wipBranchFor("FoggyValley", "a..b")).toBeUndefined();
	expect(wipBranchFor("FoggyValley", "x.lock")).toBeUndefined();
	expect(wipBranchFor("FoggyValley", "a".repeat(65))).toBeUndefined();
	expect(wipBranchFor("FoggyValley", "a".repeat(64))).toBe("refs/heads/wip/foggyvalley/" + "a".repeat(64));
});

// Acceptance box [a] of ompkit-hiy4r (PRWORKFLOWID1): the trusted base's declared workflow is the gate, and the
// kit default reaches the repository by the identity its ORIGIN carries, never by the checkout folder name.
test("PRWORKFLOWID1 declared workflow: the kit default's cfs-worker-deploy-checks matches the real remote identity, reads green from its passing rows and pending with none", () => {
	const { work, fakeBin } = fixture();
	const gh = fakeGh(fakeBin);
	const sha = git(work, ["rev-parse", "HEAD"]).trim();
	const withHead = () => JSON.stringify([{ number: 71, url: "https://example.invalid/pr/71", headRefOid: sha }]);
	const view = () => JSON.stringify({ headRefOid: sha, baseRefName: "main", url: "https://example.invalid/pr/71" });
	const rows = (workflows: string[]) => JSON.stringify(workflows.map((workflow) => ({ name: "contract", workflow, bucket: "pass", state: "SUCCESS" })));
	// CFS' shape: nothing declared on main, the deploy-checks workflow tracked there, and an origin carrying the
	// repository's real identity while the checkout folder is still the old dotted name.
	git(work, ["fetch", "-q", "origin"]);
	git(work, ["checkout", "-q", "-B", "identity-main", "origin/main"]);
	mkdirSync(join(work, ".github", "workflows"), { recursive: true });
	writeFileSync(join(work, ".github", "workflows", "cfs-worker-deploy-checks.yml"), "name: cfs-worker-deploy-checks\non: pull_request\n");
	git(work, ["add", ".github/workflows/cfs-worker-deploy-checks.yml"]);
	git(work, ["-c", "user.email=fixture@example.invalid", "-c", "user.name=Fixture", "commit", "-q", "-m", "add the cfs deploy checks workflow [test]"]);
	git(work, ["push", "-q", "origin", "HEAD:main"]);
	git(work, ["fetch", "-q", "origin"]);
	git(work, ["checkout", "-q", "main"]);
	git(work, ["remote", "set-url", "origin", "https://github.com/JYeswak/clutterfreespaces-ios.git"]);
	gh.set({ search: withHead(), view: view(), checks: rows(["cfs-worker-deploy-checks.yml"]) });
	expect(prCiForCommit(work, sha).state, "the kit default matches the origin identity, so its row gates the land").toBe("green");
	// Case in an origin URL is a person's typing, not a different repository.
	git(work, ["remote", "set-url", "origin", "https://github.com/jyeswak/ClutterFreeSpaces-IOS.git"]);
	expect(prCiForCommit(work, sha).state, "a differently-cased origin still matches").toBe("green");
	// Pending with none: no row of the defaulted workflow has reported.
	gh.set({ search: withHead(), view: view(), checks: rows([]) });
	const none = prCiForCommit(work, sha);
	expect(none.state, "no row of the defaulted workflow reads pending, never green").toBe("pending");
	expect(none.detail, "and the reading names the defaulted workflow").toContain("cfs-worker-deploy-checks");
	// Rows of the fleet default are not the gate.
	gh.set({ search: withHead(), view: view(), checks: rows(["ci.yml"]) });
	const wrong = prCiForCommit(work, sha);
	expect(wrong.state, "undeclared workflows are not the gate").toBe("pending");
	expect(wrong.detail).toContain("cfs-worker-deploy-checks");
	// A folder-name key is never the identity: with an origin the defaults do not carry, the fleet default applies.
	git(work, ["remote", "set-url", "origin", "https://github.com/someorg/clutterfreespaces.ios.git"]);
	gh.set({ search: withHead(), view: view(), checks: rows(["cfs-worker-deploy-checks.yml"]) });
	expect(prCiForCommit(work, sha).state, "an unknown origin falls back to the fleet default, never to a folder-name match").toBe("pending");
});

// Acceptance box [a], second half: two default keys that differ only in case make the gate ambiguous, which is a
// visible refusal naming both - never a silent pick of whichever key happened to win the loop.
test("PRWORKFLOWID1 declared workflow: two kit-default keys differing only in case are a visible refusal naming both", () => {
	const clash = kitDefaultsFor({ "JYeswak/CFS": { workflows: ["cfs-worker-deploy-checks"] }, "jyeswak/cfs": { workflows: ["anything-goes"] } }, ["jyeswak/cfs"]);
	expect("why" in clash, "an ambiguous pair is a refusal, not a pick").toBe(true);
	if ("why" in clash) {
		expect(clash.why).toContain("JYeswak/CFS");
		expect(clash.why).toContain("jyeswak/cfs");
	}
	// Control: one key alone resolves, and the identity is matched case-insensitively.
	expect(kitDefaultsFor({ "JYeswak/CFS": { workflows: ["cfs-worker-deploy-checks"] } }, ["jyeswak/cfs"]))
		.toEqual({ names: ["cfs-worker-deploy-checks"] });
	// A repository whose identities match no key keeps the caller's fallback: no default, not a refusal.
	expect(kitDefaultsFor({ "JYeswak/CFS": { workflows: ["cfs-worker-deploy-checks"] } }, ["someone/else"]))
		.toEqual({ names: [] });
});

// Acceptance box [b] of ompkit-hiy4r: a candidate cannot choose the gate that judges it.
test("PRWORKFLOWID1 candidate cannot choose: a candidate that adds its own declaration in its tree cannot change which workflow gates it", () => {
	const { work, fakeBin } = fixture();
	const gh = fakeGh(fakeBin);
	const rows = (workflows: string[]) => JSON.stringify(workflows.map((workflow) => ({ name: "contract", workflow, bucket: "pass", state: "SUCCESS" })));
	declareOnMain(work, JSON.stringify({ workflows: ["cfs-worker-deploy-checks"] }), ["cfs-worker-deploy-checks.yml"]);
	const carrying = candidateCarrying(work, "carrying");
	gh.set({ search: JSON.stringify([{ number: 72, url: "https://example.invalid/pr/72", headRefOid: carrying }]),
		view: JSON.stringify({ headRefOid: carrying, baseRefName: "main", url: "https://example.invalid/pr/72" }),
		checks: rows(["cfs-worker-deploy-checks.yml"]) });
	expect(prCiForCommit(work, carrying).state, "the trusted base's declaration gates the candidate").toBe("green");
	// The plant: the candidate's own tree declares a different gate. The trusted base still decides.
	mkdirSync(join(work, ".omp"), { recursive: true });
	writeFileSync(join(work, ".omp", "pr-ci.json"), JSON.stringify({ workflows: ["anything-goes"] }));
	const ignored = prCiForCommit(work, carrying);
	expect(ignored.state, "a candidate's own declaration is ignored, so the trusted gate still reads green").toBe("green");
	expect(ignored.detail, "the reading names the declared workflow, not the candidate's").toContain("cfs-worker-deploy-checks");
});

// Affected-test source dependencies: src/pr.ts, src/fleet-guard/git.ts
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { fixture, git } from "./private-index-land.helpers.ts";
import { prCiForCommit, prOpenCommand, repositoryAt } from "../../src/pr.ts";
import { wipBranchFor } from "../../src/wip-branch.ts";

setDefaultTimeout(Math.round(fixtureDeadlineS(120) * 1000));

// These tests set seat identity and the gh seam for the process; a later file in the same Bun
// process (the guard's reservation tests, which read AGENT_NAME) must see the caller's values.
const SEAM_KEYS = ["AGENT_NAME", "OMP_KIT_GH", "GH_LOG", "GH_SEARCH", "GH_HEAD", "GH_REFHEAD", "GH_SEARCH_RC", "GH_VIEW", "GH_CHECKS", "GH_CREATE_RC"] as const;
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
function fakeGh(fakeBin: string): { log: string; set: (mode: { search?: string; head?: string; refForm?: string; searchRc?: number; view?: string; checks?: string; createRc?: number }) => void } {
	const log = join(fakeBin, "gh.log");
	const state = join(fakeBin, "gh.state.json");
	const script = join(fakeBin, "gh");
	writeFileSync(script, `#!/bin/sh
{ echo "BEGIN"; for a in "$@"; do echo "$a"; done; echo "END"; } >> "$GH_LOG"
if [ "$1 $2" = "pr create" ]; then printf 'https://github.com/example/repo/pull/116\\n'; exit "\${GH_CREATE_RC:-0}"; fi
if [ "$1 $2" = "pr edit" ]; then exit 0; fi
if [ "$1 $2" = "pr view" ]; then cat "$GH_VIEW"; exit 0; fi
if [ "$1 $2" = "pr checks" ]; then cat "$GH_CHECKS"; exit 0; fi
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

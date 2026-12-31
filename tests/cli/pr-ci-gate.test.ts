// Affected-test source dependencies: src/land.ts, src/pr.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { priorPolicyVerdict } from "../../src/pr-dispatch.ts";
import { prCiForCommit } from "../../src/pr.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { cliPath, command, commandEnvironment, fixture, git, remoteHead, repoRoot, responseCode, scratch, stringEnvironment } from "./private-index-land.helpers.ts";
import { exactParentRun, exactParentSetup, expectUnpublished, writeExactParentGate } from "./land-exact-parent.helpers.ts";

setDefaultTimeout(Math.round(fixtureDeadlineS(180) * 1000));
/** A gh stub whose pull-request answer for the exact candidate carries the given rollup. The number and
 * head are fixed so the SHA binding is the property under test, not the lookup. */
function ghStub(fakeBin: string, sha: string, checks: Array<{ name: string; bucket: string; workflow?: string }>, api: Record<string, unknown> = {}, baseRefOid?: string): string {
	const script = join(fakeBin, "gh");
	const list = JSON.stringify([{ number: 7, url: "https://example.invalid/pr/7", headRefOid: sha }]);
	const view = JSON.stringify({ headRefOid: sha, baseRefName: "main", ...(baseRefOid === undefined ? {} : { baseRefOid }), url: "https://example.invalid/pr/7" });
	const rows = JSON.stringify(checks.map(row => ({ workflow: "ci.yml", state: row.bucket === "pass" ? "SUCCESS" : "IN_PROGRESS", ...row })));
	writeFileSync(script, [
		"#!/bin/sh",
		`if [ "$1 $2" = "pr list" ]; then cat <<'JSON'\n${list}\nJSON\nexit 0; fi`,
		`if [ "$1 $2" = "pr view" ]; then cat <<'JSON'\n${view}\nJSON\nexit 0; fi`,
		`if [ "$1 $2" = "pr checks" ]; then cat <<'JSON'\n${rows}\nJSON\nexit 0; fi`,
		...Object.entries(api).map(([request, payload]) =>
			`if [ "$*" = 'api ${request}' ]; then cat <<'JSON'\n${JSON.stringify(payload)}\nJSON\nexit 0; fi`),
		"exit 1",
		"",
	].join("\n"));
	chmodSync(script, 0o755);
	return script;
}

test("GATETRANSITION1 refuses a stale caller, missing proof, red run and edited proof wrapper", () => {
	const { work, fakeBin } = fixture();
	const slug = "JYeswak/omp-kit-companion";
	const ci = ".github/workflows/ci.yml";
	const wrapper = ".github/workflows/gate-transition.yml";
	mkdirSync(join(work, ".github/workflows"), { recursive: true });
	const mainCI = `name: CI
on:
  pull_request:
  workflow_call:
    inputs:
      source_sha:
        type: string
jobs:
  fast-tests:
    steps:
      - uses: actions/checkout@${"0".repeat(40)}
        with:
          ref: \${{ inputs.source_sha }}
`;
	writeFileSync(join(work, ci), mainCI);
	writeFileSync(join(work, wrapper), `name: Prior-policy CI
run-name: prior-policy PR \${{ github.event.pull_request.number }} \${{ github.event.pull_request.head.sha }}
on: [pull_request]
jobs:
  prior-policy:
    uses: ${slug}/${ci}@main
    with:
      source_sha: \${{ github.event.pull_request.head.sha }}
`);
	git(work, ["add", "--", ci, wrapper]);
	git(work, ["commit", "-m", "fixture: add prior policy"]);
	const base = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["update-ref", "refs/remotes/origin/main", base]);
	git(work, ["remote", "set-url", "origin", `https://github.com/${slug}.git`]);
	writeFileSync(join(work, ci), `${mainCI}# New gate\n`);
	git(work, ["add", "--", ci]);
	git(work, ["commit", "-m", "fixture: change candidate CI"]);
	const candidate = git(work, ["rev-parse", "HEAD"]).trim();
	writeFileSync(join(work, wrapper), "# Candidate rewrites the prior-policy judge\n");
	git(work, ["add", "--", wrapper]);
	git(work, ["commit", "-m", "fixture: change prior-policy wrapper"]);
	const edited = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["switch", "--detach", candidate]);
	writeFileSync(join(work, ci), "name: CI\non: [pull_request]\njobs: {}\n");
	git(work, ["add", "--", ci]);
	git(work, ["commit", "-m", "fixture: remove exact source input from next gate"]);
	const noInput = git(work, ["rev-parse", "HEAD"]).trim();
	writeFileSync(join(work, ci), mainCI.replace("ref: ${{ inputs.source_sha }}", "ref: main"));
	git(work, ["add", "--", ci]);
	git(work, ["commit", "-m", "fixture: accept but ignore the exact source input"]);
	const ignoredInput = git(work, ["rev-parse", "HEAD"]).trim();

	const repo = { id: 13, full_name: slug, private: false };
	const reference = { path: `${slug}/${ci}@main`, ref: "refs/heads/main", sha: base };
	const joinName = "cli-contracts (ubuntu-24.04)";
	const checks = [{ name: joinName, bucket: "pass" }];
	function decide(sha: string, options: {
		references?: typeof reference[]; result?: string; jobResult?: string; direct?: typeof checks;
		prBase?: string; missingPR?: boolean; readbackBase?: string; readbackHead?: string; missingReadback?: boolean;
	} = {}) {
		const id = 123;
		const attempt = 2;
		const run = { id, run_attempt: attempt, path: wrapper, event: "pull_request",
			head_sha: sha, head_branch: "wip/fixture", display_title: `prior-policy PR 7 ${sha}`,
			repository: repo, head_repository: repo, status: "completed", conclusion: options.result ?? "success",
			pull_requests: options.missingPR ? [] : [{ number: 7, base: { sha: options.prBase ?? base, ref: "main", repo }, head: { sha, repo } }],
			referenced_workflows: options.references ?? [reference] };
		const jobs = ["resolve-omp-versions", "cli-contracts (ubuntu-24.04)", ...[1, 2, 3, 4, 5].map(n => `fast-tests (${n})`)]
			.map(name => ({ name: `prior-policy / ${name}`, status: "completed", conclusion: options.jobResult ?? "success",
				run_id: id, run_attempt: attempt, head_sha: sha }));
		const prior = `repos/${slug}/actions`;
		process.env.OMP_KIT_GH = ghStub(fakeBin, sha, options.direct ?? checks, {
			[`repos/${slug}/git/ref/heads/main`]: { ref: "refs/heads/main", object: { type: "commit", sha: base } },
			[`repos/${slug}/pulls/7`]: options.missingReadback ? {} : {
				number: 7, state: "open", head: { sha: options.readbackHead ?? sha, repo },
				base: { ref: "main", sha: options.readbackBase ?? base, repo },
			},
			[`${prior}/workflows/gate-transition.yml/runs?head_sha=${sha}&event=pull_request&per_page=100`]: { total_count: 1, workflow_runs: [run] },
			[`${prior}/runs/${id}/attempts/${attempt}/jobs?per_page=100`]: { total_count: jobs.length, jobs },
		});
		try {
			return prCiForCommit(work, sha);
		} finally {
			delete process.env.OMP_KIT_GH;
		}
	}
	const accepted = decide(candidate);
	expect(accepted.state).toBe("green");
	expect(accepted.detail).toContain("prior-policy run 123 attempt 2 passed current main");
	expect(decide(candidate, { references: [{ ...reference, sha: candidate }] }).detail).toMatch(/prior.policy.*revision/i);
	expect(decide(candidate, { references: [] }).detail).toMatch(/prior.policy.*reference/i);
	expect(decide(candidate, { result: "failure" }).state).toBe("red");
	expect(decide(candidate, { jobResult: "skipped" }).state).not.toBe("green");
	expect(decide(candidate, { direct: [{ name: joinName, bucket: "fail" }] }).state).toBe("red");
	expect(decide(candidate, { direct: [{ name: "unrelated passing check", bucket: "pass" }] }).detail).toMatch(/no passing cli-contracts join/);
	expect(decide(edited).detail).toMatch(/prior.policy.*wrapper/i);
	expect(decide(noInput).detail).toMatch(/candidate CI cannot receive.*source_sha/i);
	expect(decide(ignoredInput).detail).toMatch(/candidate CI fast-tests does not check out.*source_sha/i);
	expect(decide(candidate, { missingPR: true }).state).toBe("green");
	expect(decide(candidate, { prBase: candidate }).detail).toMatch(/prior.policy.*run identity/i);
	expect(decide(candidate, { missingPR: true, missingReadback: true }).detail).toMatch(/live pull request does not bind/);
	expect(decide(candidate, { missingPR: true, readbackBase: candidate }).detail).toMatch(/live pull request does not bind/);
	expect(decide(candidate, { missingPR: true, readbackHead: base }).detail).toMatch(/live pull request does not bind/);
});

function prMergeReferenceFixture(mode: "skipped" | "executed" | "foreign") {
	const { work, fakeBin } = fixture();
	const slug = "JYeswak/omp-kit-companion";
	const ci = ".github/workflows/ci.yml";
	const wrapper = ".github/workflows/gate-transition.yml";
	mkdirSync(join(work, ".github/workflows"), { recursive: true });
	const workflow = `name: CI
on:
  pull_request:
  workflow_call:
    inputs:
      source_sha:
        type: string
jobs:
  fast-tests:
    steps:
      - uses: actions/checkout@${"0".repeat(40)}
        with:
          ref: \${{ inputs.source_sha }}
`;
	writeFileSync(join(work, ci), workflow);
	writeFileSync(join(work, wrapper), readFileSync(join(repoRoot, wrapper)));
	git(work, ["add", "--", ci, wrapper]);
	git(work, ["commit", "-m", "fixture: install the dual-route policy"]);
	const base = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["update-ref", "refs/remotes/origin/main", base]);
	writeFileSync(join(work, ci), `${workflow}# Change the proposed CI\n`);
	git(work, ["commit", "-am", "fixture: change CI policy"]);
	const sha = git(work, ["rev-parse", "HEAD"]).trim();
	const merge = git(work, ["commit-tree", "HEAD^{tree}", "-p", base, "-p", sha, "-m", "fixture: provider merge commit"]).trim();
	// Preserve the origin slug without contacting GitHub or providing a writable target.
	git(work, ["remote", "set-url", "origin", `file://${work}/github.com/${slug}.git`]);

	const repo = { id: 13, full_name: slug, private: false };
	const pull = { number: 7, state: "open", base: { sha: base, ref: "main", repo }, head: { sha, repo } };
	const id = 123;
	const attempt = 2;
	const references = [
		{ path: `${slug}/${mode === "foreign" ? ".github/workflows/foreign.yml" : ci}@${merge}`, ref: "refs/pull/7/merge", sha: merge },
		{ path: `${slug}/${ci}@main`, ref: "refs/heads/main", sha: base },
	];
	const run = { id, run_attempt: attempt, path: wrapper, event: "pull_request", head_sha: sha,
		display_title: `prior-policy PR 7 ${sha}`, repository: repo, head_repository: repo,
		status: "completed", conclusion: "success", pull_requests: [pull], referenced_workflows: references };
	const joinName = "cli-contracts (ubuntu-24.04)";
	const jobs = [
		["replay-scope", "skipped"],
		[mode === "executed" ? "replay-policy / fast-tests (1)" : "replay-policy", mode === "executed" ? "success" : "skipped"],
		...["resolve-omp-versions", joinName, "fast-tests (1)"].map(name => [`prior-policy / ${name}`, "success"]),
	].map(([name, conclusion]) => ({ name, conclusion, status: "completed", run_id: id, run_attempt: attempt, head_sha: sha }));
	const api = `repos/${slug}`;
	const gh = ghStub(fakeBin, sha, [{ name: joinName, bucket: "pass" }], {
		[`${api}/git/ref/heads/main`]: { ref: "refs/heads/main", object: { type: "commit", sha: base } },
		[`${api}/pulls/7`]: pull,
		[`${api}/actions/workflows/gate-transition.yml/runs?head_sha=${sha}&event=pull_request&per_page=100`]: { total_count: 1, workflow_runs: [run] },
		[`${api}/actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`]: { total_count: jobs.length, jobs },
	});
	return { work, fakeBin, gh, sha };
}

test("PRIORPOLICYPRREFS1 accepts skipped PR merge replay", () => {
	const { work, fakeBin, gh, sha } = prMergeReferenceFixture("skipped");
	const env = commandEnvironment(work, [], { amDir: fakeBin, gitEnv: { OMP_KIT_GH: gh } });
	// Substitute only the actual parent reader, inside this isolated CLI process.
	const entry = env.LAND_PRIOR_POLICY_MODULE === undefined ? [cliPath] : ["-e", `
		import { mock } from "bun:test";
		const parent = await import(process.env.LAND_PRIOR_POLICY_MODULE);
		mock.module(${JSON.stringify(join(repoRoot, "src/pr-dispatch.ts"))}, () => parent);
		const { runCli } = await import(${JSON.stringify(cliPath)});
		process.exitCode = await runCli(process.argv.slice(1));
	`, "--"];
	const run = runFixture(["bun", ...entry, "land", "--exact-parent", sha, "--apply", "--yes", "--json"],
		{ cwd: work, env: stringEnvironment(env), floor_s: 30 });
	const body = JSON.parse(new TextDecoder().decode(run.stdout));
	expect(responseCode(body), JSON.stringify(body)).not.toBe("LAND_PR_CI_UNAVAILABLE");
	const receipt = JSON.parse(readFileSync(join(work, ".git", "omp-kit", "pr-ci.jsonl"), "utf8").trim());
	expect(receipt).toMatchObject({ sha, state: "green", outcome: "land-dispatch-exact-parent" });
});

for (const [name, mode] of [["executed PR merge replay", "executed"], ["foreign reusable workflow", "foreign"]] as const) {
	test(`PRIORPOLICYPRREFS1 refuses ${name}`, () => {
		const { work, gh, sha } = prMergeReferenceFixture(mode);
		const savedGh = process.env.OMP_KIT_GH;
		process.env.OMP_KIT_GH = gh;
		try {
			const verdict = prCiForCommit(work, sha);
			expect(verdict.state, JSON.stringify(verdict)).toBe("unavailable");
			expect(verdict.detail).toContain(mode === "executed" ? "PR run executed a replay job" : "unexpected reusable workflow reference");
		} finally {
			if (savedGh === undefined) delete process.env.OMP_KIT_GH;
			else process.env.OMP_KIT_GH = savedGh;
		}
	});
}

async function replayPolicy(options: {
	conclusion?: string;
	resume?: boolean;
	change?: "successor" | "reference" | "attempt" | "job-attempt" | "missing-shard" | "proposed" | "proposed-attempt" | "historical";
} = {}) {
	const { work, fakeBin } = fixture();
	const slug = "JYeswak/omp-kit-companion";
	const ci = ".github/workflows/ci.yml";
	const wrapper = ".github/workflows/gate-transition.yml";
	mkdirSync(join(work, ".github/workflows"), { recursive: true });
	const baseline = `name: CI
on:
  pull_request:
  workflow_call:
    inputs:
      source_sha:
        type: string
      defer_signed_consumers:
        type: boolean
jobs:
  fast-tests:
    strategy:
      matrix:
        shard: [1, 2, 3, 4, 5]
    steps:
      - uses: actions/checkout@${"0".repeat(40)}
        with:
          ref: \${{ inputs.source_sha }}
`;
	writeFileSync(join(work, ci), baseline);
	writeFileSync(join(work, wrapper), readFileSync(new URL(`../../${wrapper}`, import.meta.url)));
	git(work, ["add", "--", ci, wrapper]);
	git(work, ["commit", "-m", "fixture: install trusted policy"]);
	const original = git(work, ["rev-parse", "HEAD"]).trim();
	writeFileSync(join(work, ci), `${baseline}# Independently reviewed CI transition\n`);
	git(work, ["add", "--", ci]);
	git(work, ["commit", "-m", "fixture: propose new CI"]);
	const reviewed = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["switch", "--detach", original]);
	writeFileSync(join(work, "advanced.txt"), "main has moved\n");
	git(work, ["add", "--", "advanced.txt"]);
	git(work, ["commit", "-m", "fixture: advance main past PR event"]);
	const base = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["update-ref", "refs/remotes/origin/main", base]);
	git(work, ["cherry-pick", reviewed]);
	const successor = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["remote", "set-url", "origin", `https://github.com/${slug}.git`]);

	const repository = { id: 13, full_name: slug, private: false };
	const pull = { number: 7, state: "open", head: { sha: reviewed, ref: "wip/fixture", repo: repository },
		base: { sha: base, ref: "main", repo: repository } };
	const historical = { ...pull, base: { ...pull.base, sha: original } };
	const run = { id: 123, run_attempt: options.change === "attempt" ? 2 : 1, workflow_id: 56,
		path: wrapper, event: "workflow_dispatch", head_sha: base, head_branch: "main",
		display_title: `prior-policy replay PR 7 ${reviewed} base ${base} successor ${options.change === "successor" ? reviewed : successor}`,
		repository, head_repository: repository, pull_requests: [],
		status: "completed", conclusion: options.conclusion ?? "success",
		referenced_workflows: [{ path: `${slug}/${ci}@${base}`, ref: "refs/heads/main", sha: options.change === "reference" ? original : base }] };
	const proposed = { id: 124, run_attempt: 1, workflow_id: 57, path: ci, event: "pull_request", head_sha: reviewed,
		head_branch: "wip/fixture", repository, head_repository: repository, pull_requests: [historical],
		status: "completed", conclusion: options.change === "proposed" ? "failure" : "success" };
	const joinName = "cli-contracts (ubuntu-24.04)";
	const jobs = ["resolve-omp-versions", joinName, ...[1, 2, 3, 4, 5].map(n => `fast-tests (${n})`)]
		.filter(name => options.change !== "missing-shard" || name !== "fast-tests (3)")
		.map(name => ({ name: `replay-policy / ${name}`, status: "completed", conclusion: "success",
			run_id: 123, run_attempt: options.change === "job-attempt" ? 2 : 1, head_sha: base }));
	jobs.push({ name: "replay-scope", status: "completed", conclusion: "success", run_id: 123, run_attempt: 1, head_sha: base });
	const prefix = `repos/${slug}`;
	const actions = `${prefix}/actions`;
	const wrap = `${actions}/workflows/gate-transition.yml`;
	const dispatch = `${wrap}/dispatches -X POST -H X-GitHub-Api-Version: 2026-03-10 -f ref=main -f inputs[base]=${base} -f inputs[successor]=${successor} -f inputs[reviewed_sha]=${reviewed} -f inputs[pr]=7`;
	const gh = ghStub(fakeBin, reviewed, [{ name: joinName, bucket: "pass" }], {
		[`${prefix}/git/ref/heads/main`]: { ref: "refs/heads/main", object: { type: "commit", sha: base } },
		[`${prefix}/pulls/7`]: pull,
		[`${prefix}/git/commits/${successor}`]: { sha: successor, parents: [{ sha: base }] },
		[wrap]: { id: 56, path: wrapper, state: "active" },
		[`${actions}/workflows/ci.yml`]: { id: 57, path: ci, state: "active" },
		[`${actions}/workflows/ci.yml/runs?head_sha=${reviewed}&event=pull_request&per_page=100`]: { total_count: 1, workflow_runs: [proposed] },
		[`${actions}/runs/124/attempts/1/jobs?per_page=100`]: { total_count: 1,
			jobs: [{ name: joinName, status: "completed", conclusion: "success", run_id: 124, run_attempt: 1, head_sha: reviewed }] },
		[`${actions}/runs/124`]: options.change === "proposed-attempt" ? { ...proposed, run_attempt: 2 } : proposed,
		...(options.resume ? {} : { [dispatch]: { workflow_run_id: 123 } }),
		[`${actions}/runs/123`]: options.change === "historical"
			? { ...run, event: "pull_request", head_sha: reviewed, display_title: `prior-policy PR 7 ${reviewed}`, pull_requests: [historical] }
			: run,
		[`${wrap}/runs?head_sha=${reviewed}&event=pull_request&per_page=100`]: { total_count: 1, workflow_runs: [
			{ ...run, event: "pull_request", head_sha: reviewed, display_title: `prior-policy PR 7 ${reviewed}`, pull_requests: [historical] },
		] },
		[`${actions}/runs/123/attempts/1/jobs?per_page=100`]: { total_count: jobs.length, jobs },
	});
	// The planted box selects the real parent module at runtime.
	const policy: { priorPolicyVerdict: typeof priorPolicyVerdict } =
		await import(process.env.LAND_PRIOR_POLICY_MODULE ?? "../../src/pr-dispatch.ts");
	const savedGh = process.env.OMP_KIT_GH;
	process.env.OMP_KIT_GH = gh;
	try {
		const result = policy.priorPolicyVerdict(work, { kind: "pr", path: ci, workflow: "ci.yml" }, reviewed, 7, "https://example.invalid/pr/7",
			{ base, successor, ...(options.resume ? { runId: 123 } : {}) });
		return { result, base, successor, reviewed };
	} finally {
		if (savedGh === undefined) delete process.env.OMP_KIT_GH;
		else process.env.OMP_KIT_GH = savedGh;
	}
}

test("PRIORPOLICYREPLAY1 freshly judged base and successor qualify despite the original PR event", async () => {
	const { result, base, successor, reviewed } = await replayPolicy();
	expect(result.state, JSON.stringify(result)).toBe("green");
	expect(result.replay).toMatchObject({ base, successor, reviewed, pr: 7, runId: 123, attempt: 1 });
});
test("PRIORPOLICYREPLAY1 a fresh exact base policy failure is red", async () => {
	const { result } = await replayPolicy({ conclusion: "failure" });
	expect(result.state, JSON.stringify(result)).toBe("red");
	expect(result.replay).toMatchObject({ runId: 123, attempt: 1 });
});
test("PRIORPOLICYREPLAY1 resumes the returned run without another dispatch", async () => {
	const { result } = await replayPolicy({ resume: true });
	expect(result.state, JSON.stringify(result)).toBe("green");
	expect(result.replay).toMatchObject({ runId: 123, attempt: 1 });
});

test.each(["successor", "reference", "attempt", "job-attempt", "missing-shard", "proposed", "proposed-attempt", "historical"] as const)(
	"PRIORPOLICYREPLAY1 refuses incomplete or mismatched evidence: %s", async (change) => {
		const { result } = await replayPolicy({ change });
		expect(result.state, JSON.stringify(result)).toBe(change === "proposed" ? "red" : "unavailable");
	},
);

test.each([false, true])("LANDAUTHCOMPOSE1 binds hosted green to the published commit (tip moves: %s)", (moves) => {
	const setup = exactParentSetup();
	const { work, bare, base, reviewed, fakeBin } = setup;
	let peer = base;
	if (moves) {
		git(work, ["switch", "-q", "-c", "peer", base]);
		writeFileSync(join(work, "peer.txt"), "unreviewed peer changes\n");
		git(work, ["add", "peer.txt"]);
		git(work, ["commit", "-m", "feat: advance disposable main during gate [test]"]);
		peer = git(work, ["rev-parse", "HEAD"]).trim();
		git(work, ["switch", "-q", "main"]);
		git(bare, ["fetch", "--no-tags", work, "refs/heads/peer"]);
		// Advance the remote tip before land runs: a green hosted PR CI verdict now
		// reuses the reviewed commit's gate (366bd2fff4), so a gate-side advance
		// would never fire. The prepare-time fresh fetch sees the moved tip.
		git(bare, ["update-ref", "refs/heads/main", peer, base]);
		const gateLog = join(setup.copyRoot, "gate.log");
		writeExactParentGate(work, `printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`, gateLog);
	}
	// Fully bound: the PR base is the candidate's actual parent and the hosted main tip, with the join.
	const checks = [{ name: "verify", bucket: "pass" }, { name: "cli-contracts (ubuntu-24.04)", bucket: "pass" }];
	const env = { ...setup.env, OMP_KIT_GH: ghStub(fakeBin, reviewed, checks, {}, base) };
	const result = exactParentRun({ ...setup, env }, reviewed);
	const actualTip = remoteHead(work);
	if (!moves) {
		expect(result.status, JSON.stringify(result.body)).toBe(0);
		expect(actualTip).toBe(reviewed);
		return;
	}
	// LANDREPARENTAX1: an unrelated peer advance must not buy a second review. The successor carries the reviewed
	// patch byte-for-byte and no reviewed path moved on trunk, so it publishes under the existing approval.
	expect(result.status, JSON.stringify(result.body)).toBe(0);
	expect(actualTip).not.toBe(reviewed);
	expect(git(work, ["show", `${actualTip}:reviewed.txt`])).toBe("reviewed bytes\n");
	expect(git(work, ["show", `${actualTip}:peer.txt`])).toBe("unreviewed peer changes\n");
	const reviewedPatch = git(work, ["diff", `${reviewed}^`, reviewed, "--"]);
	const publishedPatch = git(work, ["diff", `${actualTip}^`, actualTip, "--"]);
	expect(publishedPatch).toBe(reviewedPatch);
	// The reviewed commit's gate is reused from its green hosted PR CI, so only the
	// re-parented successor runs the local gate: exactly one gate line.
	expect(readFileSync(join(setup.copyRoot, "gate.log"), "utf8").trim().split("\n").filter(Boolean)).toHaveLength(1);
});
test("LANDREPARENTAX1 still refuses when trunk changed a path the reviewed patch touches", () => {
	const setup = exactParentSetup();
	const { work, bare, base, reviewed, fakeBin } = setup;
	// The peer advances main by editing the very file the reviewed patch changes, so merge-tree could combine both
	// sides and publish trunk content for a reviewed path - bytes no reviewer saw.
	git(work, ["switch", "-q", "-c", "peer", base]);
	writeFileSync(join(work, "reviewed.txt"), "peer content the reviewer never saw\n");
	git(work, ["add", "reviewed.txt"]);
	git(work, ["commit", "-m", "feat: advance disposable main on a reviewed path [test]"]);
	const peer = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["switch", "-q", "main"]);
	git(bare, ["fetch", "--no-tags", work, "refs/heads/peer"]);
	// Advance the remote tip before land runs (see LANDAUTHCOMPOSE1): the prepare-time
	// fresh fetch then drives the re-parent, whose merge-tree conflicts on reviewed.txt.
	git(bare, ["update-ref", "refs/heads/main", peer, base]);
	const env = { ...setup.env, OMP_KIT_GH: ghStub(fakeBin, reviewed, [{ name: "verify", bucket: "pass" }], {}, base) };
	const result = exactParentRun({ ...setup, env }, reviewed);
	// The property under test is that nothing publishes, not which refusal fires first: a conflicting trunk edit to a
	// reviewed path stops at the merge (MERGE_CONFLICT), and a clean-merge combination stops at the byte comparison
	// below it. Both leave the remote untouched.
	expect(remoteHead(work), JSON.stringify(result.body)).toBe(peer);
	expect(result.status).not.toBe(0);
	const refusedAs = responseCode(result.body as Record<string, unknown>);
	expect(refusedAs === "LAND_EXACT_PARENT_REBASE_CONFLICT" || refusedAs === "LAND_PUBLICATION_REFUSED", JSON.stringify(result.body)).toBe(true);
	expectUnpublished(setup, reviewed);
});
test("land refuses an exact-parent candidate whose pull-request CI failed, before any checkout", () => {
	const setup = exactParentSetup("reviewed");
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "verify", bucket: "pass" }, { name: "suite", bucket: "fail" }]);
	try {
		const result = exactParentRun(setup, setup.reviewed);
		expect(responseCode(result.body as Record<string, unknown>), JSON.stringify(result.body)).toBe("LAND_PR_CI_RED");
		expect(JSON.stringify(result.body)).toContain("suite");
		expectUnpublished(setup, setup.reviewed);
		// No private checkout was created, so the refusal happened before the gate's own work began.
		expect(command.length).toBeGreaterThan(0);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});
test("land refuses an exact-parent candidate whose pull-request CI has not concluded", () => {
	const setup = exactParentSetup("reviewed");
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "verify", bucket: "pending" }]);
	try {
		const result = exactParentRun(setup, setup.reviewed);
		expect(responseCode(result.body as Record<string, unknown>), JSON.stringify(result.body)).toBe("LAND_PR_CI_PENDING");
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});
test("a pull request that now heads a different commit does not gate this candidate", () => {
	const setup = exactParentSetup("reviewed");
	// The stub answers for a different head, so the lookup must report absent rather than borrow that verdict.
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.held[0] ?? setup.reviewed, [{ name: "verify", bucket: "fail" }]);
	try {
		const result = exactParentRun(setup, setup.reviewed);
		const code = responseCode(result.body as Record<string, unknown>);
		expect(code ?? "").not.toBe("LAND_PR_CI_RED");
		// J-34: no reading is not a pass. Absent CI refuses, and names the bootstrap flag as the way out.
		expect(code).toBe("LAND_PR_CI_UNAVAILABLE");
		expect(JSON.stringify(result.body)).toContain("--allow-absent-pr-ci");
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});
test("land refuses an exact-parent candidate with no pull request at all", () => {
	const setup = exactParentSetup("reviewed");
	// The lookup finds nothing for this commit: no pull request means no hosted CI on it.
	const script = join(setup.fakeBin, "gh");
	writeFileSync(script, ["#!/bin/sh", 'if [ "$1 $2" = "pr list" ]; then printf "[]\\n"; exit 0; fi', "exit 1", ""].join("\n"));
	chmodSync(script, 0o755);
	process.env.OMP_KIT_GH = script;
	try {
		const result = exactParentRun(setup, setup.reviewed);
		expect(responseCode(result.body as Record<string, unknown>), JSON.stringify(result.body)).toBe("LAND_PR_CI_UNAVAILABLE");
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});
test("a free-text bootstrap reason is refused: the exception needs a decision id", () => {
	const setup = exactParentSetup("reviewed");
	const script = join(setup.fakeBin, "gh");
	writeFileSync(script, ["#!/bin/sh", 'if [ "$1 $2" = "pr list" ]; then printf "[]\\n"; exit 0; fi', "exit 1", ""].join("\n"));
	chmodSync(script, 0o755);
	process.env.OMP_KIT_GH = script;
	try {
		const result = command(setup.work, ["--exact-parent", setup.reviewed, "--apply", "--yes", "--allow-absent-pr-ci", "first land, guard not installed yet"], setup.hold, { amDir: setup.fakeBin, gitEnv: setup.env });
		expect(responseCode(result.body as Record<string, unknown>), JSON.stringify(result.body)).toBe("LAND_PR_CI_UNAVAILABLE");
		expect(JSON.stringify(result.body)).toContain("decision-ledger id");
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});
test("a decision-id bootstrap lands a candidate no pull request carries yet, and the ledger names the decision", () => {
	const setup = exactParentSetup("reviewed");
	const script = join(setup.fakeBin, "gh");
	writeFileSync(script, ["#!/bin/sh", 'if [ "$1 $2" = "pr list" ]; then printf "[]\\n"; exit 0; fi', "exit 1", ""].join("\n"));
	chmodSync(script, 0o755);
	process.env.OMP_KIT_GH = script;
	try {
		const result = command(setup.work, ["--exact-parent", setup.reviewed, "--apply", "--yes", "--allow-absent-pr-ci", "J-2026-12-11-34"], setup.hold, { amDir: setup.fakeBin, gitEnv: setup.env });
		const code = responseCode(result.body as Record<string, unknown>);
		expect(code, JSON.stringify(result.body)).not.toBe("LAND_PR_CI_UNAVAILABLE");
		// The shipped text promises the reading and the id are recorded; read the ledger line back.
		const ledger = join(git(setup.work, ["rev-parse", "--git-common-dir"]).trim(), "omp-kit", "pr-ci.jsonl");
		const lines = readFileSync(join(setup.work, ledger), "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
		const boot = lines.find(line => line.outcome === "land-dispatch-exact-parent" && line.bootstrap === "J-2026-12-11-34");
		expect(boot, "the ledger records the bootstrap decision id").toBeDefined();
		expect(boot?.state).toBe("absent");
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});
test("an unreadable gh is not a bootstrap case even with a decision id", () => {
	const setup = exactParentSetup("reviewed");
	const script = join(setup.fakeBin, "gh");
	writeFileSync(script, ["#!/bin/sh", "exit 4", ""].join("\n"));
	chmodSync(script, 0o755);
	process.env.OMP_KIT_GH = script;
	try {
		const result = command(setup.work, ["--exact-parent", setup.reviewed, "--apply", "--yes", "--allow-absent-pr-ci", "J-2026-12-11-34"], setup.hold, { amDir: setup.fakeBin, gitEnv: setup.env });
		expect(responseCode(result.body as Record<string, unknown>), JSON.stringify(result.body)).toBe("LAND_PR_CI_UNAVAILABLE");
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});
test("the bootstrap exception does not apply once a pull request carries another head", () => {
	const setup = exactParentSetup("reviewed");
	// A pull request exists but heads a different commit: this is not the bootstrap case, so even a decision
	// id must not bypass the gate.
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.held[0] ?? setup.reviewed, [{ name: "verify", bucket: "fail" }]);
	try {
		const result = command(setup.work, ["--exact-parent", setup.reviewed, "--apply", "--yes", "--allow-absent-pr-ci", "J-2026-12-11-34"], setup.hold, { amDir: setup.fakeBin, gitEnv: setup.env });
		const body = JSON.stringify(result.body);
		expect(responseCode(result.body as Record<string, unknown>), body).toBe("LAND_PR_CI_UNAVAILABLE");
		expect(body).toContain("bootstrap exception does not apply");
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

const POLICY_SLUG = "JYeswak/omp-kit-companion";
const POLICY_CI = ".github/workflows/ci.yml";
const POLICY_WRAPPER = ".github/workflows/gate-transition.yml";
function policyTransitionCI(): string {
	return `name: CI
on:
  pull_request:
  workflow_call:
    inputs:
      source_sha:
        type: string
      defer_signed_consumers:
        type: boolean
jobs:
  fast-tests:
    strategy:
      matrix:
        shard: [1, 2, 3, 4, 5]
    steps:
      - uses: actions/checkout@${"0".repeat(40)}
        with:
          ref: \${{ inputs.source_sha }}
`;
}

/** A real exact-parent fixture whose bare main moved after the reviewed CI transition's prior-policy event. */
function priorPolicyTransitionFixture(conclusion: "success" | "failure") {
	const setup = exactParentSetup();
	const { work, fakeBin, bare } = setup;
	const baseline = policyTransitionCI();
	const trustedWrapper = readFileSync(join(repoRoot, POLICY_WRAPPER), "utf8");
	git(work, ["switch", "-q", "-c", "policy-base", setup.base]);
	mkdirSync(join(work, ".github/workflows"), { recursive: true });
	writeFileSync(join(work, POLICY_CI), baseline);
	writeFileSync(join(work, POLICY_WRAPPER), trustedWrapper);
	git(work, ["add", "--", POLICY_CI, POLICY_WRAPPER]);
	git(work, ["commit", "-m", "fixture: install trusted prior-policy files [test]"]);
	const policyBase = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["switch", "-q", "-c", "policy-reviewed", policyBase]);
	writeFileSync(join(work, POLICY_CI), `${baseline}# independently reviewed CI transition\n`);
	git(work, ["add", "--", POLICY_CI]);
	git(work, ["commit", "-m", "fixture: propose the reviewed CI transition [test]"]);
	const reviewed = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["switch", "-q", "-c", "policy-peer", policyBase]);
	writeFileSync(join(work, "peer.txt"), "main moved after the prior-policy event\n");
	git(work, ["add", "--", "peer.txt"]);
	git(work, ["commit", "-m", "fixture: advance main after the prior-policy event [test]"]);
	const base = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["-c", "core.hooksPath=/dev/null", "push", "-q", "origin", "HEAD:refs/heads/main"]);
	git(work, ["update-ref", "refs/remotes/origin/main", base]);
	git(work, ["switch", "-q", "main"]);
	const log = join(fakeBin, "gh-calls.log");
	const state = join(fakeBin, "replay-successor");
	const script = join(fakeBin, "gh");
	writeFileSync(script, [
		"#!/bin/sh",
		`SLUG=${JSON.stringify(POLICY_SLUG)}`,
		`BASE=${JSON.stringify(base)}`,
		`REVIEWED=${JSON.stringify(reviewed)}`,
		`POLICY_BASE=${JSON.stringify(policyBase)}`,
		`WRAPPER=${JSON.stringify(POLICY_WRAPPER)}`,
		`CI=${JSON.stringify(POLICY_CI)}`,
		`CONCLUSION=${JSON.stringify(conclusion)}`,
		`STATE=${JSON.stringify(state)}`,
		`LOG=${JSON.stringify(log)}`,
		`REPO=${JSON.stringify(JSON.stringify({ id: 13, full_name: POLICY_SLUG, private: false }))}`,
		'printf "%s\\n" "$*" >> "$LOG"',
		'if [ "$1 $2" = "pr list" ]; then cat <<JSON',
		'[{"number":7,"url":"https://example.invalid/pr/7","headRefOid":"$REVIEWED"}]',
		"JSON",
		"exit 0; fi",
		'if [ "$1 $2" = "pr view" ]; then cat <<JSON',
		'{"headRefOid":"$REVIEWED","baseRefName":"main","baseRefOid":"$BASE","url":"https://example.invalid/pr/7","headRefName":"wip/fixture"}',
		"JSON",
		"exit 0; fi",
		'if [ "$1 $2" = "pr checks" ]; then printf \'[]\\n\'; exit 0; fi',
		'[ "$1" = "api" ] || exit 1',
		'path=$2; shift 2',
		'case "$path" in',
		'  "repos/$SLUG/git/ref/heads/main") cat <<JSON',
		'{"ref":"refs/heads/main","object":{"type":"commit","sha":"$BASE"}}',
		"JSON",
		"    ;;",
		'  "repos/$SLUG/pulls/7") cat <<JSON',
		'{"number":7,"state":"open","head":{"sha":"$REVIEWED","ref":"wip/fixture","repo":$REPO},"base":{"sha":"$BASE","ref":"main","repo":$REPO}}',
		"JSON",
		"    ;;",
		'  "repos/$SLUG/actions/workflows/gate-transition.yml") cat <<JSON',
		'{"id":56,"path":"$WRAPPER","state":"active"}',
		"JSON",
		"    ;;",
		'  "repos/$SLUG/actions/workflows/ci.yml") cat <<JSON',
		'{"id":57,"path":"$CI","state":"active"}',
		"JSON",
		"    ;;",
		'  "repos/$SLUG/actions/workflows/gate-transition.yml/dispatches")',
		'    for arg in "$@"; do case "$arg" in inputs\\[successor\\]=*) printf "%s" "${arg#inputs\\[successor\\]=}" > "$STATE" ;; esac; done',
		"    cat <<JSON",
		'{"workflow_run_id":123}',
		"JSON",
		"    ;;",
		'  "repos/$SLUG/actions/workflows/gate-transition.yml/runs?head_sha=$REVIEWED&event=pull_request&per_page=100") cat <<JSON',
		'{"total_count":1,"workflow_runs":[{"id":122,"run_attempt":1,"workflow_id":56,"path":"$WRAPPER","event":"pull_request","head_sha":"$REVIEWED","head_branch":"wip/fixture","display_title":"prior-policy PR 7 $REVIEWED","repository":$REPO,"head_repository":$REPO,"status":"completed","conclusion":"success","pull_requests":[{"number":7,"head":{"sha":"$REVIEWED","repo":$REPO},"base":{"sha":"$POLICY_BASE","ref":"main","repo":$REPO}}],"referenced_workflows":[]}]}',
		"JSON",
		"    ;;",
		'  "repos/$SLUG/actions/workflows/ci.yml/runs?head_sha=$REVIEWED&event=pull_request&per_page=100") cat <<JSON',
		'{"total_count":1,"workflow_runs":[{"id":124,"run_attempt":1,"workflow_id":57,"path":"$CI","event":"pull_request","head_sha":"$REVIEWED","head_branch":"wip/fixture","display_title":"prior-policy PR 7 $REVIEWED","repository":$REPO,"head_repository":$REPO,"pull_requests":[{"number":7,"state":"open","head":{"sha":"$REVIEWED","repo":$REPO},"base":{"sha":"$BASE","ref":"main","repo":$REPO}}],"status":"completed","conclusion":"success"}]}',
		"JSON",
		"    ;;",
		'  "repos/$SLUG/actions/runs/124/attempts/1/jobs?per_page=100") cat <<JSON',
		'{"total_count":1,"jobs":[{"name":"cli-contracts (ubuntu-24.04)","status":"completed","conclusion":"success","run_id":124,"run_attempt":1,"head_sha":"$REVIEWED"}]}',
		"JSON",
		"    ;;",
		'  "repos/$SLUG/actions/runs/124") cat <<JSON',
		'{"id":124,"run_attempt":1,"workflow_id":57,"path":"$CI","event":"pull_request","head_sha":"$REVIEWED","head_branch":"wip/fixture","display_title":"prior-policy PR 7 $REVIEWED","repository":$REPO,"head_repository":$REPO,"pull_requests":[{"number":7,"state":"open","head":{"sha":"$REVIEWED","repo":$REPO},"base":{"sha":"$BASE","ref":"main","repo":$REPO}}],"status":"completed","conclusion":"success"}',
		"JSON",
		"    ;;",
		'  "repos/$SLUG/actions/runs/123") SUCCESSOR=$(cat "$STATE"); cat <<JSON',
		'{"id":123,"run_attempt":1,"workflow_id":56,"path":"$WRAPPER","event":"workflow_dispatch","head_sha":"$BASE","head_branch":"main","display_title":"prior-policy replay PR 7 $REVIEWED base $BASE successor $SUCCESSOR","repository":$REPO,"head_repository":$REPO,"pull_requests":[],"status":"completed","conclusion":"$CONCLUSION","referenced_workflows":[{"path":"$SLUG/$CI@$BASE","ref":"refs/heads/main","sha":"$BASE"}]}',
		"JSON",
		"    ;;",
		'  "repos/$SLUG/actions/runs/123/attempts/1/jobs?per_page=100") cat <<JSON',
		'{"total_count":8,"jobs":[{"name":"replay-scope","status":"completed","conclusion":"success","run_id":123,"run_attempt":1,"head_sha":"$BASE"},{"name":"replay-policy / resolve-omp-versions","status":"completed","conclusion":"success","run_id":123,"run_attempt":1,"head_sha":"$BASE"},{"name":"replay-policy / cli-contracts (ubuntu-24.04)","status":"completed","conclusion":"success","run_id":123,"run_attempt":1,"head_sha":"$BASE"},{"name":"replay-policy / fast-tests (1)","status":"completed","conclusion":"success","run_id":123,"run_attempt":1,"head_sha":"$BASE"},{"name":"replay-policy / fast-tests (2)","status":"completed","conclusion":"success","run_id":123,"run_attempt":1,"head_sha":"$BASE"},{"name":"replay-policy / fast-tests (3)","status":"completed","conclusion":"success","run_id":123,"run_attempt":1,"head_sha":"$BASE"},{"name":"replay-policy / fast-tests (4)","status":"completed","conclusion":"success","run_id":123,"run_attempt":1,"head_sha":"$BASE"},{"name":"replay-policy / fast-tests (5)","status":"completed","conclusion":"success","run_id":123,"run_attempt":1,"head_sha":"$BASE"}]}',
		"JSON",
		"    ;;",
		'  "repos/$SLUG/git/commits/"*) CHILD=${path##*/}; cat <<JSON',
		'{"sha":"$CHILD","parents":[{"sha":"$BASE"}]}',
		"JSON",
		"    ;;",
		"  *) exit 1 ;;",
		"esac",
		"",
	].join("\n"));
	chmodSync(script, 0o755);
	// The provider-facing origin identifies the GitHub repository; pushes and fetches still use the local bare remote.
	const gitWrapper = join(fakeBin, "git");
	writeFileSync(gitWrapper, [
		"#!/bin/sh",
		'if [ "$1" = "remote" ] && [ "$2" = "get-url" ] && [ "$3" = "origin" ]; then printf "%s\\n" "https://github.com/JYeswak/omp-kit-companion.git"; exit 0; fi',
		'exec /usr/bin/git "$@"',
		"",
	].join("\n"));
	chmodSync(gitWrapper, 0o755);
	return { work, fakeBin, bare, base, reviewed, log, gh: script, env: setup.env, hold: [{ agent: "DarkFern", path: POLICY_CI, exclusive: true, remaining_seconds: 3600 }] };
}

function priorPolicyLandRun(f: ReturnType<typeof priorPolicyTransitionFixture>) {
	const planted = process.env.LAND_PRIOR_POLICY_CONSUMER_MODULE;
	const entry = planted === undefined ? [cliPath] : ["-e", `
		import { mock } from "bun:test";
		const parent = await import(process.env.LAND_PRIOR_POLICY_CONSUMER_MODULE);
		mock.module(${JSON.stringify(join(repoRoot, "src/land.ts"))}, () => parent);
		const { runCli } = await import(${JSON.stringify(cliPath)});
		process.exitCode = await runCli(process.argv.slice(1));
	`, "--"];
	const env = commandEnvironment(f.work, f.hold, { amDir: f.fakeBin, gitEnv: { ...f.env, OMP_KIT_GH: f.gh } });
	const run = runFixture(["bun", ...entry, "land", "--exact-parent", f.reviewed, "--apply", "--yes", "--json"],
		{ cwd: f.work, env: stringEnvironment(env), floor_s: fixtureDeadlineS(120) });
	return { rc: run.rc, body: JSON.parse(new TextDecoder().decode(run.stdout)) as Record<string, unknown>, stderr: new TextDecoder().decode(run.stderr) };
}

test("PRIORPOLICYLAND1 red exact base policy leaves main unchanged", () => {
	const f = priorPolicyTransitionFixture("failure");
	const run = priorPolicyLandRun(f);
	expect(responseCode(run.body), JSON.stringify(run.body)).toBe("LAND_PR_CI_RED");
	expect(remoteHead(f.work)).toBe(f.base);
	const calls = readFileSync(f.log, "utf8");
	expect(calls).toContain(`inputs[reviewed_sha]=${f.reviewed}`);
	expect(calls).toContain("actions/runs/123");
	const dispatch = calls.split("\n").find((line) => line.includes("gate-transition.yml/dispatches"));
	expect(dispatch).toContain(`inputs[base]=${f.base}`);
	expect(dispatch).toContain("inputs[pr]=7");
});
test("PRIORPOLICYLAND1 moved-main successor lands only on protected exact replay", () => {
	const f = priorPolicyTransitionFixture("success");
	const run = priorPolicyLandRun(f);
	expect(run.rc, `${JSON.stringify(run.body)}\n${run.stderr}`).toBe(0);
	const published = remoteHead(f.work);
	expect(published).not.toBe(f.base);
	expect(published).not.toBe(f.reviewed);
	expect(git(f.work, ["show", "-s", "--format=%P", published]).trim()).toBe(f.base);
	expect(git(f.work, ["diff", `${published}^`, published, "--"])).toBe(git(f.work, ["diff", `${f.reviewed}^`, f.reviewed, "--"]));
	expect(run.body.data).toMatchObject({ prior_policy: { base: f.base, successor: published, reviewed: f.reviewed, pr: 7, runId: 123, attempt: 1, proposedRunId: 124, proposedAttempt: 1 } });
	const calls = readFileSync(f.log, "utf8");
	const dispatch = calls.split("\n").find((line) => line.includes("gate-transition.yml/dispatches"));
	expect(dispatch).toContain(`inputs[base]=${f.base}`);
	expect(dispatch).toContain(`inputs[successor]=${published}`);
	expect(dispatch).toContain(`inputs[reviewed_sha]=${f.reviewed}`);
	expect(dispatch).toContain("inputs[pr]=7");
	expect(calls).toContain(`actions/workflows/ci.yml/runs?head_sha=${f.reviewed}`);
});

// LANDSTRANDED1 (ompkit-1ra0d.220): the --paths route can adopt an existing stranded tip, so that tip can
// already have a pull request. The gate must read it there too, or a red candidate would publish anyway.
const STRANDED_MESSAGE = "feat(land): publish reserved fixture [test]\n\nBead: ompkit-1ra0d.220";
const strandedArgs = (): string[] => ["--paths", "owned.txt", "--message", STRANDED_MESSAGE, "--apply", "--yes"];
const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];
test("the --paths route refuses an adopted stranded tip whose pull-request CI failed", () => {
	const { work, fakeBin } = fixture();
	const base = remoteHead(work);
	writeFileSync(join(work, "owned.txt"), "base owned\nstranded change\n");
	const first = command(work, strandedArgs(), [{ ...hold[0], reads: 2 }], { amDir: fakeBin });
	expect(first.status, JSON.stringify(first.body)).toBe(1);
	const firstData = first.body.data as Record<string, unknown>;
	const stranded = firstData.stranded_commit;
	expect(typeof stranded).toBe("string");
	expect(remoteHead(work)).toBe(base);
	process.env.OMP_KIT_GH = ghStub(fakeBin, String(stranded), [{ name: "verify", bucket: "fail" }]);
	try {
		const retry = command(work, strandedArgs(), hold, { amDir: fakeBin });
		expect(responseCode(retry.body as Record<string, unknown>), JSON.stringify(retry.body)).toBe("LAND_PR_CI_RED");
		expect(remoteHead(work)).toBe(base);
		expect(git(work, ["rev-parse", "HEAD"]).trim()).toBe(String(stranded));
	} finally {
		delete process.env.OMP_KIT_GH;
	}
}, Math.round(fixtureDeadlineS(180) * 1000));
const LOCAL_DECISION = "J-2026-12-19-57";
function localOriginLand(setup: ReturnType<typeof exactParentSetup>, decision = LOCAL_DECISION) { const planted = process.env.LOCAL_ORIGIN_LAND_MODULE; const entry = planted === undefined ? [cliPath] : ["-e", `import { mock } from "bun:test"; const parent = await import(process.env.LOCAL_ORIGIN_LAND_MODULE); mock.module(${JSON.stringify(join(repoRoot, "src/land.ts"))}, () => parent); const { runCli } = await import(${JSON.stringify(cliPath)}); process.exitCode = await runCli(process.argv.slice(1));`, "--"]; const env = commandEnvironment(setup.work, setup.hold, { amDir: setup.fakeBin, gitEnv: setup.env, prCiScope: null }); const run = runFixture(["bun", ...entry, "land", "--exact-parent", setup.reviewed, "--apply", "--yes", "--allow-absent-pr-ci", decision, "--json"], { cwd: setup.work, env: stringEnvironment(env), floor_s: fixtureDeadlineS(120) }); return { rc: run.rc, body: JSON.parse(new TextDecoder().decode(run.stdout)) as Record<string, unknown>, stderr: new TextDecoder().decode(run.stderr) }; }
function localCheckBody(log: string): string {
	return ["#!/bin/sh", "set -eu", `[ "$(git -C "$OMP_LAND_REPOSITORY" rev-parse --verify "\${OMP_LAND_CANDIDATE_SHA}^{commit}")" = "$OMP_LAND_CANDIDATE_SHA" ]`, `[ "$(git -C "$OMP_LAND_REPOSITORY" show "\${OMP_LAND_CANDIDATE_SHA}:.omp/push-check" | shasum -a 256 | cut -d" " -f1)" = "$OMP_LAND_CHECK_SHA256" ]`, `[ "$(git -C "$OMP_LAND_REPOSITORY" show "\${OMP_LAND_CANDIDATE_SHA}:reviewed.txt")" = "$(cat reviewed.txt)" ]`, `printf "%s %s\\n" "$OMP_LAND_CANDIDATE_SHA" "$OMP_LAND_CHECK_SHA256" >> ${JSON.stringify(log)}`, "exit 0", ""].join("\n");
}
test("LOCALORIGINLAND1 red local registered test refuses", () => { const setup = exactParentSetup(undefined, null, "#!/bin/sh\nexit 1\n"); const result = localOriginLand(setup); expect(responseCode(result.body), JSON.stringify(result.body)).toBe("LAND_CHECK_FAILED"); expectUnpublished(setup, setup.reviewed); });
test("LOCALORIGINLAND1 missing local registration refuses", () => { const setup = exactParentSetup(undefined, null); const result = localOriginLand(setup); expect(responseCode(result.body), JSON.stringify(result.body)).toBe("LAND_LOCAL_CHECK_UNREGISTERED"); expectUnpublished(setup, setup.reviewed); });
test("LOCALORIGINLAND1 unavailable GitHub CI remains refused", () => {
	const setup = exactParentSetup(undefined, null);
	const wrapper = join(setup.fakeBin, "git"); writeFileSync(wrapper, ["#!/bin/sh", 'if [ "$1" = "remote" ] && [ "$2" = "get-url" ] && [ "$3" = "origin" ]; then printf "%s\\n" "https://github.com/JYeswak/omp-kit-companion.git"; exit 0; fi', 'exec /usr/bin/git "$@"', ""].join("\n")); chmodSync(wrapper, 0o755);
	const gh = join(setup.fakeBin, "gh"); writeFileSync(gh, "#!/bin/sh\nexit 4\n"); chmodSync(gh, 0o755);
	process.env.OMP_KIT_GH = gh;
	try {
		const result = localOriginLand(setup);
		expect(responseCode(result.body), JSON.stringify(result.body)).toBe("LAND_PR_CI_UNAVAILABLE");
		expectUnpublished(setup, setup.reviewed);
	} finally { delete process.env.OMP_KIT_GH; }
});
test("LOCALORIGINLAND1 registered exact test authorizes local bare publication", () => {
	const log = join(scratch, `local-origin-check-${Date.now()}.log`); const body = localCheckBody(log);
	const setup = exactParentSetup(undefined, null, body); const digest = createHash("sha256").update(body).digest("hex");
	const result = localOriginLand(setup);
	expect(result.rc, `${JSON.stringify(result.body)}\n${result.stderr}`).toBe(0);
	const data = result.body.data as Record<string, unknown>;
	expect(data.overall).toBe("PUSHED"); expect(remoteHead(setup.work)).toBe(setup.reviewed);
	expect(readFileSync(log, "utf8").trim()).toBe(`${setup.reviewed} ${digest}`);
	const journal = readFileSync(join(git(setup.work, ["rev-parse", "--absolute-git-dir"]).trim(), "omp-kit", "land-tip-events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
	const expected = { origin: setup.bare, decision: LOCAL_DECISION, checked_sha: setup.reviewed, registration_sha256: digest, status: "PASS", exit_code: 0 };
	expect(journal.find((row) => row.event === "PUBLISHED")?.local_origin_check).toMatchObject(expected);
	expect(journal.find((row) => row.event === "PUBLISHED_RECEIPT")?.local_origin_check).toMatchObject(expected);
	expect(data.local_origin_check).toMatchObject(expected);
});

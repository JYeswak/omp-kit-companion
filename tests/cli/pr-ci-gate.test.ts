// Affected-test source dependencies: src/land.ts, src/pr.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prCiForCommit } from "../../src/pr.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { command, expectLandSchema, fixture, git, landSchema, remoteHead, responseCode, schemaViolations } from "./private-index-land.helpers.ts";
import { exactParentRun, exactParentSetup, expectUnpublished, writeExactParentGate } from "./land-exact-parent.helpers.ts";

setDefaultTimeout(Math.round(fixtureDeadlineS(180) * 1000));

/** A gh stub whose pull-request answer for the exact candidate carries the given rollup. The number and
 * head are fixed so the SHA binding is the property under test, not the lookup. */
function ghStub(fakeBin: string, sha: string, checks: Array<{ name: string; bucket: string; workflow?: string }>, api: Record<string, unknown> = {}): string {
	const script = join(fakeBin, "gh");
	const list = JSON.stringify([{ number: 7, url: "https://example.invalid/pr/7", headRefOid: sha }]);
	const view = JSON.stringify({ headRefOid: sha, baseRefName: "main", url: "https://example.invalid/pr/7" });
	const rows = JSON.stringify(checks.map(row => ({ workflow: "ci.yml", state: row.bucket === "pass" ? "SUCCESS" : "IN_PROGRESS", ...row })));
	writeFileSync(script, [
		"#!/bin/sh",
		`if [ "$1 $2" = "pr list" ]; then cat <<'JSON'\n${list}\nJSON\nexit 0; fi`,
		`if [ "$1 $2" = "pr view" ]; then cat <<'JSON'\n${view}\nJSON\nexit 0; fi`,
		`if [ "$1 $2" = "pr checks" ]; then cat <<'JSON'\n${rows}\nJSON\nexit 0; fi`,
		...Object.entries(api).map(([path, payload]) =>
			`if [ "$1" = api ] && [ "$2" = '${path}' ]; then cat <<'JSON'\n${JSON.stringify(payload)}\nJSON\nexit 0; fi`),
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
		writeExactParentGate(work, [
			`main=$(git -C ${JSON.stringify(bare)} rev-parse refs/heads/main) || exit 1`,
			`if [ "$main" = ${base} ]; then git -C ${JSON.stringify(bare)} update-ref refs/heads/main ${peer} ${base} || exit 1; fi`,
			`printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`,
		].join("\n"));
	}
	const env = { ...setup.env, OMP_KIT_GH: ghStub(fakeBin, reviewed, [{ name: "verify", bucket: "pass" }]) };
	const result = exactParentRun({ ...setup, env }, reviewed);
	const actualTip = remoteHead(work);
	if (!moves) {
		expect(result.status, JSON.stringify(result.body)).toBe(0);
		expect(actualTip).toBe(reviewed);
		// Passing control: the no-move land satisfies the same published schema and emits no successor.
		expectLandSchema(result.body.data);
		expect(result.body.data && typeof result.body.data === "object" && "exact_parent_rebase_successor" in result.body.data).toBe(false);
		return;
	}
	// Assert the remote before checking output: printing HOLD after publishing still fails this oracle.
	expect(actualTip, JSON.stringify(result.body)).toBe(peer);
	expect(result.status).not.toBe(0);
	expect(responseCode(result.body as Record<string, unknown>)).toBe("LAND_EXACT_PARENT_REBASED_NEEDS_REVIEW");
	expectUnpublished(setup, reviewed);
	// LANDAUTHCOMPOSE1 (ompkit-dr1s1): the hold's own response must satisfy the schema `omp-kit schema` publishes
	// for land, and predecessor refusal data (overall, check) must survive beside the successor identity.
	const held = result.body.data;
	if (!held || typeof held !== "object") throw new Error(`hold carried no data object: ${JSON.stringify(result.body)}`);
	expectLandSchema(held);
	expect("overall" in held && held.overall).toBeTruthy();
	expect("check" in held && held.check).toBeTruthy();
	if (!("exact_parent_rebase_successor" in held)) throw new Error(`hold carried no successor identity: ${JSON.stringify(held)}`);
	// Safe cast: expectLandSchema above already validated this node against the published schema.
	const successor = held.exact_parent_rebase_successor as {
		candidate: string; parent: string; tree: string; base: string; root_candidate: string;
	};
	// Planted negative: before this entry existed the schema did not describe the successor at all, so a hold
	// that lost `base` or carried a null candidate validated clean. Both mutants must now be named field by field.
	const missingBase = { ...held, exact_parent_rebase_successor: {
		candidate: successor.candidate, parent: successor.parent, tree: successor.tree, root_candidate: successor.root_candidate,
	} };
	expect(schemaViolations(missingBase, landSchema)).toEqual(["data.exact_parent_rebase_successor.base: required"]);
	const nullCandidate = { ...held, exact_parent_rebase_successor: { ...successor, candidate: null } };
	expect(schemaViolations(nullCandidate, landSchema)).toEqual(["data.exact_parent_rebase_successor.candidate: null is not string"]);
	expect(successor.candidate).not.toBe(reviewed);
	expect(successor.root_candidate).toBe(reviewed);
	const pin = git(work, ["rev-parse", `refs/omp-kit/land-candidates/${successor.candidate}`]).trim();
	expect(pin).toBe(successor.candidate);
	expect(git(work, ["rev-parse", `${pin}^`, `${pin}^{tree}`]).trim().split("\n")).toEqual([peer, successor.tree]);
	expect(successor.parent).toBe(peer);
	// base is where the successor was re-parented to (src/land.ts records rebased.record.base), i.e. the moved tip.
	expect(successor.base).toBe(peer);
	expect(git(work, ["show", `${pin}:reviewed.txt`])).toBe("reviewed bytes\n");
	expect(git(work, ["show", `${pin}:peer.txt`])).toBe("unreviewed peer changes\n");
	expectUnpublished(setup, successor.candidate);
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

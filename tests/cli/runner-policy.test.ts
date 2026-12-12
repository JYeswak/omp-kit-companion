// Affected-test source dependencies: src/pr.ts, src/runner-policy.ts, src/workflow-scan.ts, src/ci-cost.ts
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync as writeStub } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";

import { fixture, git } from "./private-index-land.helpers.ts";
import { originSlug, pushDestinations, prOpenCommand, setOriginResolverForTests, candidateRunnerPolicy as candidateRunnerPolicyFor } from "../../src/pr.ts";
import { githubRepo } from "../../src/ci-cache.ts";
import { changedWorkflowPaths, judgeCandidateWorkflows, repoVisibility, RUNNER_RATE_USD_PER_MIN, classifyRunnerLabel, type RunnerPolicyVerdict } from "../../src/runner-policy.ts";
import { scanWorkflow, scanWorkflowFile } from "../../src/workflow-scan.ts";
import { billedMinutes, ciCost, monthStart, priceRepo, type GhCall } from "../../src/ci-cost.ts";

setDefaultTimeout(Math.round(fixtureDeadlineS(120) * 1000));

const repoRoot = join(import.meta.dir, "..", "..");

/** The slug the flow tests judge: their fixture redirects the push to a local bare repo, so the REAL
 * resolver correctly refuses; the flow tests are about everything else in pr open. */
const GITHUB_ORIGIN = "https://github.com/example/repo.git";

afterEach(() => setOriginResolverForTests(null));

function ghWith(visibility: string, owner = "User"): { gh: (args: readonly string[]) => { rc: number | null; stdout: string } | null; repo: string } {
	return { gh: () => ({ rc: 0, stdout: JSON.stringify({ visibility: visibility.toLowerCase(), owner: { type: owner } }) }), repo: "example/repo" };
}

/** Point the fixture's origin at a GitHub URL while every remote operation still reaches the local bare repo,
 * so `remote get-url` reads as GitHub and the push still lands. The branch helper picks the rewrite or the
 * raw path: `git remote get-url` REWRITES a configured `origin` through `insteadOf`, but hands `remote.<name>.url`
 * back literally — measured here, see originSlug's test. */
function githubOrigin(work: string, bare: string, slug = "example/repo"): void {
	git(work, ["config", `url.${bare}.insteadOf`, `https://github.com/${slug}.git`]);
	git(work, ["config", "remote.origin.url", `https://github.com/${slug}.git`]);
}
function judge(text: string, visibility: "PUBLIC" | "PRIVATE" | null, owner = "User"): RunnerPolicyVerdict {
	return judgeCandidateWorkflows([{ path: ".github/workflows/candidate.yml", scan: scanWorkflow(text) }], visibility === null
		? { gh: () => null, repo: "example/repo" }
		: { gh: () => ({ rc: 0, stdout: JSON.stringify({ visibility: visibility.toLowerCase(), owner: { type: owner } }) }), repo: "example/repo" });
}

const LINUX_JOB = `name: CI
on: [pull_request]
jobs:
  build:
    runs-on: ubuntu-24.04
    steps:
      - run: echo ok
`;

// PLANT 1: a larger runner label is billed per minute even on a public repository.
test("a larger-runner label is refused by name, on a public repository too", () => {
	const verdict = judge(LINUX_JOB.replace("ubuntu-24.04", "linux_4_core"), "PUBLIC");
	expect(verdict.state).toBe("refused");
	expect(verdict.code).toBe("RUNNER_LABEL_NOT_STANDARD");
	expect(verdict.detail).toContain("larger runner");
	expect(classifyRunnerLabel("linux_4_core").standard).toBe(false);
});

// PLANT 2: a macOS standard runner is billed on a private repository.
test("a macOS label is refused in a private-visibility fixture", () => {
	const verdict = judge(LINUX_JOB.replace("ubuntu-24.04", "macos-15"), "PRIVATE");
	expect(verdict.state).toBe("refused");
	expect(verdict.code).toBe("RUNNER_PAID_OS_IN_PRIVATE");
	expect(verdict.visibility).toBe("private");
	// The same candidate is admitted on a known public repository: the refusal is the bill, not the label.
	expect(judge(LINUX_JOB.replace("ubuntu-24.04", "macos-15"), "PUBLIC").state).toBe("admitted");
	// An unknown visibility refuses it rather than assuming free.
	const unknown = judge(LINUX_JOB.replace("ubuntu-24.04", "macos-15"), null);
	expect(unknown.state).toBe("unavailable");
	expect(unknown.code).toBe("RUNNER_POLICY_VISIBILITY_UNKNOWN");
});

// PLANT 3: a label the reader cannot resolve is refused, never admitted on a guess.
test("an unresolvable runs-on expression is refused", () => {
	const planted = LINUX_JOB.replace("ubuntu-24.04", "${{ needs.setup.outputs.runner }}");
	// A private repository, where a larger runner is the bill this refusal exists to stop (a public
	// user-owned repository admits the same reading as a named warning; see the owner-type tests below).
	const verdict = judge(planted, "PRIVATE");
	expect(verdict.state).toBe("refused");
	expect(verdict.code).toBe("RUNNER_LABEL_UNRESOLVED");
	expect(verdict.detail).toContain("needs.setup.outputs.runner");
	// A static matrix axis is resolvable and does not refuse.
	const staticMatrix = LINUX_JOB.replace("runs-on: ubuntu-24.04", "runs-on: ${{ matrix.os }}\n    strategy:\n      matrix:\n        os: [ubuntu-24.04, ubuntu-24.04-arm]");
	expect(judge(staticMatrix, "PUBLIC").state).toBe("admitted");
});

test("a workflow that is not parseable YAML is refused, not read as having no labels", () => {
	const verdict = judge("jobs:\n  build:\n    runs-on: 'unclosed\n", "PUBLIC");
	expect(verdict.state).toBe("refused");
	expect(verdict.code).toBe("RUNNER_WORKFLOW_UNREADABLE");
});

test("a multi-document stream is refused: one workflow file is one document", () => {
	const verdict = judge(`${LINUX_JOB}---\n${LINUX_JOB}`, "PUBLIC");
	expect(verdict.state).toBe("refused");
	expect(verdict.code).toBe("RUNNER_WORKFLOW_UNREADABLE");
});

test("an anchor and a merge key are read as the label they resolve to, not refused for their spelling", () => {
	const anchored = LINUX_JOB.replace("runs-on: ubuntu-24.04", "runs-on: &runner ubuntu-24.04");
	expect(judge(anchored, "PUBLIC").state).toBe("admitted");
	const merged = `${LINUX_JOB}  mirror:\n    <<: {runs-on: macos-15}\n    steps:\n      - run: echo ok\n`.replace("runs-on: ubuntu-24.04", "runs-on: ubuntu-24.04");
	// The merge resolves to macos-15, which a public repository admits: the effective label is what is judged.
	expect(judge(merged, "PUBLIC").state).toBe("admitted");
});

// POSITIVE CONTROL: every workflow this repository ships is admitted for a public USER-owned repository,
// where only free standard runners can run, and the two jobs whose matrix.include is a needs output are named
// as warnings rather than refused. Pinning those names keeps this a control: a new silent bypass still fails,
// and a new warning has to be added here deliberately.
const NON_STATIC_INCLUDE_JOBS: Record<string, string> = {
	".github/workflows/ci.yml": "cli-contracts-suites",
	".github/workflows/ci-long.yml": "long-suites",
};

test("the companion's own workflows all pass as the positive control", () => {
	const dir = join(repoRoot, ".github", "workflows");
	const paths = readdirSync(dir).filter((name) => /\.ya?ml$/.test(name)).map((name) => join(".github", "workflows", name));
	expect(paths.length).toBeGreaterThan(5);
	const workflows = paths.map((path) => ({ path, scan: scanWorkflowFile(repoRoot, path) }));
	for (const workflow of workflows) {
		expect(workflow.scan.syntax, `${workflow.path} parses`).toBeNull();
		expect(workflow.scan.unsupported, `${workflow.path} is fully readable`).toEqual([]);
		expect(workflow.scan.statements.length, `${workflow.path} declares runs-on`).toBeGreaterThan(0);
	}
	const userOwned = judgeCandidateWorkflows(workflows, ghWith("PUBLIC", "User"));
	expect(userOwned.state, JSON.stringify(userOwned.findings.filter((f) => !f.admitted))).toBe("admitted");
	expect(userOwned.owner).toBe("user");
	// The two unresolvable jobs are named as warnings, not swallowed and not refused.
	const warned = Object.values(NON_STATIC_INCLUDE_JOBS);
	expect(userOwned.warnings.length).toBe(warned.length);
	for (const job of warned) expect(userOwned.warnings.join("\n")).toContain(`job ${job}`);
	for (const warning of userOwned.warnings) expect(warning).toContain("cannot configure larger runners");
	// The same candidate in a public ORGANIZATION repository refuses: a larger runner could be configured there.
	const orgOwned = judgeCandidateWorkflows(workflows, ghWith("PUBLIC", "Organization"));
	expect(orgOwned.state).toBe("refused");
	expect(orgOwned.code).toBe("RUNNER_LABEL_UNRESOLVED");
	expect(orgOwned.warnings).toEqual([]);
	// A private repository refuses the unresolved readings too (the definite macOS bill outranks them in the
	// reported code, so the refusal is asserted by finding, not by the first code).
	const privateOwned = judgeCandidateWorkflows(workflows, ghWith("PRIVATE", "User"));
	expect(privateOwned.state).toBe("refused");
	expect(privateOwned.findings.some((finding) => !finding.admitted && finding.code === "RUNNER_LABEL_UNRESOLVED")).toBe(true);
	expect(privateOwned.warnings).toEqual([]);
	// Every label the repository ships that a reader resolved is one the standard table knows, so the
	// allowlist itself still holds across the whole tree.
	for (const workflow of workflows) {
		for (const finding of judgeCandidateWorkflows([workflow], ghWith("PUBLIC", "User")).findings) {
			for (const label of finding.labels) expect(classifyRunnerLabel(label).standard, `${workflow.path} ${label}`).toBe(true);
		}
	}
});

test("visibility is read from gh and unknown when gh cannot answer", () => {
	expect(repoVisibility("owner/repo", { gh: () => ({ rc: 0, stdout: "{\"visibility\":\"PUBLIC\"}" }) }).visibility).toBe("public");
	expect(repoVisibility("owner/repo", { gh: () => ({ rc: 0, stdout: "{\"visibility\":\"PRIVATE\"}" }) }).visibility).toBe("private");
	expect(repoVisibility("owner/repo", { gh: () => ({ rc: 1, stdout: "" }) }).visibility).toBe("unknown");
	expect(repoVisibility("owner/repo", { gh: () => null }).visibility).toBe("unknown");
	expect(repoVisibility("owner/repo", { gh: () => ({ rc: 0, stdout: "not json" }) }).visibility).toBe("unknown");
});

// CIBILL1 (b): the probe's arithmetic, on fixtures, with no network.
const MONTH = "2026-12-12T00:00:00Z";

function jobMinutes(minutes: number): { started_at: string; completed_at: string } {
	const start = Date.parse("2026-12-01T00:00:00Z");
	return { started_at: new Date(start).toISOString(), completed_at: new Date(start + minutes * 60_000).toISOString() };
}

/** A fixture `gh`: one page of runs, each run carrying its job durations in minutes. */
function fixtureGh(repos: Record<string, { visibility: string; runs: number[][]; label?: string; owner?: string }>): (args: readonly string[]) => GhCall {
	return (args) => {
		const path = args.join(" ");
		const view = /^api repos\/(\S+)/.exec(path);
		if (view !== null) {
			const entry = repos[view[1] ?? ""];
			return entry === undefined ? { rc: 1, stdout: "" } : { rc: 0, stdout: JSON.stringify({ visibility: entry.visibility, owner: { type: entry.owner ?? "User" } }) };
		}
		const runs = /repos\/([^/]+\/[^/]+)\/actions\/runs\?/.exec(path);
		if (runs !== null) {
			const entry = repos[runs[1] ?? ""];
			if (entry === undefined) return { rc: 1, stdout: "" };
			if ((/&page=(\d+)/.exec(path)?.[1] ?? "1") !== "1") return { rc: 0, stdout: "[]" };
			return { rc: 0, stdout: JSON.stringify(entry.runs.map((_, index) => ({ id: 1000 + index }))) };
		}
		const jobs = /repos\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)\/jobs/.exec(path);
		if (jobs !== null) {
			const entry = repos[jobs[1] ?? ""];
			const minutes = entry?.runs[Number(jobs[2]) - 1000] ?? [];
			const label = entry?.label ?? "ubuntu-24.04";
			return { rc: 0, stdout: JSON.stringify(minutes.map((value, index) => ({ id: index, labels: [label], ...jobMinutes(value) }))) };
		}
		return { rc: 1, stdout: "" };
	};
}

test("billed minutes round each job up, and a running job has no final duration", () => {
	expect(billedMinutes("2026-12-01T00:00:00Z", "2026-12-01T00:00:01Z")).toBe(1);
	expect(billedMinutes("2026-12-01T00:00:00Z", "2026-12-01T00:01:00Z")).toBe(1);
	expect(billedMinutes("2026-12-01T00:00:00Z", "2026-12-01T00:01:01Z")).toBe(2);
	expect(billedMinutes("2026-12-01T00:00:00Z", null)).toBeNull();
	expect(monthStart(Date.parse(MONTH))).toBe("2026-12-01");
});

test("a private repository over 80% of the included amount WARNs", () => {
	// 1900 Ubuntu minutes at $0.006 is $11.40 of $12 = 95%.
	const gh = fixtureGh({ "owner/private": { visibility: "PRIVATE", runs: [[1900]] } });
	const data = ciCost(["owner/private"], { nowMs: Date.parse(MONTH), includedUsd: 12, gh });
	expect(data.overall, JSON.stringify(data)).toBe("WARN");
	expect(data.spent_usd).toBeCloseTo(11.4, 2);
	expect(data.pct_of_included).toBeCloseTo(95, 1);
	expect(data.repos[0]?.minutes.linux).toBe(1900);
	// Under the bar the same reading is OK.
	const light = ciCost(["owner/private"], { nowMs: Date.parse(MONTH), includedUsd: 12, gh: fixtureGh({ "owner/private": { visibility: "PRIVATE", runs: [[1000]] } }) });
	expect(light.overall).toBe("OK");
	expect(light.spent_usd).toBeCloseTo(6, 2);
});

test("a public repository's standard-runner minutes cost nothing", () => {
	const data = ciCost(["owner/public"], { nowMs: Date.parse(MONTH), includedUsd: 12, gh: fixtureGh({ "owner/public": { visibility: "PUBLIC", runs: [[5000]] } }) });
	expect(data.overall).toBe("OK");
	expect(data.spent_usd).toBe(0);
	expect(data.repos[0]?.minutes.linux).toBe(5000);
});

test("a macOS minute is priced from the same rate table the gate reads", () => {
	const gh = fixtureGh({ "owner/mac": { visibility: "PRIVATE", runs: [[100]] } });
	const priced = priceRepo(gh, "owner/mac", "2026-12-01", () => ({ visibility: "private" as const, why: "" }));
	expect(priced.usd).toBeCloseTo(100 * RUNNER_RATE_USD_PER_MIN.linux, 2);
	const macGh: (args: readonly string[]) => GhCall = (args) => {
		const path = args.join(" ");
		if (path.startsWith("api repos/")) return { rc: 0, stdout: "{\"visibility\":\"private\",\"owner\":{\"type\":\"Organization\"}}" };
		if (/\/runs\?/.test(path)) return { rc: 0, stdout: "[{\"id\":1}]" };
		return { rc: 0, stdout: JSON.stringify([{ labels: ["macos-15"], ...jobMinutes(10) }]) };
	};
	expect(priceRepo(macGh, "owner/mac", "2026-12-01", () => ({ visibility: "private" as const, why: "" })).usd).toBeCloseTo(0.62, 2);
});

test("an unknown visibility or a failed reading is UNAVAILABLE, never a zero bill", () => {
	const unknown = ciCost(["owner/ghost"], { nowMs: Date.parse(MONTH), includedUsd: 12, gh: () => ({ rc: 1, stdout: "" }) });
	expect(unknown.overall).toBe("UNAVAILABLE");
	const unpriced = ciCost(["owner/big"], { nowMs: Date.parse(MONTH), includedUsd: 12, gh: (args) => {
		const path = args.join(" ");
		if (path.startsWith("api repos/")) return { rc: 0, stdout: "{\"visibility\":\"private\",\"owner\":{\"type\":\"Organization\"}}" };
		if (/\/runs\?/.test(path)) return { rc: 0, stdout: "[{\"id\":7}]" };
		return { rc: 0, stdout: JSON.stringify([{ labels: ["linux_16_core"], ...jobMinutes(60) }]) };
	} });
	expect(unpriced.repos[0]?.unpriced).toEqual(["linux_16_core"]);
});


// WIRING: `pr open` is the route every land takes, so a planted label must be refused THERE, before the push.
test("pr open refuses a candidate whose changed workflow needs a billed runner, before pushing", async () => {
	const { work, fakeBin } = fixture();
	const stub = join(fakeBin, "gh-policy");
	writeStub(stub, [
		"#!/bin/sh",
		'case "$*" in',
		'  *"api repos/"*) printf \'{"visibility":"private","owner":{"type":"Organization"}}\\n\' ;;',
		"  *) printf '[]\\n' ;;",
		"esac",
	].join("\n"));
	chmodSync(stub, 0o755);
	process.env.OMP_KIT_GH = stub;
	process.env.AGENT_NAME = "FoggyValley";
	// The fixture redirects the push to a local bare repo, which the real resolver correctly refuses; the
	// slug is injected so this test exercises the refusal it is about.
	setOriginResolverForTests(() => [GITHUB_ORIGIN]);
	githubOrigin(work, git(work, ["config", "--get", "remote.origin.url"]).trim());
	mkdirSync(join(work, ".github", "workflows"), { recursive: true });
	writeStub(join(work, ".github", "workflows", "ci.yml"), "name: CI\non: [pull_request]\njobs:\n  build:\n    runs-on: macos-15\n    steps:\n      - run: echo ok\n");
	git(work, ["add", ".github/workflows/ci.yml"]);
	git(work, ["commit", "-m", "ci: a macos runner [test]"]);
	const before = git(work, ["rev-parse", "origin/main"]).trim();
	const result = await prOpenCommand({ command: undefined as never, flags: new Map<string, string | true>([["--bead", "ompkit-mwkmh"], ["--repo", work]]), json: true, robot: false } as never);
	expect(result.code, JSON.stringify(result)).toBe(2);
	const code = (result.errors?.[0] as { code?: string } | undefined)?.code;
	expect(code).toBe("RUNNER_PAID_OS_IN_PRIVATE");
	// Nothing was published: origin/main is where it was and no wip branch exists.
	expect(git(work, ["rev-parse", "origin/main"]).trim()).toBe(before);
	expect(git(work, ["branch", "-r"]).trim()).not.toContain("wip/");
});

// BYPASS 1 (VerifyRedKeep): a rename of ci.yml to another name carrying a paid runner was admitted, because
// `R`/`C` records were skipped and the `-z` triples were read as pairs.
test("a renamed workflow is judged under its new path, and the -z triples pair correctly", () => {
	// `git diff --name-status -z` for a rename: `R100\0old\0new\0`, three fields, not two.
	const rename = ["R100", ".github/workflows/ci.yml", ".github/workflows/bill.yml", ""];
	expect(changedWorkflowPaths(rename)).toEqual([".github/workflows/bill.yml"]);
	// A rename followed by an added file: pair-reading would take `bill.yml` for the status of the next record.
	const mixed = ["R100", ".github/workflows/ci.yml", ".github/workflows/bill.yml", "A", ".github/workflows/extra.yml", ""];
	expect(changedWorkflowPaths(mixed)).toEqual([".github/workflows/bill.yml", ".github/workflows/extra.yml"]);
	// A copy is judged too, and a delete carries no labels to run.
	expect(changedWorkflowPaths(["C75", "a.yml", ".github/workflows/copy.yml", "D", ".github/workflows/gone.yml", ""]))
		.toEqual([".github/workflows/copy.yml"]);
	// The end-to-end plant: the renamed file is the one judged, and its macOS label refuses a private candidate.
	const renamed = judge(LINUX_JOB.replace("ubuntu-24.04", "macos-15"), "PRIVATE");
	expect(renamed.state).toBe("refused");
	expect(renamed.code).toBe("RUNNER_PAID_OS_IN_PRIVATE");
});

// BYPASS 2 (VerifyRedKeep): a job with `uses:` has no runs-on, so it produced no statement and no refusal.
test("a reusable-workflow call is refused unless its same-repo workflow is judged, with a depth bound", async () => {
	const remote = judge(`name: CI
on: [pull_request]
jobs:
  call:
    uses: other-owner/other-repo/.github/workflows/ci.yml@main
`, "PUBLIC");
	expect(remote.state, JSON.stringify(remote)).toBe("refused");
	expect(remote.code).toBe("RUNNER_REUSABLE_UNJUDGED");
	expect(remote.detail).toContain("other-owner/other-repo");

	// A same-repository call is followed at the candidate commit: the CALLED workflow's macOS label refuses.
	const { work, fakeBin } = fixture();
	const stub = join(fakeBin, "gh-policy2");
	writeStub(stub, ["#!/bin/sh", 'case "$*" in', '  *"api repos/"*) printf \'{"visibility":"private","owner":{"type":"Organization"}}\\n\' ;;', "  *) printf '[]\\n' ;;", "esac"].join("\n"));
	chmodSync(stub, 0o755);
	process.env.OMP_KIT_GH = stub;
	githubOrigin(work, git(work, ["config", "--get", "remote.origin.url"]).trim());
	mkdirSync(join(work, ".github", "workflows"), { recursive: true });
	// The candidate changes only the CALLER, which carries no runs-on at all.
	writeStub(join(work, ".github", "workflows", "ci.yml"), `name: CI
on: [pull_request]
jobs:
  call:
    uses: ./.github/workflows/shared.yml
`);
	writeStub(join(work, ".github", "workflows", "shared.yml"), "name: shared\non: [workflow_call]\njobs:\n  run:\n    runs-on: macos-15\n    steps:\n      - run: echo ok\n");
	git(work, ["add", ".github/workflows/ci.yml", ".github/workflows/shared.yml"]);
	git(work, ["commit", "-m", "ci: call a shared workflow [test]"]);
	const policy = candidateRunnerPolicyFor(work, git(work, ["rev-parse", "HEAD"]).trim(), "main", () => [GITHUB_ORIGIN]);
	expect(policy.state, JSON.stringify(policy)).toBe("refused");
	expect(policy.code).toBe("RUNNER_PAID_OS_IN_PRIVATE");
	expect(policy.detail).toContain("shared.yml");
});

// BYPASS 3 (VerifyRedKeep): `os: [ubuntu-latest]` plus `include: [{os: macos-15}]` schedules macOS, because an
// include row that cannot join an existing combination is added as a new one. Reading only the declared axis
// admitted it.
test("an include row that adds a value for a declared axis is judged", () => {
	const planted = "name: CI\non: [pull_request]\njobs:\n  build:\n    strategy:\n      matrix:\n        os: [ubuntu-latest]\n        include:\n          - os: macos-15\n    runs-on: ${{ matrix.os }}\n    steps:\n      - run: echo ok\n";
	const verdict = judge(planted, "PRIVATE");
	expect(verdict.state, JSON.stringify(verdict)).toBe("refused");
	expect(verdict.code).toBe("RUNNER_PAID_OS_IN_PRIVATE");
	expect(verdict.findings.some((finding) => finding.labels.includes("macos-15"))).toBe(true);
	// The declared axis is still judged: a plain ubuntu-only matrix stays admitted on a private repository.
	const clean = planted.replace("        include:\n          - os: macos-15\n", "");
	expect(judge(clean, "PRIVATE").state).toBe("admitted");
});

// The same rename through real git: `git diff --name-status -z` must pair the triples and judge the NEW path.
test("candidateRunnerPolicy judges a git rename under its new path", () => {
	const { work, fakeBin } = fixture();
	const stub = join(fakeBin, "gh-policy3");
	writeStub(stub, ["#!/bin/sh", 'case "$*" in', '  *"api repos/"*) printf \'{"visibility":"private","owner":{"type":"Organization"}}\\n\' ;;', "  *) printf '[]\\n' ;;", "esac"].join("\n"));
	chmodSync(stub, 0o755);
	process.env.OMP_KIT_GH = stub;
	githubOrigin(work, git(work, ["config", "--get", "remote.origin.url"]).trim());
	mkdirSync(join(work, ".github", "workflows"), { recursive: true });
	writeStub(join(work, ".github", "workflows", "ci.yml"), "name: CI\non: [pull_request]\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n");
	git(work, ["add", ".github/workflows/ci.yml"]);
	git(work, ["commit", "-m", "ci: a free workflow [test]"]);
	// Rename it and swap in a billed runner: the change is a pure rename plus an edit of the same file.
	git(work, ["mv", ".github/workflows/ci.yml", ".github/workflows/bill.yml"]);
	writeStub(join(work, ".github/workflows", "bill.yml"), "name: CI\non: [pull_request]\njobs:\n  build:\n    runs-on: macos-15\n    steps:\n      - run: echo ok\n");
	git(work, ["commit", "-am", "ci: rename and bill [test]"]);
	const head = git(work, ["rev-parse", "HEAD"]).trim();
	const policy = candidateRunnerPolicyFor(work, head, "main", () => [GITHUB_ORIGIN]);
	expect(policy.state, JSON.stringify(policy)).toBe("refused");
	expect(policy.code).toBe("RUNNER_PAID_OS_IN_PRIVATE");
	expect(policy.detail).toContain("bill.yml");
});

// OWNER-TYPE SCOPING (J-2026-12-12-07, round 4): an unresolved label is a refusal wherever a bill can arise,
// and a named warning only where it cannot. Larger runners are configured at the organization or enterprise
// level and are available only on Team and Enterprise Cloud, so a public USER-owned repository cannot
// schedule one: https://docs.github.com/en/actions/concepts/runners/larger-runners
const UNRESOLVED_JOB = "name: CI\non: [pull_request]\njobs:\n  build:\n    runs-on: ${{ needs.setup.outputs.runner }}\n    steps:\n      - run: echo ok\n";

test("an unresolved label is refused in a private repository", () => {
	const verdict = judge(UNRESOLVED_JOB, "PRIVATE");
	expect(verdict.state, JSON.stringify(verdict)).toBe("refused");
	expect(verdict.code).toBe("RUNNER_LABEL_UNRESOLVED");
	expect(verdict.owner).toBe("user");
	expect(verdict.warnings).toEqual([]);
});

test("an unresolved label is admitted with a warning on a public user-owned repository", () => {
	const verdict = judge(UNRESOLVED_JOB, "PUBLIC", "User");
	expect(verdict.state, JSON.stringify(verdict)).toBe("admitted");
	expect(verdict.visibility).toBe("public");
	expect(verdict.owner).toBe("user");
	expect(verdict.warnings.length).toBe(1);
	expect(verdict.warnings[0]).toContain("needs.setup.outputs.runner");
	expect(verdict.warnings[0]).toContain("cannot configure larger runners");
	expect(verdict.warnings[0]).toContain("no paid runner can be scheduled");
	expect(verdict.detail).toContain("admitted as a warning");
});

test("an unresolved label is refused on a public organization-owned repository", () => {
	const verdict = judge(UNRESOLVED_JOB, "PUBLIC", "Organization");
	expect(verdict.state, JSON.stringify(verdict)).toBe("refused");
	expect(verdict.code).toBe("RUNNER_LABEL_UNRESOLVED");
	expect(verdict.owner).toBe("organization");
	expect(verdict.warnings).toEqual([]);
	// An owner type GitHub does not report is read as an organization, so it refuses rather than widening.
	const unknownOwner = judgeCandidateWorkflows([{ path: ".github/workflows/candidate.yml", scan: scanWorkflow(UNRESOLVED_JOB) }],
		{ gh: () => ({ rc: 0, stdout: JSON.stringify({ visibility: "public", owner: { type: "Enterprise" } }) }), repo: "example/repo" });
	expect(unknownOwner.owner).toBe("organization");
	expect(unknownOwner.state).toBe("refused");
});

// ROUND 5 (VerifyRedKeep): prOpenCommand handed repositoryAt()'s absolute PATH to `gh api repos/${path}`, so
// production asked for `repos//Users/...`, got 404, read unknown/organization and refused every macOS
// candidate. The slug is now derived from the origin; this asserts the EXACT argv production sends.
test("pr open asks gh for the origin's OWNER/REPO slug, never the checkout path", async () => {
	const { work, fakeBin } = fixture();
	const log = join(fakeBin, "gh-argv.log");
	const stub = join(fakeBin, "gh-argv");
	// Every invocation is recorded one argument per line, so the assertion is on the exact argv, not a substring.
	writeStub(stub, [
		"#!/bin/sh",
		'{ echo "BEGIN"; for a in "$@"; do echo "$a"; done; echo "END"; } >> "$GH_ARGV_LOG"',
		'case "$*" in',
		"  *'api repos/'*) printf '{\"visibility\":\"public\",\"owner\":{\"type\":\"User\"}}\\n' ;;",
		"  *'pr create'*) printf 'https://github.com/example/repo/pull/9\\n' ;;",
		"  *) printf '[]\\n' ;;",
		"esac",
	].join("\n"));
	chmodSync(stub, 0o755);
	process.env.OMP_KIT_GH = stub;
	process.env.GH_ARGV_LOG = log;
	process.env.AGENT_NAME = "FoggyValley";
	setOriginResolverForTests(() => [GITHUB_ORIGIN]);
	githubOrigin(work, git(work, ["config", "--get", "remote.origin.url"]).trim(), "example/repo");
	mkdirSync(join(work, ".github", "workflows"), { recursive: true });
	// A macOS candidate on a public user-owned repository: admitted, so the run reaches the pull request.
	writeStub(join(work, ".github", "workflows", "ci.yml"), "name: CI\non: [pull_request]\njobs:\n  build:\n    runs-on: macos-15\n    steps:\n      - run: echo ok\n");
	git(work, ["add", ".github/workflows/ci.yml"]);
	git(work, ["commit", "-m", "ci: a macos runner [test]"]);
	const result = await prOpenCommand({ command: undefined as never, flags: new Map<string, string | true>([["--bead", "ompkit-mwkmh"], ["--repo", work]]), json: true, robot: false } as never);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(result.data.warnings, JSON.stringify(result.data)).toBeUndefined();
	const lines = readFileSync(log, "utf8").split("\n");
	const starts = lines.flatMap((line, index) => (line === "BEGIN" ? [index] : []));
	const invocations = starts.map((at) => {
		const end = lines.indexOf("END", at);
		return lines.slice(at + 1, end);
	});
	const api = invocations.find((argv) => argv[0] === "api");
	expect(api, JSON.stringify(invocations)).toEqual(["api", "repos/example/repo"]);
	// The checkout path never reaches gh, in any argument of any call, and neither does the doubled separator
	// a path would have produced.
	for (const argv of invocations) for (const arg of argv) expect(arg).not.toContain(work);
	expect(readFileSync(log, "utf8")).not.toContain("repos//");
});

// ROUND 6 (VerifyRedKeep): `git push origin` goes to `remote.origin.pushurl` when any is configured, else to
// EVERY `remote.origin.url`, so one configured URL is not the destination. Judging the free-looking `url` while
// the push reaches a private `pushurl` admitted a bill.
test("a pushurl that differs from the url is the repository judged", () => {
	const { work } = fixture();
	githubOrigin(work, git(work, ["config", "--get", "remote.origin.url"]).trim(), "PublicUser/public");
	git(work, ["config", "remote.origin.pushurl", "git@github.com:private-org/secret.git"]);
	// The public url would admit a macOS candidate; the push only reaches the private repository.
	expect(originSlug(work), "the pushurl names the destination").toBe("private-org/secret");
	const verdict = judgeCandidateWorkflows([{ path: ".github/workflows/candidate.yml", scan: scanWorkflow(UNRESOLVED_JOB) }],
		{ gh: () => ({ rc: 0, stdout: JSON.stringify({ visibility: "private", owner: { type: "Organization" } }) }), repo: originSlug(work) ?? "" });
	expect(verdict.state, JSON.stringify(verdict)).toBe("refused");
	expect(verdict.code).toBe("RUNNER_LABEL_UNRESOLVED");
});

test("two origin urls that name different repositories are unknown, not the last one", () => {
	const { work } = fixture();
	// The second url exists only as configuration (the same bare path stored twice would be one slug), so the
	// config is written directly rather than through `remote set-url`.
	git(work, ["config", "remote.origin.url", "https://github.com/PublicUser/public.git"]);
	git(work, ["config", "--add", "remote.origin.url", "git@github.com:private-org/secret.git"]);
	expect(git(work, ["config", "--get-all", "remote.origin.url"]).trim().split("\n").length).toBe(2);
	expect(originSlug(work), "two destinations, two slugs: unknown").toBeNull();
	// Each value alone would have produced a slug, so the null is the disagreement, not a parse failure.
	expect(githubRepo("https://github.com/PublicUser/public.git")).toBe("PublicUser/public");
});

test("two origin urls that name the same repository keep the slug", () => {
	const { work } = fixture();
	git(work, ["config", "remote.origin.url", "https://github.com/Example/Repo.git"]);
	git(work, ["config", "--add", "remote.origin.url", "git@github.com:example/repo.git"]);
	expect(originSlug(work), "same repository, two spellings").toBe("Example/Repo");
});

// ROUND 7 (VerifyRedKeep): `pushInsteadOf` (and a plain `insteadOf` on a pushurl) rewrites a URL-derived push
// destination, so the push lands somewhere the raw config never names. The resolver is git's own
// `remote get-url --push --all origin`, which applies those rewrites; a rewritten local path parses to null.
test("the resolver reads git's push destinations, so a rewrite is unknown rather than admitted", () => {
	const cases: { name: string; setup: (work: string, scratch: string) => void; expected: string | null }[] = [
		{
			name: "plain https",
			setup: (work) => { git(work, ["config", "remote.origin.url", "https://github.com/Example/Repo.git"]); },
			expected: "Example/Repo",
		},
		{
			name: "plain ssh with .git",
			setup: (work) => { git(work, ["config", "remote.origin.url", "git@github.com:Example/Repo.git"]); },
			expected: "Example/Repo",
		},
		{
			name: "pushurl names another repository",
			setup: (work) => {
				git(work, ["config", "remote.origin.url", "https://github.com/PublicUser/public.git"]);
				git(work, ["config", "remote.origin.pushurl", "git@github.com:private-org/secret.git"]);
			},
			expected: "private-org/secret",
		},
		{
			name: "pushInsteadOf rewrites the https push to a local bare repository",
			setup: (work, scratch) => {
				git(work, ["config", "remote.origin.url", "https://github.com/PublicUser/public.git"]);
				git(work, ["config", "url.file://" + scratch + ".insteadof", "https://github.com/"]);
			},
			expected: null,
		},
		{
			name: "insteadOf rewrites a configured pushurl",
			setup: (work, scratch) => {
				git(work, ["config", "remote.origin.url", "https://github.com/PublicUser/public.git"]);
				git(work, ["config", "remote.origin.pushurl", "https://github.com/private-org/secret.git"]);
				git(work, ["config", "url.file://" + scratch + ".insteadof", "https://github.com/"]);
			},
			expected: null,
		},
	];
	for (const testCase of cases) {
		const { work, fakeBin } = fixture();
		// A local directory the rewrite can point at, so git resolves a real (non-GitHub) destination.
		const scratch = join(fakeBin, "mirror");
		mkdirSync(scratch, { recursive: true });
		testCase.setup(work, scratch);
		// Assert the measurement the fix rests on: git itself resolves the rewritten destination.
		const resolved = git(work, ["remote", "get-url", "--push", "--all", "origin"]).trim();
		if (testCase.expected === null) expect(resolved, testCase.name).toContain(scratch);
		expect(originSlug(work), testCase.name).toBe(testCase.expected);
	}
	// The injectable seam is what the pr-open flow tests use: the rewrite they install for the push itself must
	// not hide the slug those tests are about.
	const { work } = fixture();
	githubOrigin(work, git(work, ["config", "--get", "remote.origin.url"]).trim(), "PublicUser/public");
	expect(pushDestinations(work)[0], "the fixture's push really is rewritten").not.toContain("github.com");
	expect(originSlug(work), "the real resolver refuses the rewritten destination").toBeNull();
	expect(originSlug(work, () => ["https://github.com/PublicUser/public.git"]), "the injected slug wins").toBe("PublicUser/public");
});

// ROUND 3 (a) (VerifyRedKeep): an expression-valued axis was expanded and returned BEFORE includeWidened ran,
// so `os: ${{ fromJSON('["ubuntu-latest"]') }}` plus `include: [{os: macos-15}]` admitted macOS.
test("an include row widens an expression-valued axis too", () => {
	const planted = "name: CI\non: [pull_request]\njobs:\n  build:\n    strategy:\n      matrix:\n        os: ${{ fromJSON('[\"ubuntu-latest\"]') }}\n        include:\n          - os: macos-15\n    runs-on: ${{ matrix.os }}\n    steps:\n      - run: echo ok\n";
	const verdict = judge(planted, "PRIVATE");
	expect(verdict.state, JSON.stringify(verdict)).toBe("refused");
	expect(verdict.code).toBe("RUNNER_PAID_OS_IN_PRIVATE");
	expect(verdict.findings.some((finding) => finding.labels.includes("macos-15")), JSON.stringify(verdict.findings)).toBe(true);
	// Without the include row the same expression-valued axis is a plain Linux admission on a private repo.
	const clean = planted.replace("        include:\n          - os: macos-15\n", "");
	expect(judge(clean, "PRIVATE").state).toBe("admitted");
});

// ROUND 3 (b): a non-static `matrix.include` (a needs output, which the scanner models as null) may add a
// value for the axis `runs-on` reads, so the reading is UNRESOLVED, not the declared set.
test("a non-static matrix.include makes the axis it could widen unresolved", () => {
	const planted = "name: CI\non: [pull_request]\njobs:\n  build:\n    strategy:\n      matrix:\n        os: [ubuntu-latest]\n        include: ${{ fromJSON(needs.setup.outputs.inc) }}\n    runs-on: ${{ matrix.os }}\n    steps:\n      - run: echo ok\n";
	const verdict = judge(planted, "PRIVATE");
	expect(verdict.state, JSON.stringify(verdict)).toBe("refused");
	expect(verdict.code).toBe("RUNNER_LABEL_UNRESOLVED");
	expect(verdict.detail).toContain("matrix.include is a value this reader cannot reduce");
});

// ROUND 3 (c): `matrix: {os: ${{ matrix.os }}}` made the resolver recurse forever. The cycle must be NAMED,
// and it must return at all: the elapsed bound fails the test on a hang instead of stalling the suite.
test("a cycle of matrix references is unresolved, not a hang", () => {
	const planted = "name: CI\non: [pull_request]\njobs:\n  build:\n    strategy:\n      matrix:\n        os: ${{ matrix.os }}\n    runs-on: ${{ matrix.os }}\n    steps:\n      - run: echo ok\n";
	const startedAt = Date.now();
	const verdict = judge(planted, "PRIVATE");
	expect(Date.now() - startedAt).toBeLessThan(5000);
	expect(verdict.state, JSON.stringify(verdict)).toBe("refused");
	expect(verdict.code).toBe("RUNNER_LABEL_UNRESOLVED");
	expect(verdict.detail).toContain("cycle of matrix references");
});

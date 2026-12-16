import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type PipelineLedger, prCiPollSeconds, prCiWaitSeconds } from "../../src/bead-pipeline.ts";
import { fixtureDeadlineS, runFixture } from "../cli/fixture-process.ts";
import { makeHarness, type Harness } from "./harness.ts";

setDefaultTimeout(fixtureDeadlineS(120) * 1000);

const BEAD = "kit-pr-ci";
const PR_URL = "https://github.com/example/fixture/pull/73";

function git(h: Harness, cwd: string, ...args: string[]): string {
	const result = runFixture(["git", ...args], { cwd, env: h.env, floor_s: 60 });
	expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
	return new TextDecoder().decode(result.stdout).trim();
}

async function fixture(ci?: "pass" | "fail" | "pending") {
	const h = await makeHarness(ci === undefined ? {} : {
		files: { ".github/workflows/ci.yml": "name: ci\non: [pull_request]\njobs: {}\n" },
	});
	const remote = join(h.dir, "origin.git");
	git(h, h.repo, "init", "--bare", "-b", "main", remote);
	git(h, h.repo, "remote", "add", "origin", remote);
	git(h, h.repo, "push", "-q", "origin", "HEAD:refs/heads/main");
	h.env.KIT_TEST_LAND_EXACT = "1";
	if (ci !== undefined) {
		// Git pushes and ref reads are real. Only GitHub's API and the final land's gate are simulated.
		const gh = join(h.bin, "gh");
		h.env.OMP_KIT_GH = gh;
		h.env.PIPELINE_TEST_PR_CLI = join(import.meta.dir, "../../src/cli.ts");
		h.env.TEST_PR_CI = ci;
		writeFileSync(gh, `#!/usr/bin/env python3
import json, os, pathlib, subprocess, sys
args = sys.argv[1:]
state = pathlib.Path(${JSON.stringify(join(h.dir, "pull-request.json"))})
url = ${JSON.stringify(PR_URL)}
if args[:2] == ["pr", "create"]:
    assert not state.exists()
    branch = args[args.index("--head") + 1]
    assert branch.startswith("refs/heads/wip/testseat/")
    sha = subprocess.check_output(["git", "-C", ${JSON.stringify(remote)}, "rev-parse", "--verify", branch], text=True).strip()
    body = args[args.index("--body") + 1]
    assert "Candidate: " + sha in body and "Reviewer: TestSeat-reviewer-" in body
    state.write_text(json.dumps(dict(number=73, url=url, headRefOid=sha, baseRefName="main", headRefName=branch.removeprefix("refs/heads/"))))
    print(url)
    sys.exit(0)
if args[:2] == ["pr", "list"]:
    row = json.loads(state.read_text()) if state.exists() else None
    print(json.dumps([row] if row and row["headRefOid"] in args else []))
    sys.exit(0)
assert state.exists() and args[2] == "73", args
if args[:2] == ["pr", "view"]:
    print(state.read_text())
elif args[:2] == ["pr", "checks"]:
    print(json.dumps([dict(name="typecheck", bucket=os.environ["TEST_PR_CI"], workflow="ci")]))
else:
    sys.exit("unexpected gh arguments: " + repr(args))
`, { mode: 0o755 });
	}
	provisionTrustedPush(h, remote);
	h.mkBead(BEAD);
	const flags = { "--bead": BEAD, "--repo": h.repo, "--result-dir": h.resultDir };
	return {
		h,
		main: () => git(h, remote, "rev-parse", "refs/heads/main"),
		ledger: (): PipelineLedger => JSON.parse(readFileSync(join(h.resultDir, `${BEAD}.json`), "utf8")),
		run: (sub = "run") => h.run(sub, flags),
	};
}

/**
 * PRHOOKGATE1 fixture provisioning (parent ompkit-y6j5k.2.2): `pr open` refuses a push no
 * trusted pre-push chain judges. A fixture origin is a temp dir no operator checkout shares,
 * so no fleet-watch session can ever be same-origin with it; the fixture registers its own
 * canonical checkout instead: a clone of the temp origin whose hooks dir carries a stub
 * member that passes. The push is still judged under a hooks chain, exactly as the gate
 * requires; the gate's refusal itself stays pinned by tests/cli/pr-hookgate.test.ts.
 */
function provisionTrustedPush(h: Harness, remote: string): void {
	// The harness pins core.hooksPath at an empty dir so no operator hook ever judges a fixture
	// commit. The gate's probe (`git rev-parse --git-path hooks`) honors that override, so without
	// more every fixture repo looks hookless. Point the override at a stub hooks dir instead: the
	// hermetic intent is unchanged (a stub that always passes judges every fixture git call), and
	// the gate finds the member bytes it requires wherever it resolves hooks.
	const stubHooks = join(h.dir, "stub-hooks");
	mkdirSync(stubHooks, { recursive: true });
	writeFileSync(join(stubHooks, "40-omp-kit-stub"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	h.env.GIT_CONFIG_VALUE_0 = stubHooks;
	const canonical = join(h.dir, "canonical");
	mkdirSync(canonical, { recursive: true });
	git(h, canonical, "clone", "-q", remote, ".");
	const hooks = join(canonical, ".git", "hooks");
	mkdirSync(hooks, { recursive: true });
	writeFileSync(join(hooks, "40-omp-kit-stub"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	const watch = join(h.dir, "fleet-watch.json");
	writeFileSync(watch, JSON.stringify({ sessions: [{ repo: canonical, session: "fixture" }] }));
	h.env.OMP_KIT_FLEET_WATCH_CONFIG = watch;
}

test("a green pull request lands the exact candidate without a seat", async () => {
	const f = await fixture("pass");
	const out = await f.run();
	expect(out.data.state, JSON.stringify(out.data)).toBe("CLOSED");
	const ledger = f.ledger();
	const pr = JSON.parse(readFileSync(join(f.h.dir, "pull-request.json"), "utf8")) as { headRefOid: string };
	expect(ledger.roles.reviewer.candidateSha).toBe(pr.headRefOid);
	expect(f.main()).toBe(pr.headRefOid);
	expect(ledger.roles.verifier.outcome).toBe("PASS");
});

test("a red pull-request check parks naming the check and lands nothing", async () => {
	const f = await fixture("fail");
	const out = await f.run();
	expect(f.main()).toBe(f.h.parent);
	expect(out.data.state).toBe("PARKED:pr-ci-red");
	expect(out.data.detail).toContain("typecheck");
	expect(out.data.detail).toContain(PR_URL);
	expect(f.ledger().shas.landed).toBeNull();
	expect(f.ledger().roles.verifier.outcome).toBe("PENDING");
});

test("the ledger records the pull request, its CI conclusion and the landed sha", async () => {
	const f = await fixture("pass");
	await f.run();
	const ledger = f.ledger();
	expect(ledger.prCi).toMatchObject({ pr: 73, url: PR_URL, state: "green", sha: f.main(), failed: [] });
	expect(ledger.shas.landed).toBe(f.main());
});

test("a repository with no pull-request CI lands exactly as before", async () => {
	const f = await fixture();
	const out = await f.run();
	expect(out.data.state, JSON.stringify(out.data)).toBe("CLOSED");
	const ledger = f.ledger();
	expect(ledger.roles.reviewer.candidateSha).toBe(f.main());
	expect(ledger.shas.landed).toBe(f.main());
	expect(f.h.calls("kit").filter((line) => line.startsWith("omp-kit pr "))).toEqual([]);
});

test("pending checks resume the same PR and review without landing early", async () => {
	const f = await fixture("pending");
	f.h.env.PIPELINE_PR_CI_WAIT_S = "0"; // 0 restores the immediate defer this test pins.
	const pending = await f.run();
	expect(pending.data.state).toBe("DEFERRED:pr-ci-pending");
	expect(f.main()).toBe(f.h.parent);
	const waiting = f.ledger();
	expect(waiting.prCi).toMatchObject({ pr: 73, sha: waiting.shas.candidate, state: "pending" });
	f.h.env.TEST_PR_CI = "pass";
	const completed = await f.run("resume");
	expect(completed.data.state, JSON.stringify(completed.data)).toBe("CLOSED");
	expect(waiting.roles.reviewer.candidateSha).toBe(f.main());
	expect(f.h.calls("kit").filter((line) => line.startsWith("omp-kit pr open "))).toHaveLength(1);
	expect(f.h.calls("omp").filter((line) => line.includes("--agent-name TestSeat-reviewer-"))).toHaveLength(1);
});

test("a green PR does not authorize verification of a different published commit", async () => {
	const f = await fixture("pass");
	f.h.env.KIT_TEST_LAND_EXACT = "0"; // Native land's reply names a different commit.
	const out = await f.run();
	expect(out.data.state).toBe("BLOCKED:pr-land-unverified");
	expect(f.main()).toBe(f.h.parent);
	expect(f.ledger().shas.landed).toBeNull();
	expect(f.ledger().roles.verifier.outcome).toBe("PENDING");
});

/**
 * PRCIWAIT1 (ompkit-l45e6): the `gh` shim below reports its checks `pending` until it has
 * served FLIP_AFTER `pr checks` reads, then `pass`. A suite that turns green inside
 * PIPELINE_PR_CI_WAIT_S lands in the same run; one still pending past the wait defers.
 */
async function fixtureFlapping(flipAfter: number, waitS: string) {
	const h = await makeHarness({
		files: { ".github/workflows/ci.yml": "name: ci\non: [pull_request]\njobs: {}\n" },
	});
	const remote = join(h.dir, "origin.git");
	git(h, h.repo, "init", "--bare", "-b", "main", remote);
	git(h, h.repo, "remote", "add", "origin", remote);
	git(h, h.repo, "push", "-q", "origin", "HEAD:refs/heads/main");
	h.env.KIT_TEST_LAND_EXACT = "1";
	const gh = join(h.bin, "gh");
	h.env.OMP_KIT_GH = gh;
	h.env.PIPELINE_TEST_PR_CLI = join(import.meta.dir, "../../src/cli.ts");
	h.env.PIPELINE_PR_CI_WAIT_S = waitS;
	h.env.PIPELINE_PR_CI_POLL_S = "0.25";
	h.env.TEST_PR_CHECKS_FLIP_AFTER = String(flipAfter);
	writeFileSync(gh, `#!/usr/bin/env python3
import json, os, pathlib, subprocess, sys
args = sys.argv[1:]
state = pathlib.Path(${JSON.stringify(join(h.dir, "pull-request.json"))})
counter = pathlib.Path(${JSON.stringify(join(h.dir, "pr-checks.count"))})
url = ${JSON.stringify(PR_URL)}
flip_after = int(os.environ.get("TEST_PR_CHECKS_FLIP_AFTER", "1000000"))
if args[:2] == ["pr", "create"]:
    assert not state.exists()
    branch = args[args.index("--head") + 1]
    assert branch.startswith("refs/heads/wip/testseat/")
    sha = subprocess.check_output(["git", "-C", ${JSON.stringify(remote)}, "rev-parse", "--verify", branch], text=True).strip()
    body = args[args.index("--body") + 1]
    assert "Candidate: " + sha in body and "Reviewer: TestSeat-reviewer-" in body
    state.write_text(json.dumps(dict(number=73, url=url, headRefOid=sha, baseRefName="main", headRefName=branch.removeprefix("refs/heads/"))))
    print(url)
    sys.exit(0)
if args[:2] == ["pr", "list"]:
    row = json.loads(state.read_text()) if state.exists() else None
    print(json.dumps([row] if row and row["headRefOid"] in args else []))
    sys.exit(0)
assert state.exists() and args[2] == "73", args
if args[:2] == ["pr", "view"]:
    print(state.read_text())
elif args[:2] == ["pr", "checks"]:
    n = int(counter.read_text()) if counter.exists() else 0
    counter.write_text(str(n + 1))
    bucket = "pass" if n >= flip_after else "pending"
    print(json.dumps([dict(name="typecheck", bucket=bucket, workflow="ci")]))
else:
    sys.exit("unexpected gh arguments: " + repr(args))
`, { mode: 0o755 });
	provisionTrustedPush(h, remote);
	h.mkBead(BEAD);
	const flags = { "--bead": BEAD, "--repo": h.repo, "--result-dir": h.resultDir };
	return {
		h,
		main: () => git(h, remote, "rev-parse", "refs/heads/main"),
		ledger: (): PipelineLedger => JSON.parse(readFileSync(join(h.resultDir, `${BEAD}.json`), "utf8")),
		run: (sub = "run") => h.run(sub, flags),
	};
}

test("pull-request CI waits 1800 s by default, re-reading every 30 s, and 0 turns the wait off", () => {
	expect(prCiWaitSeconds({})).toBe(1800);
	expect(prCiPollSeconds({})).toBe(30);
	expect(prCiWaitSeconds({ PIPELINE_PR_CI_WAIT_S: "0" })).toBe(0);
	expect(prCiWaitSeconds({ PIPELINE_PR_CI_WAIT_S: "" })).toBe(1800);
	expect(prCiWaitSeconds({ PIPELINE_PR_CI_WAIT_S: "1800s" })).toBe(1800);
	expect(prCiWaitSeconds({ PIPELINE_PR_CI_WAIT_S: "90" })).toBe(90);
	expect(prCiPollSeconds({ PIPELINE_PR_CI_POLL_S: "0" })).toBe(30);
	expect(prCiPollSeconds({ PIPELINE_PR_CI_POLL_S: "junk" })).toBe(30);
});

test("pending pull-request CI that turns green within the wait lands in one run", async () => {
	const f = await fixtureFlapping(2, "20");
	const out = await f.run();
	expect(out.data.state, JSON.stringify(out.data)).toBe("CLOSED");
	const ledger = f.ledger();
	expect(ledger.prCi).toMatchObject({ pr: 73, url: PR_URL, state: "green", sha: f.main() });
	expect(ledger.roles.reviewer.candidateSha).toBe(f.main());
	expect(ledger.shas.landed).toBe(f.main());
	expect(ledger.roles.verifier.outcome).toBe("PASS");
	expect(ledger.events.some((line) => line.includes("settled inside the 20s wait"))).toBe(true);
	expect(f.h.calls("kit").filter((line) => line.startsWith("omp-kit pr open "))).toHaveLength(1);
	expect(f.h.calls("omp").filter((line) => line.includes("--agent-name TestSeat-reviewer-"))).toHaveLength(1);
});

test("pending pull-request CI past the wait defers and resumes", async () => {
	const f = await fixtureFlapping(1000000, "1");
	const started = Date.now();
	const pending = await f.run();
	expect(Date.now() - started).toBeGreaterThanOrEqual(900);
	expect(pending.data.state).toBe("DEFERRED:pr-ci-pending");
	expect(f.main()).toBe(f.h.parent);
	const waiting = f.ledger();
	expect(waiting.prCi).toMatchObject({ pr: 73, sha: waiting.shas.candidate, state: "pending" });
	f.h.env.TEST_PR_CHECKS_FLIP_AFTER = "0";
	const completed = await f.run("resume");
	expect(completed.data.state, JSON.stringify(completed.data)).toBe("CLOSED");
	expect(waiting.roles.reviewer.candidateSha).toBe(f.main());
	expect(f.ledger().prCi).toMatchObject({ pr: 73, state: "green", sha: f.main() });
	expect(f.h.calls("kit").filter((line) => line.startsWith("omp-kit pr open "))).toHaveLength(1);
	expect(f.h.calls("omp").filter((line) => line.includes("--agent-name TestSeat-reviewer-"))).toHaveLength(1);
});

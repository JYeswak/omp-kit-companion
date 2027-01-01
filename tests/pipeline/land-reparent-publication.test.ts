/**
 * LANDREPARENT1 (ompkit-9iuoe): the land station accepts a merge queue's clean re-parent publication
 * as the landed SHA and runs the verifier against it; a reported pushed SHA that is not a proven clean
 * re-parent of the approved candidate still ends BLOCKED:pr-land-unverified.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { fixtureDeadlineS, runFixture } from "../cli/fixture-process.ts";
import { initLiveReviewer } from "../cli/live-reviewer-fixture.ts";
import { installTrustedLegacyHooksAt } from "../cli/trusted-legacy-hooks.ts";
import { makeHarness, type Harness } from "./harness.ts";

setDefaultTimeout(fixtureDeadlineS(240) * 1000);

const BEAD = "kit-reparent";
const PR_URL = "https://github.com/example/fixture/pull/74";
initLiveReviewer(`TestSeat-reviewer-${BEAD}`);

function git(h: Harness, cwd: string, ...args: string[]): string {
	const result = runFixture(["git", ...args], { cwd, env: h.env, floor_s: 60 });
	expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
	return new TextDecoder().decode(result.stdout).trim();
}

/** Same trusted-push fixture provisioning as tests/pipeline/land-pr-route.test.ts (PRHOOKGATE1): exact kit gate chain in fixture/canonical hooks; fake land publication pushes use --no-verify. */
function provisionTrustedPush(h: Harness, remote: string): void {
	const stubHooks = join(h.dir, "stub-hooks");
	mkdirSync(stubHooks, { recursive: true });
	installTrustedLegacyHooksAt(stubHooks);
	h.env.GIT_CONFIG_VALUE_0 = stubHooks;
	const canonical = join(h.dir, "canonical");
	mkdirSync(canonical, { recursive: true });
	git(h, canonical, "clone", "-q", remote, ".");
	const hooks = join(canonical, ".git", "hooks");
	mkdirSync(hooks, { recursive: true });
	installTrustedLegacyHooksAt(hooks);
	const watch = join(h.dir, "fleet-watch.json");
	writeFileSync(watch, JSON.stringify({ sessions: [{ repo: canonical, session: "fixture" }] }));
	h.env.OMP_KIT_FLEET_WATCH_CONFIG = watch;
}

const LAND_SHIM = `#!/usr/bin/env python3
import hashlib, json, os, subprocess, sys, tempfile

repo = os.environ["FAKE_REPARENT_REPO"]
mode = os.environ.get("FAKE_REPARENT_MODE", "clean")
args = sys.argv[1:]
ident = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t"}

def git(*a, env=None, input_text=None):
    e = dict(ident)
    if env:
        e.update(env)
    p = subprocess.run(["git", *a], cwd=repo, env=e, input=input_text, text=True, capture_output=True)
    if p.returncode != 0:
        sys.stderr.write(p.stderr)
        raise SystemExit(p.returncode)
    return p.stdout.strip()

def diff_sha(a, b):
    p = subprocess.run(["git", "diff", "--full-index", "--binary", a, b, "--"], cwd=repo, capture_output=True)
    if p.returncode != 0:
        raise SystemExit("diff failed")
    return hashlib.sha256(p.stdout).hexdigest()

def commit_with_tree(tree, parent, message):
    return git("commit-tree", tree, "-p", parent, "-F", "-", input_text=message)

def tree_with_file(base, path, content):
    blob = git("hash-object", "-w", "--stdin", input_text=content)
    idx = os.path.join(tempfile.mkdtemp(), "index")
    e = {"GIT_INDEX_FILE": idx}
    git("read-tree", base, env=e)
    git("update-index", "--add", "--cacheinfo", "100644," + blob + "," + path, env=e)
    return git("write-tree", env=e)

if args[:1] != ["land"]:
    raise SystemExit(2)
candidate = args[args.index("--exact-parent") + 1]
parent = git("rev-parse", candidate + "^")
message = git("show", "-s", "--format=%B", candidate)
upstream_tree = tree_with_file(parent, "upstream-after-candidate.txt", "upstream after candidate\\n")
new_tip = commit_with_tree(upstream_tree, parent, "upstream after candidate")
merged = git("merge-tree", "--write-tree", "--name-only", "--no-messages", "--merge-base=" + parent, new_tip, candidate)
reparented_tree = merged.splitlines()[0]
reparented = commit_with_tree(reparented_tree, new_tip, message)
reviewed = diff_sha(parent, candidate)
published = diff_sha(new_tip, reparented)
if mode == "mismatch":
    bad_tree = tree_with_file(reparented, "unreviewed-after-reparent.txt", "bytes no reviewer saw\\n")
    bad = commit_with_tree(bad_tree, new_tip, message)
    target, digest, range_diff = bad, diff_sha(new_tip, bad), "CHANGED"
else:
    target, digest, range_diff = reparented, published, "IDENTICAL"
# Fake land publication stub: pr open's real gate already judged the candidate; simulated land push bypasses fixture hooks.
git("push", "--no-verify", "-q", "origin", target + ":refs/heads/main")
git("update-ref", "refs/remotes/origin/main", target)
# Make the commit reachable from a local branch so the fixture's ovnfs clone carries it to the verifier.
git("update-ref", "refs/heads/verify-landed", target)
proof = {
    "attempts": 1,
    "root_candidate": candidate,
    "candidate": target,
    "base": new_tip,
    "range_diff": range_diff,
    "commits": 1,
    "reviewed_diff_sha256": "0" * 64 if mode == "digest" else reviewed,
    "published_diff_sha256": digest,
}
if mode == "no-digest":
    proof.pop("reviewed_diff_sha256")
print(json.dumps({"ok": True, "meta": {"schema_version": "1", "verification": "PERFORMED"}, "data": {"overall": "PUSHED", "candidate_sha": target, "pushed_sha": target, "exact_parent_rebase": proof}}))
`;

async function fixture(mode: "clean" | "mismatch" | "digest" | "no-digest") {
	const h = await makeHarness({ files: { ".github/workflows/ci.yml": "name: ci\non: [pull_request]\njobs: {}\n" } });
	const remote = join(h.dir, "origin.git");
	git(h, h.repo, "init", "--bare", "-b", "main", remote);
	git(h, h.repo, "remote", "add", "origin", remote);
	git(h, h.repo, "push", "-q", "origin", "HEAD:refs/heads/main");
	h.env.KIT_TEST_LAND_EXACT = "1";
	const gh = join(h.bin, "gh");
	h.env.OMP_KIT_GH = gh;
	h.env.PIPELINE_TEST_PR_CLI = join(import.meta.dir, "../../src/cli.ts");
	h.env.TEST_PR_CI = "pass";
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
    state.write_text(json.dumps(dict(number=74, url=url, headRefOid=sha, baseRefName="main", headRefName=branch.removeprefix("refs/heads/"))))
    print(url)
    sys.exit(0)
if args[:2] == ["pr", "list"]:
    row = json.loads(state.read_text()) if state.exists() else None
    print(json.dumps([row] if row and row["headRefOid"] in args else []))
    sys.exit(0)
assert state.exists() and args[2] == "74", args
if args[:2] == ["pr", "view"]:
    print(state.read_text())
elif args[:2] == ["pr", "checks"]:
    print(json.dumps([dict(name="typecheck", bucket=os.environ["TEST_PR_CI"], workflow="ci")]))
else:
    sys.exit("unexpected gh arguments: " + repr(args))
`, { mode: 0o755 });
	provisionTrustedPush(h, remote);
	const lander = join(h.dir, "fake-land.py");
	writeFileSync(lander, LAND_SHIM, { mode: 0o755 });
	const kit = join(h.bin, "omp-kit");
	renameSync(kit, join(h.bin, "omp-kit.base"));
	writeFileSync(kit, `#!/bin/sh
if [ "$1" = "land" ]; then exec python3 "${lander}" "$@"; fi
exec "${join(h.bin, "omp-kit.base")}" "$@"
`, { mode: 0o755 });
	chmodSync(kit, 0o755);
	h.env.FAKE_REPARENT_REPO = h.repo;
	h.env.FAKE_REPARENT_MODE = mode;
	h.mkBead(BEAD);
	const flags = { "--bead": BEAD, "--repo": h.repo, "--result-dir": h.resultDir };
	return {
		h,
		main: () => git(h, remote, "rev-parse", "refs/heads/main"),
		ledger: (): PipelineLedger => JSON.parse(readFileSync(join(h.resultDir, `${BEAD}.json`), "utf8")) as PipelineLedger,
		run: () => h.run("run", flags),
	};
}

test("a clean re-parent is accepted and the verifier runs against the pushed sha", async () => {
	const clean = await fixture("clean");
	const closed = await clean.run();
	expect(closed.data["state"], JSON.stringify(closed.data)).toBe("CLOSED");
	const pushed = clean.main();
	const cleanLedger = clean.ledger();
	expect(cleanLedger.shas.landed).toBe(pushed);
	expect(cleanLedger.shas.candidate).not.toBe(pushed);
	expect(cleanLedger.roles.verifier.outcome).toBe("PASS");
	expect(clean.h.calls("ovnfs").some((line) => line.includes("verify") && line.includes(`--rev ${pushed}`))).toBe(true);
});

test("mismatch: an unclean re-parent, a tampered or a missing reviewed digest stays BLOCKED:pr-land-unverified", async () => {
	for (const mode of ["mismatch", "digest", "no-digest"] as const) {
		const mismatch = await fixture(mode);
		const blocked = await mismatch.run();
		expect(blocked.data["state"], `${mode}: ${JSON.stringify(blocked.data)}`).toBe("BLOCKED:pr-land-unverified");
		const mismatchLedger = mismatch.ledger();
		expect(mismatchLedger.shas.landed).toBeNull();
		expect(mismatchLedger.roles.verifier.outcome).toBe("PENDING");
		expect(mismatch.h.calls("ovnfs").some((line) => line.includes("verify"))).toBe(false);
	}
});

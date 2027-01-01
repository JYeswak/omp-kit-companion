import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { type PipelineLedger, prCiPollSeconds, prCiWaitSeconds, queueRouteFor } from "../../src/bead-pipeline.ts";
import { fixtureDeadlineS, runFixture } from "../cli/fixture-process.ts";
import { installTrustedLegacyHooksAt } from "../cli/trusted-legacy-hooks.ts";
import { initLiveReviewer } from "../cli/live-reviewer-fixture.ts";
import { makeHarness, type Harness } from "./harness.ts";

setDefaultTimeout(fixtureDeadlineS(120) * 1000);

const BEAD = "kit-pr-ci";
const PR_URL = "https://github.com/example/fixture/pull/73";
initLiveReviewer(`TestSeat-reviewer-${BEAD}`);

function git(h: Harness, cwd: string, ...args: string[]): string {
	const result = runFixture(["git", ...args], { cwd, env: h.env, floor_s: 60 });
	expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
	return new TextDecoder().decode(result.stdout).trim();
}

function rawGit(h: Harness, cwd: string, ...args: string[]): Uint8Array {
	const result = runFixture(["git", ...args], { cwd, env: h.env, floor_s: 60 });
	expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
	return result.stdout;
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
 * PRCIWAIT1 + LANDQUEUE1 fixture: the gh shim reports the first `pr checks` read as an
 * unavailable transient failure (TEST_PR_FIRST_UNAVAILABLE), then `pass`; TEST_PR_MOVE_MAIN
 * advances origin/main on the first read (disjoint `moved.txt` or reviewed `work.txt`). The
 * land queue stub publishes a clean re-parent through the real merge tree, or refuses with
 * LAND_QUEUE_DIFF_CHANGED / LAND_QUEUE_INHERITED_TRUNK_CHANGE.
 */
async function fixtureQueued(options: { firstUnavailable?: boolean; moveMain?: "disjoint" | "reviewed" | null; changedPatch?: boolean; pendingReads?: number } = {}) {
	const h = await makeHarness({
		files: { ".github/workflows/ci.yml": "name: ci\non: [pull_request]\njobs: {}\n" },
	});
	const remote = join(h.dir, "origin.git");
	git(h, h.repo, "init", "--bare", "-b", "main", remote);
	git(h, h.repo, "remote", "add", "origin", remote);
	git(h, h.repo, "push", "-q", "origin", "HEAD:refs/heads/main");
	h.env.KIT_TEST_LAND_QUEUE = "1";
	h.env.OMP_KIT_GH = join(h.bin, "gh");
	h.env.PIPELINE_TEST_PR_CLI = join(import.meta.dir, "../../src/cli.ts");
	h.env.PIPELINE_PR_CI_WAIT_S = "20";
	h.env.PIPELINE_PR_CI_POLL_S = "0.25";
	h.env.TEST_PR_FIRST_UNAVAILABLE = options.firstUnavailable === true ? "1" : "0";
	h.env.TEST_PR_MOVE_MAIN = options.moveMain ?? "";
	h.env.TEST_QUEUE_CHANGED_PATCH = options.changedPatch === true ? "1" : "0";
	h.env.TEST_PR_PENDING_READS = String(options.pendingReads ?? 0);
	writeFileSync(join(h.bin, "gh"), `#!/usr/bin/env python3
import json, os, pathlib, subprocess, sys
args = sys.argv[1:]
state = pathlib.Path(${JSON.stringify(join(h.dir, "pull-request.json"))})
counter = pathlib.Path(${JSON.stringify(join(h.dir, "pr-checks.count"))})
moved = pathlib.Path(${JSON.stringify(join(h.dir, "main-moved"))})
url = ${JSON.stringify(PR_URL)}
remote = ${JSON.stringify(remote)}
peer = ${JSON.stringify(join(h.dir, "peer"))}
if args[:2] == ["pr", "create"]:
    assert not state.exists()
    branch = args[args.index("--head") + 1]
    assert branch.startswith("refs/heads/wip/testseat/")
    sha = subprocess.check_output(["git", "-C", remote, "rev-parse", "--verify", branch], text=True).strip()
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
    if n == 0:
        mode = os.environ.get("TEST_PR_MOVE_MAIN", "")
        if mode and not moved.exists():
            moved.write_text("1")
            path = "work.txt" if mode == "reviewed" else "moved.txt"
            if not pathlib.Path(peer).exists():
                subprocess.run(["git", "clone", "-q", remote, peer], check=True)
            with open(pathlib.Path(peer) / path, "a") as fh:
                fh.write("peer advance\\n")
            subprocess.run(["git", "-C", peer, "add", path], check=True)
            subprocess.run(["git", "-C", peer, "-c", "user.name=peer", "-c", "user.email=peer@example.invalid", "commit", "-qm", "peer advance [test]"], check=True)
            # Fake peer publication: the product gate under test is pr open's real pre-push chain, not this stub peer.
            subprocess.run(["git", "-C", peer, "push", "--no-verify", "-q", "origin", "HEAD:refs/heads/main"], check=True)
        if os.environ.get("TEST_PR_FIRST_UNAVAILABLE") == "1":
            sys.stderr.write("gh: HTTP 503 transient failure\\n")
            sys.exit(1)
    pending_reads = int(os.environ.get("TEST_PR_PENDING_READS", "0"))
    bucket = "pending" if n <= pending_reads else "pass"
    print(json.dumps([dict(name="typecheck", bucket=bucket, workflow="ci")]))
else:
    sys.exit("unexpected gh arguments: " + repr(args))
`, { mode: 0o755 });
	writeFileSync(join(h.dir, "land-queue.py"), `#!/usr/bin/env python3
import hashlib, json, os, subprocess, sys
repo = ${JSON.stringify(h.repo)}
args = sys.argv[1:]
def git(*a, input_bytes=None, env=None):
    return subprocess.run(["git", "-C", repo, *a], input=input_bytes, capture_output=True, env=env)
def fail(code, message):
    print(json.dumps({"ok": False, "meta": {"schema_version": "1", "verification": "PERFORMED"}, "data": {"overall": "REFUSED"}, "errors": [{"code": code, "message": message, "remediation": "Rebuild the change on current origin/main and obtain approval; nothing was published."}]}))
    sys.exit(1)
if not args or args[0] != "land":
    sys.exit(2)
candidate = args[args.index("--exact-parent") + 1]
git("fetch", "-q", "origin", "+refs/heads/main:refs/remotes/origin/main")
tip = git("rev-parse", "--verify", "refs/remotes/origin/main").stdout.decode().strip()
parent = git("rev-parse", "--verify", candidate + "^").stdout.decode().strip()
if "--queue" not in args:
    pushed = git("push", "-q", "origin", candidate + ":refs/heads/main")
    if pushed.returncode != 0:
        fail("LAND_PUBLICATION_REFUSED", pushed.stderr.decode())
    print(json.dumps({"data": {"pushed_sha": candidate}}))
    sys.exit(0)
approved = args[args.index("--approved-diff") + 1]
plain = git("diff", parent, candidate, "--").stdout
if os.environ.get("TEST_QUEUE_CHANGED_PATCH") == "1":
    plain = plain + b"\\nchanged\\n"
reviewed = hashlib.sha256(plain).hexdigest()
if reviewed != approved:
    fail("LAND_QUEUE_DIFF_CHANGED", f"The reviewed patch of {candidate[:12]} hashes to {reviewed}, not the approved {approved}")
if tip != parent:
    names = git("diff", "--name-only", parent, candidate, "--").stdout.decode().split()
    inherited = []
    def tree_blob(rev, path):
        r = git("ls-tree", rev, "--", ":(literal)" + path)
        if r.returncode != 0:
            return None
        line = r.stdout.decode().strip()
        if not line:
            return (False, None)
        fields = line.split("\\t")[0].split(" ")
        return (True, fields[2] if len(fields) >= 3 else None)
    for path in names:
        at_parent, at_tip = tree_blob(parent, path), tree_blob(tip, path)
        if at_parent is None or at_tip is None or at_parent[1] != at_tip[1]:
            inherited.append(path)
    if inherited:
        fail("LAND_QUEUE_INHERITED_TRUNK_CHANGE", f"origin/main changed {', '.join(inherited)} since {parent[:12]}, so publishing {candidate[:12]} would carry trunk content for a reviewed path")
    merged = git("merge-tree", "--write-tree", "--name-only", "--no-messages", f"--merge-base={parent}", tip, candidate)
    lines = [line for line in merged.stdout.decode().splitlines() if line.strip()]
    if merged.returncode == 1:
        fail("LAND_EXACT_PARENT_REBASE_CONFLICT", f"{candidate[:12]} conflicts with {tip[:12]}: {', '.join(lines[1:])}")
    if merged.returncode != 0 or not lines:
        fail("LAND_EXACT_PARENT_REBASE_REFUSED", merged.stderr.decode())
    tree = lines[0].strip()
    meta = git("show", "-s", "--format=%an%x1f%ae%x1f%aD%x1f%cn%x1f%ce%x1f%B", candidate).stdout.decode()
    parts = meta.split("\\x1f")
    message = "\\x1f".join(parts[5:]).rstrip("\\n")
    genv = {**os.environ, "GIT_AUTHOR_NAME": parts[0], "GIT_AUTHOR_EMAIL": parts[1], "GIT_AUTHOR_DATE": parts[2], "GIT_COMMITTER_NAME": parts[3], "GIT_COMMITTER_EMAIL": parts[4]}
    made = git("commit-tree", tree, "-p", tip, "-F", "-", input_bytes=message.encode(), env=genv)
    if made.returncode != 0:
        fail("LAND_EXACT_PARENT_REBASE_REFUSED", made.stderr.decode())
    succ = made.stdout.decode().strip()
    # Fake land publication stub: the candidate was judged by pr open's real gate; this simulated land push bypasses fixture hooks.
    pushed = git("push", "--no-verify", "-q", "origin", succ + ":refs/heads/main")
    if pushed.returncode != 0:
        fail("LAND_PUBLICATION_REFUSED", pushed.stderr.decode())
    git("update-ref", "refs/remotes/origin/main", succ)
    git("update-ref", "refs/heads/verify-landed", succ)
else:
    succ = candidate
    # Fake land publication stub: the candidate was judged by pr open's real gate; this simulated land push bypasses fixture hooks.
    pushed = git("push", "--no-verify", "-q", "origin", succ + ":refs/heads/main")
    if pushed.returncode != 0:
        fail("LAND_PUBLICATION_REFUSED", pushed.stderr.decode())
reviewed_full = hashlib.sha256(git("diff", "--full-index", "--binary", parent, candidate, "--").stdout).hexdigest()
published_full = hashlib.sha256(git("diff", "--full-index", "--binary", tip, succ, "--").stdout).hexdigest()
pid = git("patch-id", "--verbatim", input_bytes=git("diff", "--full-index", "--binary", parent, candidate, "--").stdout).stdout.decode().split()
patch_id = pid[0] if pid and 40 <= len(pid[0]) <= 64 and all(c in "0123456789abcdef" for c in pid[0].lower()) else hashlib.sha1(reviewed_full.encode()).hexdigest()
data = {"overall": "PUSHED", "pushed_sha": succ, "candidate_sha": succ}
if tip != parent:
    data["exact_parent_rebase"] = {"attempts": 1, "root_candidate": candidate, "candidate": succ, "base": tip, "range_diff": "IDENTICAL", "commits": 1, "reviewed_diff_sha256": reviewed_full, "published_diff_sha256": published_full, "patch_id": patch_id, "reviewed_patch_id": patch_id, "published_patch_id": patch_id}
    data["exact_parent_receipt"] = {"old_sha": candidate, "new_sha": succ, "patch_id": patch_id, "inherited_trunk_paths": [], "gate": {"verdict": "PASS", "reused": False, "ran_on_successor": True}, "reviewed_diff_sha256": reviewed_full, "published_diff_sha256": published_full, "approval_carried": True}
print(json.dumps({"ok": True, "meta": {"schema_version": "1", "verification": "PERFORMED"}, "data": data}))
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

/**
 * PRHOOKGATE1 fixture provisioning (ompkit-y6j5k.2.2): `pr open` refuses a push no trusted
 * pre-push chain judges. Install the exact kit pre-push chain in the fixture hooks path and in a
 * same-origin canonical clone, so the PR push is judged by the real gate (the fake builder commit
 * carries [test], and fake land/peer publication pushes use --no-verify because they are stubs
 * already simulating land). The gate's refusal itself stays pinned by tests/cli/pr-hookgate.test.ts.
 */
function provisionTrustedPush(h: Harness, remote: string): void {
	// The harness pins core.hooksPath at an empty dir so no operator hook ever judges a fixture
	// commit. The gate's probe (`git rev-parse --git-path hooks`) honors that override, so without
	// more every fixture repo looks hookless. Point the override at a stub hooks dir instead: the
	// hermetic intent is unchanged (a stub that always passes judges every fixture git call), and
	// the gate finds the member bytes it requires wherever it resolves hooks.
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

test("PRCIWAIT1 + LANDQUEUE1: a first unavailable PR CI read is retried and the reviewed patch lands through the queue", async () => {
	const f = await fixtureQueued({ firstUnavailable: true, moveMain: "disjoint" });
	const started = Date.now();
	const out = await f.run();
	expect(out.data.state, JSON.stringify(out.data)).toBe("CLOSED");
	const ledger = f.ledger();
	const candidate = ledger.shas.candidate;
	expect(candidate).not.toBeNull();
	expect(ledger.prCi).toMatchObject({ pr: 73, url: PR_URL, state: "green", sha: candidate });
	expect(ledger.shas.landed).not.toBe(candidate);
	expect(f.main()).toBe(ledger.shas.landed);
	expect(ledger.roles.verifier.outcome).toBe("PASS");
	const land = f.h.calls("kit").find((line) => line.startsWith("omp-kit land "));
	expect(land).toContain("--queue");
	const approved = /--approved-diff ([0-9a-f]{64})/.exec(land ?? "")?.[1];
	expect(approved).toBe(createHash("sha256").update(rawGit(f.h, f.h.repo, "diff", `${String(candidate)}^`, String(candidate), "--")).digest("hex"));
	expect(approved).not.toBe(ledger.shas.diff);
	expect(ledger.landReparent).toMatchObject({ old_sha: candidate, new_sha: ledger.shas.landed });
	expect(ledger.events.some((line) => line.includes("settled inside the 20s wait"))).toBe(true);
	expect(Date.now() - started).toBeGreaterThanOrEqual(180);
	expect(f.h.calls("kit").filter((line) => line.startsWith("omp-kit pr open "))).toHaveLength(1);
	expect(f.h.calls("omp").filter((line) => line.includes("--agent-name TestSeat-reviewer-"))).toHaveLength(1);
});

test("PRCIWAIT1: an unavailable read that becomes pending waits inside the deadline and defers as pr-ci-pending", async () => {
	const f = await fixtureQueued({ firstUnavailable: true, moveMain: "disjoint", pendingReads: 1000000 });
	f.h.env.PIPELINE_PR_CI_WAIT_S = "1";
	const started = Date.now();
	const pending = await f.run();
	expect(pending.data.state, JSON.stringify(pending.data)).toBe("DEFERRED:pr-ci-pending");
	expect(Date.now() - started).toBeGreaterThanOrEqual(900);
	expect(f.main()).not.toBe(f.h.parent);
	const waiting = f.ledger();
	expect(waiting.prCi).toMatchObject({ pr: 73, state: "pending", sha: waiting.shas.candidate });
	expect(f.h.calls("kit").filter((line) => line.startsWith("omp-kit land "))).toHaveLength(0);
	f.h.env.TEST_PR_PENDING_READS = "0";
	const completed = await f.run("resume");
	expect(completed.data.state, JSON.stringify(completed.data)).toBe("CLOSED");
	expect(f.main()).toBe(f.ledger().shas.landed);
	expect(f.h.calls("kit").filter((line) => line.startsWith("omp-kit pr open "))).toHaveLength(1);
});

test("LANDQUEUE1: --approved-diff hashes the raw git diff bytes, not a decoded string", async () => {
	const h = await makeHarness({ files: { ".github/workflows/ci.yml": "name: ci\non: [pull_request]\njobs: {}\n" } });
	const remote = join(h.dir, "origin.git");
	git(h, h.repo, "init", "--bare", "-b", "main", remote);
	git(h, h.repo, "remote", "add", "origin", remote);
	git(h, h.repo, "push", "-q", "origin", "HEAD:refs/heads/main");
	writeFileSync(join(h.repo, "bytes.dat"), Buffer.from([0xff, 0xfe, 0x80, 0x81, 0x0a, 0x68, 0x65, 0x6c, 0x6c, 0x6f, 0x0a]));
	git(h, h.repo, "add", "--", "bytes.dat");
	git(h, h.repo, "commit", "-qm", "candidate [test]");
	const candidate = git(h, h.repo, "rev-parse", "HEAD");
	const peer = join(h.dir, "peer");
	git(h, h.dir, "clone", "-q", remote, peer);
	writeFileSync(join(peer, "moved.txt"), "peer advance\n");
	git(h, peer, "add", "--", "moved.txt");
	git(h, peer, "-c", "user.name=peer", "-c", "user.email=peer@example.invalid", "commit", "-qm", "peer advance [test]");
	git(h, peer, "push", "-q", "origin", "HEAD:refs/heads/main");
	const raw = rawGit(h, h.repo, "diff", `${candidate}^`, candidate, "--");
	const expected = createHash("sha256").update(raw).digest("hex");
	expect(createHash("sha256").update(new TextDecoder().decode(raw)).digest("hex")).not.toBe(expected);
	const route = await queueRouteFor(h.parent, candidate, h.repo, 30, async (cwd, args) => {
		const result = runFixture(["git", ...args], { cwd, env: h.env, floor_s: 60 });
		return { rc: result.rc, stdout: new TextDecoder().decode(result.stdout) };
	});
	expect(route?.approvedDiff).toBe(expected);
});

test("planted: an inherited trunk change refuses with LAND_QUEUE_INHERITED_TRUNK_CHANGE and publishes nothing", async () => {
	const f = await fixtureQueued({ moveMain: "reviewed" });
	const out = await f.run();
	expect(out.data.state, JSON.stringify(out.data)).toBe("BLOCKED:land-queue-inherited-trunk-change");
	expect(String(out.data.detail)).toContain("LAND_QUEUE_INHERITED_TRUNK_CHANGE");
	const ledger = f.ledger();
	expect(ledger.shas.landed).toBeNull();
	expect(ledger.shas.candidate).not.toBe(f.main());
	expect(f.h.calls("kit").some((line) => line.startsWith("omp-kit land ") && line.includes("--queue"))).toBe(true);
});

test("planted: a changed reviewed patch refuses with LAND_QUEUE_DIFF_CHANGED and publishes nothing", async () => {
	const f = await fixtureQueued({ moveMain: "disjoint", changedPatch: true });
	const out = await f.run();
	expect(out.data.state, JSON.stringify(out.data)).toBe("BLOCKED:land-queue-diff-changed");
	expect(String(out.data.detail)).toContain("LAND_QUEUE_DIFF_CHANGED");
	const ledger = f.ledger();
	expect(ledger.shas.landed).toBeNull();
	expect(f.main()).not.toBe(ledger.shas.candidate);
});

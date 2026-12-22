/**
 * When origin/main moves after review and before the pull request opens, the PR
 * is opened for a byte-identical re-parented commit whose parent is the new tip.
 * A conflicting move, or a clean re-parent whose diff digest changes, refuses
 * BLOCKED:parent-moved with both digests and pushes nothing.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { fixtureDeadlineS, runFixture } from "../cli/fixture-process.ts";
import { makeHarness, type Harness } from "./harness.ts";

const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as typeof PipelineExports;

setDefaultTimeout(fixtureDeadlineS(180) * 1000);

const BEAD = "kit-popen";
const PR_URL = "https://github.com/example/fixture/pull/73";

function git(h: Harness, cwd: string, ...args: string[]): string {
	const result = runFixture(["git", ...args], { cwd, env: h.env, floor_s: 60 });
	expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
	return new TextDecoder().decode(result.stdout).trim();
}

async function prFixture(move?: Record<string, string>) {
	const h = await makeHarness({
		files: { ".github/workflows/ci.yml": "name: ci\non: [pull_request]\njobs: {}\n" },
	});
	const remote = join(h.dir, "origin.git");
	mkdirSync(remote, { recursive: true });
	git(h, remote, "init", "--bare", "-q", "-b", "main");
	git(h, h.repo, "remote", "add", "origin", remote);
	git(h, h.repo, "push", "-q", "origin", "HEAD:refs/heads/main");
	h.env.KIT_TEST_LAND_EXACT = "1";
	h.env.TEST_PR_CI = "pass";
	const state = join(h.dir, "pull-request.json");
	const gh = join(h.bin, "gh");
	h.env.OMP_KIT_GH = gh;
	writeFileSync(gh, `#!/usr/bin/env python3
import json, os, pathlib, sys
args = sys.argv[1:]
state = pathlib.Path(${JSON.stringify(state)})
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
	const prCli = join(h.dir, "pr-open-shim.ts");
	writeFileSync(prCli, `import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
const run = (args: string[]): string => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
try {
	const head = run(["rev-parse", "HEAD"]).trim();
	const main = run(["ls-remote", "origin", "refs/heads/main"]).split(/\\s+/)[0] ?? "";
	if (main === "") { console.error("WIP_BASE_UNAVAILABLE"); process.exit(1); }
	let ancestor = false;
	try { run(["merge-base", "--is-ancestor", main, head]); ancestor = true; } catch {}
	if (!ancestor) { console.error("pre-push-gate: WIP_BASE_NOT_ANCESTOR: the candidate diverged from destination main; rebase before opening this branch"); process.exit(1); }
	const digest = createHash("sha256").update(run(["diff", "--full-index", "--binary", main, head, "--"])).digest("hex");
	const index = process.argv.indexOf("--slug");
	const slug = index > 0 ? process.argv[index + 1] ?? "bead" : "bead";
	const branch = "wip/testseat/" + slug;
	run(["push", "-q", "origin", "HEAD:refs/heads/" + branch]);
	const url = process.env["PR_SHIM_URL"] as string;
	writeFileSync(process.env["PR_STATE_FILE"] as string, JSON.stringify({ number: 73, url, headRefOid: head, baseRefName: "main", headRefName: branch }));
	process.stdout.write(JSON.stringify({ data: { sha: head, digest, pr: { number: 73, url } } }));
} catch (error) {
	console.error(String(error));
	process.exit(1);
}
`, { mode: 0o755 });
	// Deterministic git identity: clones below carry no local user config, and
	// remote hosts may have no global identity at all.
	h.env.GIT_AUTHOR_NAME = "TestSeat";
	h.env.GIT_AUTHOR_EMAIL = "testseat@example.invalid";
	h.env.GIT_COMMITTER_NAME = "TestSeat";
	h.env.GIT_COMMITTER_EMAIL = "testseat@example.invalid";
	h.env.PIPELINE_TEST_PR_CLI = prCli;
	h.env.PR_STATE_FILE = state;
	h.env.PR_SHIM_URL = PR_URL;
	let newTip: string | null = null;
	if (move !== undefined) {
		const clone = join(h.dir, "moved-main");
		git(h, h.dir, "clone", "-q", remote, clone);
		for (const [name, text] of Object.entries(move)) {
			mkdirSync(dirname(join(clone, name)), { recursive: true });
			writeFileSync(join(clone, name), text);
		}
		git(h, clone, "add", "-A");
		git(h, clone, "commit", "-q", "-m", "main moved");
		newTip = git(h, clone, "rev-parse", "HEAD");
		const flag = join(h.dir, "moved-main.flag");
		const real = join(h.bin, "omp");
		renameSync(real, join(h.bin, "omp.base"));
		writeFileSync(real, `#!/bin/sh
label=""; prev=""
for a in "$@"; do if [ "$prev" = "--agent-name" ]; then label="$a"; fi; prev="$a"; done
"${join(h.bin, "omp.base")}" "$@"; rc=$?
case "$label" in *reviewer*) if [ ! -f "${flag}" ]; then touch "${flag}"; git -C "${clone}" push -q origin HEAD:refs/heads/main || exit 9; fi;; esac
exit $rc
`, { mode: 0o755 });
		chmodSync(real, 0o755);
	}
	h.mkBead(BEAD);
	return { h, remote, state, newTip, ledger: (): PipelineLedger => JSON.parse(readFileSync(join(h.resultDir, `${BEAD}.json`), "utf8")) as PipelineLedger };
}

async function runPipeline(h: Harness, bead: string, sub: "run" | "resume" = "run"): Promise<{ code: number; data: Record<string, unknown> }> {
	const saved = new Map<string, string | undefined>();
	const ambient = Object.fromEntries(["PIPELINE_OMP", "PIPELINE_KIT", "PIPELINE_BR", "PIPELINE_VB", "PIPELINE_OVNFS", "PIPELINE_GIT", "OMP_KIT_BOARD_CLI"].map((key) => [key, ""]));
	for (const [key, value] of Object.entries({ ...h.env, ...ambient })) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	try {
		const flags: Record<string, string | true> = { "--bead": bead, "--result-dir": h.resultDir, "--board-channel": "testchan" };
		if (sub === "run") Object.assign(flags, { "--repo": h.repo, "--parent": h.parent });
		const out = await mod.pipelineCommand(h.request(sub, flags));
		return { code: out.code, data: out.data as Record<string, unknown> };
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

function remoteWipRefs(h: Harness, remote: string): string[] {
	return git(h, remote, "for-each-ref", "--format=%(refname)", "refs/heads/wip").split("\n").filter((line) => line !== "");
}

test("main moved after review: pr-open re-parents the reviewed change onto the new tip and pushes the pull-request commit", async () => {
	const f = await prFixture({ "other.txt": "main moved elsewhere\n" });
	expect(f.newTip).not.toBeNull();
	const out = await runPipeline(f.h, BEAD);
	expect(out.data.state, JSON.stringify(out.data)).toBe("CLOSED");
	const ledger = f.ledger();
	const pr = JSON.parse(readFileSync(f.state, "utf8")) as { headRefOid: string; headRefName: string; url: string };
	expect(pr.url).toBe(PR_URL);
	expect(pr.headRefOid).toBe(ledger.shas.candidate);
	expect(ledger.shas.landed).toBe(pr.headRefOid);
	expect(ledger.parent).toBe(f.newTip as string);
	expect(git(f.h, f.h.repo, "rev-parse", `${pr.headRefOid}^`)).toBe(f.newTip as string);
	expect(remoteWipRefs(f.h, f.remote)).toEqual([`refs/heads/${pr.headRefName}`]);
	expect(git(f.h, f.remote, "rev-parse", `refs/heads/${pr.headRefName}`)).toBe(pr.headRefOid);
	expect(ledger.prCi).toMatchObject({ pr: 73, state: "green", sha: pr.headRefOid });
	expect(ledger.reparents).toHaveLength(1);
	const record = ledger.reparents[0];
	expect(record).toMatchObject({ outcome: "reparented", reason: null, fromParent: f.h.parent, toParent: f.newTip, toCandidate: pr.headRefOid, diffSha: ledger.shas.diff });
	expect(record?.fromCandidate).not.toBe(record?.toCandidate);
	expect(f.h.calls("kit").filter((line) => line.startsWith("omp-kit pr open "))).toHaveLength(1);
});

test("a conflicting moved main refuses BLOCKED:parent-moved with both digests and pushes nothing", async () => {
	const f = await prFixture({ "work.txt": "one\nmain wrote here first\n" });
	const out = await runPipeline(f.h, BEAD);
	expect(out.data.state).toBe("BLOCKED:parent-moved");
	const detail = String(out.data.detail);
	expect(detail).toContain("conflicts");
	const digests = detail.match(/[0-9a-f]{64}/g) ?? [];
	expect(digests.length).toBe(2);
	expect(digests[0]).toBe(f.ledger().shas.diff as string);
	expect(digests[1]).not.toBe(digests[0]);
	expect(f.ledger().shas.landed).toBeNull();
	expect(existsSync(f.state)).toBe(false);
	expect(remoteWipRefs(f.h, f.remote)).toEqual([]);
	expect(f.h.calls("kit").filter((line) => line.startsWith("omp-kit pr open "))).toHaveLength(0);
});

test("a clean re-parent that changes the reviewed bytes refuses BLOCKED:parent-moved with both digests and pushes nothing", async () => {
	const f = await prFixture({ "work.txt": "zero\none\n" });
	const out = await runPipeline(f.h, BEAD);
	expect(out.data.state).toBe("BLOCKED:parent-moved");
	const detail = String(out.data.detail);
	const digests = detail.match(/[0-9a-f]{64}/g) ?? [];
	expect(digests.length).toBe(2);
	expect(digests[0]).toBe(f.ledger().shas.diff as string);
	expect(digests[1]).not.toBe(digests[0]);
	expect(detail).toContain("re-parenting changes the reviewed diff");
	expect(f.ledger().shas.landed).toBeNull();
	expect(existsSync(f.state)).toBe(false);
	expect(remoteWipRefs(f.h, f.remote)).toEqual([]);
	expect(f.h.calls("kit").filter((line) => line.startsWith("omp-kit pr open "))).toHaveLength(0);
});

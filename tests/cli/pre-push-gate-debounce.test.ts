import { afterAll, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { reapVerdictFixtureWorkers } from "./release-verdict-fixture.ts";

// AFFECTED-SCAN: scripts/release-verdict-start.py
const root = resolve(import.meta.dir, "../..");
const scratch = ownedTmp("post-push-debounce").path;
const verdictRepos = new Set<string>();
afterAll(async () => {
	await reapVerdictFixtureWorkers(verdictRepos);
	cleanupAllOwnedTmp();
});
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
async function fixture(name: string) {
	const work = join(scratch, name), repo = join(work, "repo"), origin = join(work, "origin.git");
	mkdirSync(join(repo, "scripts"), { recursive: true });
	verdictRepos.add(repo);
	const bin = join(work, "bin");
	mkdirSync(bin);
	// This checks the scheduler with a bounded stub verdict, not host resource admission.
	// LOADSEAT1's load-doctor fixture separately exercises the real heavy command.
	writeFileSync(join(bin, "omp-kit"), '#!/bin/sh\n[ "$1" = heavy ] || exit 2\nwhile [ "$#" -gt 0 ] && [ "$1" != "--" ]; do shift; done\n[ "$#" -gt 1 ] || exit 2\nshift\nexec "$@"\n', { mode: 0o700 });
	const env: Record<string, string | undefined> = { ...process.env, GIT_CEILING_DIRECTORIES: work,
		PATH: `${bin}:${process.env.PATH ?? ""}`, OMP_KIT_RELEASE_VERDICT_QUIET_S: "1", PRE_PUSH_FULL_SUITE: "release" };
	delete env.OMP_KIT_RELEASE_VERDICT;
	for (const key of Object.keys(env)) if (key.startsWith("GIT_") && key !== "GIT_CEILING_DIRECTORIES") delete env[key];
	async function git(...args: string[]) {
		const r = await runFixtureAsync(["git", ...args], { cwd: repo, env, floor_s: 30 });
		expect(r.rc, text(r.stdout) + text(r.stderr)).toBe(0);
		return text(r.stdout).trim();
	}
	for (const file of ["pre-push-gate.sh", "release-verdict-start.py", "kitlib_run.py", "kitlib_lock.py", "pysafe.py"]) copyFileSync(join(root, "scripts", file), join(repo, "scripts", file));
	writeFileSync(join(repo, "scripts/release-verdict.sh"), `#!/bin/sh
state=$(git rev-parse --absolute-git-dir)
if [ "$1" = --stored-trees ]; then exit 0; fi
if [ "\${4:-}" = --readback ]; then
  if [ -f "$state/verdict.$2" ]; then printf '{"result":"PASS"}\\n'; else printf 'null\\n'; fi
  exit 0
fi
printf "%s\\n" "$*" >>"$state/started"
touch "$state/verdict.$2"
`);
	await git("init", "-q", "--template=", "-b", "main");
	await git("config", "user.email", "fixture@example.invalid");
	await git("config", "user.name", "fixture");
	await git("add", "."); await git("commit", "-qm", "base [test]");
	const base = await git("rev-parse", "HEAD");
	await git("init", "--bare", "-q", "--template=", origin);
	await git("remote", "add", "origin", origin); await git("push", "-q", "origin", "main");
	writeFileSync(join(repo, "candidate"), "candidate\n"); await git("add", "candidate"); await git("commit", "-qm", "candidate [test]");
	const sha = await git("rev-parse", "HEAD"), tree = await git("rev-parse", "HEAD^{tree}");
	// Seed the adapter's existing exact commit-gate parity result, not a full-suite verdict.
	// This makes a real git push reach the post-push boundary without unrelated checker fixtures.
	const message = await runFixtureAsync(["git", "hash-object", "--stdin"], { cwd: repo, env, stdin: "candidate [test]\n", floor_s: 10 });
	const gate = await git("hash-object", "scripts/pre-push-gate.sh");
	const keyResult = await runFixtureAsync(["git", "hash-object", "--stdin"], { cwd: repo, env,
		stdin: `commit-gate-v1\n${tree}\n${base}\n${base}\n${text(message.stdout).trim()}\n${gate}\n`, floor_s: 10 });
	expect(message.rc).toBe(0); expect(keyResult.rc).toBe(0);
	const state = join(repo, ".git/omp-kit"); mkdirSync(join(state, "commit-gate-pass"), { recursive: true });
	writeFileSync(join(state, "commit-gate-pass", text(keyResult.stdout).trim()), "PASS\n");
	mkdirSync(join(repo, ".git/hooks"));
	writeFileSync(join(repo, ".git/hooks/pre-push"), '#!/bin/sh\nexec sh "$(git rev-parse --show-toplevel)/scripts/pre-push-gate.sh" "$@"\n');
	chmodSync(join(repo, ".git/hooks/pre-push"), 0o755);
	const log = join(state, "release-verdict.log"), started = join(repo, ".git/started");
	async function push() { return git("push", "-q", "origin", "main"); }
	// The child is a separate OS process; await its log condition, not a guessed completion delay.
	async function waitFor(...needles: string[]) {
		const deadline = Date.now() + fixtureDeadlineS(15) * 1000;
		while (!(existsSync(log) && needles.some(needle => readFileSync(log, "utf8").includes(needle)))) {
			if (Date.now() > deadline) throw new Error(`missing ${needles.join(" or ")}: ${existsSync(log) ? readFileSync(log, "utf8") : "no log"}`);
			await Bun.sleep(20);
		}
	}
	return { repo, origin, sha, env, git, push, waitFor, log, started };
}

test("a real pre-push wake qualifies the pushed commit after publication", async () => {
	const f = await fixture("unchanged");
	await f.push(); await f.waitFor("reconciliation finished");
	expect(readFileSync(f.started, "utf8").trim()).toBe(`--commit ${f.sha} --no-fetch`);
	expect(readFileSync(f.log, "utf8")).toContain(`publication wait 1s for ${f.sha}`);
}, fixtureDeadlineS(60) * 1000);

test("main moving between transport and fetch preserves each published request", async () => {
	const f = await fixture("moved");
	await f.git("commit", "-q", "--allow-empty", "-m", "newer [test]");
	const newer = await f.git("rev-parse", "HEAD");
	await f.git("--git-dir", f.origin, "fetch", "-q", f.repo, newer);
	await f.git("push", "-q", "origin", `${f.sha}:refs/heads/main`);
	await f.git("--git-dir", f.origin, "update-ref", "refs/heads/main", newer);
	await f.waitFor("reconciliation finished");
	// BATCHQUAL1: the moved tip is the only request that runs a suite, and it covers the older published one, so
	// the batch costs one run and no request is lost.
	expect(readFileSync(f.started, "utf8").trim().split("\n")).toEqual([`--commit ${newer} --no-fetch`]);
	expect(readFileSync(f.log, "utf8")).toContain(`covered by ${newer}: ${f.sha}`);
}, fixtureDeadlineS(60) * 1000);

test("OMP_KIT_RELEASE_VERDICT=0 leaves no child or qualification log", async () => {
	const f = await fixture("optout"); f.env.OMP_KIT_RELEASE_VERDICT = "0";
	await f.push();
	expect(existsSync(f.log)).toBe(false); expect(existsSync(f.started)).toBe(false);
}, fixtureDeadlineS(60) * 1000);

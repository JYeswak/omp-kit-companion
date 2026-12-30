import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const root = ownedTmp("runner-policy-ovnfs-land-test");
afterAll(() => root.cleanup());
let sequence = 0;

function command(cwd: string, argv: string[], env: Record<string, string>) {
	const p = runFixture(argv, { cwd, env, floor_s: 90 });
	const stdout = Buffer.from(p.stdout).toString(), stderr = Buffer.from(p.stderr).toString();
	if (p.rc !== 0 || p.truncated) throw new Error(`${argv.join(" ")} -> ${p.rc}\n${stdout}\n${stderr}`);
	return stdout.trim();
}

function fixture() {
	const dir = join(root.path, String(sequence++));
	mkdirSync(dir);
	const home = join(dir, "home");
	mkdirSync(home);
	const env: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env)) if (!k.startsWith("GIT_") && v !== undefined) env[k] = v;
	Object.assign(env, { HOME: home, XDG_CONFIG_HOME: home, XDG_STATE_HOME: home, XDG_CACHE_HOME: home, TMPDIR: root.path });
	const git = (cwd: string, ...args: string[]) => command(cwd, ["git", "--literal-pathspecs", ...args], env);
	const repo = join(dir, "main"), remote = join(dir, "origin.git");
	mkdirSync(repo);
	git(dir, "init", "--bare", "--initial-branch=main", remote);
	git(repo, "init", "--initial-branch=main");
	git(repo, "config", "user.name", "Runner policy fixture");
	git(repo, "config", "user.email", "fixture@example.invalid");
	writeFileSync(join(repo, "a.txt"), "base\n");
	git(repo, "add", "--", "a.txt");
	git(repo, "commit", "-m", "base [test]");
	git(repo, "remote", "add", "origin", remote);
	git(repo, "push", "origin", "main");
	const base = git(repo, "rev-parse", "HEAD");
	const checkout = join(dir, "worker");
	git(repo, "worktree", "add", "-b", `builder-${sequence++}`, checkout, base);
	function commit(path: string, content: string, message: string) {
		mkdirSync(dirname(join(checkout, path)), { recursive: true });
		writeFileSync(join(checkout, path), content);
		git(checkout, "add", "--", path);
		git(checkout, "commit", "-m", message);
	}
	function remoteHead() {
		return git(dir, "--git-dir", remote, "rev-parse", "refs/heads/main");
	}
	return { dir, env, git, repo, remote, base, checkout, commit, remoteHead };
}

async function loadLanding() {
	const modulePath = process.env.RUNNER_POLICY_GATE ?? resolve(import.meta.dir, "../../src/ovnfs-land.ts");
	return await import(modulePath) as typeof import("../../src/ovnfs-land.ts");
}

test("ovnfs-land refuses a commit whose workflow diff adds a billed runner and leaves origin unchanged", async () => {
	const f = fixture();
	f.commit(".github/workflows/ci.yml", "name: CI\non: [push]\njobs:\n  build:\n    runs-on: linux_4_core\n    steps:\n      - run: echo ok\n", "ci: larger runner [test]\n\nBead: fixture-1");
	const { landCheckout } = await loadLanding();
	const result = await landCheckout({ repo: f.repo, checkout: f.checkout, base: f.base });
	expect(result.overall).toBe("REFUSED");
	expect(result.reason).toBe("RUNNER_LABEL_NOT_STANDARD");
	expect(result.published).toBe(false);
	expect(result.text).toContain("larger runner");
	expect(f.remoteHead()).toBe(f.base);
}, fixtureDeadlineS(90) * 1000);

test("ovnfs-land still publishes a workflow change that uses a standard Linux runner", async () => {
	const f = fixture();
	f.commit(".github/workflows/ci.yml", "name: CI\non: [push]\njobs:\n  build:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: echo ok\n", "ci: standard runner [test]\n\nBead: fixture-2");
	const { landCheckout } = await loadLanding();
	const result = await landCheckout({ repo: f.repo, checkout: f.checkout, base: f.base });
	expect(result.overall).toBe("PUSHED");
	expect(result.published).toBe(true);
	expect(f.remoteHead()).toBe(result.commit);
}, fixtureDeadlineS(90) * 1000);

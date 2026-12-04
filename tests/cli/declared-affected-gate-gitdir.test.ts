// declared-affected-gate-gitdir.test.ts — AFFECTEDGITDIR1 (ompkit-hz43j): git itself exports GIT_DIR
// to every hook, so the affected gate must judge a push whose GIT_DIR names the git dir of the
// repository under judgment, and must still refuse a GIT_DIR (or GIT_WORK_TREE) that points anywhere
// else. The gate script is the one named by AFFECTED_GATE_SCRIPT (default
// scripts/declared-affected-gate.py), so a planted run can point at the parent commit's script.
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";

const root = resolve(import.meta.dir, "../..");
const gate = resolve(root, process.env.AFFECTED_GATE_SCRIPT ?? "scripts/declared-affected-gate.py");

const text = (bytes: Uint8Array | string): string => Buffer.from(bytes as Uint8Array).toString("utf8");

const baseEnv = (base: string): Record<string, string> => {
	const env: Record<string, string> = { ...(process.env as Record<string, string>) };
	// A test run inside a git hook inherits repository variables; they would redirect every fixture git call.
	for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) delete env[name];
	return { ...env, GIT_CEILING_DIRECTORIES: base, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", TMPDIR: base };
};

function git(repo: string, args: string[], scratch: string, env: Record<string, string>): string {
	const result = runFixture(["git", "-C", repo, ...args], { cwd: scratch, env });
	expect(result.rc).toBe(0);
	return text(result.stdout).trim();
}

// A repo with a committed affected-tests declaration and a second commit that changes only a doc, so
// a judged push over that range prints DOCS_ONLY. `separate` puts the git dir outside the work tree,
// as an ovnfs checkout does.
function fixtureRepo(scratch: string, name: string, env: Record<string, string>, separate: boolean): { repo: string; gitDir: string; base: string; tip: string } {
	const repo = join(scratch, name);
	mkdirSync(join(repo, ".omp-kit"), { recursive: true });
	writeFileSync(join(repo, ".omp-kit/affected-tests.json"), JSON.stringify({ version: 1, rules: [{ prefix: "scripts/cc/", tests: ["scripts/cc/cc_selftest.py"] }], sibling_selftests: true }));
	writeFileSync(join(repo, "README.md"), "seed\n");
	const initArgs = separate ? ["--separate-git-dir", join(scratch, `${name}.gitdir`)] : [];
	expect(runFixture(["git", "init", "-q", "-b", "main", ...initArgs, repo], { cwd: scratch, env }).rc).toBe(0);
	git(repo, ["config", "user.email", "t@example.invalid"], scratch, env);
	git(repo, ["config", "user.name", "t"], scratch, env);
	git(repo, ["add", "-A"], scratch, env);
	git(repo, ["commit", "-q", "-m", "seed"], scratch, env);
	const base = git(repo, ["rev-parse", "HEAD"], scratch, env);
	writeFileSync(join(repo, "README.md"), "docs change\n");
	git(repo, ["commit", "-q", "-am", "docs only"], scratch, env);
	return {
		repo,
		gitDir: git(repo, ["rev-parse", "--absolute-git-dir"], scratch, env),
		base,
		tip: git(repo, ["rev-parse", "HEAD"], scratch, env),
	};
}

// The pre-push protocol line git feeds the hook for pushing base..tip.
const pushLine = (repo: { base: string; tip: string }): string => `refs/heads/main ${repo.tip} refs/heads/main ${repo.base}\n`;

test("AFFECTEDGITDIR1 the gate judges a push whose GIT_DIR is the repo's own git dir and refuses any other", async () => {
	const scratch = ownedTmp("declared-gate-gitdir", { bead: "ompkit-hz43j" });
	try {
		const env = baseEnv(scratch.path);
		const own = fixtureRepo(scratch.path, "own", env, true);
		const other = fixtureRepo(scratch.path, "other", env, false);
		const run = (repo: string, extra: Record<string, string>) =>
			runFixtureAsync(["python3", "-B", gate, "--repo", repo], { cwd: repo, env: { ...env, ...extra }, stdin: pushLine(own), floor_s: 120 });

		// Control: no GIT_DIR at all is judged.
		const plain = await run(own.repo, {});
		expect(plain.rc).toBe(0);
		expect(text(plain.stdout)).toContain("DOCS_ONLY");

		// What git exports to a hook: the repo's own (here, out-of-tree) git dir is judged, not refused.
		const exported = await run(own.repo, { GIT_DIR: own.gitDir });
		expect(text(exported.stderr)).not.toContain("caller authority");
		expect(exported.rc).toBe(0);
		expect(text(exported.stdout)).toContain("DOCS_ONLY");

		// A relative GIT_DIR resolves against the hook's cwd (the work tree root).
		const relativeRepo = fixtureRepo(scratch.path, "relative", env, false);
		const relative = await runFixtureAsync(["python3", "-B", gate, "--repo", relativeRepo.repo], {
			cwd: relativeRepo.repo, env: { ...env, GIT_DIR: ".git" }, stdin: pushLine(relativeRepo), floor_s: 120,
		});
		expect(relative.rc).toBe(0);

		// A GIT_DIR that points at another repository is still refused, naming GIT_DIR.
		const foreign = await run(own.repo, { GIT_DIR: other.gitDir });
		expect(foreign.rc).toBe(1);
		expect(text(foreign.stderr)).toContain("GIT_DIR");

		// GIT_WORK_TREE keeps its refusal: gate authority is unchanged.
		const worktree = await run(own.repo, { GIT_WORK_TREE: other.repo });
		expect(worktree.rc).toBe(1);
		expect(text(worktree.stderr)).toContain("GIT_WORK_TREE");
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(240) * 1000);

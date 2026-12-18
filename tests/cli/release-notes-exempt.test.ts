import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runFixture } from "./fixture-process.ts";
import type { RunResult } from "../../src/kitlib/run.ts";
import { collectHistory } from "../../scripts/release-notes.ts";

const repo = resolve(import.meta.dir, "../..");
const scratch = join(repo, "var", "agent-tmp");
const workspace = join(scratch, `release-notes-exempt.${process.pid}`);
const fixture = join(workspace, "repo");

function text(bytes: Uint8Array): string {
	return new TextDecoder().decode(bytes);
}

function gitRun(args: string[], env?: Record<string, string | undefined>, deadline = 30): RunResult {
	return runFixture(["git", ...args], { cwd: fixture, env, floor_s: deadline });
}

function git(...args: string[]): string {
	const result = gitRun(args);
	if (result.rc !== 0) throw new Error(`git ${args.join(" ")} failed (${result.rc}):\n${text(result.stdout)}${text(result.stderr)}`);
	return text(result.stdout).trim();
}

function treeWithFiles(parent: string, files: Record<string, string>): string {
	const index = join(workspace, `index.${Math.random().toString(36).slice(2)}`);
	const env = { ...process.env, GIT_INDEX_FILE: index };
	const run = (...args: string[]) => {
		const result = gitRun(args, env);
		if (result.rc !== 0) throw new Error(`git ${args.join(" ")} failed:\n${text(result.stderr)}`);
	};
	run("read-tree", parent);
	for (const [path, content] of Object.entries(files)) {
		const file = join(workspace, `blob.${Math.random().toString(36).slice(2)}`);
		writeFileSync(file, content);
		const hash = text(gitRun(["hash-object", "-w", file]).stdout).trim();
		run("update-index", "--add", "--cacheinfo", `100644,${hash},${path}`);
	}
	const result = gitRun(["write-tree"], env);
	rmSync(index, { force: true });
	if (result.rc !== 0) throw new Error(`git write-tree failed:\n${text(result.stderr)}`);
	return text(result.stdout).trim();
}

function commitTree(tree: string, parents: string[], message: string, extra: string[] = []): string {
	const args = ["commit-tree", tree];
	for (const parent of parents) args.push("-p", parent);
	args.push("-m", message);
	for (const line of extra) args.push("-m", line);
	return git(...args);
}

function release(...args: string[]): { exitCode: number | null; output: string } {
	const result = runFixture(["sh", join(repo, "scripts", "release-notes.sh"), ...args], {
		cwd: fixture, env: { ...process.env, TMPDIR: scratch }, floor_s: 120,
	});
	return { exitCode: result.rc, output: `${text(result.stdout)}${text(result.stderr)}` };
}

beforeAll(() => {
	mkdirSync(scratch, { recursive: true });
	mkdirSync(workspace);
	writeFileSync(join(workspace, ".owner"), `pid=${process.pid}\nlabel=release-notes-exempt\nrepo=${repo}\ncreated=${new Date().toISOString()}\n`);
	mkdirSync(fixture);
	git("init", "--initial-branch=main");
	git("config", "user.name", "Release Notes Exempt Fixture");
	git("config", "user.email", "release-notes-exempt@example.invalid");
	git("config", "commit.gpgsign", "false");
	writeFileSync(join(fixture, "CHANGELOG.md"), `# Changelog

## [Unreleased]

## [0.2.2] - 2026-10-02

- Existing published note. (PR #50)
`);
	git("add", "CHANGELOG.md");
	git("commit", "-m", "release v0.2.2 [test]", "-m", "[no-changelog] fixture baseline");
	git("tag", "v0.2.2");
});

afterAll(() => {
	if (existsSync(workspace)) rmSync(workspace, { recursive: true, force: true });
});

test("a merged PR that changes only tests or docs needs no release note", () => {
	const base = git("rev-parse", "v0.2.2");
	const docsTree = treeWithFiles(base, {
		"tests/fixture-only.test.ts": "// merged test-only change without a release note\n",
		"docs/fixture-notes.md": "- A docs-only change that names no pull request.\n",
	});
	const docsPr = commitTree(docsTree, [base], "Test-only change without release note [test]");
	const docsMerge = commitTree(docsTree, [base, docsPr], "Merge pull request #59 from fixture/pr-59 [test]");
	git("update-ref", "refs/heads/main", docsMerge);
	const exempt = release("check", "--base-tag", "v0.2.2", "--head", "HEAD");
	expect(exempt.exitCode, exempt.output).toBe(0);
});

test("a merged PR that changes only changelog.d keeps the conservative rule", () => {
	const base = git("rev-parse", "v0.2.2");
	const notesTree = treeWithFiles(base, { "changelog.d/fixture-other.md": "- A fragment that names no pull request.\n" });
	const notesPr = commitTree(notesTree, [base], "Note-only change without its pull request named [test]");
	const notesMerge = commitTree(notesTree, [base, notesPr], "Merge pull request #57 from fixture/pr-57 [test]");
	git("update-ref", "refs/heads/main", notesMerge);
	const missing = release("check", "--base-tag", "v0.2.2", "--head", "HEAD");
	expect(missing.exitCode).toBe(1);
	expect(missing.output).toContain("merged PR #57 has no changelog.d fragment or tagged line in CHANGELOG.md ## [Unreleased]");
});

test("a merged PR that ships a source path still needs a release note (planted)", () => {
	const base = git("rev-parse", "v0.2.2");
	const shipTree = treeWithFiles(base, { "src/fixture-change.ts": "merged change without a release note\n" });
	const shipPr = commitTree(shipTree, [base], "Change without release note [test]");
	const shipMerge = commitTree(shipTree, [base, shipPr], "Merge pull request #58 from fixture/pr-58 [test]");
	git("update-ref", "refs/heads/main", shipMerge);
	const missing = release("check", "--base-tag", "v0.2.2", "--head", "HEAD");
	expect(missing.exitCode).toBe(1);
	expect(missing.output).toContain("merged PR #58 has no changelog.d fragment or tagged line in CHANGELOG.md ## [Unreleased]");
});

test("a squash-merged [ompkit-<slug>] PR is covered by its slug fragment (NOTESQUASHTITLE1)", async () => {
	const base = git("rev-parse", "v0.2.2");
	const tree = treeWithFiles(base, {
		"src/fixture-visual.mjs": "// shipped change with a slug-named fragment\n",
		"changelog.d/llvhy.5.md": "### Fixed\n\n- The fixture ships without naming a pull request.\n",
	});
	const squash = commitTree(tree, [base], "[ompkit-llvhy.5] site visual render: instrument items (#1011)", []);
	git("update-ref", "refs/heads/main", squash);
	const history = await collectHistory((args) => git(...args), (args) => git(...args), (args) => {
		try { git(...args); return true; } catch { return false; }
	}, base, squash, "v0.2.2", "fixture", async () => "[ompkit-llvhy.5] site visual render: instrument items");
	const row = history.directCommits.find((entry) => "bead" in entry && entry.bead === "ompkit-llvhy.5");
	expect(row, JSON.stringify(history.directCommits)).toMatchObject({ bead: "ompkit-llvhy.5", fragment: { path: "changelog.d/llvhy.5.md" } });
});

test("a squash-merged commit whose subject slug has no fragment still refuses (planted)", async () => {
	const base = git("rev-parse", "v0.2.2");
	// The hosted PR title (llvhy.5) covers the merge loop through changelog.d/llvhy.5.md, but the
	// squash commit's own subject names other.9 and there is no fragment for that slug: the new
	// direct-commit lookup must refuse rather than fall through to any other fragment.
	const tree = treeWithFiles(base, {
		"src/fixture-visual.mjs": "// shipped change with a slug mismatch\n",
		"changelog.d/llvhy.5.md": "### Fixed\n\n- The fixture ships without naming a pull request.\n",
	});
	const squash = commitTree(tree, [base], "[ompkit-other.9] site visual render: instrument items (#1011)", []);
	git("update-ref", "refs/heads/main", squash);
	await expect(collectHistory((args) => git(...args), (args) => git(...args), (args) => {
		try { git(...args); return true; } catch { return false; }
	}, base, squash, "v0.2.2", "fixture", async () => "[ompkit-llvhy.5] site visual render: instrument items"))
		.rejects.toThrow(/must have one Bead/);
});

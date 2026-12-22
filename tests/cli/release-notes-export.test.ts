import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { collectHistory, loadMergeHistory } from "../../scripts/release-notes.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

function runGit(cwd: string, ...args: string[]) {
	const result = runFixture(["git", "-C", cwd, ...args], { cwd, floor_s: 10 });
	if (result.rc !== 0) throw new Error(`git ${args.join(" ")} failed (${result.rc}):\n${new TextDecoder().decode(result.stdout)}${new TextDecoder().decode(result.stderr)}`);
	return new TextDecoder().decode(result.stdout).trim();
}

const repo = resolve(import.meta.dir, "../..");
const scratch = join(repo, "var", "agent-tmp");
const workspace = join(scratch, `release-notes-export.${process.pid}`);
const fixture = join(workspace, "repo");
let base = "";
let head = "";
let mergeOk = "";
let mergeBad = "";
let fragmentPath = "changelog.d/dtykh.md";

afterAll(() => {
	if (existsSync(workspace)) rmSync(workspace, { recursive: true, force: true });
});

function git(...args: string[]) { return runGit(fixture, ...args); }
function commitTree(tree: string, parents: string[], subject: string): string {
	const args = ["commit-tree", tree];
	for (const parent of parents) args.push("-p", parent);
	args.push("-m", subject);
	return git(...args);
}
function treeWithFiles(parent: string, files: Record<string, string>): string {
	const envIndex = join(workspace, `index.${Math.random().toString(36).slice(2)}`);
	// Use a fresh GIT_INDEX_FILE via spawn with env.
	const doIt = (args: string[]) => {
		const result = runFixture(["git", "-C", fixture, ...args], { cwd: fixture, floor_s: 10, env: { GIT_INDEX_FILE: envIndex } });
		if (result.rc !== 0) throw new Error(`git ${args.join(" ")} (rc=${result.rc}): ${new TextDecoder().decode(result.stdout)}${new TextDecoder().decode(result.stderr)}`);
		return new TextDecoder().decode(result.stdout).trim();
	};
	doIt(["read-tree", parent]);
	for (const [path, content] of Object.entries(files)) {
		const blobPath = join(workspace, `blob.${Math.random().toString(36).slice(2)}.tmp`);
		writeFileSync(blobPath, content);
		const blob = git("hash-object", "-w", blobPath);
		doIt(["update-index", "--add", "--cacheinfo", "100644", blob, path]);
	}
	return doIt(["write-tree"]);
}

beforeAll(() => {
	mkdirSync(scratch, { recursive: true });
	mkdirSync(workspace, { recursive: true });
	writeFileSync(join(workspace, ".owner"), `pid=${process.pid}\nlabel=release-notes-export\nrepo=${repo}\ncreated=${new Date().toISOString()}\n`);
	mkdirSync(fixture);
	git("init", "--initial-branch=main");
	git("config", "user.name", "Release Notes Export Fixture");
	git("config", "user.email", "release-notes-export@example.invalid");
	git("config", "commit.gpgsign", "false");
	const changelog = `# Changelog\n\n## [Unreleased]\n\n<!-- Add one fragment per release-note change under changelog.d/. -->\n\n## 0.2.2 - 2026-10-02\n\n- Existing published note. (PR #50)\n`;
	writeFileSync(join(fixture, "CHANGELOG.md"), changelog);
	// Plumbing only (no commit hooks): empty-tree base via hash-object + update-index.
	const emptyTree = git("hash-object", "-t", "tree", "/dev/null");
	const index = join(workspace, "base-index");
	const blob = (() => {
		const p = join(workspace, "base-blob");
		writeFileSync(p, changelog);
		return git("hash-object", "-w", p);
	})();
	{
	const result = runFixture(["git", "-C", fixture, "update-index", "--add", "--cacheinfo", "100644", blob, "CHANGELOG.md"], { cwd: fixture, floor_s: 10, env: { GIT_INDEX_FILE: index } });
	if (result.rc !== 0) throw new Error(`update-index: ${new TextDecoder().decode(result.stderr)}`);
	}
	const baseTree = (() => {
		const result = runFixture(["git", "-C", fixture, "write-tree"], { cwd: fixture, floor_s: 10, env: { GIT_INDEX_FILE: index } });
		if (result.rc !== 0) throw new Error(`write-tree: ${new TextDecoder().decode(result.stderr)}`);
		return new TextDecoder().decode(result.stdout).trim();
	})();
	base = commitTree(baseTree, [], "release v0.2.2 [test]");
	git("update-ref", "refs/tags/v0.2.2", base);

	// Merged PR #789: branch adds changelog.d/dtykh.md, no (PR #) tag, no Unreleased line.
	const prTree = treeWithFiles(base, {
		"changelog.d/dtykh.md": "- The export notes stage maps merged PRs to their fragments. (Bead: ompkit-dtykh)\n",
		"src/dtykh.ts": "export const dtykh = true;\n",
	});
	const pr = commitTree(prTree, [base], "fragment for dtykh [test]");
	mergeOk = commitTree(prTree, [base, pr], "Merge pull request #789 from fixture/dtykh [test]");

	// Merged PR #790: branch touches only src, no changelog fragment at all.
	const badTree = treeWithFiles(mergeOk, { "src/no-note.ts": "export const noNote = true;\n" });
	const badPr = commitTree(badTree, [mergeOk], "no note [test]");
	mergeBad = commitTree(badTree, [mergeOk, badPr], "Merge pull request #790 from fixture/no-note [test]");
	head = mergeBad;
	git("update-ref", "refs/heads/main", head);
}, fixtureDeadlineS(30) * 1000);

// A genuinely parent-less export: base and each merge commit are rewritten with
// zero parents over the same trees, so `git diff-tree <merge>^1 <merge>` fails
// for every merge and only carried metadata can satisfy the fallback.
function historyFromGit(): { git: (a: string[]) => string; gitRaw: (a: string[]) => string; gitOk: (a: string[]) => boolean; exportDir: string; exportBase: string; exportMergeOk: string; exportMergeBad: string } {
	const exportDir = join(workspace, "export");
	mkdirSync(exportDir, { recursive: true });
	runGit(exportDir, "init", "-q", "--initial-branch=main");
	runGit(exportDir, "config", "user.name", "Export Fixture");
	runGit(exportDir, "config", "user.email", "export@example.invalid");
	runGit(exportDir, "config", "commit.gpgsign", "false");
	// The export needs the source trees as objects; fetch them in without parents.
	runGit(exportDir, "fetch", "-q", fixture, "HEAD");
	const exportBase = runGit(exportDir, "commit-tree", runGit(fixture, "rev-parse", `${base}^{tree}`), "-m", "release v0.2.2 [test]");
	runGit(exportDir, "update-ref", "refs/tags/v0.2.2", exportBase);
	const exportMergeOk = runGit(exportDir, "commit-tree", runGit(fixture, "rev-parse", `${mergeOk}^{tree}`), "-m", "Merge pull request #789 from fixture/dtykh [test]");
	const exportMergeBad = runGit(exportDir, "commit-tree", runGit(fixture, "rev-parse", `${mergeBad}^{tree}`), "-m", "Merge pull request #790 from fixture/no-note [test]");
	runGit(exportDir, "update-ref", "refs/heads/main", exportMergeBad);
	const gitFn = (args: string[]) => runGit(exportDir, ...args);
	return { git: gitFn, gitRaw: gitFn, gitOk: (a: string[]) => runFixture(["git", "-C", exportDir, ...a], { cwd: exportDir, floor_s: 10 }).rc === 0, exportDir, exportBase, exportMergeOk, exportMergeBad };
}

test("export: merged PR with touched fragment but no tagged line completes via carried merge metadata", async () => {
	const { git, gitRaw, gitOk, exportBase, exportMergeOk } = historyFromGit();
	expect(git(["rev-list", "--parents", "-n", "1", exportMergeOk]).trim().split(" ").length).toBe(1);
	const historyFile = join(workspace, "merge-history.json");
	writeFileSync(historyFile, JSON.stringify({ merges: [
		{ merge: exportMergeOk, parents: [], changelog_paths: [fragmentPath] },
	] }) + "\n");
	const lookup = async (number: string) => number === "789" ? "[ompkit-dtykh] fix export notes" : "[ompkit-other] something";
	await expect(collectHistory(git, gitRaw, gitOk, exportBase, exportMergeOk, "v0.2.2", exportMergeOk, lookup, loadMergeHistory(historyFile)))
		.resolves.toBeDefined();
}, fixtureDeadlineS(30) * 1000);

test("export: merged PR that truly touched no fragment still refuses with the named coverage error", async () => {
	const { git, gitRaw, gitOk, exportBase, exportMergeOk, exportMergeBad } = historyFromGit();
	expect(git(["rev-list", "--parents", "-n", "1", exportMergeBad]).trim().split(" ").length).toBe(1);
	const historyFile = join(workspace, "merge-history-bad.json");
	writeFileSync(historyFile, JSON.stringify({ merges: [
		{ merge: exportMergeOk, parents: [], changelog_paths: [fragmentPath] },
		{ merge: exportMergeBad, parents: [], changelog_paths: [] },
	] }) + "\n");
	const lookup = async () => "[ompkit-dtykh] fix export notes";
	await expect(collectHistory(git, gitRaw, gitOk, exportBase, exportMergeBad, "v0.2.2", exportMergeBad, lookup, loadMergeHistory(historyFile)))
		.rejects.toThrow("merged PR #790 has no changelog.d fragment or tagged line in CHANGELOG.md ## [Unreleased]");
}, fixtureDeadlineS(30) * 1000);

test("export: malformed history file is a typed refusal, not a silent empty map", () => {
	const bad = join(workspace, "bad-history.json");
	writeFileSync(bad, "{not json");
	expect(() => loadMergeHistory(bad)).toThrow("RELEASE_NOTES_HISTORY_UNAVAILABLE");
}, fixtureDeadlineS(30) * 1000);

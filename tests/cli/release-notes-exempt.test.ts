import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runFixture } from "./fixture-process.ts";
import type { RunResult } from "../../src/kitlib/run.ts";
import type * as ReleaseNotesModule from "../../scripts/release-notes.ts";

// Runtime-selected: the planted box sets RELEASE_NOTES_MODULE to the parent commit's release-notes.ts,
// which a static import cannot express.
const { collectHistory } = (await import(process.env["RELEASE_NOTES_MODULE"] ?? "../../scripts/release-notes.ts")) as typeof ReleaseNotesModule;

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

test("a squash-merged [ompkit-<slug>] PR touching two <slug>-*.md fragments is covered (planted)", async () => {
	// Rework of NOTESQUASHTITLE1 (FoggyTower 2026-12-18 08:21Z): a PR may ship more than one
	// bead-named fragment. The strict single match refused PR #1003's shape.
	const base = git("rev-parse", "v0.2.2");
	const tree = treeWithFiles(base, {
		"src/fixture-visual.mjs": "// shipped change with two bead-named fragments\n",
		"changelog.d/llvhy.5-notes.md": "### Fixed\n\n- First bead-named fragment names no pull request.\n",
		"changelog.d/llvhy.5-extra.md": "### Changed\n\n- Second bead-named fragment names no pull request.\n",
	});
	const squash = commitTree(tree, [base], "[ompkit-llvhy.5] site visual render: two fragments (#1012)", []);
	git("update-ref", "refs/heads/main", squash);
	const history = await collectHistory((args) => git(...args), (args) => git(...args), (args) => {
		try { git(...args); return true; } catch { return false; }
	}, base, squash, "v0.2.2", "fixture", async (number, merge) => {
		expect([number, merge]).toEqual(["1012", squash]);
		return "[ompkit-llvhy.5] site visual render: two fragments";
	});
	expect(history.byPr.get("1012")?.path).toMatch(/^changelog\.d\/llvhy\.5-(notes|extra)\.md$/);
	const row = history.directCommits.find((entry) => "bead" in entry && entry.bead === "ompkit-llvhy.5");
	expect(row, JSON.stringify(history.directCommits)).toBeDefined();
	if (!row || !("fragment" in row)) throw new Error("expected a fragment-covered direct commit");
	expect(row.fragment.path).toMatch(/^changelog\.d\/llvhy\.5-(notes|extra)\.md$/);
});

test("a squash-merged [ompkit-<slug>] PR touching only another bead's fragment still refuses (planted)", async () => {
	const base = git("rev-parse", "v0.2.2");
	const tree = treeWithFiles(base, {
		"src/fixture-visual.mjs": "// shipped change with only another bead's fragment\n",
		"changelog.d/other.9.md": "### Fixed\n\n- Another bead's fragment names no pull request.\n",
	});
	const squash = commitTree(tree, [base], "[ompkit-llvhy.5] site visual render: other bead fragment (#1013)", []);
	git("update-ref", "refs/heads/main", squash);
	await expect(collectHistory((args) => git(...args), (args) => git(...args), (args) => {
		try { git(...args); return true; } catch { return false; }
	}, base, squash, "v0.2.2", "fixture", async () => "[ompkit-llvhy.5] site visual render: other bead fragment"))
		.rejects.toThrow(/merged PR #1013 has no changelog\.d fragment or tagged line/);
});

test("a bead-named fragment in the range not touched by the squash merge still refuses (planted)", async () => {
	// The merge loop accepts this merge through its tagged Unreleased line, so the refusal must
	// come from judgeDirectCommit: the llvhy.5-early fragment is in the range but the squash
	// commit itself touched no bead-named fragment, so it cannot vouch for the merge.
	const base = git("rev-parse", "v0.2.2");
	const seedTree = treeWithFiles(base, {
		"changelog.d/llvhy.5-early.md": "### Fixed\n\n- A fragment added by an earlier commit, not by this merge.\n",
	});
	const seed = commitTree(seedTree, [base], "[ompkit-llvhy.5] earlier note fragment (#1010)", []);
	const tree = treeWithFiles(seed, {
		"src/fixture-visual.mjs": "// shipped change; the merge touches no fragment\n",
		"CHANGELOG.md": "# Changelog\n\n## [Unreleased]\n\n- A tagged unreleased line names the merge. (PR #1011)\n\n## [0.2.2] - 2026-10-02\n\n- Existing published note. (PR #50)\n",
	});
	const squash = commitTree(tree, [seed], "[ompkit-llvhy.5] site visual render: no fragment touched (#1011)", []);
	git("update-ref", "refs/heads/main", squash);
	const lookup = async (number: string) => number === "1010"
		? "[ompkit-llvhy.5] earlier note fragment"
		: "[ompkit-llvhy.5] site visual render: no fragment touched";
	await expect(collectHistory((args) => git(...args), (args) => git(...args), (args) => {
		try { git(...args); return true; } catch { return false; }
	}, base, squash, "v0.2.2", "fixture", lookup))
		.rejects.toThrow(/must have one Bead/);
});

test("a squash-merged next-version PR with its own-line [no-changelog] waiver is covered (RELEASEWAIVER1)", async () => {
	const base = git("rev-parse", "v0.2.2");
	const tree = treeWithFiles(base, {
		"src/fixture-release.ts": "// release metadata change with no fragment of its own\n",
		"package.json": "{\"version\":\"0.2.3\"}\n",
	});
	const waiver = "release next-version commit; its notes are the promoted CHANGELOG section";
	const squash = commitTree(tree, [base], "chore(release): next version 0.2.3 after v0.2.2 [pending] (#1220)", [
		"NEXTVERSION1: the fixture states the next version.",
		`[no-changelog] ${waiver}`,
	]);
	git("update-ref", "refs/heads/main", squash);
	const history = await collectHistory((args) => git(...args), (args) => git(...args), (args) => {
		try { git(...args); return true; } catch { return false; }
	}, base, squash, "v0.2.2", "fixture");
	expect(history.mergedPrs).toContain("1220");
	expect(history.waivedPrs.get("1220")).toBe(waiver);
	expect(history.directCommits.some((entry) => "noChangelogReason" in entry && entry.noChangelogReason === waiver)).toBe(true);
});

test("a squash-merged PR with no waiver, an empty waiver or two waivers still refuses (planted)", async () => {
	const base = git("rev-parse", "v0.2.2");
	const tree = treeWithFiles(base, { "src/fixture-release.ts": "// release metadata without any waiver\n" });
	const cases = [
		{ pr: "1221", body: [], message: /merged PR #1221 has no changelog\.d fragment/ },
		{ pr: "1222", body: ["[no-changelog]"], message: /merged PR #1222 has no changelog\.d fragment/ },
		{ pr: "1223", body: ["[no-changelog] one reason", "[no-changelog] a second reason"], message: /merged PR #1223 has no changelog\.d fragment/ },
	];
	for (const item of cases) {
		const squash = commitTree(tree, [base], `chore(release): next version 0.2.4 after v0.2.2 (#${item.pr})`, item.body);
		git("update-ref", "refs/heads/main", squash);
		await expect(collectHistory((args) => git(...args), (args) => git(...args), (args) => {
			try { git(...args); return true; } catch { return false; }
		}, base, squash, "v0.2.2", "fixture"))
			.rejects.toThrow(item.message);
	}
});

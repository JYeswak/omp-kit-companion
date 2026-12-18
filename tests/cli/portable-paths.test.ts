import { expect, test as bunTest } from "bun:test";
import {
	chmodSync,
	copyFileSync,
	cpSync,
	existsSync,
	readdirSync,
	readFileSync,
	rmSync,
	mkdirSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { run as runProcess } from "../../src/kitlib/run.ts";
import type { RunResult } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { resolveTopologyToolPath } from "../../extensions/skill-topology-session-start.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// Repositories are case-owned; only the immutable installed hook template is shared.
const test = bunTest.concurrent;

const scratch = ownedTmp("portable-paths-test");
const repoRoot = process.env.PORTABLE_PATHS_SOURCE_ROOT ?? fileURLToPath(new URL("../../", import.meta.url));
// Fixture repos must not inherit the operator's tracker database or br shim.
const baseEnvironment = Object.fromEntries(
	Object.entries(process.env).filter(
		(entry): entry is [string, string] => entry[1] !== undefined && entry[0] !== "BEADS_DB" && entry[0] !== "BR_BIN",
	),
) as Record<string, string>;
const checkerContracts = [
	"publishability.test.sh",
	"doc-drift.test.sh",
	"derived-check.test.sh",
	"dispatch-check.test.sh",
	"br-shim.test.sh",
	"public-files.test.sh",
	"commit-msg-bead.test.sh",
	"check-pushed-beads.test.sh",
	"release-train.test.sh",
	"check-staged-br-init.test.sh",
	"full-suite-verdict-incomplete.test.sh",
	"pre-push-gate.test.sh",
];

function environment(extra: Record<string, string> = {}): Record<string, string> {
	return {
		...baseEnvironment,
		TMPDIR: scratch.path,
		GIT_CEILING_DIRECTORIES: scratch.path,
		...extra,
	};
}

function output(result: RunResult): string {
	const decoder = new TextDecoder();
	return `${decoder.decode(result.stdout)}${decoder.decode(result.stderr)}`;
}

async function command(
	argv: string[],
	cwd: string,
	options: { env?: Record<string, string>; stdin?: string } = {},
) {
	return runProcess(argv, {
		cwd,
		deadline_s: fixtureDeadlineS(120),
		env: environment(options.env),
		stdin: options.stdin,
	});
}

async function okay(argv: string[], cwd: string): Promise<void> {
	const result = await command(argv, cwd);
	if (result.rc !== 0) throw new Error(`${argv.join(" ")} failed (${result.rc})\n${output(result)}`);
}

// Profiling-only: reports each git commit's wall time including hooks; disabled in normal runs.
async function git(repo: string, ...args: string[]) {
	const result = await command(["git", "-C", repo, ...args], repo);
	if (process.env.PORTABLE_PATHS_PROFILE === "1" && args[0] === "commit") {
		const messageIndex = args.indexOf("-m");
		console.error(JSON.stringify({
			event: "portable-paths-profile",
			subject: messageIndex >= 0 ? args[messageIndex + 1] ?? "" : "(no -m)",
			elapsed_ms: Math.round(result.elapsed_s * 1000),
			rc: result.rc,
		}));
	}
	return result;
}

async function gitOkay(repo: string, ...args: string[]): Promise<void> {
	const result = await git(repo, ...args);
	if (result.rc !== 0) throw new Error(`git ${args.join(" ")} failed (${result.rc})\n${output(result)}`);
}

function baseline(counts: Record<string, number>): string {
	const sorted = Object.fromEntries(Object.entries(counts).sort(([left], [right]) => left.localeCompare(right)));
	const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
	return `${JSON.stringify({
		about: "Pre-existing portable-path findings by shipped path; this ratchet only shrinks.",
		counts: sorted,
		schema: 1,
		totals: { "portable-paths": total },
	}, null, 2)}\n`;
}

// These cases exercise portable-path admission through the installed runner, not
// unrelated commit-message, reference-transaction or pre-push members.
let portableHooks: Promise<string> | undefined;
async function installPortableHook(repo: string): Promise<void> {
	portableHooks ??= (async () => {
		const template = join(scratch.path, "hook-template");
		mkdirSync(template);
		await okay(["git", "init", "-q"], template);
		await okay(["sh", join(repoRoot, "scripts", "install-commit-msg-bead.sh"), template], template);
		const hooks = join(template, ".git", "hooks");
		const chains = join(hooks, "hooks.d");
		for (const kind of readdirSync(chains, { withFileTypes: true })) {
			if (!kind.isDirectory()) continue;
			for (const member of readdirSync(join(chains, kind.name))) {
				if (member[0]! < "0" || member[0]! > "9") continue;
				if (kind.name === "pre-commit" && member === "54-omp-kit-staged-portable-paths") continue;
				rmSync(join(chains, kind.name, member));
			}
		}
		for (const runner of ["commit-msg", "pre-push", "reference-transaction"]) {
			rmSync(join(hooks, runner), { force: true });
		}
		return hooks;
	})();
	// Copy, never symlink: the planted removal must mutate only its own member.
	cpSync(await portableHooks, join(repo, ".git", "hooks"), { recursive: true });
}

async function newPrecommitRepo(name: string, includeBaseline = true): Promise<string> {
	const repo = join(scratch.path, name);
	mkdirSync(join(repo, "scripts"), { recursive: true });
	mkdirSync(join(repo, "extensions"), { recursive: true });
	mkdirSync(join(repo, "var", "agent-tmp"), { recursive: true });
	await okay(["git", "init", "-q"], repo);
	await gitOkay(repo, "config", "user.email", "portable-paths@example.invalid");
	await gitOkay(repo, "config", "user.name", "Portable Paths Test");
	if (includeBaseline) {
		writeFileSync(
			join(repo, "scripts", "portable-paths-baseline.json"),
			baseline({ "extensions/legacy.ts": 1 }),
		);
	}
	writeFileSync(join(repo, "extensions", "legacy.ts"), 'export const legacy = "/Users/josh/old";\n');
	writeFileSync(join(repo, "extensions", "new.ts"), "export const safe = 1;\n");
	const initialPaths = ["extensions/legacy.ts", "extensions/new.ts"];
	if (includeBaseline) initialPaths.unshift("scripts/portable-paths-baseline.json");
	await gitOkay(repo, "add", "--", ...initialPaths);
	await gitOkay(repo, "commit", "-m", "[test] fixture root");
	await installPortableHook(repo);
	return repo;
}

async function newUnbornPrecommitRepo(name: string): Promise<string> {
	const repo = join(scratch.path, name);
	mkdirSync(join(repo, "extensions"), { recursive: true });
	await okay(["git", "init", "-q"], repo);
	await gitOkay(repo, "config", "user.email", "portable-paths@example.invalid");
	await gitOkay(repo, "config", "user.name", "Portable Paths Test");
	await installPortableHook(repo);
	return repo;
}

async function newPrepushRepo(name: string, includeBaseline = true): Promise<string> {
	const repo = join(scratch.path, name);
	mkdirSync(join(repo, "scripts"), { recursive: true });
	mkdirSync(join(repo, "extensions"), { recursive: true });
	mkdirSync(join(repo, "tests", "cli"), { recursive: true });
	mkdirSync(join(repo, "var", "agent-tmp"), { recursive: true });
	await okay(["git", "init", "-q"], repo);
	await gitOkay(repo, "config", "user.email", "portable-paths@example.invalid");
	await gitOkay(repo, "config", "user.name", "Portable Paths Test");
	if (includeBaseline) writeFileSync(join(repo, "scripts", "portable-paths-baseline.json"), baseline({}));
	const judging = await command(["python3", join(repoRoot, "scripts/suite-metrics.py"), "judging-files"], repoRoot);
	if (judging.rc !== 0) throw new Error(output(judging));
	const judgingFiles = new TextDecoder().decode(judging.stdout).trim().split("\n");
	for (const path of judgingFiles) {
		mkdirSync(join(repo, path, ".."), { recursive: true });
		copyFileSync(join(repoRoot, path), join(repo, path));
	}
	writeFileSync(join(repo, "scripts", "fresh-gate.sh"), "#!/bin/sh\nexit 0\n");
	writeFileSync(join(repo, "scripts", "regexploit-gate.py"), "#!/usr/bin/env python3\nimport sys\nsys.exit(0)\n");
	const baseScripts = [
		"check-portable-paths.sh",
		"portable_paths_check.py",
		"kitlib_ratchet_core.py",
		// Judge dependencies are copied through the canonical closure above.
	];
	for (const file of baseScripts) {
		const source = join(repoRoot, "scripts", file);
		if (existsSync(source)) copyFileSync(source, join(repo, "scripts", file));
	}
	if (existsSync(join(repo, "scripts", "check-portable-paths.sh"))) {
		chmodSync(join(repo, "scripts", "check-portable-paths.sh"), 0o755);
	}
	for (const name of checkerContracts) {
		writeFileSync(join(repo, "tests", "cli", name), "#!/bin/sh\nexit 0\n");
	}
	const initialPaths = [
		...judgingFiles,
		"scripts/fresh-gate.sh",
		"scripts/regexploit-gate.py",
		...baseScripts.filter(file => existsSync(join(repo, "scripts", file))).map(file => `scripts/${file}`),
		...checkerContracts.map(file => `tests/cli/${file}`),
	];
	if (includeBaseline) initialPaths.unshift("scripts/portable-paths-baseline.json");
	await gitOkay(repo, "add", "--", ...initialPaths);
	await gitOkay(repo, "commit", "-m", "[test] base gate");
	return repo;
}

async function runPrepush(repo: string, base: string, head: string, destination?: string, extraEnv: Record<string, string> = {}) {
	const ref = destination === undefined ? "refs/heads/main" : "refs/heads/wip/fixture/sample";
	const hook = process.env.PORTABLE_PATHS_PREPUSH_SCRIPT ?? join(repoRoot, "scripts", "pre-push-gate.sh");
	return command(
		["sh", hook, ...(destination === undefined ? [] : ["origin", destination])],
		repo,
		{
			stdin: `refs/heads/main ${head} ${ref} ${base}\n`,
			env: { GIT_DIR: join(repo, ".git"), GIT_WORK_TREE: repo, ...extraEnv },
		},
	);
}

function expectRefusal(result: RunResult, file: string): void {
	const transcript = output(result);
	expect(result.rc).not.toBe(0);
	expect(transcript).toContain(file);
	expect(transcript).toContain("resolve through the installed release or a documented config/env setting");
}

function skillMachinePaths(root: string, paths: string[]): string[] {
	return paths.filter(path => readFileSync(join(root, path), "utf8").includes("/Users/")).sort();
}

test("shipped skills contain no machine-specific user paths", async () => {
	// Exact-tree gate exports have an empty index; include their non-ignored sources.
	const files = await command(["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "skills"], repoRoot);
	if (files.rc !== 0) throw new Error(`skill inventory failed\n${output(files)}`);
	const paths = new TextDecoder().decode(files.stdout).split("\0").filter(Boolean);
	expect(paths).toContain("skills/omp-kit-native/SKILL.md");
	expect(skillMachinePaths(repoRoot, paths)).toEqual([]);
});

test("shipped skills portability rejects planted paths in instructions and bundled scripts", () => {
	const root = join(scratch.path, "skill-paths");
	const scripts = join(root, "example", "scripts");
	mkdirSync(scripts, { recursive: true });
	const skill = join(root, "example", "SKILL.md");
	const script = join(scripts, "helper.py");
	writeFileSync(skill, "Run /Users/josh/private/helper.py\n");
	writeFileSync(script, 'ROOT = "/Users/another/private"\n');
	const paths = ["example/SKILL.md", "example/scripts/helper.py"];
	expect(skillMachinePaths(root, paths)).toEqual(paths);
	writeFileSync(skill, 'Run `omp-kit scratch mine --json`.\n');
	writeFileSync(script, 'ROOT = os.environ["HOME"]\n');
	expect(skillMachinePaths(root, paths)).toEqual([]);
});

test("gates: baseline-less repositories admit clean changes without losing the ratchet", async () => {
	const repo = await newPrecommitRepo("precommit-baseline-less", false);
	const baseResult = await git(repo, "rev-parse", "HEAD");
	if (baseResult.rc !== 0) throw new Error(`base lookup failed\n${output(baseResult)}`);
	const base = output(baseResult).trim();

	writeFileSync(join(repo, "extensions", "added.ts"), "export const added = true;\n");
	await gitOkay(repo, "add", "--", "extensions/added.ts");
	const accepted = await git(repo, "commit", "-m", "[test] clean baseline-less change");
	if (accepted.rc !== 0) throw new Error(`baseline-less clean commit failed\n${output(accepted)}`);

	const headResult = await git(repo, "rev-parse", "HEAD");
	if (headResult.rc !== 0) throw new Error(`head lookup failed\n${output(headResult)}`);
	const head = output(headResult).trim();
	const range = await command(
		["python3", join(repoRoot, "scripts", "portable_paths_check.py"), "--repo", repo, "--base", base, "--head", head],
		repo,
	);
	if (range.rc !== 0) throw new Error(`baseline-less range check failed (${range.rc})\n${output(range)}`);

	writeFileSync(join(repo, "extensions", "bad.ts"), 'export const bad = "/Users/josh/x";\n');
	await gitOkay(repo, "add", "--", "extensions/bad.ts");
	expectRefusal(await git(repo, "commit", "-m", "[test] reject new baseline-less path"), "extensions/bad.ts:1");
}, fixtureDeadlineS(120) * 1_000);

test("gates: unborn baseline-less repositories admit safe first commits and reject machine paths", async () => {
	const cleanRepo = await newUnbornPrecommitRepo("precommit-unborn-clean");
	const emptyHead = await command(
		["python3", join(repoRoot, "scripts", "portable_paths_check.py"), "--repo", cleanRepo, "--head", "HEAD"],
		cleanRepo,
	);
	expect(emptyHead.rc).toBe(0);
	writeFileSync(join(cleanRepo, "extensions", "clean.ts"), "export const clean = true;\n");
	await gitOkay(cleanRepo, "add", "--", "extensions/clean.ts");
	const accepted = await git(cleanRepo, "commit", "-m", "[test] clean unborn baseline-less commit");
	if (accepted.rc !== 0) throw new Error(`unborn clean first commit failed\n${output(accepted)}`);

	const badRepo = await newUnbornPrecommitRepo("precommit-unborn-bad");
	writeFileSync(join(badRepo, "extensions", "bad.ts"), 'export const bad = "/Users/josh/x";\n');
	await gitOkay(badRepo, "add", "--", "extensions/bad.ts");
	const rejected = await git(badRepo, "commit", "-m", "[test] reject unborn machine path");
	expectRefusal(rejected, "extensions/bad.ts:1");
	const head = await git(badRepo, "rev-parse", "--verify", "HEAD^{commit}");
	expect(head.rc).not.toBe(0);
}, fixtureDeadlineS(120) * 1_000);
test("planted negative: removing the installed check lets the forbidden hunk through", async () => {
	const repo = await newPrecommitRepo("precommit-deleted-check");
	const hooksResult = await git(repo, "rev-parse", "--git-path", "hooks");
	if (hooksResult.rc !== 0) throw new Error(`hooks path lookup failed\n${output(hooksResult)}`);
	const hooksPath = output(hooksResult).trim();
	const hooksRoot = hooksPath.startsWith("/") ? hooksPath : join(repo, hooksPath);
	const member = join(hooksRoot, "hooks.d", "pre-commit", "54-omp-kit-staged-portable-paths");
	writeFileSync(member, "#!/bin/sh\nexit 0\n");
	chmodSync(member, 0o755);

	writeFileSync(join(repo, "extensions", "mutant.ts"), 'export const path = "/Users/josh/x";\n');
	await gitOkay(repo, "add", "--", "extensions/mutant.ts");
	const mutantCommit = await git(repo, "commit", "-m", "[test] deleted portable-path check");
	let refusalAssertionFailed = false;
	try {
		expectRefusal(mutantCommit, "extensions/mutant.ts:1");
	} catch {
		refusalAssertionFailed = true;
	}
	expect(mutantCommit.rc).toBe(0);
	expect(refusalAssertionFailed).toBe(true);
}, fixtureDeadlineS(120) * 1_000);

test("gates: pre-commit rejects shipped local paths and exempts tests", async () => {
	const repo = await newPrecommitRepo("precommit-paths-direct");
	writeFileSync(join(repo, "extensions", "foo.ts"), 'export const path = "/Users/josh/x";\n');
	await gitOkay(repo, "add", "--", "extensions/foo.ts");
	expectRefusal(await git(repo, "commit", "-m", "[test] add machine path"), "extensions/foo.ts:1");

	writeFileSync(join(repo, "extensions", "foo.ts"), "export const safe = 1;\n");
	writeFileSync(join(repo, "extensions", "foo.test.ts"), 'expect("/Users/josh/x").toBeTruthy();\n');
	await gitOkay(repo, "add", "--", "extensions/foo.ts", "extensions/foo.test.ts");
	const testControl = await git(repo, "commit", "-m", "[test] test fixture control");
	if (testControl.rc !== 0) throw new Error(`test-path control failed\n${output(testControl)}`);
}, fixtureDeadlineS(120) * 1_000);

test("gates: pre-commit rejects joined and tilde machine paths", async () => {
	const repo = await newPrecommitRepo("precommit-paths-joined-tilde");
	writeFileSync(
		join(repo, "extensions", "joined.ts"),
		'import { join } from "node:path";\nexport const path = join(home, ".claude", "skills");\n',
	);
	await gitOkay(repo, "add", "--", "extensions/joined.ts");
	expectRefusal(await git(repo, "commit", "-m", "[test] add joined machine path"), "extensions/joined.ts");
	writeFileSync(join(repo, "extensions", "joined.ts"), "export const path = \"safe\";\n");
	await gitOkay(repo, "add", "--", "extensions/joined.ts");
	const joinedControl = await git(repo, "commit", "-m", "[test] clear joined path");
	if (joinedControl.rc !== 0) throw new Error(`joined-path control failed\n${output(joinedControl)}`);

	writeFileSync(join(repo, "extensions", "tilde.ts"), 'export const path = "~/.claude/skills/tool";\n');
	await gitOkay(repo, "add", "--", "extensions/tilde.ts");
	expectRefusal(await git(repo, "commit", "-m", "[test] add tilde machine path"), "extensions/tilde.ts");
	writeFileSync(join(repo, "extensions", "tilde.ts"), "export const path = \"safe\";\n");
	await gitOkay(repo, "add", "--", "extensions/tilde.ts");
	const tildeControl = await git(repo, "commit", "-m", "[test] clear tilde path");
	if (tildeControl.rc !== 0) throw new Error(`tilde-path control failed\n${output(tildeControl)}`);
}, fixtureDeadlineS(120) * 1_000);

test("gates: pre-commit rejects escaped and nested machine paths", async () => {
	const repo = await newPrecommitRepo("precommit-paths-escaped-nested");
	writeFileSync(join(repo, "extensions", "escaped.ts"), 'export const path = join(home, "\\x2eclaude", "skills");\n');
	await gitOkay(repo, "add", "--", "extensions/escaped.ts");
	expectRefusal(await git(repo, "commit", "-m", "[test] add escaped joined path"), "extensions/escaped.ts");
	writeFileSync(join(repo, "extensions", "escaped.ts"), "export const path = \"safe\";\n");
	await gitOkay(repo, "add", "--", "extensions/escaped.ts");
	const escapedControl = await git(repo, "commit", "-m", "[test] clear escaped path");
	if (escapedControl.rc !== 0) throw new Error(`escaped-path control failed\n${output(escapedControl)}`);

	writeFileSync(join(repo, "extensions", "nested.ts"), 'export const path = join(home, join("\\x2eclaude", "skills"));\n');
	await gitOkay(repo, "add", "--", "extensions/nested.ts");
	expectRefusal(await git(repo, "commit", "-m", "[test] add nested joined path"), "extensions/nested.ts");
	writeFileSync(join(repo, "extensions", "nested.ts"), "export const path = \"safe\";\n");
	await gitOkay(repo, "add", "--", "extensions/nested.ts");
	const nestedControl = await git(repo, "commit", "-m", "[test] clear nested path");
	if (nestedControl.rc !== 0) throw new Error(`nested-path control failed\n${output(nestedControl)}`);
}, fixtureDeadlineS(120) * 1_000);

test("gates: pre-commit rejects Python and heredoc paths and keeps prefix/comment controls", async () => {
	const repo = await newPrecommitRepo("precommit-paths-python-heredoc");
	writeFileSync(
		join(repo, "scripts", "joined.py"),
		'from os.path import join\npath = join(home, "\\x2eclaude", "skills")\n',
	);
	await gitOkay(repo, "add", "--", "scripts/joined.py");
	expectRefusal(await git(repo, "commit", "-m", "[test] add escaped Python path"), "scripts/joined.py");
	writeFileSync(join(repo, "scripts", "joined.py"), "path = \"safe\"\n");
	await gitOkay(repo, "add", "--", "scripts/joined.py");
	const pythonControl = await git(repo, "commit", "-m", "[test] clear Python path");
	if (pythonControl.rc !== 0) throw new Error(`Python-path control failed\n${output(pythonControl)}`);

	writeFileSync(
		join(repo, "extensions", "prefix.ts"),
		'export const safe = ["/Users/joshua/x", "~/.claude/skills-old", join(home, ".claude", "skills-old")];\n',
	);
	writeFileSync(
		join(repo, "extensions", "comment.ts"),
		'// join(home, ".claude", "skills")\nexport const safe = join(home, ".claude", "themes");\n',
	);
	await gitOkay(repo, "add", "--", "extensions/prefix.ts", "extensions/comment.ts");
	const prefixControl = await git(repo, "commit", "-m", "[test] path-prefix and comment controls");
	if (prefixControl.rc !== 0) throw new Error(`path-prefix control failed\n${output(prefixControl)}`);

	writeFileSync(join(repo, "extensions", "heredoc.sh"), "cat <<'EOF'\n/Users/josh/x\nEOF\n");
	await gitOkay(repo, "add", "--", "extensions/heredoc.sh");
	expectRefusal(await git(repo, "commit", "-m", "[test] heredoc machine path"), "extensions/heredoc.sh:2");
}, fixtureDeadlineS(120) * 1_000);

test("allowlist ratchet permits removal of an existing occurrence", async () => {
	const repo = await newPrecommitRepo("allowlist-removal");
	writeFileSync(join(repo, "extensions", "legacy.ts"), "export const legacy = \"safe\";\n");
	await gitOkay(repo, "add", "--", "extensions/legacy.ts");
	const removed = await git(repo, "commit", "-m", "[test] remove legacy path");
	if (removed.rc !== 0) throw new Error(`allowlisted removal failed\n${output(removed)}`);
}, fixtureDeadlineS(60) * 1_000);

test("allowlist ratchet refuses a new occurrence in an allowlisted file", async () => {
	const repo = await newPrecommitRepo("allowlist-new-occurrence");
	writeFileSync(join(repo, "extensions", "legacy.ts"), 'export const legacy = "/Users/josh/new";\n');
	await gitOkay(repo, "add", "--", "extensions/legacy.ts");
	expectRefusal(await git(repo, "commit", "-m", "[test] add path to legacy file"), "extensions/legacy.ts");
}, fixtureDeadlineS(60) * 1_000);

test("allowlist ratchet permits shrinking the baseline", async () => {
	const repo = await newPrecommitRepo("allowlist-shrink");
	writeFileSync(join(repo, "extensions", "legacy.ts"), "export const legacy = \"safe\";\n");
	writeFileSync(join(repo, "scripts", "portable-paths-baseline.json"), baseline({}));
	await gitOkay(repo, "add", "--", "extensions/legacy.ts", "scripts/portable-paths-baseline.json");
	const shrunk = await git(repo, "commit", "-m", "[test] shrink path baseline");
	if (shrunk.rc !== 0) throw new Error(`allowlist shrink failed\n${output(shrunk)}`);
}, fixtureDeadlineS(60) * 1_000);

test("allowlist ratchet refuses a raised baseline entry", async () => {
	const repo = await newPrecommitRepo("allowlist-raise");
	writeFileSync(
		join(repo, "scripts", "portable-paths-baseline.json"),
		baseline({ "extensions/new.ts": 1 }),
	);
	await gitOkay(repo, "add", "--", "scripts/portable-paths-baseline.json");
	const raised = await git(repo, "commit", "-m", "[test] raise path baseline");
	expect(raised.rc).not.toBe(0);
	expect(output(raised)).toContain("scripts/portable-paths-baseline.json");
	expect(output(raised)).toContain("adds or raises allowlist entry extensions/new.ts");
}, fixtureDeadlineS(60) * 1_000);

test("gates: pre-push uses the base checker and rejects a planted range", async () => {
	const badRepo = await newPrepushRepo("prepush-paths-bad");
	const badBaseResult = await git(badRepo, "rev-parse", "HEAD");
	if (badBaseResult.rc !== 0) throw new Error(`base lookup failed\n${output(badBaseResult)}`);
	const badBase = output(badBaseResult).trim();
	writeFileSync(join(badRepo, "scripts", "check-portable-paths.sh"), "#!/bin/sh\nexit 0\n");
	writeFileSync(join(badRepo, "extensions", "foo.ts"), 'export const path = "/Users/josh/x";\n');
	await gitOkay(badRepo, "add", "--", "scripts/check-portable-paths.sh", "extensions/foo.ts");
	await gitOkay(badRepo, "commit", "-m", "[test] planted path range");
	const badHeadResult = await git(badRepo, "rev-parse", "HEAD");
	if (badHeadResult.rc !== 0) throw new Error(`head lookup failed\n${output(badHeadResult)}`);
	const badHead = output(badHeadResult).trim();
	const badPush = await runPrepush(badRepo, badBase, badHead);
	expectRefusal(badPush, "extensions/foo.ts");
	expect(output(badPush)).toContain("portable-paths-range");

	const cleanRepo = await newPrepushRepo("prepush-paths-clean");
	const cleanBaseResult = await git(cleanRepo, "rev-parse", "HEAD");
	if (cleanBaseResult.rc !== 0) throw new Error(`clean base lookup failed\n${output(cleanBaseResult)}`);
	const cleanBase = output(cleanBaseResult).trim();
	writeFileSync(join(cleanRepo, "extensions", "clean.ts"), "export const value = 1;\n");
	await gitOkay(cleanRepo, "add", "--", "extensions/clean.ts");
	await gitOkay(cleanRepo, "commit", "-m", "[test] clean range");
	const cleanHeadResult = await git(cleanRepo, "rev-parse", "HEAD");
	if (cleanHeadResult.rc !== 0) throw new Error(`clean head lookup failed\n${output(cleanHeadResult)}`);
	const cleanHead = output(cleanHeadResult).trim();
	const cleanPush = await runPrepush(cleanRepo, cleanBase, cleanHead);
	if (cleanPush.rc !== 0) throw new Error(`clean push control failed (${cleanPush.rc})\n${output(cleanPush)}`);
	expect(output(cleanPush)).toContain("GREEN portable-paths-range");
}, fixtureDeadlineS(120) * 1_000);
test("PRBRANCHBASE1: new WIP refs use destination main and its trusted portability checker", async () => {
	const repo = await newPrepushRepo("prepush-wip");
	const zero = "0".repeat(40);
	const origin = join(scratch.path, "prepush-wip-origin");
	const missing = join(scratch.path, "prepush-wip-missing");
	await okay(["git", "init", "-q", "--bare", origin], repo);
	await okay(["git", "init", "-q", "--bare", missing], repo);
	await gitOkay(repo, "remote", "add", "origin", origin);
	writeFileSync(join(repo, "extensions", "legacy.ts"), 'export const legacy = "/Users/josh/old";\n');
	writeFileSync(join(repo, "scripts", "portable-paths-baseline.json"), baseline({ "extensions/legacy.ts": 1 }));
	await gitOkay(repo, "add", "extensions/legacy.ts", "scripts/portable-paths-baseline.json");
	await gitOkay(repo, "commit", "-q", "-m", "[test] trusted grandfathered path");
	const parent = output(await git(repo, "rev-parse", "HEAD")).trim();
	await gitOkay(repo, "push", "-q", "origin", "HEAD:refs/heads/main");
	writeFileSync(join(repo, "extensions", "clean.ts"), "export const safe = true;\n");
	await gitOkay(repo, "add", "extensions/clean.ts");
	await gitOkay(repo, "commit", "-q", "-m", "[test] clean WIP change");
	const clean = output(await git(repo, "rev-parse", "HEAD")).trim();
	const control = await runPrepush(repo, zero, clean, origin);
	expect(control.rc, output(control)).toBe(0);
	expect(output(control)).toContain("GREEN portable-paths-range");

	writeFileSync(join(repo, "extensions", "unsafe.ts"), 'export const path = "/Users/josh/new";\n');
	writeFileSync(join(repo, "scripts", "check-portable-paths.sh"), "#!/bin/sh\nexit 0\n");
	await gitOkay(repo, "add", "extensions/unsafe.ts", "scripts/check-portable-paths.sh");
	await gitOkay(repo, "commit", "-q", "-m", "[test] new path and neutralized candidate checker");
	const unsafe = output(await git(repo, "rev-parse", "HEAD")).trim();
	const planted = await runPrepush(repo, zero, unsafe, origin);
	expectRefusal(planted, "extensions/unsafe.ts");
	expect(output(planted)).toContain("RED portable-paths-range");

	const unavailable = await runPrepush(repo, zero, clean, missing);
	expect(unavailable.rc).toBe(1);
	expect(output(unavailable)).toContain("WIP_BASE_UNAVAILABLE");
	await gitOkay(repo, "switch", "-q", "--detach", parent);
	writeFileSync(join(repo, "extensions", "ahead.ts"), "export const ahead = true;\n");
	await gitOkay(repo, "add", "extensions/ahead.ts");
	await gitOkay(repo, "commit", "-q", "-m", "[test] main advanced separately");
	await gitOkay(repo, "push", "-q", "origin", "HEAD:refs/heads/main");
	// WIPBEHIND1 (J-2026-12-17 decision): main moved under the candidate, which is
	// now BEHIND the tip but shares its history. A merge queue admits that and
	// retests the composed tip; the old predicate refused it, and a fleet landing
	// faster than a gate runs made that refusal permanent.
	// The fixture cannot satisfy every later gate stage, so the property under
	// test is the base predicate itself: a behind-but-clean candidate must not be
	// refused for being behind.
	const moved = await runPrepush(repo, zero, clean, origin);
	expect(output(moved)).not.toContain("WIP_BASE_NOT_ANCESTOR");

	// Planted negative: a candidate that shares NO history with the tip is real
	// divergence and must still be refused.
	const tree = output(await git(repo, "rev-parse", "HEAD^{tree}")).trim();
	const diverged = output(await git(repo, "commit-tree", tree, "-m", "[test] unrelated root")).trim();
	const refused = await runPrepush(repo, zero, diverged, origin);
	expect(refused.rc).toBe(1);
	expect(output(refused)).toContain("WIP_BASE_NOT_ANCESTOR");
}, fixtureDeadlineS(120) * 1_000);

test("PUSHBEHIND1: a behind WIP candidate is judged on merge-base while destination main supplies the trusted checkers", async () => {
	const zero = "0".repeat(40);
	const repo = await newPrepushRepo("prepush-behind-range");
	const origin = join(scratch.path, "prepush-behind-range-origin");
	await okay(["git", "init", "-q", "--bare", origin], repo);
	await gitOkay(repo, "remote", "add", "origin", origin);
	await gitOkay(repo, "push", "-q", "origin", "HEAD:refs/heads/main");
	const initial = output(await git(repo, "rev-parse", "HEAD")).trim();
	mkdirSync(join(repo, "src"), { recursive: true });
	writeFileSync(join(repo, "src", "behind-clean.ts"), "export const behind = true;\n");
	await gitOkay(repo, "add", "--", "src/behind-clean.ts");
	await gitOkay(repo, "commit", "-q", "-m", "[test] behind candidate");
	const candidate = output(await git(repo, "rev-parse", "HEAD")).trim();
	// Destination main advances with a recording fresh-gate and an unrelated file.
	await gitOkay(repo, "switch", "-q", "--detach", initial);
	mkdirSync(join(repo, "extensions"), { recursive: true });
	writeFileSync(join(repo, "scripts", "fresh-gate.sh"), "#!/bin/sh\nprintf 'TRUSTED_DESTINATION_MAIN\\n' >> \"$WIPBEHIND_LOG\"\nprintf '%s\\n' \"$@\" >> \"$WIPBEHIND_LOG\"\nexit 0\n");
	writeFileSync(join(repo, "extensions", "ahead-only.ts"), "export const ahead = true;\n");
	await gitOkay(repo, "add", "--", "scripts/fresh-gate.sh", "extensions/ahead-only.ts");
	await gitOkay(repo, "commit", "-q", "-m", "[test] destination main advances");
	const advanced = output(await git(repo, "rev-parse", "HEAD")).trim();
	await gitOkay(repo, "push", "-q", "origin", "HEAD:refs/heads/main");
	const log = join(scratch.path, "pushbehind.log");
	const result = await runPrepush(repo, zero, candidate, "origin", { WIPBEHIND_LOG: log });
	const transcript = output(result);
	expect(transcript).not.toContain("WIP_BASE_NOT_ANCESTOR");
	expect(transcript).not.toContain("FRESH-GATE: SELECTION GAP");
	expect(existsSync(log), transcript).toBe(true);
	const recorded = readFileSync(log, "utf8");
	expect(recorded).toContain("TRUSTED_DESTINATION_MAIN");
	expect(recorded).toContain(`--base\n${initial}`);
	expect(recorded).toContain("--changed-file\nsrc/behind-clean.ts");
	expect(recorded).not.toContain("extensions/ahead-only.ts");
	expect(recorded).not.toContain(`\n${advanced}\n`);
}, fixtureDeadlineS(120) * 1_000);

test("PORTPATH1a: skill-topology gate resolves from HOME and honors overrides without machine paths", async () => {
	// A synthetic HOME picks up its own gate instead of the operator's machine path.
	expect(resolveTopologyToolPath("zestgraph-skill-topology-gate", { HOME: "/synth-home" })).toBe(
		"/synth-home/.local/bin/zestgraph-skill-topology-gate",
	);
	expect(resolveTopologyToolPath("skill-topology-hook", { HOME: "/synth-home/" })).toBe(
		"/synth-home/.local/bin/skill-topology-hook",
	);
	// A configured gate path wins over HOME.
	expect(
		resolveTopologyToolPath("zestgraph-skill-topology-gate", {
			HOME: "/synth-home",
			SKILL_TOPOLOGY_GATE_PATH: "/opt/gates/zestgraph-skill-topology-gate",
		}),
	).toBe("/opt/gates/zestgraph-skill-topology-gate");
	// No HOME falls back to the bare command name so PATH resolution applies.
	expect(resolveTopologyToolPath("skill-topology-hook", {})).toBe("skill-topology-hook");
	// The shipped gate must not hardcode the operator's machine-specific home.
	const shipped = readFileSync(join(repoRoot, "extensions/skill-topology-session-start.ts"), "utf8");
	expect(shipped).not.toContain("/Users/josh/.local/bin");
});

test("gates: pre-push admits a clean range without a baseline", async () => {
	const repo = await newPrepushRepo("prepush-paths-baseline-less", false);
	const baseResult = await git(repo, "rev-parse", "HEAD");
	if (baseResult.rc !== 0) throw new Error(`base lookup failed\n${output(baseResult)}`);
	const base = output(baseResult).trim();
	writeFileSync(join(repo, "extensions", "clean.ts"), "export const value = 1;\n");
	await gitOkay(repo, "add", "--", "extensions/clean.ts");
	await gitOkay(repo, "commit", "-m", "[test] clean baseline-less range");
	const headResult = await git(repo, "rev-parse", "HEAD");
	if (headResult.rc !== 0) throw new Error(`head lookup failed\n${output(headResult)}`);
	const head = output(headResult).trim();
	const push = await runPrepush(repo, base, head);
	if (push.rc !== 0) throw new Error(`baseline-less push failed (${push.rc})\n${output(push)}`);
	expect(output(push)).toContain("GREEN portable-paths-range");
}, fixtureDeadlineS(120) * 1_000);

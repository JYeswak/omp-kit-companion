// PIPEOMPPATH1-ADJACENT (ompkit-xj94d, 2026-12-16): the pre-push scanner module is loaded from the BASE
// ARCHIVE (`PYTHONPATH="$gate_scripts/scripts" python3 -B -m regexploit-gate`), and the module resolves
// every git call against `ROOT = Path(__file__).resolve().parent.parent` — the archive, which has no .git.
// So the base commit it is asked to diff against is simply not in that tree: git answers
// `Could not access '<base>'`, the module exits 2, and the push dies before any judgment. Measured on
// candidate 1d6d346f39 with base deda1a72f4: the same candidate passed `sh scripts/fresh-gate.sh` by hand
// while `git push` failed with that error, and the fix is to hand the scanner's git the checkout that owns
// the objects while the module itself still comes from the base archive.
import { afterEach, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { run as kitRun } from "../../src/kitlib/run.ts";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";

interface Fixture {
	dir: string;
	repo: string;
	archive: string;
	base: string;
	candidate: string;
}

const gitEnv = (): Record<string, string> => {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) out[key] = value;
	return out;
};

// The operator machine carries a global commit-msg gate; fixtures pin an empty hooks path so a throwaway
// commit never depends on it (same rule the pipeline harness follows).
let hooksPath = "";
const scratch: OwnedTmp[] = [];
afterEach(() => { for (const dir of scratch.splice(0)) dir.cleanup(); });

async function git(repo: string, ...args: string[]): Promise<string> {
	const config = hooksPath === "" ? [] : ["-c", `core.hooksPath=${hooksPath}`];
	const done = await kitRun(["git", ...config, ...args], { cwd: repo, env: gitEnv(), deadline_s: fixtureDeadlineS(60) });
	if (done.rc !== 0) throw new Error(`fixture git ${args.join(" ")} exited ${String(done.rc)}: ${new TextDecoder().decode(done.stderr).slice(0, 200)}`);
	return new TextDecoder().decode(done.stdout).trim();
}

/** A repo with a base commit and a candidate that touches only a non-scanned file, plus a git-less archive holding the module. */
async function makeFixture(): Promise<Fixture> {
	const dir = ownedTmp("fresh-gate-base");
	scratch.push(dir);
	const root = dir.path;
	const repo = join(root, "repo");
	mkdirSync(repo, { recursive: true });
	hooksPath = join(root, "empty-hooks");
	mkdirSync(hooksPath, { recursive: true });
	await git(root, "init", "-b", "main", "-q", repo);
	await git(repo, "config", "user.name", "t");
	await git(repo, "config", "user.email", "t@t");
	writeFileSync(join(repo, "notes.md"), "one\n");
	await git(repo, "add", ".");
	await git(repo, "commit", "-qm", "base");
	const base = await git(repo, "rev-parse", "HEAD");
	writeFileSync(join(repo, "notes.md"), "one\ntwo\n");
	await git(repo, "add", ".");
	await git(repo, "commit", "-qm", "candidate");
	const candidate = await git(repo, "rev-parse", "HEAD");
	// The archive is what the gate hands the module: the script and its kitlib deps, and no repository.
	const archive = join(root, "archive");
	mkdirSync(join(archive, "scripts"), { recursive: true });
	const here = dirname(new URL(import.meta.url).pathname);
	const scripts = join(here, "..", "..", "scripts");
	for (const name of ["regexploit-gate.py", "pysafe.py", "kitlib_tmp.py"]) {
		copyFileSync(join(scripts, name), join(archive, "scripts", name));
	}
	return { dir: root, repo, archive, base, candidate };
}

async function scan(f: Fixture, env: Record<string, string | undefined>): Promise<{ rc: number; out: string }> {
	// Owned scratch can live inside the checkout. The exported base has no repository of its own.
	const merged: Record<string, string> = { ...gitEnv(), PYTHONPATH: join(f.archive, "scripts"), GIT_CEILING_DIRECTORIES: f.dir };
	for (const [key, value] of Object.entries(env)) {
		if (value === undefined) delete merged[key];
		else merged[key] = value;
	}
	const done = await kitRun(["python3", "-B", "-m", "regexploit-gate", "--base", f.base, "--head", f.candidate], {
		cwd: f.archive,
		env: merged,
		deadline_s: fixtureDeadlineS(60),
	});
	return { rc: done.rc ?? 1, out: new TextDecoder().decode(done.stdout) + new TextDecoder().decode(done.stderr) };
}

test("the base archive scanner cannot read the base without a repository: the parent behaviour", async () => {
	const f = await makeFixture();
	const bare = await scan(f, { GIT_DIR: undefined, GIT_WORK_TREE: undefined });
	// Planted evidence: this is the failure that refused every push candidate whose base is newer than the archive.
	expect(bare.rc).toBe(2);
	expect(bare.out).toContain("Could not access");
	// The scanner must never report a green over an unreadable range.
	expect(bare.out).not.toContain("no changed JS/TS/Python files");
});

test("handing the scanner the checkout that owns the objects resolves the base", async () => {
	const f = await makeFixture();
	const wired = await scan(f, { GIT_DIR: join(f.repo, ".git"), GIT_WORK_TREE: f.repo });
	expect(wired.rc).toBe(0);
	expect(wired.out).toContain("regexploit: no changed JS/TS/Python files");
});

test("the same wiring serves a new-branch push, which asks for --head only", async () => {
	const f = await makeFixture();
	const merged: Record<string, string> = { ...gitEnv(), PYTHONPATH: join(f.archive, "scripts"), GIT_DIR: join(f.repo, ".git"), GIT_WORK_TREE: f.repo };
	const done = await kitRun(["python3", "-B", "-m", "regexploit-gate", "--head", f.candidate], { cwd: f.archive, env: merged, deadline_s: fixtureDeadlineS(60) });
	const out = new TextDecoder().decode(done.stdout) + new TextDecoder().decode(done.stderr);
	// Without the repository the ls-tree of the candidate cannot resolve either, so this is the same defect.
	expect(done.rc ?? 1).toBe(0);
	expect(out).toContain("regexploit: no changed JS/TS/Python files");
});

test("the gate hands the scanner a repository, by either mechanism", () => {
	const here = dirname(new URL(import.meta.url).pathname);
	const gate = readFileSync(join(here, "..", "..", "scripts", "pre-push-gate.sh"), "utf8");
	const invocations = gate.split("\n").filter((line) => line.includes("-m regexploit-gate"));
	expect(invocations.length).toBeGreaterThan(0);
	for (const line of invocations) {
		// The module still loads from the base archive, so a candidate cannot weaken the checker …
		expect(line).toContain('PYTHONPATH="$gate_scripts/scripts"');
		// … and the invocation tells the scanner where the commits live: a git dir in the environment,
		// or an explicit repository argument. Either resolves the base; a bare invocation resolves nothing.
		expect(line.includes("GIT_DIR=") || line.includes("--repo")).toBe(true);
	}
});

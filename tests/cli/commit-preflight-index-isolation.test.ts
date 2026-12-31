// IDXPIN1 (ompkit-a2osb): each preflight member judges a private copy of the private index named by
// its slot (`scratch/index.<slot>`), so two members can never collide on `index.lock`, and a copy that
// cannot be made is UNJUDGED with the OSError instead of silently judging through the shared index.
//
// Control: two consecutive one-file preflights on a fresh clone report zero refusals.
// Planted: make the slot-named copy's source unreadable; every member reports UNJUDGED naming the
// OSError and never a clean judge.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const source = resolve(import.meta.dir, "../..");
const scratch = ownedTmp("commit-preflight-index-isolation");
afterAll(() => scratch.cleanup());
const home = join(scratch.path, "home");
mkdirSync(home, { recursive: true });
const env: Record<string, string | undefined> = {
	...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
	HOME: home,
	XDG_CONFIG_HOME: join(home, ".config"),
	TMPDIR: scratch.path,
	GIT_CEILING_DIRECTORIES: scratch.path,
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_TERMINAL_PROMPT: "0",
	GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@invalid",
	GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@invalid",
	OMP_KIT_GATE_EVENTS_SKIP: "1",
};
const fragment = "changelog.d/idxpin1-fixture.md";

async function sh(argv: string[], cwd: string, floor = 30) {
	const result = await runFixtureAsync(argv, { cwd, env, floor_s: floor });
	const decoder = new TextDecoder();
	return { rc: result.rc, out: decoder.decode(result.stdout) + decoder.decode(result.stderr) };
}

// A fresh clone: depth 1 keeps it small and leaves no alternates file, which is what makes it an ordinary
// clone. The candidate preflight script is copied from the checkout under test so the fixture exercises
// the source being committed, not only the parent commit's copy.
async function freshClone(name: string): Promise<{ repo: string; script: string }> {
	const repo = join(scratch.path, name);
	const clone = await sh(["git", "clone", "-q", "--depth", "1", pathToFileURL(source).href, repo], scratch.path, 120);
	expect(clone.rc, clone.out).toBe(0);
	// A PR checkout is a detached merge commit: a clone of it has neither refs/heads/main nor
	// refs/remotes/origin/main, so check-commit-gate.sh exits before judging the message. Exercise
	// the push layout (main branch plus remote main pin) on every event so PR CI catches push-only refusals.
	const branch = await sh(["git", "checkout", "-q", "-B", "main"], repo);
	expect(branch.rc, branch.out).toBe(0);
	const pin = await sh(["git", "update-ref", "refs/remotes/origin/main", "HEAD"], repo);
	expect(pin.rc, pin.out).toBe(0);
	const script = readFileSync(join(source, "scripts", "commit-preflight.py"), "utf8");
	writeFileSync(join(repo, "scripts", "commit-preflight.py"), script);
	// The advisory typecheck reads the working tree, and a fresh clone has no installed dependencies, so a
	// host `tsc` would spend its whole deadline there. The judged index still has HEAD's tree; only the
	// advisory pass is skipped.
	rmSync(join(repo, "tsconfig.json"));
	mkdirSync(dirname(join(repo, fragment)), { recursive: true });
	writeFileSync(join(repo, fragment), "### Fixed\n\n- IDXPIN1 fixture fragment.\n");
	// A hosted runner has no installed hook chain, so the fixture installs the clone's own chain
	// from the clone's scripts instead of depending on the source checkout's hooks or an ovnfs fallback.
	const installed = await sh(["sh", join(repo, "scripts", "install-commit-msg-bead.sh"), repo], repo, 120);
	expect(installed.rc, installed.out).toBe(0);
	const hooks = join(repo, ".git", "hooks");
	const chain = join(hooks, "hooks.d", "pre-commit");
	expect(existsSync(join(hooks, "pre-commit")), "fixture clone has no pre-commit runner").toBe(true);
	expect(statSync(join(hooks, "pre-commit")).mode & 0o111, "fixture clone pre-commit runner is not executable").not.toBe(0);
	expect(existsSync(chain), "fixture clone has no pre-commit chain").toBe(true);
	const stagedMembers = (await sh(["sh", "-c", `for f in "${chain}"/*-omp-kit-staged-*; do [ -x "$f" ] && printf '%s\\n' "$f"; done`], repo)).out
		.split("\n").filter(Boolean);
	expect(stagedMembers.length).toBeGreaterThanOrEqual(12);
	writeFileSync(join(scratch.path, name + ".message.txt"), "test: idxpin1 fixture [test]\n\nBead: ompkit-a2osb\n");
	return { repo, script };
}

async function preflight(repo: string, name: string) {
	return sh(["sh", join(repo, "scripts", "commit-preflight.sh"),
		"--message", join(scratch.path, name + ".message.txt"), "--files", fragment], repo, 120);
}

test("IDXPIN1 control two preflights report 16 checks with zero refusals", async () => {
	const { repo } = await freshClone("control");
	for (let run = 0; run < 2; run += 1) {
		const result = await preflight(repo, "control");
		expect(result.rc, result.out).toBe(0);
		expect(result.out).not.toContain("REFUSED");
		expect(result.out).not.toContain("UNJUDGED");
		const summary = result.out.match(/^commit-preflight: (\d+) checks, 0 refused\/unjudged/m);
		expect(summary, result.out).not.toBeNull();
		const reported = Number(summary![1]);
		const members = result.out.match(/^== /gm) ?? [];
		expect(reported).toBe(members.length);
		expect(reported).toBeGreaterThanOrEqual(16);
	}
}, fixtureDeadlineS(240) * 1000);

test("IDXPIN1 planted failed private-index copy is UNJUDGED", async () => {
	const { repo, script } = await freshClone("planted");
	const copyLine = "                    shutil.copyfile(env['GIT_INDEX_FILE'], index_copy)\n";
	expect(script.split(copyLine).length - 1, "the private-index copy line is not unique in commit-preflight.py").toBe(1);
	const mutated = script.replace(copyLine,
		"                    shutil.copyfile(str(index_copy) + '.absent', index_copy)\n");
	expect(mutated, "the planted mutation did not change commit-preflight.py").not.toBe(script);
	writeFileSync(join(repo, "scripts", "commit-preflight.py"), mutated);

	const result = await preflight(repo, "planted");
	expect(result.rc, result.out).toBe(1);
	expect(result.out).toMatch(/UNJUDGED fragments: cannot isolate the private index: \[Errno 2\][^\n]*index\.\d+\.absent/);
	expect(result.out).toMatch(/commit-preflight: \d+ checks, [1-9]\d* refused\/unjudged/);
	expect(result.out).not.toContain("0 refused/unjudged");
}, fixtureDeadlineS(240) * 1000);

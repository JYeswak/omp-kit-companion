// LANDSUCCESSTREE1 (ompkit-nytsk): an exact-parent successor publishes the reviewed tree or is refused by name.
// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CliResult, ParsedCommand } from "../../src/cli.ts";
import { COMMANDS } from "../../src/commands.ts";
import type * as LandModule from "../../src/land.ts";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { exactParentRun, exactParentSetup } from "./land-exact-parent.helpers.ts";
import { git } from "./private-index-land.helpers.ts";

// The planted replay points this at the parent implementation without switching the checkout.
const { landCommand } = (await import(process.env.LAND_SUCCESSOR_MODULE ?? "../../src/land.ts")) as typeof LandModule;

setDefaultTimeout(Math.max(240_000, Math.round(fixtureDeadlineS(120) * 1000)));

/** Run landCommand in this process from `cwd` with case-local locks and state, restoring process state afterwards. */
async function landIn(cwd: string, flags: [string, string | true][]): Promise<CliResult> {
	const before = process.cwd();
	const scope = process.env.OMP_KIT_PR_CI_SCOPE;
	const stateHome = process.env.XDG_STATE_HOME;
	const lockWait = process.env.OMP_KIT_LAND_LOCK_WAIT_MS;
	try {
		process.chdir(cwd);
		process.env.OMP_KIT_PR_CI_SCOPE = "not-applicable";
		process.env.XDG_STATE_HOME = join(cwd, ".git", "fixture-state");
		process.env.OMP_KIT_LAND_LOCK_WAIT_MS = "50";
		const command = COMMANDS.find((entry) => entry.name === "land");
		if (command === undefined) throw new Error("land is not registered");
		const request: ParsedCommand = { command, flags: new Map(flags), json: true, robot: false };
		return await landCommand(request);
	} finally {
		if (scope === undefined) delete process.env.OMP_KIT_PR_CI_SCOPE; else process.env.OMP_KIT_PR_CI_SCOPE = scope;
		if (stateHome === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = stateHome;
		if (lockWait === undefined) delete process.env.OMP_KIT_LAND_LOCK_WAIT_MS; else process.env.OMP_KIT_LAND_LOCK_WAIT_MS = lockWait;
		process.chdir(before);
	}
}

async function gitIn(dir: string, args: string[]): Promise<string> {
	const result = await run(["git", "-C", dir, ...args], {
		deadline_s: fixtureDeadlineS(10),
		env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(dir) },
	});
	if (result.rc !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return new TextDecoder().decode(result.stdout).trim();
}

async function newRepo(label: string): Promise<{ work: string; bare: string }> {
	const work = ownedTmp(`${label}-work`).path;
	const bare = ownedTmp(`${label}-origin`).path;
	await gitIn(work, ["init", "-q", "-b", "main"]);
	await gitIn(work, ["config", "user.email", "fixture@example.invalid"]);
	await gitIn(work, ["config", "user.name", "fixture"]);
	await gitIn(work, ["config", "core.hooksPath", "/dev/null"]);
	const init = await run(["git", "init", "-q", "--bare", bare], {
		deadline_s: fixtureDeadlineS(10),
		env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(bare) },
	});
	if (init.rc !== 0) throw new Error(new TextDecoder().decode(init.stderr));
	return { work, bare };
}

test("tree-mismatch-refused: a successor whose tree differs from the reviewed commit is refused by name", async () => {
	const { work, bare } = await newRepo("land-successor-mismatch");
	const lines = Array.from({ length: 12 }, (_, index) => `line${String(index + 1).padStart(2, "0")}`);
	writeFileSync(join(work, "file.txt"), `${lines.join("\n")}\n`);
	await gitIn(work, ["add", "--", "file.txt"]);
	await gitIn(work, ["commit", "-q", "-m", "feat: base [test]"]);
	const base = await gitIn(work, ["rev-parse", "HEAD"]);
	await gitIn(work, ["remote", "add", "origin", bare]);
	await gitIn(work, ["push", "-q", "origin", "main:refs/heads/main"]);
	// The reviewed commit edits line 03; the moved tip edits line 11 on the same file.
	await gitIn(work, ["switch", "-q", "-c", "reviewed"]);
	const candidateLines = [...lines];
	candidateLines[2] = "line03 candidate";
	writeFileSync(join(work, "file.txt"), `${candidateLines.join("\n")}\n`);
	await gitIn(work, ["commit", "-q", "-a", "-m", "feat: candidate [test]"]);
	const candidate = await gitIn(work, ["rev-parse", "HEAD"]);
	await gitIn(work, ["switch", "-q", "-c", "advance", base]);
	const peerLines = [...lines];
	peerLines[10] = "line11 peer";
	writeFileSync(join(work, "file.txt"), `${peerLines.join("\n")}\n`);
	await gitIn(work, ["commit", "-q", "-a", "-m", "feat: peer advance [test]"]);
	const tip = await gitIn(work, ["rev-parse", "HEAD"]);
	await gitIn(work, ["push", "-q", "origin", "HEAD:refs/heads/main"]);
	await gitIn(work, ["switch", "-q", "main"]);
	const result = await landIn(work, [["--exact-parent", candidate], ["--apply", true], ["--yes", true]]);
	expect(result.code).toBe(1);
	expect(result.errors?.[0]?.code).toBe("LAND_EXACT_PARENT_SUCCESSOR_TREE_MISMATCH");
	expect(result.errors?.[0]?.message).toContain("file.txt");
	expect(result.errors?.[0]?.message).toContain("does not publish the reviewed tree");
	const data = result.data as { exact_parent_successor_tree?: { reviewed_tree: string | null; successor_tree: string | null; mismatched_paths: string[] } };
	expect(data.exact_parent_successor_tree?.mismatched_paths).toEqual(["file.txt"]);
	expect(data.exact_parent_successor_tree?.reviewed_tree).not.toBe(data.exact_parent_successor_tree?.successor_tree);
	expect(await gitIn(bare, ["rev-parse", "refs/heads/main"])).toBe(tip);
	expect(await gitIn(work, ["for-each-ref", "--format=%(refname)", "refs/omp-kit/land-candidates"])).toBe("");
});

test("same-tree-publishes: a single-commit reviewed candidate still publishes its exact reviewed tree", () => {
	const setup = exactParentSetup();
	// A disjoint peer advance moves origin/main without touching the reviewed path.
	git(setup.work, ["switch", "-q", "-c", "peer", setup.base]);
	writeFileSync(join(setup.work, "peer.txt"), "peer work\n");
	git(setup.work, ["add", "--", "peer.txt"]);
	git(setup.work, ["commit", "-m", "independent peer commit [test]"]);
	const peer = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	git(setup.bare, ["fetch", "--no-tags", setup.work, "refs/heads/peer"]);
	git(setup.bare, ["update-ref", "refs/heads/main", peer, setup.base]);
	const result = exactParentRun(setup, setup.reviewed);
	expect(result.status, JSON.stringify(result.body)).toBe(0);
	const data = result.body.data as { overall: string; pushed_sha: string; exact_parent_rebase?: { candidate: string; base: string } };
	expect(data.overall).toBe("PUSHED");
	const published = data.pushed_sha;
	expect(published).not.toBe(setup.reviewed);
	expect(data.exact_parent_rebase).toMatchObject({ candidate: published, base: peer });
	const blob = (sha: string, path: string): string => git(setup.work, ["rev-parse", `${sha}:${path}`]).trim();
	expect(blob(published, "reviewed.txt")).toBe(blob(setup.reviewed, "reviewed.txt"));
	expect(git(setup.work, ["show", `${published}:peer.txt`]).trim()).toBe("peer work");
});

test("planted-dropped-hunk: the two-commit stack whose successor would drop the first commit hunk is refused", async () => {
	const { work, bare } = await newRepo("land-successor-stack");
	writeFileSync(join(work, "shared.txt"), "shared base\n");
	await gitIn(work, ["add", "--", "shared.txt"]);
	await gitIn(work, ["commit", "-q", "-m", "feat: base [test]"]);
	const base = await gitIn(work, ["rev-parse", "HEAD"]);
	await gitIn(work, ["remote", "add", "origin", bare]);
	await gitIn(work, ["push", "-q", "origin", "main:refs/heads/main"]);
	// The measured two-commit topology: prerequisite commit atop base, reviewed head atop it, unlanded base tip.
	writeFileSync(join(work, "prerequisite.txt"), "reviewed prerequisite\n");
	await gitIn(work, ["add", "--", "prerequisite.txt"]);
	await gitIn(work, ["commit", "-q", "-m", "feat: stack prerequisite [test]"]);
	writeFileSync(join(work, "candidate.txt"), "reviewed head\n");
	await gitIn(work, ["add", "--", "candidate.txt"]);
	await gitIn(work, ["commit", "-q", "-m", "feat: candidate head [test]"]);
	const candidate = await gitIn(work, ["rev-parse", "HEAD"]);
	const result = await landIn(work, [["--exact-parent", candidate], ["--apply", true], ["--yes", true]]);
	expect(result.code).toBe(1);
	expect(result.errors?.[0]?.code).toBe("LAND_EXACT_PARENT_STACK_REFUSED");
	expect(result.errors?.[0]?.message).toContain("prerequisite.txt");
	const data = result.data as { exact_parent_successor_tree?: { dropped_paths: string[] } };
	expect(data.exact_parent_successor_tree?.dropped_paths).toEqual(["prerequisite.txt"]);
	expect(await gitIn(bare, ["rev-parse", "refs/heads/main"])).toBe(base);
	expect(await gitIn(work, ["for-each-ref", "--format=%(refname)", "refs/omp-kit/land-candidates"])).toBe("");
});

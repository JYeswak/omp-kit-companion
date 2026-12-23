// LANDREVIEWDIFF1 (ompkit-wkv8c): `land --checkout X --bead ID --review auto` reviewer diff.
// Affected-test source dependencies: src/land.ts, src/land-review-diff.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { fixture, git, landBoardEnv } from "./private-index-land.helpers.ts";
import type { CliResult, ParsedCommand } from "../../src/cli.ts";
setDefaultTimeout(Math.max(120000, Math.round(fixtureDeadlineS(90) * 1000)));

type LandBeadRead = { ok: true; text: string; acceptance: string; author: string | null } | { ok: false; finding: string };
type LandReviewDeps = {
	checkoutDir(repo: string, name: string): string | null;
	beadText(bead: string): LandBeadRead;
	runReviewer(prompt: string): { ok: true; text: string; summary: string } | { ok: false; finding: string };
};
type LandpipeTouched = { path: string; status: string };
type LandModule = {
	LANDPIPE_EMPTY_DIFF?: string;
	landpipeTouched?: (repo: string, checkout: string, name: string) => { touched: LandpipeTouched[]; renamed: string[]; outOfTree: string[] } | null;
	landpipeDiff?: (repo: string, checkout: string, touched: LandpipeTouched[]) => string;
	landReviewAutoCommand?: (repo: string, request: ParsedCommand, deps: LandReviewDeps) => Promise<CliResult>;
};
type ReviewStub = { calls: number; prompts: string[] };

const PASS_BOX = "- [ ] [a] [build] Replay `test -f owned.txt` -> rc 0";
let checkoutNumber = 0;

// TEST SEAM: plant-parent.sh selects the parent module at runtime, so a static import cannot work.
async function loadLand(): Promise<LandModule> {
	return (await import(process.env.LAND_MODULE ?? "../../src/land.ts")) as unknown as LandModule;
}

async function withEnv(env: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void> {
	const saved = new Map<string, string | undefined>();
	for (const key of Object.keys(env)) {
		saved.set(key, process.env[key]);
		const value = env[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	try {
		await fn();
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

function checkoutOf(work: string): string {
	const co = `${work}-co-${checkoutNumber++}`;
	cpSync(work, co, { recursive: true });
	mkdirSync(join(co, "var", "agent-tmp"), { recursive: true });
	return realpathSync(co);
}

function requestFor(bead: string, message: string): ParsedCommand {
	return {
		flags: new Map([
			["--checkout", "co-review"],
			["--bead", bead],
			["--review", "auto"],
			["--message", message],
			["--apply", true],
			["--yes", true],
		]),
		json: true,
		robot: false,
	} as unknown as ParsedCommand;
}

function depsFor(co: string, bead: string, acceptance: string, stub: ReviewStub): LandReviewDeps {
	return {
		checkoutDir: () => co,
		beadText: () => ({ ok: true, text: `${bead} title\nassignee: AuthorSeat\n\nAcceptance:\n${acceptance}\n`, acceptance, author: "AuthorSeat" }),
		runReviewer: (prompt: string) => {
			stub.calls += 1;
			stub.prompts.push(prompt);
			return { ok: true, text: "Reviewer saw the change.\nVERDICT: FIX", summary: "independent test reviewer (rc 0, deadline 300s)" };
		},
	};
}

async function runReviewAuto(mod: LandModule, work: string, deps: LandReviewDeps, bead: string, message: string): Promise<CliResult> {
	const repo = realpathSync(work);
	const stateHome = join(repo, "var", "agent-tmp", "landreviewdiff-state");
	const boardState = join(stateHome, "board");
	mkdirSync(stateHome, { recursive: true, mode: 0o700 });
	mkdirSync(boardState, { recursive: true, mode: 0o700 });
	let result: CliResult | null = null;
	await withEnv({
		TMUX_PANE: "%60",
		TERN_PANE: undefined,
		HERDR_ENV: undefined,
		HERDR_PANE_ID: undefined,
		AGENT_NAME: "DarkFern",
		...landBoardEnv("landreviewdiff"),
		XDG_STATE_HOME: stateHome,
		FLEET_BOARD_RES_STATE: boardState,
	}, async () => {
		result = await mod.landReviewAutoCommand!(repo, requestFor(bead, message), deps);
	});
	return result!;
}

test("LANDREVIEWDIFF new-and-deleted: the reviewer diff includes added, deleted, binary and spaced files", async () => {
	const mod = await loadLand();
	const { work } = fixture();
	const repo = realpathSync(work);
	const co = checkoutOf(work);
	writeFileSync(join(co, "owned.txt"), "changed owned\n");
	writeFileSync(join(co, "added.txt"), "added line\n");
	writeFileSync(join(co, "bin.dat"), Buffer.from([0, 1, 2, 0, 255, 254]));
	writeFileSync(join(co, "with space.txt"), "spaced line\n");
	git(co, ["rm", "--quiet", "peer.txt"]);
	const stub: ReviewStub = { calls: 0, prompts: [] };
	const result = await runReviewAuto(mod, work, depsFor(co, "TEST", PASS_BOX, stub), "TEST", "feat: new and deleted [test]");
	expect(result.code).toBe(1);
	expect(stub.calls).toBe(1);
	const prompt = stub.prompts[0] ?? "";
	expect(prompt).toContain("Checkout diff (co-review, 5 path(s))");
	expect(prompt).toContain("-base owned");
	expect(prompt).toContain("+changed owned");
	expect(prompt).toContain("+added line");
	expect(prompt).toContain("-peer baseline");
	expect(prompt).toContain("Binary files /dev/null and");
	expect(prompt).toContain("bin.dat");
	expect(prompt).toContain("spaced line");
	expect(prompt).toContain("with space.txt");
	expect(typeof mod.landpipeTouched).toBe("function");
	expect(typeof mod.landpipeDiff).toBe("function");
	const seen = mod.landpipeTouched!(repo, co, "co-review");
	expect(seen).not.toBeNull();
	expect(seen!.touched.map((entry) => entry.path).sort()).toEqual(["added.txt", "bin.dat", "owned.txt", "peer.txt", "with space.txt"]);
	const diff = mod.landpipeDiff!(repo, co, seen!.touched);
	expect(diff).toContain("+added line");
	expect(diff).toContain("-peer baseline");
	expect(diff).toContain("Binary files /dev/null and");
	expect(diff).toContain("spaced line");
});

test("LANDREVIEWDIFF stray-review-file: the refusal file stays in the checkout but is not a touched path", async () => {
	const mod = await loadLand();
	const { work } = fixture();
	const repo = realpathSync(work);
	const co = checkoutOf(work);
	writeFileSync(join(co, "owned.txt"), "changed owned\n");
	const stub: ReviewStub = { calls: 0, prompts: [] };
	const deps = depsFor(co, "TEST", PASS_BOX, stub);
	const first = await runReviewAuto(mod, work, deps, "TEST", "feat: stray review file [test]");
	expect(first.code).toBe(1);
	expect(stub.calls).toBe(1);
	const findings = join(co, "land-review-TEST.md");
	expect(existsSync(findings)).toBe(true);
	expect(readFileSync(findings, "utf8")).toContain("Reviewer saw the change.");
	const second = await runReviewAuto(mod, work, deps, "TEST", "feat: stray review file retry [test]");
	expect(second.code).toBe(1);
	expect(stub.calls).toBe(2);
	expect(existsSync(findings)).toBe(true);
	const retryPrompt = stub.prompts[1] ?? "";
	expect(retryPrompt).toContain("Checkout diff (co-review, 1 path(s))");
	expect(retryPrompt).not.toContain("land-review-TEST.md");
	expect(retryPrompt).toContain("+changed owned");
	expect(typeof mod.landpipeTouched).toBe("function");
	expect(typeof mod.landpipeDiff).toBe("function");
	const seen = mod.landpipeTouched!(repo, co, "co-review");
	expect(seen).not.toBeNull();
	expect(seen!.touched.map((entry) => entry.path)).toEqual(["owned.txt"]);
	const diff = mod.landpipeDiff!(repo, co, seen!.touched);
	expect(diff).toContain("+changed owned");
	expect(diff).not.toContain("land-review-TEST.md");
});

test("LANDREVIEWDIFF committed-and-staged: committed and staged new and modified files reach the diff", async () => {
	const mod = await loadLand();
	const { work } = fixture();
	const repo = realpathSync(work);
	const co = checkoutOf(work);
	writeFileSync(join(co, "committed-new.txt"), "committed new line\n");
	writeFileSync(join(co, "owned.txt"), "committed modification\n");
	git(co, ["add", "committed-new.txt", "owned.txt"]);
	git(co, ["commit", "--quiet", "-m", "candidate committed [test]"]);
	writeFileSync(join(co, "staged-new.txt"), "staged new line\n");
	writeFileSync(join(co, "peer.txt"), "staged peer modification\n");
	git(co, ["add", "staged-new.txt", "peer.txt"]);
	const stub: ReviewStub = { calls: 0, prompts: [] };
	const result = await runReviewAuto(mod, work, depsFor(co, "TEST", PASS_BOX, stub), "TEST", "feat: committed and staged [test]");
	expect(result.code).toBe(1);
	expect(stub.calls).toBe(1);
	const prompt = stub.prompts[0] ?? "";
	expect(prompt).toContain("Checkout diff (co-review, 4 path(s))");
	expect(prompt).toContain("+committed new line");
	expect(prompt).toContain("+committed modification");
	expect(prompt).toContain("+staged new line");
	expect(prompt).toContain("+staged peer modification");
	expect(typeof mod.landpipeTouched).toBe("function");
	expect(typeof mod.landpipeDiff).toBe("function");
	const seen = mod.landpipeTouched!(repo, co, "co-review");
	expect(seen).not.toBeNull();
	expect(seen!.renamed).toEqual([]);
	expect(seen!.outOfTree).toEqual([]);
	expect(seen!.touched.map((entry) => entry.path).sort()).toEqual(["committed-new.txt", "owned.txt", "peer.txt", "staged-new.txt"]);
	const diff = mod.landpipeDiff!(repo, co, seen!.touched);
	expect(diff).toContain("+committed new line");
	expect(diff).toContain("-base owned");
	expect(diff).toContain("+committed modification");
	expect(diff).toContain("+staged new line");
	expect(diff).toContain("-peer baseline");
	expect(diff).toContain("+staged peer modification");
});

test("LANDREVIEWDIFF worktree-mirror: a shared-worktree edit identical to the checkout still diffs HEAD->checkout", async () => {
	const mod = await loadLand();
	expect(typeof mod.landpipeTouched).toBe("function");
	expect(typeof mod.landpipeDiff).toBe("function");
	const { work } = fixture();
	const repo = realpathSync(work);
	const co = checkoutOf(work);
	writeFileSync(join(work, "owned.txt"), "worktree mirror\n");
	writeFileSync(join(co, "owned.txt"), "worktree mirror\n");
	const seen = mod.landpipeTouched!(repo, co, "co-review");
	expect(seen).not.toBeNull();
	expect(seen!.touched.map((entry) => entry.path)).toContain("owned.txt");
	const diff = mod.landpipeDiff!(repo, co, seen!.touched);
	expect(diff).toContain("-base owned");
	expect(diff).toContain("+worktree mirror");
});

test("LANDREVIEWDIFF executable-mode: an identical executable diffs empty and edits show no mode header", async () => {
	const mod = await loadLand();
	expect(typeof mod.landpipeDiff).toBe("function");
	const { work } = fixture();
	const repo = realpathSync(work);
	writeFileSync(join(work, "run.sh"), "#!/bin/sh\necho hi\n");
	chmodSync(join(work, "run.sh"), 0o755);
	git(work, ["add", "run.sh"]);
	git(work, ["commit", "--quiet", "-m", "feat: helper script [test]"]);
	const co = checkoutOf(work);
	const noop = mod.landpipeDiff!(repo, co, [{ path: "run.sh", status: "M" }]);
	expect(noop).toBe(mod.LANDPIPE_EMPTY_DIFF);
	writeFileSync(join(co, "run.sh"), "#!/bin/sh\necho hi there\n");
	const edit = mod.landpipeDiff!(repo, co, [{ path: "run.sh", status: "M" }]);
	expect(edit).toContain("echo hi there");
	expect(edit).not.toContain("old mode");
	expect(edit).not.toContain("new mode");
});

test("LANDREVIEWDIFF absent-from-head: a new file also present in the shared worktree diffs /dev/null->checkout", async () => {
	const mod = await loadLand();
	expect(typeof mod.landpipeTouched).toBe("function");
	expect(typeof mod.landpipeDiff).toBe("function");
	const { work } = fixture();
	const repo = realpathSync(work);
	const co = checkoutOf(work);
	writeFileSync(join(work, "fresh.txt"), "stale worktree bytes\n");
	writeFileSync(join(co, "fresh.txt"), "checkout new bytes\n");
	const seen = mod.landpipeTouched!(repo, co, "co-review");
	expect(seen).not.toBeNull();
	expect(seen!.touched.map((entry) => entry.path)).toContain("fresh.txt");
	const diff = mod.landpipeDiff!(repo, co, seen!.touched);
	expect(diff).toContain("+checkout new bytes");
	expect(diff).not.toContain("stale worktree bytes");
});

test("LANDREVIEWDIFF empty-spawns-no-reviewer: an empty touched set or empty diff spawns no reviewer", async () => {
	const mod = await loadLand();
	expect(typeof mod.landReviewAutoCommand).toBe("function");
	const clean = fixture();
	const cleanStub: ReviewStub = { calls: 0, prompts: [] };
	const cleanResult = await runReviewAuto(mod, clean.work, depsFor(checkoutOf(clean.work), "TEST", PASS_BOX, cleanStub), "TEST", "feat: empty checkout [test]");
	expect(cleanResult.code).toBe(1);
	expect(cleanStub.calls).toBe(0);
	const empty = fixture();
	const co = checkoutOf(empty.work);
	writeFileSync(join(co, "owned.txt"), "staged candidate\n");
	git(co, ["add", "owned.txt"]);
	writeFileSync(join(co, "owned.txt"), "base owned\n");
	const emptyStub: ReviewStub = { calls: 0, prompts: [] };
	const emptyResult = await runReviewAuto(mod, empty.work, depsFor(co, "TEST", PASS_BOX, emptyStub), "TEST", "feat: empty diff [test]");
	expect(emptyResult.code).toBe(1);
	expect(emptyStub.calls).toBe(0);
	expect(JSON.stringify(emptyResult.data)).toContain("empty diff");
});

/** LANDTIPEVENTS1: every exact-parent outcome lands in <git-dir>/omp-kit/land-tip-events.jsonl. */
// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ParsedCommand } from "../../src/cli.ts";
import { COMMANDS } from "../../src/commands.ts";
import { landCommand } from "../../src/land.ts";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

setDefaultTimeout(Math.round(fixtureDeadlineS(60) * 1000));

/** Run landCommand from `cwd` with case-local locks and restore the process state afterwards.
 * PRBRANCH1 (J-2026-12-11-34): this fixture pushes to an isolated local bare remote that no pull request can
 * carry, so the call declares that scope the way private-index-land.helpers.ts does and restores it afterwards
 * - a process-wide seed would hide the next file in the same Bun process (guide item 70c). The seam is ignored
 * on a GitHub origin. */
async function landIn(cwd: string, flags: [string, string | true][]) {
	const before = process.cwd();
	const scope = process.env.OMP_KIT_PR_CI_SCOPE;
	const stateHome = process.env.XDG_STATE_HOME;
	try {
		process.chdir(cwd);
		process.env.OMP_KIT_PR_CI_SCOPE = "not-applicable";
		process.env.XDG_STATE_HOME = join(cwd, ".git", "fixture-state");
		const command = COMMANDS.find((entry) => entry.name === "land");
		if (command === undefined) throw new Error("land is not registered");
		const request: ParsedCommand = { command, flags: new Map(flags), json: true, robot: false };
		return await landCommand(request);
	} finally {
		if (scope === undefined) delete process.env.OMP_KIT_PR_CI_SCOPE;
		else process.env.OMP_KIT_PR_CI_SCOPE = scope;
		if (stateHome === undefined) delete process.env.XDG_STATE_HOME;
		else process.env.XDG_STATE_HOME = stateHome;
		process.chdir(before);
	}
}

/** A repo whose local candidate B is parented on A while origin/main is C, and C rewrites the file B adds: the
 * reviewed commit cannot be the tip's child, and it cannot be re-parented either, so the attempt is terminal. */
async function notTipRepo(): Promise<{ work: string; base: string; candidate: string }> {
	const work = ownedTmp("land-tip-not-tip").path;
	const git = async (args: string[]): Promise<string> => {
		const result = await run(["git", "-C", work, ...args], { deadline_s: fixtureDeadlineS(10) });
		if (result.rc !== 0) throw new Error(new TextDecoder().decode(result.stderr));
		return new TextDecoder().decode(result.stdout).trim();
	};
	await git(["init", "-q", "-b", "main"]);
	await git(["config", "user.email", "fixture@example.invalid"]);
	await git(["config", "user.name", "fixture"]);
	writeFileSync(join(work, "a.txt"), "a\n");
	await git(["add", "--", "a.txt"]);
	await git(["commit", "-q", "-m", "feat: base [test]"]);
	const a = await git(["rev-parse", "HEAD"]);
	writeFileSync(join(work, "b.txt"), "b candidate\n");
	await git(["add", "--", "b.txt"]);
	await git(["commit", "-q", "-m", "feat: candidate [test]"]);
	const candidate = await git(["rev-parse", "HEAD"]);
	const bare = ownedTmp("land-tip-origin").path;
	const init = await run(["git", "init", "-q", "--bare", bare], { deadline_s: fixtureDeadlineS(10) });
	if (init.rc !== 0) throw new Error(new TextDecoder().decode(init.stderr));
	await git(["remote", "add", "origin", bare]);
	await git(["switch", "-q", "-c", "other", a]);
	writeFileSync(join(work, "b.txt"), "b peer\n");
	await git(["add", "--", "b.txt"]);
	await git(["commit", "-q", "-m", "feat: tip moved [test]"]);
	const base = await git(["rev-parse", "HEAD"]);
	await git(["push", "-q", "origin", "HEAD:refs/heads/main"]);
	await git(["switch", "-q", "main"]);
	return { work, base, candidate };
}

test("planted: a moved tip writes its NOT_TIP row before the rebase refuses on the conflict", async () => {
	const setup = await notTipRepo();
	const result = await landIn(setup.work, [["--exact-parent", setup.candidate], ["--apply", true], ["--yes", true]]);
	expect(result.errors?.[0]?.code).toBe("LAND_EXACT_PARENT_REBASE_CONFLICT");
	const ledger = join(setup.work, ".git", "omp-kit", "land-tip-events.jsonl");
	expect(existsSync(ledger)).toBe(true);
	const rows = readFileSync(ledger, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
	expect(rows.length).toBe(1);
	expect(rows[0]?.event).toBe("NOT_TIP");
	expect(rows[0]?.candidate).toBe(setup.candidate);
	expect(rows[0]?.base).toBe(setup.base);
	expect(typeof rows[0]?.elapsed_ms).toBe("number");
	expect(typeof rows[0]?.at).toBe("string");
});

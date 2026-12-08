/**
 * A review-ready candidate ends its commit message with the Bead trailer as
 * the final line: a signoff (or any text) after the trailer, even inside the
 * closing paragraph, goes back to the builder before any reviewer spawns. The
 * builder packet states the message "ends with the trailer line"; the
 * pre-review gate enforces exactly that.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runFixture } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

const BEAD = "ompkit-review-ready-y1acg";

type Repo = { path: string; env: Record<string, string>; git: (...args: string[]) => string };

/** A throwaway repo whose hooks path is empty so the operator's commit hooks never touch fixture commits. */
function gitRepo(): Repo {
	const dir = ownedTmp("review-ready-unit").path;
	const hooks = join(dir, "empty-hooks");
	mkdirSync(hooks, { recursive: true });
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	Object.assign(env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: hooks });
	const path = join(dir, "repo");
	mkdirSync(path, { recursive: true });
	const git = (...args: string[]): string => {
		const done = runFixture(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: path, env });
		if (done.rc !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(done.stderr)}`);
		return new TextDecoder().decode(done.stdout).trim();
	};
	git("init", "-q");
	return { path, env, git };
}

/** The parent commit already holds changelog.d/y1acg.md; `setup` makes the candidate commit on it. */
async function problemFor(setup: (repo: Repo) => void): Promise<string | null> {
	const repo = gitRepo();
	mkdirSync(join(repo.path, "changelog.d"), { recursive: true });
	writeFileSync(join(repo.path, "changelog.d/y1acg.md"), "- old note\n");
	writeFileSync(join(repo.path, "base.txt"), "base\n");
	repo.git("add", "-A");
	repo.git("commit", "-q", "-m", "parent");
	const parent = repo.git("rev-parse", "HEAD");
	setup(repo);
	const candidate = repo.git("rev-parse", "HEAD");
	const ledger = { bead: BEAD, repo: repo.path, parent, shas: { candidate }, checkouts: [{ role: "builder", path: repo.path }] } as unknown as PipelineLedger;
	return mod.commitFormatProblem(ledger, repo.env, 30);
}

function shippedChange(repo: Repo, message: string[], fragment: string | null): void {
	mkdirSync(join(repo.path, "src"), { recursive: true });
	writeFileSync(join(repo.path, "src/feat.ts"), "export const x = 1;\n");
	if (fragment !== null) writeFileSync(join(repo.path, "changelog.d/y1acg.md"), fragment);
	repo.git("add", "-A");
	repo.git("commit", "-q", ...message.flatMap((paragraph) => ["-m", paragraph]));
}

test("a signoff after the trailer in the closing paragraph goes back to the builder", async () => {
	const problem = await problemFor((repo) => shippedChange(repo, ["fix [test]", `Bead: ${BEAD}\nSigned-off-by: T <t@t>`], "- new note\n"));
	expect(problem).toContain(`trailer line "Bead: ${BEAD}"`);
});

test("a trailer on the final line passes", async () => {
	expect(await problemFor((repo) => shippedChange(repo, ["fix [test]", `Bead: ${BEAD}`], "- new note\n"))).toBeNull();
});

test("a trailer buried in a middle paragraph is refused", async () => {
	const problem = await problemFor((repo) => shippedChange(repo, ["fix [test]", `Bead: ${BEAD}`, "trailing paragraph"], "- new note\n"));
	expect(problem).toContain(`trailer line "Bead: ${BEAD}"`);
});

// REPOINDEX1 (ompkit-repo-index-jjalr): a shared checkout whose .git/index belongs to another
// repository, or whose config carries a promisor remote that is not its origin, must be reported and
// repairable without discarding real staged work.
import { describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { applyRepoIndexRepair, inspectRepoIndex, planRepoIndexRepair } from "../../src/repo-index.ts";

const root = join(import.meta.dir, "../../var/agent-tmp");
const scratch = ownedTmp("repo-index-repair", { root }).path;
const cliPath = join(import.meta.dir, "../../src/cli.ts");

function git(cwd: string, args: string[]): string {
	const run = runFixture(["git", "-c", "user.name=REPOINDEX test", "-c", "user.email=repoindex@example.invalid", ...args], {
		cwd, floor_s: 20, label: `git ${args[0] ?? ""}`,
	});
	const out = `${new TextDecoder().decode(run.stdout)}${new TextDecoder().decode(run.stderr)}`;
	if (run.rc !== 0) throw new Error(`git ${args.join(" ")} failed (${String(run.rc)}): ${out}`);
	return out;
}

/** A repo with one committed file per name; returns its path. */
function repo(name: string, files: Record<string, string>): string {
	const path = join(scratch, name);
	mkdirSync(path, { recursive: true });
	git(path, ["init", "-q", "--initial-branch=main"]);
	for (const [file, body] of Object.entries(files)) writeFileSync(join(path, file), body);
	git(path, ["add", "-A"]);
	git(path, ["commit", "-q", "-m", `base ${name} [test]`]);
	return path;
}

function statusRc(cwd: string): number | null {
	return runFixture(["git", "status", "--porcelain"], { cwd, floor_s: 20 }).rc;
}

describe("repo-index repair", () => {
	test("a foreign index is reported and rebuilt from HEAD with the foreign bytes kept", () => {
		const work = repo("foreign-work", { "a.txt": "a\n" });
		const other = repo("foreign-other", { "b.txt": "b\n", "c.txt": "c\n" });
		copyFileSync(join(other, ".git", "index"), join(work, ".git", "index"));
		expect(statusRc(work)).not.toBe(0);

		const report = inspectRepoIndex(work);
		expect(report.verdict).toBe("FOREIGN_INDEX");
		expect(report.indexOnly).toBeGreaterThan(0);
		expect(report.headOnly).toBeGreaterThan(0);

		const plan = planRepoIndexRepair(work);
		expect(plan.status).toBe("READY");
		const applied = applyRepoIndexRepair(work, plan, join(scratch, "state"));
		expect(applied.status).toBe("APPLIED");
		expect(applied.indexBackup === null ? null : existsSync(applied.indexBackup)).toBe(true);
		expect(applied.receipt === null ? null : existsSync(applied.receipt)).toBe(true);
		expect(statusRc(work)).toBe(0);
		expect(git(work, ["ls-files"]).trim()).toBe("a.txt");
	}, fixtureDeadlineS(120) * 1000);

	test("a coherent staged change is refused, so real staging is never discarded", () => {
		const work = repo("staged-work", { "a.txt": "a\n" });
		writeFileSync(join(work, "new.txt"), "new\n");
		git(work, ["add", "new.txt"]);
		const report = inspectRepoIndex(work);
		expect(report.headOnly).toBe(0);
		const plan = planRepoIndexRepair(work);
		expect(plan.status).toBe("REFUSED");
		expect(plan.code).toBe("REPO_INDEX_STAGED_WORK");
		expect(git(work, ["diff", "--cached", "--name-only"]).trim()).toBe("new.txt");
	}, fixtureDeadlineS(60) * 1000);

	test("a staged rename is refused even though it shifts the index-vs-HEAD path delta", () => {
		// git mv a.txt a2.txt leaves headOnly 1 and indexOnly 1, the same shape as a foreign index.
		// The readable staged diff is what tells them apart; rebuilding here would lose the rename.
		const work = repo("staged-rename", { "a.txt": "a\n" });
		git(work, ["mv", "a.txt", "a2.txt"]);
		const report = inspectRepoIndex(work);
		expect(report.verdict).toBe("FOREIGN_INDEX");
		expect(report.staged).toBeGreaterThan(0);
		const plan = planRepoIndexRepair(work);
		expect(plan.status).toBe("REFUSED");
		expect(plan.code).toBe("REPO_INDEX_STAGED_WORK");
	}, fixtureDeadlineS(60) * 1000);

	test("a present index lock refuses and leaves the index in place", () => {
		const work = repo("locked-work", { "a.txt": "a\n" });
		const other = repo("locked-other", { "b.txt": "b\n" });
		copyFileSync(join(other, ".git", "index"), join(work, ".git", "index"));
		const before = readFileSync(join(work, ".git", "index"));
		writeFileSync(join(work, ".git", "index.lock"), "");
		const plan = planRepoIndexRepair(work);
		expect(plan.status).toBe("REFUSED");
		expect(plan.code).toBe("REPO_INDEX_LOCK_HELD");
		expect(readFileSync(join(work, ".git", "index")).equals(before)).toBe(true);
	}, fixtureDeadlineS(60) * 1000);

	test("a promisor remote that is not the origin is named and only its promisor keys are removed", () => {
		const work = repo("promisor-work", { "a.txt": "a\n" });
		git(work, ["config", "remote.https://example.invalid/other.git.promisor", "true"]);
		git(work, ["config", "remote.https://example.invalid/other.git.partialclonefilter", "blob:none"]);
		git(work, ["config", "remote.https://example.invalid/other.git.url", "https://example.invalid/other.git"]);
		const report = inspectRepoIndex(work);
		expect(report.promisor).toEqual(["https://example.invalid/other.git"]);
		const plan = planRepoIndexRepair(work);
		expect(plan.status).toBe("READY");
		const applied = applyRepoIndexRepair(work, plan, join(scratch, "state"));
		expect(applied.status).toBe("APPLIED");
		expect(applied.removedRemotes).toEqual(["https://example.invalid/other.git"]);
		const config = readFileSync(join(work, ".git", "config"), "utf8");
		expect(config).not.toContain(".promisor");
		expect(config).toContain("https://example.invalid/other.git");
		expect(config).toContain("url = https://example.invalid/other.git");
	}, fixtureDeadlineS(60) * 1000);

	test("the repair command reports the scope and plans without writing", () => {
		const work = repo("cli-work", { "a.txt": "a\n" });
		const home = join(scratch, "cli-home");
		mkdirSync(home, { recursive: true });
		const run = runFixture(["bun", cliPath, "repair", "--scope", "repo-index", "--json"], {
			cwd: work, floor_s: 60,
			env: { ...process.env, HOME: home, XDG_STATE_HOME: join(home, ".local", "state"), XDG_CONFIG_HOME: join(home, ".config"), TMPDIR: join(scratch, "cli-tmp") },
		});
		const out = `${new TextDecoder().decode(run.stdout)}${new TextDecoder().decode(run.stderr)}`;
		expect(run.rc).toBe(0);
		expect(out).toContain('"scope":"repo-index"');
		expect(out).toContain('"verdict":"CLEAN"');
		expect(out).toContain('"action":"PLAN"');
	}, fixtureDeadlineS(120) * 1000);
});

import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { privateTipsRelativeToSource } from "../../src/checkout-private-tips.ts";
import { landedContentOnMain } from "../../src/checkout-reap-landed.ts";
import type { CheckoutDiffInput, CheckoutListRow } from "../../src/checkout-reap.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

const REPO_ROOT = dirname(dirname(import.meta.dir));

function gitEnv(root: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	env.GIT_AUTHOR_NAME = "private-tips-test";
	env.GIT_AUTHOR_EMAIL = "private-tips@example.com";
	env.GIT_COMMITTER_NAME = "private-tips-test";
	env.GIT_COMMITTER_EMAIL = "private-tips@example.com";
	env.GIT_AUTHOR_DATE = "2026-12-01T00:00:00Z";
	env.GIT_COMMITTER_DATE = "2026-12-01T00:00:00Z";
	env.GIT_CEILING_DIRECTORIES = root;
	env.GIT_CONFIG_NOSYSTEM = "1";
	env.GIT_TERMINAL_PROMPT = "0";
	return env;
}

function gitIn(root: string, cwd: string, args: string[]): string {
	const result = runFixture(["git", ...args], { cwd, env: gitEnv(root), floor_s: fixtureDeadlineS(30) });
	if (result.rc !== 0) throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`);
	return new TextDecoder().decode(result.stdout).trim();
}

function branchTips(root: string, checkout: string): { ref: string; oid: string }[] {
	const head = gitIn(root, checkout, ["rev-parse", "HEAD^{commit}"]);
	const lines = gitIn(root, checkout, ["for-each-ref", "--format=%(objectname)%09%(refname)", "refs/heads"]).split("\n");
	return [{ ref: "HEAD", oid: head }, ...lines.filter(Boolean).map((line) => {
		const [oid, ref] = line.split("\t");
		return { ref: ref as string, oid: oid as string };
	})];
}

test("200 copied branches are present; one branch with its own commit is the only private tip", async () => {
	const root = ownedTmp("private-tips-200", { root: join(REPO_ROOT, "var", "agent-tmp"), bead: "ompkit-4ssfue.8" }).path;
	const source = join(root, "source");
	const checkout = join(root, "checkout");
	mkdirSync(source, { recursive: true });
	gitIn(root, root, ["init", "-q", "-b", "main", source]);
	writeFileSync(join(source, "README.md"), "main content\n");
	gitIn(root, source, ["add", "-A"]);
	gitIn(root, source, ["commit", "--no-verify", "-q", "-m", "main"]);
	const mainOid = gitIn(root, source, ["rev-parse", "HEAD"]);
	const branchNames = Array.from({ length: 199 }, (_, index) => `b${index}`);
	const created = await runFixtureAsync(["git", "update-ref", "--stdin"], {
		cwd: source, env: gitEnv(root), floor_s: fixtureDeadlineS(30),
		stdin: branchNames.map((name) => `create refs/heads/${name} ${mainOid}\n`).join(""),
	});
	if (created.rc !== 0) throw new Error(`update-ref failed: ${new TextDecoder().decode(created.stderr)}`);

	// ovnfs-style copy: the whole .git including all 200 local branches.
	const copied = runFixture(["cp", "-R", source, checkout], { cwd: root, env: gitEnv(root), floor_s: fixtureDeadlineS(30) });
	if (copied.rc !== 0) throw new Error(`copy failed: ${new TextDecoder().decode(copied.stderr)}`);
	const copiedTips = branchTips(root, checkout);
	expect(copiedTips).toHaveLength(201);
	const allCopied = privateTipsRelativeToSource(source, copiedTips);
	expect(allCopied.private).toEqual([]);
	expect(allCopied.present).toHaveLength(201);
	expect(allCopied.missingObjects).toEqual([]);

	// One copied branch adds its own commit; the other 199 stay source tips.
	gitIn(root, checkout, ["checkout", "-q", "b198"]);
	writeFileSync(join(checkout, "README.md"), "only on b198\n");
	gitIn(root, checkout, ["add", "README.md"]);
	gitIn(root, checkout, ["commit", "--no-verify", "-q", "-m", "private work"]);
	const privateOid = gitIn(root, checkout, ["rev-parse", "HEAD"]);
	gitIn(root, checkout, ["checkout", "-q", "main"]);

	const tips = branchTips(root, checkout);
	const result = privateTipsRelativeToSource(source, tips);
	expect(result.private.map((tip) => tip.ref)).toEqual(["refs/heads/b198"]);
	expect(result.private.map((tip) => tip.oid)).toEqual([privateOid]);
	expect(result.present).toHaveLength(200);
	expect(result.present.some((tip) => tip.ref === "refs/heads/b198")).toBe(false);
	expect(result.missingObjects).toEqual([privateOid]);

	// The landed gate keeps the row for that private branch's unlanded content,
	// and every copied branch stays out of the refusal once it is reset.
	const row: CheckoutListRow = {
		name: "checkout", path: checkout, source, dirty: true,
		created: null, touched: null, session: null,
	};
	const diff: CheckoutDiffInput = { available: true, empty: false, paths: ["README.md"] };
	expect(landedContentOnMain(row, diff, { mainTip: mainOid })).toMatchObject({
		landed: false, reason: "private-branch-content-not-landed",
	});
	gitIn(root, checkout, ["update-ref", "refs/heads/b198", mainOid]);
	expect(landedContentOnMain(row, diff, { mainTip: mainOid })).toMatchObject({ landed: true, reason: "landed" });
}, fixtureDeadlineS(180) * 1000);

test("unreadable source fails closed: every tip is private and listed missing", () => {
	const root = ownedTmp("private-tips-closed", { root: join(REPO_ROOT, "var", "agent-tmp"), bead: "ompkit-4ssfue.8" }).path;
	const oid = "a".repeat(40);
	const result = privateTipsRelativeToSource(join(root, "absent-source"), [
		{ ref: "HEAD", oid },
		{ ref: "refs/heads/main", oid },
	]);
	expect(result.present).toEqual([]);
	expect(result.private).toHaveLength(2);
	expect(result.missingObjects).toEqual([oid]);
}, fixtureDeadlineS(60) * 1000);

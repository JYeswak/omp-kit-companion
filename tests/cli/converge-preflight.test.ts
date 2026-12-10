/** PUBLISHGATE1: the canonical-merge preflight names what a real catch-up would refuse, before publishing. */
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { preflightCatchUp } from "../../src/converge.ts";

async function git(repo: string, ...args: string[]): Promise<string> {
	const result = await run(["git", "-C", repo, ...args], { deadline_s: fixtureDeadlineS(10) });
	if (result.rc !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(result.stderr)}`);
	return new TextDecoder().decode(result.stdout).trim();
}

/** A repo whose local main and a sibling branch are both ready to compare. */
async function repo(): Promise<{ dir: string; commit: (file: string, text: string, message: string) => Promise<string> }> {
	const dir = ownedTmp("converge-preflight").path;
	await git(dir, "init", "-q", "-b", "main");
	await git(dir, "config", "user.email", "fixture@local");
	await git(dir, "config", "user.name", "fixture");
	// A host-wide hooks path would judge these fixture commits; the state machine under test has no hooks.
	await git(dir, "config", "core.hooksPath", "/dev/null");
	const commit = async (file: string, text: string, message: string): Promise<string> => {
		writeFileSync(join(dir, file), text);
		await git(dir, "add", file);
		await git(dir, "commit", "-qm", message);
		return git(dir, "rev-parse", "HEAD");
	};
	return { dir, commit };
}

test("an ancestor target is AHEAD and a descendant is FAST_FORWARD", async () => {
	const { dir, commit } = await repo();
	const first = await commit("a.txt", "1\n", "first");
	expect(preflightCatchUp(dir, first)).toEqual({ state: "AHEAD", conflicts: [] });
	const second = await commit("a.txt", "2\n", "second");
	await git(dir, "reset", "-q", "--hard", first);
	expect(preflightCatchUp(dir, second)).toEqual({ state: "FAST_FORWARD", conflicts: [] });
});

test("a clean divergence is MERGED with no conflicts", async () => {
	const { dir, commit } = await repo();
	await commit("a.txt", "1\n", "base");
	await git(dir, "checkout", "-q", "-b", "side");
	const side = await commit("b.txt", "side\n", "side");
	await git(dir, "checkout", "-q", "main");
	await commit("c.txt", "main\n", "main");
	expect(preflightCatchUp(dir, side)).toEqual({ state: "MERGED", conflicts: [] });
});

test("planted: a genuine content conflict names the path", async () => {
	const { dir, commit } = await repo();
	await commit("a.txt", "base\n", "base");
	await git(dir, "checkout", "-q", "-b", "side");
	const side = await commit("a.txt", "theirs\n", "theirs");
	await git(dir, "checkout", "-q", "main");
	await commit("a.txt", "ours\n", "ours");
	const pre = preflightCatchUp(dir, side);
	expect(pre.state).toBe("MERGED");
	expect(pre.conflicts).toEqual(["a.txt"]);
});

test("planted: a path touched on both sides is a conflict even when the hunks merge cleanly", async () => {
	const { dir, commit } = await repo();
	await commit("a.txt", "1\n2\n3\n4\n5\n6\n7\n8\n", "base");
	await git(dir, "checkout", "-q", "-b", "side");
	const side = await commit("a.txt", "1\n2\n3\n4\n5\n6\n7\nEIGHT\n", "theirs last line");
	await git(dir, "checkout", "-q", "main");
	await commit("a.txt", "ONE\n2\n3\n4\n5\n6\n7\n8\n", "ours first line");
	// git merge-tree merges disjoint hunks without a conflict; the whole-path rule must still name it.
	const pre = preflightCatchUp(dir, side);
	expect(pre.conflicts).toEqual(["a.txt"]);
});

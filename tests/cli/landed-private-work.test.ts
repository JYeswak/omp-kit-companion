import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { landedContentOnMain } from "../../src/checkout-reap-landed.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const env = {
	...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
	GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_AUTHOR_NAME: "F", GIT_AUTHOR_EMAIL: "f@example.invalid", GIT_COMMITTER_NAME: "F", GIT_COMMITTER_EMAIL: "f@example.invalid",
};
const git = (cwd: string, ...args: string[]): string => {
	const run = runSync(["git", "-C", cwd, ...args], { env, deadline_s: fixtureDeadlineS(20), max_output_bytes: 1 << 16 });
	if (run.rc !== 0) throw new Error(`${args.join(" ")}: ${new TextDecoder().decode(run.stderr)}`);
	return new TextDecoder().decode(run.stdout).trim();
};

/** main holds file.txt = "landed"; the checkout started at "base" and carries "landed" as its squashed-and-landed work. */
function judge(change: (checkout: string) => void): { landed: boolean; reason: string } {
	const tmp = ownedTmp("chief-landed-probe");
	try {
		const source = join(tmp.path, "source"), checkout = join(tmp.path, "checkout");
		mkdirSync(source);
		git(source, "init", "-qb", "main");
		writeFileSync(join(source, "file.txt"), "base\n");
		git(source, "add", "."); git(source, "commit", "-qm", "base");
		git(source, "clone", "-q", source, checkout);
		writeFileSync(join(source, "file.txt"), "landed\n");
		git(source, "commit", "-qam", "squash-landed");
		writeFileSync(join(checkout, "file.txt"), "landed\n");
		git(checkout, "commit", "-qam", "same work, own commit");
		change(checkout);
		const row = { name: "probe", path: checkout, source, dirty: true, created: null, touched: null, session: null } as never;
		return landedContentOnMain(row, { available: true, empty: false, paths: ["file.txt"] } as never, { mainTip: git(source, "rev-parse", "HEAD") });
	} finally { tmp.cleanup(); }
}

test("control: squash-landed work with nothing else is landed", () => {
	expect(judge(() => {}).landed).toBe(true);
});
test("work only in the staging area is kept", () => {
	expect(judge((c) => { writeFileSync(join(c, "file.txt"), "only staged\n"); git(c, "add", "."); writeFileSync(join(c, "file.txt"), "landed\n"); }).landed).toBe(false);
});
test("work only in the HEAD commit is kept", () => {
	expect(judge((c) => { writeFileSync(join(c, "file.txt"), "only committed\n"); git(c, "commit", "-qam", "newer work"); writeFileSync(join(c, "file.txt"), "landed\n"); }).landed).toBe(false);
});
test("work only in a stash is kept", () => {
	expect(judge((c) => { writeFileSync(join(c, "file.txt"), "only stashed\n"); git(c, "stash", "-q"); }).landed).toBe(false);
});
test("work only on another local branch is kept", () => {
	expect(judge((c) => { git(c, "checkout", "-qb", "side"); writeFileSync(join(c, "file.txt"), "only on side\n"); git(c, "commit", "-qam", "side"); git(c, "checkout", "-q", "main"); }).landed).toBe(false);
});

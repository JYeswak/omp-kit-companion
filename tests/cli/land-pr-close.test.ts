// LANDCLOSEPR1 (ompkit-ow0fqb): land closes the pull request whose exact candidate commit it landed,
// naming the landed commit in the close comment; a pull request not on main stays open.
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { closeLandedPullRequests, closePrForLanded } from "../../src/landed-pr-close.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

function git(repo: string, args: string[]): string {
	const r = runSync(["git", "-C", repo, ...args], { deadline_s: fixtureDeadlineS(30) });
	if (r.rc !== 0) throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(r.stderr)}`);
	return new TextDecoder().decode(r.stdout).trim();
}

function repoWithMain(): { repo: string; candidate: string; landed: string } {
	const repo = ownedTmp("land-pr-close").path;
	git(repo, ["init", "-q", "-b", "main"]);
	git(repo, ["config", "user.email", "land-pr-close@example.test"]);
	git(repo, ["config", "user.name", "LANDCLOSEPR1"]);
	writeFileSync(join(repo, "base.txt"), "base\n");
	git(repo, ["add", "base.txt"]);
	git(repo, ["commit", "-q", "-m", "base [test]"]);
	const base = git(repo, ["rev-parse", "HEAD"]);
	git(repo, ["switch", "-q", "-c", "candidate"]);
	writeFileSync(join(repo, "pr.txt"), "candidate\n");
	git(repo, ["add", "pr.txt"]);
	git(repo, ["commit", "-q", "-m", "fix: already landed subject [test]"]);
	const candidate = git(repo, ["rev-parse", "HEAD"]);
	git(repo, ["switch", "-q", "main"]);
	writeFileSync(join(repo, "landed.txt"), "landed\n");
	git(repo, ["add", "landed.txt"]);
	git(repo, ["commit", "-q", "-m", "fix: already landed subject [test]"]);
	const landed = git(repo, ["rev-parse", "HEAD"]);
	git(repo, ["update-ref", "refs/remotes/origin/main", landed]);
	writeFileSync(join(repo, "base.txt"), "base\n");
	return { repo, candidate, landed };
}

function fakeGh(repo: string, candidate: string, log: string): string {
	const script = `#!/bin/sh
printf '%s\\n' "$*" >> ${JSON.stringify(log)}
case "$1 $2" in
  "pr list")
    case "$*" in
      *"--state all"*) printf '[{"number":7,"url":"https://example.test/pr/7","headRefOid":"${candidate}"}]\\n' ;;
      *"--state open"*) printf '[{"number":11,"url":"https://example.test/pr/11","headRefOid":"1111111111111111111111111111111111111111","title":"[ompkit-x] fix: already landed subject [test]"},{"number":12,"url":"https://example.test/pr/12","headRefOid":"2222222222222222222222222222222222222222","title":"[ompkit-y] fix: unfinished subject [test]"}]\\n' ;;
    esac ;;
  "pr close") exit 0 ;;
esac
`;
	const gh = join(repo, "fake-gh.sh");
	writeFileSync(gh, script, { mode: 0o755 });
	chmodSync(gh, 0o755);
	return gh;
}

test("LANDCLOSEPR1 closes a landed pull request naming the landed commit and keeps an unlanded one open", () => {
	const { repo, candidate } = repoWithMain();
	const log = join(repo, "gh.log");
	mkdirSync(dirname(log), { recursive: true });
	const previous = process.env.OMP_KIT_GH;
	try {
		process.env.OMP_KIT_GH = fakeGh(repo, candidate, log);
		const closed = closePrForLanded(repo, candidate, "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef");
		expect(closed?.closed).toBe(false);
		expect(readFileSync(log, "utf8")).not.toContain("pr close 7");
		const landed = git(repo, ["rev-parse", "refs/remotes/origin/main"]);
		const ok = closePrForLanded(repo, candidate, landed);
		expect(ok?.closed).toBe(true);
		expect(ok?.detail).toContain(landed);
		expect(readFileSync(log, "utf8")).toContain(`pr close 7 --comment Landed on main as ${landed}.`);
	} finally {
		if (previous === undefined) delete process.env.OMP_KIT_GH;
		else process.env.OMP_KIT_GH = previous;
	}
});

test("LANDCLOSEPR1 sweep closes only pull requests whose subject matches a landed main commit", () => {
	const { repo, candidate } = repoWithMain();
	const log = join(repo, "gh-sweep.log");
	writeFileSync(log, "");
	const previous = process.env.OMP_KIT_GH;
	try {
		process.env.OMP_KIT_GH = fakeGh(repo, candidate, log);
		const sweep = closeLandedPullRequests(repo, true);
		expect(sweep.closed.map((row) => row.pr)).toEqual([11]);
		expect(sweep.kept.map((row) => row.pr)).toEqual([12]);
		const text = readFileSync(log, "utf8");
		expect(text).toContain("pr close 11 --comment Landed on main as ");
		expect(text).not.toContain("pr close 12");
	} finally {
		if (previous === undefined) delete process.env.OMP_KIT_GH;
		else process.env.OMP_KIT_GH = previous;
	}
});

test("LANDCLOSEPR1 fakeGh leaves OMP_KIT_GH untouched for later files in the same shard", () => {
	const { repo, candidate } = repoWithMain();
	const log = join(repo, "gh-env.log");
	writeFileSync(log, "");
	const previous = process.env.OMP_KIT_GH;
	delete process.env.OMP_KIT_GH;
	try {
		const gh = fakeGh(repo, candidate, log);
		expect(process.env.OMP_KIT_GH).toBeUndefined();
		expect(gh.endsWith("fake-gh.sh")).toBe(true);
	} finally {
		if (previous === undefined) delete process.env.OMP_KIT_GH;
		else process.env.OMP_KIT_GH = previous;
	}
});
